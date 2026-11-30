/**
 * Which pages may speak for the Mac app's desk (src/shell/desk.ts
 * `isDeskOrigin`), and what a key the desk hands over may run
 * (src/shell/way-back.ts).
 *
 * The claim (security review, finding 5): with no desk named in the prelude,
 * no page qualifies, so a page on another loopback port cannot frame the
 * editor and drive its keymap; and a handed-over ⌘↵ never sends notes, even
 * from the real desk, while ⌘. still comes back from it.
 *
 * Usage: node test/desk-origin-cases.mjs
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
    console.log(`  FAIL ${name}\n       ${error.stack ?? error.message}`)
  }
}

const dom = new JSDOM("<!doctype html><html><body><main id=\"app\"></main></body></html>", { pretendToBeVisual: true, url: "http://localhost:4100/" })
const { window } = dom
Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true })
for (const key of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "Event", "CustomEvent", "KeyboardEvent", "MessageEvent", "localStorage", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle"]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { isDeskOrigin, DESK_KEY_MESSAGE } from "./src/shell/desk"
      export { installWayBack } from "./src/shell/way-back"
      export { registerCommand } from "./src/core/commands"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const source = Buffer.from(bundled.outputFiles[0].text).toString("base64")

/** A fresh copy of the editor's modules, read under the prelude `config`. */
async function editorWith(config) {
  globalThis.__DESIGNLAYER_CONFIG__ = config
  return import(`data:text/javascript;base64,${source}#${encodeURIComponent(JSON.stringify(config))}`)
}

const noDesk = await editorWith({ deskUrl: null })
const DESK = "http://localhost:3454"
const withDesk = await editorWith({ deskUrl: DESK })

check("with no desk named, no loopback page speaks for the desk (security F5)", () => {
  for (const origin of ["http://localhost:8123", "http://127.0.0.1:3000", "http://localhost:3454", "http://[::1]:5173"]) {
    assert.equal(noDesk.isDeskOrigin(origin), false, origin)
  }
})

check("with a desk named, its origin and its other loopback spelling qualify, and nothing else", () => {
  assert.equal(withDesk.isDeskOrigin(DESK), true)
  assert.equal(withDesk.isDeskOrigin("http://127.0.0.1:3454"), true)
  assert.equal(withDesk.isDeskOrigin("http://localhost:8123"), false)
  assert.equal(withDesk.isDeskOrigin("https://example.com"), false)
})

/** Frames this window in `shell` for the length of `fn`. */
function framed(fn) {
  const shell = window.document.createElement("iframe")
  window.document.body.append(shell)
  const parent = Object.getOwnPropertyDescriptor(window, "parent")
  Object.defineProperty(window, "parent", { get: () => shell.contentWindow, configurable: true })
  try {
    fn((data, origin) => window.dispatchEvent(new window.MessageEvent("message", { data, origin, source: shell.contentWindow })))
  } finally {
    Object.defineProperty(window, "parent", parent)
    shell.remove()
  }
}

const key = (editor, init) => ({ type: editor.DESK_KEY_MESSAGE, code: "", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...init })
const SEND = { key: "Enter", code: "Enter", metaKey: true }
const WAY_BACK = { key: ".", code: "Period", metaKey: true }

check("a handed-over ⌘↵ never sends notes: not from another port without a desk, not from the desk itself; ⌘. still comes back from the desk (security F5)", () => {
  const ran = []
  for (const [name, editor] of [["no desk", noDesk], ["desk", withDesk]]) {
    editor.registerCommand("notes.send", () => ran.push(`${name}: notes.send`))
    editor.registerCommand("chrome.toggle", () => ran.push(`${name}: chrome.toggle`))
    editor.installWayBack()
  }
  framed((hand) => {
    hand(key(noDesk, SEND), "http://localhost:8123")
    hand(key(noDesk, WAY_BACK), "http://localhost:8123")
    hand(key(withDesk, SEND), DESK)
  })
  assert.deepEqual(ran.filter((line) => line.endsWith("notes.send")), [], "a relayed ⌘↵ sent notes")
  assert.deepEqual(ran.filter((line) => line.startsWith("no desk")), [], "a page on another port drove an editor with no desk")
  framed((hand) => hand(key(withDesk, WAY_BACK), DESK))
  assert.deepEqual(ran, ["desk: chrome.toggle"], "the desk's ⌘. comes back, and only that")
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
