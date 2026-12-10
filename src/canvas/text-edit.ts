/**
 * Text typed on the page becomes a note.
 *
 * Double-clicking a text layer starts the vendored engine's own editor: it
 * makes the element `contenteditable`, lets the designer type, and ends on
 * Enter, Escape or blur. The engine kept that edit in a list of its own for an
 * "Apply to code" that no longer runs, so nothing in the Changes tab ever heard
 * about it. This watches the same session from outside — the element turning
 * editable, then turning back — and hands the before and after to the writer,
 * which makes it a note and an undo step like any other edit.
 *
 * Watched rather than patched into the engine, because the engine is a pinned
 * minified bundle and the session is visible from the DOM alone.
 *
 * Only while the selection owns the pointer. In interactive mode the
 * double-click is the app's: an app whose own double-click makes a field
 * editable (rename in place) passed every other check here, and the
 * designer's typing in the app became a note, an undo step and a selection
 * while the editor claimed to be out of the way.
 */

import { isChrome, listen } from "../core/dom"
import { withDezziListeners } from "../core/focus"
import { editorStandDownChanged, selectionOwnsInput, subscribe } from "../core/store"
import type { EditorContext } from "../core/context"
import type { LayerElement, Selection } from "../core/types"
import type { Writer } from "../core/writer"

/** How long after a double-click the engine's editor takes focus, at most. */
const DOUBLE_CLICK_WINDOW_MS = 1000

type TextEditState =
  | { kind: "idle" }
  | { kind: "armed"; at: number; root: Element; preEditable: boolean }
  | { kind: "editing"; element: HTMLElement; before: { text: string; html: string }; watcher: MutationObserver }

export function installTextEditNotes(context: EditorContext, writer: Writer): () => void {
  let state: TextEditState = { kind: "idle" }

  const selectionOf = (element: HTMLElement): Selection | null => {
    const find = () => context.getState().selection.find((entry) => entry.element === element) ?? null
    const selected = find()
    if (selected) return selected
    context.selectMany([element as LayerElement])
    return find()
  }

  const finish = (): void => {
    if (state.kind !== "editing") return
    const { element, before, watcher } = state
    state = { kind: "idle" }
    watcher.disconnect()
    if (!element.isConnected) return
    const after = { text: element.textContent ?? "", html: element.innerHTML }
    if (after.text === before.text) return
    const selection = selectionOf(element)
    if (!selection) return
    writer.recordText(selection, before, after)
    // The Layers tree and the Design tab name a text layer by its words.
    context.refresh()
  }

  const onDblClick = (event: MouseEvent): void => {
    if (!selectionOwnsInput()) return
    const target = event.target
    if (!(target instanceof Element)) return
    // Double-clicking a word inside an active editing session selects that word
    // and must never mark the element as host-owned `preEditable`.
    if (state.kind === "editing" && state.element.contains(target)) return
    const host = target.closest("[contenteditable]")
    const preEditable = Boolean(host && host.getAttribute("contenteditable") !== "false")
    if (state.kind === "editing") finish()
    state = { kind: "armed", at: performance.now(), root: target, preEditable }
  }

  const onFocusIn = (event: FocusEvent): void => {
    const element = event.target
    if (!(element instanceof HTMLElement)) return
    if (element.getAttribute("contenteditable") !== "true") return
    if (isChrome(element)) return
    if (state.kind === "editing" && state.element === element) return
    if (!selectionOwnsInput()) return
    if (state.kind !== "armed") return
    if (state.preEditable || performance.now() - state.at > DOUBLE_CLICK_WINDOW_MS) {
      state = { kind: "idle" }
      return
    }
    const watcher = new MutationObserver(() => {
      if (element.getAttribute("contenteditable") !== "true") finish()
    })
    watcher.observe(element, { attributes: true, attributeFilter: ["contenteditable"] })
    state = {
      kind: "editing",
      element,
      before: { text: element.textContent ?? "", html: element.innerHTML },
      watcher,
    }
  }

  const onFocusOut = (event: FocusEvent): void => {
    if (state.kind === "editing" && event.target === state.element) finish()
  }

  const stops = [
    subscribe((next, previous) => {
      if (!editorStandDownChanged(next, previous)) return
      if (!selectionOwnsInput()) {
        if (state.kind === "editing") finish()
        else state = { kind: "idle" }
      }
    }),
    ...withDezziListeners(() => [
      listen(window, "dblclick", onDblClick, true),
      listen(window, "focusin", onFocusIn, true),
      listen(window, "focusout", onFocusOut, true),
    ]),
  ]

  return () => {
    finish()
    state = { kind: "idle" }
    for (const stop of stops) stop()
  }
}
