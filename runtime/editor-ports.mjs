/**
 * The proxy and socket ports each editor gets, remembered per app.
 *
 * The supervisor runs one editor per app at once, so they cannot all take
 * 3456/3457 the way a single editor did. Which pair an app gets is not
 * arbitrary either: the browser's storage belongs to an origin, and the origin
 * is the proxy's port. Notes no longer depend on it (they are filed by project
 * folder and copied to the machine store, src/core/app-scope.ts), but this
 * origin's localStorage is the copy the page reads first, and a settled origin
 * keeps Chrome's per-site state too. So the pair an app was given is written
 * down, keyed by project folder and app port, and handed back the next time
 * that app is started, whenever both ports are still free.
 *
 * The same record is also the one history of which folder served which app
 * port, and `notePortsFor` reads it for that: notes saved before they were
 * filed by folder sit under the app's port, and only this file can say whose
 * they were.
 *
 * A new app gets the first free pair from 3456 upward in steps of two (ws is
 * always proxy + 1), skipping pairs another app has remembered, so starting a
 * new app does not take an old one's origin while it happens to be stopped.
 * Only when every free pair is spoken for does a remembered one get reused.
 *
 * Never throws. A file that cannot be read or written costs the memory, not
 * the launch.
 */

import fs from "node:fs"
import net from "node:net"
import path from "node:path"

import { listEditors } from "./editor-registry.mjs"
import { realRoot, stateRoot, writeFileAtomic } from "./state-dir.mjs"

const FIRST_PROXY_PORT = 3456
const MAX_REMEMBERED_APPS = 200
// Far past any session's worth of editors, and short of the ports above it
// that other tools are known to claim.
const MAX_PAIRS = 200

export function portsFile() {
  return path.join(stateRoot(), "ports.json")
}

function keyFor(projectRoot, appPort) {
  return `${realRoot(projectRoot)}|${appPort}`
}

// The key as it was written before roots were resolved (see `realRoot`), still
// read so a pair remembered then is not lost. Time-boxed legacy: it can go once
// no install from before real-path keys is left.
function rawKeyFor(projectRoot, appPort) {
  return `${projectRoot ?? ""}|${appPort}`
}

function validPort(port) {
  return Number.isInteger(port) && port > 0 && port < 65536
}

const samePair = (a, b) => a?.proxyPort === b?.proxyPort && a?.wsPort === b?.wsPort

function readAll() {
  try {
    const parsed = JSON.parse(fs.readFileSync(portsFile(), "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Remembers `pair` for one app. The file is read again here rather than
 * reused from the start of `allocatePorts`: the port probes in between take
 * milliseconds, and a second supervisor (the desk's start screen beside a
 * terminal `dezzi`) writing in that time would otherwise lose its pair to
 * this write. Read, change one key, rename: the window is this function.
 */
function remember(key, rawKey, pair) {
  const all = readAll()
  delete all[rawKey]
  delete all[key]
  all[key] = pair
  // Insertion order is last use, so the cap drops the apps unused longest.
  const keys = Object.keys(all)
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_REMEMBERED_APPS))) delete all[old]
  try {
    writeFileAtomic(portsFile(), `${JSON.stringify(all, null, 2)}\n`)
  } catch {
    // A file that cannot be written costs the memory, not the launch.
  }
}

// Binds and lets go. Machines without an IPv6 loopback refuse `::1` with one
// of these, which says nothing about whether the port is in use.
function freeOn(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.unref()
    probe.once("error", (error) => resolve(error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT"))
    probe.listen(port, host, () => probe.close(() => resolve(true)))
  })
}

/**
 * Whether a port can be bound on loopback right now, on both loopbacks.
 *
 * The proxy listens on 127.0.0.1, but the browser is sent to `localhost`, and
 * a browser tries `[::1]` first when anything listens there. A dev server
 * bound to the name `localhost` often holds only `::1`, so a port free on
 * 127.0.0.1 alone would put the editor's address in front of that server.
 */
export async function isPortFree(port) {
  return (await freeOn(port, "127.0.0.1")) && (await freeOn(port, "::1"))
}

/**
 * Every proxy port an app has been given, the most recently used first. The
 * MCP panel names them in its frame policy, so an app that starts after the
 * panel opened still loads in it (server/editor-directory.mjs).
 */
export function rememberedProxyPorts() {
  return Object.values(readAll())
    .map((pair) => pair?.proxyPort)
    .filter(validPort)
    .reverse()
}

/**
 * The app ports whose notes, from before notes were filed by project folder,
 * are copied into this folder's bucket (once, and only into an empty one; the
 * page decides that, src/core/app-scope.ts). Sorted, at most 20.
 *
 * The rule: what a person saw yesterday they still see today.
 *
 * - `currentPort` always counts, shared or not, recorded or not. Before, the
 *   notes on this port showed for whatever app ran on it, so the folder on it
 *   now saw them; copying them keeps exactly that. A default port many
 *   folders have used (Vite's 5173, Next's 3000) is the common case, and
 *   dropping it would hide every note on the most common setup.
 * - Any OTHER port this file remembers the folder on counts only when it
 *   remembers no other folder on it. Those notes were never on screen for
 *   this app on this port, and on a shared port they could be either
 *   folder's, so they stay where they are.
 */
export function notePortsFor(projectRoot, currentPort = null) {
  const root = realRoot(projectRoot)
  if (!root) return []
  const mine = new Set()
  const others = new Set()
  for (const { folder, port } of rememberedApps()) {
    // Keys written before roots were resolved are resolved here, so a
    // symlinked spelling of this folder still counts as this folder.
    if (folder === root || realRoot(folder) === root) mine.add(port)
    else others.add(port)
  }
  const ports = [...mine].filter((port) => !others.has(port))
  if (validPort(currentPort)) ports.push(currentPort)
  return [...new Set(ports)].sort((a, b) => a - b).slice(0, 20)
}

/**
 * Every app this file remembers, `{ folder, port }` each, the folder as it was
 * keyed ("" for an editor that had none, which still counts as some other
 * folder's). The desk reads it as a record of which ports are an app of their own
 * (runtime/port-rebind.mjs).
 */
export function rememberedApps() {
  const apps = []
  for (const key of Object.keys(readAll())) {
    const cut = key.lastIndexOf("|")
    const port = Number(key.slice(cut + 1))
    if (cut < 0 || !validPort(port)) continue
    apps.push({ folder: key.slice(0, cut), port })
  }
  return apps
}

/** The pair remembered for an app, or null. */
export function rememberedPorts({ projectRoot, appPort }) {
  const all = readAll()
  const entry = all[keyFor(projectRoot, appPort)] ?? all[rawKeyFor(projectRoot, appPort)]
  return validPort(entry?.proxyPort) && validPort(entry?.wsPort) && entry.proxyPort !== entry.wsPort
    ? { proxyPort: entry.proxyPort, wsPort: entry.wsPort }
    : null
}

/**
 * The ports for one app's editor: `{ proxyPort, wsPort }`.
 *
 * `taken` holds ports other editors of this supervisor already use, which may
 * not be bound yet while they start. `preferred` is a pair the person asked
 * for with --proxy-port/--ws-port; it replaces 3456/3457 as the first pair
 * tried, and the scan carries on from there.
 *
 * The order is: the flag pair when `explicit` and free, then the pair this app
 * was given before, then the scan. An explicit flag beats memory because it is
 * what the person typed for this run; the supervisor marks only its first
 * editor `explicit`, so later apps keep their remembered origins.
 *
 * The pair handed out is remembered as the app's, with two exceptions. A
 * remembered pair that an editor still holds — one in `taken`, or this same
 * app's editor in the registry (an editor of it that is still shutting down,
 * or one started from another terminal) — stays remembered: this run borrows
 * another pair, and the app's origin, with its notes, is there for the next
 * run. And a pair that is not free at all (nothing was) is never written down.
 */
export async function allocatePorts({ projectRoot = null, appPort = null, taken = [], preferred = null, explicit = false } = {}) {
  const busy = new Set(taken.filter(validPort))
  const all = readAll()
  const key = keyFor(projectRoot, appPort)
  const rawKey = rawKeyFor(projectRoot, appPort)
  const validPair = (pair) =>
    Boolean(pair) && validPort(pair.proxyPort) && validPort(pair.wsPort) && pair.proxyPort !== pair.wsPort
  const usable = async (pair) =>
    validPair(pair) && !busy.has(pair.proxyPort) && !busy.has(pair.wsPort) && (await isPortFree(pair.proxyPort)) && (await isPortFree(pair.wsPort))

  const rawFlagPair = explicit && validPort(preferred?.proxyPort)
    ? { proxyPort: preferred.proxyPort, wsPort: validPort(preferred.wsPort) ? preferred.wsPort : preferred.proxyPort + 1 }
    : null
  const flagPair = validPair(rawFlagPair) ? rawFlagPair : null
  let chosen = flagPair && (await usable(flagPair)) ? flagPair : null

  const remembered = rememberedPorts({ projectRoot, appPort })
  if (!chosen && remembered && (await usable(remembered))) chosen = remembered

  let free = chosen !== null
  if (!chosen) {
    const others = new Set()
    for (const [other, pair] of Object.entries(all)) {
      if (other === key || other === rawKey) continue
      if (validPort(pair?.proxyPort)) others.add(pair.proxyPort)
      if (validPort(pair?.wsPort)) others.add(pair.wsPort)
    }
    const base = validPort(preferred?.proxyPort) && preferred.proxyPort < 65535 ? preferred.proxyPort : FIRST_PROXY_PORT
    const candidates = []
    for (let index = 0; index < MAX_PAIRS && base + index * 2 + 1 < 65536; index += 1) {
      const proxyPort = base + index * 2
      const wsPort = index === 0 && validPort(preferred?.wsPort) && preferred.wsPort !== proxyPort ? preferred.wsPort : proxyPort + 1
      if (validPair({ proxyPort, wsPort })) candidates.push({ proxyPort, wsPort })
    }
    for (const pair of candidates) {
      if (others.has(pair.proxyPort) || others.has(pair.wsPort)) continue
      if (await usable(pair)) {
        chosen = pair
        break
      }
    }
    // Every free pair belongs to some other app's memory: borrow one rather
    // than refuse to start.
    if (!chosen) {
      for (const pair of candidates) {
        if (await usable(pair)) {
          chosen = pair
          break
        }
      }
    }
    free = chosen !== null
    // Nothing free at all. The child's own port check then fails with a
    // sentence, which says more than anything this function could.
    chosen ??= candidates[0] ?? { proxyPort: FIRST_PROXY_PORT, wsPort: FIRST_PROXY_PORT + 1 }
  }

  const keepsMemory =
    remembered !== null && !samePair(chosen, remembered) && heldByAnEditor(remembered, busy, projectRoot, appPort)
  if (free && !keepsMemory) remember(key, rawKey, chosen)
  return { proxyPort: chosen.proxyPort, wsPort: chosen.wsPort }
}

/** Whether a live editor holds `pair`: one of the caller's own, or this app's in the registry. */
function heldByAnEditor(pair, busy, projectRoot, appPort) {
  if (busy.has(pair.proxyPort) || busy.has(pair.wsPort)) return true
  const root = realRoot(projectRoot)
  return listEditors().some(
    (editor) => editor.proxyPort === pair.proxyPort && editor.appPort === appPort && realRoot(editor.projectRoot) === root
  )
}
