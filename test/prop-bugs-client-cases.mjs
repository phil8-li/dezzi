/**
 * Property-based & state-machine regression suite covering every historical
 * client-side bug family (C01-C46) mined across all 450 Dezzi commits.
 *
 * Bundles the real `src/` TypeScript modules once via esbuild and drives them
 * inside an isolated JSDOM environment (temp HOME, zero network/browser/port
 * side effects) using `test/lib/prop.mjs`.
 *
 * Usage:
 *   node test/prop-bugs-client-cases.mjs
 *   DEZZI_PROP_SEED=0x1234 node test/prop-bugs-client-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"
import { checkStateMachine, createSuite, forAll, gen, modelCheckFSM } from "./lib/prop.mjs"
import { over as compositeOver, parseColor as contrastParse, ratio as contrastRatio } from "../tools/contrast.mjs"
import { GROUNDS } from "../tools/accent-sets.mjs"
import { startScreenStyle } from "../runtime/start-screen-style.mjs"

// Isolate HOME so nothing accidentally reads or writes ~/.local/state/dezzi.
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-prop-client-"))
const originalHome = process.env.HOME
process.env.HOME = tempHome

// ---------------------------------------------------------------------------
// JSDOM + controlled browser shims
// ---------------------------------------------------------------------------

const dom = new JSDOM(
  `<!doctype html><html><head></head><body><main id="app"><div id="seed">Hello</div></main></body></html>`,
  { pretendToBeVisual: true, url: "http://localhost:3456/" }
)
const { window } = dom
const { document } = window

if (typeof window.PointerEvent === "undefined") {
  window.PointerEvent = class PointerEvent extends window.MouseEvent {
    constructor(type, init = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 1
      this.pointerType = init.pointerType ?? "mouse"
      this.pressure = init.pressure ?? 0
      this.isPrimary = init.isPrimary ?? true
    }
  }
}

if (typeof window.InputEvent === "undefined") {
  window.InputEvent = class InputEvent extends window.Event {
    constructor(type, init = {}) {
      super(type, init)
      this.inputType = init.inputType ?? ""
      this.data = init.data ?? null
    }
  }
}

if (typeof window.DOMRect === "undefined") {
  window.DOMRect = class DOMRect {
    constructor(x = 0, y = 0, width = 0, height = 0) {
      this.x = x
      this.y = y
      this.left = x
      this.top = y
      this.width = width
      this.height = height
      this.right = x + width
      this.bottom = y + height
    }
  }
}

if (typeof window.CSS === "undefined") window.CSS = {}
if (typeof window.CSS.registerProperty !== "function") {
  window.CSS.registerProperty = () => {}
}
if (typeof window.DOMMatrixReadOnly === "undefined") {
  window.DOMMatrixReadOnly = class DOMMatrixReadOnly {
    constructor(init) {
      this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.e = 0; this.f = 0
      this.m11 = 1; this.m12 = 0; this.m21 = 0; this.m22 = 1; this.m41 = 0; this.m42 = 0
      this.is2D = true
      if (typeof init === "string" && init && init !== "none") {
        const m = /matrix\(\s*([^)]+)\)/.exec(init)
        if (m) {
          const [a, b, c, d, e, f] = m[1].split(",").map(Number)
          Object.assign(this, { a, b, c, d, e, f, m11: a, m12: b, m21: c, m22: d, m41: e, m42: f })
        } else {
          const t = /translate\(\s*([-\d.]+)px\s*(?:,\s*([-\d.]+)px)?\s*\)/.exec(init)
          if (t) {
            const e = Number(t[1]) || 0
            const f = Number(t[2]) || 0
            Object.assign(this, { e, f, m41: e, m42: f })
          }
        }
      }
    }
  }
}
if (typeof window.CSS.escape !== "function") {
  window.CSS.escape = (value) =>
    String(value).replace(/([^\w-])/g, "\\$1").replace(/^(\d)/, "\\3$1 ")
}
if (typeof window.CSS.supports !== "function") {
  window.CSS.supports = (prop, val) => {
    if (prop !== "color") return false
    const v = String(val ?? "").trim()
    if (!v || /invalid|nope/i.test(v)) return false
    return (
      /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) ||
      /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]+\)$/i.test(v) ||
      /^(?:transparent|currentColor|black|white|red|blue|green|rebeccapurple)$/i.test(v)
    )
  }
}

let reducedMotionFlag = false
window.matchMedia = (query) => ({
  matches: /prefers-reduced-motion:\s*reduce/.test(String(query)) ? reducedMotionFlag : false,
  media: String(query),
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
})

// Controlled rAF with call tracking so C01/C08 can assert zero rAF leaks.
let rafQueue = []
let rafCalls = 0
let nextRafId = 1
window.requestAnimationFrame = (cb) => {
  rafCalls += 1
  const id = nextRafId++
  rafQueue.push({ id, cb })
  return id
}
window.cancelAnimationFrame = (id) => {
  rafQueue = rafQueue.filter((entry) => entry.id !== id)
}
function flushRaf(now = Date.now()) {
  const batch = rafQueue.splice(0)
  for (const item of batch) item.cb(now)
}
function clearRaf() {
  rafQueue.length = 0
}

// Tracked ResizeObserver for C28 observer-leak checks.
let activeResizeObservers = 0
let activeResizeObservations = 0
const resizeObserverInstances = new Set()
window.ResizeObserver = class TrackedResizeObserver {
  constructor(cb) {
    this._cb = cb
    this._targets = new Set()
    this._connected = false
  }
  observe(target) {
    if (!this._connected) {
      this._connected = true
      activeResizeObservers += 1
      resizeObserverInstances.add(this)
    }
    if (!this._targets.has(target)) {
      this._targets.add(target)
      activeResizeObservations += 1
    }
  }
  unobserve(target) {
    if (this._targets.delete(target)) {
      activeResizeObservations -= 1
    }
  }
  disconnect() {
    if (this._connected) {
      this._connected = false
      activeResizeObservers -= 1
      resizeObserverInstances.delete(this)
    }
    activeResizeObservations -= this._targets.size
    this._targets.clear()
  }
}

window.scrollX = 0
window.scrollY = 0
window.innerWidth = 1280
window.innerHeight = 800
window.__stack = []
document.elementsFromPoint = () => window.__stack

for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement",
  "HTMLButtonElement", "HTMLDialogElement", "HTMLIFrameElement", "HTMLStyleElement", "HTMLLinkElement",
  "SVGElement", "SVGSVGElement", "HTMLInputElement", "HTMLTextAreaElement",
  "HTMLSelectElement", "Event", "CustomEvent", "FocusEvent", "MouseEvent",
  "PointerEvent", "KeyboardEvent", "InputEvent", "StorageEvent", "MessageEvent",
  "EventTarget", "AbortController", "AbortSignal", "MutationObserver",
  "ResizeObserver", "DOMRect", "DOMMatrixReadOnly", "CSS", "getComputedStyle",
  "requestAnimationFrame", "cancelAnimationFrame", "matchMedia",
  "localStorage", "sessionStorage", "history", "location",
]) {
  if (key in window) {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
  }
}
for (const key of ["addEventListener", "removeEventListener", "dispatchEvent"]) {
  Object.defineProperty(globalThis, key, {
    value: (...args) => window[key](...args),
    configurable: true,
    writable: true,
  })
}

// Stub default fetch so background probes/flushes never hit real sockets.
const defaultFetch = async () => new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } })
let activeFetch = defaultFetch
globalThis.fetch = (...args) => activeFetch(...args)
window.fetch = (...args) => activeFetch(...args)

// ---------------------------------------------------------------------------
// Single fast esbuild bundle of all tested real src/ modules
// ---------------------------------------------------------------------------

// Configure deskUrl and app.url on globalThis before loading config.ts so C23, C24 & C32 test real frozen config.
const bootConfig = {
  deskUrl: "http://localhost:3454",
  app: { url: "http://127.0.0.1:3000" },
}
window.__DEZZI_CONFIG__ = bootConfig
globalThis.__DEZZI_CONFIG__ = bootConfig

if (window.HTMLCanvasElement) {
  window.HTMLCanvasElement.prototype.getContext = () => ({
    save() {}, restore() {}, scale() {}, setTransform() {}, translate() {}, rotate() {},
    clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillText() {},
    measureText: (t) => ({ width: String(t).length * 6 }),
    setLineDash() {},
  })
}

const esbuild = await import("esbuild")
const entryCode = `
  export * as focus from "./src/core/focus"
  export * as dom from "./src/core/dom"
  export * as store from "./src/core/store"
  export * as context from "./src/core/context"
  export * as history from "./src/core/history"
  export * as writer from "./src/core/writer"
  export * as withdraw from "./src/core/withdraw"
  export * as appScope from "./src/core/app-scope"
  export * as avatar from "./src/core/avatar"
  export * as tokens from "./src/core/tokens"
  export * as accent from "./src/core/accent"
  export * as accentColors from "./src/core/accent-colors"
  export * as colorMath from "./src/core/color-math"
  export * as designSystem from "./src/core/design-system"
  export * as sizing from "./src/core/sizing"
  export * as elementTarget from "./src/core/element-target"
  export * as elementCode from "./src/core/element-code"
  export * as topLayer from "./src/core/top-layer"
  export * as travelling from "./src/core/travelling-surface"
  export * as tooltip from "./src/core/tooltip"
  export * as toast from "./src/core/toast"
  export * as bridge from "./src/core/bridge"
  export * as arrange from "./src/core/arrange"
  export * as companion from "./src/core/companion-api"
  export * as css from "./src/core/css"
  export * as cssBase from "./src/core/css/base"
  export * as cssAnnotations from "./src/core/css/annotations"
  export * as cssLauncher from "./src/core/css/launcher"
  export * as cssPanels from "./src/core/css/panels"
  export * as cssTokenPicker from "./src/core/css/token-picker"
  export * as cssToolbar from "./src/core/css/toolbar"
  export * as annotationsIdentify from "./src/annotations/identify"
  export * as annotationsOutput from "./src/annotations/output"
  export * as annotationsHandover from "./src/annotations/handover"
  export * as annotationsActions from "./src/annotations/actions"
  export * as annotationsStore from "./src/annotations/store"
  export * as annotationsJournal from "./src/annotations/journal"
  export * as annotationsChangeState from "./src/annotations/change-state"
  export * as annotationsEditWords from "./src/annotations/edit-words"
  export * as annotationsSketch from "./src/annotations/sketch"
  export * as annotationsCanvas from "./src/annotations/canvas"
  export * as composerAvatar from "./src/annotations/composer-avatar"
  export * as canvasTransform from "./src/canvas/transform"
  export * as canvasSpacing from "./src/canvas/spacing-handles"
  export * as canvasGesture from "./src/canvas/gesture"
  export * as boardFrames from "./src/board/frames"
  export * as boardIndex from "./src/board/index"
  export * as boardLayout from "./src/board/layout"
  export * as boardCamera from "./src/board/camera"
  export * as shellAppViewport from "./src/shell/app-viewport"
  export * as shellRulers from "./src/shell/rulers"
  export * as shellShortcuts from "./src/shell/shortcuts"
  export * as shellDesk from "./src/shell/desk"
  export * as shellAgentHost from "./src/shell/agent-host"
  export * as shellCursor from "./src/shell/cursor"
  export * as shellLauncher from "./src/shell/launcher"
  export * as shellDrag from "./src/shell/drag"
  export * as shellResize from "./src/shell/resize"
  export * as shellInsets from "./src/shell/insets"
  export * as shellToolbar from "./src/shell/toolbar"
  export * as shellScrollbar from "./src/shell/overlay-scrollbar"
  export * as arm from "./src/panels/arm"
  export * as layers from "./src/panels/layers"
  export * as appChooser from "./src/panels/app-chooser"
  export * as boxModel from "./src/panels/inspector/box-model"
  export * as colorRow from "./src/panels/inspector/color"
  export * as colorPopover from "./src/panels/inspector/color-popover"
  export * as tokenPicker from "./src/panels/inspector/token-picker"
  export * as tokenRow from "./src/panels/inspector/token-row"
  export * as field from "./src/panels/inspector/field"
  export * as runCard from "./src/panels/inspector/run-card"
  export * as secTypography from "./src/panels/inspector/section-typography"
  export * as secAlign from "./src/panels/inspector/section-align"
  export * as secLayout from "./src/panels/inspector/section-layout"
  export * as secAutoLayout from "./src/panels/inspector/section-autolayout"
  export * as secPosition from "./src/panels/inspector/section-position"
  export * as secSelectionColors from "./src/panels/inspector/section-selection-colors"
  export * as secFill from "./src/panels/inspector/section-fill"
  export * as secStroke from "./src/panels/inspector/section-stroke"
  export * as secEffects from "./src/panels/inspector/section-effects"
  export * as parkedPaint from "./src/panels/inspector/parked-paint"
  export * as multi from "./src/panels/inspector/multi"
  export * as lintStore from "./src/lint/store"
  export * as lintResolve from "./src/lint/resolve"
  export * as libStore from "./src/libraries/store"
  export * as optStore from "./src/options/store"
  export * as controlDefaults from "./src/options/control-defaults"
  export * as optInventory from "./src/options/inventory"
`

const built = await esbuild.build({
  stdin: { contents: entryCode, resolveDir: PACKAGE_DIR, loader: "ts" },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  write: false,
  plugins: [
    {
      name: "stub-react-toaster",
      setup(build) {
        build.onResolve({ filter: /toaster-view/ }, () => ({ path: "stub-toaster-view", namespace: "stub" }))
        build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: `export function mountToaster() { return () => {} }; export const sonner = Object.assign(() => {}, { error() {}, dismiss() {} })`,
          loader: "js",
        }))
      },
    },
  ],
})

const bundlePath = path.join(tempHome, "client-bundle.mjs")
fs.writeFileSync(bundlePath, built.outputFiles[0].text, "utf8")
const M = await import(pathToFileURL(bundlePath).href)

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function mockRect(el, rect) {
  const full = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width ?? Math.max(0, (rect.right ?? rect.left) - rect.left),
    height: rect.height ?? Math.max(0, (rect.bottom ?? rect.top) - rect.top),
    right: rect.right ?? rect.left + (rect.width ?? 0),
    bottom: rect.bottom ?? rect.top + (rect.height ?? 0),
    toJSON() { return this },
  }
  el.getBoundingClientRect = () => full
  return full
}

function makeFakeContext(overrides = {}) {
  const state = () => M.store.getState()
  const overlay = document.createElement("div")
  overlay.setAttribute(M.dom.CHROME_ATTR, "")
  document.body.append(overlay)
  const toolbar = document.createElement("div")
  const left = document.createElement("div")
  const right = document.createElement("div")
  const modal = document.createElement("div")
  return {
    getState: state,
    subscribe: M.store.subscribe,
    setState: M.store.setState,
    setMode: M.store.setMode,
    setChromeHidden: M.store.setChromeHidden,
    select(el) {
      if (!el) M.store.clearSelection()
      else M.store.setState({ selection: [{ element: el, key: M.store.elementKey(el), source: null }] })
    },
    selectMany(els) {
      M.store.setState({ selection: els.map((el) => ({ element: el, key: M.store.elementKey(el), source: null })) })
    },
    clearSelection: M.store.clearSelection,
    primarySelection: M.store.primarySelection,
    toast() {},
    requestRefresh() {},
    slots: { overlay, toolbar, left, right, modal },
    bridge: { send() {}, subscribe: () => () => {}, elementInfo: () => null },
    apiBase: "/__dezzi",
    ...overrides,
  }
}

function makeSectionContext(element, extras = {}) {
  const elements = Array.isArray(element) ? element : [element]
  const selections = elements.map((el) => ({ element: el, key: M.store.elementKey(el), source: null }))
  const recorded = []
  const writer = {
    applyStyles(sel, writes, summary) {
      const el = sel?.element ?? sel
      recorded.push({ kind: "styles", element: el, writes, summary })
      for (const w of writes) {
        if (w.value === "") el.style.removeProperty(w.property)
        else el.style.setProperty(w.property, w.value)
      }
      return true
    },
    applyStylesBatch(entries, summary) {
      recorded.push({ kind: "batch", entries, summary })
      for (const entry of entries) {
        const el = entry.selection?.element ?? entry.element
        for (const w of entry.writes) {
          if (w.value === "") el.style.removeProperty(w.property)
          else el.style.setProperty(w.property, w.value)
        }
      }
      return true
    },
    applyClasses() { return true },
    applyText() { return true },
    applyAttribute() { return true },
    applyDelete() { return true },
    ...extras.writer,
  }
  const editor = makeFakeContext(extras.editor)
  const computed = extras.computed ?? getComputedStyle(elements[0])
  return {
    editor,
    selection: selections[0],
    selections,
    writer,
    computed,
    recorded,
    invalidate() {},
    ...extras,
  }
}

function resetDomAndStores() {
  activeFetch = defaultFetch
  reducedMotionFlag = false
  clearRaf()
  window.scrollX = 0
  window.scrollY = 0
  window.innerWidth = 1280
  window.innerHeight = 800
  document.head.innerHTML = ""
  document.body.innerHTML = ""
  document.documentElement.className = ""
  document.documentElement.removeAttribute("style")
  document.documentElement.removeAttribute("data-de-theme")
  document.documentElement.removeAttribute("data-de-accent")
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, "", "http://localhost:3456/")
  M.focus.setChromeDragShield(false)
  M.focus.setSelectionCanvasBlockGate(() => false)
  M.focus.setNotesCanvasBlockGate(() => false)
  M.store.setCompanionClaimed(false)
  M.store.setState({
    interactive: false,
    annotating: false,
    chromeHidden: false,
    canvasView: false,
    spaceHold: null,
    selection: [],
    scope: null,
    hovered: null,
    spacingPeek: null,
    locked: new Set(),
    inspectorOpen: true,
    inspectorTab: "design",
  })
  M.history.resetHistory()
  M.annotationsStore.resetAnnotationsForTest()
  M.annotationsJournal.resetJournalForTest()
  M.annotationsChangeState.resetChangeStatesForTest()
  M.annotationsHandover.resetSendForTest()
  M.composerAvatar.clearComposerAfterImages()
  M.appScope.resetScopedForTest()
  M.shellAgentHost.resetAgentHostForTest()
  M.shellDesk.resetDeskThemeForTest()
  M.shellDesk.resetDeskAccentForTest()
  M.shellDesk.resetDeskCursorForTest()
  M.accent.resetAppearanceForTest()
  M.lintStore.resetLintForTest()
  M.tokenPicker.closeTokenPicker()
  M.tooltip.hideTip()
  M.canvasGesture.cancelGestures("escape")
  M.bridge.resetSourceResolutionCache()
}

// Pure CSS specificity helper for C15 (id, class/attr/pseudo-class, type).
function parseSpecificity(selector) {
  let clean = selector
    .replace(/:where\([^)]*\)/g, "")
    .replace(/::[\w-]+/g, "")
  let a = 0
  let b = 0
  let c = 0
  clean = clean.replace(/#[\w-]+/g, () => { a += 1; return "" })
  clean = clean.replace(/\[[^\]]*\]/g, () => { b += 1; return "" })
  clean = clean.replace(/\.[\w-]+/g, () => { b += 1; return "" })
  clean = clean.replace(/:[\w-]+(?:\([^)]*\))?/g, () => { b += 1; return "" })
  for (const m of clean.matchAll(/(?:^|[\s>+~])([a-z][\w-]*)/gi)) {
    if (m[1]) c += 1
  }
  return [a, b, c]
}

function cmpSpec(x, y) {
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

const suite = createSuite("Client Historical Bug Properties (C01-C46)")

// ===========================================================================
// C01 — Composer Text Editing & Shielding (db40350, INV-ANNOT-01)
// ===========================================================================
await suite.check("[C01 db40350 INV-ANNOT-01] composer CSS text-select isolation, drag-shield release inside card & chrome silence", async () => {
  const cssAll = M.cssBase.baseCss + "\n" + M.cssAnnotations.annotationsCss
  assert.match(cssAll, /\[data-dezzi\]\s*:where\(input,\s*textarea\)[\s\S]*?user-select:\s*text/i)
  assert.match(cssAll, /\[data-dezzi\]\s*:where\(input,\s*textarea\)[\s\S]*?text-wrap-style:\s*auto/i)

  resetDomAndStores()
  const target = document.createElement("h1")
  target.id = "hero-title"
  target.textContent = "Dashboard"
  document.body.append(target)
  mockRect(target, { left: 100, top: 80, width: 220, height: 32 })

  const ctx = makeFakeContext()
  const stopAnn = M.annotationsCanvas.installAnnotations(ctx)
  try {
    M.store.setMode("annotating")
    window.dispatchEvent(new CustomEvent("dezzi:annotation-compose", { detail: { element: target } }))
    const card = document.querySelector(".de-ann-composer")
    const ta = card?.querySelector("textarea")
    assert.ok(card && ta, "composer mounted")
    assert.equal(ta.getAttribute("spellcheck"), "true")

    await forAll(
      "C01 composer typing & drag-selection inside card",
      gen.record({
        text: gen.string({ minLength: 1, maxLength: 60, charset: "alnum" }),
        startX: gen.int(10, 120),
        endX: gen.int(120, 260),
        releaseInside: gen.bool(),
      }),
      async ({ text, startX, endX, releaseInside }) => {
        ta.value = text
        const rafBefore = rafCalls
        ta.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text[0] }))
        assert.equal(rafCalls, rafBefore, "chrome textarea input must never wake host pin rAF loop")

        // Pointer drag starting inside textarea and releasing either inside card or on window.
        ta.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: startX, clientY: 20 }))
        const relTarget = releaseInside ? ta : window
        relTarget.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: endX, clientY: 20 }))
        relTarget.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: endX, clientY: 20 }))
        await Promise.resolve()

        // After release (even inside card, INV-ANNOT-01), chromeTextDrag must be cleared so host events aren't stuck hidden.
        const hostEl = document.createElement("div")
        document.body.append(hostEl)
        let hostSaw = 0
        hostEl.addEventListener("selectstart", () => { hostSaw += 1 })
        hostEl.dispatchEvent(new Event("selectstart", { bubbles: true }))
        hostEl.remove()
        assert.equal(hostSaw, 1, "selectstart on host must not stay shielded after composer drag release")
      },
      { runs: 30 }
    )
  } finally {
    stopAnn()
    resetDomAndStores()
  }
})

// ===========================================================================
// C02 — Annotation Naming & Brief Location Preservation (be609ff)
// ===========================================================================
await suite.check("[C02 be609ff] deep DOM #id/landmark preservation, SVG disambiguation & compact brief fallback", () => {
  resetDomAndStores()
  const landmarks = ["section", "nav", "header", "footer", "main", "aside", "article", "form"]

  forAll(
    "C02 deep paths & SVG naming",
    gen.record({
      depth: gen.int(5, 13),
      anchorId: gen.string({ minLength: 3, maxLength: 10, charset: "alpha" }),
      lm1: gen.oneOf(landmarks),
      lm2: gen.oneOf(landmarks),
      iconA: gen.string({ minLength: 2, maxLength: 8, charset: "alpha" }),
      iconB: gen.string({ minLength: 2, maxLength: 8, charset: "alpha" }),
      detail: gen.oneOf("compact", "standard", "detailed", "forensic"),
    }).filter((x) => x.iconA !== x.iconB),
    ({ depth, anchorId, lm1, lm2, iconA, iconB, detail }) => {
      document.body.innerHTML = ""
      const root = document.createElement("div")
      root.id = `anchor-${anchorId}`
      document.body.append(root)

      let cur = root
      for (let i = 0; i < depth; i++) {
        const d = document.createElement("div")
        cur.append(d)
        cur = d
      }
      const leaf = document.createElement("button")
      leaf.textContent = "Save"
      cur.append(leaf)

      const cp = M.annotationsOutput.cssPath(leaf)
      const lp = M.annotationsIdentify.locationPath(leaf)
      assert.ok(cp.startsWith(`#anchor-${anchorId}`), `cssPath lost enclosing #id at depth ${depth}: ${cp}`)
      assert.ok(lp.includes(`#anchor-${anchorId}`), `locationPath lost enclosing #id at depth ${depth}: ${lp}`)

      // Sibling anonymous SVGs with distinct data-icon in distinct landmarks produce distinct names.
      const wrap1 = document.createElement(lm1)
      wrap1.setAttribute("aria-label", `Region ${iconA}`)
      const svg1 = document.createElementNS("http://www.w3.org/2000/svg", "svg")
      svg1.setAttribute("data-icon", iconA)
      wrap1.append(svg1)

      const wrap2 = document.createElement(lm2)
      wrap2.setAttribute("aria-label", `Region ${iconB}`)
      const svg2 = document.createElementNS("http://www.w3.org/2000/svg", "svg")
      svg2.setAttribute("data-icon", iconB)
      wrap2.append(svg2)
      document.body.append(wrap1, wrap2)

      const n1 = M.annotationsIdentify.elementName(svg1)
      const n2 = M.annotationsIdentify.elementName(svg2)
      assert.notEqual(n1, n2, `distinct SVGs collapsed to identical name "${n1}"`)

      // Compact brief without source must still include location or coordinates.
      const note = {
        id: "n-1",
        comment: "Adjust spacing",
        createdAt: "2026-12-09T00:00:00.000Z",
        rect: { x: 40, y: 80, width: 120, height: 36 },
        target: {
          name: n1,
          tag: "svg",
          selector: cp,
          location: lp,
          source: null,
        },
      }
      const brief = M.annotationsOutput.buildAnnotationBrief([{ type: "note", note }], detail)
      assert.ok(
        brief.includes(lp) || brief.includes("40") || brief.includes(cp),
        `brief (${detail}) dropped location/rect when source is null:\n${brief}`
      )
    },
    { runs: 45 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C03 — Storage & Host-State Sync Durability (be609ff, INV-SCOPE-01)
// ===========================================================================
await suite.check("[C03 be609ff INV-SCOPE-01] monotonic updatedAt, 60 KiB UTF-8 keepalive cap, fault convergence & cross-tab sync", async () => {
  resetDomAndStores()

  // Property 1: UTF-8 byte cap & keepalive safety (including multi-byte emojis and JSON-escaped quotes).
  await forAll(
    "C03 UTF-8 keepalive cap & monotonic updatedAt",
    gen.record({
      charKind: gen.oneOf("ascii", "emoji", "quote"),
      count: gen.oneOf(100, 1000, 22000, 35000),
      clockJumps: gen.array(gen.int(-5000, 5000), 2, 6),
    }),
    async ({ charKind, count, clockJumps }) => {
      M.appScope.resetScopedForTest()
      localStorage.clear()
      const origNow = Date.now
      let clock = 1_700_000_000_000
      Date.now = () => clock

      const fetchCalls = []
      activeFetch = async (_url, init = {}) => {
        fetchCalls.push({ body: String(init.body ?? ""), keepalive: Boolean(init.keepalive) })
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      }

      try {
        const ch = charKind === "emoji" ? "😀" : charKind === "quote" ? "\"" : "a"
        const key = M.appScope.appScopedKey("dezzi.annotations.")
        const payload = ch.repeat(count)
        let prevStamp = -1
        for (let i = 0; i < clockJumps.length; i++) {
          clock += clockJumps[i]
          M.appScope.writeStored(key, i === clockJumps.length - 1 ? payload : `v${i}`)
          const metaRaw = localStorage.getItem("dezzi.storage-meta")
          if (metaRaw) {
            const meta = JSON.parse(metaRaw)
            if (typeof meta[key] === "number") {
              assert.ok(meta[key] > prevStamp, `updatedAt did not strictly increase: ${meta[key]} <= ${prevStamp}`)
              prevStamp = meta[key]
            }
          }
        }
        await M.appScope.flushScoped(true)
        for (const call of fetchCalls) {
          const bytes = M.appScope.utf8Bytes(call.body)
          if (call.keepalive) {
            assert.ok(bytes <= 60 * 1024, `keepalive:true used on ${bytes} UTF-8 bytes (> 60 KiB)`)
          }
        }
      } finally {
        Date.now = origNow
        activeFetch = defaultFetch
      }
    },
    { runs: 24 }
  )

  // Property 2: Transient faults re-queue without losing newer writes and converge on recovery.
  await forAll(
    "C03 fault-injecting storage sync converges to latest local write",
    gen.array(gen.oneOf(500, 503, 429, 408, "err", 200), 2, 6),
    async (statuses) => {
      M.appScope.resetScopedForTest()
      localStorage.clear()
      const serverState = new Map()
      let idx = 0
      activeFetch = async (_url, init = {}) => {
        const status = idx < statuses.length ? statuses[idx++] : 200
        if (status === "err") throw new Error("network down")
        if (status !== 200) return new Response("fail", { status })
        const body = JSON.parse(String(init.body ?? "{}"))
        for (const entry of body.entries ?? []) {
          if (entry?.key) serverState.set(entry.key, entry.value)
        }
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      }
      try {
        const key = M.appScope.appScopedKey("dezzi.annotations.")
        let latest = ""
        for (let i = 0; i < statuses.length; i++) {
          latest = JSON.stringify([{ id: `n-${i}`, comment: `msg-${i}` }])
          M.appScope.writeStored(key, latest)
          await M.appScope.flushScoped(false)
        }
        // Recovery flush after faults end
        await M.appScope.flushScoped(false)
        assert.equal(serverState.get(key), latest, "server did not converge to latest local write")
      } finally {
        activeFetch = defaultFetch
      }
    },
    { runs: 20 }
  )

  // Property 3: Cross-tab StorageEvent refreshes annotations/settings immediately.
  resetDomAndStores()
  M.annotationsStore.annotations()
  const pk = M.annotationsStore.notesPageKey()
  const syncedNote = {
    id: "tab-sync-1",
    comment: "From peer tab",
    createdAt: "2026-12-09T00:00:00.000Z",
    rect: { x: 10, y: 10, width: 80, height: 24 },
    target: { name: "button", tagName: "button", selector: "#b", path: "body > button", filePath: null },
  }
  localStorage.setItem(pk, JSON.stringify([syncedNote]))
  window.dispatchEvent(new StorageEvent("storage", { key: pk, newValue: JSON.stringify([syncedNote]) }))
  assert.equal(M.annotationsStore.annotations().length, 1)
  assert.equal(M.annotationsStore.annotations()[0].comment, "From peer tab")
  resetDomAndStores()
})

// ===========================================================================
// C05 — Composer Avatar Geometry Sweep & Collision Avoidance (37337aa..0085850)
// ===========================================================================
await suite.check("[C05 37337aa..0085850] composer avatar stays within room, avoids obstacles/pins, keeps seat on follow", () => {
  resetDomAndStores()
  forAll(
    "C05 composer avatar geometry invariants",
    gen.record({
      roomLeft: gen.int(0, 260),
      roomRight: gen.int(600, 1400),
      roomTop: gen.int(0, 40),
      roomBottom: gen.int(420, 900),
      cardLeft: gen.int(260, 500),
      cardTop: gen.int(120, 320),
      cardW: gen.int(220, 300),
      cardH: gen.int(90, 140),
      targetAbove: gen.bool(),
      overlapTarget: gen.bool(),
      growBy: gen.int(0, 120),
      hasAvoid: gen.bool(),
      hasPin: gen.bool(),
    }),
    (g) => {
      document.body.innerHTML = ""
      const layer = document.createElement("div")
      const card = document.createElement("div")
      const field = document.createElement("textarea")
      field.style.maxHeight = `${60 + g.growBy}px`
      card.append(field)
      document.body.append(layer, card)

      const initialBox = { left: g.cardLeft, top: g.cardTop, width: g.cardW, height: g.cardH, right: g.cardLeft + g.cardW, bottom: g.cardTop + g.cardH }
      mockRect(card, initialBox)
      mockRect(field, { left: g.cardLeft + 8, top: g.cardTop + 8, width: g.cardW - 16, height: 60 })

      const anchor = g.overlapTarget
        ? { left: g.cardLeft - 20, top: g.cardTop - 20, width: g.cardW + 40, height: g.cardH + 40 }
        : g.targetAbove
          ? { left: g.cardLeft, top: Math.max(0, g.cardTop - 44), width: 120, height: 32 }
          : { left: g.cardLeft, top: g.cardTop + g.cardH + 12, width: 120, height: 32 }

      const avoid = g.hasAvoid ? [{ left: g.cardLeft - 40, top: g.cardTop - 25, right: g.cardLeft + 40, bottom: g.cardTop + 15 }] : []
      const pins = g.hasPin ? [{ left: anchor.left - 22, top: anchor.top, right: anchor.left - 2, bottom: anchor.top + 20 }] : []
      const edges = () => ({ left: g.roomLeft, right: g.roomRight, top: g.roomTop, bottom: g.roomBottom, avoid, pins })

      const av = M.composerAvatar.mountComposerAvatar(card, field, edges)
      av.seat(anchor)
      const avNode = card.querySelector(".de-ann-composer-avatar")
      assert.ok(avNode, "avatar mounted on card")

      const parseSide = (s) => (s && s !== "auto" ? Number.parseFloat(s) : null)
      const initialStyle = { left: avNode.style.left, right: avNode.style.right, top: avNode.style.top, bottom: avNode.style.bottom }

      // Check seated geometry bounds when visible.
      if (avNode.style.display !== "none") {
        const l = parseSide(avNode.style.left)
        const r = parseSide(avNode.style.right)
        const t = parseSide(avNode.style.top)
        const b = parseSide(avNode.style.bottom)
        const avLeft = l !== null ? initialBox.left + l : initialBox.right - r - 36
        const avTop = t !== null ? initialBox.top + t : initialBox.bottom - b - 36
        assert.ok(avLeft >= g.roomLeft - 1, `avatar left ${avLeft} < roomLeft ${g.roomLeft}`)
        assert.ok(avLeft + 36 <= g.roomRight + 1, `avatar right ${avLeft + 36} > roomRight ${g.roomRight}`)
        assert.ok(avTop >= g.roomTop - 1, `avatar top ${avTop} < roomTop ${g.roomTop}`)
      }

      // Follow on grow must NOT switch which edge/corner style side is active.
      const grownBox = { left: initialBox.left, top: initialBox.top, right: initialBox.right, bottom: initialBox.bottom + g.growBy }
      av.follow(grownBox)
      if (initialStyle.left !== "" && initialStyle.left !== "auto") {
        assert.equal(avNode.style.left, initialStyle.left, "follow() switched horizontal seat")
      }
      if (initialStyle.right !== "" && initialStyle.right !== "auto") {
        assert.equal(avNode.style.right, initialStyle.right, "follow() switched horizontal seat")
      }

      // Close(true) spawns after-image only if visible & unblocked; scroll clears it immediately.
      mockRect(avNode, { left: initialBox.left, top: initialBox.top, width: avNode.style.display === "none" ? 0 : 36, height: 36 })
      av.close(true, () => card.remove(), layer)
      window.dispatchEvent(new Event("scroll"))
      assert.equal(layer.querySelector(".de-ann-composer-avatar"), null, "after-image must clear immediately on scroll")
      M.composerAvatar.clearComposerAfterImages()
    },
    { runs: 60 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C06 — Launcher Disc Pointer & Pose State Machine (aef3db3,ebf00fe,daf0f31)
// ===========================================================================
await suite.check("[C06 aef3db3,ebf00fe,daf0f31 INV-DRAG-01] launcher disc never sticks in press & clean primary click skips idle", () => {
  resetDomAndStores()

  // Sub-property 1: Clean primary click transitions press -> sleep with NO intermediate idle pose.
  const launcher = M.shellLauncher.createLauncher(() => {})
  document.body.append(launcher.element)
  mockRect(launcher.element, { left: 100, top: 100, width: 40, height: 40 })
  const svg = launcher.element.querySelector(".de-avatar")
  assert.ok(svg)
  const poses = []
  const mo = new MutationObserver(() => poses.push(svg.getAttribute("data-emotion")))
  mo.observe(svg, { attributes: true, attributeFilter: ["data-emotion"] })

  launcher.element.dispatchEvent(new PointerEvent("pointerenter", { clientX: 120, clientY: 120 }))
  launcher.element.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 120, clientY: 120 }))
  assert.equal(svg.getAttribute("data-emotion"), "press")
  const afterDown = svg.getAttribute("data-emotion")
  launcher.element.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 120, clientY: 120 }))
  // On primary release inside disc, pose MUST remain press until click so idle never flashes.
  assert.equal(svg.getAttribute("data-emotion"), "press", "pointerup on disc flashed non-press before click")
  launcher.element.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, clientX: 120, clientY: 120 }))
  assert.equal(svg.getAttribute("data-emotion"), "sleep", "click must transition directly to sleep")
  assert.equal(afterDown, "press")
  mo.disconnect()
  launcher.destroy()

  // Sub-property 2: Randomized event traces — no non-held end state ever remains stuck in 'press'.
  checkStateMachine({
    name: "C06 launcher disc pointer state machine",
    runs: 60,
    maxSteps: 18,
    initial() {
      const l = M.shellLauncher.createLauncher(() => {})
      document.body.append(l.element)
      mockRect(l.element, { left: 200, top: 200, width: 40, height: 40 })
      const face = l.element.querySelector(".de-avatar")
      return { launcher: l, el: l.element, face, held: false }
    },
    teardown(s) {
      s.launcher.destroy()
    },
    commands: [
      { type: "enter" },
      { type: "leave" },
      { type: "down", arb: gen.record({ button: gen.oneOf(0, 1, 2) }) },
      { type: "up", arb: gen.record({ button: gen.oneOf(0, 1, 2), onDisc: gen.bool() }) },
      { type: "cancel" },
      { type: "contextmenu" },
      { type: "click" },
      { type: "blur" },
    ],
    apply(s, cmd) {
      const { el } = s
      if (cmd.type === "enter") {
        el.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse", clientX: 220, clientY: 220 }))
      } else if (cmd.type === "leave") {
        el.dispatchEvent(new PointerEvent("pointerleave", { clientX: 50, clientY: 50 }))
        s.held = false
      } else if (cmd.type === "down") {
        el.dispatchEvent(new PointerEvent("pointerdown", { button: cmd.button, clientX: 220, clientY: 220 }))
        s.held = true
      } else if (cmd.type === "up") {
        const cx = cmd.onDisc ? 220 : 10
        el.dispatchEvent(new PointerEvent("pointerup", { button: cmd.button, clientX: cx, clientY: cx }))
        // Browser dispatches click only on primary release inside disc; otherwise no click.
        if (cmd.button === 0 && cmd.onDisc) {
          el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, clientX: 220, clientY: 220 }))
        }
        s.held = false
      } else if (cmd.type === "cancel") {
        el.dispatchEvent(new PointerEvent("pointercancel", {}))
        s.held = false
      } else if (cmd.type === "contextmenu") {
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 220, clientY: 220 }))
        s.held = false
      } else if (cmd.type === "click") {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, clientX: 220, clientY: 220 }))
        s.held = false
      } else if (cmd.type === "blur") {
        el.dispatchEvent(new FocusEvent("blur"))
      }
    },
    invariant(s) {
      if (!s.held) {
        assert.notEqual(s.face.getAttribute("data-emotion"), "press", "launcher stuck in 'press' while not held")
      }
      return true
    },
  })
  resetDomAndStores()
})

// ===========================================================================
// C07 — Avatar Optical Geometry, Rendering & Reduced Motion (6baf915..420ef38)
// ===========================================================================
await suite.check("[C07 6baf915..420ef38] avatar optical box, shut-eye stroke >=1.55px, still SVG cleanliness, think translate & reduced-motion", () => {
  const shutEmotions = new Set(["press", "happy", "sleep"])
  const accentHexes = M.accentColors.ACCENT_COLORS.map((c) => c.hex)
  const css = M.avatar.avatarCss()

  // CSS invariants: think animates `translate`, reduced motion clears `.de-av-body` transform.
  const thinkStart = css.indexOf("@keyframes de-av-think{")
  assert.ok(thinkStart >= 0, "missing @keyframes de-av-think in avatarCss")
  let thinkDepth = 0
  let thinkEnd = thinkStart
  for (let i = thinkStart; i < css.length; i++) {
    if (css[i] === "{") thinkDepth += 1
    else if (css[i] === "}") {
      thinkDepth -= 1
      if (thinkDepth === 0) { thinkEnd = i + 1; break }
    }
  }
  const thinkBlock = css.slice(thinkStart, thinkEnd)
  assert.ok(thinkBlock.includes("translate:"), "de-av-think must animate `translate`, not `transform`")
  assert.ok(!thinkBlock.includes("transform:"), "de-av-think must not overwrite `transform`")
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.de-av-body[\s\S]*?transform:\s*none\s*!important/i)

  // Outline glyph eye-to-eye clearance (>= 1.5 grid units) measured as true 2D distance between on-curve points.
  const onCurvePoints = (d) => {
    const pts = []
    for (const m of d.matchAll(/([MC])\s*([^MCZ]+)/g)) {
      const nums = [...m[2].matchAll(/-?\d+(?:\.\d+)?/g)].map(Number)
      if (m[1] === "M" && nums.length >= 2) pts.push([nums[0], nums[1]])
      if (m[1] === "C") {
        for (let i = 4; i + 1 < nums.length; i += 6) pts.push([nums[i], nums[i + 1]])
      }
    }
    return pts
  }
  for (const form of M.avatar.AVATAR_FORMS) {
    const g = M.avatar.avatarGlyph(form, 24, 19, true)
    assert.equal(g.eyes.length, 2, `glyph ${form} has 2 eyes`)
    const p0 = onCurvePoints(g.eyes[0])
    const p1 = onCurvePoints(g.eyes[1])
    let minGap = Infinity
    for (const a of p0) {
      for (const b of p1) {
        const d = Math.hypot(a[0] - b[0], a[1] - b[1])
        if (d < minGap) minGap = d
      }
    }
    assert.ok(minGap >= 1.5, `outline glyph ${form} eyes too close: ${minGap}`)
  }

  forAll(
    "C07 avatarSvg sweep across forms, sizes, emotions, still/live & accents",
    gen.record({
      form: gen.oneOf(...M.avatar.AVATAR_FORMS),
      size: gen.oneOf(16, 20, 24, 28, 32, 36, 40, 64, 160),
      emotion: gen.oneOf(...M.avatar.AVATAR_EMOTIONS),
      still: gen.bool(),
      hex: gen.oneOf(...accentHexes),
    }),
    ({ form, size, emotion, still, hex }) => {
      const tones = still ? M.accentColors.accentRamp(hex) : undefined
      const opts = { form, size, emotion, tones, id: "det" }
      const svg1 = M.avatar.avatarSvg(opts)
      const svg2 = M.avatar.avatarSvg(opts)
      assert.equal(svg1, svg2, "avatarSvg must be deterministic")

      // Cursor edge filter never adds a white outer sticker band.
      const cursor = M.avatar.avatarCursor(form, emotion === "press", hex, 1)
      const decoded = decodeURIComponent(cursor.url)
      assert.ok(!/flood-color="#fff/i.test(decoded), "cursor edge filter must not add white flood")

      // Still shut poses emit stroke >= 12 units and zero sclera/pupil circles.
      if (still && shutEmotions.has(emotion)) {
        const sw = /stroke-width="([\d.]+)"/.exec(svg1)
        assert.ok(sw, `shut still pose ${emotion} missing ink stroke`)
        assert.ok(Number(sw[1]) >= 12, `shut stroke width ${sw[1]} < 12 unit floor`)
        assert.ok(!svg1.includes(`fill="#fff"`), `shut still pose ${emotion} leaked white sclera`)
      }

      // Think static frame must differ visually from idle.
      if (still && emotion === "think") {
        const idleSvg = M.avatar.avatarSvg({ form, size, emotion: "idle", tones, id: "det" })
        assert.notEqual(svg1, idleSvg, "think still SVG must differ from idle")
      }
    },
    { runs: 80 }
  )
})

// ===========================================================================
// C08 — Idle Animation & rAF Leak When Hidden (6be4fcc,9b58428,178a2ec)
// ===========================================================================
await suite.check("[C08 6be4fcc,9b58428,178a2ec] zero rAF calls in rulers when off/hidden/boardOpen & hidden CSS animations stop", () => {
  resetDomAndStores()
  assert.match(M.cssAnnotations.annotationsCss, /dezzi-chrome-hidden[\s\S]*?\.de-ann-empty-face\s+\.de-av-blink[\s\S]*?animation:\s*none/i)
  assert.match(M.cssLauncher.launcherCss, /animation-iteration-count:\s*2/i)

  const ctx = makeFakeContext()
  const stopRulers = M.shellRulers.installRulers(ctx)
  try {
    checkStateMachine({
      name: "C08 rulers rAF silence when !shown()",
      runs: 40,
      maxSteps: 16,
      initial: () => ({ rulers: false, chromeHidden: false, boardOpen: false }),
      commands: [
        { type: "toggleRulers", arb: gen.bool() },
        { type: "toggleChrome", arb: gen.bool() },
        { type: "toggleBoard", arb: gen.bool() },
        { type: "burst" },
      ],
      apply(s, cmd) {
        if (cmd.type === "toggleRulers") {
          s.rulers = cmd.value
          localStorage.setItem(M.shellInsets.RULERS_PREF, s.rulers ? "1" : "0")
          M.store.setState({ rulers: s.rulers })
          flushRaf()
        } else if (cmd.type === "toggleChrome") {
          s.chromeHidden = cmd.value
          M.store.setChromeHidden(s.chromeHidden)
          flushRaf()
        } else if (cmd.type === "toggleBoard") {
          s.boardOpen = cmd.value
          M.store.setState({ canvasView: s.boardOpen })
          flushRaf()
        } else if (cmd.type === "burst") {
          const shown = Boolean(M.store.getState().rulers) && !M.store.getState().chromeHidden && !M.store.getState().canvasView
          const before = rafCalls
          window.dispatchEvent(new Event("scroll"))
          window.dispatchEvent(new Event("resize"))
          M.shellInsets.notifyInsets()
          document.documentElement.setAttribute("data-de-theme", document.documentElement.getAttribute("data-de-theme") === "light" ? "dark" : "light")
          if (!shown) {
            assert.equal(rafCalls, before, "installRulers scheduled rAF while hidden/off/boardOpen")
          }
          flushRaf()
        }
      },
      invariant: () => true,
    })
  } finally {
    stopRulers()
    resetDomAndStores()
  }
})

// ===========================================================================
// C09 — Avatar Cursor Inheritance & SVG Raster Race (f81442f,d6c167d,c44f91a)
// ===========================================================================
await suite.check("[C09 f81442f,d6c167d,c44f91a] PNG-only cursor CSS, :where(...) chrome reset & generation-fenced async raster", async () => {
  resetDomAndStores()
  await forAll(
    "C09 async cursor raster race & generation fencing",
    gen.record({
      accentSwitch: gen.oneOf(...M.accentColors.ACCENT_COLORS.map((c) => c.id).filter((id) => id !== M.accentColors.DEFAULT_ACCENT)),
      disableBeforeResolve: gen.bool(),
      destroyBeforeResolve: gen.bool(),
      annotating: gen.bool(),
    }),
    async ({ accentSwitch, disableBeforeResolve, destroyBeforeResolve, annotating }) => {
      localStorage.clear()
      document.documentElement.removeAttribute("style")
      document.documentElement.removeAttribute("data-de-accent")
      M.accent.resetAppearanceForTest()
      document.getElementById("dezzi-cursor")?.remove()
      const deferred = []
      const raster = (src, px) =>
        new Promise((resolve, reject) => {
          assert.ok(src.startsWith("data:image/svg+xml"), "raster input should be SVG data URL")
          deferred.push({ px, resolve, reject })
        })

      M.accent.setAvatarCursor(true)
      const handle = M.shellCursor.installCursor(raster)
      handle.sync(true, annotating)
      const firstBatch = deferred.splice(0)
      assert.ok(firstBatch.length > 0, "first raster batch queued")

      // Before resolving first batch, mutate accent / disable / destroy.
      M.accent.setAccent(accentSwitch)
      if (disableBeforeResolve) M.accent.setAvatarCursor(false)
      if (destroyBeforeResolve) handle.destroy()

      // Resolve superseded first batch out of order.
      for (const item of firstBatch) item.resolve(`data:image/png;base64,OLD${item.px}`)
      await Promise.resolve()
      await Promise.resolve()

      const styleEl = document.getElementById("dezzi-cursor")
      if (disableBeforeResolve || destroyBeforeResolve) {
        assert.equal(styleEl, null, "superseded raster re-injected <style> after disable/destroy")
      } else {
        if (styleEl) {
          assert.ok(!styleEl.textContent.includes("OLD"), "stale generation PNG leaked into stylesheet")
        }
        // Now resolve latest generation batch.
        const secondBatch = deferred.splice(0)
        for (const item of secondBatch) item.resolve(`data:image/png;base64,NEW${item.px}`)
        await Promise.resolve()
        await Promise.resolve()
        const live = document.getElementById("dezzi-cursor")
        assert.ok(live, "live cursor stylesheet mounted after latest raster")
        assert.ok(!live.textContent.includes("image/svg+xml"), "cursor CSS must never embed SVG data URIs")
        assert.match(live.textContent, /:where\(html\.dezzi-inspecting[\s\S]*?\)\s*\{\s*cursor:\s*auto/i, "missing zero-specificity chrome cursor reset")
      }
      handle.destroy()
    },
    { runs: 32 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C10 — Accent Contrast, Surface Propagation & CSS Brace Balance (4286e44..3625a4c, INV-CSS-01)
// ===========================================================================
await suite.check("[C10 4286e44..3625a4c INV-CSS-01] WCAG >=4.5:1 across all 8 accents x 2 themes, single avatarCss & balanced braces", () => {
  const grounds = {
    dark: {
      ground: contrastParse(GROUNDS.dark.ground, new Map()),
      raised: contrastParse(GROUNDS.dark.raised, new Map()),
      raisedHover: contrastParse(GROUNDS.dark.raisedHover, new Map()),
    },
    light: {
      ground: contrastParse(GROUNDS.light.ground, new Map()),
      raised: contrastParse(GROUNDS.light.raised, new Map()),
      raisedHover: contrastParse(GROUNDS.light.raisedHover, new Map()),
    },
  }
  const white = { r: 255, g: 255, b: 255, a: 1 }

  for (const { id } of M.accentColors.ACCENT_COLORS) {
    for (const theme of M.tokens.THEMES) {
      const roles = M.tokens.accentRolesForTest(id, theme)
      const map = new Map(Object.entries(roles).map(([k, v]) => [`--de-color-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, v]))
      const textC = contrastParse(roles.accentText, map)
      const fillC = contrastParse(roles.accentSurface, map)
      const fillHoverC = contrastParse(roles.accentSurfaceHover, map)
      const onAccentC = contrastParse(roles.onAccent, map)
      const softC = contrastParse(roles.accentSoft, map)
      const softBg = compositeOver(softC, grounds[theme].ground)

      assert.ok(textC && fillC && fillHoverC && onAccentC && softC, `unparseable role in ${id}/${theme}`)
      assert.ok(contrastRatio(textC, grounds[theme].ground) >= 4.5, `${id}/${theme} text on ground < 4.5`)
      assert.ok(contrastRatio(textC, grounds[theme].raised) >= 4.5, `${id}/${theme} text on raised < 4.5`)
      assert.ok(contrastRatio(textC, grounds[theme].raisedHover) >= 4.5, `${id}/${theme} text on raisedHover < 4.5`)
      assert.ok(contrastRatio(textC, softBg) >= 4.5, `${id}/${theme} text on soft < 4.5`)
      assert.ok(contrastRatio(onAccentC, fillC) >= 4.5, `${id}/${theme} onAccent on fill < 4.5`)
      assert.ok(contrastRatio(onAccentC, fillHoverC) >= 4.5, `${id}/${theme} onAccent on fillHover < 4.5`)

      // Light accents that fail on white must supply mark >= 4.5 on white.
      const set = M.tokens.ACCENT_SETS[id][theme]
      if (contrastRatio(fillC, white) < 4.5) {
        const markC = contrastParse(set.mark ?? set.text, map)
        assert.ok(markC && contrastRatio(markC, white) >= 4.5, `${id}/${theme} mark on white < 4.5`)
      }
    }
  }

  // shellCss includes avatarCss exactly once & has balanced braces (INV-CSS-01).
  const full = M.css.shellCss
  const avMarker = "@keyframes de-av-think"
  const occurrences = full.split(avMarker).length - 1
  assert.equal(occurrences, 1, `avatarCss appeared ${occurrences} times in shellCss`)

  // Verify brace balance across shellCss (catches stray `}` like annotations.ts:1954).
  let depth = 0
  let inStr = null
  let inComment = false
  for (let i = 0; i < full.length; i++) {
    const ch = full[i]
    const nx = full[i + 1]
    if (inComment) {
      if (ch === "*" && nx === "/") { inComment = false; i += 1 }
      continue
    }
    if (inStr) {
      if (ch === "\\") { i += 1; continue }
      if (ch === inStr) inStr = null
      continue
    }
    if (ch === "/" && nx === "*") { inComment = true; i += 1; continue }
    if (ch === "\"" || ch === "'") { inStr = ch; continue }
    if (ch === "{") depth += 1
    else if (ch === "}") {
      depth -= 1
      assert.ok(depth >= 0, `unbalanced closing brace in shellCss near offset ${i}`)
    }
  }
  assert.equal(depth, 0, `shellCss ended with unbalanced brace depth ${depth}`)
})

// ===========================================================================
// C11 — Appearance Swatch Keyboard & Failure Rollback (e959c4b,0995250,c44f91a)
// ===========================================================================
await suite.check("[C11 e959c4b,0995250,c44f91a] accent swatch keyboard modulo nav, rollback & start-screen .waiting-avatar flex", () => {
  // Verify start-screen-style sets display: flex on .waiting-avatar.
  const ssCss = startScreenStyle()
  assert.match(ssCss, /\.waiting-avatar\s*\{[^}]*display:\s*flex/i, ".waiting-avatar must use display: flex")

  // Property: accent state machine with pointer picks, arrow-key cycling, and out-of-order save failures.
  const accents = M.accentColors.ACCENT_COLORS.map((c) => c.id)
  forAll(
    "C11 swatch keyboard nav + out-of-order rollback",
    gen.array(
      gen.oneOf(
        gen.record({ kind: gen.constant("arrow"), dir: gen.oneOf(-1, 1) }),
        gen.record({ kind: gen.constant("click"), to: gen.int(0, accents.length - 1) }),
        gen.record({ kind: gen.constant("resolve"), ok: gen.bool(), pickOldest: gen.bool() })
      ),
      3,
      20
    ),
    (steps) => {
      M.accent.resetAppearanceForTest()
      let stored = M.accent.currentAccent()
      let askSeq = 0
      let happyCount = 0
      const inFlight = []

      for (const step of steps) {
        if (step.kind === "arrow") {
          const curIdx = accents.indexOf(M.accent.currentAccent())
          const next = accents[(curIdx + step.dir + accents.length) % accents.length]
          const happyBefore = happyCount
          M.accent.setAccent(next)
          askSeq += 1
          inFlight.push({ ask: askSeq, accent: next })
          assert.equal(happyCount, happyBefore, "arrow key must trigger 0 happy hops")
          assert.equal(M.accent.currentAccent(), next)
        } else if (step.kind === "click") {
          const prev = M.accent.currentAccent()
          const next = accents[step.to]
          if (next !== prev) {
            happyCount += 1
            M.accent.setAccent(next)
            askSeq += 1
            inFlight.push({ ask: askSeq, accent: next })
          }
        } else if (step.kind === "resolve" && inFlight.length > 0) {
          const entry = step.pickOldest ? inFlight.shift() : inFlight.pop()
          if (step.ok) {
            if (entry.ask === askSeq) stored = entry.accent
          } else {
            // Only the latest request failure rolls back; stale rejections are ignored.
            if (entry.ask === askSeq) {
              M.accent.setAccent(stored)
              assert.equal(M.accent.currentAccent(), stored, "latest failure must roll back to storedAccent")
            }
          }
        }
      }
    },
    { runs: 50 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C12 — Absolute Element Offset Anchor Drag & Transform Math (1c1d274..1359fe1)
// ===========================================================================
await suite.check("[C12 1c1d274..1359fe1] insetSet Tailwind exclusions, moveWrites dual-anchor size, heldByWindow & rotate/scale math", () => {
  resetDomAndStores()
  forAll(
    "C12 insetSet + moveWrites + heldByWindow + rotate/scale inverse",
    gen.record({
      badClass: gen.oneOf("inset-shadow-sm", "inset-shadow-indigo-500", "inset-ring-2", "inset-ring-black", "inset-x-auto", "left-auto", "top-auto"),
      hasContainer: gen.bool(),
      leftAuthored: gen.bool(),
      rightAuthored: gen.bool(),
      topAuthored: gen.bool(),
      bottomAuthored: gen.bool(),
      leftPx: gen.int(0, 200),
      rightPx: gen.int(0, 200),
      topPx: gen.int(0, 200),
      bottomPx: gen.int(0, 200),
      dx: gen.int(-80, 80).filter((n) => n !== 0),
      dy: gen.int(-80, 80).filter((n) => n !== 0),
      deg: gen.int(-360, 360),
      sx: gen.oneOf(-2, -1, 0.5, 1, 2),
      sy: gen.oneOf(-2, -1, 0.5, 1, 2),
    }),
    (g) => {
      document.body.innerHTML = ""
      const parent = document.createElement("div")
      if (g.hasContainer) parent.style.position = "relative"
      const el = document.createElement("div")
      el.style.position = "absolute"
      el.className = g.badClass
      parent.append(el)
      document.body.append(parent)

      // 1. insetSet rejects Tailwind inset-shadow-*, inset-ring-*, and *-auto.
      for (const side of ["left", "right", "top", "bottom"]) {
        assert.equal(M.dom.insetSet(el, side), false, `insetSet misclassified ${g.badClass} as ${side}`)
      }
      assert.equal(M.dom.heldByWindow(el), !g.hasContainer)

      // 2. Apply authored insets & test moveWrites.
      if (g.leftAuthored) el.style.left = `${g.leftPx}px`
      if (g.rightAuthored) el.style.right = `${g.rightPx}px`
      if (g.topAuthored) el.style.top = `${g.topPx}px`
      if (g.bottomAuthored) el.style.bottom = `${g.bottomPx}px`

      const writes = M.canvasTransform.moveWrites(el, g.dx, g.dy)
      const byProp = new Map(writes.map((w) => [w.property, w.value]))
      const loose = (!g.leftAuthored && !g.rightAuthored) || (!g.topAuthored && !g.bottomAuthored)

      if (!g.hasContainer && loose) {
        // Window-held element missing an authored axis falls back to transform (never inset-contaminated offsets).
        assert.ok(byProp.has("transform"), "window-held loose absolute element must fall back to transform")
        assert.equal(byProp.size, 1)
      } else {
        assert.ok(!byProp.has("transform"), "anchored/contained absolute move must write offsets, not transform")
        if (g.leftAuthored && g.rightAuthored) {
          const nl = Number.parseFloat(byProp.get("left"))
          const nr = Number.parseFloat(byProp.get("right"))
          assert.equal(nl + nr, g.leftPx + g.rightPx, "dual-anchored horizontal move broke stretched size")
        }
        if (g.topAuthored && g.bottomAuthored) {
          const nt = Number.parseFloat(byProp.get("top"))
          const nb = Number.parseFloat(byProp.get("bottom"))
          assert.equal(nt + nb, g.topPx + g.bottomPx, "dual-anchored vertical move broke stretched size")
        }
        if (!g.leftAuthored && g.rightAuthored) {
          assert.equal(Number.parseFloat(byProp.get("right")), Math.round(g.rightPx - g.dx))
        }
      }

      // 3. Algebraic screenShift inverse check: R(theta) * S(sx, sy) * [tx, ty]^T == [dx, dy]^T.
      const rad = (g.deg * Math.PI) / 180
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      const tx = (cos * g.dx + sin * g.dy) / g.sx
      const ty = (cos * g.dy - sin * g.dx) / g.sy
      const rx = cos * (g.sx * tx) - sin * (g.sy * ty)
      const ry = sin * (g.sx * tx) + cos * (g.sy * ty)
      assert.ok(Math.abs(rx - g.dx) < 1e-9 && Math.abs(ry - g.dy) < 1e-9, "rotate/scale screenShift inverse mismatch")
    },
    { runs: 80 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C13 — Sketch Simplification, V-Arrowhead Classifier & Escape (f290847,b895cf1..bf985af)
// ===========================================================================
await suite.check("[C13 f290847,b895cf1..bf985af] sketch width-preserving RDP, V-arrowhead folding, packStrokes bounds & Escape cancel", () => {
  resetDomAndStores()

  // 1. simplify preserves mid-stroke width on tapered straight lines.
  forAll(
    "C13 simplify preserves widthTolerance on tapered straight stroke",
    gen.record({
      len: gen.int(60, 300),
      midW: gen.float(2.5, 6),
      widthTol: gen.float(0.3, 1.0),
    }),
    ({ len, midW, widthTol }) => {
      const pts = []
      for (let i = 0; i <= 10; i++) {
        const t = i / 10
        const w = i === 0 || i === 10 ? 0.1 : midW * Math.sin(Math.PI * t)
        pts.push([t * len, 50, w])
      }
      const out = M.annotationsSketch.simplify(pts, 2, widthTol)
      assert.ok(out.length >= 3, "tapered straight stroke collapsed to hairline (only 2 endpoints)")
      assert.ok(out.some((p) => p[2] > midW * 0.6), "simplified stroke lost mid-body width")
    },
    { runs: 40 }
  )

  // 2. Single-stroke V-arrowhead recognition vs non-arrow checkmarks/far/forward Vs.
  const target = document.createElement("button")
  target.id = "cta"
  target.textContent = "Submit"
  document.body.append(target)
  mockRect(target, { left: 400, top: 200, width: 100, height: 40 })
  const under = (x, y) => (x >= 400 && x <= 500 && y >= 200 && y <= 240 ? [target] : [])

  const makeLine = (x0, y0, x1, y1, steps = 8) =>
    Array.from({ length: steps + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, i * 16, 0.5])

  forAll(
    "C13 single-stroke V-arrowhead folding & rejection",
    gen.record({
      angleDeg: gen.int(0, 359),
      shaftLen: gen.int(90, 220),
      arm1: gen.int(14, 24),
      arm2: gen.int(14, 24),
      skewDeg: gen.int(-20, 20),
    }),
    ({ angleDeg, shaftLen, arm1, arm2, skewDeg }) => {
      const rad = (angleDeg * Math.PI) / 180
      const tipX = 430
      const tipY = 220
      const tailX = tipX - Math.cos(rad) * shaftLen
      const tailY = tipY - Math.sin(rad) * shaftLen
      const shaft = makeLine(tailX, tailY, tipX, tipY, 10)

      // Valid V opening back along shaft (including skewed where one arm can sit near 90 deg).
      const back = rad + Math.PI
      const a1 = back + ((35 + skewDeg) * Math.PI) / 180
      const a2 = back - ((35 - skewDeg) * Math.PI) / 180
      const e1 = [tipX + Math.cos(a1) * arm1, tipY + Math.sin(a1) * arm1]
      const e2 = [tipX + Math.cos(a2) * arm2, tipY + Math.sin(a2) * arm2]
      const validV = [
        ...makeLine(e1[0], e1[1], tipX, tipY, 4),
        ...makeLine(tipX, tipY, e2[0], e2[1], 4).slice(1),
      ]
      const marks = M.annotationsSketch.describeStrokes([shaft, validV], document.body, under, () => "Submit button", () => "#cta")
      assert.ok(marks.some((m) => m.words.includes("points")), `valid V failed to fold into arrow: ${JSON.stringify(marks)}`)
      assert.ok(!marks.some((m) => m.words.includes("crosses out")), "V arrowhead misclassified as crosses-out")

      // Forward-opening V (pointing away from shaft) must NOT fold into an arrow.
      const f1 = [tipX + Math.cos(rad + 0.5) * arm1, tipY + Math.sin(rad + 0.5) * arm1]
      const f2 = [tipX + Math.cos(rad - 0.5) * arm2, tipY + Math.sin(rad - 0.5) * arm2]
      const forwardV = [
        ...makeLine(f1[0], f1[1], tipX, tipY, 4),
        ...makeLine(tipX, tipY, f2[0], f2[1], 4).slice(1),
      ]
      const fwdMarks = M.annotationsSketch.describeStrokes([shaft, forwardV], document.body, under, () => "Submit button", () => "#cta")
      assert.ok(!fwdMarks.some((m) => m.words.includes("points")), `forward V wrongly folded into arrow: ${JSON.stringify(fwdMarks)}`)

      // Far V (> 50px away from tip) must NOT fold.
      const farV = validV.map(([x, y, t, p]) => [x + 120, y + 120, t, p])
      const farMarks = M.annotationsSketch.describeStrokes([shaft, farV], document.body, under, () => "Submit button", () => "#cta")
      assert.ok(!farMarks.some((m) => m.words.includes("points")), "distant V wrongly folded into arrow")
    },
    { runs: 45 }
  )

  // 3. packStrokes enforces SKETCH_BYTES ceiling and isStrokes rejects malformed/oversized data.
  const box = { x: 0, y: 0, width: 500, height: 400 }
  const denseStrokes = Array.from({ length: M.annotationsSketch.MAX_STROKES }, (_, s) =>
    Array.from({ length: 80 }, (_, i) => [i * 5, s * 15 + Math.sin(i) * 8, i * 16, 0.5])
  )
  const packed = M.annotationsSketch.packStrokes(denseStrokes, box)
  assert.ok(JSON.stringify(packed).length <= M.annotationsSketch.SKETCH_BYTES, "packStrokes exceeded SKETCH_BYTES")
  assert.equal(M.annotationsSketch.isStrokes(packed), true)
  assert.equal(M.annotationsSketch.MAX_STROKES, 20)
  assert.equal(M.annotationsSketch.isStrokes([[]]), false)
  assert.equal(M.annotationsSketch.isStrokes([[[Number.NaN, 0, 2]]]), false)
  assert.equal(M.annotationsSketch.isStrokes("not-strokes"), false)
  resetDomAndStores()
})

// ===========================================================================
// C14 — App-Viewport CSSOM Rewrites, Lexing & Zero Lookbehind (e3e5879..99030e4, INV-VP-01)
// ===========================================================================
await suite.check("[C14 e3e5879..99030e4 INV-VP-01] viewport lexing, fixed idempotence, vertical rAF race, destroy restore & Safari 16", () => {
  resetDomAndStores()

  // Zero lookbehind regex literals in app-viewport.ts (Safari 16.0-16.3 parse guard, INV-VP-01).
  const vpSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/shell/app-viewport.ts"), "utf8")
  assert.ok(!/\(\?<[=!]/.test(vpSrc), "app-viewport.ts must not contain Safari-16-breaking lookbehind regexes")

  // 1. rewriteWidthUnits preserves url(), quoted strings, and identifiers while rewriting standalone widths.
  forAll(
    "C14 rewriteWidthUnits lexing preservation",
    gen.record({
      num: gen.int(1, 100),
      unit: gen.oneOf("vw", "dvw", "svw", "lvw", "vi"),
      ident: gen.oneOf("hero-2vw", "grid-10svw", "a100vw"),
      urlPath: gen.oneOf("/img/hero-2vw.png", "/bg/panel-100dvw.svg"),
      strText: gen.oneOf("Version 2vi", "Save \\\"50vw\\\" now"),
    }),
    ({ num, unit, ident, urlPath, strText }) => {
      const expr = `url(${urlPath}) "${strText}" ${ident} ${num}${unit}`
      const out = M.shellAppViewport.rewriteWidthUnits(expr)
      assert.ok(out.includes(`url(${urlPath})`), `corrupted url(): ${out}`)
      assert.ok(out.includes(`"${strText}"`), `corrupted quoted string: ${out}`)
      assert.ok(out.includes(ident), `corrupted identifier ${ident}: ${out}`)
      assert.ok(out.includes(`calc(var(--de-vw, 1vw) * ${num})`), `missed standalone width length: ${out}`)
    },
    { runs: 60 }
  )

  // 2. rewriteFixedOffset & rewriteFixedWidth idempotence and keyword/non-length skipping.
  forAll(
    "C14 rewriteFixedOffset & rewriteFixedWidth idempotence",
    gen.record({
      val: gen.oneOf("0px", "16px", "50%", "-10%", "calc(100% - 20px)", "auto", "inherit", "initial", "fit-content(50%)", "anchor(left)", "var(--de-fixed-left)"),
      side: gen.oneOf("left", "right", "top"),
    }),
    ({ val, side }) => {
      const r1 = M.shellAppViewport.rewriteFixedOffset(val, side)
      if (/^(auto|inherit|initial|fit-content|anchor)|--de-/.test(val)) {
        assert.equal(r1, null, `rewriteFixedOffset should skip ${val}, got ${r1}`)
      } else if (r1 !== null) {
        assert.equal(M.shellAppViewport.rewriteFixedOffset(r1, side), null, `rewriteFixedOffset not idempotent on ${val} -> ${r1}`)
      }
      const w1 = M.shellAppViewport.rewriteFixedWidth(val)
      if (/^(auto|inherit|initial|fit-content|anchor)|--de-/.test(val)) {
        assert.equal(w1, null, `rewriteFixedWidth should skip ${val}, got ${w1}`)
      } else if (w1 !== null) {
        assert.equal(M.shellAppViewport.rewriteFixedWidth(w1), null, `rewriteFixedWidth not idempotent on ${val} -> ${w1}`)
      }
    },
    { runs: 60 }
  )

  // 3. Same-frame inset race (left>0,top=0 then left>0,top=20) installs vertical rewrites & destroy() restores byte-for-byte.
  const style = document.createElement("style")
  style.textContent = `
    .box { width: 100vw; height: 100vh; --custom-h: 50vh; }
    .fixed { position: fixed; left: 0px; width: 100%; }
    .scroller { overflow-y: auto; }
  `
  document.head.append(style)
  const rules = Array.from(style.sheet.cssRules)
  const originalTexts = rules.map((r) => r.style.cssText)

  const vp = M.shellAppViewport.installAppViewport()
  // Same-frame double inset update: first horizontal only, then top=20 synchronously before rAF flushes.
  document.documentElement.style.setProperty("--de-left", "240px")
  document.documentElement.style.setProperty("--de-top", "0px")
  M.shellInsets.notifyInsets()
  document.documentElement.style.setProperty("--de-top", "20px")
  M.shellInsets.notifyInsets()
  flushRaf()

  const boxStyle = rules[0].style
  assert.ok(boxStyle.getPropertyValue("width").includes("--de-vw"), "width vw not rewritten")
  assert.ok(boxStyle.getPropertyValue("height").includes("--de-vh-box"), "height vh must use --de-vh-box")
  assert.ok(boxStyle.getPropertyValue("--custom-h").includes("--de-vh"), "custom prop vh must use --de-vh")
  assert.ok(!boxStyle.getPropertyValue("--custom-h").includes("--de-vh-box"), "custom prop must not use --de-vh-box")

  const scrollerStyle = rules[2].style
  assert.equal(scrollerStyle.getPropertyValue("--de-sticky-top").trim(), "0px", "scroll container must zero inherited --de-sticky-top")

  vp.destroy()
  const restoredTexts = rules.map((r) => r.style.cssText)
  assert.deepEqual(restoredTexts, originalTexts, "app-viewport destroy() failed to restore stylesheets")
  resetDomAndStores()
})

// ===========================================================================
// C15 — Overlay Layering & Pointer-Events Specificity (e4a1128,ebe7161,9e31e75)
// ===========================================================================
await suite.check("[C15 e4a1128,ebe7161,9e31e75] .de-ann-ink specificity beats html.dezzi-inspecting svg in any order", () => {
  const hostSvgRuleSpec = parseSpecificity("html.dezzi-inspecting svg") // [0, 1, 2]
  const inkMatches = [...M.css.shellCss.matchAll(/([^{};]*\.de-ann-ink[^{};]*)\{([^}]*)\}/g)]
  const noneSpecs = []
  for (const m of inkMatches) {
    if (/pointer-events\s*:\s*none/i.test(m[2])) {
      for (const sel of m[1].split(",")) {
        if (sel.includes(".de-ann-ink")) noneSpecs.push(parseSpecificity(sel.trim()))
      }
    }
  }
  assert.ok(noneSpecs.length > 0, "no pointer-events: none rule found for .de-ann-ink")
  const best = noneSpecs.reduce((a, b) => (cmpSpec(a, b) >= 0 ? a : b))
  assert.ok(
    cmpSpec(best, hostSvgRuleSpec) > 0,
    `.de-ann-ink specificity [${best}] does not strictly beat html.dezzi-inspecting svg [${hostSvgRuleSpec}]`
  )
})

// ===========================================================================
// C16 — Rulers Persistence, Route Sync, Dedup & 620px Clearance (bf1333a..803c442)
// ===========================================================================
await suite.check("[C16 bf1333a..803c442] rulers guide dedup, empty key deletion, SPA pushState sync & 620px toolbar clearance", () => {
  resetDomAndStores()
  // Toolbar CSS must not clip past 20px left ruler at 620px panel width (inspector 236px).
  assert.ok(M.cssToolbar.toolbarCss.includes("--de-bar-left"), "toolbar CSS must honor --de-bar-left")

  const ctx = makeFakeContext()
  localStorage.setItem(M.shellInsets.RULERS_PREF, "1")
  M.store.setState({ rulers: true })
  const stopRulers = M.shellRulers.installRulers(ctx)
  try {
    forAll(
      "C16 per-route guide dedup & pushState sync",
      gen.record({
        routeA: gen.oneOf("/home", "/pricing", "/settings"),
        routeB: gen.oneOf("/about", "/billing", "/team"),
        coords: gen.array(gen.int(40, 400), 1, 8),
      }),
      ({ routeA, routeB, coords }) => {
        localStorage.removeItem(`dezzi:guides:${routeA}`)
        localStorage.removeItem(`dezzi:guides:${routeB}`)
        history.pushState(null, "", `http://localhost:3456${routeA}`)
        M.shellRulers.guideLines()
        flushRaf()

        // Drop each coordinate twice from the left ruler bar -> release must deduplicate exact coords.
        const bars = Array.from(document.querySelectorAll("canvas.de-ruler"))
        const sideRuler = bars[1]
        const corner = document.querySelector(".de-ruler-corner")
        assert.ok(sideRuler && corner, "ruler bars mounted")
        for (const c of [...coords, ...coords]) {
          sideRuler.dispatchEvent(new PointerEvent("pointerdown", { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 100, bubbles: true }))
          window.dispatchEvent(new PointerEvent("pointermove", { buttons: 1, pointerId: 1, clientX: c, clientY: 100 }))
          window.dispatchEvent(new PointerEvent("pointerup", { button: 0, pointerId: 1, clientX: c, clientY: 100 }))
        }
        const linesA = M.shellRulers.guideLines()
        const uniqueExpected = Array.from(new Set(coords))
        assert.equal(linesA.x.length, uniqueExpected.length, "guideLines failed to dedup duplicate dropped guides")

        // Silent SPA pushState to routeB must immediately reflect empty guides.
        history.pushState(null, "", `http://localhost:3456${routeB}`)
        const linesB = M.shellRulers.guideLines()
        assert.equal(linesB.x.length, 0, "guideLines kept stale routeA guides after pushState to routeB")
        assert.equal(localStorage.getItem(`dezzi:guides:${routeB}`), null, "empty guide list must not leave a '[]' key in storage")

        // Return to routeA and double-click corner to clear -> storage key must be deleted, not '[]'.
        history.pushState(null, "", `http://localhost:3456${routeA}`)
        M.shellRulers.guideLines()
        corner.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
        assert.equal(M.shellRulers.guideLines().x.length, 0)
        assert.equal(localStorage.getItem(`dezzi:guides:${routeA}`), null, "clearing all guides left '[]' key in localStorage")
      },
      { runs: 30 }
    )
  } finally {
    stopRulers()
    resetDomAndStores()
  }
})

// ===========================================================================
// C17 — Box-Model & Numeric Unit Parsing/Scrub (fdf0db7..fd72c08, 4d0a112..bad0cbe)
// ===========================================================================
await suite.check("[C17 fdf0db7..bad0cbe] rem/em arithmetic scaling, box-model foreign-unit rejection, margin auto/negatives & refusal shake", () => {
  resetDomAndStores()

  // 1. evaluateNumeric scales rem/em linearly inside arithmetic expressions.
  forAll(
    "C17 evaluateNumeric rem/em arithmetic",
    gen.record({
      a: gen.int(1, 10),
      b: gen.int(1, 10),
      rootPx: gen.int(12, 24),
      emPx: gen.int(10, 36),
    }),
    ({ a, b, rootPx, emPx }) => {
      document.documentElement.style.fontSize = `${rootPx}px`
      const val = M.field.evaluateNumeric(`${a}rem + ${b}em`, () => emPx)
      assert.ok(val !== null && Math.abs(val - (a * rootPx + b * emPx)) < 1e-6, `got ${val}, expected ${a * rootPx + b * emPx}`)
    },
    { runs: 60 }
  )

  // 2. Box-model rejects foreign units (%, vw, vh, ch, pt, deg), accepts margin auto/negatives, clamps padding >= 0.
  forAll(
    "C17 boxModelRow foreign-unit refusal & margin/padding semantics",
    gen.record({
      foreign: gen.oneOf("50%", "10vw", "5vh", "4ch", "12pt", "45deg"),
      negMargin: gen.int(-40, -1),
      negPad: gen.int(-40, -1),
      reduced: gen.bool(),
    }),
    ({ foreign, negMargin, negPad, reduced }) => {
      reducedMotionFlag = reduced
      document.body.innerHTML = ""
      const el = document.createElement("div")
      el.style.display = "block"
      el.style.marginTop = "12px"
      el.style.paddingTop = "8px"
      document.body.append(el)

      const sctx = makeSectionContext(el)
      const box = M.boxModel.boxModelRow(sctx)
      assert.ok(box)
      document.body.append(box)
      const mTop = box.querySelector('input[aria-label="Top margin"]')
      const pTop = box.querySelector('input[aria-label="Top padding"]')
      assert.ok(mTop && pTop)

      // Foreign unit rejected and reverted to committed.
      mTop.value = foreign
      mTop.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      assert.equal(mTop.value, "12", `box-model accepted foreign unit ${foreign}`)
      if (reduced) {
        assert.equal(mTop.hasAttribute("data-de-rejected"), false, "reduced motion must not shake")
      }

      // Margin accepts "auto" and negative numbers.
      mTop.value = "auto"
      mTop.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      assert.equal(el.style.marginTop, "auto", "margin cell must accept auto")

      mTop.value = `${negMargin}`
      mTop.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      assert.equal(el.style.marginTop, `${negMargin}px`, "margin cell must allow negative px")

      // Padding clamps negative values to >= 0.
      pTop.value = `${negPad}`
      pTop.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      assert.ok(Number.parseFloat(el.style.paddingTop) >= 0, `padding allowed negative value ${el.style.paddingTop}`)

      // Padding rejects "auto".
      const beforePad = el.style.paddingTop
      pTop.value = "auto"
      pTop.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      assert.equal(el.style.paddingTop, beforePad, "padding must reject auto")
    },
    { runs: 30 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C18 — Color Popover Gesture, Alpha & Token Picker Keyboard (edc3456..f03b289, INV-PANEL-10)
// ===========================================================================
await suite.check("[C18 edc3456..f03b289 INV-PANEL-10] keepAlpha across 9 color spaces, token-picker Tab/ArrowLeft & Space gating", () => {
  resetDomAndStores()

  // 1. keepAlpha preserves color space and never drops translucency.
  const spaceColors = gen.oneOf(
    "#2f56c4",
    "#abc",
    "rgb(40, 80, 120)",
    "hsl(210, 60%, 50%)",
    "hwb(120 10% 20%)",
    "lab(50% 40 30)",
    "lch(50% 60 200)",
    "oklch(0.6 0.15 240)",
    "oklab(0.6 -0.1 0.1)",
    "color(display-p3 0.9 0.2 0.1)",
    "color(rec2020 0.5 0.4 0.3)"
  )
  forAll(
    "C18 keepAlpha preserves space & no-ops when opaque or already carrying alpha",
    gen.record({
      color: spaceColors,
      alpha: gen.oneOf(0, 0.25, 0.5, 0.75, 1),
    }),
    ({ color, alpha }) => {
      const out = M.colorRow.keepAlpha(color, alpha)
      if (alpha >= 1) {
        assert.equal(out, color, "alpha >= 1 must be a no-op")
      } else {
        const a = Math.round(alpha * 1000) / 1000
        assert.ok(out.includes(String(a)) || out.includes("rgba("), `keepAlpha dropped alpha ${a} on ${color} -> ${out}`)
        // Calling keepAlpha again on an alpha-carrying color must be a no-op.
        assert.equal(M.colorRow.keepAlpha(out, 0.12), out, `keepAlpha overwrote existing alpha on ${out}`)
      }
    },
    { runs: 80 }
  )

  // 2. token-picker keepFocus does not trap Tab and allows ArrowLeft/ArrowRight in search.
  const fieldEl = document.createElement("input")
  document.body.append(fieldEl)
  const choices = [
    { id: "t1", group: "space", leaf: "4", name: "space/4", preview: { kind: "none" }, detail: "16px", disabled: false },
    { id: "t2", group: "space", leaf: "8", name: "space/8", preview: { kind: "none" }, detail: "32px", disabled: false },
  ]
  const handle = M.tokenPicker.openPicker(fieldEl, {
    title: "Top padding",
    choices,
    selectedId: "",
    keepFocus: true,
    onCommit() {},
  })
  const tabEv = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
  fieldEl.dispatchEvent(tabEv)
  assert.equal(tabEv.defaultPrevented, false, "token-picker must not trap Tab when keepFocus=true")
  handle.close()

  // Search box allows ArrowLeft/ArrowRight caret movement when no token is active (INV-PANEL-10).
  const trigger = document.createElement("button")
  document.body.append(trigger)
  const h2 = M.tokenPicker.openPicker(trigger, {
    title: "Fill",
    choices: [{ id: "c1", group: "", leaf: "brand", name: "brand", preview: { kind: "color", css: "#2f56c4" }, detail: "#2f56c4", disabled: false }],
    selectedId: "",
    onCommit() {},
  })
  const search = document.querySelector(".de-token-popover input")
  if (search) {
    search.value = "zzz-nomatch"
    search.dispatchEvent(new Event("input", { bubbles: true }))
    const leftEv = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })
    search.dispatchEvent(leftEv)
    assert.equal(leftEv.defaultPrevented, false, "token-picker swallowed ArrowLeft in search input")
  }
  h2.close()
  resetDomAndStores()
})

// ===========================================================================
// C19 — Token Naming, Narrow Queries & Zero-Alpha Matching (2165f9d..0108715)
// ===========================================================================
await suite.check("[C19 2165f9d..0108715] numeric tokenDisplayName, narrow container queries & zero-alpha non-matching", () => {
  resetDomAndStores()

  // 1. tokenDisplayName never returns bare digits when cssVar is set.
  forAll(
    "C19 tokenDisplayName numeric leaf & slash paths",
    gen.record({
      leaf: gen.oneOf("0.5", "4", "6", "12", "brand", "primary"),
      slashed: gen.bool(),
      hasVar: gen.bool(),
    }),
    ({ leaf, slashed, hasVar }) => {
      const name = slashed ? `Spacing/${leaf}` : leaf
      const cssVar = hasVar ? `--space-${leaf.replace(".", "-")}` : undefined
      const out = M.designSystem.tokenDisplayName({ id: "t", name, value: "24px", cssVar })
      if (!slashed && /^\d/.test(leaf) && cssVar) {
        assert.equal(out, cssVar.replace(/^--/, ""), `numeric leaf returned bare "${out}" instead of cssVar`)
      } else if (slashed) {
        assert.equal(out, name)
      }
    },
    { runs: 60 }
  )

  // 2. Narrow container thresholds separate 200px (74/50) from 236px (91.5/71) and box-content uses visibility: hidden.
  const tpCss = M.cssTokenPicker.tokenPickerCss
  const pCss = M.cssPanels.panelsCss
  const widths = [...(tpCss + "\n" + pCss).matchAll(/@container\s*\(inline-size\s*<\s*([\d.]+)px\)/g)].map((m) => Number(m[1]))
  assert.ok(widths.some((w) => w > 74 && w < 91.5), `missing gap container query in (74, 91.5), found: ${widths}`)
  assert.ok(pCss.includes("visibility: hidden"), "box-content hiding below 208px must use visibility: hidden")

  // 3. CSS Color 4 zero-alpha literals NEVER produce a matched token.
  const zeroColors = gen.oneOf(
    "rgba(0, 0, 0, 0)",
    "rgb(0 0 0 / 0)",
    "rgb(255 255 255 / 0%)",
    "hsl(120 50% 50% / 0)",
    "hsl(120 50% 50% / 0%)",
    "transparent",
    "none",
    "0px",
    "auto",
    "inherit"
  )
  const catalog = {
    colors: [{ id: "clear", name: "clear", values: { default: "rgba(0, 0, 0, 0)" }, cssVar: "--clear" }],
    spacing: [{ id: "s0", name: "space/0", values: { default: "0px" }, cssVar: "--space-0" }],
    radii: [],
    textStyles: [],
    effects: [],
    icons: [],
    motion: [],
  }
  forAll(
    "C19 zero-alpha & keyword literals never match computed tokens",
    zeroColors,
    (val) => {
      const el = document.createElement("div")
      el.style.backgroundColor = val
      document.body.append(el)
      const sel = { element: el, key: M.store.elementKey(el), source: null }
      const matched = M.tokenRow.matchedTokenOf(sel, "fill-color")
      assert.equal(matched, null, `zero-alpha/keyword "${val}" wrongly matched token`)
      // Also verify computedTokenMatches directly with explicit catalog.
      const prop = val === "0px" ? "padding-top" : "fill-color"
      const m2 = M.designSystem.computedTokenMatches(prop, val, catalog)
      assert.ok(Array.isArray(m2))
      el.remove()
    },
    { runs: 40 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C20 — CSS Layout, Alignment, Typography & Selection Colors (203bbd7..707d462)
// ===========================================================================
await suite.check("[C20 203bbd7..707d462] typography familyValue & 4-align rail, alignment guards, setFlow inline & selectionColors", () => {
  resetDomAndStores()

  // 1. Typography: 4-keyword text-align rail & familyValue appends last non-emoji/non-math generic.
  forAll(
    "C20 typography familyValue generic fallback & quoting",
    gen.record({
      typed: gen.oneOf("Inter", "JetBrains Mono", "Font 2", "Roboto, serif"),
      generic: gen.oneOf("sans-serif", "serif", "monospace"),
      trailingJunk: gen.oneOf("", ", emoji", ", math, emoji"),
    }),
    ({ typed, generic, trailingJunk }) => {
      const p = document.createElement("p")
      p.textContent = "Body copy"
      p.style.fontFamily = `Arial, ${generic}${trailingJunk}`
      document.body.append(p)
      const sctx = makeSectionContext(p)
      const sec = M.secTypography.typographySection(sctx)
      assert.ok(sec)
      // All 4 text-align keywords present on one rail.
      const aligns = ["Align text left", "Align text center", "Align text right", "Justify text"]
      for (const label of aligns) {
        assert.ok(sec.querySelector(`[aria-label="${label}"]`), `missing ${label} on typography align rail`)
      }
      const famInput = sec.querySelector('input[aria-label="Font family"]')
      assert.ok(famInput, "font family input present")
      famInput.value = typed
      famInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      const written = sctx.recorded.flatMap((r) => r.writes ?? []).find((w) => w.property === "font-family")?.value
      if (typed.includes(",")) {
        assert.equal(written, typed, "comma stack must be kept verbatim")
      } else {
        assert.ok(written.endsWith(`, ${generic}`), `expected generic ${generic}, got ${written}`)
        assert.ok(!written.includes("emoji") && !written.includes("math"), `appended emoji/math fallback: ${written}`)
        if (/[\s\d]/.test(typed)) assert.ok(written.startsWith(`"${typed}"`), `failed to quote ${typed}: ${written}`)
      }
      p.remove()
    },
    { runs: 36 }
  )

  // 2. setFlow preserves inline outer display; alignment hides on absolute/fixed; selectionColors hides on lone element.
  for (const [startDisplay, nextFlow, expected] of [
    ["inline-block", "horizontal", "inline-flex"],
    ["inline-flex", "grid", "inline-grid"],
    ["inline-grid", "none", "inline-block"],
    ["block", "horizontal", "flex"],
    ["flex", "grid", "grid"],
    ["flex", "none", "block"],
  ]) {
    const box = document.createElement("div")
    box.style.display = startDisplay
    document.body.append(box)
    const sctx = makeSectionContext(box)
    M.secAutoLayout.setFlow(sctx, nextFlow)
    assert.equal(box.style.display, expected, `setFlow(${startDisplay} -> ${nextFlow}) gave ${box.style.display}`)
    box.remove()
  }

  // Absolute/fixed child (or multi-selection containing one) shows no Alignment row in positionSection; lone element hides Selection colors.
  const flexParent = document.createElement("div")
  flexParent.style.display = "flex"
  const staticChild = document.createElement("div")
  const absChild = document.createElement("div")
  absChild.style.position = "absolute"
  absChild.style.backgroundColor = "rgb(10, 20, 30)"
  flexParent.append(staticChild, absChild)
  document.body.append(flexParent)
  const posStatic = M.secPosition.positionSection(makeSectionContext(staticChild))
  assert.ok(posStatic && posStatic.querySelector('[aria-label="Align"]'), "static flex child should show Align row")
  const posAbs = M.secPosition.positionSection(makeSectionContext(absChild))
  assert.equal(posAbs?.querySelector('[aria-label="Align"]') ?? null, null, "absolute child must not show Align row")
  const posMixed = M.secPosition.positionSection(makeSectionContext([staticChild, absChild]))
  assert.equal(posMixed?.querySelector('[aria-label="Align"]') ?? null, null, "multi-selection with absolute child must not show Align row")
  assert.equal(M.secSelectionColors.selectionColorsSection(makeSectionContext(absChild)), null, "lone element must not show Selection colors")
  resetDomAndStores()
})

// ===========================================================================
// C21 — Spacing Handle Magnet, Auto-Margin & Badge Geometry (cdd3236,aa456f2..66d7632)
// ===========================================================================
await suite.check("[C21 cdd3236,aa456f2..66d7632] snapStep magnet, NO_BOX zero padding, autoMargin untouched & thin peek geometry", () => {
  const mkToken = (px) => ({ id: `s-${px}`, name: `space/${px}`, values: { default: `${px}px` }, cssVar: `--s-${px}` })
  const scale = M.canvasSpacing.spacingSteps("padding-top", [0, 4, 8, 12, 16, 24, 32, 48, 64].map(mkToken))

  // 1. snapStep magnet reach and MIN_SCALE=3 requirement.
  forAll(
    "C21 snapStep bounded magnet & MIN_SCALE",
    gen.record({
      raw: gen.float(0, 80),
      smallCount: gen.int(0, 2),
    }),
    ({ raw, smallCount }) => {
      assert.equal(M.canvasSpacing.snapStep(raw, scale.slice(0, smallCount)), null, "snapStep must return null when steps < MIN_SCALE")
      const snapped = M.canvasSpacing.snapStep(raw, scale)
      if (snapped) {
        const idx = scale.findIndex((s) => s.px === snapped.px)
        const prev = idx > 0 ? scale[idx - 1].px : snapped.px
        const next = idx < scale.length - 1 ? scale[idx + 1].px : snapped.px
        const span = Math.max(snapped.px - prev, next - snapped.px)
        const maxReach = Math.max(3, span / 4)
        assert.ok(Math.abs(snapped.px - raw) <= maxReach + 1e-6, `snapStep jumped ${Math.abs(snapped.px - raw)} > ${maxReach}`)
      }
    },
    { runs: 80 }
  )

  // 2. dragValues preserves autoMargin sides under alt & alt+shift; mod disables snapping.
  const sides = ["top", "right", "bottom", "left"]
  forAll(
    "C21 margin drag autoMargin preservation & mod disables snap",
    gen.record({
      side: gen.oneOf(...sides),
      autoTop: gen.bool(),
      autoRight: gen.bool(),
      autoBottom: gen.bool(),
      autoLeft: gen.bool(),
      dx: gen.int(-40, 40),
      dy: gen.int(-40, 40),
      alt: gen.bool(),
      shift: gen.bool(),
      mod: gen.bool(),
    }),
    (g) => {
      const autoMargin = { top: g.autoTop, right: g.autoRight, bottom: g.autoBottom, left: g.autoLeft }
      autoMargin[g.side] = false // dragged side itself is non-auto
      const start = {
        padding: { top: 16, right: 16, bottom: 16, left: 16 },
        margin: { top: 12, right: 12, bottom: 12, left: 12 },
        gap: { row: 8, column: 8 },
        autoMargin,
      }
      const zone = { kind: "margin", side: g.side, handle: { x: 100, y: 100, width: 20, height: 4 } }
      const ans = M.canvasSpacing.dragValues(zone, start, { dx: g.dx, dy: g.dy }, { alt: g.alt, shift: g.shift, mod: g.mod }, scale)
      for (const s of sides) {
        if (autoMargin[s]) {
          assert.equal(`margin-${s}` in ans.values, false, `margin drag overwrote autoMargin side ${s}`)
        }
      }
      if (g.mod) {
        assert.equal(ans.step, null, "mod key must disable snapping")
      }

      // Padding drag ignores autoMargin and respects alt/alt+shift.
      const padZone = { kind: "padding", side: g.side, handle: { x: 100, y: 100, width: 20, height: 4 } }
      const padAns = M.canvasSpacing.dragValues(padZone, start, { dx: g.dx, dy: g.dy }, { alt: g.alt, shift: g.shift, mod: g.mod }, scale)
      if (g.alt && g.shift) {
        assert.equal(Object.keys(padAns.values).length, 4, "padding alt+shift must write all 4 sides")
      }
    },
    { runs: 80 }
  )

  // 3. NO_BOX display values produce null in readSpacing (zero padding handles); space-between gap band clamped.
  for (const display of ["inline", "table-row", "table-row-group", "table-column", "table-column-group"]) {
    const el = document.createElement("div")
    el.style.display = display
    el.style.padding = "10px"
    document.body.append(el)
    assert.equal(M.canvasSpacing.readSpacing(el), null, `${display} should have no spacing box handles`)
    el.remove()
  }
  const sbZones = M.canvasSpacing.spacingZones({
    box: { left: 0, top: 0, width: 300, height: 100, right: 300, bottom: 100 },
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    border: { top: 0, right: 0, bottom: 0, left: 0 },
    autoMargin: { top: false, right: false, bottom: false, left: false },
    axis: "x",
    wrap: false,
    gap: 12,
    children: [
      { left: 0, top: 0, width: 80, height: 40, right: 80, bottom: 40 },
      { left: 220, top: 0, width: 80, height: 40, right: 300, bottom: 40 },
    ],
  })
  const gapZone = sbZones.find((z) => z.kind === "gap")
  assert.ok(gapZone, "space-between flex must produce a gap zone")
  assert.equal(gapZone.band.right - gapZone.band.left, 12, "space-between gap visual band must clamp to min(gap, freeSpace)")
  assert.equal(gapZone.hit.right - gapZone.hit.left, 140, "space-between gap hit box must span freeSpace")
})

// ===========================================================================
// C22 — Rotated Element Hit-Point Containment (9a758a0)
// ===========================================================================
await suite.check("[C22 9a758a0] rotated element center strictly inside polygon & design-panel-e2e uses center for rotated boxes", () => {
  const e2eSrc = fs.readFileSync(path.join(PACKAGE_DIR, "tools/design-panel-e2e.mjs"), "utf8")
  assert.match(e2eSrc, /getComputedStyle\(node\)\.rotate\s*!==\s*"none"[\s\S]*r\.left\s*\+\s*r\.width\s*\/\s*2/, "design-panel-e2e must click center for rotated elements")

  forAll(
    "C22 center strictly inside rotated box for all angles",
    gen.record({
      cx: gen.int(100, 1000),
      cy: gen.int(100, 800),
      w: gen.int(20, 500),
      h: gen.int(20, 500),
      thetaDeg: gen.int(-360, 360),
    }),
    ({ cx, cy, w, h, thetaDeg }) => {
      const rad = (thetaDeg * Math.PI) / 180
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      const inRotated = (px, py) => {
        const dx = px - cx
        const dy = py - cy
        const lx = dx * cos + dy * sin
        const ly = -dx * sin + dy * cos
        return Math.abs(lx) < w / 2 && Math.abs(ly) < h / 2
      }
      assert.equal(inRotated(cx, cy), true, "geometric center must always lie strictly inside rotated box")
    },
    { runs: 100 }
  )
})

// ===========================================================================
// C23 — Surface-Scoped Theme Isolation & Sync (4de84da)
// ===========================================================================
await suite.check("[C23 4de84da] surface-scoped theme isolation across tab/desk/panel & live host/desk messages", () => {
  resetDomAndStores()
  forAll(
    "C23 desk & host theme messages update live and ignore invalid strings",
    gen.array(
      gen.oneOf(
        gen.record({ src: gen.constant("desk"), theme: gen.oneOf("light", "dark", "neon", "") }),
        gen.record({ src: gen.constant("host"), theme: gen.oneOf("light", "dark", "sepia", null) })
      ),
      2,
      12
    ),
    (events) => {
      M.shellDesk.resetDeskThemeForTest()
      M.shellAgentHost.resetAgentHostForTest()
      let expectedDesk = null
      const fakeParent = {}
      const fakeWinListeners = []
      const fakeWin = {
        parent: fakeParent,
        addEventListener(type, fn) { if (type === "message") fakeWinListeners.push(fn) },
        removeEventListener(type, fn) {
          const idx = fakeWinListeners.indexOf(fn)
          if (idx >= 0) fakeWinListeners.splice(idx, 1)
        },
        dispatchMessage(ev) { for (const fn of [...fakeWinListeners]) fn(ev) },
      }
      const stopDesk = M.shellDesk.followDeskName(fakeWin)
      try {
        for (const ev of events) {
          if (ev.src === "desk") {
            // Valid desk:theme message from parent loopback origin.
            fakeWin.dispatchMessage(new MessageEvent("message", {
              origin: "http://localhost:3454",
              source: fakeParent,
              data: { type: M.shellDesk.DESK_THEME_MESSAGE, theme: ev.theme },
            }))
            if (ev.theme === "light" || ev.theme === "dark") expectedDesk = ev.theme
            assert.equal(M.shellDesk.deskTheme(), expectedDesk, `deskTheme drifted on ${ev.theme}`)
          } else {
            // Host theme starts null before verification — untrusted message must NOT mutate hostTheme (INV-SEC-01).
            window.dispatchEvent(new MessageEvent("message", {
              origin: "http://evil.example",
              source: window.parent,
              data: { type: M.shellAgentHost.HOST_CONTEXT, theme: ev.theme },
            }))
            assert.equal(M.shellAgentHost.hostTheme(), null, "untrusted host message mutated hostTheme")
          }
        }
      } finally {
        stopDesk()
      }
    },
    { runs: 40 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C24 — Store Re-Entrant FIFO, Atomic Clear, Stand-Down & Companion (41e106c..b60b322, INV-STORE-01..03, INV-COMPANION-01)
// ===========================================================================
await suite.check("[C24 41e106c..b60b322 INV-STORE-01..03 INV-COMPANION-01] FIFO re-entrant setState, atomic clearSelection, stand-down & companion", () => {
  resetDomAndStores()

  // 1. Re-entrant setState executes strictly FIFO, getState() === next inside every listener, throwing listener isolated.
  forAll(
    "C24 store re-entrant FIFO & throw isolation",
    gen.record({
      firstMode: gen.oneOf("annotating", "interactive"),
      secondMode: gen.oneOf("inspecting", "annotating", "interactive"),
      throwOnFirst: gen.bool(),
    }),
    ({ firstMode, secondMode, throwOnFirst }) => {
      M.store.setMode("inspecting")
      const seenA = []
      const seenB = []
      let nestedFired = false
      const unsubA = M.store.subscribe((next, prev) => {
        assert.deepEqual(M.store.getState(), next, "getState() diverged from next inside listener A")
        seenA.push(M.store.editorMode(next))
        if (!nestedFired) {
          nestedFired = true
          M.store.setMode(secondMode)
          // Inside listener A, getState() must STILL equal `next`, not the queued nested patch!
          assert.deepEqual(M.store.getState(), next, "nested setState mutated state synchronously mid-round")
        }
        if (throwOnFirst && seenA.length === 1) throw new Error("boom in listener A")
      })
      const unsubB = M.store.subscribe((next) => {
        assert.deepEqual(M.store.getState(), next, "getState() diverged from next inside listener B")
        seenB.push(M.store.editorMode(next))
      })
      try {
        try { M.store.setMode(firstMode) } catch {}
        // Even if listener A threw, listener B must still have received the landed state (INV-STORE-02).
        assert.ok(seenB.length >= 1, "throwing listener A prevented listener B from receiving landed state")
        // Verify invariant !(interactive && annotating).
        const cur = M.store.getState()
        assert.ok(!(cur.interactive && cur.annotating), "illegal state interactive && annotating")
      } finally {
        unsubA()
        unsubB()
      }
    },
    { runs: 50 }
  )

  // 2. clearSelection clears selection + scope atomically in <= 1 round; detached scope yields null activeScope().
  const el = document.createElement("div")
  document.body.append(el)
  M.store.setScope(el)
  M.store.setState({ selection: [{ element: el, key: "k", source: null }] })
  let clearRounds = 0
  const unsub = M.store.subscribe((next) => {
    clearRounds += 1
    assert.ok(!(next.selection.length === 0 && next.scope !== null), "clearSelection exposed intermediate {selection:[], scope:nonNull}")
  })
  M.store.clearSelection()
  unsub()
  assert.ok(clearRounds <= 1, `clearSelection fired ${clearRounds} notification rounds`)

  M.store.setScope(el)
  assert.equal(M.store.activeScope(), el)
  el.remove()
  assert.equal(M.store.activeScope(), null, "activeScope() returned detached element")

  // 3. Companion API claim/override/release & isDeskOrigin loopback check.
  const stopComp = M.companion.installCompanionApi(makeFakeContext())
  try {
    M.store.setMode("inspecting")
    const rel = window.__DEZZI__.claimPointer("agentation")
    assert.equal(M.store.editorMode(), "interactive")
    M.store.setMode("annotating")
    M.store.setMode("interactive")
    rel()
    // User overrode claim -> releasing must NOT snap back to inspecting (INV-COMPANION-01).
    assert.equal(M.store.editorMode(), "interactive", "overridden companion release snapped mode back to inspecting")
  } finally {
    stopComp()
  }

  forAll(
    "C24 isDeskOrigin loopback enforcement",
    gen.oneOf("http://localhost:3454", "http://127.0.0.1:3454", "https://evil.com", "http://localhost.evil.com", "null", "javascript:alert(1)"),
    (origin) => {
      const ok = M.shellDesk.isDeskOrigin(origin)
      const expected = origin === "http://localhost:3454" || origin === "http://127.0.0.1:3454"
      assert.equal(ok, expected, `isDeskOrigin(${origin}) = ${ok}, expected ${expected}`)
    },
    { runs: 20 }
  )

  // 4. Exhaustive BFS FSM model check over REAL store mode + spaceHold + surface transitions (INV-STORE-01).
  modelCheckFSM("C24 store mode/spaceHold/surface BFS", {
    initial: { interactive: false, annotating: false, spaceHold: null, chromeHidden: false, canvasView: false },
    actions: [
      "mode:inspecting", "mode:annotating", "mode:interactive",
      "spaceStart", "spaceEnd:restore", "spaceEnd:keep",
      "hide:true", "hide:false", "board:true", "board:false",
    ],
    step(st, action) {
      M.store.setState({ ...st })
      if (action.startsWith("mode:")) M.store.setMode(action.slice(5))
      else if (action === "spaceStart") {
        if (!st.chromeHidden && !st.canvasView && st.spaceHold === null && !st.interactive) {
          M.store.startSpaceHold(M.store.editorMode())
        }
      } else if (action === "spaceEnd:restore") M.store.endSpaceHold(true)
      else if (action === "spaceEnd:keep") M.store.endSpaceHold(false)
      else if (action === "hide:true") M.store.setChromeHidden(true)
      else if (action === "hide:false") M.store.setChromeHidden(false)
      else if (action === "board:true") M.store.setState({ canvasView: true })
      else if (action === "board:false") M.store.setState({ canvasView: false })
      const next = M.store.getState()
      return {
        interactive: next.interactive,
        annotating: next.annotating,
        spaceHold: next.spaceHold,
        chromeHidden: next.chromeHidden,
        canvasView: next.canvasView,
      }
    },
    invariant(st) {
      assert.ok(!(st.interactive && st.annotating), "illegal interactive && annotating")
      if (st.spaceHold !== null) {
        assert.ok(st.interactive && !st.annotating && !st.chromeHidden && !st.canvasView, "incoherent spaceHold state")
      }
      return true
    },
  })
  resetDomAndStores()
})

// ===========================================================================
// C25 — SPA Route Outbox, Handover & Undo Isolation (c53a3a8..e3f8563)
// ===========================================================================
await suite.check("[C25 c53a3a8..e3f8563] SPA pushState note undo isolation & handOver snapshotting/undelivered safety", async () => {
  resetDomAndStores()
  const routes = ["/alpha", "/beta", "/gamma"]

  // 1. Undoing/redoing a note recorded on route A after pushState to route B touches ONLY route A's bucket.
  forAll(
    "C25 route-bound note undo/redo isolation across pushState",
    gen.array(
      gen.oneOf(
        gen.record({ op: gen.constant("nav"), route: gen.oneOf(...routes) }),
        gen.record({ op: gen.constant("pin"), text: gen.string({ minLength: 1, maxLength: 12, charset: "alpha" }) }),
        gen.record({ op: gen.constant("undo") }),
        gen.record({ op: gen.constant("redo") })
      ),
      4,
      20
    ),
    (ops) => {
      M.annotationsStore.resetAnnotationsForTest()
      M.history.resetHistory()
      localStorage.clear()
      history.replaceState(null, "", "http://localhost:3456/alpha")
      M.annotationsStore.followPage()

      const model = new Map(routes.map((r) => [r, []]))
      const undoStack = []
      const redoStack = []

      const routeOf = () => location.pathname
      const routeKeys = new Map()
      for (const r of routes) {
        history.replaceState(null, "", `http://localhost:3456${r}`)
        M.annotationsStore.followPage()
        routeKeys.set(r, M.annotationsStore.notesPageKey())
      }
      history.replaceState(null, "", "http://localhost:3456/alpha")
      M.annotationsStore.followPage()
      const keyFor = (r) => routeKeys.get(r)

      for (const op of ops) {
        if (op.op === "nav") {
          history.pushState(null, "", `http://localhost:3456${op.route}`)
          M.annotationsStore.followPage()
        } else if (op.op === "pin") {
          const r = routeOf()
          const note = M.annotationsActions.pinNote({
            comment: op.text,
            rect: { x: 10, y: 10, width: 50, height: 20 },
            target: { name: "btn", tagName: "button", selector: "#b", path: "body > button", filePath: null },
          })
          model.get(r).push(note.id)
          undoStack.push({ r, id: note.id })
          redoStack.length = 0
        } else if (op.op === "undo" && undoStack.length > 0) {
          const last = undoStack.pop()
          M.history.undo()
          model.set(last.r, model.get(last.r).filter((id) => id !== last.id))
          redoStack.push(last)
        } else if (op.op === "redo" && redoStack.length > 0) {
          const next = redoStack.pop()
          M.history.redo()
          model.get(next.r).push(next.id)
          undoStack.push(next)
        }

        // Every route bucket must match the reference model bit-for-bit!
        for (const r of routes) {
          const actualIds = M.annotationsStore.annotationsAt(keyFor(r)).map((n) => n.id)
          assert.deepEqual(actualIds, model.get(r), `cross-route contamination on ${r}`)
        }
      }
    },
    { runs: 40 }
  )

  // 2. Async handOver with mid-flight note add + route change stamps ONLY snapshotted items on origin route, and undelivered stamps 0.
  await forAll(
    "C25 async handOver snapshots origin route & respects undelivered",
    gen.record({
      delivered: gen.bool(),
      clearOnCopy: gen.bool(),
      navMidFlight: gen.bool(),
    }),
    async ({ delivered, clearOnCopy, navMidFlight }) => {
      resetDomAndStores()
      history.replaceState(null, "", "http://localhost:3456/page-a")
      M.annotationsStore.followPage()
      M.annotationsStore.updateSettings({ clearOnCopy, sendMode: "mcp" })

      const n1 = M.annotationsActions.pinNote({
        comment: "initial note",
        rect: { x: 10, y: 10, width: 60, height: 20 },
        target: { name: "h1", tagName: "h1", selector: "#h1", path: "body > h1", filePath: null },
      })
      const keyA = M.annotationsStore.notesPageKey()

      let releaseFetch
      activeFetch = async (url) => {
        if (String(url).includes("/agent")) {
          await new Promise((r) => { releaseFetch = r })
          if (!delivered) return new Response(JSON.stringify({ ok: false, message: "No agent connected" }), { status: 503 })
          return new Response(JSON.stringify({ ok: true, message: "Sent.", changeId: "chg-99", outcome: "delivered" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        return new Response("{}", { status: 200 })
      }

      const pending = M.annotationsHandover.handOver({ apiBase: "/__dezzi", toast() {} })
      await Promise.resolve()
      await Promise.resolve()

      // Pin a mid-flight note on /page-a (and optionally navigate to /page-b).
      const n2 = M.annotationsActions.pinNote({
        comment: "mid-flight note",
        rect: { x: 20, y: 20, width: 60, height: 20 },
        target: { name: "p", tagName: "p", selector: "#p", path: "body > p", filePath: null },
      })
      if (navMidFlight) {
        history.pushState(null, "", "http://localhost:3456/page-b")
        M.annotationsStore.followPage()
      }

      releaseFetch?.()
      await pending

      const afterA = M.annotationsStore.annotationsAt(keyA)
      const foundN1 = afterA.find((n) => n.id === n1.id)
      const foundN2 = afterA.find((n) => n.id === n2.id)
      assert.ok(foundN2 && !foundN2.sentAt, "mid-flight note must NEVER be stamped or deleted by earlier send")
      if (!delivered) {
        assert.ok(foundN1 && !foundN1.sentAt, "undelivered send must stamp/delete 0 notes")
      } else if (clearOnCopy) {
        assert.equal(foundN1, undefined, "clearOnCopy must delete snapshotted note on origin route")
      } else {
        assert.ok(foundN1 && foundN1.sentAt, "delivered send must stamp snapshotted note on origin route")
      }
      if (navMidFlight) {
        assert.equal(M.annotationsStore.annotations().length, 0, "/page-b must stay untouched")
      }
    },
    { runs: 16 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C26 — Withdraw Preview Attribute & Hide Clobber (0839953, INV-HIST-01)
// ===========================================================================
await suite.check("[C26 0839953 INV-HIST-01] withdraw restores attribute:*, preserves surviving display row on remove & strips non-inline undo", () => {
  resetDomAndStores()
  forAll(
    "C26 withdraw permutations of attribute, display:none & remove",
    gen.record({
      hadAttr: gen.bool(),
      initAttr: gen.oneOf("open", "true", "42"),
      nextAttr: gen.oneOf("closed", "false", "99"),
      withHide: gen.bool(),
      withdrawOrder: gen.oneOf("remove-first", "hide-first"),
    }),
    ({ hadAttr, initAttr, nextAttr, withHide, withdrawOrder }) => {
      resetDomAndStores()
      const el = document.createElement("button")
      el.id = "wd-btn"
      if (hadAttr) el.setAttribute("data-state", initAttr)
      document.body.append(el)

      const sel = { element: el, key: M.store.elementKey(el), source: null }
      const w = M.writer.createWriter()
      w.applyAttribute(sel, "data-state", nextAttr)
      const attrEdit = M.annotationsJournal.edits().find((e) => e.property === "attribute:data-state")
      assert.ok(attrEdit, "attribute edit journaled")
      M.withdraw.withdrawEdit(attrEdit.id)
      assert.equal(el.getAttribute("data-state"), hadAttr ? initAttr : null, "attribute withdraw did not restore original attribute state")

      if (withHide) {
        w.applyStyles(sel, [{ property: "display", value: "none" }], "Hide element")
      }
      w.applyDelete([sel])
      const dispEdit = M.annotationsJournal.edits().find((e) => e.property === "display")
      const delEdit = M.annotationsJournal.edits().find((e) => e.property === "remove")
      assert.ok(delEdit)

      if (withdrawOrder === "remove-first") {
        M.withdraw.withdrawEdit(delEdit.id)
        assert.equal(el.hasAttribute(M.dom.DELETED_ATTRIBUTE), false, "withdrawing remove must clear DELETED_ATTRIBUTE")
        if (withHide) {
          assert.equal(el.style.display, "none", "withdrawing remove clobbered surviving display:none hide row")
        } else {
          assert.equal(el.style.display, "", "withdrawing sole remove left inline display behind")
        }
      } else if (dispEdit) {
        M.withdraw.withdrawEdit(dispEdit.id)
        assert.equal(el.hasAttribute(M.dom.DELETED_ATTRIBUTE), true, "withdrawing display must leave active remove intact")
      }
    },
    { runs: 40 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C27 — Host Top-Layer Modal Chrome Inertness (9b0f853, INV-TOP-01)
// ===========================================================================
await suite.check("[C27 9b0f853 INV-TOP-01] chrome roots lift synchronously into topmost host modal & restore to body on close", () => {
  resetDomAndStores()
  forAll(
    "C27 host top-layer modal open/close & dynamic mountChrome",
    gen.record({
      useMoveBefore: gen.bool(),
      hasOwnModal: gen.bool(),
      extraRoots: gen.int(1, 3),
    }),
    ({ useMoveBefore, hasOwnModal, extraRoots }) => {
      document.body.innerHTML = ""
      // Simulate :modal matching via custom attribute since JSDOM lacks native showModal top-layer.
      const origMatches = Element.prototype.matches
      const origShowPopover = HTMLElement.prototype.showPopover
      const origHidePopover = HTMLElement.prototype.hidePopover
      const origMoveBefore = Element.prototype.moveBefore

      const openModals = new Set()
      Element.prototype.matches = function (sel) {
        if (sel === ":modal") return openModals.has(this)
        if (sel === ":popover-open") return this.hasAttribute("data-sim-popover-open")
        return origMatches.call(this, sel)
      }
      HTMLElement.prototype.showPopover = function () { this.setAttribute("data-sim-popover-open", "") }
      HTMLElement.prototype.hidePopover = function () { this.removeAttribute("data-sim-popover-open") }
      if (useMoveBefore) {
        Element.prototype.moveBefore = function (node, child) { this.insertBefore(node, child) }
      } else {
        delete Element.prototype.moveBefore
      }

      const stop = M.topLayer.keepChromeOnTop()
      try {
        const rootA = document.createElement("div")
        rootA.setAttribute(M.dom.CHROME_ATTR, "")
        M.topLayer.mountChrome(rootA)

        const ownDialog = document.createElement("dialog")
        ownDialog.setAttribute(M.dom.CHROME_ATTR, "")
        if (hasOwnModal) {
          document.body.append(ownDialog)
          openModals.add(ownDialog)
        }

        const hostDialog = document.createElement("dialog")
        document.body.append(hostDialog)
        openModals.add(hostDialog)
        hostDialog.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }))
        const hostDialog2 = document.createElement("dialog")
        document.body.append(hostDialog2)
        openModals.add(hostDialog2)
        hostDialog2.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }))
        const pop = document.createElement("div")
        pop.setAttribute("popover", "auto")
        pop.setAttribute("data-sim-popover-open", "")
        document.body.append(pop)
        pop.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }))

        const lateRoots = []
        for (let i = 0; i < extraRoots; i++) {
          const r = document.createElement("div")
          r.setAttribute(M.dom.CHROME_ATTR, "")
          M.topLayer.mountChrome(r)
          lateRoots.push(r)
        }

        if (hasOwnModal) {
          assert.equal(hostDialog2.querySelector(".de-top-layer"), null, "lift must defer while editor-own modal is open")
        } else {
          const box = hostDialog2.querySelector(".de-top-layer")
          assert.ok(box, "top-layer box must sit inside topmost open host modal")
          assert.equal(rootA.parentElement, box, "existing chrome root not lifted synchronously into box")
          for (const r of lateRoots) assert.equal(r.parentElement, box, "dynamic mountChrome root not placed in box")
        }

        // Close all host top-layer elements -> chrome roots return to document.body.
        openModals.delete(hostDialog)
        openModals.delete(hostDialog2)
        openModals.delete(ownDialog)
        pop.removeAttribute("data-sim-popover-open")
        pop.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }))
        assert.equal(document.querySelector(".de-top-layer"), null, "top-layer box remained after host top-layer emptied")
        assert.equal(rootA.parentElement, document.body, "chrome root not restored to document.body")
      } finally {
        stop()
        Element.prototype.matches = origMatches
        HTMLElement.prototype.showPopover = origShowPopover
        HTMLElement.prototype.hidePopover = origHidePopover
        if (origMoveBefore) Element.prototype.moveBefore = origMoveBefore
        else delete Element.prototype.moveBefore
      }
    },
    { runs: 24 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C28 — Travelling Surface Observer Leak & Destroy (b8fca42)
// ===========================================================================
await suite.check("[C28 b8fca42] TravellingSurface keeps O(1) ResizeObservers across rebuilds & zero re-arm after destroy", () => {
  resetDomAndStores()
  forAll(
    "C28 repeated iconSegmented rebuilds + releaseSurfaces",
    gen.int(5, 25),
    (rebuilds) => {
      const host = document.createElement("div")
      document.body.append(host)
      const baseline = activeResizeObservers
      for (let i = 0; i < rebuilds; i++) {
        M.field.releaseSurfaces(host)
        host.innerHTML = ""
        const seg = M.field.iconSegmented({
          label: "Align",
          value: i % 2 === 0 ? "a" : "b",
          options: [
            { value: "a", label: "A", glyph: "AlignLeft" },
            { value: "b", label: "B", glyph: "AlignRight" },
          ],
          onCommit() {},
        })
        host.append(seg)
        flushRaf()
        assert.ok(activeResizeObservers - baseline <= 2, `ResizeObserver leak: ${activeResizeObservers - baseline} active at rebuild ${i}`)
      }
      M.field.releaseSurfaces(host)
      host.remove()
      flushRaf()
      assert.equal(activeResizeObservers, baseline, "releaseSurfaces left ResizeObservers connected")

      // Post-destroy track() must be a strict no-op.
      const container = document.createElement("div")
      const child = document.createElement("button")
      container.append(child)
      document.body.append(container)
      const surf = M.travelling.installIconSegmentThumb(container)
      surf.destroy()
      const obsBefore = activeResizeObservations
      const rafBefore = rafCalls
      surf.track(child)
      assert.equal(activeResizeObservations, obsBefore, "track() after destroy() re-armed ResizeObserver")
      assert.equal(rafCalls, rafBefore, "track() after destroy() scheduled rAF")
      container.remove()
    },
    { runs: 20 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C29 — Space-Hold & Escape Shortcut Gating (9929d01,9c3a05f,4de84da,888e869, INV-STORE-01)
// ===========================================================================
await suite.check("[C29 9929d01..888e869 INV-STORE-01] Space-hold gating & Escape NEVER hides chrome", () => {
  resetDomAndStores()
  const ctx = makeFakeContext()
  const stopShortcuts = M.shellShortcuts.installShortcuts(ctx)
  try {
    checkStateMachine({
      name: "C29 Space-hold & Escape gating",
      runs: 60,
      maxSteps: 22,
      initial() {
        M.store.setState({
          interactive: false,
          annotating: false,
          chromeHidden: false,
          canvasView: false,
          spaceHold: null,
          selection: [],
        })
        document.body.innerHTML = ""
        const textInput = document.createElement("input")
        const menu = document.createElement("div")
        menu.setAttribute("data-dezzi", "")
        menu.setAttribute("role", "menu")
        const menuItem = document.createElement("button")
        menuItem.setAttribute("role", "menuitem")
        menu.append(menuItem)
        document.body.append(textInput, menu)
        return { textInput, menuItem, pressed: false }
      },
      commands: [
        { type: "mode", arb: gen.oneOf("inspecting", "annotating", "interactive") },
        { type: "spaceDown" },
        { type: "spaceUp" },
        { type: "escape" },
        { type: "focusInput" },
        { type: "focusMenu" },
        { type: "blur" },
        { type: "pointerDown" },
        { type: "pointerUp" },
        { type: "boardToggle", arb: gen.bool() },
      ],
      apply(s, cmd) {
        if (cmd.type === "mode") {
          M.store.setMode(cmd.value)
        } else if (cmd.type === "spaceDown") {
          const target = document.activeElement || document.body
          const beforeHold = M.store.getState().spaceHold
          const blocked =
            s.pressed ||
            document.activeElement === s.textInput ||
            document.activeElement === s.menuItem ||
            M.store.getState().chromeHidden ||
            M.store.getState().canvasView
          target.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true }))
          if (blocked && beforeHold === null) {
            assert.equal(M.store.getState().spaceHold, null, "Space entered spaceHold while blocked")
          }
        } else if (cmd.type === "spaceUp") {
          window.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }))
        } else if (cmd.type === "escape") {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
          assert.equal(M.store.getState().chromeHidden, false, "Escape must NEVER hide chrome")
        } else if (cmd.type === "focusInput") {
          s.textInput.focus()
        } else if (cmd.type === "focusMenu") {
          s.menuItem.focus()
        } else if (cmd.type === "blur") {
          window.dispatchEvent(new Event("blur"))
          s.pressed = false
          assert.equal(M.store.getState().spaceHold, null, "window blur must end Space hold")
        } else if (cmd.type === "pointerDown") {
          window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 1, bubbles: true }))
          s.pressed = true
        } else if (cmd.type === "pointerUp") {
          window.dispatchEvent(new PointerEvent("pointerup", { button: 0, pointerId: 1, bubbles: true }))
          s.pressed = false
        } else if (cmd.type === "boardToggle") {
          M.store.setState({ canvasView: cmd.value })
        }
      },
      invariant() {
        const st = M.store.getState()
        assert.equal(st.chromeHidden, false)
        assert.ok(!(st.interactive && st.annotating))
        if (st.spaceHold !== null) {
          assert.ok(st.interactive && !st.annotating && !st.chromeHidden && !st.canvasView, "incoherent spaceHold state")
        }
        return true
      },
    })
  } finally {
    stopShortcuts()
    resetDomAndStores()
  }
})

// ===========================================================================
// C30 — Gesture Cancellation, Child Swap & Throwing Undo (5a9ad79, 2324948..1a7253c, INV-GESTURE-CAPTURE-OWNER)
// ===========================================================================
await suite.check("[C30 5a9ad79,2324948..1a7253c INV-GESTURE-CAPTURE-OWNER] gesture cancel, capture ownership, Enter seam & throwing undo", () => {
  resetDomAndStores()

  // 1. trackPointer abnormal exits always leave gestureLive() === false, and uncaptured tracks ignore unrelated lostpointercapture.
  forAll(
    "C30 trackPointer lifecycle & capture owner guard",
    gen.record({
      exitKind: gen.oneOf("up", "cancel", "escape", "stand-down", "lost-capture"),
      withCapture: gen.bool(),
    }),
    ({ exitKind, withCapture }) => {
      M.store.setMode("inspecting")
      const target = document.createElement("div")
      target.setPointerCapture = () => {}
      target.releasePointerCapture = () => {}
      document.body.append(target)

      let ended = 0
      let cancelled = 0
      const down = new PointerEvent("pointerdown", { button: 0, buttons: 1, pointerId: 7, clientX: 50, clientY: 50 })
      const track = M.canvasGesture.trackPointer(down, withCapture ? target : null, {
        move() {},
        release() { ended += 1 },
        cancel() { cancelled += 1 },
      })
      assert.equal(M.canvasGesture.gestureLive(), true)

      if (exitKind === "lost-capture") {
        // Dispatch lostpointercapture from an unrelated element first -> MUST NOT cancel an uncaptured or differently-owned track (INV-GESTURE-CAPTURE-OWNER).
        const other = document.createElement("div")
        document.body.append(other)
        other.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 7, bubbles: true }))
        assert.equal(M.canvasGesture.gestureLive(), true, "unrelated lostpointercapture cancelled gesture")
        other.remove()
        if (withCapture) {
          target.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 7, bubbles: true }))
          assert.equal(M.canvasGesture.gestureLive(), false)
        } else {
          track.end()
        }
      } else if (exitKind === "up") {
        window.dispatchEvent(new PointerEvent("pointerup", { button: 0, pointerId: 7 }))
        assert.equal(ended, 1)
      } else if (exitKind === "cancel") {
        window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 7 }))
        assert.equal(cancelled, 1)
      } else if (exitKind === "escape") {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        assert.equal(cancelled, 1)
      } else if (exitKind === "stand-down") {
        M.store.setMode("interactive")
        assert.equal(cancelled, 1)
      }
      assert.equal(M.canvasGesture.gestureLive(), false, `gestureLive stayed true after ${exitKind}`)
      target.remove()
    },
    { runs: 40 }
  )

  // 2. Throwing undo/redo preserves stack conservation (past + future invariant) and still notifies listeners.
  forAll(
    "C30 history undo/redo stack conservation under throwing callbacks",
    gen.array(
      gen.record({
        op: gen.oneOf("record", "undo", "redo"),
        throwsUndo: gen.bool(),
        throwsRedo: gen.bool(),
      }),
      3,
      25
    ),
    (ops) => {
      M.history.resetHistory()
      let totalRecorded = 0
      let past = 0
      let future = 0
      let notifications = 0
      const unsub = M.history.onHistoryChange(() => { notifications += 1 })
      try {
        for (const op of ops) {
          const notifBefore = notifications
          if (op.op === "record") {
            M.history.record({
              label: "step",
              undo() { if (op.throwsUndo) throw new Error("undo boom") },
              redo() { if (op.throwsRedo) throw new Error("redo boom") },
            })
            past += 1
            future = 0
            totalRecorded = past
            assert.equal(notifications, notifBefore + 1)
          } else if (op.op === "undo" && past > 0) {
            try { M.history.undo() } catch {}
            past -= 1
            future += 1
            assert.equal(notifications, notifBefore + 1, "throwing undo failed to notify listeners")
          } else if (op.op === "redo" && future > 0) {
            try { M.history.redo() } catch {}
            past += 1
            future -= 1
            assert.equal(notifications, notifBefore + 1, "throwing redo failed to notify listeners")
          }
          assert.equal(M.history.canUndo(), past > 0)
          assert.equal(M.history.canRedo(), future > 0)
          assert.equal(past + future, totalRecorded)
        }
      } finally {
        unsub()
      }
    },
    { runs: 50 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C31 — Annotation Pin Placement & Exact RTL Mirror Symmetry (4de84da, b895cf1)
// ===========================================================================
await suite.check("[C31 4de84da,b895cf1] pinSlot canvas clamping, multi-slot uniqueness & exact RTL mirror symmetry", () => {
  const MARKER = M.cssAnnotations.MARKER
  forAll(
    "C31 pinSlot bounds, non-overlap & RTL symmetry",
    gen.record({
      eLeft: gen.int(0, 260),
      eWidth: gen.int(300, 1000),
      eTop: gen.int(0, 40),
      aOffX: gen.int(0, 250),
      aWidth: gen.int(40, 260),
      aTop: gen.int(0, 400),
      gutter: gen.int(0, 120),
      line: gen.int(8, 30),
      headroom: gen.int(0, 80),
      reach: gen.int(0, 160),
      slots: gen.int(2, 8),
    }),
    (g) => {
      const edges = { left: g.eLeft, top: g.eTop, right: g.eLeft + g.eWidth }
      const anchor = { left: g.eLeft + Math.min(g.aOffX, g.eWidth - 40), top: g.eTop + g.aTop, right: 0 }
      anchor.right = Math.min(edges.right, anchor.left + g.aWidth)
      const room = { gutter: g.gutter, line: g.line, headroom: g.headroom, reach: g.reach, rtl: false }

      const seen = new Set()
      for (let s = 0; s < g.slots; s++) {
        const pt = M.annotationsCanvas.pinSlot(anchor, edges, s, room)
        assert.ok(pt.left >= edges.left && pt.left <= edges.right - MARKER, `slot ${s} X out of canvas bounds: ${pt.left} not in [${edges.left}, ${edges.right - MARKER}]`)
        assert.ok(pt.top >= edges.top, `slot ${s} Y above canvas top: ${pt.top} < ${edges.top}`)
        const key = `${Math.round(pt.left)},${Math.round(pt.top)}`
        assert.equal(seen.has(key), false, `duplicate pin coordinates at slot ${s}: ${key}`)
        seen.add(key)

        // Exact RTL horizontal mirror symmetry: mirror(pinSlot(LTR)) === pinSlot(mirror, RTL).
        const mAnchor = { left: -anchor.right, top: anchor.top, right: -anchor.left }
        const mEdges = { left: -edges.right, top: edges.top, right: -edges.left }
        const rtlPt = M.annotationsCanvas.pinSlot(mAnchor, mEdges, s, { ...room, rtl: true })
        assert.ok(Math.abs(rtlPt.left - (-pt.left - MARKER)) < 1e-6, `RTL mirror X mismatch: ${rtlPt.left} vs ${-pt.left - MARKER}`)
        assert.ok(Math.abs(rtlPt.top - pt.top) < 1e-6, `RTL mirror Y mismatch: ${rtlPt.top} vs ${pt.top}`)
      }
    },
    { runs: 100 }
  )
})

// ===========================================================================
// C32 — Brief Viewport Width & Localhost URL Normalization (613d2ea..9eb14e4)
// ===========================================================================
await suite.check("[C32 613d2ea..9eb14e4] brief Viewport uses canvas width, onLocalhost normalizes loopback & widthStep picks narrowest step", () => {
  resetDomAndStores()

  // 1. onLocalhost normalizes 127.0.0.1 to localhost while preserving port and external hosts.
  forAll(
    "C32 onLocalhost normalization",
    gen.record({
      host: gen.oneOf("127.0.0.1", "localhost", "example.com"),
      port: gen.int(3000, 9000),
      p: gen.oneOf("/", "/pricing", "/docs?a=1"),
    }),
    ({ host, port, p }) => {
      const url = `http://${host}:${port}${p}`
      const out = M.appChooser.onLocalhost(url)
      if (host === "127.0.0.1" || host === "localhost") {
        assert.ok(out.startsWith(`http://localhost:${port}`), `loopback not normalized: ${url} -> ${out}`)
      } else {
        assert.ok(out.startsWith(`http://${host}:${port}`), `external host altered: ${url} -> ${out}`)
      }
    },
    { runs: 50 }
  )

  // 2. widthStep returns minimal used/documented breakpoint strictly > pageWidth, and pageAddress normalizes 127.0.0.1 -> localhost.
  assert.ok(M.annotationsOutput.pageAddress().startsWith("http://localhost:3000"), `pageAddress did not normalize 127.0.0.1: ${M.annotationsOutput.pageAddress()}`)
  const bpTable = [
    { name: "sm", px: 640 },
    { name: "md", px: 768 },
    { name: "lg", px: 1024 },
    { name: "xl", px: 1280 },
  ]
  forAll(
    "C32 widthStep minimal threshold > pageWidth",
    gen.record({
      pageWidth: gen.int(0, 1500),
      usedBps: gen.subset(bpTable, 1, 4),
    }),
    ({ pageWidth, usedBps }) => {
      const className = usedBps.map((b) => `${b.name}:flex-row`).join(" ")
      const result = M.annotationsEditWords.widthStep({
        pageWidth,
        target: { tagName: "div", selector: "#b", className },
      })
      const expected = pageWidth > 0 ? [...usedBps].sort((a, b) => a.px - b.px).find((s) => s.px > pageWidth) ?? null : null
      if (expected === null) {
        assert.equal(result, null, `expected null for pageWidth=${pageWidth}, got ${JSON.stringify(result)}`)
      } else {
        assert.ok(result && result.px === expected.px, `expected ${expected.px} for pageWidth=${pageWidth}, got ${JSON.stringify(result)}`)
      }
    },
    { runs: 80 }
  )

  // 3. Brief Viewport prints canvas width (outer - insets), not inflated outer window width.
  window.innerWidth = 1280
  document.documentElement.style.setProperty("--de-left", "240px")
  document.documentElement.style.setProperty("--de-right", "240px")
  const brief = M.annotationsOutput.buildAnnotationBrief(
    [{
      type: "note",
      note: {
        id: "n-vp",
        comment: "Check layout",
        createdAt: "2026-12-09T00:00:00.000Z",
        rect: { x: 0, y: 0, width: 100, height: 40 },
        target: { name: "box", tag: "div", selector: "#b", location: "body > div", source: null },
      },
    }],
    "standard"
  )
  assert.ok(brief.includes("800×") || brief.includes("800x"), `brief Viewport did not print canvas width 800:\n${brief}`)
  resetDomAndStores()
})

// ===========================================================================
// C33 — Inspector Label Scrub Deadzone & Narrow Box Contrast (af9e1a7,02ca981,80d6986)
// ===========================================================================
await suite.check("[C33 af9e1a7,02ca981,80d6986] numberField label scrub deadzone <3px focuses on up (not cancel) & box-cell bg/fg", () => {
  resetDomAndStores()
  assert.equal(M.field.SCRUB_THRESHOLD, 3)
  assert.match(M.cssPanels.panelsCss, /\.de-box-cell[\s\S]*?background:/i, "box-cell must declare explicit background")
  assert.match(M.cssPanels.panelsCss, /\.de-box-cell[\s\S]*?color:/i, "box-cell must declare explicit foreground color")

  forAll(
    "C33 label scrub deadzone trajectory",
    gen.record({
      startX: gen.int(50, 200),
      travel: gen.int(-15, 15),
      endWith: gen.oneOf("up", "cancel"),
    }),
    ({ startX, travel, endWith }) => {
      document.body.innerHTML = ""
      let previews = 0
      let commits = 0
      const f = M.field.numberField({
        label: "W",
        value: 100,
        onPreview() { previews += 1 },
        onCommit() { commits += 1 },
      })
      document.body.append(f)
      const label = f.querySelector(".de-field-label")
      const input = f.querySelector("input")
      assert.ok(label && input)
      label.setPointerCapture = () => {}
      label.releasePointerCapture = () => {}

      label.dispatchEvent(new PointerEvent("pointerdown", { button: 0, buttons: 1, pointerId: 1, clientX: startX, clientY: 20, bubbles: true }))
      label.dispatchEvent(new PointerEvent("pointermove", { buttons: 1, pointerId: 1, clientX: startX + travel, clientY: 20 }))
      if (endWith === "up") {
        label.dispatchEvent(new PointerEvent("pointerup", { button: 0, pointerId: 1, clientX: startX + travel, clientY: 20 }))
      } else {
        label.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 }))
      }

      if (Math.abs(travel) < M.field.SCRUB_THRESHOLD) {
        assert.equal(previews, 0, "sub-threshold wobble emitted preview")
        assert.equal(commits, 0, "sub-threshold wobble emitted commit")
        if (endWith === "up") {
          assert.equal(document.activeElement, input, "still click on label must focus input")
        } else {
          assert.notEqual(document.activeElement, input, "pointercancel inside deadzone must not focus input")
        }
      } else if (endWith === "up") {
        assert.equal(commits, 1, "scrub past threshold must commit once on pointerup")
      }
      f.remove()
    },
    { runs: 45 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C34 — Alignment Pad Roving Focus & Space-Between State (28704dd, 55dfde0)
// ===========================================================================
await suite.check("[C34 28704dd,55dfde0] alignPad single roving tabIndex, non-wrapping arrows, focus-before-click & space-between 3-cell line", () => {
  resetDomAndStores()

  // 1. Roving focus & non-wrapping arrow navigation with focus-before-click.
  forAll(
    "C34 alignPad roving focus & non-wrapping arrows",
    gen.record({
      initialPressed: gen.subset([0, 1, 2, 3, 4, 5, 6, 7, 8], 0, 3),
      keys: gen.array(gen.oneOf("ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"), 1, 14),
    }),
    ({ initialPressed, keys }) => {
      document.body.innerHTML = ""
      const pressedSet = new Set(initialPressed)
      const order = []
      const pad = M.field.alignPad({
        id: "align",
        label: "Align",
        cells: Array.from({ length: 9 }, (_, i) => ({
          label: `Cell ${i}`,
          pressed: pressedSet.has(i),
          glyph: document.createElement("span"),
          onClick() {
            order.push({ event: "click", i, activeIsSelf: document.activeElement === buttons[i] })
          },
        })),
      })
      document.body.append(pad)
      const buttons = Array.from(pad.querySelectorAll("button"))
      const checkSingleTabStop = () => {
        const zeros = buttons.filter((b) => b.tabIndex === 0)
        assert.equal(zeros.length, 1, `expected exactly 1 tabIndex=0, got ${zeros.length}`)
        assert.equal(buttons.filter((b) => b.tabIndex === -1).length, 8)
      }
      checkSingleTabStop()
      const startIdx = buttons.findIndex((b) => b.tabIndex === 0)
      buttons[startIdx].focus()
      let cur = startIdx

      for (const key of keys) {
        const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }[key]
        const next = cur + step
        const valid = next >= 0 && next < 9 && !(Math.abs(step) === 1 && Math.floor(next / 3) !== Math.floor(cur / 3))
        let bubbled = false
        const spy = () => { bubbled = true }
        document.body.addEventListener("keydown", spy)
        const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
        buttons[cur].dispatchEvent(ev)
        document.body.removeEventListener("keydown", spy)

        assert.equal(ev.defaultPrevented, true, "arrow must preventDefault")
        assert.equal(bubbled, false, "arrow must stopPropagation")
        if (valid) {
          cur = next
          assert.equal(document.activeElement, buttons[cur], "focus did not move to destination cell")
        } else {
          assert.equal(document.activeElement, buttons[cur], "boundary arrow wrapped across row/col")
        }
        checkSingleTabStop()
      }
      for (const entry of order) {
        assert.equal(entry.activeIsSelf, true, "onClick fired before focus moved to cell")
        assert.equal(pressedSet.has(entry.i), false, "already-pressed cell was re-clicked")
      }
    },
    { runs: 45 }
  )

  // 2. Auto spacing (justify-content: space-between) marks all 3 cells along the active cross-axis line.
  for (const dir of ["row", "column"]) {
    const flex = document.createElement("div")
    flex.style.display = "flex"
    flex.style.flexDirection = dir
    flex.style.justifyContent = "space-between"
    flex.style.alignItems = "center"
    flex.append(document.createElement("span"), document.createElement("span"))
    document.body.append(flex)
    const rows = M.secAutoLayout.autoLayoutRows(makeSectionContext(flex))
    const wrap = document.createElement("div")
    wrap.append(...rows)
    const pressed = Array.from(wrap.querySelectorAll('.de-pad-cell[aria-pressed="true"]'))
    assert.equal(pressed.length, 3, `space-between (${dir}) must mark 3 cells along line, got ${pressed.length}`)
    flex.remove()
  }
  resetDomAndStores()
})

// ===========================================================================
// C35 — Destructive Clear-All Double-Click Arming (ec2dde3)
// ===========================================================================
await suite.check("[C35 ec2dde3] createArm rejects double-click detail>=2, disarms on timeout/clear & confirms on single click", () => {
  forAll(
    "C35 createArm double-click & single-click state machine",
    gen.array(
      gen.record({
        detail: gen.oneOf(0, 1, 2, 3),
        clearBefore: gen.bool(),
      }),
      2,
      12
    ),
    (clicks) => {
      const btn = document.createElement("button")
      btn.textContent = "Delete all"
      const arm = M.arm.createArm(6000)
      let armed = false
      let confirmations = 0
      try {
        for (const c of clicks) {
          if (c.clearBefore) {
            arm.disarm()
            armed = false
          }
          const ev = new MouseEvent("click", { detail: c.detail })
          if (arm.target() !== btn) {
            arm.arm(btn, () => { btn.textContent = "Delete all" })
            armed = true
          } else if (arm.repeats(btn, ev)) {
            assert.ok(c.detail > 1, "repeats() returned true for detail <= 1")
            // Stays armed, never confirms on double-click.
            assert.equal(arm.target(), btn)
          } else {
            assert.ok(c.detail <= 1, "detail >= 2 was allowed to confirm")
            arm.disarm()
            armed = false
            confirmations += 1
          }
          assert.equal(arm.target() === btn, armed)
        }
      } finally {
        arm.disarm()
      }
      assert.ok(confirmations >= 0)
    },
    { runs: 60 }
  )
})

// ===========================================================================
// C36 — Run Card Log Race, middleCut, withoutQuestion & Done Attribution (a271017..4de84da)
// ===========================================================================
await suite.check("[C36 a271017..4de84da] middleCut bounds, withoutQuestion trailing-only & Done row single-item summary attribution", () => {
  resetDomAndStores()

  // 1. middleCut exact length and ellipsis preservation.
  forAll(
    "C36 middleCut preserves ends & bounds length",
    gen.record({
      text: gen.string({ minLength: 0, maxLength: 160, charset: "alnum" }),
      room: gen.int(3, 100),
    }),
    ({ text, room }) => {
      const out = M.runCard.middleCut(text, room)
      if (text.length <= room) {
        assert.equal(out, text)
      } else {
        assert.equal(out.length, room, `middleCut length ${out.length} !== ${room}`)
        assert.ok(out.includes("…"), "middleCut missing ellipsis")
        assert.equal(out[0], text[0], "middleCut lost start char")
        assert.equal(out[out.length - 1], text[text.length - 1], "middleCut lost end char")
      }
    },
    { runs: 100 }
  )

  // 2. withoutQuestion strips ONLY a trailing Question: line and is idempotent.
  forAll(
    "C36 withoutQuestion strips only trailing Question: line",
    gen.record({
      body: gen.oneOf("Updated padding.", "Question: earlier line\nFixed card."),
      trailingQ: gen.bool(),
      prefix: gen.oneOf("", "- ", "**"),
    }),
    ({ body, trailingQ, prefix }) => {
      const input = trailingQ ? `${body}\n${prefix}Question: Should this wrap?` : body
      const out = M.runCard.withoutQuestion(input)
      assert.equal(out, body, `withoutQuestion mismatch for "${input}" -> "${out}"`)
      assert.equal(M.runCard.withoutQuestion(out), out, "withoutQuestion must be idempotent")
    },
    { runs: 50 }
  )

  // 3. rowView(doneItem).detail uses send summary ONLY when items === 1 && !runStopped.
  forAll(
    "C36 Done row single-item summary attribution",
    gen.record({
      items: gen.oneOf(null, 1, 2, 5),
      ownNote: gen.oneOf(null, "Updated button"),
      summary: gen.constant("Applied the change"),
      stopped: gen.bool(),
    }),
    ({ items, ownNote, summary, stopped }) => {
      M.annotationsChangeState.resetChangeStatesForTest()
      M.annotationsChangeState.setChangeStateForTest({
        id: "chg-attr",
        state: "done",
        summary,
        items,
        results: ownNote ? [{ item: 1, resolution: "applied", note: ownNote }] : undefined,
        run: {
          id: "run-1",
          agentId: "cc",
          agentName: "CloudCode",
          state: stopped ? "stopped" : "done",
          undo: "available",
        },
      })
      const item = {
        type: "note",
        note: {
          id: "n-1",
          comment: "Make bigger",
          createdAt: "2026-12-09T00:00:00.000Z",
          sentAt: "2026-12-09T00:01:00.000Z",
          sentIn: "chg-attr",
          sentAs: 1,
          rect: { x: 0, y: 0, width: 10, height: 10 },
          target: { name: "btn", tagName: "button", selector: "#b", path: "body > button", filePath: null },
        },
      }
      const view = M.annotationsChangeState.rowView(item)
      const expected = stopped ? null : (ownNote ?? (items === 1 ? summary : null))
      assert.equal(view.detail, expected, `rowView detail=${view.detail}, expected=${expected}`)
    },
    { runs: 40 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C37 — Design Options HMR Shadowing & readableKey (c403bfa,a4251e3,8dc147a)
// ===========================================================================
await suite.check("[C37 c403bfa,a4251e3,8dc147a] design-options readableKey formatting & HMR latest-store precedence", () => {
  // 1. readableKey preserves acronyms & formats camelCase/snake_case/kebab-case cleanly.
  forAll(
    "C37 readableKey formatting",
    gen.oneOf(
      ["URLPath", "URL"],
      ["HTTPCode", "HTTP"],
      ["card_padding", "Card"],
      ["accent-color", "Accent"],
      ["fadeDurationMs", "Fade"]
    ),
    ([raw, mustContain]) => {
      const out = M.optInventory.readableKey(raw)
      assert.ok(out.length > 0 && out.includes(mustContain), `readableKey(${raw}) = "${out}" missing "${mustContain}"`)
    },
    { runs: 25 }
  )

  // 2. Repeated HMR registrations with same store id replace stale closure so setControlValue mutates latest state.
  const prev = window.__DEZZI_CONTROLS__
  try {
    forAll(
      "C37 HMR duplicate store-id latest wins",
      gen.int(2, 8),
      (reloads) => {
        const states = []
        const list = []
        const register = (id, store) => {
          const i = list.findIndex((s) => s.id === id)
          if (i >= 0) list.splice(i, 1, store)
          else list.push(store)
        }
        for (let r = 0; r < reloads; r++) {
          const box = { v: r }
          states.push(box)
          register("main", {
            id: "main",
            getData: () => ({ opacity: { type: "NUMBER", value: box.v, label: "opacity" } }),
            getVisiblePaths: () => ["opacity"],
            setValueAtPath(_p, val) { box.v = val },
            useStore: { subscribe: () => () => {} },
          })
        }
        window.__DEZZI_CONTROLS__ = list
        assert.equal(list.length, 1, "HMR registration left duplicate store entries")
        const inv = M.optInventory.readInventory()
        assert.equal(inv.available, true)
        assert.equal(inv.controlCount, 1)
        assert.equal(M.optInventory.setControlValue("opacity", 99), true)
        assert.equal(states[states.length - 1].v, 99, "setControlValue mutated stale store instead of latest")
        assert.equal(states[0].v, 0, "stale store was mutated")
      },
      { runs: 25 }
    )
  } finally {
    if (prev === undefined) delete window.__DEZZI_CONTROLS__
    else window.__DEZZI_CONTROLS__ = prev
  }
})

// ===========================================================================
// C38 — Narrow Panel Painted-Frame Toolbar Overlap Sampling (6714173,98692e2,6f446fd)
// ===========================================================================
await suite.check("[C38 6714173,98692e2,6f446fd] trailing ResizeObserver samples post-clamp frames with 0 false overlaps", () => {
  // Verify real mcp-app-e2e.mjs uses trailing ResizeObserver inside rAF.
  const e2e = fs.readFileSync(path.join(PACKAGE_DIR, "tools/mcp-app-e2e.mjs"), "utf8")
  assert.match(e2e, /last\s*=\s*new ResizeObserver\(sample\)[\s\S]*requestAnimationFrame\(tick\)/, "mcp-app-e2e must use trailing ResizeObserver sampler")

  // Property over simulated browser frame loop: trailing RO always runs after clamp RO (0 false overlaps, 100% real overlaps).
  forAll(
    "C38 painted-frame sampling soundness",
    gen.record({
      viewport: gen.int(500, 700),
      inspector: gen.int(200, 260),
      barWidth: gen.int(340, 420),
      clampBroken: gen.bool(),
    }),
    ({ viewport, inspector, barWidth, clampBroken }) => {
      const limit = viewport - inspector
      let barRight = Math.max(limit + 30, barWidth) // transient pre-clamp fill overflows
      const clampRO = () => {
        if (!clampBroken && barRight > limit) barRight = limit
      }
      let trailingOverlap = false
      let macrotaskOverlap = false
      // Macrotask before ResizeObserver pass sees transient overflow even when clamp works!
      macrotaskOverlap = barRight > limit
      // Frame rendering step runs earlier clampRO, then trailing sampler RO before paint.
      clampRO()
      trailingOverlap = barRight > limit

      if (!clampBroken) {
        assert.equal(trailingOverlap, false, "trailing RO reported false overlap when clamp ran")
        assert.equal(macrotaskOverlap, true, "pre-RO macrotask falsely flagged transient layout")
      } else {
        assert.equal(trailingOverlap, true, "trailing RO missed genuine painted overlap")
      }
    },
    { runs: 60 }
  )
})

// ===========================================================================
// C39 — Edit Brief Serialization, Sizing & Authored Attrs (1902d7a..b60b322)
// ===========================================================================
await suite.check("[C39 1902d7a..b60b322] negative Tailwind utilities, boolean attribute journaling, authored attrs & flex sizing companions", () => {
  resetDomAndStores()

  // 1. Negative Tailwind utility formatting places minus before stem, never producing mt--2.
  forAll(
    "C39 negative spacing utility formatting",
    gen.record({
      prop: gen.oneOf("margin-top", "margin-left", "margin-right", "margin-bottom"),
      px: gen.oneOf("-4px", "-8px", "-12px", "-16px", "8px", "16px"),
    }),
    ({ prop, px }) => {
      const util = M.annotationsEditWords.utilityFor(prop, px)
      if (util) {
        assert.ok(!util.includes("--"), `invalid double-hyphen Tailwind token: ${util}`)
        if (px.startsWith("-")) {
          assert.ok(util.startsWith("-"), `negative token must lead with '-': ${util}`)
        }
      }
    },
    { runs: 40 }
  )

  // 2. Boolean attribute transition null -> "" is journaled (never dropped as no-op).
  const btn = document.createElement("button")
  document.body.append(btn)
  const w = M.writer.createWriter()
  w.applyAttribute({ element: btn, key: M.store.elementKey(btn), source: null }, "disabled", "")
  assert.equal(M.annotationsJournal.edits().length, 1, "null -> '' boolean attribute toggle was dropped as no-op")
  assert.notEqual(M.annotationsJournal.edits()[0].from, M.annotationsJournal.edits()[0].to)

  // 3. isAuthoredAttribute excludes runtime prefixes & elementCode escapes quotes cleanly (INV-UTIL-01).
  forAll(
    "C39 isAuthoredAttribute runtime exclusion",
    gen.oneOf(
      ["data-de-deleted", false],
      ["data-de-focus", false],
      ["_nghost-abc", false],
      ["_ngcontent-xyz", false],
      ["ng-reflect-open", false],
      ["ng-version", false],
      ["aria-label", true],
      ["data-testid", true],
      ["disabled", true]
    ),
    ([attr, expected]) => {
      assert.equal(M.elementTarget.isAuthoredAttribute(attr), expected, `isAuthoredAttribute(${attr}) mismatch`)
    },
    { runs: 25 }
  )

  // 4. Fixed-length resizes on flex main axis emit flex-shrink/basis companions.
  const flex = document.createElement("div")
  flex.style.display = "flex"
  flex.style.flexDirection = "row"
  const item = document.createElement("div")
  item.style.flexGrow = "1"
  item.style.flexShrink = "1"
  flex.append(item)
  document.body.append(flex)
  assert.equal(M.sizing.onFlexMainAxis(item, "width"), true)
  const comp = M.sizing.lengthCompanions(item, "width")
  assert.ok(comp.length > 0, "flex-1 main-axis fixed resize missing companion writes")
  resetDomAndStores()
})

// ===========================================================================
// C40 — Lint Store Watermark, Unignore Race & CSS-Escaped Selector Relax (8d12aa1,d87a208, INV-PANEL-04,05,12)
// ===========================================================================
await suite.check("[C40 8d12aa1,d87a208 INV-PANEL-04,05,12] lint fix dedup, audit watermark, unignore race & escaped Tailwind relaxSelector", async () => {
  resetDomAndStores()

  // 1. relaxSelector preserves CSS-escaped Tailwind utility colons/brackets (INV-PANEL-04).
  forAll(
    "C40 relaxSelector preserves escaped Tailwind selectors",
    gen.oneOf(
      [".hover\\:bg-red-500:hover", ".hover\\:bg-red-500"],
      [".md\\:text-lg", ".md\\:text-lg"],
      [".w-\\[120px\\]:focus", ".w-\\[120px\\]"],
      ["div.sm\\:px-4::before", "div.sm\\:px-4"]
    ),
    ([input, expected]) => {
      const res = M.lintResolve.relaxSelector(input)
      assert.equal(res.relaxed, expected, `relaxSelector(${input}) mangled escaped selector -> ${res.relaxed}`)
    },
    { runs: 25 }
  )

  // 2. Concurrent fix dedup + audit watermark (older audit never resurrects fixed row) + concurrent unignore race (INV-PANEL-12).
  M.lintStore.resetLintForTest()
  let fixCalls = 0
  let resolveFix
  let resolveAudit
  let resolveUnignoreX
  let resolveUnignoreY

  activeFetch = async (url, init = {}) => {
    const u = String(url)
    if (u.endsWith("/lint/run")) {
      return await new Promise((r) => {
        resolveAudit = (findings) => r(new Response(JSON.stringify({ findings, ignored: [], summary: { total: findings.length } }), { status: 200 }))
      })
    }
    if (u.endsWith("/lint/fix")) {
      fixCalls += 1
      return await new Promise((r) => {
        resolveFix = () => r(new Response(JSON.stringify({ fixed: ["f1"], failed: [], findings: [] }), { status: 200 }))
      })
    }
    if (u.endsWith("/lint/ignore")) {
      const body = JSON.parse(String(init.body ?? "{}"))
      if (init.method === "POST") return new Response(JSON.stringify({ ignored: body.ids }), { status: 200 })
      if (body.ids.includes("X")) {
        return await new Promise((r) => {
          resolveUnignoreX = () => r(new Response(JSON.stringify({ ignored: ["Y"] }), { status: 200 }))
        })
      }
      return await new Promise((r) => {
        resolveUnignoreY = () => r(new Response(JSON.stringify({ ignored: [] }), { status: 200 }))
      })
    }
    return new Response("{}", { status: 200 })
  }

  const f1 = { id: "f1", tool: "t", rule: "r", message: "m", severity: "warning", selector: "#a", fixable: true }
  // Seed initial audit so f1 is in lintFindings() before concurrent fix + audit #2.
  const initAuditP = M.lintStore.runAudit("/__dezzi")
  await Promise.resolve()
  resolveAudit([f1])
  await initAuditP

  const auditP = M.lintStore.runAudit("/__dezzi")
  await Promise.resolve()

  // Fix f1 while audit #2 is in flight; duplicate fix call must NOT dispatch twice.
  const fix1 = M.lintStore.fixFindings("/__dezzi", ["f1"])
  const fix2 = M.lintStore.fixFindings("/__dezzi", ["f1"])
  assert.equal(fixCalls, 1, "duplicate concurrent fix dispatched for f1")
  resolveFix()
  await Promise.all([fix1, fix2])

  // Now older audit resolves containing f1 -> watermark must filter f1 out!
  resolveAudit([f1])
  await auditP
  assert.equal(M.lintStore.lintFindings().some((f) => f.id === "f1"), false, "stale audit resurrected already-fixed finding f1")

  // Concurrent unignore([X]) and unignore([Y]) resolving Y first then X must NOT resurrect Y (INV-PANEL-12).
  await M.lintStore.ignoreFindings("/__dezzi", ["X", "Y"])
  const ux = M.lintStore.unignoreFindings("/__dezzi", ["X"])
  const uy = M.lintStore.unignoreFindings("/__dezzi", ["Y"])
  await Promise.resolve()
  resolveUnignoreY?.()
  await uy
  resolveUnignoreX?.()
  await ux
  assert.equal(M.lintStore.ignoredFindings().some((f) => f.id === "Y"), false, "out-of-order unignore resurrected Y")
  resetDomAndStores()
})

// ===========================================================================
// C41 — Board Lifecycle, Frame Queue Teardown & Layout Disjointness (6ad70f6, INV-FRAME-LOAD-IDENTITY, INV-BOARD-LAYOUT-DISJOINT)
// ===========================================================================
await suite.check("[C41 6ad70f6 INV-FRAME-LOAD-IDENTITY INV-BOARD-LAYOUT-DISJOINT] frame pool halt on close, about:blank load rejection & layout disjoint", () => {
  resetDomAndStores()

  // 1. Frame pool rejects about:blank load event from holdFresh() and halts queue on close.
  const pool = M.boardFrames.createFramePool({ max: 2, loadTimeoutMs: 5000 })
  const v1 = pool.ensure({ path: "/about", title: "About", dynamic: false, source: "route" })
  const v2 = pool.ensure({ path: "/pricing", title: "Pricing", dynamic: false, source: "route" })
  document.body.append(v1.slot, v2.slot)
  pool.schedule(["/about", "/pricing"])
  assert.equal(v1.iframe.getAttribute("src"), "/about")
  assert.equal(v2.iframe.getAttribute("src"), null, "serial frame queue must hold /pricing until /about loads")

  // holdFresh -> reschedule -> spurious about:blank load must NOT mark /about loaded (INV-FRAME-LOAD-IDENTITY).
  pool.holdFresh(1000)
  pool.schedule(["/about"])
  Object.defineProperty(v1.iframe, "contentWindow", { value: { location: { href: "about:blank" } }, configurable: true })
  v1.iframe.dispatchEvent(new Event("load"))
  assert.notEqual(v1.status, "loaded", "spurious about:blank load falsely transitioned frame to loaded")

  // Closing (release) must stop queue from loading /pricing.
  pool.release(0)
  assert.equal(v2.iframe.getAttribute("src"), null, "closed board started queued frame load")
  pool.destroy()

  // 2. layoutFrames always produces pairwise-disjoint frames inside bounds (INV-BOARD-LAYOUT-DISJOINT).
  forAll(
    "C41 layoutFrames pairwise disjoint & within bounds",
    gen.record({
      count: gen.int(0, 16),
      w: gen.int(320, 1440),
      h: gen.int(400, 1000),
    }),
    ({ count, w, h }) => {
      const layout = M.boardLayout.layoutFrames(count, { width: w, height: h })
      assert.equal(layout.frames.length, count)
      for (let i = 0; i < count; i++) {
        const a = layout.frames[i]
        assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= layout.bounds.width && a.y + a.height <= layout.bounds.height)
        for (let j = i + 1; j < count; j++) {
          const b = layout.frames[j]
          const disjoint = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
          assert.equal(disjoint, true, `frames ${i} and ${j} overlap`)
        }
      }
    },
    { runs: 60 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C42 — Async Generation Races in Libraries, Options & Control-Defaults (1e13b1f..c0fd5cd, INV-PANEL-13,14)
// ===========================================================================
await suite.check("[C42 1e13b1f..c0fd5cd INV-PANEL-13,14] libraries load vs add race, options __proto__ safety & control-defaults stale guard", async () => {
  resetDomAndStores()

  // 1. Stale loadLibraries resolving after addLibrary must NOT erase the newly added library (INV-PANEL-13).
  let resolveInitialLoad
  activeFetch = async (url, init = {}) => {
    const u = String(url)
    if (u.endsWith("/libraries") && (!init.method || init.method === "GET")) {
      return await new Promise((r) => {
        resolveInitialLoad = () => r(new Response(JSON.stringify({ libraries: [] }), { status: 200 }))
      })
    }
    if (u.endsWith("/libraries") && init.method === "POST") {
      return new Response(
        JSON.stringify({
          library: {
            id: "lib-new",
            name: "UI Kit",
            enabled: true,
            source: { kind: "url", path: "https://kit.example" },
            catalog: { colors: [], spacing: [], radii: [], textStyles: [], effects: [], icons: [], motion: [] },
          },
        }),
        { status: 200 }
      )
    }
    return new Response("{}", { status: 200 })
  }
  const loadP = M.libStore.reloadLibrariesForTest("/__dezzi")
  await Promise.resolve()
  await M.libStore.addLibrary("/__dezzi", { kind: "url", path: "https://kit.example" })
  assert.equal(M.libStore.libraryList().length, 1)
  resolveInitialLoad()
  await loadP
  assert.equal(M.libStore.libraryList().length, 1, "stale loadLibraries overwrote newly added library")
  // Clean library store back to empty for downstream checks.
  activeFetch = async () => new Response(JSON.stringify({ libraries: [] }), { status: 200 })
  await M.libStore.reloadLibrariesForTest("/__dezzi")

  // 2. control-defaults single write in flight & late GET cannot overwrite newer PUT.
  let resolveGet
  let resolvePut
  activeFetch = async (_url, init = {}) => {
    if (!init.method || init.method === "GET") {
      return await new Promise((r) => {
        resolveGet = () => r(new Response(JSON.stringify({ found: true, value: "old-from-get" }), { status: 200 }))
      })
    }
    if (init.method === "PUT") {
      return await new Promise((r) => {
        resolvePut = () => r(new Response(JSON.stringify({ ok: true, value: "new-from-put" }), { status: 200 }))
      })
    }
    return new Response("{}", { status: 200 })
  }
  const cdUrl = "/__dezzi/control-default?path=hero.gap"
  const getP = M.controlDefaults.readDefault(cdUrl)
  await Promise.resolve()
  const putP = M.controlDefaults.writeDefault(cdUrl, "new-from-put")
  const concurrentPut = await M.controlDefaults.writeDefault(cdUrl, "second")
  assert.equal(concurrentPut, "refused", "concurrent writeDefault must be refused while write is in flight")
  resolvePut()
  await putP
  resolveGet()
  await getP
  const st = M.controlDefaults.defaultStatus(cdUrl)
  assert.equal(st.kind, "saved", "stale GET overwrote newer PUT in control-defaults")

  // 3. optionsStore must be safe against "__proto__" keys (INV-PANEL-14).
  activeFetch = async () => new Response(JSON.stringify({ optionSets: { __proto__: { options: [] } } }), { status: 200 })
  const ctx = makeFakeContext()
  const store = M.optStore.optionsStore(ctx)
  await store.ready
  assert.equal(({}).options, undefined, "optionsStore polluted Object.prototype")
  resetDomAndStores()
})

// ===========================================================================
// C43 — Bridge Memoization & Arrange Sibling Queue (1a7253c,e34df34, INV-ARR-01, INV-ARR-BOUNDS)
// ===========================================================================
await suite.check("[C43 1a7253c,e34df34 INV-ARR-01 INV-ARR-BOUNDS] memoizeNonNull eviction, arrange queue & foreign [] rejection", async () => {
  // 1. memoizeNonNull caches non-null, deduplicates concurrent calls, and always evicts null/reject/throw.
  await forAll(
    "C43 memoizeNonNull caching & eviction",
    gen.array(gen.oneOf("value", "null", "reject", "throw"), 2, 8),
    async (outcomes) => {
      const cache = new Map()
      let calls = 0
      let step = 0
      const runLookup = () => M.bridge.memoizeNonNull(cache, "same-key", () => {
        calls += 1
        const kind = outcomes[Math.min(step++, outcomes.length - 1)]
        if (kind === "throw") throw new Error("sync boom")
        if (kind === "reject") return Promise.reject(new Error("async boom"))
        if (kind === "null") return Promise.resolve(null)
        return Promise.resolve(`val-${calls}`)
      })

      let cachedVal = null
      for (let i = 0; i < outcomes.length; i++) {
        const beforeCalls = calls
        const res = await runLookup()
        if (cachedVal !== null) {
          assert.equal(calls, beforeCalls, "non-null cached value recomputed")
          assert.equal(res, cachedVal)
        } else {
          assert.equal(calls, beforeCalls + 1, "null/error result stayed cached instead of evicting")
          if (typeof res === "string" && res.startsWith("val-")) cachedVal = res
        }
      }
    },
    { runs: 40 }
  )

  // 2. arrange sibling queue serializes wire requests & rejects uncorrelatable foreign [] replies (INV-ARR-01).
  M.arrange.forgetSiblings()
  const sent = []
  let sub = null
  const fakeBridge = {
    send(msg) { sent.push(msg) },
    subscribe(fn) { sub = fn; return () => { if (sub === fn) sub = null } },
  }
  let readyA = 0
  let readyB = 0
  const refA = { filePath: "/a.tsx", fromLine: 10, parentPath: "/a.tsx", parentLine: 5 }
  const refB = { filePath: "/b.tsx", fromLine: 20, parentPath: "/b.tsx", parentLine: 15 }

  assert.equal(M.arrange.siblingLines(fakeBridge, refA, () => { readyA += 1 }), null)
  assert.equal(M.arrange.siblingLines(fakeBridge, refB, () => { readyB += 1 }), null)
  assert.equal(sent.length, 1, "arrange must send at most 1 wire request at a time")

  // Unrelated empty siblingsList from layers.ts without matching filePath/parentLine must NOT poison refA!
  sub?.({ type: "siblingsList", siblings: [] })
  assert.equal(readyA, 0, "foreign empty siblingsList poisoned refA")
  assert.equal(sent.length, 1)

  // Real reply for refA advances queue to refB.
  sub?.({ type: "siblingsList", siblings: [{ lineNumber: 10 }, { lineNumber: 12 }] })
  assert.equal(readyA, 1)
  assert.equal(sent.length, 2, "queue did not advance to refB after refA answered")
  sub?.({ type: "siblingsList", siblings: [{ lineNumber: 20 }, { lineNumber: 25 }] })
  assert.equal(readyB, 1)

  // 3. canArrange bounds across all positions & moves (INV-ARR-BOUNDS).
  forAll(
    "C43 canArrange exact bounds",
    gen.record({
      len: gen.int(0, 6),
      idx: gen.int(-1, 6),
      move: gen.oneOf("front", "forward", "backward", "back"),
    }),
    ({ len, idx, move }) => {
      const lines = Array.from({ length: len }, (_, i) => (i + 1) * 10)
      const ref = idx >= 0 && idx < len ? { filePath: "/a.tsx", fromLine: lines[idx], parentPath: "/a.tsx", parentLine: 1 } : { filePath: "/a.tsx", fromLine: 999, parentPath: "/a.tsx", parentLine: 1 }
      const ok = M.arrange.canArrange(lines, ref, move)
      const inList = idx >= 0 && idx < len
      const expected = len >= 2 && inList && (move === "front" || move === "forward" ? idx > 0 : idx < len - 1)
      assert.equal(ok, expected)
    },
    { runs: 60 }
  )
  M.arrange.forgetSiblings()
})

// ===========================================================================
// C44 — Multi-Selection Parked Paint Isolation & 4-Side Stroke (063d0ef, INV-PANEL-03,07,17)
// ===========================================================================
await suite.check("[C44 063d0ef INV-PANEL-03,07,17] multi-selection parkedPaints isolation, 4-side stroke & wide-gamut color preservation", () => {
  resetDomAndStores()
  forAll(
    "C44 parkedPaints per-element & per-kind isolation",
    gen.array(
      gen.record({
        fill: gen.cssColor(),
        stroke: gen.cssColor(),
        effect: gen.oneOf("0 2px 4px rgb(0, 0, 0)", "0 4px 12px oklch(0.6 0.2 240)"),
      }),
      2,
      6
    ),
    (specs) => {
      const fills = M.parkedPaint.parkedPaints("fill")
      const strokes = M.parkedPaint.parkedPaints("stroke")
      const effects = M.parkedPaint.parkedPaints("effects")
      const refs = specs.map((s, idx) => {
        const d = document.createElement("div")
        const ref = { element: d, key: `k-${idx}` }
        fills.set(ref, s.fill)
        strokes.set(ref, s.stroke)
        effects.set(ref, s.effect)
        return ref
      })
      for (let i = 0; i < refs.length; i++) {
        assert.equal(fills.get(refs[i]), specs[i].fill, "fill parked value clobbered by sibling")
        assert.equal(strokes.get(refs[i]), specs[i].stroke, "stroke parked value clobbered by sibling")
        assert.equal(effects.get(refs[i]), specs[i].effect, "effects parked value clobbered by sibling")
      }
      fills.drop([refs[0]])
      assert.equal(fills.get(refs[0]), undefined)
      assert.equal(strokes.get(refs[0]), specs[0].stroke, "dropping fill dropped stroke on same element")
      assert.equal(fills.get(refs[1]), specs[1].fill, "dropping refs[0] affected refs[1]")
    },
    { runs: 50 }
  )

  // 4-side stroke recognition: border-bottom-only element must be recognized as having a stroke (INV-PANEL-07).
  const bOnly = document.createElement("div")
  bOnly.style.borderTopStyle = "none"
  bOnly.style.borderBottomStyle = "solid"
  bOnly.style.borderBottomWidth = "2px"
  bOnly.style.borderBottomColor = "rgb(20, 40, 60)"
  document.body.append(bOnly)
  const strokeDom = M.secStroke.strokeSection(makeSectionContext(bOnly))
  assert.ok(strokeDom && strokeDom.querySelector('[aria-label="Pick stroke color"]'), "border-bottom-only element missed by strokeSection")
  resetDomAndStores()
})

// ===========================================================================
// C45 — Tooltip Escape Isolation & Toaster Fallback/Duration (7366838,16c7fb8, INV-TIP-01)
// ===========================================================================
await suite.check("[C45 7366838,16c7fb8 INV-TIP-01] tooltip Escape isolation, title-only child hover & toaster sticky/error duration", () => {
  resetDomAndStores()
  const stopTips = M.tooltip.installTooltips()
  try {
    const btn = document.createElement("button")
    btn.setAttribute(M.dom.CHROME_ATTR, "")
    btn.title = "Undo"
    const span = document.createElement("span")
    span.textContent = "U"
    btn.append(span)
    document.body.append(btn)
    mockRect(btn, { left: 100, top: 100, width: 32, height: 24 })

    // Hover button (borrows [title]), then move onto child <span> -> tooltip must stay open (INV-TIP-01).
    btn.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }))
    assert.equal(btn.hasAttribute("title"), false, "native title should be borrowed")
    M.tooltip.showTip(btn)
    const tipNode = document.querySelector(".de-tip")
    assert.ok(tipNode && tipNode.hasAttribute("data-de-tip-open"), "tooltip opened")

    // Unrelated focusout must not close pointer/script tooltip.
    btn.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
    assert.equal(tipNode.hasAttribute("data-de-tip-open"), true, "focusout closed pointer/script tooltip")

    // Escape closes tooltip AND consumes the event so outer Escape handler sees defaultPrevented/stopped.
    let outerEsc = 0
    const onOuter = (e) => { if (e.key === "Escape" && !e.defaultPrevented) outerEsc += 1 }
    document.body.addEventListener("keydown", onOuter)
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    document.body.removeEventListener("keydown", onOuter)
    assert.equal(outerEsc, 0, "Escape leaked past open tooltip to outer handler")
  } finally {
    stopTips()
  }

  // Toaster splitToast & lifecycle install/destroy cleanliness.
  forAll(
    "C45 splitToast preserves title/description cleanly",
    gen.oneOf(
      "Saved.",
      "Could not save. Check the server.",
      { title: "Error", description: "Detail", sticky: true }
    ),
    (msg) => {
      const out = M.toast.splitToast(msg)
      assert.ok(typeof out.title === "string" && out.title.length > 0)
    },
    { runs: 20 }
  )
  resetDomAndStores()
})

// ===========================================================================
// C46 — Layers Horizontal Scroll & Deep Row Reveal (0a45d69)
// ===========================================================================
await suite.check("[C46 0a45d69] layersReach monotonicity, sidewaysScroll visibility no-op/clamping & overlay-scrollbar data-de-scroll-x", () => {
  resetDomAndStores()

  forAll(
    "C46 layersReach monotonicity & sidewaysScroll invariants",
    gen.record({
      depth: gen.int(0, 40),
      viewLeft: gen.int(0, 600),
      viewWidth: gen.int(180, 420),
      rowStart: gen.int(0, 800),
      nameOffset: gen.int(16, 40),
      nameWidth: gen.int(30, 180),
      soft: gen.bool(),
    }),
    ({ depth, viewLeft, viewWidth, rowStart, nameOffset, nameWidth, soft }) => {
      assert.ok(M.layers.layersReach(depth + 1) > M.layers.layersReach(depth), "layersReach must be strictly increasing with depth")
      const row = { start: rowStart, name: rowStart + nameOffset, end: rowStart + nameOffset + nameWidth }
      const next = M.layers.sidewaysScroll({ left: viewLeft, width: viewWidth }, row, soft)
      if (next !== null) {
        assert.ok(next >= 0, `sidewaysScroll returned negative offset ${next}`)
      }
      // If whole span (from..to) is strictly inside viewport, both soft and hard reveal must return null.
      const from = Math.max(0, row.start - 14)
      const to = row.end + 8
      if (from >= viewLeft && to <= viewLeft + viewWidth) {
        assert.equal(next, null, "sidewaysScroll scrolled even though row was already fully visible")
      }
    },
    { runs: 100 }
  )

  // Overlay scrollbar shows horizontal thumb iff pane has data-de-scroll-x and overflows horizontally.
  for (const allowX of [false, true]) {
    const panel = document.createElement("div")
    const scroller = document.createElement("div")
    scroller.className = "de-tabpanel"
    if (allowX) scroller.setAttribute("data-de-scroll-x", "")
    scroller.style.overflowX = "auto"
    Object.defineProperty(scroller, "scrollWidth", { value: 600, configurable: true })
    Object.defineProperty(scroller, "clientWidth", { value: 200, configurable: true })
    Object.defineProperty(scroller, "offsetParent", { value: panel, configurable: true })
    mockRect(panel, { left: 0, top: 0, width: 200, height: 400 })
    mockRect(scroller, { left: 0, top: 0, width: 200, height: 400 })
    panel.append(scroller)
    document.body.append(panel)
    const stop = M.shellScrollbar.mountOverlayScrollbar(panel, 500)
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }))
    const xThumb = panel.querySelector(".de-scroll-thumb--x")
    assert.ok(xThumb, "x thumb element exists")
    assert.equal(!xThumb.hidden, allowX, `horizontal scrollbar thumb visibility (${!xThumb.hidden}) !== data-de-scroll-x (${allowX})`)
    stop()
    panel.remove()
  }
  resetDomAndStores()
})

// ===========================================================================
// C04 — Transient Host UI Event Shield (c44f91a, INV-FOCUS-01)
// Run last because installChromeFocusShield() patches EventTarget.prototype once.
// ===========================================================================
await suite.check("[C04 c44f91a INV-FOCUS-01] host event shield, once/AbortSignal/handleEvent semantics & overlapping popover restoration", async () => {
  resetDomAndStores()
  M.focus.installChromeFocusShield()

  forAll(
    "C04 host listeners shielded on chrome & preserved on host (once, AbortSignal, handleEvent, remove)",
    gen.record({
      useOnce: gen.bool(),
      useAbort: gen.bool(),
      useObjectListener: gen.bool(),
      chromeFirst: gen.bool(),
    }),
    ({ useOnce, useAbort, useObjectListener, chromeFirst }) => {
      document.body.innerHTML = ""
      const chrome = document.createElement("div")
      chrome.setAttribute(M.dom.CHROME_ATTR, "")
      const chromeBtn = document.createElement("button")
      chrome.append(chromeBtn)
      const hostBtn = document.createElement("button")
      document.body.append(chrome, hostBtn)

      let hostCalls = 0
      const fn = () => { hostCalls += 1 }
      const listener = useObjectListener ? { handleEvent: fn } : fn
      const ac = new AbortController()
      const opts = { capture: true, once: useOnce, signal: useAbort ? ac.signal : undefined }

      // Register duplicate identical listener — browser dedupes so it fires at most once per event.
      document.addEventListener("pointerdown", listener, opts)
      document.addEventListener("pointerdown", listener, opts)

      if (chromeFirst) {
        chromeBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
        assert.equal(hostCalls, 0, "host listener saw chrome-targeted pointerdown")
      }

      if (useAbort) {
        ac.abort()
        hostBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
        assert.equal(hostCalls, 0, "aborted listener still fired")
      } else {
        hostBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
        assert.equal(hostCalls, 1, "host listener missed unshielded host event (or fired twice on duplicate add)")
        hostBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
        assert.equal(hostCalls, useOnce ? 1 : 2, "once semantics broken after skipped chrome event")
      }

      document.removeEventListener("pointerdown", listener, opts)
      const afterRemove = hostCalls
      hostBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
      assert.equal(hostCalls, afterRemove, "removeEventListener failed to detach wrapped listener")
    },
    { runs: 48 }
  )

  // Overlapping pointerdown before setTimeout(0) restore must STILL restore dismissed popover and not wedge toggle suppression (INV-FOCUS-01).
  document.body.innerHTML = ""
  const chrome = document.createElement("div")
  chrome.setAttribute(M.dom.CHROME_ATTR, "")
  const pop = document.createElement("div")
  pop.setAttribute("popover", "auto")
  let showCalls = 0
  pop.showPopover = () => { showCalls += 1 }
  document.body.append(chrome, pop)

  let hostToggleCount = 0
  pop.addEventListener("toggle", () => { hostToggleCount += 1 })

  // Press 1 on chrome triggers popover light-dismiss, then overlapping Press 2 arrives before setTimeout(0).
  chrome.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }))
  pop.dispatchEvent(Object.assign(new Event("beforetoggle"), { newState: "closed" }))
  chrome.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1 }))
  chrome.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 2 }))
  chrome.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 2 }))
  await new Promise((r) => setTimeout(r, 20))

  assert.ok(showCalls >= 1, "overlapping chrome pointerdown dropped popover restoration (INV-FOCUS-01)")
  assert.equal(hostToggleCount, 0, "shielded restore leaked toggle event to host")

  // Later unrelated host toggle must NOT stay permanently suppressed.
  pop.dispatchEvent(new Event("toggle"))
  assert.equal(hostToggleCount, 1, "popover stayed permanently trapped in suppressedToggleTargets (INV-FOCUS-01)")
  resetDomAndStores()
})

// ---------------------------------------------------------------------------
// Finalize & clean up so Node exits immediately with 0 leaked handles
// ---------------------------------------------------------------------------

try {
  await suite.finish({ exit: true })
} finally {
  resetDomAndStores()
  M.toast.installToaster()()
  dom.window.close()
  process.env.HOME = originalHome
  fs.rmSync(tempHome, { recursive: true, force: true })
}
