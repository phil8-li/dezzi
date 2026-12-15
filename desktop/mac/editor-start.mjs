/**
 * Starting a stopped tab's editor again: the desk's side of
 * POST /api/editors/start (desk-server.mjs).
 *
 * A tab whose editor ended keeps its app ("<project folder>|<app port>"), and
 * the start screen already starts an editor for an app, once
 * (POST /api/start, runtime/start-screen.mjs). The window cannot ask it
 * itself: the start screen is another origin, and it takes only JSON, which
 * needs a preflight it never answers. So the desk asks for the window.
 *
 * Every answer is one of:
 *
 *   ready        { url }      the editor is up; url is the start screen's, with its landing page
 *   starting     { id }       asked for, not up yet; the window asks again with the id
 *   starting-app { jobId, address, message? }  the app's dev server is starting; the window asks
 *                             again with the jobId until it answers and the editor attaches
 *   moved        { app, address }  nothing answers on the app's port, and the app answers on
 *                             another one (runtime/port-rebind.mjs, strong or medium): `app` is
 *                             the tab's app now; the window takes it and asks again
 *   not-running  { address, canStart? }  nothing answers on the app's port: nothing was started;
 *                             `canStart` is true when Dezzi can start the app on demand
 *   other-app    { address }  another folder has the port: its app answers there, or a live
 *                             editor is on it; nothing was started
 *   start-failed { address, message?, canStart? }  starting the app failed; the sheet keeps the
 *                             message and offers retry when `canStart` is true
 *   failed       { message? } the start screen refused, or the editor stopped while starting
 *   unavailable               no start screen to ask (HTTP 503); the window asks again later
 *
 * A dead port is not the end of the ask. A dev script edited to another port
 * leaves the tab on the old one, so the start screen's list of running apps
 * is read first, and the tab follows its app when the matcher is sure: its own
 * folder on one new port that is no other app of that folder (no tab holds it,
 * no record names it), or, when its folder was renamed, the only new app of
 * its package name in a folder Dezzi has never seen, with no other stale
 * tab of that name. A package name alone never moves a tab, since copies of
 * one template share it. The list is read at most once per
 * `appsTtlMs` (it scans ports), so a window asking every 2 s costs one scan.
 *
 * The port is probed before anything starts so the window can ask every poll
 * for free while the app is down: an editor spawned against a dead port only
 * exits with "Nothing is listening…". The folder is checked because copies
 * of one template run on one port at different times, and an editor for
 * folder A against folder B's server would map edits to the wrong source.
 * The scan behind that check names the nearest package.json to the app's
 * process, so a folder above or below the tab's (a monorepo root over
 * apps/web) is the same project; a sibling is another app. Any live editor on
 * the port for another folder also stops the ask, exactly, even when the
 * start screen cannot say whose app answers there: the start screen replaces
 * such an editor on any difference (startChoice), and opening a tab must
 * never stop an editor someone is using.
 *
 * An id the window sends back is the start screen's, and its ids start at 1
 * again when it restarts: by then the id can name another app's editor. Its
 * "ready" counts only when the editor it names is this app on this port;
 * otherwise the ask goes on as one without an id.
 */

import fs from "node:fs"
import http from "node:http"
import path from "node:path"

import { loopbackHostFor } from "../../runtime/dev-server.mjs"
import { rememberedApps } from "../../runtime/editor-ports.mjs"
import { matchMovedApp } from "../../runtime/port-rebind.mjs"
import { listPrototypes, movePrototypePort, prototypeKey } from "../../runtime/prototypes.mjs"
import { portOfOrigin, realFolder } from "../../runtime/start-choice.mjs"

const LOOPBACK = "127.0.0.1"

/** Whether one folder is the other or inside it, by whole path segments. */
function within(child, parent) {
  const rel = path.relative(parent, child)
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel))
}

/** The folder and port of a tab's app, split at the last "|", or a sentence saying what is wrong. */
function parseApp(value) {
  if (typeof value !== "string" || value.length > 4096) return { error: "Starting an editor needs the tab's app: its project folder and port." }
  const cut = value.lastIndexOf("|")
  const folder = cut < 0 ? "" : value.slice(0, cut)
  const portText = cut < 0 ? "" : value.slice(cut + 1)
  if (!folder || !path.isAbsolute(folder)) return { error: "The tab's app needs the full path of its project folder." }
  const port = /^\d{1,5}$/.test(portText) ? Number(portText) : NaN
  if (!(port >= 1 && port <= 65535)) return { error: "The tab's app needs a port from 1 to 65535." }
  return { folder, port }
}

/**
 * The start screen's key for a tab's app (runtime/prototypes.mjs): the real
 * folder and the port. A tab keeps its app as the editor registry spelled it,
 * which is the folder as the editor was given it; an editor the start screen
 * started was given the real folder, so the two agree, but one started in a
 * terminal through a symlink (macOS's /tmp is one) does not.
 */
export function appKey(value) {
  const app = parseApp(value)
  return app.error ? app : { key: prototypeKey(app.folder, app.port), folder: app.folder, port: app.port }
}

/**
 * One JSON request to a loopback server, bounded by a total wall-clock timeout
 * (`AbortController`). Resolves `{ status, body }` (body null when not JSON),
 * `{ timedOut: true }` when `reportTimeout` is set and the total deadline fires,
 * or null on connection error / timeout without `reportTimeout`.
 */
export function callJson(url, { method = "GET", body, timeoutMs = 3000, reportTimeout = false } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const controller = new AbortController()
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      controller.abort()
      finish(reportTimeout ? { timedOut: true } : null)
    }, Math.max(1, timeoutMs))
    timer.unref?.()

    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const headers = payload ? { "content-type": "application/json", "content-length": String(payload.byteLength) } : {}
    let req
    try {
      req = http.request(url, { method, headers, signal: controller.signal }, (res) => {
        const chunks = []
        res.on("data", (c) => chunks.push(c))
        res.on("end", () => {
          let parsed = null
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"))
          } catch {}
          finish({ status: res.statusCode, body: parsed })
        })
        res.on("error", () => finish(null))
      })
    } catch {
      finish(null)
      return
    }
    req.on("error", () => finish(null))
    req.end(payload)
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The package name in a folder's package.json, or null. */
function packageNameOf(folder) {
  try {
    const name = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"))?.name
    return typeof name === "string" && name ? name : null
  } catch {
    return null
  }
}

/**
 * Every app Dezzi has a record of, `{ folder, port, packageName }` each:
 * Home's remembered apps (runtime/prototypes.mjs), which keep the package name
 * after the folder is gone, and the ports editors were given
 * (runtime/editor-ports.mjs). Read from this machine's state, as the start
 * screen reads it.
 */
function knownApps() {
  const apps = listPrototypes().map((record) => ({ folder: realFolder(record.projectRoot), port: record.appPort, packageName: record.packageName }))
  for (const { folder, port } of rememberedApps()) if (folder) apps.push({ folder: realFolder(folder), port, packageName: null })
  return apps
}

// Fallback cache for direct callers without an explicit per-server cache map.
const defaultAppLists = new Map()
const MAX_APP_LISTS = 32

/** The start screen's running apps, `{ folder, port, packageName }` each, or [] when it does not say. */
async function runningApps(screenUrl, { timeoutMs, ttlMs, cache }) {
  const kept = cache.get(screenUrl)
  if (kept && Date.now() - kept.at < ttlMs) return kept.rows
  const listed = await callJson(`${screenUrl}/api/apps`, { timeoutMs })
  if (listed?.status !== 200 || !Array.isArray(listed.body?.apps)) return []
  const rows = listed.body.apps
    .filter((row) => row && Number.isInteger(row.port))
    .map((row) => ({
      folder: realFolder(row.projectRoot),
      port: row.port,
      packageName: typeof row.packageName === "string" && row.packageName ? row.packageName : null,
    }))
  cache.delete(screenUrl)
  cache.set(screenUrl, { at: Date.now(), rows })
  while (cache.size > MAX_APP_LISTS) cache.delete(cache.keys().next().value)
  return rows
}

/**
 * Answers one ask: `{ status, body }` for the route to send.
 *
 * `screenUrl` is the start screen's address, or null when it is not
 * answering. `liveEditors` are the editors running now, `{ appPort,
 * projectRoot }` each: the registry's and the start screen's own, starting
 * ones included. `wait` is how long one ask waits for an editor to come up before
 * it answers "starting": most editors are up within a few seconds, and
 * answering at once would cost the window a poll or two of "Starting…".
 */
export async function startEditor(
  body,
  { screenUrl, liveEditors = [], tabApps = [], known = knownApps, probe = loopbackHostFor, wait = {}, timeoutMs = 3000, appsTtlMs = 5000, appLists = defaultAppLists } = {}
) {
  const ask = body && typeof body === "object" ? body : {}
  const app = parseApp(ask.app)
  if (app.error) return { status: 400, body: { error: app.error } }
  if (!screenUrl) return { status: 503, body: { state: "unavailable" } }
  const unavailable = { status: 503, body: { state: "unavailable" } }
  const answer = (payload) => ({ status: 200, body: payload })
  const totalMs = wait.totalMs ?? 8000
  const stepMs = wait.stepMs ?? 250
  // One shared total deadline across follow(oldId) -> start() -> follow(newId).
  const totalDeadline = Date.now() + totalMs

  const folder = realFolder(app.folder)
  const address = `localhost:${app.port}`
  const key = prototypeKey(folder, app.port)
  const isThisApp = (editing) =>
    Boolean(editing) && portOfOrigin(editing.appUrl) === app.port && realFolder(editing.projectRoot) === folder

  /** Authoritative check on the start screen: active `startServer` job (if any), `canStart`, and concise `startHint`. */
  async function startCapability() {
    const url = `${screenUrl}/api/prototypes/action?key=${encodeURIComponent(key)}&projectRoot=${encodeURIComponent(app.folder)}&port=${app.port}`
    const res = await callJson(url, { timeoutMs: Math.min(timeoutMs, 1500) })
    if (res?.status !== 200 || !res.body || typeof res.body !== "object") return { canStart: false, job: null, startHint: null }
    const hint = typeof res.body.startHint === "string" && res.body.startHint.trim() ? res.body.startHint.trim() : null
    return {
      canStart: res.body.canStart === true,
      job: res.body.job && typeof res.body.job === "object" ? res.body.job : null,
      startHint: hint,
    }
  }

  // Follows one editor by its start-screen id until it is up, it stopped, or
  // the shared wait is over. Consecutive 5xx / transport failures return 503
  // unavailable rather than lying with 200 `{ state: "starting" }`.
  async function follow(id, { justStarted }) {
    let consecutiveErrors = 0
    for (;;) {
      const remaining = Math.max(1, totalDeadline - Date.now())
      const status = await callJson(`${screenUrl}/api/status?id=${encodeURIComponent(id)}`, { timeoutMs: Math.min(timeoutMs, remaining) })
      if (status && status.status >= 500) {
        consecutiveErrors += 1
        if (consecutiveErrors >= 2 || Date.now() + stepMs > totalDeadline) return unavailable
        await sleep(stepMs)
        continue
      }
      if (!status) {
        consecutiveErrors += 1
        if (!justStarted && (consecutiveErrors >= 2 || Date.now() + stepMs > totalDeadline)) return unavailable
        if (Date.now() + stepMs > totalDeadline) return answer({ state: "starting", id })
        await sleep(stepMs)
        continue
      }
      consecutiveErrors = 0
      const s = status.status === 200 ? status.body : null
      if (s?.ready === true && typeof s.url === "string") {
        if (isThisApp(s.editing)) return answer({ state: "ready", url: s.url })
        return justStarted ? answer({ state: "failed" }) : start()
      }
      if (s && typeof s.stopped === "string" && s.stopped) return answer({ state: "failed" })
      if (Date.now() + stepMs > totalDeadline) return answer({ state: "starting", id })
      await sleep(stepMs)
    }
  }

  // Follows a standalone `startServer` job on the start screen until the app's
  // port answers (then hands straight to `start()` to attach the editor), the
  // job fails, or the per-poll wait expires so the window can show live status.
  async function followJob(jobId, { justStarted }) {
    const jobDeadline = Math.min(totalDeadline, Date.now() + Math.min(totalMs, 2500))
    let consecutiveErrors = 0
    for (;;) {
      const remaining = Math.max(1, jobDeadline - Date.now())
      const status = await callJson(`${screenUrl}/api/prototypes/action?id=${encodeURIComponent(jobId)}`, { timeoutMs: Math.min(timeoutMs, remaining) })
      if (status && status.status >= 500) {
        consecutiveErrors += 1
        if (consecutiveErrors >= 2 || Date.now() + stepMs > jobDeadline) return unavailable
        await sleep(stepMs)
        continue
      }
      if (!status) {
        consecutiveErrors += 1
        if (!justStarted && (consecutiveErrors >= 2 || Date.now() + stepMs > jobDeadline)) return unavailable
        if (Date.now() + stepMs > jobDeadline) return answer({ state: "starting-app", jobId, address })
        await sleep(stepMs)
        continue
      }
      consecutiveErrors = 0
      if (status.status === 404) return start()
      const job = status.status === 200 ? status.body : null
      if (job?.state === "done") return start()
      if (job?.state === "failed") {
        const cap = await startCapability()
        const message = typeof job.message === "string" && job.message.trim() ? job.message.trim() : null
        return answer({
          state: "start-failed",
          address,
          ...(message ? { message } : {}),
          ...(cap.canStart ? { canStart: true } : {}),
          ...(cap.canStart && cap.startHint ? { startHint: cap.startHint } : {}),
        })
      }
      if (job?.state === "running") {
        if (await probe(app.port)) return start()
        const message = typeof job.statusText === "string" && job.statusText.trim() ? job.statusText.trim() : null
        if (Date.now() + stepMs > jobDeadline) {
          return answer({ state: "starting-app", jobId, address, ...(message ? { message } : {}) })
        }
        await sleep(stepMs)
        continue
      }
      if (Date.now() + stepMs > jobDeadline) return answer({ state: "starting-app", jobId, address })
      await sleep(stepMs)
    }
  }

  // The app on another port, when the matcher is sure, else null. A tab's
  // package name is the one remembered for its app first: a renamed folder
  // has no package.json left to read. The list of running apps can be 5 s
  // old, so the port it names is probed before the tab is sent there.
  async function moved() {
    const candidates = await runningApps(screenUrl, { timeoutMs, ttlMs: appsTtlMs, cache: appLists })
    if (candidates.length === 0) return null
    const records = typeof known === "function" ? known() : known
    const named = new Map(records.filter((r) => r && r.packageName).map((r) => [`${r.folder}|${r.port}`, r.packageName]))
    const describe = (folderPath, port) => ({ folder: folderPath, port, packageName: named.get(`${folderPath}|${port}`) ?? packageNameOf(folderPath) })
    const tabs = [...new Set(tabApps)].map(parseApp).filter((t) => !t.error).map((t) => describe(realFolder(t.folder), t.port))
    const match = matchMovedApp({ tab: { ...describe(folder, app.port), folderExists: fs.existsSync(folder) }, candidates, tabs, known: records })
    if (!match.automatic || !(await probe(match.port))) return null
    if (match.folder === folder) {
      movePrototypePort(prototypeKey(folder, app.port), { appPort: match.port, usedAt: Date.now() })
    }
    // The tab's own spelling of its folder when it is the same folder.
    const movedFolder = match.folder === folder ? app.folder : match.folder
    return answer({ state: "moved", app: `${movedFolder}|${match.port}`, address: `localhost:${match.port}` })
  }

  async function startApp() {
    if (await probe(app.port)) return start()
    const reloc = await moved()
    if (reloc) return reloc
    const started = await callJson(`${screenUrl}/api/prototypes/action`, {
      method: "POST",
      body: { key, action: "startServer", projectRoot: app.folder, port: app.port },
      timeoutMs,
    })
    if (!started || started.status >= 500) {
      return answer({
        state: "start-failed",
        address,
        message: "The start screen is not answering yet. Try again in a moment.",
        canStart: true,
      })
    }
    if (started.status >= 400) {
      const message = typeof started.body?.error === "string" && started.body.error.trim() ? started.body.error.trim() : null
      const cap = await startCapability()
      return answer({
        state: "start-failed",
        address,
        ...(message ? { message } : {}),
        ...(cap.canStart ? { canStart: true } : {}),
        ...(cap.canStart && cap.startHint ? { startHint: cap.startHint } : {}),
      })
    }
    const choice = started.body ?? {}
    if (choice.alreadyRunning) return start()
    if (typeof choice.jobId === "string" && choice.jobId) return followJob(choice.jobId, { justStarted: true })
    return answer({ state: "start-failed", address, message: "Could not start the app.", canStart: true })
  }

  async function start() {
    if (!(await probe(app.port))) {
      const reloc = await moved()
      if (reloc) return reloc
      const cap = await startCapability()
      if (cap.job && cap.job.state === "running" && typeof cap.job.id === "string") {
        const message = typeof cap.job.statusText === "string" && cap.job.statusText.trim() ? cap.job.statusText.trim() : null
        return answer({ state: "starting-app", jobId: cap.job.id, address, ...(message ? { message } : {}) })
      }
      return answer(
        cap.canStart
          ? { state: "not-running", address, canStart: true, ...(cap.startHint ? { startHint: cap.startHint } : {}) }
          : { state: "not-running", address }
      )
    }

    if (liveEditors.some((e) => e && e.appPort === app.port && realFolder(e.projectRoot) !== folder)) return answer({ state: "other-app", address })

    // An unknown folder (the start screen could not tell, or did not answer)
    // is not another app, nor is one above or below the tab's: the tab's own
    // folder goes on.
    const appUrl = `http://${LOOPBACK}:${app.port}`
    const owner = await callJson(`${screenUrl}/api/app-folder?url=${encodeURIComponent(appUrl)}`, { timeoutMs })
    const ownerPath = owner?.status === 200 ? realFolder(owner.body?.project?.path) : null
    if (ownerPath && !within(ownerPath, folder) && !within(folder, ownerPath)) return answer({ state: "other-app", address })

    const started = await callJson(`${screenUrl}/api/start`, { method: "POST", body: { url: appUrl, projectRoot: app.folder }, timeoutMs })
    if (!started || started.status >= 500) return unavailable
    if (started.status >= 400) {
      const message = typeof started.body?.error === "string" && started.body.error.trim() ? started.body.error.trim() : null
      return answer(message ? { state: "failed", message } : { state: "failed" })
    }
    const choice = started.body ?? {}
    if (typeof choice.url === "string" && choice.url) return answer({ state: "ready", url: choice.url })
    if (typeof choice.id === "string" && choice.id) return follow(choice.id, { justStarted: true })
    return unavailable
  }

  if (typeof ask.id === "string" && ask.id && ask.id.length <= 64) return follow(ask.id, { justStarted: false })
  if (typeof ask.jobId === "string" && ask.jobId && ask.jobId.length <= 64) return followJob(ask.jobId, { justStarted: false })
  if (ask.startApp === true) return startApp()
  return start()
}
