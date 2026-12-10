/**
 * Which app's work this is, and where to keep it.
 *
 * Everything the editor remembers between reloads — the notes pinned to a page
 * and their settings — belongs to ONE app. That
 * was an invisible assumption for as long as an editor process meant an app: a
 * session edited what it was started with, and the storage key only had to tell
 * two ROUTES of that app apart.
 *
 * The app chooser broke it. Switching apps is a reload of the same document, on
 * the same origin and usually on the same path, because the supervisor binds
 * the next editor to the proxy port the last one had. So a key built from the
 * path alone names the same bucket for every app a designer visits, and the two
 * failures that follow are the two halves of one bug: the notes you wrote on the
 * shop are still on screen over the docs site, pinned to elements that do not
 * exist there, and they are no longer anywhere you can get at them by going
 * back to the shop.
 *
 * Naming the app in the key fixes both at once. Nothing is shared that should
 * not be, and nothing is lost — switching away files your work under that app
 * and switching back brings it out again.
 *
 * That used to end "which is what makes an app chooser safe to use without
 * being asked to confirm anything", and it is no longer true — not because this
 * scoping stopped working, but because it was never the whole story. Notes are
 * filed per app and do survive a switch. The edit journal is in memory and
 * dies with the document. So the chooser arms before it goes when the journal
 * holds an edit no send has carried, and stays one click when it does not — see
 * the note on the click handler in \`panels/app-chooser.ts\`.
 *
 * ## Why the URL and not the name
 *
 * `config.app.name` is the host's package name, and two checkouts of one
 * project — a copy to try something in, the same repo on two branches — are two
 * apps with one name and different ports. The URL is what the editor is
 * actually pointed at, and the port in it is the part that differs. The name is
 * for reading; this is for filing.
 *
 * A session with no resolved app URL gets `"app"`, one shared bucket. That is
 * the `--dev` case, where there is exactly one app and no chooser to move
 * between apps with, so a bucket per app would be a distinction with nothing on
 * either side of it.
 *
 * ## Why the project, now, and not the URL
 *
 * The port turned out to be the wrong half to file by. A dev script edited to
 * another port, or a port taken by something else on the next start, moved the
 * app and left its notes under the old address, out of sight; and the next
 * folder served on that old port opened with them pinned over its own page.
 * The project folder is what the notes are about. The server sends it as
 * `config.app.project`, a hash of the real folder (the page is never told the
 * path), and that names the bucket whenever it is present. The URL rule above
 * still decides for a server that does not send one.
 *
 * Copies of one template are two folders, so they are still two projects: the
 * argument against the package name holds. Two apps served from ONE folder
 * (a front end and its agent server) now share notes, which is what "notes
 * belong to the project" means.
 *
 * Notes written before this were filed by URL. `adoptFormerScopes` copies them
 * into the project's bucket once, from the addresses the server names
 * (`config.app.formerUrls`: the app's address now, and old ones no other folder
 * used), and leaves the old copies where they are, so a build that still files
 * by URL keeps finding them.
 */

import { config } from "./config"
import { after } from "./dom"

/**
 * The app half of a storage key. Stable for the life of a session, because
 * `config` is read once from the prologue and the server cannot change its mind
 * mid-page.
 *
 * Punctuation is collapsed rather than encoded: these end up in a key next to a
 * pathname, and `http://127.0.0.1:3000` reads better as `http-127-0-0-1-3000`
 * than as a percent-escape. Two different URLs cannot collapse to one string
 * that matters here — the port survives either way.
 */
export function appScope(): string {
  if (config.app.project) return config.app.project
  return urlScope(config.app.url) ?? "app"
}

function urlScope(url: string | null): string | null {
  if (!url) return null
  return url.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

/**
 * The URL-shaped scopes this project's notes may sit under from before they
 * were filed by project, or none when the bucket is not a project's. Only the
 * addresses the server vouches for: the app's address now, whose notes this
 * page showed before, and the old ones no other folder is recorded on
 * (runtime/editor-ports.mjs `notePortsFor`).
 */
function formerScopes(): string[] {
  if (!config.app.project) return []
  const scopes = config.app.formerUrls.map(urlScope).filter((scope): scope is string => scope !== null)
  return [...new Set(scopes)].filter((scope) => scope !== config.app.project)
}

/** `appScopedKey`, under one of `formerScopes()`. */
export function formerScopedKeys(prefix: string): string[] {
  return formerScopes().map((scope) => `${prefix}${scope}:${window.location.pathname}`)
}

/**
 * A full key for something remembered per app and per page.
 *
 * The pathname stays in it. Two routes of one app are still two sets of notes —
 * that was true before the chooser existed and the chooser does not change it.
 */
export function appScopedKey(prefix: string): string {
  return `${prefix}${appScope()}:${window.location.pathname}`
}

/**
 * Every storage call is wrapped, and none of them may throw.
 *
 * `localStorage` is not a given: it throws outright when a browser blocks
 * storage for an origin, and again when the quota is full. Losing a panel
 * because a note could not be written down would trade a whole feature for its
 * persistence, so a failed write is work that lives until reload and a failed
 * read is an empty list.
 *
 * `readStored`/`writeStored` take a key as given, scoped or not: the chooser
 * stores an unscoped key through them, and the key, not the call, says which.
 */
export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Nothing to do and nothing worth saying: the session still works.
  }
  record(key, value)
}

export function dropScoped(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // Same bargain as writing.
  }
  record(key, null)
}

/*
 * ## The machine copy
 *
 * localStorage belongs to one origin, and the editor no longer has one: each
 * app's editor is on its own port, the same editor answers as `localhost` and
 * as `127.0.0.1`, and the Mac app is a browser profile of its own. The keys
 * above were never about the origin, so every scoped change is also copied to
 * the editor's server (`runtime/app-storage.mjs`), which keeps one store for
 * the machine, and `hydrateScoped` copies it back before the stores first read.
 *
 * localStorage stays the synchronous source every read uses. The server copy is
 * written behind it and read only at boot, so a dead or slow server costs the
 * cross-origin copy and never a read.
 *
 * KNOWN GAP (two origins open at once). Each origin hydrates only at boot and
 * writes a whole key (the notes list) last-write-wins on its stamp. With the
 * Mac app and a browser tab both open, a note added in one is lost when the
 * other, still holding its boot copy, writes the list later. The fix is a
 * re-hydrate on `visibilitychange` or a per-note merge by id; until then this
 * is documented, not handled. `post` also treats any HTTP reply as accepted,
 * so a value the server refuses as too large is resent every boot.
 *
 * Only what is the designer's work is copied: notes and their settings, and
 * the accent color they chose. The
 * running-apps cache is a guess about this moment and
 * is rewritten on every menu open; copying it would be traffic with no reader.
 */
const SYNCED_PREFIXES = [
  "dezzi.annotations.",
  "dezzi.annotation-settings",
  // The accent color (`core/accent.ts`): chosen once on the start screen, worn by every editor.
  "dezzi.appearance",
]

/**
 * When each copied key last changed in THIS origin, so a merge with the server
 * can tell which copy is newer. A key in here that localStorage does not hold
 * was removed, and goes up as a tombstone. Not itself copied: it describes this
 * origin's copy and nothing else.
 */
const META_KEY = "dezzi.storage-meta"
// Removals are remembered so they can win a merge, and dropped oldest first
// past this many, after which a stale copy elsewhere could bring one back.
const MAX_TOMBSTONES = 500
// The server refuses a body over 1 MB. Batches stay well under it.
const MAX_BATCH = 512 * 1024
// The browser refuses a keepalive body over 64 KB outright.
const MAX_KEEPALIVE = 60 * 1024
const FLUSH_DELAY = 250
const RETRY_BASE_MS = 500
const MAX_RETRY_MS = 8_000
const MAX_RETRIES = 6
const HYDRATE_WAIT = 400

interface StorageEntry {
  key: string
  value: string | null
  updatedAt: number
  deleted: boolean
}

export function isSyncedKey(key: string): boolean {
  return SYNCED_PREFIXES.some((prefix) => key.startsWith(prefix))
}

function readMeta(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(META_KEY) ?? "{}")
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const meta: Record<string, number> = {}
    for (const [key, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof at === "number" && Number.isFinite(at) && at > 0) meta[key] = at
    }
    return meta
  } catch {
    return {}
  }
}

function writeMeta(meta: Record<string, number>): void {
  const tombstones = Object.keys(meta)
    .filter((key) => readStored(key) === null)
    .sort((a, b) => meta[a] - meta[b])
  for (const key of tombstones.slice(0, Math.max(0, tombstones.length - MAX_TOMBSTONES))) {
    delete meta[key]
  }
  try {
    window.localStorage.setItem(META_KEY, JSON.stringify(meta))
  } catch {
    // Without it the next merge treats this origin's copies as untracked, which
    // loses to the server rather than overwriting it.
  }
}

// Strictly increasing within a page, so two writes in one millisecond still
// order the way they happened.
let lastStamp = 0
function stamp(): number {
  lastStamp = Math.max(Date.now(), lastStamp + 1)
  return lastStamp
}

export type SyncScheduler =
  | { kind: "idle" }
  | { kind: "debouncing"; timer: ReturnType<typeof setTimeout> }
  | { kind: "flushing" }
  | { kind: "backoff"; attempt: number; timer: ReturnType<typeof setTimeout> }

const pending = new Map<string, StorageEntry>()
let scheduler: SyncScheduler = { kind: "idle" }
let retryAttempt = 0
let flushOnHide = false
let detachHideListeners: (() => void) | null = null
// Whether this page has merged the machine copy of notes yet (`hydrateScoped`).
let machineCopyRead = false

const utf8Encoder = typeof TextEncoder === "function" ? new TextEncoder() : null
const ENVELOPE_BYTES = 14 // `{"entries":[]}`

export function utf8Bytes(text: string): number {
  return utf8Encoder ? utf8Encoder.encode(text).byteLength : text.length * 3
}

function clearSchedulerTimer(): void {
  if (scheduler.kind === "debouncing" || scheduler.kind === "backoff") {
    clearTimeout(scheduler.timer)
    scheduler = { kind: "idle" }
  }
}

function ensureFlushOnHide(): void {
  if (flushOnHide) return
  flushOnHide = true
  // A note written just before the tab closes or hides would otherwise wait
  // for a timer that never fires.
  const onPageHide = () => void flushScoped(true)
  const onVisibility = () => {
    if (document.visibilityState === "hidden" && pending.size > 0) void flushScoped(true)
  }
  window.addEventListener("pagehide", onPageHide)
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility)
  detachHideListeners = () => {
    window.removeEventListener("pagehide", onPageHide)
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility)
  }
}

function enqueue(entry: StorageEntry, resetBackoff: boolean): void {
  pending.set(entry.key, entry)
  if (resetBackoff) {
    retryAttempt = 0
    if (scheduler.kind === "backoff") clearSchedulerTimer()
  }
  ensureFlushOnHide()
  if (scheduler.kind !== "debouncing") {
    if (scheduler.kind === "backoff") clearSchedulerTimer()
    const timer = after(FLUSH_DELAY, () => {
      if (scheduler.kind === "debouncing" && scheduler.timer === timer) scheduler = { kind: "idle" }
      void flushScoped()
    })
    scheduler = { kind: "debouncing", timer }
  }
}

function record(key: string, value: string | null): void {
  if (!isSyncedKey(key)) return
  const meta = readMeta()
  // Always beat any stamp this origin already holds for this key, even when
  // `Date.now()` collides with or lags behind an earlier stamp.
  const updatedAt = Math.max(stamp(), (meta[key] ?? 0) + 1)
  lastStamp = Math.max(lastStamp, updatedAt)
  meta[key] = updatedAt
  writeMeta(meta)
  enqueue({ key, value, updatedAt, deleted: value === null }, true)
}

/** Test seam: drop pending uploads, listeners, hydration state, and retry timers between test cases. */
export function resetScopedForTest(): void {
  pending.clear()
  clearSchedulerTimer()
  scheduler = { kind: "idle" }
  retryAttempt = 0
  machineCopyRead = false
  inflight.clear()
  detachHideListeners?.()
  detachHideListeners = null
  flushOnHide = false
}

// Sends not yet answered, so a flush resolves only once everything recorded
// before it has been answered, including what an earlier flush sent.
const inflight = new Set<Promise<unknown>>()

function requeue(entries: StorageEntry[]): void {
  for (const entry of entries) {
    const queued = pending.get(entry.key)
    if (!queued || queued.updatedAt < entry.updatedAt) pending.set(entry.key, entry)
  }
  if (pending.size === 0 || retryAttempt >= MAX_RETRIES || scheduler.kind === "backoff" || scheduler.kind === "debouncing") {
    return
  }
  const delay = Math.min(MAX_RETRY_MS, RETRY_BASE_MS * 2 ** retryAttempt)
  retryAttempt += 1
  const attempt = retryAttempt
  const timer = after(delay, () => {
    if (scheduler.kind === "backoff" && scheduler.timer === timer) scheduler = { kind: "idle" }
    void flushScoped()
  })
  scheduler = { kind: "backoff", attempt, timer }
}

function post(entries: StorageEntry[]): Promise<unknown> {
  const url = `${config.apiBase}/storage`
  const body = JSON.stringify({ entries })
  const bytes = utf8Bytes(body)
  let sent: Promise<unknown>
  try {
    sent = fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: bytes <= MAX_KEEPALIVE,
    })
      .then((response) => {
        if (response.ok) {
          retryAttempt = 0
          return
        }
        if (response.status >= 500 || response.status === 408 || response.status === 429) {
          requeue(entries)
        }
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.message.startsWith("no route for ")) return
        requeue(entries)
      })
  } catch {
    requeue(entries)
    return Promise.resolve()
  }
  inflight.add(sent)
  void sent.finally(() => {
    inflight.delete(sent)
    if (inflight.size === 0 && scheduler.kind === "flushing") scheduler = { kind: "idle" }
  })
  return sent
}

/**
 * Sends every recorded change now. Transient network or server errors re-queue
 * entries and retry with bounded backoff; if the tab still closes before the
 * retry lands, the next boot's `hydrateScoped` uploads this origin's newer copy.
 */
export function flushScoped(unloading = false): Promise<unknown> {
  clearSchedulerTimer()
  const entries = [...pending.values()]
  pending.clear()
  if (entries.length > 0) scheduler = { kind: "flushing" }
  const sends: Promise<unknown>[] = [...inflight]
  let batch: StorageEntry[] = []
  let size = ENVELOPE_BYTES
  const batchLimit = unloading ? MAX_KEEPALIVE : MAX_BATCH
  for (const entry of entries) {
    const bytes = utf8Bytes(JSON.stringify(entry)) + (batch.length > 0 ? 1 : 0)
    if (batch.length > 0 && size + bytes > batchLimit) {
      sends.push(post(batch))
      batch = []
      size = ENVELOPE_BYTES
    }
    batch.push(entry)
    size += bytes
  }
  if (batch.length > 0) sends.push(post(batch))
  if (inflight.size === 0 && scheduler.kind === "flushing") scheduler = { kind: "idle" }
  return Promise.all(sends)
}

function readServerEntries(raw: unknown): StorageEntry[] {
  const list = (raw as { entries?: unknown } | null)?.entries
  if (!Array.isArray(list)) return []
  return list.filter(
    (entry): entry is StorageEntry =>
      !!entry &&
      typeof entry.key === "string" &&
      isSyncedKey(entry.key) &&
      typeof entry.updatedAt === "number" &&
      Number.isFinite(entry.updatedAt) &&
      (entry.deleted === true || typeof entry.value === "string")
  )
}

/**
 * A copy this origin holds from before changes were tracked, against a newer
 * one on the server: the case of notes written on an old address, opened after
 * notes were already written for the same page somewhere else. Neither is
 * "newer" in any sense the person would agree with, so when both are lists —
 * which notes are — the result keeps both, the old ones first,
 * and drops an entry the server already has by `id` or by content. Anything
 * else goes to the server's copy.
 */
function unionLegacy(local: string, server: string): string | null {
  try {
    const mine: unknown = JSON.parse(local)
    const theirs: unknown = JSON.parse(server)
    if (!Array.isArray(mine) || !Array.isArray(theirs)) return null
    const identity = (item: unknown): string =>
      item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
        ? `id:${(item as { id: string }).id}`
        : `json:${JSON.stringify(item)}`
    const known = new Set(theirs.map(identity))
    const extra = mine.filter((item) => !known.has(identity(item)))
    return extra.length === 0 ? null : JSON.stringify([...extra, ...theirs])
  } catch {
    return null
  }
}

function localSyncedKeys(): string[] {
  const keys: string[] = []
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)
      if (key !== null && isSyncedKey(key)) keys.push(key)
    }
  } catch {
    // A blocked store has nothing to send.
  }
  return keys
}

/**
 * Brings this origin's localStorage level with the machine copy, once, before
 * anything reads it.
 *
 * Newer server entries are written in (a tombstone removes the key), then every
 * copied key the server lacks or holds an older copy of goes up. That second
 * half is also how notes saved on an old origin reach the server: the first
 * boot of this code there finds them untracked and absent from the server.
 *
 * Waits at most `HYDRATE_WAIT` for the server. Past that, or on any failure,
 * the editor boots on this origin's copy alone, which is what it did before.
 */
export async function hydrateScoped(wait = HYDRATE_WAIT): Promise<void> {
  let serverEntries: StorageEntry[]
  const controller = typeof AbortController === "function" ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const response = await Promise.race([
      fetch(`${config.apiBase}/storage`, { signal: controller?.signal, cache: "no-store" }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller?.abort()
          reject(new Error("storage timed out"))
        }, wait)
      }),
    ])
    if (!response.ok) return
    serverEntries = readServerEntries(await response.json())
  } catch {
    return
  } finally {
    if (timer !== null) clearTimeout(timer)
  }

  const meta = readMeta()
  const server = new Map(serverEntries.map((entry) => [entry.key, entry]))
  const upload: StorageEntry[] = []

  for (const key of new Set([...localSyncedKeys(), ...Object.keys(meta).filter(isSyncedKey)])) {
    const local = readStored(key)
    const theirs = server.get(key)
    const at = meta[key]
    if (at === undefined) {
      if (local === null) continue
      if (!theirs) {
        // Untracked and unknown to the server: an old origin's notes on their
        // first trip. Stamped as the oldest possible change, so any edit made
        // anywhere since wins over it.
        meta[key] = 1
        upload.push({ key, value: local, updatedAt: 1, deleted: false })
      } else if (theirs.value !== local) {
        // A tombstone removed notes this origin never showed anyone, so it
        // counts as an empty list here rather than as a removal of these.
        const merged = unionLegacy(local, theirs.deleted ? "[]" : (theirs.value as string))
        if (merged !== null) {
          const updatedAt = stamp()
          setLocal(key, merged)
          meta[key] = updatedAt
          upload.push({ key, value: merged, updatedAt, deleted: false })
        }
      }
      continue
    }
    if (!theirs || theirs.updatedAt < at) {
      upload.push({ key, value: local, updatedAt: at, deleted: local === null })
    }
  }

  for (const entry of serverEntries) {
    lastStamp = Math.max(lastStamp, entry.updatedAt)
    const at = meta[entry.key] ?? 0
    if (entry.updatedAt <= at) continue
    if (entry.deleted) removeLocal(entry.key)
    else setLocal(entry.key, entry.value as string)
    meta[entry.key] = entry.updatedAt
  }

  writeMeta(meta)
  machineCopyRead = true
  for (const entry of upload) pending.set(entry.key, entry)
  if (upload.length > 0) void flushScoped()
}

// The raw writes hydration uses: writing through `writeStored` would record a
// server entry as a fresh change and send it straight back.
function setLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // The session runs on what this origin already had.
  }
}

function removeLocal(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // Same bargain as writing.
  }
}

/**
 * Copies notes filed under this project's old addresses into its bucket, once:
 * only while the bucket has never been written in this origin, nor arrived
 * from the machine copy.
 *
 * The copy is stamped as the oldest possible change, as `hydrateScoped` stamps
 * an old origin's notes on their first trip. A boot whose machine copy did not
 * arrive in time finds the bucket empty here even when another origin filled
 * it; a fresh stamp would then replace that origin's notes everywhere, and
 * this one loses to them instead, on the server now and here on the next boot.
 *
 * A copy, not a move like `adoptUnscoped`: the old keys belong to an address,
 * and an older build, or another browser on that build, still reads them
 * there. They cannot leak into another project, because only this project's
 * former addresses are read.
 *
 * Several old addresses (the app moved more than once) are joined into one
 * list by note `id`, the first copy of a note kept. A value that is not a list
 * is not notes and is skipped.
 *
 * Only after this page read the machine copy (`hydrateScoped` got through).
 * Without it an empty bucket proves nothing: another origin may have filled it
 * on the server, and the first note added here would write the copy over that
 * origin's list with a fresh stamp. The next boot tries again.
 *
 * A bucket is adopted once per origin, for good: the decision is written to
 * `ADOPTED_KEY`, which is never pruned, because the tombstone in the meta that
 * also says "written" is dropped past `MAX_TOMBSTONES`, and a cleared bucket
 * would then fill from the old address again.
 */
export function adoptFormerScopes(formerKeys: string[], key: string): void {
  if (formerKeys.length === 0 || !machineCopyRead) return
  const adopted = readAdopted()
  if (adopted[key] !== undefined) return
  if (readStored(key) !== null || readMeta()[key] !== undefined) {
    writeAdopted({ ...adopted, [key]: 1 })
    return
  }
  const seen = new Set<string>()
  const joined: unknown[] = []
  for (const formerKey of formerKeys) {
    const raw = readStored(formerKey)
    if (raw === null) continue
    let list: unknown
    try {
      list = JSON.parse(raw)
    } catch {
      continue
    }
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const id = item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id : JSON.stringify(item)
      if (seen.has(id)) continue
      seen.add(id)
      joined.push(item)
    }
  }
  if (joined.length === 0) return
  const value = JSON.stringify(joined)
  setLocal(key, value)
  const meta = readMeta()
  meta[key] = 1
  writeMeta(meta)
  enqueue({ key, value, updatedAt: 1, deleted: false }, false)
  writeAdopted({ ...adopted, [key]: 1 })
}

/**
 * The project buckets this origin has adopted old notes into, or found already
 * written (`adoptFormerScopes`). Not a synced key: it describes this origin's
 * localStorage, and another origin learns the same from the machine copy.
 */
const ADOPTED_KEY = "dezzi.adopted"

function readAdopted(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(ADOPTED_KEY) ?? "{}")
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, number>) : {}
  } catch {
    return {}
  }
}

function writeAdopted(adopted: Record<string, number>): void {
  try {
    window.localStorage.setItem(ADOPTED_KEY, JSON.stringify(adopted))
  } catch {
    // Without it the meta's stamp still guards the bucket until it is pruned.
  }
}

/**
 * Moves what an older build wrote under an unscoped key into this app's bucket,
 * once, and only when the bucket is empty.
 *
 * Without it, shipping the scoped key would read to a designer exactly like the
 * data loss this whole file exists to prevent: they reload into the new build
 * and yesterday's notes are gone, because they are filed under a key nothing
 * asks for any more. The guard on emptiness is what stops it running twice and
 * overwriting work done since.
 *
 * It is deliberately a MOVE. Leaving the old copy behind would resurrect it in
 * the next app the designer switched to, which is the cross-contamination the
 * scope was added to stop.
 */
export function adoptUnscoped(legacyKey: string, scopedKey: string): void {
  if (readStored(scopedKey) !== null) return
  const legacy = readStored(legacyKey)
  if (legacy === null) return
  writeStored(scopedKey, legacy)
  dropScoped(legacyKey)
}
