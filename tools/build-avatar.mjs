#!/usr/bin/env node
/**
 * Writes the icon files that show the avatar, from `src/core/avatar.ts`, so
 * none of them can drift from the module:
 *
 *   desktop/mac/icons/app-icon.svg  the Mac app Dock icon (hero tile)
 *   runtime/favicon.svg             the tab icon, drawn for 16 and 32 px
 *   tools/icons/legacy-glyphs.json  its `Cursor` entry: the toolbar's pointer glyph
 *
 * The PNGs and `mark.svg` come from these two by `desktop/mac/make-icons.mjs`,
 * which needs a browser, so this tool does not write them.
 *
 *   node tools/build-avatar.mjs          # rewrite the files
 *   node tools/build-avatar.mjs --check  # fail if a file is out of date
 */

import { build } from "esbuild"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))

/** The default accent. A file has no stylesheet, so its tones are literals. */
const ACCENT = "#4a5df9"

/**
 * The avatar module and the accent ramp, bundled in memory and imported. The
 * module is TypeScript and Node has no loader for it; `dist/avatar.mjs` is not
 * used because a bare checkout has not built it yet when `verify` runs.
 */
export async function loadAvatar() {
  const result = await build({
    stdin: {
      contents: `export * from "./src/core/avatar.ts"\nexport { accentRamp } from "./src/core/accent-colors.ts"`,
      resolveDir: root,
      loader: "ts",
    },
    absWorkingDir: root,
    tsconfig: path.join(root, "tsconfig.json"),
    bundle: true,
    format: "esm",
    platform: "neutral",
    write: false,
    logLevel: "warning",
  })
  const url = `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  return import(url)
}

/**
 * The tab icon is the bare avatar, drawn for 16 px and kept readable at 32: a
 * browser scales one viewBox to either. Three choices come from rendering it
 * at 16 and 32 px on a light and a dark tab strip:
 *   - the coat is drawn at the 16 px level (`size: 16`), whose eyes are bigger
 *     in proportion than the 32 px level's, so both pupils show at 16 px;
 *   - the view keeps 10 units of margin instead of the usual 50, so the
 *     animal fills the square. `edge` was tried and left out: at 16 px its
 *     hairline blurs into a boxy outline;
 *   - the view is the body's bounding box (`"box"`), not the optical middle
 *     every other drawing sits on: a tab icon sits in no tile or button, so
 *     nothing shows it off-center, and the box holds the largest animal.
 * The file carries no width or height; the browser sizes it.
 */
const FAVICON_MARGIN = 10

const GLYPHS = "tools/icons/legacy-glyphs.json"

/**
 * The toolbar's pointer glyph (`Cursor`) is the avatar's `point` glyph, kept
 * with the other drawings that are not Phosphor's. Only that one entry is
 * rewritten; `node tools/build-icons.mjs` then draws it into
 * `src/core/icons.ts`. The outline is the silhouette at 18 units, which the
 * kept family's 2-unit stroke paints 20 across, with two filled eyes drawn
 * for a stroked silhouette (`outline`), so ground parts them from the stroke.
 * The filled weight is the silhouette at 20 with the eyes cut out and no
 * stroke, so the stroke a pressed button adds can never close them.
 * `test/icon-cases.mjs` compares the drawn glyph with the module too.
 */
export const CURSOR_INK = { outline: 18, filled: 20 }

function bakeGlyph({ avatarGlyph }) {
  const file = path.join(root, GLYPHS)
  const glyphs = JSON.parse(fs.readFileSync(file, "utf8"))
  const outline = avatarGlyph("point", 24, CURSOR_INK.outline, true)
  const filled = avatarGlyph("point", 24, CURSOR_INK.filled)
  glyphs.Cursor = {
    origin: "avatar/point",
    shapes: [["path", { d: outline.body, fill: "none" }], ...outline.eyes.map((d) => ["path", { d, fill: "currentColor", stroke: "none" }])],
    filled: [["path", { d: filled.body + filled.eyes.join(""), "fill-rule": "evenodd", fill: "currentColor", stroke: "none" }]],
    blink: {
      outlineEyes: outline.eyes,
      outlineShut: outline.shut,
      filledOpen: filled.body + filled.eyes.join(""),
      filledShut: filled.body + filled.shut.join(""),
    },
  }
  // One space of indent: the form the file is kept in, so only this entry changes.
  return JSON.stringify(glyphs, null, 1) + "\n"
}

/** Every generated file: repository path to its text. */
export async function render() {
  const { avatarSvg, avatarView, accentRamp } = await loadAvatar()
  const tones = accentRamp(ACCENT)
  const full = avatarView("point", "box")
  const view = { x: full.x + 50 - FAVICON_MARGIN, y: full.y + 50 - FAVICON_MARGIN, size: full.size - 100 + 2 * FAVICON_MARGIN }
  const app = avatarSvg({ form: "point", tile: true, size: 1024, tones, id: "app" })
  const fav = avatarSvg({ form: "point", size: 16, view, tones, id: "fav" })
    .replace(/ width="16"/, "")
    .replace(/ height="16"/, "")
  const note = (text) => `<!-- ${text} -->\n`
  return {
    [GLYPHS]: bakeGlyph(await loadAvatar()),
    "desktop/mac/icons/app-icon.svg":
      note("Generated by tools/build-avatar.mjs from src/core/avatar.ts: the Mac app Dock icon, a full-bleed 1024 px square that macOS rounds. Do not edit; run `node tools/build-avatar.mjs`. desktop/mac/make-icons.mjs renders the PNG icons from it.") +
      app +
      "\n",
    "runtime/favicon.svg":
      note("Generated by tools/build-avatar.mjs from src/core/avatar.ts: the tab icon, drawn for 16 and 32 px. Do not edit; run `node tools/build-avatar.mjs`. desktop/mac/make-icons.mjs copies it to desktop/mac/icons/mark.svg.") +
      fav +
      "\n",
  }
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const files = await render()
  if (process.argv.includes("--check")) {
    const stale = Object.entries(files).filter(([file, text]) => {
      const full = path.join(root, file)
      return !fs.existsSync(full) || fs.readFileSync(full, "utf8") !== text
    })
    if (stale.length) {
      for (const [file] of stale) console.error(`STALE ${file} — run \`node tools/build-avatar.mjs\``)
      process.exit(1)
    }
    console.log(`PASS ${Object.keys(files).join(", ")} match src/core/avatar.ts`)
  } else {
    for (const [file, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(root, file), text)
      console.log(`Wrote ${file} (${Buffer.byteLength(text)} bytes)`)
    }
  }
}
