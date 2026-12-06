/**
 * The agent's work shows on the pins (roadmap wave 3, K1), and another surface
 * can open the composer on an element (K3).
 *
 * A pin reads the state its row shows (`rowView`, the one reader), in three
 * looks and no more: open (unsent, Sent, Not applied, Rejected, Stopped,
 * Undone), working (one turning arc, still under reduced motion, no colour
 * change) and finished (Done, Adapted: a neutral disc with a check). Its
 * tooltip and name add the row's state sentence. A click and the hover link
 * between pin and row do what they always did.
 *
 * `designlayer:annotation-compose` with `{ element }` opens the composer on
 * that element exactly as a click in Notes mode would, with no mode change.
 *
 * Usage: node test/pins-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const MARKUP = `<!doctype html><html><body><main id="app">
  <button class="btn" type="button">Save</button>
  <p id="lede" class="lede">Orders and invoices now live in one workspace.</p>
  <span id="tag" class="tag">New</span>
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
window.Element.prototype.getBoundingClientRect = function box() {
  const [left, top] = CORNERS.get(this) ?? [0, 0]
  return { x: left, y: top, left, top, right: left + 120, bottom: top + 40, width: 120, height: 40 }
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
      export { addAnnotation, annotations, markNotesSent, resetAnnotationsForTest } from "./src/annotations/store"
      export { edits, markEditsSent, setLanding, resetJournalForTest } from "./src/annotations/journal"
      export { setChangeStateForTest, resetChangeStatesForTest, noteStopAsked } from "./src/annotations/change-state"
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
  slot.setAttribute("data-designlayer", "")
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
CORNERS.set(button, [10, 10])
CORNERS.set(lede, [10, 100])
CORNERS.set(tag, [10, 200])

function reset() {
  editor.resetChangeStatesForTest()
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


const CHANGE = "chg-pins-1"

/** A note on `element`, filed straight in the store and sent in CHANGE as item `number`. */
function sentNote(element, comment, number = 1) {
  const note = editor.addAnnotation({
    kind: "element",
    comment,
    url: window.location.href,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    target: null,
    selectedText: null,
    element,
  })
  editor.markNotesSent([note.id], new Date().toISOString(), CHANGE, undefined, new Map([[note.id, number]]))
  return note
}

const pinFor = (id) => pins().find((pin) => pin.dataset.item === id)

console.log("\nThree looks, read off the row's state")

await check("an unsent and a Sent pin keep today's look: no state mark, the number", async () => {
  reset()
  noteOn(button, "Tighter gap")
  await settle()
  const [open] = pins()
  assert.equal(open.dataset.dePin, undefined)
  assert.equal(open.textContent, "1")
  const note = sentNote(lede, "Bigger title", 2)
  editor.setChangeStateForTest({ id: CHANGE, state: "sent" })
  await settle()
  const sent = pinFor(note.id)
  assert.equal(sent.dataset.dePin, undefined, "Sent is not work in progress: no agent has it yet")
  assert.equal(sent.textContent, "2")
})

await check("a Working row's pin takes the working look, number and fill unchanged", async () => {
  reset()
  const note = sentNote(button, "Tighter gap")
  editor.setChangeStateForTest({ id: CHANGE, state: "working" })
  await settle()
  const pin = pinFor(note.id)
  assert.equal(pin.dataset.dePin, "working")
  assert.equal(pin.textContent, "1", "the working pin lost its number")
  assert.match(pin.title, /^Tighter gap\. Working\. Your agent has it\.$/)
})

await check("a Done row's pin is finished: a check in place of the number, the number kept in its name", async () => {
  reset()
  const note = sentNote(button, "Raise the card padding")
  editor.setChangeStateForTest({ id: CHANGE, state: "done", summary: "Raised the card padding." })
  await settle()
  const pin = pinFor(note.id)
  assert.equal(pin.dataset.dePin, "finished")
  assert.equal(pin.textContent, "", "a finished pin still prints its number")
  assert.ok(pin.querySelector("svg"), "a finished pin shows no check")
  assert.equal(pin.title, "Raise the card padding. Done. Raised the card padding.")
  assert.equal(pin.getAttribute("aria-label"), "Note 1: Raise the card padding. Done. Raised the card padding.")
})

await check("an Adapted edit's pin is finished; Not applied stays open", async () => {
  reset()
  editOn(lede, "opacity", "0.5")
  editOn(tag, "opacity", "0.4")
  const [adapted, missing] = editor.edits()
  editor.markEditsSent([adapted.id, missing.id], new Date().toISOString(), CHANGE, new Map([[adapted.id, 1], [missing.id, 2]]))
  editor.setChangeStateForTest({ id: CHANGE, state: "done" })
  editor.setLanding(adapted.id, { kind: "adapted", now: "0.6", changeId: CHANGE })
  editor.setLanding(missing.id, { kind: "missing", now: "1", changeId: CHANGE })
  await settle()
  assert.equal(pinFor(adapted.id).dataset.dePin, "finished")
  assert.match(pinFor(adapted.id).title, /Adapted\. Now 60%\. You set 50%\./)
  assert.equal(pinFor(missing.id).dataset.dePin, undefined, "Not applied still asks for the designer")
  assert.equal(pinFor(missing.id).textContent, "2")
})

await check("Rejected and Stopped rows keep the open pin", async () => {
  reset()
  const rejected = sentNote(button, "Make it red")
  editor.setChangeStateForTest({ id: CHANGE, state: "rejected", summary: "Red fails contrast." })
  await settle()
  assert.equal(pinFor(rejected.id).dataset.dePin, undefined)
  assert.match(pinFor(rejected.id).title, /Rejected\. Red fails contrast\./)
  editor.resetChangeStatesForTest()
  editor.setChangeStateForTest({
    id: CHANGE,
    state: "rejected",
    run: { id: "run_1", agentId: "cloudcode", agentName: "CloudCode", state: "failed", message: "The agent quit.", activity: null, startedAt: 1, endedAt: 2, permissions: [], files: [], undo: "none", undoReason: null },
  })
  await settle()
  assert.equal(pinFor(rejected.id).dataset.dePin, undefined, "a stopped run is not finished work")
  assert.match(pinFor(rejected.id).title, /Stopped\./)
})

await check("a pin follows its row as the change moves, and back to its number when sent again", async () => {
  reset()
  const note = sentNote(button, "Tighter gap")
  editor.setChangeStateForTest({ id: CHANGE, state: "working" })
  await settle()
  assert.equal(pinFor(note.id).dataset.dePin, "working")
  editor.setChangeStateForTest({ id: CHANGE, state: "done" })
  await settle()
  assert.equal(pinFor(note.id).dataset.dePin, "finished")
  // Sent again in a new change that is in flight: open work, the number back.
  editor.markNotesSent([note.id], new Date().toISOString(), "chg-pins-2", undefined, new Map([[note.id, 1]]))
  editor.setChangeStateForTest({ id: "chg-pins-2", state: "sent" })
  await settle()
  assert.equal(pinFor(note.id).dataset.dePin, undefined)
  assert.equal(pinFor(note.id).textContent, "1")
})

await check("a finished note pin still reopens its composer, and still lights its row", async () => {
  reset()
  const note = sentNote(button, "Raise the card padding")
  editor.setChangeStateForTest({ id: CHANGE, state: "done" })
  await settle()
  const pin = pinFor(note.id)
  const heard = []
  const listen = (event) => heard.push(event.detail.id)
  window.addEventListener("designlayer:marker-hover", listen)
  pin.dispatchEvent(new window.PointerEvent("pointerenter"))
  pin.dispatchEvent(new window.PointerEvent("pointerleave"))
  window.removeEventListener("designlayer:marker-hover", listen)
  assert.deepEqual(heard, [note.id, null])
  pin.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  const box = window.document.querySelector(".de-ann-composer")
  assert.ok(box, "a finished pin no longer reopens its note")
  assert.equal(box.querySelector("textarea").value, "Raise the card padding")
  box.querySelector("textarea").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
})

console.log("\nThe looks, as the stylesheet draws them")

await check("working is one turning arc on the pin, which reduced motion stops but keeps; finished is its own fill", () => {
  const css = editor.annotationsCss
  const working = /\.de-ann-marker\[data-de-pin="working"\]::after\s*\{([^}]*)\}/.exec(css)
  assert.ok(working, "no working mark on the pin")
  assert.match(working[1], /animation:[^;]*infinite/)
  // An arc, not a fill: its paint is rings with a clear middle (the disc
  // shows through), cut to a quarter by a mask.
  assert.doesNotMatch(working[1], /background-color:/, "the working mark paints a fill")
  assert.match(working[1], /background:\s*radial-gradient\(circle closest-side, transparent [\d.]+px/, "the working mark paints a fill")
  assert.match(working[1], /\bmask:\s*conic-gradient\(from -45deg, #000 0 90deg, transparent 90deg\)/, "the working mark is a whole ring, not an arc")
  const reduce = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"))
  const still = /\.de-ann-marker\[data-de-pin="working"\]::after\s*\{([^}]*)\}/.exec(reduce)
  assert.ok(still, "reduced motion has no rule for the working arc")
  assert.match(still[1], /animation:\s*none/, "the arc still turns under reduced motion")
  assert.doesNotMatch(still[1], /content:\s*none/, "reduced motion erased the arc, so a Working pin looks open")
  // Working changes no colour on the disc itself.
  assert.doesNotMatch(css, /\.de-ann-marker\[data-de-pin="working"\]\s*\{/)
  const finished = /\.de-ann-marker\[data-de-pin="finished"\]\s*\{([^}]*)\}/.exec(css)
  assert.ok(finished, "no finished look")
  assert.match(finished[1], /background:/)
})

console.log("\nA note from another surface (designlayer:annotation-compose)")

await check("the event opens the composer on the element, with no mode change, and saves a note on it", async () => {
  reset()
  assert.equal(editor.getState().annotating, false)
  window.dispatchEvent(new window.CustomEvent("designlayer:annotation-compose", { detail: { element: lede } }))
  const box = window.document.querySelector(".de-ann-composer")
  assert.ok(box, "no composer opened")
  assert.equal(editor.getState().annotating, false, "the event turned Notes mode on")
  box.querySelector("textarea").value = "Shorter lede"
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent === "Save note")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  const [note] = editor.annotations()
  assert.equal(note?.comment, "Shorter lede")
  assert.equal(note.kind, "element")
  assert.equal(note.target?.id, "lede", "the note is not about the element the event named")
  assert.equal(note.element, lede)
  // A step on the one timeline, as a click's note is.
  assert.equal(editor.undo(), "Pin note")
})

await check("an event without a live element opens nothing", async () => {
  reset()
  window.dispatchEvent(new window.CustomEvent("designlayer:annotation-compose", { detail: {} }))
  window.dispatchEvent(new window.CustomEvent("designlayer:annotation-compose", { detail: { element: window.document.createElement("div") } }))
  assert.equal(window.document.querySelector(".de-ann-composer"), null)
})

console.log("\nA drawing's pin and ink")

/** A drawing on the lede (120 × 40 at 10, 100): its ink reaches from a quarter to three quarters of the box. */
function drawingOn(element, comment = "Circle this") {
  return editor.addAnnotation({
    kind: "drawing",
    comment,
    url: window.location.href,
    rect: { x: 40, y: 110, width: 60, height: 20 },
    target: null,
    selectedText: null,
    element,
    strokes: [[[0.25, 0.25, 2], [0.75, 0.25, 3], [0.75, 0.75, 3], [0.25, 0.75, 2]]],
    sketch: [],
  })
}

// The first of four corners: `sketch-cases` C20 covers the top right, taken when words are under this one.
await check("a drawing's pin sits just left of its ink's top-left corner when nothing is under it, not on its element's corner", async () => {
  reset()
  drawingOn(lede)
  sentNote(button, "An ordinary note")
  await settle()
  const pin = pins().find((each) => each.getAttribute("aria-label")?.includes("Circle this"))
  assert.ok(pin, "the drawing has no pin")
  // The ink starts at 10 + 0.25 × 120 = 40, 100 + 0.25 × 40 = 110; the pin
  // keeps 4px clear of it, a pin's width plus its 2px gap to the left.
  assert.equal(pin.style.left, `${40 - 4 - 22 - 2}px`)
  assert.equal(pin.style.top, `${110 - 4}px`)
})

await check("the ink is the layer's first child, so every pin draws over it", async () => {
  reset()
  drawingOn(lede)
  sentNote(button, "An ordinary note")
  await settle()
  const ink = layer.querySelector("svg.de-ann-ink")
  assert.ok(ink, "the drawing drew no ink")
  assert.equal(layer.firstElementChild, ink)
  assert.ok(pins().length >= 2)
  for (const pin of pins()) assert.ok(ink.compareDocumentPosition(pin) & window.Node.DOCUMENT_POSITION_FOLLOWING)
})

console.log("\nTalking to the avatar: the composer (moment 9)")

/** Opens the composer on the lede in Notes mode, the way a click does. */
function openOnLede() {
  editor.setState({ annotating: true })
  window.__stack = [lede]
  for (const type of ["pointerdown", "pointerup"]) {
    lede.dispatchEvent(
      new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: 30, clientY: 110 })
    )
  }
  const box = window.document.querySelector(".de-ann-composer")
  assert.ok(box, "no composer opened")
  return box
}
const saveIn = (box, comment) => {
  box.querySelector("textarea").value = comment
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent === "Save note")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
}
const avatars = () => window.document.querySelectorAll(".de-ann-composer-avatar")
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

await check("an open composer carries a talk avatar that listens, hidden from assistive tech and the pointer", () => {
  reset()
  const box = openOnLede()
  const face = box.querySelector(".de-ann-composer-avatar")
  assert.ok(face, "the composer has no avatar")
  assert.equal(face.getAttribute("data-form"), "talk")
  assert.equal(face.getAttribute("aria-hidden"), "true")
  assert.equal(face.getAttribute("width"), "36")
  // The field took focus at open, and the pupils turned toward it once.
  assert.equal(window.document.activeElement, box.querySelector("textarea"))
  assert.equal(face.getAttribute("data-emotion"), "look", "the avatar did not look at the field when it took focus")
  // Typing is no cause: no reaction per keystroke.
  face.setAttribute("data-emotion", "idle")
  box.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }))
  assert.equal(face.getAttribute("data-emotion"), "idle", "the avatar reacted to typing")
  // The card's name and its focus order are its own.
  assert.equal(box.getAttribute("aria-label"), "Leave a note")
  assert.equal(face.getAttribute("tabindex"), null)
  assert.equal(face.querySelector("[tabindex]"), null)
  const css = editor.annotationsCss
  const rule = /\.de-ann-composer \.de-ann-composer-avatar, \.de-ann-layer \.de-ann-composer-avatar \{([^}]*)\}/.exec(css)
  assert.ok(rule, "no rule places the avatar")
  assert.match(rule[1], /position: absolute/)
  assert.match(rule[1], /pointer-events: none/)
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
})

await check("Cancel and Escape take the avatar with the card, and leave nothing behind", async () => {
  reset()
  let box = openOnLede()
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent === "Cancel")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  assert.equal(window.document.querySelector(".de-ann-composer"), null)
  assert.equal(avatars().length, 0, "Cancel left the avatar behind")
  box = openOnLede()
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  assert.equal(window.document.querySelector(".de-ann-composer"), null)
  assert.equal(avatars().length, 0, "Escape left the avatar behind")
  await wait(1200)
  assert.equal(avatars().length, 0, "an avatar came back after the card closed")
  editor.setState({ annotating: false })
})

await check("Save commits at once, then the avatar plays happy where it was and is removed when it ends", async () => {
  reset()
  const box = openOnLede()
  saveIn(box, "Tighter lede")
  // The note is committed in the same task: the avatar never delays it.
  assert.equal(editor.annotations()[0]?.comment, "Tighter lede")
  assert.equal(window.document.querySelector(".de-ann-composer"), null, "the card stayed for the avatar")
  const [after] = avatars()
  assert.ok(after, "no after-image on Save")
  assert.ok(layer.contains(after), "the after-image is not on the overlay layer")
  assert.equal(after.getAttribute("aria-hidden"), "true")
  await wait(200)
  assert.equal(after.getAttribute("data-emotion"), "happy", "the after-image did not play happy once the card had gone")
  await wait(1000)
  assert.equal(avatars().length, 0, "the after-image outlived its one-shot")
  editor.setState({ annotating: false })
})

await check("the after-image leaves in the exit fade, and at once when the page scrolls under it", async () => {
  reset()
  saveIn(openOnLede(), "Fade out")
  let [after] = avatars()
  await wait(150 + 900 - 150 + 40)
  assert.equal(after.style.opacity, "0", "the after-image did not fade before it went")
  assert.match(after.style.transition, /opacity 150ms/, "the fade is not the exit timing")
  await wait(200)
  assert.equal(avatars().length, 0)
  saveIn(openOnLede(), "Scrolled away")
  ;[after] = avatars()
  assert.ok(after, "no after-image on Save")
  window.dispatchEvent(new window.Event("scroll"))
  assert.equal(avatars().length, 0, "the after-image stayed over a page that moved under it")
  editor.setState({ annotating: false })
})

await check("turning Notes off mid-save removes the after-image at once", async () => {
  reset()
  saveIn(openOnLede(), "Bigger button")
  assert.equal(avatars().length, 1)
  editor.setState({ annotating: false })
  assert.equal(avatars().length, 0, "the after-image stayed after Notes mode went off")
  await wait(1200)
  assert.equal(avatars().length, 0)
})

await check("reduced motion saves with no after-image at all", async () => {
  reset()
  const real = window.matchMedia
  window.matchMedia = (query) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} })
  try {
    saveIn(openOnLede(), "Calmer lede")
    assert.equal(editor.annotations()[0]?.comment, "Calmer lede")
    assert.equal(avatars().length, 0, "reduced motion still showed an after-image")
  } finally {
    window.matchMedia = real
    editor.setState({ annotating: false })
  }
})

await check("the avatar moves to a corner with room when the card is clamped to the window's edge", () => {
  reset()
  const real = window.Element.prototype.getBoundingClientRect
  // The card at the window's top-left corner, over its target (the lede at
  // 10, 100): no room above it or left of it.
  window.Element.prototype.getBoundingClientRect = function box() {
    if (this.classList?.contains("de-ann-composer")) return { x: 8, y: 8, left: 8, top: 8, right: 288, bottom: 128, width: 280, height: 120 }
    return real.call(this)
  }
  try {
    const box = openOnLede()
    const face = box.querySelector(".de-ann-composer-avatar")
    // Held by the card's bottom and right edges, so it stays on the corner as
    // the card grows; at the foot on the right a step further out (8px), so
    // its coat clears the Save button's corner.
    assert.deepEqual([face.style.top, face.style.bottom], ["auto", "-26px"], "the avatar left the window above the card")
    assert.deepEqual([face.style.left, face.style.right], ["auto", "-26px"], "the avatar left the window beside the card")
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  } finally {
    window.Element.prototype.getBoundingClientRect = real
    editor.setState({ annotating: false })
  }
})

/*
 * A card that opens under its target used to seat the avatar on its top-left
 * corner, half of it in the 8px gap and the rest over the target: it hid the
 * first letter of the line being written about, and on Save the after-image
 * sat on the new pin (avatar audit, moment 9). It sits on the corner away
 * from the target now.
 */
await check("the avatar sits on the card's corner away from its target, never over it", () => {
  reset()
  const real = window.Element.prototype.getBoundingClientRect
  // The lede is at 10, 100, 120 × 40. Under it (a note in the upper part of
  // the window), then over it (one in the lower part), then over it with no
  // room above the card: inside its top edge, not between it and the lede.
  const cards = [
    { left: 40, top: 148, width: 280, height: 120 },
    { left: 40, top: 100 - 8 - 60, width: 280, height: 60 },
    { left: 40, top: 8, width: 280, height: 84 },
  ]
  let card = cards[0]
  window.Element.prototype.getBoundingClientRect = function box() {
    if (this.classList?.contains("de-ann-composer")) return { x: card.left, y: card.top, ...card, right: card.left + card.width, bottom: card.top + card.height }
    return real.call(this)
  }
  try {
    const anchor = { top: 100, bottom: 140 }
    const open = openOnLede()
    let face = open.querySelector(".de-ann-composer-avatar")
    assert.deepEqual([face.style.left, face.style.top, face.style.bottom], ["-22px", "auto", "-22px"], "the card hangs under the lede, and the avatar is not on its bottom-left corner")
    const top = card.top + card.height + 22 - 36
    assert.ok(top >= anchor.bottom, `the avatar (top ${top}) covers the lede (bottom ${anchor.bottom})`)
    // Typing re-seats it as the card grows, on the side chosen when it opened.
    open.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }))
    assert.deepEqual([face.style.top, face.style.bottom], ["auto", "-22px"], "a keystroke moved the avatar toward the lede")
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    card = cards[1]
    face = openOnLede().querySelector(".de-ann-composer-avatar")
    assert.deepEqual([face.style.left, face.style.top, face.style.bottom], ["-18px", "-18px", "auto"], "the card hangs over the lede, and the avatar is not on its top-left corner")
    assert.ok(card.top - 18 + 36 <= anchor.top, "the avatar covers the lede from above")
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    card = cards[2]
    face = openOnLede().querySelector(".de-ann-composer-avatar")
    assert.deepEqual([face.style.top, face.style.bottom], ["0px", "auto"], "with no room above, the avatar went toward the lede")
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  } finally {
    window.Element.prototype.getBoundingClientRect = real
    editor.setState({ annotating: false })
  }
})

/*
 * The card is clamped 8px inside the docked panels, but the avatar's room was
 * measured against the window: with the Layers panel open or the rulers on, a
 * note on anything flush with the app's left edge hung the avatar 14px over
 * the panel's rows or the ruler, and on Save the panel, which draws over the
 * overlay layer, cut its after-image as it turned happy (avatar audit, moment
 * 9, round 2). Its room is the canvas now: the edges the card is clamped to.
 */
await check("the avatar never hangs over a docked panel or a ruler, while the note is written or after Save", () => {
  reset()
  const real = window.Element.prototype.getBoundingClientRect
  const root = window.document.documentElement.style
  const size = 36
  const px = (value) => Number.parseFloat(value)
  const rect = (left, top) => ({ x: left, y: top, left, top, width: size, height: size, right: left + size, bottom: top + size })
  let card = null
  window.Element.prototype.getBoundingClientRect = function box() {
    if (this.classList?.contains("de-ann-composer")) return { x: card.left, y: card.top, ...card, right: card.left + card.width, bottom: card.top + card.height }
    if (this.classList?.contains("de-ann-composer-avatar")) {
      const s = this.style
      const on = this.closest(".de-ann-composer")
      // The after-image: on the overlay layer, fixed at the window's origin.
      if (!on) return rect(px(s.left), px(s.top))
      const c = on.getBoundingClientRect()
      return rect(s.left === "auto" ? c.right - px(s.right) - size : c.left + px(s.left), s.top === "auto" ? c.bottom - px(s.bottom) - size : c.top + px(s.top))
    }
    return real.call(this)
  }
  const inside = (face, edges, when) => {
    const r = face.getBoundingClientRect()
    assert.ok(r.left >= edges.left, `${when}: the avatar (left ${r.left}) hangs over the left panel or ruler, which ends at ${edges.left}`)
    assert.ok(r.right <= edges.right, `${when}: the avatar (right ${r.right}) hangs over the right panel, which starts at ${edges.right}`)
    assert.ok(r.top >= edges.top, `${when}: the avatar (top ${r.top}) hangs over the top ruler, which ends at ${edges.top}`)
  }
  // The lede flush with the app's left edge; seats as [left, right, top, bottom].
  const scenes = [
    // The Layers panel open: the card hangs under the lede, held 8px off the
    // panel. The bottom-right corner, a step past Save note's corner.
    { name: "Layers open", insets: [260, 0, 0], lede: [260, 100], card: { left: 268, top: 148, width: 280, height: 120 }, seat: ["auto", "-26px", "auto", "-26px"] },
    // The rulers alone: the card hangs over the lede at the canvas's top-left.
    { name: "the rulers on", insets: [20, 0, 20], lede: [20, 158], card: { left: 28, top: 30, width: 280, height: 120 }, seat: ["auto", "-18px", "0px", "auto"] },
    // A canvas with no room on either side: inside the card's edge, and at
    // the foot the longer step, under the hint.
    { name: "a narrow canvas", insets: [260, 1024 - 560, 0], lede: [260, 100], card: { left: 268, top: 148, width: 280, height: 120 }, seat: ["0px", "auto", "auto", "-26px"] },
  ]
  try {
    for (const scene of scenes) {
      const [left, right, top] = scene.insets
      root.setProperty("--de-left", `${left}px`)
      root.setProperty("--de-right", `${right}px`)
      root.setProperty("--de-top", `${top}px`)
      CORNERS.set(lede, scene.lede)
      card = scene.card
      const edges = { left, right: window.innerWidth - right, top }
      const open = openOnLede()
      const face = open.querySelector(".de-ann-composer-avatar")
      assert.deepEqual([face.style.left, face.style.right, face.style.top, face.style.bottom], scene.seat, `${scene.name}: not the corner with room`)
      inside(face, edges, `${scene.name}, writing`)
      saveIn(open, `A note with ${scene.name}`)
      const [after] = avatars()
      assert.ok(after && layer.contains(after), `${scene.name}: no after-image on the overlay layer`)
      inside(after, edges, `${scene.name}, after Save`)
      editor.setState({ annotating: false })
    }
  } finally {
    window.Element.prototype.getBoundingClientRect = real
    for (const name of ["--de-left", "--de-right", "--de-top"]) root.removeProperty(name)
    CORNERS.set(lede, [10, 100])
    editor.setState({ annotating: false })
  }
})

/*
 * The floating bottom toolbar is chrome over the canvas like a panel, but an
 * island, and the seat ignored it: a card whose foot ended within 26px of the
 * bar, or over it, put the avatar on a toolbar button while the note was
 * written, and its after-image, on the overlay layer under the bar, was cut or
 * hidden whole (avatar audit, composer round 3). The seats are tried in order
 * now: the away corner left, right, the middle of the left side, of the right,
 * the corner inside the card's edge, else none, against the card at its
 * tallest. Here the window is jsdom's 1024 × 768 and the bar is the 364 × 40
 * the editor draws, centred, 12px off the foot.
 */
await check("the avatar never lies on the toolbar, while the note is written or after Save, and a card far from it sits as before", async () => {
  reset()
  const real = window.Element.prototype.getBoundingClientRect
  const root = window.document.documentElement.style
  const realWidth = window.innerWidth
  const size = 36
  const px = (value) => Number.parseFloat(value)
  const rect = (left, top, width = size, height = size) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height })
  // The field's ceiling, from the editor's own stylesheet: the card is chosen
  // a seat against its tallest, and this harness mounts no stylesheet.
  const ceiling = /\.de-ann-composer-text \{[^}]*?max-height: (\d+px)/.exec(editor.annotationsCss)?.[1]
  assert.ok(ceiling, "the field has no max-height to grow to")
  const sheet = window.document.createElement("style")
  sheet.textContent = `.de-ann-composer-text { max-height: ${ceiling}; }`
  window.document.head.append(sheet)
  const bar = window.document.createElement("div")
  bar.className = "de-toolbar"
  window.document.body.append(bar)
  let barBox = rect(330, 716, 364, 40)
  let card = null
  // The lede as wide as the browser check's paragraph (300px), so the card's
  // right side lies under it too.
  window.Element.prototype.getBoundingClientRect = function box() {
    if (this === bar) return barBox
    if (this === lede) {
      const [left, top] = CORNERS.get(lede)
      return rect(left, top, 300, 40)
    }
    if (this.classList?.contains("de-ann-composer")) return rect(card.left, card.top, card.width, card.height)
    if (this.classList?.contains("de-ann-composer-avatar")) {
      const s = this.style
      if (s.display === "none") return rect(0, 0, 0, 0)
      const on = this.closest(".de-ann-composer")
      if (!on) return rect(px(s.left), px(s.top))
      const c = on.getBoundingClientRect()
      return rect(s.left === "auto" ? c.right - px(s.right) - size : c.left + px(s.left), s.top === "auto" ? c.bottom - px(s.bottom) - size : c.top + px(s.top))
    }
    return real.call(this)
  }
  const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  const offBar = (face, when) => {
    const r = face.getBoundingClientRect()
    if (!r.width) return
    assert.ok(!meets(r, barBox), `${when}: the avatar (${r.left},${r.top} to ${r.right},${r.bottom}) lies on the toolbar (${barBox.left},${barBox.top} to ${barBox.right},${barBox.bottom})`)
  }
  const seatOf = (face) => [face.style.left, face.style.right, face.style.top, face.style.bottom]
  const close = () => window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  // Seats as [left, right, top, bottom]. Every card is 280 × 118 and hangs
  // 8px under the lede (120 × 40), so the away corner is at the foot.
  const scenes = [
    // The audit's first case: the foot 10px above the bar, over its span.
    // Both foot corners reach into it, and the middle of a side, held from
    // the card's top, would ride up onto the lede and its pin once the card
    // grows past the window's foot (re-review, round 4). The upper end of the
    // left side, held from the foot: 28px out, level with the field's top.
    { name: "the foot 10px above the bar", lede: [400, 540], card: { left: 400, top: 588 }, seat: ["-28px", "auto", "auto", "74px"] },
    // Clear of the bar now, 40px above it, but not once the note grows: the
    // foot corner would ride down into the bar as the person typed.
    { name: "the foot 40px above the bar", lede: [400, 510], card: { left: 400, top: 558 }, seat: ["-28px", "auto", "auto", "74px"] },
    // The audit's second case: the foot 20px past the bar's top (the card
    // covering the bar was so before the avatar).
    { name: "the foot over the bar", lede: [400, 570], card: { left: 400, top: 618 }, seat: ["-28px", "auto", "auto", "74px"] },
    // A coding agent's panel: 620 wide, the inspector at 236, the bar across
    // the whole canvas. No room on the left for a corner or a side; the right
    // side's middle would ride up onto the lede: its upper end, foot-held.
    { name: "a 620px window", width: 620, insets: [0, 236], bar: rect(12, 716, 360, 40), lede: [20, 540], card: { left: 20, top: 588 }, seat: ["auto", "-28px", "auto", "74px"] },
    // Low, but beside the bar: today's seat.
    { name: "low beside the bar", lede: [40, 540], card: { left: 40, top: 588 }, seat: ["-22px", "auto", "auto", "-22px"] },
  ]
  try {
    for (const scene of scenes) {
      const [left, right] = scene.insets ?? [0, 0]
      Object.defineProperty(window, "innerWidth", { value: scene.width ?? realWidth, configurable: true, writable: true })
      root.setProperty("--de-left", `${left}px`)
      root.setProperty("--de-right", `${right}px`)
      barBox = scene.bar ?? rect(330, 716, 364, 40)
      CORNERS.set(lede, scene.lede)
      card = { ...scene.card, width: 280, height: 118 }
      const open = openOnLede()
      const face = open.querySelector(".de-ann-composer-avatar")
      assert.deepEqual(seatOf(face), scene.seat, `${scene.name}: not the first seat that has room and clears the bar`)
      offBar(face, `${scene.name}, writing`)
      // Typing never moves it: not a keystroke, not the card at its tallest
      // (grown down to the window's foot, then up, as \`settle\` holds it).
      open.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }))
      assert.deepEqual(seatOf(face), scene.seat, `${scene.name}: a keystroke moved the avatar`)
      const grown = 118 + 200 - 40
      card = { ...card, top: Math.min(card.top, 768 - 8 - grown), height: grown }
      open.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }))
      assert.equal(seatOf(face)[0], scene.seat[0], `${scene.name}: the card's growth moved the avatar to another seat`)
      offBar(face, `${scene.name}, the card at its tallest`)
      card = { ...scene.card, width: 280, height: 118 }
      open.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }))
      saveIn(open, `A note with ${scene.name}`)
      const [after] = avatars()
      if (after) offBar(after, `${scene.name}, after Save`)
      editor.setState({ annotating: false })
    }

    // Far from the bar, the very seat it had with no bar at all.
    Object.defineProperty(window, "innerWidth", { value: realWidth, configurable: true, writable: true })
    root.setProperty("--de-left", "0px")
    root.setProperty("--de-right", "0px")
    CORNERS.set(lede, [400, 100])
    card = { left: 400, top: 148, width: 280, height: 118 }
    bar.remove()
    let face = openOnLede().querySelector(".de-ann-composer-avatar")
    const before = { seat: seatOf(face), box: face.getBoundingClientRect() }
    close()
    window.document.body.append(bar)
    barBox = rect(330, 716, 364, 40)
    const open = openOnLede()
    face = open.querySelector(".de-ann-composer-avatar")
    assert.deepEqual({ seat: seatOf(face), box: face.getBoundingClientRect() }, before, "a card far from the bar moved its avatar")
    assert.deepEqual(before.seat, ["-22px", "auto", "auto", "-22px"])

    // The window resizes and the bar comes under it: it moves once, with no
    // transition, and aims its eyes at the field again.
    face.setAttribute("data-emotion", "idle")
    barBox = rect(380, 260, 364, 40)
    window.dispatchEvent(new window.Event("resize"))
    await settle()
    assert.notDeepEqual(seatOf(face), before.seat, "a resize that put the bar under the avatar left it there")
    offBar(face, "after a resize")
    assert.equal(face.style.transition, "", "the move after a resize is animated")
    assert.equal(face.getAttribute("data-emotion"), "look", "the avatar did not look at the field again from its new seat")

    // The bar moved over it with no notice (a drag): at Save, no after-image,
    // and the note is saved all the same.
    barBox = face.getBoundingClientRect()
    saveIn(open, "Saved under the bar")
    assert.ok(editor.annotations().some((note) => note.comment === "Saved under the bar"), "the save waited on the avatar")
    assert.equal(avatars().length, 0, "the after-image played under the toolbar")
    editor.setState({ annotating: false })

    // No seat clears it: no avatar for this card, and none after Save.
    CORNERS.set(lede, [400, 560])
    card = { left: 400, top: 608, width: 280, height: 118 }
    barBox = rect(300, 560, 500, 200)
    face = openOnLede().querySelector(".de-ann-composer-avatar")
    assert.equal(face.style.display, "none", "an avatar showed on a card with no seat off the bar")
    saveIn(window.document.querySelector(".de-ann-composer"), "No room at all")
    assert.equal(avatars().length, 0, "a card with no seat still played an after-image")
  } finally {
    window.Element.prototype.getBoundingClientRect = real
    Object.defineProperty(window, "innerWidth", { value: realWidth, configurable: true, writable: true })
    for (const name of ["--de-left", "--de-right", "--de-top"]) root.removeProperty(name)
    bar.remove()
    sheet.remove()
    CORNERS.set(lede, [10, 100])
    editor.setState({ annotating: false })
  }
})

/*
 * A side seat held from the card's top rode up with the card: once the note
 * grew past the window's foot, `settle` lifted the card over its own target
 * and the avatar landed on the target's top-left corner, where the pin goes.
 * Its happy after-image then played on the new pin and hid half its number,
 * and with earlier notes on the target it covered their pins while the note
 * was written (re-review, round 4). The target and every disc on it, where
 * the pin layout puts them, are kept off now over the whole sweep to the
 * tallest card, and the side seats held from the foot come before none.
 */
await check("the avatar never meets the target or a pin on it, also once the card grows over it, and still shows when a seat is clean", async () => {
  reset()
  const real = window.Element.prototype.getBoundingClientRect
  const size = 36
  const px = (value) => Number.parseFloat(value)
  const rect = (left, top, width = size, height = size) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height })
  const ceiling = /\.de-ann-composer-text \{[^}]*?max-height: (\d+px)/.exec(editor.annotationsCss)?.[1]
  const sheet = window.document.createElement("style")
  sheet.textContent = `.de-ann-composer-text { max-height: ${ceiling}; }`
  window.document.head.append(sheet)
  const bar = window.document.createElement("div")
  bar.className = "de-toolbar"
  window.document.body.append(bar)
  const barBox = rect(330, 716, 364, 40)
  const ledeAt = [400, 540]
  let card = { left: 400, top: 588, width: 280, height: 118 }
  window.Element.prototype.getBoundingClientRect = function box() {
    if (this === bar) return barBox
    if (this === lede) return rect(ledeAt[0], ledeAt[1], 300, 40)
    if (this.classList?.contains("de-ann-composer")) return rect(card.left, card.top, card.width, card.height)
    if (this.classList?.contains("de-ann-composer-avatar")) {
      const s = this.style
      if (s.display === "none") return rect(0, 0, 0, 0)
      const on = this.closest(".de-ann-composer")
      if (!on) return rect(px(s.left), px(s.top))
      const c = on.getBoundingClientRect()
      return rect(s.left === "auto" ? c.right - px(s.right) - size : c.left + px(s.left), s.top === "auto" ? c.bottom - px(s.bottom) - size : c.top + px(s.top))
    }
    return real.call(this)
  }
  const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  const at = (r) => `${r.left},${r.top} to ${r.right},${r.bottom}`
  /** Each painted pin's disc, from where the layout wrote it. */
  const discs = () => pins().map((pin) => ({ text: pin.textContent, box: rect(px(pin.style.left), px(pin.style.top), 22, 22) }))
  /** Writes one line, grows the card to its tallest (lifted by `settle` over the lede), Saves; returns every box the avatar had. */
  const writeTall = (when) => {
    card = { left: 400, top: 588, width: 280, height: 118 }
    const open = openOnLede()
    const face = open.querySelector(".de-ann-composer-avatar")
    assert.notEqual(face.style.display, "none", `${when}: no avatar, though the foot-held side seat is clean`)
    const seen = [{ when: `${when}, one line`, box: face.getBoundingClientRect() }]
    const grown = 118 + 200 - 40
    card = { left: 400, top: 768 - 8 - grown, width: 280, height: grown }
    open.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }))
    seen.push({ when: `${when}, the card at its tallest`, box: face.getBoundingClientRect() })
    saveIn(open, `Tall note ${when}`)
    const [after] = avatars()
    if (after) seen.push({ when: `${when}, after Save`, box: after.getBoundingClientRect() })
    return { seen, after }
  }
  try {
    CORNERS.set(lede, ledeAt)
    // A fresh target: the pin this save adds is the only one.
    const fresh = writeTall("fresh")
    for (const { when, box } of fresh.seen) {
      assert.ok(!meets(box, rect(ledeAt[0], ledeAt[1], 300, 40)), `${when}: the avatar (${at(box)}) lies on the lede`)
      assert.ok(!meets(box, barBox), `${when}: the avatar (${at(box)}) lies on the toolbar`)
    }
    assert.ok(fresh.after, "the save had no after-image, though its seat is clean")
    await settle()
    const [disc] = discs()
    assert.ok(disc, "the note painted no pin")
    for (const { when, box } of fresh.seen) assert.ok(!meets(box, disc.box), `${when}: the avatar (${at(box)}) lies on the new pin (${at(disc.box)})`)
    editor.setState({ annotating: false })

    // Earlier notes on the target: their pins are kept off while writing too.
    reset()
    card = { left: 400, top: 588, width: 280, height: 118 }
    noteOn(lede, "First")
    noteOn(lede, "Second")
    await settle()
    const earlier = discs()
    assert.equal(earlier.length, 2, "the two earlier notes did not paint two pins")
    const pinned = writeTall("with two pins")
    await settle()
    for (const { when, box } of pinned.seen) {
      assert.ok(!meets(box, rect(ledeAt[0], ledeAt[1], 300, 40)), `${when}: the avatar (${at(box)}) lies on the lede`)
      for (const pin of discs()) assert.ok(!meets(box, pin.box), `${when}: the avatar (${at(box)}) lies on pin ${pin.text} (${at(pin.box)})`)
    }
    editor.setState({ annotating: false })
  } finally {
    window.Element.prototype.getBoundingClientRect = real
    bar.remove()
    sheet.remove()
    CORNERS.set(lede, [10, 100])
    editor.setState({ annotating: false })
  }
})

/*
 * The last seat, inside the card's edge, lay over the field's top-left border
 * and its focus ring when the card hung above its target (`top: -18px`), and
 * with no room above it sat wholly inside the card, on the field (re-review,
 * round 4, LOW). At the top it stops at the field's edge now, 28px out, as a
 * side seat does, and needs that much room above the card; with none, no seat.
 */
await check("in a narrow canvas the inside seat above the card stops at the field's edge, or there is none", () => {
  reset()
  const real = window.Element.prototype.getBoundingClientRect
  const root = window.document.documentElement.style
  const size = 36
  const px = (value) => Number.parseFloat(value)
  const rect = (left, top, width = size, height = size) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height })
  let card = null
  window.Element.prototype.getBoundingClientRect = function box() {
    if (this.classList?.contains("de-ann-composer")) return rect(card.left, card.top, card.width, card.height)
    if (this.classList?.contains("de-ann-composer-text")) return rect(card.left + 8, card.top + 8, card.width - 16, card.height - 56)
    if (this.classList?.contains("de-ann-composer-avatar")) {
      const s = this.style
      if (s.display === "none") return rect(0, 0, 0, 0)
      const on = this.closest(".de-ann-composer")
      if (!on) return rect(px(s.left), px(s.top))
      const c = on.getBoundingClientRect()
      return rect(s.left === "auto" ? c.right - px(s.right) - size : c.left + px(s.left), s.top === "auto" ? c.bottom - px(s.bottom) - size : c.top + px(s.top))
    }
    return real.call(this)
  }
  const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  try {
    // A 300px canvas between the Layers panel and the inspector: no room for
    // a corner or a side, on the left or the right.
    root.setProperty("--de-left", "260px")
    root.setProperty("--de-right", `${1024 - 560}px`)
    CORNERS.set(lede, [260, 400])
    card = { left: 268, top: 400 - 8 - 120, width: 280, height: 120 }
    let open = openOnLede()
    let face = open.querySelector(".de-ann-composer-avatar")
    assert.deepEqual([face.style.left, face.style.right, face.style.top, face.style.bottom], ["0px", "auto", "-28px", "auto"], "not the inside seat, 28px out at the top")
    const field = open.querySelector("textarea").getBoundingClientRect()
    assert.ok(!meets(face.getBoundingClientRect(), field), "the avatar lies on the field")
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    // No room above the card: no seat at all, and no after-image.
    CORNERS.set(lede, [260, 100])
    card = { left: 268, top: 8, width: 280, height: 84 }
    open = openOnLede()
    face = open.querySelector(".de-ann-composer-avatar")
    assert.equal(face.style.display, "none", "with no room above, the avatar sat on the field")
    saveIn(open, "Narrow, no room")
    assert.equal(avatars().length, 0, "a card with no seat played an after-image")
  } finally {
    window.Element.prototype.getBoundingClientRect = real
    for (const name of ["--de-left", "--de-right"]) root.removeProperty(name)
    CORNERS.set(lede, [10, 100])
    editor.setState({ annotating: false })
  }
})

/*
 * The target is kept off only while the card hangs clear of it. A card that
 * fits neither below nor above its target lies over it (a section, an image,
 * a page wrapper taller than the window), and every seat met the target:
 * the avatar left its corner, or the card had none (lead's review of the
 * round 4 fix). Over its target, the card keeps the seat it had before the
 * target was a box to avoid; pins and chrome are still kept off.
 */
await check("a card that lies over its target keeps the corner it had, and only a pin, its own new one included, moves it; a card clear of its target still keeps off it", async () => {
  reset()
  const real = window.Element.prototype.getBoundingClientRect
  // The field's ceiling, so the seats are judged over the card's growth.
  const ceiling = /\.de-ann-composer-text \{[^}]*?max-height: (\d+px)/.exec(editor.annotationsCss)?.[1]
  const sheet = window.document.createElement("style")
  sheet.textContent = `.de-ann-composer-text { max-height: ${ceiling}; }`
  window.document.head.append(sheet)
  const size = 36
  const px = (value) => Number.parseFloat(value)
  const rect = (left, top, width = size, height = size) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height })
  let ledeBox = rect(0, 0, 1024, 2000)
  let card = null
  window.Element.prototype.getBoundingClientRect = function box() {
    if (this === lede) return ledeBox
    if (this.classList?.contains("de-ann-composer")) return rect(card.left, card.top, card.width, card.height)
    if (this.classList?.contains("de-ann-composer-avatar")) {
      const s = this.style
      if (s.display === "none") return rect(0, 0, 0, 0)
      const on = this.closest(".de-ann-composer")
      if (!on) return rect(px(s.left), px(s.top))
      const c = on.getBoundingClientRect()
      return rect(s.left === "auto" ? c.right - px(s.right) - size : c.left + px(s.left), s.top === "auto" ? c.bottom - px(s.bottom) - size : c.top + px(s.top))
    }
    return real.call(this)
  }
  const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  const seatOf = (face) => [face.style.left, face.style.right, face.style.top, face.style.bottom]
  const close = () => window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  try {
    // A: a page wrapper taller than the window. `place` puts the card at the
    // window's top-left, over it; the foot-right corner, as before.
    ledeBox = rect(0, 0, 1024, 2000)
    card = { left: 8, top: 8, width: 280, height: 125 }
    let open = openOnLede()
    let face = open.querySelector(".de-ann-composer-avatar")
    assert.notEqual(face.style.display, "none", "A: a card over a page-sized target has no avatar")
    assert.deepEqual(seatOf(face), ["auto", "-26px", "auto", "-26px"], "A: not the corner the card had before the target was avoided")
    saveIn(open, "A note on the whole page")
    assert.equal(avatars().length, 1, "A: no after-image for a card over its target")
    editor.setState({ annotating: false })

    // B: a section the card's lower part lies over, its first line 240px
    // down (its padding), so its pin lands below where the foot-left corner
    // goes even as the note grows: that corner, as before, though it lies on
    // the section.
    reset()
    ledeBox = rect(100, 120, 800, 600)
    lede.style.paddingTop = "240px"
    card = { left: 100, top: 8, width: 280, height: 125 }
    open = openOnLede()
    face = open.querySelector(".de-ann-composer-avatar")
    assert.deepEqual(seatOf(face), ["-22px", "auto", "auto", "-22px"], "B: the avatar left the corner it had for a side")
    const cornerB = face.getBoundingClientRect()
    assert.ok(meets(cornerB, ledeBox), "B: the corner does not lie on the section; the scene proves nothing")
    saveIn(open, "B, padded")
    let [after] = avatars()
    assert.ok(after, "B: no after-image for a card over its target")
    await settle()
    let disc = rect(px(pins()[0].style.left), px(pins()[0].style.top), 22, 22)
    assert.ok(!meets(after.getBoundingClientRect(), disc), "B: the after-image lies on the new pin")
    editor.setState({ annotating: false })

    // B with its first line at the top: the pin this Save adds lands on the
    // foot-left corner, so the next seat, the foot-right corner; the same
    // with an earlier note's pin there.
    reset()
    lede.style.paddingTop = ""
    // A pixel taller, so the pin layout measures its room again (it keeps a
    // reading while the element's size holds).
    ledeBox = rect(100, 120, 800, 601)
    open = openOnLede()
    face = open.querySelector(".de-ann-composer-avatar")
    assert.deepEqual(seatOf(face), ["auto", "-26px", "auto", "-26px"], "B, flush: with the new pin on the foot-left corner, not the next seat")
    saveIn(open, "B, flush")
    ;[after] = avatars()
    await settle()
    disc = rect(px(pins()[0].style.left), px(pins()[0].style.top), 22, 22)
    assert.ok(meets(cornerB, disc), `B, flush: the new pin (${disc.left},${disc.top}) is not on the foot-left corner; the scene proves nothing`)
    assert.ok(after && !meets(after.getBoundingClientRect(), disc), "B, flush: the after-image is missing or on the new pin")
    editor.setState({ annotating: false })
    open = openOnLede()
    face = open.querySelector(".de-ann-composer-avatar")
    assert.deepEqual(seatOf(face), ["auto", "-26px", "auto", "-26px"], "B, flush: with an earlier pin on the foot-left corner, not the next seat")
    assert.ok(!meets(face.getBoundingClientRect(), disc), "B, flush: the avatar lies on the earlier pin")
    close()
    editor.setState({ annotating: false })

    // A card clear of its target, as in the audit (the lede above it): the
    // seat still keeps off the target as the card grows over it.
    reset()
    ledeBox = rect(400, 100, 300, 40)
    card = { left: 400, top: 148, width: 280, height: 118 }
    open = openOnLede()
    face = open.querySelector(".de-ann-composer-avatar")
    assert.deepEqual(seatOf(face), ["-22px", "auto", "auto", "-22px"], "a card clear of its target lost its seat")
    close()
  } finally {
    window.Element.prototype.getBoundingClientRect = real
    sheet.remove()
    lede.style.paddingTop = ""
    editor.setState({ annotating: false })
  }
})

/*
 * A long note lifts the card (`settle`); cut back, the card keeps the lifted
 * top and its foot rises, and a seat held from the foot rose with it onto the
 * target and its pin. The avatar gets out of the way there: hidden while its
 * box meets what it keeps off, back when clear, with no new seat and nothing
 * animated (lead's decision on the round 4 open question).
 */
await check("a card cut back after a lift hides its avatar while it would cover the target or a pin, and shows it again when clear", async () => {
  reset()
  const real = window.Element.prototype.getBoundingClientRect
  const size = 36
  const px = (value) => Number.parseFloat(value)
  const rect = (left, top, width = size, height = size) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height })
  const ceiling = /\.de-ann-composer-text \{[^}]*?max-height: (\d+px)/.exec(editor.annotationsCss)?.[1]
  const sheet = window.document.createElement("style")
  sheet.textContent = `.de-ann-composer-text { max-height: ${ceiling}; }`
  window.document.head.append(sheet)
  const bar = window.document.createElement("div")
  bar.className = "de-toolbar"
  window.document.body.append(bar)
  const barBox = rect(330, 716, 364, 40)
  const ledeBox = rect(400, 540, 300, 40)
  let card = { left: 400, top: 588, width: 280, height: 118 }
  window.Element.prototype.getBoundingClientRect = function box() {
    if (this === bar) return barBox
    if (this === lede) return ledeBox
    if (this.classList?.contains("de-ann-composer")) return rect(card.left, card.top, card.width, card.height)
    if (this.classList?.contains("de-ann-composer-avatar")) {
      const s = this.style
      if (s.display === "none") return rect(0, 0, 0, 0)
      const on = this.closest(".de-ann-composer")
      if (!on) return rect(px(s.left), px(s.top))
      const c = on.getBoundingClientRect()
      return rect(s.left === "auto" ? c.right - px(s.right) - size : c.left + px(s.left), s.top === "auto" ? c.bottom - px(s.bottom) - size : c.top + px(s.top))
    }
    return real.call(this)
  }
  const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  const type = (open) => open.querySelector("textarea").dispatchEvent(new window.Event("input", { bubbles: true }))
  try {
    const open = openOnLede()
    const face = open.querySelector(".de-ann-composer-avatar")
    const seat = [face.style.left, face.style.right, face.style.top, face.style.bottom]
    assert.deepEqual(seat, ["-28px", "auto", "auto", "74px"], "not the foot-held side seat")
    // Grown until `settle` lifted the top to 520, then cut back to one line:
    // the foot rises to 638 and the seat with it, onto the lede.
    card = { left: 400, top: 520, width: 280, height: 240 }
    type(open)
    assert.notEqual(face.style.display, "none", "hidden while clear of everything")
    card = { left: 400, top: 520, width: 280, height: 118 }
    type(open)
    assert.ok(meets(rect(372, 638 - 74 - size), ledeBox), "the shrunk seat does not reach the lede; the scene proves nothing")
    assert.equal(face.style.display, "none", "the avatar stayed on the lede after the note was cut back")
    assert.deepEqual([face.style.left, face.style.right, face.style.top, face.style.bottom], seat, "hiding chose a new seat")
    assert.equal(face.style.transition, "", "hiding is animated")
    // Grown again: clear, so it shows, on the same seat.
    card = { left: 400, top: 520, width: 280, height: 240 }
    type(open)
    assert.notEqual(face.style.display, "none", "the avatar did not come back once clear")
    // Cut back and saved while hidden: no after-image, the note saved.
    card = { left: 400, top: 520, width: 280, height: 118 }
    type(open)
    saveIn(open, "Cut back, then saved")
    assert.ok(editor.annotations().some((note) => note.comment === "Cut back, then saved"), "the save waited on the avatar")
    assert.equal(avatars().length, 0, "an after-image played on the lede")
  } finally {
    window.Element.prototype.getBoundingClientRect = real
    bar.remove()
    sheet.remove()
    editor.setState({ annotating: false })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
