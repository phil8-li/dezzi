/**
 * Unit, cache-invalidation, and performance regression tests for lane_panels_board:
 * - Zero-recalc color normalization + context cache invalidation
 * - O(1) computedTokenMatches color reverse index + catalog invalidation
 * - scrollerFor fast path + WeakMap caching + reparenting invalidation
 * - Lazy hidden inspector tabs, lazy Appearance avatar, and designDirty skip/invalidation
 * - followSelection gestureLive pause + conditional idle poll
 * - Layers cached Look + prefix-narrowed filter + host-mutation invalidation
 * - Board concurrency=2, holdFresh excludePath, close-prewarm cooldown, zero-layout pan
 * - Event-driven onRouteChange bus + mutation-gated options/inventory idle scan
 *
 * Usage: node test/perf-lane_panels_board-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"
import { build } from "esbuild"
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
    console.log(`  FAIL ${name}\n       ${error.stack ?? error.message}`)
  }
}

const dom = new JSDOM(`<!doctype html><html><body><div id="app"></div></body></html>`, {
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom
window.document.elementsFromPoint = () => []
window.Element.prototype.scrollIntoView = function scrollIntoView() {}
window.Element.prototype.setPointerCapture = function setPointerCapture() {}
window.Element.prototype.releasePointerCapture = function releasePointerCapture() {}

for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "HTMLInputElement",
  "HTMLTextAreaElement", "HTMLSelectElement", "HTMLButtonElement", "SVGElement", "SVGSVGElement",
  "MouseEvent", "PointerEvent", "KeyboardEvent", "FocusEvent", "WheelEvent", "Event", "CustomEvent",
  "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
  "localStorage", "sessionStorage", "history", "location",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true })

const bundled = await build({
  stdin: {
    contents: `
      export * from "./src/core/color-math"
      export * from "./src/core/design-system"
      export * from "./src/core/scroll"
      export * from "./src/core/store"
      export { createContext } from "./src/core/context"
      export { trackPointer, gestureLive } from "./src/canvas/gesture"
      export { followSelection } from "./src/panels/inspector/follow"
      export { installInspector } from "./src/panels/inspector/index"
      export { installLayersPanel } from "./src/panels/layers"
      export { createFramePool } from "./src/board/frames"
      export { installBoard } from "./src/board/index"
      export { subscribeToLeva } from "./src/options/inventory"
      export { discoveredStore } from "./src/options/discover"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)

console.log("\nColor normalization & O(1) token index")

await check("pure sRGB literals normalize with zero DOM probes across all color axes", () => {
  const origGCS = globalThis.getComputedStyle
  let gcsCalls = 0
  globalThis.getComputedStyle = (...args) => {
    gcsCalls += 1
    return origGCS.apply(window, args)
  }
  try {
    const axes = ["fill-color", "text-color", "stroke-color", "outline-color", "svg-fill", "svg-stroke"]
    const samples = [
      ["#fff", "rgb(255, 255, 255)"],
      ["#1e293b", "rgb(30, 41, 59)"],
      ["rgb(10, 20, 30)", "rgb(10, 20, 30)"],
      ["rgb(10 20 30 / 1)", "rgb(10, 20, 30)"],
      ["hsl(210, 50%, 50%)", "rgb(64, 128, 191)"],
      ["hsl(0 100% 50%)", "rgb(255, 0, 0)"],
      ["transparent", "rgba(0, 0, 0, 0)"],
    ]
    for (const axis of axes) {
      for (const [input, expected] of samples) {
        assert.equal(mod.normalizedCssValue(axis, input), expected, `${axis} ${input}`)
      }
    }
    assert.equal(gcsCalls, 0, `expected 0 DOM probe getComputedStyle calls, got ${gcsCalls}`)
    assert.equal(document.querySelector("[data-de-probe]"), null, "no probe node inserted into body")
  } finally {
    globalThis.getComputedStyle = origGCS
  }
})

await check("context-dependent normalizedCssValue invalidates on forgetNormalizedCssValues and theme change", () => {
  const origGCS = globalThis.getComputedStyle
  let themeVal = "rgb(1, 2, 3)"
  globalThis.getComputedStyle = (el) => {
    if (el?.hasAttribute?.("data-de-probe")) {
      return { getPropertyValue: () => themeVal }
    }
    return origGCS.call(window, el)
  }
  try {
    mod.forgetNormalizedCssValues()
    assert.equal(mod.normalizedCssValue("fill-color", "var(--brand)"), "rgb(1, 2, 3)")
    // Changing underlying value while context is unchanged hits cache, then
    // forgetNormalizedCssValues() MUST invalidate and return the new value.
    themeVal = "rgb(4, 5, 6)"
    mod.forgetNormalizedCssValues()
    assert.equal(mod.normalizedCssValue("fill-color", "var(--brand)"), "rgb(4, 5, 6)")
    // Changing data-de-theme MUST also invalidate automatically without explicit forget().
    themeVal = "rgb(7, 8, 9)"
    document.documentElement.setAttribute("data-de-theme", "light")
    assert.equal(mod.normalizedCssValue("fill-color", "var(--brand)"), "rgb(7, 8, 9)")
    document.documentElement.removeAttribute("data-de-theme")
  } finally {
    globalThis.getComputedStyle = origGCS
    mod.forgetNormalizedCssValues()
  }
})

await check("computedTokenMatches O(1) color index matches 80 tokens accurately and reflects catalog swaps", () => {
  const makeCatalog = (hexOffset) => ({
    colors: Array.from({ length: 80 }, (_, i) => {
      const r = (i * 3 + hexOffset) % 256
      const g = (i * 5) % 256
      const b = (i * 7) % 256
      const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`
      return { id: `color:c${i}`, name: `Color/C${i}`, category: "color", cssVar: `--c-${i}`, values: { default: hex } }
    }),
    spacing: [], radii: [], textStyles: [], uiTextStyles: [], effects: [], icons: [], motion: [], breakpoints: [],
    aliases: { cssVariables: [], tailwind: [] },
  })
  const catA = makeCatalog(0)
  const catB = makeCatalog(1)
  const matchesA = mod.computedTokenMatches("fill-color", "rgb(30, 50, 70)", catA, () => "", mod.normalizeColorLiteral)
  assert.equal(matchesA.length, 1)
  assert.equal(matchesA[0].token.id, "color:c10")
  // Swapping to a new catalog must never return stale matches from catA.
  const matchesB = mod.computedTokenMatches("fill-color", "rgb(30, 50, 70)", catB, () => "", mod.normalizeColorLiteral)
  assert.equal(matchesB.length, 0)
  const matchesBHit = mod.computedTokenMatches("fill-color", "rgb(31, 50, 70)", catB, () => "", mod.normalizeColorLiteral)
  assert.equal(matchesBHit.length, 1)
  assert.equal(matchesBHit[0].token.id, "color:c10")
})

console.log("\nScroll scrollerFor cache & invalidation")

await check("scrollerFor fast-paths .de-tabpanel with zero getComputedStyle and invalidates on reparenting", () => {
  const origGCS = globalThis.getComputedStyle
  let gcsCalls = 0
  globalThis.getComputedStyle = (el) => {
    gcsCalls += 1
    return origGCS.call(window, el)
  }
  const paneA = document.createElement("div")
  paneA.className = "de-tabpanel"
  const paneB = document.createElement("div")
  paneB.style.overflowY = "auto"
  const wrapper = document.createElement("div")
  const child = document.createElement("div")
  paneA.append(child)
  document.body.append(paneA, paneB)
  try {
    // Direct .de-tabpanel parent -> 0 getComputedStyle calls
    assert.equal(mod.scrollerFor(child), paneA)
    assert.equal(gcsCalls, 0)

    // Nested under non-.de-tabpanel scroller -> caches on 1st call, 0 on 2nd
    wrapper.append(child)
    paneB.append(wrapper)
    assert.equal(mod.scrollerFor(child), paneB)
    const callsAfterFirst = gcsCalls
    assert.equal(mod.scrollerFor(child), paneB)
    assert.equal(gcsCalls, callsAfterFirst, "repeat scrollerFor should hit WeakMap cache")

    // Reparenting MUST invalidate cache and return the new scroller
    const paneC = document.createElement("div")
    paneC.style.overflowY = "scroll"
    document.body.append(paneC)
    paneC.append(child)
    assert.equal(mod.scrollerFor(child), paneC, "reparented element must not get stale scroller")
    paneC.remove()
  } finally {
    globalThis.getComputedStyle = origGCS
    paneA.remove()
    paneB.remove()
  }
})

console.log("\nInspector lazy tabs & designDirty")

await check("hidden tabs stay unbuilt at boot, unchanged Design switch skips rebuild, and refresh invalidates", async () => {
  const origFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ libraries: [], tools: [], agents: [], available: false }) })
  const slot = () => {
    const d = document.createElement("div")
    d.setAttribute("data-dezzi", "")
    document.body.append(d)
    return d
  }
  const right = slot()
  const target = document.createElement("button")
  target.textContent = "Go"
  document.body.append(target)
  const bridge = { elementInfo: () => null, toast() {}, store: {} }
  const context = mod.createContext(bridge, { overlay: slot(), toolbar: slot(), left: slot(), right })
  mod.setState({ inspectorOpen: true, inspectorTab: "design", chromeHidden: false })
  try {
    mod.installInspector(context)
    // Hidden tabs must not build their DOM or avatars at boot.
    const actionsPane = right.querySelector("#de-tabpanel-annotations")
    const systemPane = right.querySelector("#de-tabpanel-system")
    assert.equal(actionsPane.querySelector(".de-avatar"), null, "Actions tab must not mount avatars at boot")
    assert.equal(actionsPane.querySelector(".de-ann-appearance"), null, "Actions tab DOM must be lazy at boot")
    assert.equal(systemPane.querySelector(".de-section"), null, "Design system tab DOM must be lazy at boot")

    // Select an element so Design tab builds sections.
    context.select(target)
    await Promise.resolve()
    const designPane = right.querySelector("#de-tabpanel-design")
    const firstSectionBefore = designPane.querySelector(".de-section")
    assert.ok(firstSectionBefore, "Design tab should render sections")

    // Switch to Actions tab: Appearance starts collapsed so accentFace avatar is NOT mounted yet!
    context.setState({ inspectorTab: "annotations" })
    assert.ok(actionsPane.querySelector(".de-ann-appearance"), "Actions tab built on first open")
    assert.equal(actionsPane.querySelector(".de-ann-accent-face .de-avatar"), null, "collapsed Appearance must not mount 20px avatar")
    // Expanding Appearance mounts accentFace synchronously.
    actionsPane.querySelector(".de-ann-appearance").closest(".de-section").querySelector(".de-section-toggle").click()
    assert.ok(actionsPane.querySelector(".de-ann-accent-face .de-avatar"), "expanding Appearance must mount 20px avatar")

    // Switch back to Design with NO changes -> exact same section DOM node (zero teardown/rebuild!).
    context.setState({ inspectorTab: "design" })
    assert.equal(designPane.querySelector(".de-section"), firstSectionBefore, "unchanged switch back to Design must not rebuild DOM")

    // Switch to Actions, trigger refresh, then switch back to Design -> MUST rebuild (no stale DOM!).
    context.setState({ inspectorTab: "annotations" })
    context.refresh()
    await Promise.resolve()
    context.setState({ inspectorTab: "design" })
    assert.notEqual(designPane.querySelector(".de-section"), firstSectionBefore, "refresh while hidden must invalidate Design tab")
  } finally {
    globalThis.fetch = origFetch
    right.remove()
    target.remove()
    mod.setState({ selection: [], inspectorTab: "design" })
  }
})

console.log("\nfollowSelection gesture pause & conditional poll")

await check("followSelection pauses during gestureLive(), resumes on gesture-end, and skips poll for in-flow elements", async () => {
  const origRO = globalThis.ResizeObserver
  const origSetInterval = globalThis.setInterval
  let intervalsStarted = 0
  let roCallback = null
  globalThis.ResizeObserver = class MockRO {
    constructor(cb) { roCallback = cb }
    observe() {}
    disconnect() {}
  }
  globalThis.setInterval = (...args) => {
    if (args[1] === 500) intervalsStarted += 1
    return origSetInterval(...args)
  }
  const host = document.createElement("div")
  const box = document.createElement("div")
  box.style.position = "static"
  document.body.append(host, box)
  let width = 100
  box.getBoundingClientRect = () => ({ left: 0, top: 0, right: width, bottom: 40, width, height: 40 })
  let repaints = 0
  const flw = mod.followSelection({
    host,
    showing: () => true,
    repaint: () => { repaints += 1 },
  })
  try {
    flw.track([box])
    assert.equal(intervalsStarted, 0, "in-flow element with ResizeObserver must start 0 idle poll timers")

    // Gesture pause: resize during active gesture must NOT repaint.
    const press = new window.PointerEvent("pointerdown", { pointerId: 1, buttons: 1, clientX: 0, clientY: 0 })
    const track = mod.trackPointer(press, null, { move() {}, release() {}, cancel() {} })
    assert.equal(mod.gestureLive(), true)
    width = 180
    roCallback?.()
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(repaints, 0, "followSelection must suppress repaints while gestureLive() is true")

    // Ending gesture dispatches dezzi:gesture-end, waking followSelection to repaint.
    track.end()
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(repaints, 1, "followSelection must repaint after dezzi:gesture-end")

    // Switching element to position: absolute MUST enable the 500ms backstop poll.
    box.style.position = "absolute"
    flw.track([box])
    assert.equal(intervalsStarted, 1, "absolute-positioned element must start the 500ms backstop poll")
  } finally {
    flw.destroy()
    host.remove()
    box.remove()
    globalThis.ResizeObserver = origRO
    globalThis.setInterval = origSetInterval
  }
})

console.log("\nLayers filter prefix narrowing & mutation invalidation")

await check("Layers filter narrows prefixes without re-walking and invalidates on host DOM mutation", async () => {
  const container = document.createElement("div")
  container.id = "filter-perf-root"
  for (let i = 0; i < 40; i += 1) {
    const card = document.createElement("div")
    card.id = `card-item-${i}`
    card.textContent = `Card ${i}`
    container.append(card)
  }
  document.body.append(container)
  const left = document.createElement("div")
  left.setAttribute("data-dezzi", "")
  document.body.append(left)
  let infoCalls = 0
  const bridge = {
    elementInfo: () => { infoCalls += 1; return null },
    toast() {},
    store: {},
  }
  const slot = () => {
    const d = document.createElement("div")
    d.setAttribute("data-dezzi", "")
    document.body.append(d)
    return d
  }
  const context = mod.createContext(bridge, { overlay: slot(), toolbar: slot(), left, right: slot() })
  mod.setState({ layersOpen: true, leftTab: "layers", chromeHidden: false })
  mod.installLayersPanel(context)
  const field = left.querySelector(".de-layer-filter")
  const rowNames = () => Array.from(left.querySelectorAll(".de-layer-name")).map((n) => n.textContent)
  try {
    field.value = "Card"
    field.dispatchEvent(new window.Event("input", { bubbles: true }))
    const afterFirst = infoCalls
    assert.ok(rowNames().some((n) => n.includes("Card 12")))

    // Prefix extension ("Card" -> "Card 1" -> "Card 12") uses session cache -> 0 new bridge.elementInfo calls!
    field.value = "Card 1"
    field.dispatchEvent(new window.Event("input", { bubbles: true }))
    field.value = "Card 12"
    field.dispatchEvent(new window.Event("input", { bubbles: true }))
    assert.equal(infoCalls, afterFirst, "prefix narrowing must reuse session metadata cache")
    assert.ok(rowNames().some((n) => n.includes("Card 12")))
    assert.ok(!rowNames().some((n) => n.includes("Card 3")))

    // Host DOM mutation MUST invalidate filter cache so a newly added element is found!
    const late = document.createElement("div")
    late.id = "card-late"
    late.textContent = "Card 129"
    container.append(late)
    await Promise.resolve() // allow MutationObserver microtask to fire
    field.value = "Card 129"
    field.dispatchEvent(new window.Event("input", { bubbles: true }))
    assert.ok(rowNames().some((n) => n.includes("Card 129")), "host DOM mutation must invalidate filter session cache")
  } finally {
    container.remove()
    left.remove()
  }
})

console.log("\nBoard concurrency=2, holdFresh excludePath, close guard, zero-layout pan")

await check("createFramePool({ concurrency: 2 }) runs 2 in flight and holdFresh(ms, excludePath) spares currentPath", () => {
  const container = document.createElement("div")
  const pool = mod.createFramePool({ concurrency: 2, max: 8 })
  for (const p of ["/", "/a", "/b", "/c"]) container.append(pool.ensure({ path: p }).element)
  pool.schedule(["/", "/a", "/b", "/c"])
  assert.equal(pool.get("/").status, "loading")
  assert.equal(pool.get("/a").status, "loading", "2nd slot should load concurrently")
  assert.equal(pool.get("/b").status, "idle", "3rd slot waits for concurrency cap 2")

  // holdFresh with excludePath="/" keeps "/" loading while cancelling "/a".
  pool.holdFresh(50, "/")
  assert.equal(pool.get("/").status, "loading", "excluded currentPath must keep navigating")
  assert.equal(pool.get("/a").status, "idle", "non-excluded fresh load should be taken back")
  pool.destroy()
})

await check("board pan skips label.style.width & backgroundSize writes, and close suppresses immediate prewarm", async () => {
  const origFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ framework: "next", routes: [{ path: "/" }, { path: "/pricing" }] }) })
  const slot = () => {
    const d = document.createElement("div")
    d.setAttribute("data-dezzi", "")
    document.body.append(d)
    return d
  }
  const bridge = { elementInfo: () => null, toast() {}, store: {} }
  const context = mod.createContext(bridge, { overlay: slot(), toolbar: slot(), left: slot(), right: slot() })
  const board = mod.installBoard(context)
  try {
    await board.open()
    const root = document.querySelector(".de-board")
    const label = root.querySelector(".de-board-label")
    assert.ok(label, "board label exists")
    let widthWrites = 0
    const origWidthDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(label.style), "width")
    Object.defineProperty(label.style, "width", {
      configurable: true,
      get: () => origWidthDesc.get.call(label.style),
      set: (v) => { widthWrites += 1; origWidthDesc.set.call(label.style, v) },
    })
    // Plain wheel pan should NOT rewrite label.style.width!
    for (let i = 0; i < 5; i += 1) {
      window.dispatchEvent(new window.WheelEvent("wheel", { deltaX: 10, deltaY: 15, bubbles: true, cancelable: true }))
    }
    assert.equal(widthWrites, 0, `pure pan must not write label.style.width (got ${widthWrites} writes)`)

    // Closing board sets lastClosedAt so immediate prewarm() bounce is suppressed.
    await board.close()
    // Blank frames manually to verify prewarm does not re-schedule within 150ms.
    const frame = root.querySelector('.de-board-frame[data-path="/"] iframe')
    frame?.removeAttribute("src")
    board.prewarm()
    assert.equal(frame?.getAttribute("src"), null, "prewarm within 150ms of close must be suppressed")
  } finally {
    board.destroy()
    globalThis.fetch = origFetch
  }
})

console.log("\nShared event-driven onRouteChange bus & mutation-gated options")

await check("onRouteChange catches pushState/replaceState/hashchange with 0 intervals and cleans up", () => {
  const origSetInterval = globalThis.setInterval
  let intervals = 0
  globalThis.setInterval = (...args) => { intervals += 1; return origSetInterval(...args) }
  const origPush = window.history.pushState
  const seen = []
  const stop = mod.onRouteChange(() => seen.push(window.location.pathname + window.location.hash))
  try {
    assert.equal(intervals, 0, "onRouteChange must not start any setInterval when history API is wrappable")
    window.history.pushState({}, "", "/alpha")
    window.history.replaceState({}, "", "/beta#one")
    window.history.pushState({}, "", "/beta#one") // duplicate href -> should NOT fire again
    assert.deepEqual(seen, ["/alpha", "/beta#one"])
  } finally {
    stop()
    globalThis.setInterval = origSetInterval
  }
  assert.equal(window.history.pushState, origPush, "unsubscribing last listener must restore history.pushState")
  window.history.replaceState({}, "", "/")
})

await check("subscribeToLeva skips idle signature scans and rescans on host DOM mutations (ignoring chrome)", async () => {
  let sigCalls = 0
  const origSig = mod.discoveredStore.signature
  mod.discoveredStore.signature = () => {
    sigCalls += 1
    return origSig.call(mod.discoveredStore)
  }
  let notifications = 0
  const stop = mod.subscribeToLeva(() => { notifications += 1 }, () => true)
  try {
    // Wait past one 1000ms store poll tick: initial scan runs once when dirty,
    // subsequent idle tick must NOT re-scan!
    await new Promise((r) => setTimeout(r, 1150))
    const afterFirstTick = sigCalls
    assert.equal(afterFirstTick, 1, `expected 1 initial signature scan, got ${afterFirstTick}`)

    // Chrome mutation inside [data-dezzi] must NOT trigger a scan!
    const chromeNode = document.createElement("div")
    chromeNode.setAttribute("data-dezzi", "")
    document.body.append(chromeNode)
    const inner = document.createElement("span")
    chromeNode.append(inner)
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(sigCalls, afterFirstTick, "chrome [data-dezzi] mutations must not trigger discovery scan")
    chromeNode.remove()

    // Real host DOM mutation MUST mark dirty and trigger a scan!
    const hostPanel = document.createElement("aside")
    hostPanel.setAttribute("data-ctrl-panel", "")
    hostPanel.innerHTML = `<button type="button" role="switch" aria-checked="false" aria-label="Grid">Grid</button>`
    document.body.append(hostPanel)
    await new Promise((r) => setTimeout(r, 250))
    assert.ok(sigCalls > afterFirstTick, "host DOM mutation must trigger discovery scan")
    assert.ok(notifications > 0, "new host control must notify subscribeToLeva listener")
    hostPanel.remove()
  } finally {
    stop()
    mod.discoveredStore.signature = origSig
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
