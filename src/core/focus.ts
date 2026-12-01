/**
 * Focus the editor moves itself, without lighting a keyboard ring for a mouse.
 *
 * The editor forces focus constantly. `shell.ts` refocuses the control under
 * every pointerdown on our chrome, because the vendor's document guard eats the
 * native default action; menus focus their first row when they open; closing a
 * popover puts focus back on the trigger that opened it. All of that is
 * *script* focus, and script focus is where `:focus-visible` stops being free.
 *
 * An engine cannot see what a script focus was for, so Chrome keeps the ring:
 * measured in Chrome 153, `button.focus()` during a plain mouse click makes the
 * button match `:focus-visible`, and every toolbar button the user clicked wore
 * the 2px accent ring that is supposed to mean "you are navigating by
 * keyboard". The stylesheets were never at fault — every ring in `core/css` is
 * already keyed on `:focus-visible` rather than `:focus`.
 *
 * So the modality is tracked here, in one place, and spent twice. `focusVisible`
 * on the focus call is the precise half — the one channel for telling an engine
 * what a script focus was for, and it is honoured exactly: measured in the same
 * build, `false` suppresses the ring and `true` keeps it. One stylesheet rule
 * keyed on the same modality is the blunt half, and it is not redundant: it
 * covers the control that is ALREADY focused, where there is no focus change
 * for an option to ride on, and the engines that do not implement the option.
 *
 * The rule is live, which makes this a statement about the gesture rather than
 * about the instant focus moved: reach for the mouse and the ring goes, press a
 * key and it returns on whatever still holds focus.
 */

import { CHROME_ATTR } from "./dom"

/** `lib.dom` has no `focusVisible` yet; the engines that matter do. */
interface ModalityFocusOptions extends FocusOptions {
  focusVisible?: boolean
}

/**
 * On `<html>`, not on our root: the rule below keys on an ancestor every piece
 * of chrome has, and the launcher is reparented out of `.de-root` when the
 * shell tears down.
 */
const MODALITY_ATTR = "data-de-modality"
const MODALITY_STYLE_ID = "designlayer-focus-modality"
/**
 * On whichever piece of chrome holds focus, and nothing else. The rule keys on
 * it rather than on the chrome attribute every control carries: a rule whose
 * subject is `[data-designlayer]` under `:root[…]` made each flip of the
 * modality restyle every control in the editor — about 1.5ms, landing on the
 * first key after a click, which is where Escape closing the board lives. Keyed
 * on an attribute one element carries, the flip restyles that one element.
 */
const FOCUS_ATTR = "data-de-focus"

let keyboard = false
let modalityActive = false
let shieldInstalled = false

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
])

function isTextField(node: EventTarget | null): boolean {
  if (!(node instanceof HTMLElement)) return false
  if (node.isContentEditable) return true
  if (node.tagName === "TEXTAREA") return true
  if (node.tagName === "INPUT") {
    return !NON_TEXT_INPUTS.has((node as HTMLInputElement).type.toLowerCase())
  }
  return false
}

function isProtectedChromeFocus(node: EventTarget | null): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false
  if (node.closest(`[${CHROME_ATTR}]`) === null) return false
  return node.closest(".de-ann-composer") !== null || isTextField(node) || node.tagName === "SELECT"
}

/** True when the last thing the user did was a key, not a pointer. Exported for test/focus-modality-cases.mjs. */
export function usingKeyboard(): boolean {
  return keyboard
}

/**
 * Keeps an app's modal focus trap or popup focus-outside handler from stealing
 * focus out of the note composer or the chrome's text fields.
 *
 * Modals in React and Angular apps listen on `document` or `window` in capture
 * phase for `focusin` and pull focus back inside the modal whenever it lands
 * outside; popovers listen for `focusin`/`focusout` to close and return focus
 * to their trigger. Installed at module scope in `src/index.ts`, this runs
 * ahead of both the app's `window` listeners and every `document` listener,
 * while leaving chrome-to-chrome `focusout` untouched so the editor's own
 * listeners still run.
 */
export function installChromeFocusShield(): void {
  if (shieldInstalled) return
  shieldInstalled = true

  const onFocusIn = (event: FocusEvent): void => {
    const target = event.composedPath?.()[0] ?? event.target
    if (!isProtectedChromeFocus(target)) return
    if (modalityActive && target.hasAttribute(CHROME_ATTR)) target.setAttribute(FOCUS_ATTR, "")
    Event.prototype.stopImmediatePropagation.call(event)
  }

  const onFocusOut = (event: FocusEvent): void => {
    const leaving = event.composedPath?.()[0] ?? event.target
    if (leaving instanceof Element && leaving.closest(`[${CHROME_ATTR}]`) !== null) return
    if (!isProtectedChromeFocus(event.relatedTarget)) return
    // Stop before `document` and app containers (which dismiss popovers on
    // focus-outside), while letting `window` capture listeners such as
    // `canvas/text-edit.ts` still close an active inline text session.
    Event.prototype.stopPropagation.call(event)
  }

  window.addEventListener("focusin", onFocusIn, true)
  window.addEventListener("focusout", onFocusOut, true)
}

/**
 * Focuses one of our own controls, with the ring the gesture earned.
 *
 * Takes a nullable element because most callers are reaching into a map or a
 * query that may legitimately come back empty — `focusControl(rowFor(el))`
 * reads better than the `?.focus()` chain it replaces, and keeps the modality
 * decision in one place rather than at twenty call sites.
 *
 * CONTROLS. The bare `focus()` calls left in the chrome are of two other
 * kinds, and neither is an oversight. Most focus a TEXT ENTRY to be typed into
 * (a filter, a search, a path field, the note composer): their focus reads as
 * a caret and a border, never as an outline ring, so there is nothing here for
 * the modality to decide, and some commit their value on `blur`, which makes
 * their focus the last thing worth routing through a shared helper. The rest
 * move focus INTO or BACK OUT OF a container (the shortcuts sheet's card and
 * the control it returns to, the board, a dialog), where the focused node is a
 * landing spot rather than a control the gesture pressed. Grep `.focus(` for
 * the current list; a new control-focus belongs here.
 */
export function focusControl(
  element: HTMLElement | null | undefined,
  options: FocusOptions = {}
): void {
  if (!element) return
  // Text fields always earn `:focus-visible` on pointer clicks too: Chrome
  // honours `focusVisible: false` even on a `<textarea>`, which erased the
  // composer's accent border the moment the field was clicked.
  if (isTextField(element)) {
    element.focus(options)
    return
  }
  const withModality: ModalityFocusOptions = { ...options, focusVisible: keyboard }
  element.focus(withModality)
}

/**
 * The second half: no keyboard ring anywhere in our chrome while the pointer is
 * what the user is driving with.
 *
 * The focus option above cannot cover two cases on its own, and both are ones a
 * user meets.
 *
 * The first is a control that is ALREADY focused. Click the button you just
 * tabbed to and `focus()` is a no-op — no focus change, so nothing reads the
 * option, so the ring the keyboard earned stays on through a gesture that is no
 * longer the keyboard's. A page without our guard never shows this, because
 * there the click's own default action does the update this rule now does.
 *
 * The second is an engine that does not implement `focusVisible` at all (Safari,
 * as of writing), where the option is ignored in silence.
 *
 * `!important` because it has to beat sixty per-component rules it knows
 * nothing about, and `outline` only: the two-tone marker rings pair their
 * outline with a `box-shadow` halo, and blanking `box-shadow` here would take
 * the marker's own drop shadow with it, which is not focus state at all. In
 * Chrome and Firefox the option has already stopped those halos one step
 * earlier, by keeping the element from matching `:focus-visible`.
 */
function installModalityRule(): void {
  if (document.getElementById(MODALITY_STYLE_ID)) return
  const style = document.createElement("style")
  style.id = MODALITY_STYLE_ID
  style.textContent =
    `:root[${MODALITY_ATTR}="pointer"] [${FOCUS_ATTR}]:focus-visible { outline: none !important; }`
  document.head.append(style)
}

function setModality(next: boolean): void {
  if (next === keyboard) return
  keyboard = next
  document.documentElement.setAttribute(MODALITY_ATTR, next ? "keyboard" : "pointer")
}

/**
 * Starts watching what the user is driving with.
 *
 * Window capture, so the answer is already correct by the time anything else on
 * the same gesture asks: `shell.ts` forces focus from its own window-capture
 * pointerdown listener, and a modality read one listener too late would be the
 * previous gesture's.
 */
export function installFocusModality(): () => void {
  const onKey = () => setModality(true)
  const onPointer = () => setModality(false)
  // Only chrome is marked, which is all the rule above ever applied to. A
  // focus inside a shadow root reaches here retargeted to its host, which is
  // the element `:focus-visible` can match from this document.
  const mark = (target: EventTarget | null) => {
    if (target instanceof Element && target.hasAttribute(CHROME_ATTR)) target.setAttribute(FOCUS_ATTR, "")
  }
  const onFocusIn = (event: FocusEvent) => mark(event.target)
  const onFocusOut = (event: FocusEvent) => {
    if (event.target instanceof Element) event.target.removeAttribute(FOCUS_ATTR)
  }

  window.addEventListener("keydown", onKey, true)
  window.addEventListener("pointerdown", onPointer, true)
  document.addEventListener("focusin", onFocusIn, true)
  document.addEventListener("focusout", onFocusOut, true)
  mark(document.activeElement)

  // Pointer first: nobody has touched anything yet, and a ring on whatever the
  // editor focuses at boot is the exact thing this module exists to prevent.
  modalityActive = true
  document.documentElement.setAttribute(MODALITY_ATTR, "pointer")
  installModalityRule()

  return () => {
    modalityActive = false
    window.removeEventListener("keydown", onKey, true)
    window.removeEventListener("pointerdown", onPointer, true)
    document.removeEventListener("focusin", onFocusIn, true)
    document.removeEventListener("focusout", onFocusOut, true)
    document.querySelector(`[${FOCUS_ATTR}]`)?.removeAttribute(FOCUS_ATTR)
    document.documentElement.removeAttribute(MODALITY_ATTR)
    document.getElementById(MODALITY_STYLE_ID)?.remove()
    // Back to the state an install starts in, so a re-install's first keydown
    // is not a no-op against a stale `keyboard`.
    keyboard = false
  }
}
