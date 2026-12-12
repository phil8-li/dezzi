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

import { after, CHROME_ATTR, EDITOR_ROOT_SELECTOR, isChrome, listen } from "./dom"
import { editorOwnsInput, getState } from "./store"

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
const MODALITY_STYLE_ID = "dezzi-focus-modality"
/**
 * On whichever piece of chrome holds focus, and nothing else. The rule keys on
 * it rather than on the chrome attribute every control carries: a rule whose
 * subject is `[data-dezzi]` under `:root[…]` made each flip of the
 * modality restyle every control in the editor — about 1.5ms, landing on the
 * first key after a click, which is where Escape closing the board lives. Keyed
 * on an attribute one element carries, the flip restyles that one element.
 */
const FOCUS_ATTR = "data-de-focus"

let keyboard = false
let shieldInstalled = false
let dezziListenerDepth = 0
let selectionBlocksPage: () => boolean = () => false
let notesBlocksPage: () => boolean = () => false
let chromeTextDrag = false

const words = (text: string) => new Set(text.split(" "))
const SHIELDED_POINTER_EVENTS = words("pointerdown pointerup pointercancel mousedown mouseup click dblclick auxclick contextmenu touchstart touchend touchcancel")
const SHIELDED_FOCUS_EVENTS = words("focusin focusout focus blur")
const SHIELDED_KEY_EVENTS = words("keydown keyup keypress")
const SHIELDED_TOGGLE_EVENTS = words("beforetoggle toggle")
const SHIELDED_CHROME_EVENTS = words("selectstart input beforeinput change compositionstart compositionupdate compositionend")
const SHIELDED_MOVE_EVENTS = words("mousemove pointermove")

const SHIELDED_EVENTS = new Set([
  ...SHIELDED_POINTER_EVENTS,
  ...SHIELDED_FOCUS_EVENTS,
  ...SHIELDED_KEY_EVENTS,
  ...SHIELDED_TOGGLE_EVENTS,
  ...SHIELDED_CHROME_EVENTS,
  ...SHIELDED_MOVE_EVENTS,
])

const BUBBLE_STOP_EVENTS = [
  ...SHIELDED_POINTER_EVENTS,
  ...SHIELDED_KEY_EVENTS,
  ...SHIELDED_CHROME_EVENTS,
  "focusin",
  "focusout",
]

const NON_TEXT_INPUTS = words("button checkbox color file hidden image radio range reset submit")

function isTextField(node: EventTarget | null): boolean {
  if (!(node instanceof HTMLElement)) return false
  if (node.isContentEditable) return true
  if (node.tagName === "TEXTAREA") return true
  if (node.tagName === "INPUT") {
    return !NON_TEXT_INPUTS.has((node as HTMLInputElement).type.toLowerCase())
  }
  return false
}

/** True when `node` sits inside Dezzi's own chrome or the vendor root, crossing shadow roots. */
function isDezziNode(node: EventTarget | null): boolean {
  let cur: Node | null = node instanceof Node ? node : null
  while (cur) {
    if (cur instanceof Element) {
      if (cur.closest(EDITOR_ROOT_SELECTOR) !== null) return true
      const root = cur.getRootNode()
      cur = typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot ? root.host : null
      continue
    }
    if (typeof ShadowRoot !== "undefined" && cur instanceof ShadowRoot) {
      cur = cur.host
      continue
    }
    cur = cur.parentElement
  }
  return false
}

function isDezziTarget(event: Event): boolean {
  const path = typeof event.composedPath === "function" ? event.composedPath() : []
  if (path.length > 0) {
    for (const node of path) {
      if (node instanceof Element && (node.hasAttribute(CHROME_ATTR) || node.id === "react-rewrite-root")) {
        return true
      }
    }
    return false
  }
  return isDezziNode(event.target)
}

function originElement(event: Event): Element | null {
  const origin = (typeof event.composedPath === "function" ? event.composedPath()[0] : null) ?? event.target
  if (origin instanceof Element) return origin
  return origin instanceof Node ? origin.parentElement : null
}

function editorBlocksCanvas(event: Event): boolean {
  if (isHostAction()) return false
  if (!editorOwnsInput()) return false
  const blocked = getState().annotating ? notesBlocksPage() : selectionBlocksPage()
  if (!blocked) return false
  // Host-configured dev GUIs (`trustedSelector`, e.g. Leva) stay interactive.
  if (isChrome(originElement(event))) return false
  return true
}

function matchesPopoverOpen(node: Element): boolean {
  try {
    return node.matches(":popover-open")
  } catch {
    return false
  }
}

function isAutoPopover(node: EventTarget | null): node is HTMLElement {
  if (!(node instanceof HTMLElement) || isDezziNode(node)) return false
  const value = node.getAttribute("popover")
  return value === "" || value === "auto"
}

export type PressShieldState =
  | { kind: "idle" }
  | { kind: "holding"; pointerId: number | null; generation: number; dismissed: Set<HTMLElement> }
  | { kind: "restoring"; generation: number; targets: Set<HTMLElement>; timer: ReturnType<typeof setTimeout> }

let pressShield: PressShieldState = { kind: "idle" }
let toggleGeneration = 0
const suppressedToggleTargets = new Map<EventTarget, number>()
let restoringPopover = false

/** True while a native `popover="auto"` light-dismissed during a shielded press awaits restore. */
export function isHoldingPopover(node: Element): boolean {
  if (pressShield.kind === "holding") return pressShield.dismissed.has(node as HTMLElement)
  if (pressShield.kind === "restoring") return pressShield.targets.has(node as HTMLElement)
  return false
}

function isSuppressedPopoverToggle(event: Event): boolean {
  if (restoringPopover) return true
  if (
    pressShield.kind === "holding" &&
    event.type === "beforetoggle" &&
    (event as Event & { newState?: string }).newState === "closed" &&
    isAutoPopover(event.target)
  ) {
    return true
  }
  return event.target !== null && suppressedToggleTargets.has(event.target)
}

/**
 * Whether host-app listeners should skip `event`.
 *
 * Dezzi lives in the same document as the app under edit, so a click on our
 * toolbar or panels — or a click on the page while Inspect or Notes owns input
 * — otherwise travels through the app's `window` and `document` capture/bubble
 * listeners (outside-press, focus-outside, Escape) and dismisses transient UI
 * such as context menus, dropdowns, popovers and modals before the designer can
 * comment on or adjust them.
 */
function shouldHideFromHost(event: Event): boolean {
  const { type } = event
  if (SHIELDED_POINTER_EVENTS.has(type)) {
    return isDezziTarget(event) || editorBlocksCanvas(event)
  }
  if (type === "focusin" || type === "focus") {
    return isDezziTarget(event)
  }
  if (type === "focusout" || type === "blur") {
    if (isDezziTarget(event)) return true
    return isDezziNode((event as FocusEvent).relatedTarget)
  }
  if (SHIELDED_KEY_EVENTS.has(type)) {
    return isDezziTarget(event)
  }
  if (SHIELDED_CHROME_EVENTS.has(type)) {
    return (type === "selectstart" && chromeTextDrag) || isDezziTarget(event)
  }
  if (SHIELDED_MOVE_EVENTS.has(type)) {
    return chromeTextDrag || isDezziTarget(event)
  }
  if (SHIELDED_TOGGLE_EVENTS.has(type)) {
    return isSuppressedPopoverToggle(event)
  }
  return false
}

/** Shields host pointer/mouse moves and selectstart while dragging text selection in a chrome field. */
export function setChromeDragShield(active: boolean): void {
  chromeTextDrag = active
}

/**
 * Lets the selection and annotation lanes declare whether they currently
 * intercept canvas pointer events, without pulling either lane into `core/`
 * and without blocking page clicks for a lane that is not mounted.
 */
export function setSelectionCanvasBlockGate(gate: () => boolean): void {
  selectionBlocksPage = gate
}

export function setNotesCanvasBlockGate(gate: () => boolean): void {
  notesBlocksPage = gate
}

let hostActionDepth = 0

/**
 * Runs a deliberate host-control action (such as clicking a discovered design
 * option button, radio or checkbox) past Inspect/Notes click blocking and the
 * vendor's document capture guard, so design options work live in every mode.
 */
export function withHostAction<T>(fn: () => T): T {
  hostActionDepth += 1
  try {
    return fn()
  } finally {
    hostActionDepth -= 1
  }
}

export function isHostAction(): boolean {
  return hostActionDepth > 0
}

/**
 * Runs `fn` with any `addEventListener` calls on shared targets (`window`,
 * `document`) marked as Dezzi's own, so the host event shield never skips them.
 */
export function withDezziListeners<T>(fn: () => T): T {
  dezziListenerDepth += 1
  try {
    return fn()
  } finally {
    dezziListenerDepth -= 1
  }
}

const shieldedRoots = new WeakSet<Element>()

/**
 * Stops pointer, key and focus events from bubbling past a chrome root into
 * `<body>`, `<dialog>`, `#root`, `document` or `window` (covering bubble
 * listeners and inline `on*` handlers attached before the shield booted).
 */
export function shieldChromeRoot(root: Node): void {
  if (!(root instanceof Element) || shieldedRoots.has(root)) return
  shieldedRoots.add(root)
  const stopBubble = (event: Event): void => {
    Event.prototype.stopPropagation.call(event)
  }
  withDezziListeners(() => {
    for (const type of BUBBLE_STOP_EVENTS) root.addEventListener(type, stopBubble)
  })
}

function eventTargetProto(): EventTarget | null {
  for (let proto = Object.getPrototypeOf(window); proto; proto = Object.getPrototypeOf(proto)) {
    if (Object.prototype.hasOwnProperty.call(proto, "addEventListener")) return proto as EventTarget
  }
  return null
}

function listenerCapture(options?: boolean | AddEventListenerOptions): boolean {
  return typeof options === "boolean" ? options : Boolean(options?.capture)
}

function listenerKey(type: string, options?: boolean | AddEventListenerOptions): string {
  return `${listenerCapture(options) ? "1" : "0"}:${type}`
}

function invokeListener(
  listener: EventListenerOrEventListenerObject,
  context: EventTarget,
  event: Event
): void {
  if (typeof listener === "function") listener.call(context, event)
  else listener.handleEvent(event)
}

/** True when the last thing the user did was a key, not a pointer. Exported for test/focus-modality-cases.mjs. */
export function usingKeyboard(): boolean {
  return keyboard
}

/**
 * Isolates Dezzi chrome gestures and intercepted canvas gestures from the host
 * app's event listeners so transient UI (menus, dropdowns, popovers, modals)
 * stays open when clicking Dezzi controls or selecting/annotating it.
 *
 * Installed at module scope in `src/index.ts`, ahead of the app's modules:
 *  1. Wraps `EventTarget.prototype.addEventListener` / `removeEventListener`
 *     for non-Dezzi listeners on shielded pointer, focus, key and popover-toggle
 *     events, preserving `{ once: true }`, `{ signal }`, `EventListenerObject`
 *     and native deduplication without stripping `isTrusted` or pointer capture
 *     from Dezzi's own controls.
 *  2. Stops host-to-chrome `focusout` and `blur` on `window` capture before
 *     `document`, `#root` (React `onBlur`) and the blurred element see them,
 *     while letting `window`-capture listeners such as `canvas/text-edit.ts`
 *     still finish an active inline text session.
 *  3. Restores native HTML `popover="auto"` elements light-dismissed by a
 *     shielded pointer press.
 */
export function installChromeFocusShield(): void {
  if (shieldInstalled) return
  shieldInstalled = true

  const proto = eventTargetProto()
  if (proto) {
    const nativeAdd = proto.addEventListener
    const nativeRemove = proto.removeEventListener
    type ByListener = WeakMap<EventListenerOrEventListenerObject, EventListener>
    const wrappedMap = new WeakMap<EventTarget, Map<string, ByListener>>()

    const getBucket = (target: EventTarget, key: string, create: boolean): ByListener | undefined => {
      let byKey = wrappedMap.get(target)
      if (!byKey) {
        if (!create) return undefined
        byKey = new Map()
        wrappedMap.set(target, byKey)
      }
      let byFn = byKey.get(key)
      if (!byFn && create) {
        byFn = new WeakMap()
        byKey.set(key, byFn)
      }
      return byFn
    }

    proto.addEventListener = function addEventListener(
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions
    ): void {
      if (
        !listener ||
        dezziListenerDepth > 0 ||
        !SHIELDED_EVENTS.has(type) ||
        (this !== window && !(this instanceof Node)) ||
        isDezziNode(this) ||
        (typeof options === "object" && options?.signal?.aborted)
      ) {
        return nativeAdd.call(this, type, listener, options)
      }

      const key = listenerKey(type, options)
      const byFn = getBucket(this, key, true)!
      if (byFn.has(listener)) return

      const once = typeof options === "object" && Boolean(options?.once)
      const capture = listenerCapture(options)
      const wrapped: EventListener = function (this: EventTarget, event: Event): void {
        if (!isDezziNode(this) && shouldHideFromHost(event)) return
        if (once) {
          if (byFn.get(listener) === wrapped) byFn.delete(listener)
          nativeRemove.call(this, type, wrapped, capture)
        }
        invokeListener(listener, this, event)
      }

      byFn.set(listener, wrapped)
      const signal = typeof options === "object" ? options?.signal : undefined
      if (signal) {
        nativeAdd.call(
          signal,
          "abort",
          () => {
            if (byFn.get(listener) === wrapped) byFn.delete(listener)
          },
          { once: true }
        )
      }
      const nativeOptions = once ? { ...(options as AddEventListenerOptions), once: false } : options
      nativeAdd.call(this, type, wrapped, nativeOptions)
    }

    proto.removeEventListener = function removeEventListener(
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions
    ): void {
      if (listener && SHIELDED_EVENTS.has(type)) {
        const byFn = getBucket(this, listenerKey(type, options), false)
        const wrapped = byFn?.get(listener)
        if (wrapped) {
          byFn!.delete(listener)
          nativeRemove.call(this, type, wrapped, options)
          return
        }
      }
      nativeRemove.call(this, type, listener, options)
    }
  }

  const restoreTargets = (targets: Set<HTMLElement>, generation: number): void => {
    if (!targets.size) return
    const list = [...targets]
    targets.clear()
    restoringPopover = true
    try {
      for (const pop of list) {
        if (pop.isConnected && !matchesPopoverOpen(pop) && typeof pop.showPopover === "function") pop.showPopover()
      }
    } catch {
      // Popover already removed or invalidated by host.
    } finally {
      restoringPopover = false
    }
    after(0, () => {
      for (const pop of list) if (suppressedToggleTargets.get(pop) === generation) suppressedToggleTargets.delete(pop)
    })
  }

  const flushPressShield = (): void => {
    const prev = pressShield
    if (prev.kind === "idle") return
    pressShield = { kind: "idle" }
    if (prev.kind === "restoring") {
      clearTimeout(prev.timer)
      restoreTargets(prev.targets, prev.generation)
    } else {
      restoreTargets(prev.dismissed, prev.generation)
    }
  }

  const onFocusLeave = (event: FocusEvent): void => {
    if (!isDezziTarget(event) && isDezziNode(event.relatedTarget)) Event.prototype.stopPropagation.call(event)
  }

  const onShieldPointerDown = (event: Event): void => {
    flushPressShield()
    if (!shouldHideFromHost(event)) return
    pressShield = {
      kind: "holding",
      pointerId: "pointerId" in event ? (event as PointerEvent).pointerId : null,
      generation: ++toggleGeneration,
      dismissed: new Set(),
    }
  }

  const onShieldBeforeToggle = (event: Event): void => {
    if (
      pressShield.kind !== "holding" ||
      (event as Event & { newState?: string }).newState !== "closed" ||
      !isAutoPopover(event.target)
    ) {
      return
    }
    pressShield.dismissed.add(event.target)
    suppressedToggleTargets.set(event.target, pressShield.generation)
  }

  const scheduleRestore = (): void => {
    if (pressShield.kind !== "holding") return
    const { dismissed, generation } = pressShield
    if (!dismissed.size) {
      pressShield = { kind: "idle" }
      return
    }
    const timer = after(0, () => {
      if (pressShield.kind === "restoring" && pressShield.generation === generation) pressShield = { kind: "idle" }
      restoreTargets(dismissed, generation)
    })
    pressShield = { kind: "restoring", generation, targets: dismissed, timer }
  }

  const onShieldPointerUp = (event: Event): void => {
    if (pressShield.kind !== "holding") return
    if (pressShield.pointerId !== null && "pointerId" in event && (event as PointerEvent).pointerId !== pressShield.pointerId) return
    scheduleRestore()
  }

  withDezziListeners(() => {
    for (const [t, fn, cap] of [
      ["focusout", onFocusLeave, true],
      ["blur", onFocusLeave, true],
      ["blur", flushPressShield, false],
      ["pointerdown", onShieldPointerDown, true],
      ["pointerup", onShieldPointerUp, true],
      ["pointercancel", flushPressShield, true],
      ["contextmenu", scheduleRestore, true],
      ["dragend", flushPressShield, true],
    ] as Array<[string, EventListener, boolean]>) {
      window.addEventListener(t, fn, cap)
    }
    document.addEventListener("beforetoggle", onShieldBeforeToggle, true)
  })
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

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift"])
let disposeFocusModality: (() => void) | null = null

/**
 * Starts watching what the user is driving with.
 *
 * Window capture, so the answer is already correct by the time anything else on
 * the same gesture asks: `shell.ts` forces focus from its own window-capture
 * pointerdown listener, and a modality read one listener too late would be the
 * previous gesture's.
 */
export function installFocusModality(): () => void {
  // Single owner: tear down any prior install before wiring fresh listeners.
  disposeFocusModality?.()

  let focusedEl: Element | null = null
  const onKey = (event: KeyboardEvent) => {
    if (MODIFIER_KEYS.has(event.key)) return
    setModality(true)
  }
  const onPointer = () => setModality(false)
  const clearMarked = () => {
    if (focusedEl) {
      focusedEl.removeAttribute(FOCUS_ATTR)
      focusedEl = null
    }
  }
  // Only one chrome control carries `data-de-focus` at a time so hidden or
  // disabled elements that skipped `focusout` never leave stale marks behind.
  const mark = (target: EventTarget | null) => {
    if (focusedEl && focusedEl !== target) clearMarked()
    if (target instanceof Element && target.hasAttribute(CHROME_ATTR)) {
      target.setAttribute(FOCUS_ATTR, "")
      focusedEl = target
    }
  }
  const onFocusIn = (event: FocusEvent) => mark(event.target)
  const onFocusOut = (event: FocusEvent) => {
    if (event.target instanceof Element) event.target.removeAttribute(FOCUS_ATTR)
    if (event.target === focusedEl) focusedEl = null
  }

  const stops = withDezziListeners(() => [
    listen(window, "keydown", onKey as EventListener, true),
    listen(window, "pointerdown", onPointer, true),
    listen(document, "focusin", onFocusIn as EventListener, true),
    listen(document, "focusout", onFocusOut as EventListener, true),
  ])
  mark(document.activeElement)

  // Pointer first: nobody has touched anything yet, and a ring on whatever the
  // editor focuses at boot is the exact thing this module exists to prevent.
  document.documentElement.setAttribute(MODALITY_ATTR, "pointer")
  installModalityRule()

  let active = true
  const dispose = (): void => {
    if (!active) return
    active = false
    if (disposeFocusModality === dispose) disposeFocusModality = null
    for (const stop of stops) stop()
    clearMarked()
    for (const marked of Array.from(document.querySelectorAll(`[${FOCUS_ATTR}]`))) {
      marked.removeAttribute(FOCUS_ATTR)
    }
    document.documentElement.removeAttribute(MODALITY_ATTR)
    document.getElementById(MODALITY_STYLE_ID)?.remove()
    // Back to the state an install starts in, so a re-install's first keydown
    // is not a no-op against a stale `keyboard`.
    keyboard = false
  }
  disposeFocusModality = dispose
  return dispose
}
