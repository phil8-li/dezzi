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
 * ## Settling (when a run turns final, with the change read at that moment)
 *
 *   change resolved or rejected by the agent         left as it is
 *   change gone from the queue (evicted, moved)      skipped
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
 *   createAgentService({ queue, endpoint, env, extraDirs, agents?, log, runs? })
 *   service.agents()                                 → Promise<[{ id, name }]> installed, catalog order
 *   service.start({ projectRoot, change, agentId, policy, prompt, brief })
 *                                                    → Promise<{ ok, changeId, runId, agentName }
 *                                                               | { ok: false, message, status? }
 *                                                               | { ok: false, status: 429, code: "queue-full", message, next }>
 *                                                    prompt and brief are each cut to MAX_RUN_BRIEF_BYTES
 *   service.changes(ids, projectRoot?)               → Map(id → change view with `run`), owned ids only
 *   service.runLog(runId, projectRoot)               → the 3.4 view, or null (unknown here)
 *   service.stop(runId, projectRoot)                 → { ok } | { ok: false, message }
 *   service.answer(runId, projectRoot, requestId, optionId|null) → { ok } | { ok: false, message }
 *   service.undo(runId, projectRoot, { partial })    → Promise<the 3.7 answer>
 *   service.pids()                                   → agent pids still running
 *   service.close({ immediate })                     → Promise; `immediate` kills synchronously
 *
 *   toolCallWords(call, { roots, homes })            → { live, step }: what a designer reads for a tool
 *                                                    call; the run's `activity` and each log step
 *
 * Views carry no absolute path, no environment, no pid and no session id. A
 * run of another project folder is unknown to every call that names a root.
 */

import { execFile } from "node:child_process"
import os from "node:os"
import path from "node:path"

import { FINAL_STATES, PERMISSION_POLICIES, createAgentRuns } from "./agent-runs.mjs"
import { KNOWN_AGENTS } from "./agent-catalog.mjs"
import { nativeRoot } from "./run-checkpoint.mjs"
import { changeStateView } from "../server/handoff.mjs"
import { runPromptFor } from "../server/mcp.mjs"

export const RUN_MCP_SERVER = "designlayer-run"
/** R10: a brief larger than this is cut before it reaches the agent. */
export const MAX_RUN_BRIEF_BYTES = 200 * 1024

const MESSAGE_LIMIT = 300
const ACTIVITY_LIMIT = 120
const TITLE_LIMIT = 200
const SUMMARY_LIMIT = 600
const TEXT_LIMIT = 8_000
const MAX_FILES = 50
const MAX_STEPS = 200
const LOGIN_SHELL_TIMEOUT_MS = 5_000
const LIMIT_STOPS = new Set(["refusal", "max_tokens", "max_turn_requests", "cancelled"])
const LIVE_CALL = new Set(["pending", "in_progress"])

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
 */
export function createAgentService({ queue, endpoint = () => null, env = process.env, extraDirs = [], agents = null, log = () => {}, runs: runOptions = {}, askShell = loginShellPath } = {}) {
  if (!queue) throw new TypeError("createAgentService: queue is required")
  let registry = null
  let registryPromise = null
  let closed = false
  /** changeId → { runId, root, roots, settled } */
  const byChange = new Map()
  /** runId → changeId */
  const byRun = new Map()
  /** runId → { mark, calls }: where the agent's last message starts in `text`. */
  const marks = new Map()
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
      }
    } catch (error) {
      log(`[designlayer] could not settle run ${view?.id}: ${error?.message ?? error}`)
    }
  }

  /*
   * The registry keeps the last `keepFinished` finished runs; what it no
   * longer holds is dropped here too, or these maps grew by one entry per
   * run for the life of the start screen. A change that loses its run is
   * answered from the queue alone, as a change no run owns.
   */
  function forgetEvicted() {
    if (!registry) return
    for (const [runId, changeId] of byRun) {
      if (registry.get(runId)) continue
      byRun.delete(runId)
      marks.delete(runId)
      if (byChange.get(changeId)?.runId === runId) byChange.delete(changeId)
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
    if (!owned || owned.settled) return
    owned.settled = true
    const entry = queue.get(changeId)
    if (!entry) return
    if (entry.status === "resolved" || entry.status === "rejected") return
    if (view.state === "done" && !LIMIT_STOPS.has(view.stopReason)) {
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

  /** The `run` of a change, contract 3.3. */
  function runView(view) {
    const roots = rootsOf(view)
    const files = filesOf(view, roots)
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
      ...undoOf(view, files),
      where: whereOf(view),
      proof: proofOf(view, roots),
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

  function agentName(agentId) {
    return KNOWN_AGENTS.find((agent) => agent.id === agentId)?.name ?? agents?.find((agent) => agent.id === agentId)?.name ?? agentId
  }

  return {
    async agents() {
      if (closed) return []
      const runs = await ensureRegistry().catch(() => null)
      if (!runs) return []
      const installed = runs.agents().filter((agent) => agent.installed)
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
      byChange.set(entry.id, { runId, root, roots: [...new Set([root, path.resolve(projectRoot)])], settled: false })
      byRun.set(runId, entry.id)
      // A run that turned final before it was in the maps (an agent that
      // vanished between the check and the start) is settled now.
      const now = runs.get(runId)
      if (now && FINAL_STATES.includes(now.state)) settle(now)
      return { ok: true, changeId: entry.id, runId, agentName: name }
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

    async undo(runId, projectRoot, { partial = false } = {}) {
      const view = ownedRun(runId, projectRoot)
      if (!view) return { ok: false, status: 404, reason: "no-checkpoint", message: "That run is not known here.", restored: [] }
      const result = await registry.undo(runId, { partial: partial === true, projectRoot })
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
