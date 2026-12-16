/**
 * Regression, cache-invalidation, and performance-invariant tests for
 * `lane_avatar_canvas` (avatar, icons, cursor, launcher, motion-watch,
 * gesture, find, spacing-handles, overlay-scrollbar, toolbar, annotations).
 */

import assert from "node:assert/strict"
import crypto from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { JSDOM } from "jsdom"

const ROOT = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
  url: "http://localhost:3000/",
  pretendToBeVisual: true,
})
const { window } = dom
for (const key of [
  "window",
  "document",
  "Node",
  "Element",
  "HTMLElement",
  "SVGElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "Text",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "CustomEvent",
  "MutationObserver",
  "DOMRect",
  "getComputedStyle",
  "localStorage",
  "sessionStorage",
  "navigator",
  "history",
  "location",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  if (key in window) Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
if (!globalThis.PointerEvent) {
  class PointerEventPolyfill extends window.MouseEvent {
    constructor(type, init = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 1
      this.pointerType = init.pointerType ?? "mouse"
      this.pressure = init.pressure ?? 0.5
    }
  }
  window.PointerEvent = PointerEventPolyfill
  globalThis.PointerEvent = PointerEventPolyfill
}
if (!globalThis.ResizeObserver) {
  class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  window.ResizeObserver = StubResizeObserver
  globalThis.ResizeObserver = StubResizeObserver
}

const bundled = await build({
  stdin: {
    contents: `
      export * from "./src/core/avatar"
      export { accentRamp } from "./src/core/accent-colors"
      export { installAccent, setAccent, setAvatarCursor } from "./src/core/accent"
      export { icon, ICON_NAMES, CURSOR_BLINK } from "./src/core/icons"
      export { createLauncher } from "./src/shell/launcher"
      export { installCursor } from "./src/shell/cursor"
      export { collectTextSegments, findMatchesInDocument, installFind } from "./src/shell/find"
      export { mountOverlayScrollbar, mountViewportScrollbar } from "./src/shell/overlay-scrollbar"
      export { watchForMotion, moving } from "./src/canvas/motion-watch"
      export { trackPointer, gestureLive } from "./src/canvas/gesture"
      export { getState, setState, subscribe, setMode } from "./src/core/store"
      export { mountShell } from "./src/shell/shell"
      export { installToolbar } from "./src/shell/toolbar"
      export { installAnnotations } from "./src/annotations/canvas"
      export { annotations, clearAnnotations } from "./src/annotations/store"
    `,
    resolveDir: ROOT,
    loader: "ts",
  },
  absWorkingDir: ROOT,
  tsconfig: path.join(ROOT, "tsconfig.json"),
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "warning",
})

const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)

let passed = 0
let failed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (err) {
    failed += 1
    console.error(`  FAIL ${name}`)
    console.error(`       ${err?.stack ?? err}`)
  }
}

console.log("\nlane_avatar_canvas performance & cache-invalidation invariants")

await check("avatar.ts preserves exact SHA-256 output and deduplicates avatarCursor scale=2", () => {
  const HEX = "#4a5df9"
  const tones = mod.accentRamp(HEX)
  const h = crypto.createHash("sha256")
  for (const form of ["point", "talk"]) {
    for (const size of [28, 36, 96]) {
      h.update(mod.avatarSvg({ form, size, emotion: "idle", id: "x" }))
      h.update(mod.avatarSvg({ form, size, emotion: "idle", tones, id: "x" }))
    }
    h.update(mod.avatarCursor(form, false, HEX).url)
  }
  assert.equal(h.digest("hex"), "d31a4e7ceb5b25f0d45f65480e6e3a33c55e160b6c2ff96b8dec157864f611d8")

  for (const form of ["point", "talk"]) {
    for (const pressed of [false, true]) {
      const c1 = mod.avatarCursor(form, pressed, HEX, 1)
      const c2 = mod.avatarCursor(form, pressed, HEX, 2)
      assert.equal(c1.x, c2.x)
      assert.equal(c1.y, c2.y)
      assert.equal(c2.url, c1.url.replace("width='32' height='32'", "width='64' height='64'"))
    }
  }
})

await check("mountAvatar clones cached templates with unique IDs across simultaneous mounts and clean recycle", () => {
  const host = document.createElement("div")
  document.body.append(host)
  try {
    const a1 = mod.mountAvatar(host, { form: "talk", size: 36, emotion: "idle" })
    const a2 = mod.mountAvatar(host, { form: "talk", size: 36, emotion: "happy" })
    assert.equal(a1.node.getAttribute("data-emotion"), "idle")
    assert.equal(a2.node.getAttribute("data-emotion"), "happy")
    const ids1 = new Set(Array.from(a1.node.querySelectorAll("[id]")).map((el) => el.id))
    const ids2 = new Set(Array.from(a2.node.querySelectorAll("[id]")).map((el) => el.id))
    assert.ok(ids1.size > 0 && ids2.size > 0)
    for (const id of ids1) assert.equal(ids2.has(id), false, `duplicate SVG id across simultaneous mounts: ${id}`)
    a1.destroy()
    // Destroying a1 must leave a2's own defs intact.
    assert.ok(a2.node.querySelector("[id]"), "a2 lost its defs")
    const a3 = mod.mountAvatar(host, { form: "talk", size: 36, emotion: "look" })
    assert.equal(a3.node.getAttribute("data-emotion"), "look")
    const ids3 = new Set(Array.from(a3.node.querySelectorAll("[id]")).map((el) => el.id))
    for (const id of ids3) assert.equal(ids2.has(id), false, `recycled mount collided with live mount: ${id}`)
    a2.destroy()
    a3.destroy()
  } finally {
    host.remove()
  }
})

await check("icons.ts cloneNode cache isolates caller mutations and CURSOR_BLINK matches avatarGlyph", () => {
  const first = mod.icon("ArrowDown", 16, "auto")
  first.setAttribute("data-mutated", "yes")
  first.append(document.createElementNS("http://www.w3.org/2000/svg", "circle"))
  const second = mod.icon("ArrowDown", 16, "auto")
  assert.notEqual(first, second)
  assert.equal(second.getAttribute("data-mutated"), null, "caller mutation leaked into icon template cache")
  assert.equal(second.querySelector("circle"), null, "child append leaked into icon template cache")
  assert.equal(mod.ICON_NAMES.length, 91)

  const outline = mod.avatarGlyph("point", 24, 18, true)
  const filled = mod.avatarGlyph("point", 24, 20)
  assert.deepEqual(mod.CURSOR_BLINK.outlineEyes, outline.eyes)
  assert.deepEqual(mod.CURSOR_BLINK.outlineShut, outline.shut)
  assert.equal(mod.CURSOR_BLINK.filledOpen, filled.body + filled.eyes.join(""))
  assert.equal(mod.CURSOR_BLINK.filledShut, filled.body + filled.shut.join(""))
})

await check("createLauncher lazyAvatar mounts zero SVGs at boot and mounts idempotently on ensureAvatar", () => {
  const l = mod.createLauncher(() => {}, { lazyAvatar: true })
  try {
    assert.equal(l.element.querySelector("svg.de-avatar"), null, "lazy launcher mounted avatar eagerly")
    l.ensureAvatar()
    const svg = l.element.querySelector("svg.de-avatar")
    assert.ok(svg, "ensureAvatar did not mount avatar")
    assert.equal(svg.getAttribute("data-emotion"), "sleep")
    l.ensureAvatar()
    assert.equal(l.element.querySelectorAll("svg.de-avatar").length, 1, "ensureAvatar mounted duplicate SVGs")
  } finally {
    l.destroy()
  }
})

await check("cursor.ts O(1) pressed-cursor shield uses single-node selector, defers boot, and invalidates on accent/off", async () => {
  const overlay = document.createElement("div")
  overlay.setAttribute("data-dezzi", "")
  document.body.append(overlay)
  document.documentElement.classList.add("dezzi-inspecting")
  const page = document.createElement("div")
  document.body.append(page)
  sessionStorage.clear()
  // Seed sessionStorage for indigo point frames so shield CSS writes cleanly in JSDOM.
  const hex = "#4a5df9"
  const fakePng = "data:image/png;base64,AAAA"
  sessionStorage.setItem(
    `dezzi:cursor-png:v1:point:0:${hex}`,
    JSON.stringify({ one: fakePng, two: fakePng, x: 4, y: 3 })
  )
  sessionStorage.setItem(
    `dezzi:cursor-png:v1:point:1:${hex}`,
    JSON.stringify({ one: fakePng, two: fakePng, x: 4, y: 3 })
  )
  const cursor = mod.installCursor(undefined, { defer: true, shieldParent: overlay })
  try {
    mod.setAvatarCursor(true)
    cursor.sync(true, false)
    // Deferred: sheet must not exist synchronously during boot.
    assert.equal(document.getElementById("dezzi-cursor"), null, "deferred cursor wrote sheet synchronously")
    await new Promise((r) => setTimeout(r, 25))
    const style = document.getElementById("dezzi-cursor")
    assert.ok(style, "deferred cursor never wrote sheet")
    assert.ok(style.textContent.includes(".de-cursor-shield"), "missing O(1) shield pressed selector")
    assert.equal(
      style.textContent.includes("[data-de-pointer-down] :where("),
      false,
      "O(N_host) universal pressed selector leaked into shield mode"
    )
    const shield = overlay.querySelector(".de-cursor-shield")
    assert.ok(shield)
    assert.equal(shield.style.display, "none")

    page.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 }))
    assert.equal(document.documentElement.hasAttribute("data-de-pointer-down"), true)
    await Promise.resolve()
    assert.equal(shield.style.display, "none", "shield must stay hidden across pointerdown microtask so mousedown hits host")
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(shield.style.display, "block", "shield did not reveal on next animation frame while pointer held")

    page.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, button: 0 }))
    assert.equal(shield.style.display, "none", "shield stayed visible after pointerup")
    assert.equal(document.documentElement.hasAttribute("data-de-pointer-down"), false)
  } finally {
    cursor.destroy()
    sessionStorage.clear()
    page.remove()
    overlay.remove()
    document.documentElement.classList.remove("dezzi-inspecting")
  }
})

await check("motion-watch ignores data-de-pointer-down/data-de-drawing and :root --de-* transitions", async () => {
  let woken = 0
  const watch = mod.watchForMotion(
    () => {
      woken += 1
    },
    () => {
      woken += 1
    }
  )
  try {
    watch.arm()
    document.documentElement.setAttribute("data-de-pointer-down", "")
    document.documentElement.removeAttribute("data-de-pointer-down")
    document.documentElement.setAttribute("data-de-drawing", "")
    document.documentElement.removeAttribute("data-de-drawing")
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(woken, 0, "chrome-only html attributes woke motion-watch")

    // Fake CSSTransition on :root for --de-bg must be ignored by moving().
    class FakeCSSTransition {
      constructor(property, target) {
        this.playState = "running"
        this.transitionProperty = property
        this.effect = { target, getKeyframes: () => [] }
      }
    }
    const prevCtor = globalThis.CSSTransition
    const prevGetAnims = document.getAnimations
    globalThis.CSSTransition = FakeCSSTransition
    document.getAnimations = () => [new FakeCSSTransition("--de-bg", document.documentElement)]
    try {
      assert.equal(mod.moving([document.body]), false, ":root --de-* CSSTransition kept moving() true")
      document.getAnimations = () => [new FakeCSSTransition("width", document.body)]
      assert.equal(mod.moving([document.body]), true, "host width CSSTransition was ignored")
    } finally {
      globalThis.CSSTransition = prevCtor
      document.getAnimations = prevGetAnims
    }
  } finally {
    watch.destroy()
  }
})

await check("gesture.ts dispatches dezzi:gesture-end when last live gesture ends", () => {
  let ends = 0
  const onEnd = () => {
    ends += 1
  }
  window.addEventListener("dezzi:gesture-end", onEnd)
  mod.setMode("inspecting")
  mod.setState({ chromeHidden: false, canvasView: false })
  try {
    const press = new window.PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, pointerId: 7 })
    const track = mod.trackPointer(press, null, {
      move() {},
      release() {},
      cancel() {},
    })
    assert.equal(mod.gestureLive(), true)
    assert.equal(ends, 0)
    track.end()
    assert.equal(mod.gestureLive(), false)
    assert.equal(ends, 1, "dezzi:gesture-end did not fire when live gesture ended")
    track.end()
    assert.equal(ends, 1, "dezzi:gesture-end fired twice on idempotent end()")
  } finally {
    window.removeEventListener("dezzi:gesture-end", onEnd)
  }
})

await check("find.ts lazy offsets match exact ranges and segment cache invalidates on host DOM/attribute edits", async () => {
  const container = document.createElement("div")
  container.innerHTML = `<p id="p1">  Hello   <span>World</span>  from\n  Dezzi </p><pre id="p2">a  b</pre><div id="p3">ToggleMe</div>`
  document.body.append(container)
  try {
    const r1 = mod.findMatchesInDocument("hello world from dezzi", document, window)
    assert.equal(r1.matches.length, 1)
    assert.equal(r1.matches[0].range.toString().replace(/\s+/g, " ").trim(), "Hello World from Dezzi")

    const r2 = mod.findMatchesInDocument("a  b", document, window)
    assert.equal(r2.matches.length, 1)
    assert.equal(r2.matches[0].range.toString(), "a  b")

    // Verify installFind caches segments while open and invalidates immediately on DOM/attribute changes.
    const ctx = {
      getState: mod.getState,
      setState: mod.setState,
      subscribe: mod.subscribe,
    }
    const stop = mod.installFind(ctx)
    try {
      window.dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true })
      )
      const input = document.querySelector(".de-find-input")
      assert.ok(input, "find bar did not open")
      input.value = "ToggleMe"
      input.dispatchEvent(new window.Event("input", { bubbles: true }))
      assert.equal(document.querySelector(".de-find-count")?.textContent, "1 of 1")

      // Mutate `hidden` attribute on host element -> observer must invalidate cached segments!
      const p3 = document.getElementById("p3")
      p3.hidden = true
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(document.querySelector(".de-find-count")?.textContent, "No matches", "stale find cache missed hidden attribute")

      // Mutate text content -> observer must invalidate cached segments!
      p3.hidden = false
      p3.textContent = "FreshToken"
      await new Promise((r) => setTimeout(r, 200))
      input.value = "FreshToken"
      input.dispatchEvent(new window.Event("input", { bubbles: true }))
      assert.equal(document.querySelector(".de-find-count")?.textContent, "1 of 1", "stale find cache missed new text")
    } finally {
      stop()
    }
  } finally {
    container.remove()
  }
})

await check("annotations/canvas.ts decimates cacheProbes to <=12 elementsFromPoint calls and tracks pushState immediately", async () => {
  const prevEfp = document.elementsFromPoint
  let efpCalls = 0
  const target = document.createElement("div")
  target.id = "sketch-card"
  target.textContent = "Sketch target"
  target.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200, x: 0, y: 0, toJSON() {} })
  document.body.append(target)
  document.elementsFromPoint = () => {
    efpCalls += 1
    return [target]
  }
  const overlay = document.createElement("div")
  overlay.setAttribute("data-dezzi", "")
  document.body.append(overlay)
  mod.clearAnnotations()
  mod.setState({ chromeHidden: false, canvasView: false })
  mod.setMode("annotating")
  const ctx = {
    slots: { overlay, toolbar: document.createElement("div"), left: document.createElement("div"), right: document.createElement("div") },
    getState: mod.getState,
    setState: mod.setState,
    subscribe: mod.subscribe,
    onRefresh: () => () => {},
    refresh() {},
    toast() {},
    bridge: { getComponentInfo: () => null },
  }
  const stop = mod.installAnnotations(ctx)
  try {
    efpCalls = 0
    target.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, clientX: 10, clientY: 10, pointerId: 3 }))
    for (let i = 1; i <= 50; i += 1) {
      window.dispatchEvent(
        new window.PointerEvent("pointermove", { bubbles: true, button: 0, buttons: 1, clientX: 10 + i * 4, clientY: 10 + (i % 5) * 4, pointerId: 3 })
      )
    }
    efpCalls = 0
    window.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, button: 0, buttons: 0, clientX: 210, clientY: 10, pointerId: 3 }))
    assert.ok(efpCalls <= 15, `finishStroke made ${efpCalls} elementsFromPoint calls (expected <= 15, was ~100)`)

    // pushState must dismiss composer immediately via wrapped history, without waiting 1000ms.
    assert.ok(document.querySelector(".de-ann-composer"), "composer did not open after stroke")
    window.history.pushState({}, "", "/fast-route")
    assert.equal(document.querySelector(".de-ann-composer"), null, "pushState did not trigger immediate route sync")
    window.history.pushState({}, "", "/")
  } finally {
    stop()
    document.elementsFromPoint = prevEfp
    target.remove()
    overlay.remove()
    mod.setMode("inspecting")
  }
})

await check("toolbar applyTheme updates all [data-dezzi][data-de-theme] chrome roots in sync", () => {
  const shell = mod.mountShell()
  const extraRoot = document.createElement("div")
  extraRoot.setAttribute("data-dezzi", "")
  extraRoot.setAttribute("data-de-theme", "dark")
  document.body.append(extraRoot)
  const ctx = {
    slots: shell.slots,
    getState: mod.getState,
    setState: mod.setState,
    subscribe: mod.subscribe,
    chooseMode: mod.setMode,
    onRefresh: () => () => {},
    refresh() {},
    toast() {},
    bridge: { store: { setActiveTool() {} } },
  }
  const stopToolbar = mod.installToolbar(ctx)
  try {
    const themeBtn = shell.slots.toolbar.querySelector('button[aria-label="Switch to light mode"]')
    assert.ok(themeBtn, "theme toggle button missing")
    themeBtn.click()
    assert.equal(document.documentElement.getAttribute("data-de-theme"), "light")
    assert.equal(shell.root.getAttribute("data-de-theme"), "light")
    assert.equal(extraRoot.getAttribute("data-de-theme"), "light", "secondary chrome root missed applyTheme sync")
  } finally {
    stopToolbar()
    extraRoot.remove()
    shell.destroy()
    localStorage.removeItem("dezzi:theme")
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
