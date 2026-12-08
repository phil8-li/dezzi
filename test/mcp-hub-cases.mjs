/**
 * "Stay on between apps": the start screen serving MCP while editors come and go.
 *
 * The claim: with the setting on, the MCP port never closes when an editor
 * stops, and moving the endpoint between an editor and the start screen does
 * not fail an agent's call, end its session or drop a change it was sent.
 * Some clients drop a server's tools after one failed call, so each of those
 * is the difference between an agent that keeps working and one that has to
 * be restarted.
 *
 * Everything runs in this process over real loopback sockets: a start screen
 * with its hub, an editor-side control, and an agent speaking JSON-RPC.
 *
 * Usage: node test/mcp-hub-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"

import { createMcpHub } from "../runtime/mcp-hub.mjs"
import { createStartScreen } from "../runtime/start-screen.mjs"
import { handoffQueue } from "../server/handoff.mjs"
import { createMcpControl } from "../server/mcp-control.mjs"

let passed = 0
let failed = 0

/*
 * A deadline on every case and on the whole file. Each case waits on sockets
 * and timers, and one that never settles (a review saw a run sit for minutes
 * at "One owner when the first bind fails" in a copy outside git; it did not
 * recur here) must fail by name, not hold the runner with no output.
 */
const CASE_DEADLINE_MS = Number(process.env.DEZZI_CASE_DEADLINE_MS) || 60_000
let current = "(before the first case)"
setTimeout(() => {
  console.log(`  FAIL the suite passed its 10 minute deadline during: ${current}`)
  process.exit(1)
}, 10 * 60_000).unref()

async function check(name, fn) {
  current = name
  let timer = null
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`did not settle within ${CASE_DEADLINE_MS / 1000} s`)), CASE_DEADLINE_MS)
      }),
    ])
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  } finally {
    clearTimeout(timer)
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

/**
 * One JSON-RPC call on a fresh connection, the way an agent's next call after a
 * move would reach whichever process holds the port by then.
 */
function rpc(port, body, session = null) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/mcp",
        method: "POST",
        agent: false,
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "content-length": Buffer.byteLength(payload),
          ...(session ? { "mcp-session-id": session } : {}),
        },
      },
      (response) => {
        let text = ""
        response.on("data", (chunk) => (text += chunk))
        response.on("end", () =>
          resolve({ status: response.statusCode, session: response.headers["mcp-session-id"], body: text ? JSON.parse(text) : null })
        )
      }
    )
    request.on("error", reject)
    request.end(payload)
  })
}

const tool = async (port, session, name, args = {}) => {
  const response = await rpc(port, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, session)
  assert.equal(response.status, 200, `${name} answered ${response.status}`)
  return JSON.parse(response.body.result.content[0].text)
}

const portIsOpen = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1")
    socket.once("connect", () => (socket.destroy(), resolve(true)))
    socket.once("error", () => resolve(false))
  })

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "de-mcp-hub-"))
// A Start on this screen remembers its prototype and its ports under HOME
// (runtime/prototypes.mjs, runtime/editor-ports.mjs): keep that out of the
// real state folder.
process.env.HOME = fs.realpathSync(dir)
const file = path.join(dir, "mcp.json")
const MCP_PORT = await freePort()

let screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, mcp: { file, port: MCP_PORT } })
const hubGet = (token = screen.mcpToken) =>
  fetch(new URL("api/mcp", screen.url), { headers: token ? { "x-dezzi-token": token } : {} })

let control = createMcpControl({ port: MCP_PORT, hubUrl: screen.url, token: screen.mcpToken })

console.log("\nOff by default")

await check("with the setting off, the start screen serves no MCP", async () => {
  const status = await (await hubGet()).json()
  assert.equal(status.hosting, false)
  assert.equal(await portIsOpen(MCP_PORT), false, "something answered on the MCP port before anyone asked")
})

await check("its MCP routes answer only an editor it started", async () => {
  assert.equal((await hubGet(null)).status, 403)
  assert.equal((await hubGet("not-the-token")).status, 403)
  assert.equal((await hubGet()).status, 200)
})

await check("an editor serves MCP itself, and is told it can stay on between apps", async () => {
  const state = await control.boot()
  assert.equal(state.mode, "local")
  const status = await control.status()
  assert.equal(status.url, `http://127.0.0.1:${MCP_PORT}/mcp`)
  assert.equal(status.stay, false)
  assert.equal(status.canStay, true, "the switch would be hidden for an editor that can use it")
})

console.log("\nMoving the endpoint")

let session = null

await check("turning it on ends a parked wait as a timeout, and the session keeps working", async () => {
  const init = await rpc(MCP_PORT, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agent", version: "1" } },
  })
  session = init.session
  assert.ok(session)
  const parked = tool(MCP_PORT, session, "wait_for_change", { timeoutSeconds: 30 })
  await new Promise((resolve) => setTimeout(resolve, 100))

  await control.setStay(true)

  const answer = await parked
  assert.equal(answer.timeout, true, "the parked call failed instead of timing out")
  const status = await (await hubGet()).json()
  assert.equal(status.hosting, true, "the start screen did not take the port")
  assert.equal(control.mode, "hub")
  // The id the editor issued, now answered by the start screen.
  const listed = await tool(MCP_PORT, session, "list_changes")
  assert.equal(listed.count, 0)
})

await check("while on, a send lands in the start screen's queue and the panel reads it there", async () => {
  const sent = await control.deliver({ origin: "prompts", prompt: "1 note from Dezzi", brief: "### a.tsx" })
  assert.ok(sent.changeId, "the send was not recorded")
  assert.equal(sent.outcome, "queued", "an endpoint that listens was reported as going nowhere")
  const status = await control.status()
  assert.equal(status.stay, true)
  assert.equal(status.pending, 1)
  assert.equal(status.url, `http://127.0.0.1:${MCP_PORT}/mcp`)
  const listed = await tool(MCP_PORT, session, "list_changes")
  assert.equal(listed.changes[0].id, sent.changeId)
})

await check("turning it off brings the endpoint back with the waiting change, under the same id", async () => {
  const [waiting] = (await tool(MCP_PORT, session, "list_changes")).changes
  await control.setStay(false)
  assert.equal(control.mode, "local")
  assert.equal((await (await hubGet()).json()).hosting, false)
  const listed = await tool(MCP_PORT, session, "list_changes")
  assert.equal(listed.changes[0]?.id, waiting.id, "the change did not come back with the endpoint")
  const resolved = await tool(MCP_PORT, session, "resolve_change", { id: waiting.id })
  assert.equal(resolved.ok, true, "the agent could not resolve the change by the id it was handed")
})

await check("a chat's change keeps its state while the endpoint moves to the start screen and back", async () => {
  const queue = handoffQueue()
  const registered = await control.register({ origin: "chat", prompt: "1 note", brief: "### 1. Card\n### 2. Heading" })
  assert.match(registered.changeId ?? "", /^chg-/, "a chat's send got no id while this editor serves MCP")
  const id = registered.changeId
  assert.equal((await control.changes([id]))[0].state, "working")
  assert.equal((await control.status()).pending, 0, "the panel counted the chat's change as waiting for an agent")

  await control.setStay(true)
  assert.equal(queue.get(id), null, "the change stayed behind in the editor")
  const there = await control.changes([id, "chg-zzz"])
  assert.deepEqual(there.map((change) => change.state), ["working", "unknown"], "the change did not move with the endpoint")
  const waited = await tool(MCP_PORT, session, "wait_for_change", { timeoutSeconds: 1 })
  assert.equal(waited.timeout, true, "the start screen handed the chat's change to a waiting agent")
  const resolved = await tool(MCP_PORT, session, "resolve_change", {
    id,
    summary: "Raised the card padding.",
    items: [{ number: 2, resolution: "rejected", note: "No token matches." }],
  })
  assert.equal(resolved.ok, true, "the chat's agent could not resolve after the move")
  const done = (await control.changes([id]))[0]
  assert.equal(done.state, "done")
  assert.equal(done.summary, "Raised the card padding.")
  assert.deepEqual(done.results, [{ item: 2, resolution: "rejected", note: "No token matches." }])

  await control.setStay(false)
  const back = (await control.changes([id]))[0]
  assert.equal(back.state, "done", "a settled change the page had not seen yet was dropped by the move back")
  assert.deepEqual(back.results, done.results)
})

await check("the start screen's state routes answer only an editor it started, and refuse bad ids", async () => {
  await control.setStay(true)
  try {
    const ask = (route, init = {}, token = screen.mcpToken) =>
      fetch(new URL(route, screen.url), {
        ...init,
        headers: { "content-type": "application/json", ...(token ? { "x-dezzi-token": token } : {}) },
      })
    assert.equal((await ask("api/mcp/changes?ids=chg-1", {}, null)).status, 403)
    assert.equal((await ask("api/mcp/register", { method: "POST", body: "{}" }, "not-the-token")).status, 403)
    assert.equal((await ask("api/mcp/changes?ids=nope")).status, 400)
    const ok = await ask("api/mcp/changes?ids=chg-zzz")
    assert.equal(ok.status, 200)
    assert.equal((await ok.json()).changes[0].state, "unknown")
    const made = await (await ask("api/mcp/register", { method: "POST", body: JSON.stringify({ prompt: "chat" }) })).json()
    assert.match(made.id, /^chg-/)
    assert.equal((await (await hubGet()).json()).pending, 0, "a registered change counted as pending at the start screen")
  } finally {
    await control.setStay(false)
  }
})

console.log("\nThe setting")

await check("the setting is saved, and a new start screen serves from boot", async () => {
  await control.setStay(true)
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).stayBetweenApps, true)
  // The editor goes away; the port must not.
  assert.equal(await portIsOpen(MCP_PORT), true)
  screen.close()
  await new Promise((resolve) => setTimeout(resolve, 200))
  screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, mcp: { file, port: MCP_PORT } })
  assert.equal((await (await hubGet()).json()).hosting, true, "the saved setting was not honoured at boot")
  const fresh = createMcpControl({ port: MCP_PORT, hubUrl: screen.url, token: screen.mcpToken })
  assert.equal((await fresh.boot()).mode, "hub", "a new editor bound a port the start screen already serves")
  await fresh.setStay(false)
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).stayBetweenApps, false)
  await fresh.close()
})

await check("with another program on the port, turning it on fails with a reason and changes nothing", async () => {
  const squatter = net.createServer().listen(MCP_PORT, "127.0.0.1")
  await new Promise((resolve) => squatter.once("listening", resolve))
  try {
    const stuck = createMcpControl({ port: MCP_PORT, hubUrl: screen.url, token: screen.mcpToken })
    assert.equal((await stuck.boot()).mode, "off")
    await assert.rejects(stuck.setStay(true), /Another program is using port/)
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).stayBetweenApps, false, "a failed switch was saved")
  } finally {
    await new Promise((resolve) => squatter.close(resolve))
  }
})

await check("an editor with no start screen behind it is not offered the switch", async () => {
  const alone = createMcpControl({ port: null })
  assert.equal((await alone.status()).canStay, false)
  await assert.rejects(alone.setStay(true), /wasn’t started from the start screen/)
})

screen.close()

/*
 * Several editors at once, one per app. Only one process can hold the MCP port,
 * so with each editor serving its own, every send but the first editor's went
 * nowhere. The hub here sits behind the same three routes the start screen
 * mounts for it, so the editors reach it exactly as they do in the app.
 */
console.log("\nMany editors, one endpoint")

async function hubScreen(options) {
  const hub = createMcpHub({ isLocalRequest: () => true, log: () => {}, ...options })
  const routes = {
    "GET /api/mcp": async () => hub.status(),
    "POST /api/mcp/push": async (body) => hub.push(body ?? {}),
    "POST /api/mcp/stay": async (body) => hub.stay(body?.on === true, Array.isArray(body?.pending) ? body.pending : []),
    "POST /api/mcp/register": async (body) => hub.register(body ?? {}),
    "GET /api/mcp/changes": async (_body, url) => hub.changes(url.searchParams.get("ids")),
  }
  const listener = http.createServer(async (req, res) => {
    let text = ""
    for await (const chunk of req) text += chunk
    const url = new URL(req.url, "http://127.0.0.1")
    const route = routes[`${req.method} ${url.pathname}`]
    const reply = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(payload))
    }
    if (!route || req.headers["x-dezzi-token"] !== hub.token) return reply(403, { error: "no" })
    try {
      reply(200, await route(text ? JSON.parse(text) : null, url))
    } catch (error) {
      reply(error.statusCode ?? 500, { error: error.message })
    }
  })
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve))
  return {
    hub,
    url: `http://127.0.0.1:${listener.address().port}/`,
    async close() {
      await hub.close()
      listener.closeAllConnections()
      await new Promise((resolve) => listener.close(resolve))
    },
  }
}

const MANY_PORT = await freePort()
const manyFile = path.join(dir, "many.json")
const many = await hubScreen({ port: MANY_PORT, file: manyFile })
const editorFor = () => createMcpControl({ port: MANY_PORT, hubUrl: many.url, token: many.hub.token })
const shop = editorFor()
const docs = editorFor()
let manySession = null

await check("the first editor makes the start screen serve MCP, with the setting off", async () => {
  assert.equal(many.hub.status().hosting, false, "it served MCP before any editor existed")
  await many.hub.editorsChanged(1)
  const status = many.hub.status()
  assert.equal(status.hosting, true)
  assert.equal(status.shared, true)
  assert.equal(fs.existsSync(manyFile), false, "hosting for editors saved the setting")
})

await check("two editors both relay to it, and neither binds the port", async () => {
  assert.equal((await shop.boot()).mode, "hub")
  await many.hub.editorsChanged(2)
  assert.equal((await docs.boot()).mode, "hub", "a second editor tried to serve the port itself")
  const status = await docs.status()
  assert.equal(status.url, `http://127.0.0.1:${MANY_PORT}/mcp`)
  assert.equal(status.shared, true)
  assert.equal(status.stay, true, "the switch would show off while MCP is shared")
})

await check("a send from each editor reaches the one agent, each naming its project", async () => {
  const init = await rpc(MANY_PORT, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agent", version: "1" } },
  })
  manySession = init.session
  const fromShop = await shop.deliver({ origin: "prompts", prompt: "1 note", projectRoot: "/work/shop", app: "shop" })
  const fromDocs = await docs.deliver({ origin: "prompts", prompt: "1 note", projectRoot: "/work/docs", app: "docs" })
  assert.ok(fromShop.changeId && fromDocs.changeId, "a send was dropped")
  assert.notEqual(fromDocs.outcome, "undelivered", "the second editor's send was reported as going nowhere")
  const listed = await tool(MANY_PORT, manySession, "list_changes")
  assert.deepEqual(
    listed.changes.map((change) => [change.app, change.projectRoot]),
    [["shop", "/work/shop"], ["docs", "/work/docs"]]
  )
})

await check("turning the switch off from one editor is refused, and MCP stays shared", async () => {
  await assert.rejects(docs.setStay(false), /shares this MCP address, so it stays on/)
  assert.equal(docs.mode, "hub")
  assert.equal(many.hub.status().hosting, true)
  assert.equal(await portIsOpen(MANY_PORT), true)
  assert.equal(fs.existsSync(manyFile), false, "a refused switch was saved")
})

await check("after the last editor stops, the endpoint stays up with its changes", async () => {
  await many.hub.editorsChanged(0)
  const status = many.hub.status()
  assert.equal(status.hosting, true, "the port closed with changes still waiting")
  assert.equal(status.shared, false)
  assert.equal(status.pending, 2)
  assert.equal((await tool(MANY_PORT, manySession, "list_changes")).count, 2)
})

await many.close()

await check("an editor that boots while the start screen is binding waits for it", async () => {
  const racePort = await freePort()
  const race = await hubScreen({ port: racePort, file: manyFile })
  // An editor from before is still letting the port go.
  const leaving = net.createServer().listen(racePort, "127.0.0.1")
  await new Promise((resolve) => leaving.once("listening", resolve))
  try {
    const hosting = race.hub.editorsChanged(1)
    assert.equal(race.hub.status().starting, true)
    setTimeout(() => leaving.close(), 300)
    const early = createMcpControl({ port: racePort, hubUrl: race.url, token: race.hub.token })
    assert.equal((await early.boot()).mode, "hub", "the editor raced the start screen for the port")
    await hosting
    assert.equal(race.hub.status().hosting, true)
  } finally {
    await race.close()
  }
})

/*
 * The hub tried the port only when the editor count changed. A first bind
 * that lost to a briefly busy port sent editor 1 to serve the port itself, and
 * editor 2's count change then failed against editor 1: editor 2 ended off,
 * its sends reaching no agent. One process must own the endpoint.
 */
console.log("\nOne owner when the first bind fails")

await check("a supervised editor never binds the port, and reports the start screen's reason", async () => {
  const busyPort = await freePort()
  const busy = await hubScreen({ port: busyPort, file: manyFile })
  const squatter = net.createServer().listen(busyPort, "127.0.0.1")
  await new Promise((resolve) => squatter.once("listening", resolve))
  try {
    await busy.hub.editorsChanged(1)
    assert.equal(busy.hub.status().hosting, false)
    const first = createMcpControl({ port: busyPort, hubUrl: busy.url, token: busy.hub.token })
    const state = await first.boot()
    assert.equal(state.mode, "off", "the editor took the port the start screen owns")
    assert.match(state.error, new RegExp(`Another program is using port ${busyPort}`))
    const status = await first.status()
    assert.equal(status.url, null)
    assert.equal(status.listening, false)
    assert.match(status.reason, /Another program is using port/)
    const sent = await first.deliver({ origin: "prompts", prompt: "1 note" })
    assert.equal(sent.outcome, "undelivered", "a send was promised to an agent nobody serves")
    assert.equal(sent.changeId, null)
  } finally {
    await new Promise((resolve) => squatter.close(resolve))
    await busy.close()
  }
})

await check("once the port frees, a status read makes the start screen host and both editors relay", async () => {
  const busyPort = await freePort()
  const busy = await hubScreen({ port: busyPort, file: manyFile })
  const squatter = net.createServer().listen(busyPort, "127.0.0.1")
  await new Promise((resolve) => squatter.once("listening", resolve))
  try {
    await busy.hub.editorsChanged(1)
    const first = createMcpControl({ port: busyPort, hubUrl: busy.url, token: busy.hub.token })
    assert.equal((await first.boot()).mode, "off")
    await new Promise((resolve) => squatter.close(resolve))

    const status = await first.status()
    assert.equal(first.mode, "hub", "the editor did not switch to relaying once the start screen hosted")
    assert.equal(status.url, `http://127.0.0.1:${busyPort}/mcp`)
    assert.equal(busy.hub.status().hosting, true)

    await busy.hub.editorsChanged(2)
    const second = createMcpControl({ port: busyPort, hubUrl: busy.url, token: busy.hub.token })
    assert.equal((await second.boot()).mode, "hub", "the second editor ended off")
    const fromFirst = await first.deliver({ origin: "prompts", prompt: "1 note", app: "shop" })
    const fromSecond = await second.deliver({ origin: "prompts", prompt: "1 note", app: "docs" })
    assert.ok(fromFirst.changeId && fromSecond.changeId, "a send was dropped")
    assert.equal(busy.hub.status().pending, 2)
  } finally {
    if (squatter.listening) await new Promise((resolve) => squatter.close(resolve))
    await busy.close()
  }
})

await check("a send alone is enough to rejoin the start screen", async () => {
  const busyPort = await freePort()
  const busy = await hubScreen({ port: busyPort, file: manyFile })
  const squatter = net.createServer().listen(busyPort, "127.0.0.1")
  await new Promise((resolve) => squatter.once("listening", resolve))
  try {
    await busy.hub.editorsChanged(1)
    const first = createMcpControl({ port: busyPort, hubUrl: busy.url, token: busy.hub.token })
    assert.equal((await first.boot()).mode, "off")
    await new Promise((resolve) => squatter.close(resolve))
    const sent = await first.deliver({ origin: "prompts", prompt: "1 note" })
    assert.ok(sent.changeId, "the send after the port freed went nowhere")
    assert.equal(first.mode, "hub")
    assert.equal(busy.hub.status().pending, 1)
  } finally {
    if (squatter.listening) await new Promise((resolve) => squatter.close(resolve))
    await busy.close()
  }
})

await check("the start screen retries only while editors run", async () => {
  const idlePort = await freePort()
  const idle = await hubScreen({ port: idlePort, file: manyFile })
  try {
    const status = idle.hub.status()
    assert.equal(status.starting, false, "a status read with no editors tried the port")
    assert.equal(status.hosting, false)
    assert.equal(await portIsOpen(idlePort), false)
  } finally {
    await idle.close()
  }
})

await check("an editor with no start screen still serves the port itself", async () => {
  const alonePort = await freePort()
  const alone = createMcpControl({ port: alonePort })
  try {
    assert.equal((await alone.boot()).mode, "local")
    assert.equal((await alone.status()).url, `http://127.0.0.1:${alonePort}/mcp`)
  } finally {
    await alone.close()
  }
})

/*
 * The placement is one machine with one writer, and every event waits its
 * turn on one chain. Before, `setStay` awaited the move in flight once and
 * then started its own, so a third click ran beside the second; a stale "off"
 * made the start screen let go while this editor served locally, and the
 * changes it handed back were dropped.
 */
console.log("\nOne move at a time")

/** A start screen that hosts nothing itself and records each /stay it is asked. */
async function recordingScreen() {
  const calls = []
  let inFlight = 0
  let maxInFlight = 0
  const listener = http.createServer(async (req, res) => {
    let text = ""
    for await (const chunk of req) text += chunk
    const reply = (payload) => {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(payload))
    }
    if (req.url === "/api/mcp") return reply({ hosting: false, starting: false, shared: false })
    const body = JSON.parse(text || "{}")
    calls.push(body.on)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 150))
    inFlight -= 1
    reply(body.on ? { hosting: true } : { handed: [] })
  })
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve))
  return {
    url: `http://127.0.0.1:${listener.address().port}/`,
    calls,
    get maxInFlight() {
      return maxInFlight
    },
    close: () => new Promise((resolve) => (listener.closeAllConnections(), listener.close(resolve))),
  }
}

await check("three switch clicks from two tabs run one after another", async () => {
  const fake = await recordingScreen()
  const movePort = await freePort()
  const tabs = createMcpControl({ port: movePort, hubUrl: fake.url, token: "t" })
  try {
    assert.equal((await tabs.boot()).mode, "local")
    const results = await Promise.allSettled([tabs.setStay(true), tabs.setStay(false), tabs.setStay(false)])
    assert.deepEqual(results.map((result) => result.status), ["fulfilled", "fulfilled", "fulfilled"])
    assert.equal(fake.maxInFlight, 1, "two moves asked the start screen at once")
    // The third click found the endpoint already here and asked nothing.
    assert.deepEqual(fake.calls, [true, false])
    assert.equal(tabs.placement, "local")
    assert.equal(await portIsOpen(movePort), true)
  } finally {
    await tabs.close()
    await fake.close()
  }
})

await check("an off while this editor serves locally does not ask the start screen to let go", async () => {
  const fake = await recordingScreen()
  const herePort = await freePort()
  const here = createMcpControl({ port: herePort, hubUrl: fake.url, token: "t" })
  try {
    await here.boot()
    await here.setStay(false)
    assert.deepEqual(fake.calls, [], "the start screen was told to let go of a port it did not hold")
    assert.equal(here.placement, "local")
  } finally {
    await here.close()
    await fake.close()
  }
})

await check("a send queued before boot reaches the start screen, under the same id", async () => {
  const bootPort = await freePort()
  const early = await hubScreen({ port: bootPort, file: path.join(dir, "early.json") })
  handoffQueue().clear()
  try {
    await early.hub.editorsChanged(1)
    const late = createMcpControl({ port: bootPort, hubUrl: early.url, token: early.hub.token })
    // The routes are live before the launcher boots MCP.
    const sent = await late.deliver({ origin: "prompts", prompt: "1 note", app: "shop" })
    assert.ok(sent.changeId)
    assert.equal((await late.boot()).mode, "hub")
    assert.equal(early.hub.status().pending, 1, "the change sent during boot stayed where no endpoint serves it")
    const init = await rpc(bootPort, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agent", version: "1" } },
    })
    const listed = await tool(bootPort, init.session, "list_changes")
    assert.equal(listed.changes[0]?.id, sent.changeId, "the change lost the id the browser was given")
    assert.equal(handoffQueue().pending().length, 0, "the change was left behind as well as forwarded")
  } finally {
    handoffQueue().clear()
    await early.close()
  }
})

await check("closing an editor that serves MCP answers a parked wait before the port closes", async () => {
  const exitPort = await freePort()
  const exiting = createMcpControl({ port: exitPort })
  assert.equal((await exiting.boot()).mode, "local")
  const parked = tool(exitPort, null, "wait_for_change", { timeoutSeconds: 30 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  const start = Date.now()
  await exiting.close()
  const answer = await parked
  assert.ok(Date.now() - start < 2000, "close held the exit for the whole wait")
  assert.equal(answer.timeout, true, "the parked call was cut instead of answered")
  assert.equal(answer.reason, "endpoint_closing")
  assert.equal(await portIsOpen(exitPort), false)
  assert.equal(exiting.mode, "off")
})

/*
 * `letGo` found no server while a bind was in flight, returned, and the bind
 * then finished: the port stayed served though the setting, the editors and
 * the screen itself all said off.
 */
console.log("\nA bind in flight cannot outlive an off")

await check("closing the start screen during a bind leaves the port closed", async () => {
  const racePort = await freePort()
  const closing = await hubScreen({ port: racePort, file: path.join(dir, "closing.json") })
  const leaving = net.createServer().listen(racePort, "127.0.0.1")
  await new Promise((resolve) => leaving.once("listening", resolve))
  const hosting = closing.hub.editorsChanged(1)
  assert.equal(closing.hub.status().starting, true)
  await closing.close()
  await new Promise((resolve) => leaving.close(resolve))
  await hosting
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(await portIsOpen(racePort), false, "the bind finished after close and served the port")
  assert.equal(closing.hub.hosting, false)
})

await check("turning the setting off during a bind leaves the port closed", async () => {
  const racePort = await freePort()
  const offFile = path.join(dir, "off.json")
  const screenOff = await hubScreen({ port: racePort, file: offFile })
  const leaving = net.createServer().listen(racePort, "127.0.0.1")
  await new Promise((resolve) => leaving.once("listening", resolve))
  try {
    const on = screenOff.hub.stay(true).catch((error) => error)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await screenOff.hub.stay(false)
    await new Promise((resolve) => leaving.close(resolve))
    const outcome = await on
    assert.ok(outcome instanceof Error, "the switch on reported success after it was turned off")
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await portIsOpen(racePort), false, "the setting says off and the port is served")
    assert.equal(JSON.parse(fs.readFileSync(offFile, "utf8")).stayBetweenApps, false)
  } finally {
    if (leaving.listening) await new Promise((resolve) => leaving.close(resolve))
    await screenOff.close()
  }
})

/*
 * The page polls the state of what it sent, and a chat's send registers a
 * change, in every placement. Neither may fail a page, nor register a change
 * nobody can resolve.
 */
console.log("\nChange states in every placement")

await check("relayed: a chat's change registers at the start screen, and its states are read there", async () => {
  const relayPort = await freePort()
  const relay = await hubScreen({ port: relayPort, file: path.join(dir, "relay.json") })
  try {
    await relay.hub.editorsChanged(1)
    const editor = createMcpControl({ port: relayPort, hubUrl: relay.url, token: relay.hub.token })
    assert.equal((await editor.boot()).mode, "hub")
    const { changeId } = await editor.register({ origin: "chat", prompt: "1 note", brief: "### 1. a" })
    assert.match(changeId ?? "", /^chg-/)
    assert.equal(handoffQueue().get(changeId), null, "the change was registered in the editor, where no agent resolves it")
    assert.equal(relay.hub.status().pending, 0)
    const sent = await editor.deliver({ origin: "prompts", prompt: "1 note" })
    const states = await editor.changes([sent.changeId, changeId, "chg-zzz"])
    assert.deepEqual(states.map((change) => change.state), ["sent", "working", "unknown"])
    const init = await rpc(relayPort, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "a", version: "1" } } })
    await tool(relayPort, init.session, "resolve_change", { id: changeId, resolution: "rejected", summary: "That token is shared." })
    const [after] = await editor.changes([changeId])
    assert.equal(after.state, "rejected")
    assert.equal(after.summary, "That token is shared.")
  } finally {
    await relay.close()
  }
})

await check("relayed: an editor names its project folder when it reads states from the start screen (security F9)", async () => {
  const asked = []
  const fake = http.createServer((req, res) => {
    asked.push(req.url)
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify(req.url === "/api/mcp" ? { hosting: true, port: 1 } : { changes: [] }))
  })
  await new Promise((resolve) => fake.listen(0, "127.0.0.1", resolve))
  try {
    const hubUrl = `http://127.0.0.1:${fake.address().port}/`
    const editor = createMcpControl({ port: null, hubUrl, token: "t", projectRoot: "/work/shop web" })
    assert.equal((await editor.boot()).mode, "hub")
    await editor.changes(["chg-a1"])
    assert.ok(asked.includes(`/api/mcp/changes?ids=chg-a1&root=${encodeURIComponent("/work/shop web")}`), JSON.stringify(asked))
    const older = createMcpControl({ port: null, hubUrl, token: "t" })
    await older.boot()
    await older.changes(["chg-a2"])
    assert.ok(asked.includes("/api/mcp/changes?ids=chg-a2"), "an editor that names no folder reads unscoped")
  } finally {
    await new Promise((resolve) => fake.close(resolve))
  }
})

await check("relayed, start screen gone: every id is unknown and away, at once, and a chat's send gets no id", async () => {
  const gonePort = await freePort()
  const gone = await hubScreen({ port: gonePort, file: path.join(dir, "gone.json") })
  await gone.hub.editorsChanged(1)
  const editor = createMcpControl({ port: gonePort, hubUrl: gone.url, token: gone.hub.token })
  assert.equal((await editor.boot()).mode, "hub")
  const { changeId } = await editor.register({ origin: "chat", prompt: "1 note" })
  assert.ok(changeId)
  await gone.close()
  const start = Date.now()
  const states = await editor.changes([changeId])
  // Away, not forgotten: the start screen may still hold the id, so the page
  // keeps its last state and asks again later instead of giving up.
  assert.deepEqual(states, [{ id: changeId, state: "unknown", summary: null, resolvedAt: null, deliveredAt: null, results: null, items: null, outside: null, away: true }])
  assert.ok(Date.now() - start < 2500, "a state read held the chain for the whole hub timeout")
  assert.deepEqual(await editor.register({ origin: "chat", prompt: "again" }), { changeId: null })
})

await check("awaiting the start screen: every id is unknown and a chat's send gets no id", async () => {
  const busyPort = await freePort()
  const busy = await hubScreen({ port: busyPort, file: path.join(dir, "await.json") })
  const squatter = net.createServer().listen(busyPort, "127.0.0.1")
  await new Promise((resolve) => squatter.once("listening", resolve))
  try {
    await busy.hub.editorsChanged(1)
    const editor = createMcpControl({ port: busyPort, hubUrl: busy.url, token: busy.hub.token })
    await editor.boot()
    assert.equal(editor.placement, "awaitingHub")
    assert.deepEqual(await editor.register({ origin: "chat", prompt: "1 note" }), { changeId: null })
    assert.equal(handoffQueue().list("taken").length, 0, "a change nobody can resolve was registered here")
    const [state] = await editor.changes(["chg-1-abc"])
    assert.equal(state.state, "unknown")
    assert.equal(state.away, true, "a move in progress is away, not forgotten")
    // Once the port frees, the next registration rejoins and lands at the start screen.
    await new Promise((resolve) => squatter.close(resolve))
    const later = await editor.register({ origin: "chat", prompt: "1 note" })
    assert.equal(editor.placement, "relayed")
    assert.equal((await editor.changes([later.changeId]))[0].state, "working")
  } finally {
    if (squatter.listening) await new Promise((resolve) => squatter.close(resolve))
    await busy.close()
  }
})

await check("off: every id is unknown and a chat's send gets no id, even for a change this process holds", async () => {
  handoffQueue().clear()
  const held = handoffQueue().push({ prompt: "sent while off" })
  const off = createMcpControl({ port: null })
  assert.equal((await off.boot()).mode, "off")
  assert.equal(off.placement, "off")
  assert.deepEqual(await off.register({ origin: "chat", prompt: "1 note" }), { changeId: null })
  const [offState] = await off.changes([held.id])
  assert.equal(offState.state, "unknown")
  assert.equal(offState.away, true, "off is away, not forgotten")
  handoffQueue().clear()
})

await check("local and booting: the states come from this process's queue", async () => {
  handoffQueue().clear()
  const localPort = await freePort()
  const local = createMcpControl({ port: localPort })
  try {
    // Booting: no endpoint listens yet, so a chat's send gets no id.
    assert.deepEqual(await local.register({ origin: "chat", prompt: "1 note" }), { changeId: null })
    const early = handoffQueue().push({ prompt: "before boot" })
    assert.equal((await local.changes([early.id]))[0].state, "sent")
    assert.equal((await local.boot()).mode, "local")
    const { changeId } = await local.register({ origin: "chat", prompt: "1 note" })
    assert.equal((await local.changes([changeId]))[0].state, "working")
  } finally {
    await local.close()
    handoffQueue().clear()
  }
})

console.log("\nChores through the start screen's endpoint")

await check("apps lists, archives and restores with the start screen's own operations through its endpoint", async () => {
  const { rememberPrototype } = await import("../runtime/prototypes.mjs")
  const chorePort = await freePort()
  // Its own scan, so the list holds only what this case remembers.
  const choreScreen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, mcp: { file: path.join(dir, "chores.json"), port: chorePort }, scan: async () => [] })
  const project = fs.realpathSync(fs.mkdtempSync(path.join(dir, "chore-app-")))
  try {
    const on = await fetch(new URL("api/mcp/stay", choreScreen.url), {
      method: "POST",
      headers: { "content-type": "application/json", "x-dezzi-token": choreScreen.mcpToken },
      body: JSON.stringify({ on: true }),
    })
    assert.equal(on.status, 200)
    const record = rememberPrototype({ projectRoot: project, appPort: 3991, usedAt: Date.now() })
    const listed = await rpc(chorePort, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "apps", arguments: { action: "list" } } })
    assert.equal(listed.body.result.isError, undefined, listed.body.result.content[0].text)
    const row = listed.body.result.structuredContent.apps.find((app) => app.key === record.key)
    assert.deepEqual(row, { key: record.key, name: path.basename(project), port: 3991, projectRoot: project, state: "recent" })
    const archived = await rpc(chorePort, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "apps", arguments: { action: "archive", key: record.key } } })
    assert.deepEqual(archived.body.result.structuredContent, { ok: true, name: path.basename(project), stopped: false })
    const after = await rpc(chorePort, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "apps", arguments: { action: "list" } } })
    assert.equal(after.body.result.structuredContent.apps.find((app) => app.key === record.key).state, "archived", "the archive did not reach the start screen's list")
    const restored = await rpc(chorePort, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "apps", arguments: { action: "restore", key: record.key } } })
    assert.equal(restored.body.result.structuredContent.ok, true)
    const setCmd = await rpc(chorePort, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "apps", arguments: { action: "commands", key: record.key, commands: { startServer: "pnpm dev --port 3991", archiveBranch: "git worktree remove ." } } },
    })
    assert.equal(setCmd.body.result.isError, undefined, setCmd.body.result.content[0].text)
    assert.deepEqual(setCmd.body.result.structuredContent.commands, {
      startServer: "pnpm dev --port 3991",
      archiveBranch: "git worktree remove .",
      renameApp: null,
    })
    const withCmds = await rpc(chorePort, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "apps", arguments: { action: "list" } } })
    assert.deepEqual(withCmds.body.result.structuredContent.apps.find((app) => app.key === record.key).commands, {
      startServer: "pnpm dev --port 3991",
      archiveBranch: "git worktree remove .",
      renameApp: null,
    })
    const unknown = await tool(chorePort, null, "apps", { action: "archive", key: "/nowhere|1" })
    assert.equal(unknown.code, "unknown_app")
    assert.match(unknown.error, /not on the list any more/)
  } finally {
    choreScreen.close()
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})

await check("an editor serving MCP itself refuses the chores, and names the start screen", async () => {
  const ownPort = await freePort()
  const own = createMcpControl({ port: ownPort })
  try {
    assert.equal((await own.boot()).mode, "local")
    for (const action of ["list", "archive", "restore"]) {
      const refused = await tool(ownPort, null, "apps", { action, key: "/work/a|3000" })
      assert.equal(refused.code, "no_start_screen", `apps ${action} ran in an editor`)
      assert.equal(refused.next, "Ask the designer to open Dezzi's start screen.")
    }
  } finally {
    await own.close()
  }
})

console.log("\nAgent runs the hub holds")

await check("changes() carries run beside a change a run owns, and close() kills the hub's agents at once", async () => {
  const { execFileSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const fake = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url))
  // A run keeps its checkpoint under HOME; this one stays out of the real state folder.
  const realHome = process.env.HOME
  process.env.HOME = fs.mkdtempSync(path.join(dir, "home-"))
  const project = fs.realpathSync(fs.mkdtempSync(path.join(dir, "project-")))
  const other = fs.realpathSync(fs.mkdtempSync(path.join(dir, "project-")))
  execFileSync("git", ["init", "-q"], { cwd: project })
  fs.writeFileSync(path.join(project, "page.tsx"), "x\n")
  const hub = createMcpHub({
    port: await freePort(),
    file: path.join(dir, "agents-mcp.json"),
    isLocalRequest: () => true,
    log: () => {},
    projectRoots: () => [project, other],
    agents: [{ id: "cloudcode", name: "CloudCode", command: process.execPath, args: [fake] }],
    agentEnv: { ...process.env, FAKE_ACP_MODE: "ignore-term", FAKE_ACP_SCRIPT: JSON.stringify({ steps: [{ pid: true }, { waitCancel: true }] }) },
  })
  const [status, started] = await hub.agentRoute("start", { projectRoot: project, agentId: "cloudcode", change: { prompt: "p", brief: "b" } })
  assert.equal(status, 200)
  assert.equal(started.ok, true, started.message)
  const queued = hub.changes(started.changeId)
  assert.equal(queued.changes[0].state, "working")
  assert.equal(queued.changes[0].run.id, started.runId)
  // Scoped to the asking editor's project (security F9).
  assert.equal(hub.changes(started.changeId, project).changes[0].run.id, started.runId)
  const elsewhere = hub.changes(started.changeId, other).changes[0]
  assert.equal(elsewhere.state, "unknown", "another project's editor does not see the change")
  assert.equal(elsewhere.run ?? null, null, "nor its run")
  assert.throws(() => hub.changes(started.changeId, path.join(dir, "nobody")), (error) => error.statusCode === 403)
  let pid = null
  const deadline = Date.now() + 15_000
  while (!pid && Date.now() < deadline) {
    const [, log] = await hub.agentRoute("run", { id: started.runId, root: project })
    pid = Number(log.run?.text.match(/pid (\d+)/)?.[1]) || null
    if (!pid) await new Promise((resolve) => setTimeout(resolve, 30))
  }
  assert.ok(pid, "the agent said its pid")
  const [missing] = await hub.agentRoute("nope", {})
  assert.equal(missing, 404)
  hub.close()
  const gone = Date.now() + 5_000
  const alive = () => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  while (alive() && Date.now() < gone) await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(alive(), false, "an agent that ignores SIGTERM is killed by close() at once")
  await new Promise((resolve) => setTimeout(resolve, 300))
  process.env.HOME = realHome
})

console.log("\nEditor tokens (O3, O4)")

await check("an editor's token is bound to its folder: another folder is refused with 403, its own is acted on, and the screen's token reaches both", async () => {
  const mine = fs.realpathSync(fs.mkdtempSync(path.join(dir, "mine-")))
  const theirs = fs.realpathSync(fs.mkdtempSync(path.join(dir, "theirs-")))
  const hub = createMcpHub({ port: await freePort(), file: path.join(dir, "bound", "mcp.json"), isLocalRequest: () => true, log: () => {}, projectRoots: () => [mine, theirs] })
  try {
    const token = hub.mintEditorToken(mine)
    const scope = hub.resolveToken(token)
    assert.deepEqual(scope, { root: mine })
    assert.equal(hub.resolveToken("0".repeat(48)), null, "a token nobody minted")
    assert.deepEqual(hub.resolveToken(hub.token), { root: null }, "the screen's own token")
    const [refused, body] = await hub.agentRoute("start", { projectRoot: theirs, agentId: "x", change: {} }, scope)
    assert.equal(refused, 403)
    assert.match(body.error, /another project folder/)
    assert.throws(() => hub.changes("chg-1", theirs, scope), (error) => error.statusCode === 403)
    assert.equal(hub.changes("chg-1", null, scope).changes[0].state, "unknown", "no root named: its own folder")
    assert.equal(hub.changes("chg-1", theirs, hub.resolveToken(hub.token)).changes[0].state, "unknown")
    // Spelled another way, the same folder is still its own.
    const [, run] = await hub.agentRoute("run", { id: "run_x", root: `${mine}${path.sep}` }, scope)
    assert.equal(run.error, "No run with that id is known here.")
  } finally {
    await hub.close()
  }
})

await check("the editor tokens are kept 0600 in the state folder, a restarted hub accepts them, and one whose editor left the registry is dropped", async () => {
  const keep = path.join(dir, "kept")
  const root = fs.realpathSync(fs.mkdtempSync(path.join(dir, "kept-root-")))
  let roots = [root]
  let clock = 1_000_000
  const open = () => createMcpHub({ port: 1, file: path.join(keep, "mcp.json"), isLocalRequest: () => true, log: () => {}, projectRoots: () => roots, now: () => clock })
  const first = open()
  const token = first.mintEditorToken(root)
  const file = path.join(keep, "hub-tokens.json")
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(fs.readFileSync(file, "utf8").includes(first.token), false, "the screen's own token never goes to disk")
  await first.close()
  clock += 10 * 60_000
  const second = open()
  assert.notEqual(second.token, first.token, "the screen's own token is new each time")
  assert.deepEqual(second.resolveToken(token), { root }, "the restarted hub refused the token its editor was started with")
  await second.close()
  roots = []
  const third = open()
  assert.equal(third.resolveToken(token), null, "the editor left the registry, and its token stayed")
  assert.equal(fs.readFileSync(file, "utf8").includes(token), false)
  await third.close()
  // A file anybody else could read is not trusted.
  roots = [root]
  const fourth = open()
  const loose = fourth.mintEditorToken(root)
  await fourth.close()
  fs.chmodSync(file, 0o644)
  const fifth = open()
  assert.equal(fifth.resolveToken(loose), null, "a token from a file others can read was honoured")
  await fifth.close()
})

await check("a token minted for an editor the screen started goes when that editor ends; one still booting is kept", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(dir, "ends-")))
  let clock = 5_000_000
  const hub = createMcpHub({ port: 1, file: path.join(dir, "ends", "mcp.json"), isLocalRequest: () => true, log: () => {}, projectRoots: () => [], now: () => clock })
  try {
    const started = hub.mintEditorToken(root, { editor: "7" })
    const joined = hub.mintEditorToken(root)
    clock += 60_000
    assert.deepEqual(hub.resolveToken(joined), { root }, "a token for an editor still booting was dropped")
    clock += 10 * 60_000
    assert.deepEqual(hub.resolveToken(started), { root }, "the screen still runs editor 7")
    assert.equal(hub.resolveToken(joined), null, "a joined editor that never published kept its token")
    hub.forgetEditorTokens("7")
    assert.equal(hub.resolveToken(started), null)
  } finally {
    await hub.close()
  }
})

await check("through the start screen: Start mints a token bound to that folder, and the editor's exit drops it", async () => {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(dir, "start-")))
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "start-fixture", scripts: { dev: "vite" }, dependencies: { react: "19.0.0" } }))
  const tokens = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, deskNames: () => ({}), mcp: { file: path.join(dir, "screen-tokens", "mcp.json"), port: await freePort() } })
  try {
    const answer = await (await fetch(new URL("api/start", tokens.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "http://127.0.0.1:5999/", projectRoot: project }) })).json()
    assert.equal(answer.ok, true, JSON.stringify(answer))
    const choice = await tokens.nextChoice()
    const token = tokens.editorToken(choice)
    assert.notEqual(token, tokens.mcpToken, "the editor got the screen's own token")
    const ask = (route, init = {}) => fetch(new URL(route, tokens.url), { ...init, headers: { "content-type": "application/json", "x-dezzi-token": token } })
    assert.equal((await ask("api/mcp")).status, 200)
    assert.equal((await ask(`api/mcp/changes?ids=chg-1&root=${encodeURIComponent(dir)}`)).status, 403)
    tokens.reportStopped("gone", choice.id)
    assert.equal((await ask("api/mcp")).status, 403, "the token outlived its editor")
  } finally {
    tokens.close()
  }
})

await check("a kept token file is read through one handle, a link to one is refused, and only its newest 256 entries count (review m3)", async () => {
  const keep = path.join(dir, "capped")
  const root = fs.realpathSync(fs.mkdtempSync(path.join(dir, "capped-root-")))
  fs.mkdirSync(keep, { recursive: true })
  const tokens = Array.from({ length: 300 }, (_, index) => index.toString(16).padStart(48, "0"))
  const real = path.join(dir, "capped-real.json")
  fs.writeFileSync(real, JSON.stringify({ editors: tokens.map((token) => ({ token, root, mintedAt: Date.now() })) }), { mode: 0o600 })
  fs.symlinkSync(real, path.join(keep, "hub-tokens.json"))
  const open = () => createMcpHub({ port: 1, file: path.join(keep, "mcp.json"), isLocalRequest: () => true, log: () => {}, projectRoots: () => [root] })
  const linked = open()
  assert.equal(linked.resolveToken(tokens[299]), null, "a token from a linked file was honoured")
  await linked.close()
  fs.unlinkSync(path.join(keep, "hub-tokens.json"))
  fs.copyFileSync(real, path.join(keep, "hub-tokens.json"))
  fs.chmodSync(path.join(keep, "hub-tokens.json"), 0o600)
  const capped = open()
  assert.deepEqual(capped.resolveToken(tokens[299]), { root })
  assert.equal(capped.resolveToken(tokens[0]), null, "an entry past the newest 256 was honoured")
  await capped.close()
})

await check("a run started through a link to the token's folder runs in that folder, though the link is re-pointed at another project before the run starts (review M1)", async () => {
  const { execFileSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const fake = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url))
  const realHome = process.env.HOME
  process.env.HOME = fs.mkdtempSync(path.join(dir, "home-"))
  const mine = fs.realpathSync(fs.mkdtempSync(path.join(dir, "swap-mine-")))
  const theirs = fs.realpathSync(fs.mkdtempSync(path.join(dir, "swap-theirs-")))
  for (const folder of [mine, theirs]) {
    execFileSync("git", ["init", "-q"], { cwd: folder })
    fs.writeFileSync(path.join(folder, "page.tsx"), "x\n")
  }
  const link = path.join(dir, "swap-link")
  fs.symlinkSync(mine, link)
  const hub = createMcpHub({
    port: await freePort(),
    file: path.join(dir, "swap", "mcp.json"),
    isLocalRequest: () => true,
    log: () => {},
    projectRoots: () => [mine, theirs],
    agents: [{ id: "cloudcode", name: "CloudCode", command: process.execPath, args: [fake] }],
    agentEnv: { ...process.env, FAKE_ACP_MODE: "ignore-term", FAKE_ACP_SCRIPT: JSON.stringify({ steps: [{ pid: true }, { waitCancel: true }] }) },
  })
  try {
    const scope = hub.resolveToken(hub.mintEditorToken(mine))
    // The checks run before the route's first wait; the link moves right after them.
    const starting = hub.agentRoute("start", { projectRoot: link, agentId: "cloudcode", change: { prompt: "p", brief: "b", projectRoot: link } }, scope)
    fs.unlinkSync(link)
    fs.symlinkSync(theirs, link)
    const [status, started] = await starting
    assert.equal(status, 200, JSON.stringify(started))
    const [found] = await hub.agentRoute("run", { id: started.runId }, scope)
    assert.equal(found, 200, "the run went to the folder the link pointed at later")
    assert.equal(hub.agentService.runLog(started.runId, theirs), null, "a run in the other project")
    assert.equal(hub.changes(started.changeId, theirs).changes[0].state, "unknown")
  } finally {
    await hub.close()
    await new Promise((resolve) => setTimeout(resolve, 300))
    process.env.HOME = realHome
  }
})

await check("a start screen started again under an editor it did not start (no setting saved) serves MCP for that editor's sends (review M3)", async () => {
  const keep = path.join(dir, "rebind")
  const root = fs.realpathSync(fs.mkdtempSync(path.join(dir, "rebind-root-")))
  const port = await freePort()
  const open = () => createMcpHub({ port, file: path.join(keep, "mcp.json"), isLocalRequest: () => true, log: () => {}, projectRoots: () => [root] })
  const first = open()
  await first.editorsChanged(1)
  assert.equal(first.hosting, true)
  const token = first.mintEditorToken(root, { editor: "1" })
  await first.close()
  assert.equal(fs.existsSync(path.join(keep, "mcp.json")), false, "the case needs no saved setting")
  const second = open()
  try {
    await second.boot()
    assert.equal(second.hosting, true, "the restarted screen did not serve the kept editor")
    const sent = second.push({ prompt: "p", brief: "b" }, second.resolveToken(token))
    assert.match(sent.id, /^chg-/)
    assert.equal(second.status(second.resolveToken(token)).pending, 1)
  } finally {
    await second.close()
  }
})

await check("an editor's token never follows its folder's path to another project: replaced by a link, or by another folder (security B2)", async () => {
  const { fileURLToPath } = await import("node:url")
  const { execFileSync } = await import("node:child_process")
  const fake = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url))
  const realHome = process.env.HOME
  process.env.HOME = fs.mkdtempSync(path.join(dir, "home-"))
  const base = fs.realpathSync(fs.mkdtempSync(path.join(dir, "pivot-")))
  const mine = path.join(base, "mine")
  const theirs = path.join(base, "theirs")
  for (const folder of [mine, theirs]) {
    fs.mkdirSync(folder)
    execFileSync("git", ["init", "-q"], { cwd: folder })
    fs.writeFileSync(path.join(folder, "page.tsx"), "x\n")
  }
  const hub = createMcpHub({
    port: await freePort(),
    file: path.join(dir, "pivot-state", "mcp.json"),
    isLocalRequest: () => true,
    log: () => {},
    // The registry names mine by its path, as a live editor's entry does.
    projectRoots: () => [mine, theirs],
    agents: [{ id: "cloudcode", name: "CloudCode", command: process.execPath, args: [fake] }],
    agentEnv: { ...process.env, FAKE_ACP_SCRIPT: JSON.stringify({ steps: [{ waitCancel: true }] }) },
  })
  try {
    const scopeA = hub.resolveToken(hub.mintEditorToken(mine))
    const [status, started] = await hub.agentRoute("start", { projectRoot: theirs, agentId: "cloudcode", change: { prompt: "p", brief: "b" } }, hub.resolveToken(hub.token))
    assert.equal(status, 200, JSON.stringify(started))
    const [own] = await hub.agentRoute("run", { id: started.runId }, scopeA)
    assert.equal(own, 404, "mine's token read theirs' run before anything moved")
    // Mine's folder is moved away and its path made a link to theirs.
    fs.renameSync(mine, `${mine}-away`)
    fs.symlinkSync(theirs, mine)
    for (const [name, input] of [["run", { id: started.runId }], ["stop", { id: started.runId }], ["undo", { id: started.runId }], ["changes", { ids: started.changeId }], ["start", { agentId: "cloudcode", change: { prompt: "p" } }]]) {
      const [code, body] = await hub.agentRoute(name, input, scopeA)
      assert.equal(code, 403, `${name} through the pivoted token answered ${code} ${JSON.stringify(body)}`)
    }
    assert.throws(() => hub.changes(started.changeId, null, scopeA), (error) => error.statusCode === 403)
    assert.equal(hub.agentService.runLog(started.runId, theirs)?.state !== "stopped", true, "theirs' run was stopped through mine's token")
    // Another real folder moved into mine's place is not mine either.
    fs.unlinkSync(mine)
    fs.mkdirSync(mine)
    const [impostor] = await hub.agentRoute("run", { id: started.runId }, scopeA)
    assert.equal(impostor, 403, "a new folder at mine's path took mine's token")
    // Mine back where it was: the token works again.
    fs.rmdirSync(mine)
    fs.renameSync(`${mine}-away`, mine)
    const [back] = await hub.agentRoute("run", { id: started.runId }, scopeA)
    assert.equal(back, 404)
    // A scope not handed out by resolveToken carries no identity.
    const [forged] = await hub.agentRoute("run", { id: started.runId }, { root: mine })
    assert.equal(forged, 403)
  } finally {
    await hub.close()
    await new Promise((resolve) => setTimeout(resolve, 300))
    process.env.HOME = realHome
  }
})

await check("an editor's push, register and stay are read like the queue's own: change ids, 64 KB caps, live folders, and no rootless change in its view (security m1)", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(dir, "m1-root-")))
  let roots = [root]
  const hub = createMcpHub({ port: await freePort(), file: path.join(dir, "m1-state", "mcp.json"), isLocalRequest: () => true, log: () => {}, projectRoots: () => roots })
  try {
    await hub.editorsChanged(1)
    assert.equal(hub.hosting, true)
    const scope = hub.resolveToken(hub.mintEditorToken(root))
    const big = "b".repeat(200 * 1024)
    // An id the queue would never mint becomes a new change, not a forged one.
    const odd = hub.push({ id: "chg-../../x", prompt: "p", brief: "b" }, scope)
    assert.match(odd.id, /^chg-[a-z0-9-]{1,40}$/)
    assert.notEqual(odd.id, "chg-../../x")
    // A minted-looking id keeps its id, and is read like a push.
    const kept = hub.push({ id: "chg-kept-1", prompt: big, brief: big, sessionPrompt: big, injected: "x".repeat(10), status: "resolved" }, scope)
    assert.equal(kept.id, "chg-kept-1")
    const stayed = await hub.stay(true, [{ id: "chg-stay-1", prompt: big, brief: big, injected: true }, { id: "not-a-change", prompt: "p" }], scope)
    assert.equal(stayed.hosting, true)
    const states = hub.changes("chg-kept-1,chg-stay-1", null, scope).changes
    assert.deepEqual(states.map((view) => view.state), ["done", "sent"])
    // Through the endpoint an agent reads, the brief is capped and no stray key rode along.
    const listed = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_changes", arguments: { status: "all" } } })
      const request = http.request({ host: "127.0.0.1", port: hub.status().port, path: "/mcp", method: "POST", agent: false, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "content-length": Buffer.byteLength(payload) } }, (response) => {
        let text = ""
        response.on("data", (chunk) => (text += chunk))
        response.on("end", () => resolve(text))
      })
      request.on("error", reject)
      request.end(payload)
    })
    // Five 200 KB texts, each capped at 64 KB: about 330 KB, where uncapped is over 1 MB.
    assert.ok(listed.length < 450 * 1024, `the changes came back ${listed.length} bytes long`)
    assert.doesNotMatch(listed, /injected/, "a key the queue does not know was stored")
    assert.doesNotMatch(listed, /not-a-change/, "an id the queue never mints was adopted")
    // A change with no folder is no editor's: its state is unknown to the token.
    const rootless = hub.push({ prompt: "p", brief: "b" })
    assert.equal(hub.changes(rootless.id, null, scope).changes[0].state, "unknown", "a rootless change showed to an editor's token")
    assert.equal(hub.changes(rootless.id, null, hub.resolveToken(hub.token)).changes[0].state, "sent")
    // The editor's folder left the registry (its token is still in grace): no push, register or stay.
    roots = []
    assert.throws(() => hub.push({ prompt: "p" }, scope), (error) => error.statusCode === 403)
    assert.throws(() => hub.register({ prompt: "p" }, scope), (error) => error.statusCode === 403)
    await hub.editorsChanged(0)
    await assert.rejects(hub.stay(false, [], scope), (error) => error.statusCode === 403)
    assert.equal(hub.hosting, true, "a dead editor's token turned the shared endpoint off")
  } finally {
    await hub.close()
  }
})

console.log("\nThe chores file (4.4)")

await check("docs/agent-chores.md names only tools server/mcp.mjs defines, and the docs link it", async () => {
  const repo = path.join(path.dirname(new URL(import.meta.url).pathname), "..")
  const text = fs.readFileSync(path.join(repo, "docs", "agent-chores.md"), "utf8")
  const defined = new Set([...fs.readFileSync(path.join(repo, "server", "mcp.mjs"), "utf8").matchAll(/^\s*name: "([a-z_]+)",$/gm)].map((match) => match[1]))
  // Every snake_case name in backticks is a tool name here.
  const named = [...new Set([...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((match) => match[1]))]
  assert.deepEqual(named.filter((name) => !defined.has(name)), [], "a tool the server does not define")
  // `apps` has no underscore, so the scan above cannot see it: ask for it by name.
  assert.ok(defined.has("apps") && text.includes("`apps`"), "the file names the apps tool")
  assert.match(fs.readFileSync(path.join(repo, "docs", "agent-handoff.md"), "utf8"), /\(agent-chores\.md\)/)
  assert.match(fs.readFileSync(path.join(repo, "README.md"), "utf8"), /\(docs\/agent-chores\.md\)/)
})

fs.rmSync(dir, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
