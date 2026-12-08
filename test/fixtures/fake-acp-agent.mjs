#!/usr/bin/env node
/**
 * A scriptable ACP v1 agent on stdio, for the acp-client and agent-runs
 * suites. No network, no model.
 *
 * How it starts is set by environment variables:
 *
 *   FAKE_ACP_MODE    comma-separated flags:
 *                      auth            session/new answers -32000 (sign-in needed)
 *                      silent          never answers initialize
 *                      noise-init      prints lines that are not JSON before answering
 *                      modes           offers modes "default" and "accept-edits"
 *                      modes-auto      the same, but sessions start in "accept-edits"; in
 *                                      that mode an edit is made without asking, the way
 *                                      real agents behave
 *                      v2              initialize answers protocol version 2
 *                      ignore-cancel   a turn waiting for cancel never ends
 *                      ignore-term     SIGTERM does nothing (close() must SIGKILL)
 *                      exit-on-start   exits with code 7 right after starting
 *                      mcp-http        initialize advertises mcpCapabilities.http
 *                      mcp-sse         initialize advertises mcpCapabilities.sse
 *                      auth-init       initialize answers -32000 (sign-in needed)
 *                      late-updates    while session/new is being answered, the session made
 *                                      before it says "LATE-OLD "; the new session says
 *                                      "EARLY-NEW " in the same write as the answer
 *                      early-auto      (with modes) the answer says "default"; in the same
 *                                      write the session switches itself to "accept-edits"
 *                      early-default   (with modes-auto) in the answer's write the session
 *                                      says it is in "default", and stays in "accept-edits"
 *                      late-flood      before session/new is answered, the session made
 *                                      before it says "LATE-OLD " 250 times
 *                      late-modes      before session/new is answered, every earlier session
 *                                      says it is in "default"
 *                      revert-mode     session/set_mode is answered, and in the same write the
 *                                      session says it is in the mode it was in, and stays in it
 *                      new-fails       from the second call on, session/new answers -32603; 100 ms
 *                                      later the session made before it says "LATE-OLD ", and a
 *                                      message that names no session says "LATE-UNNAMED "
 *                                      (with ignore-term it is still alive to say it)
 *                      mode-shuffle    (with modes) before session/new is answered, the new session
 *                                      says "default", seven other sessions say "default", the new
 *                                      session switches itself to "accept-edits", and an eighth
 *                                      other session says "default"; the answer says "default"
 *                      early-auto-unnamed  (with modes) as early-auto, but the update names no session
 *                      early-unnamed   in the answer's write, a message "EARLY-UNNAMED " that names
 *                                      no session
 *                      early-split     (with modes) in the answer's write, the new session says
 *                                      "default", then an update that names no session says
 *                                      "accept-edits"; the session is in "accept-edits"
 *   FAKE_ACP_LOG     a file; every method received is appended, one JSON line each
 *   FAKE_ACP_PATH_FILE  a file; the agent writes the PATH it was started with there
 *   FAKE_ACP_VERSION the version initialize reports (default 0.0.1)
 *   FAKE_ACP_SCRIPT  a `{ "steps": [...] }` run for a prompt that is not JSON itself
 *                    (a real Dezzi prompt, in the run service suites and the smoke)
 *   FAKE_ACP_SCRIPT_FILE  the same, read from this file at every turn, ahead of
 *                    FAKE_ACP_SCRIPT: an agent process stays warm between runs, so a
 *                    browser e2e that changes the script per scenario writes the file
 *
 * What a turn does is the prompt's text: a JSON object `{ "steps": [...] }`
 * (any other text answers "ok: <text>"). Steps run in order:
 *
 *   { say: "text" }                         agent_message_chunk
 *   { think: "text" }                       agent_thought_chunk
 *   { write: "rel", content: "x" }          writes the file in the session cwd, reports
 *                                           a tool_call (kind edit) with a diff + location
 *   { remove: "rel" }                       deletes the file, tool_call kind delete
 *   { ask: { kind, path?, title? } }        session/request_permission; an absolute or
 *                                           cwd-relative path becomes a location.
 *                                           "selected allow" goes on, a reject says
 *                                           "rejected", "cancelled" ends the turn cancelled
 *   { askThenWrite: "rel", content, kind? } asks for an edit of that file, writes it if allowed
 *   { waitCancel: true }                    waits for session/cancel, then ends cancelled
 *   { exit: 3 }                             exits mid-turn
 *   { noise: "line" }                       prints a raw line that is not JSON
 *   { plan: [..] } { mode: "id" }           plan / current_mode_update
 *   { unknown: true }                       an update kind no client knows
 *   { callClient: "fs/read_text_file" }     sends a request to the client and says the
 *                                           error code it got back
 *   { stop: "refusal" }                     the stop reason to end with
 *   { spawnChild: true }                    starts a helper process that ignores SIGTERM
 *                                           (a tool the agent left running) and says its pid
 *   { update: {...} }                       a raw session/update body, as given
 *   { askRaw: { toolCall, options? } }      a raw session/request_permission; says
 *                                           "allowed <optionId>" or "rejected", or ends cancelled
 *   { onTerm: { write, content, delayMs } } on SIGTERM, writes that file after delayMs
 *                                           (with ignore-term: a dying agent's late write)
 *   { exitAfterAnswer: true }               answers the prompt, then exits at once (code 0)
 *   { answerFromChild: ms }                 exits without answering; a process it started,
 *                                           holding its stdout, answers the prompt ms later
 *   { chunks: n }                           n small message chunks
 *   { closeStdout: true }                   closes its stdout and stays alive
 *   { padAnswer: n }                        the prompt's answer carries n padding characters
 *   { bigLine: n }                          prints one line of n characters that is not JSON
 *   { env: ["NAME", ...] }                  says those variables as JSON (null when unset)
 *   { forgetSession: true }                 drops the session once the turn ends
 *   { sleep: ms }                           waits that long (ends early on cancel)
 *   { pid: true }                           says "pid <its own pid>"
 *   { resolve: { resolution, summary, id?, items? } } calls resolve_change on the session's
 *                                           MCP server named "dezzi-run" (http), for
 *                                           `id` or the first chg-… id in the prompt,
 *                                           with per-item `items` when given, and says
 *                                           "resolved <id>" or "resolve failed"
 *   { replace: "rel", from, to, delayMs? }  replaces the first `from` with `to` in the file:
 *                                           a tool_call "Editing rel" in_progress, waits
 *                                           delayMs (ends early on cancel), writes, then a
 *                                           tool_call_update completed with the diff
 *   { ask: {...}, endOnReject: true }       as `ask`, but a reject ends the turn (end_turn)
 *   { askAfterAnswer: { kind, path? } }     once the prompt is answered, sends a
 *                                           session/request_permission for the turn that
 *                                           just ended and logs `{ lateAnswer: outcome }`
 *                                           to FAKE_ACP_LOG when the client answers
 *   { askNoWait: { kind, path? } }          sends session/request_permission and goes on
 *                                           without waiting (the turn can end first), and
 *                                           logs `{ lateAnswer: outcome }` the same way
 */

import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const flags = new Set(String(process.env.FAKE_ACP_MODE ?? "").split(",").filter(Boolean))
const logFile = process.env.FAKE_ACP_LOG

if (flags.has("ignore-term")) process.on("SIGTERM", () => {})
if (flags.has("exit-on-start")) process.exit(7)
if (process.env.FAKE_ACP_PATH_FILE) fs.writeFileSync(process.env.FAKE_ACP_PATH_FILE, process.env.PATH ?? "")
process.stdout.on("error", () => {})

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
const log = (entry) => {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`)
}

const sessions = new Map()
let sessionSeq = 0
let requestSeq = 1000
const waitingResponses = new Map()
const cancelWaiters = new Map()

function update(sessionId, body) {
  send({ method: "session/update", params: { sessionId, update: body } })
}

function request(method, params) {
  const id = ++requestSeq
  return new Promise((resolve) => {
    waitingResponses.set(id, resolve)
    send({ id, method, params })
  })
}

function waitForCancel(sessionId) {
  return new Promise((resolve) => cancelWaiters.set(sessionId, resolve))
}

let callSeq = 0
const OPTIONS = [
  { optionId: "allow", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
]
const say = (sessionId, text) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } })

async function runTurn(sessionId, text) {
  const session = sessions.get(sessionId)
  session.prompt = text
  let script
  try {
    script = JSON.parse(text)
  } catch {
    const fromFile = process.env.FAKE_ACP_SCRIPT_FILE && fs.existsSync(process.env.FAKE_ACP_SCRIPT_FILE) ? fs.readFileSync(process.env.FAKE_ACP_SCRIPT_FILE, "utf8") : null
    if (fromFile) script = JSON.parse(fromFile)
    else if (process.env.FAKE_ACP_SCRIPT) script = JSON.parse(process.env.FAKE_ACP_SCRIPT)
    else {
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `ok: ${text}` } })
      return "end_turn"
    }
  }
  let stopReason = "end_turn"
  for (const step of script.steps ?? []) {
    if (session.cancelled) return "cancelled"
    if (step.say !== undefined) update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: step.say } })
    else if (step.think !== undefined) update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: step.think } })
    else if (step.write !== undefined) writeFile(sessionId, session, step.write, step.content ?? "")
    else if (step.remove !== undefined) {
      const absolute = path.resolve(session.cwd, step.remove)
      fs.rmSync(absolute, { force: true })
      update(sessionId, { sessionUpdate: "tool_call", toolCallId: `call_${++callSeq}`, title: `Delete ${step.remove}`, kind: "delete", status: "completed", locations: [{ path: absolute }] })
    } else if (step.ask !== undefined) {
      const outcome = await ask(sessionId, session, step.ask)
      if (outcome === "cancelled") return "cancelled"
      if (outcome !== "allow") {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "rejected" } })
        if (step.endOnReject) return stopReason
      }
    } else if (step.replace !== undefined) {
      if (!(await replaceInFile(sessionId, session, step))) return "cancelled"
    } else if (step.askThenWrite !== undefined) {
      const outcome = await ask(sessionId, session, { kind: step.kind ?? "edit", path: step.askThenWrite })
      if (outcome === "cancelled") return "cancelled"
      if (outcome === "allow") writeFile(sessionId, session, step.askThenWrite, step.content ?? "")
      else update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "rejected" } })
    } else if (step.waitCancel) {
      await waitForCancel(sessionId)
      if (flags.has("ignore-cancel")) await new Promise(() => {})
      return "cancelled"
    } else if (step.exit !== undefined) process.exit(step.exit)
    else if (step.noise !== undefined) process.stdout.write(`${step.noise}\n`)
    else if (step.plan !== undefined) update(sessionId, { sessionUpdate: "plan", entries: step.plan })
    else if (step.mode !== undefined) update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: step.mode })
    else if (step.unknown) update(sessionId, { sessionUpdate: "mystery_update", whatever: { nested: [1, 2] } })
    else if (step.callClient !== undefined) {
      const answer = await request(step.callClient, { sessionId, path: "/etc/hosts" })
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `client said ${answer.error ? answer.error.code : "ok"}` } })
    } else if (step.stop !== undefined) stopReason = step.stop
    else if (step.spawnChild) {
      const helper = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" })
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `child ${helper.pid}` } })
    } else if (step.update !== undefined) update(sessionId, step.update)
    else if (step.askRaw !== undefined) {
      const answer = await request("session/request_permission", { sessionId, toolCall: step.askRaw.toolCall, options: step.askRaw.options ?? OPTIONS })
      const outcome = answer.result?.outcome
      if (!outcome || outcome.outcome === "cancelled") return "cancelled"
      const kind = (step.askRaw.options ?? OPTIONS).find((option) => option.optionId === outcome.optionId)?.kind ?? ""
      say(sessionId, kind.startsWith("allow") ? `allowed ${outcome.optionId}` : "rejected")
    } else if (step.onTerm !== undefined) {
      const { write, content = "", delayMs = 0 } = step.onTerm
      process.on("SIGTERM", () => setTimeout(() => fs.writeFileSync(path.resolve(session.cwd, write), content), delayMs))
    } else if (step.exitAfterAnswer) session.exitAfterAnswer = true
    else if (step.answerFromChild !== undefined) session.answerFromChild = step.answerFromChild
    else if (step.chunks !== undefined) for (let index = 0; index < step.chunks; index += 1) say(sessionId, ".")
    else if (step.closeStdout) {
      fs.closeSync(1)
      await new Promise(() => {})
    } else if (step.padAnswer !== undefined) session.pad = "x".repeat(step.padAnswer)
    else if (step.bigLine !== undefined) process.stdout.write(`${"y".repeat(step.bigLine)}\n`)
    else if (step.env !== undefined) say(sessionId, JSON.stringify(Object.fromEntries(step.env.map((name) => [name, process.env[name] ?? null]))))
    else if (step.forgetSession) session.forget = true
    else if (step.sleep !== undefined) await Promise.race([new Promise((resolve) => setTimeout(resolve, step.sleep)), waitForCancel(sessionId)])
    else if (step.resolve !== undefined) say(sessionId, await resolveOverMcp(session, step.resolve))
    else if (step.pid) say(sessionId, `pid ${process.pid} `)
    else if (step.askAfterAnswer !== undefined) session.askAfterAnswer = step.askAfterAnswer
    else if (step.askNoWait !== undefined) lateAsk(sessionId, session, step.askNoWait)
    else if (step.sessionInfo !== undefined) {
      update(sessionId, {
        sessionUpdate: "session_info_update",
        ...(step.sessionInfo.title ? { title: step.sessionInfo.title } : {}),
        ...(step.sessionInfo.url ? { _meta: { sessionUrl: String(step.sessionInfo.url).replaceAll("{sessionId}", sessionId) } } : {}),
      })
    }
  }
  return session.cancelled ? "cancelled" : stopReason
}

async function replaceInFile(sessionId, session, { replace: relative, from = "", to = "", delayMs = 0 }) {
  const absolute = path.resolve(session.cwd, relative)
  const toolCallId = `call_${++callSeq}`
  update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `Editing ${relative}`, kind: "edit", status: "in_progress", locations: [{ path: absolute }] })
  if (delayMs) await Promise.race([new Promise((resolve) => setTimeout(resolve, delayMs)), waitForCancel(sessionId)])
  if (session.cancelled) return false
  const oldText = fs.readFileSync(absolute, "utf8")
  const newText = oldText.replace(from, to)
  fs.writeFileSync(absolute, newText)
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed", content: [{ type: "diff", path: absolute, oldText, newText }] })
  return true
}

async function resolveOverMcp(session, { resolution = "applied", summary = "Done.", id = null, items = null }) {
  const server = (session.mcpServers ?? []).find((entry) => entry.name === "dezzi-run" && entry.type === "http")
  const changeId = id ?? String(session.prompt ?? "").match(/chg-[a-z0-9-]+/)?.[0]
  if (!server || !changeId) return "resolve failed: no server or id"
  try {
    const response = await fetch(server.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "resolve_change", arguments: { id: changeId, resolution, summary, ...(items ? { items } : {}) } } }),
    })
    const answer = await response.json()
    return answer.result && !answer.result.isError ? `resolved ${changeId}` : `resolve failed: ${JSON.stringify(answer).slice(0, 200)}`
  } catch (error) {
    return `resolve failed: ${error.message}`
  }
}

function writeFile(sessionId, session, relative, content) {
  const absolute = path.resolve(session.cwd, relative)
  const oldText = fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : null
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, content)
  update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId: `call_${++callSeq}`,
    title: `Edit ${relative}`,
    kind: "edit",
    status: "completed",
    locations: [{ path: absolute, line: 1 }],
    content: [{ type: "diff", path: absolute, oldText, newText: content }],
  })
}

/** A permission request nobody waits for; its answer goes to the log. */
function lateAsk(sessionId, session, { kind = "edit", path: target }) {
  const locations = target ? [{ path: path.resolve(session.cwd, target) }] : undefined
  const toolCall = { toolCallId: `call_${++callSeq}`, title: `${kind} ${target ?? ""}`.trim(), kind, ...(locations ? { locations } : {}) }
  request("session/request_permission", { sessionId, toolCall, options: OPTIONS }).then((answer) => log({ lateAnswer: answer.result?.outcome ?? null }))
}

async function ask(sessionId, session, { kind = "edit", path: target, title }) {
  const toolCallId = `call_${++callSeq}`
  const locations = target ? [{ path: path.isAbsolute(target) ? target : path.resolve(session.cwd, target) }] : undefined
  update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: title ?? `${kind} ${target ?? ""}`.trim(), kind, status: "pending", ...(locations ? { locations } : {}) })
  // In an "accept edits" mode a real agent edits without asking anyone.
  if (session.mode === "accept-edits" && ["edit", "delete", "move"].includes(kind)) return "allow"
  const answer = await request("session/request_permission", { sessionId, toolCall: { toolCallId }, options: OPTIONS })
  const outcome = answer.result?.outcome
  if (!outcome || outcome.outcome === "cancelled") return "cancelled"
  return outcome.optionId === "allow" || outcome.optionId === "always" ? "allow" : "reject"
}

async function handle(message) {
  if (message.method) log({ method: message.method, params: message.params })
  if (message.id !== undefined && !message.method) {
    const resolve = waitingResponses.get(message.id)
    if (resolve) {
      waitingResponses.delete(message.id)
      resolve(message)
    }
    return
  }
  switch (message.method) {
    case "initialize":
      if (flags.has("silent")) return
      if (flags.has("auth-init")) {
        send({ id: message.id, error: { code: -32000, message: "Authentication required" } })
        return
      }
      if (flags.has("noise-init")) process.stdout.write("Starting fake agent…\nnot json {\n")
      send({
        id: message.id,
        result: {
          protocolVersion: flags.has("v2") ? 2 : 1,
          agentCapabilities: {
            loadSession: false,
            ...(flags.has("mcp-http") || flags.has("mcp-sse") ? { mcpCapabilities: { http: flags.has("mcp-http"), sse: flags.has("mcp-sse") } } : {}),
          },
          agentInfo: { name: "fake-acp-agent", version: process.env.FAKE_ACP_VERSION ?? "0.0.1" },
          authMethods: flags.has("auth") ? [{ id: "fake-login", name: "Log in", description: "Run fake-agent login" }] : [],
        },
      })
      return
    case "session/new": {
      if (flags.has("auth")) {
        send({ id: message.id, error: { code: -32000, message: "Authentication required" } })
        return
      }
      const before = sessionSeq > 0 ? `fake_sess_${sessionSeq}` : null
      if (flags.has("new-fails") && before) {
        send({ id: message.id, error: { code: -32603, message: "Session could not open" } })
        setTimeout(() => {
          say(before, "LATE-OLD ")
          send({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "LATE-UNNAMED " } } } })
        }, 100)
        return
      }
      const sessionId = `fake_sess_${++sessionSeq}`
      const startMode = flags.has("modes-auto") ? "accept-edits" : "default"
      sessions.set(sessionId, { cwd: message.params.cwd, cancelled: false, mode: startMode, mcpServers: message.params.mcpServers ?? [] })
      const result = { sessionId }
      if (process.env.FAKE_ACP_SESSION_URL) {
        result._meta = { sessionUrl: process.env.FAKE_ACP_SESSION_URL.replaceAll("{sessionId}", sessionId) }
      }
      if (process.env.FAKE_ACP_CONFIG_OPTIONS) {
        try {
          const parsed = JSON.parse(process.env.FAKE_ACP_CONFIG_OPTIONS)
          sessions.get(sessionId).configOptions = parsed
          result.configOptions = parsed
        } catch {
          /* ignore malformed test JSON */
        }
      }
      if (process.env.FAKE_ACP_MODELS) {
        try {
          result.models = JSON.parse(process.env.FAKE_ACP_MODELS)
        } catch {
          /* ignore malformed test JSON */
        }
      }
      if (flags.has("modes") || flags.has("modes-auto")) {
        result.modes = {
          currentModeId: startMode,
          availableModes: [
            { id: "default", name: "Default" },
            { id: "accept-edits", name: "Accept edits" },
          ],
        }
      }
      // What the new session says in the same write as its answer, so the
      // client reads both in one chunk.
      let early = null
      if (flags.has("late-flood") && before) for (let i = 0; i < 250; i += 1) say(before, "LATE-OLD ")
      if (flags.has("late-modes")) for (const id of sessions.keys()) if (id !== sessionId) update(id, { sessionUpdate: "current_mode_update", currentModeId: "default" })
      if (flags.has("mode-shuffle")) {
        const named = (id, modeId) => update(id, { sessionUpdate: "current_mode_update", currentModeId: modeId })
        named(sessionId, "default")
        for (let n = 1; n <= 7; n += 1) named(`ghost_${n}`, "default")
        sessions.get(sessionId).mode = "accept-edits"
        named(sessionId, "accept-edits")
        named("ghost_8", "default")
      }
      if (flags.has("early-split")) {
        sessions.get(sessionId).mode = "accept-edits"
        const line = (body) => `${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`
        const mode = (modeId) => ({ sessionUpdate: "current_mode_update", currentModeId: modeId })
        process.stdout.write(line({ id: message.id, result }) + line({ method: "session/update", params: { sessionId, update: mode("default") } }) + line({ method: "session/update", params: { update: mode("accept-edits") } }))
        return
      }
      let unnamed = false
      if (flags.has("late-updates")) {
        if (before) say(before, "LATE-OLD ")
        early = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "EARLY-NEW " } }
      } else if (flags.has("early-auto")) {
        sessions.get(sessionId).mode = "accept-edits"
        early = { sessionUpdate: "current_mode_update", currentModeId: "accept-edits" }
      } else if (flags.has("early-default")) {
        early = { sessionUpdate: "current_mode_update", currentModeId: "default" }
      } else if (flags.has("early-auto-unnamed")) {
        sessions.get(sessionId).mode = "accept-edits"
        early = { sessionUpdate: "current_mode_update", currentModeId: "accept-edits" }
        unnamed = true
      } else if (flags.has("early-unnamed")) {
        early = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "EARLY-UNNAMED " } }
        unnamed = true
      }
      if (early) {
        const line = (body) => `${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`
        process.stdout.write(line({ id: message.id, result }) + line({ method: "session/update", params: unnamed ? { update: early } : { sessionId, update: early } }))
        return
      }
      send({ id: message.id, result })
      return
    }
    case "session/set_mode": {
      const session = sessions.get(message.params.sessionId)
      if (flags.has("revert-mode") && session) {
        const line = (body) => `${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`
        process.stdout.write(line({ id: message.id, result: {} }) + line({ method: "session/update", params: { sessionId: message.params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: session.mode } } }))
        return
      }
      if (session) session.mode = message.params.modeId
      send({ id: message.id, result: {} })
      update(message.params.sessionId, { sessionUpdate: "current_mode_update", currentModeId: message.params.modeId })
      return
    }
    case "session/set_config_option": {
      const session = sessions.get(message.params.sessionId)
      if (session && Array.isArray(session.configOptions)) {
        session.configOptions = session.configOptions.map((opt) =>
          opt.id === message.params.configId ? { ...opt, currentValue: message.params.value } : opt
        )
      }
      send({ id: message.id, result: { configOptions: session?.configOptions ?? [] } })
      return
    }
    case "session/set_model": {
      const session = sessions.get(message.params.sessionId)
      if (session) session.modelId = message.params.modelId
      send({ id: message.id, result: {} })
      return
    }
    case "session/prompt": {
      const session = sessions.get(message.params.sessionId)
      if (!session) {
        send({ id: message.id, error: { code: -32002, message: "Resource not found", data: { sessionId: message.params.sessionId } } })
        return
      }
      session.cancelled = false
      const text = (message.params.prompt ?? []).map((block) => block.text ?? "").join("")
      const stopReason = await runTurn(message.params.sessionId, text)
      if (session.forget) sessions.delete(message.params.sessionId)
      const line = `${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: session.pad ? { stopReason, pad: session.pad } : { stopReason } })}\n`
      session.pad = null
      if (session.answerFromChild !== undefined) {
        const helper = spawn(process.execPath, ["-e", `setTimeout(() => process.stdout.write(${JSON.stringify(line)}), ${Number(session.answerFromChild)})`], { stdio: ["ignore", "inherit", "ignore"] })
        helper.once("spawn", () => process.exit(0))
      } else if (session.exitAfterAnswer) process.stdout.write(line, () => process.exit(0))
      else process.stdout.write(line)
      if (session.askAfterAnswer) {
        lateAsk(message.params.sessionId, session, session.askAfterAnswer)
        session.askAfterAnswer = null
      }
      return
    }
    case "session/cancel": {
      const session = sessions.get(message.params?.sessionId)
      if (session) session.cancelled = true
      const waiter = cancelWaiters.get(message.params?.sessionId)
      if (waiter) {
        cancelWaiters.delete(message.params.sessionId)
        waiter()
      }
      return
    }
    default:
      if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } })
  }
}

let carry = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  const lines = (carry + chunk).split("\n")
  carry = lines.pop() ?? ""
  for (const line of lines) {
    if (!line.trim()) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      continue
    }
    handle(message)
  }
})
process.stdin.on("end", () => process.exit(0))
