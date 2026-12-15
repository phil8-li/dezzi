/**
 * The agent Dezzi starts itself, as the page shows it (roadmap phase 2,
 * section 5): the agent in Send to, the send, the rows' Stopped and Undone, the
 * run card, and the brief.
 *
 * The server half (`via: "run"`, the run routes) is another lane's, so these
 * cases answer `fetch` with the contract's shapes (PHASE2-SPEC section 3), the
 * way `change-state-cases.mjs` answers `GET /changes`.
 *
 * Timers run at a hundredth of their delay, so a one-second poll is ten
 * milliseconds of wall time.
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR as PACKAGE } from "./host.mjs"

const dom = new JSDOM('<!doctype html><html><body><main id="app"></main></body></html>', {
  pretendToBeVisual: true,
  url: "http://localhost/pricing",
})
const { window } = dom
window.document.elementsFromPoint = () => []
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement",
  "SVGSVGElement", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "location",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
const clipboard = []
Object.defineProperty(window.navigator, "clipboard", {
  value: { writeText: (text) => (clipboard.push(text), Promise.resolve()) },
  configurable: true,
})

const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn, ms = 0, ...rest) => realSetTimeout(fn, Math.ceil(ms / 100), ...rest)
const wait = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms))
const settle = () => wait(8)

/* ---------- the editor's server, as far as these cases reach it ---------- */

const CLOUDCODE = { id: "cloudcode", name: "CloudCode" }
const JETSKI = { id: "jetski", name: "JetSki" }
let agentsRoute = () => ({ status: 200, body: { agents: [CLOUDCODE, JETSKI] } })
let connectRoute = (_body) => ({ status: 200, body: { ok: true, agent: { id: "jetski", name: "JetSki", state: "connected", version: null, needs: null } } })
let mcpStatus = { url: "http://127.0.0.1:5747/mcp", listening: true, agents: 0, waiting: 0 }
/** What `/changes` answers, by id; missing ids are unknown. */
let changes = {}
let agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-run", runId: "run_1", outcome: "started" }
let stopReply = { ok: true }
let permissionReply = { ok: true }
let replyReply = { ok: true, changeId: "chg-run", runId: "run_2", agentName: "CloudCode" }
let undoReply = { ok: true, restored: ["src/a.tsx", "src/b.tsx"], skipped: [], message: "Put 2 files back." }
let logReply = { status: 200, body: { run: { id: "run_1", state: "working", text: "Raised the padding.", steps: [{ id: "c1", title: "Edit src/a.tsx", kind: "edit", status: "completed", paths: [] }] } } }
const calls = []

globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  const body = typeof init.body === "string" ? JSON.parse(init.body) : null
  calls.push({ url, body })
  const reply = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => payload })
  if (url.endsWith("/mcp/status")) return reply(200, mcpStatus)
  if (url.endsWith("/agent/agents") || url.includes("/agent/agents?")) {
    const answer = init.method === "POST" ? connectRoute(body) : agentsRoute(url)
    return reply(answer.status, answer.body)
  }
  if (url.includes("/changes?ids=")) {
    const ids = decodeURIComponent(url.split("ids=")[1]).split(",")
    return reply(200, { changes: ids.map((id) => changes[id] ?? change(id, "unknown")) })
  }
  if (url.endsWith("/agent/run/stop")) return reply(200, stopReply)
  if (url.endsWith("/agent/run/permission")) return reply(200, permissionReply)
  if (url.endsWith("/agent/run/reply")) return reply(200, replyReply)
  if (url.endsWith("/agent/run/undo")) return reply(200, undoReply)
  if (url.includes("/agent/run?id=")) return reply(logReply.status, logReply.body)
  if (url.endsWith("/agent")) return reply(200, agentReply)
  throw new Error(`no route for ${url} in this harness`)
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createWriter } from "./src/core/writer"
      export { createContext } from "./src/core/context"
      export { annotationsTab } from "./src/panels/inspector/tab-annotations"
      export { elapsed, stepTitleParts, withoutQuestion } from "./src/panels/inspector/run-card"
      export { annotationsCss } from "./src/core/css/annotations"
      export { addAnnotation, annotations, annotationSettings, resetAnnotationsForTest, updateSettings } from "./src/annotations/store"
      export { buildAnnotationBrief, outboxItems } from "./src/annotations/output"
      export { agentGroup, agentGroupKey, briefItems, handOver, hasUnsent, resetSendForTest, retryLastSend, sendMode, sendReachable, sendTarget } from "./src/annotations/handover"
      export { edits, recordEdit, resetJournalForTest, editElement } from "./src/annotations/journal"
      export { resetComponentUsageForTest } from "./src/core/component-usage"
      export { elementKey } from "./src/core/store"
      export { resetHistory } from "./src/core/history"
      export { itemState, rowView, settleMessage, setChangeStateForTest, resetChangeStatesForTest, changeInfo } from "./src/annotations/change-state"
      export { cardRun, refreshAgents, resetAgentRunForTest, noteMcpAgent } from "./src/annotations/agent-run"
      export { probeAll, resetLandingForTest } from "./src/annotations/landing"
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
    elementInfo: () => ({ tagName: "div", componentName: "Fixture", filePath: "", lineNumber: 0, columnNumber: 0, stack: [] }),
    async elementSourceAsync() {
      return null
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

function change(id, state, extra = {}) {
  return { id, state, summary: null, resolvedAt: null, deliveredAt: null, results: null, ...extra }
}

function run(state, extra = {}) {
  const live = ["queued", "starting", "working", "permission"].includes(state)
  return {
    id: "run_1", agentId: "cloudcode", agentName: "CloudCode", state, message: null, activity: null,
    startedAt: Date.now() - 65_000, endedAt: live ? null : Date.now(), permissions: [], files: [],
    undo: live ? "none" : "ready", undoReason: null, ...extra,
  }
}

let bridge
let context
let tab
async function reset({ agents = [CLOUDCODE, JETSKI], projects = {}, options = undefined } = {}) {
  ui.resetChangeStatesForTest()
  ui.resetLandingForTest()
  ui.resetJournalForTest()
  ui.resetAnnotationsForTest()
  ui.resetComponentUsageForTest()
  ui.resetHistory()
  ui.resetSendForTest()
  ui.resetAgentRunForTest()
  toasts.length = 0
  calls.length = 0
  clipboard.length = 0
  changes = {}
  agentsRoute = () => ({ status: 200, body: { agents, projects, ...(options !== undefined ? { options } : {}) } })
  connectRoute = (body) => ({
    status: 200,
    body: {
      ok: true,
      agent: {
        id: body?.id ?? "jetski",
        name: body?.id === "cloudcode" ? "CloudCode" : "JetSki",
        state: "connected",
        version: null,
        needs: null,
      },
    },
  })
  mcpStatus = { url: "http://127.0.0.1:5747/mcp", listening: true, agents: 0, waiting: 0 }
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-run", runId: "run_1", outcome: "started" }
  stopReply = { ok: true }
  permissionReply = { ok: true }
  replyReply = { ok: true, changeId: "chg-run", runId: "run_2", agentName: "CloudCode" }
  undoReply = { ok: true, restored: ["src/a.tsx", "src/b.tsx"], skipped: [], message: "Put 2 files back." }
  window.localStorage.clear()
  window.document.getElementById("app").innerHTML = ""
  bridge = makeBridge()
  context = ui.createContext(bridge, { right: null, left: null, bottom: null })
  tab = ui.annotationsTab(context)
  await settle()
  tab.update()
}

function pin(comment) {
  return ui.addAnnotation({ kind: "element", comment, rect: { x: 0, y: 0, width: 10, height: 10 }, target: null, selectedText: null })
}

function mount(html) {
  const host = window.document.getElementById("app")
  host.insertAdjacentHTML("beforeend", html)
  return host.lastElementChild
}

function selectionOf(element) {
  return { element, tagName: element.tagName.toLowerCase(), componentName: "Fixture", source: null, key: ui.elementKey(element, "Fixture", 0) }
}

const rows = () => [...tab.node.querySelectorAll(".de-ann-item")]
const words = () => rows().map((row) => row.querySelector(".de-ann-state")?.textContent ?? null)
const press = (node, detail = 1) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail }))
const primary = () => tab.node.querySelector(".de-ann-ctas .de-button--primary")
const card = () => tab.node.querySelector(".de-run")
const menu = () => tab.node.querySelector(".de-ann-send-to select")
const modeMenu = () => tab.node.querySelector(".de-ann-send-mode select")
const statusMark = () => tab.node.querySelector(".de-section-header .de-mcp-state")
const posted = (suffix) => calls.filter((call) => call.url.endsWith(suffix))

/** Send the list through the tab's own button, and let the reply land. */
async function sendNow() {
  tab.update()
  await settle()
  press(primary())
  await settle()
  tab.update()
}

/** A run Dezzi started, already in place: rows sent in `chg-run`, and its answer. */
async function withRun(state, extra = {}, changeState = "working", changeExtra = {}) {
  pin("Tighter gap above the button")
  await sendNow()
  changes["chg-run"] = change("chg-run", changeState, { ...changeExtra, run: run(state, extra) })
  await wait(40)
  tab.update()
}

let passed = 0
let failed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack?.split("\n").slice(0, 3).join("\n       ")}`)
  }
}

console.log("\nConnect to + Each send: local harness agents first, then MCP, with unified status")

await check("Connect to lists installed local agents first, then MCP, inside the unified Agent section", async () => {
  await reset()
  const options = Array.from(menu().options).map((option) => [option.value, option.textContent])
  assert.deepEqual(options, [
    ["agent:cloudcode", "CloudCode"],
    ["agent:jetski", "JetSki"],
    ["mcp", "MCP"],
  ])
  assert.equal(tab.node.querySelectorAll(".de-mcp .de-ann-send-to").length, 1, "Connect to is not in the unified Agent section")
  assert.equal(tab.node.querySelectorAll(".de-mcp .de-ann-send-mode").length, 1, "Each send is not in the unified Agent section")
  assert.deepEqual(Array.from(modeMenu().options).map((option) => [option.value, option.textContent]), [
    ["current", "Same chat"],
    ["new", "New chat"],
  ])
  // Connected local agent -> header status mark is green ("on") even with 0 MCP clients, and MCP details stay hidden.
  assert.equal(statusMark().dataset.deState, "on")
  assert.equal(statusMark().title, "Connected to CloudCode.")
  assert.equal(tab.node.querySelector(".de-mcp-details").hidden, true)
})

await check("unpicked: the first connected local agent comes first; picking MCP reveals MCP details and reflects MCP status", async () => {
  await reset()
  assert.equal(ui.sendTarget(), "agent:cloudcode")
  assert.equal(menu().value, "agent:cloudcode")
  assert.equal(ui.sendMode(), "new")
  // An MCP client attaching does not hijack an already-connected local agent.
  ui.noteMcpAgent()
  assert.equal(ui.sendTarget(), "agent:cloudcode")
  // Switching Connect to → MCP reveals the address and uses MCP status.
  ui.updateSettings({ sendTarget: "mcp" })
  tab.update()
  assert.equal(tab.node.querySelector(".de-mcp-details").hidden, false)
  assert.equal(statusMark().dataset.deState, "idle")
})

await check("unpicked with no agent installed, or an older server's 404: MCP, and the menu offers only MCP", async () => {
  await reset({ agents: [] })
  assert.equal(ui.sendTarget(), "mcp")
  assert.equal(tab.node.querySelector(".de-mcp-details").hidden, false)
  agentsRoute = () => ({ status: 404, body: { error: "Not found" } })
  await ui.refreshAgents("/__dezzi")
  assert.equal(ui.sendTarget(), "mcp")
  assert.deepEqual(Array.from(menu().options).map((option) => option.value), ["mcp"])
})

await check("a picked agent that is no longer installed falls back to the unpicked rule", async () => {
  await reset()
  ui.updateSettings({ sendTarget: "agent:jetski" })
  assert.equal(ui.sendTarget(), "agent:jetski")
  agentsRoute = () => ({ status: 200, body: { agents: [CLOUDCODE] } })
  await ui.refreshAgents("/__dezzi")
  assert.equal(ui.sendTarget(), "agent:cloudcode")
})

await check("a disconnected local agent stays selectable with an inline Connect button that probes and connects it", async () => {
  await reset()
  agentsRoute = () => ({
    status: 200,
    body: {
      agents: [CLOUDCODE],
      connections: [
        { id: "cloudcode", name: "CloudCode", state: "connected", version: null, needs: null },
        { id: "jetski", name: "JetSki", state: "off", version: null, needs: null },
      ],
    },
  })
  await ui.refreshAgents("/__dezzi")
  tab.update()
  assert.deepEqual(Array.from(menu().options).map((option) => [option.value, option.textContent]), [
    ["agent:cloudcode", "CloudCode"],
    ["agent:jetski", "JetSki (off)"],
    ["mcp", "MCP"],
  ])
  ui.updateSettings({ sendTarget: "agent:jetski" })
  pin("Check alignment")
  tab.update()
  assert.equal(ui.sendReachable(), false)
  assert.equal(statusMark().dataset.deState, "idle")
  assert.match(statusMark().title, /JetSki is not connected/)
  assert.equal(primary().hidden, true)
  const connectRow = tab.node.querySelector(".de-agent-connect")
  assert.equal(connectRow.hidden, false)
  press(connectRow.querySelector("button"))
  await settle()
  tab.update()
  assert.equal(ui.sendReachable(), true)
  assert.equal(statusMark().dataset.deState, "on")
  assert.equal(statusMark().title, "Connected to JetSki.")
  assert.equal(connectRow.hidden, true)
  assert.equal(primary().hidden, false)
})

await check("legacy stored sendTarget 'new' or 'current' migrates into sendMode without losing the local agent", async () => {
  await reset()
  window.localStorage.setItem("dezzi.annotation-settings", JSON.stringify({ sendTarget: "current", outputDetail: "compact" }))
  ui.resetAnnotationsForTest()
  assert.equal(ui.annotationSettings().sendMode, "current")
  assert.equal(ui.annotationSettings().sendTarget, null)
  assert.equal(ui.sendTarget(), "agent:cloudcode")
  assert.equal(ui.sendMode(), "current")
  assert.equal(ui.sendReachable(), true)
})

await check("the agent list is read again when the window gets focus", async () => {
  await reset({ agents: [] })
  assert.equal(menu().options.length, 1)
  agentsRoute = () => ({ status: 200, body: { agents: [JETSKI] } })
  window.dispatchEvent(new window.Event("focus"))
  await settle()
  tab.update()
  assert.deepEqual(Array.from(menu().options).map((option) => option.textContent), ["JetSki", "MCP"])
})

await check("Agent may shows only while Connect to names a local agent; Edit files is the default, and its hint says what it means", async () => {
  await reset()
  const row = tab.node.querySelector(".de-ann-policy")
  assert.equal(row.hidden, false, "the agent is the target, and the policy row is missing")
  const select = row.querySelector("select")
  assert.deepEqual(Array.from(select.options).map((option) => [option.value, option.textContent]), [
    ["edits", "Edit files"], ["ask", "Ask each time"], ["all", "Do anything"],
  ])
  assert.equal(select.value, "edits")
  assert.match(select.getAttribute("aria-description"), /reads and edits source files in this project without asking\. (It )?[Aa]sks before it runs a command or edits a config, package or dot file/)
  assert.match(select.getAttribute("aria-description"), /The agent’s own settings win: a step they already allow never asks here\./)
  assert.match(select.options[0].title, /The agent’s own settings win: a step they already allow never asks here\./)
  assert.doesNotMatch(select.getAttribute("aria-description"), /come first/)
  assert.equal(select.options[1].title, "Asks before every step that reaches Dezzi, edits included.")
  ui.updateSettings({ sendTarget: "mcp" })
  tab.update()
  assert.equal(row.hidden, true, "MCP has no agent policy")
})

console.log("\nThe send")

await check("in a browser tab with CloudCode connected and nothing on MCP, the CTA reflects Each send and names its target", async () => {
  await reset()
  pin("Tighter gap")
  tab.update()
  assert.equal(primary().hidden, false)
  assert.equal(primary().textContent, "Start new chat")
  assert.equal(primary().title, "Send every note and edit to CloudCode in a new chat, 1 to send (Ctrl+Enter)")
  ui.updateSettings({ sendMode: "current" })
  tab.update()
  assert.equal(primary().textContent, "Send to chat")
  assert.equal(primary().title, "Send every note and edit to CloudCode in the same chat, 1 to send (Ctrl+Enter)")
})

await check("with no agent installed and nothing attached, Send stays away", async () => {
  await reset({ agents: [] })
  pin("Tighter gap")
  tab.update()
  assert.equal(primary().hidden, true)
})

await check("a send to an agent posts via run with the agent, policy and session mode, copies nothing, toasts the server and stamps the change", async () => {
  await reset()
  ui.updateSettings({ agentPolicy: "ask", sendMode: "current" })
  pin("Tighter gap")
  await sendNow()
  const [request] = posted("/agent")
  assert.equal(request.body.via, "run")
  assert.equal(request.body.agentId, "cloudcode")
  assert.equal(request.body.policy, "ask")
  assert.equal(request.body.session, "current")
  assert.ok(request.body.brief.includes("Tighter gap"))
  assert.deepEqual(clipboard, [], "a started agent needs nothing on the clipboard")
  assert.deepEqual(toasts.map(([message]) => message), ["Sent to CloudCode."])
  assert.equal(ui.annotations()[0].sentIn, "chg-run")
  // The card says Starting before the first poll answers.
  assert.equal(card().hidden, false)
  assert.match(card().querySelector(".de-run-toggle").textContent, /CloudCode·Starting/)
})

await check("a refusal stamps nothing and clears nothing", async () => {
  await reset()
  ui.updateSettings({ clearOnCopy: true })
  agentReply = { ok: false, message: "CloudCode is not installed on this Mac." }
  pin("Tighter gap")
  await sendNow()
  assert.deepEqual(toasts.map(([message, kind]) => [message, kind]), [["CloudCode is not installed on this Mac.", "error"]])
  assert.equal(ui.annotations().length, 1, "a refused send cleared the list")
  assert.equal(ui.annotations()[0].sentAt, undefined)
  assert.equal(card()?.hidden ?? true, true, "a refused send drew a card")
})

console.log("\nRows: Sent, Working, Stopped, Undone")

await check("queued says Sent; from starting on, Working", async () => {
  await reset()
  await withRun("queued")
  assert.deepEqual(words(), ["Sent"])
  changes["chg-run"] = change("chg-run", "working", { run: run("working", { activity: "Editing src/a.tsx" }) })
  await wait(40)
  tab.update()
  assert.deepEqual(words(), ["Working"])
})

await check("a failure is Stopped with the run's sentence, a toast says it as an error, and the next brief carries it as Sent before", async () => {
  await reset()
  await withRun("working")
  const message = "CloudCode closed before it finished."
  changes["chg-run"] = change("chg-run", "rejected", { summary: message, run: run("failed", { message, undo: "none" }) })
  await wait(40)
  tab.update()
  assert.deepEqual(words(), ["Stopped"])
  assert.equal(rows()[0].querySelector(".de-ann-state-detail").textContent, `: ${message}`)
  const settleToast = toasts.find(([body]) => typeof body === "object" && body.title === "CloudCode stopped")
  assert.ok(settleToast, `no failure toast in ${JSON.stringify(toasts)}`)
  assert.equal(settleToast[0].description, message)
  assert.equal(settleToast[1], "error")
  assert.equal(ui.briefItems().length, 1, "a stopped row is not settled")
  assert.ok(ui.hasUnsent(), "a stopped row is work for the next send")
  assert.equal(primary().textContent, "Start new chat")
  assert.match(ui.buildAnnotationBrief(ui.briefItems()), /\*\*Sent before:\*\* change chg-run/)
})

await check("a needed sign-in is Stopped and toasts the run's sentence as an error", async () => {
  await reset()
  await withRun("working")
  const message = "CloudCode needs you to sign in. Run cloudcode once in a terminal."
  changes["chg-run"] = change("chg-run", "rejected", { summary: message, run: run("needs-sign-in", { message, undo: "none" }) })
  await wait(40)
  assert.deepEqual(words(), ["Stopped"])
  const last = toasts.at(-1)
  assert.equal(last[1], "error")
  assert.equal(last[0].description, message)
})

await check("the person's own Stop: one press, Stopping…, then Stopped with no reason and only the stop's receipt", async () => {
  await reset()
  await withRun("working", { activity: "Editing src/a.tsx", files: ["src/a.tsx"] })
  const stop = card().querySelector(".de-run-stop")
  assert.equal(stop.textContent, "Stop")
  press(stop)
  await settle()
  assert.equal(posted("/agent/run/stop").length, 1)
  assert.deepEqual(posted("/agent/run/stop")[0].body, { id: "run_1" })
  assert.equal(stop.textContent, "Stopping…")
  assert.equal(stop.disabled, true, "Stop asks for a second press")
  press(stop)
  await settle()
  assert.equal(posted("/agent/run/stop").length, 1, "a second press asked again")
  const before = toasts.length
  changes["chg-run"] = change("chg-run", "rejected", { summary: "Stopped.", run: run("stopped", { message: "Stopped.", files: ["src/a.tsx"] }) })
  await wait(40)
  tab.update()
  assert.deepEqual(words(), ["Stopped"])
  assert.equal(rows()[0].querySelector(".de-ann-state-detail"), null, "the person's own stop got a reason")
  const said = toasts.slice(before)
  assert.equal(said.length, 1, `the stop said more than its receipt: ${JSON.stringify(said)}`)
  assert.equal(said[0][0].title, "Stopped CloudCode")
  assert.equal(said[0][1], "info")
  assert.equal(card().querySelector(".de-run-stop").hidden, true)
  assert.equal(card().querySelector(".de-run-line").textContent, "Changed 1 file before it stopped.")
})

await check("Undone: the rows say it, the next brief writes them as new items, and the button sends again", async () => {
  await reset()
  await withRun("done", { files: ["src/a.tsx", "src/b.tsx"], undo: "done" }, "done")
  assert.deepEqual(words(), ["Undone"])
  assert.ok(ui.hasUnsent())
  const brief = ui.buildAnnotationBrief(ui.briefItems())
  assert.ok(brief.includes("Tighter gap"), "an undone row left the brief")
  assert.ok(!/Sent before/.test(brief), "an undone row was written as Sent before")
})

await check("the poll keeps asking while the run is live after the change settled, and while its undo is saving", async () => {
  await reset()
  await withRun("working")
  changes["chg-run"] = change("chg-run", "done", { run: run("working") })
  await wait(40)
  let asked = calls.filter((call) => call.url.includes("/changes?ids=")).length
  await wait(40)
  assert.ok(calls.filter((call) => call.url.includes("/changes?ids=")).length > asked, "the page stopped asking while the run was live")
  changes["chg-run"] = change("chg-run", "done", { run: run("done", { undo: "saving", files: ["src/a.tsx"] }) })
  await wait(40)
  asked = calls.filter((call) => call.url.includes("/changes?ids=")).length
  await wait(40)
  assert.ok(calls.filter((call) => call.url.includes("/changes?ids=")).length > asked, "the page stopped asking while undo was saving")
  changes["chg-run"] = change("chg-run", "done", { run: run("done", { undo: "ready", files: ["src/a.tsx"] }) })
  await wait(40)
  asked = calls.filter((call) => call.url.includes("/changes?ids=")).length
  await wait(60)
  assert.equal(calls.filter((call) => call.url.includes("/changes?ids=")).length, asked, "the page kept asking about a finished run")
})

console.log("\nThe run card")

await check("no run, no card", async () => {
  await reset()
  pin("A note")
  tab.update()
  assert.equal(card()?.hidden ?? true, true)
})

await check("the card sits under the list and above the action row, and stays when the list empties", async () => {
  await reset()
  ui.updateSettings({ clearOnCopy: true })
  pin("Tighter gap")
  await sendNow()
  const order = Array.from(tab.node.children).map((node) => node.className.split(" ")[0])
  assert.equal(ui.annotations().length, 0, "Clear on copy or send kept the note")
  assert.ok(order.includes("de-run"), `no card in ${order}`)
  assert.ok(order.indexOf("de-run") < order.findIndex((name, index) => index > 0 && name === "de-section"), "the card is not above MCP")
  // Its run is still asked about with no row left on the list.
  changes["chg-run"] = change("chg-run", "working", { run: run("working", { activity: "Reading src/a.tsx" }) })
  await wait(40)
  tab.update()
  assert.equal(card().querySelector(".de-run-line").textContent, "Reading src/a.tsx")
})

await check("each state's head line, second line and controls are the table's", async () => {
  const table = [
    ["queued", {}, "working", "CloudCode·Queued", "Waits for the run before it.", ["Stop"]],
    ["working", { activity: "Editing src/components/PriceCard.tsx" }, "working", "CloudCode·Working", "Editing src/components/PriceCard.tsx", ["Stop"]],
    ["done", { files: ["src/components/PriceCard.tsx", "src/styles/tokens.css"] }, "done", "CloudCode·Done", "Changed PriceCard.tsx and tokens.css", ["Undo"]],
    ["done", { files: ["a.ts", "b.ts", "c.ts", "d.ts"] }, "done", "CloudCode·Done", "Changed 4 files", ["Undo"]],
    ["done", { files: [], undo: "none" }, "done", "CloudCode·Done", "Changed no files", []],
    ["failed", { message: "It crashed.", undo: "none" }, "rejected", "CloudCode·Stopped", "It crashed.", []],
    ["done", { files: ["a.ts", "b.ts"], undo: "done" }, "done", "CloudCode·Undone", "Put 2 files back.", []],
  ]
  for (const [state, extra, changeState, headWords, line, controls] of table) {
    await reset()
    await withRun(state, extra, changeState)
    const head = card().querySelector(".de-run-toggle").textContent
    assert.equal(head, headWords, state)
    assert.equal(card().querySelector(".de-run-line").textContent, line, `${state}: second line`)
    const shown = [...card().querySelectorAll(".de-run-controls button")].filter((button) => !button.hidden).map((button) => button.textContent)
    assert.deepEqual(shown, controls, `${state}: controls`)
  }
})

await check("a failure's sentence is in the danger ink; the live time is m:ss and only while the run is live", async () => {
  await reset()
  await withRun("working")
  const clock = card().querySelector(".de-run-time")
  assert.equal(clock.hidden, false)
  assert.match(clock.textContent, /^1:0\d$/)
  assert.equal(ui.elapsed(65_000), "1:05")
  assert.equal(ui.elapsed(605_000), "10:05")
  changes["chg-run"] = change("chg-run", "rejected", { run: run("failed", { message: "It crashed.", undo: "none" }) })
  await wait(40)
  tab.update()
  assert.equal(clock.hidden, true)
  assert.ok(card().querySelector(".de-run-line").classList.contains("de-run-line--danger"))
})

await check("a question: Allow and Deny post the agent's own options; a toast reaches the designer on another tab, and its Show brings the Changes tab forward", async () => {
  await reset()
  const request = {
    requestId: "perm_1", title: "Run npm run lint", kind: "execute",
    options: [{ id: "opt-a", name: "Allow", kind: "allow_once" }, { id: "opt-b", name: "Reject", kind: "reject_once" }],
  }
  await withRun("permission", { permissions: [request] })
  assert.match(card().querySelector(".de-run-toggle").textContent, /CloudCode·Asking/)
  assert.equal(card().querySelector(".de-run-line").textContent, "Run npm run lint")
  const ask = toasts.find(([body]) => typeof body === "object" && body.id === "dezzi-run-ask")
  assert.ok(ask, "no toast while the Changes tab was out of view")
  assert.equal(ask[0].title, "CloudCode is asking")
  assert.equal(ask[2].label, "Show")
  ask[2].onClick()
  assert.equal(context.getState().inspectorTab, "annotations", "Show did not bring the Changes tab forward")
  const [allow, deny] = card().querySelectorAll(".de-run-foot button")
  assert.equal(allow.textContent, "Allow")
  assert.equal(deny.textContent, "Deny")
  press(allow)
  await settle()
  assert.deepEqual(posted("/agent/run/permission")[0].body, { id: "run_1", requestId: "perm_1", optionId: "opt-a" })
  assert.equal(allow.disabled, true, "a second answer could go out")
  // A second question for the same run, while the tab is in view: no toast.
  const before = toasts.length
  changes["chg-run"] = change("chg-run", "working", { run: run("permission", { permissions: [{ ...request, requestId: "perm_2" }] }) })
  await wait(40)
  assert.equal(toasts.slice(before).filter(([body]) => typeof body === "object" && body.id === "dezzi-run-ask").length, 0)
})

// The review found the card's question changed in silence while the tab was
// in view: no live region in the card at all.
await check("a question or a failure is said once in the card's own polite region; working activity is not", async () => {
  await reset()
  await withRun("working", { activity: "Reading PriceCard.tsx" })
  const region = card().querySelector('[role="status"]')
  assert.ok(region, "the card has no live region")
  assert.equal(region.getAttribute("aria-live"), "polite")
  assert.equal(region.className, "de-announcer", "the region is not the visually hidden one")
  assert.equal(region.textContent, "", "every tool call would be read aloud")
  const request = {
    requestId: "perm_9", title: "Run npm test", kind: "execute",
    options: [{ id: "a", name: "Allow", kind: "allow_once" }, { id: "b", name: "Reject", kind: "reject_once" }],
  }
  changes["chg-run"] = change("chg-run", "working", { run: run("permission", { permissions: [request] }) })
  await wait(40)
  tab.update()
  assert.equal(card().querySelector('[role="status"]'), region, "the region was rebuilt, so it would not announce")
  assert.equal(region.textContent, "CloudCode is asking: Run npm test")
  changes["chg-run"] = change("chg-run", "working", { run: run("failed", { message: "The agent’s program closed before it answered." }) })
  await wait(40)
  tab.update()
  assert.equal(region.textContent, "CloudCode stopped: The agent’s program closed before it answered.")
  changes["chg-run"] = change("chg-run", "done", { run: run("done", { files: ["src/a.tsx"] }) })
  await wait(40)
  tab.update()
  assert.equal(region.textContent, "")
})

// At the inspector's 200px floor the name fell to a bare "C" with no ellipsis,
// and "0:42" sat 4px after the state word. jsdom has no layout, so this reads
// the rules; the measured widths are in `panel-harness --width=200`.
await check("at a 200px inspector the name keeps four characters and its title, and the clock goes first", async () => {
  await reset()
  await withRun("working")
  const name = card().querySelector(".de-run-name")
  assert.equal(name.title, "CloudCode", "a cut name has no way to the whole one")
  const css = ui.annotationsCss
  assert.match(/\.de-run \{[^}]*\}/.exec(css)[0], /container:\s*de-run \/ inline-size/)
  assert.match(/\.de-run-name \{[^}]*\}/.exec(css)[0], /min-width:\s*4ch/)
  const query = /@container de-run \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/.exec(css)
  assert.ok(query, "no narrow rule for the card")
  // 220px of card less the 8px inset and the 1px hairline on each side.
  assert.equal(Number(query[1]), 201)
  assert.match(query[2], /\.de-run-time \{ display: none; \}/)
  // Only the head's own control: the answer's busy Send (D8) is not in that slot.
  assert.match(query[2], /\.de-run:has\(\.de-run-undo--armed, \.de-run-controls \.de-run-btn\[data-de-busy\]\) :is\(\.de-run-name, \.de-run-dot\) \{ display: none; \}/)
})

await check("Undo is two presses: the first says what it will do, the second puts the files back and the rows say Undone", async () => {
  await reset()
  await withRun("done", { files: ["src/a.tsx", "src/b.tsx"] }, "done")
  const undo = card().querySelector(".de-run-undo")
  press(undo)
  await settle()
  assert.equal(undo.textContent, "Undo 2 files?")
  assert.equal(posted("/agent/run/undo").length, 0, "the first press undid")
  // The second click of a double-click is not the confirmation.
  press(undo, 2)
  await settle()
  assert.equal(posted("/agent/run/undo").length, 0, "a double-click passed the confirm")
  press(undo)
  await settle()
  assert.deepEqual(posted("/agent/run/undo")[0].body, { id: "run_1", partial: false })
  tab.update()
  assert.deepEqual(words(), ["Undone"])
  assert.match(card().querySelector(".de-run-toggle").textContent, /CloudCode·Undone/)
  const said = toasts.at(-1)[0]
  assert.equal(said.title, "Put 2 files back")
  assert.match(said.description, /notes stay on the list/)
  // A poll that still reads the moment before does not bring the files back.
  await wait(40)
  tab.update()
  assert.deepEqual(words(), ["Undone"])
})

await check("Undo refused because some files changed since: the card counts them and offers Undo the rest beside Cancel", async () => {
  await reset()
  undoReply = {
    ok: false, reason: "changed-since", message: "Some files changed after this run, so nothing was undone.",
    conflicts: [{ path: "src/b.tsx", why: "edited" }], restored: [],
  }
  await withRun("done", { files: ["src/a.tsx", "src/b.tsx"] }, "done")
  const undo = card().querySelector(".de-run-undo")
  press(undo)
  press(undo)
  await settle()
  assert.equal(card().querySelector(".de-run-line").textContent, "1 file changed after this run.")
  const [rest, cancel] = [...card().querySelectorAll(".de-run-foot button")].filter((button) => !button.closest("[hidden]"))
  assert.equal(rest.textContent, "Undo the rest")
  assert.equal(cancel.textContent, "Cancel")
  undoReply = { ok: true, restored: ["src/a.tsx"], skipped: ["src/b.tsx"], message: "Put 1 file back." }
  press(rest)
  await settle()
  assert.deepEqual(posted("/agent/run/undo").at(-1).body, { id: "run_1", partial: true })
  assert.equal(toasts.at(-1)[0].title, "Put 1 file back")
})

await check("any other Undo refusal is the server's sentence, in a toast", async () => {
  await reset()
  undoReply = { ok: false, reason: "busy", message: "A run on this project is still going. Undo after it ends.", restored: [] }
  await withRun("done", { files: ["src/a.tsx"] }, "done")
  const undo = card().querySelector(".de-run-undo")
  press(undo)
  press(undo)
  await settle()
  assert.deepEqual(toasts.at(-1).slice(0, 2), ["A run on this project is still going. Undo after it ends.", "error"])
  assert.deepEqual(words(), ["Done"])
})

await check("the log: closed it asks nothing; open it reads the run once a second while live and shows steps and words", async () => {
  await reset()
  await withRun("working", { activity: "Editing src/a.tsx" })
  await wait(40)
  assert.equal(calls.filter((call) => call.url.includes("/agent/run?id=")).length, 0, "a closed log asked")
  const toggle = card().querySelector(".de-run-toggle")
  assert.equal(toggle.getAttribute("aria-expanded"), "false")
  press(toggle)
  await wait(40)
  assert.equal(toggle.getAttribute("aria-expanded"), "true")
  const reads = calls.filter((call) => call.url.includes("/agent/run?id=run_1")).length
  assert.ok(reads >= 2, `the open log of a live run was read ${reads} times`)
  assert.equal(card().querySelector(".de-run-step-title").textContent, "Edit src/a.tsx")
  // Cut in the middle: the file name is its own part, which keeps its room.
  assert.equal(card().querySelector(".de-run-step-title").title, "Edit src/a.tsx")
  assert.equal(card().querySelector(".de-run-step-lead").textContent, "Edit src/")
  assert.equal(card().querySelector(".de-run-step-tail").textContent, "a.tsx")
  assert.equal(card().querySelector(".de-run-step-mark").getAttribute("aria-label"), "Done")
  assert.equal(card().querySelector(".de-run-words").textContent, "Raised the padding.")
  press(toggle)
  await settle()
  const closed = calls.filter((call) => call.url.includes("/agent/run?id=")).length
  await wait(40)
  assert.equal(calls.filter((call) => call.url.includes("/agent/run?id=")).length, closed, "a closed log kept asking")
})

await check("the open log never says \"No steps yet.\" while the run has an activity or a changed file (journey a, item 3)", async () => {
  // The log's own read lags the store: the row says Done, the line says
  // "Editing src/App.jsx", and the read still has no step.
  const lagging = { status: 200, body: { run: { id: "run_1", state: "working", text: "", steps: [] } } }
  const empty = () => {
    const node = card().querySelector(".de-run-log-empty")
    return node.hidden ? null : node.textContent
  }
  try {
    await reset()
    logReply = lagging
    await withRun("working", { activity: "Editing src/App.jsx", files: ["src/App.jsx"] })
    press(card().querySelector(".de-run-toggle"))
    await wait(40)
    assert.equal(empty(), null, "the log said No steps yet. beside an activity and a changed file")
    assert.deepEqual([...card().querySelectorAll(".de-run-step-title")].map((node) => node.textContent), ["Editing src/App.jsx"], "the activity is not the log's step in progress")
    assert.equal(card().querySelector(".de-run-step").dataset.deStatus, "in_progress")
    assert.equal(card().querySelector(".de-run-step-mark"), null, "a step in progress has a mark")
    // A changed file alone, between tool calls.
    changes["chg-run"] = change("chg-run", "working", { run: run("working", { activity: null, files: ["src/App.jsx"] }) })
    await wait(40)
    tab.update()
    await wait(20)
    assert.equal(empty(), null, "the log said No steps yet. beside a changed file")
    // The store moves: the log reads at once, in the same repaint, not at
    // the next second.
    const reads = () => calls.filter((call) => call.url.includes("/agent/run?id=")).length
    const before = reads()
    changes["chg-run"] = change("chg-run", "working", { run: run("working", { activity: "Reading src/a.tsx", files: ["src/App.jsx"] }) })
    ui.setChangeStateForTest(changes["chg-run"])
    tab.update()
    assert.equal(reads(), before + 1, "a move in the store waited for the next read")
    // Once the read has the step, it is the step.
    logReply = { status: 200, body: { run: { id: "run_1", state: "working", text: "", steps: [{ id: "c1", title: "Edit src/App.jsx", kind: "edit", status: "completed", paths: [] }] } } }
    await wait(40)
    assert.deepEqual([...card().querySelectorAll(".de-run-step-title")].map((node) => node.textContent), ["Edit src/App.jsx"])
    // Nothing anywhere: then, and only then, No steps yet.
    await reset()
    logReply = lagging
    await withRun("starting", {})
    press(card().querySelector(".de-run-toggle"))
    await wait(40)
    assert.equal(empty(), "No steps yet.")
  } finally {
    logReply = { status: 200, body: { run: { id: "run_1", state: "working", text: "Raised the padding.", steps: [{ id: "c1", title: "Edit src/a.tsx", kind: "edit", status: "completed", paths: [] }] } } }
  }
})

await check("focused, the proof list keeps the 2ch continuation indent and never narrows its rows (review m2)", () => {
  const css = String(ui.annotationsCss)
  const rule = (selector) => [...css.matchAll(new RegExp(`(^|\\n)${selector.replace(/[.]/g, "\\.")} \\{[^}]*\\}`, "g"))].map((match) => match[0]).join("\n")
  const at = rule(".de-run-proof:focus .de-run-proof-at")
  assert.match(at, /padding-inline-start: 2ch/, "a wrapped path tail lands on the row's start column")
  assert.match(at, /text-indent: -2ch/, "the place's first line is not pulled back")
  assert.doesNotMatch(at, /flex: 1 1 100%/, "the place takes a whole line, so rows whole at rest wrap on focus")
  assert.match(rule(".de-run-proof:focus-visible"), /margin-inline: -4px/, "the ring's padding narrows the rows")
})

await check("a log with no step yet never shows an empty well: a starting run says No steps yet. over inherited files, a later one names its files (review m3)", async () => {
  const lagging = { status: 200, body: { run: { id: "run_1", state: "working", text: "", steps: [] } } }
  const empty = () => {
    const node = card().querySelector(".de-run-log-empty")
    return node.hidden ? null : node.textContent
  }
  try {
    await reset()
    logReply = lagging
    // A follow-up run starts with its change's earlier files and no activity.
    await withRun("starting", { activity: "", files: ["src/App.jsx"] })
    press(card().querySelector(".de-run-toggle"))
    await wait(40)
    assert.equal(card().querySelectorAll(".de-run-step").length, 0)
    assert.equal(empty(), "No steps yet.", "a starting run's log showed an empty well")
    // Between tool calls after a reload: files, no activity known to this card.
    await reset()
    logReply = lagging
    await withRun("working", { activity: null, files: ["src/App.jsx"] })
    press(card().querySelector(".de-run-toggle"))
    await wait(40)
    assert.equal(card().querySelectorAll(".de-run-step").length, 0)
    assert.equal(empty(), "Changed App.jsx", "a working run's log showed an empty well")
  } finally {
    logReply = { status: 200, body: { run: { id: "run_1", state: "working", text: "Raised the padding.", steps: [{ id: "c1", title: "Edit src/a.tsx", kind: "edit", status: "completed", paths: [] }] } } }
  }
})

await check("a new live run under an open log is read at once, even after the card had no run (review m4)", async () => {
  await reset()
  await withRun("working", { activity: "Editing src/a.tsx" })
  press(card().querySelector(".de-run-toggle"))
  await wait(40)
  // Everything clears: no run, no card; the log stays open.
  changes["chg-run"] = change("chg-run", "working")
  ui.setChangeStateForTest(changes["chg-run"])
  tab.update()
  assert.ok(!card() || card().hidden, "the card stayed with no run")
  const reads = () => calls.filter((call) => call.url.includes("/agent/run?id=run_2")).length
  assert.equal(reads(), 0)
  changes["chg-run"] = change("chg-run", "working", { run: run("working", { id: "run_2", activity: "Reading src/b.tsx" }) })
  ui.setChangeStateForTest(changes["chg-run"])
  tab.update()
  assert.equal(card()?.hidden, false, "the new run has no card")
  assert.equal(card().querySelector(".de-run-toggle").getAttribute("aria-expanded"), "true")
  assert.ok(reads() >= 1, "the new run's log waited for its next move")
})

await check("Stop and Undo say what they leave and what they restore; a stop with no files says so", async () => {
  await reset()
  await withRun("working", { activity: "Editing src/a.tsx" })
  assert.equal(card().querySelector(".de-run-stop").title, "Stop CloudCode. Files it already changed stay changed; Undo can put them back.")
  changes["chg-run"] = change("chg-run", "rejected", { summary: "Stopped.", run: run("stopped", { message: "Stopped.", files: [], undo: "none" }) })
  await wait(40)
  tab.update()
  assert.equal(card().querySelector(".de-run-line").textContent, "Changed no files before it stopped.")
  assert.equal(card().querySelector(".de-run-line").hidden, false)
  await reset()
  await withRun("done", { files: ["src/a.tsx"] }, "done")
  assert.equal(card().querySelector(".de-run-undo").title, "Puts back every file changed during the run, your own saves meanwhile included, and deletes files created during it. Files .gitignore lists stay as they are.")
})

await check("outside git nothing promises an Undo: Stop's title and the stop's toast give the reason; Undo's name is its word (review M5)", async () => {
  await reset()
  const reason = "The project is not a git repository, so this run cannot be undone."
  await withRun("working", { activity: "Editing src/a.tsx", files: ["src/a.tsx"], undo: "unavailable", undoReason: reason })
  assert.equal(card().querySelector(".de-run-stop").title, `Stop CloudCode. Files it already changed stay changed. ${reason}`)
  press(card().querySelector(".de-run-stop"))
  await settle()
  const before = toasts.length
  changes["chg-run"] = change("chg-run", "rejected", { summary: "Stopped.", run: run("stopped", { message: "Stopped.", files: ["src/a.tsx"], undo: "unavailable", undoReason: reason }) })
  await wait(40)
  tab.update()
  const said = toasts.slice(before)
  assert.equal(said[0][0].title, "Stopped CloudCode")
  assert.equal(said[0][0].description, `It changed a.tsx before it stopped. ${reason}`)
  assert.ok(!/Undo/.test(said[0][0].description), "the toast promised an Undo that does not exist")
  await reset()
  await withRun("done", { files: ["src/a.tsx"] }, "done")
  const undo = card().querySelector(".de-run-undo")
  assert.equal(undo.getAttribute("aria-label"), null, "Undo's spoken name said more than the checkpoint restores")
  assert.equal(undo.textContent, "Undo")
})

await check("a stop Dezzi made says why on the card, with what it changed", async () => {
  await reset()
  await withRun("stopped", { message: "Stopped: CloudCode said nothing for 5 minutes.", files: ["src/a.tsx", "src/b.tsx"] }, "rejected", { summary: "Stopped: CloudCode said nothing for 5 minutes." })
  const line = card().querySelector(".de-run-line")
  // The head already says Stopped: the reason goes without its lead, and the
  // tail is short enough to survive 260px (wave 4 UI review, minor 5).
  assert.equal(line.textContent, "CloudCode said nothing for 5 minutes. Changed 2 files.")
  assert.ok(line.classList.contains("de-run-line--two"), "the reason may take a second line")
  assert.ok(!line.classList.contains("de-run-line--danger"), "a guard's stop is not a failure")
  assert.deepEqual(words(), ["Stopped"])
  assert.equal(rows()[0].querySelector(".de-ann-state-detail").textContent, ": CloudCode said nothing for 5 minutes.", "the row's word already says Stopped")
  const said = toasts.find(([body]) => typeof body === "object" && body.title === "CloudCode stopped")
  assert.equal(said?.[0].description, "CloudCode said nothing for 5 minutes.")
  await reset()
  await withRun("stopped", { message: "Stopped: CloudCode switched to a mode that makes changes without asking.", files: [] }, "rejected")
  assert.equal(card().querySelector(".de-run-line").textContent, "CloudCode switched to a mode that makes changes without asking. Changed no files.")
})

await check("the open log shows where the agent worked and, when done, Dezzi's own proof lines", async () => {
  await reset()
  logReply = { status: 200, body: { run: { id: "run_1", state: "done", text: "Raised the padding.", steps: [] } } }
  const proof = {
    lines: [
      { path: "src/App.jsx", line: 14, old: "p-4", new: "p-6" },
      { path: "src/App.jsx", line: 21, old: null, new: "<Footer />" },
      { path: "src/New.jsx", change: "created", lines: 3 },
    ],
    moreLines: 7,
    moreFiles: 0,
  }
  await withRun("working", { activity: "Editing src/App.jsx", where: { repo: "app", branch: "main", added: null, removed: null }, proof: null })
  press(card().querySelector(".de-run-toggle"))
  await wait(40)
  assert.equal(card().querySelector(".de-run-where").textContent, "app · main", "no counts while the run goes")
  assert.equal(card().querySelector(".de-run-proof").hidden, true, "no proof before Done")
  changes["chg-run"] = change("chg-run", "done", { run: run("done", { files: ["src/App.jsx", "src/New.jsx"], where: { repo: "app", branch: "main", added: 12, removed: 3 }, proof }) })
  await wait(40)
  tab.update()
  await wait(40)
  assert.equal(card().querySelector(".de-run-where").textContent, "app · main · +12 −3")
  const proofRows = [...card().querySelectorAll(".de-run-proof-row")]
  assert.deepEqual(proofRows.map((row) => [row.querySelector(".de-run-proof-at").textContent, row.querySelector(".de-run-proof-change").textContent]), [
    ["src/App.jsx:14", "p-4 → p-6"],
    ["src/App.jsx:21", "+ <Footer />"],
    ["src/New.jsx", "new file, 3 lines"],
  ])
  // Review M4: `App.jsx:14` is one part that never gives way, in the mono;
  // only the folders before it may, with an ellipsis.
  assert.equal(proofRows[0].querySelector(".de-run-proof-file").textContent, "App.jsx:14", "the file name and line keep their room")
  assert.equal(proofRows[0].querySelector(".de-run-proof-dir").textContent, "src/")
  // The old value and what it became are parts of their own, each fitted
  // to a line on its own (round 5).
  assert.equal(proofRows[0].querySelector(".de-run-proof-old")?.textContent, "p-4", "the old value is not a part of its own")
  assert.equal(proofRows[0].querySelector(".de-run-proof-new")?.textContent, "→ p-6")
  assert.equal(proofRows[1].querySelector(".de-run-proof-old"), null, "an added line has no old value to cut")
  assert.equal(proofRows[1].querySelector(".de-run-proof-one").textContent, "+ <Footer />")
  const css = ui.annotationsCss
  // Every rule whose own last selector is this one, joined.
  const rule = (selector) => [...String(css).matchAll(new RegExp(`(^|\\n)${selector.replace(/[.]/g, "\\.")} \\{[^}]*\\}`, "g"))].map((match) => match[0]).join("\n")
  assert.match(rule(".de-run-proof-file"), /flex: none/, "the file name and line can shrink")
  assert.match(rule(".de-run-proof-dir"), /text-overflow: ellipsis/)
  assert.match(rule(".de-run-proof-row"), /font-family:[^;]*mono/i, "the proof is not in the mono")
  assert.match(rule(".de-run-proof-at"), /display: contents/, "a wrapper asks for the whole place as its minimum width")
  // Minor 1: a wrapped line starts 2ch in, and the rows stand 2px apart.
  assert.match(rule(".de-run-proof-row"), /padding-inline-start: 2ch/, "a wrapped value starts on the row's own edge")
  assert.match(rule(".de-run-proof-at > :first-child"), /margin-inline-start: -2ch/)
  assert.match(rule(".de-run-proof"), /gap: 2px/, "proof rows touch")
  // The whole row without a mouse: one Tab stop that unfolds every row.
  const list = card().querySelector(".de-run-proof")
  assert.equal(list.getAttribute("role"), "list")
  assert.equal(list.getAttribute("tabindex"), "0", "a cut row is reachable only by a mouse")
  assert.equal(list.getAttribute("aria-label"), "What changed")
  assert.ok(proofRows.every((row) => row.getAttribute("role") === "listitem"))
  assert.equal(card().querySelector(".de-run-proof-more").getAttribute("role"), "listitem")
  assert.match(rule(".de-run-proof:focus .de-run-proof-at"), /white-space: normal/, "focus does not unfold the place")
  assert.equal(card().querySelector(".de-run-proof-more").textContent, "and 7 more lines")
  // Garbage from another process is left out, never painted.
  await reset()
  await withRun("done", { files: ["a"], where: { repo: "", branch: 3 }, proof: { lines: [{ path: "x" }, "y"], moreLines: -2 } }, "done")
  press(card().querySelector(".de-run-toggle"))
  await wait(40)
  assert.equal(card().querySelector(".de-run-where").hidden, true)
  assert.equal(card().querySelector(".de-run-proof").hidden, true)
  logReply = { status: 200, body: { run: { id: "run_1", state: "working", text: "Raised the padding.", steps: [{ id: "c1", title: "Edit src/a.tsx", kind: "edit", status: "completed", paths: [] }] } } }
})

await check("a proof row keeps both values whole at 260px: the values move under the place, and only a value longer than a line is cut, in its middle (round 5)", async () => {
  await reset()
  const css = ui.annotationsCss
  const rule = (selector) => [...String(css).matchAll(new RegExp(`(^|\\n)${selector.replace(/[.]/g, "\\.")} \\{[^}]*\\}`, "g"))].map((match) => match[0]).join("\n")
  // Journey a at 260px read "font-semib… → font-bold" and "roun… → rounded-[20px]":
  // the old value shrank to fit beside the place. Now no value shrinks.
  assert.doesNotMatch(css, /minmax\(4ch/, "the old value still gives way to 4ch beside the place")
  const values = rule(".de-run-proof-old,\n.de-run-proof-new,\n.de-run-proof-one")
  assert.match(values, /flex: none/, "a value shrinks to fit beside the place")
  assert.match(values, /max-width: 100%/, "a value runs past its line")
  assert.match(rule(".de-run-proof-change"), /flex-wrap: wrap/, "the old value and what it became cannot stand one under the other")
  assert.match(rule(".de-run-proof-row"), /flex-wrap: wrap/, "the values cannot move under the place")
  // The mono reaches every part: each span carries the chrome's own font.
  assert.match(rule(".de-run-proof-row,\n.de-run-proof-row span"), /font-family:[^;]*monospace/, "the spans draw the UI face")
  // JSDOM lays nothing out: a mono 7px wide and a 31-character line, what
  // Chromium measured at 260px. A value overflows its box past a whole line.
  const CH = 7
  const LINE = 31
  const realBox = window.Element.prototype.getBoundingClientRect
  const scroll = Object.getOwnPropertyDescriptor(window.Element.prototype, "scrollWidth")
  const client = Object.getOwnPropertyDescriptor(window.Element.prototype, "clientWidth")
  const long = "bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-600"
  const proof = {
    lines: [
      { path: "src/App.jsx", line: 5, old: "font-semibold", new: "font-bold" },
      { path: "src/App.jsx", line: 8, old: "rounded-xl", new: "rounded-[20px]" },
      { path: "src/components/PriceCard.tsx", line: 31, old: long, new: "bg-gradient-to-br from-sky" },
    ],
    moreLines: 0,
    moreFiles: 0,
  }
  window.Element.prototype.getBoundingClientRect = function () {
    const width = this.classList.contains("de-run-proof") ? 211 : this.classList.contains("de-run-proof-file") ? this.textContent.length * CH : 0
    return { width, height: 18, top: 0, left: 0, right: width, bottom: 18, x: 0, y: 0 }
  }
  const isValue = (node) => node.hasAttribute?.("data-de-full")
  Object.defineProperty(window.Element.prototype, "scrollWidth", { configurable: true, get() { return isValue(this) ? this.textContent.length * CH : 0 } })
  Object.defineProperty(window.Element.prototype, "clientWidth", { configurable: true, get() { return isValue(this) ? Math.min(this.textContent.length, LINE) * CH : 0 } })
  try {
    await withRun("done", { files: ["src/App.jsx"], proof }, "done")
    press(card().querySelector(".de-run-toggle"))
    await wait(40)
    const shown = [...card().querySelectorAll(".de-run-proof-row")].map((row) => [...row.querySelectorAll(".de-run-proof-old, .de-run-proof-new")].map((node) => node.textContent))
    assert.deepEqual(shown[0], ["font-semibold", "→ font-bold"], "a value that fits a line was cut")
    assert.deepEqual(shown[1], ["rounded-xl", "→ rounded-[20px]"], "a value that fits a line was cut")
    assert.equal(shown[2][1], "→ bg-gradient-to-br from-sky", "a value shorter than a line was cut")
    const cut = shown[2][0]
    assert.equal(cut.length, LINE, "a value longer than a line is not cut to the line")
    assert.ok(cut === "bg-gradient-to-…0 to-indigo-600" && cut.includes("…"), `not cut in the middle: ${cut}`)
    const row = card().querySelectorAll(".de-run-proof-row")[2]
    // Review M2: a screen reader reads one hidden full text per row, never
    // the painted parts; no aria-label (skipped in browse mode), no title.
    const whole = `src/components/PriceCard.tsx:31  ${long} → bg-gradient-to-br from-sky`
    assert.equal(row.querySelector(":scope > .de-announcer")?.textContent, whole, "a screen reader hears the cut value")
    assert.equal(row.getAttribute("aria-label"), null, "the list item's aria-label is skipped in browse mode")
    assert.equal(row.getAttribute("title"), null, "the title is read a second time as a description")
    assert.equal(row.getAttribute("data-de-tip"), whole, "the hover tip lost the whole row")
    for (const part of row.querySelectorAll(".de-run-proof-at, .de-run-proof-change")) assert.equal(part.getAttribute("aria-hidden"), "true", "a painted part is read")
    assert.match(rule(".de-run-proof-row"), /position: relative/, "the hidden text escapes the row")
    // Focused, every row whole again.
    const list = card().querySelector(".de-run-proof")
    window.document.body.append(tab.node)
    list.focus()
    assert.equal(row.querySelector(".de-run-proof-old").textContent, long, "focus did not unfold the cut value")
    list.blur()
    assert.equal(row.querySelector(".de-run-proof-old").textContent, cut, "blur left the value unfolded")
    tab.node.remove()
  } finally {
    window.Element.prototype.getBoundingClientRect = realBox
    if (scroll) Object.defineProperty(window.Element.prototype, "scrollWidth", scroll)
    else delete window.Element.prototype.scrollWidth
    if (client) Object.defineProperty(window.Element.prototype, "clientWidth", client)
    else delete window.Element.prototype.clientWidth
  }
})

await check("folders that would show as a stub drop out of the proof row, and come back when there is room (wave 4 UI review, minor 1)", async () => {
  await reset()
  const proof = { lines: [{ path: "src/components/PriceCard.tsx", line: 22, old: "gap-2", new: "gap-4" }], moreLines: 0, moreFiles: 0 }
  // JSDOM lays nothing out: the boxes are what Chromium measured at 260px
  // (a 16-character file name 94px wide, the folders given 18px, under 5ch).
  let folders = 18
  const realBox = window.Element.prototype.getBoundingClientRect
  const width = (node) => node.classList.contains("de-run-proof") ? 211 : node.classList.contains("de-run-proof-file") ? 94 : node.classList.contains("de-run-proof-dir") ? folders : 0
  window.Element.prototype.getBoundingClientRect = function () { return { width: width(this), height: 24, top: 0, left: 0, right: width(this), bottom: 24, x: 0, y: 0 } }
  const scroll = Object.getOwnPropertyDescriptor(window.Element.prototype, "scrollWidth")
  const client = Object.getOwnPropertyDescriptor(window.Element.prototype, "clientWidth")
  Object.defineProperty(window.Element.prototype, "scrollWidth", { configurable: true, get() { return this.classList.contains("de-run-proof-dir") ? 88 : 0 } })
  Object.defineProperty(window.Element.prototype, "clientWidth", { configurable: true, get() { return this.classList.contains("de-run-proof-dir") ? folders : 0 } })
  try {
    await withRun("done", { files: ["src/components/PriceCard.tsx"], proof }, "done")
    press(card().querySelector(".de-run-toggle"))
    await wait(40)
    const row = () => card().querySelector(".de-run-proof-row")
    assert.equal(row().dataset.deFolders, "none", "an 18px stub of the folders still shows")
    assert.match(ui.annotationsCss, /\.de-run-proof-row\[data-de-folders="none"\] \.de-run-proof-dir \{ display: none; \}/)
    // Room for more than four characters: the folders show, cut.
    folders = 37
    await withRun("done", { files: ["src/components/PriceCard.tsx"], proof: { ...proof, moreLines: 1 } }, "done")
    await wait(40)
    assert.equal(row().dataset.deFolders, undefined, "folders with room for 6ch stayed hidden")
  } finally {
    window.Element.prototype.getBoundingClientRect = realBox
    if (scroll) Object.defineProperty(window.Element.prototype, "scrollWidth", scroll)
    else delete window.Element.prototype.scrollWidth
    if (client) Object.defineProperty(window.Element.prototype, "clientWidth", client)
    else delete window.Element.prototype.clientWidth
  }
})

await check("a step's title splits at its last slash, so the path gives way before the file name", () => {
  assert.deepEqual(ui.stepTitleParts("Edit src/components/PriceCard.tsx"), ["Edit src/components/", "PriceCard.tsx"])
  assert.deepEqual(ui.stepTitleParts("Run npm test"), ["Run npm test", ""])
  assert.deepEqual(ui.stepTitleParts("List src/"), ["List src/", ""])
  assert.deepEqual(ui.stepTitleParts("/"), ["/", ""])
  const css = ui.annotationsCss
  assert.match(/\.de-run-step-lead \{[^}]*\}/.exec(css)[0], /flex: 0 1000 auto/, "the path does not give way first")
})

await check("focus stays on the card's control through a repaint", async () => {
  await reset()
  await withRun("working", { activity: "Editing src/a.tsx" })
  window.document.body.append(tab.node)
  const stop = card().querySelector(".de-run-stop")
  stop.focus()
  changes["chg-run"] = change("chg-run", "working", { run: run("working", { activity: "Editing src/b.tsx" }) })
  await wait(40)
  tab.update()
  assert.equal(window.document.activeElement, stop, "a repaint took focus off Stop")
  assert.equal(card().querySelector(".de-run-line").textContent, "Editing src/b.tsx")
  tab.node.remove()
})

console.log("\nLanding")

await check("a stopped edit is not probed for landing, and its preview comes off so the page shows the code", async () => {
  await reset()
  const element = mount('<div class="card" style="">Card</div>')
  ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "width", value: "120px" }], "Width")
  assert.equal(element.style.width, "120px")
  await sendNow()
  changes["chg-run"] = change("chg-run", "rejected", { run: run("stopped", { message: "Stopped.", undo: "none" }) })
  await wait(40)
  ui.probeAll()
  assert.equal(ui.edits()[0].landing, undefined, "a stopped edit was classified")
  assert.equal(element.style.width, "", "the preview stayed over the code")
  assert.equal(ui.itemState({ type: "edit", at: 0, edit: ui.edits()[0] }), "stopped")
})

console.log("\nTwo sends for one project (found by tools/loop-e2e.mjs run-queued)")

await check("a second send leaves out a row whose run is still live, so that row stays with its run", async () => {
  await reset()
  await withRun("working", { activity: "Editing src/a.tsx" })
  pin("Bigger heading")
  tab.update()
  const carried = ui.briefItems().map((item) => item.note.comment)
  assert.deepEqual(carried, ["Bigger heading"], "a row its run is still on went into the next brief")
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-two", runId: "run_2", outcome: "started" }
  await sendNow()
  const sent = posted("/agent").at(-1).body
  assert.ok(!sent.brief.includes("Tighter gap"), "the live run's row was sent again")
  assert.ok(!/Sent before/.test(sent.brief), "the second brief marks something as sent before")
  assert.equal(ui.annotations().find((note) => note.comment === "Tighter gap above the button").sentIn, "chg-run", "the live run's row moved to the second change")
})

await check("a stopped run's row still goes in the next brief (the live-run rule leaves it alone)", async () => {
  await reset()
  await withRun("stopped", { message: "Stopped.", undo: "none" }, "rejected", { summary: "Stopped." })
  assert.equal(ui.briefItems().length, 1)
})

await check("a queued run is the newest: the card says Queued while the run before it works, and its row says Sent", async () => {
  await reset()
  await withRun("working", { activity: "Editing src/a.tsx" })
  pin("Bigger heading")
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-two", runId: "run_2", outcome: "started" }
  // The server knows the change the moment it answers the send.
  changes["chg-two"] = change("chg-two", "working", { run: run("queued", { id: "run_2", startedAt: null }) })
  await sendNow()
  await wait(40)
  tab.update()
  assert.equal(ui.cardRun()?.run.id, "run_2", "the card shows the run that started, not the queued one")
  assert.equal(card().querySelector(".de-run-state").textContent, "Queued")
  assert.equal(card().querySelector(".de-run-line").textContent, "Waits for the run before it.")
  assert.deepEqual(words(), ["Working", "Sent"])
})

console.log("\nA question at the end of a run (decision set D8)")

/** The `color` of the rule that starts with `selector` in the annotations CSS. */
function cssRule(selector) {
  const at = ui.annotationsCss.indexOf(`\n${selector} {`)
  assert.ok(at !== -1, `no rule for ${selector}`)
  return ui.annotationsCss.slice(at + 1, ui.annotationsCss.indexOf("}", at))
}
const cssInk = (selector) => /(?:^|[;{\s])color:\s*([^;]+);/.exec(cssRule(selector))?.[1].trim() ?? null

const replyBox = () => card().querySelector(".de-run-reply")
const replyInput = () => card().querySelector(".de-run-reply-input")
const sendButton = () => card().querySelector(".de-run-send")
function type(text) {
  replyInput().value = text
  replyInput().dispatchEvent(new window.Event("input", { bubbles: true }))
}
const key = (name) => replyInput().dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }))
const QUESTION = "Should the subtitle change too?"
/** A run that ended on a question: the server keeps its change working. */
const asking = (extra = {}) => withRun("done", { files: ["src/a.tsx"], question: QUESTION, ...extra }, "working")
const askToasts = () => toasts.filter(([body]) => typeof body === "object" && body.id === "dezzi-run-ask")

await check("the field shows after a question and sends: the card and the rows say Asking, Enter posts the answer, the card follows the new run", async () => {
  await reset()
  await asking()
  assert.equal(replyBox().hidden, false, "no answer field after a question")
  assert.match(card().querySelector(".de-run-toggle").textContent, /CloudCode·Asking/, "the card's word is Asking, as for a permission")
  assert.deepEqual(words(), ["Asking"], "the row's word is Asking")
  assert.equal(rows()[0].querySelector(".de-ann-state").dataset.deState, "asking", "the row wears Working's busy sweep while it waits on the designer")
  assert.equal(cssInk('.de-ann-state[data-de-state="asking"]'), cssInk(".de-run-question"), "the row's Asking is not in full ink, as the card head says it (wave 4 UI review, minor 4)")
  assert.equal(card().querySelector(".de-run-question").textContent, QUESTION)
  // Round 6 (journey a item 5): the question follows "Asking" at once; what
  // the run changed is in the log, never a line between the two.
  assert.equal(card().querySelector(".de-run-line").hidden, true, "a second line stands between Asking and the question")
  assert.equal(card().querySelector(".de-run-undo").hidden, false, "Undo stays in its slot")
  assert.equal(card().querySelector('[role="status"]').textContent, `CloudCode is asking: ${QUESTION}`)
  assert.equal(replyInput().getAttribute("aria-label"), `Answer CloudCode: ${QUESTION}`)
  // The way out without Undo shows in the field itself (wave 4 UI review, minor 10).
  assert.equal(replyInput().getAttribute("placeholder"), "Your answer, or “go on”")
  assert.equal(sendButton().textContent, "Send")
  assert.equal(sendButton().disabled, true, "an empty answer could be sent")
  assert.ok(!toasts.some(([body]) => String(typeof body === "object" ? body.title : body).includes("is done")), "a question is not done")
  key("Enter")
  await settle()
  assert.equal(posted("/agent/run/reply").length, 0, "Enter on an empty field sent")
  type("Draft")
  key("Escape")
  assert.equal(replyInput().value, "", "Escape did not clear the field")
  type("Yes, the same word.")
  assert.equal(sendButton().disabled, false)
  window.document.body.append(tab.node)
  replyInput().focus()
  // The server knows the follow-up the moment it answers.
  changes["chg-run"] = change("chg-run", "working", { run: run("working", { id: "run_2", activity: "Editing src/sub.tsx", undo: "none" }) })
  key("Enter")
  assert.equal(replyInput().disabled, false, "a disabled field drops focus to the page while it sends")
  assert.equal(replyInput().readOnly, true, "the field took more typing while it sent")
  assert.equal(window.document.activeElement, replyInput(), "focus left the field while it sent")
  assert.deepEqual([sendButton().disabled, sendButton().getAttribute("aria-disabled"), sendButton().textContent], [false, "true", "Sending…"], "a busy Send drops focus when natively disabled")
  await settle()
  assert.deepEqual(posted("/agent/run/reply")[0].body, { id: "run_1", text: "Yes, the same word." })
  tab.update()
  assert.equal(ui.cardRun()?.run.id, "run_2", "the card did not move to the follow-up")
  assert.equal(replyBox().hidden, true, "the field stays after the answer went")
  assert.equal(replyInput().value, "")
  assert.equal(window.document.activeElement, card().querySelector(".de-run-toggle"), "focus was not handed to the card")
  await wait(40)
  tab.update()
  assert.equal(card().querySelector(".de-run-state").textContent, "Working")
  assert.deepEqual(words(), ["Working"], "the row follows its change to Working")
  // A late answer about the run that asked does not bring the question back.
  changes["chg-run"] = change("chg-run", "working", { run: run("done", { files: ["src/a.tsx"], question: QUESTION }) })
  await wait(40)
  tab.update()
  assert.equal(ui.cardRun()?.run.id, "run_2")
  tab.node.remove()
})

await check("the whole question shows at 260px: no line clamp, no hover-only title (wave 4 UI review, M3)", async () => {
  await reset()
  const long = "Which red should the sale badge use, the brand red or the warning orange? The design tokens have both, and the card already uses the orange for its stock line."
  await asking({ question: long })
  const question = card().querySelector(".de-run-question")
  assert.equal(question.textContent, long, "the question was cut")
  assert.equal(question.hasAttribute("title") && question.title !== "", false, "the full question lives in a hover title, which keyboard and touch cannot reach")
  assert.doesNotMatch(cssRule(".de-run-question"), /line-clamp|overflow:\s*hidden/, "the question is clamped")
})

await check("with the log open the question shows once, in order: Asking, the question, the field, then the log (round 6, journey a item 5)", async () => {
  await reset()
  logReply = { status: 200, body: { run: { id: "run_1", state: "done", text: `I can round the box.\n\nQuestion: ${QUESTION}\n`, steps: [] } } }
  await asking()
  press(card().querySelector(".de-run-toggle"))
  await wait(40)
  tab.update()
  await wait(40)
  const visible = (node) => {
    for (let at = node; at && at !== card().parentElement; at = at.parentElement) if (at.hidden) return false
    return true
  }
  const said = [...card().querySelectorAll(".de-run-line, .de-run-question, .de-run-words, .de-run-log-empty")]
    .filter((node) => visible(node) && node.textContent.trim())
    .map((node) => node.textContent)
  assert.equal(said.filter((text) => text.includes(QUESTION)).length, 1, `the question shows ${said.filter((text) => text.includes(QUESTION)).length} times: ${JSON.stringify(said)}`)
  assert.deepEqual(said, [QUESTION, "I can round the box."], "the card does not read Asking, the question, then the log")
  assert.equal(ui.withoutQuestion(`Done.\n- **Question:** ${QUESTION}`), "Done.", "the server's list-mark form stays in the log")
  assert.equal(ui.withoutQuestion(`Question: is this one?\nNo, I went on.`), "Question: is this one?\nNo, I went on.", "an earlier Question: line was cut")
  logReply = { status: 200, body: { run: { id: "run_1", state: "working", text: "Raised the padding.", steps: [{ id: "c1", title: "Edit src/a.tsx", kind: "edit", status: "completed", paths: [] }] } } }
})

await check("a permission makes the rows say Asking too, as the card does (wave 4 UI review, minor 4)", async () => {
  await reset()
  const request = {
    requestId: "perm_1", title: "Run npm run lint", kind: "execute",
    options: [{ id: "opt-a", name: "Allow", kind: "allow_once" }, { id: "opt-b", name: "Reject", kind: "reject_once" }],
  }
  await withRun("permission", { permissions: [request] })
  assert.match(card().querySelector(".de-run-toggle").textContent, /CloudCode·Asking/)
  assert.deepEqual(words(), ["Asking"], "the card says Asking while the rows say Working")
  assert.equal(rows()[0].querySelector(".de-ann-state").dataset.deState, "asking")
  assert.match(ui.rowView(ui.outboxItems()[0]).sentence, /^Asking\. CloudCode asks before it goes on\./)
  assert.equal(replyBox().hidden, true, "a permission is answered with Allow and Deny, not the answer field")
  // Answered, the run works again and so do its rows.
  changes["chg-run"] = change("chg-run", "working", { run: run("working", { activity: "Running npm run lint" }) })
  await wait(40)
  tab.update()
  assert.deepEqual(words(), ["Working"])
})

await check("a refused answer is the server's sentence in a toast; the words and the focus stay in the field; a second Escape leaves it", async () => {
  await reset()
  await asking({ files: [] })
  replyReply = { ok: false, message: "CloudCode has no question waiting for an answer." }
  type("The brand one.")
  window.document.body.append(tab.node)
  replyInput().focus()
  key("Enter")
  await settle()
  assert.deepEqual(toasts.at(-1).slice(0, 2), ["CloudCode has no question waiting for an answer.", "error"])
  assert.equal(replyInput().value, "The brand one.")
  assert.equal(replyInput().readOnly, false)
  assert.equal(window.document.activeElement, replyInput(), "focus left the field after a refusal: Backspace would reach the canvas")
  assert.equal(ui.cardRun()?.run.id, "run_1")
  key("Escape")
  assert.equal(replyInput().value, "")
  assert.equal(window.document.activeElement, replyInput(), "the first Escape only clears")
  key("Escape")
  assert.notEqual(window.document.activeElement, replyInput(), "a second Escape on the empty field did not leave it")
  tab.node.remove()
})

await check("the field hiding under the focus hands it to the card, not the page (D8 re-review m1)", async () => {
  await reset()
  await asking()
  window.document.body.append(tab.node)
  replyInput().focus()
  type("The bra")
  // The agent settles the change over MCP while the designer types.
  changes["chg-run"] = change("chg-run", "done", { run: run("done", { files: ["src/a.tsx"], question: null }) })
  await wait(40)
  tab.update()
  assert.equal(replyBox().hidden, true)
  assert.equal(window.document.activeElement, card().querySelector(".de-run-toggle"), "focus stayed in a hidden field: the next key reaches the canvas")
  tab.node.remove()
})

await check("a waiting question raises the sticky '{Agent} is asking' toast with Show off the tab, and keeps its rows out of the next send", async () => {
  await reset()
  // Another tab in view: the editor's state outlives each case's context.
  context.chooseMode("inspecting")
  await asking()
  const ask = askToasts()
  assert.equal(ask.length, 1, "no toast while the Changes tab was out of view")
  assert.equal(ask[0][0].title, "CloudCode is asking")
  assert.equal(ask[0][0].description, QUESTION)
  assert.equal(ask[0][0].sticky, true)
  assert.equal(ask[0][2].label, "Show")
  ask[0][2].onClick()
  assert.equal(context.getState().inspectorTab, "annotations")
  // A second send while the question waits: the asking row stays with its run.
  pin("Bigger heading")
  tab.update()
  assert.deepEqual(ui.briefItems().map((item) => item.note.comment), ["Bigger heading"], "the asking row went into the next brief")
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-two", runId: "run_9", outcome: "started" }
  changes["chg-two"] = change("chg-two", "done", { run: run("done", { id: "run_9", files: ["src/b.tsx"] }) })
  await sendNow()
  await wait(40)
  tab.update()
  assert.ok(!posted("/agent").at(-1).body.brief.includes("Tighter gap"), "the asking row was sent again")
  assert.ok(rows().some((row) => row.textContent.includes("Tighter gap")), "another send cleared the asking row")
  assert.equal(ui.cardRun()?.run.id, "run_1", "a newer finished run hid the waiting question")
  assert.equal(replyBox().hidden, false)
})

await check("no field without a Question: line, nor on a stopped, failed or undone run", async () => {
  await reset()
  await withRun("done", { files: ["src/a.tsx"] }, "done")
  // The card is built once with its answer box; here it is there and hidden.
  assert.ok(replyBox() instanceof window.HTMLElement, "the card has no answer box to hide")
  assert.equal(replyBox().hidden, true, "a done run without a question shows a field")
  assert.equal(card().querySelector(".de-run-question").textContent, "", "a question shows without a Question: line")
  assert.equal(card().dataset.deRunState, "done", "the card is not in its plain done state")
  assert.deepEqual(words(), ["Done"], "the rows do not say Done")
  assert.equal(card().querySelector(".de-run-state").textContent, "Done")
  assert.equal(card().querySelector('[role="status"]').textContent, "")
  for (const [state, extra, changeState] of [["stopped", { message: "Stopped." }, "rejected"], ["failed", { message: "It broke." }, "rejected"], ["done", { undo: "done" }, "rejected"]]) {
    changes["chg-run"] = change("chg-run", changeState, { run: run(state, { files: ["src/a.tsx"], question: "Which blue?", ...extra }) })
    await wait(40)
    tab.update()
    assert.equal(replyBox().hidden, true, `${state}${extra.undo ? " (undone)" : ""} shows a field`)
  }
})

await check("Undo of a run that asked: Undone, the question goes, and the change settling says nothing more", async () => {
  await reset()
  await asking()
  const undo = card().querySelector(".de-run-undo")
  press(undo)
  press(undo)
  await settle()
  tab.update()
  assert.deepEqual(words(), ["Undone"])
  assert.equal(replyBox().hidden, true)
  const before = toasts.length
  changes["chg-run"] = change("chg-run", "rejected", { summary: "Undone.", run: run("done", { files: ["src/a.tsx"], question: null, undo: "done" }) })
  await wait(40)
  tab.update()
  assert.deepEqual(toasts.slice(before), [], "the settle after Undo raised a second toast")
  assert.deepEqual(words(), ["Undone"])
})

console.log("\nChat session link and harness project picker")

await check("the run card shows an Open chat link whenever sessionUrl is safe, and hides it for null or unsafe URLs", async () => {
  await reset()
  await withRun("working", { activity: "Searching the project", sessionUrl: null })
  const row = () => card().querySelector(".de-run-session")
  const link = () => card().querySelector("a.de-run-session-link")
  assert.equal(row().hidden, true, "hidden when sessionUrl is null")
  assert.equal(link().getAttribute("href"), null, "no href when sessionUrl is absent")

  changes["chg-run"] = change("chg-run", "working", {
    run: run("working", { activity: "Searching the project", sessionUrl: "http://localhost:4096/L3JlcG8/session/ses_1" }),
  })
  await wait(40)
  tab.update()
  assert.equal(row().hidden, false)
  assert.equal(link().tagName, "A")
  assert.equal(link().getAttribute("href"), "http://localhost:4096/L3JlcG8/session/ses_1")
  assert.equal(link().getAttribute("target"), "_blank")
  assert.equal(link().getAttribute("rel"), "noopener noreferrer")
  assert.equal(link().getAttribute("aria-label"), "Open chat in CloudCode")
  assert.equal(link().title, "Open this chat session in CloudCode")
  assert.ok(link().querySelector("svg"), "Open chat link carries its external-link icon")
  assert.match(link().textContent, /Open chat/)

  // Link stays prominent when the run asks a question, finishes, fails, or stops.
  for (const [state, changeState, extra] of [
    ["done", "working", { question: "Keep the border?", sessionUrl: "http://localhost:4096/s/4" }],
    ["done", "done", { files: ["src/a.tsx"], sessionUrl: "codex://threads/thr_1", agentId: "codex", agentName: "Codex" }],
    ["failed", "rejected", { message: "Timed out.", errorCode: "timeout", sessionUrl: "http://localhost:4096/s/2" }],
    ["stopped", "rejected", { message: "Stopped.", sessionUrl: "http://localhost:4096/s/3" }],
  ]) {
    await reset()
    await withRun(state, extra, changeState)
    assert.equal(row().hidden, false, `link hidden in ${state}`)
    assert.equal(link().getAttribute("href"), extra.sessionUrl)
    assert.equal(link().getAttribute("target"), "_blank")
    assert.equal(link().getAttribute("rel"), "noopener noreferrer")
    assert.equal(link().getAttribute("aria-label"), `Open chat in ${extra.agentName ?? "CloudCode"}`)
  }

  // Unsafe URLs are stripped by cleanRun and hide the link.
  for (const unsafe of ["javascript:alert(1)", "file:///etc/passwd", "http://evil.example.com/s/1"]) {
    await reset()
    await withRun("working", { sessionUrl: unsafe })
    assert.equal(row().hidden, true, `unsafe url ${unsafe} should be hidden`)
    assert.equal(link().getAttribute("href"), null)
  }
})

await check("the Project picker shows only when a local harness has multiple projects, persists per app+agent, and sends the chosen project", async () => {
  const projectRow = () => tab.node.querySelector(".de-ann-project")
  const projectMenu = () => tab.node.querySelector(".de-ann-project select")
  const targetMenu = () => menu()

  // Single project -> hidden.
  await reset({
    agents: [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude Code" }],
    projects: {
      codex: [{ id: "current", name: "app", detail: "Current app", isDefault: true }],
    },
  })
  assert.equal(projectRow().hidden, true, "one project hides the picker")

  // Multiple projects -> shown, disambiguates duplicate names, persists per agent, sends project id.
  await reset({
    agents: [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude Code" }],
    projects: {
      codex: [
        { id: "current", name: "app", detail: "Current app", isDefault: true },
        { id: "proj_aaaaaaaaaaaa", name: "Design Workspace", detail: "Repository root", isDefault: false },
        { id: "proj_bbbbbbbbbbbb", name: "app", detail: "other-repo", isDefault: false },
      ],
      claude: [
        { id: "current", name: "app", detail: "Current app", isDefault: true },
        { id: "proj_cccccccccccc", name: "Claude Proj", detail: null, isDefault: false },
      ],
    },
  })
  assert.equal(projectRow().hidden, false)
  const labels = [...projectMenu().options].map((option) => option.textContent)
  assert.deepEqual(labels, ["app (Current app)", "Design Workspace", "app (other-repo)"])
  assert.equal(projectMenu().value, "current")

  // Pick a project for Codex and send -> body.project carries the opaque id.
  projectMenu().value = "proj_aaaaaaaaaaaa"
  projectMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  pin("Tighter spacing")
  agentReply = { ok: true, message: "Sent to Codex.", changeId: "chg-proj", runId: "run_p1", outcome: "started" }
  await sendNow()
  assert.equal(posted("/agent").at(-1).body.project, "proj_aaaaaaaaaaaa")

  // Switch to Claude -> shows Claude's projects, defaulting to current (Codex pick stays separate).
  targetMenu().value = "agent:claude"
  targetMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(projectRow().hidden, false)
  assert.equal(projectMenu().value, "current")
  assert.deepEqual([...projectMenu().options].map((option) => option.textContent), ["app", "Claude Proj"])

  // Switch to MCP -> Project row hides.
  targetMenu().value = "mcp"
  targetMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(projectRow().hidden, true)

  // Switch back to Codex -> restores the stored Codex project choice.
  targetMenu().value = "agent:codex"
  targetMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(projectRow().hidden, false)
  assert.equal(projectMenu().value, "proj_aaaaaaaaaaaa")
})

await check("harness settings render Model, dynamic per-model Effort, and extra select/boolean options and send them in agentConfig", async () => {
  const optionsBox = () => tab.node.querySelector(".de-ann-harness-options")
  const optionRow = (id) => tab.node.querySelector(`.de-ann-harness-option[data-de-option="${id}"]`)
  const optionSelect = (id) => optionRow(id)?.querySelector("select")
  const optionSwitch = (id) => optionRow(id)?.querySelector('[role="switch"]')

  await reset({
    agents: [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude Code" }],
    options: {
      codex: [
        {
          id: "model",
          name: "Model",
          description: "Choose a model.",
          category: "model",
          type: "select",
          currentValue: "p/alpha",
          options: [
            { value: "p/alpha", name: "Alpha" },
            { value: "p/beta", name: "Beta" },
          ],
        },
        {
          id: "__variant",
          name: "Effort",
          description: "How much reasoning effort the model spends.",
          category: "thought_level",
          type: "select",
          currentValue: "",
          options: [],
          variantsByModel: {
            "p/alpha": [
              { value: "low", name: "Low" },
              { value: "high", name: "High" },
            ],
          },
        },
        {
          id: "mode",
          name: "Session Mode",
          description: null,
          category: "mode",
          type: "select",
          currentValue: "build",
          options: [
            { value: "build", name: "Build" },
            { value: "plan", name: "Plan" },
          ],
        },
        {
          id: "web_search",
          name: "Web search",
          description: "Allow searching the web.",
          category: null,
          type: "boolean",
          currentValue: false,
        },
      ],
    },
  })

  assert.equal(optionsBox().hidden, false)
  assert.equal(optionSelect("model").value, "p/alpha")
  assert.equal(optionRow("__variant").hidden, false, "Alpha has effort variants")
  assert.deepEqual([...optionSelect("__variant").options].map((o) => [o.value, o.textContent]), [
    ["", "Default"],
    ["low", "Low"],
    ["high", "High"],
  ])

  // Choose High effort, Plan mode, and toggle Web search on -> sent in agentConfig.
  optionSelect("__variant").value = "high"
  optionSelect("__variant").dispatchEvent(new window.Event("change", { bubbles: true }))
  optionSelect("mode").value = "plan"
  optionSelect("mode").dispatchEvent(new window.Event("change", { bubbles: true }))
  press(optionSwitch("web_search"))
  tab.update()
  assert.equal(optionSwitch("web_search").getAttribute("aria-checked"), "true")

  pin("Make the card tighter")
  agentReply = { ok: true, message: "Sent to Codex.", changeId: "chg-cfg", runId: "run_c1", outcome: "started" }
  await sendNow()
  assert.deepEqual(posted("/agent").at(-1).body.agentConfig, {
    __variant: "high",
    mode: "plan",
    web_search: true,
  })

  // Switch model to Beta (which has no variants) -> Effort row hides and Model keeps focus/node identity.
  const modelEl = optionSelect("model")
  modelEl.value = "p/beta"
  modelEl.dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(optionSelect("model"), modelEl, "changing Model does not rebuild its select element")
  assert.equal(optionRow("__variant").hidden, true, "Effort hides when the chosen model has no variants")

  // Switch target to MCP -> harness options hide.
  menu().value = "mcp"
  menu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(optionsBox().hidden, true)
})

await check("a stored sendTarget whose agent is missing in connections falls back to the first connected agent", async () => {
  await reset({ agents: [{ id: "codex", name: "Codex" }] })
  ui.updateSettings({ sendTarget: "agent:cloudcode" })
  agentsRoute = () => ({
    status: 200,
    body: {
      agents: [{ id: "codex", name: "Codex" }],
      connections: [
        { id: "cloudcode", name: "CloudCode", state: "missing", version: null, needs: null },
        { id: "codex", name: "Codex", state: "connected", version: "1.0.0", needs: null },
      ],
      projects: {},
      options: {},
    },
  })
  await ui.refreshAgents("/__dezzi")
  tab.update()
  assert.equal(ui.sendTarget(), "agent:codex")
  assert.equal(menu().value, "agent:codex")
})

await check("on-demand ?options= probe merges both newly discovered harness options and updated projects", async () => {
  await reset({
    agents: [{ id: "codex", name: "Codex" }],
    projects: { codex: [{ id: "current", name: "ui", detail: "Current app", isDefault: true }] },
    options: {},
  })
  // First read had only 1 project and no options; mount triggered ?options=codex.
  agentsRoute = (url) => {
    if (url.includes("?options=codex")) {
      return {
        status: 200,
        body: {
          agents: [{ id: "codex", name: "Codex" }],
          projects: {
            codex: [
              { id: "proj_aaaaaaaaaaaa", name: "Command Center", detail: null, isDefault: true },
              { id: "current", name: "ui", detail: "Current app", isDefault: false },
            ],
          },
          options: {
            codex: [
              { id: "model", name: "Model", description: null, category: "model", type: "select", currentValue: "m/1", options: [{ value: "m/1", name: "M1" }, { value: "m/2", name: "M2" }] },
            ],
          },
        },
      }
    }
    return { status: 200, body: { agents: [{ id: "codex", name: "Codex" }], projects: {}, options: {} } }
  }
  ui.resetAgentRunForTest()
  await ui.refreshAgents("/__dezzi")
  tab.update()
  await settle()
  tab.update()
  const projectRow = tab.node.querySelector(".de-ann-project")
  const projectSelect = tab.node.querySelector(".de-ann-project select")
  assert.equal(projectRow.hidden, false, "projects returned by ?options= probe reveal the Project picker")
  assert.equal(projectSelect.value, "proj_aaaaaaaaaaaa", "enclosing sidebar default is selected")
  assert.equal(tab.node.querySelector('.de-ann-harness-option[data-de-option="model"] select')?.value, "m/1")
})

console.log("\nGrouped sent items inside .de-run-sent")

await check("unsent draft notes stay in Notes and edits while sent notes and edits group inside .de-run-sent with no duplicates, shared numbering, state words, and hover-to-pin", async () => {
  await reset()
  const element = mount('<button class="btn">Buy</button>')
  const note1 = pin("Tighter gap above the button")
  await settle()
  ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "opacity", value: "0.5" }], "Opacity")
  await settle()
  const edit2 = ui.edits()[0]
  await sendNow()
  changes["chg-run"] = change("chg-run", "working", {
    run: run("working", { activity: "Editing src/a.tsx", sessionKey: "sess_1" }),
  })
  await wait(40)
  tab.update()

  // With all items sent into the active session: Notes and edits leaves, empty mascot stays away, .de-run-sent holds both.
  assert.equal(tab.node.querySelector(".de-ann-list"), null, "Notes and edits stayed with no unsent drafts")
  assert.equal(tab.node.querySelector(".de-ann-empty"), null, "empty mascot appeared while a session is active")
  const topClasses = () => [...tab.node.children].map((child) => child.className)
  assert.deepEqual(
    topClasses(),
    ["de-run", "de-ann-ctas", "de-section", "de-section", "de-section"],
    "with no unsent drafts, active session leads with CTAs right below"
  )
  const sentSection = () => card().querySelector(".de-run-sent")
  assert.equal(sentSection().hidden, false)
  assert.equal(sentSection().classList.contains("de-run-sent--link-only"), false)
  assert.equal(sentSection().querySelector(".de-run-sent-head").textContent, "2 sent")

  // Add an unsent draft note: it stays in Notes and edits with number 3, while 1 and 2 stay in .de-run-sent.
  // The controls (.de-ann-ctas: visibility, trash, Start new chat, Copy) move directly under Notes and edits,
  // grouped with the unsent annotations above the active session container.
  const draft3 = pin("Draft note after send")
  tab.update()
  assert.deepEqual(
    topClasses(),
    ["de-section", "de-ann-ctas", "de-run", "de-section", "de-section", "de-section"],
    "unsent draft groups Notes and edits with .de-ann-ctas above .de-run"
  )
  const draftRows = [...tab.node.querySelectorAll(".de-ann-list .de-ann-item")]
  const sentRows = [...sentSection().querySelectorAll(".de-ann-item")]
  assert.deepEqual(draftRows.map((row) => [Number(row.querySelector(".de-ann-index").textContent), row.getAttribute("data-item")]), [
    [3, draft3.id],
  ])
  assert.deepEqual(sentRows.map((row) => [Number(row.querySelector(".de-ann-index").textContent), row.getAttribute("data-item")]), [
    [1, note1.id],
    [2, edit2.id],
  ])
  assert.deepEqual(sentRows.map((row) => row.querySelector(".de-ann-state")?.textContent), ["Working", "Working"])
  assert.equal(draftRows[0].querySelector(".de-ann-state"), null, "unsent draft got a state word")

  // Deleting the unsent draft returns the column cleanly to .de-run leading above .de-ann-ctas.
  press(draftRows[0].querySelector(".de-mini--danger"))
  tab.update()
  assert.deepEqual(
    topClasses(),
    ["de-run", "de-ann-ctas", "de-section", "de-section", "de-section"],
    "removing last unsent draft restores .de-run above .de-ann-ctas"
  )

  // Re-add draft3 for the duplicate and hover-to-pin assertions below.
  const draft3b = pin("Draft note after send")
  tab.update()
  const draftRowsB = [...tab.node.querySelectorAll(".de-ann-list .de-ann-item")]
  const sentRowsB = [...sentSection().querySelectorAll(".de-ann-item")]
  assert.equal(draftRowsB[0].getAttribute("data-item"), draft3b.id)

  // Zero duplicates across the whole tab.
  const allIds = rows().map((row) => row.getAttribute("data-item"))
  assert.equal(allIds.length, 3)
  assert.equal(new Set(allIds).size, 3, `duplicate rows rendered: ${JSON.stringify(allIds)}`)

  // Hover-to-pin works in both directions for rows inside .de-run-sent.
  const hovered = []
  const onHover = (event) => hovered.push(event.detail.id)
  window.addEventListener("dezzi:annotation-hover", onHover)
  try {
    sentRowsB[0].dispatchEvent(new window.MouseEvent("mouseenter", { bubbles: false }))
    assert.equal(sentRowsB[0].classList.contains("de-ann-item--hover"), true)
    assert.equal(hovered.at(-1), note1.id)
    sentRowsB[0].dispatchEvent(new window.MouseEvent("mouseleave", { bubbles: false }))
    assert.equal(sentRowsB[0].classList.contains("de-ann-item--hover"), false)
    assert.equal(hovered.at(-1), null)

    window.dispatchEvent(new window.CustomEvent("dezzi:marker-hover", { detail: { id: edit2.id } }))
    assert.equal(sentRowsB[1].classList.contains("de-ann-item--hover"), true, "marker hover did not light sent row inside .de-run-sent")
    assert.equal(sentRowsB[0].classList.contains("de-ann-item--hover"), false)
  } finally {
    window.removeEventListener("dezzi:annotation-hover", onHover)
  }
})

await check("multiple sends to the same chat sessionKey group together in .de-run-sent while a different sessionKey stays separate", async () => {
  await reset()
  const note1 = pin("First send note")
  changes["chg-run"] = change("chg-run", "working", {
    run: run("working", { id: "run_1", activity: "Editing src/a.tsx", sessionKey: "sess_shared" }),
  })
  await sendNow()
  await wait(40)
  tab.update()

  const note2 = pin("Second send note in same chat")
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-two", runId: "run_2", outcome: "started" }
  changes["chg-two"] = change("chg-two", "working", {
    run: run("queued", { id: "run_2", startedAt: null, sessionKey: "sess_shared" }),
  })
  await sendNow()
  await wait(40)
  tab.update()

  const sentSection = card().querySelector(".de-run-sent")
  assert.equal(sentSection.hidden, false)
  assert.equal(sentSection.querySelector(".de-run-sent-head").textContent, "2 sent")
  const sentRows = [...sentSection.querySelectorAll(".de-ann-item")]
  assert.deepEqual(sentRows.map((row) => [Number(row.querySelector(".de-ann-index").textContent), row.getAttribute("data-item")]), [
    [1, note1.id],
    [2, note2.id],
  ])
  assert.deepEqual(sentRows.map((row) => row.querySelector(".de-ann-state")?.textContent), ["Working", "Sent"])
  assert.equal(tab.node.querySelector(".de-ann-list"), null, "sent items from the same session leaked into Notes and edits")

  // A third send into a different sessionKey becomes the newest active session; earlier session's rows stay outside .de-run-sent.
  const note3 = pin("Fresh chat note")
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-three", runId: "run_3", outcome: "started" }
  changes["chg-two"] = change("chg-two", "working", {
    run: run("working", { id: "run_2", startedAt: Date.now() - 10_000, sessionKey: "sess_shared" }),
  })
  changes["chg-three"] = change("chg-three", "working", {
    run: run("queued", { id: "run_3", startedAt: null, sessionKey: "sess_other" }),
  })
  await sendNow()
  await wait(40)
  tab.update()

  assert.equal(card().querySelector(".de-run-sent-head").textContent, "1 sent")
  assert.deepEqual(
    [...card().querySelectorAll(".de-run-sent .de-ann-item")].map((row) => row.getAttribute("data-item")),
    [note3.id]
  )
  assert.deepEqual(
    [...tab.node.querySelectorAll(".de-ann-list .de-ann-item")].map((row) => row.getAttribute("data-item")),
    [note1.id, note2.id]
  )
})

await check("when clearOnCopy empties the outbox, .de-run-sent still renders the session's sentItems and hides the empty mascot", async () => {
  await reset()
  ui.updateSettings({ clearOnCopy: true })
  const element = mount('<button class="btn">Buy</button>')
  pin("Tighter gap above the button")
  await settle()
  ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "width", value: "120px" }], "Width")
  await settle()
  await sendNow()

  assert.equal(ui.annotations().length, 0)
  assert.equal(ui.edits().length, 0)
  assert.equal(tab.node.querySelector(".de-ann-empty"), null, "empty mascot showed while chat session is active")
  const sentSection = card().querySelector(".de-run-sent")
  assert.equal(sentSection.hidden, false, ".de-run-sent disappeared when clearOnCopy emptied the outbox")
  assert.equal(sentSection.querySelector(".de-run-sent-head").textContent, "2 sent")
  const fallbackTexts = [...sentSection.querySelectorAll(".de-run-sent-row .de-run-sent-row-text")].map((n) => n.textContent)
  assert.equal(fallbackTexts[0], "Tighter gap above the button")
  assert.match(fallbackTexts[1], /width to 120px/)
  assert.deepEqual([...sentSection.querySelectorAll(".de-run-sent-row .de-ann-index")].map((n) => n.textContent), ["1", "2"])

  // A subsequent /changes poll that omits sentItems preserves the client-seeded fallback items.
  changes["chg-run"] = change("chg-run", "working", {
    run: run("working", { activity: "Editing src/a.tsx", sessionKey: "sess_clear" }),
  })
  await wait(40)
  tab.update()
  assert.equal(sentSection.hidden, false)
  assert.equal(sentSection.querySelector(".de-run-sent-head").textContent, "2 sent")

  // A second clearOnCopy send into the same sessionKey merges both sends' sentItems into .de-run-sent.
  pin("Rounder corners")
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-two", runId: "run_2", outcome: "started" }
  changes["chg-two"] = change("chg-two", "working", {
    run: run("working", { id: "run_2", activity: "Editing src/b.tsx", sessionKey: "sess_clear" }),
  })
  await sendNow()
  await wait(40)
  tab.update()
  assert.equal(sentSection.querySelector(".de-run-sent-head").textContent, "3 sent")
  const merged = [...sentSection.querySelectorAll(".de-run-sent-row .de-run-sent-row-text")].map((n) => n.textContent)
  assert.equal(merged.length, 3)
  assert.ok(merged.includes("Tighter gap above the button"))
  assert.ok(merged.includes("Rounder corners"))
})

console.log("\nActionable recovery bars and unwrapped errors")

const recoveryButtons = () =>
  [...card().querySelectorAll(".de-run-recovery button.de-run-fix")].map((btn) => ({
    id: btn.dataset.deFix,
    label: btn.textContent,
    primary: btn.classList.contains("de-run-fix--primary"),
    node: btn,
  }))

await check("blocked and exited failures offer Retry + Reconnect (alone) or Retry + Switch agent (with another ready agent), and Retry triggers a new send", async () => {
  // Single installed agent -> Retry + Reconnect.
  for (const code of ["blocked", "exited"]) {
    await reset({ agents: [CLOUDCODE] })
    await withRun("failed", { message: `Agent ${code}.`, errorCode: code, undo: "none" }, "rejected")
    const btns = recoveryButtons()
    assert.deepEqual(btns.map((b) => [b.label, b.primary]), [["Retry", true], ["Reconnect", false]], code)

    // Clicking Reconnect posts POST /agent/agents for this agent.
    press(btns[1].node)
    await wait(20)
    const connectPosts = calls.filter((c) => c.url.endsWith("/agent/agents") && c.body?.id === "cloudcode")
    assert.equal(connectPosts.length, 1, `${code}: Reconnect did not post /agent/agents`)
    assert.deepEqual(connectPosts[0].body, { id: "cloudcode", connected: true })

    // Clicking Retry triggers a new POST /agent send.
    const sendsBefore = posted("/agent").length
    agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-retry", runId: "run_retry", outcome: "started" }
    press(btns[0].node)
    await wait(30)
    tab.update()
    assert.equal(posted("/agent").length, sendsBefore + 1, `${code}: Retry did not trigger a new send`)
  }

  // Another connected agent available -> Retry + Switch agent.
  await reset({ agents: [CLOUDCODE, JETSKI] })
  await withRun("failed", { message: "CloudCode exited.", errorCode: "exited", undo: "none" }, "rejected")
  const btns = recoveryButtons()
  assert.deepEqual(btns.map((b) => [b.label, b.primary]), [["Retry", true], ["Switch agent", false]])
  press(btns[1].node)
  await settle()
  tab.update()
  assert.equal(ui.sendTarget(), "agent:jetski")
  assert.equal(toasts.at(-1)[0], "Switched to JetSki.")
})

await check("needs-sign-in offers Retry + Copy command, copies recoveryCommand, and Retry sends again", async () => {
  for (const [state, extra] of [
    ["needs-sign-in", { message: "Sign in required.", recoveryCommand: "cloudcode auth login", undo: "none" }],
    ["failed", { message: "Sign in required.", errorCode: "needs-sign-in", recoveryCommand: "cloudcode login", undo: "none" }],
  ]) {
    await reset({ agents: [CLOUDCODE] })
    await withRun(state, extra, "rejected")
    const btns = recoveryButtons()
    assert.deepEqual(btns.map((b) => [b.label, b.primary]), [["Retry", true], ["Copy command", false]], state)

    press(btns[1].node)
    await settle()
    assert.equal(clipboard.at(-1), extra.recoveryCommand)
    assert.equal(toasts.at(-1)[0].title, "Copied command")

    const sendsBefore = posted("/agent").length
    agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-signin-retry", runId: "run_sr", outcome: "started" }
    press(btns[0].node)
    await wait(30)
    assert.equal(posted("/agent").length, sendsBefore + 1)
  }
})

await check("missing-binary offers Switch agent (primary) + Copy brief", async () => {
  await reset({ agents: [CLOUDCODE, JETSKI] })
  await withRun("failed", { message: "CloudCode binary not found.", errorCode: "missing-binary", undo: "none" }, "rejected")
  const btns = recoveryButtons()
  assert.deepEqual(btns.map((b) => [b.label, b.primary]), [["Switch agent", true], ["Copy brief", false]])

  press(btns[1].node)
  await settle()
  assert.ok(clipboard.length > 0 && clipboard.at(-1).includes("Tighter gap"), "Copy brief did not copy the brief")

  press(btns[0].node)
  await settle()
  assert.equal(ui.sendTarget(), "agent:jetski")
})

await check("policy-refused offers Allow all & retry + Agent settings, and both actions work", async () => {
  await reset({ agents: [CLOUDCODE] })
  ui.updateSettings({ agentPolicy: "edits" })
  await withRun("failed", { message: "CloudCode refused because policy blocked a command.", errorCode: "policy-refused", undo: "none" }, "rejected")
  const btns = recoveryButtons()
  assert.deepEqual(btns.map((b) => [b.label, b.primary]), [["Allow all & retry", true], ["Agent settings", false]])

  // Collapse Agent section, press Agent settings -> expands and focuses Connect to.
  window.document.body.append(tab.node)
  try {
    const agentSection = [...tab.node.querySelectorAll(".de-section")].find(
      (sec) => sec.querySelector(".de-section-title")?.textContent.trim() === "Agent"
    )
    const toggle = agentSection.querySelector(".de-section-toggle")
    press(toggle)
    assert.equal(toggle.getAttribute("aria-expanded"), "false")
    press(btns[1].node)
    assert.equal(toggle.getAttribute("aria-expanded"), "true")
    assert.equal(window.document.activeElement, menu())

    // Press Allow all & retry -> updates policy to "all" and posts a new /agent send with policy: "all".
    const sendsBefore = posted("/agent").length
    agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-allow-all", runId: "run_all", outcome: "started" }
    press(btns[0].node)
    await wait(30)
    assert.equal(ui.annotationSettings().agentPolicy, "all")
    assert.equal(posted("/agent").length, sendsBefore + 1)
    assert.equal(posted("/agent").at(-1).body.policy, "all")
  } finally {
    tab.node.remove()
  }
})

await check("timeout, rpc-error, and unknown failures offer Retry + Copy brief", async () => {
  for (const code of ["timeout", "rpc-error", "unknown"]) {
    await reset({ agents: [CLOUDCODE] })
    await withRun("failed", { message: `Failed with ${code}.`, errorCode: code, undo: "none" }, "rejected")
    const btns = recoveryButtons()
    assert.deepEqual(btns.map((b) => [b.label, b.primary]), [["Retry", true], ["Copy brief", false]], code)

    press(btns[1].node)
    await settle()
    assert.ok(clipboard.at(-1).includes("Tighter gap"), `${code}: Copy brief did not write to clipboard`)

    const sendsBefore = posted("/agent").length
    agentReply = { ok: true, message: "Sent to CloudCode.", changeId: `chg-${code}`, runId: `run_${code}`, outcome: "started" }
    press(btns[0].node)
    await wait(30)
    assert.equal(posted("/agent").length, sendsBefore + 1, `${code}: Retry did not send again`)
  }
})

await check("stopped run offers Retry alone and hides recovery once undone", async () => {
  await reset({ agents: [CLOUDCODE] })
  await withRun("stopped", { message: "Stopped.", files: ["src/a.tsx"] }, "rejected")
  const btns = recoveryButtons()
  assert.deepEqual(btns.map((b) => [b.label, b.primary]), [["Retry", true]])

  const sendsBefore = posted("/agent").length
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-stop-retry", runId: "run_sr", outcome: "started" }
  changes["chg-stop-retry"] = change("chg-stop-retry", "working", {
    run: run("working", { id: "run_sr", activity: "Retrying..." }),
  })
  press(btns[0].node)
  await wait(30)
  assert.equal(posted("/agent").length, sendsBefore + 1)

  // Once undone, the recovery bar hides.
  changes["chg-stop-retry"] = change("chg-stop-retry", "rejected", {
    run: run("stopped", { id: "run_sr", message: "Stopped.", files: ["src/a.tsx"], undo: "done" }),
  })
  ui.setChangeStateForTest(changes["chg-stop-retry"])
  tab.update()
  assert.equal(card().querySelector(".de-run-recovery").hidden, true)
})

await check("Agent section offers inline Retry + Copy brief when MCP is offline and inline Retry when local Connect fails", async () => {
  // MCP offline in Agent section -> .de-mcp-error with Retry + Copy brief.
  await reset({ agents: [] })
  mcpStatus = { url: null, listening: false, agents: 0, waiting: 0, reason: "Port 5747 is busy." }
  tab.update()
  // Trigger a fresh MCP poll by toggling target to mcp via select.
  menu().value = "mcp"
  menu().dispatchEvent(new window.Event("change", { bubbles: true }))
  await wait(20)
  tab.update()

  const mcpError = tab.node.querySelector(".de-mcp-details .de-mcp-error")
  assert.equal(mcpError.hidden, false)
  assert.equal(mcpError.getAttribute("role"), "alert")
  assert.match(mcpError.textContent, /Not running\. Port 5747 is busy\./)
  const mcpBtns = [...mcpError.querySelectorAll("button.de-run-fix")]
  assert.deepEqual(mcpBtns.map((b) => [b.textContent, b.classList.contains("de-run-fix--primary")]), [
    ["Retry", true],
    ["Copy brief", false],
  ])

  pin("Offline note")
  tab.update()
  press(mcpBtns[1])
  await settle()
  assert.ok(clipboard.at(-1).includes("Offline note"), "MCP offline Copy brief did not copy the brief")

  // Retry re-checks /mcp/status and hides the error when MCP comes back online.
  mcpStatus = { url: "http://127.0.0.1:5747/mcp", listening: true, agents: 1, waiting: 1 }
  press(mcpBtns[0])
  await wait(20)
  tab.update()
  assert.equal(mcpError.hidden, true, "MCP Retry did not clear the offline error once online")

  // Local Connect failure -> inline .de-mcp-error and Retry button.
  await reset()
  agentsRoute = () => ({
    status: 200,
    body: {
      agents: [CLOUDCODE],
      connections: [
        { id: "cloudcode", name: "CloudCode", state: "connected", version: null, needs: null },
        { id: "jetski", name: "JetSki", state: "off", version: null, needs: null },
      ],
    },
  })
  connectRoute = () => ({ status: 500, body: { ok: false, message: "JetSki did not answer the probe." } })
  await ui.refreshAgents("/__dezzi")
  ui.updateSettings({ sendTarget: "agent:jetski" })
  tab.update()
  const connectRow = tab.node.querySelector(".de-agent-connect")
  const connectError = tab.node.querySelector(".de-mcp > .de-mcp-error")
  press(connectRow.querySelector("button"))
  await wait(20)
  tab.update()
  assert.equal(connectRow.querySelector(".de-ann-setting-name").textContent, "Connection failed")
  assert.equal(connectRow.querySelector("button").textContent, "Retry")
  assert.equal(connectError.hidden, false)
  assert.equal(connectError.textContent, "JetSki did not answer the probe.")

  connectRoute = () => ({ status: 200, body: { ok: true, agent: { id: "jetski", name: "JetSki", state: "connected", version: null, needs: null } } })
  press(connectRow.querySelector("button"))
  await wait(20)
  tab.update()
  assert.equal(connectError.hidden, true)
  assert.equal(connectRow.hidden, true)
})

await check("error messages are never clamped or truncated with -webkit-line-clamp", async () => {
  await reset({ agents: [CLOUDCODE] })
  const longError =
    "CloudCode stopped before it finished because the local workspace bridge closed unexpectedly after three retries. Check your terminal session or copy the brief to continue manually without losing any notes."
  await withRun("failed", { message: longError, errorCode: "rpc-error", undo: "none" }, "rejected")
  const line = card().querySelector(".de-run-line")
  assert.equal(line.textContent, longError)
  assert.equal(line.classList.contains("de-run-line--danger"), true)
  assert.equal(line.classList.contains("de-run-line--two"), false, "danger errors must never take the 2-line clamp class")

  const dangerRule = cssRule(".de-run-line--danger")
  assert.match(dangerRule, /display:\s*block/)
  assert.match(dangerRule, /-webkit-line-clamp:\s*unset/)
  assert.match(dangerRule, /white-space:\s*normal/)
  assert.match(dangerRule, /overflow:\s*visible/)
  assert.match(dangerRule, /text-overflow:\s*clip/)
  assert.match(dangerRule, /overflow-wrap:\s*anywhere/)
  assert.doesNotMatch(dangerRule, /-webkit-line-clamp:\s*\d/)
  assert.doesNotMatch(dangerRule, /text-overflow:\s*ellipsis/)

  const mcpErrRule = cssRule(".de-mcp-error")
  assert.match(mcpErrRule, /white-space:\s*normal/)
  assert.match(mcpErrRule, /overflow-wrap:\s*anywhere/)
  assert.doesNotMatch(mcpErrRule, /-webkit-line-clamp/)
  assert.doesNotMatch(mcpErrRule, /text-overflow:\s*ellipsis/)

  const twoRule = cssRule(".de-run-line--two")
  assert.match(twoRule, /display:\s*block/)
  assert.match(twoRule, /white-space:\s*normal/)
  assert.match(twoRule, /overflow:\s*visible/)
  assert.match(twoRule, /text-overflow:\s*clip/)
  assert.doesNotMatch(twoRule, /-webkit-line-clamp/)
  assert.doesNotMatch(twoRule, /text-overflow:\s*ellipsis/)
})

await check("abnormal done message renders unwrapped in danger ink with Retry, and expanded error codes offer expected recovery", async () => {
  // Done with non-empty message -> danger ink + Retry.
  await reset({ agents: [CLOUDCODE] })
  const refusal = "CloudCode hit its turn limit before finishing the last edit."
  await withRun("done", { message: refusal, files: ["src/a.tsx"], undo: "ready" }, "done")
  const line = card().querySelector(".de-run-line")
  assert.equal(line.textContent, refusal)
  assert.equal(line.classList.contains("de-run-line--danger"), true)
  assert.deepEqual(recoveryButtons().map((b) => [b.label, b.primary]), [["Retry", true]])

  // needs-sign-in without recoveryCommand falls back to Retry + Copy brief (never agentName.toLowerCase()).
  await reset({ agents: [{ id: "gemini", name: "Gemini CLI" }] })
  await withRun("needs-sign-in", { agentId: "gemini", agentName: "Gemini CLI", message: "Sign in required.", recoveryCommand: null, undo: "none" }, "rejected")
  assert.deepEqual(recoveryButtons().map((b) => [b.label, b.primary]), [["Retry", true], ["Copy brief", false]])

  // missing-binary with recoveryCommand includes Copy install alongside Switch agent.
  await reset({ agents: [CLOUDCODE, JETSKI] })
  await withRun("failed", { message: "Adapter missing.", errorCode: "missing-binary", recoveryCommand: "npm install -g @example/acp", undo: "none" }, "rejected")
  let btns = recoveryButtons()
  assert.deepEqual(btns.map((b) => [b.label, b.primary]), [
    ["Switch agent", true],
    ["Copy install", false],
    ["Copy brief", false],
  ])
  press(btns[1].node)
  await settle()
  assert.equal(clipboard.at(-1), "npm install -g @example/acp")

  // adapter error code with recoveryCommand offers Retry + Copy install + Switch agent; without, Retry + Switch agent.
  await reset({ agents: [CLOUDCODE, JETSKI] })
  await withRun("failed", { message: "Adapter needed.", errorCode: "adapter", recoveryCommand: "npm install -g @example/adapter", undo: "none" }, "rejected")
  btns = recoveryButtons()
  assert.deepEqual(btns.map((b) => [b.label, b.primary]), [
    ["Retry", true],
    ["Copy install", false],
    ["Switch agent", false],
  ])
  press(btns[1].node)
  await settle()
  assert.equal(clipboard.at(-1), "npm install -g @example/adapter")

  await reset({ agents: [CLOUDCODE, JETSKI] })
  await withRun("failed", { message: "Adapter needed.", errorCode: "adapter", recoveryCommand: null, undo: "none" }, "rejected")
  assert.deepEqual(recoveryButtons().map((b) => [b.label, b.primary]), [
    ["Retry", true],
    ["Switch agent", false],
  ])

  // not-ready and spawn-failed are recognized error codes.
  await reset({ agents: [CLOUDCODE] })
  await withRun("failed", { message: "Not ready.", errorCode: "not-ready", undo: "none" }, "rejected")
  assert.deepEqual(recoveryButtons().map((b) => [b.label, b.primary]), [["Retry", true], ["Reconnect", false]])

  await reset({ agents: [CLOUDCODE] })
  await withRun("failed", { message: "Spawn failed.", errorCode: "spawn-failed", undo: "none" }, "rejected")
  assert.deepEqual(recoveryButtons().map((b) => [b.label, b.primary]), [["Retry", true], ["Copy brief", false]])
})

await check("run card preserves DOM and focus across polls, restores focus to toggle when hidden, exposes list/region ARIA, and groups Same chat before first poll", async () => {
  await reset({ agents: [CLOUDCODE] })
  window.document.body.append(tab.node)
  try {
    ui.updateSettings({ sendMode: "current" })
    const note1 = pin("First item in chat")
    await sendNow()
    changes["chg-run"] = change("chg-run", "working", {
      run: run("working", { id: "run_1", sessionKey: "sess_keep", sessionUrl: "http://127.0.0.1:3000/chat/1", activity: "Working" }),
    })
    await wait(40)
    tab.update()

    // Accessibility attributes on sent list, head, log region.
    const sentHead = card().querySelector(".de-run-sent-head")
    const sentList = card().querySelector(".de-run-sent-list")
    const logRegion = card().querySelector(".de-run-log")
    assert.equal(sentHead.id, "de-run-sent-head")
    assert.equal(sentList.getAttribute("role"), "list")
    assert.equal(sentList.getAttribute("aria-labelledby"), "de-run-sent-head")
    assert.equal(sentList.querySelector(".de-ann-item").getAttribute("role"), "listitem")
    assert.equal(logRegion.getAttribute("aria-label"), "Run details")

    // Unchanged poll keeps exact DOM nodes in .de-run-sent-list.
    const firstRowBefore = sentList.firstElementChild
    tab.update()
    assert.equal(sentList.firstElementChild, firstRowBefore, "paintSent replaced unchanged live rows")

    // Second send in Same chat seeds sessionKey from run_1 so note1 stays grouped in .de-run-sent before first poll.
    const note2 = pin("Second item in same chat")
    agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-two", runId: "run_2", outcome: "started" }
    changes["chg-two"] = change("chg-two", "working", {
      run: run("starting", { id: "run_2", sessionKey: null }),
    })
    await ui.handOver({ apiBase: "/__dezzi", toast: (message, kind) => toasts.push([message, kind]) })
    tab.update()
    const groupedIds = [...card().querySelectorAll(".de-run-sent .de-ann-item")].map((row) => row.getAttribute("data-item"))
    assert.deepEqual(groupedIds, [note1.id, note2.id], "Same chat flickered earlier items out before first poll")

    // Focus inside sessionRow restores to toggle when sessionUrl disappears.
    const toggle = card().querySelector(".de-run-toggle")
    const sessionLink = card().querySelector(".de-run-session-link")
    const now = Date.now()
    changes["chg-two"] = change("chg-two", "working", {
      run: run("working", { id: "run_2", startedAt: now, sessionKey: "sess_keep", sessionUrl: "http://127.0.0.1:3000/chat/2" }),
    })
    await wait(40)
    tab.update()
    sessionLink.focus()
    assert.equal(window.document.activeElement, sessionLink)
    changes["chg-two"] = change("chg-two", "working", {
      run: run("working", { id: "run_2", startedAt: now, sessionKey: "sess_keep", sessionUrl: null }),
    })
    await wait(40)
    tab.update()
    assert.equal(window.document.activeElement, toggle, "hiding sessionRow dropped focus from toggle")

    // Unchanged recovery bar keeps exact button node identity and focus restores when recovery hides.
    changes["chg-run"] = change("chg-run", "done", {
      run: run("done", { id: "run_1", startedAt: now - 10_000, sessionKey: "sess_keep", undo: "ready", files: ["src/a.tsx"] }),
    })
    changes["chg-two"] = change("chg-two", "rejected", {
      run: run("failed", { id: "run_2", startedAt: now, sessionKey: "sess_keep", errorCode: "rpc-error", message: "Error", undo: "none" }),
    })
    await wait(40)
    tab.update()
    const retryBtnBefore = card().querySelector(".de-run-recovery button[data-de-fix='retry']")
    retryBtnBefore.focus()
    tab.update()
    assert.equal(card().querySelector(".de-run-recovery button[data-de-fix='retry']"), retryBtnBefore, "paintRecovery replaced unchanged buttons")
    assert.equal(window.document.activeElement, retryBtnBefore)
    changes["chg-two"] = change("chg-two", "done", {
      run: run("done", { id: "run_2", startedAt: now, sessionKey: "sess_keep", undo: "ready", files: ["src/a.tsx"] }),
    })
    ui.setChangeStateForTest(changes["chg-two"])
    tab.update()
    assert.equal(window.document.activeElement, toggle, "hiding recoveryRow dropped focus from toggle")

    // Connect row sets aria-busy="true" while checking and "false" when settled.
    agentsRoute = () => ({
      status: 200,
      body: {
        agents: [CLOUDCODE],
        connections: [
          { id: "cloudcode", name: "CloudCode", state: "connected", version: null, needs: null },
          { id: "jetski", name: "JetSki", state: "off", version: null, needs: null },
        ],
      },
    })
    let resolveConnect
    connectRoute = () => {
      throw new Error("should not reach sync")
    }
    const origFetch = globalThis.fetch
    globalThis.fetch = async (input, init = {}) => {
      if (String(input).endsWith("/agent/agents") && init.method === "POST") {
        return await new Promise((resolve) => {
          resolveConnect = () => resolve({ ok: true, status: 200, json: async () => ({ ok: true, agent: { id: "jetski", name: "JetSki", state: "connected", version: null, needs: null } }) })
        })
      }
      return origFetch(input, init)
    }
    try {
      await ui.refreshAgents("/__dezzi")
      ui.updateSettings({ sendTarget: "agent:jetski" })
      tab.update()
      const connectRow = tab.node.querySelector(".de-agent-connect")
      assert.equal(connectRow.getAttribute("aria-busy"), "false")
      press(connectRow.querySelector("button"))
      await wait(1)
      assert.equal(connectRow.getAttribute("aria-busy"), "true")
      resolveConnect()
      await settle()
      tab.update()
      assert.equal(connectRow.getAttribute("aria-busy"), "false")
    } finally {
      globalThis.fetch = origFetch
    }
  } finally {
    tab.node.remove()
  }
})

console.log("\nSection / goal picker (.de-ann-section)")

await check("Section picker appears under Project when groups exist, persists per (app, agent, project), hides when empty, and forwards group in POST /agent", async () => {
  const projectRow = () => tab.node.querySelector(".de-ann-project")
  const projectMenu = () => tab.node.querySelector(".de-ann-project select")
  const groupRow = () => tab.node.querySelector(".de-ann-section")
  const groupMenu = () => tab.node.querySelector(".de-ann-section select")

  await reset({
    agents: [
      { id: "cloudcode", name: "CloudCode" },
      { id: "codex", name: "Codex" },
    ],
    projects: {
      cloudcode: [
        {
          id: "proj_alpha",
          name: "Design Layer",
          detail: null,
          isDefault: true,
          groups: [
            { id: "grp_harness", name: "Harness" },
            { id: "grp_polish", name: "Polish" },
          ],
        },
        {
          id: "proj_beta",
          name: "Docs Site",
          detail: null,
          isDefault: false,
          groups: [],
        },
      ],
      codex: [
        {
          id: "proj_alpha",
          name: "Design Layer",
          detail: null,
          isDefault: true,
          groups: [
            { id: "grp_harness", name: "Harness" },
            { id: "grp_release", name: "Release" },
          ],
        },
      ],
    },
  })

  // Section row sits directly after Project row inside .de-mcp.
  assert.equal(projectRow().nextElementSibling, groupRow(), "Section picker must sit directly under Project")
  assert.equal(groupRow().hidden, false)
  assert.deepEqual([...groupMenu().options].map((o) => [o.value, o.textContent]), [
    ["", "None"],
    ["grp_harness", "Harness"],
    ["grp_polish", "Polish"],
  ])
  assert.equal(groupMenu().value, "")

  // Send with None picked -> POST /agent omits `group`, and .de-run-meta stays hidden when only projectName is set.
  pin("Without group")
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-nogrp", runId: "run_ng", outcome: "started" }
  await sendNow()
  assert.equal("group" in posted("/agent").at(-1).body, false, "None should omit group from POST /agent")
  assert.equal(card().querySelector(".de-run-meta").hidden, true)
  assert.equal(card().querySelector(".de-run-meta").textContent, "")

  // Pick a section -> persists under (app, agent, project), forwards `group` in POST /agent, and renders project · section subtitle.
  groupMenu().value = "grp_harness"
  groupMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  const key = ui.agentGroupKey("cloudcode", "proj_alpha")
  assert.equal(ui.annotationSettings().agentGroups[key], "grp_harness")
  assert.equal(ui.agentGroup("cloudcode", "proj_alpha"), "grp_harness")

  pin("With group")
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-grp", runId: "run_g", outcome: "started" }
  await sendNow()
  assert.equal(posted("/agent").at(-1).body.project, "proj_alpha")
  assert.equal(posted("/agent").at(-1).body.group, "grp_harness")
  assert.equal(card().querySelector(".de-run-meta").hidden, false)
  assert.equal(card().querySelector(".de-run-meta").textContent, "Design Layer · Harness")

  // Switch to another project with empty groups -> Section picker hides.
  projectMenu().value = "proj_beta"
  projectMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(groupRow().hidden, true, "Section picker must hide when groups is empty")

  // Switch back to proj_alpha -> restores CloudCode's stored section.
  projectMenu().value = "proj_alpha"
  projectMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(groupRow().hidden, false)
  assert.equal(groupMenu().value, "grp_harness")

  // Switch to Codex (same project id, different agent) -> independent per-agent pick (starts at None).
  menu().value = "agent:codex"
  menu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(groupRow().hidden, false)
  assert.equal(groupMenu().value, "")
  groupMenu().value = "grp_release"
  groupMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(ui.annotationSettings().agentGroups[ui.agentGroupKey("codex", "proj_alpha")], "grp_release")
  assert.equal(ui.annotationSettings().agentGroups[key], "grp_harness")

  // Persists across store reload from localStorage.
  ui.resetAnnotationsForTest()
  assert.equal(ui.agentGroup("cloudcode", "proj_alpha"), "grp_harness")
  assert.equal(ui.agentGroup("codex", "proj_alpha"), "grp_release")

  // Switch to MCP -> Section picker hides.
  menu().value = "mcp"
  menu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(groupRow().hidden, true)

  // Picking None removes the stored key.
  menu().value = "agent:cloudcode"
  menu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  groupMenu().value = ""
  groupMenu().dispatchEvent(new window.Event("change", { bubbles: true }))
  tab.update()
  assert.equal(key in ui.annotationSettings().agentGroups, false)
})

await check("streamlined run card aligns dot first + trailing chevron, merges sent + Open chat on one bar, and normalizes trailing double dots", async () => {
  await reset({ agents: [CLOUDCODE] })
  await withRun("failed", { message: "Could not connect..", errorCode: "exited", sessionUrl: "http://localhost:4096/s/bar", undo: "none" }, "rejected")
  const toggleChildren = [...card().querySelector(".de-run-toggle").children].map((n) => n.className)
  assert.deepEqual(toggleChildren, ["de-run-indicator", "de-run-name", "de-run-dot", "de-run-state", "de-run-chevron"])
  assert.equal(card().querySelector(".de-run-line").textContent, "Could not connect.")
  const bar = card().querySelector(".de-run-bar")
  assert.ok(bar, "missing .de-run-bar")
  assert.equal(bar.hidden, false)
  assert.equal(bar.querySelector(".de-run-sent-head").hidden, false)
  assert.equal(bar.querySelector(".de-run-sent-head").textContent, "1 sent")
  assert.equal(bar.querySelector(".de-run-session").hidden, false)
  assert.equal(card().querySelector(".de-run-sent-list").hidden, false)

  // With 0 sent items and sessionUrl present: sent-head and sent-list hide while .de-run-bar keeps Open chat visible,
  // and .de-run-sent switches to link-only mode so no empty box surrounds Open chat.
  await reset({ agents: [CLOUDCODE] })
  changes["chg-empty"] = change("chg-empty", "working", {
    run: run("working", { id: "run_empty", sessionUrl: "http://localhost:4096/s/empty", sentItems: [] }),
  })
  ui.setChangeStateForTest(changes["chg-empty"])
  tab.update()
  assert.equal(card().querySelector(".de-run-sent").hidden, false)
  assert.equal(card().querySelector(".de-run-sent").classList.contains("de-run-sent--link-only"), true, "0 sent items switches .de-run-sent to link-only mode")
  assert.equal(card().querySelector(".de-run-bar .de-run-sent-head").hidden, true, "0 sent items hides .de-run-sent-head")
  assert.equal(card().querySelector(".de-run-bar .de-run-session").hidden, false, "Open chat stays visible on .de-run-bar with 0 sent items")
  assert.equal(card().querySelector(".de-run-sent-list").hidden, true)
  // Run log sits above the sent-annotations container so expanding the header disclosure unfolds right below the status block.
  const cardOrder = [...card().children].map((child) => child.className.split(" ")[0])
  assert.ok(cardOrder.indexOf("de-run-log") < cardOrder.indexOf("de-run-sent"), `expected .de-run-log before .de-run-sent, got ${JSON.stringify(cardOrder)}`)

  await reset({ agents: [CLOUDCODE] })
  await withRun("failed", { message: "Still trying...", errorCode: "timeout", undo: "none" }, "rejected")
  assert.equal(card().querySelector(".de-run-line").textContent, "Still trying...", "ellipsis must stay intact")
})

await check("clearOnCopy automatically restores cleared notes if the run fails, and keeps them cleared when done", async () => {
  await reset({ agents: [CLOUDCODE] })
  ui.updateSettings({ clearOnCopy: true })
  pin("Switching to this state, the avatar jumps too much")
  await sendNow()
  assert.equal(ui.annotations().length, 0, "clearOnCopy clears the note while the run is in flight")

  // Run fails -> note is automatically restored to durable storage so it is never lost on reload or restart.
  changes["chg-run"] = change("chg-run", "rejected", {
    run: run("failed", { message: "Could not reach server.", errorCode: "exited", undo: "none" }),
  })
  await wait(40)
  tab.update()
  assert.equal(ui.annotations().length, 1, "failed run must restore clearOnCopy note to storage")
  assert.equal(ui.annotations()[0].comment, "Switching to this state, the avatar jumps too much")

  // A subsequent run that finishes cleanly keeps clearOnCopy notes cleared.
  agentReply = { ok: true, message: "Sent to CloudCode.", changeId: "chg-ok", runId: "run_ok", outcome: "started" }
  changes["chg-ok"] = change("chg-ok", "working", { run: run("working", { id: "run_ok" }) })
  await sendNow()
  assert.equal(ui.annotations().length, 0)
  changes["chg-ok"] = change("chg-ok", "done", { run: run("done", { id: "run_ok", files: ["src/a.tsx"] }) })
  await wait(40)
  tab.update()
  assert.equal(ui.annotations().length, 0, "clean done run keeps clearOnCopy note cleared")
})

ui.resetChangeStatesForTest()
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
