#!/usr/bin/env node

/**
 * The Dezzi desk: a loopback HTTP server that the installed app window
 * loads (the Chrome app, or the Electron window: electron-app.mjs), and the supervisor that keeps the start screen alive for it.
 *
 * Run by the `dev.dezzi.desk` LaunchAgent (see install.mjs). It adds no
 * editor logic of its own: the start screen (cli.mjs --start) still chooses
 * apps and spawns editors, and runtime/editor-registry.mjs still says which
 * editors are running. This process only puts them in one window, and passes
 * that window the pages an editor in a browser tab asks to move into it
 * ("Open in Mac app": POST /api/open, delivered over GET /api/events).
 *
 * Env:
 *   DEZZI_DESK_PORT        port to bind (default 3454)
 */

import { spawn, execFile, execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { readAccent } from "../../runtime/appearance.mjs"
import { listEditors } from "../../runtime/editor-registry.mjs"
import { DEFAULT_DESK_PORT, ensureSystemPath } from "../../runtime/mac-desk.mjs"
import { PREFERRED_START_SCREEN_PORT } from "../../runtime/start-screen.mjs"
import { appName } from "../../runtime/app-name.mjs"
import { lastPage } from "../../runtime/last-pages.mjs"
import { listPrototypes } from "../../runtime/prototypes.mjs"
import { isLoopbackHost } from "../../runtime/chooser-url.mjs"
import { isLocalRequest } from "../../runtime/loopback.mjs"
import { writeFileAtomic } from "../../runtime/state-dir.mjs"
import { currentCommit } from "../../runtime/updater.mjs"
import {
  APP_FEATURES,
  CHROME_BINARY,
  appShim,
  appWindowArgs,
  chromeProfileDir,
  profileChromeCommand,
  quitProfileChrome,
  shimInstalled,
  shimOpenArgs,
} from "./chrome-pipe.mjs"
import { appKey, callJson, startEditor } from "./editor-start.mjs"
import { electronActivateCommand, electronInstalled, electronWindowCommand } from "./electron-app.mjs"
import { TAB_FIELDS, offlinePage, shellPage } from "./shell-page.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..", "..")
const LOOPBACK = "127.0.0.1"
// The host name the window is served on, while the server binds LOOPBACK: the
// editors it frames are on localhost (runtime/launcher.mjs, BROWSER_HOST), and
// a frame on another site gets no SameSite=Lax cookie and partitioned storage.
const DESK_HOST = "localhost"
const ICONS = new Map([
  ["/icons/icon-192.png", ["icon-192.png", "image/png"]],
  ["/icons/icon-512.png", ["icon-512.png", "image/png"]],
  ["/icons/icon-maskable-512.png", ["icon-maskable-512.png", "image/png"]],
  ["/icons/mark.svg", ["mark.svg", "image/svg+xml"]],
])

export function manifest() {
  return {
    id: "/",
    name: "Dezzi",
    short_name: "Dezzi",
    description: "Visual editing for the apps running on this Mac",
    start_url: "/",
    scope: "/",
    display: "standalone",
    display_override: ["window-controls-overlay"],
    theme_color: "#1a1a1a",
    background_color: "#1a1a1a",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }
}

const SERVICE_WORKER = `// Dezzi desk: network first; an offline page when the desk is not running.
const CACHE = "dezzi-desk-v1"
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add("/offline.html")).then(() => self.skipWaiting()))
})
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()))
})
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return
  event.respondWith(fetch(event.request).catch(() => caches.match("/offline.html")))
})
`

/** Registry entries in the shape the shell uses. The registry already swept dead pids. */
function normalizeEditors(entries) {
  return entries.map((entry) => ({
    // The folder first: copies of one template share a package name, and the
    // folder is the name a person gave each copy.
    name: appName(entry) ?? `Editor on ${entry.proxyPort}`,
    // Editors are opened on localhost (runtime/launcher.mjs, BROWSER_HOST); an
    // entry from an older editor may still say 127.0.0.1.
    url: entry.url ? entry.url.replace(/^http:\/\/127\.0\.0\.1:/, "http://localhost:") : `http://localhost:${entry.proxyPort}`,
    projectRoot: entry.projectRoot ?? null,
    appUrl: entry.appUrl ?? null,
    // The page that app was last used on, so a tab opened here lands there.
    page: lastPage({ port: entry.appPort, projectRoot: entry.projectRoot ?? null }),
    pid: entry.pid,
  }))
}

function getJson(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      const chunks = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) })
        } catch {
          resolve({ status: res.statusCode, body: null })
        }
      })
    })
    req.on("timeout", () => req.destroy())
    req.on("error", () => resolve(null))
  })
}

/**
 * Keeps one start screen answering. Reuses one that is already up (another
 * terminal's `npx dezzi`), and never kills what it did not start.
 *
 * One phase, moved only by `transition`. `ready`, `owned`, `pid` and `url` in
 * /api/health are read off it, so they cannot disagree with `state`:
 *
 *   checking  --probe answers-->           external     (someone else's start screen)
 *   checking  --probe silent-->            starting     (spawns one)
 *   starting  --probe answers-->           running
 *   starting  --probe silent-->            starting     (asks again in 700 ms)
 *   running   --probe silent-->            starting     (alive, not answering)
 *   external  --probe silent-->            checking     (the next tick spawns)
 *   starting|running --child exits-->      backoff      (1 s, doubling to 30 s; reset after a minute up)
 *   backoff   --timer-->                   checking
 *   any       --stop()-->                  stopped      (kills the child it started)
 *   disabled  never moves (supervise: false)
 *
 * One tick runs at a time. A tick's probe that resolves after the phase moved
 * on without it (the child exited, or stop() ran) is dropped by its
 * generation, so it can neither spawn a start screen nobody kills nor start a
 * second timer chain. Health reads share the probe in flight, and never spawn.
 */
function createSupervisor({ repoRoot, port, logDir, enabled, log }) {
  let phase = { kind: enabled ? "checking" : "disabled" }
  // Bumped by every move the tick did not make itself: an exit, a stop.
  let generation = 0
  let restarts = 0
  let backoffMs = 1000
  let timer = null
  let ticking = null
  let probing = null
  // Every editor the start screen runs (its /api/status rows), and its update
  // status (GET /api/update) or null. Both are relayed in /api/health.
  let editors = []
  let update = null

  const child = () => (phase.kind === "starting" || phase.kind === "running" ? phase.child : null)
  const answering = () => phase.kind === "running" || phase.kind === "external"
  const probeUrl = () => child()?.url ?? `http://${LOOPBACK}:${port}`
  const logFile = () => path.join(logDir, "start-screen.log")

  function transition(next) {
    phase = next
  }

  function schedule(ms) {
    clearTimeout(timer)
    timer = setTimeout(tick, ms)
  }

  /** One probe at a time; a caller that comes while one is out shares it. */
  function probe() {
    probing ??= (async () => {
      const url = probeUrl()
      const [answer, upd] = await Promise.all([getJson(`${url}/api/status`), getJson(`${url}/api/update`)])
      update = upd?.status === 200 && upd.body?.state && upd.body.state !== "off" ? upd.body : null
      // The start screen's /api/status always carries `ready`; anything else on the port is not it.
      const ok = answer?.status === 200 && Boolean(answer.body) && "ready" in answer.body
      editors = ok && Array.isArray(answer.body.editors) ? answer.body.editors : []
      return ok
    })().finally(() => {
      probing = null
    })
    return probing
  }

  /** What a probe's answer means in the phase it lands in. Backoff waits for its timer. */
  function observe(ok) {
    const own = child()
    if (own) transition({ kind: ok ? "running" : "starting", child: own })
    else if (phase.kind === "checking" || phase.kind === "external") transition({ kind: ok ? "external" : "checking" })
  }

  function enterBackoff(reason) {
    // A start screen that ran a minute was healthy: its crash starts the wait over.
    if (Date.now() - (child()?.startedAt ?? Date.now()) > 60000) backoffMs = 1000
    restarts += 1
    generation += 1
    transition({
      kind: "backoff",
      until: Date.now() + backoffMs,
      detail: `${reason} Restarting in ${Math.round(backoffMs / 1000)} s — see ${logFile()}.`,
    })
    schedule(backoffMs)
    backoffMs = Math.min(backoffMs * 2, 30000)
  }

  function spawnStartScreen() {
    fs.mkdirSync(logDir, { recursive: true })
    const out = fs.openSync(logFile(), "a")
    const args = [path.join(repoRoot, "cli.mjs"), "--start", "--no-open"]
    if (port !== PREFERRED_START_SCREEN_PORT) args.push("--start-screen-port", String(port))
    // cwd is home, not the repo: the start screen then loads no project config,
    // and each chosen app is started with its own --project-root anyway.
    const proc = spawn(process.execPath, args, {
      cwd: os.homedir(),
      stdio: ["ignore", "pipe", out],
      // DEZZI_DESK_CHILD: after an update, the desk's own restart
      // restarts this start screen, so it does not restart itself (cli.mjs).
      // PATH keeps standard system dirs even when launchd loaded an older plist.
      env: { ...process.env, PATH: ensureSystemPath(process.env.PATH), FORCE_COLOR: "0", DEZZI_DESK_CHILD: "1" },
    })
    fs.closeSync(out)
    const own = { proc, pid: proc.pid, url: null, startedAt: Date.now() }
    transition({ kind: "starting", child: own })
    log(`[desk] started start screen pid ${proc.pid}: node ${args.join(" ")}`)
    const logStream = fs.createWriteStream(logFile(), { flags: "a" })
    let pending = ""
    proc.stdout.on("data", (chunk) => {
      logStream.write(chunk)
      pending += chunk.toString()
      let nl
      while ((nl = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, nl)
        pending = pending.slice(nl + 1)
        // cli.mjs prints this once it has bound (on 3455, or wherever the OS put it).
        const match = line.match(/open (http:\/\/[^\s]+) to choose an app/)
        if (match) own.url = match[1]
      }
    })
    // A spawn that fails emits "error" and may never emit "exit".
    proc.once("error", (error) => {
      log(`[desk] start screen could not run: ${error.message}`)
      if (child() === own) enterBackoff(`The start screen could not run (${error.message}).`)
    })
    proc.once("exit", (code, signal) => {
      logStream.end()
      log(`[desk] start screen exited (${signal ?? code})`)
      if (child() !== own) return
      enterBackoff(`The start screen stopped (${signal ?? `code ${code}`}).`)
    })
  }

  function tick() {
    if (phase.kind === "stopped" || phase.kind === "disabled") return Promise.resolve()
    ticking ??= (async () => {
      clearTimeout(timer)
      if (phase.kind === "backoff") transition({ kind: "checking" })
      const at = generation
      const ok = await probe()
      if (at !== generation) return
      observe(ok)
      if (phase.kind === "checking") spawnStartScreen()
      schedule(answering() ? 5000 : 700)
    })()
      .catch((error) => {
        // A start screen that cannot even be spawned (its log folder cannot be
        // written) waits like one that crashed, instead of ending the desk.
        log(`[desk] could not start the start screen: ${error.message}`)
        if (phase.kind !== "stopped") enterBackoff(`The start screen could not start (${error.message}).`)
      })
      .finally(() => {
        ticking = null
      })
    return ticking
  }

  return {
    /** The start screen as /api/health reports it. */
    snapshot() {
      const own = child()
      return {
        state: phase.kind,
        ready: answering(),
        url: answering() ? probeUrl() : null,
        owned: Boolean(own),
        pid: own?.pid ?? null,
        restarts,
        detail: phase.kind === "starting" ? "Starting the start screen…" : phase.kind === "backoff" ? phase.detail : null,
        editors,
        update,
      }
    },
    start() {
      tick()
    },
    /**
     * Health reads call this so the page sees the start screen within one
     * poll. It shares the probe in flight and never spawns: a start screen
     * that went away is the next tick's to start, and a backoff keeps its wait.
     */
    async refresh() {
      if (phase.kind === "disabled" || phase.kind === "stopped" || phase.kind === "backoff") return
      const at = generation
      const ok = await probe()
      if (at !== generation) return
      observe(ok)
      if (phase.kind === "checking") schedule(0)
    },
    stop() {
      const own = child()
      generation += 1
      transition({ kind: "stopped" })
      clearTimeout(timer)
      if (own) own.proc.kill("SIGTERM")
    },
  }
}

/**
 * CORS for the editor, which lives on another loopback port.
 *
 * "Open in Mac app" is a POST from the chrome in a browser tab, a different
 * origin from the desk, so the answer needs `Access-Control-Allow-Origin` to be
 * readable there. Only a loopback Origin is echoed; `isLocalRequest` has
 * already refused the rest.
 */
function corsHeaders(req) {
  const origin = req.headers.origin
  return origin && isLoopbackHost(origin) ? { "access-control-allow-origin": origin, vary: "Origin" } : {}
}

/**
 * A page the Mac app may be asked to open: an http(s) URL on this machine's
 * loopback, and not the desk itself (the desk inside one of its own tabs is not
 * an editor). Anything else is refused with a sentence the editor can show.
 */
function openableUrl(value, deskPort) {
  let url
  try {
    url = new URL(String(value ?? ""))
  } catch {
    return { error: "Open needs a full URL, like http://localhost:3466/studio" }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { error: "Only http pages can open in the Mac app" }
  if (!isLoopbackHost(url.host)) return { error: "Only pages on this Mac (127.0.0.1 or localhost) can open in the Mac app" }
  if (Number(url.port) === Number(deskPort)) return { error: "That is the Mac app's own page" }
  // One spelling of this machine: localhost, the host name editors register
  // under and apps treat as their dev host. On 127.0.0.1 an app can show its
  // signed-out screen instead of itself.
  if (url.hostname === LOOPBACK) url.hostname = "localhost"
  return { url: url.href }
}

let lastLaunch = 0

/**
 * Brings the Mac app forward, launching it if it is not running, and says
 * whether it did anything.
 *
 * `open` on the installed shim is what clicking the Dock icon does: it raises
 * the window that is up, or launches the app. It also passes APP_FEATURES,
 * which the shim hands on to the Chrome it starts (`open` passes arguments
 * only when it launches). Without the shim (the `--app-window` fallback) there
 * is no app to raise, only Chrome, and starting it again opens a second window
 * instead of raising the first. So that path runs only while no window is
 * listening and no launch is already under way; a window that is up gets the
 * page over its event stream either way.
 *
 * The Electron window, when it is installed, comes first: `open` on it
 * raises or launches it the same way.
 */
export function activateApp(deskUrl, { listening = 0, home = os.homedir(), exec = execFile } = {}) {
  const done = (error) => {
    if (error) console.warn(`${new Date().toISOString()} [desk] could not bring the app forward: ${error.message}`)
  }
  if (electronInstalled(home)) {
    const [cmd, argv] = electronActivateCommand(home)
    exec(cmd, argv, done)
    return true
  }
  if (shimInstalled()) {
    execFile("/usr/bin/open", shimOpenArgs(), done)
    return true
  }
  if (listening > 0 || Date.now() - lastLaunch < 15_000) return false
  lastLaunch = Date.now()
  // The same command line as install.mjs --app-window.
  const child = spawn(CHROME_BINARY, appWindowArgs([`--app=${deskUrl}/`]), { detached: true, stdio: "ignore" })
  child.on("error", done)
  child.unref()
  return true
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const shimRunning = () => {
  try {
    execFileSync("/usr/bin/pgrep", ["-f", path.join(appShim(), "Contents", "MacOS", "app_mode_loader")])
    return true
  } catch {
    return false
  }
}

/**
 * Quits the app's Chrome and opens the app again with APP_FEATURES.
 *
 * Chrome quits cleanly on SIGTERM and the window's tabs are in localStorage, so
 * the window comes back as it was. The shim goes away with its Chrome; `open`
 * waits for that, because a shim still running would only be raised, and its
 * arguments dropped.
 */
async function relaunchApp() {
  if (!(await quitProfileChrome(chromeProfileDir()))) return false
  for (let waited = 0; waited < 5000 && shimRunning(); waited += 250) await sleep(250)
  execFile("/usr/bin/open", shimOpenArgs(), (error) => {
    if (error) console.warn(`${new Date().toISOString()} [desk] could not reopen the app: ${error.message}`)
  })
  return true
}

/**
 * Pages waiting to be opened, and the windows listening for them.
 *
 * A request made while the app window is up goes straight to it over the event
 * stream. One made while it is closed waits here — for a minute at most, so a
 * stale request does not ambush the next launch — and is handed to the first
 * window that connects, which is usually the launch the request caused.
 *
 * The app's own windows come first. The desk page can also be open in an
 * ordinary browser tab, and that tab takes a page only when no app window is
 * up: "Open in Mac app" should land in the app.
 */
export function createOpenQueue({ maxAgeMs = 60_000 } = {}) {
  const clients = new Map()
  let pending = []
  let nextId = 1
  const fresh = (item) => Date.now() - item.at < maxAgeMs
  const write = (res, item) => res.write(`event: open-url\ndata: ${JSON.stringify(item)}\n\n`)
  return {
    request(url) {
      const item = { id: nextId++, url, at: Date.now() }
      const apps = [...clients].filter(([, client]) => client.app).map(([res]) => res)
      const targets = apps.length ? apps : [...clients.keys()]
      for (const res of targets) write(res, item)
      if (!targets.length) pending = [...pending.filter(fresh), item].slice(-10)
      return { item, delivered: targets.length }
    },
    subscribe(res, { app = false } = {}) {
      clients.set(res, { app })
      const due = pending.filter(fresh)
      pending = []
      for (const item of due) write(res, item)
      return () => clients.delete(res)
    },
    get listening() {
      return clients.size
    },
  }
}

async function readBody(req, limit = 16 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error("Request body too large"), { status: 413 })
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString("utf8").trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw Object.assign(new Error("Request body must be JSON"), { status: 400 })
  }
}

function send(res, status, type, body, extra = {}) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body)
  res.writeHead(status, {
    "content-type": type,
    "content-length": String(buffer.byteLength),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extra,
  })
  res.end(buffer)
}
const sendJson = (res, status, payload, extra) =>
  send(res, status, "application/json; charset=utf-8", JSON.stringify(payload), extra)

let picking = null
function pickFolder() {
  // One dialog at a time; a second press waits for the first answer.
  picking ??= new Promise((resolve) => {
    execFile(
      "/usr/bin/osascript",
      ["-e", 'POSIX path of (choose folder with prompt "Choose your app folder")'],
      { timeout: 10 * 60 * 1000 },
      (error, stdout, stderr) => {
        picking = null
        if (error) {
          // -128 is "User canceled."
          if (/-128/.test(String(stderr)) || /-128/.test(String(error.message))) resolve({ cancelled: true })
          else resolve({ error: String(stderr || error.message).trim() })
          return
        }
        resolve({ path: stdout.trim().replace(/\/$/, "") || "/" })
      }
    )
  })
  return picking
}

/** A window's id in its address (`/?window=<id>`): "main" for the one the app opens with. */
const WINDOW_ID = /^(main|w[a-z0-9]{1,24})$/

/**
 * The windows' saved tabs, kept by the desk as well as in the page's storage.
 *
 * The page's storage belongs to its origin, and the window moved from
 * 127.0.0.1 to localhost: the page on the new origin cannot read what the old
 * one saved. So every page mirrors its tabs here, and a page whose storage is
 * empty takes them from here once. The file sits beside the app's Chrome
 * profile, in the app's own folder, not in any project.
 *
 * One entry per window. A tab pulled out of a window makes a window of its
 * own, and Chrome reopens only the app's first window when the app starts
 * again, so that window reopens the others from these entries. A file from
 * before there were several windows holds one window's tabs at its top level:
 * that is the main window's.
 */
/** Written whole, then renamed: a desk stopped mid-write leaves the last copy. */
function writeJsonAtomic(file, value) {
  writeFileAtomic(file, JSON.stringify(value))
}

function createTabStore(file) {
  // Every entry, including the marks left by windows that are gone.
  function readEntries() {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"))
      if (saved && saved.windows && typeof saved.windows === "object") return saved.windows
      // The one-window file (before 2026-10-10). Remove this line after 2027-04-10.
      return saved && Array.isArray(saved.tabs) ? { main: saved } : {}
    } catch {
      return {}
    }
  }
  function readAll() {
    return Object.fromEntries(Object.entries(readEntries()).filter(([, entry]) => entry && Array.isArray(entry.tabs)))
  }
  // When each window that is gone went: a page's own storage can still hold
  // a copy of one (Chrome can drop a page's last write on quit), and a copy
  // older than this is not a window to reopen.
  function readGone() {
    return Object.fromEntries(Object.entries(readEntries()).filter(([, entry]) => entry?.gone).map(([id, entry]) => [id, entry.savedAt]))
  }
  const writeAll = (windows) => writeJsonAtomic(file, { windows })
  const windowOf = (value) => {
    const id = value ?? "main"
    if (typeof id !== "string" || !WINDOW_ID.test(id)) throw Object.assign(new Error("Unknown window id"), { status: 400 })
    return id
  }
  return {
    read(window) {
      return readAll()[windowOf(window)] ?? null
    },
    readAll,
    readGone,
    write(saved) {
      if (!saved || typeof saved !== "object") throw Object.assign(new Error("Saved tabs need a tabs list"), { status: 400 })
      const id = windowOf(saved.window)
      const windows = readEntries()
      const at = Number.isFinite(saved.savedAt) ? saved.savedAt : 0
      // The page sends its saves without waiting for answers, so one can
      // arrive after a later one: a window's last save landed after the note
      // that it was gone, and the window came back on the next launch. A copy
      // older than the one kept here is dropped.
      const kept = windows[id]
      if (kept && at < (kept.savedAt || 0)) return kept.gone ? { window: id, gone: true } : kept
      // A window that gave its last tab away, or whose tabs are gone for good,
      // leaves a mark for a day, so a late save cannot bring it back.
      if (saved.gone === true) {
        windows[id] = { gone: true, savedAt: at, goneAt: Date.now() }
        for (const [key, entry] of Object.entries(windows)) if (entry?.gone && !(Date.now() - entry.goneAt < 86_400_000)) delete windows[key]
        writeAll(windows)
        return { window: id, gone: true }
      }
      if (!Array.isArray(saved.tabs) || saved.tabs.length > 100) {
        throw Object.assign(new Error("Saved tabs need a tabs list"), { status: 400 })
      }
      const tabs = saved.tabs.filter((t) => t && typeof t === "object" && typeof t.id === "string" && (t.kind === "home" || t.kind === "editor"))
      const clean = {
        // The fields the page saves (shell-page.mjs TAB_FIELDS), and no others.
        tabs: tabs.map((t) => Object.fromEntries(TAB_FIELDS.map((field) => [field, t[field]]))),
        active: typeof saved.active === "string" ? saved.active : null,
        // When the page saved this copy, so a page whose own storage lost its
        // last write can tell this copy is newer (see the page's restore).
        savedAt: Number.isFinite(saved.savedAt) ? saved.savedAt : 0,
      }
      // When the window closed: windows closed together were the app quitting,
      // and come back; one closed on its own earlier does not.
      if (Number.isFinite(saved.closedAt)) clean.closedAt = saved.closedAt
      windows[id] = clean
      writeAll(windows)
      return clean
    },
  }
}

/**
 * Names a person gave apps' tabs in the window, by app: its project folder and
 * app port ("<folder>|<port>"), or the editor's address for a tab whose app is
 * not known yet.
 *
 * Kept here and not in the app: an app's name everywhere else is its folder
 * (runtime/app-name.mjs), and renaming the folder would move the project out
 * from under its running dev server. A tab's name is the window's to choose,
 * so it lives with the window's tabs and follows the app into any tab and any
 * window that shows it.
 */
const TAB_NAME_MAX = 80
function createNameStore(file) {
  function read() {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"))
      return saved && saved.names && typeof saved.names === "object" ? saved.names : {}
    } catch {
      return {}
    }
  }
  return {
    read,
    // One app's name; an empty name gives the tab back its folder's name.
    write(body) {
      const app = body && typeof body === "object" ? body.app : null
      if (typeof app !== "string" || !app || app.length > 4096) throw Object.assign(new Error("A name needs an app"), { status: 400 })
      const name = typeof body.name === "string" ? body.name.trim().slice(0, TAB_NAME_MAX) : ""
      const names = read()
      if (name) names[app] = name
      else delete names[app]
      if (Object.keys(names).length > 500) throw Object.assign(new Error("Too many tab names"), { status: 400 })
      writeJsonAtomic(file, { names })
      return names
    },
  }
}

/**
 * Opens one more app window on `url` (a desk page for one saved window).
 *
 * A page can open a window itself only during a click or a press, and Chrome
 * reopens only the app's first window when the app starts, so the desk opens
 * the rest. A second Chrome run on the app's profile hands its command line to
 * the Chrome already running there, which opens the app on that URL in a new
 * window. Without the app shim (the `--app-window` fallback) it opens an app
 * window on the URL instead. The Electron window works the same way: a second
 * run of its binary hands `--window=<url>` to the one running.
 */
export function openAppWindow(url, { home = os.homedir(), launch = spawn } = {}) {
  if (electronInstalled(home)) {
    const [cmd, argv] = electronWindowCommand(url, home)
    const child = launch(cmd, argv, { detached: true, stdio: "ignore" })
    child.on?.("error", (error) => console.warn(`${new Date().toISOString()} [desk] could not open a window: ${error.message}`))
    child.unref?.()
    return { ok: true }
  }
  if (!CHROME_BINARY || !fs.existsSync(CHROME_BINARY)) return { ok: false, error: "Chrome is not installed" }
  let args
  if (shimInstalled()) {
    let appId = ""
    try {
      appId = execFileSync("/usr/bin/plutil", ["-extract", "CrAppModeShortcutID", "raw", path.join(appShim(), "Contents", "Info.plist")], { encoding: "utf8" }).trim()
    } catch {}
    if (!/^[a-p]{32}$/.test(appId)) return { ok: false, error: "The app shim names no app" }
    args = [`--app-id=${appId}`, `--app-launch-url-for-shortcuts-menu-item=${url}`]
  } else {
    args = [`--app=${url}`]
  }
  const child = spawn(CHROME_BINARY, appWindowArgs(args), { detached: true, stdio: "ignore" })
  child.on("error", (error) => console.warn(`${new Date().toISOString()} [desk] could not open a window: ${error.message}`))
  child.unref()
  return { ok: true }
}

export async function createDeskServer({
  port = DEFAULT_DESK_PORT,
  repoRoot = REPO_ROOT,
  supervise = true,
  startScreenPort = PREFERRED_START_SCREEN_PORT,
  logDir = path.join(os.homedir(), "Library", "Logs", "Dezzi"),
  // The app's folder, which also holds its Chrome profile (chrome-pipe.mjs).
  stateDir = path.dirname(chromeProfileDir()),
  log = (line) => console.log(`${new Date().toISOString()} ${line}`),
  pickFolder: picker = pickFolder,
  activate = activateApp,
  // The app's Chrome command line, or null with no app running; and how to
  // restart it. Both are replaced in tests. An Electron window is never
  // restarted: no Chrome owns the app's profile, so the command is null.
  appChromeCommand = () => (shimInstalled() ? profileChromeCommand(chromeProfileDir()) : null),
  relaunch = relaunchApp,
  openWindow = openAppWindow,
  // How long one ask to start a tab's editor waits for it, and for each
  // answer from the start screen (editor-start.mjs); shortened in tests.
  editorStartWait = { totalMs: 8000, stepMs: 250 },
  editorStartTimeoutMs = 3000,
  // How long an archive or a restore from a tab's menu waits for the start
  // screen. Above the screen's worst case (its archive waits at most about a
  // second for the scan that says whether the app runs on, plus stopping an
  // editor), so a slow Mac is not told "Could not archive" for an archive
  // that happened (round 6 review S1). Shortened in tests.
  archiveTimeoutMs = 10000,
} = {}) {
  const supervisor = createSupervisor({ repoRoot, port: startScreenPort, logDir, enabled: supervise, log })
  const openQueue = createOpenQueue()
  const tabStore = createTabStore(path.join(stateDir, "desk-tabs.json"))
  const nameStore = createNameStore(path.join(stateDir, "desk-names.json"))
  const startedAt = Date.now()
  // The commit the desk runs. An update restarts the desk, and the window
  // reloads when the commit it was served with is no longer this one.
  const version = currentCommit(repoRoot)
  const iconsDir = path.join(HERE, "icons")
  const origin = () => `http://${DESK_HOST}:${server.address().port}`
  // The desk page itself, on either host name: an editor is a loopback origin
  // too, and has no business writing the window's tabs.
  const fromDeskPage = (req) => {
    const from = req.headers.origin
    if (from === undefined) return true
    try {
      return Number(new URL(from).port) === server.address().port
    } catch {
      return false
    }
  }

  /*
   * The Dock icon runs the shim with no arguments, so an app opened from the
   * Dock runs in a Chrome without APP_FEATURES, and the title-bar toggle and
   * the Extensions button are back. Its window connecting is the first sign of
   * that, so the desk restarts the app then, with the features.
   *
   * Once, not twice in a row: an app that comes back from that restart
   * without them means this Chrome no longer passes them on, and trying again
   * would only close and reopen the window every time it connects.
   *
   *   idle        --app window, no features-->         relaunching  (relaunch())
   *   relaunching --app window-->                      relaunching  (a window of the launch being restarted)
   *   relaunching --relaunch() done-->                 verifying
   *   relaunching --relaunch() failed-->               idle         (nothing restarted: the next window tries again)
   *   verifying   --app window, features-->            idle
   *   verifying   --app window, no features, < 2 min--> gaveUp      (for this desk process)
   *   verifying   --app window, no features, later-->  relaunching  (a new Dock launch)
   *
   * Every window of one launch connects within milliseconds: the main window
   * reopens the others. Only a window that connects after the restart is done
   * can say whether the restart worked.
   */
  let relaunchPhase = { kind: "idle" }
  function keepAppFeatures() {
    if (relaunchPhase.kind === "gaveUp" || relaunchPhase.kind === "relaunching") return
    const command = appChromeCommand()
    if (!command) return
    if (command.includes(APP_FEATURES)) {
      relaunchPhase = { kind: "idle" }
      return
    }
    if (relaunchPhase.kind === "verifying" && Date.now() - relaunchPhase.at < 120_000) {
      relaunchPhase = { kind: "gaveUp" }
      log(`[desk] the app came back without ${APP_FEATURES}; leaving it as it is`)
      return
    }
    const attempt = { kind: "relaunching" }
    relaunchPhase = attempt
    log(`[desk] the app is running without ${APP_FEATURES} (opened from the Dock): restarting it`)
    Promise.resolve()
      .then(() => relaunch())
      .then(
        (ok) => {
          if (relaunchPhase !== attempt) return
          relaunchPhase = ok === false ? { kind: "idle" } : { kind: "verifying", at: Date.now() }
          if (ok === false) log("[desk] could not restart the app: its Chrome did not quit")
        },
        (error) => {
          if (relaunchPhase === attempt) relaunchPhase = { kind: "idle" }
          log(`[desk] could not restart the app: ${error.message}`)
        }
      )
  }

  // Every app a saved tab in any window names.
  function savedTabApps() {
    const apps = new Set()
    for (const entry of Object.values(tabStore.readAll())) for (const t of entry.tabs) if (typeof t?.app === "string") apps.add(t.app)
    return apps
  }
  async function askScreen(res, action, value, extra) {
    const app = appKey(value)
    if (app.error) return sendJson(res, 400, { error: app.error })
    await supervisor.refresh()
    const screen = supervisor.snapshot()
    const answer = screen.ready
      ? await callJson(`${screen.url}/api/prototypes/${action}`, { method: "POST", body: { key: app.key, ...extra }, timeoutMs: archiveTimeoutMs, reportTimeout: true })
      : null
    // Home took the ask and said nothing back in time: it may have done it, so
    // the tab must not say it failed. `unknown` asks the tab to say so and
    // leave the answer to Home's list. A refused or broken connection never
    // reached Home, so it falls through to "not answering yet" (re-review N5).
    if (answer?.timedOut) return sendJson(res, 504, { error: "The start screen did not answer in time.", unknown: true })
    if (!answer || answer.status >= 500 || !answer.body) return sendJson(res, 503, { error: "The start screen is not answering yet. Try again in a moment." })
    // The start screen's sentence asks its own page to reload, which a tab's menu has no use for.
    if (answer.status === 404) return sendJson(res, 404, { error: "The start screen has no record of this app." })
    const apps = [app.key, ...[...savedTabApps()].filter((other) => other !== app.key && appKey(other).key === app.key)]
    log(`[desk] ${action} ${app.key}: ${answer.status}`)
    sendJson(res, answer.status, { ...answer.body, apps })
  }

  // The accent the start screen stored, read at each render so a page loaded
  // after a pick comes out in it with no flash. The desk never writes it: the
  // start screen stored it before it told the desk. shellPage checks the id.
  const storedAccent = () => {
    try {
      return readAccent()
    } catch {
      return null
    }
  }

  const routes = {
    "GET /": (_req, res) =>
      send(res, 200, "text/html; charset=utf-8", shellPage({ repoRoot, version, accent: storedAccent() }), {
        "content-security-policy": "frame-ancestors 'none'",
        "x-frame-options": "DENY",
      }),
    "GET /offline.html": (_req, res) => send(res, 200, "text/html; charset=utf-8", offlinePage({ repoRoot, accent: storedAccent() })),
    "GET /manifest.webmanifest": (_req, res) =>
      send(res, 200, "application/manifest+json; charset=utf-8", JSON.stringify(manifest(), null, 2)),
    "GET /sw.js": (_req, res) =>
      send(res, 200, "text/javascript; charset=utf-8", SERVICE_WORKER, { "service-worker-allowed": "/" }),
    "GET /api/health": async (_req, res) => {
      await supervisor.refresh()
      sendJson(res, 200, {
        ok: true,
        name: "dezzi-desk",
        pid: process.pid,
        uptimeMs: Date.now() - startedAt,
        node: process.execPath,
        repoRoot,
        version,
        // `editors` is every editor the start screen runs; the installer saves
        // them for resume before it restarts the desk (agent.mjs).
        startScreen: supervisor.snapshot(),
        app: { installed: shimInstalled() || electronInstalled(), windows: openQueue.listening },
      })
    },
    "GET /api/editors": (_req, res) => sendJson(res, 200, { editors: normalizeEditors(listEditors()) }),
    // One window's tabs (?window=<id>, the main window's by default), or
    // every window's (?all=1) for the first window to reopen the others.
    "GET /api/tabs": (_req, res, url) => {
      if (url.searchParams.get("all") === "1") return sendJson(res, 200, { windows: tabStore.readAll(), gone: tabStore.readGone() })
      sendJson(res, 200, tabStore.read(url.searchParams.get("window") ?? undefined) ?? {})
    },
    "PUT /api/tabs": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page saves its tabs" })
      sendJson(res, 200, tabStore.write(await readBody(req, 64 * 1024)))
    },
    "GET /api/names": (_req, res) => sendJson(res, 200, { names: nameStore.read() }),
    "PUT /api/names": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page names its tabs" })
      sendJson(res, 200, { names: nameStore.write(await readBody(req)) })
    },
    // A desk page asking for one more app window, on a saved window's tabs.
    "POST /api/windows/open": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page opens windows" })
      const body = await readBody(req)
      const id = body && typeof body === "object" ? body.window : null
      if (typeof id !== "string" || !WINDOW_ID.test(id)) return sendJson(res, 400, { error: "Unknown window id" })
      const result = await openWindow(`${origin()}/?window=${id}`)
      log(`[desk] open window ${id}: ${result?.ok ? "ok" : result?.error ?? "failed"}`)
      sendJson(res, result?.ok ? 200 : 500, result?.ok ? { ok: true } : { ok: false, error: result?.error ?? "Could not open a window" })
    },
    // A stopped tab asking for its app's editor again (editor-start.mjs). The
    // start screen is another origin and takes only JSON, so the desk asks it
    // for the page. Only the desk page may: an editor or an app on loopback
    // has no business starting editors.
    "POST /api/editors/start": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page starts editors" })
      const body = await readBody(req)
      // Asked fresh, as health is: a start screen that came up since the last
      // tick answers this ask, and an editor started on Home a moment ago is
      // in its list (a starting one is not in the registry yet).
      await supervisor.refresh()
      const screen = supervisor.snapshot()
      let registry = []
      try {
        registry = listEditors()
      } catch {
        // An unreadable registry leaves the start screen's list.
      }
      const liveEditors = [
        ...registry,
        ...(screen.editors || []).filter((e) => e && (e.state === "starting" || e.state === "ready")),
      ]
      // Every tab's app, so a tab follows its app to a new port only when no
      // other stopped tab could be the one that moved (runtime/port-rebind.mjs).
      const tabApps = [...savedTabApps()]
      const answer = await startEditor(body, { screenUrl: screen.ready ? screen.url : null, liveEditors, tabApps, wait: editorStartWait, timeoutMs: editorStartTimeoutMs })
      // Only what settles an ask: a window asks every 2 s while an app is down.
      if (answer.body.state === "ready" || answer.body.state === "failed" || answer.body.state === "moved") log(`[desk] start editor ${body?.app}: ${answer.body.state}${answer.body.message ? ` (${answer.body.message})` : ""}${answer.body.app ? ` -> ${answer.body.app}` : ""}`)
      sendJson(res, answer.status, answer.body)
    },
    /*
     * Archived apps (runtime/prototypes.mjs), by every spelling of their key a
     * saved tab holds, and those spellings. Read from the record itself, not the start screen's
     * GET /api/apps, which is the same record filtered: every window asks on
     * each 2 s poll, and that route scans ports (lsof among them) once its
     * scan is a few seconds old. A tab keeps its app as the editor registry
     * spelled it, so a tab whose folder is a symlink is named here too.
     */
    "GET /api/apps": (_req, res) => {
      const keys = new Set(listPrototypes().filter((record) => record.archivedAt !== null).map((record) => record.key))
      // The other spellings of an app's key that tabs hold, by the start
      // screen's key, so a rename from Home finds the app's tabs.
      const spellings = {}
      for (const app of savedTabApps()) {
        const key = appKey(app).key
        if (!key || key === app) continue
        if (keys.has(key)) keys.add(app)
        ;(spellings[key] ??= []).push(app)
      }
      sendJson(res, 200, { archived: [...keys], spellings })
    },
    /*
     * Archive and restore, from a tab's menu and its Undo, or an archived tab's
     * Restore. The start screen owns both (POST /api/prototypes/archive and
     * /restore): it stops the editor it started for the app, and a restore
     * with `reopen` starts it again. The desk passes the ask on with the
     * start screen's key, and answers with the spellings of that key its
     * tabs hold, so the window closes every tab of the app.
     */
    "POST /api/apps/archive": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page archives apps" })
      const body = await readBody(req)
      await askScreen(res, "archive", body?.key, {})
    },
    "POST /api/apps/restore": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page restores apps" })
      const body = await readBody(req)
      const reopen = body?.reopen
      const valid = reopen && typeof reopen === "object" && typeof reopen.url === "string" && typeof reopen.projectRoot === "string"
      await askScreen(res, "restore", body?.key, valid ? { reopen: { url: reopen.url, projectRoot: reopen.projectRoot } } : {})
    },
    // A native dialog: only the desk page may raise it, not any loopback page.
    "POST /api/pick-folder": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page opens the folder picker" })
      const result = await picker()
      sendJson(res, result.error ? 500 : 200, result)
    },
    // "Open in Mac app" from an editor in a browser tab. The editor sends its
    // JSON as text/plain, which needs no preflight; OPTIONS below answers for
    // any client that sends application/json instead.
    "POST /api/open": async (req, res) => {
      const cors = corsHeaders(req)
      const raw = await readBody(req)
      const body = raw && typeof raw === "object" ? raw : {}
      const target = openableUrl(body.url, server.address().port)
      if (target.error) return sendJson(res, 400, { error: target.error }, cors)
      const { item, delivered } = openQueue.request(target.url)
      // `activate: false` hands the page over without raising a window, for a
      // caller that is checking the hand-off rather than using it.
      const launched = body.activate !== false && Boolean(activate(origin(), { listening: openQueue.listening }))
      log(`[desk] open ${item.url}: ${delivered ? `sent to ${delivered} window(s)` : "held for the next window"}${launched ? ", app raised" : ""}`)
      sendJson(res, 200, { ok: true, id: item.id, url: item.url, delivered, launched }, cors)
    },
    "OPTIONS /api/open": (req, res) => {
      res.writeHead(204, {
        ...corsHeaders(req),
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type",
        "access-control-max-age": "600",
        "cache-control": "no-store",
      })
      res.end()
    },
    // The desk page's side of "Open in Mac app": one event per page to open.
    // `?client=app` from an app window, `?client=tab` from a desk page in a
    // browser tab.
    "GET /api/events": (req, res, url) => {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      })
      // EventSource reconnects on its own; two seconds matches the page's poll.
      res.write("retry: 2000\n\n")
      // `?window=` is the name before `?client=`, kept for a page served by
      // the desk before this one. Drop it after 2027-01-31.
      const app = (url.searchParams.get("client") ?? url.searchParams.get("window")) === "app"
      const unsubscribe = openQueue.subscribe(res, { app })
      if (app) keepAppFeatures()
      // A comment now and then keeps an idle stream from being taken for dead.
      const beat = setInterval(() => res.write(": keep-alive\n\n"), 25_000)
      res.on("error", () => {})
      req.on("close", () => {
        clearInterval(beat)
        unsubscribe()
      })
    },
  }

  async function route(req, res) {
    const url = new URL(req.url ?? "/", `http://${LOOPBACK}`)
    const icon = req.method === "GET" && ICONS.get(url.pathname)
    if (icon) {
      return send(res, 200, icon[1], fs.readFileSync(path.join(iconsDir, icon[0])), { "cache-control": "max-age=3600" })
    }
    const handler = routes[`${req.method} ${url.pathname}`]
    if (handler) return handler(req, res, url)
    const methods = Object.keys(routes)
      .filter((key) => key.endsWith(` ${url.pathname}`) && !key.startsWith("OPTIONS "))
      .map((key) => key.split(" ")[0])
    if (methods.length) return sendJson(res, 405, { error: `${url.pathname} accepts ${methods.join(", ")} only` })
    sendJson(res, 404, { error: `No desk route for ${url.pathname}` })
  }

  const server = http.createServer((req, res) => {
    if (!isLocalRequest(req)) return sendJson(res, 403, { error: "The Dezzi desk is loopback-only" })
    route(req, res).catch((error) => {
      if (res.headersSent) return res.end()
      sendJson(res, error?.status ?? 500, { error: error?.message ?? "desk route failed" }, corsHeaders(req))
    })
  })

  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, LOOPBACK, () => {
      server.removeListener("error", reject)
      resolve()
    })
  })
  supervisor.start()

  return {
    url: origin(),
    port: server.address().port,
    supervisor,
    close() {
      supervisor.stop()
      server.closeAllConnections()
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

function isDirectRun() {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isDirectRun()) {
  process.env.PATH = ensureSystemPath(process.env.PATH)
  const port = Number(process.env.DEZZI_DESK_PORT) || DEFAULT_DESK_PORT
  try {
    const desk = await createDeskServer({ port })
    console.log(`${new Date().toISOString()} [desk] serving ${desk.url} (node ${process.version}, pid ${process.pid})`)
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, async () => {
        await desk.close()
        process.exit(0)
      })
    }
  } catch (error) {
    console.error(`${new Date().toISOString()} [desk] could not start: ${error.message}`)
    // Non-zero so launchd's KeepAlive {SuccessfulExit:false} retries (e.g. port still held).
    process.exit(1)
  }
}
