/**
 * Boot-only shell stylesheet and ordered lazy stylesheet slot loader.
 *
 * Kept separate from `src/core/css.ts` so `src/shell/shell.ts` (and therefore
 * `dist/dezzi.js`) bundles only the first-paint rules (~90 KB vs 212 KB full
 * `shellCss`), while non-boot surfaces and lazy ESM chunks inject their own
 * sheets in exact `LAZY_SHEET_ORDER` cascade precedence via `ensureSheet()`.
 */

import { baseCss } from "./css/base"
import { iconsCss } from "./css/icons"
import { toolbarCss } from "./css/toolbar"
import { panelsCss } from "./css/panels"
import { inspectorCss } from "./css/inspector"
import { leftTabsCss } from "./css/left-tabs"
import { macAppCss } from "./css/mac-app"
import { layersCss } from "./css/layers"
import { canvasCss } from "./css/canvas"
import { launcherCss } from "./css/launcher"
import { tooltipCss } from "./css/tooltip"

/**
 * First-paint stylesheets only (~90 KB stripped vs 212 KB full `shellCss`).
 * Includes `launcherCss` (2.5 KB) because `<button class="de-launcher">` is
 * mounted inside `.de-root` at boot and relies on `visibility: hidden; opacity: 0`
 * plus its resting scale for its 60ms entrance transition on first hide.
 */
export const bootShellCss =
  baseCss +
  iconsCss +
  toolbarCss +
  panelsCss +
  inspectorCss +
  leftTabsCss +
  macAppCss +
  layersCss +
  canvasCss +
  launcherCss +
  tooltipCss

/**
 * Non-first-paint stylesheets, in their exact source cascade order from
 * `shellCss`. `ensureSheet()` inserts each `<style id="dezzi-sheet-${name}">`
 * in this order regardless of which panel or popover opens first.
 */
export const LAZY_SHEET_ORDER = [
  "avatar",
  "app-chooser",
  "annotations",
  "options",
  "libraries",
  "lint",
  "lint-markers",
  "launcher",
  "token-picker",
  "variants",
  "shortcuts",
] as const

export type LazySheetName = (typeof LAZY_SHEET_ORDER)[number]

const LAZY_SHEET_INDEX = new Map<LazySheetName, number>(
  LAZY_SHEET_ORDER.map((name, index) => [name, index])
)

const SHEET_ATTR = "data-de-sheet"
const SHELL_STYLE_ID = "dezzi-shell-style"
const slotRoots = new WeakMap<Document, HTMLElement>()
let fallbackResolver: ((name: LazySheetName) => string) | null = null

/** Registers a fallback text lookup for callers that invoke `ensureSheet(name)` without CSS text. */
export function registerLazySheetResolver(fn: (name: LazySheetName) => string): void {
  fallbackResolver = fn
}

/** Registers `head` as the target for ordered lazy `<style data-de-sheet>` insertion. */
export function installSheetSlots(head: HTMLElement): void {
  if (head.ownerDocument) slotRoots.set(head.ownerDocument, head)
}

/**
 * Ensures the lazy stylesheet `name` is mounted in `head` in exact
 * `LAZY_SHEET_ORDER` cascade precedence. Idempotent: repeat calls return the
 * existing `<style>` element without touching the DOM.
 */
export function ensureSheet(
  name: LazySheetName,
  css?: string,
  head?: HTMLElement
): HTMLStyleElement | null {
  const target = head ?? slotRoots.get(document) ?? (document.getElementById(SHELL_STYLE_ID) ? document.head : null)
  if (!target) return null
  const existing = target.querySelector<HTMLStyleElement>(`style[${SHEET_ATTR}="${name}"]`)
  if (existing) return existing
  const index = LAZY_SHEET_INDEX.get(name)
  if (index === undefined) return null
  const text = css ?? fallbackResolver?.(name)
  if (text === undefined) return null

  const style = (target.ownerDocument ?? document).createElement("style")
  style.id = `dezzi-sheet-${name}`
  style.setAttribute(SHEET_ATTR, name)
  style.textContent = text

  // Insert before the first already-mounted sheet that comes later in `LAZY_SHEET_ORDER`.
  let before: Element | null = null
  for (let i = index + 1; i < LAZY_SHEET_ORDER.length; i += 1) {
    const later = target.querySelector(`style[${SHEET_ATTR}="${LAZY_SHEET_ORDER[i]}"]`)
    if (later) {
      before = later
      break
    }
  }
  if (before) {
    target.insertBefore(style, before)
    return style
  }

  // Otherwise insert right after the last earlier lazy sheet, or right after `#dezzi-shell-style`.
  let afterNode: Element | null = null
  for (let i = index - 1; i >= 0; i -= 1) {
    const earlier = target.querySelector(`style[${SHEET_ATTR}="${LAZY_SHEET_ORDER[i]}"]`)
    if (earlier) {
      afterNode = earlier
      break
    }
  }
  if (!afterNode) afterNode = target.querySelector(`#${SHELL_STYLE_ID}`)
  if (afterNode && afterNode.parentNode === target) {
    target.insertBefore(style, afterNode.nextSibling)
  } else {
    target.append(style)
  }
  return style
}

/** Removes all lazy `<style data-de-sheet>` elements mounted in `head`. */
export function removeLazySheets(head: HTMLElement = slotRoots.get(document) ?? document.head): void {
  if (!head) return
  for (const style of head.querySelectorAll(`style[${SHEET_ATTR}]`)) style.remove()
}
