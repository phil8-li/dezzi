/**
 * One marker system: every item in the Changes tab has ONE pin on the canvas.
 *
 * Notes and edits share a list, a numbering and an undo timeline, so the pins
 * have to share them too. Five claims, each one a way the canvas and the panel
 * could quietly disagree:
 *
 * 1. A note, then an edit, then a note are pins 1, 2 and 3 — the same numbers
 *    the rows carry — and the edit's pin is a different SHAPE, not only a
 *    different colour.
 * 2. Undoing the edit takes its pin away and renumbers the note after it, so
 *    "fix 2" never names a pin for a change the designer reversed.
 * 3. Two pins on one element do not sit on the same coordinate, where one of
 *    them could not be seen or clicked.
 * 4. An edit's pin selects its element instead of opening a composer.
 * 5. A note pinned through the composer is a step on the single timeline.
 *
 * The harness is `annotation-cases`' canvas harness, cut down: one bundle, so
 * the store, the journal and the history are one set of module state.
 *
 * Usage: node test/unified-marker-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const MARKUP = `<!doctype html><html><body><main id="app">
  <button class="btn" type="button">Save</button>
  <p id="lede" class="lede">Orders and invoices now live in one workspace.</p>
  <span id="tag" class="tag">New</span>
  <nav id="nav"><a id="home" href="#">Home</a><a id="pricing" href="#">Pricing</a></nav>
  <div id="card" style="background:#f4f6f8"><div id="plan">Team</div><div id="price">$12</div></div>
  <button id="cta" type="button" style="line-height:20px;padding:6px 12px">Choose</button>
  <div id="chips"><span id="chipA">A</span><span id="chipB">B</span></div>
  <p id="rtl" dir="rtl" style="direction:rtl">שלום</p>
  <span id="under" class="tag">Under the panel</span>
  <nav id="nav2"><a id="docs" href="#">Docs</a></nav>
  <button id="cancel" type="button">Cancel</button>
  <button id="save" type="button">Save</button>
</main></body></html>`

const dom = new JSDOM(MARKUP, { pretendToBeVisual: true, url: "http://localhost/" })
const { window } = dom

/** The hit stack a gesture sees; jsdom has no `elementsFromPoint` of its own. */
window.document.elementsFromPoint = () => window.__stack ?? []

/**
 * Every element at its own corner, so pins on different elements cannot share
 * a coordinate by accident and the collision case measures the fan-out alone.
 */
const CORNERS = new Map()
/** Elements that are not 120 by 40. */
const SIZES = new Map()
window.Element.prototype.getBoundingClientRect = function box() {
  const [left, top] = CORNERS.get(this) ?? [0, 0]
  const [width, height] = SIZES.get(this) ?? [120, 40]
  return { x: left, y: top, left, top, right: left + width, bottom: top + height, width, height }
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
  "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
// A frame is a macrotask here, so a settle is a known number of ticks.
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
window.requestAnimationFrame = globalThis.requestAnimationFrame
window.cancelAnimationFrame = globalThis.cancelAnimationFrame
globalThis.fetch = async () => {
  throw new Error("no server in this harness")
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { installAnnotations } from "./src/annotations/canvas"
      export { addAnnotation, annotations, resetAnnotationsForTest } from "./src/annotations/store"
      export { edits, resetJournalForTest } from "./src/annotations/journal"
      export { pinNote } from "./src/annotations/actions"
      export { outboxNumbers } from "./src/annotations/output"
      export { undo, resetHistory } from "./src/core/history"
      export { createWriter } from "./src/core/writer"
      export { createContext } from "./src/core/context"
      export { getState, setState, elementKey } from "./src/core/store"
      export { annotationsCss } from "./src/core/css/annotations"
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

/**
 * A frozen clock, installed after the build. The outbox orders notes and edits
 * by `createdAt`, and at millisecond resolution two items made in one task tie
 * — a numbering test that cannot fail. `tick()` is how a case says time passed.
 */
const RealDate = Date
let clock = RealDate.parse("2026-03-01T09:00:00.000Z")
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [clock]))
  }
  static now() {
    return clock
  }
}
const tick = (ms = 1000) => {
  clock += ms
}

const settle = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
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

// ── The editor ─────────────────────────────────────────────────────────────

/** Just enough vendor store for the writer to queue a style and undo it. */
const bridge = {
  store: {
    setActiveTool() {},
    onStateChange() {},
    getCanvasTransform: () => ({ x: 0, y: 0, scale: 1 }),
    viewportToPage: (x, y) => ({ x, y }),
    pageToViewport: (x, y) => ({ x, y }),
  },
  elementInfo: () => null,
  async elementSourceAsync() {
    return null
  },
  async discoverFile() {
    return null
  },
  send() {},
  subscribe: () => () => {},
  toast() {},
}

const slots = {
  overlay: window.document.createElement("div"),
  toolbar: window.document.createElement("div"),
  left: window.document.createElement("div"),
  right: window.document.createElement("div"),
}
for (const slot of Object.values(slots)) {
  slot.setAttribute("data-dezzi", "")
  window.document.body.append(slot)
}
const context = editor.createContext(bridge, slots)
editor.installAnnotations(context)
const writer = editor.createWriter(bridge)
const layer = slots.overlay.querySelector(".de-ann-layer")

const $ = (selector) => window.document.querySelector(selector)
const button = $(".btn")
const lede = $("#lede")
const tag = $("#tag")
// Room for two pins left of the lede and the button, none left of the tag:
// a pin sits beside its element, never on it.
CORNERS.set(button, [60, 10])
CORNERS.set(lede, [60, 100])
CORNERS.set(tag, [10, 200])
// Round 6 review M1: two links 8px apart, a price 16px inside a filled card,
// and a 32px button whose label sits in its middle.
const home = $("#home")
const pricing = $("#pricing")
const card = $("#card")
const price = $("#price")
const cta = $("#cta")
CORNERS.set($("#nav"), [300, 300])
SIZES.set($("#nav"), [400, 20])
CORNERS.set(home, [300, 300])
SIZES.set(home, [60, 20])
CORNERS.set(pricing, [368, 300])
SIZES.set(pricing, [60, 20])
CORNERS.set(card, [500, 400])
SIZES.set(card, [160, 120])
CORNERS.set($("#plan"), [516, 400])
SIZES.set($("#plan"), [128, 16])
CORNERS.set(price, [516, 424])
SIZES.set(price, [128, 30])
CORNERS.set(cta, [700, 500])
SIZES.set(cta, [120, 32])
// Round 6 review S3: two chips 4px apart, the second 10px from the right
// panel's edge (1024 - 260 = 764); a right-to-left line; and an element
// that starts under the left panel.
const chipB = $("#chipB")
const rtl = $("#rtl")
const under = $("#under")
CORNERS.set($("#chips"), [690, 700])
SIZES.set($("#chips"), [64, 20])
CORNERS.set($("#chipA"), [690, 700])
SIZES.set($("#chipA"), [30, 20])
CORNERS.set(chipB, [724, 700])
SIZES.set(chipB, [30, 20])
CORNERS.set(rtl, [100, 600])
SIZES.set(rtl, [100, 20])
CORNERS.set(under, [200, 650])
SIZES.set(under, [60, 20])
// Round 6 re-review N3: a 57px Save button 8px right of Cancel, 12px under a
// nav row.
const save = $("#save")
const navRow = { left: 820, top: 560, right: 1000, bottom: 580 }
CORNERS.set($("#nav2"), [820, 560])
SIZES.set($("#nav2"), [180, 20])
CORNERS.set($("#docs"), [820, 560])
SIZES.set($("#docs"), [40, 20])
CORNERS.set($("#cancel"), [820, 592])
SIZES.set($("#cancel"), [60, 32])
CORNERS.set(save, [888, 592])
SIZES.set(save, [57, 32])

function reset() {
  editor.resetAnnotationsForTest()
  editor.resetJournalForTest()
  editor.resetHistory()
  editor.setState({ selection: [], annotating: false })
  window.localStorage.clear()
  // The writer paints inline styles and a reset journal does not take them
  // back: a second "opacity: 0.5" on an element still at 0.5 is no edit at all.
  for (const element of [button, lede, tag]) element.removeAttribute("style")
}

/** The painted pins, in the order the pool drew them. */
const pins = () =>
  Array.from(layer.querySelectorAll(".de-ann-marker")).filter((pin) => pin.style.display !== "none")

/** A note through the real gesture: annotate mode, click, type, Save. */
function noteOn(element, comment) {
  editor.setState({ annotating: true })
  window.__stack = [element]
  const fire = (type) =>
    element.dispatchEvent(
      new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: 30, clientY: 30 })
    )
  fire("pointerdown")
  fire("pointerup")
  const box = window.document.querySelector(".de-ann-composer")
  assert.ok(box, "no composer opened for the note")
  box.querySelector("textarea").value = comment
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent === "Save note")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  editor.setState({ annotating: false })
}

/** An edit through the writer, so it is on the timeline exactly as a control's is. */
function editOn(element, property, value) {
  writer.applyStyles(
    {
      element,
      tagName: element.tagName.toLowerCase(),
      componentName: "Fixture",
      source: null,
      key: editor.elementKey(element, "Fixture", 0),
    },
    [{ property, value }],
    `Set ${property}`
  )
}

console.log("\nOne pin per item, one number per item")

await check("a note, an edit and a note are pins 1, 2, 3, all drawn as notes", async () => {
  reset()
  noteOn(button, "First")
  tick()
  editOn(lede, "opacity", "0.5")
  tick()
  noteOn(tag, "Third")
  await settle()

  const painted = pins()
  assert.deepEqual(painted.map((pin) => pin.textContent), ["1", "2", "3"])
  // An edit is a note the editor wrote, so its pin is the same disc.
  assert.deepEqual(
    painted.map((pin) => pin.classList.contains("de-ann-marker--edit")),
    [false, false, false],
    "an edit's pin still wears a shape of its own"
  )
  assert.deepEqual(painted.map((pin) => pin.dataset.kind), ["note", "edit", "note"])
  // The pin's number IS the row's number: both come from `outboxNumbers`.
  const numbers = editor.outboxNumbers()
  for (const pin of painted) assert.equal(pin.textContent, String(numbers.get(pin.dataset.item)))

  const [, edit] = painted
  assert.equal(edit.dataset.item, editor.edits()[0].id)
  assert.equal(edit.dataset.note, undefined, "an edit's pin claims to be a note")
  assert.match(edit.getAttribute("aria-label"), /^Note 2: (Change the opacity to 50% \(was .+\)|Set the opacity to 50%)$/)
  assert.equal(`Note 2: ${edit.title}`, edit.getAttribute("aria-label"))
  assert.equal(painted[2].getAttribute("aria-label"), "Note 3: Third")
  // Beside the element, on its first line, like a note: one pin and 2px left of it.
  assert.equal(edit.style.left, "36px")
  assert.equal(edit.style.top, "100px")
})

await check("no stylesheet rule gives an edit pin a shape of its own", async () => {
  assert.doesNotMatch(editor.annotationsCss, /\.de-ann-marker--edit/)
})

await check("undoing the edit takes its pin away and renumbers the note after it", async () => {
  reset()
  noteOn(button, "First")
  tick()
  editOn(lede, "opacity", "0.5")
  tick()
  /*
   * The third item goes straight into the store, so it is on the list but NOT
   * on the timeline: the next undo is then the edit's, taken out of the middle
   * of the list, which is the case where a pin after it has to renumber.
   */
  editor.addAnnotation({
    kind: "element",
    comment: "Third",
    url: window.location.href,
    rect: { x: 10, y: 200, width: 120, height: 40 },
    target: null,
    selectedText: null,
    element: tag,
  })
  await settle()
  assert.deepEqual(pins().map((pin) => pin.textContent), ["1", "2", "3"])

  assert.equal(editor.undo(), "Set opacity")
  await settle()
  assert.deepEqual(editor.edits(), [], "the undo never reached the journal")
  const painted = pins()
  assert.deepEqual(painted.map((pin) => pin.textContent), ["1", "2"])
  assert.ok(!painted.some((pin) => pin.classList.contains("de-ann-marker--edit")), "the undone edit kept its pin")
  // Renumbered in place, words unchanged — the accessible name has to follow.
  assert.equal(painted[1].getAttribute("aria-label"), "Note 2: Third")
})

console.log("\nPins that share an anchor")

await check("two pins on one element do not share a coordinate", async () => {
  reset()
  noteOn(lede, "Too faint")
  tick()
  editOn(lede, "opacity", "0.9")
  tick()
  editOn(lede, "margin-top", "8px")
  await settle()

  const painted = pins()
  assert.equal(painted.length, 3)
  const spots = painted.map((pin) => `${pin.style.left},${pin.style.top}`)
  assert.equal(new Set(spots).size, 3, `pins stacked on one another: ${spots.join(" | ")}`)
  // Fanned outward by one pin and a 2px gap, in outbox order, away from the
  // element's text: two fit left of it, the third goes over its top edge
  // (clear of it: nothing sits above the lede in this harness).
  assert.deepEqual(
    painted.map((pin) => `${pin.style.left},${pin.style.top}`),
    ["36px,100px", "12px,100px", "60px,76px"]
  )
})

await check("a pin sits beside its element, so it hides none of its text, and stays in the viewport (round 6, journey a item 2)", async () => {
  reset()
  noteOn(lede, "Room on the left")
  tick()
  noteOn(button, "Top of the page")
  tick()
  noteOn(tag, "At the left edge")
  await settle()
  const [onLede, onButton, onTag] = pins()
  const box = (pin) => {
    const left = Number.parseFloat(pin.style.left)
    const top = Number.parseFloat(pin.style.top)
    return { left, top, right: left + 22, bottom: top + 22 }
  }
  const covers = (pin, [x, y]) => {
    const p = box(pin)
    return p.right > x && p.left < x + 120 && p.bottom > y && p.top < y + 40
  }
  // On the old anchor the pin sat on the element's first letters.
  assert.equal(covers(onLede, [60, 100]), false, `the lede's pin at ${onLede.style.left},${onLede.style.top} covers the lede`)
  assert.deepEqual([box(onLede).left, box(onLede).top], [36, 100], "the pin is not on the lede's first line, 2px left of it")
  // At the top of the page there is still room on the left.
  assert.equal(covers(onButton, [60, 10]), false, "the button's pin covers the button")
  // No room left of the tag (the canvas's edge): its outside top-left
  // corner, never past the canvas edge, and clear of the tag while the
  // space above it is empty.
  assert.deepEqual([box(onTag).left, box(onTag).top], [0, 176], "with no gutter the pin is not on the tag's outside corner")
  assert.equal(covers(onTag, [10, 200]), false, "the tag's pin covers the tag")
  for (const pin of [onLede, onButton, onTag]) {
    const { left, top } = box(pin)
    assert.ok(left >= 0 && top >= 0, `a pin at ${left},${top} is outside the viewport`)
  }
})

await check("a pin never lands on the element to its left: two links 8px apart (round 6 review M1)", async () => {
  reset()
  noteOn(pricing, "Rename this link")
  tick()
  noteOn(pricing, "And bolder")
  tick()
  noteOn(home, "First link")
  await settle()
  const painted = pins()
  const homeBox = { left: 300, right: 360, top: 300, bottom: 320 }
  for (const pin of painted.slice(0, 2)) {
    const left = Number.parseFloat(pin.style.left)
    const top = Number.parseFloat(pin.style.top)
    const overHome = left < homeBox.right && left + 22 > homeBox.left && top < homeBox.bottom && top + 22 > homeBox.top
    assert.equal(overHome, false, `a pin for Pricing at ${left},${top} covers Home`)
  }
  // No clean 24px gutter: Pricing's outside corner, then right along its
  // top; clear of the link, as nothing sits above the nav.
  assert.deepEqual(
    painted.slice(0, 2).map((pin) => `${pin.style.left},${pin.style.top}`),
    ["360px,276px", "384px,276px"]
  )
  // Home has the canvas's room on its left, so its pin is in the gutter, on its line.
  assert.equal(`${painted[2].style.left},${painted[2].style.top}`, "276px,299px")
})

await check("a pin stays inside the filled card its element belongs to (round 6 review M1)", async () => {
  reset()
  noteOn(price, "Bigger price")
  await settle()
  const [pin] = pins()
  const left = Number.parseFloat(pin.style.left)
  assert.ok(left >= 500, `the price's pin at ${left} crosses the card's edge at 500`)
  // 16px of padding is no 24px gutter, and the plan name sits 8px above:
  // the corner, no further up onto "Team", moved left into the 16px it has,
  // so it covers 6px of "$", not half a disc (round 6 re-review N4).
  assert.equal(`${pin.style.left},${pin.style.top}`, "500px,413px")
  assert.ok(left + 22 - 516 <= 6, `the price's pin covers ${left + 22 - 516}px of its first glyph`)
})

await check("a third pin on a narrow button under a nav goes on along its top, not up onto the nav (round 6 re-review N3)", async () => {
  reset()
  for (const words of ["One", "Two", "Three", "Four"]) {
    noteOn(save, words)
    tick()
  }
  await settle()
  const painted = pins()
  const where = (pin) => [Number.parseFloat(pin.style.left), Number.parseFloat(pin.style.top)]
  assert.equal(painted.length, 4)
  const cancelBox = { left: 820, top: 592, right: 880, bottom: 624 }
  const covers = (box, [left, top]) => left < box.right && left + 22 > box.left && top < box.bottom && top + 22 > box.top
  for (const pin of painted) {
    const at = where(pin)
    assert.equal(covers(navRow, at), false, `a pin for Save at ${at} sits on the nav above it`)
    assert.equal(covers(cancelBox, at), false, `a pin for Save at ${at} sits on Cancel`)
  }
  assert.equal(new Set(painted.map((pin) => where(pin).join())).size, 4, "pins share a spot")
  // Two fit along Save's top; the third and fourth go on to its right.
  assert.deepEqual(painted.map((pin) => where(pin).join()), ["880,580", "904,580", "928,580", "952,580"])
})

await check("a pin sits on the middle of its element's first line (round 6 review m6)", async () => {
  reset()
  noteOn(cta, "Shorter label")
  await settle()
  const [pin] = pins()
  // A 32px button centres its 20px label: the pin's middle on the label's, at 516.
  assert.equal(Number.parseFloat(pin.style.top) + 11, 516, `the pin's middle is at ${Number.parseFloat(pin.style.top) + 11}, not the label's 516`)
})

/** Lays the docked panels' edges on the page as the shell does. */
function panels(left, right) {
  window.document.documentElement.style.setProperty("--de-left", `${left}px`)
  window.document.documentElement.style.setProperty("--de-right", `${right}px`)
}
const spot = (pin) => [Number.parseFloat(pin.style.left), Number.parseFloat(pin.style.top)]

await check("a pin never slides under the left panel, even when its element starts under it (round 6 review S3)", async () => {
  reset()
  panels(240, 0)
  try {
    noteOn(under, "Under the panel")
    tick()
    noteOn(under, "Again")
    await settle()
    const painted = pins()
    assert.equal(painted.length, 2)
    for (const pin of painted) assert.ok(spot(pin)[0] >= 240, `a pin at x ${spot(pin)[0]} sits under the left panel, which ends at 240`)
    assert.equal(new Set(painted.map((pin) => spot(pin).join())).size, 2, "the two pins share a spot")
  } finally {
    panels(0, 0)
  }
})

await check("four pins on an element by the right panel wrap, and none crosses its edge (round 6 review S3)", async () => {
  reset()
  panels(0, 260)
  try {
    for (const words of ["One", "Two", "Three", "Four"]) {
      noteOn(chipB, words)
      tick()
    }
    await settle()
    const painted = pins()
    assert.equal(painted.length, 4)
    for (const pin of painted) {
      const [left, top] = spot(pin)
      assert.ok(left + 22 <= 764, `a pin at x ${left} runs under the right panel, which starts at 764`)
      assert.ok(left >= 720, `a pin at x ${left} sits on the chip to the left, which ends at 720`)
      assert.ok(top >= 0, `a pin at y ${top} left the canvas`)
    }
    assert.equal(new Set(painted.map((pin) => spot(pin).join())).size, 4, "pins share a spot")
  } finally {
    panels(0, 0)
  }
})

await check("in right-to-left text the pin sits right of the element, where its line starts (round 6 review S3)", async () => {
  reset()
  noteOn(rtl, "Mirror me")
  await settle()
  const [pin] = pins()
  // 2px off the right edge at 200, on the first line (a 20px line's middle at 610).
  assert.deepEqual(spot(pin), [202, 599], "the pin is not in the right-hand gutter of a right-to-left line")
})

console.log("\nWhat a pin does")

await check("clicking an edit pin selects its element and opens no composer", async () => {
  reset()
  editOn(lede, "opacity", "0.5")
  await settle()
  const [pin] = pins()
  assert.equal(pin?.dataset.kind, "edit", "no edit pin was painted")

  let reached = false
  const hear = () => {
    reached = true
  }
  window.document.body.addEventListener("click", hear)
  pin.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  window.document.body.removeEventListener("click", hear)

  const selection = editor.getState().selection
  assert.equal(selection.length, 1, "the click selected nothing")
  assert.equal(selection[0].element, lede, "the click selected the wrong element")
  assert.equal(window.document.querySelector(".de-ann-composer"), null, "an edit pin opened a composer")
  assert.equal(reached, false, "the click went through the pin to the page")
})

await check("clicking a note pin still reopens its composer", async () => {
  reset()
  noteOn(button, "Reopen me")
  await settle()
  const [pin] = pins()
  pin.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  const box = window.document.querySelector(".de-ann-composer")
  assert.ok(box, "a note pin no longer reopens its composer")
  assert.equal(box.querySelector("textarea").value, "Reopen me")
  box.querySelector("textarea").value = "Rewritten"
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent === "Save note")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  assert.equal(editor.annotations()[0].comment, "Rewritten")
  // The rewrite is a step too.
  editor.undo()
  assert.equal(editor.annotations()[0].comment, "Reopen me", "the rewrite is not on the timeline")
  assert.deepEqual(editor.getState().selection, [], "a note pin selected its element")
})

console.log("\nOne timeline")

await check("a note pinned through the composer is undone by Cmd+Z", async () => {
  reset()
  noteOn(button, "Undo me")
  await settle()
  assert.equal(pins().length, 1)
  assert.equal(editor.undo(), "Pin note")
  await settle()
  assert.deepEqual(editor.annotations(), [], "the note survived an undo")
  assert.equal(pins().length, 0, "the pin survived its note")
})

await check("hover mirroring names an edit pin by the edit's id", async () => {
  reset()
  editOn(lede, "opacity", "0.5")
  await settle()
  const [pin] = pins()
  const heard = []
  const listen = (event) => heard.push(event.detail.id)
  window.addEventListener("dezzi:marker-hover", listen)
  pin.dispatchEvent(new window.PointerEvent("pointerenter"))
  pin.dispatchEvent(new window.PointerEvent("pointerleave"))
  window.removeEventListener("dezzi:marker-hover", listen)
  assert.deepEqual(heard, [editor.edits()[0].id, null])

  // And the panel's hover lights it.
  window.dispatchEvent(
    new window.CustomEvent("dezzi:annotation-hover", { detail: { id: editor.edits()[0].id } })
  )
  await settle()
  assert.ok(pins()[0].classList.contains("de-ann-marker--active"), "the row's hover did not light the edit pin")
})

console.log("\nJumping from an Actions row")

await check("dezzi:annotation-edit scrolls a note into view, opens the composer in-bounds, and follows smooth scroll", async () => {
  reset()
  CORNERS.set(button, [120, 2200])
  const scrollCalls = []
  button.scrollIntoView = (opts) => scrollCalls.push(opts)
  const created = editor.addAnnotation({
    kind: "element",
    comment: "Scroll to me",
    url: window.location.href,
    rect: { x: 120, y: 2200, width: 120, height: 40 },
    target: {
      tagName: "button",
      componentName: null,
      className: "btn",
      id: null,
      selector: "button.btn",
      text: "Save",
      filePath: null,
      lineNumber: null,
      computed: {},
      components: [],
    },
    selectedText: null,
    // Simulate a reloaded note whose live element was dropped before the click.
    element: null,
  })

  window.dispatchEvent(new window.CustomEvent("dezzi:annotation-edit", { detail: { id: created.id } }))
  assert.equal(scrollCalls.length, 1, "clicking the note row did not scroll its element into view")
  assert.deepEqual(scrollCalls[0], { block: "center", inline: "nearest", behavior: "smooth" })

  const box = window.document.querySelector(".de-ann-composer")
  assert.ok(box, "clicking the note row did not open the composer")
  assert.equal(box.querySelector("textarea").value, "Scroll to me")
  const initialTop = Number.parseFloat(box.style.top)
  assert.ok(initialTop >= 8 && initialTop <= window.innerHeight - 8, `initial composer top ${initialTop} escaped viewport`)

  // Simulate smooth scroll finishing with the button centered in the viewport.
  CORNERS.set(button, [120, 360])
  window.dispatchEvent(new window.Event("scroll"))
  await settle()
  window.dispatchEvent(new window.Event("scrollend"))
  await settle()
  assert.equal(Number.parseFloat(box.style.top), 360 + 40 + 8, "composer did not follow the scrolled note")

  // Close composer so follow listeners detach cleanly.
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent === "Cancel")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  delete button.scrollIntoView
  CORNERS.set(button, [100, 100])
})

await check("dezzi:annotation-edit aligns tall containers to their top and scrolls stored rects when no element exists", async () => {
  reset()
  SIZES.set(lede, [240, 700])
  CORNERS.set(lede, [100, 1600])
  const tallCalls = []
  lede.scrollIntoView = (opts) => tallCalls.push(opts)
  const tall = editor.addAnnotation({
    kind: "element",
    comment: "Tall section note",
    url: window.location.href,
    rect: { x: 100, y: 1600, width: 240, height: 700 },
    target: null,
    selectedText: null,
    element: lede,
  })
  window.dispatchEvent(new window.CustomEvent("dezzi:annotation-edit", { detail: { id: tall.id } }))
  assert.equal(tallCalls.length, 1)
  assert.equal(tallCalls[0].block, "start", "a container taller than 75% of the viewport should align to its top")

  const winScrolls = []
  const origScrollTo = window.scrollTo
  window.scrollTo = (opts) => winScrolls.push(opts)
  const region = editor.addAnnotation({
    kind: "region",
    comment: "Region note",
    url: window.location.href,
    rect: { x: 80, y: 2000, width: 100, height: 40 },
    target: null,
    selectedText: null,
    element: null,
  })
  window.dispatchEvent(new window.CustomEvent("dezzi:annotation-edit", { detail: { id: region.id } }))
  assert.equal(winScrolls.length, 1, "a region note did not scroll window to its stored rect")
  assert.ok(winScrolls[0].top > 1500, `expected centered window scroll top > 1500, got ${winScrolls[0].top}`)
  assert.equal(window.document.querySelector(".de-ann-composer textarea").value, "Region note")

  window.scrollTo = origScrollTo
  delete lede.scrollIntoView
  SIZES.delete(lede)
  CORNERS.set(lede, [100, 200])
})

await check("dezzi:annotation-focus dismisses any open composer, scrolls to the edit, selects it, and handles missing or deleted elements", async () => {
  reset()
  noteOn(button, "Open before focusing edit")
  await settle()
  window.dispatchEvent(new window.CustomEvent("dezzi:annotation-edit", { detail: { id: editor.annotations()[0].id } }))
  assert.ok(window.document.querySelector(".de-ann-composer"), "precondition: note composer should be open")

  const calls = []
  lede.scrollIntoView = (opts) => calls.push(opts)
  editOn(lede, "opacity", "0.5")
  const editId = editor.edits()[0].id

  window.dispatchEvent(new window.CustomEvent("dezzi:annotation-focus", { detail: { id: editId } }))
  assert.equal(window.document.querySelector(".de-ann-composer"), null, "focusing an edit left the note composer open")
  assert.equal(calls.length, 1, "focusing an edit did not scroll its element into view")
  assert.deepEqual(calls[0], { block: "center", inline: "nearest", behavior: "smooth" })
  assert.equal(editor.getState().selection.length, 1)
  assert.equal(editor.getState().selection[0].element, lede)
  delete lede.scrollIntoView

  // An edit whose element was detached from the page toasts instead of silently failing.
  const toasts = []
  const origToast = bridge.toast
  bridge.toast = (msg, kind) => toasts.push({ msg, kind })
  const ghost = window.document.createElement("div")
  window.document.body.append(ghost)
  editOn(ghost, "opacity", "0.4")
  const ghostEditId = editor.edits()[editor.edits().length - 1].id
  ghost.remove()
  window.dispatchEvent(new window.CustomEvent("dezzi:annotation-focus", { detail: { id: ghostEditId } }))
  assert.equal(toasts.length, 1)
  assert.match(toasts[0].msg, /not on this page/i)
  bridge.toast = origToast
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
