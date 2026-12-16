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
const { assignHttpSessionGroup, createAcpClient, createAgentRuns, createHttpAgentClient, discoverServerProjects, failureSentence, findLocalHttpServer, findLocalHttpServers, isBlockedExit, NO_CHECKPOINT, probeDaemonDeliverTarget, probeLocalHttpServer, readServerGroups, readServerWorkspaceEntries, readServerWorkspaces, recoveryFor, serverHeaders } = agents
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
async function startMock({ password = null, onMessage = null, projects = [], workspaces = null, groups = {}, socketPath = null, healthy = true, permissionRoute = "session", refuseGroups = false } = {}) {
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
    const entry = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), connection: req.headers.connection ?? null, directoryHeader: req.headers["x-opencode-directory"] ?? null, body: null }
    log.push(entry)
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(value))
    }
    if (password && req.headers.authorization !== `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`) {
      res.writeHead(401, { "www-authenticate": "Basic" })
      res.end("unauthorized")
      return
    }
    const body = req.method === "POST" || req.method === "PATCH" ? await readBody(req) : null
    entry.body = body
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
    if (req.method === "PATCH" && (match = /^\/session\/([^/]+)$/.exec(url.pathname))) {
      const sid = decodeURIComponent(match[1])
      if (refuseGroups) return json(400, { message: "unknown group" })
      return sessions.has(sid) ? json(200, { id: sid, directory: sessions.get(sid), groupID: body?.groupID ?? null }) : json(404, {})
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
      // "reply": an older route is gone (404), so the client must use /permission/:id/reply; "refuse": the server errs.
      if (permissionRoute === "refuse") return json(500, { message: "permission store unavailable" })
      if (permissionRoute === "reply") return json(404, {})
      const id = decodeURIComponent(match[2])
      permissionReplies.set(id, body?.response)
      permissionWaiters.get(id)?.(body?.response)
      return json(200, true)
    }
    if (req.method === "POST" && (match = /^\/permission\/([^/]+)\/reply$/.exec(url.pathname))) {
      if (permissionRoute === "refuse") return json(500, { message: "permission store unavailable" })
      const id = decodeURIComponent(match[1])
      permissionReplies.set(id, body?.reply)
      permissionWaiters.get(id)?.(body?.reply)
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
    // A fixed table has no local server to fall back to, so the step names none.
    assert.deepEqual(view.recovery, { kind: "allow-binary", label: "Allow Blocked to run on this Mac, then send again", command: KILLED_9 })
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

// ── What a live server answers ─────────────────────────────────────────────

await check("the app's own order reads the live server's wrapped { data: { list } } answer, { list } and a bare array alike, with the rail's own names", async () => {
  const home = process.env.HOME
  const dirs = ["rail-one", "rail-two"].map((name) => {
    const dir = path.join(home, "rail", name)
    fs.mkdirSync(dir, { recursive: true })
    return dir
  })
  const answers = [
    { key: "workspaces", data: { list: [{ worktree: dirs[1], name: "Second on the rail" }, dirs[0]] } },
    { list: [{ worktree: dirs[1], name: "Second on the rail" }, dirs[0]] },
    [{ directory: dirs[1], name: "Second on the rail" }, dirs[0]],
  ]
  for (const workspaces of answers) {
    const mock = await startMock({ projects: [{ worktree: dirs[0], name: "One", time: { updated: 1 } }], workspaces })
    try {
      assert.deepEqual(await readServerWorkspaces(mock.baseUrl, { env: {} }), [dirs[1], dirs[0]], JSON.stringify(workspaces))
      assert.deepEqual(await readServerWorkspaceEntries(mock.baseUrl, { env: {} }), [
        { path: dirs[1], name: "Second on the rail" },
        { path: dirs[0], name: null },
      ])
      const list = await discoverServerProjects(mock.baseUrl, { env: {}, home, allowTemp: true })
      // The project's own name wins over the rail's label; an unnamed project keeps the rail's.
      assert.deepEqual(list.slice(0, 2).map((item) => [path.basename(item.path), item.name, item.order]), [
        ["rail-two", "Second on the rail", 0],
        ["rail-one", "One", 1],
      ])
    } finally {
      await mock.close()
    }
  }
  const none = await startMock({ workspaces: { key: "workspaces", data: {} } })
  try {
    assert.equal(await readServerWorkspaces(none.baseUrl, { env: {} }), null, "an answer with no list reads as no preference")
  } finally {
    await none.close()
  }
})

await check("sections leave out archived ones and follow order, then sort_order, ties in the server's own order", async () => {
  const dir = path.join(process.env.HOME, "sections")
  fs.mkdirSync(dir, { recursive: true })
  const list = [
    { id: "g3", name: "Later", order: 3 },
    { id: "g1", name: "First", sort_order: 1 },
    { id: "ga", name: "Archived", order: 0, timeArchived: 1_765_000_000 },
    { id: "g2a", name: "Tie A", order: 2 },
    { id: "g2b", name: "Tie B", order: "2" },
    { id: "gb", name: "Old", sort_order: 0, time_archived: 5 },
  ]
  for (const answer of [list, { data: { list } }]) {
    const mock = await startMock({ groups: { [dir]: answer } })
    try {
      assert.deepEqual((await readServerGroups(mock.baseUrl, dir, { env: {} })).map((group) => group.name), ["First", "Tie A", "Tie B", "Later"])
      assert.equal(mock.log.at(-1).directoryHeader, encodeURIComponent(dir))
    } finally {
      await mock.close()
    }
  }
})

await check("start({ groupId, title }) puts the local server's session in that section: POST /session { title }, then PATCH { groupID } in its folder", async () => {
  const mock = await startMock({ onMessage: editTurn() })
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, httpFallback: async () => ({ baseUrl: mock.baseUrl }) })
  const root = project()
  try {
    const first = await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt: "hi", permission: "all", groupId: "grp_launch", title: "Make the title bigger" }))
    assert.equal(first.state, "done", first.message ?? "")
    const created = mock.log.filter((entry) => entry.method === "POST" && entry.path === "/session")
    assert.deepEqual(created.map((entry) => entry.body), [{ title: "Make the title bigger" }])
    const placed = mock.log.filter((entry) => entry.method === "PATCH")
    assert.equal(placed.length, 1)
    assert.equal(placed[0].path, `/session/${first.sessionId}`)
    assert.deepEqual(placed[0].body, { groupID: "grp_launch" })
    assert.equal(placed[0].query.directory, root)
    assert.equal(placed[0].directoryHeader, encodeURIComponent(root))
    // Same chat in the same section goes on in the warm session; another section opens a new one there.
    const same = await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt: "again", permission: "all", groupId: "grp_launch", continueSession: true }))
    assert.equal(same.sessionId, first.sessionId)
    assert.equal(same.resumed, true)
    const other = await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt: "elsewhere", permission: "all", groupId: "grp_polish", continueSession: true }))
    assert.notEqual(other.sessionId, first.sessionId)
    assert.deepEqual(mock.log.filter((entry) => entry.method === "PATCH").map((entry) => entry.body.groupID), ["grp_launch", "grp_polish"])
    // No section: no PATCH, and a plain body.
    await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt: "plain", permission: "all" }))
    assert.equal(mock.log.filter((entry) => entry.method === "PATCH").length, 2)
    assert.deepEqual(mock.log.filter((entry) => entry.method === "POST" && entry.path === "/session").at(-1).body, {})
  } finally {
    await runs.close()
    await mock.close()
  }
  // A server that refuses the section still answers the session; one that takes it says so.
  for (const [refuseGroups, grouped] of [
    [true, false],
    [false, true],
  ]) {
    const bare = await startMock({ refuseGroups })
    const client = createHttpAgentClient({ baseUrl: bare.baseUrl, env: {}, cwd: root })
    try {
      assert.equal((await client.start()).ok, true)
      const session = await client.newSession({ cwd: root, groupId: "grp_missing" })
      assert.equal(session.ok, true)
      assert.equal(session.grouped, grouped)
      assert.equal(typeof session.sessionId, "string")
    } finally {
      await client.close()
      await bare.close()
    }
  }
})

await check("one app answers once: a peer socket replaces the TCP port of the same process and keeps that port as its webUrl", async () => {
  const stateHome = fs.mkdtempSync(path.join("/tmp", "dla-"))
  const runDir = path.join(stateHome, "dezzi-test-peer", "run")
  fs.mkdirSync(runDir, { recursive: true })
  const socketPath = path.join(runDir, `peer-${process.pid}.sock`)
  const viaSocket = await startMock({ socketPath })
  const viaPort = await startMock()
  try {
    // `ports: []` keeps the probe off port 4096, where a real app may listen on this Mac.
    const found = await findLocalHttpServers({ command: "dezzi-test-peer", env: { XDG_STATE_HOME: stateHome }, ports: [] })
    assert.equal(found.length, 1, JSON.stringify(found))
    assert.equal(found[0].socketPath, socketPath)
    assert.equal(found[0].baseUrl, null)
    assert.equal(found[0].pid, process.pid)
    assert.equal(found[0].webUrl, viaPort.baseUrl.replace("127.0.0.1", "localhost"))
    // Without its sockets the same process answers on its port, named by pid.
    const tcpOnly = await findLocalHttpServers({ command: "dezzi-test-peer", env: { XDG_STATE_HOME: stateHome }, ports: [Number(new URL(viaPort.baseUrl).port)], sockets: false })
    assert.deepEqual(tcpOnly.map((probe) => [probe.baseUrl, probe.pid, probe.webUrl]), [[viaPort.baseUrl, process.pid, viaPort.baseUrl.replace("127.0.0.1", "localhost")]])
  } finally {
    await viaSocket.close()
    await viaPort.close()
    fs.rmSync(stateHome, { recursive: true, force: true })
  }
  // A fallback over an explicit socketPath still gives its sessions a link a browser can open.
  const socketHome = fs.mkdtempSync(path.join("/tmp", "dla-"))
  const linkSocket = path.join(socketHome, "peer.sock")
  const server = await startMock({ socketPath: linkSocket, onMessage: editTurn() })
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, httpFallback: async () => ({ socketPath: linkSocket, webUrl: "http://localhost:4917" }) })
  const root = project()
  try {
    const view = await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt: "hi", permission: "all" }))
    assert.equal(view.state, "done", view.message ?? "")
    assert.equal(view.sessionUrl, `http://localhost:4917/${Buffer.from(root, "utf8").toString("base64url")}/session/${view.sessionId}`)
  } finally {
    await runs.close()
    await server.close()
    fs.rmSync(socketHome, { recursive: true, force: true })
  }
})

await check("findLocalHttpServer skips peer-<pid>.sock by default, while findLocalHttpServers and assignHttpSessionGroup still use it", async () => {
  const stateHome = fs.mkdtempSync(path.join("/tmp", "dla-"))
  const runDir = path.join(stateHome, "dezzi-test-default-skip", "run")
  fs.mkdirSync(runDir, { recursive: true })
  const socketPath = path.join(runDir, `peer-${process.pid}.sock`)
  const mock = await startMock({ socketPath })
  const root = project()
  try {
    const env = { XDG_STATE_HOME: stateHome }
    // Default findLocalHttpServer skips peer sockets so prompt turns never hit 409 PeerMoved.
    assert.equal(await findLocalHttpServer({ command: "dezzi-test-default-skip", env, ports: [] }), null)
    // Discovery with findLocalHttpServers (default sockets: true) and explicit sockets: true still sees it.
    const discovered = await findLocalHttpServers({ command: "dezzi-test-default-skip", env, ports: [] })
    assert.equal(discovered.length, 1)
    assert.equal(discovered[0].socketPath, socketPath)
    const explicit = await findLocalHttpServer({ command: "dezzi-test-default-skip", env, ports: [], sockets: true })
    assert.equal(explicit?.socketPath, socketPath)
    // assignHttpSessionGroup sends PATCH /session/:id?directory=... { groupID } over the peer socket and never throws.
    const client = createHttpAgentClient({ socketPath, env: {}, cwd: root })
    await client.start()
    const created = await client.newSession({ cwd: root })
    assert.equal(created.ok, true)
    assert.equal(await assignHttpSessionGroup({ socketPath }, created.sessionId, root, "grp_peer", { env: {} }), true)
    assert.equal(await assignHttpSessionGroup(null, created.sessionId, root, "grp_peer"), false)
    const patch = mock.log.find((entry) => entry.method === "PATCH" && entry.path === `/session/${created.sessionId}`)
    assert.deepEqual(patch?.body, { groupID: "grp_peer" })
    assert.equal(patch?.query.directory, root)
    await client.close()
  } finally {
    await mock.close()
    fs.rmSync(stateHome, { recursive: true, force: true })
  }
})

await check("HTTP 409 PeerMoved returns a plain-English error with a single trailing period", async () => {
  const peerServer = http.createServer((req, res) => {
    const url = new URL(req.url, "http://mock")
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(value))
    }
    if (req.method === "GET" && url.pathname === "/global/health") return json(200, { healthy: true, version: "1.0.0" })
    if (req.method === "GET" && url.pathname === "/event") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      res.write('data: {"type":"server.connected","properties":{}}\n\n')
      req.on("close", () => res.end())
      return
    }
    if (req.method === "POST" && url.pathname === "/session") return json(200, { id: "ses_peer_1", directory: url.searchParams.get("directory") })
    if (req.method === "POST" && url.pathname === "/session/ses_peer_1/message") {
      return json(409, { name: "PeerMoved", data: { message: "Not running here" } })
    }
    json(404, {})
  })
  await new Promise((resolve) => peerServer.listen(0, "127.0.0.1", resolve))
  const baseUrl = `http://127.0.0.1:${peerServer.address().port}`
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, httpFallback: async () => ({ baseUrl }) })
  try {
    const view = await settled(runs, runs.start({ projectRoot: project(), agentId: "blocked", prompt: "hi" }))
    assert.equal(view.state, "failed")
    assert.equal(view.message, "Blocked reported an error: This local server socket cannot start new chats. Run the CLI or use a localhost HTTP server.")
    assert.equal(view.message.endsWith(".."), false)
    assert.doesNotMatch(view.message, /HTTP 409|prompt_async/i)
    assert.equal(failureSentence({ reason: "rpc-error", message: "Something failed." }, { name: "Blocked" }), "Blocked reported an error: Something failed.")
  } finally {
    await runs.close()
    peerServer.closeAllConnections?.()
    await new Promise((resolve) => peerServer.close(resolve))
  }
})

/** A turn that asks one permission, then waits until it is stopped. */
function askThenWait() {
  return async ({ sid, directory, mock }) => {
    await mock.waitForClient()
    const assistant = `msg_asst_${sid}`
    mock.emit({ type: "message.updated", properties: { info: { id: assistant, sessionID: sid, role: "assistant" } } })
    mock.emit({ type: "permission.updated", properties: { id: `per_${sid}`, sessionID: sid, messageID: assistant, callID: "call_1", type: "edit", title: "Edit page.tsx", metadata: { filePath: path.join(directory, "page.tsx") } } })
    await Promise.race([mock.waitPermission(`per_${sid}`), mock.waitAbort(sid)])
    await mock.waitAbort(sid)
    return { info: { id: assistant, sessionID: sid, role: "assistant", error: { name: "MessageAbortedError", data: { message: "aborted" } } }, parts: [] }
  }
}

await check("a permission answer carries the session's folder on both routes; one the server refuses lands in the run's detail", async () => {
  const replied = await startMock({ onMessage: editTurn({ say: "Done." }), permissionRoute: "reply" })
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, httpFallback: async () => ({ baseUrl: replied.baseUrl }) })
  const root = project()
  try {
    const view = await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt: "hi", permission: "all" }))
    assert.equal(view.state, "done", view.message ?? "")
    const answers = replied.log.filter((entry) => entry.method === "POST" && /permission/.test(entry.path))
    assert.deepEqual(answers.map((entry) => entry.path), [`/session/${view.sessionId}/permissions/per_${view.sessionId}`, `/permission/per_${view.sessionId}/reply`])
    for (const entry of answers) {
      assert.equal(entry.query.directory, root, entry.path)
      assert.equal(entry.directoryHeader, encodeURIComponent(root), entry.path)
    }
    assert.equal(replied.permissionReplies.get(`per_${view.sessionId}`), "once")
  } finally {
    await runs.close()
    await replied.close()
  }
  const refused = await startMock({ onMessage: askThenWait(), permissionRoute: "refuse" })
  const strict = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, stopGraceMs: 2_000, httpFallback: async () => ({ baseUrl: refused.baseUrl }) })
  try {
    const runId = strict.start({ projectRoot: project(), agentId: "blocked", prompt: "hi", permission: "ask" })
    const asking = await until(strict, runId, (view) => view.state === "permission", "the question")
    const request = asking.permissions[0]
    strict.answerPermission(runId, request.requestId, request.options.find((option) => option.kind === "allow_once").optionId)
    const told = await until(strict, runId, (view) => typeof view.detail === "string" && view.detail.includes("did not take the answer"), "the refusal in the detail")
    assert.equal(told.detail, "The local server did not take the answer to “Edit page.tsx” (HTTP 500).")
    strict.stop(runId)
    assert.equal((await settled(strict, runId)).state, "stopped")
  } finally {
    await strict.close()
    await refused.close()
  }
})

await check("every call but the event stream sends Connection: close, so no idle socket keeps a short process alive", async () => {
  const mock = await startMock({ onMessage: editTurn(), workspaces: [], groups: {} })
  const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, httpFallback: async () => ({ baseUrl: mock.baseUrl }) })
  try {
    const view = await settled(runs, runs.start({ projectRoot: project(), agentId: "blocked", prompt: "hi", permission: "all" }))
    assert.equal(view.state, "done", view.message ?? "")
    await probeLocalHttpServer(mock.baseUrl, { env: {} })
    await discoverServerProjects(mock.baseUrl, { env: {}, withGroups: true })
    const calls = mock.log.filter((entry) => entry.path !== "/event")
    assert.ok(calls.length >= 6, `only ${calls.length} calls`)
    assert.deepEqual(calls.filter((entry) => entry.connection !== "close").map((entry) => `${entry.method} ${entry.path} ${entry.connection}`), [])
  } finally {
    await runs.close()
    await mock.close()
  }
})

await check("allow-binary names the app's local server only when a run of that agent may fall back to one", async () => {
  const agent = { id: "blocked", name: "Blocked", command: "blocked", args: ["acp"] }
  assert.deepEqual(recoveryFor({ reason: "blocked-by-os" }, agent, "turn"), { kind: "allow-binary", label: "Allow Blocked to run on this Mac, then send again", command: "blocked acp" })
  assert.deepEqual(recoveryFor({ reason: "blocked-by-os" }, agent, "check", { localServer: true }), {
    kind: "allow-binary",
    label: "Allow Blocked to run on this Mac, or open its app so its local server runs, then connect again",
    command: "blocked acp",
  })
  // A registry that may fall back (here a resolver that finds nothing) says so; one with the fallback off does not.
  for (const [httpFallback, label] of [
    [async () => null, "Allow Blocked to run on this Mac, or open its app so its local server runs, then send again"],
    [false, "Allow Blocked to run on this Mac, then send again"],
  ]) {
    const runs = createAgentRuns({ agents: [BLOCKED], env: process.env, killGraceMs: 500, httpFallback })
    try {
      const view = await settled(runs, runs.start({ projectRoot: project(), agentId: "blocked", prompt: "hi" }))
      assert.equal(view.state, "failed")
      assert.equal(view.recovery.label, label, String(httpFallback))
    } finally {
      await runs.close()
    }
  }
})

await check("serverHeaders accepts <COMMAND>_SERVER_PASSWORD (default user <command>) as well as OPENCODE_SERVER_PASSWORD", async () => {
  assert.equal(serverHeaders({}).authorization, undefined)
  assert.equal(
    serverHeaders({ CLOUDCODE_SERVER_PASSWORD: "cc-pw" }, { command: "cloudcode" }).authorization,
    `Basic ${Buffer.from("cloudcode:cc-pw", "utf8").toString("base64")}`,
  )
  assert.equal(
    serverHeaders({ CLOUDCODE_SERVER_USERNAME: "phil", CLOUDCODE_SERVER_PASSWORD: "cc-pw" }, { command: "cloudcode" }).authorization,
    `Basic ${Buffer.from("phil:cc-pw", "utf8").toString("base64")}`,
  )
  // A server protected by cloudcode:<pw> answers healthy with CLOUDCODE_SERVER_PASSWORD when command is named.
  const locked = http.createServer((req, res) => {
    const want = `Basic ${Buffer.from("cloudcode:cc-pw", "utf8").toString("base64")}`
    if (req.headers.authorization !== want) {
      res.writeHead(401, { "www-authenticate": 'Basic realm="Secure Area"' })
      res.end("Unauthorized")
      return
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ healthy: true, version: "1.0.34" }))
  })
  await new Promise((resolve) => locked.listen(0, "127.0.0.1", resolve))
  const baseUrl = `http://127.0.0.1:${locked.address().port}`
  try {
    assert.equal((await probeLocalHttpServer(baseUrl, { env: {}, command: "cloudcode" })).state, "needs-auth")
    const ok = await probeLocalHttpServer(baseUrl, { env: { CLOUDCODE_SERVER_PASSWORD: "cc-pw" }, command: "cloudcode" })
    assert.equal(ok.state, "healthy")
    assert.equal(ok.version, "1.0.34")
  } finally {
    locked.closeAllConnections?.()
    await new Promise((resolve) => locked.close(resolve))
  }
})

/** Mock CloudCode daemon pair: daemon.sock (/status, /deliver) + peer-<pid>.sock (rejects direct /message with 409 PeerMoved). */
async function startDaemonPair(runDir, { onDeliver = null, deliverMissing = false } = {}) {
  const peerPath = path.join(runDir, `peer-${process.pid}.sock`)
  const daemonPath = path.join(runDir, "daemon.sock")
  const sessions = new Map()
  const messagesBySession = new Map()
  const busySessions = new Set()
  const refusals = new Map()
  const sseClients = new Set()
  const permissionReplies = new Map()
  const permissionWaiters = new Map()
  const abortWaiters = new Map()
  const deliverLog = []
  const peerLog = []
  let seq = 0

  const emit = (event) => {
    const chunk = `data: ${JSON.stringify(event)}\n\n`
    for (const res of sseClients) res.write(chunk)
  }

  const readJson = (req) =>
    new Promise((resolve) => {
      const chunks = []
      req.on("data", (chunk) => chunks.push(chunk))
      req.on("end", () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {})
        } catch {
          resolve({})
        }
      })
    })

  const peerServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://mock")
    const body = req.method === "POST" || req.method === "PATCH" ? await readJson(req) : null
    peerLog.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body })
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(value))
    }
    if (req.method === "GET" && url.pathname === "/global/health") return json(200, { healthy: true, version: "1.0.34" })
    if (req.method === "GET" && url.pathname === "/event") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      res.write('data: {"type":"server.connected","properties":{}}\n\n')
      sseClients.add(res)
      req.on("close", () => sseClients.delete(res))
      return
    }
    if (req.method === "POST" && url.pathname === "/session") {
      const id = `ses_daemon_${++seq}`
      const directory = url.searchParams.get("directory") ?? process.cwd()
      sessions.set(id, { id, directory, title: body?.title ?? null, groupID: null })
      messagesBySession.set(id, [])
      return json(200, { id, directory })
    }
    const patchMatch = /^\/session\/([^/]+)$/.exec(url.pathname)
    if (req.method === "PATCH" && patchMatch) {
      const entry = sessions.get(decodeURIComponent(patchMatch[1]))
      if (!entry) return json(404, {})
      entry.groupID = body?.groupID ?? null
      return json(200, entry)
    }
    if (req.method === "GET" && url.pathname === "/session/status") {
      const out = {}
      for (const sid of busySessions) out[sid] = { type: "busy" }
      return json(200, out)
    }
    const msgMatch = /^\/session\/([^/]+)\/message$/.exec(url.pathname)
    if (req.method === "GET" && msgMatch) {
      const sid = decodeURIComponent(msgMatch[1])
      return json(200, messagesBySession.get(sid) ?? [])
    }
    if (req.method === "POST" && msgMatch) {
      // Matches real CloudCode PeerForward.middleware: new sessions over peer-<pid>.sock return 409 PeerMoved.
      return json(409, { name: "PeerMoved", data: { message: "Not running here" } })
    }
    const abortMatch = /^\/session\/([^/]+)\/abort$/.exec(url.pathname)
    if (req.method === "POST" && abortMatch) {
      const sid = decodeURIComponent(abortMatch[1])
      busySessions.delete(sid)
      emit({ type: "session.status", properties: { sessionID: sid, status: { type: "idle" } } })
      emit({ type: "session.idle", properties: { sessionID: sid } })
      abortWaiters.get(sid)?.()
      return json(200, true)
    }
    const permMatch = /^\/session\/([^/]+)\/permissions\/([^/]+)$/.exec(url.pathname)
    if (req.method === "POST" && permMatch) {
      const pid = decodeURIComponent(permMatch[2])
      permissionReplies.set(pid, body?.response ?? null)
      permissionWaiters.get(pid)?.(body?.response ?? null)
      return json(200, true)
    }
    json(404, {})
  })

  const daemonServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://mock")
    const body = req.method === "POST" ? await readJson(req) : null
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(value))
    }
    if (req.method === "GET" && url.pathname === "/status") {
      return json(200, { running: true, pid: process.pid, version: "1.0.34" })
    }
    if (req.method === "POST" && url.pathname === "/deliver") {
      if (deliverMissing) return json(404, { error: "Not Found" })
      deliverLog.push(body)
      if (body?.dry_run) return json(200, { status: "ok", peers: true, refusals: true })
      if (body?.mode === "status") {
        const refused = refusals.get(body.messageId)
        if (refused) return json(200, { sessionId: body.sessionId, status: "error", error: refused })
        return json(200, { sessionId: body.sessionId, status: "ok" })
      }
      if (body?.mode === "cancel") {
        busySessions.delete(body.sessionId)
        emit({ type: "session.status", properties: { sessionID: body.sessionId, status: { type: "idle" } } })
        emit({ type: "session.idle", properties: { sessionID: body.sessionId } })
        abortWaiters.get(body.sessionId)?.()
        return json(200, { sessionId: body.sessionId, status: "cancelled" })
      }
      const sid = body?.sessionId
      const session = sessions.get(sid)
      if (!session) return json(422, { status: "error", error: `No session ${sid}` })
      const messageId = `msg_user_${++seq}`
      json(202, { sessionId: sid, messageId, status: "local" })
      const ctx = {
        sid,
        directory: session.directory,
        messageId,
        text: body.text,
        emit,
        setBusy: (on) => {
          if (on) {
            busySessions.add(sid)
            emit({ type: "session.status", properties: { sessionID: sid, status: { type: "busy" } } })
          } else {
            busySessions.delete(sid)
            emit({ type: "session.status", properties: { sessionID: sid, status: { type: "idle" } } })
            emit({ type: "session.idle", properties: { sessionID: sid } })
          }
        },
        addMessage: (msg) => {
          const list = messagesBySession.get(sid) ?? []
          list.push(msg)
          messagesBySession.set(sid, list)
        },
        refuse: (error) => refusals.set(messageId, error),
        waitPermission: (pid) =>
          permissionReplies.has(pid) ? Promise.resolve(permissionReplies.get(pid)) : new Promise((resolve) => permissionWaiters.set(pid, resolve)),
        waitAbort: () => new Promise((resolve) => abortWaiters.set(sid, resolve)),
      }
      queueMicrotask(() => onDeliver?.(ctx))
      return
    }
    json(404, {})
  })

  await new Promise((resolve) => peerServer.listen(peerPath, resolve))
  await new Promise((resolve) => daemonServer.listen(daemonPath, resolve))
  return {
    peerPath,
    daemonPath,
    sessions,
    deliverLog,
    peerLog,
    permissionReplies,
    async close() {
      for (const res of sseClients) res.end()
      peerServer.closeAllConnections?.()
      daemonServer.closeAllConnections?.()
      await Promise.all([
        new Promise((resolve) => peerServer.close(resolve)),
        new Promise((resolve) => daemonServer.close(resolve)),
      ])
    },
  }
}

await check("when the web port asks for a password, findLocalHttpServer falls back to the healthy local daemon (preserving webUrl) and runs turns via POST /deliver", async () => {
  const stateHome = fs.mkdtempSync(path.join("/tmp", "dla-"))
  const runDir = path.join(stateHome, "dezzi-test-daemon", "run")
  fs.mkdirSync(runDir, { recursive: true })
  const lockedWeb = await startMock({ password: "web-password" })
  const lockedPort = Number(new URL(lockedWeb.baseUrl).port)
  let turnNum = 0
  const daemon = await startDaemonPair(runDir, {
    onDeliver: async ({ sid, directory, messageId, text, emit, setBusy, addMessage, waitPermission }) => {
      turnNum += 1
      setBusy(true)
      const assistantId = `msg_asst_${turnNum}`
      addMessage({ info: { id: messageId, sessionID: sid, role: "user" }, parts: [{ id: `prt_u_${turnNum}`, sessionID: sid, messageID: messageId, type: "text", text }] })
      emit({ type: "message.updated", properties: { info: { id: assistantId, sessionID: sid, parentID: messageId, role: "assistant" } } })
      if (turnNum === 1) {
        const pid = `per_${sid}_1`
        emit({ type: "permission.asked", properties: { id: pid, sessionID: sid, messageID: assistantId, callID: "call_1", permission: "edit", title: "Edit card.tsx", metadata: { filePath: path.join(directory, "card.tsx") } } })
        const reply = await waitPermission(pid)
        assert.equal(reply, "once")
      }
      const out = turnNum === 1 ? "Removed hover effect." : `Follow-up: ${text}`
      emit({ type: "message.part.updated", properties: { part: { id: `prt_a_${turnNum}`, sessionID: sid, messageID: assistantId, type: "text", text: out } } })
      addMessage({
        info: { id: assistantId, sessionID: sid, parentID: messageId, role: "assistant", finish: "stop", time: { completed: Date.now() } },
        parts: [{ id: `prt_a_${turnNum}`, sessionID: sid, messageID: assistantId, type: "text", text: out }],
      })
      setBusy(false)
    },
  })
  const env = { XDG_STATE_HOME: stateHome }
  const root = project()
  try {
    // 1) Discovery: TCP port is 401 needs-auth, so findLocalHttpServer picks daemon.sock + peer-<pid>.sock and keeps webUrl.
    const found = await findLocalHttpServer({ command: "dezzi-test-daemon", env, ports: [lockedPort] })
    assert.equal(found?.state, "healthy")
    assert.equal(found?.socketPath, daemon.peerPath)
    assert.equal(found?.deliverSocketPath, daemon.daemonPath)
    assert.equal(found?.webUrl, `http://localhost:${lockedPort}`)
    // With daemon: false, discovery falls back to needs-auth on the locked TCP port.
    const noDaemon = await findLocalHttpServer({ command: "dezzi-test-daemon", env, ports: [lockedPort], daemon: false })
    assert.equal(noDaemon?.state, "needs-auth")
    // probeDaemonDeliverTarget works directly too.
    const direct = await probeDaemonDeliverTarget("dezzi-test-daemon", { env, webUrl: lockedWeb.baseUrl })
    assert.equal(direct?.deliverSocketPath, daemon.daemonPath)
    assert.equal(direct?.webUrl, `http://localhost:${lockedPort}`)

    // 2) End-to-end run + sidebar group + permission + Open chat webUrl + follow-up turn.
    const runs = createAgentRuns({
      agents: [BLOCKED],
      env,
      killGraceMs: 500,
      httpFallback: () => findLocalHttpServer({ command: "dezzi-test-daemon", env, ports: [lockedPort] }),
    })
    try {
      const probe = await runs.probe("blocked")
      assert.equal(probe.ok, true)
      assert.equal(probe.transport, "http")

      const first = await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt: "remove the hover effect", permission: "all", groupId: "grp_cards", title: "Card hover" }))
      assert.equal(first.state, "done", first.message ?? "")
      assert.equal(first.transport, "http")
      assert.equal(first.text, "Removed hover effect.")
      assert.equal(first.sessionUrl, `http://localhost:${lockedPort}/${Buffer.from(root).toString("base64url")}/session/${first.sessionId}`)
      assert.equal(daemon.sessions.get(first.sessionId)?.groupID, "grp_cards")
      const turnDeliver = daemon.deliverLog.find((entry) => entry.mode === "turn")
      assert.equal(turnDeliver?.plain, true)
      assert.equal(turnDeliver?.autoAccept, false)
      assert.equal(turnDeliver?.sessionId, first.sessionId)
      // Direct POST /session/:id/message was never called (it would 409 PeerMoved).
      assert.equal(daemon.peerLog.some((entry) => entry.method === "POST" && entry.path.endsWith("/message")), false)

      // Follow-up turn on the same warm session reads only the second turn's reply.
      const second = await settled(runs, runs.start({ projectRoot: root, agentId: "blocked", prompt: "also tighten padding", permission: "all", groupId: "grp_cards", continueSession: true }))
      assert.equal(second.state, "done", second.message ?? "")
      assert.equal(second.sessionId, first.sessionId)
      assert.equal(second.text, "Follow-up: also tighten padding")
    } finally {
      await runs.close()
    }
  } finally {
    await daemon.close()
    await lockedWeb.close()
    fs.rmSync(stateHome, { recursive: true, force: true })
  }
})

await check("daemon deliver handles cancel, pre-start refusal, and daemons without /deliver cleanly", async () => {
  const stateHome = fs.mkdtempSync(path.join("/tmp", "dla-"))
  // 1) Daemon without POST /deliver (404) is skipped by discovery.
  const oldRunDir = path.join(stateHome, "dezzi-test-old-daemon", "run")
  fs.mkdirSync(oldRunDir, { recursive: true })
  const oldDaemon = await startDaemonPair(oldRunDir, { deliverMissing: true })
  try {
    assert.equal(await probeDaemonDeliverTarget("dezzi-test-old-daemon", { env: { XDG_STATE_HOME: stateHome } }), null)
  } finally {
    await oldDaemon.close()
  }

  // 2) Cancel and pre-start refusal on a live deliver daemon.
  const runDir = path.join(stateHome, "dezzi-test-daemon-err", "run")
  fs.mkdirSync(runDir, { recursive: true })
  let resolveDelivered
  const deliveredHang = new Promise((resolve) => (resolveDelivered = resolve))
  const daemon = await startDaemonPair(runDir, {
    onDeliver: async ({ text, setBusy, refuse, waitAbort }) => {
      if (text === "refuse-me") {
        refuse("No agent named 'bad'")
        return
      }
      setBusy(true)
      resolveDelivered()
      await waitAbort()
    },
  })
  const env = { XDG_STATE_HOME: stateHome }
  const runs = createAgentRuns({
    agents: [BLOCKED],
    env,
    killGraceMs: 500,
    stopGraceMs: 2_000,
    httpFallback: () => findLocalHttpServer({ command: "dezzi-test-daemon-err", env, ports: [] }),
  })
  try {
    // Pre-start refusal settles as failed with the daemon's error.
    const refused = await settled(runs, runs.start({ projectRoot: project(), agentId: "blocked", prompt: "refuse-me" }))
    assert.equal(refused.state, "failed")
    assert.match(refused.message, /No agent named 'bad'/)

    // Cancel settles as stopped and posts mode: "cancel" to daemon.sock.
    const runId = runs.start({ projectRoot: project(), agentId: "blocked", prompt: "hang-forever" })
    await deliveredHang
    runs.stop(runId)
    const stopped = await settled(runs, runId)
    assert.equal(stopped.state, "stopped")
    assert.equal(daemon.deliverLog.some((entry) => entry.mode === "cancel"), true)
  } finally {
    await runs.close()
    await daemon.close()
    fs.rmSync(stateHome, { recursive: true, force: true })
  }
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
