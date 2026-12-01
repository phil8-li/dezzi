/**
 * "Is an agent connected?" — the question the Changes tab asks, and the one it
 * used to get wrong.
 *
 * The status block read `endpointListening` and rendered it as "your agent is
 * connected". That flag is set by the LAUNCHER when our own MCP port binds, so
 * it is true from the moment the editor starts and says nothing at all about
 * whether anybody is on the other end. Every designer was told their agent was
 * attached before they had configured one, and the line never changed again —
 * which is exactly what "the coding agent field is not working" looks like from
 * the outside.
 *
 * So the three facts are now reported separately, and this suite pins them
 * against a REAL MCP endpoint over real loopback HTTP: our port being up, an
 * agent having completed a handshake, and an agent being parked in
 * `wait_for_change` right now. Each fails independently and each gets its own
 * sentence in the panel.
 */

import assert from "node:assert/strict"
import http from "node:http"

import { resolveConfig } from "../config.mjs"
import { createHandoffQueue, handoffQueue } from "../server/handoff.mjs"
import { createMcpEndpoint, createSessionRegistry } from "../server/mcp.mjs"
import { createDesignLayerRoutes } from "../server/routes.mjs"

let passed = 0
let failed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const PROTOCOL = "2025-06-18"

/** One JSON-RPC call over the real endpoint, with real headers. */
function call(port, body, sessionId) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/mcp",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
      },
      (res) => {
        let text = ""
        res.on("data", (chunk) => (text += chunk))
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            session: res.headers["mcp-session-id"],
            body: text ? JSON.parse(text) : null,
          })
        )
      }
    )
    request.on("error", reject)
    request.end(payload)
  })
}

function close(port, sessionId) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/mcp",
        method: "DELETE",
        headers: { "mcp-session-id": sessionId },
      },
      (res) => {
        res.resume()
        res.on("end", () => resolve(res.statusCode))
      }
    )
    request.on("error", reject)
    request.end()
  })
}

console.log("\nWhether an agent is actually there")

const queue = createHandoffQueue()
const endpoint = createMcpEndpoint({ queue, isLocalRequest: () => true })
// `listen` resolves to the node server itself, so the ephemeral port comes off
// its address. Port 0 rather than 5747: the real one is very often already held
// by an editor somebody is using, and a suite that fights for it fails for a
// reason that has nothing to do with what it tests.
const server = await endpoint.listen(0, "127.0.0.1")
const port = server.address().port

await check("a bound port is not a connected agent", () => {
  // The whole bug in one assertion. The launcher marks the endpoint listening
  // the moment the port binds; if that counted as "connected", the panel would
  // claim an agent before anything had spoken to us.
  queue.markEndpointListening()
  assert.equal(queue.endpointListening, true, "the endpoint did not report itself up")
  assert.equal(queue.attachedAgents, 0, "a bound port was counted as an attached agent")
})

let session = null

await check("an agent that completes a handshake is counted", async () => {
  const reply = await call(port, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "t", version: "1" } },
  })
  assert.equal(reply.status, 200)
  session = reply.session
  assert.ok(session, "no session id came back from initialize")
  assert.equal(queue.attachedAgents, 1, "a handshaken agent was not counted")
})

await check("a second agent is counted too, and they do not collide", async () => {
  const reply = await call(port, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "t2", version: "1" } },
  })
  assert.equal(reply.status, 200)
  assert.equal(queue.attachedAgents, 2)
  await close(port, reply.session)
  // Counted DOWN as well as up. A status that only ever climbed would show a
  // connected agent forever after the designer quit their editor, which is the
  // same lie in the other direction.
  assert.equal(queue.attachedAgents, 1, "a departed agent was still counted")
})

await check("an agent that leaves stops being counted", async () => {
  assert.equal(await close(port, session), 204)
  assert.equal(queue.attachedAgents, 0, "the last agent left and the count did not")
})

await check("attached and waiting are different questions", async () => {
  const reply = await call(port, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "t3", version: "1" } },
  })
  const id = reply.session
  assert.equal(queue.attachedAgents, 1)
  /*
   * Attached, and NOT waiting — an agent mid-turn. This is the state the panel
   * must render as working rather than broken: it is what a correctly
   * configured agent looks like for the whole time it is off doing the work it
   * was just handed, and calling that "disconnected" would have a working setup
   * flicker to failure on every request.
   */
  assert.equal(queue.waiting, 0, "an idle-but-attached agent was reported as waiting")
  await close(port, id)
})

/*
 * Most clients quit by closing the socket and never send DELETE. A count kept
 * only on initialize and DELETE went up with every agent restart and never came
 * down, so the panel reported an agent nobody was running. A session silent for
 * ten minutes stops counting; one that speaks again counts again.
 */
await check("an agent that vanishes without DELETE stops being counted", async () => {
  const reply = await call(port, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "t4", version: "1" } },
  })
  assert.equal(queue.attachedAgents, 1)
  const realNow = Date.now
  const startedAt = realNow()
  try {
    Date.now = () => startedAt + 11 * 60 * 1000
    assert.equal(queue.attachedAgents, 0, "a session silent for eleven minutes was still counted")
    const again = await call(port, { jsonrpc: "2.0", id: 2, method: "ping" }, reply.session)
    assert.equal(again.status, 200, "a quiet session was refused rather than recognized")
    assert.equal(queue.attachedAgents, 1, "a session that spoke again was not counted")
  } finally {
    Date.now = realNow
  }
  await close(port, reply.session)
})

/*
 * A client may decline to track a session id; the spec allows it. Such a
 * client was counted only through sessions, so ten minutes after its last
 * handshake it read as gone while it sat parked in `wait_for_change`, and the
 * panel told the designer "No agent connected" to an agent that was waiting.
 */
await check("a client that sends no session id counts while it is parked in a wait", async () => {
  const realNow = Date.now
  const startedAt = realNow()
  try {
    Date.now = () => startedAt + 11 * 60 * 1000
    assert.equal(queue.attachedAgents, 0)
    const parked = call(port, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "wait_for_change", arguments: { timeoutSeconds: 1 } },
    })
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(queue.waiting, 1)
    assert.equal(queue.attachedAgents, 1, "a parked agent was reported as not connected")
    await parked
    assert.equal(queue.attachedAgents, 0, "a header-less client was still counted after its call ended")
  } finally {
    Date.now = realNow
  }
})

await check("one client re-initializing inside its session counts once", async () => {
  const first = await call(port, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "re", version: "1" } },
  })
  assert.equal(queue.attachedAgents, 1)
  const again = await call(
    port,
    {
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "re", version: "1" } },
    },
    first.session
  )
  assert.ok(again.session && again.session !== first.session, "a re-initialize gets a fresh id")
  assert.equal(queue.attachedAgents, 1, "one client re-initializing was counted twice")
  await close(port, again.session)
  assert.equal(queue.attachedAgents, 0)
})

await new Promise((resolve) => server.close(resolve))

await check("a closed endpoint stops counting its sessions", async () => {
  const { closeEndpoint, openEndpoint } = await import("../server/mcp.mjs")
  const moving = createHandoffQueue()
  const bound = await openEndpoint({ queue: moving, isLocalRequest: () => true, port: 0 })
  const at = bound.address().port
  await call(at, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "gone", version: "1" } },
  })
  assert.equal(moving.attachedAgents, 1)
  await closeEndpoint(bound, moving)
  assert.equal(moving.endpointState, "stopped")
  assert.equal(moving.attachedAgents, 0, "a closed server's sessions were still reported as attached")
})

/* ==========================================================================
 * The route the panel actually reads it through
 * ======================================================================== */

/*
 * Everything above this line exercises the queue and the endpoint directly, and
 * every case passed while the feature was completely broken in the browser.
 *
 * `GET /__designlayer/mcp/status` read a free `config` that does not exist in
 * the handler's scope — `route()` takes its dependencies as arguments — so the
 * route threw a ReferenceError and answered 500 to every request it ever
 * received. The three facts this suite pins so carefully never reached the
 * panel: it could only render "disconnected", whatever the queue knew.
 *
 * So the last two cases go through the real handler over a real socket. A unit
 * test of a collaborator cannot see a wiring fault between that collaborator
 * and the thing that calls it, and this one hid behind a green suite.
 */
console.log("\nThe route the panel reads it through")

/** The routes over a real loopback socket, because the guard reads the socket. */
async function statusRoute(ports) {
  const config = resolveConfig({ ports })
  const routes = createDesignLayerRoutes(config)
  const listener = http.createServer((request, response) => {
    if (routes.handle(request, response)) return
    response.writeHead(404).end()
  })
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve))
  const at = listener.address().port
  return {
    get: () => fetch(`http://127.0.0.1:${at}${config.apiPrefix}/mcp/status`),
    close: () => new Promise((resolve) => listener.close(resolve)),
  }
}

/*
 * A configured port is not a bound one. A second editor started on the default
 * port logs that it is taken; printing the address anyway pointed the agent at
 * the FIRST editor's project. The route reads the process-wide queue, which
 * this process has not marked listening yet.
 */
await check("a configured port this process never bound is reported as no URL", async () => {
  const api = await statusRoute({ mcp: 5747 })
  try {
    const payload = await (await api.get()).json()
    assert.equal(payload.listening, false)
    assert.equal(payload.url, null, "an address was printed for a port another process holds")
    assert.equal(payload.port, null)
  } finally {
    await api.close()
  }
})

await check("GET /mcp/status answers 200 with the port it was configured with", async () => {
  // What the launcher does once its MCP port binds.
  handoffQueue().markEndpointListening()
  const api = await statusRoute({ mcp: 5747 })
  try {
    const response = await api.get()
    assert.equal(response.status, 200, "the status route did not answer")
    const payload = await response.json()
    assert.equal(payload.port, 5747)
    assert.equal(payload.url, "http://127.0.0.1:5747/mcp")
    // The three facts, reported separately. Their VALUES belong to the
    // process-wide queue and are not this case's business; that each one
    // reaches the panel at all is exactly this case's business.
    for (const field of ["listening", "agents", "waiting", "pending"]) {
      assert.ok(field in payload, `the status payload has no ${field}`)
    }
  } finally {
    await api.close()
  }
})

/*
 * A chat's send is registered so its agent can resolve it, and it is already
 * in that agent's hands: counting it as pending would tell the designer it is
 * waiting for an agent, and a parked wait would do the work twice.
 */
await check("a chat's registered change counts as neither pending nor waiting in the panel's status", async () => {
  const shared = handoffQueue()
  shared.clear()
  shared.markEndpointListening()
  const api = await statusRoute({ mcp: 5747 })
  try {
    shared.register({ origin: "chat", prompt: "1 note" })
    const payload = await (await api.get()).json()
    assert.equal(payload.pending, 0, "the chat's change was counted as waiting for an agent")
    assert.equal(payload.waiting, 0)
    shared.push({ origin: "prompts", prompt: "1 note" })
    assert.equal((await (await api.get()).json()).pending, 1, "a queued send stopped counting")
  } finally {
    shared.clear()
    await api.close()
  }
})

/*
 * `shared` is what holds the Stay on between apps switch on: the start screen
 * serves MCP for every editor it runs. An editor on its own never shares it.
 */
await check("an editor with no start screen behind it reports MCP as not shared", async () => {
  const api = await statusRoute({ mcp: 5747 })
  try {
    const payload = await (await api.get()).json()
    assert.equal(payload.shared, false)
    assert.equal(payload.canStay, false)
    assert.equal(payload.stay, false)
  } finally {
    await api.close()
  }
})

await check("a port that never bound is reported as no URL, not a bad one", async () => {
  const api = await statusRoute({ mcp: null })
  try {
    const response = await api.get()
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.url, null, "an address was printed for a port nothing is on")
    assert.equal(payload.port, null)
  } finally {
    await api.close()
  }
})

await check("endpointUrl names this process's endpoint only while it serves one, for a run to pass to its agent", async () => {
  const net = await import("node:net")
  const { createMcpControl } = await import("../server/mcp-control.mjs")
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address()
      probe.close(() => resolve(free))
    })
  })
  const control = createMcpControl({ port, isLocalRequest: () => true })
  assert.equal(control.endpointUrl, null, "booting serves nothing yet")
  await control.boot()
  assert.equal(control.endpointUrl, `http://127.0.0.1:${port}/mcp`)
  await control.close()
  assert.equal(control.endpointUrl, null)
  const off = createMcpControl({ port: null })
  await off.boot()
  assert.equal(off.endpointUrl, null)
})

await check("sessions past the cap drop the oldest idle one, never one in flight", async () => {
  const sessions = createSessionRegistry({ maxSessions: 3, maxTerminated: 2 })
  const busy = sessions.open()
  const end = sessions.begin(busy)
  await new Promise((resolve) => setTimeout(resolve, 5))
  const idleOld = sessions.open()
  await new Promise((resolve) => setTimeout(resolve, 5))
  const idleNew = sessions.open()
  await new Promise((resolve) => setTimeout(resolve, 5))
  const fourth = sessions.open()
  assert.equal(sessions.size(), 3)
  assert.ok(sessions.has(busy), "the session with a request in flight stays, though it is the oldest")
  assert.ok(!sessions.has(idleOld), "the idle session heard from longest ago went")
  assert.ok(sessions.has(idleNew) && sessions.has(fourth))
  sessions.adopt("adopted-id")
  assert.equal(sessions.size(), 3, "an adopted id makes room the same way")
  assert.ok(sessions.has(busy))
  end()
  for (const id of ["a", "b", "c"]) sessions.terminate(id)
  assert.ok(!sessions.isTerminated("a") && sessions.isTerminated("b") && sessions.isTerminated("c"), "the ended ids are bounded, oldest first")
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
