/**
 * Undo and redo of a step that holds several edits, when some have settled.
 *
 * One undo step can hold several edit records: a gesture that writes two
 * properties, a delete of two layers, an align across two elements. An edit is
 * settled once its landing was checked (`setLanding`) or once it was sent and
 * taken off the list. Undo must leave a settled edit alone (its old value never
 * goes back over code that landed) and still take back the edits that did not
 * land. The journal rows must match the page after each undo and redo.
 *
 * Usage: node test/undo-step-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const dom = new JSDOM(
  '<!doctype html><html><body><main id="app"><div id="a" class="card">A</div><div id="b" class="card">B</div></main></body></html>',
  { pretendToBeVisual: true, url: "http://localhost/" }
)
const { window } = dom
for (const key of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement", "SVGSVGElement", "Event", "CustomEvent", "getComputedStyle"]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createWriter } from "./src/core/writer"
      export * as history from "./src/core/history"
      export { edits, markEditsSent, removeEdit, setLanding, resetJournalForTest } from "./src/annotations/journal"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const editor = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)
const { history } = editor

const writer = editor.createWriter()
const a = window.document.getElementById("a")
const b = window.document.getElementById("b")
const selectionOf = (element) => ({
  element,
  tagName: "div",
  componentName: "Card",
  source: { filePath: "src/App.tsx", lineNumber: 4, columnNumber: 2, componentName: "Card" },
  key: element.id,
})

const reset = () => {
  history.resetHistory()
  editor.resetJournalForTest()
  for (const element of [a, b]) {
    element.setAttribute("style", "opacity: 1; padding-left: 4px")
    element.removeAttribute("data-de-deleted")
  }
}

/** The agent took the edit and the code now gives it. */
const land = (record) => {
  editor.markEditsSent([record.id], new Date().toISOString(), "change-1")
  editor.setLanding(record.id, { kind: "exact", now: record.to })
}

const rows = () => editor.edits().map((record) => `${record.property}:${record.to}`).sort()

const twoProperties = () =>
  writer.applyStyles(
    selectionOf(a),
    [
      { property: "opacity", value: "0.5" },
      { property: "padding-left", value: "24px" },
    ],
    "Set opacity and padding"
  )

console.log("\nA two-edit step with one edit settled")

check("undo takes back the unsettled edit and leaves the landed one", () => {
  reset()
  twoProperties()
  assert.deepEqual(rows(), ["opacity:0.5", "padding-left:24px"])
  land(editor.edits().find((record) => record.property === "opacity"))

  assert.equal(history.undo(), "Set opacity and padding")
  assert.equal(a.style.getPropertyValue("padding-left"), "4px", "the edit that did not land stayed on")
  assert.equal(a.style.getPropertyValue("opacity"), "0.5", "undo wrote the old value over code that landed")
  assert.deepEqual(rows(), ["opacity:0.5"], "the journal does not match the page after undo")
  assert.ok(editor.edits()[0].landing, "the landed row lost its landing")
})

check("redo puts the unsettled edit back, and only it", () => {
  reset()
  twoProperties()
  land(editor.edits().find((record) => record.property === "opacity"))
  history.undo()

  assert.equal(history.redo(), "Set opacity and padding")
  assert.equal(a.style.getPropertyValue("padding-left"), "24px")
  assert.equal(a.style.getPropertyValue("opacity"), "0.5")
  assert.deepEqual(rows(), ["opacity:0.5", "padding-left:24px"], "the journal does not match the page after redo")
  assert.equal(editor.edits().length, 2, "redo duplicated the landed row")

  history.undo()
  assert.equal(a.style.getPropertyValue("padding-left"), "4px", "a second undo did not take it back")
  assert.deepEqual(rows(), ["opacity:0.5"])
})

check("a delete of two layers, one landed: undo brings back the other", () => {
  reset()
  writer.applyDelete([selectionOf(a), selectionOf(b)])
  assert.equal(editor.edits().length, 2)
  land(editor.edits().find((record) => record.target?.id === "a"))

  history.undo()
  assert.equal(b.hasAttribute("data-de-deleted"), false, "b is still deleted after undo")
  assert.equal(a.hasAttribute("data-de-deleted"), true, "undo brought back a layer the code removed")
  assert.deepEqual(editor.edits().map((record) => record.target?.id), ["a"])

  history.redo()
  assert.equal(b.hasAttribute("data-de-deleted"), true)
  assert.deepEqual(editor.edits().map((record) => record.target?.id).sort(), ["a", "b"])
})

check("an align across two elements, one sent then withdrawn: undo takes back the other", () => {
  reset()
  writer.applyStylesBatch(
    [
      { selection: selectionOf(a), writes: [{ property: "opacity", value: "0.3" }] },
      { selection: selectionOf(b), writes: [{ property: "opacity", value: "0.3" }] },
    ],
    "Align"
  )
  const first = editor.edits().find((record) => record.target?.id === "a")
  editor.markEditsSent([first.id], new Date().toISOString(), "change-1")
  editor.removeEdit(first.id)

  history.undo()
  assert.equal(b.style.getPropertyValue("opacity"), "1", "the unsettled element was not taken back")
  assert.equal(a.style.getPropertyValue("opacity"), "0.3", "undo wrote over a withdrawn, sent edit")
  assert.deepEqual(editor.edits(), [])
})

console.log("\nAll settled, and none settled")

check("a step whose edits all landed is a no-op that keeps its place", () => {
  reset()
  twoProperties()
  for (const record of editor.edits()) land(record)

  assert.equal(history.undo(), "Set opacity and padding", "the step left the timeline")
  assert.equal(a.style.getPropertyValue("opacity"), "0.5")
  assert.equal(a.style.getPropertyValue("padding-left"), "24px")
  assert.deepEqual(rows(), ["opacity:0.5", "padding-left:24px"])
  assert.equal(history.redo(), "Set opacity and padding")
  assert.deepEqual(rows(), ["opacity:0.5", "padding-left:24px"])
})

check("an earlier step still undoes cleanly after an all-landed step", () => {
  reset()
  writer.applyStyles(selectionOf(b), [{ property: "opacity", value: "0.7" }], "Set b opacity")
  twoProperties()
  for (const record of editor.edits().filter((record) => record.target?.id === "a")) land(record)

  history.undo()
  history.undo()
  assert.equal(b.style.getPropertyValue("opacity"), "1")
  assert.deepEqual(rows(), ["opacity:0.5", "padding-left:24px"], "the earlier undo reverted the landed rows")
})

check("a step with nothing settled undoes and redoes as a whole", () => {
  reset()
  twoProperties()
  history.undo()
  assert.equal(a.style.getPropertyValue("opacity"), "1")
  assert.equal(a.style.getPropertyValue("padding-left"), "4px")
  assert.deepEqual(rows(), [])
  history.redo()
  assert.equal(a.style.getPropertyValue("opacity"), "0.5")
  assert.equal(a.style.getPropertyValue("padding-left"), "24px")
  assert.deepEqual(rows(), ["opacity:0.5", "padding-left:24px"])
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
