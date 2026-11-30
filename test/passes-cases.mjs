/**
 * Passes (`src/annotations/passes.ts`): one-click requests on the selected
 * element, and the `passes` config key that carries a project's own.
 *
 * Pins:
 *
 *  - the five built-in passes, their order, and the shape of their prompts
 *    (a short first sentence, a fence on what must not change, the closing
 *    skill sentence by kind and never by one agent's skill name);
 *  - a project's passes come after the built-in ones, a same-name entry takes
 *    the built-in's place, and `false` turns the feature off;
 *  - the server drops a bad entry with one startup line instead of failing,
 *    the browser checks the entries again, and the prelude carries them;
 *  - `runPass` files one note per connected element and toasts once, with
 *    Send, and files nothing for a layer that has left the page;
 *  - `passes: false` in the prelude removes the layer header's Ask agent, and
 *    a project pass shows up in its list;
 *  - the example config's `passes` entry resolves cleanly.
 *
 * Usage: node test/passes-cases.mjs
 */

import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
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

const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
})
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "HTMLInputElement",
  "SVGElement", "SVGSVGElement", "Event", "CustomEvent", "KeyboardEvent", "MouseEvent",
  "PointerEvent", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) })

/** A fresh bundle, so `config` is read from the prelude set just before it. */
async function load(contents, prelude) {
  globalThis.__DESIGNLAYER_CONFIG__ = prelude
  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: { contents, resolveDir: PACKAGE_DIR, loader: "ts" },
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  })
  const lib = await import(
    `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}#${Math.random()}`
  )
  delete globalThis.__DESIGNLAYER_CONFIG__
  return lib
}

const ENTRY = `
  export { BUILT_IN_PASSES, passList, runPass, SEND_REQUEST_EVENT, COMPOSE_EVENT } from "./src/annotations/passes"
  export { readPasses, config } from "./src/core/config"
  export { annotations, clearAnnotations } from "./src/annotations/store"
  export { layerHeaderSection } from "./src/panels/inspector/section-layer-header"
`

const lib = await load(ENTRY, undefined)
const { resolveConfig, resolvePasses, browserPrelude } = await import(
  pathToFileURL(path.join(PACKAGE_DIR, "config.mjs")).href
)

console.log("\nPasses — the built-in list")

const NAMES = ["Polish", "Tidy spacing", "Use design tokens", "Check accessibility", "Improve copy"]

await check("five built-in passes, in the menu's order", () => {
  assert.deepEqual(lib.BUILT_IN_PASSES.map((pass) => pass.name), NAMES)
  assert.deepEqual(lib.passList().map((pass) => pass.name), NAMES, "no project passes, no extra rows")
})

await check("each prompt leads with a short sentence the one-line row can show", () => {
  for (const pass of lib.BUILT_IN_PASSES) {
    const first = pass.prompt.split(/(?<=[.:])\s/)[0]
    assert.ok(first.split(/\s+/).length <= 12, `${pass.name}: "${first}" is too long for the row`)
    assert.match(first, /this element/i, `${pass.name} names what it acts on`)
  }
})

await check("each prompt says what must not change", () => {
  for (const pass of lib.BUILT_IN_PASSES) {
    assert.match(
      pass.prompt,
      /do not change|stay as they are|look the same|keep the meaning|keeping the look/i,
      `${pass.name} has no fence`
    )
  }
})

await check("each prompt ends by inviting a skill by kind, never by one agent's name", () => {
  for (const pass of lib.BUILT_IN_PASSES) {
    assert.match(pass.prompt, /If you have a skill for this, such as an? [a-z-]+ skill, use it\.$/, pass.name)
    assert.doesNotMatch(pass.prompt, /portable-|baseline-ui|phil|cloudcode|claude|\//i, `${pass.name} names a private skill`)
  }
})

console.log("\nPasses — a project's own")

await check("project passes come after the built-in ones", () => {
  const list = lib.passList([{ name: "Match our card pattern", prompt: "Use our Card." }])
  assert.deepEqual(list.map((pass) => pass.name), [...NAMES, "Match our card pattern"])
  assert.equal(list.at(-1).prompt, "Use our Card.")
})

await check("a same-name entry replaces the built-in in its place, case ignored", () => {
  const list = lib.passList([{ name: "  tidy SPACING ", prompt: "Use our 8px grid." }])
  assert.equal(list.length, 5)
  assert.equal(list[1].name, "tidy SPACING")
  assert.equal(list[1].prompt, "Use our 8px grid.")
  assert.equal(lib.BUILT_IN_PASSES[1].name, "Tidy spacing", "the built-in list is not mutated")
})

await check("false turns the feature off", () => {
  assert.equal(lib.passList(false), null)
})

await check("the browser checks entries again and keeps false", () => {
  assert.equal(lib.readPasses(false), false)
  assert.deepEqual(lib.readPasses(undefined), [])
  assert.deepEqual(lib.readPasses("Polish"), [])
  assert.deepEqual(
    lib.readPasses([{ name: " A ", prompt: " Do a. " }, { name: "", prompt: "x" }, { name: "B" }, null, 3]),
    [{ name: "A", prompt: "Do a." }]
  )
})

console.log("\nPasses — the config key")

await check("the server keeps good entries and names each bad one in one line", () => {
  const lines = []
  const kept = resolvePasses(
    [
      { name: "Match our card pattern", prompt: "Use our Card." },
      { name: "", prompt: "x" },
      { name: "No prompt" },
      "Polish",
      { name: "x".repeat(41), prompt: "y" },
      { name: "match OUR card pattern", prompt: "again" },
    ],
    (line) => lines.push(line)
  )
  assert.deepEqual(kept, [{ name: "Match our card pattern", prompt: "Use our Card." }])
  assert.equal(lines.length, 1, "one startup message, however many entries are bad")
  assert.match(lines[0], /^\[designlayer\] ignored 5 passes: /)
  for (const fragment of ["passes[1] has no name", 'passes[2] ("No prompt") has no prompt', "passes[3] is not an object", "over 40 characters", "repeats an earlier name"]) {
    assert.ok(lines[0].includes(fragment), `missing "${fragment}" in ${lines[0]}`)
  }
})

await check("the server takes false, nothing, or a wrong type without failing", () => {
  const lines = []
  const warn = (line) => lines.push(line)
  assert.equal(resolvePasses(false, warn), false)
  assert.deepEqual(resolvePasses(undefined, warn), [])
  assert.deepEqual(resolvePasses({ name: "Polish" }, warn), [])
  assert.equal(lines.length, 1)
  assert.match(lines[0], /passes must be an array/)
})

await check("resolveConfig carries passes, and the prelude hands them to the page", () => {
  const prompt = "Use our Card."
  const resolved = resolveConfig({ passes: [{ name: "Match our card pattern", prompt }] }, { cwd: PACKAGE_DIR })
  assert.deepEqual(resolved.passes, [{ name: "Match our card pattern", prompt }])
  const prelude = browserPrelude(resolved, { appName: "fixture" })
  const payload = JSON.parse(prelude.match(/^window\.__DESIGNLAYER_CONFIG__=(.*?});/)[1])
  assert.deepEqual(payload.passes, [{ name: "Match our card pattern", prompt }])

  const off = browserPrelude(resolveConfig({ passes: false }, { cwd: PACKAGE_DIR }), { appName: "fixture" })
  assert.equal(JSON.parse(off.match(/^window\.__DESIGNLAYER_CONFIG__=(.*?});/)[1]).passes, false)
  const plain = browserPrelude(resolveConfig({}, { cwd: PACKAGE_DIR }), { appName: "fixture" })
  assert.deepEqual(JSON.parse(plain.match(/^window\.__DESIGNLAYER_CONFIG__=(.*?});/)[1]).passes, [])
})

await check("the example config's pass resolves with no warning", async () => {
  const example = await import(pathToFileURL(path.join(PACKAGE_DIR, "designlayer.config.example.mjs")).href)
  const lines = []
  const kept = resolvePasses(example.default.passes, (line) => lines.push(line))
  assert.deepEqual(lines, [])
  assert.deepEqual(kept.map((pass) => pass.name), ["Match our card pattern"])
})

console.log("\nPasses — running one")

await check("runPass files one note per connected layer and toasts once, with Send", () => {
  lib.clearAnnotations()
  document.body.innerHTML = '<div id="a"></div><div id="b"></div>'
  const a = document.querySelector("#a")
  const b = document.querySelector("#b")
  const gone = document.createElement("div")
  const toasts = []
  const filed = lib.runPass(lib.BUILT_IN_PASSES[2], [a, gone, b], (message, kind, action) =>
    toasts.push({ message, kind, action })
  )
  assert.equal(filed, 2)
  assert.deepEqual(lib.annotations().map((note) => note.element), [a, b])
  assert.ok(lib.annotations().every((note) => note.comment === lib.BUILT_IN_PASSES[2].prompt))
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].message, "Added “Use design tokens” to Changes for 2 layers")
  assert.equal(toasts[0].kind, "info")
  assert.equal(toasts[0].action.label, "Send")
  let asked = 0
  const listen = () => (asked += 1)
  window.addEventListener(lib.SEND_REQUEST_EVENT, listen)
  toasts[0].action.onClick()
  window.removeEventListener(lib.SEND_REQUEST_EVENT, listen)
  assert.equal(asked, 1)
  assert.equal(lib.SEND_REQUEST_EVENT, "designlayer:send-request")
  assert.equal(lib.COMPOSE_EVENT, "designlayer:annotation-compose")
  lib.clearAnnotations()
})

await check("a single layer reads 'Added “{Name}” to Changes'; a gone one files nothing", () => {
  lib.clearAnnotations()
  document.body.innerHTML = '<div id="a"></div>'
  const toasts = []
  const toast = (message) => toasts.push(message)
  lib.runPass(lib.BUILT_IN_PASSES[0], document.querySelector("#a"), toast)
  assert.deepEqual(toasts, ["Added “Polish” to Changes"])
  assert.equal(lib.runPass(lib.BUILT_IN_PASSES[0], [document.createElement("div")], toast), 0)
  assert.deepEqual(toasts, ["Added “Polish” to Changes"], "no toast when nothing was filed")
  lib.clearAnnotations()
})

console.log("\nPasses — the config reaches the menus")

function headerWith(libFor) {
  document.body.innerHTML = '<main id="app"><section id="s"></section></main>'
  const element = document.querySelector("#s")
  const selection = { element, tagName: "section", componentName: "Fixture", source: null, key: "k" }
  const state = { selection: [selection], locked: new Set() }
  const editor = { bridge: { elementInfo: () => null }, getState: () => state, setState() {}, toast() {} }
  const node = libFor.layerHeaderSection({
    editor, writer: {}, selection, selections: state.selection, computed: getComputedStyle(element), invalidate() {},
  })
  document.body.append(node)
  return node
}

await check("passes: false in the prelude removes the layer header's Ask agent", async () => {
  const off = await load(ENTRY, { passes: false })
  assert.equal(off.config.passes, false)
  const node = headerWith(off)
  assert.equal(node.querySelector('button[aria-label="Ask agent"]'), null)
  assert.ok(node.querySelector('button[aria-label="Create component"]'), "Create component is not a pass")
})

await check("a project pass from the prelude shows up last in the header's list", async () => {
  const withOwn = await load(ENTRY, { passes: [{ name: "Match our card pattern", prompt: "Use our Card." }] })
  const node = headerWith(withOwn)
  node.querySelector('button[aria-label="Ask agent"]').click()
  const labels = [...document.querySelectorAll(".de-layerhead-menu--ask .de-layerhead-menu-label")].map((n) => n.textContent)
  assert.deepEqual(labels, [...NAMES, "Match our card pattern", "Add a note…"])
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
