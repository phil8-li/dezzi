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
      export { installRulers } from "./src/shell/rulers"
      export { getState, setState, setChromeHidden } from "./src/core/store"
      export { tokens } from "./src/core/tokens"
      export { shellCss } from "./src/core/css"
      export { runCommand } from "./src/core/commands"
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
const shell = editor.mountShell()
const context = editor.createContext(bridge, shell.slots)
editor.installCanvas(context)
/*
 * A reload of a page that had the rulers on: the choice is read back while
 * the rulers install, which is the same task as the shell, so the room is
 * there before the first frame.
 */
const boot = { before: editor.getState().rulers }
window.localStorage.setItem("designlayer:rulers", "on")
editor.installRulers(context)
boot.after = editor.getState().rulers
boot.top = window.document.documentElement.style.getPropertyValue("--de-top")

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

await check("the stored choice is back on the next load, before the first frame", () => {
  assert.equal(boot.before, false, "the rulers start on with nothing stored")
  assert.equal(boot.after, true, "a stored \"on\" was not read back")
  assert.equal(boot.top, "20px", "the room was not made in the same task")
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
