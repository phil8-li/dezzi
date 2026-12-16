/**
 * Runtime launcher: monkey-patches over `react-rewrite-cli@0.1.1`, the
 * loopback route mount, and the editor's publication (registry entry and
 * endpoint file). The overlay script is served by runtime/overlay-responder.mjs
 * and the bundle freshness check lives in runtime/bundle-stamp.mjs; this
 * module wires both in.
 *
 * The patches fix defects in the pinned vendor build — an unauthenticated
 * all-interfaces bind, source-writing socket verbs nothing should send, a
 * `content-length` + `transfer-encoding` conflict
 * browsers reject, React 19's percent-encoded owner-stack paths, and a health
 * check that walks away from a dev server whose app is throwing or still
 * compiling. None of them know anything about the host app, so they ship
 * verbatim. They are installed by `launch()`, not by importing this module.
 *
 * Everything that DID know about one host is now read from the resolved config:
 * the project root, the ports, the API prefix, and the chrome selectors handed
 * to the vendor patch.
 */

import { createHash } from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { createRequire, syncBuiltinESMExports } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

import {
  stripFrameBlockingHeaders,
  stripFrameBlockingResponseHeaders,
  rewriteOverlayInjection,
} from "./board-frame.mjs"
import { PLUGINS, hostParse } from "../server/babel.mjs"
import { jsxSiblings } from "../server/react-source.mjs"
import { appName, givenAppName } from "./app-name.mjs"
import { ensureCurrentChromeBundle, statSignature } from "./bundle-stamp.mjs"
import { chooserUrlFromEnv, isLoopbackHost, isLoopbackOrigin } from "./chooser-url.mjs"
import { probePort, urlHost } from "./dev-server.mjs"
import { publishEditor, withdrawEditor } from "./editor-registry.mjs"
import { onExit } from "./exit-hooks.mjs"
import { isDesktopAppWrapperProjectPort } from "./local-apps.mjs"
import { rememberPrototype } from "./prototypes.mjs"
import { deskUrlFromHost, readDeskNames } from "./mac-desk.mjs"
import { openBrowser } from "./open-browser.mjs"
import { createOverlayResponder } from "./overlay-responder.mjs"
import {
  NEXT_CONFIG_FILES,
  VITE_CONFIG_FILES,
  hasRootFile,
  manifestDependencies,
  packageNameOf,
} from "./project-facts.mjs"
import { patchProxyRetries } from "./proxy-retry.mjs"
import { resolveEditableSource } from "./source-guard.mjs"
import { stateRoot, writeFileAtomic } from "./state-dir.mjs"
import { patchOverlay } from "./vendor-patch.mjs"
import { deferVendorTransform } from "./vendor-lazy.mjs"
// Required, not imported: an ES import of `node:http` reads its lazy getters
// and loads undici (~8ms) on the launch path. See runtime/start-screen.mjs.
const http = createRequire(import.meta.url)("node:http")

const LOOPBACK = "127.0.0.1"
/**
 * The host name a browser is sent to, as opposed to the address this process
 * dials. Apps treat `localhost` as their dev host: a sign-in bypass, an
 * auth-provider allowlist and a cookie domain are usually written against that
 * name, and on `127.0.0.1` such an app showed its signed-out screen inside the
 * editor. The proxy listens on 127.0.0.1, which `localhost` reaches in every
 * browser.
 */
const BROWSER_HOST = "localhost"

// The pinned vendor probes upward from these two constants and never exposes
// them as options, so a configured port is applied by remapping the probe.
const VENDOR_WS_PORT = 3457
const VENDOR_PROXY_PORT = 3456
// The vendor's `getAvailablePort` walks 100 ports up from either constant.
const VENDOR_WALK_END = VENDOR_WS_PORT + 100

/**
 * The port a vendor bind for `port` really goes to, or null to fail it as in
 * use.
 *
 * `phase` is which server the vendor is finding a port for: "ws" until its
 * WebSocket server binds, "proxy" until its proxy binds, null after. The
 * vendor probes for a free port by binding, and when the pinned port is taken
 * between the supervisor's check and this bind, it walks upward: for the
 * proxy, 3457 maps to this editor's own socket port, then 3458 is literal,
 * which may be a sibling editor's. A pinned port is a promise to the
 * supervisor, so every other port in the walk reads as taken: the vendor runs
 * out of ports and exits with an error the supervisor reports.
 */
export function vendorBindPort(ports, port, phase = null) {
  const inWalk = port >= VENDOR_PROXY_PORT && port < VENDOR_WALK_END
  if (inWalk && phase === "ws" && ports.ws !== "auto" && port !== VENDOR_WS_PORT) return null
  if (inWalk && phase === "proxy" && ports.proxy !== "auto" && port !== VENDOR_PROXY_PORT) return null
  if (ports.ws !== "auto" && port === VENDOR_WS_PORT) return ports.ws
  if (ports.proxy !== "auto" && port === VENDOR_PROXY_PORT) return ports.proxy
  return port
}

/** The absolute URL a `fetch` argument names, or null when it names none. */
function requestedUrl(input) {
  const value =
    typeof input === "string" ? input : input instanceof URL ? input.href : input?.url
  try {
    return new URL(value).href
  } catch {
    return null
  }
}

/**
 * Lets the vendor's health check attach to any dev server that is listening.
 *
 * `healthCheck` in the pinned build accepts a response only when
 * `response.ok || response.status < 500`, and otherwise reports "No dev server
 * found". That conflates two different facts about the world: a server nothing
 * can reach, and a server that was reached and spoke HTTP and said something
 * the vendor dislikes. The second one has plainly been found — and an app
 * throwing on every render is exactly when a designer wants the editor open,
 * because the error overlay is the thing they are trying to look at.
 *
 * `globalThis.fetch` is the only seam: the vendor's `healthCheck` is an ESM
 * live binding, read-only from out here. So the patch is kept as narrow as the
 * defect. Only a request for THIS launch's dev server root is answered, only
 * when its port really accepts a connection, and only with a verdict — no body
 * and no status is invented, so a refused connection and a DNS failure still
 * reject and a port with nothing on it is still reported as empty.
 *
 * The same goes for a server that is still compiling. The vendor gives `/` 2s,
 * three times; a cold Next or Angular dev server compiling its first route
 * takes longer than that, so the launch either sat out all three tries or
 * failed with "No dev server found" against a server that was visibly working.
 * So the root is not fetched at all: a port that takes a TCP connection is a
 * server that was reached — status 0, which claims no response at all — and
 * anything else gets the real request and its real failure.
 *
 * Returns the undo, which the caller owes the proxy: the proxy polls the same
 * origin to decide whether the app came back, and it must see a 500 as a 500.
 */
export function acceptErroringDevServer(host, appPort) {
  // Without a port there is no origin to be narrow about — the vendor is about
  // to guess one from its framework detection, and guessing alongside it would
  // put this patch on some other server's traffic.
  if (!appPort) return () => {}

  // Bracketed, or an IPv6 loopback host makes this throw and take the launch
  // with it: `http://::1:4200` is not a URL.
  const root = new URL(`http://${urlHost(host || "localhost")}:${appPort}`).href
  const originalFetch = globalThis.fetch

  const patched = async (input, ...rest) => {
    // The root is answered by a TCP accept, before any page is asked for:
    // reached is the whole question, and asking it with a GET made the launch
    // wait on the dev server rendering its first page — a cold Next or Angular
    // server compiling its first route for seconds before the editor could
    // even bind. Deliberately not a Response, and status 0: the vendor reads
    // `.ok` and `.status` and nothing else, and this claims no page at all.
    if (requestedUrl(input) === root && (await probePort(host || "localhost", appPort))) {
      return { ok: true, status: 0 }
    }
    // Nothing accepted: the real request, so a refused connection, a DNS
    // failure or a server that answers 500 on another path reads as it is.
    return originalFetch(input, ...rest)
  }

  globalThis.fetch = patched
  return () => {
    if (globalThis.fetch === patched) globalThis.fetch = originalFetch
  }
}

/**
 * Prefers the HOST's copy of the vendor, so an app that already pins
 * `react-rewrite-cli` wins over the one installed beside this package. The
 * splices in vendor-patch.mjs are only valid against 0.1.1 either way, which is why the dependency
 * is exact-pinned rather than a peer.
 */
export function resolveVendor(config) {
  const specifier = config.vendor.package
  let entry
  try {
    entry = createRequire(path.join(config.projectRoot, "package.json")).resolve(specifier)
  } catch {
    entry = fileURLToPath(import.meta.resolve(specifier))
  }

  return {
    entry,
    overlay: config.vendor.overlayPath
      ? path.resolve(config.projectRoot, config.vendor.overlayPath)
      : path.join(path.dirname(entry), "overlay.js"),
  }
}

export function readOverlaySource(config) {
  return fs.readFileSync(resolveVendor(config).overlay, "utf8")
}

/**
 * The vendored `detect()` gates, answered for a host it was never written for.
 *
 * `react-rewrite-cli@0.1.1` refuses to start unless the host's package.json
 * declares `react` AND a `next.config.*` or `vite.config.*` file sits in the
 * project root. Neither is a real requirement of anything this package uses at
 * runtime: the proxy is HTTP, the injection is a `<script>` before `</body>`,
 * and the overlay's hit-testing is `elementsFromPoint`. They are a one-time
 * check the vendor performs on a project it assumes it owns.
 *
 * Four hosts trip them:
 *
 *   - A stock create-next-app project, which needs no `next.config` file. Only
 *     the second gate applies; the dependency is really there.
 *   - A React project built with another bundler or static server (esbuild,
 *     Rollup, Webpack, or `vite.config.mjs`) that has neither `next.config.*`,
 *     `vite.config.js/ts`, nor `react-scripts`. Only the config-file gate
 *     applies; React is really there.
 *   - An Angular project, which has neither. Both gates apply, and both answers
 *     are fictions — but fictions confined to the vendor's own synchronous
 *     detection pass, which runs entirely inside `program.parse()` before the
 *     dynamic import below resolves.
 *   - A plain HTML folder, which often has no package.json at all. The vendor
 *     checks that the file exists before anything else, so the manifest itself
 *     is answered for, along with the same two gates as Angular.
 *
 * So this returns the shims that pass, and the caller installs them for exactly
 * that window. Nothing is written into the host project, every other filesystem
 * probe keeps its real answer, and a project the vendor would have accepted
 * unaided gets no shim at all.
 */
export function vendorDetectionShims(config) {
  const manifestPath = path.join(config.projectRoot, "package.json")
  let manifest = null
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
  } catch {
    // Absent or unreadable: only a plain HTML host goes on without one.
  }
  const dependencies = manifestDependencies(manifest)
  const has = (names) => hasRootFile(config.projectRoot, names)

  if (config.host?.framework === "html") {
    return {
      manifestPath,
      virtualManifest: manifest === null,
      declareReact: !dependencies.react,
      virtualConfig: has(VITE_CONFIG_FILES) ? null : path.join(config.projectRoot, "vite.config.ts"),
    }
  }
  if (manifest === null) return null

  if (config.host?.framework === "angular") {
    return {
      manifestPath,
      // The vendor reads `allDeps["react"]` and nothing else about it. A version
      // string it never compares is the smallest thing that answers the gate.
      declareReact: !dependencies.react,
      // Angular 17+ serves through Vite, so "vite" is the framework the vendor's
      // own vocabulary has for this host. The port it infers from that is
      // discarded — `--project-root` and the app port are both already known.
      virtualConfig: has(VITE_CONFIG_FILES)
        ? null
        : path.join(config.projectRoot, "vite.config.ts"),
    }
  }

  if (dependencies.next) {
    return {
      manifestPath,
      declareReact: false,
      virtualConfig: has(NEXT_CONFIG_FILES)
        ? null
        : path.join(config.projectRoot, "next.config.mjs"),
    }
  }

  if (!dependencies.react) return null
  if (has(NEXT_CONFIG_FILES) || has(VITE_CONFIG_FILES) || dependencies["react-scripts"]) {
    return null
  }
  return {
    manifestPath,
    declareReact: false,
    virtualConfig: path.join(config.projectRoot, "vite.config.ts"),
  }
}




async function loadRoutes(config) {
  try {
    const { createDezziRoutes } = await import("../server/routes.mjs")
    return createDezziRoutes(config)
  } catch (error) {
    console.warn(
      `[dezzi] routes unavailable — options, lint and the agent handoff will be disabled (${error.message})`
    )
    return null
  }
}

/**
 * The MCP endpoint a coding agent connects to, on its own fixed port.
 *
 * Not mounted on the proxy, which binds `auto`: this URL is typed into an
 * agent's config file by hand and has to survive a restart. A busy port is a
 * warning and nothing more — the editor's whole job is unaffected, and the
 * Changes tab's Copy still works.
 *
 * When the start screen this editor came from already serves it ("Stay on
 * between apps"), nothing binds here; `server/mcp-control.mjs` relays instead.
 */
async function startMcpEndpoint(config, runtime, hubToken = null) {
  const port = typeof config.ports?.mcp === "number" ? config.ports.mcp : null
  try {
    const [{ configureMcpControl }, { isLocalRequest }, { configureAgentControl, shutdownAgentControl }] = await Promise.all([
      import("../server/mcp-control.mjs"),
      import("../server/routes.mjs"),
      import("../server/agent-control.mjs"),
    ])
    // Where this editor's agent runs live: the start screen it came from, else
    // here. Fixed at launch; an agent held here dies with this process, killed
    // at once from the exit hooks (which cannot wait).
    configureAgentControl({
      hubUrl: runtime.chooserUrl,
      token: hubToken,
      projectRoot: config.projectRoot,
    })
    onExit(() => {
      void shutdownAgentControl({ immediate: true })
    })
    const control = configureMcpControl({
      port,
      // The chooser this editor came from serves the shared endpoint, when it
      // does. Read once at launch (see `runtime` in `launch`).
      hubUrl: runtime.chooserUrl,
      token: hubToken,
      projectRoot: config.projectRoot,
      isLocalRequest,
    })
    // Bound (or relayed) before anything reads it: the route that records a
    // click decides from it whether to promise a delivery or only a queued
    // file, and an optimistic answer would promise one on the exact runs —
    // port taken, endpoint disabled — where nothing can ever arrive.
    const state = await control.boot()
    if (state.mode === "off") {
      if (state.error) {
        console.warn(
          `[dezzi] MCP endpoint not started (${state.error}) — "Send to agent" still queues to ${config.apiPrefix}`
        )
      }
      return
    }
    runtime.mcpPort = state.port
    publishEndpoint(config, runtime)
    console.log(
      state.mode === "hub"
        ? `[dezzi] MCP http://${LOOPBACK}:${state.port}/mcp — served by the start screen, shared by every app`
        : `[dezzi] MCP http://${LOOPBACK}:${state.port}/mcp — point your agent at it`
    )
  } catch (error) {
    console.warn(
      `[dezzi] MCP endpoint not started (${error.message}) — "Send to agent" still queues to ${config.apiPrefix}`
    )
  }
}

/** The working directory, or `null` where the machine will not name it. */
function currentDirectory() {
  try {
    return path.resolve(process.cwd())
  } catch {
    return null
  }
}

function decodeSourcePath(value) {
  if (typeof value !== "string" || !value.includes("%")) return value
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * The vendor socket's message types that write project source.
 *
 * The editor sends none of them: an edit is a note for the coding agent, and
 * Dezzi's own writes go through its routes. But the vendor still obeys
 * them, and the handshake guard lets a client with no Origin header through
 * (any local process), so they were a second, unreviewed writer. Refused before
 * the vendor's listener sees them.
 */
const VENDOR_WRITE_VERBS = new Set([
  "reorder",
  "undo",
  "updateProperty",
  "updateProperties",
  "updateText",
  "commitBatch",
  "revertChanges",
])

/**
 * What a `discoverFile` component name may be before the vendor sees it: a
 * plain identifier. The vendor puts the name first in `grep`'s argv (no `-e`,
 * no `--`, so `-f/some/file` is an option) and pastes it unescaped into six
 * `RegExp`s it runs synchronously on every matching line, so anything else is
 * an injected flag or a pattern that can stall the editor. React component
 * names are identifiers; `$` is left out because it is an anchor in both.
 */
const ENGINE_COMPONENT_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
/** Longer than any real source path, short enough to bound the gate's work. */
const MAX_ENGINE_PATH_LENGTH = 4096
/** A generated or vendored monster is not parsed on the socket's thread. */
const MAX_ENGINE_SOURCE_BYTES = 2_000_000

function engineSourcePath(config, filePath) {
  if (typeof filePath !== "string" || filePath.length > MAX_ENGINE_PATH_LENGTH) return null
  return resolveEditableSource(config, decodeSourcePath(filePath))
}

/**
 * The vendor's `fileStat` answer, through the same gate as `getSiblings`. The
 * vendor's own gate is lexical (no deny list, no realpath), so it reported the
 * size and time of `.env` files and of symlink targets outside the project.
 * The editor never sends it; the answer keeps the vendor's shape anyway.
 */
function statEngineSource(config, filePath) {
  const empty = { type: "fileStatResult", filePath, mtime: 0, size: 0 }
  try {
    const absolute = engineSourcePath(config, filePath)
    if (!absolute) return empty
    const stat = fs.statSync(absolute)
    return stat.isFile() ? { ...empty, mtime: stat.mtimeMs, size: stat.size } : empty
  } catch {
    return empty
  }
}

/**
 * A `discoverFileResult` the vendor sends back, with a path outside the
 * editable source (a barrel's `from "../../…"` the vendor follows without a
 * root check) turned into `null`, the vendor's own "not found".
 */
export function gateDiscoveredFile(config, data) {
  if (typeof data !== "string" || !data.startsWith('{"type":"discoverFileResult"')) return data
  try {
    const message = JSON.parse(data)
    if (message.filePath === null || engineSourcePath(config, message.filePath)) return data
    return JSON.stringify({ ...message, filePath: null })
  } catch {
    return data
  }
}

/**
 * The vendor's `getSiblings` answer, from this package's own parser: the
 * children of the JSX element opening on `parentLine` in `filePath`, or `[]`
 * for anything that cannot be answered (a path outside the editable source,
 * an unreadable or unparseable file, no element on that line), as the vendor
 * answered.
 *
 * The vendor parsed with jscodeshift, the one thing that still loaded it.
 * `@babel/parser` reads the same tree, and the path goes through the gate
 * every other source route uses.
 */
export function readSiblings(config, filePath, parentLine) {
  if (!Number.isInteger(parentLine) || parentLine < 1) return []
  try {
    const absolute = engineSourcePath(config, filePath)
    if (!absolute) return []
    if (fs.statSync(absolute).size > MAX_ENGINE_SOURCE_BYTES) return []
    const source = fs.readFileSync(absolute, "utf8")
    const ast = hostParse(config.projectRoot)(source, { sourceType: "module", plugins: PLUGINS, errorRecovery: true })
    return jsxSiblings(ast, parentLine) ?? []
  } catch {
    return []
  }
}

/**
 * What happens to one message on the engine socket before the vendor sees it:
 * `{ refuse }` for a write verb, `{ drop }` for a message the vendor's
 * listener would throw on, `{ reply }` for `getSiblings` and `fileStat`
 * (answered here, through the editable-source gate, synchronously, so replies
 * keep the order the client matches them by) and for a `discoverFile` whose
 * name is not an identifier (see ENGINE_COMPONENT_NAME), and
 * `{ forward }` for everything else, with React 19's percent-encoded source
 * paths decoded first — the vendor otherwise reads an encoded absolute path as
 * relative and prepends the project root twice.
 *
 * The vendor reads `msg.type` outside its own try, and `fileStat` trims
 * `msg.filePath` unchecked, so `null` or a `fileStat` without a string path
 * threw from a socket listener: an uncaught exception that ended the editor.
 */
export function routeEngineMessage(config, data) {
  let text
  let message
  try {
    text = String(data)
    message = JSON.parse(text)
  } catch {
    return { forward: data }
  }
  if (message === null) return { drop: "null message" }
  if (typeof message !== "object") return { forward: data }
  if (VENDOR_WRITE_VERBS.has(message.type)) return { refuse: message.type }
  if (message.type === "getSiblings") {
    return {
      reply: {
        type: "siblingsList",
        siblings: readSiblings(config, message.filePath, message.parentLine),
      },
    }
  }
  if (message.type === "fileStat") {
    if (typeof message.filePath !== "string") return { drop: "fileStat without a path" }
    return { reply: statEngineSource(config, message.filePath) }
  }
  if (message.type === "discoverFile" && !(typeof message.componentName === "string" && ENGINE_COMPONENT_NAME.test(message.componentName))) {
    // Answered as the vendor answers a name it cannot find, so a caller
    // waiting on this name stops waiting now rather than at its timeout.
    const componentName = typeof message.componentName === "string" ? message.componentName : ""
    return { reply: { type: "discoverFileResult", componentName, filePath: null } }
  }
  if (!text.includes("%")) return { forward: data }
  message.filePath = decodeSourcePath(message.filePath)
  message.file = decodeSourcePath(message.file)
  return { forward: Buffer.from(JSON.stringify(message)) }
}

/**
 * Puts `routeEngineMessage` in front of the `message` listeners of every
 * connection `WebSocketServer` accepts, which is how it reaches the vendor's:
 * the vendor registers its listener with `ws.on("message", …)` on the socket
 * its server hands to `connection`, and `handleUpgrade` hands it over first.
 * Write verbs stop here, `getSiblings` and `fileStat` are answered here, the
 * rest reach the listener with their paths decoded, and the socket's `send`
 * gates the path in a `discoverFileResult`. Returns the removal.
 *
 * Per accepted socket, not on `WebSocket.prototype`: the vendor's server is the
 * only one in the editor process, while client sockets (the library sign-in's
 * CDP connection, server/cdp-browser.mjs) share the class and must keep their
 * messages unparsed and unanswered.
 */
export function routeEngineSocket(WebSocketServer, config, { verbose = false } = {}) {
  const originalHandleUpgrade = WebSocketServer.prototype.handleUpgrade
  WebSocketServer.prototype.handleUpgrade = function routedEngineUpgrade(request, socket, head, callback) {
    return originalHandleUpgrade.call(this, request, socket, head, (client, ...rest) => {
      routeSocketMessages(client, config, verbose)
      return callback(client, ...rest)
    })
  }
  return () => {
    WebSocketServer.prototype.handleUpgrade = originalHandleUpgrade
  }
}

function routeSocketMessages(socket, config, verbose) {
  const originalSend = socket.send
  socket.send = function sendGatedEngineMessage(data, ...args) {
    return originalSend.call(this, gateDiscoveredFile(config, data), ...args)
  }
  const originalOn = socket.on
  socket.on = socket.addListener = function onRoutedEngineMessage(event, listener) {
    if (event !== "message") return originalOn.call(this, event, listener)

    return originalOn.call(this, event, function routedMessage(data, ...args) {
      const route = routeEngineMessage(config, data)
      if (route.refuse) {
        if (verbose) console.warn(`[dezzi] Refused '${route.refuse}' on the engine socket: edits are notes`)
        return
      }
      if (route.drop) {
        if (verbose) console.warn(`[dezzi] Dropped a malformed engine message (${route.drop})`)
        return
      }
      if (route.reply) {
        if (this.readyState === this.OPEN) this.send(JSON.stringify(route.reply))
        return
      }
      return listener.call(this, route.forward, ...args)
    })
  }
}

/**
 * Where this editor is, said in two places: the endpoint file inside the
 * project it edits (`<project>/.local/dezzi/endpoint.json`, read by the
 * harness and by tools that know the project), and the registry entry every
 * other editor and the start screen can read (see `editor-registry.mjs` for
 * why one is not enough).
 *
 * One writer for both, so they never disagree about a port:
 *
 *   unpublished --proxy binds-->      published (no MCP)   + exit hook registered
 *   published   --MCP endpoint up-->  published (with MCP)
 *   published   --process exits-->    withdrawn: registry entry and endpoint file removed
 *
 * The endpoint file is removed only while it still names this process: a
 * second editor of the same project (another app port) may have written it
 * since. A process killed hard leaves both behind; the registry sweeps dead
 * pids on read, and the endpoint file carries `pid` for the same check.
 */
function publishEndpoint(config, runtime) {
  if (!runtime.proxyPort) return
  publishEditor({
    proxyPort: runtime.proxyPort,
    wsPort: runtime.wsPort ?? null,
    appPort: runtime.appPort ?? null,
    appUrl: runtime.appPort ? `http://${LOOPBACK}:${runtime.appPort}` : null,
    projectRoot: config.projectRoot,
    packageName: runtime.packageName,
    url: `http://${BROWSER_HOST}:${runtime.proxyPort}`,
    // Where this editor's own routes are, for the process that serves MCP and
    // asks it what is selected (server/editor-directory.mjs).
    apiPrefix: config.apiPrefix,
    devServer: runtime.devServer ?? null,
  })
  if (!endpointPublished) {
    endpointPublished = true
    // Remember prototypes opened from the CLI too, not only from the start screen.
    if (config.projectRoot && runtime.appPort && !isDesktopAppWrapperProjectPort(config.projectRoot, runtime.appPort)) {
      rememberPrototype({
        projectRoot: config.projectRoot,
        appPort: runtime.appPort,
        appUrl: `http://${LOOPBACK}:${runtime.appPort}`,
        packageName: runtime.packageName,
        restore: true,
      })
    }
    const port = runtime.proxyPort
    onExit(() => {
      withdrawEditor(port)
      removeOwnEndpointFile(config.endpointFile)
    })
  }
  try {
    writeFileAtomic(
      config.endpointFile,
      `${JSON.stringify(
        {
          pid: process.pid,
          appPort: runtime.appPort ?? null,
          proxyPort: runtime.proxyPort,
          wsPort: runtime.wsPort,
          apiPrefix: config.apiPrefix,
          apiBase: `http://${LOOPBACK}:${runtime.proxyPort}${config.apiPrefix}`,
          wsUrl: `ws://${LOOPBACK}:${runtime.wsPort}`,
          mcpPort: runtime.mcpPort ?? null,
          mcpUrl: runtime.mcpPort ? `http://${LOOPBACK}:${runtime.mcpPort}/mcp` : null,
          projectRoot: config.projectRoot,
        },
        null,
        2
      )}\n`
    )
  } catch (error) {
    // Port discovery is a convenience for the harness, never a launch blocker.
    // The project folder may be one macOS will not let this process write to.
    console.warn(`[dezzi] could not write endpoint file (${error.message})`)
  }
}

let endpointPublished = false

/** Removes the endpoint file if this process is the one it names. Never throws. */
function removeOwnEndpointFile(file) {
  try {
    if (JSON.parse(fs.readFileSync(file, "utf8"))?.pid === process.pid) fs.rmSync(file, { force: true })
  } catch {
    // Gone already, unreadable, or someone else's: nothing to remove.
  }
}

/**
 * How a supervised editor leaves when its supervisor asks: the IPC message
 * `{ type: "stop" }` (cli.mjs `runEditors`, `askToStop`).
 *
 *   listening --stop message-->  closing: MCP control closed, bounded by
 *                                `shutdownMcpControl` (parked waits answered
 *                                "endpoint_closing", connections closed), and
 *                                the agents this editor holds ended, bounded
 *                                by `shutdownAgentControl`
 *   closing   --stop message-->  closing (ignored)
 *   closing   --closed or bound--> process.exit(0): the exit hooks withdraw
 *                                the registry entry and the endpoint file
 *
 * A signal cannot carry this: the vendor's SIGTERM handler calls
 * `process.exit` synchronously, so an async close started from a signal never
 * finishes. An editor run by hand has no `process.send` and no supervisor, and
 * keeps the signal path. The channel is unref'd so listening never keeps the
 * process alive by itself.
 */
function listenForSupervisorStop() {
  if (typeof process.send !== "function" || stopListening) return
  stopListening = true
  let closing = false
  process.on("message", (message) => {
    if (message?.type !== "stop" || closing) return
    closing = true
    // The agents this editor holds get their turn to end (cancel, then kill)
    // while the endpoint closes; the exit hooks kill whatever is left.
    Promise.all([
      import("../server/mcp-control.mjs").then(({ shutdownMcpControl }) => shutdownMcpControl()),
      import("../server/agent-control.mjs").then(({ shutdownAgentControl }) => shutdownAgentControl()),
    ])
      .catch(() => {})
      .finally(() => process.exit(0))
  })
  process.channel?.unref?.()
}

let stopListening = false

/**
 * Installs every patch, then hands control to the vendor CLI.
 *
 * `argv` must already be in the vendor's own shape: commander parses
 * `process.argv` at module scope and aborts on any flag it does not declare,
 * so every first-party flag has to be consumed before this point.
 *
 * `onReady` is called with the editing URL the moment the proxy binds. It is
 * how the start screen learns to move the browser on, and it is deliberately
 * not the endpoint file: that write goes into the project folder, which is not
 * always a folder this process is allowed to write to.
 */
const VENDOR_PATCH_FILE = fileURLToPath(new URL("./vendor-patch.mjs", import.meta.url))

/**
 * Returns the patched vendor overlay, reusing a cached copy under
 * `stateRoot()/cache/` keyed on the vendor overlay's `mtimeMs:size`,
 * `vendor-patch.mjs`'s `mtimeMs:size`, and `config.chrome.trustedSelector`.
 *
 * A cache miss runs `patchOverlay()` synchronously so any splice mismatch still
 * fails the launch immediately with the patch's exact error.
 */
function readOrPatchOverlay(vendorOverlayPath, config) {
  const overlayStamp = statSignature(vendorOverlayPath)
  const patchStamp = statSignature(VENDOR_PATCH_FILE)
  const selector = config?.chrome?.trustedSelector ?? ""
  let cacheFile = null
  if (overlayStamp && patchStamp) {
    const hash = createHash("sha1")
      .update(`${overlayStamp}\n${patchStamp}\n${selector}`)
      .digest("hex")
      .slice(0, 16)
    cacheFile = path.join(stateRoot(), "cache", `patched-overlay-${hash}.js`)
    try {
      const hit = fs.readFileSync(cacheFile, "utf8")
      if (hit.length > 0) return hit
    } catch {
      // Cache miss or unreadable cache dir: patch fresh below.
    }
  }
  const patched = patchOverlay(fs.readFileSync(vendorOverlayPath, "utf8"), config)
  if (cacheFile) {
    try {
      writeFileAtomic(cacheFile, patched)
    } catch {
      // Cache persistence is best-effort; never fail launch on read-only HOME.
    }
  }
  return patched
}

export async function launch(config, { appPort, host, open, verbose = false, onReady = () => {}, devServer = null, hubToken = null }) {
  // Before `onReady` can fire: the supervisor sends its stop message only to
  // an editor that said it is ready.
  listenForSupervisorStop()
  // Before anything binds a port: whatever is about to be concatenated onto the
  // overlay has to be this tree's source, not a bundle left over from before it.
  ensureCurrentChromeBundle()

  const vendor = resolveVendor(config)

  // Patched here (or loaded from exact-keyed cache under `stateRoot()/cache/`),
  // before anything binds, so a vendor build the splices do not fit still fails
  // the launch with the patch's own message.
  const patchedOverlay = readOrPatchOverlay(vendor.overlay, config)

  // The patches below rewrite `WebSocketServer.prototype.handleUpgrade`, which
  // only reaches the vendor if both resolve to the SAME `ws` instance. Resolve it
  // through the vendor so a nested install cannot silently split them.
  let wsSpecifier = "ws"
  try {
    wsSpecifier = pathToFileURL(createRequire(vendor.entry).resolve("ws")).href
  } catch {
    // Falls back to this package's own `ws`, which is the hoisted copy.
  }
  // Load `ws` ahead of proxy bind; defer `server/routes.mjs` past proxy bind so
  // its 20+ domain modules (and `undici`) stay off the launch critical path.
  const wsModule = await import(wsSpecifier)
  let routes = null
  let routesPromise = null
  const ensureRoutes = () => {
    if (!routesPromise) {
      routesPromise = loadRoutes(config).then((loaded) => {
        routes = loaded
        return loaded
      })
    }
    return routesPromise
  }
  const WebSocketServer =
    wsModule.WebSocketServer ??
    wsModule.Server ??
    wsModule.default?.WebSocketServer ??
    wsModule.default?.Server
  if (!WebSocketServer?.prototype?.handleUpgrade) {
    throw new Error(`Could not load 'ws' WebSocketServer from ${wsSpecifier}`)
  }

  const packageName = packageNameOf(config.projectRoot)
  const originalExistsSync = fs.existsSync
  const originalReadFileSync = fs.readFileSync
  const originalCreateServer = http.createServer
  const originalListen = net.Server.prototype.listen
  const originalWriteHead = http.ServerResponse.prototype.writeHead
  const originalHandleUpgrade = WebSocketServer.prototype.handleUpgrade

  // Read once, at launch, and carried in `runtime` beside the ports: the
  // prelude is re-derived on every overlay request (it is part of the cache
  // key), and an environment variable re-read per request could hand two tabs
  // of one session different answers.
  const runtime = {
    appPort,
    proxyPort: null,
    wsPort: null,
    // Set only once the MCP endpoint has actually bound, so the endpoint file
    // never advertises a URL nothing is serving.
    mcpPort: null,
    // The dev server this process started (runtime/dev-server.mjs), named in
    // the registry entry so a start screen can stop it after a hard kill.
    devServer,
    chooserUrl: chooserUrlFromEnv(),
    // A Mac app installed after this launch shows up at the next one, the same
    // bargain the chooser URL makes.
    deskUrl: deskUrlFromHost(),
    // Read once rather than per page: the prelude names the app on every HTML
    // response, and the registry entry carries the package name.
    packageName,
    appName: appName({ projectRoot: config.projectRoot, packageName }),
    // The one value read per request: a tab renamed in the Mac app names the
    // app on the next page load, and the prelude is part of the cache key.
    get givenName() {
      return givenAppName(readDeskNames(), config.projectRoot, this.appPort)
    },
  }
  // The package stays immutable on disk: the pinned bundle is patched in memory
  // and served by the routed handler below, so the vendor's own overlay branch
  // (and its `createReadStream` of the file) is never reached.
  const overlay = createOverlayResponder({ config, runtime, patchedOverlay })

  // The vendor constructs its WebSocketServer with no `verifyClient`, and the
  // browser same-origin policy does not cover WebSockets: any page in any tab
  // could open `ws://127.0.0.1:<wsPort>` and read project files through it.
  // Binding to loopback does not help — the victim's own browser is on
  // loopback. (The verbs that write source are refused outright, below.)
  //
  // The handshake is the only chokepoint the vendor leaves reachable, so the
  // origin is checked there. `undefined` passes (non-browser clients send no
  // Origin and carry no ambient authority); `"null"` does not, for the same
  // reason as in server/routes.mjs.
  WebSocketServer.prototype.handleUpgrade = function handleLoopbackUpgrade(
    request,
    socket,
    head,
    callback
  ) {
    const origin = request?.headers?.origin
    if (origin !== undefined && !isLoopbackOrigin(origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
      socket.destroy()
      return
    }
    return originalHandleUpgrade.call(this, request, socket, head, callback)
  }

  routeEngineSocket(WebSocketServer, config, { verbose })

  // The vendor's `transform.js` imports jscodeshift, and nothing calls it any
  // more: `getSiblings` is answered above and the write verbs are refused. The
  // stand-in (see vendor-lazy.mjs) keeps it from loading with the vendor; it
  // stays installed as the vendor's dependency until the vendor itself goes.
  // Installed before anything imports the vendor's transform, and removed once
  // the vendor has loaded.
  const releaseTransformHook = deferVendorTransform(vendor.entry)

  // The published proxy buffers Next's streamed HTML, sets Content-Length, but
  // leaves Transfer-Encoding: chunked in place. Browsers reject that conflicting
  // response even though curl accepts it. Normalize only this CLI process.
  http.ServerResponse.prototype.writeHead = function writeValidHeaders(statusCode, ...args) {
    const headers = args.find((arg) => arg && typeof arg === "object" && !Array.isArray(arg))
    if (headers?.["content-length"] && headers["transfer-encoding"]) {
      delete headers["transfer-encoding"]
    }
    // Canvas mode frames the host's own pages; a host that forbids framing
    // would leave every board frame blank. Both header sources are relaxed —
    // the object handed here and anything set earlier with `setHeader`.
    stripFrameBlockingHeaders(this.req, headers)
    if (!this.headersSent) stripFrameBlockingResponseHeaders(this)

    return originalWriteHead.call(this, statusCode, ...args)
  }

  const restoreFetch = acceptErroringDevServer(host, appPort)

  /*
   * The vendor's bind sequence, as this process sees it:
   *
   *   health check (fetch patched) --first listen() of any server--> fetch restored
   *   phase "ws"    --the vendor's first http.Server.listen()-->  phase "proxy"
   *   phase "proxy" --its second http.Server.listen()-->          phase null
   *   ws server "listening"    --> runtime.wsPort
   *   proxy server "listening" --> runtime.proxyPort, publishEndpoint, onReady
   *   (next tick)              --> MCP endpoint, overlay warm-up, browser open
   *
   * The phase is counted at the call, not on "listening": the vendor probes
   * for the proxy's port in the same tick it asks the WebSocket server to
   * bind, before that server has said it is listening. Its probes are plain
   * net.Servers, so only its two http.Servers move the phase on. The ports
   * are named on "listening", in the same order. MCP must bind after the
   * proxy, or its http.Server would be counted as the proxy.
   */
  function createVendorBoot() {
    let boundCount = 0
    const claimed = new WeakSet()
    return {
      phase: () => (boundCount === 0 ? "ws" : boundCount === 1 ? "proxy" : null),
      claim(server) {
        if (!(server instanceof http.Server) || claimed.has(server) || boundCount >= 2) return
        claimed.add(server)
        boundCount += 1
        let settled = false
        const onListening = () => {
          settled = true
          server.off("error", onError)
        }
        const onError = () => {
          if (settled) return
          settled = true
          server.off("listening", onListening)
          boundCount = Math.max(0, boundCount - 1)
        }
        server.once("listening", onListening)
        server.once("error", onError)
      },
    }
  }
  const vendorBoot = createVendorBoot()
  const refusedPhases = new Set()

  // Fails a bind the way a port in use fails it, which is what the vendor's
  // probe listens for. Said once per server, in the terms of the pinned port.
  function failAsInUse(server, port, phase) {
    if (!refusedPhases.has(phase)) {
      refusedPhases.add(phase)
      const [label, pinned] = phase === "ws" ? ["WebSocket", config.ports.ws] : ["Proxy", config.ports.proxy]
      console.error(`[dezzi] ${label} port ${pinned} is already in use, and this editor's ports are fixed, so it will not move to another port`)
    }
    const error = Object.assign(new Error(`listen EADDRINUSE: address already in use ${LOOPBACK}:${port}`), {
      code: "EADDRINUSE",
      syscall: "listen",
      address: LOOPBACK,
      port,
    })
    process.nextTick(() => server.emit("error", error))
    return server
  }

  // Both long-lived servers are http.Servers and the pinned vendor starts the
  // WebSocket one first, so recording them in order names the ports without
  // guessing at 3456/3457 — which the vendor abandons the moment either is busy.
  function recordBoundPort(server) {
    if (!(server instanceof http.Server)) return
    server.once("listening", () => {
      const address = server.address()
      if (!address || typeof address !== "object") return
      if (runtime.wsPort === null) runtime.wsPort = address.port
      else if (runtime.proxyPort === null) {
        runtime.proxyPort = address.port
        publishEndpoint(config, runtime)
        onReady(`http://${BROWSER_HOST}:${runtime.proxyPort}`)
        // The vendor's own banner reports the port it asked for, not the one it
        // got, so this line has to land after it to be the one a reader trusts.
        setImmediate(() => {
          const url = `http://${BROWSER_HOST}:${runtime.proxyPort}`
          console.log(
            `[dezzi] proxy ${url} — ws ://${LOOPBACK}:${runtime.wsPort} — api ${config.apiPrefix}`
          )
          // Started here rather than earlier for one reason: `recordBoundPort`
          // names the ports by counting `http.Server`s, so a third server bound
          // before the proxy would be recorded as the proxy and the editor would
          // open on an MCP endpoint. By this line both numbers are already taken.
          // The token is an argument, never in `runtime` (the prelude reads
          // that) nor in process.env (see takeHubToken in cli.mjs).
          void ensureRoutes()
          void startMcpEndpoint(config, runtime, hubToken)
          // Both ports are in the prelude now, and `overlay.js` is only ~166 KB
          // (while `chrome.js` and `toaster.js` serve build-time `.br` files),
          // so warming immediately in `setImmediate` takes ~1.5 ms and ensures
          // a browser connecting right after bind hits a warm cache.
          overlay.warm()
          // This is the editing URL. The dev server's own URL still works and
          // still has no editor on it, so the one worth opening is this one.
          if (open) openBrowser(url)
        })
      }
    })
  }

  // React Rewrite can write project files, but its published CLI binds the proxy
  // and WebSocket to every interface. Keep both servers local until upstream adds
  // an authenticated, loopback-only binding option.
  net.Server.prototype.listen = function listenOnLoopback(...args) {
    // The vendor binds nothing until its health check has returned, so the
    // first bind of the run is where that window closes. Everything past it —
    // the proxy above all — gets the unpatched fetch back.
    restoreFetch()
    const phase = vendorBoot.phase()

    if (typeof args[0] === "number") {
      const port = vendorBindPort(config.ports, args[0], phase)
      if (port === null) return failAsInUse(this, args[0], phase)
      args[0] = port
      recordBoundPort(this)
      vendorBoot.claim(this)
      const explicitHost = typeof args[1] === "string" ? args[1] : null
      if (explicitHost !== null) {
        if (!isLoopbackHost(explicitHost)) args[1] = LOOPBACK
      } else if (args[1] === undefined && args.length >= 2) {
        args[1] = LOOPBACK
      } else {
        const [boundPort, ...rest] = args
        return originalListen.call(this, boundPort, LOOPBACK, ...rest)
      }
    } else if (args[0] && typeof args[0] === "object") {
      const options = { ...args[0] }
      if (typeof options.port === "number") {
        const port = vendorBindPort(config.ports, options.port, phase)
        if (port === null) return failAsInUse(this, options.port, phase)
        options.port = port
      }
      recordBoundPort(this)
      vendorBoot.claim(this)
      if (typeof options.host !== "string" || !isLoopbackHost(options.host)) {
        options.host = LOOPBACK
      }
      args[0] = options
    } else {
      recordBoundPort(this)
      vendorBoot.claim(this)
    }

    return originalListen.apply(this, args)
  }

  // The chrome needs a few endpoints the vendor WebSocket protocol has no verb
  // for — saved element options and the agent handoff. Mounting them by wrapping the
  // proxy's own request handler keeps them on the same loopback origin as the
  // page, so no CORS or second port is involved. The wrapper goes in whether or
  // not the routes loaded: it is also what serves the overlay, and an editor
  // whose options are disabled still needs its script.
  http.createServer = function createRoutedServer(...args) {
    const handler = args.find((arg) => typeof arg === "function")
    if (!handler) return originalCreateServer.apply(this, args)

    const routed = (req, res) => {
      if (overlay.respond(req, res)) return
      if (routes) {
        if (routes.handle(req, res)) return
      } else if (
        req.url &&
        (req.url === config.apiPrefix ||
          req.url.startsWith(`${config.apiPrefix}/`) ||
          req.url.startsWith(`${config.apiPrefix}?`))
      ) {
        void ensureRoutes().then((loaded) => {
          if (res.destroyed || res.writableEnded) return
          if (loaded?.handle(req, res)) return
          rewriteOverlayInjection(req, res, overlay.versionedPath, overlay.versionedChromePath)
          handler(req, res)
        })
        return
      }
      // A board frame skips both overlay and chrome scripts; a page is sent
      // versioned URLs so reloads run straight from immutable cache.
      rewriteOverlayInjection(req, res, overlay.versionedPath, overlay.versionedChromePath)
      return handler(req, res)
    }

    return originalCreateServer.apply(
      this,
      args.map((arg) => (arg === handler ? routed : arg))
    )
  }
  syncBuiltinESMExports()

  // The vendor derives its own project root from `process.cwd()`. Aligning the
  // two derivations is what keeps its "outside the project root" refusal and
  // ours from ever disagreeing about which files are in scope.
  //
  // `chdir` into a TCC-protected folder succeeds and then `cwd` cannot read it
  // back: `uv_cwd` stats, and stat is the one call a managed Mac refuses for a
  // protected Documents subtree — while opening, listing and reading all work.
  // A cwd nothing can name takes down `path.resolve` and every library that
  // asks, so the answer is supplied from the config the chdir came from.
  if (currentDirectory() !== config.projectRoot) process.chdir(config.projectRoot)
  if (currentDirectory() === null) process.cwd = () => config.projectRoot

  const shims = vendorDetectionShims(config)
  const virtualFiles = new Set(
    [shims?.virtualConfig, shims?.virtualManifest ? shims.manifestPath : null].filter(Boolean)
  )
  if (virtualFiles.size > 0) {
    fs.existsSync = function existsWithShims(filePath) {
      return virtualFiles.has(path.resolve(String(filePath))) || originalExistsSync.call(this, filePath)
    }
  }
  if (shims?.declareReact) {
    fs.readFileSync = function readManifestWithReact(filePath, ...args) {
      // A plain HTML folder with no package.json gets one that says only this.
      if (shims.virtualManifest && path.resolve(String(filePath)) === shims.manifestPath) {
        const text = JSON.stringify({ private: true, devDependencies: { react: "0.0.0-dezzi-host-shim" } })
        const encoding = typeof args[0] === "string" ? args[0] : args[0]?.encoding
        return encoding ? text : Buffer.from(text)
      }
      const contents = originalReadFileSync.call(this, filePath, ...args)
      if (typeof contents !== "string") return contents
      if (path.resolve(String(filePath)) !== shims.manifestPath) return contents
      try {
        const parsed = JSON.parse(contents)
        // Under `devDependencies`, and named for what it is. If it ever escapes
        // this window into something a human reads, it should read as a marker
        // rather than as a dependency someone forgot to install.
        parsed.devDependencies = {
          ...parsed.devDependencies,
          react: "0.0.0-dezzi-host-shim",
        }
        return JSON.stringify(parsed)
      } catch {
        return contents
      }
    }
  }
  if (virtualFiles.size > 0 || shims?.declareReact) syncBuiltinESMExports()

  process.argv = [
    process.argv[0],
    vendor.entry,
    ...(appPort ? [String(appPort)] : []),
    // Never the vendor's own open. It fires with the port it asked for, which
    // the listen patch above may have remapped, so it can send the browser to a
    // port nothing is serving. `recordBoundPort` opens the bound one instead.
    "--no-open",
    // The vendor puts this straight into `http://${host}:${port}` for both its
    // health check and its proxy target, so it needs the URL spelling.
    ...(host ? ["--host", urlHost(host)] : []),
    ...(verbose ? ["--verbose"] : []),
  ]

  // A connection that fails under load is retried before it becomes a 502:
  // one missing module leaves a page — or a board frame — white. See
  // proxy-retry.mjs. Resolved the way the vendor resolves it, so the module
  // patched is the one it imports; without it, the vendor's behavior stands.
  try {
    patchProxyRetries(createRequire(vendor.entry)("http-proxy"), {
      changeOrigin: config.host?.framework === "html",
    })
  } catch {
    // No `http-proxy` where the vendor looks: nothing to make more patient.
  }

  try {
    await import(pathToFileURL(vendor.entry).href)
  } finally {
    // Every vendor module is loaded by now; the stand-in it needed is in place.
    restoreFetch()
    releaseTransformHook()
    if (virtualFiles.size > 0 || shims?.declareReact) {
      fs.existsSync = originalExistsSync
      fs.readFileSync = originalReadFileSync
      syncBuiltinESMExports()
    }
  }
}
