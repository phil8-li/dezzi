/**
 * Keeps the Design tab describing the selection as it is now, rather than as
 * it was when the panel last rebuilt.
 *
 * The panel reads geometry once per render, and it renders on a selection, a
 * commit or a refresh. Everything else that moves a box left its numbers
 * behind: a canvas resize of an element with a width transition (the release
 * repainted on the first frame of the tween and read 331 for a box that came
 * to rest at 380), the app resizing its own panel in interactive mode, a
 * window resize.
 *
 * The signals: a `ResizeObserver` and a `MutationObserver` (`style`, `class`)
 * on the selected elements, which cover every resize and every inline write
 * the app or a gesture makes; window resize; and a slow poll as the backstop
 * for a change with no event, such as an absolute box's offsets moving when
 * its containing block grows. Page scroll is not a signal: nothing the tab
 * shows depends on where the page is scrolled, so it repaints nothing. A
 * signal only asks for a check on the next frame, so a burst of them costs
 * one. The check compares what the panel would show with what it showed and
 * repaints only when they differ, so a box that did not change is never a
 * rebuild.
 *
 * Held while the person is working in the panel: a field with typed text not
 * yet committed, a scrub, a press, an open popup. A rebuild then would throw
 * the typing away or take the control out from under the pointer. Nothing is
 * marked as owed, because nothing needs to be: `shown` still describes the old
 * box, so the first check after the hold ends repaints.
 *
 * Suspended while nobody could see a repaint — another tab, a closed panel, a
 * hidden editor (`showing()` answers all three) or a hidden document. Then a
 * signal schedules nothing and a check reads no layout, so the hidden editor
 * costs the app no `getBoundingClientRect` per frame of its own animation.
 *
 *   idle      --track(elements)-->   watching
 *   watching  --signal-->            check --same--> watching
 *                                          --differs, < 50 ms since last--> throttled --timer--> check
 *                                          --differs--> repaint (the panel calls track again)
 *   watching  --press | typing | open menu | scrub | popup--> held --release--> watching
 *   any       --not showing-->       suspended --wake (panel back on screen)--> check
 *   any       --track([])-->         idle
 */

import { gestureLive } from "../../canvas/gesture"
import { after, listen, unref } from "../../core/dom"
import { withDezziListeners } from "../../core/focus"

/** A marquee over a page can pick hundreds; the panel shows the set as one "Mixed". */
const MAX_TRACKED = 50
/** The backstop's period: what it catches has no event, so it can be a beat late. */
const POLL_MS = 500
/**
 * The closest two follow repaints come. A box that changes every frame — a
 * handle drag, a tween, an animation — rebuilt the whole tab every frame and
 * tripled a drag's main-thread time per pointer move (1.9ms to 5ms, measured);
 * at this spacing the numbers still read as live and the last change still lands.
 */
const MIN_INTERVAL_MS = 50

interface Follow {
  /** Aims the watch at what a render described, and records what it showed. */
  track(elements: readonly Element[]): void
  /** Checks once, for the panel coming back on screen after a suspension. */
  wake(): void
  /** Releases all listeners, observers, and timers. */
  destroy(): void
}

/**
 * What the panel shows that layout or the app can change behind its back: each
 * element's size, rounded as the fields round it, an absolutely positioned
 * element's place in its containing block (its offsets), and the two
 * attributes its sizing modes and every computed value are read from. None of
 * it moves when the page scrolls.
 */
function describeGeometry(elements: readonly Element[]): string {
  let text = ""
  for (const element of elements) {
    if (!element.isConnected) {
      text += "-;"
      continue
    }
    const box = element.getBoundingClientRect()
    text += `${Math.round(box.width)},${Math.round(box.height)}`
    if (element instanceof HTMLElement && getComputedStyle(element).position === "absolute") {
      text += `@${element.offsetLeft},${element.offsetTop}`
    }
    text += `|${element.getAttribute("style") ?? ""}|${element.getAttribute("class") ?? ""};`
  }
  return text
}

/** A text field holding text the person typed and has not committed. */
function typing(node: Element): boolean {
  if (node instanceof HTMLTextAreaElement) return node.value !== node.defaultValue
  if (node instanceof HTMLInputElement) {
    if (/^(checkbox|radio|button|submit|reset|range|color|file)$/.test(node.type)) return false
    return node.value !== node.defaultValue
  }
  return node instanceof HTMLElement && node.isContentEditable
}

export function followSelection(options: {
  host: HTMLElement
  /** True while a repaint would be seen: the Design tab is showing, on screen. */
  showing(): boolean
  repaint(): void
}): Follow {
  const { host } = options
  let tracked: Element[] = []
  let shown = ""
  let frame = 0
  let poll = 0
  let pressed = false
  let painted = 0
  let trailing = 0
  /**
   * The native menu a press opened, until a pick, a blur or the next press
   * elsewhere. The platform draws the open list and says nothing while it is
   * up, so the press is the only sign; a rebuild then took the `<select>` away
   * and closed the list under the pointer of anyone whose selection animates.
   */
  let menu: HTMLSelectElement | null = null

  const held = (): boolean => {
    if (pressed || gestureLive()) return true
    const active = document.activeElement
    if (active && host.contains(active) && typing(active)) return true
    if (menu && menu === active) return true
    return host.querySelector(".de-field--scrubbing, [aria-haspopup][aria-expanded='true']") !== null
  }

  let destroyed = false
  const check = (): void => {
    frame = 0
    if (destroyed || tracked.length === 0 || document.hidden || !options.showing() || held()) return
    // A primary the app has unmounted has nothing true left to show, so the
    // panel keeps describing it as it was rather than as an empty box.
    if (!tracked[0].isConnected) return
    const next = describeGeometry(tracked)
    if (next === shown) return
    const wait = painted + MIN_INTERVAL_MS - performance.now()
    if (wait > 0) {
      clearTimeout(trailing)
      trailing = after(wait, soon) as unknown as number
      return
    }
    shown = next
    painted = performance.now()
    options.repaint()
  }

  const soon = (): void => {
    if (destroyed || frame || tracked.length === 0 || !options.showing()) return
    frame = requestAnimationFrame(check)
  }

  // Both absent in the suites' older DOMs; the poll still follows there.
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(soon) : null
  const mutated = typeof MutationObserver === "function" ? new MutationObserver(soon) : null

  const releasePointer = (): void => {
    if (!pressed) return
    pressed = false
    soon()
  }
  const clearHold = (): void => {
    pressed = false
    menu = null
    soon()
  }
  const onBlur = (): void => {
    if (pressed || menu) clearHold()
  }
  const onPointerDown = (event: Event): void => {
    const target = event.target as Node | null
    const inside = target !== null && host.contains(target)
    if (menu && !inside) soon()
    pressed = inside
    menu = inside && target instanceof HTMLSelectElement ? target : null
  }
  const onVisibility = (): void => {
    if (!document.hidden) soon()
  }
  const stops: Array<() => void> = [
    listen(window, "resize", soon),
    listen(window, "dezzi:gesture-end", soon),
    listen(document, "visibilitychange", onVisibility),
    ...withDezziListeners(() => [
      listen(window, "pointerdown", onPointerDown, true),
      listen(window, "pointerup", releasePointer, true),
      listen(window, "pointercancel", releasePointer, true),
      listen(window, "blur", onBlur),
    ]),
    listen(host, "change", clearHold, true),
    listen(host, "focusout", clearHold),
  ]

  const same = (next: readonly Element[]): boolean =>
    next.length === tracked.length && next.every((element, index) => element === tracked[index])

  // Normal-flow elements with ResizeObserver + MutationObserver need no idle
  // poll; keep the 500ms backstop only when ResizeObserver is absent (JSDOM)
  // or a tracked element is absolute/fixed (whose containing block can shift
  // without resizing the element itself).
  const needsPoll = (elements: readonly Element[]): boolean => {
    if (elements.length === 0) return false
    if (!resized) return true
    for (const element of elements) {
      if (!(element instanceof HTMLElement)) continue
      const pos = getComputedStyle(element).position
      if (pos === "absolute" || pos === "fixed") return true
    }
    return false
  }

  const syncPoll = (elements: readonly Element[]): void => {
    if (needsPoll(elements)) {
      if (!poll) poll = unref(setInterval(soon, POLL_MS)) as unknown as number
    } else if (poll) {
      clearInterval(poll)
      poll = 0
    }
  }

  return {
    track(elements) {
      if (destroyed) return
      const next = elements.filter((element) => element.isConnected).slice(0, MAX_TRACKED)
      if (!same(next)) {
        resized?.disconnect()
        mutated?.disconnect()
        for (const element of next) {
          resized?.observe(element)
          mutated?.observe(element, { attributes: true, attributeFilter: ["style", "class"] })
        }
        tracked = next
        if (!next.length) {
          if (frame) cancelAnimationFrame(frame)
          frame = 0
          clearTimeout(trailing)
          trailing = 0
        }
      }
      syncPoll(tracked)
      shown = describeGeometry(tracked)
    },
    wake: soon,
    destroy() {
      if (destroyed) return
      destroyed = true
      tracked = []
      pressed = false
      menu = null
      resized?.disconnect()
      mutated?.disconnect()
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      clearInterval(poll)
      poll = 0
      clearTimeout(trailing)
      trailing = 0
      for (const stop of stops) stop()
    },
  }
}
