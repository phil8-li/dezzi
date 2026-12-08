/**
 * ⌘↵ sends (roadmap wave 3, K2).
 *
 * One command, `notes.send`, on ⌘↵ (Ctrl+Enter elsewhere), doing exactly what
 * Send to agent does through one owner (`requestSend`, `canSend` and `sendNow`
 * in annotations/handover): from anywhere a key reaches the editor's
 * listener, never from a field of the host app; in the note composer, where
 * it saves the note first; and from `dezzi:send-request` on `window`.
 * With nobody to send to it only saves the note and says how to send. The
 * composer shows "⌘↵ to send now" only while a send can go.
 *
 * jsdom reports no Mac, so the chord here is Ctrl+Enter.
 *
 * Usage: node test/send-command-cases.mjs
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const MARKUP = `<!doctype html><html><body><main id="app">
  <button class="btn" type="button">Save</button>
  <p id="lede" class="lede">Orders and invoices now live in one workspace.</p>
  <span id="tag" class="tag">New</span>
  <input id="search" type="search" value="">
</main></body></html>`

const dom = new JSDOM(MARKUP, { pretendToBeVisual: true, url: "http://localhost/" })
const { window } = dom

/** The hit stack a gesture sees; jsdom has no `elementsFromPoint` of its own. */
window.document.elementsFromPoint = () => window.__stack ?? []

/**
 * Every element at its own corner, so pins on different elements cannot share
 * a coordinate by accident and the collision case measures the fan-out alone.
 */
const CORNERS = new Map()
window.Element.prototype.getBoundingClientRect = function box() {
  const [left, top] = CORNERS.get(this) ?? [0, 0]
  return { x: left, y: top, left, top, right: left + 120, bottom: top + 40, width: 120, height: 40 }
}
globalThis.DOMMatrixReadOnly = class {
  constructor() {
    this.m41 = 0
    this.m42 = 0
  }
}
for (const key of [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement",
  "SVGSVGElement", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent",
  "getComputedStyle",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
// A frame is a macrotask here, so a settle is a known number of ticks.
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
window.requestAnimationFrame = globalThis.requestAnimationFrame
window.cancelAnimationFrame = globalThis.cancelAnimationFrame
/** Every request the page made, and what the agent route answers. */
const requests = []
globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  requests.push({ url, body: init.body ? JSON.parse(init.body) : null })
  if (url.endsWith("/agent")) {
    return new Response(JSON.stringify({ ok: true, outcome: "queued", message: "Queued for your agent.", changeId: "chg-send-1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }
  return new Response("{}", { status: 404, headers: { "content-type": "application/json" } })
}
const sends = () => requests.filter((request) => request.url.endsWith("/agent"))

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { installAnnotations, ariaKeys } from "./src/annotations/canvas"
      export { installShortcuts } from "./src/shell/shortcuts"
      export { SHORTCUTS, shortcutText, chordLabel, matchShortcut, canvasAction } from "./src/core/keymap"
      export { resetSendForTest, sendState, canSend, noAgentMessage, handOver } from "./src/annotations/handover"
      export { noteMcpAgent, resetAgentRunForTest } from "./src/annotations/agent-run"
      export { resetChangeStatesForTest } from "./src/annotations/change-state"
      export { addAnnotation, annotations, annotationSettings, resetAnnotationsForTest, updateSettings } from "./src/annotations/store"
      export { edits, resetJournalForTest } from "./src/annotations/journal"
      export { pinNote } from "./src/annotations/actions"
      export { outboxNumbers } from "./src/annotations/output"
      export { undo, resetHistory } from "./src/core/history"
      export { createWriter } from "./src/core/writer"
      export { createContext } from "./src/core/context"
      export { getState, setState, elementKey } from "./src/core/store"
      export { annotationsCss } from "./src/core/css/annotations"
      export { annotationsTab } from "./src/panels/inspector/tab-annotations"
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
const editor = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

/**
 * A frozen clock, installed after the build. The outbox orders notes and edits
 * by `createdAt`, and at millisecond resolution two items made in one task tie
 * — a numbering test that cannot fail. `tick()` is how a case says time passed.
 */
const RealDate = Date
let clock = RealDate.parse("2026-03-01T09:00:00.000Z")
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [clock]))
  }
  static now() {
    return clock
  }
}
const tick = (ms = 1000) => {
  clock += ms
}

const settle = async () => {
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

// ── The editor ─────────────────────────────────────────────────────────────

/** Just enough vendor store for the writer to queue a style and undo it. */
const bridge = {
  store: {
    setActiveTool() {},
    onStateChange() {},
    getCanvasTransform: () => ({ x: 0, y: 0, scale: 1 }),
    viewportToPage: (x, y) => ({ x, y }),
    pageToViewport: (x, y) => ({ x, y }),
  },
  elementInfo: () => null,
  async elementSourceAsync() {
    return null
  },
  async discoverFile() {
    return null
  },
  send() {},
  subscribe: () => () => {},
  toast(message) {
    toasts.push(typeof message === "string" ? message : JSON.stringify(message))
  },
}
const toasts = []

const slots = {
  overlay: window.document.createElement("div"),
  toolbar: window.document.createElement("div"),
  left: window.document.createElement("div"),
  right: window.document.createElement("div"),
}
for (const slot of Object.values(slots)) {
  slot.setAttribute("data-dezzi", "")
  window.document.body.append(slot)
}
const context = editor.createContext(bridge, slots)
editor.installAnnotations(context)
editor.installShortcuts(context)
const writer = editor.createWriter(bridge)
const layer = slots.overlay.querySelector(".de-ann-layer")

const $ = (selector) => window.document.querySelector(selector)
const button = $(".btn")
const lede = $("#lede")
const tag = $("#tag")
CORNERS.set(button, [10, 10])
CORNERS.set(lede, [10, 100])
CORNERS.set(tag, [10, 200])

let agentAttached = false
function reset({ agent = true } = {}) {
  requests.length = 0
  toasts.length = 0
  editor.resetSendForTest()
  editor.resetChangeStatesForTest()
  // The MCP latch only ever turns on during a page load; the seam turns it off.
  editor.resetAgentRunForTest()
  agentAttached = agent
  if (agent) editor.noteMcpAgent()
  editor.resetAnnotationsForTest()
  editor.resetJournalForTest()
  editor.resetHistory()
  editor.setState({ selection: [], annotating: false })
  window.localStorage.clear()
  // The writer paints inline styles and a reset journal does not take them
  // back: a second "opacity: 0.5" on an element still at 0.5 is no edit at all.
  for (const element of [button, lede, tag]) element.removeAttribute("style")
}

/** The painted pins, in the order the pool drew them. */
const pins = () =>
  Array.from(layer.querySelectorAll(".de-ann-marker")).filter((pin) => pin.style.display !== "none")

/** A note through the real gesture: annotate mode, click, type, Save. */
function noteOn(element, comment) {
  editor.setState({ annotating: true })
  window.__stack = [element]
  const fire = (type) =>
    element.dispatchEvent(
      new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: 30, clientY: 30 })
    )
  fire("pointerdown")
  fire("pointerup")
  const box = window.document.querySelector(".de-ann-composer")
  assert.ok(box, "no composer opened for the note")
  box.querySelector("textarea").value = comment
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent === "Save note")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))
  editor.setState({ annotating: false })
}

/** An edit through the writer, so it is on the timeline exactly as a control's is. */
function editOn(element, property, value) {
  writer.applyStyles(
    {
      element,
      tagName: element.tagName.toLowerCase(),
      componentName: "Fixture",
      source: null,
      key: editor.elementKey(element, "Fixture", 0),
    },
    [{ property, value }],
    `Set ${property}`
  )
}


const ctrlEnter = (target, init = {}) =>
  target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true, cancelable: true, composed: true, ...init }))

/** Open the composer on `element` by the real gesture and type `comment`; the card. */
function composeOn(element, comment) {
  editor.setState({ annotating: true })
  window.__stack = [element]
  const fire = (type) =>
    element.dispatchEvent(
      new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: 30, clientY: 30 })
    )
  fire("pointerdown")
  fire("pointerup")
  const box = window.document.querySelector(".de-ann-composer")
  assert.ok(box, "no composer opened")
  box.querySelector("textarea").value = comment
  return box
}

console.log("\nThe keymap row")

await check("notes.send is ⌘↵ on a Mac and Ctrl+Enter elsewhere, listed in the shortcuts sheet's table", () => {
  const row = editor.SHORTCUTS.find((shortcut) => shortcut.command === "notes.send")
  assert.ok(row, "no notes.send row")
  assert.equal(row.label, "Send notes and edits to your agent")
  assert.equal(row.group, "Edit")
  assert.equal(editor.chordLabel(row.chord, true), "⌘↵")
  assert.equal(editor.chordLabel(row.chord, false), "Ctrl+Enter")
  assert.equal(editor.shortcutText("notes.send"), "Ctrl+Enter")
  const press = new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true })
  assert.equal(editor.matchShortcut(press)?.command, "notes.send")
})

await check("⌘↵ is never the canvas's Enter (select a child)", () => {
  assert.equal(editor.canvasAction(new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true })), null)
  assert.equal(editor.canvasAction(new window.KeyboardEvent("keydown", { key: "Enter", metaKey: true })), null)
  assert.equal(editor.canvasAction(new window.KeyboardEvent("keydown", { key: "Enter" })), "select-child")
})

console.log("\nThe command does what Send to agent does")

await check("with an agent and a new note, Ctrl+Enter sends once and stamps the note sent", async () => {
  reset()
  noteOn(button, "Tighter gap")
  assert.equal(editor.canSend(), true)
  ctrlEnter(window.document.body)
  await settle()
  assert.equal(sends().length, 1, "the chord sent nothing, or sent twice")
  assert.match(sends()[0].body.brief, /Tighter gap/)
  assert.equal(editor.annotations()[0].sentIn, "chg-send-1", "the note was not stamped with the change")
  assert.equal(editor.sendState().kind, "sent")
})

await check("a second press with nothing new sends nothing and says so in the button's words", async () => {
  reset()
  noteOn(button, "Tighter gap")
  ctrlEnter(window.document.body)
  await settle()
  ctrlEnter(window.document.body)
  await settle()
  assert.equal(sends().length, 1)
  assert.ok(toasts.includes("Nothing new to send."), toasts.join(" | "))
})

/*
 * Roadmap 2.1: Send carries the number of rows a press would add, after its
 * label as "(2)", in the root's tabular figures. The label's words never
 * change, so the number is the stylesheet's (`data-de-count`), and the tooltip
 * and the accessible description say it.
 */
await check("two open notes show 2 on Send; after a send the count goes, and a new note brings 1", async () => {
  reset()
  const tab = editor.annotationsTab(context)
  const primary = () => tab.node.querySelector(".de-ann-actions .de-button--primary")
  noteOn(button, "Tighter gap")
  tick()
  noteOn(lede, "Larger lede")
  tab.update()
  await settle()
  assert.equal(primary().textContent, "Start new chat", "the label changed with the count")
  assert.equal(primary().dataset.deCount, "2", "Send does not show the two open notes")
  assert.equal(primary().style.getPropertyValue("--de-count-w"), "calc(1ch + 0.7em)")
  assert.match(primary().title, /, 2 to send( \(|$)/)
  assert.equal(primary().getAttribute("aria-description"), primary().title, "assistive tech does not get the count")
  // In parentheses, so "Send to agent (2)" never reads as agent number two;
  // the name stays the label (empty alt text), with a fallback for browsers
  // without CSS alt text.
  const after = editor.annotationsCss.match(/\.de-button--primary\[data-de-count\]::after \{[^}]*\}/)?.[0] ?? ""
  assert.match(after, /content: "\(" attr\(data-de-count\) "\)";/)
  assert.match(after, /content: "\(" attr\(data-de-count\) "\)" \/ "";/)
  ctrlEnter(window.document.body)
  await settle()
  tab.update()
  assert.equal(sends().length, 1)
  assert.equal(primary().dataset.deCount, undefined, "the count stayed after everything went")
  assert.equal(primary().textContent, "Nothing new to send")
  assert.doesNotMatch(primary().title, /to send/)
  assert.equal(primary().getAttribute("aria-description"), null, "a description with no count stayed")
  tick()
  noteOn(tag, "And this tag")
  tab.update()
  await settle()
  assert.equal(primary().dataset.deCount, "1", "a new note after the send is not counted")
  tab.node.remove()
})

// handOver's own guard said a bare "Nothing to send" beside the button's two
// sentences: three messages for one refusal.
await check("a send with nothing on the list says the button's two sentences, from handOver too", async () => {
  reset()
  const said = []
  const result = await editor.handOver({ apiBase: "/__dezzi", toast: (message) => said.push(message) })
  assert.equal(result.sent, false)
  assert.deepEqual(said, ["Nothing to send. Pin a note or make an edit first."])
  assert.equal(sends().length, 0)
})

await check("never from a field of the host app", async () => {
  reset()
  noteOn(button, "Tighter gap")
  const field = window.document.getElementById("search")
  field.focus()
  ctrlEnter(field)
  await settle()
  assert.equal(sends().length, 0, "Ctrl+Enter in the app's own field sent the notes")
})

await check("with nobody to send to, it sends nothing and says how to send", async () => {
  reset({ agent: false })
  noteOn(button, "Tighter gap")
  ctrlEnter(window.document.body)
  await settle()
  assert.equal(sends().length, 0)
  assert.ok(toasts.includes(editor.noAgentMessage()), toasts.join(" | "))
  assert.match(editor.noAgentMessage(), /Press Ctrl\+Alt\+C to copy the notes/)
})

await check("dezzi:send-request on window runs the same send", async () => {
  reset()
  noteOn(button, "Tighter gap")
  window.dispatchEvent(new window.CustomEvent("dezzi:send-request"))
  await settle()
  assert.equal(sends().length, 1)
  window.dispatchEvent(new window.CustomEvent("dezzi:send-request"))
  await settle()
  assert.equal(sends().length, 1, "a request with nothing new sent again")
})

console.log("\nIn the note composer")

await check("Ctrl+Enter saves the note being typed, then sends the list with it", async () => {
  reset()
  const box = composeOn(lede, "Shorter lede")
  ctrlEnter(box.querySelector("textarea"))
  await settle()
  assert.equal(window.document.querySelector(".de-ann-composer"), null, "the composer stayed open")
  assert.equal(editor.annotations().length, 1, "the note was not saved")
  assert.equal(sends().length, 1, "the note was saved but not sent")
  assert.match(sends()[0].body.brief, /Shorter lede/)
  editor.setState({ annotating: false })
})

await check("plain Enter still only saves", async () => {
  reset()
  const box = composeOn(lede, "Shorter lede")
  box.querySelector("textarea").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
  await settle()
  assert.equal(editor.annotations().length, 1)
  assert.equal(sends().length, 0)
  editor.setState({ annotating: false })
})

await check("with nobody to send to, Ctrl+Enter saves the note and says how to send once per page", async () => {
  reset({ agent: false })
  ctrlEnter(composeOn(lede, "One").querySelector("textarea"))
  await settle()
  ctrlEnter(composeOn(tag, "Two").querySelector("textarea"))
  await settle()
  assert.equal(editor.annotations().length, 2, "a note was not saved")
  assert.equal(sends().length, 0)
  assert.equal(toasts.filter((message) => message === editor.noAgentMessage()).length, 1, toasts.join(" | "))
  editor.setState({ annotating: false })
})

await check("the hint beside the buttons shows only while a send can go", async () => {
  reset()
  let box = composeOn(lede, "x")
  let hint = box.querySelector(".de-ann-composer-hint")
  assert.ok(hint, "no hint")
  assert.equal(hint.textContent, "Ctrl+Enter start new chat")
  editor.updateSettings({ sendMode: "current" })
  assert.equal(hint.textContent, "Ctrl+Enter send to chat")
  editor.updateSettings({ sendMode: null })
  assert.equal(hint.textContent, "Ctrl+Enter start new chat")
  assert.equal(hint.hidden, false, "hidden although an agent is attached")
  // The line is visual; the field names it and its chord while it shows.
  const field = box.querySelector(".de-ann-composer-text")
  assert.equal(field.getAttribute("aria-describedby"), hint.id)
  assert.equal(window.document.getElementById(hint.id), hint)
  assert.equal(field.getAttribute("aria-keyshortcuts"), "Control+Enter")
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  reset({ agent: false })
  box = composeOn(lede, "x")
  hint = box.querySelector(".de-ann-composer-hint")
  assert.equal(hint.hidden, true, "shown with nobody to send to")
  assert.equal(box.querySelector(".de-ann-composer-text").hasAttribute("aria-describedby"), false, "the field points at a hidden line")
  assert.equal(box.querySelector(".de-ann-composer-text").hasAttribute("aria-keyshortcuts"), false, "the field offers a chord that sends nothing")
  // An agent attaching while the card is open brings it in.
  editor.noteMcpAgent()
  assert.equal(hint.hidden, false, "the hint did not follow the agent arriving")
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  editor.setState({ annotating: false })
})

await check("the chord is spelled for aria-keyshortcuts per platform, off the one keymap", () => {
  assert.equal(editor.ariaKeys("notes.send", true), "Meta+Enter")
  assert.equal(editor.ariaKeys("notes.send", false), "Control+Enter")
  assert.equal(editor.ariaKeys("no.such.command", true), "")
})

/*
 * Roadmap D7, built on the study's reading; Phil decides. One settings row,
 * "Send all when a note is saved", off by default: on, a note saved in the
 * composer goes out as a press of Send to agent would, once.
 */
console.log("\nSend all when a note is saved (D7)")

const saveNote = (box) =>
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent === "Save note" || b.textContent === "Save & send")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }))

await check("with the setting on, saving a note sends it once and stamps it; off, nothing sends", async () => {
  reset()
  assert.equal(editor.annotationSettings().sendOnSave, false, "the setting is on by default")
  saveNote(composeOn(lede, "Off: only saved"))
  await settle()
  assert.equal(editor.annotations().length, 1)
  assert.equal(sends().length, 0, "the setting off still sent")

  reset()
  editor.updateSettings({ sendOnSave: true })
  const autoBox = composeOn(lede, "Shorter lede")
  assert.equal(autoBox.querySelector(".de-button--primary").textContent, "Save & send", "composer CTA reflects Send on save")
  assert.equal(autoBox.querySelector(".de-ann-composer-hint").textContent, "↵ starts new chat")
  saveNote(autoBox)
  await settle()
  assert.equal(sends().length, 1, "Save note with the setting on sent nothing, or sent twice")
  assert.match(sends()[0].body.brief, /Shorter lede/)
  assert.equal(editor.annotations()[0].sentIn, "chg-send-1", "the note was not stamped with the change")
  assert.ok(toasts.includes("Queued for your agent."), `no receipt: ${toasts.join(" | ")}`)
  // Enter saves too, and the next note goes alone: the first is settled.
  tick()
  composeOn(tag, "Bolder tag").querySelector("textarea").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
  await settle()
  assert.equal(sends().length, 2, "Enter with the setting on did not send")
  assert.match(sends()[1].body.brief, /Bolder tag/)
  // ⌘↵ already sends: with the setting on it still sends once, not twice.
  tick()
  ctrlEnter(composeOn(button, "Rounder button").querySelector("textarea"))
  await settle()
  assert.equal(sends().length, 3, "Ctrl+Enter with the setting on sent twice or not at all")
  assert.ok(!toasts.includes("Nothing new to send."), toasts.join(" | "))
  editor.setState({ annotating: false })
})

await check("with no agent, the setting sends nothing", async () => {
  reset({ agent: false })
  editor.updateSettings({ sendOnSave: true })
  saveNote(composeOn(lede, "Shorter lede"))
  await settle()
  assert.equal(editor.annotations().length, 1, "the note was not saved")
  assert.equal(sends().length, 0)
  assert.equal(editor.annotations()[0].sentIn, undefined, "the note was stamped sent")
  // Send is not offered with nobody to send to, so a save says nothing either.
  assert.deepEqual(toasts, [])
  editor.setState({ annotating: false })
})

const SEND_ON_SAVE = "Send all when a note is saved"
const SEND_ON_SAVE_HINT = "Saving a note sends every open note and edit, as Send to agent does."
const sendOnSaveRow = (tab) =>
  Array.from(tab.node.querySelectorAll(".de-ann-setting-group > .de-ann-setting")).find(
    (row) => row.querySelector(".de-ann-setting-label")?.textContent === SEND_ON_SAVE
  )

await check("the Changes tab's settings group has the row, off by default, after Send to's rows", async () => {
  reset()
  const tab = editor.annotationsTab(context)
  tab.update()
  const rows = Array.from(tab.node.querySelectorAll(".de-ann-setting-group > .de-ann-setting"))
  const labels = rows.map((row) => row.querySelector(".de-ann-setting-label")?.textContent)
  // The label promises what the switch does: a save sends every open note and
  // edit, as Send to agent does, not only the note just saved (review M2).
  const at = labels.indexOf(SEND_ON_SAVE)
  assert.ok(at > labels.indexOf("Send to"), `row missing or misplaced: ${labels.join(", ")}`)
  const label = rows[at].querySelector(".de-ann-setting-label")
  assert.equal(label.getAttribute("data-de-tip"), SEND_ON_SAVE_HINT)
  const toggle = rows[at].querySelector('[role="switch"]')
  assert.equal(toggle.getAttribute("aria-checked"), "false")
  assert.equal(toggle.getAttribute("aria-label"), SEND_ON_SAVE)
  assert.equal(toggle.getAttribute("aria-description"), SEND_ON_SAVE_HINT)
  toggle.click()
  assert.equal(editor.annotationSettings().sendOnSave, true)
  tab.update()
  assert.equal(toggle.getAttribute("aria-checked"), "true")
  // A setting, not a second send button: the switch is the row's only control.
  assert.deepEqual(Array.from(rows[at].querySelectorAll("button")), [toggle])
  tab.node.remove()
})

await check("the row hides while Send to agent is not offered, as Agent may hides off an agent", async () => {
  reset({ agent: false })
  // A note on the list, so the action row is on the tab.
  saveNote(composeOn(lede, "Shorter lede"))
  editor.setState({ annotating: false })
  const tab = editor.annotationsTab(context)
  tab.update()
  // The action row's one primary button is Send to agent.
  const primaries = tab.node.querySelectorAll(".de-ann-actions .de-button--primary")
  assert.equal(primaries.length, 1)
  const send = primaries[0]
  assert.equal(send.hidden, true, "Send to agent is offered with nobody to send to")
  const row = sendOnSaveRow(tab)
  assert.ok(row, "the row is gone from the group")
  assert.equal(row.hidden, true, "the switch is offered while a save could send nothing")
  // An agent arrives: Send is offered, and so is the row.
  editor.noteMcpAgent()
  tab.update()
  assert.equal(send.hidden, false)
  assert.equal(row.hidden, false, "the row stays hidden with Send offered")
  tab.node.remove()
})

await check("a setting's name ellipsizes rather than clipping in a narrow panel", async () => {
  reset()
  const tab = editor.annotationsTab(context)
  tab.update()
  // text-overflow does not reach a flex container's bare text, so the words
  // sit in their own box, and that box carries the ellipsis.
  const name = sendOnSaveRow(tab).querySelector(".de-ann-setting-label > .de-ann-setting-name")
  assert.ok(name, "the label's words have no box of their own to ellipsize")
  assert.equal(name.textContent, SEND_ON_SAVE)
  const rule = /\.de-ann-setting-name \{([^}]*)\}/.exec(editor.annotationsCss)?.[1] ?? ""
  assert.match(rule, /text-overflow: ellipsis/)
  assert.match(rule, /overflow: hidden/)
  assert.match(rule, /min-width: 0/)
  tab.node.remove()
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
