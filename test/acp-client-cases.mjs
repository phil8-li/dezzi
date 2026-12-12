/**
 * The ACP v1 client (runtime/local-agents/acp-client.mjs) against a scripted fake agent on
 * stdio (test/fixtures/fake-acp-agent.mjs). No network, no real agent.
 *
 * The claim: a full turn works and its updates arrive normalized; a permission
 * request reaches the callback and its answer reaches the agent; and every
 * failure (missing binary, exit mid-turn, garbage lines, silence, sign-in,
 * JSON-RPC error) answers a value instead of hanging, and close() leaves no
 * process behind.
 *
 * Usage: node test/acp-client-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { createAcpClient, extractSessionUrl, normalizeConfigOptions, normalizeToolCall, normalizeUpdate, rawPathsOf, safeSessionUrl } from "../runtime/local-agents/acp-client.mjs"

const FAKE = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url))

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack ?? error.message}`)
  }
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-acp-client-")))

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function fake({ mode = "", log, ...options } = {}) {
  const events = []
  const client = createAcpClient({
    command: process.execPath,
    args: [FAKE],
    cwd: tmp,
    env: { ...process.env, FAKE_ACP_MODE: mode, ...(log ? { FAKE_ACP_LOG: log } : {}) },
    onEvent: (event) => events.push(event),
    graceMs: 1_000,
    ...options,
  })
  return { client, events }
}

const steps = (...list) => JSON.stringify({ steps: list })

await check("a full turn: initialize, session/new, prompt, normalized updates", async () => {
  const { client, events } = fake()
  try {
    const init = await client.start()
    assert.equal(init.ok, true, JSON.stringify(init))
    assert.equal(init.agentInfo.name, "fake-acp-agent")
    const session = await client.newSession({ cwd: tmp, mcpServers: [] })
    assert.equal(session.ok, true)
    assert.match(session.sessionId, /^fake_sess_/)
    const turn = await client.prompt(
      session.sessionId,
      steps({ say: "Hello " }, { think: "hmm" }, { say: "there" }, { write: "a.txt", content: "new\n" }, { plan: [{ content: "do it", priority: "high", status: "pending" }] }, { mode: "plan" }, { unknown: true })
    )
    assert.deepEqual(turn, { ok: true, stopReason: "end_turn" })
    assert.equal(fs.readFileSync(path.join(tmp, "a.txt"), "utf8"), "new\n")
    const text = events.filter((e) => e.kind === "message").map((e) => e.text).join("")
    assert.equal(text, "Hello there")
    assert.equal(events.find((e) => e.kind === "thought").text, "hmm")
    const tool = events.find((e) => e.kind === "tool-call").toolCall
    assert.equal(tool.kind, "edit")
    assert.equal(tool.status, "completed")
    assert.deepEqual(tool.locations, [{ path: path.join(tmp, "a.txt"), line: 1 }])
    assert.deepEqual(tool.diffs, [{ path: path.join(tmp, "a.txt"), oldText: null, newText: "new\n" }])
    assert.deepEqual(events.find((e) => e.kind === "plan").entries, [{ content: "do it", priority: "high", status: "pending" }])
    assert.equal(events.find((e) => e.kind === "mode").modeId, "plan")
    const other = events.find((e) => e.kind === "other")
    assert.equal(other.type, "mystery_update")
  } finally {
    await client.close()
  }
})

await check("a plan of 10 000 entries keeps 50, each cut to 500 characters", () => {
  const entries = Array.from({ length: 10_000 }, (_, index) => ({ content: `${index} ${"y".repeat(5_000)}`, priority: "low", status: "pending" }))
  const event = normalizeUpdate({ sessionId: "s", update: { sessionUpdate: "plan", entries } })
  assert.equal(event.kind, "plan")
  assert.equal(event.entries.length, 50)
  assert.ok(event.entries.every((entry) => entry.content.length === 500))
  assert.ok(event.entries[49].content.startsWith("49 "))
  // Review m4: the other two fields are bounded too, and only strings pass.
  const odd = normalizeUpdate({ sessionId: "s", update: { sessionUpdate: "plan", entries: [{ content: "x", priority: "p".repeat(5_000), status: { huge: "z".repeat(5_000) } }] } })
  assert.deepEqual(odd.entries[0], { content: "x", priority: "p".repeat(32), status: null })
})

await check("normalizeUpdate never throws on junk", () => {
  for (const junk of [null, undefined, 5, "x", {}, { update: null }, { update: { sessionUpdate: "tool_call", locations: "nope", content: 7 } }]) {
    const event = normalizeUpdate(junk)
    assert.ok(event && typeof event.kind === "string")
  }
})

await check("a permission request reaches the callback; its answer reaches the agent", async () => {
  const seen = []
  const { client, events } = fake({
    onPermission: (request) => {
      seen.push(request)
      return request.options.find((o) => o.kind === "allow_once").optionId
    },
  })
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    const turn = await client.prompt(sessionId, steps({ askThenWrite: "p.txt", content: "allowed" }))
    assert.equal(turn.ok, true)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].sessionId, sessionId)
    assert.deepEqual(seen[0].options.map((o) => o.optionId), ["allow", "always", "reject"])
    assert.equal(fs.readFileSync(path.join(tmp, "p.txt"), "utf8"), "allowed")
    assert.ok(!events.some((e) => e.kind === "message" && e.text === "rejected"))
  } finally {
    await client.close()
  }
})

await check("a permission asked after the agent answered its prompt is refused and never reaches the callback (security M4)", async () => {
  const log = path.join(tmp, "late-permission.log")
  const seen = []
  const { client } = fake({
    log,
    onPermission: (request) => {
      seen.push(request)
      return request.options.find((o) => o.kind === "allow_once").optionId
    },
  })
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    assert.equal(client.promptOpen?.(sessionId), false)
    const turn = client.prompt(sessionId, steps({ askAfterAnswer: { kind: "execute" } }))
    assert.equal(client.promptOpen?.(sessionId), true, "a prompt in flight is open")
    assert.deepEqual(await turn, { ok: true, stopReason: "end_turn" })
    assert.equal(client.promptOpen?.(sessionId), false)
    const deadline = Date.now() + 10_000
    let answer = null
    while (!answer && Date.now() < deadline) {
      const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []
      answer = lines.find((line) => "lateAnswer" in line)?.lateAnswer ?? null
      if (!answer) await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.deepEqual(answer, { outcome: "cancelled" })
    assert.equal(seen.length, 0, "a permission for a turn that had ended reached the policy")
  } finally {
    await client.close()
  }
})

await check("a permission still being decided when its prompt settles is answered cancelled, not with the late decision (review m3)", async () => {
  const log = path.join(tmp, "settled-permission.log")
  let turn = null
  const seen = []
  const { client } = fake({
    log,
    onPermission: async (request) => {
      seen.push(request)
      // The decision lands only after the agent has answered the prompt.
      await turn
      await new Promise((resolve) => setTimeout(resolve, 20))
      return request.options.find((o) => o.kind === "allow_once").optionId
    },
  })
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    turn = client.prompt(sessionId, steps({ askNoWait: { kind: "execute" } }, { say: "done" }))
    assert.deepEqual(await turn, { ok: true, stopReason: "end_turn" })
    const deadline = Date.now() + 10_000
    let answer = null
    while (!answer && Date.now() < deadline) {
      const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []
      answer = lines.find((line) => "lateAnswer" in line)?.lateAnswer ?? null
      if (!answer) await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.equal(seen.length, 1, "the permission was asked inside the turn, so the policy saw it")
    assert.deepEqual(answer, { outcome: "cancelled" })
  } finally {
    await client.close()
  }
})

await check("an option id that was not offered, or a throw, answers cancelled", async () => {
  let calls = 0
  const { client } = fake({
    onPermission: () => {
      calls += 1
      if (calls === 1) return "made-up"
      throw new Error("boom")
    },
  })
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    assert.deepEqual(await client.prompt(sessionId, steps({ askThenWrite: "q.txt" })), { ok: true, stopReason: "cancelled" })
    assert.deepEqual(await client.prompt(sessionId, steps({ askThenWrite: "q.txt" })), { ok: true, stopReason: "cancelled" })
    assert.equal(fs.existsSync(path.join(tmp, "q.txt")), false)
  } finally {
    await client.close()
  }
})

await check("cancel answers an open permission request cancelled and the turn ends cancelled", async () => {
  let release
  const asked = new Promise((resolve) => (release = resolve))
  const { client } = fake({ onPermission: () => (release(), new Promise(() => {})) })
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    const turn = client.prompt(sessionId, steps({ askThenWrite: "r.txt" }))
    await asked
    client.cancel(sessionId)
    assert.deepEqual(await turn, { ok: true, stopReason: "cancelled" })
  } finally {
    await client.close()
  }
})

await check("a slow turn ends as cancelled after session/cancel", async () => {
  const { client } = fake()
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    const turn = client.prompt(sessionId, steps({ say: "working" }, { waitCancel: true }))
    client.cancel(sessionId)
    assert.deepEqual(await turn, { ok: true, stopReason: "cancelled" })
  } finally {
    await client.close()
  }
})

await check("a request the client does not serve gets method-not-found, not silence", async () => {
  const { client, events } = fake()
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    const turn = await client.prompt(sessionId, steps({ callClient: "fs/read_text_file" }, { callClient: "terminal/create" }))
    assert.equal(turn.ok, true)
    const said = events.filter((e) => e.kind === "message").map((e) => e.text)
    assert.deepEqual(said, ["client said -32601", "client said -32601"])
  } finally {
    await client.close()
  }
})

await check("initialize declares no fs and no terminal capability, protocol 1", async () => {
  const log = path.join(tmp, "init.log")
  const { client } = fake({ log })
  try {
    await client.start()
    const first = JSON.parse(fs.readFileSync(log, "utf8").split("\n")[0])
    assert.equal(first.method, "initialize")
    assert.equal(first.params.protocolVersion, 1)
    assert.deepEqual(first.params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false })
  } finally {
    await client.close()
  }
})

await check("set_mode is sent and answered", async () => {
  const log = path.join(tmp, "mode.log")
  const { client } = fake({ mode: "modes", log })
  try {
    await client.start()
    const session = await client.newSession({ cwd: tmp })
    assert.equal(session.modes.currentModeId, "default")
    assert.deepEqual(session.modes.availableModes.map((m) => m.id), ["default", "accept-edits"])
    assert.deepEqual(await client.setMode(session.sessionId, "accept-edits"), { ok: true })
    assert.ok(fs.readFileSync(log, "utf8").includes('"session/set_mode"'))
  } finally {
    await client.close()
  }
})

await check("a missing binary is a value: missing-binary", async () => {
  const client = createAcpClient({ command: path.join(tmp, "no-such-agent"), args: ["acp"] })
  const init = await client.start()
  assert.equal(init.ok, false)
  assert.equal(init.reason, "missing-binary")
  assert.equal((await client.newSession()).reason, "not-ready")
  await client.close()
})

await check("an exit mid-turn answers exited with the code", async () => {
  const { client } = fake()
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    const turn = await client.prompt(sessionId, steps({ say: "bye" }, { exit: 3 }))
    assert.equal(turn.ok, false)
    assert.equal(turn.reason, "exited")
    assert.equal(turn.code, 3)
    assert.equal(client.alive, false)
    assert.equal((await client.prompt(sessionId, "again")).reason, "exited")
  } finally {
    await client.close()
  }
})

await check("an exit before initialize answers exited", async () => {
  const { client } = fake({ mode: "exit-on-start" })
  const init = await client.start()
  assert.equal(init.ok, false)
  assert.equal(init.reason, "exited")
  assert.equal(init.code, 7)
})

await check("lines that are not JSON are kept aside and do not break the turn", async () => {
  const { client, events } = fake({ mode: "noise-init" })
  try {
    const init = await client.start()
    assert.equal(init.ok, true)
    const { sessionId } = await client.newSession({ cwd: tmp })
    const turn = await client.prompt(sessionId, steps({ noise: "DEBUG something {" }, { say: "still fine" }, { noise: "[1,2" }))
    assert.equal(turn.ok, true)
    assert.equal(events.find((e) => e.kind === "message").text, "still fine")
    assert.match(client.noiseTail(), /not json \{/)
    assert.match(client.noiseTail(), /DEBUG something/)
  } finally {
    await client.close()
  }
})

await check("an agent that never answers times out instead of hanging", async () => {
  const { client } = fake({ mode: "silent", timeouts: { initialize: 400 } })
  try {
    const init = await client.start()
    assert.equal(init.ok, false)
    assert.equal(init.reason, "timeout")
  } finally {
    await client.close()
  }
})

await check("sign-in required is a distinct outcome carrying authMethods", async () => {
  const { client } = fake({ mode: "auth" })
  try {
    const init = await client.start()
    assert.equal(init.ok, true)
    const session = await client.newSession({ cwd: tmp })
    assert.equal(session.ok, false)
    assert.equal(session.reason, "needs-sign-in")
    assert.deepEqual(session.authMethods.map((m) => m.id), ["fake-login"])
  } finally {
    await client.close()
  }
})

await check("a JSON-RPC error is a value: rpc-error with the code", async () => {
  const { client } = fake()
  try {
    await client.start()
    const turn = await client.prompt("no-such-session", "hi")
    assert.equal(turn.ok, false)
    assert.equal(turn.reason, "rpc-error")
    assert.equal(turn.code, -32002)
  } finally {
    await client.close()
  }
})

await check("close() settles a pending turn and leaves no process", async () => {
  const { client } = fake()
  await client.start()
  const { sessionId } = await client.newSession({ cwd: tmp })
  const pid = client.pid
  const turn = client.prompt(sessionId, steps({ waitCancel: true }))
  await client.close()
  assert.equal((await turn).reason, "closed")
  assert.equal(alive(pid), false)
})

await check("close() kills an agent that ignores SIGTERM", async () => {
  const { client } = fake({ mode: "ignore-term", graceMs: 300 })
  await client.start()
  const pid = client.pid
  const exit = await client.close().then(() => client.exited)
  assert.equal(exit.signal, "SIGKILL")
  assert.equal(alive(pid), false)
})

await check("close() also ends a process the agent left running in its group", async () => {
  const { client, events } = fake()
  await client.start()
  const { sessionId } = await client.newSession({ cwd: tmp })
  await client.prompt(sessionId, steps({ spawnChild: true }))
  const helper = Number(events.find((e) => e.kind === "message").text.split(" ")[1])
  assert.ok(alive(helper))
  await client.close()
  const deadline = Date.now() + 10_000
  while (alive(helper) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(alive(helper), false)
})

await check("close({ immediate }) kills at once", async () => {
  const { client } = fake({ mode: "ignore-term" })
  await client.start()
  const pid = client.pid
  client.close({ immediate: true })
  await client.exited
  assert.equal(alive(pid), false)
})

// ── Review findings (wave-1 M1, M2, m3; second review B1, B5, M1, M2, M3, m4) ──

async function untilDead(pid, ms = 10_000) {
  const deadline = Date.now() + ms
  while (alive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
  return !alive(pid)
}

await check("an update carries no empty diffs or locations, and flags what names no path (B1)", () => {
  const textOnly = normalizeToolCall({ toolCallId: "c1", content: [{ type: "content", content: { type: "text", text: "Apply?" } }], locations: [] })
  assert.deepEqual(textOnly, { id: "c1", text: "Apply?" })
  const pathless = normalizeToolCall({ toolCallId: "c2", kind: "edit", locations: [{ uri: "file:///etc/hosts" }, { path: "/p/a.ts" }], content: [{ type: "diff", newText: "x" }] })
  assert.equal(pathless.pathless, true)
  assert.deepEqual(pathless.locations, [{ path: "/p/a.ts" }])
  assert.equal(pathless.diffs, undefined)
  const raw = normalizeToolCall({ toolCallId: "c3", kind: "move", rawInput: { source: "/p/a.ts", destination: "/elsewhere/a.ts", file_path: "/p/b.ts", filePath: "/p/c.ts", old_string: "no" } })
  assert.deepEqual(raw.rawPaths, ["/p/a.ts", "/elsewhere/a.ts", "/p/b.ts", "/p/c.ts"])
  assert.equal(normalizeToolCall({ kind: "execute" }).id, "")
  assert.equal(normalizeToolCall({ toolCallId: { nested: 1 } }).id, "", "an id that is not a string or number is no id")
})

await check("a command's first line is kept from rawInput, trimmed and cut to 200 characters; nothing else is", () => {
  // CloudCode's bash call: title "bash", the words in rawInput (real trace, Nov 26).
  const bash = normalizeToolCall({ toolCallId: "b1", title: "bash", kind: "execute", status: "in_progress", locations: [], rawInput: { command: "  git status --short  \nrm -rf build", description: "Check short git status in project folder" } })
  assert.deepEqual(bash, { id: "b1", title: "bash", kind: "execute", status: "in_progress", command: "git status --short" })
  assert.equal(normalizeToolCall({ toolCallId: "b2", rawInput: { command: "x".repeat(300) } }).command, "x".repeat(200))
  assert.equal(normalizeToolCall({ toolCallId: "b3", rawInput: { command: ["git", "status"] } }).command, undefined, "only a string")
  assert.equal(normalizeToolCall({ toolCallId: "b4", rawInput: { command: "  \n  " } }).command, undefined, "an empty first line is no command")
  assert.equal(normalizeToolCall({ toolCallId: "b5", rawInput: {} }).command, undefined)
})

await check("rawInput paths: more keys, nested arrays and objects, and a walk cut short marks the call pathless (security F6)", () => {
  // The review's own sketch: more than 50 in one array is now cannot tell.
  assert.equal(normalizeToolCall({ toolCallId: "r0", kind: "read", rawInput: { paths: [...Array(51).fill("page.tsx"), ".env"] } }).pathless, true)
  // Past 50, a later key used to be skipped without a word.
  const many = normalizeToolCall({ toolCallId: "r1", kind: "read", rawInput: { paths: Array(51).fill("page.tsx"), file_path: ".env" } })
  assert.equal(many.pathless, true, "a cut walk is pathless")
  const keys = normalizeToolCall({ toolCallId: "r2", kind: "edit", rawInput: { file: ".env", files: ["a.ts"], filename: "b.ts", dir: "src", directory: "lib", cwd: "/tmp", targetFile: "c.ts", outDir: "dist", profile: "not a path" } })
  assert.deepEqual(keys.rawPaths, [".env", "a.ts", "b.ts", "src", "lib", "/tmp", "c.ts", "dist"])
  assert.equal(keys.pathless, undefined)
  const nested = normalizeToolCall({ toolCallId: "r3", kind: "edit", rawInput: { edits: [{ path: "page.tsx", old: "a" }, { path: ".env" }], meta: { more: { file_path: "../x" } } } })
  assert.deepEqual(nested.rawPaths, ["page.tsx", ".env", "../x"])
  assert.equal(rawPathsOf({ a: { b: { c: { path: "deep.ts" } } } }).overflow, false, "depth 4 is read")
  assert.equal(normalizeToolCall({ toolCallId: "r4", rawInput: { a: { b: { c: { d: { path: ".env" } } } } } }).pathless, true, "deeper is cannot tell")
  assert.equal(rawPathsOf({ list: Array.from({ length: 2_000 }, (_, i) => i) }).overflow, true, "a huge input is cannot tell")
  assert.deepEqual(rawPathsOf(null), { paths: [], overflow: false })
})

await check("a call is settled once the agent's output ends, not at its exit (wave-1 M1)", async () => {
  // The agent exits first; what it started still holds its stdout and writes
  // the answer a moment later. Settling at `exit` would lose it.
  const { client } = fake()
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    assert.deepEqual(await client.prompt(sessionId, steps({ answerFromChild: 150 })), { ok: true, stopReason: "end_turn" })
    assert.equal(client.alive, false)
  } finally {
    await client.close()
  }
  const second = fake()
  try {
    await second.client.start()
    const { sessionId } = await second.client.newSession({ cwd: tmp })
    assert.deepEqual(await second.client.prompt(sessionId, steps({ chunks: 200 }, { exitAfterAnswer: true })), { ok: true, stopReason: "end_turn" })
  } finally {
    await second.client.close()
  }
})

await check("close() after the agent exited on its own still ends what it left in its group (M2)", async () => {
  const { client, events } = fake()
  await client.start()
  const { sessionId } = await client.newSession({ cwd: tmp })
  const turn = await client.prompt(sessionId, steps({ spawnChild: true }, { exit: 3 }))
  assert.equal(turn.reason, "exited")
  const helper = Number(events.find((e) => e.kind === "message").text.split(" ")[1])
  try {
    assert.ok(alive(helper), "the helper outlived the agent")
    await client.close()
    assert.ok(await untilDead(helper), "the helper survived close()")
  } finally {
    if (alive(helper)) process.kill(helper, "SIGKILL")
  }
})

await check("close() answers a pending call only once the agent is gone (B5)", async () => {
  const { client } = fake({ mode: "ignore-term", graceMs: 600 })
  await client.start()
  const { sessionId } = await client.newSession({ cwd: tmp })
  const pid = client.pid
  let aliveWhenSettled = null
  const turn = client.prompt(sessionId, steps({ waitCancel: true })).then((answer) => {
    aliveWhenSettled = alive(pid)
    return answer
  })
  const closing = client.close()
  assert.equal(client.alive, false, "not usable once closing")
  assert.equal(client.running, true, "but still running while it ignores SIGTERM")
  assert.equal(client.state, "closing")
  assert.equal((await turn).reason, "closed")
  assert.equal(aliveWhenSettled, false, "the call answered while the agent was still alive")
  await closing
  assert.equal(client.state, "exited")
})

await check("close() and exited settle on a client that never started (M3)", async () => {
  const { client } = fake()
  const outcome = await Promise.race([client.close().then(() => "closed"), new Promise((resolve) => setTimeout(() => resolve("hung"), 2_000))])
  assert.equal(outcome, "closed")
  assert.deepEqual(await client.exited, { code: null, signal: null })
  assert.equal(client.state, "exited")
  assert.equal((await client.start()).ok, false)
})

await check("an agent that closes its output answers pending calls and is ended (M3)", async () => {
  const { client } = fake({ graceMs: 300 })
  await client.start()
  const { sessionId } = await client.newSession({ cwd: tmp })
  const pid = client.pid
  const turn = await Promise.race([client.prompt(sessionId, steps({ closeStdout: true })), new Promise((resolve) => setTimeout(() => resolve("hung"), 8_000))])
  assert.notEqual(turn, "hung")
  assert.equal(turn.reason, "exited")
  assert.match(turn.message, /closed its output/)
  assert.ok(await untilDead(pid), "the agent was left running")
  await client.close()
})

await check("an initialize that fails ends in exited with the child closed (M3)", async () => {
  for (const [mode, reason] of [["v2", "protocol"], ["silent", "timeout"]]) {
    const { client } = fake({ mode, timeouts: { initialize: 400 }, graceMs: 300 })
    const init = await client.start()
    assert.equal(init.reason, reason)
    assert.equal(client.state, "exited", mode)
    assert.equal(client.alive, false)
    assert.equal(alive(client.pid), false, `${mode}: the child is still running`)
    assert.equal((await client.newSession()).reason, "not-ready")
  }
})

await check("a stdout line over the cap is dropped, not held; an answer that size fails its call (M1, m3)", async () => {
  const { client, events } = fake({ maxLineChars: 1_000 })
  try {
    await client.start()
    const { sessionId } = await client.newSession({ cwd: tmp })
    const turn = await client.prompt(sessionId, steps({ bigLine: 50_000 }, { say: "after" }))
    assert.equal(turn.ok, true)
    assert.equal(events.find((e) => e.kind === "message").text, "after")
    assert.match(client.noiseTail(), /over 1000 characters was dropped/)
    const big = await client.prompt(sessionId, steps({ padAnswer: 5_000 }))
    assert.equal(big.ok, false)
    assert.equal(big.reason, "rpc-error")
    assert.match(big.message, /too large/)
    assert.equal((await client.prompt(sessionId, "still here")).ok, true, "the connection survives")
  } finally {
    await client.close()
  }
})

await check("null options do not throw", async () => {
  const { client } = fake()
  try {
    await client.start()
    const session = await client.newSession(null)
    assert.equal(session.ok, true)
    assert.equal((await client.prompt(session.sessionId, "x", null)).ok, true)
  } finally {
    await client.close()
  }
})

await check("session URLs are extracted from ACP metadata and session_info_update, rejecting unsafe schemes", async () => {
  assert.equal(safeSessionUrl("http://localhost:4096/abc/session/s1"), "http://localhost:4096/abc/session/s1")
  assert.equal(safeSessionUrl("https://app.example.com/chat/s1"), "https://app.example.com/chat/s1")
  assert.equal(safeSessionUrl("codex://threads/thr_1"), "codex://threads/thr_1")
  assert.equal(safeSessionUrl("claude://resume?session=s1&cwd=%2Ftmp"), "claude://resume?session=s1&cwd=%2Ftmp")
  assert.equal(safeSessionUrl("http://evil.example.com/chat/s1"), null, "non-loopback http is refused")
  assert.equal(safeSessionUrl("javascript:alert(1)"), null)
  assert.equal(safeSessionUrl("file:///etc/passwd"), null)
  assert.equal(safeSessionUrl("data:text/html,hi"), null)
  assert.equal(safeSessionUrl("mytool://chat/s1"), null, "unknown scheme needs explicit opt-in")
  assert.equal(safeSessionUrl("mytool://chat/s1", { allowCustomSchemes: true }), "mytool://chat/s1")
  assert.equal(safeSessionUrl("javascript:alert(1)", { allowCustomSchemes: true }), null)

  assert.equal(extractSessionUrl({ _meta: { nested: { chatUrl: "https://chat.example.com/s1" } } }), "https://chat.example.com/s1")
  assert.equal(extractSessionUrl({ _meta: { sessionUrl: "javascript:alert(1)" } }), null)

  const infoUpdate = normalizeUpdate({ sessionId: "s1", update: { sessionUpdate: "session_info_update", _meta: { sessionUrl: "http://localhost:4096/dir/session/s1" }, title: "Fix" } })
  assert.deepEqual(infoUpdate, { kind: "session-info", sessionId: "s1", sessionUrl: "http://localhost:4096/dir/session/s1", title: "Fix" })

  const { client, events } = fake({ env: { FAKE_ACP_SESSION_URL: "http://localhost:4096/demo/session/{sessionId}" } })
  try {
    await client.start()
    const session = await client.newSession({ cwd: tmp })
    assert.equal(session.ok, true)
    assert.equal(session.sessionUrl, `http://localhost:4096/demo/session/${session.sessionId}`)
  } finally {
    await client.close()
  }

  const delayed = fake()
  try {
    await delayed.client.start()
    const session = await delayed.client.newSession({ cwd: tmp })
    assert.equal(session.sessionUrl, null)
    const turn = await delayed.client.prompt(session.sessionId, steps({ sessionInfo: { url: "https://chat.example.com/s/{sessionId}" } }))
    assert.equal(turn.ok, true)
    assert.equal(delayed.events.find((e) => e.kind === "session-info")?.sessionUrl, `https://chat.example.com/s/${session.sessionId}`)
  } finally {
    await delayed.client.close()
  }
})

await check("ACP configOptions normalize flat, grouped, boolean and legacy models, and setConfigOption updates them", async () => {
  const normalized = normalizeConfigOptions(
    [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "p/m1",
        options: [
          { group: "fast", name: "Fast", options: [{ value: "p/m1", name: "M1" }, { value: "p/m2", name: "M2" }] },
        ],
      },
      { id: "thought_level", name: "Effort", category: "thought_level", type: "select", currentValue: "medium", options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
      { id: "web_search", name: "Web search", type: "boolean", currentValue: true },
    ],
    null
  )
  assert.equal(normalized.length, 3)
  assert.equal(normalized[0].options[0].group, "Fast")
  assert.equal(normalized[2].type, "boolean")
  assert.equal(normalized[2].currentValue, true)

  const fromLegacy = normalizeConfigOptions(null, { currentModelId: "m-a", availableModels: [{ modelId: "m-a", name: "Model A" }, { modelId: "m-b", name: "Model B" }] })
  assert.equal(fromLegacy.length, 1)
  assert.equal(fromLegacy[0].id, "model")
  assert.equal(fromLegacy[0].legacyModel, true)
  assert.equal(fromLegacy[0].options.length, 2)

  const update = normalizeUpdate({
    sessionId: "s1",
    update: { sessionUpdate: "config_option_update", configOptions: [{ id: "thought_level", name: "Effort", type: "select", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] }] },
  })
  assert.equal(update.kind, "config-options")
  assert.equal(update.configOptions[0].currentValue, "high")

  const rawOptions = [
    { id: "model", name: "Model", category: "model", type: "select", currentValue: "a/m1", options: [{ value: "a/m1", name: "M1" }, { value: "a/m2", name: "M2" }] },
    { id: "thought_level", name: "Effort", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
  ]
  const { client } = fake({ env: { FAKE_ACP_CONFIG_OPTIONS: JSON.stringify(rawOptions) } })
  try {
    await client.start()
    const session = await client.newSession({ cwd: tmp })
    assert.equal(session.configOptions.length, 2)
    const set = await client.setConfigOption(session.sessionId, "thought_level", "high")
    assert.equal(set.ok, true)
    assert.equal(set.configOptions.find((opt) => opt.id === "thought_level").currentValue, "high")
  } finally {
    await client.close()
  }
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
