#!/usr/bin/env node
/**
 * Renders the inspector's Design tab into a real browser and measures it.
 *
 * This is comparison tooling, not part of the editor: nothing under `src/`,
 * `server/` or `runtime/` knows it exists, and it only ever reads them. What it
 * produces is a page you can open, two screenshots at 2x, and a JSON file of
 * every control's box and computed style — the three things you need to hold
 * the panel up against a Figma frame and say which numbers disagree.
 *
 * The panel itself is stood up by `tools/panel-harness-scene.js`, which is
 * bundled by esbuild here and inlined into the page. See the note at the top of
 * that file for why the whole thing runs in Chromium rather than in JSDOM.
 *
 *   node tools/panel-harness.mjs                      # build, shoot, measure
 *   node tools/panel-harness.mjs --no-shots           # page + nothing else
 *   node tools/panel-harness.mjs --collapse=Responsive,Classes
 *   node tools/panel-harness.mjs --open               # and open the page after
 *
 * Output lands in `.harness/` at the repo root, which is gitignored.
 */

import { build } from "esbuild"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
const args = process.argv.slice(2)
const flags = new Set(args)
const option = (name) => (args.find((arg) => arg.startsWith(`--${name}=`)) ?? "").slice(name.length + 3).trim()
/** `--out=<dir>` keeps parallel runs from writing over each other's shots. */
const OUT = path.resolve(ROOT, option("out") || ".harness")
/** `--themes=dark` skips the light pass. */
const THEMES = option("themes") ? option("themes").split(",") : ["dark", "light"]
/**
 * `--select=<state>` puts one reference state in front of the panel;
 * `--states=a,b,c` shoots several, one `panel-<state>-<theme>.png` each. The
 * states are the fixture's named nodes: target (the default button), card,
 * heading, box, boxMixed, paragraph, freeform, absChild, list, row, grid.
 */
const STATES = option("states") ? option("states").split(",") : option("select") ? [option("select")] : [null]
const wantShots = !flags.has("--no-shots")
/** Section titles to fold before shooting, so a tall section can be got out of the frame. */
const collapseTitles = (args.find((arg) => arg.startsWith("--collapse=")) ?? "")
  .slice("--collapse=".length)
  .split(",")
  .map((title) => title.trim())
  .filter(Boolean)
/**
 * Which tab to shoot. Defaults to Design, the historical subject.
 *
 * The outbox and the code view are the other two things this panel is, and
 * neither could be measured before: they are mounted but hidden, so every node
 * in them reports a 0x0 box. Switching first is the only way their rows,
 * badges and switches arrive with real geometry.
 */
const tab = (args.find((arg) => arg.startsWith("--tab=")) ?? "").slice("--tab=".length).trim()
/**
 * `--scene=states` seeds the Changes tab with one row in every state a send
 * can end in (unsent, Sent, Working, Done, Adapted, Not applied, Rejected), and
 * names the shots `panel-states-<theme>.png`. Pair it with `--tab=Changes`.
 *
 * Roadmap phase 2 scenes, also with `--tab=Changes` (add `--expand` for the
 * settings ones): `run-queued`, `run-starting`, `run-working`,
 * `run-permission`, `run-done`, `run-done-many`, `run-done-none`,
 * `run-saving`, `run-stopped`, `run-failed`, `run-signin`, `run-undone`,
 * `run-armed`, `run-conflict`, `run-log`, `run-log-done` (the run card),
 * `run-proof` (round 5: journey a's proof rows and a value longer than a
 * line), `run-log-lag` and `run-log-stopped` (the open log of a run whose
 * file changed before the log's read had a step, and once it stopped),
 * `send-menu` and `policy` (Send to with two agents, Agent may), and
 * `actions-send`, `actions-sending`, `actions-nothing` (the action row).
 * Round 6: `run-question-log` (the question with the log open, said once)
 * and `run-stopped-landed` (a stopped run whose edits landed: the rows say
 * "Done", the card "before it stopped"); the pins scenes add a page in the pin's own
 * indigo with a working pin on it.
 *
 * Roadmap wave 3: `--scene=pins` shoots the canvas pins instead of the panel:
 * a light and a dark product page, each with a pin in every look (open,
 * working, finished), once per editor theme (`panel-pins-<theme>.png`);
 * `--scene=pins-composer` adds the note composer opened from another surface,
 * with an agent attached, so its "⌘↵ to send now" hint shows.
 *
 * Scootch phase: `--scene=pins-drawing` draws three drawings on the pin board
 * with the real mouse in Notes mode and leaves the last in its composer;
 * `--scene=pins-drawing-saved` saves it too. With `--tab=Changes` either shoots
 * the panel's rows instead, and prints each drawing row's and pin's title.
 *
 * Roadmap wave 4: `--scene=not-found` (with `--tab=Changes`) adds a note whose
 * element is gone, unsent and sent, under the states rows; the pins scenes
 * add one such pin per page (the shot waits for the canvas to settle).
 * `actions-send` shows Send with its count. `send-on-save` (with `--expand`)
 * shows the settings group with Send all when a note is saved on.
 *
 * Scootch phase: `--scene=spacing-snap --tokens=demo --tab=Design` shoots the
 * canvas spacing handles instead of the panel: a card with 12px padding, its
 * top band held mid-drag at +5px, so the badge names the token it lands on.
 * `--scene=box-model --tokens=demo --tab=Design` shows the Spacing box with
 * every cell state; `box-model-peek` rests the pointer on Left padding and
 * `box-model-all` on the box's ground, and shoot the page and panel together.
 *
 * Scootch wave 2: `--scene=simplify --states=simplifyText,simplifyStack,simplifyBadge
 * --tab=Design` shoots the Design tab for a paragraph in normal flow, a flex
 * row and an absolutely positioned badge, the three the simpler tab is judged on;
 * `simplifyIcon` and `simplifyNote` add a block icon and a child of a flex row.
 *
 * Scootch phase, wave 2: `--scene=color-popover --tokens=demo --tab=Design`
 * opens the colour popover from the Fill well and shoots the panel and the
 * popover together; `-field`, `-drag` and `-oklch` vary the press and the
 * fill, and `-grid` with `--tokens=palette` shows 200 colours as swatches.
 */
const scene = option("scene")
/**
 * Scootch phase, wave 2: `--scene=rulers --tab=Design` shoots the whole window
 * instead of the panel: the rulers on, the card's band on both, two guides on
 * the card and a third held mid-drag with its badge, and the ten-tool bar.
 * `--window=<px>` sets the window's width (default 1100); with `--width=236`,
 * `--window=620` is a coding agent's side panel.
 */
const windowWidth = Number(option("window")) || 1100
/**
 * `--width=<px>` narrows the inspector, as a coding agent's side panel does
 * (the inspector's floor is 200px); the shots gain `-w<px>`.
 * `--reduced-motion` renders with `prefers-reduced-motion: reduce`; the shots
 * gain `-reduce`, and measurements.json records the working pin's arc
 * (`pinArc`: its content, animation and border) so a probe needs no browser.
 */
const width = Number(option("width")) || null
/**
 * `--focus=<selector>` focuses one element by keyboard (Tab order, so
 * `:focus-visible` holds) before the shots, such as `.de-run-proof`, whose
 * rows unfold whole while it has focus; the shots gain `-focus`.
 */
const focusSelector = option("focus")
/**
 * `--accent=<id>` paints the chrome in one of the eight accent colors, the way
 * `applyAccent` in `src/core/accent.ts` does (the attribute on `<html>` and on
 * every root that re-declares the palette, plus the avatar's tones); the shots
 * gain `-<id>`. Indigo, the default, writes no attribute.
 */
const accent = option("accent")
const reducedMotion = flags.has("--reduced-motion")

/* ---------- scratch dir, and keeping it out of git ---------- */

function prepareOutputDir() {
  fs.mkdirSync(OUT, { recursive: true })

  const gitignore = path.join(ROOT, ".gitignore")
  if (!fs.existsSync(gitignore)) return
  const current = fs.readFileSync(gitignore, "utf8")
  if (/^\.harness\/?$/m.test(current)) return
  const separator = current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n"
  const addition =
    "# Scratch output of tools/panel-harness.mjs: a rendered panel, its\n" +
    "# screenshots, and its measurements. Regenerate, never commit.\n.harness/\n"
  fs.writeFileSync(gitignore, current + separator + addition)
  console.log("Added .harness/ to .gitignore")
}

/* ---------- the page ---------- */

/**
 * Bundles the scene as one IIFE so the page can be a single file.
 *
 * IIFE rather than ESM because the page has to work from `file://`, where a
 * module script is blocked by CORS — the whole point of the HTML being
 * self-contained is that a human can double-click it.
 */
async function bundleScene() {
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: [path.join(ROOT, "tools", "panel-harness-scene.js")],
    bundle: true,
    format: "iife",
    globalName: "DesignLayerHarness",
    platform: "browser",
    target: ["chrome110"],
    tsconfig: path.join(ROOT, "tsconfig.json"),
    sourcemap: false,
    legalComments: "none",
    logLevel: "silent",
    write: false,
  })
  return result.outputFiles[0].text
}

/** `</script>` inside a bundled string literal would close the tag early. */
const escapeForScript = (code) => code.replace(/<\/script/gi, "<\\/script")

function pageHtml(sceneCode) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>designlayer — inspector Design tab</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; }
  body { background: #f6f7f9; }
</style>
</head>
<body>
<script>
  // ?tokens=demo stocks a small design system, so token pickers have something
  // to offer. It is set before the scene runs because config is read at import.
  // ?tokens=palette adds 200 colours (20 hue families × 10 steps, in oklch),
  // the size of a library that carries a full default palette.
  var stock = new URLSearchParams(location.search).get("tokens");
  if (stock === "demo" || stock === "palette") {
    window.__DESIGNLAYER_CONFIG__ = {
      apiBase: "/__designlayer",
      host: { framework: "react", tailwind: true },
      designSystem: {
        name: "Harness System",
        trackingUnit: "em",
        colors: [
          { id: "color:surface", name: "Surface/Base", category: "color", values: { default: "#ffffff" }, cssVar: "--hx-surface-base" },
          { id: "color:ink", name: "Text/Primary", category: "color", values: { default: "#0c1014" }, cssVar: "--hx-text-primary" },
          { id: "color:brand", name: "Brand/Primary", category: "color", values: { default: "#2f56c4" }, cssVar: "--hx-brand-primary" },
        ],
        spacing: [
          { id: "spacing:sm", name: "spacing/sm", category: "spacing", values: { default: 8 }, cssVar: "--hx-space-sm" },
          { id: "spacing:md", name: "spacing/md", category: "spacing", values: { default: 16 }, cssVar: "--hx-space-md" },
          { id: "spacing:lg", name: "spacing/lg", category: "spacing", values: { default: 24 }, cssVar: "--hx-space-lg" },
        ],
        radii: [
          { id: "radius:sm", name: "radius/sm", category: "radius", values: { default: 8 }, cssVar: "--hx-radius-sm" },
          { id: "radius:md", name: "radius/md", category: "radius", values: { default: 12 }, cssVar: "--hx-radius-md" },
          { id: "radius:lg", name: "radius/lg", category: "radius", values: { default: 16 }, cssVar: "--hx-radius-lg" },
        ],
        textStyles: [], uiTextStyles: [], effects: [], icons: [], motion: [],
      },
    };
    if (stock === "palette") {
      var families = [["Red", 25, 1], ["Orange", 55, 1], ["Amber", 75, 1], ["Yellow", 95, 1], ["Lime", 125, 1],
        ["Green", 145, 1], ["Emerald", 160, 1], ["Teal", 180, 1], ["Cyan", 200, 1], ["Sky", 225, 1],
        ["Blue", 255, 1], ["Indigo", 275, 1], ["Violet", 290, 1], ["Purple", 305, 1], ["Fuchsia", 320, 1],
        ["Pink", 345, 1], ["Rose", 10, 1], ["Slate", 255, 0.15], ["Stone", 60, 0.1], ["Gray", 0, 0]];
      var steps = [[50, 0.97, 0.02], [100, 0.93, 0.05], [200, 0.87, 0.09], [300, 0.79, 0.13], [400, 0.7, 0.16],
        [500, 0.62, 0.18], [600, 0.54, 0.17], [700, 0.46, 0.15], [800, 0.38, 0.12], [900, 0.3, 0.09]];
      families.forEach(function (family) {
        steps.forEach(function (step) {
          window.__DESIGNLAYER_CONFIG__.designSystem.colors.push({
            id: "color:" + family[0].toLowerCase() + "-" + step[0], name: family[0] + "/" + step[0], category: "color",
            values: { default: "oklch(" + step[1] + " " + Math.round(step[2] * family[2] * 1000) / 1000 + " " + family[1] + ")" },
          });
        });
      });
    }
  }
</script>
<script>${escapeForScript(sceneCode)}</script>
<script>
  // ?theme=light opens the light variant directly, so the page is useful on its
  // own and not only under Playwright.
  var requested = new URLSearchParams(location.search).get("theme") === "light" ? "light" : "dark";
  var params = new URLSearchParams(location.search);
  var harness = DesignLayerHarness.mount({ theme: requested, select: params.get("select") || undefined, scene: params.get("scene") || undefined });
  if (params.get("accent")) harness.applyAccent(params.get("accent"));
  window.__panelHarness = {
    handle: harness,
    measure: function () { return DesignLayerHarness.measure(harness.panel); },
  };
  // The inspector renders on a rAF after the selection lands, so the flag the
  // driver waits on is set a frame later — not when mount() returns.
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      document.documentElement.setAttribute("data-harness-ready", "");
    });
  });
</script>
</body>
</html>
`
}

/* ---------- Playwright, wherever it happens to live ---------- */

/**
 * This repo does not depend on Playwright and should not start: the harness is
 * one person's comparison tool, not something `npm test` runs. So the driver
 * looks for an installation rather than requiring one — the local
 * `node_modules` first, then the global roots, where the `@playwright/mcp`
 * server keeps a copy with browsers already downloaded.
 */
async function loadPlaywright() {
  const anchors = []
  const localRequire = createRequire(path.join(ROOT, "package.json"))
  try {
    return { pw: localRequire("playwright"), from: localRequire.resolve("playwright") }
  } catch {
    /* not a dependency here, which is the expected case */
  }

  let globalRoot = null
  try {
    globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim()
  } catch {
    /* npm may not be on PATH in a sandbox */
  }
  for (const root of [globalRoot, "/opt/homebrew/lib/node_modules", "/usr/local/lib/node_modules"]) {
    if (!root) continue
    anchors.push(path.join(root, "@playwright", "mcp", "cli.js"))
    anchors.push(path.join(root, "playwright", "index.js"))
    anchors.push(path.join(root, "_harness-anchor.js"))
  }

  for (const anchor of anchors) {
    try {
      const req = createRequire(anchor)
      return { pw: req("playwright"), from: req.resolve("playwright") }
    } catch {
      /* try the next one */
    }
  }
  return null
}

/* ---------- the summary the report is written from ---------- */

const only = (rows, className) => rows.filter((row) => row.classes.includes(className))

/**
 * The digest describes what is ON SCREEN, so the hidden Changes and Code panes
 * are dropped before anything is counted: their controls measure 0x0, and a
 * zero mixed into a set of heights reads as a broken control rather than as one
 * parked behind another tab. `measurements.json` keeps every row either way.
 */
function digest(allRows) {
  const rows = allRows.filter((row) => row.visible !== false && !row.within?.hiddenPane)
  const pick = (row) => ({
    text: row.text || row.attrs.ariaLabel || row.attrs.title || "",
    box: `${row.box.width}x${row.box.height}`,
    radius: row.style.borderRadius,
    background: row.style.backgroundColor,
    color: row.style.color,
    fontSize: row.style.fontSize,
    fontWeight: row.style.fontWeight,
    padding: row.style.padding,
    gap: row.style.gap,
    // The pressed states in this chrome are drawn with a ring rather than a
    // fill, so a digest without these two reports "pressed" and "rest" as
    // identical — which is how a real difference gets missed.
    boxShadow: row.style.boxShadow,
    border: `${row.style.borderWidth} ${row.style.borderStyle} ${row.style.borderColor}`,
  })

  const group = (className, extra = () => ({})) => {
    const matched = only(rows, className)
    const heights = [...new Set(matched.map((row) => row.box.height))].sort((a, b) => a - b)
    return {
      count: matched.length,
      heights,
      first: matched[0] ? { ...pick(matched[0]), ...extra(matched[0]) } : null,
    }
  }

  const tally = (subset) => {
    const out = {}
    for (const row of subset) {
      const key = `${row.attrs.svgWidth ?? "?"}x${row.attrs.svgHeight ?? "?"} attr -> ${row.box.width}x${row.box.height} px, stroke ${row.attrs.strokeWidth ?? "?"}`
      out[key] = (out[key] ?? 0) + 1
    }
    return out
  }
  const svgs = rows.filter((row) => row.tag === "svg")
  const svgSizes = tally(svgs)
  const svgSizesInTool = tally(svgs.filter((row) => row.within?.tool))
  const svgSizesInSectionHeader = tally(svgs.filter((row) => row.within?.sectionHeader))

  const pressedSegment = only(rows, "de-segment").find((row) => row.attrs.ariaPressed === "true")
  const restSegment = only(rows, "de-segment").find((row) => row.attrs.ariaPressed === "false")
  const pressedTool = only(rows, "de-tool").find((row) => row.attrs.ariaPressed === "true")
  const restTool = only(rows, "de-tool").find((row) => row.attrs.ariaPressed !== "true")
  const selectedTab = only(rows, "de-tab").find((row) => row.attrs.ariaSelected === "true")

  return {
    panel: rows[0] ? { box: `${rows[0].box.width}x${rows[0].box.height}`, background: rows[0].style.backgroundColor } : null,
    field: group("de-field"),
    fieldLabel: group("de-field-label"),
    fieldInput: (() => {
      const inputs = rows.filter((row) => row.tag === "input")
      return { count: inputs.length, first: inputs[0] ? pick(inputs[0]) : null }
    })(),
    segmented: group("de-segmented"),
    segment: {
      ...group("de-segment"),
      pressed: pressedSegment ? pick(pressedSegment) : null,
      rest: restSegment ? pick(restSegment) : null,
    },
    tool: {
      ...group("de-tool"),
      pressed: pressedTool ? pick(pressedTool) : null,
      rest: restTool ? pick(restTool) : null,
    },
    mini: group("de-mini"),
    tab: { ...group("de-tab"), selected: selectedTab ? pick(selectedTab) : null },
    tabs: group("de-tabs"),
    sectionHeader: group("de-section-header"),
    sectionToggle: group("de-section-toggle"),
    // Where the heading's own box now lives: the toggle is an empty layer over
    // the whole bar, so its metrics describe the bar, not the text.
    sectionTitle: group("de-section-title"),
    sectionBody: group("de-section-body"),
    stack: group("de-stack"),
    row: group("de-row"),
    layoutGroup: group("de-layout-group"),
    layoutGroupTitle: group("de-layout-group-title"),
    rowSplit: group("de-row--split"),
    rowQuad: group("de-row--quad"),
    fieldValue: group("de-field-value"),
    hint: group("de-hint"),
    select: (() => {
      const nodes = rows.filter((row) => row.tag === "select")
      return { count: nodes.length, first: nodes[0] ? pick(nodes[0]) : null }
    })(),
    svgSizes,
    svgSizesInTool,
    svgSizesInSectionHeader,
    // Everything else the panel drew, so a class this digest never thought to
    // name is still one lookup away rather than a re-run of the harness.
    byClass: Object.fromEntries(
      [...new Set(rows.flatMap((row) => row.classes))].sort().map((className) => {
        const matched = only(rows, className)
        return [
          className,
          {
            count: matched.length,
            sizes: [...new Set(matched.map((row) => `${row.box.width}x${row.box.height}`))],
            radius: [...new Set(matched.map((row) => row.style.borderRadius))],
            background: [...new Set(matched.map((row) => row.style.backgroundColor))],
            color: [...new Set(matched.map((row) => row.style.color))],
            fontSize: [...new Set(matched.map((row) => row.style.fontSize))],
            fontWeight: [...new Set(matched.map((row) => row.style.fontWeight))],
            lineHeight: [...new Set(matched.map((row) => row.style.lineHeight))],
            padding: [...new Set(matched.map((row) => row.style.padding))],
            gap: [...new Set(matched.map((row) => row.style.gap))],
            border: [
              ...new Set(
                matched.map((row) => `${row.style.borderWidth} ${row.style.borderStyle} ${row.style.borderColor}`)
              ),
            ],
          },
        ]
      })
    ),
  }
}

/* ---------- run ---------- */

async function main() {
  prepareOutputDir()

  const sceneCode = await bundleScene()
  const htmlPath = path.join(OUT, "panel.html")
  fs.writeFileSync(htmlPath, pageHtml(sceneCode))
  console.log(`Page      ${htmlPath}`)

  if (!wantShots) {
    console.log("Skipped screenshots and measurements (--no-shots).")
    return
  }

  const loaded = await loadPlaywright()
  if (!loaded) {
    console.log("")
    console.log("Playwright is NOT importable from this repo or from any global root.")
    console.log("The page above is self-contained — open it in a browser to see the panel:")
    console.log(`  open "${htmlPath}"            # dark`)
    console.log(`  open "${htmlPath}?theme=light" # light`)
    console.log("No screenshots and no measurements.json were written: both need a real")
    console.log("engine to lay the panel out. Install Playwright (npm i -D playwright) and")
    console.log("re-run to get them.")
    process.exitCode = 0
    return
  }
  console.log(`Playwright ${loaded.from}`)

  const browser = await loaded.pw.chromium.launch()
  const context = await browser.newContext({
    viewport: { width: 1100, height: 900 },
    deviceScaleFactor: 2,
    ...(reducedMotion ? { reducedMotion: "reduce" } : {}),
  })
  const page = await context.newPage()
  const consoleErrors = []
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      consoleErrors.push(`${message.type()}: ${message.text()}`)
    }
  })
  page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`))

  const written = []
  const measurements = {
    generatedAt: new Date().toISOString(),
    page: htmlPath,
    deviceScaleFactor: 2,
    themes: {},
  }
  let sections = []
  for (const state of STATES) {
  const query = new URLSearchParams()
  if (state) query.set("select", state)
  if (scene) query.set("scene", scene)
  // `--tokens=demo` stocks the page's small design system (see `pageHtml`), so
  // an Adapted row can name the token it landed on.
  if (option("tokens")) query.set("tokens", option("tokens"))
  if (accent) query.set("accent", accent)
  const url = pathToFileURL(htmlPath).href + (query.size ? `?${query}` : "")
  await page.setViewportSize({ width: windowWidth, height: 900 })
  await page.goto(url)
  await page.waitForSelector("html[data-harness-ready]", { timeout: 15000 })
  if (width) {
    await page.evaluate((px) => {
      const panel = document.getElementById("harness-panel")
      for (const key of ["width", "minWidth", "maxWidth"]) panel.style[key] = `${px}px`
    }, width)
  }

  if (tab) {
    const shown = await page.evaluate(
      (label) => window.__panelHarness.handle.showTab(label),
      tab
    )
    if (!shown) throw new Error(`no tab named ${tab} — the strip has Design, Changes and Code`)
    // The pane repaints on the frame after the click, and the outbox subscribes
    // to two stores that announce separately.
    await page.waitForTimeout(150)
    console.log(`Tab       ${tab}`)
    // A scene's own presses (open the run card's log, arm Undo, press Send).
    const pressed = await page.evaluate(() => window.__panelHarness.handle.afterShow?.())
    if (pressed?.length) console.log(`Pressed   ${pressed.join(", ")}`)
  }

  if (flags.has("--expand")) {
    const opened = await page.evaluate(() => window.__panelHarness.handle.expandAll())
    await page.waitForTimeout(120)
    console.log(`Expanded  ${opened.length ? opened.join(", ") : "nothing was folded"}`)
  }

  if (collapseTitles.length) {
    const folded = await page.evaluate(
      (titles) => window.__panelHarness.handle.collapse(titles),
      collapseTitles
    )
    console.log(`Collapsed ${folded.length ? folded.join(", ") : "nothing matched"}`)
  }

  if (focusSelector) {
    // Focused the way a keyboard does, so :focus-visible matches as it would.
    const focused = await page.evaluate((selector) => {
      const node = document.querySelector(selector)
      if (!node) return false
      node.focus({ preventScroll: true })
      return document.activeElement === node
    }, focusSelector)
    if (!focused) throw new Error(`nothing to focus at ${focusSelector}`)
    await page.waitForTimeout(80)
    console.log(`Focused   ${focusSelector}`)
  }

  // Grow the window until the whole panel is on screen: the tab pane is a
  // scroller, and a clipped screenshot is not something you can measure against
  // a Figma frame.
  const needed = await page.evaluate(() => window.__panelHarness.handle.contentHeight())
  const height = Math.max(900, Math.min(needed, 6000))
  await page.setViewportSize({ width: windowWidth, height })
  await page.waitForTimeout(120)

  // The Spacing box: rest the pointer where the scene says, then print each
  // cell's text, state and whether the text is cut, which no picture proves.
  if (scene === "box-model-peek") await page.hover('[data-de-field="box.padding.left"]')
  if (scene === "box-model-all") await page.hover(".de-box", { position: { x: 4, y: 4 } })
  if (scene?.startsWith("box-model")) {
    await page.waitForTimeout(150)
    const cells = await page.evaluate(() =>
      [...document.querySelectorAll(".de-box-cell")].map((cell) =>
        `${cell.getAttribute("aria-label")}=${cell.value}(${cell.getAttribute("data-de-state")}${cell.scrollWidth > cell.clientWidth ? ", CUT" : ""})`
      )
    )
    console.log(`Cells     ${cells.join(" ")}`)
    measurements.boxCells = cells
  }
  // A colour popover scene presses after the last resize: a resize closes the popover.
  if (scene?.startsWith("color-popover")) {
    const opened = await page.evaluate(() => window.__panelHarness.handle.openColor())
    await page.waitForTimeout(120)
    console.log(`Opened    ${opened.join(", ")}`)
  }

  sections = await page.evaluate(() => window.__panelHarness.handle.sectionTitles())
  measurements.viewport = { width: windowWidth, height }
  measurements.inspectorWidth = width ?? await page.evaluate(() => window.__panelHarness.handle.inspectorWidth)
  measurements.reducedMotion = reducedMotion
  measurements.pinArc = await page.evaluate(() => {
    const pin = document.querySelector('.de-ann-marker[data-de-pin="working"]')
    if (!pin) return null
    const arc = getComputedStyle(pin, "::after")
    return { content: arc.content, animationName: arc.animationName, borderTopColor: arc.borderTopColor, borderRightColor: arc.borderRightColor }
  })
  const measureRunCard = () => page.evaluate(() => {
    const card = document.querySelector(".de-run:not([hidden])")
    if (!card) return null
    const box = (selector) => {
      const node = card.querySelector(selector)
      if (!node || node.hidden || getComputedStyle(node).display === "none") return null
      const b = node.getBoundingClientRect()
      return { width: Math.round(b.width), text: node.textContent, title: node.title || null }
    }
    const head = card.querySelector(".de-run-head")
    const panelBox = document.getElementById("harness-panel").getBoundingClientRect()
    const cardBox = card.getBoundingClientRect()
    return {
      width: Math.round(cardBox.width),
      // Where the card sits in the panel's shot, in CSS px, so a crop can find it.
      top: Math.round(cardBox.top - panelBox.top),
      height: Math.round(cardBox.height),
      name: box(".de-run-name"),
      time: box(".de-run-time"),
      headOverflow: head.scrollWidth - head.clientWidth,
      // The toggle gives way to the controls; past its floor its words run
      // under them. Positive is how far they do.
      toggleOverflow: (() => { const t = card.querySelector(".de-run-toggle"); return t.scrollWidth - t.clientWidth })(),
      line: { live: card.querySelector(".de-run-line").getAttribute("aria-live"), status: card.querySelector('[role="status"]')?.textContent ?? null },
      // Each proof row's parts: where it sits, how wide it shows, and whether
      // its text is cut (scroll wider than client). Hidden is a part that
      // drew nothing, such as a folder stub that dropped out.
      proof: [...card.querySelectorAll(".de-run-proof-row")].map((row) => {
        const rowBox = row.getBoundingClientRect()
        const part = (selector) => {
          const node = row.querySelector(selector)
          if (!node) return null
          const b = node.getBoundingClientRect()
          // The place's wrapper is `display: contents` and has no box: measure against the row.
          const parent = (getComputedStyle(node.parentElement).display === "contents" ? row : node.parentElement).getBoundingClientRect()
          const shown = b.width > 0 && b.top < parent.bottom && b.bottom > parent.top
          // `whole`: the part paints its full text, neither cut by CSS at its
          // edge nor cut in its middle by the card (`data-de-full` is the full value).
          const full = node.dataset.deFull ?? node.textContent
          const cut = node.scrollWidth > node.clientWidth + 1
          return { text: node.textContent, full, whole: shown && !cut && node.textContent === full, left: Math.round(b.left - rowBox.left), top: Math.round(b.top - rowBox.top), width: Math.round(b.width), height: Math.round(b.height), lineHeight: getComputedStyle(node).lineHeight, cut, shown }
        }
        return {
          height: Math.round(rowBox.height),
          dir: part(".de-run-proof-dir"),
          file: part(".de-run-proof-file"),
          old: part(".de-run-proof-old"),
          now: part(".de-run-proof-new") ?? part(".de-run-proof-one"),
          // Room for this many mono characters on a wrapped line (the row less its indent).
          room: (() => {
            const file = row.querySelector(".de-run-proof-file")
            const ch = file && file.textContent ? file.getBoundingClientRect().width / file.textContent.length : 0
            return ch ? Math.floor((row.clientWidth - (parseFloat(getComputedStyle(row).paddingInlineStart) || 0)) / ch + 0.01) : null
          })(),
        }
      }),
      // The open log's lines, as painted: its steps and its empty line.
      log: (() => {
        const log = card.querySelector(".de-run-log")
        if (!log || log.hidden) return null
        const empty = card.querySelector(".de-run-log-empty")
        return {
          steps: [...card.querySelectorAll(".de-run-step-title")].map((node) => node.textContent),
          empty: empty && !empty.hidden && getComputedStyle(empty).display !== "none" ? empty.textContent : null,
        }
      })(),
    }
  })
  measurements.runCard = await measureRunCard()
  measurements.sections = sections
  // A pins scene has a note whose element is gone, and the canvas marks it
  // only once the page has settled and it missed twice (about 3.5 s).
  if (scene?.startsWith("pins")) await page.waitForTimeout(4500)
  // The drawing scenes draw with the real mouse, a sample about every 10ms
  // as a hand moves, then type the words (and Save with Enter).
  if (scene?.startsWith("pins-drawing")) {
    const plan = await page.evaluate(() => window.__panelHarness.handle.drawingPlan())
    for (const drawing of plan) {
      for (const stroke of drawing.strokes) {
        await page.mouse.move(...stroke[0])
        await page.mouse.down()
        for (const point of stroke.slice(1)) {
          await page.mouse.move(...point)
          await page.waitForTimeout(8)
        }
        await page.mouse.up()
        await page.waitForTimeout(60)
      }
      await page.keyboard.type(drawing.comment)
      if (drawing.save) await page.keyboard.press("Enter")
      await page.waitForTimeout(120)
    }
    // Off the page, so no hover outline is in the picture.
    await page.mouse.move(1090, 890)
    await page.waitForTimeout(300)
    console.log(`Drew      ${plan.length} drawings`)
    // A row's tooltip is a native title no picture shows: printed instead,
    // with the pins' titles, which follow it.
    const titles = await page.evaluate(() => ({
      rows: [...document.querySelectorAll("#harness-panel .de-ann-item--note .de-ann-item-line")].map((line) => line.title),
      pins: [...document.querySelectorAll(".de-ann-marker")].filter((pin) => pin.style.display !== "none").map((pin) => pin.title),
    }))
    measurements.drawingTitles = titles
    for (const title of titles.rows) console.log(`Row title ${JSON.stringify(title)}`)
    for (const title of titles.pins) console.log(`Pin title ${JSON.stringify(title)}`)
  }

  for (const theme of THEMES) {
    await page.evaluate((next) => window.__panelHarness.handle.applyTheme(next), theme)
    // A field's 150ms background tween runs on a theme switch; the popover's value field is in the shot.
    await page.waitForTimeout(scene?.startsWith("color-popover") ? 250 : 80)

    const name = [state, scene, width && `w${width}`, windowWidth !== 1100 && `window${windowWidth}`, focusSelector && "focus", reducedMotion && "reduce", accent].filter(Boolean).join("-")
    const shot = path.join(OUT, name ? `panel-${name}-${theme}.png` : `panel-${theme}.png`)
    // The pins scene is about the canvas, so the board is the picture; with
    // --tab it is that tab's rows. The spacing scene pictures its own board.
    const region = scene === "box-model-peek" || scene === "box-model-all" || scene === "rulers" ? "#harness-rail" : scene === "spacing-snap" ? "#harness-spacing" : "#harness-panel"
    // A colour popover reaches over the canvas: the shot is the panel and the popover together.
    const clip = scene?.startsWith("color-popover")
      ? await page.evaluate(() => {
          const boxes = ["#harness-panel", ".de-token-popover"].map((selector) => document.querySelector(selector)?.getBoundingClientRect()).filter(Boolean)
          const left = Math.min(...boxes.map((b) => b.left))
          const top = Math.min(...boxes.map((b) => b.top))
          return { x: left, y: top, width: Math.max(...boxes.map((b) => b.right)) - left, height: Math.max(...boxes.map((b) => b.bottom)) - top }
        })
      : null
    if (clip) await page.screenshot({ path: shot, clip })
    else await page.locator(scene?.startsWith("pins") && !tab ? "#harness-pins" : region).screenshot({ path: shot })
    written.push(shot)

    measurements.themes[theme] = await page.evaluate(() => window.__panelHarness.measure())
    // The run card again in each theme, so a check of its proof rows holds in both.
    measurements.themes[theme].runCard = await measureRunCard()
  }
  // One file per state as well, so a before/after report can place markers on
  // the boxes each state actually rendered.
  if (state) fs.writeFileSync(path.join(OUT, `measurements-${state}.json`), JSON.stringify(measurements))
  }

  const jsonPath = path.join(OUT, "measurements.json")
  fs.writeFileSync(jsonPath, JSON.stringify(measurements, null, 1))

  const summary = {
    generatedAt: measurements.generatedAt,
    sections,
    dark: measurements.themes.dark ? digest(measurements.themes.dark.rows) : null,
    light: measurements.themes.light ? digest(measurements.themes.light.rows) : null,
  }
  const summaryPath = path.join(OUT, "summary.json")
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 1))

  await browser.close()

  for (const file of written) console.log(`Shot      ${file}`)
  console.log(`Measured  ${jsonPath} (${(measurements.themes.dark ?? measurements.themes.light).rows.length} elements per theme)`)
  console.log(`Summary   ${summaryPath}`)
  console.log(`Sections  ${sections.join(", ")}`)
  if (consoleErrors.length) {
    console.log("Console:")
    for (const line of [...new Set(consoleErrors)].slice(0, 10)) console.log(`  ${line}`)
  }

  if (flags.has("--open")) execFileSync("open", [htmlPath])
}

await main()
