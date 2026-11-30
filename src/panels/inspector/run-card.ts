/**
 * The run card: one small card in the Changes tab, under the list and above
 * the action row, for the agent DesignLayer started (roadmap phase 2, 5.3).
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
 * for a done run up to five proof lines DesignLayer read from the checkpoint
 * ("src/App.jsx:14  p-4 → p-6"), then how many more.
 */

import { el } from "../../core/dom"
import { plural } from "../../core/format"
import { icon } from "../../core/icons"
import { retract, type ToastAction, type ToastKind, type ToastMessage } from "../../core/toast"
import { tokens } from "../../core/tokens"
import {
  RUN_WORDS,
  answerPermission,
  cardRun,
  readRunLog,
  stopRun,
  undoRun,
  undoneCount,
  type RunLog,
} from "../../annotations/agent-run"
import { changedFiles, knownRuns, onChangeStates, runLive, stopReason, type RunInfo, type RunProof, type RunProofLine, type RunWhere } from "../../annotations/change-state"
import { createArm } from "../arm"

type Toast = (message: ToastMessage, kind?: ToastKind, action?: ToastAction) => void

interface RunCardOptions {
  apiBase: string
  toast: Toast
  /** Is the Changes tab the one in view? */
  inView(): boolean
  /** Bring the Changes tab forward. */
  showTab(): void
}

export interface RunCard {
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
const ASK_TOAST = "designlayer-run-ask"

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

/** The card's word for the run, Undone included. */
function runWord(run: RunInfo): string {
  return run.undo === "done" ? RUN_WORDS.undone : RUN_WORDS[run.state]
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
      return { text: run.files.length ? `Changed ${changedFiles(run.files)}` : "Changed no files", danger: false }
    case "stopped": {
      // A stop DesignLayer made (silence, a mode switch, the time limit) says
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
 * A proof's value in the two parts the row cuts differently: the old value,
 * which gives way first, and what it became ("→ p-6"), which never does,
 * because the new value is the evidence. A line added or removed, or a file
 * created or deleted, is one part.
 */
export function proofValue(proof: RunProofLine): { old: string | null; now: string } {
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

/** Repeated runs of a timer that never hold a test process open. */
function later(run: () => void, delay: number): ReturnType<typeof setTimeout> {
  const handle = setTimeout(run, delay)
  ;(handle as { unref?: () => void }).unref?.()
  return handle
}

export function runCard(options: RunCardOptions): RunCard {
  const { apiBase, toast } = options
  subscribeQuestions()

  /* ---------- the nodes, built once ---------- */

  const chevron = el("span", { class: "de-run-chevron", "aria-hidden": "true" }, [icon("ChevronRight", tokens.icon.marker)])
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
    [chevron, name, el("span", { class: "de-run-dot", "aria-hidden": "true" }, ["·"]), word]
  )
  const clock = el("span", { class: "de-run-time", "aria-hidden": "true" })

  const stop = el("button", { class: "de-button de-run-btn de-run-stop", type: "button", onclick: () => void pressStop() }, ["Stop"])
  const undo = el("button", { class: "de-button de-run-btn de-run-undo", type: "button", onclick: (event: Event) => void pressUndo(event) }, [
    "Undo",
  ])
  const controls = el("span", { class: "de-run-controls" }, [stop, undo])
  const head = el("div", { class: "de-run-head" }, [toggle, clock, controls])

  const line = el("div", { class: "de-run-line" })

  const allow = el("button", { class: "de-button de-run-btn", type: "button", onclick: () => void answer("allow_once") }, ["Allow"])
  const deny = el("button", { class: "de-button de-run-btn", type: "button", onclick: () => void answer("reject_once") }, ["Deny"])
  const ask = el("div", { class: "de-run-foot", hidden: true }, [allow, deny])

  const rest = el("button", { class: "de-button de-run-btn", type: "button", onclick: () => void doUndo(true) }, ["Undo the rest"])
  const cancel = el("button", { class: "de-button de-run-btn", type: "button", onclick: () => endConflict() }, ["Cancel"])
  const conflictFoot = el("div", { class: "de-run-foot", hidden: true }, [rest, cancel])

  const steps = el("div", { class: "de-run-steps" })
  const words = el("div", { class: "de-run-words" })
  const logEmpty = el("div", { class: "de-run-log-empty" }, ["No steps yet."])
  const whereLine = el("div", { class: "de-run-where", hidden: true })
  /*
   * One Tab stop for every proof row: focused (by Tab, a click or a tap), the
   * rows unfold whole, so a cut old value or folder is never mouse-only. A
   * screen reader reads the full text either way; only the paint is cut.
   */
  const proofList = el("div", { class: "de-run-proof", role: "list", tabindex: "0", "aria-label": "What changed", hidden: true })
  const log = el("div", { class: "de-run-log", id: "de-run-log", role: "region", hidden: true }, [whereLine, proofList, logEmpty, steps, words])

  /*
   * What a screen reader hears when the run needs the designer: the question,
   * or the failure. A run that stopped to ask Allow or Deny changed the card in
   * silence while the tab was in view, and the run waited. A region of its own,
   * rendered empty with the card, because a polite live attribute switched on
   * in the same update as the words it should read is often not announced, and
   * a line that always announced would read every tool call aloud.
   */
  const announcer = el("div", { class: "de-announcer", role: "status", "aria-live": "polite", "aria-atomic": "true" })

  const node = el("div", { class: "de-run", hidden: true }, [head, line, ask, conflictFoot, log, announcer])

  /* ---------- the card's own state ---------- */

  let shown: { changeId: string; run: RunInfo } | null = null
  let open = false
  let stopping: string | null = null
  let answering: string | null = null
  let undoing = false
  let conflict: { runId: string; count: number } | null = null
  const arm = createArm()
  const activity = new Map<string, string>()

  let logOf: RunLog | null = null
  let logTimer: ReturnType<typeof setTimeout> | null = null
  let logFinalRead: string | null = null
  let tick: ReturnType<typeof setTimeout> | null = null

  /* ---------- actions ---------- */

  async function pressStop(): Promise<void> {
    if (!shown || stopping === shown.run.id || !runLive(shown.run)) return
    const runId = shown.run.id
    stopping = runId
    paint()
    const result = await stopRun(apiBase, runId)
    if (!result.ok) {
      stopping = null
      toast(result.message, "error")
      paint()
    }
  }

  async function answer(kind: "allow_once" | "reject_once"): Promise<void> {
    const run = shown?.run
    const request = run?.permissions[0]
    const option = request?.options.find((candidate) => candidate.kind === kind)
    if (!run || !request || !option || answering) return
    answering = request.requestId
    paint()
    const result = await answerPermission(apiBase, run.id, request.requestId, option.id)
    if (!result.ok) {
      answering = null
      toast(result.message, "error")
      paint()
    }
  }

  async function pressUndo(event: Event): Promise<void> {
    if (!shown || undoing || shown.run.undo !== "ready") return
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
    if (!shown || undoing) return
    const { changeId, run } = shown
    undoing = true
    conflict = null
    paint()
    const result = await undoRun(apiBase, changeId, run.id, partial)
    undoing = false
    if (result.ok) {
      const count = result.restored.length
      toast({
        title: `Put ${plural(count, "file")} back`,
        description: result.skipped.length
          ? `${plural(result.skipped.length, "file")} changed after the run, so they stay as they are. The notes stay on the list.`
          : "The notes stay on the list, so you can send them again.",
      })
    } else if (result.reason === "changed-since" && !partial && result.conflicts.length < run.files.length) {
      // Some files are still as the run left them: those can go back.
      conflict = { runId: run.id, count: result.conflicts.length || 1 }
    } else {
      toast(result.message, "error")
    }
    paint()
    if (conflict) rest.focus()
  }

  function endConflict(): void {
    conflict = null
    paint()
    if (!undo.hidden) undo.focus()
  }

  function setOpen(next: boolean): void {
    open = next
    if (!open && logTimer) {
      clearTimeout(logTimer)
      logTimer = null
    }
    paint()
    if (open) void pollLog()
  }

  async function pollLog(): Promise<void> {
    if (logTimer) {
      clearTimeout(logTimer)
      logTimer = null
    }
    const run = shown?.run
    if (!open || !run) return
    const live = runLive(run)
    if (!live && logFinalRead === run.id && logOf?.id === run.id) return
    const read = await readRunLog(apiBase, run.id)
    if (shown?.run.id !== run.id) return
    if (read) logOf = read
    if (!live) logFinalRead = run.id
    paintLog()
    if (open && runLive(shown?.run)) logTimer = later(() => void pollLog(), LOG_POLL_MS)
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
          // "p-4 → p-6" to a screen reader; the grid draws the gap.
          const parts = value.old === null
            ? [el("span", { class: "de-run-proof-one" }, [value.now])]
            : [el("span", { class: "de-run-proof-old" }, [value.old]), " ", el("span", { class: "de-run-proof-new" }, [value.now])]
          return el("div", { class: "de-run-proof-row", role: "listitem", title: `${at}  ${change}` }, [
            el("span", { class: "de-run-proof-at" }, [
              ...(folders ? [el("span", { class: "de-run-proof-dir" }, [folders])] : []),
              el("span", { class: "de-run-proof-file" }, [file]),
            ]),
            el("span", { class: "de-run-proof-change" }, parts),
          ])
        }),
        ...(more ? [el("div", { class: "de-run-proof-more", role: "listitem" }, [more])] : [])
      )
    }
    proofList.hidden = !proof || (proof.lines.length === 0 && !proofMore(proof))
    fitProofFolders()
  }

  /*
   * Folders that would show as a stub ("s…") carry nothing, so a row whose
   * folders get under 5ch drops them, and its file name starts the row. CSS
   * cannot do this: hidden in place, the folders would keep their share as a
   * blank before the file name. Asked again whenever the list's width
   * changes, with every row's folders back first, so a wider panel brings
   * them back.
   */
  let proofWidth = -1
  function fitProofFolders(): void {
    const width = proofList.hidden ? 0 : proofList.getBoundingClientRect().width
    proofWidth = width
    const rows = [...proofList.querySelectorAll<HTMLElement>(".de-run-proof-row")]
    for (const row of rows) delete row.dataset.deFolders
    if (!width) return
    for (const row of rows) {
      const dir = row.querySelector<HTMLElement>(".de-run-proof-dir")
      const file = row.querySelector<HTMLElement>(".de-run-proof-file")
      if (!dir || !file || !file.textContent) continue
      // The mono's own character width, read off the file name beside it.
      const ch = file.getBoundingClientRect().width / file.textContent.length
      if (dir.scrollWidth > dir.clientWidth && dir.getBoundingClientRect().width < 5 * ch) row.dataset.deFolders = "none"
    }
  }
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      if (proofList.getBoundingClientRect().width !== proofWidth) fitProofFolders()
    }).observe(proofList)
  }

  function paintLog(): void {
    log.hidden = !open
    if (!open) return
    if (shown) paintFacts(shown.run)
    const read = logOf && shown && logOf.id === shown.run.id ? logOf : null
    const list = read?.steps ?? []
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
    setText(words, read?.text ?? "")
    words.hidden = !read?.text
    // A done run's proof rows are content: "No steps yet." under them, while
    // the log is still being read, would say the run did nothing.
    logEmpty.hidden = Boolean(list.length || read?.text || !proofList.hidden)
  }

  function scheduleTick(): void {
    if (tick) return
    tick = later(() => {
      tick = null
      if (!shown || !runLive(shown.run) || node.hidden || !node.isConnected) return
      paintClock()
      scheduleTick()
    }, TICK_MS)
  }

  function paintClock(): void {
    const run = shown?.run
    const live = runLive(run)
    clock.hidden = !live || !run?.startedAt
    if (live && run?.startedAt) setText(clock, elapsed(Date.now() - run.startedAt))
  }

  function paint(): void {
    if (!shown) {
      node.hidden = true
      setText(announcer, "")
      return
    }
    const { run } = shown
    const live = runLive(run)
    node.hidden = false
    node.dataset.deRunState = run.undo === "done" ? "undone" : run.state
    setText(name, run.agentName)
    name.title = run.agentName
    setText(word, runWord(run))
    toggle.setAttribute("aria-expanded", String(open))
    toggle.setAttribute("aria-label", `${run.agentName}: ${runWord(run)}. ${open ? "Hide" : "Show"} the log`)
    node.classList.toggle("de-run--open", open)

    paintClock()
    if (live) scheduleTick()

    // The one control slot: Stop while the run goes, Undo once it is over.
    stop.hidden = !live
    const isStopping = stopping === run.id
    stop.disabled = isStopping
    setText(stop, isStopping ? "Stopping…" : "Stop")
    stop.toggleAttribute("data-de-busy", isStopping)
    stop.setAttribute("aria-label", isStopping ? `Stopping ${run.agentName}` : `Stop ${run.agentName}`)
    // What a stop leaves behind, said before the press rather than after.
    stop.title = stopTitle(run)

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
    // The checkpoint is the tree before the run against the tree after it, so
    // it also holds the designer's own saves during the run and the files the
    // run created (runtime/run-checkpoint.mjs); the title says both.
    undo.title =
      run.undo === "saving"
        ? "Saving the files so they can be put back…"
        : run.undo === "unavailable"
          ? (run.undoReason ?? "These files can’t be put back.")
          : run.undo === "ready"
            ? UNDO_TITLE
            : ""

    // The second line: the conflict's sentence while one is open.
    const second = conflict && conflict.runId === run.id
      ? { text: `${plural(conflict.count, "file")} changed after this run.`, danger: false }
      : secondLine(run, activity.get(run.id) ?? null)
    setText(line, second.text)
    line.title = second.text
    line.classList.toggle("de-run-line--danger", second.danger)
    line.classList.toggle("de-run-line--two", run.state === "permission" || second.danger || (run.state === "stopped" && run.undo !== "done" && Boolean(run.message && run.message !== "Stopped.")))
    // Live states keep the line's height, empty or not; a finished card with
    // nothing to say drops it.
    line.hidden = !second.text && !live
    // The toast's words, so the card and the toast name the state alike.
    const urgent = run.state === "permission" ? "is asking" : second.danger ? "stopped" : null
    setText(announcer, urgent && second.text ? `${run.agentName} ${urgent}: ${second.text}` : "")

    const request = run.state === "permission" ? run.permissions[0] : undefined
    ask.hidden = !request
    if (request) {
      const allowOption = request.options.find((option) => option.kind === "allow_once")
      const denyOption = request.options.find((option) => option.kind === "reject_once")
      allow.hidden = !allowOption
      deny.hidden = !denyOption
      const busy = answering === request.requestId
      allow.disabled = busy
      deny.disabled = busy
      allow.setAttribute("aria-label", `Allow: ${request.title}`)
      deny.setAttribute("aria-label", `Deny: ${request.title}`)
    }
    conflictFoot.hidden = !(conflict && conflict.runId === run.id)
    rest.disabled = undoing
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
    const waiting = knownRuns().find((entry) => entry.run.state === "permission" && entry.run.permissions.length)
    const request = waiting?.run.permissions[0]
    const key = request && waiting ? `${waiting.run.id}:${request.requestId}` : null
    // Remember each run's last activity, so the card can keep it between tool calls.
    for (const entry of knownRuns()) if (entry.run.activity) activity.set(entry.run.id, entry.run.activity)
    if (key === askedAbout) return
    if (askedAbout) retract(ASK_TOAST)
    askedAbout = key
    answering = null
    if (!key || !waiting || !request || options.inView()) return
    toast(
      { title: `${waiting.run.agentName} is asking`, description: request.title, id: ASK_TOAST, sticky: true },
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
      conflict = null
      logOf = null
      logFinalRead = null
      if (stopping && stopping !== next?.run.id) stopping = null
    }
    const wasLive = runLive(shown?.run)
    shown = next
    if (shown && stopping === shown.run.id && !runLive(shown.run)) stopping = null
    paint()
    // The run just ended with the log open: read it once more, for the last words.
    if (open && shown && (wasLive || !logOf) && !runLive(shown.run)) void pollLog()
    return Boolean(shown)
  }

  return { node, update }
}
