/**
 * Spacing handles: the padding bands on any selected box and the gap bands on
 * a selected flex container, the drag rules and the token snap, and the one
 * write a drag commits.
 *
 * jsdom lays nothing out, so every box comes from a `data-rect` attribute
 * ("left,top,right,bottom"). The geometry and drag rules are pure and are
 * checked directly; the last group drives the installed handles with pointer
 * events through the real writer.
 *
 * Usage: node test/spacing-handles-cases.mjs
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

const dom = new JSDOM('<!doctype html><html><body><main id="app"></main><div id="overlay"></div></body></html>', {
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom

window.Element.prototype.getBoundingClientRect = function box() {
  const [left, top, right, bottom] = (this.getAttribute("data-rect") ?? "0,0,0,0").split(",").map(Number)
  return { x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top }
}
// A run of text has no attribute to hold its box, so its box is keyed by its words.
const textRects = new Map()
window.Range.prototype.getBoundingClientRect = function box() {
  const [left, top, right, bottom] = (textRects.get(this.startContainer.textContent.trim()) ?? "0,0,0,0").split(",").map(Number)
  return { x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top }
}
window.Element.prototype.setPointerCapture = function setPointerCapture() {}
window.Element.prototype.releasePointerCapture = function releasePointerCapture() {}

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
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
for (const key of ["addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, key, { value: window[key].bind(window), configurable: true, writable: true })
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export * from "./src/canvas/spacing-handles"
      export { createWriter } from "./src/core/writer"
      export { edits, resetJournalForTest } from "./src/annotations/journal"
      export * as history from "./src/core/history"
      export * as store from "./src/core/store"
      export { config } from "./src/core/config"
      export { editNoteText } from "./src/annotations/edit-words"
      export { heldModifiers, modKey } from "./src/canvas/modifiers"
      export { canvasCss } from "./src/core/css/canvas"
      export { tokenDisplayName } from "./src/core/design-system"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  logLevel: "silent",
})
const lib = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)
const { spacingZones, zoneAt, dragValues, changedWrites, readSpacing, wholePixels, history, spacingSteps, nearestStep, snapStep, spacingTip, MIN_SCALE, overHandle } = lib

const sides = (top, right, bottom, left) => ({ top, right, bottom, left })
const zero = sides(0, 0, 0, 0)
const box = (left, top, right, bottom) => ({ left, top, right, bottom })

/** A 300x100 row: 1px border, padding 10 / 20 (y / x), three 40px children 12px apart. */
const row = {
  box: box(0, 0, 300, 100),
  border: sides(1, 1, 1, 1),
  padding: sides(10, 20, 10, 20),
  axis: "x",
  wrap: false,
  gap: 12,
  children: [box(21, 11, 61, 89), box(73, 11, 113, 89), box(125, 30, 165, 70)],
}

const padding = (zones, side) => zones.find((zone) => zone.side === side)
const gaps = (zones) => zones.filter((zone) => zone.kind === "gap")

console.log("\nZones")

await check("SH-01 padding bands sit inside the border, one per side", () => {
  const zones = spacingZones(row)
  assert.deepEqual(padding(zones, "left").band, box(1, 1, 21, 99))
  assert.deepEqual(padding(zones, "right").band, box(279, 1, 299, 99))
  assert.deepEqual(padding(zones, "top").band, box(1, 1, 299, 11))
  assert.deepEqual(padding(zones, "bottom").band, box(1, 89, 299, 99))
  assert.equal(padding(zones, "left").value, 20)
  assert.equal(padding(zones, "top").value, 10)
})

await check("SH-02 the padding handle sits at the middle of the band's inner edge", () => {
  const zones = spacingZones(row)
  assert.deepEqual(padding(zones, "left").handle, { x: 21, y: 50, axis: "x" })
  assert.deepEqual(padding(zones, "right").handle, { x: 279, y: 50, axis: "x" })
  assert.deepEqual(padding(zones, "top").handle, { x: 150, y: 11, axis: "y" })
})

await check("SH-03 a row has a gap band between each pair of children, across the content box", () => {
  const found = gaps(spacingZones(row))
  assert.equal(found.length, 2)
  assert.deepEqual(found[0].band, box(61, 11, 73, 89))
  assert.deepEqual(found[1].band, box(113, 11, 125, 89))
  assert.deepEqual(found[0].handle, { x: 67, y: 50, axis: "x" })
  assert.equal(found[0].value, 12)
})

await check("SH-04 a column's gaps run along y and drag on y", () => {
  const column = {
    ...row,
    box: box(0, 0, 100, 300),
    padding: sides(16, 8, 16, 8),
    axis: "y",
    gap: 6,
    children: [box(9, 17, 91, 57), box(9, 63, 91, 103)],
  }
  const [gap] = gaps(spacingZones(column))
  assert.deepEqual(gap.band, box(9, 57, 91, 63))
  assert.deepEqual(gap.handle, { x: 50, y: 60, axis: "y" })
})

await check("SH-05 a reversed row still pairs neighbours", () => {
  const reversed = { ...row, children: row.children.slice().reverse() }
  assert.deepEqual(gaps(spacingZones(reversed)).map((zone) => zone.band.left).sort(), [113, 61].sort())
})

await check("SH-06 wrapped children on two lines have no gap between the lines' ends", () => {
  const wrapped = {
    ...row,
    wrap: true,
    children: [box(21, 11, 141, 41), box(153, 11, 273, 41), box(21, 50, 141, 80), box(153, 50, 200, 80)],
  }
  const found = gaps(spacingZones(wrapped))
  assert.equal(found.length, 2)
  // A wrapped line's band spans its pair, not the whole content box.
  assert.deepEqual(found[0].band, box(141, 11, 153, 41))
  assert.deepEqual(found[1].band, box(141, 50, 153, 80))
})

await check("SH-07 a zero padding still answers hover over 8px, and its handle clears the resize handle", () => {
  const flush = { ...row, border: zero, padding: zero, children: [box(0, 0, 100, 100), box(110, 0, 200, 100)] }
  const left = padding(spacingZones(flush), "left")
  assert.deepEqual(left.band, box(0, 0, 0, 100))
  assert.deepEqual(left.hit, box(0, 0, 8, 100))
  assert.equal(left.handle.x, 11, "the handle overlaps the edge's resize handle")
})

await check("SH-08 a zero gap still answers hover over 8px around the seam", () => {
  const touching = { ...row, gap: 0, children: [box(21, 11, 61, 89), box(61, 11, 101, 89)] }
  const [gap] = gaps(spacingZones(touching))
  assert.deepEqual(gap.hit, box(57, 11, 65, 89))
  assert.equal(gap.band.right - gap.band.left, 0, "a zero gap drew a band")
})

await check("SH-08b plan 3: under space-between the band is the gap's own size, centred; the free space answers hover", () => {
  // gap 12, but the children sit 100px apart.
  const spread = { ...row, children: [box(21, 11, 61, 89), box(161, 11, 201, 89)] }
  const [gap] = gaps(spacingZones(spread))
  assert.deepEqual(gap.band, box(105, 11, 117, 89))
  assert.deepEqual(gap.hit, box(61, 11, 161, 89))
  assert.equal(gap.value, 12)
  assert.equal(zoneAt(spacingZones(spread), 70, 50).kind, "gap", "the free space beside the band lost its hover")
  // A gap of 2 is drawn 2 wide: the band is the gap, and the free space is the grip.
  const thin = { ...spread, gap: 2 }
  assert.deepEqual(gaps(spacingZones(thin))[0].band, box(110, 11, 112, 89))
})

await check("SH-09 zoneAt finds padding, gaps, and nothing over a child", () => {
  const zones = spacingZones(row)
  assert.equal(zoneAt(zones, 10, 50).side, "left")
  assert.equal(zoneAt(zones, 290, 50).side, "right")
  assert.equal(zoneAt(zones, 150, 5).side, "top")
  assert.equal(zoneAt(zones, 67, 50).kind, "gap")
  assert.equal(zoneAt(zones, 40, 50), null)
  assert.equal(zoneAt(zones, 400, 50), null)
})

await check("SH-10 in a corner the side whose edge is nearer wins", () => {
  const zones = spacingZones(row)
  // 2px from the left edge of a 20px band, 8px into a 10px top band.
  assert.equal(zoneAt(zones, 3, 9).side, "left")
  // 18px into the left band, 1px into the top band.
  assert.equal(zoneAt(zones, 19, 2).side, "top")
})

console.log("\nReading the element")

const app = window.document.getElementById("app")
function mount(html) {
  app.innerHTML = html
  return app.firstElementChild
}

await check("SH-11 readSpacing reads a flex row and skips absolute and hidden children", () => {
  const element = mount(`
    <div data-rect="0,0,300,100" style="display:flex; gap:12px; padding:10px 20px; border:1px solid">
      <span data-rect="21,11,61,89"></span>
      <span data-rect="5,5,15,15" style="position:absolute"></span>
      <span data-rect="0,0,0,0" style="display:none"></span>
      <span data-rect="73,11,113,89"></span>
    </div>`)
  const input = readSpacing(element)
  assert.equal(input.axis, "x")
  assert.equal(input.gap, 12)
  assert.deepEqual(input.padding, sides(10, 20, 10, 20))
  assert.deepEqual(input.border, sides(1, 1, 1, 1))
  assert.equal(input.children.length, 2)
})

await check("SH-12 readSpacing reads a column's row-gap", () => {
  const element = mount(`
    <div data-rect="0,0,100,300" style="display:flex; flex-direction:column; row-gap:6px; column-gap:40px">
      <span data-rect="0,0,100,40"></span><span data-rect="0,46,100,86"></span>
    </div>`)
  const input = readSpacing(element)
  assert.equal(input.axis, "y")
  assert.equal(input.gap, 6)
})

await check("SH-13 a block or a grid gets padding and no gaps; a flex box with one child no gaps", () => {
  for (const html of [
    '<div data-rect="0,0,200,80" style="display:block; padding:12px"><span data-rect="12,12,40,30"></span><span data-rect="40,12,80,30"></span></div>',
    '<div data-rect="0,0,200,80" style="display:grid; gap:8px; padding:12px"><span data-rect="12,12,40,30"></span><span data-rect="48,12,80,30"></span></div>',
    '<div data-rect="0,0,200,80" style="display:flex; padding:12px"><span data-rect="12,12,40,30"></span></div>',
  ]) {
    const zones = spacingZones(readSpacing(mount(html)))
    assert.equal(zones.filter((zone) => zone.kind === "padding").length, 4, html)
    assert.equal(gaps(zones).length, 0, html)
    assert.equal(padding(zones, "top").value, 12)
  }
})

await check("SH-31 plan 1: a block element's padding gets four zones", () => {
  const input = readSpacing(mount('<section data-rect="0,0,300,120" style="padding:12px 24px"><p data-rect="24,12,276,108"></p></section>'))
  assert.ok(input, "a block element got no handles")
  assert.deepEqual(input.padding, sides(12, 24, 12, 24))
  assert.deepEqual(input.children, [], "a block element listed children for gaps")
  assert.deepEqual(padding(spacingZones(input), "left").band, box(0, 0, 24, 120))
})

await check("SH-32 plan 1: an inline element, display contents or a table part with no padding gets no handles", () => {
  assert.equal(readSpacing(mount('<span data-rect="0,0,80,20" style="padding:4px">label</span>')), null)
  assert.equal(readSpacing(mount('<div style="display:contents; padding:4px"><span></span></div>')), null)
  assert.equal(readSpacing(mount('<div style="display:inline; padding:4px"></div>')), null)
  // CSS 2.1 8.4: padding does not apply to these, so a handle would do nothing.
  for (const display of ["table-row", "table-row-group", "table-header-group", "table-footer-group", "table-column", "table-column-group"]) {
    assert.equal(readSpacing(mount(`<div style="display:${display}; padding:4px"></div>`)), null, display)
  }
})

await check("SH-33 plan 2: a run of text in a flex row is a child, so the gaps beside it show", () => {
  textRects.set("Settings", "36,8,96,24")
  const element = mount(`
    <button data-rect="0,0,160,32" style="display:inline-flex; gap:12px; padding:8px 12px">
      <svg data-rect="12,8,24,24" style="display:block"></svg>
      Settings
      <kbd data-rect="108,8,148,24" style="display:block"></kbd>
    </button>`)
  const input = readSpacing(element)
  assert.equal(input.children.length, 3, "the text run was not counted")
  assert.deepEqual(input.children[1], box(36, 8, 96, 24))
  const found = gaps(spacingZones(input))
  assert.equal(found.length, 2)
  assert.deepEqual(found.map((zone) => zone.handle.x), [30, 102])
})

await check("SH-34 plan 2: blank text and a text run with no box are skipped", () => {
  textRects.set("ghost", "0,0,0,0")
  const input = readSpacing(mount(`
    <div data-rect="0,0,200,40" style="display:flex; gap:8px">
      <span data-rect="0,0,40,40"></span>   ghost
      <span data-rect="48,0,88,40"></span>
    </div>`))
  assert.equal(input.children.length, 2)
})

console.log("\nDrag rules")

const start = { padding: sides(10, 20, 10, 20), gap: 12 }
const leftZone = { kind: "padding", side: "left", handle: { axis: "x" } }
const none = { alt: false, shift: false, mod: false }
/** The values alone, for the rules that do not snap. */
const values = (...args) => dragValues(...args).values

await check("SH-14 dragging a handle into the box grows its padding", () => {
  assert.deepEqual(values(leftZone, start, { dx: 16, dy: 0 }, none), { "padding-left": 36 })
  assert.deepEqual(values({ kind: "padding", side: "right", handle: { axis: "x" } }, start, { dx: -5, dy: 0 }, none), { "padding-right": 25 })
  assert.deepEqual(values({ kind: "padding", side: "top", handle: { axis: "y" } }, start, { dx: 0, dy: 4 }, none), { "padding-top": 14 })
  assert.deepEqual(values({ kind: "padding", side: "bottom", handle: { axis: "y" } }, start, { dx: 0, dy: 4 }, none), { "padding-bottom": 6 })
})

await check("SH-15 Alt sets both sides on the axis, Alt+Shift all four", () => {
  assert.deepEqual(values(leftZone, start, { dx: 4, dy: 0 }, { alt: true, shift: false }), { "padding-left": 24, "padding-right": 24 })
  assert.deepEqual(values(leftZone, start, { dx: 4, dy: 0 }, { alt: true, shift: true }), {
    "padding-top": 24,
    "padding-right": 24,
    "padding-bottom": 24,
    "padding-left": 24,
  })
  // Shift alone changes nothing about which sides move.
  assert.deepEqual(values(leftZone, start, { dx: 4, dy: 0 }, { alt: false, shift: true }), { "padding-left": 24 })
})

await check("SH-16 values snap to whole pixels and never go below 0", () => {
  assert.deepEqual(values(leftZone, start, { dx: 3.6, dy: 0 }, none), { "padding-left": 24 })
  assert.deepEqual(values(leftZone, { ...start, padding: sides(0, 0, 0, 7.5) }, { dx: 0.2, dy: 0 }, none), { "padding-left": 8 })
  assert.deepEqual(values(leftZone, start, { dx: -50, dy: 0 }, none), { "padding-left": 0 })
  assert.equal(wholePixels(-3), 0)
})

await check("SH-17 a gap grows along the main axis and clamps at 0", () => {
  const gapX = { kind: "gap", handle: { axis: "x" } }
  const gapY = { kind: "gap", handle: { axis: "y" } }
  assert.deepEqual(values(gapX, start, { dx: 8, dy: 30 }, none), { gap: 20 })
  assert.deepEqual(values(gapY, start, { dx: 30, dy: -20 }, none), { gap: 0 })
})

await check("SH-18 only changed properties are written, as px", () => {
  assert.deepEqual(changedWrites(start, { "padding-left": 20, "padding-right": 24 }), [{ property: "padding-right", value: "24px" }])
  assert.deepEqual(changedWrites(start, { gap: 12 }), [])
})

console.log("\nToken snap")

/** A scale written every way a host writes one, with entries that have no px to land on. */
const SCALE = [
  { id: "s6", name: "spacing/6", category: "spacing", values: { default: "24px" }, cssVar: "--spacing-6", cssUtility: "p-6" },
  { id: "s1", name: "spacing/1", category: "spacing", values: { default: "4" }, cssVar: "--spacing-1" },
  { id: "s2", name: "spacing/2", category: "spacing", values: { default: "8px" }, cssVar: "--spacing-2" },
  { id: "s3", name: "spacing/3", category: "spacing", values: { default: "12px" }, cssVar: "--spacing-3" },
  { id: "s4", name: "spacing/4", category: "spacing", values: { default: 16 }, cssVar: "--spacing-4", cssUtility: "p-4" },
  { id: "s4b", name: "gap/md", category: "spacing", values: { default: "16px" }, cssVar: "--gap-md" },
  { id: "s12", name: "spacing/12", category: "spacing", values: { default: "48px" }, cssVar: "--spacing-12" },
  { id: "rem", name: "spacing/rem", category: "spacing", values: { default: "1.5rem" } },
  { id: "neg", name: "spacing/pull", category: "spacing", values: { default: "-4px" } },
  { id: "calc", name: "spacing/edge", category: "spacing", values: { default: "calc(100% - 4px)" }, cssVar: "--spacing-edge" },
  { id: "pct", name: "spacing/half", category: "spacing", values: { default: "50%" } },
  { id: "var", name: "spacing/alias", category: "spacing", values: { default: "var(--spacing-4)" } },
]
const steps = spacingSteps("padding-top", SCALE)
/** The values, and the catalog name of the token they landed on. */
const landed = (answer) => [answer.values, answer.step && answer.step.token.name]
const token = (px) => ({ id: `t${px}`, name: `space/${px}`, category: "spacing", values: { default: `${px}px` } })
const card = { padding: sides(12, 12, 12, 12), gap: 12 }
const topZone = { kind: "padding", side: "top", handle: { axis: "y" } }
const dragTop = (dy, scale = steps, keys = none) => landed(dragValues(topZone, card, { dx: 0, dy }, keys, scale))

await check("SH-35 plan 4: px and bare numbers become steps through tokenDetail, smallest first; rem, negatives, calc, % and var() are skipped", () => {
  assert.deepEqual(steps.map((step) => [step.px, step.token.name]), [
    [4, "spacing/1"], [8, "spacing/2"], [12, "spacing/3"], [16, "spacing/4"], [16, "gap/md"], [24, "spacing/6"], [48, "spacing/12"],
  ])
  assert.deepEqual(spacingSteps("gap", SCALE).map((step) => step.px), steps.map((step) => step.px))
})

await check("SH-36 lead: a drag is pulled onto a token only within max(3px, a quarter of the span around it)", () => {
  // 17: 1px from 16, inside 3px.
  assert.deepEqual(dragTop(5), [{ "padding-top": 16 }, "spacing/4"])
  // 14 sits halfway between 12 and 16, 2px from each: a tie takes the smaller.
  assert.deepEqual(dragTop(2), [{ "padding-top": 12 }, "spacing/3"])
  // Between 24 and 48 the reach is 6px: 29 and 43 snap, 32 and 36 keep the pixel.
  assert.deepEqual(dragTop(17), [{ "padding-top": 24 }, "spacing/6"])
  assert.deepEqual(dragTop(31), [{ "padding-top": 48 }, "spacing/12"])
  assert.deepEqual(dragTop(20), [{ "padding-top": 32 }, null])
  assert.deepEqual(dragTop(24), [{ "padding-top": 36 }, null])
  // Past either end, the reach is the end span's: 0 is 4px below 4 (reach 3), 102 is far past 48.
  assert.deepEqual(dragTop(-40), [{ "padding-top": 0 }, null])
  assert.deepEqual(dragTop(-9), [{ "padding-top": 4 }, "spacing/1"])
  assert.deepEqual(dragTop(90), [{ "padding-top": 102 }, null])
  // A gap is pulled the same way: 21 is 3px from 24.
  assert.deepEqual(landed(dragValues({ kind: "gap", handle: { axis: "y" } }, card, { dx: 0, dy: 9 }, none, steps)), [{ gap: 24 }, "spacing/6"])
  assert.equal(nearestStep(10, []), null)
  assert.equal(snapStep(10, []), null)
})

await check("SH-36b lead: on 8/16/24 a value of 12 stays 12, and a press that trembles writes nothing", () => {
  const scale = spacingSteps("padding-top", [token(8), token(16), token(24)])
  assert.deepEqual(dragTop(0, scale), [{ "padding-top": 12 }, null])
  assert.deepEqual(dragTop(0.4, scale), [{ "padding-top": 12 }, null])
  assert.deepEqual(dragTop(-0.4, scale), [{ "padding-top": 12 }, null])
  assert.deepEqual(changedWrites(card, dragValues(topZone, card, { dx: 0, dy: 0.4 }, none, scale).values), [])
  // 13 is 3px from 16, so it snaps, and so does 12.9, which the badge would show as 13.
  assert.deepEqual(dragTop(1, scale), [{ "padding-top": 16 }, "space/16"])
  assert.deepEqual(dragTop(0.9, scale), [{ "padding-top": 16 }, "space/16"])
})

await check("SH-36c lead: one or two tokens are not a scale, so the drag keeps whole pixels", () => {
  assert.equal(MIN_SCALE, 3)
  const one = spacingSteps("padding-top", [token(4)])
  const two = spacingSteps("padding-top", [token(4), token(32)])
  assert.deepEqual(dragTop(60, one), [{ "padding-top": 72 }, null])
  assert.deepEqual(dragTop(1, two), [{ "padding-top": 13 }, null])
  assert.deepEqual(dragTop(-8, two), [{ "padding-top": 4 }, null], "a value on a token of a two-token set still names no token")
})

await check("SH-37 plan 5: holding the mod key gives the raw whole pixel and no token", () => {
  assert.deepEqual(dragTop(5.4, steps, { ...none, mod: true }), [{ "padding-top": 17 }, null])
  assert.deepEqual(dragTop(17, steps, { ...none, mod: true }), [{ "padding-top": 29 }, null])
})

await check("SH-38 plan 4: no spacing tokens, or only tokens with no px, drags whole pixels as before", () => {
  assert.deepEqual(landed(dragValues(topZone, card, { dx: 0, dy: 5.4 }, none)), [{ "padding-top": 17 }, null])
  assert.deepEqual(dragTop(5.4, []), [{ "padding-top": 17 }, null])
  const unusable = spacingSteps("padding-top", SCALE.slice(-5))
  assert.deepEqual(unusable, [])
  assert.deepEqual(dragTop(5.4, unusable), [{ "padding-top": 17 }, null])
})

await check("SH-39 lead: a token's px is the one tokenDetail gives, so a rem token is not a step", () => {
  assert.deepEqual(spacingSteps("padding-left", [SCALE[7]]), [])
  assert.deepEqual(spacingSteps("padding-left", [{ ...SCALE[1], values: { default: "2.5" } }]).map((step) => step.px), [2.5])
})

await check("SH-40 plan 6: a snapped write carries the token, on every side Alt moved", () => {
  const written = { name: "Spacing/4", cssVar: "--spacing-4", value: "16px", utility: "p-4" }
  const one = dragValues(topZone, card, { dx: 0, dy: 5 }, none, steps)
  assert.deepEqual(changedWrites(card, one.values, one.step), [{ property: "padding-top", value: "16px", token: written }])
  const both = dragValues(topZone, card, { dx: 0, dy: 5 }, { ...none, alt: true }, steps)
  assert.deepEqual(changedWrites(card, both.values, both.step), [
    { property: "padding-top", value: "16px", token: written },
    { property: "padding-bottom", value: "16px", token: written },
  ])
  // A token with no variable or utility says so, rather than leaving the keys out.
  const bare = dragValues(topZone, card, { dx: 0, dy: -8 }, none, spacingSteps("padding-top", [token(4), token(8), token(12)]))
  assert.deepEqual(changedWrites(card, bare.values, bare.step)[0].token, { name: "Space/4", cssVar: null, value: "4px", utility: null })
  // Whole pixels carry no token.
  const raw = dragValues(topZone, card, { dx: 0, dy: 5 }, { ...none, mod: true }, steps)
  assert.deepEqual(changedWrites(card, raw.values, raw.step), [{ property: "padding-top", value: "17px" }])
})

await check("SH-41 plan 7: the tooltip names only keys that work, printed for the platform", () => {
  assert.equal(spacingTip("padding", true, true), "Drag to change the padding. ⌥ both sides, ⌥⇧ all four, ⌘ any pixel.")
  assert.equal(spacingTip("gap", true, true), "Drag to change the gap. ⌘ any pixel.")
  assert.equal(spacingTip("padding", true, false), "Drag to change the padding. Alt both sides, Alt+Shift all four, Ctrl any pixel.")
  assert.equal(spacingTip("gap", true, false), "Drag to change the gap. Ctrl any pixel.")
  // With no scale to leave, the mod key does nothing, so the tip does not offer it.
  assert.equal(spacingTip("padding", false, true), "Drag to change the padding. ⌥ both sides, ⌥⇧ all four.")
  assert.equal(spacingTip("gap", false, false), "Drag to change the gap.")
})

await check("SH-47 plan 5: the mod key is ⌘ on a Mac, where Ctrl is not it, and Ctrl elsewhere", () => {
  assert.equal(lib.modKey({ metaKey: true, ctrlKey: false }, true), true)
  assert.equal(lib.modKey({ metaKey: false, ctrlKey: true }, true), false)
  assert.equal(lib.modKey({ metaKey: false, ctrlKey: true }, false), true)
  assert.equal(lib.modKey({ metaKey: true, ctrlKey: false }, false), false)
})

console.log("\nMargin")

/** The row again, with a margin of 8 on top, 4 on the right, 0 below and -6 on the left. */
const spaced = { ...row, children: [], box: box(100, 100, 400, 200), margin: sides(8, 4, 0, -6), autoMargin: { top: false, right: false, bottom: false, left: false } }
const marginOf = (zones, side) => zones.find((zone) => zone.kind === "margin" && zone.side === side)

await check("SH-48 margin bands lie outside the border box, one per side above 0, and none for 0 or below", () => {
  const zones = spacingZones(spaced)
  assert.deepEqual(marginOf(zones, "top").band, box(100, 92, 400, 100))
  assert.deepEqual(marginOf(zones, "right").band, box(400, 100, 404, 200))
  assert.equal(marginOf(zones, "bottom"), undefined, "a zero margin has a band")
  assert.equal(marginOf(zones, "left"), undefined, "a negative margin has a band")
  // The hit grows outward from the border edge to 8px.
  assert.deepEqual(marginOf(zones, "right").hit, box(400, 100, 408, 200))
  assert.equal(marginOf(zones, "top").value, 8)
  // Padding is still found first inside the box, and margin outside it.
  assert.equal(zoneAt(zones, 250, 95).kind, "margin")
  assert.equal(zoneAt(zones, 115, 150).kind, "padding")
})

await check("SH-49 a margin grows away from the box and stops at 0; it snaps, and ⌥ and ⌥⇧ widen it", () => {
  const start = { padding: row.padding, margin: sides(8, 4, 0, 0), gap: 12 }
  const top = { kind: "margin", side: "top", handle: { axis: "y" } }
  assert.deepEqual(dragValues(top, start, { dx: 0, dy: -10 }, none).values, { "margin-top": 18 })
  assert.deepEqual(dragValues(top, start, { dx: 0, dy: 20 }, none).values, { "margin-top": 0 })
  const right = { kind: "margin", side: "right", handle: { axis: "x" } }
  assert.deepEqual(dragValues(right, start, { dx: 6, dy: 0 }, none).values, { "margin-right": 10 })
  const twelve = { ...start, margin: sides(12, 12, 12, 12) }
  assert.deepEqual(landed(dragValues(top, twelve, { dx: 0, dy: -5 }, none, steps)), [{ "margin-top": 16 }, "spacing/4"])
  assert.deepEqual(Object.keys(dragValues(top, start, { dx: 0, dy: -2 }, { ...none, alt: true }).values), ["margin-top", "margin-bottom"])
  assert.equal(Object.keys(dragValues(top, start, { dx: 0, dy: -2 }, { alt: true, shift: true, mod: false }).values).length, 4)
  assert.deepEqual(changedWrites(start, { "margin-top": 18, "margin-right": 4 }), [{ property: "margin-top", value: "18px" }])
  // An auto side keeps its keyword: ⌥ and ⌥⇧ never reach it, as no handle does.
  const centred = { ...start, margin: sides(8, 40, 8, 40), autoMargin: { top: false, right: true, bottom: false, left: true } }
  assert.deepEqual(Object.keys(dragValues(top, centred, { dx: 0, dy: -2 }, { alt: true, shift: true, mod: false }).values), ["margin-top", "margin-bottom"])
  assert.equal(Object.keys(dragValues({ kind: "padding", side: "top", handle: { axis: "y" } }, centred, { dx: 0, dy: 2 }, { alt: true, shift: true, mod: false }).values).length, 4, "padding has no auto")
})

await check("SH-50 a margin handle stays 11px out from the border, clear of the resize handle", () => {
  const thin = { ...spaced, margin: sides(4, 4, 4, 4) }
  const zones = spacingZones(thin)
  assert.deepEqual(marginOf(zones, "top").handle, { x: 250, y: 89, axis: "y" })
  assert.equal(marginOf(zones, "left").handle.x, 89)
  assert.equal(marginOf(zones, "bottom").handle.y, 211)
  // A wide margin puts the handle on the band's outer edge.
  assert.equal(marginOf(spacingZones({ ...spaced, margin: sides(24, 0, 0, 0) }), "top").handle.y, 76)
})

await check("SH-51 an auto margin has a band and no handle", () => {
  const centred = { ...spaced, margin: sides(0, 40, 0, 40), autoMargin: { top: false, right: true, bottom: false, left: true } }
  const left = marginOf(spacingZones(centred), "left")
  assert.equal(left.auto, true)
  assert.deepEqual(left.band, box(60, 100, 100, 200))
  assert.equal(overHandle(left, left.handle.x, left.handle.y), false)
})

await check("SH-53 the margin handle's tooltip names its keys", () => {
  assert.equal(spacingTip("margin", true, true), "Drag to change the margin. ⌥ both sides, ⌥⇧ all four, ⌘ any pixel.")
  assert.equal(spacingTip("margin", false, true), "Drag to change the margin. ⌥ both sides, ⌥⇧ all four.")
})

await check("SH-55 a margin band is the wash with no hatch; a padding band keeps its hatch", () => {
  const css = lib.canvasCss
  const of = (selector) => css.slice(css.indexOf(`${selector} {`), css.indexOf("}", css.indexOf(`${selector} {`)))
  assert.ok(of(".de-space-band--margin").includes("background:"))
  assert.ok(!of(".de-space-band--margin").includes("repeating-linear-gradient"))
  assert.ok(of(".de-space-band").includes("repeating-linear-gradient"))
})

console.log("\nThe installed handles")

/** The properties a release left notes for, sorted: what the agent is told. */
const noted = () => lib.edits().map((edit) => edit.property).sort()
const overlay = window.document.getElementById("overlay")
overlay.setAttribute("data-designlayer", "")
let refreshes = 0
const context = {
  slots: { overlay },
  getState: lib.store.getState,
  subscribe: lib.store.subscribe,
  refresh: () => {
    refreshes += 1
  },
  onRefresh: () => () => {},
}
lib.installSpacingHandles(context, lib.createWriter())

const frame = () => new Promise((resolve) => window.requestAnimationFrame(() => setTimeout(resolve, 0)))
const fire = (target, type, init = {}) =>
  target.dispatchEvent(new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, ...init }))
const handle = () => overlay.querySelector(".de-space-handle")
const badge = () => overlay.querySelector(".de-space-badge")
const shownBands = () => [...overlay.querySelectorAll(".de-space-band")].filter((node) => node.style.display !== "none")

let keys = 0
function selectCard() {
  const element = mount(`
    <div class="flex gap-3 px-5 py-2.5" data-rect="0,0,300,100" style="display:flex; gap:12px; padding:10px 20px">
      <span data-rect="20,10,60,90"></span><span data-rect="72,10,112,90"></span>
    </div>`)
  keys += 1
  const selection = {
    element,
    tagName: "div",
    componentName: "Card",
    source: { filePath: "src/Card.tsx", lineNumber: 4, columnNumber: 2, componentName: "Card" },
    key: `card-${keys}`,
  }
  history.resetHistory()
  lib.resetJournalForTest()
  refreshes = 0
  lib.store.setState({ selection: [selection], tool: "move", hovered: null })
  return element
}

await check("SH-19 hovering the left padding shows its band, the handle and the value", async () => {
  selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  assert.equal(shownBands().length, 1)
  assert.equal(handle().style.display, "flex")
  assert.equal(handle().style.cursor, "ew-resize")
  assert.equal(badge().textContent, "20")
})

await check("SH-19b the handle's outer half, past the band, keeps the zone", async () => {
  selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  // The left band ends at x 20; the handle's 8px hit box runs 16 to 24.
  fire(handle(), "pointermove", { clientX: 23, clientY: 50, buttons: 0 })
  await frame()
  assert.equal(handle().style.display, "flex")
  assert.equal(handle().dataset.zone, "left")
})

await check("SH-20 hovering the gap shows the gap band with ew-resize in a row", async () => {
  selectCard()
  fire(app, "pointermove", { clientX: 66, clientY: 50, buttons: 0 })
  await frame()
  assert.equal(handle().dataset.zone, "gap")
  assert.equal(handle().style.cursor, "ew-resize")
  assert.equal(badge().textContent, "12")
})

await check("SH-21 over a child, or with two elements selected, nothing shows", async () => {
  const element = selectCard()
  fire(app, "pointermove", { clientX: 40, clientY: 50, buttons: 0 })
  await frame()
  assert.equal(handle().style.display, "none")
  const other = { ...lib.store.getState().selection[0], key: "other", element: element.firstElementChild }
  lib.store.setState({ selection: [lib.store.getState().selection[0], other] })
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  assert.equal(handle().style.display, "none")
  assert.equal(shownBands().length, 0)
})

await check("SH-22 a drag previews live and commits one write on release", async () => {
  const element = selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  fire(handle(), "pointerdown", { clientX: 20, clientY: 50 })
  fire(handle(), "pointermove", { clientX: 28, clientY: 50, buttons: 1 })
  assert.equal(element.style.paddingLeft, "28px", "the drag did not preview")
  fire(handle(), "pointermove", { clientX: 36, clientY: 50, buttons: 1 })
  assert.equal(element.style.paddingLeft, "36px")
  assert.deepEqual(noted(), [], "a preview frame left a note")
  fire(handle(), "pointerup", { clientX: 36, clientY: 50 })

  assert.deepEqual(noted(), ["padding-left"])
  assert.equal(lib.edits()[0].to, "36px")
  assert.equal(element.style.paddingLeft, "36px")
  assert.equal(refreshes, 1)
  assert.equal(history.undo(), "Padding")
  assert.equal(history.canUndo(), false, "one drag recorded more than one step")
  assert.equal(element.style.paddingLeft, "20px", "undo did not put the padding back")
})

await check("SH-23 Alt+drag writes both sides in one step; Alt+Shift writes all four", async () => {
  const element = selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  fire(handle(), "pointerdown", { clientX: 20, clientY: 50, altKey: true })
  fire(handle(), "pointermove", { clientX: 24, clientY: 50, buttons: 1, altKey: true })
  fire(handle(), "pointerup", { clientX: 24, clientY: 50 })
  assert.deepEqual(noted(), ["padding-left", "padding-right"])
  assert.equal(element.style.paddingRight, "24px")
  assert.equal(history.undo(), "Padding")
  assert.equal(history.canUndo(), false)

  selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  fire(handle(), "pointerdown", { clientX: 20, clientY: 50, altKey: true, shiftKey: true })
  fire(handle(), "pointermove", { clientX: 24, clientY: 50, buttons: 1, altKey: true, shiftKey: true })
  fire(handle(), "pointerup", { clientX: 24, clientY: 50 })
  assert.deepEqual(noted(), ["padding-bottom", "padding-left", "padding-right", "padding-top"])
})

await check("SH-24 letting go of Alt mid-drag puts the other side back", async () => {
  const element = selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  fire(handle(), "pointerdown", { clientX: 20, clientY: 50, altKey: true })
  fire(handle(), "pointermove", { clientX: 26, clientY: 50, buttons: 1, altKey: true })
  assert.equal(element.style.paddingRight, "26px")
  fire(handle(), "pointermove", { clientX: 26, clientY: 50, buttons: 1, altKey: false })
  assert.equal(element.style.paddingRight, "20px")
  fire(handle(), "pointerup", { clientX: 26, clientY: 50 })
  assert.deepEqual(noted(), ["padding-left"])
})

await check("SH-25 a gap drag writes `gap`", async () => {
  const element = selectCard()
  fire(app, "pointermove", { clientX: 66, clientY: 50, buttons: 0 })
  await frame()
  fire(handle(), "pointerdown", { clientX: 66, clientY: 50 })
  fire(handle(), "pointermove", { clientX: 70, clientY: 50, buttons: 1 })
  fire(handle(), "pointerup", { clientX: 70, clientY: 50 })
  assert.equal(element.style.gap, "16px")
  assert.deepEqual(noted(), ["gap"])
  assert.equal(lib.edits()[0].to, "16px")
})

await check("SH-26 a press without travel, or a cancelled drag, writes nothing", async () => {
  const element = selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  fire(handle(), "pointerdown", { clientX: 20, clientY: 50 })
  fire(handle(), "pointerup", { clientX: 20, clientY: 50 })
  assert.deepEqual(noted(), [])
  assert.equal(history.canUndo(), false)

  fire(handle(), "pointerdown", { clientX: 20, clientY: 50 })
  fire(handle(), "pointermove", { clientX: 40, clientY: 50, buttons: 1 })
  fire(handle(), "pointercancel", {})
  assert.deepEqual(noted(), [])
  assert.equal(element.getAttribute("style"), "display:flex; gap:12px; padding:10px 20px", "the cancel left a preview behind")
})

await check("SH-27 interactive mode hides the handles", async () => {
  selectCard()
  lib.store.setState({ interactive: true })
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  assert.equal(handle().style.display, "none")
  lib.store.setState({ interactive: false })
})

/** Hovers the left padding, presses its handle and drags 20px, button held. */
async function midSpacingDrag() {
  const element = selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  fire(handle(), "pointerdown", { clientX: 20, clientY: 50 })
  fire(handle(), "pointermove", { clientX: 40, clientY: 50, buttons: 1 })
  assert.equal(element.style.paddingLeft, "40px", "the drag never previewed")
  return element
}

const ORIGINAL = "display:flex; gap:12px; padding:10px 20px"

await check("SH-28 the editor standing down mid-drag cancels it, and the release writes nothing", async () => {
  const element = await midSpacingDrag()
  lib.store.setState({ interactive: true })
  try {
    assert.equal(element.getAttribute("style"), ORIGINAL, "the preview stayed after the editor stood down")
    fire(handle(), "pointerup", { clientX: 40, clientY: 50 })
    assert.deepEqual(noted(), [])
    assert.equal(history.canUndo(), false, "the release committed a drag the editor had stood down from")
  } finally {
    lib.store.setState({ interactive: false })
  }
})

await check("SH-29 a container that leaves the page mid-drag is not written", async () => {
  const element = await midSpacingDrag()
  element.remove()
  fire(window.document.body, "pointermove", { clientX: 50, clientY: 50, buttons: 1 })
  fire(window.document.body, "pointerup", { clientX: 50, clientY: 50 })
  assert.equal(history.canUndo(), false, "a note was filed for a container that is gone")
})

await check("SH-30 Escape and a lost window focus each cancel a spacing drag", async () => {
  for (const end of [
    () => window.document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })),
    () => window.dispatchEvent(new window.Event("blur")),
  ]) {
    const element = await midSpacingDrag()
    end()
    assert.equal(element.getAttribute("style"), ORIGINAL)
    fire(handle(), "pointerup", { clientX: 40, clientY: 50 })
    assert.equal(history.canUndo(), false)
  }
})

const tipOf = () => handle().getAttribute("data-de-tip")
const press = (key, init) => window.dispatchEvent(new window.KeyboardEvent(key, { bubbles: true, ...init }))

await check("SH-43 plan 4-6: with a scale, a drag lands on a token, the badge names it, Ctrl leaves the scale mid-drag, the note names it", async () => {
  lib.config.designSystem.spacing = SCALE.slice()
  try {
    const element = selectCard()
    fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
    await frame()
    assert.equal(badge().textContent, "20", "hover shows the value, not a token")
    fire(handle(), "pointerdown", { clientX: 20, clientY: 50 })
    // 20 sits 4px from 16 and from 24, out of reach: a tremble keeps it.
    fire(handle(), "pointermove", { clientX: 20.4, clientY: 50, buttons: 1 })
    await frame()
    assert.equal(element.style.paddingLeft, "20px", "a tremble moved the padding onto a token")
    assert.equal(badge().textContent, "20")
    // 20 + 5 = 25: nearest step is 24.
    fire(handle(), "pointermove", { clientX: 25, clientY: 50, buttons: 1 })
    await frame()
    assert.equal(element.style.paddingLeft, "24px", "the preview did not land on the token")
    assert.equal(badge().textContent, "Spacing/6")
    // jsdom is not a Mac, so the key is Ctrl. Pressed with the pointer still, it re-answers.
    press("keydown", { key: "Control", ctrlKey: true })
    await frame()
    assert.equal(element.style.paddingLeft, "25px", "Ctrl did not give the raw pixel at once")
    assert.equal(badge().textContent, "25")
    press("keyup", { key: "Control", ctrlKey: false })
    await frame()
    assert.equal(element.style.paddingLeft, "24px", "letting go of Ctrl did not go back to the scale")
    assert.equal(badge().textContent, "Spacing/6")
    fire(handle(), "pointerup", { clientX: 25, clientY: 50 })

    const [edit] = lib.edits()
    assert.equal(edit.to, "24px")
    assert.deepEqual(edit.token, { name: "Spacing/6", cssVar: "--spacing-6", value: "24px", utility: "p-6" })
    assert.equal(lib.editNoteText(edit), "Change the left padding to Spacing/6 (was 20px)")
    assert.equal(history.undo(), "Padding")
    assert.equal(history.canUndo(), false)
    // A key let go while another window has focus sends no keyup: losing the window lets go of it.
    press("keydown", { key: "Control", ctrlKey: true })
    assert.equal(lib.heldModifiers().mod, true)
    window.dispatchEvent(new window.Event("blur"))
    assert.equal(lib.heldModifiers().mod, false, "the mod key stayed held after the window lost focus")
  } finally {
    lib.config.designSystem.spacing = []
  }
})

await check("SH-44 plan 5: released with Ctrl held, the write is the raw pixel with no token", async () => {
  lib.config.designSystem.spacing = SCALE.slice()
  try {
    const element = selectCard()
    fire(app, "pointermove", { clientX: 66, clientY: 50, buttons: 0 })
    await frame()
    fire(handle(), "pointerdown", { clientX: 66, clientY: 50, ctrlKey: true })
    fire(handle(), "pointermove", { clientX: 71, clientY: 50, buttons: 1, ctrlKey: true })
    fire(handle(), "pointerup", { clientX: 71, clientY: 50, ctrlKey: true })
    press("keyup", { key: "Control", ctrlKey: false })
    assert.equal(element.style.gap, "17px")
    assert.equal(lib.edits()[0].token, undefined)
    assert.equal(lib.editNoteText(lib.edits()[0]).includes("Spacing/"), false)
  } finally {
    lib.config.designSystem.spacing = []
  }
})

await check("SH-57 a token named by a bare number reads by its variable in the badge and the note: space-6, not 6", async () => {
  // The real-browser run's tokens were `--space-1` to `--space-8`, which the
  // catalog names 1 to 8. The badge said "6" and the row "Change the left
  // padding to 6 (was 20px)": both read as six pixels, while the brief named
  // --space-6 all along.
  const named = (token) => lib.tokenDisplayName({ category: "spacing", values: {}, ...token })
  assert.equal(named({ name: "6", cssVar: "--space-6" }), "space-6")
  assert.equal(named({ name: "2xl", cssVar: "--spacing-2xl" }), "spacing-2xl", "a leaf that starts with a digit is not a word")
  // A path, a word, and a number with no variable to name it by stay as they were.
  assert.equal(named({ name: "spacing/md", cssVar: "--hx-space-md" }), "Spacing/md")
  assert.equal(named({ name: "Spacing/6", cssVar: "--spacing-6" }), "Spacing/6")
  assert.equal(named({ name: "brand", category: "color", cssVar: "--color-brand" }), "brand")
  assert.equal(named({ name: "success", category: "color", cssVar: "--color-success" }), "success")
  assert.equal(named({ name: "6" }), "6")
  lib.config.designSystem.spacing = [1, 2, 3, 4, 6, 8].map((step) => ({
    id: `spacing:${step}`, name: String(step), category: "spacing", values: { default: step * 4 }, cssVar: `--space-${step}`,
  }))
  try {
    const element = selectCard()
    fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
    await frame()
    fire(handle(), "pointerdown", { clientX: 20, clientY: 50 })
    // 20 + 5 = 25, 1px from 24: the magnet pulls it onto --space-6.
    fire(handle(), "pointermove", { clientX: 25, clientY: 50, buttons: 1 })
    await frame()
    assert.equal(element.style.paddingLeft, "24px")
    assert.equal(badge().textContent, "space-6")
    fire(handle(), "pointerup", { clientX: 25, clientY: 50 })
    const [edit] = lib.edits()
    assert.deepEqual(edit.token, { name: "space-6", cssVar: "--space-6", value: "24px", utility: null })
    assert.equal(lib.editNoteText(edit), "Change the left padding to space-6 (was 20px)")
  } finally {
    lib.config.designSystem.spacing = []
  }
})

await check("SH-45 plan 7: the handle carries the shared tooltip, with the mod key only when there is a scale", async () => {
  selectCard()
  fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
  await frame()
  assert.equal(tipOf(), spacingTip("padding", false))
  assert.equal(handle().hasAttribute("title"), false)
  fire(app, "pointermove", { clientX: 66, clientY: 50, buttons: 0 })
  await frame()
  assert.equal(tipOf(), spacingTip("gap", false))
  lib.config.designSystem.spacing = SCALE.slice()
  try {
    fire(app, "pointermove", { clientX: 8, clientY: 50, buttons: 0 })
    await frame()
    assert.equal(tipOf(), "Drag to change the padding. Alt both sides, Alt+Shift all four, Ctrl any pixel.")
    // Two tokens are not a scale, so there is nothing for the mod key to leave.
    lib.config.designSystem.spacing = [token(4), token(32)]
    fire(app, "pointermove", { clientX: 9, clientY: 50, buttons: 0 })
    await frame()
    assert.equal(tipOf(), "Drag to change the padding. Alt both sides, Alt+Shift all four.")
  } finally {
    lib.config.designSystem.spacing = []
  }
})

await check("SH-46 plan 1: a selected block element shows its padding handle and drags it", async () => {
  const element = mount('<article data-rect="0,0,300,120" style="padding:12px"><p data-rect="12,12,288,108">Body</p></article>')
  keys += 1
  history.resetHistory()
  lib.resetJournalForTest()
  lib.store.setState({ selection: [{ element, tagName: "article", componentName: "Card", source: { filePath: "src/Card.tsx", lineNumber: 4, columnNumber: 2, componentName: "Card" }, key: `block-${keys}` }], tool: "move", hovered: null })
  fire(app, "pointermove", { clientX: 150, clientY: 5, buttons: 0 })
  await frame()
  assert.equal(handle().style.display, "flex", "a block element showed no handle")
  assert.equal(handle().dataset.zone, "top")
  // Beside a flat bar the badge hangs from its start edge, 8px past the bar's end, so a long token name cannot cover the bar.
  assert.equal(badge().style.transform, "translate(164px, 12px) translate(0, -50%)")
  fire(handle(), "pointerdown", { clientX: 150, clientY: 12 })
  fire(handle(), "pointermove", { clientX: 150, clientY: 16, buttons: 1 })
  fire(handle(), "pointerup", { clientX: 150, clientY: 16 })
  assert.equal(element.style.paddingTop, "16px")
  assert.deepEqual(noted(), ["padding-top"])
})

await check("SH-52 hovering a margin shows its flat band and value; its drag is one Margin edit whose note names the token", async () => {
  lib.config.designSystem.spacing = [
    { id: "sm", name: "spacing/sm", category: "spacing", values: { default: 8 }, cssVar: "--space-sm" },
    { id: "md", name: "spacing/md", category: "spacing", values: { default: 16 }, cssVar: "--space-md" },
    { id: "lg", name: "spacing/lg", category: "spacing", values: { default: 24 }, cssVar: "--space-lg" },
  ]
  try {
    const element = mount('<article data-rect="0,40,300,140" style="margin:8px 0 0"><p data-rect="0,40,300,140">Body</p></article>')
    keys += 1
    history.resetHistory()
    lib.resetJournalForTest()
    lib.store.setState({ selection: [{ element, tagName: "article", componentName: "Card", source: null, key: `margin-${keys}` }], tool: "move", hovered: null })
    fire(app, "pointermove", { clientX: 150, clientY: 36, buttons: 0 })
    await frame()
    const flat = [...overlay.querySelectorAll(".de-space-band--margin")].filter((node) => node.style.display !== "none")
    assert.equal(flat.length, 1, "no margin band")
    assert.equal(badge().textContent, "8")
    assert.equal(handle().dataset.zone, "top")
    fire(handle(), "pointerdown", { clientX: 150, clientY: 29 })
    fire(handle(), "pointermove", { clientX: 150, clientY: 22, buttons: 1 })
    fire(handle(), "pointerup", { clientX: 150, clientY: 22 })
    assert.equal(element.style.marginTop, "16px")
    assert.equal(lib.editNoteText(lib.edits()[0]), "Change the top margin to Spacing/md (was 8px)")
    assert.equal(history.undo(), "Margin")
    assert.equal(history.canUndo(), false)
  } finally {
    lib.config.designSystem.spacing = []
  }
})

await check("SH-56 on the canvas ⌥ widens a margin drag to the opposite side, and ⌥⇧ skips an auto side", async () => {
  const drag = async (html, init) => {
    const element = mount(html)
    keys += 1
    history.resetHistory()
    lib.resetJournalForTest()
    lib.store.setState({ selection: [{ element, tagName: "article", componentName: "Card", source: null, key: `wide-${keys}` }], tool: "move", hovered: null })
    fire(app, "pointermove", { clientX: 150, clientY: 36, buttons: 0 })
    await frame()
    assert.equal(handle().dataset.zone, "top")
    fire(handle(), "pointerdown", { clientX: 150, clientY: 29, ...init })
    fire(handle(), "pointermove", { clientX: 150, clientY: 25, buttons: 1, ...init })
    fire(handle(), "pointerup", { clientX: 150, clientY: 25, ...init })
    return element
  }
  const both = await drag('<article data-rect="0,40,300,140" style="margin:8px 0"></article>', { altKey: true })
  assert.equal(both.style.marginTop, "12px")
  assert.equal(both.style.marginBottom, "12px", "⌥ did not reach the bottom margin")
  assert.equal(history.undo(), "Margin")
  const centred = await drag('<article data-rect="0,40,300,140" style="margin:8px auto 0"></article>', { altKey: true, shiftKey: true })
  assert.deepEqual([centred.style.marginTop, centred.style.marginBottom], ["12px", "12px"])
  assert.equal(centred.style.marginLeft, "auto", "⌥⇧ wrote px over an auto margin")
  assert.equal(centred.style.marginRight, "auto")
  fire(app, "pointermove", { clientX: 900, clientY: 900, buttons: 0, altKey: false, shiftKey: false })
})

await check("SH-54 the Spacing box's peek paints a side on every selected layer with no handle, or every band with no number", async () => {
  app.innerHTML = `
    <article data-rect="0,40,300,140" style="margin:8px 0 0; padding:24px 4px 0"></article>
    <article data-rect="0,200,300,300" style="margin:12px 0 0; padding:24px 4px 0"></article>`
  const [first, second] = app.children
  keys += 1
  const pick = (element, at) => ({ element, tagName: "article", componentName: "Card", source: null, key: `peek-${keys}-${at}` })
  lib.store.setState({ selection: [pick(first, 0), pick(second, 1)], tool: "move", hovered: null, interactive: false, chromeHidden: false })
  const shown = (selector) => [...overlay.querySelectorAll(selector)].filter((node) => node.style.display !== "none")
  const badges = () => shown(".de-space-badge").filter((node) => node !== badge()).map((node) => node.textContent)
  // Off the canvas, so no hover band joins in.
  fire(app, "pointermove", { clientX: 900, clientY: 900, buttons: 0 })
  try {
    lib.store.setState({ spacingPeek: { box: "margin", side: "top", label: "Spacing/sm" } })
    await frame()
    assert.equal(shown(".de-space-band--margin").length, 2, "one margin band per selected layer")
    assert.deepEqual(badges(), ["Spacing/sm", "12"], "the primary takes the label, the other its own px")
    assert.equal(handle().style.display, "none", "a peek draws no handle")
    const placed = () => shown(".de-space-badge").filter((node) => node !== badge()).map((node) => node.style.transform)
    // A thin margin's badge hangs 8px outside the band: 40 - 8 - 8.
    assert.equal(placed()[0], "translate(150px, 24px) translate(-50%, -50%)")
    lib.store.setState({ spacingPeek: { box: "padding", side: "left" } })
    await frame()
    // A thin padding's hangs wholly outside the border edge, 4px off it: on
    // the 4px band it would cover the band and meet the content's text.
    assert.equal(placed()[0], "translate(0px, 90px) translate(-50%, -50%) translate(calc(-50% + -4px), 0)")
    lib.store.setState({ spacingPeek: { box: "padding", side: "right" } })
    await frame()
    assert.equal(placed()[0], "translate(300px, 90px) translate(-50%, -50%) translate(calc(50% + 4px), 0)")
    lib.store.setState({ spacingPeek: { box: "padding", side: "top" } })
    await frame()
    // A band 20px or thicker holds its badge: 40 + 24 / 2.
    assert.equal(placed()[0], "translate(150px, 52px) translate(-50%, -50%)")

    lib.store.setState({ spacingPeek: "all" })
    await frame()
    // Each layer: one margin band (top) and three padding bands (top, left, right; bottom is 0).
    assert.equal(shown(".de-space-band--margin").length, 2)
    assert.equal(shown(".de-space-band").length, 8)
    assert.deepEqual(badges(), [], "all bands, no numbers")

    lib.store.setState({ spacingPeek: { box: "padding", side: "bottom" } })
    await frame()
    assert.equal(shown(".de-space-band").length, 0, "a zero side has no band")
    assert.deepEqual(badges(), ["0", "0"], "but it has its badge")

    lib.store.setState({ spacingPeek: { box: "margin", side: "top" }, interactive: true })
    await frame()
    assert.equal(shown(".de-space-band").length + badges().length, 0, "interactive mode paints nothing")
    lib.store.setState({ interactive: false, chromeHidden: true, spacingPeek: { box: "margin", side: "top" } })
    await frame()
    assert.equal(shown(".de-space-band").length + badges().length, 0, "a hidden editor paints nothing")
  } finally {
    lib.store.setState({ chromeHidden: false, spacingPeek: null })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
