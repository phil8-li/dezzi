/**
 * `dist/` ships its code without its comments, and the strip that removes them
 * cannot change a program.
 *
 * `tools/strip-js-comments.mjs` runs inside every `node build.mjs`, `--check`
 * and `--watch`. These cases pin what it must never do — join two tokens, drop
 * the line break `return` reads, touch a `/*` inside a string, template or
 * regex — and that its own proof refuses a strip that does any of that.
 *
 * Usage: node test/strip-js-comments-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { spawnSync } from "node:child_process"
import { build } from "esbuild"
import { parse } from "@babel/parser"

import { PACKAGE_DIR } from "./host.mjs"
import { cutComments, PARSER_FILE, proveSameTokens, stripJs, stripJsComments, tokenize } from "../tools/strip-js-comments.mjs"
import { TARGETS } from "../build.mjs"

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

const strip = (source, sourceType = "script") => stripJsComments(source, sourceType, "case.js")
const run = (source) => vm.runInNewContext(source)

console.log("\nThe built bundles")

const built = spawnSync(process.execPath, [path.join(PACKAGE_DIR, "build.mjs")], { cwd: PACKAGE_DIR, encoding: "utf8" })
assert.equal(built.status, 0, `node build.mjs failed:\n${built.stdout}${built.stderr}`)

const editor = fs.readFileSync(path.join(PACKAGE_DIR, "dist", "designlayer.js"), "utf8")
const editorComments = tokenize(editor, "script", "designlayer.js").comments.map(({ start, end }) => ({ start, end, text: editor.slice(start, end) }))
// What esbuild writes for a target before any strip, built in memory.
const raw = async (target) => (await build({ ...target.options, outfile: target.outfile, write: false })).outputFiles[0].text
const editorTarget = TARGETS.find((target) => target.strip)
const unstripped = await raw(editorTarget)

check("dist/designlayer.js keeps only esbuild's module markers and annotations", () => {
  const other = editorComments.filter(({ text }) => !/^\/\/ (src|node_modules)\//.test(text) && !/^(\/\* [@#]__(PURE|NO_SIDE_EFFECTS)__ \*\/|\/\/ [@#]__(PURE|NO_SIDE_EFFECTS)__)$/.test(text))
  assert.deepEqual(other.map(({ text }) => text.slice(0, 60)), [])
})

check("dist/designlayer.js keeps every module marker and annotation esbuild wrote", () => {
  for (const kind of ["// src/", "// node_modules/", "@__PURE__", "@__NO_SIDE_EFFECTS__"]) {
    const count = (text) => text.split(kind).length - 1
    assert.equal(count(editor), count(unstripped), kind)
  }
  assert.ok(editorComments.some(({ text }) => text.startsWith("// src/")), "no // src/ marker")
  assert.ok(editorComments.some(({ text }) => text.includes("@__PURE__")), "no @__PURE__ annotation")
})

check("each module marker in dist/designlayer.js still starts its own line", () => {
  for (const { start, text } of editorComments.filter(({ text }) => text.startsWith("// src/") || text.startsWith("// node_modules/"))) {
    const lineStart = editor.lastIndexOf("\n", start - 1) + 1
    assert.match(editor.slice(lineStart, start), /^[ \t]*$/, text)
  }
})

check("dist/designlayer.js has no source map, source URL, license comment or hashbang", () => {
  assert.ok(!editor.startsWith("#!"), "a hashbang")
  for (const text of ["sourceMappingURL", "sourceURL", "@license", "/*!"]) assert.ok(!editor.includes(text), text)
})

check("stripping dist/designlayer.js again changes nothing", () => {
  assert.equal(stripJsComments(editor, "script", "designlayer.js"), editor)
})

check("dist/designlayer.js still opens with its use strict directive", () => {
  assert.ok(editor.startsWith('"use strict";\n(() => {\n'), JSON.stringify(editor.slice(0, 40)))
})

// Positions, comments and raw text are what the strip may change; anything
// else that differs is a different program.
const IGNORED = new Set(["start", "end", "loc", "range", "comments", "leadingComments", "trailingComments", "innerComments", "extra", "tokens"])
function sameTree(a, b, at = "program") {
  if (a === b) return
  assert.ok(a && b && typeof a === "object" && typeof b === "object", `${at}: ${JSON.stringify(a)} is ${JSON.stringify(b)}`)
  assert.equal(Array.isArray(a), Array.isArray(b), at)
  const keys = Object.keys(a).filter((key) => !IGNORED.has(key) && a[key] !== undefined)
  assert.deepEqual(keys.sort(), Object.keys(b).filter((key) => !IGNORED.has(key) && b[key] !== undefined).sort(), at)
  for (const key of keys) sameTree(a[key], b[key], `${at}.${key}${a.type ? ` (${a.type})` : ""}`)
}

check("dist/designlayer.js parses to the same program as esbuild's output with its comments", () => {
  assert.notEqual(unstripped, editor, "the strip changed nothing, so this case proves nothing")
  sameTree(parse(unstripped, { sourceType: "script" }).program, parse(editor, { sourceType: "script" }).program)
})

for (const target of TARGETS.filter((target) => !target.strip)) {
  const name = path.basename(target.outfile)
  const fresh = await raw(target)
  check(`dist/${name} ships as esbuild writes it, comments and all`, () => {
    assert.equal(fs.readFileSync(target.outfile, "utf8"), fresh)
  })
}

let wrongStripError = null
try {
  const wrong = (source, comments) => cutComments(source, comments).replace("-", "")
  await build({ ...editorTarget.options, stdin: { contents: "globalThis.x = -/* c */1" }, entryPoints: undefined, outfile: path.join(PACKAGE_DIR, "dist", "never-written.js"), plugins: [stripJs({ cut: wrong })], logLevel: "silent" })
} catch (error) {
  wrongStripError = error
}
check("a wrong strip inside esbuild fails the build", () => {
  assert.ok(wrongStripError, "the build passed")
  assert.match(wrongStripError.message, /stripping comments changed token/)
})

check("the build stamp names the strip and its parser, so editing either makes dist/ stale", () => {
  const stamp = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, "dist", ".build-stamp.json"), "utf8"))
  const inputs = Object.keys(stamp.inputs).map((file) => path.resolve(PACKAGE_DIR, file))
  assert.ok(inputs.includes(path.join(PACKAGE_DIR, "tools", "strip-js-comments.mjs")), "tools/strip-js-comments.mjs is not in BUILD_FILES")
  assert.ok(inputs.includes(PARSER_FILE), `${PARSER_FILE} is not in BUILD_FILES`)
})

console.log("\nWhat replaces a comment")

check("a /* x */ b keeps its two tokens apart", () => {
  assert.equal(cutComments("a /* x */ b", [{ start: 2, end: 9 }]), "a b")
  assert.equal(strip("var x = typeof/* x */a"), "var x = typeof a")
  assert.equal(strip("var y = 1/**/+/**/2"), "var y = 1 + 2")
})

check("a multi-line comment after return keeps its line break, so return still returns nothing", () => {
  const source = "(function () { return /* a\n b */ 1 })()"
  const out = strip(source)
  assert.equal(out, "(function () { return\n1 })()")
  assert.equal(run(source), undefined)
  assert.equal(run(out), undefined)
})

check("a comment alone on its lines goes with its lines; indentation and blank lines stay", () => {
  const source = "function f() {\n  // one\n  /* two\n     three */\n  const a = 1\n\n  /* four */ return a // five\n}\n"
  assert.equal(strip(source), "function f() {\n  const a = 1\n\n  return a\n}\n")
})

check("a comment that ends a line takes the spaces before it, and keeps the line break after", () => {
  assert.equal(strip("a = 1 /* x\n y */\nb = 2"), "a = 1\nb = 2")
  assert.equal(strip("a = 1   // x\nb = 2"), "a = 1\nb = 2")
})

check("strings, template literals and regex literals that hold comment openers are untouched", () => {
  const code = [
    'var s = "/* not a comment */ // nor this" + \'http://x\'',
    "var t = `{/* ${s} */} // ${'//'}`",
    "var r = /\\/\\*[^*]*\\*\\//g, q = /\\/\\//",
    "var d = 4 / 2 / 1",
  ].join("\n")
  const out = strip(`${code} /* the only comment */\n`)
  assert.equal(out, `${code}\n`)
  assert.deepEqual(tokenize(out, "script").comments, [])
})

check("a comment at the end of the file with no final line break", () => {
  assert.equal(strip("a = 1 // end"), "a = 1")
  assert.equal(strip("a = 1\n/* end */"), "a = 1\n")
  assert.equal(strip("a = 1 /* end\n */"), "a = 1")
})

check("CRLF line endings stay CRLF", () => {
  assert.equal(strip("a = 1\r\n// x\r\nb = 2\r\n"), "a = 1\r\nb = 2\r\n")
  const out = strip("(function () { return /*\r\n*/ 1 })()")
  assert.equal(out, "(function () { return\r\n1 })()")
  assert.equal(run(out), undefined)
})

check("HTML-like comments in a script are comments too", () => {
  const out = strip("a = 1\n<!-- old\n--> older\nb = 2 <!-- trailing\n")
  assert.equal(out, "a = 1\nb = 2\n")
  assert.equal(run(`var a, b; ${out}; b`), 2)
})

check("the same input always gives the same output, and a second pass gives it back", () => {
  const source = "/* a */ x = 1 /* b */ + /* c\n */ 2 // d\n"
  const once = strip(source)
  assert.equal(strip(source), once)
  assert.equal(strip(once), once)
})

check("module markers alone on their line and pure annotations stay; other comments go", () => {
  const source = "(() => {\n  // src/a.ts\n  var a = /* @__PURE__ */ f(/* arg */1) // src/not-a-marker\n  // node_modules/b/index.js\n  var b = /* @__NO_SIDE_EFFECTS__ */ () => 1\n  // @__NO_SIDE_EFFECTS__\n  function h() {}\n  /* #__PURE__ */ g()\n})()\n"
  assert.equal(strip(source), "(() => {\n  // src/a.ts\n  var a = /* @__PURE__ */ f( 1)\n  // node_modules/b/index.js\n  var b = /* @__NO_SIDE_EFFECTS__ */ () => 1\n  // @__NO_SIDE_EFFECTS__\n  function h() {}\n  /* #__PURE__ */ g()\n})()\n")
})

check("a hashbang is not a comment to the parser, so the bundle case checks for it", () => {
  assert.deepEqual(tokenize("#!/usr/bin/env node\n1", "script").comments, [])
})

console.log("\nThe proof")

check("a strip that drops a token fails the build with the first difference", () => {
  // Still a valid program, so only the token comparison can catch it.
  const dropsAToken = (source, comments) => cutComments(source, comments).replace("-", "")
  assert.throws(
    () => stripJsComments("x = -/* c */1", "script", "case.js", dropsAToken),
    /case\.js: stripping comments changed token 2: it was \+\/- "-" at 1:5, it is num "1" at 1:6/
  )
})

check("a strip that removes the only line break between two tokens fails", () => {
  const joinsLines = (source, comments) => source.slice(0, comments[0].start) + " " + source.slice(comments[0].end)
  assert.throws(
    () => stripJsComments("(function () { return /*\n*/ 1 })()", "script", "case.js", joinsLines),
    /changed token 6: it was num "1" at 2:4 after a line break, it is num "1" at 1:25/
  )
})

check("a strip whose output does not parse fails", () => {
  const breaks = (source, comments) => cutComments(source, comments) + " )"
  assert.throws(() => stripJsComments("a = 1 // c", "script", "case.js", breaks), /case\.js \(stripped\): does not parse as a script/)
})

check("a strip that leaves a comment behind fails", () => {
  assert.throws(() => proveSameTokens("a = 1 /* c */", "a = 1 /* c */", "script", "case.js"), /comment 0 should be "nothing", it is "\/\* c \*\/"/)
})

check("a strip that drops a kept comment fails", () => {
  const source = "var a = /* @__PURE__ */ f()"
  assert.throws(() => proveSameTokens(source, "var a = f()", "script", "case.js"), /comment 0 should be "\/\* @__PURE__ \*\/", it is "nothing"/)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
