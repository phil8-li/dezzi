#!/usr/bin/env node
/**
 * The avatar's two reference pages, written from the module that draws it:
 *
 *   .demos/avatar/index.html  the design system: forms, levels, the eye rig,
 *                             the eight emotions, where it appears, motion,
 *                             cursor and glyph, color, use
 *   .demos/avatar/brand.html  the brand guide: the mark, its construction,
 *                             clear space, color, backgrounds, name, misuse,
 *                             files
 *
 *   node tools/avatar-gallery.mjs
 *
 * Every specimen is the real drawing: `avatarSvg` markup driven by
 * `avatarCss()` and `avatarClientJs()`, never a screenshot or a redraw. Each
 * page is one file with no network request, so it can be published as a
 * sandboxed artifact. DESIGN.md (Avatar) holds the rules; these pages show
 * them. `test/avatar-gallery-cases.mjs` runs this file and checks both pages.
 *
 * The module and the accent list are bundled from `src/` in memory, as
 * `tools/build-avatar.mjs` does, so the pages build on a bare checkout and
 * cannot show a stale `dist/`.
 */

import { build } from "esbuild"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
export const OUT = path.join(ROOT, ".demos", "avatar")

export const SYSTEM_SECTIONS = ["Character", "Levels of detail", "The eye rig", "Emotions", "Interactions", "Motion rules", "Cursor and glyph", "Color", "Use it right"]
export const BRAND_SECTIONS = ["The mark", "Meaning", "Construction", "Clear space and minimum size", "Color", "On backgrounds", "The two forms", "Name and words", "Do not", "Files"]

/** The moments where the avatar appears (the lead's integration spec, section 3). One row each on the design system page. */
export const MOMENTS = [
  { name: "App icon, tab icon, plugin logo", surface: "The Dock icon, the browser tab and the plugin listing.", trigger: "None. The icon is a file.", form: "`point`, hero level on the dark tile for the app icon; the bare avatar for the tab icon.", flow: "Still.", reduced: "The same still drawing." },
  { name: "Launch", surface: "The boot sheet of the Mac desk.", trigger: "The Mac app starts or restarts the desk.", form: "`point`, 160px, in place of the old mark and the spinner.", flow: "`greet` in the first window of a fresh launch. The sheet stays 900ms for it, then fades. A press, a key or a scroll ends it at once. Then `think` while the state is Starting or Restarting. `oops` when the sheet shows a sentence, such as cannot connect.", reduced: "The still avatar. No greeting, no hold and no fade." },
  { name: "Offline page", surface: "The desk page that says it cannot connect.", trigger: "The desk cannot reach its server.", form: "`point`, 96px.", flow: "`oops`, held while the page shows.", reduced: "The still `oops` frame." },
  { name: "Waiting for an app", surface: "The waiting face of the start screen.", trigger: "The start screen waits for an app to answer.", form: "`point`, 40px, in place of the pulsing dot.", flow: "`think`. `oops` when the start screen loses contact or the start stalls.", reduced: "The still `think` frame, then the still `oops` frame." },
  { name: "Accent color setting", surface: "Actions tab, Appearance footer (collapsed by default), Accent color.", trigger: "The person expands Appearance and picks a color from the eight swatches.", form: "`point`, 20px, at the trailing end of the label row.", flow: "`idle`. `happy` once when the person clicks a color; keyboard arrows re-color without moving it.", reduced: "The still `idle` frame. The pick changes the color only." },
  { name: "Toolbar: Inspect", surface: "The Inspect tool in the toolbar while Avatar cursor is on (default).", trigger: "Pointer hover on the tool.", form: "`point` glyph in currentColor, both weights (switches to standard arrow when Avatar cursor is off).", flow: "One blink and a small lean toward the tip.", reduced: "No hover story." },
  { name: "Cursor: Inspect", surface: "The app page while the editor owns input, Notes is off, and Avatar cursor is on.", trigger: "The pointer is over the page.", form: "`point` cursor, 32px.", flow: "The `press` frame while a pointer button is down.", reduced: "The same frames. A frame swap is not motion." },
  { name: "Cursor: Notes", surface: "The app page in Notes mode while Avatar cursor is on.", trigger: "The pointer is over the page.", form: "`talk` cursor, 32px.", flow: "The `press` frame while a pointer button is down, also during a drawing.", reduced: "The same frames." },
  { name: "Writing a note", surface: "The note composer card.", trigger: "The composer opens, its field takes focus, and the note is saved.", form: "`talk`, 36px, on the corner of the card away from the note's target, half outside it. It stays inside the canvas and off the bottom toolbar.", flow: "`idle`. `look` toward the field when the field takes focus. `happy` once when the note is saved, at the same place, after the card closes.", reduced: "The still frames, swapped at once." },
  { name: "Editor hidden", surface: "The launcher disc.", trigger: "The person hides the editor.", form: "`point`, 28px, in color, in place of the 24px glyph.", flow: "`sleep`. `idle` on hover or keyboard focus. `press` while the disc is pressed.", reduced: "The still `sleep` frame, then the still `idle` frame." },
  { name: "No notes yet", surface: "The empty Actions tab.", trigger: "The Actions tab has no notes.", form: "`talk`, 40px, in place of the 24px bubble glyph.", flow: "`idle` with the blink.", reduced: "The still `idle` frame." },
]

/** What each emotion is, with the values the code sets (`POSES`, `avatarCss`, `AVATAR_ONE_SHOT` in src/core/avatar.ts). */
const EMOTIONS = {
  idle: { means: "Ready.", eyes: "Open, with soft resting lids that differ a little from eye to eye. The pupils rest toward the tip (`point`) or the tail (`talk`).", body: "At rest. Where a surface allows it (data-blink): a blink every 5.6s (the right eye 18ms after the left), a slow float of two soft bobs per 9.6s, and hair that sways behind each bob.", time: "No end.", loop: "The blink, the float and the hair sway, only with data-blink." },
  look: { means: "Attention.", eyes: "Open and wide on the leading eye, with bigger pupils, bright glints and perked cheeks. The pupils turn toward a target: the pointer, a field or an element. With no target (a still frame), they glance aside and down.", body: "At rest. The crown of fur leans toward the target after the eyes.", time: "The pupils move in 140ms on easeReveal; the fur follows in 420ms.", loop: "No." },
  press: { means: "The person acts.", eyes: "Shut by the top lid in 110ms, the cheeks pushed up, with a pinched ink crease on each eye, sharp at its vertex, and two crow's feet from 96px up (one chevron line below 40px).", body: "Squash to 106% wide and 91% high in 80ms while the fur splays, then back on easeSpring in 250ms.", time: "A one-shot of 180ms.", loop: "No." },
  think: { means: "Dezzi works or waits.", eyes: "Open. The left eye squints and the right one lifts, both look up and away in parallel, with small pupils: hold-and-dart saccades every 3.2s.", body: "At rest. The crown of fur tilts, as a head does in thought.", time: "While the wait lasts.", loop: "Yes, the saccades, while the state is set." },
  happy: { means: "It worked.", eyes: "Closed in smiling crescents on plump lids. The cheeks push up and lift, and a light crescent under each crease shows the raised cheek.", body: "A crouch, a hop of 10% of its size, a cushion and a fluffy settle, in 600ms. The cheeks pop 60ms after the body, and the fur fluffs after that.", time: "A one-shot of 900ms, then the emotion before it.", loop: "No." },
  oops: { means: "It failed, or a surprise.", eyes: "Wide and uneven (eye scale 1.16 and 1.09), worried lids with both inner corners up, tilted −17 and −15 degrees, and pinpoint pupils in a wide, lit iris ring, with wet glints.", body: "A flinch and a puff, then a damped shake, in 540ms. The fur bristles.", time: "A one-shot of 1600ms, or held while the failure shows.", loop: "No." },
  sleep: { means: "The editor is hidden, or there is nothing to do.", eyes: "Closed in peaceful crescents that curve down, with slack cheeks.", body: "A slow, uneven breath every 4s. The fur droops.", time: "While the state is set.", loop: "Yes. On the launcher it breathes two times, then it holds still." },
  greet: { means: "The launch.", eyes: "Wide, with smiling lower lids that arch up, big pupils and direct contact. Two blinks from 430ms; the eyes are open again by 770ms.", body: "It arrives from 62% scale and fades in, in 520ms, with its coat and fringe from the first frame. The fur settles from 97% by 800ms, and the cheeks lift into a smile by 900ms.", time: "A one-shot of 1600ms, then idle.", loop: "No." },
}

/**
 * The module and the accent list, bundled from source and imported. The
 * construction lines also read a few constants the module does not export;
 * `sourceConstants` takes them from the source text and fails when one moved.
 */
export async function loadModule() {
  const result = await build({
    stdin: {
      contents: `export * from "./src/core/avatar.ts"\nexport * from "./src/core/accent-colors.ts"`,
      resolveDir: ROOT,
      loader: "ts",
    },
    absWorkingDir: ROOT,
    tsconfig: path.join(ROOT, "tsconfig.json"),
    bundle: true,
    format: "esm",
    platform: "neutral",
    write: false,
    logLevel: "warning",
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`)
}

/** Numbers the brand guide's construction names that `src/core/avatar.ts` keeps private. */
export function sourceConstants() {
  const source = fs.readFileSync(path.join(ROOT, "src/core/avatar.ts"), "utf8")
  const point = source.slice(source.indexOf("const POINT: FormSpec"), source.indexOf("const TALK: FormSpec"))
  const take = (text, pattern, name) => {
    const hit = text.match(pattern)
    if (!hit) throw new Error(`avatar-gallery: ${name} is no longer in src/core/avatar.ts; update sourceConstants()`)
    return hit.slice(1).map(Number)
  }
  const [angle] = take(point, /angle:\s*(-?[\d.]+)/, "POINT.angle")
  const [scale] = take(point, /scale:\s*([\d.]+)/, "POINT.scale")
  const [eyeX, eyeY] = take(point, /eye:\s*V\((-?[\d.]+),\s*(-?[\d.]+)\)/, "POINT.eye")
  const [hotX, hotY] = take(point, /hot:\s*V\((-?[\d.]+),\s*(-?[\d.]+)\)/, "POINT.hot")
  const [restX, restY] = take(point, /rest:\s*V\((-?[\d.]+),\s*(-?[\d.]+)\)/, "POINT.rest")
  const [eyeRx] = take(source, /const EYE_RX = ([\d.]+)/, "EYE_RX")
  const [eyeRy] = take(source, /const EYE_RY = ([\d.]+)/, "EYE_RY")
  return { angle, scale, eyeX, eyeY, hotX, hotY, restX, restY, eyeRx, eyeRy }
}

// ─────────────────────────────────────────────────────── page parts ───────

const esc = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const r1 = (v) => Math.round(v * 10) / 10

/** A section: number and title, a one-sentence summary, then at most one specimen and the rows. */
function section(index, title, summary, rows, specimen = "", extra = "") {
  const number = String(index + 1).padStart(2, "0")
  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
  return `<section id="${id}" data-section="${esc(title)}"${extra}>
<h2><span class="num">${number}</span>${esc(title)}</h2>
<p class="sum">${esc(summary)}</p>
${specimen ? `<div class="spec">${specimen}</div>` : ""}
<div class="rows">${rows.map(row).join("")}</div>
</section>`
}

/** One row: a label and one or two sentences. `html` is trusted markup for text that needs code spans. */
function row(item) {
  const attrs = item.attrs ? " " + item.attrs : ""
  return `<div class="row"${attrs}><div class="label">${item.labelHtml ?? esc(item.label)}</div><div class="text">${item.html ?? esc(item.text)}</div></div>`
}

const code = (text) => `<code>${esc(text)}</code>`

// A name in backticks (an emotion, a form) reads as code, so a lower-case name is not a typo.
const named = (text) => esc(text).replace(/`([^`]+)`/g, "<code>$1</code>")

/** Labeled fields in one row: `[label, sentence]`, with the labels in the row's ink. */
const fields = (list) => list.map(([label, text]) => (label ? `<span class="k">${label}:</span> ${named(text)}` : named(text))).join(" ")

function header(kind, title, lede, date) {
  return `<header>
<p class="eyebrow">${esc(kind)} · Dezzi · ${esc(date)}</p>
<h1>${esc(title)}</h1>
<p class="lede">${esc(lede)}</p>
</header>`
}

/** The sticky accent color switch: a radio group of the eight swatches. */
function accentSwitch(ACCENT_COLORS) {
  const swatches = ACCENT_COLORS.map(
    (accent, i) =>
      `<label class="swatch"><input type="radio" name="accent" value="${accent.id}"${i === 0 ? " checked" : ""}><span class="dot" style="background:${accent.hex}"></span><span class="sr">${esc(accent.name)}</span></label>`,
  ).join("")
  return `<div class="switch" role="radiogroup" aria-label="Accent color"><span class="switch-label">Accent color</span><span class="swatches">${swatches}</span><output class="switch-name" aria-hidden="true">${esc(ACCENT_COLORS[0].name)}</output></div>`
}

function figure(inner, caption, attrs = "") {
  return `<figure${attrs ? " " + attrs : ""}>${inner}${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>`
}

const CSS = `
:root{color-scheme:dark;--bg:#0b0b0d;--fg:#f5f5f7;--fg2:#a1a1a6;--fg3:#6e6e73;--line:rgba(255,255,255,.12)}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;-webkit-text-size-adjust:100%}
body{margin:0}
main{max-width:1040px;margin:0 auto;padding:0 32px 96px}
header{padding:56px 0 40px}
.eyebrow{margin:0 0 12px;color:var(--fg2);font-size:14px}
h1{margin:0;font-size:48px;line-height:1.08;letter-spacing:-.025em;font-weight:700;max-width:22ch;text-wrap:balance}
.lede{margin:16px 0 0;color:var(--fg2);font-size:17px;max-width:62ch}
section{padding:56px 0 0}
h2{margin:0;font-size:28px;line-height:1.2;letter-spacing:-.015em;font-weight:650;display:flex;gap:16px;align-items:baseline}
.num{color:var(--fg3);font-variant-numeric:tabular-nums;font-weight:500;font-size:17px;min-width:2ch}
.sum{margin:8px 0 0;color:var(--fg2);font-size:17px;max-width:62ch}
.spec{margin:24px 0 8px;display:flex;flex-wrap:wrap;gap:24px 32px;align-items:flex-end;min-width:0}
.rows{margin-top:16px}
.row{display:grid;grid-template-columns:200px minmax(0,1fr);gap:24px;padding:12px 0;border-top:1px solid var(--line)}
.label{color:var(--fg);font-weight:600;overflow-wrap:anywhere}
.text{color:var(--fg2);max-width:62ch;overflow-wrap:break-word}
code{font:14px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--fg);white-space:nowrap}
.k{color:var(--fg)}
figure{margin:0;display:flex;flex-direction:column;align-items:flex-start;gap:8px;min-width:0}
figcaption{color:var(--fg2);font-size:14px;font-variant-numeric:tabular-nums}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.switch{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:12px 32px;background:rgba(11,11,13,.94);border-bottom:1px solid var(--line)}
.switch-label{font-size:14px;color:var(--fg2)}
.swatches{display:flex;gap:4px}
.swatch{position:relative;display:grid;place-items:center;width:32px;height:32px;cursor:pointer}
.swatch input{position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:pointer}
.dot{width:20px;height:20px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(255,255,255,.18)}
.swatch input:checked+.dot{box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--fg)}
.swatch input:focus-visible+.dot{outline:2px solid var(--fg);outline-offset:6px}
.switch-name{font-size:14px;color:var(--fg)}
button{font:inherit;font-size:14px;color:var(--fg);background:transparent;border:1px solid rgba(255,255,255,.28);border-radius:8px;padding:4px 12px;cursor:pointer}
button:hover{border-color:rgba(255,255,255,.5)}
:focus-visible{outline:2px solid var(--fg);outline-offset:2px}
.light{background:#f5f5f7;color:#1d1d1f}
.light figcaption{color:#515154}
.pad{padding:16px}
.av{display:block;padding-top:12px}
.band{display:flex;flex-wrap:wrap;gap:16px 24px;align-items:flex-end;padding:16px;width:100%}
.band.dark{padding-left:0}
.stack{display:flex;flex-direction:column;width:100%}
@media (max-width:640px){
  main{padding:0 16px 64px}
  .switch{padding:8px 16px}
  h1{font-size:36px}
  .row{grid-template-columns:minmax(0,1fr);gap:4px}
}
@media (prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}
`

/** The page shell both pages share. */
function page({ title, head, body, script, avatar, decls, accents, extraCss = "" }) {
  return `<!doctype html>
<html lang="en" style="${decls.indigo}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}${extraCss}${avatar.avatarCss()}</style>
</head>
<body>
${accentSwitch(accents)}
<main>
${head}
${body}
</main>
<script>${avatar.avatarClientJs()}</script>
<script>
(function(){
var DECL=${JSON.stringify(decls)},NAMES=${JSON.stringify(Object.fromEntries(accents.map((a) => [a.id, a.name])))};
var root=document.documentElement;
function accent(id){
  root.setAttribute("style",DECL[id]);
  if(id==="indigo")root.removeAttribute("data-de-accent");else root.setAttribute("data-de-accent",id);
  var out=document.querySelector(".switch-name");if(out)out.textContent=NAMES[id];
  document.dispatchEvent(new CustomEvent("gallery:accent",{detail:id}));
}
document.querySelectorAll('.switch input').forEach(function(input){input.addEventListener("change",function(){if(input.checked)accent(input.value)})});
})();
${script}
</script>
</body>
</html>
`
}

// ────────────────────────────────────────────────── the design system ─────

function systemPage(m, date) {
  const { avatarSvg, avatarCoatSprite, avatarCursor, avatarGlyph, avatarHotSpot, ACCENT_COLORS, AVATAR_TONES, AVATAR_ONE_SHOT, accentRamp, avatarToneDeclarations } = m
  let serial = 0
  // Each live drawing gets its own id, so a `<use>` can repeat it without a second copy of its coat.
  const live = (options) => {
    const id = options.id ?? `s${++serial}`
    return avatarSvg({ ...options, id }).replace("<svg ", `<svg id="${id}" `)
  }
  const use = (id, size) => `<svg class="de-clone" width="${size}" height="${size}" style="overflow:visible" aria-hidden="true"><use href="#${id}" width="${size}" height="${size}"/></svg>`
  const decls = Object.fromEntries(ACCENT_COLORS.map((a) => [a.id, avatarToneDeclarations(a.hex)]))

  // 01 Character
  const s1 = `<div class="band dark" id="character-spec">
${figure(`<span class="av">${live({ form: "point", size: 160, id: "c-point", label: "The avatar, point form", className: "follow" }).replace("<svg ", "<svg data-blink ")}</span>`, "point")}
${figure(`<span class="av">${live({ form: "talk", size: 160, id: "c-talk", label: "The avatar, talk form", className: "follow" }).replace("<svg ", "<svg data-blink ")}</span>`, "talk")}
</div>`
  const r1rows = [
    { label: "What it is", text: "The avatar is Dezzi's pointer as one small furry creature in the accent color. It looks at the thing that it points at." },
    { label: "point", text: "The point form selects and moves, and it is the logo. Its tip points up and to the left, and its hot spot is the tip." },
    { label: "talk", text: "The talk form takes a note. It is a speech bubble with a short tail down and to the left, and its hot spot is the end of the tail. Its eye line is level, because it faces you and listens." },
    { label: "Anatomy", text: "The avatar has a fur body, two eyes and fur lids, with tufts of its own coat over each brow and cheek. It has no mouth, no limbs, no drawn brows and no text." },
    { label: "Feeling", text: "The eyes show the feeling first. The body adds one move at most." },
    { label: "On this page", text: "Move the pointer over the two avatars above. The pupils follow the pointer. Click to see the press emotion." },
  ]

  // 02 Levels of detail: one drawing per size; the light band repeats them with <use>.
  const SIZES = [256, 160, 96, 64, 48, 32, 28, 24, 20]
  const levelId = (form, size) => (size === 160 ? `c-${form}` : `l-${form}-${size}`)
  const levelBand = (form, light) =>
    `<div class="band${light ? " light" : " dark"}">${SIZES.map((size) => figure(`<span class="av">${light || size === 160 ? use(levelId(form, size), size) : live({ form, size, id: levelId(form, size) })}</span>`, `${size}`)).join("")}</div>`
  const s2 = `<div class="stack">${levelBand("point", false)}${levelBand("talk", false)}${levelBand("point", true)}${levelBand("talk", true)}</div>`
  const r2rows = [
    { label: "hero", text: "256px and up. Thousands of separate fine hairs in soft micro-clumps, needle guard hairs, a faint crown sheen and backlit wisps on the rim, and the full eye: a layered iris with striations, a caustic, three glints, a feathered lash and lid shadows. Use it for the app icon." },
    { label: "standard", text: "40px to 255px. The same fine hair, fewer of it, each about a pixel wide, the same eye, and a soft shadow around each eye. Use it for the launch and offline sheets at 92px, on this page, on the start screen, and in empty and waiting states." },
    { label: "small", text: "20px to 39px. Soft fine tufts that follow the coat's flow, and larger eyes in proportion: a near-solid iris, bigger glints and a tight rim around each eye, so the eyes stay readable. Use it for the note composer, the launcher and the accent color setting." },
    { label: "glyph", text: "12px to 19px. One silhouette in currentColor with two cut-out eyes and no coat. Use it in an icon slot. Section 07 shows it." },
    { label: "cursor", text: "A 32px image with a dark hairline and no white band. Section 07 shows it." },
    { label: "Pick by size", html: `Pick the level by the rendered size, and do not scale a drawing outside the range of its level. ${code("avatarSvg({ size })")} picks the coat, and ${code("avatarLevel(size)")} gives the name.` },
  ]

  // 03 The eye rig
  const RIG = [
    { prop: "--av-lx", label: "Look x", min: -1, max: 1, step: 0.05, value: -0.33, unit: "" },
    { prop: "--av-ly", label: "Look y", min: -1, max: 1, step: 0.05, value: -0.59, unit: "" },
    { prop: "--av-lt", label: "Top lid", min: 0, max: 1, step: 0.05, value: 0, unit: "" },
    { prop: "--av-lt-x", label: "Lid asymmetry", min: -0.3, max: 0.3, step: 0.01, value: 0, unit: "" },
    { prop: "--av-lb", label: "Bottom lid", min: 0, max: 0.5, step: 0.05, value: 0, unit: "" },
    { prop: "--av-tilt", label: "Lid tilt", min: -20, max: 20, step: 1, value: 0, unit: "deg" },
    { prop: "--av-es", label: "Eye scale", min: 0.8, max: 1.2, step: 0.01, value: 1, unit: "" },
    { prop: "--av-ps", label: "Iris scale", min: 0.8, max: 1.1, step: 0.01, value: 1, unit: "" },
    { prop: "--av-pd", label: "Pupil size", min: 0.5, max: 1.3, step: 0.01, value: 1, unit: "" },
  ]
  const controls = RIG.map(
    (c) =>
      `<div class="rig-row"><label for="rig${c.prop}">${c.label}</label><input type="range" id="rig${c.prop}" data-prop="${c.prop}" data-unit="${c.unit}" min="${c.min}" max="${c.max}" step="${c.step}" value="${c.value}"><output for="rig${c.prop}">${c.value}${c.unit ? " " + c.unit : ""}</output></div>`,
  ).join("")
  const s3 = `${figure(`<span class="av">${live({ form: "point", size: 200, id: "rig-avatar", label: "The avatar with the eye rig values set by the controls" })}</span>`, "")}<div class="rig">${controls}<div class="rig-row"><span></span><button type="button" id="rig-reset">Reset</button></div></div>`
  const r3rows = [
    { label: "Look x, y", text: "From −1 to 1 each. The pupil moves inside the sclera and never leaves it. The lids follow the gaze: looking up opens them, looking down lowers them, and the eye on the side of the gaze widens a little." },
    { label: "Top lid", text: "0 is open and 1 is shut. The lid is a curved fur hood with a lash line and a soft shadow on the eye, never a straight bar." },
    { label: "Lid asymmetry", text: "Half the difference between the left and the right top lid. Every pose sets the two eyes a little apart, so the face never looks mechanical." },
    { label: "Bottom lid", text: "0 is open; 0.5 pushes the cheek up into the eye, as a real smile does." },
    { label: "Lid tilt", text: "In degrees. A positive value lowers the inner corners, for focus. A negative value lowers the outer corners, for worry." },
    { label: "Eye scale", text: "From 0.8 to 1.2. It scales the whole eye; the brow fur moves up as the eye grows." },
    { label: "Iris and pupil", text: "Iris scale sizes the colored ring. Pupil size dilates or contracts the ink pupil inside it, so a surprise shows pinpoint pupils and attention shows big ones. The glints sit on the cornea and keep their size." },
    { label: "Closed eye", text: "A closed eye is the lid's fur and one tapered ink crease: a smiling crescent for happy, a falling one for sleep, a pinch for press (one chevron line below 40px). The white, the iris, the lid's edges and the socket go while the eye is closed; the brow and cheek fur stay." },
    { label: "Properties", html: `Each value is shared plus a signed half-difference: ${code("--av-lt")} and ${code("--av-lt-x")} give ${code("--av-lt-l")} and ${code("--av-lt-r")}, and the same holds for ${code("--av-lb")}, ${code("--av-tilt")} and ${code("--av-es")}. The others are ${code("--av-lx")}, ${code("--av-ly")}, ${code("--av-ps")}, ${code("--av-pd")}, ${code("--av-conv")}, ${code("--av-glint")}, ${code("--av-gs")} and ${code("--av-gf")}. ${code("avatarCss()")} sets them for each emotion, and the controls above set them on this avatar.` },
  ]

  // 04 Emotions
  const emotions = Object.keys(EMOTIONS)
  const s4 = `<div class="emotions">${emotions
    .map((e) => {
      const loop = e === "idle" || e === "think" || e === "sleep"
      // The sixteen cards share one coat per form (avatarCoatSprite); each keeps its own face and motion.
      const pair = ["point", "talk"].map((form) => `<span class="av em-av">${live({ form, size: 112, emotion: e, coatRef: `coat-${form}-112` }).replace("<svg ", e === "idle" ? "<svg data-blink " : "<svg ")}</span>`).join("")
      return `<figure class="em" data-emotion-card="${e}" data-still><div class="em-pair">${pair}</div><figcaption><span class="em-name">${e}</span><button type="button" data-play="${e}"${loop ? ' data-loop=""' : ""}>Play ${e}</button></figcaption></figure>`
    })
    .join("")}</div>`
  const r4rows = emotions.map((e) => {
    const x = EMOTIONS[e]
    return { labelHtml: code(e), attrs: `data-emotion-row="${e}"`, html: fields([["", x.means], ["Eyes", x.eyes], ["Body", x.body], ["Time", x.time], ["Loop", x.loop]]) }
  })

  // 05 Interactions
  const strip = [
    [use("c-point", 160), "point 160"],
    [use("l-point-96", 96), "point 96"],
    [`${live({ form: "point", size: 40 })}`, "point 40"],
    [use("l-point-28", 28), "point 28"],
    [`${live({ form: "talk", size: 40 })}`, "talk 40"],
    [`${live({ form: "talk", size: 36 })}`, "talk 36"],
  ]
  const s5 = `<div class="band dark">${strip.map(([svg, caption]) => figure(`<span class="av">${svg}</span>`, caption)).join("")}</div>`
  const r5rows = MOMENTS.map((moment, i) => ({
    labelHtml: `${i + 1}. ${esc(moment.name)}`,
    attrs: `data-moment="${esc(moment.name)}"`,
    html: fields([["", moment.surface], ["Trigger", moment.trigger], ["Form", moment.form], ["Emotions", moment.flow], ["Reduced motion", moment.reduced]]),
  }))
  r5rows.push({ label: "Not a moment", text: "Rows of data, toasts, the tab strip of the desk, status words and the Notes toolbar button. The avatar does not appear there." })

  // 06 Motion rules
  const r6rows = [
    { label: "1. React, do not perform", text: "Move only for a cause that the person can name: a press, a save, a send, a wait, a failure or a launch. The idle life (the blink, a slow float and the hair sway behind it) is the one exception, and only where section 05 allows it." },
    { label: "2. Eyes first", text: "Change the eyes in the first 100ms. Let the body follow with one move at most." },
    { label: "3. Keep it short", text: "Keep a reaction to 250ms or less, a one-shot move to 600ms or less, and the launch to 1.6s or less. Run a loop only during a real wait, and stop it when the wait ends." },
    { label: "4. Use the motion tokens", text: "Take every duration and easing from the editor's motion tokens: hover 150ms, exit 150ms, reveal 250ms, resize 320ms. Use easeSpring only for a direct-manipulation payoff. Write the reason next to any other value." },
    { label: "5. Stay out of the way", text: "Do not move on a keyboard action or a frequent action: typing, arrow nudges, scrubs, hover over rows. Do not move or cover data. Do not delay a save, a send or a tool switch: the action finishes first, and the avatar follows." },
    { label: "6. Reduced motion", text: "When reduced motion is on, show the still frame of the new emotion at once. Remove travel, squash, hop, puff, shake, breathe, loops, the float, the hair sway and the idle blink. Show the launch as the still avatar, with no greeting, no hold and no fade." },
    { label: "7. Clean up", text: "Animate transform and opacity only. Leave no node and no timer after a state ends or a surface closes. A loop pauses while the avatar is off screen or the page is hidden." },
  ]

  // 07 Cursor and glyph. Cursor images hold literal tones, so each accent gets its own four, as custom properties.
  const FRAMES = [
    ["point", false, "point"],
    ["point", true, "point-press"],
    ["talk", false, "talk"],
    ["talk", true, "talk-press"],
  ]
  const cursorVars = ACCENT_COLORS.map((a) => {
    const body = FRAMES.map(([form, pressed, name]) => `--cur-${name}:url("${avatarCursor(form, pressed, a.hex).url}")`).join(";")
    return a.id === "indigo" ? `:root{${body}}` : `:root[data-de-accent="${a.id}"]{${body}}`
  }).join("\n")
  const spots = Object.fromEntries(FRAMES.map(([form, pressed, name]) => [name, avatarCursor(form, pressed, ACCENT_COLORS[0].hex)]))
  const GROUNDS = [
    ["White", "#ffffff"],
    ["Near-black", "#111113"],
    ["Mid grey", "#8e8e93"],
    ["Accent", "var(--de-av-k400)"],
  ]
  const frameCell = (name, k) => {
    const spot = spots[name]
    const box = 32 * k
    return `<span class="cur" style="width:${box}px;height:${box}px;background-image:var(--cur-${name})">${k > 1 ? `<i class="hot" style="left:${spot.x * k}px;top:${spot.y * k}px"></i>` : ""}</span>`
  }
  const cursorSpec = GROUNDS.map(
    ([name, color]) =>
      `<div class="ground" style="background:${color}" data-ground="${name}"><span class="ground-name">${name}</span><span class="frames">${FRAMES.map(([, , n]) => frameCell(n, 1)).join("")}</span><span class="frames big">${FRAMES.map(([form, , n]) => `<span class="cur-try" data-cursor="${form}">${frameCell(n, 4)}</span>`).join("")}</span></div>`,
  ).join("")
  const glyph = avatarGlyph("point")
  const glyphSvg = (weight, shut, size) => {
    const eyes = shut ? glyph.shut : glyph.eyes
    const inner =
      weight === "filled"
        ? `<path fill="currentColor" fill-rule="evenodd" d="${glyph.body}${eyes.join("")}"/>`
        : `<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" d="${glyph.body}"/><path fill="currentColor" d="${eyes.join("")}"/>`
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${inner}</svg>`
  }
  const glyphBand = (light) =>
    `<div class="band${light ? " light" : " dark"}">${[
      ["outline", false, "outline"],
      ["outline", true, "outline, blink"],
      ["filled", false, "filled"],
      ["filled", true, "filled, blink"],
    ]
      .map(([weight, shut, caption]) => figure(`<span class="glyphs">${[16, 24, 48].map((s) => glyphSvg(weight, shut, s)).join("")}</span>`, caption))
      .join("")}</div>`
  const s7 = `<div class="stack"><div class="grounds">${cursorSpec}</div>${glyphBand(false)}${glyphBand(true)}</div>`
  const r7rows = [
    { label: "Frames", html: `Four frames: ${code("point")}, ${code("point-press")}, ${code("talk")} and ${code("talk-press")}. Each row above shows them at 1x and enlarged 4x. ${code("avatarCursor(form, pressed, hex)")} draws them.` },
    { label: "When each shows", text: "point shows over the app page in Inspect while the editor owns input. talk shows in Notes mode. A press frame shows while a pointer button is down, also during a drawing." },
    { label: "Hot spots", html: `The point frames point with the tip, at x ${spots.point.x} and y ${spots.point.y}. The talk frames point with the end of the tail, at x ${spots.talk.x} and y ${spots.talk.y}. The dot on each enlarged frame marks the hot spot.` },
    { label: "32px limit", text: "A cursor image is 32 CSS px. Browsers show an image of that size everywhere, also at the edges of the viewport. A larger image does not show everywhere." },
    { label: "The edge", text: "Each frame has a dark hairline around the silhouette and no white band. The hairline keeps the cursor readable on its own accent color. On white, black and grey the coat is sufficient. Only the cursor has an edge." },
    { label: "Try it", text: "Move the pointer over an enlarged frame. The page uses that frame as the cursor, and a press shows the press frame." },
    { label: "Glyph", html: `The glyph is the point silhouette in ${code("currentColor")} on the 24 viewBox, at the icon sizes. The outline weight is for off and the filled weight is for on. Its eyes are separate cut-out shapes, so they can blink. ${code("avatarGlyph(form)")} draws it.` },
    { label: "Glyph middle", text: "The optical middle of the glyph is on the middle of the 24 viewBox, in both weights. The bounding box is not centered: a wedge that is centered by its bounding box looks too far up and to the left." },
    { label: "Glyph motion", text: "The glyph has no emotions. On hover it blinks once and leans toward its tip. It does not move on keyboard focus or with reduced motion." },
  ]

  // 08 Color
  const ramps = Object.fromEntries(ACCENT_COLORS.map((a) => [a.id, accentRamp(a.hex)]))
  const tones = AVATAR_TONES.map((tone) => `<span class="tone"><span class="chip" style="background:var(--de-av-${tone})"></span><span class="tone-name">${tone}</span><span class="tone-hex" data-tone="${tone}">${ramps.indigo[tone]}</span></span>`).join("")
  const s8 = `<div class="stack">${figure(`<span class="av">${use("c-point", 160)}</span>`, "")}<div class="tones">${tones}</div></div>`
  const r8rows = [
    { label: "Body", text: "An undercoat that shades from k300 at the lit top left to k800 at the rim, under fine hair from k800 to k200 that takes its tone from a light above and to the left. Hair between two micro-clumps sits a rung darker." },
    { label: "Shade", text: "k800 to k600 hair lies away from the light, in the fold above the notch and around the eyes, over dark under-fuzz among the roots." },
    { label: "Highlight", text: "A faint sheen of k300 to k100 hairs lies on the lit crown, and backlit wisps lie on the rim, k100 to k400, never lighter than k100. k100 and k50 appear only in faint hairlines. The lower right rim of a light accent stays k500 or darker, so it holds its outline on a light ground." },
    { label: "Lids", text: "The lids are coat fur: dense rows laid the way the coat lies, lit as the coat is lit, stopping short of the lid's edge under a whisper-fine fringe, in a feathered mask, with a feathered lash crescent over the fur and a velvety shadow on the eye. A blink lowers the top lid to meet the lower lid, which rises, so the lash shows as a closed-eye line. A closed eye melts into the coat, and the lash goes with the white. A raised lower lid arches into a smile." },
    { label: "Socket", text: "A soft k900 shadow lies around each eye, tighter below 40px so a white eye reads on a light accent. It goes while the eye is closed." },
    { label: "Eye", text: "The iris is the accent: k700 to k400 with a k900 ring and a light caustic at the lower right. The pupil and the closed-eye crease are ink. The sclera is white with a tint of the ramp at its rim, and the glints are white. The tile glow of the app icon is k400." },
    { label: "No hue in a drawing", html: `Take every color from ${code("accentRamp(hex)")}. A live avatar reads ${code("--de-av-k50")} to ${code("--de-av-k900")} and ${code("--de-av-ink")} from an ancestor, set by ${code("avatarToneDeclarations(hex)")}. A file with no stylesheet gets the same ramp as literals through the ${code("tones")} option.` },
  ]

  // 09 Use it right
  const r9rows = [
    { label: "Do", text: "Show the avatar only at the eleven moments of section 05. Propose a new moment to the design lead before you build it." },
    { label: "Do", text: "Use the size that the moment names, and let the module pick the level." },
    { label: "Do", text: "Play a one-shot emotion after the action is done. Set a loop only while a real wait lasts." },
    { label: "Do not", text: "Do not show the avatar in rows of data, in toasts, in the tab strip or next to a status word." },
    { label: "Do not", text: "Do not draw a mouth, a limb, a brow or an accessory. Do not give an emotion its own artwork." },
    { label: "Do not", text: "Do not use the talk form as the logo." },
    { label: "Do not", text: "Do not run a loop without a wait. Do not start the idle life (data-blink) in the toolbar, the cursor, the tab strip or a row." },
    { label: "Do not", text: "Do not move the avatar on a keystroke or on a frequent action." },
  ]

  const sprites = ["point", "talk"].map((form) => avatarCoatSprite({ form, size: 112 }, `coat-${form}-112`)).join("")
  const body = [
    sprites,
    section(0, SYSTEM_SECTIONS[0], "The avatar is Dezzi's pointer as a small furry creature, with one form for each job.", r1rows, s1),
    section(1, SYSTEM_SECTIONS[1], "One generator draws the same coat at every size, and the rendered size picks how dense it is.", r2rows, s2),
    section(2, SYSTEM_SECTIONS[2], "Every emotion sets the same eye values, one pair per eye, and no emotion has its own artwork.", r3rows, s3),
    section(3, SYSTEM_SECTIONS[3], "The avatar has eight emotions, and each one has a still frame that reads without motion.", r4rows, s4),
    section(4, SYSTEM_SECTIONS[4], "The avatar appears only where Dezzi acts or waits for the person, at eleven moments.", r5rows, s5),
    section(5, SYSTEM_SECTIONS[5], "The avatar moves only for a cause that the person can name, and never delays an action.", r6rows),
    section(6, SYSTEM_SECTIONS[6], "The cursor and the glyph are fixed drawings of the avatar, and neither one has emotions.", r7rows, s7),
    section(7, SYSTEM_SECTIONS[7], "The avatar takes every color from the ramp of the current accent color, and no drawing holds a hue.", r8rows, s8),
    section(8, SYSTEM_SECTIONS[8], "Use the avatar where it helps the person, and keep it out of the data.", r9rows),
  ].join("\n")

  const extraCss = `
${cursorVars}
.rig{display:flex;flex-direction:column;gap:8px;min-width:0;flex:1 1 280px;max-width:420px}
.rig-row{display:grid;grid-template-columns:96px minmax(0,1fr) 64px;gap:12px;align-items:center;font-size:14px;color:var(--fg2)}
.rig-row label{color:var(--fg)}
.rig-row input{width:100%;accent-color:var(--de-av-k300)}
.rig-row output{font-variant-numeric:tabular-nums;color:var(--fg)}
.emotions{display:grid;grid-template-columns:repeat(auto-fill,minmax(272px,1fr));gap:24px 32px;width:100%}
.em-pair{display:flex;gap:8px}
.em-av{padding:14px}
.em figcaption{display:flex;align-items:center;gap:12px}
.em-name{color:var(--fg);font-weight:600;min-width:48px}
[data-still] .de-avatar *{animation:none!important}
.grounds{display:flex;flex-direction:column;width:100%}
.ground{display:flex;flex-wrap:wrap;align-items:center;gap:12px 24px;padding:16px}
.ground-name{width:96px;font-size:14px;color:#1d1d1f;mix-blend-mode:normal}
.ground[data-ground="Near-black"] .ground-name,.ground[data-ground="Accent"] .ground-name{color:#f5f5f7}
.frames{display:flex;flex-wrap:wrap;gap:12px}
.cur{position:relative;display:block;background-size:100% 100%;background-repeat:no-repeat}
.hot{position:absolute;width:7px;height:7px;margin:-3.5px 0 0 -3.5px;border-radius:50%;background:#ff2d55;box-shadow:0 0 0 1.5px #fff,0 0 0 2.5px #111}
.glyphs{display:flex;align-items:flex-end;gap:16px;color:inherit}
.tones{display:flex;flex-wrap:wrap;gap:12px}
.tone{display:flex;flex-direction:column;gap:4px;width:76px;font-size:13px}
.chip{height:40px;border-radius:4px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12)}
.tone-name{color:var(--fg)}
.tone-hex{color:var(--fg2);font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
`

  const script = `
(function(){
var A=window.deAvatar,ONE=${JSON.stringify(AVATAR_ONE_SHOT)},RAMPS=${JSON.stringify(ramps)};
// 01: the pupils follow the pointer over the specimen; a click shows press.
var spec=document.getElementById("character-spec"),follow=[].slice.call(document.querySelectorAll("svg.follow"));
follow.forEach(function(n){A.set(n,"idle")});
spec.addEventListener("pointermove",function(e){follow.forEach(function(n){A.look(n,e.clientX,e.clientY)})});
spec.addEventListener("pointerleave",function(){follow.forEach(function(n){A.set(n,"idle")})});
spec.addEventListener("click",function(){follow.forEach(function(n){A.play(n,"press")})});
// 03: each control sets the property the stylesheet reads.
var rig=document.getElementById("rig-avatar"),inputs=[].slice.call(document.querySelectorAll(".rig input"));
function apply(input){var v=input.value,u=input.dataset.unit;rig.style.setProperty(input.dataset.prop,v+u);input.nextElementSibling.textContent=v+(u?" "+u:"")}
inputs.forEach(function(input){input.addEventListener("input",function(){apply(input)});apply(input)});
document.getElementById("rig-reset").addEventListener("click",function(){inputs.forEach(function(input){input.value=input.defaultValue;apply(input)})});
// 04: every card rests on its still frame; a press plays the emotion, a loop runs until a second press.
var active=null;
function avatars(card){return [].slice.call(card.querySelectorAll("svg.de-avatar"))}
function stop(){if(!active)return;var card=active;active=null;card.setAttribute("data-still","");var b=card.querySelector("button");b.textContent="Play "+b.dataset.play;}
function lookAway(card){avatars(card).forEach(function(n){var b=n.getBoundingClientRect();A.look(n,b.right+b.width,b.top+b.height/2)})}
document.querySelectorAll(".em").forEach(function(card){
  var e=card.dataset.emotionCard;
  if(e==="look")lookAway(card);else avatars(card).forEach(function(n){A.set(n,e)});
});
document.addEventListener("click",function(ev){
  var b=ev.target.closest("button[data-play]");if(!b)return;
  var card=b.closest(".em"),e=b.dataset.play,list=avatars(card);
  if(b.hasAttribute("data-loop")){
    if(active===card){stop();return}
    stop();active=card;card.removeAttribute("data-still");b.textContent="Stop "+e;return;
  }
  stop();
  clearTimeout(card.__t);
  if(e==="look"){var r=b.getBoundingClientRect();list.forEach(function(n){A.look(n,r.left+r.width/2,r.top+r.height/2)});card.__t=setTimeout(function(){lookAway(card)},900);return}
  if(e==="press"){list.forEach(function(n){A.set(n,"idle")});card.__t=setTimeout(function(){list.forEach(function(n){A.set(n,"press")})},320);return}
  // A one-shot's keyframes start again when the still frame lets go of them.
  card.setAttribute("data-still","");void card.offsetWidth;card.removeAttribute("data-still");
  card.__t=setTimeout(function(){card.setAttribute("data-still","")},ONE[e]||600);
});
// 07: an enlarged frame is the cursor while the pointer is over it.
document.querySelectorAll(".cur-try").forEach(function(cell){
  var form=cell.dataset.cursor,spots={point:"${spots.point.x} ${spots.point.y}",talk:"${spots.talk.x} ${spots.talk.y}"};
  function set(pressed){var v=getComputedStyle(document.documentElement).getPropertyValue("--cur-"+form+(pressed?"-press":"")).trim();cell.style.cursor=v+" "+spots[form]+", auto"}
  cell.addEventListener("pointerenter",function(){set(false)});
  cell.addEventListener("pointerdown",function(){set(true)});
  cell.addEventListener("pointerup",function(){set(false)});
});
// 08: the hex values follow the accent color.
document.addEventListener("gallery:accent",function(ev){var ramp=RAMPS[ev.detail];document.querySelectorAll("[data-tone]").forEach(function(n){n.textContent=ramp[n.dataset.tone]})});
})();
`
  return page({
    title: "Avatar design system",
    head: header("Design system", "The avatar is one pointer creature with two forms and eight emotions", "This page shows how Dezzi draws, moves and colors the avatar. Every avatar on it is the live drawing from src/core/avatar.ts.", date),
    body,
    script,
    avatar: m,
    decls,
    accents: ACCENT_COLORS,
    extraCss,
  })
}

// ──────────────────────────────────────────────────── the brand guide ─────

function brandPage(m, date) {
  const { avatarSvg, avatarCoatSprite, avatarView, avatarHotSpot, ACCENT_COLORS, avatarToneDeclarations } = m
  const k = sourceConstants()
  let serial = 0
  const live = (options) => {
    const id = options.id ?? `b${++serial}`
    return avatarSvg({ ...options, id }).replace("<svg ", `<svg id="${id}" `)
  }
  const use = (id, size, style = "") => `<svg class="de-clone" width="${size}" height="${size}" style="overflow:visible${style ? ";" + style : ""}" aria-hidden="true"><use href="#${id}" width="${size}" height="${size}"/></svg>`
  const decls = Object.fromEntries(ACCENT_COLORS.map((a) => [a.id, avatarToneDeclarations(a.hex)]))
  const tile = (inner, size) => `<span class="tile" style="width:${size}px;height:${size}px;border-radius:${r1(size * 0.2237)}px">${inner}</span>`

  // The construction, in the tile's own units. The hot spot comes from the module at a tenth of a unit.
  const view = avatarView("point")
  const fine = 10
  const hotFine = avatarHotSpot("point", Math.round(view.size * fine), view)
  const hot = { x: view.x + hotFine.x / fine, y: view.y + hotFine.y / fine }
  const rad = (k.angle * Math.PI) / 180
  const rot = (p) => ({ x: p.x * Math.cos(rad) - p.y * Math.sin(rad), y: p.x * Math.sin(rad) + p.y * Math.cos(rad) })
  const local = (q) => {
    const v = rot({ x: q.x * k.scale, y: q.y * k.scale })
    return v
  }
  // The body's center on the tile: the hot spot less its offset in the form's frame.
  const hotOffset = local({ x: k.hotX, y: k.hotY })
  const center = { x: hot.x - hotOffset.x, y: hot.y - hotOffset.y }
  const at = (q) => {
    const v = local(q)
    return { x: center.x + v.x, y: center.y + v.y }
  }
  const eyeL = at({ x: -k.eyeX, y: k.eyeY })
  const eyeR = at({ x: k.eyeX, y: k.eyeY })
  const axisEnd = at({ x: 0, y: 330 })
  const lineL = at({ x: -k.eyeX - 160, y: k.eyeY })
  const lineR = at({ x: k.eyeX + 160, y: k.eyeY })
  // The optical middle is the middle of the view, and the text below says it
  // is where the eye line crosses the axis: fail when the two part.
  const middle = { x: view.x + view.size / 2, y: view.y + view.size / 2 }
  const crossing = at({ x: 0, y: k.eyeY })
  if (Math.hypot(middle.x - crossing.x, middle.y - crossing.y) > 1) throw new Error("avatar-gallery: POINT.middle is no longer where the eye line crosses the axis; update the Optical middle row")
  const eyeW = 2 * k.eyeRx * k.scale
  const eyeH = 2 * k.eyeRy * k.scale
  const extent = view.size - 100 // avatarView adds 50 units of room on each side
  const S = 320
  const u = view.size / S // tile units per CSS pixel
  const vert = { x: hot.x, y: hot.y + 260 }
  const arcR = 150
  const arcEnd = { x: hot.x + arcR * Math.sin(-rad), y: hot.y + arcR * Math.cos(rad) }
  const label = { x: hot.x + 60, y: hot.y + arcR + 60 }
  const L = (a, b, cls = "") => `<line class="${cls}" x1="${r1(a.x)}" y1="${r1(a.y)}" x2="${r1(b.x)}" y2="${r1(b.y)}"/>`
  const overlay = `<svg class="construct" viewBox="${r1(view.x)} ${r1(view.y)} ${r1(view.size)} ${r1(view.size)}" width="${S}" height="${S}" aria-hidden="true">
${L(hot, axisEnd)}
${L(hot, vert, "ref")}
<path d="M${r1(hot.x)} ${r1(hot.y + arcR)}A${arcR} ${arcR} 0 0 0 ${r1(arcEnd.x)} ${r1(arcEnd.y)}" fill="none"/>
${L(lineL, lineR)}
${[eyeL, eyeR].map((e) => `<ellipse cx="${r1(e.x)}" cy="${r1(e.y)}" rx="${r1(k.eyeRx * k.scale)}" ry="${r1(k.eyeRy * k.scale)}" transform="rotate(${k.angle} ${r1(e.x)} ${r1(e.y)})" fill="none"/>`).join("")}
<circle cx="${r1(middle.x)}" cy="${r1(middle.y)}" r="${r1(9 * u)}" class="mid"/>
<circle cx="${r1(hot.x)}" cy="${r1(hot.y)}" r="${r1(5 * u)}" class="hot"/>
<text x="${r1(label.x)}" y="${r1(label.y)}" font-size="${r1(13 * u)}">${k.angle}°</text>
</svg>`

  // 01 The mark
  // Every hero-level point drawing on this page shares one coat: the app icon, the construction and the eight accent tiles.
  const HERO_COAT = "coat-point-hero"
  const s1 = `${figure(tile(live({ tile: true, size: 256, id: "mark-tile", label: "The Dezzi app icon", coatRef: HERO_COAT }), 256), "App icon, 256px")}
${figure(`<span class="av">${live({ form: "point", size: 160, id: "mark-bare", label: "The avatar without the tile" })}</span>`, "The bare avatar, 160px")}`
  const r1rows = [
    { label: "App icon", html: `The app icon is the point form of the avatar at the hero level on a dark tile: ${code("avatarSvg({ tile: true })")}. The animal and its floor shadow sit optically balanced in the squircle (${code("POINT.tileSeat")}). macOS rounds the corners. On this page the corner radius is 22.37% of the side.` },
    { label: "Bare avatar", text: "The tab icon uses the avatar without the tile. The coat is drawn for the size, and the colors follow the accent color." },
  ]

  // 02 Meaning
  const r2rows = [
    { label: "What it stands for", text: "Dezzi's pointer is alive. It looks at the thing that it points at. It helps and does not perform." },
    { label: "Manner", text: "In the product the avatar is curious, attentive and quiet. It reacts to what the person does and stays out of the way of the work." },
  ]

  // 03 Construction
  const s3 = figure(`<span class="construct-wrap" style="width:${S}px;height:${S}px">${live({ form: "point", size: S, id: "construct-avatar", coatRef: HERO_COAT })}${overlay}</span>`, "Axis, lean, eye line, optical middle and hot spot, at 320px")
  const r3rows = [
    { label: "Silhouette", text: "A pointer: the tip up and to the left, two round feet at the back, and a round notch between the feet." },
    { label: "Lean", html: `The body leans ${Math.abs(k.angle)} degrees to the left of upright (${code(`POINT.angle = ${k.angle}`)} in src/core/avatar.ts). The solid line is the axis, and the thin line is upright.` },
    { label: "Eye line", html: `The eye line is square to the axis, so it leans with the body. The eyes sit ${k.eyeX * 2} units apart on it, ${k.eyeY} units behind the center of the body (${code(`POINT.eye`)}).` },
    { label: "Optical middle", html: `The ring marks the optical middle: the point where the eye line crosses the axis (${code("POINT.middle")}). A box, a tile or a button centers this point, and not the bounding box. A wedge that is centered by its bounding box looks too far up and to the left.` },
    { label: "Eye size", html: `Each eye is ${r1(eyeW)} by ${r1(eyeH)} units on the 1024 tile (${code("EYE_RX")} ${k.eyeRx}, ${code("EYE_RY")} ${k.eyeRy}, times ${code(`POINT.scale`)} ${k.scale}). That is ${Math.round((eyeW / extent) * 100)}% and ${Math.round((eyeH / extent) * 100)}% of the body's longest side.` },
    { label: "Pupils", html: `At rest the pupils turn toward the tip (${code(`POINT.rest`)} ${k.restX}, ${k.restY}), and they turn in a little toward each other.` },
    { label: "Hot spot", html: `The dot marks the hot spot, a little past the tip (${code("POINT.hot")}). ${code("avatarHotSpot(form, size)")} gives it in pixels for any size.` },
  ]

  // 04 Clear space
  const tileSize = 160
  const space = Math.round((eyeW / 1024) * tileSize)
  const s4 = figure(`<span class="clear" style="padding:${space}px">${tile(use("mark-tile", tileSize), tileSize)}</span>`, `Clear space: one eye width, ${space}px at a ${tileSize}px icon`)
  const r4rows = [
    { label: "Clear space", text: `Keep one eye width of empty space on every side of the icon tile. One eye width is ${r1((eyeW / 1024) * 100)}% of the side of the tile.` },
    { label: "Icon", text: "16px at least. At 16px the tab icon uses the bare avatar and not the tile." },
    { label: "Avatar in color", text: "20px at least. Below 20px, use the glyph." },
    { label: "Glyph", text: "12px at least, in currentColor." },
  ]

  // 05 Color: each tile wears its own accent, so each is its own drawing.
  const s5 = `<div class="band dark">${ACCENT_COLORS.map((a) => figure(`<span style="${decls[a.id]}">${tile(live({ tile: true, size: 88, label: `The app icon in ${a.name}`, coatRef: HERO_COAT }), 88)}</span>`, `${esc(a.name)}<br><code>${a.hex}</code>`)).join("")}</div>`
  const r5rows = [
    { label: "Accent colors", text: ACCENT_COLORS.map((a) => `${a.name} ${a.hex}`).join(", ") + "." },
    { label: "Default", text: "Indigo is the default accent color. The app icon file is drawn in Indigo." },
    { label: "Tile ground", text: "The tile is a dark gradient from #20232c to #0c1014, with a glow in the accent color and a faint sheen at the top." },
    { label: "One color", text: "The avatar is always in the current accent color. Do not show it in two accent colors at once, and do not mix tones from two ramps." },
  ]

  // 06 On backgrounds
  const BG = [
    ["Dark ground", "#0b0b0d", "#a1a1a6"],
    ["White", "#ffffff", "#515154"],
    ["Mid grey", "#8e8e93", "#1d1d1f"],
    ["Its own accent", "var(--de-av-k400)", "#f5f5f7"],
  ]
  const s6 = `<div class="grounds-row">${BG.map(([name, bg, fg]) => `<figure class="bg" style="background:${bg}"><span class="av">${use("mark-bare", 160)}</span><figcaption style="color:${fg}">${name}</figcaption></figure>`).join("")}</div>`
  const r6rows = [
    { label: "Dark, white, grey", text: "The avatar reads on a dark ground, on white and on a mid grey with no edge and no plate." },
    { label: "Its own accent", text: "On its own accent color the dark tones of the coat and the white eyes carry the shape." },
    { label: "The edge", text: "Only the cursor has an edge: a dark hairline and no white band, because a cursor must read on a page in its own accent color. Do not add an edge anywhere else." },
  ]

  // 07 The two forms
  const s7 = `${figure(`<span class="av">${use("mark-bare", 160)}</span>`, "point: the brand")}${figure(`<span class="av">${live({ form: "talk", size: 160, label: "The talk form" })}</span>`, "talk: a state of the product")}`
  const r7rows = [
    { label: "point", text: "The point form is the brand. Use it for the icon, the launch and every place that stands for Dezzi." },
    { label: "talk", text: "The talk form is a state of the product: the avatar takes a note. It never stands for the brand." },
  ]

  // 08 Name and words
  const lockSide = 64
  const s8 = figure(`<span class="lockup" style="gap:${lockSide / 4}px">${tile(use("mark-tile", lockSide), lockSide)}<span class="wordmark" style="font-size:${lockSide / 2}px">Dezzi</span></span>`, "Lockup: the gap is a quarter of the side of the icon")
  const r8rows = [
    { label: "Product name", text: "Write Dezzi as one word, with a capital D." },
    { label: "The creature", text: "The avatar has no name yet. Write \"the avatar\" in code, copy and documents." },
    { label: "Lockup", text: "When the name stands next to the icon, set it in the system UI font at weight 600. Put a gap of one quarter of the side of the icon between them." },
  ]

  // 09 Do not: CSS transforms of the real drawing where a transform can show the misuse.
  const MISUSE = [
    ["Stretched", use("misuse-src", 80, "transform:scaleX(1.45)")],
    ["Upright", use("misuse-src", 80, `transform:rotate(${-k.angle}deg)`)],
    ["Off the ramp", use("misuse-src", 80, "filter:hue-rotate(140deg) saturate(1.6)")],
    ["Outlined", use("misuse-src", 80, "filter:drop-shadow(2px 0 0 #fff) drop-shadow(-2px 0 0 #fff) drop-shadow(0 2px 0 #fff) drop-shadow(0 -2px 0 #fff)")],
  ]
  const s9 = `<div class="band dark misuse">${figure(`<span class="av">${live({ form: "point", size: 80, id: "misuse-src" })}</span>`, "Correct")}${MISUSE.map(([name, svg]) => figure(`<span class="av struck">${svg}</span>`, name)).join("")}${figure(`<span class="struck">${tile(live({ tile: true, form: "talk", size: 80 }), 80)}</span>`, "talk on the tile")}</div>`
  const r9rows = [
    { label: "Do not stretch", text: "Do not change the proportions. Scale the avatar only through the size option." },
    { label: "Do not stand it upright", text: `Do not rotate the avatar. The lean of ${Math.abs(k.angle)} degrees is part of the mark.` },
    { label: "Do not recolor", text: "Do not use a color outside the ramp, a filter or a gradient of your own. Pick another accent color." },
    { label: "Do not outline", text: "Do not add an outline or a stroke. Only the cursor has an edge." },
    { label: "Do not put talk on the tile", text: "The talk form is never the app icon." },
    { label: "Do not add a mouth or limbs", text: "The eyes carry every feeling. Do not draw a mouth, arms, legs, brows or an accessory." },
    { label: "Do not add a shadow", text: "Do not give the avatar a drop shadow of its own. Only the app icon tile has its floor shadow." },
    { label: "Do not use a busy background", text: "Do not put the avatar on a photo or a pattern. Use a flat ground." },
  ]

  // 10 Files
  const r10rows = [
    { labelHtml: code("src/core/avatar.ts"), text: "Draws every form, level, emotion, cursor frame and glyph. Every file below comes from it." },
    { labelHtml: code("tools/build-avatar.mjs"), text: "Writes the app icon and the tab icon from the module. Run it with --check to find a stale file." },
    { labelHtml: code("desktop/mac/icons/app-icon.svg"), text: "The Dock and PWA icon, in Indigo. tools/build-avatar.mjs writes it." },
    { labelHtml: code("desktop/mac/icons/*.png"), text: "icon-192.png, icon-512.png and icon-maskable-512.png. desktop/mac/make-icons.mjs renders them from app-icon.svg in a browser." },
    { labelHtml: code("runtime/favicon.svg"), text: "The tab icon: the bare avatar, drawn for 16px. tools/build-avatar.mjs writes it, and make-icons.mjs copies it to desktop/mac/icons/mark.svg." },
    { labelHtml: code("plugin/assets/icon.png"), text: "The plugin logo: a copy of icon-192.png. test/avatar-cases.mjs checks that the two files are equal." },
    { labelHtml: code("tools/avatar-gallery.mjs"), text: "Writes this page and the avatar design system page to .demos/avatar/." },
  ]

  const body = [
    avatarCoatSprite({ form: "point", tile: true, size: 256 }, HERO_COAT),
    section(0, BRAND_SECTIONS[0], "The app icon is the point form of the avatar on a dark tile.", r1rows, s1),
    section(1, BRAND_SECTIONS[1], "The mark says that Dezzi's pointer is alive and helps the person.", r2rows),
    section(2, BRAND_SECTIONS[2], `The mark is a pointer that leans ${Math.abs(k.angle)} degrees to the left, with an eye line that leans with it.`, r3rows, s3),
    section(3, BRAND_SECTIONS[3], "Keep one eye width of space around the icon, and do not show a form below its minimum size.", r4rows, s4),
    section(4, BRAND_SECTIONS[4], "The mark is always in the current accent color, and Indigo is the default.", r5rows, s5),
    section(5, BRAND_SECTIONS[5], "The avatar reads on dark, white, grey and its own accent color with no edge.", r6rows, s6),
    section(6, BRAND_SECTIONS[6], "The point form is the brand, and the talk form is only a state of the product.", r7rows, s7),
    section(7, BRAND_SECTIONS[7], "Write the product name as Dezzi, and call the creature the avatar.", r8rows, s8),
    section(8, BRAND_SECTIONS[8], "Use the drawing as the module makes it, with no change of shape, color or angle.", r9rows, s9),
    section(9, BRAND_SECTIONS[9], "One module draws every asset of the mark, and one tool writes the icon files.", r10rows),
  ].join("\n")

  const extraCss = `
.tile{display:block;overflow:hidden;flex:none}
.tile svg{display:block;width:100%;height:100%}
.construct-wrap{position:relative;display:block}
.construct-wrap>svg{position:absolute;inset:0}
.construct{overflow:visible}
.construct line,.construct path,.construct ellipse{stroke:#f5f5f7;stroke-width:1.2;vector-effect:non-scaling-stroke;opacity:.85}
.construct .ref{stroke-dasharray:4 4;opacity:.6}
.construct .hot{fill:#ff2d55;stroke:#fff;stroke-width:1.5;vector-effect:non-scaling-stroke}
.construct .mid{fill:none;stroke:#ff2d55;stroke-width:1.5;vector-effect:non-scaling-stroke}
.construct text{fill:#f5f5f7;font-family:inherit}
.clear{display:block;outline:1px dashed rgba(255,255,255,.5);outline-offset:0}
.grounds-row{display:flex;flex-wrap:wrap;gap:0;width:100%}
.bg{padding:16px 24px 16px 16px}
.lockup{display:flex;align-items:center}
.wordmark{font-weight:600;letter-spacing:-.01em;color:var(--fg)}
.struck{position:relative}
.struck::after{content:"";position:absolute;left:8%;right:8%;top:50%;height:2px;background:#ff453a;transform:rotate(-20deg)}
.misuse figure{min-width:112px}
`
  return page({
    title: "Dezzi brand guide",
    head: header("Brand guide", "Dezzi's mark is the pointer avatar, always in the accent color", "This guide shows how to use the mark: its construction, its space, its colors and the misuses to avoid. Every mark on it is the live drawing from src/core/avatar.ts.", date),
    body,
    script: "",
    avatar: m,
    decls,
    accents: ACCENT_COLORS,
    extraCss,
  })
}

/** Both pages as text. */
export async function render(date = new Date()) {
  const m = await loadModule()
  const day = date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
  return { "index.html": systemPage(m, day), "brand.html": brandPage(m, day) }
}

// The pages are written only when this file is run, not when a suite imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const files = await render()
  fs.mkdirSync(OUT, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(OUT, name)
    fs.writeFileSync(file, text)
    console.log(`Page      ${pathToFileURL(file).href} (${Buffer.byteLength(text)} bytes)`)
  }
}
