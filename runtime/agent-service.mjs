/**
 * "Send to agent" with an agent Dezzi starts itself: one object over the
 * run registry (`runtime/local-agents/runs.mjs`, with
 * `runtime/run-checkpoint.mjs` as its checkpoint adapter) and one handoff
 * queue (`server/handoff.mjs`).
 *
 * A run is one change in the queue plus the fact that Dezzi started an
 * agent for it. The change is registered born "taken" (origin "run"), like a
 * chat send, whether or not an MCP endpoint listens: the run settles it when
 * the agent does not (`settle`). Nothing about the change's states forks on
 * who did the work; a run only adds a live line, Stop, permission answers and
 * Undo, which the views below carry beside the change.
 *
 * It lives in whichever process holds runs for an editor: the start screen's
 * hub (`runtime/mcp-hub.mjs`) or the editor's own process
 * (`server/agent-control.mjs`). It is the only caller of `createAgentRuns`.
 *
 * Each send starts a new session of the agent, so the agent begins every task
 * with a clean context: the run registry guarantees it for every run, so no
 * caller can forget it (two sends to one agent in one project used to share
 * a session, and a real CloudCode then repeated a word from the first task in
 * the second). The agent's process stays warm between sends; only the session
 * is new. An answer to the agent's own question (`reply`, below) is the one
 * exception: it goes on in the session that asked.
 *
 * ## Connected agents (the start screen's Agents section)
 *
 * An installed agent may be started until the designer disconnects it; the
 * record is `agents.json` in the state folder (`runtime/local-agents/connections.mjs`;
 * `connectionsFile` names another file for tests), read on every call, so the
 * hub and an editor's own service agree without telling each other.
 * `agents()` and `start()` leave a disconnected agent out. `connect` runs the
 * registry's check (`probe`: start, `initialize`, close; no session, no
 * prompt) before it writes, also for an agent already connected, which is how
 * the designer checks one; a failed check leaves the record as it was.
 * `disconnect` writes at once. The later intent wins: a connect whose check
 * ends after a disconnect of the same agent began writes nothing. A closing
 * service answers 503 and writes nothing; its rows still come from detection.
 *
 * ## Settling (when a run turns final, with the change read at that moment)
 *
 *   change resolved or rejected by the agent         left as it is
 *   change gone from the queue (evicted, moved)      skipped
 *   done, its last line a "Question:" (D8, below)    left "taken": the change waits for the answer
 *   done, end_turn / other                           resolved applied, summary = the agent's
 *                                                    last message as plain text (600 chars),
 *                                                    or "{Agent} finished."
 *   done, refusal / max_tokens / max_turn_requests /  rejected, summary = the run's message
 *   cancelled
 *   failed, stopped, needs-sign-in                    rejected, summary = the run's message
 *
 * ## Where agents are found (a LaunchAgent's PATH is /usr/bin:/bin:/usr/sbin:/sbin)
 *
 * `agentEnvironment` (`runtime/local-agents/env.mjs`): PATH, then
 * `AGENT_DIRS`, then the login shell's PATH when PATH has neither
 * /usr/local/bin nor /opt/homebrew/bin; HOME = DEZZI_AGENT_HOME when set.
 *
 * ## API
 *
 *   createAgentService({ queue, endpoint, env, extraDirs, agents?, log, runs?, connectionsFile? })
 *   service.agents()                                 → Promise<[{ id, name }]> installed and not
 *                                                    disconnected, catalog order
 *   service.connections()                            → Promise<[row]> every catalog agent (then a
 *                                                    test table's), rows of local-agents/connections.mjs
 *   service.connect(agentId)                         → Promise<{ ok: true, agent: row }
 *                                                               | { ok: false, status, message, agent? }>
 *                                                    400 unknown, 409 missing or adapter, 500 not
 *                                                    saved, 502 check failed, 503 closing
 *   service.disconnect(agentId)                      → Promise<{ ok: true, agent: row } | { ok: false, status, message }>
 *                                                    400 unknown, 500 not saved, 503 closing
 *   service.start({ projectRoot, change, agentId, policy, prompt, brief })
 *                                                    → Promise<{ ok, changeId, runId, agentName }
 *                                                               | { ok: false, message, status? }
 *                                                               | { ok: false, status: 429, code: "queue-full", message, next }>
 *                                                    prompt and brief are each cut to MAX_RUN_BRIEF_BYTES
 *   service.changes(ids, projectRoot?)               → Map(id → change view with `run`), owned ids only
 *   service.runLog(runId, projectRoot)               → the 3.4 view, or null (unknown here)
 *   service.stop(runId, projectRoot)                 → { ok } | { ok: false, message }
 *   service.answer(runId, projectRoot, requestId, optionId|null) → { ok } | { ok: false, message }
 *   service.reply(runId, projectRoot, text)          → Promise<{ ok, changeId, runId, agentName }
 *                                                               | { ok: false, message, status? }>
 *   service.undo(runId, projectRoot, { partial })    → Promise<the 3.7 answer>
 *   service.pids()                                   → agent pids still running
 *   service.close({ immediate })                     → Promise; `immediate` kills synchronously
 *
 *   connectionsFile()                                → agents.json in the state folder
 *
 * Views carry no absolute path, no environment, no pid and no session id. A
 * run of another project folder is unknown to every call that names a root.
 *
 * ## A question, and the reply (decision set D8)
 *
 * The run rules let an agent that cannot finish without the designer end its
 * turn on one line that starts with "Question:". Only the LAST non-empty line
 * of what it said after its last tool call counts, outside code fences and
 * quotes, and only for a run that ended done (not on a limit, a refusal or a
 * cancel) with its change still open. Such a run does not settle the change:
 * it stays "taken", and the run view's `question` holds the line until the
 * designer answers, the change settles some other way, or Undo puts the
 * run's files back (then the change is settled rejected, "Undone.").
 *
 * `reply` answers it with a follow-up run under the same change, an ordinary
 * run with the same agent and policy. It is asked only the answer (quoted)
 * and the rules in the session that asked, when that agent is still warm and
 * its last turn was the asking run; anywhere else, the first brief plus every
 * question and answer of the change. The follow-up settles the change as any
 * run does. The change's runs form one chain: the newest run's view lists
 * every file the chain changed, and its Undo puts the runs back newest first.
 */

import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import {
  FINAL_STATES,
  KNOWN_AGENTS,
  MAX_RUN_BRIEF_BYTES,
  PERMISSION_POLICIES,
  QUESTION_LINE,
  SESSION_MODES,
  agentEnvironment,
  capRunText,
  cleanConfigMap,
  connectionRows,
  createAgentRuns,
  findLocalHttpServers,
  formatUiConfigOptions,
  isTempPath,
  isUsableProjectDir,
  listAgents,
  loginShellPath,
  loopbackHttpBase,
  nativeRoot,
  plainText,
  probeServerSession,
  readAgentPreferences,
  readConnections,
  readServerProjects,
  relativeText,
  relativeTo,
  resolveSessionUrl as resolveSessionLink,
  setConnected,
  toolCallWords,
} from "./local-agents/index.mjs"
import * as runCheckpoint from "./run-checkpoint.mjs"
import { PRIVATE_FILE_MODE, makePrivateDir, stateRoot, writeFileAtomic } from "./state-dir.mjs"
import { changeStateView } from "../server/handoff.mjs"
import { fenceAfter, replyBrief, runPromptFor, runReplyPrompt } from "../server/mcp.mjs"

export const RUN_MCP_SERVER = "dezzi-run"

/** The connected-agents record: agents.json in the state folder, resolved per call (tests move HOME). */
function defaultConnectionsFile() {
  return path.join(stateRoot(), "agents.json")
}
export { defaultConnectionsFile as connectionsFile }

const MESSAGE_LIMIT = 300
const SUMMARY_LIMIT = 600
const QUESTION_LIMIT = 300
const REPLY_LIMIT = 2_000
const TEXT_LIMIT = 8_000
const MAX_FILES = 50
const MAX_STEPS = 200
const LIMIT_STOPS = new Set(["refusal", "max_tokens", "max_turn_requests", "cancelled"])
const LIVE_CALL = new Set(["pending", "in_progress"])
const UNKNOWN_AGENT = "Dezzi does not know that agent."
const UNKNOWN_PROJECT = "Dezzi does not know that project."
const BAD_CONFIG = "Choose valid agent settings."
const CLOSING_CHECK = "Dezzi is closing, so the agent was not checked."
const CLOSING_CHANGE = "Dezzi is closing, so nothing was changed."
const VERSION_LIMIT = 80
const OPTIONS_TTL_MS = 24 * 60 * 60 * 1000
const PROJECT_ID_RE = /^proj_[0-9a-f]{12}$/
const MAX_PROJECTS = 30
const MAX_CACHED_PROJECTS = 60
const OPENCODE_PROJECTS_TTL_MS = 60_000
const OPENCODE_MISS_TTL_MS = 15_000
const GIT_TIMEOUT_MS = 1_000
const SEPARATE_STORE_AGENTS = new Set(["claude", "codex", "cursor", "gemini", "agy"])

const cut = (value, limit) => {
  if (typeof value !== "string") return null
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

/** Opaque stable id for a discovered project folder, so raw paths never cross to the browser. */
function projectOpaqueId(realPath) {
  return `proj_${crypto.createHash("sha256").update(realPath).digest("hex").slice(0, 12)}`
}

function isExistingDir(dir) {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function runGit(root, args) {
  return new Promise((resolve) => {
    try {
      execFile("git", ["-C", root, ...args], { timeout: GIT_TIMEOUT_MS, encoding: "utf8", maxBuffer: 256 * 1024 }, (error, stdout) => {
        resolve(error ? null : String(stdout ?? ""))
      })
    } catch {
      resolve(null)
    }
  })
}

async function readGitWorkspaces(root) {
  const [topRaw, wtRaw] = await Promise.all([
    runGit(root, ["rev-parse", "--show-toplevel"]),
    runGit(root, ["worktree", "list", "--porcelain"]),
  ])
  const repoRoot = topRaw?.trim() ? nativeRoot(topRaw.trim()) : null
  const worktrees = []
  if (wtRaw) {
    let current = null
    const flush = () => {
      if (current?.path && isExistingDir(current.path)) worktrees.push(current)
      current = null
    }
    for (const line of wtRaw.split(/\r?\n/)) {
      if (!line.trim()) {
        flush()
        continue
      }
      if (line.startsWith("worktree ")) {
        flush()
        const where = line.slice("worktree ".length).trim()
        if (where) current = { path: nativeRoot(where), branch: null }
      } else if (current && line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim()
        current.branch = ref.replace(/^refs\/heads\//, "") || null
      }
    }
    flush()
  }
  return { repoRoot: repoRoot && isExistingDir(repoRoot) ? repoRoot : null, worktrees }
}

/** Reads project folder paths from Claude Code's standard `.claude.json` file. */
function readClaudeProjects(env = process.env, home = os.homedir(), { allowTemp = false } = {}) {
  const candidates = []
  if (typeof env.CLAUDE_CONFIG_DIR === "string" && path.isAbsolute(env.CLAUDE_CONFIG_DIR)) {
    candidates.push(path.join(env.CLAUDE_CONFIG_DIR, ".claude.json"))
  }
  if (home) candidates.push(path.join(home, ".claude.json"))
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
      if (!parsed || typeof parsed !== "object" || !parsed.projects || typeof parsed.projects !== "object" || Array.isArray(parsed.projects)) continue
      return Object.keys(parsed.projects)
        .filter((dir) => isUsableProjectDir(dir, home, { allowTemp }) && isExistingDir(dir))
        .map((dir) => ({ path: nativeRoot(dir), name: null, detail: null, updatedAt: 0 }))
    } catch {
      /* file absent or unreadable */
    }
  }
  return []
}

/** Reads project folder paths from Codex's standard `config.toml` `[projects."..."]` sections. */
function readCodexProjects(env = process.env, home = os.homedir(), { allowTemp = false } = {}) {
  const base = typeof env.CODEX_HOME === "string" && path.isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : home ? path.join(home, ".codex") : null
  if (!base) return []
  try {
    const raw = fs.readFileSync(path.join(base, "config.toml"), "utf8")
    const found = []
    for (const line of raw.split(/\r?\n/)) {
      const match = /^\s*\[projects\.(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\]\s*(?:#.*)?$/.exec(line)
      if (!match) continue
      const dir = match[1] !== undefined ? match[1].replace(/\\(["\\])/g, "$1") : match[2]
      if (isUsableProjectDir(dir, home, { allowTemp }) && isExistingDir(dir)) {
        found.push({ path: nativeRoot(dir), name: null, detail: null, updatedAt: 0 })
      }
    }
    return found
  } catch {
    return []
  }
}

function relationRank(target, root) {
  if (target === root) return 0
  if (root.startsWith(`${target}${path.sep}`) || target.startsWith(`${root}${path.sep}`)) return 1
  if (path.dirname(target) === path.dirname(root)) return 2
  return 3
}

/**
 * @param {object} options
 * @param {object} options.queue          a handoff queue (`createHandoffQueue`)
 * @param {() => string|null} [options.endpoint]  the MCP endpoint URL that serves `queue`, when it listens
 * @param {object} [options.env]          the process environment agents are found and started on
 * @param {string[]} [options.extraDirs]  more folders to search after AGENT_DIRS
 * @param {Array} [options.agents]        a fixed agent table (tests); see createAgentRuns
 * @param {Function} [options.log]
 * @param {object} [options.runs]         more options for createAgentRuns (tests: timeouts)
 * @param {Function} [options.askShell]   the login shell lookup (tests)
 * @param {string} [options.connectionsFile] the connected-agents record (tests); by default
 *   agents.json in the state folder, resolved per call
 * @param {string|false|null} [options.openCodeUrl] loopback OpenCode-compatible HTTP server base URL
 *   (tests or override; defaults to OPENCODE_URL or http://127.0.0.1:4096 when not using a fake table)
 */
export function createAgentService({ queue, endpoint = () => null, env = process.env, extraDirs = [], agents = null, log = () => {}, runs: runOptions = {}, askShell = loginShellPath, connectionsFile = null, openCodeUrl = undefined } = {}) {
  if (!queue) throw new TypeError("createAgentService: queue is required")
  let registry = null
  let registryPromise = null
  let closed = false
  /**
   * changeId → { phase: "running" | "asking" | "undoing" | "settled",
   *              runId, root, roots, ask: { request, brief, appDir },
   *              chain: [runId, …] oldest first, question: string | null,
   *              exchanges: [{ question, answer }, …] }
   */
  const byChange = new Map()
  /** runId → changeId */
  const byRun = new Map()
  /** runId → { id, root, roots, view, settled, onDone } for start-screen chore runs (not tied to a Changes row). */
  const choreRuns = new Map()
  const MAX_CHORE_RUNS = 40
  /** agentId → the version its last passed check read from `initialize`, in this process. */
  const versions = new Map()
  const recordFile = () => connectionsFile ?? defaultConnectionsFile()
  const optionsFile = () => path.join(path.dirname(recordFile()), "agent-options.json")
  const projectsFile = () => path.join(path.dirname(recordFile()), "agent-projects.json")
  const optionsCache = new Map()

  function readOptionsStore() {
    try {
      const parsed = JSON.parse(fs.readFileSync(optionsFile(), "utf8"))
      if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !parsed.agents || typeof parsed.agents !== "object") return {}
      return parsed.agents
    } catch {
      return {}
    }
  }

  function saveAgentOptions(agentId, rawOptions) {
    if (typeof agentId !== "string" || !agentId || !Array.isArray(rawOptions) || rawOptions.length === 0) return
    const entry = { updatedAt: Date.now(), options: rawOptions }
    optionsCache.set(agentId, entry)
    try {
      const store = readOptionsStore()
      store[agentId] = entry
      const file = optionsFile()
      makePrivateDir(path.dirname(file))
      writeFileAtomic(file, `${JSON.stringify({ version: 1, agents: store }, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
    } catch {
      /* disk cache failure is non-fatal */
    }
  }

  function cachedRawOptions(agentId) {
    const now = Date.now()
    const inMem = optionsCache.get(agentId)
    if (inMem && now - inMem.updatedAt < OPTIONS_TTL_MS) return inMem.options
    const fromDisk = readOptionsStore()[agentId]
    if (fromDisk && Array.isArray(fromDisk.options) && now - Number(fromDisk.updatedAt ?? 0) < OPTIONS_TTL_MS) {
      optionsCache.set(agentId, fromDisk)
      return fromDisk.options
    }
    return null
  }
  const disconnected = () => new Set(readConnections(recordFile()).disconnected)
  const inCatalog = (agentId) => KNOWN_AGENTS.some((agent) => agent.id === agentId)
  /** agentId → { seq, connected } of the last connect or disconnect that began. */
  const intents = new Map()
  let intentSeq = 0
  function intend(agentId, connected) {
    const intent = { seq: ++intentSeq, connected }
    intents.set(agentId, intent)
    return intent
  }
  /** The rows now, from a list of detected agents and the record. */
  const rowsOf = (detected) => connectionRows(detected, readConnections(recordFile()), versions)
  /** The row of one agent now. */
  const rowOf = (detected, agentId) => rowsOf(detected).find((row) => row.id === agentId) ?? null
  /**
   * What the registry detects. A closing service starts no registry, but its
   * rows stay true: the one it has, else detection without one.
   */
  async function detectedNow() {
    if (registry) return registry.agents()
    if (!closed) {
      const runs = await ensureRegistry().catch(() => null)
      if (runs) return runs.agents()
    }
    const agentEnv = await agentEnvironment(env, { extraDirs, askShell }).catch(() => env)
    return listAgents({ agents, env: agentEnv })
  }
  /** The 409 for a row Connect cannot check, or null. */
  function notCheckable(row) {
    if (row?.state === "missing") return { ok: false, status: 409, message: `${row.name} is not installed on this Mac.`, agent: row }
    if (row?.state === "adapter") return { ok: false, status: 409, message: `${row.name} needs its adapter. Install it with: npm install -g ${row.needs.package}`, agent: row }
    return null
  }
  /** The home folders a view writes as "~", longest first, so a nested one wins. */
  const homes = [...new Set([env.DEZZI_AGENT_HOME, env.HOME, os.homedir()].filter((dir) => typeof dir === "string" && path.isAbsolute(dir) && dir.length > 1).map((dir) => dir.replace(/[\\/]+$/, "")))].sort((a, b) => b.length - a.length)
  const primaryHome = homes[0] ?? os.homedir()
  const explicitOpenCodeBase =
    openCodeUrl === false || openCodeUrl === null
      ? false
      : loopbackHttpBase(openCodeUrl) ?? loopbackHttpBase(env.OPENCODE_URL) ?? null
  const openCodeDiscoveryAllowed = explicitOpenCodeBase !== false && (explicitOpenCodeBase !== null || !agents)
  /** Cached OpenCode-compatible `/project` entries per cache key: `{ at, ttl, allowTemp, items }`. */
  const openCodeProjectsCache = new Map()
  const openCodeProjectsPending = new Map()
  /** Server-side allowlist of discovered project folders per editor root: `root → Map<id, { path, name }>`. */
  const knownProjects = new Map()

  function readProjectsStore() {
    try {
      const parsed = JSON.parse(fs.readFileSync(projectsFile(), "utf8"))
      if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !parsed.agents || typeof parsed.agents !== "object") return {}
      return parsed.agents
    } catch {
      return {}
    }
  }

  function saveCachedProjects(agentId, items) {
    if (!agentId || !Array.isArray(items) || items.length === 0) return
    const kept = []
    for (const item of items) {
      if (kept.length >= MAX_CACHED_PROJECTS) break
      if (typeof item.path !== "string" || !item.path || !isExistingDir(item.path)) continue
      kept.push({ path: item.path, name: item.name ?? null, hasMeta: Boolean(item.hasMeta), updatedAt: Number(item.updatedAt ?? 0) || 0 })
    }
    if (!kept.length) return
    try {
      const store = readProjectsStore()
      store[agentId] = { updatedAt: Date.now(), items: kept }
      const file = projectsFile()
      makePrivateDir(path.dirname(file))
      writeFileAtomic(file, `${JSON.stringify({ version: 1, agents: store }, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
    } catch {
      /* disk cache failure is non-fatal */
    }
  }

  function readCachedProjects(agentId, { allowTemp = false } = {}) {
    const entry = readProjectsStore()[agentId]
    if (!entry || !Array.isArray(entry.items) || Date.now() - Number(entry.updatedAt ?? 0) >= OPTIONS_TTL_MS) return []
    return entry.items
      .filter((item) => item && typeof item.path === "string" && isUsableProjectDir(item.path, primaryHome, { allowTemp, allowHome: Boolean(item.hasMeta) }))
      .map((item) => ({ path: item.path, name: typeof item.name === "string" ? item.name : null, detail: null, hasMeta: Boolean(item.hasMeta), updatedAt: Number(item.updatedAt ?? 0) || 0 }))
  }

  /** Every healthy OpenCode-compatible loopback URL for `agentId`, ordered: explicit / 4096 / agentPid / command ports. */
  async function healthyOpenCodeUrls({ agentId = null, agentPid = null } = {}) {
    if (!openCodeDiscoveryAllowed) return []
    if (typeof explicitOpenCodeBase === "string") return [explicitOpenCodeBase]
    const command = KNOWN_AGENTS.find((agent) => agent.id === agentId)?.command ?? null
    const found = await findLocalHttpServers({ command, pid: agentPid, env, sockets: false })
    return found.filter((probe) => probe.state === "healthy" && probe.baseUrl).map((probe) => probe.baseUrl)
  }

  function rememberProject(root, id, entry) {
    let map = knownProjects.get(root)
    if (!map) {
      if (knownProjects.size >= 50) knownProjects.delete(knownProjects.keys().next().value)
      map = new Map()
      knownProjects.set(root, map)
    }
    map.set(id, entry)
  }

  async function fetchOpenCodeProjects({ allowTemp = false, agentId = null, agentPid = null, force = false } = {}) {
    if (!openCodeDiscoveryAllowed) return []
    const cacheKey = typeof explicitOpenCodeBase === "string" ? explicitOpenCodeBase : `${agentId ?? ""}:${allowTemp}`
    const now = Date.now()
    const cached = openCodeProjectsCache.get(cacheKey)
    if (!force && cached && now - cached.at < cached.ttl) {
      return cached.items
    }
    if (!force && openCodeProjectsPending.has(cacheKey)) {
      return openCodeProjectsPending.get(cacheKey)
    }
    const task = (async () => {
      try {
        const urls = await healthyOpenCodeUrls({ agentId, agentPid })
        const results = (await Promise.all(urls.map((url) => readServerProjects(url, { env, home: primaryHome, allowTemp })))).filter(Boolean)
        results.sort((a, b) => b.score - a.score)
        const best = results[0]
        if (best && best.items.length > 0) {
          openCodeProjectsCache.set(cacheKey, { at: Date.now(), ttl: OPENCODE_PROJECTS_TTL_MS, items: best.items })
          if (agentId && !allowTemp) saveCachedProjects(agentId, best.items)
          return best.items
        }
        const fromDisk = agentId ? readCachedProjects(agentId, { allowTemp }) : []
        openCodeProjectsCache.set(cacheKey, { at: Date.now(), ttl: OPENCODE_MISS_TTL_MS, items: fromDisk })
        return fromDisk
      } catch {
        const fromDisk = agentId ? readCachedProjects(agentId, { allowTemp }) : []
        openCodeProjectsCache.set(cacheKey, { at: Date.now(), ttl: OPENCODE_MISS_TTL_MS, items: fromDisk })
        return fromDisk
      } finally {
        openCodeProjectsPending.delete(cacheKey)
      }
    })()
    openCodeProjectsPending.set(cacheKey, task)
    return task
  }

  async function probeOpenCodeSession(sessionId, cwd, agentId = null, agentPid = null) {
    if (!openCodeDiscoveryAllowed || !sessionId) return null
    const urls = await healthyOpenCodeUrls({ agentId, agentPid })
    for (const baseUrl of urls) {
      const url = await probeServerSession(baseUrl, sessionId, cwd, { env })
      if (url) return url
    }
    return null
  }

  /**
   * Resolves a clickable chat session link generically across local harnesses:
   *   1. User-configured template in agents.json (`sessionUrls[agentId]`) or DEZZI_AGENT_SESSION_URL
   *   2. Running OpenCode-compatible local web server (verified via GET /session/:id across healthy ports)
   *   3. Public catalog deep links (Codex, Claude Code)
   */
  async function resolveSessionUrl({ agentId, sessionId, cwd, agentPid = null }) {
    if (typeof sessionId !== "string" || !sessionId) return null
    const prefs = readAgentPreferences(recordFile())
    const userTemplate = prefs.sessionUrls[agentId] ?? (typeof env.DEZZI_AGENT_SESSION_URL === "string" ? env.DEZZI_AGENT_SESSION_URL : "")
    const probeServer = !SEPARATE_STORE_AGENTS.has(agentId) || openCodeUrl ? () => probeOpenCodeSession(sessionId, cwd, agentId, agentPid) : null
    return resolveSessionLink({ agentId, sessionId, cwd, userTemplate, probeServer })
  }

  function userConfiguredProjects() {
    const prefs = readAgentPreferences(recordFile())
    const fromEnv =
      typeof env.DEZZI_AGENT_PROJECTS === "string" && env.DEZZI_AGENT_PROJECTS
        ? env.DEZZI_AGENT_PROJECTS.split(path.delimiter).map((item) => item.trim()).filter(Boolean)
        : []
    const out = []
    for (const dir of [...prefs.projects, ...fromEnv]) {
      if (path.isAbsolute(dir) && isExistingDir(dir)) {
        out.push({ path: nativeRoot(dir), name: null, detail: null, updatedAt: 0 })
      }
    }
    return out
  }

  async function discoverProjects(projectRoot, agentId, shared = null) {
    if (typeof projectRoot !== "string" || !projectRoot) return []
    let root
    try {
      root = nativeRoot(projectRoot)
    } catch {
      return []
    }
    if (!isExistingDir(root)) return []
    const git = shared?.git ?? (await readGitWorkspaces(root))
    const custom = shared?.custom ?? userConfiguredProjects()
    const raw = [{ path: root, name: null, detail: "Current app", isDefault: true, tier: 0, updatedAt: Number.MAX_SAFE_INTEGER }]
    if (git.repoRoot && git.repoRoot !== root) {
      raw.push({ path: git.repoRoot, name: null, detail: "Repository root", isDefault: false, tier: 1, updatedAt: 0 })
    }
    for (const wt of git.worktrees) {
      if (wt.path === root || wt.path === git.repoRoot) continue
      raw.push({
        path: wt.path,
        name: null,
        detail: wt.branch ? `Worktree · ${cut(wt.branch, 40)}` : "Worktree",
        isDefault: false,
        tier: 1,
        updatedAt: 0,
      })
    }
    for (const entry of custom) {
      raw.push({ ...entry, isDefault: false, tier: 2 })
    }
    const allowTemp = isTempPath(root)
    const harnessCandidates = []
    if (agentId === "claude") {
      harnessCandidates.push(...readClaudeProjects(env, primaryHome, { allowTemp }))
    } else if (agentId === "codex") {
      harnessCandidates.push(...readCodexProjects(env, primaryHome, { allowTemp }))
    } else if (!SEPARATE_STORE_AGENTS.has(agentId) || openCodeUrl) {
      const fromServer = shared?.openCode ?? (await fetchOpenCodeProjects({ allowTemp, agentId }))
      // Sidebar projects (named or with an icon) lead so they match the harness's left rail,
      // then folders related to the current app, then most recently updated.
      const prioritized = [...fromServer].sort((a, b) => {
        const ma = a.hasMeta ? 0 : 1
        const mb = b.hasMeta ? 0 : 1
        if (ma !== mb) return ma - mb
        const ra = relationRank(a.path, root)
        const rb = relationRank(b.path, root)
        if (ra !== rb) return ra - rb
        return b.updatedAt - a.updatedAt
      })
      for (const entry of prioritized) {
        if (harnessCandidates.length >= MAX_PROJECTS) break
        if (!isExistingDir(entry.path)) continue
        harnessCandidates.push({ ...entry, path: nativeRoot(entry.path) })
      }
    }
    for (const entry of harnessCandidates) {
      raw.push({
        ...entry,
        isDefault: false,
        tier: entry.hasMeta ? 1 : relationRank(entry.path, root) <= 2 ? 2 : 3,
      })
    }

    // Deduplicate by real path, keeping the highest-priority role while adopting a harness custom name & sidebar flag.
    const byPath = new Map()
    for (const item of raw) {
      const existing = byPath.get(item.path)
      if (!existing) {
        byPath.set(item.path, { ...item })
      } else {
        if (!existing.name && item.name) existing.name = item.name
        if (!existing.detail && item.detail) existing.detail = item.detail
        if (item.hasMeta) existing.hasMeta = true
        if (item.tier < existing.tier) existing.tier = item.tier
      }
    }

    // Smart default: if the current app folder itself is not a named/sidebar project,
    // pick the closest enclosing sidebar project (deeper than 1 level under $HOME) so
    // sessions started from Dezzi appear in that sidebar project instead of an unlisted subfolder.
    const currentItem = byPath.get(root)
    let defaultPath = root
    if (currentItem && !currentItem.hasMeta) {
      const enclosing = [...byPath.values()]
        .filter(
          (item) =>
            item.hasMeta &&
            item.path !== root &&
            item.path !== primaryHome &&
            path.dirname(item.path) !== primaryHome &&
            root.startsWith(`${item.path}${path.sep}`)
        )
        .sort((a, b) => b.path.length - a.path.length)
      if (enclosing[0]) defaultPath = enclosing[0].path
    }

    const ordered = [...byPath.values()].sort((a, b) => {
      const da = a.path === defaultPath ? 0 : 1
      const db = b.path === defaultPath ? 0 : 1
      if (da !== db) return da - db
      const ma = a.hasMeta ? 0 : 1
      const mb = b.hasMeta ? 0 : 1
      if (ma !== mb) return ma - mb
      if (a.tier !== b.tier) return a.tier - b.tier
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    })

    const list = ordered.slice(0, MAX_PROJECTS).map((item) => ({
      id: item.path === root ? "current" : projectOpaqueId(item.path),
      path: item.path,
      name: cut(item.name || path.basename(item.path) || "Project", 80),
      detail: item.detail ? cut(item.detail, 80) : null,
      isDefault: item.path === defaultPath,
    }))

    // Disambiguate colliding basenames with one parent folder segment (never an absolute path).
    const nameCounts = new Map()
    for (const item of list) {
      const key = item.name.toLowerCase()
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1)
    }
    for (const item of list) {
      if ((nameCounts.get(item.name.toLowerCase()) ?? 0) > 1) {
        const parent = path.basename(path.dirname(item.path))
        if (parent && parent !== path.sep) {
          item.detail = item.detail ? `${parent} · ${item.detail}` : parent
        }
      }
      rememberProject(root, item.id, { path: item.path, name: item.name })
    }
    return list.map(({ id, name, detail, isDefault }) => ({ id, name, detail, isDefault }))
  }

  async function resolveWorkspace(projectRoot, agentId, projectId) {
    const root = nativeRoot(projectRoot)
    if (projectId === undefined || projectId === null || projectId === "" || projectId === "current") {
      return { ok: true, workspaceRoot: root }
    }
    if (typeof projectId !== "string" || !PROJECT_ID_RE.test(projectId)) {
      return { ok: false, status: 400, message: UNKNOWN_PROJECT }
    }
    let found = knownProjects.get(root)?.get(projectId)
    if (!found) {
      await discoverProjects(root, agentId)
      found = knownProjects.get(root)?.get(projectId)
    }
    if (!found || !isExistingDir(found.path)) {
      return { ok: false, status: 400, message: UNKNOWN_PROJECT }
    }
    return { ok: true, workspaceRoot: found.path }
  }

  function ensureRegistry() {
    if (registry) return Promise.resolve(registry)
    registryPromise ??= agentEnvironment(env, { extraDirs, askShell })
      .then((agentEnv) => {
        if (closed) throw new Error("The agent service is closed.")
        registry = createAgentRuns({
          // Dezzi's Undo: what a run changed, through a throwaway git index (tests may name another adapter).
          checkpoint: runCheckpoint,
          ...runOptions,
          agents,
          env: agentEnv,
          extraDirs: [],
          resolveSessionUrl,
          onConfigOptions: (agentId, configOptions) => saveAgentOptions(agentId, configOptions),
        })
        registry.subscribe(onRun)
        return registry
      })
      .catch((error) => {
        registryPromise = null
        throw error
      })
    return registryPromise
  }

  function finishChore(chore) {
    if (!chore || chore.settled) return
    chore.settled = true
    try {
      chore.onDone?.(choreSnapshot(chore))
    } catch (error) {
      log(`[dezzi] chore completion handler failed (${chore.id}): ${error?.message ?? error}`)
    }
  }

  function onRun(view) {
    try {
      const chore = choreRuns.get(view.id)
      if (chore) {
        chore.view = view
        if (FINAL_STATES.includes(view.state)) finishChore(chore)
      }
      if (FINAL_STATES.includes(view.state)) {
        settle(view)
        forgetEvicted()
        // The registry lets the oldest run go just after it says a run is
        // final, so look again once that has happened.
        queueMicrotask(() => {
          try {
            forgetEvicted()
          } catch (error) {
            log(`[dezzi] could not forget old runs: ${error?.message ?? error}`)
          }
        })
      }
    } catch (error) {
      log(`[dezzi] could not settle run ${view?.id}: ${error?.message ?? error}`)
    }
  }

  function choreSnapshot(chore) {
    const view = chore.view
    if (!view) return null
    const roots = chore.roots
    const text = relativeText(roots, view.text ?? "", homes)
    const last = relativeText(roots, lastMessage(view), homes)
    const final = FINAL_STATES.includes(view.state)
    const ok = view.state === "done" && !LIMIT_STOPS.has(view.stopReason)
    return {
      id: view.id,
      agentId: view.agentId,
      agentName: view.agentName,
      state: final ? (ok ? "done" : "failed") : "running",
      runState: view.state,
      activity: activityOf(view, roots),
      text: text.length > TEXT_LIMIT ? text.slice(-TEXT_LIMIT) : text,
      lastMessage: last.slice(0, SUMMARY_LIMIT),
      message: cut(view.message, MESSAGE_LIMIT),
      startedAt: view.startedAt ?? null,
      endedAt: view.endedAt ?? null,
    }
  }

  /*
   * The registry keeps the last `keepFinished` finished runs; what it no
   * longer holds is dropped here too, or these maps grew by one entry per
   * run for the life of the start screen. A change that loses its newest
   * run is answered from the queue alone, as a change no run owns; one whose
   * question still waits is closed first, or it stayed "taken" with no card
   * to answer it. An older run of a chain lives on in the change's views.
   */
  function forgetEvicted() {
    if (!registry) return
    for (const [runId, changeId] of byRun) {
      if (registry.get(runId)) continue
      byRun.delete(runId)
      const owned = byChange.get(changeId)
      if (owned?.runId !== runId) continue
      if (owned.phase === "asking" && queue.get(changeId)?.status === "taken") {
        queue.resolve(changeId, { resolution: "rejected", summary: "Not answered: the run that asked is too old to go on." })
      }
      byChange.delete(changeId)
    }
    const finishedChores = [...choreRuns.values()].filter((item) => item.settled && !registry.get(item.id))
    for (const old of finishedChores.slice(0, Math.max(0, finishedChores.length - MAX_CHORE_RUNS))) {
      choreRuns.delete(old.id)
    }
  }

  function lastMessage(view) {
    const tail = plainText(view.lastWords ?? "")
    return tail || plainText(view.text ?? "")
  }

  function settle(view) {
    const changeId = byRun.get(view.id)
    const owned = changeId ? byChange.get(changeId) : null
    // A change keeps the last view of each of its runs, so its chain still
    // shows and undoes once the registry lets an older run go.
    if (owned?.chain?.includes(view.id)) owned.views.set(view.id, view)
    if (!owned || owned.phase !== "running" || owned.runId !== view.id) return
    const entry = queue.get(changeId)
    if (!entry || entry.status === "resolved" || entry.status === "rejected") {
      owned.phase = "settled"
      owned.question = null
      return
    }
    if (view.state === "done" && !LIMIT_STOPS.has(view.stopReason)) {
      // An agent that ends on a question has not finished: the change waits.
      const question = questionAt(view, rootsOf(view))
      if (question) {
        owned.phase = "asking"
        owned.question = question
        return
      }
      owned.phase = "settled"
      owned.question = null
      const said = lastMessage(view)
      queue.resolve(changeId, { resolution: "applied", summary: said ? said.slice(0, SUMMARY_LIMIT) : `${view.agentName} finished.` })
      return
    }
    owned.phase = "settled"
    owned.question = null
    queue.resolve(changeId, { resolution: "rejected", summary: view.message ?? (view.state === "stopped" ? "Stopped." : `${view.agentName} did not finish.`) })
  }

  function ownedRun(runId, projectRoot) {
    if (!registry || typeof runId !== "string") return null
    const view = registry.get(runId)
    if (!view) return null
    if (typeof projectRoot !== "string" || !projectRoot) return null
    let root
    try {
      root = nativeRoot(projectRoot)
    } catch {
      return null
    }
    return root === view.projectRoot ? view : null
  }

  function rootsOf(view) {
    const changeId = byRun.get(view.id)
    return byChange.get(changeId)?.roots ?? [view.projectRoot]
  }

  /** The options the person may pick: at most one allow_once and one reject_once. */
  function offered(request) {
    const allow = request.options.find((option) => option.kind === "allow_once")
    const reject = request.options.find((option) => option.kind === "reject_once")
    return [allow, reject].filter(Boolean).map((option) => ({ id: option.optionId, name: cut(String(option.name ?? option.optionId), 60), kind: option.kind }))
  }

  function permissionsOf(view, roots) {
    if (view.state !== "permission") return []
    return view.permissions.map((request) => {
      const call = request.toolCall ?? {}
      const kind = typeof call.kind === "string" ? call.kind : "other"
      // The line the person decides on: in words like a log step, unless the
      // request names nothing at all (no title, path or command).
      const named = Boolean(relativeText(roots, call.title || "", homes).trim() || call.command || call.locations?.length || call.diffs?.length)
      const title = named ? toolCallWords(call, { roots, homes }).step : `${view.agentName} asks to ${kind === "execute" ? "run a command" : kind}`
      return { requestId: request.requestId, title, kind, options: offered(request) }
    })
  }

  function filesOf(view, roots) {
    const list = view.checkpoint?.status === "ready" || view.checkpoint?.status === "undone" ? (view.checkpoint.files ?? []) : (view.filesTouched ?? [])
    const seen = new Set()
    for (const file of list) {
      const rel = relativeTo(roots, file.path)
      if (rel) seen.add(rel)
      if (seen.size >= MAX_FILES) break
    }
    return [...seen]
  }

  function undoOf(view, files) {
    const status = view.checkpoint?.status
    const unavailable = (reason) => ({ undo: "unavailable", undoReason: cut(reason ?? "This run cannot be undone.", MESSAGE_LIMIT) })
    if (status === "saving") return { undo: "saving", undoReason: null }
    // Known from the start (no git, a snapshot too slow): Stop's title must not
    // promise an Undo that will not exist.
    if (status === "unavailable") return unavailable(view.checkpoint.reason)
    if (!FINAL_STATES.includes(view.state)) return { undo: "none", undoReason: null }
    if (status === "undone") return { undo: "done", undoReason: null }
    if (status === "ready") {
      if (files.length === 0) return { undo: "none", undoReason: null }
      // Every changed file too large, a link, a submodule or ignored: an
      // enabled Undo would only refuse after the second press.
      const kept = view.checkpoint.files ?? []
      if (kept.length > 0 && !kept.some((file) => file.undoable)) return unavailable("None of the files this run changed can be put back.")
      return { undo: "ready", undoReason: null }
    }
    return { undo: "none", undoReason: null }
  }

  function activityOf(view, roots) {
    if (FINAL_STATES.includes(view.state)) return null
    for (let index = view.toolCalls.length - 1; index >= 0; index -= 1) {
      const call = view.toolCalls[index]
      if (!LIVE_CALL.has(call.status)) continue
      const live = toolCallWords(call, { roots, homes }).live
      if (live) return live
    }
    return null
  }

  /*
   * Where the run worked, for one dim line on the card ("app · main ·
   * +12 −3"): the repository's folder name and branch read at start, the
   * line counts once the checkpoint is saved. Null outside git.
   */
  function whereOf(view) {
    if (!view.repo || typeof view.repo.name !== "string" || !view.repo.name) return null
    const count = (value) => (Number.isInteger(value) && value >= 0 ? value : null)
    return {
      repo: cut(view.repo.name, 80),
      branch: typeof view.repo.branch === "string" && view.repo.branch ? cut(view.repo.branch, 80) : null,
      added: count(view.lines?.added),
      removed: count(view.lines?.removed),
    }
  }

  /*
   * What Dezzi itself read from the checkpoint as proof of a done run:
   * up to PROOF_LINES `file:line old → new`, never the agent's own account.
   */
  function proofOf(view, roots) {
    if (view.state !== "done" || !view.proof || !Array.isArray(view.proof.lines)) return null
    const lines = []
    for (const entry of view.proof.lines) {
      const file = relativeTo(roots, entry?.path)
      if (!file) continue
      if (entry.change === "created" || entry.change === "deleted") lines.push({ path: cut(file, 200), change: entry.change, lines: Number.isInteger(entry.lines) ? entry.lines : 0 })
      else lines.push({ path: cut(file, 200), line: Number.isInteger(entry.line) ? entry.line : null, old: typeof entry.old === "string" ? cut(entry.old, 80) : null, new: typeof entry.new === "string" ? cut(entry.new, 80) : null })
    }
    const more = (value) => (Number.isInteger(value) && value > 0 ? value : 0)
    return { lines, moreLines: more(view.proof.moreLines), moreFiles: more(view.proof.moreFiles) }
  }

  /*
   * The agent's question, when the LAST non-empty line of what it said after
   * its last tool call starts with "Question:": fenced code and quoted lines
   * are not its words to the designer, and an earlier line is not its last.
   */
  function questionAt(view, roots) {
    if (view.state !== "done" || LIMIT_STOPS.has(view.stopReason)) return null
    // A fenced block is code, not words: one after the question means the
    // question was not the last line, and a fence left open runs to the end.
    let fence = null
    let last = ""
    for (const line of String(view.lastWords ?? "").split(/\r?\n/)) {
      const next = fenceAfter(fence, line)
      if (!fence && next) last = ""
      else if (!fence && line.trim()) last = line
      fence = next
    }
    const match = /^\s*>/.test(last) ? null : last.match(QUESTION_LINE)
    if (!match) return null
    const plain = plainText(relativeText(roots, match[1], homes)).replace(/^(\*\*|__)|(\*\*|__)$/g, "").trim()
    return plain ? cut(plain, QUESTION_LIMIT) : null
  }

  /*
   * The question a run's view offers: the one its settle kept, while the run
   * is still the change's newest, its files are not put back, and the change
   * is still open (an agent's own resolve or rejection settles it).
   */
  function questionOf(view) {
    const changeId = byRun.get(view.id)
    const owned = changeId ? byChange.get(changeId) : null
    if (!owned || owned.phase !== "asking" || !owned.question || owned.runId !== view.id) return null
    if (view.checkpoint?.status === "undone" || queue.get(changeId)?.status !== "taken") return null
    return owned.question
  }

  /** The change's runs, oldest first, from the registry or the change's own views; a run of no change is its own chain. */
  function chainOf(view) {
    const owned = byChange.get(byRun.get(view.id))
    if (!owned || owned.runId !== view.id || !owned.chain) return [view]
    return owned.chain.map((id) => (id === view.id ? view : registry.get(id) ?? owned.views.get(id))).filter(Boolean)
  }

  /*
   * Undo for the change's newest run: every run of the chain goes back, so
   * one waiting is "saving", one that cannot is "unavailable", and "done"
   * only once every run with files is put back.
   */
  function chainUndo(chain, files) {
    const newest = chain.at(-1)
    if (chain.length === 1) return undoOf(newest, files)
    if (!FINAL_STATES.includes(newest.state)) return undoOf(newest, files)
    const each = chain.map((view) => undoOf(view, filesOf(view, rootsOf(newest))))
    const counted = each.filter((one) => one.undo !== "none")
    if (counted.length === 0) return { undo: "none", undoReason: null }
    if (counted.every((one) => one.undo === "done")) return { undo: "done", undoReason: null }
    return counted.find((one) => one.undo === "saving") ?? counted.find((one) => one.undo === "unavailable") ?? counted.find((one) => one.undo === "ready") ?? { undo: "none", undoReason: null }
  }

  /*
   * Where and proof for the change's newest run. `files` names the whole
   * chain (what Undo puts back), so the lines are the chain's too, and a
   * follow-up that changed nothing ("go on") shows the proof of the newest
   * run that did, not "+0 −0" under "Changed page.tsx".
   */
  function chainProof(chain, view, roots) {
    const where = whereOf(view)
    const proof = proofOf(view, roots)
    if (chain.length === 1 || view.state !== "done") return { where, proof }
    if (where && where.added !== null && where.removed !== null) {
      const each = chain.map((one) => whereOf(one))
      if (each.every((one) => one && one.added !== null && one.removed !== null)) {
        where.added = each.reduce((sum, one) => sum + one.added, 0)
        where.removed = each.reduce((sum, one) => sum + one.removed, 0)
      }
    }
    if (proof?.lines.length) return { where, proof }
    const earlier = [...chain].reverse().map((one) => proofOf(one, roots)).find((one) => one?.lines.length)
    return { where, proof: earlier ?? proof }
  }

  /** The `run` of a change, contract 3.3. */
  function runView(view) {
    const roots = rootsOf(view)
    const chain = chainOf(view)
    const files = chain.length === 1 ? filesOf(view, roots) : [...new Set(chain.flatMap((one) => filesOf(one, roots)))].slice(0, MAX_FILES)
    return {
      id: view.id,
      agentId: view.agentId,
      agentName: view.agentName,
      state: view.state,
      message: cut(view.message, MESSAGE_LIMIT),
      activity: activityOf(view, roots),
      startedAt: view.startedAt ?? null,
      endedAt: view.endedAt ?? null,
      permissions: permissionsOf(view, roots),
      files,
      ...chainUndo(chain, files),
      ...chainProof(chain, view, roots),
      question: questionOf(view),
      sessionUrl: typeof view.sessionUrl === "string" ? view.sessionUrl : null,
    }
  }

  /** The log of one run, contract 3.4. */
  function logView(view) {
    const roots = rootsOf(view)
    const run = runView(view)
    const steps = view.toolCalls.slice(-MAX_STEPS).map((call) => {
      const paths = new Set()
      for (const p of [...(call.locations ?? []).map((l) => l.path), ...(call.diffs ?? []).map((d) => d.path)]) {
        const rel = relativeTo(roots, p)
        if (rel) paths.add(rel)
      }
      return {
        id: String(call.id),
        title: toolCallWords(call, { roots, homes }).step,
        kind: call.kind ?? "other",
        status: call.status ?? "pending",
        paths: [...paths],
      }
    })
    const text = relativeText(roots, view.text, homes)
    return {
      id: run.id,
      agentId: run.agentId,
      agentName: run.agentName,
      state: run.state,
      message: run.message,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      text: text.length > TEXT_LIMIT ? text.slice(-TEXT_LIMIT) : text,
      steps,
      permissions: run.permissions,
      files: run.files,
      undo: run.undo,
      undoReason: run.undoReason,
    }
  }

  /*
   * Undo of a change's newest run puts back every run of its chain in one
   * registry call: folded into one checkpoint under one project lock, so a
   * strict undo makes undoRun's checks for every run before it writes
   * (registry.undoChain). A run already put back is skipped. While it
   * writes, the change takes no answer. A run that
   * asked and is put back settles its change: nothing waits any more.
   */
  async function undoChain(view, projectRoot, partial) {
    const owned = byChange.get(byRun.get(view.id))
    if (owned && owned.runId !== view.id) {
      return { ok: false, reason: "not-newest", message: "Undo the change's newest run; it puts back every run before it.", restored: [] }
    }
    if (owned?.phase === "undoing") return { ok: false, reason: "busy", message: "These files are already going back.", restored: [] }
    const chain = chainOf(view)
    const single = chain.length === 1 && (owned?.chain?.length ?? 1) === 1
    const ids = chain.filter((one) => !(one.checkpoint?.status === "undone" || (one.checkpoint?.status === "ready" && (one.checkpoint.files ?? []).length === 0))).map((one) => one.id)
    const priorPhase = owned?.phase ?? null
    const priorQuestion = owned?.question ?? null
    if (owned) owned.phase = "undoing"
    let result
    try {
      result = single ? await registry.undo(view.id, { partial, projectRoot }) : await registry.undoChain(ids, { partial, projectRoot })
    } finally {
      if (owned && owned.phase === "undoing") {
        owned.phase = priorPhase
        owned.question = priorQuestion
      }
    }
    // A run the registry no longer holds is marked in the change's own view.
    for (const id of result.undone ?? []) {
      const kept = owned?.views.get(id)
      if (kept && !registry.get(id)) owned.views.set(id, { ...kept, checkpoint: { ...kept.checkpoint, status: "undone" } })
    }
    return finishUndo(view, result)
  }

  function finishUndo(view, result) {
    const changeId = byRun.get(view.id)
    const owned = changeId ? byChange.get(changeId) : null
    if (result.ok && owned?.phase === "asking" && owned.runId === view.id) {
      owned.phase = "settled"
      owned.question = null
      if (queue.get(changeId)?.status === "taken") queue.resolve(changeId, { resolution: "rejected", summary: "Undone." })
    }
    return result
  }

  function agentName(agentId) {
    return KNOWN_AGENTS.find((agent) => agent.id === agentId)?.name ?? agents?.find((agent) => agent.id === agentId)?.name ?? agentId
  }

  return {
    async agents() {
      if (closed) return []
      const runs = await ensureRegistry().catch(() => null)
      if (!runs) return []
      const off = disconnected()
      const installed = runs.agents().filter((agent) => agent.installed && !off.has(agent.id))
      // Catalog order; a test table keeps its own order after the catalog's.
      const order = (id) => {
        const index = KNOWN_AGENTS.findIndex((agent) => agent.id === id)
        return index === -1 ? KNOWN_AGENTS.length : index
      }
      return installed.sort((a, b) => order(a.id) - order(b.id)).map((agent) => ({ id: agent.id, name: agent.name }))
    },

    async projects(projectRoot, agentIds = null) {
      if (closed || typeof projectRoot !== "string" || !projectRoot) return {}
      let root
      try {
        root = nativeRoot(projectRoot)
      } catch {
        return {}
      }
      if (!isExistingDir(root)) return {}
      const ids = Array.isArray(agentIds)
        ? agentIds.filter((id) => typeof id === "string" && id)
        : (await detectedNow()).filter((agent) => agent.installed).map((agent) => agent.id)
      if (ids.length === 0) return {}
      const openCodeAgentId = ids.find((id) => !SEPARATE_STORE_AGENTS.has(id) || Boolean(openCodeUrl)) ?? null
      const [git, openCode] = await Promise.all([
        readGitWorkspaces(root),
        openCodeAgentId ? fetchOpenCodeProjects({ allowTemp: isTempPath(root), agentId: openCodeAgentId }) : Promise.resolve([]),
      ])
      const shared = { git, custom: userConfiguredProjects(), openCode }
      const out = {}
      for (const id of ids) {
        out[id] = await discoverProjects(root, id, shared)
      }
      return out
    },

    async options(agentIds = null, { probeAgentId = null, refresh = false } = {}) {
      if (closed) return {}
      const ids = Array.isArray(agentIds)
        ? agentIds.filter((id) => typeof id === "string" && id)
        : (await detectedNow()).filter((agent) => agent.installed).map((agent) => agent.id)
      const out = {}
      for (const id of ids) {
        const cached = refresh && id === probeAgentId ? null : cachedRawOptions(id)
        if (cached) {
          const formatted = formatUiConfigOptions(cached)
          if (formatted.length > 0) out[id] = formatted
        }
      }
      if (probeAgentId && typeof probeAgentId === "string" && (refresh || !out[probeAgentId])) {
        const off = disconnected()
        if (!off.has(probeAgentId)) {
          const runs = await ensureRegistry().catch(() => null)
          const installed = runs?.agents().find((agent) => agent.id === probeAgentId && agent.installed)
          if (runs && installed) {
            const probed = await runs
              .probeOptions(probeAgentId, {
                onProbed: async ({ agentId: probedId, pid }) => {
                  if (!SEPARATE_STORE_AGENTS.has(probedId) || openCodeUrl) {
                    await fetchOpenCodeProjects({ allowTemp: false, agentId: probedId, agentPid: pid, force: true })
                  }
                },
              })
              .catch(() => null)
            if (probed?.ok && Array.isArray(probed.configOptions) && probed.configOptions.length > 0) {
              saveAgentOptions(probeAgentId, probed.configOptions)
              const formatted = formatUiConfigOptions(probed.configOptions)
              if (formatted.length > 0) out[probeAgentId] = formatted
            }
          }
        }
      }
      return out
    },

    async start({ projectRoot, change = {}, agentId, policy = "edits", session = "new", project = null, configOptions = null, prompt = "", brief = "" } = {}) {
      if (closed) return { ok: false, message: "Dezzi is closing, so the agent was not started." }
      if (!PERMISSION_POLICIES.includes(policy)) return { ok: false, status: 400, message: "Choose what the agent may do: ask, edits or all." }
      if (!SESSION_MODES.includes(session)) return { ok: false, status: 400, message: "Choose how each send starts: new or current." }
      let cleanedConfig = {}
      try {
        cleanedConfig = cleanConfigMap(configOptions, { strict: true })
      } catch {
        return { ok: false, status: 400, message: BAD_CONFIG }
      }
      const known = KNOWN_AGENTS.some((agent) => agent.id === agentId) || Boolean(agents?.some((agent) => agent.id === agentId))
      if (!known) return { ok: false, status: 400, message: "Dezzi does not know that agent." }
      const runs = await ensureRegistry()
      const row = runs.agents().find((agent) => agent.id === agentId)
      const name = row?.name ?? agentName(agentId)
      if (!row?.installed) return { ok: false, message: `${name} is not installed on this Mac.` }
      if (disconnected().has(agentId)) return { ok: false, message: `${name} is not connected. Connect it in the Actions tab or on the start screen.` }
      if (typeof projectRoot !== "string" || !projectRoot) return { ok: false, message: "This editor has no project folder, so the agent was not started." }
      const resolvedWorkspace = await resolveWorkspace(projectRoot, agentId, project)
      if (!resolvedWorkspace.ok) return resolvedWorkspace
      const root = nativeRoot(projectRoot)
      const workspaceRoot = resolvedWorkspace.workspaceRoot
      const appDir =
        workspaceRoot === root
          ? null
          : root.startsWith(`${workspaceRoot}${path.sep}`)
            ? path.relative(workspaceRoot, root).split(path.sep).join("/")
            : root

      // The prompt is capped like the brief: it is what the agent is asked
      // when the brief is empty (runPromptFor), and it is held in memory while
      // the run waits.
      const cappedBrief = capRunText(brief, "brief")
      prompt = capRunText(prompt, "request")
      const entry = queue.register({ ...change, origin: "run", projectRoot: change.projectRoot ?? projectRoot })
      const url = (() => {
        try {
          return endpoint() || null
        } catch {
          return null
        }
      })()
      const ask = { request: prompt, brief: cappedBrief, changeId: entry.id, appDir }
      const plainPrompt = runPromptFor(ask)
      const mcpPrompt = url ? runPromptFor({ ...ask, mcpServer: RUN_MCP_SERVER }) : null
      let runId
      try {
        runId = runs.start({
          projectRoot,
          workspaceRoot,
          agentId,
          prompt: plainPrompt,
          mcpPrompt,
          changeId: entry.id,
          app: change.app ?? null,
          mcpServers: url ? [{ type: "http", name: RUN_MCP_SERVER, url, headers: [] }] : [],
          permission: policy,
          continueSession: session === "current",
          configOptions: cleanedConfig,
        })
      } catch (error) {
        queue.resolve(entry.id, { resolution: "rejected", summary: `${name} was not started.` })
        if (error?.code === "queue-full") return { ok: false, status: 429, code: error.code, message: `${name} was not started: ${error.message}.`, next: error.next }
        return { ok: false, message: `${name} was not started: ${String(error?.message ?? error).replace(/^start: /, "")}.` }
      }
      const roots = [...new Set([root, path.resolve(projectRoot), workspaceRoot])].sort((a, b) => b.length - a.length)
      byChange.set(entry.id, { phase: "running", runId, root, roots, ask: { request: prompt, brief: cappedBrief, appDir }, chain: [runId], views: new Map(), question: null, exchanges: [] })
      byRun.set(runId, entry.id)
      // A run that turned final before it was in the maps (an agent that
      // vanished between the check and the start) is settled now.
      const now = runs.get(runId)
      if (now && FINAL_STATES.includes(now.state)) settle(now)
      return { ok: true, changeId: entry.id, runId, agentName: name }
    },

    async connections() {
      return rowsOf(await detectedNow())
    },

    async connect(agentId) {
      if (!inCatalog(agentId)) return { ok: false, status: 400, message: UNKNOWN_AGENT }
      const intent = intend(agentId, true)
      if (closed) return { ok: false, status: 503, message: CLOSING_CHECK }
      // A close while the registry is made throws here: still a 503, not a 500.
      const runs = await ensureRegistry().catch(() => null)
      if (!runs || closed) return { ok: false, status: 503, message: CLOSING_CHECK }
      const before = rowOf(runs.agents(), agentId)
      const refused = notCheckable(before)
      if (refused) return refused
      const checked = await runs.probe(agentId)
      // Closed during the check: no answer about the agent, so its version stays.
      if (closed || checked.reason === "closed") return { ok: false, status: 503, message: CLOSING_CHECK, agent: rowOf(runs.agents(), agentId) }
      if (!checked.ok) {
        // The version shown is the last check's; a failed one shows none.
        versions.delete(agentId)
        // Uninstalled while the check waited: say what it needs now.
        return notCheckable(rowOf(runs.agents(), agentId)) ?? { ok: false, status: 502, message: checked.message, agent: rowOf(runs.agents(), agentId) }
      }
      const version = checked.agentInfo?.version
      versions.set(agentId, typeof version === "string" && version.trim() ? cut(version.trim(), VERSION_LIMIT) : null)
      // The later intent wins: a disconnect that began during the check stands.
      const latest = intents.get(agentId)
      if (latest !== intent && !latest.connected) return { ok: true, agent: rowOf(runs.agents(), agentId) }
      try {
        setConnected(recordFile(), agentId, true)
      } catch (error) {
        log(`[dezzi] could not save the connected agents: ${error?.message ?? error}`)
        return { ok: false, status: 500, message: `Dezzi could not save that ${before.name} is connected.`, agent: rowOf(runs.agents(), agentId) }
      }
      return { ok: true, agent: rowOf(runs.agents(), agentId) }
    },

    async disconnect(agentId) {
      if (!inCatalog(agentId)) return { ok: false, status: 400, message: UNKNOWN_AGENT }
      intend(agentId, false)
      if (closed) return { ok: false, status: 503, message: CLOSING_CHANGE }
      const name = agentName(agentId)
      try {
        setConnected(recordFile(), agentId, false)
      } catch (error) {
        log(`[dezzi] could not save the connected agents: ${error?.message ?? error}`)
        return { ok: false, status: 500, message: `Dezzi could not save that ${name} is disconnected.`, agent: rowOf(await detectedNow(), agentId) }
      }
      return { ok: true, agent: rowOf(await detectedNow(), agentId) }
    },

    changes(ids = [], projectRoot = null) {
      const out = new Map()
      if (!registry) return out
      let root = null
      if (typeof projectRoot === "string" && projectRoot) {
        try {
          root = nativeRoot(projectRoot)
        } catch {
          return out
        }
      }
      for (const id of ids) {
        const owned = byChange.get(id)
        if (!owned || (root && owned.root !== root)) continue
        const view = registry.get(owned.runId)
        out.set(id, { ...changeStateView(id, queue.get(id)), run: view ? runView(view) : null })
      }
      return out
    },

    runLog(runId, projectRoot) {
      const view = ownedRun(runId, projectRoot)
      return view ? logView(view) : null
    },

    stop(runId, projectRoot) {
      const view = ownedRun(runId, projectRoot)
      if (!view) return { ok: false, message: "That run is not known here." }
      if (FINAL_STATES.includes(view.state)) return { ok: false, message: "That run is already over." }
      return registry.stop(runId) ? { ok: true } : { ok: false, message: "That run is already over." }
    },

    answer(runId, projectRoot, requestId, optionId) {
      const view = ownedRun(runId, projectRoot)
      if (!view) return { ok: false, message: "That run is not known here." }
      const request = view.permissions.find((entry) => entry.requestId === requestId)
      if (!request || view.state !== "permission") return { ok: false, message: "That question was already answered." }
      if (optionId !== null && !offered(request).some((option) => option.id === optionId)) {
        return { ok: false, message: "That answer is not one of the choices offered." }
      }
      return registry.answerPermission(runId, requestId, optionId) ? { ok: true } : { ok: false, message: "That question was already answered." }
    },

    async reply(runId, projectRoot, text) {
      if (closed) return { ok: false, message: "Dezzi is closing, so the answer was not sent." }
      const view = ownedRun(runId, projectRoot)
      if (!view) return { ok: false, message: "That run is not known here." }
      const changeId = byRun.get(runId)
      const owned = changeId ? byChange.get(changeId) : null
      const question = questionOf(view)
      if (owned?.phase === "undoing") return { ok: false, message: "The files are going back, so the answer was not sent." }
      if (!owned || !question) return { ok: false, message: `${view.agentName} has no question waiting for an answer.` }
      const answer = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : ""
      if (!answer) return { ok: false, status: 400, message: "Write an answer first." }
      if (answer.length > REPLY_LIMIT) return { ok: false, status: 400, message: `Keep the answer under ${REPLY_LIMIT} characters.` }
      const url = (() => {
        try {
          return endpoint() || null
        } catch {
          return null
        }
      })()
      const exchanges = [...owned.exchanges, { question, answer }]
      const ask = {
        request: owned.ask.request,
        brief: replyBrief({ brief: owned.ask.brief || owned.ask.request, exchanges, maxBytes: MAX_RUN_BRIEF_BYTES }),
        changeId,
        appDir: owned.ask.appDir ?? null,
      }
      let next
      try {
        next = registry.start({
          projectRoot,
          workspaceRoot: view.workspaceRoot ?? projectRoot,
          agentId: view.agentId,
          prompt: runPromptFor(ask),
          mcpPrompt: url ? runPromptFor({ ...ask, mcpServer: RUN_MCP_SERVER }) : null,
          changeId,
          app: view.app ?? null,
          mcpServers: url ? [{ type: "http", name: RUN_MCP_SERVER, url, headers: [] }] : [],
          permission: view.policy,
          configOptions: view.configOptions ?? null,
          resume: view.sessionId ? { sessionId: view.sessionId, runId: view.id, prompt: runReplyPrompt({ question, answer, changeId, mcpServer: view.mcp && url ? RUN_MCP_SERVER : null }) } : null,
        })
      } catch (error) {
        // Not started: the question still waits, and the change is untouched.
        if (error?.code === "queue-full") return { ok: false, status: 429, message: `${view.agentName} was not started: ${error.message}.` }
        return { ok: false, message: `${view.agentName} was not started: ${String(error?.message ?? error).replace(/^start: /, "")}.` }
      }
      // The change never left "taken"; the follow-up settles it as any run does.
      owned.phase = "running"
      owned.question = null
      owned.exchanges = exchanges
      owned.chain = [...owned.chain, next]
      owned.runId = next
      byRun.set(next, changeId)
      const now = registry.get(next)
      if (now && FINAL_STATES.includes(now.state)) settle(now)
      return { ok: true, changeId, runId: next, agentName: view.agentName }
    },

    async undo(runId, projectRoot, { partial = false } = {}) {
      const view = ownedRun(runId, projectRoot)
      if (!view) return { ok: false, status: 404, reason: "no-checkpoint", message: "That run is not known here.", restored: [] }
      const result = await undoChain(view, projectRoot, partial === true)
      const roots = rootsOf(view)
      const rel = (p) => relativeTo(roots, p) ?? null
      if (result.ok) {
        const restored = result.restored.map(rel).filter(Boolean)
        const skipped = (result.skipped ?? []).map((item) => rel(item.path)).filter(Boolean)
        const count = restored.length
        return { ok: true, restored, skipped, message: count === 0 ? "No file needed to go back." : `Put ${count} file${count === 1 ? "" : "s"} back.` }
      }
      const reason = result.reason === "running" ? "busy" : result.reason
      const answer = { ok: false, reason, message: reason === "busy" ? "An agent is working in this project; undo when it finishes." : result.message, restored: (result.restored ?? []).map(rel).filter(Boolean) }
      if (Array.isArray(result.conflicts)) answer.conflicts = result.conflicts.map((item) => ({ path: rel(item.path) ?? "(outside the project)", why: item.why })).slice(0, MAX_FILES)
      return answer
    },

    async runChore({ projectRoot, agentId = null, prompt = "", policy = "all", onDone = null } = {}) {
      if (closed) return { ok: false, status: 503, message: "Dezzi is closing, so the local AI harness was not started." }
      if (!PERMISSION_POLICIES.includes(policy)) return { ok: false, status: 400, message: "Invalid permission policy." }
      if (typeof projectRoot !== "string" || !projectRoot) return { ok: false, status: 400, message: "This app has no project folder." }
      const runs = await ensureRegistry().catch(() => null)
      if (!runs || closed) return { ok: false, status: 503, message: "The local AI harness is not ready." }
      const off = disconnected()
      const connected = runs.agents().filter((agent) => agent.installed && !off.has(agent.id))
      const chosen = agentId
        ? connected.find((agent) => agent.id === agentId)
        : connected[0] ?? null
      if (!chosen) {
        return {
          ok: false,
          status: 409,
          message: agentId
            ? `${agentName(agentId)} is not connected. Connect a local AI harness in Agents first.`
            : "No local AI harness is connected. Connect one in Agents first.",
        }
      }
      const root = nativeRoot(projectRoot)
      const cappedPrompt = capRunText(prompt, "request")
      const url = (() => {
        try {
          return endpoint() || null
        } catch {
          return null
        }
      })()
      let runId
      try {
        runId = runs.start({
          projectRoot,
          workspaceRoot: root,
          agentId: chosen.id,
          prompt: cappedPrompt,
          mcpServers: url ? [{ type: "http", name: RUN_MCP_SERVER, url, headers: [] }] : [],
          permission: policy,
          continueSession: false,
        })
      } catch (error) {
        if (error?.code === "queue-full") return { ok: false, status: 429, message: `${chosen.name} is busy: ${error.message}.` }
        return { ok: false, status: 500, message: `${chosen.name} did not start: ${String(error?.message ?? error).replace(/^start: /, "")}.` }
      }
      const roots = [...new Set([root, path.resolve(projectRoot)])].sort((a, b) => b.length - a.length)
      const chore = { id: runId, root, roots, view: runs.get(runId), settled: false, onDone }
      choreRuns.set(runId, chore)
      // Bound finished chore records.
      const finished = [...choreRuns.values()].filter((item) => item.settled)
      for (const old of finished.slice(0, Math.max(0, finished.length - MAX_CHORE_RUNS))) choreRuns.delete(old.id)
      if (chore.view && FINAL_STATES.includes(chore.view.state)) finishChore(chore)
      return { ok: true, runId, agentId: chosen.id, agentName: chosen.name }
    },

    choreView(runId) {
      const chore = typeof runId === "string" ? choreRuns.get(runId) : null
      if (!chore) return null
      if (registry) {
        const live = registry.get(runId)
        if (live) chore.view = live
      }
      return choreSnapshot(chore)
    },

    pids() {
      return registry ? registry.pids() : []
    },

    /** For tests: the registry, once made. */
    get registry() {
      return registry
    },

    close({ immediate = false } = {}) {
      closed = true
      if (!registry) return Promise.resolve()
      return registry.close({ immediate })
    },
  }
}
