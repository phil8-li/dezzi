/**
 * The start screen's HTTP server, and the handoff back to cli.mjs.
 *
 * Until now the only way in was `designlayer --dev 3000`, so the port, the
 * project root and the dev script all had to be known before anything was on
 * screen. This server is the other order: bind on loopback first, let the page
 * ask what is running and what is on disk, and hand each validated choice to
 * the supervisor in cli.mjs, which loads that project's config and boots the
 * proxy in a child process.
 *
 * One choice used to be all there was: `/api/start` latched shut after the
 * first press and the page redirected to the editor forever after, so the only
 * way to design a different app was to kill the process. The handoff is a
 * sequence now — `nextChoice()` for each choice, `nextStop()` for each Stop,
 * and `reportReady` and `reportStopped` for what became of each editor — and
 * this server outlives every editor it hands off to.
 *
 * And several editors run at once, one per app. The supervisor used to run one
 * and kill it on every choice, so opening a second app in a new tab of the Mac
 * app took the first app's editor away from the tab still showing it. Each
 * choice is an editor of its own now, with an id; a choice for an app that
 * already has one returns that one, and only Stop, a crash, or a choice that
 * replaces it (same app port, another folder) ends it. The editor machine is
 * in `createStartScreen`.
 *
 * What a choice is made of, and every refusal of one, is in
 * runtime/start-choice.mjs.
 */

import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

import { appName, givenAppName } from "./app-name.mjs"
import { LOOPBACK_ADDRESSES, probePort, stopOrphanDevServer } from "./dev-server.mjs"
import { forgetOrphanDevServer, listEditors, listOrphanDevServers } from "./editor-registry.mjs"
import { lastPage, rememberedPages, rememberPage } from "./last-pages.mjs"
import { isLocalRequest } from "./loopback.mjs"
import {
  DEFAULT_SCAN_PORTS,
  describeProject,
  projectRootForPage,
  projectRootForPort,
  scanLocalApps,
} from "./local-apps.mjs"
import { readDeskNames } from "./mac-desk.mjs"
import {
  badRequest,
  inBrowser,
  isLoopbackHost,
  parseAppUrl,
  pastedPath,
  portOfOrigin,
  realFolder,
  resolveDevScript,
  resolveProject,
} from "./start-choice.mjs"
import { isPlainHtmlProject } from "./project-facts.mjs"
import {
  archivePrototype,
  findPrototype,
  listPrototypes,
  prototypeKey,
  rememberPrototype,
  restorePrototype,
} from "./prototypes.mjs"
import { readAccent, writeAccent } from "./appearance.mjs"
import { pageAccent, startScreenPage } from "./start-screen-page.mjs"
import { isAccentId } from "./start-screen-style.mjs"

/*
 * Required, not imported. An ES module import of `node:http` copies every one
 * of its exports into a module namespace, and that copy reads the lazy getters
 * Node keeps for the fetch-era globals — loading all of undici, ~8ms measured,
 * before this server can bind. Nothing here needs undici until the first app
 * scan, whose first `fetch` loads it then.
 */
const http = createRequire(import.meta.url)("node:http")

const LOOPBACK = "127.0.0.1"

/**
 * The port the chooser asks for first.
 *
 * It used to take whatever the OS handed out, which was fine while the screen
 * was transient — it existed for one press and then the browser left it. Now it
 * is the address the user comes back to all session, to see what is running or
 * to switch apps, so it has to be one they can guess: 3455 sits directly under
 * the proxy's 3456 and the edit socket's 3457.
 *
 * Preferred, not required. Something else on 3455 — a second designlayer, or
 * an unrelated server — is no reason to refuse to start, so the OS picks
 * instead and the banner says where it landed.
 */
export const PREFERRED_START_SCREEN_PORT = 3455
// The only body this server accepts is three short strings.
const MAX_BODY_BYTES = 16 * 1024
/*
 * A brief carried to the hub (a queued send, or a run DesignLayer starts) is
 * the whole Changes tab in markdown, and a forensic one runs past 16 KB. The
 * editor's own route takes 1 MB; the hub takes the same for the routes an
 * editor relays a brief through (`/api/mcp/push`, `/api/agent/start`), and
 * keeps the small cap for the page's forms.
 */
const MAX_BRIEF_BYTES = 1024 * 1024
/** How long one app scan answers repeat asks. See `scanApps`. */
const SCAN_REUSE_MS = 3000
/*
 * How long an archive waits to say whether the app still runs. A warm scan is
 * ~50ms; one with a dev server compiling takes seconds, and the archive is
 * done by then, so the answer says "unknown" (null) and Home's archived row
 * says it on its next list (round 6 review S1).
 */
const ARCHIVE_RUNNING_MS = 800
/** How many editors that ended are remembered, for a tab still polling one. */
const MAX_ENDED = 50
/** A moment for the page's next poll to see "updated" before the restart. */
const RESTART_DELAY_MS = 600

function send(res, statusCode, contentType, payload) {
  const body = Buffer.from(payload)
  res.writeHead(statusCode, {
    "content-type": contentType,
    "content-length": String(body.byteLength),
    "cache-control": "no-store",
  })
  res.end(body)
}

const sendJson = (res, statusCode, payload) =>
  send(res, statusCode, "application/json; charset=utf-8", JSON.stringify(payload))

function isJsonRequest(req) {
  const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase()
  return type === "application/json"
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw badRequest("Request body is too large", 413)
    chunks.push(chunk)
  }
  if (size === 0) return null
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    throw badRequest("Request body is not valid JSON")
  }
}

/**
 * Things the supervisor has to act on, in order, whenever it next asks.
 *
 * One pending promise was enough while a latch kept a second press out until
 * the first was handled. Without the latch two presses can land while the
 * supervisor is still spawning, and the second must not be lost, so items wait
 * here until `next()` takes them.
 *
 * A promise handed out may have nothing attached when `close()` rejects it —
 * the supervisor is often busy elsewhere — so each is marked handled here;
 * whoever does await it still sees the rejection.
 */
function openQueue(closedMessage) {
  const items = []
  const waiters = []
  let closed = false
  const settled = (promise) => {
    promise.catch(() => {})
    return promise
  }
  return {
    push(item) {
      if (closed) return
      const waiter = waiters.shift()
      if (waiter) waiter.resolve(item)
      else items.push(item)
    },
    next() {
      if (items.length > 0) return settled(Promise.resolve(items.shift()))
      if (closed) return settled(Promise.reject(new Error(closedMessage)))
      return settled(new Promise((resolve, reject) => waiters.push({ resolve, reject })))
    },
    close() {
      closed = true
      for (const waiter of waiters.splice(0)) waiter.reject(new Error(closedMessage))
    },
  }
}

/**
 * Serves the start screen and hands over each choice the user makes.
 *
 * The port defaults to the preferred one rather than to 0, because the caller
 * that matters — the supervisor in cli.mjs — keeps this screen up for the whole
 * session and prints its URL as somewhere to come back to.
 *
 * THE EDITORS, by id. Every record carries `state`, an `EditorState`:
 *
 *   "starting"  chosen and handed to the supervisor; no proxy yet
 *   "ready"     its proxy is up (`url`, `editing`)
 *   "stopping"  Stop, or a choice that replaces it, asked it to go; its
 *               process may still be running
 *   "gone"      its process is over, or it never had one
 *
 * A stopping or gone record carries `reason`, the sentence a tab still polling
 * it is told. `transition(id, event)` is the one place a record moves:
 *
 *   (a choice)      --------------------> starting
 *   starting|ready  --ready(url)-------> ready
 *   starting|ready  --stop(reason)-----> stopping   (Stop, or replaced)
 *   starting|ready  --exit(reason)-----> gone       (a crash, a failed start)
 *   stopping        --exit-------------> gone       (keeps the reason it went with)
 *   stopping|gone   --ready------------> unchanged  (a late "ready" brings nothing back)
 *
 * "Live" is starting or ready. Only a live editor is listed, counted, resumed
 * after a restart, or answers a press for its app. A choice for an app whose
 * editor is still stopping names that editor in `replaces`, so the supervisor
 * waits for the old process to exit before it starts the new one: Stop then
 * Start used to run both at once, on two pairs of ports.
 *
 * The supervisor reports the exit of a stopping editor with `reportStopped`.
 * Until it does (a supervisor that reports only crashes), the record stays
 * stopping, out of every list, and a new choice for its app still waits on it.
 */
export async function createStartScreen({
  host = LOOPBACK,
  /*
   * The port to step aside from when it is taken. Only tests pass another: a
   * suite that checked the stepping aside on 3455 itself bound the port the
   * user's own start screen holds.
   */
  preferredPort = PREFERRED_START_SCREEN_PORT,
  port = preferredPort,
  log = console.log,
  /*
   * Options for the MCP endpoint this screen can serve between apps, or null
   * for none. Only the supervisor passes it: it is the one caller whose screen
   * outlives its editors, which is the whole reason to serve MCP from here.
   */
  mcp = null,
  /*
   * Called with the number of live editors (starting + ready) each time it
   * changes, beside the hub's own `editorsChanged`. For callers that watch
   * the count without serving MCP, tests among them.
   */
  onEditorsChanged = null,
  /*
   * The updater (runtime/updater.mjs) whose status this screen shows, or null
   * for none. Only the supervisor passes one, with `onRestart`: what to do
   * once an update is on disk. It is called with the editors to start again
   * after the restart, as `resume` takes them, once per entry into "updated",
   * and may return a promise; a throw or a rejection is told to the updater
   * (`restartFailed`), which the page then shows.
   */
  updater = null,
  onRestart = null,
  /*
   * The names a person gave apps in the Mac app's tabs, `{ "projectRoot|port": name }`
   * (runtime/mac-desk.mjs). Read on every answer, so a rename shows on the next
   * scan. Tests pass their own.
   */
  deskNames = readDeskNames,
  /*
   * How the screen finds what is running (runtime/local-apps.mjs). Only a
   * harness passes another: the start screen's pictures point it at servers
   * of their own, so they do not depend on what runs on the machine.
   */
  scan = scanLocalApps,
  /* How long an archive waits for the scan that says whether the app runs on; tests shorten it. */
  archiveRunningMs = ARCHIVE_RUNNING_MS,
} = {}) {
  if (!isLoopbackHost(host)) throw new Error(`The start screen is loopback-only and cannot bind ${host}`)

  /*
   * The chores an agent may ask the shared MCP endpoint for (the `apps` tool's
   * list, archive, restore; server/mcp-app.mjs): this screen's own routes,
   * asked over loopback, so an agent's archive is exactly the archive the
   * page's menu does, the editor it stops included. A refusal keeps the
   * route's status and sentence.
   */
  const chores = {
    async ask(method, route, body) {
      const base = ownUrl()
      if (!base) throw badRequest("The start screen is not listening yet.", 503)
      const response = await fetch(new URL(route, base), {
        method,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok) throw badRequest(payload?.error ?? `The start screen answered ${response.status}.`, response.status)
      return payload
    },
    list: () => chores.ask("GET", "/api/apps"),
    archive: (key) => chores.ask("POST", "/api/prototypes/archive", { key }),
    restore: (key) => chores.ask("POST", "/api/prototypes/restore", { key }),
  }

  // Imported only when asked for: it brings the MCP server and the config
  // defaults with it, which no other caller of this screen needs.
  const mcpHub = mcp
    ? (await import("./mcp-hub.mjs")).createMcpHub({ ...mcp, isLocalRequest, log, startScreenUrl: () => ownUrl(), chores })
    : null

  /**
   * The hub's routes answer only an editor this screen started, or the
   * screen's own tools. Each editor's token arrives in its environment, bound
   * to its project folder (`mintEditorToken`); a page in the browser has no
   * way to learn one, and a custom header makes any cross-origin attempt
   * preflight, which this server never answers. `scope.root` is the folder an
   * editor's token acts on, null for the screen's own.
   */
  function hubFor(req) {
    const scope = mcpHub?.resolveToken(req.headers["x-designlayer-token"]) ?? null
    if (!scope) throw badRequest("Only an editor this start screen started can use its MCP endpoint.", 403)
    return { hub: mcpHub, scope }
  }

  /** One `/api/agent/*` route, checked against the token before the body is read. */
  async function agentRoute(req, name, read) {
    const { hub, scope } = hubFor(req)
    return hub.agentRoute(name, await read(), scope)
  }

  /**
   * This screen's own address once it is listening, else null. On `localhost`
   * for a browser, like the editors it starts: the name is same-site with them.
   */
  function ownUrl() {
    return server.listening ? `http://localhost:${server.address().port}` : null
  }

  let closed = false
  /*
   * Every editor this screen started, by id, in start order: the live ones,
   * and the last MAX_ENDED that ended. A record:
   * { id, state, appUrl, appPort, projectRoot, packageName, devScript, path,
   *   url, editing, reason }.
   *
   * `path` is the page the browser lands on: the page the choice typed, else
   * the page that app was last used on, else "". It lives here rather than
   * travelling to the launcher because the launcher has no use for it: the
   * proxy serves the whole app either way. `url` is the proxy's origin once
   * the editor says it is up.
   */
  const records = new Map()
  /*
   * Every proxy port an editor of this screen has reported, kept after it
   * ends, so the registry's copy of one of ours is never taken for an editor
   * started elsewhere. Small by nature: ports are reused across a session.
   */
  const startedPorts = new Set()
  /*
   * The most recent choice. `/api/status` without an id answers for this one,
   * with the shape it had when there was only ever one editor, so callers
   * written for one stay correct.
   */
  let latest = null
  let nextId = 1
  const choices = openQueue("The start screen closed before an app was chosen")
  const stops = openQueue("The start screen closed")
  let reportedCount = 0

  const isLive = (record) => record.state === "starting" || record.state === "ready"
  const liveRecords = () => [...records.values()].filter(isLive)

  function liveCountChanged() {
    const count = liveRecords().length
    if (count === reportedCount) return
    reportedCount = count
    mcpHub?.editorsChanged?.(count)
    onEditorsChanged?.(count)
  }

  /** The one writer of a record's state. See the table above. False when the event does not apply. */
  function transition(id, event, { url = null, editing = null, reason = null } = {}) {
    const record = records.get(id)
    if (!record) return false
    if (event === "ready") {
      if (!isLive(record)) return false
      record.state = "ready"
      record.url = url
      record.editing = editing
    } else if (event === "stop") {
      if (!isLive(record)) return false
      record.state = "stopping"
      record.reason = reason
      // The scan kept from before the stop would still list the app as up.
      lastScan = null
    } else if (event === "exit") {
      if (record.state === "gone") return false
      const asked = record.state === "stopping"
      if (!asked) record.reason = reason
      record.state = "gone"
      mcpHub?.forgetEditorTokens(id)
      // Stopped (Stop, Archive, a replacement): a supervisor that had to
      // SIGKILL it left the dev server it started behind.
      if (asked) stopOrphanedDevServers(record.projectRoot, record.appPort)
      lastScan = null
    } else {
      throw new Error(`No editor transition "${event}"`)
    }
    // Bounded: one sentence per editor ever ended would grow all session.
    // Only ended ones: a stopping record dropped here would never see its exit.
    const ended = [...records.values()].filter((other) => other.state === "gone")
    for (const old of ended.slice(0, Math.max(0, ended.length - MAX_ENDED))) records.delete(old.id)
    liveCountChanged()
    return true
  }

  /*
   * The dev servers DesignLayer started for this app whose editor is dead
   * (runtime/editor-registry.mjs keeps their records), stopped on Stop and
   * Archive. Only a recorded group, and only while the record still matches
   * it (`stopOrphanDevServer`): a dev server the designer started has no
   * record, and is never signalled. Never throws.
   */
  function stopOrphanedDevServers(projectRoot, appPort) {
    let stopped = false
    try {
      // Read first: the read moves a dead editor's record to the orphans.
      readRegistry()
      const root = realFolder(projectRoot)
      for (const orphan of listOrphanDevServers()) {
        if (orphan.appPort !== appPort || realFolder(orphan.projectRoot) !== root) continue
        if (stopOrphanDevServer(orphan)) {
          stopped = true
          log(`[designlayer] stopped the dev server DesignLayer started for ${appName({ projectRoot })} (its editor had died)`)
        }
        forgetOrphanDevServer(orphan.pgid)
      }
    } catch (error) {
      log(`[designlayer] could not check for a dev server left running (${error.message})`)
    }
    return stopped
  }

  // The editor address a browser is sent to: on localhost, with its page.
  const browserUrl = (record) => (record.url ? inBrowser(record.url) + record.path : null)

  function editingOf(record) {
    return record.editing ?? {
      appUrl: record.appUrl,
      projectRoot: record.projectRoot,
      packageName: record.packageName,
      name: appName(record),
    }
  }

  /** The old one-editor answer, for one editor. */
  function statusOf(record) {
    if (record?.state === "ready") {
      return { ready: true, url: browserUrl(record), editing: editingOf(record), stopped: null }
    }
    return { ready: false, editing: null, stopped: record && !isLive(record) ? record.reason : null }
  }

  /** The editors to start again after a restart, in start order, as `resume` takes them. */
  function resumable() {
    return liveRecords().map((record) => ({
      url: record.appUrl + (record.path ?? ""),
      projectRoot: record.projectRoot,
      devScript: record.devScript ?? null,
    }))
  }

  function editorRow(record, names) {
    return {
      id: record.id,
      state: record.state,
      name: appName(record),
      givenName: givenAppName(names, record.projectRoot, record.appPort),
      appUrl: record.appUrl,
      appPort: record.appPort,
      projectRoot: record.projectRoot,
      packageName: record.packageName,
      url: record.state === "ready" ? browserUrl(record) : null,
    }
  }

  /*
   * The editor already running for a listed app, if any: one this screen
   * started, else one the registry knows of (started on its own, or by another
   * supervisor). Ready ones only — a starting editor has no address yet.
   */
  function editorForApp(app, registry) {
    const root = realFolder(app.projectRoot)
    const sameRoot = (other) => root === null || realFolder(other) === root
    const landing = (projectRoot) => lastPage({ port: app.port, projectRoot }) ?? ""
    for (const record of records.values()) {
      if (record.state !== "ready" || record.appPort !== app.port || !sameRoot(record.projectRoot)) continue
      return { id: record.id, url: inBrowser(record.url) + landing(record.projectRoot) }
    }
    for (const entry of registry) {
      if (entry.appPort !== app.port || startedPorts.has(entry.proxyPort) || !sameRoot(entry.projectRoot)) continue
      const url = entry.url ?? `http://${LOOPBACK}:${entry.proxyPort}`
      return { id: null, url: inBrowser(url) + landing(entry.projectRoot) }
    }
    return null
  }

  /*
   * A running editor for this app that this screen did not start, from the
   * registry, or null. Editors this screen started are left out even after
   * they end: one stopped a moment ago is still in the registry until its
   * process exits, and answering a fresh press with it would send the browser
   * to an editor on its way out.
   */
  function registryEditorFor(appPort, projectRoot) {
    let registry = []
    try {
      registry = listEditors()
    } catch {
      // A registry that cannot be read leaves only this screen's own editors.
      return null
    }
    const root = realFolder(projectRoot)
    return registry.find(
      (entry) => entry.appPort === appPort && !startedPorts.has(entry.proxyPort) && realFolder(entry.projectRoot) === root
    ) ?? null
  }

  /*
   * The last scan, reused for a few seconds, and the one in flight, shared.
   *
   * A full scan is ~50ms warm and up to the 1.5s probe ceiling while any app
   * is compiling, and it is asked for on every open of every editor's chooser
   * menu (server/apps.mjs relays here) as well as by this page. Opening the
   * menu twice in a row, or two tabs asking at once, is one question. The
   * window is short enough that an app started or stopped since still shows up
   * the next time anyone looks.
   */
  let lastScan = null
  let scanning = null
  function readRegistry() {
    try {
      return listEditors()
    } catch {
      // A registry that cannot be read costs the filter or editor badge, never the list.
      return []
    }
  }
  /*
   * The scan looks at every listening port, so it has to be told which ones are
   * the editor's own. An editor runs from the folder of the project it edits,
   * and its proxy serves that project's pages: without this, each editor would
   * be listed as one more copy of the app it is editing.
   */
  function ownProcesses(editors) {
    const ports = editors.flatMap((entry) => [entry.proxyPort, entry.wsPort]).filter(Number.isInteger)
    if (server.listening) ports.push(server.address().port)
    return { pids: [process.pid, ...editors.map((entry) => entry.pid)], ports }
  }
  /*
   * App ports that already have a live editor. Included alongside the fixed
   * list so a running prototype being edited on a custom port is still probed
   * when the OS refuses `lsof -d cwd` on its dev server.
   */
  function knownAppPorts(editors) {
    return [
      ...new Set(
        [...liveRecords(), ...editors.filter((entry) => !startedPorts.has(entry.proxyPort))]
          .map((entry) => entry.appPort)
          .filter((port) => Number.isInteger(port) && port > 0)
      ),
    ]
  }
  function projectFromEditor(app, registry) {
    if (app.projectRoot) return app
    const owner =
      liveRecords().find((record) => record.appPort === app.port && record.projectRoot) ??
      registry.find((entry) => entry.appPort === app.port && !startedPorts.has(entry.proxyPort) && entry.projectRoot)
    if (!owner) return app
    return {
      ...app,
      projectRoot: owner.projectRoot,
      packageName: owner.packageName ?? describeProject(owner.projectRoot).packageName,
    }
  }
  /*
   * Pages of apps opened before, newest first: the live editors' own, then
   * every page an editor has reported (runtime/last-pages.mjs). The scan asks
   * for them to list an app whose server it cannot otherwise recognise, such
   * as a static server that answers `/` with plain text.
   */
  function rememberedApps() {
    const live = liveRecords()
      .filter((record) => record.path)
      .map((record) => ({ port: record.appPort, projectRoot: record.projectRoot, page: record.path }))
    return [...live, ...rememberedPages()]
  }
  function scanApps() {
    const editors = readRegistry()
    const extraPorts = knownAppPorts(editors)
    if (
      lastScan &&
      Date.now() - lastScan.at < SCAN_REUSE_MS &&
      extraPorts.every((port) => lastScan.ports.has(port))
    ) {
      return Promise.resolve(lastScan.apps)
    }
    const scanPorts = [...new Set([...DEFAULT_SCAN_PORTS, ...extraPorts])]
    scanning ??= scan({ ports: scanPorts, discover: ownProcesses(editors), remembered: rememberedApps() })
      .then((apps) => {
        lastScan = { at: Date.now(), ports: new Set(scanPorts), apps }
        return apps
      })
      .finally(() => {
        scanning = null
      })
    return scanning
  }

  /*
   * Every editor in the registry is a prototype in use, so one started from a
   * terminal is remembered too. One started after its prototype was archived
   * brings it back; the one running when the person archived it does not.
   */
  function rememberRegistry(registry) {
    for (const entry of registry) {
      rememberPrototype({
        projectRoot: entry.projectRoot,
        appPort: entry.appPort,
        appUrl: entry.appUrl,
        packageName: entry.packageName,
        startedAt: entry.startedAt,
        usedAt: Date.now(),
      })
    }
  }

  /** A remembered prototype as `recent` and `archived` send it, named as a running row is. */
  function rememberedRow(record, names) {
    return {
      key: record.key,
      projectRoot: record.projectRoot,
      port: record.appPort,
      url: record.appUrl,
      name: appName(record),
      givenName: givenAppName(names, record.projectRoot, record.appPort),
      packageName: record.packageName,
      // The script it was last started with, which the page starts it with again.
      devScript: record.devScript,
      lastUsedAt: record.lastUsedAt,
      archivedAt: record.archivedAt,
    }
  }

  /** The live editor this screen started for a prototype, or undefined. */
  const liveFor = (key) => liveRecords().find((record) => prototypeKey(record.projectRoot, record.appPort) === key)
  /*
   * Whether an editor of this screen that started the app's dev server itself
   * is stopping now: that server goes with it, so the app still answering
   * for a moment is not one left running in a terminal.
   */
  const stoppingOwn = (key) =>
    [...records.values()].some((record) => record.state === "stopping" && record.devScript && prototypeKey(record.projectRoot, record.appPort) === key)

  /** Whether the app a key names answers on its port now and is not going with an editor of this screen. */
  async function answersNow(key) {
    if (stoppingOwn(key)) return false
    const registry = readRegistry()
    const apps = await scanApps().catch(() => [])
    return apps.some((raw) => {
      const app = projectFromEditor(raw, registry)
      return Boolean(app.projectRoot) && prototypeKey(app.projectRoot, app.port) === key
    })
  }

  /*
   * The prototype a key names: remembered, or a running app on the last list
   * that was never edited (archiving it is the first thing anyone did to it).
   */
  function knownPrototype(key) {
    const remembered = findPrototype(key)
    if (remembered) return { record: remembered, listed: null }
    const registry = readRegistry()
    const listed = (lastScan?.apps ?? [])
      .map((raw) => projectFromEditor(raw, registry))
      .find((app) => app.projectRoot && prototypeKey(app.projectRoot, app.port) === key)
    return listed ? { record: null, listed } : null
  }

  const keyOf = (body) => (typeof body?.key === "string" ? body.key : "")
  const unknownKey = () => badRequest("That app is not on the list any more. Reload this page to see the list again.", 404)

  /*
   * A choice of app: from the page's POST /api/start, or from `resume` after
   * a restart. Throws a 4xx error for a choice that cannot start.
   */
  function startChoice(body) {
    const { appUrl, appPort, appPath } = parseAppUrl(body.url)
    const { projectRoot, manifest, packageName } = resolveProject(body.projectRoot)
    const devScript = resolveDevScript(body.devScript, projectRoot, manifest)
    /*
     * A bare address — a row click, or an origin typed alone — opens the page
     * that app was last used on. Copies of one template share a home page,
     * so opening the root of the app picked looked like a different app.
     */
    const remembered = lastPage({ port: appPort, projectRoot })
    // A folder of pages is found again by its page alone (`recallPages` in
    // local-apps.mjs), so the page asked for is filed now. The editor files a
    // page only once the person has used it, and an app the person started
    // and stopped unused would drop off the list.
    if (appPath && isPlainHtmlProject(projectRoot, manifest)) rememberPage({ port: appPort, projectRoot, page: appPath })
    /*
     * Every start is a use of the prototype (runtime/prototypes.mjs), and a use
     * takes it out of the archive, whichever surface asked: this page, the
     * editor's app menu, the desk, an Undo, a resume after an update.
     */
    rememberPrototype({ projectRoot, appPort, appUrl, packageName, devScript, restore: true })

    /*
     * One app, one editor. A second press for an app already starting or
     * running — a double click, a page reloaded mid-boot, a second tab — is
     * that editor, and nothing is started or stopped for it.
     *
     * Every answer is `{ ok, id, existing, replaced, url }`. `url` is the
     * editor's address with its landing page once it is up, else null; a
     * caller handed `id: null` has no editor here to poll, and goes to `url`.
     */
    const live = liveRecords()
    const sameApp = live.find(
      (record) => record.appPort === appPort && realFolder(record.projectRoot) === realFolder(projectRoot)
    )
    if (sameApp) {
      sameApp.path = appPath || (remembered ?? sameApp.path)
      latest = sameApp.id
      return { ok: true, id: sameApp.id, existing: true, replaced: null, url: browserUrl(sameApp) }
    }

    /*
     * An editor this screen did not start counts too. `/api/apps` marks a
     * row as edited when the registry has one for it, so starting a second
     * here would put two editors on one app. That editor has no id on this
     * screen, so the answer carries its address instead.
     */
    const elsewhere = registryEditorFor(appPort, projectRoot)
    if (elsewhere) {
      return {
        ok: true,
        id: null,
        existing: true,
        replaced: null,
        url: inBrowser(elsewhere.url ?? `http://${LOOPBACK}:${elsewhere.proxyPort}`) + (appPath || (remembered ?? "")),
      }
    }

    // The same port from another folder is another app, and the port can only
    // be proxied for one of them: the old editor is replaced, and only it.
    const displaced = live.find((record) => record.appPort === appPort)
    if (displaced) {
      const queued = displaced.state === "starting"
      transition(displaced.id, "stop", {
        reason: `The editor for ${appName(displaced)} was replaced by ${appName({ projectRoot, packageName })}.`,
      })
      // One still starting may be waiting in the queue, and spawning it only
      // to kill it can start its dev server for nothing. It is cancelled
      // the way Stop cancels it; a spawned one is stopped by either path.
      if (queued) stops.push({ id: displaced.id })
    }
    // Else an editor of this app's port may still be on its way out (Stop,
    // then Start again before it exited). The new one waits for it.
    const stopping = displaced ? null : [...records.values()].findLast((record) => record.state === "stopping" && record.appPort === appPort)

    const id = String(nextId++)
    const choice = { id, appUrl, appPort, projectRoot, devScript, packageName, replaces: (displaced ?? stopping)?.id ?? null }
    records.set(id, {
      id,
      state: "starting",
      appUrl,
      appPort,
      projectRoot,
      packageName,
      devScript,
      path: appPath || (remembered ?? ""),
      url: null,
      editing: null,
      reason: null,
    })
    latest = id
    liveCountChanged()
    log(`[designlayer] editing ${appUrl}${appPath} from ${projectRoot}`)
    choices.push(choice)
    return { ok: true, id, existing: false, replaced: choice.replaces, url: null }
  }

  /*
   * One restart per entry into "updated", however many presses or tabs asked
   * for the update: the subscription is the only caller of `onRestart`. A
   * restart that throws becomes the updater's error, with the reason.
   */
  let restartTimer = null
  let updaterWas = updater?.status().state ?? null
  const unsubscribe = updater?.onChange((status) => {
    const entered = status.state === "updated" && updaterWas !== "updated"
    updaterWas = status.state
    if (!entered || !onRestart) return
    log("[designlayer] restarting to run the update")
    clearTimeout(restartTimer)
    restartTimer = setTimeout(() => {
      Promise.resolve()
        .then(() => onRestart(resumable()))
        .catch((error) => updater.restartFailed(error?.message ?? String(error)))
    }, RESTART_DELAY_MS)
  })

  // The page is a pure function of modules already loaded and the stored
  // accent, so it is built once per accent, on the first ask, rather than as
  // a large template on every load. The accent is read on every load: another
  // window or an editor may have changed it.
  const pages = new Map()
  const pageFor = (accent) => {
    if (!pages.has(accent)) pages.set(accent, startScreenPage({ accent }))
    return pages.get(accent)
  }

  // Read-only and stateless, all of them, except `/api/start` and `/api/stop`
  // — which are the point — `POST /api/agents`, the update, and the MCP
  // routes at the end, which only an editor can call.
  const routes = {
    "GET /": (_req, res) => send(res, 200, "text/html; charset=utf-8", pageFor(pageAccent(readAccent()))),
    /*
     * The accent color, picked under Appearance. Stored in the machine store
     * every editor origin copies at boot (runtime/appearance.mjs), so the
     * editors, the desk and this page agree. The page inlines the value at
     * render, so there is no GET.
     */
    "POST /api/appearance": async (req, res) => {
      const body = await readJsonBody(req)
      const accent = body && typeof body === "object" ? body.accent : undefined
      if (!isAccentId(accent)) throw badRequest("That is not one of the accent colors, so nothing was changed.")
      if (!writeAccent(accent)) throw badRequest("Could not save the accent color. Try again.", 500)
      sendJson(res, 200, { accent })
    },
    /*
     * Each row also says whether that app already has an editor, so opening it
     * goes to that editor instead of starting another. Worked out per answer,
     * not cached with the scan: editors come and go faster than it expires.
     */
    "GET /api/apps": async (_req, res) => {
      const apps = await scanApps()
      const registry = readRegistry()
      const names = deskNames()
      rememberRegistry(registry)
      const prototypes = new Map(listPrototypes().map((record) => [record.key, record]))
      const rows = apps.map((raw) => {
        const app = projectFromEditor(raw, registry)
        const key = prototypeKey(app.projectRoot, app.port)
        return { ...app, key, givenName: givenAppName(names, app.projectRoot, app.port), editor: editorForApp(app, registry) }
      })
      const shown = rows.filter((row) => prototypes.get(row.key)?.archivedAt == null)
      const running = new Set(rows.map((row) => row.key))
      const busyPorts = new Set(rows.map((row) => row.port))
      const records = [...prototypes.values()]
      sendJson(res, 200, {
        apps: shown,
        /*
         * Not running, so a row can start it again. A port another app answers
         * on now is left out: its dev server could not bind there, and choosing
         * the row would put this folder's editor in front of that app. A
         * folder that is gone has nothing to start, and stays in the file.
         */
        recent: records
          .filter((record) => record.archivedAt === null && !running.has(record.key) && !busyPorts.has(record.appPort))
          .filter((record) => fs.existsSync(record.projectRoot))
          .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
          .map((record) => rememberedRow(record, names)),
        archived: records
          .filter((record) => record.archivedAt !== null)
          .sort((a, b) => b.archivedAt - a.archivedAt)
          .map((record) => {
            const row = rememberedRow(record, names)
            if (!fs.existsSync(record.projectRoot)) return { ...row, missing: true }
            // Archived while an editor or dev server this screen cannot stop
            // (started in a terminal) kept it up: the row says so, since the
            // archive alone did not stop it.
            return running.has(record.key) && !stoppingOwn(record.key) ? { ...row, running: true } : row
          }),
      })
    },
    /*
     * The folder behind a typed address. An address that names a page is
     * first matched to the file that page was served from, which is the only
     * way a static server says where its folder is, and one server can serve
     * several. Then the scan answers for every app it listed, and an address
     * it did not list is asked of the process on that port. `project` is null
     * when none of them knows, which the page says out loud.
     *
     * `running` says whether anything answers on that port, so the page does
     * not ask for a dev script to start an app that is already up.
     */
    "GET /api/app-folder": async (_req, res, url) => {
      const { appPort, appPath } = parseAppUrl(url.searchParams.get("url") ?? "")
      const byPage = /^\/[^?#]/.test(appPath) ? projectRootForPage(appPort, appPath) : null
      const listed = (await scanApps()).find((app) => app.port === appPort)
      const root = (await byPage) ?? (listed ? listed.projectRoot : await projectRootForPort(appPort))
      const running =
        Boolean(listed) || (await Promise.all(LOOPBACK_ADDRESSES.map((host) => probePort(host, appPort)))).some(Boolean)
      sendJson(res, 200, { project: root ? describeProject(root) : null, running })
    },
    "GET /api/project": (_req, res, url) => {
      const dir = pastedPath(url.searchParams.get("path") ?? "")
      if (!path.isAbsolute(dir)) throw badRequest("Ask for a folder by its full path.")
      sendJson(res, 200, { project: describeProject(dir) })
    },
    /*
     * What the page needs to decide which face to show: the editor's URL if one
     * is up, what it is editing so a tab that merely arrived here can be told,
     * and the sentence explaining an editor that is gone. `ready`, `url`,
     * `editing` and `stopped` keep the shape they had when there was one
     * editor, and answer for the most recent choice; `editors` lists the live
     * ones.
     *
     * `?id=` asks about one editor. A stopping editor already answers with
     * the sentence it was stopped with, as a gone one does. An id this screen
     * does not know — an editor stopped long ago, or a screen restarted since
     * — answers with a sentence rather than a 404, so a poller stops instead
     * of retrying.
     *
     * Every URL is the proxy's origin with the page put back on: this is where
     * the two halves of the typed address meet again, so the tab that presses
     * Start and the card's "Continue" link both go to the same place.
     */
    "GET /api/status": (_req, res, url) => {
      const id = url.searchParams.get("id")
      if (id !== null) {
        const record = records.get(id)
        if (record) {
          const { ready, url: editorUrl, editing, stopped } = statusOf(record)
          sendJson(res, 200, ready ? { ready, url: editorUrl, editing, stopped } : { ready, editing, stopped })
          return
        }
        sendJson(res, 200, {
          ready: false,
          editing: null,
          stopped: "That editor is no longer running. Choose an app to start again.",
        })
        return
      }
      const status = statusOf(latest === null ? null : records.get(latest))
      const names = deskNames()
      sendJson(res, 200, { ...status, editors: liveRecords().map((record) => editorRow(record, names)) })
    },
    "POST /api/start": async (req, res) => {
      const body = await readJsonBody(req)
      if (!body) throw badRequest("Choose an app and a project folder before starting.")
      sendJson(res, 200, startChoice(body))
    },
    /*
     * Stop one editor, and only that one. The supervisor does the killing; the
     * record turns "stopping" now, so the editor leaves every list the moment
     * Stop is pressed rather than when its process gets round to exiting.
     */
    "POST /api/stop": async (req, res) => {
      const body = (await readJsonBody(req)) ?? {}
      const id = typeof body.id === "string" ? body.id : String(body.id ?? "")
      const record = records.get(id)
      if (!record || !isLive(record)) throw badRequest("No editor with that id is running.", 404)
      transition(id, "stop", { reason: `The editor for ${appName(record)} was stopped. Choose an app to start again.` })
      log(`[designlayer] stopping the editor for ${appName(record)}`)
      stops.push({ id })
      sendJson(res, 200, { ok: true })
    },
    /*
     * Put a prototype away: out of every list, with everything it had kept
     * (runtime/prototypes.mjs). An editor this screen started for it stops the
     * way Stop stops one, and the answer carries what an Undo needs to start
     * it again. An editor started elsewhere has no way to be stopped from
     * here, so it runs on, out of the lists.
     */
    "POST /api/prototypes/archive": async (req, res) => {
      const key = keyOf(await readJsonBody(req))
      const known = knownPrototype(key)
      if (!known) throw unknownKey()
      const record = archivePrototype(key, known.listed && {
        projectRoot: known.listed.projectRoot,
        appPort: known.listed.port,
        appUrl: known.listed.url,
        packageName: known.listed.packageName,
      })
      if (!record) throw unknownKey()
      const name = givenAppName(deskNames(), record.projectRoot, record.appPort) ?? appName(record)
      const live = liveFor(key)
      let editor = null
      let stoppedOrphan = false
      if (live) {
        editor = { url: live.appUrl + (live.path ?? ""), projectRoot: live.projectRoot }
        transition(live.id, "stop", { reason: `The editor for ${appName(live)} was stopped because the app was archived.` })
        log(`[designlayer] archived ${name} and stopped its editor`)
        stops.push({ id: live.id })
      } else {
        log(`[designlayer] archived ${name}`)
        stoppedOrphan = stopOrphanedDevServers(record.projectRoot, record.appPort)
        // A scan from before the stop would still list the server just stopped.
        if (stoppedOrphan) lastScan = null
      }
      /*
       * `running`: the app still answers on its port, kept up by an editor or
       * dev server this screen cannot stop (a terminal). The archived row says
       * "Still running" by the same rule (GET /api/apps); a tab's menu has no
       * row to say it in, so its toast reads this. A dev server just stopped
       * here may answer for a moment longer, and is not one left running.
       *
       * The archive is done before this is asked, so the answer does not wait
       * for a slow scan: a scan under SCAN_REUSE_MS old answers at once, and a
       * new one gets `archiveRunningMs`, after which `running` is null
       * (unknown) and the scan finishes for the next list (round 6 review S1:
       * a full scan behind a slow dev server outlasted the desk's 3 s wait,
       * and the tab said "Could not archive" for an archive that happened).
       */
      let timer = null
      const running = stoppedOrphan
        ? false
        : await Promise.race([
            answersNow(key),
            new Promise((resolve) => {
              timer = setTimeout(() => resolve(null), archiveRunningMs)
            }),
          ]).finally(() => clearTimeout(timer))
      sendJson(res, 200, { ok: true, key, name, stopped: Boolean(live), editor, running })
    },
    /*
     * Back on the lists. With `reopen`, the editor an archive stopped starts
     * again through the same path a Start takes, with the dev script the
     * prototype was last started with: the editor attaches to a server that
     * already answers, and starts it when nothing does.
     */
    "POST /api/prototypes/restore": async (req, res) => {
      const body = (await readJsonBody(req)) ?? {}
      const key = keyOf(body)
      const record = restorePrototype(key)
      if (!record) throw unknownKey()
      const name = givenAppName(deskNames(), record.projectRoot, record.appPort) ?? appName(record)
      log(`[designlayer] restored ${name}`)
      const reopen = body.reopen && typeof body.reopen === "object" ? body.reopen : null
      let started = null
      if (reopen && typeof reopen.url === "string" && typeof reopen.projectRoot === "string") {
        const choice = { url: reopen.url, projectRoot: reopen.projectRoot, devScript: record.devScript }
        try {
          started = startChoice(choice)
        } catch (error) {
          // A script renamed since is no reason to leave the app stopped.
          if (!record.devScript || error?.statusCode !== 400) throw error
          started = startChoice({ ...choice, devScript: null })
        }
      }
      sendJson(res, 200, { ok: true, key, name, started })
    },
    /*
     * The page's Agents section: which local agents DesignLayer may start,
     * and Connect (a check that starts the agent, waits for its answer and
     * stops it) or Disconnect. The page's own, so no token: loopback and a
     * JSON body guard it like Start and Stop, and the body names a catalog
     * id that the hub checks; nothing in it is run or used as a path. A
     * screen without the hub starts no agents.
     */
    "GET /api/agents": async (_req, res) => sendJson(res, 200, mcpHub ? await mcpHub.agentConnections() : { agents: [] }),
    "POST /api/agents": async (req, res) => {
      const body = await readJsonBody(req)
      if (!mcpHub) throw badRequest("This start screen does not start agents, so nothing was changed.", 503)
      sendJson(res, ...(await mcpHub.connectAgent(body)))
    },
    // "Stay on between apps": where the endpoint is, a send to record on it,
    // and the switch itself. See runtime/mcp-hub.mjs.
    "GET /api/mcp": (req, res) => {
      const { hub, scope } = hubFor(req)
      sendJson(res, 200, hub.status(scope))
    },
    "POST /api/mcp/push": async (req, res) => {
      const { hub, scope } = hubFor(req)
      sendJson(res, 200, hub.push((await readJsonBody(req, MAX_BRIEF_BYTES)) ?? {}, scope))
    },
    // The loop back to the page: a chat's send registered for its agent to
    // resolve, and the states the editors' pages poll. See runtime/mcp-hub.mjs.
    "POST /api/mcp/register": async (req, res) => {
      const { hub, scope } = hubFor(req)
      sendJson(res, 200, hub.register((await readJsonBody(req)) ?? {}, scope))
    },
    "GET /api/mcp/changes": (req, res, url) => {
      const { hub, scope } = hubFor(req)
      sendJson(res, 200, hub.changes(url.searchParams.get("ids"), url.searchParams.get("root"), scope))
    },
    "POST /api/mcp/stay": async (req, res) => {
      const { hub, scope } = hubFor(req)
      // The changes an editor hands over carry briefs, so the cap is a brief's.
      const body = (await readJsonBody(req, MAX_BRIEF_BYTES)) ?? {}
      sendJson(res, 200, await hub.stay(body.on === true, Array.isArray(body.pending) ? body.pending : [], scope))
    },
    // Agent runs DesignLayer starts itself, held here for every editor this
    // screen started (runtime/agent-service.mjs through runtime/mcp-hub.mjs).
    // Each names the editor's project root; ids are in the query or the body.
    "GET /api/agent/agents": async (req, res, url) => sendJson(res, ...(await agentRoute(req, "agents", () => Object.fromEntries(url.searchParams)))),
    "GET /api/agent/changes": async (req, res, url) => sendJson(res, ...(await agentRoute(req, "changes", () => Object.fromEntries(url.searchParams)))),
    "GET /api/agent/run": async (req, res, url) => sendJson(res, ...(await agentRoute(req, "run", () => Object.fromEntries(url.searchParams)))),
    "POST /api/agent/start": async (req, res) => sendJson(res, ...(await agentRoute(req, "start", async () => (await readJsonBody(req, MAX_BRIEF_BYTES)) ?? {}))),
    "POST /api/agent/stop": async (req, res) => sendJson(res, ...(await agentRoute(req, "stop", async () => (await readJsonBody(req)) ?? {}))),
    "POST /api/agent/permission": async (req, res) => sendJson(res, ...(await agentRoute(req, "permission", async () => (await readJsonBody(req)) ?? {}))),
    "POST /api/agent/reply": async (req, res) => sendJson(res, ...(await agentRoute(req, "reply", async () => (await readJsonBody(req)) ?? {}))),
    "POST /api/agent/undo": async (req, res) => sendJson(res, ...(await agentRoute(req, "undo", async () => (await readJsonBody(req)) ?? {}))),
    /*
     * Updates (runtime/updater.mjs). `openEditors` lets the page say what a
     * restart touches. `off` means this screen was started without an
     * updater, which only tests and embedders do.
     */
    "GET /api/update": (_req, res) =>
      sendJson(res, 200, updater ? { ...updater.status(), openEditors: liveRecords().length } : { state: "off" }),
    /*
     * Update, then restart: one press. It answers at once, since an update
     * takes up to a few minutes, and the answer already says "updating"; the
     * page follows along on GET /api/update, and through the restart, when
     * this server is briefly gone. The restart itself is the subscription
     * above, so a second press, or a second tab, is the same update.
     */
    "POST /api/update/apply": (_req, res) => {
      if (!updater) throw badRequest("This start screen has no updater.", 404)
      void updater.apply()
      sendJson(res, 202, { ...updater.status(), openEditors: liveRecords().length })
    },
  }

  // The URL is parsed in here rather than in the listener so that a malformed
  // request line answers through the one error path instead of throwing at the
  // server, where an uncaught exception would take the CLI down with it.
  async function route(req, res) {
    const url = new URL(req.url ?? "/", `http://${LOOPBACK}`)
    const handler = routes[`${req.method} ${url.pathname}`]
    /*
     * Every POST here changes something, and a form or a `text/plain` fetch
     * from any page on a loopback origin (a dev server, a proxied app) reaches
     * this server without a preflight: the Origin check passes, since that
     * page IS on loopback. A JSON body needs a preflight this server never
     * answers, so requiring one leaves only the page and its own callers.
     */
    if (handler && req.method === "POST" && !isJsonRequest(req)) {
      throw badRequest("Send the request body as JSON (content-type: application/json).", 415)
    }
    if (handler) return handler(req, res, url)
    const known = Object.keys(routes).find((key) => key.endsWith(` ${url.pathname}`))
    throw known
      ? badRequest(`${url.pathname} accepts ${known.split(" ")[0]} only`, 405)
      : badRequest(`No start screen route for ${url.pathname}`, 404)
  }

  const server = http.createServer((req, res) => {
    if (!isLocalRequest(req)) {
      sendJson(res, 403, { error: "The start screen is loopback-only" })
      return
    }

    route(req, res).catch((error) => {
      if (res.headersSent) {
        res.end()
        return
      }
      sendJson(res, Number(error?.statusCode) || 500, {
        error: error?.message ?? "The start screen could not handle that request",
      })
    })
  })

  function listenOn(candidate) {
    return new Promise((resolve, reject) => {
      const onError = (error) => reject(error)
      server.once("error", onError)
      server.listen(candidate, host, () => {
        server.removeListener("error", onError)
        resolve()
      })
    })
  }

  try {
    await listenOn(port)
  } catch (error) {
    // Only the preferred port steps aside. A port asked for by name is a port
    // somebody is pointing something else at, so a silent move would be worse
    // than the refusal.
    if (error.code !== "EADDRINUSE" || port !== preferredPort) throw error
    await listenOn(0)
  }

  await mcpHub?.boot()

  return {
    url: `http://${host}:${server.address().port}`,
    /**
     * The screen's own token for the hub routes above: for its in-process
     * tools and tests, never handed to a child. An editor gets its own from
     * `editorToken`.
     */
    mcpToken: mcpHub?.token ?? null,

    /**
     * A token for one editor, bound to its project folder: the hub routes
     * refuse it for any other folder. `choice.id` is the editor's id here, for
     * an editor this screen starts (the token goes when it ends); an editor
     * joined from elsewhere passes none, and its token goes once no editor
     * runs for its folder. Null when this screen serves no MCP, and null
     * when the folder cannot be read as a plain folder (the token is bound
     * to its identity): the editor still starts, without the hub's routes.
     */
    editorToken(choice) {
      if (!mcpHub) return null
      try {
        return mcpHub.mintEditorToken(choice.projectRoot, { editor: choice.id ?? null })
      } catch (error) {
        log(`[designlayer] no MCP token for ${choice.projectRoot} (${error.message})`)
        return null
      }
    },

    /**
     * The next choice that needs a process, whenever the user makes it:
     * `{ id, appUrl, appPort, projectRoot, devScript, packageName, replaces }`.
     *
     * A press for an app that already has an editor is answered here and never
     * reaches this queue. `replaces` is the id of the one editor to stop and
     * wait for first — same app port, another folder; or an editor of that
     * port still stopping — or null; no other editor is touched. Choices
     * queue, so two presses that land while the supervisor is busy spawning
     * are both delivered.
     */
    nextChoice() {
      return choices.next()
    },

    /**
     * The next editor the user asked to stop with POST /api/stop, or a
     * replaced one still starting: `{ id }`.
     *
     * The record is already "stopping" when this resolves; the supervisor's
     * part is to end the process, quietly, since the reason is already on
     * record, and then to say so with `reportStopped`. Rejects when the screen
     * closes, like `nextChoice`.
     */
    nextStop() {
      return stops.next()
    },

    /**
     * Starts again the editors a restart stopped (`resumable` above, through
     * runtime/updater.mjs `saveResume`). One that can no longer start, such
     * as a deleted folder, is skipped and logged.
     */
    resume(entries) {
      for (const entry of entries) {
        try {
          startChoice(entry)
        } catch (error) {
          log(`[designlayer] could not reopen ${entry.url} after the restart: ${error.message}`)
        }
      }
    },

    /**
     * Editor `id`'s proxy is up at `url`, said in memory over the supervisor's
     * IPC rather than through the endpoint file, which fails outright when the
     * project folder is somewhere macOS will not let this process write.
     *
     * `current` is what the editor is editing, for the tab that arrives here
     * later and has to be told what is already running rather than bounced into
     * it. An id this screen has let go of — stopped or replaced while it
     * booted — is ignored, so a late "ready" cannot bring an editor back.
     */
    reportReady(url, current, id) {
      // Ours even when ignored below: a replaced editor still running is in
      // the registry until it exits.
      const port = portOfOrigin(url)
      if (port) startedPorts.add(port)
      transition(String(id), "ready", {
        url,
        editing: current ? { ...current, name: current.name ?? appName(current) } : null,
      })
    },

    /**
     * Editor `id`'s process is over. On its own — it crashed, its port was
     * taken, its project turned out not to be one — `reason` is the sentence
     * the screen carries for a tab polling it, rather than leaving a page that
     * polls forever for a process nobody is running. After a Stop or a
     * replacement it keeps the reason it was stopped with.
     */
    reportStopped(reason, id) {
      // First: a record already dropped from the list still had a token.
      mcpHub?.forgetEditorTokens(String(id))
      transition(String(id), "exit", { reason })
    },

    close() {
      if (closed) return
      closed = true
      unsubscribe?.()
      clearTimeout(restartTimer)
      choices.close()
      stops.close()
      // The page holds a keep-alive socket open for its status poll, and
      // `close()` alone waits for it — leaving the CLI on a screen nobody is
      // looking at any more.
      server.closeAllConnections()
      server.close()
      void mcpHub?.close()
    },
  }
}
