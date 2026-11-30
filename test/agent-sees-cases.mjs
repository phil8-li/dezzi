/**
 * "What the agent sees" in docs/agent-handoff.md, held to the code.
 *
 * The section lists every field a change carries and every label a brief
 * uses, so someone wiring an agent to DesignLayer can read one list instead
 * of the server. A list like that is right the day it is written and wrong
 * the day a field is added, unless something compares it. This suite reads
 * the fields from a real `wait_for_change` answer (not from source text) and
 * the labels from the brief writer, and fails on any difference either way.
 *
 * Usage: node test/agent-sees-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

// The endpoint's directory reads the editor registry under HOME.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "de-agent-sees-"))
process.env.HOME = HOME

const { createHandoffQueue } = await import("../server/handoff.mjs")
const { createMcpEndpoint } = await import("../server/mcp.mjs")
const { LAUNCH_STATUSES } = await import("../server/mcp-app.mjs")

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const DOC = fs.readFileSync(path.join(ROOT, "docs", "agent-handoff.md"), "utf8")
const OUTPUT = fs.readFileSync(path.join(ROOT, "src", "annotations", "output.ts"), "utf8")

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

/** The text under `heading` up to the next heading of the same level or higher. */
function section(text, heading) {
  const start = text.indexOf(`\n${heading}\n`)
  if (start < 0) return null
  const level = heading.match(/^#+/)[0].length
  const rest = text.slice(start + heading.length + 2)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `))
  return next < 0 ? rest : rest.slice(0, next)
}

const sorted = (values) => [...new Set(values)].sort()

function documentedFields() {
  const sees = section(DOC, "### What the agent sees")
  assert.ok(sees, 'docs/agent-handoff.md has no "### What the agent sees" section')
  const fields = section(sees, "#### Change fields")
  assert.ok(fields, 'the section has no "#### Change fields" list')
  return [...fields.matchAll(/^- `([A-Za-z0-9_]+)`:/gm)].map((match) => match[1])
}

function documentedLabels() {
  const sees = section(DOC, "### What the agent sees")
  assert.ok(sees, 'docs/agent-handoff.md has no "### What the agent sees" section')
  const labels = section(sees, "#### Brief labels")
  assert.ok(labels, 'the section has no "#### Brief labels" list')
  return [...labels.matchAll(/`\*\*([^*`]+):\*\*`/g)].map((match) => match[1])
}

/**
 * Every label the brief writer can print. Comments are dropped (they name a
 * label that no longer exists, `**Status:**`), and the two labels built from
 * a value are read from where that value is chosen: the component line takes
 * the host's name, and an item's field is `Feedback` or `Change`.
 */
function writtenLabels() {
  // A `//` after a colon is a URL in a string, not a comment.
  const code = OUTPUT.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
  const literal = [...code.matchAll(/\*\*([A-Z][A-Za-z0-9 -]*):\*\*/g)].map((match) => match[1])
  const label = code.match(/function componentsLabel\(\)[^{]*\{([\s\S]*?)\n\}/)
  assert.ok(label, "componentsLabel() moved: read its names from where it went")
  const hosts = [...label[1].matchAll(/"([A-Z][A-Za-z]+)"/g)].map((match) => match[1])
  const fields = [...code.matchAll(/\bfield: "([A-Z][A-Za-z]+)"/g)].map((match) => match[1])
  assert.ok(hosts.length >= 2 && fields.length >= 2, "the built labels were not found")
  const dynamic = [...code.matchAll(/\*\*\$\{([^}]+)\}:\*\*/g)].map((match) => match[1])
  assert.deepEqual(sorted(dynamic), ["componentsLabel()", "item.field"], "a new label built from a value: teach this suite where its values come from")
  return [...literal, ...hosts, ...fields]
}

console.log("\nWhat the agent sees")

await check("the documented change fields equal what wait_for_change returns", async () => {
  const queue = createHandoffQueue()
  queue.push({ prompt: "make it red", brief: "### 1. button\n**Feedback:** red", url: "http://localhost:3000/", framework: "react", projectRoot: "/work/app", app: "app" })
  const server = await createMcpEndpoint({ queue, isLocalRequest: () => true, version: "test" }).listen(0)
  try {
    const call = async (name, args) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
      return JSON.parse((await response.json()).result.content[0].text)
    }
    const waited = await call("wait_for_change", { timeoutSeconds: 1, batchWindowSeconds: 0 })
    assert.equal(waited.changes?.length, 1, "wait_for_change returned no change")
    const returned = Object.keys(waited.changes[0])
    const documented = documentedFields()
    assert.equal(documented.length, new Set(documented).size, "a field is listed twice")
    assert.deepEqual(sorted(documented), sorted(returned), "the field list and wait_for_change disagree")
    const got = await call("get_change", { id: waited.changes[0].id })
    assert.deepEqual(sorted(Object.keys(got)), sorted(returned), "get_change returns other fields than wait_for_change")
    const listed = await call("list_changes", { status: "all" })
    assert.equal(listed.changes?.length, 1, "list_changes returned no change")
    assert.deepEqual(sorted(Object.keys(listed.changes[0])), sorted(returned), "list_changes returns other fields than wait_for_change")
  } finally {
    server.close()
  }
})

await check("the documented brief labels equal the labels src/annotations/output.ts writes", () => {
  const documented = documentedLabels()
  const written = writtenLabels()
  const missing = sorted(written).filter((label) => !documented.includes(label))
  const extra = sorted(documented).filter((label) => !written.includes(label))
  assert.deepEqual(missing, [], "labels the brief writes that the doc does not list")
  assert.deepEqual(extra, [], "labels the doc lists that the brief never writes")
})

await check("a label only get_selection's brief writes is documented as get_selection's", () => {
  const body = (name) => {
    const start = OUTPUT.indexOf(`export function ${name}(`)
    assert.ok(start >= 0, `${name} moved`)
    return OUTPUT.slice(start, OUTPUT.indexOf("\n}\n", start))
  }
  const labelsIn = (text) => new Set([...text.matchAll(/\*\*([A-Z][A-Za-z0-9 -]*):\*\*/g)].map((match) => match[1]))
  const selection = body("buildSelectionBrief")
  const elsewhere = labelsIn(OUTPUT.replace(selection, ""))
  const selectionOnly = [...labelsIn(selection)].filter((label) => !elsewhere.has(label))
  assert.ok(selectionOnly.includes("Page"), "**Page:** is no longer get_selection's alone: change this case")
  const labels = section(section(DOC, "### What the agent sees"), "#### Brief labels")
  for (const label of selectionOnly) {
    const line = labels.split("\n").find((row) => row.includes(`\`**${label}:**\``)) ?? ""
    assert.match(line, /get_selection/, `**${label}:** is written only for get_selection, and the doc does not say so`)
  }
})

await check("the documented launch statuses equal what open_design_layer reports", () => {
  const start = DOC.indexOf("Its `launch` is")
  assert.ok(start >= 0, "docs/agent-handoff.md does not describe launch")
  const table = DOC.slice(start).split("\n\n")[1] ?? ""
  const rows = table.slice(table.indexOf("\n| ---") + 1)
  const statuses = [...rows.matchAll(/^\| `([a-z-]+)` \|/gm)].map((match) => match[1])
  assert.deepEqual(statuses, [...LAUNCH_STATUSES])
})

fs.rmSync(HOME, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
