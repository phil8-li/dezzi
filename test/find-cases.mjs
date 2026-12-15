/**
 * Find in page (⌘F / Ctrl+F): prototype-only search, CSS Custom Highlight API
 * painting, keyboard navigation, focus return, and Mac app desk relay.
 *
 * Usage: node test/find-cases.mjs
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
  `<!doctype html><html><body>
    <main id="app">
      <h1>Quarterly Revenue</h1>
      <p id="inline-p">Hello <strong>world</strong> from\n   our   <em>prototype</em>.</p>
      <p id="repeat-p">Design tokens keep design reviews fast for every designer.</p>
      <pre id="code-pre">const  gap = 8</pre>
      <div id="hidden-display" style="display: none">Hidden display secret</div>
      <div id="hidden-attr" hidden>Hidden attribute secret</div>
      <div id="hidden-vis" style="visibility: hidden">
        Hidden visibility secret
        <span style="visibility: visible">Visible child secret</span>
      </div>
      <div id="sr-clipped" style="clip-path: inset(50%)">Clipped sr-only secret</div>
      <script>const scriptSecret = "secret"</script>
      <style>.secret { color: red; }</style>
      <button id="host-cta">Submit order</button>
      <input id="host-input" value="type here" />
      <div id="shadow-host"></div>
    </main>
    <aside id="dezzi-panel" data-dezzi="">
      <h2>Design</h2>
      <p>Quarterly Revenue inside Dezzi chrome must never match.</p>
    </aside>
    <div id="react-rewrite-root">
      <span>Design tokens inside vendor root must never match.</span>
    </div>
  </body></html>`,
  { pretendToBeVisual: true, url: "http://localhost:3456/" }
)

const { window } = dom
const { document } = window

const setPlatform = (value) =>
  Object.defineProperty(window.navigator, "platform", { value, configurable: true })
setPlatform("MacIntel")

// Minimal CSS Custom Highlight API mock so we verify Highlight registration and cleanup.
class FakeHighlight {
  constructor(...ranges) {
    this.ranges = ranges
    this.priority = 0
  }
}
const highlightStore = new Map()
window.Highlight = FakeHighlight
window.CSS = {
  highlights: {
    set(name, value) {
      highlightStore.set(name, value)
    },
    delete(name) {
      highlightStore.delete(name)
    },
    get(name) {
      return highlightStore.get(name)
    },
  },
}

const scrollCalls = []
window.scrollBy = (opts) => scrollCalls.push(opts)
const scrollIntoViewCalls = []
window.Element.prototype.scrollIntoView = function (opts) {
  scrollIntoViewCalls.push([this, opts])
}

// Attach open shadow DOM content to test shadow-tree search.
const shadowHost = document.getElementById("shadow-host")
const shadowRoot = shadowHost.attachShadow({ mode: "open" })
const shadowP = document.createElement("p")
shadowP.textContent = "Shadow widget banner"
shadowRoot.append(shadowP)

for (const key of [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "SVGElement",
  "SVGSVGElement",
  "ShadowRoot",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
  "localStorage",
  "CSS",
  "Highlight",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
globalThis.DOMRect = class DOMRect {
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
window.DOMRect = globalThis.DOMRect

const DESK = "http://localhost:3454"
globalThis.__DEZZI_CONFIG__ = { deskUrl: DESK }

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { createContext } from "./src/core/context"
      export { installFind, findMatchesInDocument, collectTextSegments } from "./src/shell/find"
      export { installCanvas } from "./src/canvas/index"
      export { DESK_FIND_MESSAGE, DESK_FRAME_PREFIX } from "./src/shell/desk"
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
const mod = await import(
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
const slot = () => {
  const node = document.createElement("div")
  node.setAttribute("data-dezzi", "")
  document.body.append(node)
  return node
}
const context = mod.createContext(bridge, {
  overlay: slot(),
  toolbar: slot(),
  left: slot(),
  right: slot(),
})
mod.store.setState({ chromeHidden: false, canvasView: false })

const disposeFind = mod.installFind(context)
const disposeCanvas = mod.installCanvas(context)

const press = (init, target = window) => {
  const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}
const findBar = () => document.querySelector(".de-find")
const findInput = () => document.querySelector(".de-find-input")
const findCount = () => document.querySelector(".de-find-count")
const findBtns = () => [...document.querySelectorAll(".de-find-btn")]
const typeQuery = (value) => {
  const inp = findInput()
  inp.value = value
  inp.dispatchEvent(new window.Event("input", { bubbles: true }))
}

console.log("\nText search engine")

await check("matches prototype text across inline tags and normalized whitespace, never across blocks", () => {
  const inline = mod.findMatchesInDocument("hello world from our prototype", document, window)
  assert.equal(inline.matches.length, 1)
  assert.equal(inline.matches[0].range.toString().replace(/\s+/g, " "), "Hello world from our prototype")

  // Block boundary between <h1>Quarterly Revenue</h1> and <p>Hello...
  const acrossBlock = mod.findMatchesInDocument("RevenueHello", document, window)
  assert.equal(acrossBlock.matches.length, 0)
  const acrossBlockSpace = mod.findMatchesInDocument("Revenue Hello", document, window)
  assert.equal(acrossBlockSpace.matches.length, 0)

  // <pre> preserves literal spaces.
  const pre = mod.findMatchesInDocument("const  gap", document, window)
  assert.equal(pre.matches.length, 1)
  assert.equal(pre.matches[0].range.toString(), "const  gap")
})

await check("excludes Dezzi chrome, vendor root, script/style, and hidden elements while honoring visibility:visible children", () => {
  // "Quarterly Revenue" appears once in #app and once in #dezzi-panel.
  const rev = mod.findMatchesInDocument("quarterly revenue", document, window)
  assert.equal(rev.matches.length, 1)
  assert.equal(rev.matches[0].range.startContainer.parentElement.tagName, "H1")

  // "Design" appears 3 times in #repeat-p ("Design", "design", "designer") and in #dezzi-panel / #react-rewrite-root.
  const design = mod.findMatchesInDocument("design", document, window)
  assert.equal(design.matches.length, 3)

  // Only the `visibility: visible` child matches "secret"; display:none, [hidden], visibility:hidden, clipped, script, style are skipped.
  const secret = mod.findMatchesInDocument("secret", document, window)
  assert.equal(secret.matches.length, 1)
  assert.equal(secret.matches[0].range.startContainer.textContent.trim(), "Visible child secret")
})

await check("finds text inside open shadow roots without mutating prototype DOM", () => {
  const beforeHtml = document.getElementById("app").innerHTML
  const res = mod.findMatchesInDocument("shadow widget", document, window)
  assert.equal(res.matches.length, 1)
  assert.equal(res.matches[0].range.toString(), "Shadow widget")
  assert.equal(document.getElementById("app").innerHTML, beforeHtml)
})

console.log("\nFind bar keyboard, highlights and focus")

await check("⌘F opens the bar, focuses input, paints highlights, steps with Enter/Shift+Enter/⌘G/⇧⌘G/buttons, and Escape restores focus", () => {
  const cta = document.getElementById("host-cta")
  cta.focus()
  const beforeHtml = document.getElementById("app").innerHTML

  const openEv = press({ key: "f", metaKey: true })
  assert.equal(openEv.defaultPrevented, true)
  assert.ok(findBar(), "Find bar did not mount")
  assert.equal(document.activeElement, findInput(), "Find input did not take focus")

  const [prevBtn, nextBtn, closeBtn] = findBtns()
  assert.equal(prevBtn.disabled, true)
  assert.equal(nextBtn.disabled, true)
  assert.equal(closeBtn.disabled, false)

  typeQuery("design")
  assert.equal(findCount().textContent, "1 of 3")
  assert.equal(prevBtn.disabled, false)
  assert.equal(nextBtn.disabled, false)
  assert.equal(highlightStore.get("dezzi-find")?.ranges.length, 3)
  assert.equal(highlightStore.get("dezzi-find-active")?.ranges.length, 1)
  assert.equal(highlightStore.get("dezzi-find-active")?.priority, 1)

  // Enter steps forward and wraps.
  press({ key: "Enter" }, findInput())
  assert.equal(findCount().textContent, "2 of 3")
  press({ key: "Enter" }, findInput())
  assert.equal(findCount().textContent, "3 of 3")
  press({ key: "Enter" }, findInput())
  assert.equal(findCount().textContent, "1 of 3")

  // Shift+Enter steps backward and wraps.
  press({ key: "Enter", shiftKey: true }, findInput())
  assert.equal(findCount().textContent, "3 of 3")

  // ⌘G / ⇧⌘G step matches anywhere.
  press({ key: "g", metaKey: true })
  assert.equal(findCount().textContent, "1 of 3")
  press({ key: "g", metaKey: true, shiftKey: true })
  assert.equal(findCount().textContent, "3 of 3")

  // Next / Prev buttons click cleanly.
  nextBtn.click()
  assert.equal(findCount().textContent, "1 of 3")
  prevBtn.click()
  assert.equal(findCount().textContent, "3 of 3")

  // Repeat ⌘F keeps the current match index while focusing & selecting the input.
  cta.focus()
  press({ key: "f", metaKey: true })
  assert.equal(document.activeElement, findInput())
  assert.equal(findCount().textContent, "3 of 3")

  // No matches state uses danger class and disables Prev/Next.
  typeQuery("zzz-not-present")
  assert.equal(findCount().textContent, "No matches")
  assert.equal(findCount().classList.contains("de-find-count--empty"), true)
  assert.equal(prevBtn.disabled, true)
  assert.equal(nextBtn.disabled, true)
  assert.equal(highlightStore.has("dezzi-find"), false)
  assert.equal(highlightStore.has("dezzi-find-active"), false)

  // Host DOM was never mutated.
  assert.equal(document.getElementById("app").innerHTML, beforeHtml)

  // Escape inside the bar closes, clears highlights, and returns focus to the prior element.
  typeQuery("design")
  assert.equal(highlightStore.has("dezzi-find"), true)
  const escEv = press({ key: "Escape" }, findInput())
  assert.equal(escEv.defaultPrevented, true)
  assert.equal(findBar(), null)
  assert.equal(highlightStore.has("dezzi-find"), false)
  assert.equal(highlightStore.has("dezzi-find-active"), false)
  assert.equal(document.activeElement, cta, "Escape did not restore focus to host button")
})

await check("Escape closes Find before deselecting the canvas selection, and yields to an open dialog", () => {
  const cta = document.getElementById("host-cta")
  context.select(cta)
  assert.equal(mod.store.getState().selection.length, 1)

  press({ key: "f", metaKey: true })
  typeQuery("submit")
  assert.ok(findBar())

  // Move focus back to the page (not inside Find).
  cta.focus()
  // Open an inner Dezzi dialog: Escape should NOT close Find while a higher dialog is open.
  const dlg = document.createElement("dialog")
  dlg.setAttribute("open", "")
  dlg.setAttribute("data-dezzi", "")
  document.body.append(dlg)
  try {
    press({ key: "Escape" }, dlg)
    assert.ok(findBar(), "Find closed underneath an open dialog")
    assert.equal(mod.store.getState().selection.length, 1, "dialog Escape should not touch canvas selection")
  } finally {
    dlg.remove()
  }

  // With no inner overlay open, first Escape closes Find and keeps the canvas selection.
  press({ key: "Escape" }, cta)
  assert.equal(findBar(), null)
  assert.equal(mod.store.getState().selection.length, 1, "first Escape deselected canvas instead of only closing Find")
  // Second Escape deselects the canvas element.
  press({ key: "Escape" }, cta)
  assert.equal(mod.store.getState().selection.length, 0)
})

await check("⌘F works inside a text field, seeds from prototype selection, and ⌘E uses selection for Find", () => {
  const field = document.getElementById("host-input")
  field.focus()
  press({ key: "f", metaKey: true }, field)
  assert.ok(findBar())
  assert.equal(document.activeElement, findInput())
  press({ key: "Escape" }, findInput())

  // Select text inside the prototype and press ⌘F.
  const h1Text = document.querySelector("#app h1").firstChild
  const range = document.createRange()
  range.setStart(h1Text, 0)
  range.setEnd(h1Text, 9) // "Quarterly"
  const sel = window.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)

  press({ key: "f", metaKey: true })
  assert.equal(findInput().value, "Quarterly")
  assert.equal(findCount().textContent, "1 of 1")

  // Change selection to "Revenue" and press ⌘E.
  const range2 = document.createRange()
  range2.setStart(h1Text, 10)
  range2.setEnd(h1Text, 17) // "Revenue"
  sel.removeAllRanges()
  sel.addRange(range2)
  press({ key: "e", metaKey: true })
  assert.equal(findInput().value, "Revenue")
  assert.equal(findCount().textContent, "1 of 1")

  sel.removeAllRanges()
  press({ key: "Escape" }, findInput())
})

await check("non-Mac uses Ctrl+F and Ctrl+G", () => {
  setPlatform("Linux x86_64")
  try {
    const metaEv = press({ key: "f", metaKey: true })
    assert.equal(metaEv.defaultPrevented, false)
    assert.equal(findBar(), null)

    const ctrlEv = press({ key: "f", ctrlKey: true })
    assert.equal(ctrlEv.defaultPrevented, true)
    assert.ok(findBar())
    typeQuery("design")
    assert.equal(findCount().textContent, "1 of 3")
    press({ key: "g", ctrlKey: true })
    assert.equal(findCount().textContent, "2 of 3")
    press({ key: "Escape" }, findInput())
  } finally {
    setPlatform("MacIntel")
  }
})

await check("in a browser tab with chrome hidden, ⌘F stays with the browser; in the Mac app desk, dezzi-desk:find still opens Find", () => {
  mod.store.setState({ chromeHidden: true })
  const browserEv = press({ key: "f", metaKey: true })
  assert.equal(browserEv.defaultPrevented, false, "hidden browser tab should leave ⌘F to Chrome")
  assert.equal(findBar(), null)

  // Simulate being framed inside the Mac app desk.
  const fakeParent = {}
  const prevParent = Object.getOwnPropertyDescriptor(window, "parent")
  const prevName = window.name
  Object.defineProperty(window, "parent", { value: fakeParent, configurable: true })
  window.name = `${mod.DESK_FRAME_PREFIX}tab1`
  try {
    // Untrusted origin is ignored.
    window.dispatchEvent(
      new window.MessageEvent("message", {
        origin: "http://localhost:9999",
        source: fakeParent,
        data: { type: mod.DESK_FIND_MESSAGE, action: "open" },
      })
    )
    assert.equal(findBar(), null)

    // Trusted desk origin opens Find even while chromeHidden is true.
    window.dispatchEvent(
      new window.MessageEvent("message", {
        origin: DESK,
        source: fakeParent,
        data: { type: mod.DESK_FIND_MESSAGE, action: "open" },
      })
    )
    assert.ok(findBar(), "Mac app desk message did not open Find while chrome was hidden")
    typeQuery("design")
    assert.equal(findCount().textContent, "1 of 3")

    window.dispatchEvent(
      new window.MessageEvent("message", {
        origin: DESK,
        source: fakeParent,
        data: { type: mod.DESK_FIND_MESSAGE, action: "next" },
      })
    )
    assert.equal(findCount().textContent, "2 of 3")

    press({ key: "Escape" }, findInput())
    assert.equal(findBar(), null)
  } finally {
    window.name = prevName
    if (prevParent) Object.defineProperty(window, "parent", prevParent)
    mod.store.setState({ chromeHidden: false })
  }
})

await check("live host DOM mutations re-index matches automatically while Find is open", async () => {
  press({ key: "f", metaKey: true })
  typeQuery("dynamic-token")
  assert.equal(findCount().textContent, "No matches")

  const added = document.createElement("p")
  added.textContent = "A fresh dynamic-token appeared in the SPA."
  document.getElementById("app").append(added)

  await new Promise((resolve) => setTimeout(resolve, 220))
  assert.equal(findCount().textContent, "1 of 1")
  assert.equal(highlightStore.get("dezzi-find")?.ranges.length, 1)

  added.remove()
  press({ key: "Escape" }, findInput())
})

disposeFind()
disposeCanvas()

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
