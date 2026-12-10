/**
 * A coding agent's panel, from the chrome's side.
 *
 * Dezzi is an MCP App (`server/mcp-app.mjs`): an agent that shows them
 * renders one document beside its chat, and that document frames this editor.
 * The document is the only thing that can speak to the agent, so it is the
 * editor's way into the chat. Through it Send to agent becomes a message in
 * the conversation, the selection becomes context on the designer's next
 * message, and the agent's own calls reach the canvas.
 *
 * ## Why the panel has to show a ticket
 *
 * Any page can frame an editor, and the panel's origin is one its host made up
 * that minute, so there is nothing to recognise it by. The first thing the
 * panel says therefore carries a ticket, and this module asks the editor's
 * own server whether Dezzi issued it (`server/app-ticket.mjs`) before it
 * answers. Until then the frame is told nothing and obeyed in nothing, which
 * is exactly how the editor behaves in a browser tab.
 *
 * ## The bridge, as one value
 *
 *   none     --hello from the frame around this page--> checking
 *   checking --the server says the ticket is ours-----> attached   (answers `ready`)
 *   checking --the server refuses it------------------> refused    (answers `refused`)
 *   checking --the server could not be asked----------> none       (the panel says hello again)
 *   attached | refused --a hello with the same ticket-> the same state, answered again
 *   attached | refused --a hello with another ticket--> checking   (a new panel document)
 *
 * `hostBridge()` is the one reader and `move()` the one writer.
 *
 * ## What also runs with no panel at all
 *
 * The page tells its own server what is selected (`/host/state`), whether or
 * not anything frames it: an agent in a window that shows no panel asks for
 * the selection with `get_selection`, and the answer is this report. The same
 * report carries what the designer has not sent yet (`unsent`, for
 * `list_unsent`), refreshed as the Changes tab's list changes.
 *
 * And the agent's commands reach the page without a panel too. While an agent
 * is attached over MCP (or a run Dezzi started is live), the page keeps
 * one long poll open on its own server (`GET /host/commands`), runs what
 * arrives through the same `runCommand` a panel's message takes, and answers
 * each (`POST /host/commands/answer`), so the agent's tool learns what
 * happened. A command carries an id, and one that arrives both ways runs once.
 *
 *   idle     --mcp/status: an agent attached, or a run is live--> polling
 *   polling  --a poll answers: run each command, answer it-----> polling (the next poll)
 *   polling  --status: nobody attached------------------------> idle (the open poll is aborted)
 *   polling  --a poll fails-----------------------------------> polling, after POLL_RETRY_MS
 *   any      --the server has no such route (404)-------------> off for this page load
 */

import { appDisplayName } from "../core/app-name"
import { buildAnnotationBrief, buildSelectionBrief, pageAddress } from "../annotations/output"
import { editCount, onEditsChange, unsentEditCount } from "../annotations/journal"
import { cardRun } from "../annotations/agent-run"
import { onChangeStates, runLive } from "../annotations/change-state"
import { briefItems } from "../annotations/handover"
import { readProposal, showOptions, type ProposeCommand, type ProposalResult } from "../annotations/options"
import { annotations, annotationSettings, onAnnotationsChange } from "../annotations/store"
import type { SendMode } from "../annotations/types"
import { utf8Bytes } from "../core/app-scope"
import { config } from "../core/config"
import type { EditorContext } from "../core/context"
import { after, createEmitter, isChrome, isRecord, listen } from "../core/dom"
import { withDezziListeners } from "../core/focus"
import { toSelectable } from "../core/resolve"
import { getState } from "../core/store"
import type { ThemeName } from "../core/tokens"

/*
 * The `type` of every message between this editor and the panel around it.
 * `server/mcp-app-view.mjs` spells the same strings (`HOST_MESSAGES`), and
 * `test/agent-host-cases.mjs` compares the two.
 */
export const HOST_PROBE = "dezzi-host:probe"
export const HOST_HELLO = "dezzi-host:hello"
export const HOST_READY = "dezzi-host:ready"
export const HOST_REFUSED = "dezzi-host:refused"
export const HOST_UNSUPPORTED = "dezzi-host:unsupported"
export const HOST_SEND = "dezzi-host:send"
export const HOST_SEND_RESULT = "dezzi-host:send-result"
export const HOST_CONTEXT = "dezzi-host:context"
export const HOST_COMMAND = "dezzi-host:command"

interface HostCan {
  /** The panel can put a message in the chat. */
  message: boolean
  /** The panel can attach context to the designer's next message. */
  context: boolean
}

interface PendingSend {
  resolve: (result: ChatSend) => void
  timer: ReturnType<typeof setTimeout>
}

export type HostBridge =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "attached"; host: string | null; can: HostCan; view: "panel" | "inline" }
  | { kind: "refused" }

type BridgeState =
  | { kind: "none" }
  | { kind: "checking"; ticket: string }
  | {
      kind: "attached"
      ticket: string
      origin: string
      host: string | null
      can: HostCan
      view: "panel" | "inline"
      theme: ThemeName | null
      sends: Map<string, PendingSend>
    }
  | { kind: "refused"; ticket: string }

/** What became of one send through the chat. */
export type ChatSend =
  /** `target` is where it landed: an agent that cannot start a chat puts it in the current one. */
  | { ok: true; target: SendMode; conversationId: string | null }
  /**
   * `unsupported`: no panel, or one that cannot message. `gesture`: nobody has
   * touched the panel. `refused`: the agent said no. `timeout`: it said nothing.
   */
  | { ok: false; reason: "unsupported" | "gesture" | "refused" | "timeout"; detail?: string }

/**
 * How long the chat gets to take a send. An agent may ask its person first,
 * and the panel itself gives up a little sooner, so this only fires when the
 * panel is gone.
 */
const SEND_TIMEOUT_MS = 75_000
const ATTACH_TIMEOUT_MS = 5_000
/** A walk through the layer tree is one report, not one per row. */
const REPORT_DELAY_MS = 200
/** A burst of list changes (a send stamps every row) is one unsent report. */
const UNSENT_DELAY_MS = 300
/** The unsent brief, cut before it is posted; the server cuts it again in bytes. */
const MAX_UNSENT_BRIEF = 64 * 1024
/** The browser refuses a keepalive body over 64 KB outright. */
const MAX_KEEPALIVE = 60 * 1024
const STATE_RETRY_BASE_MS = 500
const STATE_MAX_RETRY_MS = 8_000
const STATE_MAX_RETRIES = 6
/** How often the page asks whether an agent is attached, while it is in view. */
const STATUS_EVERY_MS = 4_000
/** How long one command poll is held open by the server. */
const POLL_WAIT_MS = 25_000
const POLL_RETRY_MS = 2_000
/** Command ids already run, so one that arrives by both routes runs once. */
const MAX_SEEN_COMMANDS = 100

let bridge: BridgeState = { kind: "none" }
const bridgeEmitter = createEmitter("host bridge")
const tellListeners = bridgeEmitter.emit

/** The window that frames this page, once it has been heard from. */
let frameWindow: Window | null = null

export function hostBridge(): HostBridge {
  if (bridge.kind === "attached") {
    return { kind: "attached", host: bridge.host, can: bridge.can, view: bridge.view }
  }
  return { kind: bridge.kind }
}

export const onHostBridgeChange = bridgeEmitter.on

/**
 * The agent's own theme, once its panel is admitted; null in a browser tab, in
 * a panel whose host did not say, and before the ticket checks out.
 */
export function hostTheme(): ThemeName | null {
  return bridge.kind === "attached" ? bridge.theme : null
}

function readTheme(value: unknown): ThemeName | null {
  return value === "light" || value === "dark" ? value : null
}

function failPendingSends(sends: Map<string, PendingSend>): void {
  for (const entry of sends.values()) {
    clearTimeout(entry.timer)
    entry.resolve({ ok: false, reason: "unsupported" })
  }
  sends.clear()
}

function move(next: BridgeState): void {
  const prev = bridge
  bridge = next
  // Fail any pending chat sends immediately when leaving `attached` rather than
  // making callers wait 75s for SEND_TIMEOUT_MS.
  if (prev.kind === "attached" && prev !== next) failPendingSends(prev.sends)
  // A panel that just attached has heard nothing yet, whatever the last one heard.
  if (next.kind === "attached") lastContext = ""
  tellListeners()
}

/** The host agent's name, when the attached panel reported one. */
export function hostName(): string | null {
  return bridge.kind === "attached" ? bridge.host : null
}

/** Whether a send can go straight into the agent's chat. */
export function canSendToChat(): boolean {
  return bridge.kind === "attached" && bridge.can.message
}

/**
 * Whether this editor is in an agent's panel at all, chat or no chat.
 *
 * The two differ in a panel the agent gave no way to post: Antigravity offers
 * none until the conversation beside the panel has started.
 */
export function inAgentPanel(): boolean {
  return bridge.kind === "attached"
}

function toPanel(message: Record<string, unknown>, origin?: string): void {
  const target = origin ?? (bridge.kind === "attached" ? bridge.origin : "*")
  try {
    frameWindow?.postMessage(message, target)
  } catch {
    // A panel that went away mid-message has nobody to tell.
  }
}

function readCan(value: unknown): HostCan {
  const can = isRecord(value) ? value : {}
  return { message: can.message === true, context: can.context === true }
}

/**
 * Asks this editor's own server whether the ticket is one Dezzi issued.
 * True, false, or null when the server could not be asked at all: a refusal
 * is an answer, a dropped request is not.
 */
async function ticketIsOurs(ticket: string): Promise<boolean | null> {
  try {
    const response = await fetch(`${config.apiBase}/host/attach`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ ticket }),
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ATTACH_TIMEOUT_MS) : undefined,
    })
    if (response.ok) return true
    // 403 is the server's no. 404 is an editor server from before this route:
    // it cannot vouch for anybody, which reads the same as a no.
    return response.status >= 400 && response.status < 500 ? false : null
  } catch {
    return null
  }
}

function answerHello(): void {
  if (bridge.kind === "attached") {
    toPanel({
      type: HOST_READY,
      version: 1,
      app: appDisplayName(),
      page: `${window.location.pathname}${window.location.search}`,
    })
  } else if (bridge.kind === "refused") {
    // Aimed at any origin: it says only that this page will not talk.
    toPanel({ type: HOST_REFUSED }, "*")
  }
}

async function onHello(origin: string, data: Record<string, unknown>): Promise<void> {
  const ticket = typeof data.ticket === "string" ? data.ticket : ""
  if (!ticket) return
  const theme = readTheme(data.theme)
  // Repeat hello for an already-judged ticket: only update theme once verified.
  if (bridge.kind === "attached" && bridge.ticket === ticket) {
    if (theme !== bridge.theme) {
      bridge.theme = theme
      tellListeners()
    }
    answerHello()
    return
  }
  if (bridge.kind === "refused" && bridge.ticket === ticket) {
    answerHello()
    return
  }
  if (bridge.kind === "checking" && bridge.ticket === ticket) return
  move({ kind: "checking", ticket })
  const ours = await ticketIsOurs(ticket)
  if (bridge.kind !== "checking" || bridge.ticket !== ticket) return
  if (ours === null) {
    move({ kind: "none" })
    return
  }
  if (!ours) {
    move({ kind: "refused", ticket })
    answerHello()
    return
  }
  // An opaque origin reads "null", which names nobody; "*" is all there is.
  const panelOrigin = origin && origin !== "null" ? origin : "*"
  move({
    kind: "attached",
    ticket,
    origin: panelOrigin,
    host: typeof data.host === "string" && data.host ? data.host.slice(0, 80) : null,
    can: readCan(data.can),
    view: data.view === "inline" ? "inline" : "panel",
    theme,
    sends: new Map(),
  })
  answerHello()
}

/* ---------- sends ---------- */

let sendCount = 0

/**
 * Puts `text` in the agent's chat as the designer's message, in the chat the
 * agent is in or in a new one. Never rejects: the answer says what happened.
 */
export function sendToChat(text: string, target: SendMode): Promise<ChatSend> {
  if (bridge.kind !== "attached" || !bridge.can.message) return Promise.resolve({ ok: false, reason: "unsupported" })
  const sends = bridge.sends
  sendCount += 1
  const id = `send-${sendCount}`
  return new Promise((resolve) => {
    const timer = after(SEND_TIMEOUT_MS, () => {
      sends.delete(id)
      resolve({ ok: false, reason: "timeout" })
    })
    sends.set(id, { resolve, timer })
    toPanel({ type: HOST_SEND, id, text, target })
  })
}

function settleSend(data: Record<string, unknown>): void {
  if (bridge.kind !== "attached") return
  const key = String(data.id)
  const entry = bridge.sends.get(key)
  if (!entry) return
  bridge.sends.delete(key)
  clearTimeout(entry.timer)
  if (data.ok === true) {
    entry.resolve({
      ok: true,
      target: data.target === "new" ? "new" : "current",
      conversationId: typeof data.conversationId === "string" ? data.conversationId : null,
    })
    return
  }
  const reason = data.reason === "gesture" || data.reason === "timeout" || data.reason === "unsupported" ? data.reason : "refused"
  entry.resolve({ ok: false, reason, detail: typeof data.detail === "string" ? data.detail : undefined })
}

/* ---------- commands from the agent ---------- */

type HostCommand = ({ kind: "select"; selector: string } | { kind: "navigate"; path: string } | ProposeCommand) & {
  /** The channel's id; a panel's command has none. */
  id?: string
}

/** What a command did, said back to the agent's tool. */
type CommandResult =
  | { found: boolean; page: string }
  | { ok: boolean; page: string; reason?: "unsent" }
  | ProposalResult

let runCommand: ((command: HostCommand) => Promise<CommandResult>) | null = null
/** A command that arrived before the editor's lanes were in: the boot can outlast the hello. */
let waitingCommand: { command: HostCommand; answer: (result: CommandResult) => void } | null = null
const seenCommands = new Set<string>()

function readCommand(value: unknown): HostCommand | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === "string" && value.id ? { id: value.id.slice(0, 80) } : {}
  if (value.kind === "select" && typeof value.selector === "string" && value.selector) {
    return { kind: "select", selector: value.selector.slice(0, 500), ...id }
  }
  // A path on this app, never "//host" and never another origin.
  if (value.kind === "navigate" && typeof value.path === "string" && /^\/(?!\/)/.test(value.path)) {
    return { kind: "navigate", path: value.path.slice(0, 2048), ...id }
  }
  const proposal = readProposal(value)
  return proposal ? { ...proposal, ...id } : null
}

/**
 * Runs one command once, by either route, and answers what it did. A command
 * with an id seen before answers nothing: the run that took it first does.
 */
function dispatch(command: HostCommand, answer: (result: CommandResult) => void = () => {}): void {
  if (command.id) {
    if (seenCommands.has(command.id)) return
    seenCommands.add(command.id)
    if (seenCommands.size > MAX_SEEN_COMMANDS) seenCommands.delete(seenCommands.values().next().value as string)
  }
  if (!runCommand) {
    // The newest wins: answer any displaced waiting command immediately so its
    // caller does not hang until timeout.
    if (waitingCommand) waitingCommand.answer({ found: false, page: here() })
    waitingCommand = { command, answer }
    return
  }
  void runCommand(command).then(answer, () => answer({ found: false, page: here() }))
}

const here = (): string => `${window.location.pathname}${window.location.search}`

function onMessage(event: MessageEvent): void {
  if (window.parent === window || event.source !== window.parent) return
  const data: unknown = event.data
  if (!isRecord(data) || typeof data.type !== "string") return
  if (data.type === HOST_HELLO) {
    frameWindow = window.parent
    void onHello(event.origin, data)
    return
  }
  // Everything else is the panel acting, and only an admitted one may.
  if (bridge.kind !== "attached") return
  if (data.type === HOST_SEND_RESULT) {
    settleSend(data)
  } else if (data.type === HOST_COMMAND) {
    const command = readCommand(data.command)
    if (command) dispatch(command)
  }
}

/**
 * Takes keyboard focus into this frame on a press inside it.
 *
 * A browser does that by itself, as the default action of the press. The
 * editor cancels that default on the canvas, so the app under it does not act
 * on a click that selects — and the focus stays where it was, which in an
 * agent's window is the chat box. The designer then selects an element,
 * presses Delete, and deletes a character of the message they were writing.
 * Asked for here, during the press, the frame may take focus: a frame that
 * asks with nobody touching it is refused, which is the right answer too.
 */
function takeFocus(): void {
  if (!document.hasFocus()) window.focus()
}

let listening = false

/**
 * Starts listening for a panel, from the moment the bundle loads.
 *
 * Before `boot` awaits anything, like the desk's listener beside it in
 * `index.ts`: the panel says hello as soon as its frame loads, and the editor
 * mounts only once the app has rendered. The probe tells a panel that loaded
 * first that there is now somebody to say hello to.
 */
export function listenForAgentHost(): void {
  if (listening || window.parent === window) return
  listening = true
  frameWindow = window.parent
  /*
   * A sandbox that gives the frame no origin gives every request this page
   * makes the origin "null", which the editor's server refuses on purpose
   * (`runtime/loopback.mjs`). The editor cannot work there, so the panel is
   * told to offer a browser tab instead of a dead canvas.
   */
  if (window.origin === "null") {
    toPanel({ type: HOST_UNSUPPORTED, reason: "opaque-origin" }, "*")
    return
  }
  window.addEventListener("message", onMessage)
  // Capture, on the window: ahead of the canvas and of the vendor's guard,
  // both of which cancel the press before a later listener would see it.
  withDezziListeners(() => {
    window.addEventListener("pointerdown", takeFocus, true)
  })
  toPanel({ type: HOST_PROBE }, "*")
}

/* ---------- what the page reports, and what the agent may do ---------- */

/** Whether this editor's server takes reports. An older one answers 404, once. */
let reportsAccepted = true
let lastReport = ""
let reportSeq = 0
/** The selection the panel last heard, so it is told of a change and not of every report. */
let lastContext = ""

type StateReporter =
  | { kind: "idle" }
  | { kind: "scheduled"; timer: ReturnType<typeof setTimeout>; delay: number }
  | { kind: "posting"; body: string; seq: number }
  | { kind: "backoff"; attempt: number; timer: ReturnType<typeof setTimeout> }
  | { kind: "disabled" }

function postState(
  body: string,
  beacon = false,
  callbacks: { onSuccess?: () => void; onRetry?: () => void; onDone?: () => void } = {}
): void {
  const url = `${config.apiBase}/host/state`
  if (beacon && typeof navigator.sendBeacon === "function") {
    navigator.sendBeacon(url, new Blob([body], { type: "application/json" }))
    return
  }
  void fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    keepalive: utf8Bytes(body) <= MAX_KEEPALIVE,
  })
    .then((response) => {
      if (response.status === 404) {
        reportsAccepted = false
        return
      }
      if (response.ok) {
        callbacks.onSuccess?.()
        return
      }
      if (response.status >= 500 || response.status === 408 || response.status === 429) {
        callbacks.onRetry?.()
      }
    })
    .catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("no route for ")) return
      callbacks.onRetry?.()
    })
    .finally(() => {
      callbacks.onDone?.()
    })
}

/**
 * The lane: reports the selection, and runs what the agent asks for.
 *
 * Installed with the other lanes, once there is a context to select through.
 * Returns its disposer, for the suites.
 */
export function installAgentHost(context: EditorContext): () => void {
  let reporter: StateReporter = reportsAccepted ? { kind: "idle" } : { kind: "disabled" }
  let retryAttempt = 0
  let disposed = false

  const clearTimers = (): void => {
    if (reporter.kind === "scheduled" || reporter.kind === "backoff") {
      clearTimeout(reporter.timer)
      reporter = reportsAccepted ? { kind: "idle" } : { kind: "disabled" }
    }
  }

  const report = (): void => {
    clearTimers()
    const elements = getState().selection.map((entry) => entry.element).filter((element) => element.isConnected)
    let selection = ""
    try {
      selection = buildSelectionBrief(elements)
    } catch {
      selection = ""
    }
    // The panel hears every change, the empty one included: it clears the
    // context the designer's next message would otherwise still carry. A page
    // that opens with nothing selected has nothing to attach or to clear.
    if (bridge.kind === "attached" && bridge.can.context && selection !== lastContext) {
      lastContext = selection
      toPanel({ type: HOST_CONTEXT, text: selection })
    }
    if (!reportsAccepted) {
      reporter = { kind: "disabled" }
      return
    }
    let notesCount = 0
    let editsCount = 0
    try {
      notesCount = annotations().length
      editsCount = editCount()
    } catch {
      // Never let a store read error block the report.
    }
    const body = JSON.stringify({
      url: pageAddress(),
      path: `${window.location.pathname}${window.location.search}`,
      title: document.title,
      selected: elements.length,
      selection,
      notes: notesCount,
      edits: editsCount,
      host: bridge.kind === "attached" ? bridge.host : null,
      unsent: unsentNow(),
    })
    const inFlight = reporter.kind === "posting" ? reporter.body : null
    if (body === lastReport || body === inFlight) return
    const seq = (reportSeq += 1)
    reporter = { kind: "posting", body, seq }
    let retried = false
    postState(body, false, {
      onSuccess: () => {
        if (seq !== reportSeq) return
        lastReport = body
        retryAttempt = 0
        if (reporter.kind === "posting" && reporter.seq === seq) reporter = { kind: "idle" }
      },
      onRetry: () => {
        if (disposed || seq !== reportSeq) return
        retried = true
        if (retryAttempt >= STATE_MAX_RETRIES) {
          if (reporter.kind === "posting" && reporter.seq === seq) reporter = { kind: "idle" }
          return
        }
        const delay = Math.min(STATE_MAX_RETRY_MS, STATE_RETRY_BASE_MS * 2 ** retryAttempt)
        retryAttempt += 1
        const attempt = retryAttempt
        const timer = after(delay, () => {
          if (reporter.kind === "backoff" && reporter.timer === timer) reporter = { kind: "idle" }
          if (!disposed) report()
        })
        reporter = { kind: "backoff", attempt, timer }
      },
      onDone: () => {
        // Clear in-flight state for EVERY non-2xx completion (e.g. 413/400/404)
        // so future reports are never permanently suppressed.
        if (seq !== reportSeq || retried) return
        if (reporter.kind === "posting" && reporter.seq === seq) {
          reporter = reportsAccepted ? { kind: "idle" } : { kind: "disabled" }
        }
      },
    })
  }

  const scheduleAfter = (delay: number): void => {
    if (disposed) return
    retryAttempt = 0
    if (reporter.kind === "backoff") {
      clearTimeout(reporter.timer)
      reporter = { kind: "idle" }
    }
    if (reporter.kind === "scheduled") {
      if (reporter.delay <= delay) return
      clearTimeout(reporter.timer)
    }
    const timer = after(delay, report)
    reporter = { kind: "scheduled", timer, delay }
  }

  const schedule = (): void => scheduleAfter(REPORT_DELAY_MS)
  // Its own, longer beat: a send stamps every row, and the brief is rebuilt once.
  const scheduleUnsent = (): void => scheduleAfter(UNSENT_DELAY_MS)
  const onLeave = (): void => {
    clearTimers()
    lastReport = ""
    reportSeq += 1
    reporter = reportsAccepted ? { kind: "idle" } : { kind: "disabled" }
    if (reportsAccepted) postState(JSON.stringify({ closed: true }), true)
  }
  const onPageShow = (event: PageTransitionEvent): void => {
    if (!event.persisted) return
    lastReport = ""
    if (reporter.kind === "posting") reporter = { kind: "idle" }
    schedule()
  }
  const onVisibility = (): void => {
    if (document.visibilityState === "hidden") {
      if (reporter.kind === "scheduled") report()
      return
    }
    if (document.visibilityState === "visible" && !lastReport && reportsAccepted) schedule()
  }
  const stops = [
    onEditsChange(scheduleUnsent),
    onAnnotationsChange(scheduleUnsent),
    onChangeStates(scheduleUnsent),
    context.subscribe((state, previous) => {
      if (state.selection !== previous.selection || state.sourceRevision !== previous.sourceRevision) schedule()
    }),
    onHostBridgeChange(() => {
      if (bridge.kind === "attached") schedule()
    }),
    listen(window, "popstate", schedule),
    listen(window, "hashchange", schedule),
    listen(window, "pagehide", onLeave),
    listen(window, "pageshow", onPageShow as EventListener),
    listen(document, "visibilitychange", onVisibility),
  ]
  schedule()

  runCommand = async (command) => {
    if (command.kind === "propose") return showOptions(context, command)
    if (command.kind === "navigate") {
      /*
       * Going to another page ends this document, and the edits no send has
       * carried end with it (`annotations/journal.ts`). The agent asked; the
       * designer did not, so their work wins and the agent's request waits.
       */
      if (unsentEditCount() > 0) {
        context.toast({
          title: `Your agent asked to open ${command.path}`,
          description: "Send or discard your unsent edits first. Opening another page loses them.",
        })
        return { ok: false, page: here(), reason: "unsent" }
      }
      // The answer still goes out as the document leaves: it is posted with
      // `keepalive`, which a navigation does not cancel.
      window.location.assign(command.path)
      return { ok: true, page: command.path }
    }
    let found: Element | null = null
    try {
      found = document.querySelector(command.selector)
    } catch {
      found = null
    }
    const element = found && !isChrome(found) ? toSelectable(found) : null
    if (!element) {
      context.toast(`Your agent asked to select ${command.selector}, which is not on this page.`)
      return { found: false, page: here() }
    }
    // A selection shows only while the editor is selecting; in the other two
    // modes the agent would have pointed at something nobody could see.
    context.chooseMode("inspecting")
    context.select(element)
    element.scrollIntoView({ block: "center", inline: "nearest" })
    return { found: true, page: here() }
  }
  if (waitingCommand) {
    const { command, answer } = waitingCommand
    waitingCommand = null
    void runCommand(command).then(answer, () => answer({ found: false, page: here() }))
  }
  const stopChannel = openCommandChannel()
  stops.push(stopChannel)

  return () => {
    disposed = true
    for (const stop of stops) stop()
    clearTimers()
    runCommand = null
  }
}

/** What the next brief would carry, as `list_unsent` reads it. Never throws. */
function unsentNow(): { count: number; brief: string } | null {
  try {
    const items = briefItems()
    if (!items.length) return { count: 0, brief: "" }
    const detail = annotationSettings().outputDetail
    return {
      count: items.length,
      brief: buildAnnotationBrief(items, detail === "compact" ? "standard" : detail).slice(0, MAX_UNSENT_BRIEF),
    }
  } catch {
    return null
  }
}

/* ---------- the command channel: see the top of this file ---------- */

/** Whether the server has the channel. An older one answers 404, once, and is left alone. */
let channelAvailable = true

/** Whether an agent may send commands now: one attached over MCP, or a run Dezzi started. */
function agentPresent(status: { agents?: unknown } | null): boolean {
  if (status && typeof status.agents === "number" && status.agents > 0) return true
  return runLive(cardRun()?.run)
}

type CommandChannelState =
  | { kind: "off" }
  | { kind: "idle" }
  | {
      kind: "polling"
      generation: number
      controller: AbortController | null
      retryTimer: ReturnType<typeof setTimeout> | null
    }

/**
 * Asks `mcp/status` while the page is in view, and keeps one command poll
 * open while an agent is present. Returns its disposer.
 */
function openCommandChannel(): () => void {
  let channel: CommandChannelState = channelAvailable ? { kind: "idle" } : { kind: "off" }
  let generation = 0
  let statusTimer: ReturnType<typeof setTimeout> | null = null

  const clearStatusTimer = (): void => {
    if (statusTimer !== null) {
      clearTimeout(statusTimer)
      statusTimer = null
    }
  }

  const stopPolling = (next: "idle" | "off"): void => {
    generation += 1
    if (channel.kind === "polling") {
      if (channel.retryTimer !== null) clearTimeout(channel.retryTimer)
      channel.controller?.abort()
    }
    channel = { kind: next }
    if (next === "off") clearStatusTimer()
  }

  const answer = (id: string, result: CommandResult): void => {
    void fetch(`${config.apiBase}/host/commands/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, result }),
      keepalive: true,
    }).catch(() => {})
  }

  const activePoll = (mine: number): boolean =>
    channel.kind === "polling" && channel.generation === mine && channelAvailable

  const loop = async (mine: number): Promise<void> => {
    while (activePoll(mine)) {
      const controller = new AbortController()
      if (channel.kind === "polling") channel.controller = controller
      let commands: unknown[] = []
      try {
        const response = await fetch(`${config.apiBase}/host/commands?wait=${POLL_WAIT_MS}`, {
          headers: { accept: "application/json" },
          signal: controller.signal,
        })
        if (!activePoll(mine)) break
        if (response.status === 404) {
          channelAvailable = false
          stopPolling("off")
          break
        }
        if (!response.ok) throw new Error(String(response.status))
        const body = (await response.json()) as { commands?: unknown }
        if (!activePoll(mine)) break
        commands = Array.isArray(body?.commands) ? body.commands : []
      } catch {
        if (controller.signal.aborted || !activePoll(mine)) break
        await new Promise<void>((resolve) => {
          if (!activePoll(mine)) return resolve()
          const timer = after(POLL_RETRY_MS, () => {
            if (channel.kind === "polling" && channel.retryTimer === timer) channel.retryTimer = null
            resolve()
          })
          if (channel.kind === "polling") channel.retryTimer = timer
        })
        continue
      } finally {
        if (channel.kind === "polling" && channel.controller === controller) channel.controller = null
      }
      for (const raw of commands) {
        const command = readCommand(raw)
        const id = isRecord(raw) && typeof raw.id === "string" ? raw.id : null
        if (!id) continue
        if (!command) answer(id, { found: false, page: here() })
        else dispatch({ ...command, id }, (result) => answer(id, result))
      }
    }
  }

  const scheduleCheck = (): void => {
    clearStatusTimer()
    if (channel.kind === "off" || !channelAvailable || document.visibilityState === "hidden") return
    statusTimer = after(STATUS_EVERY_MS, () => void check())
  }

  const readChannel = (): CommandChannelState => channel

  const check = async (): Promise<void> => {
    clearStatusTimer()
    if (readChannel().kind === "off" || !channelAvailable) return
    let status: { agents?: unknown } | null = null
    if (document.visibilityState !== "hidden") {
      try {
        const response = await fetch(`${config.apiBase}/mcp/status`, { headers: { accept: "application/json" } })
        status = response.ok ? ((await response.json()) as { agents?: unknown }) : null
      } catch {
        status = null
      }
    }
    const current = readChannel()
    if (current.kind === "off" || !channelAvailable) return
    const now = agentPresent(status)
    if (now && current.kind === "idle") {
      const mine = (generation += 1)
      channel = { kind: "polling", generation: mine, controller: null, retryTimer: null }
      void loop(mine)
    } else if (!now && current.kind === "polling") {
      stopPolling("idle")
    }
    scheduleCheck()
  }

  const onVisible = (): void => {
    if (channel.kind === "off") return
    if (document.visibilityState === "hidden") {
      clearStatusTimer()
      return
    }
    void check()
  }
  document.addEventListener("visibilitychange", onVisible)
  if (channel.kind !== "off") void check()

  return () => {
    stopPolling("off")
    document.removeEventListener("visibilitychange", onVisible)
  }
}

/** Test seam: back to a page nothing frames and nothing has reported from. */
export function resetAgentHostForTest(): void {
  if (bridge.kind === "attached") failPendingSends(bridge.sends)
  bridge = { kind: "none" }
  frameWindow = null
  runCommand = null
  if (waitingCommand) {
    waitingCommand.answer({ found: false, page: here() })
    waitingCommand = null
  }
  seenCommands.clear()
  channelAvailable = true
  reportsAccepted = true
  lastReport = ""
  reportSeq = 0
  lastContext = ""
  if (listening) {
    window.removeEventListener("message", onMessage)
    window.removeEventListener("pointerdown", takeFocus, true)
  }
  listening = false
}
