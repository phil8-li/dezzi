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
import { config } from "../core/config"
import type { EditorContext } from "../core/context"
import { isChrome } from "../core/dom"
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

type HostBridge =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "attached"; host: string | null; can: HostCan; view: "panel" | "inline" }
  | { kind: "refused" }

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

let bridge: HostBridge = { kind: "none" }
const listeners = new Set<() => void>()

/** The window that frames this page, once it has been heard from. */
let frameWindow: Window | null = null
/** Where messages for the panel are aimed: its origin, or "*" when it has none to name. */
let panelOrigin = "*"
/** The ticket the current state answers for, and the one being checked. */
let judgedTicket: string | null = null
let checkingTicket: string | null = null

export function hostBridge(): HostBridge {
  return bridge
}

export function onHostBridgeChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The theme the agent's window is in, as its panel last said it. */
let offeredTheme: ThemeName | null = null

/**
 * The agent's own theme, once its panel is admitted; null in a browser tab, in
 * a panel whose host did not say, and before the ticket checks out.
 *
 * The chrome follows it only while the designer has not chosen a theme
 * (`shell/toolbar.ts`): a light agent window around a dark inspector reads as
 * two products, and the host's theme is a fact about the window the editor
 * sits in, which the OS preference is not.
 */
export function hostTheme(): ThemeName | null {
  return bridge.kind === "attached" ? offeredTheme : null
}

function readTheme(value: unknown): ThemeName | null {
  return value === "light" || value === "dark" ? value : null
}

function move(next: HostBridge): void {
  bridge = next
  // A panel that just attached has heard nothing yet, whatever the last one heard.
  if (next.kind === "attached") lastContext = ""
  tellListeners()
}

function tellListeners(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      console.warn("[dezzi] host bridge listener failed", error)
    }
  }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function toPanel(message: Record<string, unknown>, origin = panelOrigin): void {
  try {
    frameWindow?.postMessage(message, origin)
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
  // Every hello says the host's theme as it is now, and the panel says hello
  // again when the host's theme changes, so a later one may carry a new one.
  const theme = readTheme(data.theme)
  const themeMoved = theme !== offeredTheme
  offeredTheme = theme
  // The panel repeats its hello until it is answered, so most arrive after
  // the first has already been judged.
  if (ticket === judgedTicket) {
    if (themeMoved && bridge.kind === "attached") tellListeners()
    answerHello()
    return
  }
  if (ticket === checkingTicket) return
  checkingTicket = ticket
  move({ kind: "checking" })
  const ours = await ticketIsOurs(ticket)
  if (checkingTicket !== ticket) return
  checkingTicket = null
  if (ours === null) {
    move({ kind: "none" })
    return
  }
  judgedTicket = ticket
  if (!ours) {
    move({ kind: "refused" })
    answerHello()
    return
  }
  // An opaque origin reads "null", which names nobody; "*" is all there is.
  panelOrigin = origin && origin !== "null" ? origin : "*"
  move({
    kind: "attached",
    host: typeof data.host === "string" && data.host ? data.host.slice(0, 80) : null,
    can: readCan(data.can),
    view: data.view === "inline" ? "inline" : "panel",
  })
  answerHello()
}

/* ---------- sends ---------- */

let sendCount = 0
const sends = new Map<string, { resolve: (result: ChatSend) => void; timer: number }>()

/**
 * Puts `text` in the agent's chat as the designer's message, in the chat the
 * agent is in or in a new one. Never rejects: the answer says what happened.
 */
export function sendToChat(text: string, target: SendMode): Promise<ChatSend> {
  if (!canSendToChat()) return Promise.resolve({ ok: false, reason: "unsupported" })
  sendCount += 1
  const id = `send-${sendCount}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      sends.delete(id)
      resolve({ ok: false, reason: "timeout" })
    }, SEND_TIMEOUT_MS) as unknown as number
    sends.set(id, { resolve, timer })
    toPanel({ type: HOST_SEND, id, text, target })
  })
}

function settleSend(data: Record<string, unknown>): void {
  const entry = sends.get(String(data.id))
  if (!entry) return
  sends.delete(String(data.id))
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
    // The newest wins: an agent that asked twice before the boot meant the second.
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
let inFlightBody: string | null = null
let reportSeq = 0
/** The selection the panel last heard, so it is told of a change and not of every report. */
let lastContext = ""

function postState(
  body: string,
  beacon = false,
  onSuccess?: () => void,
  onRetry?: () => void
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
    // Chromium rejects `keepalive: true` above 64 KiB outright.
    keepalive: body.length <= MAX_KEEPALIVE,
  })
    .then((response) => {
      if (response.status === 404) {
        reportsAccepted = false
        return
      }
      if (response.ok) {
        onSuccess?.()
        return
      }
      if (response.status >= 500 || response.status === 408 || response.status === 429) onRetry?.()
    })
    .catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("no route for ")) return
      onRetry?.()
    })
}

/**
 * The lane: reports the selection, and runs what the agent asks for.
 *
 * Installed with the other lanes, once there is a context to select through.
 * Returns its disposer, for the suites.
 */
export function installAgentHost(context: EditorContext): () => void {
  let timer = 0
  let unsentTimer = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let disposed = false

  const clearTimers = (): void => {
    if (timer) clearTimeout(timer)
    timer = 0
    if (unsentTimer) clearTimeout(unsentTimer)
    unsentTimer = 0
    if (retryTimer !== null) clearTimeout(retryTimer)
    retryTimer = null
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
    if (!reportsAccepted) return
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
    if (body === lastReport || body === inFlightBody) return
    inFlightBody = body
    const seq = (reportSeq += 1)
    postState(
      body,
      false,
      () => {
        if (seq !== reportSeq) return
        lastReport = body
        inFlightBody = null
        retryAttempt = 0
      },
      () => {
        if (disposed || seq !== reportSeq) return
        inFlightBody = null
        if (retryAttempt >= STATE_MAX_RETRIES) return
        const delay = Math.min(STATE_MAX_RETRY_MS, STATE_RETRY_BASE_MS * 2 ** retryAttempt)
        retryAttempt += 1
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (!disposed) report()
        }, delay)
        ;(retryTimer as unknown as { unref?: () => void }).unref?.()
      }
    )
  }

  const schedule = (): void => {
    retryAttempt = 0
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (timer) return
    timer = setTimeout(report, REPORT_DELAY_MS) as unknown as number
  }
  // Its own, longer beat: a send stamps every row, and the brief is rebuilt once.
  const scheduleUnsent = (): void => {
    retryAttempt = 0
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (timer || unsentTimer) return
    unsentTimer = setTimeout(report, UNSENT_DELAY_MS) as unknown as number
  }
  const stopUnsent = [onEditsChange(scheduleUnsent), onAnnotationsChange(scheduleUnsent), onChangeStates(scheduleUnsent)]

  const unsubscribe = context.subscribe((state, previous) => {
    // A source that resolved after the click changes what the report says.
    if (state.selection !== previous.selection || state.sourceRevision !== previous.sourceRevision) schedule()
  })
  // A panel that attached after the selection was made has not heard it yet.
  const stopFollowing = onHostBridgeChange(() => {
    if (bridge.kind === "attached") schedule()
  })
  const onLeave = (): void => {
    lastReport = ""
    inFlightBody = null
    reportSeq += 1
    if (reportsAccepted) postState(JSON.stringify({ closed: true }), true)
  }
  const onPageShow = (event: PageTransitionEvent): void => {
    if (!event.persisted) return
    lastReport = ""
    inFlightBody = null
    schedule()
  }
  const onVisibility = (): void => {
    if (document.visibilityState === "hidden") {
      if (timer || unsentTimer) report()
      return
    }
    if (document.visibilityState === "visible" && !lastReport && reportsAccepted) schedule()
  }
  window.addEventListener("popstate", schedule)
  window.addEventListener("hashchange", schedule)
  window.addEventListener("pagehide", onLeave)
  window.addEventListener("pageshow", onPageShow)
  document.addEventListener("visibilitychange", onVisibility)
  // The first report says a page is open here, selection or not: it is how
  // the server knows which app the designer is in.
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

  return () => {
    disposed = true
    unsubscribe()
    stopFollowing()
    for (const stop of stopUnsent) stop()
    stopChannel()
    clearTimers()
    window.removeEventListener("popstate", schedule)
    window.removeEventListener("hashchange", schedule)
    window.removeEventListener("pagehide", onLeave)
    window.removeEventListener("pageshow", onPageShow)
    document.removeEventListener("visibilitychange", onVisibility)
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

/**
 * Asks `mcp/status` while the page is in view, and keeps one command poll
 * open while an agent is present. Returns its disposer.
 */
function openCommandChannel(): () => void {
  let stopped = false
  let present = false
  let polling: AbortController | null = null
  let statusTimer = 0

  const answer = (id: string, result: CommandResult): void => {
    void fetch(`${config.apiBase}/host/commands/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, result }),
      keepalive: true,
    }).catch(() => {})
  }

  const loop = async (): Promise<void> => {
    while (!stopped && present && channelAvailable) {
      const controller = new AbortController()
      polling = controller
      let commands: unknown[] = []
      try {
        const response = await fetch(`${config.apiBase}/host/commands?wait=${POLL_WAIT_MS}`, {
          headers: { accept: "application/json" },
          signal: controller.signal,
        })
        if (response.status === 404) {
          channelAvailable = false
          break
        }
        if (!response.ok) throw new Error(String(response.status))
        const body = (await response.json()) as { commands?: unknown }
        commands = Array.isArray(body?.commands) ? body.commands : []
      } catch {
        if (controller.signal.aborted || stopped) break
        await new Promise((resolve) => setTimeout(resolve, POLL_RETRY_MS))
        continue
      } finally {
        if (polling === controller) polling = null
      }
      for (const raw of commands) {
        const command = readCommand(raw)
        const id = isRecord(raw) && typeof raw.id === "string" ? raw.id : null
        if (!id) continue
        if (!command) {
          answer(id, { found: false, page: here() })
          continue
        }
        dispatch({ ...command, id }, (result) => answer(id, result))
      }
    }
  }

  const check = async (): Promise<void> => {
    statusTimer = 0
    if (stopped) return
    let status: { agents?: unknown } | null = null
    if (document.visibilityState !== "hidden") {
      try {
        const response = await fetch(`${config.apiBase}/mcp/status`, { headers: { accept: "application/json" } })
        status = response.ok ? ((await response.json()) as { agents?: unknown }) : null
      } catch {
        status = null
      }
    }
    if (stopped) return
    const now = agentPresent(status)
    if (now && !present) {
      present = true
      void loop()
    } else if (!now && present) {
      present = false
      polling?.abort()
    }
    statusTimer = setTimeout(check, STATUS_EVERY_MS) as unknown as number
  }
  const onVisible = (): void => {
    if (document.visibilityState === "visible" && statusTimer) {
      clearTimeout(statusTimer)
      void check()
    }
  }
  document.addEventListener("visibilitychange", onVisible)
  void check()

  return () => {
    stopped = true
    present = false
    if (statusTimer) clearTimeout(statusTimer)
    polling?.abort()
    document.removeEventListener("visibilitychange", onVisible)
  }
}

/** Test seam: back to a page nothing frames and nothing has reported from. */
export function resetAgentHostForTest(): void {
  bridge = { kind: "none" }
  frameWindow = null
  panelOrigin = "*"
  judgedTicket = null
  checkingTicket = null
  offeredTheme = null
  for (const entry of sends.values()) clearTimeout(entry.timer)
  sends.clear()
  runCommand = null
  waitingCommand = null
  seenCommands.clear()
  channelAvailable = true
  reportsAccepted = true
  lastReport = ""
  inFlightBody = null
  reportSeq = 0
  lastContext = ""
  if (listening) {
    window.removeEventListener("message", onMessage)
    window.removeEventListener("pointerdown", takeFocus, true)
  }
  listening = false
}
