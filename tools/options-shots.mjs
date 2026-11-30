#!/usr/bin/env node
/**
 * Pictures of an outside agent's options bar (`src/annotations/options.ts`)
 * beside an element, for review: on a light and a dark host page, in both
 * editor themes, at rest, with an option hovered (its preview on the element)
 * and with keyboard focus on an option.
 *
 *   node tools/options-shots.mjs                 # into .local/shots/options/
 *   node tools/options-shots.mjs --out=<dir>
 *
 * The bar and the editor's whole stylesheet are bundled by esbuild into one
 * page with a stand-in host (a pricing card); nothing runs a server and
 * nothing is written outside the output folder. Each picture is 2x and
 * cropped to the bar and the element. `sheet.png` puts all twelve on one page.
 *
 * Needs the globally installed Playwright, like tools/loop-e2e.mjs.
 */

import { build } from "esbuild"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { chromium } from "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright/index.mjs"

const ROOT = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
const outArg = process.argv.find((arg) => arg.startsWith("--out="))
const OUT = path.resolve(ROOT, outArg ? outArg.slice("--out=".length) : path.join(".local", "shots", "options"))

const HOSTS = {
  light: { ground: "#f6f7f9", card: "#ffffff", ink: "#111318", line: "#e3e6eb" },
  dark: { ground: "#0e1013", card: "#1a1d22", ink: "#eef0f3", line: "#2a2e35" },
}
const THEMES = ["dark", "light"]
const STATES = ["rest", "hover", "focus"]

async function bundle() {
  const result = await build({
    stdin: {
      contents: `
        import { shellCss } from "./src/core/css"
        import { showOptions } from "./src/annotations/options"
        import { getState, setState, subscribe } from "./src/core/store"
        const context = {
          getState, subscribe, setState,
          chooseMode() {}, select() {}, toast() {},
          bridge: { elementInfo: () => null },
        }
        window.__shots = {
          show(theme) {
            const style = document.createElement("style")
            style.setAttribute("data-designlayer", "")
            style.textContent = shellCss
            document.head.append(style)
            document.documentElement.setAttribute("data-de-theme", theme)
            void showOptions(context, {
              kind: "propose",
              selector: "#card",
              change: "chg-1-shots",
              options: [
                { name: "Roomy", styles: { padding: "32px", gap: "12px" } },
                { name: "Compact", styles: { padding: "12px", gap: "4px" } },
                { name: "Airy heading", styles: { "letter-spacing": "-0.02em", padding: "28px" } },
              ],
            })
          },
        }
      `,
      resolveDir: ROOT,
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
    logLevel: "silent",
  })
  return result.outputFiles[0].text
}

function pageHtml(host, code) {
  const colors = HOSTS[host]
  return `<!doctype html><html><head><meta charset="utf-8"><title>options bar</title>
<style>
  body { margin: 0; min-height: 100vh; background: ${colors.ground}; color: ${colors.ink}; font-family: -apple-system, system-ui, sans-serif; }
  main { padding: 120px 80px; }
  #card { width: 320px; display: grid; gap: 8px; padding: 20px; border-radius: 16px; background: ${colors.card}; border: 1px solid ${colors.line}; }
  #card h2 { margin: 0; font-size: 18px; } #card p { margin: 0; font-size: 15px; opacity: 0.75; }
</style></head>
<body><main><section id="card"><h2>Pro plan</h2><p>Plans scale with your team.</p><p>$24 a seat, billed yearly.</p></section></main>
<script>window.__DESIGNLAYER_CONFIG__ = { apiBase: "/__designlayer", app: { url: "http://localhost:3000", name: "shots" } }</script>
<script>${code}</script></body></html>`
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const code = await bundle()
  const browser = await chromium.launch()
  const written = []
  try {
    const context = await browser.newContext({ viewport: { width: 900, height: 520 }, deviceScaleFactor: 2 })
    const page = await context.newPage()
    const problems = []
    page.on("pageerror", (error) => problems.push(error.message))
    for (const host of Object.keys(HOSTS)) {
      const file = path.join(OUT, `host-${host}.html`)
      fs.writeFileSync(file, pageHtml(host, code))
      for (const theme of THEMES) {
        for (const state of STATES) {
          await page.goto(pathToFileURL(file).href)
          await page.evaluate((name) => window.__shots.show(name), theme)
          await page.waitForSelector(".de-agent-options")
          // Past the 150ms arrival, so the picture is the bar at rest.
          await page.waitForTimeout(300)
          if (state === "hover") await page.hover('.de-agent-options [data-de-option="0"]')
          if (state === "focus") {
            await page.keyboard.press("ArrowRight")
            await page.keyboard.press("ArrowRight")
          }
          await page.waitForTimeout(200)
          const clip = await page.evaluate(() => {
            const boxes = [document.querySelector(".de-agent-options"), document.getElementById("card")].map((node) => node.getBoundingClientRect())
            const left = Math.min(...boxes.map((box) => box.left)) - 24
            const top = Math.min(...boxes.map((box) => box.top)) - 24
            const right = Math.max(...boxes.map((box) => box.right)) + 24
            const bottom = Math.max(...boxes.map((box) => box.bottom)) + 24
            return { x: Math.max(0, left), y: Math.max(0, top), width: right - Math.max(0, left), height: bottom - Math.max(0, top) }
          })
          const shot = path.join(OUT, `options-${host}-host-${theme}-${state}.png`)
          await page.screenshot({ path: shot, clip })
          written.push({ shot, host, theme, state })
        }
      }
    }
    // One sheet to read them all at once.
    const sheet = path.join(OUT, "sheet.html")
    fs.writeFileSync(
      sheet,
      `<!doctype html><html><body style="margin:0;padding:16px;background:#777;font:12px system-ui;color:#fff">
${written.map(({ shot, host, theme, state }) => `<figure style="display:inline-block;margin:8px;vertical-align:top"><img src="${path.basename(shot)}" style="width:${Math.round(460)}px;display:block"><figcaption>${host} host · ${theme} theme · ${state}</figcaption></figure>`).join("\n")}
</body></html>`
    )
    await page.setViewportSize({ width: 1460, height: 1200 })
    await page.goto(pathToFileURL(sheet).href)
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(OUT, "sheet.png"), fullPage: true })
    if (problems.length) throw new Error(`page errors: ${problems.join(" | ")}`)
  } finally {
    await browser.close()
  }
  for (const { shot } of written) console.log(path.relative(ROOT, shot))
  console.log(path.relative(ROOT, path.join(OUT, "sheet.png")))
}

await main()
