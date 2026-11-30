/**
 * The landing: whether the code now gives what a sent edit's preview showed.
 *
 * `src/annotations/landing.ts` probes every sent, unsettled edit: it takes the
 * writer's preview off, reads what the page gives, and puts the preview back
 * in the same task unless it decided to drop it. These cases stand in for the
 * dev server with a stylesheet (a "hot update" is a new rule), stamp edits as
 * sent directly, set the change's state with the test seam, and call the probe
 * with an explicit clock.
 *
 * Each landing kind is covered: style, drag, text, class, delete, and an
 * element the framework replaced. So is what Cmd+Z does once an edit landed.
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR as PACKAGE } from "./host.mjs"

const dom = new JSDOM(
  '<!doctype html><html><head><style id="code">.card { width: 80px; color: rgb(0, 0, 0); }</style></head><body><main id="app"></main></body></html>',
  { pretendToBeVisual: true, url: "http://localhost/pricing" }
)
const { window } = dom
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement",
  "SVGSVGElement", "Event", "CustomEvent", "MouseEvent", "MutationObserver",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "location",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
globalThis.fetch = async () => {
  throw new Error("no server in this harness")
}
/*
 * Spacing tokens for the Adapted-names-its-token cases: one alone at 24px, two
 * at 32px. Width (every other case here) is no token axis, so they see none.
 */
globalThis.__DESIGNLAYER_CONFIG__ = {
  designSystem: {
    spacing: [
      { id: "space:6", name: "spacing/6", category: "spacing", values: { default: 24 }, cssVar: "--spacing-6" },
      { id: "space:8", name: "spacing/8", category: "spacing", values: { default: 32 }, cssVar: "--spacing-8" },
      { id: "gap:lg", name: "gap/lg", category: "spacing", values: { default: 32 }, cssVar: "--gap-lg" },
    ],
  },
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createWriter } from "./src/core/writer"
      export { edits, markEditsSent, recordEdit, resetJournalForTest } from "./src/annotations/journal"
      export { undo, redo, resetHistory } from "./src/core/history"
      export { elementKey } from "./src/core/store"
      export { itemState, rowFinished, rowView, setChangeStateForTest, resetChangeStatesForTest } from "./src/annotations/change-state"
      export { probeAll, resetLandingForTest, startLanding } from "./src/annotations/landing"
      export { DELETED_ATTRIBUTE } from "./src/core/dom"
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

const bridge = { store: { setActiveTool() {} }, elementInfo: () => null, send() {}, subscribe: () => () => {}, toast() {} }
const writer = ui.createWriter(bridge)
const code = () => window.document.getElementById("code")
const BASE_CODE = ".card { width: 80px; color: rgb(0, 0, 0); }"

function reset() {
  ui.resetChangeStatesForTest()
  ui.resetLandingForTest()
  ui.resetJournalForTest()
  ui.resetHistory()
  code().textContent = BASE_CODE
  window.document.getElementById("app").innerHTML = ""
}

function mount(html) {
  const host = window.document.getElementById("app")
  host.insertAdjacentHTML("beforeend", html)
  return host.lastElementChild
}

function selectionOf(element) {
  return { element, tagName: element.tagName.toLowerCase(), componentName: "Card", source: null, key: ui.elementKey(element, "Card", 0) }
}

/** Every edit stamped into `id`, numbered from one, and the change set to `state`. */
function sendAs(id, state, extra = {}) {
  const list = ui.edits()
  ui.markEditsSent(list.map((edit) => edit.id), "2026-11-25T00:00:00Z", id, new Map(list.map((edit, index) => [edit.id, index + 1])))
  ui.setChangeStateForTest({ id, state, ...extra })
}

const only = () => ({ type: "edit", at: 0, edit: ui.edits()[0] })
const view = () => ui.rowView(only())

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

console.log("\nA style property")

await check("in flight, the probe puts the preview back in the same task and leaves no trace", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  const seen = []
  const observer = new window.MutationObserver((records) => seen.push(...records))
  observer.observe(card, { attributes: true, attributeFilter: ["style"] })
  const before = card.getAttribute("style")
  ui.probeAll(1000)
  const changes = observer.takeRecords()
  observer.disconnect()
  assert.equal(card.getAttribute("style"), before, "the preview did not come back")
  assert.equal(changes.length, 2, "the probe should take the preview off and put it back, nothing else")
  assert.equal(ui.edits()[0].landing, undefined)
  assert.equal(view().word, "Working")
})

await check("in flight, a hot update that gives the preview's value drops the preview and says Done at once", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  ui.probeAll(1000)
  code().textContent = ".card { width: 120px; }"
  ui.probeAll(1500)
  assert.deepEqual(ui.edits()[0].landing, { kind: "exact", changeId: "chg-1" })
  assert.equal(card.style.width, "", "the preview stayed over code that gives the same value")
  assert.equal(ui.itemState(only()), "done", "the row waited for the agent")
  assert.equal(view().word, "Done")
})

await check("landed, then its run stopped: the row says Done, the card says it was before the stop, the tooltip keeps the fact (round 6, journey a item 4; review m3)", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  ui.probeAll(1000)
  code().textContent = ".card { width: 120px; }"
  ui.probeAll(1500)
  ui.setChangeStateForTest({
    id: "chg-1",
    state: "rejected",
    summary: "Stopped.",
    run: { id: "run_1", agentId: "cloudcode", agentName: "CloudCode", state: "stopped", message: "Stopped.", activity: null, startedAt: 1, endedAt: 2, permissions: [], files: ["src/App.jsx"], undo: "ready", undoReason: null },
  })
  const row = view()
  assert.equal(row.word, "Done", "the page shows the edit, so the row is Done")
  // The card says "Changed 1 file before it stopped."; the row does not say it again.
  assert.equal(row.detail, null, "the row repeats the card's fact")
  assert.equal(row.sentence, "Done. CloudCode made this change before it stopped.")
})

await check("done and exact: Done, preview dropped", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "color", value: "rgb(255, 0, 0)" }], "Color")
  code().textContent = ".card { width: 80px; color: rgb(255, 0, 0); }"
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing.kind, "exact")
  assert.equal(card.style.color, "")
})

await check("done with another value: a moment for the hot update, then Adapted and the page's value", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  code().textContent = ".card { width: 96px; }"
  ui.setChangeStateForTest({ id: "chg-1", state: "done", summary: "Used w-24." })
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing, undefined, "classified before the hot update had a moment")
  assert.equal(card.style.width, "120px", "the preview left during the grace")
  assert.equal(view().word, "Working")
  ui.probeAll(6100)
  assert.deepEqual(ui.edits()[0].landing, { kind: "adapted", now: "96px", changeId: "chg-1" })
  assert.equal(card.style.width, "", "the page still shows the preview, not the code")
  assert.deepEqual(view(), {
    state: "adapted",
    word: "Adapted",
    detail: "now 96px",
    sentence: "Adapted. Now 96px. You set 120px. Used w-24.",
  })
})

await check("adapted to a token value: the sentence names that token; with two equal tokens, neither", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "gap", value: "22px" }], "Gap")
  code().textContent = ".card { width: 80px; gap: 24px; }"
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  ui.probeAll(6100)
  assert.equal(ui.edits()[0].landing?.kind, "adapted")
  assert.equal(view().detail, "now 24px (spacing/6)")
  assert.equal(view().sentence, "Adapted. Now 24px (spacing/6). You set 22px.")
  // 32px is spacing/8 and gap/lg: which one the code used cannot be read off
  // the page, so the row keeps today's words.
  reset()
  const other = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(other), [{ property: "gap", value: "30px" }], "Gap")
  code().textContent = ".card { width: 80px; gap: 32px; }"
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  ui.probeAll(6100)
  assert.equal(view().sentence, "Adapted. Now 32px. You set 30px.")
  // No token at the landed value: today's words too.
  reset()
  const plain = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(plain), [{ property: "gap", value: "30px" }], "Gap")
  code().textContent = ".card { width: 80px; gap: 28px; }"
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  ui.probeAll(6100)
  assert.equal(view().sentence, "Adapted. Now 28px. You set 30px.")
})

await check("done with the old value: Not applied, and the page shows the truth", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing.kind, "missing")
  assert.equal(card.style.width, "")
  assert.equal(view().word, "Not applied")
  assert.equal(view().detail, "still 80px")
  assert.equal(view().sentence, "Not applied. The page still shows 80px.")
})

await check("rejected: the preview stays and nothing is probed", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "rejected", { summary: "No token matches 120px." })
  ui.probeAll(1000)
  ui.probeAll(9000)
  assert.equal(ui.edits()[0].landing, undefined)
  assert.equal(card.style.width, "120px")
  assert.equal(view().word, "Rejected")
})

console.log("\nAn element the framework replaced")

await check("found again by its selector and classified from its plain value", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  card.remove()
  code().textContent = ".card { width: 120px; }"
  mount('<div class="card">Pro</div>')
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing?.kind, "exact")
})

await check("not found at all: Done on the agent's word once the moment has passed", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  card.remove()
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  assert.equal(view().word, "Working")
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing.kind, "unchecked")
  assert.equal(view().word, "Done")
})

await check("on another route, a done edit is never probed against that page's elements: Done on the agent's word", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  window.history.pushState({}, "", "/settings")
  try {
    // The other page happens to have an element the selector matches.
    code().textContent = ".card { width: 120px; }"
    ui.setChangeStateForTest({ id: "chg-1", state: "done" })
    ui.probeAll(1000)
    assert.equal(ui.edits()[0].landing, undefined, "another page's element was read as this edit's landing")
    ui.probeAll(6001)
    assert.equal(ui.edits()[0].landing.kind, "unchecked")
    assert.equal(card.style.width, "120px", "the probe touched an element on a page that is not on screen")
  } finally {
    window.history.pushState({}, "", "/pricing")
  }
})

console.log("\nText, class, delete, drag")

await check("text: a re-rendered node with the new words is Done; the old words after done are Not applied", () => {
  reset()
  const label = mount('<p class="price">$12</p>')
  writer.applyText(selectionOf(label), "$15")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  assert.equal(ui.edits()[0].landing, undefined, "the preview IS the text, so a live node cannot tell yet")
  label.remove()
  mount('<p class="price">$15</p>')
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing?.kind, "exact")

  reset()
  const other = mount('<p class="price">$12</p>')
  writer.applyText(selectionOf(other), "$15")
  other.textContent = "$12"
  sendAs("chg-2", "done")
  ui.probeAll(1000)
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing.kind, "missing")
  assert.equal(view().detail, "still “$12”")
})

await check("class: a re-rendered node's class list is compared, in any order", () => {
  reset()
  const button = mount('<button class="btn small">Buy</button>')
  writer.applyClasses(selectionOf(button), { remove: ["small"], add: ["large"] }, "Size")
  button.remove()
  mount('<button class="large btn">Buy</button>')
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing?.kind, "exact")
})

// Review finding M8: the live node shows the preview, so it proved nothing.
await check("text or class on a live node that still shows the preview: Done on the agent's word (unchecked), never exact", () => {
  reset()
  const label = mount('<p class="price">$12</p>')
  writer.applyText(selectionOf(label), "$15")
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing, undefined, "a live node's own preview was read as the code")
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing?.kind, "unchecked")
  assert.equal(view().word, "Done")

  reset()
  const button = mount('<button class="btn small">Buy</button>')
  writer.applyClasses(selectionOf(button), { remove: ["small"], add: ["large"] }, "Size")
  sendAs("chg-2", "done")
  ui.probeAll(1000)
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing?.kind, "unchecked")
})

await check("delete: gone from the document is Done; still there after done is Not applied, and shown again", () => {
  reset()
  const banner = mount('<div class="banner">Sale</div>')
  writer.applyDelete([selectionOf(banner)])
  sendAs("chg-1", "working")
  ui.probeAll(500)
  assert.equal(ui.edits()[0].landing, undefined)
  banner.remove()
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing?.kind, "exact")

  reset()
  const kept = mount('<div class="banner">Sale</div>')
  writer.applyDelete([selectionOf(kept)])
  sendAs("chg-2", "done")
  ui.probeAll(1000)
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing.kind, "missing")
  assert.equal(kept.hasAttribute(ui.DELETED_ATTRIBUTE), false, "the element stayed hidden over code that keeps it")
  assert.equal(view().detail, "still on the page")
})

// Review finding B2: the selector counts siblings, so it names the next item.
await check("delete the 2nd of 3 list items: the code dropping it is Done, though the selector now matches the 3rd", () => {
  reset()
  const list = mount('<ul class="list"><li>One</li><li>Two</li><li>Three</li></ul>')
  const second = list.children[1]
  writer.applyDelete([selectionOf(second)])
  sendAs("chg-1", "working")
  ui.probeAll(500)
  // React drops the item's node; the old 3rd is now the 2nd of its type.
  second.remove()
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing?.kind, "exact")
  assert.equal(view().word, "Done")
})

await check("a style edit on a list item the code replaced is not read off the sibling that took its place", () => {
  reset()
  const list = mount('<ul class="list"><li class="card">One</li><li class="card">Two</li><li class="card">Three</li></ul>')
  writer.applyStyles(selectionOf(list.children[1]), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  list.innerHTML = '<li class="card">One</li><li class="card">Three</li>'
  ui.setChangeStateForTest({ id: "chg-1", state: "done" })
  ui.probeAll(1000)
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing?.kind, "unchecked", "the next item's width was read as this edit's landing")
})

await check("drag: where the box sits in its parent, within 1px", () => {
  reset()
  const host = window.document.getElementById("app")
  const card = mount('<div class="card">Pro</div>')
  // Layout, as far as these cases need it: the code puts the card at `codeX`,
  // and an inline translate moves it from there.
  let codeX = 0
  host.getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500, x: 0, y: 0 })
  card.getBoundingClientRect = () => {
    const shift = /translate\((-?[\d.]+)px/.exec(card.style.transform)
    const left = codeX + (shift ? Number(shift[1]) : 0)
    return { left, top: 0, right: left + 100, bottom: 40, width: 100, height: 40, x: left, y: 0 }
  }
  writer.applyStyles(selectionOf(card), [{ property: "transform", value: "translate(24px, 0px)" }], "Move")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  assert.equal(ui.edits()[0].landing, undefined)
  codeX = 16
  ui.setChangeStateForTest({ id: "chg-1", state: "done" })
  ui.probeAll(1000)
  ui.probeAll(6001)
  assert.deepEqual(ui.edits()[0].landing, { kind: "adapted", now: "translate(16px, 0px)", changeId: "chg-1" })
  assert.equal(card.style.transform, "", "the drag preview stayed on")
  assert.equal(view().detail, "now 16px right")

  reset()
  const again = mount('<div class="card">Pro</div>')
  codeX = 0
  again.getBoundingClientRect = () => {
    const shift = /translate\((-?[\d.]+)px/.exec(again.style.transform)
    const left = codeX + (shift ? Number(shift[1]) : 0)
    return { left, top: 0, right: left + 100, bottom: 40, width: 100, height: 40, x: left, y: 0 }
  }
  writer.applyStyles(selectionOf(again), [{ property: "transform", value: "translate(24px, 0px)" }], "Move")
  sendAs("chg-2", "working")
  ui.probeAll(500)
  codeX = 24.5
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing?.kind, "exact", "a box within a pixel of the preview is where it was put")
})

await check("a move among siblings and a prop have no check: Done on the agent's word, never probed", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.noteReorder(selectionOf(card), "front")
  sendAs("chg-1", "done")
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing, undefined)
  assert.equal(ui.itemState(only()), "done")
})

console.log("\nUndo after a landing")

await check("Cmd+Z after a landing writes nothing over the code, and the row stays as the receipt", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  code().textContent = ".card { width: 120px; }"
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing?.kind, "exact")
  ui.undo()
  assert.equal(card.style.width, "", "undo wrote the old value inline over landed code")
  assert.equal(ui.edits().length, 1, "undo took the landed row away")
  ui.redo()
  assert.equal(card.style.width, "", "redo put the preview back over landed code")
})

await check("a new edit of a landed property is a new row, from what the page gives now", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  code().textContent = ".card { width: 120px; }"
  ui.probeAll(1000)
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "140px" }], "Width")
  const [landed, fresh] = ui.edits()
  assert.equal(landed.landing.kind, "exact")
  assert.equal(fresh.from, "120px", "the new row starts from the code's old value")
  assert.equal(fresh.sentAt, undefined)
})

// Last: these need the probe listening, which reads under each new preview.
console.log("\nA value the code sets inline (review finding B1)")

ui.startLanding()

await check("the code's own inline value, then the agent's same value: never taken off, Done on the agent's word", () => {
  reset()
  const card = mount('<div class="card" style="width: 120px">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "200px" }], "Width")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  // The agent writes style={{ width: 200 }}; React sets the same inline value.
  card.style.width = "200px"
  ui.setChangeStateForTest({ id: "chg-1", state: "done" })
  ui.probeAll(1000)
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing?.kind, "unchecked", "the code's inline value was read as the preview")
  assert.equal(card.style.width, "200px", "the probe deleted the code's value")
  assert.equal(view().word, "Done")
})

await check("the code's own inline value under a preview that matches the stylesheet: not Done before the agent acts", () => {
  reset()
  const card = mount('<div class="card" style="width: 120px">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "80px" }], "Width")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  ui.probeAll(1000)
  assert.equal(ui.edits()[0].landing, undefined, "the stylesheet under the preview was read as the code landing")
  assert.equal(card.style.width, "80px")
  assert.equal(view().word, "Working")
})

await check("the writer records that the code had the value inline, even when it equals the stylesheet's", () => {
  reset()
  // Inline 80px over a stylesheet that also says 80px: the probe's own reading
  // cannot tell these apart (the page gives 80px either way), so only the
  // writer, which saw the inline value before the preview, knows.
  code().textContent = ".card { width: 80px; }"
  const card = mount('<div class="card" style="width: 80px">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "200px" }], "Width")
  assert.equal(ui.edits()[0].fromInline, true, "the writer did not record the inline value it found")
  sendAs("chg-1", "working")
  ui.probeAll(500)
  // The agent writes style={{ width: 200 }}.
  card.style.width = "200px"
  ui.setChangeStateForTest({ id: "chg-1", state: "done" })
  ui.probeAll(1000)
  ui.probeAll(6001)
  assert.equal(ui.edits()[0].landing?.kind, "unchecked", "the code's inline value was read as the preview")
  assert.equal(card.style.width, "200px", "the probe deleted the code's value")
  assert.equal(view().word, "Done")
})

await check("a stylesheet-only element records fromInline false", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  assert.equal(ui.edits()[0].fromInline, false)
})

await check("with the probe listening, a stylesheet-only element still lands as before", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  sendAs("chg-1", "working")
  code().textContent = ".card { width: 120px; }"
  ui.probeAll(1000)
  assert.deepEqual(ui.edits()[0].landing, { kind: "exact", changeId: "chg-1" })
  assert.equal(card.style.width, "")
})

console.log("\nA run that asked (decision set D8)")

await check("while a run's question waits, nothing is probed and the preview stays; the answer's run is read as any run", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  const asked = { id: "run_1", agentId: "cloudcode", agentName: "CloudCode", state: "done", question: "Which width, 120px or the token?", undo: "ready" }
  sendAs("chg-1", "working", { run: asked })
  const seen = []
  const observer = new window.MutationObserver((records) => seen.push(...records))
  observer.observe(card, { attributes: true, attributeFilter: ["style"] })
  ui.probeAll(1000)
  ui.probeAll(7000)
  observer.disconnect()
  assert.equal(seen.length, 0, "the probe touched the preview while the question waited")
  assert.equal(card.style.width, "120px")
  assert.equal(ui.edits()[0].landing, undefined, "a verdict before the answer")
  assert.equal(view().word, "Asking")
  assert.equal(view().sentence, "Asking. CloudCode asks: Which width, 120px or the token? Answer it on the card under the list.")
  // The answer's run ends with the old value: Not applied, read for this run.
  ui.setChangeStateForTest({ id: "chg-1", state: "working", run: { ...asked, id: "run_2", state: "working", question: null } })
  ui.probeAll(8000)
  ui.setChangeStateForTest({ id: "chg-1", state: "done", run: { ...asked, id: "run_2", question: null } })
  ui.probeAll(9000)
  ui.probeAll(15000)
  assert.equal(ui.edits()[0].landing?.kind, "missing")
  assert.equal(view().word, "Not applied")
})

await check("an edit that hot-reloaded before the run asked says Asking, stays on a send, and is read again after the answer's run", () => {
  reset()
  const card = mount('<div class="card">Pro</div>')
  writer.applyStyles(selectionOf(card), [{ property: "width", value: "120px" }], "Width")
  const run = { id: "run_1", agentId: "cloudcode", agentName: "CloudCode", state: "working", question: null, undo: "none" }
  sendAs("chg-1", "working", { run })
  ui.probeAll(1000)
  code().textContent = ".card { width: 120px; }"
  ui.probeAll(1500)
  assert.equal(ui.edits()[0].landing?.kind, "exact", "the hot update did not land")
  const asked = { ...run, state: "done", question: "Should Badge.tsx change too?", undo: "ready" }
  ui.setChangeStateForTest({ id: "chg-1", state: "working", run: asked })
  assert.equal(view().word, "Asking", "a landed row said Done while its run asked")
  assert.equal(ui.rowFinished(only()), false, "a send would clear the row while its run asks")
  ui.probeAll(2000)
  assert.equal(view().word, "Asking")
  assert.equal(ui.rowFinished(only()), false)
  // The answer's run puts the old width back: the page says so at its end.
  ui.setChangeStateForTest({ id: "chg-1", state: "working", run: { ...asked, id: "run_2", state: "working", question: null } })
  ui.probeAll(3000)
  assert.equal(view().word, "Working", "the answer's run was Done before it ended")
  code().textContent = BASE_CODE
  ui.setChangeStateForTest({ id: "chg-1", state: "done", run: { ...asked, id: "run_2", question: null } })
  ui.probeAll(4000)
  ui.probeAll(10000)
  assert.equal(ui.edits()[0].landing?.kind, "missing", "the verdict of the run that asked stuck")
  assert.equal(view().word, "Not applied")
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
