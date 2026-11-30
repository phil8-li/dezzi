#!/usr/bin/env node
/**
 * Real-browser check that a click on the canvas takes the keyboard back from
 * the editor's chrome, so the editor's keys act on the new selection.
 *
 *   DESIGNLAYER_E2E_DEPS=~/.cache/dl-e2e-deps/node_modules node tools/focus-e2e.mjs
 *   node tools/focus-e2e.mjs --only design-tab-delete
 *   node tools/focus-e2e.mjs --headed --keep
 *
 * The bug it guards: click a control in the chrome (the Design tab), click an
 * element on the canvas, press Delete, and nothing happened. The vendor's
 * guard cancels every `mousedown` aimed at the app while the editor owns
 * input, and focus moving is that event's default action, so focus stayed on
 * the tab button. The canvas then read the key as one pressed inside the
 * chrome and left it alone. jsdom moves no focus on a click, so only a real
 * browser shows this.
 *
 * ## Scenarios
 *
 *   design-tab-delete  click the Design tab, click #box, press Delete: #box is
 *                      marked deleted and a Changes row says so.
 *   field-delete       a Design tab field holds typed text (no Enter), click
 *                      #tile, press Backspace: the typed value is committed to
 *                      #box (blur commits a field) and #tile is deleted.
 *   toolbar-arrow      click a toolbar button, click #box, press ArrowRight
 *                      twice: #box previews a 2px translate.
 *   escape             click the Design tab, click #box, press Escape: the
 *                      selection is cleared.
 *   host-field         the app's own text field has focus: Backspace edits the
 *                      field and no element is deleted, also after a canvas
 *                      click elsewhere moved the selection.
 *   mac-app            the Mac-app rule ("Editor keys in the Mac app",
 *                      DESIGN.md): runs `tools/shortcut-e2e.mjs` against this
 *                      app for its desk scenarios.
 *
 * ## What it starts and never touches
 *
 * A small Vite + React app in a temp folder (node_modules borrowed from
 * DESIGNLAYER_E2E_DEPS, default `~/.cache/dl-e2e-deps/node_modules`) and a
 * DesignLayer editor on free ports under a HOME of its own. No running
 * editor, start screen or MCP endpoint is read or written. A failure leaves a
 * screenshot in `.harness/focus-e2e/` (gitignored).
 */

import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { chromium } from "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright/index.mjs"

const ROOT = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
const SHOTS = path.join(ROOT, ".harness", "focus-e2e")
const SCENARIOS = ["design-tab-delete", "field-delete", "toolbar-arrow", "escape", "host-field", "mac-app"]
const DESK_SCENARIOS = ["desk-open", "desk-tab-click", "desk-strip", "desk-field", "desk-tab-keys"]
const DELETED = "data-de-deleted"

const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
const only = option("--only")
const headed = args.includes("--headed")
const keep = args.includes("--keep")
// Read before anything moves HOME: the cache is under the real one.
const DEPS = process.env.DESIGNLAYER_E2E_DEPS || path.join(os.homedir(), ".cache", "dl-e2e-deps", "node_modules")

if (only && !SCENARIOS.includes(only)) {
  console.error(`unknown scenario "${only}"; one of ${SCENARIOS.join(", ")}`)
  process.exit(2)
}

/* ---------- processes ---------- */

const children = []
let tmpDir = null
let browser = null

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function spawnLogged(command, argv, options) {
  const child = spawn(command, argv, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  child.log = ""
  child.stdout.on("data", (chunk) => (child.log += chunk))
  child.stderr.on("data", (chunk) => (child.log += chunk))
  children.push(child)
  return child
}

async function waitHttp(url, child, label, timeout = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (child.exitCode !== null) throw new Error(`${label} exited early:\n${child.log.slice(-2000)}`)
    const ok = await new Promise((resolve) => {
      http.get(url, (res) => (res.resume(), resolve(res.statusCode < 500))).on("error", () => resolve(false))
    })
    if (ok) return
    await sleep(200)
  }
  throw new Error(`${label} did not answer at ${url} within ${timeout}ms:\n${child.log.slice(-2000)}`)
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode) return
  const gone = new Promise((resolve) => child.once("exit", resolve))
  try { process.kill(-child.pid, "SIGTERM") } catch {}
  await Promise.race([gone, sleep(3000)])
  if (child.exitCode === null && !child.signalCode) {
    try { process.kill(-child.pid, "SIGKILL") } catch {}
    await Promise.race([gone, sleep(1000)])
  }
}

async function cleanup() {
  await browser?.close().catch(() => {})
  for (const child of children) await stopChild(child)
  if (tmpDir && !keep) fs.rmSync(tmpDir, { recursive: true, force: true })
  else if (tmpDir) console.log(`kept ${tmpDir}`)
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => { await cleanup(); process.exit(130) })
}

/* ---------- the app under the editor ---------- */

const APP = `export default function App() {
  return (
    <main className="page">
      <section id="card" className="card">
        <h2 id="title">Pro plan</h2>
        <label className="field">Name <input id="host-field" defaultValue="hello" /></label>
      </section>
      <div id="box" className="box rounded-xl bg-blue"></div>
      <div id="tile" className="box rounded-lg bg-white"></div>
    </main>
  )
}
`

const CSS = `body { margin: 0; font-family: system-ui, sans-serif; background: #f6f7f9; }
.page { padding: 40px; display: grid; gap: 24px; justify-items: start; }
.card { display: grid; gap: 8px; width: 320px; padding: 16px; background: #fff; }
.field { display: grid; gap: 4px; font-size: 14px; }
.rounded-xl { border-radius: 12px; } .rounded-lg { border-radius: 8px; }
.bg-white { background: #ffffff; } .bg-blue { background: #4a5df9; }
.box { width: 160px; height: 96px; }
h2 { margin: 0; }
`

function writeHost(dir) {
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  write("package.json", JSON.stringify({
    name: "focus-e2e-host",
    private: true,
    type: "module",
    scripts: { dev: "vite" },
    dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
    devDependencies: { vite: "^8.0.0", "@vitejs/plugin-react": "^6.0.0" },
  }, null, 2))
  write("vite.config.js", `import react from "@vitejs/plugin-react"
export default {
  plugins: [react()],
  cacheDir: ${JSON.stringify(path.join(dir, ".vite-cache"))},
  server: { host: "127.0.0.1" },
}
`)
  write("index.html", `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>focus e2e host</title></head>
  <body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body>
</html>
`)
  write("src/main.jsx", `import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import App from "./App.jsx"
import "./app.css"
createRoot(document.getElementById("root")).render(<StrictMode><App /></StrictMode>)
`)
  write("src/App.jsx", APP)
  write("src/app.css", CSS)
  fs.symlinkSync(DEPS, path.join(dir, "node_modules"), "dir")
}

async function startVite(dir, home) {
  const port = await freePort()
  const child = spawnLogged(process.execPath, ["node_modules/vite/bin/vite.js", "--port", String(port), "--strictPort", "--configLoader", "native"], {
    cwd: dir,
    env: { ...process.env, HOME: home, BROWSER: "none" },
  })
  await waitHttp(`http://127.0.0.1:${port}/`, child, "vite")
  return { port, child }
}

async function startEditor(dir, app, home) {
  const ports = { proxy: await freePort(), ws: await freePort(), mcp: await freePort() }
  const config = path.join(dir, "designlayer.config.mjs")
  fs.writeFileSync(config, `export default {
  projectRoot: ${JSON.stringify(dir)},
  host: { tailwind: true },
  app: { port: ${app.port}, open: false },
  ports: { proxy: ${ports.proxy}, ws: ${ports.ws}, mcp: ${ports.mcp} },
}
`)
  const child = spawnLogged(process.execPath, [path.join(ROOT, "cli.mjs"), "--config", config, "--project-root", dir, "--no-start", "--no-open", String(app.port)], {
    cwd: dir,
    env: { ...process.env, HOME: home, DESIGNLAYER_DESK_LABEL: "", DESIGNLAYER_CHOOSER_URL: "", DESIGNLAYER_MCP_TOKEN: "" },
  })
  await waitHttp(`http://127.0.0.1:${ports.proxy}/`, child, "designlayer proxy")
  return { url: `http://localhost:${ports.proxy}/`, child }
}

/* ---------- reading and driving the page ---------- */

class Fail extends Error {}
const check = (condition, message) => { if (!condition) throw new Fail(message) }

async function until(read, test, label, timeout = 8000) {
  const start = Date.now()
  for (;;) {
    const value = await read()
    if (test(value)) return value
    if (Date.now() - start > timeout) throw new Fail(`${label} (last: ${JSON.stringify(value).slice(0, 400)})`)
    await sleep(100)
  }
}

/** Where the keyboard is, said the way a failure message needs it. */
const focusOf = (page) =>
  page.evaluate(() => {
    const node = document.activeElement
    if (!node || node === document.body) return "body"
    const label = node.getAttribute("aria-label") || node.id || node.className || ""
    return `${node.tagName.toLowerCase()}${label ? ` (${String(label).slice(0, 60)})` : ""}${node.closest("[data-designlayer]") ? " in the chrome" : ""}`
  })

const attr = (page, id, name) => page.evaluate(([target, key]) => document.getElementById(target)?.getAttribute(key) ?? null, [id, name])

const styleOf = (page, id, property) =>
  page.evaluate(([target, name]) => {
    const node = document.getElementById(target)
    return node ? { computed: getComputedStyle(node).getPropertyValue(name), inline: node.style.getPropertyValue(name) } : null
  }, [id, property])

const selected = (page) =>
  page.evaluate(() => [...document.querySelectorAll("#de-tabpanel-design .de-section")].length > 0)

/** A real pointer click on an app element, as a designer makes one. */
async function clickCanvas(page, id) {
  const box = await page.evaluate((target) => {
    const node = document.getElementById(target)
    if (!node) return null
    const r = node.getBoundingClientRect()
    return { x: r.left + Math.min(12, r.width / 2), y: r.top + Math.min(12, r.height / 2) }
  }, id)
  check(box, `#${id} is not on the page`)
  await page.mouse.click(box.x, box.y)
  await sleep(250)
}

async function selectApp(page, id) {
  await page.click("#de-tab-design")
  await clickCanvas(page, id)
  await page
    .waitForFunction(() => document.querySelector("#de-tabpanel-design")?.querySelector(".de-section") !== null, null, { timeout: 8000 })
    .catch(() => { throw new Fail(`selecting #${id} did not fill the Design tab`) })
  await sleep(150)
}

async function editRows(page) {
  await page.click("#de-tab-annotations")
  await sleep(200)
  return page.evaluate(() => [...document.querySelectorAll(".de-ann-item--edit .de-ann-item-line")].map((line) => line.textContent.trim()))
}

/* ---------- scenarios ---------- */

const results = []

async function run(name, body) {
  if (only && only !== name) return
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const started = Date.now()
  try {
    const detail = await body(page)
    results.push({ name, ok: true })
    console.log(`  ok   ${name}  (${((Date.now() - started) / 1000).toFixed(1)} s${detail ? `; ${detail}` : ""})`)
  } catch (error) {
    fs.mkdirSync(SHOTS, { recursive: true })
    const shot = path.join(SHOTS, `${name}.png`)
    await page.screenshot({ path: shot }).catch(() => {})
    results.push({ name, ok: false })
    console.log(`  FAIL ${name}\n       ${error instanceof Fail ? error.message : error.stack}\n       screenshot: ${shot}`)
  } finally {
    await context.close()
  }
}

async function main() {
  check(fs.existsSync(path.join(DEPS, "vite")), `no vite under ${DEPS}; set DESIGNLAYER_E2E_DEPS to a node_modules with vite, @vitejs/plugin-react, react, react-dom`)
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-focus-e2e-")))
  const home = path.join(tmpDir, "home")
  const dir = path.join(tmpDir, "app")
  fs.mkdirSync(home, { recursive: true })
  writeHost(dir)
  browser = await chromium.launch({ headless: !headed })
  const app = await startVite(dir, home)
  const editor = await startEditor(dir, app, home)
  console.log(`\nDesignLayer focus  (editor ${editor.url}; app ${app.port})`)

  async function open(page) {
    await page.goto(editor.url)
    await page.waitForFunction(() => window.__designlayer?.boot === "attached", null, { timeout: 60000 })
    await page.waitForSelector("#box", { timeout: 15000 })
    await sleep(500)
  }

  await run("design-tab-delete", async (page) => {
    await open(page)
    // Whether the press on the app was cancelled: the cause this guards.
    await page.evaluate(() => {
      // On the event itself, read after the whole dispatch: a guard may also
      // stop the event before any later listener could look.
      window.__focusE2ePresses = []
      window.addEventListener("pointerdown", (event) => {
        if (event.target.closest?.("[data-designlayer]")) return
        const press = { pointerdown: false, mousedown: null }
        window.__focusE2ePresses.push(press)
        window.addEventListener("mousedown", (mouse) => {
          setTimeout(() => { press.mousedown = mouse.defaultPrevented })
        }, { capture: true, once: true })
        setTimeout(() => { press.pointerdown = event.defaultPrevented })
      }, true)
    })
    await selectApp(page, "box")
    const focus = await focusOf(page)
    const prevented = JSON.stringify(await page.evaluate(() => window.__focusE2ePresses.at(-1) ?? null))
    await page.keyboard.press("Delete")
    await until(() => attr(page, "box", DELETED), (value) => value !== null, `Delete did not delete #box (focus was on ${focus}; canvas mousedown cancelled: ${prevented})`)
    const lines = await editRows(page)
    check(lines.length === 1, `the Changes tab lists ${lines.length} edit rows, not 1: ${JSON.stringify(lines)}`)
    return `canvas mousedown cancelled: ${prevented}; focus after the canvas click: ${focus}; row: "${lines[0]}"`
  })

  await run("field-delete", async (page) => {
    await open(page)
    await selectApp(page, "box")
    const field = page.locator('#de-tabpanel-design input[aria-label="Corner radius"]').first()
    await field.click({ clickCount: 3 })
    await page.keyboard.type("20")
    await clickCanvas(page, "tile")
    const focus = await focusOf(page)
    await page.keyboard.press("Backspace")
    await until(() => attr(page, "tile", DELETED), (value) => value !== null, `Backspace did not delete #tile (focus was on ${focus})`)
    const radius = await styleOf(page, "box", "border-radius")
    check(radius.computed === "20px", `the typed radius was lost: #box gives ${radius.computed}`)
    check((await attr(page, "box", DELETED)) === null, "#box was deleted too")
    return `focus after the canvas click: ${focus}; #box radius ${radius.computed}`
  })

  await run("toolbar-arrow", async (page) => {
    await open(page)
    await page.click("#de-tab-design")
    await page.locator('[data-designlayer] button[aria-label^="Switch to"]').first().click()
    await clickCanvas(page, "box")
    check(await selected(page), "the canvas click did not select #box")
    const focus = await focusOf(page)
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("ArrowRight")
    const moved = await until(() => styleOf(page, "box", "transform"), (now) => /translate\(2px|matrix\(1, 0, 0, 1, 2, 0\)/.test(`${now.inline} ${now.computed}`), `ArrowRight did not nudge #box (focus was on ${focus})`)
    return `focus after the canvas click: ${focus}; transform ${moved.inline || moved.computed}`
  })

  await run("escape", async (page) => {
    await open(page)
    await selectApp(page, "box")
    const focus = await focusOf(page)
    await page.keyboard.press("Escape")
    await until(() => selected(page), (value) => value === false, `Escape did not clear the selection (focus was on ${focus})`)
    return `focus after the canvas click: ${focus}`
  })

  await run("host-field", async (page) => {
    await open(page)
    // The editor stands down for the app's own field only in interactive
    // mode; with the editor owning input a click selects. So the field is
    // focused the way an app focuses one (script, or a Tab from the page).
    await selectApp(page, "box")
    await page.evaluate(() => {
      const input = document.getElementById("host-field")
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    })
    await page.keyboard.press("Backspace")
    const value = await page.evaluate(() => document.getElementById("host-field").value)
    check(value === "hell", `Backspace in the app's field gave "${value}", not "hell"`)
    const deleted = await page.evaluate((name) => document.querySelectorAll(`[${name}]`).length, DELETED)
    check(deleted === 0, `Backspace in the app's field deleted ${deleted} element(s)`)
    return `field reads "${value}", nothing deleted`
  })

  await run("mac-app", async () => {
    const failures = []
    for (const scenario of DESK_SCENARIOS) {
      const child = spawnLogged(process.execPath, [path.join(ROOT, "tools", "shortcut-e2e.mjs"), "--app", String(app.port), "--root", dir, "--only", scenario], {
        cwd: ROOT,
        env: { ...process.env },
      })
      const code = await new Promise((resolve) => child.once("exit", resolve))
      if (code !== 0) failures.push(`${scenario} (exit ${code}):\n${child.log.slice(-1200)}`)
    }
    check(!failures.length, `tools/shortcut-e2e.mjs failed:\n${failures.join("\n")}`)
    return `shortcut-e2e ${DESK_SCENARIOS.join(", ")} passed`
  })

  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`)
  return failed.length
}

let exitCode = 1
try {
  exitCode = (await main()) > 0 ? 1 : 0
} catch (error) {
  console.error(error)
} finally {
  if (keep) {
    console.log("\nKept running — Ctrl-C to stop.")
    await new Promise(() => {})
  }
  await cleanup()
}
process.exit(exitCode)
