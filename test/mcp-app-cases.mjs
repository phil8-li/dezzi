/**
 * DesignLayer as an MCP App: the endpoint's half, and the panel document.
 *
 * The claim being pinned: an agent that shows MCP apps (SEP-1865) can open
 * the editor beside its chat, the designer's Send to agent lands in that chat,
 * and the agent can drive the editor back — and an agent that shows none
 * still gets every tool and an honest sentence about where the editor is.
 *
 * Four pieces, each of which fails silently in a host's logs when it is wrong
 * and so is pinned here:
 *
 *  - the ticket, because it is the only thing between any web page that
 *    frames an editor and the designer's brief;
 *  - the directory, because one endpoint answers for every editor and has to
 *    say which one a call means;
 *  - the wire shapes (`initialize`, `tools/list`, `resources/*`), because a
 *    host that finds one field missing renders nothing and says nothing;
 *  - the panel document, run against a stand-in host: the handshake, what it
 *    frames, and what it carries each way.
 *
 * The other half — the editor inside the frame — is `agent-host-cases.mjs`,
 * and both run together in a real browser in `tools/mcp-app-e2e.mjs`.
 *
 * Usage: node designlayer/test/mcp-app-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { JSDOM } from "jsdom"

// Before anything reads it: the ticket's secret lives under HOME, and a suite
// must not write one into the real state folder.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "de-mcp-app-"))
process.env.HOME = HOME

const { mintTicket, ticketKeyFile, verifyTicket } = await import("../server/app-ticket.mjs")
const { createEditorDirectory } = await import("../server/editor-directory.mjs")
const { createHandoffQueue } = await import("../server/handoff.mjs")
const { createMcpEndpoint } = await import("../server/mcp.mjs")
const { APP_MIME_TYPE, APP_URI, clientShowsApps, createMcpApp } = await import("../server/mcp-app.mjs")
const { APP_PROTOCOL_VERSION, HOST_MESSAGES, appViewDocument, appViewScript } = await import("../server/mcp-app-view.mjs")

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

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A copy made of this realm's own objects. What the panel posts is built in
 * jsdom's realm, and a strict deep-equal compares prototypes too.
 */
const plain = (value) => JSON.parse(JSON.stringify(value))

// ---------------------------------------------------------------- the ticket

console.log("\nThe panel's ticket")

await check("a minted ticket verifies, and a changed one does not", () => {
  const ticket = mintTicket()
  assert.match(ticket, /^v1\.\d+\.[\w-]+\.[\w-]+$/)
  assert.equal(verifyTicket(ticket), true)
  assert.equal(verifyTicket(`${ticket.slice(0, -1)}${ticket.endsWith("A") ? "B" : "A"}`), false, "a changed signature passed")
  const [version, expires, nonce, mac] = ticket.split(".")
  assert.equal(verifyTicket([version, String(Number(expires) + 60), nonce, mac].join(".")), false, "a later expiry kept its signature")
})

await check("a ticket stops working when it expires", () => {
  const now = Date.now()
  const ticket = mintTicket({ now, ttlMs: 60_000 })
  assert.equal(verifyTicket(ticket, { now: now + 30_000 }), true)
  assert.equal(verifyTicket(ticket, { now: now + 61_000 }), false)
})

await check("anything that is not a ticket is refused, without a throw", () => {
  for (const value of [null, undefined, 42, "", "v1", "v1.1.2", "v2.9999999999.a.b", "v1.x.a.b", "a".repeat(5000)]) {
    assert.equal(verifyTicket(value), false, `${String(value).slice(0, 20)} passed`)
  }
})

await check("the secret is a file only the person can read", () => {
  mintTicket()
  const mode = fs.statSync(ticketKeyFile()).mode & 0o777
  assert.equal(mode, 0o600, `the key file is ${mode.toString(8)}`)
  assert.match(fs.readFileSync(ticketKeyFile(), "utf8").trim(), /^[0-9a-f]{64}$/)
})

await check("a ticket minted before a restart still verifies", async () => {
  // A second process is a second module instance with nothing cached: it has
  // only the file. A host may hold a document, and its ticket, across one.
  const ticket = mintTicket()
  const fresh = await import(`../server/app-ticket.mjs?restart=${Date.now()}`)
  assert.equal(fresh.verifyTicket(ticket), true)
  assert.equal(verifyTicket(fresh.mintTicket()), true, "the two processes signed with different secrets")
})

await check("the secret on disk is the only one: replaced, old tickets stop and new ones work", () => {
  // The state folder was cleared and another process made a new secret. A
  // process that kept the old one in memory would go on minting tickets no
  // other process accepts, so nothing is kept.
  const ticket = mintTicket()
  fs.writeFileSync(ticketKeyFile(), `${"ab".repeat(32)}\n`, { mode: 0o600 })
  assert.equal(verifyTicket(ticket), false, "a ticket signed with the old secret passed")
  assert.equal(verifyTicket(mintTicket()), true)
})

await check("a secret cut short is replaced, not signed with", () => {
  fs.writeFileSync(ticketKeyFile(), "abc", { mode: 0o600 })
  const ticket = mintTicket()
  assert.equal(verifyTicket(ticket), true)
  assert.match(fs.readFileSync(ticketKeyFile(), "utf8").trim(), /^[0-9a-f]{64}$/)
  assert.equal(fs.statSync(ticketKeyFile()).mode & 0o777, 0o600)
})

await check("with nowhere to keep a secret there is no ticket, and no throw", async () => {
  const blocked = path.join(HOME, "blocked")
  fs.writeFileSync(blocked, "a file where the state folder should be")
  const previous = process.env.HOME
  process.env.HOME = path.join(blocked, "nested")
  try {
    const fresh = await import(`../server/app-ticket.mjs?blocked=${Date.now()}`)
    assert.equal(fresh.mintTicket(), null)
    assert.equal(fresh.verifyTicket("v1.9999999999.a.b"), false)
  } finally {
    process.env.HOME = previous
  }
})

// ------------------------------------------------------------- the directory

console.log("\nThe editors on this machine")

const REGISTRY = [
  { proxyPort: 3458, appPort: 3000, appUrl: "http://127.0.0.1:3000", projectRoot: "/work/pricing", packageName: "template", url: "http://localhost:3458", startedAt: 10, pid: 1 },
  { proxyPort: 3460, appPort: 3001, appUrl: "http://127.0.0.1:3001", projectRoot: "/work/docs", packageName: "template", url: "http://localhost:3460", startedAt: 20, pid: 2, apiPrefix: "/__edit" },
  { proxyPort: 3462, appPort: 3002, appUrl: "http://127.0.0.1:3002", projectRoot: "/copies/ui", packageName: "template", url: "http://localhost:3462", startedAt: 30, pid: 3 },
  { proxyPort: 3464, appPort: 3003, appUrl: "http://127.0.0.1:3003", projectRoot: "/other/ui", packageName: "template", url: "http://localhost:3464", startedAt: 40, pid: 4 },
]

/** What each editor's page last reported, by proxy port. Cases write it. */
let reports = {}
const asked = []

function directoryOf({ editors = () => REGISTRY, startScreenUrl = () => "http://localhost:3455", names = {} } = {}) {
  return createEditorDirectory({
    editors,
    deskNames: () => names,
    startScreenUrl,
    rememberedPorts: () => [3470, 3458],
    fetchImpl: async (url) => {
      asked.push(String(url))
      const port = Number(new URL(url).port)
      if (reports[port] === "down") throw new Error("connection refused")
      return { ok: true, json: async () => ({ state: reports[port] ?? null }) }
    },
  })
}

await check("an editor is named as every other surface names it, and keyed without its folder", () => {
  const list = directoryOf({ names: { "/work/docs|3001": "Docs site" } }).list()
  assert.deepEqual(
    list.map((editor) => editor.app),
    ["pricing", "Docs site", "ui", "ui"],
    "the Mac app's tab name comes first, then the folder"
  )
  assert.equal(list[0].url, "http://localhost:3458")
  assert.equal(list[0].appUrl, "http://localhost:3000", "the app's address is printed on localhost, as the brief prints it")
  assert.equal(list[1].apiBase, "http://127.0.0.1:3460/__edit", "a configured route prefix was not followed")
  for (const editor of list) {
    assert.match(editor.key, /^[0-9a-f]{12}$/)
    assert.ok(!editor.key.includes("work"), "the key carries the folder")
  }
  assert.equal(new Set(list.map((editor) => editor.key)).size, 4, "two apps share a key")
})

await check("an app is found by name, folder, a folder inside or around it, address or port", () => {
  const directory = directoryOf()
  const list = directory.list()
  const ports = (wanted) => directory.matching(list, wanted).map((editor) => editor.proxyPort)
  assert.deepEqual(ports("pricing"), [3458])
  assert.deepEqual(ports("PRICING"), [3458], "names are matched without case")
  assert.deepEqual(ports("/work/docs"), [3460])
  assert.deepEqual(ports("/work/docs/src/components"), [3460], "an agent's working folder inside the project")
  assert.deepEqual(ports("/work"), [3458, 3460], "a workspace root around two projects names both")
  assert.deepEqual(ports("3001"), [3460], "the app's port")
  assert.deepEqual(ports("3460"), [3460], "the editor's port")
  assert.deepEqual(ports("http://localhost:3000"), [3458])
  assert.deepEqual(ports("127.0.0.1:3458"), [3458], "the other spelling of loopback")
  assert.deepEqual(ports("ui"), [3462, 3464], "two copies of one template share a folder name")
  assert.deepEqual(ports("nope"), [])
  assert.deepEqual(ports(""), [])
})

await check("with several candidates, the app the designer is in wins", async () => {
  const directory = directoryOf()
  reports = { 3458: { updatedAt: 500 }, 3462: { updatedAt: 900 }, 3464: { updatedAt: 100 } }
  const entries = await directory.withStates()
  assert.equal(directory.choose(entries, null).editor.proxyPort, 3462, "the page that reported last")
  assert.equal(directory.choose(entries, "ui").editor.proxyPort, 3462, "among the two named ui, the one in use")
  assert.equal(directory.choose(entries, "docs").editor.proxyPort, 3460, "a name beats activity")
  assert.equal(directory.choose(entries, "nope"), null)
  reports = {}
  const idle = await directory.withStates()
  assert.equal(directory.choose(idle, null).editor.proxyPort, 3464, "with no page open anywhere, the newest editor")
})

await check("an editor that does not answer has nothing to report, and nothing throws", async () => {
  const directory = directoryOf()
  reports = { 3458: "down", 3460: { updatedAt: 5 } }
  const entries = await directory.withStates()
  assert.equal(entries[0].state, null)
  assert.deepEqual(entries[1].state, { updatedAt: 5 })
  reports = {}
})

await check("a registry that cannot be read is no editors", async () => {
  const directory = directoryOf({
    editors: () => {
      throw new Error("EACCES")
    },
    startScreenUrl: () => {
      throw new Error("no screen")
    },
  })
  assert.deepEqual(directory.list(), [])
  assert.deepEqual(await directory.withStates(), [])
  assert.equal(directory.startScreen(), null)
  assert.ok(directory.frameOrigins().length > 0, "the frame policy still names the ports an editor will take")
})

await check("the frame policy names what runs, what ran before, what comes next and the start screen", () => {
  const origins = directoryOf().frameOrigins()
  for (const expected of [
    "http://localhost:3458", "http://127.0.0.1:3458", // running
    "http://localhost:3470", // an app that was given this port before
    "http://localhost:3456", "http://localhost:3466", // the next the allocator hands out
    "http://localhost:3455", "http://127.0.0.1:3455", // the start screen
  ]) {
    assert.ok(origins.includes(expected), `${expected} is missing`)
  }
  assert.deepEqual(origins.slice(-2), ["http://localhost:*", "http://127.0.0.1:*"], "the wildcards come last")
  assert.equal(new Set(origins).size, origins.length, "an origin is listed twice")
  for (const origin of origins) assert.match(origin, /^http:\/\/(localhost|127\.0\.0\.1):(\d+|\*)$/, `${origin} is not a bare loopback origin`)
})

// --------------------------------------------------------------- the endpoint

console.log("\nThe endpoint, as an agent's host sees it")

const queue = createHandoffQueue()
const app = createMcpApp({ directory: directoryOf(), version: "test", now: () => 1_000 })
const endpoint = createMcpEndpoint({ queue, isLocalRequest: () => true, version: "test", app })
const server = await endpoint.listen(0)
const url = `http://127.0.0.1:${server.address().port}/mcp`

async function rpc(body, session = null) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, sessionId: response.headers.get("mcp-session-id"), body: text ? JSON.parse(text) : null }
}

const UI_CAPABILITIES = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [APP_MIME_TYPE] } } }

async function sessionWith(capabilities) {
  const response = await rpc({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities, clientInfo: { name: "host", version: "1" } },
  })
  return { sessionId: response.sessionId, result: response.body.result }
}

const call = async (name, args, session) =>
  (await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }, session)).body.result

await check("what a client says it renders is read from either place a host puts it", () => {
  assert.equal(clientShowsApps(UI_CAPABILITIES), true)
  assert.equal(clientShowsApps({ experimental: { "io.modelcontextprotocol/ui": {} } }), true, "an older host declares it as experimental")
  assert.equal(clientShowsApps({ extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html+mcp"] } } }), false, "another content type is not this one")
  assert.equal(clientShowsApps({}), false)
  assert.equal(clientShowsApps(undefined), null, "capabilities this process never saw are unknown, not absent")
})

await check("initialize declares resources, and tells each kind of agent what connecting means", async () => {
  const shows = await sessionWith(UI_CAPABILITIES)
  assert.ok(shows.result.capabilities.resources, "a host does not read a resource from a server that declares none")
  assert.ok(shows.result.capabilities.tools)
  assert.match(shows.result.instructions.split(". ")[0], /design layer/i, "the first sentence does not say what this server is")
  assert.match(shows.result.instructions, /open_design_layer/)
  assert.match(shows.result.instructions, /nothing to wait for/, "an agent with the panel is told to park in a wait")

  const plain = await sessionWith({})
  assert.match(plain.result.instructions.split(". ")[0], /design layer/i)
  assert.match(plain.result.instructions, /keep calling it/, "an agent with no panel has to wait, or it hears nothing")
  assert.match(plain.result.instructions, /open_design_layer/)
})

await check("tools/list offers the panel to every client, with the metadata a host reads", async () => {
  const { sessionId } = await sessionWith({})
  const tools = (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, sessionId)).body.result.tools
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["wait_for_change", "list_changes", "get_change", "resolve_change", "open_design_layer", "get_selection"]
  )
  const open = tools.find((tool) => tool.name === "open_design_layer")
  assert.equal(open._meta.ui.resourceUri, APP_URI)
  assert.match(APP_URI, /^ui:\/\//, "a host drops UI metadata whose resource is not a ui:// URI")
  assert.deepEqual(open._meta.ui.visibility, ["model", "app"], "the panel calls this tool to ask what is running")
  assert.equal(open._meta["ui/resourceUri"], APP_URI, "the key from before the nested one")
  assert.deepEqual(open._meta["com.google.antigravity/ui"].entrypoints, [{ type: "aux_pane", title: "DesignLayer" }])
  assert.deepEqual(open.inputSchema.required, [], "a launch from a host's menu calls the tool with no arguments")
  const selection = tools.find((tool) => tool.name === "get_selection")
  assert.equal(selection._meta, undefined, "a tool with no UI must not point at one")
  assert.deepEqual(selection.inputSchema.required, [])
  for (const tool of [open, selection]) assert.equal(tool.annotations.readOnlyHint, true)
})

await check("resources/list names the panel, and templates answer empty", async () => {
  const list = (await rpc({ jsonrpc: "2.0", id: 3, method: "resources/list" })).body.result.resources
  assert.equal(list.length, 1)
  assert.equal(list[0].uri, APP_URI)
  assert.equal(list[0].mimeType, "text/html;profile=mcp-app")
  assert.equal(list[0]._meta.ui.prefersBorder, false)
  const templates = await rpc({ jsonrpc: "2.0", id: 4, method: "resources/templates/list" })
  assert.deepEqual(templates.body.result.resourceTemplates, [])
})

let served = null

await check("resources/read serves one document, with its frame policy and a ticket", async () => {
  const before = asked.length
  const read = (await rpc({ jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: APP_URI } })).body.result
  assert.equal(read.contents.length, 1)
  const [content] = read.contents
  assert.equal(content.uri, APP_URI)
  assert.equal(content.mimeType, "text/html;profile=mcp-app", "the one content type a host renders")
  assert.match(content.text, /^<!doctype html>/)
  assert.ok(Buffer.byteLength(content.text) < 256 * 1024, "the panel document outgrew what a host should read on every open")
  assert.ok(content._meta.ui.csp.frameDomains.includes("http://localhost:3458"), "the policy does not let the panel frame a running editor")
  assert.equal(content._meta.ui.csp.connectDomains, undefined, "the panel connects to nothing itself")
  assert.deepEqual(content._meta.ui.permissions, { clipboardWrite: {} })
  assert.equal(content._meta.ui.prefersBorder, false)
  assert.ok(asked.length > before, "the read did not ask the editors what is open")
  served = content.text
  const ticket = /"ticket":"([^"]+)"/.exec(served)?.[1]
  assert.equal(verifyTicket(ticket), true, "the document's ticket is not one this machine issued")
})

await check("every read mints its own ticket", async () => {
  const again = (await rpc({ jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: APP_URI } })).body.result.contents[0].text
  const tickets = [served, again].map((text) => /"ticket":"([^"]+)"/.exec(text)[1])
  assert.notEqual(tickets[0], tickets[1])
  assert.equal(verifyTicket(tickets[1]), true)
})

await check("a URI that is not the panel's is MCP's resource-not-found", async () => {
  for (const uri of ["ui://designlayer/other.html", "file:///etc/passwd", undefined]) {
    const response = await rpc({ jsonrpc: "2.0", id: 8, method: "resources/read", params: { uri } })
    assert.equal(response.body.error.code, -32002, `${uri} was not refused as not found`)
  }
})

await check("open_design_layer says where the editor is, by what the agent can show", async () => {
  reports = { 3458: { updatedAt: 900 } }
  const shows = await sessionWith(UI_CAPABILITIES)
  const inPanel = await call("open_design_layer", {}, shows.sessionId)
  assert.equal(inPanel.isError, undefined)
  const said = inPanel.content[0].text
  assert.match(said, /open on pricing: http:\/\/localhost:3000/, "the app is named by its own address")
  assert.match(said, /project \/work\/pricing/, "the agent is not told which folder to work in")
  assert.match(said, /in the panel beside this chat/)
  assert.match(said, /arrives in this chat as a message/)
  assert.doesNotMatch(said, /in a browser/, "an agent with the panel is sent to a browser")
  assert.match(said, /Also open: docs, ui/)

  const plain = await sessionWith({})
  const elsewhere = (await call("open_design_layer", {}, plain.sessionId)).content[0].text
  assert.match(elsewhere, /does not show MCP apps, so open http:\/\/localhost:3458 in a browser/)
  assert.match(elsewhere, /through wait_for_change/)

  // No session id at all: a client that tracks none, or one adopted after a move.
  const unknown = (await call("open_design_layer", {})).content[0].text
  assert.match(unknown, /In an agent that shows MCP apps .* in any other, open http:\/\/localhost:3458/)
  reports = {}
})

await check("its structured half is what the panel reads: the target, the ask and what is running", async () => {
  reports = { 3460: { updatedAt: 900 } }
  const result = await call("open_design_layer", { app: "/work/docs/src", page: "/guide?tab=2", select: "  .hero h1  " })
  const data = result.structuredContent
  assert.equal(data.target.app, "docs")
  assert.equal(data.target.url, "http://localhost:3460")
  assert.equal(data.page, "/guide?tab=2")
  assert.equal(data.select, ".hero h1")
  assert.equal(data.directory.at, 1_000)
  assert.equal(data.directory.editors.length, 4)
  assert.equal(data.directory.defaultKey, data.target.key, "the default is the app in use")
  assert.equal(data.directory.startScreen, "http://localhost:3455")
  for (const editor of data.directory.editors) {
    assert.deepEqual(Object.keys(editor).sort(), ["app", "appUrl", "key", "origin", "page", "url"], "the panel is handed more than it needs")
  }
  assert.match(result.content[0].text, /The panel opens \/guide\?tab=2/)
  assert.match(result.content[0].text, /The panel selects ".hero h1"/)
  reports = {}
})

await check("an app nobody is running, or a page that is not a path, is a failure the agent can act on", async () => {
  const missing = await call("open_design_layer", { app: "storefront" })
  assert.equal(missing.isError, true)
  const payload = JSON.parse(missing.content[0].text)
  assert.equal(payload.code, "unknown_app")
  assert.deepEqual(payload.apps, ["pricing", "docs", "ui", "ui"])
  assert.match(payload.next, /pricing/)

  for (const page of ["pricing", "//evil.example/x", "https://evil.example", 7]) {
    const refused = await call("open_design_layer", { page })
    assert.equal(refused.isError, true, `${page} was taken as a page`)
    assert.equal(JSON.parse(refused.content[0].text).code, "invalid_argument")
  }
})

await check("with no editor running, the answer points at the start screen", async () => {
  const empty = createMcpApp({ directory: directoryOf({ editors: () => [] }), version: "test" })
  const result = await empty.call("open_design_layer", {}, { showsApps: true })
  assert.equal(result.isError, undefined)
  assert.match(result.content[0].text, /No app is open in DesignLayer yet/)
  assert.match(result.content[0].text, /start screen \(http:\/\/localhost:3455\)/)
  assert.equal(result.structuredContent.target, null)
  assert.equal(result.structuredContent.directory.defaultKey, null)
})

await check("get_selection returns the page's own words for what is selected", async () => {
  reports = {
    3458: { updatedAt: 900, url: "http://localhost:3000/pricing", selected: 1, selection: "Selected in DesignLayer: button \"Start trial\"\n**Page:** /pricing\n\n### 1. button \"Start trial\"\n**Source:** src/Hero.tsx:42" },
  }
  const result = await call("get_selection", {})
  assert.equal(result.isError, undefined)
  const said = result.content[0].text
  assert.match(said, /^pricing: http:\/\/localhost:3000\/pricing, project \/work\/pricing\./)
  assert.match(said, /src\/Hero\.tsx:42/, "the selection's own lines were not passed on")
  assert.match(said, /Also open: docs, ui/)
  assert.equal(result.structuredContent.selected, 1)
  assert.equal(result.structuredContent.app, "pricing")

  reports = { 3458: { updatedAt: 900, url: "http://localhost:3000/", selected: 0, selection: null } }
  assert.match((await call("get_selection", { app: "pricing" })).content[0].text, /Nothing is selected in the editor/)
  reports = {}
  assert.match((await call("get_selection", { app: "pricing" })).content[0].text, /no page open there/)
  assert.equal((await call("get_selection", { app: "storefront" })).isError, true)
})

await check("the panel's tools sit behind the same guard as the rest", async () => {
  const guarded = createMcpEndpoint({ queue, isLocalRequest: () => false, app })
  const guardedServer = await guarded.listen(0)
  try {
    const response = await fetch(`http://127.0.0.1:${guardedServer.address().port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: APP_URI } }),
    })
    assert.equal(response.status, 403, "a request the guard refuses read the panel, ticket and all")
  } finally {
    guardedServer.close()
  }
})

server.close()

// ------------------------------------------------- served by the start screen

console.log("\nThe start screen's endpoint")

/*
 * The usual shape: the start screen serves MCP for every editor it runs, so
 * the panel's document is written by one process and its ticket is checked by
 * another. Both read the one secret under HOME, which is why no relay is
 * needed between them.
 */
const { createStartScreen } = await import("../runtime/start-screen.mjs")
const net = await import("node:net")
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

const HUB_PORT = await freePort()
const screen = await createStartScreen({
  host: "127.0.0.1",
  port: 0,
  log: () => {},
  mcp: { file: path.join(HOME, "mcp.json"), port: HUB_PORT },
})
const hubUrl = `http://127.0.0.1:${HUB_PORT}/mcp`
const hubRpc = async (method, params) => {
  const response = await fetch(hubUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  return (await response.json()).result
}

await check("the start screen's endpoint offers the panel, and points it at the screen when no app is open", async () => {
  // "Stay on between apps": the screen hosts with no editor running.
  const stay = await fetch(new URL("api/mcp/stay", screen.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-designlayer-token": screen.mcpToken },
    body: JSON.stringify({ on: true }),
  })
  assert.equal(stay.status, 200)
  const tools = (await hubRpc("tools/list")).tools.map((tool) => tool.name)
  assert.ok(tools.includes("open_design_layer") && tools.includes("get_selection"), `the shared endpoint offers ${tools.join(", ")}`)

  // HOME is this suite's, so the registry it reads holds no editor.
  const opened = await hubRpc("tools/call", { name: "open_design_layer", arguments: {} })
  const ownUrl = `http://localhost:${new URL(screen.url).port}`
  assert.equal(opened.structuredContent.target, null)
  assert.equal(opened.structuredContent.directory.startScreen, ownUrl, "the panel is not told where the start screen is")
  assert.ok(opened.content[0].text.includes(ownUrl))
})

await check("a ticket the start screen minted is one an editor's own server accepts", async () => {
  const read = await hubRpc("resources/read", { uri: APP_URI })
  const content = read.contents[0]
  const ownPort = new URL(screen.url).port
  assert.ok(content._meta.ui.csp.frameDomains.includes(`http://localhost:${ownPort}`), "the policy does not let the panel frame the start screen")
  const ticket = /"ticket":"([^"]+)"/.exec(content.text)[1]
  // Another process, as an editor is: a module with nothing in memory.
  const editorSide = await import(`../server/app-ticket.mjs?editor=${Date.now()}`)
  assert.equal(editorSide.verifyTicket(ticket), true)
})

screen.close()

// ---------------------------------------------------------------- the panel

console.log("\nThe panel document")

const DIRECTORY = {
  at: 1_000,
  editors: [
    { key: "aaa", app: "pricing", url: "http://localhost:3458", origin: "http://localhost:3458", appUrl: "http://localhost:3000", page: "/pricing" },
    { key: "bbb", app: "docs", url: "http://localhost:3460", origin: "http://localhost:3460", appUrl: "http://localhost:3001", page: "" },
  ],
  defaultKey: "aaa",
  startScreen: "http://localhost:3455",
}

const ALL_CAPABILITIES = { message: { text: {} }, updateModelContext: { text: {} }, openLinks: {}, serverTools: {} }
const AGENT = "https://agent.example"

/**
 * The document, running in a window whose parent is a stand-in host.
 *
 * jsdom delivers a `postMessage` with no `source` and no `origin`, which are
 * the two things the panel decides by, so the harness carries messages itself:
 * what the panel posts is recorded, and what it is sent arrives as an event
 * with both set.
 */
async function mount({
  directory = DIRECTORY,
  ticket = "v1.ticket.for.test",
  capabilities = ALL_CAPABILITIES,
  context = {},
  answer = {},
  userActivation,
} = {}) {
  const html = await appViewDocument({ ticket, directory, version: "test", tool: "open_design_layer" })
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true, url: "https://view.sandbox.example/" })
  const { window } = dom
  const toHost = []
  const toEditor = []
  const deliver = (data, source, origin) => {
    const event = new window.MessageEvent("message", { data, origin })
    Object.defineProperty(event, "source", { value: source })
    window.dispatchEvent(event)
  }

  const host = {
    postMessage(posted) {
      const message = plain(posted)
      toHost.push(message)
      if (message.id === undefined) return
      const respond = answer[message.method] ?? defaults[message.method]
      if (!respond) return
      // Later, as a real host answers: never inside the panel's own call.
      setTimeout(() => {
        const outcome = respond(message)
        if (outcome === undefined) return
        deliver({ jsonrpc: "2.0", id: message.id, ...outcome }, host, AGENT)
      }, 0)
    },
  }
  const defaults = {
    "ui/initialize": () => ({
      result: { protocolVersion: APP_PROTOCOL_VERSION, hostInfo: { name: "test-host", version: "1" }, hostCapabilities: capabilities, hostContext: context },
    }),
    "ui/message": () => ({ result: {} }),
    "ui/update-model-context": () => ({ result: {} }),
    "ui/open-link": () => ({ result: {} }),
    "ui/request-display-mode": (message) => ({ result: { mode: message.params.mode } }),
    "tools/call": () => ({ result: { content: [], structuredContent: { target: null, page: null, select: null, directory: { ...directory, at: directory.at + 1 } } } }),
  }
  // The window's own `parent` reads this; see jsdom's Window.
  window._parent = host

  const frame = window.document.getElementById("editor")
  const editor = {
    postMessage(message, origin) {
      toEditor.push({ message: plain(message), origin })
    },
  }
  Object.defineProperty(frame, "contentWindow", { get: () => editor })
  if (userActivation !== undefined) {
    Object.defineProperty(window.navigator, "userActivation", { value: userActivation, configurable: true })
  }

  window.eval(window.document.querySelector("script").textContent)
  await tick(20)

  const text = (id) => window.document.getElementById(id).textContent
  return {
    window,
    frame,
    toHost,
    toEditor,
    host,
    editor,
    fromHost: (data) => deliver(data, host, AGENT),
    fromEditor: (data, origin = "http://localhost:3458") => deliver(data, editor, origin),
    fromElsewhere: (data, origin) => deliver(data, { postMessage() {} }, origin),
    notify: (method, params) => deliver({ jsonrpc: "2.0", method, params }, host, AGENT),
    sent: (method) => toHost.filter((message) => message.method === method),
    hellos: () => toEditor.filter((entry) => entry.message.type === HOST_MESSAGES.hello),
    block: () => (window.document.getElementById("block").hidden ? null : { title: text("block-title"), body: text("block-body"), action: window.document.getElementById("block-action").hidden ? null : text("block-action") }),
    press: () => window.document.getElementById("block-action").click(),
    /** The editor in the frame says it loaded, then that the ticket checked out. */
    async attach(origin = "http://localhost:3458", ready = { app: "pricing", page: "/pricing" }) {
      deliver({ type: HOST_MESSAGES.probe }, editor, origin)
      deliver({ type: HOST_MESSAGES.ready, version: 1, ...ready }, editor, origin)
      await tick(5)
    },
    close: () => window.close(),
  }
}

await check("the script cannot close the element it is written in", () => {
  const source = appViewScript()
  assert.doesNotMatch(source, /<\/script/i)
  assert.doesNotMatch(source, /<!--/)
})

await check("a brief with a closing tag in an app's name cannot break out of the script", async () => {
  const hostile = { ...DIRECTORY, editors: [{ ...DIRECTORY.editors[0], app: "</script><script>window.pwned = true</script>" }] }
  const view = await mount({ directory: hostile })
  assert.equal(view.window.pwned, undefined)
  assert.equal(view.window.document.querySelectorAll("script").length, 1)
  view.close()
})

await check("it starts with the handshake the spec asks for, and waits to be answered", async () => {
  const view = await mount()
  const [first] = view.toHost
  assert.equal(first.jsonrpc, "2.0")
  assert.equal(first.method, "ui/initialize")
  assert.equal(first.params.protocolVersion, "2026-01-26")
  assert.deepEqual(first.params.appInfo, { name: "DesignLayer", version: "test" })
  assert.deepEqual(first.params.appCapabilities.availableDisplayModes, ["inline", "fullscreen"])
  assert.equal(view.toHost[1].method, "ui/notifications/initialized", "a host sends nothing before this")
  assert.equal(view.toHost[1].id, undefined, "the initialized message is a notification")
  view.close()
})

await check("in a panel it frames the app the designer is in, on the page they were on", async () => {
  const view = await mount()
  assert.equal(view.frame.hidden, false)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing")
  assert.equal(view.block(), null)
  assert.match(view.frame.getAttribute("allow"), /clipboard-write/, "Copy in the editor needs the clipboard passed down")
  view.close()
})

await check("the ticket goes to the editor's origin and nowhere else", async () => {
  const view = await mount()
  await view.attach()
  await tick(450)
  const hellos = view.hellos()
  assert.ok(hellos.length >= 1)
  for (const hello of hellos) {
    assert.equal(hello.origin, "http://localhost:3458", "a hello was aimed at any origin")
    assert.equal(hello.message.ticket, "v1.ticket.for.test")
    assert.deepEqual(hello.message.can, { message: true, context: true })
    assert.equal(hello.message.host, "test-host")
    assert.equal(hello.message.view, "panel")
  }
  const count = view.hellos().length
  await tick(900)
  assert.equal(view.hellos().length, count, "it kept saying hello after the editor answered")
  view.close()
})

await check("with no ticket to show it says nothing to the editor", async () => {
  const view = await mount({ ticket: null })
  view.fromEditor({ type: HOST_MESSAGES.probe })
  await tick(450)
  assert.equal(view.hellos().length, 0)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing", "the editor still opens")
  view.close()
})

await check("in a chat message it shows a card first, and opens the editor on a press", async () => {
  const view = await mount({ context: { containerDimensions: { maxHeight: 800 } } })
  assert.deepEqual(view.block(), { title: "pricing", body: "localhost:3000/pricing", action: "Open editor" })
  assert.equal(view.frame.hidden, true)
  assert.equal(view.frame.getAttribute("src"), null, "a card in the chat took the editor from the window it was open in")
  view.press()
  await tick(5)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing")
  assert.equal(view.block(), null)
  assert.deepEqual(view.sent("ui/notifications/size-changed").at(-1).params, { height: 720 }, "the host was not told how tall the editor wants to be")
  view.close()
})

await check("a card asks for the whole window where the host offers one", async () => {
  const view = await mount({ context: { containerDimensions: { maxHeight: 400 }, availableDisplayModes: ["inline", "fullscreen"] } })
  view.press()
  await tick(20)
  assert.deepEqual(view.sent("ui/request-display-mode")[0].params, { mode: "fullscreen" })
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing")
  view.close()
})

await check("a call that names another app moves the frame there, with its page", async () => {
  const view = await mount()
  await view.attach()
  view.notify("ui/notifications/tool-input", { arguments: { app: "docs" } })
  view.notify("ui/notifications/tool-result", {
    content: [],
    structuredContent: { target: { key: "bbb" }, page: "/guide", select: null, directory: { ...DIRECTORY, at: 2_000 } },
  })
  await tick(5)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3460/guide")
  view.close()
})

await check("a call that names an app holds the frame until the answer says which editor that is", async () => {
  const view = await mount({ context: { containerDimensions: { maxHeight: 800 } } })
  view.press()
  await tick(5)
  const before = view.frame.getAttribute("src")
  view.notify("ui/notifications/tool-input", { arguments: { app: "docs" } })
  await tick(5)
  assert.equal(view.frame.getAttribute("src"), before, "it guessed before the result arrived")
  view.close()
})

await check("a call for the open app drives it: a page first, then the selection", async () => {
  const view = await mount()
  await view.attach()
  view.toEditor.length = 0
  view.notify("ui/notifications/tool-result", {
    content: [],
    structuredContent: { target: { key: "aaa" }, page: "/checkout", select: ".total", directory: { ...DIRECTORY, at: 2_000 } },
  })
  await tick(5)
  const commands = () => view.toEditor.filter((entry) => entry.message.type === HOST_MESSAGES.command).map((entry) => entry.message.command)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing", "an open editor was reloaded by its frame")
  assert.deepEqual(commands(), [{ kind: "navigate", path: "/checkout" }], "the selection went to a page it is not on")
  // The editor reloads on the new page and attaches again.
  await view.attach("http://localhost:3458", { app: "pricing", page: "/checkout" })
  assert.deepEqual(commands(), [{ kind: "navigate", path: "/checkout" }, { kind: "select", selector: ".total" }])
  await view.attach("http://localhost:3458", { app: "pricing", page: "/checkout" })
  assert.equal(commands().length, 2, "a reload ran the same call again")
  view.close()
})

await check("a page that redirects is asked for once, not in a loop", async () => {
  const view = await mount()
  await view.attach()
  view.toEditor.length = 0
  view.notify("ui/notifications/tool-result", {
    content: [],
    structuredContent: { target: { key: "aaa" }, page: "/old", select: null, directory: { ...DIRECTORY, at: 2_000 } },
  })
  await tick(5)
  for (let round = 0; round < 3; round += 1) await view.attach("http://localhost:3458", { app: "pricing", page: "/new" })
  const moves = view.toEditor.filter((entry) => entry.message.type === HOST_MESSAGES.command)
  assert.equal(moves.length, 1)
  view.close()
})

await check("the frame stays where the designer took it when nothing new is asked", async () => {
  const view = await mount()
  await view.attach()
  // The editor's own app menu went to another editor, on another port.
  await view.attach("http://localhost:3460", { app: "docs", page: "/" })
  view.notify("ui/notifications/host-context-changed", { theme: "light" })
  await tick(5)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing", "a theme change pulled the frame back to the first app")
  assert.equal(view.window.document.documentElement.getAttribute("data-theme"), "light")
  view.close()
})

await check("a host that shrinks the panel does not take a live editor away", async () => {
  const view = await mount()
  await view.attach()
  view.notify("ui/notifications/host-context-changed", { containerDimensions: { maxHeight: 200 } })
  await tick(5)
  assert.equal(view.frame.hidden, false)
  assert.equal(view.block(), null)
  view.close()
})

await check("a send goes into the chat as the designer's message, once", async () => {
  const view = await mount()
  await view.attach()
  view.fromEditor({ type: HOST_MESSAGES.send, id: "send-1", text: "Make these changes", target: "current" })
  view.fromEditor({ type: HOST_MESSAGES.send, id: "send-1", text: "Make these changes", target: "current" })
  await tick(20)
  const messages = view.sent("ui/message")
  assert.equal(messages.length, 1, "one press reached the chat twice")
  assert.deepEqual(messages[0].params, { role: "user", content: [{ type: "text", text: "Make these changes" }] })
  const result = view.toEditor.find((entry) => entry.message.type === HOST_MESSAGES.sendResult)
  assert.deepEqual(result.message, { ok: true, target: "current", conversationId: null, type: HOST_MESSAGES.sendResult, id: "send-1" })
  assert.equal(result.origin, "http://localhost:3458")
  view.close()
})

await check("a send for a new chat asks the host for one, and reports where it landed", async () => {
  const started = await mount({
    answer: { "ui/message": () => ({ result: { _meta: { "com.google.antigravity/message": { conversationId: "conv-9" } } } }) },
  })
  await started.attach()
  started.fromEditor({ type: HOST_MESSAGES.send, id: "s1", text: "brief", target: "new" })
  await tick(20)
  assert.deepEqual(started.sent("ui/message")[0].params._meta, { "com.google.antigravity/message": { target: "new" } })
  const landed = started.toEditor.find((entry) => entry.message.type === HOST_MESSAGES.sendResult).message
  assert.equal(landed.target, "new")
  assert.equal(landed.conversationId, "conv-9")
  started.close()

  // A host that does not know the request posts in the chat it has.
  const plain = await mount()
  await plain.attach()
  plain.fromEditor({ type: HOST_MESSAGES.send, id: "s1", text: "brief", target: "new" })
  await tick(20)
  assert.equal(plain.toEditor.find((entry) => entry.message.type === HOST_MESSAGES.sendResult).message.target, "current")
  plain.close()
})

await check("a host that takes one content object, not a list, is tried that way", async () => {
  let calls = 0
  const view = await mount({
    answer: {
      "ui/message": (message) => {
        calls += 1
        return Array.isArray(message.params.content) ? { error: { code: -32602, message: "Invalid params" } } : { result: {} }
      },
    },
  })
  await view.attach()
  view.fromEditor({ type: HOST_MESSAGES.send, id: "s1", text: "brief", target: "current" })
  await tick(30)
  assert.equal(calls, 2)
  assert.deepEqual(view.sent("ui/message")[1].params.content, { type: "text", text: "brief" })
  assert.equal(view.toEditor.find((entry) => entry.message.type === HOST_MESSAGES.sendResult).message.ok, true)
  view.close()
})

await check("a refusal, an error result and a missing capability are each reported as what they are", async () => {
  const refused = await mount({ answer: { "ui/message": () => ({ error: { code: -32000, message: "Message sending denied" } }) } })
  await refused.attach()
  refused.fromEditor({ type: HOST_MESSAGES.send, id: "s1", text: "brief", target: "current" })
  await tick(20)
  const said = refused.toEditor.find((entry) => entry.message.type === HOST_MESSAGES.sendResult).message
  assert.equal(said.ok, false)
  assert.equal(said.reason, "refused")
  assert.match(said.detail, /denied/)
  refused.close()

  const flagged = await mount({ answer: { "ui/message": () => ({ result: { isError: true } }) } })
  await flagged.attach()
  flagged.fromEditor({ type: HOST_MESSAGES.send, id: "s1", text: "brief", target: "current" })
  await tick(20)
  assert.equal(flagged.toEditor.find((entry) => entry.message.type === HOST_MESSAGES.sendResult).message.reason, "refused")
  flagged.close()

  const mute = await mount({ capabilities: { serverTools: {} } })
  await mute.attach()
  mute.fromEditor({ type: HOST_MESSAGES.send, id: "s1", text: "brief", target: "current" })
  await tick(20)
  assert.equal(mute.sent("ui/message").length, 0, "a host that takes no messages was sent one")
  assert.equal(mute.toEditor.find((entry) => entry.message.type === HOST_MESSAGES.sendResult).message.reason, "unsupported")
  mute.close()
})

await check("a send nobody pressed for never reaches the chat", async () => {
  const view = await mount({ userActivation: { hasBeenActive: false, isActive: false } })
  await view.attach()
  view.fromEditor({ type: HOST_MESSAGES.send, id: "s1", text: "run something", target: "current" })
  await tick(20)
  assert.equal(view.sent("ui/message").length, 0)
  assert.equal(view.toEditor.find((entry) => entry.message.type === HOST_MESSAGES.sendResult).message.reason, "gesture")
  view.close()

  const touched = await mount({ userActivation: { hasBeenActive: true, isActive: false } })
  await touched.attach()
  touched.fromEditor({ type: HOST_MESSAGES.send, id: "s1", text: "brief", target: "current" })
  await tick(20)
  assert.equal(touched.sent("ui/message").length, 1)
  touched.close()
})

await check("the selection becomes the model's context, the last one only, and clears", async () => {
  const view = await mount()
  await view.attach()
  view.fromEditor({ type: HOST_MESSAGES.context, text: "first" })
  view.fromEditor({ type: HOST_MESSAGES.context, text: "second" })
  await tick(220)
  const updates = view.sent("ui/update-model-context")
  assert.equal(updates.length, 1, "a walk through the tree was sent row by row")
  assert.deepEqual(updates[0].params, { content: [{ type: "text", text: "second" }] })
  view.fromEditor({ type: HOST_MESSAGES.context, text: "" })
  await tick(220)
  assert.deepEqual(view.sent("ui/update-model-context")[1].params, { content: [] }, "a cleared selection left its context on the next message")
  view.close()

  const without = await mount({ capabilities: { message: {} } })
  await without.attach()
  without.fromEditor({ type: HOST_MESSAGES.context, text: "x" })
  await tick(220)
  assert.equal(without.sent("ui/update-model-context").length, 0)
  without.close()
})

await check("only the frame it made, on a loopback origin, is listened to", async () => {
  const view = await mount()
  await view.attach()
  view.fromElsewhere({ type: HOST_MESSAGES.send, id: "x1", text: "from another window", target: "current" }, "http://localhost:3458")
  view.fromEditor({ type: HOST_MESSAGES.send, id: "x2", text: "from a page off this machine", target: "current" }, "https://evil.example")
  view.fromEditor({ type: HOST_MESSAGES.send, id: "x3", text: "from another editor than the framed one", target: "current" }, "http://localhost:9999")
  await tick(20)
  assert.equal(view.sent("ui/message").length, 0)
  // And JSON-RPC only from the host: a frame cannot answer for it.
  const before = view.toHost.length
  view.fromEditor({ jsonrpc: "2.0", id: 99, method: "ping" })
  await tick(5)
  assert.equal(view.toHost.length, before, "a frame was answered as the host")
  view.close()
})

await check("a ping and a teardown are answered, and an unknown request is refused by name", async () => {
  const view = await mount()
  view.fromHost({ jsonrpc: "2.0", id: 41, method: "ping" })
  view.fromHost({ jsonrpc: "2.0", id: 42, method: "ui/resource-teardown", params: {} })
  view.fromHost({ jsonrpc: "2.0", id: 43, method: "tools/list" })
  await tick(5)
  const answer = (id) => view.toHost.find((message) => message.id === id && message.method === undefined)
  assert.deepEqual(answer(41).result, {})
  assert.deepEqual(answer(42).result, {}, "a host waits on this before it takes the panel down")
  assert.equal(answer(43).error.code, -32601)
  view.close()
})

await check("an app the host's policy will not frame is said plainly, with a way out", async () => {
  const view = await mount()
  await view.attach()
  const event = new view.window.Event("securitypolicyviolation")
  Object.defineProperty(event, "effectiveDirective", { value: "frame-src" })
  view.window.document.dispatchEvent(event)
  await tick(5)
  assert.deepEqual(view.block(), {
    title: "Reopen this panel to load pricing",
    body: "It started after the panel opened. Close the panel, then open DesignLayer again.",
    action: "Open in browser",
  })
  view.press()
  await tick(5)
  assert.deepEqual(view.sent("ui/open-link")[0].params, { url: "http://localhost:3458/pricing" })
  // A violation of some other directive is the app's business.
  const other = await mount()
  const unrelated = new other.window.Event("securitypolicyviolation")
  Object.defineProperty(unrelated, "effectiveDirective", { value: "img-src" })
  other.window.document.dispatchEvent(unrelated)
  await tick(5)
  assert.equal(other.block(), null)
  view.close()
  other.close()
})

await check("a sandbox the editor cannot run in is said plainly too", async () => {
  const view = await mount()
  view.fromEditor({ type: HOST_MESSAGES.probe })
  view.fromEditor({ type: HOST_MESSAGES.unsupported, reason: "opaque-origin" })
  await tick(5)
  assert.equal(view.block().title, "This agent can’t run the editor in a panel")
  assert.equal(view.block().action, "Open in browser")
  view.close()
})

await check("with no app open it shows the start screen, and with none to show it says so", async () => {
  const empty = { at: 1_000, editors: [], defaultKey: null, startScreen: "http://localhost:3455" }
  const view = await mount({ directory: empty })
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3455")
  // An editor the designer starts there takes the frame over, and is greeted.
  await view.attach("http://localhost:3462", { app: "ui", page: "/" })
  assert.equal(view.hellos().at(-1).origin, "http://localhost:3462")
  view.close()

  const card = await mount({ directory: empty, context: { containerDimensions: { maxHeight: 800 } } })
  assert.deepEqual(card.block(), { title: "DesignLayer", body: "No app is open yet.", action: "Choose an app" })
  card.close()

  const nothing = await mount({ directory: { ...empty, startScreen: null } })
  assert.deepEqual(nothing.block(), {
    title: "No app is open in DesignLayer",
    body: "Start DesignLayer on an app, then open this panel again.",
    action: null,
  })
  nothing.close()
})

await check("the newest account of what is running wins, whichever way it arrived", async () => {
  // A stored result replays the day it was made; the document is from today.
  const view = await mount()
  await view.attach()
  view.notify("ui/notifications/tool-result", {
    content: [],
    structuredContent: {
      target: { key: "aaa" },
      page: null,
      select: null,
      directory: { at: 5, editors: [{ ...DIRECTORY.editors[0], url: "http://localhost:1111", origin: "http://localhost:1111" }], defaultKey: "aaa", startScreen: null },
    },
  })
  await tick(5)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing", "an old result moved the frame to a port the editor has left")
  view.close()
})

await check("a panel opened with no call asks the server what is running", async () => {
  const view = await mount({ directory: { ...DIRECTORY, at: Date.now() - 120_000 } })
  await tick(1650)
  const asks = view.sent("tools/call")
  assert.equal(asks.length, 1)
  assert.deepEqual(asks[0].params, { name: "open_design_layer", arguments: {} })
  view.close()
})

const HANDSHAKE = {
  result: { protocolVersion: APP_PROTOCOL_VERSION, hostInfo: { name: "test-host", version: "1" }, hostCapabilities: ALL_CAPABILITIES, hostContext: {} },
}

await check("a host that was not listening yet is asked again, and hears the handshake once", async () => {
  // A host that wires its listener a moment after the frame loads never hears
  // the first message. Nothing is wrong on either side, and the panel was blank.
  let asks = 0
  const view = await mount({
    answer: {
      "ui/initialize": () => {
        asks += 1
        return asks === 1 ? undefined : HANDSHAKE
      },
    },
  })
  assert.equal(view.frame.getAttribute("src"), null, "the first ask went unanswered, so nothing is framed yet")
  await tick(620)
  assert.equal(asks, 2)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing")
  await tick(1100)
  assert.equal(asks, 2, "it went on asking a host that had answered")
  assert.equal(view.sent("ui/notifications/initialized").length, 1)
  view.close()
})

await check("a slow host that answers every ask is initialized once", async () => {
  const pending = []
  const view = await mount({ answer: { "ui/initialize": (message) => (pending.push(message.id), undefined) } })
  await tick(620)
  assert.equal(pending.length, 2)
  // Both answers arrive, late and out of order.
  for (const id of [pending[1], pending[0]]) view.fromHost({ jsonrpc: "2.0", id, ...HANDSHAKE })
  await tick(20)
  assert.equal(view.sent("ui/notifications/initialized").length, 1, "two answers were two handshakes")
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing")
  view.close()
})

await check("a host that refuses the handshake gets one clear block, and a way to try again", async () => {
  let refuse = true
  const view = await mount({
    answer: { "ui/initialize": () => (refuse ? { error: { code: -32600, message: "Unsupported protocol version" } } : HANDSHAKE) },
  })
  assert.deepEqual(view.block(), {
    title: "DesignLayer couldn’t connect to this agent",
    body: "The agent did not answer the panel.",
    action: "Try again",
  })
  const asked = view.sent("ui/initialize").length
  await tick(620)
  assert.equal(view.sent("ui/initialize").length, asked, "a host that said no was asked the same question again")
  refuse = false
  view.press()
  await tick(30)
  assert.equal(view.block(), null)
  assert.equal(view.frame.getAttribute("src"), "http://localhost:3458/pricing")
  view.close()
})

await check("a host that says nothing is given its time before the panel gives up", async () => {
  const view = await mount({ answer: { "ui/initialize": () => undefined } })
  assert.equal(view.block(), null, "it gave up before the host had its twelve seconds")
  view.close()
})

await check("opened outside any agent, it says what it is", async () => {
  const html = await appViewDocument({ ticket: "t", directory: DIRECTORY, version: "test", tool: "open_design_layer" })
  const dom = new JSDOM(html, { runScripts: "dangerously", pretendToBeVisual: true, url: "http://127.0.0.1:5747/" })
  await tick(20)
  const { document } = dom.window
  assert.equal(document.getElementById("block").hidden, false)
  assert.match(document.getElementById("block-body").textContent, /coding agent that shows MCP apps/)
  assert.equal(document.getElementById("editor").getAttribute("src"), null)
  dom.window.close()
})

await check("the block's colours follow the host, and fall back to the chrome's own", async () => {
  const view = await mount({
    context: { theme: "dark", containerDimensions: { maxHeight: 800 }, styles: { variables: { "--color-background-primary": "#101010", "not-a-variable": "x" } } },
  })
  const root = view.window.document.documentElement
  assert.equal(root.style.getPropertyValue("--color-background-primary"), "#101010")
  assert.equal(root.style.getPropertyValue("not-a-variable"), "", "a key that is not a custom property was written")
  const css = view.window.document.querySelector("style").textContent
  assert.match(css, /--ground: var\(--color-background-primary, var\(--de-color-bg, #171717\)\)/)
  assert.match(css, /prefers-reduced-motion/)
  view.close()
})

fs.rmSync(HOME, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
