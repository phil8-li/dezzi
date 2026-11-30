/**
 * "Send to agent" with an agent DesignLayer starts itself: one object over the
 * run registry (`runtime/agent-runs.mjs`) and one handoff queue
 * (`server/handoff.mjs`).
 *
 * A run is one change in the queue plus the fact that DesignLayer started an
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
 * and HOME = DESIGNLAYER_AGENT_HOME when that is set (a test that moves
 * DesignLayer's HOME to a temp folder still lets the agent find its sign-in).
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
import os from "node:os"
import path from "node:path"

import { FINAL_STATES, PERMISSION_POLICIES, createAgentRuns, listAgents } from "./agent-runs.mjs"
import { KNOWN_AGENTS } from "./agent-catalog.mjs"
import { connectionRows, connectionsFile as defaultConnectionsFile, readConnections, setConnected } from "./agent-connections.mjs"
import { nativeRoot } from "./run-checkpoint.mjs"
import { changeStateView } from "../server/handoff.mjs"
import { fenceAfter, replyBrief, runPromptFor, runReplyPrompt } from "../server/mcp.mjs"

export const RUN_MCP_SERVER = "designlayer-run"
/** R10: a brief larger than this is cut before it reaches the agent. */
export const MAX_RUN_BRIEF_BYTES = 200 * 1024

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
const UNKNOWN_AGENT = "DesignLayer does not know that agent."
const CLOSING_CHECK = "DesignLayer is closing, so the agent was not checked."
const CLOSING_CHANGE = "DesignLayer is closing, so nothing was changed."
const VERSION_LIMIT = 80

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

/** The folder the login shell starts in: DESIGNLAYER_AGENT_HOME, else HOME, else the account's home. */
function shellHome(env) {
  for (const dir of [env.DESIGNLAYER_AGENT_HOME, env.HOME]) if (typeof dir === "string" && path.isAbsolute(dir)) return dir
  return os.homedir()
}

/**
 * The login shell's PATH, once per process. A marker around the value keeps
 * whatever a profile prints from being read as part of it.
 */
export function loginShellPath(env = process.env, { timeoutMs = LOGIN_SHELL_TIMEOUT_MS } = {}) {
  loginPathPromise ??= new Promise((resolve) => {
    const shell = typeof env.SHELL === "string" && path.isAbsolute(env.SHELL) ? env.SHELL : "/bin/zsh"
    const marker = "__DESIGNLAYER_PATH__"
    try {
      execFile(
        shell,
        ["-ilc", `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`],
        // In the person's home, not this process's folder (the project): an
        // interactive shell's hooks (direnv, autoenv, dotenv plugins) read
        // and run files from where it starts. SIGKILL on timeout, because an
        // interactive shell ignores SIGTERM and would outlive it.
        { timeout: timeoutMs, killSignal: "SIGKILL", cwd: shellHome(env), env: { ...env, TERM: "dumb" }, encoding: "utf8", maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          const match = typeof stdout === "string" ? stdout.match(new RegExp(`${marker}(.*?)${marker}`, "s")) : null
          resolve(!error && match ? match[1].trim() : null)
        }
      ).stdin?.end()
    } catch {
      resolve(null)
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
  const realHome = typeof env.DESIGNLAYER_AGENT_HOME === "string" && env.DESIGNLAYER_AGENT_HOME ? env.DESIGNLAYER_AGENT_HOME : null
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
 * ("designlayer-run_") does not matter. Kept short on purpose: any other name
 * reads "Using {name}" as the agent wrote it.
 */
const NAMED_TOOLS = Object.freeze([
  ["resolve_change", "Reporting the result to DesignLayer", "Report the result to DesignLayer"],
  ["get_change", "Reading the change", "Read the change"],
  ["update_change", "Reporting progress", "Report progress"],
  ["tool_find", "Loading tools", "Load tools"],
  ["skill", "Loading a skill", "Load a skill"],
  ["todowrite", "Planning the work", "Plan the work"],
])

/** `name` ends with `end` as a whole word: `designlayer-run_resolve_change`, not `myskill`. */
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
 * "designlayer-run_resolve_change"), then with a bare path or "", so those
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
 */
export function createAgentService({ queue, endpoint = () => null, env = process.env, extraDirs = [], agents = null, log = () => {}, runs: runOptions = {}, askShell = loginShellPath, connectionsFile = null } = {}) {
  if (!queue) throw new TypeError("createAgentService: queue is required")
  let registry = null
  let registryPromise = null
  let closed = false
  /**
   * changeId → { runId, root, roots, settled, ask: { request, brief },
   *              chain: [runId, …] oldest first, asking: { runId, question } | null,
   *              exchanges: [{ question, answer }, …] }
   */
  const byChange = new Map()
  /** runId → changeId */
  const byRun = new Map()
  /** runId → { mark, calls }: where the agent's last message starts in `text`. */
  const marks = new Map()
  /** agentId → the version its last passed check read from `initialize`, in this process. */
  const versions = new Map()
  const recordFile = () => connectionsFile ?? defaultConnectionsFile()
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
  const homes = [...new Set([env.DESIGNLAYER_AGENT_HOME, env.HOME, os.homedir()].filter((dir) => typeof dir === "string" && path.isAbsolute(dir) && dir.length > 1).map((dir) => dir.replace(/[\\/]+$/, "")))].sort((a, b) => b.length - a.length)

  function ensureRegistry() {
    if (registry) return Promise.resolve(registry)
    registryPromise ??= agentEnvironment(env, { extraDirs, askShell }).then((agentEnv) => {
      if (closed) throw new Error("The agent service is closed.")
      registry = createAgentRuns({ ...runOptions, agents, env: agentEnv, extraDirs: [] })
      registry.subscribe(onRun)
      return registry
    })
    return registryPromise
  }

  function onRun(view) {
    try {
      const mark = marks.get(view.id) ?? { mark: 0, calls: 0 }
      // A new tool call starts a new message: what the agent says after its
      // last call is its last message.
      if (view.toolCalls.length !== mark.calls) {
        mark.calls = view.toolCalls.length
        mark.mark = view.text.length
      }
      marks.set(view.id, mark)
      if (FINAL_STATES.includes(view.state)) {
        settle(view)
        forgetEvicted()
        // The registry lets the oldest run go just after it says a run is
        // final, so look again once that has happened.
        queueMicrotask(() => {
          try {
            forgetEvicted()
          } catch (error) {
            log(`[designlayer] could not forget old runs: ${error?.message ?? error}`)
          }
        })
      }
    } catch (error) {
      log(`[designlayer] could not settle run ${view?.id}: ${error?.message ?? error}`)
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
      marks.delete(runId)
      const owned = byChange.get(changeId)
      if (owned?.runId !== runId) continue
      if (owned.asking && queue.get(changeId)?.status === "taken") {
        queue.resolve(changeId, { resolution: "rejected", summary: "Not answered: the run that asked is too old to go on." })
      }
      byChange.delete(changeId)
    }
    for (const runId of marks.keys()) if (!byRun.has(runId) && !registry.get(runId)) marks.delete(runId)
  }

  function lastMessage(view) {
    const mark = marks.get(view.id)?.mark ?? 0
    const tail = plainText(view.text.slice(mark))
    return tail || plainText(view.text)
  }

  function settle(view) {
    const changeId = byRun.get(view.id)
    const owned = changeId ? byChange.get(changeId) : null
    // A change keeps the last view of each of its runs, so its chain still
    // shows and undoes once the registry lets an older run go.
    if (owned?.chain?.includes(view.id)) owned.views.set(view.id, view)
    if (!owned || owned.settled) return
    owned.settled = true
    const entry = queue.get(changeId)
    if (!entry) return
    if (entry.status === "resolved" || entry.status === "rejected") return
    if (view.state === "done" && !LIMIT_STOPS.has(view.stopReason)) {
      // An agent that ends on a question has not finished: the change waits.
      const question = questionAt(view, rootsOf(view))
      if (question) {
        owned.asking = { runId: view.id, question }
        return
      }
      const said = lastMessage(view)
      queue.resolve(changeId, { resolution: "applied", summary: said ? said.slice(0, SUMMARY_LIMIT) : `${view.agentName} finished.` })
      return
    }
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
   * What DesignLayer itself read from the checkpoint as proof of a done run:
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
    if (!owned?.asking || owned.asking.runId !== view.id || owned.runId !== view.id) return null
    if (view.checkpoint?.status === "undone" || queue.get(changeId)?.status !== "taken") return null
    return owned.asking.question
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
    if (owned?.undoing) return { ok: false, reason: "busy", message: "These files are already going back.", restored: [] }
    const chain = chainOf(view)
    const single = chain.length === 1 && (owned?.chain?.length ?? 1) === 1
    const ids = chain.filter((one) => !(one.checkpoint?.status === "undone" || (one.checkpoint?.status === "ready" && (one.checkpoint.files ?? []).length === 0))).map((one) => one.id)
    if (owned) owned.undoing = true
    let result
    try {
      result = single ? await registry.undo(view.id, { partial, projectRoot }) : await registry.undoChain(ids, { partial, projectRoot })
    } finally {
      if (owned) owned.undoing = false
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
    if (result.ok && owned?.asking?.runId === view.id) {
      owned.asking = null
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

    async start({ projectRoot, change = {}, agentId, policy = "edits", prompt = "", brief = "" } = {}) {
      if (closed) return { ok: false, message: "DesignLayer is closing, so the agent was not started." }
      if (!PERMISSION_POLICIES.includes(policy)) return { ok: false, status: 400, message: "Choose what the agent may do: ask, edits or all." }
      const known = KNOWN_AGENTS.some((agent) => agent.id === agentId) || Boolean(agents?.some((agent) => agent.id === agentId))
      if (!known) return { ok: false, status: 400, message: "DesignLayer does not know that agent." }
      const runs = await ensureRegistry()
      const row = runs.agents().find((agent) => agent.id === agentId)
      const name = row?.name ?? agentName(agentId)
      if (!row?.installed) return { ok: false, message: `${name} is not installed on this Mac.` }
      if (disconnected().has(agentId)) return { ok: false, message: `${name} is not connected. Connect it on the start screen.` }
      if (typeof projectRoot !== "string" || !projectRoot) return { ok: false, message: "This editor has no project folder, so the agent was not started." }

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
      const ask = { request: prompt, brief: cappedBrief, changeId: entry.id }
      const plainPrompt = runPromptFor(ask)
      const mcpPrompt = url ? runPromptFor({ ...ask, mcpServer: RUN_MCP_SERVER }) : null
      let runId
      try {
        runId = runs.start({
          projectRoot,
          agentId,
          prompt: plainPrompt,
          mcpPrompt,
          changeId: entry.id,
          app: change.app ?? null,
          mcpServers: url ? [{ type: "http", name: RUN_MCP_SERVER, url, headers: [] }] : [],
          permission: policy,
        })
      } catch (error) {
        queue.resolve(entry.id, { resolution: "rejected", summary: `${name} was not started.` })
        if (error?.code === "queue-full") return { ok: false, status: 429, code: error.code, message: `${name} was not started: ${error.message}.`, next: error.next }
        return { ok: false, message: `${name} was not started: ${String(error?.message ?? error).replace(/^start: /, "")}.` }
      }
      const root = nativeRoot(projectRoot)
      byChange.set(entry.id, { runId, root, roots: [...new Set([root, path.resolve(projectRoot)])], settled: false, ask: { request: prompt, brief: cappedBrief }, chain: [runId], views: new Map(), asking: null, exchanges: [], undoing: false })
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
        log(`[designlayer] could not save the connected agents: ${error?.message ?? error}`)
        return { ok: false, status: 500, message: `DesignLayer could not save that ${before.name} is connected.`, agent: rowOf(runs.agents(), agentId) }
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
        log(`[designlayer] could not save the connected agents: ${error?.message ?? error}`)
        return { ok: false, status: 500, message: `DesignLayer could not save that ${name} is disconnected.`, agent: rowOf(await detectedNow(), agentId) }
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
      if (closed) return { ok: false, message: "DesignLayer is closing, so the answer was not sent." }
      const view = ownedRun(runId, projectRoot)
      if (!view) return { ok: false, message: "That run is not known here." }
      const changeId = byRun.get(runId)
      const owned = changeId ? byChange.get(changeId) : null
      const question = questionOf(view)
      if (owned?.undoing) return { ok: false, message: "The files are going back, so the answer was not sent." }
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
      const ask = { request: owned.ask.request, brief: replyBrief({ brief: owned.ask.brief || owned.ask.request, exchanges, maxBytes: MAX_RUN_BRIEF_BYTES }), changeId }
      let next
      try {
        next = registry.start({
          projectRoot,
          agentId: view.agentId,
          prompt: runPromptFor(ask),
          mcpPrompt: url ? runPromptFor({ ...ask, mcpServer: RUN_MCP_SERVER }) : null,
          changeId,
          app: view.app ?? null,
          mcpServers: url ? [{ type: "http", name: RUN_MCP_SERVER, url, headers: [] }] : [],
          permission: view.policy,
          resume: view.sessionId ? { sessionId: view.sessionId, runId: view.id, prompt: runReplyPrompt({ question, answer, changeId, mcpServer: view.mcp && url ? RUN_MCP_SERVER : null }) } : null,
        })
      } catch (error) {
        // Not started: the question still waits, and the change is untouched.
        if (error?.code === "queue-full") return { ok: false, status: 429, message: `${view.agentName} was not started: ${error.message}.` }
        return { ok: false, message: `${view.agentName} was not started: ${String(error?.message ?? error).replace(/^start: /, "")}.` }
      }
      // The change never left "taken"; the follow-up settles it as any run does.
      owned.exchanges = exchanges
      owned.asking = null
      owned.chain = [...owned.chain, next]
      owned.runId = next
      owned.settled = false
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
