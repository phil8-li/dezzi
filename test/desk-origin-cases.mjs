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

const dom = new JSDOM("<!doctype html><html><body><main id=\"app\"></main></body></html>", { pretendToBeVisual: true, url: "http://localhost:4100/redesign/u1/?look=7" })
const { window } = dom
Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true })
for (const key of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "Event", "CustomEvent", "KeyboardEvent", "MessageEvent", "MutationObserver", "FileReader", "Blob", "localStorage", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle"]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { isDeskOrigin, DESK_KEY_MESSAGE, DESK_ICON_MESSAGE, tellDeskIcon } from "./src/shell/desk"
      export { installWayBack } from "./src/shell/way-back"
      export { registerCommand } from "./src/core/commands"
      export { resolveDocumentIcon, installPageReporter } from "./src/panels/page-reporter"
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
  globalThis.__DEZZI_CONFIG__ = config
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

const flush = () => new Promise((resolve) => setTimeout(resolve, 25))
function setHead(html) {
  window.document.head.innerHTML = html
}

check("resolveDocumentIcon prefers vector SVG over PNG/ICO and resolves relative URLs", () => {
  setHead(`
    <link rel="icon" href="assets/brand/adk-logo.svg" type="image/svg+xml">
    <link rel="icon" href="assets/brand/icon-192.png" type="image/png" sizes="192x192">
    <link rel="apple-touch-icon" href="assets/brand/icon-192.png">
  `)
  assert.equal(
    withDesk.resolveDocumentIcon(window.document, window),
    "http://localhost:4100/redesign/u1/assets/brand/adk-logo.svg"
  )

  setHead(`
    <link rel="shortcut icon" href="/favicon.ico">
    <link rel="icon" href="/icon-192.png" sizes="192x192" type="image/png">
    <link rel="icon" href="/icon-32.png" sizes="32x32" type="image/png">
  `)
  assert.equal(withDesk.resolveDocumentIcon(window.document, window), "http://localhost:4100/icon-32.png")

  // Equal-tier tie prefers the latest link in DOM order (dynamically appended icon wins).
  setHead(`
    <link rel="icon" href="/first.svg" type="image/svg+xml">
    <link rel="icon" href="/second.svg" type="image/svg+xml">
  `)
  assert.equal(withDesk.resolveDocumentIcon(window.document, window), "http://localhost:4100/second.svg")
})

check("resolveDocumentIcon honors media queries, falls back to apple-touch-icon, and rejects unsafe URLs", () => {
  const prevMatchMedia = window.matchMedia
  window.matchMedia = (query) => ({ matches: query.includes("dark") })
  try {
    setHead(`
      <link rel="icon" href="/light.svg" media="(prefers-color-scheme: light)">
      <link rel="icon" href="/dark.svg" media="(prefers-color-scheme: dark)">
    `)
    assert.equal(withDesk.resolveDocumentIcon(window.document, window), "http://localhost:4100/dark.svg")
  } finally {
    window.matchMedia = prevMatchMedia
  }

  // mask-icon and empty/unsafe hrefs are ignored; apple-touch-icon acts as fallback when no rel=icon exists.
  setHead(`
    <link rel="mask-icon" href="/safari-pin.svg" color="#000">
    <link rel="icon" href="">
    <link rel="icon" href="javascript:alert(1)">
    <link rel="icon" href="data:text/html,<script>alert(1)</script>">
    <link rel="apple-touch-icon" href="/touch.png">
  `)
  assert.equal(withDesk.resolveDocumentIcon(window.document, window), "http://localhost:4100/touch.png")

  // Inline data:image/svg+xml passes.
  setHead(`<link rel="icon" href="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>">`)
  assert.match(withDesk.resolveDocumentIcon(window.document, window), /^data:image\/svg\+xml;utf8,/)

  setHead("")
  assert.equal(withDesk.resolveDocumentIcon(window.document, window), null)
})

// Async check: installPageReporter reports the prototype's favicon to the desk,
// tracks dynamic <link> mutations and blob: conversion, and stays quiet outside the desk.
await (async () => {
  try {
    const sent = []
    const parentStub = { postMessage: (data, origin) => sent.push({ data, origin }) }
    const origParent = Object.getOwnPropertyDescriptor(window, "parent")
    const origName = window.name
    const origFetch = globalThis.fetch
    Object.defineProperty(window, "parent", { get: () => parentStub, configurable: true })
    window.name = "dezzi-desk:t1"
    try {
      setHead(`<link id="fav" rel="icon" type="image/svg+xml" href="https://www.gstatic.com/vertexaisearch/images/gmblue_favicon.svg">`)
      const reporter = withDesk.installPageReporter({ apiBase: "/__dezzi" })
      try {
        await flush()
        const icons = () => sent.filter((m) => m.data?.type === withDesk.DESK_ICON_MESSAGE)
        assert.deepEqual(icons(), [
          {
            data: { type: "dezzi-desk:icon", icon: "https://www.gstatic.com/vertexaisearch/images/gmblue_favicon.svg" },
            origin: DESK,
          },
        ])
        // Dynamic href mutation (like Agent Studio Vision's localhost favicon script).
        window.document.getElementById("fav").setAttribute("href", "https://www.gstatic.com/vertexaisearch/images/gmblue_dev_favicon.svg")
        await flush()
        assert.equal(icons().at(-1)?.data?.icon, "https://www.gstatic.com/vertexaisearch/images/gmblue_dev_favicon.svg")

        // Dynamic blob: icon is converted to a data:image/... URI the cross-origin desk can render.
        globalThis.fetch = async (url) => {
          if (String(url).startsWith("blob:")) {
            const svg = new window.Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"], { type: "image/svg+xml" })
            return { ok: true, blob: async () => svg }
          }
          throw new Error(`unexpected fetch: ${url}`)
        }
        window.document.getElementById("fav").setAttribute("href", "blob:http://localhost:4100/1234-5678")
        await flush()
        assert.match(icons().at(-1)?.data?.icon ?? "", /^data:image\/svg\+xml;base64,/)

        // Removing the <link> reports null so the desk clears the saved icon.
        window.document.getElementById("fav").remove()
        await flush()
        assert.equal(icons().at(-1)?.data?.icon, null)
      } finally {
        reporter.destroy()
      }

      // Outside the desk (no desk configured), nothing is posted.
      sent.length = 0
      setHead(`<link rel="icon" href="/images/logos/adk.svg">`)
      const outside = noDesk.installPageReporter({ apiBase: "/__dezzi" })
      try {
        await flush()
        assert.deepEqual(sent, [])
      } finally {
        outside.destroy()
      }
    } finally {
      globalThis.fetch = origFetch
      window.name = origName
      Object.defineProperty(window, "parent", origParent)
      setHead("")
    }
    passed += 1
    console.log("  ok   installPageReporter captures favicons, observes <head> mutations, converts blob: icons, and stays silent outside the desk")
  } catch (error) {
    failed += 1
    console.log(`  FAIL installPageReporter captures favicons, observes <head> mutations, converts blob: icons, and stays silent outside the desk\n       ${error.stack ?? error.message}`)
  }
})()

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
