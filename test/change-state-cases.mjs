/**
 * What became of each send, on the row and in one toast.
 *
 * `src/annotations/change-state.ts` asks `GET {apiBase}/changes?ids=…` once a
 * second, only while a send on the page is in flight, and turns the answers
 * into each row's state. These cases fake that route (the server half is
 * another lane's) and check:
 *
 *   1. when the page asks, and when it must not (nothing in flight, a hidden
 *      page, an older server's 404, an `unknown` id);
 *   2. that a late answer never overwrites a newer one, and a network error
 *      keeps the last states and backs off;
 *   3. the one reader, `itemState`, and the words a row shows;
 *   4. the toast when a change settles, and none for sent → working;
 *   5. what a send carries and takes off the list once some rows are done,
 *      and that a sent edit's ✕ never writes the old value back.
 *
 * Timers run at a hundredth of their delay here, so a one-second poll is ten
 * milliseconds of wall time; the delays asked for are recorded as written.
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR as PACKAGE } from "./host.mjs"

const dom = new JSDOM('<!doctype html><html><body><main id="app"></main></body></html>', {
  pretendToBeVisual: true,
  url: "http://localhost/overview",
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
Object.defineProperty(window.navigator, "clipboard", { value: { writeText: () => Promise.resolve() }, configurable: true })

/* ---------- time, at a hundredth ---------- */

const realSetTimeout = globalThis.setTimeout
const delays = []
globalThis.setTimeout = (fn, ms = 0, ...rest) => {
  delays.push(ms)
  return realSetTimeout(fn, Math.ceil(ms / 100), ...rest)
}
const wait = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms))
const settle = () => wait(5)

/* ---------- the server, as far as these cases reach it ---------- */

const AGENT_ATTACHED = { url: "http://127.0.0.1:5747/mcp", listening: true, agents: 1, waiting: 1 }
/** Every `/changes` request, as the ids it asked for. */
const asked = []
/** What `/changes` answers: a function of the ids, or a status number. */
let changesRoute = () => ({ status: 404 })
let agentReply = { ok: true, message: "Queued. Your agent picks this up the next time it checks for new notes.", outcome: "queued", changeId: "chg-1" }
const posted = []

globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  const reply = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => payload })
  if (url.endsWith("/mcp/status")) return reply(200, AGENT_ATTACHED)
  if (url.includes("/changes?ids=")) {
    const ids = decodeURIComponent(url.split("ids=")[1]).split(",")
    asked.push(ids)
    const answer = await changesRoute(ids)
    if (answer instanceof Error) throw answer
    return reply(answer.status ?? 200, answer.body ?? null)
  }
  if (url.endsWith("/agent")) {
    posted.push(JSON.parse(init.body))
    return reply(200, agentReply)
  }
  throw new Error(`no route for ${url} in this harness`)
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createWriter } from "./src/core/writer"
      export { createContext } from "./src/core/context"
      export { annotationsTab } from "./src/panels/inspector/tab-annotations"
      export { addAnnotation, annotations, resetAnnotationsForTest } from "./src/annotations/store"
      export { buildAnnotationBrief, outboxItems } from "./src/annotations/output"
      export { briefItems, handOver, resetSendForTest } from "./src/annotations/handover"
      export { edits, recordEdit, resetJournalForTest } from "./src/annotations/journal"
      export { resetComponentUsageForTest } from "./src/core/component-usage"
      export { elementKey } from "./src/core/store"
      export { resetHistory } from "./src/core/history"
      export {
        changeInfo, itemState, rowView, settleMessage, setChangeStateForTest, resetChangeStatesForTest, STATE_WORDS,
      } from "./src/annotations/change-state"
      export { resetLandingForTest } from "./src/annotations/landing"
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
const noise = []
for (const level of ["warn", "error"]) {
  const real = console[level]
  console[level] = (...args) => {
    noise.push(args.join(" "))
    real(...args)
  }
}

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

let bridge
let tab
function reset() {
  ui.resetChangeStatesForTest()
  ui.resetLandingForTest()
  ui.resetJournalForTest()
  ui.resetAnnotationsForTest()
  ui.resetComponentUsageForTest()
  ui.resetHistory()
  ui.resetSendForTest()
  toasts.length = 0
  asked.length = 0
  posted.length = 0
  noise.length = 0
  delays.length = 0
  changesRoute = () => ({ status: 404 })
  agentReply = { ok: true, message: "Queued. Your agent picks this up the next time it checks for new notes.", outcome: "queued", changeId: "chg-1" }
  Object.defineProperty(window.document, "hidden", { value: false, configurable: true })
  window.localStorage.clear()
  window.document.getElementById("app").innerHTML = ""
  bridge = makeBridge()
  const context = ui.createContext(bridge, { right: null, left: null, bottom: null })
  tab = ui.annotationsTab(context)
  tab.update()
  return context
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

/** The answer the contract gives for one id. */
function change(id, state, extra = {}) {
  return { id, state, summary: null, resolvedAt: null, deliveredAt: null, results: null, ...extra }
}

/** Every id answered with the state `states[id]` (unknown when missing). */
function answering(states) {
  return (ids) => ({ body: { changes: ids.map((id) => (typeof states[id] === "object" ? states[id] : change(id, states[id] ?? "unknown"))) } })
}

const rows = () => [...tab.node.querySelectorAll(".de-ann-item")]
const words = () => rows().map((row) => row.querySelector(".de-ann-state")?.textContent ?? null)
const press = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
const primary = () => tab.node.querySelector(".de-ann-ctas .de-button--primary")

async function send() {
  tab.update()
  await settle()
  await ui.handOver({ apiBase: "/__designlayer", toast: (message, kind) => toasts.push([message, kind]) })
  await settle()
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
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

console.log("\nWhen the page asks")

await check("nothing in flight, no request: unsent notes never reach /changes", async () => {
  reset()
  pin("Tighter gap")
  pin("Bigger title")
  tab.update()
  await wait(60)
  assert.equal(asked.length, 0, "the page asked about changes nobody sent")
})

await check("a send in flight is asked about about once a second, and asking stops when it settles", async () => {
  reset()
  let state = "sent"
  changesRoute = (ids) => answering({ "chg-1": state })(ids)
  pin("Tighter gap")
  await send()
  await wait(25)
  assert.ok(asked.length >= 1, "the page never asked about its send")
  assert.deepEqual(asked[0], ["chg-1"])
  assert.ok(delays.includes(1000), "the poll does not run at one second")
  state = "done"
  await wait(40)
  const after = asked.length
  await wait(60)
  assert.equal(asked.length, after, "the page kept asking about a change that is done")
})

await check("a hidden page does not ask, and asks again when it is shown", async () => {
  reset()
  changesRoute = answering({ "chg-1": "working" })
  pin("Hidden")
  Object.defineProperty(window.document, "hidden", { value: true, configurable: true })
  await send()
  await wait(40)
  assert.equal(asked.length, 0, "a hidden page asked")
  Object.defineProperty(window.document, "hidden", { value: false, configurable: true })
  window.document.dispatchEvent(new window.Event("visibilitychange"))
  await wait(20)
  assert.ok(asked.length >= 1, "showing the page did not start asking again")
})

await check("an older server's 404 stops the asking for good, and rows say Sent with no toast or console noise", async () => {
  reset()
  changesRoute = () => ({ status: 404, body: { ok: false, message: "Not found" } })
  pin("On an old server")
  await send()
  await wait(40)
  assert.equal(asked.length, 1, "the page asked an older server again after its 404")
  tab.update()
  assert.deepEqual(words(), ["Sent"])
  assert.equal(rows()[0].querySelector(".de-ann-state-line").title, "Sent.")
  assert.deepEqual(toasts.map(([message]) => message), ["Queued. Your agent picks this up the next time it checks for new notes. Also copied to the clipboard."])
  assert.deepEqual(noise, [], "the 404 reached the console")
  // A second send to the same server stays quiet too.
  pin("Another")
  agentReply = { ...agentReply, changeId: "chg-2" }
  await send()
  await wait(30)
  assert.equal(asked.length, 1)
})

await check("unknown is terminal: the row keeps saying Sent, and its tooltip says why", async () => {
  reset()
  changesRoute = answering({})
  pin("Lost in a restart")
  await send()
  await wait(40)
  assert.equal(asked.length, 1, "the page kept asking about an id the endpoint does not know")
  tab.update()
  assert.deepEqual(words(), ["Sent"])
  assert.match(rows()[0].querySelector(".de-ann-item-line").title, /The result is not known because DesignLayer restarted\./)
})

// Review finding M7: an away queue is not a forgotten id.
await check("unknown with away is not terminal: the last state stays, the page backs off and keeps asking, then sees the result", async () => {
  reset()
  let away = false
  changesRoute = (ids) =>
    away
      ? { body: { changes: ids.map((id) => change(id, "unknown", { away: true })) } }
      : answering({ "chg-1": "working" })(ids)
  pin("Through a move")
  await send()
  await wait(20)
  tab.update()
  assert.deepEqual(words(), ["Working"])
  away = true
  delays.length = 0
  const before = asked.length
  await wait(200)
  tab.update()
  assert.deepEqual(words(), ["Working"], "an away answer replaced the state the page knew")
  assert.ok(asked.length >= before + 2, `the page stopped asking while the queue was away (${asked.length - before} requests)`)
  const backoff = delays.filter((ms) => ms >= 2000)
  assert.ok(backoff.includes(2000) && backoff.includes(4000), `no back-off while away: ${delays.join(", ")}`)
  assert.ok(!/restarted/.test(rows()[0].querySelector(".de-ann-item-line").title), "the tooltip blamed a restart")
  away = false
  changesRoute = answering({ "chg-1": "done" })
  await wait(250)
  tab.update()
  assert.deepEqual(words(), ["Done"], "the result after the queue came back never reached the row")
})

await check("a network error keeps the last state and backs off, capped at 10 s", async () => {
  reset()
  let fail = false
  changesRoute = (ids) => (fail ? new Error("socket hang up") : answering({ "chg-1": "working" })(ids))
  pin("Flaky")
  await send()
  await wait(20)
  tab.update()
  assert.deepEqual(words(), ["Working"])
  fail = true
  delays.length = 0
  await wait(450)
  tab.update()
  assert.deepEqual(words(), ["Working"], "a failed request lost the state the page knew")
  const backoff = delays.filter((ms) => ms >= 1000)
  for (const ms of [2000, 4000, 8000]) assert.ok(backoff.includes(ms), `no retry after ${ms}ms: ${backoff.join(", ")}`)
  assert.ok(Math.max(...backoff) <= 10000, `a retry waited ${Math.max(...backoff)}ms`)
  assert.deepEqual(noise, [])
})

await check("an answer for an older request never overwrites a newer one", async () => {
  reset()
  const held = []
  changesRoute = (ids) => new Promise((resolve) => held.push({ ids, resolve }))
  ;["Raced", "Also raced"].forEach((comment) => pin(comment))
  const key = Object.keys(window.localStorage).find((name) => name.startsWith("designlayer.annotations."))
  const stored = JSON.parse(window.localStorage.getItem(key))
  stored.forEach((note, index) => Object.assign(note, { sentAt: "2026-11-25T00:00:00Z", sentIn: `chg-${index + 1}`, sentAs: 1 }))
  window.localStorage.setItem(key, JSON.stringify(stored))
  ui.resetAnnotationsForTest()
  // The stored sends are read back with the next change to the list, as a
  // page load or a route change reads them.
  pin("Unsent first")
  await wait(15)
  assert.equal(held.length, 1, "the page did not ask about the stored sends")
  // A change to the list while the answer is out starts a second request.
  pin("Unsent second")
  await wait(25)
  assert.equal(held.length, 2, "no second request started while the first answer was out")
  held[1].resolve(answering({ "chg-1": "done", "chg-2": "working" })(held[1].ids))
  await settle()
  held[0].resolve(answering({ "chg-1": "sent", "chg-2": "sent" })(held[0].ids))
  await settle()
  assert.equal(ui.changeInfo("chg-1").state, "done", "the older answer wrote over the newer one")
  assert.equal(ui.changeInfo("chg-2").state, "working")
})

console.log("\nOne reader, one set of words")

await check("each state reads as its word after the disc, and nothing for an unsent row", async () => {
  reset()
  // Built directly: five notes, four of them stamped into a change each.
  ;["unsent", "sent", "working", "done", "rejected"].forEach((comment) => pin(comment))
  const stored = JSON.parse(window.localStorage.getItem(Object.keys(window.localStorage).find((key) => key.startsWith("designlayer.annotations."))))
  stored.forEach((note, index) => {
    if (!index) return
    note.sentAt = "2026-11-25T00:00:00Z"
    note.sentIn = `chg-${note.comment}`
    note.sentAs = 1
  })
  window.localStorage.setItem(Object.keys(window.localStorage).find((key) => key.startsWith("designlayer.annotations.")), JSON.stringify(stored))
  ui.resetAnnotationsForTest()
  for (const state of ["working", "done"]) ui.setChangeStateForTest({ id: `chg-${state}`, state, summary: state === "done" ? "Raised the card padding." : null })
  ui.setChangeStateForTest({ id: "chg-rejected", state: "rejected", summary: "No token matches 20px; left as is." })
  tab.update()
  assert.deepEqual(words(), [null, "Sent", "Working", "Done", "Rejected"])
  const [unsent, , working, done, rejected] = rows()
  assert.equal(unsent.querySelector(".de-ann-state-line"), null, "an unsent row grew a state")
  assert.equal(done.getAttribute("data-de-state"), "done")
  assert.match(done.querySelector(".de-ann-item-line").title, /\nDone\. Raised the card padding\.$/)
  assert.equal(working.querySelector(".de-ann-state-line").title, "Working. Your agent has it.")
  assert.equal(rejected.querySelector(".de-ann-state-detail").textContent, ": No token matches 20px; left as is.")
  // No chip and no second disc: the disc is still the only filled mark.
  assert.equal(rows()[3].querySelectorAll(".de-ann-index").length, 1)
})

await check("an item with its own result takes it; one without takes the change's", () => {
  reset()
  window.localStorage.clear()
  ;["four", "five"].forEach((comment) => pin(comment))
  const key = Object.keys(window.localStorage).find((name) => name.startsWith("designlayer.annotations."))
  const stored = JSON.parse(window.localStorage.getItem(key))
  stored.forEach((note, index) => Object.assign(note, { sentAt: "2026-11-25T00:00:00Z", sentIn: "chg-mixed", sentAs: index + 4 }))
  window.localStorage.setItem(key, JSON.stringify(stored))
  ui.resetAnnotationsForTest()
  ui.setChangeStateForTest({
    id: "chg-mixed",
    state: "done",
    summary: "Fixed the heading.",
    results: [{ item: 5, resolution: "rejected", note: "No token matches 20px; left as is." }],
  })
  const states = ui.outboxItems().map((item) => ui.itemState(item))
  assert.deepEqual(states, ["done", "rejected"])
  assert.equal(ui.rowView(ui.outboxItems()[1]).detail, "No token matches 20px; left as is.", "the item's own note is not its reason")
})

/** Two stored notes, sent as items 1 and 2 of one change, read back. */
function sentPair(changeId) {
  window.localStorage.clear()
  ;["Tighter gap", "Bigger title"].forEach((comment) => pin(comment))
  const key = Object.keys(window.localStorage).find((name) => name.startsWith("designlayer.annotations."))
  const stored = JSON.parse(window.localStorage.getItem(key))
  stored.forEach((note, index) => Object.assign(note, { sentAt: "2026-11-25T00:00:00Z", sentIn: changeId, sentAs: index + 1 }))
  window.localStorage.setItem(key, JSON.stringify(stored))
  ui.resetAnnotationsForTest()
}

await check("a Done row shows the agent's own note for it after the word, in the fact slot", () => {
  reset()
  sentPair("chg-own")
  ui.setChangeStateForTest({
    id: "chg-own",
    state: "done",
    summary: "Tidied the pricing card.",
    results: [{ item: 1, resolution: "applied", note: "Raised the card padding." }],
  })
  tab.update()
  const [first, second] = ui.outboxItems().map((item) => ui.rowView(item))
  assert.equal(first.detail, "Raised the card padding.")
  assert.equal(first.sentence, "Done. Raised the card padding.")
  assert.equal(rows()[0].querySelector(".de-ann-state-detail")?.textContent, ": Raised the card padding.")
  // No note of its own: the send's summary is not this row's fact.
  assert.equal(second.detail, null)
  assert.equal(second.sentence, "Done. Tidied the pricing card.")
  assert.equal(rows()[1].querySelector(".de-ann-state-detail"), null)
})

await check("a summary with no per-item note stays in the tooltip, even when this page shows one row of the send", () => {
  reset()
  window.localStorage.clear()
  pin("Tighter gap")
  const key = Object.keys(window.localStorage).find((name) => name.startsWith("designlayer.annotations."))
  const stored = JSON.parse(window.localStorage.getItem(key))
  // Item 3 of a send whose other items were on other pages.
  Object.assign(stored[0], { sentAt: "2026-11-25T00:00:00Z", sentIn: "chg-pages", sentAs: 3 })
  window.localStorage.setItem(key, JSON.stringify(stored))
  ui.resetAnnotationsForTest()
  // The server counts three items in the brief; this page holds one of them.
  ui.setChangeStateForTest({ id: "chg-pages", state: "done", summary: "Fixed the header on three pages.", items: 3 })
  tab.update()
  const view = ui.rowView(ui.outboxItems()[0])
  assert.equal(view.detail, null, "a summary shared by the send became one row's fact")
  assert.equal(view.sentence, "Done. Fixed the header on three pages.")
})

await check("a Done row of a send that carried this item alone shows the summary as its fact", () => {
  reset()
  window.localStorage.clear()
  pin("Tighter gap")
  const key = Object.keys(window.localStorage).find((name) => name.startsWith("designlayer.annotations."))
  const stored = JSON.parse(window.localStorage.getItem(key))
  Object.assign(stored[0], { sentAt: "2026-11-25T00:00:00Z", sentIn: "chg-alone", sentAs: 1 })
  window.localStorage.setItem(key, JSON.stringify(stored))
  ui.resetAnnotationsForTest()
  ui.setChangeStateForTest({ id: "chg-alone", state: "done", summary: "Tightened the card gap.", items: 1 })
  tab.update()
  const view = ui.rowView(ui.outboxItems()[0])
  assert.equal(view.detail, "Tightened the card gap.")
  assert.equal(view.sentence, "Done. Tightened the card gap.")
  assert.equal(rows()[0].querySelector(".de-ann-state-detail")?.textContent, ": Tightened the card gap.")
})

await check("a Done row whose run then stopped keeps no fact, even with its own note", () => {
  reset()
  sentPair("chg-cut")
  ui.setChangeStateForTest({
    id: "chg-cut",
    state: "done",
    results: [{ item: 1, resolution: "applied", note: "Raised the card padding." }],
    run: { id: "run_cut", agentId: "cloudcode", agentName: "CloudCode", state: "stopped", files: [], permissions: [], undo: "none" },
  })
  const view = ui.rowView(ui.outboxItems()[0])
  assert.equal(view.word, "Done")
  assert.equal(view.detail, null)
  assert.equal(view.sentence, "Done. CloudCode made this change before it stopped.")
})

console.log("\nOne toast when a change settles")

await check("done: one info toast that quotes the summary, cut near 140 characters; none for sent → working", async () => {
  reset()
  let state = "sent"
  const summary = "Raised the card padding with p-6, fixed the heading size to text-2xl, and moved the button group under the price so the card reads top to bottom on a phone."
  changesRoute = (ids) => answering({ "chg-1": change("chg-1", state, state === "done" ? { summary } : {}) })(ids)
  pin("Tighter gap")
  pin("Bigger title")
  await send()
  toasts.length = 0
  state = "working"
  await wait(30)
  assert.deepEqual(toasts, [], "sent → working raised a toast")
  state = "done"
  await wait(30)
  assert.equal(toasts.length, 1, "a settled change did not raise exactly one toast")
  const [[message, kind]] = toasts
  assert.equal(kind, "info")
  assert.equal(message.title, "Your agent is done with 2 notes")
  assert.ok(message.description.startsWith("“Raised the card padding with p-6"))
  assert.ok(message.description.endsWith("…”"), "a long summary was not cut")
  assert.ok(message.description.length <= 144, `the quote is ${message.description.length} characters`)
  await wait(30)
  assert.equal(toasts.length, 1, "the toast repeated")
})

await check("rejected: the error kind; mixed: the counts in the rows' own words", () => {
  reset()
  window.localStorage.clear()
  ;["a", "b", "c"].forEach((comment) => pin(comment))
  const key = Object.keys(window.localStorage).find((name) => name.startsWith("designlayer.annotations."))
  const stored = JSON.parse(window.localStorage.getItem(key))
  stored.forEach((note, index) => Object.assign(note, { sentAt: "2026-11-25T00:00:00Z", sentIn: "chg-x", sentAs: index + 1 }))
  window.localStorage.setItem(key, JSON.stringify(stored))
  ui.resetAnnotationsForTest()
  const rejected = ui.settleMessage(change("chg-x", "rejected", { summary: "The design system has no such token." }))
  assert.equal(rejected.kind, "error")
  assert.deepEqual(rejected.message, { title: "Your agent rejected 3 notes", description: "“The design system has no such token.”" })
  const mixed = ui.settleMessage(change("chg-x", "done", { results: [{ item: 2, resolution: "rejected", note: null }] }))
  assert.equal(mixed.kind, "error")
  assert.equal(mixed.message, "Your agent is done: 2 done, 1 rejected")
})

console.log("\nThe next send, and taking a row off")

await check("the brief leaves out done items, marks sent ones Sent before, and numbers what it carries", async () => {
  reset()
  changesRoute = answering({ "chg-1": change("chg-1", "done", { summary: "Done." }) })
  pin("First, sent and done")
  await send()
  await wait(30)
  pin("Second, new")
  tab.update()
  assert.deepEqual(words(), ["Done", null])
  const carried = ui.briefItems().map((item) => item.note.comment)
  assert.deepEqual(carried, ["Second, new"], "a done item would go to the agent again")
  agentReply = { ...agentReply, changeId: "chg-2" }
  await send()
  assert.ok(!posted.at(-1).brief.includes("First, sent and done"))
  assert.match(posted.at(-1).brief, /### 1\. /)
  assert.equal(ui.annotations().find((note) => note.comment === "Second, new").sentAs, 1)
})

await check("a done row leaves on the next send that reaches an agent; a rejected one stays", async () => {
  reset()
  changesRoute = answering({ "chg-1": "done" })
  pin("Will be done")
  await send()
  await wait(30)
  agentReply = { ...agentReply, changeId: "chg-2" }
  changesRoute = answering({ "chg-1": "done", "chg-2": "rejected" })
  pin("Will be rejected")
  await send()
  await wait(30)
  assert.deepEqual(ui.annotations().map((note) => note.comment), ["Will be rejected"], "the done row stayed after the next send")
  pin("Third")
  agentReply = { ...agentReply, changeId: "chg-3" }
  await send()
  assert.deepEqual(ui.annotations().map((note) => note.comment), ["Will be rejected", "Third"], "the rejected row left without the designer")
})

/*
 * Review finding M9: the cross on a sent row with no landing left the refused
 * preview on the page for good. It now takes the writer's preview off, and
 * still never writes the old value back.
 */
function planSheet() {
  let sheet = window.document.getElementById("plan-sheet")
  if (!sheet) {
    sheet = window.document.createElement("style")
    sheet.id = "plan-sheet"
    sheet.textContent = ".plan { width: 80px; }"
    window.document.head.append(sheet)
  }
}

for (const state of ["working", "rejected"]) {
  await check(`a ${state} edit's cross takes the row and the preview off, and writes no old value`, async () => {
    reset()
    planSheet()
    changesRoute = answering({ "chg-1": state })
    const element = mount('<div class="plan">Card</div>')
    ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "width", value: "120px" }], "Width")
    await send()
    await wait(20)
    tab.update()
    const cross = rows()[0].querySelector(".de-mini--danger")
    assert.equal(cross.getAttribute("aria-label"), "Remove from list (takes the preview off)")
    press(cross)
    await settle()
    assert.equal(ui.edits().length, 0)
    assert.equal(element.style.width, "", "the preview stayed on the page after its row left")
    assert.equal(window.getComputedStyle(element).width, "80px")
  })
}

await check("a sent edit over the code's own inline value: the cross leaves that value alone", async () => {
  reset()
  changesRoute = answering({ "chg-1": "working" })
  const element = mount('<div class="card" style="width: 80px">Card</div>')
  ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "width", value: "120px" }], "Width")
  await send()
  await wait(20)
  tab.update()
  press(rows()[0].querySelector(".de-mini--danger"))
  await settle()
  assert.equal(ui.edits().length, 0)
  // The preview overwrote an inline value the code may own: taking it off, or
  // writing 80px back, would each guess. It stays.
  assert.equal(element.style.width, "120px", "taking a sent row off wrote the old value back")
})

await check("before a send the same cross still withdraws the edit and reverts the page", async () => {
  reset()
  const element = mount('<div class="card" style="width: 80px">Card</div>')
  ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "width", value: "120px" }], "Width")
  tab.update()
  const cross = rows()[0].querySelector(".de-mini--danger")
  assert.equal(cross.getAttribute("aria-label"), "Discard edit (reverts the page)")
  press(cross)
  await settle()
  assert.equal(element.style.width, "80px")
})

await check("the clear control takes done edits too, without touching the page", async () => {
  reset()
  changesRoute = answering({ "chg-1": "done" })
  const element = mount('<div class="card">Card</div>')
  // A prop has no landing check, so it is Done on the agent's word.
  ui.createWriter(bridge).applyAttribute(selectionOf(element), "aria-label", "Pro plan")
  pin("A note")
  await send()
  await wait(30)
  tab.update()
  const bin = tab.node.querySelector(".de-mini--danger:not(.de-ann-item .de-mini)")
  assert.equal(bin.getAttribute("aria-label"), "Delete all 1 note and 1 done edit")
  press(bin)
  press(bin)
  await settle()
  assert.equal(ui.edits().length, 0, "the done edit stayed")
  assert.equal(ui.annotations().length, 0)
  assert.equal(element.getAttribute("aria-label"), "Pro plan", "clearing a done edit touched the page")
})

await check("a change no run owns keeps today's words; on a run's change the agent's own rejection stays Rejected", async () => {
  reset()
  const record = pin("Brand blue heading")
  changesRoute = answering({ "chg-1": change("chg-1", "rejected", { summary: "No blue in the palette." }) })
  await send()
  await wait(30)
  assert.equal(ui.changeInfo("chg-1").run, null, "a change no run owns grew a run")
  assert.deepEqual(words(), ["Rejected"])
  // The run finished; the agent itself said no. Not Stopped: that is the run's word.
  ui.setChangeStateForTest({
    id: "chg-1",
    state: "rejected",
    summary: "No blue in the palette.",
    run: { id: "run_1", agentId: "cloudcode", agentName: "CloudCode", state: "done", files: [], permissions: [], undo: "none" },
  })
  tab.update()
  assert.deepEqual(words(), ["Rejected"])
  assert.equal(ui.itemState({ type: "note", at: 0, note: ui.annotations().find((note) => note.id === record.id) }), "rejected")
})

await check("the state words are the spec's, in one place", () => {
  assert.deepEqual(ui.STATE_WORDS, {
    sent: "Sent", working: "Working", done: "Done", adapted: "Adapted", missing: "Not applied", rejected: "Rejected",
    stopped: "Stopped", undone: "Undone", asking: "Asking",
  })
})

ui.resetChangeStatesForTest()
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
