/**
 * A panel scrollbar that takes no width.
 *
 * A styled `::-webkit-scrollbar` is always a classic bar in Chromium, and a
 * classic bar reserves its 12px track inside the scroller. Every full-bleed
 * band in a panel — a section header's hover, a selected layer row — then
 * stopped 12px short of the panel's outer edge, with the empty track showing
 * beside it. The panels' tab panes hide their native bar (`css/panels.ts`) and
 * draw this thumb over the content instead, the way an overlay scrollbar does.
 *
 * The thumb looks and behaves like the chrome-wide bar in `css/base.ts`: clear
 * at rest, inked while its pane scrolls, darker under the pointer, and it can
 * be dragged. Wheel, trackpad and keyboard scrolling are the pane's own.
 *
 * A pane that scrolls sideways — the Layers pane, which opts in with
 * `data-de-scroll-x` (`css/left-tabs.ts`) — gets the same thumb along its
 * bottom edge. Only a pane that opts in: every other pane is built to the
 * panel's width, and a thumb there would only advertise a stray pixel.
 */

import { after, el, listen } from "../core/dom"
import { getState, subscribe } from "../core/store"
import { appInsets, onInsetsChange } from "./insets"

const MIN_THUMB = 24
/** The thumb's box across its bar: a 6px bar inside a 3px clear border. */
const THUMB_BOX = 12

type Axis = "x" | "y"

/**
 * Ink a scrollbar while it scrolls: `data-scrolling` on, then off `idleMs`
 * after the last call. The chrome-wide bar (`markScrolling` in `shell.ts`) and
 * these thumbs both call it, so the two clear on the same rule.
 */
export function inkWhileScrolling(idleMs: number): (node: Element) => void {
  const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>()
  return (node) => {
    node.setAttribute("data-scrolling", "")
    clearTimeout(timers.get(node))
    timers.set(node, setTimeout(() => node.removeAttribute("data-scrolling"), idleMs))
  }
}

/**
 * The pane that scrolls on `axis`. Vertically, the visible tab panel, else
 * the panel body; sideways, only a visible pane that opted in.
 */
function scrollerIn(panel: HTMLElement, axis: Axis, hint?: HTMLElement | null): HTMLElement | null {
  const fits = (pane: HTMLElement) =>
    pane.offsetParent !== null &&
    (axis === "y" ? pane.scrollHeight > pane.clientHeight + 1 : pane.scrollWidth > pane.clientWidth + 1)
  if (hint && hint.isConnected && !hint.hidden && panel.contains(hint)) {
    if (axis === "y" ? hint.matches(".de-tabpanel, .de-panel-body") : hint.hasAttribute("data-de-scroll-x")) {
      if (fits(hint)) return hint
    }
  }
  const panes =
    axis === "y"
      ? [
          ...panel.querySelectorAll<HTMLElement>(".de-tabpanel:not([hidden])"),
          ...panel.querySelectorAll<HTMLElement>(".de-panel-body"),
        ]
      : [...panel.querySelectorAll<HTMLElement>("[data-de-scroll-x]:not([hidden])")]
  return panes.find(fits) ?? null
}

export function mountOverlayScrollbar(panel: HTMLElement, idleMs: number): () => void {
  const thumbs: Record<Axis, HTMLElement> = {
    y: el("div", { class: "de-scroll-thumb", "aria-hidden": "true", hidden: true }),
    x: el("div", { class: "de-scroll-thumb de-scroll-thumb--x", "aria-hidden": "true", hidden: true }),
  }
  panel.append(thumbs.y, thumbs.x)

  const panes: Record<Axis, HTMLElement | null> = { x: null, y: null }
  /** Each thumb's length along its bar, and the length of the track it runs in. */
  const sizes: Record<Axis, number> = { x: 0, y: 0 }
  const tracks: Record<Axis, number> = { x: 0, y: 0 }
  /** Each pane's offsets at its last scroll, to tell which axis an event moved. */
  const seen = new WeakMap<HTMLElement, { top: number; left: number }>()

  // Read ALL layout metrics for both axes before mutating either thumb's styles
  // so `place()` never causes a read-write-read forced synchronous layout pass.
  const place = (hint?: HTMLElement | null) => {
    const paneY = (panes.y = scrollerIn(panel, "y", hint))
    const paneX = (panes.x = scrollerIn(panel, "x", hint))

    let yMetrics: { height: number; topOffset: number } | null = null
    let xMetrics: { width: number; leftOffset: number; topOffset: number } | null = null
    if (paneY || paneX) {
      const box = panel.getBoundingClientRect()
      if (paneY) {
        const track = paneY.getBoundingClientRect()
        const top = track.top - box.top
        const range = paneY.scrollHeight - paneY.clientHeight
        const height = (sizes.y = Math.max(MIN_THUMB, (track.height * paneY.clientHeight) / paneY.scrollHeight))
        tracks.y = track.height
        const offset = range > 0 ? (paneY.scrollTop / range) * (track.height - height) : 0
        yMetrics = { height, topOffset: top + offset }
      }
      if (paneX) {
        const track = paneX === paneY && paneY ? paneY.getBoundingClientRect() : paneX.getBoundingClientRect()
        // When the pane also scrolls vertically, the corner is the vertical thumb's.
        const length = (tracks.x = track.width - (paneX.scrollHeight > paneX.clientHeight + 1 ? THUMB_BOX : 0))
        const range = paneX.scrollWidth - paneX.clientWidth
        const width = (sizes.x = Math.max(MIN_THUMB, (length * paneX.clientWidth) / paneX.scrollWidth))
        const offset = range > 0 ? (paneX.scrollLeft / range) * (length - width) : 0
        xMetrics = { width, leftOffset: track.left - box.left + offset, topOffset: track.bottom - box.top - THUMB_BOX }
      }
    }

    if (yMetrics) {
      if (thumbs.y.hidden) thumbs.y.hidden = false
      const h = `${yMetrics.height}px`
      if (thumbs.y.style.height !== h) thumbs.y.style.height = h
      const tr = `translateY(${yMetrics.topOffset}px)`
      if (thumbs.y.style.transform !== tr) thumbs.y.style.transform = tr
    } else if (!thumbs.y.hidden) {
      thumbs.y.hidden = true
    }

    if (xMetrics) {
      if (thumbs.x.hidden) thumbs.x.hidden = false
      const w = `${xMetrics.width}px`
      if (thumbs.x.style.width !== w) thumbs.x.style.width = w
      const tr = `translate(${xMetrics.leftOffset}px, ${xMetrics.topOffset}px)`
      if (thumbs.x.style.transform !== tr) thumbs.x.style.transform = tr
    } else if (!thumbs.x.hidden) {
      thumbs.x.hidden = true
    }
  }

  const inkTimers = new Map<Axis, ReturnType<typeof setTimeout>>()
  const ink = (axis: Axis) => {
    const node = thumbs[axis]
    node.setAttribute("data-scrolling", "")
    const prev = inkTimers.get(axis)
    if (prev !== undefined) clearTimeout(prev)
    inkTimers.set(
      axis,
      after(idleMs, () => {
        inkTimers.delete(axis)
        node.removeAttribute("data-scrolling")
      })
    )
  }

  const onScroll = (event: Event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.matches(".de-tabpanel, .de-panel-body")) return
    const before = seen.get(target)
    seen.set(target, { top: target.scrollTop, left: target.scrollLeft })
    place(target)
    // Only the thumb of the axis that moved inks: a sideways scroll is not a
    // reason to light the vertical bar.
    const movedX = before ? before.left !== target.scrollLeft : target.scrollLeft !== 0
    const movedY = before ? before.top !== target.scrollTop : !movedX
    if (movedY) ink("y")
    if (movedX && panes.x === target) ink("x")
  }

  let drag: { axis: Axis; pointerId: number; stop: () => void } | null = null

  const startDrag = (axis: Axis) => (event: PointerEvent) => {
    const target = panes[axis]
    if (event.button !== 0 || !target) return
    drag?.stop()
    event.preventDefault()
    const thumb = thumbs[axis]
    const across = axis === "x"
    const from = across ? event.clientX : event.clientY
    const startScroll = across ? target.scrollLeft : target.scrollTop
    const range = across ? target.scrollWidth - target.clientWidth : target.scrollHeight - target.clientHeight
    const ratio = range / Math.max(1, tracks[axis] - sizes[axis])
    try {
      thumb.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic events or detached thumbs may refuse capture.
    }
    thumb.setAttribute("data-dragging", "")
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== event.pointerId) return
      const next = startScroll + ((across ? move.clientX : move.clientY) - from) * ratio
      if (across) target.scrollLeft = next
      else target.scrollTop = next
    }
    const ends = ["pointerup", "pointercancel", "lostpointercapture"] as const
    const stop = () => {
      if (drag?.stop === stop) drag = null
      thumb.removeAttribute("data-dragging")
      thumb.removeEventListener("pointermove", onMove)
      for (const type of ends) thumb.removeEventListener(type, onEnd)
      try {
        if (thumb.hasPointerCapture?.(event.pointerId)) thumb.releasePointerCapture(event.pointerId)
      } catch {
        // Capture already released.
      }
    }
    const onEnd = (end: PointerEvent) => {
      if (end.pointerId !== event.pointerId) return
      stop()
    }
    drag = { axis, pointerId: event.pointerId, stop }
    thumb.addEventListener("pointermove", onMove)
    for (const type of ends) thumb.addEventListener(type, onEnd)
  }

  const resized = new ResizeObserver(() => place())
  resized.observe(panel)
  const stops = [
    listen(panel, "scroll", onScroll, { capture: true, passive: true }),
    listen(panel, "pointerenter", () => place()),
    listen(thumbs.y, "pointerdown", startDrag("y") as EventListener),
    listen(thumbs.x, "pointerdown", startDrag("x") as EventListener),
  ]

  return () => {
    drag?.stop()
    for (const timer of inkTimers.values()) clearTimeout(timer)
    inkTimers.clear()
    resized.disconnect()
    for (const stop of stops) stop()
    thumbs.y.remove()
    thumbs.x.remove()
  }
}

/**
 * Zero-width blended overlay scrollbar for the host document viewport while
 * Dezzi chrome is visible (`html.dezzi-active:not(.dezzi-chrome-hidden)` hides
 * the native gutter so no white/grey track sits outside the right panel).
 * Invisible and pointer-transparent at rest; reveals only on scroll or when
 * hovering the canvas's right scrollbar edge, and supports thumb dragging.
 */
export function mountViewportScrollbar(
  root: HTMLElement,
  idleMs: number,
  options?: { deferInitial?: boolean }
): () => void {
  const thumb = el("div", { class: "de-scroll-thumb de-scroll-thumb--viewport", "aria-hidden": "true", hidden: true })
  const rail = el("div", { class: "de-viewport-scroll", "aria-hidden": "true" }, [thumb])
  root.append(rail)

  let thumbSize = 0
  let trackHeight = 0
  let cachedScrollHeight = -1
  let cachedViewportHeight = -1
  let placeFrame = 0
  let inkTimer: ReturnType<typeof setTimeout> | null = null
  let drag: { pointerId: number; stop: () => void } | null = null

  const scroller = (): HTMLElement =>
    (document.scrollingElement as HTMLElement | null) ?? document.documentElement

  const hideThumb = (): void => {
    if (!thumb.hidden) thumb.hidden = true
    thumb.removeAttribute("data-hovered")
  }

  const place = (remeasure = true): void => {
    const { chromeHidden, canvasView } = getState()
    if (chromeHidden || canvasView) {
      hideThumb()
      return
    }
    const target = scroller()
    const viewportHeight =
      remeasure || cachedViewportHeight < 0
        ? (cachedViewportHeight = window.innerHeight || target.clientHeight)
        : cachedViewportHeight
    const scrollHeight =
      remeasure || cachedScrollHeight < 0 ? (cachedScrollHeight = target.scrollHeight) : cachedScrollHeight
    if (scrollHeight <= viewportHeight + 1) {
      hideThumb()
      return
    }
    const { top } = appInsets()
    const height = Math.max(1, viewportHeight - top)
    trackHeight = height
    const size = (thumbSize = Math.max(MIN_THUMB, (height * viewportHeight) / scrollHeight))
    const range = Math.max(1, scrollHeight - viewportHeight)
    const offset = Math.max(0, Math.min(1, window.scrollY / range)) * (height - size)
    if (thumb.hidden) thumb.hidden = false
    const h = `${size}px`
    if (thumb.style.height !== h) thumb.style.height = h
    const tr = `translateY(${offset}px)`
    if (thumb.style.transform !== tr) thumb.style.transform = tr
  }

  const schedulePlace = (): void => {
    cachedScrollHeight = -1
    cachedViewportHeight = -1
    if (placeFrame) return
    placeFrame = requestAnimationFrame(() => {
      placeFrame = 0
      place(true)
    })
  }

  const ink = (): void => {
    // Use cached scrollHeight on scroll (populated by ResizeObserver/resize/insets
    // or first scroll) so window scrolling never forces a synchronous layout read.
    place(false)
    if (thumb.hidden) return
    thumb.setAttribute("data-scrolling", "")
    if (inkTimer !== null) clearTimeout(inkTimer)
    inkTimer = after(idleMs, () => {
      inkTimer = null
      thumb.removeAttribute("data-scrolling")
    })
  }

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return
    const { chromeHidden, canvasView } = getState()
    if (chromeHidden || canvasView) return
    const { right, top } = appInsets()
    const seamClear = right > 0 ? 4 : 0
    const edgeRight = window.innerWidth - right - seamClear
    const inStrip =
      event.clientY >= top &&
      event.clientX >= edgeRight - THUMB_BOX &&
      event.clientX <= edgeRight
    if (inStrip) {
      place(true)
      if (!thumb.hidden) thumb.setAttribute("data-hovered", "")
    } else if (!drag) {
      thumb.removeAttribute("data-hovered")
    }
  }

  const onPointerLeave = (): void => {
    if (!drag) thumb.removeAttribute("data-hovered")
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || thumb.hidden) return
    drag?.stop()
    event.preventDefault()
    const target = scroller()
    const from = event.clientY
    const startScroll = window.scrollY
    const viewportHeight = window.innerHeight || target.clientHeight
    const range = Math.max(0, target.scrollHeight - viewportHeight)
    const ratio = range / Math.max(1, trackHeight - thumbSize)
    try {
      thumb.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic events or detached thumbs may refuse capture.
    }
    thumb.setAttribute("data-dragging", "")
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== event.pointerId) return
      window.scrollTo(window.scrollX, Math.max(0, Math.min(range, startScroll + (move.clientY - from) * ratio)))
    }
    const ends = ["pointerup", "pointercancel", "lostpointercapture"] as const
    const stop = () => {
      if (drag?.stop === stop) drag = null
      thumb.removeAttribute("data-dragging")
      thumb.removeEventListener("pointermove", onMove)
      for (const type of ends) thumb.removeEventListener(type, onEnd)
      try {
        if (thumb.hasPointerCapture?.(event.pointerId)) thumb.releasePointerCapture(event.pointerId)
      } catch {
        // Capture already released.
      }
    }
    const onEnd = (end: PointerEvent) => {
      if (end.pointerId !== event.pointerId) return
      stop()
    }
    drag = { pointerId: event.pointerId, stop }
    thumb.addEventListener("pointermove", onMove)
    for (const type of ends) thumb.addEventListener(type, onEnd)
  }

  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(schedulePlace) : null
  resized?.observe(document.documentElement)
  if (document.body) resized?.observe(document.body)
  const stops = [
    listen(window, "scroll", ink, { passive: true }),
    listen(window, "resize", schedulePlace, { passive: true }),
    listen(window, "pointermove", onPointerMove as EventListener, { passive: true }),
    listen(document.documentElement, "pointerleave", onPointerLeave),
    listen(thumb, "pointerdown", onPointerDown as EventListener),
    // Defer past `app-viewport`'s synchronous @media rewrite so Hide/Rulers
    // collapse into one layout pass instead of forcing two.
    onInsetsChange(schedulePlace),
    subscribe((next, previous) => {
      if (next.chromeHidden !== previous.chromeHidden || next.canvasView !== previous.canvasView) {
        if (next.chromeHidden || next.canvasView) hideThumb()
        else schedulePlace()
      }
    }),
  ]
  if (options?.deferInitial) schedulePlace()
  else place(true)

  return () => {
    drag?.stop()
    if (placeFrame) {
      cancelAnimationFrame(placeFrame)
      placeFrame = 0
    }
    if (inkTimer !== null) clearTimeout(inkTimer)
    inkTimer = null
    resized?.disconnect()
    for (const stop of stops) stop()
    rail.remove()
  }
}
