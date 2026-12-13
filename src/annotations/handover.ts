/**
 * The one way a session leaves the editor: copied, or sent.
 *
 * There were three copies and two sends. The Changes tab and the toolbar's
 * `notes.copy` chord each built the brief and wrote the clipboard with their
 * own counting — one said "2 edits", the other "2 changes" — and the tab split
 * finishing a session across "Apply to code" and "Send to agent", which made the
 * designer route their own change by guessing whether the writer could spell
 * it. Every surface now calls these two functions, so a copy from the chord and
 * a copy from the panel are the same act with the same words.
 *
 * `handOver` is the send flow, and it writes nothing. It used to write every
 * edit the codemod could spell first and send only the rest, which left the
 * designer's change split between two writers that disagreed about class
 * order, tokens and component boundaries. Now every edit is a note like any
 * other: the editor previews it, and the agent makes it in code.
 *
 * ## The send, as one value
 *
 * A send used to be a `sending` flag in the tab, a result nobody read and a
 * toast. A second press re-sent every item, a note pinned while the request
 * was in flight was cleared by "Clear on copy or send" although the brief never
 * carried it, and a send that reached no agent cleared the list anyway. Now:
 *
 *   idle | sent | failed --press (something new)--> sending{token, itemIds}
 *   sending{t} --reply ok, delivered|queued------> sent{at, outcome}   stamps itemIds sent, clears only itemIds if asked
 *   sending{t} --reply ok, undelivered-----------> sent{at, outcome}   stamps nothing, clears nothing
 *   sending{t} --reply refused / unreachable-----> failed{reason}
 *   sending{t} --a reply for a token not t-------> (ignored)
 *
 * `sendState()` is the one reader and `moveSend()` the one writer. The token
 * is what makes a stale completion harmless.
 *
 * ## Two ways to the agent, one send
 *
 * In a browser tab or the Mac app, a send goes to the queue and an agent
 * parked in `wait_for_change` picks it up. In an agent's own panel
 * (`shell/agent-host.ts`) the chat is beside the canvas, and the send goes
 * into it as a message. The machine above is the same for both: the chat
 * taking the message is `delivered`, and the chat refusing it, or saying
 * nothing, is `failed`, with nothing stamped sent. A send the chat did not
 * take is not handed to the queue behind the designer's back: the chat may
 * have it after all, and an agent would then do the work twice.
 *
 * ## A third way: Dezzi starts the agent (roadmap phase 2)
 *
 * With **Send to** set to an installed agent (`agent:cloudcode`), the send
 * asks the editor to start that agent for it (`via: "run"`). Nothing goes on
 * the clipboard: there is no chat to paste into. The server's `started` is
 * read like `delivered` (items stamped with the change id), and a refusal
 * (not installed, the start screen away) stamps nothing and clears nothing.
 * What the run does next comes back on the change (`change-state.ts`) and on
 * the card under the list (`agent-run.ts`).
 */

import { appDisplayName } from "../core/app-name"
import { appScope } from "../core/app-scope"
import { isProjectSourcePath } from "../core/bridge"
import { COPY_REFUSED, copyText } from "../core/clipboard"
import { shortcutText } from "../core/keymap"
import type { ToastMessage } from "../core/toast"
import { recordChatSend, requestAgent } from "../ai/transport"
import type { AgentOutcome, AgentRequest } from "../core/types"
import { canSendToChat, hostName, inAgentPanel, sendToChat, type ChatSend } from "../shell/agent-host"
import { removeNotesStep } from "./actions"
import { agentConnected, agentConnection, agentName, agentOptions, agentProjectGroups, agentProjects, agentsListed, installedAgents, mcpAgentSeen, type AgentConfigChoice, type AgentConfigOption } from "./agent-run"
import { changeInfo, knownRuns, onChangeStates, rowFinished, rowInLiveRun, rowOpen, rowSettled, seedRun, trackSent, type RunSentItem } from "./change-state"
import { editNoteText } from "./edit-words"
import { edits, markEditsSent, removeEdit } from "./journal"
import { buildAnnotationBrief, outboxId, outboxItems, outboxSummary } from "./output"
import { annotationSettings, annotationsAt, markNotesSent, notesPageKey, removeAnnotations, restoreAnnotation } from "./store"
import { AGENT_POLICIES, type AgentPolicy, type AnnotationRecord, type OutboxItem, type SendMode, type SendTarget } from "./types"

type Toast = (message: ToastMessage, kind?: "info" | "error") => void

/**
 * What "Send to agent" opens the agent's new session with, ahead of the brief.
 *
 * A send starts a fresh chat rather than landing in whatever conversation the
 * agent happens to be in, and `/goal` makes that session keep going until
 * every item is done instead of stopping after the first.
 */
const SESSION_PROMPT_PREFIX = "/goal get those done: "

/** The new session's first message: the prefix, then the brief verbatim. */
export function sessionPrompt(brief: string): string {
  return `${SESSION_PROMPT_PREFIX}${brief}`
}

/**
 * What a send says in the agent's chat: one line of ask, then the brief.
 *
 * It is posted as the designer's own message, where they will read it back,
 * so it is a sentence they could have typed and not a command for one agent:
 * `/goal` means something in one harness and is noise in the rest.
 */
export function chatPrompt(brief: string, resolveNote: string | null = null): string {
  const message = `Make these changes from Dezzi:\n\n${brief}`
  // The server's own words, after a rule, so the agent in the chat can tell
  // Dezzi it is done and the row can say so.
  return resolveNote ? `${message}\n\n---\n\n${resolveNote}` : message
}

/**
 * What the next brief carries: every item the agent has not answered. An
 * unsent item, and (marked "Sent before") one still sent or working. An item
 * that is done or rejected stays on the list as a receipt and is left out,
 * and so is one a run Dezzi started is still on: that run answers it.
 */
export function briefItems(items: OutboxItem[] = outboxItems()): OutboxItem[] {
  return items.filter((item) => !rowSettled(item) && !rowInLiveRun(item))
}

/** Each item's number in a brief built from `items`: the `N` of its `### N.`. */
function briefNumbers(items: OutboxItem[]): Map<string, number> {
  return new Map(items.map((item, index) => [outboxId(item), index + 1]))
}

/** The catalog id in an `agent:` target, or null for a chat target. */
export function targetAgent(target: SendTarget): string | null {
  return target.startsWith("agent:") ? target.slice("agent:".length) || null : null
}

/**
 * Which agent connection handles sends: the host agent's panel (`panel`), a
 * local harness agent Dezzi starts (`agent:<id>`), or an external agent over
 * MCP (`mcp`).
 *
 * The designer's pick when valid (a picked local agent stays selected while
 * installed on this Mac — connected or disconnected — so the panel can offer
 * Connect right beside it rather than jumping away). Unpicked:
 *
 *   beside a chat that can post ---------------------> panel
 *   a connected local harness agent -----------------> the first one
 *   an agent attached over MCP during this page load -> mcp
 *   inside an agent panel that cannot post ----------> panel
 *   none of these -----------------------------------> mcp
 */
export function sendTarget(): SendTarget {
  const picked = annotationSettings().sendTarget
  if (picked === "panel" && inAgentPanel()) return "panel"
  if (picked === "mcp") return "mcp"
  const agent = typeof picked === "string" ? targetAgent(picked as SendTarget) : null
  if (agent) {
    if (!agentsListed()) return picked as SendTarget
    const conn = agentConnection(agent)
    if (conn) {
      if (conn.state === "connected" || conn.state === "off") return picked as SendTarget
    } else if (installedAgents().some((entry) => entry.id === agent)) {
      return picked as SendTarget
    }
  }
  if (canSendToChat()) return "panel"
  const first = installedAgents()[0]
  if (first) return `agent:${first.id}`
  if (mcpAgentSeen()) return "mcp"
  if (inAgentPanel()) return "panel"
  return "mcp"
}

/**
 * How each send initiates: keep going in the same conversation (`current`) or
 * start a new chat (`new`).
 *
 * Unpicked: inside a host agent panel the chat sits right beside the canvas,
 * so sends stay in that chat; for a local harness agent or external MCP, each
 * send starts a new chat.
 */
export function sendMode(target: SendTarget = sendTarget()): SendMode {
  const picked = annotationSettings().sendMode
  if (picked === "current" || picked === "new") return picked
  return target === "panel" && canSendToChat() ? "current" : "new"
}

/** What a started agent may do, as the setting says it, read defensively. */
export function agentPolicy(): AgentPolicy {
  const stored = annotationSettings().agentPolicy
  return AGENT_POLICIES.some((policy) => policy.id === stored) ? stored : "edits"
}

/** Storage key for the chosen workspace project of this app and agent. */
export function agentProjectKey(agentId: string): string {
  return `${appScope()}:${agentId}`
}

/** Active workspace project id for local agent `agentId`, or null when the harness offers none. */
export function agentProject(agentId: string): string | null {
  const list = agentProjects(agentId)
  if (!list.length) return null
  const picked = annotationSettings().agentProjects[agentProjectKey(agentId)]
  if (picked && list.some((entry) => entry.id === picked)) return picked
  return list.find((entry) => entry.isDefault)?.id ?? list[0].id
}

/** Storage key for the chosen section/group of this app, agent, and project. */
export function agentGroupKey(agentId: string, projectId: string): string {
  return `${appScope()}:${agentId}:${projectId}`
}

/** Active section/group id for local agent `agentId` and `projectId`, or null when none is chosen or available. */
export function agentGroup(agentId: string, projectId: string | null): string | null {
  if (!agentId || !projectId) return null
  const groups = agentProjectGroups(agentId, projectId)
  if (!groups.length) return null
  const picked = annotationSettings().agentGroups[agentGroupKey(agentId, projectId)]
  if (picked && groups.some((entry) => entry.id === picked)) return picked
  return null
}

/** Choices available for one ACP config option, accounting for per-model effort variants. */
export function optionChoicesFor(agentId: string, option: AgentConfigOption): readonly AgentConfigChoice[] {
  if (option.variantsByModel) {
    const modelOpt = agentOptions(agentId).find((entry) => entry.category === "model" || entry.id === "model")
    const stored = annotationSettings().agentConfig[agentId] ?? {}
    const activeModel =
      modelOpt && typeof stored[modelOpt.id] === "string" && modelOpt.options?.some((c) => c.value === stored[modelOpt.id])
        ? (stored[modelOpt.id] as string)
        : typeof modelOpt?.currentValue === "string"
          ? modelOpt.currentValue
          : ""
    return option.variantsByModel[activeModel] ?? []
  }
  return option.options ?? []
}

/** Effective UI value for one ACP config option of `agentId`. */
export function agentOptionValue(agentId: string, option: AgentConfigOption): string | boolean {
  const stored = annotationSettings().agentConfig[agentId] ?? {}
  const picked = stored[option.id]
  if (option.type === "boolean") {
    return typeof picked === "boolean" ? picked : option.currentValue === true
  }
  const choices = optionChoicesFor(agentId, option)
  if (option.variantsByModel) {
    if (picked === "") return ""
    if (typeof picked === "string" && choices.some((c) => c.value === picked)) return picked
    if (typeof option.currentValue === "string" && choices.some((c) => c.value === option.currentValue)) return option.currentValue
    return ""
  }
  if (typeof picked === "string" && choices.some((c) => c.value === picked)) return picked
  if (typeof option.currentValue === "string" && choices.some((c) => c.value === option.currentValue)) return option.currentValue
  return choices[0]?.value ?? ""
}

/** Active ACP config overrides to send for `agentId`, filtered to valid advertised options. */
function agentConfigValues(agentId: string): Record<string, string | boolean> {
  const list = agentOptions(agentId)
  const stored = annotationSettings().agentConfig[agentId]
  if (!list.length || !stored) return {}
  const out: Record<string, string | boolean> = {}
  for (const opt of list) {
    if (!(opt.id in stored)) continue
    const picked = stored[opt.id]
    if (opt.type === "boolean") {
      if (typeof picked === "boolean") out[opt.id] = picked
      continue
    }
    const choices = optionChoicesFor(agentId, opt)
    if (opt.variantsByModel) {
      if (picked === "" || (typeof picked === "string" && choices.some((c) => c.value === picked))) {
        out[opt.id] = picked
      }
      continue
    }
    if (typeof picked === "string" && choices.some((c) => c.value === picked)) {
      out[opt.id] = picked
    }
  }
  return out
}

/** Who a send goes to, as tooltips and receipts name it. */
export function targetName(target: SendTarget = sendTarget()): string {
  const agent = targetAgent(target)
  if (agent) return agentConnection(agent)?.name ?? agentName(agent) ?? "your agent"
  if (target === "panel") return hostName() ?? "your agent"
  return "your agent"
}

/** Primary annotation CTA label, reflecting how each send initiates. */
export function sendActionLabel(mode: SendMode = sendMode()): string {
  return mode === "new" ? "Start new chat" : "Send to chat"
}

/** Full description for tooltips and assistive tech on the primary Send CTA. */
export function sendTooltip(
  count: number,
  chord: string,
  target: SendTarget = sendTarget(),
  mode: SendMode = sendMode(target)
): string {
  const destination = target === "mcp" ? "your agent via MCP" : targetName(target)
  const chat = mode === "new" ? "in a new chat" : "in the same chat"
  const said = count > 0 ? `, ${count} to send` : ""
  return `Send every note and edit to ${destination} ${chat}${said}${chord ? ` (${chord})` : ""}`
}

/** Quiet hint inside the note composer, reflecting the active send mode. */
export function composerSendHint(chord: string, mode: SendMode = sendMode()): string {
  return mode === "new" ? `${chord} start new chat` : `${chord} send to chat`
}

/**
 * What the designer is told when the chat did not take a send.
 *
 * A refused new chat names the other mode, because an agent can refuse the
 * one and take the other: Antigravity starts a chat only from a conversation
 * that is in a project, and posts in the current one from any.
 */
function chatRefusal(result: Extract<ChatSend, { ok: false }>, asked: SendMode): string {
  if (result.reason === "timeout") return "The agent didn’t answer. Check the chat for your message before you send again."
  if (result.reason === "gesture") return "The chat needs a click in this panel first. Click the canvas, then send again."
  if (asked === "new") {
    return "The agent didn’t start a new chat, so nothing was sent. Choose Same chat under Each send, or copy the brief and paste it into the chat."
  }
  return "The agent didn’t take the message, so nothing was sent. Copy the brief and paste it into the chat."
}

/** What the designer is told when the chat took it, by where it was asked to go and where it went. */
function chatReceipt(asked: SendMode, landed: SendMode): string {
  if (landed === "new") return "Sent to a new chat."
  // An agent with no way to start a chat from its panel puts the message in
  // the one it is in, which is still a delivery and has to be called what it is.
  return asked === "new" ? "Sent to the same chat. This agent can’t start a new one from the panel." : "Sent to the same chat."
}

/**
 * What the designer is told in an agent's panel that could not post the send.
 *
 * The chat is beside the canvas and the panel may not write in it: in
 * Antigravity that is a panel opened before the conversation has started. The
 * queue has the send, but no agent in such a window is waiting on the queue,
 * so "queued" alone leaves the designer watching a chat where nothing
 * happens. What they can do is paste, so that is what this says.
 */
function unpostedReceipt(copied: boolean): string {
  return copied
    ? "This panel can’t post in your agent’s chat, so the brief is on the clipboard. Paste it into the chat."
    : "This panel can’t post in your agent’s chat. Press Copy, then paste the brief into the chat."
}


/**
 * The files the agent should open first, filtered through `isProjectSourcePath`
 * so a compiled chunk never reaches it as a path to go and edit.
 */
function filesInOutbox(items: OutboxItem[]): string[] {
  const files = new Set<string>()
  for (const item of items) {
    const path = item.type === "note" ? item.note.target?.filePath : item.edit.target?.filePath
    if (path && isProjectSourcePath(path)) files.add(path)
  }
  return [...files]
}

/**
 * Empty the handed-over items when the setting says a handover is the end of
 * them. Called only once a copy has RESOLVED or a send reached the queue, so a
 * refused clipboard or an undelivered send can never cost the list — and only
 * with the items the brief carried, so anything added since stays.
 *
 * Notes leave as one step on the undo timeline, so Cmd+Z brings them back.
 * Edits leave like a dismissed row (`removeEdit`): their previews stay on the
 * page, and the brief that described them is with the agent. `page` is the
 * page the brief was built on (`notesPageKey`), captured before the wait, so a
 * route change while the answer was out still clears the page that was handed
 * over.
 */
function clearIfAsked(items: OutboxItem[], page: string): void {
  if (!annotationSettings().clearOnCopy) return
  removeNotesStep(items.filter((item) => item.type === "note").map(outboxId), page)
  for (const item of items) if (item.type === "edit") removeEdit(item.edit.id)
}

/**
 * Copy the whole session as one brief.
 *
 * `copyText` is called synchronously inside the caller's click or key task,
 * before anything awaits: both of its routes need the transient activation the
 * gesture carries. Returns false when there was nothing to copy, so a caller
 * raises its tick only for a real copy. The toast waits for the answer, a
 * microtask or more later, so a refusal never follows a "Copied" it
 * contradicts; a refusal also comes back through `onRefused`.
 */
export function copyHandover(toast: Toast, onRefused?: () => void): boolean {
  const listed = outboxItems()
  const items = briefItems(listed)
  const page = notesPageKey()
  if (!items.length) {
    toast(listed.length ? "Nothing to copy. Your agent answered every item." : "Nothing to copy. Pin a note or make an edit first.")
    return false
  }
  const summary = outboxSummary(items)
  void copyText(buildAnnotationBrief(items)).then((copied) => {
    if (!copied) {
      onRefused?.()
      toast(COPY_REFUSED, "error")
      return
    }
    toast(`Copied ${summary}`)
    clearIfAsked(items, page)
  })
  return true
}

/** Is there anything to send? Every note and every edit goes to the agent. */
export function needsAgent(items: OutboxItem[] = outboxItems()): boolean {
  return items.length > 0
}

/**
 * Is there anything a send would add? With every item already sent, a second
 * press would hand the agent the same work again as if it were new. A row
 * whose run stopped or was undone is work again (`rowOpen`).
 */
export function hasUnsent(items: OutboxItem[] = outboxItems()): boolean {
  return items.some(rowOpen)
}

/** How many rows a send would add (`hasUnsent`, counted): the number on Send. */
export function unsentCount(items: OutboxItem[] = outboxItems()): number {
  return items.filter(rowOpen).length
}

/**
 * Is the active connection ready to receive a send?
 *
 * One authoritative answer read by the Agent section status mark, the Send
 * button, the ⌘↵ command, the composer hint and Send on save, so no two
 * surfaces can disagree about whether an agent is connected.
 */
export function sendReachable(target: SendTarget = sendTarget()): boolean {
  const agent = targetAgent(target)
  if (agent) return agentConnected(agent)
  if (target === "panel") return inAgentPanel()
  return mcpAgentSeen()
}

/**
 * THE one answer to "can a send go now?", read by the Send to agent button,
 * the ⌘↵ command (`notes.send`) and the composer's hint, so the three cannot
 * disagree. Someone to send to, no send already out, and something new on the
 * list. `adding` is the composer's case: the note being typed is new work the
 * moment it is saved, so the list need not hold any yet.
 */
export function canSend(options: { adding?: boolean } = {}): boolean {
  return sendReachable() && send.kind !== "sending" && (options.adding === true || hasUnsent())
}

/**
 * A press of Send to agent, from wherever it came: the button, ⌘↵, a toast's
 * **Send**. Refuses exactly as the button does (`canSend`), and sends exactly
 * as it does (`handOver`), synchronously up to the first wait so a clipboard
 * write still has the press's activation. Null when nothing was sent.
 */
export function sendNow(options: { apiBase: string; toast: Toast }): Promise<HandoverResult> | null {
  if (!canSend()) return null
  return handOver(options)
}

/**
 * The composer saved a note: with **Send all when a note is saved** on, it goes
 * now, as a press of Send to agent would (`sendNow`, so the same refusals, the
 * same receipts, the same count). Silent when nothing can go: with nobody to
 * send to Send is not offered, so the note stays open on the list, which is
 * what a person who could not press Send would have. Null when nothing was sent.
 */
export function sendSavedNote(options: { apiBase: string; toast: Toast }): Promise<HandoverResult> | null {
  if (!annotationSettings().sendOnSave) return null
  return sendNow(options)
}

/** What ⌘↵ says when there is nobody to send to. */
export function noAgentMessage(): string {
  const copy = shortcutText("notes.copy")
  return `Nothing sent: no agent is connected. Press ${copy} to copy the notes, then paste them into your agent’s chat.`
}

/** Has the composer already said `noAgentMessage` on this page? */
let toldNoAgent = false

/**
 * A send asked for by a key or another surface rather than by the button:
 * ⌘↵ (`notes.send`), the composer's ⌘↵ after it saved its note, a toast's
 * **Send** (`dezzi:send-request`). It sends exactly as the button does
 * (`sendNow`); what it adds is words for a press the button could not have
 * taken, because a disabled or absent button explains itself and a key does
 * not.
 *
 *   can send ----------------------------> the send, with the button's own toasts
 *   a send is out -----------------------> nothing (the button says Sending…)
 *   nobody to send to -------------------> `noAgentMessage`; from the composer once per page,
 *                                          since the note it saved is the answer to the press
 *   nothing new on the list -------------> the button's own words, as a toast
 */
export function requestSend(options: { apiBase: string; toast: Toast; fromComposer?: boolean }): Promise<HandoverResult> | null {
  const sending = sendNow(options)
  if (sending) return sending
  if (send.kind === "sending") return null
  if (sendReachable()) {
    toldNoAgent = false
  }
  if (!sendReachable()) {
    if (options.fromComposer && toldNoAgent) return null
    if (options.fromComposer) toldNoAgent = true
    options.toast(noAgentMessage())
    return null
  }
  options.toast(nothingToSend())
  return null
}

/**
 * Why a press sent nothing, in the button's words: everything on the list went
 * already, or the list is empty and says how to fill it. One owner, so a send
 * refused from `handOver` itself reads as the button's refusal does.
 */
function nothingToSend(items: OutboxItem[] = outboxItems()): string {
  return needsAgent(items) ? "Nothing new to send." : "Nothing to send. Pin a note or make an edit first."
}

/** What an item asks for, to tell whether it changed while a send was out. */
function itemWords(item: OutboxItem): string {
  return item.type === "note" ? `note:${item.note.comment}` : `edit:${item.edit.property}:${item.edit.to}`
}

/* ---------- the send machine (transition table in the header) ---------- */

type SendState =
  | { kind: "idle" }
  | { kind: "sending"; token: number; itemIds: string[] }
  | { kind: "sent"; at: string; outcome: AgentOutcome; changeId: string | null }
  | { kind: "failed"; reason: string }

let send: SendState = { kind: "idle" }
let tokens = 0
const sendListeners = new Set<() => void>()

export function sendState(): SendState {
  return send
}

export function onSendChange(listener: () => void): () => void {
  sendListeners.add(listener)
  return () => sendListeners.delete(listener)
}

function moveSend(next: SendState): void {
  send = next
  for (const listener of [...sendListeners]) {
    try {
      listener()
    } catch (error) {
      console.warn("[dezzi] send listener failed", error)
    }
  }
}

/** Short plain summary of one outbox item, capped at 120 chars, for the run session UI. */
function itemSummaryText(item: OutboxItem): string {
  const raw = item.type === "note" ? item.note.comment : editNoteText(item.edit)
  const flat = raw.replace(/\s+/g, " ").trim()
  if (!flat) return item.type === "note" ? "Note" : "Edit"
  return flat.length > 120 ? `${flat.slice(0, 119).trimEnd()}…` : flat
}

interface LastSendSnapshot {
  request: AgentRequest
  brief: string
  itemIds: string[]
  words: Map<string, string>
  numbers: Map<string, number>
  page: string
  sentItems: RunSentItem[]
}

let lastSent: LastSendSnapshot | null = null
const clearedRunNotes = new Map<string, { page: string; notes: Array<{ note: AnnotationRecord; index: number }> }>()
let watchingClearedRuns = false

function watchClearedRuns(): void {
  if (watchingClearedRuns) return
  watchingClearedRuns = true
  onChangeStates(() => {
    if (!clearedRunNotes.size) return
    for (const [changeId, saved] of [...clearedRunNotes]) {
      const run = changeInfo(changeId)?.run
      if (!run) continue
      const abnormalDone = run.state === "done" && Boolean(run.errorCode || run.message)
      if (run.state === "done" && !abnormalDone) {
        clearedRunNotes.delete(changeId)
        continue
      }
      if (run.state === "failed" || run.state === "needs-sign-in" || run.state === "stopped" || abnormalDone) {
        clearedRunNotes.delete(changeId)
        for (const { note, index } of saved.notes) {
          restoreAnnotation(note, index, saved.page)
        }
      }
    }
  })
}

/** Test seam: back to idle, so a reply still in flight is stale. */
export function resetSendForTest(): void {
  send = { kind: "idle" }
  toldNoAgent = false
  lastSent = null
  clearedRunNotes.clear()
}

/** What one press of "Send to agent" came to. */
export interface HandoverResult {
  /** The brief went to the agent route. False when nothing was sent. */
  sent: boolean
  ok: boolean
  /** Where it went; null when nothing was sent or the route refused. */
  outcome: AgentOutcome | null
  changeId: string | null
  /** The items the brief carried. */
  itemIds: string[]
  /** A reply that arrived after the send it answered was superseded. */
  stale: boolean
}

/**
 * Stamps what a send carried, and clears it when the setting asks.
 *
 * Only what still reads as it did in the brief: a note rewritten or an edit
 * nudged while the send was out is a request the agent has not seen, so it
 * stays unsent and stays on the list. Notes are re-read from the page the
 * brief was built on, not the page on screen now; edits live in one journal
 * for the whole document.
 */
function stampSent(
  words: Map<string, string>,
  numbers: Map<string, number>,
  page: string,
  at: string,
  changeId: string | null
): void {
  const current: OutboxItem[] = [
    ...annotationsAt(page).map((note): OutboxItem => ({ type: "note", at: 0, note })),
    ...edits().map((edit): OutboxItem => ({ type: "edit", at: 0, edit })),
  ]
  /*
   * A finished row (Done, Adapted) leaves on the next send that reaches an
   * agent: it is a receipt the designer has seen, and the new send is the
   * moment the list turns to new work. Taken off like a sent row's ✕, so the
   * page keeps what the code gives and no old value is written back.
   */
  const finished = current.filter((item) => !words.has(outboxId(item)) && rowFinished(item))
  const carried = current.filter((item) => words.get(outboxId(item)) === itemWords(item))
  const carriedIds = carried.map(outboxId)
  markNotesSent(carriedIds, at, changeId, page, numbers)
  markEditsSent(carriedIds, at, changeId, numbers)
  removeAnnotations(finished.filter((item) => item.type === "note").map(outboxId), page)
  for (const item of finished) if (item.type === "edit") removeEdit(item.edit.id)
  if (changeId && annotationSettings().clearOnCopy) {
    const carriedSet = new Set(carriedIds)
    const snapshot = annotationsAt(page)
      .map((note, index) => ({ note, index }))
      .filter(({ note }) => carriedSet.has(note.id))
    if (snapshot.length) {
      clearedRunNotes.set(changeId, { page, notes: snapshot })
      watchClearedRuns()
    }
  }
  clearIfAsked(carried, page)
  trackSent(changeId)
}

async function executeSend(
  options: { apiBase: string; toast: Toast },
  snapshot: LastSendSnapshot
): Promise<HandoverResult> {
  const { apiBase, toast } = options
  const nothing: HandoverResult = { sent: false, ok: true, outcome: null, changeId: null, itemIds: [], stale: false }
  const { request, brief, itemIds, words, numbers, page, sentItems } = snapshot
  // Read once, at the press: the setting and the panel can both change while
  // the send is out, and a send goes where it was aimed.
  const target = sendTarget()
  const mode = sendMode(target)
  const throughChat = target === "panel" && canSendToChat()
  tokens += 1
  const token = tokens
  moveSend({ kind: "sending", token, itemIds })

  const superseded = (): boolean => {
    const now = sendState()
    return now.kind !== "sending" || now.token !== token
  }

  // Transition the send FSM before firing any toast so a throwing toast UI can
  // never wedge `send` in `"sending"`, trigger a second toast, or clobber the result.
  let notice: [ToastMessage] | [ToastMessage, "info" | "error"] | null = null
  let finalResult: HandoverResult
  try {
    const agentId = targetAgent(target)
    if (agentId) {
      const project = agentProject(agentId)
      const group = agentGroup(agentId, project)
      const projectEntry = project ? (agentProjects(agentId).find((entry) => entry.id === project) ?? null) : null
      const projectName = projectEntry?.name ?? null
      const groupName = group ? (projectEntry?.groups.find((entry) => entry.id === group)?.name ?? null) : null
      const agentConfig = agentConfigValues(agentId)
      const response = await requestAgent(apiBase, {
        ...request,
        via: "run",
        agentId,
        policy: agentPolicy(),
        session: mode,
        ...(project && project !== "current" ? { project } : {}),
        ...(group ? { group } : {}),
        ...(Object.keys(agentConfig).length ? { agentConfig } : {}),
      })
      const started = response.ok && response.outcome === "started"
      const changeId = started ? (response.changeId ?? null) : null
      const result: HandoverResult = {
        sent: true,
        ok: started,
        outcome: started ? "started" : null,
        changeId,
        itemIds,
        stale: false,
      }
      if (superseded()) return { ...result, stale: true }
      if (!started) {
        const reason = response.ok
          ? "This editor can’t start an agent yet. The brief is saved to the handoff file. Update Dezzi, then send again."
          : response.message
        moveSend({ kind: "failed", reason })
        notice = [reason, "error"]
        finalResult = result
      } else {
        const at = new Date().toISOString()
        if (changeId && response.runId) {
          const priorSessionKey =
            mode === "current"
              ? (knownRuns().find((entry) => entry.run.agentId === agentId && Boolean(entry.run.sessionKey))?.run.sessionKey ?? null)
              : null
          seedRun(changeId, {
            id: response.runId,
            agentId,
            agentName: agentName(agentId) ?? "Your agent",
            projectName,
            groupName,
            sessionKey: priorSessionKey,
            sentItems,
          })
        }
        stampSent(words, numbers, page, at, changeId)
        moveSend({ kind: "sent", at, outcome: "started", changeId })
        notice = [response.message]
        finalResult = result
      }
    } else if (throughChat) {
      const record = await recordChatSend(apiBase, request)
      if (superseded()) return { ...nothing, sent: false, stale: true }
      const sent = await sendToChat(chatPrompt(brief, record.resolveNote), mode)
      const changeId = sent.ok ? record.changeId : null
      const result: HandoverResult = { sent: true, ok: sent.ok, outcome: sent.ok ? "delivered" : null, changeId, itemIds, stale: false }
      if (superseded()) return { ...result, stale: true }
      if (!sent.ok) {
        const reason = chatRefusal(sent, mode)
        moveSend({ kind: "failed", reason })
        notice = [reason, "error"]
        finalResult = result
      } else {
        const at = new Date().toISOString()
        stampSent(words, numbers, page, at, changeId)
        moveSend({ kind: "sent", at, outcome: "delivered", changeId })
        notice = [chatReceipt(mode, sent.target)]
        finalResult = result
      }
    } else {
      const newSession = mode === "new"
      const unposted = target === "panel" && inAgentPanel()
      const copy = copyText(unposted ? chatPrompt(brief) : newSession ? sessionPrompt(brief) : brief)

      const response = await requestAgent(apiBase, newSession ? { ...request, sessionPrompt: sessionPrompt(brief) } : request)
      const copied = await copy
      const outcome = response.ok ? (response.outcome ?? "queued") : null
      const changeId = response.changeId ?? null
      const result: HandoverResult = { sent: true, ok: response.ok, outcome, changeId, itemIds, stale: false }
      if (superseded()) return { ...result, stale: true }

      const message =
        unposted && outcome === "queued"
          ? unpostedReceipt(copied)
          : copied
            ? `${response.message.replace(/\.?\s*$/, ".")} Also copied to the clipboard.`
            : response.message
      if (!outcome) {
        moveSend({ kind: "failed", reason: response.message })
        notice = [message, "error"]
        finalResult = result
      } else {
        const at = new Date().toISOString()
        if (outcome !== "undelivered") stampSent(words, numbers, page, at, changeId)
        moveSend({ kind: "sent", at, outcome, changeId })
        notice = [message, "info"]
        finalResult = result
      }
    }
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : "Could not send notes to the agent."
    const stale = superseded()
    if (!stale) {
      moveSend({ kind: "failed", reason })
      notice = [reason, "error"]
    }
    finalResult = { sent: false, ok: false, outcome: null, changeId: null, itemIds, stale }
  }
  if (notice) {
    if (notice.length === 2) toast(notice[0], notice[1])
    else toast(notice[0])
  }
  return finalResult
}

/**
 * Send the whole session to the agent: into its chat from its own panel, else
 * to the queue with the same prompt on the clipboard.
 */
export async function handOver(options: { apiBase: string; toast: Toast }): Promise<HandoverResult> {
  const nothing: HandoverResult = { sent: false, ok: true, outcome: null, changeId: null, itemIds: [], stale: false }
  if (send.kind === "sending") return nothing
  const items = briefItems()
  // The page these notes are filed under. The reply can land after a router's
  // `pushState` moved the document, and the notes to stamp are this page's.
  const page = notesPageKey()
  if (!needsAgent(items)) {
    options.toast(nothingToSend(items))
    return nothing
  }
  const detail = annotationSettings().outputDetail
  const brief = buildAnnotationBrief(items, detail === "compact" ? "standard" : detail)
  const itemIds = items.map(outboxId)
  const numbers = briefNumbers(items)
  // What each item said when the brief was built. An edit record is mutated
  // in place by a collapse, so its words are copied now, not read later.
  const words = new Map(items.map((item) => [outboxId(item), itemWords(item)]))
  const sentItems: RunSentItem[] = items.map((item) => ({
    id: outboxId(item),
    kind: item.type,
    text: itemSummaryText(item),
  }))
  const request: AgentRequest = {
    // The outbox IS the request; this line is the subject, not the ask.
    prompt: `${outboxSummary(items)} from Dezzi`,
    brief,
    origin: "prompts",
    files: filesInOutbox(items),
    items: sentItems,
    selection: null,
    ancestry: [],
    url: window.location.href,
    app: appDisplayName(),
  }
  const snapshot: LastSendSnapshot = { request, brief, itemIds, words, numbers, page, sentItems }
  lastSent = snapshot
  return executeSend(options, snapshot)
}

/**
 * Retry a failed or stopped send immediately, even if `clearOnCopy` already
 * emptied the outbox after the first send.
 */
export async function retryLastSend(options: { apiBase: string; toast: Toast }): Promise<HandoverResult | null> {
  if (send.kind === "sending") return null
  if (hasUnsent()) return handOver(options)
  if (!lastSent) return null
  return executeSend(options, lastSent)
}
