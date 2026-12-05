/**
 * The Spacing box: margin around padding around the content box, one cell per
 * side, in the Layout section.
 *
 * Pins where the box sits, what each cell reads and what it writes, because
 * the writes reach the host's source: typing, the arrows, the scrub and its
 * token snap, the sides ⌥ and ⌥⇧ widen to, auto and negative margins, the
 * three token states, the token list kept on the cell's focus, Mixed, and the
 * peek the box publishes for the canvas.
 *
 * Usage: node test/box-model-cases.mjs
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

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
})
const { window } = dom
window.Element.prototype.setPointerCapture = function setPointerCapture() {}
window.Element.prototype.releasePointerCapture = function releasePointerCapture() {}
window.Element.prototype.hasPointerCapture = function hasPointerCapture() { return false }
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "HTMLInputElement",
  "HTMLSelectElement", "SVGElement", "SVGSVGElement", "Event", "CustomEvent", "KeyboardEvent", "FocusEvent",
  "MouseEvent", "PointerEvent", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame",
  "AbortController", "AbortSignal",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
for (const key of ["addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, key, { value: window[key].bind(window), configurable: true, writable: true })
}

/*
 * JSDOM computes none of the box longhands, so each element's computed style
 * comes from a fixture map, as in `layout-section-cases.mjs`.
 */
const styles = new WeakMap()
function computedFor(values) {
  const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
  const style = { display: "block", flexDirection: "row", flexWrap: "nowrap", ...values }
  return new Proxy(style, {
    get(target, key) {
      if (key === "getPropertyValue") return (name) => target[camel(name)] ?? target[name] ?? ""
      return target[key] ?? ""
    },
  })
}
globalThis.getComputedStyle = (node) => styles.get(node) ?? computedFor({})
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) })

const DEMO = {
  name: "Harness System",
  trackingUnit: "em",
  colors: [],
  spacing: [
    { id: "spacing:sm", name: "spacing/sm", category: "spacing", values: { default: 8 }, cssVar: "--hx-space-sm" },
    { id: "spacing:md", name: "spacing/md", category: "spacing", values: { default: 16 }, cssVar: "--hx-space-md" },
    { id: "spacing:lg", name: "spacing/lg", category: "spacing", values: { default: 24 }, cssVar: "--hx-space-lg" },
  ],
  radii: [], textStyles: [], uiTextStyles: [], effects: [], icons: [], motion: [],
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { boxModelRow } from "./src/panels/inspector/box-model"
      export { unifiedLayoutSection } from "./src/panels/inspector/section-unified-layout"
      export { finishScrubs } from "./src/panels/inspector/field"
      export { getState, setState, setChromeHidden, setMode, startSpaceHold, endSpaceHold } from "./src/core/store"
      export { panelsCss } from "./src/core/css/panels"
      export { tokenPickerCss } from "./src/core/css/token-picker"
      export { mountShell } from "./src/shell/shell"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const source = bundled.outputFiles[0].text
let loads = 0
/** A fresh copy of the modules, read with this design system (or none). */
async function load(designSystem) {
  globalThis.__DESIGNLAYER_CONFIG__ = designSystem ? { host: { framework: "react" }, designSystem } : undefined
  loads += 1
  return import(`data:text/javascript;base64,${Buffer.from(`${source}\n//${loads}`).toString("base64")}`)
}
const plain = await load(null)
const demo = await load(DEMO)

/* ---------- fixture ---------- */

/** One element per entry of `layers`, the first primary; each has its own computed style. */
function scene({ layers = [{}], children = 0, rect = { width: 320, height: 100 } } = {}) {
  window.document.body.replaceChildren()
  const selections = layers.map((style, index) => {
    const element = window.document.createElement("div")
    for (let i = 0; i < children; i += 1) element.append(window.document.createElement("span"))
    window.document.body.append(element)
    styles.set(element, computedFor(style))
    element.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, ...rect })
    return { element, tagName: "div", componentName: "Fixture", source: null, key: `k${index}` }
  })
  const writes = []
  const writer = {
    applyStyles: (selection, list, summary) => writes.push({ selection, list, summary }),
    applyStylesBatch: (batch, summary) => writes.push({ batch, summary }),
  }
  const context = {
    editor: { getState: () => ({ selection: selections }), bridge: { elementInfo: () => null } },
    writer,
    selection: selections[0],
    selections,
    computed: styles.get(selections[0].element),
    invalidate: () => {},
  }
  return { context, element: selections[0].element, selections, writes }
}

const cellOf = (root, box, side) => root.querySelector(`[data-de-field="box.${box}.${side}"]`)
const flat = (entry) => Object.fromEntries(entry.list.map((write) => [write.property, write.value]))

function key(node, name, init = {}) {
  node.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }))
}
function type(node, text) {
  node.focus()
  node.value = text
  node.dispatchEvent(new window.Event("input", { bubbles: true }))
}
function pointer(node, kind, x, y = 0, init = {}) {
  node.dispatchEvent(new window.PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: x, clientY: y, ...init }))
}
const frame = () => new Promise((resolve) => window.requestAnimationFrame(() => resolve()))

/** Mounted, so focus and `isConnected` behave as in the panel. */
function mount(lib, context) {
  const box = lib.boxModelRow(context)
  if (box) window.document.body.append(box)
  return box
}

/** The CSS block for one selector, from the emitted stylesheet. */
function rule(css, selector) {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, `no rule for ${selector}`)
  return css.slice(at, css.indexOf("}", at))
}

console.log("\nWhere the box sits")

await check("BM-01 a flex card: one box after Alignment + Gap and before Clip content, and no padding or spacing rows", () => {
  const { context } = scene({ layers: [{ display: "flex", paddingTop: "8px" }], children: 2 })
  const section = plain.unifiedLayoutSection(context)
  const rows = [...section.querySelectorAll("[data-de-row]")].map((node) => node.getAttribute("data-de-row"))
  assert.equal(section.querySelectorAll(".de-box").length, 1)
  const at = rows.indexOf("layout.spacing")
  assert.ok(at > rows.indexOf("autolayout.alignment") && rows.indexOf("autolayout.alignment") >= 0, rows.join(", "))
  assert.ok(at < rows.indexOf("autolayout.clip"), rows.join(", "))
  for (const gone of ["Individual padding", "Show per-side tokens", "Uniform margin", "Uniform padding", "Container gap", "Horizontal padding"]) {
    assert.equal(section.querySelector(`[aria-label="${gone}"]`), null, gone)
    assert.ok(!section.textContent.includes(gone), gone)
  }
  assert.equal(section.querySelector('[data-de-field="autolayout.padding-x"]'), null)
})

await check("BM-02 a leaf with no auto layout still gets the box, right after the size row", () => {
  const { context } = scene({ layers: [{ display: "block" }] })
  const section = plain.unifiedLayoutSection(context)
  const group = section.querySelector(".de-layout-group")
  const box = group.querySelector(":scope > .de-box")
  assert.ok(box, "the box is a direct child of the layout group")
  assert.equal(box.getAttribute("data-de-row"), "layout.spacing")
  assert.equal(box.previousElementSibling?.getAttribute("data-de-row"), "layout.size")
  assert.equal(section.querySelector('[data-de-row="autolayout.alignment"]'), null)
})

await check("BM-03 eight cells in the CSS shorthand order, named as the notes name them, placed by grid area", () => {
  const { context } = scene()
  const box = plain.boxModelRow(context)
  const cells = [...box.querySelectorAll(".de-box-cell")]
  assert.deepEqual(
    cells.map((cell) => cell.getAttribute("data-de-field")),
    ["margin", "padding"].flatMap((kind) => ["top", "right", "bottom", "left"].map((side) => `box.${kind}.${side}`))
  )
  assert.deepEqual(
    cells.map((cell) => cell.getAttribute("aria-label")),
    ["Top margin", "Right margin", "Bottom margin", "Left margin", "Top padding", "Right padding", "Bottom padding", "Left padding"]
  )
  assert.deepEqual(cells.map((cell) => cell.style.gridArea), ["t", "r", "b", "l", "t", "r", "b", "l"])
  assert.equal(box.getAttribute("role"), "group")
  assert.equal(box.getAttribute("aria-label"), "Spacing")
  assert.ok(box.querySelector(".de-box-pad .de-box-content"), "the content sits inside the padding box")
})

await check("BM-04 the middle shows the content box: the border box less border and padding", () => {
  const sides = (prefix, values, suffix = "") =>
    Object.fromEntries(["Top", "Right", "Bottom", "Left"].map((side, index) => [`${prefix}${side}${suffix}`, values[index]]))
  const { context } = scene({
    layers: [{ ...sides("border", ["1px", "1px", "1px", "1px"], "Width"), ...sides("padding", ["12px", "16px", "12px", "16px"]) }],
    rect: { width: 320, height: 100 },
  })
  const box = plain.boxModelRow(context)
  assert.equal(box.querySelector(".de-box-content").textContent, "286 × 74")
  assert.equal(box.getAttribute("aria-description"), "Content size 286 by 74.")
  assert.equal(box.querySelector(".de-box-content").title, "Content box size")
})

console.log("\nTyping and stepping")

await check("BM-05 Enter writes the side as one call", () => {
  const { context, writes } = scene()
  const box = mount(plain, context)
  const top = cellOf(box, "padding", "top")
  type(top, "16")
  key(top, "Enter")
  assert.equal(writes.length, 1)
  assert.deepEqual(flat(writes[0]), { "padding-top": "16px" })
  assert.equal(writes[0].summary, "Set top padding")
  type(top, "20")
  key(top, "Enter", { altKey: true })
  assert.deepEqual(flat(writes[1]), { "padding-top": "20px", "padding-bottom": "20px" })
  assert.equal(writes[1].summary, "Set top and bottom padding")
  type(top, "24")
  key(top, "Enter", { altKey: true, shiftKey: true })
  assert.deepEqual(flat(writes[2]), { "padding-top": "24px", "padding-right": "24px", "padding-bottom": "24px", "padding-left": "24px" })
  assert.equal(writes[2].summary, "Set padding")
  const leftMargin = cellOf(box, "margin", "left")
  type(leftMargin, "8")
  key(leftMargin, "Enter", { altKey: true })
  assert.equal(writes[3].summary, "Set left and right margin")
  assert.equal(writes.length, 4, "each is one call, so one undo step")
})

await check("BM-06 padding stops at 0, arithmetic works, and text it cannot read shakes and comes back", () => {
  window.matchMedia = () => ({ matches: false })
  const { context, writes } = scene({ layers: [{ paddingTop: "4px" }] })
  const box = mount(plain, context)
  const top = cellOf(box, "padding", "top")
  type(top, "-8")
  key(top, "Enter")
  assert.deepEqual(flat(writes[0]), { "padding-top": "0px" })
  type(top, "(40-8)/2")
  key(top, "Enter")
  assert.deepEqual(flat(writes[1]), { "padding-top": "16px" })
  type(top, "auto")
  key(top, "Enter")
  assert.equal(writes.length, 2, "auto is not a padding")
  assert.ok(top.hasAttribute("data-de-rejected"), "the cell shakes")
  assert.equal(top.value, "16", "the old text is back")
})

await check("BM-06 a margin takes a minus sign and the keyword auto", () => {
  const { context, writes } = scene()
  const box = mount(plain, context)
  const top = cellOf(box, "margin", "top")
  type(top, "-8")
  key(top, "Enter")
  assert.deepEqual(flat(writes[0]), { "margin-top": "-8px" })
  type(top, "AUTO")
  key(top, "Enter")
  assert.deepEqual(flat(writes[1]), { "margin-top": "auto" })
})

await check("BM-06 rem and em convert to px; a unit the cell cannot turn into px shakes and writes nothing", () => {
  window.matchMedia = () => ({ matches: false })
  const { context, writes } = scene({ layers: [{ fontSize: "10px" }] })
  const box = mount(plain, context)
  const top = cellOf(box, "margin", "top")
  type(top, "1.5rem")
  key(top, "Enter")
  assert.deepEqual(flat(writes[0]), { "margin-top": "24px" }, "1.5rem is 24px at the 16px root, not 1.5px")
  type(top, "2em")
  key(top, "Enter")
  assert.deepEqual(flat(writes[1]), { "margin-top": "20px" }, "an em is the element's own 10px font")
  for (const text of ["50%", "10vh", "2vw", "3ch", "12pt"]) {
    top.removeAttribute("data-de-rejected")
    type(top, text)
    key(top, "Enter")
    assert.equal(writes.length, 2, `${text} wrote ${JSON.stringify(writes[2]?.list)}`)
    assert.ok(top.hasAttribute("data-de-rejected"), `${text} does not shake`)
    assert.equal(top.value, "20")
  }
})

await check("BM-06 a side the page writes in % or rem shows its px and says how it is written", () => {
  const { context, element } = scene({ layers: [{ paddingLeft: "40px", paddingRight: "24px", paddingTop: "8px" }] })
  element.style.setProperty("padding-right", "1.5rem")
  element.computedStyleMap = () => ({ get: (name) => (name === "padding-left" ? { toString: () => "10%" } : undefined) })
  const box = plain.boxModelRow(context)
  const left = cellOf(box, "padding", "left")
  assert.equal(left.value, "40")
  assert.equal(left.title, "Left padding: 10% (40px). A change writes px")
  assert.match(left.getAttribute("aria-description"), /Written as 10%; a change writes px\./)
  assert.equal(cellOf(box, "padding", "right").title, "Right padding: 1.5rem (24px). A change writes px")
  assert.equal(cellOf(box, "padding", "top").title, "Top padding", "a px side says nothing more")
})

await check("BM-07 an auto margin reads auto, not its used pixels", () => {
  const { context, element } = scene({ layers: [{ marginLeft: "120px", marginRight: "120px", marginTop: "-8px" }] })
  element.computedStyleMap = () => ({ get: (name) => (name === "margin-left" ? { toString: () => "auto" } : undefined) })
  element.style.setProperty("margin-right", "auto")
  const box = plain.boxModelRow(context)
  const left = cellOf(box, "margin", "left")
  assert.equal(left.value, "auto")
  assert.equal(left.getAttribute("data-de-state"), "plain")
  assert.equal(left.title, "Left margin: auto, takes the free space")
  assert.equal(cellOf(box, "margin", "right").value, "auto", "an inline auto counts with no style map")
  const top = cellOf(box, "margin", "top")
  assert.equal(top.value, "-8")
  assert.equal(top.title, "Top margin: negative, it overlaps its neighbor")
})

await check("BM-08 ↑ steps 1 and ⇧↑ 10, each written at once, and the arrows never reach the canvas", () => {
  const { context, writes } = scene({ layers: [{ marginTop: "0px" }] })
  const box = mount(plain, context)
  const top = cellOf(box, "margin", "top")
  top.focus()
  const up = new window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })
  top.dispatchEvent(up)
  assert.equal(up.defaultPrevented, true)
  assert.deepEqual(flat(writes[0]), { "margin-top": "1px" })
  key(top, "ArrowUp", { shiftKey: true })
  assert.deepEqual(flat(writes[1]), { "margin-top": "10px" })
  key(top, "ArrowUp", { altKey: true })
  assert.deepEqual(flat(writes[2]), { "margin-top": "1px", "margin-bottom": "1px" })
})

await check("BM-08 ↑ on an auto side steps from the used pixels; a mixed side steps each layer from its own", () => {
  const auto = scene({ layers: [{ marginLeft: "120px" }] })
  auto.element.style.setProperty("margin-left", "auto")
  const left = cellOf(mount(plain, auto.context), "margin", "left")
  left.focus()
  key(left, "ArrowUp")
  assert.deepEqual(flat(auto.writes[0]), { "margin-left": "121px" })

  const mixed = scene({ layers: [{ paddingTop: "8px" }, { paddingTop: "16px" }] })
  const top = cellOf(mount(plain, mixed.context), "padding", "top")
  top.focus()
  key(top, "ArrowUp")
  assert.equal(mixed.writes.length, 1)
  assert.deepEqual(mixed.writes[0].batch.map((entry) => entry.writes[0].value), ["9px", "17px"])
})

console.log("\nScrubbing")

await check("BM-08 ↑ on a typed draft steps from the draft, not from the page", () => {
  const { context, writes } = scene({ layers: [{ paddingTop: "4px" }] })
  const box = mount(plain, context)
  const top = cellOf(box, "padding", "top")
  type(top, "20")
  key(top, "ArrowUp")
  assert.equal(writes.length, 1)
  assert.deepEqual(flat(writes[0]), { "padding-top": "21px" })
  assert.equal(top.value, "21")
})

await check("BM-09 a press that does not travel focuses; one that does previews and commits once", async () => {
  const { context, writes, element } = scene({ layers: [{ paddingLeft: "12px" }] })
  const box = mount(plain, context)
  const left = cellOf(box, "padding", "left")
  pointer(left, "pointerdown", 100)
  pointer(left, "pointermove", 102)
  pointer(left, "pointerup", 102)
  assert.equal(writes.length, 0, "a 2px wobble writes nothing")
  assert.equal(window.document.activeElement, left)
  assert.equal(left.selectionStart, 0)
  assert.equal(left.selectionEnd, left.value.length)
  left.blur()

  pointer(left, "pointerdown", 100)
  pointer(left, "pointermove", 130)
  assert.ok(left.classList.contains("de-field--scrubbing"))
  await frame()
  assert.equal(element.style.getPropertyValue("padding-left"), "42px", "the page previews")
  pointer(left, "pointerup", 130)
  assert.equal(writes.length, 1)
  assert.deepEqual(flat(writes[0]), { "padding-left": "42px" })
  assert.equal(element.style.getPropertyValue("padding-left"), "", "the preview is rewound before the write")
  assert.ok(!left.classList.contains("de-field--scrubbing"))
})

await check("BM-09 up counts as right, and Escape cancels a scrub with nothing written", () => {
  const { context, writes } = scene({ layers: [{ marginTop: "4px" }] })
  const box = mount(plain, context)
  const top = cellOf(box, "margin", "top")
  pointer(top, "pointerdown", 100, 100)
  pointer(top, "pointermove", 100, 90)
  assert.equal(top.value, "14")
  key(window.document.body, "Escape")
  pointer(top, "pointerup", 100, 90)
  assert.equal(writes.length, 0)
  assert.equal(top.value, "4")
  for (const kind of ["pointercancel", "lostpointercapture"]) {
    pointer(top, "pointerdown", 100, 100)
    pointer(top, "pointermove", 130, 100)
    assert.equal(top.value, "34")
    pointer(top, kind, 130, 100)
    assert.ok(!top.classList.contains("de-field--scrubbing"), `${kind} left the scrub running`)
    pointer(top, "pointerup", 130, 100)
    assert.equal(writes.length, 0, `${kind} wrote`)
    assert.equal(top.value, "4", `${kind} kept the scrubbed text`)
  }
})

await check("BM-09 on the demo scale +5 from 12 lands on spacing/md and the write carries it; Ctrl gives 17", () => {
  const { context, writes } = scene({ layers: [{ paddingTop: "12px" }] })
  const box = mount(demo, context)
  const top = cellOf(box, "padding", "top")
  pointer(top, "pointerdown", 100)
  pointer(top, "pointermove", 105)
  pointer(top, "pointerup", 105)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].list[0].value, "16px")
  assert.equal(writes[0].list[0].token?.name, "Spacing/md")
  pointer(top, "pointerdown", 100, 0)
  pointer(top, "pointermove", 105, 0, { ctrlKey: true })
  pointer(top, "pointerup", 105, 0, { ctrlKey: true })
  assert.equal(writes[1].list[0].value, "17px")
  assert.equal(writes[1].list[0].token, undefined)
})

await check("BM-09 ⌥ held mid-scrub moves the opposite side too, and letting go puts it back", async () => {
  const { context, writes, element } = scene({ layers: [{ paddingTop: "0px", paddingBottom: "0px" }] })
  element.style.setProperty("padding-bottom", "2px")
  const box = mount(plain, context)
  const top = cellOf(box, "padding", "top")
  pointer(top, "pointerdown", 100)
  pointer(top, "pointermove", 110, 0, { altKey: true })
  await frame()
  assert.equal(element.style.getPropertyValue("padding-bottom"), "10px")
  window.dispatchEvent(new window.KeyboardEvent("keyup", { key: "Alt" }))
  await frame()
  assert.equal(element.style.getPropertyValue("padding-bottom"), "2px", "the side ⌥ let go of is back as it was")
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Alt", altKey: true, shiftKey: true }))
  pointer(top, "pointerup", 110, 0, { altKey: true, shiftKey: true })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].summary, "Set padding")
  assert.equal(writes[0].list.length, 4)
  window.dispatchEvent(new window.KeyboardEvent("keyup", { key: "Alt" }))
})

await check("BM-09 a margin scrubs below 0; a padding stops there", () => {
  const { context, writes } = scene()
  const box = mount(plain, context)
  for (const kind of ["margin", "padding"]) {
    const top = cellOf(box, kind, "top")
    pointer(top, "pointerdown", 100)
    pointer(top, "pointermove", 88)
    pointer(top, "pointerup", 88)
  }
  assert.deepEqual(flat(writes[0]), { "margin-top": "-12px" })
  assert.equal(writes.length, 1, "a padding scrubbed below 0 wrote nothing new")
})

await check("BM-09 a panel rebuild mid-scrub commits through finishScrubs", () => {
  const { context, writes } = scene({ layers: [{ paddingTop: "0px" }] })
  const box = mount(plain, context)
  const top = cellOf(box, "padding", "top")
  pointer(top, "pointerdown", 100)
  pointer(top, "pointermove", 110)
  plain.finishScrubs(box)
  assert.equal(writes.length, 1)
  assert.deepEqual(flat(writes[0]), { "padding-top": "10px" })
})

console.log("\nThe three token states, and the list kept on the cell")

await check("BM-10 bound shows the leaf on the chip, matches the amber number, plain the number, zero muted", () => {
  const { context, element } = scene({ layers: [{ paddingTop: "16px", paddingRight: "16px", paddingBottom: "18px", paddingLeft: "0px" }] })
  element.style.setProperty("padding-top", "var(--hx-space-md)")
  element.style.setProperty("padding-right", "16px")
  element.style.setProperty("padding-bottom", "18px")
  const box = demo.boxModelRow(context)
  const top = cellOf(box, "padding", "top")
  assert.equal(top.getAttribute("data-de-state"), "bound")
  assert.equal(top.value, "md")
  // The chip holds the last name segment; the tooltip says the name whole and what it measures.
  assert.equal(top.title, "Top padding: Spacing/md (16px)")
  assert.match(top.getAttribute("aria-description"), /^Uses Spacing\/md\. Type a number to replace it\./)
  const right = cellOf(box, "padding", "right")
  assert.equal(right.getAttribute("data-de-state"), "match")
  assert.equal(right.value, "16")
  assert.match(right.getAttribute("aria-description"), /^Equal to Spacing\/md, not bound\./)
  assert.equal(right.title, "Right padding: equal to Spacing/md, not bound. Pick it to use the token")
  assert.equal(cellOf(box, "padding", "bottom").getAttribute("data-de-state"), "plain")
  assert.equal(cellOf(box, "padding", "left").getAttribute("data-de-state"), "muted")
  // Neither state rests on colour alone. A matching cell wears the one rule
  // every matching field wears, so the box and the Gap field above it say
  // "matches" with the same sign, and the box keeps no copy of its own.
  assert.match(rule(demo.tokenPickerCss, '.de-box-cell[data-de-state="match"]'), /text-decoration: underline dotted/)
  assert.ok(!demo.panelsCss.includes('.de-box-cell[data-de-state="match"] {'), "the box draws matches with a rule of its own")
  assert.match(rule(demo.panelsCss, '.de-box-cell[data-de-state="bound"]'), /background:/)
})

await check("BM-11 a still click opens the list with focus kept in the cell; the keys walk it; typing closes it", () => {
  const { context, writes } = scene({ layers: [{ paddingTop: "14px" }] })
  const box = mount(demo, context)
  const top = cellOf(box, "padding", "top")
  assert.equal(top.getAttribute("role"), "combobox")
  assert.equal(top.getAttribute("aria-haspopup"), "listbox")
  pointer(top, "pointerdown", 100)
  pointer(top, "pointerup", 100)
  const popover = () => window.document.querySelector(".de-token-popover")
  assert.ok(popover(), "the list opened")
  assert.equal(window.document.activeElement, top, "focus stayed in the cell")
  assert.equal(top.getAttribute("aria-expanded"), "true")
  const active = () => popover().querySelector('[data-active="true"]')?.getAttribute("data-de-choice")
  assert.equal(active(), "spacing:md", "the nearest token is active")
  assert.equal(top.getAttribute("aria-activedescendant"), popover().querySelector('[data-active="true"]').id)
  key(top, "ArrowDown")
  assert.equal(active(), "spacing:lg")
  key(top, "Enter")
  assert.equal(popover(), null)
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].list.map((write) => write.property), ["padding-top"])
  assert.match(writes[0].list[0].value, /--hx-space-lg/)
  assert.equal(writes[0].summary, "Apply Spacing/lg")

  key(top, "Enter")
  assert.ok(popover(), "Enter on untouched text opens it from the keyboard")
  type(top, "2")
  assert.equal(popover(), null, "typing closes it")
  top.value = "14"
  key(top, "Enter")
  assert.ok(popover())
  key(top, "Escape")
  assert.equal(popover(), null)
  assert.equal(window.document.activeElement, top, "the first Escape keeps focus")
  key(top, "Escape")
  assert.notEqual(window.document.activeElement, top, "the second Escape leaves the cell")

  top.focus()
  key(top, "Enter")
  const row = popover().querySelector('[data-de-choice="spacing:sm"]')
  const press = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true })
  row.dispatchEvent(press)
  assert.ok(press.defaultPrevented, "a press in the card would take focus from the cell")
  assert.ok(popover(), "a press in the card keeps the list open")
  top.blur()
  assert.equal(popover(), null, "the cell's blur closes the list")
  assert.equal(top.getAttribute("aria-expanded"), "false")
})

await check("BM-11 Tab from a cell with its list open leaves for the next cell; the card does not trap it", () => {
  // The color popover made every token card keep Tab inside it. A cell's list
  // keeps focus in the cell, so the trap would pull Tab into the card's search.
  const { context } = scene({ layers: [{ paddingTop: "14px" }] })
  const box = mount(demo, context)
  const top = cellOf(box, "padding", "top")
  pointer(top, "pointerdown", 100)
  pointer(top, "pointerup", 100)
  assert.ok(window.document.querySelector(".de-token-popover"), "the list opened")
  const tab = new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
  top.dispatchEvent(tab)
  assert.equal(tab.defaultPrevented, false, "the card took Tab from the cell")
  assert.equal(window.document.activeElement, top, "focus moved into the card")
  top.blur()
  assert.equal(window.document.querySelector(".de-token-popover"), null)
})

await check("BM-12 with no spacing tokens a click only focuses, and Enter on untouched text does nothing", () => {
  const { context, writes } = scene({ layers: [{ paddingTop: "14px" }] })
  const box = mount(plain, context)
  const top = cellOf(box, "padding", "top")
  assert.equal(top.getAttribute("aria-haspopup"), null)
  pointer(top, "pointerdown", 100)
  pointer(top, "pointerup", 100)
  assert.equal(window.document.activeElement, top)
  key(top, "Enter")
  assert.equal(window.document.querySelector(".de-token-popover"), null)
  assert.equal(writes.length, 0)
})

await check("BM-13 two layers that differ read —, and a typed value sets both", () => {
  const { context, writes } = scene({ layers: [{ paddingTop: "8px" }, { paddingTop: "16px" }] })
  const box = mount(plain, context)
  const top = cellOf(box, "padding", "top")
  assert.equal(top.value, "—")
  assert.equal(top.getAttribute("data-de-state"), "muted")
  assert.match(top.getAttribute("aria-description"), /^Mixed\./)
  assert.equal(top.title, "Top padding: Mixed")
  type(top, "12")
  key(top, "Enter")
  assert.equal(writes.length, 1)
  assert.equal(writes[0].selection, context.selection, "one write through the fan-out writer")
  assert.deepEqual(flat(writes[0]), { "padding-top": "12px" })
})

await check("BM-13 the content reads Mixed when the layers' content boxes differ", () => {
  const { context, selections } = scene({ layers: [{}, {}] })
  selections[1].element.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, width: 10, height: 10 })
  assert.equal(plain.boxModelRow(context).querySelector(".de-box-content").textContent, "Mixed")
})

console.log("\nThe page answers the box")

await check("BM-14 the pointer or focus on a cell publishes that side; the box's ground asks for every band", async () => {
  const { context } = scene({ layers: [{ paddingLeft: "18px", marginTop: "24px" }] })
  const box = mount(plain, context)
  const peek = () => plain.getState().spacingPeek
  const left = cellOf(box, "padding", "left")
  left.dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }))
  assert.deepEqual(peek(), { box: "padding", side: "left", label: "18" })
  box.dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }))
  assert.equal(peek(), "all")
  box.dispatchEvent(new window.PointerEvent("pointerleave"))
  assert.equal(peek(), null)
  cellOf(box, "margin", "top").focus()
  assert.deepEqual(peek(), { box: "margin", side: "top", label: "24" })
  cellOf(box, "margin", "top").blur()
  assert.equal(peek(), null, "focus leaving the box clears it")
  cellOf(box, "margin", "top").focus()
  plain.setChromeHidden(true)
  assert.equal(peek(), null, "hiding the editor clears it")
  plain.setChromeHidden(false)
  plain.setState({ spacingPeek: "all" })
  plain.setMode("interactive")
  assert.equal(peek(), null, "interactive mode clears it")
  plain.setMode("inspecting")
  plain.setState({ spacingPeek: "all" })
  plain.startSpaceHold("inspecting")
  assert.equal(peek(), null, "a held Space clears it")
  plain.endSpaceHold(true)
  cellOf(box, "margin", "top").blur()
})

await check("BM-14 a scrub republishes the side every frame, with the token's name while snapped", async () => {
  const { context } = scene({ layers: [{ paddingTop: "12px" }] })
  const box = mount(demo, context)
  const top = cellOf(box, "padding", "top")
  pointer(top, "pointerdown", 100)
  pointer(top, "pointermove", 105)
  await frame()
  assert.deepEqual(demo.getState().spacingPeek, { box: "padding", side: "top", label: "Spacing/md" })
  pointer(top, "pointermove", 140)
  await frame()
  assert.deepEqual(demo.getState().spacingPeek, { box: "padding", side: "top", label: "52" })
  pointer(top, "pointerup", 140)
  demo.setState({ spacingPeek: null })
})

/*
 * The real-browser run's tokens: CSS variables `--space-1` to `--space-8`,
 * which the catalog names 1 to 8 (it cuts the word that classified them).
 */
const steps = await load({
  ...DEMO,
  name: "Step System",
  spacing: [1, 2, 3, 4, 6, 8].map((step) => ({ id: `spacing:${step}`, name: String(step), category: "spacing", values: { default: step * 4 }, cssVar: `--space-${step}` })),
})

await check("BM-17 a token named by a bare number: the 32px chip keeps its 6, and every place that names it says space-6", async () => {
  const { context, element, writes } = scene({ layers: [{ paddingTop: "16px", paddingRight: "13px", paddingLeft: "24px" }] })
  element.style.setProperty("padding-top", "16px")
  element.style.setProperty("padding-left", "var(--space-6)")
  const box = mount(steps, context)
  const left = cellOf(box, "padding", "left")
  assert.equal(left.getAttribute("data-de-state"), "bound")
  // A bare 6 alone reads as six pixels, but on the raised chip of a 32px cell
  // the name would not fit: the cell keeps the last name segment, as the list
  // row does, and the tooltip says the rest.
  assert.equal(left.value, "6", "the cell grew to the whole name")
  assert.equal(left.title, "Left padding: space-6 (24px)")
  assert.match(left.getAttribute("aria-description"), /^Uses space-6\. Type a number to replace it\./)
  const top = cellOf(box, "padding", "top")
  assert.equal(top.getAttribute("data-de-state"), "match")
  assert.equal(top.title, "Top padding: equal to space-4, not bound. Pick it to use the token")
  // The canvas peek over the bound side names the token.
  pointer(left, "pointerover", 0)
  assert.deepEqual(steps.getState().spacingPeek, { box: "padding", side: "left", label: "space-6" })
  // A scrub that snaps names the token it lands on, live and in its write.
  const right = cellOf(box, "padding", "right")
  pointer(right, "pointerdown", 100)
  pointer(right, "pointermove", 103)
  await frame()
  assert.deepEqual(steps.getState().spacingPeek, { box: "padding", side: "right", label: "space-4" })
  pointer(right, "pointerup", 103)
  assert.equal(writes.at(-1).list[0].value, "16px")
  assert.equal(writes.at(-1).list[0].token?.name, "space-4")
  // A pick from the cell's list: one history step, named for the token, whose note names it too.
  top.focus()
  key(top, "Enter")
  const row = window.document.querySelector('.de-token-popover [data-de-choice="spacing:6"]')
  assert.equal(row.querySelector(".de-token-row-name").textContent, "6", "the list row lost its short leaf")
  assert.equal(row.querySelector(".de-token-row-name").title, "space-6")
  // The list opens on the equal token, space-4; the next row down is space-6.
  key(top, "ArrowDown")
  key(top, "Enter")
  assert.equal(writes.at(-1).summary, "Apply space-6")
  assert.equal(writes.at(-1).list[0].token?.name, "space-6")
  steps.setState({ spacingPeek: null })
  top.blur()
})

console.log("\nWhat each element gets")

await check("BM-15 an inline element disables its top and bottom margin; display: contents and an SVG shape get no box", () => {
  const { context } = scene({ layers: [{ display: "inline" }] })
  const box = plain.boxModelRow(context)
  const top = cellOf(box, "margin", "top")
  assert.equal(top.disabled, true)
  assert.equal(top.title, "Top margin: an inline element ignores it")
  assert.equal(cellOf(box, "margin", "left").disabled, false)
  assert.equal(cellOf(box, "padding", "top").disabled, false)
  const cell = scene({ layers: [{ display: "table-cell" }] })
  assert.ok(["top", "right", "bottom", "left"].every((side) => cellOf(plain.boxModelRow(cell.context), "margin", side).disabled))
  const row = scene({ layers: [{ display: "table-row" }] })
  assert.equal(cellOf(plain.boxModelRow(row.context), "padding", "left").title, "Left padding: a table row ignores it")
  assert.equal(plain.boxModelRow(scene({ layers: [{ display: "contents" }] }).context), null)
  assert.equal(plain.boxModelRow(scene({ layers: [{ display: "none" }] }).context), null)
  const shape = scene()
  const circle = window.document.createElementNS("http://www.w3.org/2000/svg", "circle")
  styles.set(circle, computedFor({ display: "inline" }))
  assert.equal(plain.boxModelRow({ ...shape.context, selection: { ...shape.context.selection, element: circle }, selections: undefined, computed: styles.get(circle) }), null)
})

await check("BM-10 a bound chip keeps its raised fill under the pointer", () => {
  const css = plain.panelsCss
  assert.ok(css.includes('.de-box-cell:enabled:not([data-de-state="bound"]):hover {'), "the hover fill would beat the chip's")
})

await check("BM-16 the 200px inspector hides the Padding word and the content frame with its size text, nothing else", () => {
  const css = plain.panelsCss
  const at = css.indexOf("@container (inline-size < 208px)")
  assert.ok(at >= 0)
  const block = css.slice(at, css.indexOf("\n", at))
  // The size text alone went transparent and left its framed box behind,
  // which read as an empty field in the middle of the box. `visibility` takes
  // the frame and the text together and keeps the grid cell, so no side moves.
  const hidden = /\{ ([^{}]+) \{ visibility: hidden; \} \}$/.exec(block)
  assert.ok(hidden, `the narrow box hides nothing with visibility: ${block}`)
  assert.deepEqual(hidden[1].split(",").map((selector) => selector.trim()).sort(), [".de-box-content", ".de-box-pad > .de-box-label"], block)
  assert.ok(!/color: transparent|display: none/.test(block), `the narrow box removes or half-hides something: ${block}`)
  assert.ok(rule(css, ".de-box").includes("container-type: inline-size"))
  // The size is still said where the frame cannot be seen.
  const { context } = scene({ rect: { width: 320, height: 100 } })
  assert.equal(plain.boxModelRow(context).getAttribute("aria-description"), "Content size 320 by 100.")
})

/*
 * Everything above drives the cell alone. In the editor the shell's focus
 * guard (`restoreChromeFocus` in `shell.ts`, a window capture listener) runs
 * first: it focuses the pressed field and turns `preventDefault` into a no-op.
 * The cell read that focus as "already focused" and treated every press as a
 * caret press, so in a real browser it never scrubbed and never opened its
 * list. These cases mount the real shell, last, because its listeners stay.
 */
console.log("\nUnder the shell's focus guard")

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const shell = demo.mountShell()
/** The box inside the shell's right slot, where the chrome attribute makes the guard act. */
function mountInShell(context) {
  // `scene` empties the body, the shell's root with it.
  if (!shell.root.isConnected) window.document.body.append(shell.root)
  const box = demo.boxModelRow(context)
  shell.slots.right.append(box)
  return box
}

await check("BM-18 under the guard, a press that travels 8px scrubs the padding and commits once", async () => {
  const { context, writes } = scene({ layers: [{ paddingLeft: "12px" }] })
  const left = cellOf(mountInShell(context), "padding", "left")
  pointer(left, "pointerdown", 100)
  assert.equal(window.document.activeElement, left, "the guard did not focus the cell, so this case proves nothing")
  pointer(left, "pointermove", 104)
  pointer(left, "pointermove", 108)
  assert.ok(left.classList.contains("de-field--scrubbing"), "the press did not start a scrub")
  // The guard leaves the browser's text drag running beside the scrub; the
  // digits it selects are put back to a caret at the end.
  left.setSelectionRange(0, 1)
  left.dispatchEvent(new window.Event("selectionchange", { bubbles: true }))
  assert.deepEqual([left.selectionStart, left.selectionEnd], [2, 2], "the text drag's selection stayed")
  pointer(left, "pointerup", 108)
  assert.equal(writes.length, 1)
  assert.deepEqual(flat(writes[0]), { "padding-left": "20px" })
  assert.equal(left.value, "20")
  left.blur()
})

await check("BM-18 under the guard, a still press selects the text and opens the token list", async () => {
  const { context, writes } = scene({ layers: [{ paddingTop: "14px" }] })
  const top = cellOf(mountInShell(context), "padding", "top")
  pointer(top, "pointerdown", 100)
  pointer(top, "pointerup", 100)
  assert.ok(window.document.querySelector(".de-token-popover"), "the list did not open")
  assert.equal(top.getAttribute("aria-expanded"), "true")
  assert.equal(window.document.activeElement, top)
  assert.deepEqual([top.selectionStart, top.selectionEnd], [0, top.value.length], "the text is not selected")
  assert.equal(writes.length, 0)
  top.blur()
  assert.equal(window.document.querySelector(".de-token-popover"), null)
})

await check("BM-18 under the guard, a press on a cell that already had focus places the caret and starts no scrub", async () => {
  const { context, writes } = scene({ layers: [{ paddingLeft: "12px" }] })
  const left = cellOf(mountInShell(context), "padding", "left")
  left.focus()
  await tick()
  pointer(left, "pointerdown", 100)
  pointer(left, "pointermove", 130)
  assert.ok(!left.classList.contains("de-field--scrubbing"), "a caret press started a scrub")
  pointer(left, "pointerup", 130)
  assert.equal(writes.length, 0)
  assert.equal(window.document.querySelector(".de-token-popover"), null, "a caret press opened the list")
  assert.equal(window.document.activeElement, left)
  assert.equal(left.value, "12")
  // Focus then a press in the same task is the guard's own focus: that press
  // is fresh, and a blur forgets the held focus.
  left.blur()
  left.focus()
  pointer(left, "pointerdown", 100)
  pointer(left, "pointermove", 110)
  pointer(left, "pointerup", 110)
  assert.equal(writes.length, 1, "focus given in the same task made the press a caret press")
  left.blur()
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
