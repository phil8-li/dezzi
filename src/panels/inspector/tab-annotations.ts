/**
 * Right panel, Annotations tab.
 *
 * The session's outbox, and the one door everything leaves by. A session in
 * this editor produces two kinds of intent — notes about what is wrong, and
 * edits that already fix part of it — and they used to leave separately, when
 * they left at all: notes had nowhere to go, and the change queue only ever
 * carried the subset of edits the writer could not spell in source. Handing an
 * agent one without the other is what makes it redo work that is done, or
 * guess at reasons it was never given.
 *
 * So this is one list in the order things happened. A direct edit in the
 * Design panel becomes a note here, written by the editor rather than typed:
 * the editor previews the change on the page and writes nothing to source, and
 * the agent makes every note, typed or written, in code.
 *
 * The settings live here rather than behind a preferences screen for the same
 * reason the queue lives in the panel rather than the toolbar: they are
 * settings ABOUT this list — how much it says, what color its markers are,
 * whether a handover empties it — and reading them anywhere else means reading
 * them away from the thing they describe.
 *
 * The tab is ONE SECTION, "Notes and edits", then the handover buttons, then
 * Settings, in one scrolling column with nothing pinned to the bottom edge.
 * Notes and edits share one list, one numbering (the same number the pin on the
 * canvas and the brief use), one undo timeline, one Copy and one send.
 *
 * Brief detail is the first row in Settings, and there is exactly ONE of it.
 */

import { isProjectSourcePath } from "../../core/bridge"
import { after, clear, el } from "../../core/dom"
import { holdScroll } from "../../core/scroll"
import { leaveRow } from "../../core/leave"
import { swapMark } from "../../core/swap-mark"
import { icon, type IconName } from "../../core/icons"
import { TIP_ATTR, TIP_WRAP_ATTR, tipAttrs } from "../../core/tooltip"
import {
  annotationSettings,
  markersVisible,
  onAnnotationsChange,
  onSettingsChange,
  updateSettings,
} from "../../annotations/store"
import { onEditsChange, removeEdit } from "../../annotations/journal"
import {
  NOT_FOUND_SENTENCE,
  NOT_FOUND_WORDS,
  changeIdsForSession,
  noteMissing,
  notFoundReason,
  onChangeStates,
  rowFinished,
  rowView,
  runLive,
  startChangeStates,
} from "../../annotations/change-state"
import { startLanding } from "../../annotations/landing"
import { OPTIONS_EVENT } from "../../annotations/options"
import { clearNotesStep, deleteNote, undoNoteStep } from "../../annotations/actions"
import {
  agentGroup,
  agentGroupKey,
  agentOptionValue,
  agentPolicy,
  agentProject,
  agentProjectKey,
  canSend,
  copyHandover,
  hasUnsent,
  optionChoicesFor,
  retryLastSend,
  unsentCount,
  needsAgent,
  onSendChange,
  sendActionLabel,
  sendMode,
  sendNow,
  sendReachable,
  sendState,
  sendTarget,
  sendTooltip,
  targetAgent,
  targetName,
} from "../../annotations/handover"
import { withDezziListeners } from "../../core/focus"
import { shortcutText } from "../../core/keymap"
import {
  agentConnected,
  agentConnection,
  agentOptions,
  agentProjectGroups,
  agentProjects,
  agentsListed,
  availableAgents,
  cardRun,
  loadAgentOptions,
  mcpAgentSeen,
  noteMcpAgent,
  onAgentRunChange,
  refreshAgents,
  setAgentConnected,
  type AgentConfigChoice,
  type AgentConfigOption,
} from "../../annotations/agent-run"
import { COPY_REFUSED, copyText } from "../../core/clipboard"
import { onComponentUsageChange, sharedComponentPlaces, sharedComponentWarning } from "../../core/component-usage"
import { withdrawEdit } from "../../core/withdraw"
import { editNoteText } from "../../annotations/edit-words"
import { drawingName, outboxItems, outboxNumbers } from "../../annotations/output"
import { marksLine } from "../../annotations/sketch"
import {
  AGENT_POLICIES,
  OUTPUT_DETAILS,
  SEND_MODES,
  type AgentPolicy,
  type AnnotationRecord,
  type AnnotationTarget,
  type EditRecord,
  type OutboxItem,
  type OutputDetail,
  type SendMode,
  type SendTarget,
} from "../../annotations/types"
import type { EditorContext } from "../../core/context"
import { hostName, inAgentPanel, onHostBridgeChange } from "../../shell/agent-host"
import { createArm } from "../arm"
import { section, selectField } from "./field"
import { runCard } from "./run-card"
import type { InspectorTab } from "./index"
import { tokens } from "../../core/tokens"
import { ACCENT_COLORS, accentHex, avatarToneDeclarations } from "../../core/accent-colors"
import {
  avatarCursorEnabled,
  currentAccent,
  onAccentChange,
  onAvatarCursorChange,
  setAccent,
  setAvatarCursor,
} from "../../core/accent"
import type { AvatarHandle } from "../../core/avatar"
import { ensureSheet } from "../../core/css-slots"
import { annotationsCss } from "../../core/css/annotations"
import { getChunkSync, loadChunk, preloadChunk } from "../../core/lazy-chunks"
import { plural } from "../../core/format"

/*
 * THE COMPONENTS SWITCH IS GONE, and nothing replaced it.
 *
 * It read "React components" or "Angular components" depending on the host,
 * which is the shape of a question the tool was already answering: the editor
 * detects its framework at startup and `output.ts` reads the stack either way
 * — fiber walk on React, `ng.getOwningComponent` on Angular. The only thing
 * the switch could do was make the brief worse, and it cost a row in a panel
 * where a row is expensive. The stack is always gathered now; how much of it
 * the brief prints is Output detail's job, which is a preference a designer
 * genuinely holds.
 */

/*
 * THE MARKER COLOUR PICKER IS GONE, and the setting it wrote is not.
 *
 * Seven swatches stood here, and before them a native `<input type="color">`.
 * What finished them off is that the choice was never one a designer came to
 * this panel to make: the pin is read by the person who dropped it, in the
 * session they dropped it in, and the shipped blue is legible on a white page
 * and a dark one alike. A row that is right by default is a row nobody opens
 * Settings for, and this block is small enough that every row in it has to
 * earn the line.
 *
 * `markerColor` is retired with it: the pin wears the chrome's indigo accent,
 * and `annotations/store.ts` drops a stored value like any other retired key.
 */

/**
 * What the cross on an edit row does: a real withdrawal (`core/withdraw.ts`).
 * The preview reverts and the note goes with it — so the label says that,
 * rather than "Remove".
 */
const DROP_EDIT = "Discard edit (reverts the page)"

/**
 * The same cross once a send carried the edit. It must not revert: the agent
 * may have landed the change, and the old value written back would hide what
 * the code gives (`core/withdraw.ts`). So it takes the row off the list and
 * the writer's preview off the page, and the page shows what the code gives.
 */
const REMOVE_SENT_EDIT = "Remove from list (takes the preview off)"

/**
 * The consequence, said on the button. A delete is a step on the editor's one
 * undo timeline (`annotations/actions.ts`), so Cmd+Z brings the note back, and
 * so does the Undo on the card the delete raises.
 */
const DELETE_NOTE = "Delete note (undo brings it back)"

/**
 * Said as "reopen", not "edit", because the note is written somewhere else.
 *
 * Pressing this does not turn the row into a field. It sends the reader back to
 * the page, to the bubble they wrote the note in, which may be scrolled off
 * screen. A button labelled "Edit" that moves the user's attention to another
 * surface without saying so is how a designer loses track of where they are.
 */
const EDIT_NOTE = "Edit on page"

/**
 * The two things this panel says to the canvas, and the whole of the coupling.
 *
 * A row and a pin are two drawings of one note, and the panel has no business
 * knowing how the second one is drawn — importing the marker layer to light a
 * pin would make the inspector depend on the overlay for a highlight. An event
 * on `window` is the seam: the panel states a fact about where the pointer is,
 * the canvas decides what that looks like, and neither can break the other's
 * build.
 *
 * `null` is a value in the hover contract rather than a second event, because
 * both halves have to land in one handler on the far side. A listener that only
 * ever hears "now this one" is how a highlight gets stuck on a row the pointer
 * left minutes ago.
 */
const HOVER_EVENT = "dezzi:annotation-hover"
const EDIT_EVENT = "dezzi:annotation-edit"
const FOCUS_EVENT = "dezzi:annotation-focus"

/**
 * The mirror, coming back the other way: the pointer is on a PIN.
 *
 * This is the reason `.de-ann-item--hover` exists at all rather than the list
 * leaning on CSS `:hover`. A pin hovered on the page has to light its row in a
 * panel the pointer is nowhere near, and no selector can express that.
 */
const MARKER_HOVER_EVENT = "dezzi:marker-hover"

/** The row carries its record's id so the mirror can find it without a map. */
const ITEM_ID = "data-item"

function announceHover(id: string | null): void {
  window.dispatchEvent(new CustomEvent(HOVER_EVENT, { detail: { id } }))
}

/** `3 notes`, `1 note`. Spelled out because the confirm has to count aloud. */
function noteWord(count: number): string {
  return plural(count, "note")
}

/**
 * The two things the clear-all button can say, and how long it stays asking.
 *
 * The second string is the same control saying what pressing it now means, and
 * it reverts on its own (`panels/arm.ts`, `ARMED_MS`): an armed button that
 * stayed armed would let a click ten minutes later empty the list without a word.
 */
/**
 * What the clear control takes: every note, and the edits that are finished
 * (Done, Adapted). An open edit stays, because taking it off withdraws a
 * change; a finished one is a receipt and leaves without touching the page.
 */
function clearWhat(notes: number, finished: number): string {
  const parts = [notes ? `all ${noteWord(notes)}` : null, finished ? plural(finished, "done edit") : null]
  return parts.filter(Boolean).join(" and ")
}

const CLEAR = {
  label: (count: number, finished = 0) =>
    finished ? `Delete ${clearWhat(count, finished)}` : count ? `Delete all ${noteWord(count)} (keeps edits)` : "Delete all notes",
  // The armed state names the outcome of the NEXT click rather than asking a
  // question and answering it.
  prompt: (count: number, finished = 0) =>
    finished ? `Click again to delete ${clearWhat(count, finished)}` : `Click again to delete all ${noteWord(count)}`,
} as const

/**
 * ONE LINE, and it is the route in rather than the fact of the emptiness.
 *
 * This was two: "Nothing to hand over yet." over "Pin a note on the page, or
 * change anything in the inspector. Both land here." The first of those said
 * only what an empty list has already said — a box with nothing in it does not
 * need a caption announcing that — and the second spent three wrapped lines of
 * a 260px panel restating the two gestures the toolbar above it offers.
 *
 * So the headline went and the detail was cut to the verbs. An empty outbox is
 * where every session starts, which makes this the copy most often read in the
 * product; the shorter it is, the fewer times a returning user re-reads a
 * sentence they already know. What the merged list is FOR — the order, the
 * agent reading intent and change as one story — was never the empty state's
 * to explain.
 */
const EMPTY_DETAIL = "Pin a note or make an edit."

/**
 * Where a row points, short enough for a 260px panel.
 *
 * Basename and line rather than the full path: the tail is the part that
 * identifies the file to someone who already knows the repo, which is the same
 * call the Code tab's source line makes. Run through `isProjectSourcePath`
 * first, so a bundler chunk the resolver guessed at is never printed as a
 * place to go and edit.
 */
function whereOf(target: AnnotationTarget | null): string {
  if (!target) return "no element"
  const name = target.componentName || `<${target.tagName}>`
  if (typeof target.filePath !== "string" || !target.filePath || !isProjectSourcePath(target.filePath)) return name
  const file = target.filePath.split("/").pop()
  return target.lineNumber ? `${name} · ${file}:${target.lineNumber}` : `${name} · ${file}`
}

/**
 * The second line of a note: what it is pinned to.
 *
 * A `text` note is ABOUT the exact words, and an agent told only which element
 * they were in has to guess which run of text was meant. A `region` over empty
 * space has no element at all, and "no element" on its own reads as a failure
 * to resolve one rather than as the mode working exactly as intended.
 */
function noteSubject(note: AnnotationRecord): string {
  const where = whereOf(note.target)
  if (note.kind === "text" && note.selectedText) return `“${note.selectedText}” in ${where}`
  if (note.kind === "region" && !note.target) return "A region of the page, over no element"
  // What a drawing is on, by name: its anchor is often a section with no
  // component of its own, and "<section>" says less than the brief's heading.
  if (note.kind === "drawing") return drawingName(note.target)
  return where
}

/** How long the tick stays up after a copy, matching agentation's own. */
const COPIED_FOR = 2000

/*
 * The tick-on-copy helper used to live here, and the argument for it still
 * reads best next to a copy button — but it is a general statement about glyph
 * state and three other surfaces needed it, one of which (the Code tab's copy
 * button) was doing the exact clear-and-append the note warns against. It is
 * `core/swap-mark.ts` now; the reasoning moved with it.
 */

export function annotationsTab(editor: EditorContext): InspectorTab {
  ensureSheet("annotations", annotationsCss)
  preloadChunk("avatar")
  /*
   * ONE LIST, notes and edits interleaved in the order they happened. Each row
   * carries the shared number from `outboxNumbers`, so row 4, pin 4 and item 4
   * in the brief are the same thing.
   */
  const list = el("div", { class: "de-ann-list" })

  /*
   * Copy and Send are bare labels: with the two glyph utilities beside them,
   * marks on the pills too made four icons on one 244px line, and the row
   * folded in two. The toast confirms a copy.
   */
  const copyButton = el(
    "button",
    {
      class: "de-button",
      type: "button",
      title: "Copy all notes and edits",
      /*
       * `copyHandover` is the one copy — the toolbar's `notes.copy` chord calls
       * it too — and it writes the clipboard synchronously inside this click
       * task, which is the only time the Clipboard API is open.
       */
      onclick: () => {
        copyHandover(editor.toast)
      },
    },
    /*
     * The label does NOT become "Copied": a wider label would shove the primary
     * button leftward and back two seconds later. The toast already says it.
     */
    ["Copy"]
  )

  /**
   * ONE BUTTON THAT FINISHES THE SESSION: Send to agent.
   *
   * It runs `handOver`, which sends every note and every edit to the agent and
   * writes nothing to source. There was an "Apply to code" mode here that let
   * the editor's codemod write the edits it could spell; it is gone, because
   * the agent writes code that fits the project and the codemod did not.
   *
   * The button paints from `sendState()` (the machine is in `handover.ts`)
   * and from whether anything on the list is new since the last send.
   */
  const primaryButton = el("button", {
    class: "de-button de-button--primary",
    type: "button",
    onclick: () => {
      void finish()
    },
  })

  /** The label, written only when it changes, so a repaint per store write is free. */
  function setPrimaryLabel(text: string): void {
    if (primaryButton.textContent !== text) primaryButton.textContent = text
  }

  /*
   * Whether there is anyone to send to, and whether a send can go now, are
   * answered in `annotations/handover.ts` (`sendReachable`, `canSend`): the
   * ⌘↵ command and the composer's hint ask the same two questions, and a
   * second copy of either here is how the key and the button would come to
   * disagree.
   */
  function paintPrimary(): void {
    const sending = sendState().kind === "sending"
    // With no agent connected there is nobody to send to, so the button leaves
    // rather than sitting disabled beside Copy, which still works.
    primaryButton.hidden = !sending && !sendReachable()
    // A save can send only what Send can, so the switch shows only beside it.
    sendOnSave.row.hidden = primaryButton.hidden
    primaryButton.disabled = !canSend()
    // Named for where the send goes, so a started agent is named before it
    // starts, and the chord that does the same from anywhere in the editor.
    const chord = shortcutText("notes.send")
    /*
     * THE COUNT: how many rows this press adds, painted after the label as
     * "(5)". The label itself never changes by count or by target, so every
     * reader of the words reads the same words; the number is drawn by the
     * stylesheet from `data-de-count` (css/annotations.ts) and is not part of
     * the button's text or name. Assistive tech gets it in the description:
     * `aria-description` carries the tooltip's sentence, count included
     * (the description outranks `title`, so the two are the same words). None
     * at 0, which "Nothing new to send" already says, and none while
     * "Sending…".
     */
    const count = sending ? 0 : unsentCount()
    const target = sendTarget()
    const mode = sendMode(target)
    const tip = sendTooltip(count, chord, target, mode)
    primaryButton.title = tip
    if (count > 0) primaryButton.setAttribute("aria-description", tip)
    else primaryButton.removeAttribute("aria-description")
    const digits = count > 0 ? String(count) : null
    if ((primaryButton.dataset.deCount ?? null) !== digits) {
      if (digits) {
        primaryButton.dataset.deCount = digits
        // The digits (one `ch` each, tabular) and the two parentheses, which
        // are narrower than a digit: about 0.35em each in the system face.
        primaryButton.style.setProperty("--de-count-w", `calc(${digits.length}ch + 0.7em)`)
      } else {
        delete primaryButton.dataset.deCount
        primaryButton.style.removeProperty("--de-count-w")
      }
    }
    // Every item already went out: a second press would hand the agent the
    // same work as if it were new. The disabled button says so; a new note or
    // a changed row brings the active Send label back.
    setPrimaryLabel(sending ? "Sending…" : needsAgent() && !hasUnsent() ? "Nothing new to send" : sendActionLabel(mode))
  }

  /**
   * One press, one send: `handOver` refuses while a send is out, and the
   * button is disabled for as long as the state says "sending".
   */
  async function finish(): Promise<void> {
    await sendNow({
      apiBase: editor.apiBase,
      toast: (message, kind) => editor.toast(message, kind),
    })
  }
  /*
   * A send that reached the route changes what the MCP section reports (a
   * change waiting, an agent working on it), so it looks again now rather
   * than on the next throttled render. Read off the send machine rather than
   * off this button's own press, because ⌘↵ and a toast's Send send too.
   */
  let lastSend = sendState()
  onSendChange(() => {
    const now = sendState()
    if (now !== lastSend && now.kind === "sent" && lastSend.kind === "sending") {
      mcpCheckedAt = 0
      refreshMcpSoon()
    }
    lastSend = now
    paintPrimary()
  })
  // A panel attaching is an agent arriving, and it moves the unpicked target.
  onHostBridgeChange(() => {
    paintPrimary()
    syncSettings()
  })

  /* ---------- footer actions ---------- */

  /**
   * An icon button whose glyph IS its state, repainted only when it changes.
   *
   * Redrawing the `<svg>` on every render would cut a fresh drawing on every
   * store write — the reason the layers tree remembers its mark on the node
   * rather than rebuilding it — and this tab renders on three stores.
   *
   * The label names the OUTCOME rather than the state, which is the rule that
   * tree's row actions follow too: a button announcing "Hidden" leaves a screen
   * reader user to work out for themselves what pressing it would do.
   */
  function setGlyph(button: HTMLElement, glyph: IconName, label: string): void {
    if (button.dataset.glyph !== glyph) {
      button.dataset.glyph = glyph
      button.replaceChildren(icon(glyph, tokens.icon.marker))
    }
    button.setAttribute("aria-label", label)
    button.title = label
  }

  /**
   * Take the markers off the page, from where you are already standing.
   *
   * The same flag the settings row carries, deliberately twice. Settings is a
   * place you visit once a session; lifting the pins to look at the thing
   * underneath them is something you do several times an hour, and a control
   * for that cannot live behind a fold. Two surfaces onto one flag is only safe
   * because neither holds any state of its own — `syncSettings` paints both
   * from ONE read of `annotationSettings()`, so the only way for them to
   * disagree is to stop calling it.
   *
   * Eye and struck-eye are TWO DRAWINGS, not one glyph in a pressed state.
   * Hidden is a fact about the markers on the page rather than the pressed
   * state of this button, and the layers tree already draws that distinction
   * for a row the app has hidden — with the same open eye, which the glyph set
   * vends under both `Eye` and `EyeOpen`. No `aria-pressed` here for the same
   * reason: the label moves with the state, and a moving label over a pressed
   * state announces "Show markers, pressed", the opposite of what is true.
   */
  const visibility = el("button", {
    class: "de-mini",
    type: "button",
    // The function the canvas paints from, so the footer and the page cannot
    // hold different opinions about whether the markers are up.
    onclick: () => updateSettings({ hideUntilRestart: markersVisible() }),
  })

  /*
   * Delete every note, behind two clicks, as one undoable step.
   *
   * The per-row delete needs no confirm and this one does: one row is one
   * mistake, the whole list is a session's work. The toast offers it back, and
   * Cmd+Z does too, because `clearNotesStep` records on the one timeline.
   *
   * It takes NOTES ONLY. Dropping an edit withdraws a change from the page and
   * the queue, which is a different act with its own button on each row; one
   * button doing both would cause that every time somebody meant to clear notes.
   */
  const arm = createArm()
  let noteCount = 0
  /** Finished edits (Done, Adapted), which the clear control takes too. */
  let finishedEdits: EditRecord[] = []

  const clearAll = el("button", {
    class: "de-mini de-mini--danger",
    type: "button",
    onclick: (event: Event) => {
      // `disabled` stops a pointer, not a dispatched event.
      if (!noteCount && !finishedEdits.length) return
      if (arm.target() === clearAll) {
        // The second click of a double-click is the arming gesture, not the
        // confirmation; it used to pass the confirm and empty the list.
        if (arm.repeats(clearAll, event)) return
        arm.disarm()
        // Finished edits leave like a sent row's cross: no revert, no step.
        const finished = finishedEdits.length
        for (const edit of finishedEdits) removeEdit(edit.id)
        const cleared = clearNotesStep()
        if (!cleared) {
          if (finished) editor.toast(`Took ${plural(finished, "done edit")} off the list`)
          return
        }
        editor.toast(`Deleted ${noteWord(cleared.count)}`, "info", {
          label: "Undo",
          onClick: () => undoNoteStep(cleared.step),
        })
        return
      }
      arm.arm(clearAll, paintClear)
      // Painted here rather than through `render()`: arming changes no store,
      // and a full repaint would rebuild the rows the reader is looking at.
      paintClear()
      // The words live in the toast because the control is a glyph. The default
      // rung, not `error`: an error card stays until dismissed and would outlive
      // the six-second arming window it describes; `info` ends inside it.
      editor.toast(CLEAR.prompt(noteCount, finishedEdits.length))
    },
  })

  function paintClear(): void {
    const armed = arm.target() === clearAll
    const finished = finishedEdits.length
    clearAll.disabled = noteCount === 0 && finished === 0
    // Armed changes the drawing as well as the fill. Colour alone is the one
    // channel nothing in this tab is allowed to carry a state on — and a danger
    // tint on a button that already goes danger on hover says nothing anyway.
    setGlyph(
      clearAll,
      armed ? "Check" : "Trash",
      armed ? CLEAR.prompt(noteCount, finished) : CLEAR.label(noteCount, finished)
    )
    clearAll.classList.toggle("de-ann-clear--armed", armed)
  }

  /* ---------- the format strip ---------- */

  /*
   * ONE CONTROL, NOT FOUR — the levels moved into a menu.
   *
   * This was a segmented strip of four: Compact, Standard, Detailed, Forensic,
   * laid side by side above the list. Four words is about 210px of a 260px
   * panel, so the strip was a horizontal scroller in its own right — the fourth
   * segment sat half off the edge at the panel's default width and fully off it
   * once the seam was dragged in. A control you have to scroll to see the
   * options of is a menu wearing a strip's clothes.
   *
   * So it is a menu now: the group's name on the left, the chosen level and a
   * chevron on the right. That is the same shape every other one-of-several
   * setting in the inspector uses — `selectField` draws the font weight, the
   * stroke style and the effect type — and it costs one line instead of two.
   *
   * WHAT THE STRIP WAS DOING FOR FREE, and who does it now. The radiogroup
   * carried roving tabindex and arrow-key navigation, hand-written here across
   * about forty lines: `FORMAT_STEPS`, `onFormatKey`, a focus call after each
   * write. A native `<select>` is one tab stop with arrow keys, Home, End and
   * type-ahead supplied by the platform, in every locale, so all of that is
   * deleted rather than ported. The per-level hint that lived in each segment's
   * `title` moves onto the option itself.
   */
  const formatSelect = selectField({
    id: "annotations.detail",
    label: "Brief detail",
    value: annotationSettings().outputDetail,
    options: OUTPUT_DETAILS.map((level) => ({ value: level.id, label: level.label })),
    onCommit: (value: string) => updateSettings({ outputDetail: value as OutputDetail }),
  })
  const formatControl = formatSelect.querySelector("select") as HTMLSelectElement

  /*
   * STEP 1: WHICH AGENT CONNECTION HANDLES SENDS.
   *
   * Local harness agents installed on this Mac come first (so they work with
   * zero MCP copy-paste), then external MCP for any other agent. When framed
   * inside an agent's MCP App panel, that host's chat leads the list.
   */
  const targetSelect = selectField({
    id: "annotations.send-target",
    label: "Connect to",
    value: sendTarget(),
    options: [{ value: "mcp", label: "MCP" }],
    onCommit: (value: string) => {
      updateSettings({ sendTarget: value as SendTarget })
      if (value === "mcp") {
        mcpCheckedAt = 0
        refreshMcpSoon()
      }
    },
  })
  const targetControl = targetSelect.querySelector("select") as HTMLSelectElement

  let targetsDrawn = ""
  function paintTargets(): void {
    const panel = inAgentPanel()
    const host = hostName()
    const local = availableAgents()
    const key = [
      panel ? `panel=${host ?? ""}` : "",
      ...local.map((agent) => `${agent.id}=${agent.name}=${agent.state}`),
    ].join("|")
    if (key === targetsDrawn) return
    targetsDrawn = key
    const options: HTMLElement[] = []
    if (panel) {
      options.push(el("option", { value: "panel" }, [host ? `${host} chat` : "This chat"]))
    }
    for (const agent of local) {
      const label = agent.state === "off" ? `${agent.name} (off)` : agent.name
      options.push(el("option", { value: `agent:${agent.id}` }, [label]))
    }
    if (options.length) options.push(el("hr", {}))
    options.push(el("option", { value: "mcp", title: "Connect an external agent using the MCP address." }, ["MCP"]))
    targetControl.replaceChildren(...options)
  }

  /*
   * WHICH PROJECT / WORKSPACE THE LOCAL HARNESS OPENS THE SESSION IN.
   *
   * Shown only while Connect to names a local agent and more than one project
   * folder is discovered for this editor and harness. Stored per app and agent.
   */
  const projectSelect = selectField({
    id: "annotations.agent-project",
    label: "Project",
    value: "current",
    options: [{ value: "current", label: "Current app" }],
    onCommit: (value: string) => {
      const agentId = targetAgent(sendTarget())
      if (!agentId) return
      const current = annotationSettings().agentProjects
      updateSettings({ agentProjects: { ...current, [agentProjectKey(agentId)]: value } })
    },
  })
  const projectControl = projectSelect.querySelector("select") as HTMLSelectElement

  let projectsDrawn = ""
  function paintProjects(agentId: string | null): void {
    const list = agentId ? agentProjects(agentId) : []
    const key = list.map((item) => `${item.id}=${item.name}=${item.detail ?? ""}`).join("|")
    if (key === projectsDrawn) return
    projectsDrawn = key
    if (!list.length) {
      projectControl.replaceChildren(el("option", { value: "current" }, ["Current app"]))
      return
    }
    const nameCounts = new Map<string, number>()
    for (const item of list) {
      const lower = item.name.toLowerCase()
      nameCounts.set(lower, (nameCounts.get(lower) ?? 0) + 1)
    }
    projectControl.replaceChildren(
      ...list.map((item) => {
        const duplicate = (nameCounts.get(item.name.toLowerCase()) ?? 0) > 1
        const label = duplicate && item.detail ? `${item.name} (${item.detail})` : item.name
        const tip = item.detail ? `${item.name} — ${item.detail}` : item.name
        return el("option", { value: item.id, title: tip }, [label])
      })
    )
  }

  /*
   * WHICH PROJECT SECTION OR GOAL NEW CHATS LAND IN.
   *
   * Shown directly under Project when the active workspace project exposes
   * sections or goals. Stored per app, agent and project.
   */
  const groupSelect = selectField({
    id: "annotations.agent-group",
    label: "Section",
    value: "",
    options: [{ value: "", label: "None" }],
    onCommit: (value: string) => {
      const agentId = targetAgent(sendTarget())
      const projectId = agentId ? agentProject(agentId) : null
      if (!agentId || !projectId) return
      const current = annotationSettings().agentGroups
      const key = agentGroupKey(agentId, projectId)
      if (value) {
        updateSettings({ agentGroups: { ...current, [key]: value } })
      } else {
        const next = { ...current }
        delete next[key]
        updateSettings({ agentGroups: next })
      }
    },
  })
  const groupControl = groupSelect.querySelector("select") as HTMLSelectElement

  let groupsDrawn = ""
  function paintGroups(agentId: string | null, projectId: string | null): void {
    const list = agentId && projectId ? agentProjectGroups(agentId, projectId) : []
    const key = list.map((item) => `${item.id}=${item.name}`).join("|")
    if (key === groupsDrawn) return
    groupsDrawn = key
    groupControl.replaceChildren(
      el("option", { value: "" }, ["None"]),
      ...list.map((item) => el("option", { value: item.id, title: item.name }, [item.name]))
    )
  }

  /*
   * STEP 2: HOW EACH SEND INITIATES (Same chat vs New chat).
   *
   * Separate from which agent is connected, so switching between Same chat and
   * New chat never disconnects a local harness agent and works across local
   * agents, host panels, and external MCP alike.
   */
  const modeSelect = selectField({
    id: "annotations.send-mode",
    label: "Each send",
    value: sendMode(),
    options: SEND_MODES.map((mode) => ({ value: mode.id, label: mode.label })),
    onCommit: (value: string) => updateSettings({ sendMode: value as SendMode }),
  })
  const modeControl = modeSelect.querySelector("select") as HTMLSelectElement
  for (const [index, mode] of SEND_MODES.entries()) {
    modeControl.options[index]?.setAttribute("title", mode.hint)
  }

  /*
   * WHAT A STARTED AGENT MAY DO, as one more row of the same kind, right
   * under Send to and only while Send to names an agent: it is a question
   * about that agent and means nothing for a chat. Edit files is the default.
   */
  const policySelect = selectField({
    id: "annotations.agent-policy",
    label: "Agent may",
    value: agentPolicy(),
    options: AGENT_POLICIES.map((policy) => ({ value: policy.id, label: policy.label })),
    onCommit: (value: string) => updateSettings({ agentPolicy: value as AgentPolicy }),
  })
  const policyControl = policySelect.querySelector("select") as HTMLSelectElement
  const POLICY_HINTS: Record<AgentPolicy, string> = {
    // Option B of roadmap O11: Dezzi answers only the asks that reach it,
    // so a step the agent's own settings already allow is never asked.
    edits: "Reads and edits source files in this project without asking. Asks before it runs a command or edits a config, package or dot file. The agent’s own settings win: a step they already allow never asks here.",
    // Only the steps that reach Dezzi: one the agent's own settings
    // allow is never asked, so "every step" alone promised more than it does.
    ask: "Asks before every step that reaches Dezzi, edits included.",
    all: "Edits files and runs commands without asking.",
  }
  for (const [index, policy] of AGENT_POLICIES.entries()) {
    policyControl.options[index]?.setAttribute("title", POLICY_HINTS[policy.id])
  }
  /*
   * The hint per option, which the strip carried in each segment's `title`.
   * `<option>` is the one element whose `title` the platform menu actually
   * shows, so this is the one place the native control is the better host.
   */
  for (const [index, level] of OUTPUT_DETAILS.entries()) {
    formatControl.options[index]?.setAttribute("title", level.hint)
  }

  /* ---------- settings ---------- */

  /*
   * Built once and only re-read, never rebuilt inside `render()`: every control
   * below writes through `updateSettings`, which announces, which re-renders
   * this tab. A settings block rebuilt on render would destroy the control the
   * user had just used — focus back on the document, and a keyboard user who
   * toggled a checkbox with Space with nothing to Tab on from. The fold is user
   * state for the same reason: a panel that re-collapsed itself every time a
   * marker was dropped is a panel nobody finishes reading.
   */
  /*
   * Settings folds like every other `section()`, but starts open: the fold is
   * there for a reader who wants the list alone, not a default that hides it.
   */
  const settingsBody = el("div", { class: "de-ann-settings-body", id: "de-ann-settings-body" })
  /**
   * A setting's name, carrying its hint as the tooltip on hover.
   *
   * Every setting used to carry its hint as a paragraph under it, then as a
   * help dot beside the label. The dot is gone too: hovering the name is how a
   * reader asks what a setting means, so the name opens the sentence itself.
   * ONE SENTENCE each, and it has to say something the label does not.
   *
   * The tooltip card is `aria-hidden` and the label is not focusable, so the
   * same sentence goes on the row's switch as `aria-description` — see
   * `switchRow` and the Show pins row.
   */
  function hintedLabel(text: string, hint: string): HTMLElement {
    // The words get a box of their own: `text-overflow` does not reach a flex
    // container's bare text, so without it a long name clips mid-letter.
    return el("span", { class: "de-ann-setting-label", [TIP_ATTR]: hint, [TIP_WRAP_ATTR]: "" }, [
      el("span", { class: "de-ann-setting-name" }, [text]),
    ])
  }

  /**
   * A switch. EVERY setting in this block is one now.
   *
   * There used to be two vocabularies here, and the split was defended at
   * length: a switch for a setting that changes the editor from now on, a
   * checkbox for a "one-shot preference" about some later handover. It was a
   * distinction the panel could state and the reader could not use. All five
   * rows persist, all five take effect the moment they are pressed, and none
   * of them is scoped to a single handover — "Clear on copy or send" is a
   * standing instruction about every copy, not a box you tick before one. What
   * the two drawings actually communicated was that some rows in one fold were
   * a different KIND of thing, which they are not.
   *
   * So: one control, on the right edge, for every row. The alignment is no
   * longer carrying a meaning, which means it can no longer carry a wrong one.
   *
   * The button carries no text: the row's label already names it, and a second
   * copy inside the control is one more thing to read for the same fact. That
   * is what `aria-label` is here to replace.
   *
   * `aria-checked` is the state itself rather than a mirror of some variable —
   * `syncSettings` writes it, the click handler reads it back, and the
   * stylesheet paints off it. One place to be wrong instead of three.
   */
  function switchControl(label: string, onCommit: (value: boolean) => void): HTMLButtonElement {
    const node = el("button", {
      class: "de-ann-toggle",
      type: "button",
      role: "switch",
      "aria-checked": "false",
      "aria-label": label,
    })
    node.addEventListener("click", () => onCommit(node.getAttribute("aria-checked") !== "true"))
    return node
  }

  /**
   * A whole row: the name, its dot, and the switch opposite them.
   *
   * The three rows this builds were `<input type="checkbox">` with a `<label
   * for>`, and losing the native input costs one real thing — clicking the
   * WORDS no longer toggles the setting. That is the price of the row above
   * being a `role="switch"` too, and it is paid on purpose: `.de-ann-setting`
   * is not a `<label>` and cannot become one without putting a `<button>`
   * inside label content, which is invalid and makes a press on the help dot
   * silently flip the setting behind it. Every row in the block now has one
   * target, in the same place, doing the same thing.
   *
   * The returned switch is handed back rather than looked up again, because
   * `syncSettings` writes `aria-checked` on it on every render and a
   * `querySelector` per render over a block that never rebuilds is a lookup
   * for a node we are holding.
   */
  function switchRow(
    label: string,
    hint: string,
    onCommit: (value: boolean) => void
  ): { row: HTMLElement; toggle: HTMLButtonElement } {
    const toggle = switchControl(label, onCommit)
    toggle.setAttribute("aria-description", hint)
    const row = el("div", { class: "de-ann-setting" }, [hintedLabel(label, hint), toggle])
    return { row, toggle }
  }

  /*
   * A SWITCH IS LABELLED WITH WHAT IS TRUE WHEN IT IS ON.
   *
   * This was "Hide until reload", which inverts the contract of the control it
   * is on: a `role="switch"` reads out as "Hide until reload, on", and what
   * that state actually produces is markers you cannot see. The reader has to
   * negate the label in their head to know what the switch is doing, and the
   * negation is exactly the part people get wrong under time pressure.
   *
   * "Show markers" is the same setting stated forward, so ON means markers are
   * on the page — and it is already the product's own word for it: the eye
   * button in the strip above says "Show markers"/"Hide markers" off the same
   * flag. Two surfaces onto one setting now agree about which direction is
   * which.
   *
   * The FLAG does not move. `hideUntilRestart` is persisted, filtered on read,
   * and reasoned about in four files (`annotations/store.ts` most of all);
   * renaming it to chase the label would be a migration in exchange for
   * nothing. The inversion lives here, at the one seam where a word becomes a
   * boolean, and at the one read in `syncSettings`.
   *
   * "Reload", not "restart", survives in the hint for its original reason:
   * restart has three referents on a dev machine — the browser, the dev server,
   * the editor — and only one of them brings the markers back. A designer who
   * reads "restart" and bounces their dev server has spent a minute on
   * something Cmd+R does, with the setting looking broken meanwhile.
   */
  const SHOW_PINS_HINT = "Off hides pins until you reload."
  /* The per-level detail still rides on each option's `title`; this one names
     the setting, and is also the menu's description for a screen reader. */
  const BRIEF_DETAIL_HINT = "How much the brief tells your agent about each note and edit."
  formatControl.setAttribute("aria-description", BRIEF_DETAIL_HINT)
  const SEND_TO_HINT = "Choose a local agent Dezzi starts for you, or MCP for an external agent."
  targetControl.setAttribute("aria-description", SEND_TO_HINT)
  const PROJECT_HINT = "Choose which project folder your local agent opens the chat session in."
  projectControl.setAttribute("aria-description", PROJECT_HINT)
  const projectRow = el("div", { class: "de-ann-setting de-ann-project" }, [hintedLabel("Project", PROJECT_HINT), projectSelect])
  projectRow.hidden = true
  const GROUP_HINT = "Place new chats in a project section or goal."
  groupControl.setAttribute("aria-description", GROUP_HINT)
  const groupRow = el("div", { class: "de-ann-setting de-ann-section" }, [hintedLabel("Section", GROUP_HINT), groupSelect])
  groupRow.hidden = true

  /*
   * HARNESS SETTINGS (Model, Effort, and every other ACP configOption).
   *
   * Built per mounted option id so changing Model patches Effort's choices in
   * place without replacing Model or moving keyboard focus off it.
   */
  const harnessOptionsBox = el("div", { class: "de-ann-harness-options", hidden: true })
  type MountedHarnessOption =
    | { type: "select"; option: AgentConfigOption; row: HTMLElement; select: HTMLSelectElement; choicesKey: string }
    | { type: "boolean"; option: AgentConfigOption; row: HTMLElement; toggle: HTMLButtonElement }
  let harnessOptionsAgent: string | null = null
  let harnessOptionsSignature = ""
  const mountedHarnessOptions = new Map<string, MountedHarnessOption>()

  function saveAgentConfigValue(agentId: string, configId: string, value: string | boolean): void {
    const all = annotationSettings().agentConfig
    const nextForAgent = { ...(all[agentId] ?? {}), [configId]: value }
    updateSettings({ agentConfig: { ...all, [agentId]: nextForAgent } })
  }

  function populateHarnessSelect(select: HTMLSelectElement, option: AgentConfigOption, choices: readonly AgentConfigChoice[]): void {
    const items: AgentConfigChoice[] = option.variantsByModel ? [{ value: "", name: "Default" }, ...choices] : [...choices]
    const hasGroups = items.some((item) => Boolean(item.group))
    if (!hasGroups) {
      select.replaceChildren(
        ...items.map((item) =>
          el("option", { value: item.value, title: item.description ? `${item.name} — ${item.description}` : item.name }, [item.name])
        )
      )
      return
    }
    const groups = new Map<string, HTMLElement[]>()
    const ungrouped: HTMLElement[] = []
    for (const item of items) {
      const node = el("option", { value: item.value, title: item.description ? `${item.name} — ${item.description}` : item.name }, [item.name])
      if (item.group) {
        const list = groups.get(item.group) ?? []
        list.push(node)
        groups.set(item.group, list)
      } else {
        ungrouped.push(node)
      }
    }
    const children: HTMLElement[] = [...ungrouped]
    for (const [label, list] of groups) {
      children.push(el("optgroup", { label }, list))
    }
    select.replaceChildren(...children)
  }

  function syncHarnessOptions(agentId: string | null): void {
    const list = agentId ? agentOptions(agentId) : []
    const signature = agentId ? `${agentId}:${list.map((opt) => `${opt.id}:${opt.type}:${opt.name}`).join("|")}` : ""
    if (signature !== harnessOptionsSignature || agentId !== harnessOptionsAgent) {
      harnessOptionsSignature = signature
      harnessOptionsAgent = agentId
      mountedHarnessOptions.clear()
      if (!agentId || !list.length) {
        harnessOptionsBox.replaceChildren()
        harnessOptionsBox.hidden = true
        return
      }
      const rows: HTMLElement[] = []
      for (const opt of list) {
        const hint = opt.description || `${opt.name} setting from your local agent.`
        if (opt.type === "boolean") {
          const built = switchRow(opt.name, hint, (value) => saveAgentConfigValue(agentId, opt.id, value))
          built.row.classList.add("de-ann-harness-option")
          built.row.dataset.deOption = opt.id
          mountedHarnessOptions.set(opt.id, { type: "boolean", option: opt, row: built.row, toggle: built.toggle })
          rows.push(built.row)
          continue
        }
        const field = selectField({
          id: `annotations.agent-option.${opt.id}`,
          label: opt.name,
          value: "",
          options: [{ value: "", label: "Default" }],
          onCommit: (value: string) => saveAgentConfigValue(agentId, opt.id, value),
        })
        const select = field.querySelector("select") as HTMLSelectElement
        select.setAttribute("aria-description", hint)
        const row = el("div", { class: "de-ann-setting de-ann-harness-option", "data-de-option": opt.id }, [hintedLabel(opt.name, hint), field])
        mountedHarnessOptions.set(opt.id, { type: "select", option: opt, row, select, choicesKey: "" })
        rows.push(row)
      }
      harnessOptionsBox.replaceChildren(...rows)
    }

    if (!agentId || !list.length) {
      harnessOptionsBox.hidden = true
      return
    }
    let anyVisible = false
    for (const opt of list) {
      const mounted = mountedHarnessOptions.get(opt.id)
      if (!mounted) continue
      mounted.option = opt
      if (mounted.type === "boolean") {
        const value = agentOptionValue(agentId, opt) === true
        mounted.toggle.setAttribute("aria-checked", String(value))
        mounted.row.hidden = false
        anyVisible = true
        continue
      }
      const choices = optionChoicesFor(agentId, opt)
      const hidden = opt.variantsByModel ? choices.length === 0 : choices.length < 2
      mounted.row.hidden = hidden
      if (hidden) continue
      anyVisible = true
      const choicesKey = choices.map((c) => `${c.value}=${c.name}=${c.group ?? ""}`).join("|")
      if (mounted.choicesKey !== choicesKey) {
        mounted.choicesKey = choicesKey
        populateHarnessSelect(mounted.select, opt, choices)
      }
      const effective = String(agentOptionValue(agentId, opt))
      if (mounted.select.value !== effective) mounted.select.value = effective
    }
    harnessOptionsBox.hidden = !anyVisible
  }

  const SEND_MODE_HINT = "Whether each send continues the same conversation or starts a new chat."
  modeControl.setAttribute("aria-description", SEND_MODE_HINT)
  // The default's meaning, which the two words on the menu cannot say.
  const POLICY_HINT = "Edit files: the agent reads and edits source files in this project without asking. It asks before it runs a command or edits a config, package or dot file. The agent’s own settings win: a step they already allow never asks here."
  policyControl.setAttribute("aria-description", POLICY_HINT)
  const policyRow = el("div", { class: "de-ann-setting de-ann-policy" }, [hintedLabel("Agent may", POLICY_HINT), policySelect])
  policyRow.hidden = true

  /*
   * Inline Connect row for a selected local agent whose saved state is `off`.
   * Keeps setup in this same section rather than sending the designer back to
   * the start screen.
   */
  const connectingAgents = new Set<string>()
  const connectErrors = new Map<string, string>()
  const connectStatus = el("span", { class: "de-ann-setting-label" }, [
    el("span", { class: "de-ann-setting-name" }, ["Not connected"]),
  ])
  const connectStatusName = connectStatus.querySelector(".de-ann-setting-name") as HTMLElement
  const connectButton = el(
    "button",
    {
      class: "de-button",
      type: "button",
      onclick: () => {
        const agentId = targetAgent(sendTarget())
        if (!agentId || connectingAgents.has(agentId)) return
        void connectSelectedAgent(agentId)
      },
    },
    ["Connect"]
  )
  const connectRow = el("div", { class: "de-ann-setting de-agent-connect" }, [connectStatus, connectButton])
  connectRow.hidden = true
  const connectError = el("div", { class: "de-mcp-error", role: "alert", hidden: true })

  async function connectSelectedAgent(agentId: string): Promise<void> {
    connectErrors.delete(agentId)
    connectingAgents.add(agentId)
    syncSettings()
    const result = await setAgentConnected(editor.apiBase, agentId, true)
    connectingAgents.delete(agentId)
    if (result.ok) {
      connectErrors.delete(agentId)
      editor.toast(`Connected to ${result.agent.name}.`)
    } else {
      connectErrors.set(agentId, result.message)
      editor.toast(result.message, "error")
    }
    paintPrimary()
    syncSettings()
  }
  const hideMarkers = switchControl("Show pins", (value) =>
    updateSettings({ hideUntilRestart: !value })
  )
  hideMarkers.setAttribute("aria-description", SHOW_PINS_HINT)
  const clearOnCopy = switchRow(
    "Clear on copy or send",
    // The label already says when. The hint owes the two facts it does not:
    // that the edits go too, and that a refused clipboard keeps the list.
    "Clears edits too, once the copy or send succeeds.",
    (value) => updateSettings({ clearOnCopy: value })
  )
  // Roadmap D7, built on the study's reading; Phil decides. The answer to
  // "right away or together?" is a setting, not a second send button.
  // The label says "all" because a save sends what a press of Send
  // does: every open note and edit, not only the note just saved.
  const sendOnSave = switchRow(
    "Send all when a note is saved",
    "Saving a note sends every open note and edit, as Send to agent does.",
    (value) => updateSettings({ sendOnSave: value })
  )
  const blockInteractions = switchRow(
    "Block page interactions",
    "Turn off to use the app, for example to open a menu you want to note.",
    (value) => updateSettings({ blockPageInteractions: value })
  )

  /*
   * APPEARANCE: accent color and avatar cursor, as a collapsible footer section
   * (collapsed by default) on the Actions tab. Stored machine-wide under
   * `dezzi.appearance` (`core/accent.ts`) and synced live across browser tabs
   * and the Mac app's desk, Home tab and windows.
   */
  const ACCENT_HINT = "Color for buttons, highlights, and the Dezzi avatar across every app."
  const AVATAR_CURSOR_HINT = "Use the Dezzi avatar for the toolbar cursor and page pointer. Turn off for the standard cursor."

  const accentFaceHost = el("span", { class: "de-ann-accent-face", "aria-hidden": "true" })
  let accentFace: AvatarHandle | null = null
  let accentFaceLoading = false
  let pendingCheer = false
  const mountAccentFaceFrom = (mod: NonNullable<ReturnType<typeof getChunkSync<"avatar">>>): AvatarHandle => {
    if (!accentFace) {
      ensureSheet("avatar", mod.avatarCss())
      accentFace = mod.mountAvatar(accentFaceHost, { form: "point", size: 20, emotion: "idle" })
    }
    return accentFace
  }
  const ensureAccentFace = (cheer = false): AvatarHandle | null => {
    if (accentFace) {
      if (cheer) accentFace.play("happy")
      return accentFace
    }
    const sync = getChunkSync("avatar")
    if (sync) {
      const face = mountAccentFaceFrom(sync)
      if (cheer) face.play("happy")
      return face
    }
    if (cheer) pendingCheer = true
    if (!accentFaceLoading) {
      accentFaceLoading = true
      void loadChunk("avatar").then(
        (mod) => {
          accentFaceLoading = false
          const face = mountAccentFaceFrom(mod)
          if (pendingCheer) {
            pendingCheer = false
            face.play("happy")
          }
        },
        () => {
          accentFaceLoading = false
        }
      )
    }
    return null
  }
  const swatchButtons = ACCENT_COLORS.map((accent) =>
    el(
      "button",
      {
        class: "de-ann-swatch",
        type: "button",
        role: "radio",
        "data-accent": accent.id,
        ...tipAttrs(accent.name),
        "aria-checked": "false",
        tabindex: "-1",
      },
      [el("span", { class: "de-ann-swatch-dot", style: `background:${accent.hex}`, "aria-hidden": "true" })]
    )
  )
  const swatchGroup = el(
    "div",
    {
      class: "de-ann-swatches",
      role: "radiogroup",
      "aria-label": "Accent color",
      "aria-description": ACCENT_HINT,
    },
    swatchButtons
  )

  function previewAccent(id: string | null): void {
    if (!id) {
      accentFaceHost.removeAttribute("style")
      return
    }
    for (const declaration of avatarToneDeclarations(accentHex(id)).split(";")) {
      const at = declaration.indexOf(":")
      if (at > 0) accentFaceHost.style.setProperty(declaration.slice(0, at), declaration.slice(at + 1))
    }
  }

  function pickAccent(id: string | undefined, cheer: boolean): void {
    if (!id || id === currentAccent()) return
    previewAccent(null)
    setAccent(id)
    // A pointer pick cheers once; keyboard arrows re-color without moving the avatar.
    if (cheer) ensureAccentFace(true)
  }

  swatchGroup.addEventListener("pointerover", (event) => {
    if ((event as PointerEvent).pointerType === "touch") return
    const swatch = (event.target as Element | null)?.closest<HTMLButtonElement>(".de-ann-swatch")
    previewAccent(swatch?.dataset.accent ?? null)
  })
  swatchGroup.addEventListener("pointerleave", () => previewAccent(null))
  swatchGroup.addEventListener("click", (event) => {
    const swatch = (event.target as Element | null)?.closest<HTMLButtonElement>(".de-ann-swatch")
    if (swatch) pickAccent(swatch.dataset.accent, true)
  })
  swatchGroup.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const current = (event.target as Element | null)?.closest<HTMLButtonElement>(".de-ann-swatch")
    const from = current ? swatchButtons.indexOf(current) : 0
    const next = swatchButtons[(from + step + swatchButtons.length) % swatchButtons.length]
    next.focus()
    pickAccent(next.dataset.accent, false)
  })

  const accentRow = el("div", { class: "de-ann-setting de-ann-setting--stack de-ann-accent" }, [
    el("div", { class: "de-ann-setting-head" }, [
      hintedLabel("Accent color", ACCENT_HINT),
      accentFaceHost,
    ]),
    swatchGroup,
  ])

  const avatarCursorRow = switchRow("Avatar cursor", AVATAR_CURSOR_HINT, (value) => setAvatarCursor(value))
  avatarCursorRow.row.classList.add("de-ann-cursor")

  function paintAppearance(): void {
    const accent = currentAccent()
    for (const button of swatchButtons) {
      const chosen = button.dataset.accent === accent
      button.setAttribute("aria-checked", String(chosen))
      button.tabIndex = chosen ? 0 : -1
    }
    avatarCursorRow.toggle.setAttribute("aria-checked", String(avatarCursorEnabled()))
  }
  paintAppearance()
  /*
   * "Annotate the editor itself" STOOD HERE, and the switch is gone.
   *
   * It was the one setting in the fold that took away the gesture you would
   * undo it with: once the editor is annotatable, a click on that row files a
   * note about the row, and the only way back out is a keyboard shortcut the
   * switch itself had to teach you. A control whose own hint has to name an
   * escape hatch is a control that can strand the person who pressed it, and
   * the surface it unlocked — notes filed against the editor's own panels — is
   * one this product's designers do not need in the middle of annotating an
   * app.
   *
   * `AnnotationSettings.scope` survives, because `annotations/canvas.ts` asks
   * it one question in three places and the answer is now always `"app"`. It
   * is reachable from the console and from the tests, and no longer from here.
   * `annotations/store.ts` forces it back to `"app"` on load for the reason
   * written there: with no row to flip, a persisted `"editor"` would be
   * permanent.
   */

  /*
   * CONNECTING AN AGENT, in the one place a designer will look for it.
   *
   * The setup has always been a single fact — one URL, pasted into a coding
   * agent's config — and it was nonetheless the hardest thing in the product to
   * do, because that URL was printed once, at startup, into a terminal most
   * designers never open. Miss it and there is no way back: the port is not
   * shown anywhere in the editor, and the browser cannot probe it (`mcp.mjs`
   * refuses a non-JSON content type on purpose, so that a page cannot reach the
   * tool surface). A designer who missed one line of console output had no
   * route to the feature at all.
   *
   * So: the address, a button that copies it, and a live answer to the only
   * question that follows — did it work. Three things, no configuration, no
   * vocabulary. Nothing here can be edited, because there is nothing here a
   * designer should have to choose: the port is fixed precisely so this string
   * stays the same across restarts and can be typed into a config file once.
   */
  const mcpAddress = el("code", { class: "de-mcp-url" }, ["checking…"])
  /*
   * The status, as a mark in the MCP section header rather than a sentence
   * under the address. The sentence survives as its name and tooltip; the
   * mark's SHAPE carries the state as well as its colour — filled when an
   * agent is attached, a ring while waiting for one, dashed when the port is
   * down — so the state is not left to colour alone.
   */
  const mcpState = el("span", {
    class: "de-mcp-state",
    role: "img",
    "data-de-state": "checking",
    "aria-label": "Agent: checking",
    title: "Checking…",
  })

  type McpView =
    | { kind: "checking" }
    | { kind: "off"; reason: string }
    | { kind: "idle" }
    | { kind: "on"; working: boolean }

  let lastMcpView: McpView = { kind: "checking" }

  function paintMcp(view: McpView): void {
    lastMcpView = view
    paintConnectionStatus()
  }

  const mcpErrorText = el("div", {})
  const mcpRetryButton = el(
    "button",
    {
      class: "de-run-fix de-run-fix--primary",
      type: "button",
      "aria-label": "Retry checking MCP server",
      onclick: () => {
        mcpCheckedAt = 0
        void refreshMcp()
      },
    },
    ["Retry"]
  )
  const mcpCopyBriefButton = el(
    "button",
    {
      class: "de-run-fix",
      type: "button",
      "aria-label": "Copy brief to clipboard",
      onclick: () => {
        copyBriefFallback()
      },
    },
    ["Copy brief"]
  )
  const mcpError = el("div", { class: "de-mcp-error", role: "alert", hidden: true }, [
    mcpErrorText,
    el("div", { class: "de-mcp-error-actions" }, [mcpRetryButton, mcpCopyBriefButton]),
  ])

  /**
   * ONE unified connection indicator for the Agent section header, matching
   * `sendReachable()` so the section header, the Send button and the composer
   * never disagree about whether an agent is connected.
   */
  function paintConnectionStatus(): void {
    const target = sendTarget()
    const agentId = targetAgent(target)
    let state: "checking" | "off" | "idle" | "on"
    let sentence: string
    if (agentId) {
      if (!agentsListed()) {
        state = "checking"
        sentence = "checking"
      } else if (agentConnected(agentId)) {
        const name = targetName(target)
        const active = cardRun()
        const working = Boolean(active && active.run.agentId === agentId && runLive(active.run))
        state = "on"
        sentence = working ? `Connected to ${name}. Working.` : `Connected to ${name}.`
      } else {
        const name = agentConnection(agentId)?.name ?? targetName(target)
        state = "idle"
        sentence = `${name} is not connected. Press Connect to use it.`
      }
    } else if (target === "panel") {
      const host = hostName()
      state = "on"
      sentence = host ? `Connected to ${host}.` : "Connected to your agent’s chat."
    } else {
      const view = lastMcpView
      ;[state, sentence] =
        view.kind === "checking"
          ? ["checking", "checking"]
          : view.kind === "off"
            ? ["off", view.reason]
            : view.kind === "idle"
              ? ["idle", "No agent connected. Paste this address into your agent."]
              : ["on", view.working ? "Connected via MCP. Your agent is working." : "Connected via MCP. Waiting for changes."]
    }
    mcpState.dataset.deState = state
    mcpState.setAttribute("aria-label", `Agent: ${sentence}`)
    mcpState.title = state === "checking" ? "Checking…" : sentence
    const mcpDown = target === "mcp" && lastMcpView.kind === "off"
    mcpError.hidden = !mcpDown
    if (mcpDown && lastMcpView.kind === "off") {
      mcpErrorText.textContent = lastMcpView.reason
    }
  }

  /*
   * The SAME Copy, because it is the same panel.
   *
   * This button and the outbox's Copy are two pills reading "Copy" in one
   * 260px column, and they used to disagree about how big a copy mark is and
   * about how a copy announces itself — one at `control` answering in a toast,
   * one at `row` answering on itself. Nobody decided that; it is what happens
   * when a second instance of a control is written at a different time. The
   * mark and the confirmation are the control's, not the call site's.
   */
  const mcpMark = swapMark("Copy")
  let mcpCopiedTimer = 0

  function showMcpCopied(): void {
    mcpMark.show(true)
    if (mcpCopiedTimer) clearTimeout(mcpCopiedTimer)
    mcpCopiedTimer = after(COPIED_FOR, () => {
      mcpCopiedTimer = 0
      mcpMark.show(false)
    }) as unknown as number
  }

  function undoMcpCopied(): void {
    if (mcpCopiedTimer) clearTimeout(mcpCopiedTimer)
    mcpCopiedTimer = 0
    mcpMark.show(false)
  }

  /*
   * A designer in an agent's chat has no MCP settings field to paste an
   * address into, so the toast offers a sentence the chat can act on. The
   * toast's one action, never a second button: the address Copy stays the
   * control. Called inside the action's click, so the clipboard still has
   * the click's activation.
   */
  function copyMcpPrompt(url: string): void {
    const prompt = `Connect to Dezzi: add ${url} as a remote (HTTP) MCP server named dezzi, then call wait_for_change and work each change it returns until I say stop.`
    void copyText(prompt).then((copied) =>
      copied
        ? editor.toast({ title: "Copied the prompt", description: "Paste it into your agent’s chat." })
        : editor.toast(COPY_REFUSED, "error")
    )
  }

  const mcpCopy = el(
    "button",
    {
      class: "de-button",
      type: "button",
      title: "Copy MCP address",
      onclick: () => {
        const url = mcpAddress.textContent ?? ""
        if (!url.startsWith("http")) {
          editor.toast("The MCP server is not running", "error")
          return
        }
        // Synchronous inside the click task, before any await: the clipboard
        // only works under the transient activation the click carries. Same
        // shape as Copy: the tick answers the press, the toast the result.
        void copyText(url).then((copied) => {
          if (!copied) {
            undoMcpCopied()
            editor.toast(COPY_REFUSED, "error")
            return
          }
          editor.toast(
            { title: "Copied the MCP address", description: "Paste it into your agent’s MCP settings." },
            "info",
            { label: "Copy prompt", onClick: () => copyMcpPrompt(url) }
          )
        })
        showMcpCopied()
      },
    },
    [mcpMark.node, "Copy"]
  )

  /*
   * STAY ON BETWEEN APPS, optional and off by default.
   *
   * The editor serves MCP itself, so switching or restarting apps shuts the
   * port for a few seconds, and some agents drop the server's tools after one
   * failed call. On, the start screen serves the same address and keeps it up
   * while editors come and go. The row exists only when a start screen is
   * behind this editor: anywhere else the switch could do nothing.
   *
   * The same row as every setting below it, in the section it governs — no
   * heading, no sentence under it. The hint rides on the label's hover.
   *
   * While the start screen runs editors it serves MCP for all of them, so the
   * switch shows on and is held there: turning it off would move the endpoint
   * into this editor and cut off every other app sending to the same agent.
   * The hint then says why it cannot move.
   */
  const STAY_HINT = "Your agent stays connected when you switch or restart apps."
  const STAY_SHARED_HINT = "Every app you start from the start screen shares this address, so it stays on."
  let staySwitching = false
  let stayShared = false
  const stay = switchRow("Stay on between apps", STAY_HINT, (value) => void setStay(value))
  stay.row.hidden = true

  function showStayShared(shared: boolean): void {
    if (shared === stayShared) return
    stayShared = shared
    const hint = shared ? STAY_SHARED_HINT : STAY_HINT
    stay.toggle.setAttribute("aria-description", hint)
    stay.row.querySelector(".de-ann-setting-label")?.setAttribute(TIP_ATTR, hint)
    stay.toggle.disabled = shared
  }

  /**
   * Flips at once and settles on the server's answer. The switch is held while
   * the endpoint moves, so a second press cannot start a second move.
   */
  async function setStay(on: boolean): Promise<void> {
    if (staySwitching || stayShared) return
    staySwitching = true
    stay.toggle.setAttribute("aria-checked", String(on))
    stay.toggle.disabled = true
    try {
      const response = await fetch(`${editor.apiBase}/mcp/stay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ on }),
      })
      const payload = (await response.json().catch(() => null)) as { message?: string } | null
      if (!response.ok) throw new Error(payload?.message ?? "The editor didn’t answer.")
    } catch (error) {
      stay.toggle.setAttribute("aria-checked", String(!on))
      editor.toast(
        {
          title: on ? "Couldn’t keep MCP on between apps" : "MCP is still on between apps",
          description: error instanceof Error ? error.message : String(error),
        },
        "error"
      )
    } finally {
      staySwitching = false
      stay.toggle.disabled = stayShared
      void refreshMcp()
    }
  }

  /**
   * Ask the server where it is and whether anybody arrived.
   *
   * Polled rather than pushed, and slowly. The fact changes at human speed — an
   * agent is attached when somebody edits a config file and restarts a tool —
   * and the panel is usually not even on screen. A socket for this would be
   * more machinery than the question deserves.
   *
   * Three states, and the middle one is why `agents` (how many completed a
   * handshake) and `waiting` (how many are parked in `wait_for_change`) are
   * both reported. An agent that is attached but busy is a WORKING setup;
   * showing it as disconnected the moment it went off to do the work it was
   * just handed is how a correct configuration comes to look broken.
   */
  let mcpRequest = 0
  async function refreshMcp(): Promise<void> {
    mcpRequest += 1
    const request = mcpRequest
    try {
      const response = await fetch(`${editor.apiBase}/mcp/status`)
      if (!response.ok) throw new Error("status")
      const status = (await response.json()) as {
        url: string | null
        listening: boolean
        agents: number
        waiting: number
        stay?: boolean
        canStay?: boolean
        shared?: boolean
        /** Why the start screen could not host the shared address, when it could not. */
        reason?: string
      }
      if (request !== mcpRequest) return
      mcpAddress.textContent = status.url ?? "not running"
      stay.row.hidden = status.canStay !== true
      if (!staySwitching) {
        showStayShared(status.shared === true)
        stay.toggle.setAttribute("aria-checked", String(status.stay === true || status.shared === true))
      }

      /*
       * THREE FACTS, AND THEY FAIL INDEPENDENTLY.
       *
       * This block read one flag and got it wrong. `endpointListening` is set
       * by the launcher when OUR OWN port binds, so it is true from the moment
       * the editor starts — and the panel, reading it as "connected", told
       * every designer their agent was attached before they had configured one.
       * The status was decorative: it said the same thing forever.
       *
       * So the order below is the order the setup can fail in. Is our port up
       * at all? Then has anything completed a handshake? Then is it parked
       * waiting, or off doing the work it was handed? Each sentence is only
       * reachable when the one before it is true, which is what makes the line
       * worth reading rather than worth ignoring.
       */
      if (!status.url || !status.listening) {
        // The start screen's own reason when it holds the shared address and
        // could not bind it; the general sentence otherwise.
        paintMcp({
          kind: "off",
          reason:
            typeof status.reason === "string" && status.reason.length > 0
              ? `Not running. ${status.reason}`
              : "Not running. Another editor may be using the port.",
        })
      } else if (status.agents < 1) {
        paintMcp({ kind: "idle" })
      } else {
        // Attached but not parked in `wait_for_change` is a working setup,
        // mid-turn — and it must not read as a broken one, or a correct
        // configuration looks like a failure every time the agent goes off to
        // do its job.
        paintMcp({ kind: "on", working: !(status.waiting > 0) })
      }
      // The first handshake is what makes "Send to agent" worth offering.
      if (!mcpAgentSeen() && status.url && status.listening && status.agents > 0) {
        noteMcpAgent()
        paintPrimary()
        syncSettings()
      }
    } catch {
      if (request !== mcpRequest) return
      // A dead route reads the same as a refusal, the bargain `ai/transport.ts`
      // makes too: say nothing confident rather than invent a state.
      paintMcp({ kind: "off", reason: "Could not reach the Dezzi server." })
    }
  }

  /*
   * AGENT IS ONE COHERENT SECTION, above Settings: Step 1 connects to a local
   * harness agent (or MCP for an external agent), Step 2 sets how each send
   * initiates (Same chat or New chat), and Agent may governs local runs.
   */
  const mcpDetails = el("div", { class: "de-mcp-details" }, [
    // A field-and-action pair: Copy sits beside the address at its height, and
    // wraps under it only when the panel cannot fit the whole address.
    el("div", { class: "de-mcp-row" }, [mcpAddress, mcpCopy]),
    mcpError,
    stay.row,
  ])
  const mcpBody = el("div", { class: "de-mcp" }, [
    el("div", { class: "de-ann-setting de-ann-send-to" }, [hintedLabel("Connect to", SEND_TO_HINT), targetSelect]),
    connectRow,
    connectError,
    projectRow,
    groupRow,
    harnessOptionsBox,
    mcpDetails,
    el("div", { class: "de-ann-setting de-ann-send-mode" }, [hintedLabel("Each send", SEND_MODE_HINT), modeSelect]),
    policyRow,
  ])

  settingsBody.append(
    el("div", { class: "de-ann-setting-group" }, [
      el("div", { class: "de-ann-setting de-ann-detail" }, [
        hintedLabel("Brief detail", BRIEF_DETAIL_HINT),
        formatSelect,
      ]),
      sendOnSave.row,
      el("div", { class: "de-ann-setting" }, [
        // Stated forward to match the switch. The hint carries the half the
        // label cannot: that turning it off is scoped to this page load.
        hintedLabel("Show pins", SHOW_PINS_HINT),
        hideMarkers,
      ]),
      clearOnCopy.row,
      blockInteractions.row,
    ])
  )

  const settings = el("div", { class: "de-ann-settings" }, [settingsBody])
  const appearanceBody = el("div", { class: "de-ann-appearance" }, [
    el("div", { class: "de-ann-setting-group" }, [accentRow, avatarCursorRow.row]),
  ])

  function syncSettings(): void {
    const current = annotationSettings()
    // Both surfaces onto `hideUntilRestart`, off ONE read, in one place. Either
    // of them keeping its own copy is how a switch comes to say "off" over a
    // page with no markers on it.
    // Inverted at the read for the reason given where the switch is built: the
    // stored flag says "hidden" and the label says "shown", and this is the one
    // other place the two meet.
    hideMarkers.setAttribute("aria-checked", String(!current.hideUntilRestart))
    setGlyph(
      visibility,
      current.hideUntilRestart ? "EyeOff" : "Eye",
      // Verb and object, and no "on the page": a marker has nowhere else to be.
      // This button and the settings switch now share the phrase "Show markers"
      // on purpose — they are one setting, and the button names the action
      // while the switch names the state.
      current.hideUntilRestart ? "Show pins" : "Hide pins"
    )
    // `aria-checked` rather than `.checked`, for the same reason the switch
    // above reads it back on click: the attribute IS the state now, and the
    // stylesheet paints off it. Written as a string because that is what an
    // attribute holds — `String(false)` is "false", not the empty attribute a
    // boolean property would leave behind.
    clearOnCopy.toggle.setAttribute("aria-checked", String(current.clearOnCopy))
    blockInteractions.toggle.setAttribute("aria-checked", String(current.blockPageInteractions))
    sendOnSave.toggle.setAttribute("aria-checked", String(current.sendOnSave))
    paintAppearance()

    /*
     * The chosen level, painted onto the menu rather than across four segments.
     *
     * The fallback is not defensive padding: a settings blob written by a build
     * that spelled the levels differently resolves to no match at all, and a
     * `<select>` handed a value none of its options carry goes BLANK — a
     * dropdown showing nothing, over a brief that is still being written at
     * some level. Falling back to the first option means the control always
     * names a real level, and the next write repairs the stored value.
     */
    const level = OUTPUT_DETAILS.some((entry) => entry.id === current.outputDetail)
      ? current.outputDetail
      : OUTPUT_DETAILS[0].id
    if (formatControl.value !== level) formatControl.value = level
    // The target and send mode in force, not the raw stored picks.
    paintTargets()
    const target = sendTarget()
    if (targetControl.value !== target) targetControl.value = target
    const mode = sendMode(target)
    if (modeControl.value !== mode) modeControl.value = mode
    const agentId = targetAgent(target)
    const needsConnect = Boolean(agentId && agentsListed() && !agentConnected(agentId))
    connectRow.hidden = !needsConnect
    const failedMessage = needsConnect && agentId ? (connectErrors.get(agentId) ?? null) : null
    connectError.hidden = !failedMessage
    if (failedMessage) connectError.textContent = failedMessage
    if (needsConnect) {
      const checking = Boolean(agentId && connectingAgents.has(agentId))
      connectRow.setAttribute("aria-busy", String(checking))
      connectStatusName.textContent = checking ? "Checking…" : failedMessage ? "Connection failed" : "Not connected"
      connectButton.textContent = failedMessage && !checking ? "Retry" : "Connect"
      if (checking) connectButton.setAttribute("aria-disabled", "true")
      else connectButton.removeAttribute("aria-disabled")
    } else {
      connectRow.setAttribute("aria-busy", "false")
    }
    mcpDetails.hidden = target !== "mcp"
    const projects = agentId ? agentProjects(agentId) : []
    paintProjects(agentId)
    projectRow.hidden = !agentId || projects.length <= 1
    const activeProjectId = agentId ? agentProject(agentId) : null
    if (!projectRow.hidden && agentId) {
      const picked = activeProjectId ?? "current"
      if (projectControl.value !== picked) projectControl.value = picked
    }
    const groups = agentId && activeProjectId ? agentProjectGroups(agentId, activeProjectId) : []
    paintGroups(agentId, activeProjectId)
    groupRow.hidden = !agentId || groups.length === 0
    if (!groupRow.hidden && agentId && activeProjectId) {
      const pickedGroup = agentGroup(agentId, activeProjectId) ?? ""
      if (groupControl.value !== pickedGroup) groupControl.value = pickedGroup
    }
    if (agentId && agentsListed() && agentConnected(agentId) && agentOptions(agentId).length === 0) {
      void loadAgentOptions(editor.apiBase, agentId)
    }
    syncHarnessOptions(agentId)
    policyRow.hidden = !agentId
    const policy = agentPolicy()
    if (policyControl.value !== policy) policyControl.value = policy
    paintConnectionStatus()
  }

  /* ---------- the section ---------- */

  /*
   * What you can do with the list, directly under it: the two glyphs on the
   * left act on the list in place, the two labelled buttons on the right hand
   * it over. The bin sits at the opposite end from Send.
   */
  const ctas = el("div", { class: "de-ann-ctas" }, [
    el("span", { class: "de-ann-tools" }, [visibility, clearAll]),
    el("span", { class: "de-ann-actions" }, [primaryButton, copyButton]),
  ])

  /*
   * ONE SECTION, "Notes and edits": the list and nothing else. No tally — the
   * rows are the section and are never off screen. The sentence that said how
   * the list is sent rides on the title's hover, the way MCP's does, and the
   * detail menu lives in Settings.
   */
  const outboxSection = section(
    "Notes and edits",
    list,
    undefined,
    false,
    "Sent to your agent as one brief, in this order."
  )

  /*
   * The empty state is the TAB's, not the section's: a header over an empty
   * body would be the panel filing nothing under a name.
   */
  const empty = emptyState()

  /*
   * Agent and Settings are the two blocks ALWAYS in the column; Agent comes
   * first, so it anchors everything inserted above it.
   */
  const mcpSection = section(
    "Agent",
    mcpBody,
    mcpState,
    false,
    "Connect a local harness agent or an external agent over MCP."
  )
  const settingsSection = section("Settings", settings)
  const appearanceSection = section(
    "Appearance",
    appearanceBody,
    undefined,
    true,
    "Customize accent color and cursor style.",
    "actions.appearance"
  )
  const appearanceFoldBody = appearanceSection.querySelector<HTMLElement>(".de-section-body")
  if (appearanceFoldBody && !appearanceFoldBody.hidden) {
    ensureAccentFace()
  } else {
    appearanceSection.querySelector(".de-section-header")?.addEventListener("click", () => {
      if (appearanceFoldBody && !appearanceFoldBody.hidden) ensureAccentFace()
    })
  }

  function openAgentSettings(): void {
    const headerToggle = mcpSection.querySelector<HTMLButtonElement>(".de-section-toggle")
    if (headerToggle && headerToggle.getAttribute("aria-expanded") === "false") {
      headerToggle.click()
    }
    mcpSection.scrollIntoView?.({ block: "nearest" })
    targetControl.focus()
  }

  function copyBriefFallback(): void {
    const items = outboxItems()
    if (items.length > 0) {
      copyHandover(editor.toast)
      return
    }
    const active = cardRun()
    if (active?.run.sentItems.length) {
      const text = active.run.sentItems.map((item, idx) => `${idx + 1}. ${item.text}`).join("\n")
      void copyText(text).then((copied) => {
        if (copied) editor.toast(`Copied ${plural(active.run.sentItems.length, "item")}`)
        else editor.toast(COPY_REFUSED, "error")
      })
      return
    }
    copyHandover(editor.toast)
  }

  async function retryFromCard(): Promise<void> {
    await refreshAgents(editor.apiBase)
    if (sendTarget() === "mcp") {
      mcpCheckedAt = 0
      await refreshMcp()
    }
    paintPrimary()
    syncSettings()
    if (!sendReachable()) {
      openAgentSettings()
      editor.toast("No agent is connected. Connect an agent below, then press Retry.", "error")
      return
    }
    const retried = await retryLastSend({
      apiBase: editor.apiBase,
      toast: (message, kind) => editor.toast(message, kind),
    })
    if (!retried && sendState().kind !== "sending") {
      await finish()
    }
  }

  function itemChangeId(item: OutboxItem): string | null {
    const record = item.type === "note" ? item.note : item.edit
    return record.sentAt && record.sentIn ? record.sentIn : null
  }

  function renderItemRow(item: OutboxItem, index: number): HTMLElement {
    return item.type === "note" ? noteRow(item.note, index) : editRow(item.edit, index)
  }

  /*
   * THE RUN SESSION SECTION, for the agent Dezzi started: groups sent notes
   * and edits in one streamlined section (`run-card.ts`) with inline error
   * recovery and stays when the list empties (Clear on copy or send).
   */
  const card = runCard({
    apiBase: editor.apiBase,
    toast: (message, kind, action) => editor.toast(message, kind, action),
    inView: () => {
      const state = editor.getState()
      return state.inspectorOpen && !state.chromeHidden && state.inspectorTab === "annotations"
    },
    showTab: () => editor.setState({ inspectorOpen: true, inspectorTab: "annotations" }),
    onRetry: () => {
      void retryFromCard()
    },
    onReconnect: async (agentId: string) => {
      if (!agentId) return
      await connectSelectedAgent(agentId)
    },
    onSwitchAgent: () => {
      const current = sendTarget()
      const currentAgent = targetAgent(current)
      const ready = availableAgents().filter((entry) => entry.state === "connected")
      const nextReady = ready.find((entry) => entry.id !== currentAgent)
      if (nextReady) {
        updateSettings({ sendTarget: `agent:${nextReady.id}` })
        editor.toast(`Switched to ${nextReady.name}.`)
        return
      }
      if (current !== "mcp" && mcpAgentSeen()) {
        updateSettings({ sendTarget: "mcp" })
        mcpCheckedAt = 0
        refreshMcpSoon()
        editor.toast("Switched to MCP.")
        return
      }
      if (current !== "mcp") {
        updateSettings({ sendTarget: "mcp" })
        mcpCheckedAt = 0
        refreshMcpSoon()
      }
      openAgentSettings()
    },
    onAllowAllAndRetry: () => {
      updateSettings({ agentPolicy: "all" })
      void retryFromCard()
    },
    onCopyBrief: () => {
      copyBriefFallback()
    },
    onOpenAgentSettings: () => {
      openAgentSettings()
    },
    renderSentRows: (changeIds) => {
      const all = outboxItems()
      const nums = outboxNumbers(all)
      return all
        .filter((item) => {
          const cid = itemChangeId(item)
          return Boolean(cid && changeIds.has(cid))
        })
        .map((item, idx) => renderItemRow(item, nums.get(item.type === "note" ? item.note.id : item.edit.id) ?? idx + 1))
    },
  })

  const node = el("div", { class: "de-ann" }, [
    empty,
    outboxSection,
    /*
     * The handover buttons sit OUTSIDE the section so folding the list away
     * cannot hide the button that finishes the session.
     */
    ctas,
    mcpSection,
    settingsSection,
    appearanceSection,
  ])

  /**
   * A row lights its pin, and a pin lights its row, through one pair of calls.
   *
   * The class and the event are set together and never apart. Leaving the row's
   * own highlight to CSS `:hover` would be a second, independent answer to "is
   * the pointer on this row" — and the day the event fails to send, the panel
   * would still light up and the page would not, which reads as the marker
   * being broken rather than the seam.
   *
   * Focus drives the same pair as the pointer, for the reason the trailing
   * actions are revealed on `:focus-within`: a keyboard user arriving at a row
   * is standing on it just as much as a pointer is, and a highlight they can
   * never trigger is a feature that does not exist for them.
   */
  function trackHover(row: HTMLElement, id: string): HTMLElement {
    row.setAttribute(ITEM_ID, id)
    const enter = (): void => {
      row.classList.add("de-ann-item--hover")
      announceHover(id)
    }
    const leave = (): void => {
      row.classList.remove("de-ann-item--hover")
      announceHover(null)
    }
    row.addEventListener("mouseenter", enter)
    row.addEventListener("mouseleave", leave)
    row.addEventListener("focusin", enter)
    row.addEventListener("focusout", (event) => {
      // `focusout` fires on every hop between this row's own buttons. Tabbing
      // from edit to delete would otherwise report the row left and re-entered,
      // and the pin would blink once per key.
      if (row.contains((event as FocusEvent).relatedTarget as Node | null)) return
      leave()
    })
    return row
  }

  /**
   * WHAT BECAME OF THE SEND, as a plain word after the disc.
   *
   * No chip, no fill, no outline and no second disc: the disc and the pin are
   * one object and stay as they are in every state. The word is the panel's
   * 12px text in its state's ink; a short fact the state owes (what the page
   * gives now, the agent's reason) follows it on the same line, dimmer and cut
   * short, so the row stays two lines. Its long form is the row's tooltip.
   * Every word comes from `rowView`, the one owner of a row's state.
   */
  function stateHead(item: OutboxItem, index: number, sharedPlaces = ""): HTMLElement {
    const view = rowView(item)
    const head = el("div", { class: "de-ann-item-head" }, [el("span", { class: "de-ann-index" }, [String(index)])])
    /*
     * A note whose element is not on the page says so in the same slot, in
     * the head line every row already has, so the row keeps its two lines. An
     * unsent note has no state word, and the fact takes the word's place; a
     * sent one keeps its word and the fact follows it, as any fact does.
     */
    const missing = item.type === "note" && noteMissing(item.note.id)
    /*
     * An unsent edit on a component used elsewhere says so in the same free
     * slot ("Used in 5 places"), visible without hover: the one fact
     * the preview cannot show. The slot exists from the first paint, so the
     * answer landing later fills it without adding a line. Once a state word
     * takes the slot the edit has gone out, and the fact stays in the tooltip.
     */
    if (!view.word && !missing && sharedPlaces) {
      head.append(
        el("span", { class: "de-ann-state-line" }, [
          el("span", { class: "de-ann-state", "data-de-state": "shared" }, [sharedPlaces]),
        ])
      )
      return head
    }
    if (!view.word && !missing) return head
    const sentence = missing ? `${NOT_FOUND_SENTENCE}${view.sentence ? ` ${view.sentence}` : ""}` : (view.sentence ?? "")
    const mark = el("span", { class: "de-ann-state-line", title: sentence }, [
      view.word
        ? el("span", { class: "de-ann-state", "data-de-state": view.state }, [view.word])
        : el("span", { class: "de-ann-state", "data-de-state": "not-found" }, [NOT_FOUND_WORDS]),
    ])
    const detail = view.word && missing ? NOT_FOUND_WORDS.toLowerCase() : view.detail
    if (detail) mark.append(el("span", { class: "de-ann-state-detail" }, [`: ${detail}`]))
    head.append(mark)
    return head
  }

  /**
   * Pointer and keyboard activation shared by note and edit rows. Clicking a
   * trailing action button stays on that button; activating the row itself
   * brings the target into view on the canvas (and opens the composer for notes).
   */
  function rowActivate(onActivate: () => void): {
    tabindex: string
    onclick: (event: Event) => void
    onkeydown: (event: Event) => void
  } {
    return {
      tabindex: "0",
      onclick: (event: Event) => {
        if ((event.target as Element | null)?.closest(".de-ann-item-actions")) return
        onActivate()
      },
      onkeydown: (event: Event) => {
        const key = event as KeyboardEvent
        if (key.target !== key.currentTarget) return
        if (key.repeat || key.metaKey || key.ctrlKey || key.altKey || key.shiftKey) return
        if (key.key !== "Enter" && key.key !== " ") return
        key.preventDefault()
        onActivate()
      },
    }
  }

  /** The row's tooltip: its long form, then the state as a sentence. */
  function rowTitle(lines: string[], item: OutboxItem): string {
    const sentence = rowView(item).sentence
    const reason = item.type === "note" ? notFoundReason(item.note.id) : null
    const missing = reason ? [reason] : []
    return [...lines, ...missing, ...(sentence ? [sentence] : [])].join("\n")
  }

  /**
   * One note, as a row you can act on without acting on the rest.
   *
   * TWO ACTIONS, WHERE THERE WERE THREE. The tick is gone.
   *
   * Resolving was a toggle beside a delete, and the pair was defended on the
   * grounds that they are different — resolve keeps the note in the session's
   * history, delete takes the only copy with it. That distinction is real in
   * the data and turned out not to be real to the person using the panel: both
   * controls take a dealt-with note off the list, they sit 2px apart under
   * near-identical 18px buttons, and the difference only exists if you go
   * looking for a resolved note later, which this panel gives you no way to do.
   * One of the two was therefore a 33% wider action column and a coin toss.
   *
   * The status field went with it. For a while it survived as read-only
   * machinery — set by nothing, still filtered on in four places — and that is
   * a worse state than either having the feature or not: a reader cannot tell
   * from the code that "resolved" is unreachable. Deleting a note is now the
   * only way to take it off this list, which is what the tick's removal always
   * meant.
   */
  function noteRow(note: AnnotationRecord, index: number): HTMLElement {
    const subject = noteSubject(note)
    // A drawing's marks, second in the tooltip: what the comment's "this" is.
    const marks = marksLine(note.sketch)
    const item: OutboxItem = { type: "note", at: 0, note }
    const state = rowView(item).state

    /*
     * A bin rather than a cross, which the edit row keeps.
     *
     * The two rows do different things under the same-shaped button: dropping
     * an edit reverts the page, deleting a note destroys only the note. Giving the destructive one a different
     * drawing is the cheapest way to say that before the label is read — the
     * same bin the layers tree deletes with.
     *
     * No confirm, unlike the footer's clear-all: one row is one mistake, and a
     * control you use on most rows in a session cannot ask twice every time.
     * The recovery is an UNDO instead — see `erase` below.
     */
    const openNote = (): void => {
      window.dispatchEvent(new CustomEvent(EDIT_EVENT, { detail: { id: note.id } }))
    }

    const remove = el(
      "button",
      {
        class: "de-mini de-mini--danger",
        type: "button",
        "data-de-tip": DELETE_NOTE,
        "aria-label": DELETE_NOTE,
        /*
         * The row closes first, and the store is written once it has: the
         * delete rebuilds this whole list through its subscription, and doing
         * both at once would race the rebuild against the row's departure.
         */
        onclick: (event: Event) => {
          event.stopPropagation()
          const row = (event.currentTarget as HTMLElement).closest(".de-ann-item")
          const outcome = row instanceof HTMLElement ? leaveRow(row) : ({ kind: "instant" } as const)
          if (outcome.kind === "busy") return
          // Synchronous where the row cannot close — see `leaveRow`. A delete
          // does not become async because a panel happens to be paintable.
          if (outcome.kind === "leaving") void outcome.done.then(erase)
          else erase()
        },
      },
      [icon("Trash", tokens.icon.marker)]
    )

    /*
     * THE DELETE, AND THE WAY BACK FROM IT.
     *
     * One click, and a step on the editor's one undo timeline: Cmd+Z brings the
     * note back, and so does the card's Undo, which is the same step
     * (`undoNoteStep`), so the two cannot disagree.
     *
     * The card names WHICH note, because by the time it appears the row is
     * gone. Nothing is raised if the store had already dropped it — a second
     * press during the row's departure, or a clear-all landing first.
     */
    function erase(): void {
      const removed = deleteNote(note.id)
      if (!removed) return
      const subject = noteSubject(removed.note)
      // "Deleted the drawing on the page", not "the note on Drawing on the page".
      const said = removed.note.kind === "drawing" ? `Deleted the ${subject[0].toLowerCase()}${subject.slice(1)}` : `Deleted the note on ${noteSubject(removed.note)}`
      editor.toast(said, "info", {
        label: "Undo",
        onClick: () => undoNoteStep(removed.step),
      })
    }

    /*
     * Rewriting a note happens where the note is, not in the row.
     *
     * The composer already exists on the canvas, anchored to the thing the note
     * is about — so this asks for it back rather than growing a second editor
     * in a 260px panel that could not show the reader what they were writing
     * about. `EDIT_EVENT` is the whole of how it asks: the panel names the
     * note, the canvas scrolls it into view and decides what reopening looks like.
     *
     * A PENCIL, where this drew the text mark. `Type` was chosen because the
     * set had no pencil and it was the closest thing to "the words" available —
     * but a `T` is what every other toolbar puts on "insert text" or "text
     * style", so the button read as a formatting control for the note rather
     * than as a way back into writing it. The set has a pencil now.
     */
    const edit = el(
      "button",
      {
        class: "de-mini",
        type: "button",
        "data-de-tip": EDIT_NOTE,
        "aria-label": EDIT_NOTE,
        onclick: (event: Event) => {
          event.stopPropagation()
          openNote()
        },
      },
      [icon("Pencil", tokens.icon.marker)]
    )
    return trackHover(
      el(
        "div",
        {
          class: "de-ann-item de-ann-item--note",
          "data-de-state": state,
          ...rowActivate(openNote),
        },
        [
        /*
         * No "Note" chip: the row carries a numbered disc matching its pin, and
         * its line is a sentence somebody typed. An edit row has the same disc
         * and a sentence the editor wrote. After a send, the state follows the
         * disc as a word (`stateHead`).
         */
        stateHead(item, index),
        /*
         * ONE LINE: what the designer wrote, and nothing under it.
         *
         * The second line was the filing note — "OverviewComponent ·
         * overview.html:24", or the quoted run of text for a text note. It is
         * the tool's own bookkeeping, and it was printed on every row of a
         * 260px column, so half the ink in the list went to strings the reader
         * did not write and cannot act on. The pin on the canvas already says
         * where a note is; the number on the row ties the two together.
         *
         * It is not deleted, it is demoted to the row's tooltip, which is where
         * the rest of this panel keeps a long form of a short line. The brief
         * still carries the selector, the component and the file — that is the
         * copy an agent reads, and it was never this line.
         */
        el("div", { class: "de-ann-item-body" }, [
          el("div", { class: "de-ann-item-line", title: rowTitle([note.comment, ...(marks ? [marks] : []), subject], item) }, [
            note.comment,
          ]),
        ]),
        el("div", { class: "de-ann-item-actions" }, [edit, remove]),
      ]
      ),
      note.id
    )
  }

  /**
   * One edit the designer made, as a note the editor wrote for them.
   *
   * It reads like a typed note — a numbered disc and one sentence — because it
   * is one now: the editor writes nothing to source, so an edit is a request
   * for the agent exactly as a typed note is. The Ready, In your files and
   * Needs the agent badges went with the codemod they reported on.
   */
  function editRow(edit: EditRecord, index: number): HTMLElement {
    const change = editNoteText(edit)
    const where = whereOf(edit.target)
    const item: OutboxItem = { type: "edit", at: 0, edit }
    const state = rowView(item).state
    // Before a send the cross withdraws the edit; after one it only takes the
    // row off the list (`core/withdraw.ts` holds the rule).
    const dropLabel = edit.sentAt ? REMOVE_SENT_EDIT : DROP_EDIT
    // Asked for every edit row; answered for the few whose component the server
    // finds in more than one place. The first call per component starts a
    // lookup and returns nothing, and the subscription below repaints when it
    // lands — a render cannot wait on a project walk. It goes in the row's
    // tooltip and, short, in the head line's free slot; never as a line of its own.
    const shared = sharedComponentWarning(edit.target?.componentName ?? "")
    const sharedPlaces = sharedComponentPlaces(edit.target?.componentName ?? "")

    const focusEdit = (): void => {
      window.dispatchEvent(new CustomEvent(FOCUS_EVENT, { detail: { id: edit.id } }))
    }

    const remove = el(
      "button",
      {
        class: "de-mini de-mini--danger",
        type: "button",
        "data-de-tip": dropLabel,
        "aria-label": dropLabel,
        /*
         * ANY ROW, IN ANY ORDER — and this is why that is safe.
         *
         * Undo is a timeline and has to be walked backwards, because steps
         * compose. This is not undo. A row is one (element, property), and the
         * journal collapses every repeat of that pair onto the same row, so no
         * two rows can describe the same property of the same element. Rows are
         * independent by construction and the third of seven can go without
         * disturbing the other six.
         *
         * The same rule is what lets the preview revert: restoring this row's
         * "from" would be reckless if a later row could have written the same
         * property afterwards, and collapse guarantees none did.
         */
        // The row disappears and the pixels go back, which says it all.
        onclick: (event: Event) => {
          event.stopPropagation()
          withdrawEdit(edit.id)
        },
      },
      [icon("X", tokens.icon.marker)]
    )

    /*
     * Discard alone, and the missing edit button is not an oversight.
     *
     * A note row's edit reopens the composer the note was written in. An edit
     * row's sentence is the editor's record of what the Design panel did, and
     * the way to change it is to change the element again, which updates this
     * row. Clicking the row itself scrolls its element into view and selects it.
     */
    return trackHover(
      el(
        "div",
        {
          class: "de-ann-item de-ann-item--edit",
          "data-de-state": state,
          ...rowActivate(focusEdit),
        },
        [
          stateHead(item, index, sharedPlaces),
          el("div", { class: "de-ann-item-body" }, [
            /*
             * The element this changed rides in the TOOLTIP, for the reason the
             * note row's second line went: one row, one line. An edit's
             * sentence does not name the thing it happened to, so the tooltip
             * does real work here.
             */
            /*
             * THE BLAST RADIUS ("Button is used in 4 other places. This changes
             * all of them.") rides in the tooltip with the element. It was a
             * third line under the sentence, and it arrived after the first
             * paint (the count is a project walk), so the row grew under the
             * reader's eye: a row keeps its line count in every state. A line
             * reserved on every edit row would cost every row a line for a
             * rare fact. The short form shows in the head line (`stateHead`)
             * until the edit is sent; the brief tells the agent the same.
             */
            el("div", { class: "de-ann-item-line", title: rowTitle([change, where, ...(shared ? [shared] : [])], item) }, [change]),
          ]),
          el("div", { class: "de-ann-item-actions" }, [remove]),
        ]
      ),
      // The canvas paints a pin for an edit too, so hovering the row lights it.
      edit.id
    )
  }

  /*
   * The avatar, waiting to be talked to, in the 24px the bubble glyph held: it
   * draws at 40 and overhangs that box, so the line under it stays where it
   * was. Drawn while the list is empty and destroyed with its first row (its
   * blink is a loop, and a loop runs only while its wait is on screen).
   */
  function emptyState(): HTMLElement {
    return el("div", { class: "de-empty de-ann-empty" }, [
      el("span", { class: "de-ann-empty-face", "aria-hidden": "true" }),
      el("div", {}, [EMPTY_DETAIL]),
    ])
  }
  let emptyFace: AvatarHandle | null = null
  let emptyFaceWanted = false
  let emptyFaceLoading = false
  function paintEmptyFace(waiting: boolean): void {
    emptyFaceWanted = waiting
    if (!waiting) {
      emptyFace?.destroy()
      emptyFace = null
      return
    }
    const host = empty.querySelector(".de-ann-empty-face")
    if (emptyFace || !host) return
    const mountFrom = (mod: NonNullable<ReturnType<typeof getChunkSync<"avatar">>>): void => {
      if (!emptyFaceWanted || emptyFace) return
      const currentHost = empty.querySelector(".de-ann-empty-face")
      if (!currentHost) return
      ensureSheet("avatar", mod.avatarCss())
      emptyFace = mod.mountAvatar(currentHost, { form: "talk", size: 40, emotion: "idle" })
      emptyFace.node.setAttribute("data-blink", "")
    }
    const sync = getChunkSync("avatar")
    if (sync) {
      mountFrom(sync)
      return
    }
    if (emptyFaceLoading) return
    emptyFaceLoading = true
    void loadChunk("avatar").then(
      (mod) => {
        emptyFaceLoading = false
        mountFrom(mod)
      },
      () => {
        emptyFaceLoading = false
      }
    )
  }


  function render(): void {
    /*
     * The outbox repaints on four stores, and two of them fire while the reader
     * is looking at a row halfway down it — a note deleted from its own row, an
     * edit landing from a scrub on the canvas. The list is emptied and refilled
     * below, and an emptied scroller is clamped to the top by the next layout,
     * so without this the list jumps under the hand working in it.
     * `core/scroll.ts` carries the mechanism.
     */
    const scroller = node.parentElement?.classList.contains("de-tabpanel") ? node.parentElement : undefined
    const hold = holdScroll(node, scroller)
    clear(list)
    const items = outboxItems()
    const filled = items.length > 0

    copyButton.disabled = !filled
    paintPrimary()

    // Notes, and the edits that are finished: an open edit is a change, and
    // the clear control never withdraws one.
    const nextNoteCount = items.reduce((total, item) => total + (item.type === "note" ? 1 : 0), 0)
    const nextFinishedEdits = items.flatMap((item) => (item.type === "edit" && rowFinished(item) ? [item.edit] : []))
    // Disarm Clear all if the clearable set changed while armed so confirming
    // never deletes newly arrived notes or finished edits the prompt did not describe.
    if (
      arm.target() === clearAll &&
      (nextNoteCount !== noteCount || nextFinishedEdits.length !== finishedEdits.length)
    ) {
      arm.disarm()
    }
    noteCount = nextNoteCount
    finishedEdits = nextFinishedEdits
    if (!noteCount && !finishedEdits.length) arm.disarm()
    paintClear()

    syncSettings()
    refreshMcpSoon()

    /*
     * ONE RUN OF NUMBERS, in the order things happened. The number is the
     * item's position in `outboxItems()`, so the row, the pin on the canvas and
     * the brief all call it the same thing. Items carried into the active chat
     * session render inside the Chat Session section (no duplicates); remaining
     * drafts or items from outside that session stay in Notes and edits.
     */
    const numbers = outboxNumbers(items)
    const active = cardRun()
    const groupedIds = active ? changeIdsForSession(active.run, active.changeId) : null
    const draftItems = groupedIds
      ? items.filter((item) => {
          const cid = itemChangeId(item)
          return !cid || !groupedIds.has(cid)
        })
      : items
    list.append(
      ...draftItems.map((item, index) =>
        renderItemRow(item, numbers.get(item.type === "note" ? item.note.id : item.edit.id) ?? index + 1)
      )
    )

    /*
     * WHAT IS ON SCREEN. When unsent drafts exist, Notes and edits and its
     * controls (`.de-ann-ctas`: visibility, clear, Start new chat / Send, Copy)
     * stay grouped together at the top, above any active Chat Session section.
     * When all outbox items belong to the active session (no unsent drafts),
     * the Chat Session leads the tab and `.de-ann-ctas` sits directly below it
     * while outbox items remain. The empty state appears only when neither
     * outbox items nor an active session exist.
     *
     * A block with nothing to say LEAVES THE DOCUMENT rather than hiding, and
     * is detached rather than rebuilt, so the detail menu and the buttons keep
     * their listeners and whoever's focus was on them. Placed bottom-up,
     * because each block goes in before a sibling already in the column.
     */
    const hasDrafts = draftItems.length > 0
    const shown = filled
    const running = card.update()
    if (hasDrafts) {
      place(card.node, running, mcpSection)
      place(ctas, shown, inColumn(card.node) ? card.node : mcpSection)
      place(outboxSection, true, inColumn(ctas) ? ctas : inColumn(card.node) ? card.node : mcpSection)
    } else {
      place(outboxSection, false, null)
      place(ctas, shown, mcpSection)
      place(card.node, running, inColumn(ctas) ? ctas : mcpSection)
    }
    place(empty, !shown && !running, mcpSection)
    paintEmptyFace(!shown && !running)
    // Last: the release measures the rebuilt column.
    hold.release()
  }

  /**
   * Is this block in the column right now — asked of THIS parent, not of the
   * document.
   *
   * `isConnected` is the obvious call and it is the wrong question. It means
   * "reachable from a Document", so it is false for every block here whenever
   * the tab itself is off the document — which is most of the tab's life in
   * the test host, and any moment the inspector is holding a pane it has not
   * mounted. Every block then reported itself absent, `place` re-inserted one
   * that was already there, and an insert of a node that already has this
   * parent is a MOVE: the column quietly reordered itself, which is how the
   * buttons ended up above the section they belong under.
   *
   * The question this file actually asks is about membership of one parent, so
   * that is what it asks.
   */
  function inColumn(block: HTMLElement): boolean {
    return block.parentNode === node
  }

  /** In the column right before `before`, or out of it entirely. */
  function place(block: HTMLElement, wanted: boolean, before: Node | null): void {
    if (!wanted) {
      block.remove()
      return
    }
    if (block === before) return
    if (block.parentNode !== node || block.nextSibling !== before) {
      node.insertBefore(block, before)
    }
  }

  /*
   * Three stores, one list. Nothing unsubscribes: the inspector builds its tabs
   * once and holds them for the life of the editor, so a disposer kept here
   * would be a function with no caller. Every mutation above therefore leaves
   * the repaint to the store — calling `render()` as well would draw twice for
   * one click.
   *
   * Skipped while this tab is not the one showing. The journal announces once
   * per property of every edit, so with the Design tab up each scrub and nudge
   * was rebuilding this whole list out of sight. The tab host calls `update`
   * when the tab is shown again, and that render reads everything afresh, so
   * nothing is owed.
   */
  const repaint = (): void => {
    for (let step: HTMLElement | null = node; step; step = step.parentElement) {
      if (step.hidden) return
    }
    render()
  }
  onAnnotationsChange(repaint)
  onEditsChange(repaint)
  onSettingsChange(repaint)
  onAccentChange(paintAppearance)
  onAvatarCursorChange(paintAppearance)
  // What became of each send: the poller asks only while a send is in flight,
  // and the landing probe only while a sent edit is unsettled. Both are idle
  // otherwise, for the reason the MCP poll below gives.
  onChangeStates(repaint)
  // An outside agent's options bar: the row says how many wait while it is up.
  window.addEventListener(OPTIONS_EVENT, repaint)
  // The installed agents, read now and whenever the window comes back: an
  // agent installed in another window shows up in Send to on return.
  onAgentRunChange(repaint)
  void refreshAgents(editor.apiBase)
  withDezziListeners(() => {
    window.addEventListener("focus", () => {
      void refreshAgents(editor.apiBase)
      const state = editor.getState()
      if (state.inspectorOpen && !state.chromeHidden && state.inspectorTab === "annotations" && sendTarget() === "mcp") {
        refreshMcpSoon()
      }
    })
  })
  startChangeStates({ apiBase: editor.apiBase, toast: (message, kind) => editor.toast(message, kind) })
  startLanding()
  // A usage answer arriving is the only thing that can add a warning line to a
  // row that is already on screen; nothing else in the tab knows it happened.
  onComponentUsageChange(repaint)

  /*
   * The agent's arrival is the one thing on this tab nothing else can notice.
   *
   * Every other row here moves because the designer did something. An agent
   * attaching happens in another process, so the panel has to go and look.
   *
   * It looks on RENDER, throttled, and not on a timer. A timer was the obvious
   * build and it was wrong twice: it keeps a jsdom test process alive forever —
   * the suite hung for four hundred seconds before this was traced back here —
   * and in the product it polls a loopback route all day on behalf of a panel
   * nobody is looking at. Render already fires on everything that brings a
   * designer near this block, and the throttle keeps a number scrub from
   * turning into a request per frame.
   */
  const MCP_POLL_MS = 5_000
  let mcpCheckedAt = 0
  function refreshMcpSoon(): void {
    const now = Date.now()
    if (now - mcpCheckedAt < MCP_POLL_MS) return
    mcpCheckedAt = now
    void refreshMcp()
  }
  refreshMcpSoon()
  /*
   * The other direction: the pointer is on a PIN, so light its row.
   *
   * Read off the DOM rather than kept in a variable, because the rows are
   * rebuilt on every store write and a held reference would point at a node
   * that left the panel three repaints ago. The class is cleared from every row
   * first, so a mirror event that names a note the list no longer holds — a
   * note deleted while the pointer sat on its pin — leaves nothing lit.
   *
   * Nothing is dispatched back. Answering the canvas with `HOVER_EVENT` would
   * be the two surfaces telling each other the same fact forever.
   */
  window.addEventListener(MARKER_HOVER_EVENT, (event) => {
    const id = (event as CustomEvent<{ id?: string | null }>).detail?.id ?? null
    for (const row of node.querySelectorAll(".de-ann-item")) {
      row.classList.toggle("de-ann-item--hover", id !== null && row.getAttribute(ITEM_ID) === id)
    }
  })

  return { node, update: render }
}

/**
 * Boot-time background hooks for the Actions tab when the tab itself is built
 * lazily on first open: starts change-state polling, landing calibration, and
 * installed-agent discovery without constructing the hidden tab's DOM or avatars.
 */
export function bootAnnotationsTab(editor: EditorContext): void {
  void refreshAgents(editor.apiBase)
  startChangeStates({ apiBase: editor.apiBase, toast: (message, kind) => editor.toast(message, kind) })
  startLanding()
}
