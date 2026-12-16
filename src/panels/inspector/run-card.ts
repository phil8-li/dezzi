/**
 * The run card: one small card in the Changes tab, under the list and above
 * the action row, for the agent Dezzi started (roadmap phase 2, 5.3).
 *
 * It shows the run `cardRun()` picks (a live one first, else the newest), and
 * nothing when there is none. It is a card of the panel's own family, in its
 * density: 12px text, a 24px head line, the row cards' frame. Not a chat.
 *
 *   state        head line                 second line                    controls
 *   queued       {Agent} · Queued    m:ss  Waits for the run before it.   Stop
 *   starting     {Agent} · Starting  m:ss  (kept, empty)                  Stop
 *   working      {Agent} · Working   m:ss  the live activity, one line    Stop
 *   permission   {Agent} · Asking    m:ss  the question, two lines        Allow, Deny, Stop
 *   done         {Agent} · Done            Changed …                      Undo
 *   stopped      {Agent} · Stopped         [the guard's sentence] Changed Undo
 *                                          2 files / no files before it stopped.
 *   failed       {Agent} · Stopped         the run's sentence, danger     Undo
 *   undone       {Agent} · Undone          Put 2 files back.
 *
 * ## A question at the end (decision set D8)
 *
 * A done run whose agent ended on a "Question:" line (`run.question`) has not
 * finished: its change stays open, and the head says **Asking** as for a
 * permission. The question shows in full ink right under the head line (the
 * second line steps aside, and the log leaves out the agent's own
 * "Question:" line, so it is said once), then one one-line field and **Send**: Enter sends, Escape clears, a second Escape
 * leaves the field. Sending starts a follow-up run under the same change,
 * which the card then shows like any run; focus moves to the head line. A
 * refused answer keeps the words and the focus in the field. Off the Changes
 * tab, the sticky "{Agent} is asking" toast with Show says it, as for a
 * permission. No history, no thread: one question and its field, in this card.
 *
 * ## Calm while it updates
 *
 * The card is built once and patched, never rebuilt: the tab repaints on every
 * store write, and a rebuilt card would take the focus off the button the
 * designer is on. The second line keeps its height through the live states
 * (an empty Starting line included), so the card does not grow and shrink as
 * an agent moves between tool calls, and a working run keeps its last
 * activity on screen between them. Controls sit in one slot at the head line's
 * end; Stop gives way to Undo there when the run ends.
 *
 * ## Undo, in two steps
 *
 *   rest    --press Undo-------------> armed ("Undo 2 files?"), `createArm`, six seconds
 *   armed   --press again------------> undoing
 *   undoing --put back---------------> rest; the card says Undone; a toast counts the files
 *   undoing --some changed since-----> conflict ("1 file changed after this run.", Undo the rest, Cancel)
 *   undoing --any other refusal------> rest; the server's sentence in a toast (every file changed since included)
 *   conflict --Undo the rest---------> undoing (partial)
 *   conflict --Cancel----------------> rest
 *
 * ## The log
 *
 * The head line is a disclosure, closed on arrival. Open, it lists the run's
 * steps and the agent's words in a box that scrolls past about 240px, read
 * once a second while the run is live and once when it is over. Closed, it
 * asks nothing. Above the steps, from the run itself (no read): one dim line
 * for where the agent worked ("app · main · +12 −3", none outside git), and
 * for a done run up to five proof lines Dezzi read from the checkpoint
 * ("src/App.jsx:14  p-4 → p-6"), then how many more.
 */

import { COPY_REFUSED, copyText } from "../../core/clipboard"
import { after, el } from "../../core/dom"
import { focusControl } from "../../core/focus"
import { plural } from "../../core/format"
import { icon } from "../../core/icons"
import { retract, type ToastAction, type ToastKind, type ToastMessage } from "../../core/toast"
import { tokens } from "../../core/tokens"
import { TIP_ATTR } from "../../core/tooltip"
import {
  RUN_WORDS,
  answerPermission,
  availableAgents,
  cardRun,
  mcpAgentSeen,
  readRunLog,
  replyToRun,
  stopRun,
  undoRun,
  undoneCount,
  type RunLog,
} from "../../annotations/agent-run"
import {
  changeIdsForSession,
  changedFiles,
  knownRuns,
  onChangeStates,
  runAsking,
  runLive,
  stopReason,
  type RunInfo,
  type RunProof,
  type RunProofLine,
  type RunSentItem,
  type RunWhere,
} from "../../annotations/change-state"
import { createArm } from "../arm"

type Toast = (message: ToastMessage, kind?: ToastKind, action?: ToastAction) => void

interface RunCardOptions {
  apiBase: string
  toast: Toast
  /** Is the Changes tab the one in view? */
  inView(): boolean
  /** Bring the Changes tab forward. */
  showTab(): void
  /** Re-probe agents/servers and retry sending. */
  onRetry?(): void
  /** Re-connect and probe a local agent inline. */
  onReconnect?(agentId: string): Promise<void>
  /** Switch to the next ready agent or MCP, or open the Agent section. */
  onSwitchAgent?(): void
  /** Set Agent may to "all" and retry sending. */
  onAllowAllAndRetry?(): void
  /** Copy notes/brief to clipboard. */
  onCopyBrief?(): void
  /** Open and scroll to the Agent section. */
  onOpenAgentSettings?(): void
  /** Render the grouped sent notes/edits inside the chat session. */
  renderSentRows?(changeIds: Set<string>, fallbackItems: readonly RunSentItem[]): HTMLElement[]
}

interface RunCard {
  node: HTMLElement
  /** Patch the card from the run state; true when there is a card to show. */
  update(): boolean
}

/** What Undo puts back, in the checkpoint's own terms. */
export const UNDO_TITLE = "Puts back every file changed during the run, your own saves meanwhile included, and deletes files created during it. Files .gitignore lists stay as they are."

/** Stop's title: what a stop leaves behind, and whether Undo exists for it. */
export function stopTitle(run: Pick<RunInfo, "agentName" | "undo" | "undoReason">): string {
  const lead = `Stop ${run.agentName}. Files it already changed stay changed`
  if (run.undo === "unavailable") return `${lead}. ${run.undoReason ?? "This run can’t be undone."}`
  return `${lead}; Undo can put them back.`
}

const LOG_POLL_MS = 1000
const TICK_MS = 1000
/** The id of the one toast that says the agent is waiting on the person. */
const ASK_TOAST = "dezzi-run-ask"

/**
 * The newest card's question watcher. One per editor (the inspector builds
 * its tabs once); a card built later, as each test case does, takes over, so
 * one question never raises two toasts.
 */
let watching: (() => void) | null = null
let subscribed = false
function subscribeQuestions(): void {
  if (subscribed) return
  subscribed = true
  onChangeStates(() => watching?.())
}

/** `0:42`, `12:05`: elapsed time on the card, from milliseconds. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** The card's word for the run, Undone included, and Asking for a run that ended on a question. */
function runWord(run: RunInfo): string {
  return run.undo === "done" ? RUN_WORDS.undone : runAsking(run) ? RUN_WORDS.permission : RUN_WORDS[run.state]
}

/** The second line, by state; `danger` when it is the run's failure. */
function secondLine(run: RunInfo, lastActivity: string | null): { text: string; danger: boolean } {
  if (run.undo === "done") {
    const count = undoneCount(run.id) ?? run.files.length
    return { text: `Put ${plural(count, "file")} back.`, danger: false }
  }
  switch (run.state) {
    case "queued":
      return { text: "Waits for the run before it.", danger: false }
    case "starting":
      return { text: "", danger: false }
    case "working":
      return { text: run.activity ?? lastActivity ?? "", danger: false }
    case "permission":
      return { text: run.permissions[0]?.title ?? "", danger: false }
    case "done":
      if (run.message) return { text: run.message, danger: true }
      return { text: run.files.length ? `Changed ${changedFiles(run.files)}` : "Changed no files", danger: false }
    case "stopped": {
      // A stop Dezzi made (silence, a mode switch, the time limit) says
      // why; the person's own Stop needs no reason. The head beside it already
      // says Stopped, so the reason goes without its "Stopped:" lead, and the
      // tail is short enough to survive 260px: "Changed 2 files."
      const why = run.message && run.message !== "Stopped." ? stopReason(run.message) : null
      const changed = run.files.length ? `Changed ${plural(run.files.length, "file")}` : "Changed no files"
      return { text: why ? `${why} ${changed}.` : `${changed} before it stopped.`, danger: false }
    }
    default:
      return { text: run.message ?? "", danger: true }
  }
}

/** "app · main · +12 −3": where the agent worked, and what it changed in lines once known. */
export function whereText(where: RunWhere): string {
  const parts = [where.repo]
  if (where.branch) parts.push(where.branch)
  if (where.added !== null && where.removed !== null) parts.push(`+${where.added} −${where.removed}`)
  return parts.join(" · ")
}

/** One proof's two halves: where (`src/App.jsx:14`) and what (`p-4 → p-6`). */
export function proofParts(proof: RunProofLine): [string, string] {
  if ("change" in proof) return [proof.path, proof.change === "created" ? `new file, ${plural(proof.lines, "line")}` : `deleted, ${plural(proof.lines, "line")}`]
  const where = proof.line === null ? proof.path : `${proof.path}:${proof.line}`
  if (proof.old !== null && proof.new !== null) return [where, `${proof.old} → ${proof.new}`]
  return [where, proof.new !== null ? `+ ${proof.new}` : `− ${proof.old}`]
}

/**
 * A proof's value in its parts: the old value and what it became ("→ p-6"),
 * each shown whole wherever it fits a line, because the pair is the evidence.
 * A line added or removed, or a file created or deleted, is one part.
 */
function proofValue(proof: RunProofLine): { old: string | null; now: string } {
  if (!("change" in proof) && proof.old !== null && proof.new !== null) return { old: proof.old, now: `→ ${proof.new}` }
  return { old: null, now: proofParts(proof)[1] }
}

/**
 * A proof's place in two parts: the folders, which give way first, and the
 * file name with its line (`PriceCard.tsx:31`), which stays whole. Cutting
 * the place as one string lost `:31` before anything else.
 */
export function proofPlace(proof: RunProofLine): [string, string] {
  const at = proof.path.lastIndexOf("/")
  const [folders, file] = at <= 0 || at === proof.path.length - 1 ? ["", proof.path] : [proof.path.slice(0, at + 1), proof.path.slice(at + 1)]
  return [folders, "change" in proof || proof.line === null ? file : `${file}:${proof.line}`]
}

/**
 * A value cut in its middle to `room` characters, the ellipsis included: a
 * class list or a value differs at either end ("rounded-xl" against
 * "rounded-[20px]", "from-sky-500" at the start of a long gradient), so both
 * ends stay. Whole when it fits.
 */
export function middleCut(text: string, room: number): string {
  if (text.length <= room || room < 3) return text
  const keep = room - 1
  const head = Math.ceil(keep / 2)
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`
}

/** "and 7 more lines", "and 2 more files", or both; empty when nothing is left out. */
export function proofMore(proof: RunProof): string {
  const parts: string[] = []
  if (proof.moreLines) parts.push(`${proof.moreLines} more ${proof.moreLines === 1 ? "line" : "lines"}`)
  if (proof.moreFiles) parts.push(`${proof.moreFiles} more ${proof.moreFiles === 1 ? "file" : "files"}`)
  return parts.length ? `and ${parts.join(" and ")}` : ""
}

/**
 * A step's title cut at its last "/", so the file name can stay whole while
 * the path before it gives way: "Edit src/components/PriceCard.t…" lost the
 * part that tells two steps apart. No "/" (or one at either end), no tail.
 */
export function stepTitleParts(title: string): [string, string] {
  const at = title.lastIndexOf("/")
  return at <= 0 || at === title.length - 1 ? [title, ""] : [title.slice(0, at + 1), title.slice(at + 1)]
}

/**
 * The agent's words without the closing "Question:" line the card shows on
 * its own. Only the last non-empty line, as the server reads the question
 * (runtime/agent-service.mjs); a "Question:" earlier on stays, since it was
 * not the one asked.
 */
export function withoutQuestion(text: string): string {
  const lines = text.replace(/\s+$/, "").split("\n")
  // The server's own pattern: a list mark and emphasis around the word allowed.
  if (!/^\s*(?:[-*+]\s+)?(?:\*\*|__)?Question:/i.test(lines[lines.length - 1] ?? "")) return text
  return lines.slice(0, -1).join("\n").replace(/\s+$/, "")
}

export function runCard(options: RunCardOptions): RunCard {
  const { apiBase, toast } = options
  subscribeQuestions()

  /* ---------- the nodes, built once ---------- */

  const chevron = el("span", { class: "de-run-chevron", "aria-hidden": "true" }, [icon("ChevronRight", tokens.icon.marker)])
  const indicator = el("span", { class: "de-run-indicator", "aria-hidden": "true" })
  const name = el("span", { class: "de-run-name" })
  const word = el("span", { class: "de-run-state" })
  const toggle = el(
    "button",
    {
      class: "de-run-toggle",
      type: "button",
      "aria-expanded": "false",
      "aria-controls": "de-run-log",
      onclick: () => setOpen(!open),
    },
    [indicator, name, el("span", { class: "de-run-dot", "aria-hidden": "true" }, ["·"]), word, chevron]
  )
  const clock = el("span", { class: "de-run-time", "aria-hidden": "true" })

  const stop = el("button", { class: "de-button de-run-btn de-run-stop", type: "button", onclick: () => void pressStop() }, ["Stop"])
  const undo = el("button", { class: "de-button de-run-btn de-run-undo", type: "button", onclick: (event: Event) => void pressUndo(event) }, [
    "Undo",
  ])
  const controls = el("span", { class: "de-run-controls" }, [stop, undo])
  const head = el("div", { class: "de-run-head" }, [toggle, clock, controls])

  const meta = el("div", { class: "de-run-meta", hidden: true })
  const line = el("div", { class: "de-run-line" })
  const recovery = el("div", { class: "de-run-recovery", hidden: true })

  const allow = el("button", { class: "de-button de-run-btn", type: "button", onclick: () => void answer("allow_once") }, ["Allow"])
  const deny = el("button", { class: "de-button de-run-btn", type: "button", onclick: () => void answer("reject_once") }, ["Deny"])
  const ask = el("div", { class: "de-run-foot", hidden: true }, [allow, deny])

  const rest = el("button", { class: "de-button de-run-btn", type: "button", onclick: () => void doUndo(true) }, ["Undo the rest"])
  const cancel = el("button", { class: "de-button de-run-btn", type: "button", onclick: () => endConflict() }, ["Cancel"])
  const conflictFoot = el("div", { class: "de-run-foot", hidden: true }, [rest, cancel])

  const sentHead = el("div", { class: "de-run-sent-head", id: "de-run-sent-head", hidden: true })
  const sentList = el("div", { class: "de-run-sent-list", role: "list", "aria-labelledby": "de-run-sent-head", hidden: true })

  const sessionLink = el(
    "a",
    {
      class: "de-run-session-link",
      target: "_blank",
      rel: "noopener noreferrer",
    },
    ["Open chat", icon("ExternalLink", tokens.icon.marker)]
  )
  const sessionRow = el("div", { class: "de-run-session", hidden: true }, [sessionLink])
  const sentBar = el("div", { class: "de-run-bar" }, [sentHead, sessionRow])
  const sentSection = el("div", { class: "de-run-sent", hidden: true }, [sentBar, sentList])

  const question = el("div", { class: "de-run-question" })
  const replyInput = el("input", {
    class: "de-run-reply-input",
    type: "text",
    // The way out is an answer too: a designer happy with the result says so.
    placeholder: "Your answer, or “go on”",
    autocomplete: "off",
    maxlength: 2000,
    onkeydown: (event: Event) => onReplyKey(event as KeyboardEvent),
    oninput: () => paint(),
  })
  const replyField = el("div", { class: "de-field de-run-reply-field" }, [replyInput])
  const send = el("button", { class: "de-button de-run-btn de-run-send", type: "button", onclick: () => void sendReply() }, ["Send"])
  const reply = el("div", { class: "de-run-reply", hidden: true }, [question, el("div", { class: "de-run-reply-row" }, [replyField, send])])

  const steps = el("div", { class: "de-run-steps" })
  const words = el("div", { class: "de-run-words" })
  const logEmpty = el("div", { class: "de-run-log-empty" }, ["No steps yet."])
  const whereLine = el("div", { class: "de-run-where", hidden: true })
  /*
   * One Tab stop for every proof row: focused (by Tab, a click or a tap), the
   * rows unfold whole, so a cut old value or folder is never mouse-only. A
   * screen reader reads each row's one hidden full text, never the painted
   * parts, which may be cut.
   */
  const proofList = el("div", { class: "de-run-proof", role: "list", tabindex: "0", "aria-label": "What changed", hidden: true })
  const log = el("div", { class: "de-run-log", id: "de-run-log", role: "region", "aria-label": "Run details", hidden: true }, [whereLine, proofList, logEmpty, steps, words])

  /*
   * What a screen reader hears when the run needs the designer: the question,
   * or the failure. A run that stopped to ask Allow or Deny changed the card in
   * silence while the tab was in view, and the run waited. A region of its own,
   * rendered empty with the card, because a polite live attribute switched on
   * in the same update as the words it should read is often not announced, and
   * a line that always announced would read every tool call aloud.
   */
  const announcer = el("div", { class: "de-announcer", role: "status", "aria-live": "polite", "aria-atomic": "true" })

  const top = el("div", { class: "de-run-top" }, [
    head,
    meta,
    line,
    recovery,
    reply,
    ask,
    conflictFoot,
  ])

  const node = el("div", { class: "de-run", hidden: true }, [
    top,
    log,
    sentSection,
    announcer,
  ])

  /* ---------- the card's own state ---------- */

  type CardAction =
    | { kind: "idle" }
    | { kind: "stopping"; runId: string }
    | { kind: "answering"; runId: string; requestId: string }
    | { kind: "replying"; runId: string }
    | { kind: "reconnecting"; runId: string }
    | { kind: "undoing"; runId: string; partial: boolean }
    | { kind: "undo-conflict"; runId: string; count: number }

  let shown: { changeId: string; run: RunInfo } | null = null
  let open = false
  let action: CardAction = { kind: "idle" }
  const arm = createArm()
  const activity = new Map<string, string>()

  let logOf: RunLog | null = null
  let logTimer: ReturnType<typeof setTimeout> | null = null
  let logFinalRead: string | null = null
  /** Each read's number, so a slow read never paints over a newer one. */
  let logRead = 0
  /** What the store last said the run did, so a move in it reads the log again at once. */
  let logMoved = ""
  let tick: ReturnType<typeof setTimeout> | null = null

  const cardVisible = (): boolean =>
    options.inView() && !(typeof document !== "undefined" && document.hidden)

  const stopLogTimer = (): void => {
    if (logTimer) {
      clearTimeout(logTimer)
      logTimer = null
    }
  }

  const clearTimers = (): void => {
    stopLogTimer()
    if (tick) {
      clearTimeout(tick)
      tick = null
    }
  }

  /* ---------- actions ---------- */

  async function pressStop(): Promise<void> {
    if (!shown || !runLive(shown.run)) return
    if (action.kind === "stopping" && action.runId === shown.run.id) return
    const runId = shown.run.id
    action = { kind: "stopping", runId }
    paint()
    const result = await stopRun(apiBase, runId)
    if (action.kind !== "stopping" || action.runId !== runId || shown?.run.id !== runId) return
    if (!result.ok) {
      action = { kind: "idle" }
      toast(result.message, "error")
      paint()
    }
  }

  async function answer(kind: "allow_once" | "reject_once"): Promise<void> {
    const run = shown?.run
    const request = run?.permissions[0]
    const option = request?.options.find((candidate) => candidate.kind === kind)
    if (!run || !request || !option || action.kind === "answering") return
    const runId = run.id
    const requestId = request.requestId
    action = { kind: "answering", runId, requestId }
    paint()
    const result = await answerPermission(apiBase, runId, requestId, option.id)
    if (action.kind !== "answering" || action.runId !== runId || action.requestId !== requestId || shown?.run.id !== runId) {
      return
    }
    if (!result.ok) {
      action = { kind: "idle" }
      toast(result.message, "error")
      paint()
    }
  }

  async function sendReply(): Promise<void> {
    const run = shown?.run
    const text = replyInput.value.trim()
    if (!shown || !run || !runAsking(run) || !text || action.kind === "replying") return
    const hadFocus = reply.contains(document.activeElement)
    const runId = run.id
    const changeId = shown.changeId
    action = { kind: "replying", runId }
    paint()
    const result = await replyToRun(apiBase, changeId, run, text)
    if (action.kind === "replying" && action.runId === runId) action = { kind: "idle" }
    if (result.ok) {
      if (shown?.run.id === runId || shown?.changeId === changeId) replyInput.value = ""
    } else if (shown?.run.id === runId) {
      toast(result.message, "error")
    }
    paint()
    if (!hadFocus) return
    if (result.ok) focusControl(toggle)
    else if (shown?.run.id === runId) replyInput.focus()
  }

  function onReplyKey(event: KeyboardEvent): void {
    if (event.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      void sendReply()
    } else if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      if (!replyInput.value) {
        replyInput.blur()
        return
      }
      replyInput.value = ""
      paint()
    }
  }

  async function pressUndo(event: Event): Promise<void> {
    if (!shown || action.kind === "undoing" || shown.run.undo !== "ready") return
    if (arm.target() === undo) {
      if (arm.repeats(undo, event)) return
      arm.disarm()
      await doUndo(false)
      return
    }
    arm.arm(undo, paint)
    paint()
  }

  async function doUndo(partial: boolean): Promise<void> {
    if (!shown || action.kind === "undoing") return
    const { changeId, run } = shown
    const runId = run.id
    action = { kind: "undoing", runId, partial }
    paint()
    const result = await undoRun(apiBase, changeId, runId, partial)
    if (action.kind !== "undoing" || action.runId !== runId) return
    if (result.ok) {
      action = { kind: "idle" }
      const count = result.restored.length
      toast({
        title: `Put ${plural(count, "file")} back`,
        description: result.skipped.length
          ? `${plural(result.skipped.length, "file")} changed after the run, so they stay as they are. The notes stay on the list.`
          : "The notes stay on the list, so you can send them again.",
      })
    } else if (result.reason === "changed-since" && !partial && result.conflicts.length < run.files.length) {
      action = { kind: "undo-conflict", runId, count: result.conflicts.length || 1 }
    } else {
      action = { kind: "idle" }
      toast(result.message, "error")
    }
    if (shown?.run.id !== runId) {
      if (action.kind === "undo-conflict" && action.runId === runId) action = { kind: "idle" }
      return
    }
    paint()
    if (action.kind === "undo-conflict") focusControl(rest)
  }

  function endConflict(): void {
    if (action.kind === "undo-conflict") action = { kind: "idle" }
    paint()
    if (!undo.hidden) focusControl(undo)
  }

  function setOpen(next: boolean): void {
    open = next
    if (!open) stopLogTimer()
    paint()
    if (open) void pollLog()
  }

  async function pollLog(): Promise<void> {
    stopLogTimer()
    const run = shown?.run
    if (!open || !run || !cardVisible()) return
    const live = runLive(run)
    if (!live && logFinalRead === run.id && logOf?.id === run.id) return
    const ask = ++logRead
    const read = await readRunLog(apiBase, run.id)
    if (shown?.run.id !== run.id || ask !== logRead) return
    if (read !== null) {
      logOf = read
      if (!live) logFinalRead = run.id
    }
    paintLog()
    if (open && cardVisible() && runLive(shown?.run)) logTimer = after(LOG_POLL_MS, () => void pollLog())
  }

  /* ---------- painting ---------- */

  function setText(target: HTMLElement, value: string): void {
    if (target.textContent !== value) target.textContent = value
  }

  function stepTitle(title: string): HTMLElement[] {
    const [lead, tail] = stepTitleParts(title)
    return tail
      ? [el("span", { class: "de-run-step-lead" }, [lead]), el("span", { class: "de-run-step-tail" }, [tail])]
      : [el("span", { class: "de-run-step-lead" }, [lead])]
  }

  function paintFacts(run: RunInfo): void {
    const where = run.where ? whereText(run.where) : ""
    setText(whereLine, where)
    whereLine.hidden = !where
    const proof = run.state === "done" && run.undo !== "done" ? run.proof : null
    const key = proof ? JSON.stringify(proof) : ""
    if (proofList.dataset.deKey !== key) {
      proofList.dataset.deKey = key
      const more = proof ? proofMore(proof) : ""
      proofList.replaceChildren(
        ...(proof?.lines ?? []).map((entry) => {
          const [at, change] = proofParts(entry)
          const [folders, file] = proofPlace(entry)
          const value = proofValue(entry)
          // The space between the two halves is a text node, so the row reads
          // "p-4 → p-6" to a screen reader; the flex gap draws it. Each value
          // keeps its whole text in `data-de-full`, for the fit below.
          const parts = value.old === null
            ? [el("span", { class: "de-run-proof-one", "data-de-full": value.now }, [value.now])]
            : [
                el("span", { class: "de-run-proof-old", "data-de-full": value.old }, [value.old]),
                " ",
                el("span", { class: "de-run-proof-new", "data-de-full": value.now }, [value.now]),
              ]
          // What a screen reader reads is one hidden run of the whole row:
          // `aria-label` on a list item is skipped in browse mode, which then
          // read the painted parts, cut values included. The painted parts are
          // hidden from it; the hover tip is the shared tooltip, not a title
          // that would be read a second time as a description.
          const whole = `${at}  ${change}`
          return el("div", { class: "de-run-proof-row", role: "listitem", [TIP_ATTR]: whole }, [
            el("span", { class: "de-announcer" }, [whole]),
            el("span", { class: "de-run-proof-at", "aria-hidden": "true" }, [
              ...(folders ? [el("span", { class: "de-run-proof-dir" }, [folders])] : []),
              el("span", { class: "de-run-proof-file" }, [file]),
            ]),
            el("span", { class: "de-run-proof-change", "aria-hidden": "true" }, parts),
          ])
        }),
        ...(more ? [el("div", { class: "de-run-proof-more", role: "listitem" }, [more])] : [])
      )
    }
    proofList.hidden = !proof || (proof.lines.length === 0 && !proofMore(proof))
    fitProof()
  }

  /*
   * Two cuts CSS cannot make, asked again whenever the list's width changes
   * or its focus does, with every row whole first:
   *
   * - A value longer than a whole line (the row less its 2ch indent) is cut
   *   in its middle to that line, never at its end, and never shorter: a
   *   value that fits a line shows whole, on the next line if it must.
   * - Folders that would show as a stub ("s…") carry nothing, so a row whose
   *   folders get under 5ch drops them, and its file name starts the row.
   *   Hidden in place, the folders would keep their share as a blank.
   *
   * Focused, the list makes neither cut: every row unfolds whole.
   */
  let proofWidth = -1
  /*
   * A value is at most a line wide (CSS), so it overflows its own box only
   * when it is longer than a whole line. Then the longest middle cut that
   * fits, found by halving: measured, not counted, so it holds in any face.
   */
  function fitValue(value: HTMLElement, ch: number, clientWidth: number): void {
    const full = value.dataset.deFull ?? ""
    if (full.length <= 3) return
    // Start from the monospace character-width estimate so exact fitting takes
    // 1–2 layout checks instead of a 10-step binary search across the full string.
    let low = 3
    let high = full.length - 1
    const guess = Math.max(low, Math.min(high, Math.floor(clientWidth / ch)))
    setText(value, middleCut(full, guess))
    if (value.scrollWidth <= value.clientWidth + 1) {
      low = guess
      // Monospace estimate is typically within 1–2 chars; probe a small window
      // upward before falling back to full binary search.
      const probe = Math.min(high, guess + 2)
      if (probe > low) {
        setText(value, middleCut(full, probe))
        if (value.scrollWidth <= value.clientWidth + 1) low = probe
        else high = probe - 1
      }
    } else {
      high = guess - 1
      const probe = Math.max(low, guess - 2)
      if (probe < guess && probe >= low) {
        setText(value, middleCut(full, probe))
        if (value.scrollWidth <= value.clientWidth + 1) low = probe
        else high = probe - 1
      }
    }
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      setText(value, middleCut(full, mid))
      if (value.scrollWidth <= value.clientWidth + 1) low = mid
      else high = mid - 1
    }
    setText(value, middleCut(full, low))
  }
  function fitProof(): void {
    const width = proofList.hidden ? 0 : proofList.getBoundingClientRect().width
    proofWidth = width
    const rows = [...proofList.querySelectorAll<HTMLElement>(".de-run-proof-row")]
    for (const row of rows) {
      delete row.dataset.deFolders
      for (const value of row.querySelectorAll<HTMLElement>("[data-de-full]")) setText(value, value.dataset.deFull ?? "")
    }
    if (!width || proofList.ownerDocument.activeElement === proofList) return
    // Batch all initial layout measurements before applying any mutations.
    const hideFolders: HTMLElement[] = []
    const overflowing: Array<{ value: HTMLElement; ch: number; clientWidth: number }> = []
    for (const row of rows) {
      const dir = row.querySelector<HTMLElement>(".de-run-proof-dir")
      const file = row.querySelector<HTMLElement>(".de-run-proof-file")
      if (!file || !file.textContent) continue
      // The mono's own character width, read off the file name beside it.
      const ch = file.getBoundingClientRect().width / file.textContent.length
      if (!ch) continue
      for (const value of row.querySelectorAll<HTMLElement>("[data-de-full]")) {
        const clientWidth = value.clientWidth
        if (value.scrollWidth > clientWidth + 1) {
          overflowing.push({ value, ch, clientWidth })
        }
      }
      if (dir && dir.scrollWidth > dir.clientWidth && dir.getBoundingClientRect().width < 5 * ch) {
        hideFolders.push(row)
      }
    }
    for (const row of hideFolders) row.dataset.deFolders = "none"
    for (const entry of overflowing) fitValue(entry.value, entry.ch, entry.clientWidth)
  }
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      if (proofList.getBoundingClientRect().width !== proofWidth) fitProof()
    }).observe(proofList)
  }
  proofList.addEventListener("focus", () => fitProof())
  proofList.addEventListener("blur", () => fitProof())

  /*
   * The log has two sources, and they do not move together. Its steps and
   * words come from its own read of the run, once a second; the card's other
   * lines and the rows come from the change states the store already holds.
   * Between two reads the store can be ahead: the activity line says
   * "Editing src/App.jsx", a file has changed, the row says Done, and the
   * read still has no step. So the log takes the store's activity as its
   * step in progress until a read brings the steps, and says "No steps yet."
   * only when neither source knows of anything the run did.
   */
  function paintLog(): void {
    log.hidden = !open
    if (!open) return
    if (shown) paintFacts(shown.run)
    const read = logOf && shown && logOf.id === shown.run.id ? logOf : null
    const run = shown?.run
    const live = runLive(run)
    const now = run && live ? (run.activity ?? activity.get(run.id) ?? null) : null
    const list: Array<{ title: string; status: string | null }> = read?.steps.length ? read.steps : now ? [{ title: now, status: "in_progress" }] : []
    steps.replaceChildren(
      ...list.map((step) => {
        const done = step.status === "completed"
        const failedStep = step.status === "failed"
        return el("div", { class: "de-run-step", "data-de-status": step.status ?? "" }, [
          el("span", { class: "de-run-step-title", title: step.title }, stepTitle(step.title)),
          done || failedStep
            ? el("span", { class: "de-run-step-mark", role: "img", "aria-label": done ? "Done" : "Failed" }, [
                icon(done ? "Check" : "X", tokens.icon.marker),
              ])
            : null,
        ])
      })
    )
    // The card already shows the question in full above the log; the agent's
    // words keep everything before it, so it is said once, in order.
    const said = read?.text ? (runAsking(run) ? withoutQuestion(read.text) : read.text) : ""
    setText(words, said)
    words.hidden = !said
    // A done run's proof rows are content: "No steps yet." under them, while
    // the log is still being read, would say the run did nothing. A changed
    // file the read has not caught up with is content too, so it takes the
    // line ("Changed App.jsx"), never an empty well. A starting run's files
    // are its change's earlier runs' (a follow-up inherits them): it has
    // taken no step yet, so it says so.
    const empty = !list.length && !said && proofList.hidden
    const fileLine = run && run.state !== "starting" && run.files.length ? `Changed ${changedFiles(run.files)}` : ""
    setText(logEmpty, fileLine || "No steps yet.")
    logEmpty.hidden = !empty
  }

  function scheduleTick(): void {
    if (tick || !cardVisible()) return
    tick = after(TICK_MS, () => {
      tick = null
      if (!shown || !runLive(shown.run) || node.hidden || !node.isConnected || !cardVisible()) return
      paintClock()
      scheduleTick()
    })
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        clearTimers()
        return
      }
      if (shown && cardVisible()) {
        if (runLive(shown.run)) {
          paintClock()
          scheduleTick()
        }
        if (open) void pollLog()
      }
    })
  }

  function paintClock(): void {
    const run = shown?.run
    const live = runLive(run)
    clock.hidden = !live || !run?.startedAt
    if (live && run?.startedAt) setText(clock, elapsed(Date.now() - run.startedAt))
  }

  async function pressReconnect(runId: string, agentId: string): Promise<void> {
    if (!options.onReconnect || !agentId) return
    if (action.kind === "reconnecting" && action.runId === runId) return
    action = { kind: "reconnecting", runId }
    paint()
    try {
      await options.onReconnect(agentId)
    } finally {
      if (action.kind === "reconnecting" && action.runId === runId) {
        action = { kind: "idle" }
        paint()
      }
    }
  }

  interface RecoverySpec {
    id: string
    label: string
    ariaLabel: string
    primary: boolean
    disabled?: boolean
    title?: string
    onClick: () => void
  }

  function recoverySpecs(run: RunInfo): RecoverySpec[] {
    if (run.undo === "done") return []
    const reconnecting = action.kind === "reconnecting" && action.runId === run.id
    const retrySpec: RecoverySpec = {
      id: "retry",
      label: "Retry",
      ariaLabel: `Retry sending to ${run.agentName}`,
      primary: true,
      onClick: () => options.onRetry?.(),
    }
    const copyBriefSpec: RecoverySpec = {
      id: "copy-brief",
      label: "Copy brief",
      ariaLabel: "Copy notes and edits to clipboard",
      primary: false,
      onClick: () => options.onCopyBrief?.(),
    }
    const switchSpec = (primary: boolean): RecoverySpec => ({
      id: "switch-agent",
      label: "Switch agent",
      ariaLabel: "Switch to another agent",
      primary,
      onClick: () => options.onSwitchAgent?.(),
    })

    const copyCmd = (cmd: string, title: string): void => {
      void copyText(cmd).then((copied) => {
        if (copied) toast({ title, description: `Run “${cmd}” in your terminal, then press Retry.` })
        else toast(COPY_REFUSED, "error")
      })
    }

    const copyInstallSpec = (cmd: string): RecoverySpec => ({
      id: "copy-install",
      label: "Copy install",
      ariaLabel: `Copy install command: ${cmd}`,
      title: `Copy “${cmd}”`,
      primary: false,
      onClick: () => copyCmd(cmd, "Copied install command"),
    })

    if (run.state === "needs-sign-in" || run.errorCode === "needs-sign-in") {
      const cmd = run.recoveryCommand
      if (!cmd) return [retrySpec, copyBriefSpec]
      return [
        retrySpec,
        {
          id: "copy-command",
          label: "Copy command",
          ariaLabel: `Copy sign-in command: ${cmd}`,
          title: `Copy “${cmd}”`,
          primary: false,
          onClick: () => copyCmd(cmd, "Copied command"),
        },
      ]
    }

    if (run.state === "done") {
      return run.message && !runAsking(run) ? [retrySpec] : []
    }

    if (run.state === "failed") {
      switch (run.errorCode) {
        case "missing-binary":
          return run.recoveryCommand ? [switchSpec(true), copyInstallSpec(run.recoveryCommand), copyBriefSpec] : [switchSpec(true), copyBriefSpec]
        case "adapter":
          return run.recoveryCommand ? [retrySpec, copyInstallSpec(run.recoveryCommand), switchSpec(false)] : [retrySpec, switchSpec(false)]
        case "policy-refused":
          return [
            {
              id: "allow-all",
              label: "Allow all & retry",
              ariaLabel: "Set Agent may to Do anything and retry",
              primary: true,
              onClick: () => options.onAllowAllAndRetry?.(),
            },
            {
              id: "agent-settings",
              label: "Agent settings",
              ariaLabel: "Open Agent settings",
              primary: false,
              onClick: () => options.onOpenAgentSettings?.(),
            },
          ]
        case "blocked":
        case "exited":
        case "not-ready":
        case "server-auth": {
          const hasOtherReady =
            availableAgents().some((entry) => entry.id !== run.agentId && entry.state === "connected") ||
            mcpAgentSeen()
          const secondary: RecoverySpec =
            hasOtherReady || !run.agentId
              ? switchSpec(false)
              : {
                  id: "reconnect",
                  label: reconnecting ? "Reconnecting…" : "Reconnect",
                  ariaLabel: reconnecting ? `Reconnecting ${run.agentName}` : `Reconnect ${run.agentName}`,
                  primary: false,
                  disabled: reconnecting,
                  onClick: () => void pressReconnect(run.id, run.agentId),
                }
          return [retrySpec, secondary]
        }
        default:
          return [retrySpec, copyBriefSpec]
      }
    }

    if (run.state === "stopped") {
      return [retrySpec]
    }

    return []
  }

  const recoveryButtons = new Map<string, { button: HTMLButtonElement; handler: () => void }>()
  let recoveryOrder = ""
  let recoveryStateKey = ""

  const restoreToggle = (): void => {
    if (!node.hidden) focusControl(toggle)
  }

  function paintRecovery(specs: RecoverySpec[]): void {
    const activeEl = node.ownerDocument.activeElement
    const recoveryFocused = !recovery.hidden && recovery.contains(activeEl)
    if (!specs.length) {
      recovery.hidden = true
      if (recoveryFocused) restoreToggle()
      if (recoveryOrder || recoveryStateKey) {
        recoveryOrder = ""
        recoveryStateKey = ""
        recoveryButtons.clear()
        recovery.replaceChildren()
      }
      return
    }
    const order = specs.map((spec) => spec.id).join("|")
    const stateKey = specs
      .map((spec) => `${spec.id}:${spec.label}:${spec.ariaLabel}:${spec.primary ? 1 : 0}:${spec.disabled ? 1 : 0}:${spec.title ?? ""}`)
      .join("|")
    if (order !== recoveryOrder) {
      const focusedFix = recoveryFocused && activeEl instanceof Element ? activeEl.getAttribute("data-de-fix") : null
      recoveryOrder = order
      recoveryStateKey = ""
      recoveryButtons.clear()
      const nodes = specs.map((spec) => {
        const entry = {
          handler: spec.onClick,
          button: el("button", {
            type: "button",
            "data-de-fix": spec.id,
            onclick: () => entry.handler(),
          }) as HTMLButtonElement,
        }
        recoveryButtons.set(spec.id, entry)
        return entry.button
      })
      recovery.replaceChildren(...nodes)
      recovery.hidden = false
      if (recoveryFocused && !node.hidden) {
        const restored = focusedFix ? recoveryButtons.get(focusedFix)?.button : null
        focusControl(restored ?? toggle)
      }
    } else {
      recovery.hidden = false
    }
    if (stateKey === recoveryStateKey) {
      for (const spec of specs) {
        const entry = recoveryButtons.get(spec.id)
        if (entry) entry.handler = spec.onClick
      }
      return
    }
    recoveryStateKey = stateKey
    for (const spec of specs) {
      const entry = recoveryButtons.get(spec.id)
      if (!entry) continue
      entry.handler = spec.onClick
      entry.button.className = spec.primary ? "de-run-fix de-run-fix--primary" : "de-run-fix"
      setText(entry.button, spec.label)
      entry.button.disabled = Boolean(spec.disabled)
      entry.button.setAttribute("aria-label", spec.ariaLabel)
      entry.button.title = spec.title ?? ""
    }
  }

  function sessionFallbackItems(changeIds: Set<string>, currentRun: RunInfo): RunSentItem[] {
    const seen = new Set<string>()
    const out: RunSentItem[] = []
    const push = (item: RunSentItem) => {
      if (seen.has(item.id)) return
      seen.add(item.id)
      out.push(item)
    }
    for (const entry of knownRuns().filter((e) => changeIds.has(e.changeId)).reverse()) {
      for (const item of entry.run.sentItems) push(item)
    }
    for (const item of currentRun.sentItems) push(item)
    return out
  }

  let sentKey = ""

  function syncSentVisibility(): void {
    const hasSent = !sentList.hidden
    sentHead.hidden = !hasSent
    sentSection.hidden = !hasSent && sessionRow.hidden
    sentSection.classList.toggle("de-run-sent--link-only", !hasSent && !sessionRow.hidden)
  }

  function paintSent(): void {
    const activeEl = node.ownerDocument.activeElement
    const sentFocused = !sentList.hidden && sentList.contains(activeEl)
    const ids = shown ? changeIdsForSession(shown.run, shown.changeId) : null
    const fallback = shown && ids ? sessionFallbackItems(ids, shown.run) : []
    const liveRows = shown && ids && options.renderSentRows ? options.renderSentRows(ids, fallback) : []
    if (liveRows.length) {
      for (const row of liveRows) row.setAttribute("role", "listitem")
      const nextKey = "L:" + liveRows.map((row) => row.outerHTML).join("\n")
      setText(sentHead, `${liveRows.length} sent`)
      if (nextKey !== sentKey) {
        const focusedEl = sentFocused && activeEl instanceof Element ? activeEl : null
        const focusedItem = focusedEl?.closest<HTMLElement>("[data-item]")?.getAttribute("data-item") ?? null
        const focusedLabel = focusedEl?.getAttribute("aria-label") ?? null
        sentKey = nextKey
        sentList.replaceChildren(...liveRows)
        if (sentFocused) {
          const row = focusedItem
            ? [...sentList.querySelectorAll<HTMLElement>("[data-item]")].find(
                (candidate) => candidate.getAttribute("data-item") === focusedItem
              )
            : null
          const target = focusedLabel
            ? [...(row?.querySelectorAll<HTMLElement>("button") ?? [])].find((btn) => btn.getAttribute("aria-label") === focusedLabel)
            : focusedEl?.classList.contains("de-ann-item")
              ? row
              : null
          if (target) focusControl(target)
          else restoreToggle()
        }
      }
      sentList.hidden = false
      syncSentVisibility()
      return
    }
    if (!fallback.length) {
      sentList.hidden = true
      syncSentVisibility()
      if (sentList.childElementCount) sentList.replaceChildren()
      sentKey = ""
      if (sentFocused) restoreToggle()
      return
    }
    const nextKey = "F:" + fallback.map((item) => `${item.id}:${item.kind}:${item.text}`).join("\n")
    setText(sentHead, `${fallback.length} sent`)
    if (nextKey !== sentKey) {
      sentKey = nextKey
      sentList.replaceChildren(
        ...fallback.map((item, idx) =>
          el("div", { class: "de-run-sent-row", role: "listitem", title: item.text }, [
            el("span", { class: "de-ann-index", "aria-hidden": "true" }, [String(idx + 1)]),
            el("span", { class: "de-run-sent-row-text" }, [item.text]),
          ])
        )
      )
      if (sentFocused) restoreToggle()
    }
    sentList.hidden = false
    syncSentVisibility()
  }

  function paint(): void {
    if (!shown) {
      node.hidden = true
      sessionRow.hidden = true
      syncSentVisibility()
      setText(announcer, "")
      paintRecovery([])
      return
    }
    const { run } = shown
    const live = runLive(run)
    // Hiding the field under the focus would drop it to the page, where the
    // next Backspace or tool letter acts on the canvas.
    const replyFocused = !reply.hidden && reply.contains(node.ownerDocument.activeElement)
    node.hidden = false
    const asking = runAsking(run) ? run.question : null
    node.dataset.deRunState = run.undo === "done" ? "undone" : asking ? "asking" : run.state
    setText(name, run.agentName)
    name.title = run.agentName
    setText(word, runWord(run))
    toggle.setAttribute("aria-expanded", String(open))
    toggle.setAttribute("aria-label", `${run.agentName}: ${runWord(run)}. ${open ? "Hide" : "Show"} the log`)
    node.classList.toggle("de-run--open", open)

    const metaText = run.groupName ? (run.projectName ? `${run.projectName} · ${run.groupName}` : run.groupName) : ""
    setText(meta, metaText)
    meta.title = metaText
    meta.hidden = !metaText

    paintClock()
    if (live) scheduleTick()

    const isFor = (kind: Exclude<CardAction["kind"], "idle">) => action.kind === kind && action.runId === run.id
    stop.hidden = !live
    const isStopping = isFor("stopping")
    stop.disabled = isStopping
    setText(stop, isStopping ? "Stopping…" : "Stop")
    stop.toggleAttribute("data-de-busy", isStopping)
    stop.setAttribute("aria-label", isStopping ? `Stopping ${run.agentName}` : `Stop ${run.agentName}`)
    stop.title = stopTitle(run)

    const conflict = action.kind === "undo-conflict" && action.runId === run.id ? action : null
    const undoing = isFor("undoing")
    const replying = isFor("replying")
    const undoShown = !live && run.undo !== "none" && run.undo !== "done" && !conflict
    undo.hidden = !undoShown
    const armed = arm.target() === undo
    const count = run.files.length
    undo.disabled = run.undo !== "ready" || undoing
    undo.toggleAttribute("data-de-busy", undoing)
    setText(undo, undoing ? "Undoing…" : armed ? `Undo ${plural(count, "file")}?` : "Undo")
    undo.classList.toggle("de-run-undo--armed", armed)
    // Unarmed, the button's name is its word and its title the description,
    // so a screen reader hears what the checkpoint restores, not a guess.
    if (armed) undo.setAttribute("aria-label", `Press again to put back ${plural(count, "file")}`)
    else undo.removeAttribute("aria-label")
    undo.title =
      run.undo === "saving"
        ? "Saving the files so they can be put back…"
        : run.undo === "unavailable"
          ? (run.undoReason ?? "These files can’t be put back.")
          : run.undo === "ready"
            ? UNDO_TITLE
            : ""

    const second = conflict
      ? { text: `${plural(conflict.count, "file")} changed after this run.`, danger: false }
      : asking
        ? { text: "", danger: false }
        : secondLine(run, activity.get(run.id) ?? null)
    const lineText = second.danger ? second.text.replace(/(?<!\.)\.{2}$/, ".") : second.text
    setText(line, lineText)
    line.title = lineText
    line.classList.toggle("de-run-line--danger", second.danger)
    line.classList.toggle(
      "de-run-line--two",
      !second.danger &&
        (run.state === "permission" || (run.state === "stopped" && run.undo !== "done" && Boolean(run.message && run.message !== "Stopped.")))
    )
    // Live states keep the line's height, empty or not; a finished card with
    // nothing to say drops it.
    line.hidden = !lineText && !live
    paintRecovery(conflict ? [] : recoverySpecs(run))
    // The toast's words, so the card and the toast name the state alike.
    const urgent = run.state === "permission" || asking ? "is asking" : second.danger ? "stopped" : null
    const said = asking ?? lineText
    setText(announcer, urgent && said ? `${run.agentName} ${urgent}: ${said}` : "")

    // The question and its one answer field, for a done run that asked.
    reply.hidden = !asking
    if (replyFocused && reply.hidden) restoreToggle()
    setText(question, asking ?? "")
    replyInput.readOnly = replying
    replyInput.setAttribute("aria-disabled", String(replying))
    replyInput.setAttribute("aria-label", `Answer ${run.agentName}: ${asking ?? ""}`)
    // Busy, Send stays focusable too (aria-disabled); `replying` ignores repeats.
    send.disabled = !replying && !replyInput.value.trim()
    send.setAttribute("aria-disabled", String(replying))
    send.toggleAttribute("data-de-busy", replying)
    setText(send, replying ? "Sending…" : "Send")
    send.setAttribute("aria-label", replying ? `Sending the answer to ${run.agentName}` : `Send the answer to ${run.agentName}`)

    const request = run.state === "permission" ? run.permissions[0] : undefined
    ask.hidden = !request
    if (request) {
      const allowOption = request.options.find((option) => option.kind === "allow_once")
      const denyOption = request.options.find((option) => option.kind === "reject_once")
      allow.hidden = !allowOption
      deny.hidden = !denyOption
      const busy = action.kind === "answering" && action.runId === run.id && action.requestId === request.requestId
      allow.disabled = busy
      deny.disabled = busy
      allow.setAttribute("aria-label", `Allow: ${request.title}`)
      deny.setAttribute("aria-label", `Deny: ${request.title}`)
    }
    conflictFoot.hidden = !conflict
    rest.disabled = undoing

    const sessionFocused = !sessionRow.hidden && sessionRow.contains(node.ownerDocument.activeElement)
    const href = run.sessionUrl
    sessionRow.hidden = !href
    if (href) {
      if (sessionLink.getAttribute("href") !== href) sessionLink.setAttribute("href", href)
      sessionLink.setAttribute("aria-label", `Open chat in ${run.agentName}`)
      sessionLink.title = `Open this chat session in ${run.agentName}`
    } else {
      sessionLink.removeAttribute("href")
      if (sessionFocused) restoreToggle()
    }
    syncSentVisibility()
    paintLog()
  }

  /* ---------- the question, wherever the designer is ---------- */

  /*
   * Watched outside `update`: the tab repaints only while it is in view, and
   * this is exactly the moment it is not. One toast per question; it goes
   * when the question is answered.
   */
  let askedAbout: string | null = null
  function watchQuestions(): void {
    const runs = knownRuns()
    const permission = runs.find((entry) => entry.run.state === "permission" && entry.run.permissions.length)
    const request = permission?.run.permissions[0]
    // A run that ended on a question waits on the designer the same way.
    const closing = permission ? undefined : runs.find((entry) => runAsking(entry.run))
    const waiting = permission ?? closing
    const description = request?.title ?? closing?.run.question ?? null
    const key = waiting && description ? `${waiting.run.id}:${request?.requestId ?? "question"}` : null
    // Remember each run's last activity, so the card can keep it between tool calls.
    for (const entry of knownRuns()) if (entry.run.activity) activity.set(entry.run.id, entry.run.activity)
    if (key === askedAbout) return
    if (askedAbout) retract(ASK_TOAST)
    askedAbout = key
    if (action.kind === "answering") action = { kind: "idle" }
    if (!key || !waiting || !description || options.inView()) return
    toast(
      { title: `${waiting.run.agentName} is asking`, description, id: ASK_TOAST, sticky: true },
      "info",
      { label: "Show", onClick: () => options.showTab() }
    )
  }
  watching = watchQuestions

  /* ---------- the one entry point ---------- */

  function update(): boolean {
    const next = cardRun()
    if (next?.run.id !== shown?.run.id) {
      // Another run: the presses and the log belonged to the last one.
      arm.disarm()
      action = { kind: "idle" }
      logOf = null
      logFinalRead = null
      replyInput.value = ""
    }
    const wasLive = runLive(shown?.run)
    shown = next
    if (shown && action.kind === "stopping" && action.runId === shown.run.id && !runLive(shown.run)) {
      action = { kind: "idle" }
    }
    paint()
    paintSent()
    // The run just ended with the log open: read it once more, for the last words.
    if (open && shown && (wasLive || !logOf) && !runLive(shown.run)) void pollLog()
    const moved = shown ? `${shown.run.id}\n${shown.run.activity ?? ""}\n${shown.run.files.length}` : ""
    if (moved !== logMoved) {
      logMoved = moved
      if (open && shown && runLive(shown.run)) void pollLog()
    }
    return Boolean(shown)
  }

  return { node, update }
}
