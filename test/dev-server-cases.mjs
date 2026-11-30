/**
 * The host's dev script, started by runtime/dev-server.mjs, gets no
 * DesignLayer token and no parent agent session's secrets.
 *
 * A start-screen editor carries the hub token (`DESIGNLAYER_MCP_TOKEN`) and the
 * chooser URL in its environment; every plugin and dependency of the app the
 * dev script runs reads `process.env`, so a leaked token let an untrusted
 * prototype start an agent run anywhere (security review, finding 3).
 *
 * Usage: node test/dev-server-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

import { spawn } from "node:child_process"

import { ensureAppRunning, groupLeader, stopOrphanDevServer } from "../runtime/dev-server.mjs"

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

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

await check("the dev script's environment has no DESIGNLAYER_*, CLAUDECODE or parent CloudCode session secrets (security F3)", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-dev-server-")))
  const out = path.join(tmp, "env.json")
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "fixture", private: true, scripts: { dev: "node dev.mjs" } }))
  // Writes what it sees and exits before listening: the launch then fails,
  // which is fine, because the file is the evidence.
  fs.writeFileSync(path.join(tmp, "dev.mjs"), `import fs from "node:fs"\nfs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.keys(process.env)))\n`)
  const planted = {
    DESIGNLAYER_MCP_TOKEN: "test-token",
    DESIGNLAYER_CHOOSER_URL: "http://127.0.0.1:1/",
    CLAUDECODE: "1",
    CLOUDCODE_SERVER_PASSWORD: "secret",
    CLOUDCODE_SESSION: "ses_test",
  }
  const saved = Object.fromEntries(Object.keys(planted).map((key) => [key, process.env[key]]))
  Object.assign(process.env, planted, { DL_TEST_KEEP: "kept" })
  try {
    const port = await freePort()
    await assert.rejects(ensureAppRunning({ projectRoot: tmp, port, host: "127.0.0.1", script: "dev", timeoutMs: 20_000, maxWaitMs: 30_000, log: () => {} }), /before anything answered/)
    const keys = JSON.parse(fs.readFileSync(out, "utf8"))
    assert.deepEqual(keys.filter((key) => key in planted), [], "no DesignLayer or parent-session key reaches the dev script")
    assert.ok(keys.includes("DL_TEST_KEEP"), "the rest of the environment is kept")
    assert.ok(keys.includes("PORT") && keys.includes("HOST"))
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    delete process.env.DL_TEST_KEEP
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

await check("a dev server it starts is recorded as { pgid, script, startedAt }; one it attaches to records none (4.3)", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-dev-record-")))
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "fixture", private: true, scripts: { dev: "node dev.mjs" } }))
  fs.writeFileSync(path.join(tmp, "dev.mjs"), `import http from "node:http"\nhttp.createServer((q, r) => r.end("ok")).listen(Number(process.env.PORT), "127.0.0.1")\nconsole.log("listening")\n`)
  const port = await freePort()
  const before = Date.now()
  const app = await ensureAppRunning({ projectRoot: tmp, port, host: "127.0.0.1", script: "dev", timeoutMs: 20_000, maxWaitMs: 30_000, log: () => {} })
  try {
    assert.equal(app.started, true)
    assert.equal(app.devServer.pgid, app.child.pid)
    assert.equal(app.devServer.script, "dev")
    assert.ok(app.devServer.startedAt >= before && app.devServer.startedAt <= Date.now())
    assert.equal(groupLeader(app.child.pid)?.pgid, app.child.pid, "npm leads a group of its own")
    const attached = await ensureAppRunning({ projectRoot: tmp, port, host: "127.0.0.1", script: "dev", log: () => {} })
    assert.equal(attached.started, false)
    assert.equal(attached.devServer, null)
  } finally {
    app.stop()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

await check("an orphan record is stopped only while its group leader started when the record says (4.3)", async () => {
  const signals = []
  const kill = (pid, signal) => signals.push([pid, signal])
  const at = 1_800_000_000_000
  const leader = (startedAt, pgid = 4242) => () => ({ pgid, startedAt })
  assert.equal(stopOrphanDevServer({ pgid: 4242, startedAt: at }, { inspect: leader(at + 900), kill }), true)
  assert.deepEqual(signals, [[-4242, "SIGTERM"]], "the whole group, not one process")
  assert.equal(stopOrphanDevServer({ pgid: 4242, startedAt: at }, { inspect: leader(at + 60_000), kill }), false, "a reused pid")
  assert.equal(stopOrphanDevServer({ pgid: 4242, startedAt: at }, { inspect: leader(at, 1), kill }), false, "no longer leads the group")
  assert.equal(stopOrphanDevServer({ pgid: 4242, startedAt: at }, { inspect: () => null, kill }), false, "gone")
  for (const record of [{ pgid: 1, startedAt: at }, { pgid: process.pid, startedAt: at }, { pgid: "4242", startedAt: at }, { pgid: 4242 }, null]) {
    assert.equal(stopOrphanDevServer(record, { inspect: leader(at), kill }), false, JSON.stringify(record))
  }
  assert.equal(signals.length, 1)
  // And for real, against a group this case started.
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" })
  const startedAt = Date.now()
  try {
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(stopOrphanDevServer({ pgid: child.pid, startedAt: startedAt - 3_600_000 }), false)
    assert.equal(stopOrphanDevServer({ pgid: child.pid, startedAt }), true)
    await new Promise((resolve) => child.once("exit", resolve))
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      /* stopped above */
    }
  }
})

await check("an orphaned group that ignores SIGTERM gets SIGKILL after the grace; one that left gets nothing more (review m1)", async () => {
  const signals = []
  let alive = true
  const at = 1_800_000_000_000
  const inspect = () => (alive ? { pgid: 4343, startedAt: at } : null)
  assert.equal(stopOrphanDevServer({ pgid: 4343, startedAt: at }, { inspect, kill: (pid, signal) => signals.push([pid, signal]), graceMs: 20 }), true)
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.deepEqual(signals, [[-4343, "SIGTERM"], [-4343, "SIGKILL"]])
  signals.length = 0
  assert.equal(stopOrphanDevServer({ pgid: 4343, startedAt: at }, { inspect, kill: (pid, signal) => { signals.push([pid, signal]); alive = false }, graceMs: 20 }), true)
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.deepEqual(signals, [[-4343, "SIGTERM"]], "a group gone after SIGTERM was signalled again")
  // And for real: a group this case started that ignores SIGTERM.
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" })
  const startedAt = Date.now()
  try {
    await new Promise((resolve) => setTimeout(resolve, 300))
    const exited = new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal)))
    assert.equal(stopOrphanDevServer({ pgid: child.pid, startedAt }, { graceMs: 300 }), true)
    assert.equal(await exited, "SIGKILL")
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      /* stopped above */
    }
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
