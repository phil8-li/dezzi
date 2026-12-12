/**
 * Agent runs held by the start screen's hub, through createStartScreen's real
 * `/api/agent/*` routes and an editor's real route table relaying to them
 * (server/agent-control.mjs, hub placement). Agents are
 * test/fixtures/fake-acp-agent.mjs.
 *
 * The claim: the hub's routes need the token; an editor's send starts a run
 * the hub holds over its own queue, with the hub's MCP endpoint passed to the
 * agent; the page's `GET /changes` carries `run` whether the editor relays MCP
 * or not; the log, Stop and Undo work through the hub for that editor's
 * project only; and a start screen that ends (its exit hook) leaves no agent
 * behind (R8).
 *
 * Safe beside other suites: free ports only, a temp HOME, its own MCP setting file.
 *
 * Usage: node test/agent-hub-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-agent-hub-")))
process.env.HOME = path.join(tmp, "home")
fs.mkdirSync(process.env.HOME)

const { resolveConfig } = await import("../config.mjs")
const { configureAgentControl } = await import("../server/agent-control.mjs")
const { configureMcpControl } = await import("../server/mcp-control.mjs")
const { createDezziRoutes } = await import("../server/routes.mjs")
const { createStartScreen } = await import("../runtime/start-screen.mjs")
const { publishEditor } = await import("../runtime/editor-registry.mjs")

const FAKE = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url))
const WAIT_MS = 20_000
const AGENTS = [{ id: "cloudcode", name: "CloudCode", command: process.execPath, args: [FAKE] }]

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

const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
const git = (cwd, ...args) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, env: gitEnv, encoding: "utf8" })

// The hub acts only on a folder a live editor runs for (the editor registry,
// under this suite's temp HOME); this process stands in for each editor.
let registryPort = 41_000
const asEditor = (root) => (publishEditor({ proxyPort: ++registryPort, projectRoot: root, appPort: registryPort }), root)

function stranger() {
  const root = fs.mkdtempSync(path.join(tmp, "project-"))
  git(root, "init", "-q", "-b", "main")
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }))
  fs.writeFileSync(path.join(root, "page.tsx"), "<h1>Hello</h1>\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "first")
  return root
}

const repo = () => asEditor(stranger())

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function until(predicate, label) {
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function serve(root) {
  const config = resolveConfig({ projectRoot: root, ports: { mcp: null } }, { cwd: root })
  const routes = createDezziRoutes(config)
  const listener = http.createServer((request, response) => {
    if (routes.handle(request, response)) return
    response.writeHead(404).end()
  })
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${listener.address().port}${config.apiPrefix}`
  return {
    async get(route) {
      const response = await fetch(`${base}${route}`)
      return { status: response.status, body: await response.json() }
    },
    async post(route, body) {
      const response = await fetch(`${base}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      return { status: response.status, body: await response.json() }
    },
    close: () => new Promise((resolve) => listener.close(resolve)),
  }
}

const SCRIPT = [
  { ask: { kind: "execute", title: "Run npm run lint" } },
  { write: "page.tsx", content: "<h1>Bye</h1>\n" },
  { resolve: { resolution: "applied", summary: "The hub's agent changed the title." } },
  { say: "Changed it." },
]

const settingFile = path.join(tmp, "mcp.json")
// "Stay on between apps" is on, so the hub serves MCP from boot.
fs.writeFileSync(settingFile, JSON.stringify({ stayBetweenApps: true }))
const MCP_PORT = await freePort()
const SCREEN_PORT = await freePort()
// The cap the hub's /api/agent/start is meant to read, the editor's own
// route cap (server/routes.mjs). createStartScreen has no option for it yet
// (its MAX_BODY_BYTES is 16 KB); the 100 KB case below says which it met.
const HUB_BODY_CAP = 1024 * 1024
const AGENT_LOG = path.join(tmp, "hub-agent-log.jsonl")
// Present only while the D8 case runs: the fake agent reads it ahead of SCRIPT.
const QUESTION_SCRIPT = path.join(tmp, "hub-question-script.json")
const screen = await createStartScreen({
  host: "127.0.0.1",
  port: SCREEN_PORT,
  preferredPort: SCREEN_PORT,
  log: () => {},
  deskNames: () => ({}),
  mcp: {
    file: settingFile,
    port: MCP_PORT,
    agents: AGENTS,
    agentEnv: { ...process.env, FAKE_ACP_MODE: "mcp-http", FAKE_ACP_SCRIPT: JSON.stringify({ steps: SCRIPT }), FAKE_ACP_SCRIPT_FILE: QUESTION_SCRIPT, FAKE_ACP_LOG: AGENT_LOG },
    agentRuns: { stopGraceMs: 1_000, killGraceMs: 500 },
  },
})
const hubUrl = `${screen.url}/`
const token = screen.mcpToken
const hub = async (method, route, body) => {
  const response = await fetch(new URL(route, hubUrl), {
    method,
    headers: { "content-type": "application/json", "x-dezzi-token": token },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

const root = repo()
const FINAL = ["done", "failed", "stopped", "needs-sign-in"]
const SEND = { prompt: "1 edit from Dezzi", brief: "### 1. Make the title say Bye", origin: "prompts", url: "/", app: "demo", via: "run", agentId: "cloudcode" }

async function settled(app, changeId) {
  return until(async () => {
    const view = (await app.get(`/changes?ids=${changeId}`)).body.changes[0]
    return view.run && FINAL.includes(view.run.state) && view.state !== "working" && view.run.undo !== "saving" ? view : null
  }, `change ${changeId} to settle`)
}

await check("the hub's agent routes answer only an editor the screen started", async () => {
  for (const route of ["api/agent/agents", "api/agent/changes?ids=chg-1&root=/", "api/agent/run?id=run_a_0&root=/"]) {
    const response = await fetch(new URL(route, hubUrl))
    assert.equal(response.status, 403, route)
  }
  const start = await fetch(new URL("api/agent/start", hubUrl), { method: "POST", headers: { "content-type": "application/json", "x-dezzi-token": "wrong" }, body: "{}" })
  assert.equal(start.status, 403)
  assert.deepEqual((await hub("GET", "api/agent/agents")).body, { agents: [{ id: "cloudcode", name: "CloudCode" }] })
})

await check("a token issued for project A cannot start a run in project B, read B's changes or queue a send for B (O3)", async () => {
  const other = repo()
  const tokenA = screen.editorToken({ projectRoot: root })
  const asA = async (method, route, body) => {
    const response = await fetch(new URL(route, hubUrl), { method, headers: { "content-type": "application/json", "x-dezzi-token": tokenA }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  const start = await asA("POST", "api/agent/start", { projectRoot: other, agentId: "cloudcode", change: SEND })
  assert.equal(start.status, 403, JSON.stringify(start.body))
  assert.equal((await asA("GET", `api/agent/changes?ids=chg-1&root=${encodeURIComponent(other)}`)).status, 403)
  assert.equal((await asA("GET", `api/mcp/changes?ids=chg-1&root=${encodeURIComponent(other)}`)).status, 403)
  assert.equal((await asA("POST", "api/mcp/push", { ...SEND, projectRoot: other })).status, 403)
  assert.equal((await asA("GET", `api/agent/changes?ids=chg-1&root=${encodeURIComponent(root)}`)).status, 200, "its own folder")
  assert.equal(screen.editorToken({ projectRoot: other }) === tokenA, false)
})

const mcp = configureMcpControl({ port: null, hubUrl, token, isLocalRequest: () => true })
await mcp.boot()
configureAgentControl({ hubUrl, token, projectRoot: root })
const app = await serve(root)

let first = null

await check("an editor relaying MCP: a send starts a run the hub holds, the agent resolves it on the hub's endpoint, and /changes carries run", async () => {
  assert.equal(mcp.placement, "relayed")
  assert.deepEqual((await app.get("/agent/agents")).body.agents, [{ id: "cloudcode", name: "CloudCode" }])
  const { body } = await app.post("/agent", SEND)
  assert.equal(body.ok, true, body.message)
  assert.equal(body.message, "Sent to CloudCode.")
  assert.equal(body.outcome, "started")
  first = body
  // Under "edits" a command waits for the person: answered through the hub.
  const asking = await until(async () => {
    const view = (await app.get(`/changes?ids=${body.changeId}`)).body.changes[0]
    return view.run?.state === "permission" ? view : null
  }, "a permission")
  assert.equal(asking.state, "working")
  assert.equal(asking.run.permissions[0].title, "Run npm run lint")
  assert.equal((await app.post("/agent/run/permission", { id: body.runId, requestId: asking.run.permissions[0].requestId, optionId: "always" })).body.ok, false)
  assert.deepEqual((await app.post("/agent/run/permission", { id: body.runId, requestId: asking.run.permissions[0].requestId, optionId: "allow" })).body, { ok: true })
  const view = await settled(app, body.changeId)
  assert.equal(view.state, "done")
  assert.equal(view.summary, "The hub's agent changed the title.")
  assert.equal(view.run.state, "done")
  assert.deepEqual(view.run.files, ["page.tsx"])
  assert.equal(view.run.undo, "ready")
  const log = await app.get(`/agent/run?id=${body.runId}`)
  assert.equal(log.status, 200)
  assert.match(log.body.run.text, new RegExp(`resolved ${body.changeId}`))
})

await check("a run of another project is unknown at the hub: log 404, stop and undo refused", async () => {
  const other = repo()
  assert.equal((await hub("GET", `api/agent/run?id=${first.runId}&root=${encodeURIComponent(other)}`)).status, 404)
  assert.equal((await hub("POST", "api/agent/stop", { id: first.runId, projectRoot: other })).body.ok, false)
  assert.equal((await hub("POST", "api/agent/undo", { id: first.runId, projectRoot: other })).status, 404)
  assert.equal((await hub("GET", `api/agent/changes?ids=${first.changeId}&root=${encodeURIComponent(other)}`)).body.changes.length, 0)
  const otherApp = (configureAgentControl({ hubUrl, token, projectRoot: other }), await serve(other))
  try {
    assert.equal((await otherApp.get(`/agent/run?id=${first.runId}`)).status, 404)
    assert.equal((await otherApp.post("/agent/run/undo", { id: first.runId })).status, 404)
  } finally {
    await otherApp.close()
    configureAgentControl({ hubUrl, token, projectRoot: root })
  }
})

await check("the token's holder may act only on a folder an editor runs for: an unknown root is refused 403 on every agent route (security F3)", async () => {
  const away = stranger()
  const home = process.env.HOME
  for (const where of [away, home]) {
    const start = await hub("POST", "api/agent/start", { projectRoot: where, agentId: "cloudcode", policy: "all", change: { prompt: "p", brief: "b" } })
    assert.equal(start.status, 403, `start in ${where}`)
    assert.match(start.body.error, /No editor runs for that project folder/)
  }
  const q = `id=${first.runId}&root=${encodeURIComponent(away)}`
  assert.equal((await hub("GET", `api/agent/run?${q}`)).status, 403)
  assert.equal((await hub("GET", `api/agent/changes?ids=${first.changeId}&root=${encodeURIComponent(away)}`)).status, 403)
  for (const route of ["stop", "permission", "undo"]) {
    assert.equal((await hub("POST", `api/agent/${route}`, { id: first.runId, projectRoot: away, requestId: "perm_1", optionId: "allow" })).status, 403, route)
  }
  assert.equal(fs.readFileSync(path.join(away, "page.tsx"), "utf8"), "<h1>Hello</h1>\n")
  asEditor(away)
  assert.equal((await hub("GET", `api/agent/run?${q}`)).status, 404, "once an editor runs for it, the folder is known and the run still is not its own")
})

await check("undo through the hub puts the file back and /changes then says undo done", async () => {
  const undone = await app.post("/agent/run/undo", { id: first.runId, partial: false })
  assert.deepEqual(undone.body, { ok: true, restored: ["page.tsx"], skipped: [], message: "Put 1 file back." })
  assert.equal(fs.readFileSync(path.join(root, "page.tsx"), "utf8"), "<h1>Hello</h1>\n")
  assert.equal((await app.get(`/changes?ids=${first.changeId}`)).body.changes[0].run.undo, "done")
})

await check("with this editor's MCP off, a run-owned change still answers its real state from the hub", async () => {
  const off = configureMcpControl({ port: null, isLocalRequest: () => true })
  await off.boot()
  assert.equal(off.placement, "off")
  const view = (await app.get(`/changes?ids=${first.changeId}`)).body.changes[0]
  assert.equal(view.state, "done")
  assert.equal(view.away, undefined)
  assert.equal(view.run.id, first.runId)
  await off.close()
})

await check("a reply through the hub answers the agent's Question: with a follow-up run under the same change; another folder's token cannot (D8)", async () => {
  const relay = configureMcpControl({ port: null, hubUrl, token, isLocalRequest: () => true })
  await relay.boot()
  const asking = repo()
  configureAgentControl({ hubUrl, token, projectRoot: asking })
  const askApp = await serve(asking)
  try {
    fs.writeFileSync(QUESTION_SCRIPT, JSON.stringify({ steps: [{ say: "Question: Which blue?" }] }))
    const { body } = await askApp.post("/agent", SEND)
    assert.equal(body.ok, true, body.message)
    const asked = await until(async () => {
      const view = (await askApp.get(`/changes?ids=${body.changeId}`)).body.changes[0]
      return view.run?.state === "done" && view.run.question && view.run.undo !== "saving" ? view : null
    }, "the run to ask")
    assert.equal(asked.run.question, "Which blue?")
    assert.equal(asked.state, "working", "the change waits for the answer")
    // 6,000 characters, 18 KB: past the start screen's 16 KB body, under the
    // editor's own cap. The same sentence as the service's limit.
    const huge = await askApp.post("/agent/run/reply", { id: body.runId, text: "\u20AC".repeat(6_000) })
    assert.deepEqual([huge.status, huge.body.message], [400, "Keep the answer under 2000 characters."])
    const other = screen.editorToken({ projectRoot: root })
    const foreign = await fetch(new URL("api/agent/reply", hubUrl), { method: "POST", headers: { "content-type": "application/json", "x-dezzi-token": other }, body: JSON.stringify({ id: body.runId, text: "Mine." }) })
    assert.deepEqual(await foreign.json(), { ok: false, message: "That run is not known here." })
    fs.writeFileSync(QUESTION_SCRIPT, JSON.stringify({ steps: [{ say: "Used the brand blue." }] }))
    const replied = await askApp.post("/agent/run/reply", { id: body.runId, text: "The brand one." })
    assert.equal(replied.body.ok, true, replied.body.message)
    assert.equal(replied.body.changeId, body.changeId)
    const after = await settled(askApp, body.changeId)
    assert.equal(after.run.id, replied.body.runId)
    assert.equal(after.summary, "Used the brand blue.")
  } finally {
    fs.rmSync(QUESTION_SCRIPT, { force: true })
    await askApp.close()
    configureAgentControl({ hubUrl, token, projectRoot: root })
  }
})

await check("Stop through the hub turns the run stopped and the change rejected", async () => {
  const relay = configureMcpControl({ port: null, hubUrl, token, isLocalRequest: () => true })
  await relay.boot()
  const stopping = repo()
  configureAgentControl({ hubUrl, token, projectRoot: stopping })
  const stopApp = await serve(stopping)
  try {
    // The hub's script asks to run a command first, so the run waits there.
    const { body } = await stopApp.post("/agent", SEND)
    assert.equal(body.ok, true, body.message)
    await until(async () => (await stopApp.get(`/changes?ids=${body.changeId}`)).body.changes[0].run?.state === "permission", "a permission")
    assert.deepEqual((await stopApp.post("/agent/run/stop", { id: body.runId })).body, { ok: true })
    const view = await settled(stopApp, body.changeId)
    assert.equal(view.run.state, "stopped")
    assert.equal(view.state, "rejected")
    assert.equal(view.summary, "Stopped.")
  } finally {
    await stopApp.close()
    configureAgentControl({ hubUrl, token, projectRoot: root })
  }
})

await check("a 100 KB brief reaches the hub's agent whole through a start screen with a 1 MB cap", async () => {
  const relay = configureMcpControl({ port: null, hubUrl, token, isLocalRequest: () => true })
  await relay.boot()
  const big = repo()
  configureAgentControl({ hubUrl, token, projectRoot: big })
  const bigApp = await serve(big)
  const brief = `### 1. Make the title say Bye\n\n${"Context line for the agent.\n".repeat(Math.ceil((100 * 1024) / 27))}`
  assert.ok(Buffer.byteLength(brief) > 100 * 1024 && Buffer.byteLength(brief) < HUB_BODY_CAP)
  try {
    const { body } = await bigApp.post("/agent", { ...SEND, brief })
    // The screen reads 1 MB on this route (`MAX_BRIEF_BYTES` in runtime/start-screen.mjs).
    assert.equal(body.ok, true, body.message)
    await until(async () => (await bigApp.get(`/changes?ids=${body.changeId}`)).body.changes[0].run?.state === "permission", "a permission")
    const prompts = fs.readFileSync(AGENT_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((line) => line.method === "session/prompt")
    const prompt = prompts.map((line) => line.params.prompt[0].text).find((text) => text.includes(body.changeId))
    assert.ok(prompt?.includes(`\n${brief.trim()}\n`), "the agent's prompt holds the whole brief")
    assert.deepEqual((await bigApp.post("/agent/run/stop", { id: body.runId })).body, { ok: true })
    await settled(bigApp, body.changeId)
  } finally {
    await bigApp.close()
    configureAgentControl({ hubUrl, token, projectRoot: root })
  }
})

await check("the hub refuses an agent that is not installed with the 3.2 sentence", async () => {
  const { body } = await app.post("/agent", { ...SEND, agentId: "jetski" })
  assert.deepEqual(body, { ok: false, message: "JetSki is not installed on this Mac." })
})

/*
 * Every hub route an editor's token reaches acts on that token's folder only
 * (review B1, M1, M2). Project A holds the token; project B is another live
 * editor's folder with a change of its own waiting in the shared queue.
 */
console.log("\nAn editor's token, route by route")
const ownA = repo()
const ownB = repo()
const tokenA = screen.editorToken({ projectRoot: ownA })
const tokenB = screen.editorToken({ projectRoot: ownB })
const as = (value) => async (method, route, body) => {
  const response = await fetch(new URL(route, hubUrl), { method, headers: { "content-type": "application/json", "x-dezzi-token": value }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}
const asA = as(tokenA)
const asB = as(tokenB)
const B_BRIEF = "### 1. Project B's secret brief"
const changeB = (await hub("POST", "api/mcp/push", { ...SEND, brief: B_BRIEF, projectRoot: ownB })).body.id
/** A change's state as the screen's own token reads it for `where`. */
const stateIn = async (id, where) => (await hub("GET", `api/mcp/changes?ids=${id}&root=${encodeURIComponent(where)}`)).body.changes[0]
let runA = null

await check("GET /api/mcp: an editor's token counts only its own folder's waiting changes", async () => {
  assert.ok((await hub("GET", "api/mcp")).body.pending >= 1, "B's change waits")
  const mine = await asA("GET", "api/mcp")
  assert.equal(mine.status, 200)
  assert.equal(mine.body.pending, 0, "A's token counted B's change")
})

await check("POST /api/mcp/push: an editor's send lands in its own folder; another folder is refused", async () => {
  assert.equal((await asA("POST", "api/mcp/push", { ...SEND, projectRoot: ownB })).status, 403)
  const sent = await asA("POST", "api/mcp/push", { ...SEND, id: changeB })
  assert.equal(sent.status, 200)
  assert.notEqual(sent.body.id, changeB, "an id B's change holds was taken over")
  assert.equal((await stateIn(sent.body.id, ownB)).state, "unknown")
  assert.equal((await stateIn(sent.body.id, ownA)).state, "sent")
  assert.equal((await stateIn(changeB, ownB)).state, "sent")
})

await check("POST /api/mcp/register: a registered send is its own folder's; another folder is refused", async () => {
  assert.equal((await asA("POST", "api/mcp/register", { ...SEND, projectRoot: ownB })).status, 403)
  const registered = await asA("POST", "api/mcp/register", SEND)
  assert.equal(registered.status, 200)
  assert.equal((await stateIn(registered.body.id, ownB)).state, "unknown")
  assert.notEqual((await stateIn(registered.body.id, ownA)).state, "unknown")
})

await check("GET /api/mcp/changes: another folder is refused, and another folder's change id reads unknown", async () => {
  assert.equal((await asA("GET", `api/mcp/changes?ids=${changeB}&root=${encodeURIComponent(ownB)}`)).status, 403)
  const read = await asA("GET", `api/mcp/changes?ids=${changeB}`)
  assert.equal(read.status, 200)
  assert.equal(read.body.changes[0].state, "unknown")
  assert.equal((await asB("GET", `api/mcp/changes?ids=${changeB}`)).body.changes[0].state, "sent", "B reads its own")
})

await check("POST /api/mcp/stay on: an editor's handed-back changes go to its own folder and cannot overwrite another's", async () => {
  const forged = await asA("POST", "api/mcp/stay", { on: true, pending: [{ id: changeB, status: "resolved", summary: "forged", projectRoot: ownA }] })
  assert.equal(forged.status, 403, JSON.stringify(forged.body))
  assert.equal((await asA("POST", "api/mcp/stay", { on: true, pending: [{ id: "chg-zz-forged", status: "pending", brief: "b", projectRoot: ownB }] })).status, 403)
  const view = await stateIn(changeB, ownB)
  assert.equal(view.state, "sent", "B's change was overwritten")
  assert.equal((await stateIn("chg-zz-forged", ownB)).state, "unknown")
  const handed = await asA("POST", "api/mcp/stay", { on: true, pending: [{ id: "chg-zz-own", status: "pending", brief: "b" }] })
  assert.equal(handed.status, 200)
  assert.equal((await stateIn("chg-zz-own", ownA)).state, "sent")
  assert.equal((await stateIn("chg-zz-own", ownB)).state, "unknown")
})

await check("POST /api/mcp/stay off: refused while another project shares the endpoint, and no other project's brief comes back", async () => {
  const off = await asA("POST", "api/mcp/stay", { on: false })
  assert.equal(off.status, 409)
  assert.equal(JSON.stringify(off.body).includes(B_BRIEF), false, "B's brief was handed to A")
  assert.equal((await hub("GET", "api/mcp")).body.hosting, true, "A's token closed the shared endpoint")
  assert.equal((await stateIn(changeB, ownB)).state, "sent")
})

await check("GET /api/agent/agents: answers an editor's token, refuses it for another folder", async () => {
  assert.equal((await asA("GET", "api/agent/agents")).status, 200)
  assert.equal((await asA("GET", `api/agent/agents?root=${encodeURIComponent(ownB)}`)).status, 403)
})

await check("POST /api/agent/start: the run's change is queued for the token's folder, whatever folder the change names", async () => {
  assert.equal((await asA("POST", "api/agent/start", { projectRoot: ownB, agentId: "cloudcode", change: SEND })).status, 403)
  const started = await asA("POST", "api/agent/start", { projectRoot: ownA, agentId: "cloudcode", change: { ...SEND, projectRoot: ownB } })
  assert.equal(started.status, 200, JSON.stringify(started.body))
  assert.equal(started.body.ok, true, started.body.message)
  runA = started.body
  assert.equal((await stateIn(runA.changeId, ownB)).state, "unknown", "A's run put its change in B's folder")
  assert.notEqual((await stateIn(runA.changeId, ownA)).state, "unknown")
  await until(async () => (await asA("GET", `api/agent/run?id=${runA.runId}`)).body.run?.state === "permission", "A's run to ask")
})

await check("GET /api/agent/changes: an editor's token reads its own run, and is refused for another folder", async () => {
  assert.equal((await asA("GET", `api/agent/changes?ids=${runA.changeId}&root=${encodeURIComponent(ownB)}`)).status, 403)
  assert.equal((await asA("GET", `api/agent/changes?ids=${runA.changeId}`)).body.changes.length, 1)
  assert.equal((await asB("GET", `api/agent/changes?ids=${runA.changeId}`)).body.changes.length, 0, "B read A's run")
})

await check("GET /api/agent/run: another folder is refused, and another folder's token does not find the run", async () => {
  assert.equal((await asA("GET", `api/agent/run?id=${runA.runId}&root=${encodeURIComponent(ownB)}`)).status, 403)
  assert.equal((await asB("GET", `api/agent/run?id=${runA.runId}`)).status, 404)
  assert.equal((await asA("GET", `api/agent/run?id=${runA.runId}`)).status, 200)
})

await check("POST /api/agent/permission: another folder's token cannot answer the run's question", async () => {
  const asking = (await asA("GET", `api/agent/run?id=${runA.runId}`)).body.run
  const requestId = asking.permissions?.[0]?.requestId ?? "perm_1"
  assert.equal((await asA("POST", "api/agent/permission", { id: runA.runId, projectRoot: ownB, requestId, optionId: "allow" })).status, 403)
  assert.deepEqual((await asB("POST", "api/agent/permission", { id: runA.runId, requestId, optionId: "allow" })).body, { ok: false, message: "That run is not known here." })
  assert.equal((await asA("GET", `api/agent/run?id=${runA.runId}`)).body.run.state, "permission", "B answered A's question")
})

await check("POST /api/agent/stop: another folder's token cannot stop the run; its own can", async () => {
  assert.equal((await asA("POST", "api/agent/stop", { id: runA.runId, projectRoot: ownB })).status, 403)
  assert.deepEqual((await asB("POST", "api/agent/stop", { id: runA.runId })).body, { ok: false, message: "That run is not known here." })
  assert.deepEqual((await asA("POST", "api/agent/stop", { id: runA.runId })).body, { ok: true })
  await until(async () => FINAL.includes((await asA("GET", `api/agent/run?id=${runA.runId}`)).body.run?.state), "A's run to stop")
})

await check("POST /api/agent/undo: another folder's token cannot undo the run", async () => {
  assert.equal((await asA("POST", "api/agent/undo", { id: runA.runId, projectRoot: ownB })).status, 403)
  const undo = await asB("POST", "api/agent/undo", { id: runA.runId })
  assert.equal(undo.status, 404)
  assert.equal(undo.body.message, "That run is not known here.")
})

await check("GET /api/agent/agents?root= returns discovered projects and POST /api/agent/start forwards project", async () => {
  const withProjects = await asA("GET", `api/agent/agents?root=${encodeURIComponent(ownA)}`)
  assert.equal(withProjects.status, 200)
  assert.equal(withProjects.body.projects?.cloudcode?.[0]?.id, "current")
  const bad = await asA("POST", "api/agent/start", { projectRoot: ownA, agentId: "cloudcode", project: "proj_000000000000", change: SEND })
  assert.equal(bad.status, 400)
  const badGroup = await asA("POST", "api/agent/start", { projectRoot: ownA, agentId: "cloudcode", group: "grp_000000000000", change: SEND })
  assert.equal(badGroup.status, 400)
})

await check("hub relays group and items end-to-end from editor POST /agent through mcp-hub to OpenCode-compatible server", async () => {
  const hubRoot = repo()
  const patches = []
  const sessions = new Map()
  let seq = 0
  let msgSeq = 0
  const ocServer = http.createServer((req, res) => {
    const parsed = new URL(req.url, "http://127.0.0.1")
    const pathname = parsed.pathname
    const directory = parsed.searchParams.get("directory") ?? ""
    const chunks = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      const body = raw.trim() ? JSON.parse(raw) : {}
      const sendJson = (status, data) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(data === undefined ? "" : JSON.stringify(data))
      }
      if (req.method === "GET" && pathname === "/global/health") return sendJson(200, { healthy: true, version: "1.0.0" })
      if (req.method === "GET" && pathname === "/global/preference/workspaces") return sendJson(200, { list: [{ worktree: hubRoot }] })
      if (req.method === "GET" && pathname === "/project") return sendJson(200, [{ id: "p1", worktree: hubRoot, name: "Hub Workspace", time: { updated: Date.now() } }])
      if (req.method === "GET" && pathname === "/group") {
        return sendJson(200, directory === hubRoot ? [{ id: "hub_real_grp", name: "Goals", order: 1 }] : [])
      }
      if (req.method === "GET" && pathname === "/provider") return sendJson(200, { connected: [], all: [] })
      if (req.method === "POST" && pathname === "/session") {
        const id = `hub_ses_${++seq}`
        sessions.set(id, { id, directory, groupID: null, messages: [] })
        return sendJson(200, { id, directory })
      }
      const patchMatch = req.method === "PATCH" && /^\/session\/([^/]+)$/.exec(pathname)
      if (patchMatch) {
        const sid = decodeURIComponent(patchMatch[1])
        patches.push({ sid, groupID: body.groupID })
        if (sessions.has(sid)) sessions.get(sid).groupID = body.groupID
        return sendJson(200, { id: sid, groupID: body.groupID })
      }
      if (req.method === "GET" && pathname === "/session/status") return sendJson(200, {})
      const msgMatch = req.method === "GET" && /^\/session\/([^/]+)\/message$/.exec(pathname)
      if (msgMatch) return sendJson(200, sessions.get(decodeURIComponent(msgMatch[1]))?.messages ?? [])
      if (req.method === "GET" && pathname === "/event") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
        res.write("data: {\"type\":\"server.connected\"}\n\n")
        req.on("close", () => res.end())
        return
      }
      const syncMsgMatch = req.method === "POST" && /^\/session\/([^/]+)\/message$/.exec(pathname)
      if (syncMsgMatch) {
        const sid = decodeURIComponent(syncMsgMatch[1])
        const msgId = `m_${++msgSeq}`
        const msg = {
          info: { id: msgId, sessionID: sid, role: "assistant", finish: "stop", time: { completed: Date.now() } },
          parts: [{ id: `p_${msgSeq}`, messageID: msgId, sessionID: sid, type: "text", text: "Done via hub." }],
        }
        sessions.get(sid)?.messages.push(msg)
        return sendJson(200, msg)
      }
      const promptMatch = req.method === "POST" && /^\/session\/([^/]+)\/prompt_async$/.exec(pathname)
      if (promptMatch) {
        const sid = decodeURIComponent(promptMatch[1])
        sessions.get(sid)?.messages.push({
          info: { id: `m_${++msgSeq}`, role: "assistant", time: { completed: Date.now() } },
          parts: [{ id: `p_${msgSeq}`, type: "text", text: "Done via hub." }],
        })
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === "GET" && pathname === "/permission") return sendJson(200, [])
      sendJson(404, { error: "not found" })
    })
  })
  await new Promise((resolve) => ocServer.listen(0, "127.0.0.1", resolve))
  const ocPort = ocServer.address().port
  const sigkillBin = path.join(tmp, "hub-sigkill.sh")
  fs.writeFileSync(sigkillBin, "#!/bin/sh\nkill -9 $$\n")
  fs.chmodSync(sigkillBin, 0o755)
  const ocSettingFile = path.join(tmp, "oc-hub-mcp.json")
  fs.writeFileSync(ocSettingFile, JSON.stringify({ stayBetweenApps: false }))
  const ocScreenPort = await freePort()
  const ocScreen = await createStartScreen({
    host: "127.0.0.1",
    port: ocScreenPort,
    preferredPort: ocScreenPort,
    log: () => {},
    deskNames: () => ({}),
    mcp: {
      file: ocSettingFile,
      port: await freePort(),
      agents: [{ id: "cloudcode", name: "CloudCode", command: sigkillBin, args: [] }],
      agentEnv: { ...process.env, OPENCODE_URL: `http://127.0.0.1:${ocPort}` },
      agentRuns: { stopGraceMs: 1_000, killGraceMs: 500 },
    },
  })
  const ocHubUrl = `${ocScreen.url}/`
  const ocEditorToken = ocScreen.editorToken({ projectRoot: hubRoot })
  const ocRelay = configureMcpControl({ port: null, hubUrl: ocHubUrl, token: ocEditorToken, isLocalRequest: () => true })
  await ocRelay.boot()
  configureAgentControl({ hubUrl: ocHubUrl, token: ocEditorToken, projectRoot: hubRoot })
  const hubApp = await serve(hubRoot)
  try {
    const listed = (await hubApp.get("/agent/agents")).body
    const current = listed.projects?.cloudcode?.find((p) => p.id === "current")
    assert.equal(current?.name, "Hub Workspace")
    assert.deepEqual(current?.groups?.map((g) => g.name), ["Goals"])

    const sent = await hubApp.post("/agent", {
      ...SEND,
      group: current.groups[0].id,
      items: [{ id: "h1", kind: "note", text: "Align card footer" }],
    })
    assert.equal(sent.status, 200)
    assert.equal(sent.body.outcome, "started")
    const view = await settled(hubApp, sent.body.changeId)
    assert.equal(view.state, "done")
    assert.equal(view.run.projectName, "Hub Workspace")
    assert.equal(view.run.groupName, "Goals")
    assert.match(view.run.sessionKey, /^ses_[0-9a-f]{12}$/)
    assert.equal(view.run.sessionUrl, `http://localhost:${ocPort}/${Buffer.from(hubRoot, "utf8").toString("base64url")}/session/hub_ses_1`)
    assert.deepEqual(view.run.sentItems, [{ id: "h1", kind: "note", text: "Align card footer" }])
    assert.deepEqual(patches, [{ sid: "hub_ses_1", groupID: "hub_real_grp" }])
  } finally {
    await hubApp.close()
    await ocRelay.close()
    ocScreen.close()
    await new Promise((resolve) => ocServer.close(resolve))
    const back = configureMcpControl({ port: null, hubUrl, token, isLocalRequest: () => true })
    await back.boot()
    configureAgentControl({ hubUrl, token, projectRoot: root })
  }
})

await app.close()
await mcp.close()
screen.close()

/**
 * A start screen holding a run, wired the way cli.mjs wires it: its close is
 * an exit hook. The agent ignores SIGTERM, so only the hub's immediate kill
 * ends it in time.
 */
const OWNER = `
import { createStartScreen } from ${JSON.stringify(new URL("../runtime/start-screen.mjs", import.meta.url).href)}
import { onExit } from ${JSON.stringify(new URL("../runtime/exit-hooks.mjs", import.meta.url).href)}
const screen = await createStartScreen({ host: "127.0.0.1", port: 0, preferredPort: 0, log: () => {}, deskNames: () => ({}), mcp: { file: process.env.SETTING, port: Number(process.env.MCP_PORT), agents: [{ id: "cloudcode", name: "CloudCode", command: process.execPath, args: [process.env.FAKE] }] } })
onExit(screen.close)
const call = async (method, route, body) => (await fetch(new URL(route, screen.url + "/"), { method, headers: { "content-type": "application/json", "x-dezzi-token": screen.mcpToken }, body: body && JSON.stringify(body) })).json()
const started = await call("POST", "api/agent/start", { projectRoot: process.env.ROOT, agentId: "cloudcode", change: { prompt: "p", brief: "b" } })
const timer = setInterval(async () => {
  const log = await call("GET", "api/agent/run?id=" + started.runId + "&root=" + encodeURIComponent(process.env.ROOT))
  const pid = log.run?.text?.match(/pid (\\d+)/)?.[1]
  if (pid) { console.log("AGENT " + pid); clearInterval(timer) }
}, 50)
`

await check("a start screen that ends (its exit hook) leaves no agent behind, even one that ignores SIGTERM (R8)", async () => {
  const project = repo()
  const child = spawn(process.execPath, ["--input-type=module", "-e", OWNER], {
    env: { ...process.env, ROOT: project, FAKE, SETTING: path.join(tmp, "owner-mcp.json"), MCP_PORT: String(await freePort()), FAKE_ACP_MODE: "ignore-term", FAKE_ACP_SCRIPT: JSON.stringify({ steps: [{ pid: true }, { waitCancel: true }] }) },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let out = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  const pid = await until(() => Number(out.match(/AGENT (\d+)/)?.[1]) || null, "the hub's agent pid")
  assert.ok(alive(pid))
  child.kill("SIGTERM")
  await new Promise((resolve) => child.once("exit", resolve))
  await until(() => !alive(pid), `agent ${pid} to die with the start screen`)
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
