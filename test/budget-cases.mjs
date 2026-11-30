/**
 * The bloat budget: the countable limits in AGENTS.md ("The budget"), held
 * against the numbers recorded in `tools/budget.json`.
 *
 * Each count is read from the thing itself, not from a list kept beside it:
 * dependencies from package.json, MCP tools from a live `tools/list` answer,
 * toolbar buttons and tabs from the source that builds them, routes from the
 * route tables. A count must EQUAL its record. Above it fails and says what
 * to do: remove one (one in, one out), or raise the record in the same change
 * with the reason. Below it fails too and says to lower the record in the same
 * change: the counters are regex readers, so a count that drops because the
 * code changed form (single quotes, a prefix route) would otherwise leave a
 * free slot that lets a real addition pass in silence.
 *
 * The limits that are rules rather than counts (no long-lived process, one
 * writer of source, no file outside the state folder, one plain word per state)
 * are in AGENTS.md only. The bundle limit lives in `tools/motion-budget.mjs`;
 * the last case here proves that check fails over its record.
 *
 * Usage: node test/budget-cases.mjs
 */

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8")

// The MCP modules reach the state folder on import; keep them off the real one.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "dl-budget-"))
process.env.HOME = home

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"])\/\/.*$/gm, "$1")

/**
 * The text of the bracketed list that opens at `anchor`, comments removed.
 * Throws when the anchor is gone, so a refactor that moves the list makes the
 * counter fail loudly instead of counting nothing.
 */
function listAfter(source, anchor, open = "[", close = "]") {
  const at = source.indexOf(anchor)
  if (at < 0) throw new Error(`the counter cannot find ${JSON.stringify(anchor)}; update it in test/budget-cases.mjs`)
  const start = source.indexOf(open, at + anchor.length - 1)
  let depth = 0
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === open) depth += 1
    if (source[i] === close) depth -= 1
    if (depth === 0) return stripComments(source.slice(start + 1, i))
  }
  throw new Error(`unclosed list after ${JSON.stringify(anchor)}`)
}

/** Dispatch forms the route counters do not read; each one fails instead of hiding a route. */
const EDITOR_FORMS = [
  [/case ["'`]\//, "a switch case on a path"],
  [/\.includes\(rest\)/, "a list of paths matched with includes(rest)"],
  [/rest === '/, "a single-quoted path"],
]
const HUB_FORMS = [
  [/^\s*\[\s*["'`](?:GET|POST|PUT|PATCH|DELETE) \//m, "a computed route key"],
  [/^\s*'(?:GET|POST|PUT|PATCH|DELETE) \//m, "a single-quoted route key"],
]

export const COUNTERS = {
  dependencies: () => Object.keys(JSON.parse(read("package.json")).dependencies ?? {}).length,
  mcpTools: async () => (await listTools()).length,
  toolbarButtons: () => {
    // The counter reads one list, so a second append site would add buttons it
    // never sees.
    const sites = (stripComments(readSources("src")).match(/slots\.toolbar\.append\(/g) ?? []).length
    if (sites !== 1) throw new Error(`src/ appends to the toolbar in ${sites} places; the counter reads one list. Count the new site in test/budget-cases.mjs`)
    const group = listAfter(read("src/shell/toolbar.ts"), 'el("div", { class: "de-toolbar-group" }, [')
    return group.split(",").map((item) => item.trim()).filter(Boolean).length
  },
  inspectorTabs: () =>
    (listAfter(read("src/panels/inspector/index.ts"), "const tabs: TabDefinition[] = [").match(/\bid:\s*"/g) ?? []).length,
  leftTabs: () => (listAfter(read("src/panels/left.ts"), "const tabs: TabDefinition[] = [").match(/\bid:\s*"/g) ?? []).length,
  // The study's method: each distinct `rest === "…"` path, plus each pattern
  // matched against `rest`. A GET and a POST on one path count once.
  editorRoutes: () => {
    const source = stripComments(read("server/routes.mjs"))
    refuseUncountedForms("server/routes.mjs", source, EDITOR_FORMS)
    // These three prefixes hand `rest` to a sub-table whose paths are counted
    // above; a new prefix is a route family the counter does not know.
    const prefixes = [...source.matchAll(/rest\.startsWith\("([^"]+)"\)/g)].map((match) => match[1]).sort()
    const known = ["/angular/", "/libraries/", "/lint/"]
    if (prefixes.join() !== known.join()) {
      throw new Error(`server/routes.mjs dispatches on rest.startsWith(${JSON.stringify(prefixes)}), the counter knows ${JSON.stringify(known)}; count the new form in test/budget-cases.mjs`)
    }
    const exact = new Set([...source.matchAll(/rest === "([^"]+)"/g)].map((match) => match[1]))
    const patterns = new Set([...source.matchAll(/(\/\^[^\n]*?\$\/)\.(?:exec|test)\(rest\)/g)].map((match) => match[1]))
    return exact.size + patterns.size
  },
  // Every "METHOD /path" key of the start screen's (the hub's) route table.
  hubRoutes: () => {
    const source = stripComments(read("runtime/start-screen.mjs"))
    refuseUncountedForms("runtime/start-screen.mjs", source, HUB_FORMS)
    return new Set([...source.matchAll(/^\s*"((?:GET|POST|PUT|PATCH|DELETE) \/[^"]*)":/gm)].map((match) => match[1])).size
  },
}

/** Fails on a dispatch form the route counters do not read, so it cannot add a route unseen. */
function refuseUncountedForms(file, source, forms) {
  for (const [pattern, what] of forms) {
    if (pattern.test(source)) throw new Error(`${file} has ${what}, which the counter does not read; count it in test/budget-cases.mjs`)
  }
}

/** Every .ts file under `dir`, joined. */
function readSources(dir) {
  return fs
    .readdirSync(path.join(ROOT, dir), { recursive: true })
    .filter((file) => file.endsWith(".ts"))
    .map((file) => read(path.join(dir, file)))
    .join("\n")
}

/** The tools an agent sees: the MCP endpoint, started in-process on a free port. */
async function listTools() {
  const { createHandoffQueue } = await import("../server/handoff.mjs")
  const { createMcpEndpoint } = await import("../server/mcp.mjs")
  const endpoint = createMcpEndpoint({ queue: createHandoffQueue(), isLocalRequest: () => true, version: "test" })
  const server = await endpoint.listen(0)
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
    return (await response.json()).result.tools.map((tool) => tool.name)
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
}

/** The failure sentence for one count, or null when it equals its record. */
export function offRecord(key, count, record) {
  const entry = record.limits[key]
  if (!entry) return `${key} has no record in tools/budget.json; add one with today's count and a reason`
  if (count === entry.max) return null
  if (count < entry.max) {
    return (
      `${key}: ${count}, under the recorded ${entry.max} (${entry.what}). ` +
      "Lower the record in tools/budget.json to " + count + " in the same change (one in, one out keeps the record honest)"
    )
  }
  return (
    `${key}: ${count}, over the recorded ${entry.max} (${entry.what}). ` +
    "Remove one (one in, one out), or raise the record in tools/budget.json in the same change and write the reason there"
  )
}

const record = JSON.parse(read("tools/budget.json"))

console.log("\nBudget against tools/budget.json")

for (const [key, count] of Object.entries(COUNTERS)) {
  await check(`${key} equals its record`, async () => {
    const value = await count()
    assert.ok(value > 0, `${key} counted 0: the counter no longer finds what it counts`)
    const problem = offRecord(key, value, record)
    if (problem) assert.fail(problem)
  })
}

await check("every record has a count and a reason", () => {
  for (const [key, entry] of Object.entries(record.limits)) {
    assert.ok(COUNTERS[key], `tools/budget.json records ${key}, which nothing counts`)
    assert.ok(Number.isInteger(entry.max) && entry.max > 0, `${key} has no max`)
    assert.ok(typeof entry.why === "string" && entry.why.length > 10, `${key} has no reason`)
  }
})

await check("one more than the record fails with what to do", () => {
  const problem = offRecord("mcpTools", record.limits.mcpTools.max + 1, record)
  assert.match(problem ?? "", /over the recorded/)
  assert.match(problem, /Remove one/)
  assert.match(problem, /tools\/budget\.json/)
})

await check("one less than the record fails and says to lower it", () => {
  const problem = offRecord("editorRoutes", record.limits.editorRoutes.max - 1, record)
  assert.match(problem ?? "", /under the recorded/)
  assert.match(problem, /Lower the record in tools\/budget\.json to \d+ in the same change/)
})

await check("the route and toolbar counters refuse a form they cannot read", () => {
  assert.throws(() => refuseUncountedForms("x", '  ["GET /api/extra"]: () => {}', HUB_FORMS), /computed route key/)
  assert.throws(() => refuseUncountedForms("x", "  'POST /api/extra': () => {}", HUB_FORMS), /single-quoted/)
  assert.throws(() => refuseUncountedForms("x", 'if (["/a", "/b"].includes(rest))', EDITOR_FORMS), /includes/)
  assert.throws(() => refuseUncountedForms("x", 'switch (rest) { case "/a": }', EDITOR_FORMS), /switch case/)
  assert.throws(() => refuseUncountedForms("x", "if (rest === '/a')", EDITOR_FORMS), /single-quoted/)
})

await check("the real bundle record exists", () => {
  const motion = JSON.parse(read("tools/motion-budget.json"))
  assert.ok(Number.isInteger(motion.bundleGzipBytes) && motion.bundleGzipBytes > 0, "tools/motion-budget.json has no bundleGzipBytes, so limit 6 is off")
})

await check("the bundle check fails when the editor script is 4% over its record", () => {
  if (!fs.existsSync(path.join(ROOT, "dist/designlayer.js"))) {
    console.log("       skipped: dist/designlayer.js is not built")
    return
  }
  const motion = JSON.parse(read("tools/motion-budget.json"))
  const run = (gzip) => {
    const file = path.join(home, `motion-${gzip}.json`)
    fs.writeFileSync(file, JSON.stringify({ ...motion, cssBytes: Number.MAX_SAFE_INTEGER, bundleGzipBytes: gzip }))
    return spawnSync(process.execPath, [path.join(ROOT, "tools/motion-budget.mjs"), "--budget", file], { encoding: "utf8" })
  }
  const today = Number(/"bundleGzipBytes": (\d+)/.exec(spawnSync(process.execPath, [path.join(ROOT, "tools/motion-budget.mjs"), "--json"], { encoding: "utf8" }).stdout)?.[1])
  assert.ok(today > 0, "motion-budget --json reports no bundleGzipBytes")
  const tight = run(Math.floor(today / 1.05))
  assert.equal(tight.status, 1, `a record 5% under today's size passed:\n${tight.stdout}`)
  assert.match(tight.stdout, /FAIL editor script gzip/)
  const fair = run(today)
  assert.doesNotMatch(fair.stdout, /FAIL editor script gzip/, "today's size against its own record failed")
  const missing = run(undefined)
  assert.equal(missing.status, 1, `a record without bundleGzipBytes passed:\n${missing.stdout}`)
  assert.match(missing.stdout, /FAIL editor script gzip record/)
})

fs.rmSync(home, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
