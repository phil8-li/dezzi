/**
 * The editor's run routes (contract 3.1 to 3.7) through the real route table,
 * over real loopback HTTP, with this process holding the runs
 * (server/agent-control.mjs, local placement), and with a start screen that
 * does not answer (hub placement). Agents are test/fixtures/fake-acp-agent.mjs.
 *
 * The claim: a send with via "run" writes the handoff file, starts the agent
 * and answers "started"; `GET /changes` carries `run` and settles in every MCP
 * placement (a run-owned change is never "away"); the log, Stop, a permission
 * answer and Undo work by run id for this project only; every refusal
 * sentence of 3.2 is said; a hub that does not answer is a sentence, never a
 * hang; and an editor process that is killed leaves no agent behind (R8).
 *
 * Safe beside other suites: free ports only, a temp HOME.
 *
 * Usage: node test/agent-control-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-agent-control-")))
process.env.HOME = path.join(tmp, "home")
fs.mkdirSync(process.env.HOME)

const { resolveConfig } = await import("../config.mjs")
const { configureAgentControl, HUB_SILENT_START } = await import("../server/agent-control.mjs")
const { configureMcpControl } = await import("../server/mcp-control.mjs")
const { handoffQueue } = await import("../server/handoff.mjs")
const { createDezziRoutes } = await import("../server/routes.mjs")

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

function repo() {
  const root = fs.mkdtempSync(path.join(tmp, "project-"))
  git(root, "init", "-q", "-b", "main")
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }))
  fs.writeFileSync(path.join(root, "page.tsx"), "<h1>Hello</h1>\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "first")
  return root
}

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

async function serve(root, mcpPort) {
  const config = resolveConfig({ projectRoot: root, ports: { mcp: mcpPort } }, { cwd: root })
  const routes = createDezziRoutes(config)
  const listener = http.createServer((request, response) => {
    if (routes.handle(request, response)) return
    response.writeHead(404).end()
  })
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${listener.address().port}${config.apiPrefix}`
  return {
    config,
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

function runControl(root, { mode = "", script = [], hubUrl = null, token = null, service: extraService = {} } = {}) {
  return configureAgentControl({
    projectRoot: root,
    hubUrl,
    token,
    service: {
      agents: AGENTS,
      env: { ...process.env, FAKE_ACP_MODE: mode, FAKE_ACP_SCRIPT: JSON.stringify({ steps: script }) },
      askShell: async () => null,
      runs: { stopGraceMs: 1_000, killGraceMs: 500 },
      ...extraService,
    },
  })
}

const SEND = { prompt: "1 edit from Dezzi", brief: "### 1. Make the title say Bye", origin: "prompts", url: "/", app: "demo", files: ["page.tsx"], via: "run", agentId: "cloudcode", policy: "edits" }
const FINAL = ["done", "failed", "stopped", "needs-sign-in"]

async function settled(app, changeId) {
  return until(async () => {
    const { body } = await app.get(`/changes?ids=${changeId}`)
    const view = body.changes[0]
    return view.run && FINAL.includes(view.run.state) && view.state !== "working" && view.run.undo !== "saving" ? view : null
  }, `change ${changeId} to settle`)
}

const root = repo()
const mcpPort = await freePort()
const mcp = configureMcpControl({ port: mcpPort, isLocalRequest: () => true })
await mcp.boot()
const app = await serve(root, mcpPort)

await check("GET /agent/agents lists the installed agents and connection rows; POST /agent/agents disconnects and reconnects", async () => {
  runControl(root)
  const { status, body } = await app.get("/agent/agents")
  assert.equal(status, 200)
  assert.deepEqual(body.agents, [{ id: "cloudcode", name: "CloudCode" }])
  assert.equal(body.connections.find((row) => row.id === "cloudcode")?.state, "connected")

  const off = await app.post("/agent/agents", { id: "cloudcode", connected: false })
  assert.equal(off.status, 200)
  assert.equal(off.body.ok, true)
  assert.equal(off.body.agent.state, "off")
  const afterOff = await app.get("/agent/agents")
  assert.deepEqual(afterOff.body.agents, [])
  assert.equal(afterOff.body.connections.find((row) => row.id === "cloudcode")?.state, "off")

  const on = await app.post("/agent/agents", { id: "cloudcode", connected: true })
  assert.equal(on.status, 200)
  assert.equal(on.body.ok, true)
  assert.equal(on.body.agent.state, "connected")
  const afterOn = await app.get("/agent/agents")
  assert.deepEqual(afterOn.body.agents, [{ id: "cloudcode", name: "CloudCode" }])
})

await check("POST /agent via run writes the handoff file, starts the agent, and the agent resolves the change over dezzi-run", async () => {
  runControl(root, { mode: "mcp-http", script: [{ write: "page.tsx", content: "<h1>Bye</h1>\n" }, { resolve: { resolution: "applied", summary: "The title says Bye." } }, { say: "Changed the title." }] })
  const { status, body } = await app.post("/agent", SEND)
  assert.equal(status, 200)
  assert.equal(body.ok, true, body.message)
  assert.equal(body.message, "Sent to CloudCode.")
  assert.equal(body.outcome, "started")
  assert.match(body.changeId, /^chg-/)
  assert.match(body.runId, /^run_/)
  assert.ok(fs.existsSync(path.join(root, body.handoffPath)), "the handoff file is written as for every send")
  const view = await settled(app, body.changeId)
  assert.equal(view.state, "done")
  assert.equal(view.summary, "The title says Bye.", "the agent's own summary, not the run's fallback")
  assert.equal(view.run.state, "done")
  assert.deepEqual(view.run.files, ["page.tsx"])
  assert.equal(view.run.undo, "ready")
  assert.equal(handoffQueue().get(body.changeId).origin, "run")

  const log = await app.get(`/agent/run?id=${body.runId}`)
  assert.equal(log.status, 200)
  assert.equal(log.body.run.id, body.runId)
  assert.equal(log.body.run.state, "done")
  assert.match(log.body.run.text, /resolved chg-/)
  assert.deepEqual(log.body.run.steps[0].paths, ["page.tsx"])
  assert.ok(!JSON.stringify(log.body).includes(root))

  const undone = await app.post("/agent/run/undo", { id: body.runId, partial: false })
  assert.equal(undone.status, 200)
  assert.deepEqual(undone.body, { ok: true, restored: ["page.tsx"], skipped: [], message: "Put 1 file back." })
  assert.equal(fs.readFileSync(path.join(root, "page.tsx"), "utf8"), "<h1>Hello</h1>\n")
  const after = await app.get(`/changes?ids=${body.changeId}`)
  assert.equal(after.body.changes[0].run.undo, "done")
})

await check("a change no run owns has no run in GET /changes", async () => {
  const queued = await app.post("/agent", { prompt: "p", brief: "### 1. x", origin: "prompts" })
  const { body } = await app.get(`/changes?ids=${queued.body.changeId}`)
  assert.equal(body.changes[0].run ?? null, null)
})

await check("request files are 0600 in a 0700 folder, and only the newest 200 stay (security F8, F10)", async () => {
  const dir = path.join(app.config.stateDir, "requests")
  fs.mkdirSync(dir, { recursive: true })
  fs.chmodSync(dir, 0o755)
  for (let index = 0; index < 205; index += 1) fs.writeFileSync(path.join(dir, `2000-01-01T00-00-${String(index).padStart(3, "0")}-old.md`), "old\n")
  fs.writeFileSync(path.join(dir, "notes.txt"), "not a request\n")
  const { body } = await app.post("/agent", { prompt: "p", brief: "### 1. x", origin: "prompts" })
  const file = path.join(root, body.handoffPath)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "the brief is readable by its owner only")
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700, "the folder is narrowed")
  const left = fs.readdirSync(dir).filter((name) => name.endsWith(".md"))
  assert.equal(left.length, 200)
  assert.ok(left.includes(path.basename(file)), "the new brief is kept")
  assert.ok(!left.includes("2000-01-01T00-00-000-old.md") && !left.includes("2000-01-01T00-00-005-old.md"), "the oldest go first")
  assert.ok(fs.existsSync(path.join(dir, "notes.txt")), "a file that is not a request is left alone")
})

await check("Stop over HTTP turns the run stopped and the change rejected", async () => {
  runControl(root, { script: [{ waitCancel: true }] })
  const { body } = await app.post("/agent", SEND)
  await until(async () => (await app.get(`/changes?ids=${body.changeId}`)).body.changes[0].run?.state === "working", "working")
  assert.deepEqual((await app.post("/agent/run/stop", { id: body.runId })).body, { ok: true })
  const view = await settled(app, body.changeId)
  assert.equal(view.run.state, "stopped")
  assert.equal(view.state, "rejected")
  assert.equal(view.summary, "Stopped.")
  assert.equal((await app.post("/agent/run/stop", { id: body.runId })).body.ok, false)
})

await check("a permission asked under ask is answered over HTTP; an option not offered is refused", async () => {
  runControl(root, { script: [{ askThenWrite: "page.tsx", content: "asked\n" }, { say: "Edited after asking." }] })
  const { body } = await app.post("/agent", { ...SEND, policy: "ask" })
  const asking = await until(async () => {
    const view = (await app.get(`/changes?ids=${body.changeId}`)).body.changes[0]
    return view.run?.state === "permission" ? view : null
  }, "a permission")
  const request = asking.run.permissions[0]
  assert.equal(request.kind, "edit")
  assert.deepEqual(request.options.map((option) => option.kind), ["allow_once", "reject_once"])
  assert.equal((await app.post("/agent/run/permission", { id: body.runId, requestId: request.requestId, optionId: "always" })).body.ok, false)
  assert.deepEqual((await app.post("/agent/run/permission", { id: body.runId, requestId: request.requestId, optionId: "allow" })).body, { ok: true })
  const view = await settled(app, body.changeId)
  assert.equal(view.state, "done")
  assert.equal(view.summary, "Edited after asking.")
  assert.equal(fs.readFileSync(path.join(root, "page.tsx"), "utf8"), "asked\n")
  await app.post("/agent/run/undo", { id: body.runId })
})

async function asking(app, changeId, notRun = null) {
  return until(async () => {
    const { body } = await app.get(`/changes?ids=${changeId}`)
    const view = body.changes[0]
    return view.run && view.run.id !== notRun && view.run.state === "done" && view.run.question && view.run.undo !== "saving" ? view : null
  }, `change ${changeId} to ask`)
}

await check("a done run's Question: is answered over HTTP: a follow-up run under the same change; a bad body, an empty or a huge answer is refused (D8)", async () => {
  runControl(root, { script: [{ say: "Changed nothing yet.\nQuestion: Which blue?" }] })
  const { body } = await app.post("/agent", SEND)
  const asked = await asking(app, body.changeId)
  assert.equal(asked.run.question, "Which blue?")
  assert.equal(asked.state, "working", "the change waits for the answer")
  assert.equal((await app.post("/agent/run/reply", { id: body.runId })).body.ok, false, "no text")
  assert.equal((await app.post("/agent/run/reply", { id: "../x", text: "y" })).body.ok, false, "a bad id")
  const empty = await app.post("/agent/run/reply", { id: body.runId, text: " " })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.message, "Write an answer first.")
  const huge = await app.post("/agent/run/reply", { id: body.runId, text: "x".repeat(9_000) })
  assert.deepEqual([huge.status, huge.body.message], [400, "Keep the answer under 2000 characters."])
  const replied = await app.post("/agent/run/reply", { id: body.runId, text: "The brand one." })
  assert.equal(replied.status, 200)
  assert.equal(replied.body.ok, true, replied.body.message)
  assert.equal(replied.body.changeId, body.changeId)
  assert.match(replied.body.runId, /^run_/)
  // The fake agent asks again; the change now carries the follow-up run.
  const after = await asking(app, body.changeId, body.runId)
  assert.equal(after.run.id, replied.body.runId)
  await app.post("/agent/run/undo", { id: replied.body.runId })
})

await check("every refusal of 3.2: unknown agent and policy are 400, an agent not installed and an empty send are sentences", async () => {
  runControl(root)
  const unknown = await app.post("/agent", { ...SEND, agentId: "bash -c id" })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.ok, false)
  const policy = await app.post("/agent", { ...SEND, policy: "yolo" })
  assert.equal(policy.status, 400)
  const missing = await app.post("/agent", { ...SEND, agentId: "jetski" })
  assert.equal(missing.status, 200)
  assert.deepEqual(missing.body, { ok: false, message: "JetSki is not installed on this Mac." })
  const empty = await app.post("/agent", { ...SEND, prompt: "" })
  assert.deepEqual(empty.body, { ok: false, message: "Nothing to hand over." })
})

await check("unknown run ids: the log is a 404 with an error, stop and permission are refusals, undo is a 404", async () => {
  const log = await app.get("/agent/run?id=run_zz_00")
  assert.equal(log.status, 404)
  assert.equal(typeof log.body.error, "string")
  assert.equal((await app.get("/agent/run?id=../../etc")).status, 404)
  assert.equal((await app.post("/agent/run/stop", { id: "run_zz_00" })).body.ok, false)
  assert.equal((await app.post("/agent/run/permission", { id: "run_zz_00", requestId: "perm_1", optionId: "allow" })).body.ok, false)
  assert.equal((await app.post("/agent/run/undo", { id: "run_zz_00" })).status, 404)
})

await check("a run of another project is unknown to this editor's routes", async () => {
  const other = repo()
  runControl(other, { script: [{ waitCancel: true }] })
  const otherApp = await serve(other, mcpPort)
  try {
    const { body } = await otherApp.post("/agent", SEND)
    assert.equal(body.ok, true, body.message)
    // This editor's routes, for `root`, name the other project's run.
    const control = runControl(root)
    assert.equal((await app.get(`/agent/run?id=${body.runId}`)).status, 404)
    assert.equal((await app.post("/agent/run/stop", { id: body.runId })).body.ok, false)
    assert.equal(control.placement, "local")
  } finally {
    await otherApp.close()
  }
})

await check("with MCP off, a run-owned change still answers its real state while other ids are away", async () => {
  runControl(root, { script: [{ say: "Done here." }] })
  const { body } = await app.post("/agent", SEND)
  // The endpoint goes away; the run settles the change regardless.
  await mcp.close()
  const view = await settled(app, body.changeId)
  assert.equal(view.state, "done")
  assert.equal(view.away, undefined)
  const queued = handoffQueue().push({ prompt: "x" })
  const other = (await app.get(`/changes?ids=${queued.id}`)).body.changes[0]
  assert.equal(other.away, true, "an id no run owns keeps today's away answer")
})

await check("hub placement with a start screen that does not answer: no agents, a refusal sentence, never a hang", async () => {
  const deadPort = await freePort()
  runControl(root, { hubUrl: `http://127.0.0.1:${deadPort}/`, token: "t" })
  const started = Date.now()
  assert.deepEqual((await app.get("/agent/agents")).body, { agents: [], connections: [], projects: {}, options: {} })
  const send = await app.post("/agent", SEND)
  assert.deepEqual(send.body, { ok: false, message: HUB_SILENT_START })
  assert.equal(send.body.message, "The start screen isn’t answering, so the agent was not started. The brief is saved to the handoff file.")
  const log = await app.get("/agent/run?id=run_zz_00")
  assert.equal(log.status, 502)
  assert.ok(Date.now() - started < 8_000, "answers within the timeouts")
})

await check("GET /agent/agents lists projects and POST /agent forwards valid project ids and refuses bad ones", async () => {
  const other = repo()
  const prefsFile = path.join(tmp, "prefs-control", "agents.json")
  fs.mkdirSync(path.dirname(prefsFile), { recursive: true })
  fs.writeFileSync(prefsFile, JSON.stringify({ version: 1, disconnected: [], projects: [other] }))
  const logFile = path.join(tmp, "control-project.jsonl")
  runControl(root, {
    service: {
      agents: AGENTS,
      connectionsFile: prefsFile,
      env: { ...process.env, FAKE_ACP_LOG: logFile, FAKE_ACP_SCRIPT: JSON.stringify({ steps: [{ say: "Done." }] }) },
    },
  })
  const listed = (await app.get("/agent/agents")).body
  const projects = listed.projects?.cloudcode ?? []
  assert.equal(projects.length, 2, `expected current + configured project, got ${JSON.stringify(projects)}`)
  assert.equal(projects[0].id, "current")
  assert.ok(!JSON.stringify(projects).includes(other), "no raw absolute path in GET /agent/agents")

  const bad = await app.post("/agent", { ...SEND, project: "/etc/passwd" })
  assert.equal(bad.status, 400)
  const picked = projects[1].id
  const ok = await app.post("/agent", { ...SEND, project: picked })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.outcome, "started")
  await settled(app, ok.body.changeId)
  const sessions = fs.readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((e) => e.method === "session/new")
  assert.equal(sessions.at(-1).params.cwd, other)

  // GET /agent/agents?options= probes ACP configOptions and POST /agent validates & forwards agentConfig.
  const rawOptions = [
    { id: "model", name: "Model", category: "model", type: "select", currentValue: "m/1", options: [{ value: "m/1", name: "One" }, { value: "m/2", name: "Two" }] },
    { id: "thought_level", name: "Effort", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
  ]
  const optLog = path.join(tmp, "control-opts.jsonl")
  runControl(root, {
    service: {
      agents: AGENTS,
      connectionsFile: path.join(tmp, "prefs-control-opts", "agents.json"),
      env: {
        ...process.env,
        FAKE_ACP_LOG: optLog,
        FAKE_ACP_CONFIG_OPTIONS: JSON.stringify(rawOptions),
        FAKE_ACP_SCRIPT: JSON.stringify({ steps: [{ say: "Done." }] }),
      },
    },
  })
  const probed = (await app.get("/agent/agents?options=cloudcode")).body
  assert.deepEqual(probed.options?.cloudcode?.map((o) => o.id), ["model", "thought_level"])
  assert.equal((await app.post("/agent", { ...SEND, agentConfig: ["bad"] })).status, 400)
  const sentOpt = await app.post("/agent", { ...SEND, agentConfig: { model: "m/2", thought_level: "high" } })
  assert.equal(sentOpt.status, 200)
  await settled(app, sentOpt.body.changeId)
  const applied = fs
    .readFileSync(optLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((e) => e.method === "session/set_config_option")
    .map((e) => [e.params.configId, e.params.value])
  assert.deepEqual(applied, [["model", "m/2"], ["thought_level", "high"]])
})

await check("GET /agent/agents discovers opaque grp_* sections and POST /agent validates & forwards group and items to OpenCode server", async () => {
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
      if (req.method === "GET" && pathname === "/global/preference/workspaces") return sendJson(200, { list: [{ worktree: root }] })
      if (req.method === "GET" && pathname === "/project") return sendJson(200, [{ id: "p1", worktree: root, name: "Control Fixture", time: { updated: Date.now() } }])
      if (req.method === "GET" && pathname === "/group") {
        if (directory === root) {
          return sendJson(200, [
            { id: "real_grp_2", name: "Polish", order: 2 },
            { id: "real_grp_old", name: "Old", order: 0, timeArchived: 1 },
            { id: "real_grp_1", name: "Layout", order: 1 },
          ])
        }
        return sendJson(200, [])
      }
      if (req.method === "GET" && pathname === "/provider") return sendJson(200, { connected: [], all: [] })
      if (req.method === "POST" && pathname === "/session") {
        const id = `ctl_ses_${++seq}`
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
          parts: [{ id: `p_${msgSeq}`, messageID: msgId, sessionID: sid, type: "text", text: "Applied via control." }],
        }
        sessions.get(sid)?.messages.push(msg)
        return sendJson(200, msg)
      }
      const promptMatch = req.method === "POST" && /^\/session\/([^/]+)\/prompt_async$/.exec(pathname)
      if (promptMatch) {
        const sid = decodeURIComponent(promptMatch[1])
        sessions.get(sid)?.messages.push({
          info: { id: `m_${++msgSeq}`, role: "assistant", time: { completed: Date.now() } },
          parts: [{ id: `p_${msgSeq}`, type: "text", text: "Applied via control." }],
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
  const sigkillBin = path.join(tmp, "ctl-sigkill.sh")
  fs.writeFileSync(sigkillBin, "#!/bin/sh\nkill -9 $$\n")
  fs.chmodSync(sigkillBin, 0o755)
  try {
    runControl(root, {
      service: {
        agents: [{ id: "cloudcode", name: "CloudCode", command: sigkillBin, args: [] }],
        openCodeUrl: `http://127.0.0.1:${ocPort}`,
      },
    })
    const listed = (await app.get("/agent/agents")).body
    const current = listed.projects?.cloudcode?.find((p) => p.id === "current")
    assert.equal(current?.name, "Control Fixture")
    assert.deepEqual(current?.groups?.map((g) => g.name), ["Layout", "Polish"])
    assert.ok(!JSON.stringify(listed.projects).includes("real_grp_"), "no raw group IDs in GET /agent/agents")

    // Bad format and unknown opaque group ID both return 400.
    const badRaw = await app.post("/agent", { ...SEND, group: "real_grp_1" })
    assert.equal(badRaw.status, 400)
    assert.equal(badRaw.body.ok, false)
    assert.equal(badRaw.body.message, "Dezzi does not know that section.")
    const badUnknown = await app.post("/agent", { ...SEND, group: "grp_000000000000" })
    assert.equal(badUnknown.status, 400)

    const ok = await app.post("/agent", {
      ...SEND,
      group: current.groups[0].id,
      items: [
        { id: "n1", kind: "note", text: "Tighten hero spacing" },
        { id: "e1", kind: "edit", text: "Header color" },
      ],
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.outcome, "started")
    const view = await settled(app, ok.body.changeId)
    assert.equal(view.state, "done")
    assert.equal(view.run.errorCode, null)
    assert.equal(view.run.projectName, "Control Fixture")
    assert.equal(view.run.groupName, "Layout")
    assert.match(view.run.sessionKey, /^ses_[0-9a-f]{12}$/)
    assert.equal(view.run.sessionUrl, `http://localhost:${ocPort}/${Buffer.from(root, "utf8").toString("base64url")}/session/ctl_ses_1`)
    assert.deepEqual(view.run.sentItems, [
      { id: "n1", kind: "note", text: "Tighten hero spacing" },
      { id: "e1", kind: "edit", text: "Header color" },
    ])
    assert.deepEqual(patches, [{ sid: "ctl_ses_1", groupID: "real_grp_1" }])
  } finally {
    await new Promise((resolve) => ocServer.close(resolve))
  }
})

/**
 * An editor process holding a run, wired the way the launcher wires it: the
 * agent control is configured and its immediate shutdown is an exit hook.
 */
const OWNER = `
import { configureAgentControl, shutdownAgentControl } from ${JSON.stringify(new URL("../server/agent-control.mjs", import.meta.url).href)}
import { onExit } from ${JSON.stringify(new URL("../runtime/exit-hooks.mjs", import.meta.url).href)}
const control = configureAgentControl({ projectRoot: process.env.ROOT, service: { agents: [{ id: "cloudcode", name: "CloudCode", command: process.execPath, args: [process.env.FAKE] }], askShell: async () => null } })
onExit(() => { void shutdownAgentControl({ immediate: true }) })
const started = await control.start({ change: { prompt: "p" }, agentId: "cloudcode", policy: "edits", prompt: "p", brief: "b" })
const timer = setInterval(() => {
  const pids = control.pids()
  if (pids.length) { console.log("AGENT " + pids[0]); clearInterval(timer) }
}, 20)
setInterval(() => {}, 1000)
`

async function ownerAgentPid(signal) {
  const project = repo()
  const child = spawn(process.execPath, ["--input-type=module", "-e", OWNER], {
    env: { ...process.env, ROOT: project, FAKE, FAKE_ACP_SCRIPT: JSON.stringify({ steps: [{ waitCancel: true }] }), FAKE_ACP_MODE: signal === "SIGKILL" ? "" : "ignore-term" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let out = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  const pid = await until(() => Number(out.match(/AGENT (\d+)/)?.[1]) || null, "the owner's agent pid")
  assert.ok(alive(pid))
  child.kill(signal)
  await new Promise((resolve) => child.once("exit", resolve))
  await until(() => !alive(pid), `agent ${pid} to die with its owner (${signal})`)
}

await check("an editor stopped by SIGTERM leaves no agent behind, even one that ignores SIGTERM (R8)", async () => {
  await ownerAgentPid("SIGTERM")
})

await check("an editor killed with SIGKILL leaves no agent behind: the agent's input closes (R8)", async () => {
  await ownerAgentPid("SIGKILL")
})

await app.close()
await mcp.close()
await configureAgentControl({ projectRoot: root }).close()
fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
