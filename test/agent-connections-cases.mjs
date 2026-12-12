/**
 * Connected agents: the record (runtime/local-agents/connections.mjs), the rows the
 * start screen's Agents section shows, and the two page routes of the start
 * screen (`GET /api/agents`, `POST /api/agents`) through createStartScreen's
 * real route table and hub, with test/fixtures/fake-acp-agent.mjs as every
 * agent.
 *
 * The claim: a missing, unreadable or malformed record reads as nothing
 * disconnected; only catalog ids are written, privately and whole; rows take
 * the four states of CONTRACT.md; every row of the contract's status table
 * answers as written (200, 400, 409, 502, 503), a failed check leaves the
 * record as it was, two connects share one check, and the routes stay
 * loopback- and JSON-only; the editor's own service reads the record the
 * start screen wrote.
 *
 * Safe beside other suites: port 0 only, a temp HOME, its own MCP setting file.
 *
 * Usage: node test/agent-connections-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-agent-connections-")))
process.env.HOME = path.join(tmp, "home")
fs.mkdirSync(process.env.HOME)

const { CONNECTION_STATES, connectionRow, connectionRows, readAgentPreferences, readConnections, setConnected, writeConnections } = await import("../runtime/local-agents/connections.mjs")
const { KNOWN_AGENTS, detectAgents } = await import("../runtime/local-agents/catalog.mjs")
const { connectionsFile } = await import("../runtime/agent-service.mjs")
const { createStartScreen } = await import("../runtime/start-screen.mjs")
const { createAgentControl } = await import("../server/agent-control.mjs")

const FAKE = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url))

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

const recordOf = (file) => JSON.parse(fs.readFileSync(file, "utf8"))
const modeOf = (file) => fs.statSync(file).mode & 0o777

/** A table row whose fake agent starts in `mode`, whatever the hub's env says. */
function modeAgent(id, name, mode) {
  const file = path.join(tmp, `agent-${id}.sh`)
  fs.writeFileSync(file, `#!/bin/sh\nFAKE_ACP_MODE=${mode} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)}\n`)
  fs.chmodSync(file, 0o755)
  return { id, name, command: file, args: [] }
}

// ── The record ─────────────────────────────────────────────────────────────

await check("the record lives in the state folder, resolved per call", () => {
  assert.equal(connectionsFile(), path.join(process.env.HOME, ".local", "state", "dezzi", "agents.json"))
})

await check("a missing, unreadable, malformed or other-version record reads as nothing disconnected, never a throw", () => {
  const dir = path.join(tmp, "read")
  fs.mkdirSync(dir)
  const file = path.join(dir, "agents.json")
  assert.deepEqual(readConnections(file), { disconnected: [] }, "missing")
  for (const text of ["{", "null", "[]", '"jetski"', '{"version":2,"disconnected":["jetski"]}', '{"version":1,"disconnected":"jetski"}', '{"version":1}']) {
    fs.writeFileSync(file, text)
    assert.deepEqual(readConnections(file), { disconnected: [] }, text)
  }
  fs.writeFileSync(file, '{"version":1,"disconnected":["jetski"]}')
  fs.chmodSync(file, 0o000)
  try {
    // Root reads anything; everywhere else this is an unreadable file.
    if (process.getuid?.() !== 0) assert.deepEqual(readConnections(file), { disconnected: [] }, "unreadable")
  } finally {
    fs.chmodSync(file, 0o600)
  }
  assert.deepEqual(readConnections(path.join(dir, "missing-folder", "agents.json")), { disconnected: [] })
})

await check("reading keeps only catalog ids, once each, in catalog order", () => {
  const file = path.join(tmp, "read-ids.json")
  fs.writeFileSync(file, JSON.stringify({ version: 1, disconnected: ["codex", "/bin/sh", 7, "jetski", "codex", "../x", null] }))
  assert.deepEqual(readConnections(file), { disconnected: ["jetski", "codex"] })
})

await check("writing is whole and private: 0600 in a 0700 folder, catalog ids only, no temp file left", () => {
  const file = path.join(tmp, "write", "nested", "agents.json")
  assert.deepEqual(writeConnections(file, { disconnected: ["codex", "rm -rf /", "cloudcode"] }), { disconnected: ["cloudcode", "codex"] })
  assert.deepEqual(recordOf(file), { version: 1, disconnected: ["cloudcode", "codex"] })
  assert.equal(modeOf(file), 0o600)
  assert.equal(modeOf(path.dirname(file)), 0o700)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["agents.json"])
})

await check("setConnected writes only a change, and refuses an id outside the catalog", () => {
  const file = path.join(tmp, "set", "agents.json")
  assert.deepEqual(setConnected(file, "jetski", true), { disconnected: [] })
  assert.equal(fs.existsSync(file), false, "connecting a connected agent wrote a file")
  assert.deepEqual(setConnected(file, "jetski", false), { disconnected: ["jetski"] })
  assert.deepEqual(setConnected(file, "cloudcode", false), { disconnected: ["cloudcode", "jetski"] })
  assert.deepEqual(setConnected(file, "jetski", true), { disconnected: ["cloudcode"] })
  assert.deepEqual(recordOf(file), { version: 1, disconnected: ["cloudcode"] })
  assert.throws(() => setConnected(file, "../../bin/sh", false), /unknown agent/)
  assert.throws(() => setConnected(file, "tester", false), /unknown agent/)
})

await check("optional sessionUrls and projects in agents.json are read safely and preserved across setConnected", () => {
  const file = path.join(tmp, "prefs", "agents.json")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      disconnected: [],
      sessionUrls: { codex: "codex://threads/{sessionId}", bad: 123 },
      projects: ["/tmp/proj-a", "relative/ignored", "/tmp/proj-a"],
    })
  )
  assert.deepEqual(readAgentPreferences(file), {
    sessionUrls: { codex: "codex://threads/{sessionId}" },
    projects: ["/tmp/proj-a"],
  })
  setConnected(file, "codex", false)
  assert.deepEqual(recordOf(file), {
    version: 1,
    disconnected: ["codex"],
    sessionUrls: { codex: "codex://threads/{sessionId}" },
    projects: ["/tmp/proj-a"],
  })
})

// ── Rows ───────────────────────────────────────────────────────────────────

await check("rows take the four states from detection and the record, in catalog order (a real PATH lookup, nothing run)", () => {
  const bin = path.join(tmp, "bin")
  fs.mkdirSync(bin)
  const sentinel = path.join(tmp, "ran")
  for (const name of ["cloudcode", "jetski", "claude", "codex-acp"]) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\ntouch ${JSON.stringify(sentinel)}\n`)
    fs.chmodSync(path.join(bin, name), 0o755)
  }
  const rows = connectionRows(detectAgents({ env: { PATH: bin } }), { disconnected: ["jetski"] }, new Map([["cloudcode", "1.2.3"], ["agy", "9"]]))
  assert.deepEqual(
    rows.map((row) => [row.id, row.state, row.version]),
    [["cloudcode", "connected", "1.2.3"], ["jetski", "off", null], ["agy", "missing", null], ["gemini", "missing", null], ["cursor", "missing", null], ["claude", "adapter", null], ["codex", "connected", null]]
  )
  assert.deepEqual(rows[5], { id: "claude", name: "Claude Code", state: "adapter", command: "claude-agent-acp", version: null, needs: { cli: "claude", package: "@agentclientprotocol/claude-agent-acp" } })
  assert.deepEqual(rows[0], { id: "cloudcode", name: "CloudCode", state: "connected", command: "cloudcode", version: "1.2.3", needs: null })
  assert.ok(rows.every((row) => CONNECTION_STATES.includes(row.state)))
  assert.equal(fs.existsSync(sentinel), false)
})

await check("a catalog agent a table leaves out is missing; a table's own agent comes after the catalog", () => {
  const rows = connectionRows([{ id: "tester", name: "Tester", command: "/x", installed: true }, { id: "cloudcode", name: "CloudCode", command: "/y", installed: true }])
  assert.deepEqual(rows.map((row) => row.id), [...KNOWN_AGENTS.map((agent) => agent.id), "tester"])
  assert.equal(rows.find((row) => row.id === "jetski").state, "missing")
  assert.equal(rows.find((row) => row.id === "codex").needs, null, "a missing adapter whose CLI is not found needs nothing named")
  assert.equal(connectionRow({ id: "x", command: "x", installed: true }).name, "x")
})

// ── The start screen's two routes ─────────────────────────────────────────

const log = path.join(tmp, "connect.log")
const TABLE = [
  { id: "cloudcode", name: "CloudCode", command: process.execPath, args: [FAKE] },
  modeAgent("jetski", "JetSki", "silent"),
  modeAgent("agy", "Antigravity", "exit-on-start"),
  modeAgent("gemini", "Gemini CLI", "v2"),
  { id: "claude", name: "Claude Code", command: "claude-agent-acp", installed: false, adapter: { cli: "claude", package: "@agentclientprotocol/claude-agent-acp", cliFound: true } },
  { id: "codex", name: "Codex", command: "codex-acp", installed: false, adapter: { cli: "codex", package: "@agentclientprotocol/codex-acp", cliFound: false } },
  { id: "tester", name: "Tester", command: process.execPath, args: [FAKE] },
]
const screen = await createStartScreen({
  host: "127.0.0.1",
  port: 0,
  preferredPort: 0,
  log: () => {},
  deskNames: () => ({}),
  mcp: {
    file: path.join(tmp, "mcp.json"),
    port: 0,
    agents: TABLE,
    agentEnv: { ...process.env, PATH: `${process.env.PATH}${path.delimiter}/usr/local/bin`, FAKE_ACP_MODE: "", FAKE_ACP_LOG: log },
    // Long enough for the check that must pass (CloudCode) on a loaded Mac; the silent agent waits it out once.
    agentRuns: { probeTimeoutMs: 5_000, killGraceMs: 500 },
  },
})
const bare = await createStartScreen({ host: "127.0.0.1", port: 0, preferredPort: 0, log: () => {}, deskNames: () => ({}) })

/** A raw request, so a test can send any header (Origin) and any body. */
function request(base, method, route, { body, headers = {} } = {}) {
  const url = new URL(route, `${base}/`)
  const payload = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: { ...(payload !== undefined ? { "content-type": "application/json" } : {}), ...headers } }, (res) => {
      let text = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => (text += chunk))
      res.on("end", () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }))
    })
    req.on("error", reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}
const call = (method, route, body, headers) => request(screen.url, method, route, { body, headers })
const rowOf = (answer, id) => answer.body.agents.find((row) => row.id === id)
const initializes = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter((line) => JSON.parse(line).method === "initialize").length : 0)

await check("GET /api/agents: a row per catalog agent, in catalog order, then the table's own", async () => {
  const answer = await call("GET", "api/agents")
  assert.equal(answer.status, 200)
  assert.deepEqual(answer.body.agents.map((row) => [row.id, row.state]), [["cloudcode", "connected"], ["jetski", "connected"], ["agy", "connected"], ["gemini", "connected"], ["cursor", "missing"], ["claude", "adapter"], ["codex", "missing"], ["tester", "connected"]])
  assert.deepEqual(rowOf(answer, "claude").needs, { cli: "claude", package: "@agentclientprotocol/claude-agent-acp" })
  assert.equal(initializes(), 0, "listing started an agent")
})

await check("POST /api/agents disconnect: 200 with the row, written at once to the state folder, and Send to leaves it out", async () => {
  const answer = await call("POST", "api/agents", { id: "cloudcode", connected: false })
  assert.equal(answer.status, 200)
  assert.deepEqual(answer.body, { ok: true, agent: { id: "cloudcode", name: "CloudCode", state: "off", command: process.execPath, version: null, needs: null } })
  assert.deepEqual(recordOf(connectionsFile()), { version: 1, disconnected: ["cloudcode"] })
  assert.equal(initializes(), 0, "Disconnect started the agent")
  assert.equal(rowOf(await call("GET", "api/agents"), "cloudcode").state, "off")
  const sendTo = await call("GET", "api/agent/agents", undefined, { "x-dezzi-token": screen.mcpToken })
  assert.equal(sendTo.status, 200)
  assert.deepEqual(sendTo.body.agents.map((agent) => agent.id), ["jetski", "agy", "gemini", "tester"], "Send to still lists a disconnected agent")
})

await check("the editor's own service reads the record the start screen wrote", async () => {
  const control = createAgentControl({ projectRoot: tmp, service: { agents: TABLE, env: { ...process.env, PATH: `${process.env.PATH}${path.delimiter}/usr/local/bin` }, askShell: async () => null } })
  try {
    const ids = (await control.agents()).map((agent) => agent.id)
    assert.ok(ids.includes("jetski") && !ids.includes("cloudcode"), JSON.stringify(ids))
  } finally {
    await control.close?.()
  }
})

await check("POST /api/agents connect: two at once share one check (initialize only), then 200 connected with the version", async () => {
  const before = initializes()
  const [one, two] = await Promise.all([call("POST", "api/agents", { id: "cloudcode", connected: true }), call("POST", "api/agents", { id: "cloudcode", connected: true })])
  assert.equal(one.status, 200, JSON.stringify(one.body))
  assert.equal(two.status, 200, JSON.stringify(two.body))
  assert.deepEqual(one.body, { ok: true, agent: { id: "cloudcode", name: "CloudCode", state: "connected", command: process.execPath, version: "0.0.1", needs: null } })
  assert.equal(initializes() - before, 1, "two connects ran two checks")
  const methods = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line).method)
  assert.ok(methods.every((method) => method === "initialize"), "a check opened a session or sent a prompt")
  assert.deepEqual(recordOf(connectionsFile()), { version: 1, disconnected: [] })
})

await check("POST /api/agents 400: a body that is not { id: string, connected: boolean }, or an id outside the catalog", async () => {
  const unknown = "Dezzi does not know that agent."
  const shape = "Send { id, connected } to connect or disconnect an agent."
  const cases = [
    [{ id: "tester", connected: true }, unknown],
    [{ id: "../../bin/sh", connected: false }, unknown],
    [{ id: "constructor", connected: false }, unknown],
    [{ id: "cloudcode", connected: "true" }, shape],
    [{ id: "cloudcode" }, shape],
    [{ id: ["cloudcode"], connected: true }, shape],
    [{ id: "cloudcode", connected: true, command: "/bin/sh" }, shape],
    [[{ id: "cloudcode", connected: true }], shape],
    ["null", shape],
    ["", shape],
  ]
  for (const [body, error] of cases) {
    const answer = await call("POST", "api/agents", body)
    assert.equal(answer.status, 400, JSON.stringify(body))
    assert.deepEqual(answer.body, { error }, JSON.stringify(body))
  }
  assert.equal((await call("POST", "api/agents", "{not json")).status, 400)
  assert.deepEqual(recordOf(connectionsFile()), { version: 1, disconnected: [] }, "a refused body wrote the record")
})

await check("POST /api/agents 409: connect an agent that is not installed, or one that needs its adapter, with the row", async () => {
  const adapter = await call("POST", "api/agents", { id: "claude", connected: true })
  assert.equal(adapter.status, 409)
  assert.equal(adapter.body.error, "Claude Code needs its adapter. Install it with: npm install -g @agentclientprotocol/claude-agent-acp")
  assert.equal(adapter.body.agent.state, "adapter")
  const missing = await call("POST", "api/agents", { id: "cursor", connected: true })
  assert.deepEqual({ status: missing.status, error: missing.body.error, state: missing.body.agent.state }, { status: 409, error: "Cursor is not installed on this Mac.", state: "missing" })
})

await check("POST /api/agents 502: no answer in time, an agent that quits, another protocol; the row keeps its state", async () => {
  await call("POST", "api/agents", { id: "jetski", connected: false })
  const silent = await call("POST", "api/agents", { id: "jetski", connected: true })
  assert.equal(silent.status, 502)
  assert.deepEqual(silent.body, { error: "JetSki did not answer in 5 seconds.", agent: { id: "jetski", name: "JetSki", state: "off", command: TABLE[1].command, version: null, needs: null } })
  const quits = await call("POST", "api/agents", { id: "agy", connected: true })
  assert.equal(quits.status, 502)
  assert.match(quits.body.error, /^Antigravity quit before it could start\. Run .+ in a terminal to see why\.$/)
  assert.equal(quits.body.agent.state, "connected", "a failed check took a connected agent out")
  const v2 = await call("POST", "api/agents", { id: "gemini", connected: true })
  assert.deepEqual({ status: v2.status, error: v2.body.error, state: v2.body.agent.state }, { status: 502, error: "Gemini CLI speaks a different version of the agent protocol than Dezzi.", state: "connected" })
  assert.deepEqual(recordOf(connectionsFile()), { version: 1, disconnected: ["jetski"] }, "a failed check changed the record")
})

await check("a screen without the hub: GET answers no agents, POST 503", async () => {
  assert.deepEqual(await request(bare.url, "GET", "api/agents"), { status: 200, body: { agents: [] } })
  const answer = await request(bare.url, "POST", "api/agents", { body: { id: "cloudcode", connected: true } })
  assert.equal(answer.status, 503)
  assert.equal(typeof answer.body.error, "string")
  assert.deepEqual(Object.keys(answer.body), ["error"])
})

await check("the routes stay loopback- and JSON-only: a form post is 415, a foreign Origin 403, another method 405", async () => {
  const form = await call("POST", "api/agents", "id=cloudcode&connected=false", { "content-type": "application/x-www-form-urlencoded" })
  assert.equal(form.status, 415)
  const plain = await call("POST", "api/agents", JSON.stringify({ id: "cloudcode", connected: false }), { "content-type": "text/plain" })
  assert.equal(plain.status, 415)
  const foreign = await call("POST", "api/agents", { id: "cloudcode", connected: false }, { origin: "https://example.com" })
  assert.equal(foreign.status, 403)
  const read = await call("GET", "api/agents", undefined, { origin: "https://example.com" })
  assert.equal(read.status, 403)
  assert.equal((await call("PUT", "api/agents", { id: "cloudcode", connected: false })).status, 405)
  assert.deepEqual(recordOf(connectionsFile()), { version: 1, disconnected: ["jetski"] }, "a refused request wrote the record")
})

screen.close()
bare.close()
// The hub's close kills its agents at once; give the sockets a moment to go.
await new Promise((resolve) => setTimeout(resolve, 100))
fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
