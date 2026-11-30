/**
 * Which agents this machine can embed (runtime/agent-catalog.mjs).
 *
 * The claim: detection finds an executable on the given PATH without running
 * it, skips empty and relative PATH entries, ignores files that are not
 * executable, and the command always comes from the table.
 *
 * Usage: node test/agent-catalog-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { KNOWN_AGENTS, detectAgents, findAgent, resolveOnPath } from "../runtime/agent-catalog.mjs"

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

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-agent-catalog-")))
const bin = path.join(tmp, "bin")
const other = path.join(tmp, "other")
fs.mkdirSync(bin)
fs.mkdirSync(other)
const sentinel = path.join(tmp, "ran")
function tool(dir, name, mode = 0o755) {
  const file = path.join(dir, name)
  // Running it would leave a file behind; detection must not run it.
  fs.writeFileSync(file, `#!/bin/sh\ntouch ${JSON.stringify(sentinel)}\n`)
  fs.chmodSync(file, mode)
  return file
}
tool(bin, "cloudcode")
tool(bin, "jetski", 0o644)
tool(other, "codex-acp")
tool(other, "agent")

check("the table names every agent the brief lists, each with its ACP arguments", () => {
  const byId = Object.fromEntries(KNOWN_AGENTS.map((agent) => [agent.id, [agent.command, ...agent.args]]))
  assert.deepEqual(byId, {
    cloudcode: ["cloudcode", "acp"],
    jetski: ["jetski", "acp"],
    agy: ["agy", "acp"],
    gemini: ["gemini", "--acp"],
    cursor: ["agent", "acp"],
    claude: ["claude-agent-acp"],
    codex: ["codex-acp"],
  })
  assert.ok(Object.isFrozen(KNOWN_AGENTS) && Object.isFrozen(KNOWN_AGENTS[0].args))
  assert.ok(!KNOWN_AGENTS.some((agent) => agent.command === "npx"))
})

check("an executable on PATH is installed, with its absolute path; nothing is run", () => {
  const rows = detectAgents({ env: { PATH: [bin, other].join(path.delimiter) } })
  const cloudcode = rows.find((row) => row.id === "cloudcode")
  assert.deepEqual(cloudcode, { id: "cloudcode", name: "CloudCode", command: "cloudcode", args: ["acp"], installed: true, path: path.join(bin, "cloudcode"), adapter: null })
  assert.equal(rows.find((row) => row.id === "codex").path, path.join(other, "codex-acp"))
  assert.equal(rows.find((row) => row.id === "cursor").installed, true)
  assert.equal(rows.find((row) => row.id === "gemini").installed, false)
  assert.equal(rows.find((row) => row.id === "gemini").path, null)
  assert.equal(rows.length, KNOWN_AGENTS.length)
  assert.equal(fs.existsSync(sentinel), false)
})

check("a file that is not executable is not installed", () => {
  assert.equal(findAgent("jetski", { env: { PATH: bin } }).installed, false)
})

check("empty and relative PATH entries are skipped (no lookup in the current folder)", () => {
  const previous = process.cwd()
  process.chdir(bin)
  try {
    assert.equal(resolveOnPath("cloudcode", { env: { PATH: `${path.delimiter}.${path.delimiter}bin` } }), null)
  } finally {
    process.chdir(previous)
  }
})

check("a PATH entry with a node_modules segment is skipped: npx puts <project>/node_modules/.bin first (security F4)", () => {
  const shims = path.join(tmp, "project", "node_modules", ".bin")
  fs.mkdirSync(shims, { recursive: true })
  tool(shims, "cloudcode")
  tool(shims, "agent")
  const env = { PATH: [shims, bin].join(path.delimiter) }
  assert.equal(resolveOnPath("cloudcode", { env }), path.join(bin, "cloudcode"), "the project's shim is passed over for the real install")
  assert.equal(findAgent("cursor", { env }).installed, false, "Cursor's generic `agent` name is not found in node_modules")
  assert.equal(resolveOnPath("agent", { env: { PATH: "/usr/bin" }, extraDirs: [shims] }), null, "extraDirs follow the same rule")
})

check("an adapter row names the person's own CLI and the adapter's npm package; cliFound is resolved, never run", () => {
  const byId = Object.fromEntries(KNOWN_AGENTS.filter((agent) => agent.cli).map((agent) => [agent.id, [agent.cli, agent.package]]))
  assert.deepEqual(byId, { claude: ["claude", "@agentclientprotocol/claude-agent-acp"], codex: ["codex", "@agentclientprotocol/codex-acp"] })
  const cli = path.join(tmp, "cli")
  fs.mkdirSync(cli)
  tool(cli, "claude")
  const rows = detectAgents({ env: { PATH: [bin, other, cli].join(path.delimiter) } })
  const claude = rows.find((row) => row.id === "claude")
  assert.equal(claude.installed, false, "the adapter itself is not there")
  assert.deepEqual(claude.adapter, { cli: "claude", package: "@agentclientprotocol/claude-agent-acp", cliFound: true })
  const codex = rows.find((row) => row.id === "codex")
  assert.equal(codex.installed, true)
  assert.deepEqual(codex.adapter, { cli: "codex", package: "@agentclientprotocol/codex-acp", cliFound: false })
  assert.ok(rows.filter((row) => !["claude", "codex"].includes(row.id)).every((row) => row.adapter === null))
  assert.equal(fs.existsSync(sentinel), false, "finding the CLI ran it")
})

check("the adapter's CLI follows the command's rules: no relative entry, no node_modules segment (security F4)", () => {
  const shims = path.join(tmp, "cli-project", "node_modules", ".bin")
  fs.mkdirSync(shims, { recursive: true })
  tool(shims, "claude")
  assert.equal(findAgent("claude", { env: { PATH: shims } }).adapter.cliFound, false)
  assert.equal(findAgent("claude", { env: { PATH: "/usr/bin" }, extraDirs: [shims] }).adapter.cliFound, false)
  const previous = process.cwd()
  process.chdir(shims)
  try {
    assert.equal(findAgent("claude", { env: { PATH: `${path.delimiter}.` } }).adapter.cliFound, false)
  } finally {
    process.chdir(previous)
  }
})

check("extraDirs are searched after PATH", () => {
  assert.equal(resolveOnPath("cloudcode", { env: { PATH: "/usr/bin" }, extraDirs: [bin] }), path.join(bin, "cloudcode"))
  assert.equal(findAgent("cloudcode", { env: { PATH: "" }, extraDirs: [bin] }).installed, true)
})

check("a command with a slash is never resolved; an unknown id is null", () => {
  assert.equal(resolveOnPath(path.join(bin, "cloudcode"), { env: { PATH: bin } }), null)
  assert.equal(resolveOnPath("../bin/cloudcode", { env: { PATH: bin } }), null)
  assert.equal(findAgent("rm -rf /", { env: { PATH: bin } }), null)
  assert.equal(findAgent("sh", { env: { PATH: "/bin" } }), null)
})

/*
 * "DesignLayer calls no model" stays true only with its other half: Send to
 * starts an installed agent's own program, which calls its model with its own
 * sign-in. A sentence that says the first without the second, in its paragraph
 * or the one beside it, reads as "no model runs" to someone choosing Send to.
 */
check("every doc that says DesignLayer calls no model also names the agent Send to starts", () => {
  const root = path.dirname(path.dirname(new URL(import.meta.url).pathname))
  const files = ["docs/architecture.md", "docs/agent-handoff.md", "designlayer.config.example.mjs"]
  const claim = /calls? no model|never calls a model/i
  let claims = 0
  for (const file of files) {
    // A comment block reads as prose: its `//` markers and line breaks go.
    const paragraphs = fs
      .readFileSync(path.join(root, file), "utf8")
      .split(/\n[ \t]*(?:\/\/)?[ \t]*\n/)
      .map((paragraph) => paragraph.replace(/\s*\/\/\s*/g, " ").replace(/\s+/g, " "))
    paragraphs.forEach((paragraph, index) => {
      if (!claim.test(paragraph)) return
      claims += 1
      const near = [paragraphs[index - 1] ?? "", paragraph, paragraphs[index + 1] ?? ""].join("\n")
      assert.match(near, /Send to/, `${file}: "${paragraph.trim().slice(0, 80)}…" does not name Send to`)
      assert.match(near, /own sign-in/, `${file}: "${paragraph.trim().slice(0, 80)}…" does not say the agent uses its own sign-in`)
    })
  }
  assert.ok(claims >= 4, `found ${claims} "calls no model" sentences; the scan lost them`)
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
