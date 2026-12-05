/**
 * "Apply token" inside numeric fields — Figma's "Apply variable".
 *
 * A number field with a token axis carries a hexagon button at its end. It
 * opens the token picker's list under the field; a pick writes what the old
 * separate token row wrote; a bound field shows the token's name as a chip with
 * a detach action that writes the plain number back. The separate token rows
 * those fields replaced are gone, and the rows for axes with no field stay.
 *
 * Usage: node test/apply-token-cases.mjs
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
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "HTMLInputElement",
  "HTMLSelectElement", "HTMLOptionElement", "SVGElement", "SVGSVGElement", "Event", "CustomEvent",
  "KeyboardEvent", "MouseEvent", "PointerEvent", "requestAnimationFrame", "cancelAnimationFrame", "CSS",
]) {
  if (!(key in window)) continue
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) })

/* JSDOM computes no layout longhands, so each element's computed style is a fixture; inline wins. */
const fixtures = new WeakMap()
const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
const BASE = {
  display: "block", flexDirection: "row", flexWrap: "nowrap", opacity: "1",
  backgroundColor: "rgba(0, 0, 0, 0)", color: "rgb(0, 0, 0)", borderTopStyle: "none",
  boxShadow: "none", fontFamily: "Inter", fontSize: "16px", fontWeight: "400",
  lineHeight: "24px", letterSpacing: "0px", textAlign: "left", visibility: "visible",
  mixBlendMode: "normal",
}
globalThis.getComputedStyle = (node) => {
  const values = { ...BASE, ...(fixtures.get(node) ?? {}) }
  const inline = (name) => node.style?.getPropertyValue(name) || ""
  return new Proxy(values, {
    get(target, key) {
      if (key === "getPropertyValue") return (name) => inline(name) || target[camel(name)] || ""
      if (typeof key !== "string") return undefined
      return inline(kebab(key)) || target[key] || ""
    },
  })
}

const STOCKED = {
  name: "Fixture System",
  trackingUnit: "em",
  colors: [],
  spacing: [
    { id: "spacing:sm", name: "spacing/sm", category: "spacing", values: { default: 8 }, cssVar: "--fx-space-sm" },
    { id: "spacing:md", name: "spacing/md", category: "spacing", values: { default: 16 }, cssVar: "--fx-space-md" },
  ],
  radii: [
    { id: "radius:sm", name: "radius/sm", category: "radius", values: { default: 8 }, cssVar: "--fx-radius-sm" },
    { id: "radius:md", name: "radius/md", category: "radius", values: { default: 12 }, cssVar: "--fx-radius-md" },
  ],
  textStyles: [
    {
      id: "typography:body",
      name: "Body/Default",
      category: "typography",
      values: { default: { fontSize: 16, lineHeight: 24, fontWeight: 400, letterSpacing: 0 } },
      cssVars: { fontSize: "--fx-body-size", lineHeight: "--fx-body-leading" },
    },
  ],
  uiTextStyles: [],
  effects: [],
  icons: [],
  motion: [],
  breakpoints: [],
  containerBreakpoints: [],
  responsiveMeasures: [],
  aliases: { cssVariables: [], tailwind: [] },
}

/** One bundle per catalog: `config.ts` reads the global once at module load. */
async function load(fixture, designSystem) {
  globalThis.__DESIGNLAYER_CONFIG__ = { apiBase: "/__designlayer", designSystem, host: { framework: "react", tailwind: true } }
  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: {
      contents: `
        export const __fixture = ${JSON.stringify(fixture)}
        export { fanOutWriter } from "./src/panels/inspector/multi"
        export { appearanceSection, RADIUS_EXPANDER } from "./src/panels/inspector/section-appearance"
        export { typographySection } from "./src/panels/inspector/section-typography"
        export { unifiedLayoutSection } from "./src/panels/inspector/section-unified-layout"
        export { tokenRow, matchedTokenOf } from "./src/panels/inspector/token-row"
        export { setExpanded } from "./src/panels/inspector/field"
        export { tokenPickerCss } from "./src/core/css/token-picker"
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
  return import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)
}

const surface = await load("stocked", STOCKED)

/** Two radius tokens with one value, zero-valued tokens, and colours a reset holds. */
const EDGE = {
  ...STOCKED,
  name: "Edge Fixture",
  colors: [
    { id: "color:clear", name: "Color/Clear", category: "color", values: { default: "transparent" }, cssVar: "--fx-clear" },
    { id: "color:inherit", name: "Color/Inherit", category: "color", values: { default: "inherit" }, cssVar: "--fx-inherit" },
  ],
  spacing: [
    { id: "spacing:none", name: "spacing/none", category: "spacing", values: { default: 0 }, cssVar: "--fx-space-none" },
    { id: "spacing:md", name: "spacing/md", category: "spacing", values: { default: 16 }, cssVar: "--fx-space-md" },
  ],
  radii: [
    { id: "radius:none", name: "radius/none", category: "radius", values: { default: 0 }, cssVar: "--fx-radius-none" },
    { id: "radius:card", name: "radius/card", category: "radius", values: { default: 12 }, cssVar: "--fx-radius-card" },
    { id: "radius:panel", name: "radius/panel", category: "radius", values: { default: 12 }, cssVar: "--fx-radius-panel" },
  ],
}
const edge = await load("edge", EDGE)
/** One colour token at a zero alpha in the slash syntax, alone so no other token shares its value. */
const veil = await load("veil", {
  ...STOCKED,
  name: "Veil Fixture",
  colors: [{ id: "color:veil", name: "Color/Veil", category: "color", values: { default: "rgb(0 0 0 / 0)" }, cssVar: "--fx-veil" }],
})

/** One layer per entry, all selected, the first primary, with a recording writer. */
function scene(lib, layers) {
  window.document.body.replaceChildren()
  const elements = layers.map((layer, index) => {
    const element = window.document.createElement(layer.tag ?? "div")
    if (layer.text) element.textContent = layer.text
    for (let i = 0; i < (layer.children ?? 0); i += 1) element.append(window.document.createElement("span"))
    if (layer.inline) element.setAttribute("style", layer.inline)
    if (layer.class) element.setAttribute("class", layer.class)
    fixtures.set(element, layer.style ?? {})
    element.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 50, width: 100, height: 50 })
    element.dataset.index = String(index)
    window.document.body.append(element)
    return element
  })
  const selections = elements.map((element, index) => ({
    element, tagName: element.tagName.toLowerCase(), componentName: index === 0 ? "Card" : "", source: null, key: `apply-${index}-${Math.random()}`,
  }))
  const calls = []
  // The declarations, as the cases below compare them, and apart from them the
  // token each write carries for the note (`tokens`).
  const plain = (writes) => writes.map(({ token: _token, ...write }) => write)
  const stub = {
    applyStyles: (selection, writes, summary) =>
      calls.push({ kind: "styles", selection, writes: plain(writes), tokens: writes.map((write) => write.token), summary }),
    applyStylesBatch: (edits, summary) =>
      calls.push({ kind: "batch", edits: edits.map((edit) => ({ ...edit, writes: plain(edit.writes) })), summary }),
    applyClasses: (selection, write, summary) => calls.push({ kind: "classes", selection, write, summary }),
  }
  const bridge = { elementInfo: () => null, send: () => {}, subscribe: () => () => {}, toast: () => {}, store: {} }
  const host = window.document.createElement("div")
  window.document.body.append(host)
  const context = {
    editor: { apiBase: "http://127.0.0.1:0/api", bridge, toast() {}, getState: () => ({ ...lib.getState(), selection: selections }), setState: lib.setState },
    writer: lib.fanOutWriter(stub, selections),
    selection: selections[0],
    selections,
    computed: getComputedStyle(elements[0]),
    invalidate: () => {},
  }
  return {
    elements, selections, calls, context, host,
    mount(section) {
      host.replaceChildren()
      const node = section(context)
      if (node) host.append(node)
      return this
    },
    apply: (id) => host.querySelector(`[data-de-field="design-system.${id}"]`),
  }
}

const click = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
const key = (name) => window.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true }))
const popover = () => window.document.querySelector(".de-token-popover")
const pick = (id) => click(popover().querySelector(`[data-de-choice="${id}"]`))
const closePicker = () => { if (popover()) key("Escape") }

const ROUNDED = { borderTopLeftRadius: "12px", borderTopRightRadius: "12px", borderBottomRightRadius: "12px", borderBottomLeftRadius: "12px" }
const FLEX = { display: "flex", columnGap: "16px", rowGap: "16px", paddingTop: "16px", paddingRight: "16px", paddingBottom: "16px", paddingLeft: "16px", justifyContent: "flex-start", alignItems: "flex-start" }

/* ---------- the affordance ---------- */

console.log("\nThe hexagon")

await check("a radius field ends in an Apply token button that names the property", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  const field = view.host.querySelector('[data-de-field="appearance.radius"]').closest(".de-field")
  const button = view.apply("corner-radius")
  assert.ok(button, "no token button")
  assert.equal(button.closest(".de-field"), field, "the button is not inside the radius field")
  assert.equal(field.lastElementChild, button, "the button is not at the field's end")
  assert.equal(button.getAttribute("aria-label"), "Apply token")
  assert.equal(button.getAttribute("title"), "Apply token to corner radius")
  assert.equal(button.getAttribute("aria-haspopup"), "listbox")
  assert.notEqual(button.getAttribute("tabindex"), "-1", "the button must stay in the tab order")
  assert.ok(button.querySelector("svg"), "the button draws no glyph")
})

await check("it shows on hover and keyboard focus, and always when bound", () => {
  const css = surface.tokenPickerCss.replace(/\s+/g, " ")
  assert.match(css, /\.de-tokenbind-apply \{[^}]*opacity: 0;/, "the button is not hidden at rest")
  for (const selector of [
    ".de-tokenbind:hover .de-tokenbind-apply",
    ".de-tokenbind:focus-within .de-tokenbind-apply",
    ".de-tokenbind--bound .de-tokenbind-apply",
  ]) {
    const at = css.indexOf(selector)
    assert.ok(at >= 0, `no rule for ${selector}`)
    assert.match(css.slice(at, css.indexOf("}", at)), /opacity: 1/, `${selector} does not show the button`)
  }
})

await check("a Gap field too narrow for its number, its chevron and the hexagon lets the hexagon at rest give way", () => {
  // The Gap field matches spacing/md and carries the Gap options chevron, the case the 200px panel cut.
  const view = scene(surface, [{ children: 2, style: FLEX, inline: "gap:16px" }]).mount(surface.unifiedLayoutSection)
  const hexagon = view.apply("gap")
  const field = hexagon.closest(".de-field")
  assert.ok(field.classList.contains("de-tokenbind--match"), "the Gap field does not match")
  assert.ok(field.querySelector(".de-field-trailing"), "the Gap field has no chevron")
  assert.equal(hexagon.getAttribute("title"), "Equal to Spacing/md. Apply it", "the tooltip went with the hexagon")

  const css = surface.tokenPickerCss.replace(/\s+/g, " ")
  assert.ok(css.includes(".de-tokenbind:has(.de-field-trailing):not(.de-tokenbind--bound) { container-type: inline-size; }"))
  const query = /@container \(inline-size < (\d+)px\) \{(.*?\}) \}/.exec(css)
  assert.ok(query, "no narrow-field rule")
  // A size container measures its content box, inside the 1px border: 74px
  // at the 200px inspector (a 76px column) and 91.5px at 236px (93.5px). A
  // label strip (24), the chevron (20), the hexagon (20) and a three-digit
  // value (25) need 89, so the hexagon gives way at 200px and stays at 236px.
  assert.ok(Number(query[1]) > 74 && Number(query[1]) <= 89, `the rule starts at ${query[1]}px`)
  assert.match(query[2], /\.de-tokenbind:not\(:hover, :focus-within\) \.de-tokenbind-apply:not\(\[aria-expanded="true"\]\) \{ display: none; \}/)
  // Only the hexagon gives way: the amber ink and the dotted underline are the
  // matches rule's at every width, so the narrow rule adds no sign of its own.
  assert.doesNotMatch(query[2], /text-decoration/, "the narrow field draws a sign the wide one does not")
  assert.match(css, /\.de-field\.de-tokenbind--match input,[^{]*\{ color:[^}]*text-decoration: underline dotted;/)
})

await check("a paint row's matching color keeps its six digits at 200px: the hexagon at rest gives way, the dotted underline stays", () => {
  // The color popover spells a raw color as six digits (2F56C4) on every paint
  // row and in Selection colors; at the 200px inspector those digits and the
  // matches hexagon do not fit together, and the value was cut ("2F…").
  const css = surface.tokenPickerCss.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ")
  assert.ok(css.includes(".de-token-field:has(.de-token-field-glyph) { container-type: inline-size; }"), "the token field is not a size container")
  const queries = [...css.matchAll(/@container \(inline-size < (\d+)px\) \{(.*?\}) \}/g)]
  const query = queries.find((match) => match[2].includes(".de-token-field-glyph"))
  assert.ok(query, "no narrow rule for a token field's hexagon")
  // Measured in the panel harness: 50px of content at 200px, 71px at 236px,
  // where six digits and the hexagon fit.
  assert.ok(Number(query[1]) > 50 && Number(query[1]) <= 71, `the rule starts at ${query[1]}px`)
  assert.match(query[2], /\.de-token-field:not\(:hover, :focus-visible, \[aria-expanded="true"\]\) \.de-token-field-glyph \{ display: none; \}/)
  assert.doesNotMatch(query[2], /text-decoration/, "the narrow token field draws a sign the wide one does not")
  assert.match(css, /\.de-token-field-name--match,[^{]*\{ color:[^}]*text-decoration: underline dotted;/)
})

await check("matches has one sign at every width: one rule gives a token field's name, a number field's digits and a Spacing box cell the warning ink and a dotted underline", () => {
  // At 260px a Gap field said "matches" with the hexagon at rest, and the
  // Spacing box under it said the same with a dotted underline: two signs for
  // one state. The underline is the sign everywhere; the hexagon stays where
  // it was, as the control that binds.
  const css = surface.tokenPickerCss.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ")
  const head = '.de-token-field-name--match, .de-field.de-tokenbind--match input, .de-box-cell[data-de-state="match"] {'
  const at = css.indexOf(head)
  assert.ok(at >= 0, "the three places a value matches a token are not one rule")
  assert.match(css.slice(at, css.indexOf("}", at)), /\{ color: var\(--de-color-lint-warning[^;]*; text-decoration: underline dotted; $/)
  // A rule at the top level, so no container width or media query turns it off...
  const depth = [...css.slice(0, at)].reduce((open, char) => open + (char === "{" ? 1 : char === "}" ? -1 : 0), 0)
  assert.equal(depth, 0, "the matches rule sits inside an at-rule")
  // ...and no narrow rule draws a second sign or takes this one away.
  for (const block of css.matchAll(/@container [^{]*\{(.*?\}) \}/g)) {
    assert.doesNotMatch(block[1], /text-decoration/, `a width decides the sign: ${block[0]}`)
  }
  // The hexagon is unchanged: at rest on a matching field, giving way only where it does not fit.
  assert.match(css, /\.de-tokenbind--match \.de-tokenbind-apply \{ opacity: 1; \}/)
})

await check("a field with no token axis draws no token button", () => {
  const view = scene(surface, [{ style: { opacity: "1" } }]).mount(surface.appearanceSection)
  assert.equal(view.host.querySelector('[data-de-field="appearance.opacity"]').closest(".de-field").querySelector(".de-tokenbind-apply"), null)
})

/* ---------- picking ---------- */

console.log("\nPicking a token")

await check("the button opens the list of radius tokens, aligned to the field", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  const button = view.apply("corner-radius")
  const field = button.closest(".de-field")
  field.getBoundingClientRect = () => ({ left: 100, right: 200, top: 40, bottom: 64, width: 100, height: 24 })
  click(button)
  assert.ok(popover(), "no picker opened")
  assert.equal(button.getAttribute("aria-expanded"), "true")
  assert.deepEqual([...popover().querySelectorAll('[role="option"]')].map((row) => row.getAttribute("data-de-choice")), ["radius:sm", "radius:md"])
  assert.equal(popover().style.left, "100px", "the list does not start at the field's left edge")
  assert.equal(popover().style.top, "68px", "the list is not under the field")
  closePicker()
  // A field near the window's right edge ends the list flush with its right edge.
  field.getBoundingClientRect = () => ({ left: 900, right: 1000, top: 40, bottom: 64, width: 100, height: 24 })
  click(button)
  assert.equal(popover().style.left, `${1000 - 264}px`)
  click(button)
  assert.equal(popover(), null, "pressing the button again does not close the list")
})

// The list hangs off `document.body`, not off the inspector, so hiding the
// editor (⌘.) left it over the page. See DESIGN.md, "Hidden editor".
await check("hiding the editor closes the list", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  const button = view.apply("corner-radius")
  click(button)
  assert.ok(popover(), "no picker opened")
  surface.setState({ chromeHidden: true })
  const left = popover()
  surface.setState({ chromeHidden: false })
  assert.equal(left, null, "the list stayed open over the page after the editor was hidden")
  assert.equal(button.getAttribute("aria-expanded"), "false")
})

await check("a pick writes the same declarations the old token row wrote", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  click(view.apply("corner-radius"))
  pick("radius:md")
  assert.equal(popover(), null, "the picker stayed open after the pick")
  const fromField = view.calls.at(-1)

  // The old separate control, mounted on its own against the same element.
  view.host.replaceChildren(surface.tokenRow(view.context, "corner-radius", "Corner radius"))
  click(view.host.querySelector(".de-token-field"))
  pick("radius:md")
  const fromRow = view.calls.at(-1)
  assert.deepEqual(fromField.writes, fromRow.writes)
  assert.equal(fromField.summary, fromRow.summary)
  assert.deepEqual(fromField.writes, [{ property: "border-radius", value: "var(--fx-radius-md, 12px)" }])
})

await check("a pick tells the note which token it was: name, variable and value", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  click(view.apply("corner-radius"))
  pick("radius:md")
  assert.deepEqual(view.calls.at(-1).tokens, [
    { name: "Radius/md", cssVar: "--fx-radius-md", value: "12px", utility: null },
  ])
})

await check("the keyboard walks and commits the list, and Escape returns focus to the button", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  const button = view.apply("corner-radius")
  click(button)
  key("Escape")
  assert.equal(popover(), null)
  assert.equal(window.document.activeElement, button, "focus did not come back to the token button")
  click(button)
  key("ArrowDown")
  key("Enter")
  assert.deepEqual(view.calls.at(-1).writes, [{ property: "border-radius", value: "var(--fx-radius-md, 12px)" }])
})

await check("a corner field binds its own corner", () => {
  surface.setExpanded(surface.RADIUS_EXPANDER, true)
  try {
    const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
    const button = view.apply("corner-radius-top-left")
    assert.ok(button.closest(".de-field").querySelector('[data-de-field="appearance.radius.top-left"]'))
    assert.equal(button.getAttribute("title"), "Apply token to top left radius")
    click(button)
    pick("radius:sm")
    assert.deepEqual(view.calls.at(-1).writes, [{ property: "border-top-left-radius", value: "var(--fx-radius-sm, 8px)" }])
  } finally {
    surface.setExpanded(surface.RADIUS_EXPANDER, false)
  }
})

await check("a Spacing box cell binds its one side, on every selected layer, with focus kept in the cell", () => {
  const view = scene(surface, [{ children: 2, style: FLEX }, { children: 2, style: FLEX }]).mount(surface.unifiedLayoutSection)
  const left = view.host.querySelector('[data-de-field="box.padding.left"]')
  for (const type of ["pointerdown", "pointerup"]) {
    left.dispatchEvent(new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: 10 }))
  }
  assert.ok(popover(), "the cell opened no list")
  assert.equal(window.document.activeElement, left)
  pick("spacing:md")
  const batch = view.calls.at(-1)
  assert.equal(batch.kind, "batch")
  assert.equal(batch.edits.length, 2)
  assert.deepEqual(batch.edits[0].writes, [{ property: "padding-left", value: "var(--fx-space-md, 16px)" }])
})

await check("the gap menu offers Apply token…, which opens the same list", () => {
  const view = scene(surface, [{ children: 2, style: FLEX }]).mount(surface.unifiedLayoutSection)
  const select = view.host.querySelector('select[aria-label="Gap options"]')
  const item = [...select.options].find((option) => option.value === "token")
  assert.ok(item, "the gap menu has no token entry")
  assert.equal(item.textContent, "Apply token…")
  select.value = "token"
  select.dispatchEvent(new window.Event("change", { bubbles: true }))
  assert.equal(select.value, "fixed", "the menu kept showing the action after it ran")
  assert.ok(popover(), "the menu entry opened no list")
  pick("spacing:sm")
  assert.deepEqual(view.calls.at(-1).writes, [{ property: "gap", value: "var(--fx-space-sm, 8px)" }])
})

/* ---------- bound ---------- */

console.log("\nA bound field")

const BOUND = "border-radius:var(--fx-radius-md)"

await check("shows the token's name as a chip in place of the number", () => {
  const view = scene(surface, [{ inline: BOUND, style: ROUNDED }]).mount(surface.appearanceSection)
  const button = view.apply("corner-radius")
  const field = button.closest(".de-field")
  assert.ok(field.classList.contains("de-tokenbind--bound"))
  assert.equal(field.querySelector("input"), null, "the number is still drawn")
  assert.equal(field.querySelector(".de-tokenbind-name").textContent, "Radius/md")
  assert.equal(field.querySelector(".de-tokenbind-chip").getAttribute("title"), "Corner radius: Radius/md")
  assert.equal(button.getAttribute("aria-pressed"), "true")
  assert.equal(button.getAttribute("title"), "Change corner radius token")
  click(button)
  assert.equal(popover().querySelector('[aria-selected="true"]').getAttribute("data-de-choice"), "radius:md")
  closePicker()
})

await check("a token named by a bare number shows its variable's name on the chip, split before the step so the step never clips", async () => {
  // `--radius-3` lists as 3, which on a chip reads as three pixels. The chip
  // says radius-3, and where the field is narrow the name gives way to an
  // ellipsis before the 3 does, as a path's group gives way before its leaf.
  const radii = [2, 3].map((step) => ({ id: `radius:${step}`, name: String(step), category: "radius", values: { default: step * 4 }, cssVar: `--radius-${step}` }))
  const stepped = await load("stepped", { ...STOCKED, name: "Step Fixture", radii })
  const view = scene(stepped, [{ inline: "border-radius:var(--radius-3)", style: ROUNDED }]).mount(stepped.appearanceSection)
  const field = view.apply("corner-radius").closest(".de-field")
  assert.ok(field.classList.contains("de-tokenbind--bound"))
  assert.equal(field.querySelector(".de-tokenbind-name").textContent, "radius-3")
  assert.equal(field.querySelector(".de-tokenbind-group")?.textContent, "radius-", "the step is not the part that never clips")
  assert.equal(field.querySelector(".de-tokenbind-leaf").textContent, "3")
  assert.equal(field.querySelector(".de-tokenbind-chip").getAttribute("title"), "Corner radius: radius-3")
  // A path splits where it always did.
  const path = scene(surface, [{ inline: BOUND, style: ROUNDED }]).mount(surface.appearanceSection)
  assert.equal(path.host.querySelector(".de-tokenbind-group").textContent, "Radius/")
  assert.equal(path.host.querySelector(".de-tokenbind-leaf").textContent, "md")
})

await check("Detach token writes the plain number back", () => {
  const view = scene(surface, [{ inline: BOUND, style: ROUNDED }]).mount(surface.appearanceSection)
  const detach = view.host.querySelector('[aria-label="Detach token"]')
  assert.ok(detach, "no detach action")
  assert.equal(detach.getAttribute("title"), "Detach token from corner radius")
  click(detach)
  assert.deepEqual(view.calls.at(-1).writes, [{ property: "border-radius", value: "12px" }])
})

await check("a value that only equals a token is not drawn as bound", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  assert.equal(view.host.querySelector(".de-tokenbind--bound"), null)
  assert.equal(view.host.querySelector('[data-de-field="appearance.radius"]').value, "12")
})

/* ---------- rows ---------- */

console.log("\nThe separate token rows")

await check("Appearance draws no separate radius token row", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  assert.equal(view.host.querySelector(".de-token-field"), null)
  surface.setExpanded(surface.RADIUS_EXPANDER, true)
  try {
    view.mount(surface.appearanceSection)
    assert.equal(view.host.querySelector(".de-token-field"), null, "the per-corner rows came back")
  } finally {
    surface.setExpanded(surface.RADIUS_EXPANDER, false)
  }
})

await check("the Layout section draws no gap, padding or margin token row: gap binds in its field, the rest in the Spacing box", () => {
  for (const entry of [{ children: 2, style: FLEX }, { children: 1, style: { paddingTop: "8px" } }]) {
    const view = scene(surface, [entry]).mount(surface.unifiedLayoutSection)
    const rows = [...view.host.querySelectorAll(".de-token-field")].map((node) => node.getAttribute("data-de-field"))
    assert.deepEqual(rows, [])
    assert.ok(view.host.querySelector('[data-de-field="box.padding.left"]'), "the Spacing box went missing")
  }
  const flex = scene(surface, [{ children: 2, style: FLEX }]).mount(surface.unifiedLayoutSection)
  assert.ok(flex.apply("gap"), "gap has no field binding")
})

await check("Typography keeps the text style token row", () => {
  const view = scene(surface, [{ tag: "p", text: "Hello" }]).mount(surface.typographySection)
  assert.ok(view.host.querySelector('.de-token-field[data-de-field="design-system.text-style"]'))
})

/* ---------- multi-selection ---------- */

console.log("\nMulti-selection")

await check("a pick reaches every selected layer as one batch", () => {
  const view = scene(surface, [{ style: ROUNDED }, { style: ROUNDED }, { style: ROUNDED }]).mount(surface.appearanceSection)
  click(view.apply("corner-radius"))
  pick("radius:sm")
  const call = view.calls.at(-1)
  assert.equal(call.kind, "batch")
  assert.deepEqual(call.edits.map((edit) => edit.selection.element.dataset.index), ["0", "1", "2"])
  for (const edit of call.edits) assert.deepEqual(edit.writes, [{ property: "border-radius", value: "var(--fx-radius-sm, 8px)" }])
})

await check("the chip shows only when every selected layer is bound to the same token", () => {
  const same = scene(surface, [{ inline: BOUND, style: ROUNDED }, { inline: BOUND, style: ROUNDED }]).mount(surface.appearanceSection)
  assert.ok(same.host.querySelector(".de-tokenbind--bound"))
  const mixed = scene(surface, [{ inline: BOUND, style: ROUNDED }, { style: ROUNDED }]).mount(surface.appearanceSection)
  assert.equal(mixed.host.querySelector(".de-tokenbind--bound"), null)
})


/* ---------- a value equal to a token ---------- */

console.log("\nA typed-in value equal to one token")

const radiusField = (view) => view.host.querySelector('[data-de-field="appearance.radius"]').closest(".de-field")
const matchOf = (view) => radiusField(view).getAttribute("data-de-match")

/** A stylesheet for one case, gone after it. */
function withStyle(css, run) {
  const style = window.document.createElement("style")
  style.textContent = css
  window.document.head.append(style)
  try {
    return run()
  } finally {
    style.remove()
  }
}

await check("an inline number equal to one token takes the warning ink and keeps the hexagon showing", () => {
  const view = scene(surface, [{ inline: "border-radius:12px", style: ROUNDED }]).mount(surface.appearanceSection)
  const field = radiusField(view)
  assert.ok(field.classList.contains("de-tokenbind--match"), "the field is not in the matches state")
  assert.equal(field.getAttribute("data-de-match"), "radius:md")
  assert.equal(field.querySelector("input").value, "12", "the number is no longer drawn")
  const button = view.apply("corner-radius")
  assert.equal(button.getAttribute("aria-label"), "Equal to Radius/md. Apply it")
  assert.equal(button.getAttribute("title"), "Equal to Radius/md. Apply it")
  assert.equal(button.getAttribute("aria-pressed"), null, "a match is not a binding")
})

await check("the hexagon opens the list on that token, active but not checked, and Enter binds it", () => {
  const view = scene(surface, [{ inline: "border-radius:12px", style: ROUNDED }]).mount(surface.appearanceSection)
  click(view.apply("corner-radius"))
  const active = popover().querySelector('[data-active="true"]')
  assert.equal(active.getAttribute("data-de-choice"), "radius:md", "the list did not open on the equal token")
  assert.equal(popover().querySelector('[aria-selected="true"]'), null, "the equal token is checked as if bound")
  key("Enter")
  assert.deepEqual(view.calls.at(-1).writes, [{ property: "border-radius", value: "var(--fx-radius-md, 12px)" }])
})

await check("the matches state paints the digits in lint-warning and shows the hexagon at rest", () => {
  const css = surface.tokenPickerCss.replace(/\s+/g, " ")
  const at = css.indexOf(".de-tokenbind--match .de-tokenbind-apply")
  assert.ok(at >= 0, "no rule shows the hexagon on a matching field")
  assert.match(css.slice(at, css.indexOf("}", at)), /opacity: 1/)
  assert.match(css, /\.de-field\.de-tokenbind--match input,[^{]*\{ color: var\(--de-color-lint-warning/)
  assert.match(css, /\.de-token-field-name--match,/)
  // A token field's hexagon takes the number field's resting ink and never shrinks out of a narrow field.
  assert.match(css, /\.de-token-field-glyph \{ flex: none; display: flex; color: var\(--de-color-text-muted/)
})

await check("a value only the computed style equals keeps its old look", () => {
  const view = scene(surface, [{ style: ROUNDED }]).mount(surface.appearanceSection)
  assert.equal(matchOf(view), null)
  assert.equal(view.apply("corner-radius").getAttribute("aria-label"), "Apply token")
})

await check("a utility, a variant, or an unknown variable may be the system's own, so it keeps the old look", () => {
  for (const layer of [
    { class: "rounded-lg", style: ROUNDED },
    { class: "md:rounded-[12px]", style: ROUNDED },
    { inline: "border-radius:var(--brand-corner)", style: ROUNDED },
  ]) {
    const view = scene(surface, [layer]).mount(surface.appearanceSection)
    assert.equal(matchOf(view), null, `${JSON.stringify(layer)} shows as off-system`)
  }
  // Tailwind v3 compiles the scale to literals, so the rule alone would read as typed in.
  withStyle(".rounded-lg { border-radius: 12px; }", () => {
    const view = scene(surface, [{ class: "rounded-lg", style: ROUNDED }]).mount(surface.appearanceSection)
    assert.equal(matchOf(view), null, "a scale utility's compiled literal shows as off-system")
  })
})

await check("an arbitrary class proves the value is typed in; a stylesheet literal does not", () => {
  const arbitrary = scene(surface, [{ class: "rounded-[12px]", style: ROUNDED }]).mount(surface.appearanceSection)
  assert.equal(matchOf(arbitrary), "radius:md")
  // Only the two literals the editor reads may show the state: a rule's
  // literal can be overridden by a rule nobody walked.
  withStyle(".card { border-radius: 12px; }", () => {
    const view = scene(surface, [{ class: "card", style: ROUNDED }]).mount(surface.appearanceSection)
    assert.equal(matchOf(view), null, "a stylesheet literal showed the matches state")
  })
  withStyle(".card { border-radius: var(--fx-radius-md); }", () => {
    const view = scene(surface, [{ class: "card", style: ROUNDED }]).mount(surface.appearanceSection)
    assert.equal(view.host.querySelector("[data-de-match]"), null, "a rule's var() showed the matches state")
  })
})

await check("zero, transparent and other resets never match, even when a token holds them", () => {
  const ZERO = { borderTopLeftRadius: "0px", borderTopRightRadius: "0px", borderBottomRightRadius: "0px", borderBottomLeftRadius: "0px" }
  for (const inline of ["border-radius:0px", "border-radius:0", "border-radius:0rem"]) {
    const view = scene(edge, [{ inline, style: ZERO }]).mount(edge.appearanceSection)
    assert.equal(matchOf(view), null, `${inline} shows as off-system`)
  }
  // Each of these is a colour token in the edge catalog, so only the gate keeps
  // them plain. jsdom drops `none`, `auto` and `normal` from an inline colour,
  // so only the keyword it keeps is tried here.
  for (const value of ["transparent", "inherit"]) {
    const view = scene(edge, [{ inline: `background-color:${value}` }])
    view.host.replaceChildren(edge.tokenRow(view.context, "fill-color", "Fill"))
    assert.equal(view.host.querySelector(".de-token-field-name--match"), null, `${value} shows as off-system`)
  }
  // jsdom rewrites an inline slash colour to rgba(); a class keeps it as typed.
  const clear = scene(veil, [{ class: "bg-[rgb(0_0_0_/_0)]", style: { backgroundColor: "rgb(0 0 0 / 0)" } }])
  clear.host.replaceChildren(veil.tokenRow(clear.context, "fill-color", "Fill"))
  assert.equal(clear.host.querySelector(".de-token-field-name--match"), null, "a zero alpha in the slash syntax shows as off-system")
})

await check("matchedTokenOf gives Selection colors the gate the Fill row uses", () => {
  const typed = scene(surface, [{ inline: "border-radius:12px", style: ROUNDED }])
  assert.equal(surface.matchedTokenOf(typed.selections[0], "corner-radius")?.id, "radius:md")
  const bound = scene(surface, [{ inline: "border-radius:var(--fx-radius-md)", style: ROUNDED }])
  assert.equal(surface.matchedTokenOf(bound.selections[0], "corner-radius"), null, "a binding read as a match")
  const unknown = scene(surface, [{ style: ROUNDED }])
  assert.equal(surface.matchedTokenOf(unknown.selections[0], "corner-radius"), null, "a value with no known raw form matched")
})

await check("two equal tokens stay plain, with the hint that names both", () => {
  const view = scene(edge, [{ inline: "border-radius:12px", style: ROUNDED }]).mount(edge.appearanceSection)
  assert.equal(matchOf(view), null)
  view.host.replaceChildren(edge.tokenRow(view.context, "corner-radius", "Corner radius"))
  assert.equal(view.host.querySelector(".de-token-field-name--match"), null)
  assert.match(view.host.textContent, /Could be Radius\/card or Radius\/panel\. They share this value/)
})

await check("several layers match only when every one equals the same token", () => {
  const same = scene(surface, [{ inline: "border-radius:12px", style: ROUNDED }, { inline: "border-radius:12px", style: ROUNDED }])
  assert.equal(matchOf(same.mount(surface.appearanceSection)), "radius:md")
  const unknown = scene(surface, [{ inline: "border-radius:12px", style: ROUNDED }, { style: ROUNDED }])
  assert.equal(matchOf(unknown.mount(surface.appearanceSection)), null, "a layer with no known raw form was counted")
  const SMALL = { borderTopLeftRadius: "8px", borderTopRightRadius: "8px", borderBottomRightRadius: "8px", borderBottomLeftRadius: "8px" }
  const two = scene(surface, [{ inline: "border-radius:12px", style: ROUNDED }, { inline: "border-radius:8px", style: SMALL }])
  assert.equal(matchOf(two.mount(surface.appearanceSection)), null, "two different tokens read as one match")
})

/*
 * Bound, matches and plain differ without colour: bound names the token, a
 * match keeps the raw value and adds the hexagon, plain keeps the raw value
 * alone. The token's name in a match lives only in the tooltip and the
 * accessible name.
 */
const looks = (view) => {
  const field = view.host.querySelector(".de-token-field")
  const name = field.querySelector(".de-token-field-name")
  const glyph = field.querySelector(".de-token-field-glyph")
  return { field, name, glyph, text: name.textContent, className: name.className, title: name.getAttribute("title") }
}

await check("a token field keeps the raw value in the warning ink, adds the hexagon, says the token, and opens on it", () => {
  const view = scene(surface, [{ inline: "border-radius:12px", style: ROUNDED }])
  view.host.replaceChildren(surface.tokenRow(view.context, "corner-radius", "Corner radius"))
  const { field, name, glyph, text, className, title } = looks(view)
  assert.equal(className, "de-token-field-name de-token-field-name--match", "the name is not in the matches state")
  assert.equal(text, "12px", "a match names the token instead of the raw value")
  assert.equal(title, "Equal to Radius/md, not bound. Pick it to use the token")
  assert.equal(field.getAttribute("aria-label"), "Corner radius token, equal to Radius/md, not bound")
  assert.ok(glyph, "a match draws no hexagon")
  assert.equal(glyph.getAttribute("aria-hidden"), "true", "the hexagon is announced as a second control")
  assert.equal(glyph.getAttribute("title"), title, "the hexagon's tooltip does not name the token")
  // The number field's Apply token glyph, at its size.
  const svg = glyph.querySelector("svg")
  assert.equal(svg?.getAttribute("data-de-glyph"), "Variable", "the mark is not the Apply token hexagon")
  assert.equal(svg.getAttribute("width"), "16", "the hexagon is not the Apply token button's size")
  assert.equal(field.querySelectorAll("button, [tabindex]").length, 0, "the hexagon is a Tab stop inside the field")
  assert.equal(glyph, field.lastElementChild, "the hexagon is not at the field's end")
  click(field)
  assert.equal(popover().querySelector('[data-active="true"]').getAttribute("data-de-choice"), "radius:md")
  assert.equal(popover().querySelector('[aria-selected="true"]'), null)
  key("Enter")
  assert.deepEqual(view.calls.at(-1).writes, [{ property: "border-radius", value: "var(--fx-radius-md, 12px)" }])
})

await check("a token field whose raw form is unknown names the token as before", () => {
  const view = scene(surface, [{ style: ROUNDED }])
  view.host.replaceChildren(surface.tokenRow(view.context, "corner-radius", "Corner radius"))
  const { name, glyph, title } = looks(view)
  assert.equal(name.className, "de-token-field-name")
  assert.equal(name.textContent, "Radius/md")
  assert.equal(title, "Radius/md")
  assert.equal(glyph, null, "a binding draws the matches hexagon")
  assert.equal(view.host.querySelector(".de-token-field").getAttribute("aria-label"), "Corner radius token")
})


console.log("\nA raw value")

await check("a plain value reads at full ink, and only a dash or Mixed stays muted", () => {
  const FIVE = { borderTopLeftRadius: "5px", borderTopRightRadius: "5px", borderBottomRightRadius: "5px", borderBottomLeftRadius: "5px" }
  const plain = scene(surface, [{ inline: "border-radius:5px", style: FIVE }])
  plain.host.replaceChildren(surface.tokenRow(plain.context, "corner-radius", "Corner radius"))
  const name = plain.host.querySelector(".de-token-field-name")
  assert.equal(name.textContent, "5px")
  assert.equal(name.className, "de-token-field-name de-token-field-name--plain", "a real value is drawn as unset")
  assert.equal(name.getAttribute("title"), "5px")
  assert.equal(plain.host.querySelector(".de-token-field-glyph"), null, "a plain value draws the hexagon")
  const MIXED_CORNERS = { ...FIVE, borderTopLeftRadius: "12px" }
  const mixed = scene(surface, [{ style: MIXED_CORNERS }])
  mixed.host.replaceChildren(surface.tokenRow(mixed.context, "corner-radius", "Corner radius"))
  const muted = mixed.host.querySelector(".de-token-field-name")
  assert.equal(muted.textContent, "Mixed")
  assert.ok(muted.classList.contains("de-token-field-name--unset"), "Mixed is not muted")
  const css = surface.tokenPickerCss.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ")
  assert.doesNotMatch(css, /\.de-token-field-name--plain \{/, "a raw value still has its own (muted) ink")
  assert.match(css, /\.de-token-field-name--unset \{ color: var\(--de-color-text-muted/)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
