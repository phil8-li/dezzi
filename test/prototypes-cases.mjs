/**
 * The prototype record (runtime/prototypes.mjs): what Dezzi remembers of
 * each app it edited, so the start screen can list one that is not running and
 * a person can archive and restore it.
 *
 * What is worth a case: a use is remembered under the real folder; an archive
 * survives every later freshness write, and only a start (or an editor started
 * after it) restores it; the cap drops the oldest unarchived prototype first;
 * a missing or broken file reads as none and never throws; and two processes
 * writing at once lose at most a `lastUsedAt`, never an archive.
 *
 * Runs under a temporary HOME, so nothing touches the real state folder.
 *
 * Usage: node test/prototypes-cases.mjs
 */

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const REAL_HOME = process.env.HOME
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-prototypes-home-")))
process.env.HOME = HOME
assert.equal(os.homedir(), HOME, "HOME did not move os.homedir(), so this suite would write the real record")

const {
  MAX_PROTOTYPES,
  archiveFilter,
  archivePrototype,
  findPrototype,
  isArchived,
  listPrototypes,
  movePrototypePort,
  prototypeKey,
  prototypesFile,
  rememberPrototype,
  restorePrototype,
  setPrototypeCommands,
} = await import("../runtime/prototypes.mjs")

let passed = 0
let failed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const fresh = () => fs.rmSync(path.join(HOME, ".local"), { recursive: true, force: true })
function folder(name) {
  const dir = path.join(HOME, "projects", name)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

console.log("\nRemembering a prototype")

await check("a use is remembered under the real folder and the app port", () => {
  fresh()
  const dir = folder("ui")
  const link = path.join(HOME, "projects", "ui-link")
  fs.symlinkSync(dir, link)
  const record = rememberPrototype({ projectRoot: link, appPort: 3051, appUrl: "http://localhost:3051/pricing", packageName: "studio", devScript: "dev", usedAt: 1000 })
  assert.equal(record.key, `${dir}|3051`)
  assert.equal(record.key, prototypeKey(link, 3051))
  const [only] = listPrototypes()
  assert.deepEqual(only, {
    key: `${dir}|3051`,
    projectRoot: dir,
    appPort: 3051,
    appUrl: "http://localhost:3051",
    packageName: "studio",
    devScript: "dev",
    commands: { startServer: null, archiveBranch: null, renameApp: null },
    firstSeenAt: 1000,
    lastUsedAt: 1000,
    archivedAt: null,
  })
  // The file is the one the brief names, under the state root.
  assert.equal(prototypesFile(), path.join(HOME, ".local", "state", "dezzi", "prototypes.json"))
  assert.ok(fs.existsSync(prototypesFile()))
})

await check("a later use moves lastUsedAt and keeps the first sighting and the dev script", () => {
  fresh()
  const dir = folder("studio")
  rememberPrototype({ projectRoot: dir, appPort: 3000, devScript: "dev", usedAt: 1000 })
  rememberPrototype({ projectRoot: dir, appPort: 3000, usedAt: 500_000 })
  const record = findPrototype(prototypeKey(dir, 3000))
  assert.equal(record.firstSeenAt, 1000)
  assert.equal(record.lastUsedAt, 500_000)
  assert.equal(record.devScript, "dev", "a start without a script forgot the one it was last started with")
})

await check("a use within a minute of the last is not written again", () => {
  fresh()
  const dir = folder("quiet")
  rememberPrototype({ projectRoot: dir, appPort: 3000, usedAt: 1000 })
  const before = fs.readFileSync(prototypesFile(), "utf8")
  rememberPrototype({ projectRoot: dir, appPort: 3000, usedAt: 30_000 })
  assert.equal(fs.readFileSync(prototypesFile(), "utf8"), before)
})

await check("no folder or no port is not a prototype", () => {
  fresh()
  assert.equal(rememberPrototype({ projectRoot: null, appPort: 3000 }), null)
  assert.equal(rememberPrototype({ projectRoot: folder("x"), appPort: 0 }), null)
  assert.deepEqual(listPrototypes(), [])
})

await check("the list is newest use first", () => {
  fresh()
  rememberPrototype({ projectRoot: folder("old"), appPort: 3000, usedAt: 1000 })
  rememberPrototype({ projectRoot: folder("new"), appPort: 3001, usedAt: 9000 })
  rememberPrototype({ projectRoot: folder("mid"), appPort: 3002, usedAt: 5000 })
  assert.deepEqual(listPrototypes().map((record) => path.basename(record.projectRoot)), ["new", "mid", "old"])
})

console.log("\nArchive and restore")

await check("an archive keeps everything and survives a freshness write", () => {
  fresh()
  const dir = folder("explore")
  const key = rememberPrototype({ projectRoot: dir, appPort: 3052, devScript: "dev", usedAt: 1000 }).key
  const archived = archivePrototype(key, null, { at: 2000 })
  assert.equal(archived.archivedAt, 2000)
  assert.equal(isArchived(key), true)
  // The start screen remembers every editor it sees; that is not a use.
  rememberPrototype({ projectRoot: dir, appPort: 3052, usedAt: 900_000 })
  const after = findPrototype(key)
  assert.equal(after.archivedAt, 2000)
  assert.equal(after.devScript, "dev")
  assert.equal(after.lastUsedAt, 900_000)
})

await check("a start restores an archived prototype", () => {
  fresh()
  const dir = folder("back")
  const key = rememberPrototype({ projectRoot: dir, appPort: 3053, usedAt: 1000 }).key
  archivePrototype(key, null, { at: 2000 })
  rememberPrototype({ projectRoot: dir, appPort: 3053, usedAt: 2500, restore: true })
  assert.equal(isArchived(key), false)
})

await check("an editor running when it was archived keeps it archived; one started after restores it", () => {
  fresh()
  const dir = folder("terminal")
  const key = rememberPrototype({ projectRoot: dir, appPort: 3054, usedAt: 1000 }).key
  archivePrototype(key, null, { at: 5000 })
  rememberPrototype({ projectRoot: dir, appPort: 3054, startedAt: 4000, usedAt: 900_000 })
  assert.equal(isArchived(key), true, "the editor the person archived brought it back")
  rememberPrototype({ projectRoot: dir, appPort: 3054, startedAt: 6000, usedAt: 960_000 })
  assert.equal(isArchived(key), false, "a terminal start after the archive left it archived")
})

await check("restore clears the mark; an unknown key is null for both", () => {
  fresh()
  const dir = folder("restore")
  const key = rememberPrototype({ projectRoot: dir, appPort: 3055, usedAt: 1000 }).key
  archivePrototype(key, null, { at: 2000 })
  const restored = restorePrototype(key, { at: 3000 })
  assert.equal(restored.archivedAt, null)
  assert.equal(restored.lastUsedAt, 3000)
  assert.equal(archivePrototype("/nowhere|1"), null)
  assert.equal(restorePrototype("/nowhere|1"), null)
  assert.equal(isArchived("/nowhere|1"), false)
})

await check("a running app never edited can be archived from what the list knows of it", () => {
  fresh()
  const dir = folder("never-edited")
  const key = prototypeKey(dir, 3056)
  const record = archivePrototype(key, { projectRoot: dir, appPort: 3056, appUrl: "http://127.0.0.1:3056", packageName: "n" }, { at: 7000 })
  assert.equal(record.archivedAt, 7000)
  assert.equal(findPrototype(key).packageName, "n")
  // A description of another app is not this key.
  assert.equal(archivePrototype(prototypeKey(dir, 1), { projectRoot: dir, appPort: 2 }), null)
})

await check("the lists of running editors hide an archived one, unless it started after the archive", () => {
  fresh()
  const dir = folder("filter")
  const key = rememberPrototype({ projectRoot: dir, appPort: 3057, usedAt: 1000 }).key
  archivePrototype(key, null, { at: 5000 })
  const hidden = archiveFilter()
  assert.equal(hidden({ projectRoot: dir, appPort: 3057, startedAt: 4000 }), true)
  assert.equal(hidden({ projectRoot: dir, appPort: 3057, startedAt: 6000 }), false)
  assert.equal(hidden({ projectRoot: dir, appPort: 3057 }), true, "a scanned row has no start time and is hidden")
  assert.equal(hidden({ projectRoot: dir, appPort: 9999 }), false)
  assert.equal(hidden(null), false)
})

await check("movePrototypePort updates the port, preserves history and commands, and removes the stale key", () => {
  fresh()
  const dir = folder("moved")
  const old = rememberPrototype({ projectRoot: dir, appPort: 3052, appUrl: "http://127.0.0.1:3052", packageName: "acc", devScript: "dev", usedAt: 1000 })
  setPrototypeCommands(old.key, { startServer: "pnpm dev", archiveBranch: "git branch -d feat" })
  const moved = movePrototypePort(old.key, { appPort: 3058, appUrl: "http://localhost:3058/sample", usedAt: 5000, must: true })
  assert.equal(moved.key, `${dir}|3058`)
  assert.equal(moved.appPort, 3058)
  assert.equal(moved.appUrl, "http://localhost:3058")
  assert.equal(moved.firstSeenAt, 1000)
  assert.equal(moved.lastUsedAt, 5000)
  assert.equal(moved.devScript, "dev")
  assert.equal(moved.packageName, "acc")
  assert.deepEqual(moved.commands, { startServer: "pnpm dev", archiveBranch: "git branch -d feat", renameApp: null })
  assert.equal(findPrototype(old.key), null, "stale port key stayed in prototypes.json")
  assert.equal(listPrototypes().length, 1)

  // Archived prototypes are never silently moved.
  archivePrototype(moved.key, null, { at: 6000 })
  assert.equal(movePrototypePort(moved.key, { appPort: 3059 }), null)
  assert.equal(findPrototype(moved.key).appPort, 3058)
})

console.log("\nThe file")

await check(`the cap drops the oldest unarchived prototype first, never an archived one`, () => {
  fresh()
  const prototypes = {}
  for (let index = 0; index < MAX_PROTOTYPES; index += 1) {
    const root = `/cap/app-${index}`
    prototypes[`${root}|3000`] = {
      projectRoot: root,
      appPort: 3000,
      appUrl: "http://127.0.0.1:3000",
      firstSeenAt: 10 + index,
      lastUsedAt: 10 + index,
      // The oldest of all is archived.
      archivedAt: index === 0 ? 20 : null,
    }
  }
  fs.mkdirSync(path.dirname(prototypesFile()), { recursive: true })
  fs.writeFileSync(prototypesFile(), JSON.stringify({ version: 1, prototypes }))
  rememberPrototype({ projectRoot: folder("newest"), appPort: 3000, usedAt: 100_000 })
  const keys = new Set(listPrototypes().map((record) => record.key))
  assert.equal(keys.size, MAX_PROTOTYPES)
  assert.ok(keys.has("/cap/app-0|3000"), "the archived prototype was evicted")
  assert.ok(!keys.has("/cap/app-1|3000"), "the oldest unarchived prototype stayed")
  assert.ok(keys.has("/cap/app-2|3000"))
})

await check("a missing file is no prototypes", () => {
  fresh()
  assert.deepEqual(listPrototypes(), [])
  assert.equal(findPrototype("/a|1"), null)
  assert.equal(archiveFilter()({ projectRoot: "/a", appPort: 1 }), false)
})

await check("a broken file reads as none, is copied aside, and the next use writes a good one", () => {
  fresh()
  fs.mkdirSync(path.dirname(prototypesFile()), { recursive: true })
  fs.writeFileSync(prototypesFile(), "{ not json")
  assert.deepEqual(listPrototypes(), [])
  const dir = folder("after-broken")
  assert.ok(rememberPrototype({ projectRoot: dir, appPort: 3000, usedAt: 1 }))
  assert.equal(listPrototypes().length, 1)
  assert.equal(fs.readFileSync(`${prototypesFile()}.broken`, "utf8"), "{ not json")
  // Entries that are not prototypes are dropped on read, not thrown on.
  fs.writeFileSync(prototypesFile(), JSON.stringify({ version: 1, prototypes: { a: { appPort: "x" }, b: null } }))
  assert.deepEqual(listPrototypes(), [])
})

console.log("\nTwo writers")

await check("a freshness write waiting on another writer is skipped; an archive waits and lands", () => {
  fresh()
  const dir = folder("locked")
  const key = rememberPrototype({ projectRoot: dir, appPort: 3060, usedAt: 1000 }).key
  // Another process mid-write: its lock is fresh.
  fs.writeFileSync(`${prototypesFile()}.lock`, "99999")
  assert.equal(rememberPrototype({ projectRoot: dir, appPort: 3060, usedAt: 900_000 }), null)
  assert.equal(findPrototype(key).lastUsedAt, 1000)
  const started = Date.now()
  const archived = archivePrototype(key, null, { at: 5000 })
  assert.ok(Date.now() - started >= 1500, "the archive did not wait for the other writer")
  assert.equal(archived.archivedAt, 5000)
  assert.equal(isArchived(key), true)
  assert.equal(fs.existsSync(`${prototypesFile()}.lock`), false, "the lock was left behind")
})

await check("a lock left by a process that died is taken over at once", () => {
  fresh()
  const dir = folder("stale")
  const key = rememberPrototype({ projectRoot: dir, appPort: 3061, usedAt: 1000 }).key
  fs.writeFileSync(`${prototypesFile()}.lock`, "99999")
  const old = new Date(Date.now() - 60_000)
  fs.utimesSync(`${prototypesFile()}.lock`, old, old)
  const started = Date.now()
  archivePrototype(key, null, { at: 2000 })
  assert.ok(Date.now() - started < 1000)
  assert.equal(isArchived(key), true)
})

await check("another process writing uses all the while loses no archive and no restore", async () => {
  fresh()
  const dir = folder("race")
  const other = folder("race-other")
  const key = rememberPrototype({ projectRoot: dir, appPort: 3062, usedAt: 1 }).key
  const module = new URL("../runtime/prototypes.mjs", import.meta.url).href
  // Each use is a minute past the last, so every one of them writes.
  const script = `
    const { rememberPrototype } = await import(${JSON.stringify(module)})
    const until = Date.now() + 1500
    let at = 100_000
    while (Date.now() < until) {
      at += 61_000
      rememberPrototype({ projectRoot: ${JSON.stringify(dir)}, appPort: 3062, usedAt: at })
      rememberPrototype({ projectRoot: ${JSON.stringify(other)}, appPort: 4000 + (at % 7), usedAt: at })
    }
  `
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env: process.env, stdio: "inherit" })
  const done = new Promise((resolve) => child.on("exit", resolve))
  let expected = null
  const until = Date.now() + 1200
  let flip = 0
  while (Date.now() < until) {
    if (flip++ % 2 === 0) {
      archivePrototype(key, null, { at: Date.now() })
      expected = true
    } else {
      restorePrototype(key)
      expected = false
    }
    assert.equal(isArchived(key), expected, `the ${expected ? "archive" : "restore"} was lost to the other writer`)
    await new Promise((resolve) => setTimeout(resolve, 3))
  }
  archivePrototype(key, null, { at: Date.now() })
  assert.equal(await done, 0)
  assert.equal(isArchived(key), true, "the last archive was lost to the other writer")
  assert.ok(flip > 20, `only ${flip} actions ran`)
})

fs.rmSync(HOME, { recursive: true, force: true })
if (REAL_HOME === undefined) delete process.env.HOME
else process.env.HOME = REAL_HOME

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
