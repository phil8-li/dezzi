/**
 * Drawing in Notes mode: the pen, the stored drawing, the anchor, and the
 * gesture that makes one.
 *
 * A drag in Notes mode draws a stroke (Scootch's pen, `src/annotations/sketch.ts`);
 * strokes add up in one composer; Save files one note of kind `drawing` whose
 * strokes are fractions of the element whose box holds them. A click still
 * pins, a slip is a click, and words selected before the press still make a
 * text note.
 *
 * The annotation suite's stub gives every element the same 120×40 box at 0,0,
 * which cannot tell a section from the button inside it. This suite stubs a
 * page box per element and answers `elementsFromPoint` by hit-testing those
 * boxes, deepest first, so the anchor climb, the composer's place and the pin
 * beside the ink are measured against a page with a shape.
 *
 * Usage: node test/sketch-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { JSDOM, VirtualConsole } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const MARKUP = `<!doctype html><html><body><main id="app">
  <section id="pricing">
    <h2 id="title">Pro</h2>
    <div id="card"><button id="cta" type="button">Start trial</button></div>
    <p id="lede">Orders and invoices in one place.</p>
    <a id="link" href="/next">Next</a>
    <span id="flat"></span>
  </section>
  <section id="plans" aria-label="Plans">
    <h3 id="plan" style="font-size: 24px; line-height: 1.5">Pro plan</h3>
    <p id="after">Everything in Team, plus audit logs.</p>
    <button id="buy" type="button">Buy now</button>
    <div id="gap" aria-label="Hero"></div>
    <p id="long">Invoices, orders and refunds in one place for every team you run.</p>
  </section>
  <section id="words" aria-label="Words">
    <p id="three">Line one of a paragraph that wraps onto three lines, and ends here.</p>
    <div id="tile">Settings<img id="pic" alt=""></div>
    <label id="email">Email <input id="field"></label>
    <h2 id="wide">Pricing</h2>
  </section>
</main></body></html>`

/** An exception thrown inside a handler would otherwise pass in silence. */
const virtualConsole = new VirtualConsole()
virtualConsole.on("jsdomError", (error) => console.log(`  jsdom: ${error.message} ${error.detail?.stack?.split("\n").slice(0, 3).join(" | ") ?? ""}`))
const dom = new JSDOM(MARKUP, { pretendToBeVisual: true, url: "http://localhost/", virtualConsole })
const { window } = dom
const doc = window.document
const $ = (selector) => doc.querySelector(selector)

/** Page boxes, [x, y, width, height]. Anything unlisted has no box and is never hit. */
const PAGE = new Map([
  [doc.body, [0, 0, 1024, 2000]],
  [$("#app"), [0, 0, 1024, 1500]],
  [$("#pricing"), [20, 20, 900, 700]],
  [$("#title"), [40, 40, 300, 40]],
  [$("#card"), [40, 120, 320, 200]],
  [$("#cta"), [60, 240, 120, 40]],
  [$("#lede"), [40, 400, 400, 20]],
  [$("#link"), [500, 40, 60, 20]],
  [$("#flat"), [590, 600, 40, 0.5]],
  // Below the pricing section, for what a drawing marks. The heading is 24px
  // text at a line height of 1.5, so its box is 36px tall, and the paragraph
  // starts where it ends.
  [$("#plans"), [20, 760, 960, 420]],
  [$("#plan"), [40, 780, 300, 36]],
  [$("#after"), [40, 816, 400, 40]],
  [$("#buy"), [60, 900, 120, 40]],
  [$("#gap"), [500, 780, 300, 200]],
  [$("#long"), [40, 1000, 600, 60]],
  // Where an element's box and its own text differ, for "underlines".
  [$("#words"), [20, 1190, 960, 300]],
  [$("#three"), [40, 1200, 300, 72]],
  [$("#tile"), [400, 1200, 200, 160]],
  [$("#pic"), [400, 1224, 200, 96]],
  [$("#email"), [40, 1290, 300, 30]],
  [$("#field"), [90, 1290, 250, 30]],
  [$("#wide"), [40, 1400, 900, 40]],
])
/**
 * The lines of text an element shows itself, [x, y, width, height] on the
 * page, as a browser's Range gives them. An element not listed has one line,
 * its box, which is what the drawing code assumes without layout.
 */
const TEXT = new Map([
  [$("#three"), [[40, 1200, 300, 24], [40, 1224, 300, 24], [40, 1248, 180, 24]]],
  [$("#tile"), [[400, 1200, 70, 20]]],
  [$("#email"), [[40, 1295, 45, 20]]],
  [$("#wide"), [[40, 1400, 300, 40]]],
  [$("#lede"), [[40, 400, 230, 20]]],
])
const scroll = { x: 0, y: 0 }
Object.defineProperty(window, "scrollX", { configurable: true, get: () => scroll.x })
Object.defineProperty(window, "scrollY", { configurable: true, get: () => scroll.y })
const rectOf = (left, top, width, height) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height })
window.Element.prototype.getBoundingClientRect = function box() {
  // The composer is where its own style put it, at a card's size.
  if (this.classList?.contains("de-ann-composer")) {
    return rectOf(Number.parseFloat(this.style.left) || 0, Number.parseFloat(this.style.top) || 0, 320, 120)
  }
  const page = PAGE.get(this)
  if (!page) return rectOf(0, 0, 0, 0)
  return rectOf(page[0] - scroll.x, page[1] - scroll.y, page[2], page[3])
}
const depth = (node) => {
  let n = 0
  for (let at = node; at; at = at.parentElement) n += 1
  return n
}
/** The page's elements under a viewport point, deepest first, unless a case states its own stack. */
doc.elementsFromPoint = (x, y) => {
  if (window.__stack) return window.__stack
  const px = x + scroll.x
  const py = y + scroll.y
  return [...PAGE.entries()]
    .filter(([, [l, t, w, h]]) => px >= l && px <= l + w && py >= t && py <= t + h)
    .map(([node]) => node)
    .sort((a, b) => depth(b) - depth(a))
}
/** jsdom's Range has no layout; a selection's box is its first element's. */
window.Range.prototype.getBoundingClientRect = function box() {
  const node = this.commonAncestorContainer
  const element = node.nodeType === 1 ? node : node.parentElement
  return element.getBoundingClientRect()
}
window.Range.prototype.getClientRects = function lines() {
  const node = this.startContainer
  const element = node.nodeType === 1 ? node : node.parentElement
  const page = TEXT.get(element) ?? (PAGE.has(element) ? [PAGE.get(element)] : [])
  return page.map(([l, t, w, h]) => rectOf(l - scroll.x, t - scroll.y, w, h))
}
globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
  }
}
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement", "SVGSVGElement",
  "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent", "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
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
      export { installAnnotations, notesBusy } from "./src/annotations/canvas"
      export { addAnnotation, annotations, markNotesSent, resetAnnotationsForTest, updateSettings } from "./src/annotations/store"
      export { setNoteMissing, setChangeStateForTest, resetChangeStatesForTest } from "./src/annotations/change-state"
      export { PEN, MAX_STROKES, SKETCH_BYTES, anchorFor, describeStrokes, isSketch, isStrokes, marksLine, packStrokes, penOutline, penWidths, strokePath, simplify, thin } from "./src/annotations/sketch"
      export { elementName } from "./src/annotations/identify"
      export { buildAnnotationBrief, cssPath } from "./src/annotations/output"
      export { undo, redo, resetHistory } from "./src/core/history"
      export { createContext } from "./src/core/context"
      export { getState, setState } from "./src/core/store"
      export { annotationsCss } from "./src/core/css/annotations"
      export { shellCss } from "./src/core/css"
      export { isMac, SHORTCUTS } from "./src/core/keymap"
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
const settle = async (ticks = 3) => {
  for (let i = 0; i < ticks; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

// ── The pen and the stored drawing ─────────────────────────────────────────

console.log("\nThe pen")

/** A loop round a box, as a hand draws it: `n` samples, `ms` apart. */
const loop = (cx, cy, rx, ry, n = 48, ms = 8) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * Math.PI * 2.1
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a), i * ms]
  })
const line = (x0, y0, x1, y1, n = 40, ms = 8) =>
  Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, i * ms])

await check("the pen is Scootch's, its constants as they are, and the file credits it", () => {
  assert.deepEqual(editor.PEN, { size: 4, thinning: 0.65, streamline: 0.6, swell: 0.4, taperIn: 10, taperOut: 30 })
  const source = fs.readFileSync(path.join(PACKAGE_DIR, "src/annotations/sketch.ts"), "utf8")
  const header = source.slice(0, source.indexOf("*/"))
  assert.match(header, /Scootch/)
  assert.match(header, /MIT, Copyright \(c\)[\s*]+2026 Sania Saleh/)
  assert.match(header, /THIRD_PARTY_NOTICES\.md/)
})

await check("one point is a dot, a line is a filled outline that tapers at both ends", () => {
  const dot = editor.penOutline(editor.penWidths([[10, 10, 0]]))
  assert.match(dot, /^M[\d.]+ 10a[\d.]+ [\d.]+ 0 1 0 [\d.]+ 0a/, dot)
  const widths = editor.penWidths(line(0, 0, 200, 0))
  assert.ok(widths.length > 10)
  const mid = widths[Math.floor(widths.length / 2)][2]
  assert.ok(widths[0][2] < mid / 2, `the start does not taper: ${widths[0][2]} vs ${mid}`)
  assert.ok(widths.at(-1)[2] < mid / 2, `the end does not taper: ${widths.at(-1)[2]} vs ${mid}`)
  assert.ok(mid <= 4 * 1.6 && mid > 0.5, `a middle width of ${mid} is not this pen's`)
  const outline = editor.penOutline(widths)
  assert.match(outline, /^M.*Q.*A.*Q.*A.*Z$/, "not a curved closed outline with round ends")
})

await check("speed stands in for pressure, and a pen's own pressure wins over it", () => {
  const slow = editor.penWidths(line(0, 0, 200, 0, 40, 40))
  const fast = editor.penWidths(line(0, 0, 200, 0, 40, 1))
  const middle = (points) => points[Math.floor(points.length / 2)][2]
  assert.ok(middle(slow) > middle(fast) * 1.5, `slow ${middle(slow)} is not wider than fast ${middle(fast)}`)
  const hard = editor.penWidths(line(0, 0, 200, 0, 40, 1).map((s) => [...s, 1]))
  const light = editor.penWidths(line(0, 0, 200, 0, 40, 1).map((s) => [...s, 0.1]))
  assert.ok(middle(hard) > middle(light) * 2, `pressure 1 ${middle(hard)} vs 0.1 ${middle(light)}`)
})

console.log("\nWhat a drawing stores")

const BOX = { x: 20, y: 20, width: 900, height: 700 }

await check("a stored point is [fx, fy, w]: fractions at 3 decimals, the width at 1, no time", () => {
  const [stroke] = editor.packStrokes([loop(120, 260, 90, 50)], BOX)
  assert.ok(stroke.length >= 8 && stroke.length <= 64, `${stroke.length} points`)
  for (const point of stroke) {
    assert.equal(point.length, 3, "a stored point carries more than x, y and width")
    const [fx, fy, w] = point
    assert.equal(fx, Math.round(fx * 1000) / 1000, `fx ${fx}`)
    assert.equal(fy, Math.round(fy * 1000) / 1000, `fy ${fy}`)
    assert.equal(w, Math.round(w * 10) / 10, `w ${w}`)
    assert.ok(w >= 0 && w <= 6.4)
  }
})

await check("a stroke maps back within half a pixel of the pen's own points", () => {
  const raw = loop(300, 300, 120, 80)
  const inked = editor.penWidths(raw)
  const [stroke] = editor.packStrokes([raw], BOX)
  for (const [fx, fy] of stroke) {
    const x = BOX.x + fx * BOX.width
    const y = BOX.y + fy * BOX.height
    // Per axis: a thousandth of a side under 1000px is under a pixel, so
    // rounding moves a point at most half of one.
    const near = Math.min(...inked.map(([px, py]) => Math.max(Math.abs(px - x), Math.abs(py - y))))
    assert.ok(near <= 0.5, `a stored point came back ${near.toFixed(2)}px from the line`)
  }
})

await check("a straight stroke keeps its body: saved, its width is the live line's within half a pixel", () => {
  // 400px, as a quick underline is drawn: the inner points all lie on the
  // chord, so only their widths can keep them.
  const raw = line(40, 40, 440, 40, 200, 4)
  const live = editor.penWidths(raw)
  const [stored] = editor.packStrokes([raw], BOX)
  assert.ok(stored.length <= 24, `a straight line kept ${stored.length} points`)
  const back = stored.map(([fx, fy, w]) => [BOX.x + fx * BOX.width, BOX.y + fy * BOX.height, w])
  const widthAt = (x) => {
    const i = back.findIndex(([px]) => px >= x)
    if (i <= 0) return back[Math.max(0, i)][2]
    const [a, b] = [back[i - 1], back[i]]
    return a[2] + ((b[2] - a[2]) * (x - a[0])) / (b[0] - a[0] || 1)
  }
  const widest = Math.max(...live.map(([, , w]) => w))
  assert.ok(Math.abs(Math.max(...stored.map(([, , w]) => w)) - widest) <= 0.5, `stored widest ${Math.max(...stored.map(([, , w]) => w))} vs live ${widest.toFixed(2)}`)
  for (const [x, , w] of live) assert.ok(Math.abs(widthAt(x) - w) <= 0.5, `at x ${x.toFixed(1)} the saved line is ${widthAt(x).toFixed(2)}px, the live one ${w.toFixed(2)}px`)
  // The path drawn back from it is as wide as the live line in the middle.
  const ys = [...editor.strokePath(stored, BOX.width, BOX.height).matchAll(/[MQLA][^MQLAZ]*/g)].flatMap((part) => part[0].slice(1).trim().split(/[ ]+/).filter((_, i, all) => part[0][0] === "A" ? i === all.length - 1 : i % 2 === 1).map(Number))
  assert.ok(Math.max(...ys) - Math.min(...ys) >= widest - 0.5, `the saved outline is ${(Math.max(...ys) - Math.min(...ys)).toFixed(2)}px tall, the live line ${widest.toFixed(2)}px wide`)
})

await check("a long wobbly stroke keeps at most 64 points", () => {
  const wobble = Array.from({ length: 800 }, (_, i) => [40 + i, 300 + Math.sin(i / 3) * 6, i * 4])
  const [long] = editor.packStrokes([wobble], { x: 0, y: 0, width: 900, height: 700 })
  assert.ok(long.length <= 64, `${long.length} points kept`)
})

await check("twenty long strokes still fit in 8 KB, and the cap is 20", () => {
  assert.equal(editor.MAX_STROKES, 20)
  assert.equal(editor.SKETCH_BYTES, 8192)
  const strokes = Array.from({ length: 20 }, (_, k) =>
    Array.from({ length: 400 }, (_, i) => [40 + i * 2, 60 + k * 30 + Math.sin(i / 2) * 10, i * 4])
  )
  const packed = editor.packStrokes(strokes, BOX)
  assert.equal(packed.length, 20)
  const bytes = JSON.stringify(packed).length
  assert.ok(bytes <= 8192, `${bytes} bytes`)
  assert.ok(packed.every((stroke) => stroke.length >= 2))
})

await check("on an anchor taller than 1000px a fourth decimal keeps a point within a pixel", () => {
  const tall = { x: 0, y: 0, width: 800, height: 5000 }
  const [stroke] = editor.packStrokes([loop(300, 3000, 100, 60)], tall)
  assert.ok(stroke.some(([, fy]) => fy !== Math.round(fy * 1000) / 1000), "the tall side kept 3 decimals (5px steps)")
})

await check("the load guard takes strokes only as arrays of [3 finite numbers]", () => {
  assert.equal(editor.isStrokes([[[0.1, 0.2, 2]]]), true)
  for (const bad of [null, [], [[]], [[[0.1, 0.2]]], [[[0.1, "0.2", 2]]], [[[0.1, null, 2]]], [[[0.1, 0.2, 2, 1]]], "x", [[0.1, 0.2, 2]]]) {
    assert.equal(editor.isStrokes(bad), false, JSON.stringify(bad))
  }
})

// ── The anchor ─────────────────────────────────────────────────────────────

console.log("\nThe anchor")

await check("the anchor climbs from the first point until its box holds the drawing, with 4px slack", () => {
  const cta = $("#cta")
  // Round the button: the card holds it.
  assert.equal(editor.anchorFor(cta, { x: 50, y: 230, width: 140, height: 60 }), $("#card"))
  // Inside the button by 3px over its edge: the slack keeps the button.
  assert.equal(editor.anchorFor(cta, { x: 57, y: 238, width: 125, height: 44 }), cta)
  // Five px over is out: the card.
  assert.equal(editor.anchorFor(cta, { x: 55, y: 240, width: 120, height: 40 }), $("#card"))
  // From the button to the link: the section.
  assert.equal(editor.anchorFor(cta, { x: 60, y: 40, width: 500, height: 240 }), $("#pricing"))
})

await check("the climb stops at body, and an anchor under 1px is body", () => {
  assert.equal(editor.anchorFor($("#cta"), { x: 0, y: 0, width: 1100, height: 2100 }), doc.body)
  assert.equal(editor.anchorFor(null, { x: 10, y: 10, width: 10, height: 10 }), doc.body)
  assert.equal(editor.anchorFor($("#flat"), { x: 600, y: 600, width: 0, height: 0 }), doc.body)
})

// ── The gesture ────────────────────────────────────────────────────────────

const slots = {
  overlay: doc.createElement("div"),
  toolbar: doc.createElement("div"),
  left: doc.createElement("div"),
  right: doc.createElement("div"),
}
for (const slot of Object.values(slots)) {
  slot.setAttribute("data-designlayer", "")
  doc.body.append(slot)
}
const context = editor.createContext(
  { elementInfo: () => null, send() {}, toast() {}, subscribe: () => () => {} },
  slots
)
editor.installAnnotations(context)
const layer = slots.overlay.querySelector(".de-ann-layer")
const heard = []
$("#app").addEventListener("click", () => heard.push("click"))
// jsdom cannot follow a link; the app's own handler is what is listened for.
$("#link").addEventListener("click", (event) => event.preventDefault())

function reset() {
  // A case that failed half way leaves its composer open for the next one.
  if (composer()) window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  editor.resetChangeStatesForTest()
  editor.resetAnnotationsForTest()
  editor.resetHistory()
  window.localStorage.clear()
  window.__stack = undefined
  scroll.x = 0
  scroll.y = 0
  PAGE.set($("#card"), [40, 120, 320, 200])
  editor.updateSettings({ blockPageInteractions: true, hideUntilRestart: false })
  editor.setState({ annotating: true, chromeHidden: false, interactive: false, canvasView: false })
  heard.length = 0
}

const hit = (x, y) => doc.elementsFromPoint(x, y)[0] ?? doc.body
const fire = (target, type, x, y, init = {}) => {
  const event = new window.PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, button: 0, pointerType: "mouse", clientX: x, clientY: y, ...init,
  })
  target.dispatchEvent(event)
  return event
}
/** A press, moves through `points`, a release: the whole hand. `up: false` keeps the button down. */
function draw(points, { up = true, target: at, ...init } = {}) {
  const [x0, y0] = points[0]
  const target = at ?? hit(x0, y0)
  fire(target, "pointerdown", x0, y0, init)
  for (const [x, y] of points.slice(1)) fire(target, "pointermove", x, y, init)
  if (up) fire(target, "pointerup", ...points.at(-1), init)
}
const ring = (cx, cy, rx, ry, n = 32) =>
  Array.from({ length: n + 1 }, (_, i) => [cx + rx * Math.cos((i / n) * Math.PI * 2), cy + ry * Math.sin((i / n) * Math.PI * 2)])
const composer = () => doc.querySelector(".de-ann-composer")
const field = () => composer()?.querySelector("textarea")
const press = (label) =>
  Array.from(composer().querySelectorAll("button"))
    .find((b) => b.textContent === label)
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
const type = (text) => {
  field().value = text
  field().dispatchEvent(new window.Event("input", { bubbles: true }))
}
const key = (target, init) =>
  target.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
const undoKey = () => (editor.isMac() ? { key: "z", code: "KeyZ", metaKey: true } : { key: "z", code: "KeyZ", ctrlKey: true })
const ink = () => layer.querySelector("svg.de-ann-ink")
const groups = () => [...(ink()?.querySelectorAll(":scope > g") ?? [])]
const drawingOf = () => editor.annotations().find((note) => note.kind === "drawing")
const pins = () => [...layer.querySelectorAll(".de-ann-marker")].filter((pin) => pin.style.display !== "none")

/** A loop round the button, then a comment, then Save: one drawing note. */
async function saveDrawing(comment = "Make this the primary one") {
  draw(ring(120, 260, 80, 45))
  type(comment)
  press("Save note")
  await settle()
  return drawingOf()
}

console.log("\nThe gesture (A)")

await check("A1: a press that travels 4px or more draws; one under 4px pins, as a click does", async () => {
  reset()
  draw([[120, 260], [122, 261]])
  assert.ok(composer(), "a short press opened nothing")
  press("Cancel")
  draw(ring(120, 260, 80, 45))
  assert.ok(composer(), "a stroke opened no composer")
  await settle()
  assert.ok(ink(), "a stroke drew no ink")
  assert.equal(layer.querySelector(".de-ann-region"), null, "the dashed box is still drawn")
  type("Make this the primary one")
  press("Save note")
  const notes = editor.annotations()
  assert.equal(notes.length, 1)
  assert.equal(notes[0].kind, "drawing")
})

await check("A1: words selected before the press keep the text path and never draw", async () => {
  reset()
  const lede = $("#lede")
  const range = doc.createRange()
  range.selectNodeContents(lede)
  window.getSelection().removeAllRanges()
  window.getSelection().addRange(range)
  doc.dispatchEvent(new window.Event("selectionchange"))
  draw([[60, 410], [120, 410], [200, 412]])
  assert.equal(doc.documentElement.hasAttribute("data-de-drawing"), false)
  await settle()
  assert.equal(ink(), null, "a drag over selected words drew")
  type("Say who it is for")
  press("Save note")
  const [note] = editor.annotations()
  assert.equal(note.kind, "text")
  assert.match(note.selectedText, /Orders and invoices/)
  window.getSelection().removeAllRanges()
  doc.dispatchEvent(new window.Event("selectionchange"))
})

await check("A2: a first stroke shorter than 16px is a slip: it pins on the element under the press", async () => {
  reset()
  draw([[120, 260], [126, 260], [131, 261]])
  assert.ok(composer(), "the slip opened nothing")
  type("Rename it")
  press("Save note")
  const [note] = editor.annotations()
  assert.equal(note.kind, "element", "a slipped click became a drawing")
  assert.equal(note.element, $("#cta"))
  // 16px and more is a mark.
  draw([[120, 260], [130, 260], [140, 260]])
  assert.ok(composer())
  type("This")
  press("Save note")
  assert.equal(editor.annotations().at(-1).kind, "drawing")
})

await check("A2: a short stroke after the first one is kept as part of the drawing", async () => {
  reset()
  draw(ring(120, 260, 80, 45))
  draw([[300, 100], [306, 100]])
  type("A dot too")
  press("Save note")
  assert.equal(drawingOf().strokes.length, 2)
})

await check("A3: <html> carries data-de-drawing only while a stroke is drawn, and a second pointer is ignored", async () => {
  reset()
  const root = doc.documentElement
  draw([[100, 100], [110, 100], [130, 110]], { up: false })
  assert.equal(root.hasAttribute("data-de-drawing"), true, "no mark while drawing")
  assert.equal(editor.notesBusy(), true, "a stroke in hand is not busy")
  // A second finger: neither its press nor its moves start or bend anything.
  fire(hit(400, 400), "pointerdown", 400, 400, { pointerId: 2 })
  fire(hit(400, 400), "pointermove", 600, 600, { pointerId: 2 })
  fire(hit(400, 400), "pointerup", 600, 600, { pointerId: 2 })
  assert.equal(composer(), null, "a second pointer's release ended the stroke")
  fire(hit(130, 110), "pointerup", 130, 110)
  assert.equal(root.hasAttribute("data-de-drawing"), false, "the mark outlived the release")
  type("x")
  press("Save note")
  assert.ok(drawingOf().rect.x + drawingOf().rect.width < 200, "the second pointer's moves joined the stroke")
  // Cancelled, the mode left, the editor hidden: each takes the mark off.
  draw([[100, 100], [130, 100]], { up: false })
  fire(doc.body, "pointercancel", 130, 100)
  assert.equal(root.hasAttribute("data-de-drawing"), false, "pointercancel left the mark")
  draw([[100, 100], [130, 100]], { up: false })
  editor.setState({ annotating: false })
  await settle()
  assert.equal(root.hasAttribute("data-de-drawing"), false, "leaving the mode left the mark")
  editor.setState({ annotating: true })
  draw([[100, 100], [130, 100]], { up: false })
  editor.setState({ chromeHidden: true })
  await settle()
  assert.equal(root.hasAttribute("data-de-drawing"), false, "hiding the editor left the mark")
  editor.setState({ chromeHidden: false })
  fire(doc.body, "pointerup", 130, 100)
  assert.match(editor.annotationsCss, /html\[data-de-drawing\], html\[data-de-drawing\] \* \{[^}]*user-select: none !important;[^}]*touch-action: none !important;/)
})

await check("A4: samples come from coalesced events, 2px apart, with no cap while drawing", async () => {
  reset()
  const target = hit(100, 100)
  fire(target, "pointerdown", 100, 100)
  fire(target, "pointermove", 110, 100)
  await settle()
  const before = groups().at(-1).querySelector("path").getAttribute("d")
  fire(target, "pointermove", 111, 100.5)
  await settle()
  assert.equal(groups().at(-1).querySelector("path").getAttribute("d"), before, "a sample 1px away was kept")
  // One move event carrying the samples since the last: the corner it went
  // through is in the drawing, though the event itself ends elsewhere.
  const move = new window.PointerEvent("pointermove", { bubbles: true, cancelable: true, pointerId: 1, clientX: 140, clientY: 100 })
  const corner = (x, y) => new window.PointerEvent("pointermove", { pointerId: 1, clientX: x, clientY: y })
  move.getCoalescedEvents = () => [corner(120, 100), corner(130, 300), corner(140, 100)]
  target.dispatchEvent(move)
  // A long tail, far past any 400-point cap, then a last mark down at 900.
  for (let i = 0; i < 600; i += 1) fire(target, "pointermove", 140 + i * 2, 100 + (i % 2) * 3)
  fire(target, "pointermove", 1400, 900)
  fire(target, "pointerup", 1400, 900)
  type("x")
  press("Save note")
  const { rect } = drawingOf()
  assert.ok(rect.y + rect.height >= 299, `the coalesced corner is missing: bottom ${rect.y + rect.height}`)
  assert.ok(rect.y + rect.height >= 899, "the end of a long stroke was cut off")
})

await check("A4: a pen's pressure is recorded and widens its line", async () => {
  reset()
  const path = [[100, 500], [140, 500], [180, 500], [220, 500], [260, 500], [300, 500]]
  draw(path, { pointerType: "pen", pressure: 1 })
  type("hard")
  press("Save note")
  draw(path.map(([x, y]) => [x, y + 100]), { pointerType: "pen", pressure: 0.1 })
  type("light")
  press("Save note")
  const [hard, light] = editor.annotations()
  const widest = (note) => Math.max(...note.strokes[0].map(([, , w]) => w))
  assert.ok(widest(hard) > widest(light) * 2, `pressure 1 drew ${widest(hard)}px, 0.1 drew ${widest(light)}px`)
})

await check("A5: the composer opens under the drawing, and a second stroke moves it there in place", async () => {
  reset()
  draw(ring(120, 260, 80, 45))
  const card = composer()
  assert.equal(card.style.top, `${260 + 45 + 8}px`, "the composer is not 8px under the stroke")
  assert.equal(card.style.left, `${120 - 80}px`)
  type("Make this the primary one")
  card.style.removeProperty("--de-arrive-rise")
  // The arrow to the heading, a stroke lower down so the box grows.
  draw([[200, 380], [260, 240], [320, 100]])
  assert.equal(composer(), card, "a second stroke opened a second composer")
  assert.equal(field().value, "Make this the primary one", "the second stroke lost the text")
  assert.equal(doc.activeElement, field(), "the second stroke took the focus")
  assert.equal(card.style.top, `${380 + 8}px`, "the composer did not move under the new box")
  assert.equal(card.style.getPropertyValue("--de-arrive-rise"), "", "moving it replayed its arrival")
  await settle()
  assert.equal(groups().at(-1).querySelectorAll("path").length, 2)
  press("Cancel")
})

await check("A6: a drag while a note's composer is open discards it and draws", async () => {
  reset()
  draw([[100, 50], [100, 50]])
  assert.ok(composer(), "no element composer to discard")
  type("half a note")
  draw(ring(120, 260, 80, 45))
  assert.equal(field().value, "", "the old composer's text came along")
  type("drawn")
  press("Save note")
  assert.deepEqual(editor.annotations().map((n) => n.kind), ["drawing"], "the element note was saved, or the drawing was not")
})

await check("A7: a press under 4px on the page while a drawing's composer is open does nothing", async () => {
  reset()
  draw(ring(120, 260, 80, 45))
  const card = composer()
  type("keep me")
  draw([[100, 50], [101, 50]])
  assert.equal(composer(), card)
  assert.equal(field().value, "keep me")
  assert.equal(editor.annotations().length, 0)
  press("Cancel")
})

await check("A8: a drawing needs words: an empty Save or Enter keeps it open and files nothing", async () => {
  reset()
  draw(ring(120, 260, 80, 45))
  const card = composer()
  press("Save note")
  assert.equal(composer(), card, "an empty Save closed the drawing")
  key(field(), { key: "Enter" })
  assert.equal(composer(), card, "an empty Enter closed the drawing")
  assert.equal(editor.annotations().length, 0, "an empty drawing was filed")
  type("Words")
  key(field(), { key: "Enter" })
  assert.equal(composer(), null)
  assert.equal(drawingOf().comment, "Words")
})

await check("A9: Escape or Cancel throws the draft away, strokes and words", async () => {
  reset()
  draw(ring(120, 260, 80, 45))
  type("never mind")
  key(window, { key: "Escape" })
  await settle()
  assert.equal(composer(), null)
  assert.equal(editor.annotations().length, 0)
  assert.equal(groups().length, 0, "the draft's ink stayed after Escape")
  draw(ring(120, 260, 80, 45))
  press("Cancel")
  await settle()
  assert.equal(groups().length, 0, "the draft's ink stayed after Cancel")
  // Leaving the mode and hiding the editor do what they do to a composer.
  draw(ring(120, 260, 80, 45))
  editor.setState({ annotating: false })
  await settle()
  assert.equal(composer(), null)
  assert.equal(groups().length, 0)
  editor.setState({ annotating: true })
  draw(ring(120, 260, 80, 45))
  editor.setState({ chromeHidden: true })
  await settle()
  assert.equal(composer(), null)
  assert.equal(ink(), null, "the draft's ink stayed over a hidden editor")
  editor.setState({ chromeHidden: false })
})

await check("A9: Escape with a stroke in hand drops it: the release opens nothing and files nothing", async () => {
  reset()
  const root = doc.documentElement
  // The first stroke: no composer yet.
  draw([[100, 100], [140, 100], [180, 110]], { up: false })
  const first = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  window.dispatchEvent(first)
  assert.equal(first.defaultPrevented, true, "the keymap may answer the Escape that dropped a stroke")
  assert.equal(root.hasAttribute("data-de-drawing"), false, "the mark outlived Escape")
  fire(hit(180, 110), "pointermove", 220, 120)
  fire(hit(180, 110), "pointerup", 220, 120)
  await settle()
  assert.equal(composer(), null, "the release after Escape opened a composer")
  assert.equal(ink(), null, "the dropped stroke is still drawn")
  assert.equal(editor.getState().annotating, true, "Escape left Notes mode")
  // A second stroke: Escape closes the draft as ever, and the release does not start a new one.
  draw(ring(120, 260, 80, 45))
  type("never mind")
  draw([[200, 380], [260, 240], [320, 100]], { up: false })
  key(window, { key: "Escape" })
  fire(hit(320, 100), "pointerup", 320, 100)
  await settle()
  assert.equal(composer(), null, "the release after Escape opened a composer with the half stroke")
  assert.equal(editor.annotations().length, 0)
  assert.equal(ink(), null)
  // The next press is a press again.
  draw([[120, 260], [121, 260]])
  assert.ok(composer(), "the next click pinned nothing")
  press("Cancel")
})

await check("A10: ⌘Z takes back the last stroke while nothing was typed since it, else it is the field's", async () => {
  reset()
  draw(ring(120, 260, 80, 45))
  type("Make this")
  draw([[200, 380], [260, 240], [320, 100]])
  await settle()
  assert.equal(groups().at(-1).querySelectorAll("path").length, 2)
  // Nothing typed since the arrow: it goes.
  const first = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...undoKey() })
  field().dispatchEvent(first)
  assert.equal(first.defaultPrevented, true)
  await settle()
  assert.equal(groups().at(-1).querySelectorAll("path").length, 1, "the arrow is still there")
  assert.equal(field().value, "Make this")
  // The words were typed after the loop: ⌘Z is the field's own undo now.
  const second = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...undoKey() })
  field().dispatchEvent(second)
  assert.equal(second.defaultPrevented, false, "⌘Z took a stroke instead of the typing")
  // An empty field: the only stroke goes, and so does the composer, as Cancel.
  type("")
  key(field(), undoKey())
  await settle()
  assert.equal(composer(), null)
  assert.equal(editor.annotations().length, 0)
  assert.equal(groups().length, 0)
})

await check("A10: after Save, undo is Pin note and redo brings the drawing back with its strokes", async () => {
  reset()
  const note = await saveDrawing()
  const strokes = JSON.stringify(note.strokes)
  assert.equal(editor.undo(), "Pin note")
  assert.equal(editor.annotations().length, 0)
  editor.redo()
  await settle()
  assert.equal(JSON.stringify(drawingOf().strokes), strokes)
  assert.equal(groups().length, 1, "the drawing came back without its ink")
})

await check("A11: Edit reopens a drawing with its words; the ink is at full strength meanwhile and the strokes stay", async () => {
  reset()
  const note = await saveDrawing("First words")
  const strokes = JSON.stringify(note.strokes)
  assert.equal(groups()[0].classList.contains("de-ann-ink-live"), false)
  window.dispatchEvent(new window.CustomEvent("designlayer:annotation-edit", { detail: { id: note.id } }))
  await settle()
  assert.equal(field().value, "First words")
  assert.equal(groups()[0].classList.contains("de-ann-ink-live"), true, "the ink is quiet while its composer is open")
  // The composer goes under the ink, not under the card it is anchored to
  // (the stored line runs a few px inside the drawn one: the pen's streamline).
  const top = Number.parseFloat(composer().style.top)
  assert.ok(Math.abs(top - (260 + 45 + 8)) <= 6, `the composer sits at ${top}, not under the ink`)
  type("New words")
  press("Save note")
  await settle()
  assert.equal(drawingOf().comment, "New words")
  assert.equal(JSON.stringify(drawingOf().strokes), strokes, "Edit changed the strokes")
  assert.equal(groups()[0].classList.contains("de-ann-ink-live"), false)
})

await check("A12: notesBusy holds through a pending press, a stroke and an open composer", async () => {
  reset()
  assert.equal(editor.notesBusy(), false)
  const target = hit(100, 100)
  fire(target, "pointerdown", 100, 100)
  assert.equal(editor.notesBusy(), true, "a press is not busy")
  fire(target, "pointermove", 140, 100)
  assert.equal(editor.notesBusy(), true, "a stroke is not busy")
  fire(target, "pointerup", 140, 100)
  assert.equal(editor.notesBusy(), true, "an open composer is not busy")
  press("Cancel")
  assert.equal(editor.notesBusy(), false)
})

await check("A: the click after a stroke never reaches the app, also with blocking off", async () => {
  reset()
  editor.updateSettings({ blockPageInteractions: false })
  draw([[505, 50], [540, 50], [555, 52]])
  $("#link").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  assert.deepEqual(heard, [], "the link under the release was clicked")
  press("Cancel")
  // The next ordinary click is the app's again.
  editor.setState({ annotating: false })
  $("#link").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  assert.deepEqual(heard, ["click"])
})

await check("A: a 21st drag draws nothing", async () => {
  reset()
  for (let i = 0; i < 21; i += 1) draw([[40, 60 + i * 20], [90, 62 + i * 20], [140, 60 + i * 20]])
  type("Lines")
  press("Save note")
  assert.equal(drawingOf().strokes.length, 20)
})

console.log("\nThe record (B, E)")

await check("E: a drawing is one note: kind drawing, union rect on the page, the anchor's target, strokes and sketch", async () => {
  reset()
  scroll.y = 100
  // The loop round the button, as seen with the page scrolled 100px.
  draw(ring(120, 160, 80, 45))
  type("Make this the primary one")
  press("Save note")
  const note = drawingOf()
  assert.equal(editor.annotations().length, 1)
  assert.equal(note.element, $("#card"), "the anchor is not the box that holds the loop")
  assert.equal(note.target.tagName, "div")
  assert.equal(note.target.selector, "#card")
  // Read at Save with the page scrolled: the loop is round the button.
  assert.deepEqual(note.sketch, [{ words: 'circles button "Start trial"', selector: "#cta" }])
  assert.ok(Math.abs(note.rect.x - 40) < 0.01 && Math.abs(note.rect.y - 215) < 0.01, JSON.stringify(note.rect))
  assert.ok(Math.abs(note.rect.width - 160) < 0.01 && Math.abs(note.rect.height - 90) < 0.01, JSON.stringify(note.rect))
  assert.ok(editor.isStrokes(note.strokes))
  // Fractions of the card's box: the loop's left edge is 0 of the card's 320px.
  const xs = note.strokes[0].map(([fx]) => fx)
  assert.ok(Math.min(...xs) >= -0.01 && Math.min(...xs) <= 0.05, `left fraction ${Math.min(...xs)}`)
  const stored = JSON.parse(window.localStorage.getItem(Object.keys(window.localStorage).find((k) => k.startsWith("designlayer.annotations."))))
  assert.equal(stored[0].strokes[0][0].length, 3, "a stored point holds more than [fx, fy, w]")
})

await check("B16: the editor's own layer is never the anchor", async () => {
  reset()
  await saveDrawing("first")
  const pin = pins()[0]
  // Through the pin: the stack has the editor first.
  window.__stack = [pin, layer, $("#cta"), $("#card")]
  draw(ring(120, 260, 30, 15), { target: $("#cta") })
  window.__stack = undefined
  type("second")
  press("Save note")
  const second = editor.annotations().at(-1)
  assert.equal(second.kind, "drawing")
  assert.ok(!second.element.closest("[data-designlayer]"), "a drawing anchored to the editor's own layer")
})

await check("B15: stored strokes that are not [3 finite numbers] are dropped on load, and the paint never throws", async () => {
  reset()
  const key = "designlayer.annotations.app:/"
  const base = { url: "http://localhost/", createdAt: new Date().toISOString(), rect: { x: 40, y: 120, width: 100, height: 50 }, selectedText: null }
  window.localStorage.setItem(
    key,
    JSON.stringify([
      { ...base, id: "ann-bad", kind: "drawing", comment: "bad", target: { selector: "#card", tagName: "div", text: "" }, strokes: [[[0.1, "x", 2]]], sketch: "no" },
      { ...base, id: "ann-good", kind: "drawing", comment: "good", target: { selector: "#card", tagName: "div", text: "" }, strokes: [[[0.1, 0.1, 2], [0.5, 0.5, 3]]], sketch: [{ words: "circles it", selector: null }] },
    ])
  )
  editor.resetAnnotationsForTest()
  const [bad, good] = editor.annotations()
  assert.equal(bad.strokes, undefined, "bad strokes survived the load")
  assert.equal(bad.sketch, undefined, "a bad sketch survived the load")
  assert.equal(bad.comment, "bad", "the note itself was dropped with its strokes")
  assert.deepEqual(good.strokes, [[[0.1, 0.1, 2], [0.5, 0.5, 3]]])
  assert.deepEqual(good.sketch, [{ words: "circles it", selector: null }])
  await settle(6)
  assert.equal(groups().length, 1, "the good drawing has no ink after the load")
})

await check("B: a drawing anchored to the page itself finds <body> again after a reload", async () => {
  reset()
  window.localStorage.setItem(
    "designlayer.annotations.app:/",
    JSON.stringify([
      { id: "ann-page", kind: "drawing", comment: "everything", url: "http://localhost/", createdAt: new Date().toISOString(), rect: { x: 0, y: 0, width: 1000, height: 1900 }, selectedText: null, target: { selector: "body", tagName: "body", text: "" }, strokes: [[[0.01, 0.01, 2], [0.9, 0.9, 2]]] },
    ])
  )
  editor.resetAnnotationsForTest()
  await settle(6)
  assert.equal(editor.annotations()[0].element, doc.body)
  assert.equal(groups().length, 1)
})


console.log("\nWhat a drawing marks (the words)")

/** What a note may name under a page point: never the page itself. */
const under = (x, y) => doc.elementsFromPoint(x - scroll.x, y - scroll.y).filter((node) => node !== doc.body && node !== doc.documentElement)
/** The marks of strokes given in page px, on `anchor`. */
const marksOf = (strokes, anchor = $("#plans")) =>
  editor.describeStrokes(strokes.map((points) => points.map(([x, y], i) => [x, y, i * 8])), anchor, under, editor.elementName, editor.cssPath)
const wordsOf = (strokes, anchor) => marksOf(strokes, anchor).map((mark) => mark.words)
/** A straight stroke sampled every 2px or so, as the canvas keeps it. */
const straight = (x0, y0, x1, y1) => {
  const n = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / 2))
  return Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n])
}
/** Strokes joined end to start into one stroke, as a hand that never lifts. */
const joined = (...parts) => parts.flatMap((part, i) => (i ? part.slice(1) : part))
/** Two barbs drawn from their ends to the tip, `length` px long, as the panel harness draws them. */
const barbs = (from, tip, length = 20) => {
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0])
  return [1, -1].map((side) => {
    const a = angle + Math.PI + side * 0.5
    return straight(tip[0] + Math.cos(a) * length, tip[1] + Math.sin(a) * length, tip[0], tip[1])
  })
}
const never = (words) => {
  for (const said of words) assert.doesNotMatch(said, /crosses out|underlines/, `read as "${said}"`)
}

await check("circles: a loop round the button names the button, climbed from its label", () => {
  reset()
  const marks = marksOf([ring(120, 920, 76, 34, 48)])
  assert.deepEqual(marks, [{ words: 'circles button "Buy now"', selector: "#buy" }])
})

await check("circles part of: a small loop inside a paragraph says its size and where in it", () => {
  reset()
  assert.deepEqual(wordsOf([ring(120, 1030, 50, 15, 48)]), ['circles part of paragraph: "Invoices, orders and refunds in one plac..." (100×30 px, at its left)'])
})

await check("circles an empty area: a loop in a box with nothing in it says its size and place, and over no element the page", () => {
  reset()
  const [mark] = marksOf([ring(580, 830, 40, 20, 48)])
  assert.deepEqual(mark, { words: "circles an empty area, 80×40 px, at the top left of div [Hero]", selector: "#gap" })
  // Below the app, only <body> is there.
  assert.deepEqual(marksOf([ring(500, 1600, 60, 30, 48)], doc.body), [{ words: "circles an empty area, 120×60 px, at the bottom of the page", selector: null }])
})

await check("crosses out: two straight strokes that cross on the button, each spanning it (the one case that reads it)", () => {
  reset()
  const marks = marksOf([straight(52, 894, 188, 946), straight(52, 946, 188, 894)])
  assert.deepEqual(marks, [{ words: 'crosses out button "Buy now"', selector: "#buy" }])
})

await check("crosses out: one straight stroke alone never does, nor two that touch only at their ends", () => {
  reset()
  never(wordsOf([straight(52, 894, 188, 946)]))
  // A V on the button, as two barbs are: the strokes meet at their ends, inside it.
  never(wordsOf([straight(52, 894, 120, 935), straight(120, 935, 188, 894)]))
  // An X far larger than the button spans less than half of nothing it crosses.
  never(wordsOf([straight(30, 790, 470, 1150), straight(30, 1150, 470, 790)]))
})

await check("underlines: a level line in the bottom third of the heading, under its text, spanning half of it", () => {
  reset()
  assert.deepEqual(marksOf([straight(44, 809, 250, 811)]), [{ words: 'underlines h3 "Pro plan"', selector: "#plan" }])
  // Up to 4px under the box still underlines it, with a hand's wobble round
  // that (the panel harness's underline, 1.5 to 4.5px under the box).
  assert.deepEqual(wordsOf([straight(44, 819, 250, 819)]), ['underlines h3 "Pro plan"'])
  const wobbly = Array.from({ length: 36 }, (_, i) => [44 + (270 * i) / 35, 816 + 3 + Math.sin(i / 8) * 1.5])
  assert.deepEqual(wordsOf([wobbly]), ['underlines h3 "Pro plan"'])
})

await check("not underlines: a level line 8px under a 1.5 line-height heading lies in the paragraph's top", () => {
  reset()
  const words = wordsOf([straight(44, 824, 250, 825)])
  never(words)
  assert.deepEqual(words, ['marks paragraph: "Everything in Team, plus audit logs."'])
})

/** Every word only "marks": the reading that is not sure. */
const onlyMarks = (words) => {
  assert.ok(words.length > 0)
  for (const said of words) assert.match(said, /^marks /, `read as "${said}"`)
}

await check("underlines: a line under a full-width heading's text, which fills a third of its box", () => {
  reset()
  assert.deepEqual(marksOf([straight(44, 1434, 330, 1436)], $("#words")), [{ words: 'underlines h2 "Pricing"', selector: "#wide" }])
  // A line that starts under the words and runs far past them, as the panel harness draws one.
  assert.deepEqual(wordsOf([straight(44, 1435, 800, 1436)], $("#words")), ['underlines h2 "Pricing"'])
})

await check("not underlines: a strike through a paragraph's last line marks it", () => {
  reset()
  // The paragraph's box ends at its last line, so that line's middle is in the box's bottom third.
  const words = wordsOf([straight(44, 1260, 210, 1260)], $("#words"))
  onlyMarks(words)
  assert.deepEqual(words, ['marks paragraph: "Line one of a paragraph that wraps onto ..."'])
})

await check("not underlines: a level line under a box's image, below the box's own words, marks it", () => {
  reset()
  onlyMarks(wordsOf([straight(420, 1340, 580, 1340)], $("#words")))
})

await check("not underlines: a level line under a field inside a label marks it, never the label's word", () => {
  reset()
  onlyMarks(wordsOf([straight(95, 1317, 335, 1317)], $("#words")))
})

await check("not an arrow: a question mark's dot is no barb, and a J's hook is no line", () => {
  reset()
  // A hook over the button, then its dot under it.
  const hook = [...Array.from({ length: 25 }, (_, i) => {
    const a = Math.PI + (i / 24) * Math.PI * 1.5
    return [120 + 14 * Math.cos(a), 870 + 14 * Math.sin(a)]
  }), ...straight(120, 884, 120, 905).slice(1)]
  const dot = [[120, 924], [121, 926], [122, 928]]
  onlyMarks(wordsOf([hook, dot]))
  // A J: down past the button's top, then a curl back up.
  const j = [...straight(150, 860, 150, 920), ...Array.from({ length: 13 }, (_, i) => {
    const a = (i / 12) * Math.PI
    return [138 + 12 * Math.cos(a), 920 + 12 * Math.sin(a)]
  }).slice(1), ...straight(126, 920, 126, 908).slice(1)]
  onlyMarks(wordsOf([j]))
})

await check("not a line: a tick over the button is no line from one thing to another", () => {
  reset()
  onlyMarks(wordsOf([joined(straight(90, 912, 102, 930), straight(102, 930, 150, 870))]))
})

await check("not an arrow: an L's 30px foot square to its stem, or a dash at a stroke's bent end, is no head", () => {
  reset()
  const words = wordsOf([straight(560, 800, 560, 900), straight(560, 900, 590, 900)])
  for (const said of words) assert.doesNotMatch(said, /arrow|points at/, `read as "${said}"`)
  // Nor a dash beside a stroke whose end turns a corner: a shaft runs straight into its tip.
  const bent = wordsOf([joined(straight(300, 800, 300, 876), straight(300, 876, 324, 876)), straight(322, 878, 312, 886)])
  for (const said of bent) assert.doesNotMatch(said, /arrow|points at/, `read as "${said}"`)
})

await check("arrow: barbs of 30px still fold into their shaft, so the arrow is one mark", () => {
  reset()
  const tip = [120, 906]
  const marks = marksOf([straight(150, 798, ...tip), ...barbs([150, 798], tip, 30)])
  assert.deepEqual(marks, [{ words: 'draws an arrow from h3 "Pro plan" to button "Buy now"', selector: "#plan", to: "#buy" }])
})

await check("arrow: a straight shaft with a two-barb head reads from the heading to the button, never crosses out", () => {
  reset()
  const tip = [120, 906]
  const marks = marksOf([straight(150, 798, ...tip), ...barbs([150, 798], tip)])
  never(marks.map((mark) => mark.words))
  assert.deepEqual(marks, [{ words: 'draws an arrow from h3 "Pro plan" to button "Buy now"', selector: "#plan", to: "#buy" }])
})

await check("arrow: one drawn in one stroke, with one barb or two, has its head at the tip", () => {
  reset()
  const tip = [120, 906]
  const [left, right] = barbs([300, 1030], tip, 18)
  const back = (part) => part.slice().reverse()
  // Shaft, then one barb back from the tip.
  const one = wordsOf([joined(straight(300, 1030, ...tip), back(left))])
  never(one)
  assert.deepEqual(one, ['draws an arrow from paragraph: "Invoices, orders and refunds in one plac..." to button "Buy now"'])
  // Shaft, out along one barb, back to the tip, out along the other.
  const two = wordsOf([joined(straight(300, 1030, ...tip), back(left), left, back(right))])
  never(two)
  assert.deepEqual(two, one)
})

// The real-browser run's own drawing (.local/scootch/e2e2/phase-e2e.mjs,
// scenarios 15 and 1): its point lists, each move made in two steps as the
// run's mouse made it, and its page's places moved onto this suite's page.
/** The far end of a barb `length` long from the tip, turned `turn` degrees off straight back along the shaft. */
const barbEnd = (tip, tail, turn, length) => {
  const back = [tail[0] - tip[0], tail[1] - tip[1]]
  const len = Math.hypot(back[0], back[1])
  const u = [back[0] / len, back[1] / len]
  const a = (turn * Math.PI) / 180
  return [tip[0] + (u[0] * Math.cos(a) - u[1] * Math.sin(a)) * length, tip[1] + (u[0] * Math.sin(a) + u[1] * Math.cos(a)) * length]
}
const steps = (from, to, n) => Array.from({ length: n + 1 }, (_, i) => [from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n])
const moved = (points, [dx, dy] = [0, 0]) =>
  points.flatMap((p, i) => (i ? [[(points[i - 1][0] + p[0]) / 2, (points[i - 1][1] + p[1]) / 2], p] : [p])).map(([x, y]) => [x + dx, y + dy])
/** A head drawn as one stroke: out along one arm, in to the tip, out along the other. */
const vee = (tip, tail, turn, length) => joined(straight(...barbEnd(tip, tail, turn, length), ...tip), straight(...tip, ...barbEnd(tip, tail, -turn, length)))

await check("arrow: a head drawn as one V stroke folds into its shaft (the real-browser run's scenario 15)", () => {
  reset()
  // On the run's page the card's corner was 202,360 and the heading's middle 96: tail 502,430, tip 352,96.
  const [tail, tip] = [[502, 430], [352, 96]]
  const shift = [-162, -36]
  const vA = barbEnd(tip, tail, 35, 14)
  const vB = barbEnd(tip, tail, -35, 14)
  const marks = marksOf([moved(steps(tail, tip, 24), shift), moved([...steps(vA, tip, 3), ...steps(tip, vB, 3).slice(1)], shift)], $("#pricing"))
  assert.deepEqual(marks, [{ words: 'draws an arrow from section to h2 "Pro"', selector: "#pricing", to: "#title" }])
})

await check("arrow: scenario 1's V head, five points through the tip, folds too, and its tip in a box's empty space is the box", () => {
  reset()
  // The run's tail was 30px right of #btn-a (on #btn-b, box 341,196), its tip 6px under the heading.
  const [tail, tip] = [[359, 218], [402, 126]]
  const shift = [-239, 42]
  const head = [[tip[0] - 4, tip[1] + 24], [tip[0] - 2, tip[1] + 12], [tip[0], tip[1]], [tip[0] + 10, tip[1] + 6], [tip[0] + 22, tip[1] + 10]]
  const marks = marksOf([moved(steps(tail, tip, 20), shift), moved(head, shift)], $("#pricing"))
  assert.deepEqual(marks, [{ words: 'draws an arrow from button "Start trial" to container', selector: "#cta", to: "#card" }])
})

await check("not a head: a check mark at or beside a line's end, one arm short and one long, is not an arrow", () => {
  reset()
  const shaft = straight(150, 798, 120, 906)
  // At the tip: in 13px, out 37px, both near back along the shaft.
  const atEnd = wordsOf([shaft, joined(straight(110, 898, 120, 906), straight(120, 906, 146, 880))])
  for (const said of atEnd) assert.doesNotMatch(said, /arrow|points at/, `read as "${said}"`)
  assert.deepEqual(atEnd, ['draws a line from h3 "Pro plan" to button "Buy now"', "marks section [Plans]"])
  const beside = wordsOf([shaft, joined(straight(150, 910, 160, 918), straight(160, 918, 186, 892))])
  for (const said of beside) assert.doesNotMatch(said, /arrow|points at/, `read as "${said}"`)
})

await check("not a head: a V far from a shaft's end, at a line's middle, or alone reads as it did", () => {
  reset()
  const [tail, tip] = [[150, 798], [120, 906]]
  // Its bend 40px past the tip, square off the shaft's line.
  const far = wordsOf([straight(...tail, ...tip), vee([160, 900], tail, 35, 14)])
  assert.deepEqual(far, ['draws a line from h3 "Pro plan" to button "Buy now"', "marks section [Plans]"])
  const middle = wordsOf([straight(...tail, ...tip), vee([135, 852], tail, 35, 14)])
  assert.deepEqual(middle, ['draws a line from h3 "Pro plan" to button "Buy now"', 'marks paragraph: "Everything in Team, plus audit logs."'])
  assert.deepEqual(wordsOf([vee([640, 880], [700, 980], 35, 14)]), ["marks div [Hero]"])
})

await check("not a head: a round curl at a line's end, bending through the tip with no straight arms, is no V", () => {
  reset()
  const [tail, tip] = [[150, 798], [120, 906]]
  const len = Math.hypot(tail[0] - tip[0], tail[1] - tip[1])
  const u = [(tail[0] - tip[0]) / len, (tail[1] - tip[1]) / len]
  const r = 8
  const curl = Array.from({ length: 25 }, (_, i) => {
    const a = ((i / 24) * 240 - 120) * (Math.PI / 180)
    return [tip[0] + r * u[0] - r * (u[0] * Math.cos(a) - u[1] * Math.sin(a)), tip[1] + r * u[1] - r * (u[0] * Math.sin(a) + u[1] * Math.cos(a))]
  })
  const words = wordsOf([straight(...tail, ...tip), curl])
  for (const said of words) assert.doesNotMatch(said, /arrow|points at/, `read as "${said}"`)
})

await check("not a head: a V at the tip whose arms open forward, a fork, is not an arrow", () => {
  reset()
  const [tail, tip] = [[150, 798], [120, 906]]
  const words = wordsOf([straight(...tail, ...tip), vee(tip, tail, 145, 14)])
  for (const said of words) assert.doesNotMatch(said, /arrow|points at/, `read as "${said}"`)
  assert.deepEqual(words, ['draws a line from h3 "Pro plan" to button "Buy now"', 'marks button "Buy now"'])
})

await check("points at: an arrow that starts and ends over one element", () => {
  reset()
  const tip = [740, 940]
  assert.deepEqual(marksOf([straight(540, 800, ...tip), ...barbs([540, 800], tip)]), [{ words: "points at div [Hero]", selector: "#gap" }])
})

await check("line: an open stroke with no head between two elements", () => {
  reset()
  // A bow, so it is not straight either.
  const bow = Array.from({ length: 61 }, (_, i) => [100 + i * 10, 798 + i * 2 - Math.sin((i / 60) * Math.PI) * 40])
  assert.deepEqual(marksOf([bow]), [{ words: 'draws a line from h3 "Pro plan" to div [Hero]', selector: "#plan", to: "#gap" }])
})

await check("not crosses out: a straight corner-to-corner drag over empty space marks the box it is in", () => {
  reset()
  const words = wordsOf([straight(520, 800, 780, 960)])
  never(words)
  assert.deepEqual(words, ["marks div [Hero]"])
})

await check("not a circle: a scribble whose ends meet holds no area, so it only marks what it is on", () => {
  reset()
  const scribble = joined(...Array.from({ length: 6 }, (_, i) => straight(i % 2 ? 400 : 100, 1010 + i * 8, i % 2 ? 100 : 400, 1018 + i * 8)), straight(100, 1058, 104, 1012))
  const words = wordsOf([scribble])
  never(words)
  assert.deepEqual(words, ['marks paragraph: "Invoices, orders and refunds in one plac..."'])
})

await check("a mark that repeats another's words is dropped, and the tooltip line joins them with a capital", () => {
  reset()
  const marks = marksOf([ring(120, 920, 76, 34, 48), ring(120, 920, 80, 36, 48), straight(44, 809, 250, 811)])
  assert.deepEqual(marks.map((mark) => mark.words), ['circles button "Buy now"', 'underlines h3 "Pro plan"'])
  assert.equal(editor.marksLine(marks), 'Circles button "Buy now"; underlines h3 "Pro plan"')
  assert.equal(editor.marksLine([]), "")
  assert.equal(editor.marksLine(undefined), "")
})

await check("the load guard keeps a mark's second element, and drops a bad one", () => {
  assert.equal(editor.isSketch([{ words: "draws a line from a to b", selector: "#a", to: "#b" }]), true)
  assert.equal(editor.isSketch([{ words: "points at b", selector: null, to: null }]), true)
  assert.equal(editor.isSketch([{ words: "points at b", selector: null, to: 3 }]), false)
})

await check("Save stores the marks of a loop round the button and an arrow to it from the heading", async () => {
  reset()
  const tip = [120, 244]
  draw(ring(120, 260, 80, 45))
  for (const stroke of [straight(150, 70, ...tip), ...barbs([150, 70], tip)]) draw(stroke)
  type("Make this the primary one")
  press("Save note")
  await settle()
  const note = drawingOf()
  assert.deepEqual(note.sketch, [
    { words: 'circles button "Start trial"', selector: "#cta" },
    { words: 'draws an arrow from h2 "Pro" to button "Start trial"', selector: "#title", to: "#cta" },
  ])
  assert.ok(!JSON.stringify(note.sketch).match(/\d+\.\d/), "point data reached the marks")
  // The pin follows the row's tooltip: the comment, then the marks.
  await settle()
  const [pin] = pins()
  assert.equal(pin.title, 'Make this the primary one\nCircles button "Start trial"; draws an arrow from h2 "Pro" to button "Start trial"')
  assert.equal(pin.getAttribute("aria-label"), "Note 1: Make this the primary one")
})

console.log("\nThe paint (C)")

await check("C17: one svg under the pins, a group per drawing, a path per stroke", async () => {
  reset()
  await saveDrawing("one")
  draw([[600, 100], [650, 100], [700, 100]])
  type("two")
  press("Save note")
  await settle()
  assert.equal(layer.querySelectorAll("svg.de-ann-ink").length, 1)
  assert.equal(layer.firstElementChild, ink(), "the ink is not under the pins")
  assert.equal(groups().length, 2)
  assert.deepEqual(groups().map((g) => g.querySelectorAll("path").length), [1, 1])
})

await check("C17: a scroll moves only the translate; a resize rebuilds the paths; a still page writes nothing", async () => {
  reset()
  await saveDrawing()
  await settle()
  const group = groups()[0]
  const path = group.querySelector("path")
  const writes = []
  const spy = (node) => {
    const real = node.setAttribute.bind(node)
    node.setAttribute = (name, value) => {
      writes.push(name)
      real(name, value)
    }
  }
  spy(group)
  spy(path)
  await settle(4)
  assert.deepEqual(writes, [], `a still page wrote ${writes.join(", ")}`)
  scroll.y = 50
  window.dispatchEvent(new window.Event("scroll"))
  await settle()
  assert.deepEqual(writes, ["transform"], `a scroll wrote ${writes.join(", ")}`)
  assert.match(group.getAttribute("transform"), /^translate\(40 70\)$/)
  writes.length = 0
  const before = path.getAttribute("d")
  PAGE.set($("#card"), [40, 120, 640, 200])
  await settle(4)
  assert.deepEqual(writes, ["d"], `a resize wrote ${writes.join(", ")}`)
  assert.notEqual(path.getAttribute("d"), before)
})

await check("C18: ink is accentSurface with a 1px focusHalo edge outside it, 0.55 saved and 1 live, never animated", () => {
  const css = editor.annotationsCss
  const rule = (selector) => new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[1] ?? ""
  const path = rule(".de-ann-ink path")
  assert.match(path, /fill: var\(--de-color-accent-surface[^;]*;/)
  assert.match(path, /stroke: [^;]*focus-halo|stroke: #fff|stroke: rgb/i)
  assert.match(path, /stroke-width: 2px/)
  assert.match(path, /paint-order: stroke fill/)
  assert.match(rule(".de-ann-ink g"), /opacity: 0\.55/)
  assert.match(rule(".de-ann-ink .de-ann-ink-live"), /opacity: 1/)
  for (const selector of [".de-ann-ink", ".de-ann-ink g", ".de-ann-ink path"]) {
    assert.doesNotMatch(rule(selector), /transition|animation/)
  }
  assert.doesNotMatch(css, /\.de-ann-region/, "the dashed box's rule is still in the sheet")
})

/*
 * The cascade, worked out here, because jsdom's own does not weigh
 * specificity, and specificity is the whole question. While the editor owns
 * input the shell puts `designlayer-inspecting` on <html>, and `css/base.ts`
 * then gives every <svg> `pointer-events: all` so the app's icons can be
 * selected. The ink is a window-sized <svg>: in the real editor, once a
 * drawing was saved, it took every press on the page (no second stroke, no
 * pin, no selection) while every suite and picture, which never set that
 * class, passed.
 */
const listOf = (list) => {
  const out = []
  let depth = 0
  let start = 0
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === "(" || list[i] === "[") depth += 1
    else if (list[i] === ")" || list[i] === "]") depth -= 1
    else if (list[i] === "," && depth === 0) {
      out.push(list.slice(start, i).trim())
      start = i + 1
    }
  }
  out.push(list.slice(start).trim())
  return out.filter(Boolean)
}
/** Whether rank `x` outranks `y`, compared place by place. */
const outranks = (x, y) => {
  const at = x.findIndex((n, i) => n !== y[i])
  return at !== -1 && x[at] > y[at]
}
/** `[ids, classes + attributes + pseudo-classes, types + pseudo-elements]`, enough for this sheet. */
function specificity(selector) {
  const weight = [0, 0, 0]
  let rest = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "")
  for (const [, inner] of rest.matchAll(/:(?:is|not|has)\(((?:[^()]|\([^()]*\))*)\)/g)) {
    const best = listOf(inner).map(specificity).reduce((top, next) => (outranks(next, top) ? next : top), [0, 0, 0])
    best.forEach((n, i) => (weight[i] += n))
  }
  rest = rest.replace(/:(?:is|not|has)\((?:[^()]|\([^()]*\))*\)/g, "").replace(/\[[^\]]*\]/g, () => {
    weight[1] += 1
    return ""
  })
  weight[0] += (rest.match(/#[\w-]+/g) ?? []).length
  weight[1] += (rest.match(/\.[\w-]+|(?<!:):(?!:)[\w-]+/g) ?? []).length
  weight[2] += (rest.match(/::[\w-]+|(?:^|[\s>+~])[a-z][\w-]*/gi) ?? []).length
  return weight
}
/** The `pointer-events` a node ends up with: the winning rule that matches it, else its parent's. */
function pointerEvents(node, css) {
  if (!node || node.nodeType !== 1) return { value: "auto", from: "the initial value" }
  const sheet = css.replace(/\/\*[\s\S]*?\*\//g, "")
  let best = null
  let order = 0
  for (const [, list, body] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    order += 1
    const declared = [...body.matchAll(/(?:^|;)\s*pointer-events\s*:\s*([^;!]+?)\s*(!\s*important)?\s*(?=;|$)/g)].pop()
    if (!declared) continue
    for (const selector of listOf(list.replace(/\s+/g, " ").trim())) {
      let hit = false
      try {
        hit = node.matches(selector)
      } catch {
        continue
      }
      if (!hit) continue
      // Importance, then specificity, then the later rule.
      const entry = { value: declared[1], from: selector, rank: [declared[2] ? 1 : 0, ...specificity(selector), order] }
      if (!best || outranks(entry.rank, best.rank)) best = entry
    }
  }
  return best ?? pointerEvents(node.parentElement, css)
}

await check("C18: the ink takes no press, also while the editor owns input and base.ts makes every svg take one", async () => {
  reset()
  await saveDrawing()
  draw(ring(600, 120, 40, 20), { up: false })
  await settle()
  assert.ok(groups().length >= 2, "no saved drawing and no stroke in hand, so the case proves nothing")
  const html = doc.documentElement
  const icon = $("#app").appendChild(doc.createElementNS("http://www.w3.org/2000/svg", "svg"))
  html.classList.add("designlayer-inspecting")
  try {
    assert.equal(pointerEvents(icon, editor.shellCss).value, "all", "an app icon takes no press, so the case proves nothing")
    for (const node of [ink(), ...ink().querySelectorAll("g, path")]) {
      const { value, from } = pointerEvents(node, editor.shellCss)
      assert.equal(value, "none", `the ink's <${node.tagName}> takes the press, from \`${from}\``)
    }
  } finally {
    html.classList.remove("designlayer-inspecting")
    icon.remove()
    key(window, { key: "Escape" })
    fire(hit(640, 120), "pointerup", 640, 120)
    await settle()
  }
})

await check("C19: ink shows when its pin does, and not while Not on page, finished, or hidden", async () => {
  reset()
  const note = await saveDrawing()
  await settle()
  assert.equal(groups().length, 1)
  editor.setNoteMissing(note.id, 0)
  await settle()
  assert.equal(groups().length, 0, "ink drawn for a note that is Not on page")
  editor.setNoteMissing(note.id, null)
  await settle()
  assert.equal(groups().length, 1)
  editor.markNotesSent([note.id], new Date().toISOString(), "chg-ink", undefined, new Map([[note.id, 1]]))
  editor.setChangeStateForTest({ id: "chg-ink", state: "done", summary: "Done." })
  await settle()
  assert.equal(groups().length, 0, "ink drawn under a finished pin")
  assert.equal(pins().length, 1, "the finished pin went too")
  editor.resetChangeStatesForTest()
  await settle()
  editor.updateSettings({ hideUntilRestart: true })
  await settle()
  assert.equal(ink(), null, "ink drawn with the pins hidden")
  editor.updateSettings({ hideUntilRestart: false })
  editor.setState({ chromeHidden: true })
  await settle()
  assert.equal(ink(), null, "ink drawn over a hidden editor")
  editor.setState({ chromeHidden: false })
})

await check("C20: with nothing under it, the pin sits just left of the drawing's top-left corner, off the ink", async () => {
  reset()
  const note = await saveDrawing()
  await settle()
  const [pin] = pins()
  const left = Number.parseFloat(pin.style.left)
  const top = Number.parseFloat(pin.style.top)
  // Where the stored ink reaches on the card (40, 120, 320 × 200).
  const inkLeft = 40 + Math.min(...note.strokes.flat().map(([fx]) => fx)) * 320
  const inkTop = 120 + Math.min(...note.strokes.flat().map(([, fy]) => fy)) * 200
  // The ink's edge is half the widest line (3.2px) plus the 1px halo past its points.
  assert.ok(left + 22 <= inkLeft - 4.2, `the pin reaches ${left + 22}, onto the ink at ${inkLeft}`)
  assert.ok(left + 22 >= inkLeft - 8, `the pin at ${left} is not beside the ink at ${inkLeft}`)
  assert.ok(Math.abs(top - (inkTop - 4)) <= 1, `the pin's top ${top} is not at the ink's top ${inkTop}`)
})

await check("C20: a pin whose top-left corner would cover words takes the top right, decided once and again on a resize", async () => {
  reset()
  // A loop under the lede's first words: its top-left corner is on "Orders
  // and invoices", its top-right corner is past the words (the box goes on).
  draw(ring(200, 430, 100, 26))
  type("Shorter")
  press("Save note")
  await settle()
  const note = drawingOf()
  const anchor = note.element
  const [ax, ay, aw, ah] = PAGE.get(anchor)
  const inkRight = ax + Math.max(...note.strokes.flat().map(([fx]) => fx)) * aw
  const inkLeft = ax + Math.min(...note.strokes.flat().map(([fx]) => fx)) * aw
  const inkTop = ay + Math.min(...note.strokes.flat().map(([, fy]) => fy)) * ah
  const inkBottom = ay + Math.max(...note.strokes.flat().map(([, fy]) => fy)) * ah
  const spot = () => {
    const [pin] = pins()
    return { left: Number.parseFloat(pin.style.left), top: Number.parseFloat(pin.style.top) }
  }
  let at = spot()
  assert.ok(at.left >= inkRight + 4 && at.left <= inkRight + 8, `the pin at ${at.left} is not just right of the ink's right edge ${inkRight.toFixed(1)}`)
  assert.ok(Math.abs(at.top - (inkTop - 4)) <= 1, `the pin's top ${at.top} is not at the ink's top ${inkTop.toFixed(1)}`)
  // Decided, not asked again: a still page and a scroll hit-test nothing.
  const real = doc.elementsFromPoint
  let asked = 0
  doc.elementsFromPoint = (...args) => {
    asked += 1
    return real(...args)
  }
  await settle(4)
  scroll.y = 10
  window.dispatchEvent(new window.Event("scroll"))
  await settle()
  assert.equal(asked, 0, `the pin's corner was asked again ${asked} times on a still page and a scroll`)
  assert.equal(spot().left, at.left)
  scroll.y = 0
  window.dispatchEvent(new window.Event("scroll"))
  await settle()
  // The words now reach past the top-right corner too. Kept until the anchor's size changes; then the bottom left.
  TEXT.set($("#lede"), [[40, 400, 400, 20]])
  await settle(3)
  assert.equal(spot().left, at.left, "the corner moved without a resize")
  PAGE.set(anchor, [ax, ay, aw, ah + 1])
  await settle(4)
  doc.elementsFromPoint = real
  at = spot()
  assert.ok(asked > 0, "a resize did not ask again")
  assert.ok(at.left + 22 <= inkLeft - 4, `the pin at ${at.left} is not left of the ink at ${inkLeft.toFixed(1)}`)
  assert.ok(Math.abs(at.top + 22 - (inkBottom + 4)) <= 1.5, `the pin's bottom ${at.top + 22} is not at the ink's bottom ${inkBottom.toFixed(1)}`)
  TEXT.set($("#lede"), [[40, 400, 230, 20]])
  PAGE.set(anchor, [ax, ay, aw, ah])
})

await check("C19: after a reload with its element gone, a drawing draws no ink and its pin sits at the stored rect", async () => {
  reset()
  const card = $("#card")
  const parent = card.parentElement
  const next = card.nextSibling
  window.localStorage.setItem(
    "designlayer.annotations.app:/",
    JSON.stringify([
      { id: "ann-gone", kind: "drawing", comment: "gone", url: "http://localhost/", createdAt: new Date().toISOString(), rect: { x: 40, y: 215, width: 160, height: 90 }, selectedText: null, target: { selector: "#card", tagName: "div", text: "Start trial" }, strokes: [[[0.01, 0.5, 2], [0.5, 0.48, 3], [0.99, 0.5, 2]]] },
    ])
  )
  card.remove()
  try {
    editor.resetAnnotationsForTest()
    await settle(6)
    assert.equal(editor.annotations()[0].element ?? null, null, "the note found an element that is gone")
    assert.equal(groups().length, 0, "ink drawn for a drawing whose element is gone")
    const [pin] = pins()
    assert.ok(pin, "the drawing lost its pin")
    assert.equal(pin.style.left, `${40 - 22 - 2}px`)
    assert.equal(pin.style.top, "215px")
  } finally {
    parent.insertBefore(card, next)
  }
})

console.log("\nThe label (F)")

await check("F: the Notes key says a drag draws", () => {
  const row = editor.SHORTCUTS.find((entry) => entry.command === "mode.notes")
  assert.equal(row.label, "Notes: click to pin a note, drag to draw (again to turn off)")
})

editor.setState({ annotating: false })
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
