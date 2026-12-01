/**
 * The proof a run card shows for a done run (roadmap lev1 1.1, read by
 * DesignLayer from the checkpoint, never taken from the agent's word):
 * `changedSpan` and `proofFromPatch` in runtime/run-checkpoint.mjs, and the
 * card's words for them in src/panels/inspector/run-card.ts.
 *
 * Pure functions on strings: no git, no port, no folder.
 *
 * Usage: node test/run-proof-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// The checkpoint module reads the state folder lazily; keep it off the real one.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-run-proof-"))

const { changedSpan, proofFromPatch, PROOF_LINES } = await import("../runtime/run-checkpoint.mjs")

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack ?? error.message}`)
  }
}

console.log("\nThe shortest changed span")

await check("a class name, a value with its unit, a color, a word in text", () => {
  assert.deepEqual(changedSpan('<div className="p-4 text-sm">', '<div className="p-6 text-sm">'), { old: "p-4", new: "p-6" })
  assert.deepEqual(changedSpan("  padding: 16px;", "  padding: 24px;"), { old: "16px", new: "24px" })
  assert.deepEqual(changedSpan("color: #fff;", "color: #111827;"), { old: "#fff", new: "#111827" })
  assert.deepEqual(changedSpan("  line-height: 1.5rem;", "  line-height: 1.75rem;"), { old: "1.5rem", new: "1.75rem" })
  assert.deepEqual(changedSpan("<h1>Hello there</h1>", "<h1>Hello world</h1>"), { old: "there", new: "world" })
  assert.deepEqual(changedSpan("<p>Größe</p>", "<p>Breite</p>"), { old: "Größe", new: "Breite" })
})

await check("two words changed in one line give the run between them", () => {
  assert.deepEqual(changedSpan('className="p-4 gap-2 text-sm"', 'className="p-6 gap-4 text-sm"'), { old: "p-4 gap-2", new: "p-6 gap-4" })
})

await check("a word added or removed inside a line keeps the word before it", () => {
  assert.deepEqual(changedSpan('className="p-4"', 'className="p-4 shadow-sm"'), { old: "p-4", new: "p-4 shadow-sm" })
  assert.deepEqual(changedSpan('className="p-4 shadow-sm"', 'className="p-4"'), { old: "p-4 shadow-sm", new: "p-4" })
  assert.deepEqual(changedSpan("bold", "very bold"), { old: "bold", new: "very bold" })
})

await check("a long value is cut to 60 characters", () => {
  const span = changedSpan(`title="${"a".repeat(100)}"`, `title="${"b".repeat(100)}"`)
  assert.equal(span.old.length, 60)
  assert.ok(span.old.endsWith("…") && span.new.endsWith("…"))
})

console.log("\nProof from a zero-context patch")

const PATCH = [
  "diff --git a/src/App.jsx b/src/App.jsx",
  "index 1111111..2222222 100644",
  "--- a/src/App.jsx",
  "+++ b/src/App.jsx",
  "@@ -14 +14 @@ export default function App() {",
  '-    <main className="p-4">',
  '+    <main className="p-6">',
  "@@ -20,0 +21 @@ export default function App() {",
  "+      <Footer />",
  "@@ -30 +30,0 @@",
  "-      <Ad />",
  "diff --git a/src/New.jsx b/src/New.jsx",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/src/New.jsx",
  "@@ -0,0 +1,3 @@",
  "+export function New() {",
  "+  return null",
  "+}",
  "diff --git a/logo.png b/logo.png",
  "index 4444444..5555555 100644",
  "Binary files a/logo.png and b/logo.png differ",
  "diff --git a/vendor b/vendor",
  "index 6666666..7777777 160000",
  "--- a/vendor",
  "+++ b/vendor",
  "@@ -1 +1 @@",
  "-Subproject commit 6666666",
  "+Subproject commit 7777777",
  "",
].join("\n")

await check("each changed line as file:line old → new; a new file as one entry; binary and submodule give none", () => {
  assert.deepEqual(proofFromPatch(PATCH), {
    lines: [
      { path: "src/App.jsx", line: 14, old: "p-4", new: "p-6" },
      { path: "src/App.jsx", line: 21, old: null, new: "<Footer />" },
      { path: "src/App.jsx", line: 31, old: "<Ad />", new: null },
      { path: "src/New.jsx", change: "created", lines: 3 },
    ],
    moreLines: 0,
    moreFiles: 0,
  })
})

await check("a project inside a bigger repository shows paths from the project folder", () => {
  const nested = PATCH.replaceAll("a/src/", "a/web/src/").replaceAll("b/src/", "b/web/src/")
  assert.equal(proofFromPatch(nested, "web").lines[0].path, "src/App.jsx")
})

await check(`at most ${PROOF_LINES} proofs; the rest are counted as lines and files`, () => {
  const rows = ["diff --git a/a.css b/a.css", "--- a/a.css", "+++ b/a.css"]
  for (let line = 1; line <= 12; line += 1) rows.push(`@@ -${line} +${line} @@`, `-  margin: ${line}px;`, `+  margin: ${line + 1}px;`)
  rows.push("diff --git a/b.css b/b.css", "new file mode 100644", "--- /dev/null", "+++ b/b.css", "@@ -0,0 +1 @@", "+x {}")
  rows.push("diff --git a/c.css b/c.css", "deleted file mode 100644", "--- a/c.css", "+++ /dev/null", "@@ -1,2 +0,0 @@", "-y {}", "-z {}")
  const proof = proofFromPatch(rows.join("\n"))
  assert.equal(proof.lines.length, PROOF_LINES)
  assert.deepEqual(proof.lines[0], { path: "a.css", line: 1, old: "1px", new: "2px" })
  assert.equal(proof.moreLines, 7)
  assert.equal(proof.moreFiles, 2)
})

await check("white space alone (indent, spacing, the newline at the end) is no proof and is not counted, never `x → x`", () => {
  const patch = [
    "diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts",
    "@@ -1 +1 @@", "-  const a = 1", "+    const a = 1",
    "@@ -3 +3 @@", "-  padding:  16px;", "+  padding: 16px;",
    "@@ -5 +5 @@", "-const b = 2", "+const b = 3",
    "@@ -9 +9 @@", "-const x = 1", "\\ No newline at end of file", "+const x = 1",
  ].join("\n")
  assert.deepEqual(proofFromPatch(patch), { lines: [{ path: "x.ts", line: 5, old: "2", new: "3" }], moreLines: 0, moreFiles: 0 })
  // Words that join are a real change, not white space.
  const joined = ["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -1 +1 @@", '-a="p-4 m-2"', '+a="p-4m-2"'].join("\n")
  assert.equal(proofFromPatch(joined).lines.length, 1)
})

await check("blank lines added above an edit take no proof slot and leave no orphan count", () => {
  const patch = ["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -0,0 +1,5 @@", "+", "+", "+  ", "+", "+", "@@ -9 +14 @@", "-const b = 2", "+const b = 3"].join("\n")
  assert.deepEqual(proofFromPatch(patch), { lines: [{ path: "x.ts", line: 14, old: "2", new: "3" }], moreLines: 0, moreFiles: 0 })
})

await check("a path with a space loses the tab git prints after it", () => {
  const patch = ["diff --git a/src/my card.tsx b/src/my card.tsx", "--- a/src/my card.tsx\t", "+++ b/src/my card.tsx\t", "@@ -2 +2 @@", "-a", "+b"].join("\n")
  assert.deepEqual(proofFromPatch(patch).lines, [{ path: "src/my card.tsx", line: 2, old: "a", new: "b" }])
})

await check("a quoted path and a line that looks like a header inside a hunk", () => {
  const patch = ['diff --git "a/sp ace\\"q.ts" "b/sp ace\\"q.ts"', '--- "a/sp ace\\"q.ts"', '+++ "b/sp ace\\"q.ts"', "@@ -3 +3 @@", "--- old rule", "+++ new rule"].join("\n")
  assert.deepEqual(proofFromPatch(patch).lines, [{ path: 'sp ace"q.ts', line: 3, old: "-- old", new: "++ new" }])
})

await check("an empty patch is no proof lines, nothing more", () => {
  assert.deepEqual(proofFromPatch(""), { lines: [], moreLines: 0, moreFiles: 0 })
})

console.log("\nThe card's words")

const { proofMore, proofParts, proofPlace, stopTitle, whereText, UNDO_TITLE } = await loadCard()

/** run-card.ts through esbuild (the build's own bundler), as the other DOM suites read src/. */
async function loadCard() {
  const { build } = await import("esbuild")
  const out = await build({
    stdin: { contents: 'export { proofMore, proofParts, proofPlace, stopTitle, whereText, UNDO_TITLE } from "./src/panels/inspector/run-card.ts"', resolveDir: path.resolve(path.dirname(new URL(import.meta.url).pathname), ".."), loader: "ts" },
    bundle: true, format: "esm", platform: "neutral", write: false, logLevel: "silent",
  })
  const file = path.join(process.env.HOME, "card.mjs")
  fs.writeFileSync(file, out.outputFiles[0].text)
  return import(file)
}

await check("where: repository, branch, +N −M; parts left out when unknown", () => {
  assert.equal(whereText({ repo: "app", branch: "main", added: 12, removed: 3 }), "app · main · +12 −3")
  assert.equal(whereText({ repo: "app", branch: "main", added: null, removed: null }), "app · main")
  assert.equal(whereText({ repo: "app", branch: null, added: 0, removed: 0 }), "app · +0 −0")
})

await check("proof rows and the count of the rest", () => {
  assert.deepEqual(proofParts({ path: "src/App.jsx", line: 14, old: "p-4", new: "p-6" }), ["src/App.jsx:14", "p-4 → p-6"])
  assert.deepEqual(proofParts({ path: "src/App.jsx", line: 21, old: null, new: "<Footer />" }), ["src/App.jsx:21", "+ <Footer />"])
  assert.deepEqual(proofParts({ path: "src/App.jsx", line: 31, old: "<Ad />", new: null }), ["src/App.jsx:31", "− <Ad />"])
  assert.deepEqual(proofParts({ path: "src/New.jsx", change: "created", lines: 3 }), ["src/New.jsx", "new file, 3 lines"])
  assert.deepEqual(proofParts({ path: "old.css", change: "deleted", lines: 1 }), ["old.css", "deleted, 1 line"])
  assert.equal(proofMore({ lines: [], moreLines: 7, moreFiles: 0 }), "and 7 more lines")
  assert.equal(proofMore({ lines: [], moreLines: 1, moreFiles: 2 }), "and 1 more line and 2 more files")
  assert.equal(proofMore({ lines: [], moreLines: 0, moreFiles: 0 }), "")
})

await check("a proof's place: folders that may give way, and `File.tsx:14` kept whole (review M4)", () => {
  assert.deepEqual(proofPlace({ path: "src/components/PriceCard.tsx", line: 31, old: null, new: "x" }), ["src/components/", "PriceCard.tsx:31"])
  assert.deepEqual(proofPlace({ path: "App.jsx", line: 4, old: "a", new: "b" }), ["", "App.jsx:4"])
  assert.deepEqual(proofPlace({ path: "src/New.jsx", change: "created", lines: 3 }), ["src/", "New.jsx"])
})

await check("Stop's title promises Undo only where a checkpoint can exist (review M5)", () => {
  assert.equal(stopTitle({ agentName: "Antigravity", undo: "none", undoReason: null }), "Stop Antigravity. Files it already changed stay changed; Undo can put them back.")
  assert.equal(
    stopTitle({ agentName: "Antigravity", undo: "unavailable", undoReason: "The project is not a git repository, so this run cannot be undone." }),
    "Stop Antigravity. Files it already changed stay changed. The project is not a git repository, so this run cannot be undone."
  )
})

await check("Undo's title names what the checkpoint restores", () => {
  assert.equal(UNDO_TITLE, "Puts back every file changed during the run, your own saves meanwhile included, and deletes files created during it. Files .gitignore lists stay as they are.")
})

fs.rmSync(process.env.HOME, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
