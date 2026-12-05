/**
 * Rulers on the canvas's top and left edges (`shell/rulers.ts`).
 *
 * The chrome boots the way `src/index.ts` boots it: the shell, the bar, the
 * canvas lane (whose selection painter hands the rulers their band) and the
 * rulers, in the shell's own slots. jsdom draws nothing, so each `<canvas>`
 * gets a context that records what it was asked to draw, and the cases read
 * the ticks, numbers and band from that record.
 *
 * Usage: node test/rulers-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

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

const dom = new JSDOM('<!doctype html><html><head></head><body><main id="app"><div id="card">Card</div></main></body></html>', {
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.Element.prototype.setPointerCapture = function setPointerCapture() {}
window.Element.prototype.releasePointerCapture = function releasePointerCapture() {}
window.document.elementsFromPoint = () => []
/* The rail spans the window; the panels measure what is left of it. See `resize-cases`. */
Object.defineProperty(window.Element.prototype, "clientWidth", {
  configurable: true,
  get() {
    return this.classList?.contains("de-rail") ? window.innerWidth : 0
  },
})
globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
  }
}

/*
 * A 2D context that records. Each paint asks for the context again, so the
 * record on a canvas is always its last paint.
 */
window.HTMLCanvasElement.prototype.getContext = function getContext() {
  const ops = []
  let fill = ""
  let shift = { x: 0, y: 0, rotate: 0 }
  this.__ops = ops
  this.__paints = (this.__paints ?? 0) + 1
  return {
    get fillStyle() {
      return fill
    },
    set fillStyle(value) {
      fill = value
    },
    font: "",
    textBaseline: "",
    setTransform() {},
    clearRect() {
      ops.length = 0
    },
    fillRect(x, y, width, height) {
      ops.push({ op: "rect", x, y, width, height, fill })
    },
    measureText: (text) => ({ width: text.length * 6 }),
    save() {},
    restore() {
      shift = { x: 0, y: 0, rotate: 0 }
    },
    translate(x, y) {
      shift = { ...shift, x: shift.x + x, y: shift.y + y }
    },
    rotate(angle) {
      shift = { ...shift, rotate: angle }
    },
    fillText(text, x, y) {
      ops.push({ op: "text", text, x: x + shift.x, y: y + shift.y, rotate: shift.rotate, fill })
    },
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
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
  "AbortController",
  "AbortSignal",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
for (const key of ["addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, key, { value: window[key].bind(window), configurable: true, writable: true })
}
const serve = async () => ({ ok: true, status: 200, json: async () => ({}) })
globalThis.fetch = serve
window.fetch = serve

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { mountShell } from "./src/shell/shell"
      export { createContext } from "./src/core/context"
      export { installCanvas } from "./src/canvas/index"
      export { installRulers, guideLines } from "./src/shell/rulers"
      export { collect as snapCandidates } from "./src/canvas/snapping"
      export { getState, setState, setChromeHidden } from "./src/core/store"
      export { tokens } from "./src/core/tokens"
      export { shellCss } from "./src/core/css"
      export { runCommand } from "./src/core/commands"
      export { annotations, followPage } from "./src/annotations/store"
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

const bridge = {
  elementInfo: () => null,
  send() {},
  toast() {},
  subscribe: () => () => {},
  store: {
    setActiveTool() {},
    onStateChange() {},
    getCanvasTransform: () => ({ x: 0, y: 0, scale: 1 }),
    viewportToPage: (x, y) => ({ x, y }),
    pageToViewport: (x, y) => ({ x, y }),
  },
}

editor.setState({ layersOpen: false, inspectorOpen: false, chromeHidden: false, interactive: false })
/*
 * A reload of a page that had the rulers on: the shell reads the choice back
 * in its own first inset write. `src/index.ts` awaits the host's hydration
 * between `mountShell` and `installRulers`, so a choice read only by the
 * rulers would make the room a frame or more late, and the page would jump.
 */
const boot = { before: editor.getState().rulers }
window.localStorage.setItem("designlayer:rulers", "on")
const shell = editor.mountShell()
boot.after = editor.getState().rulers
boot.top = window.document.documentElement.style.getPropertyValue("--de-top")
const context = editor.createContext(bridge, shell.slots)
editor.installCanvas(context)
editor.installRulers(context)

const frame = () => new Promise((resolve) => window.requestAnimationFrame(() => setTimeout(resolve, 0)))
const frames = async (count = 3) => {
  for (let index = 0; index < count; index += 1) await frame()
}
const html = () => window.document.documentElement.style
const rulers = () => window.document.querySelector(".de-rulers")
const canvases = () => [...window.document.querySelectorAll(".de-rulers canvas.de-ruler")]
const texts = (canvas) => (canvas.__ops ?? []).filter((op) => op.op === "text")
const rects = (canvas) => (canvas.__ops ?? []).filter((op) => op.op === "rect")
const t = editor.tokens

const scrollTo = (x, y) => {
  Object.defineProperty(window, "scrollX", { value: x, configurable: true })
  Object.defineProperty(window, "scrollY", { value: y, configurable: true })
  window.dispatchEvent(new window.Event("scroll"))
}

// ───────────────────────────────────────────────────────────── cases ───

console.log("\nRulers")

await check("the stored choice is back on the next load, before the host hydrates", () => {
  assert.equal(boot.before, false, "the rulers start on with nothing stored")
  assert.equal(boot.after, true, "the shell did not read a stored \"on\" back")
  assert.equal(boot.top, "20px", "the room waited for the rulers lane, which installs after hydration")
})

await check("⇧R's command switches them and keeps the choice; on they take 20px from the top and the left", async () => {
  editor.runCommand("view.rulers")
  assert.equal(editor.getState().rulers, false)
  assert.equal(window.localStorage.getItem("designlayer:rulers"), "off")
  await frames()
  assert.equal(rulers().hidden, true, "the rulers show while off")
  assert.equal(html().getPropertyValue("--de-top"), "0px")
  editor.setState({ layersOpen: true })
  const panel = Number.parseFloat(html().getPropertyValue("--de-left"))
  assert.ok(panel > 0, "the left panel holds no room, so the case proves nothing about adding to it")
  editor.runCommand("view.rulers")
  assert.equal(window.localStorage.getItem("designlayer:rulers"), "on")
  assert.equal(html().getPropertyValue("--de-top"), "20px")
  assert.equal(html().getPropertyValue("--de-left"), `${panel + 20}px`)
  assert.equal(rulers().hidden, false)
  await frames()
  const [top, side] = canvases()
  assert.equal(top.style.left, `${panel + 20}px`)
  assert.equal(top.style.height, "20px")
  assert.equal(side.style.left, `${panel}px`)
  assert.equal(side.style.top, "20px")
  assert.equal(side.style.width, "20px")
  editor.setState({ rulers: false })
  assert.equal(html().getPropertyValue("--de-top"), "0px")
  assert.equal(html().getPropertyValue("--de-left"), `${panel}px`)
  assert.equal(rulers().hidden, true)
  editor.setState({ layersOpen: false })
})

await check("hidden with the editor, room and all; in canvas view not drawn, room kept", async () => {
  editor.setState({ rulers: true })
  editor.setChromeHidden(true)
  assert.equal(rulers().hidden, true, "the rulers stayed over a hidden editor")
  assert.equal(html().getPropertyValue("--de-top"), "0px", "a hidden editor kept the rulers' room")
  editor.setChromeHidden(false)
  assert.equal(rulers().hidden, false, "the rulers did not come back with the editor")
  assert.equal(html().getPropertyValue("--de-top"), "20px")
  editor.setState({ canvasView: true })
  assert.equal(rulers().hidden, true, "the rulers were drawn over the board")
  assert.equal(html().getPropertyValue("--de-top"), "20px", "the live page relaid out when the board opened")
  editor.setState({ canvasView: false })
  assert.equal(rulers().hidden, false)
  editor.setState({ rulers: false })
})

await check("ticks and numbers are page coordinates and follow the scroll", async () => {
  editor.setState({ rulers: true })
  scrollTo(230, 0)
  await frames()
  const [top] = canvases()
  const majors = rects(top).filter((op) => op.height === 20 && op.width === 1 && op.fill === t.color.borderInteractive)
  assert.equal(majors[0]?.x, 70, "the first major tick is not page 300")
  assert.equal(texts(top)[0]?.text, "300")
  assert.equal(texts(top)[0]?.x, 72, "a number does not start 2px after its tick")
  assert.equal(texts(top)[0]?.fill, t.color.textDim)
  const mids = rects(top).filter((op) => op.height === 8 && op.fill === t.color.borderInteractive)
  const minors = rects(top).filter((op) => op.height === 4 && op.fill === t.color.borderInteractive)
  assert.equal(mids[0]?.x, 20, "the first mid tick is not page 250")
  assert.equal(minors[0]?.x, 0, "the minor ticks are not every 10px from page 230")
  assert.ok(rects(top).some((op) => op.fill === t.color.border && op.y === 19 && op.height === 1), "no inner hairline")
  scrollTo(0, 0)
  await frames()
  assert.equal(texts(top)[0]?.text, "0")
  const [, side] = canvases()
  const label = texts(side).find((op) => op.text === "100")
  assert.ok(label, "the left ruler has no 100")
  assert.equal(label.rotate, -Math.PI / 2, "the left ruler's numbers do not read bottom to top")
  // Below its tick: the text starts at 102 and, read upward, ends at 102 + its width.
  assert.equal(label.y, 102 + 18)
  assert.equal(label.x, 2)
  editor.setState({ rulers: false })
})

await check("the selection is a band on both rulers, its numbers outside it", async () => {
  editor.setState({ rulers: true })
  scrollTo(0, 0)
  const card = window.document.getElementById("card")
  // Page (120, 340), 200 × 80, inside insets of 20 on the left and the top.
  card.getBoundingClientRect = () => ({ x: 140, y: 360, left: 140, top: 360, right: 340, bottom: 440, width: 200, height: 80 })
  editor.setState({ selection: [{ element: card, key: "card", tagName: "div", componentName: "" }] })
  await frames(5)
  const [top, side] = canvases()
  const bandNumbers = (canvas) => texts(canvas).filter((op) => op.fill === t.color.accentText).map((op) => op.text)
  assert.deepEqual(bandNumbers(top), ["120", "320"])
  assert.deepEqual(bandNumbers(side), ["340", "420"])
  const startNumber = texts(top).find((op) => op.text === "120")
  assert.equal(startNumber.x, 120 - 2 - 18, "the start number is not 2px before the start line")
  assert.equal(texts(top).find((op) => op.text === "320").x, 322, "the end number is not 2px after the end line")
  const wash = rects(top).find((op) => op.fill === t.color.selectionSurface)
  assert.deepEqual([wash.x, wash.width, wash.height], [120, 200, 20])
  const lines = rects(top).filter((op) => op.fill === t.color.accent)
  assert.deepEqual(lines.map((op) => op.x), [120, 319])
  // "100" would run 102..120 and touch the band's "120" at 100..118.
  assert.equal(texts(top).find((op) => op.text === "100"), undefined, "a plain number collides with a band number")
  assert.ok(texts(top).some((op) => op.text === "200"), "a plain number inside the band was dropped")

  editor.setState({ annotating: true })
  await frames(5)
  assert.deepEqual(bandNumbers(top), [], "the band stayed while the selection outline is hidden")
  editor.setState({ annotating: false, selection: [] })
  await frames(5)
  assert.deepEqual(bandNumbers(top), [])
  editor.setState({ rulers: false })
})

// ───────────────────────────────────────────────────────────── guides ───

console.log("\nGuides")

const KEY = "designlayer:guides:/"
const card = window.document.getElementById("card")
/** Select the card at page (120, 340), `height` tall, inside insets of 20 on the left and the top. */
const selectCard = async (height = 80) => {
  card.getBoundingClientRect = () => ({ x: 140, y: 360, left: 140, top: 360, right: 340, bottom: 360 + height, width: 200, height })
  editor.setState({ selection: [] })
  editor.setState({ selection: [{ element: card, key: "card", tagName: "div", componentName: "" }] })
  await frames(5)
}
const pointer = (type, target, x, y, buttons = 1) => {
  const event = new window.PointerEvent(type, { clientX: x, clientY: y, button: 0, buttons, pointerId: 7, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
}
const guideLines = () => [...window.document.querySelectorAll(".de-ruler-guide")]
const badge = () => window.document.querySelector(".de-rulers .de-badge--measure")
const corner = () => window.document.querySelector(".de-ruler-corner")
const stored = () => window.localStorage.getItem(KEY)
const onRulers = async () => {
  editor.setState({ rulers: true, annotating: false, interactive: false })
  scrollTo(0, 0)
  await frames()
}
/** The page's list is read when the page is entered: leave it and come back, as a reload would. */
const reread = async () => {
  await onRulers()
  window.history.pushState({}, "", "/elsewhere")
  scrollTo(0, 1)
  await frames()
  window.history.pushState({}, "", "/")
  scrollTo(0, 0)
  await frames()
}

await check("a drag from the top ruler makes a horizontal guide that snaps to the selection", async () => {
  window.localStorage.removeItem(KEY)
  await onRulers()
  await selectCard()
  const [top] = canvases()
  pointer("pointerdown", top, 300, 10)
  const [line] = guideLines()
  assert.ok(line, "the press made no guide")
  assert.equal(line.getAttribute("data-axis"), "y")
  assert.ok(line.hasAttribute("data-removing"), "a new guide over its ruler is not in the removing state")
  pointer("pointermove", window, 300, 363)
  assert.equal(line.hasAttribute("data-removing"), false)
  assert.equal(badge().hidden, false, "no badge while the guide moves")
  assert.equal(badge().textContent, "Y 340", "the guide did not snap to the selection's top edge")
  assert.equal(badge().getAttribute("aria-hidden"), "true")
  // Its line is the strip's 1px content box, 4px in: the strip starts 4px above the line.
  assert.equal(line.style.top, `${360 - 4}px`)
  pointer("pointerup", window, 300, 363, 0)
  assert.equal(badge().hidden, true, "the badge stayed after the release")
  assert.equal(stored(), '[{"axis":"y","at":340}]')
})

await check("the nearest of the selection's start, centre and end wins, not the first", async () => {
  window.localStorage.removeItem(KEY)
  await reread()
  await selectCard(6)
  const [top] = canvases()
  pointer("pointerdown", top, 300, 10)
  // 4px from the top edge (360), 1px from the centre (363), 2px from the end (366).
  pointer("pointermove", window, 300, 364)
  assert.equal(badge().textContent, "Y 343")
  pointer("pointerup", window, 300, 364, 0)
  assert.equal(stored(), '[{"axis":"y","at":343}]')
})

await check("a click on a ruler makes no guide", async () => {
  window.localStorage.setItem(KEY, "[]")
  await reread()
  const [, side] = canvases()
  pointer("pointerdown", side, 10, 300)
  pointer("pointermove", window, 11, 301)
  pointer("pointerup", window, 11, 301, 0)
  assert.equal(guideLines().length, 0, "a click left a guide")
  assert.equal(stored(), "[]", "a click wrote the page's guides")
})

await check("a vertical guide from the left ruler, and dropped back on its ruler it goes", async () => {
  window.localStorage.removeItem(KEY)
  await reread()
  editor.setState({ selection: [] })
  await frames()
  const [, side] = canvases()
  pointer("pointerdown", side, 10, 300)
  pointer("pointermove", window, 220, 300)
  assert.equal(badge().textContent, "X 200")
  pointer("pointerup", window, 220, 300, 0)
  assert.equal(stored(), '[{"axis":"x","at":200}]')
  const [line] = guideLines()
  assert.equal(line.getAttribute("data-axis"), "x")
  pointer("pointerdown", line, 220, 300)
  pointer("pointermove", window, 10, 300)
  assert.ok(line.hasAttribute("data-removing"), "over its ruler the guide is not removing")
  assert.equal(badge().textContent, "Remove")
  pointer("pointerup", window, 10, 300, 0)
  assert.equal(guideLines().length, 0)
  assert.equal(stored(), null, "the emptied list left its key")
})

await check("Escape puts a moved guide back, and nothing is saved", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100}]')
  await reread()
  const [line] = guideLines()
  assert.equal(line.style.top, `${100 + 20 - 4}px`, "the stored guide is not where it was kept")
  pointer("pointerdown", line, 300, 120)
  pointer("pointermove", window, 300, 200)
  assert.equal(badge().textContent, "Y 180")
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  assert.equal(guideLines()[0].style.top, `${100 + 20 - 4}px`, "Escape left the guide where it was dragged")
  assert.equal(badge().hidden, true)
  assert.equal(stored(), '[{"axis":"y","at":100}]')
  // A press that never travels changes nothing either.
  pointer("pointerdown", guideLines()[0], 300, 120)
  pointer("pointerup", window, 300, 121, 0)
  assert.equal(stored(), '[{"axis":"y","at":100}]')
})

const escape = () => window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
const hideAndShow = async () => {
  editor.setChromeHidden(true)
  editor.setChromeHidden(false)
  await frames()
}

await check("Escape takes a new guide away, and hiding the editor mid-drag cancels like Escape", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100}]')
  await reread()
  editor.setState({ selection: [] })
  pointer("pointerdown", canvases()[0], 300, 10)
  pointer("pointermove", window, 300, 250)
  assert.equal(guideLines().length, 2)
  escape()
  assert.equal(guideLines().length, 1, "Escape kept a new guide")
  assert.equal(badge().hidden, true)
  pointer("pointerdown", guideLines()[0], 300, 120)
  pointer("pointermove", window, 300, 300)
  await hideAndShow()
  assert.equal(guideLines()[0].style.top, `${100 + 20 - 4}px`, "a moved guide stayed where the hide caught it")
  assert.equal(badge().hidden, true, "the badge outlived the hide")
  pointer("pointerdown", canvases()[0], 300, 10)
  pointer("pointermove", window, 300, 250)
  await hideAndShow()
  assert.equal(guideLines().length, 1, "a new guide outlived the hide")
  assert.equal(stored(), '[{"axis":"y","at":100}]', "a cancelled drag saved")
})

await check("a guide dropped past the right panel or the window's bottom goes", async () => {
  window.localStorage.setItem(KEY, "[]")
  await reread()
  editor.setState({ inspectorOpen: true })
  await frames()
  try {
    const right = Number.parseFloat(html().getPropertyValue("--de-right"))
    assert.ok(right > 0, "the right panel holds no room, so the case proves nothing")
    const pastPanel = window.innerWidth - right + 5
    pointer("pointerdown", canvases()[1], 10, 300)
    pointer("pointermove", window, pastPanel, 300)
    assert.equal(badge().textContent, "Remove", "past the right panel's edge the guide is not removing")
    pointer("pointerup", window, pastPanel, 300, 0)
    pointer("pointerdown", canvases()[0], 300, 10)
    pointer("pointermove", window, 300, window.innerHeight + 5)
    assert.equal(badge().textContent, "Remove", "past the window's bottom the guide is not removing")
    pointer("pointerup", window, 300, window.innerHeight + 5, 0)
    assert.equal(guideLines().length, 0)
    assert.equal(stored(), null, "the emptied list left its key")
  } finally {
    editor.setState({ inspectorOpen: false })
    await frames()
  }
})

await check("a guide scrolled out of the canvas is hidden, and the badge stays inside the canvas", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100},{"axis":"x","at":40}]')
  await reread()
  scrollTo(0, 200)
  await frames()
  assert.deepEqual(guideLines().map((line) => line.hidden), [true, false], "a guide above the canvas still shows")
  scrollTo(100, 0)
  await frames()
  assert.deepEqual(guideLines().map((line) => line.hidden), [false, true], "a guide left of the canvas still shows")
  scrollTo(0, 0)
  await frames()
  editor.setState({ selection: [] })
  // Up against the top ruler and the window's right edge: the badge is clamped to both.
  pointer("pointerdown", canvases()[0], 300, 10)
  pointer("pointermove", window, window.innerWidth - 4, 25)
  assert.equal(badge().textContent, "Y 5")
  assert.equal(badge().style.transform, `translate(${window.innerWidth}px, 20px)`)
  escape()
})

await check("a hash route keeps its own guides, switched by hashchange alone", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100}]')
  window.localStorage.setItem("designlayer:guides:/#/a", '[{"axis":"y","at":50},{"axis":"x","at":60}]')
  await reread()
  assert.equal(guideLines().length, 1)
  window.location.hash = "#/a"
  await new Promise((resolve) => setTimeout(resolve, 20))
  await frames()
  assert.equal(guideLines().length, 2, "the hash route's guides did not load")
  window.history.pushState({}, "", "/")
  scrollTo(0, 0)
  await frames()
  window.localStorage.removeItem("designlayer:guides:/#/a")
})

await check("a guide dropped on another guide's line takes its place, so one removal clears the line", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100}]')
  await reread()
  editor.setState({ selection: [] })
  pointer("pointerdown", canvases()[0], 300, 10)
  pointer("pointermove", window, 300, 120)
  pointer("pointerup", window, 300, 120, 0)
  assert.equal(stored(), '[{"axis":"y","at":100}]', "two guides were kept on one line")
  assert.equal(guideLines().length, 1)
})

/*
 * Every host scroll and resize queued a frame whose paint returned at once
 * while nothing showed. The other lanes on the page ask for frames on a
 * scroll too, so the rulers' share is read as the difference: one frame with
 * the rulers on, none off, hidden or under the board.
 */
await check("with the rulers off, hidden or under the board, a scroll asks for no frame of theirs", async () => {
  const real = globalThis.requestAnimationFrame
  const askedOnScroll = async (change) => {
    change()
    await frames()
    let asked = 0
    globalThis.requestAnimationFrame = (fn) => {
      asked += 1
      return real(fn)
    }
    try {
      window.dispatchEvent(new window.Event("scroll"))
    } finally {
      globalThis.requestAnimationFrame = real
    }
    await frames()
    return asked
  }
  const off = await askedOnScroll(() => editor.setState({ rulers: false }))
  const on = await askedOnScroll(() => editor.setState({ rulers: true }))
  const hidden = await askedOnScroll(() => editor.setChromeHidden(true))
  editor.setChromeHidden(false)
  const board = await askedOnScroll(() => editor.setState({ canvasView: true }))
  editor.setState({ canvasView: false })
  assert.equal(on - off, 1, `a scroll asked for ${on} frames with the rulers on and ${off} with them off`)
  assert.equal(hidden, off, `a scroll asked for ${hidden} frames over a hidden editor, ${off} with the rulers off`)
  assert.equal(board, off, `a scroll asked for ${board} frames under the board, ${off} with the rulers off`)
  // Shown again, they paint at once with what changed meanwhile: a page scrolled while they were off.
  editor.setState({ rulers: false })
  await frames()
  scrollTo(230, 0)
  editor.setState({ rulers: true })
  await frames()
  assert.equal(texts(canvases()[0])[0]?.text, "300", "the rulers came back with the scroll they missed")
  scrollTo(0, 0)
  await frames()
  editor.setState({ rulers: false })
})

await check("a scroll repaints the rulers without rewriting the corner", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100}]')
  await reread()
  const watch = new window.MutationObserver(() => {})
  watch.observe(corner(), { attributes: true, attributeFilter: ["aria-disabled", "data-de-tip", "tabindex"] })
  scrollTo(0, 5)
  await frames()
  scrollTo(0, 0)
  await frames()
  assert.equal(watch.takeRecords().length, 0, "the corner's tip and state were rewritten on a scroll")
  watch.disconnect()
  assert.ok(editor.shellCss.includes(".de-ruler-corner:focus-visible {"), "the corner wears the browser's ring, not the chrome's")
})

await check("with the rulers on, the ten-tool bar's gap gives up their 20px too", () => {
  // At 620px with a 236px inspector this is a 2px gap: a 346px pill, clamped 26px from the window's left, clear of the ruler.
  assert.ok(
    editor.shellCss.includes("(100vw - var(--de-bar-left) - var(--de-bar-right) - var(--de-top, 0px) - 352px) / 9"),
    "the bar's gap ignores the left ruler, so a clamped pill covers its foot"
  )
})

await check("guides take the pointer only in Inspect, and a ruler press does nothing outside it", async () => {
  await onRulers()
  assert.ok(rulers().hasAttribute("data-live"), "guides are not live in Inspect")
  editor.setState({ annotating: true })
  assert.equal(rulers().hasAttribute("data-live"), false, "guides take the pointer in Notes")
  const before = guideLines().length
  pointer("pointerdown", canvases()[0], 300, 10)
  assert.equal(guideLines().length, before, "a press on a ruler in Notes made a guide")
  editor.setState({ annotating: false, interactive: true })
  assert.equal(rulers().hasAttribute("data-live"), false, "guides take the pointer in Interactive")
  editor.setState({ interactive: false })
  assert.ok(rulers().hasAttribute("data-live"))
  assert.ok(editor.shellCss.includes(".de-rulers[data-live] .de-ruler-guide { pointer-events: auto; }"))
  assert.match(editor.shellCss, /\.de-ruler-guide \{[^}]*pointer-events: none;/)
})

/*
 * The overlay paints and hit-tests in tree order: nothing in it has a z-index
 * (`css/canvas.ts`), and a ruler root is fixed, so its own stacking context.
 * A guide snaps onto the selection's edge, right over that edge's handles,
 * and was last in the overlay, so a press on the north handle moved the
 * guide. Guides now lie under every handle and band; the rulers, the corner
 * and the badge still lie over them, so a frame scrolled under a ruler never
 * draws on it.
 */
await check("a guide lies under the resize and spacing handles; the rulers and the badge lie over them", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":340}]')
  await reread()
  await selectCard()
  const overlay = window.document.querySelector(".de-overlay-layer")
  const [line] = guideLines()
  assert.ok(line, "no guide on the card's top edge")
  const guides = line.parentElement
  const bars = canvases()[0].parentElement
  const before = (a, b) => Boolean(a.compareDocumentPosition(b) & window.Node.DOCUMENT_POSITION_FOLLOWING)
  assert.equal(guides.parentElement, overlay, "the guides are not a layer of the overlay")
  assert.equal(bars.parentElement, overlay, "the rulers are not a layer of the overlay")
  const others = [...overlay.querySelectorAll(".de-handle-hit, .de-space-layer, .de-space-handle, .de-outline, .de-badge")].filter(
    (node) => !bars.contains(node)
  )
  assert.ok(others.some((node) => node.matches(".de-handle-hit")) && others.some((node) => node.matches(".de-space-handle")), "no handles in the overlay, so the case proves nothing")
  for (const node of others) {
    assert.ok(before(guides, node), `a guide lies over .${node.classList[0]}`)
    assert.ok(before(node, bars), `.${node.classList[0]} lies over the rulers`)
  }
  assert.ok(bars.contains(badge()), "the guide's badge left the rulers' layer")
  for (const selector of [".de-rulers", ".de-handle-hit", ".de-space-layer", ".de-space-handle", ".de-outline"]) {
    assert.doesNotMatch(editor.shellCss, new RegExp(`(^|\\n)${selector.replace(".", "\\.")} \\{[^}]*z-index`), `${selector} has a z-index, so tree order no longer decides`)
  }
  // The guide in hand rides with the rulers, so it shows over a ruler as it is dropped there; set down, it is under the handles again.
  pointer("pointerdown", line, 300, 360)
  assert.equal(guideLines()[0].parentElement, bars, "the guide in hand is under the rulers")
  pointer("pointermove", window, 300, 10)
  assert.equal(badge().textContent, "Remove")
  pointer("pointermove", window, 300, 400)
  pointer("pointerup", window, 300, 400, 0)
  assert.equal(guideLines()[0].parentElement, guides, "a guide set down lies over the handles")
  assert.equal(stored(), '[{"axis":"y","at":380}]')
  // Both layers show, hide and take the pointer together.
  editor.setState({ annotating: true })
  assert.deepEqual([guides, bars].map((node) => node.hasAttribute("data-live")), [false, false])
  editor.setState({ annotating: false })
  assert.deepEqual([guides, bars].map((node) => node.hasAttribute("data-live")), [true, true])
  editor.setChromeHidden(true)
  assert.deepEqual([guides, bars].map((node) => node.hidden), [true, true], "a layer stayed over a hidden editor")
  editor.setChromeHidden(false)
  assert.deepEqual([guides, bars].map((node) => node.hidden), [false, false])
  window.localStorage.removeItem(KEY)
})

/*
 * The note pins and ink have a rung of their own in the overlay
 * (`.de-ann-layer`), so a pin scrolled under the top ruler drew over it and
 * took a press there. The rulers are the canvas's frame: their root takes the
 * next rung, while the guides' root keeps tree order under the handles.
 */
await check("the rulers, the corner and the guide in hand lie over the note pins and ink; the guides do not", async () => {
  await onRulers()
  const bars = canvases()[0].parentElement
  const guides = [...window.document.querySelectorAll(".de-rulers")].find((node) => node !== bars)
  assert.ok(bars.classList.contains("de-rulers--bars"), "the rulers' root has no rung of its own")
  assert.ok(bars.contains(corner()) && bars.contains(badge()))
  assert.equal(guides.classList.contains("de-rulers--bars"), false, "the guides rose over the handles")
  const rung = (selector) => Number(new RegExp(`(?:^|\\n)${selector.replace(/[.-]/g, "\\$&")} \\{[^}]*z-index: (\\d+)`).exec(editor.shellCss)?.[1])
  assert.ok(rung(".de-ann-layer") > 0, "the pins' rung moved; re-read this case")
  assert.ok(rung(".de-rulers--bars") > rung(".de-ann-layer"), "a pin under a ruler still draws over it")
})

await check("the corner clears on a double-click or a keyboard press, and not on a click", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100},{"axis":"x","at":40}]')
  await reread()
  assert.equal(guideLines().length, 2)
  assert.equal(corner().getAttribute("aria-label"), "Clear guides")
  assert.equal(corner().getAttribute("data-de-tip"), "Clear guides · Double-click")
  assert.equal(corner().getAttribute("aria-disabled"), "false")
  assert.equal(corner().tabIndex, 0)
  corner().dispatchEvent(new window.MouseEvent("click", { detail: 1, bubbles: true }))
  assert.equal(guideLines().length, 2, "a single click cleared the guides")
  corner().dispatchEvent(new window.MouseEvent("dblclick", { detail: 2, bubbles: true }))
  assert.equal(guideLines().length, 0, "a double-click did not clear")
  assert.equal(stored(), null, "the cleared list left its key")
  assert.equal(corner().getAttribute("aria-disabled"), "true")
  assert.equal(corner().tabIndex, -1, "the corner is a Tab stop with nothing to clear")
  assert.equal(corner().getAttribute("data-de-tip"), "Clear guides · Drag from a ruler to add a guide")
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100}]')
  await reread()
  corner().dispatchEvent(new window.MouseEvent("click", { detail: 0, bubbles: true }))
  assert.equal(guideLines().length, 0, "Enter on the corner did not clear")
})

await check("guides are kept per page", async () => {
  window.localStorage.removeItem(KEY)
  window.history.pushState({}, "", "/a")
  window.localStorage.setItem("designlayer:guides:/a", '[{"axis":"y","at":50}]')
  window.localStorage.setItem("designlayer:guides:/b", "[]")
  scrollTo(0, 0)
  await frames()
  assert.equal(guideLines().length, 1, "the page's own guides did not load")
  window.history.pushState({}, "", "/b")
  scrollTo(0, 1)
  await frames()
  assert.equal(guideLines().length, 0, "another page's guides showed")
  window.history.back()
  await new Promise((resolve) => setTimeout(resolve, 20))
  await frames()
  assert.equal(window.location.pathname, "/a")
  assert.equal(guideLines().length, 1, "going back did not bring the page's guides")
  window.history.pushState({}, "", "/")
  scrollTo(0, 0)
  await frames()
})

/*
 * A router's pushState fires no event the rulers hear (no scroll, resize,
 * popstate or hashchange), so the last page's guides stayed drawn and moves
 * snapped to them until one of those happened.
 */
await check("after a router's pushState the guides are the new page's: at the next read, and drawn at the notes' page poll", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100}]')
  window.localStorage.setItem("designlayer:guides:/second", '[{"axis":"x","at":60},{"axis":"y","at":300}]')
  window.localStorage.setItem("designlayer:guides:/third", '[{"axis":"y","at":50}]')
  await reread()
  // The notes' store has read this page, as it has once the pins painted.
  editor.annotations()
  assert.deepEqual(editor.guideLines(), { x: [], y: [120] })
  window.history.pushState({}, "", "/second")
  assert.deepEqual(editor.guideLines(), { x: [80], y: [320] }, "a move snaps to the last page's guides")
  await frames()
  assert.deepEqual(guideLines().map((line) => line.getAttribute("data-axis")), ["x", "y"], "the last page's guides are still drawn")
  // With nothing reading the guides, the canvas's quarter-second poll calls followPage when the pathname moves.
  window.history.pushState({}, "", "/third")
  editor.followPage()
  await frames()
  assert.equal(guideLines().length, 1, "the drawn guides did not follow the notes' page poll")
  assert.equal(guideLines()[0].style.top, `${50 + 20 - 4}px`)
  window.history.pushState({}, "", "/")
  scrollTo(0, 0)
  await frames()
  for (const route of ["/second", "/third"]) window.localStorage.removeItem(`designlayer:guides:${route}`)
})

/*
 * Guides live in the host app's own localStorage, one key per page. Written
 * as "[]" once emptied, every page that ever had a guide kept its key there.
 */
await check("a page whose last guide goes keeps no key in the app's storage, and one that still has guides keeps its list", async () => {
  const keys = () => Object.keys(window.localStorage).filter((name) => name.startsWith("designlayer:guides:"))
  for (const name of keys()) window.localStorage.removeItem(name)
  window.localStorage.setItem(KEY, '[{"axis":"y","at":100},{"axis":"y","at":200}]')
  await reread()
  pointer("pointerdown", guideLines()[0], 300, 120)
  pointer("pointermove", window, 300, 10)
  pointer("pointerup", window, 300, 10, 0)
  assert.equal(stored(), '[{"axis":"y","at":200}]', "the list that still has a guide was not kept")
  pointer("pointerdown", guideLines()[0], 300, 220)
  pointer("pointermove", window, 300, 10)
  pointer("pointerup", window, 300, 10, 0)
  assert.equal(guideLines().length, 0)
  assert.deepEqual(keys(), [], "the emptied list left its key")
  window.localStorage.setItem(KEY, '[{"axis":"x","at":40}]')
  await reread()
  corner().dispatchEvent(new window.MouseEvent("dblclick", { detail: 2, bubbles: true }))
  assert.deepEqual(keys(), [], "the cleared list left its key")
})

await check("stored junk is dropped, and a page holds at most 100 guides", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"z","at":1},{"axis":"x","at":"NaN"},{"axis":"x","at":40},null]')
  await reread()
  assert.equal(guideLines().length, 1)
  const many = Array.from({ length: 150 }, (_, index) => ({ axis: "y", at: index * 10 }))
  window.localStorage.setItem(KEY, JSON.stringify(many))
  await reread()
  assert.equal(guideLines().length, 100)
  pointer("pointerdown", canvases()[0], 300, 10)
  assert.equal(guideLines().length, 100, "a 101st guide was made")
  pointer("pointerup", window, 300, 10, 0)
  window.localStorage.removeItem(KEY)
  editor.setState({ rulers: false })
  await frames()
})

await check("moved and resized elements snap to the guides on screen", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"x","at":480},{"axis":"y","at":200}]')
  await reread()
  assert.deepEqual(editor.guideLines(), { x: [500], y: [220] })
  const candidates = editor.snapCandidates(card)
  assert.ok(candidates.x.some((line) => line.value === 500 && line.from === 20), "a vertical guide is not a candidate below the top ruler")
  assert.ok(candidates.y.some((line) => line.value === 220 && line.from === 20), "a horizontal guide is not a candidate across the canvas")
  // The canvas's vertical centre is below the top ruler too.
  assert.ok(candidates.y.some((line) => line.value === (20 + window.innerHeight) / 2))
  editor.setState({ rulers: false })
  assert.deepEqual(editor.guideLines(), { x: [], y: [] }, "hidden rulers still snap")
  window.localStorage.removeItem(KEY)
})

/*
 * Where two wave-3 fixes meet: a guide on an element's edge, and an absolutely
 * positioned element that now moves by its offsets (`canvas/transform.ts`). The
 * snap still decides the shift, and the release writes that snapped shift to
 * `left`, not to a transform the Position row does not read. The real canvas
 * lane runs here: the press-to-select, the transform and the snapping.
 */
await check("an absolutely positioned element dragged onto a guide snaps to it and writes its offsets, not a transform", async () => {
  window.localStorage.setItem(KEY, '[{"axis":"x","at":480}]')
  await reread()
  const flat = globalThis.DOMMatrixReadOnly
  // The release compares the preview's translate with the start's to know the element moved.
  globalThis.DOMMatrixReadOnly = class {
    constructor(source = "") {
      const found = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/.exec(source)
      this.m41 = found ? Number(found[1]) : 0
      this.m42 = found ? Number(found[2]) : 0
    }
  }
  card.style.cssText = "position: absolute; left: 120px; top: 340px"
  try {
    // Scoped to the app, so the press resolves to the card itself, as a press on a selected layer does.
    editor.setState({ scope: window.document.getElementById("app") })
    await selectCard()
    assert.deepEqual(editor.guideLines(), { x: [500], y: [] })
    // The right edge (page 320) travels 157px, to 3px short of the guide at page 480.
    pointer("pointerdown", card, 200, 400)
    pointer("pointermove", window, 357, 400)
    assert.equal(card.style.transform, "translate(160px, 0px)", "the preview did not snap to the guide")
    pointer("pointerup", window, 357, 400, 0)
    assert.equal(card.style.left, "280px", "the release did not write the snapped shift to left (120 + 160)")
    assert.equal(card.style.top, "340px", "the axis the drag did not move was written")
    assert.equal(card.style.transform, "", "the move went into a transform")
  } finally {
    globalThis.DOMMatrixReadOnly = flat
    card.style.cssText = ""
    editor.setState({ selection: [], scope: null, rulers: false })
    window.localStorage.removeItem(KEY)
    await frames()
  }
})

/*
 * The palette crossfades on <html> for `reveal` when the theme flips. Colors
 * read once, at the first frame of that fade, kept the dark theme's ink on the
 * light ground; they are read on every frame until the fade is over, then the
 * rulers rest again.
 */
await check("a theme switch repaints the rulers through the palette's fade, then they rest", async () => {
  await onRulers()
  const [top] = canvases()
  const at = () => top.__paints
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  await wait(100)
  const resting = at()
  await wait(100)
  assert.equal(at(), resting, "the rulers repaint with nothing changing")
  window.document.documentElement.setAttribute("data-de-theme", "light")
  await wait(Number.parseFloat(t.duration.reveal) / 2)
  assert.ok(at() - resting >= 3, `only ${at() - resting} paints in the first half of the fade`)
  await wait(Number.parseFloat(t.duration.reveal))
  const settled = at()
  await wait(100)
  assert.equal(at(), settled, "the rulers kept repainting after the fade")
  window.document.documentElement.setAttribute("data-de-theme", "dark")
  editor.setState({ rulers: false })
})

await check("the rulers' ink is readable on their ground in both themes", async () => {
  const { parseColor, ratio, over, themeBlock } = await import("../tools/contrast.mjs")
  for (const [name, selector] of [
    ["dark", ':root,\n[data-designlayer][data-de-theme="dark"]'],
    ["light", ':root[data-de-theme="light"]'],
  ]) {
    const palette = themeBlock(editor.shellCss, selector)
    const c = (value) => {
      const parsed = parseColor(value, palette)
      assert.ok(parsed, `${name}: cannot resolve ${value}`)
      return parsed
    }
    const ground = c(t.color.bg)
    const band = over(c(t.color.selectionSurface), ground)
    const pairs = [
      ["textDim on bg", t.color.textDim, ground, 4.5],
      ["accentText on the band", t.color.accentText, band, 4.5],
      ["borderInteractive on bg", t.color.borderInteractive, ground, 3],
    ]
    for (const [pair, ink, under, floor] of pairs) {
      const measured = ratio(over(c(ink), under), under)
      assert.ok(measured >= floor, `${name}: ${pair} is ${measured}:1, under ${floor}`)
    }
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
