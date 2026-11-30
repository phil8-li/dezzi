/**
 * Edits survive a full reload of the same page (roadmap wave 3, K4 and K5).
 *
 * A reload is modelled as two copies of the editor's modules on one document
 * and one `sessionStorage`: page 1 makes edits and goes (`pagehide`), the
 * document loses every inline preview the way a reload does, and page 2 starts
 * from nothing and reads the tab's copy back.
 *
 *   - A sent edit comes back as a row that cannot be sent again, with its
 *     change id, number and landing, no preview, and its element found again
 *     by selector; the poller then says what became of it.
 *   - An unsent edit comes back, preview and undo step included, only where
 *     the page still gives its `from`; one that cannot is dropped and one
 *     toast says how many.
 *   - A navigation to another page is not a reload: nothing comes back.
 *
 * Real Chromium proves the same against a real dev server:
 * `node tools/reload-e2e.mjs`.
 *
 * Usage: node test/reload-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const MARKUP = `<!doctype html><html><head><style id="code"></style></head><body><main id="app">
  <button class="btn" type="button">Save</button>
  <p id="lede" class="lede">Orders and invoices now live in one workspace.</p>
  <span id="tag" class="tag">New</span>
  <h2 id="title">Plans</h2>
  <em id="old" class="old">Legacy plan</em>
</main></body></html>`

const dom = new JSDOM(MARKUP, { pretendToBeVisual: true, url: "http://localhost/pricing" })
const { window } = dom
window.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 })
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement",
  "SVGSVGElement", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent",
  "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)

/** What the change route answers, by id; the poller reads it once a second. */
const changes = new Map()
globalThis.fetch = async (input) => {
  const url = new URL(String(input), "http://localhost")
  if (url.pathname.endsWith("/changes")) {
    const ids = (url.searchParams.get("ids") ?? "").split(",")
    const list = ids.map((id) => changes.get(id) ?? { id, state: "unknown" })
    return new Response(JSON.stringify({ changes: list }), { status: 200, headers: { "content-type": "application/json" } })
  }
  return new Response("{}", { status: 404 })
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { restoreAfterReload } from "./src/annotations/actions"
      export { edits, editElement, editShownOn, markEditsSent, setLanding, saveJournal, resetJournalForTest } from "./src/annotations/journal"
      export { createWriter } from "./src/core/writer"
      export { undo, resetHistory } from "./src/core/history"
      export { elementKey } from "./src/core/store"
      export { startChangeStates, rowView, knownRuns, itemState, setChangeStateForTest } from "./src/annotations/change-state"
      export { probeAll } from "./src/annotations/landing"
      export { hasUnsent } from "./src/annotations/handover"
      export { outboxItems } from "./src/annotations/output"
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
const code = bundled.outputFiles[0].text
let loads = 0
/** A fresh copy of every module: a page load. */
async function load() {
  loads += 1
  return import(`data:text/javascript;base64,${Buffer.from(`${code}\n// page ${loads}\n`).toString("base64")}`)
}

const settle = async (ms = 0) => {
  await new Promise((resolve) => setTimeout(resolve, ms))
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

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

const $ = (selector) => window.document.querySelector(selector)
const selection = (page, element) => ({
  element,
  tagName: element.tagName.toLowerCase(),
  componentName: "Fixture",
  source: null,
  key: page.elementKey(element, "Fixture", 0),
})

/** Page 1: make edits, then go. Returns the page and the toasts it raised. */
async function firstPage(make) {
  const page = await load()
  const toasts = []
  page.restoreAfterReload({ toast: (message) => toasts.push(message) })
  const writer = page.createWriter()
  await make(page, writer)
  window.dispatchEvent(new window.Event("pagehide"))
  return page
}

/** The document after a reload: the code's markup, no preview left on it. */
function reloadDocument(codeCss = "") {
  for (const element of window.document.querySelectorAll("main *")) {
    element.removeAttribute("style")
    element.removeAttribute("data-de-deleted")
  }
  $("#code").textContent = codeCss
}

async function secondPage(options = {}) {
  const page = await load()
  const toasts = []
  page.restoreAfterReload({ toast: (message) => toasts.push(message), waitMs: options.waitMs ?? 300 })
  return { page, toasts }
}

function freshTab(path = "/pricing") {
  window.sessionStorage.clear()
  dom.reconfigure({ url: `http://localhost${path}` })
  reloadDocument()
  changes.clear()
}

console.log("\nSent edits (K4)")

await check("a sent edit comes back after a reload as a sent row, with its change, number and no preview", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
    const [edit] = page.edits()
    page.markEditsSent([edit.id], "2026-11-26T10:00:00.000Z", "chg-reload-1", new Map([[edit.id, 3]]))
  })
  reloadDocument()
  const { page } = await secondPage()
  const [edit] = page.edits()
  assert.ok(edit, "the sent edit did not come back")
  assert.equal(edit.sentIn, "chg-reload-1")
  assert.equal(edit.sentAs, 3)
  assert.equal(edit.to, "0.5")
  assert.equal(page.hasUnsent(), false, "a restored sent row reads as new work")
  assert.equal($("#lede").style.opacity, "", "a restored sent edit put a preview back")
  assert.equal(page.editElement(edit.id), null, "the journal claims a preview node for it")
  assert.equal(page.editShownOn(edit.id), $("#lede"), "its element was not found again for the pin")
})

await check("the poller picks the restored row up: a run still working says Working and its card is back", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
    const [edit] = page.edits()
    page.markEditsSent([edit.id], "2026-11-26T10:00:00.000Z", "chg-reload-2", new Map([[edit.id, 1]]))
  })
  reloadDocument()
  changes.set("chg-reload-2", {
    id: "chg-reload-2", state: "working", summary: null, resolvedAt: null, deliveredAt: null, results: null,
    run: { id: "run_r2", agentId: "cloudcode", agentName: "CloudCode", state: "working", message: null, activity: "Editing src/App.tsx", startedAt: 1, endedAt: null, permissions: [], files: [], undo: "none", undoReason: null },
  })
  const { page } = await secondPage()
  page.startChangeStates({ apiBase: "/__designlayer", toast: () => {} })
  await settle(50)
  const item = page.outboxItems().find((entry) => entry.type === "edit")
  assert.equal(page.rowView(item).word, "Working")
  assert.equal(page.knownRuns()[0]?.run.id, "run_r2", "the run card has nothing to show")
})

await check("its landing is read from the plain value: the code gives the new value, so Done", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
    const [edit] = page.edits()
    page.markEditsSent([edit.id], "2026-11-26T10:00:00.000Z", "chg-reload-3", new Map([[edit.id, 1]]))
  })
  // The agent's change reloaded the page, and the code now gives 0.5.
  reloadDocument("#lede { opacity: 0.5; }")
  const { page } = await secondPage()
  page.setChangeStateForTest({ id: "chg-reload-3", state: "done" })
  page.probeAll(Date.now())
  const [edit] = page.edits()
  assert.equal(edit.landing?.kind, "exact")
  assert.equal(page.itemState({ type: "edit", at: 0, edit }), "done")
})

await check("a landing already read before the reload comes back with the row", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
    const [edit] = page.edits()
    page.markEditsSent([edit.id], "2026-11-26T10:00:00.000Z", "chg-reload-4", new Map([[edit.id, 1]]))
    page.setLanding(edit.id, { kind: "adapted", now: "0.6", changeId: "chg-reload-4" })
  })
  reloadDocument()
  const { page } = await secondPage()
  assert.deepEqual(page.edits()[0].landing, { kind: "adapted", now: "0.6", changeId: "chg-reload-4" })
})

await check("two nodes match an edit's selector, both with its text: neither is taken", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
    const [edit] = page.edits()
    page.markEditsSent([edit.id], "2026-11-26T10:00:00.000Z", "chg-reload-twin", new Map([[edit.id, 1]]))
  })
  reloadDocument()
  // The code now renders the element twice; the first is not more likely.
  const twin = $("#lede").cloneNode(true)
  $("#lede").after(twin)
  try {
    const { page } = await secondPage()
    const [edit] = page.edits()
    assert.ok(edit, "the sent edit did not come back")
    assert.equal(page.editShownOn(edit.id), null, "the edit took the first of two identical nodes")
  } finally {
    twin.remove()
  }
})

console.log("\nUnsent edits (K5)")

await check("an unsent style edit is put back where the page still gives its from, and Cmd+Z takes it back", async () => {
  freshTab()
  let id = ""
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
    id = page.edits()[0].id
  })
  reloadDocument()
  const { page, toasts } = await secondPage()
  const [edit] = page.edits()
  assert.equal(edit?.id, id, "the row came back as a new row, or not at all")
  assert.equal(edit.sentAt, undefined)
  assert.equal($("#lede").style.opacity, "0.5", "the preview was not put back")
  assert.equal(page.hasUnsent(), true)
  assert.deepEqual(toasts, [])
  assert.ok(page.undo(), "nothing to undo after the reload")
  assert.equal($("#lede").style.opacity, "1", "undo did not take the preview back")
  assert.deepEqual(page.edits(), [], "undo left the row on the list")
})

await check("class, text, attribute, delete and reorder edits come back too", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyClasses(selection(page, $("#tag")), { remove: [], add: ["tag--new"] }, "Class")
    writer.applyText(selection(page, $("#title")), "Pricing plans")
    writer.applyAttribute(selection(page, $(".btn")), "aria-pressed", "true")
    writer.noteReorder(selection(page, $("#lede")), "front")
    writer.applyDelete([selection(page, $("#old"))])
  })
  // The reload: the code's markup again.
  $("#tag").className = "tag"
  $("#title").textContent = "Plans"
  $(".btn").removeAttribute("aria-pressed")
  reloadDocument()
  const { page, toasts } = await secondPage()
  assert.deepEqual(page.edits().map((edit) => edit.property), ["class", "text", "attribute:aria-pressed", "reorder", "remove"])
  assert.equal($("#old").style.display, "none", "the delete preview was not put back")
  assert.equal($("#tag").className, "tag tag--new")
  assert.equal($("#title").textContent, "Pricing plans")
  assert.equal($(".btn").getAttribute("aria-pressed"), "true")
  assert.deepEqual(toasts, [])
})

await check("an unsent edit whose element shows another value now is dropped, and one toast counts them", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
    writer.applyStyles(selection(page, $("#tag")), [{ property: "opacity", value: "0.4" }], "Opacity")
    writer.applyStyles(selection(page, $(".btn")), [{ property: "opacity", value: "0.3" }], "Opacity")
  })
  // The code moved under two of them: another value, and an element gone.
  reloadDocument("#lede { opacity: 0.8; }")
  const tag = $("#tag")
  tag.remove()
  const { page, toasts } = await secondPage({ waitMs: 200 })
  await settle(400)
  $("main").append(tag)
  assert.deepEqual(page.edits().map((edit) => edit.to), ["0.3"], "a stale edit was put back")
  assert.equal($("#lede").style.opacity, "", "a preview went onto a value the edit was not made against")
  assert.deepEqual(toasts, ["2 edits could not be put back after the page reloaded."])
})

await check("an element the app renders late is still found within the wait", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#tag")), [{ property: "opacity", value: "0.4" }], "Opacity")
  })
  reloadDocument()
  const tag = $("#tag")
  tag.remove()
  const { page, toasts } = await secondPage({ waitMs: 2000 })
  await settle(100)
  $("main").append(tag)
  await settle(400)
  assert.equal(page.edits().length, 1)
  assert.equal(tag.style.opacity, "0.4")
  assert.deepEqual(toasts, [])
})

console.log("\nA navigation is not a reload")

await check("another page loading after this one restores nothing, and coming back is not a reload either", async () => {
  freshTab("/pricing")
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
  })
  reloadDocument()
  dom.reconfigure({ url: "http://localhost/settings" })
  const other = await secondPage()
  assert.deepEqual(other.page.edits(), [])
  window.dispatchEvent(new window.Event("pagehide"))
  dom.reconfigure({ url: "http://localhost/pricing" })
  reloadDocument()
  const back = await secondPage()
  assert.deepEqual(back.page.edits(), [], "a return visit brought old unsent edits back")
  assert.deepEqual(back.toasts, [])
})

await check("a link or a typed address back to this same page is a navigation, not a reload", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
  })
  reloadDocument()
  const real = performance.getEntriesByType
  performance.getEntriesByType = (type) => (type === "navigation" ? [{ type: "navigate" }] : real.call(performance, type))
  try {
    const { page, toasts } = await secondPage()
    assert.deepEqual(page.edits(), [])
    assert.deepEqual(toasts, [])
    assert.equal($("#lede").style.opacity, "")
  } finally {
    performance.getEntriesByType = real
  }
})

await check("two apps never mix: the copy is filed per app and page", async () => {
  freshTab()
  await firstPage(async (page, writer) => {
    writer.applyStyles(selection(page, $("#lede")), [{ property: "opacity", value: "0.5" }], "Opacity")
  })
  const keys = Object.keys(window.sessionStorage).filter((key) => key.startsWith("designlayer.edits.") && !key.endsWith(".last"))
  assert.equal(keys.length, 1)
  assert.match(keys[0], /^designlayer\.edits\..+:\/pricing$/)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
