/**
 * The Layout / Auto layout section, on Figma's rows.
 *
 * Pins what each control WRITES, because the writes are what reach the host's
 * source and a refactor of the rows can quietly change them:
 *
 *  - the title says `Auto layout` only for a box that lays out its children,
 *    and the header toggle and Shift+A add and remove it through one path;
 *  - Flow is No auto layout / Vertical / Horizontal / Grid, and Wrap is a separate
 *    toggle that writes `flex-wrap`;
 *  - the gap menu's Auto is `justify-content: space-between`, and the field
 *    then reads Auto;
 *  - padding is the Spacing box's (`box-model-cases.mjs`), not a row here;
 *  - Clip content writes `overflow`;
 *  - the aspect lock scales the other axis on commit.
 *
 * Usage: node test/layout-section-cases.mjs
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
  "HTMLSelectElement", "SVGElement", "SVGSVGElement", "Event", "CustomEvent", "KeyboardEvent",
  "MouseEvent", "PointerEvent", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}

/*
 * JSDOM computes none of the flex or grid longhands, so every element's
 * computed style is served from a fixture map. A property the section asks for
 * and the fixture does not set reads as the empty string, as a browser's
 * unset longhand never would, so a missing fixture shows up as a wrong value.
 */
const styles = new WeakMap()
function computedFor(values) {
  const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
  const style = { display: "block", flexDirection: "row", flexWrap: "nowrap", ...values }
  return new Proxy(style, {
    get(target, key) {
      if (key === "getPropertyValue") return (name) => target[camel(name)] ?? ""
      return target[key] ?? ""
    },
  })
}
globalThis.getComputedStyle = (node) => styles.get(node) ?? computedFor({})
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) })

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export {
        autoLayoutRows, autoLayoutToggle, clipContentRow, flowRow, layoutTitle,
      } from "./src/panels/inspector/section-autolayout"
      export { sizeControls } from "./src/panels/inspector/section-layout"
      export { unifiedLayoutSection } from "./src/panels/inspector/section-unified-layout"
      export { disclosure, forgetSectionFold, isExpanded, numberField, setExpanded, panelFlag, setPanelFlag } from "./src/panels/inspector/field"
      export { matchShortcut } from "./src/core/keymap"
      export { runCommand } from "./src/core/commands"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const layout = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

/* ---------- fixture ---------- */

/**
 * One selected element with `children` kids, its computed style, and a writer
 * that records every write. `parent` is the parent's computed style.
 */
function scene({ style = {}, children = 2, parent = {}, rect = { width: 200, height: 100 }, tag = "div" } = {}) {
  window.document.body.replaceChildren()
  const outer = window.document.createElement("div")
  const element = tag === "svg"
    ? window.document.createElementNS("http://www.w3.org/2000/svg", "svg")
    : window.document.createElement(tag)
  for (let i = 0; i < children; i += 1) element.append(window.document.createElement("span"))
  outer.append(element)
  window.document.body.append(outer)
  styles.set(outer, computedFor(parent))
  const computed = computedFor(style)
  styles.set(element, computed)
  element.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, ...rect })

  const writes = []
  let invalidated = 0
  const selection = { element, tagName: "div", componentName: "Fixture", source: null, key: "k" }
  const context = {
    editor: { getState: () => ({ selection: [selection] }), bridge: { elementInfo: () => null } },
    writer: {
      applyStyles: (_selection, list, summary) => writes.push({ list, summary }),
    },
    selection,
    computed,
    invalidate: () => {
      invalidated += 1
    },
  }
  return { context, element, writes, invalidated: () => invalidated }
}

const flat = (writes) => Object.fromEntries(writes.flatMap((entry) => entry.list.map((w) => [w.property, w.value])))
const byLabel = (root, label) => root.querySelector(`[aria-label="${label}"]`)
const field = (root, id) => root.querySelector(`[data-de-field="${id}"]`)

function commit(input, value) {
  input.value = String(value)
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
}

function pick(select, value) {
  select.value = value
  select.dispatchEvent(new window.Event("change", { bubbles: true }))
}

const FLEX_ROW = { display: "flex", flexDirection: "row", justifyContent: "flex-start", alignItems: "center", columnGap: "16px", rowGap: "16px" }

/* ---------- title and add / remove ---------- */

console.log("\nTitle and the add / remove toggle")

await check("a box that does not lay out its children is titled Layout", () => {
  const { context } = scene()
  assert.equal(layout.layoutTitle(context), "Layout")
})

await check("a flex or grid box with children is titled Auto layout", () => {
  assert.equal(layout.layoutTitle(scene({ style: FLEX_ROW }).context), "Auto layout")
  assert.equal(layout.layoutTitle(scene({ style: { display: "grid" } }).context), "Auto layout")
})

await check("the header toggle adds auto layout as a horizontal flex box", () => {
  const { context, writes } = scene()
  const toggle = layout.autoLayoutToggle(context)
  assert.equal(toggle.getAttribute("aria-label"), "Add auto layout")
  assert.equal(toggle.getAttribute("aria-pressed"), "false")
  toggle.click()
  assert.deepEqual(flat(writes), { display: "flex", "flex-direction": "row" })
})

await check("the header toggle removes auto layout by writing display block", () => {
  const { context, writes } = scene({ style: FLEX_ROW })
  const toggle = layout.autoLayoutToggle(context)
  assert.equal(toggle.getAttribute("aria-label"), "Remove auto layout")
  assert.equal(toggle.getAttribute("aria-pressed"), "true")
  toggle.click()
  assert.deepEqual(flat(writes), { display: "block" })
})

/*
 * Auto layout keeps the box's outer display type. `display: block` on an
 * `inline-flex` button, or `flex` on an inline badge, moved it onto a line of
 * its own: a change nobody asked for, and not what a developer would write.
 */
await check("Remove auto layout on inline-flex writes inline-block", () => {
  const { context, writes } = scene({ style: { ...FLEX_ROW, display: "inline-flex" } })
  layout.autoLayoutToggle(context).click()
  assert.deepEqual(flat(writes), { display: "inline-block" })
  const grid = scene({ style: { display: "inline-grid" } })
  layout.autoLayoutToggle(grid.context).click()
  assert.deepEqual(flat(grid.writes), { display: "inline-block" })
})

await check("Add auto layout on inline-block writes inline-flex, and Grid writes inline-grid", () => {
  const { context, writes } = scene({ style: { display: "inline-block" } })
  layout.autoLayoutToggle(context).click()
  assert.deepEqual(flat(writes), { display: "inline-flex", "flex-direction": "row" })
  const inline = scene({ style: { display: "inline" } })
  const row = layout.flowRow(inline.context)
  row.querySelector('[aria-label="Grid"]').click()
  assert.deepEqual(flat(inline.writes), { display: "inline-grid" })
})

await check("⇧A on an inline-block writes inline-flex; a block still gets flex", () => {
  const { context, writes } = scene({ style: { display: "inline-block" } })
  layout.unifiedLayoutSection(context)
  assert.equal(layout.runCommand("layout.auto.add"), true)
  assert.deepEqual(flat(writes), { display: "inline-flex", "flex-direction": "row" })
  const block = scene({ style: { display: "block" } })
  layout.unifiedLayoutSection(block.context)
  layout.runCommand("layout.auto.add")
  assert.deepEqual(flat(block.writes), { display: "flex", "flex-direction": "row" })
})

await check("a leaf gets no add toggle", () => {
  assert.equal(layout.autoLayoutToggle(scene({ children: 0 }).context), null)
})

await check("Shift+A and Option+Shift+A are bound to add and remove", () => {
  const press = (init) => layout.matchShortcut(new window.KeyboardEvent("keydown", init))?.command
  assert.equal(press({ key: "A", code: "KeyA", shiftKey: true }), "layout.auto.add")
  assert.equal(press({ key: "Å", code: "KeyA", shiftKey: true, altKey: true }), "layout.auto.remove")
})

await check("the section registers the commands against the current selection", async () => {
  const { context, writes } = scene()
  layout.unifiedLayoutSection(context)
  assert.equal(layout.runCommand("layout.auto.add"), true)
  assert.deepEqual(flat(writes), { display: "flex", "flex-direction": "row" })

  // A selection the panel no longer shows is not written to.
  const stale = scene({ style: FLEX_ROW })
  layout.unifiedLayoutSection(stale.context)
  stale.context.editor.getState = () => ({ selection: [] })
  layout.runCommand("layout.auto.remove")
  assert.equal(stale.writes.length, 0)
})

/* ---------- flow and wrap ---------- */

console.log("\nFlow and Wrap")

await check("Flow offers Figma's four flows in Figma's order", () => {
  const row = layout.flowRow(scene().context)
  const labels = [...row.querySelectorAll(".de-iseg button")].map((b) => b.getAttribute("aria-label"))
  assert.deepEqual(labels, ["No auto layout", "Vertical", "Horizontal", "Grid"])
  assert.equal(row.querySelector(".de-prow-caption").textContent, "Flow")
})

await check("Grid writes display grid, Vertical writes a column with no wrap", () => {
  const grid = scene()
  byLabel(layout.flowRow(grid.context), "Grid").click()
  assert.deepEqual(flat(grid.writes), { display: "grid" })

  const vertical = scene({ style: { ...FLEX_ROW, flexWrap: "wrap" } })
  byLabel(layout.flowRow(vertical.context), "Vertical").click()
  assert.deepEqual(flat(vertical.writes), { display: "flex", "flex-direction": "column", "flex-wrap": "nowrap" })
})

await check("Wrap is a column-3 toggle that writes flex-wrap, not a fourth flow", () => {
  const { context, writes } = scene({ style: FLEX_ROW })
  const row = layout.flowRow(context)
  const wrap = row.querySelector(".de-prow-trail [aria-label='Wrap']")
  assert.ok(wrap, "no Wrap toggle in the trailing column")
  assert.equal(wrap.getAttribute("aria-pressed"), "false")
  wrap.click()
  assert.deepEqual(flat(writes), { "flex-wrap": "wrap" })

  const wrapped = scene({ style: { ...FLEX_ROW, flexWrap: "wrap" } })
  const again = layout.flowRow(wrapped.context).querySelector("[aria-label='Wrap']")
  assert.equal(again.getAttribute("aria-pressed"), "true")
  again.click()
  assert.deepEqual(flat(wrapped.writes), { "flex-wrap": "nowrap" })
})

await check("Wrap is disabled on a vertical stack and absent on freeform and grid", () => {
  const vertical = layout.flowRow(scene({ style: { ...FLEX_ROW, flexDirection: "column" } }).context)
  assert.equal(byLabel(vertical, "Wrap").disabled, true)
  assert.equal(byLabel(layout.flowRow(scene().context), "Wrap"), null)
  assert.equal(byLabel(layout.flowRow(scene({ style: { display: "grid" } }).context), "Wrap"), null)
})

/* ---------- alignment and gap ---------- */

console.log("\nAlignment and Gap")

await check("Alignment and Gap share one row with a caption each, and no Packed control", () => {
  const [row] = layout.autoLayoutRows(scene({ style: FLEX_ROW }).context)
  const captions = [...row.querySelectorAll(".de-prow-caption")].map((n) => n.textContent)
  assert.deepEqual(captions, ["Alignment", "Gap"])
  assert.ok(row.querySelector(".de-pad"))
  assert.ok(field(row, "autolayout.gap"))
  const text = row.textContent
  assert.ok(!text.includes("Packed") && !text.includes("Space between"), "the old distribution switch is back")
})

await check("the gap menu's Auto writes space-between", () => {
  const { context, writes } = scene({ style: FLEX_ROW })
  const [row] = layout.autoLayoutRows(context)
  const menu = byLabel(row, "Gap options")
  assert.deepEqual([...menu.options].map((o) => o.textContent), ["16", "Auto"])
  pick(menu, "auto")
  assert.deepEqual(flat(writes), { "justify-content": "space-between" })
})

await check("with Auto on the gap field reads Auto, and a typed gap turns it off", () => {
  const { context, writes } = scene({ style: { ...FLEX_ROW, justifyContent: "space-between" } })
  const [row] = layout.autoLayoutRows(context)
  const input = field(row, "autolayout.gap")
  assert.equal(input.value, "")
  assert.equal(input.placeholder, "Auto")
  assert.equal(byLabel(row, "Gap options").value, "auto")
  commit(input, 12)
  assert.deepEqual(flat(writes), { gap: "12px", "justify-content": "flex-start" })
})

await check("a pad cell keeps space-between on the main axis while Auto is on", () => {
  const { context, writes } = scene({ style: { ...FLEX_ROW, justifyContent: "space-between" } })
  const [row] = layout.autoLayoutRows(context)
  row.querySelectorAll(".de-pad-cell")[8].click()
  assert.deepEqual(flat(writes), { "justify-content": "space-between", "align-items": "flex-end" })
})

/*
 * Under Auto spacing the pad marked the start cell, as if the children were
 * packed there while they were spread. It marks the whole line now.
 */
await check("under Auto spacing the pad marks the whole line through the cross-axis place", () => {
  const pressed = (row) =>
    [...row.querySelectorAll(".de-pad-cell")].flatMap((cell, index) => (cell.getAttribute("aria-pressed") === "true" ? [index] : []))

  const [row] = layout.autoLayoutRows(scene({ style: { ...FLEX_ROW, justifyContent: "space-between", alignItems: "center" } }).context)
  assert.deepEqual(pressed(row), [3, 4, 5], "a spread row does not mark its middle row")
  assert.equal(row.querySelector(".de-pad").getAttribute("aria-description"), "Spread along the row. Pick where they sit across it.")

  const [column] = layout.autoLayoutRows(
    scene({ style: { ...FLEX_ROW, flexDirection: "column", justifyContent: "space-between", alignItems: "flex-end" } }).context
  )
  assert.deepEqual(pressed(column), [2, 5, 8], "a spread column does not mark its end column")
  assert.equal(column.querySelector(".de-pad").getAttribute("aria-description"), "Spread along the column. Pick where they sit across it.")

  const [packed] = layout.autoLayoutRows(scene({ style: FLEX_ROW }).context)
  assert.deepEqual(pressed(packed), [3], "a packed row marks more than its one cell")
  assert.equal(packed.querySelector(".de-pad").hasAttribute("aria-description"), false)

  // Two layers spread on different cross places: Mixed, so no cell is marked.
  const mixed = scene({ style: { ...FLEX_ROW, justifyContent: "space-between" } })
  const other = window.document.createElement("div")
  other.append(window.document.createElement("span"))
  window.document.body.append(other)
  styles.set(other, computedFor({ ...FLEX_ROW, justifyContent: "space-between", alignItems: "flex-start" }))
  const second = { element: other, tagName: "div", componentName: "Fixture", source: null, key: "k2" }
  mixed.context.selections = [mixed.context.selection, second]
  assert.deepEqual(pressed(layout.autoLayoutRows(mixed.context)[0]), [])
})

/*
 * Nine Tab stops took a keyboard user nine presses to pass one control, and
 * the arrows did nothing. The pad is one stop now and the arrows move the
 * choice; focus is on the new cell, by its id, when the panel rebuilds.
 */
await check("the pad is one Tab stop, the arrows move the choice, and focus lands on it for the rebuild", () => {
  const mount = (style) => {
    const view = scene({ style })
    const [row] = layout.autoLayoutRows(view.context)
    window.document.body.append(row)
    const cells = [...row.querySelectorAll(".de-pad-cell")]
    // What the panel's rebuild reads: the focused control's id, at the write.
    const focusAtWrite = []
    view.context.writer.applyStyles = (_selection, list, summary) => {
      focusAtWrite.push(window.document.activeElement?.getAttribute("data-de-field"))
      view.writes.push({ list, summary })
    }
    return { ...view, cells, focusAtWrite }
  }
  const stops = (cells) => cells.flatMap((cell, index) => (cell.getAttribute("tabindex") === "0" ? [index] : []))
  const key = (cell, name, init = {}) => {
    const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init })
    cell.dispatchEvent(event)
    return event
  }

  const packed = mount(FLEX_ROW)
  assert.deepEqual(stops(packed.cells), [3], "the pad is not one Tab stop on its chosen cell")
  assert.ok(packed.cells.every((cell, index) => index === 3 || cell.getAttribute("tabindex") === "-1"))

  // The canvas already ignores keys from chrome (`isChromeEvent`); the pad also
  // keeps its arrows from reaching any other listener.
  let leaked = 0
  const spy = () => (leaked += 1)
  window.addEventListener("keydown", spy)
  try {
    packed.cells[3].focus()
    const right = key(packed.cells[3], "ArrowRight")
    assert.equal(right.defaultPrevented, true)
    assert.deepEqual(flat(packed.writes), { "justify-content": "center", "align-items": "center" })
    assert.deepEqual(packed.focusAtWrite, ["autolayout.pad.4"], "focus was not on the picked cell when the panel rebuilt")
    assert.equal(window.document.activeElement, packed.cells[4])
    assert.deepEqual(stops(packed.cells), [4], "the Tab stop did not follow focus")

    // Nothing wraps: Left from the first column, Down from the last row.
    const edge = mount(FLEX_ROW)
    edge.cells[3].focus()
    key(edge.cells[3], "ArrowLeft")
    key(edge.cells[3], "ArrowRight", { shiftKey: true })
    assert.equal(edge.writes.length, 0, "an arrow off the pad's edge, or a modified arrow, picked a cell")
    assert.equal(window.document.activeElement, edge.cells[3])
    key(edge.cells[3], "ArrowUp")
    assert.deepEqual(flat(edge.writes), { "justify-content": "flex-start", "align-items": "flex-start" })
    edge.writes.length = 0
    edge.cells[8].focus()
    key(edge.cells[8], "ArrowDown")
    assert.equal(edge.writes.length, 0)
    assert.equal(leaked, 0, "an arrow on the pad reached the window")
  } finally {
    window.removeEventListener("keydown", spy)
  }

  // Along a spread line the marks are already true: an arrow moves focus only.
  const spread = mount({ ...FLEX_ROW, justifyContent: "space-between" })
  assert.deepEqual(stops(spread.cells), [3], "the stop is not the first marked cell of the line")
  spread.cells[3].focus()
  key(spread.cells[3], "ArrowRight")
  assert.equal(spread.writes.length, 0, "moving along the spread line wrote a change")
  assert.equal(window.document.activeElement, spread.cells[4])
  key(spread.cells[4], "ArrowDown")
  assert.deepEqual(flat(spread.writes), { "justify-content": "space-between", "align-items": "flex-end" })
  assert.deepEqual(spread.focusAtWrite, ["autolayout.pad.7"])
})

await check("a grid shows columns, rows, column gap and row gap", () => {
  const { context, writes } = scene({
    style: { display: "grid", gridTemplateColumns: "100px 100px", gridTemplateRows: "40px 40px", columnGap: "8px", rowGap: "4px" },
  })
  const [row] = layout.autoLayoutRows(context)
  assert.deepEqual([...row.querySelectorAll(".de-prow-caption")].map((n) => n.textContent), ["Grid", "Gap"])
  assert.equal(field(row, "autolayout.grid-template-columns").value, "2")
  assert.equal(field(row, "autolayout.row-gap").value, "4")
  commit(field(row, "autolayout.column-gap"), 12)
  commit(field(row, "autolayout.grid-template-columns"), 3)
  assert.deepEqual(flat(writes), { "column-gap": "12px", "grid-template-columns": "repeat(3, minmax(0, 1fr))" })
})

/* ---------- padding ---------- */

console.log("\nPadding")

const PADDED = { ...FLEX_ROW, paddingTop: "20px", paddingBottom: "20px", paddingLeft: "24px", paddingRight: "24px" }

await check("the auto-layout rows hold only alignment and gap: padding is the Spacing box's", () => {
  const rows = layout.autoLayoutRows(scene({ style: PADDED }).context)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].getAttribute("data-de-row"), "autolayout.alignment")
  assert.equal(rows[0].querySelector('[data-de-field^="autolayout.padding"]'), null)
})

/* ---------- clip content ---------- */

console.log("\nClip content")

await check("Clip content writes overflow hidden and visible", () => {
  const off = scene({ style: { overflow: "visible", overflowX: "visible" } })
  const box = field(layout.clipContentRow(off.context), "autolayout.clip")
  assert.equal(box.checked, false)
  box.checked = true
  box.dispatchEvent(new window.Event("change"))
  assert.deepEqual(flat(off.writes), { overflow: "hidden" })

  const on = scene({ style: { overflow: "hidden", overflowX: "hidden" } })
  const checked = field(layout.clipContentRow(on.context), "autolayout.clip")
  assert.equal(checked.checked, true)
  checked.checked = false
  checked.dispatchEvent(new window.Event("change"))
  assert.deepEqual(flat(on.writes), { overflow: "visible" })
})

await check("a leaf has no Clip content row", () => {
  assert.equal(layout.clipContentRow(scene({ children: 0 }).context), null)
})

/* ---------- resizing ---------- */

console.log("\nDimensions, Resizing and the aspect lock")

await check("the size row is Dimensions outside auto layout and Resizing inside it", () => {
  const caption = (row) => row.querySelector(".de-prow-caption").textContent
  assert.equal(caption(layout.sizeControls(scene({ children: 0 }).context)), "Dimensions")
  assert.equal(caption(layout.sizeControls(scene({ style: FLEX_ROW }).context)), "Resizing")
  assert.equal(caption(layout.sizeControls(scene({ children: 0, parent: FLEX_ROW }).context)), "Resizing")
})

await check("each axis shows its mode word and picks Fixed, Hug or Fill from a menu", () => {
  const { context, element, writes } = scene({ children: 0 })
  element.style.width = "100%"
  const row = layout.sizeControls(context)
  const menu = byLabel(row, "Horizontal resizing: Fill container")
  assert.ok(menu, "the width menu does not name its mode")
  assert.equal(menu.closest(".de-lay-menu").textContent.startsWith("Fill"), true)
  assert.deepEqual([...menu.options].map((o) => o.textContent), ["Fixed width", "Hug contents", "Fill container"])
  pick(menu, "hug")
  assert.deepEqual(flat(writes), { width: "fit-content" })
})

await check("a row stretched across a vertical list reads Fill", () => {
  const { context } = scene({ children: 0, parent: { display: "flex", flexDirection: "column", alignItems: "normal" } })
  styles.get(context.selection.element).alignSelf = "stretch"
  const row = layout.sizeControls(context)
  assert.ok(byLabel(row, "Horizontal resizing: Fill container"))
})

/*
 * Width read Hug for anything outside a flex parent, so a paragraph spanning
 * its card read Hug while it filled it. The reading follows the layout now;
 * the writes did not change.
 */
const widthMode = (row) => row.querySelector('[aria-label^="Horizontal resizing:"]').getAttribute("aria-label")
const heightMode = (row) => row.querySelector('[aria-label^="Vertical resizing:"]').getAttribute("aria-label")

await check("a block paragraph in normal flow reads Fill for width and Hug for height", () => {
  const { context } = scene({ children: 0, style: { display: "block", position: "static", float: "none" } })
  const row = layout.sizeControls(context)
  assert.equal(widthMode(row), "Horizontal resizing: Fill container")
  assert.equal(heightMode(row), "Vertical resizing: Hug contents")
  assert.equal(row.querySelector(".de-prow-caption").textContent, "Dimensions")
  // An inline box and a floated block hug their content.
  const span = scene({ children: 0, style: { display: "inline-block", position: "static", float: "none" } })
  assert.equal(widthMode(layout.sizeControls(span.context)), "Horizontal resizing: Hug contents")
  const floated = scene({ children: 0, style: { display: "block", position: "static", float: "left" } })
  assert.equal(widthMode(layout.sizeControls(floated.context)), "Horizontal resizing: Hug contents")
})

/*
 * Tailwind's preflight makes every image and SVG `display: block`, and they
 * read Fill while drawn at their own size: replaced elements and form controls
 * size `width: auto` to their content.
 */
await check("an <img>, an <svg> and a <button> with display:block read Hug", () => {
  for (const tag of ["img", "svg", "button", "input"]) {
    const { context } = scene({ tag, children: 0, style: { display: "block", position: "static", float: "none" } })
    assert.equal(widthMode(layout.sizeControls(context)), "Horizontal resizing: Hug contents", `<${tag}> read Fill`)
  }
})

await check("a grid item that stretches reads Fill, and one the grid centres reads Hug", () => {
  const grid = { display: "grid", justifyItems: "normal", alignItems: "normal" }
  const cell = scene({ children: 0, parent: grid, style: { display: "block", justifySelf: "auto", alignSelf: "auto" } })
  const row = layout.sizeControls(cell.context)
  assert.equal(widthMode(row), "Horizontal resizing: Fill container")
  assert.equal(heightMode(row), "Vertical resizing: Fill container")
  const centred = scene({ children: 0, parent: { ...grid, justifyItems: "center" }, style: { display: "block", justifySelf: "auto" } })
  assert.equal(widthMode(layout.sizeControls(centred.context)), "Horizontal resizing: Hug contents")
})

await check("an absolute child of a flex row reads Dimensions and Hug", () => {
  const { context } = scene({
    children: 0,
    parent: { ...FLEX_ROW, alignItems: "stretch" },
    style: { display: "block", position: "absolute", alignSelf: "auto", flexGrow: "0" },
  })
  const row = layout.sizeControls(context)
  assert.equal(row.querySelector(".de-prow-caption").textContent, "Dimensions")
  assert.equal(widthMode(row), "Horizontal resizing: Hug contents")
  assert.equal(heightMode(row), "Vertical resizing: Hug contents")
})

await check("inline width: auto and w-auto on a block read Fill, and Hug on an inline box", () => {
  const block = scene({ children: 0, style: { display: "block", position: "relative" } })
  block.element.style.width = "auto"
  assert.equal(widthMode(layout.sizeControls(block.context)), "Horizontal resizing: Fill container")
  const classed = scene({ children: 0, style: { display: "block" } })
  classed.element.className = "w-auto"
  assert.equal(widthMode(layout.sizeControls(classed.context)), "Horizontal resizing: Fill container")
  const inline = scene({ children: 0, style: { display: "inline-block" } })
  inline.element.style.width = "auto"
  assert.equal(widthMode(layout.sizeControls(inline.context)), "Horizontal resizing: Hug contents")
})

await check("typing a width while the axis hugs writes a fixed length", () => {
  const { context, element, writes } = scene({ children: 0 })
  element.style.width = "fit-content"
  commit(field(layout.sizeControls(context), "size.width"), 150)
  assert.deepEqual(flat(writes), { width: "150px" })
})

/*
 * On a flex line's main axis the item's flex outranks its width. A typed W on
 * a `flex-1` column used to write a width the column grew straight past, and
 * Fill wrote `100%`, the whole line rather than what the siblings leave.
 */
await check("a flex-1 column reads Fill, and a typed width takes it off its grow", () => {
  const { context, writes } = scene({
    children: 0,
    parent: FLEX_ROW,
    style: { flexGrow: "1", flexShrink: "1", flexBasis: "0%" },
  })
  const row = layout.sizeControls(context)
  assert.ok(byLabel(row, "Horizontal resizing: Fill container"), "a growing column does not read Fill")
  commit(field(row, "size.width"), 150)
  assert.deepEqual(flat(writes), { width: "150px", flex: "none" })
})

await check("a basis length reads Fixed", () => {
  const { context } = scene({ children: 0, parent: FLEX_ROW, style: { flexGrow: "0", flexBasis: "200px" } })
  assert.ok(byLabel(layout.sizeControls(context), "Horizontal resizing: Fixed width"))
})

await check("Fill on a flex line's main axis is flex-1, and lets a fixed width go", () => {
  const { context, element, writes } = scene({ children: 0, parent: FLEX_ROW, style: { flexGrow: "0", flexBasis: "auto" } })
  element.style.width = "300px"
  pick(byLabel(layout.sizeControls(context), "Horizontal resizing: Fixed width"), "fill")
  assert.deepEqual(flat(writes), { flex: "1 1 0%", width: "auto" })
})

await check("Fill across a flex line is still 100%", () => {
  const { context, element, writes } = scene({ children: 0, parent: { display: "flex", flexDirection: "column", alignItems: "flex-start" } })
  element.style.width = "300px"
  pick(byLabel(layout.sizeControls(context), "Horizontal resizing: Fixed width"), "fill")
  assert.deepEqual(flat(writes), { width: "100%" })
})

await check("Hug takes a growing item off its grow", () => {
  const { context, writes } = scene({ children: 0, parent: FLEX_ROW, style: { flexGrow: "1", flexBasis: "0%" } })
  pick(byLabel(layout.sizeControls(context), "Horizontal resizing: Fill container"), "hug")
  assert.deepEqual(flat(writes), { width: "fit-content", flex: "none" })
})

await check("a typed width is the border box, written as a content-box element's own width", () => {
  // The field shows the border box, as the canvas does: typing 200 into a
  // card with 8px padding each side wrote 200 and drew 216.
  const { context, writes } = scene({
    children: 0,
    style: { boxSizing: "content-box", paddingLeft: "8px", paddingRight: "8px" },
  })
  commit(field(layout.sizeControls(context), "size.width"), 200)
  assert.deepEqual(flat(writes), { width: "184px" })
})

await check("a typed width stops at the element's max-width", () => {
  const { context, writes } = scene({ children: 0, style: { maxWidth: "180px" } })
  commit(field(layout.sizeControls(context), "size.width"), 300)
  assert.deepEqual(flat(writes), { width: "180px" })
})

await check("a full flex line gets shrink-0 so a typed width sticks, and only then", () => {
  const style = { flexGrow: "0", flexShrink: "1", flexBasis: "auto" }
  const squeezed = scene({ children: 0, parent: FLEX_ROW, style })
  // The line has 120px to give, whatever width the item asks for.
  Object.defineProperty(squeezed.element, "offsetWidth", { configurable: true, get: () => 120 })
  commit(field(layout.sizeControls(squeezed.context), "size.width"), 200)
  assert.deepEqual(flat(squeezed.writes), { width: "200px", "flex-shrink": "0" })

  const roomy = scene({ children: 0, parent: FLEX_ROW, style })
  Object.defineProperty(roomy.element, "offsetWidth", {
    configurable: true,
    get: () => Number.parseFloat(roomy.element.style.width) || 0,
  })
  commit(field(layout.sizeControls(roomy.context), "size.width"), 200)
  assert.deepEqual(flat(roomy.writes), { width: "200px" }, "shrink-0 was written where the line had room")
})

await check("Lock aspect ratio scales the other axis on commit", () => {
  layout.setPanelFlag("layout.aspect-lock", false)
  const first = scene({ children: 0 })
  const lock = byLabel(layout.sizeControls(first.context), "Lock aspect ratio")
  assert.equal(lock.getAttribute("aria-pressed"), "false")
  lock.click()
  assert.equal(layout.panelFlag("layout.aspect-lock").on, true)

  const { context, writes } = scene({ children: 0, rect: { width: 200, height: 100 } })
  const row = layout.sizeControls(context)
  commit(field(row, "size.width"), 300)
  assert.deepEqual(flat(writes), { width: "300px", height: "150px" })
  writes.length = 0
  commit(field(row, "size.height"), 50)
  assert.deepEqual(flat(writes), { height: "50px", width: "100px" })
  layout.setPanelFlag("layout.aspect-lock", false)
})

await check("the column-3 controls all land in the trailing column", () => {
  const { context } = scene({ style: PADDED })
  const section = layout.unifiedLayoutSection(context)
  for (const label of ["Wrap", "Lock aspect ratio"]) {
    assert.ok(byLabel(section, label)?.closest(".de-prow-trail"), `${label} is not in column 3`)
  }
})

await check("a number field commits on blur only when its text changed and it is still on the page", () => {
  // Chrome blurs a focused input as a rebuild removes it; committing then looped
  // any section whose commit rebuilds the panel (Rotation froze the page).
  const commits = []
  const field = layout.numberField({ title: "Gap", label: "G", value: 8, onCommit: (value) => commits.push(value) })
  window.document.body.replaceChildren(field)
  const input = field.querySelector("input")
  input.dispatchEvent(new window.Event("blur"))
  assert.deepEqual(commits, [], "an unedited blur committed")
  input.value = "12"
  field.remove()
  input.dispatchEvent(new window.Event("blur"))
  assert.deepEqual(commits, [], "a removed field committed on blur")
  window.document.body.append(field)
  input.dispatchEvent(new window.Event("blur"))
  assert.deepEqual(commits, [12])
})

/*
 * A scrub previews straight onto the element, and the writer reads the element
 * to learn what an edit changed FROM. A scrub that ended on its last preview
 * committed a change from that value to itself: no undo step, no Changes row.
 */
await check("a scrub's commit reads the value from before the scrub, and leaves no preview behind", async () => {
  for (const name of ["setPointerCapture", "releasePointerCapture"]) window.Element.prototype[name] ??= () => {}
  window.Element.prototype.hasPointerCapture ??= () => false
  const settle = () => new Promise((resolve) => window.requestAnimationFrame(() => setTimeout(resolve, 0)))
  const scrub = async (field, dx) => {
    const label = field.querySelector(".de-field-label")
    const at = (type, clientX) => label.dispatchEvent(new window.PointerEvent(type, { bubbles: true, clientX, pointerId: 1 }))
    at("pointerdown", 0)
    at("pointermove", dx)
    await settle()
    at("pointerup", dx)
  }

  window.document.body.replaceChildren()
  const target = window.document.createElement("div")
  target.style.width = "100px"
  window.document.body.append(target)
  const seen = []
  const make = () =>
    layout.numberField({
      title: "Width",
      label: "W",
      value: 100,
      onPreview: (value) => {
        target.style.width = `${value}px`
        target.style.flexShrink = "0"
      },
      onCommit: (value) => {
        seen.push({ value, from: target.style.width, shrink: target.style.flexShrink })
        target.style.width = `${value}px`
      },
    })
  const field = make()
  window.document.body.append(field)
  await scrub(field, 30)
  assert.deepEqual(seen, [{ value: 130, from: "100px", shrink: "" }], "the commit read the preview as its starting point")
  assert.equal(target.style.width, "130px")
  assert.equal(target.style.flexShrink, "", "a preview-only declaration stayed on the element")

  // Out and back to where it began: nothing to commit, and nothing left over.
  seen.length = 0
  target.style.width = "100px"
  const again = make()
  field.replaceWith(again)
  const label = again.querySelector(".de-field-label")
  const at = (type, clientX) => label.dispatchEvent(new window.PointerEvent(type, { bubbles: true, clientX, pointerId: 1 }))
  at("pointerdown", 0)
  at("pointermove", 25)
  await settle()
  at("pointermove", 0)
  at("pointerup", 0)
  assert.deepEqual(seen, [])
  assert.equal(target.style.width, "100px")
  assert.equal(target.style.flexShrink, "")
})

/*
 * A hand that wobbles a pixel while clicking a label wrote a value and filed a
 * change. Under 3px of travel a press is a click: no preview, no commit, and
 * the caret goes into the field with its text selected.
 */
await check("a 2px wobble on a label writes nothing, and a still click puts the caret in the field", async () => {
  const settle = () => new Promise((resolve) => window.requestAnimationFrame(() => setTimeout(resolve, 0)))
  const previews = []
  const commits = []
  const field = layout.numberField({
    id: "probe.wobble",
    title: "Width",
    label: "W",
    value: 100,
    onPreview: (value) => previews.push(value),
    onCommit: (value) => commits.push(value),
  })
  window.document.body.replaceChildren(field)
  const label = field.querySelector(".de-field-label")
  const input = field.querySelector("input")
  const at = (type, clientX) => label.dispatchEvent(new window.PointerEvent(type, { bubbles: true, clientX, pointerId: 1 }))

  at("pointerdown", 10)
  at("pointermove", 12)
  at("pointermove", 8)
  await settle()
  assert.equal(field.classList.contains("de-field--scrubbing"), false, "the scrub look came on inside the dead zone")
  assert.equal(input.value, "100", "the number moved inside the dead zone")
  at("pointerup", 12)
  await settle()
  assert.deepEqual(previews, [], "a wobble drew a preview")
  assert.deepEqual(commits, [], "a wobble filed a change")
  assert.equal(input.defaultValue, "100", "a click changed what the field stands for")
  assert.equal(window.document.activeElement, input, "a still click left the caret out of the field")
  assert.equal(input.selectionStart, 0)
  assert.equal(input.selectionEnd, input.value.length, "the field's text is not selected")

  // A press the system cancels inside the dead zone is no click.
  input.blur()
  at("pointerdown", 10)
  at("pointermove", 11)
  at("pointercancel", 11)
  await settle()
  assert.notEqual(window.document.activeElement, input, "a cancelled press put the caret in the field")
  assert.deepEqual(commits, [], "a cancelled press filed a change")

  // Past the threshold it scrubs at the old rate, measured from the press.
  at("pointerdown", 10)
  at("pointermove", 13)
  assert.equal(field.classList.contains("de-field--scrubbing"), true, "3px of travel did not start the scrub")
  assert.equal(input.value, "103")
  await settle()
  at("pointerup", 13)
  assert.deepEqual(commits, [103])
  assert.notEqual(window.document.activeElement, input, "a scrub took the caret")
})

/* ---------- panel memory ---------- */

console.log("\nPanel memory")

/*
 * One section, two titles: "Auto layout" on a box that lays out its children,
 * "Layout" on one that does not. The fold was keyed by the title, so folding
 * it on one kind of box left it open on the other.
 */
await check("folding Layout on a flex box keeps it folded on a plain box, and back", () => {
  layout.forgetSectionFold("Layout")
  const flex = layout.unifiedLayoutSection(scene({ style: PADDED }).context)
  assert.equal(flex.querySelector(".de-section-title").textContent, "Auto layout")
  flex.querySelector(".de-section-header").click()
  assert.equal(flex.querySelector(".de-section-body").hidden, true)

  const plain = layout.unifiedLayoutSection(scene({ children: 0 }).context)
  assert.equal(plain.querySelector(".de-section-title").textContent, "Layout")
  assert.equal(plain.querySelector(".de-section-body").hidden, true, "the fold did not follow the section")
  plain.querySelector(".de-section-header").click()
  assert.equal(layout.unifiedLayoutSection(scene({ style: PADDED }).context).querySelector(".de-section-body").hidden, false)
  layout.forgetSectionFold("Layout")
})

/*
 * The reveal plays on the one render after the person OPENED a group. Closing
 * one used to leave it marked "just flipped", and the aspect lock, which opens
 * nothing, took the mark from whatever group had just opened.
 */
await check("a disclosure's reveal is for the render after it opens, never after it closes", () => {
  const key = "probe.disclosure"
  layout.setExpanded(key, false)
  layout.disclosure(key).toggle()
  assert.equal(layout.disclosure(key).open, true)
  assert.equal(layout.disclosure(key).justOpened(), true)
  assert.equal(layout.disclosure(key).justOpened(), false, "the reveal played twice")

  layout.disclosure(key).toggle()
  layout.disclosure(key).toggle()
  layout.disclosure(key).toggle()
  assert.equal(layout.disclosure(key).open, false)
  assert.equal(layout.disclosure(key).justOpened(), false, "a group just shut is marked as just opened")

  layout.disclosure(key).toggle()
  layout.panelFlag("layout.aspect-lock").toggle()
  assert.equal(layout.disclosure(key).justOpened(), true, "the aspect lock took the open group's reveal")
  layout.setPanelFlag("layout.aspect-lock", false)
  layout.setExpanded(key, false)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
