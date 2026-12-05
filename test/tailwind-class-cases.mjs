/**
 * Which property a Tailwind colour class sets, when its colour is a project
 * name the palette list does not know (`text-lumi-on-surface`).
 *
 * A colour edit's brief says "replace `text-lumi-on-surface` with …" only when
 * `propertyForClass` places that class on `color`; otherwise the agent reads
 * "add …" and the old class stays beside the new one. Size, weight and layout
 * classes on the same stems must stay what they are.
 *
 * Usage: node test/tailwind-class-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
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
for (const key of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement", "Event", "CustomEvent", "getComputedStyle"]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
globalThis.__DESIGNLAYER_CONFIG__ = { host: { framework: "react", tailwind: true } }

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { propertyForClass, toClassUpdate } from "./src/core/tailwind"
      export { editInstructions } from "./src/annotations/edit-words"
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
const ui = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)

console.log("\nA multi-word project colour, with no stylesheet to ask")

check("each colour stem places a custom multi-word colour on its property", () => {
  const cases = {
    "text-lumi-on-surface": "color",
    "bg-lumi-surface-container": "background-color",
    "bg-lumi-surface-container/50": "background-color",
    "border-lumi-outline-variant": "border-color",
    "fill-lumi-on-surface": "fill",
    "stroke-lumi-on-surface": "stroke",
    "ring-lumi-primary-container": "--tw-ring-color",
    "outline-lumi-primary-container": "outline-color",
    "decoration-lumi-primary-container": "text-decoration-color",
    "from-lumi-primary-container": "background-image",
    "via-lumi-primary-container": "background-image",
    "to-lumi-primary-container": "background-image",
    "divide-lumi-outline-variant": "divide-color",
    "placeholder-lumi-on-surface-variant": "placeholder-color",
    "caret-lumi-primary-container": "caret-color",
    "accent-lumi-primary-container": "accent-color",
    "hover:text-lumi-on-surface": "color",
    "md:bg-lumi-surface-container": "background-color",
  }
  for (const [name, property] of Object.entries(cases)) assert.equal(ui.propertyForClass(name), property, name)
})

check("palette colours on the newly read stems are colours too", () => {
  assert.equal(ui.propertyForClass("decoration-red-500"), "text-decoration-color")
  assert.equal(ui.propertyForClass("caret-blue-600"), "caret-color")
  assert.equal(ui.propertyForClass("from-red-500"), "background-image")
  assert.equal(ui.propertyForClass("to-transparent"), "background-image")
})

check("size, weight and layout classes on the same stems stay what they are", () => {
  const cases = {
    "text-lg": "font-size",
    "text-center": "text-align",
    "border-2": "border-width",
    "border-dashed": "border-style",
    "text-balance": null,
    "border-x": null,
    "ring-2": null,
    "outline-none": null,
    "bg-cover": null,
    "bg-gradient-to-r": null,
    "stroke-2": null,
    "decoration-wavy": null,
    "text-ellipsis": null,
    "text-wrap": null,
    "border-t-red-500": null,
    "ring-offset-2": null,
    "ring-offset-red-500": null,
    "outline-offset-2": null,
    "bg-no-repeat": null,
    "bg-left-top": null,
    "bg-linear-to-r": null,
    "text-shadow-lg": null,
    "border-spacing-2": null,
    "divide-x-2": null,
    "from-50%": null,
  }
  for (const [name, property] of Object.entries(cases)) assert.equal(ui.propertyForClass(name), property, name)
})

check("the brief for a colour edit replaces the project colour class", () => {
  const lines = ui.editInstructions({
    id: "edit-1",
    createdAt: new Date().toISOString(),
    property: "color",
    from: "rgb(28, 27, 31)",
    to: "rgb(255, 0, 102)",
    target: {
      tagName: "p", componentName: "Card", className: "mt-2 text-lumi-on-surface text-sm", id: null,
      selector: "p", text: "", filePath: null, lineNumber: null, ancestry: [], computed: {}, components: [],
    },
  })
  const tailwind = lines.find((line) => line.startsWith("Tailwind:")) ?? ""
  assert.match(tailwind, /^Tailwind: replace `text-lumi-on-surface` with /, lines.join("\n"))
})

console.log("\nThe page's stylesheet decides where it can")

const sheet = window.document.createElement("style")
sheet.textContent = `
  @layer utilities {
    .text-brand { color: var(--color-brand); }
    .text-display-large { font-size: 3.5rem; line-height: 4rem; }
    .hover\\:bg-ink:hover { background-color: var(--color-ink); }
    .text-balance { text-wrap: balance; }
  }
`
window.document.head.append(sheet)

check("a one-word project colour is a colour when its rule writes color", () => {
  assert.equal(ui.propertyForClass("text-brand"), "color")
  assert.equal(ui.propertyForClass("hover:bg-ink"), "background-color")
})

check("a multi-word name whose rule writes font-size is a font size, not a colour", () => {
  assert.equal(ui.propertyForClass("text-display-large"), "font-size")
})

check("a stylesheet rule never turns a non-colour class into a colour", () => {
  assert.equal(ui.propertyForClass("text-balance"), null)
  assert.equal(ui.propertyForClass("text-lg"), "font-size")
})

console.log("\nA child's own place in a flex line or a grid cell")

// The Design tab's align row writes these on the selected element itself.
check("`justify-self: center` maps to `justify-self-center`", () => {
  const update = ui.toClassUpdate("justify-self", "center")
  assert.equal(update.tailwindToken, "justify-self-center")
  assert.equal(new RegExp(update.classPattern).test("justify-self-end"), true, "an old justify-self class stays")
  assert.equal(new RegExp(update.classPattern).test("justify-center"), false, "it would take justify-content's class")
  assert.equal(ui.propertyForClass("justify-self-start"), "justify-self")
})

check("`align-self: start` maps to `self-start`, as `flex-start` does", () => {
  assert.equal(ui.toClassUpdate("align-self", "start").tailwindToken, "self-start")
  assert.equal(ui.toClassUpdate("align-self", "end").tailwindToken, "self-end")
  assert.equal(ui.toClassUpdate("align-self", "flex-start").tailwindToken, "self-start")
})

console.log("\nAn absolute element's offsets")

check("`right: -6px` maps to `right-[-6px]` and removes a `-right-2` class", () => {
  const update = ui.toClassUpdate("right", "-6px")
  assert.equal(`${update.tailwindPrefix}-[${update.value}]`, "right-[-6px]")
  assert.deepEqual(update.relatedPrefixes, ["inset", "inset-x"])
  assert.equal(ui.propertyForClass("-right-2"), "right")
  assert.equal(ui.propertyForClass("top-0"), "top")
  const lines = ui.editInstructions({
    id: "edit-1",
    createdAt: new Date().toISOString(),
    property: "right",
    from: "-8px",
    to: "-6px",
    target: { tagName: "span", componentName: "PlanCard", className: "absolute -right-2 top-0", id: null, selector: "span", text: "", filePath: null, lineNumber: null, ancestry: [], computed: {}, components: [] },
  })
  assert.ok(lines.includes("Tailwind: replace `-right-2` with `right-[-6px]`."), lines.join("\n"))
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
