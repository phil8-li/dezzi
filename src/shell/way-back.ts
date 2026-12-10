/**
 * ⌘. from wherever focus is, and the Mac app's keys in both directions.
 *
 * ⌘. is the way back to a collapsed editor. `shell/shortcuts.ts` hears only
 * what reaches this window outside a text field, which is right for every
 * other key and left ⌘. dead in four places a page can put focus without the
 * designer choosing it:
 *
 *   - **A text field.** A composer that focuses itself on load, a search box,
 *     the editor's own layer filter. `everywhereShortcut` takes ⌘. out of the
 *     text-field gate, and this listener is what asks it.
 *   - **A frame.** A key goes to the focused frame's window and no other. A
 *     host that loads one of its own pages in a hidden frame, to index its
 *     routes say, and lets a field in there take focus sends every later key
 *     into a page nobody can see, until the designer happens to click
 *     somewhere. Every same-origin frame gets this listener as it loads.
 *   - **The Mac app's shell.** The editor is a cross-origin frame in it, so a
 *     key typed on the tab strip never arrives here. The shell posts every key
 *     it does not use itself (desktop/mac/shell-page.mjs), and this answers
 *     the editor's keys among them, ⌘. and the keymap's rows alike.
 *   - **A listener of the app's that swallows the key.** `index.ts` installs
 *     this at module scope, while the overlay script is still evaluating and
 *     before the app's own modules run, so it is the first keydown listener on
 *     the window and an app's `stopImmediatePropagation()` comes after it.
 *
 * The shell's own keys go the other way. ⌘1–9, ⌘T and ⌘W are the app's tab
 * keys, and the shell puts focus in this frame, where it never hears them, so
 * this hands them to it (`handToDesk`) from wherever focus is in the page.
 *
 * A cross-origin frame inside the app keeps its keys. Nothing on this page can
 * hear them.
 */

import { runCommand } from "../core/commands"
import { withDezziListeners } from "../core/focus"
import { everywhereShortcut, shortcutFor } from "../core/keymap"
import { getState } from "../core/store"
import { DESK_KEY_MESSAGE, handToDesk, isDeskOrigin } from "./desk"

/**
 * One function for every window it listens in, which is what keeps a window
 * from being answered twice: `addEventListener` ignores a listener it already
 * has, so adopting a frame again on its next `load` adds nothing.
 *
 * Before `boot` has registered the command, `runCommand` finds nothing to run
 * and the key is left to the page.
 *
 * A tab key handed to the desk is the desk's alone: nothing after this on the
 * window may answer it as well, the editor's keymap included.
 */
function answer(event: KeyboardEvent): void {
  if (handToDesk(event)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  const shortcut = everywhereShortcut(event)
  if (!shortcut || !runCommand(shortcut.command)) return
  event.preventDefault()
  event.stopPropagation()
}

/**
 * Listens in a frame's window, if this page may reach it.
 *
 * Reading `document` is the same-origin test: across origins it throws. A frame
 * that navigates gets a new window and leaves these listeners with the old one;
 * its next `load` comes through `onLoad` and adopts the new window.
 *
 * The tag is read rather than tested with `instanceof`, because a frame inside
 * a frame belongs to the inner window's `HTMLIFrameElement`, not this one's.
 */
function adopt(node: EventTarget | Element | null): void {
  const frame = node as HTMLIFrameElement | null
  if (frame?.tagName !== "IFRAME" && frame?.tagName !== "FRAME") return
  let win: Window | null
  try {
    win = frame.contentWindow
    if (!win?.document) return
  } catch {
    return
  }
  listen(win)
}

/**
 * `load` does not bubble, but capture runs for every event, so one listener on
 * a document sees each frame in it load. On the document, not the window: the
 * DOM stops a `load` at the document, so a window never hears one from a frame.
 * Images load through here too, and `adopt` turns them away on the tag.
 */
function onLoad(event: Event): void {
  adopt(event.target)
}

/**
 * For a frame that takes focus before it has finished loading.
 *
 * Focus moving into a frame blurs the window around it, and by then
 * `activeElement` is the frame, or the shadow host it sits in.
 */
function onBlur(event: Event): void {
  let active = (event.currentTarget as Window).document.activeElement
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  adopt(active)
}

function listen(win: Window): void {
  withDezziListeners(() => {
    win.addEventListener("keydown", answer, true)
    win.addEventListener("blur", onBlur)
  })
  win.document.addEventListener("load", onLoad, true)
  for (const frame of win.document.querySelectorAll("iframe, frame")) adopt(frame)
}

/** Rows a key handed over by the desk never runs; see `onMessage`. */
const RELAY_REFUSED = new Set(["notes.send"])

/**
 * A key the Mac app's shell heard and handed over.
 *
 * Only from the window this one is framed in, and only from the desk's origin
 * (`isDeskOrigin`). The press is rebuilt as an event so the keymap matches it
 * exactly as it would a key typed here, under the same gates: ⌘. from
 * anywhere, every other row only while the editor is shown. Rows the canvas
 * owns (Escape, Enter, Tab, Delete, the arrows) are not answered: on the strip
 * those keys are the strip's. Nor is ⌘↵ (`notes.send`): a send starts work in
 * the designer's name, so it comes only from a key typed in the editor, never
 * from a message, and on the desk page ⌘↵ is the desk's.
 */
function hasOpenModalDialog(): boolean {
  for (const dialog of Array.from(document.querySelectorAll("dialog[open]"))) {
    try {
      if (dialog.matches(":modal")) return true
    } catch {
      return true
    }
  }
  return false
}

function onMessage(event: MessageEvent): void {
  if (window.parent === window || event.source !== window.parent) return
  if (!isDeskOrigin(event.origin)) return
  const data: unknown = event.data
  if (typeof data !== "object" || data === null) return
  const key = data as Record<string, unknown>
  if (key.type !== DESK_KEY_MESSAGE) return
  const press = new KeyboardEvent("keydown", {
    key: String(key.key ?? ""),
    code: String(key.code ?? ""),
    metaKey: key.metaKey === true,
    ctrlKey: key.ctrlKey === true,
    shiftKey: key.shiftKey === true,
    altKey: key.altKey === true,
  })
  const everywhere = everywhereShortcut(press)
  if (everywhere) {
    if (!RELAY_REFUSED.has(everywhere.command)) runCommand(everywhere.command)
    return
  }
  const state = getState()
  if (state.canvasView || hasOpenModalDialog()) return
  const shortcut = shortcutFor(press, state.chromeHidden)
  if (shortcut && !RELAY_REFUSED.has(shortcut.command)) runCommand(shortcut.command)
}

export function installWayBack(): void {
  listen(window)
  window.addEventListener("message", onMessage)
}
