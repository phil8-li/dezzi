#!/usr/bin/env node
/**
 * Pictures of the Mac app's window (the desk page) for the app chores: a
 * tab's menu with Archive app, the toast with its Undo, an archived app's tab
 * with its Restore, and, when Home has it, Rename app… in a Home row's menu.
 *
 * Nothing here touches the Mac app or its folder. Everything runs in this
 * process under a temporary HOME: a real start screen on a free port (its scan
 * pointed at page servers this tool starts), a desk on another free port with
 * its own folder and that start screen as its startScreenPort (its supervisor
 * finds it answering and starts none), and stand-in editors published in the
 * temporary registry, each a page server on a proxy port of its own. The
 * window is the desk page in Playwright's Chromium at the window size
 * 1280×860, without Chrome's title-bar overlay, so the strip is a top bar.
 *
 * It also checks what the pictures rely on, and prints it: the tab's app key
 * agrees with the start screen's for an editor registered under a symlinked
 * folder; Archive reaches the start screen and closes the tab; Undo puts the
 * tab back on its page; the toast's gaps by ink are 16/16/16.
 *
 * Usage: node tools/desk-shots.mjs [--out <dir>]
 * Writes PNGs and checks.json to .harness/desk/ by default. Needs Playwright
 * (found the way tools/start-screen-shots.mjs finds it) with its Chromium.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseColor, ratio } from "./contrast.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const outArg = process.argv.indexOf("--out")
const OUT = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(ROOT, ".harness", "desk"))

function loadPlaywright() {
  const tries = [path.join(ROOT, "package.json")]
  let globalRoot = null
  try {
    globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim()
  } catch {
    /* npm may not be on PATH */
  }
  for (const root of [globalRoot, "/opt/homebrew/lib/node_modules", "/usr/local/lib/node_modules"]) {
    if (!root) continue
    tries.push(path.join(root, "@playwright", "mcp", "cli.js"), path.join(root, "playwright", "index.js"))
  }
  for (const anchor of tries) {
    try {
      return createRequire(anchor)("playwright")
    } catch {
      /* the next one */
    }
  }
  return null
}

const pw = loadPlaywright()
if (!pw) {
  console.error("Playwright was not found. Install it (npm i -g playwright && npx playwright install chromium) and run this again.")
  process.exit(1)
}

// Chromium is found under the real HOME, so it is launched before HOME moves.
const browser = await pw.chromium.launch()

// Not realpath'd on purpose: on macOS the temp folder is reached through a
// symlink (/var -> /private/var), which is how a terminal-started editor can
// register a folder under another spelling than the start screen's key.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-desk-shots-"))
process.env.HOME = HOME
const PROJECTS = path.join(HOME, "Projects")
const DESK_STATE = path.join(HOME, "Library", "Application Support", "DesignLayer")
fs.mkdirSync(DESK_STATE, { recursive: true })

function project(name) {
  const dir = path.join(PROJECTS, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, private: true, dependencies: { react: "19.0.0", vite: "6.0.0" }, scripts: { dev: "vite" } }))
  return dir
}

const servers = []
/** A page server standing in for an app or its editor: a plain page that reads as one. */
function pageServer(title, accent) {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" })
    response.end(`<!doctype html><title>${title}</title>
<body style="margin:0;font:14px/1.5 -apple-system,system-ui,sans-serif;background:#f6f6f4;color:#1d1d1f">
<header style="height:56px;display:flex;align-items:center;gap:12px;padding:0 24px;background:#fff;border-bottom:1px solid #e5e5e5">
<span style="width:20px;height:20px;border-radius:6px;background:${accent}"></span><b>${title}</b></header>
<main style="max-width:720px;margin:48px auto;padding:0 24px"><h1 style="font-size:28px;margin:0 0 12px">${title}</h1>
<p style="color:#555">A prototype served on this Mac.</p>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:32px">
<div style="height:120px;border-radius:12px;background:#fff;border:1px solid #e5e5e5"></div>
<div style="height:120px;border-radius:12px;background:#fff;border:1px solid #e5e5e5"></div>
<div style="height:120px;border-radius:12px;background:#fff;border:1px solid #e5e5e5"></div></div></main></body>`)
  })
  servers.push(server)
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))
}

const { publishEditor } = await import("../runtime/editor-registry.mjs")
const { archivePrototype, listPrototypes, rememberPrototype } = await import("../runtime/prototypes.mjs")

// Two running apps with editors, and one archived app whose tab outlived it.
const apps = [
  { name: "checkout-redesign", title: "Checkout", accent: "#0c8ce9", page: "/cart" },
  { name: "agent-studio", title: "Agent Studio", accent: "#8e5cf7", page: "/" },
]
const rows = []
for (const app of apps) {
  app.dir = project(app.name)
  app.appPort = await pageServer(app.title, app.accent)
  app.proxyPort = await pageServer(app.title, app.accent)
  // The folder as given, as an editor started in a terminal registers it.
  publishEditor({ proxyPort: app.proxyPort, url: `http://localhost:${app.proxyPort}`, appUrl: `http://127.0.0.1:${app.appPort}`, appPort: app.appPort, projectRoot: app.dir, packageName: app.name })
  app.tabApp = `${app.dir}|${app.appPort}`
  rows.push({ port: app.appPort, url: `http://127.0.0.1:${app.appPort}`, title: app.title, projectRoot: fs.realpathSync(app.dir), packageName: app.name })
}
const old = { name: "header-experiment", appPort: 41061, proxyPort: 41161 }
old.dir = fs.realpathSync(project(old.name))
old.tabApp = `${old.dir}|${old.appPort}`
archivePrototype(rememberPrototype({ projectRoot: old.dir, appPort: old.appPort, devScript: "dev" }).key)

// The window as it was left: Home, the two apps, and the archived app's tab.
const tab = (id, app) => ({ id, kind: "editor", url: `http://localhost:${app.proxyPort}`, src: `http://localhost:${app.proxyPort}${app.page ?? "/"}`, name: app.name, key: null, app: app.tabApp })
fs.writeFileSync(
  path.join(DESK_STATE, "desk-tabs.json"),
  JSON.stringify({ windows: { main: { tabs: [{ id: "home", kind: "home" }, tab("checkout", apps[0]), tab("studio", apps[1]), { ...tab("old", old), key: "http://localhost:41161#1" }], active: "checkout", savedAt: Date.now() } } })
)

const { createStartScreen } = await import("../runtime/start-screen.mjs")
const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, scan: async () => rows })
const { createDeskServer } = await import("../desktop/mac/desk-server.mjs")
const desk = await createDeskServer({
  port: 0,
  startScreenPort: Number(new URL(screen.url).port),
  repoRoot: ROOT,
  stateDir: DESK_STATE,
  logDir: path.join(HOME, "logs"),
  log: () => {},
  activate: () => false,
  openWindow: () => ({ ok: false, error: "no windows in pictures" }),
})

fs.mkdirSync(OUT, { recursive: true })
const written = []
const checks = {}
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, colorScheme: "dark" })
const page = await context.newPage()
async function shoot(name) {
  const file = path.join(OUT, `${name}.png`)
  await page.screenshot({ path: file })
  written.push(file)
}
// The paint as the browser computed it, and the words' ratio on their fill.
const paint = (selector) =>
  page.$eval(selector, (node) => {
    const style = getComputedStyle(node)
    // A color-mix() computes to color(srgb …); one pixel of a canvas reads any
    // colour back as rgba().
    const rgb = (value) => {
      const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d")
      ctx.fillStyle = value
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`
    }
    return { color: rgb(style.color), background: rgb(style.backgroundColor), radius: style.borderRadius, border: style.borderTopWidth, shadow: style.boxShadow !== "none", weight: style.fontWeight }
  })
const contrast = (ink, fill) => ratio(parseColor(ink, new Map()), parseColor(fill, new Map()))
const labels = () => page.$$eval(".tab[data-id] .label", (nodes) => nodes.map((n) => n.textContent))
const tabEl = (label) => page.locator(".tab[data-id]", { has: page.locator(".label", { hasText: new RegExp(`^${label}$`) }) })

try {
  await page.goto(`${desk.url}/`)
  await page.waitForFunction(() => document.querySelectorAll(".tab[data-id]").length === 4 && document.getElementById("boot").hidden)
  await page.waitForTimeout(2500)
  checks.start = { labels: await labels() }

  // 1. The tab's menu, Archive app in it.
  await tabEl("checkout-redesign").click({ button: "right", position: { x: 60, y: 18 } })
  await page.waitForSelector("#menu:not([hidden])")
  await page.locator("#menu button", { hasText: "Archive app" }).hover()
  // The tab's tip fades out in 150 ms once the menu opens.
  await page.waitForTimeout(250)
  checks.menu = await page.$$eval("#menu button", (nodes) => nodes.map((n) => n.textContent))
  await shoot("1280-tab-menu")

  // 2. Archive: the tab goes, the toast says so with Undo.
  await page.locator("#menu button", { hasText: "Archive app" }).click()
  await page.waitForSelector("#toast:not([hidden])")
  await page.mouse.move(640, 400)
  await page.waitForTimeout(250)
  const record = listPrototypes().find((r) => r.key === `${fs.realpathSync(apps[0].dir)}|${apps[0].appPort}`)
  checks.archive = {
    labels: await labels(),
    toast: await page.$eval("#toastText", (n) => n.textContent),
    tabKey: apps[0].tabApp,
    startScreenKey: record?.key ?? null,
    keysDiffer: apps[0].tabApp !== record?.key,
    archivedInRecord: Boolean(record && record.archivedAt !== null),
    toastGaps: await page.evaluate(() => {
      const toast = document.getElementById("toast")
      const ink = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect() }
      const card = toast.getBoundingClientRect(), words = ink(document.getElementById("toastText")), undo = ink(document.getElementById("toastAction"))
      return { start: Math.round(words.left - card.left), between: Math.round(undo.left - words.right), end: Math.round(card.right - undo.right), height: Math.round(card.height) }
    }),
  }
  // Home's toast paint (S1 of the wave-3 review): 16px corner, no border, the
  // shadow, Undo in the accent text rung at 500.
  const card = await paint("#toast"), undoRest = await paint("#toastAction")
  checks.archive.toastPaint = { card, undo: undoRest, undoRatio: contrast(undoRest.color, card.background) }
  await shoot("1280-toast-undo")
  await page.locator("#toastAction").hover()
  await page.waitForTimeout(200)
  const undoHover = await paint("#toastAction")
  checks.archive.toastPaint.undoHoverRatio = contrast(undoHover.color, undoHover.background.endsWith(", 0)") ? card.background : undoHover.background)
  await shoot("1280-toast-undo-hover")

  // 3. Undo: the tab is back where it was, on its page.
  await page.locator("#toastAction").click()
  await page.waitForFunction(() => document.querySelectorAll(".tab[data-id]").length === 4)
  await page.waitForTimeout(400)
  const again = listPrototypes().find((r) => r.key === record?.key)
  checks.undo = {
    labels: await labels(),
    selected: await page.$eval('.tab[aria-selected="true"] .label', (n) => n.textContent),
    frame: await page.$eval(".frames iframe:not([hidden])", (f) => f.src),
    restoredInRecord: Boolean(again && again.archivedAt === null),
  }

  // 4. The archived app's tab: no revival, its sheet and Restore.
  await tabEl("header-experiment").click()
  await page.waitForSelector("#bootAction:not([hidden])")
  await page.mouse.move(1000, 700)
  await page.waitForTimeout(2500)
  checks.archivedSheet = {
    title: await page.$eval("#bootTitle", (n) => n.textContent),
    text: await page.$eval("#bootText", (n) => n.textContent),
    button: await page.$eval("#bootAction", (n) => [n.textContent, n.getAttribute("aria-label")]),
  }
  const restRest = await paint("#bootAction")
  await shoot("1280-archived-sheet")
  await page.locator("#bootAction").hover()
  await page.waitForTimeout(200)
  const restHover = await paint("#bootAction")
  checks.archivedSheet.restore = {
    rest: { ...restRest, ratio: contrast(restRest.color, restRest.background) },
    hover: { ...restHover, ratio: contrast(restHover.color, restHover.background) },
  }
  await shoot("1280-archived-sheet-hover")
  await page.mouse.move(1000, 700)

  // 5. Home's row menu, when this checkout's Home has Rename app….
  await tabEl("Home").click()
  const home = page.frameLocator('iframe[data-id="home"]')
  await home.locator("#apps .app-item").first().waitFor()
  await home.locator("#apps .app-item").first().hover()
  await home.locator("#apps .app-item .app-more").first().click()
  await page.waitForTimeout(200)
  const homeItems = await home.locator(".menu-item").allTextContents()
  checks.homeMenu = homeItems
  if (homeItems.includes("Rename app…")) {
    await shoot("1280-home-menu-rename")
    await home.locator(".menu-item", { hasText: "Rename app…" }).click()
    await page.waitForTimeout(150)
    await home.locator(".app-rename").fill("Checkout · cart flow")
    await shoot("1280-home-rename-field")
    await home.locator(".app-rename").press("Enter")
    await page.waitForTimeout(2600)
    checks.homeRename = { labels: await labels(), row: await home.locator("#apps .app-item .app-name").first().textContent() }
    await shoot("1280-home-renamed")
  }
} finally {
  fs.writeFileSync(path.join(OUT, "checks.json"), JSON.stringify(checks, null, 2))
  await context.close()
  await browser.close()
  await desk.close()
  await screen.close?.()
  for (const server of servers) server.closeAllConnections?.(), server.close()
  fs.rmSync(HOME, { recursive: true, force: true })
}
console.log(JSON.stringify(checks, null, 2))
console.log(written.map((file) => path.relative(ROOT, file)).join("\n"))
process.exit(0)
