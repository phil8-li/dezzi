/**
 * The canvas as the app's viewport.
 *
 * `shell/app-viewport.ts` rewrites the app's own stylesheet so that `vw` and
 * the width breakpoints mean the strip between the panels rather than the
 * window. Two halves, tested apart and then together:
 *
 *   - `shiftCondition` is a pure string rewrite, so the media half is pinned as
 *     text. Everything that can go wrong with it — a `device-width` caught by a
 *     loose `width`, a height shifted along with a width, a `rem` added to a
 *     pixel count — is a wrong string long before it is a wrong layout.
 *   - The CSSOM half runs against real `<style>` elements in jsdom, which parses
 *     declarations and media rules and accepts a `calc()` written back into
 *     them. It lays nothing out, so what is asserted is the RULE, not a width.
 *
 * The last case mounts the actual shell, because the thing that has to hold in
 * the product is that closing a panel re-asks the question — and that wiring is
 * a subscription this file would otherwise be taking on trust.
 */

import assert from "node:assert/strict"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom

/* The shell mounts panels, and they need both of these. See `resize-cases`. */
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.Element.prototype.setPointerCapture = function setPointerCapture() {}
window.Element.prototype.releasePointerCapture = function releasePointerCapture() {}

for (const key of [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLStyleElement",
  "HTMLLinkElement",
  "SVGElement",
  "SVGSVGElement",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "AbortController",
  "AbortSignal",
]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}

/** The rail spans the window; `motion-panels` measures both. See `resize-cases`. */
const VIEWPORT = 1440
Object.defineProperty(window.Element.prototype, "clientWidth", {
  configurable: true,
  get() {
    return this.classList?.contains("de-rail") ? VIEWPORT : 0
  },
})
const nativeComputedStyle = window.getComputedStyle.bind(window)
const measureAs = (element, pseudo) => {
  if (element?.classList?.contains("de-rail-fill")) {
    const taken = [...element.parentElement.children]
      .filter((node) => node !== element && !node.hidden)
      .reduce((sum, node) => sum + (Number.parseFloat(node.style.width) || 0), 0)
    return { width: `${Math.max(0, VIEWPORT - taken)}px` }
  }
  return nativeComputedStyle(element, pseudo)
}
window.getComputedStyle = measureAs
for (const key of ["addEventListener", "removeEventListener"]) {
  Object.defineProperty(globalThis, key, {
    value: window[key].bind(window),
    configurable: true,
    writable: true,
  })
}
Object.defineProperty(globalThis, "getComputedStyle", {
  value: measureAs,
  configurable: true,
  writable: true,
})

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `
      export {
        installAppViewport,
        rewriteFixedOffset,
        rewriteFixedWidth,
        rewriteWidthUnits,
        rewriteViewportUnits,
        shiftCondition,
        appMinWidthEdges,
      } from "./src/shell/app-viewport"
      export { widthLine } from "./src/annotations/edit-words"
      export { mountShell } from "./src/shell/shell"
      export { notifyInsets } from "./src/shell/insets"
      export { setState } from "./src/core/store"
      export { shellCss } from "./src/core/css"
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

let failures = 0
async function check(name, run) {
  try {
    await run()
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error.message}`)
  }
}

const frame = () =>
  new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)))

/** Past any pass a mutation or a load triggers. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

/** A stylesheet in the app's document, with an owner this can identify. */
const addSheet = (css, { ours = false } = {}) => {
  const style = window.document.createElement("style")
  if (ours) style.id = "designlayer-shell-style"
  style.textContent = css
  window.document.head.append(style)
  return style
}

const insets = (left, right) => {
  const style = window.document.documentElement.style
  style.setProperty("--de-left", `${left}px`)
  style.setProperty("--de-right", `${right}px`)
}

const reset = () => {
  for (const style of [...window.document.head.querySelectorAll("style")]) style.remove()
  window.document.documentElement.style.removeProperty("--de-left")
  window.document.documentElement.style.removeProperty("--de-right")
  window.document.documentElement.style.removeProperty("--de-top")
}

/** Every rule in the document, whoever owns it. */
const ruleFor = (selector) => {
  for (const sheet of window.document.styleSheets) {
    for (const rule of sheet.cssRules) if (rule.selectorText === selector) return rule
  }
  return null
}

const mediaTexts = () => {
  const found = []
  for (const sheet of window.document.styleSheets) {
    for (const rule of sheet.cssRules) if (rule.media) found.push(rule.media.mediaText)
  }
  return found
}

// ───────────────────────────────────────── the breakpoint rewrite, as text ───

/*
 * B-SF-4: a path or a quoted string is text, not a length. `hero-2vw.png`
 * became `herocalc(... * -2).png` and "Version 2vi" lost its words while the
 * editor was mounted.
 */
await check("vw inside a url(), a quoted string or an identifier is left as written", () => {
  for (const value of ['url("/img/hero-2vw.png")', "url(hero-2vw.png)", '"Version 2vi"', "'50vw wide'", "hero-2vw"]) {
    assert.equal(editor.rewriteWidthUnits(value), value)
  }
  assert.equal(editor.rewriteWidthUnits("50vw"), "calc(var(--de-vw, 1vw) * 50)")
  assert.equal(editor.rewriteWidthUnits("0 -2vw"), "0 calc(var(--de-vw, 1vw) * -2)")
  assert.equal(
    editor.rewriteWidthUnits('url(a-1vw.png) 1.5dvw "3vi"'),
    'url(a-1vw.png) calc(var(--de-vw, 1vw) * 1.5) "3vi"'
  )
})

await check("a pixel width feature is shifted by what the panels are holding", () => {
  assert.equal(editor.shiftCondition("(max-width: 1024px)", 500), "(max-width: 1524px)")
  assert.equal(editor.shiftCondition("(min-width: 768px)", 240), "(min-width: 1008px)")
  assert.equal(
    editor.shiftCondition("screen and (max-width:900px)", 260),
    "screen and (max-width:1160px)"
  )
})

/*
 * The canvas IS the window when nothing is holding any of it, and the rewrite
 * has to say so exactly — an author's condition that came back "the same but
 * with `+ 0px` in it" would be a different string in every diff and a different
 * cache key in every engine.
 */
await check("no inset means the author's own condition, character for character", () => {
  assert.equal(editor.shiftCondition("(max-width: 1024px)", 0), "(max-width: 1024px)")
})

await check("a height, and a device width, are left alone", () => {
  assert.equal(editor.shiftCondition("(max-height: 600px)", 500), "(max-height: 600px)")
  assert.equal(editor.shiftCondition("(max-device-width: 600px)", 500), "(max-device-width: 600px)")
  assert.equal(
    editor.shiftCondition("(max-width: 1024px) and (max-height: 800px)", 500),
    "(max-width: 1524px) and (max-height: 800px)"
  )
})

await check("range syntax shifts on whichever side the length is", () => {
  assert.equal(editor.shiftCondition("(width <= 600px)", 500), "(width <= 1100px)")
  assert.equal(editor.shiftCondition("(600px >= width)", 500), "(1100px >= width)")
  assert.equal(
    editor.shiftCondition("(400px <= width <= 800px)", 100),
    "(500px <= width <= 900px)"
  )
})

/*
 * A `rem` in a media query is not the root element's `rem` — it is the INITIAL
 * font size — so this file is the wrong place to turn one into pixels. Handing
 * the addition to `calc()` keeps the engine's answer.
 */
await check("a length in another unit is added to, not converted", () => {
  assert.equal(editor.shiftCondition("(max-width: 48rem)", 500), "(max-width: calc(48rem + 500px))")
})

/*
 * Anything that is not a plain length is left exactly as written. A query this
 * rewrote into something unparseable does not throw — it becomes `not all`, and
 * silently takes a block of the app's styles with it.
 */
await check("a value that is not a plain length is not touched", () => {
  assert.equal(
    editor.shiftCondition("(max-width: calc(100% - 10px))", 500),
    "(max-width: calc(100% - 10px))"
  )
  assert.equal(editor.shiftCondition("(orientation: landscape)", 500), "(orientation: landscape)")
})

// ──────────────────────────────────────────── the rewrite, against the DOM ───

await check("an app sized in viewport units is re-pointed at the canvas", () => {
  reset()
  addSheet(".app { width: 100vw; max-width: 50dvw; margin-left: -10vi; }")
  insets(240, 260)
  const viewport = editor.installAppViewport()
  const rule = ruleFor(".app")
  assert.equal(rule.style.getPropertyValue("width"), "calc(var(--de-vw, 1vw) * 100)")
  assert.equal(rule.style.getPropertyValue("max-width"), "calc(var(--de-vw, 1vw) * 50)")
  assert.equal(rule.style.getPropertyValue("margin-left"), "calc(var(--de-vw, 1vw) * -10)")
  viewport.destroy()
  assert.equal(rule.style.getPropertyValue("width"), "100vw")
  assert.equal(rule.style.getPropertyValue("margin-left"), "-10vi")
})

await check("a vw inside a calc keeps the rest of the expression", () => {
  reset()
  addSheet(".app { width: calc(100vw - var(--drawer, 0px)); }")
  const viewport = editor.installAppViewport()
  assert.equal(
    ruleFor(".app").style.getPropertyValue("width"),
    "calc(calc(var(--de-vw, 1vw) * 100) - var(--drawer, 0px))"
  )
  viewport.destroy()
})

/*
 * The chrome's own sheet says `100vw` about the WINDOW on purpose — the toolbar
 * centres on it and clamps itself against the panels by hand. Redefining its
 * `vw` to the canvas would make that a circular definition of where the bar is.
 */
await check("the editor's own stylesheet is not rewritten", () => {
  reset()
  addSheet(".de-toolbar { max-width: calc(100vw - 24px); }", { ours: true })
  const viewport = editor.installAppViewport()
  assert.equal(ruleFor(".de-toolbar").style.getPropertyValue("max-width"), "calc(100vw - 24px)")
  viewport.destroy()
})

await check("a second pass does not nest one rewrite inside the last", () => {
  reset()
  addSheet(".app { width: 100vw; }")
  const viewport = editor.installAppViewport()
  viewport.rescan()
  viewport.rescan()
  assert.equal(ruleFor(".app").style.getPropertyValue("width"), "calc(var(--de-vw, 1vw) * 100)")
  viewport.destroy()
  assert.equal(ruleFor(".app").style.getPropertyValue("width"), "100vw")
})

await check("the app's breakpoints are asked of the canvas", () => {
  reset()
  addSheet("@media (max-width: 1024px) { .app { display: none; } }")
  insets(240, 260)
  const viewport = editor.installAppViewport()
  assert.deepEqual(mediaTexts(), ["(max-width: 1524px)"])
  viewport.destroy()
  assert.deepEqual(mediaTexts(), ["(max-width: 1024px)"])
})

/*
 * A stylesheet arrives late all the time — a route's chunk, an HMR update, a
 * component that injects its own. What it must not do is arrive holding the
 * WINDOW's thresholds and keep them.
 */
await check("a stylesheet that arrives later is caught up with the rest", async () => {
  reset()
  addSheet(".app { width: 100vw; }")
  insets(240, 260)
  const viewport = editor.installAppViewport()
  addSheet("@media (max-width: 800px) { .late { display: none; } } .late { width: 100vw; }")
  await tick()
  assert.deepEqual(mediaTexts(), ["(max-width: 1300px)"])
  assert.equal(ruleFor(".late").style.getPropertyValue("width"), "calc(var(--de-vw, 1vw) * 100)")
  viewport.destroy()
})

/*
 * Filling a `<style>` that is already in the document is how Angular's runtime
 * ships a component's CSS, and how every `textContent =` does it. The mutation
 * it produces adds a TEXT node — not a `<style>` — so a watch that only looked
 * at added elements missed it, and was caught out only by pages where the
 * element happened to be inserted in the same batch as its contents. Measured
 * on a live Angular app: one component's breakpoint left at the window's width
 * while every other breakpoint on the page had moved to the canvas.
 */
await check("a stylesheet filled after it was appended is caught too", async () => {
  reset()
  const empty = window.document.createElement("style")
  window.document.head.append(empty)
  insets(240, 260)
  const viewport = editor.installAppViewport()
  empty.textContent = "@media (max-width: 800px) { .filled { display: none; } }"
  await tick()
  assert.deepEqual(mediaTexts(), ["(max-width: 1300px)"])
  viewport.destroy()
})

/*
 * Tailwind's Play CDN regenerates one `<style>` in place every time the app
 * renders a class it has not seen, which during a prototype's scripted playback
 * is a dozen times a minute. Each regeneration is a new sheet holding `100vw`
 * again. A catch-up pass queued as a task let the browser paint that sheet
 * first: measured on a live prototype, the app's `w-screen` shell drew one to
 * three frames at the window's 1600px inside a 1100px canvas, 21 times in 40s
 * of playback, which reads as the prototype's own motion jittering. The pass
 * has to land before the frame, so it is checked after a microtask, not a task.
 */
await check("a stylesheet regenerated in place is caught up before the next frame", async () => {
  reset()
  const style = addSheet(".shell { width: 100vw; }")
  insets(240, 260)
  const viewport = editor.installAppViewport()
  style.textContent = ".shell { width: 100vw; } .new { color: red; } @media (max-width: 800px) { .new { display: none; } }"
  await Promise.resolve()
  assert.equal(ruleFor(".shell").style.getPropertyValue("width"), "calc(var(--de-vw, 1vw) * 100)")
  assert.deepEqual(mediaTexts(), ["(max-width: 1300px)"])
  viewport.destroy()
})

/*
 * The panels moving is the whole point, and this is the only case that proves
 * the two halves are connected: the shell publishes its insets, and the
 * breakpoints follow without anyone calling `rescan`.
 */
await check("closing a panel re-asks every breakpoint", async () => {
  reset()
  addSheet("@media (max-width: 1024px) { .app { display: none; } }")
  editor.setState({ layersOpen: true, inspectorOpen: true, chromeHidden: false })
  const shell = editor.mountShell()
  const viewport = editor.installAppViewport()
  const held = mediaTexts()[0]
  assert.notEqual(held, "(max-width: 1024px)", "the panels are open and nothing shifted")

  editor.setState({ inspectorOpen: false })
  await frame()
  const narrower = mediaTexts()[0]
  assert.notEqual(narrower, held, "the inspector closed and the breakpoint did not move")

  editor.setState({ chromeHidden: true })
  await frame()
  assert.equal(
    mediaTexts()[0],
    "(max-width: 1024px)",
    "the editor stood down and the app kept the editor's thresholds"
  )
  viewport.destroy()
  shell.destroy()
})

/*
 * A rescan only walks sheets that are new or changed size, so a rule a library
 * inserts through the CSSOM has to move the count enough to be seen.
 */
await check("a rule inserted into a scanned sheet is caught on the next pass", () => {
  reset()
  const style = addSheet(".app { width: 100vw; }")
  const viewport = editor.installAppViewport()
  style.sheet.insertRule(".inserted { width: 50vw; }", 1)
  viewport.rescan()
  assert.equal(ruleFor(".inserted").style.getPropertyValue("width"), "calc(var(--de-vw, 1vw) * 50)")
  viewport.destroy()
  assert.equal(ruleFor(".inserted").style.getPropertyValue("width"), "50vw")
})

/*
 * An HMR update replaces a sheet wholesale. The old sheet's media lists are
 * garbage, and holding them meant every inset change wrote into dead objects
 * and every hot update added another set that was never let go.
 */
await check("a replaced stylesheet's breakpoints are let go", async () => {
  reset()
  const style = addSheet("@media (max-width: 1024px) { .old { display: none; } }")
  insets(240, 260)
  const viewport = editor.installAppViewport()
  const stale = style.sheet.cssRules[0].media
  assert.equal(stale.mediaText, "(max-width: 1524px)")
  style.remove()
  addSheet("@media (max-width: 800px) { .new { display: none; } }")
  await tick()
  insets(0, 0)
  viewport.rescan()
  assert.equal(stale.mediaText, "(max-width: 1524px)", "a detached sheet was still being written")
  assert.deepEqual(mediaTexts(), ["(max-width: 800px)"])
  viewport.destroy()
})

/*
 * The editor's own `<style>` writes — the board's view-transition sheet on
 * every open and close, panel rebuilds — must not wake a pass over the app.
 */
await check("the editor's own style insertions do not schedule a pass", async () => {
  reset()
  insets(240, 260)
  const viewport = editor.installAppViewport()
  // An app rule edited through the CSSOM, which no mutation reports: only a
  // pass would rewrite it, so a pass that ran is visible here.
  const app = addSheet(".app { width: 10px; }")
  await tick()
  app.sheet.insertRule(".probe { width: 100vw; }", 1)
  const ours = window.document.createElement("style")
  ours.setAttribute("data-designlayer", "")
  ours.id = "designlayer-board-vt-style"
  ours.textContent = ".x { color: red; }"
  window.document.head.append(ours)
  ours.textContent = ".x { color: blue; }"
  await tick()
  assert.equal(ruleFor(".probe").style.getPropertyValue("width"), "100vw")
  viewport.rescan()
  assert.equal(ruleFor(".probe").style.getPropertyValue("width"), "calc(var(--de-vw, 1vw) * 100)")
  viewport.destroy()
})

await check("the canvas unit is declared, and reads the insets the shell writes", () => {
  const rule = /--de-vw:\s*([^;]+);/.exec(editor.shellCss)
  assert.ok(rule, "--de-vw is never declared, so every rewrite falls back to 1vw")
  assert.match(rule[1], /100vw/)
  assert.match(rule[1], /var\(--de-left\)/)
  assert.match(rule[1], /var\(--de-right\)/)
})

// ──────────────────────────────────────────── fixed layers follow the canvas ───

/*
 * jsdom has no `CSS.registerProperty`, and the fixed-layer rewrite refuses to
 * run without it. This stands in for a browser that has it, and records what
 * was registered.
 */
const registered = []
const supportRegistration = () => {
  Object.defineProperty(globalThis, "CSS", {
    value: { registerProperty: (definition) => registered.push(definition) },
    configurable: true,
    writable: true,
  })
}
supportRegistration()

await check("a fixed layer's offset is measured from the canvas edge on its side", () => {
  assert.equal(editor.rewriteFixedOffset("0px", "right"), "calc(0px + var(--de-fixed-right, 0px))")
  assert.equal(editor.rewriteFixedOffset("16px", "left"), "calc(16px + var(--de-fixed-left, 0px))")
  assert.equal(
    editor.rewriteFixedOffset("50%", "left"),
    "calc((50% - var(--de-fixed-held, 0px) * 50) + var(--de-fixed-left, 0px))"
  )
  assert.equal(
    editor.rewriteFixedOffset("calc(50% - 10px)", "left"),
    "calc(calc((50% - var(--de-fixed-held, 0px) * 50) - 10px) + var(--de-fixed-left, 0px))"
  )
})

await check("a fixed layer's percentage width is of the canvas", () => {
  assert.equal(editor.rewriteFixedWidth("100%"), "calc((100% - var(--de-fixed-held, 0px) * 100))")
  assert.equal(
    editor.rewriteFixedWidth("min(288px, calc(100% - 32px))"),
    "calc(min(288px, calc((100% - var(--de-fixed-held, 0px) * 100) - 32px)))"
  )
  assert.equal(editor.rewriteFixedWidth("288px"), null)
})

/*
 * `auto` is the static position, which the padding already put in the canvas;
 * `anchor()` already measures from the right box; and a value that names the
 * editor's own insets has made room once. Moving any of them puts the layer a
 * panel's width from where it belongs.
 */
await check("auto, anchor() and a value that already reads the editor's insets are left alone", () => {
  for (const value of [
    "auto",
    "inherit",
    "anchor(--trigger right)",
    "calc(var(--de-bar-right) + 16px)",
    "calc(var(--designlayer-docked-panel-offset, 0px) + 1rem)",
  ]) {
    assert.equal(editor.rewriteFixedOffset(value, "right"), null, value)
  }
  assert.equal(editor.rewriteFixedWidth("fit-content(50%)"), null)
  const once = editor.rewriteFixedOffset("0px", "right")
  assert.equal(editor.rewriteFixedOffset(once, "right"), null, "a second pass wrapped its own output")
})

await check("the companions are registered as lengths that do not inherit", () => {
  reset()
  registered.length = 0
  const viewport = editor.installAppViewport()
  assert.deepEqual(registered.map(({ name }) => name).sort(), ["--de-fixed-held", "--de-fixed-left", "--de-fixed-right"])
  for (const definition of registered) {
    assert.equal(definition.inherits, false, `${definition.name} inherits, so a drawer's children move with it`)
    assert.equal(definition.syntax, "<length>")
    assert.equal(definition.initialValue, "0px")
  }
  viewport.destroy()
})

/*
 * The ACC Extensions drawer, as Tailwind writes it: `position` in one rule, the
 * offset in another, the width in a third. Measured before this: the drawer's
 * right edge at the window's, 260px under the inspector. An absolutely
 * positioned box reads zero from its own rule and keeps its author's values.
 */
await check("a fixed drawer's right: 0 is measured from the inspector, and absolute boxes keep theirs", () => {
  reset()
  addSheet(
    ".fixed { position: fixed; } .absolute { position: absolute; } .right-0 { right: 0px; } .w-full { width: 100%; }"
  )
  const viewport = editor.installAppViewport()
  const fixed = ruleFor(".fixed").style
  assert.equal(fixed.getPropertyValue("--de-fixed-left"), "var(--de-left, 0px)")
  assert.equal(fixed.getPropertyValue("--de-fixed-right"), "var(--de-right, 0px)")
  assert.equal(
    fixed.getPropertyValue("--de-fixed-held"),
    "calc((var(--de-left, 0px) + var(--de-right, 0px)) / 100)"
  )
  const absolute = ruleFor(".absolute").style
  for (const name of ["--de-fixed-left", "--de-fixed-right", "--de-fixed-held"]) {
    assert.equal(absolute.getPropertyValue(name), "0px", name)
  }
  assert.equal(ruleFor(".right-0").style.getPropertyValue("right"), "calc(0px + var(--de-fixed-right, 0px))")
  assert.equal(ruleFor(".w-full").style.getPropertyValue("width"), "calc((100% - var(--de-fixed-held, 0px) * 100))")

  viewport.destroy()
  assert.equal(fixed.getPropertyValue("--de-fixed-left"), "", "a companion outlived the editor")
  assert.equal(absolute.getPropertyValue("--de-fixed-held"), "")
  assert.equal(ruleFor(".right-0").style.getPropertyValue("right"), "0px")
  assert.equal(ruleFor(".w-full").style.getPropertyValue("width"), "100%")
})

/* The skills library's sky tuner, which sat under the layers panel. */
await check("a tuner at inset-inline-start: 16px moves out from under the layers panel", () => {
  reset()
  addSheet(".hst, .hst-open { position: fixed; inset-inline-start: 16px; bottom: 16px; }")
  const viewport = editor.installAppViewport()
  const tuner = ruleFor(".hst, .hst-open").style
  assert.equal(tuner.getPropertyValue("inset-inline-start"), "calc(16px + var(--de-fixed-left, 0px))")
  assert.equal(tuner.getPropertyValue("bottom"), "16px", "the panels hold no height")
  assert.equal(tuner.getPropertyValue("--de-fixed-left"), "var(--de-left, 0px)")
  viewport.destroy()
  assert.equal(tuner.getPropertyValue("inset-inline-start"), "16px")
})

/*
 * The companions take `position`'s priority, so an `!important` position and
 * its companions win together. A keyframe's offsets move with the layer, but a
 * keyframe gets no companions: a registered length there would animate.
 */
await check("companions keep position's priority, and a keyframe gets offsets but no companions", () => {
  reset()
  addSheet(
    ".pin { position: fixed !important; right: 0px !important; }" +
      "@keyframes slide { from { position: fixed; right: -100%; } to { right: 0px; } }"
  )
  const viewport = editor.installAppViewport()
  const pin = ruleFor(".pin").style
  assert.equal(pin.getPropertyPriority("--de-fixed-right"), "important")
  const slide = [...window.document.styleSheets[0].cssRules].find((rule) => rule.name === "slide")
  const from = slide.cssRules[0].style
  assert.equal(
    from.getPropertyValue("right"),
    "calc((-100% - var(--de-fixed-held, 0px) * -100) + var(--de-fixed-right, 0px))"
  )
  assert.equal(from.getPropertyValue("--de-fixed-right"), "")
  /*
   * jsdom drops `!important` from any value holding a `var()`, so the moved
   * `right` cannot be asked here; the restored one can, and it is the same
   * recorded priority that the write used.
   */
  viewport.destroy()
  assert.equal(pin.getPropertyValue("right"), "0px")
  assert.equal(pin.getPropertyPriority("right"), "important")
})

await check("a fixed layer placed in vw is moved and re-measured both, and put back", () => {
  reset()
  addSheet(".bar { position: fixed; left: 10vw; }")
  const viewport = editor.installAppViewport()
  assert.equal(
    ruleFor(".bar").style.getPropertyValue("left"),
    "calc(calc(var(--de-vw, 1vw) * 10) + var(--de-fixed-left, 0px))"
  )
  viewport.destroy()
  assert.equal(ruleFor(".bar").style.getPropertyValue("left"), "10vw")
})

await check("a sheet walked again does not wrap a fixed layer twice", () => {
  reset()
  const style = addSheet(".fixed { position: fixed; } .right-0 { right: 0px; }")
  const viewport = editor.installAppViewport()
  // A new rule moves the count, so the next pass walks the whole sheet again.
  style.sheet.insertRule(".late { right: 8px; }", 2)
  viewport.rescan()
  assert.equal(ruleFor(".right-0").style.getPropertyValue("right"), "calc(0px + var(--de-fixed-right, 0px))")
  assert.equal(ruleFor(".late").style.getPropertyValue("right"), "calc(8px + var(--de-fixed-right, 0px))")
  viewport.destroy()
  assert.equal(ruleFor(".right-0").style.getPropertyValue("right"), "0px")
  assert.equal(ruleFor(".fixed").style.getPropertyValue("--de-fixed-right"), "")
})

/*
 * Tailwind 4 writes `inset: calc(var(--spacing) * 0)`. A shorthand holding a
 * `var()` reads its sides back as empty, so they are taken from the shorthand
 * and written one by one. A bare `var()` may stand for several sides at once,
 * so it is not split.
 */
await check("a var() shorthand's sides are moved, and come back whole", () => {
  reset()
  addSheet(
    ".inset-0 { inset: calc(var(--spacing) * 0); }" +
      ".inset-x-2 { inset-inline: calc(var(--spacing) * 2); }" +
      ".boxed { inset: var(--box); }"
  )
  const viewport = editor.installAppViewport()
  const inset = ruleFor(".inset-0").style
  assert.equal(inset.getPropertyValue("left"), "calc(calc(var(--spacing) * 0) + var(--de-fixed-left, 0px))")
  assert.equal(inset.getPropertyValue("right"), "calc(calc(var(--spacing) * 0) + var(--de-fixed-right, 0px))")
  assert.equal(
    ruleFor(".inset-x-2").style.getPropertyValue("inset-inline-end"),
    "calc(calc(var(--spacing) * 2) + var(--de-fixed-right, 0px))"
  )
  assert.equal(ruleFor(".boxed").style.getPropertyValue("left"), "")
  viewport.destroy()
  assert.equal(inset.getPropertyValue("left"), "")
  assert.equal(inset.getPropertyValue("inset"), "calc(var(--spacing) * 0)")
})

/*
 * Inherited, the companions would reach a drawer's children, and every `100%`
 * inside it would shrink with it. No fixed-layer rewrite is better than that.
 */
await check("a browser that cannot register the companions gets no fixed-layer rewrite", () => {
  reset()
  Object.defineProperty(globalThis, "CSS", { value: undefined, configurable: true, writable: true })
  addSheet(".fixed { position: fixed; } .right-0 { right: 0px; } .app { width: 100vw; }")
  const viewport = editor.installAppViewport()
  assert.equal(ruleFor(".fixed").style.getPropertyValue("--de-fixed-left"), "")
  assert.equal(ruleFor(".right-0").style.getPropertyValue("right"), "0px")
  assert.equal(ruleFor(".app").style.getPropertyValue("width"), "calc(var(--de-vw, 1vw) * 100)")
  viewport.destroy()
  supportRegistration()
})

/*
 * The half no app rule can say. The app's top layer is laid out against the
 * window whatever its `position`, and CDK's overlay containers are coordinate
 * spaces for menus placed in window coordinates, as is the root, whose padding
 * is the inset. See `css/base.ts`.
 */
await check("the app's top layer always moves, and CDK's coordinate spaces and the root never do", () => {
  const css = editor.shellCss.replace(/\s+/g, " ")
  assert.match(
    css,
    /:where\(dialog:modal:not\(\[data-designlayer\]\), :popover-open:not\(\[data-designlayer\]\)\) \{ --de-fixed-left: var\(--de-left\) !important;/
  )
  assert.match(css, /dialog:modal:not\(\[data-designlayer\]\)\) \{ inset-inline-start: var\(--de-left\); inset-inline-end: var\(--de-right\);/)
  assert.match(
    css,
    /html\.designlayer-active, html\.designlayer-active :is\(\.cdk-overlay-container, \.cdk-overlay-popover\) \{ --de-fixed-left: 0px !important;/
  )
})

// ─────────────────────────── the rulers: the same canvas, from the top too ───

/*
 * The rulers take 20px from the top and the left (`--de-top`). A session that
 * never shows them must get exactly the rewrite it had before: no vertical
 * companion, no `vh` touched, no height query moved, nothing more registered.
 */
const TALL_SHEET =
  ".bar { position: fixed; top: 0px; height: 100%; }" +
  ".head { position: sticky; top: 8px; }" +
  ".shell { height: 100vh; min-height: calc(100dvh - 2vb); }" +
  ".cover { position: fixed; inset: 0; }" +
  ".sheet { position: fixed; inset-block: 10px 0; }" +
  "@media (min-height: 700px) and (max-width: 1024px) { .tall { display: block; } }"

await check("with no top inset, nothing vertical is written or registered", () => {
  reset()
  registered.length = 0
  addSheet(TALL_SHEET + ".scroll { overflow: auto; }")
  insets(240, 260)
  const viewport = editor.installAppViewport()
  assert.deepEqual(registered.map(({ name }) => name).sort(), ["--de-fixed-held", "--de-fixed-left", "--de-fixed-right"])
  assert.equal(ruleFor(".bar").style.getPropertyValue("--de-fixed-top"), "")
  assert.equal(ruleFor(".scroll").style.getPropertyValue("--de-sticky-top"), "")
  assert.equal(ruleFor(".bar").style.getPropertyValue("top"), "0px")
  assert.equal(ruleFor(".bar").style.getPropertyValue("height"), "100%")
  assert.equal(ruleFor(".head").style.getPropertyValue("top"), "8px")
  assert.equal(ruleFor(".shell").style.getPropertyValue("height"), "100vh")
  assert.equal(ruleFor(".sheet").style.getPropertyValue("inset-block"), "10px 0")
  assert.deepEqual(mediaTexts(), ["(min-height: 700px) and (max-width: 1524px)"])
  viewport.destroy()
})

await check("vh and its flavours are re-pointed at the canvas height", () => {
  assert.equal(
    editor.rewriteViewportUnits("calc(100vh - 2dvh)"),
    "calc(calc(var(--de-vh, 1vh) * 100) - calc(var(--de-vh, 1vh) * 2))"
  )
  assert.equal(editor.rewriteViewportUnits("50svh 3lvh 1vb"), "calc(var(--de-vh, 1vh) * 50) calc(var(--de-vh, 1vh) * 3) calc(var(--de-vh, 1vh) * 1)")
  assert.equal(editor.rewriteViewportUnits('url(a-2vh.png) "4vh"'), 'url(a-2vh.png) "4vh"')
  assert.equal(editor.rewriteWidthUnits("100vh"), "100vh", "the width half moved a height")
})

await check("a height feature shifts by the top inset, and only then", () => {
  assert.equal(
    editor.shiftCondition("(min-height: 700px) and (max-width: 1024px)", 280, 20),
    "(min-height: 720px) and (max-width: 1304px)"
  )
  assert.equal(editor.shiftCondition("(height <= 600px)", 20, 20), "(height <= 620px)")
  assert.equal(editor.shiftCondition("(500px < height)", 20, 20), "(520px < height)")
  assert.equal(editor.shiftCondition("(max-device-height: 600px)", 20, 20), "(max-device-height: 600px)")
  assert.equal(editor.shiftCondition("(max-height: 600px)", 20), "(max-height: 600px)")
})

await check("a fixed header at top 0 moves below the top ruler, and its 100% height is the canvas's", () => {
  reset()
  addSheet(TALL_SHEET)
  insets(260, 260)
  window.document.documentElement.style.setProperty("--de-top", "20px")
  registered.length = 0
  const viewport = editor.installAppViewport()
  assert.deepEqual(
    registered.map(({ name }) => name).sort(),
    ["--de-fixed-held", "--de-fixed-held-y", "--de-fixed-left", "--de-fixed-right", "--de-fixed-top", "--de-sticky-self"]
  )
  for (const definition of registered) assert.equal(definition.inherits, false, definition.name)
  const bar = ruleFor(".bar").style
  assert.equal(bar.getPropertyValue("--de-fixed-top"), "var(--de-top, 0px)")
  assert.equal(bar.getPropertyValue("--de-fixed-held-y"), "calc(var(--de-top, 0px) / 100)")
  assert.equal(bar.getPropertyValue("top"), "calc(0px + var(--de-fixed-top, 0px))")
  assert.equal(bar.getPropertyValue("height"), "calc((100% - var(--de-fixed-held-y, 0px) * 100))")
  // The horizontal half is the same as ever.
  assert.equal(bar.getPropertyValue("--de-fixed-left"), "var(--de-left, 0px)")
  assert.deepEqual(mediaTexts(), ["(min-height: 720px) and (max-width: 1544px)"])
  viewport.destroy()
  assert.equal(bar.getPropertyValue("top"), "0px")
  assert.equal(bar.getPropertyValue("height"), "100%")
  assert.equal(bar.getPropertyValue("--de-fixed-top"), "")
  assert.deepEqual(mediaTexts(), ["(min-height: 700px) and (max-width: 1024px)"])
})

await check("a sticky header sticks below the top ruler and moves on no other side", () => {
  reset()
  addSheet(TALL_SHEET)
  window.document.documentElement.style.setProperty("--de-top", "20px")
  const viewport = editor.installAppViewport()
  const head = ruleFor(".head").style
  assert.equal(head.getPropertyValue("--de-fixed-top"), "max(var(--de-sticky-self, 0px), var(--de-sticky-top, 0px))")
  assert.equal(head.getPropertyValue("--de-fixed-held-y"), "0px")
  assert.equal(head.getPropertyValue("--de-fixed-left"), "0px")
  assert.equal(head.getPropertyValue("top"), "calc(8px + var(--de-fixed-top, 0px))")
  viewport.destroy()
  assert.equal(head.getPropertyValue("top"), "8px")
})

/*
 * A sticky table header inside `.scroller { overflow: auto }` sticks against
 * that box, which already sits below the top ruler: the window's 20px left a
 * strip where rows scrolled past above it. Every rule that makes a scroll
 * container zeroes the inherited offset, and its own non-inheriting one keeps
 * the window's, for a sticky sidebar that scrolls itself. A rule that says
 * `visible` or `clip` hands the offset back with `inherit`, so the cascade
 * answers for both as it answers for `overflow`.
 */
const SCROLL_SHEET =
  ".scroller { overflow: auto; }" +
  ".x-hidden { overflow-x: hidden; }" +
  ".panel { overflow: auto; } .panel.open { overflow: visible; }" +
  ".clip { overflow: clip visible; }" +
  ".lock { overflow-y: scroll !important; }" +
  ".bound { overflow: var(--o); } .wrap { overflow-wrap: anywhere; } .kept { overflow: inherit; }"

await check("a box that scrolls zeroes the sticky offset inside it, and a visible one hands it back", () => {
  reset()
  addSheet(SCROLL_SHEET)
  window.document.documentElement.style.setProperty("--de-top", "20px")
  const viewport = editor.installAppViewport()
  try {
    for (const selector of [".scroller", ".x-hidden", ".panel", ".lock"]) {
      const style = ruleFor(selector).style
      assert.equal(style.getPropertyValue("--de-sticky-top"), "0px", selector)
      assert.equal(style.getPropertyValue("--de-sticky-self"), "var(--de-top, 0px)", selector)
    }
    for (const selector of [".panel.open", ".clip"]) {
      const style = ruleFor(selector).style
      assert.equal(style.getPropertyValue("--de-sticky-top"), "inherit", selector)
      assert.equal(style.getPropertyValue("--de-sticky-self"), "0px", selector)
    }
    for (const selector of [".bound", ".wrap", ".kept"]) {
      assert.equal(ruleFor(selector).style.getPropertyValue("--de-sticky-top"), "", `${selector} was given an answer it cannot know`)
    }
    assert.equal(ruleFor(".lock").style.getPropertyPriority("--de-sticky-top"), "important", "the companion lost overflow's priority")
    assert.equal(ruleFor(".scroller").style.getPropertyPriority("--de-sticky-top"), "")
    viewport.rescan()
    assert.equal(ruleFor(".scroller").style.getPropertyValue("--de-sticky-top"), "0px", "a second pass wrote it twice")
  } finally {
    viewport.destroy()
  }
  for (const sheet of window.document.styleSheets) {
    assert.doesNotMatch([...sheet.cssRules].map((rule) => rule.cssText).join(" "), /--de-sticky/, "a sticky companion outlived the editor")
  }
  assert.equal(ruleFor(".scroller").style.getPropertyValue("overflow"), "auto")
  assert.equal(ruleFor(".lock").style.getPropertyPriority("overflow-y"), "important")
})

/*
 * The body's overflow is the window's (the root's `visible` hands it over), so
 * `body { overflow-x: hidden }` makes no box to stick against, and the root
 * holds the ruler's offset for the whole page.
 */
await check("the root holds the ruler's sticky offset, pinned on the body against its overflow", () => {
  const css = editor.shellCss.replace(/\s+/g, " ")
  assert.ok(
    /html\.designlayer-active, html\.designlayer-active > body \{ --de-sticky-top: var\(--de-top\) !important; \}/.test(css),
    "the shell's stylesheet does not pin --de-sticky-top on the root and the body"
  )
})

await check("a full-height layout is the canvas's height, not the window's", () => {
  reset()
  addSheet(TALL_SHEET)
  window.document.documentElement.style.setProperty("--de-top", "20px")
  const viewport = editor.installAppViewport()
  const shell = ruleFor(".shell").style
  assert.equal(shell.getPropertyValue("height"), "calc(var(--de-vh-box, 1vh) * 100)")
  assert.equal(
    shell.getPropertyValue("min-height"),
    "calc(calc(var(--de-vh-box, 1vh) * 100) - calc(var(--de-vh-box, 1vh) * 2))"
  )
  viewport.rescan()
  assert.equal(shell.getPropertyValue("height"), "calc(var(--de-vh-box, 1vh) * 100)", "a second pass nested the rewrite")
  const rule = /--de-vh:\s*([^;]+);/.exec(editor.shellCss)
  assert.ok(rule, "--de-vh is never declared")
  assert.match(rule[1], /100vh/)
  assert.match(rule[1], /var\(--de-top\)/)
  viewport.destroy()
  assert.equal(shell.getPropertyValue("height"), "100vh")
})

/*
 * The root's own box is the window: its padding holds the ruler's room. An
 * app's `html { height: 100vh }` read the canvas and then lost the padding as
 * well, so the root's content box, and a `body { height: 100% }` in it, came
 * out 40px short: a strip of nothing at the bottom of the page. A box height
 * reads `--de-vh-box`, which only the root leaves unset, so `html, body` gives
 * the root the window and the body the canvas, and so does a class on `<html>`.
 * A custom property resolves on the root and is read below it, so it keeps the
 * canvas, as does every property that is not a box height.
 */
await check("a root sized in vh keeps the window, and every box inside it the canvas", () => {
  reset()
  addSheet(
    "html { height: 100vh; }" +
      "html, body { min-height: 100dvh; }" +
      ":root { --app-height: 100vh; padding-bottom: 2vh; }" +
      ".h-screen { max-block-size: 100vh; }"
  )
  window.document.documentElement.style.setProperty("--de-top", "20px")
  const viewport = editor.installAppViewport()
  try {
    assert.equal(ruleFor("html").style.getPropertyValue("height"), "calc(var(--de-vh-box, 1vh) * 100)")
    assert.equal(ruleFor("html, body").style.getPropertyValue("min-height"), "calc(var(--de-vh-box, 1vh) * 100)")
    assert.equal(ruleFor(".h-screen").style.getPropertyValue("max-block-size"), "calc(var(--de-vh-box, 1vh) * 100)")
    const root = ruleFor(":root").style
    assert.equal(root.getPropertyValue("--app-height"), "calc(var(--de-vh, 1vh) * 100)", "a custom property read below the root took the window")
    assert.equal(root.getPropertyValue("padding-bottom"), "calc(var(--de-vh, 1vh) * 2)")
  } finally {
    viewport.destroy()
  }
  assert.equal(ruleFor("html").style.getPropertyValue("height"), "100vh")
  assert.equal(ruleFor(":root").style.getPropertyValue("--app-height"), "100vh")
  const css = editor.shellCss.replace(/\s+/g, " ")
  assert.ok(
    /html\.designlayer-active > \*, html\.designlayer-active::before, html\.designlayer-active::after \{ --de-vh-box: var\(--de-vh\); \}/.test(css),
    "the shell's stylesheet does not give the boxes inside the root the canvas height"
  )
  assert.equal(css.match(/--de-vh-box:/g).length, 1, "the root sets --de-vh-box, so its own box is no longer the window")
})

await check("inset: 0 and inset-block move their top part, and come back whole", () => {
  reset()
  addSheet(TALL_SHEET + ".tw { position: fixed; inset: calc(var(--spacing) * 0); }")
  window.document.documentElement.style.setProperty("--de-top", "20px")
  const viewport = editor.installAppViewport()
  assert.equal(ruleFor(".cover").style.getPropertyValue("top"), "calc(0px + var(--de-fixed-top, 0px))")
  assert.equal(ruleFor(".cover").style.getPropertyValue("left"), "calc(0px + var(--de-fixed-left, 0px))")
  assert.equal(ruleFor(".sheet").style.getPropertyValue("inset-block-start"), "calc(10px + var(--de-fixed-top, 0px))")
  // Tailwind's var() inset: the horizontal pass splits it first, and its top still moves.
  assert.equal(ruleFor(".tw").style.getPropertyValue("top"), "calc(calc(var(--spacing) * 0) + var(--de-fixed-top, 0px))")
  viewport.destroy()
  assert.equal(ruleFor(".cover").style.getPropertyValue("top"), "")
  assert.equal(ruleFor(".cover").style.getPropertyValue("inset"), "0px")
  assert.equal(ruleFor(".sheet").style.getPropertyValue("inset-block"), "10px 0")
  assert.equal(ruleFor(".tw").style.getPropertyValue("inset"), "calc(var(--spacing) * 0)")
})

await check("the app's modal dialog centres below the top ruler, and the root stays put", () => {
  const css = editor.shellCss.replace(/\s+/g, " ")
  assert.match(css, /--de-fixed-top: var\(--de-top\) !important; --de-fixed-held-y: calc\(var\(--de-top\) \/ 100\) !important;/)
  assert.match(css, /dialog:modal:not\(\[data-designlayer\]\)\) \{[^}]*inset-block-start: var\(--de-top\);/)
  assert.match(css, /\.cdk-overlay-popover\) \{[^}]*--de-fixed-top: 0px !important; --de-fixed-held-y: 0px !important;/)
  assert.match(css, /padding: var\(--de-top\) var\(--de-right\) 0 var\(--de-left\)/)
})

/*
 * The wiring end to end: the shell writes the room when the rulers turn on,
 * the viewport writes the vertical half on that inset change, and hiding the
 * editor puts the room and every query back while the rulers stay on.
 */
await check("the rulers make room through the shell, and hiding the editor gives it back", async () => {
  reset()
  addSheet(TALL_SHEET)
  editor.setState({ layersOpen: false, inspectorOpen: false, chromeHidden: false, rulers: false })
  const shell = editor.mountShell()
  const viewport = editor.installAppViewport()
  const root = window.document.documentElement.style
  assert.equal(root.getPropertyValue("--de-top"), "0px")
  assert.equal(root.getPropertyValue("--de-left"), "0px")
  assert.equal(ruleFor(".bar").style.getPropertyValue("top"), "0px", "written before the rulers showed")

  editor.setState({ rulers: true })
  await frame()
  assert.equal(root.getPropertyValue("--de-top"), "20px")
  assert.equal(root.getPropertyValue("--de-left"), "20px")
  assert.equal(ruleFor(".bar").style.getPropertyValue("top"), "calc(0px + var(--de-fixed-top, 0px))")
  assert.equal(mediaTexts()[0], "(min-height: 720px) and (max-width: 1044px)")

  editor.setState({ chromeHidden: true })
  await frame()
  assert.equal(root.getPropertyValue("--de-top"), "0px")
  assert.equal(root.getPropertyValue("--de-left"), "0px")
  assert.equal(mediaTexts()[0], "(min-height: 700px) and (max-width: 1024px)")

  editor.setState({ chromeHidden: false, rulers: false })
  await frame()
  assert.equal(root.getPropertyValue("--de-top"), "0px")
  viewport.destroy()
  shell.destroy()
  editor.setState({ rulers: false })
})

/*
 * Two inset reports in one frame, the second the one that raises the top
 * inset: the panels open and the stored rulers choice arrives in one boot. The
 * second report only marks the frame late, and the frame used to shift the
 * queries without writing the vertical half, so the header stayed under the
 * ruler until a stylesheet happened to change.
 */
await check("a top inset raised by the second report in a frame still writes the vertical half", async () => {
  reset()
  addSheet(TALL_SHEET)
  const root = window.document.documentElement.style
  root.setProperty("--de-top", "0px")
  const viewport = editor.installAppViewport()
  try {
    insets(260, 0)
    editor.notifyInsets()
    insets(280, 0)
    root.setProperty("--de-top", "20px")
    editor.notifyInsets()
    assert.equal(ruleFor(".bar").style.getPropertyValue("top"), "0px", "the late report was answered before its frame")
    await frame()
    assert.equal(ruleFor(".bar").style.getPropertyValue("top"), "calc(0px + var(--de-fixed-top, 0px))", "the vertical half was never written")
    assert.equal(ruleFor(".shell").style.getPropertyValue("height"), "calc(var(--de-vh-box, 1vh) * 100)")
    assert.equal(mediaTexts()[0], "(min-height: 720px) and (max-width: 1304px)")
  } finally {
    viewport.destroy()
  }
})

// ──────────────────────────── the width line on a host with no breakpoint scale ───

/*
 * A second evaluation under an Angular host with no Tailwind: `config` is read
 * once at module load, and the edges belong to that evaluation's viewport.
 */
const angularHost = { host: { framework: "angular", tailwind: false } }
globalThis.__DESIGNLAYER_CONFIG__ = angularHost
const angularBundle = await build({
  stdin: {
    contents: `
      export { installAppViewport, appMinWidthEdges } from "./src/shell/app-viewport"
      export { widthLine, widthPhrase } from "./src/annotations/edit-words"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const angular = await import(
  `data:text/javascript;base64,${Buffer.from(`${angularBundle.outputFiles[0].text}\n// angular`).toString("base64")}`
)
delete globalThis.__DESIGNLAYER_CONFIG__

await check("with no breakpoint scale, the width line names the app's nearest min-width edge above the width", () => {
  reset()
  addSheet("@media (min-width: 900px) { .a { color: red } } @media (max-width: 500px) { .b { color: red } } @media (width >= 48em) { .c { color: red } }")
  // The panels hold 500px, so the rules read shifted; the edges are the author's.
  insets(240, 260)
  const viewport = angular.installAppViewport()
  try {
    assert.deepEqual(angular.appMinWidthEdges(), [768, 900])
    assert.equal(
      angular.widthLine({ pageWidth: 390, target: null }),
      "Made at 390px wide, below 768px. If it is for narrow screens only, keep the current value from 768px up."
    )
    assert.equal(angular.widthPhrase({ pageWidth: 800, target: null }), " (at 800px, below 900px)")
    // Above every edge: nothing to say.
    assert.equal(angular.widthLine({ pageWidth: 1280, target: null }), null)
  } finally {
    viewport.destroy()
  }
})

await check("on a Tailwind host the width line never reads the stylesheet's edges", () => {
  reset()
  addSheet("@media (min-width: 768px) { .md\\:flex { display: flex } }")
  // The default evaluation runs a Tailwind host with no documented step.
  const viewport = editor.installAppViewport()
  try {
    assert.deepEqual(editor.appMinWidthEdges(), [768])
    assert.equal(editor.widthLine({ pageWidth: 390, target: null }), null)
  } finally {
    viewport.destroy()
  }
})

reset()

if (failures > 0) {
  console.error(`\n${failures} app viewport case(s) failed`)
  process.exit(1)
}
console.log("\napp viewport cases passed")
