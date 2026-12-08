/**
 * Transient host UI (menus, dropdowns, popovers, comboboxes, modals) stays open
 * when the designer interacts with Dezzi chrome or clicks around in Notes or
 * Inspect mode to comment on or adjust it.
 *
 * Host apps dismiss transient UI through four channels on the shared document:
 *   1. `window`/`document` capture or bubble outside-press listeners
 *      (`pointerdown`, `mousedown`, `mouseup`, `click`, `touchstart`, `touchend`)
 *   2. `focusin`/`focusout`/`blur` listeners (including React `onBlur` on `#root`)
 *   3. `window`/`document` `keydown` listeners (`Escape` dismissing the layer)
 *   4. Native HTML `popover="auto"` light dismiss (`beforetoggle`)
 *
 * These cases pin the unified shield in `src/core/focus.ts` across every one of
 * those channels, verify Interactive mode still delivers clicks to the host
 * (including `{ once: true }`, `EventListenerObject`, `removeEventListener`,
 * and `AbortSignal`), and guard `src/` so every Dezzi `window`/`document`
 * listener for a shielded event registers inside `withDezziListeners`.
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const dom = new JSDOM(
  `<!doctype html><html><head></head><body>
    <div id="root">
      <button id="bg-row" type="button">Order edit agent</button>
      <input id="trigger-input" type="text" placeholder="Add new section" />
      <div id="backdrop"></div>
      <input id="other-host-input" type="text" />
      <dialog id="host-dialog" open><button id="dialog-ok" type="button">OK</button></dialog>
    </div>
    <div id="menu" role="listbox">
      <button id="menu-item" role="option" type="button">Custom section from YAML</button>
    </div>
  </body></html>`,
  { pretendToBeVisual: true, url: "http://localhost/" }
)
const { window } = dom
const { document } = window

// Stub PointerEvent and layout methods jsdom omits.
if (typeof window.PointerEvent === "undefined") {
  window.PointerEvent = class PointerEvent extends window.MouseEvent {
    constructor(type, init = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 1
      this.pointerType = init.pointerType ?? "mouse"
      this.pressure = init.pressure ?? 0
    }
  }
}

window.scrollX = 0
window.scrollY = 0
window.innerWidth = 1280
window.innerHeight = 800
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0)
window.cancelAnimationFrame = (id) => clearTimeout(id)
window.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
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
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "Event",
  "CustomEvent",
  "FocusEvent",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "EventTarget",
  "AbortController",
  "AbortSignal",
  "MutationObserver",
  "ResizeObserver",
  "DOMRect",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  if (key in window) {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
  }
}

for (const key of ["addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, key, {
    value: (...args) => window[key](...args),
    configurable: true,
    writable: true,
  })
}

document.elementsFromPoint = () => window.__stack ?? []
Element.prototype.getBoundingClientRect = function rect() {
  if (this.id === "menu-item") return { left: 400, top: 300, width: 220, height: 36, right: 620, bottom: 336 }
  if (this.id === "bg-row") return { left: 40, top: 120, width: 300, height: 40, right: 340, bottom: 160 }
  return { left: 100, top: 100, width: 120, height: 32, right: 220, bottom: 132 }
}

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export { installChromeFocusShield, shieldChromeRoot, withDezziListeners } from "./src/core/focus"
      export { mountShell } from "./src/shell/shell"
      export { createContext } from "./src/core/context"
      export { installToolbar } from "./src/shell/toolbar"
      export { installCanvas } from "./src/canvas/index"
      export { installAnnotations } from "./src/annotations/canvas"
      export { mountChrome } from "./src/core/top-layer"
      export { editorMode, getState, setMode, setState } from "./src/core/store"
      export { updateSettings, clearAnnotations } from "./src/annotations/store"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

// Install the shield FIRST, exactly as `src/index.ts` does at module scope
// ahead of the host app's modules.
mod.installChromeFocusShield()

const fakeBridge = {
  send() {},
  subscribe() { return () => {} },
  discoverFile: async () => null,
  elementInfo: () => null,
  elementSourceAsync: async () => null,
  refreshGeometry() {},
  toast() {},
  store: { setActiveTool() {} },
}

const shell = mod.withDezziListeners(() => mod.mountShell())
const context = mod.createContext(fakeBridge, shell.slots)
mod.withDezziListeners(() => {
  mod.installToolbar(context)
  mod.installCanvas(context)
  mod.installAnnotations(context)
})

const root = document.getElementById("root")
const bgRow = document.getElementById("bg-row")
const triggerInput = document.getElementById("trigger-input")
const menu = document.getElementById("menu")
const menuItem = document.getElementById("menu-item")
const backdrop = document.getElementById("backdrop")
const otherHostInput = document.getElementById("other-host-input")
const hostDialog = document.getElementById("host-dialog")

const toolbarButton = (prefix) =>
  [...shell.slots.toolbar.querySelectorAll("button")].find((b) =>
    (b.getAttribute("aria-label") || "").startsWith(prefix)
  )
const inspectBtn = toolbarButton("Inspect")
const notesBtn = toolbarButton("Notes")
assert.ok(inspectBtn && notesBtn, "toolbar mode buttons missing")

// A panel button and input inside the right panel, to represent inspector controls.
const panelBtn = document.createElement("button")
panelBtn.setAttribute("data-dezzi", "")
panelBtn.textContent = "Design"
const panelInput = document.createElement("input")
panelInput.setAttribute("data-dezzi", "")
shell.slots.right.append(panelBtn, panelInput)

const clickSequence = (target, { button = 0, clientX = 450, clientY = 315, metaKey = false, ctrlKey = false } = {}) => {
  const init = { bubbles: true, cancelable: true, composed: true, button, clientX, clientY, metaKey, ctrlKey }
  target.dispatchEvent(new window.PointerEvent("pointerdown", init))
  target.dispatchEvent(new window.MouseEvent("mousedown", init))
  target.dispatchEvent(new window.PointerEvent("pointerup", init))
  target.dispatchEvent(new window.MouseEvent("mouseup", init))
  target.dispatchEvent(new window.MouseEvent("click", init))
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

console.log("\ntransient host state isolation")

// Simulated host popup manager combining ACC `layers.ts` (window capture),
// Radix/Floating UI (document capture), classic useClickOutside (document bubble),
// React `onBlur` (`#root` focusout), and native `<input>` blur.
function mountHostTransientMenu() {
  let open = true
  const seen = []
  const close = (why) => {
    seen.push(why)
    open = false
  }
  const inside = (node) => node instanceof Node && (menu.contains(node) || triggerInput.contains(node))

  const onWinPointerDown = (e) => { if (open && !inside(e.target)) close("win-cap:pointerdown") }
  const onWinClick = (e) => { if (open && !inside(e.target)) close("win-cap:click") }
  const onWinFocusIn = (e) => { if (open && !inside(e.target)) close("win-cap:focusin") }
  const onWinKeyDown = (e) => { if (open && e.key === "Escape") close("win-cap:escape") }
  const onDocPointerDown = (e) => { if (open && !inside(e.target)) close("doc-cap:pointerdown") }
  const onDocMouseDown = (e) => { if (open && !inside(e.target)) close("doc-bubble:mousedown") }
  const onDocClick = (e) => { if (open && !inside(e.target)) close("doc-bubble:click") }
  const onRootFocusOut = (e) => { if (open && !inside(e.relatedTarget)) close("root-bubble:focusout") }
  const onInputBlur = () => { if (open) close("input:blur") }
  const onBackdropClick = () => { if (open) close("backdrop:click") }
  const onItemClick = () => { if (open) close("item:click") }

  window.addEventListener("pointerdown", onWinPointerDown, true)
  window.addEventListener("click", onWinClick, true)
  window.addEventListener("focusin", onWinFocusIn, true)
  window.addEventListener("keydown", onWinKeyDown, true)
  document.addEventListener("pointerdown", onDocPointerDown, true)
  document.addEventListener("mousedown", onDocMouseDown)
  document.addEventListener("click", onDocClick)
  root.addEventListener("focusout", onRootFocusOut)
  triggerInput.addEventListener("blur", onInputBlur)
  backdrop.addEventListener("click", onBackdropClick)
  menuItem.addEventListener("click", onItemClick)

  triggerInput.focus()

  return {
    isOpen: () => open,
    seen: () => [...seen],
    reopen: () => { open = true; seen.length = 0; triggerInput.focus() },
    teardown() {
      window.removeEventListener("pointerdown", onWinPointerDown, true)
      window.removeEventListener("click", onWinClick, true)
      window.removeEventListener("focusin", onWinFocusIn, true)
      window.removeEventListener("keydown", onWinKeyDown, true)
      document.removeEventListener("pointerdown", onDocPointerDown, true)
      document.removeEventListener("mousedown", onDocMouseDown)
      document.removeEventListener("click", onDocClick)
      root.removeEventListener("focusout", onRootFocusOut)
      triggerInput.removeEventListener("blur", onInputBlur)
      backdrop.removeEventListener("click", onBackdropClick)
      menuItem.removeEventListener("click", onItemClick)
    },
  }
}

await check("clicking Notes on the bottom toolbar in Interactive mode does not close the host menu", () => {
  mod.setMode("interactive")
  const host = mountHostTransientMenu()
  try {
    clickSequence(notesBtn)
    assert.equal(mod.editorMode(), "annotating", "Notes button did not activate Notes mode")
    assert.equal(host.isOpen(), true, `host menu closed on toolbar click: ${host.seen().join(", ")}`)
    assert.deepEqual(host.seen(), [])
    assert.equal(document.activeElement, notesBtn, "toolbar button still received focus")
    assert.ok(notesBtn.hasAttribute("data-de-focus"), "Dezzi focus modality still tracked the toolbar button")
  } finally {
    host.teardown()
  }
})

await check("clicking Inspect and right-panel controls (buttons and fields) keeps the host menu open", () => {
  mod.setMode("interactive")
  const host = mountHostTransientMenu()
  try {
    clickSequence(inspectBtn)
    assert.equal(mod.editorMode(), "inspecting")
    clickSequence(panelBtn)
    clickSequence(panelInput)
    panelInput.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    assert.equal(host.isOpen(), true, `host menu closed on chrome interaction: ${host.seen().join(", ")}`)
    assert.deepEqual(host.seen(), [])
  } finally {
    host.teardown()
  }
})

await check("clicking inside and outside the menu in Notes mode pins notes without closing the menu", () => {
  mod.clearAnnotations()
  mod.updateSettings({ scope: "app", blockPageInteractions: true })
  mod.setMode("annotating")
  const host = mountHostTransientMenu()
  try {
    // 1. Click a menu item inside the transient menu -> composer opens, menu stays open.
    window.__stack = [menuItem]
    clickSequence(menuItem)
    const composer = document.querySelector(".de-ann-composer")
    assert.ok(composer, "clicking menu item in Notes mode did not open the composer")
    const field = composer.querySelector("textarea")
    assert.equal(document.activeElement, field, "composer textarea did not take focus")
    assert.equal(host.isOpen(), true, `clicking menu item closed host menu: ${host.seen().join(", ")}`)

    // 2. Pressing Escape in the composer closes only the composer, not the host menu.
    field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    assert.equal(document.querySelector(".de-ann-composer"), null, "Escape did not close composer")
    assert.equal(host.isOpen(), true, `Escape in composer closed host menu: ${host.seen().join(", ")}`)

    // 3. Clicking outside the menu (backdrop / background row) in Notes mode keeps the menu open.
    window.__stack = [bgRow]
    clickSequence(bgRow, { clientX: 80, clientY: 130 })
    assert.ok(document.querySelector(".de-ann-composer"), "clicking outside element did not open composer")
    assert.equal(host.isOpen(), true, `clicking outside menu in Notes mode closed host menu: ${host.seen().join(", ")}`)
    const cancel = [...document.querySelectorAll(".de-ann-composer button")].find((b) => b.textContent === "Cancel")
    clickSequence(cancel)
    assert.equal(document.querySelector(".de-ann-composer"), null)
    assert.equal(host.isOpen(), true, `Cancel in composer closed host menu: ${host.seen().join(", ")}`)
  } finally {
    host.teardown()
  }
})

await check("clicking menu items and background in Inspect mode selects elements without closing the menu", () => {
  mod.setMode("inspecting")
  const host = mountHostTransientMenu()
  try {
    window.__stack = [menuItem]
    clickSequence(menuItem)
    assert.ok(
      mod.getState().selection[0]?.element === menu || mod.getState().selection[0]?.element === menuItem,
      "Inspect click did not select into the menu"
    )
    assert.equal(host.isOpen(), true, `selecting menu closed host menu: ${host.seen().join(", ")}`)

    // Deep-select reaches the item itself without closing the menu.
    clickSequence(menuItem, { metaKey: true, ctrlKey: true })
    assert.equal(mod.getState().selection[0]?.element, menuItem, "deep-select did not select the menu item")
    assert.equal(host.isOpen(), true, `deep-selecting menu item closed host menu: ${host.seen().join(", ")}`)

    window.__stack = [backdrop]
    clickSequence(backdrop, { clientX: 10, clientY: 10 })
    assert.equal(host.isOpen(), true, `clicking backdrop in Inspect mode closed host menu: ${host.seen().join(", ")}`)
    assert.deepEqual(host.seen(), [])
  } finally {
    host.teardown()
  }
})

await check("returning to Interactive mode lets real host clicks and focus changes dismiss the menu again", () => {
  mod.setMode("inspecting")
  const host = mountHostTransientMenu()
  try {
    // Switching back to Interactive via toolbar button still keeps the menu open.
    clickSequence(inspectBtn)
    assert.equal(mod.editorMode(), "interactive")
    assert.equal(host.isOpen(), true, "switching to Interactive via toolbar closed host menu")

    // Clicking outside on the page in Interactive mode now reaches the host normally.
    clickSequence(bgRow)
    assert.equal(host.isOpen(), false, "outside click in Interactive mode did not reach the host menu")

    // Reopen and verify host-to-host focus transfer still reaches the host.
    host.reopen()
    otherHostInput.focus()
    assert.equal(host.isOpen(), false, "focus moving between host controls did not fire host focusout/focusin")
  } finally {
    host.teardown()
  }
})

await check("blockPageInteractions: false still lets page clicks reach the app in Notes mode while chrome stays shielded", () => {
  mod.updateSettings({ scope: "app", blockPageInteractions: false })
  mod.setMode("annotating")
  const host = mountHostTransientMenu()
  try {
    clickSequence(panelBtn)
    assert.equal(host.isOpen(), true, "chrome click leaked with blockPageInteractions off")
    window.__stack = [bgRow]
    clickSequence(bgRow)
    assert.equal(host.isOpen(), false, "page click did not reach host with blockPageInteractions off")
    const cancel = [...document.querySelectorAll(".de-ann-composer button")].find((b) => b.textContent === "Cancel")
    if (cancel) clickSequence(cancel)
  } finally {
    mod.updateSettings({ scope: "app", blockPageInteractions: true })
    host.teardown()
  }
})

await check("{ once: true }, EventListenerObject, removeEventListener, and AbortSignal preserve DOM semantics", () => {
  mod.setMode("interactive")
  let onceCalls = 0
  const onOnce = () => { onceCalls += 1 }
  document.addEventListener("pointerdown", onOnce, { capture: true, once: true })

  // Chrome click must NOT consume the host's `{ once: true }` listener.
  clickSequence(panelBtn)
  assert.equal(onceCalls, 0, "chrome click fired host once listener")

  // First real host click fires it once; second does not.
  clickSequence(bgRow)
  clickSequence(bgRow)
  assert.equal(onceCalls, 1, "once listener did not survive chrome click and fire exactly once on host click")

  // EventListenerObject (`{ handleEvent }`) + removeEventListener
  let objCalls = 0
  const obj = { handleEvent() { objCalls += 1 } }
  window.addEventListener("click", obj, true)
  clickSequence(panelBtn)
  assert.equal(objCalls, 0)
  clickSequence(bgRow)
  assert.equal(objCalls, 1)
  window.removeEventListener("click", obj, true)
  clickSequence(bgRow)
  assert.equal(objCalls, 1, "removeEventListener did not remove wrapped EventListenerObject")

  // AbortSignal
  let sigCalls = 0
  const ac = new AbortController()
  const onSig = () => { sigCalls += 1 }
  document.addEventListener("click", onSig, { signal: ac.signal })
  clickSequence(bgRow)
  assert.equal(sigCalls, 1)
  ac.abort()
  clickSequence(bgRow)
  assert.equal(sigCalls, 1, "aborted signal did not remove wrapped listener")
  // Re-adding the same listener after abort must work cleanly.
  document.addEventListener("click", onSig)
  clickSequence(bgRow)
  assert.equal(sigCalls, 2, "re-adding listener after signal abort failed")
  document.removeEventListener("click", onSig)
})

await check("chrome mounted inside an open host <dialog> never bubbles clicks into the dialog or #root", () => {
  mod.setMode("interactive")
  let dialogHeard = 0
  const onDialogClick = () => { dialogHeard += 1 }
  hostDialog.addEventListener("click", onDialogClick)
  // Simulate an inline `onclick` handler attached outside `addEventListener`.
  hostDialog.onclick = () => { dialogHeard += 1 }

  const floating = document.createElement("div")
  floating.setAttribute("data-dezzi", "")
  const btn = document.createElement("button")
  btn.setAttribute("data-dezzi", "")
  let btnClicks = 0
  btn.addEventListener("click", () => { btnClicks += 1 })
  floating.append(btn)
  mod.shieldChromeRoot(floating)
  hostDialog.append(floating)
  try {
    clickSequence(btn)
    assert.equal(btnClicks, 1, "chrome button inside dialog did not receive click")
    assert.equal(dialogHeard, 0, "chrome click bubbled into host <dialog>")
  } finally {
    floating.remove()
    hostDialog.removeEventListener("click", onDialogClick)
    hostDialog.onclick = null
  }
})

await check("window blur/focus (tab switch) still reaches host listeners", () => {
  let blurs = 0
  let focuses = 0
  const onBlur = () => { blurs += 1 }
  const onFocus = () => { focuses += 1 }
  window.addEventListener("blur", onBlur)
  window.addEventListener("focus", onFocus)
  try {
    window.dispatchEvent(new window.FocusEvent("blur"))
    window.dispatchEvent(new window.FocusEvent("focus"))
    assert.equal(blurs, 1, "window blur was hidden from host")
    assert.equal(focuses, 1, "window focus was hidden from host")
  } finally {
    window.removeEventListener("blur", onBlur)
    window.removeEventListener("focus", onFocus)
  }
})

await check("native popover=auto light-dismissed during a shielded chrome press is restored without notifying host", async () => {
  mod.setMode("interactive")
  const pop = document.createElement("div")
  pop.setAttribute("popover", "auto")
  document.body.append(pop)
  let open = true
  let shows = 0
  let hostBeforeToggles = 0
  const origMatches = pop.matches.bind(pop)
  pop.matches = (sel) => (sel === ":popover-open" ? open : origMatches(sel))
  pop.showPopover = () => {
    shows += 1
    open = true
  }
  const onHostBeforeToggle = () => { hostBeforeToggles += 1 }
  document.addEventListener("beforetoggle", onHostBeforeToggle, true)
  try {
    panelBtn.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, cancelable: true, composed: true }))
    // Simulate Chromium's native light-dismiss closing the auto popover during the press.
    open = false
    const bt = new window.Event("beforetoggle", { bubbles: false })
    Object.defineProperty(bt, "newState", { value: "closed" })
    pop.dispatchEvent(bt)
    panelBtn.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, cancelable: true, composed: true }))
    // Restore runs after `mouseup`/`click` finish so `.de-top-layer` never reparents mid-click.
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(open, true, "native popover=auto was not restored after pointerup")
    assert.equal(shows, 1, "showPopover was not called once")
    assert.equal(hostBeforeToggles, 0, "host saw spurious beforetoggle from shielded light-dismiss")
  } finally {
    document.removeEventListener("beforetoggle", onHostBeforeToggle, true)
    pop.remove()
  }
})

await check("every Dezzi window/document addEventListener for a shielded event in src/ sits inside withDezziListeners", () => {
  const SHIELDED = new Set([
    "pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup",
    "click", "dblclick", "auxclick", "contextmenu", "touchstart", "touchend", "touchcancel",
    "focusin", "focusout", "focus", "blur",
    "keydown", "keyup", "keypress",
    "beforetoggle", "toggle",
  ])
  const srcDir = path.join(PACKAGE_DIR, "src")
  const violations = []
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".ts")) {
        const rel = path.relative(PACKAGE_DIR, full)
        if (rel === "src/core/focus.ts") continue
        const text = fs.readFileSync(full, "utf8")
        const lines = text.split("\n")
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]
          const targetMatch = /\b(window|document|documentElement|win)\??\.addEventListener\s*\(/.exec(line)
          if (!targetMatch) continue
          // Inspect the call and the next line for multi-line addEventListener calls.
          const snippet = `${line} ${lines[i + 1] ?? ""}`
          const typeMatch = /addEventListener\s*\(\s*["']([a-z]+)["']/.exec(snippet)
          if (typeMatch && !SHIELDED.has(typeMatch[1])) continue
          if (!typeMatch) {
            // Dynamic type variable (e.g. `for (const type of ...)`): check surrounding lines for shielded event names.
            const context = lines.slice(Math.max(0, i - 16), i + 2).join("\n")
            const mentionsShielded = [...SHIELDED].some((t) => context.includes(`"${t}"`))
            if (!mentionsShielded) continue
          }
          // Verify `withDezziListeners` encloses this call within the file.
          const before = lines.slice(Math.max(0, i - 45), i + 1).join("\n")
          if (!before.includes("withDezziListeners")) {
            violations.push(`${rel}:${i + 1}: ${line.trim()}`)
          }
        }
      }
    }
  }
  walk(srcDir)
  assert.deepEqual(
    violations,
    [],
    `Unwrapped Dezzi window/document listeners for shielded events:\n  ${violations.join("\n  ")}`
  )
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
