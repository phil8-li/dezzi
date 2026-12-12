/**
 * The editor inside a coding agent's panel: the bridge, the send, the report.
 *
 * `mcp-app-cases.mjs` pins the document an agent renders. This is the page
 * inside its frame. Four claims:
 *
 *  1. The editor talks to the frame around it only after that frame has shown
 *     a ticket the editor's own server vouches for. Any page can frame an
 *     editor; a refused or unchecked one hears nothing and is obeyed in
 *     nothing.
 *  2. With a panel, Send to agent goes into the chat, in the chat the agent is
 *     in or in a new one, and says truthfully where it landed. Without one, it
 *     goes to the queue exactly as before, with the same choice.
 *  3. What is selected reaches the agent both ways: to the panel as context,
 *     and to the editor's server for `get_selection`, panel or not.
 *  4. What the agent asks for is carried out, except where it would cost the
 *     designer work they have not sent.
 *
 * Usage: node dezzi/test/agent-host-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM, VirtualConsole } from "jsdom"

import { PACKAGE_DIR as PACKAGE } from "./host.mjs"
import { HOST_MESSAGES } from "../server/mcp-app-view.mjs"

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))

/* ---------- a page, framed by a stand-in panel ---------- */

// jsdom says "not implemented" for a navigation; that line is how a case
// knows the page tried to leave.
const navigations = []
const virtualConsole = new VirtualConsole()
virtualConsole.on("jsdomError", (error) => {
  if (/navigation/i.test(error.message)) navigations.push(error.message)
})

const dom = new JSDOM(
  `<!doctype html><html><head><title>Pricing</title></head><body>
    <main id="app"><section class="hero"><h1 id="title">Plans</h1><button class="cta">Start trial</button></section></main>
    <aside id="chrome" data-dezzi><button id="panel-button">Layers</button></aside>
  </body></html>`,
  { pretendToBeVisual: true, url: "http://localhost:3458/pricing?plan=pro", virtualConsole }
)
const { window } = dom
window.document.elementsFromPoint = () => []
window.Element.prototype.getBoundingClientRect = function box() {
  return { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 }
}
window.Element.prototype.scrollIntoView = function scrollIntoView() {
  scrolled.push(this)
}
const scrolled = []
globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
  }
}
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement", "SVGSVGElement", "Event",
  "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent", "MessageEvent", "Blob", "requestAnimationFrame",
  "cancelAnimationFrame", "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
/** What a send put on the clipboard. */
const copied = []
Object.defineProperty(window.navigator, "clipboard", {
  value: {
    writeText: (value) => {
      copied.push(value)
      return Promise.resolve()
    },
  },
  configurable: true,
})
// A desk is named so the desk-tab theme cases can frame the editor in one;
// no other case names its frame the desk's way, so none is in the desk.
const DESK = "http://localhost:3454"
window.__DEZZI_CONFIG__ = { apiBase: "/__dezzi", app: { url: "http://127.0.0.1:3000", name: "pricing" }, deskUrl: DESK }
globalThis.__DEZZI_CONFIG__ = window.__DEZZI_CONFIG__

/** What the panel stand-in was posted, and at which origin it was aimed. */
const toPanel = []
const panel = {
  postMessage(message, origin) {
    toPanel.push({ message, origin })
  },
}
const PANEL_ORIGIN = "https://view.sandbox.example"

function frame(parent) {
  // The window's own `parent` reads this; see jsdom's Window.
  window._parent = parent ?? window
}

function deliver(data, { source = panel, origin = PANEL_ORIGIN } = {}) {
  const event = new window.MessageEvent("message", { data, origin })
  Object.defineProperty(event, "source", { value: source })
  window.dispatchEvent(event)
}

/* ---------- the editor's server, as far as these cases reach it ---------- */

/** What `/host/attach` answers: a status, or "down" for no answer at all. */
let attach = 200
/** What `/host/state` answers. */
let stateStatus = 200
let agentReply = { ok: true, message: "Queued. Your agent picks this up the next time it checks for new notes.", changeId: "chg-1", outcome: "queued" }
/** What a chat send's record answers, or a promise of it (a slow server). */
let chatReply = { ok: true, message: "saved", outcome: "recorded" }
let mcpStatus = { url: null, listening: false, agents: 0, waiting: 0 }
const requests = []
const beacons = []
/** Commands the server hands the next poll, the polls the page opened, and its answers. */
const pollQueue = []
const polls = []
const answers = []

globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  const body = typeof init.body === "string" ? JSON.parse(init.body) : null
  requests.push({ url, method: init.method ?? "GET", body, keepalive: init.keepalive })
  const reply = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => payload })
  if (url.endsWith("/host/attach")) {
    if (attach === "down") throw new Error("connection refused")
    return reply(attach, attach === 200 ? { ok: true } : { ok: false, message: "refused" })
  }
  if (url.endsWith("/host/state")) {
    if (stateStatus === "down") throw new Error("connection refused")
    return reply(stateStatus, { ok: stateStatus === 200 })
  }
  if (url.endsWith("/agent")) return reply(200, body?.via === "chat" ? await chatReply : agentReply)
  if (url.includes("/changes?ids=")) return reply(404, { ok: false })
  if (url.endsWith("/mcp/status")) return reply(200, mcpStatus)
  // The command channel: a poll waits a moment for `pollQueue`, and an abort ends it.
  if (url.includes("/host/commands?")) {
    return new Promise((resolve, reject) => {
      const record = { open: true, aborted: false }
      polls.push(record)
      const finish = () => {
        record.open = false
        resolve(reply(200, { commands: pollQueue.splice(0) }))
      }
      const timer = setTimeout(finish, pollQueue.length ? 0 : 30)
      init.signal?.addEventListener("abort", () => {
        clearTimeout(timer)
        record.open = false
        record.aborted = true
        reject(new Error("aborted"))
      })
    })
  }
  if (url.endsWith("/host/commands/answer")) {
    answers.push(body)
    return reply(200, { ok: true })
  }
  throw new Error(`no route for ${url} in this harness`)
}
Object.defineProperty(window.navigator, "sendBeacon", {
  value: (url, blob) => {
    beacons.push({ url: String(url), blob })
    return true
  },
  configurable: true,
})

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export * as host from "./src/shell/agent-host"
      export * as desk from "./src/shell/desk"
      export { createContext } from "./src/core/context"
      export { getState, setState } from "./src/core/store"
      export { annotationsTab } from "./src/panels/inspector/tab-annotations"
      export { addAnnotation, annotations, annotationSettings, resetAnnotationsForTest, updateSettings } from "./src/annotations/store"
      export { buildAnnotationBrief, buildSelectionBrief } from "./src/annotations/output"
      export { chatPrompt, handOver, hasUnsent, resetSendForTest, sendMode, sendState, sendTarget, sessionPrompt } from "./src/annotations/handover"
      export { edits, recordEdit, resetJournalForTest } from "./src/annotations/journal"
      export { resetHistory } from "./src/core/history"
      export { pendingOptions, resetOptionsForTest } from "./src/annotations/options"
      export { installToolbar } from "./src/shell/toolbar"
    `,
    resolveDir: PACKAGE,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  logLevel: "silent",
})
const ui = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)

const toasts = []
function makeBridge() {
  return {
    store: { setActiveTool() {} },
    elementInfo(element) {
      return { tagName: element.tagName.toLowerCase(), componentName: "Hero", filePath: "/work/pricing/src/Hero.tsx", lineNumber: 12, columnNumber: 4, stack: [] }
    },
    async elementSourceAsync() {
      return { tagName: "div", componentName: "Hero", filePath: "/work/pricing/src/Hero.tsx", lineNumber: 12, columnNumber: 4, stack: [] }
    },
    async discoverFile() {
      return null
    },
    send() {},
    subscribe: () => () => {},
    toast(message, kind, action) {
      toasts.push([message, kind, action])
    },
  }
}
window.__DEZZI_BRIDGE__ = makeBridge()

let context = null
let stopLane = null

/** A fresh page: nothing frames it, nothing reported, nothing on the list. */
function reset({ framed = true } = {}) {
  stopLane?.()
  stopLane = null
  ui.host.resetAgentHostForTest()
  ui.resetSendForTest()
  ui.resetJournalForTest()
  ui.resetAnnotationsForTest()
  ui.resetHistory()
  window.localStorage.clear()
  ui.setState({ selection: [], interactive: false, annotating: false })
  toPanel.length = 0
  requests.length = 0
  beacons.length = 0
  pollQueue.length = 0
  polls.length = 0
  answers.length = 0
  ui.resetOptionsForTest()
  toasts.length = 0
  copied.length = 0
  navigations.length = 0
  scrolled.length = 0
  attach = 200
  stateStatus = 200
  agentReply = { ok: true, message: "Queued. Your agent picks this up the next time it checks for new notes.", changeId: "chg-1", outcome: "queued" }
  chatReply = { ok: true, message: "saved", outcome: "recorded" }
  mcpStatus = { url: null, listening: false, agents: 0, waiting: 0 }
  frame(framed ? panel : null)
  context = ui.createContext(makeBridge(), { overlay: null, toolbar: null, left: null, right: null })
  return context
}

const posted = (type) => toPanel.filter((entry) => entry.message.type === type)
const HELLO = { type: HOST_MESSAGES.hello, version: 1, ticket: "v1.9999999999.nonce.mac", host: "test-host", can: { message: true, context: true }, view: "panel" }

/** The same panel in an agent that gave it no way to post: Antigravity before the conversation starts. */
const HELLO_NO_CHAT = { ...HELLO, can: { message: false, context: true } }

/** A panel says hello, and the editor's server vouches for its ticket. */
async function attachPanel(hello = HELLO, from = {}) {
  ui.host.listenForAgentHost()
  deliver(hello, from)
  await settle()
}

const note = (comment = "Make the heading larger") => {
  const element = window.document.getElementById("title")
  ui.addAnnotation(
    { comment, kind: "element", rect: { x: 0, y: 0, width: 10, height: 10 }, target: null, selectedText: "" },
    element
  )
}

// ------------------------------------------------------------------ the words

console.log("\nThe words both sides spell")

await check("the editor and the panel document name every message the same", () => {
  const editor = {
    probe: ui.host.HOST_PROBE,
    hello: ui.host.HOST_HELLO,
    ready: ui.host.HOST_READY,
    refused: ui.host.HOST_REFUSED,
    unsupported: ui.host.HOST_UNSUPPORTED,
    send: ui.host.HOST_SEND,
    sendResult: ui.host.HOST_SEND_RESULT,
    context: ui.host.HOST_CONTEXT,
    command: ui.host.HOST_COMMAND,
  }
  assert.deepEqual(editor, { ...HOST_MESSAGES })
})

// ----------------------------------------------------------------- the bridge

console.log("\nThe bridge")

await check("a page nothing frames listens for no panel", async () => {
  reset({ framed: false })
  ui.host.listenForAgentHost()
  deliver(HELLO, { source: window })
  await settle()
  assert.equal(ui.host.hostBridge().kind, "none")
  assert.equal(toPanel.length, 0)
  assert.equal(requests.length, 0, "the server was asked about a panel that is not there")
})

await check("a framed page says it has loaded, and says nothing else", async () => {
  reset()
  ui.host.listenForAgentHost()
  assert.deepEqual(toPanel, [{ message: { type: HOST_MESSAGES.probe }, origin: "*" }])
  assert.equal(ui.host.canSendToChat(), false)
})

await check("a hello opens the bridge only once the server vouches for its ticket", async () => {
  reset()
  ui.host.listenForAgentHost()
  deliver(HELLO)
  assert.equal(ui.host.hostBridge().kind, "checking", "the frame was trusted before the server answered")
  assert.equal(posted(HOST_MESSAGES.ready).length, 0)
  await settle()
  const asked = requests.filter((request) => request.url.endsWith("/host/attach"))
  assert.equal(asked.length, 1)
  assert.equal(asked[0].method, "POST")
  assert.deepEqual(asked[0].body, { ticket: HELLO.ticket })
  assert.deepEqual(ui.host.hostBridge(), { kind: "attached", host: "test-host", can: { message: true, context: true }, view: "panel" })
  assert.deepEqual(posted(HOST_MESSAGES.ready), [
    { message: { type: HOST_MESSAGES.ready, version: 1, app: "pricing", page: "/pricing?plan=pro" }, origin: PANEL_ORIGIN },
  ])
  assert.equal(ui.host.canSendToChat(), true)
})

await check("a panel on an origin with no name is answered, since there is nothing to aim at", async () => {
  reset()
  await attachPanel(HELLO, { origin: "null" })
  assert.equal(posted(HOST_MESSAGES.ready)[0].origin, "*")
})

await check("the panel repeats its hello; the server is asked once", async () => {
  reset()
  ui.host.listenForAgentHost()
  deliver(HELLO)
  deliver(HELLO)
  await settle()
  deliver(HELLO)
  await settle()
  assert.equal(requests.filter((request) => request.url.endsWith("/host/attach")).length, 1)
  assert.equal(posted(HOST_MESSAGES.ready).length, 2, "a hello that came after the answer was left unanswered")
})

await check("a ticket the server refuses keeps the bridge shut, and the frame is told only that", async () => {
  for (const status of [403, 404]) {
    reset()
    attach = status
    await attachPanel()
    assert.equal(ui.host.hostBridge().kind, "refused", `a ${status} opened the bridge`)
    assert.equal(ui.host.canSendToChat(), false)
    assert.deepEqual(posted(HOST_MESSAGES.refused), [{ message: { type: HOST_MESSAGES.refused }, origin: "*" }])
    assert.equal(posted(HOST_MESSAGES.ready).length, 0)
    assert.deepEqual(await ui.host.sendToChat("the brief", "current"), { ok: false, reason: "unsupported" })
    assert.equal(posted(HOST_MESSAGES.send).length, 0, "a refused frame was handed the brief")
  }
})

await check("a server that could not be asked is not a refusal: the next hello asks again", async () => {
  reset()
  attach = "down"
  await attachPanel()
  assert.equal(ui.host.hostBridge().kind, "none")
  attach = 200
  deliver(HELLO)
  await settle()
  assert.equal(ui.host.hostBridge().kind, "attached")
})

await check("a hello from any window but the frame around the page is not one", async () => {
  reset()
  ui.host.listenForAgentHost()
  deliver(HELLO, { source: { postMessage() {} } })
  deliver({ ...HELLO, ticket: "" })
  deliver({ type: HOST_MESSAGES.hello })
  await settle()
  assert.equal(ui.host.hostBridge().kind, "none")
  assert.equal(requests.length, 0)
})

await check("a new panel document, with another ticket, is checked afresh", async () => {
  reset()
  await attachPanel()
  attach = 403
  deliver({ ...HELLO, ticket: "v1.9999999999.other.mac" })
  await settle()
  assert.equal(ui.host.hostBridge().kind, "refused", "the first ticket's welcome was extended to the second")
})

await check("a press in a framed editor takes the keyboard with it", async () => {
  // The canvas cancels the press, and with it the browser's own move of focus
  // into the frame: the keys would go on reaching the agent's chat box.
  reset()
  ui.host.listenForAgentHost()
  const focus = window.focus
  const hasFocus = window.document.hasFocus
  let focused = 0
  window.focus = () => {
    focused += 1
  }
  try {
    window.document.hasFocus = () => false
    window.dispatchEvent(new window.Event("pointerdown"))
    assert.equal(focused, 1, "a press inside the frame left the keyboard outside it")
    window.document.hasFocus = () => true
    window.dispatchEvent(new window.Event("pointerdown"))
    assert.equal(focused, 1, "a frame that already has the keyboard asked for it again")
  } finally {
    window.focus = focus
    window.document.hasFocus = hasFocus
  }

  // A tab has the keyboard already, and nothing to take it from.
  reset({ framed: false })
  ui.host.listenForAgentHost()
  window.focus = () => {
    focused += 1
  }
  try {
    window.document.hasFocus = () => false
    window.dispatchEvent(new window.Event("pointerdown"))
    assert.equal(focused, 1)
  } finally {
    window.focus = focus
    window.document.hasFocus = hasFocus
  }
})

await check("a frame with no origin of its own is told the editor cannot run there", async () => {
  reset()
  const original = Object.getOwnPropertyDescriptor(window, "origin")
  Object.defineProperty(window, "origin", { value: "null", configurable: true })
  try {
    ui.host.listenForAgentHost()
    assert.deepEqual(toPanel, [{ message: { type: HOST_MESSAGES.unsupported, reason: "opaque-origin" }, origin: "*" }])
    deliver(HELLO)
    await settle()
    assert.equal(ui.host.hostBridge().kind, "none", "it listened anyway")
  } finally {
    if (original) Object.defineProperty(window, "origin", original)
    else delete window.origin
  }
})

// ------------------------------------------------------------------ the send

console.log("\nSend to agent, beside a chat")

await check("unpicked, a send goes to the chat beside the editor in the same chat, and to MCP in a new chat without one", async () => {
  reset()
  assert.equal(ui.sendTarget(), "mcp", "in a window of its own without local agents a send uses MCP")
  assert.equal(ui.sendMode(), "new", "in a window of its own a send starts a new chat by default")
  await attachPanel()
  assert.equal(ui.sendTarget(), "panel")
  assert.equal(ui.sendMode(), "current")
  ui.updateSettings({ sendMode: "new" })
  assert.equal(ui.sendMode(), "new", "the designer's pick was overridden by where the editor is")
  reset()
  ui.updateSettings({ sendMode: "current" })
  assert.equal(ui.sendMode(), "current")
  ui.updateSettings({ sendTarget: "somewhere", sendMode: "somewhere" })
  assert.equal(ui.sendTarget(), "mcp", "a stored value that is no target was taken as one")
  assert.equal(ui.sendMode(), "new", "a stored value that is no mode was taken as one")
})

await check("with a panel, the brief goes into the chat as the designer's message", async () => {
  reset()
  await attachPanel()
  note()
  const brief = ui.buildAnnotationBrief()
  const sending = ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
  await settle()
  const [request] = posted(HOST_MESSAGES.send)
  assert.equal(request.origin, PANEL_ORIGIN, "the brief was aimed at any origin")
  assert.equal(request.message.target, "current")
  assert.equal(request.message.text, `Make these changes from Dezzi:\n\n${brief}`)
  assert.equal(ui.sendState().kind, "sending")
  deliver({ type: HOST_MESSAGES.sendResult, id: request.message.id, ok: true, target: "current", conversationId: null })
  const result = await sending
  assert.equal(result.ok, true)
  assert.equal(result.outcome, "delivered")
  assert.deepEqual(toasts, [["Sent to the same chat.", undefined]])
  assert.equal(ui.sendState().kind, "sent")

  // The durable copy, and nothing queued: the chat already has the work.
  const filed = requests.filter((entry) => entry.url.endsWith("/agent"))
  assert.equal(filed.length, 1)
  assert.equal(filed[0].body.via, "chat", "a waiting agent would be handed what the chat was given")
  assert.equal(filed[0].body.brief, brief)
  assert.equal(filed[0].body.sessionPrompt, undefined)
})

await check("a chat send registers a change: the message ends with the server's resolve note, and the items carry its id", async () => {
  reset()
  await attachPanel()
  note()
  const resolveNote = 'This is Dezzi change chg-chat-1. When the work is done, call the Dezzi MCP tool resolve_change with id "chg-chat-1".'
  chatReply = { ok: true, message: "The brief is saved to the handoff file.", handoffPath: "/tmp/x.md", changeId: "chg-chat-1", outcome: "recorded", resolveNote }
  const brief = ui.buildAnnotationBrief()
  const sending = ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
  await settle()
  const [request] = posted(HOST_MESSAGES.send)
  assert.ok(request, "the message never reached the chat")
  assert.equal(request.message.text, `Make these changes from Dezzi:\n\n${brief}\n\n---\n\n${resolveNote}`)
  deliver({ type: HOST_MESSAGES.sendResult, id: request.message.id, ok: true, target: "current", conversationId: null })
  const result = await sending
  assert.equal(result.changeId, "chg-chat-1")
  assert.equal(ui.annotations()[0].sentIn, "chg-chat-1", "the note carries no change id, so its result can never come back")
  assert.equal(ui.annotations()[0].sentAs, 1)
  assert.deepEqual(toasts, [["Sent to the same chat.", undefined]], "the receipt changed")
})

await check("a record that takes longer than 1.5 s does not hold the send: it goes without an id", async () => {
  reset()
  await attachPanel()
  note()
  let release
  chatReply = new Promise((resolve) => {
    release = () => resolve({ ok: true, message: "saved", changeId: "chg-late", outcome: "recorded", resolveNote: "late" })
  })
  const brief = ui.buildAnnotationBrief()
  const started = Date.now()
  const sending = ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
  await new Promise((resolve) => setTimeout(resolve, 1700))
  const [request] = posted(HOST_MESSAGES.send)
  assert.ok(request, "the send waited on its record past 1.5 s")
  assert.ok(Date.now() - started < 2500)
  assert.equal(request.message.text, `Make these changes from Dezzi:\n\n${brief}`, "a late note reached the chat")
  deliver({ type: HOST_MESSAGES.sendResult, id: request.message.id, ok: true, target: "current", conversationId: null })
  await sending
  release()
  assert.equal(ui.annotations()[0].sentIn, null)
  assert.ok(ui.annotations()[0].sentAt, "the chat took it, so it is still sent")
})

await check("what the chat took is stamped sent, so the button has nothing new to offer", () => {
  // Carried over from the case above. The tab disables Send to agent on this.
  assert.equal(ui.hasUnsent(), false, "the same work would go out again as if it were new")
  note("And the button, too")
  assert.equal(ui.hasUnsent(), true)
})

await check("a send for a new chat says where it actually landed", async () => {
  for (const [landed, conversationId, expected] of [
    ["new", "conv-7", "Sent to a new chat."],
    ["current", null, "Sent to the same chat. This agent can’t start a new one from the panel."],
  ]) {
    reset()
    await attachPanel()
    ui.updateSettings({ sendMode: "new" })
    note()
    const sending = ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
    await settle()
    const [request] = posted(HOST_MESSAGES.send)
    assert.equal(request.message.target, "new")
    assert.doesNotMatch(request.message.text, /^\/goal/, "a slash command for one harness was put in another's chat")
    deliver({ type: HOST_MESSAGES.sendResult, id: request.message.id, ok: true, target: landed, conversationId })
    await sending
    assert.deepEqual(toasts.at(-1), [expected, undefined])
  }
})

await check("a chat that does not take the message leaves the list unsent, and is not sent to the queue instead", async () => {
  for (const [reason, expected, asked] of [
    ["refused", /didn’t take the message, so nothing was sent/],
    ["timeout", /didn’t answer. Check the chat/],
    ["gesture", /needs a click in this panel/],
    // An agent can refuse a new chat and take the current one, so the other
    // mode is named: Antigravity starts one only from a project.
    ["refused", /didn’t start a new chat, so nothing was sent\. Choose Same chat under Each send/, "new"],
  ]) {
    reset()
    await attachPanel()
    if (asked) ui.updateSettings({ sendMode: asked })
    note()
    const sending = ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
    await settle()
    const [request] = posted(HOST_MESSAGES.send)
    deliver({ type: HOST_MESSAGES.sendResult, id: request.message.id, ok: false, reason })
    const result = await sending
    assert.equal(result.ok, false)
    assert.equal(result.outcome, null)
    assert.match(toasts.at(-1)[0], expected)
    assert.equal(toasts.at(-1)[1], "error")
    assert.equal(ui.sendState().kind, "failed")
    assert.equal(
      requests.filter((entry) => entry.url.endsWith("/agent") && entry.body.via !== "chat").length,
      0,
      "the chat may have it after all, and an agent would then do the work twice"
    )
    // Still unsent, so the button comes back for another try.
    const retry = ui.handOver({ apiBase: "/__dezzi", toast: () => {} })
    await settle()
    assert.equal(posted(HOST_MESSAGES.send).length, 2)
    deliver({ type: HOST_MESSAGES.sendResult, id: posted(HOST_MESSAGES.send)[1].message.id, ok: true, target: "current" })
    await retry
  }
})

await check("a result for a send that is not out is ignored", async () => {
  reset()
  await attachPanel()
  deliver({ type: HOST_MESSAGES.sendResult, id: "send-999", ok: true, target: "current" })
  await settle()
  assert.equal(ui.sendState().kind, "idle")
})

console.log("\nSend to agent, with no chat beside it")

await check("without a panel the send goes to the queue: a new session by default, as it always has", async () => {
  reset({ framed: false })
  note()
  const brief = ui.buildAnnotationBrief()
  await ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
  const [filed] = requests.filter((entry) => entry.url.endsWith("/agent"))
  assert.equal(filed.body.via, undefined)
  assert.equal(filed.body.sessionPrompt, `/goal get those done: ${brief}`)
  assert.equal(toPanel.length, 0)
  assert.match(toasts.at(-1)[0], /^Queued\. Your agent picks this up the next time it checks for new notes\./)
})

await check("in a panel that may not post, the send is queued and the designer is told to paste it", async () => {
  reset()
  await attachPanel(HELLO_NO_CHAT)
  assert.equal(ui.sendTarget(), "panel")
  assert.equal(ui.sendMode(), "new", "a chat that takes no message defaults to a new chat")
  note()
  const brief = ui.buildAnnotationBrief()
  const result = await ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
  assert.equal(posted(HOST_MESSAGES.send).length, 0, "a panel that cannot post was asked to")
  const [filed] = requests.filter((entry) => entry.url.endsWith("/agent"))
  assert.equal(filed.body.via, undefined, "the send was only filed, so an agent that is waiting would never get it")
  assert.equal(result.outcome, "queued")
  // What the panel would have posted, for the chat beside it: no slash
  // command, which means something in one agent and nothing in the rest.
  assert.deepEqual(copied, [`Make these changes from Dezzi:\n\n${brief}`])
  assert.deepEqual(toasts, [
    ["This panel can’t post in your agent’s chat, so the brief is on the clipboard. Paste it into the chat.", "info"],
  ])

  // An agent that WAS waiting has it, and the server's own words say so.
  reset()
  await attachPanel(HELLO_NO_CHAT)
  agentReply = { ok: true, message: "Delivered to your agent — it was waiting.", changeId: "chg-2", outcome: "delivered" }
  note()
  await ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
  assert.match(toasts.at(-1)[0], /^Delivered to your agent — it was waiting\. Also copied to the clipboard\.$/)
})

await check("picked for the same chat, the queue is sent no session prompt: that is how it says do it here", async () => {
  reset({ framed: false })
  ui.updateSettings({ sendMode: "current" })
  note()
  // Read before the send: afterwards the note says it was sent before.
  const brief = ui.buildAnnotationBrief()
  await ui.handOver({ apiBase: "/__dezzi", toast: () => {} })
  const [filed] = requests.filter((entry) => entry.url.endsWith("/agent"))
  assert.equal(filed.body.sessionPrompt, undefined)
  assert.equal(filed.body.brief, brief)
})

// ---------------------------------------------------------------- the report

console.log("\nWhat is selected")

await check("the selection is said in the brief's own words", () => {
  reset()
  const button = window.document.querySelector(".cta")
  const said = ui.buildSelectionBrief([button])
  // Plain words that name the element: an agent's window shows the start of
  // this line as the label of the context it attaches.
  assert.match(said, /^Selected in Dezzi: button/, "the first line is not a label a designer could read")
  assert.match(said, /\*\*Page:\*\* \/pricing\?plan=pro/)
  assert.match(said, /\*\*App:\*\* pricing/)
  assert.match(said, /\*\*URL:\*\* http:\/\/localhost:3000\/pricing\?plan=pro/, "the app's own address, not the editor's port")
  assert.match(said, /### 1\. /)
  assert.match(said, /\*\*Source:\*\* src\/Hero\.tsx:12:4/, "the absolute path was not cut to the project")
  assert.match(said, /\*\*React:\*\* <Hero>/)
  assert.match(said, /\*\*Classes:\*\* .*cta/)
  assert.equal(ui.buildSelectionBrief([]), "")
  const many = Array.from({ length: 7 }, () => button)
  assert.match(ui.buildSelectionBrief(many), /^Selected in Dezzi: 7 elements\n/)
  assert.match(ui.buildSelectionBrief(many), /2 more elements selected\.$/)
})

await check("the page tells its server what is selected, panel or not", async () => {
  reset({ framed: false })
  stopLane = ui.host.installAgentHost(context)
  await settle(260)
  const first = requests.filter((entry) => entry.url.endsWith("/host/state"))
  assert.equal(first.length, 1, "a page that just opened did not say so")
  assert.equal(first[0].body.selected, 0)
  assert.equal(first[0].body.selection, "")
  assert.equal(first[0].body.url, "http://localhost:3000/pricing?plan=pro")
  assert.equal(first[0].body.title, "Pricing")
  assert.equal(first[0].body.host, null)

  context.select(window.document.querySelector(".cta"))
  context.select(window.document.getElementById("title"))
  await settle(260)
  const reports = requests.filter((entry) => entry.url.endsWith("/host/state"))
  assert.equal(reports.length, 2, "two selections in a row were two reports")
  assert.equal(reports[1].body.selected, 1)
  assert.match(reports[1].body.selection, /Selected in Dezzi/)

  // The same selection again says nothing new.
  context.select(window.document.getElementById("title"))
  await settle(260)
  assert.equal(requests.filter((entry) => entry.url.endsWith("/host/state")).length, 2)
})

await check("with a panel, the selection is also its context, and clearing it clears that", async () => {
  reset()
  await attachPanel()
  stopLane = ui.host.installAgentHost(context)
  context.select(window.document.querySelector(".cta"))
  await settle(260)
  const contexts = posted(HOST_MESSAGES.context)
  assert.match(contexts.at(-1).message.text, /Selected in Dezzi/)
  assert.equal(contexts.at(-1).origin, PANEL_ORIGIN)
  assert.equal(requests.filter((entry) => entry.url.endsWith("/host/state")).at(-1).body.host, "test-host")
  context.select(null)
  await settle(260)
  assert.equal(posted(HOST_MESSAGES.context).at(-1).message.text, "")
})

await check("a panel that cannot take context is sent none", async () => {
  reset()
  await attachPanel({ ...HELLO, can: { message: true, context: false } })
  stopLane = ui.host.installAgentHost(context)
  context.select(window.document.querySelector(".cta"))
  await settle(260)
  assert.equal(posted(HOST_MESSAGES.context).length, 0)
})

await check("an editor server from before the route is asked once, then left alone", async () => {
  reset({ framed: false })
  stateStatus = 404
  stopLane = ui.host.installAgentHost(context)
  await settle(260)
  context.select(window.document.querySelector(".cta"))
  await settle(260)
  assert.equal(requests.filter((entry) => entry.url.endsWith("/host/state")).length, 1)
  window.dispatchEvent(new window.Event("pagehide"))
  assert.equal(beacons.length, 0)
})

await check("a page that leaves says so, so its selection is not reported after it", async () => {
  reset({ framed: false })
  stopLane = ui.host.installAgentHost(context)
  await settle(260)
  window.dispatchEvent(new window.Event("pagehide"))
  assert.equal(beacons.length, 1)
  assert.match(beacons[0].url, /\/host\/state$/)
  assert.equal(beacons[0].blob.type, "application/json", "a beacon of any other type is refused by the routes")
})

// --------------------------------------------------------------- the commands

console.log("\nWhat the agent asks for")

const command = (payload) => deliver({ type: HOST_MESSAGES.command, command: payload })

await check("a selector the agent names is selected, in the mode that shows it", async () => {
  reset()
  await attachPanel()
  stopLane = ui.host.installAgentHost(context)
  ui.setState({ interactive: true })
  command({ kind: "select", selector: ".cta" })
  const button = window.document.querySelector(".cta")
  assert.equal(ui.getState().selection[0]?.element, button)
  assert.equal(ui.getState().interactive, false, "the agent pointed at something in a mode that draws no selection")
  assert.equal(ui.getState().inspectorTab, "design")
  assert.deepEqual(scrolled, [button])
})

await check("a selector that is not on the page, is not one, or names the editor's own chrome is said, not obeyed", async () => {
  reset()
  await attachPanel()
  stopLane = ui.host.installAgentHost(context)
  for (const selector of [".missing", "][", "#panel-button"]) {
    toasts.length = 0
    command({ kind: "select", selector })
    assert.equal(ui.getState().selection.length, 0, `${selector} selected something`)
    assert.match(toasts[0][0], /Your agent asked to select .* which is not on this page/)
  }
})

await check("a command is taken only from an admitted panel, and only in a shape that is one", async () => {
  reset()
  ui.host.listenForAgentHost()
  stopLane = ui.host.installAgentHost(context)
  command({ kind: "select", selector: ".cta" })
  assert.equal(ui.getState().selection.length, 0, "a frame that showed no ticket moved the selection")
  await attachPanel()
  for (const payload of [null, {}, { kind: "select" }, { kind: "select", selector: 7 }, { kind: "eval", code: "1" }]) command(payload)
  for (const path of ["//evil.example/x", "https://evil.example", "javascript:alert(1)", "pricing"]) command({ kind: "navigate", path })
  assert.equal(ui.getState().selection.length, 0)
  assert.equal(navigations.length, 0, "a path that leaves the app was followed")
})

await check("a page the agent asks for is opened, unless that would lose unsent edits", async () => {
  reset()
  await attachPanel()
  stopLane = ui.host.installAgentHost(context)
  ui.recordEdit({
    element: window.document.getElementById("title"),
    property: "color",
    from: "black",
    to: "red",
    selector: "#title",
  })
  assert.equal(ui.edits().length, 1)
  command({ kind: "navigate", path: "/checkout" })
  assert.equal(navigations.length, 0, "the agent's request discarded the designer's edit")
  assert.equal(toasts.at(-1)[0].title, "Your agent asked to open /checkout")
  assert.match(toasts.at(-1)[0].description, /Send or discard your unsent edits first/)

  ui.resetJournalForTest()
  command({ kind: "navigate", path: "/checkout" })
  assert.equal(navigations.length, 1)
})

await check("a command that arrives before the editor has mounted is run when it has", async () => {
  reset()
  await attachPanel()
  command({ kind: "select", selector: ".cta" })
  assert.equal(ui.getState().selection.length, 0)
  stopLane = ui.host.installAgentHost(context)
  assert.equal(ui.getState().selection[0]?.element, window.document.querySelector(".cta"))
})

// ------------------------------------------------- commands without a panel

console.log("\nCommands without a panel")

/** Makes the page ask mcp/status now rather than in four seconds (after the first ask has landed). */
const recheck = async () => {
  await settle(20)
  window.document.dispatchEvent(new window.Event("visibilitychange"))
  await settle(20)
}
const openPolls = () => polls.filter((poll) => poll.open).length

await check("the page keeps a command poll open only while an agent is attached", async () => {
  reset({ framed: false })
  stopLane = ui.host.installAgentHost(context)
  await settle(20)
  assert.equal(polls.length, 0, "the page polled with no agent attached")
  mcpStatus = { ...mcpStatus, agents: 1 }
  await recheck()
  assert.equal(openPolls(), 1, "an attached agent did not open the poll")
  await settle(80)
  assert.ok(polls.length >= 2, "a poll that answered was not followed by the next")
  assert.equal(openPolls(), 1, "more than one poll was open at once")
  mcpStatus = { ...mcpStatus, agents: 0 }
  await recheck()
  await settle(60)
  assert.equal(openPolls(), 0, "the poll stayed open after the agent left")
  assert.ok(polls.some((poll) => poll.aborted), "the open poll was not ended when the agent left")
})

await check("a command from the poll runs once, even when the panel sends it too, and is answered once", async () => {
  reset()
  await attachPanel()
  stopLane = ui.host.installAgentHost(context)
  mcpStatus = { ...mcpStatus, agents: 1 }
  await recheck()
  const button = window.document.querySelector(".cta")
  pollQueue.push({ id: "cmd-7", kind: "select", selector: ".cta" })
  await settle(60)
  command({ id: "cmd-7", kind: "select", selector: ".cta" })
  await settle(20)
  assert.deepEqual(scrolled, [button], "the same command ran twice")
  assert.deepEqual(answers, [{ id: "cmd-7", result: { found: true, page: "/pricing?plan=pro" } }])
  pollQueue.push({ id: "cmd-8", kind: "select", selector: ".missing" })
  await settle(60)
  assert.deepEqual(answers.at(-1), { id: "cmd-8", result: { found: false, page: "/pricing?plan=pro" } })
})

await check("a page change the agent asks for is answered, refused while edits are unsent", async () => {
  reset({ framed: false })
  stopLane = ui.host.installAgentHost(context)
  mcpStatus = { ...mcpStatus, agents: 1 }
  await recheck()
  ui.recordEdit({ element: window.document.getElementById("title"), property: "color", from: "black", to: "red" })
  pollQueue.push({ id: "cmd-9", kind: "navigate", path: "/checkout" })
  await settle(60)
  assert.deepEqual(answers.at(-1), { id: "cmd-9", result: { ok: false, page: "/pricing?plan=pro", reason: "unsent" } })
  assert.equal(navigations.length, 0)
})

await check("options from the poll show on the page, and the pick is the answer", async () => {
  reset({ framed: false })
  stopLane = ui.host.installAgentHost(context)
  mcpStatus = { ...mcpStatus, agents: 1 }
  await recheck()
  pollQueue.push({
    id: "cmd-10",
    kind: "propose",
    selector: "#title",
    change: "chg-1-abc",
    options: [
      { name: "Roomy", styles: { padding: "24px" } },
      { name: "Compact", styles: { padding: "8px" } },
    ],
  })
  await settle(60)
  const bar = window.document.querySelector(".de-agent-options")
  assert.ok(bar, "no options bar")
  assert.equal(ui.pendingOptions("chg-1-abc"), 2, "the change's row cannot tell options are waiting")
  bar.querySelector('[data-de-option="1"]').click()
  await settle(20)
  const last = answers.at(-1)
  assert.equal(last.id, "cmd-10")
  assert.equal(last.result.picked, "Compact")
  assert.deepEqual(last.result.edit.map((change) => [change.property, change.to]), [["padding", "8px"]])
  assert.equal(ui.pendingOptions("chg-1-abc"), 0)
})

await check("the report says what is unsent, as the next brief, after a burst of changes settles", async () => {
  reset({ framed: false })
  stopLane = ui.host.installAgentHost(context)
  await settle(260)
  requests.length = 0
  note("Make the heading larger")
  note("Tighten the button")
  await settle(120)
  assert.equal(requests.filter((request) => request.url.endsWith("/host/state")).length, 0, "the unsent report did not wait for the burst to settle")
  await settle(260)
  const reports = requests.filter((request) => request.url.endsWith("/host/state"))
  assert.equal(reports.length, 1, `${reports.length} reports for one burst`)
  assert.equal(reports[0].body.unsent.count, 2)
  assert.equal(reports[0].body.notes, 2)
  assert.equal(reports[0].body.edits, 0)
  assert.match(reports[0].body.unsent.brief, /### 2\./)
  assert.match(reports[0].body.unsent.brief, /Tighten the button/)
})

await check("list_unsent and handOver keep standard locations even when outputDetail is compact", async () => {
  reset({ framed: false })
  ui.updateSettings({ outputDetail: "compact" })
  stopLane = ui.host.installAgentHost(context)
  await settle(260)
  requests.length = 0
  note("Check the icon position")
  await settle(340)
  const report = requests.filter((request) => request.url.endsWith("/host/state")).at(-1)
  assert.equal(report.body.unsent.count, 1)
  assert.match(report.body.unsent.brief, /^### 1\. /m, "list_unsent was stripped to compact")
  assert.match(report.body.unsent.brief, /^\*\*Location:\*\* /m, "list_unsent omitted **Location:**")
  await ui.handOver({ apiBase: "/__dezzi", toast: () => {} })
  const sent = requests.filter((request) => request.url.endsWith("/agent")).at(-1)
  assert.match(sent.body.brief, /^### 1\. /m, "handOver was stripped to compact")
  assert.match(sent.body.brief, /^\*\*Location:\*\* /m, "handOver omitted **Location:**")
})

await check("a failed host/state post retries on recovery and clears keepalive past 60 KB", async () => {
  reset({ framed: false })
  stopLane = ui.host.installAgentHost(context)
  await settle(260)
  requests.length = 0
  stateStatus = 500
  note("Transient server failure")
  await settle(340)
  const failedAttempt = requests.filter((request) => request.url.endsWith("/host/state"))
  assert.equal(failedAttempt.length, 1)
  stateStatus = 200
  await settle(600)
  const retried = requests.filter((request) => request.url.endsWith("/host/state"))
  assert.ok(retried.length >= 2, "failed host/state report did not retry")
  assert.equal(retried.at(-1).body.unsent.count, 1)
  // An oversized brief drops keepalive so Chromium does not reject the fetch at 64 KiB.
  requests.length = 0
  note("x".repeat(62 * 1024))
  await settle(340)
  const large = requests.filter((request) => request.url.endsWith("/host/state")).at(-1)
  assert.equal(large.keepalive, false)
})

// ----------------------------------------------------------- the Changes tab

console.log("\nThe Changes tab")

// Settings only: the MCP section above it has a row drawn the same way.
const settingRows = (tab) =>
  Array.from(tab.node.querySelectorAll(".de-ann-settings-body .de-ann-setting")).map(
    (row) => row.querySelector(".de-ann-setting-label").textContent
  )

await check("Connect to and Each send live in the unified Agent section, and Each send offers Same chat and New chat", () => {
  reset({ framed: false })
  const tab = ui.annotationsTab(context)
  tab.update()
  assert.deepEqual(settingRows(tab).slice(0, 1), ["Brief detail"])
  const targetMenu = tab.node.querySelector(".de-mcp .de-ann-send-to select")
  assert.equal(targetMenu.getAttribute("aria-label"), "Connect to")
  assert.equal(targetMenu.value, "mcp")
  const modeMenu = tab.node.querySelector(".de-mcp .de-ann-send-mode select")
  assert.equal(modeMenu.getAttribute("aria-label"), "Each send")
  assert.deepEqual(Array.from(modeMenu.options).map((option) => [option.value, option.textContent]), [
    ["current", "Same chat"],
    ["new", "New chat"],
  ])
  assert.equal(modeMenu.value, "new", "outside a panel the default is a new chat")
  const label = tab.node.querySelector(".de-ann-send-mode .de-ann-setting-label")
  assert.equal(modeMenu.getAttribute("aria-description"), label.getAttribute("data-de-tip"), "the menu does not describe itself")
  modeMenu.value = "current"
  modeMenu.dispatchEvent(new window.Event("change"))
  assert.equal(ui.annotationSettings().sendMode, "current")
})

await check("beside a chat the menu shows the host chat in Same chat mode, and the button reflects it", async () => {
  reset()
  const tab = ui.annotationsTab(context)
  note()
  tab.update()
  await settle()
  const button = tab.node.querySelector(".de-button--primary")
  assert.equal(button.hidden, true, "with no agent anywhere there is nobody to send to")
  await attachPanel()
  assert.equal(button.hidden, false, "the chat beside the editor is an agent to send to")
  assert.equal(button.disabled, false)
  assert.equal(button.textContent, "Send to chat")
  assert.equal(tab.node.querySelector(".de-ann-send-to select").value, "panel")
  assert.equal(tab.node.querySelector(".de-ann-send-mode select").value, "current")
})

await check("in a panel that may not post, the button is still there and Each send shows New chat", async () => {
  reset()
  const tab = ui.annotationsTab(context)
  note()
  tab.update()
  await settle()
  const button = tab.node.querySelector(".de-button--primary")
  await attachPanel(HELLO_NO_CHAT)
  assert.equal(button.hidden, false, "an agent's own panel is an agent to send to, chat or no chat")
  assert.equal(tab.node.querySelector(".de-ann-send-to select").value, "panel")
  assert.equal(tab.node.querySelector(".de-ann-send-mode select").value, "new")
  assert.equal(button.textContent, "Start new chat")
})

// -------------------------------------------------------------- the host's theme

console.log("\nThe host's theme")

/*
 * Journey (c), item 1: in a light agent the panel opened with a dark inspector
 * and toolbar until the designer pressed the theme button. The panel's hello
 * carries the host's theme; the chrome follows it while the designer has not
 * chosen, and a choice still wins and is kept.
 */
const themeOf = () => window.document.documentElement.getAttribute("data-de-theme")

/** The toolbar on a fresh page, with its own slot, as `index.ts` mounts it. */
function mountToolbar() {
  const slot = window.document.createElement("div")
  slot.setAttribute("data-dezzi", "")
  window.document.body.append(slot)
  const bar = ui.createContext(makeBridge(), { overlay: null, toolbar: slot, left: null, right: null })
  ui.installToolbar(bar)
  const button = () => [...slot.querySelectorAll("button")].find((node) => /Switch to (light|dark) mode/.test(node.getAttribute("aria-label") ?? ""))
  return { slot, button }
}

await check("the host's theme is read from the panel's hello, and only once the ticket checks out", async () => {
  reset()
  ui.host.listenForAgentHost()
  // A ticket the server refuses: its theme is never taken, even once the
  // check has had its turn (round 6 review S5: the case asserted before the
  // check could run, so it passed on timing alone).
  attach = 403
  deliver({ ...HELLO, theme: "light" })
  await settle()
  assert.equal(ui.host.hostBridge().kind, "refused")
  assert.equal(ui.host.hostTheme(), null, "a theme was taken from a panel whose ticket was refused")
  attach = 200
  deliver({ ...HELLO, ticket: "v1.9999999999.second.mac", theme: "light" })
  await settle()
  assert.equal(ui.host.hostTheme(), "light")
  deliver({ ...HELLO, theme: "nonsense" })
  await settle()
  assert.equal(ui.host.hostTheme(), null, "a theme the editor has no palette for was taken")
})

await check("a refused panel's light theme leaves the chrome as it was", async () => {
  reset()
  window.document.documentElement.removeAttribute("data-de-theme")
  const { slot } = mountToolbar()
  attach = 403
  await attachPanel({ ...HELLO, theme: "light" })
  assert.equal(ui.host.hostBridge().kind, "refused")
  assert.equal(themeOf(), "dark", "a panel whose ticket was refused set the chrome's theme")
  slot.remove()
})

await check("in a light host the chrome opens light, with no press of the theme button", async () => {
  reset()
  window.document.documentElement.removeAttribute("data-de-theme")
  const { slot, button } = mountToolbar()
  assert.equal(themeOf(), "dark", "a browser tab with no choice opens dark, as before")
  await attachPanel({ ...HELLO, theme: "light" })
  assert.equal(themeOf(), "light", "the chrome stayed dark in a light host")
  assert.equal(button().getAttribute("aria-label"), "Switch to dark mode", "the button still offers the theme the chrome was already in")
  assert.equal(window.localStorage.getItem("dezzi:theme"), null, "following the host stored a choice nobody made")
  assert.equal(window.localStorage.getItem("dezzi:theme:panel"), null, "following the host stored a choice nobody made")
  // The host's own switch arrives as one more hello.
  deliver({ ...HELLO, theme: "dark" })
  await settle()
  assert.equal(themeOf(), "dark", "the chrome did not follow the host's change")
  slot.remove()
})

await check("a press of the theme button wins over the host and is kept", async () => {
  reset()
  const { slot, button } = mountToolbar()
  await attachPanel({ ...HELLO, theme: "light" })
  assert.equal(themeOf(), "light")
  button().click()
  assert.equal(themeOf(), "dark")
  // Kept for the panel: a browser tab's choice is its own (round 6 review M3).
  assert.equal(window.localStorage.getItem("dezzi:theme:panel"), "dark")
  assert.equal(window.localStorage.getItem("dezzi:theme"), null, "a press in the panel became the browser tab's choice")
  deliver({ ...HELLO, theme: "light" })
  await settle()
  assert.equal(themeOf(), "dark", "the host's theme overrode the designer's choice")
  slot.remove()
  // The next load: the stored choice, not the host's theme.
  ui.host.resetAgentHostForTest()
  frame(panel)
  const again = mountToolbar()
  await attachPanel({ ...HELLO, ticket: "v1.9999999999.other.mac", theme: "light" })
  assert.equal(themeOf(), "dark", "a stored choice lost to the host on the next load")
  again.slot.remove()
})

/*
 * Round 6 review M3: the choice was one key for the editor's origin, which a
 * browser tab, a desk tab and an agent panel all share, so a press made once
 * in a browser tab won in every panel for good.
 */
await check("a choice made in a browser tab does not stop the panel following a light host", async () => {
  reset()
  window.localStorage.setItem("dezzi:theme", "dark")
  const { slot } = mountToolbar()
  await attachPanel({ ...HELLO, theme: "light" })
  assert.equal(themeOf(), "light", "a browser tab's old choice beat the agent's light window")
  slot.remove()
})

await check("a plain browser tab still opens on its own stored choice", async () => {
  reset({ framed: false })
  window.localStorage.setItem("dezzi:theme", "light")
  const { slot } = mountToolbar()
  assert.equal(themeOf(), "light", "a browser tab lost the choice it had before the split")
  window.localStorage.setItem("dezzi:theme", "dark")
  slot.remove()
  const again = mountToolbar()
  assert.equal(themeOf(), "dark")
  again.slot.remove()
})

/*
 * Round 6 review M2: on a light Mac the desk's strip and Home turned light and
 * every editor tab stayed dark. The desk posts its scheme
 * (desktop/mac/shell-page.mjs, checked in desk-cases); the editor follows it
 * while nobody chose a theme in a desk tab, by the host theme's path.
 */
const deskWindow = { postMessage() {} }
function inDesk() {
  reset({ framed: false })
  ui.desk.resetDeskThemeForTest()
  window.name = "dezzi-desk:1"
  frame(deskWindow)
}
function leaveDesk() {
  window.name = ""
  ui.desk.resetDeskThemeForTest()
  frame(null)
}
let followingDesk = false
const deskSays = (theme, { source = deskWindow, origin = DESK } = {}) => {
  if (!followingDesk) {
    ui.desk.followDeskName()
    followingDesk = true
  }
  deliver({ type: "dezzi-desk:theme", theme }, { source, origin })
}

await check("an editor in a desk tab follows the desk's light or dark, and stores nothing", async () => {
  inDesk()
  try {
    const { slot, button } = mountToolbar()
    assert.equal(themeOf(), "dark", "a desk tab opened light before the desk said anything")
    deskSays("light")
    assert.equal(themeOf(), "light", "the editor stayed dark under a light desk")
    assert.equal(button().getAttribute("aria-label"), "Switch to dark mode")
    assert.equal(window.localStorage.getItem("dezzi:theme:desk"), null, "following the desk stored a choice")
    assert.equal(window.localStorage.getItem("dezzi:theme"), null, "following the desk stored a choice")
    deskSays("dark")
    assert.equal(themeOf(), "dark", "the editor did not follow the Mac turning dark")
    slot.remove()
  } finally {
    leaveDesk()
  }
})

await check("only the desk around the frame sets its theme: another origin or window is ignored", async () => {
  inDesk()
  try {
    const { slot } = mountToolbar()
    deskSays("light", { origin: "http://localhost:3999" })
    assert.equal(themeOf(), "dark", "a page on another port set the editor's theme")
    deskSays("light", { source: { postMessage() {} } })
    assert.equal(themeOf(), "dark", "a window that does not frame the editor set its theme")
    slot.remove()
  } finally {
    leaveDesk()
  }
})

await check("in a desk tab, a press there wins over the desk; a browser tab's choice does not", async () => {
  inDesk()
  try {
    window.localStorage.setItem("dezzi:theme", "dark")
    const first = mountToolbar()
    deskSays("light")
    assert.equal(themeOf(), "light", "a browser tab's choice beat the desk")
    first.button().click()
    assert.equal(themeOf(), "dark")
    assert.equal(window.localStorage.getItem("dezzi:theme:desk"), "dark", "the desk tab's choice was not kept for desk tabs")
    deskSays("dark")
    deskSays("light")
    assert.equal(themeOf(), "dark", "the desk overrode a choice made in a desk tab")
    first.slot.remove()
    // The next load keeps it.
    ui.desk.resetDeskThemeForTest()
    const again = mountToolbar()
    deskSays("light")
    assert.equal(themeOf(), "dark", "a desk tab's stored choice lost to the desk on the next load")
    again.slot.remove()
  } finally {
    leaveDesk()
  }
})

/*
 * Round 6 re-review N2: until the desk's message came, a desk tab painted the
 * browser tab's old choice, or dark, so on a light Mac every load flashed dark.
 * The desk frames its tabs with `color-scheme: light dark`, so the frame's own
 * media query already reads the Mac's appearance for the first paint.
 */
await check("a desk tab paints the Mac's appearance before the desk speaks, not a browser tab's old choice", async () => {
  inDesk()
  const media = (light) => (query) => ({ matches: query === "(prefers-color-scheme: light)" ? light : false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  const had = Object.getOwnPropertyDescriptor(window, "matchMedia")
  try {
    window.localStorage.setItem("dezzi:theme", "dark")
    Object.defineProperty(window, "matchMedia", { value: media(true), configurable: true, writable: true })
    const first = mountToolbar()
    assert.equal(themeOf(), "light", "a desk tab on a light Mac painted dark before the desk spoke")
    first.slot.remove()
    window.localStorage.setItem("dezzi:theme", "light")
    window.matchMedia = media(false)
    const second = mountToolbar()
    assert.equal(themeOf(), "dark", "a desk tab on a dark Mac painted a browser tab's light choice")
    // The desk's word still wins once it comes.
    deskSays("light")
    assert.equal(themeOf(), "light")
    second.slot.remove()
  } finally {
    if (had) Object.defineProperty(window, "matchMedia", had)
    else delete window.matchMedia
    leaveDesk()
  }
})

await check("in a desk tab, toggling tells the desk and stores deskTheme, and an explicit switch from another desk tab wins", async () => {
  const sentToDesk = []
  const spyDesk = { postMessage: (message, target) => sentToDesk.push({ message, target }) }
  reset({ framed: false })
  ui.desk.resetDeskThemeForTest()
  window.name = "dezzi-desk:1"
  frame(spyDesk)
  try {
    const { slot, button } = mountToolbar()
    deskSays("light", { source: spyDesk })
    assert.equal(themeOf(), "light")
    button().click()
    assert.equal(themeOf(), "dark")
    assert.deepEqual(sentToDesk.at(-1), { message: { type: "dezzi-desk:theme", theme: "dark" }, target: DESK })
    assert.equal(JSON.parse(window.localStorage.getItem("dezzi.appearance")).deskTheme, "dark")
    // An explicit relay from another desk tab overrides this tab's earlier click and updates storage.
    deliver({ type: "dezzi-desk:theme", theme: "light", explicit: true }, { source: spyDesk, origin: DESK })
    assert.equal(themeOf(), "light", "an explicit switch from another desk tab did not reach this tab")
    assert.equal(window.localStorage.getItem("dezzi:theme:desk"), "light")
    assert.equal(JSON.parse(window.localStorage.getItem("dezzi.appearance")).deskTheme, "light")
    // A plain OS message still does not override the explicit choice.
    deskSays("dark", { source: spyDesk })
    assert.equal(themeOf(), "light")
    slot.remove()
  } finally {
    leaveDesk()
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
