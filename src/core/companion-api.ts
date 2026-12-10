/**
 * The window surface a companion script is allowed to drive.
 *
 * A companion (`server/companions.mjs`) is somebody else's dev-time tooling,
 * loaded onto the page beside this editor. Marking its chrome trusted is enough
 * for it to be CLICKABLE — the canvas stops mistaking its buttons for the app's
 * — but it is not enough for it to WORK, because the interesting companions are
 * the ones that want the page itself: an annotation toolbar's whole gesture is
 * clicking the app, and in `inspecting` mode this editor swallows exactly that.
 *
 * Both tools arming at once is not a state either of them can resolve. One
 * click cannot both select a paragraph and pin a note to it, and whichever
 * listener ran first would decide it by registration order — a coin toss the
 * user cannot see, cannot predict, and would experience as the other tool being
 * broken.
 *
 * So the pointer is claimed, explicitly. `interactive` already means "the app
 * gets the click, not the editor"; a claim is that mode held for as long as
 * somebody needs it and handed back afterwards, which is a thing the user could
 * do by hand and should not have to remember to.
 *
 * The user still outranks the claim. Pressing Inspect while a companion holds
 * the pointer puts the editor back into inspecting — the release then leaves it
 * alone rather than yanking the mode out from under the person who just chose
 * it. A companion that finds itself ignored re-claims the next time it arms,
 * which is the same gesture that claimed it the first time: claiming a name it
 * already holds puts the editor back into `interactive`.
 *
 * Every mode write here is the store's PURE `setMode`. A companion is not a
 * person choosing a mode, so it never opens or retabs the inspector the way
 * the toolbar's buttons do (`EditorContext.chooseMode`); a release that threw
 * open a panel the person had closed would be the surprise this API exists to
 * prevent.
 *
 *   unclaimed          --claim(n)-->            claimed(restoreTo = mode)
 *   claimed            --claim(other)-->        claimed
 *   claimed            --person picks a mode--> claimed, overridden
 *   claimed, overridden --claim(held n)-->      claimed (interactive again)
 *   claimed            --release(last)-->       unclaimed, mode restored
 *   claimed, overridden --release(last)-->      unclaimed, mode left alone
 */

import type { EditorContext } from "./context"
import { editorMode, getState, modeChanged, setCompanionClaimed, setMode, type EditorMode } from "./store"

export type CompanionState =
  | { kind: "unclaimed" }
  | { kind: "holding"; claims: Set<string>; restoreTo: EditorMode }
  | { kind: "overridden"; claims: Set<string> }

interface CompanionApi {
  /** Bumped when an existing member changes shape. Companions may check it. */
  version: 1
  mode(): EditorMode
  setMode(mode: EditorMode): void
  /**
   * Holds the editor in `interactive` for as long as the claim is held, so the
   * caller's own click handling reaches the page. Returns the release, which is
   * safe to call more than once.
   */
  claimPointer(name: string): () => void
  /**
   * Called whenever the mode changes, with the new one. Returns an unsubscribe.
   *
   * The half of the bargain a claim cannot cover. A claim says "I am taking the
   * pointer"; this says "you have just taken it back" — the user pressing
   * Inspect while a companion is armed. Without it the companion is still armed
   * and both tools answer the same click, which is the one state this API
   * exists to make unreachable. The listener is where a companion disarms.
   */
  onModeChange(listener: (mode: EditorMode) => void): () => void
}

declare global {
  interface Window {
    __DEZZI__?: CompanionApi
  }
}

let disposeCurrent: (() => void) | null = null

export function installCompanionApi(context: EditorContext): () => void {
  disposeCurrent?.()

  let companion: CompanionState = { kind: "unclaimed" }
  let internalWrite = false
  const writeMode = (mode: EditorMode) => {
    internalWrite = true
    try {
      setMode(mode)
    } finally {
      internalWrite = false
    }
  }

  const unsubscribe = context.subscribe((next, previous) => {
    if (internalWrite || companion.kind !== "holding" || !modeChanged(next, previous)) return
    companion = { kind: "overridden", claims: companion.claims }
    setCompanionClaimed(false)
  })

  const release = (name: string): void => {
    if (companion.kind === "unclaimed" || !companion.claims.delete(name) || companion.claims.size > 0) return
    const ending = companion
    companion = { kind: "unclaimed" }
    setCompanionClaimed(false)
    if (ending.kind === "holding" && ending.restoreTo !== "interactive" && editorMode() === "interactive") {
      writeMode(ending.restoreTo)
    }
  }

  const api: CompanionApi = {
    version: 1,
    mode: () => editorMode(),
    setMode,
    claimPointer(name) {
      if (companion.kind === "holding") {
        companion.claims.add(name)
      } else {
        const claims = companion.kind === "overridden" ? companion.claims : new Set<string>()
        claims.add(name)
        companion = { kind: "holding", claims, restoreTo: getState().spaceHold ?? editorMode() }
      }
      setCompanionClaimed(true)
      if (editorMode() !== "interactive" || getState().spaceHold !== null) writeMode("interactive")
      return () => release(name)
    },
    onModeChange(listener) {
      let last = editorMode()
      return context.subscribe(() => {
        const next = editorMode()
        if (next === last) return
        last = next
        listener(next)
      })
    },
  }

  window.__DEZZI__ = api
  const dispose = (): void => {
    unsubscribe()
    companion = { kind: "unclaimed" }
    setCompanionClaimed(false)
    if (window.__DEZZI__ === api) delete window.__DEZZI__
    if (disposeCurrent === dispose) disposeCurrent = null
  }
  return (disposeCurrent = dispose)
}
