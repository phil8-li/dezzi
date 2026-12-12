/**
 * The accent colors: every one readable in both themes, the CSS that switches
 * them, the literal declarations a page inlines, and the runtime that applies
 * and keeps a person's choice.
 *
 * The rendered sweep of every rule, once per accent, is in
 * `contrast-sweep-cases.mjs`. This suite holds the primitives to their floors,
 * the table in `tokens.ts` to the derivation in `tools/accent-sets.mjs`, and
 * the default to the palette it has always been.
 */

import assert from "node:assert/strict"
import { build } from "esbuild"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"
import { parseColor, ratio, themeBlock } from "../tools/contrast.mjs"
import { accentSets, contrast, DARK_INK, GROUNDS, WHITE } from "../tools/accent-sets.mjs"

let passed = 0
let failed = 0
const check = async (name, fn) => {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const load = async (contents) => {
  const out = await build({
    stdin: { contents, resolveDir: PACKAGE_DIR, loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    logLevel: "silent",
  })
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`)
}

const T = await load(`
  export * from "./src/core/tokens"
  export { shellCss } from "./src/core/css"
`)
const { ACCENT_COLORS, ACCENT_SETS, ACCENT_ROLES, DEFAULT_ACCENT, accentCss, accentDeclarations, accentRolesForTest, shellCss, themeDeclarations } = T
const OTHERS = ACCENT_COLORS.filter(({ id }) => id !== DEFAULT_ACCENT).map(({ id }) => id)
const THEMES = ["dark", "light"]
const kebab = (role) => `--de-color-${role.replace(/[A-Z]/g, (l) => `-${l.toLowerCase()}`)}`
const declarations = (text) =>
  new Map(
    text
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf(":")
        return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/;$/, "")]
      })
  )
const solid = (value, map = new Map()) => parseColor(value, map)
const hex = (c) => "#" + [c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")

console.log("Accent colors")

await check("eight accents, indigo first and the default, every one with a set in both themes", () => {
  assert.equal(ACCENT_COLORS.length, 8)
  assert.equal(DEFAULT_ACCENT, "indigo")
  for (const { id } of ACCENT_COLORS) {
    for (const theme of THEMES) {
      const set = ACCENT_SETS[id]?.[theme]
      assert.ok(set, `${id} has no ${theme} set`)
      for (const name of ["ring", "fill", "on", "text"]) assert.match(set[name], /^#[0-9a-f]{6}$/, `${id} ${theme} ${name} is "${set[name]}"`)
    }
    assert.match(ACCENT_SETS[id].light.tint, /^#[0-9a-f]{6}$/, `${id} has no light tint`)
  }
})

await check("indigo's set is the palette's own literals, and the shared recipe rebuilds the default roles exactly", () => {
  for (const theme of THEMES) {
    const palette = declarations(themeDeclarations(theme, ""))
    const roles = accentRolesForTest("indigo", theme)
    assert.deepEqual(Object.keys(roles), [...ACCENT_ROLES])
    for (const role of ACCENT_ROLES) {
      assert.equal(roles[role], palette.get(kebab(role)), `${theme} ${role}: the recipe and the palette disagree`)
    }
  }
})

await check("the table in tokens.ts is what tools/accent-sets.mjs derives", () => {
  const derived = accentSets(ACCENT_COLORS, DEFAULT_ACCENT)
  for (const id of OTHERS) {
    assert.deepEqual(ACCENT_SETS[id], derived[id], `${id}: edited by hand? re-run node tools/accent-sets.mjs`)
  }
})

/*
 * The floors, measured on the colors each role is actually drawn on. The
 * grounds come from the theme block, so a moved ground is measured too.
 */
for (const id of ACCENT_COLORS.map(({ id }) => id)) {
  for (const theme of THEMES) {
    await check(`${id} in ${theme}: ring, text, fill, selected surfaces and tint clear their floors`, () => {
      const block = themeBlock(shellCss, theme === "dark" ? ':root,\n[data-dezzi][data-de-theme="dark"]' : ':root[data-de-theme="light"]')
      const map = new Map(block)
      for (const [name, value] of declarations(accentDeclarations(id, theme))) map.set(name, value)
      const color = (name) => solid(`var(${name})`, map)
      const ground = color("--de-color-bg")
      const raised = solid(GROUNDS[theme].raised)
      const soft = color("--de-color-accent-soft")
      const row = color("--de-color-row-selected")
      const set = ACCENT_SETS[id][theme]
      const r = (a, b) => ratio(typeof a === "string" ? solid(a) : a, typeof b === "string" ? solid(b) : b)
      const floor = (got, min, what) => assert.ok(got >= min, `${what} is ${got}:1, under ${min}`)
      floor(r(set.ring, ground), 3, "the ring on the ground")
      // The raised hover is under the toast's Undo (editor and start screen).
      const raisedHover = color("--de-color-bg-raised-hover")
      for (const [g, name] of [[ground, "ground"], [raised, "raised surface"], [raisedHover, "raised hover"], [soft, "soft accent surface"]]) {
        floor(r(set.text, g), 4.5, `the text on the ${name}`)
      }
      floor(r(set.on, set.fill), 4.5, "the ink on the fill")
      floor(r(set.on, color("--de-color-accent-surface-hover")), 4.5, "the ink on the hover fill")
      const text = color("--de-color-text")
      floor(r(text, soft), 4.5, "body text on the soft accent surface")
      floor(r(text, row), 4.5, "body text on a selected row")
      if (theme === "light") floor(r(set.text, set.tint), 4.5, "the text on the tint")
      if (set.mark) floor(r(set.mark, WHITE), 4.5, "the mark on white paper")
      assert.ok(set.on === WHITE || set.on === DARK_INK, `the ink is ${set.on}`)
    })
  }
}

await check("a light accent keeps its own fill and takes the dark ink; a dark one carries white", () => {
  for (const id of OTHERS) {
    const set = ACCENT_SETS[id].dark
    const own = ACCENT_COLORS.find((a) => a.id === id).hex
    if (set.on === DARK_INK) assert.equal(set.fill, own, `${id}: a dark-ink fill must be the accent itself`)
    assert.equal(ACCENT_SETS[id].light.fill, set.fill, `${id}: the fill differs between themes`)
  }
  assert.equal(ACCENT_SETS.yellow.dark.on, DARK_INK, "yellow carries white, which turns it brown")
})

console.log("\nThe CSS")

await check("accentCss declares each other accent once per theme and nothing for indigo", () => {
  const css = accentCss()
  for (const id of OTHERS) {
    assert.equal(css.split(`[data-de-accent="${id}"]{`).length - 1, 2, `${id} is not declared once per theme`)
  }
  assert.doesNotMatch(css, /indigo/)
  assert.ok(css.includes(":root[data-de-accent],") && css.includes(':root[data-de-theme="light"][data-de-accent],'), "no shared role rules")
})

await check("the editor stylesheet has the accent rules after both theme blocks, and the default blocks are unchanged", () => {
  const dark = shellCss.indexOf('body > :not([data-dezzi]),\n:root,\n[data-dezzi][data-de-theme="dark"] {')
  const light = shellCss.indexOf(':root[data-de-theme="light"] body > :not([data-dezzi]),')
  const accent = shellCss.indexOf(accentCss())
  assert.ok(dark !== -1 && light > dark && accent > light, "the accent CSS is not after the theme blocks")
  assert.ok(shellCss.includes(`[data-dezzi][data-de-theme="dark"] {\n${themeDeclarations("dark")}\n}`))
  assert.ok(shellCss.includes(`[data-dezzi][data-de-theme="light"] {\n${themeDeclarations("light")}\n}`))
})

await check("the shared rules resolve to the same colors accentDeclarations writes, in both themes", () => {
  const css = accentCss()
  const ruleBody = (selectorStart) => {
    const at = css.indexOf(selectorStart)
    return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at))
  }
  const parse = (body) => new Map(body.split(";").map((d) => d.split(/:(.*)/s)).filter((p) => p.length > 1).map(([k, v]) => [k.trim(), v.trim()]))
  for (const id of OTHERS) {
    for (const theme of THEMES) {
      const primitives = parse(ruleBody(`[data-de-accent="${id}"]{`))
      if (theme === "light") for (const [k, v] of parse(ruleBody(`[data-de-theme="light"][data-de-accent="${id}"]{`))) primitives.set(k, v)
      const shared = parse(ruleBody(theme === "dark" ? ":root[data-de-accent] body" : ':root[data-de-theme="light"][data-de-accent] body'))
      const literal = declarations(accentDeclarations(id, theme))
      assert.equal(shared.size, ACCENT_ROLES.length, `${theme}: the shared rule sets ${shared.size} roles`)
      // A role may read an earlier role of the same rule.
      for (const [k, v] of shared) primitives.set(k, v)
      for (const [name, value] of literal) {
        const fromCss = solid(shared.get(name), primitives)
        assert.ok(fromCss, `${id} ${theme} ${name}: the CSS value ${shared.get(name)} does not resolve`)
        const want = solid(value)
        assert.equal(hex(fromCss) + fromCss.a.toFixed(2), hex(want) + want.a.toFixed(2), `${id} ${theme} ${name}`)
      }
    }
  }
})

await check("accentDeclarations writes literals only, one role per line, and nothing for the default or an unknown id", () => {
  assert.equal(accentDeclarations("indigo", "dark"), "")
  assert.equal(accentDeclarations("indigo", "light"), "")
  assert.equal(accentDeclarations("chartreuse", "dark"), "")
  for (const id of OTHERS) {
    for (const theme of THEMES) {
      const text = accentDeclarations(id, theme, "  ")
      assert.doesNotMatch(text, /var\(/, `${id} ${theme} has a var()`)
      const lines = text.split("\n")
      assert.equal(lines.length, ACCENT_ROLES.length)
      for (const line of lines) assert.match(line, /^ {2}--de-color-[a-z-]+: [^;]+;$/)
    }
  }
})

await check("tokens re-exports the accent list for Node (dist/tokens.mjs is built from it)", () => {
  for (const name of ["ACCENT_COLORS", "DEFAULT_ACCENT", "isAccentId", "accentHex", "accentRamp", "AVATAR_TONES", "avatarToneDeclarations", "accentCss", "accentDeclarations"]) {
    assert.ok(name in T, `tokens.ts does not export ${name}`)
  }
})

/* ---------- the runtime ---------- */

console.log("\nThe runtime")

const dom = new JSDOM(`<!doctype html><html><body><div class="de-root" data-dezzi></div></body></html>`, {
  url: "http://localhost:3458/",
  pretendToBeVisual: true,
})
const { window } = dom
for (const key of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "Event", "CustomEvent", "MessageEvent", "StorageEvent"]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
const DESK = "http://localhost:3454"
window.__DEZZI_CONFIG__ = { apiBase: "/__dezzi", app: { url: "http://127.0.0.1:3000", name: "x" }, deskUrl: DESK }
globalThis.__DEZZI_CONFIG__ = window.__DEZZI_CONFIG__
const posted = []
globalThis.fetch = async (url, init = {}) => {
  posted.push({ url: String(url), body: init.body })
  return { ok: true, json: async () => ({ entries: [] }) }
}

const R = await load(`
  export * from "./src/core/accent"
  export { isSyncedKey } from "./src/core/app-scope"
  export * as desk from "./src/shell/desk"
`)
const html = window.document.documentElement
const root = window.document.querySelector(".de-root")
const stored = () => window.localStorage.getItem("dezzi.appearance")
const deskWindow = { postMessage() {} }
const frameIn = (parent) => {
  window._parent = parent ?? window
}
const deliver = (data, { source = deskWindow, origin = DESK } = {}) => {
  const event = new window.MessageEvent("message", { data, origin })
  Object.defineProperty(event, "source", { value: source })
  window.dispatchEvent(event)
}

await check("the key is in the machine copy", () => {
  assert.equal(R.APPEARANCE_KEY, "dezzi.appearance")
  assert.ok(R.isSyncedKey("dezzi.appearance"))
})

await check("with nothing stored the chrome is indigo: no attribute, and the avatar's tones are on <html>", () => {
  window.localStorage.clear()
  R.installAccent(window)
  assert.equal(R.currentAccent(), "indigo")
  assert.equal(html.hasAttribute("data-de-accent"), false)
  assert.equal(root.hasAttribute("data-de-accent"), false)
  assert.equal(html.style.getPropertyValue("--de-av-k400"), "#4a5df9")
  assert.ok(html.style.getPropertyValue("--de-av-ink"))
})

await check("setAccent applies to both roots, sets the tones and stores the JSON; the default removes the attribute", () => {
  const seen = []
  const off = R.onAccentChange((accent) => seen.push(accent))
  R.setAccent("teal")
  assert.equal(html.getAttribute("data-de-accent"), "teal")
  assert.equal(root.getAttribute("data-de-accent"), "teal")
  assert.equal(html.style.getPropertyValue("--de-av-k400"), "#12a5b8")
  assert.equal(stored(), JSON.stringify({ accent: "teal" }))
  R.setAccent("indigo")
  assert.equal(html.hasAttribute("data-de-accent"), false)
  assert.equal(root.hasAttribute("data-de-accent"), false)
  assert.equal(stored(), JSON.stringify({ accent: "indigo" }))
  R.setAccent("not-a-color")
  assert.equal(R.currentAccent(), "indigo")
  off()
  assert.deepEqual(seen, ["teal", "indigo"])
})

await check("a stored choice is applied at boot, and a broken one falls back to indigo", () => {
  window.localStorage.setItem("dezzi.appearance", JSON.stringify({ accent: "violet" }))
  R.installAccent(window)
  assert.equal(html.getAttribute("data-de-accent"), "violet")
  window.localStorage.setItem("dezzi.appearance", "{nope")
  R.installAccent(window)
  assert.equal(html.hasAttribute("data-de-accent"), false)
  window.localStorage.setItem("dezzi.appearance", JSON.stringify({ accent: "plaid" }))
  R.installAccent(window)
  assert.equal(R.currentAccent(), "indigo")
})

await check("another tab's choice arrives as a storage event and is applied", () => {
  window.localStorage.setItem("dezzi.appearance", JSON.stringify({ accent: "pink" }))
  window.dispatchEvent(new window.StorageEvent("storage", { key: "dezzi.appearance" }))
  assert.equal(html.getAttribute("data-de-accent"), "pink")
  window.localStorage.setItem("dezzi.appearance", JSON.stringify({ accent: "green" }))
  window.dispatchEvent(new window.StorageEvent("storage", { key: "dezzi.notes" }))
  assert.equal(html.getAttribute("data-de-accent"), "pink", "an unrelated key changed the accent")
})

await check("the desk's accent is applied and stored, only from the desk window and origin", () => {
  window.localStorage.setItem("dezzi.appearance", JSON.stringify({ accent: "indigo" }))
  R.installAccent(window)
  window.name = "dezzi-desk:1"
  frameIn(deskWindow)
  R.desk.followDeskName(window)
  deliver({ type: "dezzi-desk:accent", accent: "orange" }, { origin: "http://localhost:3999" })
  assert.equal(html.hasAttribute("data-de-accent"), false, "another origin set the accent")
  deliver({ type: "dezzi-desk:accent", accent: "orange" }, { source: { postMessage() {} } })
  assert.equal(html.hasAttribute("data-de-accent"), false, "another window set the accent")
  deliver({ type: "dezzi-desk:accent", accent: "orange" })
  assert.equal(html.getAttribute("data-de-accent"), "orange")
  assert.equal(stored(), JSON.stringify({ accent: "orange" }))
  deliver({ type: "dezzi-desk:accent", accent: "mauve" })
  assert.equal(html.hasAttribute("data-de-accent"), false, "an unknown id is not the default")
  frameIn(null)
})

await check("what the desk said before the boot is applied when the boot runs", async () => {
  R.desk.resetDeskAccentForTest()
  frameIn(deskWindow)
  deliver({ type: "dezzi-desk:accent", accent: "yellow" })
  frameIn(null)
  // installAccent already ran above; a fresh page would run it now.
  R.installAccent(window)
  assert.equal(html.getAttribute("data-de-accent"), "yellow")
})

await check("blocked storage throws nowhere: the accent still applies for the session", () => {
  const original = Object.getOwnPropertyDescriptor(window, "localStorage")
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      throw new window.DOMException("blocked", "SecurityError")
    },
  })
  try {
    R.installAccent(window)
    R.setAccent("red")
    assert.equal(html.getAttribute("data-de-accent"), "red")
    assert.equal(R.currentAccent(), "red")
    window.dispatchEvent(new window.StorageEvent("storage", { key: "dezzi.appearance" }))
    assert.equal(R.currentAccent(), "red")
  } finally {
    Object.defineProperty(window, "localStorage", original ?? { configurable: true, value: undefined })
  }
})

await check("avatarCursor defaults to true, toggles cleanly, survives accent picks, and syncs over storage and desk messages without echo", () => {
  window.localStorage.clear()
  R.resetAppearanceForTest()
  R.desk.resetDeskAccentForTest()
  R.desk.resetDeskCursorForTest()
  R.installAccent(window)
  assert.equal(R.avatarCursorEnabled(), true)

  const seenCursor = []
  const offCursor = R.onAvatarCursorChange((value) => seenCursor.push(value))
  const deskSent = []
  const fakeParent = { postMessage: (message, target) => deskSent.push({ message, target }) }
  window.name = "dezzi-desk:1"
  frameIn(fakeParent)
  try {
    R.setAvatarCursor(false)
    assert.equal(R.avatarCursorEnabled(), false)
    assert.equal(stored(), JSON.stringify({ accent: "indigo", avatarCursor: false }))
    assert.deepEqual(deskSent.at(-1), { message: { type: "dezzi-desk:cursor", avatar: false }, target: DESK })

    // Changing accent keeps avatarCursor: false and posts dezzi-desk:accent.
    R.setAccent("green")
    assert.equal(stored(), JSON.stringify({ accent: "green", avatarCursor: false }))
    assert.deepEqual(deskSent.at(-1), { message: { type: "dezzi-desk:accent", accent: "green" }, target: DESK })

    // Receiving accent and cursor from the desk applies and stores without echoing back.
    const countBefore = deskSent.length
    deliver({ type: "dezzi-desk:accent", accent: "teal" }, { source: fakeParent })
    deliver({ type: "dezzi-desk:cursor", avatar: true }, { source: fakeParent })
    assert.equal(R.currentAccent(), "teal")
    assert.equal(R.avatarCursorEnabled(), true)
    assert.equal(stored(), JSON.stringify({ accent: "teal" }))
    assert.equal(deskSent.length, countBefore, "desk messages echoed back")

    // Another browser tab's storage event toggles cursor too.
    window.localStorage.setItem("dezzi.appearance", JSON.stringify({ accent: "teal", avatarCursor: false }))
    window.dispatchEvent(new window.StorageEvent("storage", { key: "dezzi.appearance" }))
    assert.equal(R.avatarCursorEnabled(), false)
    R.setAvatarCursor(true)
    assert.deepEqual(seenCursor, [false, true, false, true])

    // deskTheme shares dezzi.appearance without clobbering accent or avatarCursor.
    R.setDeskThemePref("dark", false)
    assert.equal(R.currentDeskTheme(), "dark")
    assert.equal(stored(), JSON.stringify({ accent: "teal", deskTheme: "dark" }))
    R.setAccent("red")
    assert.equal(R.currentDeskTheme(), "dark", "setAccent dropped deskTheme")
    assert.equal(stored(), JSON.stringify({ accent: "red", deskTheme: "dark" }))
    R.setAvatarCursor(false)
    assert.equal(stored(), JSON.stringify({ accent: "red", avatarCursor: false, deskTheme: "dark" }))
    R.setAvatarCursor(true)
    assert.equal(stored(), JSON.stringify({ accent: "red", deskTheme: "dark" }))
    assert.deepEqual(seenCursor, [false, true, false, true, false, true])
  } finally {
    offCursor()
    frameIn(null)
    window.localStorage.clear()
    R.resetAppearanceForTest()
    R.installAccent(window)
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
