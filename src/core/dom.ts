/**
 * DOM helpers for the overlay chrome.
 *
 * The overlay is plain DOM on purpose: it renders inside the same document as
 * the app, and mounting a second React tree there would fight the app's own
 * reconciler and Motion layout animations.
 */

import { config } from "./config"
import { baseUtility } from "./tailwind"

export const CHROME_ATTR = "data-dezzi"


/**
 * The mark on a layer the user has deleted but the framework has not.
 *
 * A deleted element STAYS IN THE DOM until the source write lands and the app
 * re-renders without it. That is not a shortcut, it is the only thing that
 * works: detaching a node React rendered leaves its fibre pointing at a parent
 * that no longer owns it, and the next commit dies in `removeChild` with
 * `NotFoundError` and unmounts the tree. Measured exactly that way against a
 * live Vite app — the delete looked perfect, and the page went blank the moment
 * the file on disk changed and Fast Refresh ran.
 *
 * So the preview is `display: none` plus this mark, and the mark is what every
 * surface reads to treat the element as gone. It lives here, beside the chrome
 * marker, because it is the same kind of fact — a DOM-level statement about
 * what the editor's own machinery must ignore — and because putting it in
 * `core/writer` would make `core/resolve` import the writer just to ask.
 */
export const DELETED_ATTRIBUTE = "data-de-deleted"

/**
 * Our own shell and the vendor root: structural, in every host. Also the
 * "editor tree" that `core/host-readiness.ts` skips when it looks for the
 * app's claim.
 */
export const EDITOR_ROOT_SELECTOR = `[${CHROME_ATTR}], #react-rewrite-root`

/**
 * Our own shell and the vendor root are structural — they exist in every host —
 * so they stay literal. Everything else the host wants excluded (its dev GUI,
 * its debug bars) arrives from `chrome.trustedSelectors` in the config.
 *
 * An empty host list is legal and documented, so the parts are filtered before
 * joining: a trailing comma is not a valid selector, and `closest()` would then
 * throw on every hit-test rather than once at startup.
 */
const CHROME_SELECTOR = [EDITOR_ROOT_SELECTOR, config.chrome.trustedSelector]
  .filter((part) => part.length > 0)
  .join(",")

type Props = Record<string, string | number | boolean | EventListener | undefined>

/** Creates a chrome element. Handlers are any `on*` prop; the rest are attrs. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  children: Array<Node | string | null | undefined> = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.setAttribute(CHROME_ATTR, "")

  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue
    if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value as EventListener)
      continue
    }
    if (key === "class") {
      node.className = String(value)
      continue
    }
    if (key === "style") {
      node.setAttribute("style", String(value))
      continue
    }
    node.setAttribute(key, value === true ? "" : String(value))
  }

  for (const child of children) {
    if (child === null || child === undefined) continue
    node.append(typeof child === "string" ? document.createTextNode(child) : child)
  }

  return node
}

/** True when the node belongs to our chrome, the host's dev GUI, or the vendor. */
export function isChrome(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false
  try {
    return Boolean(node.closest(CHROME_SELECTOR))
  } catch {
    // Invalid host `chrome.trustedSelector` must never crash hit-testing.
    return Boolean(node.closest(EDITOR_ROOT_SELECTOR))
  }
}

let idCounter = 0

/** Returns an unused DOM id with `prefix`, skipping any collision in the document. */
export function freeId(prefix: string): string {
  let id: string
  do {
    idCounter += 1
    id = `${prefix}-${idCounter}`
  } while (typeof document !== "undefined" && document.getElementById(id) !== null)
  return id
}

/** CSS identifier escape with fallback when `CSS.escape` is absent (older jsdom). */
export function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value)
  return value.replace(/([^\w-])/g, (ch) =>
    /[\r\n\f]/.test(ch) ? `\\${ch.codePointAt(0)!.toString(16)} ` : `\\${ch}`
  )
}

/** Unrefs a Node timer handle so background UI/poll timers never hold test loops open. */
export function unref<T>(timer: T): T {
  ;(timer as { unref?: () => void } | null)?.unref?.()
  return timer
}

/** Schedules `fn` after `ms` with `.unref?.()` applied. */
export function after(ms: number, fn: () => void): ReturnType<typeof setTimeout> {
  return unref(setTimeout(fn, ms))
}

/** True for a non-null plain object (excluding arrays). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Attaches an event listener and returns its remover. */
export function listen<E extends Event = Event>(
  target: EventTarget,
  type: string,
  fn: (event: E) => void,
  options?: boolean | AddEventListenerOptions
): () => void {
  target.addEventListener(type, fn as EventListener, options)
  return () => target.removeEventListener(type, fn as EventListener, options)
}

/** Isolating pub/sub emitter: one throwing listener never blocks the rest. */
export function createEmitter(label: string): {
  on(listener: () => void): () => void
  emit(): void
} {
  const listeners = new Set<() => void>()
  return {
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit() {
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch (error) {
          console.warn(`[dezzi] ${label} listener failed`, error)
        }
      }
    },
  }
}

/**
 * Lets go of focus left on a chrome control, as a press on the page would
 * have done had the editor not cancelled it (`canvas/index.ts` says why).
 * Only chrome focus goes: the app's own field keeps its caret.
 */
export function releaseChromeFocus(): void {
  const active = document.activeElement
  if (!(active instanceof HTMLElement || active instanceof SVGElement)) return
  if (active === document.body || !isChrome(active)) return
  active.blur()
}

/**
 * True when the element is part of the app under edit (not chrome).
 *
 * `Element`, not `HTMLElement`: every lucide icon is an `SVGElement`, and under
 * a component-boundary model each one is an instance root. Narrowing here used
 * to make a click on an icon *clear* the selection and let the app navigate.
 * Read classes off these with `getAttribute("class")` — `SVGElement.className`
 * is an `SVGAnimatedString`, not a string.
 */
export function isCanvasElement(node: EventTarget | null): node is Element {
  if (!(node instanceof Element)) return false
  if (isChrome(node)) return false
  return node !== document.documentElement && node !== document.body
}

const HIT_SLOP = 1

/**
 * True when `(x, y)` lies inside `element`'s own viewport border box (with 1px
 * sub-pixel rounding tolerance).
 *
 * `document.elementsFromPoint(x, y)` and pointer `event.target` report an
 * element whenever the pointer lands on its `::before`/`::after` pseudo-element,
 * so stretched-link cards (`.card-title-btn::after { position: absolute; inset: 0 }`)
 * put the title button ahead of the illustration, description, and card body even
 * when the pointer is hundreds of pixels outside the title button's own box.
 */
export function boxContainsPoint(element: Element, x: number, y: number): boolean {
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  return (
    x >= rect.left - HIT_SLOP &&
    x <= rect.right + HIT_SLOP &&
    y >= rect.top - HIT_SLOP &&
    y <= rect.bottom + HIT_SLOP
  )
}

export function clear(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild)
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Whether one margin side is `auto`. `getComputedStyle` reports the used
 * pixels, so the keyword is read from the inline value first, then from the
 * computed style map where the engine has one; without it (Firefox) only the
 * inline value counts.
 */
export function isAutoMargin(element: Element, side: string): boolean {
  const property = `margin-${side}`
  const inline = (element as HTMLElement).style?.getPropertyValue(property)
  if (inline) return inline.trim() === "auto"
  try {
    return String(element.computedStyleMap?.().get(property) ?? "") === "auto"
  } catch {
    return false
  }
}

export type Inset = "left" | "right" | "top" | "bottom"

/**
 * The Tailwind utilities that set a side: its own, the axis inset and
 * `inset-*`, but not v4's `inset-shadow-*` and `inset-ring-*`, which are shadows.
 */
const INSET_CLASS: Record<Inset, RegExp> = {
  left: /^(?:left|inset-x|inset(?!-[xy]-|-shadow-|-ring-))-(?!auto$)/,
  right: /^(?:right|inset-x|inset(?!-[xy]-|-shadow-|-ring-))-(?!auto$)/,
  top: /^(?:top|inset-y|inset(?!-[xy]-|-shadow-|-ring-))-(?!auto$)/,
  bottom: /^(?:bottom|inset-y|inset(?!-[xy]-|-shadow-|-ring-))-(?!auto$)/,
}

/**
 * Whether the page sets one inset of an element, to anything but `auto`.
 *
 * `getComputedStyle` reports the used pixels of an `auto` side on a positioned
 * element, so the keyword comes from the computed style map, which answers
 * for a rule wherever it lives: inline, a class or a stylesheet. Without one
 * (Firefox) only an inline value or a utility class counts.
 */
export function insetSet(element: Element, side: Inset): boolean {
  try {
    const map = element.computedStyleMap?.()
    if (map) return String(map.get(side) ?? "auto") !== "auto"
  } catch {
    // An element the engine does not style answers as if it had no map.
  }
  const inline = (element as HTMLElement).style?.getPropertyValue(side).trim() ?? ""
  if (inline && inline !== "auto") return true
  return Array.from(element.classList).some((name) => INSET_CLASS[side].test(baseUtility(name)))
}

/** What makes a box the containing block of its absolutely positioned descendants. */
const HOLDS = ["transform", "translate", "rotate", "scale", "filter", "perspective", "backdrop-filter"]

/**
 * Whether an absolutely positioned element is laid out against the window:
 * no ancestor below the root holds it. The root's padding is the editor's
 * insets, so the used offsets of such an element at its static position
 * count the rulers and the panels, which the page does not have, and an end
 * side is measured from the editor window's edge. Walked by hand rather than
 * read from `offsetParent`, which jsdom leaves null; a holder this list does
 * not know reads as the window, which only costs the old `translate` path.
 */
export function heldByWindow(element: Element): boolean {
  for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (style.position && style.position !== "static") return false
    if (HOLDS.some((property) => !["", "none"].includes(style.getPropertyValue(property).trim()))) return false
    if (/layout|paint|strict|content/.test(style.getPropertyValue("contain"))) return false
    if (/transform|translate|rotate|scale|filter|perspective/.test(style.getPropertyValue("will-change"))) return false
  }
  return true
}

/**
 * The side an absolutely positioned element is anchored by on one axis: the
 * one the page sets, the start when it sets both or only that one, else the
 * nearer edge of the containing block (the start on a tie), which is what a
 * developer would write. The Design tab's Position row shows this side and a
 * canvas move writes it, so the two never disagree. An element the window
 * holds takes the start: its far edge would be the editor window's.
 */
export function anchoredSide(element: Element, start: Inset, end: Inset): Inset {
  const fromStart = insetSet(element, start)
  if (insetSet(element, end) && !fromStart) return end
  if (fromStart || !(element instanceof HTMLElement) || heldByWindow(element)) return start
  const horizontal = start === "left"
  const parent = element.offsetParent as HTMLElement | null
  const room = horizontal ? parent?.clientWidth ?? window.innerWidth : parent?.clientHeight ?? window.innerHeight
  const before = horizontal ? element.offsetLeft : element.offsetTop
  const after = room - before - (horizontal ? element.offsetWidth : element.offsetHeight)
  return after < before ? end : start
}

/** Rounds to at most `places` decimals and drops trailing zeroes. */
export function round(value: number, places = 2): number {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

/**
 * Inline declarations as they stand, and the function that puts them back
 * exactly: an absent declaration and an empty one are different states, and
 * the first leaves the stylesheet in charge.
 */
export function saveInline(element: HTMLElement | SVGElement, properties: readonly string[]): () => void {
  const style = element.style
  const saved = properties.map((property) => ({
    property,
    value: style.getPropertyValue(property),
    priority: style.getPropertyPriority(property),
  }))
  return () => {
    for (const entry of saved) {
      if (entry.value) style.setProperty(entry.property, entry.value, entry.priority)
      else style.removeProperty(entry.property)
    }
  }
}

const transitionHolds = new WeakMap<Element, { count: number; restore: () => void }>()

/**
 * Turns the element's transitions off, and returns the function that turns
 * them back on once the browser has computed whatever changed in between.
 *
 * Ref-counted per element so nested or out-of-order releases never leave
 * `transition: none` pinned.
 */
export function holdTransitions(element: HTMLElement | SVGElement): () => void {
  let entry = transitionHolds.get(element)
  if (!entry) {
    const restore = saveInline(element, ["transition"])
    element.style.setProperty("transition", "none")
    entry = { count: 0, restore }
    transitionHolds.set(element, entry)
  }
  entry.count += 1
  let released = false
  return () => {
    if (released) return
    released = true
    const current = transitionHolds.get(element)
    if (!current) return
    current.count -= 1
    if (current.count > 0) return
    transitionHolds.delete(element)
    void element.getBoundingClientRect()
    current.restore()
  }
}
