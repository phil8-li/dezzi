/**
 * The page each app was last looked at in, for the whole machine.
 *
 * Copies of one template share their home page, so landing a switch on an
 * app's root showed a screen identical to the app just left, and read as the
 * switch having failed. A switch has to land on the page the person was using
 * in that app. The browser cannot keep that alone: the Mac app frames each
 * editor cross-site, so its storage is partitioned away from a browser tab's,
 * and the two never saw each other's pages. So the editor reports its page
 * here, and every surface that opens an app reads it back.
 *
 * Keyed by project folder and port together. A port is reused by whatever
 * starts next, and a page of one project is not a page of another.
 *
 * One small file per app, in `pages/` beside the editor registry. It used to be
 * one JSON file for every app, and with several editors running at once that
 * lost pages: each writer read the whole file, changed its own key and wrote
 * the whole file back, so two editors reporting together kept only the last
 * one's write. A file per key has one writer at a time by construction, and
 * each write is a rename, so a reader never sees half of one.
 *
 * The old single file is still read as a fallback, so pages saved before the
 * split are not lost; nothing writes to it any more.
 *
 * Never throws: a page that cannot be remembered costs a landing on the root.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { realRoot, stateRoot, writeFileAtomic } from "./state-dir.mjs"

const MAX_REMEMBERED_PAGES = 200
const MAX_PAGE_LENGTH = 4096
const PAGE_CACHE_MAX = 512

// mtime+size+ino cache for per-app page files and legacy pages.json.
const pageFileCache = new Map()
let legacyCache = null

function statKey(stat) {
  return `${stat.mtimeMs}:${stat.size}:${stat.ino}`
}

/**
 * The pre-split file every app's page used to share. Read, never written.
 * Time-boxed legacy, like the raw keys below: both can go once no install from
 * before per-key files and real-path keys is left.
 */
export function pagesFile() {
  return path.join(stateRoot(), "pages.json")
}

/** One file per app from here on. See the top of this file. */
export function pagesDir() {
  return path.join(stateRoot(), "pages")
}

// The real folder, so every spelling of one project's root finds one entry.
// See `realRoot` in state-dir.mjs.
function keyFor(port, projectRoot) {
  return Number.isInteger(port) && port > 0 ? `${realRoot(projectRoot)}|${port}` : null
}

// The key as written before roots were resolved. Read, never written.
function rawKeyFor(port, projectRoot) {
  return Number.isInteger(port) && port > 0 ? `${projectRoot ?? ""}|${port}` : null
}

// Hashed because a project root is a path, and a path is not a file name.
function fileFor(key) {
  return path.join(pagesDir(), `${crypto.createHash("sha1").update(key).digest("hex")}.json`)
}

function readLegacy() {
  const file = pagesFile()
  const root = stateRoot()
  let rootMtime = null
  try {
    rootMtime = fs.statSync(root).mtimeMs
  } catch {
    legacyCache = null
    return {}
  }
  if (legacyCache && legacyCache.file === file && legacyCache.missing && legacyCache.rootMtime === rootMtime) {
    return legacyCache.data
  }
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    legacyCache = { file, missing: true, rootMtime, stamp: null, data: {} }
    return {}
  }
  const stamp = statKey(stat)
  if (legacyCache && legacyCache.file === file && !legacyCache.missing && legacyCache.stamp === stamp) {
    return legacyCache.data
  }
  let data = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    data = {}
  }
  legacyCache = { file, missing: false, rootMtime, stamp, data }
  return data
}

// Drops the files nobody has written in longest once there are too many. Two
// editors pruning at once can only both delete an old file, which is harmless.
function prune(dir) {
  let names
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".json"))
  } catch {
    return
  }
  if (names.length <= MAX_REMEMBERED_PAGES) return
  const dated = names.map((name) => {
    try {
      return { name, at: fs.statSync(path.join(dir, name)).mtimeMs }
    } catch {
      return { name, at: 0 }
    }
  })
  dated.sort((a, b) => a.at - b.at)
  for (const { name } of dated.slice(0, dated.length - MAX_REMEMBERED_PAGES)) {
    try {
      fs.rmSync(path.join(dir, name), { force: true })
    } catch {
      /* the next write tries again */
    }
  }
}

/** A path on the app's own origin: "/", then anything. Not "//host", which leaves it. */
function isPage(page) {
  return typeof page === "string" && page.startsWith("/") && !page.startsWith("//") && page.length <= MAX_PAGE_LENGTH
}

export function rememberPage({ port, projectRoot, page }) {
  const key = keyFor(port, projectRoot)
  if (!key || !isPage(page)) return
  const file = fileFor(key)
  try {
    writeFileAtomic(file, `${JSON.stringify({ key, page })}\n`)
    pageFileCache.delete(file)
    prune(path.dirname(file))
  } catch {
    // Never throws: see the top of this file.
  }
}

/** The last page of the app on `port` from `projectRoot`, or null. */
export function lastPage({ port, projectRoot }) {
  const key = keyFor(port, projectRoot)
  if (!key) return null
  const rawKey = rawKeyFor(port, projectRoot)
  const keys = rawKey === key ? [key] : [key, rawKey]
  for (const candidate of keys) {
    const page = readPage(candidate)
    if (page !== undefined) return isPage(page) ? page : null
  }
  const legacyMap = readLegacy()
  let legacy = null
  for (const candidate of keys) legacy ??= legacyMap[candidate] ?? null
  return isPage(legacy) ? legacy : null
}

/**
 * Every remembered app, `[{ port, projectRoot, page }]` (plus `lastUsedAt` when
 * `withTime` is set), the most recently used first. The start screen asks for
 * these pages to list an app whose server it cannot otherwise recognise
 * (runtime/local-apps.mjs `recallPages`) and to recover historical recent apps.
 */
export function rememberedPages({ withTime = false } = {}) {
  let names
  try {
    names = fs.readdirSync(pagesDir()).filter((name) => name.endsWith(".json"))
  } catch {
    return []
  }
  const entries = []
  for (const name of names) {
    const file = path.join(pagesDir(), name)
    try {
      const { key, page } = JSON.parse(fs.readFileSync(file, "utf8"))
      const cut = typeof key === "string" ? key.lastIndexOf("|") : -1
      const port = Number(key?.slice(cut + 1))
      if (cut <= 0 || !Number.isInteger(port) || port <= 0 || !isPage(page)) continue
      entries.push({ port, projectRoot: key.slice(0, cut), page, at: fs.statSync(file).mtimeMs })
    } catch {
      // Unreadable or half-written: one app fewer to recall.
    }
  }
  entries.sort((a, b) => b.at - a.at)
  return withTime
    ? entries.map(({ at, ...entry }) => ({ ...entry, lastUsedAt: at }))
    : entries.map(({ at, ...entry }) => entry)
}

// The page in one key's file; undefined when there is no file for it.
function readPage(key) {
  const file = fileFor(key)
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    pageFileCache.delete(file)
    return undefined
  }
  const stamp = statKey(stat)
  const cached = pageFileCache.get(file)
  if (cached && cached.stamp === stamp) {
    return cached.entry?.key === key ? cached.entry.page : null
  }
  try {
    const entry = JSON.parse(fs.readFileSync(file, "utf8"))
    if (pageFileCache.size >= PAGE_CACHE_MAX) pageFileCache.delete(pageFileCache.keys().next().value)
    pageFileCache.set(file, { stamp, entry })
    // The key is stored too, so a hash collision reads as no page, not as
    // another app's.
    return entry?.key === key ? entry.page : null
  } catch {
    pageFileCache.delete(file)
    return undefined
  }
}

/** The port in a loopback app URL, or null. */
export function portOfUrl(url) {
  try {
    const parsed = new URL(url)
    return Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80)
  } catch {
    return null
  }
}
