/**
 * What became of each send, as the page knows it, and the words for it.
 *
 * A send is one change (`chg-…`) on the editor's server, and the server moves it
 * through `sent → working → done | rejected` as an agent takes it and answers
 * (`GET {apiBase}/changes`, the contract in the roadmap spec). This module is
 * the page's one copy of those answers, the one reader that turns them into a
 * row's state (`itemState`, `rowView`), and the one place the state words live.
 * The row, its tooltip, the toast and the brief all ask here, so they cannot
 * describe one item two ways.
 *
 * ## When it asks
 *
 * Once a second, and ONLY while some item on this page was sent in a change
 * whose last known state is `sent` or `working`. Nothing in flight means no
 * timer and no request: this panel already learned the cost of a poll that runs
 * for a panel nobody is looking at (the MCP status note in
 * `panels/inspector/tab-annotations.ts`). It also stops while the document is
 * hidden and starts again when it is shown.
 *
 *   idle      --an item in flight, page shown--> waiting(1 s)
 *   waiting   --tick--------------------------> asking
 *   asking    --200-----------------------------> idle | waiting(1 s)
 *   asking    --404 (an older server)-----------> off, for the life of the page
 *   asking    --network error-------------------> waiting(2, 4, 8, 10 s …), states kept
 *   asking    --200, some answer away-----------> waiting(2, 4, 8, 10 s …), those states kept
 *   any       --document hidden-----------------> idle
 *
 * An answer for an older request never overwrites a newer one. `unknown` (the
 * endpoint restarted or forgot the id) is terminal: the row keeps saying Sent,
 * and its tooltip says why nothing more is known. `unknown` with `away: true`
 * is not: the queue is off, moving between processes, or the start screen did
 * not answer in time, and the id may well come back. That answer is read like
 * a network error: the last state stays, and the page keeps asking, slower.
 *
 * ## What it says
 *
 * One toast when a change settles (done or rejected), wherever the designer is,
 * quoting the agent's summary. None for `sent → working`: that is not news
 * worth interrupting for, and the row already says it.
 *
 * ## A change Dezzi started an agent for (roadmap phase 2)
 *
 * Such a change carries `run`: the agent, its live line, the questions it
 * waits on, the files it changed and whether they can be put back. The change
 * moves through the same states as any other; the run only adds two row words.
 * **Stopped** is a rejection the run made (it failed, needed a sign-in, or the
 * person pressed Stop), told apart from the agent's own rejection by
 * `run.state`. **Undone** is a change whose files were put back. Neither is
 * settled: the next send carries both rows again. While a run is live, or its
 * undo checkpoint is still being saved, the page keeps asking even after the
 * change has settled, because the card under the list still changes.
 */

import { DESIGN_TOKEN_PROPERTIES, computedTokenMatches, tokenCssProperty } from "../core/design-system"
import { after, createEmitter } from "../core/dom"
import { plural } from "../core/format"
import { activeDesignSystem } from "../libraries/store"
import type { ToastKind, ToastMessage } from "../core/toast"
import { quote, translateWords, valueWords } from "./edit-words"
import { edits, landingFor, onEditsChange } from "./journal"
import { outboxSummary } from "./output"
import { annotations, onAnnotationsChange } from "./store"
import type { EditRecord, OutboxItem } from "./types"
import { pendingOptions } from "./options"

export { landingFor }

/** The server's vocabulary for a change (roadmap spec, section 2). */
type ChangeState = "sent" | "working" | "done" | "rejected" | "unknown"

/** What an agent said about one numbered item of a change. */
interface ItemResult {
  item: number
  resolution: "applied" | "rejected"
  note: string | null
}

/** The run registry's states (roadmap phase 2, 3.3); the last four are final. */
export type RunState = "queued" | "starting" | "working" | "permission" | "done" | "failed" | "stopped" | "needs-sign-in"

/** Machine-readable failure/stop reason so the UI can offer targeted inline recovery. */
export type RunErrorCode =
  | "adapter"
  | "blocked"
  | "exited"
  | "missing-binary"
  | "needs-sign-in"
  | "not-ready"
  | "spawn-failed"
  | "timeout"
  | "protocol"
  | "rpc-error"
  | "policy-refused"
  | "server-auth"
  | "stopped"
  | "closed"
  | "unknown"

/** Plain summary of one note or edit sent into a run session. */
export interface RunSentItem {
  id: string
  kind: "note" | "edit"
  text: string
}

interface RunOption {
  id: string
  name: string
  kind: "allow_once" | "reject_once"
}

interface RunPermission {
  requestId: string
  title: string
  kind: string | null
  options: RunOption[]
}

type RunUndo = "none" | "saving" | "ready" | "unavailable" | "done"

/** Where a run worked: the repository's folder, its branch, and the lines changed once known. */
export interface RunWhere {
  repo: string
  branch: string | null
  added: number | null
  removed: number | null
}

/**
 * One proof of a done run, read by Dezzi from the checkpoint: a changed
 * line (`old` null when added, `new` null when removed), or a whole file the
 * run created or deleted.
 */
export type RunProofLine =
  | { path: string; line: number | null; old: string | null; new: string | null }
  | { path: string; change: "created" | "deleted"; lines: number }

export interface RunProof {
  lines: RunProofLine[]
  moreLines: number
  moreFiles: number
}

/** What `GET /changes` says about the agent Dezzi started for a change. */
export interface RunInfo {
  id: string
  agentId: string
  agentName: string
  state: RunState
  message: string | null
  activity: string | null
  startedAt: number | null
  endedAt: number | null
  permissions: RunPermission[]
  files: string[]
  undo: RunUndo
  undoReason: string | null
  /** Null outside git, or from a server that does not say. */
  where: RunWhere | null
  /** Set once a run is done and its checkpoint is saved. */
  proof: RunProof | null
  /** The agent's "Question:" line, for a done run the designer can answer (decision set D8). */
  question: string | null
  /** Clickable link that opens the agent's chat session, when the harness exposes one. */
  sessionUrl: string | null
  /** Machine-readable failure/stop reason, when the run failed or stopped. */
  errorCode: RunErrorCode | null
  /** Safe CLI basename or install command for an inline Copy fix (never an absolute path). */
  recoveryCommand: string | null
  /** Opaque hashed session key grouping multiple sends into one chat session. */
  sessionKey: string | null
  /** Display name of the chosen workspace project, when any. */
  projectName: string | null
  /** Display name of the chosen section/group, when any. */
  groupName: string | null
  /** Summaries of the notes and edits carried into this run. */
  sentItems: RunSentItem[]
}

interface ChangeInfo {
  id: string
  state: ChangeState
  summary: string | null
  resolvedAt: string | null
  deliveredAt: string | null
  results: ItemResult[] | null
  /** How many items the send carried, by the server's count of its brief; null when unknown. */
  items: number | null
  /** Set when Dezzi started an agent for this change; null otherwise. */
  run: RunInfo | null
  /** What an agent Dezzi did not start says it is doing (`update_change`); null until it says. */
  outside: OutsideActivity | null
}

interface OutsideActivity {
  activity: string | null
  files: string[]
  at: string
}

/** One item's state: what the row is, before an edit's landing refines `done`. */
type ItemState = "unsent" | "sent" | "working" | "done" | "rejected" | "stopped" | "undone"

/**
 * What a row shows: `itemState`, with a checked edit's landing folded in, and
 * a working row whose run waits on the designer's answer as "asking" (D8).
 */
export type RowState = ItemState | "adapted" | "missing" | "asking"

type Toast = (message: ToastMessage, kind?: ToastKind) => void

const POLL_MS = 1000
const BACKOFF_CAP_MS = 10_000
/** The contract's limit per request. */
const MAX_IDS = 50
const CHANGE_ID = /^chg-[a-z0-9-]{1,40}$/
const STATES: readonly ChangeState[] = ["sent", "working", "done", "rejected", "unknown"]
const RUN_STATES: readonly RunState[] = ["queued", "starting", "working", "permission", "done", "failed", "stopped", "needs-sign-in"]
const FINAL_RUN: readonly RunState[] = ["done", "failed", "stopped", "needs-sign-in"]
const RUN_ERROR_CODES: readonly RunErrorCode[] = [
  "adapter",
  "blocked",
  "exited",
  "missing-binary",
  "needs-sign-in",
  "not-ready",
  "spawn-failed",
  "timeout",
  "protocol",
  "rpc-error",
  "policy-refused",
  "server-auth",
  "stopped",
  "closed",
  "unknown",
]
const UNDO_WORDS: readonly RunUndo[] = ["none", "saving", "ready", "unavailable", "done"]
/** About where a toast's quote is cut. */
const QUOTE_LIMIT = 140

const known = new Map<string, ChangeInfo>()
/** Runs a reply replaced: a late answer still about one is older than the reply. */
const replaced = new Set<string>()
/** Changes this page load sent: a first answer of "done" for one of them is news. */
const sentHere = new Set<string>()
/** Runs whose Stop the person pressed: their settling says nothing more. */
const stopsAsked = new Set<string>()

type PollerState =
  | { kind: "off" }
  | { kind: "idle" }
  | { kind: "waiting"; timer: ReturnType<typeof setTimeout>; delay: number }
  | { kind: "asking"; seq: number; controller: AbortController | null }

let apiBase: string | null = null
let toast: Toast | null = null
let poller: PollerState = { kind: "idle" }
let failures = 0
let asked = 0
let answered = 0
let installed = false

const isOff = (): boolean => poller.kind === "off"

const emitter = createEmitter("change state")
const announce = emitter.emit
export const onChangeStates = emitter.on

/*
 * NOTES WHOSE ELEMENT IS NOT ON THE PAGE. A page fact, not a send state: the
 * canvas decides it (a note with a selector that found no unique element with
 * its captured text once the route had settled) and the row, the pin and the
 * brief read it from here, so the three say the same thing. Kept beside the
 * row states because every surface that paints a row already listens here.
 */
const notesMissing = new Map<string, number>()

/** Is this note's element missing from the page (see `notesMissing`)? */
export function noteMissing(id: string): boolean {
  return notesMissing.has(id)
}

/**
 * How many nodes the missing note's selector matched with its text: 0 when
 * the element is gone, 2 or more when it cannot be told apart. Null when the
 * note is not missing.
 */
export function noteMissingMatches(id: string): number | null {
  return notesMissing.get(id) ?? null
}

/**
 * The canvas's verdict for one note: null when it is on the page, else how
 * many nodes matched (`noteMissingMatches`). Repaints listeners only when it
 * changes.
 */
export function setNoteMissing(id: string, matches: number | null): void {
  if ((notesMissing.get(id) ?? null) === matches) return
  if (matches === null) notesMissing.delete(id)
  else notesMissing.set(id, matches)
  announce()
}

/*
 * The words. The row's word is short, as every state word is (a word after a
 * state word is the part a 260px row cuts); the pin and the tooltips say the
 * full fact.
 */
// "Not on page" names the object; "Not found" named none, and after a state
// word ("Sent: not found") read as the send being lost.
export const NOT_FOUND_WORDS = "Not on page"
export const NOT_FOUND_SENTENCE = "Not found on this page."

/** Why the row says Not found, for its tooltip: none, or several alike. */
export function notFoundReason(id: string): string | null {
  const matches = noteMissingMatches(id)
  if (matches === null) return null
  return matches > 1
    ? `Not found on this page: ${matches} places match it with the same text, so it cannot tell which one it was written about.`
    : "Not found on this page: the element it was written about is gone."
}

/** The last answer for a change, or null before the first. */
export function changeInfo(id: string | null | undefined): ChangeInfo | null {
  return id ? (known.get(id) ?? null) : null
}

/** Can this server say what became of a send? False after a 404, until reload. */
function changeStatesAvailable(): boolean {
  return !isOff()
}

function settled(state: ChangeState | undefined): boolean {
  return state === "done" || state === "rejected"
}

/** Is this change one the page is still waiting to hear about? */
export function changeInFlight(id: string | null | undefined): boolean {
  if (!id || isOff() || !CHANGE_ID.test(id)) return false
  const state = known.get(id)?.state
  return state === undefined || state === "sent" || state === "working"
}

/** Is this run still going: queued, starting, working or waiting on the person? */
export function runLive(run: RunInfo | null | undefined): boolean {
  return Boolean(run) && !FINAL_RUN.includes((run as RunInfo).state)
}

/**
 * Did this run end on a question the designer has not answered (decision set
 * D8)? Its change is still open: the server leaves it working until the
 * answer's run settles it, and Undo takes the question away.
 */
export function runAsking(run: RunInfo | null | undefined): boolean {
  return run?.state === "done" && Boolean(run.question) && run.undo !== "done"
}

/** Is this change waiting on the designer's answer to its run's question? */
export function changeAsking(id: string | null | undefined): boolean {
  const info = id ? known.get(id) : undefined
  return Boolean(info) && (info?.state === "working" || info?.state === "sent") && runAsking(info?.run)
}

/**
 * Is there anything left to hear about this change? Every id is validated
 * against `CHANGE_ID` before joining `/changes?ids=...`.
 */
function worthAsking(id: string): boolean {
  if (!CHANGE_ID.test(id) || isOff()) return false
  if (changeInFlight(id)) return true
  const run = known.get(id)?.run
  return runLive(run) || run?.undo === "saving"
}

function sentRecords(): Array<{ sentIn?: string | null }> {
  return [...annotations(), ...edits()].filter((record) => record.sentAt)
}

/**
 * The ids worth asking about now: current page rows, any change sent during
 * this page load (surviving SPA route changes), and any run this page knows.
 */
function pendingIds(): string[] {
  const ids: string[] = []
  for (const record of sentRecords()) {
    const id = record.sentIn
    if (id && !ids.includes(id) && worthAsking(id)) ids.push(id)
  }
  for (const id of sentHere) {
    if (!ids.includes(id) && worthAsking(id)) ids.push(id)
  }
  for (const [id, info] of known) {
    if (info.run && !ids.includes(id) && worthAsking(id)) ids.push(id)
  }
  return ids.slice(0, MAX_IDS)
}

function cancelWaiting(): void {
  if (poller.kind === "waiting") {
    clearTimeout(poller.timer)
    poller = { kind: "idle" }
  }
}

function abortInFlight(): void {
  if (poller.kind !== "asking") return
  poller.controller?.abort()
  poller = { kind: "idle" }
}

function schedule(delay = POLL_MS): void {
  if (poller.kind === "off" || !apiBase) return
  if (typeof document !== "undefined" && document.hidden) return cancelWaiting()
  if (!pendingIds().length) return
  if (poller.kind === "waiting") {
    if (delay >= poller.delay) return
    clearTimeout(poller.timer)
  }
  const timer = after(delay, () => {
    if (poller.kind === "waiting" && poller.timer === timer) poller = { kind: "idle" }
    void ask()
  })
  poller = { kind: "waiting", timer, delay }
}

function isInfo(value: unknown): value is ChangeInfo {
  if (!value || typeof value !== "object") return false
  const entry = value as Record<string, unknown>
  return typeof entry.id === "string" && STATES.includes(entry.state as ChangeState)
}

function cleanResults(value: unknown): ItemResult[] | null {
  if (!Array.isArray(value)) return null
  const results = value.filter(
    (entry): entry is ItemResult =>
      Boolean(entry) &&
      typeof entry.item === "number" &&
      (entry.resolution === "applied" || entry.resolution === "rejected")
  )
  return results.map((entry) => ({
    item: entry.item,
    resolution: entry.resolution,
    note: typeof entry.note === "string" && entry.note.trim() ? entry.note.trim() : null,
  }))
}

function text(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null
  const flat = value.trim()
  return flat ? flat.slice(0, limit) : null
}

function time(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/**
 * The `run` of one change, checked field by field: what the card shows comes
 * from another process, and a field it cannot read is left out rather than
 * painted as whatever arrived. Null for a change no run owns.
 */
/*
 * An outside agent's own words about a change, capped as the server caps them
 * (one short line, a few paths), so a long answer cannot stretch a row.
 */
function cleanOutside(value: unknown): OutsideActivity | null {
  if (!value || typeof value !== "object") return null
  const raw = value as { activity?: unknown; files?: unknown; at?: unknown }
  const activity = typeof raw.activity === "string" && raw.activity.trim() ? raw.activity.trim().slice(0, 120) : null
  const files = Array.isArray(raw.files) ? raw.files.filter((f): f is string => typeof f === "string").slice(0, 50) : []
  if (!activity && files.length === 0) return null
  return { activity, files, at: typeof raw.at === "string" ? raw.at : "" }
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null
}

function cleanWhere(value: unknown): RunWhere | null {
  if (!value || typeof value !== "object") return null
  const raw = value as Record<string, unknown>
  const repo = text(raw.repo, 80)
  if (!repo) return null
  return { repo, branch: text(raw.branch, 80), added: count(raw.added), removed: count(raw.removed) }
}

function cleanProof(value: unknown): RunProof | null {
  if (!value || typeof value !== "object") return null
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.lines)) return null
  const lines = raw.lines.slice(0, 5).flatMap((entry): RunProofLine[] => {
    if (!entry || typeof entry !== "object") return []
    const one = entry as Record<string, unknown>
    const path = text(one.path, 200)
    if (!path) return []
    if (one.change === "created" || one.change === "deleted") return [{ path, change: one.change, lines: count(one.lines) ?? 0 }]
    const was = text(one.old, 80)
    const now = text(one.new, 80)
    if (was === null && now === null) return []
    return [{ path, line: count(one.line), old: was, new: now }]
  })
  return { lines, moreLines: count(raw.moreLines) ?? 0, moreFiles: count(raw.moreFiles) ?? 0 }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])
/** Strict allowlist of harness/IDE URI schemes permitted in session links. */
const SAFE_APP_SCHEMES = new Set([
  "codex:",
  "claude:",
  "claude-cli:",
  "cursor:",
  "opencode:",
  "vscode:",
  "zed:",
  "antigravity:",
])

/** Validates a chat session link before binding it to an anchor `href`. */
export function cleanSessionUrl(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const protocol = parsed.protocol.toLowerCase()
  if (protocol === "https:") return parsed.hostname ? parsed.href : null
  if (protocol === "http:") return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) ? parsed.href : null
  if (SAFE_APP_SCHEMES.has(protocol)) {
    return parsed.hostname || parsed.pathname.replace(/^\/+/, "") ? parsed.href : null
  }
  return null
}

/** Rejects absolute or home-relative filesystem paths so recovery commands stay safe CLI basenames/install commands. */
function cleanRecoveryCommand(value: unknown): string | null {
  if (typeof value !== "string") return null
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  const flat = value.replace(/\s+/g, " ").trim()
  if (!flat || flat.length > 160) return null
  for (const token of flat.split(" ")) {
    if (/^(\/|~\/|[a-zA-Z]:[\\/]|\\\\)/.test(token)) return null
  }
  if (/(?:^|[\s=:"'])(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|\/opt\/|\/usr\/|C:\\)/i.test(flat)) return null
  return flat
}

function cleanSentItems(value: unknown): RunSentItem[] {
  if (!Array.isArray(value)) return []
  return value
    .flatMap((entry): RunSentItem[] => {
      if (!entry || typeof entry !== "object") return []
      const one = entry as Record<string, unknown>
      if (typeof one.id !== "string" || !one.id.trim()) return []
      if (one.kind !== "note" && one.kind !== "edit") return []
      const summary = text(one.text, 160)
      if (!summary) return []
      return [{ id: one.id.trim().slice(0, 80), kind: one.kind, text: summary }]
    })
    .slice(0, 100)
}

export function cleanRun(value: unknown): RunInfo | null {
  if (!value || typeof value !== "object") return null
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== "string" || !RUN_STATES.includes(raw.state as RunState)) return null
  const permissions = Array.isArray(raw.permissions)
    ? raw.permissions.flatMap((entry): RunPermission[] => {
        if (!entry || typeof entry !== "object") return []
        const request = entry as Record<string, unknown>
        if (typeof request.requestId !== "string") return []
        const options = Array.isArray(request.options)
          ? request.options.flatMap((option): RunOption[] => {
              const one = option as Record<string, unknown> | null
              if (!one || typeof one.id !== "string") return []
              if (one.kind !== "allow_once" && one.kind !== "reject_once") return []
              return [{ id: one.id, name: text(one.name, 80) ?? "", kind: one.kind }]
            })
          : []
        return [{ requestId: request.requestId, title: text(request.title, 200) ?? "", kind: text(request.kind, 40), options }]
      })
    : []
  return {
    id: raw.id,
    agentId: typeof raw.agentId === "string" ? raw.agentId : "",
    agentName: text(raw.agentName, 60) ?? "Your agent",
    state: raw.state as RunState,
    message: text(raw.message, 300),
    activity: text(raw.activity, 120),
    startedAt: time(raw.startedAt),
    endedAt: time(raw.endedAt),
    permissions,
    files: Array.isArray(raw.files) ? raw.files.filter((file): file is string => typeof file === "string").slice(0, 50) : [],
    undo: UNDO_WORDS.includes(raw.undo as RunUndo) ? (raw.undo as RunUndo) : "none",
    undoReason: text(raw.undoReason, 300),
    where: cleanWhere(raw.where),
    proof: cleanProof(raw.proof),
    question: text(raw.question, 300),
    sessionUrl: cleanSessionUrl(raw.sessionUrl),
    errorCode: typeof raw.errorCode === "string" && RUN_ERROR_CODES.includes(raw.errorCode as RunErrorCode) ? (raw.errorCode as RunErrorCode) : null,
    recoveryCommand: cleanRecoveryCommand(raw.recoveryCommand),
    sessionKey: text(raw.sessionKey, 128),
    projectName: text(raw.projectName, 80),
    groupName: text(raw.groupName, 80),
    sentItems: cleanSentItems(raw.sentItems),
  }
}

export { cleanRun as parseRun }

async function ask(): Promise<void> {
  const ids = pendingIds()
  if (!ids.length || isOff() || !apiBase) return
  if (typeof document !== "undefined" && document.hidden) return
  cancelWaiting()
  abortInFlight()
  const controller = typeof AbortController === "function" ? new AbortController() : null
  const mine = (asked += 1)
  poller = { kind: "asking", seq: mine, controller }
  let payload: { changes?: unknown } | null = null
  try {
    const query = ids.map((id) => encodeURIComponent(id)).join(",")
    const response = await fetch(`${apiBase}/changes?ids=${query}`, {
      headers: { accept: "application/json" },
      signal: controller?.signal,
    })
    if (poller.kind === "asking" && poller.seq === mine) poller = { kind: "idle" }
    if (response.status === 404) {
      poller = { kind: "off" }
      announce()
      return
    }
    if (!response.ok) throw new Error(`changes ${response.status}`)
    payload = (await response.json()) as { changes?: unknown }
  } catch {
    if (poller.kind === "asking" && poller.seq === mine) poller = { kind: "idle" }
    if (controller?.signal.aborted || mine < answered) return
    failures += 1
    schedule(Math.min(BACKOFF_CAP_MS, POLL_MS * 2 ** failures))
    return
  }
  // A newer request already answered: this one describes an older moment.
  if (mine < answered) return
  answered = mine
  const changes = Array.isArray(payload?.changes) ? payload.changes : []
  const isAway = (entry: unknown): boolean => Boolean(entry) && (entry as { away?: unknown }).away === true
  apply(changes.filter((entry) => !isAway(entry)))
  if (changes.some(isAway)) {
    failures += 1
    schedule(Math.min(BACKOFF_CAP_MS, POLL_MS * 2 ** failures))
    return
  }
  failures = 0
  schedule()
}

function apply(changes: unknown[]): void {
  const news: ChangeInfo[] = []
  let moved = false
  for (const raw of changes) {
    if (!isInfo(raw)) continue
    const entry = raw as unknown as Record<string, unknown>
    const info: ChangeInfo = {
      id: raw.id,
      state: raw.state,
      summary: typeof entry.summary === "string" && entry.summary.trim() ? entry.summary.trim() : null,
      resolvedAt: typeof entry.resolvedAt === "string" ? entry.resolvedAt : null,
      deliveredAt: typeof entry.deliveredAt === "string" ? entry.deliveredAt : null,
      results: cleanResults(entry.results),
      items: typeof entry.items === "number" && Number.isInteger(entry.items) && entry.items > 0 ? entry.items : null,
      run: cleanRun(entry.run),
      outside: cleanOutside(entry.outside),
    }
    const previous = known.get(info.id)
    // Undo answered here before the next poll could say so; a poll that still
    // reads the moment before it does not put the files back on the card.
    if (previous?.run?.undo === "done" && info.run && info.run.id === previous.run.id && info.run.undo !== "done") {
      info.run = { ...info.run, undo: "done" }
    }
    // Keep client-seeded context (sentItems, sessionKey, projectName, groupName) when a poll for the same run omits them.
    if (previous?.run && info.run && previous.run.id === info.run.id) {
      if (!info.run.sentItems.length && previous.run.sentItems.length) info.run = { ...info.run, sentItems: previous.run.sentItems }
      if (!info.run.sessionKey && previous.run.sessionKey) info.run = { ...info.run, sessionKey: previous.run.sessionKey }
      if (!info.run.projectName && previous.run.projectName) info.run = { ...info.run, projectName: previous.run.projectName }
      if (!info.run.groupName && previous.run.groupName) info.run = { ...info.run, groupName: previous.run.groupName }
    }
    if (previous && JSON.stringify(previous) === JSON.stringify(info)) continue
    if (info.run && replaced.has(info.run.id)) continue
    // A settled change does not go back to working because a stale endpoint said so.
    if (previous && settled(previous.state) && !settled(info.state)) continue
    known.set(info.id, info)
    moved = true
    // A change settled by Undo (a run that asked, put back) has had its toast.
    if (settled(info.state) && !settled(previous?.state) && (previous || sentHere.has(info.id)) && info.run?.undo !== "done") news.push(info)
  }
  if (!moved) return
  announce()
  for (const info of news) settleToast(info)
}

/**
 * A run the page just started, put in place before the first poll answers,
 * so the card says Starting at once rather than a second later. The server's
 * answer replaces it on the next tick.
 */
export function seedRun(
  changeId: string,
  run: {
    id: string
    agentId: string
    agentName: string
    projectName?: string | null
    groupName?: string | null
    sessionKey?: string | null
    sentItems?: RunSentItem[]
  }
): void {
  if (known.has(changeId)) return
  const sentItems = Array.isArray(run.sentItems) ? cleanSentItems(run.sentItems) : []
  known.set(changeId, {
    id: changeId,
    state: "working",
    summary: null,
    resolvedAt: null,
    deliveredAt: null,
    results: null,
    items: sentItems.length || null,
    run: {
      id: run.id,
      agentId: run.agentId,
      agentName: run.agentName,
      state: "starting",
      message: null,
      activity: null,
      startedAt: Date.now(),
      endedAt: null,
      permissions: [],
      files: [],
      undo: "none",
      undoReason: null,
      where: null,
      proof: null,
      question: null,
      sessionUrl: null,
      errorCode: null,
      recoveryCommand: null,
      sessionKey: text(run.sessionKey, 128),
      projectName: text(run.projectName, 80),
      groupName: text(run.groupName, 80),
      sentItems,
    },
    outside: null,
  })
  sentHere.add(changeId)
  announce()
  schedule()
}

/**
 * A reply started a new run under the change that asked (decision set D8):
 * the card shows the new run at once, and an answer still about the run that
 * asked is ignored. A poll that already brought the new run wins.
 */
export function seedFollowUp(changeId: string, previousRunId: string, run: { id: string; agentId: string; agentName: string }): void {
  const info = known.get(changeId)
  if (!info || info.run?.id !== previousRunId) return
  replaced.add(previousRunId)
  known.set(changeId, {
    ...info,
    state: "working",
    summary: null,
    resolvedAt: null,
    results: null,
    run: {
      ...run,
      state: "queued",
      message: null,
      activity: null,
      startedAt: null,
      endedAt: null,
      permissions: [],
      files: [],
      undo: "none",
      undoReason: null,
      where: null,
      proof: null,
      question: null,
      sessionUrl: info.run.sessionUrl ?? null,
      errorCode: null,
      recoveryCommand: null,
      sessionKey: info.run.sessionKey ?? null,
      projectName: info.run.projectName ?? null,
      groupName: info.run.groupName ?? null,
      sentItems: info.run.sentItems,
    },
  })
  sentHere.add(changeId)
  announce()
  schedule()
}

/**
 * Every known change id sharing `run.sessionKey` (so multiple sends in the
 * same chat session group together in one section), or `{ changeId }` when
 * `run.sessionKey` is null.
 */
export function changeIdsForSession(run: RunInfo, changeId: string): Set<string> {
  const ids = new Set<string>([changeId])
  if (!run.sessionKey) return ids
  for (const [id, info] of known) {
    if (info.run?.sessionKey === run.sessionKey) ids.add(id)
  }
  return ids
}

/** The person pressed Stop on this run: its settling toasts nothing more. */
export function noteStopAsked(runId: string): void {
  stopsAsked.add(runId)
}

/** Did the person press Stop on this run? */
function stopWasAsked(runId: string): boolean {
  return stopsAsked.has(runId)
}

/**
 * The run's files were put back. Written at once from the undo's own answer,
 * so the rows and the card say Undone before the next poll; the server then
 * says the same (3.7).
 */
export function markRunUndone(changeId: string): void {
  const info = known.get(changeId)
  if (!info?.run || info.run.undo === "done") return
  known.set(changeId, { ...info, run: { ...info.run, undo: "done" } })
  announce()
}

/** Every change the page knows with a run, newest first by when it started. */
export function knownRuns(): Array<{ changeId: string; run: RunInfo }> {
  // A run with no start time is queued behind one that started, so it is the
  // newer of the two: the card shows it ("Queued") rather than hiding it
  // until the run before it ends.
  const order = (run: RunInfo): number => run.startedAt ?? Number.POSITIVE_INFINITY
  return [...known.values()]
    .flatMap((info) => (info.run ? [{ changeId: info.id, run: info.run }] : []))
    .sort((a, b) => order(b.run) - order(a.run))
}

/**
 * Begin tracking. Called once per editor, by the Changes tab, which is what
 * holds the toast and the api base. Safe to call again with new options.
 */
function pruneMissingNotes(): void {
  if (!notesMissing.size) return
  const liveIds = new Set(annotations().map((note) => note.id))
  let removed = false
  for (const id of [...notesMissing.keys()]) {
    if (!liveIds.has(id)) {
      notesMissing.delete(id)
      removed = true
    }
  }
  if (removed) announce()
}

export function startChangeStates(options: { apiBase: string; toast: Toast }): void {
  apiBase = options.apiBase
  toast = options.toast
  if (!installed) {
    installed = true
    onAnnotationsChange(() => {
      pruneMissingNotes()
      schedule()
    })
    onEditsChange(() => schedule())
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          cancelWaiting()
          abortInFlight()
        } else {
          schedule(0)
        }
      })
    }
  }
  schedule(0)
}

/** A send reached an endpoint as `changeId`: ask about it soon, and toast when it settles. */
export function trackSent(changeId: string | null): void {
  if (!changeId) return
  sentHere.add(changeId)
  schedule()
}

/* ---------- one item's state ---------- */

function recordOf(item: OutboxItem): { sentAt?: string; sentIn?: string | null; sentAs?: number } {
  return item.type === "note" ? item.note : item.edit
}

/**
 * Edits whose result the editor checks on the page (`landing.ts`). A move
 * among siblings, a prop and an icon swap have no check: Done on the agent's
 * word.
 */
export function checksLanding(edit: EditRecord): boolean {
  return !(edit.property === "reorder" || edit.property === "icon" || edit.property.startsWith("attribute:"))
}

function resultFor(item: OutboxItem, info: ChangeInfo): ItemResult | null {
  const number = recordOf(item).sentAs
  if (!number || !info.results) return null
  return info.results.find((result) => result.item === number) ?? null
}

/**
 * THE one reader of a row's state. Everything that shows or acts on one asks
 * this: the row, its tooltip, the toast, the brief and the send.
 *
 * An item with its own result in the change takes it; one without takes the
 * change's resolution. A checked edit that landed exactly is done the moment
 * the page shows it, whatever the agent has said so far. A done edit the page
 * can check still reads `working` until the check has answered, so a row never
 * says Done and then Not applied.
 */
export function itemState(item: OutboxItem): ItemState {
  const record = recordOf(item)
  if (!record.sentAt) return "unsent"
  const info = changeInfo(record.sentIn)
  // Put back by Undo: whatever the agent said, the code no longer has it.
  if (info?.run?.undo === "done") return "undone"
  // A run that waits on the designer (D8) still owns its rows, landed or not:
  // the answer's run may change those files again.
  if (changeAsking(record.sentIn) || (info?.state === "working" && info.run?.state === "permission")) return "working"
  if (item.type === "edit" && landingFor(item.edit)?.kind === "exact") return "done"
  if (!info || info.state === "unknown") return "sent"
  // Queued behind another run: no agent works on it yet.
  if (info.state === "working" && info.run?.state === "queued") return "sent"
  if (info.state === "sent" || info.state === "working") return info.state
  if (info.state === "rejected" && runStopped(info.run)) return "stopped"
  const result = resultFor(item, info)
  const resolution = result ? result.resolution : info.state === "done" ? "applied" : "rejected"
  if (resolution === "rejected") return "rejected"
  if (item.type === "edit" && checksLanding(item.edit) && !landingFor(item.edit)) return "working"
  return "done"
}

/** Did the run end the change rather than the agent: a failure, a sign-in, a Stop? */
function runStopped(run: RunInfo | null | undefined): boolean {
  return run?.state === "failed" || run?.state === "stopped" || run?.state === "needs-sign-in"
}

/**
 * Does the next brief mark this item "Sent before"? A sent item, unless Undo
 * put its run's files back: then the code holds none of it, and the item is
 * new work again.
 */
export function briefSentBefore(item: OutboxItem): boolean {
  return Boolean(recordOf(item).sentAt) && itemState(item) !== "undone"
}

/** Is this row new work for the next send: unsent, or its run stopped or was undone? */
export function rowOpen(item: OutboxItem): boolean {
  const state = itemState(item)
  return state === "unsent" || state === "stopped" || state === "undone"
}

export function rowState(item: OutboxItem): RowState {
  const state = itemState(item)
  // A closing question and a permission both wait on the designer: one word.
  if (state === "working" && (changeAsking(recordOf(item).sentIn) || changeInfo(recordOf(item).sentIn)?.run?.state === "permission")) return "asking"
  if (state !== "done" || item.type !== "edit") return state
  const kind = landingFor(item.edit)?.kind
  return kind === "adapted" || kind === "missing" ? kind : "done"
}

/** Rows that leave the list on their own: the next send, the ✕, the clear control. */
export function rowFinished(item: OutboxItem): boolean {
  const state = rowState(item)
  return state === "done" || state === "adapted"
}

/** Rows the next brief leaves out: anything the agent already answered. */
export function rowSettled(item: OutboxItem): boolean {
  const state = itemState(item)
  return state === "done" || state === "rejected"
}

/**
 * Is a run Dezzi started still on this row (queued, starting, working
 * or asking)? Then the run owns it: a second send must not carry it again,
 * or the row moves to the second change and a queued agent redoes the work
 * the live one is doing.
 */
export function rowInLiveRun(item: OutboxItem): boolean {
  const record = recordOf(item)
  if (!record.sentAt) return false
  // A run that asked still owns its rows: the answer goes on with them.
  return runLive(changeInfo(record.sentIn)?.run) || changeAsking(record.sentIn)
}

/* ---------- the words ---------- */

/** The state words. One place, so the row, the docs and the tests agree. */
export const STATE_WORDS: Record<Exclude<RowState, "unsent">, string> = {
  sent: "Sent",
  working: "Working",
  done: "Done",
  adapted: "Adapted",
  missing: "Not applied",
  rejected: "Rejected",
  stopped: "Stopped",
  undone: "Undone",
  // The run card's word for a run that waits on the designer (RUN_WORDS.permission).
  asking: "Asking",
}

/** What a row shows of its state. */
export interface RowView {
  state: RowState
  /** The word after the disc, or null for an unsent row. */
  word: string | null
  /** A short fact after the word on the same line ("now 24px"), or null. */
  detail: string | null
  /** The state as a sentence, for the row's tooltip, or null for an unsent row. */
  sentence: string | null
}

/** What the page gives now, as the panel would say it. */
function nowWords(edit: EditRecord, now: string): string {
  if (edit.property === "text") return quote(now)
  if (edit.property === "class") return `\`${now}\``
  if (edit.property === "transform") return translateWords(now) ?? now
  return valueWords(edit.property, now)
}

/**
 * The one token on this edit's axis whose value the page now gives, or null.
 *
 * "Adapted" means the agent wrote something other than what was set, and the
 * likeliest reason is that it snapped to the project's token. Naming that token
 * says why in the panel's words. With two equal tokens neither is named: which
 * one the code used cannot be read off a computed value, and a guess here reads
 * as a fact. Text styles and icon sizes write several declarations, so one of
 * them alone is not that token (the brief's token line skips them for the
 * same reason).
 */
function landedToken(edit: EditRecord, now: string): string | null {
  if (!now) return null
  const axis = DESIGN_TOKEN_PROPERTIES.find(
    (candidate) => candidate !== "text-style" && candidate !== "icon-size" && tokenCssProperty(candidate) === edit.property
  )
  if (!axis) return null
  const names = new Set(computedTokenMatches(axis, now, activeDesignSystem()).map((match) => match.token.name))
  return names.size === 1 ? [...names][0] : null
}

/** What the designer set, as the panel would say it. */
function setWords(edit: EditRecord): string {
  if (edit.token) return edit.token.name
  return nowWords(edit, edit.to)
}

/** What a missing edit leaves on the page, short and long. */
function stillWords(edit: EditRecord): { short: string; long: string } {
  if (edit.property === "remove") return { short: "still on the page", long: "The page still shows this element." }
  if (edit.property === "transform" && translateWords(edit.to)) {
    return { short: "still in its old place", long: "The page still shows it in its old place." }
  }
  if (edit.property === "class") return { short: "still the old classes", long: "The page still shows the old classes." }
  const old = landingFor(edit)?.now ?? edit.from
  const words = edit.property === "text" ? quote(old) : old ? valueWords(edit.property, old) : "the old value"
  return { short: `still ${words}`, long: `The page still shows ${words}.` }
}

function withSummary(lead: string, summary: string | null): string {
  return summary ? `${lead} ${summary}` : lead
}

export function rowView(item: OutboxItem): RowView {
  const state = rowState(item)
  if (state === "unsent") return { state, word: null, detail: null, sentence: null }
  const record = recordOf(item)
  const info = changeInfo(record.sentIn)
  const summary = info?.summary ?? null
  const word = STATE_WORDS[state]
  if (state === "sent") {
    const sentence =
      info?.state === "unknown"
        ? "Sent. The result is not known because Dezzi restarted."
        : record.sentIn && changeStatesAvailable()
          ? "Sent. No agent has taken it yet."
          : "Sent."
    return { state, word, detail: null, sentence }
  }
  if (state === "asking") {
    const run = info?.run
    const name = run?.agentName ?? "Your agent"
    if (run?.state === "permission") return { state, word, detail: null, sentence: `Asking. ${name} asks before it goes on. Answer it on the card under the list.` }
    return { state, word, detail: null, sentence: `Asking. ${name} asks: ${run?.question ?? ""} Answer it on the card under the list.` }
  }
  if (state === "working") {
    const checking = info?.state === "done" || (info?.state === "rejected" && item.type === "edit")
    // The agent's own line beats the stock sentence; a run reports through its card.
    const said = !info?.run && info?.outside?.activity ? info.outside.activity : null
    const options = pendingOptions(record.sentIn)
    return {
      state,
      word,
      detail: options > 0 ? `${options} options to pick` : null,
      sentence: checking ? "Working. Checking what the page shows now." : said ? `Working. ${said}` : "Working. Your agent has it.",
    }
  }
  if (state === "done") {
    // The page shows the edit, so the row is Done, but the run card beside it
    // says Stopped: the agent wrote this before the stop. The card already
    // says so ("Changed 1 file before it stopped."), so the row says only
    // Done; a fact on every row said the card's sentence again and again
    // (round 6 review m3). The tooltip keeps it, for the row read alone.
    if (runStopped(info?.run)) {
      const agent = info?.run?.agentName ?? "Your agent"
      return { state, word, detail: null, sentence: `Done. ${agent} made this change before it stopped.` }
    }
    // The agent's own line for this item, after the word ("Done: Raised the
    // card padding."), else the summary when the send carried this item
    // alone, by the server's count of its brief. A count read off this page's
    // rows would not do: one send can carry items from several pages, and a
    // shared summary would sit on a row as if it were its own.
    const own = (info && resultFor(item, info)?.note) || null
    const detail = own ?? (info?.items === 1 ? summary : null)
    return { state, word, detail, sentence: withSummary("Done.", own ?? summary) }
  }
  if (state === "rejected") {
    const reason = (info && resultFor(item, info)?.note) ?? summary
    return { state, word, detail: reason, sentence: reason ? `Rejected. ${reason}` : "Rejected." }
  }
  if (state === "stopped") {
    const run = info?.run ?? null
    const agent = run?.agentName ?? "Your agent"
    // The person's own Stop needs no reason after the word; anything else
    // (a failure, a sign-in) says what happened.
    // "Stopped." is the run's own word for a Stop someone pressed, which the
    // row's word already says (after a reload the press itself is forgotten).
    const asked = run ? stopWasAsked(run.id) || (run.state === "stopped" && /^stopped\.?$/i.test(run.message ?? "")) : false
    const reason = asked ? null : stopReason(run?.message ?? null)
    return {
      state,
      word,
      detail: reason,
      sentence: reason
        ? `Stopped. ${reason} The next send carries it again.`
        : `Stopped. ${agent} stopped before it finished. The next send carries it again.`,
    }
  }
  if (state === "undone") {
    const agent = info?.run?.agentName ?? "your agent"
    return { state, word, detail: null, sentence: `Undone. The files ${agent} changed are back as they were. The next send carries it again.` }
  }
  const edit = (item as Extract<OutboxItem, { type: "edit" }>).edit
  if (state === "adapted") {
    const landed = landingFor(edit)?.now ?? ""
    const now = nowWords(edit, landed)
    const token = landedToken(edit, landed)
    const named = token ? `${now} (${token})` : now
    return {
      state,
      word,
      detail: `now ${named}`,
      sentence: withSummary(`Adapted. Now ${named}. You set ${setWords(edit)}.`, summary),
    }
  }
  const still = stillWords(edit)
  return { state, word, detail: still.short, sentence: withSummary(`Not applied. ${still.long}`, summary) }
}

/* ---------- the toast ---------- */

/** About `limit` characters, cut at a word, with an ellipsis when cut. */
function cut(text: string, limit = QUOTE_LIMIT): string {
  const flat = text.replace(/\s+/g, " ").trim()
  if (flat.length <= limit) return flat
  const head = flat.slice(0, limit - 1)
  const space = head.lastIndexOf(" ")
  return `${(space > limit * 0.6 ? head.slice(0, space) : head).replace(/[\s,.;:]+$/, "")}…`
}

/** The items on this page that a change carried. */
function carriedBy(id: string): OutboxItem[] {
  return [
    ...annotations()
      .filter((note) => note.sentAt && note.sentIn === id)
      .map((note): OutboxItem => ({ type: "note", at: 0, note })),
    ...edits()
      .filter((edit) => edit.sentAt && edit.sentIn === id)
      .map((edit): OutboxItem => ({ type: "edit", at: 0, edit })),
  ]
}

/**
 * What the one toast for a settled change says. Exported for the toast gallery
 * and the tests; `settleToast` raises it.
 */
export function settleMessage(info: ChangeInfo): { message: ToastMessage; kind: ToastKind } {
  const run = info.run
  if (run && info.state === "rejected" && runStopped(run)) return stopMessage(run)
  const items = carriedBy(info.id)
  const fallback = info.state === "done" ? "applied" : "rejected"
  const done = items.filter((item) => (resultFor(item, info)?.resolution ?? fallback) === "applied").length
  const rejected = items.length - done
  const description = info.summary ? `“${cut(info.summary)}”` : undefined
  const whole = items.length ? outboxSummary(items) : ""
  let title: string
  // The agent Dezzi started is named; any other is "your agent".
  const agent = run?.agentName ?? "Your agent"
  // A rejection, whole or in part, is something to deal with: the error kind,
  // which stays until dismissed.
  let kind: ToastKind = "error"
  if (items.length ? !rejected : info.state === "done") {
    title = whole ? `${agent} is done with ${whole}` : `${agent} is done`
    kind = "info"
  } else if (!done) {
    title = whole ? `${agent} rejected ${whole}` : `${agent} rejected the change`
  } else {
    // Mixed: the counts, in the rows' own words.
    title = `${agent} is done: ${done} done, ${rejected} rejected`
  }
  return { message: description ? { title, description } : title, kind }
}

/** `PriceCard.tsx and tokens.css`, or `4 files`: what a run changed, short. */
export function changedFiles(files: readonly string[]): string {
  const names = files.map((file) => file.split("/").pop() || file)
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return plural(names.length, "file")
}

/**
 * What the toast says when a run ended the change. The person's own Stop is
 * the receipt for the press, with what it left behind; a failure or a needed
 * sign-in is the run's sentence, as an error that waits to be read.
 */
/*
 * A stop Dezzi made reads "Stopped: {Agent} said nothing for 5
 * minutes." on the card. Beside a word or a title that already says Stopped,
 * the reason goes without its lead.
 */
export function stopReason(message: string | null): string | null {
  if (!message) return null
  return message.replace(/^Stopped:\s+/, "") || null
}

function stopMessage(run: RunInfo): { message: ToastMessage; kind: ToastKind } {
  if (run.state === "stopped" && stopWasAsked(run.id)) {
    const title = `Stopped ${run.agentName}`
    if (!run.files.length) return { message: title, kind: "info" }
    return {
      // Undo is promised only where a checkpoint is, or is being, saved.
      message: {
        title,
        description:
          run.undo === "ready" || run.undo === "saving"
            ? `It changed ${changedFiles(run.files)} before it stopped. Undo on the card puts them back.`
            : `It changed ${changedFiles(run.files)} before it stopped. ${run.undoReason ?? "This run can’t be undone."}`,
      },
      kind: "info",
    }
  }
  const title = run.state === "needs-sign-in" ? `${run.agentName} needs you to sign in` : `${run.agentName} stopped`
  const reason = stopReason(run.message)
  return { message: reason ? { title, description: reason } : title, kind: "error" }
}

function settleToast(info: ChangeInfo): void {
  if (!toast) return
  const { message, kind } = settleMessage(info)
  toast(message, kind)
}

/* ---------- test seams ---------- */

/** Put a change's state in place without a server, for the tests and the panel harness. */
export function setChangeStateForTest(
  info: Partial<Omit<ChangeInfo, "run">> & { id: string; state: ChangeState; run?: unknown }
): void {
  apply([{ summary: null, resolvedAt: null, deliveredAt: null, results: null, items: null, run: null, ...info }])
}

export function resetChangeStatesForTest(): void {
  known.clear()
  replaced.clear()
  notesMissing.clear()
  sentHere.clear()
  stopsAsked.clear()
  cancelWaiting()
  abortInFlight()
  poller = { kind: "idle" }
  failures = 0
  asked = 0
  answered = 0
  apiBase = null
  toast = null
}
