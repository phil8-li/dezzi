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
const { avatarSvg, avatarCss, avatarCursor, avatarGlyph, avatarClientJs, accentRamp, AVATAR_FORMS, AVATAR_EMOTIONS } = avatar

const HEX = "#4a5df9"
const tones = accentRamp(HEX)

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

check("avatarCss has a rule for every emotion that sets something, the three loops and reduced motion", () => {
  const css = avatarCss()
  for (const emotion of AVATAR_EMOTIONS.filter((e) => e !== "idle")) {
    assert.ok(css.includes(`[data-emotion="${emotion}"]`), `a rule for ${emotion}`)
  }
  for (const loop of ["de-av-blink", "de-av-think", "de-av-breathe"]) {
    assert.ok(css.includes(`@keyframes ${loop}`), `keyframes ${loop}`)
    assert.ok(new RegExp(`animation:${loop} `).test(css), `${loop} is used`)
  }
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion"))
  assert.ok(reduced.startsWith("@media (prefers-reduced-motion"), "a reduced-motion block")
  assert.ok(/animation:none/.test(reduced) && /transition:none/.test(reduced), "it stops animation and transition")
})

/**
 * A still drawing's eye in CSS px: how many px one unit of the eye's own frame
 * is, the first pupil's offset and scale, and the arc's stroke, read from the
 * markup (`tones` writes the pose as transforms).
 */
function stillEye(form, emotion, size) {
  const svg = avatarSvg({ form, emotion, size, tones, id: "m" })
  const view = Number(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/.exec(svg)[1])
  const formScale = Number(/rotate\(-?[\d.]+\) scale\(([\d.]+)\)">/.exec(svg)[1])
  const eyeScale = Number(/<g transform="translate\([-\d.]+ [-\d.]+\) scale\(([\d.]+)\)">/.exec(svg)[1])
  const [, x, y, scale] = /<g transform="translate\(-?4 0\)"><g transform="translate\((-?[\d.]+) (-?[\d.]+)\) scale\(([\d.]+)\)">/.exec(svg)
  const arc = /stroke-width="([\d.]+)" stroke-linecap="round" opacity/.exec(svg)
  const px = eyeScale * formScale * (size / view)
  return { px, pupil: { x: Number(x) * px, y: Number(y) * px, scale: Number(scale) }, arc: arc ? Number(arc[1]) * px : null }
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
  // The loop circles that same look: it moves `translate`, which adds to the
  // pose's transform, so a change of emotion still eases the pupils.
  const css = avatarCss()
  const think = /@keyframes de-av-think\{([^]*?)\}\}/.exec(css)
  assert.ok(think, "no think keyframes")
  assert.match(think[1], /translate:/)
  assert.doesNotMatch(think[1], /transform:/, "the think loop replaces the pupils' transform, so they snap")
})

check("a closed eye's arc is about 1.6px wide at the small sizes, and the icon's 12 units from 96px up", () => {
  for (const form of AVATAR_FORMS) {
    for (const size of [20, 28, 36]) {
      const { arc } = stillEye(form, "sleep", size)
      assert.ok(arc >= 1.5, `${form} ${size}px: the sleeping arc is ${arc.toFixed(2)}px, under the pixel a 1x screen needs`)
    }
    for (const size of [96, 160]) {
      const svg = avatarSvg({ form, emotion: "sleep", size, tones, id: "m" })
      assert.match(svg, /stroke-width="12" stroke-linecap="round" opacity/, `${form} ${size}px: the arc is not the icon's`)
    }
  }
})

check("reduced motion keeps the pose and drops the press squash with every other move", () => {
  const css = avatarCss()
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion"))
  // The squash is a held transform, not an animation: the animation rule alone left it.
  assert.ok(reduced.includes(".de-avatar .de-av-body{transform:none!important}"), "the press squash shows under reduced motion")
  assert.ok(!reduced.includes(".de-av-lid") && !reduced.includes(".de-av-pupil{transform"), "reduced motion dropped a pose")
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
