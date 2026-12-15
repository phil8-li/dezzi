/**
 * Hidden chrome is inert.
 *
 * Once the editor is hidden (⌘., the bar's hide control, the escape stop) the
 * page is the designer's again, and the one piece of the editor left to touch
 * is the launcher that brings it back. Everything else the editor drew has to
 * stop drawing, stop taking the pointer, and leave the Tab order.
 *
 * Two parts broke that, for the same reason: neither is inside the surface it
 * belongs to, so that surface's hidden state never reached it. The panel seams
 * are the panels' siblings in the rail, and stayed over the app at the panels'
 * old edges — lit on hover, draggable, focusable. The escape stop is a child of
 * the root rather than of anything that hides, and stayed in the Tab order
 * offering to hide an editor that was already hidden.
 *
 * So this suite does not name those two. It boots the chrome the way
 * `src/index.ts` does — shell, bar and both panels, in the shell's own slots —
 * hides it, and sweeps every node the editor built (`el()` stamps
 * `data-dezzi` on all of them). A part added later outside its surface
 * fails here without anyone having to know it exists.
 *
 * jsdom lays nothing out, so "takes the pointer" is read the way the browser
 * decides it before geometry: drawn at all, visible, and not
 * `pointer-events: none`. A box clipped to nothing by `clip-path: inset(50%)`
 * cannot be hit and is left to the Tab-order half.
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

const dom = new JSDOM('<!doctype html><html><head></head><body><main id="app"></main></body></html>', {
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom

/* jsdom has no ResizeObserver, pointer capture or layout; the chrome uses all three. */
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.Element.prototype.setPointerCapture = function setPointerCapture() {}
window.Element.prototype.releasePointerCapture = function releasePointerCapture() {}
window.Element.prototype.scrollIntoView ??= function scrollIntoView() {}
window.document.elementsFromPoint = () => []
/* The rulers draw on a canvas jsdom cannot draw on; they skip a missing context. */
window.HTMLCanvasElement.prototype.getContext = () => null
globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
  }
}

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
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
  "AbortController",
  "AbortSignal",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
for (const key of ["addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, key, { value: window[key].bind(window), configurable: true, writable: true })
}

// The panels ask the server for apps, libraries and agent status as they mount.
const serve = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ apps: [], libraries: [], tools: [], listening: false, agents: 0 }),
})
globalThis.fetch = serve
window.fetch = serve
/*
 * Three spacing tokens, so a Spacing box cell opens its token list: that list
 * hangs off `document.body` like the colour popover and has to go with the
 * editor too. `config.ts` reads this once, at module load.
 */
globalThis.__DEZZI_CONFIG__ = {
  apiBase: "/__dezzi",
  host: { framework: "react", tailwind: false },
  designSystem: {
    name: "Fixture System", trackingUnit: "em", colors: [], radii: [], textStyles: [], uiTextStyles: [],
    effects: [], icons: [], motion: [], breakpoints: [], containerBreakpoints: [], responsiveMeasures: [],
    aliases: { cssVariables: [], tailwind: [] },
    spacing: [8, 16, 24].map((px, index) => ({
      id: `spacing:${["sm", "md", "lg"][index]}`, name: `spacing/${["sm", "md", "lg"][index]}`, category: "spacing",
      values: { default: px }, cssVar: `--fx-space-${["sm", "md", "lg"][index]}`,
    })),
  },
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { mountShell } from "./src/shell/shell"
      export { createContext } from "./src/core/context"
      export { installToolbar } from "./src/shell/toolbar"
      export { installFind } from "./src/shell/find"
      export { installLeftPanel } from "./src/panels/left"
      export { installInspector } from "./src/panels/inspector/index"
      export { installShortcuts } from "./src/shell/shortcuts"
      export { installRulers } from "./src/shell/rulers"
      export { setState, getState } from "./src/core/store"
      export { installAnnotations } from "./src/annotations/canvas"
      export { addAnnotation } from "./src/annotations/store"
      export { editCount } from "./src/annotations/journal"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const editor = await import(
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

editor.setState({ layersOpen: true, inspectorOpen: true, chromeHidden: false, interactive: false, rulers: true })
const shell = editor.mountShell()
const context = editor.createContext(bridge, shell.slots)
editor.installToolbar(context)
editor.installFind(context)
editor.installLeftPanel(context)
editor.installInspector(context)
// One guide on the page, so the rulers' corner is a Tab stop to sweep.
window.localStorage.setItem("dezzi:guides:/", '[{"axis":"y","at":100}]')
editor.installRulers(context)
editor.installShortcuts(context)

const frame = () => new Promise((resolve) => window.requestAnimationFrame(() => setTimeout(resolve, 0)))
// The editor arrives by playing its exit backwards (see shell.ts); wait it out.
for (let frames = 0; shell.root.classList.contains("de-root--arriving") && frames < 30; frames++) {
  await frame()
}

// ─────────────────────────────────────────────────────────── reading ───────

/** The way back, and the one part of the chrome a hidden editor keeps. */
const LAUNCHER = ".de-launcher"

const style = (node) => window.getComputedStyle(node)

/** Out of the box tree, by itself or by an ancestor. */
const undrawn = (node) => {
  for (let at = node; at instanceof window.Element; at = at.parentElement) {
    if (at.hidden || at.hasAttribute("inert") || style(at).display === "none") return true
  }
  return false
}

/** `visibility` and `pointer-events` inherit; the nearest declaration wins. */
const inherited = (node, property, initial) => {
  for (let at = node; at instanceof window.Element; at = at.parentElement) {
    const value = style(at).getPropertyValue(property)
    if (value) return value
  }
  return initial
}

const ours = (node) => node.closest("[data-dezzi]") !== null && !node.closest(LAUNCHER)

const FOCUSABLE =
  'a[href], button, input, select, textarea, iframe, summary, [tabindex], [contenteditable=""], [contenteditable="true"]'

/** Chrome a Tab press can land on. */
const tabStops = () =>
  [...window.document.querySelectorAll(FOCUSABLE)].filter(
    (node) =>
      ours(node) &&
      node.getAttribute("tabindex") !== "-1" &&
      !node.disabled &&
      !undrawn(node) &&
      inherited(node, "visibility", "visible") !== "hidden"
  )

/** Chrome the pointer can land on: drawn, visible, and not handing the pointer through. */
const pointerTargets = () =>
  [...window.document.querySelectorAll("*")].filter(
    (node) =>
      ours(node) &&
      !undrawn(node) &&
      inherited(node, "visibility", "visible") !== "hidden" &&
      inherited(node, "pointer-events", "auto") !== "none" &&
      !/inset\(50%\)/.test(style(node).clipPath ?? style(node).getPropertyValue("clip-path"))
  )

const name = (node) => {
  const label = node.getAttribute("aria-label") || node.getAttribute("title") || node.textContent.trim().slice(0, 24)
  return `${node.tagName.toLowerCase()}${[...node.classList].map((c) => `.${c}`).join("")}${label ? ` "${label}"` : ""}`
}
const list = (nodes) => nodes.slice(0, 8).map(name).join("\n         ")

// ─────────────────────────────────────────────────────────── cases ─────────

console.log("\nHidden chrome")

/*
 * The population first. A sweep that finds nothing to check passes whatever
 * the stylesheet says, so the shown editor has to offer plenty of both — and
 * the two parts that broke this before have to be among them.
 */
// A selection, so the Design tab draws its Spacing box and the sweep reaches its cells.
window.Element.prototype.scrollIntoView ??= function scrollIntoView() {}
const selected = window.document.createElement("section")
window.document.body.append(selected)
context.select(selected)
await frame()

await check("the shown editor offers Tab stops and pointer targets to sweep", () => {
  editor.setState({ chromeHidden: false })
  const stops = tabStops()
  assert.ok(stops.some((node) => node.matches(".de-box-cell")), "the Spacing box's cells are not in the sweep")
  assert.ok(stops.length >= 10, `only ${stops.length} Tab stops in the shown chrome — the sweep has nothing to check`)
  assert.ok(pointerTargets().length >= 10, "the shown chrome takes the pointer almost nowhere")
  for (const selector of [".de-separator--left", ".de-separator--right", ".de-escape"]) {
    assert.ok(
      stops.some((node) => node.matches(selector)),
      `${selector} is not a Tab stop in the shown chrome, so the hidden case cannot see it`
    )
  }
})

await check("the Spacing box's peek describes one element: selecting another clears it", async () => {
  editor.setState({ spacingPeek: { box: "padding", side: "left", label: "18" } })
  const other = window.document.createElement("section")
  window.document.body.append(other)
  context.select(other)
  await frame()
  assert.equal(editor.getState().spacingPeek, null, "the canvas would show the last element's side on this one")
  context.select(selected)
  await frame()
  other.remove()
})

await check("hidden, nothing but the launcher is a Tab stop", () => {
  editor.setState({ chromeHidden: true })
  const stops = tabStops()
  editor.setState({ chromeHidden: false })
  assert.equal(stops.length, 0, `Tab still reaches hidden chrome:\n         ${list(stops)}`)
})

await check("hidden, nothing but the launcher takes the pointer", () => {
  editor.setState({ chromeHidden: true })
  const targets = pointerTargets()
  editor.setState({ chromeHidden: false })
  assert.equal(targets.length, 0, `the pointer still lands on hidden chrome:\n         ${list(targets)}`)
})

/*
 * What was open when the editor went away goes with it.
 *
 * Menus and sheets hang off `document.body` or the overlay layer, outside
 * anything that hides, and ⌘. is not a key any of them closes on — so each one
 * stayed over the page, still clickable, until it was told. The two that live
 * in the chrome this suite boots are opened here; the layer menu and the token
 * list have the same case in `context-menu-cases.mjs` and
 * `apply-token-cases.mjs`.
 */
await check("hidden, a menu or sheet left open goes with the editor", () => {
  editor.setState({ chromeHidden: false })
  const chooser = window.document.querySelector("button.de-app-chooser")
  assert.ok(chooser, "no app chooser in the left panel to open")
  chooser.click()
  const chooserMenu = window.document.getElementById(chooser.getAttribute("aria-controls"))
  assert.equal(chooserMenu?.style.display, "block", "the app chooser did not open")
  window.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "?", code: "Slash", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })
  )
  assert.ok(window.document.querySelector("dialog.de-shortcuts"), "the shortcuts sheet did not open")

  editor.setState({ chromeHidden: true })
  const menuShown = chooserMenu.style.display
  const sheet = window.document.querySelector("dialog.de-shortcuts")
  const stops = tabStops()
  const targets = pointerTargets()
  editor.setState({ chromeHidden: false })
  assert.equal(menuShown, "none", "the app chooser stayed open over the page")
  assert.equal(sheet, null, "the shortcuts sheet stayed open over the page")
  assert.equal(stops.length, 0, `Tab still reaches hidden chrome:\n         ${list(stops)}`)
  assert.equal(targets.length, 0, `the pointer still lands on hidden chrome:\n         ${list(targets)}`)
})

/*
 * The colour popover is a surface on `document.body` like the token list, and
 * a drag held when the editor hides keeps what it previewed: one note, then
 * nothing of the card is left to reach.
 */
await check("hidden, the colour popover goes with the editor, and a held drag commits once", async () => {
  editor.setState({ chromeHidden: false })
  const box = window.document.createElement("div")
  box.style.backgroundColor = "#2f56c4"
  window.document.getElementById("app").append(box)
  context.select(box)
  await frame()
  await frame()
  const well = window.document.querySelector('[data-de-field="fill.well"]')
  assert.ok(well, "no fill well in the Design tab")
  well.click()
  const area = window.document.querySelector(".de-token-popover .de-cpop-area")
  assert.ok(area, "the well opened no colour popover")
  const press = (type, x, y) =>
    area.dispatchEvent(new window.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, clientX: x, clientY: y }))
  const notes = editor.editCount()
  press("pointerdown", 10, 10)
  press("pointermove", 40, 30)
  await frame()
  editor.setState({ chromeHidden: true })
  const left = window.document.querySelectorAll(".de-token-popover").length
  const stops = tabStops()
  const committed = editor.editCount() - notes
  editor.setState({ chromeHidden: false })
  box.remove()
  assert.equal(left, 0, "the colour popover stayed open over the page")
  assert.equal(stops.length, 0, `Tab still reaches hidden chrome:\n         ${list(stops)}`)
  assert.equal(committed, 1, "the held drag did not commit exactly once")
})

/*
 * A drawing's ink belongs to the page as its pin does, and goes with it: it
 * is not chrome a person can reach, but over a hidden editor it would be a
 * mark nothing on screen explains.
 */
await check("hidden, a drawing's ink goes with the pins and comes back with them", async () => {
  editor.setState({ chromeHidden: false })
  editor.installAnnotations(context)
  const element = window.document.getElementById("app")
  element.getBoundingClientRect = () => ({ x: 20, y: 20, left: 20, top: 20, right: 220, bottom: 120, width: 200, height: 100 })
  editor.addAnnotation({
    kind: "drawing",
    comment: "Circle this",
    url: window.location.href,
    rect: { x: 40, y: 40, width: 100, height: 50 },
    target: null,
    selectedText: null,
    element,
    strokes: [[[0.1, 0.2, 2], [0.6, 0.7, 3]]],
    sketch: [],
  })
  await frame()
  await frame()
  const ink = () => window.document.querySelector("svg.de-ann-ink")
  assert.ok(ink(), "the drawing drew no ink, so the hidden case proves nothing")
  editor.setState({ chromeHidden: true })
  await frame()
  const hiddenInk = ink()
  editor.setState({ chromeHidden: false })
  await frame()
  await frame()
  assert.equal(hiddenInk, null, "the ink stayed over the page with the editor hidden")
  assert.ok(ink(), "the ink did not come back with the editor")
})

/*
 * The rulers sit in the overlay layer, which stays drawn while the editor is
 * hidden (the pins are the page's), so they hide themselves, and the room they
 * took goes back to the page in the same step.
 */
await check("hidden, the rulers go and give their room back; shown, they return", () => {
  editor.setState({ chromeHidden: false })
  const rulers = window.document.querySelector(".de-rulers")
  assert.ok(rulers && !undrawn(rulers), "the rulers are not up, so the hidden case proves nothing")
  assert.ok(tabStops().some((node) => node.matches(".de-ruler-corner")), "the rulers' corner is not a Tab stop with a guide to clear")
  assert.ok(pointerTargets().some((node) => node.matches(".de-ruler")), "the rulers take no pointer while shown")
  assert.equal(window.document.documentElement.style.getPropertyValue("--de-top"), "20px")
  editor.setState({ chromeHidden: true })
  const gone = undrawn(rulers)
  const room = window.document.documentElement.style.getPropertyValue("--de-top")
  editor.setState({ chromeHidden: false })
  assert.ok(gone, "the rulers stayed over a hidden editor")
  assert.equal(room, "0px", "a hidden editor kept the rulers' room")
  assert.ok(!undrawn(rulers), "the rulers did not come back with the editor")
})

await check("hidden, an open Find bar closes and leaves no drawn or focusable node", () => {
  editor.setState({ chromeHidden: false })
  const mac = /Mac|iPhone|iPad|iPod/.test(window.navigator.platform || window.navigator.userAgent)
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "f", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }))
  assert.ok(window.document.querySelector(".de-find"), "Find shortcut did not open the Find bar")
  editor.setState({ chromeHidden: true })
  const left = window.document.querySelector(".de-find")
  const stops = tabStops().filter((node) => node.closest(".de-find"))
  const hits = pointerTargets().filter((node) => node.closest(".de-find"))
  editor.setState({ chromeHidden: false })
  assert.equal(left, null, "the Find bar stayed mounted after hiding the editor")
  assert.deepEqual(stops, [], "the Find bar kept a Tab stop while hidden")
  assert.deepEqual(hits, [], "the Find bar kept a pointer target while hidden")
})

/*
 * Everything on at once: the rulers with a guide, a drawing's ink, and a
 * Spacing box cell's token list open, then the colour popover in its place
 * (one card is open at a time). Each case above opens one of them; this sweeps
 * every node with all of them up, so two surfaces that each hide alone but
 * hold each other up (one card's watch reopening, the room held by a list)
 * fail here.
 */
await check("hidden with the rulers, a guide, ink and an open box token list or colour popover, nothing is left to reach", async () => {
  editor.setState({ chromeHidden: false })
  const target = window.document.createElement("div")
  target.style.backgroundColor = "#2f56c4"
  target.style.padding = "16px"
  window.document.getElementById("app").append(target)
  context.select(target)
  await frame()
  await frame()
  const rulers = window.document.querySelector(".de-rulers")
  assert.ok(rulers && !undrawn(rulers), "the rulers are not up")
  assert.ok(window.document.querySelector(".de-ruler-guide"), "no guide on the page")
  assert.ok(window.document.querySelector("svg.de-ann-ink"), "no ink on the page")

  const cell = window.document.querySelector('[data-de-field="box.padding.top"]')
  assert.ok(cell, "no Spacing box cell in the Design tab")
  cell.focus()
  cell.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
  assert.ok(window.document.querySelector(".de-token-popover"), "the box cell opened no token list")
  const sweep = async () => {
    editor.setState({ chromeHidden: true })
    await frame()
    const found = {
      cards: window.document.querySelectorAll(".de-token-popover").length,
      ink: window.document.querySelector("svg.de-ann-ink") !== null,
      rulers: !undrawn(rulers),
      room: window.document.documentElement.style.getPropertyValue("--de-top"),
      stops: tabStops(),
      targets: pointerTargets(),
    }
    editor.setState({ chromeHidden: false })
    await frame()
    await frame()
    return found
  }
  const listed = await sweep()
  assert.equal(listed.cards, 0, "the box token list stayed open over the page")
  assert.equal(listed.ink, false, "the ink stayed with the box token list open")
  assert.equal(listed.rulers, false, "the rulers stayed with the box token list open")
  assert.equal(listed.room, "0px", "the rulers' room stayed with the box token list open")
  assert.equal(listed.stops.length, 0, `Tab still reaches hidden chrome:\n         ${list(listed.stops)}`)
  assert.equal(listed.targets.length, 0, `the pointer still lands on hidden chrome:\n         ${list(listed.targets)}`)

  const well = window.document.querySelector('[data-de-field="fill.well"]')
  assert.ok(well, "no fill well in the Design tab")
  well.click()
  assert.ok(window.document.querySelector(".de-token-popover .de-cpop-area"), "the well opened no colour popover")
  const found = await sweep()
  target.remove()
  assert.equal(found.cards, 0, "the colour popover stayed open over the page")
  assert.equal(found.ink, false, "the ink stayed with the colour popover open")
  assert.equal(found.rulers, false, "the rulers stayed with the colour popover open")
  assert.equal(found.stops.length, 0, `Tab still reaches hidden chrome:\n         ${list(found.stops)}`)
  assert.equal(found.targets.length, 0, `the pointer still lands on hidden chrome:\n         ${list(found.targets)}`)
  assert.ok(!undrawn(rulers), "the rulers did not come back with the editor")
})

await check("hidden, the launcher is still there to bring it back", () => {
  editor.setState({ chromeHidden: true })
  const launcher = shell.root.querySelector(LAUNCHER)
  const reachable = launcher && !undrawn(launcher) && inherited(launcher, "visibility", "visible") !== "hidden"
  editor.setState({ chromeHidden: false })
  assert.ok(reachable, "a hidden editor has no way back")
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
