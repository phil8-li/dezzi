/**
 * The toast catalog matches the code.
 *
 * `tools/toast-gallery.mjs` documents every toast the editor raises, each with
 * the file that raises it and a fragment of its wording, and refuses to build
 * when a fragment has left its file. Nothing ran it, so when a handover toast
 * changed its words the gallery stopped building and every suite stayed green
 * (roadmap O10). This runs its drift check with the suite, and pins the toasts
 * the catalog must cover: the run card, the passes and the layer header.
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { EVENTS, SILENT, catalogProblems } from "../tools/toast-gallery.mjs"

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

console.log("\nThe toast gallery")

check("the toast catalog matches the code", () => {
  const problems = catalogProblems()
  assert.deepEqual(problems, [], `the catalog drifted:\n  ${problems.join("\n  ")}`)
})

check("the catalog covers the run card, the passes and the layer header", () => {
  const sources = new Set(EVENTS.flatMap((group) => group.items.map((item) => item.source)))
  for (const file of [
    "src/panels/inspector/run-card.ts",
    "src/annotations/passes.ts",
    "src/panels/inspector/section-layer-header.ts",
    "src/annotations/change-state.ts",
  ]) {
    assert.ok(sources.has(file), `no toast from ${file} in the catalog`)
  }
})

/*
 * The other half of drift: a toast added in a file the catalog never names.
 * Every file that calls `toast(` is in the catalog, or listed here with why.
 * The run once found the Mac app's and the layer menu's toasts missing.
 */
check("every file that raises a toast is in the catalog", () => {
  const NOT_A_CALL_SITE = new Map([
    ["src/core/context.ts", "defines toast(), forwarding to the bridge"],
    ["src/core/bridge.ts", "declares the bridge's toast()"],
    ["src/annotations/canvas.ts", "passes context.toast on to actions.ts, which the catalog names"],
  ])
  const sources = new Set([...EVENTS.flatMap((group) => group.items), ...SILENT].map((item) => item.source))
  const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(rel)
      else if (/\.(ts|mjs)$/.test(entry.name)) files.push(rel)
    }
  }
  walk("src")
  walk("server")
  const missing = files.filter((file) => {
    if (sources.has(file) || NOT_A_CALL_SITE.has(file)) return false
    return /(^|[^A-Za-z_.])toast\(|\.toast\(/.test(fs.readFileSync(path.join(root, file), "utf8"))
  })
  assert.deepEqual(missing, [], `toasts with no catalog entry in:\n  ${missing.join("\n  ")}`)
})

check("every entry says what it is and where it comes from", () => {
  for (const item of [...EVENTS.flatMap((group) => group.items), ...SILENT]) {
    assert.ok(item.event && item.source && item.find, `an entry is missing a field: ${JSON.stringify(item)}`)
  }
  for (const group of EVENTS) {
    for (const item of group.items) {
      assert.ok(item.message, `${item.event} has no message`)
      if (!group.vendor) assert.ok(["info", "error"].includes(item.kind), `${item.event} has kind ${item.kind}`)
    }
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
