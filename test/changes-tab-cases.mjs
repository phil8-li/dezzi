/**
 * The Changes tab's one section, and taking a change back.
 *
 * 1. Notes and edits are ONE list under one heading, interleaved in the order
 *    they happened, numbered with the same run the canvas pins and the brief
 *    use. One primary button finishes the session: "Send to agent", which
 *    hands every note and edit over and writes nothing to source.
 *    One Copy, shared with the toolbar's `notes.copy` chord. One undo timeline,
 *    so a deleted note comes back from Cmd+Z and from the toast alike.
 *
 * 2. Dropping an edit row WITHDRAWS the change, not just the row.
 *
 * 3. Withdrawal works in ANY ORDER: rows are one (element, property) each and
 *    the journal collapses repeats, so rows are independent by construction.
 *
 * The harness is `stranded-write-cases`': one bundle, because the journal, the
 * ledger and the vendor store are all module state and two builds would each
 * get their own.
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR as PACKAGE } from "./host.mjs"

const dom = new JSDOM(
  '<!doctype html><html><body><main id="app"></main></body></html>',
  { pretendToBeVisual: true, url: "http://localhost/overview" }
)
const { window } = dom
window.document.elementsFromPoint = () => []
window.Element.prototype.getBoundingClientRect = function box() {
  return { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }
}
globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
  }
}
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement",
  "SVGSVGElement", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
Object.defineProperty(window.navigator, "clipboard", {
  value: { writeText: () => Promise.resolve() },
  configurable: true,
})

// No route behind the panel in this harness, except MCP status. The
// component-usage lookup is written to treat a dead route as "say nothing
// confident", and returning a rejection here is what proves it. MCP status
// answers with `mcpStatus` — an attached agent by default, since the tab only
// offers "Send to agent" once one has connected — or rejects when it is null.
const AGENT_ATTACHED = { url: "http://127.0.0.1:5747/mcp", listening: true, agents: 1, waiting: 1 }
let mcpStatus = AGENT_ATTACHED
/** What `GET /agent/agents` answers; null for an older server (no route). */
let installed = null
/** What `GET /component/usage` answers; null for the dead route. */
let usage = null
globalThis.fetch = async (input) => {
  if (String(input).includes("/component/usage?") && usage) {
    const payload = usage
    return { ok: true, status: 200, json: async () => payload }
  }
  if (String(input).endsWith("/agent/agents") && installed) {
    const payload = { agents: installed }
    return { ok: true, status: 200, json: async () => payload }
  }
  if (String(input).endsWith("/mcp/status") && mcpStatus) {
    const payload = mcpStatus
    return { ok: true, status: 200, json: async () => payload }
  }
  throw new Error("no server in this harness")
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createWriter } from "./src/core/writer"
      export { createContext } from "./src/core/context"
      export { annotationsTab } from "./src/panels/inspector/tab-annotations"
      export { addAnnotation, annotations, resetAnnotationsForTest, updateSettings } from "./src/annotations/store"
      export { buildAnnotationBrief, describeElement } from "./src/annotations/output"
      export { sendState, resetSendForTest } from "./src/annotations/handover"
      export { resetAgentRunForTest } from "./src/annotations/agent-run"
      export { edits, recordEdit, resetJournalForTest } from "./src/annotations/journal"
      export { withdrawEdit } from "./src/core/withdraw"
      export { resetComponentUsageForTest } from "./src/core/component-usage"
      export { elementKey } from "./src/core/store"
      export { undo, resetHistory } from "./src/core/history"
      export { installToolbar } from "./src/shell/toolbar"
      export { runCommand } from "./src/core/commands"
      export { annotationsCss } from "./src/core/css/annotations"
      export { ACCENT_COLORS } from "./src/core/accent-colors"
      export { avatarCursorEnabled, currentAccent, installAccent, resetAppearanceForTest, setAccent, setAvatarCursor } from "./src/core/accent"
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
const ui = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

/** The patched vendor's bridge, as much of it as the tab and the writer read. */
function makeBridge() {
  return {
    store: { setActiveTool() {} },
    elementInfo() {
      return {
        tagName: "div",
        componentName: "Fixture",
        filePath: "",
        lineNumber: 0,
        columnNumber: 0,
        stack: [],
      }
    },
    async elementSourceAsync() {
      return {
        tagName: "div",
        componentName: "Fixture",
        filePath: "src/Fixture.tsx",
        lineNumber: 4,
        columnNumber: 6,
        stack: [],
      }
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

const toasts = []

let bridge
let tab

function reset() {
  // The MCP latch is the page load's; each case is a new page load.
  ui.resetAgentRunForTest()
  ui.resetJournalForTest()
  ui.resetAnnotationsForTest()
  ui.resetComponentUsageForTest()
  ui.resetHistory()
  toasts.length = 0
  window.localStorage.clear()
  window.document.getElementById("app").innerHTML = ""
  bridge = makeBridge()
  const context = ui.createContext(bridge, { right: null, left: null, bottom: null })
  tab = ui.annotationsTab(context)
  tab.update()
  return context
}

function mount(html) {
  const host = window.document.getElementById("app")
  const holder = window.document.createElement("div")
  holder.innerHTML = html
  host.append(holder.firstElementChild)
  return host.lastElementChild
}

/**
 * The outbox's sections, in column order, with Settings filtered out: it is a
 * section in the same column but not part of the outbox.
 */
const groups = () =>
  Array.from(tab.node.querySelectorAll(".de-section"))
    .map((node) => ({
      title: node.querySelector(".de-section-title").textContent.trim(),
      rows: Array.from(node.querySelectorAll(".de-ann-item")).map((row) =>
        row.querySelector(".de-ann-item-line")?.textContent.trim() ?? ""
      ),
      kinds: Array.from(node.querySelectorAll(".de-ann-item")).map((row) =>
        row.classList.contains("de-ann-item--note") ? "note" : "edit"
      ),
      numbers: Array.from(node.querySelectorAll(".de-ann-index")).map((n) =>
        Number(n.textContent.trim())
      ),
    }))
    .filter((group) => group.title !== "Settings" && group.title !== "Agent" && group.title !== "Appearance")

const primary = () => tab.node.querySelector(".de-ann-ctas .de-button--primary")
// Only the buttons on screen: without an agent the primary button is `hidden`.
const ctaLabels = () =>
  Array.from(tab.node.querySelectorAll(".de-ann-ctas .de-button"))
    .filter((node) => !node.hidden)
    .map((node) => node.textContent.trim())
const press = (node) =>
  node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))

function pin(comment) {
  return ui.addAnnotation({
    kind: "element",
    comment,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    target: null,
    selectedText: null,
  })
}

function selectionOf(element) {
  return {
    element,
    tagName: element.tagName.toLowerCase(),
    componentName: "Fixture",
    source: null,
    key: ui.elementKey(element, "Fixture", 0),
  }
}

const rowIds = () =>
  Array.from(tab.node.querySelectorAll(".de-ann-item")).map((row) =>
    row.getAttribute("data-item")
  )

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

console.log("\nOne section, one numbering")

await check("notes and edits are ONE section, interleaved in time order, numbered 1..N", async () => {
  reset()
  const element = mount('<button class="btn">Go</button>')
  const writer = ui.createWriter(bridge)
  const selection = selectionOf(element)

  // Interleaved on purpose: note, edit, note, edit, note.
  pin("First note")
  await settle()
  writer.applyStyles(selection, [{ property: "opacity", value: "0.5" }], "Opacity")
  await settle()
  pin("Second note")
  await settle()
  writer.applyStyles(selection, [{ property: "width", value: "120px" }], "Width")
  await settle()
  pin("Third note")
  tab.update()

  const found = groups()
  assert.deepEqual(found.map((group) => group.title), ["Notes and edits"])
  const [outbox] = found
  assert.deepEqual(outbox.kinds, ["note", "edit", "note", "edit", "note"], "rows are not in time order")
  assert.deepEqual(outbox.numbers, [1, 2, 3, 4, 5], "the rows do not share one run of numbers")
  assert.ok(outbox.rows[1].includes("opacity") && outbox.rows[3].includes("width"))
  // The old shapes, as negatives.
  assert.equal(tab.node.querySelector(".de-ann-none"), null, "the 'No notes yet' line came back")
  assert.equal(tab.node.querySelector(".de-ann-cta"), null, "the per-section button came back")
})

await check("an edits-only session still gets the section, with no placeholder line", async () => {
  reset()
  const element = mount('<button class="btn">Go</button>')
  // `filter` has no Tailwind spelling. It is still a note in the one list.
  ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "filter", value: "blur(2px)" }], "Blur")
  await settle()
  tab.update()

  const [outbox] = groups()
  assert.equal(outbox.title, "Notes and edits")
  assert.ok(outbox.rows.some((line) => line.includes("Add a layer blur of 2px")))
  assert.ok(!tab.node.textContent.includes("No notes yet"))
})

await check("ONE primary button, Send to agent, even for an edit the codemod could write", async () => {
  reset()
  const element = mount('<button class="btn">Go</button>')
  const writer = ui.createWriter(bridge)
  writer.applyStyles(selectionOf(element), [{ property: "opacity", value: "0.5" }], "Opacity")
  await settle()
  tab.update()

  // Exactly two labelled buttons: the primary and Copy. No Apply to code.
  assert.deepEqual(ctaLabels(), ["Start new chat", "Copy"])
  assert.equal(primary().disabled, false, "an edit left the button disabled")
  assert.equal(primary().querySelector("svg"), null, "Send carries a mark")
  assert.doesNotMatch(primary().title, /write/i, "the title still says the editor writes files")

  pin("Tighten this")
  tab.update()
  assert.deepEqual(ctaLabels(), ["Start new chat", "Copy"])
  assert.equal(tab.node.querySelectorAll(".de-ann-ctas .de-button--primary").length, 1)
})

await check("an edit row is a note: a disc and a sentence, no state badge", async () => {
  reset()
  const element = mount('<button class="btn">Go</button>')
  ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "width", value: "200px" }], "Width")
  await settle()
  tab.update()
  const row = tab.node.querySelector(".de-ann-item--edit")
  assert.ok(row, "the edit has no row")
  assert.equal(row.querySelector(".de-ann-index")?.textContent, "1")
  assert.equal(row.querySelector(".de-ann-badge"), null, "the row still carries a state badge")
  assert.match(row.querySelector(".de-ann-item-line").textContent, /^(Set the width to 200px|Change the width to 200px \(was .+\))$/)
  for (const word of ["Ready", "In your files", "Needs the agent", "Apply to code"]) {
    assert.ok(!tab.node.textContent.includes(word), `the tab still says "${word}"`)
  }
})

/*
 * Roadmap item 7: the shared-component warning used to arrive after the first
 * paint as a third line under the edit's sentence, so the row grew under the
 * reader's eye. Now the short fact fills the head line's free slot, which is
 * there from the first paint, and the full sentence rides in the tooltip.
 */
await check("an edit on a component used in 6 places keeps its line count when the count lands, and says where it is used without hover", async () => {
  reset()
  usage = { name: "Fixture", count: 6, truncated: false, refused: "" }
  try {
    const element = mount('<button class="btn">Go</button>')
    ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "width", value: "200px" }], "Width")
    await settle()
    // This harness has no React bridge to name the component on capture.
    ui.edits()[0].target.componentName = "Fixture"
    tab.update()
    const shape = (row) => ({
      parts: Array.from(row.children).map((node) => node.className),
      body: row.querySelector(".de-ann-item-body").children.length,
    })
    const before = shape(tab.node.querySelector(".de-ann-item--edit"))
    // The lookup lands and the tab repaints itself.
    await settle()
    await settle()
    const row = tab.node.querySelector(".de-ann-item--edit")
    assert.deepEqual(shape(row), before, "the row changed shape when the count landed")
    assert.equal(row.querySelector(".de-ann-item-shared"), null, "the warning is a line of its own again")
    const head = row.querySelector(".de-ann-item-head")
    // A plain fact in the send-state slot, not a state word: "Shared" read as
    // "shared with the agent" (wave 4 UI review, minor 3).
    assert.equal(head.querySelector(".de-ann-state")?.textContent, "Used in 6 places", "the row does not say it is used elsewhere without hover")
    assert.equal(head.querySelector(".de-ann-state")?.dataset.deState, "shared")
    assert.equal(head.querySelector(".de-ann-state-detail"), null, "the fact reads as a state word and its detail")
    assert.match(row.querySelector(".de-ann-item-line").title, /Fixture is used in 5 other places\. This changes all of them\./)
  } finally {
    usage = null
  }
})

await check("Send to agent posts every note and edit, and sends no commit to the source writer", async () => {
  const real = globalThis.fetch
  const posted = []
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/agent")) {
      posted.push(JSON.parse(init.body))
      return { ok: true, status: 200, json: async () => ({ ok: true, message: "Sent to your agent" }) }
    }
    return real(input, init)
  }
  try {
    reset()
    const sent = []
    bridge.send = (message) => sent.push(message)
    const element = mount('<button class="btn">Go</button>')
    ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "opacity", value: "0.5" }], "Opacity")
    pin("Tighten this")
    await settle()
    tab.update()
    primary().click()
    await settle()
    assert.equal(posted.length, 1, "nothing reached the agent route")
    assert.match(posted[0].prompt, /^1 note and 1 edit from Dezzi$/)
    assert.match(posted[0].brief, /\*\*Change:\*\* (Change|Set) the opacity to 50%/)
    assert.match(posted[0].brief, /^- Set `opacity: 0\.5` on this element\./m)
    assert.match(posted[0].brief, /\*\*Feedback:\*\* Tighten this/)
    assert.deepEqual(sent, [], "the send also wrote source")
  } finally {
    globalThis.fetch = real
  }
})

await check("an unwritable edit alone makes the button send", async () => {
  reset()
  const element = mount('<span class="icon">x</span>')
  ui.recordEdit({ property: "icon", from: "Star", to: "Heart", element })
  // The MCP status answer lands on a later task; the button waits for it.
  await settle()
  tab.update()
  assert.equal(primary().textContent.trim(), "Start new chat")
  assert.equal(primary().disabled, false)
})


console.log("\nThe send, as one value")

/*
 * The send is a machine in `handover.ts` (idle, sending, sent, failed). These
 * cases drive it through a fake `/agent` route that answers each outcome the
 * server can give, plus a reply from a server that predates `outcome`.
 */
function fakeAgent(replyFor) {
  const real = globalThis.fetch
  const posted = []
  let release = null
  let held = false
  globalThis.fetch = async (input, init) => {
    if (!String(input).endsWith("/agent")) return real(input, init)
    posted.push(JSON.parse(init.body))
    if (held) await new Promise((resolve) => (release = resolve))
    const body = replyFor(posted.length)
    return { ok: body.ok !== false, status: body.ok === false ? 500 : 200, json: async () => body }
  }
  return {
    posted,
    hold: () => (held = true),
    release: () => {
      held = false
      release?.()
    },
    restore: () => (globalThis.fetch = real),
  }
}
const UNDELIVERED = "No agent is attached over MCP, so nothing was edited. The brief is saved to the handoff file."
const comments = () => ui.annotations().map((note) => note.comment)

await check("a queued send stamps every item, and the button then has nothing new to send", async () => {
  const agent = fakeAgent(() => ({ ok: true, message: "Queued. Your agent picks this up the next time it checks for new notes.", outcome: "queued", changeId: "chg-1" }))
  try {
    reset()
    pin("First")
    await settle()
    tab.update()
    press(primary())
    await settle()
    assert.equal(ui.sendState().kind, "sent")
    const [note] = ui.annotations()
    assert.ok(note.sentAt, "the sent note carries no sentAt")
    assert.equal(note.sentIn, "chg-1")
    assert.equal(primary().textContent.trim(), "Nothing new to send")
    assert.equal(primary().disabled, true, "a second press would send the same work again")
    press(primary())
    await settle()
    assert.equal(agent.posted.length, 1, "the disabled button still posted")

    pin("Second")
    await settle()
    assert.equal(primary().textContent.trim(), "Start new chat", "a new note did not bring Send back")
    assert.equal(primary().disabled, false)
    const brief = ui.buildAnnotationBrief()
    assert.match(brief, /\*\*Earlier changes:\*\* chg-1/, "the header does not name the earlier change")
    assert.match(brief, /### 1\. [^\n]*\n(?:[^\n]*\n)*?\*\*Sent before:\*\* in change chg-1/, "the sent item is not marked")
    assert.equal((brief.match(/\*\*Sent before:\*\*/g) ?? []).length, 2, "the lead plus one marked item")
  } finally {
    agent.restore()
  }
})

await check("the button is disabled while a send is out, and a second press posts nothing", async () => {
  const agent = fakeAgent(() => ({ ok: true, message: "Delivered to your agent — it was waiting.", outcome: "delivered", changeId: "chg-2" }))
  try {
    reset()
    pin("Once")
    await settle()
    tab.update()
    agent.hold()
    press(primary())
    await settle()
    assert.equal(ui.sendState().kind, "sending")
    assert.equal(primary().textContent.trim(), "Sending…")
    assert.equal(primary().disabled, true)
    press(primary())
    await settle()
    assert.equal(agent.posted.length, 1, "a press during the send posted again")
    agent.release()
    await settle()
    assert.equal(ui.sendState().kind, "sent")
    assert.equal(ui.annotations()[0].sentIn, "chg-2", "a delivered send did not stamp the note")
  } finally {
    agent.release()
    agent.restore()
  }
})

await check("Clear on send removes only the items the brief carried", async () => {
  const agent = fakeAgent(() => ({ ok: true, message: "Queued. Your agent picks this up the next time it checks for new notes.", outcome: "queued", changeId: "chg-3" }))
  try {
    reset()
    ui.updateSettings({ clearOnCopy: true })
    pin("first")
    await settle()
    tab.update()
    agent.hold()
    press(primary())
    await settle()
    pin("pinned during send")
    agent.release()
    await settle()
    assert.ok(!agent.posted[0].brief.includes("pinned during send"))
    assert.deepEqual(comments(), ["pinned during send"], "a note the brief never carried was cleared")
    assert.equal(ui.annotations()[0].sentAt, undefined, "a note the agent never saw is stamped sent")
    // The clear is one step on the undo timeline.
    ui.undo()
    assert.deepEqual(comments().sort(), ["first", "pinned during send"], "Cmd+Z did not bring the cleared note back")
  } finally {
    agent.release()
    agent.restore()
    ui.updateSettings({ clearOnCopy: false })
  }
})

/*
 * The reply re-read the outbox on the page on screen. A router's `pushState`
 * while the send was out put another page's notes there, so nothing matched
 * the brief: the sent page's notes kept no stamp, survived "Clear on send", and
 * went out again as new work on the next send.
 */
await check("a route change while a send is out still stamps and clears the page that was sent", async () => {
  const agent = fakeAgent(() => ({ ok: true, message: "Delivered to your agent — it was waiting.", outcome: "delivered", changeId: "chg-route" }))
  const stored = (pathname) => JSON.parse(window.localStorage.getItem(`dezzi.annotations.app:${pathname}`) ?? "[]")
  try {
    reset()
    window.history.pushState({}, "", "/pricing")
    pin("on pricing")
    await settle()
    tab.update()
    agent.hold()
    press(primary())
    await settle()
    window.history.pushState({}, "", "/settings")
    agent.release()
    await settle()
    assert.equal(ui.sendState().kind, "sent")
    assert.equal(stored("/pricing")[0]?.sentIn, "chg-route", "the sent page's note was not stamped")
    assert.deepEqual(stored("/settings"), [], "the stamp landed on the page on screen")

    ui.updateSettings({ clearOnCopy: true })
    window.history.pushState({}, "", "/pricing")
    pin("second on pricing")
    await settle()
    tab.update()
    agent.hold()
    press(primary())
    await settle()
    window.history.pushState({}, "", "/settings")
    agent.release()
    await settle()
    assert.deepEqual(stored("/pricing"), [], "Clear on send left the sent page's notes")
    window.history.pushState({}, "", "/settings")
    ui.undo()
    assert.deepEqual(stored("/pricing").map((n) => n.comment), ["on pricing", "second on pricing"], "Cmd+Z did not bring them back to /pricing")
    assert.deepEqual(stored("/settings"), [], "Cmd+Z put them on /settings")
  } finally {
    agent.release()
    agent.restore()
    ui.updateSettings({ clearOnCopy: false })
    window.history.pushState({}, "", "/")
  }
})

await check("an undelivered send clears nothing, stamps nothing, and adds only the clipboard line", async () => {
  const agent = fakeAgent(() => ({ ok: true, message: UNDELIVERED, outcome: "undelivered", changeId: "chg-4" }))
  try {
    reset()
    ui.updateSettings({ clearOnCopy: true })
    pin("Still here")
    await settle()
    tab.update()
    press(primary())
    await settle()
    assert.deepEqual(comments(), ["Still here"], "a send that reached nobody cleared the list")
    assert.equal(ui.annotations()[0].sentAt, undefined, "a send that reached nobody stamped the note")
    assert.equal(toasts.at(-1)[0], `${UNDELIVERED} Also copied to the clipboard.`)
    assert.doesNotMatch(toasts.at(-1)[0], /Copy the brief/)
    assert.equal(primary().textContent.trim(), "Start new chat")
    assert.equal(primary().disabled, false, "the list cannot be sent again once an agent attaches")
  } finally {
    agent.restore()
    ui.updateSettings({ clearOnCopy: false })
  }
})

await check("a reply from a server without outcome reads as queued", async () => {
  const agent = fakeAgent(() => ({ ok: true, message: "Queued. Your agent picks this up the next time it checks for new notes." }))
  try {
    reset()
    pin("Older server")
    await settle()
    tab.update()
    press(primary())
    await settle()
    const state = ui.sendState()
    assert.equal(state.kind, "sent")
    assert.equal(state.outcome, "queued")
    assert.ok(ui.annotations()[0].sentAt)
  } finally {
    agent.restore()
  }
})

await check("a refused send fails, keeps the list, and the button comes back", async () => {
  const agent = fakeAgent(() => ({ ok: false, message: "Could not reach the agent route." }))
  try {
    reset()
    pin("Retry me")
    await settle()
    tab.update()
    press(primary())
    await settle()
    assert.equal(ui.sendState().kind, "failed")
    assert.equal(ui.annotations()[0].sentAt, undefined)
    assert.equal(primary().disabled, false)
  } finally {
    agent.restore()
  }
})

await check("a completion for a send that was superseded is ignored", async () => {
  const agent = fakeAgent(() => ({ ok: true, message: "Queued. Your agent picks this up the next time it checks for new notes.", outcome: "queued", changeId: "chg-5" }))
  try {
    reset()
    ui.updateSettings({ clearOnCopy: true })
    pin("Stale")
    await settle()
    tab.update()
    toasts.length = 0
    agent.hold()
    press(primary())
    await settle()
    ui.resetSendForTest()
    agent.release()
    await settle()
    assert.deepEqual(comments(), ["Stale"], "a stale reply cleared the list")
    assert.equal(ui.annotations()[0].sentAt, undefined, "a stale reply stamped the note")
    assert.deepEqual(toasts, [], "a stale reply spoke")
  } finally {
    agent.release()
    agent.restore()
    ui.updateSettings({ clearOnCopy: false })
  }
})

console.log("\nMCP")

await check("Agent is one coherent section, with the unified status mark in its header", async () => {
  reset()
  await settle()
  const agent = Array.from(tab.node.querySelectorAll(".de-section")).find(
    (node) => node.querySelector(".de-section-title").textContent.trim() === "Agent"
  )
  assert.ok(agent, "there is no Agent section")
  assert.ok(agent.querySelector(".de-mcp-url"), "the MCP address is not in the Agent section")
  assert.equal(
    tab.node.querySelector(".de-ann-settings .de-mcp-url"),
    null,
    "the address is still inside Settings"
  )
  const mark = agent.querySelector(".de-section-header .de-mcp-state")
  assert.ok(mark, "the status is not a mark in the Agent header")
  assert.equal(mark.dataset.deState, "on")
  assert.match(mark.getAttribute("aria-label"), /Connected/)
  assert.equal(mark.textContent, "", "the status is still a sentence, not a mark")
})

// When the start screen holds the shared address and cannot bind it, the panel
// says why, not a guess about another editor.
await check("an endpoint that is not running says the start screen's reason when it has one", async () => {
  try {
    mcpStatus = { url: null, listening: false, agents: 0, waiting: 0, shared: true, reason: "Another program is using port 5747." }
    reset()
    await settle()
    const mark = tab.node.querySelector(".de-section-header .de-mcp-state")
    assert.equal(mark.dataset.deState, "off")
    assert.equal(mark.title, "Not running. Another program is using port 5747.")

    mcpStatus = { url: null, listening: false, agents: 0, waiting: 0 }
    reset()
    await settle()
    assert.equal(
      tab.node.querySelector(".de-section-header .de-mcp-state").title,
      "Not running. Another editor may be using the port."
    )
    const errorBox = tab.node.querySelector(".de-mcp-details .de-mcp-error")
    assert.equal(errorBox.hidden, false, "MCP offline error box did not appear")
    assert.equal(errorBox.getAttribute("role"), "alert")
    assert.match(errorBox.textContent, /Not running\. Another editor may be using the port\./)
    const actions = [...errorBox.querySelectorAll("button.de-run-fix")]
    assert.deepEqual(actions.map((btn) => btn.textContent), ["Retry", "Copy brief"])

    // Copy brief writes the outbox brief to clipboard; Retry re-checks /mcp/status and hides the error when online.
    const written = []
    const saved = Object.getOwnPropertyDescriptor(window.navigator, "clipboard")
    Object.defineProperty(window.navigator, "clipboard", {
      value: { writeText: (text) => (written.push(text), Promise.resolve()) },
      configurable: true,
    })
    try {
      pin("Keep this note")
      tab.update()
      press(actions[1])
      await settle()
      assert.ok(written.at(-1)?.includes("Keep this note"), "Copy brief did not copy the note")

      mcpStatus = AGENT_ATTACHED
      press(actions[0])
      await settle()
      tab.update()
      assert.equal(errorBox.hidden, true, "Retry did not clear the MCP offline error once online")
    } finally {
      Object.defineProperty(window.navigator, "clipboard", saved)
    }
  } finally {
    mcpStatus = AGENT_ATTACHED
  }
})

await check("an installed agent is someone to send to: with nothing attached on MCP the Agent status is on, the button is there, and its tooltip names the agent", async () => {
  mcpStatus = { ...AGENT_ATTACHED, agents: 0, waiting: 0 }
  installed = [{ id: "cloudcode", name: "CloudCode" }]
  try {
    reset()
    await settle()
    pin("Tighten this")
    tab.update()
    const mark = tab.node.querySelector(".de-section-header .de-mcp-state")
    assert.equal(mark.dataset.deState, "on", "a connected local agent still looked disconnected")
    assert.equal(mark.title, "Connected to CloudCode.")
    assert.deepEqual(ctaLabels(), ["Start new chat", "Copy"])
    assert.equal(primary().hidden, false)
    assert.equal(primary().title, "Send every note and edit to CloudCode in a new chat, 1 to send (Ctrl+Enter)", "the tooltip names the target, mode, chord and count")
  } finally {
    mcpStatus = AGENT_ATTACHED
    installed = null
  }
})

await check("with no agent connected, Send to agent is never offered", async () => {
  mcpStatus = { ...AGENT_ATTACHED, agents: 0, waiting: 0 }
  try {
    reset()
    await settle()
    const mark = tab.node.querySelector(".de-section-header .de-mcp-state")
    assert.equal(mark.dataset.deState, "idle")
    assert.match(mark.title, /No agent connected/)

    // A note alone: nothing the button could do, so it is not there at all.
    pin("Tighten this")
    tab.update()
    assert.deepEqual(ctaLabels(), ["Copy"])
    assert.equal(primary().hidden, true)

    // An edit beside the note changes nothing: the editor never writes it.
    const element = mount('<button class="btn">Go</button>')
    ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "opacity", value: "0.5" }], "Opacity")
    await settle()
    tab.update()
    assert.deepEqual(ctaLabels(), ["Copy"])
  } finally {
    mcpStatus = AGENT_ATTACHED
  }
})

console.log("\nOne copy")

await check("the toolbar's notes.copy and the tab's Copy put identical text on the clipboard", async () => {
  const context = reset()
  const toolbar = window.document.createElement("div")
  window.document.body.append(toolbar)
  ui.installToolbar({ ...context, slots: { ...context.slots, toolbar } })
  const element = mount('<button class="btn">Go</button>')
  ui.createWriter(bridge).applyStyles(selectionOf(element), [{ property: "opacity", value: "0.5" }], "Opacity")
  await settle()
  pin("Too loud")
  tab.update()

  const written = []
  Object.defineProperty(window.navigator, "clipboard", {
    value: { writeText: (text) => (written.push(text), Promise.resolve()) },
    configurable: true,
  })
  const copy = Array.from(tab.node.querySelectorAll(".de-ann-ctas button")).find(
    (node) => node.textContent.trim() === "Copy"
  )
  const before = toasts.length
  press(copy)
  assert.equal(ui.runCommand("notes.copy"), true, "notes.copy is not registered")
  assert.equal(written.length, 2, "one of the copies wrote nothing inside its own gesture")
  // Each toast waits for its copy to land, so both are read once they have.
  await settle()
  assert.equal(toasts.length, before + 2, "each copy owes exactly one toast")
  const [tabToast, chordToast] = toasts.slice(-2).map((entry) => entry[0])

  assert.equal(written.length, 2, "one of the two copies wrote nothing")
  assert.equal(written[0], written[1], "the chord and the button copied different text")
  assert.equal(tabToast, chordToast, "the chord and the button said different things")
  assert.match(tabToast, /^Copied 1 note and 1 edit$/)
})

console.log("\nOne undo timeline")

await check("deleting a note from its row, then history undo(), brings it back", async () => {
  reset()
  pin("First")
  await settle()
  pin("Second")
  tab.update()
  const rows = () => Array.from(tab.node.querySelectorAll(".de-ann-item--note"))
  press(rows()[0].querySelector(".de-mini--danger"))
  await settle()
  assert.deepEqual(groups()[0].rows, ["Second"], "the delete did not delete")
  assert.doesNotMatch(toasts.at(-1)[0], /cannot be undone/i)

  assert.equal(ui.undo(), "Delete note", "the delete is not on the history timeline")
  tab.update()
  assert.deepEqual(groups()[0].rows, ["First", "Second"], "Cmd+Z did not restore the note in place")
})

await check("the delete toast's Undo brings the note back too", async () => {
  reset()
  pin("Only note")
  tab.update()
  press(tab.node.querySelector(".de-ann-item--note .de-mini--danger"))
  await settle()
  assert.equal(tab.node.querySelectorAll(".de-ann-item--note").length, 0)

  const [message, , action] = toasts.at(-1)
  assert.match(message, /^Deleted the note/)
  assert.equal(action?.label, "Undo")
  action.onClick()
  tab.update()
  assert.deepEqual(groups()[0].rows, ["Only note"], "the toast's Undo did not restore the note")
  // Undone through the timeline, so Cmd+Z has nothing left to take back.
  assert.equal(ui.undo(), null, "the toast's Undo left the delete on the timeline")
})

/*
 * A drawing's row is a note's row: the comment is its line. Its tooltip says
 * what the drawing marks second, then what it is on, and the pin says the same.
 */
function drawn(element, comment, sketch) {
  return ui.addAnnotation({
    kind: "drawing",
    comment,
    rect: { x: 0, y: 0, width: 160, height: 90 },
    target: ui.describeElement(element),
    selectedText: null,
    element,
    strokes: [[[0.1, 0.1, 2], [0.9, 0.9, 2]]],
    sketch,
  })
}

await check("a drawing's row: the comment is its line, the marks and Drawing on its anchor are in the tooltip", async () => {
  reset()
  const section = mount('<section id="plans" aria-label="Plans"><button type="button">Buy now</button></section>')
  drawn(section, "Make this the primary one", [
    { words: 'circles button "Buy now"', selector: "#plans > button" },
    { words: 'points at heading "Pro"', selector: "#plans > h3" },
  ])
  drawn(window.document.body, "Less air at the top", [])
  tab.update()
  const lines = Array.from(tab.node.querySelectorAll(".de-ann-item--note .de-ann-item-line"))
  assert.deepEqual(lines.map((line) => line.textContent.trim()), ["Make this the primary one", "Less air at the top"])
  assert.equal(lines[0].title, 'Make this the primary one\nCircles button "Buy now"; points at heading "Pro"\nDrawing on section [Plans]')
  assert.equal(lines[1].title, "Less air at the top\nDrawing on the page")
  assert.equal(tab.node.querySelectorAll(".de-ann-item--note .de-chip, .de-ann-item--note .de-badge").length, 0, "a drawing's row grew a chip")

  press(tab.node.querySelector(".de-ann-item--note .de-mini--danger"))
  await settle()
  assert.equal(toasts.at(-1)[0], "Deleted the drawing on section [Plans]")
})

await check("clear-all is one undoable step, offered back on its toast", async () => {
  reset()
  pin("One")
  await settle()
  pin("Two")
  tab.update()
  const bin = tab.node.querySelectorAll(".de-ann-tools button")[1]
  press(bin)
  assert.doesNotMatch(toasts.at(-1)[0], /cannot be undone/i)
  press(bin)
  assert.equal(tab.node.querySelectorAll(".de-ann-item--note").length, 0)
  assert.equal(toasts.at(-1)[2]?.label, "Undo", "clearing offered no Undo")
  assert.equal(ui.undo(), "Delete 2 notes", "clear-all is not one step on the timeline")
  tab.update()
  assert.deepEqual(groups()[0].rows, ["One", "Two"])
})

console.log("\nTaking a change back")

await check("dropping a row takes the note out of the brief, not just off the list", async () => {
  reset()
  const element = mount('<button class="btn">Go</button>')
  const writer = ui.createWriter(bridge)
  writer.applyStyles(
    { element, tagName: "button", componentName: "Fixture", source: null, key: ui.elementKey(element, "Fixture", 0) },
    [{ property: "opacity", value: "0.5" }],
    "Opacity"
  )
  await settle()
  assert.equal(ui.edits().length, 1, "the edit never reached the journal")

  const [id] = rowIds()
  assert.equal(ui.withdrawEdit(id), true)

  assert.deepEqual(ui.edits(), [], "the withdrawn note would still reach the agent")
  assert.doesNotMatch(ui.buildAnnotationBrief(), /opacity/, "the brief still carries a withdrawn edit")
  assert.deepEqual(rowIds(), [], "the row survived the withdrawal")
})

await check("the preview goes back to what it was", async () => {
  reset()
  const element = mount('<button class="btn" style="opacity: 1">Go</button>')
  const writer = ui.createWriter(bridge)
  writer.applyStyles(
    { element, tagName: "button", componentName: "Fixture", source: null, key: ui.elementKey(element, "Fixture", 0) },
    [{ property: "opacity", value: "0.5" }],
    "Opacity"
  )
  await settle()
  assert.equal(element.style.opacity, "0.5")

  ui.withdrawEdit(rowIds()[0])
  // Safe only because rows collapse: no later row can have written `opacity` on
  // this element, so restoring the "from" cannot clobber somebody else's value.
  assert.equal(element.style.opacity, "1", "the page kept a change that was taken back")
})

/*
 * `revertPreview` knew only CSS and a few sentinels. An `attribute:<name>` row
 * was handed to `style.setProperty`, a no-op, so the attribute stayed; and a
 * deletion's withdrawal cleared `display` outright, taking with it the
 * `display: none` another row (the layers eye) still previewed.
 */
await check("withdrawing an attribute row takes the attribute back", async () => {
  reset()
  const element = mount('<button class="btn" data-size="sm">Go</button>')
  const selection = { element, tagName: "button", componentName: "Fixture", source: null, key: ui.elementKey(element, "Fixture", 0) }
  const writer = ui.createWriter(bridge)
  writer.applyAttribute(selection, "variant", "outline")
  writer.applyAttribute(selection, "data-size", "lg")
  await settle()
  const rowFor = (property) => ui.edits().find((edit) => edit.property === property).id
  ui.withdrawEdit(rowFor("attribute:variant"))
  assert.equal(element.getAttribute("variant"), null, "an attribute that was absent stayed on the element")
  ui.withdrawEdit(rowFor("attribute:data-size"))
  assert.equal(element.getAttribute("data-size"), "sm", "the attribute did not go back to its old value")
})

await check("withdrawing a deletion keeps the display: none another row still previews", async () => {
  reset()
  const element = mount('<button class="btn">Go</button>')
  const selection = { element, tagName: "button", componentName: "Fixture", source: null, key: ui.elementKey(element, "Fixture", 0) }
  const writer = ui.createWriter(bridge)
  writer.applyStyles(selection, [{ property: "display", value: "none" }], "Hide")
  writer.applyDelete([selection])
  await settle()
  ui.withdrawEdit(ui.edits().find((edit) => edit.property === "remove").id)
  assert.ok(ui.edits().some((edit) => edit.property === "display"), "the hide row left with the deletion")
  assert.equal(element.style.display, "none", "the element came back although its hide row is still in the outbox")

  // With no other row on it, the element comes back as it was.
  const other = mount('<button class="btn">Two</button>')
  writer.applyDelete([{ element: other, tagName: "button", componentName: "Fixture", source: null, key: ui.elementKey(other, "Fixture", 1) }])
  await settle()
  ui.withdrawEdit(ui.edits().find((edit) => edit.property === "remove").id)
  assert.equal(other.style.display, "", "a withdrawn deletion left the element hidden")
})

await check("ANY row, in ANY order — the middle one goes first", async () => {
  reset()
  const element = mount('<button class="btn">Go</button>')
  const writer = ui.createWriter(bridge)
  const selection = {
    element,
    tagName: "button",
    componentName: "Fixture",
    source: null,
    key: ui.elementKey(element, "Fixture", 0),
  }
  for (const [property, value] of [
    ["opacity", "0.5"],
    ["width", "120px"],
    ["height", "40px"],
  ]) {
    writer.applyStyles(selection, [{ property, value }], property)
  }
  await settle()
  tab.update()
  const ids = rowIds()
  assert.equal(ids.length, 3)

  /*
   * The middle one, then the last, then the first — deliberately not the order
   * they were made in and not the reverse of it either. Undo could not do this;
   * it is a timeline and has to unwind. This is a set of independent rows.
   */
  ui.withdrawEdit(ids[1])
  tab.update()
  assert.deepEqual(rowIds(), [ids[0], ids[2]], "withdrawing the middle row disturbed its neighbours")

  ui.withdrawEdit(ids[2])
  tab.update()
  assert.deepEqual(rowIds(), [ids[0]], "withdrawing the last row disturbed the first")

  ui.withdrawEdit(ids[0])
  tab.update()
  assert.deepEqual(rowIds(), [], "the last withdrawal left something behind")
  assert.deepEqual(ui.edits(), [], "three withdrawals left a note")
})

/** The Stay on between apps row in the MCP section, or null. */
const stayRow = () =>
  [...tab.node.querySelectorAll(".de-mcp .de-ann-setting")].find((row) =>
    row.textContent.includes("Stay on between apps")
  ) ?? null

await check("Stay on between apps is offered only when a start screen is behind the editor", async () => {
  try {
    mcpStatus = { ...AGENT_ATTACHED, canStay: false, stay: false }
    reset()
    await settle()
    assert.equal(stayRow()?.hidden, true, "the switch showed for an editor it can do nothing for")

    mcpStatus = { ...AGENT_ATTACHED, canStay: true, stay: false }
    reset()
    await settle()
    assert.equal(stayRow().hidden, false)
    const toggle = stayRow().querySelector('[role="switch"]')
    assert.equal(toggle.getAttribute("aria-checked"), "false", "it is optional, so it starts off")
    assert.equal(toggle.getAttribute("aria-label"), "Stay on between apps")
    assert.equal(
      toggle.getAttribute("aria-description"),
      "Your agent stays connected when you switch or restart apps."
    )
  } finally {
    mcpStatus = AGENT_ATTACHED
  }
})

await check("pressing it moves MCP, and a refusal puts the switch back with the reason", async () => {
  const real = globalThis.fetch
  const posts = []
  let refuse = null
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/mcp/stay")) {
      const body = JSON.parse(init.body)
      posts.push(body)
      if (refuse) return { ok: false, status: 409, json: async () => ({ ok: false, message: refuse }) }
      mcpStatus = { ...mcpStatus, stay: body.on }
      return { ok: true, status: 200, json: async () => mcpStatus }
    }
    return real(input, init)
  }
  try {
    mcpStatus = { ...AGENT_ATTACHED, canStay: true, stay: false }
    reset()
    await settle()
    const toggle = stayRow().querySelector('[role="switch"]')
    toggle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    await settle()
    assert.deepEqual(posts, [{ on: true }])
    assert.equal(toggle.getAttribute("aria-checked"), "true")

    refuse = "Another program is using port 5747."
    toggle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    await settle()
    assert.deepEqual(posts.at(-1), { on: false })
    assert.equal(toggle.getAttribute("aria-checked"), "true", "the switch showed a state the server refused")
    const [message, kind] = toasts.at(-1)
    assert.equal(kind, "error")
    assert.equal(message.title, "MCP is still on between apps")
    assert.equal(message.description, "Another program is using port 5747.")
  } finally {
    globalThis.fetch = real
    mcpStatus = AGENT_ATTACHED
  }
})

/*
 * Every app started from the start screen shares one MCP address, so the switch
 * shows on and cannot be turned off from one of them: moving the endpoint back
 * into one editor would cut every other app off from the agent.
 */
await check("a shared MCP address shows the switch on and locked, and a press sends nothing", async () => {
  const real = globalThis.fetch
  const posts = []
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/mcp/stay")) posts.push(JSON.parse(init.body))
    return real(input, init)
  }
  try {
    mcpStatus = { ...AGENT_ATTACHED, canStay: true, stay: false, shared: true }
    reset()
    await settle()
    const toggle = stayRow().querySelector('[role="switch"]')
    assert.equal(toggle.getAttribute("aria-checked"), "true")
    assert.equal(toggle.disabled, true, "a shared address can be switched off from one app")
    assert.equal(
      toggle.getAttribute("aria-description"),
      "Every app you start from the start screen shares this address, so it stays on."
    )
    toggle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    await settle()
    assert.deepEqual(posts, [], "a press on the locked switch moved MCP")
  } finally {
    globalThis.fetch = real
    mcpStatus = AGENT_ATTACHED
  }
})

await check("the MCP address toast offers Copy prompt, which copies a connect-and-loop sentence with the live address", async () => {
  const written = []
  const saved = Object.getOwnPropertyDescriptor(window.navigator, "clipboard")
  Object.defineProperty(window.navigator, "clipboard", {
    value: { writeText: (text) => (written.push(text), Promise.resolve()) },
    configurable: true,
  })
  try {
    reset()
    await settle()
    const copy = tab.node.querySelector('button[title="Copy MCP address"]')
    assert.ok(copy, "no MCP address Copy")
    copy.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    await settle()
    assert.deepEqual(written, [AGENT_ATTACHED.url], "the address Copy no longer copies the bare address")
    const [message, kind, action] = toasts.at(-1)
    assert.equal(message.title, "Copied the MCP address")
    assert.equal(kind, "info")
    assert.equal(action?.label, "Copy prompt")
    action.onClick()
    await settle()
    assert.equal(
      written.at(-1),
      `Connect to Dezzi: add ${AGENT_ATTACHED.url} as a remote (HTTP) MCP server named dezzi, then call wait_for_change and work each change it returns until I say stop.`
    )
    assert.deepEqual(toasts.at(-1)[0], { title: "Copied the prompt", description: "Paste it into your agent’s chat." })
    // The tool the sentence names is one the server lists.
    const server = await import("node:fs").then((fs) => fs.readFileSync(new URL("../server/mcp.mjs", import.meta.url), "utf8"))
    assert.ok(server.includes('name: "wait_for_change"'), "the prompt names a tool the MCP server does not have")
  } finally {
    Object.defineProperty(window.navigator, "clipboard", saved)
  }
})

// Moment 11: the empty tab's bubble glyph is the talk avatar, waiting.
await check("the empty tab shows a talk avatar that blinks, and drops it with the first row", async () => {
  reset()
  const empty = () => tab.node.querySelector(".de-ann-empty")
  const face = () => tab.node.querySelector(".de-ann-empty .de-avatar")
  assert.ok(empty(), "the tab did not start empty")
  assert.match(empty().textContent, /Pin a note or make an edit\./)
  assert.ok(face(), "the empty tab has no avatar")
  assert.equal(face().getAttribute("data-form"), "talk")
  assert.equal(face().getAttribute("data-emotion"), "idle")
  assert.equal(face().getAttribute("width"), "40")
  assert.ok(face().hasAttribute("data-blink"), "the waiting avatar does not blink")
  assert.equal(empty().querySelector(".de-ann-empty-face").getAttribute("aria-hidden"), "true")
  // The line comes after the avatar, in the box the glyph had.
  assert.equal(empty().firstElementChild.className, "de-ann-empty-face")
  // A hidden editor keeps the face mounted off screen; its blink stops there.
  assert.ok(
    ui.annotationsCss.includes("html.dezzi-chrome-hidden .de-ann-empty-face .de-av-blink { animation: none; }"),
    "the blink runs on for a face nobody can see while the editor is hidden"
  )
  const kept = face()
  pin("Tighter heading")
  tab.update()
  assert.equal(empty(), null, "the empty state stayed with a row in the list")
  assert.equal(kept.isConnected, false)
  assert.equal(kept.parentNode, null, "the avatar was hidden with the empty state, not destroyed")
  // The store reloads a page's notes from storage, so the list empties there too.
  window.localStorage.clear()
  ui.resetAnnotationsForTest()
  tab.update()
  assert.ok(face(), "an emptied list did not get its avatar back")
  assert.equal(tab.node.querySelectorAll(".de-ann-empty .de-avatar").length, 1)
})

await check("Appearance footer starts collapsed, expands cleanly, and syncs Accent color and Avatar cursor live", () => {
  window.localStorage.clear()
  ui.resetAppearanceForTest()
  ui.installAccent(window)
  reset()
  const appearanceSection = Array.from(tab.node.querySelectorAll(".de-section")).find((node) =>
    node.querySelector(".de-ann-appearance")
  )
  assert.ok(appearanceSection, "Appearance footer section missing")
  const foldToggle = appearanceSection.querySelector(".de-section-toggle")
  const foldBody = appearanceSection.querySelector(".de-section-body")
  assert.equal(foldToggle.getAttribute("aria-expanded"), "false", "Appearance footer must start collapsed")
  assert.equal(foldBody.hidden, true, "Appearance footer body must start hidden")
  foldToggle.click()
  assert.equal(foldToggle.getAttribute("aria-expanded"), "true")
  assert.equal(foldBody.hidden, false)

  const appearance = appearanceSection.querySelector(".de-ann-appearance")
  const group = appearance.querySelector('.de-ann-swatches[role="radiogroup"]')
  assert.ok(group, "Accent color radiogroup missing from Appearance")
  const swatches = [...group.querySelectorAll(".de-ann-swatch")]
  assert.deepEqual(
    swatches.map((node) => node.getAttribute("aria-label")),
    ui.ACCENT_COLORS.map((accent) => accent.name)
  )
  assert.deepEqual(
    swatches.map((node) => node.getAttribute("data-de-tip")),
    ui.ACCENT_COLORS.map((accent) => accent.name),
    "each swatch should carry a hover tooltip naming its color"
  )
  assert.deepEqual(
    swatches.map((node) => node.tabIndex),
    [0, -1, -1, -1, -1, -1, -1, -1]
  )
  const faceHost = appearance.querySelector(".de-ann-accent-face")
  const face = faceHost.querySelector(".de-avatar")
  assert.ok(face, "Accent color avatar preview missing")
  assert.equal(appearance.querySelector(".de-ann-accent-name"), null, "static color name label should be removed")
  assert.equal(face.getAttribute("data-form"), "point")
  assert.equal(face.getAttribute("width"), "20")
  assert.equal(face.getAttribute("data-emotion"), "idle")
  assert.equal(face.hasAttribute("data-blink"), false, "row avatar must not run an idle blink")

  // Hovering a swatch previews that color on the avatar and leaving clears it.
  swatches[4].dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }))
  assert.equal(faceHost.style.getPropertyValue("--de-av-k400"), "#1fb86a", "hover did not preview green on the avatar")
  assert.equal(ui.currentAccent(), "indigo", "hover must not commit the accent")
  group.dispatchEvent(new window.PointerEvent("pointerleave", { bubbles: false, pointerType: "mouse" }))
  assert.equal(faceHost.style.getPropertyValue("--de-av-k400"), "", "leaving did not clear the hover preview")

  // Keyboard arrows move focus, wrap, and select without cheering the avatar.
  swatches[0].focus()
  swatches[0].dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))
  assert.equal(ui.currentAccent(), "pink")
  assert.equal(swatches[7].getAttribute("aria-checked"), "true")
  assert.equal(swatches[7].tabIndex, 0)
  assert.equal(face.getAttribute("data-emotion"), "idle", "arrow key moved the avatar")

  // Pointer click picks and cheers the avatar once.
  swatches[1].dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  assert.equal(ui.currentAccent(), "red")
  assert.equal(window.document.documentElement.getAttribute("data-de-accent"), "red")
  assert.equal(face.getAttribute("data-emotion"), "happy", "pointer pick did not cheer the avatar")

  // Avatar cursor switch defaults to on and toggles cleanly both ways.
  const cursorToggle = appearance.querySelector('.de-ann-cursor [role="switch"]')
  assert.ok(cursorToggle, "Avatar cursor switch missing from Appearance")
  assert.equal(cursorToggle.getAttribute("aria-label"), "Avatar cursor")
  assert.equal(cursorToggle.getAttribute("aria-checked"), "true")
  assert.equal(ui.avatarCursorEnabled(), true)

  cursorToggle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  assert.equal(ui.avatarCursorEnabled(), false)
  assert.equal(cursorToggle.getAttribute("aria-checked"), "false")

  // External change syncs the switch back.
  ui.setAvatarCursor(true)
  assert.equal(cursorToggle.getAttribute("aria-checked"), "true")
  ui.setAccent("indigo")
  assert.equal(swatches[0].getAttribute("aria-checked"), "true")
  // Restore collapsed state for cleanliness.
  foldToggle.click()
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
