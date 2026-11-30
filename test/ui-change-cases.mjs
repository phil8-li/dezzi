/**
 * End-to-end UI-change cases for DesignLayer.
 *
 * Level 1 checks the CSS -> Tailwind translation in isolation. Levels 4 and 5
 * check a running editor's route guards and its engine socket's handshake
 * guard; run them while `node cli.mjs --dev` is up. (Levels 2 and 3 drove the
 * vendor's source-write protocol; the launcher refuses it now, which
 * test/siblings-cases.mjs pins, so they are gone and the numbering is kept.)
 *
 * Ports are read from the running launcher's `endpoint.json`, never assumed:
 * the vendor abandons 3456/3457 the moment either is busy, and a hardcoded port
 * turns every level below 1 into a silent skip.
 *
 * Usage: node designlayer/test/ui-change-cases.mjs [--offline] [--config <path>]
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { WebSocket } from "ws"

import { loadConfig } from "../config.mjs"

import { PACKAGE_DIR } from "./host.mjs"

const OFFLINE = process.argv.includes("--offline")

const configFlag = process.argv.indexOf("--config")
const config = await loadConfig(
  configFlag === -1 ? {} : { configPath: process.argv[configFlag + 1] }
)

/** Ports the launcher actually bound, falling back to the vendor's defaults. */
function endpoint() {
  try {
    return JSON.parse(fs.readFileSync(config.endpointFile, "utf8"))
  } catch {
    return {
      wsUrl: "ws://127.0.0.1:3457",
      apiBase: `http://127.0.0.1:3456${config.apiPrefix}`,
    }
  }
}

const ENDPOINT = endpoint()
const WS_URL = ENDPOINT.wsUrl
const API = ENDPOINT.apiBase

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

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

// ── Level 1: translation ───────────────────────────────────────────────────

async function translationCases() {
  console.log("\nLevel 1 — CSS to Tailwind translation")

  // The translation table is TypeScript. esbuild is already the bundler for
  // this package, so reuse it to load the real module rather than testing a
  // copy that could drift.
  const { build } = await import("esbuild")
  const bundled = await build({
    entryPoints: [path.join(PACKAGE_DIR, "src/core/tailwind.ts")],
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  })
  const { toClassUpdate, propertyForClass } = await import(
    `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
  )

  check("px on the spacing scale becomes a token", () => {
    assert.deepEqual(toClassUpdate("padding-left", "16px").tailwindToken, "4")
  })
  check("off-scale px becomes an arbitrary value", () => {
    const update = toClassUpdate("padding-left", "13px")
    assert.equal(update.tailwindToken, null)
    assert.equal(update.value, "13px")
  })
  check("padding side declares its shorthand parents", () => {
    assert.deepEqual(toClassUpdate("padding-left", "16px").relatedPrefixes, ["p", "px"])
  })
  check("display maps to a standalone keyword class", () => {
    const update = toClassUpdate("display", "flex")
    assert.equal(update.standalone, true)
    assert.equal(update.tailwindToken, "flex")
  })
  check("display pattern cannot match flex-direction classes", () => {
    const update = toClassUpdate("display", "flex")
    assert.equal(new RegExp(update.classPattern).test("flex-col"), false)
    assert.equal(new RegExp(update.classPattern).test("flex"), true)
  })
  check("font-size and color do not share a match pattern", () => {
    const size = new RegExp(toClassUpdate("font-size", "14px").classPattern)
    const color = new RegExp(toClassUpdate("color", "#ff0000").classPattern)
    assert.equal(size.test("text-red-500"), false)
    assert.equal(color.test("text-lg"), false)
    assert.equal(size.test("text-lg"), true)
    assert.equal(color.test("text-red-500"), true)
  })
  check("arbitrary values have spaces replaced with underscores", () => {
    assert.equal(
      toClassUpdate("box-shadow", "0 1px 2px rgba(0,0,0,.1)").value,
      "0_1px_2px_rgba(0,0,0,.1)"
    )
  })
  check("unknown properties are refused rather than guessed", () => {
    assert.equal(toClassUpdate("clip-path", "circle(50%)"), null)
  })
  check("the Figma panel's new controls reach source", () => {
    assert.equal(toClassUpdate("overflow", "hidden").tailwindToken, "overflow-hidden")
    assert.equal(toClassUpdate("visibility", "hidden").tailwindToken, "invisible")
    assert.equal(toClassUpdate("mix-blend-mode", "multiply").tailwindToken, "mix-blend-multiply")
    assert.equal(toClassUpdate("text-transform", "uppercase").tailwindToken, "uppercase")
    assert.equal(toClassUpdate("text-decoration-line", "line-through").tailwindToken, "line-through")
    assert.equal(toClassUpdate("white-space", "nowrap").tailwindToken, "whitespace-nowrap")
    const turn = toClassUpdate("rotate", "45deg")
    assert.equal(turn.tailwindPrefix, "rotate")
    assert.equal(turn.value, "45deg")
    assert.equal(new RegExp(turn.classPattern).test("rotate-[12deg]"), true)
    const flip = toClassUpdate("scale", "-1 1")
    assert.equal(flip.tailwindToken, "[scale:-1_1]")
    assert.equal(new RegExp(flip.classPattern).test("[scale:1_-1]"), true)
    assert.equal(toClassUpdate("grid-template-columns", "repeat(3, minmax(0, 1fr))").tailwindToken, "grid-cols-3")
    assert.equal(toClassUpdate("grid-template-rows", "40px auto").tailwindToken, "grid-rows-[40px_auto]")
    const top = toClassUpdate("border-top-width", "2px")
    assert.equal(top.tailwindPrefix, "border-t")
    assert.equal(new RegExp(top.classPattern).test("border-t-red-500"), false)
  })
  check("a resize's flex companions reach source as Tailwind's own classes", () => {
    // `core/sizing.ts` writes these beside a length on a flex line's main axis.
    assert.equal(toClassUpdate("flex", "none").tailwindToken, "flex-none")
    assert.equal(new RegExp(toClassUpdate("flex", "none").classPattern).test("flex-1"), true)
    assert.equal(toClassUpdate("flex", "1 1 0%").tailwindToken, "flex-1")
    // Fill lets a fixed width go as Tailwind's own class, not `w-[auto]`.
    assert.equal(toClassUpdate("width", "auto").tailwindToken, "auto")
    const shrink = toClassUpdate("flex-shrink", "0")
    assert.equal(shrink.tailwindToken, "shrink-0")
    // The v2 spelling a v3 project may still carry is replaced, not doubled.
    assert.equal(new RegExp(shrink.classPattern).test("flex-shrink"), true)
    assert.equal(new RegExp(shrink.classPattern).test("shrink-0"), true)
    assert.equal(propertyForClass("shrink-0"), "flex-shrink")
  })
  check("a text style's italic and axes reach source rather than staying preview only", () => {
    assert.equal(toClassUpdate("font-style", "italic").tailwindToken, "italic")
    assert.equal(toClassUpdate("font-style", "normal").tailwindToken, "not-italic")
    const axes = toClassUpdate("font-variation-settings", '"wdth" 92, "wght" 400')
    assert.equal(axes.standalone, true)
    assert.equal(axes.tailwindToken, "[font-variation-settings:'wdth'_92,_'wght'_400]")
    // A later pick replaces the earlier one rather than stacking beside it.
    assert.equal(new RegExp(axes.classPattern).test("[font-variation-settings:normal]"), true)
  })
  check("an arbitrary value never carries a double quote into className", () => {
    assert.equal(toClassUpdate("font-family", '"Kit Mono", monospace').value, "'Kit_Mono',_monospace")
  })
  check("transitions map to Tailwind's names", () => {
    const cls = (property, value) => {
      const update = toClassUpdate(property, value)
      return update.tailwindToken && update.standalone ? update.tailwindToken
        : update.tailwindToken ? `${update.tailwindPrefix}-${update.tailwindToken}` : `${update.tailwindPrefix}-[${update.value}]`
    }
    assert.equal(cls("transition-property", "all"), "transition")
    assert.equal(cls("transition-property", "opacity"), "transition-opacity")
    assert.equal(cls("transition-property", "box-shadow"), "transition-shadow")
    assert.equal(cls("transition-property", "transform, translate, scale, rotate"), "transition-transform")
    assert.equal(cls("transition-property", "color, background-color, border-color, outline-color, text-decoration-color, fill, stroke"), "transition-colors")
    assert.equal(cls("transition-property", "none"), "transition-none")
    assert.equal(cls("transition-timing-function", "linear"), "ease-linear")
    assert.equal(cls("transition-timing-function", "cubic-bezier(0, 0, 0.2, 1)"), "ease-out")
    assert.equal(cls("transition-timing-function", "cubic-bezier(0.4, 0, 1, 1)"), "ease-in")
    assert.equal(cls("transition-timing-function", "cubic-bezier(0.4, 0, 0.2, 1)"), "ease-in-out")
    // A motion token's duration lands by name when Tailwind's scale has it.
    assert.equal(cls("transition-duration", "200ms"), "duration-200")
    assert.equal(cls("transition-duration", "0.3s"), "duration-300")
    assert.equal(cls("transition-duration", "240ms"), "duration-[240ms]")
    // A re-pick replaces the old class, `transition-all` included.
    assert.ok(new RegExp(toClassUpdate("transition-property", "opacity").classPattern).test("transition-all"))
    assert.equal(propertyForClass("transition-all"), "transition-property")
    assert.equal(propertyForClass("hover:ease-out"), "transition-timing-function")
  })
}

// ── Level 4: server route guards ───────────────────────────────────────────

/**
 * These routes write project files on behalf of whatever the page sends, so
 * their refusals are the security boundary — worth asserting, not assuming.
 */
async function serverGuardCases() {
  console.log("\nLevel 4 — server route guards")

  const reachable = await fetch(`${API}/options`)
    .then((response) => response.ok)
    .catch(() => false)
  if (!reachable) {
    console.log(`  skip (proxy not serving ${API} — start \`node cli.mjs --dev\`)`)
    return
  }

  await checkAsync("option keys outside the allowed shape are refused", async () => {
    const response = await fetch(`${API}/options/${encodeURIComponent("../../etc/hosts")}`, {
      method: "DELETE",
    })
    assert.equal(response.status, 400)
  })

  await checkAsync("a __proto__ option key cannot reach the prototype", async () => {
    const key = "__proto__"
    const put = await fetch(`${API}/options/${key}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "polluted", options: [] }),
    })
    assert.equal(put.status, 200)

    const sets = await (await fetch(`${API}/options`)).json()
    // The key must land as ordinary data, and no unrelated key may inherit it.
    assert.equal(sets[key]?.label, "polluted")
    assert.equal({}.label, undefined, "Object.prototype was polluted")
    assert.equal(sets.someOtherKey, undefined)

    await fetch(`${API}/options/${key}`, { method: "DELETE" })
  })

  await checkAsync("naming a sensitive file at the agent route is inert", async () => {
    /*
     * This used to be "the agent refuses a non-source file", and it branched on
     * `ANTHROPIC_API_KEY`: with a key set the route read the named file, so an
     * extension gate had to stop it at `.env.local`; without one it fell
     * through to the handoff. The route reads no file at all now — the only
     * transport writes a brief — so the gate has nothing to refuse and the
     * branch would have failed for anyone who happens to export that variable.
     *
     * The claim worth keeping is stronger than the one it replaces: a path
     * named by the browser is a label the record repeats, never something the
     * server opens.
     */
    const response = await fetch(`${API}/agent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "read this",
        selection: { tagName: "div", source: { filePath: ".env.local", lineNumber: 1 } },
      }),
    })
    const result = await response.json()

    const stateRelative = path.relative(config.projectRoot, config.stateDir)
    assert.equal(result.handoffPath?.startsWith(stateRelative), true)
    assert.equal(result.filesChanged, undefined, "the route edited something")
    // That the file's CONTENTS never reach the record is checked hermetically
    // in mcp-handoff-cases, which owns a temp project root and can plant a
    // secret in it; this level talks to whichever server is already up.
  })

  await checkAsync("an unknown route 404s instead of falling through to the app", async () => {
    const response = await fetch(`${API}/nope`)
    assert.equal(response.status, 404)
  })

  await checkAsync("a cross-origin request cannot reach the routes", async () => {
    const response = await fetch(`${API}/options`, {
      headers: { origin: "https://evil.example" },
    })
    assert.equal(response.status, 403)
  })

  // `Origin: null` is what a sandboxed iframe, a data:/blob: document, and a
  // cross-origin redirect all send. It used to be treated as "no origin", which
  // handed those exact contexts a preflight-free path to routes that write
  // project files.
  await checkAsync("an opaque `Origin: null` is refused, not treated as absent", async () => {
    const response = await fetch(`${API}/options`, { headers: { origin: "null" } })
    assert.equal(response.status, 403)
  })

  await checkAsync("a loopback origin is still allowed", async () => {
    const response = await fetch(`${API}/options`, {
      headers: { origin: `http://localhost:${new URL(API).port}` },
    })
    assert.equal(response.status, 200)
  })
}

/**
 * The WebSocket reads project files for the page (`getSiblings`, `fileStat`).
 * Browsers do not apply the same-origin policy to WebSockets, so without an
 * origin check at the handshake any page in any tab could open this socket and
 * read the project. Binding to loopback is not a defence: the victim's own
 * browser is on loopback. (Its write verbs are refused for every client.)
 */
async function socketOriginCases() {
  console.log("\nLevel 5 — WebSocket handshake guard")

  const handshake = (origin) =>
    new Promise((resolve) => {
      const socket = new WebSocket(WS_URL, origin === null ? {} : { origin })
      const done = (result) => {
        socket.removeAllListeners()
        try {
          socket.close()
        } catch {
          // Already closed by the rejection; nothing to unwind.
        }
        resolve(result)
      }
      socket.on("open", () => done("open"))
      socket.on("error", () => done("rejected"))
      setTimeout(() => done("timeout"), 3000)
    })

  if ((await handshake(null)) !== "open") {
    console.log("  skip (engine socket not reachable — start `node cli.mjs --dev`)")
    return
  }

  await checkAsync("a hostile origin cannot complete the handshake", async () => {
    assert.equal(await handshake("https://evil.example"), "rejected")
  })

  await checkAsync("an opaque `null` origin cannot complete the handshake", async () => {
    assert.equal(await handshake("null"), "rejected")
  })

  await checkAsync("the editor's own page origin still connects", async () => {
    assert.equal(await handshake(`http://localhost:${new URL(API).port}`), "open")
  })
}

// ── run ────────────────────────────────────────────────────────────────────

console.log(`Config: ${config.configPath ?? "defaults"}`)
console.log(`Engine: ${WS_URL} — API: ${API}`)

await translationCases()

if (OFFLINE) console.log("\nLevels 4–5 skipped — --offline")

if (!OFFLINE) await serverGuardCases()
// The vendor serves one client at a time, so probing the handshake displaces
// the editor's own socket: run this against an editor with no page open.
if (!OFFLINE) await socketOriginCases()

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
