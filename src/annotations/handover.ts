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
 * ## A third way: DesignLayer starts the agent (roadmap phase 2)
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
import { isProjectSourcePath } from "../core/bridge"
import { COPY_REFUSED, copyText } from "../core/clipboard"
import { shortcutText } from "../core/keymap"
import type { ToastMessage } from "../core/toast"
import { recordChatSend, requestAgent } from "../ai/transport"
import type { AgentOutcome, AgentRequest } from "../core/types"
import { canSendToChat, inAgentPanel, sendToChat, type ChatSend } from "../shell/agent-host"
import { removeNotesStep } from "./actions"
import { agentName, agentsListed, installedAgents, mcpAgentSeen } from "./agent-run"
import { rowFinished, rowInLiveRun, rowOpen, rowSettled, seedRun, trackSent } from "./change-state"
import { edits, markEditsSent, removeEdit } from "./journal"
import { buildAnnotationBrief, outboxId, outboxItems, outboxSummary } from "./output"
import { annotationSettings, annotationsAt, markNotesSent, notesPageKey, removeAnnotations } from "./store"
import { AGENT_POLICIES, type AgentPolicy, type OutboxItem, type SendTarget } from "./types"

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
  const message = `Make these changes from DesignLayer:\n\n${brief}`
  // The server's own words, after a rule, so the agent in the chat can tell
  // DesignLayer it is done and the row can say so.
  return resolveNote ? `${message}\n\n---\n\n${resolveNote}` : message
}

/**
 * What the next brief carries: every item the agent has not answered. An
 * unsent item, and (marked "Sent before") one still sent or working. An item
 * that is done or rejected stays on the list as a receipt and is left out,
 * and so is one a run DesignLayer started is still on: that run answers it.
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
 * Where the next send goes: the chat the agent is in, a new one, or an
 * installed agent DesignLayer starts.
 *
 * The designer's pick when there is one, and an agent pick only while that
 * agent is installed (before the first answer about installed agents, the
 * pick is taken on trust; the server refuses an agent that is gone). Unpicked:
 *
 *   beside a chat that can post ---------------------> Current chat
 *   an agent attached over MCP during this page load -> New chat (what a send to a waiting agent asks for)
 *   an installed agent --------------------------------> the first one
 *   none of these -------------------------------------> New chat
 */
export function sendTarget(): SendTarget {
  const picked = annotationSettings().sendTarget
  if (picked === "current" || picked === "new") return picked
  const agent = typeof picked === "string" ? targetAgent(picked as SendTarget) : null
  if (agent && (!agentsListed() || agentName(agent))) return picked as SendTarget
  if (canSendToChat()) return "current"
  if (mcpAgentSeen()) return "new"
  const first = installedAgents()[0]
  return first ? `agent:${first.id}` : "new"
}

/** What a started agent may do, as the setting says it, read defensively. */
export function agentPolicy(): AgentPolicy {
  const stored = annotationSettings().agentPolicy
  return AGENT_POLICIES.some((policy) => policy.id === stored) ? stored : "edits"
}

/** Who a send goes to, as the button's tooltip names it. */
export function targetName(target: SendTarget = sendTarget()): string {
  const agent = targetAgent(target)
  return agent ? (agentName(agent) ?? "your agent") : "your agent"
}

/**
 * What the designer is told when the chat did not take a send.
 *
 * A refused new chat names the other target, because an agent can refuse the
 * one and take the other: Antigravity starts a chat only from a conversation
 * that is in a project, and posts in the current one from any.
 */
function chatRefusal(result: Extract<ChatSend, { ok: false }>, asked: SendTarget): string {
  if (result.reason === "timeout") return "The agent didn’t answer. Check the chat for your message before you send again."
  if (result.reason === "gesture") return "The chat needs a click in this panel first. Click the canvas, then send again."
  if (asked === "new") {
    return "The agent didn’t start a new chat, so nothing was sent. Choose Current chat under Send to, or copy the brief and paste it into the chat."
  }
  return "The agent didn’t take the message, so nothing was sent. Copy the brief and paste it into the chat."
}

/** What the designer is told when the chat took it, by where it was asked to go and where it went. */
function chatReceipt(asked: SendTarget, landed: SendTarget): string {
  if (landed === "new") return "Sent to a new chat."
  // An agent with no way to start a chat from its panel puts the message in
  // the one it is in, which is still a delivery and has to be called what it is.
  return asked === "new" ? "Sent to the current chat. This agent can’t start a new one from the panel." : "Sent to the current chat."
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
 * Is there anyone to send to? An agent that attached over MCP during this
 * page load (latched in `agent-run.ts`: one that drops off is still
 * configured, and the queue holds a send until it comes back), the agent
 * whose panel this editor is in (the send goes into its chat, or says to
 * paste it there), or an installed agent the target names, which DesignLayer
 * starts itself.
 */
export function sendReachable(): boolean {
  const agent = targetAgent(sendTarget())
  return mcpAgentSeen() || inAgentPanel() || Boolean(agent && agentName(agent))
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
 * **Send** (`designlayer:send-request`). It sends exactly as the button does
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
      console.warn("[designlayer] send listener failed", error)
    }
  }
}

/** Test seam: back to idle, so a reply still in flight is stale. */
export function resetSendForTest(): void {
  send = { kind: "idle" }
  toldNoAgent = false
}

/** What one press of "Send to agent" came to. */
interface HandoverResult {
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
  clearIfAsked(carried, page)
  trackSent(changeId)
}

/**
 * Send the whole session to the agent: into its chat from its own panel, else
 * to the queue with the same prompt on the clipboard.
 */
export async function handOver(options: { apiBase: string; toast: Toast }): Promise<HandoverResult> {
  const { apiBase, toast } = options
  const nothing: HandoverResult = { sent: false, ok: true, outcome: null, changeId: null, itemIds: [], stale: false }
  if (send.kind === "sending") return nothing
  const items = briefItems()
  // The page these notes are filed under. The reply can land after a router's
  // `pushState` moved the document, and the notes to stamp are this page's.
  const page = notesPageKey()
  if (!needsAgent(items)) {
    toast(nothingToSend(items))
    return nothing
  }
  const brief = buildAnnotationBrief(items)
  const itemIds = items.map(outboxId)
  const numbers = briefNumbers(items)
  // What each item said when the brief was built. An edit record is mutated
  // in place by a collapse, so its words are copied now, not read later.
  const words = new Map(items.map((item) => [outboxId(item), itemWords(item)]))
  // Read once, at the press: the setting and the panel can both change while
  // the send is out, and a send goes where it was aimed.
  const target = sendTarget()
  const throughChat = canSendToChat()
  tokens += 1
  const token = tokens
  moveSend({ kind: "sending", token, itemIds })

  const request: AgentRequest = {
    // The outbox IS the request; this line is the subject, not the ask.
    prompt: `${outboxSummary(items)} from DesignLayer`,
    brief,
    origin: "prompts",
    files: filesInOutbox(items),
    selection: null,
    ancestry: [],
    url: window.location.href,
    app: appDisplayName(),
  }
  const superseded = (): boolean => {
    const now = sendState()
    return now.kind !== "sending" || now.token !== token
  }

  const agentId = targetAgent(target)
  if (agentId) {
    /*
     * DesignLayer starts the agent. No clipboard: the agent reads the brief
     * from the request, and there is no chat to paste into. The server's own
     * sentence is the receipt, whatever it is.
     */
    const response = await requestAgent(apiBase, { ...request, via: "run", agentId, policy: agentPolicy() })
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
      // An answer that is ok but not a start came from a server that does
      // not know `via: "run"`: it queued the brief, and no agent was started.
      const reason = response.ok
        ? "This editor can’t start an agent yet. The brief is saved to the handoff file. Update DesignLayer, then send again."
        : response.message
      toast(reason, "error")
      moveSend({ kind: "failed", reason })
      return result
    }
    toast(response.message)
    const at = new Date().toISOString()
    if (changeId && response.runId) {
      seedRun(changeId, { id: response.runId, agentId, agentName: agentName(agentId) ?? "Your agent" })
    }
    stampSent(words, numbers, page, at, changeId)
    moveSend({ kind: "sent", at, outcome: "started", changeId })
    return result
  }

  if (throughChat) {
    /*
     * The record first, because it names the change the chat message has to
     * carry for the loop to close. It is a loopback call and gets 1.5 s; past
     * that, or from a server too old to register one, the message goes
     * without an id and the rows say Sent and nothing more.
     */
    const record = await recordChatSend(apiBase, request)
    if (superseded()) return { ...nothing, sent: false, stale: true }
    const sent = await sendToChat(chatPrompt(brief, record.resolveNote), target)
    const changeId = sent.ok ? record.changeId : null
    const result: HandoverResult = { sent: true, ok: sent.ok, outcome: sent.ok ? "delivered" : null, changeId, itemIds, stale: false }
    if (superseded()) return { ...result, stale: true }
    if (!sent.ok) {
      const reason = chatRefusal(sent, target)
      toast(reason, "error")
      moveSend({ kind: "failed", reason })
      return result
    }
    toast(chatReceipt(target, sent.target))
    const at = new Date().toISOString()
    stampSent(words, numbers, page, at, changeId)
    moveSend({ kind: "sent", at, outcome: "delivered", changeId })
    return result
  }

  /*
   * A send to the queue also puts the prompt on the clipboard, so the designer
   * can paste it into a chat in any agent when the queue has nobody reading it.
   * The copy runs HERE, before the first await, because both clipboard routes
   * need the click's transient activation.
   *
   * A new session opens with the session prompt, so that is what is copied
   * and what the waiting agent forwards. A send for the current chat carries
   * no session prompt at all: that absence is how the queue says "do it here".
   *
   * In an agent's panel that cannot post, the paste goes into the chat beside
   * it, so what is copied is what the panel would have posted there.
   */
  const newSession = target === "new"
  const unposted = inAgentPanel()
  const copy = copyText(unposted ? chatPrompt(brief) : newSession ? sessionPrompt(brief) : brief)

  const response = await requestAgent(apiBase, newSession ? { ...request, sessionPrompt: sessionPrompt(brief) } : request)
  const copied = await copy
  const outcome = response.ok ? (response.outcome ?? "queued") : null
  const changeId = response.changeId ?? null
  const result: HandoverResult = { sent: true, ok: response.ok, outcome, changeId, itemIds, stale: false }
  if (superseded()) return { ...result, stale: true }

  // The server's own words, whatever they are. A manufactured "Sent!" over a
  // route that answered with a refusal is the one thing this must never do.
  // The clipboard line is ours, and is only said when the copy landed.
  //
  // One outcome is said in the panel's words: queued, with the chat beside
  // the canvas and nobody waiting on the queue. See `unpostedReceipt`.
  toast(
    unposted && outcome === "queued"
      ? unpostedReceipt(copied)
      : copied
        ? `${response.message.replace(/\.?\s*$/, ".")} Also copied to the clipboard.`
        : response.message,
    response.ok ? "info" : "error"
  )
  if (!outcome) {
    moveSend({ kind: "failed", reason: response.message })
    return result
  }
  const at = new Date().toISOString()
  // Undelivered reached nobody: nothing is stamped "sent" and nothing is
  // cleared, so the list is still there to send once an agent attaches.
  if (outcome !== "undelivered") stampSent(words, numbers, page, at, changeId)
  moveSend({ kind: "sent", at, outcome, changeId })
  return result
}
