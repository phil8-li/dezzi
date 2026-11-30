#!/usr/bin/env node
/**
 * Round-trip bench: how long a DesignLayer send takes to become code, and
 * whether the code is what was asked, on each route a send can take to a
 * coding agent.
 *
 *   node tools/roundtrip-bench.mjs --project <repo> --notes <notes.json> --out <dir> --dry-run
 *   node tools/roundtrip-bench.mjs --project <repo> --notes <notes.json> --out <dir> --routes A,B,C
 *   node tools/roundtrip-bench.mjs --project <repo> --notes <notes.json> --out <dir> --build-only
 *   node tools/roundtrip-bench.mjs --out <dir> --routes env --plist <LaunchAgent.plist>
 *
 * ## What it measures
 *
 * Per note and route: seconds from the send to the first change of a file in
 * the project copy (a recursive file watch), seconds to the end of the agent's
 * turn, the files the turn changed (each note's diff is saved and committed in
 * the copy, so the next note starts clean), the model the route ran, every ACP
 * permission request with its tool kind, and whether the agent called
 * `resolve_change`, with its summary. Judging the diffs is left to a person.
 *
 * Routes:
 *   A       the wait call: one headless `cloudcode run` given the loop prompt
 *           from docs/agent-handoff.md, parked in `wait_for_change`. Time:
 *           push -> `resolve_change`.
 *   B       `cloudcode session send` into one idle session (needs the cron
 *           daemon running). Time: send -> the session's turn ends.
 *   C       `cloudcode acp`, one warm session; `--cold N` adds N cold turns
 *           (new process, new session) on a copy of their own.
 *   C-cold  only those cold turns: the first `--cold N` notes, each in a new
 *           `cloudcode acp` process and session, on one fresh copy.
 *   C-fast  route C on `--fast-model`.
 *   D       `jetski acp`, one warm session, the first `--d-notes` notes.
 *   env     one trivial ACP turn of `cloudcode acp` and `jetski acp` under
 *           exactly the EnvironmentVariables of the LaunchAgent at `--plist`
 *           (`--env-agents` names other binaries, by name or absolute path).
 *
 * ## Notes file
 *
 *   { "page": "/#/route", "appUrl": "http://localhost:3000", "viewport": [1512, 910],
 *     "notes": [
 *       { "id": "T1", "kind": "typed", "brief": "<a one-item DesignLayer brief>" },
 *       { "id": "E1", "kind": "edit", "edit": { "property": "padding-bottom", "from": "8px", "to": "16px" },
 *         "dom": [ { "tag": "div", "class": "mx-auto" }, ...,
 *                  { "tag": "div", "class": "px-5 pt-1 pb-2", "component": "CardShell", "text": "" } ] } ] }
 *
 * An edit's brief is written by DesignLayer's own builder (src/annotations,
 * bundled with esbuild as test/annotation-cases.mjs does) under the config
 * DesignLayer resolves for the project copy, around a JSDOM element built from
 * `dom` (outermost first, the edited element last). `--build-only` writes the
 * built briefs to `<out>/notes-built.json` and stops.
 *
 * `--sharper` adds what the real editor adds since it learned where an element
 * is written: it asks the source locator (server/source-locate.mjs) about the
 * edited element, against the copy the briefs are for, and writes the answer
 * onto the edit's target the way annotations/locate.ts does. The JSDOM page has
 * no React fiber, so the locator gets the component stack the notes file
 * records (every component above the element, which includes its owner)
 * instead of the owner chain the live page reads; the answer's owner is the
 * component whose body writes the match. Each note's `locate` answer is kept
 * in notes-built.json.
 *
 * ## What it starts
 *
 * One clone per route under `--bench-root` (`git clone --local` of the
 * project's HEAD, its `origin` removed before any agent runs, `node_modules`
 * as an APFS clone), skipped for a route whose folder already exists under
 * `--copies`. One DesignLayer MCP endpoint per route (server/mcp.mjs on a
 * queue of its own, free port, this process's HOME moved to a temp folder),
 * written into that copy's own cloudcode.jsonc under the server name
 * `MCP_NAME`, never `designlayer`: an agent with a global `designlayer` entry
 * (JetSki has one) let its own entry win over the client's and reached the
 * designer's live editor. The agent processes above.
 * Every prompt and brief starts with SAFETY_LINE.
 *
 * ## What it never touches
 *
 * The project folder itself (read by `git clone` only), any global agent
 * config (no `cloudcode mcp add`, no `jetski mcp add`), and any process it did
 * not start. It stops what it started on exit. It does not delete the
 * CloudCode sessions it made: it prints their ids, and `--cleanup` deletes
 * the ones whose directory is under `--bench-root`.
 *
 * Limits: `--max-turns` (default 45) real turns across all routes, a turn is
 * killed after `--turn-timeout` seconds (default 480) and recorded as
 * `timeout`, and no turn starts after `--budget-minutes` (default 100). A
 * route whose first note fails stops there (its smoke test).
 */

import { spawn, execFileSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export const SAFETY_LINE =
  "This is a disposable copy of the project for a timing test. Edit source files only. Do not start, stop or kill any process or server, do not open a browser, do not run a build or dev server, do not push, deploy or publish, and do not touch any folder outside this one."

/** docs/agent-handoff.md, "Prompt for the agent", verbatim. */
const LOOP_PROMPT = `Connect to the designlayer MCP server and work its loop until I say stop:
1. Call wait_for_change. If it returns {timeout: true}, call it again.
2. Work in the change's projectRoot folder; its files are relative to it.
   For each change with startNewSession: true, open a new chat session there and
   send its sessionPrompt verbatim as the first message. Otherwise read its brief
   and the files it names, then edit the source.
3. Call resolve_change with the id, resolution "applied" or "rejected", and a
   one-sentence summary.
4. Go back to step 1.`

/** The footer server/mcp.mjs `sessionPromptFor` puts under a brief, so a session can resolve it. */
function resolveFooter(id) {
  return (
    `\n\n---\nThis is DesignLayer change ${id}. When the work is done, call the ` +
    `DesignLayer MCP tool resolve_change with id "${id}", resolution "applied" (or "rejected" with ` +
    "the reason), and a one- or two-sentence summary of what you did."
  )
}

/** The lead a panel's chat send puts above a brief (docs/agent-handoff.md "Where a send goes"). */
const CHAT_LEAD = "Make these changes from DesignLayer:"

/** The bench's MCP server name; see "What it starts". */
const MCP_NAME = "dl-bench"

const IGNORED_DIRS = new Set(["node_modules", ".git", ".local", ".cloudcode", ".playwright-mcp", "dist", "test-results"])

// ── Arguments ──────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = {
    project: null,
    notes: null,
    out: null,
    routes: ["A", "B", "C"],
    turnTimeout: 480,
    budgetMinutes: 100,
    maxTurns: 45,
    cold: 3,
    dNotes: 3,
    fastModel: "routed/gemini-4-hydrogen-fast/low",
    fastKinds: ["edit"],
    benchRoot: path.join(os.homedir(), ".cache", "designlayer-bench"),
    copies: null,
    plist: null,
    envAgents: ["cloudcode", "jetski"],
    only: null,
    dryRun: false,
    buildOnly: false,
    cleanup: false,
    sharper: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = () => argv[++i]
    if (flag === "--project") args.project = path.resolve(value())
    else if (flag === "--notes") args.notes = path.resolve(value())
    else if (flag === "--out") args.out = path.resolve(value())
    else if (flag === "--routes") args.routes = value().split(",").map((s) => s.trim()).filter(Boolean)
    else if (flag === "--turn-timeout") args.turnTimeout = Number(value())
    else if (flag === "--budget-minutes") args.budgetMinutes = Number(value())
    else if (flag === "--max-turns") args.maxTurns = Number(value())
    else if (flag === "--cold") args.cold = Number(value())
    else if (flag === "--d-notes") args.dNotes = Number(value())
    else if (flag === "--fast-model") args.fastModel = value()
    else if (flag === "--bench-root") args.benchRoot = path.resolve(value())
    else if (flag === "--copies") args.copies = path.resolve(value())
    else if (flag === "--plist") args.plist = path.resolve(value())
    else if (flag === "--only") args.only = value().split(",")
    else if (flag === "--env-agents") args.envAgents = value().split(",")
    else if (flag === "--dry-run") args.dryRun = true
    else if (flag === "--build-only") args.buildOnly = true
    else if (flag === "--cleanup") args.cleanup = true
    else if (flag === "--sharper") args.sharper = true
    else if (flag === "--help" || flag === "-h") {
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0])
      process.exit(0)
    } else throw new Error(`unknown flag ${flag}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const REAL_ENV = { ...process.env }
// A child CloudCode would file its session under the one that ran this tool.
delete REAL_ENV.CLOUDCODE_SESSION
const REAL_HOME = os.homedir()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const secs = (from, to = Date.now()) => Math.round((to - from) / 100) / 10
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts)

// ── Notes and briefs ───────────────────────────────────────────────────────

async function buildBriefs(notesFile, copyRoot) {
  const spec = JSON.parse(fs.readFileSync(notesFile, "utf8"))
  const edits = spec.notes.filter((note) => note.kind === "edit")
  const built = []
  let builder = null
  if (edits.length) builder = await loadBuilder(spec, copyRoot)
  for (const note of spec.notes) {
    if (note.kind === "edit") built.push({ ...note, ...(await builder(note)) })
    else built.push({ ...note })
  }
  return { spec, notes: built }
}

/** DesignLayer's brief builder in a JSDOM page, under the config it resolves for `copyRoot`. */
async function loadBuilder(spec, copyRoot) {
  const { JSDOM } = await import("jsdom")
  const page = spec.page || "/"
  const appUrl = spec.appUrl || "http://localhost:3000"
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: new URL(page, appUrl).href })
  const { window } = dom
  for (const key of [
    "window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement", "Event", "CustomEvent",
    "MouseEvent", "FocusEvent", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
    "localStorage",
  ]) {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
  }
  if (Array.isArray(spec.viewport)) {
    Object.defineProperty(window, "innerWidth", { value: spec.viewport[0], configurable: true })
    Object.defineProperty(window, "innerHeight", { value: spec.viewport[1], configurable: true })
  }

  const { loadConfig } = await import(pathToFileURL(path.join(PACKAGE, "config.mjs")).href)
  const config = await loadConfig({ cwd: copyRoot })
  const injected = {
    apiBase: config.apiPrefix,
    tailwind: config.tailwind,
    host: config.host,
    designSystem: config.designSystem.catalog,
    app: { url: appUrl, name: spec.appName || path.basename(args.project || copyRoot), givenName: null },
  }
  window.__DESIGNLAYER_CONFIG__ = injected
  globalThis.__DESIGNLAYER_CONFIG__ = injected
  const components = new Map()
  window.__DESIGNLAYER_BRIDGE__ = { elementInfo: (element) => components.get(element) ?? null }

  const { build } = await import("esbuild")
  const bundled = await build({
    stdin: {
      contents: `
        export { resetAnnotationsForTest } from "./src/annotations/store"
        export { recordEdit, resetJournalForTest } from "./src/annotations/journal"
        export { buildAnnotationBrief } from "./src/annotations/output"
        export { applySourceAnswer } from "./src/annotations/locate"
      `,
      resolveDir: PACKAGE,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    logLevel: "silent",
  })
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "roundtrip-bench-")), "briefs.mjs")
  fs.writeFileSync(file, bundled.outputFiles[0].text)
  const ui = await import(pathToFileURL(file).href)
  let locator = null
  if (args.sharper) {
    const { createSourceLocator } = await import(pathToFileURL(path.join(PACKAGE, "server", "source-locate.mjs")).href)
    locator = createSourceLocator(config)
  }

  return async (note) => {
    ui.resetAnnotationsForTest()
    ui.resetJournalForTest()
    window.localStorage.clear()
    window.document.body.innerHTML = ""
    components.clear()
    let parent = window.document.body
    let element = null
    for (const node of note.dom) {
      element = window.document.createElement(node.tag)
      if (node.class) element.setAttribute("class", node.class)
      if (node.id) element.id = node.id
      if (node.text) element.textContent = node.text
      if (node.component) {
        components.set(element, {
          componentName: node.component,
          stack: (node.stack || []).map((componentName) => ({ componentName })),
        })
      }
      parent.appendChild(element)
      parent = element
    }
    const record = ui.recordEdit({ ...note.edit, element })
    let locate = null
    if (locator && record?.target) {
      const last = note.dom[note.dom.length - 1]
      const parent = note.dom[note.dom.length - 2]
      const words = (value) => (value || "").split(/\s+/).filter(Boolean)
      const isText = note.edit.property === "text"
      const startedAt = Date.now()
      locate = await locator.locate({
        tagName: last.tag,
        classes: words(last.class),
        id: last.id ?? null,
        text: isText ? note.edit.from : last.text || "",
        parentTagName: parent?.tag ?? null,
        parentClasses: words(parent?.class),
        // Innermost first, as the page would send it.
        components: [last.component, ...[...(last.stack || [])].reverse()].filter(Boolean),
        wantText: isText,
      })
      locate.ms = Date.now() - startedAt
      ui.applySourceAnswer(record.target, locate)
    }
    const files = record?.target?.filePath ? [record.target.filePath] : []
    return { brief: ui.buildAnnotationBrief(), files, ...(locate ? { locate } : {}) }
  }
}

// ── Project copies ─────────────────────────────────────────────────────────

const git = (cwd, ...rest) => execFileSync("git", ["-C", cwd, ...rest], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
const gitCommit = (cwd, message) =>
  git(cwd, "-c", "user.name=roundtrip-bench", "-c", "user.email=bench@localhost", "-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", message)

function ensureCopy(root, name) {
  const copy = path.join(root, name)
  if (fs.existsSync(path.join(copy, ".git"))) {
    if (git(copy, "remote").trim()) throw new Error(`${copy} still has a remote; remove it before running agents`)
    return copy
  }
  if (!args.project) throw new Error(`no copy at ${copy} and no --project to make one`)
  log(`copy ${name}: cloning`)
  execFileSync("git", ["clone", "-q", "--local", args.project, copy])
  git(copy, "remote", "remove", "origin")
  const modules = path.join(args.project, "node_modules")
  if (fs.existsSync(modules)) execFileSync("cp", ["-cR", modules, path.join(copy, "node_modules")])
  return copy
}

/** The endpoint goes into the copy's own CloudCode config, committed so it is not part of any note's diff. */
function writeMcpEntry(copy, port) {
  const file = path.join(copy, "cloudcode.jsonc")
  const entry = `"mcp": { "${MCP_NAME}": { "type": "remote", "url": "http://127.0.0.1:${port}/mcp", "enabled": true } }`
  let text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}\n"
  text = text.replace(/,?\s*"mcp": \{ "(?:designlayer|dl-bench)": \{[^\n]*\} \}/, "")
  const end = text.lastIndexOf("}")
  const before = text.slice(0, end).trimEnd()
  const comma = /[{,]$/.test(before) ? "" : ","
  fs.writeFileSync(file, `${before}${comma}\n  ${entry}\n}\n`)
  git(copy, "add", "cloudcode.jsonc")
  gitCommit(copy, "bench: designlayer MCP endpoint")
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
    server.on("error", reject)
  })
}

/** First write under `root` outside generated folders, after `since`. */
function watchFirstChange(root) {
  const state = { at: null, file: null }
  const watcher = fs.watch(root, { recursive: true }, (_event, name) => {
    if (state.at || !name) return
    const top = name.split(path.sep)[0]
    if (IGNORED_DIRS.has(top) || name.includes(`${path.sep}node_modules${path.sep}`)) return
    state.at = Date.now()
    state.file = name
  })
  return { state, close: () => watcher.close() }
}

function settleNote(copy, outDir, label) {
  const status = git(copy, "status", "--porcelain").trim()
  const files = status ? status.split("\n").map((line) => line.slice(3)) : []
  git(copy, "add", "-A")
  const diff = git(copy, "diff", "--cached")
  const diffFile = path.join(outDir, "diffs", `${label}.diff`)
  fs.mkdirSync(path.dirname(diffFile), { recursive: true })
  fs.writeFileSync(diffFile, diff)
  gitCommit(copy, `bench: ${label}`)
  return { files, diffFile }
}

// ── Limits ─────────────────────────────────────────────────────────────────

const started = Date.now()
let turnsUsed = 0
function takeTurn(label) {
  if (turnsUsed >= args.maxTurns) return `turn limit (${args.maxTurns}) reached before ${label}`
  if (Date.now() - started > args.budgetMinutes * 60_000) return `time budget (${args.budgetMinutes} min) spent before ${label}`
  turnsUsed += 1
  return null
}

const children = new Set()
function track(child) {
  children.add(child)
  child.on("exit", () => children.delete(child))
  return child
}
function stopAll() {
  for (const child of children) {
    try { child.kill("SIGTERM") } catch {}
  }
}
process.on("SIGINT", () => { stopAll(); process.exit(130) })
process.on("exit", stopAll)

// ── DesignLayer endpoint ───────────────────────────────────────────────────

async function openQueue() {
  const { createHandoffQueue } = await import(pathToFileURL(path.join(PACKAGE, "server", "handoff.mjs")).href)
  const { openEndpoint, closeEndpoint } = await import(pathToFileURL(path.join(PACKAGE, "server", "mcp.mjs")).href)
  const { isLocalRequest } = await import(pathToFileURL(path.join(PACKAGE, "server", "routes.mjs")).href)
  const queue = createHandoffQueue()
  const port = await freePort()
  const server = await openEndpoint({ queue, isLocalRequest, port })
  return { queue, port, close: () => closeEndpoint(server, queue, 200) }
}

function pushChange(queue, copy, spec, brief, files = []) {
  return queue.push({
    origin: "prompts",
    prompt: "1 note from DesignLayer",
    brief,
    url: new URL(spec.page || "/", spec.appUrl || "http://localhost:3000").href,
    framework: "react",
    files,
    projectRoot: copy,
    app: path.basename(copy),
  })
}

// ── CloudCode CLI helpers ──────────────────────────────────────────────────

/**
 * A child process to its end, without blocking: the routes run side by side in
 * this one process, and a synchronous call would stall every other route's
 * clock and file watch while it ran.
 */
function runAsync(command, argv, { input = null, timeoutMs = 120_000, cwd = undefined } = {}) {
  return new Promise((resolve) => {
    const child = track(spawn(command, argv, { cwd, env: REAL_ENV, stdio: [input == null ? "ignore" : "pipe", "pipe", "pipe"] }))
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (data) => { stdout += data })
    child.stderr.on("data", (data) => { stderr += data })
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs)
    child.on("exit", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
    if (input != null) child.stdin.end(input)
  })
}

async function cloudcodeExport(id) {
  const { code, stdout } = await runAsync("cloudcode", ["export", id], { timeoutMs: 30_000 })
  if (code !== 0) return null
  try { return JSON.parse(stdout) } catch { return null }
}

function modelsOf(exported) {
  const seen = new Set()
  for (const message of exported?.messages ?? []) {
    const info = message.info || {}
    if (info.role === "assistant" && info.modelID) seen.add(`${info.providerID}/${info.modelID}`)
  }
  return [...seen]
}

/** A turn ended when the newest message is a finished assistant message that does not wait on tools. */
function turnEnded(exported, afterCount) {
  const messages = exported?.messages ?? []
  if (messages.length <= afterCount) return false
  const last = messages[messages.length - 1].info || {}
  return last.role === "assistant" && Boolean(last.time?.completed) && Boolean(last.finish) && last.finish !== "tool-calls"
}

// ── ACP client ─────────────────────────────────────────────────────────────

class AcpClient {
  constructor(command, argv, { cwd, env, route, permissions }) {
    this.route = route
    this.permissions = permissions
    this.pending = new Map()
    this.nextId = 1
    this.updates = {}
    this.text = ""
    this.stderr = ""
    this.child = track(spawn(command, argv, { cwd, env, stdio: ["pipe", "pipe", "pipe"] }))
    let buffer = ""
    this.child.stderr.on("data", (data) => { this.stderr = (this.stderr + data).slice(-4000) })
    this.child.stdout.on("data", (data) => {
      buffer += data
      let index
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line) this.onLine(line)
      }
    })
    this.exited = new Promise((resolve) => this.child.on("exit", (code) => resolve(code)))
  }

  onLine(line) {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message.id !== undefined && !message.method && this.pending.has(message.id)) {
      this.pending.get(message.id)(message)
      this.pending.delete(message.id)
      return
    }
    if (message.method === "session/update") {
      const update = message.params?.update || {}
      const kind = update.sessionUpdate || "unknown"
      this.updates[kind] = (this.updates[kind] || 0) + 1
      if (kind === "agent_message_chunk") this.text += update.content?.text || ""
      // What the agent's own MCP calls returned, so a resolve that never reached
      // the queue can be told from one the agent never made.
      if ((kind === "tool_call" || kind === "tool_call_update") && /designlayer|resolve_change|wait_for_change|get_change/i.test(JSON.stringify(update).slice(0, 4000))) {
        this.mcpCalls = this.mcpCalls || []
        this.mcpCalls.push({ note: this.note ?? null, kind, status: update.status ?? null, title: update.title ?? null, detail: JSON.stringify(update.rawOutput ?? update.content ?? update.rawInput ?? null).slice(0, 600) })
      }
      return
    }
    if (message.method && message.id !== undefined) {
      if (message.method === "session/request_permission") {
        const options = message.params?.options || []
        const allow = options.find((o) => o.kind === "allow_once") || options.find((o) => /^allow/.test(o.kind)) || options[0]
        this.permissions.push({
          route: this.route,
          note: this.note ?? null,
          kind: message.params?.toolCall?.kind ?? null,
          title: String(message.params?.toolCall?.title ?? "").slice(0, 120),
          answered: allow?.kind ?? null,
        })
        this.send({ jsonrpc: "2.0", id: message.id, result: { outcome: allow ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" } } })
      } else {
        this.send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported by roundtrip-bench" } })
      }
    }
  }

  send(message) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  call(method, params, timeoutMs = 120_000) {
    const id = this.nextId++
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ error: { code: "timeout", message: `${method} timed out` } })
      }, timeoutMs)
      this.pending.set(id, (message) => { clearTimeout(timer); resolve(message) })
      this.send({ jsonrpc: "2.0", id, method, params })
    })
  }

  async open(cwd, mcpServers) {
    const init = await this.call("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "roundtrip-bench", version: "0.1.0" },
    })
    if (init.error) throw new Error(`initialize: ${JSON.stringify(init.error).slice(0, 300)} ${this.stderr.slice(-300)}`)
    this.agentInfo = init.result?.agentInfo ?? null
    let session = await this.call("session/new", { cwd, mcpServers })
    if (session.error && mcpServers.length) {
      this.mcpRefused = JSON.stringify(session.error).slice(0, 300)
      session = await this.call("session/new", { cwd, mcpServers: [] })
    }
    if (session.error) throw new Error(`session/new: ${JSON.stringify(session.error).slice(0, 300)}`)
    this.sessionId = session.result.sessionId
    this.sessionResult = session.result
    return session.result
  }

  model() {
    const option = (this.sessionResult?.configOptions || []).find((o) => o.id === "model" || o.category === "model")
    return this.currentModel || option?.currentValue || this.sessionResult?.models?.currentModelId || null
  }

  async setModel(value) {
    const option = (this.sessionResult?.configOptions || []).find((o) => o.id === "model" || o.category === "model")
    if (option) {
      const reply = await this.call("session/set_config_option", { sessionId: this.sessionId, configId: option.id, value })
      if (!reply.error) {
        const updated = (reply.result?.configOptions || []).find((o) => o.id === option.id)
        this.currentModel = updated?.currentValue || value
        return { ok: true, via: "session/set_config_option" }
      }
    }
    const reply = await this.call("session/set_model", { sessionId: this.sessionId, modelId: value })
    if (!reply.error) {
      this.currentModel = value
      return { ok: true, via: "session/set_model" }
    }
    return { ok: false, error: JSON.stringify(reply.error).slice(0, 300) }
  }

  async prompt(text, timeoutMs) {
    this.text = ""
    const reply = await this.call("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text }] }, timeoutMs)
    if (reply.error?.code === "timeout") {
      this.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.sessionId } })
      return { status: "timeout" }
    }
    if (reply.error) return { status: "error", error: JSON.stringify(reply.error).slice(0, 300) }
    return { status: "ok", stopReason: reply.result?.stopReason ?? null }
  }

  async close() {
    try { this.child.stdin.end() } catch {}
    try { this.child.kill("SIGTERM") } catch {}
    await Promise.race([this.exited, sleep(3000)])
    try { this.child.kill("SIGKILL") } catch {}
  }
}

// ── Routes ─────────────────────────────────────────────────────────────────

const results = []
const permissions = []
const failures = []
const sessionsMade = []

function record(entry) {
  results.push(entry)
  log(`${entry.route} ${entry.note} ${entry.status}: first change ${entry.secondsToFirstChange ?? "-"}s, end ${entry.secondsToEnd ?? "-"}s, files ${entry.filesChanged?.length ?? 0}, resolution ${entry.resolution ?? "none"}`)
  return entry
}

function resolutionOf(queue, change) {
  const entry = change ? queue.get(change.id) : null
  return { resolution: entry?.status === "pending" ? null : entry?.resolution ?? null, summary: entry?.summary ?? null }
}

/** One ACP route: warm session over `notes`. */
async function runAcpRoute({ route, command, argv, copy, notes, spec, model, out, coldCopy = null }) {
  const endpoint = await openQueue()
  writeMcpEntry(copy, endpoint.port)
  const mcpServers = [{ type: "http", name: MCP_NAME, url: `http://127.0.0.1:${endpoint.port}/mcp`, headers: [] }]
  let client = null
  try {
    const bootAt = Date.now()
    client = new AcpClient(command, argv, { cwd: copy, env: REAL_ENV, route, permissions })
    await client.open(copy, mcpServers)
    if (client.sessionId && command === "cloudcode") sessionsMade.push({ route, id: client.sessionId, directory: copy })
    let modelSet = null
    if (model) modelSet = await client.setModel(model)
    const bootSeconds = secs(bootAt)
    log(`${route}: session ${client.sessionId} model ${client.model()} (boot ${bootSeconds}s)${client.mcpRefused ? ` MCP refused: ${client.mcpRefused}` : ""}`)
    for (const [index, note] of notes.entries()) {
      const refusal = takeTurn(`${route} ${note.id}`)
      if (refusal) { failures.push({ route, note: note.id, reason: refusal }); break }
      const entry = await acpTurn({ route, client, copy, note, spec, endpoint, out, bootSeconds: index === 0 ? bootSeconds : null, modelSet, mcpRefused: client.mcpRefused ?? null })
      if (index === 0 && entry.status !== "ok") {
        failures.push({ route, note: note.id, reason: `smoke failed: ${entry.status} ${entry.error ?? ""}`.trim() })
        break
      }
    }
  } catch (error) {
    failures.push({ route, reason: String(error.message || error).slice(0, 500) })
    log(`${route}: ${error.message}`)
  } finally {
    if (client) await client.close()
  }

  if (coldCopy && args.cold > 0) {
    writeMcpEntry(coldCopy, endpoint.port)
    for (const note of notes.slice(0, args.cold)) {
      const refusal = takeTurn(`${route}-cold ${note.id}`)
      if (refusal) { failures.push({ route: `${route}-cold`, note: note.id, reason: refusal }); break }
      const coldAt = Date.now()
      const cold = new AcpClient(command, argv, { cwd: coldCopy, env: REAL_ENV, route: `${route}-cold`, permissions })
      try {
        await cold.open(coldCopy, mcpServers)
        if (command === "cloudcode") sessionsMade.push({ route: `${route}-cold`, id: cold.sessionId, directory: coldCopy })
        await acpTurn({ route: `${route}-cold`, client: cold, copy: coldCopy, note, spec, endpoint, out, coldAt })
      } catch (error) {
        failures.push({ route: `${route}-cold`, note: note.id, reason: String(error.message || error).slice(0, 500) })
      } finally {
        await cold.close()
      }
    }
  }
  await endpoint.close()
}

/** Route C-cold: each note in a new `cloudcode acp` process and session, on one copy. */
async function runColdRoute({ copy, notes, spec, out }) {
  const route = "C-cold"
  const endpoint = await openQueue()
  writeMcpEntry(copy, endpoint.port)
  const mcpServers = [{ type: "http", name: MCP_NAME, url: `http://127.0.0.1:${endpoint.port}/mcp`, headers: [] }]
  for (const note of notes.slice(0, args.cold)) {
    const refusal = takeTurn(`${route} ${note.id}`)
    if (refusal) { failures.push({ route, note: note.id, reason: refusal }); break }
    const coldAt = Date.now()
    const cold = new AcpClient("cloudcode", ["acp"], { cwd: copy, env: REAL_ENV, route, permissions })
    try {
      await cold.open(copy, mcpServers)
      sessionsMade.push({ route, id: cold.sessionId, directory: copy })
      const entry = await acpTurn({ route, client: cold, copy, note, spec, endpoint, out, coldAt })
      log(`${route} ${note.id}: ${entry.status} first change ${entry.secondsToFirstChange}s end ${entry.secondsToEnd}s`)
    } catch (error) {
      failures.push({ route, note: note.id, reason: String(error.message || error).slice(0, 500) })
    } finally {
      await cold.close()
    }
  }
  await endpoint.close()
}

async function acpTurn({ route, client, copy, note, spec, endpoint, out, bootSeconds = null, coldAt = null, modelSet = null, mcpRefused = null }) {
  const change = pushChange(endpoint.queue, copy, spec, `${SAFETY_LINE}\n\n${note.brief}`, note.files ?? [])
  const text = `${SAFETY_LINE}\n\n${CHAT_LEAD}\n\n${note.brief}${resolveFooter(change.id)}`
  client.note = note.id
  const permissionsBefore = permissions.length
  const watch = watchFirstChange(copy)
  const sentAt = Date.now()
  const turn = await client.prompt(text, args.turnTimeout * 1000)
  const endAt = Date.now()
  await sleep(1500)
  watch.close()
  const settled = settleNote(copy, out, `${route}-${note.id}`)
  const origin = coldAt ?? sentAt
  return record({
    route,
    note: note.id,
    kind: note.kind,
    model: client.model(),
    agent: client.agentInfo ? `${client.agentInfo.name} ${client.agentInfo.version}` : null,
    modelSet,
    mcpRefused,
    cold: Boolean(coldAt),
    status: turn.status,
    stopReason: turn.stopReason ?? null,
    error: turn.error ?? null,
    secondsToFirstChange: watch.state.at ? secs(origin, watch.state.at) : null,
    firstChangeFile: watch.state.file,
    secondsToEnd: secs(origin, endAt),
    secondsPromptOnly: coldAt ? secs(sentAt, endAt) : null,
    bootSeconds: coldAt ? secs(coldAt, sentAt) : bootSeconds,
    filesChanged: settled.files,
    diffFile: settled.diffFile,
    ...resolutionOf(endpoint.queue, change),
    changeId: change.id,
    permissionRequests: permissions.length - permissionsBefore,
    mcpCalls: (client.mcpCalls || []).filter((call) => call.note === note.id),
    reply: client.text.slice(0, 600),
    safetyLine: true,
  })
}

/** Route A: one headless CloudCode run parked in wait_for_change. */
async function runWaitRoute({ copy, notes, spec, out }) {
  const route = "A"
  const endpoint = await openQueue()
  writeMcpEntry(copy, endpoint.port)
  let run = null
  let restarts = 0
  const startRun = () => {
    const refusal = takeTurn("A run start")
    if (refusal) throw new Error(refusal)
    const raw = fs.createWriteStream(path.join(out, `A-run-${restarts}.jsonl`))
    const child = track(spawn("cloudcode", [
      "run", "--dir", copy, "--format", "json", "--title", `roundtrip-bench A ${restarts}`, "--parent=",
      "--dangerously-skip-permissions", `${SAFETY_LINE}\n\n${LOOP_PROMPT.replace("the designlayer MCP server", `the ${MCP_NAME} MCP server`)}`,
    ], { cwd: copy, env: REAL_ENV, stdio: ["ignore", "pipe", "pipe"] }))
    const state = { child, sessionId: null, exited: false, startedAt: Date.now() }
    let buffer = ""
    child.stdout.on("data", (data) => {
      raw.write(data)
      buffer += data
      let index
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        const id = /"sessionID":"(ses_[^"]+)"/.exec(line)?.[1]
        if (id && !state.sessionId) {
          state.sessionId = id
          sessionsMade.push({ route, id, directory: copy })
        }
      }
    })
    child.stderr.on("data", (data) => raw.write(data))
    child.on("exit", (code) => { state.exited = true; state.code = code; raw.end() })
    return state
  }
  const waitParked = async (limitMs) => {
    const until = Date.now() + limitMs
    while (Date.now() < until && !run.exited) {
      if (endpoint.queue.snapshot().waiting > 0) return true
      await sleep(200)
    }
    return false
  }
  try {
    run = startRun()
    const parkedAt = Date.now()
    const parked = await waitParked(180_000)
    log(`A: ${parked ? "parked" : "NOT parked"} after ${secs(run.startedAt)}s, session ${run.sessionId}`)
    if (!parked) throw new Error(`the agent did not call wait_for_change within 180 s (exited: ${run.exited}, code ${run.code ?? "-"})`)
    const bootSeconds = secs(run.startedAt, parkedAt + (Date.now() - parkedAt))
    for (const [index, note] of notes.entries()) {
      if (run.exited || !(await waitParked(90_000))) {
        if (restarts >= 2) { failures.push({ route, note: note.id, reason: "agent left the loop; restart limit reached" }); break }
        failures.push({ route, note: note.id, reason: `agent was not parked before ${note.id} (exited: ${run.exited}); restarted` })
        try { run.child.kill("SIGTERM") } catch {}
        restarts += 1
        run = startRun()
        if (!(await waitParked(180_000))) { failures.push({ route, note: note.id, reason: "restart did not park" }); break }
      }
      const refusal = takeTurn(`A ${note.id}`)
      if (refusal) { failures.push({ route, note: note.id, reason: refusal }); break }
      const watch = watchFirstChange(copy)
      const sentAt = Date.now()
      const change = pushChange(endpoint.queue, copy, spec, `${SAFETY_LINE}\n\n${note.brief}`, note.files ?? [])
      let status = "timeout"
      while (Date.now() - sentAt < args.turnTimeout * 1000) {
        if (endpoint.queue.get(change.id)?.status !== "pending") { status = "ok"; break }
        if (run.exited) { status = "agent-exited"; break }
        await sleep(200)
      }
      const endAt = Date.now()
      await sleep(1500)
      watch.close()
      const settled = settleNote(copy, out, `${route}-${note.id}`)
      const entry = record({
        route, note: note.id, kind: note.kind, model: null, cold: false, status,
        secondsToFirstChange: watch.state.at ? secs(sentAt, watch.state.at) : null,
        firstChangeFile: watch.state.file,
        secondsToEnd: secs(sentAt, endAt),
        bootSeconds: index === 0 ? bootSeconds : null,
        filesChanged: settled.files, diffFile: settled.diffFile,
        ...resolutionOf(endpoint.queue, change), changeId: change.id, sessionId: run.sessionId, safetyLine: true,
      })
      if (status === "timeout") {
        try { run.child.kill("SIGTERM") } catch {}
        run.exited = true
      }
      if (index === 0 && status !== "ok") { failures.push({ route, note: note.id, reason: `smoke failed: ${status}` }); break }
    }
  } catch (error) {
    failures.push({ route, reason: String(error.message || error).slice(0, 500) })
    log(`A: ${error.message}`)
  } finally {
    if (run && !run.exited) { try { run.child.kill("SIGTERM") } catch {} }
    await sleep(1000)
    await endpoint.close()
  }
  const models = new Set()
  for (const made of sessionsMade.filter((s) => s.route === route)) for (const m of modelsOf(await cloudcodeExport(made.id))) models.add(m)
  for (const entry of results.filter((r) => r.route === route)) entry.model = [...models].join(", ") || null
}

/** Route B: `cloudcode session send` into one idle session. */
async function runSendRoute({ copy, notes, spec, out }) {
  const route = "B"
  const endpoint = await openQueue()
  writeMcpEntry(copy, endpoint.port)
  let sessionId = null
  try {
    const daemon = execFileSync("cloudcode", ["daemon", "status"], { encoding: "utf8", env: REAL_ENV })
    if (!/running/.test(daemon)) throw new Error(`cloudcode daemon is not running:\n${daemon}`)
    const refusal = takeTurn("B session create")
    if (refusal) throw new Error(refusal)
    const createdAt = Date.now()
    const { stdout: created } = await runAsync("cloudcode", [
      "run", "--dir", copy, "--format", "json", "--title", "roundtrip-bench B", "--parent=", "--dangerously-skip-permissions",
      `${SAFETY_LINE}\n\nReply with the single word READY. Do not use any tool.`,
    ], { cwd: copy, timeoutMs: 180_000 })
    fs.writeFileSync(path.join(out, "B-create.jsonl"), created)
    sessionId = /"sessionID":"(ses_[^"]+)"/.exec(created)?.[1]
    if (!sessionId) throw new Error(`no session id in cloudcode run output: ${created.slice(0, 300)}`)
    sessionsMade.push({ route, id: sessionId, directory: copy })
    log(`B: session ${sessionId} (create turn ${secs(createdAt)}s)`)
    // `--note` takes the same daemon route without starting a turn, so a daemon
    // that cannot deliver is found before a note is spent on it.
    const probe = await runAsync("cloudcode", ["session", "send", sessionId, "-", "--note", "--from", "designlayer-bench"], { input: "roundtrip-bench: delivery check", timeoutMs: 30_000 })
    if (probe.code !== 0) throw new Error(`cloudcode session send --note failed (exit ${probe.code}): ${`${probe.stdout}${probe.stderr}`.replace(/\x1b\[[0-9;]*m/g, "").trim().slice(0, 500)}`)
    for (const [index, note] of notes.entries()) {
      const turnRefusal = takeTurn(`B ${note.id}`)
      if (turnRefusal) { failures.push({ route, note: note.id, reason: turnRefusal }); break }
      const before = (await cloudcodeExport(sessionId))?.messages?.length ?? 0
      const change = pushChange(endpoint.queue, copy, spec, `${SAFETY_LINE}\n\n${note.brief}`, note.files ?? [])
      const text = `${SAFETY_LINE}\n\n${CHAT_LEAD}\n\n${note.brief}${resolveFooter(change.id)}`
      const watch = watchFirstChange(copy)
      const sentAt = Date.now()
      const sent = await runAsync("cloudcode", ["session", "send", sessionId, "-", "--from", "designlayer-bench"], { input: text, timeoutMs: 60_000 })
      const sendOutput = `${sent.stdout}${sent.stderr}`
      if (sent.code !== 0) {
        watch.close()
        record({ route, note: note.id, kind: note.kind, status: "send-failed", error: sendOutput.slice(0, 500), safetyLine: true })
        if (index === 0) failures.push({ route, note: note.id, reason: `smoke failed: session send: ${sendOutput.slice(0, 300)}` })
        break
      }
      const sendSeconds = secs(sentAt)
      let status = "timeout"
      let exported = null
      while (Date.now() - sentAt < args.turnTimeout * 1000) {
        await sleep(1500)
        exported = await cloudcodeExport(sessionId)
        // The send's own message counts as one; a reply needs at least one more.
        if (turnEnded(exported, before + 1)) { status = "ok"; break }
      }
      const endAt = Date.now()
      await sleep(1500)
      watch.close()
      const settled = settleNote(copy, out, `${route}-${note.id}`)
      const entry = record({
        route, note: note.id, kind: note.kind, model: modelsOf(exported).join(", ") || null, cold: false, status,
        secondsToFirstChange: watch.state.at ? secs(sentAt, watch.state.at) : null,
        firstChangeFile: watch.state.file,
        secondsToEnd: secs(sentAt, endAt), sendCommandSeconds: sendSeconds, sendOutput: sendOutput.trim().slice(0, 300),
        filesChanged: settled.files, diffFile: settled.diffFile,
        ...resolutionOf(endpoint.queue, change), changeId: change.id, sessionId, safetyLine: true,
      })
      if (index === 0 && entry.status !== "ok") { failures.push({ route, note: note.id, reason: `smoke failed: ${entry.status}` }); break }
      if (status === "timeout") { failures.push({ route, note: note.id, reason: "turn did not end in time; the session may still be working, stopped this route" }); break }
    }
  } catch (error) {
    failures.push({ route, reason: String(error.message || error).slice(0, 800) })
    log(`B: ${error.message}`)
  } finally {
    await endpoint.close()
  }
}

/** One trivial ACP turn per agent under exactly a LaunchAgent's EnvironmentVariables. */
async function runEnvRoute({ out }) {
  const plist = args.plist
  if (!plist) { failures.push({ route: "env", reason: "--plist not given" }); return }
  const json = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", plist], { encoding: "utf8" }))
  const vars = json.EnvironmentVariables || {}
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "roundtrip-bench-env-"))
  // A bare name is resolved by the LaunchAgent's own PATH, which is the point
  // of the check; an absolute path tests one binary past that lookup.
  for (const agent of args.envAgents) {
    const refusal = takeTurn(`env ${agent}`)
    if (refusal) { failures.push({ route: "env", note: agent, reason: refusal }); continue }
    const envArgs = ["-i", ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), agent, "acp"]
    const startedAt = Date.now()
    let resolved = null
    try {
      resolved = execFileSync("/usr/bin/env", ["-i", ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), "/bin/sh", "-c", `command -v ${agent}`], { encoding: "utf8" }).trim()
    } catch (error) { resolved = `not found (${error.status})` }
    const client = new AcpClient("/usr/bin/env", envArgs, { cwd: folder, env: {}, route: "env", permissions })
    const entry = { route: "env", note: agent, kind: "trivial", resolvedBinary: resolved, envKeys: Object.keys(vars), safetyLine: true }
    try {
      await client.open(folder, [])
      if (path.basename(agent) === "cloudcode") sessionsMade.push({ route: "env", id: client.sessionId, directory: folder })
      entry.agent = client.agentInfo ? `${client.agentInfo.name} ${client.agentInfo.version}` : null
      entry.model = client.model()
      const promptAt = Date.now()
      const turn = await client.prompt(`${SAFETY_LINE}\n\nReply with the single word READY. Do not use any tool.`, 120_000)
      Object.assign(entry, { status: turn.status, stopReason: turn.stopReason ?? null, error: turn.error ?? null, secondsToEnd: secs(promptAt), secondsWithBoot: secs(startedAt), reply: client.text.slice(0, 200) })
    } catch (error) {
      Object.assign(entry, { status: "error", error: String(error.message || error).slice(0, 500), stderr: client.stderr.slice(-800) })
    } finally {
      await client.close()
    }
    record(entry)
  }
  fs.rmSync(folder, { recursive: true, force: true })
}

// ── Main ───────────────────────────────────────────────────────────────────

function plan(notes) {
  const lines = [
    `project: ${args.project ?? "(none)"}`,
    `copies:  ${args.copies ?? "(new folder under " + args.benchRoot + ")"}`,
    `notes:   ${notes.map((n) => `${n.id}(${n.kind})`).join(" ")}`,
    `routes:  ${args.routes.join(" ")}`,
    `limits:  ${args.maxTurns} turns, ${args.turnTimeout}s per turn, ${args.budgetMinutes} min`,
  ]
  let turns = 0
  for (const route of args.routes) {
    if (route === "A") { lines.push(`  A: cloudcode run (loop prompt) + ${notes.length} pushes`); turns += 1 + notes.length }
    if (route === "B") { lines.push(`  B: cloudcode run (create) + ${notes.length} session sends`); turns += 1 + notes.length }
    if (route === "C") { lines.push(`  C: cloudcode acp warm x${notes.length}, cold x${Math.min(args.cold, notes.length)}`); turns += notes.length + Math.min(args.cold, notes.length) }
    if (route === "C-cold") { const n = Math.min(args.cold, notes.length); lines.push(`  C-cold: cloudcode acp, new process per note x${n}`); turns += n }
    if (route === "C-fast") { const n = notes.filter((x) => args.fastKinds.includes(x.kind)).length; lines.push(`  C-fast: cloudcode acp on ${args.fastModel} x${n}`); turns += n }
    if (route === "D") { lines.push(`  D: jetski acp x${Math.min(args.dNotes, notes.length)}`); turns += Math.min(args.dNotes, notes.length) }
    if (route === "env") { lines.push(`  env: ${args.envAgents.map((a) => `${a} acp`).join(" + ")} under ${args.plist}`); turns += args.envAgents.length }
  }
  lines.push(`planned turns: ${turns} (limit ${args.maxTurns})`)
  return lines.join("\n")
}

async function cleanup() {
  const listed = JSON.parse(execFileSync("cloudcode", ["session", "list", "--all", "--format", "json", "-n", "500"], { encoding: "utf8", env: REAL_ENV }))
  const root = fs.realpathSync(args.benchRoot)
  for (const session of listed) {
    const directory = session.directory || ""
    if (!directory.startsWith(root) && !directory.startsWith(args.benchRoot)) continue
    try {
      execFileSync("cloudcode", ["session", "delete", session.id], { env: REAL_ENV, stdio: "ignore" })
      console.log(`deleted ${session.id} ${directory}`)
    } catch (error) {
      console.log(`could not delete ${session.id}: ${error.message}`)
    }
  }
}

async function main() {
  if (args.cleanup) return cleanup()
  const needsNotes = args.routes.some((r) => r !== "env")
  const copyRoot = args.copies ?? path.join(args.benchRoot, new Date().toISOString().replace(/[:.]/g, "-"))
  if (!args.out) throw new Error("--out is required")
  fs.mkdirSync(args.out, { recursive: true })

  let built = { spec: {}, notes: [] }
  if (needsNotes) {
    if (!args.notes) throw new Error("--notes is required")
    if (!args.dryRun) fs.mkdirSync(copyRoot, { recursive: true })
    // Briefs are built against a copy whenever this run makes one, so the
    // locator (`--sharper`) reads the copy and never the project itself.
    if (!args.dryRun && args.routes.includes("C-cold")) ensureCopy(copyRoot, "C-cold")
    const briefRoot = ["C", "C-cold"].map((name) => path.join(copyRoot, name)).find((dir) => fs.existsSync(dir)) ?? args.project
    built = await buildBriefs(args.notes, briefRoot)
    if (args.only) built.notes = built.notes.filter((n) => args.only.includes(n.id))
    fs.writeFileSync(path.join(args.out, "notes-built.json"), JSON.stringify(built.notes, null, 2))
  }
  console.log(plan(built.notes))
  if (args.dryRun || args.buildOnly) return

  // This process serves the endpoints; DesignLayer's own state goes to a temp HOME.
  process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "roundtrip-bench-home-"))
  REAL_ENV.HOME = REAL_HOME

  const { spec, notes } = built
  // Cloned before any route starts, so a clone does not stall a running turn's clock.
  const copyFor = { A: ["A"], B: ["B"], C: ["C", "C-cold"], "C-cold": ["C-cold"], "C-fast": ["Cfast"], D: ["D"] }
  for (const route of args.routes) for (const name of copyFor[route] ?? []) ensureCopy(copyRoot, name)
  const jobs = []
  for (const route of args.routes) {
    if (route === "A") jobs.push(runWaitRoute({ copy: ensureCopy(copyRoot, "A"), notes, spec, out: args.out }))
    if (route === "B") jobs.push(runSendRoute({ copy: ensureCopy(copyRoot, "B"), notes, spec, out: args.out }))
    if (route === "C") jobs.push(runAcpRoute({ route, command: "cloudcode", argv: ["acp"], copy: ensureCopy(copyRoot, "C"), coldCopy: ensureCopy(copyRoot, "C-cold"), notes, spec, out: args.out }))
    if (route === "C-cold") jobs.push(runColdRoute({ copy: ensureCopy(copyRoot, "C-cold"), notes, spec, out: args.out }))
    if (route === "C-fast") jobs.push(runAcpRoute({ route, command: "cloudcode", argv: ["acp"], copy: ensureCopy(copyRoot, "Cfast"), notes: notes.filter((n) => args.fastKinds.includes(n.kind)), spec, model: args.fastModel, out: args.out }))
    if (route === "D") jobs.push(runAcpRoute({ route, command: "jetski", argv: ["acp"], copy: ensureCopy(copyRoot, "D"), notes: notes.slice(0, args.dNotes), spec, out: args.out }))
    if (route === "env") jobs.push(runEnvRoute({ out: args.out }))
  }
  await Promise.all(jobs)
  stopAll()

  const file = path.join(args.out, `results-${args.routes.join("_")}-${Date.now()}.json`)
  fs.writeFileSync(file, JSON.stringify({ startedAt: new Date(started).toISOString(), wallSeconds: secs(started), turnsUsed, results, permissions, failures, sessionsMade, copies: copyRoot }, null, 2))
  console.log(`\nturns used: ${turnsUsed}; wall ${secs(started)}s\nresults: ${file}`)
  for (const failure of failures) console.log(`failure: ${JSON.stringify(failure)}`)
  console.log(`sessions made: ${sessionsMade.map((s) => s.id).join(" ") || "none"}`)
  console.log(`copies: ${copyRoot}`)
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  stopAll()
  process.exit(1)
})
