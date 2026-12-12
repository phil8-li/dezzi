/**
 * An Agent Client Protocol (ACP) v1 client over stdio: Dezzi starts a
 * coding agent the person already installed (`cloudcode acp`, `jetski acp`, …)
 * as a child process and drives one conversation with it.
 *
 * Hand-rolled rather than `@agentclientprotocol/sdk`: the client half of v1
 * that this package needs is a dozen messages, and a dependency here would be
 * one more thing for a company npm mirror to lag on. Protocol version 1 is
 * pinned; v2 renames methods (`authenticate` → `auth/login`) and is in beta.
 *
 * Dezzi holds no credentials and calls no model. The agent signs in with
 * its own account; when it has not, this client reports "needs sign-in" with
 * the agent's `authMethods` and does not try to sign in for it.
 *
 * ## Wire
 *
 * Newline-delimited JSON-RPC 2.0 on the child's stdin/stdout. stderr is kept in
 * a small ring buffer, only to explain a failure. A stdout line that is not
 * JSON (an agent that logs to stdout) is kept in a second ring and otherwise
 * ignored: it never fails a call by itself, but a call whose answer never
 * comes still ends at its timeout (a prompt has none: the caller bounds it).
 * A line longer than `maxLineChars` (16 MB) is dropped as it streams, never
 * held whole; when it was the answer to a pending call, that call answers
 * "rpc-error".
 *
 * The client declares no `fs` and no `terminal` capability, so the agent reads,
 * writes and runs commands with its own tools, in the session's `cwd`.
 *
 * ## The connection, as a machine
 *
 *   idle      --start()--------------------------> spawning
 *   idle      --close()--------------------------> exited  (nothing to end; `exited` settles)
 *   spawning  --spawn error (ENOENT …)-----------> exited  (start answers missing-binary / spawn-failed)
 *   spawning  --initialize answered, version 1---> ready   (start answers ok + agentInfo, authMethods)
 *   spawning  --initialize error / timeout /-----> closing --> exited (start answers the failure
 *              another version                                once the child is gone)
 *   ready     --child exits----------------------> exited  (every pending call answers "exited",
 *                                                            after its last output is read)
 *   ready     --stdout ends, child stays---------> closing --> exited (pending calls answer "exited")
 *   any       --close()--------------------------> closing --child gone--> exited
 *                                                   (SIGTERM to the child's group, SIGKILL after
 *                                                    graceMs; pending calls answer "closed" only
 *                                                    once the child is gone, so nothing it does
 *                                                    after close() lands after its caller moved on)
 *
 * "Gone" is the `close` event, after the child's output is read to its end,
 * not `exit`, which can come first and lose the answer the agent wrote just
 * before it quit. When the child exits but something it started holds its
 * output open, the output is cut a second later. After any close() the whole
 * process group is killed, also when the agent had already exited on its own,
 * so a tool or MCP server it left running does not outlive it.
 *
 * ## Every call answers a value, never throws, never hangs
 *
 *   { ok: true, ... }                                   success
 *   { ok: false, reason, message, ... }                 failure, `reason` one of:
 *
 *   reason            when                                              extra fields
 *   ----------------  ------------------------------------------------  -------------------
 *   missing-binary    the command is not on disk / not executable         —
 *   spawn-failed      any other spawn error                               —
 *   exited            the child exited before answering                   code, signal
 *   closed            close() was called before the answer came           —
 *   timeout           no answer within the call's timeout                 —
 *   needs-sign-in     the agent answered JSON-RPC -32000 (auth required)  authMethods
 *   rpc-error         the agent answered any other JSON-RPC error         code, data
 *   not-ready         a session call before start() succeeded             —
 *   protocol          the agent picked a protocol version other than 1    —
 *
 * `message` is the agent's or the OS's own words plus the stderr tail; the run
 * registry turns a reason into a sentence for a designer.
 *
 * ## Events (`onEvent(event)`), normalized from `session/update`
 *
 *   kind          fields
 *   ------------  -----------------------------------------------------------
 *   message       sessionId, text                    (agent_message_chunk, text only)
 *   thought       sessionId, text                    (agent_thought_chunk)
 *   tool-call     sessionId, toolCall                (tool_call: a new call, full state)
 *   tool-update   sessionId, toolCall                (tool_call_update: only fields present)
 *   plan          sessionId, entries [{content, priority, status}]
 *   mode          sessionId, modeId                  (current_mode_update)
 *   other         sessionId, type, raw               (any other or unknown update; never throws)
 *
 * A `toolCall` is `{ id, title?, kind?, status?, locations?: [{path, line?}],
 * diffs?: [{path, oldText, newText}], rawPaths?: [path], pathless?: true,
 * text?, command? }`; an update carries only what it changes, the way the protocol's
 * `tool_call_update` does: `diffs` only when the content holds a diff, never
 * an empty list that would read as "no files". `rawPaths` are the path-like
 * strings in the call's `rawInput` (`file_path`, `destination`, `files`,
 * nested `edits: [{ path }]`, …; see `rawPathsOf`), so a caller deciding by
 * path sees every file the call names; `pathless` marks a location or diff
 * that names no usable path, or a `rawInput` too large or deep to read whole,
 * which such a caller must treat as "cannot tell". `command` is the first line
 * of a string `rawInput.command`, trimmed, at most 200 characters.
 *
 * ## Requests from the agent
 *
 *   session/request_permission  → onPermission({ sessionId, toolCall, options }),
 *                                 which answers an offered `optionId` (a string or
 *                                 `{ optionId }`) or null / `{ cancelled: true }`.
 *                                 Anything else, a throw, or an id that was not
 *                                 offered answers "cancelled". `cancel(sessionId)`
 *                                 answers that session's open requests "cancelled"
 *                                 at once, as the protocol requires.
 *   anything else               → JSON-RPC -32601 "method not found".
 */

import { spawn } from "node:child_process"
import http from "node:http"
import path from "node:path"
import { isLoopbackHost } from "./chooser-url.mjs"

const PROTOCOL_VERSION = 1
const AUTH_REQUIRED = -32000
const METHOD_NOT_FOUND = -32601

/** Per-call timeouts. A prompt has none by default: the run registry bounds a whole run. */
const DEFAULT_TIMEOUTS = Object.freeze({
  initialize: 30_000,
  sessionNew: 60_000,
  setMode: 15_000,
  prompt: 0,
})

const RING_LINES = 40
const RING_LINE_CHARS = 400
const MAX_LINE_CHARS = 16 * 1024 * 1024
// After the child exits, how long its output may stay open (held by something
// it started) before it is cut; and how long a closed stdout waits for the
// exit that usually follows before the child is ended.
const DRAIN_MS = 1_000
const EOF_GRACE_MS = 1_000
/*
 * Keys in a tool's `rawInput` whose strings are read as paths: `path`/`paths`,
 * `file`/`files`/`filename`, `dir`/`directory`, `cwd`, the move words, any key
 * ending in `path`, and `_file`/`_dir`-style and camelCase `File`/`Dir`
 * suffixes. A key that only ends in "file" in lower case (`profile`) is not one.
 */
const RAW_PATH_KEY = /^(paths?|files?|file_?names?|dirs?|director(y|ies)|cwd|destination|source|target|dest)$|paths?$|[_-](files?|file_?names?|dirs?|director(y|ies))$/i
const RAW_PATH_CAMEL = /[a-z0-9](Files?|File[Nn]ames?|Dirs?|Director(y|ies))$/
/** Bounds on the walk through `rawInput`; past any of them the call is "cannot tell" (pathless). */
const RAW_MAX_PATHS = 50
const RAW_MAX_DEPTH = 4
/** The longest command line a tool call keeps (its first line only). */
const COMMAND_LIMIT = 200
/** A plan keeps at most this many entries, each cut to this many characters. */
const MAX_PLAN_ENTRIES = 50
const MAX_PLAN_TEXT = 500
const RAW_MAX_NODES = 1_000
const MAX_SESSION_URL_CHARS = 2_048
const SAFE_APP_SCHEMES = new Set(["codex:", "claude:", "claude-cli:", "cursor:", "opencode:", "vscode:", "zed:", "antigravity:"])
const BLOCKED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "chrome:",
  "chrome-extension:",
  "view-source:",
  "smb:",
  "afp:",
  "nfs:",
  "ssh:",
  "ftp:",
  "ms-msdt:",
  "shortcuts:",
  "applescript:",
  "devtools:",
])
const SESSION_URL_KEYS = ["sessionUrl", "session_url", "chatUrl", "chat_url", "webUrl", "web_url", "deepLink", "deep_link", "url"]

/**
 * Validates a chat session link before it can cross to the browser.
 * Allows https:, loopback http:, and known desktop app URI schemes (or any
 * non-blocked custom scheme when `allowCustomSchemes` is set for an explicit
 * user template). Returns the normalized URL string, or null when unsafe.
 */
export function safeSessionUrl(value, { allowCustomSchemes = false } = {}) {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_SESSION_URL_CHARS || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const protocol = parsed.protocol.toLowerCase()
  if (BLOCKED_SCHEMES.has(protocol)) return null
  if (protocol === "https:") {
    return parsed.hostname ? parsed.href : null
  }
  if (protocol === "http:") {
    return isLoopbackHost(parsed.hostname) ? parsed.href : null
  }
  if (SAFE_APP_SCHEMES.has(protocol) || (allowCustomSchemes && /^[a-z][a-z0-9+.-]*:$/.test(protocol))) {
    return parsed.hostname || parsed.pathname.replace(/^\/+/, "") ? parsed.href : null
  }
  return null
}

function readUrlField(object) {
  if (!isPlainObject(object)) return null
  for (const key of SESSION_URL_KEYS) {
    const safe = safeSessionUrl(object[key])
    if (safe) return safe
  }
  return null
}

/** Extracts the first safe session URL from an ACP response, update, or its `_meta` block. */
export function extractSessionUrl(payload) {
  if (!isPlainObject(payload)) return null
  const direct = readUrlField(payload)
  if (direct) return direct
  const meta = payload._meta
  if (!isPlainObject(meta)) return null
  const fromMeta = readUrlField(meta)
  if (fromMeta) return fromMeta
  for (const nested of Object.values(meta)) {
    const fromNested = readUrlField(nested)
    if (fromNested) return fromNested
  }
  return null
}

const MAX_CONFIG_OPTIONS = 20
const MAX_CONFIG_CHOICES = 600

function cleanShort(value, limit) {
  if (typeof value !== "string") return ""
  const trimmed = value.trim()
  return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed
}

function normalizeSelectChoices(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  const pushChoice = (item, group = null) => {
    if (!item || typeof item !== "object" || out.length >= MAX_CONFIG_CHOICES) return
    const value = cleanShort(item.value ?? item.id ?? item.modelId, 200)
    if (!value || seen.has(value)) return
    seen.add(value)
    const name = cleanShort(item.name, 120) || value
    const description = cleanShort(item.description, 240) || null
    out.push({ value, name, ...(description ? { description } : {}), ...(group ? { group } : {}) })
  }
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    if (Array.isArray(entry.options)) {
      const group = cleanShort(entry.name ?? entry.group, 80) || null
      for (const nested of entry.options) pushChoice(nested, group)
    } else {
      pushChoice(entry, null)
    }
    if (out.length >= MAX_CONFIG_CHOICES) break
  }
  return out
}

/**
 * Normalizes ACP `configOptions` (and legacy `models` when no model configOption
 * is advertised) into one bounded array of select and boolean controls.
 */
export function normalizeConfigOptions(rawOptions, rawModels = null) {
  const out = []
  const seen = new Set()
  if (Array.isArray(rawOptions)) {
    for (const raw of rawOptions) {
      if (!raw || typeof raw !== "object" || out.length >= MAX_CONFIG_OPTIONS) continue
      const id = cleanShort(raw.id, 80)
      if (!id || seen.has(id)) continue
      const name = cleanShort(raw.name, 80) || id
      const description = cleanShort(raw.description, 240) || null
      const category = cleanShort(raw.category, 40) || null
      const isBoolean = raw.type === "boolean" || (raw.type !== "select" && typeof raw.currentValue === "boolean" && !Array.isArray(raw.options))
      if (isBoolean) {
        seen.add(id)
        out.push({
          id,
          name,
          description,
          category,
          type: "boolean",
          currentValue: raw.currentValue === true,
        })
        continue
      }
      const options = normalizeSelectChoices(raw.options)
      if (options.length === 0) continue
      seen.add(id)
      const currentValue = cleanShort(raw.currentValue, 200)
      out.push({
        id,
        name,
        description,
        category,
        type: "select",
        currentValue: currentValue || options[0].value,
        options,
      })
    }
  }
  const hasModel = out.some((opt) => opt.category === "model" || opt.id === "model")
  if (!hasModel && rawModels && typeof rawModels === "object" && Array.isArray(rawModels.availableModels) && out.length < MAX_CONFIG_OPTIONS) {
    const options = normalizeSelectChoices(rawModels.availableModels)
    if (options.length > 0) {
      const currentValue = cleanShort(rawModels.currentModelId, 200)
      out.unshift({
        id: "model",
        name: "Model",
        description: null,
        category: "model",
        type: "select",
        currentValue: currentValue || options[0].value,
        options,
        legacyModel: true,
      })
    }
  }
  return out
}

function ring() {
  const lines = []
  let carry = ""
  return {
    push(chunk) {
      const parts = (carry + chunk).split("\n")
      carry = parts.pop() ?? ""
      if (carry.length > RING_LINE_CHARS * 4) carry = carry.slice(-RING_LINE_CHARS)
      for (const line of parts) this.line(line)
    },
    line(line) {
      if (!line.trim()) return
      lines.push(line.length > RING_LINE_CHARS ? `${line.slice(0, RING_LINE_CHARS)}…` : line)
      if (lines.length > RING_LINES) lines.shift()
    },
    tail(count = 10) {
      const all = carry.trim() ? [...lines, carry.slice(0, RING_LINE_CHARS)] : lines
      return all.slice(-count).join("\n")
    },
  }
}

const text = (block) => (block && block.type === "text" && typeof block.text === "string" ? block.text : "")

const usablePath = (value) => typeof value === "string" && value.length > 0 && !value.includes("\0")

const isPlainObject = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const isPathKey = (key) => RAW_PATH_KEY.test(key) || RAW_PATH_CAMEL.test(key)

/**
 * Path-like strings in `rawInput`: under a path key, at any depth through
 * nested arrays and plain objects (`edits: [{ path }]`), down to
 * RAW_MAX_DEPTH. `overflow` is true when the walk stopped short: more than
 * RAW_MAX_PATHS paths, more than RAW_MAX_NODES values, or a container below
 * the depth limit. A path the walk did not read is one decide() cannot check,
 * so the caller marks the call pathless rather than judge the part it read.
 */
export function rawPathsOf(input) {
  const found = []
  let nodes = 0
  let overflow = false
  const walk = (value, depth, underPathKey) => {
    if (overflow) return
    if (++nodes > RAW_MAX_NODES) {
      overflow = true
      return
    }
    if (typeof value === "string") {
      if (underPathKey && usablePath(value)) {
        found.push(value)
        if (found.length > RAW_MAX_PATHS) overflow = true
      }
      return
    }
    if (!Array.isArray(value) && !isPlainObject(value)) return
    if (depth >= RAW_MAX_DEPTH) {
      overflow = true
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1, underPathKey)
      return
    }
    for (const [key, item] of Object.entries(value)) walk(item, depth + 1, isPathKey(key))
  }
  if (input && typeof input === "object") walk(input, 0, false)
  return { paths: overflow ? found.slice(0, RAW_MAX_PATHS) : found, overflow }
}

/** One tool call (or update) in the client's vocabulary; only fields that are present. */
export function normalizeToolCall(raw) {
  const call = { id: typeof raw?.toolCallId === "string" || typeof raw?.toolCallId === "number" ? String(raw.toolCallId) : "" }
  if (typeof raw?.title === "string") call.title = raw.title
  if (typeof raw?.kind === "string") call.kind = raw.kind
  if (typeof raw?.status === "string") call.status = raw.status
  let pathless = false
  if (Array.isArray(raw?.locations)) {
    const locations = []
    for (const location of raw.locations) {
      if (location && usablePath(location.path)) locations.push(Number.isInteger(location.line) ? { path: location.path, line: location.line } : { path: location.path })
      else pathless = true
    }
    if (locations.length) call.locations = locations
  }
  if (Array.isArray(raw?.content)) {
    const diffs = []
    const texts = []
    for (const item of raw.content) {
      if (item?.type === "diff") {
        if (!usablePath(item.path)) {
          pathless = true
          continue
        }
        diffs.push({
          path: item.path,
          oldText: typeof item.oldText === "string" ? item.oldText : null,
          newText: typeof item.newText === "string" ? item.newText : "",
        })
      } else if (item?.type === "content") {
        const piece = text(item.content)
        if (piece) texts.push(piece)
      }
    }
    if (diffs.length) call.diffs = diffs
    if (texts.length) call.text = texts.join("\n")
  }
  // The one other thing kept from `rawInput`: the command line, because an
  // agent's title for it is often only its tool's name ("bash").
  const command = typeof raw?.rawInput?.command === "string" ? raw.rawInput.command.trim().split(/\r?\n/)[0].trim().slice(0, COMMAND_LIMIT) : ""
  if (command) call.command = command
  const rawPaths = rawPathsOf(raw?.rawInput)
  if (rawPaths.paths.length) call.rawPaths = rawPaths.paths
  if (rawPaths.overflow) pathless = true
  if (pathless) call.pathless = true
  return call
}

/** A `session/update` notification's params as one event; unknown shapes become `other`. */
export function normalizeUpdate(params) {
  const sessionId = String(params?.sessionId ?? "")
  const update = params?.update
  const type = typeof update?.sessionUpdate === "string" ? update.sessionUpdate : "unknown"
  try {
    switch (type) {
      case "agent_message_chunk":
        return { kind: "message", sessionId, text: text(update.content) }
      case "agent_thought_chunk":
        return { kind: "thought", sessionId, text: text(update.content) }
      case "tool_call":
        return { kind: "tool-call", sessionId, toolCall: normalizeToolCall(update) }
      case "tool_call_update":
        return { kind: "tool-update", sessionId, toolCall: normalizeToolCall(update) }
      case "plan":
        // Bounded where it arrives: a plan is copied into every run view, so
        // an agent's 10 000-entry plan would be copied on every event.
        return {
          kind: "plan",
          sessionId,
          entries: (Array.isArray(update.entries) ? update.entries : []).slice(0, MAX_PLAN_ENTRIES).map((entry) => ({
            content: String(entry?.content ?? "").slice(0, MAX_PLAN_TEXT),
            // ACP's words here are short ("high", "in_progress"); anything else is cut, not copied.
            priority: typeof entry?.priority === "string" ? entry.priority.slice(0, 32) : null,
            status: typeof entry?.status === "string" ? entry.status.slice(0, 32) : null,
          })),
        }
      case "current_mode_update":
        return { kind: "mode", sessionId, modeId: String(update.currentModeId ?? "") }
      case "config_option_update":
        return { kind: "config-options", sessionId, configOptions: normalizeConfigOptions(update.configOptions) }
      case "session_info_update":
        return {
          kind: "session-info",
          sessionId,
          sessionUrl: extractSessionUrl(update),
          title: typeof update.title === "string" ? update.title : null,
        }
      default: {
        const sessionUrl = extractSessionUrl(update)
        if (sessionUrl) return { kind: "session-info", sessionId, sessionUrl, title: null }
        return { kind: "other", sessionId, type, raw: update ?? null }
      }
    }
  } catch {
    return { kind: "other", sessionId, type, raw: update ?? null }
  }
}

/**
 * Creates (does not start) a client for one agent process.
 *
 * @param {object} options
 * @param {string} options.command   absolute path or bare name; never parsed by a shell
 * @param {string[]} [options.args]
 * @param {string} [options.cwd]     where the process starts (each session names its own cwd too)
 * @param {object} [options.env]
 * @param {(event: object) => void} [options.onEvent]
 * @param {(request: object) => any} [options.onPermission]
 * @param {(exit: {code, signal}) => void} [options.onExit]
 * @param {object} [options.timeouts] overrides DEFAULT_TIMEOUTS
 * @param {number} [options.graceMs] SIGTERM → SIGKILL wait in close()
 * @param {number} [options.maxLineChars] longest stdout line kept (16 MB)
 * @param {object} [options.clientInfo]
 */
export function createAcpClient({
  command,
  args = [],
  cwd = process.cwd(),
  env = process.env,
  onEvent = () => {},
  onPermission = () => null,
  onExit = () => {},
  timeouts = {},
  graceMs = 2_000,
  maxLineChars = MAX_LINE_CHARS,
  clientInfo = { name: "dezzi", title: "Dezzi", version: "1" },
} = {}) {
  if (typeof command !== "string" || !command) throw new TypeError("createAcpClient: command is required")
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) throw new TypeError("createAcpClient: args must be strings")
  const limits = { ...DEFAULT_TIMEOUTS, ...timeouts }
  const stderr = ring()
  const noise = ring()
  const pending = new Map()
  /** Open permission requests: rpc id → { sessionId }. */
  const permissions = new Map()
  let nextId = 1
  /**
   * Single discriminated connection phase union:
   *   idle | spawning | initializing | ready | draining | closing | exited
   * Every liveness predicate (`alive`, `running`, `state`, `info`, `pid`)
   * derives directly from `conn`.
   */
  let conn = { phase: "idle", child: null, info: null, exitInfo: null }
  let closePromise = null
  let eofTimer = null
  let resolveExited
  const exited = new Promise((resolve) => (resolveExited = resolve))

  const detail = () => {
    const tail = stderr.tail(6)
    return tail ? `\n${tail}` : ""
  }

  function settlePending(id, result) {
    const entry = pending.get(id)
    if (!entry) return false
    pending.delete(id)
    clearTimeout(entry.timer)
    endTurn(entry)
    entry.resolve(typeof result === "function" ? result(entry) : result)
    return true
  }

  function settleAll(failure) {
    for (const id of [...pending.keys()]) {
      settlePending(id, { ...failure })
    }
  }

  function send(message) {
    if (!conn.child || conn.exitInfo || conn.phase === "exited" || !conn.child.stdin?.writable) return false
    try {
      conn.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
      return true
    } catch {
      return false
    }
  }

  const closedFailure = () => ({ ok: false, reason: "closed", message: "The agent was closed." })
  const gone = () => {
    if ((conn.phase === "closing" && conn.reason === "closed") || (conn.phase === "exited" && conn.closedByCaller)) {
      return closedFailure()
    }
    if ((conn.phase === "closing" && conn.reason === "eof" && !conn.exitInfo) || (conn.phase === "exited" && conn.eofClosed && !conn.exitInfo?.code && !conn.exitInfo?.signal)) {
      return { ok: false, reason: "exited", code: null, signal: null, message: `The agent closed its output.${detail()}` }
    }
    const exit = conn.exitInfo ?? { code: null, signal: null }
    if (!conn.info && (exit.signal === "SIGKILL" || exit.code === 137)) {
      return {
        ok: false,
        reason: "blocked",
        code: exit.code,
        signal: exit.signal,
        message: `The agent process was terminated before it could start (${describeExit(exit)}). It may be blocked from running by this system.${detail()}`,
      }
    }
    return { ok: false, reason: "exited", code: exit.code, signal: exit.signal, message: `The agent exited (${describeExit(exit)}).${detail()}` }
  }

  function call(method, params, timeoutMs) {
    if (conn.phase !== "initializing" && conn.phase !== "ready") return Promise.resolve(gone())
    return new Promise((resolve) => {
      const id = nextId++
      const entry = { method, resolve, timer: null, sessionId: method === "session/prompt" ? String(params?.sessionId ?? "") : null }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          settlePending(id, { ok: false, reason: "timeout", message: `No answer to ${method} within ${Math.round(timeoutMs / 1000)} s.${detail()}` })
        }, timeoutMs)
        entry.timer.unref?.()
      }
      pending.set(id, entry)
      if (!send({ id, method, params })) {
        settlePending(id, conn.exitInfo ? gone() : { ok: false, reason: "exited", message: `Could not write to the agent.${detail()}` })
      }
    })
  }

  function answerPermission(id, outcome) {
    const open = permissions.get(id)
    if (!open) return
    permissions.delete(id)
    send({ id, result: { outcome } })
  }

  /*
   * Whether `sessionId` has a session/prompt the agent has not answered yet.
   * Read from `pending`, which loses the call in the same synchronous step
   * that reads its answer, so this is never a microtask behind the wire.
   */
  function promptOpen(sessionId) {
    for (const entry of pending.values()) if (entry.method === "session/prompt" && entry.sessionId === sessionId) return true
    return false
  }

  /*
   * A settled prompt ends its turn: a permission asked inside it and still
   * waiting on `onPermission` is answered "cancelled" now, so the answer that
   * comes back later finds nothing open and is never sent.
   */
  function endTurn(entry) {
    if (entry.method !== "session/prompt" || promptOpen(entry.sessionId)) return
    for (const [id, open] of permissions) {
      if (open.sessionId === entry.sessionId) answerPermission(id, { outcome: "cancelled" })
    }
  }

  async function handleRequest(message) {
    if (message.method !== "session/request_permission") {
      send({ id: message.id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${message.method}` } })
      return
    }
    const params = message.params ?? {}
    const sessionId = String(params.sessionId ?? "")
    const options = (Array.isArray(params.options) ? params.options : [])
      .filter((option) => option && typeof option.optionId === "string")
      .map((option) => ({ optionId: option.optionId, name: String(option.name ?? option.optionId), kind: String(option.kind ?? "") }))
    permissions.set(message.id, { sessionId })
    // A permission belongs to a turn. One asked with no turn open (sent after
    // the agent answered its prompt) is refused here, before anybody's policy
    // can approve it.
    if (!promptOpen(sessionId)) {
      answerPermission(message.id, { outcome: "cancelled" })
      return
    }
    let answer = null
    try {
      answer = await onPermission({ sessionId, toolCall: normalizeToolCall(params.toolCall ?? {}), options })
    } catch {
      answer = null
    }
    const optionId = typeof answer === "string" ? answer : answer && typeof answer.optionId === "string" ? answer.optionId : null
    if (optionId && options.some((option) => option.optionId === optionId)) {
      answerPermission(message.id, { outcome: "selected", optionId })
    } else {
      answerPermission(message.id, { outcome: "cancelled" })
    }
  }

  function handleLine(line) {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      noise.line(line)
      return
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      noise.line(line)
      return
    }
    const isResponse = message.id !== undefined && message.id !== null && !message.method && ("result" in message || "error" in message)
    if (isResponse) {
      if (!pending.has(message.id)) return
      if (message.error) {
        const code = Number(message.error.code)
        const words = String(message.error.message ?? "error")
        if (code === AUTH_REQUIRED) {
          settlePending(message.id, { ok: false, reason: "needs-sign-in", code, message: words, authMethods: conn.info?.authMethods ?? [] })
        } else {
          settlePending(message.id, { ok: false, reason: "rpc-error", code, data: message.error.data ?? null, message: words })
        }
      } else {
        settlePending(message.id, { ok: true, result: message.result && typeof message.result === "object" ? message.result : {} })
      }
      return
    }
    if (typeof message.method !== "string") return
    if (message.id !== undefined && message.id !== null) {
      handleRequest(message)
      return
    }
    if (message.method === "session/update") {
      let event
      try {
        event = normalizeUpdate(message.params)
      } catch {
        event = { kind: "other", sessionId: "", type: "unknown", raw: null }
      }
      try {
        onEvent(event)
      } catch {
        // A listener's bug must not take the connection down.
      }
    }
  }

  /*
   * A line too long to keep is dropped as it streams. Its head is kept to
   * learn which call it answered: that call answers now instead of waiting
   * for an answer that was thrown away.
   */
  const lineReader = (() => {
    /** @type {{ mode: "buffering", pieces: string[], length: number } | { mode: "dropping", head: string }} */
    let reader = { mode: "buffering", pieces: [], length: 0 }
    const take = (part) => {
      if (!part || reader.mode === "dropping") return
      if (reader.length + part.length > maxLineChars) {
        reader = { mode: "dropping", head: (reader.pieces.join("") + part).slice(0, 200) }
        return
      }
      reader.pieces.push(part)
      reader.length += part.length
    }
    const flush = () => {
      const current = reader
      reader = { mode: "buffering", pieces: [], length: 0 }
      if (current.mode === "dropping") {
        noise.line(`(a stdout line over ${maxLineChars} characters was dropped)`)
        const id = /"id"\s*:\s*(\d+)/.exec(current.head)
        if (id) {
          settlePending(Number(id[1]), (entry) => ({
            ok: false,
            reason: "rpc-error",
            code: null,
            data: null,
            message: `The agent's answer to ${entry.method} was too large to read.`,
          }))
        }
      } else if (current.length) {
        handleLine(current.pieces.join(""))
      }
    }
    return {
      push(chunk) {
        let start = 0
        for (;;) {
          const newline = chunk.indexOf("\n", start)
          if (newline === -1) {
            take(chunk.slice(start))
            return
          }
          take(chunk.slice(start, newline))
          flush()
          start = newline + 1
        }
      },
      end: flush,
    }
  })()

  /*
   * Whatever is left in the agent's process group once the agent itself is
   * gone: a tool or MCP server it started and did not stop. After a close(),
   * also when the agent had exited on its own first.
   */
  function sweepGroup() {
    if (!conn.child?.pid || process.platform === "win32") return
    try {
      process.kill(-conn.child.pid, "SIGKILL")
    } catch {
      /* the group is empty: nothing was left */
    }
  }

  function signal(name) {
    if (!conn.child || conn.exitInfo || conn.phase === "exited") return
    try {
      if (process.platform !== "win32" && conn.child.pid) process.kill(-conn.child.pid, name)
      else conn.child.kill(name)
    } catch {
      try {
        conn.child.kill(name)
      } catch {
        /* already gone */
      }
    }
  }

  /** The connection's end: once, after the child is gone and its output read. */
  function finish(code, sig, { emitExit = true } = {}) {
    if (conn.phase === "exited") return
    clearTimeout(eofTimer)
    eofTimer = null
    clearTimeout(conn.drainTimer)
    clearTimeout(conn.killTimer)
    const exitInfo = conn.exitInfo ?? { code: code ?? null, signal: sig ?? null }
    const closedByCaller = conn.phase === "closing" && conn.reason === "closed"
    const eofClosed = conn.phase === "closing" && conn.reason === "eof"
    conn = { phase: "exited", child: conn.child, info: conn.info, exitInfo, closedByCaller, eofClosed }
    permissions.clear()
    settleAll(gone())
    resolveExited(exitInfo)
    if (!emitExit) return
    try {
      onExit(exitInfo)
    } catch {
      /* the listener's problem */
    }
  }

  /** SIGTERM to the group, SIGKILL after graceMs; the answer to close(). */
  function terminate(immediate) {
    if (conn.phase === "exited") return exited.then(sweepGroup)
    if (conn.exitInfo) {
      // Exited, still draining: whatever it started is all that is left.
      sweepGroup()
      return exited.then(sweepGroup)
    }
    if (immediate) {
      signal("SIGKILL")
      return exited.then(sweepGroup)
    }
    signal("SIGTERM")
    clearTimeout(conn.killTimer)
    const timer = setTimeout(() => signal("SIGKILL"), graceMs)
    timer.unref?.()
    conn.killTimer = timer
    return exited.then(() => {
      clearTimeout(timer)
      sweepGroup()
    })
  }

  async function start() {
    if (conn.phase !== "idle") return { ok: false, reason: "spawn-failed", message: "start() was already called." }
    let child
    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        // Its own process group, so close() also reaches the tools and MCP
        // servers the agent started, not only the agent.
        detached: process.platform !== "win32",
        windowsHide: true,
      })
    } catch (error) {
      finish(null, null, { emitExit: false })
      const missing = error.code === "ENOENT" || error.code === "EACCES"
      return {
        ok: false,
        reason: missing ? "missing-binary" : "spawn-failed",
        message: missing ? `${command} is not installed or not executable.` : `Could not start ${command}: ${error.message}`,
      }
    }

    conn = { phase: "spawning", child, info: null, exitInfo: null }
    let didSpawn = false
    const onChildExit = (code, sig) => {
      if (conn.phase === "exited") return
      clearTimeout(eofTimer)
      eofTimer = null
      const exitInfo = { code: code ?? null, signal: sig ?? null }
      const drainTimer = setTimeout(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
        finish(code, sig)
      }, DRAIN_MS)
      drainTimer.unref?.()
      if (conn.phase === "closing") {
        conn.exitInfo = exitInfo
        conn.drainTimer = drainTimer
        if (conn.reason === "closed") sweepGroup()
      } else {
        conn = { phase: "draining", child, info: conn.info, exitInfo, drainTimer }
      }
      child.once("close", () => clearTimeout(drainTimer))
    }
    const onChildClose = (code, sig) => finish(code ?? conn.exitInfo?.code, sig ?? conn.exitInfo?.signal, { emitExit: didSpawn })

    child.stdin.on("error", () => {})
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => stderr.push(chunk))
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => lineReader.push(chunk))
    child.stdout.on("end", () => {
      lineReader.end()
      if (conn.phase !== "spawning" && conn.phase !== "initializing" && conn.phase !== "ready") return
      // Output closed with the process still there: it can never answer. Give
      // the exit that usually follows a moment, then end it.
      eofTimer = setTimeout(() => {
        eofTimer = null
        if (conn.phase !== "spawning" && conn.phase !== "initializing" && conn.phase !== "ready") return
        conn = { phase: "closing", child, info: conn.info, exitInfo: null, drainTimer: null, killTimer: null, reason: "eof" }
        settleAll(gone())
        terminate(false)
      }, EOF_GRACE_MS)
      eofTimer.unref?.()
    })
    child.once("exit", onChildExit)
    child.once("close", onChildClose)

    const spawned = await new Promise((resolve) => {
      child.once("spawn", () => {
        didSpawn = true
        resolve({})
      })
      child.on("error", (error) => {
        if (!didSpawn) resolve({ error })
      })
    })
    if (spawned.error) {
      child.off("exit", onChildExit)
      child.off("close", onChildClose)
      finish(null, null, { emitExit: false })
      const missing = spawned.error.code === "ENOENT" || spawned.error.code === "EACCES"
      return {
        ok: false,
        reason: missing ? "missing-binary" : "spawn-failed",
        message: missing ? `${command} is not installed or not executable.` : `Could not start ${command}: ${spawned.error.message}`,
      }
    }
    if (conn.phase !== "spawning") return gone()
    conn = { phase: "initializing", child, info: null, exitInfo: null }

    const answer = await call(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo,
      },
      limits.initialize
    )
    if (!answer.ok) {
      await closeClient()
      return answer
    }
    const result = answer.result
    if (result.protocolVersion !== PROTOCOL_VERSION) {
      await closeClient()
      return { ok: false, reason: "protocol", message: `The agent speaks ACP version ${result.protocolVersion}; Dezzi speaks version ${PROTOCOL_VERSION}.` }
    }
    if (conn.phase !== "initializing") return gone()
    const info = {
      agentInfo: result.agentInfo ?? null,
      agentCapabilities: result.agentCapabilities ?? {},
      authMethods: Array.isArray(result.authMethods) ? result.authMethods : [],
    }
    conn = { phase: "ready", child, info, exitInfo: null }
    return { ok: true, ...info }
  }

  function closeClient({ immediate = false } = {}) {
    if (conn.phase === "idle") {
      // Never started: nothing to end, and `exited` must still settle.
      const exitInfo = { code: null, signal: null }
      conn = { phase: "exited", child: null, info: null, exitInfo, closedByCaller: true, eofClosed: false }
      resolveExited(exitInfo)
      closePromise = closePromise ?? Promise.resolve()
      return closePromise
    }
    if (conn.phase === "exited") {
      closePromise = closePromise ?? (conn.child ? exited.then(sweepGroup) : Promise.resolve())
      return closePromise
    }
    clearTimeout(eofTimer)
    eofTimer = null
    if (conn.phase === "closing") {
      conn.reason = "closed"
      if (closePromise && !immediate) return closePromise
      closePromise = terminate(immediate)
      return closePromise
    }
    conn = {
      phase: "closing",
      child: conn.child,
      info: conn.info,
      exitInfo: conn.exitInfo ?? null,
      drainTimer: conn.drainTimer ?? null,
      killTimer: null,
      reason: "closed",
    }
    closePromise = terminate(immediate)
    return closePromise
  }

  const notReady = () => (conn.info && (conn.phase === "draining" || conn.phase === "closing" || conn.phase === "exited") ? gone() : { ok: false, reason: "not-ready", message: "The agent connection is not ready." })

  return {
    start,

    /** `session/new`. Answers `{ ok, sessionId, modes: { currentModeId, availableModes } | null, sessionUrl }`. */
    async newSession(options = {}) {
      const { cwd: sessionCwd = cwd, mcpServers = [] } = options ?? {}
      if (conn.phase !== "ready") return notReady()
      const answer = await call("session/new", { cwd: sessionCwd, mcpServers }, limits.sessionNew)
      if (!answer.ok) return answer
      const sessionId = answer.result.sessionId
      if (typeof sessionId !== "string" || !sessionId) {
        return { ok: false, reason: "rpc-error", code: null, message: "The agent answered session/new without a sessionId." }
      }
      const modes = answer.result.modes
      const configOptions = normalizeConfigOptions(answer.result.configOptions, answer.result.models)
      return {
        ok: true,
        sessionId,
        sessionUrl: extractSessionUrl(answer.result),
        configOptions,
        modes:
          modes && Array.isArray(modes.availableModes)
            ? {
                currentModeId: String(modes.currentModeId ?? ""),
                availableModes: modes.availableModes
                  .filter((mode) => mode && typeof mode.id === "string")
                  .map((mode) => ({ id: mode.id, name: String(mode.name ?? mode.id), description: mode.description ?? null })),
              }
            : null,
      }
    },

    /** `session/prompt` with a string (one text block) or content blocks. Answers `{ ok, stopReason }`. */
    promptOpen,

    async prompt(sessionId, prompt, options = {}) {
      const { timeoutMs = limits.prompt } = options ?? {}
      if (conn.phase !== "ready") return notReady()
      const blocks = typeof prompt === "string" ? [{ type: "text", text: prompt }] : prompt
      const answer = await call("session/prompt", { sessionId, prompt: blocks }, timeoutMs)
      if (!answer.ok) return answer
      return { ok: true, stopReason: String(answer.result.stopReason ?? "end_turn") }
    },

    /**
     * The `session/cancel` notification. Open permission requests of that
     * session are answered "cancelled" first. The prompt call itself answers
     * when the agent ends the turn (`stopReason: "cancelled"`).
     */
    cancel(sessionId) {
      for (const [id, open] of permissions) {
        if (open.sessionId === sessionId) answerPermission(id, { outcome: "cancelled" })
      }
      return send({ method: "session/cancel", params: { sessionId } })
    },

    /** `session/set_mode`; call only with a mode the session offered. Answers `{ ok }`. */
    async setMode(sessionId, modeId) {
      if (conn.phase !== "ready") return notReady()
      const answer = await call("session/set_mode", { sessionId, modeId }, limits.setMode)
      return answer.ok ? { ok: true } : answer
    },

    /** `session/set_config_option`; sets a session option (model, thought_level, etc.). */
    async setConfigOption(sessionId, configId, value, { type } = {}) {
      if (conn.phase !== "ready") return notReady()
      const params = { sessionId, configId, value, ...(type === "boolean" ? { type: "boolean" } : {}) }
      const answer = await call("session/set_config_option", params, limits.setMode)
      if (!answer.ok) return answer
      return { ok: true, configOptions: normalizeConfigOptions(answer.result.configOptions) }
    },

    /** Legacy ACP `session/set_model`; fallback when an agent does not support `session/set_config_option`. */
    async setModel(sessionId, modelId) {
      if (conn.phase !== "ready") return notReady()
      const answer = await call("session/set_model", { sessionId, modelId }, limits.setMode)
      return answer.ok ? { ok: true } : answer
    },

    /**
     * Ends the process: SIGTERM to its group, SIGKILL after `graceMs`, then the
     * whole group. Resolves once the child is gone; every pending call answers
     * "closed" then, not before. Safe to call again (same promise), before
     * start() and after the agent exited on its own (the group is still
     * swept). `{ immediate: true }` sends SIGKILL at once and synchronously,
     * for an exit hook that cannot wait.
     */
    close: closeClient,

    get pid() {
      return conn.child?.pid ?? null
    },
    /** Usable: started, not exited, not closing. */
    get alive() {
      return conn.phase === "spawning" || conn.phase === "initializing" || conn.phase === "ready"
    },
    /** The process exists, usable or not (closing, or ignoring SIGTERM). */
    get running() {
      return Boolean(conn.child?.pid) && (conn.phase === "spawning" || conn.phase === "initializing" || conn.phase === "ready" || (conn.phase === "closing" && !conn.exitInfo))
    },
    get state() {
      return conn.phase
    },
    get info() {
      return conn.info
    },
    /** Resolves `{ code, signal }` once the process is gone (or never started and closed). */
    exited,
    noiseTail: (count) => noise.tail(count),
  }
}

function describeExit({ code, signal } = {}) {
  if (signal) return `killed by ${signal}`
  if (code === null || code === undefined) return "no exit code"
  return `exit code ${code}`
}

const OPENCODE_POLL_MS = 350
const MAX_HTTP_BYTES = 32 * 1024 * 1024

function mapToolKind(name) {
  const lower = String(name ?? "").toLowerCase()
  if (!lower) return "other"
  if (lower === "read" || lower === "view" || lower === "list" || lower === "ls" || lower.includes("read")) return "read"
  if (lower === "edit" || lower === "write" || lower === "patch" || lower === "multiedit" || lower === "apply_patch" || lower.includes("edit") || lower.includes("write")) return "edit"
  if (lower === "delete" || lower === "remove" || lower === "rm") return "delete"
  if (lower === "bash" || lower === "shell" || lower === "exec" || lower === "execute" || lower === "terminal" || lower === "run" || lower.includes("command")) return "execute"
  if (lower === "grep" || lower === "glob" || lower === "search" || lower === "find" || lower === "ripgrep" || lower.includes("search")) return "search"
  return "other"
}

function mapToolStatus(status) {
  switch (String(status ?? "").toLowerCase()) {
    case "pending":
      return "pending"
    case "running":
    case "in_progress":
      return "in_progress"
    case "completed":
    case "done":
    case "success":
      return "completed"
    case "error":
    case "failed":
    case "cancelled":
      return "failed"
    default:
      return "pending"
  }
}

function abortableSleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function hasHeaderCaseInsensitive(headers, name) {
  const target = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === target)
}

/**
 * Issues one JSON HTTP request over a Unix domain socket or loopback HTTP URL
 * using Node's built-in `node:http`. Never throws; always resolves to
 * `{ ok, status, data, text, headers?, error?, message? }`.
 */
export function requestOpenCodeJson({ socketPath = null, baseUrl = null, pathname = "/", method = "GET", body, headers = {}, timeoutMs = 2_000, signal = null } = {}) {
  if (signal?.aborted) {
    return Promise.resolve({ ok: false, status: 0, data: null, text: "", error: "aborted", message: "Request aborted." })
  }
  const hasSocket = typeof socketPath === "string" && socketPath.length > 0 && path.isAbsolute(socketPath) && !socketPath.includes("\0")
  let parsedUrl = null
  if (!hasSocket) {
    if (typeof baseUrl !== "string" || !baseUrl) {
      return Promise.resolve({ ok: false, status: 0, data: null, text: "", error: "invalid-target", message: "A Unix socket path or loopback HTTP URL is required." })
    }
    try {
      parsedUrl = new URL(baseUrl)
    } catch {
      return Promise.resolve({ ok: false, status: 0, data: null, text: "", error: "invalid-target", message: "Invalid base URL." })
    }
    if (parsedUrl.protocol !== "http:" || !isLoopbackHost(parsedUrl.hostname)) {
      return Promise.resolve({ ok: false, status: 0, data: null, text: "", error: "invalid-target", message: "HTTP baseUrl must be loopback-only." })
    }
  }

  const reqHeaders = {}
  if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === "string" && key.toLowerCase() !== "connection") reqHeaders[key] = value
    }
  }
  if (!hasHeaderCaseInsensitive(reqHeaders, "accept")) reqHeaders.Accept = "application/json"
  reqHeaders.connection = "close"

  let payload = null
  if (body !== undefined) {
    payload = Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8")
    if (!hasHeaderCaseInsensitive(reqHeaders, "content-type")) reqHeaders["Content-Type"] = "application/json"
    reqHeaders["Content-Length"] = String(payload.byteLength)
  }

  const cleanPath = typeof pathname === "string" && pathname ? (pathname.startsWith("/") ? pathname : `/${pathname}`) : "/"
  const reqMethod = String(method || "GET").toUpperCase()
  const reqOptions = hasSocket
    ? { socketPath, path: cleanPath, method: reqMethod, headers: reqHeaders, agent: false }
    : {
        hostname: parsedUrl.hostname.replace(/^\[|\]$/g, ""),
        port: parsedUrl.port ? Number(parsedUrl.port) : 80,
        path: `${parsedUrl.pathname.replace(/\/+$/, "")}${cleanPath}`,
        method: reqMethod,
        headers: reqHeaders,
        agent: false,
      }

  return new Promise((resolve) => {
    let settled = false
    let timer = null
    let req = null

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      resolve(result)
    }

    const onAbort = () => {
      try {
        req?.destroy()
      } catch {
        /* already closed */
      }
      finish({ ok: false, status: 0, data: null, text: "", error: "aborted", message: "Request aborted." })
    }

    if (signal) signal.addEventListener("abort", onAbort, { once: true })

    try {
      req = http.request(reqOptions, (res) => {
        const status = res.statusCode ?? 0
        const chunks = []
        let bytes = 0
        res.on("data", (chunk) => {
          if (settled) return
          bytes += chunk.length
          if (bytes > MAX_HTTP_BYTES) {
            finish({ ok: false, status, data: null, text: "", error: "response-too-large", message: "Server response exceeded the size limit." })
            try {
              res.destroy()
            } catch {
              /* already closed */
            }
            try {
              req.destroy()
            } catch {
              /* already closed */
            }
            return
          }
          chunks.push(chunk)
        })
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8")
          let data = null
          if (raw.trim()) {
            try {
              data = JSON.parse(raw)
            } catch {
              data = null
            }
          }
          finish({ ok: status >= 200 && status < 300, status, data, text: raw, headers: res.headers })
        })
        res.on("error", (err) => {
          finish({ ok: false, status, data: null, text: "", error: err?.code || "network-error", message: String(err?.message ?? err) })
        })
      })
    } catch (err) {
      finish({ ok: false, status: 0, data: null, text: "", error: err?.code || "network-error", message: String(err?.message ?? err) })
      return
    }

    req.on("error", (err) => {
      finish({ ok: false, status: 0, data: null, text: "", error: err?.code || "network-error", message: String(err?.message ?? err) })
    })

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          req.destroy()
        } catch {
          /* already closed */
        }
        finish({ ok: false, status: 0, data: null, text: "", error: "timeout", message: `Request timed out after ${timeoutMs} ms.` })
      }, timeoutMs)
      timer.unref?.()
    }

    try {
      if (payload) req.write(payload)
      req.end()
    } catch (err) {
      finish({ ok: false, status: 0, data: null, text: "", error: err?.code || "network-error", message: String(err?.message ?? err) })
      try {
        req.destroy()
      } catch {
        /* already closed */
      }
    }
  })
}

/**
 * Client for an already-running OpenCode-compatible HTTP or Unix peer-socket
 * server, implementing the same client contract as `createAcpClient`.
 */
export function createOpenCodeClient({
  socketPath = null,
  baseUrl = null,
  webBaseUrl = null,
  headers = {},
  cwd = process.cwd(),
  timeouts = {},
  onEvent = () => {},
  onPermission = () => Promise.resolve({ outcome: "cancelled" }),
  onExit = () => {},
} = {}) {
  const limits = { ...DEFAULT_TIMEOUTS, ...timeouts }
  const sessionDirs = new Map()
  const activePrompts = new Map()
  const knownModels = new Map()
  const clientAc = new AbortController()
  const abortAc = new AbortController()
  let phase = "idle"
  let info = null
  let closedByCaller = false
  let currentConfigOptions = []
  let selectedModel = null
  let selectedVariant = null
  let resolveExited
  const exited = new Promise((resolve) => (resolveExited = resolve))

  const req = (pathname, opts = {}) => {
    const signal = opts.signal ? AbortSignal.any([clientAc.signal, opts.signal]) : clientAc.signal
    return requestOpenCodeJson({ socketPath, baseUrl, pathname, headers, ...opts, signal })
  }

  const emitEvent = (event) => {
    try {
      onEvent(event)
    } catch {
      /* listener errors must not affect the client */
    }
  }

  const notReady = () => ({ ok: false, reason: "not-ready", message: "The agent connection is not ready." })

  function finishClient({ emit = false, immediate = false } = {}) {
    if (phase === "exited") {
      if (immediate) abortAc.abort()
      return
    }
    phase = "exited"
    clientAc.abort()
    if (immediate) abortAc.abort()
    for (const active of activePrompts.values()) {
      active.ac.abort()
    }
    activePrompts.clear()
    const exitInfo = { code: null, signal: null }
    resolveExited(exitInfo)
    if (emit) {
      try {
        onExit(exitInfo)
      } catch {
        /* listener's problem */
      }
    }
  }

  function buildProviderConfigOptions(data) {
    knownModels.clear()
    if (!data || typeof data !== "object") return []
    const allProviders = Array.isArray(data) ? data : Array.isArray(data.all) ? data.all : Array.isArray(data.providers) ? data.providers : []
    if (allProviders.length === 0) return []
    const connectedSet = Array.isArray(data.connected) ? new Set(data.connected.filter((id) => typeof id === "string")) : null
    const providers = connectedSet ? allProviders.filter((p) => p && typeof p.id === "string" && connectedSet.has(p.id)) : allProviders.filter((p) => p && typeof p.id === "string")
    if (providers.length === 0) return []

    const defaults = isPlainObject(data.default) ? data.default : {}
    // Put providers with an advertised default first so they are never truncated.
    const ordered = [...providers].sort((a, b) => {
      const aHas = typeof defaults[a.id] === "string" ? 0 : 1
      const bHas = typeof defaults[b.id] === "string" ? 0 : 1
      return aHas - bHas
    })

    const choices = []
    let defaultValue = ""
    for (const provider of ordered) {
      const providerID = String(provider.id)
      const providerName = cleanShort(provider.name, 80) || providerID
      const rawModels = Array.isArray(provider.models)
        ? provider.models.map((m) => [m?.id, m])
        : isPlainObject(provider.models)
          ? Object.entries(provider.models)
          : []
      for (const [key, model] of rawModels) {
        const modelID = cleanShort(model?.id ?? key, 160)
        if (!modelID) continue
        const modelName = cleanShort(model?.name, 100) || modelID
        const baseValue = `${providerID}/${modelID}`
        knownModels.set(baseValue, { providerID, modelID, variant: null })
        choices.push({ value: baseValue, name: modelName, group: providerName })
        if (!defaultValue && defaults[providerID] === modelID) {
          defaultValue = baseValue
        }
        const variants = Array.isArray(model?.variants)
          ? model.variants.map((v) => (typeof v === "string" ? v : v?.id ?? v?.value ?? "")).filter(Boolean)
          : isPlainObject(model?.variants)
            ? Object.keys(model.variants).filter(Boolean)
            : []
        for (const variant of variants) {
          const cleanVariant = cleanShort(variant, 40)
          if (!cleanVariant) continue
          const variantValue = `${baseValue}/${cleanVariant}`
          knownModels.set(variantValue, { providerID, modelID, variant: cleanVariant })
          choices.push({ value: variantValue, name: `${modelName} (${cleanVariant})`, group: providerName })
        }
      }
    }
    if (choices.length === 0) return []
    const currentValue = defaultValue || choices[0].value
    return normalizeConfigOptions([
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue,
        options: choices,
      },
    ])
  }

  async function listConfigOptions(dir = cwd, timeoutMs = 1_500) {
    const targetDir = typeof dir === "string" && dir ? dir : cwd
    const res = await req(`/provider?directory=${encodeURIComponent(targetDir)}`, { timeoutMs })
    if (!res.ok || !res.data) return []
    const options = buildProviderConfigOptions(res.data)
    if (options.length > 0) currentConfigOptions = options
    return options
  }

  function applyModelValue(rawValue) {
    if (typeof rawValue !== "string" || !rawValue.trim()) return
    const value = rawValue.trim()
    const known = knownModels.get(value)
    if (known) {
      selectedModel = { providerID: known.providerID, modelID: known.modelID }
      selectedVariant = known.variant
    } else {
      const slash = value.indexOf("/")
      if (slash > 0) {
        selectedModel = { providerID: value.slice(0, slash), modelID: value.slice(slash + 1) }
      }
    }
    currentConfigOptions = currentConfigOptions.map((opt) => (opt.id === "model" || opt.category === "model" ? { ...opt, currentValue: value } : opt))
  }

  function computeSessionUrl(dir, sessionId) {
    const urlBase = webBaseUrl || baseUrl
    if (typeof urlBase !== "string" || !urlBase) return null
    try {
      const origin = new URL(urlBase).origin
      const encodedDir = Buffer.from(dir, "utf8").toString("base64url")
      return safeSessionUrl(`${origin}/${encodedDir}/session/${encodeURIComponent(sessionId)}`)
    } catch {
      return null
    }
  }

  function extractLocations(input) {
    if (!isPlainObject(input)) return []
    const candidate = input.filePath ?? input.file_path ?? input.path
    if (typeof candidate === "string" && candidate.length > 0 && !candidate.includes("\0")) {
      return [{ path: candidate }]
    }
    return []
  }

  function extractErrorMessage(err) {
    if (!err) return "The server reported an error."
    if (typeof err === "string") return err
    if (typeof err.data?.message === "string" && err.data.message) return err.data.message
    if (typeof err.message === "string" && err.message) return err.message
    if (typeof err.name === "string" && err.name) return err.name
    return "The server reported an error."
  }

  return {
    async start() {
      if (phase !== "idle") return { ok: false, reason: "spawn-failed", message: "start() was already called." }
      phase = "starting"
      const timeoutMs = limits.initialize > 0 ? Math.min(limits.initialize, 5_000) : 5_000
      const res = await req("/global/health", { timeoutMs })
      if (closedByCaller || phase === "exited") {
        return { ok: false, reason: "closed", message: "The agent was closed." }
      }
      if (res.status === 401 || res.status === 403) {
        finishClient()
        return { ok: false, reason: "server-auth", message: "The running server requires authentication." }
      }
      if (!res.ok || res.data?.healthy !== true) {
        finishClient()
        return {
          ok: false,
          reason: "exited",
          message: res.message || `The running server did not respond to health check (HTTP ${res.status}).`,
        }
      }
      info = {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "local-server", version: typeof res.data?.version === "string" ? res.data.version : null },
        agentCapabilities: { mcpCapabilities: { http: false, sse: false } },
        authMethods: [],
      }
      phase = "ready"
      return { ok: true, info, ...info }
    },

    listConfigOptions,

    async newSession({ cwd: sessionCwd = cwd, groupId = null, title = null } = {}) {
      if (phase !== "ready") return notReady()
      const targetDir = typeof sessionCwd === "string" && sessionCwd ? sessionCwd : cwd
      const body = typeof title === "string" && title.trim() ? { title: title.trim().slice(0, 120) } : {}
      const res = await req(`/session?directory=${encodeURIComponent(targetDir)}`, {
        method: "POST",
        body,
        timeoutMs: limits.sessionNew,
      })
      if (closedByCaller || phase === "exited") return { ok: false, reason: "closed", message: "The agent was closed." }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: "server-auth", message: "The running server requires authentication." }
      }
      if (!res.ok || typeof res.data?.id !== "string" || !res.data.id) {
        return {
          ok: false,
          reason: "rpc-error",
          code: res.status || null,
          message: res.data?.message || res.message || `Could not create session (HTTP ${res.status}).`,
        }
      }
      const sessionId = res.data.id
      const dir = typeof res.data.directory === "string" && res.data.directory ? res.data.directory : targetDir
      sessionDirs.set(sessionId, dir)

      if (typeof groupId === "string" && groupId.trim()) {
        await req(`/session/${encodeURIComponent(sessionId)}?directory=${encodeURIComponent(dir)}`, {
          method: "PATCH",
          body: { groupID: groupId.trim() },
          timeoutMs: 2_000,
        }).catch(() => {})
      }

      const sessionUrl = computeSessionUrl(dir, sessionId)
      const configOptions = await listConfigOptions(dir, 1_500).catch(() => [])
      return { ok: true, sessionId, sessionUrl, modes: null, configOptions }
    },

    promptOpen(sessionId) {
      return activePrompts.has(String(sessionId ?? ""))
    },

    async prompt(sessionId, promptInput, options = {}) {
      if (phase !== "ready") return notReady()
      const { policy = "edits", timeoutMs = limits.prompt } = options ?? {}
      const sid = String(sessionId ?? "")
      const encodedSid = encodeURIComponent(sid)
      const dir = sessionDirs.get(sid) ?? cwd
      const dirQuery = `?directory=${encodeURIComponent(dir)}`
      const promptText =
        typeof promptInput === "string"
          ? promptInput
          : Array.isArray(promptInput)
            ? promptInput.map(text).filter(Boolean).join("\n")
            : String(promptInput ?? "")

      const ac = new AbortController()
      const tracker = { ac, cancelled: false, timedOut: false }
      activePrompts.set(sid, tracker)

      let promptTimer = null
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        promptTimer = setTimeout(() => {
          tracker.timedOut = true
          ac.abort()
          requestOpenCodeJson({ socketPath, baseUrl, pathname: `/session/${encodedSid}/abort${dirQuery}`, headers, method: "POST", timeoutMs: 2_000, signal: abortAc.signal }).catch(() => {})
        }, timeoutMs)
        promptTimer.unref?.()
      }

      const finishPrompt = (result) => {
        clearTimeout(promptTimer)
        if (activePrompts.get(sid) === tracker) activePrompts.delete(sid)
        return result
      }

      const abortResult = () => {
        if (tracker.cancelled) return { ok: true, stopReason: "cancelled" }
        if (tracker.timedOut) return { ok: false, reason: "timeout", message: `No answer within ${Math.round(timeoutMs / 1000)} s.` }
        return { ok: false, reason: "closed", message: "The agent was closed." }
      }

      // Snapshot existing messages before sending so Same chat / Reply tracks only new assistant output.
      const beforeRes = await req(`/session/${encodedSid}/message${dirQuery}`, { timeoutMs: 5_000, signal: ac.signal })
      if (ac.signal.aborted) return finishPrompt(abortResult())
      if (beforeRes.status === 401 || beforeRes.status === 403) {
        return finishPrompt({ ok: false, reason: "server-auth", message: "The running server requires authentication." })
      }
      const seenMessageIds = new Set()
      if (Array.isArray(beforeRes.data)) {
        for (const msg of beforeRes.data) {
          const id = msg?.info?.id ?? msg?.id
          if (typeof id === "string" && id) seenMessageIds.add(id)
        }
      }

      const body = { parts: [{ type: "text", text: promptText }] }
      if (selectedModel) body.model = { providerID: selectedModel.providerID, modelID: selectedModel.modelID }
      if (selectedVariant) body.variant = selectedVariant
      if (policy === "all") body.autoAccept = true

      const sendRes = await req(`/session/${encodedSid}/prompt_async${dirQuery}`, {
        method: "POST",
        body,
        timeoutMs: 15_000,
        signal: ac.signal,
      })
      if (ac.signal.aborted) return finishPrompt(abortResult())
      if (sendRes.status === 401 || sendRes.status === 403) {
        return finishPrompt({ ok: false, reason: "server-auth", message: "The running server requires authentication." })
      }
      if (!sendRes.ok && sendRes.status !== 202 && sendRes.status !== 204) {
        return finishPrompt({
          ok: false,
          reason: "rpc-error",
          code: sendRes.status || null,
          message: sendRes.data?.message || sendRes.message || `prompt_async failed (HTTP ${sendRes.status}).`,
        })
      }

      const partTextLen = new Map()
      const toolSnapshots = new Map()
      const askedPermissions = new Set()
      let sawBusy = false
      let idlePollsWithAssistant = 0
      let idlePollsAfterBusy = 0
      let consecutiveErrors = 0

      for (;;) {
        if (ac.signal.aborted) return finishPrompt(abortResult())

        const [statusRes, msgRes, permRes] = await Promise.all([
          req(`/session/status${dirQuery}`, { timeoutMs: 3_000, signal: ac.signal }),
          req(`/session/${encodedSid}/message${dirQuery}`, { timeoutMs: 5_000, signal: ac.signal }),
          req(`/permission${dirQuery}`, { timeoutMs: 3_000, signal: ac.signal }),
        ])
        if (ac.signal.aborted) return finishPrompt(abortResult())

        if (statusRes.status === 401 || statusRes.status === 403 || msgRes.status === 401 || msgRes.status === 403) {
          return finishPrompt({ ok: false, reason: "server-auth", message: "The running server requires authentication." })
        }

        if (statusRes.status === 0 && msgRes.status === 0) {
          consecutiveErrors += 1
          if (consecutiveErrors >= 5) {
            finishClient({ emit: true })
            return finishPrompt({ ok: false, reason: "exited", message: "Lost connection to the running server." })
          }
          await abortableSleep(OPENCODE_POLL_MS, ac.signal)
          continue
        }
        consecutiveErrors = 0

        let hasNewAssistant = false
        let latestAssistant = null
        let assistantError = null

        const messages = Array.isArray(msgRes.data) ? msgRes.data : []
        for (const msg of messages) {
          const msgId = msg?.info?.id ?? msg?.id
          if (typeof msgId === "string" && seenMessageIds.has(msgId)) continue
          const role = msg?.info?.role ?? msg?.role
          if (role !== "assistant") continue
          hasNewAssistant = true
          latestAssistant = msg

          const parts = Array.isArray(msg?.parts) ? msg.parts : []
          for (let idx = 0; idx < parts.length; idx += 1) {
            const part = parts[idx]
            if (!part || typeof part !== "object") continue
            if (part.type === "text" && typeof part.text === "string") {
              const key = part.id || `${msgId ?? "m"}:text:${idx}`
              const prevLen = partTextLen.get(key) ?? 0
              if (part.text.length > prevLen) {
                const delta = part.text.slice(prevLen)
                partTextLen.set(key, part.text.length)
                emitEvent(normalizeUpdate({ sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: delta } } }))
              }
            } else if (part.type === "reasoning" && typeof part.text === "string") {
              const key = part.id || `${msgId ?? "m"}:reasoning:${idx}`
              const prevLen = partTextLen.get(key) ?? 0
              if (part.text.length > prevLen) {
                const delta = part.text.slice(prevLen)
                partTextLen.set(key, part.text.length)
                emitEvent(normalizeUpdate({ sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: delta } } }))
              }
            } else if (part.type === "tool" || part.type === "tool-invocation") {
              const callId = String(part.callID ?? part.id ?? `${msgId ?? "m"}:tool:${idx}`)
              const toolName = String(part.tool ?? part.toolName ?? "")
              const st = isPlainObject(part.state) ? part.state : {}
              const input = isPlainObject(st.input) ? st.input : isPlainObject(part.input) ? part.input : {}
              const status = mapToolStatus(st.status ?? part.status)
              const title = (typeof st.title === "string" && st.title.trim()) || toolName || "Tool"
              const kind = mapToolKind(toolName)
              const locations = extractLocations(input)
              const sig = JSON.stringify({ title, kind, status, locations, command: typeof input.command === "string" ? input.command.slice(0, COMMAND_LIMIT) : "" })
              const isNew = !toolSnapshots.has(callId)
              if (isNew || toolSnapshots.get(callId) !== sig) {
                toolSnapshots.set(callId, sig)
                emitEvent(
                  normalizeUpdate({
                    sessionId: sid,
                    update: {
                      sessionUpdate: isNew ? "tool_call" : "tool_call_update",
                      toolCallId: callId,
                      title,
                      kind,
                      status,
                      locations,
                      rawInput: input,
                    },
                  })
                )
              }
            }
          }

          if (msg?.info?.error) assistantError = msg.info.error
        }

        let hasPendingPerm = false
        const perms = Array.isArray(permRes.data) ? permRes.data : []
        for (const perm of perms) {
          if (!perm || typeof perm.id !== "string" || perm.sessionID !== sid) continue
          hasPendingPerm = true
          if (askedPermissions.has(perm.id)) continue
          askedPermissions.add(perm.id)
          const rawToolCall = {
            toolCallId: perm.tool?.callID ?? perm.id,
            title: perm.permission || "Permission request",
            kind: mapToolKind(perm.permission),
            locations: (Array.isArray(perm.patterns) ? perm.patterns : []).filter((p) => typeof p === "string").map((p) => ({ path: p })),
          }
          const toolCall = { ...normalizeToolCall(rawToolCall), toolCallId: rawToolCall.toolCallId }
          const optionsList = [
            { optionId: "once", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Deny", kind: "reject_once" },
          ]
          Promise.resolve()
            .then(() => onPermission({ requestId: perm.id, sessionId: sid, toolCall, options: optionsList }))
            .catch(() => ({ outcome: "cancelled" }))
            .then((outcome) => {
              const optionId = typeof outcome === "string" ? outcome : outcome && typeof outcome.optionId === "string" ? outcome.optionId : null
              const reply = optionId === "once" ? "once" : "reject"
              return req(`/permission/${encodeURIComponent(perm.id)}/reply${dirQuery}`, {
                method: "POST",
                body: { reply },
                timeoutMs: 5_000,
                signal: ac.signal,
              })
            })
            .catch(() => {})
        }

        if (assistantError) {
          if (assistantError?.name === "MessageAbortedError" || tracker.cancelled) {
            return finishPrompt({ ok: true, stopReason: "cancelled" })
          }
          return finishPrompt({ ok: false, reason: "rpc-error", code: null, message: extractErrorMessage(assistantError) })
        }

        const statusMap = isPlainObject(statusRes.data) ? statusRes.data : {}
        const statusType = statusMap[sid]?.type ?? "idle"
        const isBusy = statusType === "busy" || statusType === "retry"

        if (isBusy) {
          sawBusy = true
          idlePollsWithAssistant = 0
          idlePollsAfterBusy = 0
        } else if (!hasPendingPerm) {
          const completedAssistant = Boolean(latestAssistant?.info?.time?.completed) && latestAssistant?.info?.finish !== "tool-calls"
          if (completedAssistant) {
            return finishPrompt({ ok: true, stopReason: "end_turn" })
          }
          if (hasNewAssistant) {
            idlePollsWithAssistant += 1
            if (sawBusy || idlePollsWithAssistant >= 2) {
              return finishPrompt({ ok: true, stopReason: "end_turn" })
            }
          } else if (sawBusy) {
            idlePollsAfterBusy += 1
            if (idlePollsAfterBusy >= 2) {
              return finishPrompt({ ok: true, stopReason: "end_turn" })
            }
          }
        }

        await abortableSleep(OPENCODE_POLL_MS, ac.signal)
      }
    },

    cancel(sessionId) {
      const sid = String(sessionId ?? "")
      const active = activePrompts.get(sid)
      if (active) {
        active.cancelled = true
        active.ac.abort()
      }
      const dir = sessionDirs.get(sid) ?? cwd
      requestOpenCodeJson({
        socketPath,
        baseUrl,
        pathname: `/session/${encodeURIComponent(sid)}/abort?directory=${encodeURIComponent(dir)}`,
        headers,
        method: "POST",
        timeoutMs: 2_000,
        signal: abortAc.signal,
      }).catch(() => {})
      return true
    },

    async setMode() {
      if (phase !== "ready") return notReady()
      return { ok: true }
    },

    async setConfigOption(sessionId, configId, value) {
      if (phase !== "ready") return notReady()
      if (configId === "model") {
        applyModelValue(value)
      } else if (configId === "variant" || configId === "__variant" || configId === "effort" || configId === "thought_level") {
        selectedVariant = typeof value === "string" && value.trim() ? value.trim() : null
        currentConfigOptions = currentConfigOptions.map((opt) => (opt.id === configId ? { ...opt, currentValue: selectedVariant ?? "" } : opt))
      }
      return { ok: true, configOptions: currentConfigOptions }
    },

    async setModel(sessionId, modelId) {
      if (phase !== "ready") return notReady()
      applyModelValue(modelId)
      return { ok: true, configOptions: currentConfigOptions }
    },

    close({ immediate = false } = {}) {
      closedByCaller = true
      finishClient({ immediate })
      return Promise.resolve()
    },

    get pid() {
      return null
    },
    get alive() {
      return phase === "starting" || phase === "ready"
    },
    get running() {
      return false
    },
    get state() {
      return phase
    },
    get info() {
      return info
    },
    exited,
    noiseTail: () => "",
  }
}
