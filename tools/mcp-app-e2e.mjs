#!/usr/bin/env node
/**
 * Real-browser check of DesignLayer as an MCP App: the editor in a coding
 * agent's panel, sends into the chat, and the agent driving the editor back.
 *
 *   node tools/mcp-app-e2e.mjs
 *   node tools/mcp-app-e2e.mjs --hub               # MCP served by a start screen
 *   node tools/mcp-app-e2e.mjs --only send-new
 *   node tools/mcp-app-e2e.mjs --only panel,narrow  # several, in their usual order
 *   node tools/mcp-app-e2e.mjs --headed --keep     # leave it up to look at
 *   node tools/mcp-app-e2e.mjs --shots             # a picture of each scenario
 *
 * Nothing on this machine is touched. The tool stands up its own app (a folder
 * of plain HTML on a free port), its own editor on free ports under a HOME of
 * its own, and a stand-in agent host, and tears all of it down.
 *
 * By default the editor serves MCP itself, as one started by hand does.
 * `--hub` is the other shape, and the usual one: a start screen serves the
 * endpoint and the editor relays to it, so the panel's document is written by
 * one process and its ticket is checked by another.
 *
 * ## The stand-in host
 *
 * It does what a web host of MCP apps does, with the parts that decide whether
 * the panel works kept real:
 *
 *  - it connects to the editor's MCP endpoint as a client that advertises the
 *    extension, lists the tools, and reads the `ui://` resource;
 *  - it serves that document from an origin of its own with the
 *    Content-Security-Policy the spec derives from the resource's `_meta`, in
 *    a sandboxed frame, so a frame the policy does not allow is really blocked
 *    and the editor really runs under the sandbox it inherits;
 *  - it answers the view's JSON-RPC over `postMessage`: the handshake, the
 *    tool input and result, `ui/message`, `ui/update-model-context`,
 *    `ui/open-link`, `ui/request-display-mode`, and `tools/call` proxied to
 *    the endpoint.
 *
 * It is not the reference host. `--sdk <node_modules>` swaps its hand-written
 * bridge for the official one (`@modelcontextprotocol/ext-apps`'s `AppBridge`,
 * which validates every message against the spec's schemas) when a folder
 * holding that package is given; the package is not a dependency of this one.
 *
 * ## Scenarios
 *
 *   panel        the view fills a panel: the editor loads in it, attaches, and
 *                opens with the inspector alone.
 *   narrow       a panel as wide as a real side panel (620px): the toolbar is
 *                clear of the inspector on every load, and the inspector's
 *                three tabs fit its 236px whole (at a count of 12 only Design
 *                system may give way, to an ellipsis).
 *   light-host   the same panel in a light agent: the chrome opens light with
 *                no press, follows the host's switch, and once the designer
 *                presses the theme button that choice wins, over a reload too.
 *   late-host    a host that starts listening after the view has loaded: the
 *                view asks again and the panel still comes up.
 *   select       the agent calls open_design_layer with a selector: the element
 *                is selected, and get_selection says so.
 *   context      the designer selects on the canvas: the host is handed the
 *                selection as context for the next message, and the keyboard
 *                follows the press into the frame.
 *   send-current a note, then Send to agent: one user message in the chat.
 *   send-new     Send to set to New chat: the host is asked for a new chat and
 *                the editor says where the send landed.
 *   no-chat      a panel the agent gave no way to post: the send is queued and
 *                the editor says to paste it into the chat.
 *   navigate     the agent asks for another page: the editor goes there.
 *   inline       the view is a chat message: a card first, the editor on a press.
 *   policy       a host whose policy drops wildcard ports: still frames.
 *   blocked      a policy without the editor's port: the view says to reopen.
 *   opaque       a sandbox with no origin: the view offers a browser instead.
 *   hostile      a page that frames the editor with a forged ticket: refused,
 *                and told nothing.
 *   tab          the editor in a plain tab: no panel, the queue's send, and the
 *                same default panels.
 *
 * Needs the globally installed Playwright, like tools/clipboard-e2e.mjs. A
 * failure leaves a screenshot in `.harness/mcp-app-e2e/` (gitignored), and
 * `--shots` leaves one of every scenario as it ended.
 */

import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { chromium } from "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright/index.mjs"

const ROOT = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
const SHOTS = path.join(ROOT, ".harness", "mcp-app-e2e")
const SCENARIOS = [
  "panel", "narrow", "light-host", "late-host", "select", "context", "send-current", "send-new", "no-chat", "navigate", "inline", "policy", "blocked",
  "opaque", "hostile", "tab",
]
const APP_URI = "ui://designlayer/editor.html"
const NOTE = "Make the heading larger"

const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
// A comma list runs those scenarios in their usual order, which is how a
// failure that needs an earlier scenario is narrowed down.
const only = option("--only")?.split(",").filter(Boolean) ?? null
const sdkDir = option("--sdk")
const headed = args.includes("--headed")
const keep = args.includes("--keep")
const hubMode = args.includes("--hub")
const shots = args.includes("--shots")

const unknown = only?.find((name) => !SCENARIOS.includes(name))
if (unknown) {
  console.error(`unknown scenario "${unknown}"; one of ${SCENARIOS.join(", ")}`)
  process.exit(2)
}

/* ---------- processes ---------- */

const children = []
const servers = []
let tmpDir = null
let browser = null
let startScreen = null

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, "127.0.0.1", () => {
      servers.push(server)
      resolve(server.address().port)
    })
  })
}

async function waitHttp(url, child, label, timeout = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (child.exitCode !== null) throw new Error(`${label} exited early:\n${child.log.slice(-2000)}`)
    const ok = await new Promise((resolve) => {
      http.get(url, (res) => (res.resume(), resolve(res.statusCode < 500))).on("error", () => resolve(false))
    })
    if (ok) return
    await sleep(200)
  }
  throw new Error(`${label} did not answer at ${url} within ${timeout}ms:\n${child.log.slice(-2000)}`)
}

async function cleanup() {
  await browser?.close().catch(() => {})
  startScreen?.close()
  for (const server of servers) {
    server.closeAllConnections()
    server.close()
  }
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode) continue
    try { process.kill(-child.pid, "SIGTERM") } catch {}
  }
  await sleep(400)
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode) continue
    try { process.kill(-child.pid, "SIGKILL") } catch {}
  }
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => { await cleanup(); process.exit(130) })
}

/* ---------- the app under the editor ---------- */

const PAGE = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #111; background: #fff; }
  main { max-width: 640px; margin: 0 auto; padding: 48px 24px; }
  h1 { font-size: 32px; margin: 0 0 12px; }
  .cta { margin-top: 24px; padding: 10px 16px; border: 0; border-radius: 8px; background: #2b59ff; color: #fff; font: inherit; }
</style></head>
<body><main>${body}</main></body></html>
`

async function startApp() {
  const site = path.join(tmpDir, "site")
  fs.mkdirSync(site, { recursive: true })
  fs.writeFileSync(
    path.join(site, "index.html"),
    PAGE("Plans", `<section class="hero"><h1 id="title">Plans for every team</h1><p id="lede">Start free, upgrade when you grow.</p><button id="cta" class="cta" type="button">Start trial</button></section>`)
  )
  fs.writeFileSync(
    path.join(site, "pricing.html"),
    PAGE("Pricing", `<section class="pricing"><h1 id="price-title">Pricing</h1><p id="price">$12 per seat</p></section>`)
  )
  const port = await listen((req, res) => {
    const name = new URL(req.url, "http://app").pathname.replace(/^\/+/, "") || "index.html"
    const file = path.join(site, path.normalize(name))
    if (!file.startsWith(site) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found")
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(fs.readFileSync(file))
  })
  return { site, port }
}

/**
 * A start screen in this process, serving MCP on a free port with "Stay on
 * between apps" on, so it hosts before any editor exists. This process's HOME
 * is the tool's own from here on: the screen reads the registry and the
 * ticket's secret from the state folder under it, as the editor below does.
 */
async function startHub(home) {
  process.env.HOME = home
  const { createStartScreen } = await import("../runtime/start-screen.mjs")
  const port = await freePort()
  startScreen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, mcp: { file: path.join(home, "mcp.json"), port } })
  const stay = await fetch(new URL("api/mcp/stay", startScreen.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-designlayer-token": startScreen.mcpToken },
    body: JSON.stringify({ on: true }),
  })
  if (!stay.ok) throw new Error(`the start screen did not take the MCP endpoint (${stay.status})`)
  return { url: startScreen.url, token: startScreen.mcpToken, port }
}

/**
 * A private editor on free ports, under a HOME of its own: its registry entry,
 * its ticket secret and its state stay out of the real folder, and no editor
 * already running is touched. It serves MCP itself, as an editor started by
 * hand does, unless `hub` names a start screen that serves it.
 */
async function startEditor(app, home, hub = null) {
  const ports = { proxy: await freePort(), ws: await freePort(), mcp: hub ? hub.port : await freePort() }
  const config = path.join(tmpDir, "designlayer.config.mjs")
  fs.writeFileSync(config, `export default {
  projectRoot: ${JSON.stringify(app.site)},
  host: { framework: "html" },
  app: { port: ${app.port}, open: false },
  ports: { proxy: ${ports.proxy}, ws: ${ports.ws}, mcp: ${ports.mcp} },
}
`)
  const child = spawn(process.execPath, ["cli.mjs", "--config", config, "--no-start", "--no-open", String(app.port)], {
    cwd: ROOT,
    detached: true,
    env: {
      ...process.env,
      HOME: home,
      DESIGNLAYER_DESK_LABEL: "",
      DESIGNLAYER_CHOOSER_URL: hub ? hub.url : "",
      // Its own token, bound to its folder, as an editor the screen starts gets.
      DESIGNLAYER_MCP_TOKEN: hub ? startScreen.editorToken({ projectRoot: app.site }) : "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.log = ""
  child.stdout.on("data", (chunk) => (child.log += chunk))
  child.stderr.on("data", (chunk) => (child.log += chunk))
  children.push(child)
  await waitHttp(`http://127.0.0.1:${ports.proxy}/`, child, "designlayer proxy")
  // The endpoint binds a beat after the proxy; wait for its line, not a guess.
  const start = Date.now()
  while (!/MCP http:\/\/127\.0\.0\.1:\d+\/mcp/.test(child.log)) {
    if (child.exitCode !== null || Date.now() - start > 20000) throw new Error(`the MCP endpoint did not start:\n${child.log.slice(-2000)}`)
    await sleep(100)
  }
  return { url: `http://localhost:${ports.proxy}`, origin: `http://localhost:${ports.proxy}`, mcp: `http://127.0.0.1:${ports.mcp}/mcp`, ports, child, home }
}

/* ---------- an MCP client, as a host is one ---------- */

function mcpClient(url, { showsApps = true } = {}) {
  let session = null
  let id = 0
  async function rpc(method, params, notification = false) {
    const body = notification ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id: (id += 1), method, params }
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) },
      body: JSON.stringify(body),
    })
    session = response.headers.get("mcp-session-id") ?? session
    if (response.status === 202) return null
    const payload = await response.json()
    if (payload.error) throw Object.assign(new Error(payload.error.message), { code: payload.error.code })
    return payload.result
  }
  return {
    async connect() {
      const result = await rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: showsApps ? { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } : {},
        clientInfo: { name: "mcp-app-e2e", version: "1" },
      })
      await rpc("notifications/initialized", undefined, true)
      return result
    },
    tools: () => rpc("tools/list").then((result) => result.tools),
    read: (uri) => rpc("resources/read", { uri }),
    call: (name, input = {}) => rpc("tools/call", { name, arguments: input }),
  }
}

/* ---------- the stand-in host ---------- */

/**
 * The policy a host builds from a resource's `_meta.ui.csp`, as the spec
 * writes it out ("CSP Construction from Metadata").
 */
function policyFor(csp = {}, { dropWildcardPorts = false, without = null } = {}) {
  const list = (values) => (Array.isArray(values) ? values : [])
  let frames = list(csp.frameDomains)
  // A host that takes only bare origins with a literal port.
  if (dropWildcardPorts) frames = frames.filter((origin) => !origin.endsWith(":*"))
  if (without) frames = frames.filter((origin) => !origin.endsWith(`:${without}`) && !origin.endsWith(":*"))
  const resources = list(csp.resourceDomains).join(" ")
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' ${resources}`,
    `style-src 'self' 'unsafe-inline' ${resources}`,
    `connect-src 'self' ${list(csp.connectDomains).join(" ")}`,
    `img-src 'self' data: ${resources}`,
    `font-src 'self' ${resources}`,
    `media-src 'self' data: ${resources}`,
    `frame-src ${frames.join(" ") || "'none'"}`,
    "object-src 'none'",
    `base-uri ${list(csp.baseUriDomains).join(" ") || "'self'"}`,
  ].join("; ")
}

/** The host page's own script: the host half of the MCP Apps bridge, by hand. */
function hostScript(options) {
  const frame = document.getElementById("panel")
  const log = { rpc: [], messages: [], contexts: [], links: [], sizes: [], modes: [], calls: [], initializedAt: 0 }
  let initialized = false
  const queued = []
  const post = (message) => frame.contentWindow.postMessage(message, "*")
  const notify = (method, params) => {
    if (initialized) post({ jsonrpc: "2.0", method, params })
    else queued.push({ method, params })
  }

  const hear = async (event) => {
    if (event.source !== frame.contentWindow) return
    const message = event.data
    if (!message || message.jsonrpc !== "2.0") return
    log.rpc.push(message)
    const reply = (result) => post({ jsonrpc: "2.0", id: message.id, result })
    const refuse = (code, text) => post({ jsonrpc: "2.0", id: message.id, error: { code, message: text } })
    switch (message.method) {
      case "ui/initialize":
        reply({
          protocolVersion: "2026-01-26",
          hostInfo: { name: "mcp-app-e2e", version: "1" },
          hostCapabilities: options.capabilities,
          hostContext: options.context,
        })
        break
      case "ui/notifications/initialized":
        initialized = true
        log.initializedAt = performance.now()
        for (const entry of queued.splice(0)) post({ jsonrpc: "2.0", method: entry.method, params: entry.params })
        break
      case "ui/message": {
        log.messages.push(message.params)
        if (options.refuseMessages) refuse(-32000, "Message sending denied")
        else if (message.params && message.params._meta && message.params._meta["com.google.antigravity/message"] && options.startsChats) {
          reply({ _meta: { "com.google.antigravity/message": { conversationId: `conv-${log.messages.length}` } } })
        } else reply({})
        break
      }
      case "ui/update-model-context":
        log.contexts.push(message.params)
        reply({})
        break
      case "ui/open-link":
        log.links.push(message.params.url)
        reply({})
        break
      case "ui/request-display-mode":
        log.modes.push(message.params.mode)
        reply({ mode: "inline" })
        break
      case "ui/notifications/size-changed":
        log.sizes.push(message.params)
        // A host that sizes the frame to its content, as an inline one does.
        if (options.inline && typeof message.params.height === "number") frame.style.height = `${message.params.height}px`
        break
      case "tools/call":
        log.calls.push(message.params)
        reply(await window.__mcpCall(message.params.name, message.params.arguments || {}))
        break
      case "ping":
        reply({})
        break
      default:
        if (message.id !== undefined) refuse(-32601, `Method not found: ${message.method}`)
    }
  }

  // A host listens before it loads the view. `lateBy` is the one that does
  // not: its listener goes on after the view has already said its first word.
  if (options.lateBy) {
    frame.src = frame.dataset.src
    setTimeout(() => window.addEventListener("message", hear), options.lateBy)
  } else {
    window.addEventListener("message", hear)
    frame.src = frame.dataset.src
  }

  window.__host = {
    log,
    toolInput: (input) => notify("ui/notifications/tool-input", { arguments: input }),
    toolResult: (result) => notify("ui/notifications/tool-result", result),
    contextChanged: (context) => notify("ui/notifications/host-context-changed", context),
    ping: () => post({ jsonrpc: "2.0", id: "host-ping", method: "ping" }),
  }
}

/** The host page's script when the official SDK's `AppBridge` does the talking. */
async function sdkHostScript(options) {
  const { AppBridge, PostMessageTransport } = window.__ExtApps
  const frame = document.getElementById("panel")
  const log = { rpc: [], messages: [], contexts: [], links: [], sizes: [], modes: [], calls: [], initializedAt: 0, errors: [] }
  // No MCP client is handed over: the handlers below do the proxying, so the
  // bridge's part is the wire format and its schema checks, which is the point.
  const bridge = new AppBridge(null, { name: "mcp-app-e2e", version: "1" }, options.capabilities, { hostContext: options.context })
  window.addEventListener("message", (event) => {
    if (event.source === frame.contentWindow && event.data && event.data.jsonrpc === "2.0") log.rpc.push(event.data)
  })
  bridge.onerror = (error) => log.errors.push(String(error && error.message))
  bridge.onmessage = async (params) => {
    log.messages.push(params)
    if (options.refuseMessages) return { isError: true }
    const meta = params._meta && params._meta["com.google.antigravity/message"]
    return meta && options.startsChats ? { _meta: { "com.google.antigravity/message": { conversationId: `conv-${log.messages.length}` } } } : {}
  }
  bridge.onupdatemodelcontext = async (params) => {
    log.contexts.push(params)
    return {}
  }
  bridge.onopenlink = async ({ url }) => {
    log.links.push(url)
    return {}
  }
  bridge.onrequestdisplaymode = async ({ mode }) => {
    log.modes.push(mode)
    return { mode: "inline" }
  }
  bridge.onsizechange = (params) => {
    log.sizes.push(params)
    if (options.inline && typeof params.height === "number") frame.style.height = `${params.height}px`
  }
  bridge.oncalltool = async (params) => {
    log.calls.push(params)
    return window.__mcpCall(params.name, params.arguments || {})
  }
  const ready = new Promise((resolve) => {
    bridge.oninitialized = () => {
      log.initializedAt = performance.now()
      resolve()
    }
  })
  await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow))
  // Listening first, then the view: the order a host built on the SDK keeps.
  frame.src = frame.dataset.src
  window.__host = {
    log,
    toolInput: (input) => ready.then(() => bridge.sendToolInput({ arguments: input })),
    toolResult: (result) => ready.then(() => bridge.sendToolResult(result)),
    contextChanged: (context) => ready.then(() => bridge.setHostContext({ ...options.context, ...context })),
    ping: () => {},
  }
}

let sdkBundle = null

/** The official bridge, bundled for the host page, when `--sdk` names where it is. */
async function loadSdk() {
  if (!sdkDir || sdkBundle !== null) return sdkBundle
  const { build } = await import("esbuild")
  const result = await build({
    stdin: {
      contents: `import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge"; window.__ExtApps = { AppBridge, PostMessageTransport }`,
      resolveDir: path.resolve(sdkDir, ".."),
      loader: "js",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
    logLevel: "silent",
    nodePaths: [path.resolve(sdkDir)],
  })
  sdkBundle = result.outputFiles[0].text
  return sdkBundle
}

/**
 * Two origins, as the spec asks of a web host: the host page on one, the view
 * on another, with the policy on the view's own response.
 */
async function startHost() {
  const views = new Map()
  const viewPort = await listen((req, res) => {
    const url = new URL(req.url, "http://view")
    const view = views.get(url.searchParams.get("id"))
    if (!view) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": view.policy, "cache-control": "no-store" })
    res.end(view.html)
  })
  const pages = new Map()
  const hostPort = await listen(async (req, res) => {
    const url = new URL(req.url, "http://host")
    if (url.pathname === "/sdk.js") {
      res.writeHead(200, { "content-type": "text/javascript" }).end(await loadSdk())
      return
    }
    const page = pages.get(url.searchParams.get("id"))
    if (!page) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page)
  })
  let next = 0
  return {
    origin: `http://127.0.0.1:${hostPort}`,
    viewOrigin: `http://127.0.0.1:${viewPort}`,
    /** A host page framing one read of the resource; returns the page's URL. */
    page({ resource, options, policyOptions = {}, sandbox = "allow-scripts allow-same-origin allow-forms" }) {
      next += 1
      const id = String(next)
      const content = resource.contents[0]
      views.set(id, { html: content.text, policy: policyFor(content._meta?.ui?.csp, policyOptions) })
      const allow = content._meta?.ui?.permissions?.clipboardWrite ? "clipboard-write" : ""
      const height = options.inline ? "150px" : "100%"
      const script = sdkDir
        ? `<script src="/sdk.js"></script><script>(${sdkHostScript.toString()})(${JSON.stringify(options)})</script>`
        : `<script>(${hostScript.toString()})(${JSON.stringify(options)})</script>`
      pages.set(id, `<!doctype html>
<html class="${options.context?.theme === "light" ? "light" : ""}"><head><meta charset="utf-8"><title>mcp-app-e2e host</title>
<style>
  html, body { height: 100%; margin: 0; background: #0b0b0c; color: #ddd; font: 13px system-ui; }
  body { display: grid; grid-template-columns: 360px 1fr; }
  #chat { padding: 16px; border-right: 1px solid #222; overflow: auto; }
  /* The host in the theme it tells the view, so a picture shows the pair. */
  html.light, html.light body { background: #fff; color: #222; }
  html.light #chat { border-right-color: #ddd; }
  #pane { min-width: 0; min-height: 0; overflow: auto; }
  #panel { display: block; width: 100%; height: ${height}; border: 0; }
</style></head>
<body>
<section id="chat">chat</section>
<section id="pane"><iframe id="panel" sandbox="${sandbox}" allow="${allow}" data-src="http://127.0.0.1:${viewPort}/?id=${id}"></iframe></section>
${script}
</body></html>
`)
      return `http://127.0.0.1:${hostPort}/?id=${id}`
    },
    /** A page that is no host at all: it frames the editor and shows a ticket it made up. */
    hostile(editorUrl) {
      next += 1
      const id = String(next)
      pages.set(id, `<!doctype html><html><body style="margin:0">
<iframe id="victim" src="${editorUrl}" style="width:100vw;height:100vh;border:0"></iframe>
<script>
  window.__heard = []
  const frame = document.getElementById("victim")
  addEventListener("message", (event) => { if (event.source === frame.contentWindow) window.__heard.push(event.data) })
  setInterval(() => {
    frame.contentWindow.postMessage({ type: "designlayer-host:hello", version: 1, ticket: "v1.9999999999.forged.signature", host: "evil", can: { message: true, context: true }, view: "panel" }, "*")
    frame.contentWindow.postMessage({ type: "designlayer-host:command", command: { kind: "select", selector: "#cta" } }, "*")
  }, 300)
</script></body></html>`)
      return `http://127.0.0.1:${hostPort}/?id=${id}`
    },
  }
}

/* ---------- reading the page ---------- */

class Fail extends Error {}

const CAPABILITIES = { message: { text: {} }, updateModelContext: { text: {} }, openLinks: {}, serverTools: {} }

/** The view's frame and the editor's frame inside it, once each is there. */
async function framesOf(page, editor, { timeout = 30000 } = {}) {
  const start = Date.now()
  for (;;) {
    const view = page.frames().find((frame) => frame.parentFrame() === page.mainFrame())
    const inner = view ? page.frames().find((frame) => frame.parentFrame() === view && frame.url().startsWith(editor.origin)) : null
    if (view && inner) return { view, inner }
    if (Date.now() - start > timeout) throw new Fail(`the editor's frame did not appear (${await describeView(page, view)})`)
    await sleep(100)
  }
}

/** What the view shows and what the host heard, said the way a failure needs it. */
async function describeView(page, view) {
  if (!view) return "the view did not load"
  const shown = await view
    .evaluate(() => ({
      view: document.documentElement.getAttribute("data-view"),
      bridge: document.documentElement.getAttribute("data-bridge"),
      block: document.getElementById("block").hidden ? null : document.getElementById("block-title").textContent,
      frame: document.getElementById("editor").getAttribute("src"),
    }))
    .catch((error) => ({ unreachable: error.message }))
  const heard = await page
    .evaluate(() => ({
      methods: window.__host.log.rpc.map((message) => message.method ?? `answer ${message.id}`),
      errors: window.__host.log.errors ?? [],
    }))
    .catch(() => null)
  return `view ${JSON.stringify(shown)}; host heard ${JSON.stringify(heard)}`
}

async function booted(frame, timeout = 45000) {
  await frame.waitForFunction(() => window.__designlayer?.boot === "attached", null, { timeout }).catch(async () => {
    const phase = await frame.evaluate(() => window.__designlayer?.boot ?? "no editor").catch(() => "unreachable")
    throw new Fail(`the editor did not boot in the frame (${phase})`)
  })
}

const bridgeOf = (view) => view.evaluate(() => document.documentElement.getAttribute("data-bridge"))

async function bridgeOpen(view, timeout = 20000) {
  await view.waitForFunction(() => document.documentElement.getAttribute("data-bridge") === "open", null, { timeout }).catch(async () => {
    throw new Fail(`the bridge did not open (data-bridge=${await bridgeOf(view)})`)
  })
}

const hostLog = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__host.log)))

async function until(read, test, label, timeout = 15000) {
  const start = Date.now()
  for (;;) {
    const value = await read()
    if (test(value)) return value
    if (Date.now() - start > timeout) throw new Fail(`${label} (last: ${JSON.stringify(value).slice(0, 300)})`)
    await sleep(100)
  }
}

const toastsIn = (frame) =>
  frame.evaluate(() =>
    [...(document.getElementById("designlayer-toaster")?.shadowRoot?.querySelectorAll("[data-sonner-toast]") ?? [])].map((toast) =>
      toast.textContent.trim()
    )
  )

const editorTab = (frame, label) => frame.locator("[data-designlayer] [role=tab]", { hasText: label }).first()

/** Which of the editor's two panels take room, read off what the shell wrote. */
const panelsOf = (frame) =>
  frame.evaluate(() => {
    const style = document.documentElement.style
    return { left: style.getPropertyValue("--de-left"), right: style.getPropertyValue("--de-right") }
  })

/** A note pinned on the heading, through the editor's own controls. */
async function pinNote(frame, text = NOTE) {
  await frame.locator('[data-designlayer] button[aria-label="Notes"]').click()
  await frame.locator("#title").click()
  const field = frame.locator('textarea[placeholder="What should change?"]')
  await field.waitFor({ state: "visible", timeout: 5000 }).catch(() => {
    throw new Fail("no note composer opened on the heading")
  })
  await field.fill(text)
  await field.press("Enter")
}

/* ---------- scenarios ---------- */

const results = []

/** A picture of a moment inside a scenario, when `--shots` asks for pictures. */
async function snap(page, name) {
  if (!shots) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

async function run(name, body) {
  if (only && !only.includes(name)) return
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const problems = []
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`))
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text().slice(0, 300)}`)
  })
  const started = Date.now()
  try {
    const detail = await body(page, context)
    if (shots) {
      fs.mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
    }
    results.push({ name, ok: true, ms: Date.now() - started, detail })
    console.log(`  ok   ${name}${detail ? `  (${detail})` : ""}`)
  } catch (error) {
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }).catch(() => {})
    // The last of the wire, and what the bridge complained of: most failures
    // here are one message the other side did not like.
    const wire = await page
      .evaluate(() => ({ last: window.__host.log.rpc.slice(-4), errors: window.__host.log.errors ?? [] }))
      .catch(() => null)
    if (wire) problems.push(`wire: ${JSON.stringify(wire).slice(0, 900)}`)
    results.push({ name, ok: false, ms: Date.now() - started, detail: error.message })
    console.log(`  FAIL ${name}\n       ${error.message}${problems.length ? `\n       ${problems.join("\n       ")}` : ""}`)
    if (!(error instanceof Fail)) console.log(error.stack)
  } finally {
    if (!keep) await context.close()
  }
}

async function main() {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-mcp-app-e2e-")))
  const home = path.join(tmpDir, "home")
  fs.mkdirSync(home, { recursive: true })
  // Before HOME moves: the browser is found under the real one.
  browser = await chromium.launch({ headless: !headed })
  const app = await startApp()
  const hub = hubMode ? await startHub(home) : null
  const editor = await startEditor(app, home, hub)
  const host = await startHost()

  const client = mcpClient(editor.mcp)
  const initialized = await client.connect()
  const tools = await client.tools()

  console.log(
    `\nDesignLayer as an MCP App  (${sdkDir ? "official AppBridge" : "stand-in host"}; MCP served by ${hub ? "a start screen" : "the editor"}; editor ${editor.url}; MCP ${editor.mcp})`
  )

  /** A host page on a fresh read of the resource, with the MCP proxy wired. */
  async function open(page, { options = {}, policyOptions, sandbox, input = {}, call = true } = {}) {
    const resource = await client.read(APP_URI)
    await page.exposeFunction("__mcpCall", (name, toolInput) => client.call(name, toolInput))
    const merged = { capabilities: CAPABILITIES, context: { theme: "dark" }, ...options }
    await page.goto(host.page({ resource, options: merged, policyOptions, sandbox }))
    await page.waitForFunction(() => Boolean(window.__host))
    if (call) {
      // The host does what a host does when the tool runs: hands the view the
      // call's input, then its result.
      const result = await client.call("open_design_layer", input)
      await page.evaluate(([toolInput, toolResult]) => {
        window.__host.toolInput(toolInput)
        window.__host.toolResult(toolResult)
      }, [input, result])
      return { resource, result }
    }
    return { resource, result: null }
  }

  await run("panel", async (page) => {
    if (!initialized.capabilities.resources) throw new Fail("the endpoint declares no resources capability")
    const tool = tools.find((entry) => entry.name === "open_design_layer")
    if (tool?._meta?.ui?.resourceUri !== APP_URI) throw new Fail("open_design_layer does not point at the ui:// resource")
    const started = Date.now()
    const { resource } = await open(page)
    const content = resource.contents[0]
    if (content.mimeType !== "text/html;profile=mcp-app") throw new Fail(`the resource is ${content.mimeType}`)
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    const ready = Date.now() - started
    const log = await hostLog(page)
    const methods = log.rpc.map((message) => message.method).filter(Boolean)
    if (methods[0] !== "ui/initialize") throw new Fail(`the view's first message was ${methods[0]}`)
    if (methods[1] !== "ui/notifications/initialized") throw new Fail(`after the handshake the view sent ${methods[1]}`)
    if (!(await view.evaluate(() => document.getElementById("block").hidden))) throw new Fail("a block is drawn over a live editor")
    // The inspector alone: the left panel takes no room until it is asked for.
    const panels = await panelsOf(inner)
    if (panels.left !== "0px") throw new Fail(`the left panel is open on arrival (${panels.left})`)
    if (!/^[1-9]\d*px$/.test(panels.right)) throw new Fail(`the inspector is not open on arrival (${panels.right})`)
    // And it comes back when asked.
    await inner.locator('[data-designlayer] button[aria-label="Show or hide left panel"]').click()
    await until(() => panelsOf(inner), (now) => /^[1-9]\d*px$/.test(now.left), "the left panel's button did not open it")
    return `editor ready in the panel after ${ready} ms`
  })

  await run("narrow", async (page, context) => {
    // A side panel, not a window. Antigravity's is 620px on a 1512px screen,
    // and at that width a bar centred on the window reaches under the
    // inspector unless it is clamped. The clamp once ran only on the bar's
    // first box, which is empty, and lost that race on most loads.
    const PANE = 620
    /*
     * Judged on what is PAINTED, every frame from the first.
     *
     * The bar is clamped by a ResizeObserver, which the browser runs after a
     * frame's layout and before its paint. A read from outside lands between
     * tasks, and one that lands after the bar gained its width but before that
     * frame's observers ran sees the unclamped stylesheet position, which is
     * never drawn. This check used to read the first box that had controls and
     * failed on exactly that: whenever the editor booted fast enough (a warm
     * editor, after an earlier scenario) the read fell inside the one frame.
     *
     * The sample is taken INSIDE the rendering step, from an observer that is
     * the last one the browser calls before it paints. A task queued from
     * requestAnimationFrame looked equivalent and was not: any task that ran
     * before it saw a layout no frame had drawn. The toolbar is filled in such
     * a task (it installs after `await hydrated` in `src/index.ts`, which can
     * resolve after the root is shown), so on a loaded machine about one boot
     * in five sampled the filled bar at the stylesheet spot, a frame before its
     * first observer report clamped it and before it was ever painted. A new
     * observer is made every frame because observers are called in the order
     * they were made: a fresh one comes after the bar's own, so it reads the
     * box that frame paints. Its first report of `<html>` always arrives, so
     * no element of ours is put into the editor's document.
     */
    await context.addInitScript(() => {
      if (window.top === window) return
      const painted = { frames: 0, under: [] }
      window.__barFrames = painted
      const sample = () => {
        const bar = document.querySelector(".de-toolbar")
        if (!bar || !bar.querySelector("button")) return
        const rect = bar.getBoundingClientRect()
        if (!rect.width) return
        painted.frames += 1
        const style = document.documentElement.style
        const left = parseFloat(style.getPropertyValue("--de-bar-left")) || 0
        const right = parseFloat(style.getPropertyValue("--de-bar-right")) || 0
        if (rect.left >= left && rect.right <= window.innerWidth - right) return
        const shown = getComputedStyle(bar)
        if (painted.under.length < 5) {
          painted.under.push({
            bar: [Math.round(rect.left), Math.round(rect.right)],
            inspector: window.innerWidth - right,
            opacity: Number(shown.opacity),
            visible: shown.visibility === "visible",
          })
        }
      }
      let last = null
      const tick = () => {
        last?.disconnect()
        last = new ResizeObserver(sample)
        last.observe(document.documentElement)
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await page.setViewportSize({ width: 360 + PANE, height: 900 })
    await open(page)
    const seen = []
    let frames = 0
    for (let load = 0; load < 3; load += 1) {
      const { view, inner } = await framesOf(page, editor)
      await inner.waitForFunction(() => !window.__before && window.__designlayer?.boot === "attached", null, { timeout: 45000 }).catch(() => {
        throw new Fail(`the editor did not boot on load ${load + 1}`)
      })
      await bridgeOpen(view)
      const read = () =>
        inner.evaluate(() => {
          const style = document.documentElement.style
          const bar = document.querySelector(".de-toolbar")
          const rect = bar.getBoundingClientRect()
          // A control is reachable when a press on its middle lands in the bar.
          const covered = Array.from(bar.querySelectorAll("button"))
            .filter((button) => {
              const box = button.getBoundingClientRect()
              if (!box.width || !box.height) return false
              const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
              return !hit || !bar.contains(hit)
            })
            .map((button) => button.getAttribute("aria-label") ?? button.textContent.trim())
          return {
            window: window.innerWidth,
            left: parseFloat(style.getPropertyValue("--de-left")) || 0,
            right: parseFloat(style.getPropertyValue("--de-right")) || 0,
            bar: [Math.round(rect.left), Math.round(rect.right)],
            controls: bar.querySelectorAll("button").length,
            // Fully faded in: the editor's arrival is over, so the box is the
            // settled one and the press test below hits what a designer would.
            shown: getComputedStyle(bar).opacity === "1",
            painted: window.__barFrames ?? null,
            covered,
          }
        })
      const state = await until(read, (now) => now.controls > 0 && now.bar[1] > now.bar[0] && now.shown, "the toolbar never drew")
      if (!state.painted?.frames) throw new Fail(`load ${load + 1}: no painted frame of the toolbar was seen`)
      if (state.painted.under.length) {
        const [first] = state.painted.under
        throw new Fail(
          `load ${load + 1}: a painted frame had the toolbar at ${first.bar.join("–")} with the inspector at ${first.inspector} (opacity ${first.opacity}; ${state.painted.under.length} such frames)`
        )
      }
      if (state.window !== PANE) throw new Fail(`the panel is ${state.window}px wide, not ${PANE}`)
      if (state.left !== 0 || state.right <= 0) throw new Fail(`a narrow panel opens with panels ${state.left}/${state.right}`)
      if (state.bar[0] < 0 || state.bar[1] > state.window - state.right) {
        throw new Fail(`load ${load + 1}: the toolbar runs ${state.bar.join("–")} and the inspector starts at ${state.window - state.right}`)
      }
      if (state.covered.length) throw new Fail(`load ${load + 1}: toolbar controls behind a panel: ${state.covered.join(", ")}`)
      seen.push(state.bar.join("–"))
      frames += state.painted.frames
      /*
       * The inspector's tabs, at the 236px a 620px panel leaves it (its 0.38
       * share). The strip used to scroll, and here it showed "Design systen":
       * cut mid-word at the strip's edge, with nothing to say more was there.
       * Each tab must sit inside the strip with its whole name, the strip must
       * not overflow, and with a two-digit count on Changes the only label
       * allowed to give way is Design system's, and only to an ellipsis. The
       * count is set on the attribute the stylesheet draws it from, so the box
       * is the one a real count of 12 lays out; it is put back after.
       */
      const tabsRead = () =>
        inner.evaluate(() => {
          const strip = document.querySelector(".de-panel--right .de-tabs")
          const panel = document.querySelector(".de-panel--right")
          if (!strip || !panel) return null
          const edge = strip.getBoundingClientRect()
          return {
            inspector: Math.round(panel.getBoundingClientRect().width),
            strip: [strip.scrollWidth, strip.clientWidth],
            tabs: Array.from(strip.querySelectorAll(".de-tab")).map((tab) => {
              const box = tab.getBoundingClientRect()
              const label = tab.querySelector(".de-tab-label") ?? tab
              return {
                name: tab.textContent.trim(),
                inside: box.width > 0 && box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5,
                whole: label.scrollWidth <= label.clientWidth && tab.scrollWidth <= tab.clientWidth,
                ellipsis: getComputedStyle(label).textOverflow === "ellipsis",
              }
            }),
          }
        })
      const settled = (now) => now && now.tabs.length === 3 && Math.abs(now.inspector - Math.round(PANE * 0.38)) <= 1
      const strip = await until(tabsRead, settled, `load ${load + 1}: the inspector never settled at ${Math.round(PANE * 0.38)}px`)
      const cut = strip.tabs.filter((tab) => !tab.inside || !tab.whole).map((tab) => tab.name)
      if (cut.length || strip.strip[0] > strip.strip[1]) {
        throw new Fail(`load ${load + 1}: at a ${strip.inspector}px inspector the tab strip measures ${strip.strip.join("/")} and cuts ${cut.join(", ") || "nothing"}`)
      }
      await inner.evaluate(() => {
        document.querySelector(".de-panel--right #de-tab-annotations").dataset.deCount = "12"
      })
      await sleep(100)
      const counted = await tabsRead()
      await inner.evaluate(() => {
        delete document.querySelector(".de-panel--right #de-tab-annotations").dataset.deCount
      })
      const lost = counted.tabs.filter((tab) =>
        !tab.inside || (!tab.whole && (tab.name !== "Design system" || !tab.ellipsis))
      ).map((tab) => tab.name)
      if (lost.length || counted.strip[0] > counted.strip[1]) {
        throw new Fail(`load ${load + 1}: with a count of 12 the tab strip measures ${counted.strip.join("/")} and cuts ${lost.join(", ")}`)
      }
      if (load === 0) await snap(page, "narrow-load-1")
      if (load < 2) {
        // The same document again, as a page that reloads itself does.
        await inner.evaluate(() => {
          window.__before = true
          window.location.reload()
        })
      }
    }
    return `toolbar at ${seen[0]} of ${PANE}px, clear of the inspector on ${seen.length} loads and in all ${frames} painted frames; the three tabs whole at a ${Math.round(PANE * 0.38)}px inspector`
  })

  await run("light-host", async (page) => {
    // Journey (c): a light agent's panel opened with a dark inspector and
    // toolbar until the designer pressed the theme button.
    const PANE = 620
    await page.emulateMedia({ colorScheme: "light" })
    await page.setViewportSize({ width: 360 + PANE, height: 900 })
    await open(page, { options: { context: { theme: "light" } } })
    let { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    const themeOf = (frame) => frame.evaluate(() => document.documentElement.getAttribute("data-de-theme"))
    const button = (frame) => frame.locator('[data-designlayer] .de-toolbar button[aria-label^="Switch to"]')
    await until(() => themeOf(inner), (theme) => theme === "light", "the editor stayed dark in a light host")
    const offered = await button(inner).getAttribute("aria-label")
    if (offered !== "Switch to dark mode") throw new Fail(`in light, the theme button offers "${offered}"`)
    const stored = await inner.evaluate(() => [localStorage.getItem("designlayer:theme"), localStorage.getItem("designlayer:theme:panel")])
    if (stored.some((value) => value !== null)) throw new Fail(`following the host stored a choice (${stored.join(", ")})`)
    await sleep(700)
    await snap(page, "light-host-load-1")
    // Journey (c), item 4, in the same panel: Escape twice after a selection
    // clears it and leaves the editor up, where the second press used to hide it.
    await inner.locator("#lede").click()
    await until(() => inner.evaluate(() => document.querySelector(".de-announcer")?.textContent ?? ""), (text) => /selected/i.test(text), "a click on the canvas selected nothing")
    for (let press = 0; press < 2; press += 1) {
      await page.keyboard.press("Escape")
      await sleep(300)
    }
    const hiddenNow = await inner.evaluate(() => document.documentElement.classList.contains("designlayer-chrome-hidden"))
    if (hiddenNow) throw new Fail("a second Escape hid the editor")
    await snap(page, "light-host-escape-twice")
    // The inspector at its 260px default, in a panel wide enough to give it that.
    await page.setViewportSize({ width: 360 + 1000, height: 900 })
    await until(
      () => inner.evaluate(() => Math.round(document.querySelector(".de-panel--right")?.getBoundingClientRect().width ?? 0)),
      (width) => width === 260,
      "the inspector did not settle at 260px in a wide panel"
    )
    await sleep(400)
    await snap(page, "light-host-inspector-260")
    await page.setViewportSize({ width: 360 + PANE, height: 900 })
    // The host's own switch, both ways.
    await page.evaluate(() => window.__host.contextChanged({ theme: "dark" }))
    await until(() => themeOf(inner), (theme) => theme === "dark", "the editor did not follow the host to dark")
    await page.evaluate(() => window.__host.contextChanged({ theme: "light" }))
    await until(() => themeOf(inner), (theme) => theme === "light", "the editor did not follow the host back to light")
    // A press is a choice: it wins over the host, and over a reload.
    await button(inner).click()
    await until(() => themeOf(inner), (theme) => theme === "dark", "the theme button did not switch to dark")
    await page.evaluate(() => window.__host.contextChanged({ theme: "light" }))
    await sleep(500)
    if ((await themeOf(inner)) !== "dark") throw new Fail("the host's theme overrode the designer's choice")
    // The panel keeps its own choice; a browser tab's stays its own (round 6 review M3).
    const kept = await inner.evaluate(() => [localStorage.getItem("designlayer:theme:panel"), localStorage.getItem("designlayer:theme")])
    if (kept[0] !== "dark" || kept[1] !== null) throw new Fail(`a press in the panel was kept as ${kept.join(" / ")}, not for the panel alone`)
    await inner.evaluate(() => {
      window.__before = true
      window.location.reload()
    })
    ;({ view, inner } = await framesOf(page, editor))
    await inner.waitForFunction(() => !window.__before && window.__designlayer?.boot === "attached", null, { timeout: 45000 }).catch(() => {
      throw new Fail("the editor did not boot after the reload")
    })
    await bridgeOpen(view)
    await sleep(700)
    if ((await themeOf(inner)) !== "dark") throw new Fail("after a reload the host's theme beat the designer's stored choice")
    await page.setViewportSize({ width: 360 + 1000, height: 900 })
    await sleep(600)
    await snap(page, "light-host-chosen-dark-260")
    return "light with no press, followed the host both ways, and a press of the theme button won over the host and a reload"
  })

  await run("late-host", async (page) => {
    // The official bridge listens before it loads the view; this is the
    // stand-in's own way of being late.
    if (sdkDir) return "not a case for the official bridge"
    await open(page, { options: { lateBy: 800 } })
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    const asks = (await hostLog(page)).rpc.filter((message) => message.method === "ui/initialize").length
    if (asks < 1) throw new Fail("the host heard no handshake at all")
    return `the handshake was heard on a later ask (${asks} reached the host)`
  })

  await run("select", async (page) => {
    const { result } = await open(page, { input: { select: "#cta" } })
    if (!/The panel selects "#cta"/.test(result.content[0].text)) throw new Fail(`the tool's text does not say what it asked for: ${result.content[0].text}`)
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    await until(
      () => inner.evaluate(() => document.querySelector(".de-announcer")?.textContent ?? ""),
      (text) => /selected/.test(text),
      "the agent's selector selected nothing"
    )
    const said = await until(
      () => client.call("get_selection", {}).then((answer) => answer.content[0].text),
      (text) => /Start trial/.test(text) || /button/.test(text),
      "get_selection does not report the element the agent selected"
    )
    if (!/Selected in DesignLayer/.test(said)) throw new Fail(`get_selection answered without the selection: ${said}`)
    if (!said.includes(`http://localhost:${app.port}`)) throw new Fail("get_selection does not name the app by its own address")
    return "selected from a tool call, read back with get_selection"
  })

  await run("context", async (page) => {
    await open(page)
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    if ((await hostLog(page)).contexts.length) throw new Fail("a page with nothing selected attached context")
    await inner.locator("#lede").click()
    const log = await until(() => hostLog(page), (now) => now.contexts.length > 0, "selecting on the canvas attached no context")
    const text = log.contexts.at(-1).content?.[0]?.text ?? ""
    // Plain words first: the host shows the start of this text as the label
    // of what it attaches.
    if (!/^Selected in DesignLayer: /.test(text)) throw new Fail(`the context is not the selection: ${text.slice(0, 120)}`)
    // The press took the keyboard into the frame: the editor cancels the
    // press on the canvas, and with it the browser's own move of focus, so
    // without this the keys below would go to the host's chat box.
    if (!(await inner.evaluate(() => document.hasFocus()))) throw new Fail("a press on the canvas left the keyboard in the host")
    await page.keyboard.press("Escape")
    await until(() => hostLog(page), (now) => now.contexts.at(-1).content.length === 0, "clearing the selection left its context attached")
    return "selection attached, the keyboard followed the press, Escape cleared it"
  })

  await run("send-current", async (page) => {
    await open(page)
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    await pinNote(inner)
    await editorTab(inner, /^Changes/).click()
    const target = inner.locator(".de-ann-send-to select")
    if ((await target.inputValue()) !== "current") throw new Fail(`beside a chat the send is aimed at ${await target.inputValue()}`)
    // The menu is a control a pointer can reach, in the row's own place, and
    // it is the same box as the menu above it. A row that borrowed another
    // rule's class once drew as a floating outline that took no clicks, and
    // only a rendered page shows that.
    const boxes = await inner.evaluate(() => {
      const box = (selector) => {
        const node = document.querySelector(selector)
        const rect = node.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        return { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), hit: hit === node, position: getComputedStyle(node.closest(".de-ann-setting")).position }
      }
      return { detail: box(".de-ann-detail select"), target: box(".de-ann-send-to select") }
    })
    if (!boxes.target.hit) throw new Fail("the Send to menu cannot be reached by a pointer")
    if (boxes.target.position !== boxes.detail.position) throw new Fail(`the Send to row is ${boxes.target.position}, out of the column`)
    if (boxes.target.right !== boxes.detail.right || boxes.target.width !== boxes.detail.width) {
      throw new Fail(`the two menus are not one box: ${JSON.stringify(boxes)}`)
    }
    const send = inner.locator(".de-button--primary", { hasText: "Send to agent" })
    await send.waitFor({ state: "visible", timeout: 5000 }).catch(() => {
      throw new Fail("Send to agent is not offered beside a chat")
    })
    const before = Date.now()
    await send.click()
    const log = await until(() => hostLog(page), (now) => now.messages.length > 0, "the send did not reach the chat")
    const took = Date.now() - before
    if (log.messages.length !== 1) throw new Fail(`one press put ${log.messages.length} messages in the chat`)
    const [message] = log.messages
    if (message.role !== "user") throw new Fail(`the message's role is ${message.role}`)
    const text = Array.isArray(message.content) ? message.content[0].text : message.content.text
    if (!text.startsWith("Make these changes from DesignLayer:\n\n## Page Feedback")) throw new Fail(`the message is not the brief: ${text.slice(0, 120)}`)
    if (!text.includes(NOTE)) throw new Fail("the brief in the chat is missing the note")
    if (!text.includes(`**URL:** http://localhost:${app.port}`)) throw new Fail("the brief does not name the app by its own address")
    if (message._meta) throw new Fail("a send for the current chat asked for a new one")
    await until(() => toastsIn(inner), (toasts) => toasts.some((toast) => toast.includes("Sent to the current chat.")), "the editor did not say where the send went")
    // The record on disk, and nothing left for a waiting agent: the chat's
    // send is registered as "taken" (so the agent in that chat can resolve
    // it, and the page can show it settle), never queued as pending.
    const requests = path.join(app.site, ".local", "designlayer", "requests")
    await until(() => (fs.existsSync(requests) ? fs.readdirSync(requests) : []), (files) => files.length === 1, "the send left no record on disk")
    const queued = JSON.parse((await client.call("list_changes", {})).content[0].text)
    if (queued.count !== 0) throw new Fail(`the chat's send was also queued for wait_for_change (${queued.count})`)
    const all = JSON.parse((await client.call("list_changes", { status: "all" })).content[0].text)
    if (all.count !== 1 || all.changes[0].status !== "taken") throw new Fail(`the chat's send was not registered as taken (${JSON.stringify(all.changes.map((c) => c.status))})`)
    if (!text.includes(`This is DesignLayer change ${all.changes[0].id}`)) throw new Fail("the chat message does not name the change id to resolve")
    await until(
      () => inner.locator(".de-ann-actions .de-button--primary").textContent(),
      (label) => label === "Nothing new to send",
      "the button still offers work that already went out"
    )
    return `brief in the chat ${took} ms after the press`
  })

  await run("send-new", async (page) => {
    await open(page, { options: { startsChats: true } })
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    await pinNote(inner, "Start a chat for this one")
    await editorTab(inner, /^Changes/).click()
    await inner.locator(".de-ann-send-to select").selectOption("new")
    await inner.locator(".de-button--primary", { hasText: "Send to agent" }).click()
    const log = await until(() => hostLog(page), (now) => now.messages.length > 0, "the send did not reach the host")
    // Read off the wire, not off the host's handler: the official bridge's
    // schema drops what it does not know before the handler sees it.
    const wire = log.rpc.find((message) => message.method === "ui/message")
    const meta = wire?.params?._meta?.["com.google.antigravity/message"]
    if (meta?.target !== "new") throw new Fail(`the host was not asked for a new chat: ${JSON.stringify(wire?.params?._meta)}`)
    if (sdkDir) {
      // A host that does not know the request puts the message in the chat it
      // has, and the editor has to say that, not claim a chat it did not get.
      // The toast draws its first sentence as a title and the rest under it.
      await until(
        () => toastsIn(inner),
        (toasts) => toasts.some((toast) => toast.includes("Sent to the current chat") && toast.includes("can’t start a new one from the panel")),
        "the editor claimed a new chat the host never started"
      )
      return "asked for a new chat; the host used the current one, and the editor said so"
    }
    await until(() => toastsIn(inner), (toasts) => toasts.some((toast) => toast.includes("Sent to a new chat.")), "the editor did not say a new chat was started")
    return "asked for a new chat, and said so"
  })

  await run("no-chat", async (page) => {
    // Antigravity offers `message` only inside a conversation, so a panel
    // opened before one has started may read and attach, and not post.
    const { message: _message, ...withoutMessage } = CAPABILITIES
    await open(page, { options: { capabilities: withoutMessage } })
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    await pinNote(inner, "No chat to post this in")
    await editorTab(inner, /^Changes/).click()
    const target = inner.locator(".de-ann-send-to select")
    if ((await target.inputValue()) !== "new") throw new Fail(`with no chat to post in, the send is aimed at ${await target.inputValue()}`)
    const send = inner.locator(".de-button--primary", { hasText: "Send to agent" })
    await send.waitFor({ state: "visible", timeout: 5000 }).catch(() => {
      throw new Fail("Send to agent is not offered in a panel that cannot post")
    })
    await send.click()
    await until(
      () => toastsIn(inner),
      (toasts) => toasts.some((toast) => toast.includes("This panel can’t post in your agent’s chat")),
      "the editor did not say to paste the brief into the chat"
    )
    if ((await hostLog(page)).messages.length) throw new Fail("a host that offered no way to post was sent a message")
    // The queue has it, for an agent that does wait.
    const queue = await until(
      () => client.call("list_changes", {}).then((answer) => JSON.parse(answer.content[0].text)),
      (now) => now.count === 1,
      "the send did not reach the queue"
    )
    await client.call("resolve_change", { id: queue.changes[0].id, resolution: "applied", summary: "e2e" })
    return "queued, and the designer told to paste it"
  })

  await run("navigate", async (page) => {
    await open(page)
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    const result = await client.call("open_design_layer", { page: "/pricing.html", select: "#price" })
    await page.evaluate((toolResult) => {
      window.__host.toolInput({ page: "/pricing.html", select: "#price" })
      window.__host.toolResult(toolResult)
    }, result)
    await until(
      async () => (await framesOf(page, editor)).inner.url(),
      (url) => url.endsWith("/pricing.html"),
      "the agent's page was not opened"
    )
    const moved = (await framesOf(page, editor)).inner
    await booted(moved)
    await bridgeOpen(view)
    await until(
      () => moved.evaluate(() => document.querySelector(".de-announcer")?.textContent ?? ""),
      (text) => /selected/.test(text),
      "the selection did not follow the page"
    )
    return "page opened, then its element selected"
  })

  await run("inline", async (page) => {
    await open(page, { options: { inline: true, context: { theme: "dark", containerDimensions: { maxHeight: 600 } } } })
    const view = await until(
      async () => page.frames().find((frame) => frame.parentFrame() === page.mainFrame()),
      Boolean,
      "the view did not load"
    )
    const card = await until(
      () => view.evaluate(() => ({ hidden: document.getElementById("block").hidden, title: document.getElementById("block-title").textContent, body: document.getElementById("block-body").textContent, action: document.getElementById("block-action").textContent })),
      (now) => !now.hidden && Boolean(now.action),
      "a chat message did not get the card"
    )
    if (card.action !== "Open editor") throw new Fail(`the card's action is ${card.action}`)
    await snap(page, "inline-card")
    if (card.body !== `localhost:${app.port}`) throw new Fail(`the card names the app as ${card.body}`)
    if (page.frames().some((frame) => frame.url().startsWith(editor.origin))) throw new Fail("a card in the chat loaded the editor by itself")
    const height = await until(() => page.evaluate(() => document.getElementById("panel").getBoundingClientRect().height), (value) => value > 0 && value < 300, "the host was not told the card's height")
    await view.locator("#block-action").click()
    const { inner } = await framesOf(page, editor)
    await booted(inner)
    const grown = await until(() => page.evaluate(() => document.getElementById("panel").getBoundingClientRect().height), (value) => value === 600, "the frame did not grow for the editor")
    return `card at ${Math.round(height)} px, editor at ${grown} px`
  })

  await run("policy", async (page) => {
    await open(page, { policyOptions: { dropWildcardPorts: true } })
    const { view, inner } = await framesOf(page, editor)
    await booted(inner)
    await bridgeOpen(view)
    return "framed with the literal ports alone"
  })

  await run("blocked", async (page) => {
    await open(page, { policyOptions: { without: editor.ports.proxy } })
    const view = await until(async () => page.frames().find((frame) => frame.parentFrame() === page.mainFrame()), Boolean, "the view did not load")
    const block = await until(
      () => view.evaluate(() => ({ hidden: document.getElementById("block").hidden, title: document.getElementById("block-title").textContent, action: document.getElementById("block-action").hidden ? null : document.getElementById("block-action").textContent })),
      (now) => !now.hidden && /^Reopen this panel/.test(now.title),
      "a frame the policy refused was not said"
    )
    if (block.action !== "Open in browser") throw new Fail(`the way out is ${block.action}`)
    await view.locator("#block-action").click()
    const log = await until(() => hostLog(page), (now) => now.links.length > 0, "the way out did nothing")
    if (!log.links[0].startsWith(editor.origin)) throw new Fail(`it opened ${log.links[0]}`)
    return block.title
  })

  await run("opaque", async (page) => {
    await open(page, { sandbox: "allow-scripts" })
    const view = await until(async () => page.frames().find((frame) => frame.parentFrame() === page.mainFrame()), Boolean, "the view did not load")
    const block = await until(
      () => view.evaluate(() => ({ hidden: document.getElementById("block").hidden, title: document.getElementById("block-title").textContent })),
      (now) => !now.hidden && Boolean(now.title),
      "a sandbox the editor cannot run in was not said",
      30000
    )
    if (block.title !== "This agent can’t run the editor in a panel") throw new Fail(`it said: ${block.title}`)
    return block.title
  })

  await run("hostile", async (page) => {
    await page.goto(host.hostile(editor.url))
    const inner = await until(async () => page.frames().find((frame) => frame.url().startsWith(editor.origin)), Boolean, "the editor did not load in the page")
    await booted(inner)
    const heard = await until(
      () => page.evaluate(() => window.__heard.map((message) => message.type)),
      (types) => types.includes("designlayer-host:refused"),
      "a forged ticket was not refused"
    )
    if (heard.includes("designlayer-host:ready")) throw new Fail("a page with a forged ticket was admitted")
    await sleep(800)
    // Told that it loaded and that it will not talk, and nothing else.
    const all = await page.evaluate(() => window.__heard)
    const extra = all.filter((message) => !["designlayer-host:probe", "designlayer-host:refused"].includes(message?.type))
    if (extra.length) throw new Fail(`the page was told more than a refusal: ${JSON.stringify(extra).slice(0, 200)}`)
    if (/selected/.test(await inner.evaluate(() => document.querySelector(".de-announcer")?.textContent ?? ""))) {
      throw new Fail("a page that showed no ticket moved the selection")
    }
    return "refused, told nothing, obeyed in nothing"
  })

  await run("tab", async (page) => {
    await page.goto(editor.url)
    await booted(page.mainFrame())
    const panels = await panelsOf(page.mainFrame())
    if (panels.left !== "0px" || !/^[1-9]\d*px$/.test(panels.right)) throw new Fail(`a tab opens with panels ${JSON.stringify(panels)}`)
    await pinNote(page.mainFrame(), "From a tab")
    await editorTab(page.mainFrame(), /^Changes/).click()
    const target = page.locator(".de-ann-send-to select")
    if ((await target.inputValue()) !== "new") throw new Fail(`in a tab the send is aimed at ${await target.inputValue()}`)
    // An agent has connected over MCP (this tool), so the queue is offered.
    const send = page.locator(".de-button--primary", { hasText: "Send to agent" })
    await send.waitFor({ state: "visible", timeout: 10000 }).catch(() => {
      throw new Fail("Send to agent is not offered though an agent is connected")
    })
    await send.click()
    const change = await until(
      () => client.call("list_changes", {}).then((answer) => JSON.parse(answer.content[0].text)),
      (queue) => queue.count === 1,
      "the send did not reach the queue"
    )
    if (change.changes[0].startNewSession !== true) throw new Fail("a tab's default send no longer asks for a new session")
    await client.call("resolve_change", { id: change.changes[0].id, resolution: "applied", summary: "e2e" })
    return "queued for wait_for_change, as before"
  })

  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`)
  if (keep) {
    console.log(`\nKept running. Editor ${editor.url} — MCP ${editor.mcp} — Ctrl-C to stop.`)
    await new Promise(() => {})
  }
  return failed.length
}

let exitCode = 1
try {
  exitCode = (await main()) > 0 ? 1 : 0
} catch (error) {
  console.error(error)
} finally {
  await cleanup()
}
process.exit(exitCode)
