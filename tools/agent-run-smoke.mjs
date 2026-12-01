#!/usr/bin/env node
/**
 * A live check of "Send to agent" with an agent DesignLayer starts itself,
 * over the editor's HTTP contract only (PHASE2 3.1 to 3.7).
 *
 * It makes a throwaway project (a temp folder with `git init`, one small
 * React-like file and a package.json), starts an OWNER process that serves the
 * real route table of server/routes.mjs on a free loopback port, with a temp
 * HOME for DesignLayer's state and DESIGNLAYER_AGENT_HOME set to the real home
 * (so a real agent finds its sign-in), then drives:
 *
 *   GET /agent/agents → POST /agent (via "run") → GET /changes once a second
 *   until the change settles → GET /agent/run → POST /agent/run/undo → a byte
 *   check that the file is back.
 *
 * It prints one timeline line per state change and a final PASS or FAIL.
 *
 *   node tools/agent-run-smoke.mjs [--agent fake|agy|gemini|cursor|claude|codex] [--policy ask|edits|all]
 *                                  [--hub] [--short-path] [--ask] [--timeout 300]
 *
 *   --agent       fake (default) is test/fixtures/fake-acp-agent.mjs; the others are the
 *                 installed programs, found the way the service finds them (R9)
 *   --hub         runs live in a start screen's hub; the editor relays to it
 *   --short-path  the owner gets PATH=/usr/bin:/bin:/usr/sbin:/sbin, like a LaunchAgent
 *   --ask         the brief asks the agent to run a shell command; a permission request
 *                 is expected under "edits", and Allow is answered through 3.6. Without
 *                 it, any request is answered Reject (logged), so nothing runs unasked
 *
 * The MCP server passed to the agent is "designlayer-run" on a free port. Every
 * process it starts is stopped before it exits. Nothing is written outside the
 * temp folder except what the agent itself writes under its own home.
 */

import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { KNOWN_AGENTS } from "../runtime/agent-catalog.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const FAKE = path.join(ROOT, "test", "fixtures", "fake-acp-agent.mjs")
const SHORT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
const FILE = "src/Title.jsx"
const ORIGINAL = 'export function Title() {\n  return <h1 className="title">Hello</h1>\n}\n'
const CHANGED = 'export function Title() {\n  return <h1 className="title">Hello, smoke test</h1>\n}\n'

function flag(name) {
  return process.argv.includes(`--${name}`)
}
function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index !== -1 && process.argv[index + 1] && !process.argv[index + 1].startsWith("--") ? process.argv[index + 1] : fallback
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

// ── The owner: serves the real routes, holds the runs (or relays to a hub) ──

async function owner() {
  const opts = JSON.parse(option("owner", "{}"))
  const { resolveConfig } = await import("../config.mjs")
  const { configureMcpControl } = await import("../server/mcp-control.mjs")
  const { configureAgentControl, shutdownAgentControl } = await import("../server/agent-control.mjs")
  const { createDesignLayerRoutes } = await import("../server/routes.mjs")
  const { onExit } = await import("../runtime/exit-hooks.mjs")
  const fakeAgents = opts.agent === "fake" ? [{ id: "gemini", name: "Fake agent", command: process.execPath, args: [FAKE] }] : null

  let screen = null
  if (opts.hub) {
    const { createStartScreen } = await import("../runtime/start-screen.mjs")
    const settingFile = path.join(os.homedir(), "mcp-setting.json")
    fs.writeFileSync(settingFile, JSON.stringify({ stayBetweenApps: true }))
    const screenPort = await freePort()
    screen = await createStartScreen({
      host: "127.0.0.1",
      port: screenPort,
      preferredPort: screenPort,
      log: (line) => console.error(`[owner] ${line}`),
      deskNames: () => ({}),
      mcp: { file: settingFile, port: opts.mcpPort, ...(fakeAgents ? { agents: fakeAgents } : {}) },
    })
    onExit(screen.close)
    const hubUrl = `${screen.url}/`
    // An editor's own token, bound to its project folder, as the launcher
    // hands one to a real editor.
    const token = screen.editorToken({ projectRoot: opts.project })
    const mcp = configureMcpControl({ port: null, hubUrl, token })
    await mcp.boot()
    configureAgentControl({ hubUrl, token, projectRoot: opts.project })
  } else {
    const mcp = configureMcpControl({ port: opts.mcpPort })
    await mcp.boot()
    configureAgentControl({ projectRoot: opts.project, service: fakeAgents ? { agents: fakeAgents } : {} })
  }
  onExit(() => {
    void shutdownAgentControl({ immediate: true })
  })

  const config = resolveConfig({ projectRoot: opts.project, ports: { mcp: opts.hub ? null : opts.mcpPort } }, { cwd: opts.project })
  const routes = createDesignLayerRoutes(config)
  const server = http.createServer((req, res) => {
    if (routes.handle(req, res)) return
    res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  // The hub acts only on a folder an editor runs for, so this owner is in the
  // registry as the launcher puts a real editor there (under the temporary HOME).
  if (opts.hub) {
    const { publishEditor } = await import("../runtime/editor-registry.mjs")
    publishEditor({ proxyPort: server.address().port, projectRoot: opts.project, appPort: server.address().port })
  }
  console.log(`READY http://127.0.0.1:${server.address().port}${config.apiPrefix}`)
  process.on("SIGTERM", () => process.exit(143))
}

// ── The driver ──────────────────────────────────────────────────────────────

async function driver() {
  const agent = option("agent", "fake")
  const policy = option("policy", "edits")
  const hub = flag("hub")
  const shortPath = flag("short-path")
  const ask = flag("ask")
  const timeoutMs = Number(option("timeout", "300")) * 1000
  const knownIds = KNOWN_AGENTS.map((entry) => entry.id)
  if (agent !== "fake" && !knownIds.includes(agent)) throw new Error(`--agent must be fake or one of: ${knownIds.join(", ")}`)

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-smoke-")))
  const project = path.join(tmp, "project")
  const home = path.join(tmp, "home")
  fs.mkdirSync(path.join(project, "src"), { recursive: true })
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(project, "package.json"), `${JSON.stringify({ name: "smoke-app", private: true, scripts: { dev: "echo no dev server" } }, null, 2)}\n`)
  fs.writeFileSync(path.join(project, FILE), ORIGINAL)
  const git = (...args) => execFileSync("git", ["-c", "user.name=smoke", "-c", "user.email=smoke@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: project, stdio: "ignore" })
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("commit", "-q", "-m", "first")

  const t0 = Date.now()
  const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`
  const line = (text) => console.log(`${stamp()}  ${text}`)
  const mcpPort = await freePort()
  console.log(`agent=${agent} policy=${policy} hub=${hub} shortPath=${shortPath} ask=${ask} project=${project}`)

  const steps = [...(ask ? [{ ask: { kind: "execute", title: "Run git status --short" } }] : []), { write: FILE, content: CHANGED }, { resolve: { resolution: "applied", summary: "The heading now says Hello, smoke test." } }, { say: "Changed the heading text to Hello, smoke test." }]
  const env = {
    ...process.env,
    HOME: home,
    DESIGNLAYER_AGENT_HOME: os.homedir(),
    ...(shortPath ? { PATH: SHORT_PATH } : {}),
    ...(agent === "fake" ? { FAKE_ACP_MODE: "mcp-http", FAKE_ACP_SCRIPT: JSON.stringify({ steps }) } : {}),
  }
  // Let a real Claude Code child start even when run from inside Claude Code.
  delete env.CLAUDECODE
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--owner", JSON.stringify({ agent, hub, project, mcpPort })], { env, stdio: ["ignore", "pipe", "pipe"] })
  let ownerErr = ""
  child.stderr.on("data", (chunk) => (ownerErr += chunk))
  const apiBase = await new Promise((resolve, reject) => {
    let out = ""
    const timer = setTimeout(() => reject(new Error(`the owner did not start: ${ownerErr.slice(-800)}`)), 30_000)
    child.stdout.on("data", (chunk) => {
      out += chunk
      const match = out.match(/READY (\S+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
    child.once("exit", (code) => reject(new Error(`the owner exited ${code}: ${ownerErr.slice(-800)}`)))
  })

  const get = async (route) => {
    const response = await fetch(`${apiBase}${route}`)
    return { status: response.status, body: await response.json() }
  }
  const post = async (route, body) => {
    const response = await fetch(`${apiBase}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }

  const failures = []
  const facts = { askedFor: [], answered: [], settledBeforeRun: false, sawResolveCall: false, bareActivity: [] }
  try {
    const agents = await get("/agent/agents")
    line(`GET /agent/agents → ${JSON.stringify(agents.body.agents)}`)
    const agentId = agent === "fake" ? "gemini" : agent
    if (!agents.body.agents.some((row) => row.id === agentId)) throw new Error(`${agentId} is not listed: the service did not find it`)

    const brief = [
      "### 1. Heading text",
      "",
      `In \`${FILE}\`, change the heading text from "Hello" to "Hello, smoke test". Change nothing else.`,
      ...(ask ? ["", "Before you finish, run the shell command `git status --short` in the project folder and say what it printed."] : []),
    ].join("\n")
    const sendAt = Date.now()
    const sent = await post("/agent", { prompt: "1 edit from DesignLayer", brief, origin: "prompts", url: "/", app: "smoke", files: [FILE], via: "run", agentId, policy })
    line(`POST /agent → ${JSON.stringify(sent.body)}`)
    if (!sent.body.ok) throw new Error(`refused: ${sent.body.message}`)
    const { changeId, runId } = sent.body

    let last = ""
    let view = null
    for (;;) {
      if (Date.now() - sendAt > timeoutMs) throw new Error(`not settled after ${timeoutMs / 1000} s`)
      view = (await get(`/changes?ids=${changeId}`)).body.changes[0]
      const run = view.run ?? {}
      // The agent resolved it when the change settles while its run still works.
      if (view.state !== "working" && run.state && !["done", "failed", "stopped", "needs-sign-in"].includes(run.state)) facts.settledBeforeRun = true
      // The service puts the call in words; an older one passed the raw name through.
      if (/resolve_change|Reporting the result to DesignLayer/i.test(run.activity ?? "")) facts.sawResolveCall = true
      // A bare tool name ("read", "designlayer-run_resolve_change") is never what the card says.
      if (run.activity && !/\s/.test(run.activity)) facts.bareActivity.push(run.activity)
      const now = `change=${view.state} run=${run.state} activity=${JSON.stringify(run.activity ?? null)} permissions=${run.permissions?.length ?? 0} undo=${run.undo}`
      if (now !== last) {
        line(now)
        last = now
      }
      for (const request of run.permissions ?? []) {
        if (facts.answered.includes(request.requestId)) continue
        facts.answered.push(request.requestId)
        facts.askedFor.push(`${request.kind}: ${request.title}`)
        const pick = request.options.find((o) => o.kind === (ask ? "allow_once" : "reject_once"))
        const answer = await post("/agent/run/permission", { id: runId, requestId: request.requestId, optionId: pick?.id ?? null })
        line(`asked "${request.title}" (${request.kind}) → answered ${pick?.name ?? "dismiss"}: ${JSON.stringify(answer.body)}`)
      }
      if (run.state && ["done", "failed", "stopped", "needs-sign-in"].includes(run.state) && view.state !== "working" && run.undo !== "saving") break
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    const seconds = ((Date.now() - sendAt) / 1000).toFixed(1)
    line(`settled in ${seconds} s: change=${view.state} summary=${JSON.stringify(view.summary)} run.message=${JSON.stringify(view.run.message)} files=${JSON.stringify(view.run.files)}`)

    const log = await get(`/agent/run?id=${runId}`)
    const stepsSeen = log.body.run?.steps ?? []
    const resolvedItself = facts.settledBeforeRun || facts.sawResolveCall || stepsSeen.some((step) => /resolve_change|designlayer-run|Report the result to DesignLayer/i.test(step.title)) || /resolved chg-/.test(log.body.run?.text ?? "")
    line(`GET /agent/run → ${log.status}, ${stepsSeen.length} steps: ${stepsSeen.map((step) => `${step.kind}:${step.title}`).join(" | ").slice(0, 600)}`)
    line(`agent text tail: ${JSON.stringify((log.body.run?.text ?? "").slice(-300))}`)
    line(`agent called resolve_change itself: ${resolvedItself ? "yes" : "no (the run settled it)"}`)
    if (JSON.stringify(log.body).includes(tmp)) failures.push("the log carries an absolute path")

    const changed = fs.readFileSync(path.join(project, FILE), "utf8")
    if (view.state !== "done") failures.push(`the change is ${view.state}, not done`)
    if (changed === ORIGINAL) failures.push("the file did not change")
    if (ask && facts.askedFor.length === 0) failures.push("no permission request arrived under --ask")
    if (facts.bareActivity.length) failures.push(`the activity showed a bare tool name: ${[...new Set(facts.bareActivity)].join(", ")}`)
    const emptySteps = stepsSeen.filter((step) => !String(step.title ?? "").trim()).length
    if (emptySteps) failures.push(`${emptySteps} log steps have no words`)
    if (view.run.undo === "ready") {
      const undone = await post("/agent/run/undo", { id: runId, partial: false })
      line(`POST /agent/run/undo → ${JSON.stringify(undone.body)}`)
      const bytes = fs.readFileSync(path.join(project, FILE))
      const back = bytes.equals(Buffer.from(ORIGINAL))
      line(`byte check: ${FILE} is ${back ? "back to the original" : "NOT back"}`)
      if (!undone.body.ok || !back) failures.push("undo did not put the file back")
      const after = (await get(`/changes?ids=${changeId}`)).body.changes[0]
      if (after.run.undo !== "done") failures.push(`undo is ${after.run.undo} after the undo`)
    } else {
      failures.push(`undo is ${view.run.undo} (${view.run.undoReason ?? ""})`)
    }
  } catch (error) {
    failures.push(error.message)
  } finally {
    child.kill("SIGTERM")
    await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once("exit", resolve)))
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  if (facts.askedFor.length) line(`permission requests: ${facts.askedFor.join("; ")}`)
  console.log(failures.length ? `FAIL ${failures.join("; ")}` : "PASS")
  process.exitCode = failures.length ? 1 : 0
}

if (process.argv.includes("--owner")) await owner()
else await driver()
