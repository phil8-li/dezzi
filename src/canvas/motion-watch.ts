/**
 * What lets the selection painter stop its frame loop without ever trailing a
 * moving element.
 *
 * The painter reads geometry every frame because the app animates and a cached
 * rect drifts (see `./selection`). But a page at rest has nothing to drift, and
 * a frame loop over a still page was the whole of the editor's idle cost: a
 * rect read, a frame callback and a compositor commit sixty times a second, to
 * write the same numbers back. So the loop rests once the geometry has held
 * still, and this module is the list of everything that can move an element
 * without the store hearing of it, each one wired to wake the loop again on the
 * frame the movement starts:
 *
 * - DOM mutations outside the editor. React commits, inline styles a Motion
 *   frame loop writes, a class that starts a CSS transition, a `<style>` an
 *   edit preview rewrites. These answer `wakeNow`, which paints inside the
 *   mutation callback itself: a mutation made from the app's own frame callback
 *   would otherwise be drawn a frame late, because a frame requested from there
 *   lands in the NEXT frame.
 * - `Element.prototype.animate`, wrapped. A WAAPI animation starts with no
 *   mutation and no event, and Motion hands transform and opacity to WAAPI. Its
 *   first moving frame is the next one, which is where the woken loop runs.
 * - `transitionrun` and `animationstart`, for CSS motion started by `:hover` or
 *   `:focus` rather than by a mutation. They are dispatched before that frame's
 *   callbacks, so the frame they request is the same frame.
 * - Scroll, resize, pointer and key input, focus, image and font loads, and the
 *   tab becoming visible again.
 *
 * And `moving` answers the one case no event announces: an animation already
 * running when the loop wants to rest — in its delay, or holding on a step —
 * keeps it awake for as long as it can still move a box.
 */

import { listen } from "../core/dom"
import { withDezziListeners } from "../core/focus"

/** Properties whose animation cannot move a border box, so cannot move an outline. */
const PAINT_ONLY = new Set([
  "opacity",
  "color",
  "background",
  "backgroundcolor",
  "bordercolor",
  "outlinecolor",
  "boxshadow",
  "textshadow",
  "filter",
  "backdropfilter",
  "clippath",
  "fill",
  "stroke",
  "visibility",
  "caretcolor",
  "accentcolor",
  "textdecorationcolor",
])
/** Transforms move only the element that wears them and what it contains. */
const TRANSFORMS = new Set(["transform", "translate", "rotate", "scale"])
const NOT_PROPERTIES = new Set(["offset", "computedOffset", "easing", "composite"])
/** Events that are news only when they happen in the app, not in the editor. */
const ELSEWHERE = new Set([
  "scroll",
  "wheel",
  "pointermove",
  // A press on the chrome moves nothing in the app by itself: what it causes
  // reaches the loop as a store change or a mutation, which wake it anyway.
  "pointerdown",
  "pointerup",
  "focusin",
  "load",
  "transitionrun",
  "animationstart",
])

/**
 * Attributes the editor writes on `<html>` that style only its own chrome: the
 * theme (its palette is `--de-*` properties nothing in the app reads) and the
 * input modality (focus rings). A theme switch animates the whole chrome, and
 * waking the loop for it drew the outline every frame of that animation for a
 * page that had not moved. The rest of what it writes there — the inset classes
 * above all — does move the app, and still wakes it.
 */
const STYLES_CHROME_ONLY = new Set([
  "data-de-theme",
  "data-de-theme-switching",
  "data-de-modality",
  "data-de-pointer-down",
  "data-de-drawing",
])
const cannotMove = (record: MutationRecord): boolean =>
  record.type === "attributes" &&
  record.target === document.documentElement &&
  STYLES_CHROME_ONLY.has(record.attributeName ?? "")

const ours = (node: Node | null): boolean => {
  const element = node && (node.nodeType === 1 ? (node as Element) : node.parentElement)
  return Boolean(element?.closest("[data-dezzi]"))
}

/**
 * Whether any running animation outside the editor can move one of `tracked`.
 *
 * A spinner's rotation and a pulse's opacity run forever on plenty of pages,
 * and counting them would keep the loop awake on all of those; a transform is
 * only news for the boxes inside the element it moves, and paint-only
 * properties are never news. Anything else — width, margin, a custom property
 * that might feed either — counts, wherever it runs.
 */
export function moving(tracked: readonly Element[]): boolean {
  // Absent in the suites' DOM, which has nothing to animate.
  for (const animation of document.getAnimations?.() ?? []) {
    if (animation.playState !== "running") continue
    const effect = animation.effect as KeyframeEffect | null
    const target = effect?.target ?? null
    if (!target || ours(target)) continue
    const isTransition = typeof CSSTransition !== "undefined" && animation instanceof CSSTransition
    // Dezzi's own palette `--de-*` transitions on `:root` never move host layout boxes.
    if (isTransition && target === document.documentElement && animation.transitionProperty.startsWith("--de-")) {
      continue
    }
    const properties = isTransition
      ? [animation.transitionProperty]
      : effect!.getKeyframes().flatMap((frame) => Object.keys(frame))
    for (const property of properties) {
      if (NOT_PROPERTIES.has(property)) continue
      const name = property.replace(/-/g, "").toLowerCase()
      if (PAINT_ONLY.has(name)) continue
      if (TRANSFORMS.has(name) && !tracked.some((element) => target.contains(element))) continue
      return true
    }
  }
  return false
}

/** Every installed painter watch listening for WAAPI starts. */
const animateWatchers = new Set<(element: Element) => void>()

function wrapAnimate(): void {
  const proto = Element.prototype as Element & { animate?: Element["animate"] }
  const animate = proto.animate
  if (!animate || (animate as { dezzi?: true }).dezzi) return
  const wrapped = function (this: Element, ...args: Parameters<Element["animate"]>): Animation {
    const animation = animate.apply(this, args)
    for (const listener of [...animateWatchers]) {
      try {
        listener(this)
      } catch {
        // A watch that failed must not fail the app's animation.
      }
    }
    return animation
  }
  Object.defineProperty(wrapped, "dezzi", { value: true })
  proto.animate = wrapped
}

interface MotionWatch {
  /** Start listening for movement; the loop calls this as it rests. */
  arm(): void
  /** Stop; the loop is running and sees movement for itself. */
  disarm(): void
  /** Tear down all listeners and observers owned by this watch. */
  destroy(): void
}

const allOurs = (nodes: NodeList): boolean => {
  for (let i = 0; i < nodes.length; i += 1) {
    if (!ours(nodes[i])) return false
  }
  return true
}

const isChromeChildList = (record: MutationRecord): boolean =>
  record.type === "childList" &&
  (record.addedNodes.length > 0 || record.removedNodes.length > 0) &&
  allOurs(record.addedNodes) &&
  allOurs(record.removedNodes)

const WINDOW_CAPTURE_EVENTS = [
  "scroll",
  "pointerdown",
  "pointermove",
  "pointerup",
  "wheel",
  "keydown",
  "keyup",
  "focusin",
  "load",
  "transitionrun",
  "animationstart",
] as const

export function watchForMotion(wake: () => void, wakeNow: () => void): MotionWatch {
  let armed = false
  let destroyed = false
  const onEvent = (event: Event): void => {
    if (!armed || destroyed) return
    if (ELSEWHERE.has(event.type) && ours(event.target as Node | null)) return
    armed = false
    observer.disconnect()
    wake()
  }
  const observer = new window.MutationObserver((records) => {
    if (!armed || destroyed) return
    for (const record of records) {
      if (ours(record.target) || cannotMove(record) || isChromeChildList(record)) continue
      armed = false
      observer.disconnect()
      wakeNow()
      return
    }
  })

  const onAnimate = (element: Element): void => {
    if (!armed || destroyed || ours(element)) return
    armed = false
    observer.disconnect()
    wake()
  }
  animateWatchers.add(onAnimate)
  wrapAnimate()

  const capture = { capture: true, passive: true }
  const stops: Array<() => void> = [
    ...withDezziListeners(() => [
      ...WINDOW_CAPTURE_EVENTS.map((type) => listen(window, type, onEvent, capture)),
      listen(window, "resize", onEvent),
      listen(window, "blur", onEvent),
    ]),
    listen(document, "visibilitychange", onEvent),
    ...(document.fonts ? [listen(document.fonts, "loadingdone", onEvent)] : []),
  ]

  return {
    arm() {
      if (armed || destroyed) return
      armed = true
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      })
    },
    disarm() {
      if (!armed) return
      armed = false
      observer.disconnect()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      armed = false
      observer.disconnect()
      animateWatchers.delete(onAnimate)
      for (const stop of stops) stop()
    },
  }
}
