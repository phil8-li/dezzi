/**
 * Per-prototype session chrome persistence across page refreshes.
 *
 * Within an active app session (`sessionStorage`), refreshing a prototype must
 * keep:
 *  - the bottom toolbar's dragged position (while a resting bar stays resting),
 *  - which side panels are open (`layersOpen`, `inspectorOpen`), and
 *  - which tab is selected in each panel (`leftTab`, `inspectorTab`).
 *
 * State is keyed per prototype (`appScope`), never by route, so another
 * prototype stays isolated and a fresh app session starts at arrival defaults
 * (inspector open on Design, left panel closed on Layers, toolbar centered).
 *
 * Usage: node test/session-chrome-cases.mjs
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

const dom = new JSDOM(
  '<!doctype html><html><body><main id="app"><button id="cta">Go</button></main></body></html>',
  { pretendToBeVisual: true, url: "http://localhost/home" }
)
const { window } = dom
window.document.elementsFromPoint = () => []
Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true, writable: true })
Object.defineProperty(window, "innerHeight", { value: 900, configurable: true, writable: true })
Object.defineProperty(window.document.documentElement, "clientWidth", { value: 1440, configurable: true })
Object.defineProperty(window.document.documentElement, "clientHeight", { value: 900, configurable: true })

let toolbarBox = { width: 360, height: 40 }
window.Element.prototype.getBoundingClientRect = function box() {
  if (this.classList?.contains("de-toolbar")) {
    const left = Number.parseFloat(this.style.left)
    const top = Number.parseFloat(this.style.top)
    const x = Number.isFinite(left) ? left - toolbarBox.width / 2 : (window.innerWidth - toolbarBox.width) / 2
    const y = Number.isFinite(top) ? top : window.innerHeight - toolbarBox.height - 12
    return {
      x,
      y,
      left: x,
      top: y,
      right: x + toolbarBox.width,
      bottom: y + toolbarBox.height,
      width: toolbarBox.width,
      height: toolbarBox.height,
    }
  }
  return { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }
}

const resizeWatchers = new Set()
let autoDeliverResize = true
class MockResizeObserver {
  constructor(cb) {
    this.cb = cb
    this.targets = new Set()
  }
  observe(target) {
    this.targets.add(target)
    resizeWatchers.add(this)
    if (autoDeliverResize && target?.classList?.contains("de-toolbar")) {
      this.cb([{ target, borderBoxSize: [{ inlineSize: toolbarBox.width, blockSize: toolbarBox.height }] }])
    }
  }
  unobserve(target) {
    this.targets.delete(target)
  }
  disconnect() {
    this.targets.clear()
    resizeWatchers.delete(this)
  }
}
globalThis.ResizeObserver = window.ResizeObserver = MockResizeObserver

function deliverToolbarResize(w, h) {
  toolbarBox = { width: w, height: h }
  for (const watcher of [...resizeWatchers]) {
    for (const target of watcher.targets) {
      if (target?.classList?.contains("de-toolbar")) {
        watcher.cb([{ target, borderBoxSize: [{ inlineSize: w, blockSize: h }] }])
      }
    }
  }
}

globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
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
  "AbortController",
  "AbortSignal",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
for (const key of ["addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, key, { value: window[key].bind(window), configurable: true, writable: true })
}

const requested = []
const serve = async (input) => {
  const pathname = new URL(String(input), "http://localhost").pathname
  requested.push(pathname)
  const payload = pathname.endsWith("/lint/tools")
    ? { tools: [] }
    : pathname.endsWith("/mcp/status")
      ? { url: "http://127.0.0.1:5747/mcp", listening: true, agents: 0, waiting: 0 }
      : { libraries: [] }
  return { ok: true, status: 200, json: async () => payload }
}
globalThis.fetch = serve
window.fetch = serve

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createContext } from "./src/core/context"
      export { mountShell } from "./src/shell/shell"
      export { installToolbar } from "./src/shell/toolbar"
      export { installLeftPanel } from "./src/panels/left"
      export { installInspector } from "./src/panels/inspector/index"
      export { getState, setState } from "./src/core/store"
      export { chromeSessionKey, readChromeSession } from "./src/core/prefs"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const bundleCode = bundled.outputFiles[0].text
let pageCount = 0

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

const frame = () =>
  new Promise((resolve) => window.requestAnimationFrame(() => setTimeout(resolve, 0)))

const point = (target, type, clientX, clientY, pointerId = 1) => {
  target.dispatchEvent(
    new window.PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId,
      clientX,
      clientY,
    })
  )
}

/** Boots a fresh editor module graph against the current `window.sessionStorage`. */
async function mountPage(appConfig = { project: "project-111111111111", url: "http://localhost:3001" }) {
  pageCount += 1
  globalThis.__DEZZI_CONFIG__ = { app: appConfig }
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(`${bundleCode}\n// load ${pageCount}\n`).toString("base64")}`
  )
  globalThis.__DEZZI_CONFIG__ = undefined
  const shell = mod.mountShell()
  const context = mod.createContext(bridge, shell.slots)
  const stopToolbar = mod.installToolbar(context)
  mod.installLeftPanel(context)
  mod.installInspector(context)
  await frame()
  return {
    mod,
    shell,
    context,
    leftPanel: shell.root.querySelector(".de-panel--left"),
    rightPanel: shell.root.querySelector(".de-panel--right"),
    toolbar: shell.slots.toolbar,
    btn: (label) => shell.slots.toolbar.querySelector(`[aria-label="${label}"]`),
    leftTabBtn: (id) => shell.root.querySelector(`#de-left-tab-${id}`),
    rightTabBtn: (id) => shell.root.querySelector(`#de-tab-${id}`),
    unmount() {
      stopToolbar()
      shell.destroy()
    },
  }
}

function resetStorage() {
  window.sessionStorage.clear()
  window.localStorage.clear()
  requested.length = 0
}

console.log("\nSession chrome persistence")

await check("fresh app session opens at arrival defaults and writes nothing to sessionStorage", async () => {
  resetStorage()
  const page = await mountPage()
  try {
    assert.equal(page.mod.getState().layersOpen, false)
    assert.equal(page.mod.getState().inspectorOpen, true)
    assert.equal(page.mod.getState().leftTab, "layers")
    assert.equal(page.mod.getState().inspectorTab, "design")
    assert.equal(page.leftPanel.hidden, true)
    assert.equal(page.rightPanel.hidden, false)
    assert.equal(page.leftTabBtn("layers").getAttribute("aria-selected"), "true")
    assert.equal(page.rightTabBtn("design").getAttribute("aria-selected"), "true")
    assert.equal(page.toolbar.style.left, "")
    assert.equal(page.toolbar.style.top, "")
    assert.equal(window.sessionStorage.getItem(page.mod.chromeSessionKey()), null)
  } finally {
    page.unmount()
  }
})

await check("refresh remembers toolbar position, open side panels, and selected tabs in both panels", async () => {
  resetStorage()
  const first = await mountPage()
  first.btn("Show or hide left panel").click()
  first.leftTabBtn("controls").click()
  first.rightTabBtn("annotations").click()
  // Drag toolbar from default bottom-center up-left.
  point(first.toolbar, "pointerdown", 600, 860)
  point(first.toolbar, "pointermove", 460, 520)
  point(first.toolbar, "pointerup", 460, 520)
  await frame()
  const savedLeft = first.toolbar.style.left
  const savedTop = first.toolbar.style.top
  assert.notEqual(savedLeft, "", "toolbar drag did not move the bar")
  assert.notEqual(savedTop, "", "toolbar drag did not set top")
  assert.equal(window.localStorage.length, 0, "session chrome leaked into localStorage")
  first.unmount()

  // Simulate full reload on another route of the same prototype.
  dom.reconfigure({ url: "http://localhost/settings" })
  const reloaded = await mountPage()
  try {
    assert.equal(reloaded.mod.getState().layersOpen, true)
    assert.equal(reloaded.mod.getState().inspectorOpen, true)
    assert.equal(reloaded.mod.getState().leftTab, "controls")
    assert.equal(reloaded.mod.getState().inspectorTab, "annotations")
    assert.equal(reloaded.leftPanel.hidden, false)
    assert.equal(reloaded.rightPanel.hidden, false)
    assert.equal(reloaded.btn("Show or hide left panel").getAttribute("aria-pressed"), "true")
    assert.equal(reloaded.btn("Show or hide inspector").getAttribute("aria-pressed"), "true")
    assert.equal(reloaded.leftTabBtn("controls").getAttribute("aria-selected"), "true")
    assert.equal(reloaded.leftTabBtn("layers").getAttribute("aria-selected"), "false")
    assert.equal(reloaded.rightTabBtn("annotations").getAttribute("aria-selected"), "true")
    assert.equal(reloaded.rightTabBtn("design").getAttribute("aria-selected"), "false")
    assert.equal(reloaded.toolbar.style.left, savedLeft)
    assert.equal(reloaded.toolbar.style.top, savedTop)
    assert.equal(reloaded.toolbar.style.bottom, "auto")
  } finally {
    reloaded.unmount()
    dom.reconfigure({ url: "http://localhost/home" })
  }
})

await check("closing both panels keeps them closed across refresh and keeps each panel's remembered tab", async () => {
  resetStorage()
  const first = await mountPage()
  first.btn("Show or hide left panel").click()
  first.leftTabBtn("controls").click()
  first.rightTabBtn("system").click()
  first.btn("Show or hide left panel").click()
  first.btn("Show or hide inspector").click()
  assert.equal(first.mod.getState().layersOpen, false)
  assert.equal(first.mod.getState().inspectorOpen, false)
  first.unmount()

  requested.length = 0
  const reloaded = await mountPage()
  try {
    assert.equal(reloaded.mod.getState().layersOpen, false)
    assert.equal(reloaded.mod.getState().inspectorOpen, false)
    assert.equal(reloaded.mod.getState().leftTab, "controls")
    assert.equal(reloaded.mod.getState().inspectorTab, "system")
    assert.equal(reloaded.leftPanel.hidden, true)
    assert.equal(reloaded.rightPanel.hidden, true)
    assert.equal(window.document.documentElement.style.getPropertyValue("--de-left"), "0px")
    assert.equal(window.document.documentElement.style.getPropertyValue("--de-right"), "0px")
    assert.ok(
      requested.some((p) => p.endsWith("/libraries")),
      "Design system libraries still boot when inspector reloads closed on the Design system tab"
    )

    // Reopening reveals the remembered tabs immediately.
    reloaded.btn("Show or hide left panel").click()
    reloaded.btn("Show or hide inspector").click()
    assert.equal(reloaded.leftTabBtn("controls").getAttribute("aria-selected"), "true")
    assert.equal(reloaded.rightTabBtn("system").getAttribute("aria-selected"), "true")
  } finally {
    reloaded.unmount()
  }
})

await check("a resting toolbar stays resting across refresh when only panels and tabs change", async () => {
  resetStorage()
  const first = await mountPage()
  first.btn("Show or hide left panel").click()
  first.rightTabBtn("system").click()
  first.unmount()

  const reloaded = await mountPage()
  try {
    assert.equal(reloaded.mod.getState().layersOpen, true)
    assert.equal(reloaded.mod.getState().inspectorTab, "system")
    assert.equal(reloaded.toolbar.style.left, "")
    assert.equal(reloaded.toolbar.style.top, "")
    assert.equal(reloaded.mod.readChromeSession().toolbarPosition, undefined)
  } finally {
    reloaded.unmount()
  }
})

await check("a dragged toolbar pushed inward by an opening panel keeps its clamped spot across refresh", async () => {
  resetStorage()
  const first = await mountPage()
  // Close inspector, drag toolbar flush to the right edge.
  first.btn("Show or hide inspector").click()
  point(first.toolbar, "pointerdown", 600, 860)
  point(first.toolbar, "pointermove", 5000, 860)
  point(first.toolbar, "pointerup", 5000, 860)
  await frame()
  const rightEdgeLeft = first.toolbar.style.left

  // Opening inspector shoves the toolbar inward; closing inspector leaves it there.
  first.btn("Show or hide inspector").click()
  await frame()
  const shovedLeft = first.toolbar.style.left
  assert.notEqual(shovedLeft, rightEdgeLeft, "opening inspector did not walk the bar inward")
  first.btn("Show or hide inspector").click()
  await frame()
  assert.equal(first.toolbar.style.left, shovedLeft)
  first.unmount()

  const reloaded = await mountPage()
  try {
    assert.equal(reloaded.mod.getState().inspectorOpen, false)
    assert.equal(reloaded.toolbar.style.left, shovedLeft)
  } finally {
    reloaded.unmount()
  }
})

await check("state is isolated per prototype and does not leak between prototypes", async () => {
  resetStorage()
  const protoA = { project: "project-aaaaaaaaaaaa", url: "http://localhost:3001" }
  const protoB = { project: "project-bbbbbbbbbbbb", url: "http://localhost:3002" }

  const pageA = await mountPage(protoA)
  pageA.btn("Show or hide left panel").click()
  pageA.leftTabBtn("controls").click()
  pageA.rightTabBtn("annotations").click()
  point(pageA.toolbar, "pointerdown", 600, 860)
  point(pageA.toolbar, "pointermove", 420, 400)
  point(pageA.toolbar, "pointerup", 420, 400)
  await frame()
  const leftA = pageA.toolbar.style.left
  const topA = pageA.toolbar.style.top
  pageA.unmount()

  // Prototype B opens cleanly at defaults despite sharing sessionStorage.
  const pageB = await mountPage(protoB)
  assert.equal(pageB.mod.getState().layersOpen, false)
  assert.equal(pageB.mod.getState().inspectorOpen, true)
  assert.equal(pageB.mod.getState().leftTab, "layers")
  assert.equal(pageB.mod.getState().inspectorTab, "design")
  assert.equal(pageB.toolbar.style.left, "")
  pageB.rightTabBtn("system").click()
  pageB.unmount()

  // Returning to Prototype A restores A's exact state untouched by B.
  const pageA2 = await mountPage(protoA)
  try {
    assert.equal(pageA2.mod.getState().layersOpen, true)
    assert.equal(pageA2.mod.getState().leftTab, "controls")
    assert.equal(pageA2.mod.getState().inspectorTab, "annotations")
    assert.equal(pageA2.toolbar.style.left, leftA)
    assert.equal(pageA2.toolbar.style.top, topA)
  } finally {
    pageA2.unmount()
  }
})

await check("a new app session (empty sessionStorage) returns to arrival defaults", async () => {
  resetStorage()
  const first = await mountPage()
  first.btn("Show or hide left panel").click()
  first.rightTabBtn("annotations").click()
  first.unmount()

  // Closing the tab / quitting the app clears sessionStorage.
  window.sessionStorage.clear()
  const nextSession = await mountPage()
  try {
    assert.equal(nextSession.mod.getState().layersOpen, false)
    assert.equal(nextSession.mod.getState().inspectorOpen, true)
    assert.equal(nextSession.mod.getState().leftTab, "layers")
    assert.equal(nextSession.mod.getState().inspectorTab, "design")
    assert.equal(nextSession.toolbar.style.left, "")
  } finally {
    nextSession.unmount()
  }
})

await check("corrupt or unknown sessionStorage entries fall back safely without breaking boot", async () => {
  resetStorage()
  const proto = { project: "project-cccccccccccc", url: "http://localhost:3003" }
  window.sessionStorage.setItem("dezzi:session-chrome:project-cccccccccccc", "{not json")
  const badJson = await mountPage(proto)
  assert.equal(badJson.mod.getState().layersOpen, false)
  assert.equal(badJson.mod.getState().inspectorTab, "design")
  badJson.unmount()

  window.sessionStorage.setItem(
    "dezzi:session-chrome:project-cccccccccccc",
    JSON.stringify({
      layersOpen: "yes",
      inspectorOpen: 0,
      leftTab: "removed-tab",
      inspectorTab: "prototype",
      toolbarPosition: { x: "bad", y: null },
    })
  )
  const badShape = await mountPage(proto)
  try {
    assert.equal(badShape.mod.getState().layersOpen, false)
    assert.equal(badShape.mod.getState().inspectorOpen, true)
    assert.equal(badShape.mod.getState().leftTab, "layers")
    assert.equal(badShape.mod.getState().inspectorTab, "design")
    assert.equal(badShape.toolbar.style.left, "")
  } finally {
    badShape.unmount()
  }
})

await check("blocked sessionStorage still boots cleanly and keeps controls working in memory", async () => {
  resetStorage()
  const descriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage")
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    get() {
      throw new window.DOMException("The operation is insecure.", "SecurityError")
    },
  })
  let page
  try {
    page = await mountPage({ project: "project-dddddddddddd", url: "http://localhost:3004" })
    assert.equal(page.mod.getState().layersOpen, false)
    page.btn("Show or hide left panel").click()
    page.rightTabBtn("annotations").click()
    point(page.toolbar, "pointerdown", 600, 860)
    point(page.toolbar, "pointermove", 500, 600)
    point(page.toolbar, "pointerup", 500, 600)
    await frame()
    assert.equal(page.mod.getState().layersOpen, true)
    assert.equal(page.mod.getState().inspectorTab, "annotations")
    assert.notEqual(page.toolbar.style.left, "")
  } finally {
    page?.unmount()
    if (descriptor) Object.defineProperty(window, "sessionStorage", descriptor)
  }
})

await check("a toolbar hidden at 0x0 during initial arrival waits for layout before placing its restored position", async () => {
  resetStorage()
  const proto = { project: "project-eeeeeeeeeeee", url: "http://localhost:3005" }
  window.sessionStorage.setItem(
    "dezzi:session-chrome:project-eeeeeeeeeeee",
    JSON.stringify({ toolbarPosition: { x: 300, y: 200 } })
  )

  let page
  try {
    autoDeliverResize = false
    toolbarBox = { width: 0, height: 0 }
    page = await mountPage(proto)
    // While shell is display:none (0x0), nothing bogus is painted.
    deliverToolbarResize(0, 0)
    assert.equal(page.toolbar.style.left, "", "0x0 layout painted a half-width-offset left")
    assert.equal(page.toolbar.style.top, "")

    // Once real dimensions arrive, the saved box paints with exact center offset (300 + 360/2 = 480).
    deliverToolbarResize(360, 40)
    assert.equal(page.toolbar.style.left, "480px")
    assert.equal(page.toolbar.style.top, "200px")
    assert.equal(page.toolbar.style.bottom, "auto")
  } finally {
    page?.unmount()
    autoDeliverResize = true
    toolbarBox = { width: 360, height: 40 }
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
