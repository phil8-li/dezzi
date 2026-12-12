/**
 * "Send to agent" with an agent Dezzi starts itself: one object over the
 * run registry (`runtime/agent-runs.mjs`) and one handoff queue
 * (`server/handoff.mjs`).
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
 * record is `agents.json` in the state folder (`runtime/agent-connections.mjs`,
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
 * After PATH: `AGENT_DIRS` below. When PATH has neither /usr/local/bin nor
 * /opt/homebrew/bin, the person's login shell is asked for its PATH once
 * ($SHELL -ilc in the home folder, 5 s then SIGKILL, cached for the process;
 * a failure is ignored). The agent
 * gets PATH = process PATH + those folders, so the tools it starts resolve,
 * and HOME = DEZZI_AGENT_HOME when that is set (a test that moves
 * Dezzi's HOME to a temp folder still lets the agent find its sign-in).
 *
 * ## API
 *
 *   createAgentService({ queue, endpoint, env, extraDirs, agents?, log, runs?, connectionsFile? })
 *   service.agents()                                 → Promise<[{ id, name }]> installed and not
 *                                                    disconnected, catalog order
 *   service.connections()                            → Promise<[row]> every catalog agent (then a
 *                                                    test table's), rows of agent-connections.mjs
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
 *   toolCallWords(call, { roots, homes })            → { live, step }: what a designer reads for a tool
 *                                                    call; the run's `activity` and each log step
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

import { requestOpenCodeJson, safeSessionUrl } from "./acp-client.mjs"
import { FINAL_STATES, PERMISSION_POLICIES, SESSION_MODES, cleanConfigMap, createAgentRuns, isAutoMode, listAgents } from "./agent-runs.mjs"
import { KNOWN_AGENTS } from "./agent-catalog.mjs"
import { connectionRows, connectionsFile as defaultConnectionsFile, readAgentPreferences, readConnections, setConnected } from "./agent-connections.mjs"
import { isLoopbackHost } from "./chooser-url.mjs"
import { PRIVATE_FILE_MODE, makePrivateDir, writeFileAtomic } from "./state-dir.mjs"
import { nativeRoot } from "./run-checkpoint.mjs"
import { changeStateView } from "../server/handoff.mjs"
import { fenceAfter, replyBrief, runPromptFor, runReplyPrompt } from "../server/mcp.mjs"

export const RUN_MCP_SERVER = "dezzi-run"
/** R10: a brief larger than this is cut before it reaches the agent. */
const MAX_RUN_BRIEF_BYTES = 200 * 1024

const MESSAGE_LIMIT = 300
const ACTIVITY_LIMIT = 120
const TITLE_LIMIT = 200
const SUMMARY_LIMIT = 600
const QUESTION_LIMIT = 300
const REPLY_LIMIT = 2_000
/** A line that starts with "Question:", a list mark and emphasis around the word allowed; never a quote. */
const QUESTION_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?Question:(?:\*\*|__)?\s*(.+?)\s*$/i
const TEXT_LIMIT = 8_000
const MAX_FILES = 50
const MAX_STEPS = 200
const LOGIN_SHELL_TIMEOUT_MS = 5_000
const LIMIT_STOPS = new Set(["refusal", "max_tokens", "max_turn_requests", "cancelled"])
const LIVE_CALL = new Set(["pending", "in_progress"])
const UNKNOWN_AGENT = "Dezzi does not know that agent."
const UNKNOWN_PROJECT = "Dezzi does not know that project."
const UNKNOWN_GROUP = "Dezzi does not know that section."
const BAD_CONFIG = "Choose valid agent settings."
const CLOSING_CHECK = "Dezzi is closing, so the agent was not checked."
const CLOSING_CHANGE = "Dezzi is closing, so nothing was changed."
const VERSION_LIMIT = 80
const OPTIONS_TTL_MS = 24 * 60 * 60 * 1000
const EFFORT_ID_RE = /^(thought_level|effort|reasoning_effort|thinking|variant|__variant)$/i
const PROJECT_ID_RE = /^proj_[0-9a-f]{12}$/
const GROUP_ID_RE = /^grp_[0-9a-f]{12}$/
const SAFE_PKG_RE = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i
const MAX_PROJECTS = 30
const MAX_CACHED_PROJECTS = 60
const MAX_CACHED_GROUPS = 40
const MAX_GROUP_FETCH_PROJECTS = 16
const GROUP_FETCH_CONCURRENCY = 8
const MAX_SENT_ITEMS = 50
const MAX_SENT_ITEM_CHARS = 120
const SENT_ITEM_KINDS = new Set(["note", "edit"])
const OPENCODE_SESSION_TIMEOUT_MS = 800
const OPENCODE_GROUPS_TIMEOUT_MS = 700
const OPENCODE_PROJECTS_TIMEOUT_MS = 3_000
const OPENCODE_PROJECTS_TTL_MS = 60_000
const OPENCODE_MISS_TTL_MS = 15_000
const GIT_TIMEOUT_MS = 1_000
const SEPARATE_STORE_AGENTS = new Set(["claude", "codex", "cursor", "gemini", "agy"])
const PUBLIC_SESSION_TEMPLATES = Object.freeze({
  codex: "codex://threads/{sessionId}",
  claude: "claude://resume?session={sessionId}&cwd={cwd}",
})
const TEMP_PREFIXES = ["/tmp", "/private/tmp", "/var", "/private/var"]
const SYSTEM_PREFIXES = ["/System", "/Library", "/usr", "/opt", "/dev", "/etc", "/bin", "/sbin"]

/** Where installers put agent binaries, searched after PATH (R9). `~` is the person's home. */
export const AGENT_DIRS = Object.freeze([
  "~/.cloudcode/bin",
  "~/.local/bin",
  "~/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "~/.bun/bin",
  "~/.volta/bin",
  "~/.npm-global/bin",
])

const cut = (value, limit) => {
  if (typeof value !== "string") return null
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

let loginPathPromise = null

/** The folder the login shell starts in: DEZZI_AGENT_HOME, else HOME, else the account's home. */
function shellHome(env) {
  for (const dir of [env.DEZZI_AGENT_HOME, env.HOME]) if (typeof dir === "string" && path.isAbsolute(dir)) return dir
  return os.homedir()
}

/**
 * The login shell's PATH, once per process. A marker around the value keeps
 * whatever a profile prints from being read as part of it.
 */
export function loginShellPath(env = process.env, { timeoutMs = LOGIN_SHELL_TIMEOUT_MS } = {}) {
  loginPathPromise ??= new Promise((resolve) => {
    const shell = typeof env.SHELL === "string" && path.isAbsolute(env.SHELL) ? env.SHELL : "/bin/zsh"
    const marker = "__DEZZI_PATH__"
    let settled = false
    let timer = null
    const done = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    try {
      const child = execFile(
        shell,
        ["-ilc", `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`],
        // In the person's home, not this process's folder (the project): an
        // interactive shell's hooks (direnv, autoenv, dotenv plugins) read
        // and run files from where it starts. SIGKILL on timeout, because an
        // interactive shell ignores SIGTERM and would outlive it.
        { cwd: shellHome(env), env: { ...env, TERM: "dumb" }, encoding: "utf8", maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          const match = typeof stdout === "string" ? stdout.match(new RegExp(`${marker}(.*?)${marker}`, "s")) : null
          done(!error && match ? match[1].trim() : null)
        }
      )
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          try {
            child.kill("SIGKILL")
          } catch {
            /* already gone */
          }
          done(null)
        }, timeoutMs)
        timer.unref?.()
      }
      child.stdin?.end()
    } catch {
      done(null)
    }
  })
  return loginPathPromise
}

/** For tests: forget the cached login shell PATH. */
export function resetLoginShellPath() {
  loginPathPromise = null
}

/**
 * The environment agents are found on and started with (R9). Never throws.
 * `askShell` is the login shell lookup, a seam for tests.
 */
export async function agentEnvironment(env = process.env, { extraDirs = [], askShell = loginShellPath } = {}) {
  const realHome = typeof env.DEZZI_AGENT_HOME === "string" && env.DEZZI_AGENT_HOME ? env.DEZZI_AGENT_HOME : null
  const home = realHome ?? env.HOME ?? os.homedir()
  const own = String(env.PATH ?? "").split(path.delimiter).filter(Boolean)
  const dirs = [...own]
  const add = (dir) => {
    if (dir && path.isAbsolute(dir) && !dirs.includes(dir)) dirs.push(dir)
  }
  for (const dir of [...AGENT_DIRS, ...extraDirs]) add(dir.startsWith("~/") ? path.join(home, dir.slice(2)) : dir)
  if (!own.includes("/usr/local/bin") && !own.includes("/opt/homebrew/bin")) {
    let shellPath = null
    try {
      shellPath = await askShell(env)
    } catch {
      shellPath = null
    }
    for (const dir of String(shellPath ?? "").split(path.delimiter)) add(dir)
  }
  const out = { ...env, PATH: dirs.join(path.delimiter) }
  if (realHome) out.HOME = realHome
  return out
}

/** A path the agent reported, relative to the project, or null when it is outside. */
function relativeTo(roots, p) {
  if (typeof p !== "string" || !p) return null
  if (!path.isAbsolute(p)) {
    const normal = path.posix.normalize(p.split(path.sep).join("/"))
    return normal.startsWith("../") || normal === ".." ? null : normal
  }
  for (const root of roots) {
    const rel = path.relative(root, p)
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/")
  }
  return null
}

/** `text` cut to MAX_RUN_BRIEF_BYTES (UTF-8), with a line that says so. */
function capRunText(text, what) {
  const value = typeof text === "string" ? text : ""
  if (Buffer.byteLength(value, "utf8") <= MAX_RUN_BRIEF_BYTES) return value
  return `${Buffer.from(value, "utf8").subarray(0, MAX_RUN_BRIEF_BYTES).toString("utf8")}\n\n[cut: the ${what} was longer than ${MAX_RUN_BRIEF_BYTES / 1024} KB]`
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `folder` where it stands as a whole path, not as the start of a longer name (`/p` in `/p-2`). */
const wholePath = (folder) => new RegExp(`${escapeRegExp(folder)}(?![\\w\\-/\\\\]|\\.\\w)`, "g")

/**
 * `text` with every absolute path under a project root written relative to
 * it, the bare root as ".", and then the person's home folder as "~": views
 * carry no absolute path (see the top of this file), and an agent's words and
 * tool titles name both.
 */
function relativeText(roots, text, homes = []) {
  let out = String(text ?? "")
  for (const root of roots) {
    if (!root || root.length < 2) continue
    out = out.split(`${root}${path.sep}`).join("").replace(wholePath(root), ".")
  }
  for (const home of homes) out = out.split(`${home}${path.sep}`).join(`~${path.sep}`).replace(wholePath(home), "~")
  return out
}

/** File kinds: the live form and the step form, each before the call's path. */
const FILE_WORDS = Object.freeze({
  read: ["Reading", "Read"],
  edit: ["Editing", "Edit"],
  delete: ["Deleting", "Delete"],
  move: ["Moving", "Move"],
})
/** Kinds whose words name no file. */
const KIND_WORDS = Object.freeze({
  search: ["Searching the project", "Search the project"],
  fetch: ["Fetching a page", "Fetch a page"],
})
/**
 * Tool names we know, matched on the name's end so a server prefix
 * ("dezzi-run_") does not matter. Kept short on purpose: any other name
 * reads "Using {name}" as the agent wrote it.
 */
const NAMED_TOOLS = Object.freeze([
  ["resolve_change", "Reporting the result to Dezzi", "Report the result to Dezzi"],
  ["get_change", "Reading the change", "Read the change"],
  ["update_change", "Reporting progress", "Report progress"],
  ["tool_find", "Loading tools", "Load tools"],
  ["skill", "Loading a skill", "Load a skill"],
  ["todowrite", "Planning the work", "Plan the work"],
])

/** `name` ends with `end` as a whole word: `dezzi-run_resolve_change`, not `myskill`. */
function endsWithName(name, end) {
  const lower = name.toLowerCase()
  if (!lower.endsWith(end)) return false
  const before = lower.slice(0, -end.length)
  return before === "" || /[^a-z0-9]$/.test(before)
}

/**
 * What a designer reads for one tool call, in two forms: `live` for the run
 * card's second line while the call is in progress ("Reading src/App.jsx"),
 * or null when there is nothing to say yet, and `step` for its line in the
 * log ("Read src/App.jsx"), status-neutral because the row carries a check or
 * a cross. Pure: `call` is a run view's tool call, `roots` the project's
 * roots, `homes` the folders written as "~".
 *
 * The agent's own title wins when it reads as words (it has whitespace and
 * is not just one of the call's paths): "Editing src/App.jsx", "Loaded 14
 * tools". CloudCode titles a call with its tool's name ("read", "bash",
 * "dezzi-run_resolve_change"), then with a bare path or "", so those
 * are put in words from the call's kind, paths and command instead.
 */
export function toolCallWords(call, { roots = [], homes = [] } = {}) {
  const kind = typeof call?.kind === "string" ? call.kind : "other"
  const title = relativeText(roots, typeof call?.title === "string" ? call.title : "", homes).trim()
  const paths = []
  for (const p of [...(call?.locations ?? []).map((l) => l?.path), ...(call?.diffs ?? []).map((d) => d?.path)]) {
    if (typeof p !== "string" || !p) continue
    let shown = relativeTo(roots, p) ?? relativeText(roots, p, homes)
    // Views carry no absolute path: one outside the project and the home folder is not named.
    if (path.isAbsolute(shown)) shown = "a file outside the project"
    if (!paths.includes(shown)) paths.push(shown)
  }
  const words = (live, step) => ({ live: live ? cut(live, ACTIVITY_LIMIT) : null, step: cut(step, TITLE_LIMIT) })
  if (/\s/.test(title) && !paths.includes(title)) return words(title, title)
  const file = FILE_WORDS[kind]
  if (file) {
    // A bare-path title (CloudCode's result label) names the file when no location does.
    if (paths.length === 0 && title && /[/.]/.test(title) && !/\s/.test(title)) paths.push(title)
    const [doing, does] = file
    if (paths.length === 0) return words(call?.status === "pending" ? null : `${doing} a file`, `${does} a file`)
    const more = paths.length - 1
    const target = more === 0 ? paths[0] : more === 1 ? `${paths[0]} and 1 more file` : `${paths[0]} and ${more} more files`
    return words(`${doing} ${target}`, `${does} ${target}`)
  }
  if (kind === "execute") {
    const command = relativeText(roots, typeof call?.command === "string" ? call.command : "", homes).trim()
    return command ? words(`Running ${command}`, `Run ${command}`) : words("Running a command", "Run a command")
  }
  if (KIND_WORDS[kind]) return words(...KIND_WORDS[kind])
  if (title) {
    const named = NAMED_TOOLS.find(([end]) => endsWithName(title, end))
    return named ? words(named[1], named[2]) : words(`Using ${title}`, `Use ${title}`)
  }
  return words(null, "Use a tool")
}

/** The agent's words as one plain paragraph: no fences, headings, emphasis or list marks. */
export function plainText(markdown) {
  return String(markdown ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

/** Opaque stable id for a discovered project folder, so raw paths never cross to the browser. */
function projectOpaqueId(realPath) {
  return `proj_${crypto.createHash("sha256").update(realPath).digest("hex").slice(0, 12)}`
}

/** Opaque stable id for a discovered project section/group, so raw internal IDs never cross to the browser. */
function groupOpaqueId(projectPath, realGroupId) {
  return `grp_${crypto.createHash("sha256").update(`${projectPath}\0${realGroupId}`).digest("hex").slice(0, 12)}`
}

function normalizeWorktree(raw) {
  if (typeof raw !== "string") return ""
  const trimmed = raw.trim()
  if (!trimmed || !path.isAbsolute(trimmed) || trimmed.includes("\0")) return ""
  return trimmed.replace(/\/+$/, "") || "/"
}

function safeNativeRoot(dir) {
  try {
    return nativeRoot(dir)
  } catch {
    return dir
  }
}

function safeBareCommand(cmd) {
  if (typeof cmd !== "string") return null
  const trimmed = cmd.trim()
  if (!trimmed || trimmed.includes("/") || trimmed.includes("\\")) return null
  return trimmed
}

function sanitizeSentItems(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (out.length >= MAX_SENT_ITEMS) break
    if (!item || typeof item !== "object") continue
    const text = typeof item.text === "string" ? item.text.replace(/\s+/g, " ").trim().slice(0, MAX_SENT_ITEM_CHARS) : ""
    if (!text) continue
    const kind = SENT_ITEM_KINDS.has(item.kind) ? item.kind : "note"
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 80) : null
    out.push({ ...(id ? { id } : {}), kind, text })
  }
  return out
}

async function mapWithConcurrency(list, limit, fn) {
  const results = new Array(list.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const idx = next++
      results[idx] = await fn(list[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

function expandSessionUrlTemplate(template, { sessionId, cwd }, { allowCustomSchemes = false } = {}) {
  if (typeof template !== "string" || !template.trim() || !sessionId) return null
  const dir = typeof cwd === "string" ? cwd : ""
  const expanded = template
    .trim()
    .replaceAll("{sessionId}", encodeURIComponent(sessionId))
    .replaceAll("{cwd}", encodeURIComponent(dir))
    .replaceAll("{cwdBase64}", Buffer.from(dir, "utf8").toString("base64url"))
  return safeSessionUrl(expanded, { allowCustomSchemes })
}

function loopbackHttpBase(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null
  try {
    const parsed = new URL(raw.trim())
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !isLoopbackHost(parsed.hostname)) return null
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return null
  }
}

function browserOrigin(baseUrl) {
  try {
    const parsed = new URL(baseUrl)
    if (parsed.hostname === "127.0.0.1") parsed.hostname = "localhost"
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return baseUrl
  }
}

function openCodeHeaders(env) {
  const headers = { accept: "application/json" }
  const password = typeof env?.OPENCODE_SERVER_PASSWORD === "string" ? env.OPENCODE_SERVER_PASSWORD : ""
  if (password) {
    const user = typeof env?.OPENCODE_SERVER_USERNAME === "string" && env.OPENCODE_SERVER_USERNAME ? env.OPENCODE_SERVER_USERNAME : "opencode"
    headers.authorization = `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`
  }
  return headers
}

function isTempPath(dir) {
  const normalized = dir.replace(/\/+$/, "") || "/"
  return TEMP_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
}

function isUsableProjectDir(dir, home, { allowTemp = false, allowHome = false } = {}) {
  if (typeof dir !== "string" || !dir || !path.isAbsolute(dir) || dir.includes("\0")) return false
  const normalized = dir.replace(/\/+$/, "") || "/"
  if (normalized === "/") return false
  if (home && normalized === home) return allowHome
  if (!allowTemp && isTempPath(normalized)) return false
  if (SYSTEM_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))) return false
  const parts = normalized.split(path.sep)
  if (parts.includes("node_modules") || parts.includes(".git")) return false
  if (home && normalized.startsWith(`${home}${path.sep}`)) {
    const first = normalized.slice(home.length + 1).split(path.sep)[0] ?? ""
    if (first.startsWith(".") || first === "Library") return false
  }
  return true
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

/**
 * Finds listening TCP ports and PIDs owned by a local process matching
 * `commandName`, plus a PID → ports index for every listening TCP process in
 * one bounded `lsof` call.
 */
function listeningProcessesForCommand(commandName) {
  const empty = { pids: [], ports: [], portsByPid: new Map(), pidByPort: new Map() }
  if (!commandName || process.platform === "win32") return Promise.resolve(empty)
  const wanted = path.basename(commandName).toLowerCase()
  return new Promise((resolve) => {
    try {
      execFile("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], { timeout: 600, encoding: "utf8", maxBuffer: 512 * 1024 }, (error, stdout) => {
        if (error && !stdout) {
          resolve(empty)
          return
        }
        const pids = new Set()
        const ports = new Set()
        const portsByPid = new Map()
        const pidByPort = new Map()
        let currentPid = null
        let matched = false
        for (const line of String(stdout ?? "").split(/\r?\n/)) {
          if (line.startsWith("p")) {
            const parsed = Number(line.slice(1))
            currentPid = Number.isInteger(parsed) && parsed > 0 ? parsed : null
            matched = false
          } else if (line.startsWith("c")) {
            const proc = line.slice(1).toLowerCase()
            matched = proc === wanted || proc.startsWith(`${wanted}-`)
            if (matched && currentPid) pids.add(currentPid)
          } else if (line.startsWith("n")) {
            const port = Number(/:(\d+)$/.exec(line.slice(1))?.[1])
            if (Number.isInteger(port) && port > 0 && port < 65536) {
              if (currentPid) {
                let list = portsByPid.get(currentPid)
                if (!list) {
                  list = []
                  portsByPid.set(currentPid, list)
                }
                if (!list.includes(port)) list.push(port)
                if (!pidByPort.has(port)) pidByPort.set(port, currentPid)
              }
              if (matched && ports.size < 8) {
                ports.add(port)
              }
            }
          }
        }
        resolve({ pids: [...pids], ports: [...ports], portsByPid, pidByPort })
      })
    } catch {
      resolve(empty)
    }
  })
}

/**
 * Scans `${XDG_STATE_HOME || ~/.local/state}/<cmd>/run/` for live Unix peer
 * sockets (`peer-<pid>.sock`) where `<pid>` is alive and the entry is a socket.
 */
function peerSocketsForCommand(commandName, env, primaryHome) {
  if (!commandName || process.platform === "win32") return []
  const cmd = path.basename(commandName)
  if (!cmd || cmd === "." || cmd === "..") return []
  const stateHome =
    typeof env?.XDG_STATE_HOME === "string" && path.isAbsolute(env.XDG_STATE_HOME)
      ? env.XDG_STATE_HOME
      : primaryHome
        ? path.join(primaryHome, ".local", "state")
        : null
  if (!stateHome) return []
  const runDir = path.join(stateHome, cmd, "run")
  let entries
  try {
    entries = fs.readdirSync(runDir)
  } catch {
    return []
  }
  const found = []
  for (const name of entries) {
    const match = /^peer-(\d+)\.sock$/.exec(name)
    if (!match) continue
    const pid = Number(match[1])
    if (!Number.isInteger(pid) || pid <= 0) continue
    try {
      process.kill(pid, 0)
    } catch {
      continue
    }
    const socketPath = path.join(runDir, name)
    let stat
    try {
      stat = fs.statSync(socketPath)
    } catch {
      continue
    }
    if (!stat.isSocket()) continue
    found.push({ pid, socketPath, mtimeMs: stat.mtimeMs || 0 })
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return found.slice(0, 12).map(({ pid, socketPath }) => ({ pid, socketPath }))
}

/** Finds listening TCP ports owned by `pid` or its direct child processes (handles shell-wrapped CLIs). */
function listeningPortsForPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || process.platform === "win32") return Promise.resolve([])
  return new Promise((resolve) => {
    try {
      execFile("pgrep", ["-P", String(pid)], { timeout: 300, encoding: "utf8" }, (_err, childOut) => {
        const pids = [pid]
        for (const line of String(childOut ?? "").split(/\r?\n/)) {
          const child = Number(line.trim())
          if (Number.isInteger(child) && child > 0 && !pids.includes(child)) pids.push(child)
        }
        execFile("lsof", ["-nP", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-F", "n"], { timeout: 500, encoding: "utf8" }, (error, stdout) => {
          if (error && !stdout) {
            resolve([])
            return
          }
          const ports = new Set()
          for (const line of String(stdout ?? "").split(/\r?\n/)) {
            if (!line.startsWith("n")) continue
            const port = Number(/:(\d+)$/.exec(line.slice(1))?.[1])
            if (Number.isInteger(port) && port > 0 && port < 65536) ports.add(port)
          }
          resolve([...ports])
        })
      })
    } catch {
      resolve([])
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

function formatEffortName(value) {
  const s = String(value ?? "").trim()
  if (!s) return "Default"
  return s.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase())
}

function configOptionRank(opt) {
  if (opt.category === "model" || opt.id === "model") return 0
  if (opt.category === "thought_level" || EFFORT_ID_RE.test(opt.id)) return 1
  return 2
}

/**
 * Turns raw ACP `configOptions` into UI-ready harness controls:
 *   - filters auto-approve modes (Agent may governs permission policy);
 *   - splits `<base>/<variant>` model suffixes into a separate Effort control
 *     when the harness does not already advertise a dedicated thought_level option;
 *   - orders Model, Effort, then any remaining harness options.
 */
export function formatUiConfigOptions(rawOptions) {
  if (!Array.isArray(rawOptions) || rawOptions.length === 0) return []
  const items = rawOptions.map((opt) => ({
    ...opt,
    options: Array.isArray(opt.options) ? opt.options.map((choice) => ({ ...choice })) : undefined,
  }))
  const hasEffort = items.some((opt) => opt.category === "thought_level" || EFFORT_ID_RE.test(opt.id))
  let syntheticEffort = null
  const out = []

  for (const opt of items) {
    if (opt.type === "boolean") {
      out.push({
        id: opt.id,
        name: opt.name,
        description: opt.description ?? null,
        category: opt.category ?? null,
        type: "boolean",
        currentValue: opt.currentValue === true,
      })
      continue
    }
    if (!Array.isArray(opt.options) || opt.options.length === 0) continue
    const isMode = opt.category === "mode" || opt.id === "mode"
    let choices = isMode ? opt.options.filter((choice) => !isAutoMode({ id: choice.value, name: choice.name })) : opt.options
    let currentValue = opt.currentValue

    const isModel = opt.category === "model" || opt.id === "model"
    if (isModel && !hasEffort) {
      const valueSet = new Set(choices.map((choice) => choice.value))
      const variantsByModel = {}
      const baseChoices = []
      for (const choice of choices) {
        const slash = choice.value.lastIndexOf("/")
        if (slash > 0) {
          const base = choice.value.slice(0, slash)
          const suffix = choice.value.slice(slash + 1)
          if (valueSet.has(base) && suffix && choice.name.toLowerCase().endsWith(`(${suffix.toLowerCase()})`)) {
            variantsByModel[base] ??= []
            variantsByModel[base].push({ value: suffix, name: formatEffortName(suffix) })
            continue
          }
        }
        baseChoices.push(choice)
      }
      if (Object.keys(variantsByModel).length > 0) {
        choices = baseChoices
        let currentVariant = ""
        if (typeof currentValue === "string") {
          const slash = currentValue.lastIndexOf("/")
          if (slash > 0) {
            const base = currentValue.slice(0, slash)
            const suffix = currentValue.slice(slash + 1)
            if (variantsByModel[base]?.some((entry) => entry.value === suffix)) {
              currentValue = base
              currentVariant = suffix
            }
          }
        }
        syntheticEffort = {
          id: "__variant",
          name: "Effort",
          description: "How much reasoning effort the model spends.",
          category: "thought_level",
          type: "select",
          currentValue: currentVariant,
          options: [],
          variantsByModel,
        }
      }
    }

    if (choices.length < 2) continue
    if (!choices.some((choice) => choice.value === currentValue)) currentValue = choices[0].value
    out.push({
      id: opt.id,
      name: opt.name,
      description: opt.description ?? null,
      category: opt.category ?? null,
      type: "select",
      currentValue,
      options: choices.map((choice) => ({
        value: choice.value,
        name: choice.name,
        ...(choice.description ? { description: choice.description } : {}),
        ...(choice.group ? { group: choice.group } : {}),
      })),
    })
  }
  if (syntheticEffort) out.push(syntheticEffort)
  return out.sort((a, b) => configOptionRank(a) - configOptionRank(b))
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
  const primaryHome = shellHome(env).replace(/[\\/]+$/, "") || os.homedir()
  const isolatedHome = isTempPath(primaryHome)
  const explicitOpenCodeBase =
    openCodeUrl === false || openCodeUrl === null
      ? false
      : openCodeUrl === true
        ? null
        : loopbackHttpBase(openCodeUrl) ?? loopbackHttpBase(env.OPENCODE_URL) ?? null
  const openCodeDiscoveryAllowed =
    explicitOpenCodeBase !== false && (openCodeUrl === true || explicitOpenCodeBase !== null || !agents)
  /** Cached OpenCode-compatible `/project` entries per cache key: `{ at, ttl, items, groupsByPath }`. */
  const openCodeProjectsCache = new Map()
  const openCodeProjectsPending = new Map()
  /** Server-side allowlist of discovered project folders per editor root: `root → Map<id, { path, name }>`. */
  const knownProjects = new Map()
  /** Server-side allowlist of discovered project sections/groups per editor root: `root → Map<id, { realId, projectPath, name }>`. */
  const knownGroups = new Map()

  function readProjectsStore() {
    try {
      const parsed = JSON.parse(fs.readFileSync(projectsFile(), "utf8"))
      if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !parsed.agents || typeof parsed.agents !== "object") return {}
      return parsed.agents
    } catch {
      return {}
    }
  }

  function sanitizeCachedGroups(raw) {
    if (!Array.isArray(raw)) return []
    const out = []
    for (const g of raw) {
      if (out.length >= MAX_CACHED_GROUPS) break
      if (!g || typeof g !== "object") continue
      const realId = typeof g.realId === "string" ? g.realId.trim() : ""
      const name = typeof g.name === "string" ? g.name.trim() : ""
      if (!realId || !name) continue
      out.push({ realId: realId.slice(0, 120), name: cut(name, 80) })
    }
    return out
  }

  function saveCachedProjects(agentId, items) {
    if (!agentId || !Array.isArray(items) || items.length === 0) return
    const kept = []
    for (const item of items) {
      if (kept.length >= MAX_CACHED_PROJECTS) break
      if (typeof item.path !== "string" || !item.path || !isExistingDir(item.path)) continue
      kept.push({
        path: item.path,
        name: item.name ?? null,
        hasMeta: Boolean(item.hasMeta),
        onRail: Boolean(item.onRail),
        railIndex: Number.isInteger(item.railIndex) ? item.railIndex : null,
        updatedAt: Number(item.updatedAt ?? 0) || 0,
        groups: sanitizeCachedGroups(item.groups),
      })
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
      .filter((item) => item && typeof item.path === "string" && isUsableProjectDir(item.path, primaryHome, { allowTemp, allowHome: Boolean(item.hasMeta || item.onRail) }))
      .map((item) => ({
        path: item.path,
        name: typeof item.name === "string" ? item.name : null,
        detail: null,
        hasMeta: Boolean(item.hasMeta || item.onRail),
        onRail: Boolean(item.onRail),
        railIndex: Number.isInteger(item.railIndex) ? item.railIndex : null,
        updatedAt: Number(item.updatedAt ?? 0) || 0,
        groups: sanitizeCachedGroups(item.groups),
      }))
  }

  async function isHealthyOpenCodeTarget(target) {
    const res = await requestOpenCodeJson({
      socketPath: target.socketPath,
      baseUrl: target.baseUrl,
      pathname: "/global/health",
      headers: target.headers,
      timeoutMs: 400,
    })
    return Boolean(res.ok && res.status === 200 && res.data && typeof res.data === "object" && res.data.healthy === true)
  }

  /**
   * Every healthy OpenCode-compatible target for `agentId` (Unix peer sockets
   * and loopback TCP listeners), ordered: explicit / peer sockets / 4096 / agentPid / command ports.
   */
  async function healthyOpenCodeTargets({ agentId = null, command = null, agentPid = null, requireHealth = true } = {}) {
    if (!openCodeDiscoveryAllowed) return []
    const headers = openCodeHeaders(env)
    if (typeof explicitOpenCodeBase === "string") {
      const target = {
        key: `http:${explicitOpenCodeBase}`,
        socketPath: null,
        baseUrl: explicitOpenCodeBase,
        webBaseUrl: browserOrigin(explicitOpenCodeBase),
        headers,
        pid: null,
      }
      if (!requireHealth) return [target]
      return (await isHealthyOpenCodeTarget(target)) ? [target] : []
    }
    const cmd =
      command ||
      KNOWN_AGENTS.find((agent) => agent.id === agentId)?.command ||
      agents?.find((agent) => agent.id === agentId)?.command ||
      null
    const [pidPorts, cmdProc] = await Promise.all([
      agentPid ? listeningPortsForPid(agentPid) : Promise.resolve([]),
      cmd ? listeningProcessesForCommand(cmd) : Promise.resolve({ pids: [], ports: [], portsByPid: new Map(), pidByPort: new Map() }),
    ])
    const sockets = cmd ? peerSocketsForCommand(cmd, env, primaryHome) : []
    const candidates = []
    const seenKeys = new Set()
    const push = (target) => {
      if (seenKeys.has(target.key)) return
      seenKeys.add(target.key)
      candidates.push(target)
    }

    for (const sock of sockets) {
      const ports = cmdProc.portsByPid.get(sock.pid) ?? []
      const webBaseUrl = ports[0] ? `http://localhost:${ports[0]}` : null
      push({
        key: `unix:${sock.socketPath}`,
        socketPath: sock.socketPath,
        baseUrl: null,
        webBaseUrl,
        headers,
        pid: sock.pid,
      })
    }

    const orderedPorts = isolatedHome ? [...new Set(pidPorts)] : [...new Set([4096, ...pidPorts, ...cmdProc.ports])]
    for (const port of orderedPorts) {
      const baseUrl = `http://127.0.0.1:${port}`
      push({
        key: `http:${baseUrl}`,
        socketPath: null,
        baseUrl,
        webBaseUrl: browserOrigin(baseUrl),
        headers,
        pid: cmdProc.pidByPort.get(port) ?? null,
      })
    }

    const checks = await Promise.all(candidates.map(async (target) => ((await isHealthyOpenCodeTarget(target)) ? target : null)))
    const healthy = checks.filter(Boolean)
    const socketPids = new Set(healthy.filter((t) => t.socketPath && t.pid).map((t) => t.pid))
    const socketWebUrls = new Set(healthy.filter((t) => t.socketPath && t.webBaseUrl).map((t) => t.webBaseUrl))
    return healthy.filter((t) => {
      if (t.socketPath) return true
      if (t.pid && socketPids.has(t.pid)) return false
      if (t.webBaseUrl && socketWebUrls.has(t.webBaseUrl)) return false
      return true
    })
  }

  async function fetchProjectGroups(target, dir) {
    const res = await requestOpenCodeJson({
      socketPath: target.socketPath,
      baseUrl: target.baseUrl,
      pathname: `/group?directory=${encodeURIComponent(dir)}`,
      headers: target.headers,
      timeoutMs: OPENCODE_GROUPS_TIMEOUT_MS,
    })
    if (!res.ok || !Array.isArray(res.data)) return []
    return res.data
      .filter((g) => g && typeof g === "object" && !g.timeArchived && !g.time_archived && typeof g.id === "string" && g.id.trim() && typeof g.name === "string" && g.name.trim())
      .map((g, index) => {
        const rawOrder = g.order ?? g.sort_order
        const order = rawOrder !== undefined && rawOrder !== null && Number.isFinite(Number(rawOrder)) ? Number(rawOrder) : index
        return { realId: g.id.trim(), name: cut(g.name.trim(), 80), order, index }
      })
      .sort((a, b) => a.order - b.order || a.index - b.index)
      .map(({ realId, name }) => ({ realId, name }))
  }

  async function attachGroupsFromServer(target, items, extraDirs = []) {
    const selected = []
    const seen = new Set()
    const pickItem = (item) => {
      if (selected.length >= MAX_GROUP_FETCH_PROJECTS) return
      const key = safeNativeRoot(item.path)
      if (seen.has(key) || !isExistingDir(item.path)) return
      seen.add(key)
      selected.push({ dir: item.path, key, item })
    }
    // 1. All left-rail projects first
    for (const item of items) {
      if (item.onRail) pickItem(item)
    }
    // 2. Projects matching or enclosing the current app
    const normExtra = extraDirs.map((dir) => safeNativeRoot(normalizeWorktree(dir))).filter(Boolean)
    for (const item of items) {
      const norm = safeNativeRoot(item.path)
      if (normExtra.some((dir) => dir === norm || dir.startsWith(`${norm}${path.sep}`))) pickItem(item)
    }
    // 3. Remaining top discovered projects (named/icon first)
    for (const item of items) pickItem(item)
    // 4. Current app itself if not already listed
    for (const dir of normExtra) {
      if (selected.length >= MAX_GROUP_FETCH_PROJECTS) break
      if (seen.has(dir) || !isExistingDir(dir)) continue
      seen.add(dir)
      selected.push({ dir, key: dir, item: null })
    }

    const groupsByPath = new Map()
    await mapWithConcurrency(selected, GROUP_FETCH_CONCURRENCY, async (entry) => {
      const groups = await fetchProjectGroups(target, entry.dir)
      if (entry.item) entry.item.groups = groups
      if (groups.length > 0) groupsByPath.set(entry.key, groups)
    })
    return groupsByPath
  }

  async function readProjectsFromServer(target, { allowTemp = false, includeGroups = false, extraDirs = [], timeoutMs = OPENCODE_PROJECTS_TIMEOUT_MS } = {}) {
    try {
      const [workspacesRes, projectsRes] = await Promise.all([
        requestOpenCodeJson({
          socketPath: target.socketPath,
          baseUrl: target.baseUrl,
          pathname: "/global/preference/workspaces",
          headers: target.headers,
          timeoutMs,
        }),
        requestOpenCodeJson({
          socketPath: target.socketPath,
          baseUrl: target.baseUrl,
          pathname: "/project",
          headers: target.headers,
          timeoutMs,
        }),
      ])

      const projectList = projectsRes.ok && Array.isArray(projectsRes.data) ? projectsRes.data : null
      const rawWorkspaceList = Array.isArray(workspacesRes.data?.data?.list)
        ? workspacesRes.data.data.list
        : Array.isArray(workspacesRes.data?.list)
          ? workspacesRes.data.list
          : null
      const workspaceList = workspacesRes.ok && rawWorkspaceList && rawWorkspaceList.length > 0 ? rawWorkspaceList : null

      if (!projectList && !workspaceList) return null

      // Index `/project` entries by normalized worktree (and resolved nativeRoot when present on disk).
      const byWorktree = new Map()
      const parsedProjects = []
      for (const entry of projectList ?? []) {
        if (!entry || typeof entry !== "object") continue
        const worktree = normalizeWorktree(entry.worktree)
        if (!worktree) continue
        const customName = typeof entry.name === "string" && entry.name.trim() ? cut(entry.name.trim(), 80) : null
        const icon = entry.icon ?? null
        const sandboxes = Array.isArray(entry.sandboxes) ? entry.sandboxes.filter((s) => typeof s === "string" && s.trim()) : []
        const hasMeta = Boolean(customName || icon)
        const updatedAt = Number(entry.time?.updated ?? entry.time?.created ?? 0) || 0
        const record = { worktree, customName, icon, sandboxes, hasMeta, updatedAt }
        parsedProjects.push(record)
        if (!byWorktree.has(worktree)) byWorktree.set(worktree, record)
        if (isExistingDir(worktree)) {
          const real = safeNativeRoot(worktree)
          if (!byWorktree.has(real)) byWorktree.set(real, record)
        }
      }

      const seenPaths = new Set()
      const markSeen = (dir) => {
        seenPaths.add(dir)
        if (isExistingDir(dir)) seenPaths.add(safeNativeRoot(dir))
      }
      const isSeen = (dir) => seenPaths.has(dir) || (isExistingDir(dir) && seenPaths.has(safeNativeRoot(dir)))

      const railItems = []
      if (workspaceList) {
        let railIndex = 0
        for (const ws of workspaceList) {
          const rawPath = typeof ws === "string" ? ws : typeof ws?.worktree === "string" ? ws.worktree : ""
          const worktree = normalizeWorktree(rawPath)
          if (!worktree || isSeen(worktree)) continue
          if (!isUsableProjectDir(worktree, primaryHome, { allowTemp, allowHome: true })) continue
          const matched = byWorktree.get(worktree) ?? (isExistingDir(worktree) ? byWorktree.get(safeNativeRoot(worktree)) : null) ?? null
          const wsName = typeof ws?.name === "string" && ws.name.trim() ? cut(ws.name.trim(), 80) : null
          const name = matched?.customName || wsName || (primaryHome && worktree === primaryHome ? "Home" : null)
          markSeen(worktree)
          railItems.push({
            path: worktree,
            name,
            detail: null,
            icon: matched?.icon ?? null,
            sandboxes: matched?.sandboxes ?? [],
            hasMeta: true,
            onRail: true,
            railIndex: railIndex++,
            updatedAt: matched?.updatedAt ?? 0,
            groups: [],
          })
        }
      }

      const otherItems = []
      for (const entry of parsedProjects) {
        if (isSeen(entry.worktree)) continue
        if (!isUsableProjectDir(entry.worktree, primaryHome, { allowTemp, allowHome: entry.hasMeta })) continue
        const name = entry.customName || (primaryHome && entry.worktree === primaryHome ? "Home" : null)
        markSeen(entry.worktree)
        otherItems.push({
          path: entry.worktree,
          name,
          detail: null,
          icon: entry.icon,
          sandboxes: entry.sandboxes,
          hasMeta: entry.hasMeta,
          onRail: false,
          railIndex: null,
          updatedAt: entry.updatedAt,
          groups: [],
        })
      }
      // Named/icon sidebar projects first (newest first), then remaining projects by recency.
      otherItems.sort((a, b) => Number(b.hasMeta) - Number(a.hasMeta) || b.updatedAt - a.updatedAt)

      const items = [...railItems, ...otherItems]
      let railExisting = 0
      let metaExisting = 0
      for (const item of items) {
        if (item.onRail) {
          if (railExisting < 20 && isExistingDir(item.path)) railExisting += 1
        } else if (item.hasMeta) {
          if (metaExisting < 20 && isExistingDir(item.path)) metaExisting += 1
        }
      }
      // Prefer targets with left-rail workspaces or named/icon existing projects over orphan temp-folder servers.
      const score = (railExisting > 0 ? 100_000 + railExisting * 1_000 : 0) + metaExisting * 1_000 + Math.min(items.length, 500) + (target.socketPath ? 1 : 0)
      const groupsByPath = includeGroups && items.length > 0 ? await attachGroupsFromServer(target, items, extraDirs) : new Map()
      return { target, items, groupsByPath, score }
    } catch {
      return null
    }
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

  function rememberGroup(root, id, entry) {
    let map = knownGroups.get(root)
    if (!map) {
      if (knownGroups.size >= 50) knownGroups.delete(knownGroups.keys().next().value)
      map = new Map()
      knownGroups.set(root, map)
    }
    map.set(id, entry)
  }

  async function resolveLocalServer({ agentId, command } = {}) {
    if (!openCodeDiscoveryAllowed) return null
    if (SEPARATE_STORE_AGENTS.has(agentId) && typeof explicitOpenCodeBase !== "string") return null
    const targets = await healthyOpenCodeTargets({ agentId, command, requireHealth: true })
    if (targets.length === 0) return null
    if (targets.length === 1) {
      const target = targets[0]
      return { socketPath: target.socketPath, baseUrl: target.baseUrl, webBaseUrl: target.webBaseUrl, headers: target.headers, pid: target.pid }
    }
    const scored = await Promise.all(
      targets.map(async (target) => {
        const info = await readProjectsFromServer(target, { allowTemp: false, includeGroups: false, timeoutMs: 1_200 })
        return { target, score: info ? info.score : target.socketPath ? 1 : 0 }
      })
    )
    scored.sort((a, b) => b.score - a.score)
    const best = scored[0].target
    return { socketPath: best.socketPath, baseUrl: best.baseUrl, webBaseUrl: best.webBaseUrl, headers: best.headers, pid: best.pid }
  }

  async function fetchOpenCodeProjects({ allowTemp = false, agentId = null, agentPid = null, extraDirs = [], force = false } = {}) {
    if (!openCodeDiscoveryAllowed) return { items: [], groupsByPath: new Map() }
    const cacheKey = typeof explicitOpenCodeBase === "string" ? explicitOpenCodeBase : `${agentId ?? ""}:${allowTemp}`
    const now = Date.now()
    const cached = openCodeProjectsCache.get(cacheKey)
    if (!force && cached && now - cached.at < cached.ttl) {
      const groupsByPath = cached.groupsByPath ?? new Map()
      if (cached.target && extraDirs.length > 0) {
        const missing = extraDirs
          .map((dir) => safeNativeRoot(normalizeWorktree(dir)))
          .filter((dir) => dir && !groupsByPath.has(dir) && !cached.checkedExtra?.has(dir) && isExistingDir(dir))
        if (missing.length > 0) {
          cached.checkedExtra ??= new Set()
          await Promise.all(
            missing.map(async (dir) => {
              cached.checkedExtra.add(dir)
              const groups = await fetchProjectGroups(cached.target, dir)
              if (groups.length > 0) groupsByPath.set(dir, groups)
            })
          )
        }
      }
      return { items: cached.items, groupsByPath }
    }
    if (!force && openCodeProjectsPending.has(cacheKey)) {
      return openCodeProjectsPending.get(cacheKey)
    }
    const task = (async () => {
      try {
        const targets = await healthyOpenCodeTargets({ agentId, agentPid, requireHealth: typeof explicitOpenCodeBase !== "string" })
        const results = (await Promise.all(targets.map((target) => readProjectsFromServer(target, { allowTemp, includeGroups: false })))).filter(Boolean)
        results.sort((a, b) => b.score - a.score)
        const best = results[0]
        if (best && best.items.length > 0) {
          const groupsByPath = await attachGroupsFromServer(best.target, best.items, extraDirs)
          const checkedExtra = new Set(extraDirs.map((dir) => safeNativeRoot(normalizeWorktree(dir))).filter(Boolean))
          openCodeProjectsCache.set(cacheKey, { at: Date.now(), ttl: OPENCODE_PROJECTS_TTL_MS, items: best.items, groupsByPath, target: best.target, checkedExtra })
          if (agentId && !allowTemp) saveCachedProjects(agentId, best.items)
          return { items: best.items, groupsByPath }
        }
        const fromDisk = agentId ? readCachedProjects(agentId, { allowTemp }) : []
        openCodeProjectsCache.set(cacheKey, { at: Date.now(), ttl: OPENCODE_MISS_TTL_MS, items: fromDisk, groupsByPath: new Map() })
        return { items: fromDisk, groupsByPath: new Map() }
      } catch {
        const fromDisk = agentId ? readCachedProjects(agentId, { allowTemp }) : []
        openCodeProjectsCache.set(cacheKey, { at: Date.now(), ttl: OPENCODE_MISS_TTL_MS, items: fromDisk, groupsByPath: new Map() })
        return { items: fromDisk, groupsByPath: new Map() }
      } finally {
        openCodeProjectsPending.delete(cacheKey)
      }
    })()
    openCodeProjectsPending.set(cacheKey, task)
    return task
  }

  async function probeOpenCodeSession(sessionId, cwd, agentId = null, agentPid = null) {
    if (!openCodeDiscoveryAllowed || !sessionId) return null
    const targets = await healthyOpenCodeTargets({ agentId, agentPid, requireHealth: typeof explicitOpenCodeBase !== "string" })
    for (const target of targets) {
      const res = await requestOpenCodeJson({
        socketPath: target.socketPath,
        baseUrl: target.baseUrl,
        pathname: `/session/${encodeURIComponent(sessionId)}`,
        headers: target.headers,
        timeoutMs: OPENCODE_SESSION_TIMEOUT_MS,
      })
      if (!res.ok || !res.data || typeof res.data !== "object" || res.data.id !== sessionId) continue
      const webOrigin = target.webBaseUrl || target.baseUrl
      if (!webOrigin) continue
      const dir = typeof res.data.directory === "string" && res.data.directory.trim() ? res.data.directory.trim() : cwd
      const encodedDir = Buffer.from(dir, "utf8").toString("base64url")
      return safeSessionUrl(`${browserOrigin(webOrigin)}/${encodedDir}/session/${encodeURIComponent(sessionId)}`)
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
    if (userTemplate) {
      const url = expandSessionUrlTemplate(userTemplate, { sessionId, cwd }, { allowCustomSchemes: true })
      if (url) return url
    }
    if (!SEPARATE_STORE_AGENTS.has(agentId) || openCodeUrl) {
      const fromServer = await probeOpenCodeSession(sessionId, cwd, agentId, agentPid)
      if (fromServer) return fromServer
    }
    const knownTemplate = PUBLIC_SESSION_TEMPLATES[agentId]
    if (knownTemplate) {
      return expandSessionUrlTemplate(knownTemplate, { sessionId, cwd })
    }
    return null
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
    const raw = [{ path: root, name: null, detail: "Current app", isDefault: true, tier: 0, updatedAt: Number.MAX_SAFE_INTEGER, onRail: false, railIndex: null, groups: [] }]
    if (git.repoRoot && git.repoRoot !== root) {
      raw.push({ path: git.repoRoot, name: null, detail: "Repository root", isDefault: false, tier: 1, updatedAt: 0, onRail: false, railIndex: null, groups: [] })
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
        onRail: false,
        railIndex: null,
        groups: [],
      })
    }
    for (const entry of custom) {
      raw.push({ ...entry, isDefault: false, tier: 2, onRail: false, railIndex: null, groups: [] })
    }
    const allowTemp = isTempPath(root)
    const harnessCandidates = []
    let extraGroupsByPath = null
    if (agentId === "claude") {
      harnessCandidates.push(...readClaudeProjects(env, primaryHome, { allowTemp }))
    } else if (agentId === "codex") {
      harnessCandidates.push(...readCodexProjects(env, primaryHome, { allowTemp }))
    } else if (!SEPARATE_STORE_AGENTS.has(agentId) || openCodeUrl) {
      const oc = shared?.openCode ?? (await fetchOpenCodeProjects({ allowTemp, agentId, extraDirs: [root] }))
      const fromServer = Array.isArray(oc) ? oc : Array.isArray(oc?.items) ? oc.items : []
      extraGroupsByPath = oc?.groupsByPath instanceof Map ? oc.groupsByPath : null
      // Left-rail projects stay in their exact rail order; remaining projects
      // sort named/icon first, then related to current app, then recency.
      const prioritized = [...fromServer].sort((a, b) => {
        const oa = a.onRail ? 0 : 1
        const ob = b.onRail ? 0 : 1
        if (oa !== ob) return oa - ob
        if (a.onRail && b.onRail) return (a.railIndex ?? 0) - (b.railIndex ?? 0)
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
        harnessCandidates.push({
          ...entry,
          path: nativeRoot(entry.path),
          groups: Array.isArray(entry.groups) ? entry.groups : [],
        })
      }
    }
    for (const entry of harnessCandidates) {
      raw.push({
        ...entry,
        isDefault: false,
        tier: entry.onRail || entry.hasMeta ? 1 : relationRank(entry.path, root) <= 2 ? 2 : 3,
        onRail: Boolean(entry.onRail),
        railIndex: Number.isInteger(entry.railIndex) ? entry.railIndex : null,
        groups: Array.isArray(entry.groups) ? entry.groups : [],
      })
    }

    // Deduplicate by real path, keeping the highest-priority role while adopting
    // harness custom name, left-rail position, sidebar flag, and goal groups.
    const byPath = new Map()
    for (const item of raw) {
      const existing = byPath.get(item.path)
      if (!existing) {
        byPath.set(item.path, { ...item, groups: Array.isArray(item.groups) ? [...item.groups] : [] })
      } else {
        if (!existing.name && item.name) existing.name = item.name
        if (!existing.detail && item.detail) existing.detail = item.detail
        if (item.hasMeta) existing.hasMeta = true
        if (item.onRail) {
          existing.onRail = true
          if (existing.railIndex === null || existing.railIndex === undefined || (Number.isInteger(item.railIndex) && item.railIndex < existing.railIndex)) {
            existing.railIndex = item.railIndex
          }
        }
        if (Array.isArray(item.groups) && item.groups.length > 0 && existing.groups.length === 0) {
          existing.groups = [...item.groups]
        }
        if (item.tier < existing.tier) existing.tier = item.tier
      }
    }

    if (extraGroupsByPath) {
      for (const [dir, groups] of extraGroupsByPath) {
        const existing = byPath.get(dir)
        if (existing && existing.groups.length === 0 && Array.isArray(groups) && groups.length > 0) {
          existing.groups = [...groups]
        }
      }
    }

    const allItems = [...byPath.values()]
    const hasRail = allItems.some((item) => item.onRail)

    // Smart default:
    //   1. Exact match to `root` if it is on the rail (or a named/sidebar project when no rail exists),
    //   2. Else closest enclosing rail/sidebar project containing `root`,
    //   3. Else `root` itself.
    const currentItem = byPath.get(root)
    let defaultPath = root
    if (hasRail) {
      if (!currentItem?.onRail) {
        const enclosingRail = allItems
          .filter(
            (item) =>
              item.onRail &&
              item.path !== root &&
              item.path !== primaryHome &&
              root.startsWith(`${item.path}${path.sep}`)
          )
          .sort((a, b) => b.path.length - a.path.length)
        if (enclosingRail[0]) defaultPath = enclosingRail[0].path
      }
    } else if (currentItem && !currentItem.hasMeta) {
      const enclosing = allItems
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

    const ordered = allItems.sort((a, b) => {
      if (hasRail) {
        const oa = a.onRail ? 0 : 1
        const ob = b.onRail ? 0 : 1
        if (oa !== ob) return oa - ob
        if (a.onRail && b.onRail) return (a.railIndex ?? 0) - (b.railIndex ?? 0)
      }
      const da = a.path === defaultPath ? 0 : 1
      const db = b.path === defaultPath ? 0 : 1
      if (da !== db) return da - db
      const ma = a.hasMeta ? 0 : 1
      const mb = b.hasMeta ? 0 : 1
      if (ma !== mb) return ma - mb
      if (a.tier !== b.tier) return a.tier - b.tier
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    })

    const capped = ordered.slice(0, MAX_PROJECTS)
    // Always keep `Current app` accessible even if a user has > MAX_PROJECTS rail entries.
    if (currentItem && !capped.some((item) => item.path === root)) {
      capped[capped.length - 1] = currentItem
    }

    const looksLikeAbsPath = (value) => typeof value === "string" && (path.isAbsolute(value) || /^(\/|[A-Za-z]:[\\/])/.test(value))
    const list = capped.map((item) => {
      const rawGroups = Array.isArray(item.groups) ? item.groups : []
      const groups = []
      const seenGroupIds = new Set()
      for (const g of rawGroups) {
        if (!g || typeof g.realId !== "string" || !g.realId.trim() || typeof g.name !== "string" || !g.name.trim()) continue
        const realId = g.realId.trim()
        const rawGroupName = g.name.trim()
        const name = cut(looksLikeAbsPath(rawGroupName) ? "Section" : rawGroupName, 80)
        const gid = groupOpaqueId(item.path, realId)
        if (seenGroupIds.has(gid)) continue
        seenGroupIds.add(gid)
        rememberGroup(root, gid, { realId, projectPath: item.path, name })
        groups.push({ id: gid, name })
      }
      const rawItemName = typeof item.name === "string" ? item.name.trim() : ""
      const safeItemName = rawItemName && !looksLikeAbsPath(rawItemName) ? rawItemName : path.basename(item.path) || "Project"
      return {
        id: item.path === root ? "current" : projectOpaqueId(item.path),
        path: item.path,
        name: cut(safeItemName, 80),
        detail: item.detail ? cut(item.detail, 80) : null,
        isDefault: item.path === defaultPath,
        groups,
      }
    })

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
    return list.map(({ id, name, detail, isDefault, groups }) => ({ id, name, detail, isDefault, groups }))
  }

  async function resolveWorkspace(projectRoot, agentId, projectId) {
    const root = nativeRoot(projectRoot)
    if (projectId === undefined || projectId === null || projectId === "" || projectId === "current") {
      const known = knownProjects.get(root)?.get("current")
      return { ok: true, workspaceRoot: root, projectName: known?.name ?? (cut(path.basename(root) || "", 80) || null) }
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
    return { ok: true, workspaceRoot: found.path, projectName: found.name ?? (cut(path.basename(found.path) || "", 80) || null) }
  }

  async function resolveGroup(projectRoot, workspaceRoot, agentId, groupId) {
    if (groupId === undefined || groupId === null || groupId === "") {
      return { ok: true, groupId: null, groupName: null }
    }
    if (typeof groupId !== "string" || !GROUP_ID_RE.test(groupId)) {
      return { ok: false, status: 400, message: UNKNOWN_GROUP }
    }
    const root = nativeRoot(projectRoot)
    let found = knownGroups.get(root)?.get(groupId)
    if (!found) {
      await discoverProjects(root, agentId)
      found = knownGroups.get(root)?.get(groupId)
    }
    if (!found || found.projectPath !== workspaceRoot) {
      return { ok: false, status: 400, message: UNKNOWN_GROUP }
    }
    return { ok: true, groupId: found.realId, groupName: found.name }
  }

  function ensureRegistry() {
    if (registry) return Promise.resolve(registry)
    registryPromise ??= agentEnvironment(env, { extraDirs, askShell })
      .then((agentEnv) => {
        if (closed) throw new Error("The agent service is closed.")
        registry = createAgentRuns({
          ...runOptions,
          agents,
          env: agentEnv,
          extraDirs: [],
          resolveSessionUrl,
          resolveLocalServer,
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

  /** Safe, bare recovery command for actionable failure states; never an absolute path. */
  function recoveryCommandOf(view) {
    const code = typeof view.errorCode === "string" ? view.errorCode : null
    const catalogAgent = KNOWN_AGENTS.find((agent) => agent.id === view.agentId) ?? null
    const row = registry?.agents().find((agent) => agent.id === view.agentId) ?? null
    if (view.state === "needs-sign-in" || code === "needs-sign-in") {
      return safeBareCommand(catalogAgent?.cli || catalogAgent?.command || row?.command)
    }
    if (code === "blocked") {
      return safeBareCommand(catalogAgent?.command || row?.command)
    }
    if (code === "adapter" || (code === "missing-binary" && catalogAgent?.package && row?.adapter?.cliFound)) {
      const pkg = typeof catalogAgent?.package === "string" ? catalogAgent.package.trim() : ""
      return pkg && SAFE_PKG_RE.test(pkg) ? `npm install -g ${pkg}` : null
    }
    return null
  }

  /** The `run` of a change, contract 3.3. */
  function runView(view) {
    const roots = rootsOf(view)
    const chain = chainOf(view)
    const files = chain.length === 1 ? filesOf(view, roots) : [...new Set(chain.flatMap((one) => filesOf(one, roots)))].slice(0, MAX_FILES)
    const sentItems = Array.isArray(view.sentItems)
      ? view.sentItems
          .slice(0, MAX_SENT_ITEMS)
          .map((item) => {
            if (!item || typeof item !== "object") return null
            const text = cut(relativeText(roots, typeof item.text === "string" ? item.text : "", homes).replace(/\s+/g, " ").trim(), MAX_SENT_ITEM_CHARS)
            if (!text) return null
            const kind = SENT_ITEM_KINDS.has(item.kind) ? item.kind : "note"
            const id = typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 80) : null
            return { ...(id ? { id } : {}), kind, text }
          })
          .filter(Boolean)
      : []
    const projectName =
      typeof view.projectName === "string" && view.projectName.trim() && !path.isAbsolute(view.projectName.trim())
        ? cut(view.projectName.trim(), 80)
        : null
    const groupName = typeof view.groupName === "string" && view.groupName.trim() ? cut(view.groupName.trim(), 80) : null
    return {
      id: view.id,
      agentId: view.agentId,
      agentName: view.agentName,
      state: view.state,
      errorCode: typeof view.errorCode === "string" ? view.errorCode : null,
      recoveryCommand: recoveryCommandOf(view),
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
      sessionKey: typeof view.sessionKey === "string" ? view.sessionKey : null,
      projectName,
      groupName,
      sentItems,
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
      const git = await readGitWorkspaces(root)
      const shared = { git, custom: userConfiguredProjects() }
      const out = {}
      const discovered = await Promise.all(ids.map((id) => discoverProjects(root, id, shared)))
      for (let index = 0; index < ids.length; index += 1) {
        out[ids[index]] = discovered[index]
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

    async start({ projectRoot, change = {}, agentId, policy = "edits", session = "new", project = null, group = null, configOptions = null, prompt = "", brief = "", items = [] } = {}) {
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
      const resolvedGroup = await resolveGroup(projectRoot, workspaceRoot, agentId, group)
      if (!resolvedGroup.ok) return resolvedGroup
      const sentItems = sanitizeSentItems(items)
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
          groupId: resolvedGroup.groupId,
          projectName: resolvedWorkspace.projectName,
          groupName: resolvedGroup.groupName,
          sentItems,
        })
      } catch (error) {
        queue.resolve(entry.id, { resolution: "rejected", summary: `${name} was not started.` })
        if (error?.code === "queue-full") return { ok: false, status: 429, code: error.code, message: `${name} was not started: ${error.message}.`, next: error.next }
        return { ok: false, message: `${name} was not started: ${String(error?.message ?? error).replace(/^start: /, "")}.` }
      }
      const roots = [...new Set([root, path.resolve(projectRoot), workspaceRoot])].sort((a, b) => b.length - a.length)
      byChange.set(entry.id, {
        phase: "running",
        runId,
        root,
        roots,
        groupId: resolvedGroup.groupId,
        ask: { request: prompt, brief: cappedBrief, appDir },
        chain: [runId],
        views: new Map(),
        question: null,
        exchanges: [],
      })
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
          groupId: owned.groupId ?? null,
          projectName: view.projectName ?? null,
          groupName: view.groupName ?? null,
          sentItems: view.sentItems ?? [],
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
