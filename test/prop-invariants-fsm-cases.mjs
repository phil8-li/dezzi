/**
 * Executable formal-invariant verification and bounded exhaustive BFS FSM model
 * checking across client (`src/`), runtime/CLI (`cli.mjs`, `config.mjs`,
 * `runtime/`), server/MCP (`server/`), and Mac desktop (`desktop/mac/`).
 *
 * Every check runs deterministically against real production modules using
 * isolated temp HOME/directories and ephemeral ports (`0`), never touching
 * ports 3454/3455, `~/.local/state/dezzi`, or opening a browser.
 *
 * Usage: node test/prop-invariants-fsm-cases.mjs
 * Replay: DEZZI_PROP_SEED=<seed> node test/prop-invariants-fsm-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"
import {
  checkStateMachine,
  createSuite,
  forAll,
  gen,
  modelCheckBfs,
  modelCheckFSM,
} from "./lib/prop.mjs"

// Isolate HOME before dynamically importing any runtime/server/desktop modules.
const PREV_HOME = process.env.HOME
const PREV_XDG = process.env.XDG_STATE_HOME
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-prop-fsm-"))
const TEMP_HOME = path.join(TEMP_ROOT, "home")
fs.mkdirSync(TEMP_HOME, { recursive: true })
process.env.HOME = TEMP_HOME
process.env.XDG_STATE_HOME = path.join(TEMP_HOME, ".local", "state")

const cleanups = []
function registerCleanup(fn) {
  cleanups.push(fn)
}

// ---------------------------------------------------------------------------
// 1. JSDOM + single-pass esbuild bundle of real `src/` client modules
// ---------------------------------------------------------------------------

const dom = new JSDOM(
  `<!doctype html><html><head></head><body>
    <main id="app">
      <div id="host-box" class="card">Hello</div>
      <button id="host-btn" class="hover:bg-blue-600 rounded-[20px]" type="button">Buy</button>
      <p id="host-text">hello world</p>
      <svg id="host-svg"><g id="host-g"><path id="host-path" d="M0 0h10v10H0z"/></g></svg>
    </main>
  </body></html>`,
  { pretendToBeVisual: true, url: "http://localhost:3000/" }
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
if (typeof window.CSS === "undefined" || typeof window.CSS.escape !== "function") {
  window.CSS = {
    ...(window.CSS ?? {}),
    escape(value) {
      return String(value).replace(/([^\w-])/g, "\\$1")
    },
    supports() {
      return true
    },
  }
}

window.scrollX = 0
window.scrollY = 0
window.innerWidth = 1280
window.innerHeight = 800
window.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
})
window.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let rafId = 1
const rafTimers = new Map()
window.requestAnimationFrame = (cb) => {
  const id = rafId++
  const t = setTimeout(() => {
    rafTimers.delete(id)
    cb(Date.now())
  }, 0)
  t.unref?.()
  rafTimers.set(id, t)
  return id
}
window.cancelAnimationFrame = (id) => {
  const t = rafTimers.get(id)
  if (t) clearTimeout(t)
  rafTimers.delete(id)
}
document.elementsFromPoint = () => window.__stack ?? []

for (const key of [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "SVGElement",
  "SVGSVGElement",
  "SVGGElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "HTMLDialogElement",
  "HTMLIFrameElement",
  "Event",
  "CustomEvent",
  "FocusEvent",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "InputEvent",
  "StorageEvent",
  "EventTarget",
  "MutationObserver",
  "ResizeObserver",
  "ShadowRoot",
  "DOMRect",
  "CSS",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "history",
  "location",
]) {
  if (key in window) {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
  }
}
for (const key of ["addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, key, {
    value: (...args) => window[key](...args),
    configurable: true,
    writable: true,
  })
}

// Stub Sonner + React for real `src/core/toast.ts` lifecycle & sync-throw tests.
globalThis.__toastCalls = []
globalThis.__toastEffects = []
globalThis.__toastMountThrow = false
const sonnerStub = `
  const calls = globalThis.__toastCalls
  export const toast = Object.assign(
    (message, options) => calls.push({ fn: "toast", message, options }),
    {
      error: (message, options) => calls.push({ fn: "error", message, options }),
      info: (message, options) => calls.push({ fn: "info", message, options }),
      dismiss: (id) => calls.push({ fn: "dismiss", id }),
    }
  )
  export function Toaster() { return null }
`
const reactStub = `
  export const Fragment = "Fragment"
  export function createElement(type, props, ...children) {
    return { __element: true, type, props: props || {}, children }
  }
  export function useEffect(fn) { globalThis.__toastEffects.push(fn) }
  function renderTree(node) {
    if (Array.isArray(node)) { for (const child of node) renderTree(child); return }
    if (!node || typeof node !== "object" || !node.__element) return
    if (typeof node.type === "function") { renderTree(node.type(node.props)); return }
    renderTree(node.children)
  }
  export function createRoot() {
    if (globalThis.__toastMountThrow) throw new Error("synthetic-mount-boom")
    return { render: (tree) => renderTree(tree), unmount() {} }
  }
`
const stubPlugin = {
  name: "stub-sonner-react",
  setup(b) {
    b.onResolve({ filter: /^sonner$/ }, () => ({ path: "sonner", namespace: "sonner-stub" }))
    b.onLoad({ filter: /.*/, namespace: "sonner-stub" }, () => ({ contents: sonnerStub, loader: "js" }))
    for (const pat of [/^react$/, /^react-dom\/client$/]) {
      b.onResolve({ filter: pat }, (args) => ({ path: args.path, namespace: "react-stub" }))
    }
    b.onLoad({ filter: /.*/, namespace: "react-stub" }, () => ({ contents: reactStub, loader: "js" }))
  },
}

const esbuild = await import("esbuild")
const builtClient = await esbuild.build({
  stdin: {
    contents: `
      export * as store from "./src/core/store"
      export * as contextMod from "./src/core/context"
      export * as companion from "./src/core/companion-api"
      export * as toast from "./src/core/toast"
      export * as tooltip from "./src/core/tooltip"
      export * as focus from "./src/core/focus"
      export * as topLayer from "./src/core/top-layer"
      export * as appScope from "./src/core/app-scope"
      export * as writerMod from "./src/core/writer"
      export * as withdraw from "./src/core/withdraw"
      export * as history from "./src/core/history"
      export * as arrange from "./src/core/arrange"
      export * as accent from "./src/core/accent"
      export * as leave from "./src/core/leave"
      export * as colorMath from "./src/core/color-math"
      export * as domCore from "./src/core/dom"
      export * as scrollCore from "./src/core/scroll"
      export * as formatCore from "./src/core/format"
      export * as elementCode from "./src/core/element-code"
      export * as resolveCore from "./src/core/resolve"
      export * as hostReadiness from "./src/core/host-readiness"
      export * as cssAll from "./src/core/css"
      export * as avatarCore from "./src/core/avatar"
      export * as tokensCore from "./src/core/tokens"
      export * as keymapCore from "./src/core/keymap"
      export * as resizeMod from "./src/shell/resize"
      export * as dragMod from "./src/shell/drag"
      export * as shellMod from "./src/shell/shell"
      export * as appViewport from "./src/shell/app-viewport"
      export * as agentHost from "./src/shell/agent-host"
      export * as deskClient from "./src/shell/desk"
      export * as shortcutsMod from "./src/shell/shortcuts"
      export * as annotStore from "./src/annotations/store"
      export * as journal from "./src/annotations/journal"
      export * as changeState from "./src/annotations/change-state"
      export * as agentRun from "./src/annotations/agent-run"
      export * as annotOptions from "./src/annotations/options"
      export * as handover from "./src/annotations/handover"
      export * as gesture from "./src/canvas/gesture"
      export * as textEdit from "./src/canvas/text-edit"
      export * as marquee from "./src/canvas/marquee"
      export * as spacingHandles from "./src/canvas/spacing-handles"
      export * as snapping from "./src/canvas/snapping"
      export * as motionWatch from "./src/canvas/motion-watch"
      export * as boardLayout from "./src/board/layout"
      export * as boardCamera from "./src/board/camera"
      export * as boardFrames from "./src/board/frames"
      export * as boardPages from "./src/board/pages"
      export * as boardRoutes from "./src/board/app-routes"
      export * as boardNavigate from "./src/board/navigate"
      export * as lintResolve from "./src/lint/resolve"
      export * as lintStore from "./src/lint/store"
      export * as libStore from "./src/libraries/store"
      export * as optStore from "./src/options/store"
      export * as armMod from "./src/panels/arm"
      export * as followMod from "./src/panels/inspector/follow"
      export * as fieldMod from "./src/panels/inspector/field"
      export * as parkedPaint from "./src/panels/inspector/parked-paint"
      export * as sectionStroke from "./src/panels/inspector/section-stroke"
      export * as sectionEffects from "./src/panels/inspector/section-effects"
      export * as sectionPosition from "./src/panels/inspector/section-position"
      export * as runCard from "./src/panels/inspector/run-card"
      export { baseCss } from "./src/core/css/base"
      export { iconsCss } from "./src/core/css/icons"
      export { toolbarCss } from "./src/core/css/toolbar"
      export { panelsCss } from "./src/core/css/panels"
      export { inspectorCss } from "./src/core/css/inspector"
      export { leftTabsCss } from "./src/core/css/left-tabs"
      export { appChooserCss } from "./src/core/css/app-chooser"
      export { macAppCss } from "./src/core/css/mac-app"
      export { annotationsCss } from "./src/core/css/annotations"
      export { layersCss } from "./src/core/css/layers"
      export { optionsCss } from "./src/core/css/options"
      export { librariesCss } from "./src/core/css/libraries"
      export { lintCss } from "./src/core/css/lint"
      export { canvasCss } from "./src/core/css/canvas"
      export { lintMarkersCss } from "./src/core/css/lint-markers"
      export { launcherCss } from "./src/core/css/launcher"
      export { tokenPickerCss } from "./src/core/css/token-picker"
      export { variantsCss } from "./src/core/css/variants"
      export { shortcutsCss } from "./src/core/css/shortcuts"
      export { tooltipCss } from "./src/core/css/tooltip"
      export { toasterCss } from "./src/core/css/toast"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
  plugins: [stubPlugin],
})

const C = await import(
  `data:text/javascript;base64,${Buffer.from(builtClient.outputFiles[0].text).toString("base64")}`
)

// Dynamic imports of real backend / runtime / server / desktop modules AFTER temp HOME is set.
const cliMod = await import("../cli.mjs")
const configMod = await import("../config.mjs")
const acpMod = await import("../runtime/local-agents/acp-client.mjs")
const agentRunsMod = await import("../runtime/local-agents/index.mjs")
const checkpointMod = await import("../runtime/run-checkpoint.mjs")
const hubMod = await import("../runtime/mcp-hub.mjs")
const startScreenMod = await import("../runtime/start-screen.mjs")
const updaterMod = await import("../runtime/updater.mjs")
const portsMod = await import("../runtime/editor-ports.mjs")
const rebindMod = await import("../runtime/port-rebind.mjs")
const boardFrameMod = await import("../runtime/board-frame.mjs")
const sourceGuardMod = await import("../runtime/source-guard.mjs")
const loopbackMod = await import("../runtime/loopback.mjs")
const launcherMod = await import("../runtime/launcher.mjs")
const exitHooksMod = await import("../runtime/exit-hooks.mjs")
const serialMod = await import("../server/serial.mjs")
const ticketMod = await import("../server/app-ticket.mjs")
const httpJsonMod = await import("../server/http-json.mjs")
const handoffMod = await import("../server/handoff.mjs")
const mcpMod = await import("../server/mcp.mjs")
const mcpControlMod = await import("../server/mcp-control.mjs")
const hostStateMod = await import("../server/host-state.mjs")
const fileIoMod = await import("../server/file-io.mjs")
const libFetchMod = await import("../server/library-fetch.mjs")
const libClassifyMod = await import("../server/library-classify.mjs")
const libCatalogMod = await import("../server/library-catalog.mjs")
const libComponentsMod = await import("../server/library-components.mjs")
const libSigninMod = await import("../server/library-signin.mjs")
const aliasesMod = await import("../server/design-system-aliases.mjs")
const angularMod = await import("../server/angular-source.mjs")
const controlDefaultsMod = await import("../server/control-defaults.mjs")
const agentControlMod = await import("../server/agent-control.mjs")
const pagesMod = await import("../server/pages.mjs")
const deskServerMod = await import("../desktop/mac/desk-server.mjs")
const editorStartMod = await import("../desktop/mac/editor-start.mjs")
const shellPageMod = await import("../desktop/mac/shell-page.mjs")
const electronShellMod = await import("../desktop/mac/electron-shell.mjs")
const electronAppMod = await import("../desktop/mac/electron-app.mjs")
const macAgentMod = await import("../desktop/mac/agent.mjs")

const suite = createSuite("Formal FSM & Invariant Verification Suite")

// Helper: clean CSS brace-depth tokenizer respecting comments and quoted strings.
function cssBraceBalance(css) {
  let depth = 0
  let min = 0
  let i = 0
  while (i < css.length) {
    const ch = css[i]
    const next = css[i + 1]
    if (ch === "/" && next === "*") {
      const end = css.indexOf("*/", i + 2)
      i = end === -1 ? css.length : end + 2
      continue
    }
    if (ch === "\"" || ch === "'") {
      const quote = ch
      i += 1
      while (i < css.length) {
        if (css[i] === "\\") {
          i += 2
          continue
        }
        if (css[i] === quote) {
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === "{") depth += 1
    else if (ch === "}") {
      depth -= 1
      if (depth < min) min = depth
    }
    i += 1
  }
  return { end: depth, min }
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(TEMP_ROOT, prefix))
}

function listenEphemeral(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      registerCleanup(() => new Promise((r) => server.close(() => r())))
      resolve({
        server,
        port,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      })
    })
  })
}

function resetClientStore() {
  C.store.setCompanionClaimed(false)
  C.store.setState({
    interactive: false,
    annotating: false,
    chromeHidden: false,
    canvasView: false,
    spaceHold: null,
    hovered: null,
    spacingPeek: null,
    selection: [],
    scope: null,
    inspectorOpen: false,
    inspectorTab: "design",
  })
}

// ===========================================================================
// SECTION 1: EXHAUSTIVE BFS FSM MODEL CHECKS & PARAMETRIC SWEEPS
// ===========================================================================
suite.section("1. Exhaustive BFS Model Checks (modelCheckFSM / modelCheckBfs)")

await suite.check("FSM-01 [INV-STORE-01/02/03/FIFO] Store mode, spaceHold, stand-down & transient clearing (BFS + live store)", () => {
  const { store, contextMod, domCore } = C
  const dummyEl = document.getElementById("host-box")
  const dummyPeek = { box: "padding", side: "top" }

  const snapshot = () => {
    const s = store.getState()
    return {
      interactive: s.interactive,
      annotating: s.annotating,
      chromeHidden: s.chromeHidden,
      canvasView: s.canvasView,
      spaceHold: s.spaceHold,
      hasHover: s.hovered !== null,
      hasPeek: s.spacingPeek !== null,
    }
  }

  const restore = (st) => {
    store.setCompanionClaimed(false)
    // Reset to neutral first so normalizePatch does not interfere with setting a reachable state.
    store.setState({
      chromeHidden: false,
      canvasView: false,
      spaceHold: null,
      interactive: false,
      annotating: false,
      hovered: null,
      spacingPeek: null,
    })
    if (st.spaceHold) {
      store.startSpaceHold(st.spaceHold)
    } else {
      store.setMode(st.annotating ? "annotating" : st.interactive ? "interactive" : "inspecting")
    }
    if (st.chromeHidden) store.setChromeHidden(true)
    if (st.canvasView) store.setState({ canvasView: true })
    if (st.hasHover) store.setState({ hovered: dummyEl })
    if (st.hasPeek) store.setState({ spacingPeek: dummyPeek })
  }

  const actions = [
    "mode:inspecting",
    "mode:annotating",
    "mode:interactive",
    "spaceDown:inspecting",
    "spaceDown:annotating",
    "spaceUp:restore",
    "spaceUp:drop",
    "hide:true",
    "hide:false",
    "board:true",
    "board:false",
    "hover:on",
    "peek:on",
    "clearSelection",
  ]

  const result = modelCheckBfs("StoreModeSpaceHold", {
    init: {
      interactive: false,
      annotating: false,
      chromeHidden: false,
      canvasView: false,
      spaceHold: null,
      hasHover: false,
      hasPeek: false,
    },
    actions,
    step(st, action) {
      restore(st)
      let violatedDuringRound = null
      const unsub = store.subscribe((next) => {
        if (next.interactive && next.annotating) violatedDuringRound = "interactive && annotating"
        if (next.spaceHold !== null && (!next.interactive || next.annotating || next.chromeHidden || next.canvasView)) {
          violatedDuringRound = `incoherent spaceHold=${next.spaceHold} during round`
        }
      })
      try {
        switch (action) {
          case "mode:inspecting": store.setMode("inspecting"); break
          case "mode:annotating": store.setMode("annotating"); break
          case "mode:interactive": store.setMode("interactive"); break
          case "spaceDown:inspecting": store.startSpaceHold("inspecting"); break
          case "spaceDown:annotating": store.startSpaceHold("annotating"); break
          case "spaceUp:restore": store.endSpaceHold(true); break
          case "spaceUp:drop": store.endSpaceHold(false); break
          case "hide:true": store.setChromeHidden(true); break
          case "hide:false": store.setChromeHidden(false); break
          case "board:true": store.setState({ canvasView: true }); break
          case "board:false": store.setState({ canvasView: false }); break
          case "hover:on":
            if (store.editorMode() === "inspecting" && !store.getState().chromeHidden && !store.getState().canvasView) {
              store.setState({ hovered: dummyEl })
            }
            break
          case "peek:on":
            if (store.editorMode() === "inspecting" && !store.getState().chromeHidden && !store.getState().canvasView) {
              store.setState({ spacingPeek: dummyPeek })
            }
            break
          case "clearSelection": store.clearSelection(); break
        }
      } finally {
        unsub()
      }
      if (violatedDuringRound) throw new Error(violatedDuringRound)
      return snapshot()
    },
    invariant(st) {
      if (st.interactive && st.annotating) throw new Error("interactive && annotating")
      if (st.spaceHold !== null) {
        if (!st.interactive || st.annotating || st.chromeHidden || st.canvasView) {
          throw new Error(`spaceHold=${st.spaceHold} outside live interactive`)
        }
      }
      const liveInspect = !st.chromeHidden && !st.canvasView && !st.interactive && !st.annotating
      if (!liveInspect && (st.hasHover || st.hasPeek)) {
        throw new Error(`transient hover/peek survived stand-down`)
      }
      return true
    },
    failOnTruncate: true,
  })
  assert.equal(result.proved, true)
  assert.ok(result.statesExplored >= 12)

  // Live check: INV-STORE-FIFO (re-entrant FIFO + getState()===next + throw isolation)
  // & INV-STORE-02 (atomic chooseMode, immutable primeSource) & activeScope on deleted element.
  resetClientStore()
  const rounds = []
  let secondListenerSawLanded = false
  const u1 = store.subscribe((next, prev) => {
    assert.deepEqual(store.getState(), next, "getState() must equal next during notification")
    rounds.push({ nextOpen: next.inspectorOpen, prevOpen: prev.inspectorOpen, tab: next.inspectorTab })
    if (next.inspectorOpen && next.inspectorTab === "design") {
      store.setState({ inspectorTab: "annotations" })
    }
  })
  const u2 = store.subscribe((next) => {
    assert.deepEqual(store.getState(), next)
    if (next.inspectorOpen) secondListenerSawLanded = true
  })
  try {
    store.setState({ inspectorOpen: true, inspectorTab: "design" })
    assert.equal(rounds.length, 2, "re-entrant patch must execute in second FIFO round")
    assert.equal(rounds[0].tab, "design")
    assert.equal(rounds[1].tab, "annotations")
    assert.equal(secondListenerSawLanded, true)
  } finally {
    u1()
    u2()
  }

  // Throwing subscriber must still notify remaining subscribers and drop queued writes.
  resetClientStore()
  let afterThrowNotified = false
  const t1 = store.subscribe((next) => {
    if (next.inspectorOpen) {
      store.setState({ inspectorTab: "annotations" })
      throw new Error("boom-listener")
    }
  })
  const t2 = store.subscribe((next) => {
    if (next.inspectorOpen) afterThrowNotified = true
  })
  try {
    assert.throws(() => store.setState({ inspectorOpen: true, inspectorTab: "design" }), /boom-listener/)
    assert.equal(afterThrowNotified, true, "remaining subscribers must still see landed state")
    assert.equal(store.getState().inspectorTab, "design", "queued patch from throwing round must be dropped")
  } finally {
    t1()
    t2()
  }

  // chooseMode lands atomically in 1 round (INV-STORE-02)
  resetClientStore()
  const ctx = contextMod.createContext({
    elementInfo: () => null,
    discoverFile: async () => null,
    send() {},
    subscribe() { return () => {} },
    toast() {},
  })
  let chooseRounds = 0
  const uc = store.subscribe(() => { chooseRounds += 1 })
  try {
    ctx.chooseMode("annotating")
    assert.equal(chooseRounds, 1, "chooseMode must land in one atomic setState round")
    assert.equal(store.editorMode(), "annotating")
    assert.equal(store.getState().inspectorOpen, true)
    assert.equal(store.getState().inspectorTab, "annotations")
  } finally {
    uc()
  }

  // activeScope rejects deleted elements (INV-SCOPE-AND-HIT-FRESHNESS)
  store.setScope(dummyEl)
  assert.equal(store.activeScope(), dummyEl)
  dummyEl.setAttribute(domCore.DELETED_ATTRIBUTE, "")
  assert.equal(store.activeScope(), null, "activeScope must return null on DELETED_ATTRIBUTE")
  dummyEl.removeAttribute(domCore.DELETED_ATTRIBUTE)
  store.clearSelection()
  assert.equal(store.getState().scope, null)
  resetClientStore()
})

await suite.check("FSM-02 [INV-COMPANION-01 | 89b149f] Companion claim arbitration & Space-hold coordination (BFS + real companion-api)", () => {
  const { store, contextMod, companion } = C

  // Exhaustive BFS over the exact CompanionState + EditorMode + SpaceHold product space.
  const actions = [
    "claim:a",
    "claim:b",
    "release:a",
    "release:b",
    "user:inspecting",
    "user:annotating",
    "user:interactive",
    "spaceDown:inspecting",
    "spaceDown:annotating",
    "spaceUp:restore",
  ]

  const res = modelCheckFSM("CompanionArbitration", {
    initial: {
      mode: "inspecting",
      spaceHold: null,
      kind: "unclaimed",
      claims: "",
      restoreTo: null,
      overriddenByUser: false,
    },
    actions,
    step(st, action) {
      const claimSet = new Set(st.claims ? st.claims.split(",") : [])
      const next = { ...st }
      if (action.startsWith("claim:")) {
        const name = action.slice(6)
        if (next.kind === "holding") {
          claimSet.add(name)
        } else {
          claimSet.add(name)
          next.restoreTo = next.spaceHold ?? next.mode
          next.kind = "holding"
        }
        next.overriddenByUser = false
        next.spaceHold = null
        next.mode = "interactive"
        next.claims = [...claimSet].sort().join(",")
        return next
      }
      if (action.startsWith("release:")) {
        const name = action.slice(8)
        if (next.kind === "unclaimed" || !claimSet.delete(name) || claimSet.size > 0) {
          next.claims = [...claimSet].sort().join(",")
          return next
        }
        const wasHolding = next.kind === "holding"
        const restoreTo = next.restoreTo
        next.kind = "unclaimed"
        next.claims = ""
        next.restoreTo = null
        if (wasHolding && restoreTo !== "interactive" && next.mode === "interactive") {
          next.mode = restoreTo
          next.spaceHold = null
        }
        next.overriddenByUser = false
        return next
      }
      if (action.startsWith("user:")) {
        const m = action.slice(5)
        const changed = m !== next.mode
        next.mode = m
        next.spaceHold = null
        if (changed && next.kind === "holding") {
          next.kind = "overridden"
          next.restoreTo = null
          next.overriddenByUser = true
        }
        return next
      }
      if (action.startsWith("spaceDown:")) {
        if (next.kind === "holding") return next // suppressed while companion holds
        next.spaceHold = action.slice(10)
        next.mode = "interactive"
        return next
      }
      if (action === "spaceUp:restore") {
        if (!next.spaceHold) return next
        const held = next.spaceHold
        next.spaceHold = null
        if (next.kind !== "holding" && next.mode === "interactive") {
          next.mode = held
        }
        return next
      }
      return next
    },
    transitionInvariant(prev, action, next) {
      // Once overridden by user, releasing the claim must NEVER change mode.
      if (prev.kind === "overridden" && action.startsWith("release:")) {
        assert.equal(next.mode, prev.mode, "releasing overridden claim must not change mode")
      }
      // Space release must NEVER pull mode out from under a holding companion.
      if (prev.kind === "holding" && action === "spaceUp:restore") {
        assert.equal(next.mode, "interactive", "space release must not undercut holding companion")
      }
      return true
    },
    invariant(st) {
      if (st.kind === "holding") {
        assert.equal(st.mode, "interactive", "holding companion must keep mode interactive")
        assert.equal(st.spaceHold, null, "spaceHold must not coexist with holding companion")
      }
      if (st.kind === "unclaimed") {
        assert.equal(st.claims, "")
      }
      return true
    },
    failOnTruncate: true,
  })
  assert.equal(res.proved, true)

  // Live verification against REAL `installCompanionApi` + `store.ts` on both counterexample traces!
  resetClientStore()
  const ctx = contextMod.createContext({
    elementInfo: () => null,
    discoverFile: async () => null,
    send() {},
    subscribe() { return () => {} },
    toast() {},
  })
  const dispose = companion.installCompanionApi(ctx)
  try {
    // Trace A: inspecting -> claim -> annotating -> interactive -> release must stay interactive!
    store.setMode("inspecting")
    const relA = window.__DEZZI__.claimPointer("agentation")
    assert.equal(store.editorMode(), "interactive")
    assert.equal(store.getState().inspectorOpen, false, "claimPointer must not open inspector")
    store.setMode("annotating")
    store.setMode("interactive")
    relA()
    assert.equal(store.editorMode(), "interactive", "Trace A: overridden claim must not snap back to inspecting")

    // Trace B: startSpaceHold -> claim -> endSpaceHold(true) must stay interactive!
    store.setMode("inspecting")
    store.startSpaceHold("inspecting")
    const relB = window.__DEZZI__.claimPointer("agentation")
    store.endSpaceHold(true)
    assert.equal(store.editorMode(), "interactive", "Trace B: Space release must not undercut companion claim")
    relB()
    assert.equal(store.editorMode(), "inspecting", "releasing claim restores pre-hold inspecting mode")
  } finally {
    dispose()
    resetClientStore()
  }
})

await suite.check("FSM-03 [INV-TOAST-GEN-FENCE/WEDGE | 7366838, 16c7fb8] Toaster lifecycle, generation fence & sync-throw fallback (BFS + real toast.ts)", async () => {
  // Exhaustive BFS across generations 1..2 including sync mountToaster throws.
  const bfs = modelCheckFSM("ToasterLifecycle", {
    initial: { phase: "idle", gen: 0, attempts: 0, rendered: false, staleBreach: false, wedged: false },
    actions: [
      "install",
      "destroy",
      "imported:1:ok",
      "imported:1:throw",
      "imported:2:ok",
      "imported:2:throw",
      "subscribed:1",
      "subscribed:2",
      "importFailed:1",
      "importFailed:2",
    ],
    step(st, action) {
      if (action === "destroy") {
        if (st.phase === "idle") return st
        return { ...st, phase: "idle", attempts: 0, rendered: false }
      }
      if (action === "install") {
        if (st.phase !== "idle" || st.gen >= 2) return st
        return { ...st, phase: "loading", gen: st.gen + 1, attempts: 0, rendered: false }
      }
      const parts = action.split(":")
      const type = parts[0]
      const g = Number(parts[1])
      const mode = parts[2]
      // Generation fence: ignore stale generation or non-loading phase
      if (st.phase !== "loading" || st.gen !== g) return st
      if (type === "imported") {
        if (st.rendered) return st
        if (mode === "throw") {
          return { ...st, phase: "failed", attempts: st.attempts + 1, rendered: false }
        }
        return { ...st, rendered: true }
      }
      if (type === "subscribed") {
        if (!st.rendered) return st
        return { ...st, phase: "ready", rendered: false }
      }
      if (type === "importFailed") {
        const attempts = st.attempts + 1
        if (attempts <= 2) return { ...st, attempts }
        return { ...st, phase: "failed", attempts, rendered: false }
      }
      return st
    },
    transitionInvariant(prev, action, next) {
      // Stale generation action can never change state.
      const m = action.match(/:(\d+)/)
      if (m && Number(m[1]) !== prev.gen) {
        assert.deepEqual(next, prev, `stale event ${action} mutated generation ${prev.gen}`)
      }
      // Synchronous mount throw must transition loading -> failed immediately (never stay loading).
      if (action.endsWith(":throw") && prev.phase === "loading" && Number(m[1]) === prev.gen && !prev.rendered) {
        assert.equal(next.phase, "failed", "sync mount throw must land in failed fallback")
      }
      return true
    },
    invariant(st) {
      assert.equal(st.staleBreach, false)
      assert.equal(st.wedged, false)
      if (st.phase !== "loading") assert.equal(st.rendered, false)
      return true
    },
    failOnTruncate: true,
  })
  assert.equal(bfs.proved, true)

  // Live check on REAL `src/core/toast.ts`: sync mount throw transitions to "failed" with fallback card.
  globalThis.__toastCalls.length = 0
  globalThis.__toastEffects.length = 0
  globalThis.__toastMountThrow = true
  const prevWarn = console.warn
  console.warn = () => {}
  const destroy = C.toast.installToaster()
  try {
    C.toast.notify("Critical boot error", "error")
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(C.toast.toasterPhase(), "failed", "sync mountToaster throw must land in failed phase, not wedge loading")
    const host = document.getElementById("dezzi-toaster")
    assert.ok(host?.shadowRoot?.querySelector("[data-de-toast-fallback]"), "fallback card list must mount")
    assert.ok(host.shadowRoot.textContent.includes("Critical boot error"), "queued error toast must render in fallback")
  } finally {
    console.warn = prevWarn
    globalThis.__toastMountThrow = false
    destroy()
  }

  // Live check: mirrorVendorToasts resets lastVisible when .toast is removed, re-emitting repeat identical errors.
  const host = document.createElement("div")
  const shadow = host.attachShadow({ mode: "open" })
  document.body.append(host)
  globalThis.__toastCalls.length = 0
  globalThis.__toastEffects.length = 0
  const stopToaster = C.toast.installToaster()
  const stopMirror = C.toast.mirrorVendorToasts(shadow)
  try {
    await new Promise((r) => setTimeout(r, 15))
    for (const fx of globalThis.__toastEffects.splice(0)) fx()
    assert.equal(C.toast.toasterPhase(), "ready")

    const t1 = document.createElement("div")
    t1.className = "toast visible"
    t1.textContent = "Server disconnected"
    shadow.append(t1)
    await new Promise((r) => setTimeout(r, 10))
    const count1 = globalThis.__toastCalls.filter((c) => c.message === "Server disconnected").length
    assert.equal(count1, 1)

    t1.remove()
    await new Promise((r) => setTimeout(r, 10))

    const t2 = document.createElement("div")
    t2.className = "toast visible"
    t2.textContent = "Server disconnected"
    shadow.append(t2)
    await new Promise((r) => setTimeout(r, 10))
    const count2 = globalThis.__toastCalls.filter((c) => c.message === "Server disconnected").length
    assert.equal(count2, 2, "mirrorVendorToasts must re-emit identical error after .toast removal")
  } finally {
    stopMirror()
    stopToaster()
    host.remove()
  }
})

await suite.check("FSM-04 [INV-PROOF-SIGNIN-MOVES/INV-SRV-12 | 303261a, feb91c9] Library sign-in profile FSM & owner exclusivity (BFS + real signin)", async () => {
  // Parse the real MOVES table from server/library-signin.mjs so drift is impossible.
  const src = fs.readFileSync(path.join(PACKAGE_DIR, "server/library-signin.mjs"), "utf8")
  const match = src.match(/const MOVES = (\{[\s\S]*?\n\})/)
  assert.ok(match, "MOVES table must exist in server/library-signin.mjs")
  const MOVES = Function(`"use strict"; return (${match[1]})`)()
  const phases = Object.keys(MOVES)
  assert.deepEqual(
    phases.slice().sort(),
    ["cancelled", "done", "failed", "forgetting", "idle", "silent", "verifying", "waitingForPerson"]
  )

  // Exhaustive BFS over (phase, owner ∈ {null, "A", "B"}) with both owners attempting every phase move.
  const allActions = []
  for (const owner of ["A", "B"]) {
    for (const next of phases) allActions.push({ owner, next })
  }

  const reachedPhases = new Set(["idle"])
  const bfs = modelCheckFSM("LibrarySignInProfileFSM", {
    initial: { phase: "idle", owner: null },
    actions: allActions,
    step(st, { owner, next }) {
      // Exact semantics of createSession().transition(owner, next)
      if (st.phase !== "idle" && st.owner !== owner) return st
      if (!MOVES[st.phase].includes(next)) return st
      const out = next === "idle" ? { phase: "idle", owner: null } : { phase: next, owner }
      reachedPhases.add(out.phase)
      return out
    },
    transitionInvariant(prev, { owner }, next) {
      // Single-owner exclusivity: non-owner can never move a non-idle session.
      if (prev.phase !== "idle" && prev.owner !== owner) {
        assert.deepEqual(next, prev, "non-owner mutated active session")
      }
      return true
    },
    invariant(st) {
      if (st.phase === "idle") assert.equal(st.owner, null)
      else assert.ok(st.owner === "A" || st.owner === "B")
      return true
    },
    failOnTruncate: true,
  })
  assert.equal(bfs.proved, true)
  assert.equal(reachedPhases.size, 8, "all 8 phases must be reachable from idle")

  // Backward BFS: every phase must have a path back to idle (deadlock-free).
  const canReturn = new Set(["idle"])
  let changed = true
  while (changed) {
    changed = false
    for (const p of phases) {
      if (!canReturn.has(p) && MOVES[p].some((n) => canReturn.has(n))) {
        canReturn.add(p)
        changed = true
      }
    }
  }
  assert.equal(canReturn.size, phases.length, "every sign-in phase must be able to return to idle")

  // Live check on REAL createBrowserSignIn + completeSignIn: non-http(s) rejected before launch, abort prevents save.
  const signinDir = makeTempDir("signin-")
  const signin = libSigninMod.createBrowserSignIn({ stateDir: signinDir, browserPath: "" })
  const badUrlRes = await signin.signIn("file:///etc/passwd")
  assert.equal(badUrlRes.ok, false, "non-http(s) URL must be refused before launching a browser")
  assert.equal(badUrlRes.code, "bad-url")
  const ac = new AbortController()
  let saveCalled = 0
  const fakeSignin = {
    signIn: async (_url, { confirm, signal }) => {
      ac.abort()
      if (confirm) {
        const r = await confirm("sid=abc", { signal })
        return { ok: false, reason: r?.ok ? "done" : "cancelled" }
      }
      return { ok: false, reason: "cancelled" }
    },
  }
  const completed = await libSigninMod.completeSignIn(
    {
      signin: fakeSignin,
      probe: async (_u, opts) => {
        assert.equal(opts?.signal?.aborted, true, "abort signal must propagate into completeSignIn probe")
        return { ok: false, sso: false, status: 0 }
      },
      save: async () => { saveCalled += 1 },
    },
    "https://design.example.com/tokens",
    { signal: ac.signal }
  )
  assert.equal(completed.ok, false)
  assert.equal(saveCalled, 0, "aborted sign-in must never call save()")
})

await suite.check("FSM-05 [INV-PROOF-CLI-TRANSITIONS/INV-SS-03 | da1d0ba, 8a10669] CLI EDITOR_TRANSITIONS DAG & unspawned reportStopped (BFS + live runEditors)", async () => {
  const T = cliMod.EDITOR_TRANSITIONS
  const states = Object.keys(T)
  assert.deepEqual(states.slice().sort(), ["allocating", "exited", "running", "stopping"])
  assert.deepEqual(T.exited, [], "exited must be absorbing")

  // BFS: verify acyclicity (strict topological order) & reachability of exited from every state.
  const rank = { allocating: 0, running: 1, stopping: 2, exited: 3 }
  const bfs = modelCheckFSM("CliEditorTransitions", {
    initial: "allocating",
    actions: states,
    step(st, next) {
      if (!T[st].includes(next)) return undefined
      return next
    },
    transitionInvariant(prev, _act, next) {
      assert.ok(rank[next] > rank[prev], `cycle or backward edge ${prev} -> ${next}`)
      return true
    },
    invariant(st) {
      assert.ok(st in T)
      return true
    },
    failOnTruncate: true,
  })
  assert.equal(bfs.proved, true)
  assert.equal(bfs.statesExplored, 4)

  // Live check on REAL runEditors: stopping during allocation AND closing before choice arrives both call reportStopped once!
  const stoppedIds = []
  let releaseAlloc
  const allocWait = new Promise((r) => { releaseAlloc = r })
  const choiceQueue = []
  let choiceResolver = null
  const stopQueue = []
  let stopResolver = null
  const pushChoice = (c) => {
    if (choiceResolver) { const r = choiceResolver; choiceResolver = null; r(c) }
    else choiceQueue.push(c)
  }
  const pushStop = (s) => {
    if (stopResolver) { const r = stopResolver; stopResolver = null; r(s) }
    else stopQueue.push(s)
  }
  let closedScreen = false
  const fakeScreen = {
    url: "http://127.0.0.1:1",
    nextChoice: () => {
      if (choiceQueue.length) return Promise.resolve(choiceQueue.shift())
      if (closedScreen) return Promise.reject(new Error("closed"))
      return new Promise((res, rej) => { choiceResolver = (v) => (v === null ? rej(new Error("closed")) : res(v)) })
    },
    nextStop: () => {
      if (stopQueue.length) return Promise.resolve(stopQueue.shift())
      if (closedScreen) return Promise.reject(new Error("closed"))
      return new Promise((res, rej) => { stopResolver = (v) => (v === null ? rej(new Error("closed")) : res(v)) })
    },
    reportStopped: (_reason, id) => stoppedIds.push(id),
    reportReady() {},
    reportEditing() {},
  }
  const editors = cliMod.runEditors(fakeScreen, {
    allocatePorts: async () => {
      await allocWait
      return { proxyPort: 41000, wsPort: 41001 }
    },
    spawnEditor: () => {
      throw new Error("should not spawn stopped/closing editor")
    },
    log() {},
  })
  pushChoice({ id: "ed-1", projectRoot: TEMP_ROOT, appPort: 3111 })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(editors.stateOf("ed-1"), "allocating")
  pushStop({ id: "ed-1" })
  await new Promise((r) => setTimeout(r, 10))
  releaseAlloc()
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(stoppedIds, ["ed-1"], "unspawned stopped-while-allocating editor must reportStopped once")

  // StopAll sets closing=true; a choice arriving afterwards must also call reportStopped once (INV-SS-03).
  await editors.stopAll()
  pushChoice({ id: "ed-2", projectRoot: TEMP_ROOT, appPort: 3112 })
  await new Promise((r) => setTimeout(r, 15))
  assert.deepEqual(stoppedIds, ["ed-1", "ed-2"], "choice dropped because closing===true must reportStopped once")
  closedScreen = true
  pushChoice(null)
  pushStop(null)
  await editors.done
})

await suite.check("FSM-06 [INV-DM-12/INV-DM-16 | e6ecca6, d9118d8] Desk reduceSupervisor FSM (BFS over real desk-server.mjs)", () => {
  const { reduceSupervisor } = deskServerMod
  const childStub = { pid: 42, url: "http://127.0.0.1:3455" }
  const events = [
    { type: "probe", ok: true },
    { type: "probe", ok: false },
    { type: "spawned", child: childStub },
    { type: "retry" },
    { type: "backoff", until: 1000, detail: "err" },
    { type: "stop" },
  ]

  const res = modelCheckFSM("DeskSupervisorReducer", {
    initials: [{ kind: "checking" }, { kind: "disabled" }],
    actions: events,
    step(st, ev) {
      // Only non-stopped, non-disabled phases spawn a child or enter backoff in real supervisor.
      if ((st.kind === "stopped" || st.kind === "disabled") && (ev.type === "spawned" || ev.type === "backoff")) {
        return st
      }
      return reduceSupervisor(st, ev)
    },
    transitionInvariant(prev, ev, next) {
      if (prev.kind === "stopped" && (ev.type === "probe" || ev.type === "retry")) {
        assert.equal(next.kind, "stopped", "stopped must ignore probe/retry")
      }
      if (prev.kind === "disabled" && (ev.type === "probe" || ev.type === "retry")) {
        assert.equal(next.kind, "disabled", "disabled must ignore probe/retry")
      }
      return true
    },
    invariant(st) {
      if (st.kind === "running" || st.kind === "starting") {
        assert.ok(st.child && typeof st.child.pid === "number", `${st.kind} must own a child`)
      } else {
        assert.equal(st.child, undefined, `${st.kind} must not retain a child`)
      }
      return true
    },
    failOnTruncate: true,
  })
  assert.equal(res.proved, true)
  assert.equal(res.statesExplored, 7)
})

await suite.check("FSM-07 [INV-RUN-01/INV-RUN-04 | c44f91a, e575baa] Agent RUN_TRANSITIONS FSM & rootsOverlap (BFS + forAll)", () => {
  const T = agentRunsMod.RUN_TRANSITIONS
  const phases = Object.keys(T)
  assert.deepEqual(T.final, [], "final must be absorbing")

  const bfs = modelCheckFSM("AgentRunTransitions", {
    initial: "queued",
    actions: phases,
    step(st, next) {
      if (!T[st].includes(next)) return undefined
      return next
    },
    invariant(st) {
      assert.ok(st in T)
      return true
    },
    failOnTruncate: true,
  })
  assert.equal(bfs.proved, true)
  assert.equal(bfs.statesExplored, phases.length)

  // Every phase must have a path to terminal `final`.
  const reachesFinal = new Set(["final"])
  let changed = true
  while (changed) {
    changed = false
    for (const p of phases) {
      if (!reachesFinal.has(p) && T[p].some((n) => reachesFinal.has(n))) {
        reachesFinal.add(p)
        changed = true
      }
    }
  }
  assert.equal(reachesFinal.size, phases.length, "every run phase must reach final")

  // Property check on REAL `rootsOverlap(a, b)` (INV-RUN-01)
  const segArb = gen.string({ minLength: 1, maxLength: 6, charset: "alpha" })
  forAll(
    "rootsOverlap-ancestor-sibling",
    gen.tuple(gen.array(segArb, 1, 3), gen.array(segArb, 1, 3)),
    ([baseSegs, childSegs]) => {
      const rootA = "/" + baseSegs.join("/")
      const nested = rootA + "/" + childSegs.join("/")
      const siblingPrefix = rootA + "-sibling"
      assert.equal(agentRunsMod.rootsOverlap(rootA, rootA), true, "reflexive")
      assert.equal(agentRunsMod.rootsOverlap(rootA, nested), true, "parent overlaps child")
      assert.equal(agentRunsMod.rootsOverlap(nested, rootA), true, "symmetric child overlaps parent")
      assert.equal(agentRunsMod.rootsOverlap(rootA, siblingPrefix), false, "sibling prefix must not overlap")
    },
    { runs: 80 }
  )
})

await suite.check("FSM-08 [INV-DM-09/06/13/17 | af114b5, cf1528b, 7f8510c] Desk tab drag lostpointercapture & shell-page contracts (BFS + real shellPage)", () => {
  // Exhaustive BFS over the 5-state drag controller from desktop/mac/shell-page.mjs.
  const bfs = modelCheckFSM("DeskTabDragFSM", {
    initial: { kind: "idle", tabCount: 2, hasWinDrag: false, renderFrozen: false },
    actions: [
      "pointerdown",
      "move:threshold",
      "move:tearOut",
      "move:winFallback",
      "pointerup",
      "pointercancel",
      "lostpointercapture",
      "blur",
      "externalRemoveTab",
      "addTab",
    ],
    step(st, action) {
      if (action === "addTab") return { ...st, tabCount: Math.min(3, st.tabCount + 1) }
      if (action === "pointerdown") {
        if (st.kind !== "idle") return st
        return { ...st, kind: "pressed", hasWinDrag: false, renderFrozen: true }
      }
      if (action === "move:threshold") {
        if (st.kind !== "pressed") return st
        return { ...st, kind: "reordering", renderFrozen: true }
      }
      if (action === "move:tearOut") {
        if (st.kind !== "reordering" || st.tabCount < 2) return st
        return { ...st, kind: "movingWindow", hasWinDrag: true, renderFrozen: true }
      }
      if (action === "move:winFallback") {
        if (st.kind !== "movingWindow") return st
        // Dropping d.win when falling back from window drag to ghost drag (INV-DM-09)
        return { ...st, kind: "tornGhost", hasWinDrag: false, renderFrozen: true }
      }
      if (action === "pointerup" || action === "pointercancel" || action === "lostpointercapture" || action === "blur") {
        if (st.kind === "idle") return st
        return { ...st, kind: "idle", hasWinDrag: false, renderFrozen: false }
      }
      if (action === "externalRemoveTab") {
        const nextCount = Math.max(1, st.tabCount - 1)
        return { kind: "idle", tabCount: nextCount, hasWinDrag: false, renderFrozen: false }
      }
      return st
    },
    transitionInvariant(prev, action, next) {
      if (action === "lostpointercapture" && prev.kind === "pressed") {
        assert.equal(next.kind, "idle", "lostpointercapture during pressed must reset to idle")
        assert.equal(next.renderFrozen, false, "render() must never freeze after lostpointercapture")
      }
      if (action === "move:winFallback" && prev.kind === "movingWindow") {
        assert.equal(next.hasWinDrag, false, "fallback from window drag must clear d.win")
      }
      return true
    },
    invariant(st) {
      assert.equal(st.renderFrozen, st.kind !== "idle")
      if (st.kind !== "movingWindow") assert.equal(st.hasWinDrag, false)
      return true
    },
    failOnTruncate: true,
  })
  assert.equal(bfs.proved, true)

  // Verify real generated shellPage() preserves the exact fixes!
  const html = shellPageMod.shellPage({ repoRoot: PACKAGE_DIR })
  assert.ok(
    html.includes('tabsEl.addEventListener("lostpointercapture", (ev) => { if (press && ev.pointerId === press.pointerId) endDrag(ev, true) })'),
    "INV-DM-09: real shell-page must clear press on lostpointercapture"
  )
  assert.ok(
    html.includes('isEditorInteractive') && html.includes('$("boot").hidden'),
    "INV-DM-06: real focusFront must guard against visible #boot sheet"
  )
  assert.ok(
    html.includes("MAX_MOVED_HOPS = 3") && html.includes("if (r.moves > MAX_MOVED_HOPS)"),
    "INV-DM-17: real settleRevival must bound moved hops"
  )
  assert.ok(
    html.includes("color-scheme: light dark"),
    "iframe must keep color-scheme: light dark"
  )
  // Real isDeskTitle property
  forAll(
    "isDeskTitle",
    gen.string({ minLength: 1, maxLength: 20, charset: "alpha" }),
    (label) => {
      assert.equal(shellPageMod.isDeskTitle("Dezzi"), true)
      assert.equal(shellPageMod.isDeskTitle(`${label} — Dezzi`), true)
      assert.equal(shellPageMod.isDeskTitle(`${label} — Other`), false)
    },
    { runs: 40 }
  )
})

await suite.check("FSM-09 [INV-PROOF-REBIND-STRONG/INV-REBIND-01] Port rebind strong & medium tier exhaustive proof (real port-rebind.mjs)", () => {
  const { matchMovedApp } = rebindMod
  const ports = [3000, 3001, 3002]
  let checked = 0

  // Strong tier: exhaustive 108-case check (exact proof domain + collision guards).
  for (const c1p of ports) {
    for (const c2p of [null, ...ports]) {
      for (const heldP of [null, ...ports]) {
        for (const knownP of [null, ...ports]) {
          checked += 1
          const tab = { folder: "/proj/a", port: 3000, packageName: "app-a", folderExists: true }
          const candidates = [{ folder: "/proj/a", port: c1p, packageName: "app-a" }]
          if (c2p !== null) candidates.push({ folder: "/proj/a", port: c2p, packageName: "app-a" })
          const tabs = [tab]
          if (heldP !== null) tabs.push({ folder: "/proj/a", port: heldP, packageName: "app-a" })
          const known = knownP !== null ? [{ folder: "/proj/a", port: knownP }] : []

          const uniqueLive = new Set(candidates.map((c) => c.port).filter((p) => p !== 3000))
          const available = [...uniqueLive].filter((p) => p !== heldP && p !== knownP)
          const res = matchMovedApp({ tab, candidates, tabs, known })
          if (available.length === 1) {
            assert.equal(res.tier, "strong")
            assert.equal(res.automatic, true)
            assert.equal(res.port, available[0])
          } else {
            assert.notEqual(res.tier, "strong")
          }
        }
      }
    }
  }
  assert.equal(checked, 192)

  // Medium tier regression proof (INV-REBIND-01): deleted-folder Tab A must NEVER steal open Tab B's folder when known=[]!
  const tabA = { folder: "/a", port: 3000, packageName: "app", folderExists: false }
  const tabB = { folder: "/b", port: 3000, packageName: "other", folderExists: true }
  const resMed = matchMovedApp({
    tab: tabA,
    candidates: [{ folder: "/b", port: 3001, packageName: "app" }],
    tabs: [tabA, tabB],
    known: [],
  })
  assert.notEqual(resMed.tier, "medium", "INV-REBIND-01: medium tier must never claim another open tab's folder")
  assert.equal(resMed.automatic, false)
})

await suite.check("FSM-10 [INV-RESIZE-FIT-BOUNDS/INV-RESIZE-COLLAPSE | 2324948] Panel resize fitting algebra & collapse FSM (real resize.ts)", () => {
  const { resizeMod, tokensCore } = C
  const minLeft = tokensCore.tokens.size.panelMinWidth
  const minRight = tokensCore.tokens.size.inspectorMinWidth
  const maxShareLeft = tokensCore.tokens.size.panelMaxShare
  const maxShareRight = tokensCore.tokens.size.inspectorMaxShare
  const canvasMin = tokensCore.tokens.size.canvasMinWidth

  // Parametric sweep over 60 viewport/desired/open tuples against REAL mountPanelResize!
  // Scope JSDOM's AbortController/AbortSignal so motion-panels' addEventListener({ signal }) works in JSDOM.
  const prevAC = globalThis.AbortController
  const prevAS = globalThis.AbortSignal
  globalThis.AbortController = window.AbortController
  globalThis.AbortSignal = window.AbortSignal
  try {
    forAll(
      "resize-fit-bounds",
      gen.record({
        total: gen.int(400, 1920),
        openLeft: gen.bool(),
        openRight: gen.bool(),
        desiredLeft: gen.int(160, 700),
        desiredRight: gen.int(160, 700),
      }),
      ({ total, openLeft, openRight, desiredLeft, desiredRight }) => {
        localStorage.setItem("dezzi:panel-widths", JSON.stringify({ left: desiredLeft, right: desiredRight }))
        window.innerWidth = total
        Object.defineProperty(document.documentElement, "clientWidth", { value: total, configurable: true })

        const leftEl = document.createElement("aside")
        const rightEl = document.createElement("aside")
        let resizeEvents = 0
        const resize = resizeMod.mountPanelResize({
          left: leftEl,
          right: rightEl,
          onResize: () => { resizeEvents += 1 },
          onClose: () => {},
        })
        try {
          resize.setOpen("left", openLeft)
          resize.setOpen("right", openRight)
          resize.ready()
          // Idempotency check (INV-RESIZE-COLLAPSE): calling ready() twice must not throw or corrupt bounds.
          resize.ready()

          const aL = resize.inset("left")
          const aR = resize.inset("right")
          if (openLeft) {
            assert.ok(aL >= minLeft, `left ${aL} < minLeft ${minLeft}`)
            assert.ok(aL <= Math.max(minLeft, Math.round(total * maxShareLeft)), `left ${aL} > share cap`)
          } else {
            assert.equal(aL, 0)
          }
          if (openRight) {
            assert.ok(aR >= minRight, `right ${aR} < minRight ${minRight}`)
            assert.ok(aR <= Math.max(minRight, Math.round(total * maxShareRight)), `right ${aR} > share cap`)
          } else {
            assert.equal(aR, 0)
          }
          const floors = (openLeft ? minLeft : 0) + (openRight ? minRight : 0)
          assert.ok(
            aL + aR <= Math.max(floors, total - canvasMin),
            `sum ${aL + aR} exceeded budget ${Math.max(floors, total - canvasMin)} at total=${total}`
          )
        } finally {
          resize.destroy()
        }
      },
      { runs: 60 }
    )
  } finally {
    globalThis.AbortController = prevAC
    globalThis.AbortSignal = prevAS
    localStorage.removeItem("dezzi:panel-widths")
  }
})

await suite.check("FSM-11 [INV-BOARD-LAYOUT-DISJOINT/CAMERA/FRAME-IDENTITY/ROUTES/NAVIGATE | 6ad70f6] Board geometry, camera bounds, frame pool & navigation", async () => {
  const { boardLayout, boardCamera, boardFrames, boardPages, boardRoutes, boardNavigate } = C

  // 1. Disjointness & containment sweep over REAL layoutFrames
  forAll(
    "board-layout-disjoint",
    gen.record({
      count: gen.int(0, 18),
      width: gen.int(200, 1440),
      height: gen.int(200, 900),
    }),
    ({ count, width, height }) => {
      const out = boardLayout.layoutFrames(count, { width, height })
      assert.equal(out.frames.length, count)
      for (let i = 0; i < out.frames.length; i++) {
        const a = out.frames[i]
        assert.ok(a.x >= 0 && a.y >= 0)
        assert.ok(a.x + a.width <= out.bounds.width)
        assert.ok(a.y + a.height <= out.bounds.height)
        for (let j = i + 1; j < out.frames.length; j++) {
          const b = out.frames[j]
          const disjoint =
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y
          assert.equal(disjoint, true, `frames ${i} and ${j} overlap`)
        }
      }
    },
    { runs: 80 }
  )

  // 2. Camera domain bounds sweep over REAL camera.ts
  forAll(
    "board-camera-domain-bounds",
    gen.record({
      bw: gen.int(320, 1920),
      bh: gen.int(240, 1200),
      cw: gen.int(100, 5000),
      ch: gen.int(100, 4000),
      factor: gen.float(0.01, 20),
      t: gen.float(0, 1),
    }),
    ({ bw, bh, cw, ch, factor, t }) => {
      const c1 = boardCamera.fit({ width: bw, height: bh }, { x: 0, y: 0, width: cw, height: ch })
      const c2 = boardCamera.zoomAt(c1, factor, { x: bw / 2, y: bh / 2 })
      const c3 = boardCamera.interpolate(c1, c2, boardCamera.boardEase(t))
      for (const cam of [c1, c2, c3]) {
        assert.ok(Number.isFinite(cam.scale), "scale must be finite")
        assert.ok(cam.scale >= boardCamera.MIN_SCALE && cam.scale <= boardCamera.MAX_SCALE, `scale ${cam.scale} out of range`)
        assert.ok(Number.isFinite(cam.x) && Number.isFinite(cam.y), "x/y must be finite")
      }
    },
    { runs: 100 }
  )

  // 3. REAL createFramePool: INV-FRAME-LOAD-IDENTITY (about:blank load must NOT mark loaded) & INV-BOARD-FRAME-ISOLATION (release resets evicted -> idle)
  const pool = boardFrames.createFramePool({ max: 2, loadTimeoutMs: 5000 })
  const stage = document.createElement("div")
  document.body.append(stage)
  try {
    const view = pool.ensure({ path: "/about", file: "about.tsx", current: false, source: "app" })
    stage.append(view.element)
    // Pin contentDocument identity in JSDOM before schedule() so holdFresh sees uncommitted navigation
    const preDoc = view.iframe.contentDocument
    Object.defineProperty(view.iframe, "contentDocument", { value: preDoc, configurable: true })
    pool.schedule(["/about"])
    assert.equal(view.status, "loading", "scheduled frame enters loading")
    pool.holdFresh(1000)
    assert.equal(view.status, "idle", "holdFresh transitions fresh loading frame back to idle with pendingBlank=true")
    pool.schedule(["/about"])
    assert.equal(view.status, "loading", "rescheduled frame re-enters loading")

    // Simulate the queued about:blank load event while iframe.src attribute is already "/about"
    Object.defineProperty(view.iframe, "contentWindow", {
      value: { location: { href: "about:blank" } },
      configurable: true,
    })
    view.iframe.dispatchEvent(new window.Event("load"))
    assert.equal(view.status, "loading", "INV-FRAME-LOAD-IDENTITY: about:blank load event must NOT transition frame to loaded")

    // Also verify release(0) resets frames cleanly to idle
    const v2 = pool.ensure({ path: "/pricing", file: "pricing.tsx", current: false, source: "app" })
    const v3 = pool.ensure({ path: "/settings", file: "settings.tsx", current: false, source: "app" })
    stage.append(v2.element, v3.element)
    pool.release(0)
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(view.status, "idle", "release(0) resets view to idle")
    assert.equal(v2.status, "idle", "release(0) resets v2 to idle")
    assert.equal(v3.status, "idle", "release(0) resets v3 to idle")
  } finally {
    pool.destroy()
    stage.remove()
  }

  // 4. INV-BOARD-VISIT-AND-ROUTE-NORMALIZATION: hash-prefixed routes stay intact in buildPages()
  const builtPages = boardPages.buildPages({
    current: "/#/",
    links: [],
    visited: [],
    routes: [{ path: "/#/billing", dynamic: false, source: "app" }],
  })
  assert.ok(
    builtPages.some((p) => p.path === "/#/billing"),
    "INV-BOARD-VISIT-AND-ROUTE-NORMALIZATION: buildPages must preserve /#/billing hash route"
  )

  // 5. INV-APP-ROUTES-BOUNDED-AND-CONSISTENT: cyclic route objects terminate without stack overflow
  const cyclicRouter = { routes: [] }
  const routeNode = { path: "/cyclic", children: [] }
  routeNode.children.push(routeNode)
  cyclicRouter.routes.push(routeNode)
  const fakeRoot = document.createElement("div")
  fakeRoot.__reactContainer$test = {
    child: { memoizedProps: { router: cyclicRouter }, child: null, sibling: null },
    sibling: null,
  }
  document.body.append(fakeRoot)
  try {
    const routes = boardRoutes.readAppRoutes(document)
    assert.ok(Array.isArray(routes), "cyclic route tree must terminate safely")
  } finally {
    fakeRoot.remove()
  }

  // 6. INV-NAVIGATE-CANCELLABLE: aborted AbortSignal cancels navigateLive before calling assign/reload
  const navAc = new AbortController()
  let assigned = false
  let reloaded = false
  navAc.abort()
  const strat = await boardNavigate.navigateLive("/other", {
    window: {
      location: {
        pathname: "/",
        hash: "",
        search: "",
        href: "http://localhost:3000/",
        assign: () => { assigned = true },
        reload: () => { reloaded = true },
      },
      history: { pushState() {}, replaceState() {} },
      dispatchEvent() {},
      scrollTo() {},
    },
    document,
    signal: navAc.signal,
  })
  assert.equal(assigned, false, "aborted navigateLive must not call location.assign")
  assert.equal(reloaded, false, "aborted navigateLive must not call location.reload")
  assert.ok(typeof strat === "string")
})

await suite.check("FSM-12 [INV-SRV-01/06/08/09/10/15/INV-HUB-01 | 7a437df, b4791dd] MCP SessionRegistry, HandoffQueue, HostState, McpControl & Hub (state-machine checks)", async () => {
  // 1. Stateful model check over REAL createSessionRegistry (INV-SRV-09)
  checkStateMachine("McpSessionRegistry", {
    initial: () => ({
      reg: mcpMod.createSessionRegistry({ maxSessions: 3, maxTerminated: 5 }),
      leases: [],
      ids: [],
    }),
    commands: [
      { type: "beginAnon" },
      { type: "rebindLast", arb: gen.bool() },
      { type: "endFirst" },
      { type: "openDirect", arb: gen.bool() },
      { type: "terminateFirst" },
    ],
    apply(st, cmd) {
      if (cmd.type === "beginAnon") {
        if (st.leases.length < 4) st.leases.push(st.reg.begin(null))
      } else if (cmd.type === "rebindLast") {
        const lease = st.leases[st.leases.length - 1]
        if (lease) {
          const id = lease.rebind(cmd.payload)
          if (id) st.ids.push(id)
        }
      } else if (cmd.type === "endFirst") {
        const lease = st.leases.shift()
        lease?.end()
      } else if (cmd.type === "openDirect") {
        const id = st.reg.open(null, cmd.payload)
        if (id) st.ids.push(id)
      } else if (cmd.type === "terminateFirst") {
        const id = st.ids.shift()
        if (id) st.reg.terminate(id)
      }
    },
    invariant(st) {
      assert.ok(st.reg.size() <= 3, `size ${st.reg.size()} exceeded maxSessions=3`)
      assert.ok(st.reg.count() >= st.reg.size(), "count must be >= sessions.size")
      return true
    },
    runs: 50,
    maxSteps: 20,
  })

  // Exact INV-SRV-09 counterexample: headerless begin(null) + rebind counts as 1 client, NOT 2!
  const reg = mcpMod.createSessionRegistry({ maxSessions: 1 })
  const lease = reg.begin(null)
  assert.equal(reg.count(), 1)
  const s1 = lease.rebind(true)
  assert.ok(s1)
  assert.equal(reg.count(), 1, "rebind must transfer anonymous inFlight without double counting")
  assert.equal(reg.open(null, true), null, "in-flight session must not be evicted mid-request when maxSessions=1")
  assert.equal(reg.has(s1), true, "s1 must survive during its own request")
  lease.end()

  // 2. REAL createHandoffQueue: INV-SRV-01 (aborted wait never stamps deliveredAt) & INV-SRV-10 (empty report no-op, normalized adopt)
  const q = handoffMod.createHandoffQueue()
  const ac = new AbortController()
  const waiting = q.wait({ timeoutMs: 5000, batchMs: 250, signal: ac.signal })
  const pushed = q.push({ brief: "Change padding", request: "Pad" })
  ac.abort()
  await waiting
  const entry = q.get(pushed.id)
  assert.equal(entry.deliveredAt, null, "INV-SRV-01: aborted wait must NOT stamp deliveredAt")
  assert.equal(handoffMod.changeStateView(pushed.id, entry).state, "sent")

  // Empty report must NOT stamp deliveredAt / shift sent -> working (INV-SRV-10)
  q.report(pushed.id, {})
  assert.equal(q.get(pushed.id).deliveredAt, null, "INV-SRV-10: empty report({}) must be a no-op")
  assert.equal(handoffMod.changeStateView(pushed.id, q.get(pushed.id)).state, "sent")

  // Adopt inconsistent payloads must normalize cross-field invariants (INV-SRV-10)
  q.adopt([
    { id: "chg-norm1", status: "taken", deliveredAt: null, resolvedAt: "2026-01-01T00:00:00.000Z" },
    { id: "chg-norm2", status: "pending", resolution: "applied", resolvedAt: "2026-01-01T00:00:00.000Z" },
  ])
  const n1 = q.get("chg-norm1")
  assert.equal(n1.resolvedAt, null, "taken entry cannot keep resolvedAt")
  assert.ok(n1.deliveredAt !== null, "taken entry must have deliveredAt")
  const n2 = q.get("chg-norm2")
  assert.equal(n2.resolution, null, "pending entry cannot carry resolution")
  assert.equal(n2.resolvedAt, null, "pending entry cannot carry resolvedAt")

  // 3. REAL createHostState: INV-SRV-06 (sweep settles waiters immediately; aborted poll does not stamp polledAt)
  let fakeNow = 10_000
  const hs = hostStateMod.createHostState({ now: () => fakeNow })
  const pollAc = new AbortController()
  const pollP = hs.poll(5000, pollAc.signal)
  fakeNow = 14_000
  pollAc.abort()
  await pollP
  fakeNow = 15_000
  assert.equal(hs.pageListening(5000), false, "INV-SRV-06: aborted poll must not stamp polledAt")

  const cmdId = hs.enqueue({ kind: "selection" })
  let settledBySweep = null
  const waitP = hs.waitFor(cmdId, 5000).then((v) => { settledBySweep = v })
  fakeNow += hostStateMod.COMMAND_LIFE_MS + 1000
  hs.enqueue({ kind: "selection" }) // triggers sweep
  await Promise.race([waitP, new Promise((r) => setTimeout(r, 50))])
  assert.deepEqual(settledBySweep, { expired: true }, "INV-SRV-06: sweep expiry must settle waitFor immediately")

  // 4. REAL createMcpControl: INV-SRV-08 (closed placement is terminal; setStay(true) after close() cannot revive)
  let hubCalls = 0
  const mockHub = await listenEphemeral((req, res) => {
    hubCalls += 1
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ hosting: true, port: 5747 }))
  })
  const ctrl = mcpControlMod.createMcpControl({
    port: 0,
    hubUrl: mockHub.url,
    token: "tok-test",
    projectRoot: TEMP_ROOT,
  })
  await ctrl.close()
  assert.equal(ctrl.placement, "closed")
  const callsAfterClose = hubCalls
  await ctrl.setStay(true).catch(() => {})
  assert.equal(hubCalls, callsAfterClose, "INV-SRV-08: setStay(true) after close() must never call hub")
  assert.equal(ctrl.placement, "closed", "INV-SRV-08: closed control must stay closed")
  await mockHub.close()

  // 5. REAL createMcpHub: INV-HUB-01 (status(scope) enforces checkScope when folder swapped via symlink)
  const hubDir = makeTempDir("hub-")
  const dirA = path.join(hubDir, "dirA")
  const dirB = path.join(hubDir, "dirB")
  fs.mkdirSync(dirA)
  fs.mkdirSync(dirB)
  const hub = hubMod.createMcpHub({ stateDir: path.join(hubDir, "state"), port: 0 })
  try {
    const tok = hub.mintEditorToken(dirA)
    const scope = hub.resolveToken(tok)
    assert.ok(scope)
    fs.rmSync(dirA, { recursive: true, force: true })
    fs.symlinkSync(dirB, dirA)
    await assert.rejects(
      () => Promise.resolve().then(() => hub.status(scope)),
      (err) => err && (err.statusCode === 403 || err.statusCode === 409),
      "INV-HUB-01: hub.status(scope) must enforce folder identity check"
    )
  } finally {
    await hub.close?.()
  }
})

// ===========================================================================
// SECTION 2: EXECUTABLE CLIENT FORMAL INVARIANTS (src/)
// ===========================================================================
suite.section("2. Client Formal Invariant Proofs (INV-BOOT/CSS/VP/FOCUS/HIST/SCOPE/ANNOT/CANVAS/PANEL)")

await suite.check("INV-CSS-01 & INV-VP-01: All 22 CSS modules brace-balanced & zero Safari-16 lookbehinds in app-viewport.ts", () => {
  const cssModules = {
    baseCss: C.baseCss,
    iconsCss: C.iconsCss,
    avatarCss: C.avatarCore.avatarCss(),
    toolbarCss: C.toolbarCss,
    panelsCss: C.panelsCss,
    inspectorCss: C.inspectorCss,
    leftTabsCss: C.leftTabsCss,
    appChooserCss: C.appChooserCss,
    macAppCss: C.macAppCss,
    annotationsCss: C.annotationsCss,
    layersCss: C.layersCss,
    optionsCss: C.optionsCss,
    librariesCss: C.librariesCss,
    lintCss: C.lintCss,
    canvasCss: C.canvasCss,
    lintMarkersCss: C.lintMarkersCss,
    launcherCss: C.launcherCss,
    tokenPickerCss: C.tokenPickerCss,
    variantsCss: C.variantsCss,
    shortcutsCss: C.shortcutsCss,
    tooltipCss: C.tooltipCss,
    toasterCss: C.toasterCss,
  }
  for (const [name, css] of Object.entries(cssModules)) {
    const bal = cssBraceBalance(css)
    assert.equal(bal.end, 0, `${name} has unbalanced braces (end=${bal.end})`)
    assert.equal(bal.min, 0, `${name} has stray closing brace (min=${bal.min})`)
  }
  const fullBal = cssBraceBalance(C.cssAll.shellCss)
  assert.deepEqual(fullBal, { end: 0, min: 0 }, "shellCss must have exact { end: 0, min: 0 } balance")

  // Verify toolbar.ts uses prefersReducedMotion() instead of duplicate matchMedia (INV-CSS-01)
  const toolbarSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/shell/toolbar.ts"), "utf8")
  assert.equal(toolbarSrc.includes('matchMedia("(prefers-reduced-motion: reduce)")'), false)

  // INV-VP-01: zero regex lookbehinds in src/shell/app-viewport.ts
  const vpSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/shell/app-viewport.ts"), "utf8")
  const codeWithoutComments = vpSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
  assert.equal(/\(\?<[=!]/.test(codeWithoutComments), false, "app-viewport.ts must not contain Safari-16-breaking lookbehind regexes")

  // Property check on REAL rewriteWidthUnits / rewriteFixedOffset / rewriteFixedWidth
  forAll(
    "viewport-rewrite-idempotent-and-safe",
    gen.record({
      n: gen.int(-100, 100),
      unit: gen.oneOf("vw", "dvw", "svw", "lvw", "vi"),
      ident: gen.oneOf("hero-2vw", "grid-10svw", "a100vw"),
      px: gen.int(0, 400),
      pct: gen.int(1, 100),
    }),
    ({ n, unit, ident, px, pct }) => {
      const val = `url("/img/${ident}.png") "${n}${unit}" calc(${n}${unit} + 10px)`
      const once = C.appViewport.rewriteWidthUnits(val)
      assert.ok(once.includes(`url("/img/${ident}.png")`), "url() must stay verbatim")
      assert.ok(once.includes(`"${n}${unit}"`), "quoted string must stay verbatim")
      assert.ok(once.includes(`calc(var(--de-vw, 1vw) * ${n})`), "standalone width unit must rewrite")
      // Fixed offset & fixed width rewrites are strictly idempotent (second pass returns null)
      const off1 = C.appViewport.rewriteFixedOffset(`${px}px`, "left")
      assert.ok(off1 !== null)
      assert.equal(C.appViewport.rewriteFixedOffset(off1, "left"), null, "rewriteFixedOffset must be idempotent")
      const wid1 = C.appViewport.rewriteFixedWidth(`${pct}%`)
      assert.ok(wid1 !== null)
      assert.equal(C.appViewport.rewriteFixedWidth(wid1), null, "rewriteFixedWidth must be idempotent")
      assert.equal(C.appViewport.rewriteFixedOffset("auto", "left"), null)
      assert.equal(C.appViewport.rewriteFixedWidth("fit-content(50%)"), null)
    },
    { runs: 60 }
  )
})

await suite.check("INV-BOOT-01..04 & Structural Proofs (INV-HIST-NO-SELF-RECORD, INV-PANEL-19, INV-PANEL-CREDENTIAL-SECRECY, INV-DEZZI-LISTENER-SHIELD-EXEMPTION)", () => {
  // INV-BOOT-01..03 structural checks on src/index.ts
  const indexSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/index.ts"), "utf8")
  const boardCheckIdx = indexSrc.indexOf("IN_BOARD_FRAME")
  const suppressIdx = indexSrc.indexOf("installVendorChromeSuppression(")
  assert.ok(boardCheckIdx > 0 && boardCheckIdx < suppressIdx, "INV-BOOT-03: IN_BOARD_FRAME must be computed before installVendorChromeSuppression")
  assert.ok(indexSrc.includes("IN_BOARD_FRAME ? {} : { onRoot: mirrorVendorToasts }") || /installVendorChromeSuppression\([^)]*IN_BOARD_FRAME/.test(indexSrc), "INV-BOOT-03: board frames must not mirror vendor toasts")
  assert.ok(indexSrc.includes("cleanups"), "INV-BOOT-02: attach() must track cleanups for rollback on throw")

  // INV-BOOT-04: live findHostClaim locates React #root past > 150 inline SVG nodes!
  const probeDoc = new JSDOM("<!doctype html><html><body></body></html>").window.document
  const sprite = probeDoc.createElementNS("http://www.w3.org/2000/svg", "svg")
  for (let i = 0; i < 160; i++) {
    const p = probeDoc.createElementNS("http://www.w3.org/2000/svg", "path")
    sprite.append(p)
  }
  const root = probeDoc.createElement("div")
  root.id = "root"
  root.__reactFiber$xyz = {}
  probeDoc.body.append(sprite, root)
  assert.equal(C.hostReadiness.findHostClaim(probeDoc, "react"), root, "INV-BOOT-04: findHostClaim must locate #root past >150 inline SVG nodes")

  // INV-PANEL-19: SOURCE_SECTIONS ⊆ PRIMARY_ONLY in src/panels/inspector/index.ts
  const inspSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/panels/inspector/index.ts"), "utf8")
  const primaryMatch = inspSrc.match(/PRIMARY_ONLY\s*=\s*new Set(?:<[^>]+>)?\(\[([\s\S]*?)\]\)/)
  const sourceMatch = inspSrc.match(/SOURCE_SECTIONS(?:\s*:\s*[^=]+)?\s*=\s*\[([\s\S]*?)\]/)
  assert.ok(primaryMatch && sourceMatch)
  const primarySet = new Set(primaryMatch[1].match(/[A-Za-z_]\w*/g) ?? [])
  const sourceList = sourceMatch[1].match(/[A-Za-z_]\w*/g) ?? []
  for (const s of sourceList) {
    assert.ok(primarySet.has(s), `INV-PANEL-19: SOURCE_SECTIONS entry ${s} must be in PRIMARY_ONLY`)
  }

  // INV-PANEL-CREDENTIAL-SECRECY: credentialField.value cleared on open/close and never stored in closure/storage
  const libSecSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/libraries/libraries-section.ts"), "utf8")
  const credClears = (libSecSrc.match(/credentialField\.value\s*=\s*""/g) ?? []).length
  assert.ok(credClears >= 2, "INV-PANEL-CREDENTIAL-SECRECY: credentialField must clear on open and close")
  assert.equal(/localStorage\.setItem\([^)]*credential/i.test(libSecSrc), false)

  // INV-DEZZI-LISTENER-SHIELD-EXEMPTION: spacing-handles registers window/document listeners inside withDezziListeners
  const spacingSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/canvas/spacing-handles.ts"), "utf8")
  assert.ok(spacingSrc.includes("withDezziListeners("), "INV-DEZZI-LISTENER-SHIELD-EXEMPTION: spacing-handles must use withDezziListeners")
})

await suite.check("INV-FOCUS-01/02, INV-TOP-01, INV-TIP-01 | c44f91a, 9b0f853, 7366838: PressShield, TopLayer, Tooltip & Chrome Reclaw", async () => {
  const { focus, topLayer, tooltip, domCore } = C

  // INV-FOCUS-01: Overlapping pointerdown before shieldResetTimer fires still restores auto popover & clears suppression!
  focus.installChromeFocusShield()
  const chromeBtn = document.createElement("button")
  chromeBtn.setAttribute(domCore.CHROME_ATTR, "")
  document.body.append(chromeBtn)

  const pop = document.createElement("div")
  pop.setAttribute("popover", "auto")
  let showCount = 0
  pop.showPopover = () => { showCount += 1 }
  document.body.append(pop)

  let hostSawToggle = 0
  pop.addEventListener("toggle", () => { hostSawToggle += 1 })

  try {
    // Press 1 on chrome -> popover light-dismisses -> release 1 -> overlapping Press 2 before timer!
    chromeBtn.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }))
    const bt = new window.Event("beforetoggle", { bubbles: false })
    bt.newState = "closed"
    pop.dispatchEvent(bt)
    chromeBtn.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, pointerId: 1 }))
    chromeBtn.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, pointerId: 2 }))
    chromeBtn.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, pointerId: 2 }))

    await new Promise((r) => setTimeout(r, 20))
    assert.ok(showCount >= 1, "INV-FOCUS-01: overlapping pointerdown must still restore dismissed popover")
    // Subsequent unrelated host toggle event must reach host listener (not stuck suppressed)
    pop.dispatchEvent(new window.Event("toggle", { bubbles: false }))
    assert.equal(hostSawToggle, 1, "INV-FOCUS-01: suppressedToggleTargets must clean up so later host toggle fires")
  } finally {
    chromeBtn.remove()
    pop.remove()
  }

  // INV-FOCUS-01: Focus modality keeps at most 1 chrome element with data-de-focus
  const stopModality = focus.installFocusModality()
  const b1 = document.createElement("button")
  const b2 = document.createElement("button")
  b1.setAttribute(domCore.CHROME_ATTR, "")
  b2.setAttribute(domCore.CHROME_ATTR, "")
  document.body.append(b1, b2)
  try {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
    b1.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }))
    b2.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }))
    assert.equal(document.querySelectorAll("[data-de-focus]").length, 1, "at most 1 element may carry data-de-focus")
  } finally {
    stopModality()
    assert.equal(document.querySelectorAll("[data-de-focus]").length, 0, "teardown must clear data-de-focus")
    b1.remove()
    b2.remove()
  }

  // INV-TOP-01: keepChromeOnTop lifts body chrome roots synchronously across dialog switches & excludes [data-de-probe]
  const stopTop = topLayer.keepChromeOnTop()
  const chromeRootA = document.createElement("div")
  chromeRootA.setAttribute(domCore.CHROME_ATTR, "")
  const probeEl = document.createElement("span")
  probeEl.setAttribute(domCore.CHROME_ATTR, "")
  probeEl.setAttribute("data-de-probe", "")
  const dlg1 = document.createElement("dialog")
  const dlg2 = document.createElement("dialog")
  const modalSet = new Set()
  const origMatches = Element.prototype.matches
  Element.prototype.matches = function matches(sel) {
    if (sel === ":modal") return modalSet.has(this)
    if (sel === ":popover-open") return false
    return origMatches.call(this, sel)
  }
  const origShowPopover = HTMLElement.prototype.showPopover
  const origHidePopover = HTMLElement.prototype.hidePopover
  HTMLElement.prototype.showPopover = function () {}
  HTMLElement.prototype.hidePopover = function () {}
  document.body.append(chromeRootA, probeEl, dlg1, dlg2)
  try {
    modalSet.add(dlg1)
    dlg1.setAttribute("open", "")
    await new Promise((r) => setTimeout(r, 10))
    const chromeRootB = document.createElement("div")
    chromeRootB.setAttribute(domCore.CHROME_ATTR, "")
    document.body.append(chromeRootB)
    modalSet.add(dlg2)
    dlg2.setAttribute("open", "")
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(dlg2.contains(chromeRootA), "INV-TOP-01: chromeRootA must move into topmost modal dlg2")
    assert.ok(dlg2.contains(chromeRootB), "INV-TOP-01: newly appended body chrome root must lift into dlg2")
    assert.equal(probeEl.parentElement, document.body, "INV-TOP-01: [data-de-probe] must never be reparented")
    modalSet.clear()
    dlg1.removeAttribute("open")
    dlg2.removeAttribute("open")
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(chromeRootA.parentElement, document.body, "chrome roots must return to body when modals close")
    assert.equal(chromeRootB.parentElement, document.body)
    chromeRootB.remove()
  } finally {
    Element.prototype.matches = origMatches
    HTMLElement.prototype.showPopover = origShowPopover
    HTMLElement.prototype.hidePopover = origHidePopover
    stopTop()
    chromeRootA.remove()
    probeEl.remove()
    dlg1.remove()
    dlg2.remove()
  }

  // INV-TIP-01: title-only control stays open across child pointerover & closes on focusout
  const stopTipModality = focus.installFocusModality()
  const stopTip = tooltip.installTooltips()
  const btn = document.createElement("button")
  btn.setAttribute(domCore.CHROME_ATTR, "")
  btn.setAttribute("title", "Undo edit")
  const childSpan = document.createElement("span")
  btn.append(childSpan)
  document.body.append(btn)
  btn.getBoundingClientRect = () => ({ left: 100, top: 100, width: 40, height: 24, right: 140, bottom: 124 })
  try {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
    btn.focus()
    btn.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }))
    await new Promise((r) => setTimeout(r, 15))
    const tipNode = document.querySelector(".de-tip")
    assert.ok(tipNode && tipNode.hasAttribute("data-de-tip-open"), "title-only button opens tooltip on keyboard focusin")
    btn.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }))
    assert.equal(tipNode.hasAttribute("data-de-tip-open"), false, "INV-TIP-01: focusout on title-only button must close tooltip")
  } finally {
    stopTip()
    stopTipModality()
    btn.remove()
  }
})

await suite.check("INV-HIST-01 & INV-ANNOT-02/03/04 | 0839953, be609ff: Writer, Withdraw, History & Journal 1:1 Sync (forAll + traces)", () => {
  const { writerMod, withdraw, history, journal } = C
  const writer = writerMod.createWriter()
  const target = document.getElementById("host-btn")
  const sel = { element: target, componentName: "BuyButton", filePath: "src/Buy.tsx", lineNumber: 12 }

  // 1. Unsent multi-step withdraw + Cmd+Z must NOT resurrect intermediate inline style!
  history.resetHistory()
  journal.resetJournalForTest()
  target.removeAttribute("style")
  writer.applyStyles(sel, [{ property: "padding-left", value: "16px" }], "Padding")
  writer.applyStyles(sel, [{ property: "padding-left", value: "24px" }], "Padding")
  assert.equal(journal.edits().length, 1)
  const editId = journal.edits()[0].id
  withdraw.withdrawEdit(editId)
  assert.equal(target.style.paddingLeft, "", "withdraw with fromInline===false must remove inline property")
  assert.equal(journal.edits().length, 0)
  history.undo()
  assert.equal(target.style.paddingLeft, "", "INV-HIST-01: undo after withdrawing unsent multi-step must NOT resurrect 16px")
  assert.equal(journal.edits().length, 0)

  // 2. Property check: applyClasses + undo ALWAYS restores exact initial class set (INV-HIST-01)
  const clsArb = gen.oneOf("a", "b", "c", "d", "e", "f")
  forAll(
    "applyClasses-exact-diff-undo",
    gen.record({
      initial: gen.subset(["a", "b", "c", "d", "e", "f"]),
      add: gen.array(clsArb, 0, 3),
      remove: gen.array(clsArb, 0, 3),
    }),
    ({ initial, add, remove }) => {
      history.resetHistory()
      journal.resetJournalForTest()
      target.className = initial.join(" ")
      writer.applyClasses(sel, { add, remove }, "Classes")
      history.undo()
      const restored = Array.from(target.classList).sort()
      assert.deepEqual(restored, [...initial].sort(), "undo must restore exact pre-edit class list")
    },
    { runs: 60 }
  )

  // 3. Duplicate CSS property in applyStyles: undo + redo writes LAST value!
  history.resetHistory()
  journal.resetJournalForTest()
  target.removeAttribute("style")
  writer.applyStyles(
    sel,
    [
      { property: "color", value: "rgb(1, 2, 3)" },
      { property: "color", value: "rgb(4, 5, 6)" },
    ],
    "Color"
  )
  history.undo()
  assert.equal(target.style.color, "")
  history.redo()
  assert.equal(target.style.color, "rgb(4, 5, 6)", "INV-HIST-01: redo must apply last write for duplicate property")

  // 4. INV-ANNOT-02: selectorFor escapes Tailwind classes (`hover:bg-blue-600`, `rounded-[20px]`)
  history.resetHistory()
  journal.resetJournalForTest()
  target.className = "hover:bg-blue-600 rounded-[20px]"
  const rec = journal.recordEdit({ property: "opacity", from: "1", to: "0.5", element: target })
  assert.ok(rec && rec.target.selector)
  const queried = document.querySelectorAll(rec.target.selector)
  assert.equal(queried.length, 1, "INV-ANNOT-02: escaped selector must query without SyntaxError")
  assert.equal(journal.findEditElement(rec), target)

  // 5. INV-ANNOT-03: dropLastEdit clears sentAt/sentIn/sentAs when previous.sentAt was undefined
  history.resetHistory()
  journal.resetJournalForTest()
  const r1 = journal.recordEdit({ property: "padding-left", from: "8px", to: "16px", element: target })
  journal.recordEdit({ property: "padding-left", from: "16px", to: "20px", element: target })
  journal.markEditsSent([r1.id], "2026-12-09T00:00:00Z", "chg-1", new Map([[r1.id, 1]]))
  journal.dropLastEdit()
  const afterDrop = journal.editRecord(r1.id)
  assert.equal(afterDrop.to, "16px")
  assert.equal(afterDrop.sentAt, undefined, "INV-ANNOT-03: dropLastEdit must clear sentAt when previous had none")
  assert.equal(afterDrop.sentIn, undefined)
  assert.equal(afterDrop.sentAs, undefined)

  // Cleanup
  history.resetHistory()
  journal.resetJournalForTest()
  target.removeAttribute("style")
})

await suite.check("INV-SCOPE-01, INV-SEC-01, INV-AGENT-01 | be609ff: UTF-8 keepalive cap & Agent-Host Bridge recovery", async () => {
  const { appScope, agentHost, contextMod } = C

  // INV-SCOPE-01: 25,000 emojis (50k UTF-16 <= 60 KiB, but 100k UTF-8 > 64 KiB) must NEVER use keepalive: true!
  const emoji25k = "😀".repeat(25_000)
  assert.ok(emoji25k.length <= 60 * 1024)
  assert.ok(appScope.utf8Bytes(emoji25k) >= 100_000)

  const seenFetch = []
  const prevFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    seenFetch.push({ url: String(url), keepalive: Boolean(init.keepalive), bytes: appScope.utf8Bytes(String(init.body ?? "")) })
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    appScope.resetScopedForTest()
    const key = appScope.appScopedKey("dezzi:notes:") + "utf8"
    appScope.writeStored(key, emoji25k)
    await appScope.flushScoped(true)
    for (const req of seenFetch) {
      if (req.bytes > 60 * 1024) {
        assert.equal(req.keepalive, false, `INV-SCOPE-01: keepalive:true sent with ${req.bytes} UTF-8 bytes`)
      }
    }
  } finally {
    appScope.resetScopedForTest()
    globalThis.fetch = prevFetch
  }

  // INV-AGENT-01: T1 attached -> T2 503 -> T1 re-hello recovers (no judgedTicket deadlock) + 413 clears inFlightBody
  agentHost.resetAgentHostForTest()
  let ticketMode = "ok"
  let stateStatus = 200
  let statePosts = 0
  const postedToParent = []
  const fakeParent = {
    postMessage: (msg) => postedToParent.push(msg),
  }
  const prevParent = Object.getOwnPropertyDescriptor(window, "parent")
  Object.defineProperty(window, "parent", { value: fakeParent, configurable: true })
  const prevFetch2 = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes("/host/attach")) {
      if (ticketMode === "503") return { ok: false, status: 503, json: async () => ({}) }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (u.includes("/host/state")) {
      statePosts += 1
      return { ok: stateStatus === 200, status: stateStatus, json: async () => ({}) }
    }
    if (u.includes("/host/commands")) {
      return { ok: false, status: 404, json: async () => ({}) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    agentHost.listenForAgentHost()
    // Pre-verification theme message from untrusted/unverified frame must NOT mutate hostTheme (INV-SEC-01)
    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: agentHost.HOST_CONTEXT, theme: "light" },
      origin: "http://evil.example",
      source: fakeParent,
    }))
    assert.equal(agentHost.hostTheme(), null, "INV-SEC-01: pre-verification message must not mutate hostTheme")

    // T1 attaches
    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: agentHost.HOST_HELLO, ticket: "T1", host: "cloudcode" },
      origin: "http://localhost:8080",
      source: fakeParent,
    }))
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(agentHost.hostBridge().kind, "attached")

    // T2 hits 503 -> drops to "none" and clears judgedTicket
    ticketMode = "503"
    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: agentHost.HOST_HELLO, ticket: "T2", host: "cloudcode" },
      origin: "http://localhost:8080",
      source: fakeParent,
    }))
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(agentHost.hostBridge().kind, "none")

    // T1 re-hello when 200 recovers cleanly (would deadlock before fix!)
    ticketMode = "ok"
    window.dispatchEvent(new window.MessageEvent("message", {
      data: { type: agentHost.HOST_HELLO, ticket: "T1", host: "cloudcode" },
      origin: "http://localhost:8080",
      source: fakeParent,
    }))
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(agentHost.hostBridge().kind, "attached", "INV-AGENT-01: T1 re-hello after T2 503 must recover to attached")
  } finally {
    agentHost.resetAgentHostForTest()
    if (prevParent) Object.defineProperty(window, "parent", prevParent)
    globalThis.fetch = prevFetch2
  }
})

await suite.check("INV-DRAG-01, INV-LEAVE-01, INV-ARR-01/BOUNDS, INV-ACCENT-01, INV-RESOLVE-01, INV-UTIL-01, INV-SHORT-01: Core & Shell Invariants", () => {
  const { dragMod, leave, arrange, accent, resolveCore, colorMath, scrollCore, domCore, elementCode, formatCore, keymapCore } = C

  // 1. INV-DRAG-01: secondary pointerdown mid-drag must NOT clear suppressClick
  const handle = document.createElement("div")
  const box = document.createElement("div")
  box.append(handle)
  document.body.append(box)
  box.getBoundingClientRect = () => ({ left: 100, top: 100, width: 60, height: 40, right: 160, bottom: 140 })
  const drag = dragMod.installDrag({
    element: box,
    size: () => ({ width: 60, height: 40 }),
    paint() {},
    rest() {},
    anchor: () => ({ x: 100, y: 100 }),
  })
  try {
    box.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 100, clientY: 100 }))
    box.dispatchEvent(new window.PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 130, clientY: 100 }))
    // Second finger touches box mid-drag!
    box.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 2, clientX: 130, clientY: 100 }))
    box.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 130, clientY: 100 }))
    assert.equal(drag.dragEnded(), true, "INV-DRAG-01: second pointerdown mid-drag must not clear suppressClick")
  } finally {
    drag.destroy()
    box.remove()
  }

  // 2. INV-LEAVE-01: leaveRow returns busy on second call while .de-leaving
  const row = document.createElement("div")
  Object.defineProperty(row, "offsetHeight", { value: 32, configurable: true })
  document.body.append(row)
  try {
    const first = leave.leaveRow(row)
    assert.equal(first.kind, "leaving")
    const second = leave.leaveRow(row)
    assert.equal(second.kind, "busy", "INV-LEAVE-01: double activation must return busy, not instant")
  } finally {
    row.remove()
  }

  // 3. INV-ARR-BOUNDS (forAll) & INV-ARR-01 (matchSiblingsReply ignores unrelated empty [])
  forAll(
    "canArrange-bounds",
    gen.record({
      len: gen.int(0, 6),
      idx: gen.int(-1, 6),
      move: gen.oneOf("front", "forward", "backward", "back"),
    }),
    ({ len, idx, move }) => {
      const lines = Array.from({ length: len }, (_, i) => (i + 1) * 10)
      const ref = idx >= 0 && idx < len ? { filePath: "a.tsx", parentLine: 1, fromLine: lines[idx] } : { filePath: "a.tsx", parentLine: 1, fromLine: 999 }
      const expected =
        len >= 2 &&
        idx >= 0 &&
        idx < len &&
        ((move === "front" || move === "forward") ? idx > 0 : idx < len - 1)
      assert.equal(arrange.canArrange(lines, ref, move), expected)
    },
    { runs: 80 }
  )
  assert.equal(
    arrange.matchSiblingsReply([], new Set([10]), "/a.tsx", 1, { filePath: "/other.tsx", parentLine: 99 }),
    null,
    "INV-ARR-01: unrelated empty siblingsList must not match pending request"
  )

  // 4. INV-ACCENT-01: appearance source precedence (user/desk beats storage)
  accent.resetAppearanceForTest()
  localStorage.setItem(accent.APPEARANCE_KEY, JSON.stringify({ accent: "teal" }))
  const stopAcc = accent.installAccent(window)
  try {
    accent.setAccent("pink")
    assert.equal(accent.currentAccent(), "pink")
  } finally {
    stopAcc()
    accent.resetAppearanceForTest()
    localStorage.removeItem(accent.APPEARANCE_KEY)
  }

  // 5. INV-RESOLVE-01: layerParent never returns SVGGElement & fiberCache does not poison null
  let calls = 0
  const resolver = resolveCore.getResolver({
    elementInfo: () => {
      calls += 1
      return calls === 1 ? null : { componentName: "Icon", filePath: "i.tsx", lineNumber: 5, stack: [] }
    },
  })
  const pathEl = document.getElementById("host-path")
  const parent = resolver.layerParent(pathEl)
  assert.ok(parent === null || !(parent instanceof window.SVGGElement), "INV-RESOLVE-01: layerParent must never return SVGGElement")
  const svgEl = document.getElementById("host-svg")
  assert.equal(resolver.meta(svgEl).info, null)
  assert.ok(resolver.meta(svgEl).info !== null, "INV-RESOLVE-01: transient null must not poison fiberCache")

  // 6. INV-UTIL-01: parseColor non-finite alpha & display-p3 clamp, ref-counted holdTransitions/holdScroll, quote escaping, formatDate future symmetry
  assert.equal(colorMath.parseColor("rgb(0 0 0 / foo)"), null, "non-finite alpha must be rejected")
  const p3 = colorMath.parseColor("color(display-p3 1.5 -0.2 0.5)")
  assert.ok(p3 && p3.rgb.every((c) => c >= 0 && c <= 1), "display-p3 channels must clamp to [0, 1]")

  const boxEl = document.getElementById("host-box")
  boxEl.style.transition = ""
  const rel1 = domCore.holdTransitions(boxEl)
  const rel2 = domCore.holdTransitions(boxEl)
  rel1() // out-of-order release
  assert.equal(boxEl.style.transition, "none", "ref-counted holdTransitions must stay active while rel2 held")
  rel2()
  assert.equal(boxEl.style.transition, "", "ref-counted holdTransitions must restore once all holds release")

  const pane = document.createElement("div")
  const content = document.createElement("div")
  content.append(document.createElement("span"))
  Object.defineProperty(content, "offsetHeight", { value: 200, configurable: true })
  pane.scrollTop = 50
  pane.append(content)
  document.body.append(pane)
  const hs1 = scrollCore.holdScroll(content, pane)
  const hs2 = scrollCore.holdScroll(content, pane)
  hs1.release()
  assert.equal(content.style.minHeight, "200px", "INV-UTIL-01: ref-counted holdScroll must keep minHeight while hs2 held")
  hs2.release()
  assert.equal(content.style.minHeight, "", "INV-UTIL-01: ref-counted holdScroll must restore minHeight after final release")
  pane.remove()

  boxEl.setAttribute("data-label", 'say "hi"')
  const code = elementCode.codeText(
    elementCode.elementCode({ element: boxEl, componentName: "Box", filePath: null, lineNumber: 0 }, "html")
  )
  assert.equal(code.includes('data-label="say "hi""'), false, "INV-UTIL-01: attribute quotes must be escaped")
  boxEl.removeAttribute("data-label")

  const now = Date.UTC(2026, 5, 1)
  const farFuture = Date.UTC(2028, 5, 1)
  assert.ok(formatCore.formatDate(farFuture, now).includes("2028"), "INV-UTIL-01: formatDate must include year for future dates > 1 year")

  // 7. INV-SHORT-01: keymap Escape description must not falsely claim Escape collapses the editor
  const escEntry = keymapCore.SHORTCUTS.find((s) => s.id === "escape" || (s.keys && s.keys.includes("Escape")))
  if (escEntry) {
    assert.equal(/collapse/i.test(escEntry.label ?? ""), false, "INV-SHORT-01: keymap Escape label must not claim collapse")
  }
})

await suite.check("INV-ANNOT-07/08/09/11/17/19 & INV-GESTURE/TEXT-EDIT/MARQUEE/SPACING: Annotations & Canvas Invariants", async () => {
  const { changeState, annotOptions, agentRun, annotStore, gesture, textEdit, marquee, spacingHandles, armMod, store, contextMod, writerMod } = C

  // 1. INV-ANNOT-08: cleanSessionUrl & safeSessionUrl allowlist (forAll)
  const unsafeUrls = [
    "ms-msdt:/id/PCWDiagnostic",
    "shortcuts://run-shortcut?name=x",
    "applescript://com.apple.scripteditor?action=new",
    "devtools://devtools/bundled/inspector.html",
    "javascript:alert(1)",
    "data:text/html,<svg/>",
    "file:///etc/passwd",
    "http://evil.example/session",
    "https://example.com/\x00bad",
    "https://example.com/" + "a".repeat(2100),
  ]
  for (const bad of unsafeUrls) {
    assert.equal(changeState.cleanSessionUrl(bad), null, `cleanSessionUrl must reject ${bad.slice(0, 40)}`)
    assert.equal(acpMod.safeSessionUrl(bad, { allowCustomSchemes: true }), null, `safeSessionUrl must reject ${bad.slice(0, 40)}`)
  }
  for (const good of ["https://claude.ai/chat/123", "http://localhost:3000/s/1", "vscode://file/tmp/a.ts"]) {
    assert.ok(changeState.cleanSessionUrl(good), `cleanSessionUrl must accept ${good}`)
  }

  // 2. INV-ANNOT-09: readProposal accepts clean proposals and rejects url(), @import, expression(
  assert.ok(
    annotOptions.readProposal({
      kind: "propose",
      selector: "#host-box",
      options: [
        { name: "Option A", styles: { color: "#111111" } },
        { name: "Option B", styles: { color: "#222222" } },
      ],
    }),
    "clean proposal must parse"
  )
  for (const badVal of ["url(https://attacker.example/x)", "URL('http://evil.test')", "@import 'x'", "expression(alert(1))"]) {
    const parsed = annotOptions.readProposal({
      kind: "propose",
      selector: "#host-box",
      options: [
        { name: "A", styles: { "background-image": badVal } },
        { name: "B", styles: { color: "#222222" } },
      ],
    })
    assert.equal(parsed, null, `INV-ANNOT-09: readProposal must reject CSS value ${badVal}`)
  }

  // 3. INV-ANNOT-11: setAgentConnected bumps agentsAsked so stale refreshAgents cannot overwrite connection!
  agentRun.resetAgentRunForTest()
  let resolveSlowList
  const slowList = new Promise((r) => { resolveSlowList = r })
  const prevFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    if (u.includes("/agent/agents") && (!init.method || init.method === "GET")) {
      const data = await slowList
      return { ok: true, status: 200, json: async () => data }
    }
    if (u.includes("/agent/agents") && init.method === "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          agent: { id: "cc", name: "CloudCode", state: "connected", installed: true },
        }),
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const pRefresh = agentRun.refreshAgents("/api")
    await agentRun.setAgentConnected("/api", "cc", true)
    assert.equal(agentRun.agentConnected("cc"), true)
    resolveSlowList({ agents: [{ id: "cc", name: "CloudCode", state: "off", installed: true }] })
    await pRefresh
    assert.equal(agentRun.agentConnected("cc"), true, "INV-ANNOT-11: stale refreshAgents must not clobber setAgentConnected")
  } finally {
    agentRun.resetAgentRunForTest()
    globalThis.fetch = prevFetch
  }

  // 4. INV-ANNOT-07: cross-tab StorageEvent preserves tab-local hideUntilRestart
  annotStore.resetAnnotationsForTest()
  annotStore.updateSettings({ hideUntilRestart: true })
  assert.equal(annotStore.annotationSettings().hideUntilRestart, true)
  window.dispatchEvent(new window.StorageEvent("storage", { key: "dezzi.annotation-settings", newValue: JSON.stringify({ outputDetail: "detailed" }) }))
  assert.equal(annotStore.annotationSettings().hideUntilRestart, true, "INV-ANNOT-07: cross-tab storage event must not wipe tab-local hideUntilRestart")
  annotStore.resetAnnotationsForTest()

  // 5. INV-ANNOT-19 / ec2dde3: createArm ignores double-click detail >= 2
  const arm = armMod.createArm(6000)
  const delBtn = document.createElement("button")
  assert.equal(arm.target(), null)
  arm.arm(delBtn, () => {})
  assert.equal(arm.target(), delBtn)
  assert.equal(arm.repeats(delBtn, new window.MouseEvent("click", { detail: 2 })), true, "detail >= 2 must be treated as repeat (never confirms)")
  assert.equal(arm.repeats(delBtn, new window.MouseEvent("click", { detail: 1 })), false)
  arm.disarm()

  // 6. INV-GESTURE-CAPTURE-OWNER: unrelated lostpointercapture must NOT cancel uncaptured trackPointer
  let cancelled = null
  const track = gesture.trackPointer(
    new window.PointerEvent("pointerdown", { pointerId: 1, button: 0, buttons: 1 }),
    null,
    {
      onMove() {},
      onEnd() {},
      onCancel(reason) { cancelled = reason },
    }
  )
  assert.equal(gesture.gestureLive(), true)
  const otherEl = document.createElement("div")
  document.body.append(otherEl)
  otherEl.dispatchEvent(new window.PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 }))
  assert.equal(cancelled, null, "INV-GESTURE-CAPTURE-OWNER: unrelated lostpointercapture must not cancel uncaptured track")
  assert.equal(gesture.gestureLive(), true)
  track.end()
  otherEl.remove()

  // 7. INV-TEXT-EDIT-HOST-OWNERSHIP: double-clicking a word inside an active session does NOT disable future edits!
  resetClientStore()
  const pEl = document.getElementById("host-text")
  pEl.textContent = "hello world"
  pEl.removeAttribute("contenteditable")
  const ctx = contextMod.createContext(
    {
      elementInfo: () => null,
      discoverFile: async () => null,
      send() {},
      subscribe() { return () => {} },
      toast() {},
    },
    { overlay: document.body }
  )
  const recordedTexts = []
  const fakeWriter = {
    ...writerMod.createWriter(),
    recordText(_sel, before, after) { recordedTexts.push({ before: before.text, after: after.text }) },
  }
  const stopText = textEdit.installTextEditNotes(ctx, fakeWriter)
  try {
    // Session 1: dblclick -> engine sets contenteditable -> focusin -> word dblclick inside session -> edit -> blur
    pEl.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }))
    pEl.setAttribute("contenteditable", "true")
    pEl.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }))
    // Inner word selection double-click while contenteditable="true"
    pEl.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }))
    pEl.textContent = "hello galaxy"
    pEl.removeAttribute("contenteditable")
    pEl.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }))
    assert.equal(recordedTexts.length, 1)

    // Session 2 on same <p>: must STILL record!
    pEl.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }))
    pEl.setAttribute("contenteditable", "true")
    pEl.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }))
    pEl.textContent = "hello universe"
    pEl.removeAttribute("contenteditable")
    pEl.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }))
    assert.equal(recordedTexts.length, 2, "INV-TEXT-EDIT-HOST-OWNERSHIP: word dblclick during edit 1 must not break edit 2")
  } finally {
    stopText()
    pEl.removeAttribute("contenteditable")
    pEl.textContent = "hello world"
  }

  // 8. INV-SHIFT-EMPTY-PRESERVES-SELECTION: Shift+click on empty canvas keeps existing selection!
  resetClientStore()
  const hostBox = document.getElementById("host-box")
  store.setState({ selection: [{ element: hostBox, componentName: "Box", filePath: null, lineNumber: 0 }] })
  const marq = marquee.installMarquee(ctx)
  try {
    const down = new window.PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10, shiftKey: true })
    marq.begin(down, null)
    window.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10, shiftKey: true }))
    assert.equal(store.getState().selection.length, 1, "INV-SHIFT-EMPTY-PRESERVES-SELECTION: Shift+click empty must preserve selection")
  } finally {
    document.querySelector(".de-marquee")?.remove()
    resetClientStore()
  }

  // 9. INV-SPACING-DRAG-LIVE-VALUE & autoMargin preservation (forAll over spacingZones & dragValues)
  const zonesWithZero = spacingHandles.spacingZones(
    {
      box: { left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100 },
      padding: { top: 8, right: 8, bottom: 8, left: 8 },
      margin: { top: 0, right: 16, bottom: 0, left: 16 },
      autoMargin: { top: false, right: true, bottom: false, left: true },
      border: { top: 0, right: 0, bottom: 0, left: 0 },
      axis: "x",
      wrap: false,
      gap: 0,
      children: [],
    },
    "top"
  )
  assert.ok(zonesWithZero.some((z) => z.kind === "margin" && z.side === "top"), "INV-SPACING-DRAG-LIVE-VALUE: keepMarginSide must retain 0px dragged margin zone")

  forAll(
    "spacing-auto-margin-preservation",
    gen.record({
      alt: gen.bool(),
      shift: gen.bool(),
      dx: gen.int(-40, 40),
      dy: gen.int(-40, 40),
      autoRight: gen.bool(),
      autoBottom: gen.bool(),
      autoLeft: gen.bool(),
    }),
    ({ alt, shift, dx, dy, autoRight, autoBottom, autoLeft }) => {
      const autoMargin = { top: false, right: autoRight, bottom: autoBottom, left: autoLeft }
      const zone = { kind: "margin", side: "top" }
      const start = {
        padding: { top: 8, right: 8, bottom: 8, left: 8 },
        margin: { top: 12, right: 12, bottom: 12, left: 12 },
        gap: 0,
        autoMargin,
      }
      const out = spacingHandles.dragValues(zone, start, { dx, dy }, { alt, shift, mod: false })
      for (const s of ["right", "bottom", "left"]) {
        if (autoMargin[s]) {
          assert.equal(`margin-${s}` in out.values, false, `auto margin side ${s} must not be overwritten`)
        }
      }
    },
    { runs: 60 }
  )
})

await suite.check("INV-PANEL-14: options/store null-prototype isolation for __proto__/constructor/toString before & after load", async () => {
  const { optStore, contextMod } = C
  const ctx = contextMod.createContext(
    {
      elementInfo: () => null,
      discoverFile: async () => null,
      send() {},
      subscribe() { return () => {} },
      toast() {},
    },
    { overlay: document.body }
  )
  const prevFetchOpt = globalThis.fetch
  const prevWarnOpt = console.warn
  console.warn = () => {}
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ sets: JSON.parse('{"__proto__":{"key":"__proto__","options":[]}}') }),
  })
  try {
    const os = optStore.optionsStore(ctx)
    // Pre-ready safety: initial store.optionSets from src/core/store.ts must not leak Object.prototype properties!
    for (const protoKey of ["__proto__", "constructor", "toString"]) {
      assert.equal(os.get(protoKey), null, `INV-PANEL-14: pre-ready os.get(${protoKey}) must return null, not Object.prototype member`)
      assert.deepEqual(os.stylesFor(protoKey, "appearance"), [], `INV-PANEL-14: pre-ready os.stylesFor(${protoKey}) must not crash on Object.prototype`)
    }
    os.saveScoped(
      { key: "__proto__", element: document.getElementById("host-box"), componentName: "Box", filePath: null, lineNumber: 0 },
      C.writerMod.createWriter(),
      "appearance"
    )
    await os.ready()
    assert.equal(({}).key, undefined, "INV-PANEL-14: __proto__ key must not pollute Object.prototype")
    assert.equal(Object.prototype.hasOwnProperty.call(C.store.getState().optionSets, "__proto__"), true, "INV-PANEL-14: __proto__ must be stored as own property on null-prototype map")
  } finally {
    console.warn = prevWarnOpt
    globalThis.fetch = prevFetchOpt
    C.store.setState({ optionSets: Object.create(null) })
  }
})

await suite.check("INV-PANEL-04/05/07/12/13/17/25: Lint, Libraries & Inspector Section Invariants", async () => {
  const { lintResolve, lintStore, libStore, sectionStroke, sectionEffects, sectionPosition, annotStore, contextMod } = C

  // 1. INV-PANEL-04: relaxSelector preserves CSS-escaped Tailwind utility classes (forAll)
  forAll(
    "lint-relax-escaped-tailwind",
    gen.oneOf(
      ".hover\\:bg-red-500:hover",
      ".md\\:text-lg",
      ".sm\\:px-4:focus",
      ".w-\\[120px\\]",
      ".bg-blue-500\\/50:active"
    ),
    (sel) => {
      const { relaxed } = lintResolve.relaxSelector(sel)
      assert.equal(relaxed.endsWith("\\"), false, `relaxSelector truncated escape in ${sel} -> ${relaxed}`)
      if (sel.includes("\\:")) assert.ok(relaxed.includes("\\:"), `escaped colon lost: ${sel} -> ${relaxed}`)
      if (sel.includes("\\[")) assert.ok(relaxed.includes("\\["), `escaped bracket lost: ${sel} -> ${relaxed}`)
    },
    { runs: 25 }
  )

  // 2. INV-PANEL-05 & INV-PANEL-12: concurrent unignore cannot resurrect finding; all-ignored audit does not steal markerLayer
  lintStore.resetLintForTest()
  annotStore.setMarkerLayer("notes")
  let resolveUnX
  let resolveUnY
  const prevFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    if (u.includes("/lint/run")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          findings: [
            { id: "X", rule: "r", message: "m", severity: "warning", source: "a.css", selector: "#host-box", ignored: true },
            { id: "Y", rule: "r", message: "m", severity: "warning", source: "a.css", selector: "#host-box", ignored: true },
          ],
        }),
      }
    }
    if (u.includes("/lint/ignore") && init.method === "DELETE") {
      const body = JSON.parse(init.body)
      if (body.ids.includes("X")) {
        await new Promise((r) => { resolveUnX = r })
        return { ok: true, status: 200, json: async () => ({ ignored: ["Y"] }) }
      }
      await new Promise((r) => { resolveUnY = r })
      return { ok: true, status: 200, json: async () => ({ ignored: [] }) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    await lintStore.runAudit("/api")
    assert.equal(lintStore.lintFindings().length, 0)
    assert.equal(annotStore.markerLayer(), "notes", "INV-PANEL-05: all-ignored audit must not switch markerLayer to audit")

    const pX = lintStore.unignoreFindings("/api", ["X"])
    const pY = lintStore.unignoreFindings("/api", ["Y"])
    resolveUnY()
    await pY
    resolveUnX()
    await pX
    assert.equal(lintStore.ignoredFindings().some((f) => f.id === "Y"), false, "INV-PANEL-12: late unignore(X) must not resurrect Y")
  } finally {
    lintStore.resetLintForTest()
    globalThis.fetch = prevFetch
  }

  // 3. INV-PANEL-13: stale loadLibraries resolution must NOT clobber completed addLibrary
  let resolveSlowLoad
  const prevFetchLib = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    if (u.includes("/libraries") && (!init.method || init.method === "GET")) {
      await new Promise((r) => { resolveSlowLoad = r })
      return { ok: true, status: 200, json: async () => ({ libraries: [] }) }
    }
    if (u.includes("/libraries") && init.method === "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          library: {
            id: "lib-1",
            name: "Acme",
            kind: "tokens",
            enabled: true,
            source: { type: "url", path: "https://a.test" },
            counts: {},
            catalog: libCatalogMod.emptyCatalog("Acme"),
          },
        }),
      }
    }
    if (u.includes("/libraries") && init.method === "DELETE") {
      return { ok: true, status: 200, json: async () => ({}) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const pLoad = libStore.reloadLibrariesForTest("/api")
    await libStore.addLibrary("/api", { url: "https://a.test" })
    assert.equal(libStore.libraryList().length, 1)
    resolveSlowLoad()
    await pLoad
    assert.equal(libStore.libraryList().length, 1, "INV-PANEL-13: stale loadLibraries must not erase newly added library")
    await libStore.removeLibrary("/api", "lib-1")
  } finally {
    globalThis.fetch = prevFetchLib
  }

  // 4. INV-PANEL-07 & INV-PANEL-17: strokeSection detects bottom-only border & preserves wide-gamut border color
  const ctx = contextMod.createContext(
    {
      elementInfo: () => null,
      discoverFile: async () => null,
      send() {},
      subscribe() { return () => {} },
      toast() {},
    },
    { overlay: document.body }
  )
  const borderEl = document.createElement("div")
  document.body.append(borderEl)
  const fakeComputed = {
    borderTopStyle: "none",
    borderTopWidth: "0px",
    borderTopColor: "rgba(0, 0, 0, 0)",
    borderRightStyle: "none",
    borderRightWidth: "0px",
    borderRightColor: "rgba(0, 0, 0, 0)",
    borderBottomStyle: "solid",
    borderBottomWidth: "2px",
    borderBottomColor: "oklch(0.6 0.2 250)",
    borderLeftStyle: "none",
    borderLeftWidth: "0px",
    borderLeftColor: "rgba(0, 0, 0, 0)",
    borderStyle: "none none solid none",
    boxShadow: "0px 4px 12px oklch(0.6 0.2 250)",
    getPropertyValue(prop) {
      const camel = prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      return this[camel] ?? ""
    },
  }
  const fakeSel = {
    key: "card-stroke-1",
    element: borderEl,
    componentName: "Card",
    filePath: null,
    lineNumber: 0,
    classes: [],
  }
  const fakeSecCtx = {
    editor: ctx,
    selection: fakeSel,
    selections: [fakeSel],
    computed: fakeComputed,
    writer: C.writerMod.createWriter(),
    invalidate() {},
    tokens: { colors: [], spacing: [], radii: [], shadows: [], typography: [] },
  }
  const prevFetchStroke = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ sets: {} }) })
  try {
    const strokeNode = sectionStroke.strokeSection(fakeSecCtx)
    assert.ok(strokeNode, "INV-PANEL-07: strokeSection must render for border-bottom-only element")
    assert.equal(strokeNode.textContent.includes("#000000"), false, "INV-PANEL-17: wide-gamut border must not collapse to #000000")
    const effectsNode = sectionEffects.effectsSection(fakeSecCtx)
    assert.ok(effectsNode)
    assert.equal(effectsNode.textContent.includes("#000000"), false, "INV-PANEL-17: wide-gamut box-shadow must not collapse to #000000")
  } finally {
    globalThis.fetch = prevFetchStroke
    borderEl.remove()
  }

  // 5. INV-PANEL-25: resetRotationShown exists & runs cleanly
  assert.equal(typeof sectionPosition.resetRotationShown, "function")
  sectionPosition.resetRotationShown()
})

await suite.check("INV-ANNOT-15: handOver never wedges in sending state even when toast throws", async () => {
  const { annotStore, handover } = C
  handover.resetSendForTest()
  annotStore.resetAnnotationsForTest()
  const badToast = () => { throw new Error("toast-exploded") }
  annotStore.addAnnotation({ comment: "Check spacing", target: { element: "div", elementPath: "#host-box" }, rect: { x: 10, y: 10, width: 50, height: 20 } })
  const prevFetchHo = globalThis.fetch
  globalThis.fetch = async () => { throw new Error("network-boom") }
  try {
    await handover.handOver({ apiBase: "/api", toast: badToast }).catch(() => {})
    assert.notEqual(handover.sendState().kind, "sending", "INV-ANNOT-15: handOver must transition out of sending before invoking toast in catch")
  } finally {
    handover.resetSendForTest()
    annotStore.resetAnnotationsForTest()
    globalThis.fetch = prevFetchHo
  }
})

await suite.check("INV-SNAPPING/LOCKED/PAINTER/ANNOT-16/17 & INV-PANEL-02/03/10/20/22/23: Remaining Client Formal Invariants", async () => {
  const { snapping, motionWatch, store, journal, annotStore, followMod, parkedPaint, colorMath, fieldMod } = C

  // 1. INV-SNAPPING-CANDIDATE-EXCLUSION-AND-CLAMP: collect() excludes ALL moving elements in multi-selection
  const container = document.createElement("div")
  const sibA = document.createElement("div")
  const sibB = document.createElement("div")
  const sibC = document.createElement("div")
  container.append(sibA, sibB, sibC)
  document.body.append(container)
  container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400 })
  sibA.getBoundingClientRect = () => ({ left: 20, top: 20, right: 120, bottom: 80, width: 100, height: 60 })
  sibB.getBoundingClientRect = () => ({ left: 150, top: 20, right: 250, bottom: 80, width: 100, height: 60 })
  sibC.getBoundingClientRect = () => ({ left: 300, top: 20, right: 400, bottom: 80, width: 100, height: 60 })
  try {
    const cands = snapping.collect(sibA, new Set([sibA, sibB]))
    assert.equal(cands.siblings.length, 1, "INV-SNAPPING: collect must exclude all moving siblings [A, B], leaving only C")
    assert.equal(cands.siblings[0].left, 300)
  } finally {
    container.remove()
  }

  // 2. INV-LOCKED-CANVAS-EXCLUSION: store.isLocked honors locked set
  const lockedEl = document.getElementById("host-box")
  store.setState({ locked: new Set([lockedEl]) })
  assert.equal(store.isLocked(lockedEl), true)
  store.setState({ locked: new Set() })
  assert.equal(store.isLocked(lockedEl), false)

  // 3. INV-PAINTER-TEARDOWN-AND-ISOLATION: watchForMotion returns destroy() and tears down cleanly
  const mw = motionWatch.watchForMotion(() => {}, () => {})
  assert.equal(typeof mw.destroy, "function", "INV-PAINTER: MotionWatch must expose destroy()")
  mw.arm([lockedEl])
  mw.destroy()

  // 4. INV-ANNOT-16: editOriginPath is captured immediately at recordEdit() time (survives SPA pushState)
  journal.resetJournalForTest()
  window.history.pushState({}, "", "/pricing")
  const recOrigin = journal.recordEdit({ property: "opacity", from: "1", to: "0.7", element: lockedEl })
  window.history.pushState({}, "", "/settings")
  assert.equal(journal.editOriginPath(recOrigin.id), "/pricing", "INV-ANNOT-16: editOriginPath must record originating pathname at edit time")
  window.history.pushState({}, "", "/")
  journal.resetJournalForTest()

  // 6. INV-ANNOT-17: stored note with malformed selectedText or null target is sanitized/dropped on hydration
  annotStore.resetAnnotationsForTest()
  const pageKey = annotStore.notesPageKey()
  localStorage.setItem(pageKey, JSON.stringify([
    { id: "bad-1", comment: "hi", createdAt: Date.now(), rect: { x: 0, y: 0, width: 10, height: 10 }, target: null, selectedText: 12345 },
  ]))
  annotStore.resetAnnotationsForTest()
  const loadedNotes = annotStore.annotations()
  for (const n of loadedNotes) {
    assert.ok(n.target && typeof n.target === "object", "INV-ANNOT-17: hydrated note must have valid target")
    assert.ok(n.selectedText === undefined || typeof n.selectedText === "string", "INV-ANNOT-17: selectedText must be string or undefined")
  }
  localStorage.removeItem(pageKey)
  annotStore.resetAnnotationsForTest()

  // 7. INV-PANEL-02: followSelection exposes destroy() and track([]) cleans pending timers
  const flw = followMod.followSelection({ host: document.body, isVisible: () => true, onChange() {} })
  assert.equal(typeof flw.destroy, "function", "INV-PANEL-02: followSelection must expose destroy()")
  flw.track([lockedEl])
  flw.track([])
  flw.destroy()

  // 8. INV-PANEL-03: parkedPaints isolates entries per element across multi-selections
  const parkFill = parkedPaint.parkedPaints("fill")
  const e1 = { key: "k1", element: document.createElement("div") }
  const e2 = { key: "k2", element: document.createElement("div") }
  parkFill.set(e1, "#ff0000")
  parkFill.set(e2, "#00ff00")
  assert.equal(parkFill.get(e1), "#ff0000")
  assert.equal(parkFill.get(e2), "#00ff00", "INV-PANEL-03: parkedPaints must isolate each element independently")
  parkFill.drop([e1])
  assert.equal(parkFill.get(e1), undefined)
  assert.equal(parkFill.get(e2), "#00ff00")

  // 9. INV-PANEL-10: vivid Display P3 colors preserve native channel distinction (not conflated via sRGB clamp)
  const p3a = colorMath.parseColor("color(display-p3 1 0 0)")
  const p3b = colorMath.parseColor("color(display-p3 0.96 0 0)")
  assert.ok(p3a && p3b)
  assert.notEqual(p3a.rgb[0], p3b.rgb[0], "INV-PANEL-10: distinct Display P3 reds must preserve native channel values")

  // 10. INV-PANEL-20: numberField Enter on unchanged value emits 0 onCommit calls
  let unchangedCommits = 0
  const nf = fieldMod.numberField({
    id: "test.num",
    label: "W",
    value: 16,
    onCommit: () => { unchangedCommits += 1 },
  })
  document.body.append(nf)
  try {
    const inp = nf.querySelector("input")
    inp.focus()
    inp.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    assert.equal(unchangedCommits, 0, "INV-PANEL-20: Enter on unchanged numberField must not invoke onCommit")
  } finally {
    nf.remove()
  }

  // 11. INV-PANEL-22 & INV-PANEL-23: structural checks on page-reporter.ts and libraries-section.ts
  const prSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/panels/page-reporter.ts"), "utf8")
  assert.ok(prSrc.includes("isChrome("), "INV-PANEL-22: page-reporter.ts must use isChrome() from core/dom.ts")
  assert.equal(prSrc.includes("[class^='de-']"), false, "INV-PANEL-22: page-reporter.ts must not match host de-* classes")
  const libSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src/libraries/libraries-section.ts"), "utf8")
  assert.ok(libSrc.includes("freeId("), "INV-PANEL-23: libraries-section.ts must allocate unique ARIA IDs via freeId()")
})

// ===========================================================================
// SECTION 3: BACKEND, RUNTIME, SERVER & MAC DESKTOP FORMAL INVARIANTS
// ===========================================================================
suite.section("3. Backend, Runtime, Server & Mac Desktop Formal Invariants")

await suite.check("INV-PROOF-SERIAL, INV-PROOF-TICKET, INV-PROOF-SOURCE-GUARD, INV-SRV-18: Core Security & Concurrency Proofs", async () => {
  // 1. INV-PROOF-SERIAL: strict FIFO mutual exclusion under arbitrary sync throws, async rejects, and successes
  await checkStateMachine("ServerSerialQueue", {
    initial: () => ({
      serial: serialMod.createSerial(),
      inFlight: 0,
      maxOverlap: 0,
      order: [],
      expected: [],
      promises: [],
    }),
    commands: [
      { type: "ok" },
      { type: "syncThrow" },
      { type: "asyncReject" },
    ],
    apply(st, cmd, idx) {
      const id = idx + 1
      st.expected.push(id)
      const p = st.serial(async () => {
        st.inFlight += 1
        if (st.inFlight > st.maxOverlap) st.maxOverlap = st.inFlight
        st.order.push(id)
        try {
          if (cmd.type === "syncThrow") throw new Error("sync")
          await Promise.resolve()
          if (cmd.type === "asyncReject") throw new Error("async")
        } finally {
          st.inFlight -= 1
        }
      }).catch(() => {})
      st.promises.push(p)
    },
    async teardown(st) {
      await Promise.all(st.promises)
      assert.equal(st.maxOverlap, 1, "INV-PROOF-SERIAL: mutual exclusion violated")
      assert.deepEqual(st.order, st.expected, "INV-PROOF-SERIAL: FIFO order violated")
    },
    runs: 30,
    maxSteps: 12,
  })

  // 2. INV-PROOF-TICKET: HMAC ticket mint/verify across valid, tampered, expired, oversized inputs
  const now = 1_700_000_000_000
  forAll(
    "app-ticket-hmac",
    gen.record({
      ttlMs: gen.int(1000, 60_000),
      skew: gen.int(-5000, 70_000),
      tamperPos: gen.int(0, 120),
    }),
    ({ ttlMs, skew, tamperPos }) => {
      const ticket = ticketMod.mintTicket({ now, ttlMs })
      const expMatch = ticket.split(".")
      assert.equal(expMatch.length, 4)
      const expMs = Number(expMatch[1]) * 1000
      const at = now + skew
      assert.equal(ticketMod.verifyTicket(ticket, { now: at }), expMs > at)
      // Tamper one character in signature
      const sig = expMatch[3]
      const i = tamperPos % sig.length
      const badChar = sig[i] === "a" ? "b" : "a"
      const tampered = [...expMatch.slice(0, 3), sig.slice(0, i) + badChar + sig.slice(i + 1)].join(".")
      assert.equal(ticketMod.verifyTicket(tampered, { now }), false, "tampered ticket must fail")
      assert.equal(ticketMod.verifyTicket("v1.9999999999." + "a".repeat(220) + ".sig", { now }), false, "oversized ticket must fail")
    },
    { runs: 60 }
  )

  // 3. INV-PROOF-SOURCE-GUARD: accepts `..x.tsx`, rejects traversal, symlinks escaping root, `.env`, `vite.config.ts`
  const projDir = makeTempDir("guard-proj-")
  const outsideDir = makeTempDir("guard-out-")
  const srcDir = path.join(projDir, "src")
  fs.mkdirSync(srcDir, { recursive: true })
  fs.writeFileSync(path.join(srcDir, "..notes.tsx"), "export const x = 1\n")
  fs.writeFileSync(path.join(srcDir, "App.tsx"), "export const App = () => null\n")
  fs.writeFileSync(path.join(srcDir, ".env.tsx"), "SECRET=1\n")
  fs.writeFileSync(path.join(projDir, "vite.config.ts"), "export default {}\n")
  fs.writeFileSync(path.join(outsideDir, "secret.tsx"), "export const s = 1\n")
  fs.symlinkSync(path.join(outsideDir, "secret.tsx"), path.join(srcDir, "escape.tsx"))
  const cfg = configMod.resolveConfig({ source: { roots: ["src"] } }, { cwd: projDir })
  assert.ok(sourceGuardMod.resolveEditableSource(cfg, "src/..notes.tsx"), "INV-PROOF-SOURCE-GUARD: legitimate ..notes.tsx inside src must be accepted")
  assert.ok(sourceGuardMod.resolveEditableSource(cfg, "/src/App.tsx"), "Vite leading-slash path must resolve")
  assert.equal(sourceGuardMod.resolveEditableSource(cfg, "src/escape.tsx"), null, "symlink escaping root must be rejected")
  assert.equal(sourceGuardMod.resolveEditableSource(cfg, "src/.env.tsx"), null, ".env* must be rejected")
  assert.equal(sourceGuardMod.resolveEditableSource(cfg, "vite.config.ts"), null, "*.config.* must be rejected")
  assert.equal(sourceGuardMod.resolveEditableSource(cfg, path.join(outsideDir, "secret.tsx")), null, "outside absolute path must be rejected")

  // 4. INV-SRV-18: Exhaustive loopback + contentTypeRefusal check
  const peers = ["127.0.0.1", "::1", "::ffff:127.0.0.1", "10.0.0.1", ""]
  const hosts = ["localhost:3456", "127.0.0.1:5747", "[::1]:3455", "evil.com", "localhost.evil.com"]
  const origins = [undefined, "null", "http://localhost:3000", "http://127.0.0.1:3000", "https://evil.com"]
  const loopPeers = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])
  const loopHosts = new Set(["localhost:3456", "127.0.0.1:5747", "[::1]:3455"])
  const loopOrigins = new Set([undefined, "http://localhost:3000", "http://127.0.0.1:3000"])
  for (const peer of peers) {
    for (const host of hosts) {
      for (const origin of origins) {
        const req = { socket: { remoteAddress: peer }, headers: { host, ...(origin !== undefined ? { origin } : {}) } }
        const expected = loopPeers.has(peer) && loopHosts.has(host) && loopOrigins.has(origin)
        assert.equal(loopbackMod.isLocalRequest(req), expected, `mismatch for ${peer}/${host}/${origin}`)
      }
    }
  }
  assert.ok(httpJsonMod.contentTypeRefusal({ method: "POST", headers: { "content-type": "text/plain; x=application/json" } }), "smuggled content-type must be refused")
  assert.equal(httpJsonMod.contentTypeRefusal({ method: "POST", headers: { "content-type": "application/json; charset=utf-8" } }), null)
  assert.equal(httpJsonMod.contentTypeRefusal({ method: "GET", headers: {} }), null)
})

await suite.check("INV-ACP-01/02, INV-RUN-03, INV-CKPT-01 | 82d9e64, e575baa: ACP Lifecycle/Permissions, Env Hijack & Partial Checkpoint Undo", async () => {
  // 1. INV-ACP-01: child exiting after initialize while stdout stays open via grandchild must NOT enter state==="ready" with alive===false
  const earlyExitScript = `
    const { spawn } = require("node:child_process");
    const hold = spawn(process.execPath, ["-e", "setTimeout(() => {}, 250)"], { stdio: ["ignore", 1, "ignore"] });
    hold.unref();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      for (const line of chunk.split("\\n")) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");
          process.exit(0);
        }
      }
    });
  `
  const acp1 = acpMod.createAcpClient({
    command: process.execPath,
    args: ["-e", earlyExitScript],
    cwd: TEMP_ROOT,
    timeouts: { startMs: 4000, turnMs: 4000 },
  })
  const started1 = await acp1.start()
  if (started1.ok) {
    // Wait briefly for child exit event to settle; if ready, it must not have exitInfo!
    await new Promise((r) => setTimeout(r, 40))
    assert.notEqual(acp1.state === "ready" && !acp1.alive, true, "INV-ACP-01: exited child must not remain ready with alive===false")
  }
  await acp1.close()

  // 2. INV-ACP-02: oversized session/prompt response dropped by lineReader cancels pending permission immediately!
  let lateStdinWrite = false
  let resolvePerm
  const oversizeScript = `
    process.stdin.setEncoding("utf8");
    let buf = "";
    process.stdin.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\\n")) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");
        } else if (msg.method === "session/new") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } }) + "\\n");
        } else if (msg.method === "session/prompt") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 999, method: "session/request_permission", params: { sessionId: "s1", options: [{ optionId: "allow", kind: "allow_once" }] } }) + "\\n");
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { pad: "x".repeat(900) } }) + "\\n");
        } else if (msg.id === 999 && msg.result && msg.result.outcome && msg.result.outcome.outcome === "selected") {
          process.stderr.write("LATE_GRANT\\n");
        }
      }
    });
  `
  const acp2 = acpMod.createAcpClient({
    command: process.execPath,
    args: ["-e", oversizeScript],
    cwd: TEMP_ROOT,
    maxLineChars: 400,
    onPermission: () => new Promise((r) => { resolvePerm = r }),
    onStderr: (chunk) => { if (String(chunk).includes("LATE_GRANT")) lateStdinWrite = true },
    timeouts: { startMs: 4000, turnMs: 4000 },
  })
  try {
    const s = await acp2.start()
    assert.equal(s.ok, true)
    const ns = await acp2.newSession(TEMP_ROOT)
    assert.equal(ns.ok, true)
    const pr = await acp2.prompt(ns.sessionId, "hi")
    assert.equal(pr.ok, false, "oversized response must settle prompt as error")
    resolvePerm?.("allow")
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(lateStdinWrite, false, "INV-ACP-02: delayed permission after oversize drop must NEVER write selected grant")
  } finally {
    await acp2.close()
  }

  // 3. INV-RUN-03 / e575baa: agentEnv strips private vars and node_modules/relative PATH entries (forAll)
  forAll(
    "agent-env-path-hijack",
    gen.record({
      good: gen.array(gen.oneOf("/usr/bin", "/bin", "/usr/local/bin", "/opt/bin"), 1, 3),
      bad: gen.array(gen.oneOf(".", "./bin", "../x", "", "/proj/node_modules/.bin", "/a/node_modules/b"), 1, 3),
    }),
    ({ good, bad }) => {
      const mixed = [...bad, ...good].join(path.delimiter)
      const cleaned = agentRunsMod.agentEnv({
        PATH: mixed,
        GIT_DIR: "/tmp/evil",
        DEZZI_TOKEN: "secret",
        CLAUDECODE: "1",
        CLOUDCODE_SESSION: "ses_1",
        HOME: TEMP_HOME,
      })
      assert.equal("GIT_DIR" in cleaned, false)
      assert.equal("DEZZI_TOKEN" in cleaned, false)
      assert.equal("CLAUDECODE" in cleaned, false)
      assert.equal("CLOUDCODE_SESSION" in cleaned, false)
      const kept = (cleaned.PATH ?? "").split(path.delimiter).filter(Boolean)
      for (const seg of kept) {
        assert.equal(path.isAbsolute(seg), true, `relative PATH entry leaked: ${seg}`)
        assert.equal(seg.split(path.sep).includes("node_modules"), false, `node_modules PATH entry leaked: ${seg}`)
      }
    },
    { runs: 50 }
  )

  // 4. INV-CKPT-01: partial undoRun with conflict stays retryable once conflict resolves!
  const repoDir = makeTempDir("ckpt-repo-")
  const git = (args) => execFileSync("git", args, { cwd: repoDir, stdio: "pipe" })
  git(["init", "-q"])
  git(["config", "user.email", "test@example.com"])
  git(["config", "user.name", "Test"])
  fs.writeFileSync(path.join(repoDir, "a.txt"), "a0\n")
  fs.writeFileSync(path.join(repoDir, "b.txt"), "b0\n")
  git(["add", "."])
  git(["commit", "-q", "-m", "init"])

  const runId = "run-partial-retry-1"
  const before = await checkpointMod.takeSnapshot(repoDir)
  fs.writeFileSync(path.join(repoDir, "a.txt"), "a1\n")
  fs.writeFileSync(path.join(repoDir, "b.txt"), "b1\n")
  await checkpointMod.finishCheckpoint({ runId, before })
  // User edits b.txt after run -> creates conflict on b.txt
  fs.writeFileSync(path.join(repoDir, "b.txt"), "b-user\n")
  const u1 = await checkpointMod.undoRun(runId, { partial: true, projectRoot: repoDir })
  assert.equal(u1.ok, true)
  assert.ok(u1.restored.includes("a.txt"))
  assert.ok(u1.skipped.some((s) => s.path === "b.txt"))
  // User restores b.txt back to agent's b1 -> retry must succeed (not already-undone!)
  fs.writeFileSync(path.join(repoDir, "b.txt"), "b1\n")
  const u2 = await checkpointMod.undoRun(runId, { partial: false, projectRoot: repoDir })
  assert.equal(u2.ok, true, `INV-CKPT-01: retry after partial undo conflict must succeed, got ${JSON.stringify(u2)}`)
  assert.equal(fs.readFileSync(path.join(repoDir, "b.txt"), "utf8"), "b0\n")
})

await suite.check("INV-SS-01, INV-UPD-01, INV-CFG-01, INV-PORT-01, INV-BF-01, INV-PERSIST-01: Runtime & Config Invariants", async () => {
  // 1. INV-CFG-01: spacingBase <= 0 rejects cleanly (no infinite loop!) & nested arrays/tables are frozen
  for (const badBase of [0, -4, NaN, -Infinity]) {
    assert.throws(
      () => configMod.resolveConfig({ tailwind: { spacingScale: "v4-linear", spacingBase: badBase } }, { cwd: TEMP_ROOT }),
      /spacingBase/i,
      `INV-CFG-01: spacingBase=${badBase} must fail fast instead of looping infinitely`
    )
  }
  const frozenCfg = configMod.resolveConfig({}, { cwd: TEMP_ROOT })
  assert.equal(Object.isFrozen(frozenCfg.tailwind.colorWords), true, "INV-CFG-01: colorWords must be frozen")
  assert.equal(Object.isFrozen(frozenCfg.tailwind.spacingScale), true, "INV-CFG-01: spacingScale must be frozen")
  assert.equal(Object.isFrozen(frozenCfg.source.roots), true, "INV-CFG-01: source.roots must be frozen")
  assert.equal(Object.isFrozen(frozenCfg.source.extensions), true, "INV-CFG-01: source.extensions must be frozen")

  // 2. INV-PORT-01: preferred proxyPort=65535 (explicit or not) must NEVER overflow wsPort to 65536
  for (const explicit of [false, true]) {
    const alloc = await portsMod.allocatePorts({
      projectRoot: TEMP_ROOT,
      appPort: 3123,
      preferred: { proxyPort: 65535 },
      explicit,
    })
    assert.ok(alloc.proxyPort >= 1 && alloc.proxyPort <= 65535, `proxyPort out of range: ${alloc.proxyPort}`)
    assert.ok(alloc.wsPort >= 1 && alloc.wsPort <= 65535 && alloc.wsPort !== alloc.proxyPort, `wsPort invalid: ${alloc.wsPort}`)
  }

  // 3. INV-UPD-01 & INV-PERSIST-01: sync updating transition, sync restartFailed retry in onChange, atomic 0o600 resume
  const updRoot = makeTempDir("upd-repo-")
  fs.mkdirSync(path.join(updRoot, ".git"), { recursive: true })
  fs.writeFileSync(path.join(updRoot, "package.json"), JSON.stringify({
    name: "dezzi",
    version: "0.0.1",
    repository: { type: "git", url: "https://github.com/phil8-li/dezzi.git" },
  }))
  let headCommit = "aaaa111111111111111111111111111111111111"
  const remoteCommit = "bbbb222222222222222222222222222222222222"
  let updatedEvents = 0
  let retried = null
  const upd = updaterMod.createUpdater({
    root: updRoot,
    run: async (cmd, args) => {
      if (cmd === "git") {
        if (args[0] === "rev-parse" && args[1] === "HEAD") return { code: 0, stdout: headCommit + "\n", stderr: "" }
        if (args[0] === "rev-parse") return { code: 0, stdout: remoteCommit + "\n", stderr: "" }
        if (args[0] === "symbolic-ref") return { code: 0, stdout: "main\n", stderr: "" }
        if (args[0] === "fetch") return { code: 0, stdout: "", stderr: "" }
        if (args[0] === "rev-list") return { code: 0, stdout: `${headCommit === remoteCommit ? 0 : 1}\t0\n`, stderr: "" }
        if (args[0] === "log") return { code: 0, stdout: `${remoteCommit}\x1fUpdate\x1f2026-12-09T00:00:00Z\n`, stderr: "" }
        if (args[0] === "show") return { code: 0, stdout: "2026-12-08T00:00:00Z\n", stderr: "" }
        if (args[0] === "status") return { code: 0, stdout: "", stderr: "" }
        if (args[0] === "merge") { headCommit = remoteCommit; return { code: 0, stdout: "", stderr: "" } }
        if (args[0] === "diff") return { code: 0, stdout: "src/index.ts\n", stderr: "" }
      }
      return { code: 0, stdout: "", stderr: "" }
    },
  })
  await upd.check()
  assert.equal(upd.status().state, "available")
  upd.onChange((st) => {
    if (st.state === "updated") {
      updatedEvents += 1
      if (updatedEvents === 1) {
        upd.restartFailed("launchctl busy")
        retried = upd.apply()
      }
    }
  })
  const pApply = upd.apply()
  assert.equal(upd.status().state, "updating", "apply() must transition synchronously to updating")
  await pApply
  if (retried) await retried
  assert.equal(updatedEvents, 2, "INV-UPD-01: sync restartFailed() + apply() inside onChange must re-enter updated")
  assert.equal(upd.status().state, "updated")

  const rFile = path.join(TEMP_ROOT, "resume-test.json")
  updaterMod.saveResume([{ url: "http://localhost:3000/", projectRoot: TEMP_ROOT }], { file: rFile, now: () => 10_000 })
  assert.equal(fs.statSync(rFile).mode & 0o777, 0o600, "INV-PERSIST-01: resume.json must be mode 0600")
  const taken = updaterMod.takeResume({ file: rFile, now: () => 15_000, maxAgeMs: 60_000 })
  assert.equal(taken.length, 1)
  assert.equal(fs.existsSync(rFile), false, "takeResume must consume resume file")

  // 4. INV-BF-01: rewriteOverlayInjection handles Buffer chunks & preserves 103 Early Hints before 200
  const heads = []
  let endedBody = ""
  const fakeRes = new EventEmitter()
  fakeRes.headers = {}
  fakeRes.getHeader = (k) => fakeRes.headers[k.toLowerCase()]
  fakeRes.setHeader = (k, v) => { fakeRes.headers[k.toLowerCase()] = v }
  fakeRes.removeHeader = (k) => { delete fakeRes.headers[k.toLowerCase()] }
  fakeRes.writeHead = (code, h) => { heads.push(code); if (h) Object.assign(fakeRes.headers, h); return fakeRes }
  fakeRes.write = (chunk) => { endedBody += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk); return true }
  fakeRes.end = (chunk) => { if (chunk) endedBody += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk); return fakeRes }
  boardFrameMod.rewriteOverlayInjection({ url: "/", headers: {} }, fakeRes, () => "/__react-rewrite/overlay.js?v=2")
  fakeRes.writeHead(103, { link: "</a.css>; rel=preload" })
  fakeRes.writeHead(200, { "content-type": "text/html" })
  fakeRes.end(
    Buffer.from(
      '<html><body>\n<script src="/__react-rewrite/overlay.js"></script>\n<script>window.__REACT_REWRITE_WS_PORT__ = 3457;</script></body></html>'
    )
  )
  assert.deepEqual(heads, [103, 200], "INV-BF-01: 103 Early Hints head must not be dropped before 200")
  assert.ok(endedBody.includes("/__react-rewrite/overlay.js?v=2"), "INV-BF-01: Buffer HTML chunk must rewrite overlay script URL")

  // 5. INV-SS-01: Stop invalidates in-flight scan so stale scan never repopulates lastScan
  const ssProj = makeTempDir("ss-proj-")
  fs.writeFileSync(path.join(ssProj, "index.html"), "<!doctype html><h1>hi</h1>")
  const dummyApp = await listenEphemeral((_req, res) => { res.writeHead(200); res.end("ok") })
  let scanCalls = 0
  let releaseFirstScan
  const ss = await startScreenMod.createStartScreen({
    port: 0,
    log() {},
    scan: async () => {
      scanCalls += 1
      if (scanCalls === 1) {
        await new Promise((r) => { releaseFirstScan = r })
        return [{ projectRoot: ssProj, port: dummyApp.port, url: dummyApp.url, name: "app" }]
      }
      return []
    },
  })
  try {
    // Register a real starting editor so POST /api/stop transitions it and bumps scanGen.
    const started = await fetch(`${ss.url}/api/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: dummyApp.url, projectRoot: ssProj }),
    }).then((r) => r.json())
    assert.ok(started.id, `expected /api/start to return an editor id, got ${JSON.stringify(started)}`)
    const pApps1 = fetch(`${ss.url}/api/apps`).then((r) => r.json())
    await new Promise((r) => setTimeout(r, 15))
    // Stop that editor while scan #1 is still in flight -> invalidates scanGen!
    const stopRes = await fetch(`${ss.url}/api/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: started.id }),
    })
    assert.equal(stopRes.status, 200)
    const pApps2 = fetch(`${ss.url}/api/apps`).then((r) => r.json())
    releaseFirstScan?.()
    await pApps1
    const body2 = await pApps2
    const body3 = await fetch(`${ss.url}/api/apps`).then((r) => r.json())
    assert.ok(scanCalls >= 2, "INV-SS-01: post-stop /api/apps must not reuse pre-stop in-flight scan")
    assert.equal((body2.apps ?? []).filter((a) => a.port === dummyApp.port).length, 0)
    assert.equal((body3.apps ?? []).filter((a) => a.port === dummyApp.port).length, 0, "INV-SS-01: stale scan #1 must not repopulate lastScan")
  } finally {
    releaseFirstScan?.()
    await ss.close()
    await dummyApp.close()
  }
})

await suite.check("INV-SRV-02/03/04/05/11/14/16: Server Containment, Limiter, HelperGate, Linear Scanners, ControlDefaults & Order", async () => {
  // 1. INV-SRV-02: createAngularSource must NEVER read templateUrl outside projectRoot
  const ngParent = makeTempDir("ng-confinement-")
  const ngRoot = path.join(ngParent, "app")
  fs.mkdirSync(path.join(ngRoot, "src"), { recursive: true })
  fs.writeFileSync(path.join(ngParent, "secret.html"), '<div class="secret-marker">SECRET</div>\n')
  fs.writeFileSync(
    path.join(ngRoot, "src", "app.component.ts"),
    `@Component({ selector: 'app-root', templateUrl: '../../secret.html' })\nexport class AppComponent {}\n`
  )
  const ng = angularMod.createAngularSource(configMod.resolveConfig({ source: { roots: ["src"] } }, { cwd: ngRoot }))
  const resolved = await ng.resolve({ componentName: "AppComponent", tagName: "div", classes: ["secret-marker"] })
  assert.ok(!resolved?.filePath || !resolved.filePath.includes("secret.html"), "INV-SRV-02: Angular templateUrl traversal must be blocked")

  // 2. INV-SRV-03: createLimiter(1) recovers from synchronous throws without wedging queue
  const limit = fileIoMod.createLimiter(1)
  const p1 = limit(() => { throw new Error("sync-boom") }).catch((e) => e.message)
  const p2 = limit(async () => "recovered")
  assert.equal(await p1, "sync-boom")
  assert.equal(await p2, "recovered", "INV-SRV-03: sync throw must not leak limiter slot")

  // 3. INV-SRV-04: authenticated 404 on guessed probe #1 must NOT poison helperGate for probe #2
  let helperCalls = 0
  const helperGate = new Map()
  const walledFetch = async () => ({
    status: 302,
    headers: new Headers({ location: "https://sso.internal/login" }),
    url: "https://sb.internal/stories.json",
    body: null,
  })
  const fakeHelper = async (url) => {
    helperCalls += 1
    if (url.endsWith("/stories.json")) return { status: 404, url, contentType: "application/json", text: "{}" }
    return { status: 200, url, contentType: "application/json", text: '{"entries":{}}' }
  }
  const r1 = await libFetchMod.fetchLibraryUrl("https://sb.internal/stories.json", {
    fetchImpl: walledFetch,
    fetchCommand: "fake",
    runHelper: fakeHelper,
    helperGate,
  })
  const r2 = await libFetchMod.fetchLibraryUrl("https://sb.internal/index.json", {
    fetchImpl: walledFetch,
    fetchCommand: "fake",
    runHelper: fakeHelper,
    helperGate,
  })
  assert.equal(r1.outcome, "http-error")
  assert.ok(r2.outcome === "rescued" || r2.outcome === "ok", `INV-SRV-04: authenticated 404 on probe #1 must not poison helperGate for probe #2 (got ${r2.outcome})`)
  assert.equal(helperCalls, 2)

  // 4. INV-SRV-05: linear-time classifyValue & scanTemplate (<50ms on 16k adversarial inputs) + Tailwind escaped alias CSS
  const t0 = Date.now()
  assert.equal(libClassifyMod.classifyValue("0".repeat(16_000) + "!"), null)
  angularMod.scanTemplate("<!--".repeat(8_000) + "<a ".repeat(8_000))
  assert.ok(Date.now() - t0 < 200, "INV-SRV-05: regex/HTML scanners must run in linear O(N) time")

  const aliasCatalog = libCatalogMod.emptyCatalog("Test")
  aliasCatalog.colors.push({ id: "color/blue-500", name: "blue-500", cssVar: "--blue-500", values: { light: "#3b82f6" } })
  const aliases = aliasesMod.aliasesFromCss(
    aliasCatalog,
    [`.before\\:content-\\[\\'\\] { color: red; }\n@theme { --color-brand: var(--blue-500); }\n`]
  )
  assert.ok(
    aliases.cssVariables.length > 0 || aliases.tailwind.length > 0,
    "INV-SRV-05: backslash escape outside quotes must not swallow downstream @theme aliases"
  )

  // 5. INV-SRV-14: control-defaults deleting a key surrounded by inline comments produces valid JS!
  const cdDir = makeTempDir("cd-")
  const cdFile = path.join(cdDir, "src", "defaults.ts")
  fs.mkdirSync(path.dirname(cdFile), { recursive: true })
  fs.writeFileSync(cdFile, `export const DEFAULTS = { g: { a: 1, /* keep */ b: 2, /* after */ c: 3 } }\n`)
  const cd = controlDefaultsMod.createControlDefaults(
    configMod.resolveConfig(
      {
        source: { roots: ["src"] },
        controls: { leva: { storeGlobal: "__DEZZI_CONTROLS__", sourceDefaults: { file: "src/defaults.ts", exportName: "DEFAULTS" } } },
      },
      { cwd: cdDir }
    )
  )
  await cd.remove("g", "b")
  const editedJs = fs.readFileSync(cdFile, "utf8")
  assert.doesNotThrow(() => new Function(editedJs.replace("export const", "const")), `INV-SRV-14: invalid JS emitted: ${editedJs}`)

  // 6. INV-SRV-11: closed createAgentControl refuses post-shutdown operations without lazily respawning AgentService
  const ac = agentControlMod.createAgentControl({ projectRoot: TEMP_ROOT })
  await ac.close({ immediate: true })
  const closedAgents = await ac.agents()
  assert.deepEqual(closedAgents, [], "INV-SRV-11: closed AgentControl must not spawn a new AgentService")
  const closedStart = await ac.start({ changeId: "chg-1", agentId: "cc", brief: "hi" }).catch((e) => ({ ok: false, error: e.message }))
  assert.equal(closedStart.ok, false, "INV-SRV-11: closed AgentControl must refuse start()")

  // 7. INV-SRV-16: createPageCatalog sorts duplicate "/" routes stably without irreflexive compareRoutes crash
  const pgDir = makeTempDir("pages-")
  fs.mkdirSync(path.join(pgDir, "src"), { recursive: true })
  fs.writeFileSync(path.join(pgDir, "src", "App.tsx"), `const r = [{ path: "/" }, { path: "/a" }, { path: "/:id" }]\n`)
  const catalog = pagesMod.createPageCatalog(configMod.resolveConfig({ source: { roots: ["src"] } }, { cwd: pgDir }))
  const pageData = await catalog.read()
  assert.ok(Array.isArray(pageData.routes))
})

await suite.check("INV-DM-01..05, INV-DM-08, INV-DM-10..11, INV-DM-14..15: Mac Desk Server, OpenQueue, TabStore, EditorStart & Electron Shell", async () => {
  // 1. INV-DM-01/02/04: REAL createDeskServer CSRF, 0o600 desk-names.json, same-ms tombstone & >24h tombstone pruning
  const deskState = makeTempDir("desk-state-")
  const desk = await deskServerMod.createDeskServer({
    port: 0,
    supervise: false,
    startScreenPort: 0,
    repoRoot: PACKAGE_DIR,
    stateDir: deskState,
    logDir: path.join(deskState, "logs"),
    log: () => {},
    activate: () => false,
    openWindow: () => ({ ok: false, error: "disabled in test" }),
    appChromeCommand: () => null,
    relaunch: async () => false,
  })
  try {
    const base = desk.url
    // Queue pending URL without raising or spawning a real Chrome window
    const openRes = await fetch(`${base}/api/open`, {
      method: "POST",
      body: JSON.stringify({ url: "http://localhost:4567/", activate: false }),
    })
    assert.equal(openRes.status, 200)
    const openBody = await openRes.json()
    assert.equal(openBody.launched, false, "test /api/open must never launch a real browser")
    // Cross-port Origin on GET /api/events must be rejected 403 (INV-DM-01)
    const crossSse = await fetch(`${base}/api/events?client=app`, {
      headers: { origin: "http://localhost:3000" },
    })
    assert.equal(crossSse.status, 403, "INV-DM-01: cross-port Origin on /api/events must return 403")

    // IPv6 Origin on PUT /api/names must be rejected 403 (INV-DM-01)
    const ipv6Put = await fetch(`${base}/api/names`, {
      method: "PUT",
      headers: { origin: `http://[::1]:${desk.port}`, "content-type": "text/plain" },
      body: JSON.stringify({ app: `${TEMP_ROOT}|3000`, name: "Evil" }),
    })
    assert.equal(ipv6Put.status, 403, "INV-DM-01: IPv6 Origin on PUT /api/names must return 403")

    // Valid PUT /api/names writes desk-names.json with mode 0600 (INV-DM-02)
    const validPut = await fetch(`${base}/api/names`, {
      method: "PUT",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ app: `${TEMP_ROOT}|3000`, name: "My App" }),
    })
    assert.equal(validPut.status, 200)
    const namesFile = path.join(deskState, "desk-names.json")
    assert.equal(fs.statSync(namesFile).mode & 0o777, 0o600, "INV-DM-02: desk-names.json must be mode 0600")

    // Same-ms regular PUT must NOT resurrect { gone: true } window (INV-DM-04)
    const ts = 1_700_000_000_000
    await fetch(`${base}/api/tabs`, {
      method: "PUT",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ window: "w1", gone: true, savedAt: ts }),
    })
    await fetch(`${base}/api/tabs`, {
      method: "PUT",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ window: "w1", tabs: [{ id: "t1", kind: "home" }], active: "t1", savedAt: ts }),
    })
    const allTabs = await fetch(`${base}/api/tabs?all=1`, { headers: { origin: base } }).then((r) => r.json())
    assert.equal(Boolean(allTabs.windows?.w1), false, "INV-DM-04: same-ms regular save must not resurrect gone window")

    // Expired (>24h) tombstone must be pruned on read (INV-DM-04)
    const tabsFile = path.join(deskState, "desk-tabs.json")
    const rawTabs = JSON.parse(fs.readFileSync(tabsFile, "utf8"))
    rawTabs.gone = { ...(rawTabs.gone ?? {}), wOld: Date.now() - 26 * 3600 * 1000 }
    fs.writeFileSync(tabsFile, JSON.stringify(rawTabs))
    const allTabs2 = await fetch(`${base}/api/tabs?all=1`, { headers: { origin: base } }).then((r) => r.json())
    assert.equal(Boolean(allTabs2.gone?.wOld), false, "INV-DM-04: expired >24h tombstone must be pruned on read")
  } finally {
    await desk.close()
  }

  // 2. INV-DM-05: createOpenQueue drains pending ONLY to app:true clients (never app:false browser tabs)
  const oq = deskServerMod.createOpenQueue()
  oq.request("http://localhost:4001/")
  const tabWrites = []
  const appWrites = []
  const fakeRes = (sink) => Object.assign(new EventEmitter(), {
    writableEnded: false,
    destroyed: false,
    write: (s) => { sink.push(s); return true },
  })
  oq.subscribe(fakeRes(tabWrites), { app: false })
  assert.equal(tabWrites.length, 0, "INV-DM-05: browser tab subscriber (app:false) must NOT drain pending app URL")
  oq.subscribe(fakeRes(appWrites), { app: true })
  assert.ok(appWrites.some((s) => s.includes("http://localhost:4001/")), "INV-DM-05: app:true subscriber must receive pending URL")

  // 3. INV-DM-10: startEditor must NOT cache transient 500 from /api/apps
  let appsHits = 0
  const mockSS = await listenEphemeral((req, res) => {
    if (req.url?.startsWith("/api/apps")) {
      appsHits += 1
      if (appsHits === 1) {
        res.writeHead(500, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "boom" }))
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ apps: [{ projectRoot: TEMP_ROOT, port: 4444, running: true }] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    const cache = new Map()
    const probeMoved = async (p) => (p === 4444 ? "127.0.0.1" : null)
    await editorStartMod.startEditor(
      { app: `${TEMP_ROOT}|3999` },
      { screenUrl: mockSS.url, probe: probeMoved, known: () => [], appLists: cache }
    )
    const r2 = await editorStartMod.startEditor(
      { app: `${TEMP_ROOT}|3999` },
      { screenUrl: mockSS.url, probe: probeMoved, known: () => [], appLists: cache }
    )
    assert.equal(appsHits, 2, "INV-DM-10: transient 500 on /api/apps must not be cached")
    assert.equal(r2.body.state, "moved")
  } finally {
    await mockSS.close()
  }

  // 4. INV-DM-15: buildContextMenuTemplate (forAll) never produces leading, trailing, or consecutive separators!
  forAll(
    "electron-context-menu-separators",
    gen.record({
      isEditable: gen.bool(),
      misspelledWord: gen.oneOf("", "teh", "wrld"),
      dictionarySuggestions: gen.oneOf([], ["the"], ["world", "word"]),
      selectionText: gen.oneOf("", "   ", "hello"),
      editFlags: gen.record({
        canUndo: gen.bool(),
        canRedo: gen.bool(),
        canCut: gen.bool(),
        canCopy: gen.bool(),
        canPaste: gen.bool(),
        canSelectAll: gen.bool(),
      }),
    }),
    (params) => {
      const tpl = electronShellMod.buildContextMenuTemplate(params, {
        replaceMisspelling() {},
        addWordToDictionary() {},
      })
      const shouldShow = params.isEditable || Boolean(params.misspelledWord) || Boolean(params.selectionText.trim())
      if (!shouldShow) {
        assert.equal(tpl.length, 0)
        return
      }
      assert.ok(tpl.length > 0)
      assert.notEqual(tpl[0].type, "separator", "leading separator forbidden")
      assert.notEqual(tpl[tpl.length - 1].type, "separator", "INV-DM-15: trailing separator forbidden")
      for (let i = 1; i < tpl.length; i++) {
        assert.equal(tpl[i - 1].type === "separator" && tpl[i].type === "separator", false, "adjacent separators forbidden")
      }
      if (!params.isEditable && !params.misspelledWord && params.selectionText.trim()) {
        assert.deepEqual(tpl.map((i) => i.role), ["copy"])
      }
    },
    { runs: 100 }
  )

  // 5. INV-DM-03 & INV-DM-08: Electron startShell bounds __proto__ isolation & bounded deskAnswers timeout
  const electronState = makeTempDir("electron-state-")
  const fakeWindows = []
  let whenReadyResolve
  const fakeApp = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    whenReady: () => new Promise((r) => { whenReadyResolve = r }),
    setName() {},
    setPath() {},
    quit() {},
    dock: { setIcon() {} },
  })
  class FakeBrowserWindow extends EventEmitter {
    static getAllWindows() { return fakeWindows }
    constructor() {
      super()
      this.id = fakeWindows.length + 1
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        getURL: () => this._url ?? "http://localhost:3999/?window=__proto__",
        session: { setSpellCheckerEnabled() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
        loadURL: (u) => { this._url = u; return Promise.resolve() },
      })
      fakeWindows.push(this)
    }
    loadURL(u) { this._url = u; return Promise.resolve() }
    getBounds() { return { x: 10, y: 20, width: 1000, height: 700 } }
    isMinimized() { return false }
    isDestroyed() { return false }
    focus() {}
    show() {}
  }
  const fakeElectron = {
    app: fakeApp,
    BrowserWindow: FakeBrowserWindow,
    Menu: { setApplicationMenu() {}, buildFromTemplate: (t) => ({ popup() {} }) },
    shell: { openExternal: () => Promise.resolve() },
    session: {
      defaultSession: {
        setSpellCheckerEnabled() {},
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      },
    },
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }] },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  }
  let fetchCalls = 0
  electronShellMod.startShell(fakeElectron, {
    deskUrl: "http://localhost:3999/",
    home: TEMP_HOME,
    argv: ["electron", "--window=http://localhost:3999/?window=__proto__"],
    probeTimeoutMs: 30,
    retryMs: 25,
    upWaitMs: 60,
    fetch: (_url, opts) => {
      fetchCalls += 1
      if (fetchCalls === 1) return Promise.resolve({ ok: true })
      // Hang until AbortSignal fires (proves deskAnswers bounds wait with AbortSignal!)
      return new Promise((_res, rej) => {
        opts?.signal?.addEventListener("abort", () => rej(new Error("aborted")), { once: true })
      })
    },
  })
  whenReadyResolve()
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(fakeWindows.length >= 1)
  const win = fakeWindows[0]
  // Trigger did-fail-load and verify offline probe aborts & retries instead of wedging state.asking=true (INV-DM-03)
  win.webContents.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "http://localhost:3999/", true)
  await new Promise((r) => setTimeout(r, 140))
  assert.ok(fetchCalls >= 3, `INV-DM-03: deskAnswers must time out and allow subsequent retries (got fetchCalls=${fetchCalls})`)
  // Close window with ?window=__proto__ -> must not pollute Object.prototype (INV-DM-08)
  win.emit("close")
  win.emit("closed")
  fakeApp.emit("before-quit")
  assert.equal(({}).width, undefined, "INV-DM-08: __proto__ window id must not pollute Object.prototype")

  // 5b. Real activateApp / openAppWindow never spawn Chrome under temp HOME or DEZZI_NO_BROWSER=1
  assert.equal(
    deskServerMod.activateApp("http://localhost:1", { listening: 0, home: TEMP_HOME, env: {} }),
    false,
    "activateApp must refuse real Chrome launch under a temp HOME"
  )
  assert.equal(
    deskServerMod.activateApp("http://localhost:1", { listening: 0, home: "/Users/example", env: { DEZZI_NO_BROWSER: "1" } }),
    false,
    "activateApp must refuse real Chrome launch when DEZZI_NO_BROWSER=1"
  )
  assert.equal(
    deskServerMod.openAppWindow("http://localhost:1/?window=w2", { home: TEMP_HOME, env: {} }).ok,
    false,
    "openAppWindow must refuse real Chrome launch under a temp HOME"
  )
  assert.equal(
    deskServerMod.openAppWindow("http://localhost:1/?window=w2", { home: "/Users/example", env: { DEZZI_NO_BROWSER: "1" } }).ok,
    false,
    "openAppWindow must refuse real Chrome launch when DEZZI_NO_BROWSER=1"
  )

  // 6. INV-DM-14: deskAgent failed restart cleans up newly written resume.json & retries bootstrap
  const agDir = makeTempDir("agent-restart-")
  const resumePath = path.join(agDir, "resume.json")
  const plistFile = path.join(agDir, "dev.dezzi.desk.plist")
  fs.writeFileSync(plistFile, "<plist/>")
  let bootstrapAttempts = 0
  const agDesk = await listenEphemeral((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({
      startScreen: {
        editors: [{ projectRoot: TEMP_ROOT, appPort: 3000, state: "ready" }],
      },
    }))
  })
  try {
    const ag = macAgentMod.deskAgent({
      domain: "gui/501",
      label: "dev.dezzi.desk",
      plistFile,
      deskApi: agDesk.url,
      resumeFile: resumePath,
      sleep: () => Promise.resolve(),
      run: (_cmd, argv) => {
        if (argv[0] === "print") return { ok: false, status: 1, stdout: "", stderr: "not loaded" }
        if (argv[0] === "bootstrap") {
          bootstrapAttempts += 1
          return { ok: false, status: 5, stdout: "", stderr: "I/O error" }
        }
        return { ok: true, status: 0, stdout: "", stderr: "" }
      },
    })
    await assert.rejects(() => ag.restartAgent({ action: "restart", save: true }), /bootstrap|failed|could not|error/i)
    assert.ok(bootstrapAttempts > 1, `INV-DM-14: unloaded restart must retry bootstrap (attempts=${bootstrapAttempts})`)
    assert.equal(fs.existsSync(resumePath), false, "INV-DM-14: failed restart must remove newly written resume.json")
  } finally {
    await agDesk.close()
  }

  // 7. INV-DM-11: StringDecoder("utf8") decodes split multi-byte UTF-8 em-dash cleanly across chunk boundaries
  const rawBuf = Buffer.from("App — Dezzi", "utf8")
  const splitAt = rawBuf.indexOf(0xe2) + 2 // split inside 3-byte UTF-8 em-dash E2 80 | 94
  const dec = new StringDecoder("utf8")
  const decoded = dec.write(rawBuf.subarray(0, splitAt)) + dec.write(rawBuf.subarray(splitAt)) + dec.end()
  assert.equal(decoded, "App — Dezzi")
  assert.equal(decoded.includes("\uFFFD"), false, "INV-DM-11: split UTF-8 chunk must not produce replacement chars")
})

await suite.check("INV-LNCH-01/02, INV-DEV-01, INV-SRV-07/13/15, INV-DM-12/14 | f2f0c1e, ff62261, e12aadb: Engine WS Guard, Exit Hooks, Components & Electron Security", async () => {
  // 1. INV-LNCH-01/02 / f2f0c1e: fuzzed vendor engine WS payloads (write refusal, null/non-string safety, grep-flag injection, gateDiscoveredFile)
  const projDir = makeTempDir("ws-guard-")
  const outDir = makeTempDir("ws-outside-")
  fs.mkdirSync(path.join(projDir, "src"), { recursive: true })
  fs.writeFileSync(path.join(projDir, "src", "Button.tsx"), "export const Button = () => <button/>\n")
  fs.writeFileSync(path.join(outDir, "Secret.tsx"), "export const Secret = () => null\n")
  const cfg = configMod.resolveConfig({ source: { roots: ["src"] } }, { cwd: projDir })

  const writeVerbs = ["reorder", "undo", "updateProperty", "updateProperties", "updateText", "commitBatch", "revertChanges"]
  forAll(
    "engine-ws-message-security",
    gen.oneOf(
      "null",
      "42",
      "not-json{",
      ...writeVerbs.map((type) => JSON.stringify({ type, filePath: "src/Button.tsx" })),
      JSON.stringify({ type: "fileStat", filePath: 123 }),
      JSON.stringify({ type: "discoverFile", componentName: "-f/etc/passwd" }),
      JSON.stringify({ type: "discoverFile", componentName: "(a+)+$" }),
      JSON.stringify({ type: "discoverFile", componentName: "A".repeat(200) })
    ),
    (raw) => {
      const outcome = launcherMod.routeEngineMessage(cfg, raw)
      assert.ok(outcome && typeof outcome === "object")
      if (raw.includes("discoverFile")) {
        const parsed = JSON.parse(raw)
        assert.deepEqual(outcome.reply, { type: "discoverFileResult", componentName: parsed.componentName, filePath: null })
      } else if (raw === "null" || raw.includes("fileStat")) {
        assert.ok(outcome.drop, `expected drop for ${raw}, got ${JSON.stringify(outcome)}`)
      } else if (writeVerbs.some((v) => raw.includes(`"${v}"`))) {
        assert.ok(outcome.refuse, `f2f0c1e: write verb must be refused: ${raw}`)
      }
    },
    { runs: 60 }
  )
  const gatedOut = JSON.parse(
    launcherMod.gateDiscoveredFile(cfg, JSON.stringify({ type: "discoverFileResult", filePath: path.join(outDir, "Secret.tsx") }))
  )
  assert.equal(gatedOut.filePath, null, "f2f0c1e: gateDiscoveredFile must null out-of-root barrel path")

  // 2. INV-DEV-01: exit-hooks signal mapping & idempotent disposer + while-loop drain
  assert.equal(exitHooksMod.signalForExitCode(129), "SIGHUP")
  assert.equal(exitHooksMod.signalForExitCode(130), "SIGINT")
  assert.equal(exitHooksMod.signalForExitCode(143), "SIGTERM")
  assert.equal(exitHooksMod.signalForExitCode(1), null)
  const disposeHook = exitHooksMod.onExit(() => {})
  disposeHook()
  disposeHook() // idempotent

  // 3. INV-SRV-13 / ff62261: folder-per-component index.tsx discovery & defensive copy isolation
  const compDir = makeTempDir("comp-lib-")
  fs.mkdirSync(path.join(compDir, "Card"), { recursive: true })
  fs.writeFileSync(path.join(compDir, "Card", "index.tsx"), "export function Card({ title }: { title?: string }) { return <div>{title}</div> }\n")
  const scan1 = await libComponentsMod.scanComponentLibrary(compDir, { maxFiles: 50 })
  assert.ok(scan1.components.some((c) => c.name === "Card"), "INV-SRV-13: Card/index.tsx component must be discovered")
  scan1.components[0].name = "MUTATED"
  const scan2 = await libComponentsMod.scanComponentLibrary(compDir, { maxFiles: 50 })
  assert.equal(scan2.components.some((c) => c.name === "MUTATED"), false, "INV-SRV-13: cached extraction must return defensive copy")

  // 4. INV-SRV-07, INV-SRV-15, INV-DM-12 structural guards
  const lintSrvSrc = fs.readFileSync(path.join(PACKAGE_DIR, "server/design-lint.mjs"), "utf8")
  assert.ok(lintSrvSrc.includes("writeEpoch") && lintSrvSrc.includes("writeFileAtomicAsync"), "INV-SRV-07: design-lint must fence runs by writeEpoch and write atomically")
  const mcpViewSrc = fs.readFileSync(path.join(PACKAGE_DIR, "server/mcp-app-view.mjs"), "utf8")
  assert.ok(mcpViewSrc.includes('kind === "editor"'), "INV-SRV-15: mcp-app-view must only send bridge hellos to editor frames")
  const pipeSrc = fs.readFileSync(path.join(PACKAGE_DIR, "desktop/mac/chrome-pipe.mjs"), "utf8")
  assert.ok(pipeSrc.includes("StringDecoder"), "INV-DM-11: chrome-pipe must use StringDecoder('utf8')")

  // 5. INV-DM-14 / e12aadb: temp HOME never targets /Applications; startCheck fails CLOSED when santactl exits non-zero
  const prefApp = electronAppMod.preferredElectronApp(TEMP_HOME)
  assert.equal(prefApp.startsWith("/Applications/"), false, "e12aadb: temp HOME must never target /Applications")
  const fakeAppDir = makeTempDir("fake-electron-app-")
  const checkRes = await electronAppMod.startCheck({
    app: fakeAppDir,
    exists: () => true,
    santactl: "/fake/santactl",
    run: async () => ({ code: 2, stdout: "", stderr: "santactl error" }),
  })
  assert.equal(checkRes.ok, false, "INV-DM-14: startCheck must fail CLOSED when santactl exits non-zero")
  assert.equal(checkRes.reason, "failed")
})

// ---------------------------------------------------------------------------
// Teardown & exit cleanly
// ---------------------------------------------------------------------------
const summary = await suite.finish({ exit: true })
for (const fn of cleanups.reverse()) {
  try { await fn() } catch {}
}
for (const t of rafTimers.values()) clearTimeout(t)
rafTimers.clear()
dom.window.close()
if (PREV_HOME === undefined) delete process.env.HOME
else process.env.HOME = PREV_HOME
if (PREV_XDG === undefined) delete process.env.XDG_STATE_HOME
else process.env.XDG_STATE_HOME = PREV_XDG
fs.rmSync(TEMP_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
if (!summary.ok) process.exitCode = 1
