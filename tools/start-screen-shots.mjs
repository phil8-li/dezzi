#!/usr/bin/env node
/**
 * Pictures of the start screen's lists: Running, Recent and Archived, the More
 * menu, the toast with its Undo, and the keyboard focus on a More button.
 *
 * The pictures must not depend on what runs on this machine, so the screen is
 * started in this process on a free port, under a temporary HOME seeded with
 * prototypes of its own (runtime/prototypes.mjs), and its scan is pointed at
 * page servers this tool starts itself. Nothing is read from or written to the
 * real state folder, and nothing on the user's own ports is touched.
 *
 * The page has one theme (dark), so there is one set, at two widths: a
 * desktop window (1280×860) and a coding agent's side panel (620×860).
 *
 * Usage: node tools/start-screen-shots.mjs [--out <dir>]
 * Writes PNGs to .harness/start-screen/ by default. Needs Playwright (found
 * the way tools/panel-harness.mjs finds it) with its Chromium.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const outArg = process.argv.indexOf("--out")
const OUT = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(ROOT, ".harness", "start-screen"))

/** Playwright from this checkout, else a global install (see tools/panel-harness.mjs). */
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

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-shots-home-")))
process.env.HOME = HOME
const PROJECTS = path.join(HOME, "Projects")

function project(name, scripts = { dev: "next dev" }) {
  const dir = path.join(PROJECTS, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name, private: true, dependencies: { react: "19.0.0", next: "15.0.0" }, scripts })
  )
  fs.writeFileSync(path.join(dir, "next.config.mjs"), "export default {}\n")
  return fs.realpathSync(dir)
}

function pageServer(title) {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" })
    response.end(`<!doctype html><title>${title}</title><p>${title}</p>`)
  })
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)))
}

// Running: three apps on servers of this tool's own.
const runningApps = [
  { name: "agent-studio", title: "Agent Studio" },
  { name: "checkout-redesign", title: "Checkout" },
  { name: "ui", title: "Command Center", given: "ui · onboarding flow" },
]
const servers = []
const rows = []
for (const app of runningApps) {
  const server = await pageServer(app.title)
  servers.push(server)
  const port = server.address().port
  const dir = project(app.name)
  app.port = port
  app.dir = dir
  rows.push({ port, url: `http://127.0.0.1:${port}`, title: app.title, projectRoot: dir, packageName: app.name })
}

// Recent and archived: edited before, not running now. Ports nothing listens on.
const { archivePrototype, rememberPrototype } = await import("../runtime/prototypes.mjs")
const now = Date.now()
const remembered = [
  { name: "pricing-page-v2", port: 41051, ago: 2 },
  { name: "ui-2", port: 41052, ago: 5, given: "ui · settings panel with a much longer name than fits" },
  { name: "design-tokens-playground", port: 41053, ago: 26 },
  { name: "mobile-nav", port: 41054, ago: 50 },
  { name: "onboarding-checklist", port: 41055, ago: 74 },
  { name: "billing-dashboard", port: 41056, ago: 98 },
  { name: "empty-states", port: 41057, ago: 140 },
  { name: "search-results", port: 41058, ago: 190 },
]
for (const entry of remembered) {
  entry.dir = project(entry.name, { dev: "vite", start: "vite --host" })
  rememberPrototype({ projectRoot: entry.dir, appPort: entry.port, devScript: "dev", usedAt: now - entry.ago * 3_600_000 })
}
const archivedApps = [
  { name: "header-experiment", port: 41061, ago: 300 },
  { name: "old-landing", port: 41062, ago: 400 },
]
for (const entry of archivedApps) {
  entry.dir = project(entry.name)
  const key = rememberPrototype({ projectRoot: entry.dir, appPort: entry.port, usedAt: now - entry.ago * 3_600_000 }).key
  archivePrototype(key, null, { at: now - (entry.ago - 10) * 3_600_000 })
}

const names = {}
for (const app of [...runningApps, ...remembered]) if (app.given) names[`${app.dir}|${app.port}`] = app.given

const { createStartScreen } = await import("../runtime/start-screen.mjs")
const screen = await createStartScreen({
  host: "127.0.0.1",
  port: 0,
  log: () => {},
  deskNames: () => names,
  scan: async () => rows,
})

fs.mkdirSync(OUT, { recursive: true })
const written = []
const measures = []

/*
 * Full page, except where a fixed toast is on screen: a full-page capture
 * stretches the window to the page, so the toast would be drawn where the
 * window's foot was rather than where a person sees it. Those are taken as the
 * window shows them, scrolled to the end.
 */
async function shoot(page, name, { windowOnly = false } = {}) {
  const file = path.join(OUT, `${name}.png`)
  if (windowOnly) await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.screenshot({ path: file, fullPage: !windowOnly })
  written.push(file)
}

/** Painted boxes worth checking by number, not only by eye. */
async function measure(page, label) {
  const facts = await page.evaluate(() => {
    const box = (node) => {
      const r = node.getBoundingClientRect()
      return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) }
    }
    const card = document.querySelector("main").getBoundingClientRect()
    const items = [...document.querySelectorAll(".app-item")]
    const rowsOut = items.map((item) => {
      const row = item.querySelector(".app")
      const port = item.querySelector(".app-port").getBoundingClientRect()
      const more = item.querySelector(".app-more").getBoundingClientRect()
      const name = item.querySelector(".app-name")
      return {
        name: name.textContent,
        rowHeight: Math.round(row.getBoundingClientRect().height),
        portRightToMoreLeft: Math.round(more.left - port.right),
        moreCentreOffset: Math.round((more.top + more.height / 2) - (port.top + port.height / 2)),
        clipped: name.scrollWidth > name.clientWidth,
      }
    })
    // Every visible port, running, recent and archived: one column means one right edge.
    const portRights = [...document.querySelectorAll(".app-port")]
      .filter((node) => node.getClientRects().length)
      .map((node) => ({ kind: node.closest(".archived-item") ? "archived" : node.closest("#recent") ? "recent" : "running", right: Math.round(node.getBoundingClientRect().right) }))
    const restores = [...document.querySelectorAll(".row-restore")].filter((node) => node.getClientRects().length).map((node) => {
      const r = node.getBoundingClientRect()
      const row = node.closest(".archived-item").getBoundingClientRect()
      const ink = document.createRange()
      ink.selectNodeContents(node)
      return { width: Math.round(r.width), height: Math.round(r.height), endInset: Math.round(row.right - r.right), textWidth: Math.round(ink.getBoundingClientRect().width) }
    })
    const mores = [...document.querySelectorAll(".app-more")].slice(0, 1).map((node) => {
      const r = node.getBoundingClientRect()
      return { width: Math.round(r.width), height: Math.round(r.height), endInset: Math.round(node.closest(".app-item").getBoundingClientRect().right - r.right) }
    })
    // The toast's three gaps by ink: edge to sentence, sentence to Undo, Undo to edge.
    const toastNode = document.querySelector(".toast")
    let toastGaps = null
    if (toastNode && toastNode.querySelector(".toast-action")) {
      const inkOf = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect() }
      const card = toastNode.getBoundingClientRect()
      const words = inkOf(toastNode.querySelector(".toast-text"))
      const undo = inkOf(toastNode.querySelector(".toast-action"))
      toastGaps = { start: Math.round(words.left - card.left), between: Math.round(undo.left - words.right), end: Math.round(card.right - undo.right) }
    }
    const qualifier = document.querySelector(".label-qualifier")
    const menu = document.getElementById("row-menu")
    const menuBox = menu.hidden ? null : box(menu)
    const toast = document.querySelector(".toast")
    return {
      card: { left: Math.round(card.left), right: Math.round(card.right), top: Math.round(card.top), bottom: Math.round(card.bottom) },
      rows: rowsOut,
      menu: menuBox,
      menuInsideCard: menuBox ? menuBox.left >= card.left && menuBox.right <= card.right && menuBox.top >= card.top && menuBox.bottom <= card.bottom : null,
      toast: toast ? box(toast) : null,
      toastGaps,
      portRights,
      portColumnOne: new Set(portRights.map((p) => p.right)).size <= 1,
      restores,
      mores,
      recentHeader: qualifier ? { text: qualifier.parentElement.textContent, oneLine: qualifier.parentElement.getClientRects().length === 1 && qualifier.parentElement.getBoundingClientRect().height < 24 } : null,
      focused: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.id ?? null,
    }
  })
  measures.push({ label, ...facts })
}

for (const [width, height] of [[1280, 860], [620, 860]]) {
  const size = `${width}`
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "dark" })
  const page = await context.newPage()
  await page.goto(`http://localhost:${new URL(screen.url).port}/`)
  await page.waitForSelector("#recent .app-item")
  await page.waitForTimeout(300)
  await shoot(page, `${size}-lists`)
  await measure(page, `${size}-lists`)

  await page.click("#archived-toggle")
  await page.waitForTimeout(100)
  await shoot(page, `${size}-archived-open`)
  await measure(page, `${size}-archived-open`)
  await page.click("#archived-toggle")

  // Hover a row: its More button shows.
  const second = page.locator("#apps .app-item").nth(1)
  await second.hover()
  await page.waitForTimeout(200)
  await shoot(page, `${size}-row-hover`)

  await second.locator(".app-more").click()
  await page.waitForTimeout(100)
  await shoot(page, `${size}-menu-open`)
  await measure(page, `${size}-menu-open`)
  await page.keyboard.press("Escape")

  // The last recent row's menu, the one nearest the card's foot.
  const lastRecent = page.locator("#recent .app-item").last()
  await lastRecent.hover()
  await lastRecent.locator(".app-more").click()
  await page.waitForTimeout(100)
  await shoot(page, `${size}-menu-open-low`)
  await measure(page, `${size}-menu-open-low`)
  await page.keyboard.press("Escape")

  // Keyboard: into the list, then Tab to the chosen row's More button.
  await page.mouse.move(0, 0)
  await page.locator('#apps .app[aria-checked="true"]').focus()
  await page.keyboard.press("Tab")
  await page.waitForTimeout(200)
  await shoot(page, `${size}-keyboard-more`)
  await measure(page, `${size}-keyboard-more`)

  // Archive the third running app and catch the toast while its Undo is live.
  await page.mouse.move(0, 0)
  const third = page.locator("#apps .app-item").nth(2)
  await third.hover()
  await third.locator(".app-more").click()
  await page.locator('#row-menu [data-action="archive"]').click()
  await page.waitForSelector(".toast")
  await page.mouse.move(0, 0)
  await page.waitForTimeout(300)
  await shoot(page, `${size}-toast`, { windowOnly: true })
  await measure(page, `${size}-toast`)
  await page.locator(".toast-action").click()
  await page.waitForTimeout(600)
  await shoot(page, `${size}-restored`)
  await context.close()
}

fs.writeFileSync(path.join(OUT, "measures.json"), `${JSON.stringify(measures, null, 2)}\n`)
screen.close()
for (const server of servers) server.close()
await browser.close()
fs.rmSync(HOME, { recursive: true, force: true })
console.log(written.map((file) => path.relative(ROOT, file)).join("\n"))
console.log(path.relative(ROOT, path.join(OUT, "measures.json")))
