/**
 * The avatar module (src/core/avatar.ts) and the icon files generated from it.
 *
 * The module is pure: it draws markup and returns strings, so everything here
 * runs in Node with no browser. What a drawing looks like is checked by eye
 * (DESIGN.md, Avatar); this suite pins the contract other code leans on: no
 * DOM at import, deterministic output, tones that leave no stylesheet
 * dependency, the stylesheet's rules, the cursor's hot spots, the glyph's
 * paths, the client script's shape, and that the icon files are fresh.
 *
 * Usage: node test/avatar-cases.mjs
 */

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack}`)
  }
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel))

// The module is TypeScript: the generator bundles it in memory, as the icons do.
assert.equal(typeof document, "undefined", "this suite must run with no document")
assert.equal(typeof window, "undefined", "this suite must run with no window")
const { loadAvatar } = await import("../tools/build-avatar.mjs")
let avatar
try {
  avatar = await loadAvatar()
  passed += 1
  console.log("  ok   the module imports in Node with no document or window")
} catch (error) {
  failed += 1
  console.log(`  FAIL the module imports in Node with no document or window\n       ${error.stack}`)
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(1)
}
const { avatarSvg, avatarCss, avatarCursor, avatarGlyph, avatarView, avatarClientJs, avatarCoatSprite, accentRamp, AVATAR_FORMS, AVATAR_EMOTIONS } = avatar

const HEX = "#4a5df9"
const tones = accentRamp(HEX)
/** A cursor frame's SVG, out of its data URL. */
const unpack = (url) => decodeURIComponent(url.slice("data:image/svg+xml,".length).replace(/'/g, '"'))

check("the two forms and eight emotions are the ones the specs name", () => {
  assert.deepEqual([...AVATAR_FORMS], ["point", "talk"])
  assert.deepEqual([...AVATAR_EMOTIONS], ["idle", "look", "press", "think", "happy", "oops", "sleep", "greet"])
})

check("avatarSvg is deterministic for both forms", () => {
  for (const form of AVATAR_FORMS) {
    for (const extra of [{}, { tones }, { size: 28 }, { size: 256 }]) {
      const options = { form, id: "same", ...extra }
      assert.equal(avatarSvg(options), avatarSvg(options), `${form} ${JSON.stringify(Object.keys(extra))}`)
    }
  }
})

check("every emotion renders for both forms, live and with tones", () => {
  for (const form of AVATAR_FORMS) {
    for (const emotion of AVATAR_EMOTIONS) {
      const live = avatarSvg({ form, emotion, size: 96, id: "t" })
      const still = avatarSvg({ form, emotion, size: 96, id: "t", tones })
      for (const svg of [live, still]) {
        assert.ok(svg.startsWith("<svg ") && svg.endsWith("</svg>"), `${form} ${emotion}: one svg element`)
        assert.ok(svg.includes(`data-form="${form}"`) && svg.includes(`data-emotion="${emotion}"`), `${form} ${emotion}: attributes`)
      }
      assert.ok(!still.includes('class="de-av-k'), `${form} ${emotion}: a drawing with tones names no tone class`)
      assert.ok(!still.includes("var("), `${form} ${emotion}: a drawing with tones reads no custom property`)
      assert.ok(live.includes('class="de-av-k'), `${form} ${emotion}: a live drawing paints by class`)
      assert.ok(!live.toLowerCase().includes(HEX), `${form} ${emotion}: a live drawing has no literal accent hue`)
      assert.ok(!/fill="#(?!fff)[0-9a-f]{3,8}"/i.test(live.replace(/<(?:stop|feFlood)[^>]*>/g, "")), `${form} ${emotion}: a live drawing fills only with classes or white`)
    }
  }
})

check("the app icon is the whole tile with its ground, and the tab icon has none", () => {
  const tile = avatarSvg({ form: "point", tile: true, size: 1024, tones, id: "app" })
  assert.ok(tile.includes('viewBox="0 0 1024 1024"'))
  assert.ok(tile.includes('<rect width="1024" height="1024"'))
  assert.ok(!avatarSvg({ form: "point", size: 32, tones, id: "fav" }).includes('<rect width="1024"'))
})

/*
 * The optical middle (Phil, 2026-12-06: the select icon and the app logo
 * "look optically offset to the left and top").
 *
 * `point` is a wedge, so its bounding box is not where the eye puts its
 * middle: centered by its box, the glyph's center of mass sat 11% of its
 * height left of the button's middle. Every box now centers the form's optical
 * middle (`FormSpec.middle`). Two measures of a shape's optical center are
 * taken from the drawn silhouette, and both must land on the middle of the box:
 * the center of mass, and the middle of the smallest circle around the shape
 * (equal room from the tip and from both feet). 1.7% of the box is the bar the
 * icon set was held to before (`test/icon-cases.mjs`).
 */
function outline(d) {
  const points = []
  let at = null
  for (const [, cmd, args] of d.matchAll(/([MQZ])([^MQZ]*)/g)) {
    const n = args.trim() ? args.trim().split(/[\s,]+/).map(Number) : []
    if (cmd === "M") points.push((at = { x: n[0], y: n[1] }))
    if (cmd === "Q") {
      for (let t = 0.125; t <= 1.0001; t += 0.125) {
        const u = 1 - t
        points.push({ x: u * u * at.x + 2 * u * t * n[0] + t * t * n[2], y: u * u * at.y + 2 * u * t * n[1] + t * t * n[3] })
      }
      at = { x: n[2], y: n[3] }
    }
  }
  return points
}

function massCenter(points) {
  let area = 0
  let x = 0
  let y = 0
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]
    const cross = a.x * b.y - b.x * a.y
    area += cross
    x += (a.x + b.x) * cross
    y += (a.y + b.y) * cross
  })
  return { x: x / (3 * area), y: y / (3 * area) }
}

/** The smallest circle around a set of points, built one point at a time. */
function smallestCircle(points) {
  let c = null
  const holds = (p) => c !== null && Math.hypot(p.x - c.x, p.y - c.y) <= c.r + 1e-9
  const through2 = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: Math.hypot(a.x - b.x, a.y - b.y) / 2 })
  const through3 = (a, b, d) => {
    const k = 2 * (a.x * (b.y - d.y) + b.x * (d.y - a.y) + d.x * (a.y - b.y))
    if (Math.abs(k) < 1e-12) return through2(a, d)
    const sq = (p) => p.x * p.x + p.y * p.y
    const x = (sq(a) * (b.y - d.y) + sq(b) * (d.y - a.y) + sq(d) * (a.y - b.y)) / k
    const y = (sq(a) * (d.x - b.x) + sq(b) * (a.x - d.x) + sq(d) * (b.x - a.x)) / k
    return { x, y, r: Math.hypot(a.x - x, a.y - y) }
  }
  for (let i = 0; i < points.length; i++) {
    if (holds(points[i])) continue
    c = { ...points[i], r: 0 }
    for (let j = 0; j < i; j++) {
      if (holds(points[j])) continue
      c = through2(points[i], points[j])
      for (let k = 0; k < j; k++) if (!holds(points[k])) c = through3(points[i], points[j], points[k])
    }
  }
  return c
}

check("the point glyph sits on its optical middle: its center of mass and the smallest circle around it are on the middle of the 24 box", () => {
  const BAR = 24 * 0.017
  for (const [ink, stroked] of [[20, false], [18, true]]) {
    const body = outline(avatarGlyph("point", 24, ink, stroked).body)
    const mass = massCenter(body)
    const circle = smallestCircle(body)
    const off = (c) => Math.hypot(c.x - 12, c.y - 12)
    const where = `ink ${ink}${stroked ? " outline" : ""}`
    assert.ok(off(mass) < BAR, `${where}: the center of mass is ${off(mass).toFixed(2)} units off the middle (${mass.x.toFixed(2)}, ${mass.y.toFixed(2)})`)
    assert.ok(off(circle) < BAR, `${where}: the smallest circle's middle is ${off(circle).toFixed(2)} units off the middle (${circle.x.toFixed(2)}, ${circle.y.toFixed(2)})`)
    // The middle lies between the two measures: mass toward the feet, circle toward the tip.
    assert.ok(mass.x > 12 && mass.y > 12 && circle.x < 12 && circle.y < 12, `${where}: the two measures are on one side of the middle`)
    // And the box is not what is centered: the wedge's box sits right of the middle.
    const xs = body.map((p) => p.x)
    assert.ok((Math.min(...xs) + Math.max(...xs)) / 2 - 12 > 0.07 * ink, `${where}: the glyph is centered by its bounding box again`)
  }
})

check("every box centers the same point: a live drawing's view, the app icon's tile, and not the tab icon", () => {
  // The face of the full-size drawing: the point between the eyes, on the tile.
  const tile = avatarSvg({ form: "point", tile: true, size: 1024, tones, id: "app" })
  const face = /<g transform="translate\(([-\d.]+) ([-\d.]+)\) rotate\((-?[\d.]+)\) scale\(([\d.]+)\)">/.exec(tile).slice(1).map(Number)
  const eyes = [...tile.matchAll(/<g transform="translate\((-?[\d.]+) ([\d.]+)\) scale\(1\)">/g)].map((m) => [Number(m[1]), Number(m[2])])
  assert.equal(eyes.length, 2, "two eyes")
  const local = { x: (eyes[0][0] + eyes[1][0]) / 2, y: (eyes[0][1] + eyes[1][1]) / 2 }
  const turn = (face[2] * Math.PI) / 180
  const middle = {
    x: face[0] + (local.x * Math.cos(turn) - local.y * Math.sin(turn)) * face[3],
    y: face[1] + (local.x * Math.sin(turn) + local.y * Math.cos(turn)) * face[3],
  }
  // The tile moves the animal and its floor shadow as one, optically balanced
  // inside the squircle between the bounding box and the bare SDF eye-line
  // middle (Phil, 2026-12-12): keeps rightward wedge compensation without
  // pushing the furry silhouette and floor shadow into the right or bottom edge.
  const seat = /<g transform="translate\(([-\d.]+) ([-\d.]+)\)"><ellipse cx="512" cy="884"/.exec(tile)
  assert.ok(seat, "the tile does not seat the animal with its shadow")
  const [sx, sy] = [Number(seat[1]), Number(seat[2])]
  assert.equal(sx, 28, `the tile's horizontal optical seat is ${sx}, expected 28`)
  assert.equal(sy, 0, `the tile's vertical optical seat is ${sy}, expected 0`)
  assert.ok(sx > 0 && sx < 512 - middle.x - 20, "the tile seat does not pull back between bounding box and eye-line middle")
  assert.ok(sy < 512 - middle.y - 10, "the tile seat still pushes the silhouette and shadow too far down")
  // A live drawing's view has the same point in its middle, at any size.
  const view = avatarView("point")
  assert.ok(Math.hypot(view.x + view.size / 2 - middle.x, view.y + view.size / 2 - middle.y) < 1, "the view's middle is not the face")
  for (const size of [28, 40, 96, 160]) {
    assert.ok(avatarSvg({ form: "point", size, id: "v" }).includes(`viewBox="${[view.x, view.y, view.size, view.size].map((v) => Math.round(v * 10) / 10).join(" ")}"`), `${size}px draws another view`)
  }
  // The tab icon sits in no tile or button: it keeps the bounding box, the largest animal its square holds.
  const box = avatarView("point", "box")
  assert.equal(box.size, view.size)
  assert.ok(box.x - view.x > 0.08 * view.size, "the box view is not right of the optical one")
  const fav = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+)/.exec(read("runtime/favicon.svg").toString()).slice(1).map(Number)
  assert.ok(Math.abs(fav[0] + fav[2] / 2 - (box.x + box.size / 2)) < 0.1 && Math.abs(fav[1] + fav[2] / 2 - (box.y + box.size / 2)) < 0.1, "the tab icon is not centered by its bounding box")
  // talk is as full as its box and stands for no brand: its box is its middle.
  assert.deepEqual(avatarView("talk"), avatarView("talk", "box"))
})

check("a cursor frame keeps the dark hairline and has no white band", () => {
  for (const form of AVATAR_FORMS) {
    for (const pressed of [false, true]) {
      for (const scale of [1, 2]) {
        const svg = unpack(avatarCursor(form, pressed, HEX, scale).url)
        const where = `${form} pressed=${pressed} @${scale}`
        const filter = /<filter id="cx"[^>]*>([^]*?)<\/filter>/.exec(svg)
        assert.ok(filter, `${where}: no edge filter`)
        assert.equal((filter[1].match(/<feMorphology /g) ?? []).length, 1, `${where}: the silhouette is grown more than once`)
        assert.deepEqual(filter[1].match(/flood-color="[^"]+"/g), ['flood-color="#0c1014"'], `${where}: the edge is not the one dark hairline`)
        // The hairline is 0.7 CSS px: the view's units per pixel times 0.7.
        const units = Number(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/.exec(svg)[1]) / 32
        assert.ok(Math.abs(Number(/radius="([\d.]+)"/.exec(filter[1])[1]) - 0.7 * units) < 0.06, `${where}: the hairline is not 0.7px`)
        assert.ok(svg.includes('<g class="de-av-body"') && svg.includes('filter="url(#cx)"'), `${where}: the body does not wear the edge`)
      }
    }
  }
  // Nothing else has an edge.
  assert.ok(!avatarSvg({ form: "point", size: 32, tones, id: "n" }).includes("<filter"))
})

check("avatarCss has a rule for every emotion that sets something, its loops and reduced motion", () => {
  const css = avatarCss()
  for (const emotion of AVATAR_EMOTIONS.filter((e) => e !== "idle")) {
    assert.ok(css.includes(`[data-emotion="${emotion}"]`), `a rule for ${emotion}`)
  }
  for (const loop of ["de-av-blink", "de-av-think", "de-av-breathe", "de-av-float", "de-av-hair"]) {
    assert.ok(css.includes(`@keyframes ${loop}`), `keyframes ${loop}`)
    assert.ok(new RegExp(`animation:${loop} `).test(css), `${loop} is used`)
  }
  // The idle life runs only where a surface opts in with data-blink.
  assert.match(css, /\.de-avatar\[data-blink\] \.de-av-hover\{animation:de-av-float /)
  assert.match(css, /\.de-avatar\[data-blink\] \.de-av-fur\{animation:de-av-hair /)
  // Five loops in all: the blink, the float, the hair, the saccades of think and the breath of sleep.
  assert.equal((css.match(/\binfinite\b/g) ?? []).length, 5)
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion"))
  assert.ok(reduced.startsWith("@media (prefers-reduced-motion"), "a reduced-motion block")
  assert.ok(/animation:none/.test(reduced) && /transition:none/.test(reduced), "it stops animation and transition")
  assert.ok(css.endsWith("}}"), "the reduced-motion block is the last rule")
})

check("the float and the hair never touch the body's transform: each layer owns its own property", () => {
  const css = avatarCss()
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1], body: m[2] }))
  const float = /@keyframes de-av-float\{([^]*?)\}\}/.exec(css)[1]
  assert.match(float, /translate:/)
  assert.match(float, /rotate:/)
  assert.doesNotMatch(float, /transform:/, "the float would reset the body's press, hop and shell transform")
  assert.doesNotMatch(/@keyframes de-av-hair\{([^]*?)\}\}/.exec(css)[1], /transform:/, "the hair sway would reset the fur's reaction")
  for (const r of rules.filter((r) => /\.de-av-(hover|fur)\b/.test(r.selector) && !/\.de-av-fx/.test(r.selector) && !r.selector.includes("@media"))) {
    assert.doesNotMatch(r.body, /(^|;)transform:/, `${r.selector} writes transform`)
  }
  // Fur reactions live on .de-av-fx, never on the swaying zone.
  for (const e of ["press", "look", "think", "sleep", "happy", "oops", "greet"]) assert.ok(rules.some((r) => r.selector.includes(`[data-emotion="${e}"]`) && r.selector.includes(".de-av-fx")), `no fur reaction for ${e}`)
  // Never will-change on the fur (a layer per zone on someone else's page).
  assert.doesNotMatch(css, /will-change/)
  // Off screen or hidden, every loop pauses.
  assert.match(css, /\.de-avatar\[data-av-paused\] :is\(\.de-av-body,\.de-av-hover,\.de-av-fur,\.de-av-blink,\.de-av-blink-b,\.de-av-pupil\)\{animation-play-state:paused\}/)
})

check("the right eye blinks a beat after the left, and the greeting's blinks are open again inside the launch hold", () => {
  const css = avatarCss()
  assert.match(css, /\.de-av-side-r\{[^}]*--av-bd:18ms/)
  assert.match(css, /animation:de-av-blink 5\.6s calc\(1\.2s \+ var\(--av-bd\)\) infinite/)
  const m = /\[data-emotion="greet"\] \.de-av-blink\{animation:de-av-blink2 (\d+)ms (\d+)ms/.exec(css)
  const open = Number(/@keyframes de-av-blink2\{[^}]*?(\d+)%,100%\{transform:none\}/.exec(css)[1])
  assert.ok(Number(m[2]) + (Number(m[1]) * open) / 100 < 900, "the greeting is still blinking when the launch sheet fades")
})

/**
 * A still drawing's eye in CSS px: how many px one unit of the eye's own frame
 * is, the first pupil's offset and size (iris scale × pupil dilation), and the
 * apex width of the shown crease, read from the markup (`tones` writes the
 * pose as transforms).
 */
function stillEye(form, emotion, size, view) {
  const svg = avatarSvg({ form, emotion, size, tones, id: "m", ...(view ? { view } : {}) })
  return { svg, ...eyeOf(svg, size) }
}

function eyeOf(svg, size) {
  const viewSize = Number(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/.exec(svg)[1])
  const formScale = Number(/rotate\(-?[\d.]+\) scale\(([\d.]+)\)">/.exec(svg)[1])
  const eyeScale = Number(/<g transform="translate\([-\d.]+ [-\d.]+\) scale\(([\d.]+)\)">/.exec(svg)[1])
  const px = eyeScale * formScale * (size / viewSize)
  // A shut eye draws no pupil.
  const at = /<g transform="translate\((-?[\d.]+) 0\)"><g transform="translate\((-?[\d.]+) (-?[\d.]+)\)"><g transform="scale\(([\d.]+)\)">[^]*?<g transform="scale\(([\d.]+)\)"><circle r=/.exec(svg)
  const pupil = at ? { x: Number(at[2]) * px, y: Number(at[3]) * px, scale: Number(at[4]) * Number(at[5]) } : null
  const found = creases(svg)
  return { px, pupil, creases: found, apex: found.length ? found[0].apex * px : null }
}

/**
 * The closed-eye creases of a drawing: each `de-av-arc` group's kind, its ink
 * path, and its apex width in eye units. The ink is a tapered core stroked
 * with round caps, so the apex is the core's widest point plus the stroke.
 */
function creases(svg) {
  return [...svg.matchAll(/<g class="de-av-arc de-av-arc-(\w+)[^"]*"[^>]*>([^]*?)<\/g>/g)].map((m) => {
    const ink = /<path d="([^"]+)" fill="none" (?:stroke="([^"]+)"|class="de-av-t-ink") stroke-width="([\d.]+)" stroke-linecap="round" opacity="1"\/>/.exec(m[2])
    assert.ok(ink, `a ${m[1]} crease has no ink stroke`)
    const subpaths = ink[1].split(/(?=M)/)
    let core = 0
    for (const sp of subpaths) core = Math.max(core, coreWidth(sp))
    return { kind: m[1], stroke: ink[2] ?? null, width: Number(ink[3]), subpaths: subpaths.length, apex: core + Number(ink[3]) }
  })
}

/** The widest pair of left and right edge points of one crease core (`M` then relative cubics). */
function coreWidth(d) {
  const n = d.match(/-?\d*\.?\d+/g).map(Number)
  const pts = [{ x: n[0], y: n[1] }]
  for (let i = 2; i + 5 < n.length; i += 6) {
    const last = pts[pts.length - 1]
    pts.push({ x: last.x + n[i + 4], y: last.y + n[i + 5] })
  }
  // [L0 … L8, R8, R7 … R0, L0]
  const S = (pts.length - 3) / 2
  let widest = 0
  for (let i = 0; i <= S; i++) widest = Math.max(widest, Math.hypot(pts[i].x - pts[2 * S + 1 - i].x, pts[i].y - pts[2 * S + 1 - i].y))
  return widest
}

// Under reduced motion the think loop is gone and its still frame is all a
// person sees while an app starts. It looked like idle, ready (avatar audit,
// moment 4): within 0.6px at 40px.
check("think's still frame is told from idle at 28px: pupils up and away, and smaller", () => {
  for (const form of AVATAR_FORMS) {
    const idle = stillEye(form, "idle", 28)
    const think = stillEye(form, "think", 28)
    const moved = Math.hypot(think.pupil.x - idle.pupil.x, think.pupil.y - idle.pupil.y)
    assert.ok(moved >= 1, `${form}: think's pupils sit ${moved.toFixed(2)}px from idle's at 28px`)
    assert.ok(think.pupil.y < idle.pupil.y, `${form}: think does not look up`)
    assert.ok(think.pupil.scale < idle.pupil.scale, `${form}: think's pupils are not smaller`)
  }
  // The saccades move `translate`, which adds to the pose's transform, so a
  // change of emotion still eases the pupils.
  const css = avatarCss()
  const think = /@keyframes de-av-think\{([^]*?)\}\}/.exec(css)
  assert.ok(think, "no think keyframes")
  assert.match(think[1], /translate:/)
  assert.doesNotMatch(think[1], /transform:/, "the think loop replaces the pupils' transform, so they snap")
})

check("the eight emotions are eight different still frames, and each eye of a pose differs from the other", () => {
  for (const form of AVATAR_FORMS) {
    const frames = AVATAR_EMOTIONS.map((emotion) => avatarSvg({ form, emotion, size: 96, tones, id: "m" }).replace(/data-emotion="\w+"/, ""))
    assert.equal(new Set(frames).size, 8, `${form}: two emotions draw the same frame`)
  }
  // Two eyes never match exactly: their lids sit at different heights in every open pose.
  const css = avatarCss()
  for (const e of ["idle", "look", "think", "oops", "greet"]) assert.match(css, new RegExp(`\\.de-avatar\\[data-emotion="${e}"\\]\\{[^}]*--av-lt-x:`), `${e} has no lid asymmetry`)
  assert.match(css, /\.de-av-side-l\{--av-side:-1;--av-lt-e:var\(--av-lt-l\)/)
})

// Round 2 review: at 40px idle, look and greet were the same two round eyes.
check("at 40px idle, look and greet are told apart: pupils or lower lids at least 1px apart", () => {
  const lowerLid = (svg) => Number(/<g transform="translate\(0 (-?[\d.]+)\)"><path fill="url\(#mlb\)"/.exec(svg)[1])
  for (const form of AVATAR_FORMS) {
    const at = Object.fromEntries(["idle", "look", "greet"].map((e) => {
      const eye = stillEye(form, e, 40)
      return [e, { ...eye, lid: lowerLid(eye.svg) * eye.px }]
    }))
    for (const [a, b] of [["idle", "look"], ["idle", "greet"], ["look", "greet"]]) {
      const pupils = Math.hypot(at[a].pupil.x - at[b].pupil.x, at[a].pupil.y - at[b].pupil.y)
      const lids = Math.abs(at[a].lid - at[b].lid)
      assert.ok(pupils >= 1 || lids >= 1, `${form} 40px: ${a} and ${b} differ by ${pupils.toFixed(2)}px of pupil and ${lids.toFixed(2)}px of lower lid`)
    }
  }
})

// Round 2 review: a blink carried the lash 16 units past the eye, and the
// blink frame was blank fur; the lid's shadow started 8 units under the lid
// and left a strip of white between them.
check("a blink lands the lash inside the eye on a lower lid that rises to meet it, and the lid's shadow starts under the lid's edge", () => {
  const css = avatarCss()
  const top = /\.de-av-blink\{--av-bk:calc\(max\(0,([\d.]+) - var\(--av-lt-e\)\*var\(--av-lk,1\)\)\*(\d+)px\)\}/.exec(css)
  const bottom = /\.de-av-blink-b\{--av-bk:calc\(min\(0,var\(--av-lb-e\)\*var\(--av-lkb,1\) - ([\d.]+)\)\*(\d+)px\)\}/.exec(css)
  assert.ok(top && bottom, "no blink travel for the lids")
  // The lid's edge is a curve from y -48 at the corners to -62 in the middle;
  // the lower lid's runs from 72 to 60. The eye is 58 tall each way.
  const lash = -62 + Number(top[1]) * Number(top[2])
  const lower = 60 - Number(bottom[1]) * Number(bottom[2])
  assert.ok(lash > 0 && lash < 58 - 12, `the lash lands at y ${lash.toFixed(1)}, not inside the eye`)
  assert.ok(Math.abs(lash - lower) <= 4, `the lids meet ${Math.abs(lash - lower).toFixed(1)} units apart`)
  assert.match(css, /\.de-avatar\[data-blink\] :is\(\.de-av-blink,\.de-av-blink-b\)\{animation:de-av-blink /, "the lower lid does not blink with the top one")
  const keys = /@keyframes de-av-blink\{([^]*?)\}\}/.exec(css)[1]
  assert.match(keys, /translateY\(var\(--av-bk\)\)/)
  assert.match(/@keyframes de-av-blink2\{([^]*?)\}\}/.exec(css)[1], /translateY\(var\(--av-bk\)\)/)
  for (const form of AVATAR_FORMS) {
    const svg = avatarSvg({ form, size: 96, id: "m" })
    // The lash rides the lid in its own clipped layer, over the lid fur.
    const fur = svg.indexOf('<g mask="url(#mf0)">')
    const lashAt = svg.indexOf("M-82-48Q0-76 82-48Q0-64-82-48Z")
    assert.ok(fur > 0 && lashAt > fur, `${form}: the lash lies under the lid fur`)
    const shadow = /fill="url\(#mls\)" d="M-82(-[\d.]+)Q0(-[\d.]+) 82-[\d.]+L/.exec(svg)
    const apex = (2 * Number(shadow[1]) + 2 * Number(shadow[2])) / 4
    assert.ok(apex <= -62, `${form}: the lid's shadow starts at y ${apex}, under the lid's edge at -62`)
  }
})

// Round 2 review: a widened eye (oops, look) pushed its white under a collar
// that stayed put, and the collar's roots bit into the white.
check("the brow and cheek collar sits inside the eye's scale, so it grows with a widened eye", () => {
  for (const form of AVATAR_FORMS) {
    const svg = avatarSvg({ form, emotion: "oops", size: 160, id: "m" })
    for (const side of ["l", "r"]) {
      const open = svg.indexOf(`<g class="de-av-side-${side}"`)
      const eye = svg.indexOf('<g class="de-av-eye">', open)
      // Walk the groups from the eye's scale to where it closes.
      let depth = 0
      let end = -1
      for (const m of svg.slice(eye).matchAll(/<g[\s>]|<\/g>/g)) {
        depth += m[0] === "</g>" ? -1 : 1
        if (depth === 0) {
          end = eye + m.index
          break
        }
      }
      const inner = svg.slice(eye, end)
      assert.ok(inner.includes(`de-av-brow de-av-brow-${side}`) && inner.includes(`de-av-cheek de-av-cheek-${side}`), `${form} ${side}: the collar is outside the eye's scale`)
    }
  }
  // The brow no longer adds its own lift for a widened eye: the scale lifts it.
  assert.doesNotMatch(avatarCss(), /\.de-av-brow\{[^}]*--av-es-e/)
})

// Round 2 review: opaque k100 strands frosted the tip and the crown, and the
// wisps hung off the shadowed foot as bright curls. v3 (Dec 11 2026): every
// hair is a needle (a filled spindle) or a hairline (a stroke).
check("the opaque coat stops at k200: k100 and k50 are faint hairlines only, and the sheen and the halo are faint", () => {
  const OPAQUE = ["k800", "k700", "k600", "k500", "k400", "k300", "k200"]
  for (const form of AVATAR_FORMS) {
    for (const options of [{ tile: true, size: 1024 }, { size: 256 }, { size: 92 }, { size: 40 }]) {
      const where = `${form} ${options.size}px`
      const hairs = fibers(avatarSvg({ form, id: "h", ...options }))
      for (const f of hairs) {
        const tone = /(k\d+|ink)$/.exec(f.paint)[1]
        if (f.kind === "needle") assert.ok(OPAQUE.includes(tone) && f.opacity >= 0.8, `${where}: a ${tone} needle at ${f.opacity}`)
        else assert.ok(f.stroked && tone !== "ink" && tone !== "k900", `${where}: a ${tone} hairline`)
        if (tone === "k100" || tone === "k50") assert.ok(f.opacity <= 0.5, `${where}: a ${tone} hairline at ${f.opacity}`)
        assert.ok(f.opacity <= 1, where)
      }
      if (options.size >= 92) {
        // The backlit halo: pale and faint, never a white wire.
        assert.ok(hairs.some((f) => f.zone && /k100$/.test(f.paint)), `${where}: no pale halo wisps`)
        assert.ok(hairs.filter((f) => f.zone && f.kind === "hair" && f.opacity < 0.78).every((f) => f.opacity <= 0.55), `${where}: a halo wisp brighter than 0.55`)
        // The crown's sheen: a fine pale group at 0.28, static, on the crown.
        const sheen = hairs.filter((f) => f.opacity === 0.28)
        assert.ok(sheen.length > 4 && sheen.every((f) => !f.zone && /k(100|200|300)$/.test(f.paint)), `${where}: the sheen is missing, swaying or dark`)
      }
    }
  }
})

check("a closed eye's crease is at least 1.6px at its apex at the small sizes, and 18 units from 96px up", () => {
  for (const form of AVATAR_FORMS) {
    for (const emotion of ["sleep", "happy", "press"]) {
      for (const size of [20, 28, 36]) {
        const { apex } = stillEye(form, emotion, size)
        assert.ok(apex >= 1.6, `${form} ${emotion} ${size}px: the crease is ${apex.toFixed(2)}px at its apex, under the pixel a 1x screen needs`)
      }
      for (const size of [96, 160]) {
        const [c] = stillEye(form, emotion, size).creases
        // The core is written in whole units below the hero, so it rounds by a unit or so.
        assert.ok(Math.abs(c.apex - 18) <= 1.5, `${form} ${emotion} ${size}px: the apex is ${c.apex.toFixed(1)} units, not 18`)
        assert.ok(c.width >= 12, `${form} ${emotion} ${size}px: the stroke is under the 12 units a shut eye keeps`)
      }
    }
  }
})

// A shut eye is the lid's fur and one ink crease (avatar audit: the pressed
// cursor's eyes vanished, and happy at 36px showed a dash and an outline).
const SHUT = ["press", "happy", "sleep"]
const strokes = (svg) => svg.match(/<path d="[^"]*" fill="none" stroke="[^"]*" stroke-width="[\d.]+" stroke-linecap="round" opacity="1"\/>/g) ?? []
// A crescent, 6 units at the middle and nothing at the corners, drawn over the lid fur (Dec 11 2026, polish 2).
const LASH = 'd="M-82-48Q0-76 82-48Q0-64-82-48Z"'

check("the pressed cursor frame holds one squeeze crease per eye in ink, at least 1.6px at its apex, in both forms and in indigo and yellow", () => {
  for (const form of AVATAR_FORMS) {
    for (const hex of [HEX, "#f5b700"]) {
      const ramp = accentRamp(hex)
      for (const scale of [1, 2]) {
        const svg = unpack(avatarCursor(form, true, hex, scale).url)
        const where = `${form} ${hex} @${scale}`
        const found = creases(svg)
        assert.equal(found.length, 2, `${where}: ${found.length} creases`)
        assert.equal(strokes(svg).length, 2, `${where}: the crease is not one round-capped ink stroke per eye`)
        const { px } = eyeOf(svg, 32)
        for (const c of found) {
          assert.equal(c.kind, "press", `${where}: a ${c.kind} crease`)
          assert.equal(c.stroke, ramp.ink, `${where}: not in ink`)
          assert.equal(c.subpaths, 1, `${where}: a 32px press crease is one squeeze line, not a pinch`)
          assert.ok(c.apex * px >= 1.6, `${where}: the crease is ${(c.apex * px).toFixed(2)}px at its apex`)
        }
      }
    }
  }
})

check("a still press, happy and sleep drawing holds the lids, their fur and one crease per eye, and no white, iris, lash line or socket", () => {
  for (const form of AVATAR_FORMS) {
    for (const emotion of SHUT) {
      for (const size of [28, 36, 96, 256]) {
        const svg = avatarSvg({ form, emotion, size, tones, id: "m" })
        const where = `${form} ${emotion} ${size}px`
        const found = creases(svg)
        assert.equal(found.length, 2, `${where}: creases`)
        assert.ok(found.every((c) => c.kind === emotion), `${where}: the wrong crease`)
        assert.equal(strokes(svg).length, 2, `${where}: strokes`)
        assert.doesNotMatch(svg, /de-av-sclera|<ellipse rx="45" ry="58" fill=/, `${where}: a white (or its shade) is drawn`)
        assert.doesNotMatch(svg, /<circle r="31"/, `${where}: an iris is drawn`)
        assert.ok(!svg.includes(LASH) && !svg.includes("de-av-lid-edge"), `${where}: a lash line is drawn`)
        assert.doesNotMatch(svg, /<ellipse rx="(69\.8|55)" ry="(84\.1|69\.6)"/, `${where}: a socket is drawn`)
        assert.equal((svg.match(/fill="url\(#mlt\)"/g) ?? []).length, 2, `${where}: both top lids`)
        // The relaxed lower lid on each eye; a lifted one also fades in its smile.
        assert.equal((svg.match(/fill="url\(#mlb\)" d="M-82 260H82V72Q0 48-82 72Z"/g) ?? []).length, 2, `${where}: both bottom lids`)
        if (size === 96) {
          // The lid fur lies over the lid in a feathered mask, so a shut eye melts into the coat.
          const furred = [...svg.matchAll(/<g mask="url\(#mf[01]\)"><g><g transform="[^"]+">((?:<path fill="#[0-9a-f]+" d="[^"]+"\/>)+)/g)]
          assert.equal(furred.length, 2, `${where}: a top lid has no fur`)
          for (const m of furred) assert.ok(m[1].length > 60, `${where}: a top lid's fur is a sliver`)
        }
      }
    }
    // The open emotions keep every part.
    const idle = avatarSvg({ form, emotion: "idle", size: 36, tones, id: "m" })
    assert.equal((idle.match(/<circle r="31"/g) ?? []).length, 2)
    assert.equal(idle.split(LASH).length - 1, 2)
    assert.equal(strokes(idle).length, 0)
    assert.equal(creases(idle).length, 0)
  }
})

check("the stylesheet hides the white, pupil, lid edges and socket for press, happy and sleep only, once the lid has landed", () => {
  const css = avatarCss()
  const named = (selector) => [...selector.matchAll(/data-emotion="(\w+)"/g)].map((m) => m[1]).sort()
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1], body: m[2] }))
  const hiding = rules.filter((r) => r.selector.includes("de-av") && /visibility:hidden|opacity:0(;|$)/.test(r.body))
  assert.ok(hiding.length >= 3, `${hiding.length} hiding rules`)
  for (const r of hiding) assert.deepEqual(named(r.selector), [...SHUT].sort(), `hides for the wrong emotions: ${r.selector}`)
  const parts = hiding.map((r) => r.selector).join(" ")
  for (const part of [".de-av-sclera", ".de-av-lid-edge", ".de-av-pupil", ".de-av-eye>ellipse"]) assert.ok(parts.includes(part), `nothing hides ${part}`)
  // They leave only once the lid has landed, and come back at once.
  const lid = /\.de-av-lid\{transition:transform (\d+)ms/.exec(css)[1]
  for (const r of hiding.filter((r) => r.body.includes("visibility:hidden"))) assert.ok(r.body.includes(`visibility 0s ${lid}ms`), `not delayed by the lid's ${lid}ms: ${r.body}`)
  assert.ok(!rules.some((r) => !named(r.selector).length && /visibility/.test(r.body)), "an open eye waits to show its parts")
  // Each shut pose shows its own crease.
  for (const [e, v] of [["press", "ap"], ["happy", "ah"], ["sleep", "as"]]) assert.match(css, new RegExp(`\\.de-avatar\\[data-emotion="${e}"\\]\\{[^}]*--av-${v}:1[;}]`))
  for (const v of ["happy", "sleep", "press"]) assert.match(css, new RegExp(`\\.de-av-arc-${v}\\{opacity:var\\(--av-a${v[0]}\\)`))
  // No CSS `d:` (Safari has none), and no transform that thins a stroke.
  assert.doesNotMatch(css, /[{;]d:/)
  assert.doesNotMatch(css, /scaleY\(0\)/)
})

check("a live drawing carries all three creases per eye at one stroke width", () => {
  for (const form of AVATAR_FORMS) {
    for (const size of [28, 36, 96]) {
      const found = creases(avatarSvg({ form, size, emotion: "idle", id: "m" }))
      assert.deepEqual(found.map((c) => c.kind).sort(), ["happy", "happy", "press", "press", "sleep", "sleep"], `${form} ${size}px`)
      assert.equal(new Set(found.map((c) => c.width)).size, 1, `${form} ${size}px: the creases differ in width`)
    }
  }
})

check("a still drawing is the settled frame of the live one: the same coat, eye places and lids", () => {
  for (const form of AVATAR_FORMS) {
    const live = avatarSvg({ form, size: 160, id: "m" })
    const still = avatarSvg({ form, size: 160, id: "m", tones })
    const coat = (svg) => [...svg.slice(0, svg.search(/rotate\(-?[\d.]+\) scale/)).matchAll(/ d="([^"]+)"/g)].map((m) => m[1])
    assert.deepEqual(coat(still), coat(live), `${form}: the still coat is not the live coat`)
    const sides = (svg) => [...svg.matchAll(/transform="translate\((-?[\d.]+) (-?[\d.]+)\) scale\(([\d.]+)\)">/g)].slice(0, 2).map((m) => m.slice(1).join(" "))
    assert.deepEqual(sides(still), sides(live), `${form}: the eyes sit elsewhere`)
  }
})

// A deliberate change to an idle drawing updates this digest in the same commit.
// 2026-12-06: the point form's view moved from its bounding box to its optical
// middle (its viewBox, nothing else), and the cursor lost its white band.
// 2026-12-11: avatar v2 (.local/avatar-v2/spec.md): a groomed coat of locks
// with sheen and wisps, curved fur lids, a layered iris, per-eye rig values,
// brow and cheek tufts, the hover and hair layers, and tapered creases. The app
// icon changed with the coat; Phil re-approves it before it lands (spec D13).
// 2026-12-11 (polish 1): softer sheen inside each lock's band and a deeper
// shadow range, rounded coarse tufts, a 360-degree eye collar, lid fur in a
// feathered mask, a crescent lash, a smiling lower lid, and the idle lid at
// .06/.045 with a gentler downward gaze follow.
// 2026-12-11 (polish 2): a softer Kajiya–Kay coat with a scattering floor and
// no opaque k100, faint C wisps off the lit rim only, a combed talk groom,
// smoother mid and small tiers, the lash over the lid fur, a lid shadow
// tucked under the lid, the collar inside the eye's scale and clear of the
// rim, a socket shadow at the white's rim, wider lid fur, and the catchlights apart.
// 2026-12-11 (polish 3): idle lids up (.015/.01) and no lid droop above half
// way down, so talk rests bright-eyed; the brow turns about the eye's middle;
// collar corners lie out and down; a half-strength lash; narrower tip strands
// rooted inside the body; rim-only sway zones over a denser static undercoat;
// a sheen kept off the eyes; narrower longer T4 locks; round T1 tips.
// 2026-12-11 (v3: fine-fiber coat, .local/avatar-v3/winning-plan.md): every
// tier grows separate needles and hairlines along a contour-dome groom with
// streamline bends, micro-clumps and crevice shade, under-fuzz, crown sheen,
// rim wisps in four root-joined zones and socket micro-fuzz; lid fur stops 2
// units short of the edge under a whisper fringe; a feathered lash, a velvety
// lid shadow, iris striations and a lit pupil rim; hairline strokes by class.
// 2026-12-12 (v3 hillclimb 1): the undercoat sits deeper inside the coat with a feathered edge,
// small tiers and cursors grow overlapping low-contrast tufts with a rim
// fringe, talk's crown shingles from a lower whorl, rim wisps clump and lie
// closer to the groom, the collar and socket fuzz lap the eye's rim; shut lids
// drop their base fill under feathered coat-value fur, a raised lower lid and
// the smile grow a fringe and a contact shadow, and greet's cheeks sit lower.
// 2026-12-12 (v3 hillclimb 2): a denser, softer 40px coat; a lit rim with
// darker anchors among its tips; socket fuzz that laps the white's rim and
// leaves the bridge between the eyes to the whorl; a two-band collar; a
// four-stop lid-fur feather and a socket shade with no ring; down on the
// lower lid and smile; small eyes tilt their lids 1.6 times as far; a
// smooth cursor edge (blurred, then sharpened) in place of a stepped dilate.
// 2026-12-12 (v3 hillclimb 3): a soft top occlusion on every open white;
// small eyes push their pose by emotion (`data-av-sm`, pupils travel a third
// further); shorter cursor tufts held closer to the body over a denser rim.
// 2026-12-12 (v3 hillclimb 4): the undercoat's feather is two strokes (wide
// and faint, then narrow) in place of one cliff, a light page showed its edge;
// a 28 and 36px smile bows 4 units, not 8, so greet reads as a smile there;
// the cheek-lift gradient (`lf`) is gone: happy's lift is lit down now.
check("an idle drawing's markup is what it was (still, live, and the cursor's open frame)", () => {
  const h = crypto.createHash("sha256")
  for (const form of AVATAR_FORMS)
    for (const size of [28, 36, 96]) {
      h.update(avatarSvg({ form, size, emotion: "idle", tones, id: "m" }))
      h.update(avatarSvg({ form, size, emotion: "idle", id: "m" }))
    }
  for (const form of AVATAR_FORMS) h.update(avatarCursor(form, false, HEX, 1).url)
  assert.equal(h.digest("hex"), "a7453dbc3fa92e62f1cfac62f91e882ceff2f2ef1f26a03e4eec70f53f0f6ee6")
})

// Round 3 review: talk rested half-lidded (its gaze rests down, and the lids
// followed it), think's squint at 40px shut the iris away, and a startle
// grown 10% about a far pivot tore the coat open at the tip.
const topLids = (svg) => [...svg.matchAll(/<g transform="rotate\((-?[\d.]+)\) translate\(0 (-?[\d.]+)\)">(?:<path fill="url\(#mls\)"[^>]*\/>)?<path fill="url\(#mlt\)"/g)].map((m) => Number(m[2]))
check("a resting eye is open: talk's and point's idle top lids sit within 4 units of open at 28, 40, 96 and 256px", () => {
  for (const form of AVATAR_FORMS)
    for (const size of [28, 40, 96, 256]) {
      const lids = topLids(avatarSvg({ form, size, emotion: "idle", tones, id: "m" }))
      assert.equal(lids.length, 2, `${form} ${size}px: top lids`)
      for (const y of lids) assert.ok(y <= 4, `${form} ${size}px: an idle top lid drops ${y} units`)
    }
  // The live rig: no droop until the gaze is past half way down.
  assert.match(avatarCss(), /max\(0,var\(--av-ly\) - \.5\)\*\.07/)
})

// v3 hillclimb 3: at 40px idle, look, oops and greet were the same two white
// dots, think's squint read as one eye, and happy and sleep differed only by
// a 1px stroke's curve. Every pair of the eight still faces now differs by a
// pixel or more in something a person sees: where a pupil sits, how big the
// iris is, how high a lid rides or how far it tilts, or, for two shut faces,
// where the crease lies.
check("at 40px the eight faces are eight: every pair differs by 1px or more in a pupil, an iris, a lid or a crease", () => {
  const midY = (d) => {
    const n = d.match(/-?\d*\.?\d+/g).map(Number)
    let y = n[1], at = n[1], k = 1
    for (let i = 2; i + 5 < n.length; i += 6) { at += n[i + 5]; y += at; k++ }
    return y / k
  }
  for (const form of AVATAR_FORMS) {
    const face = Object.fromEntries(AVATAR_EMOTIONS.map((e) => {
      const eye = stillEye(form, e, 40)
      const { svg, px } = eye
      const lids = [...svg.matchAll(/<g transform="rotate\((-?[\d.]+)\) translate\(0 (-?[\d.]+)\)">(?:<path fill="url\(#mls\)"[^>]*\/>)?<path fill="url\(#mlt\)"/g)].map((m) => ({ tilt: Number(m[1]), y: Number(m[2]) * px }))
      const lower = [...svg.matchAll(/<g transform="translate\(0 (-?[\d.]+)\)"><path fill="url\(#mlb\)"/g)].map((m) => Number(m[1]) * px)
      const arcs = [...svg.matchAll(/<g class="de-av-arc de-av-arc-(\w+)[^"]*"[^>]*>[^]*?<path d="([^"]+)" fill="none" stroke=/g)].map((m) => ({ kind: m[1], y: midY(m[2]) * px }))
      return [e, { ...eye, lids, lower, arcs }]
    }))
    for (let i = 0; i < AVATAR_EMOTIONS.length; i++)
      for (let j = i + 1; j < AVATAR_EMOTIONS.length; j++) {
        const [a, b] = [face[AVATAR_EMOTIONS[i]], face[AVATAR_EMOTIONS[j]]]
        const where = `${form} 40px: ${AVATAR_EMOTIONS[i]} and ${AVATAR_EMOTIONS[j]}`
        if (!a.pupil !== !b.pupil) continue
        if (!a.pupil) {
          assert.notEqual(a.arcs[0].kind, b.arcs[0].kind, `${where} draw one crease`)
          const dy = Math.abs(a.arcs[0].y - b.arcs[0].y)
          assert.ok(dy >= 1, `${where}: their creases lie ${dy.toFixed(2)}px apart`)
          continue
        }
        const gaps = [
          Math.hypot(a.pupil.x - b.pupil.x, a.pupil.y - b.pupil.y),
          Math.abs(a.pupil.scale - b.pupil.scale) * 31 * a.px,
          ...a.lids.map((l, k) => Math.abs(l.y - b.lids[k].y)),
          ...a.lids.map((l, k) => Math.abs(Math.sin((l.tilt * Math.PI) / 180) - Math.sin((b.lids[k].tilt * Math.PI) / 180)) * 45 * a.px),
          ...a.lower.map((y, k) => Math.abs(y - b.lower[k])),
        ]
        assert.ok(Math.max(...gaps) >= 1, `${where} differ by ${Math.max(...gaps).toFixed(2)}px at most`)
      }
  }
})

check("think's squinting eye keeps a crescent of iris at 40px: its top lid never drops past a third of the eye", () => {
  for (const form of AVATAR_FORMS) {
    const [left] = topLids(avatarSvg({ form, size: 40, emotion: "think", tones, id: "m" }))
    assert.ok(left <= 0.34 * 136, `${form}: think's left lid drops ${left} units at 40px`)
  }
})

check("the fur's puff, startle and settle grow the rim at most 5%, so a reaction never tears the coat", () => {
  const css = avatarCss()
  for (const name of ["fluff", "startle", "settle"]) {
    const keys = new RegExp(`@keyframes de-av-${name}\\{([^]*?)\\}\\}`).exec(css)
    assert.ok(keys, `no ${name} keyframes`)
    const scales = [...keys[1].matchAll(/scale\(([\d.]+)\)/g)].map((m) => Number(m[1]))
    assert.ok(scales.length && Math.max(...scales) <= 1.05, `${name} grows the fur to ${Math.max(...scales)}`)
  }
})

// v3 hillclimb 3: the hero's crease is the coat's deepest blue (k900), so it
// sits in the fur like a fold; flat ink read as a sticker on the coat.
check("a hero crease is a filled, tapered lash stroke: a k900 core under a thinner round stroke", () => {
  for (const form of AVATAR_FORMS)
    for (const emotion of SHUT) {
      const svg = avatarSvg({ form, emotion, tile: true, size: 1024, tones, id: "m" })
      const ink = tones.k900
      const filled = svg.match(new RegExp(`<g class="de-av-arc[^"]*"[^>]*>(?:(?!</g>)[^])*?<path fill="${ink}" d="M`, "g")) ?? []
      assert.equal(filled.length, 2, `${form} ${emotion}: ${filled.length} filled crease cores`)
      for (const c of creases(svg)) assert.ok(c.width < 12, `${form} ${emotion}: the hero stroke is ${c.width}, a tube with no taper`)
    }
})

check("reduced motion keeps the pose and drops the press squash, the float, the hair and the fur's reactions with every other move", () => {
  const css = avatarCss()
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion"))
  // The squash is a held transform, not an animation: the animation rule alone left it.
  assert.ok(reduced.includes(".de-avatar .de-av-body{transform:none!important}"), "the press squash shows under reduced motion")
  assert.ok(reduced.includes(".de-avatar :is(.de-av-hover,.de-av-fur,.de-av-fx){transform:none!important;translate:none!important;rotate:none!important}"), "a fur reaction or the float holds under reduced motion")
  assert.ok(!reduced.includes(".de-av-lid") && !reduced.includes(".de-av-pupil{transform") && !reduced.includes(".de-av-brow") && !reduced.includes(".de-av-cheek"), "reduced motion dropped a pose")
})

// ── the coat (avatar v2, .local/avatar-v2/spec.md sections 1.3 and 3)

const TIER_CAP = [
  // [size, tier, live idle point bytes at most]; talk may be 10% more.
  // Dec 11 2026 (v3, .local/avatar-v3/winning-plan.md): the coat is fine
  // needles and hairlines, not locks, and every tier was measured again. The
  // hero's 240000 to 300000: about 9,600 hairs on the point (v2 drew 2,300
  // locks), within the plan's 300000 and 330000 for talk.
  // Dec 12 2026 (v3 hillclimb 1): 300000 to 302000, 100000 to 102000, 72000
  // to 74000, 51000 to 52000 and 38000 to 39000. Every live drawing now grows
  // a lower-lid fringe, a second row of smile fibers with a hairline fringe
  // and a contact shadow, and a wider shut-lid patch, so a raised cheek and a
  // shut eye read as fur, not a flat slab or a bald disc: about 1 to 3 KB.
  // 2026-12-12 (v3 hillclimb 2): 302000 to 334000, 180000 to 196000, 102000
  // to 115000 and 74000 to 81500. From 92px up a lower lid and a smile grow
  // down (short hairlines packed between the lid's fibers): a raised lower
  // lid with fibers alone was a flat plastic oval over the eye in greet and
  // think. About 30 KB at the hero, 15 at 256px, 12 at 160px and 7 at 92px;
  // under 92px the down is under a pixel, so it is not drawn.
  // 2026-12-12 (v3 hillclimb 4): 334000 to 366000 and 196000 to 224000. Hero
  // face fur is half as wide and about 20% denser, the socket ring has 60 to
  // 110 strands that never root inside the rim, needles near the eyes grow a
  // finer twin, and happy's cheek lift is hairlines, not a filled crescent:
  // at the 260px close-up the face read as painted shards, not strands.
  [1024, "H1", 366000],
  // New: 256px is a tier of its own (H2), half the hero's density.
  [256, "H2", 224000],
  // Dec 11 2026 (polish 2): T1 68000 to 70000, T2 41500 to 43500, T3 21000
  // to 22000, T4 13000 to 13800. Every live drawing now carries the lash over
  // the lid fur in its own clipped layer (so a blink ends on a closed-eye
  // line), a light line beside the smile and sleep creases, and the fuller
  // cheek lift from 64px; T2's strands end in round caps instead of needles.
  // About 0.6 KB per drawing, plus 1 KB of caps at T2.
  // Dec 11 2026 (polish 3): 70000 to 71500. T1 strands end in round caps
  // (tc 0.6 to 2.4), so 160px hangs soft tips like 256px and 92px, not teeth.
  // Dec 11 2026 (v3): 71500 to 100000, 43500 to 72000 and 22000 to 38000. A
  // standard coat is 500 to 2,400 separate hairs, each about a pixel wide, in
  // place of 60 to 220 soft clumps; the eye's markup (about 14 KB) did not
  // change. The plan's 67, 55 and 24.5 KB left that markup out.
  [160, "S1", 115000],
  [92, "S2", 81500],
  // New: 64px is a tier of its own (S3).
  [64, "S3", 52000],
  // 2026-12-12 (v3 hillclimb 2): 39000 to 46000. The 40px coat is a denser,
  // softer primary coat and rim fringe (spacing 28 to 22 units), so it reads
  // plush like 92px rather than lone pale whiskers over a dark base.
  // 2026-12-12 (v3 hillclimb 3): 46000 to 47500. The under-fuzz is packed
  // closer (spacing 46 to 34 units), so no gap between roots shows under the
  // lit flank as silver streaks.
  [40, "S4", 47500],
  // New: the cursor's tier (X1). Then 28px (X2): 14100 to 13800, fewer, finer
  // tufts than v2's bold locks, and an undercoat path a third the points.
  [32, "X1", 15600],
  // 2026-12-12 (v3 hillclimb 2): X2 13800 to 14000. The lid fur's feather
  // fades over four stops (a two-stop fade left a ring round a squint), and
  // small eyes carry their lid tilt factor (--av-tk): about 450 bytes.
  [28, "X2", 14000],
]

check("every coat tier stays under its byte cap, and a cursor image under 14,000 characters", () => {
  for (const form of AVATAR_FORMS) {
    for (const [size, name, cap] of TIER_CAP) {
      const svg = size === 1024 ? avatarSvg({ form, tile: true, size, id: "b" }) : avatarSvg({ form, size, id: "b" })
      const limit = form === "talk" ? cap * 1.1 : cap
      assert.ok(svg.length <= limit, `${form} ${size}px (${name}): ${svg.length} bytes, over ${Math.round(limit)}`)
    }
    for (const pressed of [false, true]) for (const scale of [1, 2]) {
      const url = avatarCursor(form, pressed, HEX, scale).url
      assert.ok(url.length <= 14000, `${form} pressed=${pressed} @${scale}: ${url.length} characters`)
    }
  }
})

{
  // A fresh module instance, so no coat is cached.
  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: { contents: `export * from "./src/core/avatar.ts"\nexport { accentRamp } from "./src/core/accent-colors.ts"\n// ${Date.now()}`, resolveDir: ROOT, loader: "ts" },
    absWorkingDir: ROOT,
    bundle: true,
    format: "esm",
    platform: "neutral",
    write: false,
    logLevel: "warning",
  })
  const fresh = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)
  const time = (fn) => {
    const t = performance.now()
    fn()
    return performance.now() - t
  }
  // The first call also compiles the module; warm the code, not the coats.
  fresh.avatarSvg({ form: "talk", size: 28, id: "w" })
  const hero = time(() => fresh.avatarSvg({ form: "point", tile: true, size: 1024, id: "h" }))
  const mid = time(() => fresh.avatarSvg({ form: "point", size: 160, id: "m" }))
  const boot = time(() => fresh.avatarSvg({ form: "point", size: 92, id: "m" }))
  check("a coat grows fast from cold: the hero under 60ms, 160px and the 92px boot avatar under 20ms each", () => {
    assert.ok(hero < 60, `the hero coat took ${hero.toFixed(1)}ms`)
    assert.ok(mid < 20, `the 160px coat took ${mid.toFixed(1)}ms`)
    assert.ok(boot < 20, `the 92px coat took ${boot.toFixed(1)}ms`)
  })
}

/**
 * The hairs in one path's text (tile units, before any group's translate): a
 * needle is a filled spindle (`M|m x y q c t q c b z`), a hairline a
 * stroked quadratic (`M|m x y q c t`) or an S of two (`… t x y`). Each
 * gives its root, its tip, every point it is written with and, for a needle,
 * its widest width.
 */
function hairsOf(d) {
  const tok = d.match(/[MmqtzZ]|-?\d*\.?\d+/g)
  const list = []
  let i = 0
  let px = 0
  let py = 0
  const num = () => Number(tok[i++])
  while (i < tok.length) {
    const c = tok[i++]
    assert.ok(c === "M" || c === "m", `a hair starts with ${c}`)
    const root = c === "M" ? { x: num(), y: num() } : { x: px + num(), y: py + num() }
    assert.equal(tok[i++], "q", "a hair is a quadratic")
    const c1 = { x: root.x + num(), y: root.y + num() }
    const tip = { x: root.x + num(), y: root.y + num() }
    if (tok[i] === "q") {
      i++
      const c2 = { x: tip.x + num(), y: tip.y + num() }
      const end = { x: tip.x + num(), y: tip.y + num() }
      assert.equal(tok[i++], "z", "a needle closes")
      list.push({ kind: "needle", root, tip, width: Math.hypot(c1.x - c2.x, c1.y - c2.y) / 2, pts: [root, c1, tip, c2, end] })
      px = root.x
      py = root.y
    } else if (tok[i] === "t") {
      i++
      const end = { x: tip.x + num(), y: tip.y + num() }
      list.push({ kind: "hair", root, tip: end, pts: [root, c1, tip, end] })
      px = end.x
      py = end.y
    } else {
      list.push({ kind: "hair", root, tip, pts: [root, c1, tip] })
      px = tip.x
      py = tip.y
    }
  }
  return list
}

/**
 * The hairs of a drawing's coat, in tile units, with every group's translate
 * applied: each with its paint (a class, or a hex in a still drawing), its
 * opacity, whether a hairline group strokes it, and the zone that sways it
 * (null for the static coat).
 */
function fibers(svg) {
  const face = svg.search(/<g transform="translate\([-\d.]+ [-\d.]+\) rotate\(/)
  const out = []
  const stack = []
  for (const m of svg.slice(0, face).matchAll(/<g\b([^>]*)>|<\/g>|<path\b([^>]*)\/>/g)) {
    if (m[0] === "</g>") {
      stack.pop()
      continue
    }
    if (m[1] !== undefined) {
      const tr = /transform="translate\(([-\d.]+) ([-\d.]+)\)"/.exec(m[1])
      const hairs = /stroke-width="([\d.]+)px" stroke-opacity="([\d.]+)"/.exec(m[1])
      stack.push({ x: tr ? Number(tr[1]) : 0, y: tr ? Number(tr[2]) : 0, zone: /de-av-fur-(\w)/.exec(m[1])?.[1], width: hairs ? Number(hairs[1]) : undefined, opacity: hairs ? Number(hairs[2]) : undefined })
      continue
    }
    if (/\bid="/.test(m[2])) continue
    const d = /\sd="([^"]+)"/.exec(m[2])?.[1]
    if (!d) continue
    const ox = stack.reduce((sum, g) => sum + g.x, 0)
    const oy = stack.reduce((sum, g) => sum + g.y, 0)
    const zone = stack.map((g) => g.zone).filter(Boolean).pop() ?? null
    const group = stack.filter((g) => g.width !== undefined).pop()
    const paint = /class="([^"]+)"/.exec(m[2])?.[1] ?? /(?:fill|stroke)="(#[0-9a-f]+)"/i.exec(m[2])[1]
    const alpha = /fill-opacity="([\d.]+)"/.exec(m[2])
    const at = (p) => ({ x: p.x + ox, y: p.y + oy })
    for (const h of hairsOf(d)) out.push({ ...h, root: at(h.root), tip: at(h.tip), pts: h.pts.map(at), zone, paint, stroked: !!group, opacity: group ? group.opacity : alpha ? Number(alpha[1]) : 1 })
  }
  return out
}

check("neighboring hairs lie the same way: the groom is a flow, not noise", () => {
  for (const form of AVATAR_FORMS) {
    // 160px is S1: about 2,400 separate needles and hairlines.
    const hairs = fibers(avatarSvg({ form, size: 160, id: "g" }))
    assert.ok(hairs.length >= 400, `${form}: ${hairs.length} hairs`)
    let sum = 0
    let pairs = 0
    const dir = (h) => Math.atan2(h.tip.y - h.root.y, h.tip.x - h.root.x)
    for (const a of hairs)
      for (const b of hairs) {
        if (a === b || Math.abs(a.root.x - b.root.x) > 45 || Math.hypot(a.root.x - b.root.x, a.root.y - b.root.y) > 45) continue
        let d = Math.abs(dir(a) - dir(b)) % (2 * Math.PI)
        if (d > Math.PI) d = 2 * Math.PI - d
        sum += d
        pairs++
      }
    // The tip, the tail and the feet gather their hair to a point, and the
    // hair parts round each eye, so neighbors there differ by design; a coat of
    // random directions measures over 40°.
    const mean = ((sum / pairs) * 180) / Math.PI
    assert.ok(mean < 16, `${form}: neighbor hairs differ by ${mean.toFixed(1)}° on average`)
  }
})

/** The undercoat's outline, as points: the body's edge (a few units inside it). */
function underOutline(svg) {
  const d = /<path id="[^"]+u" fill="url\(#[^"]+v\)" d="([^"]+)"/.exec(svg)[1]
  return [...d.matchAll(/[MQ]([-\d.]+) ([-\d.]+)(?: ([-\d.]+) ([-\d.]+))?/g)].map((m) => (m[3] === undefined ? { x: +m[1], y: +m[2] } : { x: +m[3], y: +m[4] }))
}
const inside = (p, poly) => {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (poly[i].y > p.y !== poly[j].y > p.y && p.x < ((poly[j].x - poly[i].x) * (p.y - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c
  return c
}
const nearest = (p, poly) => Math.min(...poly.map((q) => Math.hypot(q.x - p.x, q.y - p.y)))
const outside = (p, poly) => (inside(p, poly) ? 0 : nearest(p, poly))
const unitsPerPx = (svg, size) => Number(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/.exec(svg)[1]) / size

check("small coats keep their outline: no hair reaches more than 3.5px past the body at 28, 32, 36 and 40px", () => {
  for (const form of AVATAR_FORMS) {
    for (const size of [28, 32, 36, 40]) {
      const svg = avatarSvg({ form, size, id: "o" })
      const poly = underOutline(svg)
      const far = Math.max(...fibers(svg).map((h) => outside(h.tip, poly)))
      // The tile units one pixel shows, snapped up as the tiers snap them, plus a tip's width.
      const u = [4, 5, 6.4, 8, 10, 12.5, 16, 20, 25, 32, 40].find((s) => s >= unitsPerPx(svg, size))
      assert.ok(far <= 3.5 * u + 24, `${form} ${size}px: a hair reaches ${(far / u).toFixed(1)}px past the body`)
    }
  }
})

// v3 (Dec 11 2026): the coat is fine hair at every size. v2's coarse tiers
// drew each lock as one soft envelope 4.8px wide at 92px; a hair is now about
// a pixel at most at its widest, and a coat holds hundreds to thousands of them.
check("every tier grows fine hair: many separate hairs, and no needle wider than about a pixel", () => {
  // [size, hairs on the point at least, widest needle's median in px at most]
  const TIERS = [
    [256, 4000, 1.6],
    [160, 1500, 1.6],
    [92, 1000, 1.3],
    [64, 600, 1.3],
    [40, 300, 0.9],
    [32, 80, 1.0],
    [28, 70, 1.0],
  ]
  for (const form of AVATAR_FORMS) {
    const hero = fibers(avatarSvg({ form, tile: true, size: 1024, id: "d" }))
    assert.ok(hero.length >= 8000, `${form} hero: ${hero.length} hairs`)
    const heroW = hero.filter((h) => h.kind === "needle").map((h) => h.width)
    assert.ok(Math.max(...heroW) <= 6, `${form} hero: a needle ${Math.max(...heroW)} units wide`)
    for (const [size, least, cap] of TIERS) {
      const svg = avatarSvg({ form, size, id: "d" })
      const hairs = fibers(svg)
      const where = `${form} ${size}px`
      assert.ok(hairs.length >= least, `${where}: ${hairs.length} hairs`)
      const u = unitsPerPx(svg, size)
      const widths = hairs.filter((h) => h.kind === "needle").map((h) => h.width / u).sort((a, b) => a - b)
      const median = widths[widths.length >> 1]
      assert.ok(median <= cap, `${where}: the median needle is ${median.toFixed(2)}px wide`)
      assert.ok(widths[widths.length - 1] <= 1.5 * cap, `${where}: a needle is ${widths[widths.length - 1].toFixed(2)}px wide`)
      // Hairlines too: the soft under-fuzz at most 1.4px, and a guard hair or
      // a wisp (opaque from 0.78, or faint under 0.5) at most 0.75px.
      for (const m of svg.slice(0, svg.search(/rotate\(-?[\d.]+\) scale/)).matchAll(/stroke-width="([\d.]+)px" stroke-opacity="([\d.]+)"/g)) {
        const px = Number(m[1]) / u
        const fine = Number(m[2]) >= 0.78 || Number(m[2]) <= 0.5
        assert.ok(px <= (fine ? 0.75 : 1.4), `${where}: a ${px.toFixed(2)}px hairline at ${m[2]}`)
      }
    }
  }
})

// The rim sways in four zones over a static coat (.local/avatar-v3/winning-plan.md 2.1).
check("rim hair sways by its root over a static coat that reaches the rim, so a sway, a fluff or a startle opens no seam", () => {
  for (const form of AVATAR_FORMS) {
    for (const size of [40, 64, 92, 160, 256, 512]) {
      const svg = avatarSvg({ form, size, id: "s" })
      const where = `${form} ${size}px`
      const poly = underOutline(svg)
      const hairs = fibers(svg)
      const zoned = hairs.filter((h) => h.zone)
      const fixed = hairs.filter((h) => !h.zone)
      for (const key of ["a", "b", "c", "d"]) assert.ok(zoned.filter((h) => h.zone === key).length >= 10, `${where}: zone ${key} holds almost no hair`)
      // A zone takes a hair by its root, and only rim roots: one rooted deep in
      // the coat would lift away from static neighbors and part the coat.
      const deepest = Math.max(...zoned.map((h) => (inside(h.root, poly) ? nearest(h.root, poly) : 0)))
      assert.ok(deepest <= 50, `${where}: a swaying hair is rooted ${deepest.toFixed(0)} units inside the rim`)
      // From every point of the rim, static hair lies within about two of the
      // worst sway (5.2° at 150 units, or a startle's 1.045 and 3°: 14.6 units),
      // so the undercoat's edge never shows when the rim lifts.
      let gap = 0
      for (const p of poly) {
        let best = Infinity
        for (const h of fixed) best = Math.min(best, Math.hypot(p.x - h.tip.x, p.y - h.tip.y), Math.hypot(p.x - h.root.x, p.y - h.root.y))
        gap = Math.max(gap, best)
      }
      assert.ok(gap <= Math.max(30, 2.25 * unitsPerPx(svg, size)), `${where}: the static coat stops ${gap.toFixed(0)} units short of the rim`)
    }
  }
  // The reactions keep every zone near rest: a fluff turns, a startle and a settle grow 5% at most.
  const css = avatarCss()
  for (const name of ["fluff", "startle", "settle"]) for (const m of new RegExp(`@keyframes de-av-${name}\\{([^]*?)\\}\\}`).exec(css)[1].matchAll(/rotate\(calc\(var\(--av-sd\)\*(-?[\d.]+)deg\)\)/g)) assert.ok(Math.abs(Number(m[1])) <= 5, `${name} turns the rim ${m[1]}°`)
})

check("a live drawing has the hover layer, four swaying zones and their reactions from 40px up, and no zone at 28px", () => {
  for (const form of AVATAR_FORMS) {
    for (const options of [{ size: 40 }, { size: 92 }, { size: 160 }, { tile: true, size: 1024 }]) {
      const svg = avatarSvg({ form, id: "z", ...options })
      const where = `${form} ${options.size}px`
      assert.match(svg, /<g class="de-av-body"[^>]*><g class="de-av-hover" style="transform-origin:[-\d.]+px [-\d.]+px">/, `${where}: no hover layer inside the body`)
      for (const key of ["a", "b", "c", "d"]) {
        const zone = new RegExp(`<g transform="translate\\([-\\d.]+ [-\\d.]+\\)"><g class="de-av-fur de-av-fur-${key}" style="--av-sw:-?[\\d.]+deg;--av-lag:[\\d.]+s;--av-sd:-?1"><g class="de-av-fx"><path`)
        assert.match(svg, zone, `${where}: zone ${key} is missing or empty`)
      }
    }
    const small = avatarSvg({ form, size: 28, id: "z" })
    assert.match(small, /class="de-av-hover"/)
    assert.doesNotMatch(small, /de-av-fur/, `${form} 28px: a 28px coat has nothing to sway`)
    // A still drawing has the same geometry and no class or custom property on it.
    const still = avatarSvg({ form, size: 92, id: "z", tones })
    assert.doesNotMatch(still, /de-av-(hover|fur|fx|side)|--av-/)
  }
})

check("brow and cheek tufts are coat fur in coat tones over each eye, live and still", () => {
  for (const form of AVATAR_FORMS) {
    const live = avatarSvg({ form, size: 96, id: "t" })
    for (const part of ["brow-l", "brow-r", "cheek-l", "cheek-r"]) assert.match(live, new RegExp(`<g class="de-av-(brow|cheek) de-av-${part}"><path class="de-av-k[3-6]00"`), `${form}: no ${part}`)
    const still = avatarSvg({ form, size: 96, id: "t", tones })
    // The brow turns about the eye's middle (69.6 under its own origin), so a tilt never swings it into the white.
    assert.equal((still.match(/<g transform="translate\(0 -69\.6\)"><g transform="translate\(0 -?[\d.]+\) rotate\(-?[\d.]+ 0 69\.6\)"><path fill="#/g) ?? []).length, 2, `${form}: the still brows`)
    assert.equal((still.match(/<g transform="translate\(0 65\)"><g transform="translate\(0 -?[\d.]+\)(?: scale\([\d.]+\))?"><path fill="#/g) ?? []).length, 2, `${form}: the still cheeks`)
    // Never ink: a brow tuft is fur, not a drawn brow.
    assert.doesNotMatch(live.slice(live.indexOf("de-av-brow")), /de-av-brow[^"]*"><path class="de-av-ink"/)
  }
})

check("the coat sprite holds exactly the coat an inline drawing writes, and a drawing that points at it writes none", () => {
  for (const form of AVATAR_FORMS) {
    for (const options of [{ size: 112 }, { tile: true, size: 88 }]) {
      const inline = avatarSvg({ form, id: "i", ...options })
      const linked = avatarSvg({ form, id: "i", coatRef: "k", ...options })
      const sprite = avatarCoatSprite({ form, ...options }, "k")
      // Needles (fills) and hairlines (strokes, in their width and opacity groups), in order.
      const HAIR = /<g fill="none" stroke-linecap="round" stroke-width="[\d.]+px" stroke-opacity="[\d.]+">|<path class="(de-av-(?:t-)?k\d+)"(?: fill-opacity="[\d.]+")? d="([^"]+)"/g
      const coatOf = (svg) => [...svg.slice(0, svg.search(/<g transform="translate\([-\d.]+ [-\d.]+\) rotate\(/)).matchAll(HAIR)].map((m) => (m[1] ? m[1] + m[2] : m[0]))
      const spriteCoat = [...sprite.matchAll(HAIR)].map((m) => (m[1] ? m[1] + m[2] : m[0]))
      assert.ok(spriteCoat.some((p) => p.startsWith("de-av-t-")) && spriteCoat.some((p) => /^de-av-k/.test(p)), `${form} ${options.size}px: the sprite lacks needles or hairlines`)
      assert.doesNotMatch(sprite, /url\(#/, `${form} ${options.size}px: a sprite gradient would read the tones where the sprite sits`)
      assert.deepEqual(spriteCoat, coatOf(inline), `${form} ${options.size}px: the sprite is not the inline coat`)
      assert.deepEqual(coatOf(linked), [], `${form} ${options.size}px: a linked drawing still writes coat paths`)
      // The sheen lies inside the coat, in each lock's own band (Dec 11 2026).
      for (const name of ["back", "a", "b", "c", "d", "coat", "wisps"]) {
        assert.ok(sprite.includes(`<g id="k-${name}">`), `${form}: the sprite has no ${name}`)
        assert.ok(linked.includes(`<use href="#k-${name}"/>`), `${form}: the drawing does not use ${name}`)
      }
      assert.ok(sprite.startsWith('<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>'))
      // The undercoat, the eyes and their gradients stay in the drawing.
      assert.ok(linked.includes('<path id="iu" fill="url(#iv)"') && linked.includes('id="ilt"'))
    }
    // With tones there is no stylesheet to fill a sprite: the option is ignored.
    assert.equal(avatarSvg({ form, size: 112, id: "i", tones, coatRef: "k" }), avatarSvg({ form, size: 112, id: "i", tones }))
  }
})

const TONES = ["ink", "k50", "k100", "k200", "k300", "k400", "k500", "k600", "k700", "k800", "k900"]

check("a live drawing paints only with classes or white, its tile and every hairline included, and the stylesheet styles each tone class it uses", () => {
  const css = avatarCss()
  for (const tone of TONES) assert.ok(css.includes(`.de-av-t-${tone}{stroke:var(--de-av-${tone},`), `no stroke rule for ${tone}`)
  assert.match(css, /\.de-av-floor\{fill:#05060c\}/)
  for (const form of AVATAR_FORMS) {
    for (const options of [{ size: 28 }, { size: 32 }, { size: 40 }, { size: 92 }, { size: 160 }, { size: 256 }, { tile: true, size: 1024 }]) {
      for (const emotion of ["idle", "happy", "oops"]) {
        const where = `${form} ${options.size}px ${emotion}`
        const svg = avatarSvg({ form, emotion, id: "c", ...options }).replace(/<(?:stop|feFlood)[^>]*>/g, "")
        assert.doesNotMatch(svg, /\s(?:fill|stroke)="#(?!fff")[0-9a-f]{3,8}"/i, `${where}: a literal hue`)
        for (const m of svg.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(" ")) if (/^de-av-(?:t-|s-)?(?:k\d+|ink)$/.test(c)) assert.ok(css.includes(`.${c}{`), `${where}: no rule for ${c}`)
        // Every hairline is a path stroked by a tone class in a group that fills nothing:
        // a fill class on it would beat the group's fill="none".
        const groups = [...svg.matchAll(/<g fill="none" stroke-linecap="round" stroke-width="[\d.]+px" stroke-opacity="[\d.]+">((?:<path [^>]*\/>)+)<\/g>/g)]
        assert.ok(groups.length >= 1, `${where}: no hairline group`)
        for (const g of groups) for (const p of g[1].matchAll(/<path ([^>]*)\/>/g)) assert.match(p[1], /^class="de-av-t-k\d+" d="[^"]+"$/, `${where}: a hairline painted otherwise`)
      }
    }
  }
})

check("every accent paints a still drawing from its own ramp alone: each fill, stroke and stop is a ramp hex or white", () => {
  for (const hex of ["#4a5df9", "#f5b700", "#12a5b8", "#e5484d", "#8b5cf6", "#ec4899", "#22a06b", "#f97316"]) {
    const ramp = accentRamp(hex)
    const allowed = new Set([...TONES.map((t) => ramp[t].toLowerCase()), "#fff"])
    for (const form of AVATAR_FORMS) {
      for (const options of [{ size: 28 }, { size: 40 }, { size: 92 }, { size: 256 }]) {
        for (const emotion of ["idle", "sleep", "greet"]) {
          const svg = avatarSvg({ form, emotion, tones: ramp, id: "p", ...options })
          const where = `${hex} ${form} ${options.size}px ${emotion}`
          assert.doesNotMatch(svg, /class="de-av-(?:t-|s-)?(?:k\d+|ink)"|var\(/, `${where}: a class or a property in a still drawing`)
          for (const m of svg.matchAll(/\s(?:fill|stroke|stop-color)="(#[0-9a-f]+)"/gi)) assert.ok(allowed.has(m[1].toLowerCase()), `${where}: ${m[1]} is not on the ramp`)
          // Its hairlines carry their tone as a stroke, in groups that fill nothing.
          assert.ok(fibers(svg).some((h) => h.stroked && allowed.has(h.paint.toLowerCase())), `${where}: no hairline in a ramp tone`)
        }
      }
    }
  }
})

// The tilted oops lid read as a comb of dark teeth: lid fur ran 4 units past
// the lid's edge onto the white (.local/avatar-v3/winning-plan.md 3.1).
check("lid fur never crosses the lid's edge: every point of a top lid's fur lies 2 units above it in oops, think and look at 96 and 256px", () => {
  const edgeTop = (x) => -62 + 14 * (x / 82) ** 2
  for (const form of AVATAR_FORMS) {
    for (const emotion of ["oops", "think", "look"]) {
      for (const size of [96, 256]) {
        const svg = avatarSvg({ form, emotion, size, tones, id: "m" })
        const where = `${form} ${emotion} ${size}px`
        const lids = [...svg.matchAll(/<g mask="url\(#mf[01]\)"><g><g transform="rotate\(-?[\d.]+\) translate\(0 -?[\d.]+\)">/g)]
        assert.equal(lids.length, 2, `${where}: top lid fur`)
        for (const lid of lids) {
          // The lid group's own content, to its closing tag.
          let depth = 1
          let end = lid.index + lid[0].length
          for (const m of svg.slice(end).matchAll(/<g[\s>]|<\/g>/g)) {
            depth += m[0] === "</g>" ? -1 : 1
            if (!depth) {
              end += m.index
              break
            }
          }
          const body = svg.slice(lid.index + lid[0].length, end)
          let count = 0
          for (const m of body.matchAll(/\sd="([^"]+)"/g))
            for (const h of hairsOf(m[1]))
              for (const p of h.pts) {
                count++
                assert.ok(p.y <= edgeTop(p.x) - 2 + 1e-9, `${where}: lid fur at ${p.x}, ${p.y}, past the edge at ${edgeTop(p.x).toFixed(1)}`)
              }
          assert.ok(count > 200, `${where}: a lid with ${count} fur points`)
          // The fringe over the edge is whisper-fine hairlines, never a fill.
          assert.match(body, /<g fill="none" stroke-linecap="round" stroke-width="[\d.]+px" stroke-opacity="0\.55">/, `${where}: no whisper fringe`)
        }
      }
    }
  }
  // A shut lid carries whisper strokes laid along its dome, under the crease's ink.
  const shut = avatarSvg({ form: "point", emotion: "sleep", size: 96, tones, id: "m" })
  assert.equal((shut.match(/stroke-opacity="0\.45"/g) ?? []).length, 2, "the shut lids have no whisper strokes")
})

check("the eye polish: a feathered lash, a velvety lid shadow, and an iris with depth down to 40px while a small eye stays crisp", () => {
  for (const size of [256, 96, 40]) {
    const svg = avatarSvg({ form: "point", size, id: "e" })
    const hero = size >= 256
    const where = `${size}px`
    assert.ok(svg.includes('<circle r="31" fill="url(#eir)"/><path d="M'), `${where}: no striations after the iris`)
    assert.match(svg, new RegExp(`<path d="[^"]+" fill="none" class="de-av-t-k300" stroke-width="${hero ? 0.9 : 1.4}" opacity="${hero ? 0.22 : 0.16}"/>`), `${where}: striations`)
    assert.equal(svg.includes('<circle r="21.5" fill="none" class="de-av-t-k200"'), hero, `${where}: the collarette is a hero's alone`)
    assert.match(svg, /<g class="de-av-core"><circle r="[\d.]+" class="de-av-ink"\/><circle r="[\d.]+" fill="url\(#epu\)"\/><\/g>/, `${where}: no lit rim round the pupil`)
    assert.ok(svg.includes('class="de-av-lid-edge" fill="url(#elh)" d="M-82-48Q0-76 82-48Q0-64-82-48Z"'), `${where}: the lash is not feathered`)
    assert.match(svg, /<radialGradient id="elh" gradientUnits="userSpaceOnUse" cx="0" cy="185" r="247"><stop offset="0.97" class="de-av-s-k900" stop-opacity="0.55"\/><stop offset="1" class="de-av-s-k900" stop-opacity="0"\/>/)
    assert.ok(svg.includes('fill="url(#els)" d="M-82-50Q0-78 82-50L82-16Q0-42-82-16Z"'), `${where}: the lid's shadow is not the deep velvety one`)
    // The hero's shadow is radial from the lid's middle (hillclimb 4): an even
    // linear band read flat on the sphere at the close-up.
    assert.match(svg, hero ? /<radialGradient id="els" cx="\.5" cy="0" r="\.7"><stop offset="0" class="de-av-s-k900" stop-opacity="0\.44"\/><stop offset="0\.3"[^>]*\/><stop offset="0\.65"[^>]*\/><stop offset="1"[^>]*stop-opacity="0"\/>/ : /<linearGradient id="els"[^>]*><stop offset="0" class="de-av-s-k900" stop-opacity="0\.32"\/><stop offset="0\.3"[^>]*\/><stop offset="0\.65"[^>]*\/><stop offset="1"[^>]*stop-opacity="0"\/>/, `${where}: the lid's shadow gradient`)
    // The hero's caustic glows from inside the eye.
    assert.equal(/<radialGradient id="eca"[^>]*><stop offset="0" class="de-av-s-k100" stop-opacity="0.8"\/>/.test(svg), hero, `${where}: the caustic`)
  }
  for (const size of [36, 28]) {
    const svg = avatarSvg({ form: "point", size, id: "e" })
    assert.doesNotMatch(svg, /url\(#epu\)|class="de-av-t-k300" stroke-width="(0\.9|1\.4)"|<circle r="21\.5"/, `${size}px: a small eye has iris detail`)
    assert.ok(svg.includes('class="de-av-lid-edge de-av-k900" opacity="0.5" d="M-82-48Q0-76 82-48Q0-64-82-48Z"'), `${size}px: a small eye's lash is not the crisp crescent`)
  }
})

check("the lids are curved fur at every level: their gradients and their fur, and no rectangle", () => {
  for (const form of AVATAR_FORMS) {
    for (const options of [{ tile: true, size: 1024 }, { size: 160 }, { size: 92 }, { size: 40 }, { size: 36 }, { size: 28 }, { size: 20 }]) {
      const svg = avatarSvg({ form, id: "q", ...options })
      const where = `${form} ${options.size}px`
      assert.ok(svg.includes('<radialGradient id="qlt" gradientUnits="userSpaceOnUse"') && svg.includes('<radialGradient id="qlb" gradientUnits="userSpaceOnUse"'), `${where}: no lid gradient`)
      // The lid's shape, then its fur in a feathered mask that repeats the lid's motion.
      for (const side of ["l", "r"]) {
        assert.match(svg, new RegExp(`<g class="de-av-lid de-av-lid--${side}">(<path class="de-av-lid-edge" fill="url\\(#qls\\)" d="[^"]+"/>)?<path fill="url\\(#qlt\\)" d="M-82-260H82V-48Q0-76-82-48Z"/>`), `${where}: the ${side} top lid has no curved shape`)
        assert.match(svg, new RegExp(`<g mask="url\\(#qf[01]\\)"><g class="de-av-blink"><g class="de-av-lid de-av-lid--${side}"><path class="de-av-k[1-7]00"`), `${where}: the ${side} top lid has no fur`)
      }
      assert.equal((svg.match(/<g class="de-av-lid de-av-lid--b"><path fill="url\(#qlb\)" d="M-82 260H82V72Q0 48-82 72Z"\/>/g) ?? []).length, 2, `${where}: the cheek mounds`)
      assert.doesNotMatch(svg.slice(svg.indexOf("de-av-side-l")), /<rect /, `${where}: a lid is a rectangle`)
    }
  }
})

check("the eyes simplify by level: a jewel iris down to 40px, a dark disc below, and the pupil grows to stay readable", () => {
  const eye = (size) => avatarSvg({ form: "point", size, id: "e" })
  for (const size of [256, 96, 40]) {
    const svg = eye(size)
    assert.ok(svg.includes('<circle r="31" fill="url(#eir)"/>') && svg.includes('fill="url(#eca)"') && svg.includes("de-av-sparkle"), `${size}px: not the full eye`)
  }
  assert.ok(eye(36).includes('<circle r="31" class="de-av-k800"/>') && eye(36).includes('fill="url(#eca)"'), "36px: not the small-a eye")
  assert.ok(eye(28).includes('<circle r="31" class="de-av-k900"/>') && !eye(28).includes("url(#eca)"), "28px: not the small-b eye")
  const core = (size) => Number(/<g class="de-av-core"><circle r="([\d.]+)"/.exec(eye(size))[1])
  assert.ok(core(256) < core(96) && core(96) < core(36) && core(36) < core(28), "the pupil does not grow as the eye shrinks")
  // No hard-coded sclera hue: the rim takes the accent ramp.
  // The white darkens into its socket at the rim: the fur's contact shadow.
  assert.match(eye(96), /<radialGradient id="ee"[^>]*><stop offset="0" stop-color="#fff"\/><stop offset="0.5" stop-color="#fff"\/><stop offset="0.74" class="de-av-s-k50"\/>[^]*?<stop offset="1" class="de-av-s-k400"\/>/)
  assert.doesNotMatch(avatarSvg({ form: "point", size: 256, id: "e", tones }), /#f4f6ff|#d3daf6/i)
})

check("avatarCursor keeps its hot spot inside the 32px box, near the right corner for each form", () => {
  for (const form of AVATAR_FORMS) {
    for (const pressed of [false, true]) {
      const a = avatarCursor(form, pressed, HEX)
      const b = avatarCursor(form, pressed, HEX)
      assert.deepEqual(a, b, `${form} pressed=${pressed}: the same on a second call`)
      assert.ok(Number.isInteger(a.x) && Number.isInteger(a.y), "whole pixels")
      assert.ok(a.x >= 0 && a.x <= 31 && a.y >= 0 && a.y <= 31, `${form} pressed=${pressed}: inside the box (${a.x} ${a.y})`)
      assert.ok(a.url.startsWith("data:image/svg+xml,"), "a data URL")
      if (form === "point") assert.ok(a.x <= 8 && a.y <= 8, `point: near the top left (${a.x} ${a.y})`)
      else assert.ok(a.x <= 8 && a.y >= 24, `talk: near the bottom left (${a.x} ${a.y})`)
    }
  }
  assert.notEqual(avatarCursor("point", true, HEX).url, avatarCursor("point", false, HEX).url, "pressed is a different frame")
})

check("avatarGlyph returns closed paths on the 24 grid for both forms", () => {
  for (const form of AVATAR_FORMS) {
    const glyph = avatarGlyph(form)
    const paths = [glyph.body, ...glyph.eyes, ...glyph.shut]
    assert.equal(glyph.eyes.length, 2)
    assert.equal(glyph.shut.length, 2)
    for (const d of paths) {
      assert.ok(/^M[^]*Z$/.test(d), `${form}: path is M…Z: ${d.slice(0, 40)}`)
      assert.ok(!/[^MLCQZ0-9.,\s-]/.test(d), `${form}: only absolute commands`)
      const numbers = d.match(/-?\d+(?:\.\d+)?/g).map(Number)
      assert.ok(numbers.length > 0 && numbers.every((n) => n >= 0 && n <= 24), `${form}: every coordinate is inside 0..24`)
    }
    assert.ok((glyph.body.match(/M/g) ?? []).length >= 1)
  }
})

check("avatarClientJs parses and holds no backtick and no backslash", () => {
  const js = avatarClientJs()
  assert.doesNotThrow(() => new Function(js))
  assert.ok(!js.includes("`"), "no backtick")
  assert.ok(!js.includes("\\"), "no backslash")
  assert.ok(js.includes("window.deAvatar"))
})

check("avatarClientJs watches every avatar and pauses its loops off screen and in a hidden document, with no timer", () => {
  const js = avatarClientJs()
  assert.ok(js.includes("IntersectionObserver") && js.includes("visibilitychange") && js.includes("data-av-paused"), "no pause")
  assert.match(js, /window\.deAvatar=\{set:set,play:play,look:look,watch:watch\}/)
  assert.doesNotMatch(js.replace(/__avT=setTimeout/g, ""), /setTimeout|setInterval|requestAnimationFrame/, "the pause polls")
  // Run it against a stub document: an avatar out of view, then a hidden page.
  const attrs = new Map()
  const node = { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k) }
  let observed = null
  let visibility = null
  const doc = { hidden: false, querySelectorAll: () => [node], addEventListener: (type, fn) => type === "visibilitychange" && (visibility = fn) }
  class IO {
    constructor(fn) {
      observed = fn
    }
    observe() {}
  }
  const window = { IntersectionObserver: IO }
  new Function("window", "document", "IntersectionObserver", js)(window, doc, IO)
  assert.equal(typeof window.deAvatar.watch, "function")
  observed([{ target: node, isIntersecting: false }])
  assert.ok(attrs.has("data-av-paused"), "off screen, the loops run on")
  observed([{ target: node, isIntersecting: true }])
  assert.ok(!attrs.has("data-av-paused"), "back on screen, the loops stay paused")
  doc.hidden = true
  visibility()
  assert.ok(attrs.has("data-av-paused"), "in a hidden document, the loops run on")
})

check("the generated icon files are fresh", () => {
  const run = spawnSync(process.execPath, [path.join(ROOT, "tools", "build-avatar.mjs"), "--check"], { cwd: ROOT, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr || run.stdout)
})

check("mark.svg equals the tab icon, and the plugin logo equals the 192px icon", () => {
  assert.ok(read("desktop/mac/icons/mark.svg").equals(read("runtime/favicon.svg")), "icons/mark.svg is a copy of runtime/favicon.svg")
  assert.ok(read("plugin/assets/icon.png").equals(read("desktop/mac/icons/icon-192.png")), "plugin/assets/icon.png is a copy of icons/icon-192.png")
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
