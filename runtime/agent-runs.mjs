/**
 * The run registry: "Send to agent" starts a coding agent at once, the person
 * can stop it, and can undo exactly what that run changed.
 *
 * It lives in the start screen's hub process, beside the MCP hub, and speaks
 * the Agent Client Protocol to agents the person already installed
 * (`runtime/acp-client.mjs`, commands from `runtime/agent-catalog.mjs`). It
 * holds no credentials and calls no model. What a run changed comes from a
 * checkpoint of the project's tree before and after
 * (`runtime/run-checkpoint.mjs`); nothing else goes to disk.
 *
 * ## A run, as a machine
 *
 *   state           meaning                                         next
 *   --------------  ----------------------------------------------  ---------------------------------
 *   queued          waiting behind another run on the same project  starting, stopped
 *                   root, or for a free slot (maxConcurrent)
 *   starting        checkpoint + agent process + session + mode     working, failed, needs-sign-in,
 *                                                                   stopped
 *   working         the prompt is with the agent                    permission, done, failed, stopped
 *   permission      the agent asked; `permissions` holds the        working, stopped, failed
 *                   request(s) until answerPermission
 *   done            the turn ended (`stopReason`; a refusal or a    — (undo, if the checkpoint is ready)
 *                   limit says so in `message`)
 *   failed          `message` is a sentence a designer can read;    — (undo, if anything ran)
 *                   `detail` keeps the agent's own words
 *   stopped         stop(), max duration, or close()                — (undo, if anything ran)
 *   needs-sign-in   the agent wants its own sign-in; `authMethods`  —
 *
 * The last four are final. A run that reached `working` saves its checkpoint
 * before it turns final (`checkpoint.status` goes saving → ready/unavailable),
 * so a stopped or failed run can be undone too, and the next run on that root
 * starts only once the checkpoint is written. An agent that was killed or quit
 * is gone (waited for, at most `killGraceMs` + 1 s, with its whole process
 * group) before that checkpoint is taken, so nothing it writes while dying
 * lands after it.
 *
 * ## Rules
 *
 *   - One live run per project root (its real path, in the case on disk); a
 *     second start for the same root waits its turn in order. Different roots
 *     run side by side, up to `maxConcurrent`.
 *   - Every run opens a new session, so each task starts with a clean
 *     context: two tasks that shared one let a real agent carry a word from
 *     the first into the second. The agent process stays warm per (root,
 *     agent) between runs and closes after `idleMs`; only the session is new.
 *     The one exception is a run given `resume` { sessionId, runId, prompt }
 *     (a reply to the agent's question): it goes on in that session, asked
 *     only `resume.prompt`, when that session is still the warm one, its last
 *     turn was run `runId`, and the run has the same `mcpServers` and
 *     permission policy; otherwise it too gets a new session and its own
 *     `prompt` (or `mcpPrompt`). The view's `resumed` says which. An agent
 *     that exited is started again on the next run.
 *   - While a run's session opens, an update that names a session is held,
 *     and the run gets only the new session's once its id is known. The last
 *     task's late words are no run's (they used to land in the next run's
 *     log), and what the new session says in the same chunk as its answer is
 *     not lost. Of the answer's mode and such an update's, the one that makes
 *     changes without asking wins, so the policy's mode check sees it: an
 *     agent that switched to "accept edits" as its session opened used to
 *     keep that mode under `ask` and `edits`. The same holds when the check
 *     gives the agent a mode that asks: an agent that names a mode that does
 *     not ask in the answer's chunk is told once more, then refused.
 *   - The agent's environment is the registry's `env` without `GIT_*` (which
 *     would point its git elsewhere), `DEZZI_*` (Dezzi's own
 *     tokens), `CLAUDECODE`, and the parent CloudCode session's
 *     `CLOUDCODE_SERVER_*`, `CLOUDCODE_SESSION`, `CLOUDCODE_PID` and
 *     `CLOUDCODE_CONVERSATION_ID`. Its `PATH` (and `Path`) keeps only the
 *     entries the catalog may search (`isSearchableDir`): no empty or
 *     relative entry, none with a `node_modules` segment. `npx dezzi`
 *     puts `<project>/node_modules/.bin` first, and the agent's own
 *     `#!/usr/bin/env node` line, and every tool it starts by name, would
 *     resolve there before the real one. Runs and the check both start
 *     through `agentEnv`.
 *   - stop(): `session/cancel`, wait `stopGraceMs` for the turn to end as
 *     cancelled, then kill the process.
 *   - A run lasts at most `maxDurationMs` (15 minutes), then stops and says so.
 *   - A working run whose agent sends nothing for `silenceMs` (5 minutes)
 *     while no tool call is pending or in progress stops and says so; a run
 *     waiting on the person is never stopped for silence.
 *   - Under `ask` and `edits`, an agent that switches itself into a mode that
 *     edits without asking (a `current_mode_update` mid-run) is stopped.
 *   - After any stop, the agent process is ended rather than kept warm: a
 *     tool it started and did not stop could otherwise write after the
 *     checkpoint, into the next run's diff.
 *   - Permission policy per run. The agent stays in a mode that asks: under
 *     `ask` and `edits`, a session that starts in a mode that edits without
 *     asking (accept edits, bypass, yolo, auto…) is switched to one that asks,
 *     and the run fails with a sentence when none is offered.
 *       ask    every request waits for the person
 *       edits  (default) yes (allow_once only) to read/search/edit/delete when
 *              the request's own kind (or, when it names none, what the agent
 *              reported for that toolCallId) is one of those, and every path it
 *              names (locations, diffs, rawInput paths, merged with every path
 *              reported earlier for the same toolCallId) is inside the project
 *              root: real paths, never a link, never under `.git` (any case),
 *              never a `.env*` file and never one git ignores. An edit or
 *              delete also needs a git repository, and never touches a
 *              protected file (isProtectedEdit: `*.config*`, package.json,
 *              lockfiles, cloudcode.json*, node_modules, anything whose
 *              path has a dot-segment). Everything else waits: `execute`,
 *              `move`, no paths, a location with no usable path, a request
 *              with no toolCallId matched to nothing, and any case git
 *              cannot answer.
 *       all    yes to everything, allow_once only
 *     No policy ever answers allow_always; a request offering no allow_once
 *     waits for the person.
 *   - `mcpServers` may only name `http` or `sse` servers on a loopback URL;
 *     an entry with a `command`, `args` or `env` (a program for the agent to
 *     start) is refused by start(). They are copied, and not in the view.
 *     A server is passed to the session only when the agent advertised that
 *     transport in `initialize` (`agentCapabilities.mcpCapabilities.http` /
 *     `.sse`): ACP lets an agent fail a session that names one it lacks. The
 *     view's `mcp` says whether any server was passed, and the turn is asked
 *     with `mcpPrompt` instead of `prompt` when one was.
 *   - Undo goes through the checkpoint; it is refused while a run on that root
 *     is live, and a run on that root waits while an undo writes. A checkpoint
 *     naming another project than the run's is refused.
 *   - The last `keepFinished` (50) finished runs stay in memory.
 *   - At most `maxQueuedPerRoot` (5) runs wait per root and `maxQueued` (20)
 *     in all; start() past either throws an Error with `code` "queue-full"
 *     and a `next` sentence. At most `maxWarm` (3) agent processes stay warm;
 *     the one idle longest is ended before another is kept.
 *
 * ## API
 *
 *   createAgentRuns(options) → registry
 *   registry.start({ projectRoot, agentId, prompt, changeId?, app?, mcpServers?,
 *                    permission?, mcpPrompt?, resume? })  → runId   (throws on bad input)
 *   registry.stop(runId)                          → boolean (false when final/unknown)
 *   registry.answerPermission(runId, requestId, optionId | null) → boolean
 *                                                   (null answers "cancelled")
 *   registry.undo(runId, { partial?, projectRoot? }) → Promise<undo result of run-checkpoint>
 *                                                   (projectRoot: required for a run no
 *                                                    longer in memory)
 *   registry.undoChain(runIds, { partial?, projectRoot? }) → the same, plus `undone` ids
 *                                                   (oldest first; one lock, folded into one undoRun)
 *   registry.get(runId) → view | null;  registry.list({ projectRoot? }) → views, newest first
 *   registry.subscribe(listener) → unsubscribe;   listener(view) after every change
 *   registry.agents() → detectAgents rows (or the injected table)
 *   registry.probe(agentId, { timeoutMs? }) → Promise<{ ok: true, agentInfo }
 *                                                   | { ok: false, reason, message }>
 *                                                   the check behind Connect, below
 *   registry.pids() → pids of agent processes still running, closing ones included
 *   registry.close({ immediate? }) → Promise      ends every child; `immediate`
 *                                                   SIGKILLs synchronously (exit hooks)
 *
 * A view: { id, projectRoot, agentId, agentName, changeId, app, policy, state,
 * message, detail, stopReason, text (tail), thought (tail), toolCalls, plan,
 * mode, mcp, permissions, permissionLog (what each request was answered, bounded),
 * authMethods, filesTouched, filesSource, checkpoint
 * { status, reason, files, restored }, repo { name, branch } | null (read at
 * start), lines { added, removed } | null and proof { lines, moreLines,
 * moreFiles } | null (from the checkpoint, once it is ready), sessionId,
 * resumed, lastWords (what the agent said after its last tool call), agentPid,
 * stopping, createdAt, startedAt, endedAt, durationMs }.
 *
 * ## The check (probe)
 *
 * Connect on the start screen asks whether an agent starts and speaks the
 * protocol, without a project and without a model: its program is started as
 * a run starts it (the catalog's path and args, `agentEnv`, `killGraceMs`), in
 * a new empty private temporary folder, until it answers `initialize`
 * (`probeTimeoutMs`, 15 s), then it is closed. No session is opened and no
 * prompt is sent. The process and its group are gone and the folder removed
 * before the answer, also on a timeout, a throw and close(). `message` is
 * `failureSentence(…, "check")`; a timeout names the seconds. Its pid is in
 * pids() while it lives. Two probes of one agent share one process; at most
 * MAX_PROBES run at once and the next waits its turn. A probe never touches a
 * warm entry or a run.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { createAcpClient, safeSessionUrl } from "./acp-client.mjs"
import { detectAgents, findAgent, isSearchableDir } from "./agent-catalog.mjs"
import { writeFileAtomic } from "./state-dir.mjs"
import { checkpointDir, discardSnapshot, finishCheckpoint, ignoredPaths, isGitSegment, nativeRoot, pruneCheckpoints, readCheckpoint, repoOf, safeProjectPath, takeSnapshot, undoRun } from "./run-checkpoint.mjs"

export const RUN_STATES = Object.freeze(["queued", "starting", "working", "permission", "done", "failed", "stopped", "needs-sign-in"])
export const FINAL_STATES = Object.freeze(["done", "failed", "stopped", "needs-sign-in"])
export const PERMISSION_POLICIES = Object.freeze(["ask", "edits", "all"])
export const SESSION_MODES = Object.freeze(["new", "current"])

/** What `edits` may answer yes to. `move` is not here: its destination is not always a location. */
const AUTO_KINDS = new Set(["read", "search", "edit", "delete"])
/** What counts as the agent touching a file, for `filesTouched`. */
const FILE_KINDS = new Set(["edit", "delete", "move"])
/** A tool call still going: the agent may say nothing while a long command runs. */
const LIVE_CALLS = new Set(["pending", "in_progress"])
/** A plan the agent sends is kept to this many entries (each already cut by the ACP client). */
const MAX_PLAN = 50
const MAX_TOOL_CALLS = 200
const MAX_CALL_PATHS = 100
const DIFF_TEXT_LIMIT = 2_000
const TITLE_LIMIT = 500
const THOUGHT_LIMIT = 2_000
const ENV_FILE = /^\.env(\..*)?$/i
/*
 * What `edits` never writes or deletes without asking, wherever it sits in the
 * project: files the running dev server, the package manager, git or an agent
 * loads as code or settings. Saving `vite.config.ts` re-runs it in the dev
 * server at once, so an edit there is a command in all but name. The config
 * and node_modules rules are runtime/source-guard.mjs's deny list, widened to
 * every `*.config.*`; a segment that starts with a dot (`.claude/`, `.husky/`,
 * `.npmrc`, `.mcp.json`, `.gitattributes`) is protected at any depth, because
 * no design source file lives under one. A dot followed by whitespace is not a
 * name: it is tool input text read as a path (JetSki's `Target` holding
 * `.hero { … }`), which was never a file.
 */
const PROTECTED_NAME = /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?|cloudcode\.jsonc?|opencode\.jsonc?)$/i
const CONFIG_NAME = /\.config(\.|$)/i
const DOT_NAME = /^\.\S*$/
const AUTO_MODE = /accept|bypass|yolo|auto|dangerous|full[-_ ]?access|dont[-_ ]?ask|no[-_ ]?ask/i
const PRIVATE_ENV = /^(GIT_|DEZZI_)|^CLAUDECODE$|^CLOUDCODE_(SERVER_|SESSION$|PID$|CONVERSATION_ID$)/
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"])
/** Checks (probe) that may run at once; each starts a whole agent. */
const MAX_PROBES = 2
/** Updates held while a run's session opens (ensureSession): the newest of them, and the last mode of this many sessions. */
const MAX_HELD_UPDATES = 200
const MAX_HELD_SESSIONS = 8

const isFinal = (state) => FINAL_STATES.includes(state)

/** A checkpoint side ("before" or "after") as one shape: gone, or a file's hash and executable bit. */
function savedState(file, side) {
  const saved = file?.[side]
  if (!saved?.exists) return { exists: false }
  if (side === "after") return { exists: true, sha256: saved.sha256, executable: typeof saved.executable === "boolean" ? saved.executable : null }
  const digest = /^blobs\/([0-9a-f]{64})$/.exec(String(saved.blob ?? ""))?.[1]
  return digest ? { exists: true, sha256: digest, executable: saved.mode === "100755" } : { other: "was not saved" }
}

function sameState(found, wanted) {
  if (found.other || wanted.other) return false
  if (!wanted.exists) return !found.exists
  return Boolean(found.exists) && found.sha256 === wanted.sha256 && (typeof wanted.executable !== "boolean" || typeof found.executable !== "boolean" || found.executable === wanted.executable)
}

const looksLikeEntry = (file) => Boolean(file) && typeof file.path === "string" && typeof file.before?.exists === "boolean" && typeof file.after?.exists === "boolean"

/*
 * A chain of checkpoints (oldest first) folded into ONE checkpoint, so
 * undoRun puts it back with its own checks, all of them before any write:
 * each path goes back to the oldest run's copy, checked against what the
 * newest run that touched it left. Where an older run's result is not what
 * the next run found (the designer edited in between), the path is checked
 * against the older result instead, which the disk no longer holds: it stays
 * as it is, and a strict undo refuses. A file some run could not save keeps
 * that run's reason. Answers `{ files, blobs: Map<digest, source> }`, or
 * null for a checkpoint too damaged to read.
 */
function foldChain(records) {
  const byPath = new Map()
  for (const { id, record } of records) {
    const done = new Set(Array.isArray(record.undoing?.done) ? record.undoing.done : [])
    const paths = new Set()
    for (const file of record.files) {
      if (!looksLikeEntry(file) || paths.has(file.path)) return null
      paths.add(file.path)
      if (!byPath.has(file.path)) byPath.set(file.path, [])
      // A path an earlier undo already put back is left as it was before.
      byPath.get(file.path).push({ id, file, left: done.has(file.path) ? savedState(file, "before") : savedState(file, "after") })
    }
  }
  const files = []
  const blobs = new Map()
  for (const [where, touches] of byPath) {
    const first = touches[0].file
    const unsaved = touches.find(({ file }) => !file.undoable)
    if (unsaved) {
      const last = touches.at(-1).file.after
      if (first.before.exists || last.exists) files.push({ path: where, change: !first.before.exists ? "created" : last.exists ? "modified" : "deleted", undoable: false, reason: unsaved.file.reason ?? "not-saved", before: first.before, after: last })
      continue
    }
    let left = touches[0].left
    for (const { file, left: next } of touches.slice(1)) {
      if (!sameState(left, savedState(file, "before"))) break
      left = next
    }
    if (left.other) left = { exists: true, sha256: "0".repeat(64) }
    if (!first.before.exists && !left.exists) continue
    const after = left.exists ? { exists: true, sha256: left.sha256, ...(typeof left.executable === "boolean" ? { executable: left.executable } : {}) } : { exists: false }
    files.push({ path: where, change: !first.before.exists ? "created" : after.exists ? "modified" : "deleted", undoable: true, before: first.before, after })
    const digest = /^blobs\/([0-9a-f]{64})$/.exec(String(first.before.blob ?? ""))?.[1]
    if (first.before.exists && digest) blobs.set(digest, path.join(checkpointDir(touches[0].id), "blobs", digest))
  }
  return { files, blobs }
}

/** The folded checkpoint of a chain, written beside the runs' own; its id follows from theirs, so a stopped undo resumes. */
function writeFold(ids, root, fold) {
  const id = `chain_${crypto.createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 32)}`
  const dir = checkpointDir(id)
  const old = readCheckpoint(id)
  if (old?.undoing && old.projectRoot === root && JSON.stringify(old.chain) === JSON.stringify(ids)) return id
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, "blobs"), { recursive: true, mode: 0o700 })
  for (const [digest, source] of fold.blobs) {
    // A missing or damaged copy stays missing or damaged: undoRun refuses it.
    try {
      fs.linkSync(source, path.join(dir, "blobs", digest))
    } catch {
      try {
        fs.copyFileSync(source, path.join(dir, "blobs", digest))
      } catch {
        /* undoRun reports the saved copy as missing */
      }
    }
  }
  // createdAt 0: the first a prune of this project drops, never a real run.
  writeFileAtomic(path.join(dir, "checkpoint.json"), `${JSON.stringify({ version: 2, runId: id, projectRoot: root, createdAt: 0, chain: ids, files: fold.files, undoneAt: null }, null, 2)}\n`, { mode: 0o600 })
  return id
}

/** Marks a run of a chain undone, as undoRun marks its own run. */
function markUndone(id, restored) {
  const record = readCheckpoint(id)
  if (!record) return
  const { undoing, ...rest } = record
  const mine = new Set(record.files.map((file) => file?.path))
  writeFileAtomic(path.join(checkpointDir(id), "checkpoint.json"), `${JSON.stringify({ ...rest, undoneAt: Date.now(), restored: restored.filter((item) => mine.has(item)) }, null, 2)}\n`, { mode: 0o600 })
}

/** The refusal start() throws when the line of waiting runs is full: `code` "queue-full" and a `next` step. */
function queueFull(message, next) {
  const error = new Error(message)
  error.code = "queue-full"
  error.next = next
  return error
}

function duration(ms) {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} minute${ms === 60_000 ? "" : "s"}`
  if (ms >= 1_000) return Math.round(ms / 1_000) === 1 ? "1 second" : `${Math.round(ms / 1_000)} seconds`
  return `${ms} ms`
}

const firstLine = (words) => String(words ?? "").trim().split("\n")[0].slice(0, 300)

// A test table's row is installed unless it says `installed: false`, and
// may carry an `adapter` the way a detected row does.
const tableRow = (row) => ({ id: row.id, name: row.name ?? row.id, command: row.command, args: [...(row.args ?? [])], installed: row.installed !== false, path: row.installed === false ? null : row.command, adapter: row.adapter ? { ...row.adapter } : null })

/** `registry.agents()` without a registry: the injected table's rows, else `detectAgents`. */
export function listAgents({ agents = null, env = process.env, extraDirs = [] } = {}) {
  if (agents) return agents.map(tableRow)
  return detectAgents({ env, extraDirs })
}

/**
 * The sentence a designer reads for an ACP failure. `stage` is "turn" (a
 * run's prompt), "start" (a run's agent or session not starting) or "check"
 * (the probe behind Connect): a check is a start that never runs anything, so
 * it says "could not start" where a run says it could not finish, names the
 * sign-in, and with `timeoutMs` names the seconds.
 */
export function failureSentence(failure, agent, stage = "turn", { timeoutMs = null } = {}) {
  const name = agent?.name ?? "The agent"
  const starting = stage === "start" || stage === "check"
  switch (failure?.reason) {
    case "missing-binary":
      return `${name} could not start: ${agent?.command ?? "its command"} is not installed on this Mac.`
    case "spawn-failed":
      return `${name} could not start.`
    case "exited":
      if (starting) return `${name} quit before it could start. Run ${agent?.command ?? "it"} in a terminal to see why.`
      return `${name} quit in the middle of the run.`
    case "timeout":
      return timeoutMs ? `${name} did not answer in ${duration(timeoutMs)}.` : `${name} did not answer in time.`
    case "protocol":
      return `${name} speaks a different version of the agent protocol than Dezzi.`
    case "rpc-error":
      return `${name} reported an error: ${firstLine(failure.message) || "no details"}.`
    case "closed":
      return `${name} was closed.`
    case "needs-sign-in":
      if (stage === "check") return `${name} needs you to sign in before it can work here. Sign in to ${name} in a terminal, then connect again.`
      return `${name} could not finish the run.`
    default:
      return stage === "check" ? `${name} could not start.` : `${name} could not finish the run.`
  }
}
const cut = (value, limit) => (typeof value === "string" && value.length > limit ? `${value.slice(0, limit)}…` : value)

const MISSING = new Set(["ENOENT", "ENAMETOOLONG"])
const NOT_LOCAL = /^[~$]|^[a-z][a-z0-9+.-]+:\//i

/**
 * The real path of `file` (absolute) when it is inside `root` (a real path)
 * and not under `.git`; null otherwise. The file itself must not be a link,
 * and a name on the way that exists but does not resolve (a dangling link) is
 * outside: the agent's write would land wherever it points.
 */
function resolveInside(root, file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || file.includes("\0")) return null
  const absolute = path.resolve(file)
  try {
    if (fs.lstatSync(absolute).isSymbolicLink()) return null
  } catch (error) {
    if (!MISSING.has(error.code)) return null
  }
  const rest = []
  let probe = absolute
  let resolved
  for (;;) {
    try {
      resolved = path.join(fs.realpathSync.native(probe), ...rest.slice().reverse())
      break
    } catch (error) {
      if (!MISSING.has(error.code)) return null
      try {
        fs.lstatSync(probe)
        return null
      } catch (missing) {
        // Really missing: created by the write. A name too long to exist
        // cannot be a link and cannot be written, so it is missing too.
        if (!MISSING.has(missing.code)) return null
      }
      const parent = path.dirname(probe)
      if (parent === probe) return null
      rest.push(path.basename(probe))
      probe = parent
    }
  }
  if (!resolved.startsWith(root + path.sep)) return null
  if (path.relative(root, resolved).split(path.sep).some(isGitSegment)) return null
  return resolved
}

/*
 * A path an agent reported, as the absolute path its tool acts on, or null.
 * The agent's working folder is the project root (session/new cwd), so a
 * relative path is read against it; what it then must pass is unchanged. A
 * value its tool might expand (`~`, `$HOME`, a URL) is never read as local.
 * Tool inputs hold text that only looks like a path (JetSki's edit_file puts
 * the old text in `Target`): read this way it stays inside the root and
 * passes, where refusing every relative value made each edit wait.
 */
function agentPath(root, file) {
  if (typeof file !== "string" || file.length === 0 || file.includes("\0")) return null
  if (path.isAbsolute(file)) return file
  if (NOT_LOCAL.test(file)) return null
  return path.resolve(root, file)
}

/** True when `file`, links resolved, is `root` or inside it. */
function isInsideFolder(root, file) {
  if (typeof file !== "string" || !file) return false
  const real = nativeRoot(file)
  return real === root || real.startsWith(root + path.sep)
}

/** True when `resolved` (a real path inside `root`) is a file `edits` never changes without asking. */
export function isProtectedEdit(root, resolved) {
  const segments = path.relative(root, resolved).split(path.sep)
  const name = segments[segments.length - 1]
  return segments.some((segment) => DOT_NAME.test(segment) || segment === "node_modules") || PROTECTED_NAME.test(name) || CONFIG_NAME.test(name)
}

/** True when `file` (absolute) is inside `root` and not under `.git`, through no link. */
export function isInsideRoot(root, file) {
  return resolveInside(nativeRoot(root), file) !== null
}

/**
 * The agent's environment: the registry's, without what belongs to Dezzi
 * or its parent, and with no `PATH` entry a project could plant (see Rules).
 */
export function agentEnv(env) {
  const out = {}
  for (const [key, value] of Object.entries(env ?? {})) {
    if (typeof value !== "string" || PRIVATE_ENV.test(key)) continue
    out[key] = key === "PATH" || key === "Path" ? value.split(path.delimiter).filter(isSearchableDir).join(path.delimiter) : value
  }
  return out
}

/** Copies of loopback http/sse MCP servers; throws on anything else. */
export function checkMcpServers(list) {
  if (!Array.isArray(list)) throw new TypeError("start: mcpServers must be an array")
  return list.map((server, index) => {
    const where = `start: mcpServers[${index}]`
    if (!server || typeof server !== "object" || Array.isArray(server)) throw new TypeError(`${where} must be an object`)
    for (const key of ["command", "args", "env"]) {
      if (key in server) throw new TypeError(`${where} may not name a program to start (${key})`)
    }
    const unknown = Object.keys(server).filter((key) => !["type", "name", "url", "headers"].includes(key))
    if (unknown.length) throw new TypeError(`${where} has unknown fields: ${unknown.join(", ")}`)
    if (server.type !== "http" && server.type !== "sse") throw new TypeError(`${where}.type must be "http" or "sse"`)
    if (typeof server.name !== "string" || !server.name) throw new TypeError(`${where}.name is required`)
    let url
    try {
      url = new URL(server.url)
    } catch {
      throw new TypeError(`${where}.url is not a URL`)
    }
    if (!["http:", "https:"].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password) {
      throw new TypeError(`${where}.url must be an http URL on this machine (127.0.0.1, localhost or [::1])`)
    }
    const headers = server.headers ?? []
    if (!Array.isArray(headers) || headers.some((header) => !header || typeof header.name !== "string" || typeof header.value !== "string")) {
      throw new TypeError(`${where}.headers must be [{ name, value }] strings`)
    }
    return { type: server.type, name: server.name, url: url.href, headers: headers.map((header) => ({ name: header.name, value: header.value })) }
  })
}

/** The servers whose transport the agent advertised in `initialize`; stdio servers are never given. */
export function supportedServers(capabilities, servers) {
  const mcp = capabilities?.mcpCapabilities ?? {}
  return servers.filter((server) => (server.type === "http" && mcp.http === true) || (server.type === "sse" && mcp.sse === true))
}

/*
 * allow_once, and never allow_always, under any policy: a lasting grant lives
 * in the agent's own settings and outlives the run, the policy and the
 * question, so only the person may give one (the run card offers no
 * "always"). A request that offers no allow_once waits for the person.
 */
function allowOption(options) {
  return options.find((option) => option.kind === "allow_once")?.optionId ?? null
}

const isAutoMode = (mode) => AUTO_MODE.test(mode.id) || AUTO_MODE.test(mode.name ?? "")
const MAX_CONFIG_ENTRIES = 20

/** Validates a map of ACP session config overrides (`{ [configId]: string | boolean }`). */
export function cleanConfigMap(raw, { strict = false } = {}) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== "object" || Array.isArray(raw)) {
    if (strict) throw new TypeError("start: configOptions must be an object")
    return {}
  }
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== "string" || !key || key.length > 80) {
      if (strict) throw new TypeError("start: configOptions keys must be non-empty strings")
      continue
    }
    if (typeof value === "boolean") {
      out[key] = value
    } else if (typeof value === "string" && value.length <= 200) {
      out[key] = value
    } else if (strict) {
      throw new TypeError(`start: configOptions.${key} must be a string or boolean`)
    }
    if (Object.keys(out).length >= MAX_CONFIG_ENTRIES) break
  }
  return out
}

function stripModelVariant(value, options) {
  if (typeof value !== "string" || !value || !Array.isArray(options)) return value
  const slash = value.lastIndexOf("/")
  if (slash <= 0) return value
  const base = value.slice(0, slash)
  return options.some((opt) => opt.value === base) ? base : value
}

function trimDiff(diff) {
  return { path: diff.path, oldText: cut(diff.oldText, DIFF_TEXT_LIMIT), newText: cut(diff.newText, DIFF_TEXT_LIMIT) }
}

const pathsOf = (call) => [...(call.locations ?? []).map((l) => l.path), ...(call.diffs ?? []).map((d) => d.path), ...(call.rawPaths ?? [])]

/**
 * @param {object} [options]
 * @param {Array<{id,name,command,args}>} [options.agents] a fixed agent table
 *   (tests); by default the catalog's, resolved on `env.PATH` + `extraDirs`
 */
export function createAgentRuns({
  agents = null,
  env = process.env,
  extraDirs = [],
  maxConcurrent = 3,
  idleMs = 15 * 60_000,
  maxDurationMs = 15 * 60_000,
  silenceMs = 5 * 60_000,
  stopGraceMs = 5_000,
  killGraceMs = 2_000,
  keepFinished = 50,
  keepCheckpoints = 20,
  snapshotTimeoutMs = undefined,
  checkpointLimits = undefined,
  clientTimeouts = undefined,
  textLimit = 8_000,
  maxQueuedPerRoot = 5,
  maxQueued = 20,
  maxWarm = 3,
  probeTimeoutMs = 15_000,
  resolveSessionUrl = null,
  onConfigOptions = null,
} = {}) {
  const runs = new Map()
  const inner = new Map()
  const queue = []
  const activeRoots = new Set()
  const undoingRoots = new Set()
  const executions = new Set()
  const warm = new Map()
  /** Clients being closed: still running until their process is gone. */
  const dying = new Set()
  const listeners = new Set()
  const finishedOrder = []
  let closed = false
  let seq = 0

  function agentRow(agentId) {
    if (agents) {
      const row = agents.find((agent) => agent.id === agentId)
      return row ? tableRow(row) : null
    }
    return findAgent(agentId, { env, extraDirs })
  }

  const copyCall = (call) => ({
    ...call,
    locations: call.locations?.map((l) => ({ ...l })),
    diffs: call.diffs?.map((d) => ({ ...d })),
    ...(call.rawPaths ? { rawPaths: [...call.rawPaths] } : {}),
  })

  function viewOf(run) {
    return {
      ...run,
      toolCalls: run.toolCalls.map(copyCall),
      plan: run.plan ? run.plan.map((entry) => ({ ...entry })) : null,
      repo: run.repo ? { ...run.repo } : null,
      lines: run.lines ? { ...run.lines } : null,
      proof: run.proof ? { ...run.proof, lines: run.proof.lines.map((entry) => ({ ...entry })) } : null,
      permissions: run.permissions.map((request) => ({ ...request, toolCall: copyCall(request.toolCall), options: request.options.map((o) => ({ ...o })) })),
      permissionLog: run.permissionLog.map((entry) => ({ ...entry })),
      filesTouched: run.filesTouched ? run.filesTouched.map((file) => ({ ...file })) : null,
      checkpoint: { ...run.checkpoint, files: run.checkpoint.files ? run.checkpoint.files.map((f) => ({ ...f })) : null },
      durationMs: run.startedAt ? (run.endedAt ?? Date.now()) - run.startedAt : null,
    }
  }

  function emit(run) {
    if (listeners.size === 0) return
    const view = viewOf(run)
    for (const listener of listeners) {
      try {
        listener(view)
      } catch {
        // One subscriber's bug must not stop the others or the run.
      }
    }
  }

  function setState(run, state, fields = {}) {
    Object.assign(run, fields, { state })
    emit(run)
  }

  // ── Agent events, routed to the run that holds the warm entry ────────────

  /** Every path the agent reported for a call that changes files (absolute or as given). */
  function reportedPaths(run) {
    const seen = new Set()
    for (const call of run.toolCalls) {
      if (!FILE_KINDS.has(call.kind) && !(call.diffs?.length > 0)) continue
      for (const p of pathsOf(call)) if (typeof p === "string" && p) seen.add(p)
    }
    return [...seen]
  }

  // What the run shows as touched. A call's rawInput paths count only when it
  // names no location or diff: its inputs can hold text that looks like a
  // path (JetSki's `Target`), which is no file to show.
  function filesFromCalls(run) {
    const seen = new Map()
    const shown = new Set()
    for (const call of run.toolCalls) {
      if (!FILE_KINDS.has(call.kind) && !(call.diffs?.length > 0)) continue
      const named = [...(call.locations ?? []), ...(call.diffs ?? [])].map((item) => item.path)
      for (const p of named.length > 0 ? named : call.rawPaths ?? []) if (typeof p === "string" && p) shown.add(p)
    }
    for (const p of shown) {
      const base = run.checkpointRoot ?? run.projectRoot
      const relative = path.isAbsolute(p) ? path.relative(base, p) : p
      if (!seen.has(relative)) seen.set(relative, { path: relative.split(path.sep).join("/") })
    }
    return [...seen.values()]
  }

  /*
   * What the agent reported about one call, accumulated: an update carries
   * only what it changes, so a path once reported is never forgotten because
   * a later update (or the permission request) lists none, and an empty
   * title never erases a known one. Too many paths to keep make the call
   * "cannot tell".
   */
  function mergeToolCall(run, update) {
    let call = run.toolCalls.find((existing) => existing.id === update.id)
    if (!call) {
      call = { id: update.id, title: "", kind: "other", status: "pending", locations: [], diffs: [] }
      run.toolCalls.push(call)
      // Words said before a tool call are not the agent's last message.
      run.lastWords = ""
      if (run.toolCalls.length > MAX_TOOL_CALLS) run.toolCalls.shift()
    }
    // An empty title does not erase a known one: CloudCode ends an MCP call
    // with title "", and its name is all that says what the call was.
    for (const key of ["title", "kind", "status"]) {
      if (typeof update[key] !== "string") continue
      if (key === "title" && !update.title.trim() && call.title) continue
      call[key] = cut(update[key], TITLE_LIMIT)
    }
    if (typeof update.command === "string" && update.command) call.command = cut(update.command, TITLE_LIMIT)
    if (typeof update.text === "string") call.text = cut(update.text, DIFF_TEXT_LIMIT)
    for (const location of update.locations ?? []) {
      const index = call.locations.findIndex((known) => known.path === location.path)
      if (index === -1) call.locations.push({ ...location })
      else call.locations[index] = { ...location }
    }
    for (const diff of update.diffs ?? []) {
      const index = call.diffs.findIndex((known) => known.path === diff.path)
      if (index === -1) call.diffs.push(trimDiff(diff))
      else call.diffs[index] = trimDiff(diff)
    }
    for (const rawPath of update.rawPaths ?? []) {
      call.rawPaths = call.rawPaths ?? []
      if (!call.rawPaths.includes(rawPath)) call.rawPaths.push(rawPath)
    }
    if (update.pathless) call.pathless = true
    if (call.locations.length > MAX_CALL_PATHS || call.diffs.length > MAX_CALL_PATHS || (call.rawPaths?.length ?? 0) > MAX_CALL_PATHS) {
      call.locations = call.locations.slice(0, MAX_CALL_PATHS)
      call.diffs = call.diffs.slice(0, MAX_CALL_PATHS)
      if (call.rawPaths) call.rawPaths = call.rawPaths.slice(0, MAX_CALL_PATHS)
      call.pathless = true
    }
    return call
  }

  /*
   * The silence watchdog. Only `maxDurationMs` ended a turn whose agent had
   * gone quiet, holding the project for 15 minutes. Armed while the run is
   * working and no tool call is pending or in progress (a long `npm test`
   * says nothing and is not silence); never while a question waits.
   */
  function watchSilence(run) {
    const state = inner.get(run.id)
    if (!state) return
    clearTimeout(state.silenceTimer)
    state.silenceTimer = null
    if (run.state !== "working" || state.abort || isFinal(run.state)) return
    if (run.toolCalls.some((call) => LIVE_CALLS.has(call.status))) return
    state.silenceTimer = setTimeout(() => abortRun(run, "silent"), silenceMs)
    state.silenceTimer.unref?.()
  }

  /** The mode an id names among the session's modes; an id it does not list is read by its name alone. */
  const modeOf = (entry, modeId) => entry.modes?.availableModes?.find((known) => known.id === modeId) ?? { id: modeId, name: "" }

  /*
   * The policy's mode check ran only at start; an agent that switched itself
   * into "accept edits" mid-run then wrote with no request for decide() to
   * see. Under `ask` and `edits` that switch stops the run.
   */
  function switchedToAuto(run, entry, modeId) {
    if (run.policy === "all" || (run.state !== "working" && run.state !== "permission")) return false
    return isAutoMode(modeOf(entry, modeId))
  }

  /**
   * Keeps an update while a session opens. With too many, the newest stay
   * (the new session speaks last). A session's last mode is kept apart from
   * that limit: the policy's mode check has to see it whatever else arrived.
   * With too many sessions, the one that spoke least recently goes, for the
   * same reason: a Map keeps a key where it was first set, so a session that
   * speaks again is deleted and set anew, at the end.
   */
  function holdUpdate(held, event) {
    if (event.kind === "mode") {
      held.modes.delete(event.sessionId)
      if (held.modes.size >= MAX_HELD_SESSIONS) held.modes.delete(held.modes.keys().next().value)
      held.modes.set(event.sessionId, event)
      return
    }
    if (held.events.length >= MAX_HELD_UPDATES) held.events.shift()
    held.events.push(event)
  }

  function onAgentEvent(entry, event) {
    // While the run's session opens, its id is not known yet, and the entry
    // still names the last run's: an update is held, and ensureSession
    // hands on the ones of the session that opened. One that names no session
    // breaks the protocol; it is held too, and handed on with the new
    // session's, so a mode it names cannot slip past the policy's mode check.
    if (entry.opening) {
      holdUpdate(entry.opening, event)
      return
    }
    // A late update from a session this process left behind says nothing
    // about the current one, and with no session open (still starting, or a
    // session/new that failed) nothing the agent says is a run's, named or not.
    if (!entry.sessionId || (event.sessionId && event.sessionId !== entry.sessionId)) return
    if (event.kind === "mode") {
      entry.currentModeId = event.modeId
      // What the agent itself last said, for applyPolicyMode to read after it asked for a mode.
      entry.modeSaid = event.modeId
    }
    const run = entry.runId ? runs.get(entry.runId) : null
    if (!run || isFinal(run.state)) return
    // Anything the agent sends is a sign of life, an update kind no one knows included.
    if (event.kind !== "tool-call" && event.kind !== "tool-update") watchSilence(run)
    switch (event.kind) {
      case "message":
        run.text = (run.text + event.text).slice(-textLimit)
        run.lastWords = (run.lastWords + event.text).slice(-textLimit)
        break
      case "thought":
        run.thought = (run.thought + event.text).slice(-THOUGHT_LIMIT)
        break
      case "tool-call":
      case "tool-update":
        // A call without an id cannot be told apart from another; it is not
        // remembered, so nothing can later be matched to it.
        if (!event.toolCall.id) return
        mergeToolCall(run, event.toolCall)
        if (run.filesSource !== "checkpoint") {
          run.filesTouched = filesFromCalls(run)
          run.filesSource = "agent"
        }
        watchSilence(run)
        break
      case "plan":
        run.plan = Array.isArray(event.entries) ? event.entries.slice(0, MAX_PLAN) : null
        break
      case "mode":
        run.mode = event.modeId
        if (switchedToAuto(run, entry, event.modeId)) {
          emit(run)
          abortRun(run, "mode")
          return
        }
        break
      case "session-info":
        if (event.sessionUrl && !run.sessionUrl) {
          entry.sessionUrl = event.sessionUrl
          run.sessionUrl = event.sessionUrl
          break
        }
        return
      case "config-options":
        if (Array.isArray(event.configOptions) && event.configOptions.length > 0) {
          entry.configOptions = event.configOptions
          try {
            onConfigOptions?.(run.agentId, event.configOptions)
          } catch {
            /* cache update failure must not affect the run */
          }
        }
        return
      default:
        return
    }
    emit(run)
  }

  /** The automatic answer under the run's policy, or null when the person decides. */
  async function decide(run, request) {
    if (run.policy === "all") return allowOption(request.options)
    if (run.policy === "ask") return null
    const asked = request.toolCall
    // Only an id the request names is matched to what the agent reported
    // earlier; the request's own kind wins over a remembered one.
    const known = asked.id ? run.toolCalls.find((call) => call.id === asked.id) : null
    const kind = asked.kind ?? known?.kind
    if (!AUTO_KINDS.has(kind)) return null
    if (asked.pathless || known?.pathless) return null
    const paths = new Set([...pathsOf(asked), ...(known ? pathsOf(known) : [])])
    if (paths.size === 0) return null
    const writes = kind === "edit" || kind === "delete"
    const roots = [...new Set([run.projectRoot, run.workspaceRoot])].sort((a, b) => b.length - a.length)
    const byRoot = new Map()
    for (const p of paths) {
      const candidate = agentPath(run.workspaceRoot, p)
      let matched = null
      for (const root of roots) {
        const resolved = resolveInside(root, candidate)
        if (resolved) {
          matched = { root, resolved }
          break
        }
      }
      if (!matched || ENV_FILE.test(path.basename(matched.resolved)) || ENV_FILE.test(path.basename(p))) return null
      if (writes && isProtectedEdit(matched.root, matched.resolved)) return null
      if (!byRoot.has(matched.root)) byRoot.set(matched.root, [])
      byRoot.get(matched.root).push(matched.resolved)
    }
    for (const [root, real] of byRoot) {
      const ignored = await ignoredPaths(root, real)
      if (!ignored.ok || ignored.ignored.length > 0) return null
      // A folder with no git repository has no checkpoint to undo from and no
      // ignore list to consult, so a write there waits for the person.
      if (writes && ignored.git !== true) return null
    }
    return allowOption(request.options)
  }

  /*
   * A permission is only ever answered for the turn that asked it. Once
   * session/prompt has answered, the turn is over and the checkpoint is being
   * saved: a request still in decide() then (its ignore check is async) or one
   * sent late is refused, never auto-approved, and never turns the run back to
   * "permission", which would let Stop claim a run that finishes "done".
   */
  async function onAgentPermission(entry, request) {
    const run = entry.runId ? runs.get(entry.runId) : null
    const state = run ? inner.get(run.id) : null
    if (!run || isFinal(run.state) || state.abort || !state.turnPending) return null
    const call = request.toolCall.id ? mergeToolCall(run, request.toolCall) : { ...request.toolCall, text: cut(request.toolCall.text, DIFF_TEXT_LIMIT), title: cut(request.toolCall.title, TITLE_LIMIT) }
    const automatic = await decide(run, request)
    // The client's own record first: it drops the prompt in the same step
    // that reads its answer, while turnPending is a few microtasks behind.
    const turnOver = entry.client.promptOpen?.(request.sessionId) === false
    if (turnOver || isFinal(run.state) || state.abort || !state.turnPending || entry.runId !== run.id) return null
    run.permissionLog.push({ toolCallId: call.id || null, kind: request.toolCall.kind ?? call.kind ?? null, title: call.title ?? null, answer: automatic ? `auto:${automatic}` : "asked" })
    if (run.permissionLog.length > 50) run.permissionLog.shift()
    if (automatic) {
      watchSilence(run)
      emit(run)
      return automatic
    }
    const requestId = `perm_${++state.permissionSeq}`
    return new Promise((resolve) => {
      state.pendingPermissions.set(requestId, resolve)
      run.permissions.push({ requestId, toolCall: copyCall({ ...call, kind: request.toolCall.kind ?? call.kind }), options: request.options })
      setState(run, "permission")
      watchSilence(run)
    })
  }

  function settlePermission(run, requestId, optionId) {
    const state = inner.get(run.id)
    const resolve = state?.pendingPermissions.get(requestId)
    if (!resolve) return false
    state.pendingPermissions.delete(requestId)
    const asked = run.permissions.find((request) => request.requestId === requestId)
    run.permissions = run.permissions.filter((request) => request.requestId !== requestId)
    // A refused tool never runs, and agents send no update to close it; left
    // "pending", it would hold the silence watchdog off for the rest of the turn.
    const kind = asked?.options?.find((option) => option.optionId === optionId)?.kind
    if (asked?.toolCall?.id && !(typeof kind === "string" && kind.startsWith("allow"))) {
      const call = run.toolCalls.find((known) => known.id === asked.toolCall.id)
      if (call && call.status === "pending") call.status = "failed"
    }
    resolve(optionId)
    if (run.state === "permission" && run.permissions.length === 0) {
      setState(run, "working")
      watchSilence(run)
    } else emit(run)
    return true
  }

  function cancelPermissions(run) {
    const state = inner.get(run.id)
    for (const [requestId] of state.pendingPermissions) settlePermission(run, requestId, null)
  }

  // ── Warm agent processes ─────────────────────────────────────────────────

  const warmKey = (root, agentId) => `${root}\0${agentId}`

  function dropEntry(entry, { immediate = false } = {}) {
    clearTimeout(entry.idleTimer)
    if (warm.get(entry.key) === entry) warm.delete(entry.key)
    const client = entry.client
    if (client.running) {
      dying.add(client)
      client.exited.then(() => dying.delete(client))
    }
    return client.close({ immediate })
  }

  /** Drops the entry and waits for its process to be gone, at most killGraceMs + 1 s. */
  function endEntry(entry) {
    let timer
    const bound = new Promise((resolve) => {
      timer = setTimeout(resolve, killGraceMs + 1_000)
      timer.unref?.()
    })
    return Promise.race([dropEntry(entry), bound]).finally(() => clearTimeout(timer))
  }

  /*
   * At most `maxWarm` agent processes stay warm: each is a whole agent (a
   * Node process, often hundreds of MB) per (root, agent) pair the person
   * ever sent to, kept for `idleMs`. Before another is kept, the one idle
   * longest goes; one working on a run is never ended here.
   */
  function evictIdleWarm() {
    while (warm.size >= maxWarm) {
      let oldest = null
      for (const entry of warm.values()) {
        if (entry.runId === null && (!oldest || (entry.idleSince ?? 0) < (oldest.idleSince ?? 0))) oldest = entry
      }
      if (!oldest) return
      dropEntry(oldest)
    }
  }

  async function ensureSession(run, agent, state) {
    const key = warmKey(run.workspaceRoot, agent.id)
    let entry = warm.get(key)
    if (entry && !entry.client.alive) {
      await endEntry(entry)
      entry = null
    }
    if (!entry) {
      entry = { key, runId: run.id, lastRunId: null, client: null, sessionId: null, sessionUrl: null, configOptions: [], opening: null, mcpKey: null, policy: null, modes: null, currentModeId: null, modeSaid: null, idleTimer: null }
      const holder = entry
      entry.client = createAcpClient({
        command: agent.path,
        args: agent.args,
        cwd: run.workspaceRoot,
        env: agentEnv(env),
        timeouts: clientTimeouts,
        graceMs: killGraceMs,
        onEvent: (event) => onAgentEvent(holder, event),
        onPermission: (request) => onAgentPermission(holder, request),
        onExit: () => {
          clearTimeout(holder.idleTimer)
          if (warm.get(holder.key) === holder) warm.delete(holder.key)
          // Whatever it left running in its group goes with it.
          holder.client.close()
        },
      })
      state.entry = entry
      const started = entry.client.start()
      run.agentPid = entry.client.pid
      emit(run)
      const init = await started
      if (!init.ok) {
        await endEntry(entry)
        return init
      }
      evictIdleWarm()
      warm.set(key, entry)
    }
    clearTimeout(entry.idleTimer)
    entry.runId = run.id
    state.entry = entry
    run.agentPid = entry.client.pid
    const mcpServers = supportedServers(entry.client.info?.agentCapabilities, state.mcpServers)
    run.mcp = mcpServers.length > 0
    if (run.mcp && state.mcpPrompt) state.prompt = state.mcpPrompt
    const mcpKey = JSON.stringify(mcpServers)
    // A reply goes on only in the session that asked, and only if no other
    // turn came between: that session holds the brief and nothing newer.
    // A send with `continueSession` goes on in the warm session when one is
    // open with the same MCP servers and policy; every other run opens a new
    // session.
    const resumable = Boolean(state.resume && entry.sessionId === state.resume.sessionId && entry.lastRunId === state.resume.runId)
    const continuing = Boolean(!state.resume && state.continueSession && entry.sessionId)
    let opened = false
    if ((!resumable && !continuing) || entry.mcpKey !== mcpKey || entry.policy !== run.policy) {
      opened = true
      // Until the answer names the new session, the entry names the last
      // run's. Its late words are not this run's, and the new session's first
      // words (an agent may send them with the answer) are: see onAgentEvent.
      entry.opening = { events: [], modes: new Map() }
      let session
      let held
      try {
        session = await entry.client.newSession({ cwd: run.workspaceRoot, mcpServers })
      } finally {
        // Also on a throw: an entry left "opening" would hold every update from then on.
        held = entry.opening
        entry.opening = null
      }
      if (!session.ok) {
        // The last run's session is not this run's: its late words must not
        // reach this run while execute ends the entry.
        entry.sessionId = null
        entry.sessionUrl = null
        return session
      }
      entry.sessionId = session.sessionId
      entry.sessionUrl = session.sessionUrl ?? null
      entry.configOptions = Array.isArray(session.configOptions) ? session.configOptions : []
      if (entry.configOptions.length > 0) {
        try {
          onConfigOptions?.(run.agentId, entry.configOptions)
        } catch {
          /* ignore cache callback errors */
        }
      }
      entry.mcpKey = mcpKey
      entry.policy = run.policy
      entry.modes = session.modes
      entry.currentModeId = session.modes?.currentModeId ?? null
      const answered = entry.currentModeId
      for (const event of held.events) if (!event.sessionId || event.sessionId === entry.sessionId) onAgentEvent(entry, event)
      // Of the new session's mode and one that names no session (the client reads it as ""), the one that does not ask wins, else the new session's.
      const own = held.modes.get(entry.sessionId)
      const unnamed = held.modes.get("")
      const said = unnamed && isAutoMode(modeOf(entry, unnamed.modeId)) && !(own && isAutoMode(modeOf(entry, own.modeId))) ? unnamed : own ?? unnamed
      if (said) onAgentEvent(entry, said)
      // An update can share the answer's chunk, so which of the two modes is
      // the newer one is not known here. When either makes changes without
      // asking, applyPolicyMode has to see that one and move the agent off it.
      if (answered && entry.currentModeId !== answered && isAutoMode(modeOf(entry, answered))) entry.currentModeId = answered
      // The view names the mode the registry acts on.
      if (run.mode !== null) run.mode = entry.currentModeId
    }
    // A session opened here (a restarted agent may reuse an id) is not it.
    if (resumable && !opened) {
      state.prompt = state.resume.prompt
      run.resumed = true
    } else if (continuing && !opened) {
      run.resumed = true
    }
    run.sessionId = entry.sessionId
    run.sessionUrl = entry.sessionUrl ?? null
    if (!run.sessionUrl && typeof resolveSessionUrl === "function" && run.sessionId) {
      const sid = run.sessionId
      const sessionCwd = run.workspaceRoot
      const agentPid = entry.client.pid
      state.sessionUrlPromise = Promise.resolve()
        .then(() => resolveSessionUrl({ agentId: run.agentId, sessionId: sid, cwd: sessionCwd, agentPid }))
        .then((url) => {
          const safe = safeSessionUrl(url, { allowCustomSchemes: true })
          if (!safe) return
          if (entry.sessionId === sid && !entry.sessionUrl) entry.sessionUrl = safe
          if (run.sessionId === sid && !run.sessionUrl) {
            run.sessionUrl = safe
            emit(run)
          }
        })
        .catch(() => {})
    }
    return { ok: true, entry }
  }

  /**
   * Applies user-selected ACP session config options (model, effort, mode, and
   * any other harness-advertised options) before `applyPolicyMode` runs.
   * Model + synthetic `__variant` go first so an agent that updates its
   * remaining `configOptions` per model (e.g. thought_level) sees them in order.
   */
  async function applyConfigOptions(run, entry, state) {
    const requested = state.configOptions
    if (!requested || Object.keys(requested).length === 0 || !entry.configOptions?.length) return { ok: true }
    const updateCache = (next) => {
      if (!Array.isArray(next) || next.length === 0) return
      entry.configOptions = next
      try {
        onConfigOptions?.(run.agentId, next)
      } catch {
        /* ignore */
      }
    }
    const modelOpt = entry.configOptions.find((opt) => opt.category === "model" || opt.id === "model")
    if (modelOpt && (modelOpt.id in requested || "__variant" in requested)) {
      const pickedModel = typeof requested[modelOpt.id] === "string" && requested[modelOpt.id] ? requested[modelOpt.id] : stripModelVariant(modelOpt.currentValue, modelOpt.options)
      const pickedVariant = typeof requested.__variant === "string" ? requested.__variant : ""
      let desired = pickedModel
      if (pickedVariant && modelOpt.options?.some((choice) => choice.value === `${pickedModel}/${pickedVariant}`)) {
        desired = `${pickedModel}/${pickedVariant}`
      }
      if (desired && desired !== modelOpt.currentValue && modelOpt.options?.some((choice) => choice.value === desired)) {
        let answer
        if (modelOpt.legacyModel) {
          answer = await entry.client.setModel(entry.sessionId, desired)
        } else {
          answer = await entry.client.setConfigOption(entry.sessionId, modelOpt.id, desired)
          if (!answer.ok && answer.reason === "rpc-error" && answer.code === -32601) {
            answer = await entry.client.setModel(entry.sessionId, desired)
          }
        }
        if (state.abort || !entry.client.alive) return answer
        if (answer.ok) {
          if (answer.configOptions?.length) updateCache(answer.configOptions)
          else modelOpt.currentValue = desired
        }
      }
    }
    for (const [configId, value] of Object.entries(requested)) {
      if (configId === "__variant" || configId === modelOpt?.id) continue
      const opt = entry.configOptions.find((candidate) => candidate.id === configId)
      if (!opt) continue
      const isMode = opt.category === "mode" || opt.id === "mode"
      if (opt.type === "boolean") {
        if (typeof value !== "boolean" || opt.currentValue === value) continue
      } else {
        if (typeof value !== "string" || opt.currentValue === value) continue
        const choice = opt.options?.find((candidate) => candidate.value === value)
        if (!choice) continue
        if (isMode && run.policy !== "all" && isAutoMode({ id: choice.value, name: choice.name })) continue
      }
      let answer = await entry.client.setConfigOption(entry.sessionId, opt.id, value, { type: opt.type })
      if (!answer.ok && isMode && answer.reason === "rpc-error" && answer.code === -32601 && typeof value === "string") {
        answer = await entry.client.setMode(entry.sessionId, value)
      }
      if (state.abort || !entry.client.alive) return answer
      if (answer.ok) {
        if (answer.configOptions?.length) updateCache(answer.configOptions)
        else opt.currentValue = value
        if (isMode && typeof value === "string") {
          entry.currentModeId = value
          run.mode = value
        }
      }
    }
    return { ok: true }
  }

  /*
   * The agent stays in a mode that asks, so every edit reaches decide(): an
   * "accept edits" mode lets the agent write wherever it likes without a
   * request, which no path check here could see.
   */
  async function applyPolicyMode(run, entry, agent) {
    if (run.policy === "all" || !entry.currentModeId) return { ok: true }
    const available = entry.modes?.availableModes ?? []
    const current = modeOf(entry, entry.currentModeId)
    if (!isAutoMode(current)) return { ok: true }
    const target = available.find((mode) => mode.id === "default" && !isAutoMode(mode)) ?? available.find((mode) => !isAutoMode(mode))
    const refusal = `${agent.name} is set to make changes without asking and offers no mode that asks first, so Dezzi did not start the run.`
    if (!target) return { ok: false, message: refusal, detail: `Current mode: ${current.id}` }
    // The agent's own word about its mode can share the answer's chunk, and
    // which of the two is the newer one is not known here. An agent that
    // names a mode that does not ask while it is given one that asks is told
    // once more; one that names it again did not take the mode. (A later
    // word, in a chunk of its own, finds the run working: switchedToAuto.)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      entry.modeSaid = null
      const answer = await entry.client.setMode(entry.sessionId, target.id)
      if (!answer.ok) return { ok: false, message: refusal, detail: answer.message }
      if (entry.modeSaid === null || !isAutoMode(modeOf(entry, entry.modeSaid))) {
        entry.currentModeId = target.id
        run.mode = target.id
        return { ok: true }
      }
    }
    return { ok: false, message: `${agent.name} did not stay in a mode that asks before it makes changes, so Dezzi did not start the run.`, detail: `After session/set_mode it named mode ${entry.modeSaid}` }
  }

  // ── Running ──────────────────────────────────────────────────────────────

  /**
   * `stage` is "start" while the agent is still being started (initialize,
   * session, mode): an agent that dies there never ran, and "in the middle of
   * the run" sent a designer looking for half-made changes. Measured with a
   * CloudCode binary macOS refused to run (killed at once, SIGKILL).
   */
  const sentenceFor = failureSentence

  function stopMessage(cause, run) {
    if (cause === "timeout") return `Stopped after ${duration(maxDurationMs)}, the longest one run may take.`
    if (cause === "closing") return "Stopped because Dezzi is closing."
    if (cause === "silent") return `Stopped: ${run.agentName} said nothing for ${duration(silenceMs)}.`
    if (cause === "mode") return `Stopped: ${run.agentName} switched to a mode that makes changes without asking.`
    return "Stopped."
  }

  function remember(run) {
    finishedOrder.push(run.id)
    while (finishedOrder.length > keepFinished) {
      const old = finishedOrder.shift()
      runs.delete(old)
      inner.delete(old)
    }
  }

  function lockRoots(run) {
    return run.workspaceRoot && run.workspaceRoot !== run.projectRoot ? [run.projectRoot, run.workspaceRoot] : [run.projectRoot]
  }

  function finalize(run, state, fields) {
    const internal = inner.get(run.id)
    clearTimeout(internal.maxTimer)
    clearTimeout(internal.killTimer)
    clearTimeout(internal.forceTimer)
    clearTimeout(internal.silenceTimer)
    cancelPermissions(run)
    // The root is free before anyone hears the run is final, so an undo asked
    // for in the same tick as "done" is not refused as busy.
    if (internal.active) {
      internal.active = false
      for (const locked of lockRoots(run)) activeRoots.delete(locked)
      queueMicrotask(pump)
    }
    setState(run, state, { ...fields, endedAt: Date.now(), stopping: false, permissions: [] })
    remember(run)
  }

  async function execute(run) {
    const state = inner.get(run.id)
    state.maxTimer = setTimeout(() => abortRun(run, "timeout"), maxDurationMs)
    state.maxTimer.unref?.()
    setState(run, "starting", { startedAt: Date.now() })
    const agent = agentRow(run.agentId)
    if (!agent || !agent.installed) {
      finalize(run, "failed", { message: `${agent?.name ?? run.agentId} is not installed on this Mac.`, checkpoint: { ...run.checkpoint, status: "none" } })
      return
    }
    // A binary inside the project or chosen workspace is the repo's, not the person's install.
    // A fixed table (`agents`, tests) names its own commands and is trusted.
    if (!agents && (isInsideFolder(run.projectRoot, agent.path) || isInsideFolder(run.workspaceRoot, agent.path))) {
      finalize(run, "failed", { message: `${agent.name} was found inside this project folder, not where it is installed, so Dezzi did not start it.`, detail: agent.path, checkpoint: { ...run.checkpoint, status: "none" } })
      return
    }

    let checkpointRoot = run.projectRoot
    let repo
    if (run.workspaceRoot !== run.projectRoot) {
      const [workspaceRepo, projectRepo] = await Promise.all([repoOf(run.workspaceRoot), repoOf(run.projectRoot)])
      if (workspaceRepo && (isInsideFolder(run.workspaceRoot, run.projectRoot) || !projectRepo)) {
        checkpointRoot = run.workspaceRoot
        repo = workspaceRepo
      } else {
        checkpointRoot = run.projectRoot
        repo = projectRepo
      }
    } else {
      repo = await repoOf(run.projectRoot)
    }
    run.checkpointRoot = checkpointRoot

    const [before, session] = await Promise.all([
      takeSnapshot(checkpointRoot, { timeoutMs: snapshotTimeoutMs }),
      ensureSession(run, agent, state),
    ])
    run.repo = repo
    run.checkpoint = before.available ? { status: "pending", reason: null, files: null } : { status: "unavailable", reason: before.reason, files: null }

    if (state.abort || !session.ok) {
      discardSnapshot(before)
      if (state.entry) await endEntry(state.entry)
      if (state.abort) {
        finalize(run, "stopped", { message: stopMessage(state.abort, run), checkpoint: { ...run.checkpoint, status: "none" } })
      } else if (session.reason === "needs-sign-in") {
        finalize(run, "needs-sign-in", {
          message: `${agent.name} needs you to sign in before it can work here. Sign in to ${agent.name} in a terminal, then send again.`,
          detail: session.message,
          authMethods: session.authMethods ?? [],
          checkpoint: { ...run.checkpoint, status: "none" },
        })
      } else {
        finalize(run, "failed", { message: sentenceFor(session, agent, "start"), detail: session.message, checkpoint: { ...run.checkpoint, status: "none" } })
      }
      return
    }

    const entry = session.entry
    const configured = await applyConfigOptions(run, entry, state)
    if (state.abort || !configured.ok) {
      discardSnapshot(before)
      await endEntry(entry)
      if (state.abort) finalize(run, "stopped", { message: stopMessage(state.abort, run), checkpoint: { ...run.checkpoint, status: "none" } })
      else finalize(run, "failed", { message: sentenceFor(configured, agent, "start"), detail: configured.message ?? null, checkpoint: { ...run.checkpoint, status: "none" } })
      return
    }
    const mode = await applyPolicyMode(run, entry, agent)
    if (state.abort || !mode.ok) {
      discardSnapshot(before)
      // A session left in a mode that does not ask is not kept for a later run.
      if (!mode.ok || state.abort) await endEntry(entry)
      if (state.abort) finalize(run, "stopped", { message: stopMessage(state.abort, run), checkpoint: { ...run.checkpoint, status: "none" } })
      else finalize(run, "failed", { message: mode.message, detail: mode.detail ?? null, checkpoint: { ...run.checkpoint, status: "none" } })
      return
    }
    setState(run, "working")
    watchSilence(run)
    state.turnPending = true
    // Marked over in the prompt's own callback, the first thing queued once it
    // answers: a permission request read from the same chunk of output is
    // already in onAgentPermission, and its re-check after decide() must see
    // the turn as over, not wait for the race and this await to unwind.
    const answered = entry.client.prompt(entry.sessionId, state.prompt).then((result) => {
      state.turnPending = false
      return result
    })
    const turn = await Promise.race([answered, state.forced])
    state.turnPending = false
    clearTimeout(state.maxTimer)
    clearTimeout(state.killTimer)
    clearTimeout(state.forceTimer)
    clearTimeout(state.silenceTimer)
    cancelPermissions(run)

    // An agent that was killed or quit is gone, with its process group, before
    // the "after" snapshot: a write it makes while dying belongs to this run.
    // So is one that was stopped and acknowledged it: a tool it started and
    // did not stop could write after the snapshot, into the next run's diff.
    if (state.abort || (!turn.ok && (turn.reason === "exited" || turn.reason === "closed")) || !entry.client.alive) await endEntry(entry)

    // The checkpoint first: the next run on this root waits for it.
    let finalState
    const fields = {}
    if (state.abort) {
      finalState = "stopped"
      fields.message = stopMessage(state.abort, run)
      if (turn.ok) fields.stopReason = turn.stopReason
    } else if (turn.ok) {
      finalState = "done"
      fields.stopReason = turn.stopReason
      if (turn.stopReason === "refusal") fields.message = `${agent.name} declined to make this change.`
      else if (turn.stopReason === "max_tokens" || turn.stopReason === "max_turn_requests") fields.message = `${agent.name} stopped early: it reached its limit for one run.`
      else if (turn.stopReason === "cancelled") fields.message = `${agent.name} cancelled the run.`
    } else if (turn.reason === "needs-sign-in") {
      finalState = "needs-sign-in"
      fields.message = `${agent.name} needs you to sign in before it can work here. Sign in to ${agent.name} in a terminal, then send again.`
      fields.authMethods = turn.authMethods ?? []
      fields.detail = turn.message
    } else {
      finalState = "failed"
      fields.message = sentenceFor(turn, agent)
      fields.detail = turn.message
    }

    if (before.available) {
      run.checkpoint = { status: "saving", reason: null, files: null }
      emit(run)
      const saved = await finishCheckpoint({ runId: run.id, before, limits: checkpointLimits, timeoutMs: snapshotTimeoutMs, reported: reportedPaths(run) })
      if (saved.available) {
        fields.checkpoint = { status: "ready", reason: null, files: saved.files }
        fields.filesTouched = saved.files.map((file) => ({ path: file.path, change: file.change }))
        fields.filesSource = "checkpoint"
        fields.lines = typeof saved.added === "number" && typeof saved.removed === "number" ? { added: saved.added, removed: saved.removed } : null
        fields.proof = saved.proof ?? null
      } else {
        fields.checkpoint = { status: "unavailable", reason: saved.reason, files: null }
      }
      for (const prunedId of pruneCheckpoints(checkpointRoot, { keep: keepCheckpoints })) {
        const old = runs.get(prunedId)
        if (!old || old === run || old.checkpoint.status !== "ready") continue
        old.checkpoint = { ...old.checkpoint, status: "unavailable", reason: `Only the newest ${keepCheckpoints} runs in a project can be undone.` }
        emit(old)
      }
    } else discardSnapshot(before)

    // Give an in-flight session URL lookup a brief moment to settle on a fast turn.
    if (state.sessionUrlPromise && !run.sessionUrl) {
      let urlTimer
      await Promise.race([
        state.sessionUrlPromise,
        new Promise((resolve) => {
          urlTimer = setTimeout(resolve, 500)
          urlTimer.unref?.()
        }),
      ]).finally(() => clearTimeout(urlTimer))
    }

    // A failed or cancelled turn may have left the agent's session unusable;
    // the next run on this process opens a new one.
    if (!turn.ok || turn.stopReason === "cancelled") {
      entry.sessionId = null
      entry.sessionUrl = null
    }
    if (entry.client.alive && !closed) {
      entry.runId = null
      entry.lastRunId = run.id
      entry.idleSince = Date.now()
      clearTimeout(entry.idleTimer)
      entry.idleTimer = setTimeout(() => dropEntry(entry), idleMs)
      entry.idleTimer.unref?.()
    }
    finalize(run, finalState, fields)
  }

  // ── The check behind Connect (probe) ─────────────────────────────────────

  /** agentId → the probe in flight, shared by every caller for that agent. */
  const probes = new Map()
  /** Probes that hold a slot: { client, dir }. */
  const probing = new Set()
  const probeWaiters = []
  let probeSlots = 0

  function takeProbeSlot() {
    if (probeSlots < MAX_PROBES) {
      probeSlots += 1
      return Promise.resolve()
    }
    return new Promise((resolve) => probeWaiters.push(resolve))
  }

  function giveProbeSlot() {
    const next = probeWaiters.shift()
    if (next) next()
    else probeSlots -= 1
  }

  /** Ends the probe's process and group (at most killGraceMs + 1 s), then removes its folder. */
  async function endProbe(record) {
    const client = record.client
    if (client) {
      let timer
      const bound = new Promise((resolve) => {
        timer = setTimeout(resolve, killGraceMs + 1_000)
        timer.unref?.()
      })
      await Promise.race([client.close(), bound]).finally(() => clearTimeout(timer))
      if (client.running) {
        dying.add(client)
        client.exited.then(() => dying.delete(client))
      }
    }
    probing.delete(record)
    try {
      fs.rmSync(record.dir, { recursive: true, force: true })
    } catch {
      /* the OS temp folder clears it */
    }
  }

  async function runProbe(agentId, timeoutMs, { withOptions = false, onProbed = null } = {}) {
    const agent = agentRow(agentId)
    if (!agent) return { ok: false, reason: "unknown", message: "Dezzi does not know that agent." }
    if (!agent.installed) return { ok: false, reason: "missing-binary", message: sentenceFor({ reason: "missing-binary" }, agent, "check") }
    await takeProbeSlot()
    let record = null
    try {
      if (closed) return { ok: false, reason: "closed", message: sentenceFor({ reason: "closed" }, agent, "check") }
      // Not a project and not the home folder: an agent reads settings and
      // instructions from where it starts, and a check must read none.
      record = { client: null, dir: fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-check-")) }
      probing.add(record)
      const holder = record
      record.client = createAcpClient({
        command: agent.path,
        args: agent.args,
        cwd: record.dir,
        env: agentEnv(env),
        timeouts: { ...clientTimeouts, initialize: timeoutMs, sessionNew: timeoutMs },
        graceMs: killGraceMs,
        onExit: () => holder.client?.close(),
      })
      const init = await record.client.start()
      if (!init.ok) return { ok: false, reason: init.reason, message: sentenceFor(init, agent, "check", { timeoutMs }) }
      if (!withOptions) return { ok: true, agentInfo: init.agentInfo ?? null }
      const session = await record.client.newSession({ cwd: record.dir, mcpServers: [] })
      if (typeof onProbed === "function" && record.client.pid) {
        try {
          await onProbed({ agentId, pid: record.client.pid })
        } catch {
          /* best-effort discovery must not fail the probe */
        }
      }
      if (!session.ok) return { ok: true, agentInfo: init.agentInfo ?? null, configOptions: [] }
      return { ok: true, agentInfo: init.agentInfo ?? null, configOptions: session.configOptions ?? [] }
    } finally {
      if (record) await endProbe(record)
      giveProbeSlot()
    }
  }

  function pump() {
    if (closed) return
    for (let index = 0; index < queue.length; ) {
      if (executions.size >= maxConcurrent) return
      const run = queue[index]
      const roots = lockRoots(run)
      if (roots.some((locked) => activeRoots.has(locked) || undoingRoots.has(locked))) {
        index += 1
        continue
      }
      queue.splice(index, 1)
      for (const locked of roots) activeRoots.add(locked)
      inner.get(run.id).active = true
      const execution = execute(run)
        .catch((error) => {
          if (!isFinal(run.state)) finalize(run, "failed", { message: "The run stopped on an internal error.", detail: error.message })
        })
        .finally(() => {
          const internal = inner.get(run.id)
          if (internal?.active) {
            internal.active = false
            for (const locked of roots) activeRoots.delete(locked)
          }
          executions.delete(execution)
          pump()
        })
      executions.add(execution)
    }
  }

  function abortRun(run, cause) {
    if (!run || isFinal(run.state)) return false
    const state = inner.get(run.id)
    if (run.state === "queued") {
      const index = queue.indexOf(run)
      if (index !== -1) queue.splice(index, 1)
      state.abort = cause
      finalize(run, "stopped", { message: stopMessage(cause, run), checkpoint: { ...run.checkpoint, status: "none" } })
      return true
    }
    if (state.abort) return true
    // The agent's turn is over and the checkpoint is being saved: there is
    // nothing left to stop, and saying so would leave a warm "stopped" agent.
    // Whatever the state reads then: only "starting" comes before the turn.
    if (state.active && !state.turnPending && run.state !== "starting") return false
    state.abort = cause
    run.stopping = true
    const entry = state.entry
    if (run.state === "starting") {
      // Nothing was asked yet; killing the process ends start/session at once.
      if (entry) dropEntry(entry)
    } else if (entry) {
      entry.client.cancel(entry.sessionId)
      cancelPermissions(run)
      state.killTimer = setTimeout(() => {
        if (!state.turnPending) return
        dropEntry(entry)
        // The prompt answers once the process is gone; should even SIGKILL
        // not end it, the run still ends rather than hold its root for good.
        state.forceTimer = setTimeout(() => state.force({ ok: false, reason: "closed", message: "The agent did not end after it was killed." }), killGraceMs + 1_000)
        state.forceTimer.unref?.()
      }, stopGraceMs)
      state.killTimer.unref?.()
    }
    emit(run)
    return true
  }

  return {
    start({ projectRoot, workspaceRoot = null, agentId, prompt, changeId = null, app = null, mcpServers = [], permission = "edits", mcpPrompt = null, resume = null, continueSession = false, configOptions = null } = {}) {
      if (closed) throw new Error("The run registry is closed.")
      if (typeof projectRoot !== "string" || !projectRoot) throw new TypeError("start: projectRoot is required")
      const root = nativeRoot(projectRoot)
      if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new TypeError(`start: ${projectRoot} is not a folder`)
      const workspace = workspaceRoot ? nativeRoot(workspaceRoot) : root
      if (workspace !== root && (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory())) {
        throw new TypeError(`start: ${workspaceRoot} is not a folder`)
      }
      if (typeof prompt !== "string" || !prompt.trim()) throw new TypeError("start: prompt is required")
      if (mcpPrompt !== null && (typeof mcpPrompt !== "string" || !mcpPrompt.trim())) throw new TypeError("start: mcpPrompt must be a non-empty string")
      if (!PERMISSION_POLICIES.includes(permission)) throw new TypeError(`start: permission must be one of ${PERMISSION_POLICIES.join(", ")}`)
      if (resume !== null && [resume?.sessionId, resume?.runId, resume?.prompt].some((value) => typeof value !== "string" || !value.trim())) {
        throw new TypeError("start: resume must be { sessionId, runId, prompt } strings")
      }
      const cleanedConfig = cleanConfigMap(configOptions, { strict: true })
      const servers = checkMcpServers(mcpServers)
      const known = agents ? agents.some((agent) => agent.id === agentId) : detectAgents({ env, extraDirs }).some((agent) => agent.id === agentId)
      if (!known) throw new TypeError(`start: unknown agent ${agentId}`)
      // A waiting run holds its prompt (up to a brief and a half) until it
      // starts, and each run on a root waits up to maxDurationMs for the one
      // before it, so the line is bounded rather than left to grow.
      if (queue.filter((waiting) => waiting.projectRoot === root).length >= maxQueuedPerRoot) {
        throw queueFull(`${maxQueuedPerRoot} changes are already waiting for an agent in this project`, "Wait for one to finish, or stop one in the Actions tab, then send again.")
      }
      if (queue.length >= maxQueued) {
        throw queueFull(`${maxQueued} changes are already waiting for agents`, "Wait for one to finish, or stop one in the Actions tab, then send again.")
      }
      const id = `run_${Date.now().toString(36)}_${crypto.randomBytes(5).toString("hex")}`
      const row = agentRow(agentId)
      const run = {
        id,
        projectRoot: root,
        workspaceRoot: workspace,
        checkpointRoot: root,
        agentId,
        agentName: row?.name ?? agentId,
        changeId,
        app,
        policy: permission,
        state: "queued",
        message: null,
        detail: null,
        stopReason: null,
        text: "",
        lastWords: "",
        thought: "",
        toolCalls: [],
        plan: null,
        mode: null,
        repo: null,
        lines: null,
        proof: null,
        mcp: false,
        permissions: [],
        permissionLog: [],
        authMethods: null,
        filesTouched: null,
        filesSource: null,
        checkpoint: { status: "pending", reason: null, files: null },
        sessionId: null,
        sessionUrl: null,
        configOptions: cleanedConfig,
        resumed: false,
        agentPid: null,
        stopping: false,
        createdAt: Date.now(),
        startedAt: null,
        endedAt: null,
      }
      runs.set(id, run)
      const internal = {
        seq: ++seq,
        prompt,
        mcpPrompt,
        mcpServers: servers,
        resume: resume ? { sessionId: resume.sessionId, runId: resume.runId, prompt: resume.prompt } : null,
        continueSession: continueSession === true,
        configOptions: cleanedConfig,
        abort: null,
        entry: null,
        sessionUrlPromise: null,
        maxTimer: null,
        killTimer: null,
        forceTimer: null,
        silenceTimer: null,
        force: null,
        forced: null,
        turnPending: false,
        permissionSeq: 0,
        pendingPermissions: new Map(),
      }
      internal.forced = new Promise((resolve) => (internal.force = resolve))
      inner.set(id, internal)
      queue.push(run)
      emit(run)
      pump()
      return id
    },

    stop(runId) {
      return abortRun(runs.get(runId), "person")
    },

    answerPermission(runId, requestId, optionId) {
      const run = runs.get(runId)
      if (!run || isFinal(run.state)) return false
      const request = run.permissions.find((entry) => entry.requestId === requestId)
      if (!request) return false
      if (optionId !== null && !request.options.some((option) => option.optionId === optionId)) return false
      return settlePermission(run, requestId, optionId)
    },

    async undo(runId, { partial = false, projectRoot = null } = {}) {
      const run = runs.get(runId)
      if (run && !isFinal(run.state)) return { ok: false, reason: "running", message: "This run is still going; stop it first.", restored: [] }
      const named = typeof projectRoot === "string" && projectRoot ? nativeRoot(projectRoot) : null
      if (run && named && named !== run.projectRoot) return { ok: false, reason: "project-missing", message: "This run belongs to another project folder.", restored: [] }
      const root = run?.checkpointRoot ?? run?.projectRoot ?? named
      if (!root) return { ok: false, reason: "no-checkpoint", message: "This run is not known here; name its project folder to undo it.", restored: [] }
      const record = readCheckpoint(runId)
      if (!record) return { ok: false, reason: "no-checkpoint", message: run?.checkpoint.reason ?? "There is nothing saved for this run.", restored: [] }
      if (record.projectRoot !== root) return { ok: false, reason: "project-missing", message: "The saved checkpoint belongs to another project folder.", restored: [] }
      const locked = [...new Set([run?.projectRoot, run?.workspaceRoot, root].filter(Boolean))]
      if (locked.some((entry) => activeRoots.has(entry) || undoingRoots.has(entry))) {
        return { ok: false, reason: "busy", message: "An agent is working in this project; undo when it finishes.", restored: [] }
      }
      for (const entry of locked) undoingRoots.add(entry)
      try {
        const result = await undoRun(runId, { partial, projectRoot: root })
        if (run && result.ok) {
          run.checkpoint = { ...run.checkpoint, status: "undone", restored: result.restored }
          emit(run)
        }
        return result
      } finally {
        for (const entry of locked) undoingRoots.delete(entry)
        pump()
      }
    },

    /*
     * Undo of several runs of one change (decision set D8), `runIds` oldest
     * first, put back newest first. The project stays locked for the whole
     * chain, so no queued run starts on a half-undone tree, and the queue
     * moves once, at the end. The chain is folded into one checkpoint
     * (`foldChain`) and put back by undoRun, so a strict undo makes every
     * check undoRun makes, for every run, before it writes anything. Runs the
     * registry no longer holds are read from their checkpoints.
     */
    async undoChain(runIds, { partial = false, projectRoot = null } = {}) {
      const ids = Array.isArray(runIds) ? runIds.filter((id) => typeof id === "string" && id) : []
      const named = typeof projectRoot === "string" && projectRoot ? nativeRoot(projectRoot) : null
      if (ids.length === 0) return { ok: true, restored: [], skipped: [], undone: [] }
      for (const id of ids) {
        const run = runs.get(id)
        if (run && !isFinal(run.state)) return { ok: false, reason: "running", message: "This run is still going; stop it first.", restored: [] }
        if (run && named && named !== run.projectRoot) return { ok: false, reason: "project-missing", message: "This run belongs to another project folder.", restored: [] }
      }
      const newest = runs.get(ids.at(-1))
      const root = newest?.checkpointRoot ?? newest?.projectRoot ?? named
      if (!root) return { ok: false, reason: "no-checkpoint", message: "This run is not known here; name its project folder to undo it.", restored: [] }
      const records = ids.map((id) => ({ id, record: readCheckpoint(id) }))
      if (records.some(({ record }) => !record)) return { ok: false, reason: "no-checkpoint", message: "The saved checkpoint of a run of this change is gone, so nothing was undone.", restored: [] }
      if (records.some(({ record }) => record.projectRoot !== root)) return { ok: false, reason: "project-missing", message: "The saved checkpoint belongs to another project folder.", restored: [] }
      const locked = [...new Set([newest?.projectRoot, newest?.workspaceRoot, root].filter(Boolean))]
      if (locked.some((entry) => activeRoots.has(entry) || undoingRoots.has(entry))) {
        return { ok: false, reason: "busy", message: "An agent is working in this project; undo when it finishes.", restored: [] }
      }
      for (const entry of locked) undoingRoots.add(entry)
      const open = records.filter(({ record }) => !record.undoneAt)
      const settle = (id, restored) => {
        const run = runs.get(id)
        if (run) {
          run.checkpoint = { ...run.checkpoint, status: "undone", restored }
          emit(run)
        }
      }
      try {
        if (open.length <= 1) {
          if (!open.length) return { ok: true, restored: [], skipped: [], undone: [] }
          const result = await undoRun(open[0].id, { partial, projectRoot: root })
          if (!result.ok) return { ...result, undone: [] }
          settle(open[0].id, result.restored)
          return { ...result, undone: [open[0].id] }
        }
        const fold = foldChain(open)
        if (!fold) return { ok: false, reason: "no-checkpoint", message: "The saved checkpoint of a run of this change is damaged, so nothing was undone.", restored: [] }
        const foldId = writeFold(open.map(({ id }) => id), root, fold)
        const result = await undoRun(foldId, { partial, projectRoot: root })
        // One that stopped part way keeps its record, so undoing again resumes it.
        if (!result.ok) {
          if (result.reason !== "failed") fs.rmSync(checkpointDir(foldId), { recursive: true, force: true })
          return { ...result, undone: [] }
        }
        for (const { id, record } of open) {
          markUndone(id, result.restored)
          settle(id, result.restored.filter((item) => record.files.some((file) => file?.path === item)))
        }
        fs.rmSync(checkpointDir(foldId), { recursive: true, force: true })
        return { ...result, undone: open.map(({ id }) => id) }
      } catch (error) {
        return { ok: false, reason: "failed", message: `The undo stopped: ${error?.message ?? error}`, restored: [] }
      } finally {
        for (const entry of locked) undoingRoots.delete(entry)
        pump()
      }
    },

    get(runId) {
      const run = runs.get(runId)
      return run ? viewOf(run) : null
    },

    list({ projectRoot } = {}) {
      const root = projectRoot ? nativeRoot(projectRoot) : null
      const order = (run) => inner.get(run.id)?.seq ?? 0
      return [...runs.values()]
        .filter((run) => !root || run.projectRoot === root)
        .sort((a, b) => b.createdAt - a.createdAt || order(b) - order(a))
        .map(viewOf)
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    agents() {
      return listAgents({ agents, env, extraDirs })
    },

    /** The check behind Connect; see "The check (probe)" at the top of this file. */
    probe(agentId, { timeoutMs = probeTimeoutMs } = {}) {
      if (closed) return Promise.resolve({ ok: false, reason: "closed", message: "Dezzi is closing, so the agent was not checked." })
      const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : probeTimeoutMs
      const key = String(agentId)
      let running = probes.get(key)
      if (!running) {
        running = runProbe(agentId, ms)
          .catch((error) => ({ ok: false, reason: "failed", message: `${agentRow(agentId)?.name ?? "The agent"} could not be checked.`, detail: error?.message ?? String(error) }))
          .finally(() => {
            if (probes.get(key) === running) probes.delete(key)
          })
        probes.set(key, running)
      }
      return running
    },

    /** One-shot probe that opens a session in a temp dir to discover the harness's ACP configOptions, then closes. */
    probeOptions(agentId, { timeoutMs = probeTimeoutMs, onProbed = null } = {}) {
      if (closed) return Promise.resolve({ ok: false, reason: "closed", message: "Dezzi is closing, so the agent was not checked." })
      const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : probeTimeoutMs
      const key = `opts:${agentId}`
      let running = probes.get(key)
      if (!running) {
        running = runProbe(agentId, ms, { withOptions: true, onProbed })
          .catch((error) => ({ ok: false, reason: "failed", message: `${agentRow(agentId)?.name ?? "The agent"} could not be checked.`, detail: error?.message ?? String(error) }))
          .finally(() => {
            if (probes.get(key) === running) probes.delete(key)
          })
        probes.set(key, running)
      }
      return running
    },

    /** Pids of the agent processes still running (warm, working, or being closed). */
    pids() {
      const pids = new Set()
      for (const entry of warm.values()) if (entry.client.running) pids.add(entry.client.pid)
      for (const [id, state] of inner) {
        if (!isFinal(runs.get(id)?.state) && state.entry?.client.running) pids.add(state.entry.client.pid)
      }
      for (const client of dying) if (client.running) pids.add(client.pid)
      for (const record of probing) if (record.client?.running) pids.add(record.client.pid)
      return [...pids]
    },

    async close({ immediate = false } = {}) {
      closed = true
      for (const run of [...queue]) abortRun(run, "closing")
      const clients = new Set(dying)
      for (const entry of warm.values()) clients.add(entry.client)
      for (const [id, state] of inner) {
        const run = runs.get(id)
        if (run && !isFinal(run.state)) {
          state.abort = state.abort ?? "closing"
          cancelPermissions(run)
        }
        if (state.entry) clients.add(state.entry.client)
      }
      for (const record of probing) if (record.client) clients.add(record.client)
      for (const entry of warm.values()) clearTimeout(entry.idleTimer)
      warm.clear()
      const exits = [...clients].map((client) => client.close({ immediate }))
      if (immediate) {
        // An exit hook cannot wait for a probe to clean up after itself.
        for (const record of probing) {
          try {
            fs.rmSync(record.dir, { recursive: true, force: true })
          } catch {
            /* the OS temp folder clears it */
          }
        }
        return
      }
      await Promise.all(exits)
      await Promise.all([...executions, ...probes.values()])
    },
  }
}
