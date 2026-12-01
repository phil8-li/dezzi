/**
 * The agent DesignLayer starts itself, as the page shows it (roadmap phase 2,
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

const AGY = { id: "agy", name: "Antigravity" }
const GEMINI = { id: "gemini", name: "Gemini CLI" }
let agentsRoute = () => ({ status: 200, body: { agents: [AGY, GEMINI] } })
let mcpStatus = { url: "http://127.0.0.1:5747/mcp", listening: true, agents: 0, waiting: 0 }
/** What `/changes` answers, by id; missing ids are unknown. */
let changes = {}
let agentReply = { ok: true, message: "Sent to Antigravity.", changeId: "chg-run", runId: "run_1", outcome: "started" }
let stopReply = { ok: true }
let permissionReply = { ok: true }
let replyReply = { ok: true, changeId: "chg-run", runId: "run_2", agentName: "Antigravity" }
let undoReply = { ok: true, restored: ["src/a.tsx", "src/b.tsx"], skipped: [], message: "Put 2 files back." }
let logReply = { status: 200, body: { run: { id: "run_1", state: "working", text: "Raised the padding.", steps: [{ id: "c1", title: "Edit src/a.tsx", kind: "edit", status: "completed", paths: [] }] } } }
const calls = []

globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  const body = typeof init.body === "string" ? JSON.parse(init.body) : null
  calls.push({ url, body })
  const reply = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => payload })
  if (url.endsWith("/mcp/status")) return reply(200, mcpStatus)
  if (url.endsWith("/agent/agents")) {
    const answer = agentsRoute()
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
      export { briefItems, handOver, hasUnsent, resetSendForTest, sendTarget } from "./src/annotations/handover"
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
    id: "run_1", agentId: "agy", agentName: "Antigravity", state, message: null, activity: null,
    startedAt: Date.now() - 65_000, endedAt: live ? null : Date.now(), permissions: [], files: [],
    undo: live ? "none" : "ready", undoReason: null, ...extra,
  }
}

let bridge
let context
let tab
async function reset({ agents = [AGY, GEMINI] } = {}) {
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
  agentsRoute = () => ({ status: 200, body: { agents } })
  mcpStatus = { url: "http://127.0.0.1:5747/mcp", listening: true, agents: 0, waiting: 0 }
  agentReply = { ok: true, message: "Sent to Antigravity.", changeId: "chg-run", runId: "run_1", outcome: "started" }
  stopReply = { ok: true }
  permissionReply = { ok: true }
  replyReply = { ok: true, changeId: "chg-run", runId: "run_2", agentName: "Antigravity" }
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
const posted = (suffix) => calls.filter((call) => call.url.endsWith(suffix))

/** Send the list through the tab's own button, and let the reply land. */
async function sendNow() {
  tab.update()
  await settle()
  press(primary())
  await settle()
  tab.update()
}

/** A run DesignLayer started, already in place: rows sent in `chg-run`, and its answer. */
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

console.log("\nSend to: the installed agents, then the chats")

await check("the menu lists the installed agents first, by name, then Current chat and New chat", async () => {
  await reset()
  const options = Array.from(menu().options).map((option) => [option.value, option.textContent])
  assert.deepEqual(options, [
    ["agent:agy", "Antigravity"],
    ["agent:gemini", "Gemini CLI"],
    ["current", "Current chat"],
    ["new", "New chat"],
  ])
  assert.equal(tab.node.querySelectorAll(".de-ann-settings .de-ann-send-to").length, 1, "Send to is not one setting row")
})

await check("unpicked: the first installed agent in a tab with nothing attached; New chat once an agent attached over MCP", async () => {
  await reset()
  assert.equal(ui.sendTarget(), "agent:agy")
  assert.equal(menu().value, "agent:agy")
  ui.noteMcpAgent()
  assert.equal(ui.sendTarget(), "new", "an agent attached over MCP is today's rule, and it comes first")
})

await check("unpicked with no agent installed, or an older server's 404: New chat, and the menu offers no agents", async () => {
  await reset({ agents: [] })
  assert.equal(ui.sendTarget(), "new")
  agentsRoute = () => ({ status: 404, body: { error: "Not found" } })
  await ui.refreshAgents("/__designlayer")
  assert.equal(ui.sendTarget(), "new")
  assert.deepEqual(Array.from(menu().options).map((option) => option.value), ["current", "new"])
})

await check("a picked agent that is no longer installed falls back to the unpicked rule", async () => {
  await reset()
  ui.updateSettings({ sendTarget: "agent:gemini" })
  assert.equal(ui.sendTarget(), "agent:gemini")
  agentsRoute = () => ({ status: 200, body: { agents: [AGY] } })
  await ui.refreshAgents("/__designlayer")
  assert.equal(ui.sendTarget(), "agent:agy")
})

await check("the agent list is read again when the window gets focus", async () => {
  await reset({ agents: [] })
  assert.equal(menu().options.length, 2)
  agentsRoute = () => ({ status: 200, body: { agents: [GEMINI] } })
  window.dispatchEvent(new window.Event("focus"))
  await settle()
  tab.update()
  assert.deepEqual(Array.from(menu().options).map((option) => option.textContent), ["Gemini CLI", "Current chat", "New chat"])
})

await check("Agent may shows only while Send to names an agent; Edit files is the default, and its hint says what it means", async () => {
  await reset()
  const row = tab.node.querySelector(".de-ann-policy")
  assert.equal(row.hidden, false, "the agent is the target, and the policy row is missing")
  const select = row.querySelector("select")
  assert.deepEqual(Array.from(select.options).map((option) => [option.value, option.textContent]), [
    ["edits", "Edit files"], ["ask", "Ask each time"], ["all", "Do anything"],
  ])
  assert.equal(select.value, "edits")
  assert.match(select.getAttribute("aria-description"), /reads and edits source files in this project without asking\. (It )?[Aa]sks before it runs a command or edits a config, package or dot file/)
  // Roadmap O11, option B: the agent's own settings win, and the hint says so,
  // on the row and on the Edit files option.
  // "Come first" read as order or as priority (wave 4 UI review, minor 9).
  assert.match(select.getAttribute("aria-description"), /The agent’s own settings win: a step they already allow never asks here\./)
  assert.match(select.options[0].title, /The agent’s own settings win: a step they already allow never asks here\./)
  assert.doesNotMatch(select.getAttribute("aria-description"), /come first/)
  // Ask each time cannot promise every step either: one the agent's own
  // settings allow never reaches DesignLayer.
  assert.equal(select.options[1].title, "Asks before every step that reaches DesignLayer, edits included.")
  ui.updateSettings({ sendTarget: "new" })
  tab.update()
  assert.equal(row.hidden, true, "a chat target has no agent policy")
})

console.log("\nThe send")

await check("in a browser tab with Antigravity installed and nothing attached, Send to agent is there and names its target", async () => {
  await reset()
  pin("Tighter gap")
  tab.update()
  assert.equal(primary().hidden, false)
  assert.equal(primary().textContent, "Send to agent", "the label changed")
  assert.equal(primary().title, "Send every note and edit to Antigravity, 1 to send (Ctrl+Enter)", "the tooltip names the target, the chord that sends from anywhere and the count")
})

await check("with no agent installed and nothing attached, Send to agent stays away (today's rule)", async () => {
  await reset({ agents: [] })
  pin("Tighter gap")
  tab.update()
  assert.equal(primary().hidden, true)
})

await check("a send to an agent posts via run with the agent and policy, copies nothing, toasts the server and stamps the change", async () => {
  await reset()
  ui.updateSettings({ agentPolicy: "ask" })
  pin("Tighter gap")
  await sendNow()
  const [request] = posted("/agent")
  assert.equal(request.body.via, "run")
  assert.equal(request.body.agentId, "agy")
  assert.equal(request.body.policy, "ask")
  assert.ok(request.body.brief.includes("Tighter gap"))
  assert.deepEqual(clipboard, [], "a started agent needs nothing on the clipboard")
  assert.deepEqual(toasts.map(([message]) => message), ["Sent to Antigravity."])
  assert.equal(ui.annotations()[0].sentIn, "chg-run")
  // The card says Starting before the first poll answers.
  assert.equal(card().hidden, false)
  assert.match(card().querySelector(".de-run-toggle").textContent, /Antigravity·Starting/)
})

await check("a refusal stamps nothing and clears nothing", async () => {
  await reset()
  ui.updateSettings({ clearOnCopy: true })
  agentReply = { ok: false, message: "Antigravity is not installed on this Mac." }
  pin("Tighter gap")
  await sendNow()
  assert.deepEqual(toasts.map(([message, kind]) => [message, kind]), [["Antigravity is not installed on this Mac.", "error"]])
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
  const message = "Antigravity closed before it finished."
  changes["chg-run"] = change("chg-run", "rejected", { summary: message, run: run("failed", { message, undo: "none" }) })
  await wait(40)
  tab.update()
  assert.deepEqual(words(), ["Stopped"])
  assert.equal(rows()[0].querySelector(".de-ann-state-detail").textContent, `: ${message}`)
  const settleToast = toasts.find(([body]) => typeof body === "object" && body.title === "Antigravity stopped")
  assert.ok(settleToast, `no failure toast in ${JSON.stringify(toasts)}`)
  assert.equal(settleToast[0].description, message)
  assert.equal(settleToast[1], "error")
  assert.equal(ui.briefItems().length, 1, "a stopped row is not settled")
  assert.ok(ui.hasUnsent(), "a stopped row is work for the next send")
  assert.equal(primary().textContent, "Send to agent")
  assert.match(ui.buildAnnotationBrief(ui.briefItems()), /\*\*Sent before:\*\* in change chg-run/)
})

await check("a needed sign-in is Stopped and toasts the run's sentence as an error", async () => {
  await reset()
  await withRun("working")
  const message = "Antigravity needs you to sign in. Run agy once in a terminal."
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
  assert.equal(said[0][0].title, "Stopped Antigravity")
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
    ["queued", {}, "working", "Antigravity·Queued", "Waits for the run before it.", ["Stop"]],
    ["working", { activity: "Editing src/components/PriceCard.tsx" }, "working", "Antigravity·Working", "Editing src/components/PriceCard.tsx", ["Stop"]],
    ["done", { files: ["src/components/PriceCard.tsx", "src/styles/tokens.css"] }, "done", "Antigravity·Done", "Changed PriceCard.tsx and tokens.css", ["Undo"]],
    ["done", { files: ["a.ts", "b.ts", "c.ts", "d.ts"] }, "done", "Antigravity·Done", "Changed 4 files", ["Undo"]],
    ["done", { files: [], undo: "none" }, "done", "Antigravity·Done", "Changed no files", []],
    ["failed", { message: "It crashed.", undo: "none" }, "rejected", "Antigravity·Stopped", "It crashed.", []],
    ["done", { files: ["a.ts", "b.ts"], undo: "done" }, "done", "Antigravity·Undone", "Put 2 files back.", []],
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
  assert.match(card().querySelector(".de-run-toggle").textContent, /Antigravity·Asking/)
  assert.equal(card().querySelector(".de-run-line").textContent, "Run npm run lint")
  const ask = toasts.find(([body]) => typeof body === "object" && body.id === "designlayer-run-ask")
  assert.ok(ask, "no toast while the Changes tab was out of view")
  assert.equal(ask[0].title, "Antigravity is asking")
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
  assert.equal(toasts.slice(before).filter(([body]) => typeof body === "object" && body.id === "designlayer-run-ask").length, 0)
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
  assert.equal(region.textContent, "Antigravity is asking: Run npm test")
  changes["chg-run"] = change("chg-run", "working", { run: run("failed", { message: "The agent’s program closed before it answered." }) })
  await wait(40)
  tab.update()
  assert.equal(region.textContent, "Antigravity stopped: The agent’s program closed before it answered.")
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
  assert.equal(name.title, "Antigravity", "a cut name has no way to the whole one")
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
  assert.match(card().querySelector(".de-run-toggle").textContent, /Antigravity·Undone/)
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
  assert.equal(card().querySelector(".de-run-stop").title, "Stop Antigravity. Files it already changed stay changed; Undo can put them back.")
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
  assert.equal(card().querySelector(".de-run-stop").title, `Stop Antigravity. Files it already changed stay changed. ${reason}`)
  press(card().querySelector(".de-run-stop"))
  await settle()
  const before = toasts.length
  changes["chg-run"] = change("chg-run", "rejected", { summary: "Stopped.", run: run("stopped", { message: "Stopped.", files: ["src/a.tsx"], undo: "unavailable", undoReason: reason }) })
  await wait(40)
  tab.update()
  const said = toasts.slice(before)
  assert.equal(said[0][0].title, "Stopped Antigravity")
  assert.equal(said[0][0].description, `It changed a.tsx before it stopped. ${reason}`)
  assert.ok(!/Undo/.test(said[0][0].description), "the toast promised an Undo that does not exist")
  await reset()
  await withRun("done", { files: ["src/a.tsx"] }, "done")
  const undo = card().querySelector(".de-run-undo")
  assert.equal(undo.getAttribute("aria-label"), null, "Undo's spoken name said more than the checkpoint restores")
  assert.equal(undo.textContent, "Undo")
})

await check("a stop DesignLayer made says why on the card, with what it changed", async () => {
  await reset()
  await withRun("stopped", { message: "Stopped: Antigravity said nothing for 5 minutes.", files: ["src/a.tsx", "src/b.tsx"] }, "rejected", { summary: "Stopped: Antigravity said nothing for 5 minutes." })
  const line = card().querySelector(".de-run-line")
  // The head already says Stopped: the reason goes without its lead, and the
  // tail is short enough to survive 260px (wave 4 UI review, minor 5).
  assert.equal(line.textContent, "Antigravity said nothing for 5 minutes. Changed 2 files.")
  assert.ok(line.classList.contains("de-run-line--two"), "the reason may take a second line")
  assert.ok(!line.classList.contains("de-run-line--danger"), "a guard's stop is not a failure")
  assert.deepEqual(words(), ["Stopped"])
  assert.equal(rows()[0].querySelector(".de-ann-state-detail").textContent, ": Antigravity said nothing for 5 minutes.", "the row's word already says Stopped")
  const said = toasts.find(([body]) => typeof body === "object" && body.title === "Antigravity stopped")
  assert.equal(said?.[0].description, "Antigravity said nothing for 5 minutes.")
  await reset()
  await withRun("stopped", { message: "Stopped: Antigravity switched to a mode that makes changes without asking.", files: [] }, "rejected")
  assert.equal(card().querySelector(".de-run-line").textContent, "Antigravity switched to a mode that makes changes without asking. Changed no files.")
})

await check("the open log shows where the agent worked and, when done, DesignLayer's own proof lines", async () => {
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
  agentReply = { ok: true, message: "Sent to Antigravity.", changeId: "chg-two", runId: "run_2", outcome: "started" }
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
  agentReply = { ok: true, message: "Sent to Antigravity.", changeId: "chg-two", runId: "run_2", outcome: "started" }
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
const askToasts = () => toasts.filter(([body]) => typeof body === "object" && body.id === "designlayer-run-ask")

await check("the field shows after a question and sends: the card and the rows say Asking, Enter posts the answer, the card follows the new run", async () => {
  await reset()
  await asking()
  assert.equal(replyBox().hidden, false, "no answer field after a question")
  assert.match(card().querySelector(".de-run-toggle").textContent, /Antigravity·Asking/, "the card's word is Asking, as for a permission")
  assert.deepEqual(words(), ["Asking"], "the row's word is Asking")
  assert.equal(rows()[0].querySelector(".de-ann-state").dataset.deState, "asking", "the row wears Working's busy sweep while it waits on the designer")
  assert.equal(cssInk('.de-ann-state[data-de-state="asking"]'), cssInk(".de-run-question"), "the row's Asking is not in full ink, as the card head says it (wave 4 UI review, minor 4)")
  assert.equal(card().querySelector(".de-run-question").textContent, QUESTION)
  // Round 6 (journey a item 5): the question follows "Asking" at once; what
  // the run changed is in the log, never a line between the two.
  assert.equal(card().querySelector(".de-run-line").hidden, true, "a second line stands between Asking and the question")
  assert.equal(card().querySelector(".de-run-undo").hidden, false, "Undo stays in its slot")
  assert.equal(card().querySelector('[role="status"]').textContent, `Antigravity is asking: ${QUESTION}`)
  assert.equal(replyInput().getAttribute("aria-label"), `Answer Antigravity: ${QUESTION}`)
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
  assert.match(card().querySelector(".de-run-toggle").textContent, /Antigravity·Asking/)
  assert.deepEqual(words(), ["Asking"], "the card says Asking while the rows say Working")
  assert.equal(rows()[0].querySelector(".de-ann-state").dataset.deState, "asking")
  assert.match(ui.rowView(ui.outboxItems()[0]).sentence, /^Asking\. Antigravity asks before it goes on\./)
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
  replyReply = { ok: false, message: "Antigravity has no question waiting for an answer." }
  type("The brand one.")
  window.document.body.append(tab.node)
  replyInput().focus()
  key("Enter")
  await settle()
  assert.deepEqual(toasts.at(-1).slice(0, 2), ["Antigravity has no question waiting for an answer.", "error"])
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
  assert.equal(ask[0][0].title, "Antigravity is asking")
  assert.equal(ask[0][0].description, QUESTION)
  assert.equal(ask[0][0].sticky, true)
  assert.equal(ask[0][2].label, "Show")
  ask[0][2].onClick()
  assert.equal(context.getState().inspectorTab, "annotations")
  // A second send while the question waits: the asking row stays with its run.
  pin("Bigger heading")
  tab.update()
  assert.deepEqual(ui.briefItems().map((item) => item.note.comment), ["Bigger heading"], "the asking row went into the next brief")
  agentReply = { ok: true, message: "Sent to Antigravity.", changeId: "chg-two", runId: "run_9", outcome: "started" }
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

ui.resetChangeStatesForTest()
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
