/**
 * The color popover: every color well opens one anchored card that adjusts
 * the color in place and picks a color token.
 *
 * Driven like `paint-sections-cases.mjs`: each section on its own, with a
 * hand-built context and a recording writer that applies what it is given, and
 * an `invalidate` that re-renders, as the inspector does after every commit.
 * jsdom lays nothing out, so the area and the hue get a fixed box.
 *
 * Covers: the wells and the field opening one card, the list's starting row,
 * a drag as one commit, Escape, the area and hue keys, the color space kept,
 * the row's alpha, an unsupported space, surviving the card's own commit, a
 * bound color, a token pick, the value field, Tab, the grid, the effect and
 * Selection colors wells, keys that stay in the block, and one spelling.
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
  } finally {
    await closeAll()
  }
}

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true })
const { window } = dom
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "HTMLInputElement", "HTMLButtonElement",
  "HTMLSelectElement", "SVGElement", "SVGSVGElement", "Event", "MouseEvent", "KeyboardEvent", "PointerEvent",
  "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "localStorage",
]) {
  Object.defineProperty(globalThis, key, {
    value: key === "getComputedStyle" ? window.getComputedStyle.bind(window) : window[key],
    configurable: true,
    writable: true,
  })
}
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) })

const DEMO = {
  name: "Harness System",
  trackingUnit: "em",
  colors: [
    { id: "color:surface", name: "Surface/Base", category: "color", values: { default: "#ffffff" }, cssVar: "--hx-surface-base" },
    { id: "color:ink", name: "Text/Primary", category: "color", values: { default: "#0c1014" }, cssVar: "--hx-text-primary" },
    { id: "color:brand", name: "Brand/Primary", category: "color", values: { default: "#2f56c4" }, cssVar: "--hx-brand-primary" },
  ],
  spacing: [], radii: [], textStyles: [], uiTextStyles: [], effects: [], icons: [], motion: [],
  breakpoints: [], containerBreakpoints: [], responsiveMeasures: [],
  aliases: { cssVariables: [], tailwind: [] },
}

/** One module instance per catalog: `core/config.ts` reads the config once at load. */
async function load(fixture, designSystem) {
  globalThis.__DESIGNLAYER_CONFIG__ = designSystem ? { apiBase: "/__designlayer", designSystem } : undefined
  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: {
      contents: `
        export const __fixture = ${JSON.stringify(fixture)}
        export { fillSection } from "./src/panels/inspector/section-fill"
        export { strokeSection } from "./src/panels/inspector/section-stroke"
        export { effectsSection } from "./src/panels/inspector/section-effects"
        export { selectionColorsSection } from "./src/panels/inspector/section-selection-colors"
        export { getState, setState } from "./src/core/store"
        export { shellCss } from "./src/core/css"
        export { tokens } from "./src/core/tokens"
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

const plain = await load("plain", null)
const stocked = await load("stocked", DEMO)

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const frame = () => new Promise((resolve) => window.requestAnimationFrame(() => resolve()))

let serial = 0

/**
 * Renders `section` over fresh markup. `select` names the ids to select,
 * primary first. The writer applies each write to every selected element, as
 * the fan-out writer does, and `invalidate` re-renders unless `rerender` is off.
 */
function mount(surface, section, markup, { select, rerender = true } = {}) {
  window.document.body.replaceChildren()
  const host = window.document.createElement("div")
  host.innerHTML = markup
  window.document.body.append(host)
  const picked = select ? select.map((id) => window.document.getElementById(id)) : [host.firstElementChild]
  const selections = picked.map((element) => {
    serial += 1
    return { key: `pop:${serial}`, element, componentName: "Card", tagName: element.tagName.toLowerCase(), source: null }
  })
  const writes = []
  const batches = []
  const state = { node: null }
  const context = {
    editor: {
      apiBase: "http://127.0.0.1:0/api",
      bridge: { elementInfo: () => null },
      toast() {},
      getState: surface.getState,
      setState: surface.setState,
    },
    writer: {
      applyStyles: (_, list, summary) => {
        writes.push({ list, summary })
        for (const entry of selections) for (const { property, value } of list) entry.element.style.setProperty(property, value)
      },
      applyStylesBatch: (edits, summary) => {
        batches.push({ edits, summary })
        for (const edit of edits) for (const { property, value } of edit.writes) edit.selection.element.style.setProperty(property, value)
      },
      applyClasses() {},
    },
    selection: selections[0],
    selections,
    get computed() {
      return globalThis.getComputedStyle(selections[0].element)
    },
    invalidate() {
      if (!rerender) return
      const next = surface[section](context)
      state.node?.replaceWith(next)
      state.node = next
    },
  }
  state.node = surface[section](context)
  host.append(state.node)
  return { get node() { return state.node }, writes, batches, elements: picked, rerender: () => context.invalidate() }
}

/** jsdom leaves `var()` unresolved in a computed color; a browser resolves it. */
async function resolvingVars(run) {
  const real = globalThis.getComputedStyle
  const resolve = (style, value) => {
    const found = /^var\((--[\w-]+)\)$/.exec(String(value ?? "").trim())
    return found ? style.getPropertyValue(found[1]).trim() || value : value
  }
  globalThis.getComputedStyle = (node) => {
    const style = real(node)
    return new Proxy(style, {
      get(target, key) {
        if (key === "getPropertyValue") return (name) => resolve(target, target.getPropertyValue(name))
        const value = Reflect.get(target, key, target)
        return typeof value === "function" ? value.bind(target) : resolve(target, value)
      },
    })
  }
  try {
    return await run()
  } finally {
    globalThis.getComputedStyle = real
  }
}

const popover = () => window.document.querySelector(".de-token-popover")
const click = (node) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
const key = (target, name, init = {}) =>
  target.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }))
const keyup = (target, name) => target.dispatchEvent(new window.KeyboardEvent("keyup", { key: name, bubbles: true }))
const pointer = (target, type, x, y) =>
  target.dispatchEvent(new window.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, clientX: x, clientY: y }))

/** The area and the hue as a browser would lay them out: 240 × 120 and 240 × 16. */
function boxes() {
  const area = popover().querySelector(".de-cpop-area")
  const hue = popover().querySelector(".de-cpop-hue")
  const rect = (width, height) => () => ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0 })
  if (area) area.getBoundingClientRect = rect(240, 120)
  if (hue) hue.getBoundingClientRect = rect(240, 16)
  return { area, hue }
}

/** A press, three moves a frame apart, and a release, in the area. */
async function drag(area, moves = [[60, 30], [120, 60], [180, 90]], release = true) {
  pointer(area, "pointerdown", 20, 20)
  for (const [x, y] of moves) {
    pointer(area, "pointermove", x, y)
    await frame()
  }
  if (release) pointer(area, "pointerup", ...moves.at(-1))
  await tick()
}

/** An outside press closes whatever is open, so cases do not leak a card. */
async function closeAll() {
  window.document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }))
  await tick()
}

const well = (node, id = "fill") => node.querySelector(`[data-de-field="${id}.well"]`)
const lastValue = (writes) => writes.at(-1)?.list.at(-1)?.value

console.log("\nOpening")

await check("every color well is a button that opens one popover", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4;color:#ffffff">Hi</div>`)
  const stroke = mount(plain, "strokeSection", `<div style="border:1px solid #000000"></div>`)
  const effects = mount(plain, "effectsSection", `<div style="box-shadow:0 1px 2px rgba(0, 0, 0, 0.2)"></div>`)
  click(effects.node.querySelector('[aria-label="Effect settings"]'))
  const colors = mount(plain, "selectionColorsSection", `<section style="background-color:#ffffff"><b style="color:#101418">Hi</b></section>`)
  for (const [node, id, name] of [
    [view.node, "fill", "Pick fill color"],
    [view.node, "text", "Pick text color"],
  ]) {
    // The fill view was replaced in the document by the later mounts, but its node stands.
    const button = well(node, id)
    assert.ok(button?.matches('button.de-color-well[aria-haspopup="dialog"]'), `${id} has no well button`)
    assert.equal(button.getAttribute("aria-label"), name)
  }
  assert.ok(well(stroke.node, "stroke"), "Stroke has no well button")
  assert.ok(effects.node.querySelector('button.de-color-well[aria-label="Pick effect color"]'), "the effect has no well button")
  assert.ok(colors.node.querySelector('button.de-color-well[aria-label="Pick selection color"]'), "Selection colors has no well button")
  for (const node of [view.node, stroke.node, effects.node, colors.node]) {
    assert.equal(node.querySelector('input[type="color"]'), null, "a native color input is left")
  }

  const fresh = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  const button = well(fresh.node)
  click(button)
  assert.equal(window.document.querySelectorAll(".de-token-popover").length, 1)
  assert.ok(popover().querySelector(".de-cpop"), "the card has no color block")
  assert.equal(window.document.activeElement, popover().querySelector(".de-cpop-area"), "focus did not land in the area")
  assert.equal(button.getAttribute("aria-expanded"), "true")
  assert.equal(popover().querySelector(".de-token-popover-title").textContent, "Fill color")
})

await check("the paint row's token field opens the same popover, with the caret in Search", async () => {
  const view = mount(stocked, "fillSection", `<div style="background-color:#4a5df9"></div>`)
  click(view.node.querySelector('[data-de-field="design-system.fill-color"]'))
  assert.ok(popover()?.querySelector(".de-cpop"), "the field opened a list with no color block")
  assert.equal(window.document.activeElement, popover().querySelector(".de-token-search-input"))
  assert.equal(popover().querySelector(".de-token-custom"), null, "the paint row's list kept the Your own value footer")
})

await check("a press on the other trigger moves focus without closing; its own trigger closes", async () => {
  const view = mount(stocked, "fillSection", `<div style="background-color:#4a5df9"></div>`)
  const field = view.node.querySelector('[data-de-field="design-system.fill-color"]')
  click(well(view.node))
  const card = popover()
  click(field)
  assert.equal(popover(), card, "the other trigger reopened the card")
  assert.equal(window.document.activeElement, card.querySelector(".de-token-search-input"))
  assert.equal(field.getAttribute("aria-expanded"), "true")
  click(field)
  assert.equal(popover(), null, "its own trigger did not close it")
})

await check("the list opens on the bound token, or on the equal one", async () => {
  await resolvingVars(async () => {
    const bound = mount(stocked, "fillSection", `<div style="--hx-brand-primary:#2f56c4;background-color:var(--hx-brand-primary)"></div>`)
    click(well(bound.node))
    const row = popover().querySelector('[data-de-choice="color:brand"]')
    assert.equal(row.getAttribute("aria-selected"), "true", "the bound token is not checked")
  })
  await closeAll()
  const equal = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(equal.node))
  const row = popover().querySelector('[data-de-choice="color:brand"]')
  assert.equal(row.getAttribute("data-active"), "true", "the equal token is not the active row")
  assert.equal(row.getAttribute("aria-selected"), "false")
})

await check("a color no token equals rings no row until the arrows walk the list", async () => {
  const view = mount(stocked, "fillSection", `<div style="background-color:#123456"></div>`)
  click(view.node.querySelector('[data-de-field="design-system.fill-color"]'))
  assert.equal(popover().querySelector('.de-token-row[data-active="true"]'), null, "a token looks equal to a color it is not")
  const search = popover().querySelector(".de-token-search-input")
  assert.equal(search.hasAttribute("aria-activedescendant"), false)
  key(search, "ArrowDown")
  const rows = [...popover().querySelectorAll(".de-token-row")]
  assert.equal(rows[0].getAttribute("data-active"), "true", "the first arrow did not land on the first row")
  // A typed search is a cursor of its own: Enter takes the first match.
  search.value = "brand"
  search.dispatchEvent(new window.Event("input", { bubbles: true }))
  assert.equal(popover().querySelector('.de-token-row[data-active="true"]')?.getAttribute("data-de-choice"), "color:brand")
})

await check("a typed value that lands on a token reads in the matches state, and the list opens on it", async () => {
  const view = mount(stocked, "fillSection", `<div style="background-color:#123456"></div>`)
  click(well(view.node))
  const input = popover().querySelector(".de-cpop input")
  input.value = "2f56c4"
  key(input, "Enter")
  await tick()
  const name = view.node.querySelector('[data-de-field="design-system.fill-color"] .de-token-field-name')
  assert.ok(name.classList.contains("de-token-field-name--match"), `the field reads ${name.className}`)
  assert.equal(popover().querySelector('.de-token-row[data-active="true"]')?.getAttribute("data-de-choice"), "color:brand")
})

console.log("\nThe color block")

await check("a drag previews on every layer and commits once", async () => {
  const view = mount(plain, "fillSection", `<i id="a" style="background-color:#2f56c4"></i><i id="b" style="background-color:#2f56c4"></i>`, { select: ["a", "b"] })
  click(well(view.node))
  const { area } = boxes()
  pointer(area, "pointerdown", 20, 20)
  const seen = []
  for (const [x, y] of [[60, 30], [120, 60], [180, 90]]) {
    pointer(area, "pointermove", x, y)
    await frame()
    seen.push(view.elements.map((element) => element.style.backgroundColor))
  }
  for (const pair of seen) {
    assert.equal(pair[0], pair[1], "the layers previewed apart")
    assert.notEqual(pair[0], "rgb(47, 86, 196)", "a move drew nothing")
  }
  assert.equal(view.writes.length, 0, "a move filed an edit")
  pointer(area, "pointerup", 180, 90)
  await tick()
  assert.equal(view.writes.length, 1, "the release did not commit exactly once")
  assert.equal(view.writes[0].summary, "Set fill")
  assert.match(lastValue(view.writes), /^#[0-9a-f]{6}$/)
})

await check("a drag that ends where it started writes nothing", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const { area } = boxes()
  const start = area.getAttribute("aria-valuetext")
  key(area, "ArrowRight")
  key(area, "ArrowLeft")
  keyup(area, "ArrowRight")
  keyup(area, "ArrowLeft")
  await tick()
  assert.equal(area.getAttribute("aria-valuetext"), start)
  assert.equal(view.writes.length, 0, "a gesture back to its start filed an edit")
})

await check("Escape during a drag rewinds and writes nothing", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const { area } = boxes()
  await drag(area, [[200, 10]], false)
  assert.notEqual(view.elements[0].style.backgroundColor, "rgb(47, 86, 196)", "the drag previewed nothing")
  key(area, "Escape")
  pointer(area, "pointerup", 200, 10)
  await tick()
  assert.equal(view.elements[0].style.backgroundColor, "rgb(47, 86, 196)", "the preview was not rewound")
  assert.equal(view.writes.length, 0)
  assert.ok(popover(), "Escape during a drag closed the card")
})

await check("area keys preview, and the keyup commits once", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const { area } = boxes()
  for (let i = 0; i < 3; i += 1) key(area, "ArrowRight")
  assert.equal(view.writes.length, 0, "a held arrow filed an edit")
  keyup(area, "ArrowRight")
  await tick()
  assert.equal(view.writes.length, 1)
  const fresh = popover().querySelector(".de-cpop-area")
  const brightness = () => Number(/brightness (\d+)%/.exec(fresh.getAttribute("aria-valuetext"))[1])
  const before = brightness()
  key(fresh, "ArrowUp", { shiftKey: true })
  assert.equal(brightness(), before + 10)
  keyup(fresh, "ArrowUp")
})

await check("Escape during a held arrow rewinds and writes nothing", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const { area } = boxes()
  key(area, "ArrowRight", { shiftKey: true })
  assert.notEqual(view.elements[0].style.backgroundColor, "rgb(47, 86, 196)", "the arrow previewed nothing")
  key(area, "Escape")
  keyup(area, "ArrowRight")
  await tick()
  assert.equal(view.elements[0].style.backgroundColor, "rgb(47, 86, 196)")
  assert.equal(view.writes.length, 0)
  assert.ok(popover(), "Escape during a held arrow closed the card")
})

await check("Tab away with an arrow held commits once", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const { area } = boxes()
  key(area, "ArrowRight")
  key(area, "ArrowRight")
  popover().querySelector(".de-cpop input").focus()
  await tick()
  assert.equal(view.writes.length, 1, "leaving the area left the gesture open")
  keyup(popover().querySelector(".de-cpop input"), "ArrowRight")
  assert.equal(view.writes.length, 1)
})

await check("a scroll or a resize mid-drag commits once and closes", async () => {
  for (const send of [() => window.document.dispatchEvent(new window.Event("scroll")), () => window.dispatchEvent(new window.Event("resize"))]) {
    const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
    click(well(view.node))
    await drag(boxes().area, [[200, 10]], false)
    send()
    await tick()
    assert.equal(popover(), null, "the card stayed open")
    assert.equal(view.writes.length, 1, `the gesture wrote ${view.writes.length} times`)
  }
})

await check("hue keys step 1, Shift 10, Home and End", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#ff0000"></div>`)
  click(well(view.node))
  const { hue } = boxes()
  const read = []
  for (const [name, init] of [["ArrowRight", {}], ["ArrowRight", { shiftKey: true }], ["Home", {}], ["End", {}]]) {
    key(hue, name, init)
    read.push(hue.getAttribute("aria-valuenow"))
  }
  assert.deepEqual(read, ["1", "11", "0", "360"])
})

await check("an oklch fill writes oklch, never hex; P3 and oklab keep their spaces too", async () => {
  for (const [value, shape] of [
    ["oklch(0.6 0.2 250)", /^oklch\(/],
    ["color(display-p3 0.2 0.3 0.8)", /^color\(display-p3 /],
    ["oklab(0.6 -0.05 -0.15)", /^oklab\(/],
  ]) {
    const view = mount(plain, "fillSection", `<div style="background-color:${value}"></div>`)
    click(well(view.node))
    await drag(boxes().area)
    assert.equal(view.writes.length, 1, `${value} did not commit`)
    assert.match(lastValue(view.writes), shape, `${value} wrote ${lastValue(view.writes)}`)
    assert.doesNotMatch(lastValue(view.writes), /#/)
    await closeAll()
  }
})

await check("alpha is kept and never restated twice", async () => {
  const rgba = mount(plain, "fillSection", `<div style="background-color:rgba(47, 86, 196, 0.5)"></div>`)
  click(well(rgba.node))
  await drag(boxes().area)
  assert.match(lastValue(rgba.writes), /^rgba\(\d+,\d+,\d+,0\.5\)$/)
  await closeAll()
  const oklch = mount(plain, "fillSection", `<div style="background-color:oklch(0.6 0.2 250 / 0.5)"></div>`)
  click(well(oklch.node))
  await drag(boxes().area)
  assert.match(lastValue(oklch.writes), /\/ 0\.5\)$/)
  assert.doesNotMatch(lastValue(oklch.writes), /from/)
})

await check("a lab color shows no area and says so", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:lab(50 20 30)"></div>`)
  click(well(view.node))
  assert.equal(popover().querySelector(".de-cpop-area"), null)
  assert.equal(popover().querySelector(".de-cpop .de-hint").textContent, "lab() is kept as written. Type a value to change it.")
  const input = popover().querySelector(".de-cpop input")
  assert.equal(window.document.activeElement, input, "focus did not land in the value field")
  input.value = "#3a63d8"
  key(input, "Enter")
  assert.equal(lastValue(view.writes), "#3a63d8")
})

await check("the popover survives its own commit", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  const before = well(view.node)
  click(before)
  const card = popover()
  await drag(boxes().area)
  await tick()
  assert.equal(popover(), card, "the commit closed the card")
  const after = well(view.node)
  assert.notEqual(after, before, "the row was not rebuilt")
  assert.equal(after.getAttribute("aria-expanded"), "true", "the new well does not own the card")
  // And the next drag writes through the new row.
  await drag(boxes().area, [[10, 100]])
  assert.equal(view.writes.length, 2)
})

console.log("\nTokens")

await check("a drag on a bound color writes a raw value", async () => {
  await resolvingVars(async () => {
    const view = mount(stocked, "fillSection", `<div style="--hx-brand-primary:#2f56c4;background-color:var(--hx-brand-primary)"></div>`)
    click(well(view.node))
    assert.ok(popover().querySelector('[aria-selected="true"]'), "the bound token is not checked before the drag")
    await drag(boxes().area)
    await tick()
    assert.match(lastValue(view.writes), /^#[0-9a-f]{6}$/, "the drag did not write a raw value")
    const name = view.node.querySelector('[data-de-field="design-system.fill-color"] .de-token-field-name')
    assert.ok(name.classList.contains("de-token-field-name--plain"), "the field does not read the raw value")
    assert.equal(name.textContent, lastValue(view.writes).slice(1).toUpperCase())
    assert.equal(popover().querySelector('[aria-selected="true"]'), null, "the list kept its check")
  })
})

await check("a token pick binds, closes and returns focus", async () => {
  const view = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`, { rerender: false })
  const field = view.node.querySelector('[data-de-field="design-system.fill-color"]')
  click(field)
  key(popover().querySelector(".de-token-search-input"), "Enter")
  assert.equal(popover(), null, "the pick left the card open")
  assert.equal(window.document.activeElement, field)
  const write = view.writes.at(-1).list[0]
  assert.equal(write.token?.name, "Brand/Primary")
  assert.match(write.value, /var\(--hx-brand-primary/)
})

await check("the value field commits on Enter and stays open", async () => {
  const view = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const input = popover().querySelector(".de-cpop input")
  assert.equal(input.value, "2F56C4")
  input.focus()
  input.value = "3a63d8"
  key(input, "Enter")
  await tick()
  assert.equal(lastValue(view.writes), "#3a63d8")
  assert.ok(popover(), "Enter closed the card")
  assert.equal(window.document.activeElement, input, "the caret left the value field")
  input.value = "nope"
  key(input, "Enter")
  assert.ok(input.closest(".de-field").hasAttribute("data-de-rejected"), "refused text did not shake the field")
  assert.equal(input.value, "3A63D8")
  assert.equal(view.writes.length, 1)
  // Escape takes changed text back first, and closes only the second time.
  input.value = "ff00"
  key(input, "Escape")
  assert.equal(input.value, "3A63D8")
  assert.ok(popover(), "the first Escape closed the card")
  key(input, "Escape")
  assert.equal(popover(), null)
})

await check("a typed value with its own alpha is written as typed; one without keeps the row's", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:rgba(47, 86, 196, 0.5)"></div>`)
  click(well(view.node))
  const input = () => popover().querySelector(".de-cpop input")
  input().value = "3a63d880"
  key(input(), "Enter")
  assert.equal(lastValue(view.writes), "#3a63d880")
  await tick()
  input().value = "ff0000"
  key(input(), "Enter")
  assert.equal(lastValue(view.writes), "rgba(255,0,0,0.5)")
})

await check("a typed function the color math cannot read keeps the row's alpha, in the hex cell and the value field", async () => {
  const hex = mount(plain, "fillSection", `<div style="background-color:rgba(47, 86, 196, 0.5)"></div>`, { rerender: false })
  const cell = hex.node.querySelector(".de-paint-value")
  cell.value = "hsl(10 50% 50%)"
  cell.dispatchEvent(new window.Event("change", { bubbles: true }))
  assert.equal(lastValue(hex.writes), "hsl(from hsl(10 50% 50%) h s l / 0.5)")
  const real = globalThis.CSS
  globalThis.CSS = { supports: () => true }
  try {
    const view = mount(plain, "fillSection", `<div style="background-color:rgba(47, 86, 196, 0.5)"></div>`, { rerender: false })
    click(well(view.node))
    const input = popover().querySelector(".de-cpop input")
    input.value = "lab(50 20 30)"
    key(input, "Enter")
    assert.equal(lastValue(view.writes), "lab(from lab(50 20 30) l a b / 0.5)")
    input.value = "hsla(10, 50%, 50%, 0.3)"
    key(input, "Enter")
    assert.equal(lastValue(view.writes), "hsla(10, 50%, 50%, 0.3)", "a typed alpha was overwritten")
  } finally {
    globalThis.CSS = real
  }
})

await check("an undo while open is read anew; a selection change closes the card", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const start = boxes().area.getAttribute("aria-valuetext")
  await drag(boxes().area)
  await tick()
  assert.notEqual(popover().querySelector(".de-cpop input").value, "2F56C4")
  // What ⌘Z does: the style goes back and the panel rebuilds.
  view.elements[0].style.backgroundColor = "#2f56c4"
  view.rerender()
  await tick()
  assert.equal(popover().querySelector(".de-cpop input").value, "2F56C4", "the card kept the undone color")
  assert.equal(popover().querySelector(".de-cpop-area").getAttribute("aria-valuetext"), start)
  const writes = view.writes.length
  const other = mount(plain, "fillSection", `<div style="background-color:#ff0000"></div>`)
  await tick()
  assert.equal(popover(), null, "a new selection's row took over the card")
  assert.equal(view.writes.length, writes)
  assert.equal(other.writes.length, 0)
})

await check("the well repaints live while the rest of the row waits for the release", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  const button = well(view.node)
  click(button)
  const before = button.style.background
  await drag(boxes().area, [[230, 5]], false)
  assert.notEqual(button.style.background, before, "the well did not follow the drag")
  assert.equal(view.node.querySelector(".de-paint-value").value, "2F56C4", "the row repainted before the release")
  pointer(popover().querySelector(".de-cpop-area"), "pointerup", 230, 5)
})

await check("a grey keeps the hue the popover set across its own commit", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#808080"></div>`)
  click(well(view.node))
  const { hue, area } = boxes()
  for (let i = 0; i < 12; i += 1) key(hue, "ArrowRight", { shiftKey: true })
  keyup(hue, "ArrowRight")
  assert.equal(view.writes.length, 0, "a hue change on a grey wrote a color")
  key(area, "ArrowDown")
  keyup(area, "ArrowDown")
  await tick()
  assert.equal(view.writes.length, 1)
  assert.equal(popover().querySelector(".de-cpop-hue").getAttribute("aria-valuenow"), "120", "the grey's commit reset the hue")
})

await check("Tab stays inside the popover", async () => {
  const view = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const toggle = popover().querySelector('[aria-label="Show as grid"]')
  const close = popover().querySelector('[aria-label="Close Fill color picker"]')
  toggle.focus()
  key(toggle, "Tab")
  assert.equal(window.document.activeElement, close)
  key(close, "Tab", { shiftKey: true })
  assert.equal(window.document.activeElement, toggle)
})

await check("the grid is remembered", async () => {
  window.localStorage.removeItem("designlayer:color-token-view")
  const view = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const toggle = popover().querySelector('[aria-label="Show as grid"]')
  click(toggle)
  assert.equal(popover().querySelector(".de-token-list").getAttribute("data-de-view"), "grid")
  assert.equal(toggle.getAttribute("aria-pressed"), "true")
  assert.equal(window.localStorage.getItem("designlayer:color-token-view"), "grid")
  await closeAll()
  const again = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(again.node.querySelector('[data-de-field="design-system.fill-color"]'))
  assert.equal(popover().querySelector(".de-token-list").getAttribute("data-de-view"), "grid", "the grid was forgotten")
  const swatch = popover().querySelector('[data-de-choice="color:brand"]')
  assert.equal(swatch.getAttribute("aria-label"), "Brand/Primary", "a swatch does not carry its name")
  const rows = [...popover().querySelectorAll(".de-token-row")]
  const at = rows.findIndex((row) => row.getAttribute("data-active") === "true")
  key(popover().querySelector(".de-token-search-input"), "ArrowRight")
  assert.equal(rows.findIndex((row) => row.getAttribute("data-active") === "true"), (at + 1) % rows.length)
  window.localStorage.removeItem("designlayer:color-token-view")
})

await check("grid arrows go to the nearest swatch on the next row, and the swatch says its name", async () => {
  window.localStorage.setItem("designlayer:color-token-view", "grid")
  try {
    const view = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`)
    click(view.node.querySelector('[data-de-field="design-system.fill-color"]'))
    const rows = [...popover().querySelectorAll(".de-token-row")]
    // Two swatches on the first line, one under the first.
    const at = [[0, 0], [24, 0], [0, 24]]
    for (const [index, row] of rows.entries()) {
      const [left, top] = at[index]
      row.getBoundingClientRect = () => ({ left, top, width: 24, height: 24, right: left + 24, bottom: top + 24, x: left, y: top })
    }
    const search = popover().querySelector(".de-token-search-input")
    const active = () => rows.findIndex((row) => row.getAttribute("data-active") === "true")
    key(search, "ArrowLeft")
    while (active() !== 1) key(search, "ArrowRight")
    key(search, "ArrowDown")
    assert.equal(active(), 2, "↓ did not land on the swatch under it")
    key(search, "ArrowUp")
    assert.equal(active(), 0, "↑ did not take the nearest swatch by center")
    assert.ok(
      [...window.document.querySelectorAll(".de-tip")].some((tip) => tip.textContent.includes(rows[0].getAttribute("aria-label"))),
      "the swatch the arrows landed on did not say its name"
    )
  } finally {
    window.localStorage.removeItem("designlayer:color-token-view")
  }
})

await check("the card ends on the row's right edge, flips above, and shrinks its list in a short window", async () => {
  const real = window.HTMLElement.prototype.getBoundingClientRect
  const size = { innerWidth: window.innerWidth, innerHeight: window.innerHeight }
  const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top })
  let anchorTop = 100
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("de-prop-row") || this.hasAttribute("data-de-row")) return box(500, anchorTop, 260, 24)
    if (this.classList.contains("de-token-popover")) return box(0, 0, 264, 400)
    if (this.classList.contains("de-token-list")) return box(0, 0, 264, 200)
    return box(0, 0, 0, 0)
  }
  try {
    Object.assign(window, { innerWidth: 1000, innerHeight: 600 })
    const view = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`)
    click(well(view.node))
    assert.equal(popover().style.left, "496px", "the card does not end on the row's right edge")
    assert.equal(popover().style.top, "128px", "the card that fits below is not below")
    await closeAll()
    anchorTop = 500
    click(well(view.node))
    assert.equal(popover().style.top, "96px", "the card did not flip above")
    await closeAll()
    anchorTop = 300
    click(well(view.node))
    assert.equal(popover().style.top, "8px")
    assert.equal(popover().querySelector(".de-token-list").style.maxHeight, "384px", "the list did not give up height")
  } finally {
    window.HTMLElement.prototype.getBoundingClientRect = real
    Object.assign(window, size)
  }
})

await check("an effect color has no list; a Selection color commits in one batch", async () => {
  const effects = mount(stocked, "effectsSection", `<div style="box-shadow:0 1px 2px rgba(0, 0, 0, 0.2)"></div>`)
  click(effects.node.querySelector('[aria-label="Effect settings"]'))
  click(effects.node.querySelector('[aria-label="Pick effect color"]'))
  assert.equal(popover().querySelector(".de-token-list"), null, "the effect's card listed tokens")
  assert.equal(popover().querySelector(".de-cpop").nextElementSibling, null, "the effect's card does not end at its block")
  await drag(boxes().area)
  assert.equal(effects.writes.length, 1)
  assert.equal(effects.writes[0].summary, "Set effect color")
  assert.match(lastValue(effects.writes), /rgba\(\d+, ?\d+, ?\d+, ?0\.2\)/, `the shadow lost its alpha: ${lastValue(effects.writes)}`)
  await closeAll()

  const colors = mount(plain, "selectionColorsSection", `<section id="card" style="background-color:#ffffff"><b id="label" style="color:#ffffff">Hi</b><i style="background-color:#101418"></i></section>`)
  click(colors.node.querySelector('button.de-color-well[aria-label="Pick selection color"]'))
  assert.equal(popover().querySelector(".de-token-popover-title").textContent, "Selection color")
  await drag(boxes().area)
  assert.equal(colors.batches.length, 1, "Selection colors did not commit in one batch")
  assert.equal(colors.batches[0].summary, "Set selection color")
  assert.deepEqual(
    colors.batches[0].edits.map((edit) => edit.selection.element.id),
    ["card", "label"]
  )
})

await check("arrows in the area never walk the list", async () => {
  const view = mount(stocked, "fillSection", `<div style="background-color:#2f56c4"></div>`)
  click(well(view.node))
  const active = () => popover().querySelector('.de-token-row[data-active="true"]')?.getAttribute("data-de-choice")
  const before = active()
  const { area } = boxes()
  key(area, "ArrowDown")
  key(area, "ArrowDown")
  assert.equal(active(), before)
  keyup(area, "ArrowDown")
})

await check("Enter on the area closes and returns focus to the well", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4"></div>`, { rerender: false })
  const button = well(view.node)
  click(button)
  key(boxes().area, "Enter")
  assert.equal(popover(), null)
  assert.equal(window.document.activeElement, button)
})

await check("the text color row keeps the eye's slot, so its well lines up with Fill's", async () => {
  const view = mount(plain, "fillSection", `<div style="background-color:#2f56c4;color:#ffffff">Hi</div>`)
  const fill = well(view.node).closest(".de-paint-row")
  const text = well(view.node, "text").closest(".de-paint-row")
  assert.ok(fill.querySelector(".de-mini"), "Fill lost its eye")
  assert.equal(text.querySelector(".de-mini"), null, "Text color has an eye")
  assert.ok(text.classList.contains("de-paint-row--slot"), "the text row does not keep the eye's slot")
  assert.ok(!fill.classList.contains("de-paint-row--slot"))
  const { shellCss, tokens } = plain
  const rule = /\.de-paint-row--slot\s*\{\s*padding-inline-end:\s*(\d+)px/.exec(shellCss)
  assert.equal(Number(rule?.[1]), tokens.size.miniSize + tokens.space["2xs"], "the slot is not the eye plus its gap")
})

console.log("\nOne spelling for a raw color")

await check("Fill, Selection colors and the value field print a raw color the same way", async () => {
  const fill = mount(stocked, "fillSection", `<div style="background-color:#4a5df9"></div>`)
  const text = fill.node.querySelector('[data-de-field="design-system.fill-color"] .de-token-field-name').textContent
  assert.equal(text, "4A5DF9")
  click(well(fill.node))
  assert.equal(popover().querySelector(".de-cpop input").value, text)
  await closeAll()
  const plainFill = mount(plain, "fillSection", `<div style="background-color:#4a5df9"></div>`)
  assert.equal(plainFill.node.querySelector(".de-paint-value").value, text)
  const colors = mount(stocked, "selectionColorsSection", `<section style="background-color:#4a5df9"><b style="color:#ffffff">Hi</b></section>`)
  const names = [...colors.node.querySelectorAll(".de-token-field-name")].map((node) => node.textContent)
  assert.ok(names.includes(text), `Selection colors printed ${names.join(", ")}`)
  const oklch = mount(plain, "fillSection", `<div style="background-color:oklch(0.62 0.21 259.8 / 0.5)"></div>`)
  assert.equal(oklch.node.querySelector(".de-paint-value").value, "oklch(0.62 0.21 259.8)")
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
