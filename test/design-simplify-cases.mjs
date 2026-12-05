/**
 * The simpler Design tab, on the three selections it is judged on.
 *
 * The tab was built to match Figma's panel, so it carried controls that mean
 * nothing on a web page: an X and Y on a paragraph in normal flow, six dead
 * align buttons, a vertical text rail CSS has no property for, an Arrange row
 * with no CSS of its own. This mounts the real inspector over one card (the
 * `simplify` scene of `tools/panel-harness-scene.js`) and pins, for each of
 * the three, exactly which sections and rows the tab draws, in order:
 *
 *  - a paragraph in normal flow: no Position section at all;
 *  - a flex container in a block card: no Position either, and Selection
 *    colors for the colours its children paint;
 *  - an absolutely positioned badge: Position holds only its two offsets, and
 *    no Selection colors repeats its own Fill.
 *
 * Rows the Spacing box model owns (padding, margin, the spacing tokens) are
 * left out of the row lists: another change draws them.
 *
 * Usage: node test/design-simplify-cases.mjs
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

const MARKUP = `<!doctype html><html><body><main id="app">
<article id="card" style="position:relative;display:block;width:360px;margin-top:32px;padding:24px;background:#ffffff;border-radius:16px">
<span id="badge" style="position:absolute;top:-8px;right:-8px;padding:2px 8px;border-radius:999px;background:#2f56c4;color:#ffffff;font-size:12px;font-weight:600;line-height:16px">New</span>
<h3 id="title" style="margin:0;font-size:18px;font-weight:600;color:#0c1014">Team plan</h3>
<p id="text" style="margin:8px 0 0;font-size:14px;line-height:20px;color:#5f6670">Shared libraries, unlimited notes and an agent for every seat.</p>
<div id="stack" style="display:flex;flex-direction:row;align-items:center;gap:8px;margin-top:16px;padding:8px;border-radius:12px;background:#f0f2f5"><button style="padding:6px 12px;border:0;border-radius:8px;background:#2f56c4;color:#ffffff;font:inherit">Start trial</button><button style="padding:6px 12px;border:0;border-radius:8px;background:#ffffff;color:#0c1014;font:inherit">Compare plans</button></div>
</article>
</main></body></html>`

const dom = new JSDOM(MARKUP, { pretendToBeVisual: true, url: "http://localhost/" })
const { window } = dom
window.Element.prototype.getBoundingClientRect = function box() {
  return { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }
}
window.Element.prototype.scrollIntoView = () => {}
globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
  }
}
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "HTMLInputElement",
  "HTMLTextAreaElement", "HTMLSelectElement", "SVGElement", "SVGSVGElement", "Event", "CustomEvent",
  "MouseEvent", "KeyboardEvent", "PointerEvent", "MutationObserver", "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
// A repaint is one macrotask, so a settle is a known number of ticks.
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createContext } from "./src/core/context"
      export { installInspector } from "./src/panels/inspector/index"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const editor = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)

const slot = () => {
  const node = window.document.createElement("div")
  node.setAttribute("data-designlayer", "")
  window.document.body.append(node)
  return node
}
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
const right = slot()
const context = editor.createContext(bridge, { overlay: slot(), toolbar: slot(), left: slot(), right })
editor.installInspector(context)

/** The rows the Spacing box model draws, which another change owns. */
const SPACING_ROW = /^(autolayout\.padding|layout\.spacing)|margin/

async function tab(id) {
  context.select(window.document.getElementById(id))
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  const pane = right.querySelector("#de-tabpanel-design")
  return {
    pane,
    sections: [...pane.querySelectorAll(".de-section-title")].map((node) => node.textContent),
    rows: [...pane.querySelectorAll("[data-de-row]")]
      .map((node) => node.getAttribute("data-de-row"))
      .filter((row) => !SPACING_ROW.test(row)),
    names: [...pane.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label")),
  }
}

/** What no selection may show any more: each had no CSS of its own, or wrote another control's. */
function assertGone({ pane, names }) {
  for (const name of [
    "Bring to front", "Bring forward", "Send backward", "Send to back", "Make parent auto layout",
    "Vertical text alignment", "Align text top", "Align text middle", "Align text bottom", "Don't justify",
  ]) {
    assert.equal(names.includes(name), false, `${name} is still drawn`)
  }
  assert.equal(pane.querySelector('[data-de-row="position.xy"]'), null, "the X/Y readout is still drawn")
  assert.equal(pane.querySelector('[data-de-row="position.arrange"]'), null, "the Arrange row is still drawn")
  assert.equal(pane.querySelector('[data-de-row="type.justify"]'), null, "the Justify row is still drawn")
}

console.log("\nThe three selections the simpler Design tab is judged on")

await check("a paragraph in normal flow shows exactly these sections and rows, and no Position", async () => {
  const view = await tab("text")
  assert.deepEqual(view.sections, ["Layout", "Appearance", "Typography", "Fill", "Stroke", "Effects"])
  assert.deepEqual(view.rows, [
    "layout.size",
    "appearance.main",
    "type.family",
    "type.weight-size",
    "type.spacing",
    "type.alignment",
    "text.paint",
  ])
  assertGone(view)
  assert.equal(view.names.includes("Justify text"), true, "Justify is not on the text alignment rail")
  assert.equal(view.names.includes("Horizontal resizing: Fill container"), true, "a block paragraph does not read Fill")
})

await check("a flex container in a block card shows exactly these sections and rows, and no Position", async () => {
  const view = await tab("stack")
  assert.deepEqual(view.sections, ["Auto layout", "Appearance", "Fill", "Stroke", "Effects", "Selection colors", "Responsive"])
  assert.deepEqual(view.rows, [
    "autolayout.flow",
    "layout.size",
    "autolayout.alignment",
    "autolayout.clip",
    "appearance.main",
    "fill.paint",
    "selcolor.0.paint",
    "selcolor.1.paint",
    "selcolor.2.paint",
    "selcolor.3.paint",
  ])
  assertGone(view)
  assert.equal(view.names.includes("No auto layout"), true, "Flow's first option is not named No auto layout")
})

await check("an absolutely positioned badge shows Position with its two offsets, and no Selection colors", async () => {
  const view = await tab("badge")
  assert.deepEqual(view.sections, ["Position", "Layout", "Appearance", "Typography", "Fill", "Stroke", "Effects"])
  assert.deepEqual(view.rows, [
    "position.offsets",
    "layout.size",
    "appearance.main",
    "type.family",
    "type.weight-size",
    "type.spacing",
    "type.alignment",
    "fill.paint",
    "text.paint",
  ])
  assertGone(view)
  const offsets = view.pane.querySelector('[data-de-row="position.offsets"]')
  assert.deepEqual([...offsets.querySelectorAll(".de-field-label")].map((node) => node.textContent), ["R", "T"])
  assert.deepEqual([...offsets.querySelectorAll("input")].map((node) => node.value), ["-8", "-8"])
  assert.equal(view.pane.querySelector(".de-prow-caption")?.textContent, "Position")
  assert.equal(view.names.includes("Horizontal resizing: Hug contents"), true, "an absolute badge does not read Hug")
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
