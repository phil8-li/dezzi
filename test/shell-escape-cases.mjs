/**
 * Escape never hides the editor.
 *
 * Journey (c), item 4: the first Escape cleared the selection and the next one
 * collapsed the whole editor to the launcher, which a designer pressing Escape
 * twice to "get out" met by accident. Escape now closes and deselects, and
 * nothing more; hiding keeps its written keys (⌘. and \, DESIGN.md's keyboard
 * rules and the shortcuts sheet) and the bar's Hide editor.
 *
 * The canvas lane is mounted with the shell, because deselect is the canvas's
 * half of Escape and a stub would assert the stub.
 *
 * Usage: node test/shell-escape-cases.mjs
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
  '<!doctype html><html><body><main id="app"><button id="cta">Go</button>' +
    '<input id="field" /></main></body></html>',
  { pretendToBeVisual: true, url: "http://localhost/" }
)
const { window } = dom
Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true })
window.document.elementsFromPoint = () => []
window.Element.prototype.getBoundingClientRect = function box() {
  return { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }
}
window.Element.prototype.scrollIntoView = function noop() {}
globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
  }
}
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement", "SVGSVGElement", "Event",
  "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent", "requestAnimationFrame", "cancelAnimationFrame",
  "getComputedStyle", "localStorage",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
globalThis.__DESIGNLAYER_CONFIG__ = {}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createContext } from "./src/core/context"
      export { installToolbar } from "./src/shell/toolbar"
      export { installShortcuts } from "./src/shell/shortcuts"
      export { installWayBack } from "./src/shell/way-back"
      export { installCanvas } from "./src/canvas/index"
      export * as store from "./src/core/store"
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
const { store } = editor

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
const slot = () => {
  const node = window.document.createElement("div")
  node.setAttribute("data-designlayer", "")
  window.document.body.append(node)
  return node
}
const context = editor.createContext(bridge, { overlay: slot(), toolbar: slot(), left: slot(), right: slot() })
editor.installToolbar(context)
editor.installShortcuts(context)
editor.installWayBack()
editor.installCanvas(context)

/**
 * A key pressed with focus on a node of the page, so the capture listeners run
 * before the bubble phase as they do in a browser.
 */
function press(target, init) {
  const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}
const cta = () => window.document.getElementById("cta")
const escape = (target = cta()) => press(target, { key: "Escape" })
const hidden = () => context.getState().chromeHidden

check("with nothing selected, Escape leaves the editor up and the key to the page", () => {
  context.setChromeHidden(false)
  store.setState({ selection: [], scope: null })
  const event = escape()
  assert.equal(hidden(), false, "an Escape with nothing to clear hid the editor")
  assert.equal(event.defaultPrevented, false, "an Escape the editor did nothing with was taken from the page")
})

check("Escape twice after a selection: the first deselects, the second hides nothing", () => {
  context.setChromeHidden(false)
  store.setState({ selection: [{ element: cta() }], scope: null })
  escape()
  assert.deepEqual(context.getState().selection, [], "the first Escape did not clear the selection")
  assert.equal(hidden(), false)
  escape()
  assert.equal(hidden(), false, "the second Escape collapsed the editor to the launcher")
  escape()
  assert.equal(hidden(), false, "a third Escape collapsed it")
})

check("the written keys still hide it: \\ hides, ⌘. shows it again", () => {
  context.setChromeHidden(false)
  store.setState({ selection: [], scope: null })
  press(cta(), { key: "\\", code: "Backslash" })
  assert.equal(hidden(), true, "\\ no longer hides the editor")
  press(cta(), { key: ".", code: "Period", metaKey: true })
  assert.equal(hidden(), false, "⌘. did not bring it back")
  press(cta(), { key: ".", code: "Period", metaKey: true })
  assert.equal(hidden(), true, "⌘. no longer hides the editor")
  press(cta(), { key: ".", code: "Period", metaKey: true })
  assert.equal(hidden(), false)
})

check("a hidden editor gives Escape to the page", () => {
  context.setChromeHidden(true)
  const event = escape()
  assert.equal(event.defaultPrevented, false)
  assert.equal(hidden(), true)
  context.setChromeHidden(false)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
