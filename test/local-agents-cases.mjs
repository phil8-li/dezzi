/**
 * The canonical local-agent runtime (runtime/local-agents/) on its own: the
 * parts an embedding app plugs in, and the ways a run recovers.
 *
 * The claims:
 *   - the folder imports nothing outside itself and Node, its HTTP client
 *     names no proprietary host, and index.d.ts declares every export;
 *   - a registry made without a checkpoint adapter runs, keeps nothing, says
 *     Undo is off, and under `edits` reads without asking and asks for writes;
 *     a partial adapter replaces only what it names;
 *   - a SIGKILL, an exit 137 or "Killed: 9" as an agent starts is
 *     `blocked-by-os` (never a SIGKILL the client sent itself), the run fails
 *     with an `allow-binary` recovery and the app's onBlocked hears it;
 *   - every error state of a run and of a probe carries `{ kind, label }`;
 *   - an OpenCode-compatible server is `healthy`, `needs-auth` (HTTP 401) or
 *     `not-running`, over TCP or a Unix socket, and its projects, the app's
 *     own order and its sections are read;
 *   - when the CLI cannot start, a healthy local server takes the run (text,
 *     tool calls, permissions, Stop), a probe passes through it, and a server
 *     that asks for a password fails with `set-server-password`.
 *
 * Safe beside other suites: a temp HOME, port 0 and temp folders only; every
 * agent is test/fixtures/fake-acp-agent.mjs or a two-line shell script.
 *
 * Usage: node test/local-agents-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-local-agents-")))
process.env.HOME = path.join(tmp, "home")
fs.mkdirSync(process.env.HOME)

const agents = await import("../runtime/local-agents/index.mjs")
const { createAcpClient, createAgentRuns, discoverServerProjects, isBlockedExit, NO_CHECKPOINT, probeLocalHttpServer, readServerGroups, recoveryFor } = agents
const runCheckpoint = await import("../runtime/run-checkpoint.mjs")

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const FAKE = path.join(ROOT, "test", "fixtures", "fake-acp-agent.mjs")
const WAIT_MS = 20_000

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

const steps = (...list) => JSON.stringify({ steps: list })

function script(name, body) {
  const file = path.join(tmp, name)
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`)
  fs.chmodSync(file, 0o755)
  return file
}

/** An agent the system "kills" as it starts, the way a shell wrapper reports it. */
const KILLED_9 = script("killed-9.sh", 'echo "Killed: 9" >&2\nexit 137')
const SIGKILLED = script("sigkilled.sh", "kill -9 $$")
const EXIT_137 = script("exit-137.sh", "exit 137")
const fakeAgent = (id, name, mode = "") => ({ id, name, command: script(`agent-${id}.sh`, `FAKE_ACP_MODE=${mode} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)}`), args: [] })
const BLOCKED = { id: "blocked", name: "Blocked", command: KILLED_9, args: [] }

function project() {
  const root = fs.mkdtempSync(path.join(tmp, "project-"))
  fs.writeFileSync(path.join(root, "page.tsx"), "<h1>Hello</h1>\n")
  return root
}

function until(runs, runId, predicate, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`timed out waiting for ${label}; run is ${runs.get(runId)?.state} ${runs.get(runId)?.message ?? ""}`))
    }, WAIT_MS)
    const test = (view) => {
      if (view.id === runId && predicate(view)) {
        stop()
        resolve(view)
      }
    }
    const unsubscribe = runs.subscribe(test)
    function stop() {
      clearTimeout(timer)
      unsubscribe()
    }
    const now = runs.get(runId)
    if (now) test(now)
  })
}
const settled = (runs, runId) => until(runs, runId, (view) => agents.FINAL_STATES.includes(view.state), "a final state")

// ── A mock OpenCode-compatible server ──────────────────────────────────────

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8")
      try {
        resolve(text ? JSON.parse(text) : null)
      } catch {
        resolve(null)
      }
    })
  })
}

/**
 * `onMessage({ sid, directory, body, mock })` answers POST /session/:id/message.
 * `password` turns on HTTP Basic (user "opencode"). `socketPath` listens there instead of a port.
 */
async function startMock({ password = null, onMessage = null, projects = [], workspaces = null, groups = {}, socketPath = null, healthy = true } = {}) {
  const log = []
  const clients = new Set()
  const permissionWaiters = new Map()
  const permissionReplies = new Map()
  const abortWaiters = new Map()
  const sessions = new Map()
  let sessionSeq = 0
  const mock = {
    log,
    permissionReplies,
    emit(event) {
      for (const client of clients) client.write(`data: ${JSON.stringify(event)}\n\n`)
    },
    async waitForClient() {
      const deadline = Date.now() + 3_000
      while (clients.size === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
    },
    waitPermission(id) {
      if (permissionReplies.has(id)) return Promise.resolve(permissionReplies.get(id))
      return new Promise((resolve) => permissionWaiters.set(id, resolve))
    },
    waitAbort(sid) {
      return new Promise((resolve) => abortWaiters.set(sid, resolve))
    },
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://mock")
    log.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) })
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(value))
    }
    if (password && req.headers.authorization !== `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`) {
      res.writeHead(401, { "www-authenticate": "Basic" })
      res.end("unauthorized")
      return
    }
    const body = req.method === "POST" ? await readBody(req) : null
    let match
    if (req.method === "GET" && url.pathname === "/global/health") return json(200, healthy ? { healthy: true, version: "9.9.9" } : { healthy: false })
    if (req.method === "GET" && url.pathname === "/event") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      res.write(`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`)
      clients.add(res)
      req.on("close", () => clients.delete(res))
      return
    }
    if (req.method === "POST" && url.pathname === "/session") {
      const id = `ses_mock${++sessionSeq}`
      sessions.set(id, url.searchParams.get("directory"))
      return json(200, { id, directory: url.searchParams.get("directory") })
    }
    if (req.method === "POST" && (match = /^\/session\/([^/]+)\/message$/.exec(url.pathname))) {
      const sid = decodeURIComponent(match[1])
      return json(200, await onMessage({ sid, directory: sessions.get(sid), body, mock }))
    }
    if (req.method === "POST" && (match = /^\/session\/([^/]+)\/abort$/.exec(url.pathname))) {
      const sid = decodeURIComponent(match[1])
      abortWaiters.get(sid)?.()
      abortWaiters.delete(sid)
      return json(200, true)
    }
    if (req.method === "POST" && (match = /^\/session\/([^/]+)\/permissions\/([^/]+)$/.exec(url.pathname))) {
      const id = decodeURIComponent(match[2])
      permissionReplies.set(id, body?.response)
      permissionWaiters.get(id)?.(body?.response)
      return json(200, true)
    }
    if (req.method === "GET" && (match = /^\/session\/([^/]+)$/.exec(url.pathname))) {
      const sid = decodeURIComponent(match[1])
      return sessions.has(sid) ? json(200, { id: sid, directory: sessions.get(sid) }) : json(404, {})
    }
    if (req.method === "GET" && url.pathname === "/project") return json(200, projects)
    if (req.method === "GET" && url.pathname === "/global/preference/workspaces") return workspaces ? json(200, workspaces) : json(404, {})
    if (req.method === "GET" && url.pathname === "/group") {
      const dir = url.searchParams.get("directory")
      return groups[dir] ? json(200, groups[dir]) : json(404, {})
    }
    json(404, {})
  })
  await new Promise((resolve) => (socketPath ? server.listen(socketPath, resolve) : server.listen(0, "127.0.0.1", resolve)))
  mock.baseUrl = socketPath ? null : `http://127.0.0.1:${server.address().port}`
  mock.socketPath = socketPath
  mock.close = () =>
    new Promise((resolve) => {
      for (const client of clients) client.end()
      server.closeAllConnections?.()
      server.close(() => resolve())
    })
  return mock
}

/** A turn on the mock: a user message (never the agent's words), an edit tool asking permission, then the answer. */
function editTurn({ say = "Changed the title." } = {}) {
  return async ({ sid, directory, body, mock }) => {
    await mock.waitForClient()
    const user = `msg_user_${sid}`
    const assistant = `msg_asst_${sid}`
    const file = path.join(directory, "page.tsx")
    mock.emit({ type: "message.updated", properties: { info: { id: user, sessionID: sid, role: "user" } } })
    mock.emit({ type: "message.part.updated", properties: { part: { id: `prt_u_${sid}`, sessionID: sid, messageID: user, type: "text", text: body.parts[0].text } } })
    mock.emit({ type: "message.updated", properties: { info: { id: assistant, sessionID: sid, role: "assistant" } } })
    mock.emit({ type: "message.part.updated", properties: { part: { id: `prt_r_${sid}`, sessionID: sid, messageID: assistant, type: "reasoning", text: "Thinking it over." } } })
    mock.emit({ type: "message.part.updated", properties: { part: { id: `prt_t_${sid}`, sessionID: sid, messageID: assistant, type: "tool", callID: "call_1", tool: "edit", state: { status: "pending", input: { filePath: file } } } } })
    mock.emit({ type: "permission.updated", properties: { id: `per_${sid}`, sessionID: sid, messageID: assistant, callID: "call_1", type: "edit", title: "Edit page.tsx", metadata: { filePath: file } } })
    const reply = await mock.waitPermission(`per_${sid}`)
    mock.emit({ type: "message.part.updated", properties: { part: { id: `prt_t_${sid}`, sessionID: sid, messageID: assistant, type: "tool", callID: "call_1", tool: "edit", state: { status: reply === "once" ? "completed" : "error", input: { filePath: file }, title: "page.tsx" } } } })
    mock.emit({ type: "message.part.updated", properties: { part: { id: `prt_x_${sid}`, sessionID: sid, messageID: assistant, type: "text", text: say.slice(0, 8) }, delta: say.slice(0, 8) } })
    mock.emit({ type: "message.part.updated", properties: { part: { id: `prt_x_${sid}`, sessionID: sid, messageID: assistant, type: "text", text: say }, delta: say.slice(8) } })
    await new Promise((resolve) => setTimeout(resolve, 60))
    return { info: { id: assistant, sessionID: sid, role: "assistant", finish: "stop" }, parts: [{ id: `prt_x_${sid}`, sessionID: sid, messageID: assistant, type: "text", text: say }] }
  }
}

// ── The folder itself ──────────────────────────────────────────────────────

await check("the runtime imports nothing outside its folder and Node, names no proprietary host, and index.d.ts types every export", () => {
  const dir = path.join(ROOT, "runtime", "local-agents")
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".mjs"))) {
    const text = fs.readFileSync(path.join(dir, file), "utf8")
    for (const [, spec] of text.matchAll(/^\s*(?:import|export)\s[^"']*?from\s+["']([^"']+)["']/gm)) {
      assert.ok(spec.startsWith("node:") || /^\.\/[\w.-]+\.mjs$/.test(spec), `${file} imports ${spec}`)
    }
    assert.doesNotMatch(text, /import\(/, `${file} has a dynamic import`)
  }
  const httpClient = fs.readFileSync(path.join(dir, "http-client.mjs"), "utf8")
  assert.doesNotMatch(httpClient, /google|googleplex|corp\.|cloudcode|borg|piper/i, "the HTTP client stays generic")
  const declared = new Set([...fs.readFileSync(path.join(dir, "index.d.ts"), "utf8").matchAll(/^export (?:declare )?(?:function|const|interface|type|class) (\w+)/gm)].map((m) => m[1]))
  const missing = Object.keys(agents).filter((name) => !declared.has(name))
  assert.deepEqual(missing, [], "exports index.d.ts does not declare")
})

// ── The checkpoint adapter ─────────────────────────────────────────────────

await check("without a checkpoint adapter a run finishes, writes no checkpoint, and says Undo is off", async () => {
  const runs = createAgentRuns({ agents: [fakeAgent("fake", "Fake")], env: process.env, killGraceMs: 500 })
  const root = project()
  try {
    const view = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "added.txt", content: "x" }, { say: "done" }) }))
    assert.equal(view.state, "done", view.message ?? "")
    assert.equal(view.recovery, null)
    assert.equal(view.transport, "acp")
    assert.deepEqual({ status: view.checkpoint.status, reason: view.checkpoint.reason }, { status: "unavailable", reason: "Undo is not set up for these runs." })
    assert.equal(view.filesSource, "agent")
    assert.deepEqual(view.filesTouched.map((file) => file.path), ["added.txt"])
    assert.equal(view.repo, null)
    const undo = await runs.undo(view.id)
    assert.equal(undo.ok, false)
    assert.equal(undo.reason, "no-checkpoint")
    assert.equal(fs.existsSync(path.join(process.env.HOME, ".local", "state", "dezzi", "runs")), false, "a checkpoint folder was written")
  } finally {
    await runs.close()
  }
})

await check("without a checkpoint adapter `edits` reads inside the project without asking and asks for every write", async () => {
  const runs = createAgentRuns({ agents: [fakeAgent("fake", "Fake")], env: process.env, killGraceMs: 500 })
  const root = project()
  try {
    const runId = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ ask: { kind: "read", path: "page.tsx" } }, { askThenWrite: "new.txt", content: "y" }) })
    const asking = await until(runs, runId, (view) => view.state === "permission", "the write's question")
    assert.equal(asking.permissionLog[0].answer.startsWith("auto:"), true, "the read waited for the person")
    const request = asking.permissions[0]
    assert.equal(request.toolCall.kind, "edit")
    const allow = request.options.find((option) => option.kind === "allow_once").optionId
    assert.equal(runs.answerPermission(runId, request.requestId, allow), true)
    const view = await settled(runs, runId)
    assert.equal(view.state, "done")
    assert.equal(fs.readFileSync(path.join(root, "new.txt"), "utf8"), "y")
  } finally {
    await runs.close()
  }
})

await check("a partial checkpoint adapter replaces only what it names; NO_CHECKPOINT fills the rest", async () => {
  const calls = []
  const checkpoint = {
    async takeSnapshot(root) {
      calls.push(["takeSnapshot", root])
      return { available: false, reason: "Snapshots are off in this test." }
    },
  }
  const runs = createAgentRuns({ agents: [fakeAgent("fake", "Fake")], env: process.env, killGraceMs: 500, checkpoint })
  try {
    const view = await settled(runs, runs.start({ projectRoot: project(), agentId: "fake", prompt: steps({ say: "ok" }) }))
    assert.equal(view.state, "done")
    assert.equal(view.checkpoint.reason, "Snapshots are off in this test.")
    assert.equal(calls.length, 1)
    assert.equal((await runs.undo(view.id)).reason, "no-checkpoint")
    assert.deepEqual(Object.keys(NO_CHECKPOINT).sort(), ["discardSnapshot", "finishCheckpoint", "ignoredPaths", "pruneCheckpoints", "readCheckpoint", "repoOf", "takeSnapshot", "undoCheckpointChain", "undoRun"])
    for (const name of Object.keys(NO_CHECKPOINT)) assert.equal(typeof runCheckpoint[name], "function", `run-checkpoint.mjs lacks ${name}, the adapter Dezzi injects`)
  } finally {
    await runs.close()
  }
})

// ── blocked-by-os ──────────────────────────────────────────────────────────

await check("the ACP client reads SIGKILL, exit 137 and \"Killed: 9\" at start as blocked-by-os", async () => {
  for (const command of [KILLED_9, SIGKILLED, EXIT_137]) {
    const client = createAcpClient({ command, cwd: tmp, env: process.env })
    const answer = await client.start()
    await client.close()
    assert.equal(answer.ok, false)
    assert.equal(answer.reason, "blocked-by-os", `${path.basename(command)}: ${answer.reason} ${answer.message}`)
  }
  assert.equal(isBlockedExit({ code: 137 }), true)
  assert.equal(isBlockedExit({ signal: "SIGKILL" }), true)
  assert.equal(isBlockedExit({ code: 1 }, "Killed: 9\n"), true)
  assert.equal(isBlockedExit({ code: 1 }, "error"), false)
  assert.equal(isBlockedExit({ code: 7, signal: null }), false)
})

await check("a SIGKILL the client sends itself is never blocked-by-os", async () => {
  const silent = fakeAgent("silent", "Silent", "silent,ignore-term")
  const client = createAcpClient({ command: silent.command, cwd: tmp, env: process.env, graceMs: 100, timeouts: { initialize: 10_000 } })
  const started = client.start()
  await new Promise((resolve) => setTimeout(resolve, 200))
  await client.close({ immediate: true })
  const answer = await started
  assert.equal(answer.reason, "closed")
  const exit = await client.exited
  assert.equal(exit.signal, "SIGKILL", "the test meant to kill it with SIGKILL")
})

await check("a run whose binary the system kills fails with an allow-binary recovery, and onBlocked hears it", async () => {
  const heard = []
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, onBlocked: (info) => heard.push(info) })
  try {
    const view = await settled(runs, runs.start({ projectRoot: project(), agentId: "blocked", prompt: "hi" }))
    assert.equal(view.state, "failed")
    assert.equal(view.message, `Blocked could not start: this Mac stopped ${KILLED_9} as it opened.`)
    assert.deepEqual(view.recovery, { kind: "allow-binary", label: "Allow Blocked to run on this Mac, or open its app so its local server runs, then send again", command: KILLED_9 })
    assert.equal(heard.length, 1)
    assert.equal(heard[0].agentId, "blocked")
    assert.equal(heard[0].reason, "blocked-by-os")
    const probe = await runs.probe("blocked")
    assert.equal(probe.ok, false)
    assert.equal(probe.reason, "blocked-by-os")
    assert.equal(probe.recovery.kind, "allow-binary")
    assert.match(probe.recovery.label, /then connect again$/)
  } finally {
    await runs.close()
  }
})

// ── Recovery on every error state ──────────────────────────────────────────

await check("every error state of a run carries { kind, label }; done carries none", async () => {
  const table = [
    { id: "gone", name: "Gone", command: "gone-acp", installed: false, adapter: { cli: "gone", package: "@example/gone-acp", cliFound: true } },
    fakeAgent("quits", "Quitter", "exit-on-start"),
    fakeAgent("newer", "Newer", "v2"),
    fakeAgent("auth", "Locked", "auth"),
    fakeAgent("fake", "Fake"),
    fakeAgent("auto", "Auto", "modes"),
    BLOCKED,
  ]
  const runs = createAgentRuns({ agents: table, env: process.env, killGraceMs: 500, stopGraceMs: 500, maxConcurrent: 6 })
  const kinds = {}
  try {
    const one = async (agentId, prompt = "hi", extra = {}) => settled(runs, runs.start({ projectRoot: project(), agentId, prompt, ...extra }))
    // "auto" switches itself to a mode that edits without asking, mid-run.
    const toAuto = steps({ mode: "accept-edits" }, { waitCancel: true })
    for (const [agentId, expected, kind, prompt] of [
      ["gone", "failed", "install"],
      ["quits", "failed", "run-in-terminal"],
      ["newer", "failed", "update"],
      ["auth", "needs-sign-in", "sign-in"],
      ["blocked", "failed", "allow-binary"],
      ["auto", "stopped", "change-policy", toAuto],
    ]) {
      const view = await one(agentId, prompt)
      assert.equal(view.state, expected, `${agentId}: ${view.state} ${view.message}`)
      assert.equal(typeof view.recovery?.label, "string", `${agentId} has no recovery`)
      assert.equal(view.recovery.kind, kind, `${agentId}: ${JSON.stringify(view.recovery)}`)
      kinds[agentId] = view.recovery
    }
    assert.equal(kinds.gone.command, "npm install -g @example/gone-acp")
    assert.equal(kinds.quits.command, table[1].command)
    const stopId = runs.start({ projectRoot: project(), agentId: "fake", prompt: steps({ waitCancel: true }) })
    await until(runs, stopId, (view) => view.state === "working", "working")
    runs.stop(stopId)
    const stopped = await settled(runs, stopId)
    assert.equal(stopped.state, "stopped")
    assert.deepEqual(stopped.recovery, { kind: "retry", label: "Send again" })
    const quit = await one("fake", steps({ exit: 3 }))
    assert.equal(quit.state, "failed")
    assert.deepEqual(quit.recovery, { kind: "retry", label: "Send again" })
    const done = await one("fake", steps({ say: "fine" }))
    assert.equal(done.state, "done")
    assert.equal(done.recovery, null)
  } finally {
    await runs.close()
  }
  const full = createAgentRuns({ agents: table, env: process.env, maxQueuedPerRoot: 0 })
  try {
    assert.throws(() => full.start({ projectRoot: project(), agentId: "fake", prompt: "hi" }), (error) => error.code === "queue-full" && error.recovery?.kind === "wait" && typeof error.recovery.label === "string")
  } finally {
    await full.close()
  }
  assert.deepEqual(recoveryFor({ reason: "needs-auth" }, { name: "Coder" }, "check"), {
    kind: "set-server-password",
    label: "Set OPENCODE_SERVER_PASSWORD to Coder's local server password, then connect again",
    command: "export OPENCODE_SERVER_PASSWORD=<password>",
  })
})

// ── The local HTTP server: probe and discovery ─────────────────────────────

await check("probeLocalHttpServer: HTTP 401 is needs-auth, the right password is healthy, nothing listening is not-running", async () => {
  const locked = await startMock({ password: "s3cret" })
  const open = await startMock()
  const sick = await startMock({ healthy: false })
  try {
    const noPassword = await probeLocalHttpServer(locked.baseUrl, { env: {} })
    assert.equal(noPassword.state, "needs-auth")
    assert.equal(noPassword.status, 401)
    assert.equal(noPassword.recovery.kind, "set-server-password")
    const wrong = await probeLocalHttpServer(locked.baseUrl, { env: { OPENCODE_SERVER_PASSWORD: "nope" } })
    assert.equal(wrong.state, "needs-auth")
    const right = await probeLocalHttpServer(locked.baseUrl, { env: { OPENCODE_SERVER_PASSWORD: "s3cret" } })
    assert.deepEqual({ state: right.state, status: right.status, version: right.version }, { state: "healthy", status: 200, version: "9.9.9" })
    assert.equal((await probeLocalHttpServer(open.baseUrl, { env: {} })).state, "healthy")
    const unhealthy = await probeLocalHttpServer(sick.baseUrl, { env: {} })
    assert.equal(unhealthy.state, "not-running")
    assert.equal(unhealthy.recovery.kind, "start-server")
  } finally {
    await Promise.all([locked.close(), open.close(), sick.close()])
  }
  const port = open.baseUrl
  const gone = await probeLocalHttpServer(port, { env: {} })
  assert.equal(gone.state, "not-running")
  assert.equal(gone.status, 0)
  assert.equal((await probeLocalHttpServer("http://example.com:4096", { env: {} })).state, "not-running", "a server off this machine is never probed")
})

await check("a server on a Unix socket is probed the same way", async () => {
  const socketPath = path.join(fs.mkdtempSync(path.join("/tmp", "dla-")), "peer.sock")
  const mock = await startMock({ socketPath })
  try {
    const probe = await probeLocalHttpServer({ socketPath }, { env: {} })
    assert.equal(probe.state, "healthy")
    assert.equal(probe.socketPath, socketPath)
  } finally {
    await mock.close()
    fs.rmSync(path.dirname(socketPath), { recursive: true, force: true })
  }
})

await check("discovery reads a server's projects in the app's own order, with each project's sections", async () => {
  const home = process.env.HOME
  const dirs = ["alpha", "beta", "gamma"].map((name) => {
    const dir = path.join(home, "work", name)
    fs.mkdirSync(dir, { recursive: true })
    return dir
  })
  const mock = await startMock({
    projects: [
      { worktree: dirs[0], name: "Alpha", time: { updated: 3 } },
      { worktree: dirs[1], time: { updated: 9 } },
      { worktree: dirs[2], icon: { color: "blue" }, time: { updated: 1 } },
      { worktree: "/usr/lib", name: "System" },
    ],
    workspaces: [dirs[2], { directory: dirs[0] }, home],
    groups: { [dirs[0]]: [{ id: "grp_1", name: "Launch" }, { id: "grp_2", title: "Polish" }, { id: "", name: "No id" }] },
  })
  try {
    // The temp HOME sits under a temporary root, which discovery skips unless told.
    const list = await discoverServerProjects(mock.baseUrl, { env: {}, home, withGroups: true, allowTemp: true })
    assert.deepEqual(
      list.map((item) => [path.basename(item.path), item.name, item.order]),
      [
        ["gamma", null, 0],
        ["alpha", "Alpha", 1],
        [path.basename(home), "Home", 2],
        ["beta", null, 3],
      ]
    )
    assert.deepEqual(list[1].groups, [
      { id: "grp_1", name: "Launch" },
      { id: "grp_2", name: "Polish" },
    ])
    assert.equal(list[0].groups, undefined)
    assert.equal(await readServerGroups(mock.baseUrl, dirs[1], { env: {} }), null, "a project with no sections reads null")
    assert.ok(!list.some((item) => item.path.startsWith("/usr")), "a system folder was offered")
  } finally {
    await mock.close()
  }
})

// ── Fallback to a running local server ─────────────────────────────────────

await check("a blocked CLI falls back to a healthy local server: the run finishes there with its words, tool calls and permissions", async () => {
  const mock = await startMock({ onMessage: editTurn() })
  const reasons = []
  const runs = createAgentRuns({
    agents: [BLOCKED],
    env: process.env,
    killGraceMs: 500,
    httpFallback: async ({ reason, agentId }) => {
      reasons.push([agentId, reason])
      return { baseUrl: mock.baseUrl }
    },
  })
  const root = project()
  try {
    const prompt = "Make the title bigger."
    const view = await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt, permission: "all" }))
    assert.equal(view.state, "done", view.message ?? "")
    assert.deepEqual(reasons, [["blocked", "blocked-by-os"]])
    assert.equal(view.transport, "http")
    assert.equal(view.fallback, "blocked-by-os")
    assert.equal(view.agentPid, null)
    assert.equal(view.text, "Changed the title.")
    assert.equal(view.text.includes(prompt), false, "the person's own prompt was read as the agent's words")
    assert.equal(view.thought, "Thinking it over.")
    const call = view.toolCalls.find((item) => item.id === "call_1")
    assert.equal(call?.kind, "edit")
    assert.deepEqual(call.locations.map((location) => location.path), [path.join(root, "page.tsx")])
    assert.equal(view.permissionLog[0].answer, "auto:once")
    assert.equal(mock.permissionReplies.get(`per_${view.sessionId}`), "once")
    const dir = Buffer.from(root, "utf8").toString("base64url")
    assert.equal(view.sessionUrl, `${mock.baseUrl.replace("127.0.0.1", "localhost")}/${dir}/session/${view.sessionId}`)
    assert.ok(mock.log.some((entry) => entry.path === "/session" && entry.query.directory === root), "the session was not opened in the project")
    assert.equal(runs.pids().length, 0, "an HTTP run has no process of its own")
  } finally {
    await runs.close()
    await mock.close()
  }
})

await check("under `ask` the server's permission waits for the person, and Reject answers reject", async () => {
  const mock = await startMock({ onMessage: editTurn({ say: "Left it as it was." }) })
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, httpFallback: async () => ({ baseUrl: mock.baseUrl }) })
  try {
    const runId = runs.start({ projectRoot: project(), agentId: "blocked", prompt: "hi", permission: "ask" })
    const asking = await until(runs, runId, (view) => view.state === "permission", "the question")
    const request = asking.permissions[0]
    assert.deepEqual(request.options.map((option) => option.kind), ["allow_once", "reject_once"])
    assert.equal(request.toolCall.kind, "edit")
    runs.answerPermission(runId, request.requestId, request.options.find((option) => option.kind === "reject_once").optionId)
    const view = await settled(runs, runId)
    assert.equal(view.state, "done")
    assert.equal(mock.permissionReplies.get(`per_${view.sessionId}`), "reject")
    assert.equal(view.text, "Left it as it was.")
  } finally {
    await runs.close()
    await mock.close()
  }
})

await check("Stop on the HTTP transport aborts the server's turn and ends stopped, with a retry", async () => {
  const mock = await startMock({
    onMessage: async ({ sid, mock: server }) => {
      await server.waitAbort(sid)
      return { info: { id: `msg_${sid}`, sessionID: sid, role: "assistant", error: { name: "MessageAbortedError", data: { message: "aborted" } } }, parts: [] }
    },
  })
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, stopGraceMs: 2_000, httpFallback: async () => ({ baseUrl: mock.baseUrl }) })
  try {
    const runId = runs.start({ projectRoot: project(), agentId: "blocked", prompt: "hi" })
    await until(runs, runId, (view) => view.state === "working", "working")
    runs.stop(runId)
    const view = await settled(runs, runId)
    assert.equal(view.state, "stopped")
    assert.equal(view.stopReason, "cancelled")
    assert.deepEqual(view.recovery, { kind: "retry", label: "Send again" })
    assert.ok(mock.log.some((entry) => entry.method === "POST" && entry.path === `/session/${view.sessionId}/abort`))
  } finally {
    await runs.close()
    await mock.close()
  }
})

await check("a CLI that quits at start falls back too; a server that asks for a password fails with set-server-password", async () => {
  const locked = await startMock({ password: "s3cret" })
  const quitter = fakeAgent("quits", "Quitter", "exit-on-start")
  const reasons = []
  const runs = createAgentRuns({
    agents: [quitter],
    env: process.env,
    killGraceMs: 500,
    httpFallback: async ({ reason }) => {
      reasons.push(reason)
      return probeLocalHttpServer(locked.baseUrl, { env: {} })
    },
  })
  try {
    const view = await settled(runs, runs.start({ projectRoot: project(), agentId: "quits", prompt: "hi" }))
    assert.deepEqual(reasons, ["exited"])
    assert.equal(view.state, "failed")
    assert.equal(view.message, "Quitter's local server asks for a password, so Dezzi could not use it.")
    assert.equal(view.recovery.kind, "set-server-password")
    const probe = await runs.probe("quits")
    assert.equal(probe.ok, false)
    assert.equal(probe.reason, "needs-auth")
    assert.equal(probe.recovery.kind, "set-server-password")
  } finally {
    await runs.close()
    await locked.close()
  }
})

await check("a probe of a blocked CLI passes through a healthy local server; with no server it fails as blocked", async () => {
  const mock = await startMock()
  let target = { baseUrl: mock.baseUrl }
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, httpFallback: async () => target })
  try {
    const probe = await runs.probe("blocked")
    assert.equal(probe.ok, true)
    assert.equal(probe.transport, "http")
    assert.equal(probe.fallback, "blocked-by-os")
    assert.equal(probe.agentInfo.version, "9.9.9")
    target = null
    const none = await runs.probe("blocked")
    assert.equal(none.ok, false)
    assert.equal(none.reason, "blocked-by-os")
  } finally {
    await runs.close()
    await mock.close()
  }
})

await check("a fixed agent table never falls back on its own; a catalog registry looks only for agents with a local server", async () => {
  const mock = await startMock()
  const runs = createAgentRuns({ agents: [BLOCKED], env: { ...process.env, OPENCODE_URL: mock.baseUrl }, killGraceMs: 500 })
  try {
    const view = await settled(runs, runs.start({ projectRoot: project(), agentId: "blocked", prompt: "hi" }))
    assert.equal(view.state, "failed")
    assert.equal(view.transport, "acp")
    assert.equal(mock.log.length, 0, "a table registry reached a local server by itself")
  } finally {
    await runs.close()
    await mock.close()
  }
  assert.equal(agents.localServerOf("cloudcode"), "opencode")
  assert.deepEqual(agents.KNOWN_AGENTS.filter((agent) => agent.localServer).map((agent) => agent.id), ["cloudcode"])
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
