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

import { PACKAGE_DIR } from "./host.mjs"
import { cutComments, PARSER_FILE, proveSameTokens, stripJsComments, tokenize } from "../tools/strip-js-comments.mjs"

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

const DIST = [
  ["designlayer.js", "script"],
  ["toaster.js", "module"],
  ["tokens.mjs", "module"],
]

for (const [name, sourceType] of DIST) {
  const text = fs.readFileSync(path.join(PACKAGE_DIR, "dist", name), "utf8")
  check(`dist/${name} has no comment token`, () => {
    assert.deepEqual(tokenize(text, sourceType, name).comments, [])
  })
  check(`stripping dist/${name} again changes nothing`, () => {
    assert.equal(stripJsComments(text, sourceType, name), text)
  })
}

check("dist/designlayer.js still opens with its use strict directive", () => {
  const text = fs.readFileSync(path.join(PACKAGE_DIR, "dist", "designlayer.js"), "utf8")
  assert.ok(text.startsWith('"use strict";\n(() => {\n'), JSON.stringify(text.slice(0, 40)))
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
  assert.throws(() => proveSameTokens("a = 1 /* c */", "a = 1 /* c */", "script", "case.js"), /still has 1 comment/)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
