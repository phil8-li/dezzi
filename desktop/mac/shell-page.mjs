/**
 * The desk shell: one window, a tab strip in the title bar, an iframe per tab.
 *
 * Self-contained on purpose (inline CSS and JS, no build step): the page is
 * served by a LaunchAgent from a checkout other people are editing, and it must
 * keep working when src/ is mid-change or dist/ is stale.
 *
 * Framing was checked, not assumed: neither runtime/start-screen.mjs, the
 * editor proxy (runtime/launcher.mjs, react-rewrite-cli) nor server/routes.mjs
 * sends X-Frame-Options or a CSP frame-ancestors, so the start screen and every
 * editor proxy load directly in an iframe. Every frame is on localhost, the
 * host name apps treat as their dev host (an app on 127.0.0.1 can show its
 * signed-out screen instead of itself), and so is this page
 * (runtime/mac-desk.mjs). A frame on another site than its parent gets no
 * SameSite=Lax cookie and partitioned storage, so an app with cookie sign-in
 * showed as signed out here while the page was on 127.0.0.1.
 */

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Every glyph in the strip is a 20px title-bar icon in symbols/ (see the
 * README there): 20px in a strip button and 16px inside a tab, the size of a
 * favicon.
 */
const SYMBOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "symbols")
export const GLYPHS = Object.fromEntries(
  ["add", "close", "folder", "grid_view", "refresh", "update", "web_asset"].map((name) => [
    name,
    fs.readFileSync(path.join(SYMBOLS, `${name}.svg`), "utf8").match(/<path d="([^"]+)"/)[1],
  ])
)

/**
 * The paints the desk shares with Home, which shows in a frame inside it: the
 * accent button (an archived app's Restore) and the toast. Both come from the
 * chrome tokens, as runtime/start-screen-style.mjs takes them, so one action
 * wears one hue and one toast one look in the same window. White 12px text on
 * the accent text surface is 4.97:1, and 6.1:1 on its hover rung.
 *
 * The page stays self-contained (see the top of this file): when dist/ was
 * never built, or predates a role, the token's own value stands in. The
 * literals below are the tokens' values, and desk-cases checks they still are.
 * A token is `var(--de-…, value)`; no --de- property is set here, so the
 * browser paints the value.
 */
export const HOME_PAINT_FALLBACK = {
  accentSurface: "var(--de-color-accent-surface-text, #4a5df9)",
  accentSurfaceHover: "var(--de-color-accent-surface-text-hover, color-mix(in srgb, #0c1014 14%, #4a5df9))",
  onAccent: "var(--de-color-on-accent, #ffffff)",
  accentText: "var(--de-color-accent-text, #90a3ff)",
  raised: "var(--de-color-bg-raised, color-mix(in srgb, #ffffff 12%, #171717))",
  raisedHover: "var(--de-color-bg-raised-hover, color-mix(in srgb, #ffffff 16%, #171717))",
  shadowPopover: "0 14px 44px var(--de-shadow-cast, rgba(0,0,0,0.36)), 0 0 0 1px var(--de-shadow-ring, color-mix(in srgb, #ffffff 8%, transparent)), inset 0 1px 0 var(--de-shadow-rim, color-mix(in srgb, #ffffff 10%, transparent))",
  radiusMenu: "16px",
  weightValue: 500,
}

export function homePaint(tokens) {
  const color = tokens?.color ?? {}
  const pick = (value, key) => (typeof value === "string" || typeof value === "number" ? value : HOME_PAINT_FALLBACK[key])
  return {
    accentSurface: pick(color.accentSurfaceText, "accentSurface"),
    accentSurfaceHover: pick(color.accentSurfaceTextHover, "accentSurfaceHover"),
    onAccent: pick(color.onAccent, "onAccent"),
    accentText: pick(color.accentText, "accentText"),
    raised: pick(color.bgRaised, "raised"),
    raisedHover: pick(color.bgRaisedHover, "raisedHover"),
    shadowPopover: pick(tokens?.shadow?.popover, "shadowPopover"),
    radiusMenu: pick(tokens?.radius?.["3xl"], "radiusMenu"),
    weightValue: pick(tokens?.type?.weightValue, "weightValue"),
  }
}

/**
 * The desk in light mode: Chrome's light frame, in the chrome tokens' light
 * column (src/core/tokens.ts). The strip is the darker step and the selected
 * tab is Home's light ground (bg-sunken), so the tab runs into the page under
 * it as the dark one does. Inks are the light ink at the alphas that keep the
 * dark theme's ratios on the strip: names 6.3:1 (dark 7.3:1), a stopped or
 * archived name 3.9:1 (dark 3.8:1). desk-cases measures each one.
 */
export const DESK_LIGHT = {
  ground: "#dce0e5",
  raised: "#ffffff",
  tab: "#f0f2f5",
  ink: "#0c1014",
  ink2: "rgba(12,16,20,.7)",
  ink3: "rgba(12,16,20,.55)",
  hair: "rgba(12,16,20,.08)",
  hair2: "rgba(12,16,20,.14)",
  accent: "#3849da",
  danger: "#c8000a",
  dangerWash: "color-mix(in srgb, #c8000a 12%, transparent)",
  dangerWash2: "color-mix(in srgb, #c8000a 20%, transparent)",
  dangerInk: "color-mix(in srgb, #0c1014 28%, #c8000a)",
  wash: "rgba(12,16,20,.06)",
  wash2: "rgba(12,16,20,.07)",
  wash3: "rgba(12,16,20,.1)",
  inkIdle: "rgba(12,16,20,.45)",
  cast: "rgba(0,0,0,.16)",
  accentWash: "color-mix(in srgb, #3849da 12%, transparent)",
  accentWash2: "color-mix(in srgb, #3849da 20%, transparent)",
  accentEdge: "color-mix(in srgb, #3849da 50%, transparent)",
  // Words on the accent wash (Update available): one rung darker than the
  // accent, the chrome's accent hover, so they clear 4.5:1 on the wash.
  accentInk: "color-mix(in srgb, #0c1014 14%, #3849da)",
  scrollbarThumb: "rgba(12,16,20,.26)",
  scrollbarThumbHover: "rgba(12,16,20,.45)",
}

/**
 * Dark-mode defaults for every color custom property the desk paints, used to
 * register `@property` rules so dark <-> light switches crossfade smoothly on
 * the same 250ms curve as the editor chrome below the strip.
 */
const DESK_COLOR_PROPERTIES = {
  "--ground": "#1a1a1a",
  "--raised": "#232323",
  "--tab": "#2a2a2a",
  "--page": "#1a1a1a",
  "--ink": "#ffffff",
  "--ink-2": "rgba(255,255,255,.62)",
  "--ink-3": "rgba(255,255,255,.4)",
  "--hair": "rgba(255,255,255,.08)",
  "--hair-2": "rgba(255,255,255,.14)",
  "--accent": "#7cc4f8",
  "--danger": "#f28b82",
  "--danger-wash": "color-mix(in srgb, #f28b82 16%, transparent)",
  "--danger-wash-2": "color-mix(in srgb, #f28b82 24%, transparent)",
  "--danger-ink": "#f28b82",
  "--wash": "rgba(255,255,255,.06)",
  "--wash-2": "rgba(255,255,255,.07)",
  "--wash-3": "rgba(255,255,255,.1)",
  "--ink-idle": "rgba(255,255,255,.31)",
  "--cast": "rgba(0,0,0,.36)",
  "--accent-wash": "rgba(12,140,233,.16)",
  "--accent-wash-2": "rgba(12,140,233,.26)",
  "--accent-edge": "rgba(124,196,248,.5)",
  "--accent-ink": "#7cc4f8",
  "--scrollbar-thumb": "rgba(255,255,255,.28)",
  "--scrollbar-thumb-hover": "rgba(255,255,255,.5)",
  "--de-color-accent-surface-text": "#4a5df9",
  "--de-color-accent-surface-text-hover": "color-mix(in srgb, #0c1014 14%, #4a5df9)",
  "--de-color-on-accent": "#ffffff",
  "--de-color-accent-text": "#90a3ff",
  "--de-color-bg-raised": "color-mix(in srgb, #ffffff 12%, #171717)",
  "--de-color-bg-raised-hover": "color-mix(in srgb, #ffffff 16%, #171717)",
  "--de-shadow-cast": "rgba(0,0,0,0.36)",
  "--de-shadow-ring": "color-mix(in srgb, #ffffff 8%, transparent)",
  "--de-shadow-rim": "color-mix(in srgb, #ffffff 10%, transparent)",
}

/**
 * Home's paints in light mode: the chrome's light values of the roles
 * HOME_PAINT_FALLBACK names, declared under their --de- names so the same
 * var() references paint light. From dist/tokens.mjs when it is built; these
 * literals stand in when it is not, and desk-cases checks they still match.
 */
export const HOME_LIGHT_FALLBACK = {
  "--de-color-accent-surface-text": "#3849da",
  "--de-color-accent-surface-text-hover": "color-mix(in srgb, #0c1014 14%, #3849da)",
  "--de-color-on-accent": "#ffffff",
  "--de-color-accent-text": "#3849da",
  "--de-color-bg-raised": "#ffffff",
  "--de-color-bg-raised-hover": "#f8f9f9",
  "--de-shadow-cast": "rgba(0,0,0,0.12)",
  "--de-shadow-ring": "color-mix(in srgb, #0c1014 7%, transparent)",
  "--de-shadow-rim": "rgba(255,255,255,0)",
}

export function homeLight(declarations) {
  const theirs = new Map()
  if (typeof declarations === "function") {
    for (const line of declarations("light", "").split("\n")) {
      const at = line.indexOf(": ")
      if (at > 0) theirs.set(line.slice(0, at), line.slice(at + 2).replace(/;$/, ""))
    }
  }
  return Object.fromEntries(Object.entries(HOME_LIGHT_FALLBACK).map(([name, value]) => [name, theirs.get(name) ?? value]))
}

let loadedTokens = null
let loadedDeclarations = null
// The accent list and its values, from the same bundle; null when it was never
// built, and the page is then indigo only, as it was before accents.
let ACCENTS = null
try {
  const kit = await import("../../dist/tokens.mjs")
  ;({ tokens: loadedTokens, themeDeclarations: loadedDeclarations } = kit)
  if (kit.ACCENT_COLORS && kit.ACCENT_SETS && typeof kit.accentDeclarations === "function") ACCENTS = kit
} catch {
  loadedTokens = null
}

/**
 * The avatar (src/core/avatar.ts) for the boot sheet and the offline page.
 * A clone that never built has no dist/avatar.mjs, and those pages then keep
 * the mark and the spinner they had before it.
 */
let AVATAR_KIT = null
try {
  const kit = await import("../../dist/avatar.mjs")
  if (typeof kit.avatarSvg === "function" && typeof kit.avatarCss === "function" && typeof kit.avatarClientJs === "function") AVATAR_KIT = kit
} catch {
  AVATAR_KIT = null
}

/**
 * The accent a page renders in: a stored id the list knows, else the default.
 * Null when there is no accent list (dist/ never built): the page is then
 * painted as it always was.
 */
export function deskAccent(stored, kit = ACCENTS) {
  if (!kit) return null
  return kit.isAccentId(stored) ? stored : kit.DEFAULT_ACCENT
}

/**
 * The desk's own accent roles for one accent and theme, beside the chrome's
 * roles that Home's paints read (accentDeclarations).
 *
 * The ring is the accent's ring for the theme, as `--accent` is today. Dark
 * keeps today's recipe: the washes are the darker fill at 16% and 26% (today's
 * are #0c8ce9, a darker blue than the #7cc4f8 ring) and the words on them are
 * the lighter text rung. Light keeps today's mixes of the ring (12%, 20%, 50%),
 * but the words take the text rung darkened by 28%, not the ring by 14%: every
 * other accent's light ring is about 3.4:1 on the strip, against indigo's 5:1,
 * and the 14% mix left Update available under 4.5:1 on its wash.
 * desk-cases measures every pair for every accent.
 */
function deskAccentRoles(id, theme, kit = ACCENTS) {
  const set = kit.ACCENT_SETS[id][theme]
  const wash = theme === "dark" ? [set.fill, 16, 26] : [set.ring, 12, 20]
  return {
    "--accent": set.ring,
    "--accent-wash": `color-mix(in srgb, ${wash[0]} ${wash[1]}%, transparent)`,
    "--accent-wash-2": `color-mix(in srgb, ${wash[0]} ${wash[2]}%, transparent)`,
    "--accent-edge": `color-mix(in srgb, ${set.ring} 50%, transparent)`,
    "--accent-ink": theme === "dark" ? set.text : `color-mix(in srgb, ${DESK_LIGHT.ink} 28%, ${set.text})`,
  }
}

function accentBlock(id, theme, indent, kit = ACCENTS) {
  const own = Object.entries(deskAccentRoles(id, theme, kit)).map(([name, value]) => `${indent}${name}: ${value};`)
  return [...own, kit.accentDeclarations(id, theme, indent)].join("\n")
}

/** The stored Mac-app theme ("light" or "dark"), or null to follow the Mac's appearance. */
export function deskThemeChoice(stored) {
  return stored === "light" || stored === "dark" ? stored : null
}

/**
 * Every other accent's values, switched by `data-de-accent` on <html>, so a
 * pick re-colors the window without a reload. The default has no attribute
 * and no rule, so what the page paints for it does not change.
 */
function accentRules(kit = ACCENTS) {
  if (!kit) return ""
  const others = kit.ACCENT_COLORS.map((a) => a.id).filter((id) => id !== kit.DEFAULT_ACCENT)
  const rule = (selector, id, theme, indent) => `${indent}${selector} {\n${accentBlock(id, theme, indent + "  ", kit)}\n${indent}}`
  return (
    `  /* The other accents (deskAccentRoles). */\n` +
    `${others.map((id) => rule(`:root[data-de-accent="${id}"]`, id, "dark", "  ")).join("\n")}\n` +
    `${others.map((id) => rule(`:root[data-de-theme="light"][data-de-accent="${id}"]`, id, "light", "  ")).join("\n")}\n` +
    `  @media (prefers-color-scheme: light) {\n` +
    `${others.map((id) => rule(`:root[data-de-accent="${id}"]:not([data-de-theme="dark"])`, id, "light", "    ")).join("\n")}\n` +
    `  }\n`
  )
}

/** The avatar's tone properties for every accent, by id (avatarToneDeclarations). */
function accentTones(kit = ACCENTS) {
  if (!kit) return {}
  return Object.fromEntries(kit.ACCENT_COLORS.map((a) => [a.id, kit.avatarToneDeclarations(a.hex)]))
}

/** `data-de-theme`, `data-de-accent` and the avatar tones, as attributes of <html>. */
function rootAttributes(accent, theme = null, kit = ACCENTS) {
  const themeAttr = theme === "light" || theme === "dark" ? ` data-de-theme="${theme}"` : ""
  if (!kit || !accent) return themeAttr
  const accentAttr = accent === kit.DEFAULT_ACCENT ? "" : ` data-de-accent="${accent}"`
  return `${themeAttr}${accentAttr} style="${accentTones(kit)[accent]}"`
}

/**
 * How long the boot sheet stays on a fresh launch, from the page's start: the
 * launch greeting. Phil asked for a moment at launch ("have some animation
 * when launching the app to have some cool hero moments", 2026-12-05). With
 * no hold the sheet is gone about 0.2 s after first paint, because the desk is
 * already up when the window opens, and nobody sees the avatar at all. 900 ms
 * is the greeting and no more: the avatar arrives (520 ms), blinks twice (by
 * 780 ms) and looks at the person, then the sheet fades. An audit rated a
 * 1100 ms hold as a delay; this one is shorter, runs only in the app's first
 * window, and a press, a key or a scroll ends it at once. Set it to 0 to have
 * no hold.
 */
export const GREET_HOLD_MS = 900

/**
 * Optically balanced viewBox for the centered boot and offline sheets.
 * The standard optical view centers the eyes, which leaves the tilted wedge's
 * right wing 10px wider than its left leg over centered text; shifting the
 * viewBox right by 22 tile units (~3px at 92px) balances the painted silhouette
 * over the horizontal center axis without nudging at the call site with CSS.
 */
function centeredAvatarView(kit) {
  if (typeof kit.avatarView !== "function") return undefined
  const v = kit.avatarView("point")
  return { x: v.x + 22, y: v.y, size: v.size }
}

/**
 * The boot sheet's avatar: `point` at 92px over a subtle contact floor shadow
 * (matching the offline sheet) in place of the 56px mark and the spinner.
 * It is drawn in `greet`, the launch; the script after it shows the wait at
 * once instead when the window is not a fresh launch (a reload has ?window= in
 * its address, as `launched` reads it below) or the Mac asks for reduced
 * motion, so a reload never shows a frame of the arrival.
 */
function bootAvatar(kit) {
  const view = centeredAvatarView(kit)
  return `      <div class="av-stage" id="bootStage">
        ${kit.avatarSvg({ form: "point", size: 92, emotion: "greet", id: "deBoot", ...(view ? { view } : {}) })}
        <span class="av-shadow" aria-hidden="true"></span>
      </div>
      <script>${kit.avatarClientJs()}</script>
      <script>
        (function () {
          var still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
          if (still || new URLSearchParams(location.search).get("window")) document.querySelector("#boot .de-avatar").setAttribute("data-emotion", "think")
        })()
      </script>`
}

/**
 * With the avatar the card hangs from a fixed point near 45% optical vertical
 * center of the sheet (full lockup with CTA: 92 + 4 + 10 + 24 + 30 + 8 + 22 +
 * 24 + 36 = 250px, half 125px), centered over a soft floor shadow that grounds
 * the tilted wedge on the center axis. The avatar and heading hold one place
 * across states while a sentence, command, or button grow below. The sheet
 * leaves a fresh launch with a fade in the editor's exit timing (exit, 150ms,
 * easeExit); the page script sets `hidden` when it ends.
 */
function bootAvatarCss(kit) {
  return `  ${kit.avatarCss()}
  .card.av { align-self: start; margin-top: max(32px, calc((100vh - var(--strip-h) - 1px) * 0.45 - 125px)); }
  .av-stage { position: relative; display: inline-flex; flex-direction: column; align-items: center; margin: 0 auto 24px; }
  .card .de-avatar { display: block; position: relative; z-index: 1; margin: 0; pointer-events: bounding-box; }
  #boot .de-avatar * { pointer-events: none; }
  #boot .de-avatar:not([data-emotion="press"]) .de-av-body { transition: transform 280ms cubic-bezier(.22,1,.36,1); }
  #boot .de-avatar:not([data-emotion="press"]) .de-av-fx { transition: transform 300ms cubic-bezier(.22,1,.36,1); }
  #boot .de-avatar[data-av-settled][data-emotion="oops"] :is(.de-av-body, .de-av-fx) { animation: none; }
  #boot .de-avatar[data-av-aim]:not([data-emotion="press"]) .de-av-fx { transition: none; }
  #boot .de-avatar[data-av-aim="avatar"]:not([data-emotion="press"]) :is(.de-av-eye, .de-av-conv, .de-av-pupil, .de-av-core, .de-av-glint, .de-av-sparkle, .de-av-lid--l, .de-av-lid--r, .de-av-lid--b, .de-av-smile, .de-av-brow, .de-av-cheek) { transition: none; }
  .av-shadow { width: 54px; height: 10px; margin-top: 4px; border-radius: 50%; corner-shape: round; pointer-events: none;
    background: radial-gradient(closest-side, var(--cast), color-mix(in srgb, var(--cast) 32%, transparent) 60%, transparent);
    transition: transform 280ms cubic-bezier(.22,1,.36,1), opacity 280ms cubic-bezier(.22,1,.36,1); }
  .av-stage.perked .av-shadow { transform: scale(.97); opacity: .88; }
  @media (prefers-reduced-motion: reduce) { .av-shadow { transition: none; } .av-stage.perked .av-shadow { transform: none; opacity: 1; } }
  .sheet.leaving { opacity: 0; pointer-events: none; transition: opacity 150ms cubic-bezier(.4,0,1,1); }`
}

const HOME = homePaint(loadedTokens)
const HOME_LIGHT = Object.entries(homeLight(loadedDeclarations)).map(([name, value]) => `      ${name}: ${value};`).join("\n")
const THEME_REVEAL = loadedTokens?.duration?.reveal ?? "250ms"
const THEME_EASE = loadedTokens?.ease ?? "cubic-bezier(0.32, 0.72, 0, 1)"
const DESK_THEME_REGISTRATIONS = Object.entries(DESK_COLOR_PROPERTIES)
  .map(([name, value]) => `  @property ${name} { syntax: "<color>"; inherits: true; initial-value: ${value}; }`)
  .join("\n")
const DESK_THEME_TRANSITION = Object.keys(DESK_COLOR_PROPERTIES)
  .map((name) => `${name} ${THEME_REVEAL} ${THEME_EASE}`)
  .join(", ")
const DESK_LIGHT_BLOCK = (indent) => `${indent}--ground: ${DESK_LIGHT.ground}; --raised: ${DESK_LIGHT.raised}; --tab: ${DESK_LIGHT.tab}; --ink: ${DESK_LIGHT.ink};
${indent}--page: ${DESK_LIGHT.tab};
${indent}--ink-2: ${DESK_LIGHT.ink2}; --ink-3: ${DESK_LIGHT.ink3};
${indent}--hair: ${DESK_LIGHT.hair}; --hair-2: ${DESK_LIGHT.hair2};
${indent}--accent: ${DESK_LIGHT.accent}; --danger: ${DESK_LIGHT.danger};
${indent}--danger-wash: ${DESK_LIGHT.dangerWash}; --danger-wash-2: ${DESK_LIGHT.dangerWash2}; --danger-ink: ${DESK_LIGHT.dangerInk};
${indent}--wash: ${DESK_LIGHT.wash}; --wash-2: ${DESK_LIGHT.wash2}; --wash-3: ${DESK_LIGHT.wash3};
${indent}--ink-idle: ${DESK_LIGHT.inkIdle}; --cast: ${DESK_LIGHT.cast};
${indent}--accent-wash: ${DESK_LIGHT.accentWash}; --accent-wash-2: ${DESK_LIGHT.accentWash2}; --accent-edge: ${DESK_LIGHT.accentEdge};
${indent}--accent-ink: ${DESK_LIGHT.accentInk};
${indent}--scrollbar-thumb: ${DESK_LIGHT.scrollbarThumb}; --scrollbar-thumb-hover: ${DESK_LIGHT.scrollbarThumbHover};
${HOME_LIGHT.replace(/^      /gm, indent)}
${indent}color-scheme: light;`

function glyph(name, size) {
  return `<svg width="${size}" height="${size}" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="${GLYPHS[name]}"/></svg>`
}

/**
 * Whether a window title is the desk's: "Dezzi" on Home, or
 * "<editor> — Dezzi" while an editor tab is active (see the title line
 * in the page script below).
 */
export function isDeskTitle(title) {
  return title === "Dezzi" || title.endsWith(" — Dezzi")
}

/** Where the page saves its tabs in its own storage; install.mjs reads it too. */
export const TABS_KEY = "dezzi.desk.tabs.v1"

/**
 * The fields a saved tab keeps: in the page's storage, in the desk's copy
 * (desk-server.mjs keeps exactly these), and when a tab moves to another
 * window. Everything else on a tab (`stale`) is this page's alone.
 */
export const TAB_FIELDS = ["id", "kind", "url", "src", "name", "key", "app", "icon"]

const DATA_ICON =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp)(?:;(?:utf8|charset=[a-z0-9._-]+|base64))*,/i
export const MAX_TAB_ICON_URL = 2048
export const MAX_TAB_ICON_DATA = 32768
export const MAX_SAVED_TAB_ICON_DATA = 4096

/**
 * Validates and normalizes a tab's favicon URL: only http(s) URLs (never the
 * desk's own origin when `deskOrigin` is given) and safe `data:image/...` URIs
 * pass. Loopback `127.0.0.1` is normalized to `localhost`, matching every
 * editor frame in the desk.
 */
export function cleanTabIcon(value, { maxData = MAX_TAB_ICON_DATA, deskOrigin = null } = {}) {
  if (typeof value !== "string") return undefined
  const s = value.trim()
  if (!s) return undefined
  if (DATA_ICON.test(s)) return s.length <= maxData ? s : undefined
  if (s.length > MAX_TAB_ICON_URL) return undefined
  try {
    const u = new URL(s)
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined
    if (u.hostname === "127.0.0.1") u.hostname = "localhost"
    if (deskOrigin && u.origin === deskOrigin) return undefined
    return u.href
  } catch {
    return undefined
  }
}

/**
 * The desk page. `accent` and `theme` are the stored appearance settings
 * (runtime/appearance.mjs), checked here. `avatarKit` is a seam for the cases:
 * null renders the page a clone without dist/avatar.mjs gets.
 */
export function shellPage({ repoRoot, version = null, accent: stored = null, theme: storedTheme = null, avatarKit = AVATAR_KIT }) {
  const startCommand = `node ${repoRoot}/desktop/mac/install.mjs --start`
  const accent = deskAccent(stored)
  const theme = deskThemeChoice(storedTheme)
  const themeColorMeta =
    theme === "dark"
      ? `<meta name="theme-color" content="#1a1a1a">`
      : theme === "light"
        ? `<meta name="theme-color" content="${DESK_LIGHT.ground}">`
        : `<meta name="theme-color" content="#1a1a1a" media="(prefers-color-scheme: dark)">\n<meta name="theme-color" content="${DESK_LIGHT.ground}" media="(prefers-color-scheme: light)">`
  return stripShellComments(`<!doctype html>
<html lang="en"${rootAttributes(accent, theme)}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
${themeColorMeta}
<title>Dezzi</title>
<link rel="icon" href="/icons/mark.svg" type="image/svg+xml">
<style>
${DESK_THEME_REGISTRATIONS}
  :root {
    --ground: #1a1a1a; --raised: #232323; --tab: #2a2a2a; --ink: #fff;
    /* Under the strip: a loading frame and a tab's sheet. */
    --page: var(--ground);
    --ink-2: rgba(255,255,255,.62); --ink-3: rgba(255,255,255,.4);
    --hair: rgba(255,255,255,.08); --hair-2: rgba(255,255,255,.14);
    --accent: #7cc4f8; --danger: #f28b82;
    --danger-wash: color-mix(in srgb, #f28b82 16%, transparent); --danger-wash-2: color-mix(in srgb, #f28b82 24%, transparent); --danger-ink: #f28b82;
    /* Washes and casts, by role, so the light theme below swaps them too. */
    --wash: rgba(255,255,255,.06); --wash-2: rgba(255,255,255,.07); --wash-3: rgba(255,255,255,.1);
    --ink-idle: rgba(255,255,255,.31); --cast: rgba(0,0,0,.36);
    --accent-wash: rgba(12,140,233,.16); --accent-wash-2: rgba(12,140,233,.26); --accent-edge: rgba(124,196,248,.5);
    --accent-ink: var(--accent);
    --scrollbar-thumb: rgba(255,255,255,.28); --scrollbar-thumb-hover: rgba(255,255,255,.5);
    /* Home's paints, from the chrome tokens (HOME_PAINT_FALLBACK above). */
    --home-accent-surface: ${HOME.accentSurface}; --home-accent-surface-hover: ${HOME.accentSurfaceHover};
    --home-on-accent: ${HOME.onAccent}; --home-accent-text: ${HOME.accentText};
    --home-raised: ${HOME.raised}; --home-raised-hover: ${HOME.raisedHover};
    --home-shadow-popover: ${HOME.shadowPopover}; --home-radius-menu: ${HOME.radiusMenu};
    --home-weight-value: ${HOME.weightValue};
    --strip-h: env(titlebar-area-height, 38px);
    /* Tab geometry (see .tabs). */
    --ext: 8px; --overlap: 10px; --tab-top: 5px;
    color-scheme: dark;
  }
  :root[data-de-theme="light"] {
${DESK_LIGHT_BLOCK("    ")}
  }
  /* The desk follows the Mac's appearance until someone switches theme in a
     desk tab (data-de-theme). Each frame still gets the Mac's setting from its
     iframe's own color-scheme (.frames iframe); editors and Home follow the
     desk's theme (tellTheme) so the strip and content switch as one. */
  @media (prefers-color-scheme: light) {
    :root:not([data-de-theme="dark"]) {
${DESK_LIGHT_BLOCK("      ")}
    }
  }
${accentRules()}  :root[data-de-theme-switching] {
    transition: ${DESK_THEME_TRANSITION};
  }
  :root[data-de-theme-switching] *, :root[data-de-theme-switching] *::before, :root[data-de-theme-switching] *::after {
    transition-property: transform, opacity !important;
  }
  @media (prefers-reduced-motion: reduce) { :root, :root[data-de-theme-switching] { transition: none; } }
  * { box-sizing: border-box; }
  @supports (corner-shape: round) {
    *, *::before, *::after { corner-shape: superellipse(2); }
    .spinner { corner-shape: round; }
  }
  html, body { margin: 0; height: 100%; background: var(--ground); color: var(--ink);
    font: 12px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased; overflow: hidden; }
  button { font: inherit; color: inherit; }
  code { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
  /* Blended auto-hiding scrollbars (DESIGN.md, Scrollbars): transparent track, thumb only on hover or scroll. */
  *::-webkit-scrollbar, html::-webkit-scrollbar { width: 12px; height: 12px; background: transparent; }
  *::-webkit-scrollbar-track, *::-webkit-scrollbar-track-piece, *::-webkit-scrollbar-corner,
  html::-webkit-scrollbar-track, html::-webkit-scrollbar-track-piece, html::-webkit-scrollbar-corner { background: transparent; }
  *::-webkit-scrollbar-thumb, html::-webkit-scrollbar-thumb { background-color: transparent; border: 3px solid transparent; background-clip: padding-box; border-radius: 8px; corner-shape: round; }
  @media (hover: hover) and (pointer: fine) { *:not(html):hover::-webkit-scrollbar-thumb { background-color: var(--scrollbar-thumb); } }
  [data-scrolling]::-webkit-scrollbar-thumb, html[data-scrolling]::-webkit-scrollbar-thumb { background-color: var(--scrollbar-thumb); }
  *::-webkit-scrollbar-thumb:hover, html::-webkit-scrollbar-thumb:hover { background-color: var(--scrollbar-thumb-hover); }

  /* Title bar. With Window Controls Overlay the strip sits beside the traffic
     lights; without it (a normal tab, or overlay toggled off) it is a top bar. */
  .strip { position: fixed; top: env(titlebar-area-y, 0); left: env(titlebar-area-x, 0);
    width: env(titlebar-area-width, 100%); height: var(--strip-h);
    display: flex; align-items: center; gap: 2px; padding: 0 6px 0 0;
    -webkit-app-region: drag; app-region: drag; user-select: none; }
  .strip::after { content: ""; position: fixed; left: 0; right: 0; top: var(--strip-h);
    border-top: 1px solid var(--hair); pointer-events: none; }
  body:not(.wco) .strip { padding-left: 2px; }
  /* Tabs, drawn as Chrome draws them (horizontal_tab_style_views.cc). Each
     tab is as wide as its whole name needs (layoutTabs below); short of room
     the widest give way first, down to 72px. Without that script's widths
     they share the strip equally, up to 216px. A tab's
     box reaches --ext past its body on each side, and neighbours overlap by
     --overlap, so the bodies sit 6px apart with a separator between them. The
     active tab's body runs down to the bottom edge, over the hairline, and
     flares into it with two concave feet of radius --ext. A hovered tab gets
     a detached pill. Separators hide beside any tab with a fill. */
  /* The row is as wide as its --n tabs at full width, and shrinks from there
     when the strip is short of room; the tabs share what it gets. */
  .tabs { position: relative; z-index: 1; display: flex; align-items: stretch; align-self: flex-start;
    width: calc(var(--n, 1) * 216px - (var(--n, 1) - 1) * var(--overlap));
    height: calc(var(--strip-h) + 1px); min-width: 0; flex: 0 1 auto; overflow-x: clip;
    -webkit-app-region: no-drag; app-region: no-drag; }
  .tab, .icon-btn { -webkit-app-region: no-drag; app-region: no-drag; }
  /* Level with the tabs' contents, which sit in the body below --tab-top. */
  #newTab { align-self: flex-start; margin-top: calc(var(--tab-top) + (var(--strip-h) + 1px - var(--tab-top) - 28px) / 2); }
  .tab { position: relative; display: flex; align-items: center; gap: 6px; flex: 0 1 216px; min-width: 72px;
    padding: var(--tab-top) calc(var(--ext) + 6px) 1px calc(var(--ext) + 9px); border: 0; background: transparent;
    color: var(--ink-2); cursor: default; font-size: 12px; transition: color .12s; }
  /* Tabs with no close button (New, or a window's only tab) balance left and
     right optical padding instead of keeping the close button's tighter 6px end inset. */
  .tab.no-close { padding-inline: calc(var(--ext) + 10px) calc(var(--ext) + 10px); }
  .tab + .tab { margin-left: calc(-1 * var(--overlap)); }
  .tab::before { content: ""; position: absolute; z-index: -1; left: var(--ext); right: var(--ext);
    top: var(--tab-top); bottom: 0; border-radius: 8px 8px 0 0; transition: background-color .12s; }
  .tab:hover { color: var(--ink); }
  .tab:not([aria-selected="true"]):hover::before { background: var(--wash); bottom: 5px; border-radius: 8px; }
  .tab[aria-selected="true"] { color: var(--ink);
    background: radial-gradient(circle at 0 0, transparent calc(var(--ext) - .5px), var(--tab) var(--ext)) left bottom / var(--ext) var(--ext) no-repeat,
      radial-gradient(circle at 100% 0, transparent calc(var(--ext) - .5px), var(--tab) var(--ext)) right bottom / var(--ext) var(--ext) no-repeat; }
  .tab[aria-selected="true"]::before { background: var(--tab); }
  .tab::after { content: ""; position: absolute; left: calc(var(--overlap) / 2 - 1px); top: 14px; width: 2px; height: 16px;
    border-radius: 1px; background: var(--hair-2); transition: opacity .12s; }
  .tab:first-child::after, .tab[aria-selected="true"]::after, .tab:hover::after, .tab.lifted::after, .tab.incoming::after,
  .tab[aria-selected="true"] + .tab::after, .tab:hover + .tab::after, .tab.lifted + .tab::after, .tab.incoming + .tab::after { opacity: 0; }
  .tab:focus-visible { outline: none; }
  .tab:focus-visible::before { outline: 2px solid var(--accent); outline-offset: -2px; }
  .icon-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  /* A tab's glyphs take the tab's text color: one color, like Chrome's.
     When a prototype reports a favicon, the 16px image sits in the same slot
     and hides the fallback glyph once loaded so slow or broken icons never
     flash empty space or a broken-image box. */
  .tab .glyph { position: relative; width: 16px; height: 16px; flex: none; display: grid; place-items: center; }
  .tab .glyph .favicon { position: absolute; inset: 0; width: 16px; height: 16px; object-fit: contain;
    border-radius: 2px; display: block; pointer-events: none; opacity: 0; }
  .tab .glyph.has-icon > svg { opacity: 0; }
  .tab .glyph.has-icon > .favicon { opacity: 1; }
  .tab .label { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* Renaming a tab: the name becomes a field in its place, ringed in the
     accent. */
  .tab .rename { flex: 1 1 auto; min-width: 0; width: 100%; height: 20px; margin: 0 -4px; padding: 0 4px;
    border: 0; border-radius: 4px; outline: 2px solid var(--accent); outline-offset: -2px;
    background: var(--ground); color: var(--ink); font: inherit; }
  /* The close button keeps to the tab's end, so it is always the same
     distance from its tab's right edge. */
  .tab .close { margin-left: auto; }
  /* Measures a tab's name at the tab's own type size (layoutTabs). */
  #measure { position: absolute; left: -10000px; top: 0; visibility: hidden; white-space: nowrap; pointer-events: none; font-size: 12px; }
  .tab .close { width: 16px; height: 16px; border-radius: 4px; display: grid; place-items: center;
    opacity: 0; flex: none; }
  .tab:hover .close, .tab[aria-selected="true"] .close { opacity: 1; }
  .tab .close:hover { background: var(--wash-3); }
  .tab.dead .glyph { color: var(--ink-3); }
  .tab.dead .label { color: var(--ink-3); text-decoration: line-through; text-decoration-color: var(--ink-3); }
  /* An archived app's tab is put away, not broken: muted like a stopped one,
     never struck, so the strike keeps meaning "this app stopped". */
  .tab.archived .glyph, .tab.archived .label { color: var(--ink-3); }
  .tab.dead .glyph .favicon, .tab.archived .glyph .favicon { filter: grayscale(1); }
  .tab.dead .glyph.has-icon > .favicon, .tab.archived .glyph.has-icon > .favicon { opacity: .45; }
  /* Dragging a tab. The tab follows the pointer with no easing; the tabs it
     passes slide aside to show where it will land. Pulled below or out of the
     strip it leaves the row, which closes up, and a copy follows the pointer. */
  .tabs.reordering .tab:not(.lifted) { transition: transform .15s cubic-bezier(.23,1,.32,1), color .12s; }
  .tab.lifted { z-index: 2; color: var(--ink); }
  .tab.lifted.away { opacity: 0; }
  .tab.settling { transition: transform .15s cubic-bezier(.23,1,.32,1); }
  /* Where a tab dragged from another window will land. */
  .tab.incoming { color: var(--ink); }
  .tab.incoming::before { background: var(--accent-wash); box-shadow: inset 0 0 0 1px var(--accent-edge); }
  .tab-ghost { position: fixed; left: 0; top: 0; z-index: 11; pointer-events: none; display: grid; gap: 6px; justify-items: start; }
  .tab-ghost .tab { height: 30px; padding-top: 0; margin: 0; background: none; color: var(--ink); }
  .tab-ghost .tab::before { top: 0; bottom: 0; border-radius: 8px; background: var(--tab);
    box-shadow: 0 0 0 1px var(--hair-2), 0 10px 30px var(--cast); }
  .tab-ghost .tab::after { display: none; }
  .tab-ghost .hint { margin-left: var(--ext); }
  .tab-ghost .hint { padding: 3px 8px; border-radius: 6px; border: 1px solid var(--hair-2); background: var(--raised);
    color: var(--ink-2); font-size: 11px; white-space: nowrap; }
  body.dragging-tab .frames iframe { pointer-events: none; }
  @media (prefers-reduced-motion: reduce) { .tabs.reordering .tab:not(.lifted), .tab.settling { transition: none; } }
  /* A tab's menu: the way to move a tab without dragging it. */
  .menu { position: fixed; left: 0; top: 0; z-index: 12; min-width: 200px; max-width: 320px; padding: 4px;
    border: 1px solid var(--hair-2); border-radius: 10px; background: var(--raised); box-shadow: 0 10px 30px var(--cast); }
  .menu[hidden] { display: none; }
  .menu button { display: block; width: 100%; height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: transparent;
    color: var(--ink); text-align: left; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .menu button:hover:not(:disabled), .menu button:focus-visible { background: var(--wash-2); outline: none; }
  .menu button:disabled { color: var(--ink-3); }
  .menu hr { border: 0; border-top: 1px solid var(--hair); margin: 4px 6px; }
  /* A tab's tooltip: the localhost address of what it shows, under its full
     name when the tab cuts that name short. The page
     draws it because render() rebuilds the strip on every poll, and a native
     title tip closes when the element under the pointer is replaced. Drawn as
     the editor's tip (src/core/css/tooltip.ts): panel ground, body ink, the
     popover hairline and cast, 6x12 padding on a 12px corner, 6px off the tab.
     It opens instantly and fades out in 150ms. */
  .tip { position: fixed; left: 0; top: 0; z-index: 10; width: max-content;
    max-width: min(320px, calc(100vw - 16px)); padding: 5px 11px; border: 1px solid var(--hair-2);
    border-radius: 12px; background: var(--raised); color: var(--ink); box-shadow: 0 10px 30px var(--cast);
    font-size: 12px; line-height: 16px; white-space: pre-line; overflow-wrap: anywhere; pointer-events: none;
    opacity: 0; visibility: hidden; transition: opacity .15s cubic-bezier(.22,1,.36,1), visibility 0s linear .15s; }
  .tip.open { opacity: 1; visibility: visible; transition: none; }
  .tip-name:not([hidden]) + .tip-detail { color: var(--ink-2); }
  .tip-name[hidden], .tip-detail[hidden] { display: none; }
  @media (prefers-reduced-motion: reduce) { .tip { transition: none; } }
  /* Full white at rest, like Chrome's own buttons. Reload and the folder sit 40px
     apart, the spacing of Chrome's own buttons, so the corner reads as one row. */
  .icon-btn { width: 28px; height: 28px; border: 0; border-radius: 6px; background: transparent;
    color: var(--ink); display: grid; place-items: center; flex: none; }
  .icon-btn:hover { background: var(--wash-2); }
  .tools { display: flex; gap: 12px; }
  /* Dimmed while the window is in the background, as Chrome dims its ⋮ button
     beside them (measured: about 31% white on this ground). */
  body.inactive .icon-btn:not(:hover) { color: var(--ink-idle); }
  .spacer { flex: 1; min-width: 24px; height: 100%; }
  /* Auto-Update Inspector trigger and popover. Quiet icon when up to date so
     the title bar stays calm; compact pill when an update is ready, running,
     blocked, or failed. Opening the inspector keeps the active tab in place. */
  .update { -webkit-app-region: no-drag; app-region: no-drag; display: flex; align-items: center; justify-content: center;
    gap: 6px; border: 0; border-radius: 6px; flex: none; white-space: nowrap; cursor: pointer; }
  .update.is-quiet { width: 28px; height: 28px; padding: 0; margin-right: 12px; background: transparent; color: var(--ink); }
  .update.is-quiet:hover { background: var(--wash-2); }
  .update.is-quiet .update-icon { display: grid; place-items: center; }
  .update.is-quiet .update-label { display: none; }
  .update.is-quiet .update-icon-spin { display: none; }
  .update.is-quiet.is-checking .update-icon-idle { display: none; }
  .update.is-quiet.is-checking .update-icon-spin { display: grid; place-items: center; }
  .update.is-quiet.is-checking .update-icon-spin svg { animation: spin .9s linear infinite; }
  body.inactive .update.is-quiet:not(:hover) { color: var(--ink-idle); }
  .update.is-pill { height: 22px; padding: 0 8px; margin-right: 6px; background: var(--accent-wash); color: var(--accent-ink); font-size: 11px; }
  .update.is-pill:hover { background: var(--accent-wash-2); }
  .update.is-pill .update-icon { display: none; }
  .update.is-pill.is-muted { background: var(--wash); color: var(--ink-2); }
  .update.is-pill.is-muted:hover { background: var(--wash-2); }
  .update.is-pill.is-danger { background: var(--danger-wash); color: var(--danger-ink); }
  .update.is-pill.is-danger:hover { background: var(--danger-wash-2); }
  .update:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .update[hidden] { display: none; }

  .update-panel { position: fixed; top: calc(var(--strip-h) + 8px); right: 12px; width: min(340px, calc(100vw - 24px));
    z-index: 6; background: var(--home-raised); border: 1px solid var(--hair); border-radius: var(--home-radius-menu);
    box-shadow: var(--home-shadow-popover); padding: 16px; color: var(--ink); display: flex; flex-direction: column; gap: 12px; }
  .update-panel[hidden] { display: none; }
  .update-panel:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .update-panel:focus:not(:focus-visible) { outline: none; }
  .up-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
  .up-head-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .up-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.3; letter-spacing: -.01em; color: var(--ink); }
  .up-version { margin: 0; font-size: 12px; line-height: 1.35; color: var(--ink-2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .up-version[hidden] { display: none; }
  .up-kind { flex: none; font-size: 11px; line-height: 1.4; color: var(--ink-2); padding-top: 2px; }
  .up-kind[hidden] { display: none; }
  .up-checked { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--ink-2); }
  .up-link-btn { flex: none; border: 0; background: transparent; padding: 2px 6px; margin: -2px -6px; border-radius: 6px;
    color: var(--home-accent-text); font-size: 12px; font-weight: var(--home-weight-value); cursor: pointer; }
  .up-link-btn:hover:not(:disabled) { background: var(--home-raised-hover); }
  .up-link-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .up-link-btn:disabled { opacity: .5; cursor: default; }
  .up-progress { display: flex; flex-direction: column; gap: 6px; }
  .up-progress[hidden] { display: none; }
  .up-progress-track { height: 4px; border-radius: 999px; background: var(--hair); overflow: hidden; }
  .up-progress-fill { height: 100%; width: 0%; border-radius: 999px; background: var(--accent);
    transition: width 250ms cubic-bezier(.32,.72,0,1); }
  .up-progress-step { margin: 0; font-size: 12px; line-height: 1.4; color: var(--ink-2); }
  .up-changes-wrap { display: flex; flex-direction: column; gap: 8px; }
  .up-changes-wrap[hidden] { display: none; }
  .up-changes { margin: 0; padding: 8px 0; list-style: none; max-height: 196px; overflow-y: auto;
    border-top: 1px solid var(--hair); border-bottom: 1px solid var(--hair); display: flex; flex-direction: column; gap: 6px; }
  .up-change { display: flex; align-items: baseline; gap: 8px; font-size: 12px; line-height: 1.4; }
  .up-sha { flex: none; font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--ink-2); }
  .up-subject { min-width: 0; color: var(--ink); overflow-wrap: anywhere; }
  .up-changes-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
  .up-changes-foot[hidden] { display: none; }
  .up-more { color: var(--ink-2); }
  .up-more[hidden] { display: none; }
  .up-diff { color: var(--home-accent-text); font-weight: var(--home-weight-value); text-decoration: none; margin-left: auto; }
  .up-diff:hover { text-decoration: underline; }
  .up-diff:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
  .up-diff[hidden] { display: none; }
  .up-alert { margin: 0; font-size: 12px; line-height: 1.4; color: var(--danger-ink); overflow-wrap: anywhere; }
  .up-alert[hidden] { display: none; }
  .up-note { margin: 0; font-size: 12px; line-height: 1.4; color: var(--ink-2); overflow-wrap: anywhere; }
  .up-note[hidden] { display: none; }
  .up-foot { display: flex; }
  .update-primary, .update-secondary { width: 100%; height: 36px; padding: 0 16px; border-radius: 10px;
    font-size: 13px; font-weight: 500; line-height: 1; display: inline-flex; align-items: center; justify-content: center;
    cursor: pointer; transition: background-color 150ms cubic-bezier(.32,.72,0,1), transform 150ms cubic-bezier(.32,.72,0,1); }
  .update-primary { border: 0; background: var(--home-accent-surface); color: var(--home-on-accent); }
  .update-primary:hover:not(:disabled) { background: var(--home-accent-surface-hover); }
  .update-secondary { border: 1px solid var(--hair-2); background: var(--wash); color: var(--ink); }
  .update-secondary:hover:not(:disabled) { background: var(--wash-2); }
  .update-primary:active:not(:disabled), .update-secondary:active:not(:disabled) { transform: scale(.98); }
  .update-primary:focus-visible, .update-secondary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .update-primary:disabled, .update-secondary:disabled { opacity: .6; cursor: default; }
  @media (prefers-reduced-motion: reduce) {
    .update.is-quiet.is-checking .update-icon-spin svg { animation: none; }
    .up-progress-fill, .update-primary, .update-secondary { transition: none; }
    .update-primary:active:not(:disabled), .update-secondary:active:not(:disabled) { transform: none; }
  }

  .frames { position: fixed; left: 0; right: 0; bottom: 0; top: calc(var(--strip-h) + 1px); background: var(--page); }
  /* A framed page's prefers-color-scheme is its iframe element's color-scheme, so the shell's dark reached every app
     here as "dark" whatever the Mac was set to: an app that follows the system stayed dark on a light Mac. "light dark"
     hands each frame the Mac's own setting, live. */
  .frames iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: var(--page);
    color-scheme: light dark; }
  .frames iframe[hidden] { display: block; visibility: hidden; pointer-events: none; }

  .sheet { position: absolute; inset: 0; display: grid; place-items: center; background: var(--page); z-index: 2; }
  .sheet[hidden] { display: none; }
  .card { width: min(520px, calc(100% - 48px)); text-align: center; }
  .card img { width: 56px; height: 56px; margin-bottom: 20px; }
  .card h1 { font-size: 24px; font-weight: 600; line-height: 1.25; margin: 0 0 8px; letter-spacing: -.02em; text-wrap: balance; }
  .card p { margin: 0 0 24px; color: var(--ink-2); font-size: 15px; line-height: 1.45; text-wrap: pretty; }
  .card .cmd { display: block; text-align: left; background: var(--raised); border: 1px solid var(--hair);
    border-radius: 10px; padding: 12px 14px; color: var(--ink); user-select: all; margin-bottom: 20px; overflow-wrap: anywhere; }
  .card [hidden] { display: none; }
  .spinner { width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--hair-2);
    border-top-color: var(--accent); animation: spin .9s linear infinite; margin: 0 auto 16px; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 3s; } }
${avatarKit ? bootAvatarCss(avatarKit) : ""}
  /* What an action did, and at most one action to undo it. One rhythm by ink,
     the editor's (src/core/css/toast.ts) and Home's: the sentence starts 16px
     in; the action is a text button with 8px of padding and no edge, 8px
     after the sentence and 8px before the card's end, so the sentence to the
     action and the action to the edge are 16px too. Its 24px box bleeds 4px
     into the 12px padding. Its paint is Home's toast (start-screen-style.mjs):
     the raised ground, a 16px corner, no border, the popover shadow, and the
     action in the accent text rung at the value weight, because both toasts
     can show in this one window. */
  .toast { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); display: flex; align-items: center; gap: 8px;
    background: var(--home-raised); border: 0; border-radius: var(--home-radius-menu); padding: 12px 16px; color: var(--ink); font-size: 12px;
    box-shadow: var(--home-shadow-popover); z-index: 5; max-width: min(480px, calc(100% - 32px)); width: max-content; }
  .toast[hidden] { display: none; }
  .toast.has-action { padding-right: 8px; }
  .toast-text { min-width: 0; overflow-wrap: anywhere; }
  .toast-action { flex: none; height: 24px; margin: -4px 0; padding: 0 8px; border: 0; border-radius: 8px; background: transparent;
    color: var(--home-accent-text); font-size: 12px; font-weight: var(--home-weight-value); }
  .toast-action[hidden] { display: none; }
  @media (hover: hover) and (pointer: fine) { .toast-action:hover { background: var(--home-raised-hover); } }
  .toast-action:focus-visible { outline: 2px solid var(--home-accent-text); outline-offset: -2px; }
  .toast-action:active { transform: scale(.98); }
  /* The one action a sheet offers (an archived app's Restore, or a stopped
     app's Start app). It is Home's primary button in paint and shape: 36px
     tall, 10px squircle corner, 14px medium text on the accent's text surface
     (4.5:1+ in both states). */
  .card .action { display: inline-flex; align-items: center; justify-content: center; height: 36px; padding: 0 20px; border: 0; border-radius: 10px; background: var(--home-accent-surface); color: var(--home-on-accent); font-size: 14px; font-weight: 500; line-height: 1; cursor: pointer; transition: background-color 150ms cubic-bezier(.32,.72,0,1), transform 150ms cubic-bezier(.32,.72,0,1); }
  .card .action[hidden] { display: none; }
  .card .action:hover:not(:disabled) { background: var(--home-accent-surface-hover); }
  .card .action:active:not(:disabled) { transform: scale(.98); }
  .card .action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .card .action:disabled { opacity: .6; }
  @media (prefers-reduced-motion: reduce) { .card .action { transition: none; } .card .action:active:not(:disabled) { transform: none; } }
</style>
</head>
<body>
<header class="strip" id="strip">
  <nav class="tabs" id="tabs" role="tablist" aria-label="Open tabs"></nav>
  <button class="icon-btn" id="newTab" title="New Home tab (⌘T)" aria-label="New Home tab">${glyph("add", 20)}</button>
  <div class="spacer"></div>
  <button class="update is-quiet" id="update" type="button" title="Updates" aria-label="Updates — up to date" aria-expanded="false" aria-controls="updatePanel" hidden><span class="update-icon update-icon-idle">${glyph("update", 20)}</span><span class="update-icon update-icon-spin" aria-hidden="true">${glyph("refresh", 20)}</span><span class="update-label"></span></button>
  <div class="tools">
    <button class="icon-btn" id="reload" title="Reload this tab (⌘R)" aria-label="Reload this tab">${glyph("refresh", 20)}</button>
    <button class="icon-btn" id="pickFolder" title="Choose a project folder and copy its path" aria-label="Choose a project folder">${glyph("folder", 20)}</button>
  </div>
</header>
<main class="frames" id="frames">
  <section class="sheet" id="boot" aria-live="polite">
    <div class="card${avatarKit ? " av" : ""}">
${avatarKit ? bootAvatar(avatarKit) : `      <img src="/icons/mark.svg" alt="">
      <div class="spinner" id="bootSpin"></div>`}
      <h1 id="bootTitle">Starting…</h1>
      <p id="bootText" hidden>Run this in Terminal:</p>
      <code class="cmd" id="bootCmd" hidden>${escapeHtml(startCommand)}</code>
      <button class="action" id="bootAction" type="button" hidden>Restore</button>
    </div>
  </section>
</main>
<section class="update-panel" id="updatePanel" role="dialog" aria-labelledby="updatePanelTitle" tabindex="-1" hidden>
  <div class="up-head">
    <div class="up-head-main">
      <h2 class="up-title" id="updatePanelTitle">Dezzi is up to date</h2>
      <p class="up-version" id="updatePanelVersion" hidden></p>
    </div>
    <span class="up-kind" id="updatePanelKind" hidden></span>
  </div>
  <div class="up-checked">
    <span class="up-checked-time" id="updatePanelChecked">Not checked yet</span>
    <button class="up-link-btn" id="updateCheckNow" type="button">Check now</button>
  </div>
  <div class="up-progress" id="updatePanelProgress" hidden>
    <div class="up-progress-track" role="progressbar" id="updateProgressBar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
      <div class="up-progress-fill" id="updateProgressFill"></div>
    </div>
    <p class="up-progress-step" id="updateProgressStep"></p>
  </div>
  <div class="up-changes-wrap" id="updatePanelChangesWrap" hidden>
    <ul class="up-changes" id="updatePanelChanges"></ul>
    <div class="up-changes-foot" id="updatePanelChangesFoot" hidden>
      <span class="up-more" id="updatePanelMore" hidden></span>
      <a class="up-diff" id="updatePanelDiff" target="_blank" rel="noopener" hidden>View diff on GitHub ↗</a>
    </div>
  </div>
  <p class="up-alert" id="updatePanelAlert" role="alert" hidden></p>
  <p class="up-note" id="updatePanelNote" hidden></p>
  <div class="up-foot">
    <button class="update-secondary" id="updatePanelAction" type="button">Check for updates</button>
  </div>
</section>
<div class="toast" id="toast" role="status" hidden><span class="toast-text" id="toastText"></span><button class="toast-action" id="toastAction" type="button" hidden></button></div>
<div class="tip" id="tip" aria-hidden="true"><div class="tip-name"></div><div class="tip-detail"></div></div>
<div class="menu" id="menu" role="menu" aria-label="Tab" hidden></div>
<span id="measure" aria-hidden="true"></span>
<script>
(() => {
  const KEY = ${JSON.stringify(TABS_KEY)}
  const TAB_FIELDS = ${JSON.stringify(TAB_FIELDS)}
  // The commit the desk ran when it served this page (runtime/updater.mjs).
  const VERSION = ${JSON.stringify(version)}
  const $ = (id) => document.getElementById(id)
  const tabsEl = $("tabs"), framesEl = $("frames")
  let health = null, editors = [], homeUrl = null, deskDown = false
  let tabs, active
  // Tab id -> the editor origin its frame said it shows ("dezzi-desk:showing"),
  // since the frame last loaded. Not saved: it is about the frame in this window.
  const showingIn = new Map()
  // Tab id -> the name last sent to its frame (tellName).
  const toldName = new Map()
  // Tab id -> the scheme last sent to its frame (tellTheme).
  const toldTheme = new Map()

  function uid() { return Math.random().toString(36).slice(2, 9) }
  const readLocal = (k) => { try { return JSON.parse(localStorage.getItem(k)) } catch { return null } }
  const hasTabs = (s) => Array.isArray(s?.tabs) && s.tabs.length > 0
  // The frame showing a tab, once it has one (O(1) map lookup instead of DOM querySelector).
  const frameMap = new Map()
  const frameOf = (id) => {
    const f = frameMap.get(id)
    if (f && f.parentNode === framesEl) return f
    if (f) frameMap.delete(id)
    return null
  }
  const removeFrame = (id) => {
    const f = frameOf(id)
    frameMap.delete(id)
    if (f) f.remove()
  }
  // What of a tab is saved, and carried to another window (TAB_FIELDS).
  const pick = (t) => Object.fromEntries(TAB_FIELDS.map((field) => [field, field === "icon" ? cleanIcon(t[field], MAX_SAVED_ICON_DATA) : t[field]]))

  // Names a person gave apps' tabs, by app: its project folder and app port,
  // the pair that also keeps each app's editor ports (runtime/editor-ports.mjs).
  // One folder can run two apps (a front end and its agent server), and each
  // tab gets a name of its own. A tab whose app is not known yet is named by
  // its editor's address. The desk keeps them
  // (GET/PUT /api/names); this origin's storage holds a copy for the first
  // paint, and the windows tell each other of a rename at once.
  //
  // "names" has one writer, takeNames. A rename the desk has not taken yet
  // waits in "pendingNames" (kept in this origin's storage too, so a reload
  // keeps it), lies over the desk's names whenever they arrive, and is sent
  // again after each poll the desk answers. A rename made while the desk was
  // down used to be replaced by the desk's older names on the next load.
  const NAMES_KEY = KEY + ".names"
  const PENDING_NAMES_KEY = NAMES_KEY + ".pending"
  let names = readLocal(NAMES_KEY) || {}
  const pendingNames = new Map(Object.entries(readLocal(PENDING_NAMES_KEY) || {}))
  let namesLoaded = false
  const appOf = (e) => {
    if (!e || !e.projectRoot || !e.appUrl) return null
    try { const u = new URL(e.appUrl); return e.projectRoot + "|" + (u.port || (u.protocol === "https:" ? "443" : "80")) } catch { return null }
  }
  const nameKey = (t) => appOf(editors.find((e) => e.url === t.url)) || t.app || t.url
  const customName = (t) => (t.kind === "editor" ? names[nameKey(t)] || names[t.url] || null : null)
  // What a tab is called everywhere in the window: the strip, the tip, the
  // window title, menus, and a dragged copy.
  const labelOf = (t) => (t.kind === "home" ? "New" : customName(t) || t.name || t.url)
  function takeNames(next) {
    if (!next || typeof next !== "object") return false
    const same = JSON.stringify(next) === JSON.stringify(names)
    names = next
    try { localStorage.setItem(NAMES_KEY, JSON.stringify(names)) } catch {}
    return !same
  }
  // The editor in a tab names its app the way the tab does (src/shell/desk.ts,
  // DESK_NAME_MESSAGE): its header, the brief's App line and the app the agent
  // is told. Posted when the name changes, and again after the frame says what
  // it shows, which it does on every load. Null means the folder's name.
  function tellName(t) {
    const f = t.kind === "editor" ? frameOf(t.id) : null
    const origin = frameOrigin(f)
    if (!origin) return
    const name = customName(t)
    if (toldName.has(t.id) && toldName.get(t.id) === name) return
    toldName.set(t.id, name)
    f.contentWindow.postMessage({ type: "dezzi-desk:name", name }, origin)
  }
  const scrollTimers = new WeakMap()
  document.addEventListener("scroll", (ev) => {
    const target = ev.target === document ? document.documentElement : ev.target
    if (!(target instanceof Element)) return
    target.setAttribute("data-scrolling", "")
    clearTimeout(scrollTimers.get(target))
    scrollTimers.set(target, setTimeout(() => target.removeAttribute("data-scrolling"), 700))
  }, { capture: true, passive: true })

  // Light or dark mode for the Mac app: follows the Mac's appearance until a
  // desk tab switches theme ("dezzi-desk:theme"), then keeps that choice across
  // the top bar, Home, sibling editors and windows so the whole app switches as
  // one at the same 250ms pace.
  let explicitTheme = ${JSON.stringify(theme)}
  const lightScheme = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: light)") : null
  const prefersReduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
  const effectiveTheme = () => explicitTheme || (lightScheme && lightScheme.matches ? "light" : "dark")
  let themeSwitchTimer = 0
  function markThemeSwitching() {
    if (prefersReduced()) return
    const root = document.documentElement
    root.setAttribute("data-de-theme-switching", "")
    clearTimeout(themeSwitchTimer)
    themeSwitchTimer = setTimeout(() => {
      themeSwitchTimer = 0
      root.removeAttribute("data-de-theme-switching")
    }, ${Number.parseFloat(THEME_REVEAL) + 50})
  }
  function updateThemeColorMeta(mode) {
    const color = mode === "light" ? ${JSON.stringify(DESK_LIGHT.ground)} : "#1a1a1a"
    const metas = [...document.querySelectorAll('meta[name="theme-color"]')]
    if (!metas.length) return
    metas[0].removeAttribute("media")
    metas[0].setAttribute("content", color)
    for (let i = 1; i < metas.length; i++) metas[i].remove()
  }
  function applyDeskTheme(next, { animate = true } = {}) {
    if (next !== "light" && next !== "dark") return false
    const was = effectiveTheme()
    const changedExplicit = explicitTheme !== next
    explicitTheme = next
    const visualChange = was !== next
    const root = document.documentElement
    if (animate && visualChange) markThemeSwitching()
    if (!animate && visualChange) {
      root.style.transition = "none"
      root.setAttribute("data-de-theme", next)
      void root.offsetHeight
      root.style.transition = ""
    } else {
      root.setAttribute("data-de-theme", next)
    }
    updateThemeColorMeta(next)
    return changedExplicit || visualChange
  }
  function tellTheme(t) {
    const f = frameOf(t.id)
    const origin = frameOrigin(f)
    if (!origin) return
    const current = effectiveTheme()
    const explicit = explicitTheme !== null
    const prev = toldTheme.get(t.id)
    if (prev && prev.theme === current && prev.explicit === explicit) return
    toldTheme.set(t.id, { theme: current, explicit })
    const payload = explicit
      ? { type: "dezzi-desk:theme", theme: current, explicit: true }
      : { type: "dezzi-desk:theme", theme: current }
    try { f.contentWindow.postMessage(payload, origin) } catch {}
  }
  if (lightScheme && lightScheme.addEventListener) {
    lightScheme.addEventListener("change", () => {
      if (explicitTheme !== null) return
      markThemeSwitching()
      for (const t of tabs) tellTheme(t)
    })
  }

  // The accent color and avatar cursor setting. An editor stores a pick from
  // its Changes tab and tells the desk ("dezzi-desk:accent" / "dezzi-desk:cursor");
  // the desk paints itself in the accent (data-de-accent and the avatar's tones
  // on <html>, as the server rendered them), tells every other frame (editors
  // and Home for accent; editors for cursor), and tells other windows over the
  // channel. The desk stores nothing. Each frame hears the accent when it
  // loads, as it hears the theme. Empty when dist/ was never built.
  const ACCENT_TONES = ${JSON.stringify(accentTones())}
  const DEFAULT_ACCENT = ${JSON.stringify(ACCENTS ? ACCENTS.DEFAULT_ACCENT : null)}
  let accent = ${JSON.stringify(accent)}
  let avatarCursor = null
  // Tab id -> the accent / cursor / open-tabs snapshot last sent to its frame.
  const toldAccent = new Map()
  const toldCursor = new Map()
  const toldTabs = new Map()
  function applyAccent(next) {
    if (typeof next !== "string" || !Object.prototype.hasOwnProperty.call(ACCENT_TONES, next) || next === accent) return false
    accent = next
    const root = document.documentElement
    if (next === DEFAULT_ACCENT) root.removeAttribute("data-de-accent")
    else root.setAttribute("data-de-accent", next)
    for (const part of ACCENT_TONES[next].split(";")) {
      const at = part.indexOf(":")
      if (at > 0) root.style.setProperty(part.slice(0, at), part.slice(at + 1))
    }
    return true
  }
  function tellAccent(t) {
    const f = frameOf(t.id)
    const origin = frameOrigin(f)
    if (!origin || !accent || toldAccent.get(t.id) === accent) return
    toldAccent.set(t.id, accent)
    try { f.contentWindow.postMessage({ type: "dezzi-desk:accent", accent }, origin) } catch {}
  }
  function tellCursor(t) {
    if (t.kind !== "editor" || avatarCursor === null) return
    const f = frameOf(t.id)
    const origin = frameOrigin(f)
    if (!origin || toldCursor.get(t.id) === avatarCursor) return
    toldCursor.set(t.id, avatarCursor)
    try { f.contentWindow.postMessage({ type: "dezzi-desk:cursor", avatar: avatarCursor }, origin) } catch {}
  }
  // A message posted while the frame still held about:blank went nowhere: a
  // loaded frame hears the theme, accent, cursor and open tabs again.
  framesEl.addEventListener("load", (ev) => {
    const t = ev.target && ev.target.tagName === "IFRAME" ? tabs.find((x) => x.id === ev.target.dataset.id) : null
    if (!t) return
    toldTheme.delete(t.id)
    toldAccent.delete(t.id)
    toldCursor.delete(t.id)
    toldTabs.delete(t.id)
    tellTheme(t)
    tellAccent(t)
    tellCursor(t)
    tellTabs(t)
  }, true)

  // The desk's names, with the renames it has not taken yet laid over them.
  function takeDeskNames(desk) {
    if (!desk || typeof desk !== "object") return false
    const next = { ...desk }
    for (const [app, name] of pendingNames) { if (name) next[app] = name; else delete next[app] }
    return takeNames(next)
  }
  function savePendingNames() {
    try { localStorage.setItem(PENDING_NAMES_KEY, JSON.stringify(Object.fromEntries(pendingNames))) } catch {}
  }
  // Sends every rename the desk has not taken. Drains in a while-loop so renames
  // added mid-flight are sent right away; 4xx rejections reconcile from /api/names.
  let sendingNames = null
  function sendNames() {
    sendingNames ??= (async () => {
      while (pendingNames.size) {
        const batch = [...pendingNames]
        let networkFailed = false
        for (const [app, name] of batch) {
          let r
          try { r = await fetch("/api/names", { method: "PUT", body: JSON.stringify({ app, name }), keepalive: true }) } catch { networkFailed = true; break }
          if (r && r.status >= 500) { networkFailed = true; break }
          if (pendingNames.get(app) === name) pendingNames.delete(app)
          savePendingNames()
          if (r && r.ok !== false) {
            tellHomes()
            post({ t: "apps" })
            const body = await r.json().catch(() => null)
            if (body && body.names && takeDeskNames(body.names)) render()
          } else if (r && r.status >= 400 && r.status < 500) {
            // Reconcile local optimistic state against authoritative desk names.
            namesLoaded = false
            void refreshNames()
          }
        }
        if (networkFailed) return
      }
    })().finally(() => { sendingNames = null })
    return sendingNames
  }
  async function refreshNames() {
    if (deskDown) return
    const r = await fetch("/api/names", { cache: "no-store" }).then((x) => x.json()).catch(() => null)
    if (r && r.names && typeof r.names === "object") {
      namesLoaded = true
      if (takeDeskNames(r.names)) render()
    }
  }
  const editorKey = (e) => e.url + "#" + e.pid
  // An editor tab is addressed by its editor's origin (url); src is the page in
  // it to load, when one was asked for — "Open in Mac app" hands over a path.
  const tabUrl = (t) => (t.kind === "home" ? homeUrl : t.src || t.url)
  const originOf = (u) => { try { return new URL(u).origin } catch { return null } }
  // Where a message to a tab's frame is addressed, or null while the frame shows
  // no page of its own: about:blank's origin is "null", and postMessage throws
  // on that.
  const frameOrigin = (f) => (f && /^https?:/.test(f.src) ? originOf(f.src) : null)
  // Every editor is framed on localhost, the host name apps treat as their dev
  // host (runtime/launcher.mjs, BROWSER_HOST). Older registry entries, saved
  // tabs and handed pages may say 127.0.0.1; they are the same editor.
  const onLocalhost = (u) => {
    if (typeof u !== "string") return u
    try {
      const origin = new URL(u).origin
      const x = new URL(u)
      if (x.hostname !== "127.0.0.1" || !u.startsWith(origin)) return u
      x.hostname = "localhost"
      return x.origin + u.slice(origin.length)
    } catch { return u }
  }
  // A URL's origin, spelled on localhost, when it is a page on this Mac.
  function localOrigin(u) {
    try {
      const x = new URL(u)
      if (x.protocol !== "http:" && x.protocol !== "https:") return null
      if (x.hostname !== "localhost" && x.hostname !== "127.0.0.1") return null
      return onLocalhost(x.origin)
    } catch { return null }
  }
  const DATA_ICON = ${DATA_ICON.toString()}
  const MAX_ICON_URL = ${MAX_TAB_ICON_URL}
  const MAX_ICON_DATA = ${MAX_TAB_ICON_DATA}
  const MAX_SAVED_ICON_DATA = ${MAX_SAVED_TAB_ICON_DATA}
  const DESK_ORIGIN = onLocalhost(location.origin)
  function cleanIcon(value, maxData = MAX_ICON_DATA) {
    if (typeof value !== "string") return undefined
    const s = value.trim()
    if (!s) return undefined
    if (DATA_ICON.test(s)) return s.length <= maxData ? s : undefined
    if (s.length > MAX_ICON_URL) return undefined
    try {
      const x = new URL(s)
      if (x.protocol !== "http:" && x.protocol !== "https:") return undefined
      if (x.hostname === "127.0.0.1") x.hostname = "localhost"
      if (x.origin === DESK_ORIGIN) return undefined
      return x.href
    } catch { return undefined }
  }
  // Tab id -> { url, img, loaded }: reuses one decoded <img> across the 2 s
  // poll's render() rebuilds so tabs never flicker or re-fetch favicons.
  const iconNodes = new Map()
  // Tab ids whose live iframe has reported dezzi-desk:icon since it last
  // loaded, so GET /api/editors' static <head> probe never overwrites live DOM.
  const iconFromFrame = new Set()
  // Tab id -> implicit "<origin>/favicon.ico" fallback tried once after the
  // prototype reports no <link rel="icon">.
  const fallbackIcons = new Map()
  // Icon URLs whose <img> fired error; skipped until the tab reloads or its
  // editor comes back, so a missing favicon never loops on the 2 s poll.
  const brokenIcons = new Set()
  function clearBrokenFor(t) {
    const origin = t && localOrigin(t.url)
    for (const u of [...brokenIcons]) {
      if ((t && u === t.icon) || (origin && localOrigin(u) === origin)) brokenIcons.delete(u)
    }
  }
  function resetTabIcon(t) {
    if (!t) return
    iconNodes.delete(t.id)
    iconFromFrame.delete(t.id)
    fallbackIcons.delete(t.id)
    clearBrokenFor(t)
  }
  function displayIconOf(t) {
    if (!t || t.kind !== "editor") return null
    const explicit = cleanIcon(t.icon)
    if (explicit && !brokenIcons.has(explicit)) return explicit
    const fallback = tabStatus(t) !== "stopped" ? cleanIcon(fallbackIcons.get(t.id)) : undefined
    if (fallback && !brokenIcons.has(fallback)) return fallback
    return null
  }
  function attachTabIcon(glyphEl, t) {
    const icon = displayIconOf(t)
    if (!icon) {
      iconNodes.delete(t.id)
      const old = glyphEl.querySelector(".favicon")
      if (old) old.remove()
      if (glyphEl.classList.contains("has-icon")) glyphEl.classList.remove("has-icon")
      return
    }
    let entry = iconNodes.get(t.id)
    if (!entry || entry.url !== icon) {
      const img = document.createElement("img")
      img.className = "favicon"
      img.alt = ""
      img.width = 16
      img.height = 16
      img.decoding = "async"
      img.referrerPolicy = "no-referrer"
      img.draggable = false
      entry = { url: icon, img, loaded: false }
      iconNodes.set(t.id, entry)
      img.onload = () => {
        if (iconNodes.get(t.id) !== entry) return
        entry.loaded = true
        if (img.parentElement) img.parentElement.classList.add("has-icon")
      }
      img.onerror = () => {
        if (iconNodes.get(t.id) !== entry) return
        brokenIcons.add(icon)
        iconNodes.delete(t.id)
        if (img.parentElement) img.parentElement.classList.remove("has-icon")
        img.remove()
      }
      img.src = icon
      if (img.complete && (img.naturalWidth > 0 || img.naturalHeight > 0)) entry.loaded = true
    }
    if (entry.img.parentElement !== glyphEl) {
      const old = glyphEl.querySelector(".favicon")
      if (old) old.remove()
      glyphEl.append(entry.img)
    }
    if (glyphEl.classList.contains("has-icon") !== entry.loaded) glyphEl.classList.toggle("has-icon", entry.loaded)
  }
  // Drop an in-page fragment anchor (#teams, #faq, trailing #) so a reload
  // anchors at the top of the page. Hash-router routes (#/checkout, #!/page)
  // name the page itself and stay.
  const withoutAnchor = (u) => {
    if (typeof u !== "string" || !u) return u
    try {
      const x = new URL(u)
      const isRoute = x.hash.startsWith("#/") || x.hash.startsWith("#!/")
      if (!isRoute && (x.hash || x.href.endsWith("#"))) {
        x.hash = ""
        return x.href
      }
      return u
    } catch { return u }
  }

  // ---- Windows ----
  //
  // Each window of the app names itself in its address (?window=): "main" is
  // the one the app opens with, and a tab pulled out of a window opens a
  // window of its own. Each keeps its tabs under its own key. The windows tell
  // each other what they show over a BroadcastChannel ("dezzi-desk"),
  // every message carrying "from" (the sender's id) and, when meant for one
  // window, "to":
  //
  //   hello    a window opening asks whether its id is taken ("want")
  //   state    every second: its tabs, title, when it was focused, where its strip is on screen
  //   bye      it is going: closed, reloading, or the app quitting
  //   claimed  its frame took an editor's socket: other windows drop their tab on it
  //   names    a rename, so every window shows it at once
  //   accent   a color picked on Home here ("accent"): every window wears it and tells its frames
  //   archived an app was archived here ("apps", its key's spellings): its tabs go
  //   restored an app was restored here: its tabs are revived again when selected
  //   reveal   show the tab on this editor ("url"), asked by a window that has none
  //   hover    a tab dragged from it is over this strip ("x"), or left it (no "x")
  //   adopt    take this tab ("tab"), dropped at "x"; answered by
  //   adopted  the tab is in; the sender takes it out ("req")
  //
  // A window's id:   probing --150 ms, nobody has it--> its id
  //                  probing --a peer has it, or the app opened with peers up, or it yielded--> a new w<id>
  // A peer:          present (a state in the last 3.5 s) --3.5 s silent--> pruned
  //                  present --bye--> gone; 2 s later, unless it said hello again
  //                  or this window is going too, it is forgotten: closed on its
  //                  own, it does not come back with the app.
  // This window:     open --last tab given away--> closing --closed--> gone
  //                  closing --close refused for 2 s--> open, with a Home tab
  //                  open --pagehide--> its record says when it closed (closedAt)
  //                  At launch: closed within 5 s of the last one --> reopened by the desk,
  //                  earlier --> forgotten; one the desk cannot open gives its tabs to the first window.
  const params = new URLSearchParams(location.search)
  const launched = !params.get("window")
  let wid = params.get("window") || "main"
  const keyOf = (w) => (w === "main" ? KEY : KEY + ":" + w)
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("dezzi-desk") : null
  // Other windows, by id: { tabs, title, focusedAt, geo, seen }.
  const peers = new Map()
  // Until this window knows its id, it speaks under a name nobody else has.
  const probeId = "?" + Math.random().toString(36).slice(2, 9)
  // Two windows that open at once both ask before either answers. The one
  // with the higher probe name lets the other have the id they both want.
  let yielded = false
  let focusedAt = document.hasFocus() ? Date.now() : 0
  // Whether this window opened on saved tabs, and when that record says it closed.
  let hadRecord = false, closedAt = 0

  // ---- Saving this window's tabs ----
  //
  // Where this window's tabs may be written. The page's own storage can be
  // older than the desk's copy (PUT /api/tabs), each stamped with when it was
  // saved (savedAt): the window moved from 127.0.0.1 to localhost and opened
  // with nothing, or Chrome quit before it wrote the page's last change
  // (measured: tabs closed a moment before quitting came back). So a page
  // takes the desk's copy when it is newer than its own, and writes nothing
  // until the desk has answered: its stale or lone-Home tabs would replace
  // the newer copy.
  //
  //   identifying --150 ms, the id is its own-->           restoring
  //   identifying --another window has the id-->           mirroring  (a new id and a Home tab)
  //   restoring   --the desk answers-->                    mirroring  (the newer copy wins; the app's
  //                                                                    first window reopens the others)
  //   restoring   --no desk, but a copy of its own-->      mirroring
  //   restoring   --no desk, no copy-->                    restoring  (asks again on the next poll)
  //   mirroring   --its last tab went to another window--> closing
  //   closing     --window.close() refused for 2 s-->      mirroring  (a Home tab)
  //
  // Only "mirroring" writes: to this origin's storage and to the desk's copy.
  let persistence = channel ? "identifying" : "restoring"
  function setPersistence(next) { persistence = next }
  const identified = () => persistence !== "identifying"
  const isGone = () => persistence === "closing"

  const pageReloaded = (() => {
    try {
      const nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0]
      return Boolean(nav && nav.type === "reload")
    } catch { return false }
  })()

  function adopt(s) {
    tabs = hasTabs(s) ? s.tabs : [{ id: uid(), kind: "home" }]
    active = tabs.some((t) => t.id === s?.active) ? s.active : tabs[0].id
    hadRecord = hasTabs(s)
    closedAt = hadRecord ? s.closedAt || 0 : 0
    for (const t of tabs) {
      t.url = onLocalhost(t.url)
      t.src = onLocalhost(t.src)
      if (t.kind === "editor") t.icon = cleanIcon(t.icon)
      else delete t.icon
    }
    if (pageReloaded) {
      const cur = tabs.find((t) => t.id === active)
      if (cur && cur.kind === "editor" && cur.src) cur.src = withoutAnchor(cur.src)
    }
  }
  let saved = readLocal(keyOf(wid))
  adopt(saved)
  // Of two saved copies of one window, the one saved later; a copy with no tabs never wins.
  const newer = (a, b) => (hasTabs(b) && (!hasTabs(a) || (b.savedAt || 0) > (a.savedAt || 0)) ? b : a)
  // One restore at a time: a poll that comes while one is out waits for it.
  let restoring = null
  function restore() {
    restoring ??= (async () => {
      const ask = new AbortController(), timer = setTimeout(() => ask.abort(), 1500)
      let desk
      try {
        desk = await fetch("/api/tabs?window=" + wid, { cache: "no-store", signal: ask.signal }).then((r) => r.json())
      } catch {
        // No desk to ask: the page's own copy is the best there is.
      }
      clearTimeout(timer)
      if (persistence !== "restoring") return
      if (desk === undefined && !hasTabs(saved)) return
      if (desk !== undefined && newer(saved, desk) === desk) adopt(desk)
      if (launched && channel) await reopenWindows()
      if (persistence !== "restoring") return
      setPersistence("mirroring")
      persist()
    })().finally(() => { restoring = null })
    return restoring
  }

  // Which window this is. The app's first window opens on "/", and so does a
  // window from File › New Window: the first is "main" and reopens the
  // windows saved with it; a new one, opened while other windows are up, gets
  // an id and a Home tab of its own. Its address then names it, so a reload
  // keeps it. A new window is not the launch, so its boot sheet does not greet
  // (notLaunched).
  const identifying = (async () => {
    if (!channel) return
    post({ t: "hello", want: wid })
    await new Promise((r) => setTimeout(r, 150))
    if ((launched && peers.size) || peers.has(wid) || yielded) {
      wid = "w" + uid()
      saved = null
      adopt(null)
      setPersistence("mirroring")
      notLaunched()
    } else {
      setPersistence("restoring")
    }
    try { history.replaceState(history.state, "", location.pathname + "?window=" + wid + location.hash) } catch {}
    announce()
  })()

  // Every window saved here besides this one: the desk's copy, or the page's
  // own when that is newer.
  async function savedWindows() {
    let all = {}, goneAt = {}
    try {
      const r = await fetch("/api/tabs?all=1", { cache: "no-store" }).then((x) => x.json())
      all = r.windows || {}
      goneAt = r.gone || {}
    } catch {}
    const keys = []
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i))
    for (const k of keys) {
      if (!k || !k.startsWith(KEY + ":")) continue
      const s = readLocal(k), w = k.slice(KEY.length + 1)
      // A copy of a window that closed after it was saved: Chrome dropped
      // that window's last write to this storage when the app quit.
      if (s && goneAt[w] >= (s.savedAt || 0)) { localStorage.removeItem(k); continue }
      if (s && newer(all[w], s) === s) all[w] = s
    }
    delete all[wid]
    // A window that is up already is not opened again.
    for (const w of peers.keys()) delete all[w]
    return Object.entries(all).filter(([, s]) => hasTabs(s))
  }
  function forget(w) {
    localStorage.removeItem(keyOf(w))
    return fetch("/api/tabs", { method: "PUT", body: JSON.stringify({ window: w, gone: true, savedAt: Date.now() }) }).catch(() => {})
  }
  // The app started again. Chrome reopens only its first window, so that
  // window asks the desk to reopen the others saved with it. Windows that
  // closed within a few seconds of the last one were the app quitting, and
  // come back; one closed on its own before that does not. A window the desk
  // cannot open gives its tabs to this one, so no tab is lost.
  async function reopenWindows() {
    const others = await savedWindows()
    if (!others.length) return
    const latest = Math.max(closedAt, ...others.map(([, s]) => s.closedAt || 0))
    const recent = (at) => !at || at >= latest - 5000
    const keep = others.filter(([, s]) => recent(s.closedAt))
    for (const [w] of others) if (!keep.some(([k]) => k === w)) forget(w)
    // This window closed on its own before the others did: it opens as the
    // window that was still up.
    if ((!hadRecord || !recent(closedAt)) && keep.length) {
      const [w, s] = keep.shift()
      adopt({ ...s, closedAt: 0 })
      forget(w)
    }
    const opened = await Promise.all(
      keep.map(([w]) =>
        fetch("/api/windows/open", { method: "POST", body: JSON.stringify({ window: w }) })
          .then((r) => r.json()).then((r) => r.ok === true).catch(() => false)
      )
    )
    for (let i = 0; i < keep.length; i += 1) {
      if (opened[i]) continue
      const [w, s] = keep[i]
      // This window's own tab on an editor wins over the one joining it.
      for (const t of s.tabs) if (!(t.kind === "editor" && tabs.some((x) => x.kind === "editor" && x.url === onLocalhost(t.url)))) {
        tabs.push({ ...t, url: onLocalhost(t.url), src: onLocalhost(t.src), icon: t.kind === "editor" ? cleanIcon(t.icon) : undefined })
      }
      forget(w)
    }
    render()
  }

  const tabStateWithBody = () => {
    const picked = tabs.map(pick)
    const state = { tabs: picked, active }
    const body = JSON.stringify(state)
    // Keep persisted state well under the desk's 64 KB PUT /api/tabs limit
    // even when many tabs carry inline data: favicons.
    if (body.length > 48 * 1024) {
      const trimmed = { tabs: picked.map((t) => (t.icon && t.icon.startsWith("data:") ? { ...t, icon: undefined } : t)), active }
      return { state: trimmed, body: JSON.stringify(trimmed) }
    }
    return { state, body }
  }
  const tabState = () => tabStateWithBody().state
  // The body last sent to the desk, or null to send the next one whatever it is.
  let mirrored = null
  function persist() {
    if (persistence !== "mirroring") return
    const { state, body } = tabStateWithBody()
    // Stamped only when something changed: render runs on every poll.
    if (body === mirrored) return
    mirrored = body
    const stamped = { ...state, savedAt: Date.now() }
    localStorage.setItem(keyOf(wid), JSON.stringify(stamped))
    // A desk that did not hear it (no answer, or a 5xx) is sent it again on
    // the next render. A 4xx refuses this body for good (more than 100 tabs,
    // or over 64 KB): sending it again would be refused again.
    const retry = () => { if (mirrored === body) mirrored = null }
    fetch("/api/tabs", { method: "PUT", body: JSON.stringify({ ...stamped, window: wid }), keepalive: true })
      .then((r) => { if (r && r.status >= 500) retry() }, retry)
  }
  // A window that closes says when, in this origin's storage, so the app
  // reopens it only with the windows that closed with it (reopenWindows). A
  // reload writes it too, and the page that loads next saves over it. Chrome
  // drops a request a closing window sends, so the desk's copy hears of it
  // from the windows still up (see "bye" below).
  let leaving = false
  addEventListener("pageshow", () => { leaving = false })
  addEventListener("pagehide", () => {
    leaving = true
    post({ t: "bye" })
    if (persistence !== "mirroring") return
    const stamped = { ...tabState(), savedAt: Date.now(), closedAt: Date.now() }
    localStorage.setItem(keyOf(wid), JSON.stringify(stamped))
    fetch("/api/tabs", { method: "PUT", body: JSON.stringify({ ...stamped, window: wid }), keepalive: true }).catch(() => {})
  })

  function post(message) {
    if (channel) try { channel.postMessage({ ...message, from: identified() ? wid : probeId }) } catch {}
  }
  // Cached strip bounding rect so announce() never triggers a forced sync layout after render().
  const stripEl = $("strip")
  let cachedStripRect = null
  function stripRect() {
    if (cachedStripRect) return cachedStripRect
    const r = stripEl.getBoundingClientRect()
    if (r.width > 0 || r.height > 0) {
      cachedStripRect = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
      return cachedStripRect
    }
    return r
  }
  if (typeof ResizeObserver === "function") {
    try {
      new ResizeObserver(() => { cachedStripRect = null; cachedRoom = null }).observe(stripEl)
    } catch {}
  }
  let lastAnnounced = "", lastAnnouncedAt = 0
  // What the other windows need to know about this one.
  function announce(force = false) {
    if (!identified() || isGone()) return
    const cur = tabs.find((t) => t.id === active)
    const name = cur ? labelOf(cur) : "New"
    const payload = {
      t: "state",
      tabs: tabs.map((t) => ({ id: t.id, kind: t.kind, url: t.url, app: t.kind === "editor" ? appKeyOf(t) : null, live: t.kind === "editor" ? (!listed || tabStatus(t) !== "stopped") : true })),
      title: tabs.length > 1 ? name + " and " + (tabs.length - 1) + (tabs.length === 2 ? " other tab" : " other tabs") : name,
      focusedAt,
      geo: geometry(),
    }
    const sig = JSON.stringify(payload)
    const now = Date.now()
    if (!force && sig === lastAnnounced && now - lastAnnouncedAt < 5000) return
    lastAnnounced = sig
    lastAnnouncedAt = now
    post(payload)
  }
  // Where this page's viewport and tab strip are on screen. Measured from a
  // pointer event when there has been one; until then, the window's frame is
  // taken to be all above the page, as it is with no title bar.
  let calibrated = null
  function geometry() {
    const r = stripRect()
    const cal = calibrated || { x: 0, y: outerHeight - innerHeight }
    return { x: screenX + cal.x, y: screenY + cal.y, w: innerWidth, h: innerHeight,
      strip: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }
  }
  addEventListener("pointermove", (ev) => {
    calibrated = { x: ev.screenX - ev.clientX - screenX, y: ev.screenY - ev.clientY - screenY }
  }, { passive: true })
  const PEER_TTL_MS = 30000
  const editorPeer = (url) => [...peers].find(([, p]) => (p.tabs || []).some((t) => t.kind === "editor" && t.url === url))?.[0]
  function prunePeers() {
    let pruned = false
    for (const [id, p] of peers) if (Date.now() - p.seen > PEER_TTL_MS) { peers.delete(id); pruned = true }
    if (pruned) tellAllTabs()
  }

  // An editor tab gets no frame until the first editor list names its app's
  // last page: given its saved page first, every editor tab loaded twice as the
  // window opened. A desk that does not answer holds them back 1.5 s at most.
  let listed = false
  setTimeout(() => { if (!listed) { listed = true; render() } }, 1500)

  // One toast at a time, with at most one action ({ label, name, run }; name
  // is the button's accessible name). It stays while the pointer or the focus
  // is on it, and Escape dismisses it. One with an action stays about six
  // seconds, as Home's does, long enough to reach its Undo.
  // One toast in the window, too: Home draws its own at the same foot, and the
  // two overlapped (journey b: the desk's drawn over Home's by 35 px). The
  // desk and the Home tab in front tell each other when they show one
  // (dezzi-desk:toast, with when it showed and whether it has an
  // action), and one of the two stays (toastWins): the one with an action
  // when only one has it, so a newer plain toast never drops an Undo (round 6
  // review m4), else the newer, by the time each side stamped (review S2:
  // crossing messages dropped both). The one that lost waits when an Undo
  // beat it, and shows when the Undo goes ("gone"). Only the Home tab in front
  // counts: a toast in a hidden frame is not in the window.
  const toastEl = $("toast"), toastAction = $("toastAction")
  const toastHeld = { pointer: false, focus: false }
  let toastLeft = 0, toastSince = 0
  // When the toast on screen showed, and its words, for one that loses to an Undo.
  let toastShownAt = 0, toastNow = null
  // The Home tab whose toast with an action stays up, until when (it says
  // "gone" sooner), and the newest plain toast that waits for an Undo to go.
  // The hold is set only while Home's Undo is the one on screen, and lasts
  // about one held Undo (6 s) plus a margin: a hold that outlived its toast
  // swallowed every toast after it (round 6 re-review N1).
  let homeAction = null, homeActionTimer = 0, waitingToast = null
  const ACTION_HOLD_MAX = 15000
  function setHomeAction(next) {
    clearTimeout(homeActionTimer)
    homeActionTimer = 0
    homeAction = next
    if (next) {
      const wait = Math.max(0, next.until - Date.now())
      homeActionTimer = setTimeout(() => {
        homeActionTimer = 0
        if (homeAction === next) { homeAction = null; showWaitingToast() }
      }, wait)
    }
  }
  // The wall clock, which every frame on the machine shares: a frame's own
  // monotonic clock stops in sleep, so an older document's stamps lagged and
  // its newer toast lost (re-review N7).
  const clock = () => Date.now()
  const actionUp = () => !toastEl.hidden && toastEl.classList.contains("has-action")
  const homeHolds = () => Boolean(homeAction) && homeAction.tab === active && Date.now() < homeAction.until
  // Whether "theirs" stays over "mine". A tie goes to the desk, so both sides agree.
  const toastWins = (theirs, mine, tie) => (theirs.action !== mine.action ? theirs.action : theirs.shownAt > mine.shownAt || (tie && theirs.shownAt === mine.shownAt))
  // The Home tab in front, told about the desk's toast; no other Home hears it.
  function tellFrontHome(extra) {
    const t = tabs.find((x) => x.id === active && x.kind === "home")
    const f = t && frameOf(t.id)
    const origin = frameOrigin(f)
    if (origin) try { f.contentWindow.postMessage({ type: "dezzi-desk:toast", ...extra }, origin) } catch {}
  }
  const toastFact = () => (toastEl.hidden ? { gone: true } : { shownAt: toastShownAt, action: actionUp() })
  function toast(text, ms = 3200, action = null) {
    if (!action && (actionUp() || homeHolds())) { waitingToast = [text, ms]; return }
    // A new Undo is newer than Home's, so Home's goes and holds nothing; a
    // newer one of Home's says so after this (re-review N1).
    if (action) setHomeAction(null)
    waitingToast = null
    $("toastText").textContent = text
    toastAction.hidden = !action
    toastAction.textContent = action ? action.label : ""
    if (action) toastAction.setAttribute("aria-label", action.name || action.label)
    else toastAction.removeAttribute("aria-label")
    toastAction.disabled = false
    toastAction.onclick = action ? () => { toastAction.disabled = true; dismissToast(); action.run() } : null
    toastEl.classList.toggle("has-action", Boolean(action))
    toastEl.hidden = false
    toastHeld.pointer = toastEl.matches(":hover")
    toastHeld.focus = toastEl.contains(document.activeElement)
    toastLeft = action ? Math.max(ms, 6000) : ms
    toastShownAt = clock()
    toastNow = action ? null : [text, ms]
    runToast()
    tellFrontHome({ shownAt: toastShownAt, action: Boolean(action) })
  }
  function showWaitingToast() {
    if (!waitingToast || actionUp() || homeHolds()) return
    const [text, ms] = waitingToast
    toast(text, ms)
  }
  function runToast() {
    clearTimeout(toast.t)
    if (toastHeld.pointer || toastHeld.focus) return
    toastSince = Date.now()
    toast.t = setTimeout(dismissToast, toastLeft)
  }
  function holdToast(why, on) {
    if (toastEl.hidden) return
    const held = toastHeld.pointer || toastHeld.focus
    toastHeld[why] = on
    const holding = toastHeld.pointer || toastHeld.focus
    if (holding && !held) { clearTimeout(toast.t); toastLeft = Math.max(1000, toastLeft - (Date.now() - toastSince)) }
    else if (!holding && held) runToast()
  }
  // quiet: Home's toast took the place. Home still hears "gone" for an Undo,
  // so a hold it set for it never outlives it (re-review N1).
  function dismissToast(quiet = false) {
    clearTimeout(toast.t)
    if (toastEl.hidden) return
    const had = toastEl.contains(document.activeElement)
    const hadAction = actionUp()
    toastEl.hidden = true
    toastHeld.pointer = toastHeld.focus = false
    if (had) { document.activeElement.blur(); focusFront() }
    if (hadAction) tellFrontHome({ gone: true })
    if (!quiet) showWaitingToast()
  }
  toastEl.addEventListener("pointerenter", () => holdToast("pointer", true))
  toastEl.addEventListener("pointerleave", () => holdToast("pointer", false))
  toastEl.addEventListener("focusin", () => holdToast("focus", true))
  toastEl.addEventListener("focusout", (ev) => { if (!toastEl.contains(ev.relatedTarget)) holdToast("focus", false) })
  // Escape on the toast is the toast's, not the editor's in front.
  toastEl.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); dismissToast() } })

  const NEW_GLYPH = ${JSON.stringify(glyph("grid_view", 16))}
  const EDIT_GLYPH = ${JSON.stringify(glyph("web_asset", 16))}
  const X = ${JSON.stringify(glyph("close", 16))}

  // Keyed tab DOM nodes + event delegation on tabsEl so idle polls and tab
  // switches never destroy/reparse SVGs, re-attach closures, or drop focus.
  const tabNodes = new Map()
  let lastTabCount = ""
  let incomingEl = null
  tabsEl.addEventListener("mousedown", (ev) => {
    if (ev.button !== 1) return
    const el = ev.target && ev.target.closest ? ev.target.closest(".tab[data-id]") : null
    if (!el) return
    ev.preventDefault()
    closeByMouse(el.dataset.id)
  })
  tabsEl.addEventListener("click", (ev) => {
    const el = ev.target && ev.target.closest ? ev.target.closest(".tab[data-id]") : null
    if (!el) return
    if (ev.target.closest(".close")) closeByMouse(el.dataset.id)
    else select(el.dataset.id)
  })
  tabsEl.addEventListener("contextmenu", (ev) => {
    const el = ev.target && ev.target.closest ? ev.target.closest(".tab[data-id]") : null
    if (!el) return
    ev.preventDefault()
    openMenu(el.dataset.id, ev.clientX, ev.clientY)
  })
  tabsEl.addEventListener("dblclick", (ev) => {
    const el = ev.target && ev.target.closest ? ev.target.closest(".tab[data-id]") : null
    if (!el || ev.target.closest(".close")) return
    startRename(el.dataset.id)
  })
  tabsEl.addEventListener("keydown", (ev) => {
    const el = ev.target && ev.target.closest ? ev.target.closest(".tab[data-id]") : null
    if (!el) return
    const id = el.dataset.id
    const i = tabs.findIndex((x) => x.id === id)
    if (i < 0) return
    if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
      ev.preventDefault()
      // ⌘⇧← and ⌘⇧→ move the tab; the arrows alone move between tabs.
      if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey) return moveTab(id, ev.key === "ArrowRight" ? 1 : -1)
      const n = (i + (ev.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length
      select(tabs[n].id); focusTab(tabs[n].id)
    } else if (ev.key === "F2") {
      ev.preventDefault()
      startRename(id)
    } else if (ev.key === "ContextMenu" || (ev.key === "F10" && ev.shiftKey)) {
      ev.preventDefault()
      const r = el.getBoundingClientRect()
      openMenu(id, r.left, r.bottom + 4, true)
    }
  })

  function buildTabNode(t, hasClose) {
    const el = document.createElement("div")
    el.className = hasClose ? "tab" : "tab no-close"
    el.setAttribute("role", "tab")
    el.dataset.id = t.id
    el.dataset.tipId = "tab:" + t.id
    el.innerHTML = '<span class="glyph">' + (t.kind === "home" ? NEW_GLYPH : EDIT_GLYPH) + '</span><span class="label"></span>' +
      (hasClose ? '<span class="close" role="button" aria-label="Close tab">' + X + "</span>" : "")
    return {
      el,
      glyphEl: el.querySelector(".glyph"),
      labelEl: el.querySelector(".label"),
      kind: t.kind,
      hasClose,
      stateClass: "",
      selected: null,
      name: null,
      detail: null,
    }
  }

  let toastFront = null
  function render() {
    if (typeof document === "undefined" || !document) return
    // A tab being pressed or dragged keeps its element: the strip is rebuilt
    // when the drag ends.
    // A tab being renamed keeps its field, and what is typed in it, until the
    // name is saved or let go.
    if (press || drag || renaming) { syncFrames(); tellAllTabs(); persist(); announce(); return }
    const kept = keyboardTab()
    const seen = new Set()
    const desired = []
    let tipAnchorChanged = false
    const incNode = incoming ? incomingTab() : null
    for (let i = 0; i < tabs.length; i += 1) {
      const t = tabs[i]
      if (incNode && incoming.index === i) desired.push(incNode)
      seen.add(t.id)
      const hasClose = tabs.length > 1 && t.kind !== "home"
      let rec = tabNodes.get(t.id)
      if (!rec || rec.kind !== t.kind || rec.hasClose !== hasClose || !rec.labelEl.isConnected) {
        if (rec && rec.el.parentNode === tabsEl) rec.el.remove()
        rec = buildTabNode(t, hasClose)
        tabNodes.set(t.id, rec)
        if (tipFor === "tab:" + t.id) tipAnchorChanged = true
      }
      const isSelected = t.id === active
      if (rec.selected !== isSelected) {
        rec.selected = isSelected
        rec.el.tabIndex = isSelected ? 0 : -1
        rec.el.setAttribute("aria-selected", String(isSelected))
      }
      const stateClass = tabStatus(t) === "stopped" && health ? (isArchived(t) ? "archived" : "dead") : ""
      if (rec.stateClass !== stateClass) {
        if (rec.stateClass) rec.el.classList.remove(rec.stateClass)
        if (stateClass) rec.el.classList.add(stateClass)
        rec.stateClass = stateClass
      }
      const name = labelOf(t)
      const detail = t.kind === "home" ? hostOf(homeUrl) || "" : appAddress(editors.find((e) => e.url === t.url)) || ""
      if (rec.name !== name) {
        rec.name = name
        rec.labelEl.textContent = name
        rec.el.dataset.tipName = name
        if (tipFor === "tab:" + t.id) tipAnchorChanged = true
      }
      if (rec.detail !== detail) {
        rec.detail = detail
        rec.el.dataset.tipDetail = detail
        if (tipFor === "tab:" + t.id) tipAnchorChanged = true
      }
      if (t.kind === "editor") attachTabIcon(rec.glyphEl, t)
      desired.push(rec.el)
    }
    if (incNode && incoming.index >= tabs.length) desired.push(incNode)
    for (const [id, rec] of tabNodes) {
      if (!seen.has(id)) {
        if (rec.el.parentNode === tabsEl) rec.el.remove()
        tabNodes.delete(id)
        if (tipFor === "tab:" + id) tipAnchorChanged = true
      }
    }
    if (incomingEl && incomingEl !== incNode && incomingEl.parentNode === tabsEl) incomingEl.remove()
    incomingEl = incNode
    // Reconcile child order in place: no DOM writes when order is unchanged.
    let orderSame = tabsEl.children.length === desired.length
    if (orderSame) {
      for (let i = 0; i < desired.length; i += 1) {
        if (tabsEl.children[i] !== desired[i]) { orderSame = false; break }
      }
    }
    if (!orderSame) {
      for (let i = 0; i < desired.length; i += 1) {
        const want = desired[i]
        const cur = tabsEl.children[i]
        if (cur !== want) tabsEl.insertBefore(want, cur || null)
      }
      while (tabsEl.children.length > desired.length) tabsEl.lastChild.remove()
      if (tipFor) tipAnchorChanged = true
    }
    const nStr = String(desired.length)
    if (lastTabCount !== nStr) {
      lastTabCount = nStr
      tabsEl.style.setProperty("--n", nStr)
    }
    layoutTabs()
    if (kept && document.activeElement !== tabNodes.get(kept)?.el) focusTab(kept)
    if (tipFor && tipAnchorChanged) {
      const el = [...tabsEl.children].find((c) => c.dataset.tipId === tipFor)
      if (el) showTip(el); else hideTip()
    }
    syncFrames()
    tellAllTabs()
    persist()
    announce()
  }
  const focusTab = (id) => (tabNodes.get(id)?.el || tabsEl.querySelector('.tab[data-id="' + id + '"]'))?.focus()
  // Whether the keyboard, not a pointer, put focus on "el". The try is for an
  // engine that cannot parse :focus-visible.
  const byKeyboard = (el) => { try { return el.matches(":focus-visible") } catch { return false } }
  // The tab the keyboard is on, if any.
  function keyboardTab() {
    if (typeof document === "undefined" || !document) return null
    const el = document.activeElement?.closest?.(".tab[data-id]")
    return el && byKeyboard(el) ? el.dataset.id : null
  }

  // ---- Renaming a tab ----
  //
  // The name turns into a field on the tab. Enter or a click elsewhere saves
  // it, Escape lets it go, and an empty name gives the tab back its folder's
  // name. The name belongs to the app, not to this one tab: it follows the app
  // into any tab and any window that shows it, and survives the app quitting.
  let renaming = null
  function startRename(id) {
    const t = tabs.find((x) => x.id === id)
    if (!t || t.kind !== "editor" || drag) return
    closeMenu()
    hideTip()
    endClosing()
    if (renaming) finishRename(true)
    if (active !== id) select(id)
    else render()
    const el = tabsEl.querySelector('.tab[data-id="' + id + '"]')
    const label = el?.querySelector(".label")
    if (!label) return
    renaming = id
    const input = document.createElement("input")
    input.className = "rename"
    input.value = labelOf(t)
    input.maxLength = 80
    input.spellcheck = false
    input.setAttribute("aria-label", "Tab name")
    input.placeholder = t.name || ""
    // Keys typed here are the field's: not the tab's arrows, ⌘W, or the editor's.
    input.onkeydown = (ev) => {
      ev.stopPropagation()
      if (ev.key === "Enter") { ev.preventDefault(); finishRename(true) }
      else if (ev.key === "Escape") { ev.preventDefault(); finishRename(false) }
    }
    input.onblur = () => finishRename(true)
    input.onclick = (ev) => ev.stopPropagation()
    input.ondblclick = (ev) => ev.stopPropagation()
    label.replaceWith(input)
    input.focus()
    input.select()
  }
  function finishRename(save) {
    const id = renaming
    if (!id) return
    renaming = null
    const input = tabsEl.querySelector("input.rename")
    const t = tabs.find((x) => x.id === id)
    if (save && t && input) setName(t, input.value)
    const had = input && document.activeElement === input
    render()
    if (had) focusTab(id)
  }
  function setName(t, value) {
    const name = String(value).trim().slice(0, 80)
    const key = nameKey(t)
    if (!key) return
    const next = { ...names }
    // A name saved before the app was known gives way to one under the app.
    const stale = t.url !== key && t.url in next
    if (stale) delete next[t.url]
    // The folder's own name is no name of the person's: the tab follows the folder again.
    // Every spelling of the app's key gets it, so each surface reading one finds it.
    const keys = t.kind === "editor" && key !== t.url ? spellingsOf(key) : [key]
    for (const k of keys) {
      if (!name || name === t.name) delete next[k]
      else next[k] = name
    }
    if (!takeNames(next)) return
    post({ t: "names", names })
    if (stale) pendingNames.set(t.url, "")
    for (const k of keys) pendingNames.set(k, next[k] || "")
    savePendingNames()
    sendNames()
  }

  const tipEl = $("tip")
  let tipFor = null, tipQuiet = null
  // The app the editor shows, as the browser opens it: two editors on one
  // project share a name and differ only here. Apps run on localhost
  // (runtime/launcher.mjs, BROWSER_HOST), whatever host the registry says.
  const hostOf = (url) => { try { const u = new URL(url); return "localhost" + (u.port ? ":" + u.port : "") } catch { return null } }
  const appAddress = (e) => (e && e.appUrl ? hostOf(e.appUrl) : null)
  // What "Copy address" copies: the page the tab shows, at the address the
  // tip names, so it opens the app itself rather than its editor. The editor
  // serves the app's pages at the same paths. A stopped tab that knows its app
  // still has its address; Home has the start screen's.
  function addressOf(t) {
    if (!t) return null
    if (t.kind === "home") { try { return new URL(homeUrl).href } catch { return null } }
    const e = editors.find((x) => x.url === t.url)
    let origin = null
    try { if (e && e.appUrl) origin = new URL(e.appUrl).protocol + "//" + hostOf(e.appUrl) } catch {}
    if (!origin && t.app) origin = "http://localhost:" + portOfApp(t.app)
    if (!origin) return null
    let page = "/"
    try { const u = new URL(t.src); if (u.origin === originOf(t.url)) page = u.pathname + u.search + u.hash } catch {}
    return origin + page
  }
  async function copyAddress(id) {
    const address = addressOf(tabs.find((x) => x.id === id))
    if (!address) return
    try { await navigator.clipboard.writeText(address); toast("Copied " + address) }
    catch { toast("Could not copy " + address, 8000) }
  }
  function tipData(el, id, name, address) {
    el.dataset.tipId = id
    el.dataset.tipName = name
    el.dataset.tipDetail = address || ""
  }
  // The tip names the tab only when its name is cut short; a name shown in
  // full is not said twice. The address of what the tab shows is always there.
  function showTip(el) {
    const label = el.querySelector(".label")
    const cut = Boolean(label) && label.scrollWidth > label.clientWidth
    if (closing || (!cut && !el.dataset.tipDetail)) { hideTip(); return }
    tipFor = el.dataset.tipId
    tipEl.firstChild.textContent = el.dataset.tipName
    tipEl.firstChild.hidden = !cut
    tipEl.lastChild.textContent = el.dataset.tipDetail
    tipEl.lastChild.hidden = !el.dataset.tipDetail
    // Under the tab's body, which starts --ext into its box.
    const r = el.getBoundingClientRect(), inset = el.matches(".tab") ? 8 : 0
    const x = Math.max(8, Math.min(r.left + inset, innerWidth - tipEl.offsetWidth - 8))
    tipEl.style.transform = "translate(" + Math.round(x) + "px, " + Math.round(r.bottom + 6) + "px)"
    tipEl.classList.add("open")
  }
  function showActionTip(el) {
    const detail = el && el.dataset.tipDetail
    if (!detail || el.hidden) { if (tipFor === "bootAction") hideTip(); return }
    tipFor = "bootAction"
    tipEl.firstChild.hidden = true
    tipEl.lastChild.textContent = detail
    tipEl.lastChild.hidden = false
    tipEl.removeAttribute("aria-hidden")
    tipEl.setAttribute("role", "tooltip")
    el.setAttribute("aria-describedby", "tip")
    const r = el.getBoundingClientRect()
    const w = tipEl.offsetWidth || 0
    const h = tipEl.offsetHeight || 28
    const x = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8))
    const below = r.bottom + 8
    const y = below + h > innerHeight - 8 ? Math.max(8, r.top - h - 8) : below
    tipEl.style.transform = "translate(" + Math.round(x) + "px, " + Math.round(y) + "px)"
    tipEl.classList.add("open")
  }
  function hideTip() {
    tipFor = null
    tipEl.classList.remove("open")
    tipEl.setAttribute("aria-hidden", "true")
    tipEl.removeAttribute("role")
    const action = $("bootAction")
    if (action && action.getAttribute("aria-describedby") === "tip") action.removeAttribute("aria-describedby")
  }
  tabsEl.addEventListener("pointerover", (ev) => {
    const el = ev.target.closest(".tab")
    if (el && el.dataset.tipId !== tipFor && el.dataset.tipId !== tipQuiet) showTip(el)
  })
  tabsEl.addEventListener("pointerout", (ev) => {
    const to = ev.relatedTarget && ev.relatedTarget.closest ? ev.relatedTarget.closest(".tab") : null
    if (to && to.dataset.tipId === ev.target.closest(".tab")?.dataset.tipId) return
    tipQuiet = null
    if (!to) hideTip()
  })
  // A press closes the tip, as a native one closes, until the pointer leaves the tab.
  tabsEl.addEventListener("pointerdown", (ev) => {
    tipQuiet = ev.target.closest(".tab")?.dataset.tipId ?? null
    hideTip()
  })
  // A name cut short must be readable from the keyboard too.
  tabsEl.addEventListener("focusin", (ev) => {
    const el = ev.target.closest(".tab")
    if (el && byKeyboard(el)) showTip(el)
  })
  tabsEl.addEventListener("focusout", (ev) => {
    if (!tabsEl.contains(ev.relatedTarget) && !tabsEl.querySelector(".tab:hover")) hideTip()
  })
  // Closed when the app goes to the background, not when an editor frame takes
  // focus: that blurs this page too, and editors focus themselves as they load.
  addEventListener("blur", () => { if (document.activeElement?.tagName !== "IFRAME") { hideTip(); clearAvatarHover() } })

  // ---- A tab and its frame ----
  //
  // What an editor tab is, read off its fields and the last editor list:
  //
  //   new      sent to an editor (key null) the next list will name
  //   live     its editor (key, "url#pid") is in the list
  //   stopped  its editor is not in the list: drawn struck through
  //   stale    in the background when its editor restarted: its frame is
  //            empty until it is selected, so it takes no socket unasked
  //
  //   new     --the list names its editor-->                   live
  //   new     --two lists that arrived, and 5 s since its frame
  //             loaded, without its editor-->                   stopped
  //   live    --its editor leaves the list-->                  stopped
  //   stopped --its editor is back, tab in the background-->   stale
  //   stopped --its editor is back, tab in front-->            live   (loads once)
  //   stopped --the desk started its editor, tab in front-->   new    (loads once, in a new frame)
  //   stopped --the desk started its editor, which another
  //             tab already shows-->                            closed (that tab is shown)
  //   stale   --selected-->                                    live   (loads)
  //   any     --a page handed over, or a go, onto it-->        live or new (loads)
  //
  // A stopped tab whose app is known asks the desk to start its editor when the
  // person acts on it: selects it, reloads it, or moves it here in front (a
  // revival, below). Coming to the front because a neighbour closed is not
  // one: after Stop on Home, closing Home would start the editor just
  // stopped. Nor is its editor leaving the list while it is in front.
  //
  // A new tab the lists keep not naming is a stopped tab: its editor ended
  // before any list named it (stopped right after the desk started it, or
  // gone while the window was closed). Left new, it was never drawn stopped,
  // and Reload only reloaded its frame onto the dead port. It takes a key no
  // editor has ("url#pid" always has a #), so it is drawn and saved stopped.
  // Like an editor that leaves the list, it starts nothing by itself, which
  // also keeps an editor that dies as it starts from being started in a loop.
  // The grace starts over whenever the tab's frame is pointed at a page.
  const NEW_GRACE_MS = 5000, NEW_GRACE_LISTS = 2, NEVER_NAMED = "never-named"
  // Tab id -> { at, lists }: when its frame last loaded, and the lists since.
  const unnamedSince = new Map()
  const restartGrace = (t) => { if (t.kind === "editor") unnamedSince.set(t.id, { at: Date.now(), lists: 0 }) }
  function tabStatus(t) {
    if (t.kind === "home") return "home"
    if (t.key === null || t.key === undefined) return "new"
    if (!editors.some((e) => e.url === t.url)) return "stopped"
    return t.stale ? "stale" : "live"
  }
  // The one way a tab's frame is pointed at a page. "url" becomes the tab's
  // page (src); without it the frame loads the page the tab already has.
  // "key", when given, is the editor the tab now follows.
  function loadTab(t, url, opts) {
    showingIn.delete(t.id)
    resetTabIcon(t)
    restartGrace(t)
    if (url !== undefined) t.src = url
    if (t.kind === "editor") t.stale = false
    if (opts && "key" in opts) t.key = opts.key
    const f = frameOf(t.id)
    if (f) {
      const nextUrl = tabUrl(t)
      if (opts && opts.replaceFrame && nextUrl && nextUrl.includes("#")) { removeFrame(t.id); syncFrames() }
      else f.src = nextUrl
    }
  }
  // Empties a background tab's frame; "src" is the page it loads once selected.
  function emptyTab(t, src) {
    showingIn.delete(t.id)
    iconNodes.delete(t.id)
    iconFromFrame.delete(t.id)
    fallbackIcons.delete(t.id)
    t.src = src
    t.stale = true
    const f = frameOf(t.id)
    if (f) f.src = "about:blank"
  }

  // ---- Starting a stopped tab's editor again ----
  //
  // The tab knows its app ("<project folder>|<app port>"), and the start
  // screen starts an app's editor once, on the app's remembered ports. The
  // desk asks it for this page (POST /api/editors/start): the start screen is
  // another origin. Only the tab in front has a revival, and it is this
  // page's alone, never saved:
  //
  //   asking        a start ask is out, or the desk could not ask yet     "Starting…"; asked again each poll
  //   starting      the editor is starting (its start-screen id)          "Starting…"; asked again with the id each poll
  //   starting-app  the app's dev server is starting (its jobId)          "Starting {name}…"; asked again with the jobId each poll
  //   waiting       its app is not running, or another app has its port   says so (+ Start app CTA when canStart); asked again each poll
  //   start-failed  starting the app failed                               says so (+ Try again CTA when canStart); asked again on CTA, Reload, or select
  //   failed        the editor did not start                              says so; asked again only by Reload or coming to the front
  //
  //   none     --Reload, a select, moved here in front, or the first list
  //              after the window opened or the desk came back, with it in front-->  asking
  //   any      --the desk says its app moved-->   asking (the tab takes the app on its new
  //                                                       port, its name too, and asks at once)
  //   any      --the desk says it is up-->        none   (the tab loads once, in a new frame;
  //                                                       or the tab already on that editor
  //                                                       is shown, and this one closes)
  //   any      --the list names its editor-->     none   (applyEditors loads it)
  //   any      --the tab leaves the front-->      none   (nothing more is asked)
  //
  // One ask at a time per tab. An answer for a revival that has ended, or for
  // an older one of the same tab, is dropped: one revival loads the tab once.
  // A tab under a revival gets no frame until it ends: the frame could only
  // show the refused connection, and the revival's load is its only load.
  // Waiting costs nothing: the desk probes the app's port and starts nothing
  // while nobody answers there. Only an explicit click on Start app / Try again
  // asks the desk to start the app itself ("startApp: true").
  let revival = null, revivalGeneration = 0
  // Tab id -> the generation of the revival whose ask is out for it.
  const asksOut = new Map()
  const portOfApp = (app) => String(app).slice(String(app).lastIndexOf("|") + 1)
  // Only once a list has arrived: before, every tab looks stopped.
  // Never an archived app's: using it again is the person's Restore, or Start on Home.
  const revivable = (t) => Boolean(t && t.kind === "editor" && t.app && listedBefore && !deskDown && tabStatus(t) === "stopped" && !isArchived(t))
  const MAX_MOVED_HOPS = 3
  function revive(t, { force = false } = {}) {
    if (!force && revival && revival.id === t.id && revival.state !== "failed" && revival.state !== "start-failed") {
      if (revival.state === "waiting") askRevival()
      return
    }
    revival = { id: t.id, generation: ++revivalGeneration, state: "asking", startId: null, jobId: null, kind: null, address: null, message: null, canStart: false, startHint: null, moves: 0, again: false, startApp: false }
    askRevival()
  }
  function startAppHere(id) {
    const t = tabs.find((x) => x.id === id)
    if (!t || t.id !== active || !revivable(t)) return
    if (revival && revival.id === t.id && revival.state === "starting-app") return
    const address = (revival && revival.address) || "localhost:" + portOfApp(t.app)
    const startHint = (revival && revival.startHint) || null
    revival = { id: t.id, generation: ++revivalGeneration, state: "starting-app", startId: null, jobId: null, kind: null, address, message: null, canStart: true, startHint, moves: 0, again: false, startApp: true }
    render()
    askRevival()
  }
  function askRevival() {
    const r = revival
    const t = r && r.state !== "failed" && r.state !== "start-failed" && tabs.find((x) => x.id === r.id)
    if (!t) return
    if (asksOut.has(t.id)) {
      // An older revival's ask is still out: this one asks once it is back.
      if (asksOut.get(t.id) !== r.generation) r.again = true
      return
    }
    asksOut.set(t.id, r.generation)
    const sentStartApp = Boolean(r.startApp)
    r.startApp = false
    const body = sentStartApp
      ? { app: t.app, startApp: true }
      : r.startId
        ? { app: t.app, id: r.startId }
        : r.jobId
          ? { app: t.app, jobId: r.jobId }
          : { app: t.app }
    // The desk waits up to 8 s for the editor, after asking the start screen
    // twice; a desk that hangs past that is given up, and asked again.
    const ask = new AbortController(), timer = setTimeout(() => ask.abort(), 20000)
    fetch("/api/editors/start", { method: "POST", body: JSON.stringify(body), signal: ask.signal })
      .then((x) => x.json())
      .catch(() => null)
      .then((answer) => {
        clearTimeout(timer)
        asksOut.delete(t.id)
        if (revival === r) return settleRevival(r, answer, sentStartApp)
        if (revival && revival.id === t.id && revival.again) { revival.again = false; askRevival() }
      })
  }
  function settleRevival(r, answer, sentStartApp = false) {
    const state = answer && answer.state
    // By id: a restore can replace the tab objects while an ask is out.
    const t = tabs.find((x) => x.id === r.id)
    if (!t || t.id !== active || tabStatus(t) !== "stopped") revival = null
    else if (state === "ready" && typeof answer.url === "string" && localOrigin(answer.url)) {
      revival = null
      return loadRevived(t, onLocalhost(answer.url))
    } else if (state === "moved" && typeof answer.app === "string" && answer.app.includes("|") && answer.app !== t.app) {
      r.moves = (r.moves || 0) + 1
      if (r.moves > MAX_MOVED_HOPS) {
        Object.assign(r, { state: "failed", startId: null, jobId: null, canStart: false, message: "The app kept moving between ports. Reload to try again." })
        render()
        return
      }
      followMovedApp(t, answer.app, typeof answer.address === "string" ? answer.address : "localhost:" + portOfApp(answer.app))
      Object.assign(r, { state: "asking", startId: null, jobId: null, kind: null, address: null, message: null, canStart: false })
      render()
      return askRevival()
    } else if (state === "starting" && typeof answer.id === "string") Object.assign(r, { state: "starting", startId: answer.id, jobId: null, message: null })
    else if (state === "starting-app" && typeof answer.jobId === "string") {
      Object.assign(r, {
        state: "starting-app",
        jobId: answer.jobId,
        startId: null,
        address: typeof answer.address === "string" ? answer.address : r.address,
        message: typeof answer.message === "string" && answer.message ? answer.message : null,
      })
    } else if (state === "not-running" || state === "other-app") {
      Object.assign(r, {
        state: "waiting",
        kind: state,
        startId: null,
        jobId: null,
        address: typeof answer.address === "string" ? answer.address : null,
        message: null,
        canStart: state === "not-running" && answer.canStart === true,
        startHint: state === "not-running" && typeof answer.startHint === "string" && answer.startHint ? answer.startHint : null,
      })
    } else if (state === "start-failed") {
      Object.assign(r, {
        state: "start-failed",
        startId: null,
        jobId: null,
        address: typeof answer.address === "string" ? answer.address : r.address,
        message: typeof answer.message === "string" && answer.message ? answer.message : null,
        canStart: answer.canStart === true,
        startHint: typeof answer.startHint === "string" && answer.startHint ? answer.startHint : r.startHint,
      })
    } else if (state === "failed") {
      Object.assign(r, { state: "failed", startId: null, jobId: null, canStart: false, message: typeof answer.message === "string" && answer.message ? answer.message : null })
    } else if (sentStartApp) {
      Object.assign(r, { state: "start-failed", startId: null, jobId: null, message: "The start screen is not answering yet. Try again in a moment.", canStart: true })
    }
    // Anything else (no start screen, no answer, an error) is asked again on the next poll.
    render()
  }
  // The dev server moved to another port (runtime/port-rebind.mjs): the tab
  // holds the app there from now on, and keeps the name the person gave it,
  // which is filed by app. The toast says so, because the tab's address changes.
  // The desk moves a tab only to a port no record names as an app of its own,
  // and a name already filed for that app is kept, so no other app is renamed.
  function followMovedApp(t, app, address) {
    const given = customName(t)
    t.app = app
    if (given && !customName(t)) setName(t, given)
    toast(labelOf(t) + " moved to " + address + ".")
  }
  // In a new frame, as Reload loads: a src that differs only after the # is a
  // same-document navigation and loads nothing. An editor back on the tab's
  // port keeps the tab's page; one on another port moves the tab there. The
  // key is the next list's to fill in, as after a go.
  //
  // An editor on another port can already have a tab, opened from Home after
  // the port moved, with edits in it. That tab is the one shown, here or in
  // the window that has it, as a go shows it; this one is the duplicate and
  // closes. Moving this one there closed the other, edits and all.
  function loadRevived(t, url) {
    const origin = originOf(url)
    if (origin !== t.url) {
      const shown = tabs.find((x) => x !== t && x.kind === "editor" && x.url === origin)
      if (shown) {
        removeTabs((x) => x === t, { successor: shown.id })
        if (shown.stale) loadTab(shown)
        return render()
      }
      const elsewhere = editorPeer(origin)
      if (elsewhere) {
        post({ t: "reveal", to: elsewhere, url })
        const e = editors.find((x) => x.url === origin)
        toast((e ? labelOf({ kind: "editor", ...e }) : labelOf(t)) + " is open in another window")
        removeTabs((x) => x === t)
        return render()
      }
      if (t.icon && localOrigin(t.icon) === localOrigin(t.url)) delete t.icon
      t.url = origin
      t.src = url
    } else if (!t.src) t.src = url
    t.key = null
    t.stale = false
    showingIn.delete(t.id)
    resetTabIcon(t)
    restartGrace(t)
    removeFrame(t.id)
    render()
  }
  // What the poll does for the revival: ends it once the list named the
  // editor or the tab left the front, else asks again unless it failed. The
  // window's first list starts one for a stopped tab already in front (the
  // window reloaded, or the app reopened), and so does the first list after
  // the desk was down: a select made meanwhile could not ask.
  function tendRevival(firstList) {
    const r = revival
    if (r) {
      const t = tabs.find((x) => x.id === r.id)
      if (!t || t.id !== active || tabStatus(t) !== "stopped" || isArchived(t)) revival = null
      else if (!deskDown) askRevival()
      return
    }
    const cur = tabs.find((x) => x.id === active)
    if (firstList && revivable(cur)) revive(cur)
  }
  // Every change of the tab in front passes here (render). A revival is the
  // tab in front's alone: one whose tab left the front ends, asking nothing more.
  function followFront() {
    if (revival && revival.id !== active) revival = null
  }

  // ---- Archived apps ----
  //
  // An app put away (runtime/prototypes.mjs) leaves Home's lists, and its tabs
  // go: every tab of it in every window, when it is archived from a tab's
  // menu (archiveApp) or from Home (the poll sees it join the list). A tab of
  // one that is still here (saved with the window, or moved in from another)
  // is never revived: its sheet says the app is archived and offers Restore.
  //
  // "archived" holds every spelling of an archived app's key that a tab can
  // hold (GET /api/apps), or null until the desk has answered once. The first
  // answer is only a baseline: a tab open when the window opens stays. An
  // answer to an ask made before this window archived or restored an app is
  // dropped (archivedEpoch): it would undo that change, and close the tab an
  // Undo just put back.
  let archived = null, archivedEpoch = 0
  // The start screen's key for an app (its real folder) -> the other
  // spellings tabs hold for it: an editor started through a symlinked folder
  // registers the folder as it was given (GET /api/apps).
  let spellings = {}
  function spellingsOf(key) {
    const canonical = Object.keys(spellings).find((k) => k === key || spellings[k].includes(key)) || key
    return [...new Set([key, canonical, ...(spellings[canonical] || [])])]
  }
  const appKeyOf = (t) => (t && t.kind === "editor" ? appOf(editors.find((e) => e.url === t.url)) || t.app || null : null)
  const isArchived = (t) => Boolean(archived && appKeyOf(t) && archived.has(appKeyOf(t)))
  const folderOfApp = (app) => String(app).slice(0, String(app).lastIndexOf("|"))
  // Removes every tab of these apps; says which Home tab took the window's
  // place, if the last tab went.
  function closeAppTabs(apps) {
    const keys = new Set(apps)
    const before = new Set(tabs.map((t) => t.id))
    const gone = removeTabs((t) => t.kind === "editor" && keys.has(appKeyOf(t)))
    if (!gone.length) return null
    render()
    return tabs.length === 1 && tabs[0].kind === "home" && !before.has(tabs[0].id) ? tabs[0].id : null
  }
  function markArchived(apps, on) {
    archivedEpoch += 1
    if (!archived) archived = new Set()
    for (const app of apps) if (typeof app === "string") { if (on) archived.add(app); else archived.delete(app) }
  }
  function takeArchived(list) {
    if (!Array.isArray(list)) return
    const next = new Set(list.filter((x) => typeof x === "string"))
    const was = archived
    archived = next
    const fresh = was ? [...next].filter((app) => !was.has(app)) : []
    if (fresh.length) closeAppTabs(fresh)
  }
  async function deskJson(path, body) {
    try {
      const r = await fetch(path, { method: "POST", body: JSON.stringify(body) })
      const data = await r.json().catch(() => null)
      return r.ok ? data || {} : { error: (data && data.error) || "The desk answered " + r.status + ".", unknown: Boolean(data && data.unknown) }
    } catch {
      return { error: "The desk did not answer." }
    }
  }

  // Home's lists (runtime/start-screen-page.mjs, dezzi-desk:apps) follow
  // an archive, a restore or a rename done in the desk: Home refreshed only
  // after its own, and kept a tab-archived app under Running apps. Every Home
  // tab in this window hears it; a peer window's hear it over the channel.
  // A rename is told once the desk has it, or Home reads the old name back.
  function tellHomes() {
    for (const t of tabs) {
      if (t.kind !== "home") continue
      const f = frameOf(t.id)
      const origin = frameOrigin(f)
      if (origin) try { f.contentWindow.postMessage({ type: "dezzi-desk:apps" }, origin) } catch {}
    }
  }
  // Open editor tabs across every window, relayed to Home tabs so the app
  // chooser deduplicates apps that already have an open tab in the strip.
  function openTabsMessage() {
    const openEditors = new Set()
    const openApps = new Set()
    const addTab = (t, live) => {
      if (!t || t.kind !== "editor" || !live) return
      const origin = t.url && originOf(onLocalhost(t.url))
      if (origin) openEditors.add(origin)
      const key = t.app || appKeyOf(t)
      if (key) for (const spelling of spellingsOf(key)) openApps.add(spelling)
    }
    for (const t of tabs) addTab(t, !listed || tabStatus(t) !== "stopped")
    for (const [, p] of peers) {
      for (const pt of p.tabs || []) addTab(pt, pt.live !== false)
    }
    return { editors: [...openEditors].sort(), apps: [...openApps].sort() }
  }
  function tellTabs(t) {
    if (t.kind !== "home") return
    const f = frameOf(t.id)
    const origin = frameOrigin(f)
    if (!origin) return
    const payload = openTabsMessage()
    const key = JSON.stringify(payload)
    if (toldTabs.get(t.id) === key) return
    toldTabs.set(t.id, key)
    try { f.contentWindow.postMessage({ type: "dezzi-desk:tabs", ...payload }, origin) } catch {}
  }
  function tellAllTabs() {
    for (const t of tabs) if (t.kind === "home") tellTabs(t)
  }
  // An active Home iframe does not receive window focus when the Mac app comes
  // back from Chrome or when the user switches tabs back to Home; nudge it to
  // re-scan running apps (throttled inside Home by REFRESH_GAP_MS).
  function refreshFrontHome() {
    const t = tabs.find((x) => x.id === active && x.kind === "home")
    if (!t) return
    const f = frameOf(t.id)
    const origin = frameOrigin(f)
    if (origin) try { f.contentWindow.postMessage({ type: "dezzi-desk:apps", force: false }, origin) } catch {}
  }

  // Per-app in-flight guard so double-clicks on Archive / Restore never overlap.
  const appMutationsInFlight = new Set()

  // Archive, from a tab's menu. The tab goes in every window once the start
  // screen has the archive, and the toast's Undo puts it back where it was,
  // on the page it was on.
  async function archiveApp(id) {
    const t = tabs.find((x) => x.id === id)
    const key = appKeyOf(t)
    if (!key || appMutationsInFlight.has(key)) return
    appMutationsInFlight.add(key)
    const name = labelOf(t)
    const saved = pick(t), index = tabs.indexOf(t)
    let answer
    try {
      answer = await deskJson("/api/apps/archive", { key })
    } finally {
      appMutationsInFlight.delete(key)
    }
    // Home took the ask and did not answer in time (desk-server.mjs): the
    // archive may have happened, so the tab says what it knows, and the next
    // list marks the tab archived if it did.
    if (answer.unknown) { tellHomes(); toast("The start screen did not answer in time. Check the New tab to see whether " + name + " is archived.", 8000); return }
    if (answer.error) { toast("Could not archive " + name + ". " + answer.error, 8000); return }
    const apps = [...new Set([key, ...(Array.isArray(answer.apps) ? answer.apps : [])])]
    markArchived(apps, true)
    post({ t: "archived", apps })
    tellHomes()
    const filler = closeAppTabs(apps)
    const reopen = answer.stopped && answer.editor && typeof answer.editor.url === "string" ? answer.editor : null
    // An app a terminal keeps up runs on after the archive. Home's archived
    // row says "Still running" beside its port; a tab's menu has no row, so
    // the toast says it, naming what runs (the dev server, not the archive,
    // which worked) and where.
    const port = key.slice(key.lastIndexOf("|") + 1)
    const still = answer.running === true ? " Its dev server still runs on localhost:" + port + "." : ""
    toast("Archived " + name + "." + still, 6000, { label: "Undo", name: "Undo archiving " + name, run: () => undoArchive({ key, apps, name, saved, index, filler, reopen }) })
  }
  async function undoArchive({ key, apps, name, saved, index, filler, reopen }) {
    if (appMutationsInFlight.has(key)) return
    appMutationsInFlight.add(key)
    let answer
    try {
      answer = await deskJson("/api/apps/restore", reopen ? { key, reopen } : { key })
    } finally {
      appMutationsInFlight.delete(key)
    }
    if (answer.unknown) { tellHomes(); toast("The start screen did not answer in time. Check the New tab to see whether " + name + " is back.", 8000); return }
    if (answer.error) { toast("Could not restore " + name + ". " + answer.error, 8000); return }
    markArchived(apps, false)
    post({ t: "restored", apps })
    tellHomes()
    // The Home tab that stood in for the window's last tab goes again.
    if (filler && tabs.length === 1 && tabs[0].id === filler) removeTabs((x) => x.id === filler, { whenEmpty: "none" })
    const back = insertTab({ ...saved, stale: false }, index)
    followRestore(back, answer.started)
    render()
  }
  // A tab whose app was just restored: an editor the start screen is starting
  // again (its id) is followed as a revival follows one; one that is up
  // already loads; a stopped one with nothing started asks as a select does.
  function followRestore(t, started) {
    if (started && typeof started.id === "string" && started.id) {
      t.key = NEVER_NAMED
      revival = { id: t.id, generation: ++revivalGeneration, state: "starting", startId: started.id, jobId: null, kind: null, address: null, message: null, canStart: false, moves: 0, again: false, startApp: false }
      askRevival()
    } else if (started && typeof started.url === "string" && localOrigin(started.url)) {
      loadRevived(t, onLocalhost(started.url))
    } else if (revivable(t)) revive(t)
  }
  // Restore, on an archived tab's sheet: back on Home's lists, and its editor
  // started again in this tab, the dev server too when nothing answers.
  async function restoreHere(id) {
    const t = tabs.find((x) => x.id === id)
    const key = appKeyOf(t)
    if (!key || appMutationsInFlight.has(key)) return
    appMutationsInFlight.add(key)
    const name = labelOf(t)
    $("bootAction").disabled = true
    const address = addressOf(t)
    let answer
    try {
      answer = await deskJson("/api/apps/restore", address ? { key, reopen: { url: address, projectRoot: folderOfApp(key) } } : { key })
    } finally {
      appMutationsInFlight.delete(key)
      $("bootAction").disabled = false
    }
    if (answer.error) { toast("Could not restore " + name + ". " + answer.error, 8000); return }
    const apps = [...new Set([key, ...(Array.isArray(answer.apps) ? answer.apps : [])])]
    markArchived(apps, false)
    post({ t: "restored", apps })
    tellHomes()
    const cur = tabs.find((x) => x.id === id)
    if (cur) followRestore(cur, answer.started)
    render()
  }

  // Tier B active-first staggered iframe mounting: mount the active tab (and
  // Home) immediately, and stagger background editor iframes sequentially so
  // 11 localhost editors sharing one Chromium renderer do not stampede boot.
  let bgMountTimer = 0
  let bgMountWaitFrame = null
  function clearBgMount() {
    if (bgMountTimer) { clearTimeout(bgMountTimer); bgMountTimer = 0 }
    bgMountWaitFrame = null
  }
  function createTabFrame(t, url) {
    const f = document.createElement("iframe")
    f.dataset.id = t.id
    // The editor inside reads its window.name to know it is in the app, and
    // leaves "Open in Mac app" out of its toolbar (src/shell/desk.ts).
    f.name = "dezzi-desk:" + t.id
    f.allow = "clipboard-read; clipboard-write; fullscreen"
    f.title = t.kind === "home" ? "Dezzi start screen" : labelOf(t) || "Editor"
    f.hidden = t.id !== active
    f.src = url
    frameMap.set(t.id, f)
    framesEl.append(f)
    return f
  }
  function desiredFrameUrl(t) {
    return !identified() || (t.kind === "editor" && !listed) ? null : t.stale ? "about:blank" : tabUrl(t)
  }
  function nextPendingBgTab() {
    for (const t of tabs) {
      if (t.id === active || t.kind !== "editor") continue
      if (frameOf(t.id) || (revival && revival.id === t.id)) continue
      const url = desiredFrameUrl(t)
      if (url) return { t, url }
    }
    return null
  }
  function mountNextBg(delayMs) {
    clearBgMount()
    const next = nextPendingBgTab()
    if (!next) return
    const f = createTabFrame(next.t, next.url)
    tellName(next.t); tellTheme(next.t); tellAccent(next.t); tellCursor(next.t)
    if (!nextPendingBgTab()) return
    bgMountWaitFrame = f
    bgMountTimer = setTimeout(() => mountNextBg(delayMs), delayMs)
  }
  framesEl.addEventListener("load", (ev) => {
    if (ev.target && ev.target === bgMountWaitFrame) {
      const stillMany = tabs.filter((t) => t.id !== active && t.kind === "editor" && !frameOf(t.id)).length > 2
      mountNextBg(stillMany ? 120 : 8)
    }
  }, true)

  function syncFrames() {
    followFront()
    const live = new Set(tabs.map((t) => t.id))
    for (const [id, f] of [...frameMap]) {
      if (!live.has(id)) { frameMap.delete(id); f.remove() }
    }
    for (const f of framesEl.querySelectorAll("iframe")) {
      if (!live.has(f.dataset.id)) { frameMap.delete(f.dataset.id); f.remove() }
    }
    const pendingBg = []
    for (const t of tabs) {
      let f = frameOf(t.id)
      // A stale tab is made empty, for the same reason applyEditors empties one.
      // Nothing loads before the window knows which window it is: a second
      // window opening on "/" would otherwise load the main window's editors
      // and take their sockets.
      const url = desiredFrameUrl(t)
      if (!f && url && !(revival && revival.id === t.id)) {
        if (t.id === active || t.kind === "home") {
          f = createTabFrame(t, url)
        } else {
          pendingBg.push({ t, url })
        }
      }
      const hide = t.id !== active
      if (f && f.hidden !== hide) f.hidden = hide
    }
    if (pendingBg.length === 0) {
      clearBgMount()
    } else if (pendingBg.length <= 3 && !bgMountTimer) {
      // With <= 3 background editor tabs, mount directly after the active tab.
      clearBgMount()
      for (const item of pendingBg) createTabFrame(item.t, item.url)
    } else if (!bgMountTimer) {
      const activeFrame = frameOf(active)
      bgMountWaitFrame = activeFrame || null
      bgMountTimer = setTimeout(() => mountNextBg(120), 300)
    }
    for (const t of tabs) { tellName(t); tellTheme(t); tellAccent(t); tellCursor(t) }
    // Another tab in front: a Home's Undo left behind no longer holds the
    // desk's toast, and a Home that comes in front hears what the desk shows.
    if (active !== toastFront) {
      toastFront = active
      if (homeAction && homeAction.tab !== active) { setHomeAction(null); showWaitingToast() }
      tellFrontHome(toastFact())
    }
    const cur = tabs.find((t) => t.id === active)
    applyBoot(bootState(cur), cur)
    document.title = cur && cur.kind === "editor" ? (labelOf(cur) || "Editor") + " — Dezzi" : "Dezzi"
    focusFront()
  }

  const isEditorInteractive = () => !holding && ($("boot").hidden || $("boot").classList.contains("leaving")) && !press && !drag && !renaming && menuEl.hidden && $("updatePanel").hidden

  function focusFront() {
    if (!isEditorInteractive()) return
    const t = tabs.find((x) => x.id === active)
    const f = t && t.kind === "editor" && frameOf(t.id)
    if (!f || f.hidden) return
    const a = document.activeElement
    if (a === f) return
    // Another frame is the one leaving the front: Chrome takes focus from a
    // frame as it is hidden, but not before this runs.
    const idle = !a || a === document.body || a === document.documentElement || a.tagName === "IFRAME"
    if (!idle && byKeyboard(a)) return
    f.focus({ preventScroll: true })
  }
  // A frame that loads while nothing here is in use, and a pointer press here
  // that leaves focus on a tab, a button or the page.
  framesEl.addEventListener("load", (ev) => { if (ev.target === frameOf(active)) focusFront() }, true)
  addEventListener("click", (ev) => {
    if (ev.detail === 0 && ev.target?.closest?.("#update")) return
    if (!ev.target?.closest?.("#boot, #toast, #updatePanel")) focusFront()
  })
  addEventListener("focus", () => { syncAvatarPause(); focusFront(); refreshFrontHome(); sseDirty = true; void poll(); void refreshNames() })
  document.addEventListener("visibilitychange", () => {
    syncAvatarPause()
    if (document.visibilityState === "visible") {
      refreshFrontHome()
      sseDirty = true
      void poll()
      if (identified()) post({ t: "ping" })
    }
  })

  function bootState(cur) {
    if (!cur || !identified()) return "identifying"
    if (deskDown) return "deskDown"
    if (cur.kind === "editor" && !listed) return "listing"
    if (cur.kind === "home" && !homeUrl) return health?.startScreen?.state === "backoff" ? "restarting" : "starting"
    if (revival && revival.id === cur.id) {
      if (revival.state === "waiting") return revival.kind
      if (revival.state === "failed") return "failed"
      if (revival.state === "start-failed") return "start-failed"
      if (revival.state === "starting-app") return "starting-app"
      return "reviving"
    }
    if (cur.kind === "editor" && tabStatus(cur) === "stopped" && isArchived(cur)) return "archived"
    return "ready"
  }
  //
  // The avatar on the sheet (bootAvatar) shows what the state means: the
  // wait, "think"; a sentence that something is wrong, "oops", held while it
  // shows; an archived app, put away on purpose, "idle". A fresh launch
  // ("launched") first plays "greet" to its end while the sheet shows; only
  // "oops" cuts it short.
  //
  // The launch is seen. In the app's first window on a fresh launch the sheet
  // stays until HOLD_MS after the page started (GREET_HOLD_MS, above: why,
  // and why this long), then fades out in the exit timing. The hold is
  // bounded and it gives way: the frames load under it at once, the strip
  // works during it, and a press, a key or a scroll ends it at once, with no
  // fade to sit through. A reload, a new window, a sheet shown later and
  // reduced motion have no greeting, no hold and no fade.
  //
  //   holding  --HOLD_MS, or a press, a key or a scroll-->        shown
  //   shown    --state ready, the launch's sheet, no press-->     leaving  --150 ms-->  hidden
  //   shown    --state ready, otherwise-->                        hidden
  //   leaving  --a state that is not ready-->                     shown (the newest state wins)
  const avatarEl = document.querySelector("#boot .de-avatar")
  const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
  const HOLD_MS = ${GREET_HOLD_MS}, LEAVE_MS = 150, GREET_MS = ${avatarKit ? Number(avatarKit.AVATAR_ONE_SHOT?.greet) || 1600 : 0}
  const BOOT_EMOTION = { deskDown: "oops", "not-running": "oops", "other-app": "oops", "start-failed": "oops", failed: "oops", archived: "idle" }
  let wantEmotion = "think"
  // The fade's timer, the hold's and the greeting's.
  let bootTimer = 0, holdTimer = 0, holding = false, fadeNext = false
  let greeting = 0
  // A new window's arrival still plays: the emotion it swaps to waits for it.
  let arriving = false, arrivingAbort = null, arrivingTimer = 0
  const AV_TURN = 32 * Math.PI / 180
  const AV_COS = Math.cos(AV_TURN), AV_SIN = Math.sin(AV_TURN)
  // Fur zone pivots relative to the 92px centered avatar box, with outward unit
  // axes and distinct smoothing time constants (ms) for cascading hair ripple.
  const AV_ZONES = [
    { key: "a", rx: -0.20, ry: -0.27, px: -0.595, py: -0.804, sd: -1, tau: 62 },
    { key: "b", rx: -0.11, ry:  0.13, px: -0.646, py:  0.763, sd: -1, tau: 88 },
    { key: "c", rx:  0.12, ry: -0.01, px:  0.996, py: -0.083, sd:  1, tau: 98 },
    { key: "d", rx:  0.05, ry:  0.12, px:  0.385, py:  0.923, sd:  1, tau: 122 },
  ]
  const avFur = AV_ZONES.map(() => ({ deg: 0, sc: 1, tDeg: 0, tSc: 1 }))
  const avStageEl = $("bootStage")
  const avBodyEl = avatarEl ? avatarEl.querySelector(".de-av-body") : null
  const avFxEls = avatarEl ? AV_ZONES.map((z) => avatarEl.querySelector(".de-av-fur-" + z.key + " .de-av-fx")) : []
  const avFxPrev = AV_ZONES.map(() => "")
  function collectEyeRig(root, side) {
    if (!root) return null
    return {
      side,
      eye: root.querySelector(".de-av-eye"),
      conv: root.querySelector(".de-av-conv"),
      pupil: root.querySelector(".de-av-pupil"),
      core: root.querySelector(".de-av-core"),
      glint: root.querySelector(".de-av-glint"),
      sparkle: root.querySelector(".de-av-sparkle"),
      lidT: root.querySelector(side < 0 ? ".de-av-lid--l" : ".de-av-lid--r"),
      lidB: root.querySelector(".de-av-lid--b"),
      smile: root.querySelector(".de-av-smile"),
      brow: root.querySelector(".de-av-brow"),
      cheek: root.querySelector(".de-av-cheek"),
      prev: {},
    }
  }
  const avEyes = avatarEl
    ? [collectEyeRig(avatarEl.querySelector(".de-av-side-l"), -1), collectEyeRig(avatarEl.querySelector(".de-av-side-r"), 1)]
    : [null, null]
  let avPerk = false, avRaf = 0, avPending = null, avFurRaf = 0, avFurLast = 0, avLastPt = null, avCurPt = null, avVx = 0, avVy = 0, oopsSettleTimer = 0
  let avRect = null, avBodyTransform = "", avEyeDirty = false
  function clearArriving() {
    clearTimeout(arrivingTimer)
    arrivingTimer = 0
    if (arrivingAbort) { arrivingAbort.abort(); arrivingAbort = null }
    if (arriving) { arriving = false; if (avatarEl) stillLids(false) }
  }
  function cancelGreeting() {
    if (!greeting) return
    clearTimeout(greeting)
    greeting = 0
  }
  // What a person does when they want the app now.
  const HOLD_ENDS = ["pointerdown", "keydown", "wheel"]
  // A press on the sheet goes on to its mousedown, which in Chrome takes focus
  // from the editor endHold just focused (the sheet is not focusable) and is
  // followed by no click here, since the release lands in the editor's frame.
  // So the editor is focused again once the press has landed.
  const endHoldNow = (ev) => {
    endHold(true)
    if (ev.type === "pointerdown") setTimeout(focusFront)
  }
  if (avatarEl && launched && !reducedMotion) {
    fadeNext = true
    if (avatarEl.getAttribute("data-emotion") === "greet") {
      greeting = setTimeout(() => { greeting = 0; showEmotion(wantEmotion) }, GREET_MS)
      if (HOLD_MS > 0) {
        holding = true
        holdTimer = setTimeout(() => endHold(false), HOLD_MS)
        for (const type of HOLD_ENDS) addEventListener(type, endHoldNow, { capture: true, passive: true })
      }
    }
  }
  addEventListener("pagehide", () => { clearBgMount(); if (polling) polling.abort.abort(); clearTimeout(bootTimer); clearTimeout(holdTimer); clearTimeout(themeSwitchTimer); clearTimeout(oopsSettleTimer); cancelGreeting(); clearArriving(); clearAvatarHover(true); clearTimeout(homeActionTimer) })
  // The hold ends by its clock, by the person (the tab then shows at once,
  // with no fade), or because this window is not the launch (notLaunched).
  function endHold(atOnce) {
    if (!holding) return
    holding = false
    clearTimeout(holdTimer)
    holdTimer = 0
    for (const type of HOLD_ENDS) removeEventListener(type, endHoldNow, { capture: true })
    if (atOnce) fadeNext = false
    const cur = tabs.find((t) => t.id === active)
    applyBoot(bootState(cur), cur)
    // The editor in front has the keys from the moment the sheet goes. A key
    // that ended the hold still reaches the editor through the relay below.
    focusFront()
  }
  // A window from File › New Window opens on "/" as the launch does, and
  // learns it is not the launch when it takes an id of its own: it stops the
  // greeting for the wait it shows, and its sheet leaves as a reload's does.
  // The arrival (de-av-arrive, src/core/avatar.ts) is still growing in then;
  // swapping the emotion at once cut it off, the body jumping to full size in
  // one frame, so only the swap waits for it to end. Nothing else waits.
  // "greet" also blinks from 460ms, inside the arrival, and a window that is
  // not the launch has no greeting: its lids stay still while it arrives.
  function notLaunched() {
    fadeNext = false
    cancelGreeting()
    clearArriving()
    const body = !reducedMotion && avatarEl && avatarEl.querySelector(".de-av-body")
    const arrival = body && typeof body.getAnimations === "function" &&
      body.getAnimations().some((a) => a.animationName === "de-av-arrive" && a.playState === "running")
    if (arrival) {
      arriving = true
      stillLids(true)
      arrivingAbort = new AbortController()
      const finish = () => {
        if (!arriving) return
        clearArriving()
        showEmotion(wantEmotion)
      }
      const onEnd = (ev) => {
        if (ev.target !== body || ev.animationName !== "de-av-arrive") return
        finish()
      }
      avatarEl.addEventListener("animationend", onEnd, { signal: arrivingAbort.signal })
      avatarEl.addEventListener("animationcancel", onEnd, { signal: arrivingAbort.signal })
      // Bounded fallback in case display:none hides the sheet without firing animationcancel.
      arrivingTimer = setTimeout(finish, 900)
    }
    showEmotion(wantEmotion)
    endHold(true)
  }
  function showEmotion(emotion) {
    const prev = wantEmotion
    wantEmotion = emotion
    if (!avatarEl || !window.deAvatar) return
    if (greeting || arriving) {
      if (emotion !== "oops") return
      cancelGreeting()
      clearArriving()
    }
    if (prev !== emotion) {
      clearTimeout(oopsSettleTimer)
      oopsSettleTimer = 0
      avatarEl.removeAttribute("data-av-settled")
      if (emotion === "oops") {
        oopsSettleTimer = setTimeout(() => {
          oopsSettleTimer = 0
          if (avatarEl && wantEmotion === "oops") avatarEl.setAttribute("data-av-settled", "")
        }, 560)
      }
    }
    if (emotion !== "oops" && emotion !== "idle") clearAvatarHover(true)
    if (!avPerk && avatarEl.getAttribute("data-emotion") !== emotion) window.deAvatar.set(avatarEl, emotion)
    syncAvatarBlink()
  }
  // An inline stop, so the next emotion's own blink rules hold once it goes.
  function stillLids(on) {
    for (const lid of avatarEl.querySelectorAll(".de-av-blink")) lid.style.animation = on ? "none" : ""
  }
  // Resting boot-sheet expression and plush hair interaction: grounded body
  // (no bounce or shake replay on unhover), smooth gaze/lid/brow/cheek
  // expressions, and localized 4-zone fur parting on hover. Never runs under
  // prefers-reduced-motion, on touch, or while greeting/thinking.
  const avInteractive = () => Boolean(
    typeof document !== "undefined" && document && avatarEl && avatarEl.isConnected && !reducedMotion &&
    $("boot") && !$("boot").hidden && !$("boot").classList.contains("leaving") &&
    !greeting && !arriving && (wantEmotion === "oops" || wantEmotion === "idle")
  )
  // Pause #boot SVG idle animations when unfocused or hidden so background
  // windows do not run 62.7 SVG layouts/s on the main thread.
  function syncAvatarPause() {
    if (!avatarEl) return
    const paused = Boolean(avatarEl.__avOff) || document.hidden || !document.hasFocus()
    if (paused) avatarEl.setAttribute("data-av-paused", "")
    else avatarEl.removeAttribute("data-av-paused")
  }
  function syncAvatarBlink() {
    if (!avatarEl) return
    if (avInteractive()) avatarEl.setAttribute("data-blink", "")
    else avatarEl.removeAttribute("data-blink")
    syncAvatarPause()
  }
  function settleOops() {
    clearTimeout(oopsSettleTimer)
    oopsSettleTimer = 0
    if (avatarEl && wantEmotion === "oops") avatarEl.setAttribute("data-av-settled", "")
  }
  function clearFurInline() {
    for (let i = 0; i < avFxEls.length; i++) {
      if (avFxEls[i]) avFxEls[i].style.transform = ""
      avFxPrev[i] = ""
    }
  }
  function clearEyeProps() {
    if (!avEyeDirty) return
    avEyeDirty = false
    for (const rig of avEyes) {
      if (!rig) continue
      for (const k of ["eye", "conv", "pupil", "core", "glint", "lidT", "lidB", "brow", "cheek"]) {
        if (rig[k]) rig[k].style.transform = ""
      }
      if (rig.sparkle) rig.sparkle.style.opacity = ""
      if (rig.smile) rig.smile.style.opacity = ""
      rig.prev = {}
    }
  }
  function updateFurTargets(dx, dy, rx, ry, w, mode) {
    const R = w * 0.58
    for (let i = 0; i < AV_ZONES.length; i++) {
      const z = AV_ZONES[i]
      const zx = z.rx * w, zy = z.ry * w
      const ddx = dx - zx, ddy = dy - zy
      const near = Math.exp(-(ddx * ddx + ddy * ddy) / (2 * R * R))
      const cross = (z.px * ddy - z.py * ddx) / R
      const part = Math.tanh(cross * 1.25) * near
      const sweep = Math.tanh((-z.py * avVx + z.px * avVy) / 14) * near
      let deg = 0, sc = 1
      if (mode === "avatar") {
        deg = Math.max(-10.5, Math.min(10.5, part * 8.2 + sweep * 4.2 + rx * 2.8 + z.sd * 1.8 * near))
        sc = 1 + 0.036 * near
      } else if (mode === "action") {
        deg = Math.max(-7.5, Math.min(7.5, rx * 3.5 + ry * z.sd * 1.6 + z.sd * 1.8))
        sc = 1.018
      } else {
        deg = Math.max(-6.5, Math.min(6.5, rx * 2.4 + part * 3.0 + sweep * 1.6))
        sc = 1 + 0.014 * near
      }
      avFur[i].tDeg = deg
      avFur[i].tSc = sc
    }
  }
  function writeFur() {
    if (!avatarEl) return
    for (let i = 0; i < AV_ZONES.length; i++) {
      const el = avFxEls[i]
      if (!el) continue
      const st = avFur[i]
      const next = "rotate(" + st.deg.toFixed(2) + "deg) scale(" + st.sc.toFixed(4) + ")"
      if (avFxPrev[i] !== next) {
        avFxPrev[i] = next
        el.style.transform = next
      }
    }
  }
  function stepFur(dt) {
    const vDecay = Math.exp(-dt / 95)
    avVx *= vDecay
    avVy *= vDecay
    if (Math.abs(avVx) < 0.04) avVx = 0
    if (Math.abs(avVy) < 0.04) avVy = 0
    if (avCurPt && avInteractive() && avatarEl.getAttribute("data-emotion") !== "press") {
      updateFurTargets(avCurPt.dx, avCurPt.dy, avCurPt.rx, avCurPt.ry, avCurPt.w, avCurPt.mode)
    } else if (!avCurPt) {
      for (const st of avFur) { st.tDeg = 0; st.tSc = 1 }
    }
    let moving = Boolean(avVx || avVy)
    for (let i = 0; i < AV_ZONES.length; i++) {
      const st = avFur[i]
      const k = 1 - Math.exp(-dt / AV_ZONES[i].tau)
      st.deg += (st.tDeg - st.deg) * k
      st.sc += (st.tSc - st.sc) * k
      if (Math.abs(st.tDeg - st.deg) > 0.03 || Math.abs(st.tSc - st.sc) > 0.0003) moving = true
      else { st.deg = st.tDeg; st.sc = st.tSc }
    }
    writeFur()
    return moving
  }
  function startFurLoop() {
    if (avFurRaf) return
    avFurLast = performance.now()
    avFurRaf = requestAnimationFrame(function tick(now) {
      avFurRaf = 0
      const dt = Math.min(48, Math.max(4, now - avFurLast))
      avFurLast = now
      if (!avInteractive()) {
        for (const st of avFur) { st.deg = 0; st.sc = 1; st.tDeg = 0; st.tSc = 1 }
        if (avatarEl && avatarEl.isConnected) {
          avatarEl.removeAttribute("data-av-aim")
          clearFurInline()
        }
        return
      }
      if (stepFur(dt)) {
        avFurRaf = requestAnimationFrame(tick)
      } else if (!avCurPt) {
        avatarEl.removeAttribute("data-av-aim")
        clearFurInline()
      }
    })
  }
  function clearAvatarHover(immediate) {
    if (avRaf) { cancelAnimationFrame(avRaf); avRaf = 0 }
    avPending = null
    avLastPt = null
    avCurPt = null
    avRect = null
    avVx = 0
    avVy = 0
    const wasPerk = avPerk
    avPerk = false
    if (!avatarEl) return
    clearEyeProps(false)
    if (avBodyEl && avBodyTransform) { avBodyEl.style.transform = ""; avBodyTransform = "" }
    if (avStageEl) avStageEl.classList.remove("perked")
    if (wasPerk && !greeting && !arriving && avatarEl.getAttribute("data-emotion") !== wantEmotion) {
      settleOops()
      if (window.deAvatar) window.deAvatar.set(avatarEl, wantEmotion)
      else avatarEl.setAttribute("data-emotion", wantEmotion)
    }
    const needEase = !immediate && avInteractive() && avFur.some((st) => Math.abs(st.deg) > 0.03 || Math.abs(st.sc - 1) > 0.0003)
    if (needEase) {
      avatarEl.setAttribute("data-av-aim", "rest")
      for (const st of avFur) { st.tDeg = 0; st.tSc = 1 }
      startFurLoop()
    } else {
      if (avFurRaf) { cancelAnimationFrame(avFurRaf); avFurRaf = 0 }
      for (const st of avFur) { st.deg = 0; st.sc = 1; st.tDeg = 0; st.tSc = 1 }
      avatarEl.removeAttribute("data-av-aim")
      clearFurInline()
    }
  }
  function setRigProp(rig, key, prop, val) {
    const el = rig[key]
    if (!el || rig.prev[key] === val) return
    rig.prev[key] = val
    el.style[prop] = val
  }
  // Write direct inline transform/opacity onto the 11 leaf eye nodes per side
  // instead of mutating inherited CSS custom properties on <svg> or .de-av-side-l/r
  // (which hold 264 SVG hair/iris descendants).
  function paintEyeRig(rig, esBase, lx, ly, ltE, lbE, tiltE, conv, pd, bl, glint, gs) {
    if (!rig) return
    const side = rig.side
    const esEff = esBase + side * lx * 0.025
    setRigProp(rig, "eye", "transform", "scale(" + esEff.toFixed(4) + ")")
    setRigProp(rig, "conv", "transform", "translateX(" + (-(4 + conv) * side).toFixed(2) + "px)")
    setRigProp(rig, "pupil", "transform", "translate(" + (lx * 12).toFixed(2) + "px, " + (ly * 22).toFixed(2) + "px)")
    setRigProp(rig, "core", "transform", "scale(" + pd.toFixed(3) + ")")
    setRigProp(rig, "glint", "transform", "translate(" + (lx * -7.2).toFixed(2) + "px, " + (ly * -13.2).toFixed(2) + "px) scale(" + gs.toFixed(3) + ")")
    setRigProp(rig, "sparkle", "opacity", String(glint))
    const tClamped = Math.max(-0.06, Math.min(1.05, ltE + Math.min(0, ly) * 0.085 + Math.max(0, ly - 0.5) * 0.07))
    setRigProp(rig, "lidT", "transform", "rotate(" + tiltE.toFixed(2) + "deg) translateY(" + (tClamped * 136).toFixed(2) + "px)")
    const bVal = lbE - ly * 0.04
    const bClamped = Math.max(-0.02, Math.min(0.55, bVal))
    setRigProp(rig, "lidB", "transform", "translateY(" + (-bClamped * 136).toFixed(2) + "px)")
    const sOp = Math.max(0, Math.min(1, (bVal - 0.12) * 25))
    setRigProp(rig, "smile", "opacity", sOp.toFixed(3))
    const browY = ltE * 11 + ly * 3 - bl
    setRigProp(rig, "brow", "transform", "translateY(" + browY.toFixed(2) + "px) rotate(" + (tiltE * 0.6).toFixed(2) + "deg)")
    setRigProp(rig, "cheek", "transform", "translateY(" + (lbE * -18).toFixed(2) + "px) scale(" + (1 + lbE * 0.06).toFixed(4) + ")")
  }
  function setEyePair(lx, ly, lt, ltX, lb, tilt, tiltX, conv, pd, bl, glint, gs) {
    avEyeDirty = true
    paintEyeRig(avEyes[0], 1.12, lx, ly, lt + ltX, lb + 0.01, tilt + tiltX, conv, pd, bl, glint, gs)
    paintEyeRig(avEyes[1], 1.08, lx, ly, lt - ltX, lb - 0.01, -(tilt - tiltX), conv, pd, bl, glint, gs)
  }
  function aimAvatar(x, y, mode) {
    if (!avInteractive()) return
    if (avatarEl.getAttribute("data-emotion") === "press") return
    const b = avRect || (avRect = avatarEl.getBoundingClientRect())
    if (!b.width) { avRect = null; return }
    settleOops()
    const cx = b.left + b.width / 2, cy = b.top + b.height / 2
    const dx = x - cx, dy = y - cy
    const dist = Math.hypot(dx, dy)
    const w = Math.max(b.width, 24)
    const reach = w * 1.25
    const gx = dx / reach, gy = dy / reach
    const gLen = Math.hypot(gx, gy)
    const gScale = gLen > 1 ? 1 / gLen : 1
    const sx = gx * gScale, sy = gy * gScale
    const rx = sx * AV_COS - sy * AV_SIN
    const ry = sx * AV_SIN + sy * AV_COS
    if (avLastPt) {
      const vx = Math.max(-24, Math.min(24, x - avLastPt.x))
      const vy = Math.max(-24, Math.min(24, y - avLastPt.y))
      avVx = avVx * 0.4 + vx * 0.6
      avVy = avVy * 0.4 + vy * 0.6
    }
    avLastPt = { x, y }
    avCurPt = { dx, dy, rx, ry, w, mode }
    const perk = mode === "avatar" || mode === "action"
    if (avPerk !== perk) {
      avPerk = perk
      if (avStageEl) avStageEl.classList.toggle("perked", perk)
    }
    if (avatarEl.getAttribute("data-av-aim") !== mode) avatarEl.setAttribute("data-av-aim", mode)
    const bodyReach = w * 2.4
    const bx = Math.tanh(dx / bodyReach), by = Math.tanh(dy / bodyReach)
    if (avBodyEl) {
      const tx = (bx * 4).toFixed(1), ty = (by * 2.5).toFixed(1), deg = (bx * (mode === "action" ? 0.8 : 0.7)).toFixed(2)
      const nextBody = "translate(" + tx + "px, " + ty + "px) rotate(" + deg + "deg)"
      if (avBodyTransform !== nextBody) {
        avBodyTransform = nextBody
        avBodyEl.style.transform = nextBody
      }
    }
    if (mode === "avatar") {
      const close = Math.max(0, 1 - dist / (w * 0.85))
      const sideBias = Math.tanh(dx / (w * 0.55))
      setEyePair(
        rx * 0.95,
        ry * 0.95,
        -0.04 + close * 0.03 + Math.max(0, ry) * 0.04,
        -0.01 + sideBias * 0.055,
        0.15 + close * 0.07,
        -2.0 - close * 1.8,
        -1.2 + sideBias * 4.2,
        1.6 + close * 2.2,
        1.22 + close * 0.10,
        2.2 + close * 2.8 + Math.max(0, -ry) * 2.0,
        1,
        1.12
      )
      if (avatarEl.getAttribute("data-emotion") !== "look") avatarEl.setAttribute("data-emotion", "look")
    } else if (mode === "action") {
      setEyePair(rx, ry, -0.05, -0.01, 0.14, -2.2, -1.4, 1.8, 1.26, 2.5, 0.98, 1.1)
      if (avatarEl.getAttribute("data-emotion") !== "look") avatarEl.setAttribute("data-emotion", "look")
    } else {
      avEyeDirty = true
      if (wantEmotion === "oops") {
        paintEyeRig(avEyes[0], 1.16, rx, ry, 0.2, 0, -17, 1.5, 0.5, 7, 0.95, 1.15)
        paintEyeRig(avEyes[1], 1.09, rx, ry, 0.16, 0.02, 15, 1.5, 0.5, 7, 0.95, 1.15)
      } else {
        paintEyeRig(avEyes[0], 1, rx, ry, 0.015, 0.03, 1.5, 0, 1, 0, 0.45, 1)
        paintEyeRig(avEyes[1], 1.01, rx, ry, 0.01, 0.02, 0, 0, 1, 0, 0.45, 1)
      }
      if (avatarEl.getAttribute("data-emotion") !== wantEmotion) avatarEl.setAttribute("data-emotion", wantEmotion)
    }
    updateFurTargets(dx, dy, rx, ry, w, mode)
    if (!avFurRaf) {
      stepFur(16)
      startFurLoop()
    }
  }
  function perkTowardAction(action) {
    if (!avInteractive() || !action || action.hidden) return
    const r = action.getBoundingClientRect()
    aimAvatar(r.left + r.width / 2, r.top + r.height / 2, "action")
  }
  if (avatarEl) {
    const bootEl = $("boot")
    const actionEl = $("bootAction")
    bootEl.addEventListener("pointermove", (ev) => {
      if (ev.pointerType === "touch" || !avInteractive()) return
      const overAction = Boolean(ev.target && ev.target.closest && ev.target.closest("#bootAction"))
      const overAvatar = !overAction && Boolean(ev.target && ev.target.closest && ev.target.closest("#bootStage, #boot .de-avatar"))
      avPending = { x: ev.clientX, y: ev.clientY, mode: overAction ? "action" : overAvatar ? "avatar" : "sheet" }
      if (!avRaf) {
        avRaf = requestAnimationFrame(() => {
          avRaf = 0
          const pt = avPending
          avPending = null
          if (pt) aimAvatar(pt.x, pt.y, pt.mode)
        })
      }
    })
    bootEl.addEventListener("pointerleave", () => clearAvatarHover(false))
    avatarEl.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "touch" || !avInteractive() || !window.deAvatar) return
      settleOops()
      clearEyeProps(false)
      clearFurInline()
      avatarEl.__avR = avPerk ? "look" : wantEmotion
      window.deAvatar.play(avatarEl, "press", 180)
    })
    actionEl.addEventListener("pointerenter", (ev) => {
      if (ev.pointerType === "touch") return
      showActionTip(actionEl)
      perkTowardAction(actionEl)
    })
    actionEl.addEventListener("pointerleave", () => {
      if (tipFor === "bootAction") hideTip()
      if (avPerk) clearAvatarHover(false)
    })
    actionEl.addEventListener("pointerdown", () => {
      if (tipFor === "bootAction") hideTip()
      clearAvatarHover(true)
    })
    actionEl.addEventListener("focus", () => {
      if (byKeyboard(actionEl)) showActionTip(actionEl)
      perkTowardAction(actionEl)
    })
    actionEl.addEventListener("blur", () => {
      if (tipFor === "bootAction") hideTip()
      clearAvatarHover(false)
    })
  } else {
    const actionEl = $("bootAction")
    actionEl.addEventListener("pointerenter", (ev) => { if (ev.pointerType !== "touch") showActionTip(actionEl) })
    actionEl.addEventListener("pointerleave", () => { if (tipFor === "bootAction") hideTip() })
    actionEl.addEventListener("pointerdown", () => { if (tipFor === "bootAction") hideTip() })
    actionEl.addEventListener("focus", () => { if (byKeyboard(actionEl)) showActionTip(actionEl) })
    actionEl.addEventListener("blur", () => { if (tipFor === "bootAction") hideTip() })
  }
  function hideBootSheet() {
    const sheet = $("boot")
    cancelGreeting()
    clearAvatarHover(true)
    if (tipFor === "bootAction") hideTip()
    sheet.classList.remove("leaving")
    sheet.inert = false
    sheet.hidden = true
    syncAvatarBlink()
    focusFront()
  }
  function leaveBoot() {
    const sheet = $("boot")
    if (sheet.hidden || holding || sheet.classList.contains("leaving")) return
    if (!fadeNext) { hideBootSheet(); return }
    fadeNext = false
    sheet.classList.add("leaving")
    sheet.inert = true
    bootTimer = setTimeout(() => {
      bootTimer = 0
      hideBootSheet()
    }, LEAVE_MS)
  }
  function applyBoot(state, cur) {
    const sheet = $("boot")
    if (state === "ready") {
      const a = $("bootAction")
      if (!a.hidden) { a.hidden = true; a.onclick = null; a.removeAttribute("aria-label") }
      else if (a.hasAttribute("aria-label")) a.removeAttribute("aria-label")
      if (!sheet.hidden) leaveBoot()
      return
    }
    if (sheet.classList.contains("leaving")) {
      clearTimeout(bootTimer)
      bootTimer = 0
      sheet.classList.remove("leaving")
      sheet.inert = false
    }
    if (sheet.hidden) avRect = null
    sheet.hidden = false
    showEmotion(BOOT_EMOTION[state] || "think")
    const name = cur ? labelOf(cur) : ""
    const address = (revival && revival.address) || (cur && cur.app ? "localhost:" + portOfApp(cur.app) : "")
    const canStart = Boolean(revival && cur && revival.id === cur.id && revival.canStart)
    const startingTitle = "Starting " + name + "…"
    const startingNote = revival && revival.message && revival.message !== startingTitle
      ? revival.message
      : address ? "Waiting for " + address + "…" : ""
    const [title, text] = {
      deskDown: ["Can’t connect", "Run this in Terminal:"],
      restarting: ["Restarting…"],
      "starting-app": [startingTitle, startingNote],
      "not-running": [
        name + " is not running",
        canStart
          ? "Starts on " + address + " and loads in this tab."
          : "Start the app on " + address + ", and this tab loads it.",
      ],
      "other-app": ["Another app is on " + address, "Choose it on Home, or start " + name + " there instead."],
      "start-failed": [name + " did not start", (revival && revival.message) || "Start the app on " + address + ", and this tab loads it."],
      failed: ["The editor for " + name + " did not start", (revival && revival.message) || "Reload this tab to try again."],
      archived: [name + " is archived", "Restore puts it back on Home and starts its editor in this tab."],
    }[state] || ["Starting…"]
    if ($("bootSpin")) $("bootSpin").hidden = Boolean(BOOT_EMOTION[state])
    $("bootTitle").textContent = title
    $("bootText").hidden = !text
    if (text) $("bootText").textContent = text
    $("bootCmd").hidden = state !== "deskDown"
    const action = $("bootAction")
    if (state !== "archived") action.disabled = false
    if (state === "archived") {
      action.hidden = false
      action.textContent = "Restore"
      action.setAttribute("aria-label", "Restore " + name)
      action.dataset.tipDetail = ""
      if (tipFor === "bootAction") hideTip()
      action.onclick = () => restoreHere(cur.id)
    } else if (state === "not-running" && canStart) {
      action.hidden = false
      action.textContent = "Start app"
      action.setAttribute("aria-label", "Start app, " + name)
      action.dataset.tipDetail = (revival && revival.startHint) || "Starts the app and opens it here"
      if (tipFor === "bootAction") showActionTip(action)
      action.onclick = () => startAppHere(cur.id)
    } else if (state === "start-failed" && canStart) {
      action.hidden = false
      action.textContent = "Try again"
      action.setAttribute("aria-label", "Try again to start " + name)
      action.dataset.tipDetail = (revival && revival.startHint) || "Starts the app and opens it here"
      if (tipFor === "bootAction") showActionTip(action)
      action.onclick = () => startAppHere(cur.id)
    } else {
      action.hidden = true
      action.onclick = null
      action.dataset.tipDetail = ""
      action.removeAttribute("aria-label")
      if (tipFor === "bootAction") hideTip()
    }
    syncAvatarBlink()
  }

  // ---- The tab list ----
  //
  // Every change to "tabs" keeps three rules: a window has a tab, "active" is
  // one of its tabs, and an editor has one tab (its socket takes one client).
  // Removing goes through removeTabs and adding through insertTab.

  // Removes the tabs "pred" picks. An active tab that goes hands over to
  // "successor" when given, else to the tab after it, else the one before. A
  // window left with none gets a Home tab, or closes ("whenEmpty"); "none"
  // is only for insertTab, which puts a tab in at once.
  function pruneTabMeta(id) {
    showingIn.delete(id)
    toldName.delete(id)
    toldTheme.delete(id)
    toldAccent.delete(id)
    toldCursor.delete(id)
    toldTabs.delete(id)
    unnamedSince.delete(id)
    iconNodes.delete(id)
    iconFromFrame.delete(id)
    fallbackIcons.delete(id)
  }
  function removeTabs(pred, { whenEmpty = "home", successor } = {}) {
    const doomed = tabs.filter(pred)
    if (!doomed.length) return doomed
    const doomedIds = new Set(doomed.map((x) => x.id))
    if (press && doomedIds.has(press.id)) endDrag(null, true)
    if (renaming && doomedIds.has(renaming)) renaming = null
    if (!menuEl.hidden && menuEl.dataset.tab && doomedIds.has(menuEl.dataset.tab)) closeMenu()
    const was = tabs
    const at = was.findIndex((x) => x.id === active)
    tabs = was.filter((x) => !doomed.includes(x))
    for (const x of doomed) {
      removeFrame(x.id)
      pruneTabMeta(x.id)
    }
    if (!tabs.length) {
      if (whenEmpty === "closeWindow") { closeWindow(); return doomed }
      if (whenEmpty === "none") return doomed
      tabs.push({ id: uid(), kind: "home" })
    }
    if (!tabs.some((x) => x.id === active)) {
      const left = (x) => tabs.includes(x)
      const next = tabs.find((x) => x.id === successor) || was.slice(at + 1).find(left) || was.slice(0, Math.max(at, 0)).reverse().find(left) || tabs[0]
      active = next.id
    }
    return doomed
  }
  // Puts a tab in at "index" (the end by default), and shows it unless
  // "show" is false. An editor's other tabs in this window go: the tab coming
  // in is the one that holds its socket now.
  function insertTab(t, index = tabs.length, { show = true } = {}) {
    if (t.kind === "editor") removeTabs((x) => x !== t && x.kind === "editor" && x.url === t.url, { whenEmpty: "none", successor: t.id })
    if (tabs.some((x) => x !== t && x.id === t.id)) t.id = uid()
    tabs.splice(Math.min(index, tabs.length), 0, t)
    if (show) active = t.id
    return t
  }

  // A stopped tab the person picks, in front already or not, starts its
  // editor again. A stale one is not loaded first: that load could only show
  // the refused connection, and the revival's load is its only one.
  function select(id) {
    const changed = active !== id
    // Blur the outgoing focused iframe before render() mutates aria-selected
    // or hidden, so hiding the old frame never forces a synchronous Blink layout.
    if (changed) {
      const focusedEl = document.activeElement
      if (focusedEl && focusedEl.tagName === "IFRAME" && focusedEl.dataset.id !== id) focusedEl.blur()
    }
    active = id
    const t = tabs.find((x) => x.id === id)
    if (revivable(t)) revive(t)
    else if (t?.stale) loadTab(t)
    render()
    if (changed && t?.kind === "home") refreshFrontHome()
  }
  function newHome() { insertTab({ id: uid(), kind: "home" }); render() }

  // ---- Tab widths ----
  //
  // Each tab is as wide as its whole name needs, so a name shows in full
  // while the strip has room for it. Short of room, the shortcuts go first,
  // then the widest tabs give way, down to equal widths and on to the 72px
  // minimum, as Chrome's tabs shrink (tab_strip_layout.cc). A page with no
  // layout to measure (a test) keeps the stylesheet's equal widths.
  const measureEl = $("measure")
  const px = (value, fallback) => (Number.isFinite(parseFloat(value)) ? parseFloat(value) : fallback)
  let cachedOverlap = null, cachedTabMetrics = null, cachedRoom = null, lastLayoutSig = ""
  const overlapPx = () => {
    if (cachedOverlap !== null) return cachedOverlap
    const v = px(getComputedStyle(tabsEl).getPropertyValue("--overlap"), 10)
    if (cachedTabMetrics) cachedOverlap = v
    return v
  }
  // OffscreenCanvas 2D measureText avoids N forced sync layouts per render without
  // creating a DOM canvas (which also avoids JSDOM's unimplemented getContext error).
  const textWidthCache = new Map()
  let measureCtx = null, measureFont = ""
  function getMeasureCtx() {
    if (measureCtx !== null) return measureCtx
    try {
      if (typeof OffscreenCanvas === "function") {
        measureCtx = new OffscreenCanvas(1, 1).getContext("2d") || false
      } else {
        measureCtx = false
      }
    } catch { measureCtx = false }
    return measureCtx
  }
  function textWidth(text) {
    if (!text) return 0
    const ctx = getMeasureCtx()
    if (ctx) {
      if (!measureFont) {
        const cs = getComputedStyle(measureEl)
        measureFont = cs.font || ((cs.fontSize || "12px") + " " + (cs.fontFamily || "sans-serif"))
        ctx.font = measureFont
      }
      const hit = textWidthCache.get(text)
      if (hit !== undefined) return hit
      const w = ctx.measureText(text).width
      if (w > 0) {
        if (textWidthCache.size > 512) textWidthCache.clear()
        textWidthCache.set(text, w)
        return w
      }
    }
    measureEl.textContent = text
    return measureEl.getBoundingClientRect().width
  }
  // The strip's width less everything else in it, the spacer at its least.
  function roomForTabs() {
    if (cachedRoom !== null) return cachedRoom
    const cs = getComputedStyle(stripEl)
    let room = stripRect().width - px(cs.paddingLeft, 0) - px(cs.paddingRight, 6), shown = 0
    for (const c of stripEl.children) {
      if (c !== tabsEl && (c.hidden || getComputedStyle(c).display === "none")) continue
      shown += 1
      if (c === tabsEl) continue
      const ccs = getComputedStyle(c)
      room -= c.classList.contains("spacer") ? px(ccs.minWidth, 24) : c.getBoundingClientRect().width + px(ccs.marginLeft, 0) + px(ccs.marginRight, 0)
    }
    const result = room - px(cs.columnGap, 2) * (shown - 1)
    if (result > 0) cachedRoom = result
    return result
  }
  // Widths no wider than each tab needs, capped so the row fits the room: the
  // cap falls until it does, so only the widest tabs are cut.
  function fitWidths(wants, room, least, overlap) {
    const budget = room + overlap * (wants.length - 1)
    const sum = (cap) => wants.reduce((total, want) => total + Math.max(least, Math.min(want, cap)), 0)
    if (sum(Infinity) <= budget) return wants.map((want) => Math.max(least, want))
    let lo = least, hi = Math.max(...wants)
    for (let k = 0; k < 30; k += 1) { const mid = (lo + hi) / 2; if (sum(mid) <= budget) lo = mid; else hi = mid }
    return wants.map((want) => Math.max(least, Math.min(want, Math.floor(lo * 100) / 100)))
  }
  function setWidths(els, widths, overlap) {
    for (let i = 0; i < els.length; i += 1) {
      const el = els[i], next = widths[i] + "px"
      if (el.style.flex !== "none") el.style.flex = "none"
      if (el.style.width !== next) el.style.width = next
    }
    const rowWidth = widths.reduce((total, w) => total + w, 0) - overlap * (widths.length - 1) + "px"
    if (tabsEl.style.width !== rowWidth) tabsEl.style.width = rowWidth
  }
  function layoutTabs() {
    const els = [...tabsEl.children]
    if (closing && (tabs.length > closing.count || tabs.length < 2)) { closing = null; lastLayoutSig = "" }
    if (closing) {
      lastLayoutSig = ""
      return setWidths(els, els.map((el) => closing.widths.get(el.dataset.id) ?? el.getBoundingClientRect().width), overlapPx())
    }
    if (!els.length) { tabsEl.style.width = ""; lastLayoutSig = ""; return }
    const sigParts = [String(innerWidth), updateBtn.hidden ? "0" : updateBtn.className + ":" + updateLabelEl.textContent]
    const labels = new Array(els.length)
    for (let i = 0; i < els.length; i += 1) {
      const el = els[i]
      const rec = el.dataset.id ? tabNodes.get(el.dataset.id) : null
      const text = rec ? rec.name || "" : (el.querySelector(".label")?.textContent || "")
      labels[i] = text
      sigParts.push((el.dataset.id || "inc") + ":" + (el.classList.contains("no-close") ? "0" : "1") + ":" + text)
    }
    const sig = sigParts.join("|")
    if (sig === lastLayoutSig) return
    const names = labels.map(textWidth)
    if (!names.some((w) => w > 0)) {
      for (const el of els) { el.style.flex = ""; el.style.width = "" }
      tabsEl.style.width = ""
      return
    }
    if (!cachedTabMetrics) {
      const cs = getComputedStyle(els[0])
      const gap = px(cs.columnGap, 6), least = px(cs.minWidth, 72)
      const sides = (el, noClose) => {
        const ecs = getComputedStyle(el)
        return px(ecs.paddingLeft, noClose ? 18 : 17) + px(ecs.paddingRight, noClose ? 18 : 14)
      }
      let sidesClose = null, sidesNoClose = null
      for (const el of els) {
        const nc = el.classList.contains("no-close")
        if (nc && sidesNoClose === null) sidesNoClose = sides(el, true)
        else if (!nc && sidesClose === null) sidesClose = sides(el, false)
        if (sidesClose !== null && sidesNoClose !== null) break
      }
      cachedTabMetrics = { gap, least, sidesClose, sidesNoClose }
    }
    const { gap, least } = cachedTabMetrics
    const sidesOf = (el) => {
      const nc = el.classList.contains("no-close")
      if (nc) {
        if (cachedTabMetrics.sidesNoClose === null) {
          const ecs = getComputedStyle(el)
          cachedTabMetrics.sidesNoClose = px(ecs.paddingLeft, 18) + px(ecs.paddingRight, 18)
        }
        return cachedTabMetrics.sidesNoClose
      }
      if (cachedTabMetrics.sidesClose === null) {
        const ecs = getComputedStyle(el)
        cachedTabMetrics.sidesClose = px(ecs.paddingLeft, 17) + px(ecs.paddingRight, 14)
      }
      return cachedTabMetrics.sidesClose
    }
    const overlap = overlapPx()
    // The glyph, the name (a pixel spare, so rounding never cuts it), and the close button.
    const wants = els.map((el, i) => sidesOf(el) + 16 + gap + Math.ceil(names[i]) + 1 + (el.classList.contains("no-close") ? 0 : gap + 16))
    const room = roomForTabs()
    let widths = wants.map((w) => Math.max(least, w))
    if (widths.reduce((t, w) => t + w, 0) - overlap * (widths.length - 1) > room) widths = fitWidths(wants, room, least, overlap)
    setWidths(els, widths, overlap)
    lastLayoutSig = sig
  }
  let resizeRaf = 0
  addEventListener("resize", () => {
    avRect = null
    cachedStripRect = null
    cachedRoom = null
    lastLayoutSig = ""
    endClosing()
    if (press || drag) return
    if (typeof requestAnimationFrame !== "function") {
      if (!closing && !press && !drag) { layoutTabs(); focusFront() }
      return
    }
    if (resizeRaf) return
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0
      if (!closing && !press && !drag) { layoutTabs(); focusFront() }
    })
  })

  // Closing tabs with the mouse, as Chrome does (TabContainerImpl,
  // EnterTabClosingMode and UpdateClosingModeOnRemovedTab). While the pointer
  // stays on the strip after a click on a close button, the tabs keep the
  // widths they had. A tab closed before the last hands its width to the tab
  // after it, which slides into its place, so that tab's close button is
  // where the one just clicked was. The last tab shares its width out among
  // the rest, so the new last tab's close button lands under the pointer.
  // Either way the next click closes the next tab. The tabs take their own
  // widths again once the pointer leaves the strip or a tab opens.
  let closing = null
  function closeByMouse(id) {
    const i = tabs.findIndex((t) => t.id === id)
    if (i < 0) return
    if (tabs.length > 1) {
      const els = [...tabsEl.querySelectorAll(".tab[data-id]")]
      const widths = closing ? closing.widths : new Map(els.map((el) => [el.dataset.id, el.getBoundingClientRect().width]))
      const width = widths.get(id) ?? 0
      widths.delete(id)
      if (i < tabs.length - 1) widths.set(tabs[i + 1].id, width)
      else {
        const share = (width - overlapPx()) / (tabs.length - 1)
        for (const [key, w] of widths) widths.set(key, w + share)
      }
      closing = { widths, count: tabs.length - 1 }
    }
    close(id)
  }
  function endClosing() {
    clearTimeout(endClosing.t)
    if (!closing) return
    closing = null
    render()
  }
  // The strip region is the tabs and the new-tab button beside them. A
  // pointer that slips off it for a moment, below into a frame or across the
  // 2px between them, comes back before the tabs move.
  for (const el of [tabsEl, $("newTab")]) {
    el.addEventListener("pointerleave", () => { if (closing) { clearTimeout(endClosing.t); endClosing.t = setTimeout(endClosing, 300) } })
    el.addEventListener("pointerenter", () => clearTimeout(endClosing.t))
  }
  // Not when the frame in front takes focus, which blurs this page too: closing
  // a tab hands focus to the next one (focusFront).
  addEventListener("blur", () => { if (document.activeElement?.tagName !== "IFRAME") endClosing() })
  // A window's only tab has no close button and its menu's Close tab is off;
  // ⌘W on it does nothing either. It used to swap the tab for a fresh Home tab.
  function close(id) {
    if (tabs.length < 2) return
    if (removeTabs((t) => t.id === id).length) render()
  }

  // "Open in Mac app", pressed in an editor in a browser tab. The desk forwards
  // the page here, and it opens in the tab already showing that editor, or in
  // a new one.
  function openUrl(href) {
    href = onLocalhost(href)
    const origin = originOf(href)
    if (!origin) return
    const e = editors.find((x) => originOf(x.url) === origin)
    let t = tabs.find((x) => x.kind === "editor" && originOf(x.url) === origin)
    if (t) active = t.id
    else t = insertTab({ id: uid(), kind: "editor", url: e ? e.url : origin, name: e ? e.name : new URL(href).host, key: e ? editorKey(e) : null })
    // Loaded again even when this frame already shows the editor: the browser
    // tab took the editor's one socket from it, and only a fresh load takes it
    // back. A new tab's frame is made by render, on this page. The tab follows
    // the listed editor, or none until the next list names it, as after a go:
    // left on a stopped editor's key, it would also start that editor again
    // as it came to the front, and load twice.
    loadTab(t, href, { key: e ? editorKey(e) : null })
    render()
    toast("Opened " + labelOf(t) + " from the browser")
    window.focus()
  }

  // The desk sends a page to every window; one opens it. The window that
  // shows its editor, or else the window used last.
  function opensHere(href) {
    if (!channel) return true
    prunePeers()
    const origin = localOrigin(href)
    if (tabs.some((t) => t.kind === "editor" && t.url === origin)) return true
    if (origin && editorPeer(origin)) return false
    return ![...peers].some(([id, p]) => p.focusedAt > focusedAt || (p.focusedAt === focusedAt && id < wid))
  }

  // One poll at a time. The 2 s timer skips a tick while a poll is out, so
  // two polls never both restore the tabs and reopen the saved windows (each
  // window would open twice), and an older poll's list never lands after a
  // newer one's. A poll still out after POLL_DEADLINE (a desk that hangs) is
  // given up: the next tick starts a new one, and the old one's answers,
  // whenever they come, are dropped by its generation.
  const POLL_DEADLINE = 8000
  const SSE_RECONCILE_MS = 15000
  let pollGeneration = 0, polling = null
  let sseOpen = false, sseDirty = false, lastPollAt = 0
  function poll() {
    if (
      sseOpen &&
      !sseDirty &&
      !deskDown &&
      !revival &&
      !updateFastPoll &&
      updatePanelEl.hidden &&
      listed &&
      persistence === "mirroring" &&
      pendingNames.size === 0 &&
      !unnamedSince.size &&
      Date.now() - lastPollAt < SSE_RECONCILE_MS
    ) {
      return Promise.resolve()
    }
    sseDirty = false
    if (polling && Date.now() - polling.at < POLL_DEADLINE) return polling.done
    if (polling) polling.abort.abort()
    const generation = ++pollGeneration
    const abort = new AbortController()
    const run = { at: Date.now(), abort }
    run.done = pollOnce(generation, abort.signal).finally(() => { if (polling === run) polling = null })
    polling = run
    return run.done
  }
  async function pollOnce(generation, signal) {
    const current = () => generation === pollGeneration && !signal.aborted
    const downBefore = deskDown
    // Fire all read-only desk fetches in parallel and overlap them with the
    // 150 ms identifying window; state only commits once identifying settles.
    const epoch = archivedEpoch
    const fetches = Promise.all([
      fetch("/api/health", { cache: "no-store", signal }).then((r) => r.json()),
      fetch("/api/editors", { cache: "no-store", signal }).then((r) => r.json()),
      !namesLoaded
        ? fetch("/api/names", { cache: "no-store", signal }).then((x) => x.json()).catch(() => null)
        : Promise.resolve(null),
      fetch("/api/apps", { cache: "no-store", signal }).then((x) => x.json()).catch(() => null),
    ])
    // Attach a rejection handler immediately so if identifying rejects or aborts
    // there is never an unhandled rejection.
    fetches.catch(() => {})
    await identifying
    if (!current()) return
    try {
      const [h, list, namesRes, apps] = await fetches
      if (!current()) return
      // An update restarted the desk on new files: this page is the old one.
      if (VERSION && h.version && h.version !== VERSION) { location.reload(); return }
      const nextEditors = (list.editors || []).map((e) => ({ ...e, url: onLocalhost(e.url) }))
      const nextNames = namesRes && namesRes.names && typeof namesRes.names === "object" ? namesRes.names : null
      // Commit the poll snapshot atomically only once all fetches settled under current().
      deskDown = false
      lastPollAt = Date.now()
      health = h
      editors = nextEditors
      if (nextNames) { takeDeskNames(nextNames); namesLoaded = true }
      if (pendingNames.size) sendNames()
      if (apps && apps.spellings && typeof apps.spellings === "object") spellings = apps.spellings
      if (epoch === archivedEpoch && apps) takeArchived(apps.archived)
      if (persistence === "restoring") await restore()
      if (!current()) return
    } catch {
      if (!current()) return
      deskDown = true
      // No desk to compare with: a page that has its own tabs keeps saving them.
      if (persistence === "restoring" && hasTabs(saved)) setPersistence("mirroring")
    }
    applyHealth()
    const firstList = !listedBefore
    applyEditors()
    // A desk that refused the connection is one that does not answer: the
    // tabs load their saved pages now, and the first list to arrive moves them.
    listed = true
    tendRevival(firstList || (downBefore && !deskDown))
    render()
  }

  const updateBtn = $("update")
  const updateLabelEl = updateBtn.querySelector(".update-label")
  const updatePanelEl = $("updatePanel")
  const updatePanelTitle = $("updatePanelTitle")
  const updatePanelVersion = $("updatePanelVersion")
  const updatePanelKind = $("updatePanelKind")
  const updatePanelChecked = $("updatePanelChecked")
  const updateCheckNow = $("updateCheckNow")
  const updatePanelProgress = $("updatePanelProgress")
  const updateProgressBar = $("updateProgressBar")
  const updateProgressFill = $("updateProgressFill")
  const updateProgressStep = $("updateProgressStep")
  const updatePanelChangesWrap = $("updatePanelChangesWrap")
  const updatePanelChanges = $("updatePanelChanges")
  const updatePanelChangesFoot = $("updatePanelChangesFoot")
  const updatePanelMore = $("updatePanelMore")
  const updatePanelDiff = $("updatePanelDiff")
  const updatePanelAlert = $("updatePanelAlert")
  const updatePanelNote = $("updatePanelNote")
  const updatePanelAction = $("updatePanelAction")
  let updateChecking = false
  let updateApplying = false
  let updateRestarting = false
  let updateActionError = ""
  let updateFastPoll = 0

  function safeHttpUrl(value) {
    if (typeof value !== "string" || !value) return null
    try {
      const parsed = new URL(value)
      return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null
    } catch {
      return null
    }
  }
  function formatCheckedAt(iso) {
    if (!iso || typeof iso !== "string") return "Not checked yet"
    const t = Date.parse(iso)
    if (!Number.isFinite(t)) return "Not checked yet"
    const secs = Math.max(0, Math.floor((Date.now() - t) / 1000))
    if (secs < 45) return "Checked just now"
    const mins = Math.floor(secs / 60)
    if (mins < 60) return "Checked " + mins + "m ago"
    const hrs = Math.floor(mins / 60)
    if (hrs < 24) return "Checked " + hrs + "h ago"
    return "Checked " + Math.floor(hrs / 24) + "d ago"
  }
  function currentUpdate() {
    return deskDown ? null : health?.startScreen?.update ?? null
  }
  function effectiveUpdateState(u) {
    if (updateRestarting || u?.state === "updated") return "updated"
    if (updateApplying || u?.state === "updating") return "updating"
    if (updateChecking || u?.state === "checking") return "checking"
    if (u?.notApplied && u.notApplied.expected && u.notApplied.running) return "notApplied"
    return u?.state || "idle"
  }
  function syncUpdatePolling() {
    const u = currentUpdate()
    const want = !updatePanelEl.hidden || updateApplying || updateRestarting || u?.state === "updating" || u?.state === "updated"
    if (want && !updateFastPoll) updateFastPoll = setInterval(poll, 1000)
    else if (!want && updateFastPoll) { clearInterval(updateFastPoll); updateFastPoll = 0 }
  }
  function renderUpdatePanel(u, eff) {
    const titleByState = {
      checking: "Checking for updates…",
      updating: "Updating Dezzi",
      updated: "Restarting Dezzi",
      available: "Update available",
      blocked: "Update blocked",
      notApplied: "Update failed",
      error: "Update failed",
    }
    updatePanelTitle.textContent = titleByState[eff] || "Dezzi is up to date"

    const verRaw = u?.version ? String(u.version) : ""
    const ver = verRaw ? (verRaw.startsWith("v") ? verRaw : "v" + verRaw) : ""
    const cur = u?.current?.short || (typeof u?.running === "string" && u.running.length >= 7 ? u.running.slice(0, 7) : "")
    const lat = u?.latest?.short || ""
    let shaPart = cur
    if ((eff === "available" || eff === "updating" || eff === "blocked") && cur && lat && cur !== lat) shaPart = cur + " → " + lat
    else if (eff === "updated" && u?.updatedTo) shaPart = cur && cur !== u.updatedTo ? cur + " → " + u.updatedTo : u.updatedTo
    const verParts = [ver, shaPart].filter(Boolean)
    updatePanelVersion.textContent = verParts.join(" · ")
    updatePanelVersion.hidden = verParts.length === 0

    const kindLabel = u?.kind === "package" ? "Mac download" : u?.kind === "git" ? "Git clone" : ""
    updatePanelKind.textContent = kindLabel
    updatePanelKind.hidden = !kindLabel

    updatePanelChecked.textContent = formatCheckedAt(u?.checkedAt)
    const busy = eff === "checking" || eff === "updating" || eff === "updated"
    updateCheckNow.disabled = busy

    const working = eff === "updating" || eff === "updated"
    updatePanelProgress.hidden = !working
    if (working) {
      const pct = eff === "updated" ? 100 : Math.max(0, Math.min(100, Number(u?.progress?.percent) || 5))
      updateProgressBar.setAttribute("aria-valuenow", String(Math.round(pct)))
      updateProgressFill.style.width = pct + "%"
      if (eff === "updated") {
        updateProgressStep.textContent = "Restarting Dezzi…"
      } else {
        const rawStep = String(u?.progress?.step || u?.step || "Starting").trim()
        updateProgressStep.textContent = rawStep.endsWith("…") || rawStep.endsWith("...") ? rawStep : rawStep + "…"
      }
    }

    const changes = Array.isArray(u?.changes) ? u.changes : []
    const showChanges = changes.length > 0 && eff !== "current" && eff !== "idle"
    updatePanelChangesWrap.hidden = !showChanges
    if (showChanges) {
      const sig = JSON.stringify(changes.map((c) => [c?.commit || "", c?.subject || ""]))
      if (updatePanelChanges.dataset.sig !== sig) {
        updatePanelChanges.dataset.sig = sig
        updatePanelChanges.replaceChildren()
        for (const c of changes) {
          const li = document.createElement("li")
          li.className = "up-change"
          if (c?.commit) {
            const code = document.createElement("code")
            code.className = "up-sha"
            code.textContent = String(c.commit).slice(0, 7)
            li.append(code)
          }
          const span = document.createElement("span")
          span.className = "up-subject"
          span.textContent = c?.subject || ""
          li.append(span)
          updatePanelChanges.append(li)
        }
      }
      const more = Math.max(0, (Number(u?.behind) || changes.length) - changes.length)
      updatePanelMore.hidden = more <= 0
      if (more > 0) updatePanelMore.textContent = "and " + more + (more === 1 ? " more change" : " more changes")
      const diffHref = safeHttpUrl(u?.compareUrl)
      updatePanelDiff.hidden = !diffHref
      if (diffHref) updatePanelDiff.href = diffHref
      updatePanelChangesFoot.hidden = more <= 0 && !diffHref
    }

    let alertText = ""
    if (!busy) {
      if (eff === "notApplied") {
        alertText = "Update " + u.notApplied.expected + " did not apply (still on " + u.notApplied.running + "). Click Try again."
      } else if (eff === "error" && u?.error) {
        alertText = u.error
      } else if (updateActionError) {
        alertText = updateActionError
      }
    }
    updatePanelAlert.textContent = alertText
    updatePanelAlert.hidden = !alertText

    let noteText = ""
    if (eff === "blocked" && u?.reason) noteText = u.reason
    else if (eff === "unsupported" && u?.reason) noteText = u.reason
    else if (eff === "available") {
      const open = Number(u?.openEditors) || 0
      noteText = open > 0
        ? "Reopens " + open + (open === 1 ? " open editor" : " open editors") + " after restart. Send unsent edits first."
        : "Restarts Dezzi automatically."
    }
    updatePanelNote.textContent = noteText
    updatePanelNote.hidden = !noteText

    let primary = false, disabled = false, label = "Check for updates", action = "check"
    if (eff === "updating") { primary = true; disabled = true; label = "Updating…"; action = "" }
    else if (eff === "updated") { primary = true; disabled = true; label = "Restarting…"; action = "" }
    else if (eff === "checking") { primary = false; disabled = true; label = "Checking…"; action = "" }
    else if (eff === "available") { primary = true; disabled = false; label = "Update and restart"; action = "apply" }
    else if (eff === "notApplied" || (eff === "error" && u?.failed === "update")) { primary = true; disabled = false; label = "Try again"; action = "apply" }
    updatePanelAction.className = primary ? "update-primary" : "update-secondary"
    updatePanelAction.disabled = disabled
    updatePanelAction.textContent = label
    updatePanelAction.dataset.action = action
    // Hide the inline "Check now" link whenever the footer button already runs a check,
    // so the inspector never stacks two duplicate check controls.
    updateCheckNow.hidden = action === "check" || eff === "checking"
    updateCheckNow.disabled = busy
  }
  function applyUpdate() {
    const u = currentUpdate()
    if (updateRestarting && u && u.state !== "updated") { updateRestarting = false; updateApplying = false }
    if (u?.state === "updated") updateRestarting = true
    else if (u?.state === "error" && u.failed === "update") { updateApplying = false; updateRestarting = false }
    else if (u?.state === "current" && !updateRestarting) updateApplying = false
    if (u?.state === "updating") updateActionError = ""

    const hide = (deskDown && !updateRestarting && !updateApplying) || (!u && !updateChecking && !updateRestarting && !updateApplying) || u?.state === "off"
    const prevUpdateSig = updateBtn.hidden ? "0" : updateBtn.className + ":" + updateLabelEl.textContent
    updateBtn.hidden = hide
    if (hide) {
      if (prevUpdateSig !== "0") { cachedRoom = null; lastLayoutSig = "" }
      closeUpdatePanel()
      syncUpdatePolling()
      return
    }
    const eff = effectiveUpdateState(u)
    let isPill = false, isMuted = false, isDanger = false, isChecking = false
    let pillText = "", ariaLabel = "Updates — up to date", titleText = "Updates"
    if (eff === "available") {
      isPill = true; pillText = "Update available"; ariaLabel = "Update available"; titleText = "Updates — update available"
    } else if (eff === "updating") {
      isPill = true; pillText = "Updating…"; ariaLabel = "Updating Dezzi"; titleText = "Updating Dezzi"
    } else if (eff === "updated") {
      isPill = true; pillText = "Restarting…"; ariaLabel = "Restarting Dezzi"; titleText = "Restarting Dezzi"
    } else if (eff === "blocked") {
      isPill = true; isMuted = true; pillText = "Update blocked"; ariaLabel = "Update blocked"; titleText = "Updates — update blocked"
    } else if (eff === "notApplied" || (eff === "error" && u?.failed === "update")) {
      isPill = true; isDanger = true; pillText = "Update failed"; ariaLabel = "Update failed"; titleText = "Updates — update failed"
    } else if (eff === "checking") {
      isChecking = true; ariaLabel = "Checking for updates"; titleText = "Checking for updates"
    } else if (eff === "error") {
      ariaLabel = "Updates — check failed"; titleText = "Updates"
    }
    updateBtn.classList.toggle("is-pill", isPill)
    updateBtn.classList.toggle("is-quiet", !isPill)
    updateBtn.classList.toggle("is-muted", isMuted)
    updateBtn.classList.toggle("is-danger", isDanger)
    updateBtn.classList.toggle("is-checking", isChecking)
    updateLabelEl.textContent = pillText
    updateBtn.setAttribute("aria-label", ariaLabel)
    updateBtn.title = titleText
    const nextUpdateSig = updateBtn.className + ":" + pillText
    if (nextUpdateSig !== prevUpdateSig) { cachedRoom = null; lastLayoutSig = "" }

    if (!updatePanelEl.hidden) renderUpdatePanel(u, eff)
    syncUpdatePolling()

    const ju = u?.justUpdated
    if (ju && ju.to) {
      let toasted = null
      try { toasted = localStorage.getItem("dezzi:toasted-update") } catch {}
      if (toasted !== ju.to) {
        try { localStorage.setItem("dezzi:toasted-update", ju.to) } catch {}
        const link = safeHttpUrl(ju.compareUrl)
        toast(
          "Updated Dezzi to " + ju.to + ".",
          link ? 8000 : 4500,
          link ? { label: "View changes", run: () => window.open(link, "_blank", "noopener") } : null
        )
      }
    }
  }
  function openUpdatePanel({ check = false, focus = false } = {}) {
    closeMenu()
    hideTip()
    const u = currentUpdate()
    if (!u && !updateRestarting && !updateApplying && !check) return
    updatePanelEl.hidden = false
    updateBtn.setAttribute("aria-expanded", "true")
    renderUpdatePanel(u, effectiveUpdateState(u))
    syncUpdatePolling()
    if (check) checkForUpdates()
    if (focus) (updatePanelEl.querySelector("button:not(:disabled)") || updatePanelEl).focus?.()
  }
  function closeUpdatePanel({ restoreFocus = false } = {}) {
    if (updatePanelEl.hidden) return
    const had = updatePanelEl.contains(document.activeElement)
    updatePanelEl.hidden = true
    updateBtn.setAttribute("aria-expanded", "false")
    syncUpdatePolling()
    if ((restoreFocus || had) && !updateBtn.hidden) updateBtn.focus()
  }
  async function checkForUpdates() {
    if (updateChecking || updateApplying || updateRestarting) return
    updateChecking = true
    updateActionError = ""
    applyUpdate()
    try {
      const res = await fetch("/api/update/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      const body = await res.json().catch(() => null)
      if (!res.ok || !body) {
        updateActionError = body?.error || "Could not check for updates."
      } else {
        health = { ...(health || {}), startScreen: { ...(health?.startScreen || {}), update: body } }
      }
    } catch {
      updateActionError = "Could not check for updates."
    } finally {
      updateChecking = false
      applyUpdate()
    }
  }
  async function applyUpdateNow() {
    if (updateApplying || updateRestarting) return
    updateApplying = true
    updateActionError = ""
    applyUpdate()
    try {
      const res = await fetch("/api/update/apply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      const body = await res.json().catch(() => null)
      if (!res.ok || !body) {
        updateApplying = false
        updateActionError = body?.error || "Could not start the update. Try again."
        applyUpdate()
        return
      }
      health = { ...(health || {}), startScreen: { ...(health?.startScreen || {}), update: body } }
      if (body.state === "updated") updateRestarting = true
      else if (body.state === "error" && body.failed === "update") { updateApplying = false; updateRestarting = false }
      else if (body.state === "current") { updateApplying = false; updateRestarting = false }
      applyUpdate()
      sseDirty = true
      poll()
    } catch {
      updateApplying = false
      updateActionError = "Could not start the update. Try again."
      applyUpdate()
    }
  }
  updateBtn.onclick = (ev) => {
    if (updatePanelEl.hidden) openUpdatePanel({ focus: ev.detail === 0 })
    else closeUpdatePanel({ restoreFocus: true })
  }
  updateCheckNow.onclick = () => checkForUpdates()
  updatePanelAction.onclick = () => {
    if (updatePanelAction.dataset.action === "apply") applyUpdateNow()
    else if (updatePanelAction.dataset.action === "check") checkForUpdates()
  }
  window.__dezziUpdateInspector = {
    open: (opts = {}) => openUpdatePanel({ check: Boolean(opts?.check), focus: true }),
    close: () => closeUpdatePanel(),
  }

  // Whether the start screen answered at the last poll: null before the
  // first. What the desk and the start screen are doing shows on the boot
  // sheet (bootState), over the tab that waits for them; the title bar
  // carries no status.
  let screenUp = null
  function applyHealth() {
    applyUpdate()
    const ss = deskDown ? null : health?.startScreen
    const up = Boolean(ss?.ready && ss.url)
    if (up) {
      // On localhost like this page, whatever address the desk reaches it on.
      const url = onLocalhost(ss.url)
      // The start screen came up on a different port, or came back after it
      // (or the desk) went away: Home tabs load it again. A Home frame kept
      // the browser's error page from the outage until it was reloaded by hand.
      const reload = homeUrl !== null && (homeUrl !== url || screenUp === false)
      homeUrl = url
      if (reload) for (const t of tabs) if (t.kind === "home") loadTab(t, undefined, { replaceFrame: true })
    }
    screenUp = up
  }

  // The tab whose frame posted a message, or nothing for a message from any
  // other window.
  const tabOfSource = (source) => {
    for (const [id, f] of frameMap) {
      if (f.parentNode === framesEl && f.contentWindow === source) return tabs.find((x) => x.id === id)
    }
    const f = [...framesEl.querySelectorAll("iframe")].find((x) => x.contentWindow === source)
    return f ? tabs.find((x) => x.id === f.dataset.id) : undefined
  }

  // Each editor frame says which app it shows and on which page
  // (src/shell/desk.ts, DESK_SHOWING_MESSAGE): on load and on every page
  // change. That is what names the tab, whatever kind it was: a Home tab that
  // pressed Start, or a tab sent to another editor by "dezzi-desk:go".
  // It replaces a guess from the start screen's status that skipped any tab
  // without focus and any editor that already had a tab.
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:showing") return
    const t = tabOfSource(ev.source)
    const origin = t && localOrigin(ev.origin)
    if (!origin) return
    const page = typeof data.page === "string" && data.page.startsWith("/") && !data.page.startsWith("//") ? data.page : "/"
    const e = editors.find((x) => x.url === origin)
    const name = (typeof data.name === "string" && data.name.trim()) || e?.name || t.name || "Editor"
    // A tab now on another editor keeps nothing of the one it left: with that
    // editor's key, the next list would take it for a restart and empty it.
    const same = t.kind === "editor" && t.url === origin
    if (!same) { delete t.icon; resetTabIcon(t) }
    else clearBrokenFor(t)
    Object.assign(t, { kind: "editor", url: origin, src: origin + page, name: name.slice(0, 80), stale: false,
      key: e ? editorKey(e) : same ? t.key : null })
    // One editor, one tab. Its socket takes one client, so a second tab on the
    // same editor could only ever show it disconnected.
    removeTabs((x) => x !== t && x.kind === "editor" && x.url === origin, { successor: t.id })
    showingIn.set(t.id, origin)
    // A new document in the frame: it hears its tab's name and scheme again.
    toldName.delete(t.id)
    toldTheme.delete(t.id)
    toldAccent.delete(t.id)
    toldCursor.delete(t.id)
    toldTabs.delete(t.id)
    // Other windows drop their tab on it too.
    post({ t: "claimed", url: origin })
    render()
  })

  // Each editor frame reports the prototype's favicon URL (or null when the
  // document declares no <link rel="icon">), on load and whenever <head> links
  // change (src/panels/page-reporter.ts, DESK_ICON_MESSAGE).
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:icon") return
    const t = tabOfSource(ev.source)
    const sender = t && localOrigin(ev.origin)
    if (!t || t.kind !== "editor" || !sender || sender !== localOrigin(t.url)) return
    iconFromFrame.add(t.id)
    if (data.icon === null) {
      const had = t.icon !== undefined
      delete t.icon
      const e = editors.find((x) => x.url === sender)
      const fallback = e && e.icon === null ? null : sender + "/favicon.ico"
      const prevFallback = fallbackIcons.get(t.id) ?? null
      if (fallback) fallbackIcons.set(t.id, fallback)
      else fallbackIcons.delete(t.id)
      if (had || prevFallback !== fallback) {
        iconNodes.delete(t.id)
        render()
      }
      return
    }
    const next = cleanIcon(data.icon)
    if (!next) return
    fallbackIcons.delete(t.id)
    const wasBroken = brokenIcons.delete(next)
    if (t.icon !== next || wasBroken || !iconNodes.has(t.id)) {
      t.icon = next
      render()
    }
  })

  // "Show this editor", from a frame that chose an app: the start screen in a
  // Home tab, or the app chooser inside an editor. Every app has its own
  // editor on its own port, so the answer is a tab: the one already showing
  // that editor, untouched, when there is one. The frame never navigates
  // itself here; doing so left the editor it showed without a tab.
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:go" || typeof data.url !== "string") return
    const t = tabOfSource(ev.source)
    const sender = t && localOrigin(ev.origin)
    const origin = sender && localOrigin(data.url)
    if (!origin) return
    const startScreen = homeUrl && localOrigin(homeUrl)
    // Never the desk itself or the start screen: neither is an editor.
    if (origin === onLocalhost(location.origin) || origin === startScreen) return
    // The start screen speaks only from a Home tab: anywhere else it is a
    // frame that left the start screen's page, not a Home tab choosing an app.
    const fromHome = t.kind === "home" && sender === startScreen
    if (sender === startScreen && !fromHome) return
    const url = onLocalhost(data.url)
    const e = editors.find((x) => x.url === origin)
    const shown = tabs.find((x) => x.kind === "editor" && x.url === origin)
    const navigate = Boolean(fromHome && data.navigate === true)
    // Another window shows that editor: that window selects its tab, as the
    // tab here would have been. This tab stays as it is.
    const elsewhere = !shown && editorPeer(origin)
    if (elsewhere) {
      post(navigate ? { t: "reveal", to: elsewhere, url, navigate: true } : { t: "reveal", to: elsewhere, url })
      toast((e ? labelOf({ kind: "editor", ...e }) : new URL(url).host) + " is open in another window")
      return
    }
    if (shown) {
      // The Home tab did its job; a second one left behind is clutter.
      if (fromHome) removeTabs((x) => x === t, { successor: shown.id })
      // A tab whose editor stopped still shows the refused connection, and a go
      // can arrive before the next editor list says the port is back. A tab not
      // on the running editor's key loads the page it was sent, once, here.
      // A new tab (key null until the next list) whose frame already said it
      // shows this editor is live too: reloading it lost the edits made in it.
      // When the person explicitly typed a different page path on Home (such as
      // another prototype on the same static server port), navigate there.
      const live = (e && shown.key === editorKey(e)) || (tabStatus(shown) === "new" && showingIn.get(shown.id) === origin)
      if (!live) loadTab(shown, url, { key: e ? editorKey(e) : null })
      else if (navigate && url !== shown.src) loadTab(shown, url, { key: e ? editorKey(e) : shown.key })
      select(shown.id)
      return
    }
    // The key is the next list's to fill in: the list may still hold an editor
    // that was just replaced on this port.
    const target = { kind: "editor", url: origin, key: null, name: e ? e.name : new URL(url).host }
    if (fromHome) {
      delete t.icon
      Object.assign(t, target)
      loadTab(t, url)
      active = t.id
    } else {
      // From an editor, never in its own tab: its unsent edits would go, and
      // its editor would be left with no tab. A new tab beside it.
      insertTab({ id: uid(), ...target, src: url, stale: false }, tabs.indexOf(t) + 1)
    }
    render()
  })

  // "Rename app…" in a row's menu on Home (runtime/start-screen-page.mjs): the
  // start screen asks for a rename of an app ({ app, name, folder }), and it is
  // made as a tab's rename is (setName), so every tab and window for the app,
  // the editor in it, and the desk's names follow. "folder" is the app's
  // folder name: a name equal to it is no name, as on a tab. Only from a Home
  // tab showing the start screen.
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:rename" || typeof data.app !== "string" || typeof data.name !== "string") return
    const t = tabOfSource(ev.source)
    const startScreen = homeUrl && localOrigin(homeUrl)
    if (!t || t.kind !== "home" || !startScreen || localOrigin(ev.origin) !== startScreen) return
    if (!data.app || data.app.length > 4096 || data.app.lastIndexOf("|") < 1) return
    const same = spellingsOf(data.app)
    const shown = tabs.find((x) => x.kind === "editor" && same.includes(appKeyOf(x)))
    const folder = typeof data.folder === "string" ? data.folder : undefined
    setName(shown || { kind: "editor", url: data.app, app: data.app, name: folder }, data.name)
    render()
  })

  // Light or dark chosen in an editor's toolbar (src/shell/toolbar.ts), which
  // stored it already. Only from an editor tab on that tab's editor origin.
  // The desk switches itself, tells every other frame (editors and Home) and
  // window, and never sends it back to the frame it came from. A boot restore
  // only adopts a pre-existing per-origin choice from the active tab while the
  // desk has no explicit theme yet; otherwise the desk replies with its own.
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:theme" || (data.theme !== "light" && data.theme !== "dark")) return
    const t = tabOfSource(ev.source)
    const sender = t && localOrigin(ev.origin)
    if (!t || t.kind !== "editor" || !sender || sender !== localOrigin(t.url)) return
    if (data.restore === true) {
      if (explicitTheme !== null) {
        toldTheme.delete(t.id)
        tellTheme(t)
        return
      }
      if (t.id !== active) return
      applyDeskTheme(data.theme, { animate: false })
      toldTheme.set(t.id, { theme: explicitTheme, explicit: true })
      for (const x of tabs) tellTheme(x)
      post({ t: "theme", theme: explicitTheme })
      return
    }
    if (!applyDeskTheme(data.theme, { animate: true })) return
    toldTheme.set(t.id, { theme: explicitTheme, explicit: true })
    for (const x of tabs) tellTheme(x)
    post({ t: "theme", theme: explicitTheme })
  })

  // A color picked in an editor's Changes tab (src/core/accent.ts), which
  // stored it already. Only from an editor tab on that tab's editor origin.
  // The desk takes it, tells every other frame (editors and Home) and window,
  // and never sends it back to the frame it came from.
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:accent" || typeof data.accent !== "string") return
    const t = tabOfSource(ev.source)
    const sender = t && localOrigin(ev.origin)
    if (!t || t.kind !== "editor" || !sender || sender !== localOrigin(t.url)) return
    if (!applyAccent(data.accent)) return
    toldAccent.set(t.id, accent)
    for (const x of tabs) tellAccent(x)
    post({ t: "accent", accent })
  })

  // The avatar cursor toggle flipped in an editor's Changes tab. Only from an
  // editor tab on its editor origin; relayed to every other editor tab and window.
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:cursor" || typeof data.avatar !== "boolean") return
    const t = tabOfSource(ev.source)
    const sender = t && localOrigin(ev.origin)
    if (!t || t.kind !== "editor" || !sender || sender !== localOrigin(t.url)) return
    if (data.avatar === avatarCursor) return
    avatarCursor = data.avatar
    toldCursor.set(t.id, avatarCursor)
    for (const x of tabs) tellCursor(x)
    post({ t: "cursor", avatar: avatarCursor })
  })

  // Home showed a toast of its own, or answers for the one it shows: one of
  // the two stays (toastWins). Only from the Home tab in front (review S2: a
  // hidden Home's toast took the visible Undo away).
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:toast") return
    const t = tabOfSource(ev.source)
    const startScreen = homeUrl && localOrigin(homeUrl)
    if (!t || t.kind !== "home" || t.id !== active || !startScreen || localOrigin(ev.origin) !== startScreen) return
    // Home's toast with an Undo went: one that waited for it shows now.
    if (data.gone) { setHomeAction(null); showWaitingToast(); return }
    const theirs = { shownAt: Number.isFinite(data.shownAt) ? data.shownAt : Infinity, action: data.action === true }
    // Hold only for an Undo of Home's that stays on screen (re-review N1).
    const hold = theirs.action ? { tab: t.id, until: Date.now() + ACTION_HOLD_MAX } : null
    if (toastEl.hidden) { setHomeAction(hold); return }
    const mine = { shownAt: toastShownAt, action: actionUp() }
    if (toastWins(theirs, mine, false)) {
      setHomeAction(hold)
      // A plain toast beaten by Home's Undo waits for it.
      if (theirs.action && toastNow) waitingToast = toastNow
      dismissToast(true)
    } else {
      // Mine stays, so Home's toast goes: nothing of Home's holds the place.
      setHomeAction(null)
      if (!data.reply) tellFrontHome({ ...mine, reply: true })
    }
  })

  // The editors the last list named, to see a stopped editor come back.
  let listedBefore = null
  function applyEditors() {
    const was = listedBefore
    const isFirstList = !was
    // An editor with no tab here is never opened unasked: the vendor socket
    // keeps one client, so a tab here would disconnect whichever browser tab
    // (or agent) is using that editor now. Home lists every running editor.
    for (const t of tabs) {
      const e = t.kind === "editor" && editors.find((x) => x.url === t.url)
      if (!e) {
        if (t.kind === "editor" && !deskDown) countUnnamed(t)
        continue
      }
      unnamedSince.delete(t.id)
      const key = editorKey(e)
      // A new editor on this tab's port is the app restarted, or another app
      // given the port after this one's editor stopped. A tab in the background
      // still shows the page it loaded before: a refused connection, or the
      // app that left. It is emptied now and loads the new editor's page when
      // it is opened. Loading it while hidden would take the editor's one
      // socket from whoever uses it now. The active tab is left for the person
      // in it to reload, for the same reason.
      if (t.key && t.key !== key && t.id !== active) {
        emptyTab(t, e.page ? onLocalhost(originOf(e.url) + e.page) : undefined)
      } else if (t.key && t.key !== key && was && !was.has(t.url)) {
        // The active tab's editor had stopped, so the tab shows a refused
        // connection and nobody is using it there; its editor is back, so the
        // tab replaces the frame to recover even on hash URLs or error pages.
        loadTab(t, e.page ? onLocalhost(originOf(e.url) + e.page) : undefined, { replaceFrame: true })
      }
      // When the window opens, an editor tab goes to the page its app was last
      // used on, from the server, over the page saved with the tab. The saved
      // page can be the bare root, which opens the home page every copy of a
      // template shares; or a page of the app the editor ran before, saved by
      // a window that quit before its storage was written.
      const wanted = e.page ? onLocalhost(originOf(t.url) + e.page) : null
      const target = pageReloaded && t.id === active ? withoutAnchor(wanted) : wanted
      if (isFirstList && target && target !== t.src && !t.stale) loadTab(t, target)
      if (was && !was.has(t.url)) clearBrokenFor(t)
      const probed = cleanIcon(e.icon)
      if (probed && !t.icon && !iconFromFrame.has(t.id)) t.icon = probed
      if (e.icon === null) fallbackIcons.delete(t.id)
      t.name = e.name; t.key = key
      // Kept with the tab, so a tab whose editor stopped keeps its name.
      t.app = appOf(e) ?? t.app
    }
    // Only a list that arrived counts as the first: a desk still coming up
    // answers nothing, and the saved tabs would then keep their saved pages.
    if (!deskDown) {
      listedBefore = new Set(editors.map((x) => x.url))
    }
  }

  // One more list that arrived without a new tab's editor (see NEW_GRACE_MS).
  // A tab with no grace yet (its frame was made as the window opened) starts
  // one now.
  function countUnnamed(t) {
    if (tabStatus(t) !== "new") return unnamedSince.delete(t.id)
    let grace = unnamedSince.get(t.id)
    if (!grace) unnamedSince.set(t.id, (grace = { at: Date.now(), lists: 0 }))
    grace.lists += 1
    if (grace.lists < NEW_GRACE_LISTS || Date.now() - grace.at < NEW_GRACE_MS) return
    unnamedSince.delete(t.id)
    t.key = NEVER_NAMED
  }

  // ⌘1–9, ⌘T, ⌘W and ⌘R are this page's, as Chrome's tab keys are Chrome's. They
  // reach this page when focus is on the strip or the page itself, and the
  // editor in front hands over the ones typed in it (below), because a
  // cross-origin frame keeps its own keystrokes. Chrome may reserve ⌘T/⌘W/⌘R.
  // Returns whether the key was one of them.
  function tabKey(ev) {
    if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return false
    if (/^[1-9]$/.test(ev.key)) {
      const t = ev.key === "9" ? tabs[tabs.length - 1] : tabs[Number(ev.key) - 1]
      if (t) { ev.preventDefault(); select(t.id) }
    } else if (ev.key === "t" || ev.key === "T") { ev.preventDefault(); newHome() }
    else if (ev.key === "w" || ev.key === "W") { ev.preventDefault(); close(active) }
    else if (ev.key === "r" || ev.key === "R") { ev.preventDefault(); reloadActive() }
    else return false
    return true
  }
  function triggerFind(action) {
    if (action !== "open" && action !== "next" && action !== "prev" && action !== "use-selection") return false
    const t = tabs.find((x) => x.id === active)
    const f = t && t.kind === "editor" && frameOf(t.id)
    const origin = frameOrigin(f)
    if (!origin || f.hidden) return false
    endHold(true)
    if (!menuEl.hidden) closeMenu()
    if (!$("updatePanel").hidden) closeUpdatePanel()
    if (action === "open") f.focus({ preventScroll: true })
    f.contentWindow.postMessage({ type: "dezzi-desk:find", action }, origin)
    return true
  }
  window.__dezziFind = triggerFind
  function findKey(ev) {
    if (ev.isComposing || renaming || !(ev.metaKey || ev.ctrlKey) || ev.altKey) return false
    const k = String(ev.key || "").toLowerCase()
    if (k === "f" && !ev.shiftKey) {
      if (!triggerFind("open")) return false
      ev.preventDefault()
      return true
    }
    if (k === "g") {
      if (!triggerFind(ev.shiftKey ? "prev" : "next")) return false
      ev.preventDefault()
      return true
    }
    if (k === "e" && !ev.shiftKey) {
      if (!triggerFind("use-selection")) return false
      ev.preventDefault()
      return true
    }
    return false
  }
  addEventListener("keydown", (ev) => { if (!ev.defaultPrevented && !tabKey(ev) && !findKey(ev)) relayToEditor(ev) })
  // Every other key belongs to the editor in the active tab: ⌘. above all,
  // which is how a hidden editor comes back, and A, C and its other keys.
  // Typed while focus is in this page, on a tab the keyboard is on or before
  // the frame took focus, they reached no frame and did nothing until the
  // editor was clicked. So each is posted to the frame; the editor answers its
  // own keys (src/shell/way-back.ts) and ignores the rest. Not Tab, which moves
  // focus through this page, and nothing while the menu or a drag has the keys.
  // The rename field keeps its keys to itself.
  function relayToEditor(ev) {
    if (ev.isComposing || ev.key === "Tab" || drag || !menuEl.hidden) return
    const t = tabs.find((x) => x.id === active)
    const f = t && t.kind === "editor" && frameOf(t.id)
    const origin = frameOrigin(f)
    if (!origin) return
    f.contentWindow.postMessage({ type: "dezzi-desk:key", key: ev.key, code: ev.code,
      metaKey: ev.metaKey, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey, altKey: ev.altKey }, origin)
  }
  // The tab keys typed in the editor in front (src/shell/desk.ts,
  // DESK_TAB_KEY_MESSAGE). Only from the frame in front, on its editor's
  // origin: a frame in the background cannot have focus.
  addEventListener("message", (ev) => {
    const data = ev.data
    if (!data || data.type !== "dezzi-desk:tab-key") return
    const t = tabOfSource(ev.source)
    const origin = t && localOrigin(ev.origin)
    if (!origin || t.id !== active || t.kind !== "editor" || origin !== localOrigin(t.url)) return
    // A key typed in the editor is a key all the same: it ends the launch's
    // hold, so the tab it selects is seen at once.
    endHold(true)
    tabKey({ key: String(data.key ?? ""), metaKey: data.metaKey === true, ctrlKey: data.ctrlKey === true,
      shiftKey: data.shiftKey === true, altKey: data.altKey === true, preventDefault() {} })
  })
  $("newTab").onclick = newHome
  // The frame is replaced, not given its src again. Apps route by hash
  // (http://localhost:3462/#/page), and a src that differs from the frame's
  // page only after the # is a same-document navigation: the button did
  // nothing. A new iframe always loads the page in full and resets its scroll
  // position to the top. An in-page fragment anchor (#teams) is stripped so
  // the reload anchors at the top while keeping query params and hash-router
  // routes (#/checkout, #!/page). The page is the one the editor last reported
  // (DESK_SHOWING_MESSAGE), so the reload stays on it. A stopped tab that
  // knows its app asks for its editor instead: its frame would only reach the
  // dead port again. It loads once the editor is up.
  function reloadActive() {
    const t = tabs.find((x) => x.id === active)
    if (!t) return
    if (t.kind === "editor" && t.src) {
      const clean = withoutAnchor(t.src)
      if (clean !== t.src) { t.src = clean; persist() }
    }
    if (revivable(t)) { revive(t, { force: true }); render(); return }
    const f = frameOf(active)
    if (!f) return
    t.stale = false
    showingIn.delete(t.id)
    resetTabIcon(t)
    restartGrace(t)
    removeFrame(active)
    syncFrames()
  }
  $("reload").onclick = reloadActive
  $("pickFolder").onclick = async () => {
    try {
      const r = await fetch("/api/pick-folder", { method: "POST" }).then((x) => x.json())
      if (r.cancelled) return
      if (!r.path) throw new Error(r.error || "No folder")
      try { await navigator.clipboard.writeText(r.path); toast("Copied " + r.path + " — paste it into the folder field") }
      catch { toast(r.path, 8000) }
    } catch (e) { toast("Could not open the folder picker: " + e.message) }
  }
  // The tabs sit in the title bar whenever the Electron Window Controls Overlay
  // is active; a normal browser tab never has it.
  if ("windowControlsOverlay" in navigator) {
    const wco = () => {
      document.body.classList.toggle("wco", navigator.windowControlsOverlay.visible)
      cachedStripRect = null
      cachedRoom = null
      lastLayoutSig = ""
    }
    navigator.windowControlsOverlay.addEventListener("geometrychange", wco); wco()
  }
  // Dims the buttons while the window is in the background. Focus inside an
  // editor frame never blurs this window again, so this also polls. The window
  // used last is the one a page from "Open in Mac app" opens in.
  const syncActive = () => {
    if (document.hidden) { syncAvatarPause(); return }
    const has = document.hasFocus()
    if (syncActive.had !== has) {
      document.body.classList.toggle("inactive", !has)
      syncAvatarPause()
      if (has) { focusedAt = Date.now(); announce() }
      syncActive.had = has
    }
  }
  addEventListener("focus", syncActive)
  addEventListener("blur", () => { syncAvatarPause(); setTimeout(syncActive) })
  setInterval(syncActive, 500)
  syncActive()

  // ---- Windows talking to each other ----

  if (channel) {
    channel.onmessage = (ev) => {
      const m = ev.data
      if (!m || typeof m !== "object" || m.from === (identified() ? wid : probeId)) return
      if (m.to && m.to !== wid) return
      if (m.t === "hello" || m.t === "ping") {
        if (identified()) announce(true)
        else if (m.t === "hello" && m.want === wid && String(m.from) < probeId) yielded = true
        return
      }
      if (m.t === "state") {
        peers.set(m.from, { tabs: Array.isArray(m.tabs) ? m.tabs : [], title: String(m.title || ""), focusedAt: m.focusedAt || 0, geo: m.geo, seen: Date.now() })
        tellAllTabs()
        return
      }
      // A window that does not know its id yet still wears the theme/accent and relays cursor changes.
      if (m.t === "theme" && (m.theme === "light" || m.theme === "dark")) {
        if (applyDeskTheme(m.theme, { animate: true })) for (const t of tabs) tellTheme(t)
        return
      }
      if (m.t === "accent") {
        if (applyAccent(m.accent)) for (const t of tabs) tellAccent(t)
        return
      }
      if (m.t === "cursor" && typeof m.avatar === "boolean") {
        if (m.avatar !== avatarCursor) {
          avatarCursor = m.avatar
          for (const t of tabs) tellCursor(t)
        }
        return
      }
      if (!identified() || isGone()) return
      if (m.t === "bye") {
        // A window closed while this one stays up: closed on its own, so it
        // does not come back with the app. A reload says hello again within
        // the wait, and when the app quits every window goes at once, so
        // nobody is left to forget anybody.
        const w = m.from
        peers.delete(w)
        tellAllTabs()
        setTimeout(() => { if (!isGone() && !leaving && !peers.has(w)) forget(w) }, 2000)
      } else if (m.t === "claimed" && typeof m.url === "string") dropTabsOn(m.url)
      else if (m.t === "names") { if (takeDeskNames(m.names)) render() }
      else if (m.t === "archived" && Array.isArray(m.apps)) { markArchived(m.apps, true); closeAppTabs(m.apps); tellHomes() }
      else if (m.t === "restored" && Array.isArray(m.apps)) { markArchived(m.apps, false); render(); tellHomes() }
      else if (m.t === "apps") tellHomes()
      else if (m.t === "reveal" && typeof m.url === "string") reveal(m.url, m.navigate === true)
      else if (m.t === "hover") hovered(m)
      else if (m.t === "adopt") adoptTab(m)
      else if (m.t === "adopted") movesWaiting.get(m.req)?.()
    }
    setInterval(() => { prunePeers(); announce() }, 1000)
  }

  // Another window's frame took this editor's socket: the tab here would only
  // show it disconnected.
  function dropTabsOn(url) {
    if (removeTabs((x) => x.kind === "editor" && x.url === url).length) render()
  }

  // Another window was asked for an editor this window shows.
  function reveal(href, navigate = false) {
    const origin = localOrigin(href)
    const t = origin && tabs.find((x) => x.kind === "editor" && x.url === origin)
    if (!t) return
    const e = editors.find((x) => x.url === origin)
    const live = Boolean(e && t.key === editorKey(e))
    const next = onLocalhost(href)
    if (!live) loadTab(t, next, { key: e ? editorKey(e) : null })
    else if (navigate && next !== t.src) loadTab(t, next, { key: e ? editorKey(e) : t.key })
    select(t.id)
    window.focus()
  }

  // A tab carries its saved fields (TAB_FIELDS) to another window. Its frame
  // cannot go with it: a frame moved to another document loads again, so the
  // other window loads the page the editor last reported. cleanTab checks
  // each of those fields as it comes in.
  function cleanTab(x) {
    if (!x || typeof x !== "object" || typeof x.id !== "string" || (x.kind !== "home" && x.kind !== "editor")) return null
    const str = (v) => (typeof v === "string" ? v : undefined)
    const t = { id: x.id, kind: x.kind }
    if (x.kind === "editor") {
      const origin = localOrigin(x.url)
      if (!origin) return null
      const src = str(x.src) && localOrigin(x.src) === origin ? onLocalhost(x.src) : undefined
      Object.assign(t, { url: origin, src, name: str(x.name)?.slice(0, 80), key: str(x.key) ?? null, app: str(x.app) ?? null, icon: cleanIcon(x.icon) })
    }
    return t
  }

  // The tab position under a point on this window's strip.
  // Measured as if the slot for an incoming tab were not there, so the slot
  // does not push the tabs after it past the pointer and back.
  function indexAt(x) {
    const slot = tabsEl.querySelector(".tab.incoming")
    const shift = slot ? slot.getBoundingClientRect().width + 2 : 0
    let after = false, n = 0
    for (const el of tabsEl.children) {
      if (el === slot) { after = true; continue }
      if (!el.dataset.id) continue
      const r = el.getBoundingClientRect()
      if (r.left - (after ? shift : 0) + r.width / 2 < x) n += 1
    }
    return n
  }

  // A tab from another window, dragged over this window's strip: a slot shows
  // where it will land. The drag says where it is every move; a slot nobody
  // updates for a second and a half belonged to a drag that went away.
  let incoming = null
  function incomingTab() {
    const b = document.createElement("div")
    b.className = "tab incoming no-close"
    b.innerHTML = '<span class="glyph">' + (incoming.kind === "home" ? NEW_GLYPH : EDIT_GLYPH) + '</span><span class="label"></span>'
    if (incoming.kind === "editor" && incoming.icon && !brokenIcons.has(incoming.icon)) {
      const g = b.querySelector(".glyph")
      const img = document.createElement("img")
      img.className = "favicon"
      img.alt = ""
      img.width = 16
      img.height = 16
      img.decoding = "async"
      img.referrerPolicy = "no-referrer"
      img.draggable = false
      img.onload = () => g.classList.add("has-icon")
      img.onerror = () => { brokenIcons.add(incoming.icon); g.classList.remove("has-icon"); img.remove() }
      img.src = incoming.icon
      if (img.complete && (img.naturalWidth > 0 || img.naturalHeight > 0)) g.classList.add("has-icon")
      g.append(img)
    }
    b.querySelector(".label").textContent = incoming.name
    return b
  }
  function hovered(m) {
    clearTimeout(hovered.t)
    const next = typeof m.x === "number"
      ? { index: indexAt(m.x), name: String(m.name || "Tab").slice(0, 80), kind: m.kind, icon: m.kind === "editor" ? cleanIcon(m.icon) || null : null }
      : null
    if (next) {
      closing = null
      hovered.t = setTimeout(() => hovered({}), 1500)
    }
    if (JSON.stringify(next) === JSON.stringify(incoming)) return
    incoming = next
    render()
  }

  // A tab dropped on this window's strip from another window.
  function adoptTab(m) {
    const t = cleanTab(m.tab)
    if (!t) return
    clearTimeout(hovered.t)
    const index = typeof m.x === "number" ? indexAt(m.x) : tabs.length
    incoming = null
    // One editor, one tab: insertTab drops this window's own tab on it.
    insertTab(t, index)
    // The person moved it here, in front: an act on it, as a select is.
    if (revivable(t)) revive(t)
    post({ t: "adopted", to: m.from, req: m.req })
    render()
    window.focus()
  }

  // ---- Moving tabs ----

  const movesWaiting = new Map()
  // Gives a tab to another window, which answers once the tab is in it. A
  // window that does not answer (it closed meanwhile) leaves the tab here.
  function moveToWindow(id, to, x) {
    const t = tabs.find((x) => x.id === id)
    if (!t) return Promise.resolve(false)
    return new Promise((resolve) => {
      const req = uid()
      const timer = setTimeout(() => { movesWaiting.delete(req); toast("That window did not answer"); render(); resolve(false) }, 1500)
      movesWaiting.set(req, () => { clearTimeout(timer); movesWaiting.delete(req); takeOut(id); resolve(true) })
      post({ t: "adopt", to, req, x, tab: { ...pick(t), icon: cleanIcon(t.icon) } })
    })
  }

  // A tab that left for another window. A window left with no tabs closes.
  function takeOut(id) {
    const out = removeTabs((x) => x.id === id, { whenEmpty: "closeWindow" })
    if (out.length && tabs.length) render()
  }
  function closeWindow() {
    setPersistence("closing")
    clearBgMount()
    post({ t: "bye" })
    frameMap.clear()
    for (const f of framesEl.querySelectorAll("iframe")) f.remove()
    // The desk hears first: a request sent as the window closes is dropped.
    Promise.race([forget(wid), new Promise((r) => setTimeout(r, 1000))]).then(() => {
      window.close()
      // A page Chrome will not let a script close (one opened by hand in a
      // browser tab) carries on with a Home tab. Chrome can take more than
      // half a second to close an app window, and a page that took that for a
      // refusal saved itself again and came back on the next launch, so this
      // waits, and never runs once the page is going away.
      setTimeout(() => {
        if (window.closed || leaving) return
        setPersistence("mirroring"); mirrored = null
        tabs = [{ id: uid(), kind: "home" }]; active = tabs[0].id
        render()
      }, 2000)
    })
  }

  // Pulls a tab out into a window of its own, at a point on screen or beside
  // this window. The new window reads its tabs from this origin's storage,
  // written here first. Chrome lets a page open a window only for a few
  // seconds after a press; past that (a long drag) the desk opens it.
  async function tearOut(id, at) {
    const t = tabs.find((x) => x.id === id)
    if (!t || tabs.length < 2) return
    const w = "w" + uid()
    const state = { tabs: [pick(t)], active: t.id, savedAt: Date.now() }
    localStorage.setItem(keyOf(w), JSON.stringify(state))
    fetch("/api/tabs", { method: "PUT", body: JSON.stringify({ ...state, window: w }), keepalive: true }).catch(() => {})
    const left = Math.round(at ? at.left : screenX + 40), top = Math.round(at ? at.top : screenY + 40)
    // The size of this window, as in Chrome; but a window that fills the
    // screen would open a copy of itself right on top of it (macOS keeps it on
    // screen), hiding the strip its tab could go back to. That one opens at
    // four fifths of the screen.
    const fills = screen.availWidth > 0 && outerWidth >= screen.availWidth - 16 && outerHeight >= screen.availHeight - 16
    const width = fills ? Math.round(screen.availWidth * 0.8) : outerWidth
    const height = fills ? Math.round(screen.availHeight * 0.8) : outerHeight
    let opened = null
    try { opened = window.open("/?window=" + w, "_blank", "popup,left=" + left + ",top=" + top + ",width=" + width + ",height=" + height) } catch {}
    if (!opened) {
      const r = await fetch("/api/windows/open", { method: "POST", body: JSON.stringify({ window: w }) }).then((x) => x.json()).catch(() => null)
      if (!r || r.ok !== true) { forget(w); toast("Could not open a new window"); return }
      if (!tabs.some((x) => x.id === id) || tabs.length < 2) { forget(w); return }
    }
    takeOut(id)
  }

  function moveTab(id, by) {
    const i = tabs.findIndex((x) => x.id === id), j = i + by
    if (i < 0 || j < 0 || j >= tabs.length) return
    const [t] = tabs.splice(i, 1)
    tabs.splice(j, 0, t)
    render()
    focusTab(id)
  }

  // ---- Dragging a tab ----
  //
  // Along the strip the tab reorders. Pulled out of the strip, it leaves the
  // row: let go over another window's strip and it moves there; let go
  // anywhere else and it opens in a new window there. The pointer is
  // captured, so the page keeps getting its moves outside the window, in
  // screen coordinates, and finds another window's strip from where each
  // window says its strip is.
  let press = null, drag = null
  const PULL = 28
  tabsEl.addEventListener("pointerdown", (ev) => {
    const el = ev.target.closest(".tab[data-id]")
    if (!el || ev.button !== 0 || ev.ctrlKey || ev.target.closest(".close, .rename") || drag) return
    closeMenu()
    press = { el, id: el.dataset.id, x: ev.clientX, y: ev.clientY, sx: ev.screenX, sy: ev.screenY, pointerId: ev.pointerId }
    try { el.setPointerCapture(ev.pointerId) } catch {}
  })
  tabsEl.addEventListener("pointermove", (ev) => {
    if (!press || ev.pointerId !== press.pointerId) return
    if (!drag && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) < 5) return
    if (!drag) beginDrag()
    if (drag) moveDrag(ev)
  })
  tabsEl.addEventListener("pointerup", (ev) => { if (press && ev.pointerId === press.pointerId) endDrag(ev, false) })
  tabsEl.addEventListener("pointercancel", (ev) => { if (press && ev.pointerId === press.pointerId) endDrag(ev, true) })
  tabsEl.addEventListener("lostpointercapture", (ev) => { if (press && ev.pointerId === press.pointerId) endDrag(ev, true) })
  // A tab that was dragged is not also clicked.
  tabsEl.addEventListener("click", (ev) => { if (endDrag.just) { ev.stopPropagation(); endDrag.just = false } }, true)

  function beginDrag() {
    const t = tabs.find((x) => x.id === press.id)
    if (!t) { press = null; return }
    const els = [...tabsEl.querySelectorAll(".tab[data-id]")]
    const from = els.indexOf(press.el)
    const rects = els.map((el) => el.getBoundingClientRect())
    const step = els.length > 1 ? (from < els.length - 1 ? rects[from + 1].left - rects[from].left : rects[from].left - rects[from - 1].left) : rects[from].width
    drag = { t, els, rects, from, index: from, step, grabX: press.x - rects[from].left, lastX: press.x, out: false, target: null, ghost: null }
    hideTip()
    if (active !== t.id) {
      select(t.id)
      for (const el of els) { el.setAttribute("aria-selected", String(el === press.el)); el.tabIndex = el === press.el ? 0 : -1 }
    }
    tabsEl.classList.add("reordering")
    document.body.classList.add("dragging-tab")
    press.el.classList.add("lifted")
  }

  // The window whose strip is under a point on screen, and the point on it.
  // This window is in front while its tab is dragged, so a point inside it is
  // its own. Of the others, the one used last is taken to be in front.
  // A window dragged by its only tab moves under the pointer, so for that drag
  // this window does not count (self is false).
  function windowAt(sx, sy, cx, cy, self = true) {
    if (self && cx >= 0 && cy >= 0 && cx <= innerWidth && cy <= innerHeight) return null
    let best = null
    for (const [id, p] of peers) {
      const g = p.geo
      if (!g || !g.strip) continue
      const x = sx - g.x, y = sy - g.y
      if (x < g.strip.left || x > g.strip.right || y < g.strip.top - 8 || y > g.strip.bottom + 8) continue
      if (!best || p.focusedAt > best.focusedAt) best = { id, x, title: p.title, focusedAt: p.focusedAt, below: g.y + g.strip.bottom }
    }
    return best
  }

  // A window's only tab drags the whole window, as in Chrome, so the window
  // can be taken to another window's strip and its tab dropped in. Over that
  // strip the window hangs just below it, so the strip and the slot where the
  // tab will land stay in view. A window Chrome will not let a script move
  // (one the desk reopened) falls back to the copy that follows the pointer.
  function dragWindow(ev) {
    const d = drag
    if (!d.win) d.win = { dx: press.sx - screenX, dy: press.sy - screenY, x: screenX, y: screenY, tries: 0 }
    const target = windowAt(ev.screenX, ev.screenY, ev.clientX, ev.clientY, false)
    const name = labelOf(d.t)
    if (d.target && d.target.id !== target?.id) post({ t: "hover", to: d.target.id })
    if (target) post({ t: "hover", to: target.id, x: target.x, name, kind: d.t.kind, icon: displayIconOf(d.t) || null })
    d.target = target
    d.win.next = [Math.round(ev.screenX - d.win.dx), Math.round(target ? target.below + 6 : ev.screenY - d.win.dy)]
    if (d.win.frame) return
    d.win.frame = requestAnimationFrame(() => {
      if (drag !== d) return
      d.win.frame = 0
      const [left, top] = d.win.next
      if (Math.abs(left - d.win.x) + Math.abs(top - d.win.y) > 4) d.win.tries += 1
      try { moveTo(left, top) } catch {}
      // Asked to move a few times and still where it started: not movable;
      // drop d.win so fallback ghost drag runs the normal endDrag branch.
      if (d.win.tries >= 3 && screenX === d.win.x && screenY === d.win.y) {
        d.canMove = false
        cancelAnimationFrame(d.win.frame)
        delete d.win
      }
    })
  }

  function moveDrag(ev) {
    const d = drag
    if (tabs.length < 2 && d.canMove !== false && peers.size) return dragWindow(ev)
    const strip = $("strip").getBoundingClientRect()
    let out = ev.clientY < strip.top - PULL || ev.clientY > strip.bottom + PULL || ev.clientX < -PULL || ev.clientX > innerWidth + PULL
    // A window's only tab has nowhere to go but another window's strip, which
    // can lie under this window (one the desk reopened on top of the first).
    const solo = tabs.length < 2
    const target = out || solo ? windowAt(ev.screenX, ev.screenY, ev.clientX, ev.clientY, !solo) : null
    if (solo) out = Boolean(target)
    const name = labelOf(d.t)
    if (d.target && d.target.id !== target?.id) post({ t: "hover", to: d.target.id })
    if (target) post({ t: "hover", to: target.id, x: target.x, name, kind: d.t.kind, icon: displayIconOf(d.t) || null })
    d.target = target
    d.out = out
    press.el.classList.toggle("away", out)
    if (out) {
      if (!d.ghost) {
        d.ghost = document.createElement("div")
        d.ghost.className = "tab-ghost"
        const copy = press.el.cloneNode(true)
        copy.classList.remove("lifted", "away")
        copy.style.transform = ""
        copy.style.width = d.rects[d.from].width + "px"
        copy.removeAttribute("data-id")
        d.ghost.append(copy, Object.assign(document.createElement("div"), { className: "hint" }))
        document.body.append(d.ghost)
      }
      d.ghost.lastChild.textContent = target ? "Move to window with " + target.title : "Open in a new window"
      d.ghost.style.transform = "translate(" + Math.round(ev.clientX - d.grabX) + "px, " + Math.round(ev.clientY - 13) + "px)"
      // The row closes up behind the tab that left it.
      d.els.forEach((el, i) => { if (i !== d.from) el.style.transform = i > d.from ? "translateX(" + -d.step + "px)" : "" })
      return
    }
    if (d.ghost) { d.ghost.remove(); d.ghost = null }
    const first = d.rects[0], last = d.rects[d.rects.length - 1], own = d.rects[d.from]
    const dx = Math.max(first.left - own.left, Math.min(last.right - own.right, ev.clientX - press.x))
    press.el.style.transform = "translateX(" + dx + "px)"
    // Chrome's rule (TabStrip CalculateInsertionIndex): the tab goes to the
    // slot whose resting place is nearest its left edge, so a neighbour steps
    // aside as soon as the tab covers half of it. Waiting for the tab's middle
    // to pass the neighbour's middle took half the tab's own width more: with
    // a wide tab, three times the push. A new slot is taken only once the
    // pointer has moved a few pixels since the last one, 16px for a full-width
    // tab (DraggingTabsSession kHorizontalMoveThreshold), so the row does not
    // jitter at a boundary.
    const overlap = d.rects.length > 1 ? first.right - d.rects[1].left : 0
    const others = d.rects.filter((_, i) => i !== d.from)
    let slot = 0, nearest = Infinity
    for (let k = 0, x = first.left; k <= others.length; k += 1) {
      const distance = Math.abs(own.left + dx - x)
      if (distance < nearest) { nearest = distance; slot = k }
      if (k < others.length) x += others[k].width - overlap
    }
    const threshold = Math.max(4, Math.round((16 * (others[Math.min(slot, others.length - 1)] || own).width) / 216))
    if (slot !== d.index && Math.abs(ev.clientX - d.lastX) > threshold) { d.index = slot; d.lastX = ev.clientX }
    const index = d.index
    d.els.forEach((el, i) => {
      if (i === d.from) return
      const shift = d.from < index && i > d.from && i <= index ? -d.step : d.from > index && i >= index && i < d.from ? d.step : 0
      el.style.transform = shift ? "translateX(" + shift + "px)" : ""
    })
  }

  function endDrag(ev, cancel) {
    const d = drag, p = press
    press = null
    drag = null
    try { p.el.releasePointerCapture(p.pointerId) } catch {}
    if (!d) return
    endDrag.just = true
    setTimeout(() => { endDrag.just = false })
    d.ghost?.remove()
    tabsEl.classList.remove("reordering")
    document.body.classList.remove("dragging-tab")
    if (d.target) post({ t: "hover", to: d.target.id })
    if (d.win) {
      cancelAnimationFrame(d.win.frame)
      render()
      // Escape puts the window back where it was.
      if (cancel) { try { moveTo(d.win.x, d.win.y) } catch {} return }
      if (d.target) moveToWindow(d.t.id, d.target.id, d.target.x)
      return
    }
    const was = p.el.getBoundingClientRect().left
    // Keyed render() reuses tab DOM nodes, so clear drag-time inline transforms and classes explicitly.
    for (const el of d.els) {
      el.style.transform = ""
      el.classList.remove("lifted", "away")
    }
    if (cancel || !d.out) {
      // By id: a window still restoring its tabs can replace the list while
      // a tab is dragged, and splicing at the old object's index (-1) took
      // the last tab out instead.
      const at = tabs.findIndex((x) => x.id === d.t.id)
      if (!cancel && d.index !== d.from && at >= 0) {
        const [moved] = tabs.splice(at, 1)
        tabs.splice(Math.min(d.index, tabs.length), 0, moved)
      }
      render()
      // The dropped tab settles into its slot from where it was let go.
      const el = tabsEl.querySelector('.tab[data-id="' + d.t.id + '"]')
      if (el && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const by = was - el.getBoundingClientRect().left
        if (Math.abs(by) > 1) {
          el.style.transform = "translateX(" + by + "px)"
          el.getBoundingClientRect()
          el.classList.add("settling")
          el.style.transform = ""
          setTimeout(() => el.classList.remove("settling"), 200)
        }
      }
      return
    }
    render()
    if (d.target) { moveToWindow(d.t.id, d.target.id, d.target.x); return }
    // The new window opens with the tab under the pointer, where it was held.
    const strip = $("strip").getBoundingClientRect(), list = tabsEl.getBoundingClientRect()
    const cal = calibrated || { x: 0, y: outerHeight - innerHeight }
    tearOut(d.t.id, { left: ev.screenX - list.left - d.grabX - cal.x, top: ev.screenY - strip.top - strip.height / 2 - cal.y })
  }

  // ---- A tab's menu ----

  const menuEl = $("menu")
  function openMenu(id, x, y, fromKeyboard) {
    const t = tabs.find((x) => x.id === id)
    if (!t) return
    hideTip()
    prunePeers()
    menuEl.textContent = ""
    const item = (label, run, disabled) => {
      const b = document.createElement("button")
      b.setAttribute("role", "menuitem")
      b.textContent = label
      b.disabled = Boolean(disabled)
      b.onclick = () => { closeMenu(); run() }
      menuEl.append(b)
    }
    // First on every tab, so it is always in the same place.
    item("Copy address", () => copyAddress(id), !addressOf(t))
    if (t.kind === "editor") {
      item("Rename app…", () => startRename(id))
      if (customName(t)) item("Use folder name", () => { setName(t, ""); render() })
      item("Archive app", () => archiveApp(id), !appKeyOf(t))
    }
    menuEl.append(document.createElement("hr"))
    item("Move to new window", () => tearOut(id), tabs.length < 2)
    for (const [peer, p] of peers) item("Move to window with " + p.title, () => moveToWindow(id, peer))
    menuEl.append(document.createElement("hr"))
    item("Close tab", () => close(id), tabs.length < 2)
    menuEl.hidden = false
    const w = menuEl.offsetWidth, h = menuEl.offsetHeight
    menuEl.style.transform = "translate(" + Math.round(Math.max(8, Math.min(x, innerWidth - w - 8))) + "px, " + Math.round(Math.max(8, Math.min(y, innerHeight - h - 8))) + "px)"
    menuEl.dataset.tab = id
    if (fromKeyboard) menuEl.querySelector("button:not(:disabled)")?.focus()
  }
  function closeMenu() {
    if (menuEl.hidden) return
    const id = menuEl.dataset.tab
    const had = menuEl.contains(document.activeElement)
    menuEl.hidden = true
    if (had) focusTab(id)
  }
  menuEl.addEventListener("keydown", (ev) => {
    const items = [...menuEl.querySelectorAll("button:not(:disabled)")]
    const i = items.indexOf(document.activeElement)
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault()
      items[(i + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
    } else if (ev.key === "Escape" || ev.key === "Tab") { ev.preventDefault(); closeMenu() }
  })
  addEventListener("pointerdown", (ev) => {
    if (!menuEl.contains(ev.target)) closeMenu()
    if (!updatePanelEl.hidden && !updatePanelEl.contains(ev.target) && !updateBtn.contains(ev.target)) closeUpdatePanel()
  }, true)
  addEventListener("blur", () => {
    if (document.activeElement?.tagName !== "IFRAME") closeMenu()
    closeUpdatePanel()
  })
  addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return
    if (drag) { ev.preventDefault(); endDrag(ev, true) }
    else if (!menuEl.hidden) { ev.preventDefault(); closeMenu() }
    else if (!updatePanelEl.hidden) { ev.preventDefault(); closeUpdatePanel({ restoreFocus: true }) }
    else if (tipEl.classList.contains("open")) { ev.preventDefault(); hideTip() }
    else if (!toastEl.hidden) { ev.preventDefault(); dismissToast() }
  })

  render()
  setInterval(poll, 2000)
  // Pages handed over by "Open in Mac app". The window says whether it is the
  // app or this page in an ordinary browser tab, because the desk sends a page
  // to the app's windows first. It listens after the first poll: a page held
  // for the launch arrives at once, and the tabs restored or moved by that
  // poll would otherwise replace it. The Electron window reports "browser"
  // too, and says what it is in its user agent (electron-shell.mjs).
  poll().then(() => {
    if (!("EventSource" in window)) return
    const electron = navigator.userAgent.split(" ").includes("DezziMac")
    const kind = matchMedia("(display-mode: browser)").matches && !electron ? "tab" : "app"
    const es = new EventSource("/api/events?client=" + kind)
    es.addEventListener("open", () => { sseOpen = true })
    es.addEventListener("error", () => { sseOpen = false })
    es.addEventListener("state", () => { sseDirty = true; poll() })
    es.addEventListener("open-url", (ev) => {
      try { const url = JSON.parse(ev.data).url; if (opensHere(url)) openUrl(url) } catch {}
    })
  })
})()
</script>
</body>
</html>`)
}

// Strips CSS block comments from <style> and full-line // comments from the
// shell's main <script> without touching strings, regexes, URLs, or executable lines.
function stripShellComments(html) {
  let out = html.replace(/<style>([\s\S]*?)<\/style>/, (_m, css) =>
    `<style>${css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n[ \t]*\n+/g, "\n")}</style>`
  )
  const scriptStart = out.lastIndexOf("<script>\n(() => {")
  const scriptEnd = out.lastIndexOf("</script>")
  if (scriptStart >= 0 && scriptEnd > scriptStart) {
    const body = out.slice(scriptStart, scriptEnd)
      .replace(/^[ \t]*\/\/[^\n]*\n?/gm, "")
      .replace(/\n[ \t]*\n+/g, "\n")
    out = out.slice(0, scriptStart) + body + out.slice(scriptEnd)
  }
  return out
}

/**
 * The page the Electron window shows when the desk does not answer, loaded as
 * a data: URL, so it carries everything it paints. The avatar is `point` at
 * 92px in its centered balanced view (`oops`, held, live, its stylesheet
 * inlined) over a soft floor shadow, in the stored accent when one is given.
 * Without dist/avatar.mjs the page is what it was before.
 */
export function offlinePage({ repoRoot, accent: stored = null, theme: storedTheme = null, avatarKit = AVATAR_KIT }) {
  const accent = deskAccent(stored)
  const theme = deskThemeChoice(storedTheme)
  const other = ACCENTS && accent && accent !== ACCENTS.DEFAULT_ACCENT
  const flat = (mode) => ACCENTS.accentDeclarations(accent, mode, "").replace(/;\n/g, ";")
  const root = avatarKit
    ? rootAttributes(accent, theme)
    : `${theme ? ` data-de-theme="${theme}"` : ""}${other ? ` data-de-accent="${accent}"` : ""}`
  const view = avatarKit ? centeredAvatarView(avatarKit) : undefined
  const themeColorMeta =
    theme === "dark"
      ? `<meta name="theme-color" content="#1a1a1a">`
      : theme === "light"
        ? `<meta name="theme-color" content="${DESK_LIGHT.ground}">`
        : `<meta name="theme-color" content="#1a1a1a" media="(prefers-color-scheme: dark)"><meta name="theme-color" content="${DESK_LIGHT.ground}" media="(prefers-color-scheme: light)">`
  const lightCss = `:root{${HOME_LIGHT.trim().replace(/;\n\s*/g, ";")}}html,body{background:${DESK_LIGHT.ground};color:${DESK_LIGHT.ink}}p{color:${DESK_LIGHT.ink2}}code{background:${DESK_LIGHT.raised};border-color:${DESK_LIGHT.hair}}.s{background:radial-gradient(closest-side,rgba(12,16,20,.16),rgba(12,16,20,.05) 60%,transparent)}`
  const schemeCss =
    theme === "dark" ? "" : theme === "light" ? `\n${lightCss}` : `\n@media (prefers-color-scheme: light){${lightCss}}`
  const accentCss = !other
    ? ""
    : theme === "dark"
      ? `\n:root{${flat("dark")}}`
      : theme === "light"
        ? `\n:root{${flat("light")}}`
        : `\n:root{${flat("dark")}}@media (prefers-color-scheme: light){:root{${flat("light")}}}`
  return `<!doctype html><html lang="en"${root}><head><meta charset="utf-8"><title>Dezzi</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
${themeColorMeta}
<style>html,body{margin:0;height:100%;background:#1a1a1a;color:#fff;font:15px/1.45 -apple-system,system-ui,sans-serif}
body{display:grid;place-items:center}.c{width:min(520px,calc(100% - 48px));text-align:center}h1{font-size:24px;font-weight:600;line-height:1.25;letter-spacing:-.02em;margin:0 0 8px}
p{color:rgba(255,255,255,.62);margin:0 0 20px}code{display:block;text-align:left;background:#232323;border:1px solid rgba(255,255,255,.08);
border-radius:10px;padding:12px 14px;font:12px/1.5 ui-monospace,Menlo,monospace;user-select:all;overflow-wrap:anywhere}
button{margin-top:20px;height:36px;padding:0 20px;border-radius:10px;border:0;background:${HOME.accentSurface};color:${HOME.onAccent};font:500 14px/1 -apple-system,system-ui,sans-serif;cursor:pointer}
button:hover{background:${HOME.accentSurfaceHover}}${avatarKit ? `\n${avatarKit.avatarCss()}.av{display:inline-flex;flex-direction:column;align-items:center;margin:0 auto 24px}.c .de-avatar{display:block;margin:0}.s{width:54px;height:10px;margin-top:4px;border-radius:50%;background:radial-gradient(closest-side,rgba(0,0,0,.52),rgba(0,0,0,.18) 60%,transparent)}` : ""}${schemeCss}${accentCss}</style>
</head><body><div class="c">${avatarKit ? `<div class="av">${avatarKit.avatarSvg({ form: "point", size: 92, emotion: "oops", id: "deOff", ...(view ? { view } : {}) })}<span class="s" aria-hidden="true"></span></div>` : ""}<h1>Can’t connect</h1>
<p>Run this in Terminal:</p>
<code>node ${escapeHtml(repoRoot)}/desktop/mac/install.mjs --start</code>
<button onclick="location.reload()">Try again</button></div>
<script>setInterval(()=>fetch("/api/health",{cache:"no-store"}).then(r=>r.ok&&location.reload()).catch(()=>{}),3000)</script>
</body></html>`
}

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}
