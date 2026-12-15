/**
 * Annotation composer text editor: selection, double-click, spellcheck/autocorrect,
 * scroll preservation, and low-reflow typing performance.
 *
 * The note composer floats over somebody else's running app. A host page that sets
 * `body { user-select: none }`, attaches `selectstart`/`mousemove`/`input` listeners,
 * or renders thousands of nodes must never break double-clicking, drag-selecting,
 * spelling/grammar correction, or make typing sluggish inside `.de-ann-composer-text`.
 *
 * Usage: node test/composer-text-cases.mjs
 */

import assert from "node:assert/strict"
import path from "node:path"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const dom = new JSDOM(
  `<!doctype html><html><head></head><body style="user-select:none;-webkit-user-select:none">
    <main>
      <h1 id="target">Dashboard header</h1>
      <p id="other">Other paragraph</p>
    </main>
  </body></html>`,
  { pretendToBeVisual: true, url: "http://localhost/" }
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
    }
  }
}

window.scrollX = 0
window.scrollY = 0
window.innerWidth = 1280
window.innerHeight = 800
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })

let rafQueue = []
let rafCount = 0
let nextRafId = 1
window.requestAnimationFrame = (cb) => {
  rafCount += 1
  const id = nextRafId++
  rafQueue.push({ id, cb })
  return id
}
window.cancelAnimationFrame = (id) => {
  rafQueue = rafQueue.filter((item) => item.id !== id)
}
const flushRaf = () => {
  const batch = rafQueue.splice(0)
  for (const item of batch) item.cb(Date.now())
}
window.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement",
  "SVGElement", "SVGSVGElement", "HTMLInputElement", "HTMLTextAreaElement",
  "HTMLSelectElement", "Event", "CustomEvent", "FocusEvent", "MouseEvent",
  "PointerEvent", "KeyboardEvent", "EventTarget", "AbortController",
  "AbortSignal", "MutationObserver", "ResizeObserver", "DOMRect",
  "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame",
  "localStorage", "sessionStorage", "history", "location",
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
if (typeof window.InputEvent === "undefined") {
  window.InputEvent = class InputEvent extends window.Event {
    constructor(type, init = {}) {
      super(type, init)
      this.inputType = init.inputType ?? ""
      this.data = init.data ?? null
    }
  }
}
Object.defineProperty(globalThis, "InputEvent", { value: window.InputEvent, configurable: true, writable: true })

window.__stack = []
document.elementsFromPoint = () => window.__stack

const esbuild = await import("esbuild")
const built = await esbuild.build({
  stdin: {
    contents: `
      export { installChromeFocusShield, withDezziListeners } from "./src/core/focus"
      export { mountShell } from "./src/shell/shell"
      export { installAnnotations } from "./src/annotations/canvas"
      export { annotations, clearAnnotations, updateSettings } from "./src/annotations/store"
      export { createContext } from "./src/core/context"
      export { setMode, setState, getState } from "./src/core/store"
      export { annotationsCss } from "./src/core/css/annotations"
      export { baseCss } from "./src/core/css/base"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})

const mod = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`)
mod.installChromeFocusShield()

const fakeBridge = {
  send() {},
  subscribe() { return () => {} },
  discoverFile: async () => null,
  elementInfo: () => null,
  elementSourceAsync: async () => null,
  refreshGeometry() {},
  toast() {},
  store: { setActiveTool() {} },
}

const shell = mod.withDezziListeners(() => mod.mountShell())
const context = mod.createContext(fakeBridge, shell.slots)
mod.withDezziListeners(() => {
  mod.installAnnotations(context)
})

const target = document.getElementById("target")
const other = document.getElementById("other")
target.getBoundingClientRect = () => ({ left: 120, top: 80, right: 320, bottom: 112, width: 200, height: 32, x: 120, y: 80 })
other.getBoundingClientRect = () => ({ left: 120, top: 200, right: 320, bottom: 232, width: 200, height: 32, x: 120, y: 200 })

let passed = 0
let failed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack || error.message}`)
  }
}

const openComposerOn = (el) => {
  window.dispatchEvent(new window.CustomEvent("dezzi:annotation-compose", { detail: { element: el } }))
  const card = document.querySelector(".de-ann-composer:not([data-de-leaving])")
  assert.ok(card, "composer did not open")
  const field = card.querySelector(".de-ann-composer-text")
  assert.ok(field, "composer textarea missing")
  return { card, field }
}

const closeComposer = () => {
  const cancel = [...document.querySelectorAll(".de-ann-composer:not([data-de-leaving]) button")].find((b) => b.textContent === "Cancel")
  cancel?.click()
}

console.log("\nAnnotation composer text editor")

await check("composer textarea opts into spellcheck, autocorrect, and sentence capitalization", () => {
  mod.setMode("annotating")
  const { field } = openComposerOn(target)
  try {
    assert.equal(field.getAttribute("spellcheck"), "true", "textarea must explicitly enable spellcheck")
    assert.equal(field.getAttribute("autocorrect"), "on", "textarea must explicitly enable autocorrect")
    assert.equal(field.getAttribute("autocapitalize"), "sentences", "textarea must enable sentence capitalization")
  } finally {
    closeComposer()
  }
})

await check("CSS isolates composer text selection and disables pretty-wrapping in fields without layout containment", () => {
  const fieldRule = /\.de-ann-composer-text \{([^}]*)\}/.exec(mod.annotationsCss)?.[1] ?? ""
  assert.match(fieldRule, /user-select:\s*text/, ".de-ann-composer-text must override inherited host user-select: none")
  assert.match(fieldRule, /-webkit-user-select:\s*text/, ".de-ann-composer-text must set -webkit-user-select: text")
  assert.match(fieldRule, /text-wrap-style:\s*auto/, ".de-ann-composer-text must disable text-wrap-style: pretty")
  assert.match(fieldRule, /min-height:\s*80px/, ".de-ann-composer-text must set a 3-line default min-height of 80px")
  assert.match(fieldRule, /max-height:\s*200px/, ".de-ann-composer-text must cap growth at 200px max-height")
  assert.match(fieldRule, /overscroll-behavior:\s*contain/, ".de-ann-composer-text must contain scroll chaining")

  const cardRule = /\.de-ann-composer \{([^}]*)\}/.exec(mod.annotationsCss)?.[1] ?? ""
  assert.doesNotMatch(cardRule, /contain:\s*[^;]*layout/, "contain: layout on .de-ann-composer breaks Chromium drag-selection inside framed apps")

  assert.match(
    mod.baseCss,
    /\[data-dezzi\] :where\(input, textarea\) \{[^}]*user-select:\s*text[^}]*text-wrap-style:\s*auto/,
    "all chrome inputs/textareas must opt into text selection and disable pretty wrapping"
  )
})

await check("typing forward without changing line height avoids height-auto reflows, card rect reads, and scroll jumps", () => {
  mod.setMode("annotating")
  const { card, field } = openComposerOn(target)
  try {
    let contentHeight = 56
    let borderHeight = 2
    let scrollHeightReads = 0
    let heightWrites = []
    let cardRectReads = 0
    let qsaCalls = 0

    Object.defineProperty(field, "scrollHeight", { configurable: true, get: () => { scrollHeightReads += 1; return contentHeight } })
    Object.defineProperty(field, "offsetHeight", { configurable: true, get: () => contentHeight + borderHeight })
    Object.defineProperty(field, "clientHeight", { configurable: true, get: () => contentHeight })
    const origGetRect = card.getBoundingClientRect.bind(card)
    card.getBoundingClientRect = () => {
      cardRectReads += 1
      return { left: 120, top: 120, right: 400, bottom: 240, width: 280, height: 120, x: 120, y: 120 }
    }
    const origSetHeight = Object.getOwnPropertyDescriptor(window.CSSStyleDeclaration.prototype, "height")
    const origStyle = field.style
    const origQsa = document.querySelectorAll.bind(document)
    document.querySelectorAll = (sel) => {
      if (sel.includes(".de-toolbar")) qsaCalls += 1
      return origQsa(sel)
    }

    // Initial input sets height once from initial layout.
    field.value = "a"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "a" }))

    // Track writes on subsequent same-line keystrokes.
    const styleSet = field.style.setProperty.bind(field.style)
    const mo = new window.MutationObserver((recs) => {
      for (const r of recs) if (r.attributeName === "style") heightWrites.push(field.style.height)
    })
    mo.observe(field, { attributes: true, attributeFilter: ["style"] })

    cardRectReads = 0
    qsaCalls = 0
    scrollHeightReads = 0
    for (const ch of "bcdefghijklmnop") {
      field.value += ch
      field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }))
    }
    mo.takeRecords()
    assert.equal(heightWrites.length, 0, `same-line typing mutated style ${heightWrites.length} times: ${heightWrites.join(",")}`)
    assert.equal(cardRectReads, 0, `same-line typing forced ${cardRectReads} card.getBoundingClientRect() reads`)
    assert.equal(qsaCalls, 0, `same-line typing ran ${qsaCalls} floatingChrome querySelectorAll scans`)

    // Wrapping to a taller line grows once, then further same-line typing does zero writes.
    contentHeight = 96
    field.value += " wrapped"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: " wrapped" }))
    assert.equal(field.style.height, "98px")

    // Reaching max-height (200px): further typing does ZERO height writes and preserves scrollTop!
    contentHeight = 260
    field.value += "\n".repeat(10) + "long note"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "long note" }))
    assert.equal(field.style.height, "200px", "height must clamp at max-height ceiling instead of growing unboundedly")
    assert.equal(field.style.overflowY, "auto", "field must switch to scroll view once past max-height")

    field.scrollTop = 85
    heightWrites = []
    cardRectReads = 0
    scrollHeightReads = 0
    for (const ch of "more text past ceiling") {
      contentHeight += 1
      field.value += ch
      field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }))
    }
    mo.takeRecords()
    assert.equal(heightWrites.length, 0, "typing past max-height must not touch style.height")
    assert.equal(scrollHeightReads, 0, "typing past max-height must not even read scrollHeight")
    assert.equal(cardRectReads, 0, "typing past max-height must not read card rect")
    assert.equal(field.scrollTop, 85, "typing past max-height must not jump scrollTop")

    // Deleting back down shrinks cleanly to the 80px default height and leaves scroll mode.
    contentHeight = 56
    field.value = "short"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
    assert.equal(field.style.height, "80px", "deleting text must shrink textarea back to its default min-height")
    assert.equal(field.style.overflowY, "hidden", "field must hide overflow once back below max-height")

    mo.disconnect()
    document.querySelectorAll = origQsa
    card.getBoundingClientRect = origGetRect
  } finally {
    closeComposer()
  }
})

await check("default height holds across 1-3 lines, autocorrect, and fractional zoom, and scroll view stays stable on backspace", () => {
  mod.setMode("annotating")
  const { field } = openComposerOn(target)
  try {
    // Simulate a real browser box where offsetHeight follows style.height (default 80px),
    // clientHeight is box minus border (and 3px at fractional zoom during initial measure),
    // and scrollHeight is max(clientHeight, actualTextHeight).
    let textContentHeight = 36
    let simulatedBorder = 3 // mimics Blink 0.9x zoom integer rounding (oh - ch = 3 for 1px borders)
    const boxHeight = () => {
      const parsed = Number.parseFloat(field.style.height)
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 80
    }
    Object.defineProperty(field, "offsetHeight", { configurable: true, get: () => boxHeight() })
    Object.defineProperty(field, "clientHeight", { configurable: true, get: () => Math.max(0, boxHeight() - simulatedBorder) })
    Object.defineProperty(field, "scrollHeight", {
      configurable: true,
      get: () => Math.max(Math.max(0, boxHeight() - simulatedBorder), textContentHeight),
    })

    // First input initializes layout at the 80px default floor with overflow hidden.
    field.value = "Make the buttn"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "Make the buttn" }))
    assert.equal(field.style.height, "80px", "short text must stay at 80px default height")
    assert.equal(field.style.overflowY, "hidden", "non-overflowing field must keep overflow-y hidden")

    // Fractional zoom: border rounding drops back to 2px once at integer height; typing 15 chars on line 1 must not drift +1px/keystroke.
    simulatedBorder = 2
    for (const ch of " spacing tighter") {
      field.value += ch
      field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }))
      assert.equal(field.style.height, "80px", `typing '${ch}' at fractional zoom drifted height to ${field.style.height}`)
    }

    // Backspace and macOS autocorrect (insertReplacementText) within 1-3 lines keep 80px default height.
    textContentHeight = 55 // 2 lines
    field.value = "Make the button"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: "button" }))
    assert.equal(field.style.height, "80px", "autocorrect within 3 lines must keep 80px default height")

    textContentHeight = 75 // 3 full lines (<= 78px clientHeight)
    field.value += "\nline 2\nline 3"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "\nline 2\nline 3" }))
    assert.equal(field.style.height, "80px", "3 full lines must fit inside the 80px default height without growing")
    assert.equal(field.style.overflowY, "hidden")

    // Exceeding default height (line 4 = 94px) grows smoothly while keeping overflow hidden.
    textContentHeight = 94
    field.value += "\nline 4"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "\nline 4" }))
    assert.equal(field.style.height, "96px", "exceeding default height must grow cleanly to fit line 4")
    assert.equal(field.style.overflowY, "hidden", "growing below max-height must keep overflow-y hidden")

    // Reaching max-height (200px) locks height and enters scroll view.
    textContentHeight = 320
    field.value += "\n".repeat(10) + "long note"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "long note" }))
    assert.equal(field.style.height, "200px")
    assert.equal(field.style.overflowY, "auto")

    // Backspacing while content STILL exceeds max-height must NOT collapse style.height or jump scrollTop.
    field.scrollTop = 90
    const heightMutations = []
    const mo = new window.MutationObserver((recs) => {
      for (const r of recs) if (r.attributeName === "style") heightMutations.push(field.style.height)
    })
    mo.observe(field, { attributes: true, attributeFilter: ["style"] })

    textContentHeight = 280
    field.value = field.value.slice(0, -1)
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
    mo.takeRecords()
    assert.equal(heightMutations.length, 0, "backspacing while still past max-height must not collapse or mutate height")
    assert.equal(field.style.height, "200px")
    assert.equal(field.style.overflowY, "auto")
    assert.equal(field.scrollTop, 90, "backspacing while past max-height must preserve scrollTop")
    mo.disconnect()

    // Cutting text back under 3 lines via select-all + typing a replacement char (`insertText` with shorter length)
    // must shrink back to the 80px default height and exit scroll mode.
    textContentHeight = 36
    field.value = "S"
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "S" }))
    assert.equal(field.style.height, "80px", "select-all + typing shorter text must shrink back to 80px")
    assert.equal(field.style.overflowY, "hidden", "select-all + typing shorter text must leave scroll mode")
  } finally {
    closeComposer()
  }
})

await check("typing in the composer does not wake the 60fps pin paint loop", () => {
  mod.setMode("annotating")
  // Pin one note so tracking() is true.
  const first = openComposerOn(target)
  first.field.value = "Existing pin"
  const save = [...first.card.querySelectorAll("button")].find((b) => b.classList.contains("de-button--primary"))
  save.click()

  // Let the paint loop settle into idle polling (drain all rAF frames).
  for (let i = 0; i < 40; i += 1) flushRaf()
  assert.equal(rafQueue.length, 0, "paint loop did not settle before test")

  const { field } = openComposerOn(other)
  try {
    for (let i = 0; i < 40; i += 1) flushRaf()
    const before = rafCount
    for (const ch of "typing inside composer") {
      field.dispatchEvent(new window.KeyboardEvent("keydown", { key: ch, bubbles: true, cancelable: true }))
    }
    assert.equal(rafCount - before, 0, `typing in composer woke ${rafCount - before} animation frames`)
  } finally {
    closeComposer()
  }
})

await check("host selectstart, mousemove, pointermove, dblclick, and input listeners cannot break composer selection or typing", () => {
  mod.setMode("annotating")
  const { card, field } = openComposerOn(target)
  field.value = "Select multiple words across lines here"

  let hostSelectStart = 0
  let hostMouseMove = 0
  let hostPointerMove = 0
  let hostDblClick = 0
  let hostInput = 0

  const onSelectStart = (e) => { hostSelectStart += 1; e.preventDefault() }
  const onMouseMove = () => { hostMouseMove += 1 }
  const onPointerMove = () => { hostPointerMove += 1 }
  const onDblClick = (e) => { hostDblClick += 1; e.preventDefault() }
  const onInput = () => { hostInput += 1 }

  document.addEventListener("selectstart", onSelectStart, true)
  document.addEventListener("mousemove", onMouseMove, true)
  window.addEventListener("pointermove", onPointerMove, true)
  document.addEventListener("dblclick", onDblClick, true)
  document.body.addEventListener("input", onInput)

  try {
    // 1. selectstart inside composer textarea must not reach host or be prevented.
    const selEv = new window.Event("selectstart", { bubbles: true, cancelable: true })
    field.dispatchEvent(selEv)
    assert.equal(hostSelectStart, 0, "host selectstart saw selection inside composer")
    assert.equal(selEv.defaultPrevented, false, "selectstart inside composer was prevented")

    // 2. Dragging selection from textarea past card edge onto the page shields host mousemove/pointermove/selectstart
    //    and leaves mouseup un-prevented so selection finishes cleanly.
    field.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    field.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
    // Pointer drags onto host element outside composer while primary button is held.
    window.__stack = [other]
    other.dispatchEvent(new window.PointerEvent("pointermove", { bubbles: true, cancelable: true, buttons: 1, clientX: 200, clientY: 215 }))
    other.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, cancelable: true, buttons: 1, clientX: 200, clientY: 215 }))
    other.dispatchEvent(new window.Event("selectstart", { bubbles: true, cancelable: true }))
    const mu = new window.MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 })
    other.dispatchEvent(mu)
    other.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }))

    assert.equal(hostMouseMove, 0, "host mousemove ran during composer text drag-selection")
    assert.equal(hostPointerMove, 0, "host pointermove ran during composer text drag-selection")
    assert.equal(hostSelectStart, 0, "host selectstart ran during composer text drag-selection")
    assert.equal(mu.defaultPrevented, false, "mouseup finishing a composer drag-selection outside the card was prevented")

    // 3. Double-clicking inside the composer (textarea or hint) must not reach vendor/host dblclick handlers.
    field.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }))
    card.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }))
    assert.equal(hostDblClick, 0, "dblclick inside composer leaked to document/vendor dblclick listener")

    // 4. Typing inside composer must not bubble input to host body/document.
    field.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "z" }))
    assert.equal(hostInput, 0, "input event from composer leaked to host body")
  } finally {
    document.removeEventListener("selectstart", onSelectStart, true)
    document.removeEventListener("mousemove", onMouseMove, true)
    window.removeEventListener("pointermove", onPointerMove, true)
    document.removeEventListener("dblclick", onDblClick, true)
    document.body.removeEventListener("input", onInput)
    closeComposer()
  }
})

await check("clicking inside an already-focused composer textarea does not redundantly re-call focus()", () => {
  mod.setMode("annotating")
  const { field } = openComposerOn(target)
  try {
    assert.equal(document.activeElement, field, "textarea did not start focused")
    let focusCalls = 0
    const origFocus = field.focus.bind(field)
    field.focus = (opts) => {
      focusCalls += 1
      return origFocus(opts)
    }
    field.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    field.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
    field.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    field.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
    assert.equal(focusCalls, 0, `pointerdown/mousedown called focus() ${focusCalls} times on already-focused textarea`)
  } finally {
    closeComposer()
  }
})

shell.destroy()
dom.window.close()
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
