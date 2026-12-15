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
import { StringDecoder } from "node:string_decoder"
import { fileURLToPath } from "node:url"

import { readAccent, readDeskTheme } from "../../runtime/appearance.mjs"
import { listEditors } from "../../runtime/editor-registry.mjs"
import { DEFAULT_DESK_PORT, ensureSystemPath, readDeskNames, updateDeskNames } from "../../runtime/mac-desk.mjs"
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
import { electronActivateCommand, electronInstalled, electronWindowCommand, isTempHome } from "./electron-app.mjs"
import { MAX_SAVED_TAB_ICON_DATA, TAB_FIELDS, cleanTabIcon, offlinePage, shellPage } from "./shell-page.mjs"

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

const MAX_HEAD_BYTES = 64 * 1024
const ICON_PROBE_TIMEOUT_MS = 1500
const ICON_PROBE_RETRY_MS = 15_000
const MAX_ICON_CACHE = 64

function parseTagAttrs(tag) {
  const attrs = {}
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let m
  while ((m = re.exec(tag))) {
    attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? "")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
  }
  return attrs
}

function scoreHtmlIcon(attrs, href) {
  const type = (attrs.type ?? "").trim().toLowerCase()
  const sizes = (attrs.sizes ?? "").trim().toLowerCase()
  const isSvg =
    type === "image/svg+xml" ||
    href.toLowerCase().startsWith("data:image/svg+xml") ||
    /\.svg(?:[?#]|$)/i.test(href)
  if (isSvg) return 100
  const isIco =
    type === "image/x-icon" ||
    type === "image/vnd.microsoft.icon" ||
    /\.ico(?:[?#]|$)/i.test(href)
  if (sizes === "any") return isIco ? 65 : 95
  if (sizes) {
    let best = 0
    for (const m of sizes.matchAll(/(\d+)x(\d+)/g)) {
      const w = Number(m[1])
      const s = w === 32 ? 90 : w >= 24 && w <= 64 ? 85 : w === 16 ? 80 : w > 64 && w <= 256 ? 75 : w > 256 ? 70 : 65
      if (s > best) best = s
    }
    if (best > 0) return best
  }
  return isIco ? 60 : 72
}

/**
 * Extracts the best favicon URL from an HTML `<head>` so background/stale tabs
 * show their prototype's mark before their iframe is loaded. Live iframes still
 * override this via `dezzi-desk:icon` (for script-mutated, media-matched, and
 * `blob:` favicons).
 */
export function parseHtmlIcon(html, baseUrl, deskOrigin = null) {
  if (typeof html !== "string" || !html) return null
  const clean = html.replace(/<!--[\s\S]*?-->/g, "")
  let base = baseUrl
  const baseTag = clean.match(/<base\b[^>]*>/i)
  if (baseTag) {
    const rawBase = (parseTagAttrs(baseTag[0]).href ?? "").trim()
    if (rawBase) {
      try {
        base = new URL(rawBase, baseUrl).href
      } catch {}
    }
  }
  let bestIcon = null
  let bestIconScore = -1
  let bestTouch = null
  let bestTouchScore = -1
  for (const match of clean.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseTagAttrs(match[0])
    const rels = (attrs.rel ?? "").trim().toLowerCase().split(/\s+/)
    const isIcon = rels.includes("icon")
    const isTouch = !isIcon && (rels.includes("apple-touch-icon") || rels.includes("apple-touch-icon-precomposed"))
    if (!isIcon && !isTouch) continue
    const rawHref = (attrs.href ?? "").trim()
    if (!rawHref) continue
    let resolved
    try {
      resolved = new URL(rawHref, base).href
    } catch {
      continue
    }
    const icon = cleanTabIcon(resolved, { deskOrigin })
    if (!icon) continue
    // Prefer unconditional links over media-gated links on the server; the live
    // iframe overrides with the active matchMedia() result once loaded.
    const media = (attrs.media ?? "").trim().toLowerCase()
    const mediaPenalty = media && media !== "all" && media !== "screen" ? -5 : 0
    const score = scoreHtmlIcon(attrs, icon) + mediaPenalty
    if (isIcon) {
      if (score >= bestIconScore) {
        bestIconScore = score
        bestIcon = icon
      }
    } else if (score >= bestTouchScore) {
      bestTouchScore = score
      bestTouch = icon
    }
  }
  return bestIcon ?? bestTouch
}

function createIconProbe({ deskOrigin = () => null } = {}) {
  // cacheKey -> { icon: string | null, retryAt: number | null }
  const cache = new Map()
  const inflight = new Set()
  const requests = new Set()
  let closed = false

  function fetchLoopback(rawUrl, { maxBytes = MAX_HEAD_BYTES, stopAtHead = false, redirects = 3 } = {}) {
    return new Promise((resolve) => {
      if (closed) return resolve(null)
      let target
      try {
        target = new URL(rawUrl)
      } catch {
        return resolve(null)
      }
      if (target.protocol !== "http:" || !isLoopbackHost(target.host)) return resolve(null)
      const req = http.get(
        {
          host: LOOPBACK,
          port: target.port || 80,
          path: target.pathname + target.search,
          headers: { host: target.host, accept: stopAtHead ? "text/html,*/*;q=0.1" : "image/*,*/*;q=0.1" },
          timeout: ICON_PROBE_TIMEOUT_MS,
        },
        (res) => {
          const status = res.statusCode ?? 0
          const loc = res.headers.location
          if (status >= 300 && status < 400 && loc && redirects > 0) {
            res.resume()
            requests.delete(req)
            try {
              const next = new URL(loc, target.href).href
              return resolve(fetchLoopback(next, { maxBytes, stopAtHead, redirects: redirects - 1 }))
            } catch {
              return resolve(null)
            }
          }
          const type = String(res.headers["content-type"] ?? "").toLowerCase()
          if (status < 200 || status >= 300) {
            res.resume()
            requests.delete(req)
            return resolve({ status, type, body: Buffer.alloc(0), finalUrl: target.href })
          }
          const chunks = []
          let size = 0
          let settled = false
          const finish = () => {
            if (settled) return
            settled = true
            requests.delete(req)
            resolve({ status, type, body: Buffer.concat(chunks), finalUrl: target.href })
          }
          res.on("data", (chunk) => {
            chunks.push(chunk)
            size += chunk.length
            if (size >= maxBytes || (stopAtHead && Buffer.concat(chunks).toString("utf8").toLowerCase().includes("</head>"))) {
              res.destroy()
              finish()
            }
          })
          res.on("end", finish)
          res.on("close", finish)
          res.on("error", () => finish())
        }
      )
      requests.add(req)
      req.on("timeout", () => req.destroy())
      req.on("error", () => {
        requests.delete(req)
        resolve(null)
      })
    })
  }

  function remember(key, icon, retryable) {
    if (cache.size >= MAX_ICON_CACHE && !cache.has(key)) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(key, { icon, retryAt: retryable ? Date.now() + ICON_PROBE_RETRY_MS : null })
  }

  async function probe(entry, key) {
    try {
      const pagePath = typeof entry.page === "string" && entry.page.startsWith("/") ? entry.page.split("#")[0] : "/"
      const pageUrl = `${entry.url}${pagePath}`
      const res = await fetchLoopback(pageUrl, { maxBytes: MAX_HEAD_BYTES, stopAtHead: true })
      if (!res) {
        remember(key, null, true)
        return
      }
      if (res.status >= 200 && res.status < 300 && res.type.includes("html")) {
        const parsed = parseHtmlIcon(res.body.toString("utf8"), res.finalUrl, deskOrigin())
        if (parsed) {
          remember(key, parsed, false)
          return
        }
      }
      const icoUrl = `${entry.url}/favicon.ico`
      const ico = await fetchLoopback(icoUrl, { maxBytes: 64, stopAtHead: false })
      const isImage =
        ico &&
        ico.status >= 200 &&
        ico.status < 300 &&
        ico.body.length > 0 &&
        (ico.type.startsWith("image/") || ico.type.startsWith("application/octet-stream"))
      const validIco = isImage ? cleanTabIcon(icoUrl, { deskOrigin: deskOrigin() }) ?? null : null
      remember(key, validIco, !ico)
    } finally {
      inflight.delete(key)
    }
  }

  return {
    peek(entry) {
      if (closed || !entry?.url) return undefined
      const pagePath = typeof entry.page === "string" && entry.page.startsWith("/") ? entry.page.split("#")[0] : "/"
      const key = `${entry.url}#${entry.pid ?? ""}|${pagePath}`
      const hit = cache.get(key)
      if (hit && (!hit.retryAt || Date.now() < hit.retryAt)) return hit.icon
      if (!inflight.has(key)) {
        inflight.add(key)
        void probe(entry, key)
      }
      return hit ? hit.icon : undefined
    },
    close() {
      closed = true
      for (const req of [...requests]) {
        try {
          req.destroy()
        } catch {}
      }
      requests.clear()
    },
  }
}

/** Registry entries in the shape the shell uses. The registry already swept dead pids. */
function normalizeEditors(entries, iconProbe = null) {
  return entries.map((entry) => {
    const row = {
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
    }
    const icon = iconProbe ? iconProbe.peek(row) : undefined
    if (icon !== undefined) row.icon = icon
    return row
  })
}

/** Pure supervisor phase reducer: clears stale editors/update on backoff/stopped. */
export function reduceSupervisor(state, event) {
  switch (event.type) {
    case "probe": {
      if (state.kind === "starting" || state.kind === "running") {
        return { kind: event.ok ? "running" : "starting", child: state.child }
      }
      if (state.kind === "checking" || state.kind === "external") {
        return { kind: event.ok ? "external" : "checking" }
      }
      return state
    }
    case "spawned":
      return { kind: "starting", child: event.child }
    case "retry":
      return state.kind === "backoff" ? { kind: "checking" } : state
    case "backoff":
      return { kind: "backoff", until: event.until, detail: event.detail }
    case "stop":
      return { kind: "stopped" }
    default:
      return state
  }
}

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
  const fastUpdate = () => update?.state === "updating" || update?.state === "updated"
  const nextPollMs = () => (answering() ? (fastUpdate() ? 1000 : 5000) : 700)
  const probeUrl = () => child()?.url ?? `http://${LOOPBACK}:${port}`
  const logFile = () => path.join(logDir, "start-screen.log")

  function dispatch(event) {
    phase = reduceSupervisor(phase, event)
    if (phase.kind === "backoff" || phase.kind === "stopped") {
      editors = []
      update = null
    }
  }

  function schedule(ms) {
    clearTimeout(timer)
    timer = setTimeout(tick, ms)
    timer.unref?.()
  }

  /** One probe at a time; a caller that comes while one is out shares it. */
  function probe() {
    probing ??= (async () => {
      const url = probeUrl()
      const [answer, upd] = await Promise.all([
        callJson(`${url}/api/status`, { timeoutMs: 1500 }),
        callJson(`${url}/api/update`, { timeoutMs: 1500 }),
      ])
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
    dispatch({ type: "probe", ok })
  }

  function enterBackoff(reason) {
    // A start screen that ran a minute was healthy: its crash starts the wait over.
    if (Date.now() - (child()?.startedAt ?? Date.now()) > 60000) backoffMs = 1000
    restarts += 1
    generation += 1
    dispatch({
      type: "backoff",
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
    let proc
    try {
      // cwd is home, not the repo: the start screen then loads no project config,
      // and each chosen app is started with its own --project-root anyway.
      proc = spawn(process.execPath, args, {
        cwd: os.homedir(),
        stdio: ["ignore", "pipe", out],
        // DEZZI_DESK_CHILD: after an update, the desk's own restart
        // restarts this start screen, so it does not restart itself (cli.mjs).
        // PATH keeps standard system dirs even when launchd loaded an older plist.
        env: { ...process.env, PATH: ensureSystemPath(process.env.PATH), FORCE_COLOR: "0", DEZZI_DESK_CHILD: "1" },
      })
    } finally {
      fs.closeSync(out)
    }
    let logStream = null
    let streamClosed = false
    const cleanupChild = () => {
      if (!streamClosed) {
        streamClosed = true
        logStream?.end()
      }
    }
    try {
      const own = { proc, pid: proc.pid, url: null, startedAt: Date.now() }
      dispatch({ type: "spawned", child: own })
      log(`[desk] started start screen pid ${proc.pid}: node ${args.join(" ")}`)
      logStream = fs.createWriteStream(logFile(), { flags: "a" })
      logStream.on("error", () => {})
      const decoder = new StringDecoder("utf8")
      let pending = ""
      proc.stdout.on("data", (chunk) => {
        if (!streamClosed) logStream.write(chunk)
        pending += typeof chunk === "string" ? chunk : decoder.write(chunk)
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
        cleanupChild()
        log(`[desk] start screen could not run: ${error.message}`)
        if (child() === own) enterBackoff(`The start screen could not run (${error.message}).`)
      })
      proc.once("exit", (code, signal) => {
        cleanupChild()
        log(`[desk] start screen exited (${signal ?? code})`)
        if (child() !== own) return
        enterBackoff(`The start screen stopped (${signal ?? `code ${code}`}).`)
      })
    } catch (error) {
      cleanupChild()
      try {
        proc.kill("SIGTERM")
      } catch {
        /* already gone */
      }
      throw error
    }
  }

  function tick() {
    if (phase.kind === "stopped" || phase.kind === "disabled") return Promise.resolve()
    ticking ??= (async () => {
      clearTimeout(timer)
      if (phase.kind === "backoff") dispatch({ type: "retry" })
      const at = generation
      const ok = await probe()
      if (at !== generation) return
      observe(ok)
      if (phase.kind === "checking") spawnStartScreen()
      schedule(nextPollMs())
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
    setUpdate(next) {
      update = next && next.state && next.state !== "off" ? next : null
      if (answering() && fastUpdate()) schedule(1000)
    },
    stop() {
      const own = child()
      generation += 1
      dispatch({ type: "stop" })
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

const defaultLaunchState = { lastLaunch: 0 }

/**
 * Blocks real OS app/Chrome launches in tests (`DEZZI_NO_BROWSER=1`) and
 * isolated temp-HOME runs, so a test that exercises `/api/open` or
 * `/api/windows/open` without stubbing launch hooks never leaves orphaned
 * Chrome instances in the Dock.
 */
function realLaunchBlocked(home = os.homedir(), env = process.env) {
  return env.DEZZI_NO_BROWSER === "1" || isTempHome(home)
}

export function activateApp(deskUrl, { listening = 0, home = os.homedir(), exec = execFile, launch = spawn, env = process.env, launchState = defaultLaunchState } = {}) {
  const done = (error) => {
    if (error) console.warn(`${new Date().toISOString()} [desk] could not bring the app forward: ${error.message}`)
  }
  if (electronInstalled(home)) {
    if (exec === execFile && realLaunchBlocked(home, env)) return false
    const [cmd, argv] = electronActivateCommand(home)
    exec(cmd, argv, done)
    return true
  }
  if (shimInstalled()) {
    if (exec === execFile && realLaunchBlocked(home, env)) return false
    exec("/usr/bin/open", shimOpenArgs(), done)
    return true
  }
  if (listening > 0 || Date.now() - launchState.lastLaunch < 15_000) return false
  if (launch === spawn && realLaunchBlocked(home, env)) return false
  launchState.lastLaunch = Date.now()
  // The same command line as install.mjs --app-window.
  const child = launch(CHROME_BINARY, appWindowArgs([`--app=${deskUrl}/`]), { detached: true, stdio: "ignore" })
  child.on?.("error", (error) => {
    launchState.lastLaunch = 0
    done(error)
  })
  child.unref?.()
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
  if (realLaunchBlocked()) return false
  if (!(await quitProfileChrome(chromeProfileDir()))) return false
  for (let waited = 0; waited < 5000 && shimRunning(); waited += 250) await sleep(250)
  return new Promise((resolve) => {
    execFile("/usr/bin/open", shimOpenArgs(), (error) => {
      if (error) {
        console.warn(`${new Date().toISOString()} [desk] could not reopen the app: ${error.message}`)
        resolve(false)
        return
      }
      resolve(true)
    })
  })
}

/**
 * Pages waiting to be opened, and the windows listening for them.
 *
 * App windows (`appClients`) and ordinary browser tabs (`tabClients`) are kept
 * separate: queued `pending` URLs drain ONLY into real app windows (`app: true`,
 * the default), so a browser tab opening the desk page never steals a pending
 * "Open in Mac app" request before the app window connects.
 */
export function createOpenQueue({ maxAgeMs = 60_000 } = {}) {
  const appClients = new Set()
  const tabClients = new Set()
  let pending = []
  let nextId = 1
  const fresh = (item) => Date.now() - item.at < maxAgeMs
  const safeWrite = (res, item) => {
    if (!res || res.writableEnded || res.destroyed) return false
    try {
      res.write(`event: open-url\ndata: ${JSON.stringify(item)}\n\n`)
      return true
    } catch {
      return false
    }
  }
  return {
    request(url) {
      const item = { id: nextId++, url, at: Date.now() }
      const targets = appClients.size > 0 ? [...appClients] : [...tabClients]
      let delivered = 0
      for (const res of targets) {
        if (safeWrite(res, item)) delivered += 1
      }
      if (delivered === 0) pending = [...pending.filter(fresh), item].slice(-10)
      return { item, delivered }
    },
    subscribe(res, { app = true } = {}) {
      const bucket = app ? appClients : tabClients
      bucket.add(res)
      if (app) {
        const due = pending.filter(fresh)
        pending = []
        for (const item of due) safeWrite(res, item)
      }
      return () => bucket.delete(res)
    },
    get listening() {
      return appClients.size + tabClients.size
    },
    get appWindows() {
      return appClients.size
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

function createFolderPicker() {
  let picking = null
  let activeChild = null
  return {
    pick() {
      // One dialog at a time; a second press waits for the first answer.
      picking ??= new Promise((resolve) => {
        activeChild = execFile(
          "/usr/bin/osascript",
          ["-e", 'POSIX path of (choose folder with prompt "Choose your app folder")'],
          { timeout: 10 * 60 * 1000 },
          (error, stdout, stderr) => {
            activeChild = null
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
    },
    close() {
      if (activeChild) {
        try {
          activeChild.kill("SIGKILL")
        } catch {
          /* already gone */
        }
        activeChild = null
      }
    },
  }
}

/** A window's id in its address (`/?window=<id>`): "main" for the one the app opens with. */
const WINDOW_ID = /^(main|w[a-z0-9]{1,24})$/
const TOMBSTONE_TTL_MS = 86_400_000
const MAX_STORED_WINDOWS = 64

/** Written whole, then renamed, always private (0600): a desk stopped mid-write leaves the last copy. */
function writeJsonAtomic(file, value) {
  writeFileAtomic(file, JSON.stringify(value), { mode: 0o600 })
}

function createTabStore(file, { deskOrigin = () => null } = {}) {
  const isExpiredTombstone = (entry, now) => entry?.gone === true && !(now - Number(entry.goneAt) < TOMBSTONE_TTL_MS)

  // Every active entry and fresh tombstone; expired tombstones are pruned on every read.
  function readEntries() {
    let raw
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"))
      if (saved && saved.windows && typeof saved.windows === "object" && !Array.isArray(saved.windows)) raw = saved.windows
      // The one-window file (before 2026-10-10). Remove this line after 2027-04-10.
      else if (saved && Array.isArray(saved.tabs)) raw = { main: saved }
      else return {}
    } catch {
      return {}
    }
    const now = Date.now()
    const clean = {}
    for (const [id, entry] of Object.entries(raw)) {
      if (!WINDOW_ID.test(id) || !entry || typeof entry !== "object") continue
      if (isExpiredTombstone(entry, now)) continue
      clean[id] = entry
    }
    return clean
  }
  function readAll() {
    return Object.fromEntries(Object.entries(readEntries()).filter(([, entry]) => entry && Array.isArray(entry.tabs)))
  }
  // When each window that is gone went: expired tombstones are filtered out on read.
  function readGone() {
    return Object.fromEntries(Object.entries(readEntries()).filter(([, entry]) => entry?.gone).map(([id, entry]) => [id, entry.savedAt]))
  }
  function capWindows(windows) {
    const keys = Object.keys(windows)
    if (keys.length <= MAX_STORED_WINDOWS) return windows
    const removable = keys
      .filter((key) => key !== "main")
      .sort((a, b) => (windows[a]?.savedAt || 0) - (windows[b]?.savedAt || 0))
    for (const key of removable) {
      if (Object.keys(windows).length <= MAX_STORED_WINDOWS) break
      delete windows[key]
    }
    return windows
  }
  const writeAll = (windows) => writeJsonAtomic(file, { windows: capWindows(windows) })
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
      if (saved.savedAt !== undefined && (!Number.isFinite(saved.savedAt) || saved.savedAt < 0)) {
        throw Object.assign(new Error("Invalid savedAt timestamp"), { status: 400 })
      }
      const windows = readEntries()
      const at = Number.isFinite(saved.savedAt) ? saved.savedAt : 0
      // The page sends its saves without waiting for answers, so one can
      // arrive out of order: a regular save with `at <= kept.savedAt` must
      // never resurrect a tombstone (`kept.gone === true`), and any older save
      // is dropped.
      const kept = windows[id]
      if (kept) {
        const keptAt = kept.savedAt || 0
        if (kept.gone && saved.gone !== true && at <= keptAt) return { window: id, gone: true }
        if (at < keptAt) return kept.gone ? { window: id, gone: true } : kept
      }
      // A window that gave its last tab away, or whose tabs are gone for good,
      // leaves a mark for a day, so a late save cannot bring it back.
      if (saved.gone === true) {
        windows[id] = { gone: true, savedAt: at, goneAt: Date.now() }
        writeAll(windows)
        return { window: id, gone: true }
      }
      if (!Array.isArray(saved.tabs) || saved.tabs.length > 100) {
        throw Object.assign(new Error("Saved tabs need a tabs list"), { status: 400 })
      }
      const tabs = saved.tabs.filter((t) => t && typeof t === "object" && typeof t.id === "string" && (t.kind === "home" || t.kind === "editor"))
      const clean = {
        // The fields the page saves (shell-page.mjs TAB_FIELDS), and no others.
        tabs: tabs.map((t) =>
          Object.fromEntries(
            TAB_FIELDS.map((field) => [
              field,
              field === "icon"
                ? t.kind === "editor"
                  ? cleanTabIcon(t[field], { maxData: MAX_SAVED_TAB_ICON_DATA, deskOrigin: deskOrigin() })
                  : undefined
                : t[field],
            ])
          )
        ),
        active: typeof saved.active === "string" ? saved.active : null,
        // When the page saved this copy, so a page whose own storage lost its
        // last write can tell this copy is newer (see the page's restore).
        savedAt: at,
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
 * Tab names delegated to the one locked, 0600 store in `runtime/mac-desk.mjs`
 * so the Mac app and start screen share identical normalization and capacity rules.
 */
function createNameStore(file) {
  return {
    read: () => readDeskNames(file),
    write(body) {
      const app = body && typeof body === "object" ? body.app : null
      if (typeof app !== "string" || !app || app.length > 4096) throw Object.assign(new Error("A name needs an app"), { status: 400 })
      const result = updateDeskNames(app, body.name, file)
      if (!result.ok) throw Object.assign(new Error(result.error || "A name needs an app"), { status: 400 })
      return result.names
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
export function openAppWindow(url, { home = os.homedir(), launch = spawn, env = process.env } = {}) {
  if (electronInstalled(home)) {
    if (launch === spawn && realLaunchBlocked(home, env)) return { ok: false, error: "Window launch is disabled in test environments" }
    const [cmd, argv] = electronWindowCommand(url, home)
    const child = launch(cmd, argv, { detached: true, stdio: "ignore" })
    child.on?.("error", (error) => console.warn(`${new Date().toISOString()} [desk] could not open a window: ${error.message}`))
    child.unref?.()
    return { ok: true }
  }
  if (launch === spawn && realLaunchBlocked(home, env)) return { ok: false, error: "Window launch is disabled in test environments" }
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
  const child = launch(CHROME_BINARY, appWindowArgs(args), { detached: true, stdio: "ignore" })
  child.on?.("error", (error) => console.warn(`${new Date().toISOString()} [desk] could not open a window: ${error.message}`))
  child.unref?.()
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
  pickFolder: customPicker = null,
  activate = null,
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
  const tabStore = createTabStore(path.join(stateDir, "desk-tabs.json"), { deskOrigin: () => (server?.address() ? origin() : null) })
  const iconProbe = createIconProbe({ deskOrigin: () => (server?.address() ? origin() : null) })
  const nameStore = createNameStore(path.join(stateDir, "desk-names.json"))
  const folderPicker = createFolderPicker()
  const picker = customPicker ?? (() => folderPicker.pick())
  const launchState = { lastLaunch: 0 }
  const activateInstance = activate ?? ((deskUrl, opts) => activateApp(deskUrl, { ...opts, launchState }))
  const appLists = new Map()
  const startedAt = Date.now()
  // The commit the desk runs. An update restarts the desk, and the window
  // reloads when the commit it was served with is no longer this one.
  const version = currentCommit(repoRoot)
  const iconsDir = path.join(HERE, "icons")
  const origin = () => `http://${DESK_HOST}:${server.address().port}`
  // Strictly the desk page itself: http://localhost:<port> or http://127.0.0.1:<port>.
  const fromDeskPage = (req) => {
    const from = req.headers.origin
    if (from === undefined) return true
    try {
      const parsed = new URL(from)
      const hostOk = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"
      return parsed.protocol === "http:" && hostOk && Number(parsed.port) === server.address().port
    } catch {
      return false
    }
  }

  let relaunchPhase = { kind: "idle" }
  function keepAppFeatures() {
    if (relaunchPhase.kind === "relaunching") return
    const command = appChromeCommand()
    if (!command) return
    if (command.includes(APP_FEATURES)) {
      relaunchPhase = { kind: "idle" }
      return
    }
    if (relaunchPhase.kind === "gaveUp") return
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

  // The accent and Mac-app theme stored in the machine appearance store, read
  // at each render so reloads and new windows paint with no flash.
  const storedAccent = () => {
    try {
      return readAccent()
    } catch {
      return null
    }
  }
  const storedTheme = () => {
    try {
      return readDeskTheme()
    } catch {
      return null
    }
  }

  const routes = {
    "GET /": (_req, res) =>
      send(res, 200, "text/html; charset=utf-8", shellPage({ repoRoot, version, accent: storedAccent(), theme: storedTheme() }), {
        "content-security-policy": "frame-ancestors 'none'",
        "x-frame-options": "DENY",
      }),
    "GET /offline.html": (_req, res) =>
      send(res, 200, "text/html; charset=utf-8", offlinePage({ repoRoot, accent: storedAccent(), theme: storedTheme() })),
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
        appWindows: openQueue.appWindows,
      })
    },
    "GET /api/editors": (_req, res) => sendJson(res, 200, { editors: normalizeEditors(listEditors(), iconProbe) }),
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
      const answer = await startEditor(body, { screenUrl: screen.ready ? screen.url : null, liveEditors, tabApps, wait: editorStartWait, timeoutMs: editorStartTimeoutMs, appLists })
      // Only what settles an ask (or an explicit start-app click): a window asks every 2 s while an app is down.
      if (body?.startApp || answer.body.state === "ready" || answer.body.state === "failed" || answer.body.state === "start-failed" || answer.body.state === "moved") log(`[desk] start editor ${body?.app}: ${answer.body.state}${answer.body.message ? ` (${answer.body.message})` : ""}${answer.body.app ? ` -> ${answer.body.app}` : ""}`)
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
    // Auto-update relays for the Mac app title-bar inspector and wake-from-sleep check.
    "POST /api/update/check": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page checks for updates" })
      if (!String(req.headers["content-type"] ?? "").toLowerCase().includes("application/json")) {
        return sendJson(res, 415, { error: "Content-Type must be application/json" })
      }
      await readBody(req)
      await supervisor.refresh()
      const screen = supervisor.snapshot()
      if (!screen.ready || !screen.url) return sendJson(res, 503, { error: "The start screen is not answering yet. Try again in a moment." })
      const answer = await callJson(`${screen.url}/api/update/check`, { method: "POST", body: {}, timeoutMs: 30_000, reportTimeout: true })
      if (answer?.timedOut) return sendJson(res, 504, { error: "The update check did not finish in time." })
      if (!answer || !answer.body) return sendJson(res, 503, { error: "The start screen is not answering yet. Try again in a moment." })
      if (answer.status === 200) supervisor.setUpdate(answer.body)
      sendJson(res, answer.status, answer.body)
    },
    "POST /api/update/apply": async (req, res) => {
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page applies updates" })
      if (!String(req.headers["content-type"] ?? "").toLowerCase().includes("application/json")) {
        return sendJson(res, 415, { error: "Content-Type must be application/json" })
      }
      await readBody(req)
      await supervisor.refresh()
      const screen = supervisor.snapshot()
      if (!screen.ready || !screen.url) return sendJson(res, 503, { error: "The start screen is not answering yet. Try again in a moment." })
      const answer = await callJson(`${screen.url}/api/update/apply`, { method: "POST", body: {}, timeoutMs: 10_000, reportTimeout: true })
      if (answer?.timedOut) return sendJson(res, 504, { error: "The start screen did not answer in time." })
      if (!answer || !answer.body) return sendJson(res, 503, { error: "The start screen is not answering yet. Try again in a moment." })
      if (answer.status === 200 || answer.status === 202) supervisor.setUpdate(answer.body)
      sendJson(res, answer.status, answer.body)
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
      const launched = body.activate !== false && Boolean(activateInstance(origin(), { listening: openQueue.appWindows }))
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
      if (!fromDeskPage(req)) return sendJson(res, 403, { error: "Only the desk page reads desk events" })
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
      const beat = setInterval(() => {
        if (res.writableEnded || res.destroyed) return
        try {
          res.write(": keep-alive\n\n")
        } catch {
          /* client gone */
        }
      }, 25_000)
      beat.unref?.()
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
      iconProbe.close()
      folderPicker.close()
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
