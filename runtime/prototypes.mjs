/**
 * The prototypes this machine has edited: one record per app, kept after its
 * dev server stops, so a list can show it again and a person can put it away.
 *
 * Every other list in Dezzi is rebuilt from what answers right now (a
 * port scan, the pid-swept editor registry), so a prototype whose dev server
 * was not running could not be opened without a terminal, and an old
 * exploration could not be put away: it showed in every list for as long as
 * its server ran. This file is the one memory of a prototype that outlives
 * its processes.
 *
 * A prototype is a project folder and an app port, keyed `<real folder>|<port>`,
 * the spelling `runtime/editor-ports.mjs` keys its port pairs with. Per
 * prototype: `projectRoot` (the real folder), `appPort`, `appUrl`,
 * `packageName`, `devScript` (the script Dezzi last started it with, when
 * it started one), `firstSeenAt`, `lastUsedAt`, and `archivedAt` (a time, or
 * null). Archiving keeps everything; it only takes the prototype out of the
 * lists, and using it again (a start from any surface) restores it.
 *
 * One file, `prototypes.json` under the state root, read per call and written
 * whole with `writeFileAtomic`. A missing or broken file reads as no
 * prototypes, and a broken one is copied aside before it is replaced.
 *
 * TWO WRITERS. Usually one process writes, but the desk's start screen and a
 * terminal `dezzi` can both be up. A read-modify-write that loses the
 * other process's write is fine when what it loses is freshness (a
 * `lastUsedAt`), and never fine when it loses an archive or a restore, which
 * the person did on purpose. So every write holds a lock file beside the
 * record for the few milliseconds of its read, change and rename. A freshness
 * write that cannot get the lock is skipped, because the next use writes it
 * again; an archive or a restore waits for the lock, and takes over one left
 * by a process that died holding it.
 *
 * Never throws for a file problem. A record that cannot be written costs the
 * memory, never a launch or a list.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { realRoot, stateRoot, writeFileAtomic } from "./state-dir.mjs"

/** Far past one person's prototypes; the oldest unarchived one goes first. */
export const MAX_PROTOTYPES = 500
/*
 * A remembered use within this long of the last one is not written again: the
 * start screen remembers every editor it sees on every list it answers, and a
 * write per chooser open would be churn for a time nobody reads to the second.
 */
const FRESH_MS = 60_000
/* A lock older than this was left by a process that died holding it. */
const STALE_LOCK_MS = 5_000
/* How long an archive or a restore waits for another writer. */
const LOCK_WAIT_MS = 2_000
/* How long a freshness write waits before it gives up its turn. */
const FRESHNESS_WAIT_MS = 50

export function prototypesFile() {
  return path.join(stateRoot(), "prototypes.json")
}

const lockFile = () => `${prototypesFile()}.lock`

function validPort(port) {
  return Number.isInteger(port) && port > 0 && port < 65536
}

/** The key of one prototype: the real folder and the app port. */
export function prototypeKey(projectRoot, appPort) {
  return `${realRoot(projectRoot)}|${appPort}`
}

const finite = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null)
const text = (value) => (typeof value === "string" && value.length > 0 ? value : null)
const MAX_COMMAND_CHARS = 500
export const COMMAND_KEYS = Object.freeze(["startServer", "archiveBranch", "renameApp"])

export function normalizeCommands(raw) {
  const out = { startServer: null, archiveBranch: null, renameApp: null }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out
  for (const field of COMMAND_KEYS) {
    if (typeof raw[field] !== "string") continue
    const trimmed = raw[field].replace(/\0/g, "").trim().slice(0, MAX_COMMAND_CHARS)
    out[field] = trimmed || null
  }
  return out
}

function hasAnyCommand(commands) {
  return COMMAND_KEYS.some((field) => Boolean(commands?.[field]))
}

function originOf(url) {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

function normalize(key, raw) {
  if (!raw || typeof raw !== "object") return null
  const projectRoot = text(raw.projectRoot)
  const appPort = raw.appPort
  if (!projectRoot || !validPort(appPort)) return null
  const lastUsedAt = finite(raw.lastUsedAt) ?? finite(raw.firstSeenAt) ?? 0
  return {
    key,
    projectRoot,
    appPort,
    appUrl: text(raw.appUrl) ?? `http://127.0.0.1:${appPort}`,
    packageName: text(raw.packageName),
    devScript: text(raw.devScript),
    commands: normalizeCommands(raw.commands),
    firstSeenAt: finite(raw.firstSeenAt) ?? lastUsedAt,
    lastUsedAt,
    archivedAt: finite(raw.archivedAt),
  }
}

// mtime+size+ino cache for readAll(); invalidated on any disk change or local write.
let readCache = null

function readAllUncached(file) {
  let source
  try {
    source = fs.readFileSync(file, "utf8")
  } catch {
    return { records: new Map(), broken: false }
  }
  try {
    const parsed = JSON.parse(source)
    const table = parsed && typeof parsed === "object" && parsed.prototypes && typeof parsed.prototypes === "object"
      ? parsed.prototypes
      : null
    if (!table || Array.isArray(table)) return { records: new Map(), broken: true }
    const records = new Map()
    for (const [key, raw] of Object.entries(table)) {
      const record = normalize(key, raw)
      if (record) records.set(key, record)
    }
    return { records, broken: false }
  } catch {
    return { records: new Map(), broken: true }
  }
}

/** `{ records: Map<key, record>, sorted, broken }`. Never throws. */
function readAll() {
  const file = prototypesFile()
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    readCache = null
    return { records: new Map(), sorted: [], broken: false }
  }
  const stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`
  if (readCache && readCache.file === file && readCache.stamp === stamp) return readCache
  const { records, broken } = readAllUncached(file)
  const sorted = [...records.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt)
  readCache = { file, stamp, records, sorted, broken }
  return readCache
}

function serialize(records) {
  const prototypes = {}
  for (const record of records.values()) {
    const { key, commands, ...rest } = record
    const cleanCommands = normalizeCommands(commands)
    prototypes[key] = hasAnyCommand(cleanCommands) ? { ...rest, commands: cleanCommands } : rest
  }
  return `${JSON.stringify({ version: 1, prototypes }, null, 2)}\n`
}

/** Drops the oldest unarchived prototypes past the cap, then the oldest archived. */
function capped(records) {
  if (records.size <= MAX_PROTOTYPES) return records
  const all = [...records.values()]
  const unarchived = all.filter((record) => record.archivedAt === null).sort((a, b) => a.lastUsedAt - b.lastUsedAt)
  const archived = all.filter((record) => record.archivedAt !== null).sort((a, b) => a.archivedAt - b.archivedAt)
  for (const record of [...unarchived, ...archived]) {
    if (records.size <= MAX_PROTOTYPES) break
    records.delete(record.key)
  }
  return records
}

// A synchronous pause: the lock is held for milliseconds, and every caller of
// this module is synchronous by design (like the other stores in runtime/).
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function readLockPayload() {
  try {
    const raw = fs.readFileSync(lockFile(), "utf8").trim()
    if (!raw) return null
    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === "object" ? parsed : null
    }
    const pid = Number(raw)
    return Number.isInteger(pid) && pid > 0 ? { pid, nonce: null } : null
  } catch {
    return null
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

function tryLock(nonce) {
  try {
    fs.mkdirSync(path.dirname(lockFile()), { recursive: true, mode: 0o700 })
    const fd = fs.openSync(lockFile(), "wx", 0o600)
    try {
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, nonce }))
    } finally {
      fs.closeSync(fd)
    }
    return true
  } catch (error) {
    if (error?.code !== "EEXIST") return false
    try {
      const age = Date.now() - fs.statSync(lockFile()).mtimeMs
      if (age > STALE_LOCK_MS) {
        const held = readLockPayload()
        if (!held || held.nonce !== nonce) fs.rmSync(lockFile(), { force: true })
      }
    } catch {
      /* gone meanwhile: the next try takes it */
    }
    return false
  }
}

function unlock(nonce) {
  try {
    const held = readLockPayload()
    if (!held || held.nonce !== nonce) return
    fs.rmSync(lockFile(), { force: true })
  } catch {
    /* a lock that cannot be removed goes stale and is taken over */
  }
}

/*
 * Runs `change(records)` under the lock and writes what it returns, or nothing
 * when it returns null. `must` is an archive or a restore: it waits longer,
 * and takes over a lock left by a dead process after waiting, but never writes
 * unlocked and never deletes another live holder's lock.
 */
function update(change, { must = false } = {}) {
  const nonce = crypto.randomBytes(12).toString("hex")
  const deadline = Date.now() + (must ? LOCK_WAIT_MS : FRESHNESS_WAIT_MS)
  let locked = tryLock(nonce)
  while (!locked && Date.now() < deadline) {
    pause(5)
    locked = tryLock(nonce)
  }
  if (!locked && !must) return null
  if (!locked) {
    // Only take over if the lock holder is dead or stale; never steal from a live writer.
    const takeoverDeadline = Date.now() + STALE_LOCK_MS
    while (!locked && Date.now() < takeoverDeadline) {
      const held = readLockPayload()
      let stale = false
      try {
        stale = Date.now() - fs.statSync(lockFile()).mtimeMs > STALE_LOCK_MS
      } catch {
        stale = true
      }
      if (!held || !isPidAlive(held.pid) || stale) {
        try {
          if (!held || held.nonce !== nonce) fs.rmSync(lockFile(), { force: true })
        } catch {
          /* raced */
        }
        locked = tryLock(nonce)
        if (locked) break
      }
      pause(5)
      locked = tryLock(nonce)
    }
  }
  if (!locked) return null
  try {
    const file = prototypesFile()
    const { records, broken } = readAllUncached(file)
    const result = change(records)
    if (result === null || result === undefined) return null
    try {
      if (broken) fs.copyFileSync(file, `${file}.broken`)
      writeFileAtomic(file, serialize(capped(records)))
      readCache = null
    } catch {
      // A record that cannot be written costs the memory, not the caller.
    }
    return result
  } finally {
    unlock(nonce)
  }
}

/** Every remembered prototype, newest use first. */
export function listPrototypes() {
  return [...readAll().sorted]
}

/** One prototype by key, or null. */
export function findPrototype(key) {
  return typeof key === "string" ? readAll().records.get(key) ?? null : null
}

/**
 * Remembers one use of a prototype and returns its record, or null for one
 * that cannot be a prototype (no folder, no port) or a write that was skipped.
 *
 * `restore: true` is a start: using an archived prototype takes it out of the
 * archive. `startedAt` is an editor seen in the registry: it restores only an
 * editor started after the archive, so the one the person archived while it
 * ran stays archived, and one started again from a terminal comes back.
 */
export function rememberPrototype({
  projectRoot,
  appPort,
  appUrl = null,
  packageName = null,
  devScript = null,
  usedAt = Date.now(),
  restore = false,
  startedAt = null,
} = {}) {
  if (!text(projectRoot) || !validPort(appPort)) return null
  const key = prototypeKey(projectRoot, appPort)
  const before = findPrototype(key)
  const restores = (record) =>
    record?.archivedAt !== null && record?.archivedAt !== undefined &&
    (restore || (finite(startedAt) !== null && startedAt > record.archivedAt))
  // Nothing worth a write: known, fresh, nothing new to say, nothing to restore.
  if (
    before &&
    usedAt - before.lastUsedAt < FRESH_MS &&
    !restores(before) &&
    (!devScript || devScript === before.devScript) &&
    (!packageName || packageName === before.packageName)
  ) {
    return before
  }
  const must = before !== null && restores(before)
  return update((records) => {
    const known = records.get(key)
    const record = known
      ? { ...known }
      : {
          key,
          projectRoot: realRoot(projectRoot),
          appPort,
          appUrl: `http://127.0.0.1:${appPort}`,
          packageName: null,
          devScript: null,
          commands: normalizeCommands(null),
          firstSeenAt: usedAt,
          lastUsedAt: usedAt,
          archivedAt: null,
        }
    if (originOf(appUrl)) record.appUrl = originOf(appUrl)
    if (text(packageName)) record.packageName = packageName
    if (text(devScript)) record.devScript = devScript
    record.lastUsedAt = Math.max(record.lastUsedAt, usedAt)
    if (restores(record)) record.archivedAt = null
    // Re-inserted, so the file's order is last use, as ports.json's is.
    records.delete(key)
    records.set(key, record)
    return record
  }, { must })
}

/**
 * Archives one prototype and returns its record, or null for an unknown key.
 * `known` describes a prototype not remembered yet (a running app the person
 * archives before ever editing it), and is remembered archived.
 */
export function archivePrototype(key, known = null, { at = Date.now() } = {}) {
  return update((records) => {
    let record = records.get(key)
    if (!record && known && text(known.projectRoot) && validPort(known.appPort)) {
      if (prototypeKey(known.projectRoot, known.appPort) !== key) return null
      record = {
        key,
        projectRoot: realRoot(known.projectRoot),
        appPort: known.appPort,
        appUrl: originOf(known.appUrl) ?? `http://127.0.0.1:${known.appPort}`,
        packageName: text(known.packageName),
        devScript: null,
        commands: normalizeCommands(null),
        firstSeenAt: at,
        lastUsedAt: at,
        archivedAt: null,
      }
    }
    if (!record) return null
    const archived = { ...record, archivedAt: record.archivedAt ?? at }
    records.set(key, archived)
    return archived
  }, { must: true })
}

/**
 * Updates per-prototype harness commands (`startServer`, `archiveBranch`,
 * `renameApp`). Only fields present in `patch` are replaced; passing `""` or
 * `null` clears that command. Returns the updated record, or null for an
 * unknown key.
 */
export function setPrototypeCommands(key, patch, known = null, { at = Date.now() } = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return null
  return update((records) => {
    let record = records.get(key)
    if (!record && known && text(known.projectRoot) && validPort(known.appPort)) {
      if (prototypeKey(known.projectRoot, known.appPort) !== key) return null
      record = {
        key,
        projectRoot: realRoot(known.projectRoot),
        appPort: known.appPort,
        appUrl: originOf(known.appUrl) ?? `http://127.0.0.1:${known.appPort}`,
        packageName: text(known.packageName),
        devScript: null,
        commands: normalizeCommands(null),
        firstSeenAt: at,
        lastUsedAt: at,
        archivedAt: null,
      }
    }
    if (!record) return null
    const merged = { ...normalizeCommands(record.commands) }
    for (const field of COMMAND_KEYS) {
      if (!Object.hasOwn(patch, field)) continue
      if (patch[field] === null || patch[field] === "") merged[field] = null
      else if (typeof patch[field] === "string") {
        const clean = patch[field].replace(/\0/g, "").trim().slice(0, MAX_COMMAND_CHARS)
        merged[field] = clean || null
      }
    }
    const updated = { ...record, commands: merged }
    records.set(key, updated)
    return updated
  }, { must: true })
}

/** Takes one prototype out of the archive and returns its record, or null for an unknown key. */
export function restorePrototype(key, { at = Date.now() } = {}) {
  return update((records) => {
    const record = records.get(key)
    if (!record) return null
    const restored = { ...record, archivedAt: null, lastUsedAt: Math.max(record.lastUsedAt, at) }
    records.delete(key)
    records.set(key, restored)
    return restored
  }, { must: true })
}

/**
 * Updates an unarchived prototype's port when its project folder moves to
 * `appPort`, preserving its history (`firstSeenAt`), `devScript`, and saved
 * `commands` while removing the stale `oldKey` entry. Returns the updated
 * record, or null when `oldKey` is missing/archived or `appPort` is invalid.
 */
export function movePrototypePort(
  oldKey,
  { appPort, appUrl = null, packageName = null, devScript = null, usedAt = null, must = false } = {}
) {
  if (!text(oldKey) || !validPort(appPort)) return null
  const before = findPrototype(oldKey)
  if (!before || before.archivedAt !== null) return null
  const nextKey = prototypeKey(before.projectRoot, appPort)
  if (nextKey === oldKey) return before
  return update((records) => {
    const old = records.get(oldKey)
    if (!old || old.archivedAt !== null) return null
    const targetKey = prototypeKey(old.projectRoot, appPort)
    if (targetKey === oldKey) return old
    const existing = records.get(targetKey)
    if (existing && existing.archivedAt !== null) return null
    const oldCmds = normalizeCommands(old.commands)
    const existingCmds = normalizeCommands(existing?.commands)
    const mergedCmds = {}
    for (const field of COMMAND_KEYS) mergedCmds[field] = existingCmds[field] ?? oldCmds[field] ?? null
    const stamp = finite(usedAt) ?? 0
    const moved = {
      key: targetKey,
      projectRoot: old.projectRoot,
      appPort,
      appUrl: originOf(appUrl) ?? existing?.appUrl ?? `http://127.0.0.1:${appPort}`,
      packageName: text(packageName) ?? existing?.packageName ?? old.packageName,
      devScript: text(devScript) ?? existing?.devScript ?? old.devScript,
      commands: mergedCmds,
      firstSeenAt: existing ? Math.min(old.firstSeenAt, existing.firstSeenAt) : old.firstSeenAt,
      lastUsedAt: Math.max(old.lastUsedAt, existing?.lastUsedAt ?? 0, stamp),
      archivedAt: null,
    }
    records.delete(oldKey)
    records.delete(targetKey)
    records.set(targetKey, moved)
    return moved
  }, { must })
}

/** Whether a prototype is archived. False for one never remembered. */
export function isArchived(key) {
  return findPrototype(key)?.archivedAt != null
}

/**
 * A reader for the lists that show running editors (the editor's app menu, the
 * agent panel): whether a registry entry is an archived prototype. An editor
 * started after the archive is a use, so it is shown, even before anything
 * has written the restore down. Reads the file once per call of the returned
 * function's maker, so one list costs one read.
 */
export function archiveFilter() {
  const records = readAll().records
  return (entry) => {
    if (!entry || !text(entry.projectRoot) || !validPort(entry.appPort)) return false
    const record = records.get(prototypeKey(entry.projectRoot, entry.appPort))
    if (!record || record.archivedAt === null) return false
    const startedAt = finite(entry.startedAt)
    return startedAt === null || startedAt <= record.archivedAt
  }
}
