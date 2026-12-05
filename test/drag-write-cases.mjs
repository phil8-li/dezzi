/**
 * A drag is an edit, and this is where that is held.
 *
 * Direct manipulation used to end at the screen: `onPointerUp` fired the drag
 * hooks, refreshed the panels and stopped, so the one gesture a visual editor
 * exists for left no trace anywhere else. No history step, so Cmd+Z could not
 * take a move back, and no note, so the Changes tab said there was nothing to
 * hand over. The keyboard nudge — the same movement, one pixel at a time — had
 * both, which is what made the gap a bug rather than a design.
 *
 * The subtle half is the rewind, and most of these cases are about it. The
 * writer reads the element to decide what the change was FROM; by pointerup the
 * element already holds the dragged value, so committing naively records a step
 * from a value to itself: green tests, a no-op undo, and a note that asks an
 * agent to change `translate(50px, 20px)` into `translate(50px, 20px)`. Every
 * assertion on a "from" below is guarding that.
 *
 * Usage: node designlayer/test/drag-write-cases.mjs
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

const dom = new JSDOM('<!doctype html><html><body><main id="app"></main></body></html>', {
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom

// jsdom lays nothing out, and the gesture measures the element once at
// pointerdown. A fixed box is enough: a move reads only the deltas off it, and
// a resize reads the two numbers it grows from.
window.Element.prototype.getBoundingClientRect = function box() {
  return { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50 }
}

// Enough of a matrix to answer "where is this element already translated to?",
// which is the question `readOffset` asks at pointerdown. A constant-zero stub
// would make every gesture start from the origin and quietly hide the case
// these tests care most about — dragging something that had already moved.
globalThis.DOMMatrixReadOnly = class {
  constructor(source = "") {
    const found = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(source)
    this.m41 = found ? Number(found[1]) : 0
    this.m42 = found ? Number(found[2]) : 0
    // And a 2D `matrix(...)`, so a rotated element can be dragged and nudged.
    const matrix = /^matrix\(([^)]*)\)$/.exec(source.trim())
    if (matrix) {
      const [a, b, c, d, e, f] = matrix[1].split(",").map(Number)
      Object.assign(this, { a, b, c, d, m41: e, m42: f, is2D: true })
    }
  }
}

for (const key of [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "SVGElement",
  "SVGSVGElement",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}

/** One bundle: the timeline and the journal are module state to be shared. */
const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { installTransform, translateBy } from "./src/canvas/transform"
      export { editNoteText } from "./src/annotations/edit-words"
      export { createWriter } from "./src/core/writer"
      export * as history from "./src/core/history"
      export { edits, resetJournalForTest } from "./src/annotations/journal"
      export * as store from "./src/core/store"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  logLevel: "silent",
})
const editor = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)
const { history, store } = editor

/** The move notes the agent is told about, oldest first. */
const moves = () => editor.edits().filter((edit) => edit.property === "transform")
/** Every property a release left a note for, in the order it wrote them. */
const noted = () => editor.edits().map((edit) => edit.property)

// The state the gesture reads, and the count of repaints it asked for. The
// canvas lane builds one writer and hands it to every gesture; this is that
// same wiring with the rest of the lane left out.
const state = { tool: "move", interactive: false, selection: [] }
const refreshes = []
const context = {
  getState: () => state,
  // Snapshotted rather than counted: the ordering assertion needs to know what
  // the timeline looked like at the moment the panels were told to repaint.
  refresh: () => refreshes.push({ canUndo: history.canUndo(), notes: editor.edits().length }),
}

editor.installTransform(context, editor.createWriter())

const app = window.document.getElementById("app")
// A handle lives in the editor's chrome, not in the app, and the gesture picks
// a resize purely off this attribute.
const handle = window.document.createElement("div")
handle.dataset.handle = "se"
handle.setAttribute("data-designlayer", "")
window.document.body.append(handle)

function mount(html) {
  app.insertAdjacentHTML("beforeend", html)
  return app.lastElementChild
}

let keys = 0
function selectionFor(element) {
  keys += 1
  return {
    element,
    tagName: element.tagName.toLowerCase(),
    componentName: "Fixture",
    source: { filePath: "src/Fixture.tsx", lineNumber: 4, columnNumber: 2, componentName: "Fixture" },
    key: `fixture-${keys}`,
  }
}

const reset = (...selections) => {
  history.resetHistory()
  editor.resetJournalForTest()
  refreshes.length = 0
  state.selection = selections
}

// A move carries the button that is down, as a real one does: the gesture reads
// a move with no button down as a release the window never heard, and cancels.
const fire = (target, type, init) =>
  target.dispatchEvent(
    new window.PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      ...(type === "pointermove" ? { buttons: 1 } : {}),
      ...init,
    })
  )

/** A whole gesture: press at the first point, move through the rest, release. */
function drag(target, path) {
  fire(target, "pointerdown", { clientX: path[0][0], clientY: path[0][1] })
  for (const [x, y] of path.slice(1)) fire(target, "pointermove", { clientX: x, clientY: y })
  fire(target, "pointerup", {})
}

// ── A move ─────────────────────────────────────────────────────────────────

console.log("\nA move")

check("DW-01 a drag past the threshold reaches the writer", () => {
  const element = mount('<div class="card" style="transform: translate(10px, 20px)">Card</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [40, 0],
    [60, 0],
  ])

  // The screen still shows the drag: the rewind and the re-write happen in the
  // same task, so the element never paints at its pre-gesture position.
  assert.equal(element.style.transform, "translate(70px, 20px)")
  assert.equal(history.canUndo(), true, "the drag left no history step")
  assert.equal(moves().length, 1, "the Changes tab still has nothing to hand over")
})

check("DW-02 one gesture is one step, however many frames it took", () => {
  const element = mount('<div class="card">Card</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [10, 0],
    [20, 0],
    [30, 0],
    [40, 0],
    [50, 0],
  ])

  assert.equal(history.undo(), "Move")
  // Five pointermoves recording five steps is the failure this guards: Cmd+Z
  // would walk the pointer back frame by frame instead of undoing the move.
  assert.equal(history.canUndo(), false, "the gesture recorded one step per frame")
  // And the one step takes the one note with it.
  assert.equal(moves().length, 0, "undo left the move in the notes")
})

check("DW-03 the note says where the drag started, not where it ended", () => {
  const element = mount('<div class="card" style="transform: translate(10px, 20px)">Card</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [40, 0],
  ])

  const [change] = moves()
  assert.equal(change.property, "transform")
  // The whole trap in one line. Committing without rewinding first reads the
  // dragged value as the "before", and this reads `translate(50px, 20px)`.
  assert.equal(change.from, "translate(10px, 20px)")
  assert.equal(change.to, "translate(50px, 20px)")
  assert.equal(change.to, element.style.transform, "the note and the screen disagree")
})

check("DW-3b the vendor's lift never reaches the committed value", () => {
  const element = mount('<div class="card">Card</div>')
  reset(selectionFor(element))
  fire(element, "pointerdown", { clientX: 0, clientY: 0 })
  fire(element, "pointermove", { clientX: 40, clientY: 24 })
  // What the vendored overlay paints over our preview mid-gesture: its own lift
  // scale, plus the computed transform it read when the press began — which for
  // an untransformed element is the identity matrix. Committing the raw inline
  // string writes both of them into the file, which is what a real drag on a
  // real Angular template was measured doing.
  element.style.transform = "translate(40px, 24px) scale(1.02) matrix(1, 0, 0, 1, 0, 0)"
  fire(element, "pointerup", {})

  const [change] = moves()
  assert.equal(change.to, "translate(40px, 24px)", "a transient animation reached the write")
})

check("DW-3c a gesture that ends where it started writes nothing", () => {
  const element = mount('<div class="card">Card</div>')
  reset(selectionFor(element))
  fire(element, "pointerdown", { clientX: 0, clientY: 0 })
  fire(element, "pointermove", { clientX: 40, clientY: 0 })
  // Dragged out and dropped back: the identity matrix the vendor leaves behind
  // must not read as an edit just because the string differs from "".
  element.style.transform = "matrix(1, 0, 0, 1, 0, 0)"
  fire(element, "pointerup", {})

  assert.deepEqual(moves(), [], "an identity transform read as a move")
  assert.equal(history.canUndo(), false)
})

check("DW-04 a press that never crosses the threshold writes nothing", () => {
  const element = mount('<div class="card" style="transform: translate(10px, 20px)">Card</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [2, 1],
  ])

  assert.equal(element.style.transform, "translate(10px, 20px)", "a click nudged the element")
  assert.equal(history.canUndo(), false)
  assert.deepEqual(moves(), [])
  assert.deepEqual(refreshes, [], "a click that moved nothing repainted the panels")
})

check("DW-05 undo puts the element back where the gesture found it", () => {
  const element = mount('<div class="card" style="transform: translate(10px, 20px)">Card</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [40, 30],
  ])
  assert.equal(element.style.transform, "translate(50px, 50px)")

  assert.equal(history.undo(), "Move")
  assert.equal(element.style.transform, "translate(10px, 20px)", "Cmd+Z did not move it back")
  assert.equal(history.redo(), "Move")
  assert.equal(element.style.transform, "translate(50px, 50px)")
})

check("DW-06 a multi-selection drag moves and records every member, as one step", () => {
  const first = mount('<div class="a" style="transform: translate(4px, 0px)">A</div>')
  const second = mount('<div class="b">B</div>')
  reset(selectionFor(first), selectionFor(second))
  // Pressed on one member; the whole set travels with it.
  drag(first, [
    [0, 0],
    [30, 0],
  ])

  assert.equal(first.style.transform, "translate(34px, 0px)")
  assert.equal(second.style.transform, "translate(30px, 0px)")

  const notes = moves()
  assert.equal(notes.length, 2, "only part of the selection reached the writer")
  assert.deepEqual(
    notes.map((change) => change.target.className).sort(),
    ["a", "b"]
  )
  // One step for the whole set, as a multi-delete is: one Cmd+Z takes the
  // whole drag back rather than a fraction of it.
  history.undo()
  assert.equal(history.canUndo(), false, "the drag took more than one step")
  assert.equal(first.style.transform, "translate(4px, 0px)")
  // `none` rather than an empty string: the member that had no inline transform
  // is reverted to its computed one. Visually identical.
  assert.equal(second.style.transform, "none", "the second member never had its move recorded")
})

check("DW-20 pressing any member of a multi-selection carries the whole set", () => {
  const first = mount('<div class="a">A</div>')
  const second = mount('<div class="b">B</div>')
  reset(selectionFor(first), selectionFor(second))
  // Pressed on the second member, not the primary.
  drag(second, [
    [0, 0],
    [25, 0],
  ])
  assert.equal(first.style.transform, "translate(25px, 0px)", "the primary stayed behind")
  assert.equal(second.style.transform, "translate(25px, 0px)")
  assert.equal(moves().length, 2)
})

/*
 * A move press captured `event.target`, often a child (a label <span>, an
 * <svg>) of the selected layer, and the press counted as valid only while that
 * child stayed on the page. An app that swaps the child on press (an :active
 * icon, a pointerdown re-render) then cancelled a drag of a layer that never
 * left. The press now holds the selected layer itself.
 */
check("DW-27 a move press holds the selected layer, so a child the app replaces on press does not cancel the drag", () => {
  const button = mount('<button class="cta"><span class="label">Buy</span></button>')
  const label = button.querySelector(".label")
  reset(selectionFor(button))
  const proto = window.Element.prototype
  const had = Object.getOwnPropertyDescriptor(proto, "setPointerCapture")
  const capturedOn = []
  proto.setPointerCapture = function capture() {
    capturedOn.push(this)
  }
  try {
    fire(label, "pointerdown", { clientX: 0, clientY: 0 })
    assert.deepEqual(capturedOn, [button], "the pointer was captured on the child under it, not the selected layer")
    // The app re-renders its label on press.
    label.replaceWith(Object.assign(window.document.createElement("span"), { className: "label", textContent: "Buy" }))
    fire(button, "pointermove", { clientX: 25, clientY: 0 })
    fire(button, "pointerup", {})
    assert.equal(button.style.transform, "translate(25px, 0px)", "the drag was cancelled when the child left")
    assert.equal(moves().length, 1)
  } finally {
    if (had) Object.defineProperty(proto, "setPointerCapture", had)
    else delete proto.setPointerCapture
  }
})

// ── Every way a drag ends early writes nothing ─────────────────────────────

console.log("\nA drag ended early")

/** Presses the element and drags it 20px, leaving the button down. */
function midDrag(element) {
  fire(element, "pointerdown", { clientX: 0, clientY: 0 })
  fire(element, "pointermove", { clientX: 20, clientY: 0 })
  assert.equal(element.style.transform, "translate(30px, 20px)", "the drag never started")
}

/** Nothing written, the preview back where it was, transitions back on. */
function untouched(element) {
  assert.equal(element.style.transform, "translate(10px, 20px)")
  assert.equal(element.style.transition, "")
  assert.equal(history.canUndo(), false, "a cancelled drag left an undo step")
  assert.equal(moves().length, 0, "a cancelled drag left a note")
  assert.equal(refreshes.length, 0)
}

const card = () => mount('<div class="card" style="transform: translate(10px, 20px)">Card</div>')

check("DW-21 Escape mid-drag puts the element back and writes nothing", () => {
  const element = card()
  reset(selectionFor(element))
  midDrag(element)
  const escape = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  window.document.body.dispatchEvent(escape)
  assert.equal(escape.defaultPrevented, true, "Escape was not spent, so the shell would also collapse")
  untouched(element)
  // The release that follows is not a second chance to commit.
  fire(element, "pointermove", { clientX: 40, clientY: 0 })
  fire(element, "pointerup", {})
  untouched(element)
})

check("DW-22 a deselect mid-drag cancels it instead of committing on release", () => {
  const element = card()
  reset(selectionFor(element))
  midDrag(element)
  state.selection = []
  fire(element, "pointermove", { clientX: 40, clientY: 0 })
  fire(element, "pointerup", {})
  untouched(element)
})

check("DW-23 the editor standing down mid-drag cancels it", () => {
  const element = card()
  reset(selectionFor(element))
  midDrag(element)
  try {
    store.setMode("interactive")
    untouched(element)
    fire(element, "pointerup", {})
    untouched(element)
  } finally {
    store.setMode("inspecting")
  }
})

check("DW-24 a move with no button down is a lost release: cancelled, and the next press starts clean", () => {
  const element = card()
  const other = mount('<div class="other">Other</div>')
  reset(selectionFor(element))
  midDrag(element)
  fire(element, "pointermove", { clientX: 60, clientY: 0, buttons: 0 })
  untouched(element)
  state.selection = [selectionFor(other)]
  fire(other, "pointerdown", { clientX: 0, clientY: 0 })
  fire(other, "pointerup", {})
  untouched(element)
})

check("DW-25 a target that leaves the page mid-drag is not committed", () => {
  const element = card()
  reset(selectionFor(element))
  midDrag(element)
  element.remove()
  fire(window.document.body, "pointermove", { clientX: 40, clientY: 0 })
  fire(window.document.body, "pointerup", {})
  assert.equal(history.canUndo(), false)
  assert.equal(moves().length, 0, "a note was filed for an element that is gone")
})

check("DW-26 a lost pointer capture and a lost window focus each cancel", () => {
  for (const end of [
    (element) => element.dispatchEvent(new window.PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 })),
    () => window.dispatchEvent(new window.Event("blur")),
  ]) {
    const element = card()
    reset(selectionFor(element))
    midDrag(element)
    end(element)
    untouched(element)
    fire(element, "pointerup", {})
    untouched(element)
  }
})

// ── A resize ───────────────────────────────────────────────────────────────

console.log("\nA resize")

check("DW-07 a resize notes width and height for the agent", () => {
  const element = mount('<div class="panel" style="width: 100px; height: 50px">Panel</div>')
  reset(selectionFor(element))
  // The gesture grows the element's own width and height by the handle's
  // travel; here they match the 100×50 box, as on a border-box element.
  drag(handle, [
    [0, 0],
    [40, 20],
  ])

  assert.equal(element.style.width, "140px")
  assert.equal(element.style.height, "70px")
  assert.deepEqual(noted(), ["width", "height"])
  assert.deepEqual(editor.edits().map((edit) => edit.to), ["140px", "70px"])
  assert.deepEqual(moves(), [])
})

check("DW-08 a resize undoes to the inline strings it started from", () => {
  const element = mount('<div class="panel" style="width: 80px; height: 40px">Panel</div>')
  reset(selectionFor(element))
  drag(handle, [
    [0, 0],
    [40, 20],
  ])

  assert.equal(history.undo(), "Resize")
  // `80px`, not `140px`. Without the rewind the writer reads the dragged size
  // as the "before" and undo is a no-op that still looks like a step.
  assert.equal(element.style.width, "80px")
  assert.equal(element.style.height, "40px")
  assert.equal(history.canUndo(), false, "one resize left more than one step")
})

/*
 * A side handle drags one axis. It used to write both, which pinned a text
 * card's content-driven height into source on a width-only drag.
 */
check("DW-10 an east handle writes width and leaves height alone", () => {
  const element = mount('<div class="panel">Panel</div>')
  reset(selectionFor(element))
  handle.dataset.handle = "e"
  try {
    drag(handle, [
      [0, 0],
      [20, 30],
    ])
  } finally {
    handle.dataset.handle = "se"
  }
  assert.equal(element.style.width, "120px")
  assert.equal(element.style.height, "", "the height was pinned by a width-only drag")
  assert.deepEqual(noted(), ["width"])
})

/*
 * `content-box` with padding: the rect is 100 wide, the element's own width is
 * 80. Writing the rect grew it by the padding on the first 1px of travel.
 */
check("DW-11 a content-box resize grows the element's own width, not its border box", () => {
  const element = mount('<div class="panel" style="width: 80px; height: 30px; box-sizing: content-box; padding: 10px">Panel</div>')
  reset(selectionFor(element))
  drag(handle, [
    [0, 0],
    [40, 20],
  ])
  assert.equal(element.style.width, "120px")
  assert.equal(element.style.height, "50px")
})

/*
 * Moving changes only the translation. A rotated element dragged or nudged
 * used to come back as a bare `translate(...)`, its rotation gone from source.
 */
check("DW-12 a drag keeps the element's rotation", () => {
  const element = mount('<div class="card" style="transform: matrix(0.98, 0.17, -0.17, 0.98, 10, 20)">Card</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [40, 0],
  ])
  assert.equal(element.style.transform, "matrix(0.98, 0.17, -0.17, 0.98, 50, 20)")
  const [change] = moves()
  assert.equal(change.to, "matrix(0.98, 0.17, -0.17, 0.98, 50, 20)", "the rotation was dropped from the write")
})

check("DW-13 translateBy (the arrow-key nudge) keeps rotation too", () => {
  const element = mount('<div class="card" style="transform: matrix(0.98, 0.17, -0.17, 0.98, 10, 20)">Card</div>')
  assert.equal(editor.translateBy(element, 1, 0), "matrix(0.98, 0.17, -0.17, 0.98, 11, 20)")
  const plain = mount('<div class="card" style="transform: translate(10px, 20px)">Card</div>')
  assert.equal(editor.translateBy(plain, 1, 0), "translate(11px, 20px)")
})

/*
 * The browser took the pointer back mid-drag. Nobody released anything, so
 * the preview goes back and nothing reaches source or the timeline.
 */
check("DW-14 pointercancel reverts the preview instead of committing it", () => {
  const element = mount('<div class="card" style="transform: translate(10px, 20px)">Card</div>')
  reset(selectionFor(element))
  fire(element, "pointerdown", { clientX: 0, clientY: 0 })
  fire(element, "pointermove", { clientX: 40, clientY: 0 })
  assert.equal(element.style.transform, "translate(50px, 20px)", "no preview to revert")
  fire(element, "pointercancel", {})
  assert.equal(element.style.transform, "translate(10px, 20px)")
  assert.deepEqual(noted(), [])
  assert.equal(history.canUndo(), false)
})

/*
 * A length alone does not size a flex item: `flex-1` grows it past any width
 * and a basis replaces the width outright, so a resize there moved nothing.
 * The release writes `flex: none` beside the length, Figma's Fixed child.
 */
check("DW-15 a resize on a flex-1 column takes it off its grow", () => {
  const row = mount('<div class="row" style="display: flex"><div class="col" style="flex: 1 1 0%">Column</div></div>')
  const column = row.firstElementChild
  reset(selectionFor(column))
  handle.dataset.handle = "e"
  try {
    drag(handle, [
      [0, 0],
      [20, 0],
    ])
  } finally {
    handle.dataset.handle = "se"
  }
  assert.equal(column.style.width, "120px")
  assert.equal(column.style.flexGrow, "0", "the column still grows past the width it was given")
  assert.deepEqual(noted(), ["width", "flex"])
  assert.equal(history.undo(), "Resize")
  assert.notEqual(column.style.width, "120px")
  assert.equal(column.style.flexGrow, "1", "undo did not give the column its grow back")
})

check("DW-16 a resize stops at the element's max-width, and writes the cap", () => {
  const element = mount('<div class="capped" style="width: 100px; max-width: 130px">Capped</div>')
  reset(selectionFor(element))
  handle.dataset.handle = "e"
  try {
    drag(handle, [
      [0, 0],
      [60, 0],
    ])
  } finally {
    handle.dataset.handle = "se"
  }
  assert.equal(element.style.width, "130px", "the write went past a max-width the layout ignores it beyond")
})

check("DW-17 a west handle at a max-width moves the origin only as far as the width grew", () => {
  const element = mount('<div class="capped" style="width: 100px; max-width: 130px">Capped</div>')
  reset(selectionFor(element))
  handle.dataset.handle = "w"
  try {
    drag(handle, [
      [0, 0],
      [-60, 0],
    ])
  } finally {
    handle.dataset.handle = "se"
  }
  assert.equal(element.style.width, "130px")
  // The east edge stays where it was: 30px of growth, 30px of travel.
  assert.equal(element.style.transform, "translate(-30px, 0px)")
})

check("DW-18 the element's transitions sit the gesture out and come back after", () => {
  const element = mount('<div class="card" style="width: 100px; transition: width 300ms">Card</div>')
  reset(selectionFor(element))
  fire(handle, "pointerdown", { clientX: 0, clientY: 0 })
  fire(handle, "pointermove", { clientX: 30, clientY: 20 })
  assert.equal(element.style.transition, "none", "the tween still runs under the handle")
  fire(handle, "pointerup", {})
  assert.equal(element.style.transition, "width 300ms", "the gesture kept the element's transition")
  assert.equal(element.style.width, "130px")
})

check("DW-19 a resized inline box becomes inline-block, or the length means nothing", () => {
  const span = mount('<p>Some <span class="tag">tag</span> text</p>').querySelector("span")
  reset(selectionFor(span))
  handle.dataset.handle = "e"
  try {
    drag(handle, [
      [0, 0],
      [20, 0],
    ])
  } finally {
    handle.dataset.handle = "se"
  }
  assert.equal(span.style.display, "inline-block")
  assert.equal(span.style.width, "120px")
})

// ── An absolutely positioned element ───────────────────────────────────────

/*
 * Its Position row shows and edits its own offsets, so a move changes those
 * and leaves its transform as it was. It used to write `translate(...)` on top
 * of offsets the row still read: the box moved and the row said `L 40  T 40`.
 * jsdom has no computed style map, so which sides are set is read as Firefox
 * reads it, from the inline value; `position-cases.mjs` covers the map.
 */

console.log("\nAn absolutely positioned element")

/** What a release noted, as `property: from → to`, in the order it wrote them. */
const changes = () => editor.edits().map((edit) => `${edit.property}: ${edit.from} → ${edit.to}`)

check("DW-28 a drag of a box placed by left and top writes left and top, and no transform", () => {
  const element = mount('<div class="badge" style="position: absolute; left: 40px; top: 40px; width: 100px; height: 50px">Badge</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [24, 12],
  ])
  assert.equal(element.style.left, "64px")
  assert.equal(element.style.top, "52px")
  assert.equal(element.style.transform, "", "the move went into a transform the Position row does not read")
  assert.deepEqual(changes(), ["left: 40px → 64px", "top: 40px → 52px"])
  // The words a typed offset gets, so the row and the brief read as the field would.
  assert.equal(editor.editNoteText(editor.edits()[0]), "Change the left offset to 64px (was 40px)")
  assert.equal(history.undo(), "Move")
  assert.equal(history.canUndo(), false)
  assert.equal(element.style.left, "40px")
  assert.equal(element.style.top, "40px")
})

check("DW-29 a box placed by its right side: right goes down as the box goes right", () => {
  const element = mount('<div class="badge" style="position: absolute; right: -8px; top: -8px">New</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [30, 0],
  ])
  assert.equal(element.style.right, "-38px")
  assert.equal(element.style.left, "", "the box took a left offset it is not placed by")
  assert.equal(element.style.transform, "")
  // The axis the drag did not move is not written.
  assert.deepEqual(changes(), ["right: -8px → -38px"])
})

check("DW-30 a box stretched by both sides moves both, so it keeps its size", () => {
  const element = mount('<div class="overlay" style="position: absolute; left: 0px; right: 0px; top: 10px; height: 20px">Overlay</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [20, 5],
  ])
  assert.equal(element.style.left, "20px")
  assert.equal(element.style.right, "-20px")
  assert.equal(element.style.top, "15px")
  assert.equal(element.style.transform, "")
})

/**
 * Runs `fn` with the element's `auto` insets read as Chrome reads them: the
 * used pixels. jsdom reports `auto`, which no move could start from.
 */
function withUsedInsets(element, used, fn) {
  const real = globalThis.getComputedStyle
  globalThis.getComputedStyle = (node, pseudo) => {
    const style = real(node, pseudo)
    if (node !== element) return style
    return new Proxy(style, {
      get(target, key) {
        if (key === "getPropertyValue") {
          return (property) => {
            const value = target.getPropertyValue(property)
            return value === "auto" && used[property] ? used[property] : value
          }
        }
        const value = Reflect.get(target, key)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
  }
  try {
    fn()
  } finally {
    globalThis.getComputedStyle = real
  }
}

check("DW-31 a box with no offsets moves on the side its Position row shows, from its used value", () => {
  // 40×20 in a 300×150 card, 16px from one side and 244px from the other.
  for (const [offsetLeft, expected] of [
    [16, ["left: 16px → 56px", "top: 12px → 22px"]],
    [244, ["right: 16px → -24px", "top: 12px → 22px"]],
  ]) {
    const card = mount('<div class="card" style="position: relative"><div class="tag" style="position: absolute">Tag</div></div>')
    const element = card.firstElementChild
    for (const [key, value] of Object.entries({ offsetParent: card, offsetLeft, offsetTop: 12, offsetWidth: 40, offsetHeight: 20 })) {
      Object.defineProperty(element, key, { configurable: true, value })
    }
    Object.defineProperty(card, "clientWidth", { configurable: true, value: 300 })
    Object.defineProperty(card, "clientHeight", { configurable: true, value: 150 })
    const used = { left: `${offsetLeft}px`, right: `${300 - offsetLeft - 40}px`, top: "12px", bottom: "118px" }
    withUsedInsets(element, used, () => {
      reset(selectionFor(element))
      drag(element, [
        [0, 0],
        [40, 10],
      ])
    })
    assert.deepEqual(changes(), expected)
    assert.equal(element.style.transform, "")
  }
})

check("DW-32 a rotated box keeps its transform and moves by its offsets", () => {
  // A transform's own rotation: the translation a preview adds sits outside the turn.
  const turned = mount('<div class="card" style="position: absolute; left: 10px; top: 20px; transform: matrix(0.98, 0.17, -0.17, 0.98, 0, 0)">Card</div>')
  reset(selectionFor(turned))
  drag(turned, [
    [0, 0],
    [40, 0],
  ])
  assert.equal(turned.style.transform, "matrix(0.98, 0.17, -0.17, 0.98, 0, 0)", "the rotation was rewritten")
  assert.equal(turned.style.left, "50px")
  assert.deepEqual(noted(), ["left"])
})

check("DW-37 a box turned or flipped by its rotate or scale previews a drag with the pointer and lands there", () => {
  // The Rotation row's `rotate` and the flips' `scale` turn a translation inside
  // `transform`. The preview undoes the turn, so it moves with the pointer and
  // the release, which moves the offsets on screen, lands where the last frame was.
  for (const [property, value, preview] of [
    ["rotate", "90deg", "translate(0px, -40px)"],
    ["scale", "-1 1", "translate(-40px, 0px)"],
  ]) {
    const element = mount(`<div class="badge" style="position: absolute; left: 10px; top: 20px; ${property}: ${value}">Badge</div>`)
    reset(selectionFor(element))
    fire(element, "pointerdown", { clientX: 0, clientY: 0 })
    fire(element, "pointermove", { clientX: 40, clientY: 0 })
    assert.equal(element.style.transform, preview, `${property}: the preview went another way than the pointer`)
    fire(element, "pointerup", {})
    assert.equal(element.style.left, "50px", property)
    assert.equal(element.style.top, "20px", property)
    assert.equal(element.style.transform, "", property)
    assert.equal(element.style.getPropertyValue(property), value, `${property} was not kept`)
  }
})

check("DW-33 relative, fixed and sticky boxes still move by translate, as a box in flow does", () => {
  for (const position of ["relative", "fixed", "sticky"]) {
    const element = mount(`<div class="card" style="position: ${position}; left: 10px; top: 4px">Card</div>`)
    reset(selectionFor(element))
    drag(element, [
      [0, 0],
      [30, 0],
    ])
    assert.equal(element.style.transform, "translate(30px, 0px)", position)
    assert.equal(element.style.left, "10px", `${position}: an offset that is not its place was written`)
    assert.deepEqual(noted(), ["transform"], position)
  }
})

check("DW-34 a selection of an absolute box and a card in flow moves each its own way, as one step", () => {
  const badge = mount('<div class="badge" style="position: absolute; left: 40px; top: 8px">New</div>')
  const card = mount('<div class="card">Card</div>')
  reset(selectionFor(badge), selectionFor(card))
  drag(card, [
    [0, 0],
    [25, 0],
  ])
  assert.equal(badge.style.left, "65px")
  assert.equal(badge.style.transform, "")
  assert.equal(card.style.transform, "translate(25px, 0px)")
  assert.deepEqual(noted().sort(), ["left", "transform"])
  assert.equal(history.undo(), "Move")
  assert.equal(history.canUndo(), false, "the drag took more than one step")
  assert.equal(badge.style.left, "40px")
  assert.equal(card.style.transform, "none")
})

check("DW-35 a west resize of an absolute box writes its width and its left offset, one step that undo takes back", () => {
  const element = mount('<div class="panel" style="position: absolute; left: 40px; top: 10px; width: 100px; height: 50px">Panel</div>')
  reset(selectionFor(element))
  handle.dataset.handle = "w"
  try {
    drag(handle, [
      [0, 0],
      [-30, 0],
    ])
  } finally {
    handle.dataset.handle = "se"
  }
  assert.equal(element.style.width, "130px")
  assert.equal(element.style.left, "10px")
  assert.equal(element.style.transform, "", "the origin's shift went into a transform")
  assert.deepEqual(noted(), ["width", "left"])
  assert.equal(history.undo(), "Resize")
  assert.equal(history.canUndo(), false, "the resize took more than one step")
  assert.equal(element.style.width, "100px")
  assert.equal(element.style.left, "40px")
})

check("DW-36 a resize from the far side of a box placed by its end sides keeps those ends still", () => {
  const element = mount('<div class="badge" style="position: absolute; right: 16px; bottom: 8px; width: 100px; height: 50px">New</div>')
  reset(selectionFor(element))
  handle.dataset.handle = "nw"
  try {
    fire(handle, "pointerdown", { clientX: 0, clientY: 0 })
    fire(handle, "pointermove", { clientX: -30, clientY: -20 })
    // Its right and bottom hold it as it grows; a shift on top moved them by the growth.
    assert.equal(element.style.transform, "translate(0px, 0px)", "the preview shifted a box its end sides hold")
    fire(handle, "pointerup", {})
  } finally {
    handle.dataset.handle = "se"
  }
  assert.equal(element.style.width, "130px")
  assert.equal(element.style.height, "70px")
  assert.equal(element.style.right, "16px")
  assert.equal(element.style.bottom, "8px")
  assert.equal(element.style.transform, "")
  assert.deepEqual(noted(), ["width", "height"])
})

/*
 * A box no ancestor holds is laid out against the window, and the root's
 * padding is the editor's insets: its used `left` counts the rulers and the
 * panels, and a `bottom` is measured from the editor window's edge. The used
 * values below are what Chrome reported for such a box with the rulers on
 * (20px each); writing from them handed the agent "Change the left offset to
 * 120px (was 60px)" where the page's own left was 40px.
 */
const WINDOW_USED = { left: "60px", right: "1170px", top: "110px", bottom: "666px" }

check("DW-38 a box with no offsets that the window holds moves by translate, as before offsets were written", () => {
  const element = mount('<div class="loose" style="position: absolute; width: 50px; height: 24px">Loose</div>')
  withUsedInsets(element, WINDOW_USED, () => {
    reset(selectionFor(element))
    drag(element, [
      [0, 0],
      [60, 40],
    ])
  })
  assert.equal(element.style.transform, "translate(60px, 40px)")
  for (const side of ["left", "right", "top", "bottom"]) assert.equal(element.style.getPropertyValue(side), "", `${side} was written from the editor's window`)
  assert.deepEqual(noted(), ["transform"])
  assert.equal(editor.editNoteText(editor.edits()[0]), "Move it 60px right and 40px down")

  // One set side does not make the other axis's number true, so the whole move stays a translate.
  const half = mount('<div class="loose" style="position: absolute; left: 40px; width: 50px">Half</div>')
  withUsedInsets(half, WINDOW_USED, () => {
    reset(selectionFor(half))
    drag(half, [
      [0, 0],
      [10, 30],
    ])
  })
  assert.equal(half.style.transform, "translate(10px, 30px)")
  assert.equal(half.style.left, "40px")
  assert.equal(half.style.top, "")

  // A west resize's origin shift follows the same path.
  const panel = mount('<div class="loose" style="position: absolute; width: 100px; height: 50px">Panel</div>')
  withUsedInsets(panel, WINDOW_USED, () => {
    reset(selectionFor(panel))
    handle.dataset.handle = "w"
    try {
      drag(handle, [
        [0, 0],
        [-30, 0],
      ])
    } finally {
      handle.dataset.handle = "se"
    }
  })
  assert.equal(panel.style.width, "130px")
  assert.equal(panel.style.left, "", "the origin's shift was written as an offset from the editor's window")
  assert.equal(panel.style.transform, "translate(-30px, 0px)")
})

check("DW-39 a box held by a positioned, transformed or filtered ancestor, or a positioned body, still moves by its offsets", () => {
  const used = { left: "16px", right: "244px", top: "12px", bottom: "118px" }
  const holders = [
    ['<div style="position: relative">', null],
    ['<div style="transform: translateX(0px)">', null],
    ['<div style="filter: blur(0px)">', null],
    ["<div>", "relative"],
  ]
  for (const [open, bodyPosition] of holders) {
    const body = window.document.body
    body.style.position = bodyPosition ?? ""
    try {
      const holder = mount(`${open}<div class="tag" style="position: absolute">Tag</div></div>`)
      const element = holder.firstElementChild
      withUsedInsets(element, used, () => {
        reset(selectionFor(element))
        drag(element, [
          [0, 0],
          [40, 10],
        ])
      })
      assert.deepEqual(changes(), ["left: 16px → 56px", "top: 12px → 22px"], open + (bodyPosition ?? ""))
      assert.equal(element.style.transform, "", open)
    } finally {
      body.style.position = ""
    }
  }
})

// ── The order of the release ───────────────────────────────────────────────

console.log("\nThe release")

check("DW-09 the panels repaint after the write, not before it", () => {
  const element = mount('<div class="card">Card</div>')
  reset(selectionFor(element))
  drag(element, [
    [0, 0],
    [40, 0],
  ])

  assert.equal(refreshes.length, 1, "one gesture is one repaint")
  // The Changes tab and the Undo button are drawn from this refresh, so a
  // refresh that runs before the write draws the state the drag replaced.
  assert.equal(refreshes[0].canUndo, true)
  assert.equal(refreshes[0].notes, 1)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
