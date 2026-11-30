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
 */

import { appDisplayName } from "../core/app-name"
import { isProjectSourcePath } from "../core/bridge"
import { COPY_REFUSED, copyText } from "../core/clipboard"
import type { ToastMessage } from "../core/toast"
import { recordChatSend, requestAgent } from "../ai/transport"
import type { AgentOutcome, AgentRequest } from "../core/types"
import { plural } from "../core/format"
import { canSendToChat, inAgentPanel, sendToChat, type ChatSend } from "../shell/agent-host"
import { removeNotesStep } from "./actions"
import { edits, markEditsSent, removeEdit } from "./journal"
import { buildAnnotationBrief, outboxId, outboxItems } from "./output"
import { annotationSettings, annotationsAt, markNotesSent, notesPageKey } from "./store"
import type { OutboxItem, SendTarget } from "./types"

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
export function chatPrompt(brief: string): string {
  return `Make these changes from DesignLayer:\n\n${brief}`
}

/**
 * Where the next send goes: the chat the agent is in, or a new one.
 *
 * The designer's pick when there is one. Unpicked, it follows where the editor
 * is: beside a chat, into that chat; in a window of its own, a new session,
 * which is what a send to a waiting agent has always asked for.
 */
export function sendTarget(): SendTarget {
  const picked = annotationSettings().sendTarget
  if (picked === "current" || picked === "new") return picked
  return canSendToChat() ? "current" : "new"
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

/** "3 notes and 2 edits", with whichever half is zero left out. */
function outboxSummary(items: OutboxItem[]): string {
  const notes = items.filter((item) => item.type === "note").length
  const edits = items.length - notes
  return [
    notes ? plural(notes, "note") : null,
    edits ? plural(edits, "edit") : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" and ")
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
  const items = outboxItems()
  const page = notesPageKey()
  if (!items.length) {
    toast("Nothing to copy. Pin a note or make an edit first.")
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

/** Has a send that reached the queue already carried this item? */
function wasSent(item: OutboxItem): boolean {
  return Boolean(item.type === "note" ? item.note.sentAt : item.edit.sentAt)
}

/**
 * Is there anything a send would add? With every item already sent, a second
 * press would hand the agent the same work again as if it were new.
 */
export function hasUnsent(items: OutboxItem[] = outboxItems()): boolean {
  return items.some((item) => !wasSent(item))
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
function stampSent(words: Map<string, string>, page: string, at: string, changeId: string | null): void {
  const current: OutboxItem[] = [
    ...annotationsAt(page).map((note): OutboxItem => ({ type: "note", at: 0, note })),
    ...edits().map((edit): OutboxItem => ({ type: "edit", at: 0, edit })),
  ]
  const carried = current.filter((item) => words.get(outboxId(item)) === itemWords(item))
  const carriedIds = carried.map(outboxId)
  markNotesSent(carriedIds, at, changeId, page)
  markEditsSent(carriedIds, at, changeId)
  clearIfAsked(carried, page)
}

/**
 * Send the whole session to the agent: into its chat from its own panel, else
 * to the queue with the same prompt on the clipboard.
 */
export async function handOver(options: { apiBase: string; toast: Toast }): Promise<HandoverResult> {
  const { apiBase, toast } = options
  const nothing: HandoverResult = { sent: false, ok: true, outcome: null, changeId: null, itemIds: [], stale: false }
  if (send.kind === "sending") return nothing
  const items = outboxItems()
  // The page these notes are filed under. The reply can land after a router's
  // `pushState` moved the document, and the notes to stamp are this page's.
  const page = notesPageKey()
  if (!needsAgent(items)) {
    toast("Nothing to send")
    return nothing
  }
  const brief = buildAnnotationBrief(items)
  const itemIds = items.map(outboxId)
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

  if (throughChat) {
    // The durable copy, beside the message and not ahead of it: the chat
    // does not wait on a file.
    recordChatSend(apiBase, request)
    const sent = await sendToChat(chatPrompt(brief), target)
    const result: HandoverResult = { sent: true, ok: sent.ok, outcome: sent.ok ? "delivered" : null, changeId: null, itemIds, stale: false }
    if (superseded()) return { ...result, stale: true }
    if (!sent.ok) {
      const reason = chatRefusal(sent, target)
      toast(reason, "error")
      moveSend({ kind: "failed", reason })
      return result
    }
    toast(chatReceipt(target, sent.target))
    const at = new Date().toISOString()
    stampSent(words, page, at, null)
    moveSend({ kind: "sent", at, outcome: "delivered", changeId: null })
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
  if (outcome !== "undelivered") stampSent(words, page, at, changeId)
  moveSend({ kind: "sent", at, outcome, changeId })
  return result
}
