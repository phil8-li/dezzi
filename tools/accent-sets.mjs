#!/usr/bin/env node
/**
 * Derives the primitive colors each accent's roles are built from, per theme.
 *
 * `ACCENT_SETS` in `src/core/tokens.ts` is a literal table, so the editor
 * computes nothing at boot and a reviewer reads the colors where they live.
 * This is the code that wrote it: `test/accent-cases.mjs` runs `accentSets()`
 * and fails when the table and the rules below disagree, so a table edited by
 * hand cannot drift from the floors it was derived under.
 *
 *   node tools/accent-sets.mjs          # print the table as TypeScript
 *   node tools/accent-sets.mjs --ratios # the measured ratios, as Markdown
 *
 * Every lightness move is taken in OKLCH, so the hue holds; chroma is given up
 * only where sRGB cannot show the color, as `accentRamp` does. Indigo is not
 * derived: it is the palette the product shipped with, and its entries are the
 * literals in `tokens.ts`.
 */

import { parseColor, ratio } from "./contrast.mjs"

/** The theme's chrome ground and raised surface, as the palette writes them. */
export const GROUNDS = {
  dark: { ground: "#171717", raised: "color-mix(in srgb, #ffffff 12%, #171717)", raisedHover: "color-mix(in srgb, #ffffff 16%, #171717)" },
  light: { ground: "#ffffff", raised: "#ffffff", raisedHover: "#f8f9f9" },
}
/** The near-black ink of the light theme, and of a light accent's fill. */
export const DARK_INK = "#0c1014"
export const WHITE = "#ffffff"

/** The contrast floors, and the margin each search keeps above them. */
export const FLOORS = { ring: 3, text: 4.5, fill: 4.5 }
const MARGIN = 0.05
/** The light field under the pointer, the darkest control ground a ring marks. */
const FIELD_HOVER = "#e9edf0"
/** The ring's aim in each theme: indigo's own strength in dark (6.0 on the ground). */
const RING_AIM = { dark: 6.0, light: 4.5 }
/** The most a fill may darken to carry white before it takes dark ink instead. */
const MAX_FILL_DROP = 0.1
/** Indigo's light tint, `#ebf1ff`: its lightness, and its chroma as a share of the accent's. */
const TINT = { from: "#ebf1ff", of: "#4a5df9" }

const mix = (a, percent, b) => `color-mix(in srgb, ${a} ${percent}%, ${b})`
const solid = (value) => parseColor(value, new Map())
export const contrast = (a, b) => ratio(solid(a), solid(b))

/* ---------- OKLCH ---------- */

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

export function oklch(hex) {
  const d = hex.replace("#", "")
  const r = toLinear(parseInt(d.slice(0, 2), 16) / 255)
  const g = toLinear(parseInt(d.slice(2, 4), 16) / 255)
  const b = toLinear(parseInt(d.slice(4, 6), 16) / 255)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { L, C: Math.hypot(A, B), H: Math.atan2(B, A) }
}

function linear(L, C, H) {
  const a = C * Math.cos(H)
  const b = C * Math.sin(H)
  const x = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const y = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const z = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ]
}

/** A color at lightness `L` in the hue `H`, with chroma given up only to stay in sRGB. */
export function tone(L, C, H) {
  L = Math.min(0.99, Math.max(0.05, L))
  let rgb = linear(L, C, H)
  for (let i = 0; i < 80 && rgb.some((n) => n < -0.0005 || n > 1.0005); i++) {
    C *= 0.97
    rgb = linear(L, C, H)
  }
  return "#" + rgb.map((n) => Math.round(255 * toSrgb(Math.min(1, Math.max(0, n)))).toString(16).padStart(2, "0")).join("")
}

/**
 * The first lightness along `direction` (+1 lighter, -1 darker) from the
 * accent's own at which `passes` holds, in steps of 0.0025. Null when none does
 * within `limit`.
 */
function walk({ L, C, H }, direction, passes, limit = 1) {
  for (let step = 0; step * 0.0025 <= limit + 1e-9; step++) {
    const hex = tone(L + direction * step * 0.0025, C, H)
    if (passes(hex)) return hex
  }
  return null
}

/* ---------- the sets ---------- */

/**
 * The fill and its ink, the same in both themes.
 *
 * White ink when the accent reaches 4.5:1 under white after its lightness drops
 * by at most 0.10. Past that the darkened fill no longer reads as the accent (a
 * yellow button turns brown), so the fill stays the accent and takes the dark
 * ink instead. The hover, 14% ink over the fill, must hold the same floor.
 */
export function fillFor(hex) {
  const floor = FLOORS.fill + MARGIN
  const holds = (fill, ink) => contrast(fill, ink) >= floor && contrast(mix(DARK_INK, 14, fill), ink) >= floor
  const white = walk(oklch(hex), -1, (fill) => holds(fill, WHITE), MAX_FILL_DROP)
  if (white) return { fill: white, on: WHITE }
  if (!holds(hex, DARK_INK)) throw new Error(`${hex}: neither white nor ${DARK_INK} reaches 4.5:1 on the fill`)
  return { fill: hex, on: DARK_INK }
}

/** The soft (selected) surface the theme builds from a set. */
export const softOf = (theme, set) => (theme === "dark" ? mix(set.fill, 28, GROUNDS.dark.ground) : set.tint)

export function accentSet(hex) {
  const base = oklch(hex)
  const { fill, on } = fillFor(hex)
  const sets = {}

  // Dark: lighter is stronger. The ring aims for indigo's 6:1 on the ground and
  // the text clears 4.5:1 on the ground, a raised card and the soft surface.
  {
    // The raised hover is the toast's Undo under the pointer (editor and start screen).
    const { ground, raised, raisedHover } = GROUNDS.dark
    const soft = mix(fill, 28, ground)
    const ringOk = (c) => contrast(c, ground) >= RING_AIM.dark
    const ring = contrast(hex, ground) >= RING_AIM.dark ? hex : walk(base, +1, ringOk)
    const textOk = (c) => [ground, raised, raisedHover, soft].every((g) => contrast(c, g) >= FLOORS.text + MARGIN)
    const text = textOk(ring) ? ring : walk(oklch(ring), +1, textOk)
    sets.dark = { ring, fill, on, text }
  }

  // Light: darker is stronger. One tint step of the accent, then a ring and a
  // text ink that hold on the paper and on that tint.
  {
    const { ground, raisedHover } = GROUNDS.light
    const t = oklch(TINT.from)
    const tint = tone(t.L, base.C * (t.C / oklch(TINT.of).C), base.H)
    // The ring also marks a pressed control on a hovered field (`#e9edf0`).
    const ringOk = (c) => [ground, FIELD_HOVER].every((g) => contrast(c, g) >= RING_AIM.light + MARGIN)
    const ring = ringOk(hex) ? hex : walk(base, -1, ringOk)
    const textOk = (c) => [ground, raisedHover, tint].every((g) => contrast(c, g) >= FLOORS.text + MARGIN)
    const text = textOk(ring) ? ring : walk(oklch(ring), -1, textOk)
    sets.light = { ring, fill, on, text, tint }
  }

  // A fill that takes dark ink is too light to mark white paper (a note pin
  // whose element is gone is a white disc on the page in both themes), so it
  // names the light text ink for that. A white-ink fill already holds 4.5:1
  // on white and needs no second ink.
  if (on === DARK_INK) {
    sets.dark.mark = sets.light.text
    sets.light.mark = sets.light.text
  }
  return sets
}

/** Every accent but the default, in list order. */
export function accentSets(accents, defaultId = "indigo") {
  return Object.fromEntries(accents.filter((a) => a.id !== defaultId).map((a) => [a.id, accentSet(a.hex)]))
}

/* ---------- the CLI ---------- */

async function loadAccents() {
  const { build } = await import("esbuild")
  const { fileURLToPath } = await import("node:url")
  const out = await build({
    entryPoints: [fileURLToPath(new URL("../src/core/accent-colors.ts", import.meta.url))],
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  })
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { ACCENT_COLORS, DEFAULT_ACCENT } = await loadAccents()
  const sets = accentSets(ACCENT_COLORS, DEFAULT_ACCENT)
  if (process.argv.includes("--ratios")) {
    // The measured ratios, as a Markdown table, for a review. Indigo's row uses its literals.
    const indigo = {
      dark: { ring: "#798cff", fill: "#4a5df9", on: WHITE, text: "#90a3ff" },
      light: { ring: "#3849da", fill: "#3849da", on: WHITE, text: "#3849da", tint: "#ebf1ff" },
    }
    console.log("| accent | theme | ring | ring:ground | fill / ink | ink:fill | ink:hover | text | text min (ground, raised, raised hover, soft) | tint | mark:white |")
    console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for (const [id, set] of [["indigo", indigo], ...Object.entries(sets)]) {
      for (const theme of ["dark", "light"]) {
        const p = set[theme]
        const { ground, raised, raisedHover } = GROUNDS[theme]
        const soft = softOf(theme, p)
        const textMin = Math.min(...[ground, raised, raisedHover, soft].map((g) => contrast(p.text, g)))
        console.log(`| ${id} | ${theme} | ${p.ring} | ${contrast(p.ring, ground)} | ${p.fill} / ${p.on} | ${contrast(p.on, p.fill)} | ${contrast(p.on, mix(DARK_INK, 14, p.fill))} | ${p.text} | ${textMin} | ${p.tint ?? "–"} | ${p.mark ? contrast(p.mark, WHITE) : "–"} |`)
      }
    }
    process.exit(0)
  }
  const line = (set) => `{ ${Object.entries(set).map(([k, v]) => `${k}: "${v}"`).join(", ")} }`
  for (const [id, set] of Object.entries(sets)) {
    console.log(`  ${id}: {\n    dark: ${line(set.dark)},\n    light: ${line(set.light)},\n  },`)
  }
}
