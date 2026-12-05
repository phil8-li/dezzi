/**
 * The Appearance and Typography sections, laid out the way Figma's Design
 * panel lays them out, and every control writing the property it claims to.
 *
 * Each section is driven on its own over a JSDOM element, with a writer that
 * records what it was asked to write. `invalidate` rebuilds the section, the
 * way the inspector does after every commit, so toggles are tested through the
 * same panel-level memory the real panel uses.
 *
 * Usage: node test/appearance-typography-cases.mjs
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
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "HTMLInputElement",
  "HTMLSelectElement", "HTMLOptionElement", "SVGElement", "SVGSVGElement", "Event", "KeyboardEvent",
  "MouseEvent", "PointerEvent", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "CSS",
]) {
  if (!(key in window)) continue
  Object.defineProperty(globalThis, key, {
    value: key === "getComputedStyle" ? window.getComputedStyle.bind(window) : window[key],
    configurable: true,
    writable: true,
  })
}
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) })

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { appearanceSection, BLEND_MODES, RADIUS_EXPANDER } from "./src/panels/inspector/section-appearance"
      export { typographySection, TYPE_SETTINGS_EXPANDER } from "./src/panels/inspector/section-typography"
      export { setExpanded, isExpanded } from "./src/panels/inspector/field"
      export { getState, setState } from "./src/core/store"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const surface = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

/**
 * Mounts one section over a fresh element. `computed` overrides values JSDOM
 * does not compute (blend mode, decoration), read before the real style.
 */
function mount(section, { tag = "div", style = "", text = "", computed = {} } = {}) {
  const element = window.document.createElement(tag)
  element.setAttribute("style", style)
  element.textContent = text
  window.document.body.append(element)
  const writes = []
  const host = window.document.createElement("div")
  window.document.body.append(host)
  const real = window.getComputedStyle(element)
  const view = new Proxy(real, {
    get(target, property) {
      if (property in computed) return computed[property]
      const value = target[property]
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const context = {
    editor: {
      apiBase: "http://127.0.0.1:0/api",
      toast() {},
      getState: surface.getState,
      setState: surface.setState,
    },
    writer: {
      applyStyles: (_selection, list) => writes.push(...list.map((w) => [w.property, w.value])),
    },
    selection: { key: `cases:${Math.random()}`, element, componentName: "Fixture", tagName: tag, source: null },
    computed: view,
    invalidate: () => render(),
  }
  const render = () => {
    host.replaceChildren()
    const node = section(context)
    if (node) host.append(node)
  }
  render()
  return { host, writes, element }
}

const click = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
const commitField = (input, value) => {
  input.value = value
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
}
const captions = (row) => [...row.querySelectorAll(".de-prow-caption")].map((n) => n.textContent)
const fieldIds = (row) => [...row.querySelectorAll("[data-de-field]")].map((n) => n.getAttribute("data-de-field"))
const label = (host, name) => host.querySelector(`[aria-label="${name}"]`)

console.log("\nAppearance")

await check("header carries the styles toggle, the eye and the blend menu", () => {
  const { host } = mount(surface.appearanceSection)
  const actions = host.querySelector(".de-section-actions")
  assert.ok(actions.querySelector(".de-style-toggle"), "the styles toggle went missing")
  assert.ok(actions.querySelector('[aria-label="Hide, keep its space"]'), "no Hide eye")
  // "Hide" alone is ⇧⌘H's name, and that one writes display: none.
  assert.equal(actions.querySelector('[aria-label="Hide"]'), null, "the eye shares Hide's name with ⇧⌘H")
  assert.ok(actions.querySelector('select[aria-label="Blend mode"]'), "no blend mode menu")
})

await check("opacity and corner radius share one row, with Individual corners in column 3", () => {
  surface.setExpanded(surface.RADIUS_EXPANDER, false)
  const { host } = mount(surface.appearanceSection, {
    style: "opacity:0.5;border-top-left-radius:4px;border-top-right-radius:12px;" +
      "border-bottom-right-radius:20px;border-bottom-left-radius:0px",
  })
  const row = host.querySelector('[data-de-row="appearance.main"]')
  assert.deepEqual(captions(row), ["Opacity", "Corner radius"])
  assert.deepEqual(fieldIds(row).slice(0, 2), ["appearance.opacity", "appearance.radius"])
  assert.equal(row.querySelector('[data-de-field="appearance.opacity"]').value, "50")
  const radius = row.querySelector('[data-de-field="appearance.radius"]')
  assert.equal(radius.value, "")
  assert.equal(radius.placeholder, "Mixed")
  const toggle = row.querySelector('.de-prow-trail [aria-label="Individual corners"]')
  assert.ok(toggle, "Individual corners is not in the trailing column")
  assert.equal(toggle.getAttribute("aria-pressed"), "false")
  assert.equal(host.querySelector('[data-de-field="appearance.radius.top-left"]'), null)
})

await check("individual corners opens TL TR / BL BR rows that write their own corner", () => {
  surface.setExpanded(surface.RADIUS_EXPANDER, false)
  const { host, writes } = mount(surface.appearanceSection, { style: "border-radius:8px" })
  click(label(host, "Individual corners"))
  assert.equal(surface.isExpanded(surface.RADIUS_EXPANDER), true)
  assert.equal(label(host, "Individual corners").getAttribute("aria-pressed"), "true")
  const top = host.querySelector('[data-de-row="appearance.corners-top"]')
  const bottom = host.querySelector('[data-de-row="appearance.corners-bottom"]')
  assert.deepEqual(fieldIds(top), ["appearance.radius.top-left", "appearance.radius.top-right"])
  assert.deepEqual(fieldIds(bottom), ["appearance.radius.bottom-left", "appearance.radius.bottom-right"])
  assert.equal(captions(top).length, 0, "a follow-up row grew a caption")
  commitField(top.querySelector('[data-de-field="appearance.radius.top-right"]'), "6")
  assert.deepEqual(writes.at(-1), ["border-top-right-radius", "6px"])
  surface.setExpanded(surface.RADIUS_EXPANDER, false)
})

await check("the uniform radius writes border-radius", () => {
  surface.setExpanded(surface.RADIUS_EXPANDER, false)
  const { host, writes } = mount(surface.appearanceSection)
  commitField(host.querySelector('[data-de-field="appearance.radius"]'), "12")
  assert.deepEqual(writes.at(-1), ["border-radius", "12px"])
})

await check("the eye writes visibility, never display", () => {
  const shown = mount(surface.appearanceSection)
  click(label(shown.host, "Hide, keep its space"))
  assert.deepEqual(shown.writes.at(-1), ["visibility", "hidden"])
  const hidden = mount(surface.appearanceSection, { style: "visibility:hidden" })
  click(label(hidden.host, "Show"))
  assert.deepEqual(hidden.writes.at(-1), ["visibility", "visible"])
  assert.equal([...shown.writes, ...hidden.writes].some(([p]) => p === "display"), false)
})

await check("the blend menu lists CSS blend modes and writes mix-blend-mode", () => {
  const { host, writes } = mount(surface.appearanceSection, { computed: { mixBlendMode: "screen" } })
  const select = host.querySelector('select[aria-label="Blend mode"]')
  const names = [...select.options].map((o) => o.textContent)
  assert.equal(names[0], "Normal")
  assert.equal(names.includes("Pass through"), false, "Pass through has no CSS twin")
  assert.equal(names.length, 18)
  assert.equal(select.value, "screen")
  select.value = "multiply"
  select.dispatchEvent(new window.Event("change", { bubbles: true }))
  assert.deepEqual(writes.at(-1), ["mix-blend-mode", "multiply"])
})

console.log("\nTypography")

await check("rows run family, weight then size, line height and letter spacing, alignment", () => {
  const { host } = mount(surface.typographySection, { tag: "p", text: "Hello", style: "font-size:18px" })
  const rows = [...host.querySelectorAll(".de-prow[data-de-row]")].map((r) => r.getAttribute("data-de-row"))
  assert.deepEqual(rows.slice(0, 4), ["type.family", "type.weight-size", "type.spacing", "type.alignment"])
  const pair = host.querySelector('[data-de-row="type.weight-size"]')
  assert.deepEqual(fieldIds(pair), ["type.weight", "type.size"], "weight must come first, as in Figma")
  assert.deepEqual(captions(pair), [], "Figma captions no weight/size row")
  const spacing = host.querySelector('[data-de-row="type.spacing"]')
  assert.deepEqual(captions(spacing), ["Line height", "Letter spacing"])
  assert.equal(host.querySelector('[data-de-field="type.lineheight"]').placeholder, "Auto")
})

await check("text color is not in Typography", () => {
  const { host } = mount(surface.typographySection, { tag: "p", text: "Hello", style: "color:#123456" })
  assert.equal(host.querySelector('[data-de-field="type.color"]'), null)
  assert.equal(host.querySelector('input[type="color"]'), null)
  assert.equal([...host.querySelectorAll(".de-group-caption, .de-prow-caption")].some((n) => n.textContent === "Color"), false)
})

/*
 * text-align is one property with four keywords, so it is one rail. The
 * vertical rail is gone: CSS has no such property on a block, and on flex or
 * grid text it wrote what the Auto layout pad on the same element writes.
 */
await check("Typography has no vertical alignment rail", () => {
  for (const style of ["", "display:flex", "display:grid"]) {
    const { host } = mount(surface.typographySection, { tag: "p", text: "Hello", style })
    assert.equal(label(host, "Vertical text alignment"), null, `a vertical rail is drawn on "${style}"`)
    for (const name of ["Align text top", "Align text middle", "Align text bottom"]) {
      assert.equal(label(host, name), null, `${name} is still drawn`)
    }
  }
})

await check("the text alignment rail has four options and Justify text writes text-align: justify", () => {
  surface.setExpanded(surface.TYPE_SETTINGS_EXPANDER, false)
  const { host, writes } = mount(surface.typographySection, { tag: "p", text: "Hello" })
  const row = host.querySelector('[data-de-row="type.alignment"]')
  assert.deepEqual(captions(row), ["Alignment"])
  const cells = [...row.querySelectorAll('[aria-label="Text alignment"] button')]
  assert.deepEqual(
    cells.map((cell) => cell.getAttribute("aria-label")),
    ["Align text left", "Align text center", "Align text right", "Justify text"]
  )
  assert.equal(row.querySelectorAll(".de-prow-cell").length, 1, "the rail does not span columns 1-2")
  click(label(host, "Justify text"))
  assert.deepEqual(writes.at(-1), ["text-align", "justify"])
  const justified = mount(surface.typographySection, { tag: "p", text: "Hello", style: "text-align:justify" })
  assert.equal(label(justified.host, "Justify text").getAttribute("aria-pressed"), "true")
  const ended = mount(surface.typographySection, { tag: "p", text: "Hello", computed: { textAlign: "end" } })
  assert.equal(label(ended.host, "Align text right").getAttribute("aria-pressed"), "true", "end does not read as right")
  const inherited = mount(surface.typographySection, { tag: "p", text: "Hello", computed: { textAlign: "match-parent" } })
  const pressed = [...inherited.host.querySelectorAll('[aria-label="Text alignment"] [aria-pressed="true"]')]
  assert.deepEqual(pressed.map((cell) => cell.getAttribute("aria-label")), [], "match-parent pressed a cell")
})

await check("the type settings toggle sits in column 3 of the alignment row", () => {
  surface.setExpanded(surface.TYPE_SETTINGS_EXPANDER, false)
  const { host } = mount(surface.typographySection, { tag: "p", text: "Hello" })
  const row = host.querySelector('[data-de-row="type.alignment"]')
  const toggle = row.querySelector('.de-prow-trail [aria-label="Type settings"]')
  assert.ok(toggle)
  assert.equal(toggle.getAttribute("aria-pressed"), "false")
})

await check("type settings opens decoration and case, each writing its property, and no Justify row", () => {
  surface.setExpanded(surface.TYPE_SETTINGS_EXPANDER, false)
  const { host, writes } = mount(surface.typographySection, { tag: "p", text: "Hello" })
  click(label(host, "Type settings"))
  assert.equal(surface.isExpanded(surface.TYPE_SETTINGS_EXPANDER), true)
  assert.equal(label(host, "Type settings").getAttribute("aria-pressed"), "true")
  for (const id of ["type.decoration", "type.case"]) {
    assert.ok(host.querySelector(`[data-de-row="${id}"]`), `${id} is missing`)
  }
  assert.equal(host.querySelector('[data-de-row="type.justify"]'), null, "the Justify row is still drawn")
  assert.equal(label(host, "Don't justify"), null)
  click(label(host, "Underline"))
  assert.deepEqual(writes.at(-1), ["text-decoration-line", "underline"])
  click(label(host, "Strikethrough"))
  assert.deepEqual(writes.at(-1), ["text-decoration-line", "line-through"])
  click(label(host, "Uppercase"))
  assert.deepEqual(writes.at(-1), ["text-transform", "uppercase"])
  surface.setExpanded(surface.TYPE_SETTINGS_EXPANDER, false)
})

await check("type settings reads the current decoration and case back", () => {
  surface.setExpanded(surface.TYPE_SETTINGS_EXPANDER, true)
  const { host } = mount(surface.typographySection, {
    tag: "p",
    text: "Hello",
    computed: { textDecorationLine: "underline", textTransform: "capitalize" },
  })
  assert.equal(label(host, "Underline").getAttribute("aria-pressed"), "true")
  assert.equal(label(host, "Capitalize").getAttribute("aria-pressed"), "true")
  surface.setExpanded(surface.TYPE_SETTINGS_EXPANDER, false)
})

await check("weight and size write font-weight and font-size", () => {
  const { host, writes } = mount(surface.typographySection, { tag: "p", text: "Hello" })
  const weight = host.querySelector('[data-de-field="type.weight"]')
  assert.equal([...weight.options].find((o) => o.value === "600").textContent, "Semi Bold")
  weight.value = "700"
  weight.dispatchEvent(new window.Event("change", { bubbles: true }))
  assert.deepEqual(writes.at(-1), ["font-weight", "700"])
  commitField(host.querySelector('[data-de-field="type.size"]'), "20")
  assert.deepEqual(writes.at(-1), ["font-size", "20px"])
})

/*
 * A typed family was written alone, dropping the stack's fallback: a font that
 * fails to load then fell to the browser's default serif. The generic family
 * the stack ends on stays after the typed name, as a developer writes it.
 */
await check("a typed font keeps the stack's generic fallback", () => {
  const stack = { fontFamily: "ui-sans-serif, system-ui, sans-serif" }
  const { host, writes } = mount(surface.typographySection, { tag: "p", text: "Hello", computed: stack })
  const family = () => host.querySelector('[data-de-field="type.family"]')
  commitField(family(), "Inter")
  assert.deepEqual(writes.at(-1), ["font-family", "Inter, sans-serif"])
  commitField(family(), "Open Sans")
  assert.deepEqual(writes.at(-1), ["font-family", '"Open Sans", sans-serif'], "a name with a space is not quoted")
  commitField(family(), "Inter, serif")
  assert.deepEqual(writes.at(-1), ["font-family", "Inter, serif"], "a typed stack was not kept as typed")
  commitField(family(), "sans-serif")
  assert.deepEqual(writes.at(-1), ["font-family", "sans-serif"], "the generic family was written twice")
  const bare = mount(surface.typographySection, { tag: "p", text: "Hello", computed: { fontFamily: '"Brand Face"' } })
  commitField(bare.host.querySelector('[data-de-field="type.family"]'), "Inter")
  assert.deepEqual(bare.writes.at(-1), ["font-family", "Inter"], "a stack with no generic family grew one")
  // Tailwind's font-sans (v3.3+, v4) ends on emoji fonts after the generic.
  const tailwind = 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"'
  const tw = mount(surface.typographySection, { tag: "p", text: "Hello", computed: { fontFamily: tailwind } })
  commitField(tw.host.querySelector('[data-de-field="type.family"]'), "Inter")
  assert.deepEqual(tw.writes.at(-1), ["font-family", "Inter, sans-serif"], "Tailwind's sans stack lost its fallback")
  const emoji = mount(surface.typographySection, { tag: "p", text: "Hello", computed: { fontFamily: "Inter, serif, emoji" } })
  commitField(emoji.host.querySelector('[data-de-field="type.family"]'), "Lora")
  assert.deepEqual(emoji.writes.at(-1), ["font-family", "Lora, serif"], "emoji was taken as a text fallback")
})

/*
 * A typed unit was stripped, so "1.5rem" in Font size wrote 1.5px: a silent
 * wrong edit. Length fields now convert rem against the root and em against
 * what em means for the property; other units and other fields are as before.
 */
await check("a typed rem or em converts to px; other units and opacity are unchanged", () => {
  const root = window.document.documentElement
  const body = window.document.body
  try {
    root.style.fontSize = "16px"
    body.style.fontSize = "20px"
    const { host, writes } = mount(surface.typographySection, { tag: "p", text: "Hello", style: "font-size:10px" })
    const size = () => host.querySelector('[data-de-field="type.size"]')
    commitField(size(), "1.5rem")
    assert.deepEqual(writes.at(-1), ["font-size", "24px"], "rem is not the root's font size")
    commitField(size(), "2em")
    assert.deepEqual(writes.at(-1), ["font-size", "40px"], "a font size's em is not the parent's font size")
    commitField(size(), "1.5rem + 2")
    assert.deepEqual(writes.at(-1), ["font-size", "26px"], "arithmetic over a unit broke")
    commitField(size(), "12pt")
    assert.deepEqual(writes.at(-1), ["font-size", "12px"], "a unit other than rem and em changed meaning")
    root.style.fontSize = "20px"
    commitField(size(), "1.5rem")
    assert.deepEqual(writes.at(-1), ["font-size", "30px"], "rem read a fixed 16 rather than the root")

    // Line height's em is the element's own font size, as in CSS.
    commitField(host.querySelector('[data-de-field="type.lineheight"]'), "1.5em")
    assert.deepEqual(writes.at(-1), ["line-height", "15px"])
    commitField(host.querySelector('[data-de-field="type.letterspacing"]'), "0.1em")
    assert.deepEqual(writes.at(-1), ["letter-spacing", "1px"], "letter spacing's em is not the element's own font size")

    const appearance = mount(surface.appearanceSection, { style: "opacity:1" })
    commitField(appearance.host.querySelector('[data-de-field="appearance.opacity"]'), "50%")
    assert.deepEqual(appearance.writes.at(-1), ["opacity", "0.5"], "opacity's typed % changed meaning")
    commitField(appearance.host.querySelector('[data-de-field="appearance.opacity"]'), "2em")
    assert.deepEqual(appearance.writes.at(-1), ["opacity", "0.02"], "a field without emBase converted em")
  } finally {
    root.style.fontSize = ""
    body.style.fontSize = ""
  }
})

await check("a wrapper whose text lives in a child gets no Typography", () => {
  const element = mount(surface.typographySection, { tag: "div" })
  assert.equal(element.host.children.length, 0)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
