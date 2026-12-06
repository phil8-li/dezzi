/**
 * The avatar's reference pages build and stay whole.
 *
 * `tools/avatar-gallery.mjs` writes the avatar design system and the brand
 * guide from `src/core/avatar.ts`. They are published as sandboxed artifacts,
 * so each must be one file that asks the network for nothing. This runs the
 * generator as a person would and checks what it wrote: every section, every
 * emotion and accent color, and one row per moment of the interaction map.
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
const out = path.join(root, ".demos", "avatar")

let passed = 0
let failed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

console.log("\nThe avatar gallery")

// The lists the pages must hold, written out here so a page cannot drop one quietly.
const SYSTEM = ["Character", "Levels of detail", "The eye rig", "Emotions", "Interactions", "Motion rules", "Cursor and glyph", "Color", "Use it right"]
const BRAND = ["The mark", "Meaning", "Construction", "Clear space and minimum size", "Color", "On backgrounds", "The two forms", "Name and words", "Do not", "Files"]
const EMOTIONS = ["idle", "look", "press", "think", "happy", "oops", "sleep", "greet"]
const ACCENTS = ["indigo", "red", "orange", "yellow", "green", "teal", "violet", "pink"]
const MOMENTS = [
  "App icon, tab icon, plugin logo",
  "Launch",
  "Offline page",
  "Waiting for an app",
  "Accent color setting",
  "Toolbar: Inspect",
  "Cursor: Inspect",
  "Cursor: Notes",
  "Writing a note",
  "Editor hidden",
  "No notes yet",
]

for (const file of ["index.html", "brand.html"]) fs.rmSync(path.join(out, file), { force: true })
let pages = {}
check("node tools/avatar-gallery.mjs writes both pages", () => {
  execFileSync(process.execPath, [path.join(root, "tools", "avatar-gallery.mjs")], { cwd: root, stdio: "pipe" })
  for (const file of ["index.html", "brand.html"]) {
    assert.ok(fs.existsSync(path.join(out, file)), `${file} was not written`)
    pages[file] = fs.readFileSync(path.join(out, file), "utf8")
  }
})

const sectionsOf = (html) => [...html.matchAll(/<section id="[^"]*" data-section="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"))
const sectionBody = (html, title) => {
  const start = html.indexOf(`data-section="${title}"`)
  assert.ok(start >= 0, `no section "${title}"`)
  const end = html.indexOf("</section>", start)
  return html.slice(start, end)
}

for (const file of ["index.html", "brand.html"]) {
  check(`${file} is self-contained: no network address, stylesheet link or image file`, () => {
    const html = pages[file]
    assert.ok(html, "the page was not written")
    assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/, "the page names a network address")
    assert.doesNotMatch(html, /<link\b/i, "the page links a file")
    assert.doesNotMatch(html, /<img\b[^>]*\bsrc="(?!data:)/i, "the page loads an image file")
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc=/i, "the page loads a script file")
    assert.doesNotMatch(html, /@import|@font-face/, "the page loads a stylesheet or a font")
  })

  check(`${file} stays under 3 MB`, () => {
    assert.ok(Buffer.byteLength(pages[file]) < 3 * 1024 * 1024, `${Buffer.byteLength(pages[file])} bytes`)
  })

  check(`${file} has the switch for all eight accent colors`, () => {
    for (const id of ACCENTS) assert.match(pages[file], new RegExp(`<input type="radio" name="accent" value="${id}"`), `no swatch for ${id}`)
    assert.match(pages[file], /window\.deAvatar=/, "the page does not drive its avatars through avatarClientJs")
  })
}

check("the design system page has its nine sections, in order", () => {
  assert.deepEqual(sectionsOf(pages["index.html"]), SYSTEM)
})

check("the brand guide has its ten sections, in order", () => {
  assert.deepEqual(sectionsOf(pages["brand.html"]), BRAND)
})

check("the Emotions section plays and describes all eight emotions", () => {
  const body = sectionBody(pages["index.html"], "Emotions")
  for (const emotion of EMOTIONS) {
    assert.match(body, new RegExp(`data-play="${emotion}"`), `no play button for ${emotion}`)
    assert.match(body, new RegExp(`data-emotion-row="${emotion}"`), `no row for ${emotion}`)
    assert.equal((body.match(new RegExp(`class="de-avatar" data-form="[a-z]+" data-emotion="${emotion}"`, "g")) || []).length, 2, `${emotion} is not shown in both forms`)
  }
})

check("the Interactions section has one row per moment, and no other moment", () => {
  const body = sectionBody(pages["index.html"], "Interactions")
  const rows = [...body.matchAll(/data-moment="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"))
  assert.deepEqual(rows, MOMENTS)
})

check("the brand guide shows the app icon in all eight accent colors", () => {
  const body = sectionBody(pages["brand.html"], "Color")
  for (const name of ["Indigo", "Red", "Orange", "Yellow", "Green", "Teal", "Violet", "Pink"]) assert.match(body, new RegExp(`The app icon in ${name}"`), `no icon in ${name}`)
})

check("the cursor section holds the four frames for every accent color", () => {
  const html = pages["index.html"]
  for (const frame of ["point", "point-press", "talk", "talk-press"]) {
    assert.equal((html.match(new RegExp(`--cur-${frame}:url\\("data:image/svg\\+xml`, "g")) || []).length, ACCENTS.length, `--cur-${frame} is not set for every accent`)
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
