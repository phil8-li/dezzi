#!/usr/bin/env node
/**
 * Real-browser check that a note and an edit name the file and line their
 * element is written at, and the component whose JSX wrote it.
 *
 *   DESIGNLAYER_E2E_DEPS=/path/to/node_modules node tools/source-locate-e2e.mjs
 *   ... --headed      # watch it
 *   ... --keep        # leave the temp host app on disk
 *   ... --out <dir>   # where the copied brief and the fiber probe are written (default .harness/source-locate-e2e)
 *
 * The host is the trap from the timing run: `InvoiceCard` writes the card's
 * body (`<div id="target">`) and passes it as a child into `CardFrame`, so the
 * nearest component above the element is `CardFrame` while the JSX is in
 * `src/Cards.jsx`. The tool makes one edit (the gap, in the Design tab) and one
 * typed note (notes mode, a click, a comment) on that element, presses Copy,
 * and checks the brief names `src/Cards.jsx` at the element's line, says it is
 * written in <InvoiceCard>, and never tells the agent to edit <CardFrame>.
 *
 * Harness as tools/design-panel-e2e.mjs: a throwaway Vite + React host in
 * os.tmpdir() (node_modules borrowed by symlink from DESIGNLAYER_E2E_DEPS, so
 * the React version is whatever that folder holds; the tool prints it), Vite
 * and `cli.mjs` on free ports, and the editor under a temporary HOME of its
 * own, so no running editor and no real state folder is touched.
 *
 * Not part of `npm test`: it needs a React + Vite toolchain, a Chromium from
 * the global Playwright, and free local ports.
 */

import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { chromium } from "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright/index.mjs"

const ROOT = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
const DEPS = process.env.DESIGNLAYER_E2E_DEPS
const args = process.argv.slice(2)
const headed = args.includes("--headed")
const keep = args.includes("--keep")
const OUT = path.resolve(args.includes("--out") ? args[args.indexOf("--out") + 1] : path.join(ROOT, ".harness", "source-locate-e2e"))
const READY_LINE = "[designlayer] Figma-style overlay ready"
const WAIT = 8000

const children = []
let browser = null
let tmpDir = null
let homeDir = null
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function run(cmd, argv, opts) {
  const child = spawn(cmd, argv, { ...opts, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  child.log = ""
  child.stdout.on("data", (d) => (child.log += d))
  child.stderr.on("data", (d) => (child.log += d))
  children.push(child)
  return child
}

async function cleanup() {
  await browser?.close().catch(() => {})
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode) continue
    try { process.kill(-child.pid, "SIGTERM") } catch {}
  }
  await sleep(400)
  if (homeDir) fs.rmSync(homeDir, { recursive: true, force: true })
  if (tmpDir && !keep) fs.rmSync(tmpDir, { recursive: true, force: true })
  else if (tmpDir) console.log(`kept host app at ${tmpDir}`)
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, async () => { await cleanup(); process.exit(130) })

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

async function waitHttp(url, child, label, timeout = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (child.exitCode !== null) throw new Error(`${label} exited early:\n${child.log}`)
    try {
      if ((await fetch(url)).ok) return
    } catch {}
    await sleep(250)
  }
  throw new Error(`${label} not answering ${url} after ${timeout}ms:\n${child.log}`)
}

/* ---------- the host app ---------- */

const SHELL = `export function CardFrame({ children }) {
  return (
    <section className="shell">
      <div className="shell-body">{children}</div>
    </section>
  )
}
`

const CARDS = `import { CardFrame } from "./Shell.jsx"
import { HEADING } from "./copy.js"

const CARD_PAD = "px-5"
const cn = (...parts) => parts.filter(Boolean).join(" ")

export function InvoiceCard({ items }) {
  return (
    <CardFrame>
      <h3 id="title" className="text-base">{HEADING}</h3>
      <div id="target" className={cn(CARD_PAD, "flex gap-2 pt-1 pb-2")}>
        {items.map((item) => (
          <span key={item} className="chip">{item}</span>
        ))}
      </div>
    </CardFrame>
  )
}
`

const APP = `import { InvoiceCard } from "./Cards.jsx"

export default function App() {
  return (
    <main className="page">
      <InvoiceCard items={["One", "Two"]} />
    </main>
  )
}
`

const CSS = `body { margin: 0; font-family: system-ui, sans-serif; background: #f6f7f9; }
.page { padding: 40px; }
.shell { background: #fff; border-radius: 16px; width: 420px; }
.shell-body { padding: 8px 0; }
.flex { display: flex; } .gap-2 { gap: 8px; } .px-5 { padding-left: 20px; padding-right: 20px; }
.pt-1 { padding-top: 4px; } .pb-2 { padding-bottom: 8px; }
.chip { padding: 4px 8px; background: #e9edf0; } .text-base { font-size: 16px; margin: 0 20px; }
`

function writeHost(dir, ports) {
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  write("package.json", JSON.stringify({
    name: "source-locate-e2e-host",
    private: true,
    type: "module",
    scripts: { dev: "vite" },
    dependencies: { react: "*", "react-dom": "*" },
    devDependencies: { vite: "*", "@vitejs/plugin-react": "*" },
  }, null, 2))
  write("vite.config.js", `import react from "@vitejs/plugin-react"
export default {
  plugins: [react()],
  cacheDir: ${JSON.stringify(path.join(dir, ".vite-cache"))},
  server: { host: "127.0.0.1" },
}
`)
  write("designlayer.config.mjs", `export default {
  ports: { proxy: ${ports.proxy}, ws: ${ports.ws}, mcp: ${ports.mcp} },
  host: { tailwind: true },
}
`)
  write("index.html", `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>source-locate e2e host</title></head>
  <body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body>
</html>
`)
  write("src/main.jsx", `import { createRoot } from "react-dom/client"
import App from "./App.jsx"
import "./app.css"
createRoot(document.getElementById("root")).render(<App />)
`)
  write("src/Shell.jsx", SHELL)
  write("src/Cards.jsx", CARDS)
  write("src/App.jsx", APP)
  write("src/copy.js", `export const HEADING = "Invoice summary"\n`)
  write("src/app.css", CSS)
  fs.symlinkSync(DEPS, path.join(dir, "node_modules"), "dir")
}

/* ---------- page helpers ---------- */

class Fail extends Error {}
const check = (cond, message) => { if (!cond) throw new Fail(message) }
const panel = "#de-tabpanel-design"

async function boxOf(page, id) {
  const box = await page.evaluate((target) => {
    const r = document.getElementById(target)?.getBoundingClientRect()
    return r ? { x: r.left + Math.min(6, r.width / 2), y: r.top + Math.min(6, r.height / 2) } : null
  }, id)
  check(box, `#${id} is not on the page`)
  return box
}

async function control(page, name) {
  const handle = await page.evaluateHandle(({ sel, source, flags }) => {
    const root = document.querySelector(sel)
    const all = [...(root?.querySelectorAll("button, input, select") ?? [])]
    const test = new RegExp(source, flags)
    return all.find((node) => test.test(node.getAttribute("aria-label") ?? "") && node.getClientRects().length > 0) ?? null
  }, { sel: panel, source: name.source, flags: name.flags })
  const node = handle.asElement()
  check(node, `no visible control named ${name} in the Design tab`)
  return node
}

/** What the page's React exposes on #target, so the report can say what each version gives. */
async function probeFiber(page) {
  return page.evaluate(() => {
    const el = document.getElementById("target")
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"))
    const fiber = key ? el[key] : null
    if (!fiber) return { fiber: false }
    const name = (t) => (t && (t.displayName || t.name)) || null
    const owners = []
    for (let o = fiber._debugOwner; o && owners.length < 6; o = o._debugOwner) owners.push(name(o.type) ?? o.name ?? "")
    const parents = []
    for (let p = fiber.return; p && parents.length < 6; p = p.return) if (p.type && typeof p.type !== "string") parents.push(name(p.type))
    const stack = fiber._debugStack?.stack
    return {
      fiber: true,
      fields: Object.keys(fiber).filter((k) => k.startsWith("_debug")),
      debugSource: fiber._debugSource ?? null,
      debugStackFrames: typeof stack === "string" ? stack.split("\n").slice(1, 3).map((l) => l.trim()) : null,
      owners,
      parents,
    }
  })
}

async function main() {
  check(DEPS && fs.existsSync(path.join(DEPS, "vite")), "set DESIGNLAYER_E2E_DEPS to a node_modules with vite, @vitejs/plugin-react, react, react-dom")
  const reactVersion = JSON.parse(fs.readFileSync(path.join(DEPS, "react", "package.json"), "utf8")).version
  console.log(`React ${reactVersion} from ${DEPS}`)
  fs.mkdirSync(OUT, { recursive: true })
  const ports = { app: await freePort(), proxy: await freePort(), ws: await freePort(), mcp: await freePort() }
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-locate-e2e-")))
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-locate-home-"))
  writeHost(tmpDir, ports)
  const targetLine = CARDS.split("\n").findIndex((line) => line.includes('id="target"')) + 1

  const env = { ...process.env, BROWSER: "none", HOME: homeDir }
  const vite = run(process.execPath,
    ["node_modules/vite/bin/vite.js", "--port", String(ports.app), "--strictPort", "--configLoader", "native"],
    { cwd: tmpDir, env })
  await waitHttp(`http://127.0.0.1:${ports.app}/`, vite, "vite")
  const cli = run(process.execPath,
    [path.join(ROOT, "cli.mjs"), String(ports.app),
      "--project-root", tmpDir, "--config", path.join(tmpDir, "designlayer.config.mjs"),
      "--proxy-port", String(ports.proxy), "--ws-port", String(ports.ws), "--no-open", "--no-start"],
    { cwd: tmpDir, env })
  const url = `http://127.0.0.1:${ports.proxy}/`
  await waitHttp(url, cli, "designlayer proxy")

  browser = await chromium.launch({ headless: !headed })
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage()
  page.setDefaultTimeout(WAIT)
  const logs = []
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`))
  const ready = page.waitForEvent("console", { predicate: (m) => m.text().includes(READY_LINE), timeout: 60000 })
  await page.goto(url)
  await ready
  await sleep(800)

  const fiber = await probeFiber(page)
  fs.writeFileSync(path.join(OUT, `fiber-react-${reactVersion}.json`), JSON.stringify({ reactVersion, ...fiber }, null, 2))
  console.log(`fiber: ${JSON.stringify(fiber)}`)

  // The edit: the gap of #target, in the Design tab.
  const target = await boxOf(page, "target")
  await page.mouse.click(target.x, target.y)
  await page.waitForFunction((sel) => document.querySelector(sel)?.querySelector(".de-section") !== null, panel)
  await sleep(200)
  const gap = await control(page, /gap between objects$/)
  await gap.click({ clickCount: 3 })
  await gap.fill("12")
  await page.keyboard.press("Enter")
  await sleep(300)
  await page.keyboard.press("Escape")

  // The typed note: notes mode, click the same element, type, Enter. The gap
  // field still has focus, where `c` would be typed rather than heard.
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press("c")
  await sleep(300)
  check(await page.evaluate(() => document.documentElement.outerHTML.includes("de-ann")), "notes mode did not start")
  // Its right end, clear of the edit's pin at its top-left corner and of the chips.
  const again = await page.evaluate(() => {
    const r = document.getElementById("target").getBoundingClientRect()
    return { x: r.right - 12, y: r.top + r.height / 2 }
  })
  await page.mouse.click(again.x, again.y)
  await page.waitForSelector(".de-ann-composer-text").catch(async (error) => {
    await page.screenshot({ path: path.join(OUT, "fail-composer.png") })
    throw error
  })
  await page.fill(".de-ann-composer-text", "Give this list more room at the bottom")
  await page.keyboard.press("Enter")
  await sleep(200)
  await page.keyboard.press("c")

  // The answers land after the gestures; give the locator its budget.
  await sleep(2500)
  await page.evaluate(() => {
    window.__copied = null
    navigator.clipboard.writeText = (text) => {
      window.__copied = text
      return Promise.resolve()
    }
  })
  await page.click("#de-tab-annotations")
  await sleep(300)
  await page.click(".de-ann-ctas button:has-text('Copy')")
  await sleep(300)
  const brief = await page.evaluate(() => window.__copied)
  check(typeof brief === "string", "Copy put nothing on the clipboard")
  const briefFile = path.join(OUT, `brief-react-${reactVersion}.md`)
  fs.writeFileSync(briefFile, brief)
  console.log(`\n--- copied brief (${path.relative(ROOT, briefFile)}) ---\n${brief}\n---`)

  const source = `**Source:** src/Cards.jsx:${targetLine}`
  const failures = []
  const expect = (cond, message) => { if (!cond) failures.push(message) }
  expect(brief.split(source).length - 1 === 2, `both items should carry "${source}"`)
  expect(brief.includes("written in <InvoiceCard>"), "the component line does not name the owner <InvoiceCard>")
  expect(brief.includes(`- Edit the JSX of <InvoiceCard> that renders this element, in \`src/Cards.jsx:${targetLine}`), "the edit's instruction does not name <InvoiceCard> and its file")
  expect(!/Edit the JSX[^\n]*<CardFrame>/.test(brief), "the brief tells the agent to edit <CardFrame>")
  expect(brief.includes("- Tailwind: replace `gap-2` with `gap-3`."), "the edit lacks the Tailwind class swap")
  const errors = logs.filter((l) => l.startsWith("error") || l.startsWith("pageerror"))
  if (errors.length) console.log(`console errors (${errors.length}):\n  ${errors.slice(0, 5).join("\n  ")}`)
  for (const failure of failures) console.log(`FAIL ${failure}`)
  console.log(failures.length ? `\n${failures.length} check(s) failed` : `\nok: React ${reactVersion}, both items name src/Cards.jsx:${targetLine} and <InvoiceCard>`)
  return failures.length ? 1 : 0
}

let code = 1
try {
  code = await main()
} catch (error) {
  console.log(error instanceof Fail ? `FAIL ${error.message}` : error.stack)
} finally {
  await cleanup()
}
process.exit(code)
