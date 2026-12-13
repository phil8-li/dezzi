/**
 * A client for an OpenCode-compatible local HTTP server that an agent's own
 * app already runs on this machine, answering the same contract as the ACP
 * client (acp-client.mjs): `start`, `newSession`, `prompt`, `promptOpen`,
 * `cancel`, `answerPermission`, `setMode`/`setConfigOption`/`setModel`,
 * `close`, `exited`, `alive`, `running`, `pid`, `info`, plus `sessionUrl`.
 * The run registry (runs.mjs) uses it when the agent's CLI cannot start (the
 * system killed it, or it quit before it answered) and such a server is
 * healthy, so a run still reaches the agent the person has open.
 *
 * It talks loopback HTTP (`baseUrl`, http://127.0.0.1:<port>) or a Unix
 * socket the person's account owns (`socketPath`), and nothing else. It
 * starts no process and stops none: `close()` only cancels what this client
 * asked for. Credentials are never stored: a server that asks for a password
 * gets the HTTP Basic pair named by OPENCODE_SERVER_USERNAME (default
 * "opencode") and OPENCODE_SERVER_PASSWORD from the given environment, if
 * set, or answers `needs-auth`.
 *
 * ## The server's API, as this client reads it
 *
 *   GET   /global/health                          { healthy: true, version }
 *   POST  /session?directory=<cwd>                { title? } → { id, directory }
 *   PATCH /session/:id?directory=<cwd>            { groupID }: the session's section (best effort)
 *   POST  /session/:id/message?directory=<cwd>    { parts: [{ type: "text", text }] }
 *                                                 → { info, parts } once the turn ends
 *   POST  /session/:id/abort                      cancels the turn
 *   POST  /session/:id/permissions/:pid?directory=<cwd>   { response: "once" | "reject" }
 *         (else POST /permission/:pid/reply?directory=<cwd>   { reply: "once" | "reject" })
 *   GET   /event?directory=<cwd>                  server-sent events, below
 *   GET   /project                                [{ worktree, name?, icon?, time }]
 *   GET   /global/preference/workspaces           the app's own project order (optional):
 *                                                 { data: { list } }, or the list itself
 *   GET   /group?directory=<dir>                  a project's sections (optional): archived
 *                                                 ones left out, sorted by order / sort_order
 *   GET   /session/:id                            { id, directory }
 *
 * Every call but the event stream asks for its own socket and `Connection:
 * close`, so no idle socket outlives it. A call about a session carries that
 * session's folder (`?directory=` and `x-opencode-directory`).
 *
 * Events read from the stream, normalized to the ACP client's events:
 *
 *   message.updated                 roles: only an assistant message's text is the agent's
 *   message.part.updated / .delta   text → message, reasoning → thought, tool → tool-call /
 *                                   tool-update (ACP statuses and kinds)
 *   permission.updated / .asked     onPermission({ sessionId, toolCall, options }) with
 *                                   allow_once "once" and reject_once "reject"; never "always"
 *   session.error                   the turn's failure (ProviderAuthError → needs-sign-in)
 *
 * And one of its own: `{ kind: "error", sessionId, requestId, message }` when
 * the server refuses a permission answer while the turn still waits for it.
 *
 * No MCP server is passed to a session (`mcpCapabilities` is empty), so a
 * caller asks the plain prompt. Modes and session settings are not offered.
 *
 * ## Probe and discovery (pure, bounded, never throw)
 *
 *   probeLocalHttpServer(target)   { state: "healthy" | "needs-auth" | "not-running", status,
 *                                    version, message, recovery? }  (HTTP 401/403 → needs-auth)
 *   findLocalHttpServers({ command, pid, explicit })  healthy and needs-auth servers, in order:
 *                                    explicit, port 4096, the agent pid's ports, the command's
 *                                    ports, then its peer sockets under $XDG_STATE_HOME; each
 *                                    with `pid` and `webUrl`, one per process (its socket wins)
 *   readServerProjects / readServerWorkspaces / readServerWorkspaceEntries / readServerGroups /
 *   discoverServerProjects
 *                                    a server's projects, the app's own order and each
 *                                    project's sections (goals, groups), as plain data
 *   probeServerSession             a session's browser link on that server, or null
 */

import { execFile } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import os from "node:os"
import path from "node:path"

import { normalizeToolCall } from "./acp-client.mjs"
import { isLoopbackHost, nativeRoot, safeSessionUrl } from "./helpers.mjs"

export const SERVER_STATES = Object.freeze(["healthy", "needs-auth", "not-running"])
/** The port an OpenCode-compatible server listens on when nobody chose another. */
export const DEFAULT_SERVER_PORT = 4096

const HEALTH_TIMEOUT_MS = 400
const SESSION_TIMEOUT_MS = 800
const SESSION_GROUP_TIMEOUT_MS = 2_000
const PROJECTS_TIMEOUT_MS = 3_000
const CALL_TIMEOUT_MS = 30_000
const MAX_BODY_BYTES = 64 * 1024 * 1024
const MAX_EVENT_CHARS = 8 * 1024 * 1024
const MAX_GROUPS = 50
const MAX_NAME = 80
const TEMP_PREFIXES = ["/tmp", "/private/tmp", "/var", "/private/var"]
const SYSTEM_PREFIXES = ["/System", "/Library", "/usr", "/opt", "/dev", "/etc", "/bin", "/sbin"]

const cutName = (value, limit = MAX_NAME) => {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.length > limit ? `${trimmed.slice(0, limit - 1)}…` : trimmed
}

// ── Targets and requests ───────────────────────────────────────────────────

/** `raw`'s `protocol://host:port` when it is an http(s) URL on loopback, else null. */
export function loopbackHttpBase(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null
  try {
    const parsed = new URL(raw.trim())
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !isLoopbackHost(parsed.hostname)) return null
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return null
  }
}

/** The origin a browser opens for `baseUrl` (127.0.0.1 written as localhost, so its cookies and storage match). */
export function browserOrigin(baseUrl) {
  try {
    const parsed = new URL(baseUrl)
    if (parsed.hostname === "127.0.0.1") parsed.hostname = "localhost"
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return baseUrl
  }
}

/** The headers every request carries: JSON, and HTTP Basic when OPENCODE_SERVER_PASSWORD is set. */
export function serverHeaders(env = process.env) {
  const headers = { accept: "application/json" }
  const password = typeof env?.OPENCODE_SERVER_PASSWORD === "string" ? env.OPENCODE_SERVER_PASSWORD : ""
  if (password) {
    const user = typeof env?.OPENCODE_SERVER_USERNAME === "string" && env.OPENCODE_SERVER_USERNAME ? env.OPENCODE_SERVER_USERNAME : "opencode"
    headers.authorization = `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`
  }
  return headers
}

/** `{ baseUrl, socketPath }` from a URL string or an object; null when it names neither safely. */
export function serverTarget(target) {
  if (typeof target === "string") {
    const baseUrl = loopbackHttpBase(target)
    return baseUrl ? { baseUrl, socketPath: null } : null
  }
  if (!target || typeof target !== "object") return null
  const baseUrl = target.baseUrl ? loopbackHttpBase(target.baseUrl) : null
  const socketPath = typeof target.socketPath === "string" && path.isAbsolute(target.socketPath) && !target.socketPath.includes("\0") ? target.socketPath : null
  if (!baseUrl && !socketPath) return null
  return { baseUrl, socketPath }
}

const describeTarget = (target) => target?.baseUrl ?? (target?.socketPath ? `unix:${target.socketPath}` : "the local server")

function withQuery(pathname, query) {
  if (!query) return pathname
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (typeof value === "string" && value) params.set(key, value)
  const text = params.toString()
  return text ? `${pathname}?${text}` : pathname
}

/**
 * One request. Resolves `{ status, text, json }` (status 0 and `error` when
 * the server could not be reached or the time ran out). Never rejects.
 * `signal` (an AbortSignal) ends it early as status 0.
 */
function request(rawTarget, { method = "GET", pathname = "/", query = null, headers = {}, body = undefined, timeoutMs = 0, signal = null } = {}) {
  const target = serverTarget(rawTarget)
  if (!target) return Promise.resolve({ status: 0, text: "", json: null, error: "no-target" })
  return new Promise((resolve) => {
    let done = false
    let timer = null
    const finish = (answer) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      resolve(answer)
    }
    const payload = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8")
    const allHeaders = {}
    for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() !== "connection") allHeaders[key] = value
    if (payload) Object.assign(allHeaders, { "content-type": "application/json", "content-length": String(payload.length) })
    // One socket per call, closed when it answers: Node 26's global agent keeps
    // idle sockets alive, and one of those holds a short-lived process (a CLI
    // check, a test) open after its work is done.
    allHeaders.connection = "close"
    const where = withQuery(pathname, query)
    let req
    try {
      if (target.baseUrl) {
        const url = new URL(where, target.baseUrl)
        const lib = url.protocol === "https:" ? https : http
        req = lib.request(url, { method, headers: allHeaders, agent: false })
      } else {
        req = http.request({ socketPath: target.socketPath, path: where, method, headers: { host: "localhost", ...allHeaders }, agent: false })
      }
    } catch (error) {
      finish({ status: 0, text: "", json: null, error: error?.message ?? String(error) })
      return
    }
    function onAbort() {
      req.destroy()
      finish({ status: 0, text: "", json: null, error: "aborted" })
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        req.destroy()
        finish({ status: 0, text: "", json: null, error: "timeout" })
      }, timeoutMs)
      timer.unref?.()
    }
    req.on("response", (res) => {
      const chunks = []
      let size = 0
      res.on("data", (chunk) => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          req.destroy()
          finish({ status: 0, text: "", json: null, error: "too-large" })
          return
        }
        chunks.push(chunk)
      })
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8")
        let json = null
        try {
          json = text ? JSON.parse(text) : null
        } catch {
          json = null
        }
        finish({ status: res.statusCode ?? 0, text, json })
      })
      res.on("error", (error) => finish({ status: 0, text: "", json: null, error: error?.message ?? String(error) }))
    })
    req.on("error", (error) => finish({ status: 0, text: "", json: null, error: error?.code ?? error?.message ?? String(error) }))
    req.end(payload ?? undefined)
  })
}

/**
 * A server-sent event stream: `onEvent(json)` per `data:` event, `onEnd(reason)`
 * once when it ends for any reason but close(). Answers `{ close() }`.
 */
function openEventStream(rawTarget, { pathname = "/event", query = null, headers = {}, onEvent, onEnd, onOpen }) {
  const target = serverTarget(rawTarget)
  let closed = false
  let ended = false
  const end = (reason) => {
    if (closed || ended) return
    ended = true
    try {
      onEnd?.(reason)
    } catch {
      /* the listener's problem */
    }
  }
  if (!target) {
    queueMicrotask(() => end("no-target"))
    return { close() {} }
  }
  const where = withQuery(pathname, query)
  let req
  try {
    const streamHeaders = { ...headers, accept: "text/event-stream" }
    if (target.baseUrl) {
      const url = new URL(where, target.baseUrl)
      req = (url.protocol === "https:" ? https : http).request(url, { method: "GET", headers: streamHeaders })
    } else {
      req = http.request({ socketPath: target.socketPath, path: where, method: "GET", headers: { host: "localhost", ...streamHeaders } })
    }
  } catch (error) {
    queueMicrotask(() => end(error?.message ?? "request"))
    return { close() {} }
  }
  req.on("response", (res) => {
    if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
      res.resume()
      end(`status-${res.statusCode}`)
      return
    }
    try {
      onOpen?.()
    } catch {
      /* the listener's problem */
    }
    res.setEncoding("utf8")
    let carry = ""
    let data = []
    res.on("data", (chunk) => {
      carry += chunk
      if (carry.length > MAX_EVENT_CHARS) {
        carry = ""
        data = []
      }
      let newline
      while ((newline = carry.indexOf("\n")) !== -1) {
        const line = carry.slice(0, newline).replace(/\r$/, "")
        carry = carry.slice(newline + 1)
        if (line === "") {
          if (data.length) {
            const text = data.join("\n")
            data = []
            let json = null
            try {
              json = JSON.parse(text)
            } catch {
              json = null
            }
            if (json && typeof json === "object") {
              try {
                onEvent?.(json)
              } catch {
                /* a listener's bug must not end the stream */
              }
            }
          }
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""))
        }
      }
    })
    res.on("end", () => end("end"))
    res.on("error", (error) => end(error?.message ?? "error"))
  })
  req.on("error", (error) => end(error?.code ?? error?.message ?? "error"))
  req.end()
  return {
    close() {
      closed = true
      req.destroy()
    },
  }
}

// ── Probe ──────────────────────────────────────────────────────────────────

/** What a person does about a server's state; null for a healthy one. */
export function serverRecovery(state, { name = "the agent" } = {}) {
  if (state === "needs-auth") {
    return { kind: "set-server-password", label: `Set OPENCODE_SERVER_PASSWORD to ${name}'s local server password, then try again`, command: "export OPENCODE_SERVER_PASSWORD=<password>" }
  }
  if (state === "not-running") return { kind: "start-server", label: `Start ${name}'s local server, then try again` }
  return null
}

/**
 * Whether an OpenCode-compatible server answers at `target`: `healthy`
 * (GET /global/health says `healthy: true`), `needs-auth` (HTTP 401 or 403),
 * or `not-running` (no answer in time, refused, or any other answer).
 */
export async function probeLocalHttpServer(rawTarget, { env = process.env, headers = null, timeoutMs = HEALTH_TIMEOUT_MS, name } = {}) {
  const target = serverTarget(rawTarget)
  const base = { baseUrl: target?.baseUrl ?? null, socketPath: target?.socketPath ?? null }
  if (!target) return { ...base, state: "not-running", status: 0, version: null, message: "That is not a server on this machine.", recovery: serverRecovery("not-running", { name }) }
  const answer = await request(target, { pathname: "/global/health", headers: headers ?? serverHeaders(env), timeoutMs })
  if (answer.status === 401 || answer.status === 403) {
    return { ...base, state: "needs-auth", status: answer.status, version: null, message: `The local server at ${describeTarget(target)} asks for a password.`, recovery: serverRecovery("needs-auth", { name }) }
  }
  if (answer.status >= 200 && answer.status < 300 && answer.json && typeof answer.json === "object" && answer.json.healthy === true) {
    return { ...base, state: "healthy", status: answer.status, version: typeof answer.json.version === "string" ? cutName(answer.json.version) : null, message: null }
  }
  const why = answer.status ? `answered HTTP ${answer.status}` : "did not answer"
  return { ...base, state: "not-running", status: answer.status, version: null, message: `No healthy local server at ${describeTarget(target)} (it ${why}).`, recovery: serverRecovery("not-running", { name }) }
}

/**
 * One bounded `lsof` over every listening TCP socket this account can see:
 * `ports`, the ports of a process named `commandName` (at most 8), and which
 * process owns each port (`pidByPort`) and which ports each process holds
 * (`portsByPid`), so a peer socket's process can be matched to its web port.
 */
function listeningTable(commandName) {
  const empty = { ports: [], pidByPort: new Map(), portsByPid: new Map() }
  if (process.platform === "win32") return Promise.resolve(empty)
  const wanted = commandName ? path.basename(commandName).toLowerCase() : null
  return new Promise((resolve) => {
    try {
      execFile("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], { timeout: 600, encoding: "utf8", maxBuffer: 512 * 1024 }, (error, stdout) => {
        if (error && !stdout) {
          resolve(empty)
          return
        }
        const ports = new Set()
        const pidByPort = new Map()
        const portsByPid = new Map()
        let pid = null
        let matched = false
        for (const line of String(stdout ?? "").split(/\r?\n/)) {
          if (line.startsWith("p")) {
            const parsed = Number(line.slice(1))
            pid = Number.isInteger(parsed) && parsed > 0 ? parsed : null
            matched = false
          } else if (line.startsWith("c")) {
            const proc = line.slice(1).toLowerCase()
            matched = Boolean(wanted) && (proc === wanted || proc.startsWith(`${wanted}-`))
          } else if (line.startsWith("n")) {
            const port = Number(/:(\d+)$/.exec(line.slice(1))?.[1])
            if (!Number.isInteger(port) || port <= 0 || port >= 65536) continue
            if (pid) {
              if (!pidByPort.has(port)) pidByPort.set(port, pid)
              const held = portsByPid.get(pid) ?? []
              if (!held.includes(port)) held.push(port)
              portsByPid.set(pid, held)
            }
            if (matched && ports.size < 8) ports.add(port)
          }
        }
        resolve({ ports: [...ports], pidByPort, portsByPid })
      })
    } catch {
      resolve(empty)
    }
  })
}

/** Listening TCP ports owned by a local process named `commandName` (best effort, bounded). */
export async function listeningPortsForCommand(commandName) {
  if (!commandName) return []
  return (await listeningTable(commandName)).ports
}

/** Listening TCP ports owned by `pid` or its direct children (a CLI wrapped in a shell). */
export function listeningPortsForPid(pid) {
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

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

/**
 * The peer sockets a running app named `command` keeps for its own account:
 * `$XDG_STATE_HOME/<command>/run/peer-<pid>.sock` (else
 * `~/.local/state/...`), owned by this account, its pid alive, newest first.
 */
export function peerSocketsOf(command, { env = process.env } = {}) {
  return peerSockets(command, { env }).map((item) => item.socketPath)
}

/** `peerSocketsOf` with the pid each socket names: `[{ socketPath, pid }]`, newest first. */
function peerSockets(command, { env = process.env } = {}) {
  if (typeof command !== "string" || !/^[\w.-]+$/.test(command) || process.platform === "win32") return []
  const stateHome = typeof env.XDG_STATE_HOME === "string" && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(typeof env.HOME === "string" && path.isAbsolute(env.HOME) ? env.HOME : os.homedir(), ".local", "state")
  const dir = path.join(stateHome, command, "run")
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : null
  const found = []
  for (const name of names) {
    const match = /^peer-(\d+)\.sock$/.exec(name)
    if (!match) continue
    const file = path.join(dir, name)
    const pid = Number(match[1])
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isSocket() || (uid !== null && stat.uid !== uid)) continue
      if (!pidAlive(pid)) continue
      found.push({ socketPath: file, pid, at: stat.mtimeMs })
    } catch {
      /* gone between the listing and the look */
    }
  }
  return found
    .sort((a, b) => b.at - a.at)
    .slice(0, 8)
    .map(({ socketPath, pid }) => ({ socketPath, pid }))
}

/**
 * Every OpenCode-compatible server for an agent that answers healthy or
 * needs-auth, in order: `explicit` alone when given; else port 4096 (and
 * `ports`), the ports of `pid`, the ports of a process named `command`, then
 * `command`'s peer sockets (`sockets: false` skips them). Each probe also
 * names the process that listens (`pid`, when `lsof` can tell) and the origin
 * a browser opens for its sessions (`webUrl`).
 *
 * One app answers once: a peer socket replaces the TCP ports of the same
 * process (the socket is owned by this account; a port is not), keeps that
 * port as its `webUrl` so Open chat still has a page to open, and takes the
 * place of the first such port in the order.
 */
export async function findLocalHttpServers({ command = null, pid = null, explicit = null, env = process.env, ports = [DEFAULT_SERVER_PORT], sockets = true, timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  const explicitBase = loopbackHttpBase(explicit) ?? (explicit ? null : loopbackHttpBase(env?.OPENCODE_URL))
  if (explicitBase) {
    const probe = await probeLocalHttpServer({ baseUrl: explicitBase }, { env, timeoutMs })
    return probe.state === "not-running" ? [] : [{ ...probe, pid: null, webUrl: browserOrigin(explicitBase) }]
  }
  const socketList = sockets && command ? peerSockets(command, { env }) : []
  const [pidPorts, table] = await Promise.all([pid ? listeningPortsForPid(pid) : [], command ? listeningTable(command) : { ports: [], pidByPort: new Map(), portsByPid: new Map() }])
  // A socket's own process may answer on a port its name does not reveal; those ports are asked too, for its web page.
  const socketPorts = socketList.flatMap((item) => table.portsByPid.get(item.pid) ?? [])
  const ordered = [...new Set([...ports, ...pidPorts, ...table.ports, ...socketPorts])]
  const tcpTargets = ordered.map((port) => ({ baseUrl: `http://127.0.0.1:${port}`, pid: table.pidByPort.get(port) ?? null }))
  const [tcpProbes, socketProbes] = await Promise.all([
    Promise.all(tcpTargets.map((target) => probeLocalHttpServer({ baseUrl: target.baseUrl }, { env, timeoutMs }))),
    Promise.all(socketList.map((item) => probeLocalHttpServer({ socketPath: item.socketPath }, { env, timeoutMs }))),
  ])
  const tcp = tcpProbes.map((probe, index) => ({ ...probe, pid: tcpTargets[index].pid, webUrl: browserOrigin(tcpTargets[index].baseUrl) })).filter((probe) => probe.state !== "not-running")
  const viaSocket = socketProbes.map((probe, index) => ({ ...probe, pid: socketList[index].pid, webUrl: null })).filter((probe) => probe.state !== "not-running")
  const socketOf = new Map()
  for (const probe of viaSocket) {
    if (socketOf.has(probe.pid)) continue
    socketOf.set(probe.pid, probe)
    const page = tcp.find((item) => item.pid === probe.pid && item.state === "healthy")?.webUrl ?? (table.portsByPid.get(probe.pid)?.[0] ? `http://localhost:${table.portsByPid.get(probe.pid)[0]}` : null)
    probe.webUrl = page
  }
  const out = []
  const placed = new Set()
  for (const probe of tcp) {
    const socket = probe.pid ? socketOf.get(probe.pid) : null
    if (!socket) out.push(probe)
    else if (!placed.has(socket)) {
      placed.add(socket)
      out.push(socket)
    }
  }
  for (const probe of viaSocket) if (!placed.has(probe)) out.push(probe)
  return out
}

/** The server a run may fall back to: the first healthy one, else the first that needs a password, else null. Peer sockets are skipped because they forward UI calls and cannot run new prompt turns. */
export async function findLocalHttpServer(options = {}) {
  const found = await findLocalHttpServers({ sockets: false, ...options })
  return found.find((probe) => probe.state === "healthy") ?? found.find((probe) => probe.state === "needs-auth") ?? null
}

// ── Projects, the app's order, and sections ────────────────────────────────

/** True for a folder under a temporary root. */
export function isTempPath(dir) {
  const normalized = String(dir ?? "").replace(/\/+$/, "") || "/"
  return TEMP_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
}

/**
 * Whether `dir` may be offered as a project: absolute, not the file system
 * root, not a system or temporary folder (unless `allowTemp`), not the home
 * folder itself (unless `allowHome`), and never inside `node_modules`,
 * `.git`, a dot folder of the home folder or ~/Library.
 */
export function isUsableProjectDir(dir, home, { allowTemp = false, allowHome = false } = {}) {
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

/**
 * A server's `GET /project` answer as project items, named or with an icon
 * first (newest first), then the rest by recency:
 * `{ path, name, detail: null, hasMeta, updatedAt }`.
 */
export function parseServerProjects(payload, { home = os.homedir(), allowTemp = false } = {}) {
  const raw = Array.isArray(payload) ? payload : []
  const items = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const worktree = typeof entry.worktree === "string" ? entry.worktree.trim() : ""
    const customName = typeof entry.name === "string" && entry.name.trim() ? cutName(entry.name) : null
    const hasMeta = Boolean(customName || entry.icon)
    if (!isUsableProjectDir(worktree, home, { allowTemp, allowHome: hasMeta })) continue
    const name = customName || (home && worktree.replace(/\/+$/, "") === home ? "Home" : null)
    const updatedAt = Number(entry.time?.updated ?? entry.time?.created ?? 0) || 0
    items.push({ path: worktree, name, detail: null, hasMeta, updatedAt })
  }
  items.sort((a, b) => Number(b.hasMeta) - Number(a.hasMeta) || b.updatedAt - a.updatedAt)
  return items
}

/**
 * A server's projects with a score that prefers a server with real sidebar
 * projects (named or with an icon, existing on disk), so an orphan server
 * started in a temp folder never wins. Null when it cannot be read.
 */
export async function readServerProjects(rawTarget, { env = process.env, home = os.homedir(), allowTemp = false, timeoutMs = PROJECTS_TIMEOUT_MS } = {}) {
  const target = serverTarget(rawTarget)
  if (!target) return null
  const answer = await request(target, { pathname: "/project", headers: serverHeaders(env), timeoutMs })
  if (answer.status < 200 || answer.status >= 300 || !Array.isArray(answer.json)) return null
  const items = parseServerProjects(answer.json, { home, allowTemp })
  let metaExisting = 0
  for (const item of items) {
    if (!item.hasMeta) break
    if (isExistingDir(item.path)) metaExisting += 1
    if (metaExisting >= 20) break
  }
  return { baseUrl: target.baseUrl, socketPath: target.socketPath, items, score: metaExisting * 1000 + Math.min(items.length, 500) }
}

/** A folder named by a workspace entry: a string, or `{ directory | path | worktree }`. */
function workspaceDir(entry) {
  if (typeof entry === "string") return entry.trim()
  if (!entry || typeof entry !== "object") return ""
  for (const key of ["directory", "path", "worktree"]) if (typeof entry[key] === "string" && entry[key].trim()) return entry[key].trim()
  return ""
}

/**
 * The list inside a preference answer. A live server wraps it as
 * `{ key: "workspaces", data: { list: [...] } }`; older and other servers
 * answer the array itself, `{ list }`, `{ workspaces }` or `{ value }`.
 */
function workspaceList(json) {
  if (Array.isArray(json)) return json
  if (!json || typeof json !== "object") return null
  for (const list of [json.data?.list, json.list, json.data, json.workspaces, json.value]) if (Array.isArray(list)) return list
  return null
}

/**
 * The app's own project order (its left rail), from `GET
 * /global/preference/workspaces`: `[{ path, name }]`, first to last, `name`
 * the rail's own label or null. Null when the server has no such preference.
 */
export async function readServerWorkspaceEntries(rawTarget, { env = process.env, timeoutMs = PROJECTS_TIMEOUT_MS } = {}) {
  const target = serverTarget(rawTarget)
  if (!target) return null
  const answer = await request(target, { pathname: "/global/preference/workspaces", headers: serverHeaders(env), timeoutMs })
  if (answer.status < 200 || answer.status >= 300) return null
  const list = workspaceList(answer.json)
  if (!list) return null
  const seen = new Set()
  const out = []
  for (const entry of list) {
    const dir = workspaceDir(entry)
    if (!dir || !path.isAbsolute(dir) || dir.includes("\0") || seen.has(dir)) continue
    seen.add(dir)
    out.push({ path: dir, name: entry && typeof entry === "object" ? cutName(entry.name) : null })
    if (out.length >= 200) break
  }
  return out
}

/** The app's own project order as absolute folders, first to last; null when the server has no such preference. */
export async function readServerWorkspaces(rawTarget, options = {}) {
  const entries = await readServerWorkspaceEntries(rawTarget, options)
  return entries ? entries.map((entry) => entry.path) : null
}

/** True for a section the app archived: it is off the app's own sidebar, so it is never offered. */
const isArchived = (entry) => Boolean(entry.timeArchived || entry.time_archived || entry.time?.archived || entry.archived === true)

/**
 * One project's sections (goals, groups) from `GET /group?directory=<dir>`:
 * `[{ id, name }]` in the app's own order (`order`, else `sort_order`, else
 * the answer's order), archived sections left out, bounded, names cut. Null
 * when the server has no sections.
 */
export async function readServerGroups(rawTarget, directory, { env = process.env, timeoutMs = PROJECTS_TIMEOUT_MS } = {}) {
  const target = serverTarget(rawTarget)
  if (!target || typeof directory !== "string" || !path.isAbsolute(directory)) return null
  const answer = await request(target, { pathname: "/group", query: { directory }, headers: { ...serverHeaders(env), "x-opencode-directory": encodeURIComponent(directory) }, timeoutMs })
  if (answer.status < 200 || answer.status >= 300 || !answer.json) return null
  const json = answer.json
  const list = Array.isArray(json) ? json : [json.groups, json.items, json.data?.list, json.list, json.data].find((value) => Array.isArray(value)) ?? null
  if (!list) return null
  const ranked = []
  const seen = new Set()
  list.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || isArchived(entry)) return
    const id = typeof entry.id === "string" || typeof entry.id === "number" ? String(entry.id).slice(0, 200) : ""
    const name = cutName(entry.name ?? entry.title ?? entry.label)
    if (!id || !name || seen.has(id)) return
    seen.add(id)
    const raw = entry.order ?? entry.sort_order ?? entry.sortOrder
    const order = raw !== null && raw !== undefined && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : index
    ranked.push({ id, name, order, index })
  })
  return ranked
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .slice(0, MAX_GROUPS)
    .map(({ id, name }) => ({ id, name }))
}

/**
 * A server's projects in the app's own order: those its workspace preference
 * lists first, in that order (named "Home" for the home folder, and sidebar
 * projects even when unnamed), then the rest as `parseServerProjects` orders
 * them; each `{ path, name, hasMeta, updatedAt, order, groups? }` with a real
 * path that exists. `withGroups` reads each project's sections too.
 */
export async function discoverServerProjects(rawTarget, { env = process.env, home = os.homedir(), allowTemp = false, withGroups = false, limit = 60 } = {}) {
  const target = serverTarget(rawTarget)
  if (!target) return []
  const [projects, workspaces] = await Promise.all([readServerProjects(target, { env, home, allowTemp }), readServerWorkspaceEntries(target, { env })])
  const items = new Map()
  for (const item of projects?.items ?? []) items.set(item.path.replace(/\/+$/, ""), { ...item })
  const out = []
  const taken = new Set()
  for (const workspace of workspaces ?? []) {
    const key = workspace.path.replace(/\/+$/, "")
    const known = items.get(key)
    const isHome = Boolean(home) && key === home
    if (!known && !isUsableProjectDir(key, home, { allowTemp, allowHome: true })) continue
    if (!isExistingDir(key) || taken.has(key)) continue
    taken.add(key)
    out.push({ path: nativeRoot(key), name: known?.name ?? workspace.name ?? (isHome ? "Home" : null), detail: null, hasMeta: true, updatedAt: known?.updatedAt ?? 0, order: out.length })
  }
  for (const [key, item] of items) {
    if (taken.has(key) || !isExistingDir(key)) continue
    taken.add(key)
    out.push({ ...item, path: nativeRoot(key), order: out.length })
  }
  const list = out.slice(0, limit)
  if (withGroups) {
    await Promise.all(
      list.map(async (item) => {
        const groups = await readServerGroups(target, item.path, { env })
        if (groups && groups.length) item.groups = groups
      })
    )
  }
  return list
}

/** The browser link of `sessionId` on a server at `baseUrl`, its folder base64url-encoded, or null. */
export function serverSessionUrl(baseUrl, sessionId, directory) {
  const base = loopbackHttpBase(baseUrl)
  if (!base || typeof sessionId !== "string" || !sessionId) return null
  const encodedDir = Buffer.from(String(directory ?? ""), "utf8").toString("base64url")
  return safeSessionUrl(`${browserOrigin(base)}/${encodedDir}/session/${encodeURIComponent(sessionId)}`)
}

/** The browser link of `sessionId` when the server at `rawTarget` knows that session; else null. */
export async function probeServerSession(rawTarget, sessionId, cwd, { env = process.env, timeoutMs = SESSION_TIMEOUT_MS, webUrl = null } = {}) {
  const target = serverTarget(rawTarget)
  const origin = loopbackHttpBase(webUrl ?? (rawTarget && typeof rawTarget === "object" ? rawTarget.webUrl : null) ?? target?.baseUrl)
  if (!target || !origin || typeof sessionId !== "string" || !sessionId) return null
  const answer = await request(target, { pathname: `/session/${encodeURIComponent(sessionId)}`, headers: serverHeaders(env), timeoutMs })
  if (answer.status < 200 || answer.status >= 300 || !answer.json || typeof answer.json !== "object" || answer.json.id !== sessionId) return null
  const dir = typeof answer.json.directory === "string" && answer.json.directory.trim() ? answer.json.directory.trim() : cwd
  return serverSessionUrl(origin, sessionId, dir)
}

/**
 * Places `sessionId` into `groupId` on an OpenCode-compatible server via
 * `PATCH /session/:id?directory=... { groupID }`. Best effort: returns
 * whether the server accepted it, and never throws.
 */
export async function assignHttpSessionGroup(rawTarget, sessionId, directory, groupId, { env = process.env, headers: extraHeaders = null, timeoutMs = SESSION_GROUP_TIMEOUT_MS } = {}) {
  try {
    const target = serverTarget(rawTarget)
    if (!target || typeof sessionId !== "string" || !sessionId || sessionId.includes("\0")) return false
    const group = typeof groupId === "string" && groupId.trim() && !groupId.includes("\0") ? groupId.trim().slice(0, 200) : null
    if (!group) return false
    const dir = typeof directory === "string" && directory && !directory.includes("\0") ? directory : null
    const reqHeaders = {
      ...serverHeaders(env),
      ...(extraHeaders ?? {}),
      ...(dir ? { "x-opencode-directory": encodeURIComponent(dir) } : {}),
    }
    const answer = await request(target, {
      method: "PATCH",
      pathname: `/session/${encodeURIComponent(sessionId)}`,
      query: dir ? { directory: dir } : null,
      headers: reqHeaders,
      body: { groupID: group },
      timeoutMs,
    })
    return answer.status >= 200 && answer.status < 300
  } catch {
    return false
  }
}

// ── The client ─────────────────────────────────────────────────────────────

/** A server tool's name as an ACP tool kind. */
const TOOL_KINDS = Object.freeze({
  read: "read",
  view: "read",
  edit: "edit",
  write: "edit",
  patch: "edit",
  multiedit: "edit",
  apply_patch: "edit",
  delete: "delete",
  move: "move",
  bash: "execute",
  shell: "execute",
  grep: "search",
  glob: "search",
  list: "search",
  ls: "search",
  codesearch: "search",
  webfetch: "fetch",
  websearch: "fetch",
  fetch: "fetch",
})
/** A server permission's type as an ACP tool kind; anything else is "other", so a policy asks the person. */
const PERMISSION_KINDS = Object.freeze({ read: "read", edit: "edit", write: "edit", bash: "execute", webfetch: "fetch", websearch: "fetch" })
const TOOL_STATUS = Object.freeze({ pending: "pending", running: "in_progress", completed: "completed", error: "failed" })
const PERMISSION_OPTIONS = Object.freeze([
  Object.freeze({ optionId: "once", name: "Allow once", kind: "allow_once" }),
  Object.freeze({ optionId: "reject", name: "Reject", kind: "reject_once" }),
])
const FILE_KEYS = ["filePath", "file_path", "path", "filepath"]

function inputFile(input) {
  if (!input || typeof input !== "object") return null
  for (const key of FILE_KEYS) if (typeof input[key] === "string" && input[key] && !input[key].includes("\0")) return input[key]
  return null
}

/** A server tool part as an ACP-shaped tool call (normalized by the ACP client's own reader). */
function toolCallOf(part) {
  const state = part.state && typeof part.state === "object" ? part.state : {}
  const tool = typeof part.tool === "string" ? part.tool : ""
  const kind = TOOL_KINDS[tool.toLowerCase()] ?? "other"
  const input = state.input && typeof state.input === "object" ? state.input : {}
  const file = inputFile(input)
  const raw = {
    toolCallId: part.callID ?? part.id ?? "",
    title: typeof state.title === "string" && state.title.trim() ? state.title : tool,
    kind,
    status: TOOL_STATUS[state.status] ?? "pending",
    rawInput: input,
  }
  if (file && (kind === "read" || kind === "edit" || kind === "delete")) raw.locations = [{ path: file }]
  if (typeof state.output === "string" && state.status === "completed" && kind === "execute") raw.content = [{ type: "content", content: { type: "text", text: state.output.slice(0, 2_000) } }]
  return normalizeToolCall(raw)
}

/**
 * Creates (does not start) a client for one OpenCode-compatible server.
 *
 * @param {object} options
 * @param {string} [options.baseUrl]     http://127.0.0.1:<port> (loopback only)
 * @param {string} [options.socketPath]  a Unix socket of this account
 * @param {string} [options.webUrl]      the browser origin for session links, when `socketPath` is used
 * @param {object} [options.env]         read for OPENCODE_SERVER_USERNAME / _PASSWORD only
 * @param {object} [options.headers]     extra headers (never logged)
 * @param {string} [options.cwd]         the default session folder
 * @param {(event: object) => void} [options.onEvent]
 * @param {(request: object) => any} [options.onPermission]
 * @param {(exit: {code, signal}) => void} [options.onExit]
 * @param {object} [options.timeouts]    { initialize, sessionNew, prompt } in ms
 * @param {object} [options.clientInfo]
 */
export function createHttpAgentClient({
  baseUrl = null,
  socketPath = null,
  webUrl = null,
  env = process.env,
  headers: extraHeaders = null,
  cwd = process.cwd(),
  onEvent = () => {},
  onPermission = () => null,
  onExit = () => {},
  timeouts = {},
  clientInfo = { name: "dezzi", title: "Dezzi", version: "1" },
} = {}) {
  const target = serverTarget({ baseUrl, socketPath })
  if (!target) throw new TypeError("createHttpAgentClient: a loopback baseUrl or an absolute socketPath is required")
  const limits = { initialize: HEALTH_TIMEOUT_MS * 5, sessionNew: CALL_TIMEOUT_MS, prompt: 0, ...(timeouts ?? {}) }
  const headers = () => ({ ...serverHeaders(env), ...(extraHeaders ?? {}) })
  const webBase = loopbackHttpBase(webUrl) ?? target.baseUrl
  /** idle | starting | ready | closed */
  let phase = "idle"
  let info = null
  let gone = false
  let closePromise = null
  let resolveExited
  const exited = new Promise((resolve) => (resolveExited = resolve))
  /** sessionId → directory */
  const sessionDirs = new Map()
  /** directory → { stream, retried } */
  const streams = new Map()
  /** sessionId → { controller, cancelled, error } for a prompt not answered yet */
  const openPrompts = new Map()
  /** permission id → { sessionId } */
  const permissions = new Map()
  /** messageId → "user" | "assistant" */
  const roles = new Map()
  /** partId → { kind, sessionId, messageId, text, emitted, toolSeen } */
  const parts = new Map()
  /** messageId → Set(partId) whose role is not known yet */
  const waiting = new Map()

  const emit = (event) => {
    try {
      onEvent(event)
    } catch {
      // A listener's bug must not take the connection down.
    }
  }

  const failureOf = (answer, what) => {
    if (answer.status === 401 || answer.status === 403) return { ok: false, reason: "needs-auth", status: answer.status, message: `The local server at ${describeTarget(target)} asks for a password.`, recovery: serverRecovery("needs-auth") }
    if (!answer.status) {
      if (phase === "closed") return { ok: false, reason: "closed", message: "The agent was closed." }
      if (answer.error === "timeout") return { ok: false, reason: "timeout", message: `No answer to ${what} within ${Math.round((limits.sessionNew || CALL_TIMEOUT_MS) / 1000)} s.` }
      return { ok: false, reason: "exited", code: null, signal: null, message: `The local server at ${describeTarget(target)} stopped answering (${answer.error ?? "no answer"}).` }
    }
    if (answer.status === 409 && answer.json?.name === "PeerMoved") {
      return { ok: false, reason: "rpc-error", code: 409, data: null, message: "This local server socket cannot start new chats. Run the CLI or use a localhost HTTP server" }
    }
    const said = answer.json && typeof answer.json === "object" ? answer.json.data?.message ?? answer.json.message ?? answer.json.error ?? null : null
    return { ok: false, reason: "rpc-error", code: answer.status, data: null, message: `The local server answered ${what} with HTTP ${answer.status}${typeof said === "string" && said ? `: ${said.slice(0, 300)}` : "."}` }
  }

  // ── Events ──

  function partRecord(part, kind) {
    let record = parts.get(part.id)
    if (!record) {
      record = { kind, sessionId: String(part.sessionID ?? ""), messageId: String(part.messageID ?? ""), text: "", emitted: 0, toolSeen: false }
      parts.set(part.id, record)
      if (parts.size > 5_000) parts.delete(parts.keys().next().value)
    }
    return record
  }

  function flushText(record) {
    if (record.text.length <= record.emitted) return
    const text = record.text.slice(record.emitted)
    record.emitted = record.text.length
    emit({ kind: record.kind, sessionId: record.sessionId, text })
  }

  function onTextPart(part, delta, kind) {
    if (typeof part.id !== "string" || !part.id) return
    const record = partRecord(part, kind)
    if (typeof part.text === "string") record.text = part.text
    else if (typeof delta === "string") record.text += delta
    if (part.synthetic === true || part.ignored === true) {
      record.emitted = record.text.length
      return
    }
    const role = roles.get(record.messageId)
    if (role === "user") return
    if (role !== "assistant") {
      let set = waiting.get(record.messageId)
      if (!set) waiting.set(record.messageId, (set = new Set()))
      set.add(part.id)
      return
    }
    flushText(record)
  }

  function setRole(messageId, role) {
    if (!messageId || (role !== "user" && role !== "assistant")) return
    roles.set(messageId, role)
    if (roles.size > 2_000) roles.delete(roles.keys().next().value)
    const held = waiting.get(messageId)
    if (!held) return
    waiting.delete(messageId)
    if (role !== "assistant") return
    for (const partId of held) {
      const record = parts.get(partId)
      if (record) flushText(record)
    }
  }

  function onPart(part, delta) {
    if (!part || typeof part !== "object") return
    if (part.type === "text") onTextPart(part, delta, "message")
    else if (part.type === "reasoning") onTextPart(part, delta, "thought")
    else if (part.type === "tool") {
      if (typeof part.id !== "string" || !part.id) return
      const record = partRecord(part, "tool")
      const kind = record.toolSeen ? "tool-update" : "tool-call"
      record.toolSeen = true
      emit({ kind, sessionId: record.sessionId, toolCall: toolCallOf(part) })
    }
  }

  async function onPermissionEvent(props) {
    const id = typeof props?.id === "string" ? props.id : ""
    const sessionId = typeof props?.sessionID === "string" ? props.sessionID : ""
    if (!id || !sessionId || permissions.has(id)) return
    permissions.set(id, { sessionId, title: typeof props.title === "string" && props.title ? props.title : String(props.type ?? props.permission ?? "") || null })
    // A permission belongs to a turn this client asked; any other is refused here.
    if (!openPrompts.has(sessionId)) {
      answerPermission(id, null)
      return
    }
    const type = String(props.type ?? props.permission ?? "")
    const kind = PERMISSION_KINDS[type.toLowerCase()] ?? "other"
    const metadata = props.metadata && typeof props.metadata === "object" ? props.metadata : {}
    const file = inputFile(metadata)
    const raw = { toolCallId: props.callID ?? props.tool?.callID ?? id, title: typeof props.title === "string" && props.title ? props.title : type || "a step", kind, rawInput: metadata }
    if (file && (kind === "read" || kind === "edit")) raw.locations = [{ path: file }]
    let answer = null
    try {
      answer = await onPermission({ sessionId, toolCall: normalizeToolCall(raw), options: PERMISSION_OPTIONS.map((option) => ({ ...option })) })
    } catch {
      answer = null
    }
    const optionId = typeof answer === "string" ? answer : answer && typeof answer.optionId === "string" ? answer.optionId : null
    answerPermission(id, PERMISSION_OPTIONS.some((option) => option.optionId === optionId) ? optionId : null)
  }

  function onServerEvent(event) {
    const type = typeof event?.type === "string" ? event.type : ""
    const props = event?.properties && typeof event.properties === "object" ? event.properties : {}
    switch (type) {
      case "message.updated":
        setRole(String(props.info?.id ?? ""), props.info?.role)
        return
      case "message.part.updated":
        onPart(props.part, props.delta)
        return
      case "message.part.delta": {
        const record = parts.get(String(props.partID ?? ""))
        if (!record || (props.field && props.field !== "text") || typeof props.delta !== "string") return
        record.text += props.delta
        if (roles.get(record.messageId) === "assistant") flushText(record)
        return
      }
      case "permission.updated":
      case "permission.asked":
        onPermissionEvent(props)
        return
      case "session.error": {
        const open = openPrompts.get(String(props.sessionID ?? ""))
        if (open && props.error) open.error = props.error
        return
      }
      default:
        return
    }
  }

  function ensureStream(directory) {
    if (phase === "closed" || streams.has(directory)) return
    const record = { stream: null, retried: false }
    streams.set(directory, record)
    const connect = () => {
      record.stream = openEventStream(target, {
        pathname: "/event",
        query: { directory },
        headers: { ...headers(), "x-opencode-directory": encodeURIComponent(directory) },
        onEvent: onServerEvent,
        onOpen: () => {
          record.retried = false
        },
        onEnd: () => {
          if (phase === "closed") return
          // One retry: a server that restarted its stream answers it; one that is gone does not.
          if (!record.retried) {
            record.retried = true
            const timer = setTimeout(connect, 250)
            timer.unref?.()
            return
          }
          gone = true
          streams.delete(directory)
        },
      })
    }
    connect()
  }

  // ── Calls ──

  function promptOpen(sessionId) {
    return openPrompts.has(sessionId)
  }

  function answerPermission(requestId, optionId) {
    const open = permissions.get(requestId)
    if (!open) return false
    permissions.delete(requestId)
    const response = optionId === "once" ? "once" : "reject"
    const sid = encodeURIComponent(open.sessionId)
    const pid = encodeURIComponent(requestId)
    // A server keeps one state per project folder; an answer without the session's folder can land in another one's.
    const directory = sessionDirs.get(open.sessionId) ?? null
    const scoped = { query: { directory }, headers: { ...headers(), ...(directory ? { "x-opencode-directory": encodeURIComponent(directory) } : {}) }, timeoutMs: CALL_TIMEOUT_MS }
    request(target, { method: "POST", pathname: `/session/${sid}/permissions/${pid}`, body: { response }, ...scoped })
      .then((answer) => {
        if (answer.status === 404) return request(target, { method: "POST", pathname: `/permission/${pid}/reply`, body: { reply: response }, ...scoped })
        return answer
      })
      .then((answer) => {
        // Only a turn still open waits for the answer; one that ended took its permissions with it.
        if (phase === "closed" || !openPrompts.has(open.sessionId) || (answer.status >= 200 && answer.status < 300)) return
        const why = answer.status ? `HTTP ${answer.status}` : answer.error ?? "no answer"
        emit({ kind: "error", sessionId: open.sessionId, requestId, message: `The local server did not take the answer to “${cutName(open.title ?? "a step", 120)}” (${why}).` })
      })
      .catch(() => {})
    return true
  }

  function abortSession(sessionId) {
    return request(target, { method: "POST", pathname: `/session/${encodeURIComponent(sessionId)}/abort`, query: { directory: sessionDirs.get(sessionId) ?? null }, headers: headers(), body: {}, timeoutMs: 5_000 }).catch(() => null)
  }

  /** The turn's end, read from the assistant message the server answered and any session.error. */
  function turnResult(message, open) {
    const error = message?.info?.error ?? open.error ?? null
    const name = typeof error?.name === "string" ? error.name : ""
    const said = typeof error?.data?.message === "string" ? error.data.message : typeof error?.message === "string" ? error.message : name
    if (name === "MessageAbortedError" || (open.cancelled && !error)) return { ok: true, stopReason: "cancelled" }
    if (name === "ProviderAuthError") return { ok: false, reason: "needs-sign-in", code: null, message: said || "The agent needs its own sign-in.", authMethods: [] }
    if (error) return { ok: false, reason: "rpc-error", code: null, data: null, message: said || "The agent reported an error." }
    const finish = message?.info?.finish
    if (finish === "length") return { ok: true, stopReason: "max_tokens" }
    return { ok: true, stopReason: "end_turn" }
  }

  return {
    transport: "http",
    baseUrl: target.baseUrl,
    socketPath: target.socketPath,

    async start() {
      if (phase !== "idle") return { ok: false, reason: "spawn-failed", message: "start() was already called." }
      phase = "starting"
      const probe = await probeLocalHttpServer(target, { env, headers: headers(), timeoutMs: limits.initialize })
      if (phase === "closed") return { ok: false, reason: "closed", message: "The agent was closed." }
      if (probe.state === "needs-auth") {
        phase = "idle"
        return { ok: false, reason: "needs-auth", status: probe.status, message: probe.message, recovery: probe.recovery }
      }
      if (probe.state !== "healthy") {
        phase = "idle"
        return { ok: false, reason: "not-running", status: probe.status, message: probe.message, recovery: probe.recovery }
      }
      info = {
        agentInfo: { name: "local-server", title: "Local server", version: probe.version },
        agentCapabilities: { mcpCapabilities: {} },
        authMethods: [],
      }
      phase = "ready"
      return { ok: true, ...info }
    },

    /**
     * `POST /session` in `cwd` (with `title` when given), then, for `groupId`,
     * `PATCH /session/:id { groupID }` so the session sits in that section of
     * the app's sidebar. The section is best effort: a server that refuses it
     * still answers the session. Answers `{ ok, sessionId, sessionUrl,
     * configOptions: [], modes: null, grouped }`.
     */
    async newSession(options = {}) {
      const { cwd: sessionCwd = cwd, groupId = null, title = null } = options ?? {}
      if (phase !== "ready") return phase === "closed" ? { ok: false, reason: "closed", message: "The agent was closed." } : { ok: false, reason: "not-ready", message: "The agent connection is not ready." }
      const directory = typeof sessionCwd === "string" && sessionCwd ? sessionCwd : cwd
      ensureStream(directory)
      const name = cutName(title, 120)
      const answer = await request(target, { method: "POST", pathname: "/session", query: { directory }, headers: { ...headers(), "x-opencode-directory": encodeURIComponent(directory) }, body: name ? { title: name } : {}, timeoutMs: limits.sessionNew })
      if (answer.status < 200 || answer.status >= 300) return failureOf(answer, "a new session")
      const sessionId = typeof answer.json?.id === "string" ? answer.json.id : ""
      if (!sessionId) return { ok: false, reason: "rpc-error", code: null, message: "The local server answered a new session without an id." }
      const dir = typeof answer.json.directory === "string" && answer.json.directory ? answer.json.directory : directory
      sessionDirs.set(sessionId, dir)
      let grouped = false
      const group = typeof groupId === "string" && groupId.trim() && !groupId.includes("\0") ? groupId.trim().slice(0, 200) : null
      if (group && phase === "ready") {
        grouped = await assignHttpSessionGroup(target, sessionId, dir, group, { env, headers: extraHeaders })
      }
      return { ok: true, sessionId, sessionUrl: webBase ? serverSessionUrl(webBase, sessionId, dir) : null, configOptions: [], modes: null, grouped }
    },

    promptOpen,

    /** One turn: a string or ACP text blocks. Answers `{ ok, stopReason }` once the server ends the turn. */
    async prompt(sessionId, prompt, options = {}) {
      const { timeoutMs = limits.prompt } = options ?? {}
      if (phase !== "ready") return phase === "closed" ? { ok: false, reason: "closed", message: "The agent was closed." } : { ok: false, reason: "not-ready", message: "The agent connection is not ready." }
      if (openPrompts.has(sessionId)) return { ok: false, reason: "rpc-error", code: null, message: "That session is already working on a turn." }
      const blocks = typeof prompt === "string" ? [{ type: "text", text: prompt }] : Array.isArray(prompt) ? prompt : []
      const textParts = blocks.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => ({ type: "text", text: block.text }))
      const controller = new AbortController()
      const open = { controller, cancelled: false, error: null }
      openPrompts.set(sessionId, open)
      const directory = sessionDirs.get(sessionId) ?? cwd
      ensureStream(directory)
      let answer
      try {
        answer = await request(target, {
          method: "POST",
          pathname: `/session/${encodeURIComponent(sessionId)}/message`,
          query: { directory },
          headers: { ...headers(), "x-opencode-directory": encodeURIComponent(directory) },
          body: { parts: textParts },
          timeoutMs,
          signal: controller.signal,
        })
      } finally {
        openPrompts.delete(sessionId)
        // A permission still waiting belongs to the turn that just ended.
        for (const [id, entry] of permissions) if (entry.sessionId === sessionId) answerPermission(id, null)
      }
      if (phase === "closed" && !answer.status) return { ok: false, reason: "closed", message: "The agent was closed." }
      if (answer.status < 200 || answer.status >= 300) {
        if (open.error) return turnResult(null, open)
        return failureOf(answer, "the prompt")
      }
      const message = answer.json && typeof answer.json === "object" ? answer.json : null
      if (typeof message?.info?.id === "string") setRole(message.info.id, "assistant")
      for (const part of Array.isArray(message?.parts) ? message.parts : []) onPart(part, undefined)
      return turnResult(message, open)
    },

    /** Cancels the session's turn: its open permissions answer "reject" first, then `POST /session/:id/abort`. */
    cancel(sessionId) {
      for (const [id, entry] of permissions) if (entry.sessionId === sessionId) answerPermission(id, null)
      const open = openPrompts.get(sessionId)
      if (open) open.cancelled = true
      if (phase !== "ready") return false
      abortSession(sessionId)
      return true
    },

    answerPermission,

    async setMode() {
      return { ok: false, reason: "rpc-error", code: -32601, message: "The local server offers no modes." }
    },
    async setConfigOption() {
      return { ok: false, reason: "rpc-error", code: -32601, message: "The local server offers no session settings." }
    },
    async setModel() {
      return { ok: false, reason: "rpc-error", code: -32601, message: "The local server offers no model choice here." }
    },

    /** The browser link of a session this client opened, or null. */
    sessionUrl(sessionId) {
      return webBase && sessionDirs.has(sessionId) ? serverSessionUrl(webBase, sessionId, sessionDirs.get(sessionId)) : null
    },

    /**
     * Ends this client: the event streams close, a turn still open is
     * aborted on the server (not awaited with `immediate`), and every
     * pending call answers "closed". The server itself keeps running.
     */
    close({ immediate = false } = {}) {
      if (closePromise) return closePromise
      const wasOpen = phase !== "idle"
      phase = "closed"
      for (const record of streams.values()) record.stream?.close()
      streams.clear()
      for (const [id] of permissions) answerPermission(id, null)
      const aborts = []
      for (const [sessionId, open] of openPrompts) {
        aborts.push(abortSession(sessionId))
        open.controller.abort()
      }
      const exitInfo = { code: null, signal: null }
      resolveExited(exitInfo)
      closePromise = immediate ? Promise.resolve() : Promise.allSettled(aborts).then(() => {})
      if (wasOpen) {
        try {
          onExit(exitInfo)
        } catch {
          /* the listener's problem */
        }
      }
      return closePromise
    },

    /** No process of its own: nothing for a caller to wait for or kill. */
    get pid() {
      return null
    },
    get alive() {
      return (phase === "starting" || phase === "ready") && !gone
    },
    get running() {
      return false
    },
    get state() {
      return phase === "closed" ? "exited" : phase
    },
    get info() {
      return info
    },
    exited,
    noiseTail: () => "",
  }
}
