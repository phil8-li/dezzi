/**
 * The editor's notes are kept for the machine, not for one browser origin.
 *
 * localStorage belongs to an origin, and the editor's page has several: each
 * app's editor on its own port, the same editor as `localhost` and as
 * `127.0.0.1`, and the Mac app as a browser profile of its own. Moving the page
 * to another port hid every saved note. So every scoped change is copied to the
 * editor's server (`runtime/app-storage.mjs`, behind `<prefix>/storage`), and
 * the page copies the store back before its first read (`hydrateScoped`).
 *
 * Three layers, each checked where it can fail: the store on disk, the route
 * over a real loopback socket (the guard reads the socket), and the browser
 * half in jsdom with `fetch` pointed at that socket, so two "origins" talk to
 * one real server.
 *
 * Offline and fast: an ephemeral port and a temporary HOME.
 *
 * Usage: node test/app-storage-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { JSDOM } from "jsdom"

import { PACKAGE_DIR } from "./host.mjs"

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-storage-home-")))
process.env.HOME = home

const storage = await import("../runtime/app-storage.mjs")
const { resolveConfig } = await import("../config.mjs")
const { createDezziRoutes } = await import("../server/routes.mjs")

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

function clearStore() {
  fs.rmSync(storage.storageDir(), { recursive: true, force: true })
}

const NOTES = "dezzi.annotations.http-127-0-0-1-3000:/pricing"

// ── The store on disk ──────────────────────────────────────────────────────

console.log("\nThe machine store")

await check("a merged entry is one file under ~/.local/state/dezzi/storage", () => {
  clearStore()
  const result = storage.mergeEntries([{ key: NOTES, value: "[1]", updatedAt: 10 }])
  assert.deepEqual(result, { accepted: 1, rejected: 0 })
  assert.equal(storage.storageDir(), path.join(home, ".local", "state", "dezzi", "storage"))
  const files = fs.readdirSync(storage.storageDir())
  assert.equal(files.length, 1)
  assert.ok(files[0].endsWith(".json"), `left a temporary file: ${files[0]}`)
  assert.deepEqual(storage.readEntries(), [{ key: NOTES, value: "[1]", updatedAt: 10, deleted: false }])
})

await check("the newer write wins, an older or equal one is ignored", () => {
  clearStore()
  storage.mergeEntries([{ key: NOTES, value: "new", updatedAt: 20 }])
  assert.equal(storage.mergeEntries([{ key: NOTES, value: "old", updatedAt: 19 }]).accepted, 0)
  assert.equal(storage.mergeEntries([{ key: NOTES, value: "tie", updatedAt: 20 }]).accepted, 0)
  assert.equal(storage.readEntries()[0].value, "new")
  storage.mergeEntries([{ key: NOTES, value: "newer", updatedAt: 21 }])
  assert.equal(storage.readEntries()[0].value, "newer")
})

await check("a removal is kept as a tombstone that beats an older copy", () => {
  clearStore()
  storage.mergeEntries([{ key: NOTES, value: "x", updatedAt: 5 }])
  storage.mergeEntries([{ key: NOTES, value: "ignored", updatedAt: 6, deleted: true }])
  assert.deepEqual(storage.readEntries(), [{ key: NOTES, value: null, updatedAt: 6, deleted: true }])
  assert.equal(storage.mergeEntries([{ key: NOTES, value: "stale", updatedAt: 4 }]).accepted, 0)
  assert.equal(storage.readEntries()[0].deleted, true)
})

await check("keys outside dezzi., oversized values and bad clocks are refused", () => {
  clearStore()
  const result = storage.mergeEntries([
    { key: "other.notes", value: "x", updatedAt: 1 },
    { key: `dezzi.${"k".repeat(storage.MAX_KEY_LENGTH)}`, value: "x", updatedAt: 1 },
    { key: NOTES, value: "x".repeat(storage.MAX_VALUE_LENGTH + 1), updatedAt: 1 },
    { key: NOTES, value: "x", updatedAt: Number.NaN },
    { key: NOTES, value: "x", updatedAt: 0 },
    { key: NOTES, value: 42, updatedAt: 1 },
    null,
  ])
  assert.deepEqual(result, { accepted: 0, rejected: 7 })
  assert.deepEqual(storage.readEntries(), [])
})

await check("past the size bound the oldest entries are dropped first", () => {
  clearStore()
  const big = "v".repeat(storage.MAX_VALUE_LENGTH - 1024)
  const count = Math.ceil(storage.MAX_TOTAL_BYTES / big.length) + 3
  for (let index = 0; index < count; index += 1) {
    storage.mergeEntries([{ key: `dezzi.annotations.app:/p${index}`, value: big, updatedAt: 100 + index }])
  }
  const kept = storage.readEntries().map((entry) => entry.updatedAt).sort((a, b) => a - b)
  assert.ok(kept.length < count, "nothing was dropped")
  assert.equal(kept.at(-1), 100 + count - 1, "the newest entry was dropped")
  assert.ok(kept[0] > 100, "the oldest entry survived")
  const total = fs
    .readdirSync(storage.storageDir())
    .reduce((sum, name) => sum + fs.statSync(path.join(storage.storageDir(), name)).size, 0)
  assert.ok(total <= storage.MAX_TOTAL_BYTES, `kept ${total} bytes`)
})

/*
 * The page copies each localStorage change here, so a note being typed merges
 * several times a second. Under both caps, a merge reads the one file it
 * compares against and nothing else: the store is counted and sized by `stat`.
 */
await check("a merge under the caps reads only the entry it replaces", () => {
  clearStore()
  for (let index = 0; index < 50; index += 1) {
    storage.mergeEntries([{ key: `dezzi.annotations.app:/q${index}`, value: "x", updatedAt: 100 + index }])
  }
  const read = []
  const realRead = fs.readFileSync
  fs.readFileSync = function countedRead(file, ...rest) {
    read.push(path.basename(String(file)))
    return realRead.call(this, file, ...rest)
  }
  try {
    assert.equal(storage.mergeEntries([{ key: NOTES, value: "typed", updatedAt: 500 }]).accepted, 1)
  } finally {
    fs.readFileSync = realRead
  }
  assert.equal(read.length, 1, `one merge read ${read.length} files`)
  assert.equal(storage.readEntries().length, 51)
})

await check("an unwritable store answers empty and never throws", () => {
  clearStore()
  fs.mkdirSync(path.dirname(storage.storageDir()), { recursive: true })
  fs.writeFileSync(storage.storageDir(), "not a directory")
  try {
    assert.deepEqual(storage.mergeEntries([{ key: NOTES, value: "x", updatedAt: 1 }]), { accepted: 0, rejected: 0 })
    assert.deepEqual(storage.readEntries(), [])
    assert.deepEqual(storage.mergeEntries("nonsense"), { accepted: 0, rejected: 0 })
  } finally {
    fs.rmSync(storage.storageDir(), { force: true })
  }
})

// ── The route ──────────────────────────────────────────────────────────────

console.log("\nThe storage route")

const config = resolveConfig({ ports: { mcp: null } })
const routes = createDezziRoutes(config)
const listener = http.createServer((request, response) => {
  if (routes.handle(request, response)) return
  response.writeHead(404).end()
})
await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve))
const base = `http://127.0.0.1:${listener.address().port}`
const storageUrl = `${base}${config.apiPrefix}/storage`

const postJson = (body, headers = { "content-type": "application/json" }) =>
  fetch(storageUrl, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) })

await check("GET lists entries and POST merges last-write-wins", async () => {
  clearStore()
  let response = await postJson({ entries: [{ key: NOTES, value: "a", updatedAt: 50 }] })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).accepted, 1)
  await postJson({ entries: [{ key: NOTES, value: "older", updatedAt: 40 }] })
  response = await fetch(storageUrl)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    entries: [{ key: NOTES, value: "a", updatedAt: 50, deleted: false }],
  })
})

await check("a POST that is not JSON is refused with 415", async () => {
  const response = await postJson(JSON.stringify({ entries: [] }), { "content-type": "text/plain" })
  assert.equal(response.status, 415)
})

await check("a POST without an entries list is refused with 400", async () => {
  assert.equal((await postJson({ nope: true })).status, 400)
  assert.equal((await postJson("{not json")).status, 400)
})

await check("the route is loopback-only like every other", async () => {
  const response = await fetch(storageUrl, { headers: { origin: "http://evil.example" } })
  assert.equal(response.status, 403)
})

// ── The browser half ───────────────────────────────────────────────────────

console.log("\nThe page")

const { build } = await import("esbuild")
const bundled = await build({
  stdin: {
    contents: `export { writeStored, dropScoped, readStored, flushScoped, hydrateScoped, isSyncedKey } from "./src/core/app-scope"`,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  logLevel: "silent",
})

/** One browser origin. Its own localStorage, as a real one would have. */
function origin(url) {
  return new JSDOM("<!doctype html><html><body></body></html>", { url }).window
}

function use(window) {
  globalThis.window = window
}

const realFetch = globalThis.fetch
let fetchMode = "server"
let requests = []
globalThis.fetch = (input, init = {}) => {
  requests.push({ url: String(input), method: init.method ?? "GET", body: init.body })
  if (fetchMode === "stall") {
    return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
  }
  if (fetchMode === "down") return Promise.reject(new Error("connection refused"))
  if (fetchMode === "500") return Promise.resolve({ ok: false, status: 500, json: async () => ({ ok: false }) })
  // The page's own origin would answer a relative URL; here the one server does.
  const { cache: _cache, ...rest } = init
  return realFetch(`${base}${input}`, rest)
}

const oldOrigin = origin("http://127.0.0.1:3456/pricing")
const newOrigin = origin("http://localhost:3458/pricing")
use(oldOrigin)
const scope = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

const serverValue = (key) => storage.readEntries().find((entry) => entry.key === key) ?? null
const meta = (window) => JSON.parse(window.localStorage.getItem("dezzi.storage-meta") ?? "{}")

await check("a write lands in localStorage at once and on the server after the debounce", async () => {
  clearStore()
  use(newOrigin)
  scope.writeStored(NOTES, "[\"n1\"]")
  assert.equal(newOrigin.localStorage.getItem(NOTES), "[\"n1\"]", "the local write was not synchronous")
  assert.equal(serverValue(NOTES), null, "sent before the debounce")
  await new Promise((resolve) => setTimeout(resolve, 400))
  const entry = serverValue(NOTES)
  assert.equal(entry?.value, "[\"n1\"]")
  assert.equal(entry.updatedAt, meta(newOrigin)[NOTES], "the server and the page disagree on when")
})

await check("the running-apps cache stays in the page", async () => {
  requests = []
  scope.writeStored("dezzi.running-apps", "{}")
  await scope.flushScoped()
  assert.equal(requests.length, 0)
  assert.equal(scope.isSyncedKey("dezzi.running-apps"), false)
  assert.equal(newOrigin.localStorage.getItem("dezzi.running-apps"), "{}")
})

await check("a removal goes to the server as a tombstone", async () => {
  scope.dropScoped(NOTES)
  await scope.flushScoped()
  assert.equal(newOrigin.localStorage.getItem(NOTES), null)
  assert.equal(serverValue(NOTES)?.deleted, true)
  assert.equal(typeof meta(newOrigin)[NOTES], "number", "the removal was not tracked")
})

await check("another origin hydrates notes written elsewhere, and applies removals", async () => {
  clearStore()
  const other = origin("http://localhost:3460/pricing")
  use(newOrigin)
  scope.writeStored(NOTES, "[\"shared\"]")
  await scope.flushScoped()
  use(other)
  await scope.hydrateScoped()
  assert.equal(other.localStorage.getItem(NOTES), "[\"shared\"]")
  use(newOrigin)
  scope.dropScoped(NOTES)
  await scope.flushScoped()
  use(other)
  await scope.hydrateScoped()
  assert.equal(other.localStorage.getItem(NOTES), null, "the removal did not reach the other origin")
})

await check("a newer local copy goes up and a newer server copy comes down", async () => {
  clearStore()
  const key = "dezzi.annotations.app:/a"
  use(newOrigin)
  newOrigin.localStorage.setItem(key, "local")
  newOrigin.localStorage.setItem("dezzi.storage-meta", JSON.stringify({ ...meta(newOrigin), [key]: 500 }))
  storage.mergeEntries([{ key, value: "server", updatedAt: 400 }])
  await scope.hydrateScoped()
  await scope.flushScoped()
  assert.equal(serverValue(key).value, "local")
  storage.mergeEntries([{ key, value: "server-newer", updatedAt: 900 }])
  await scope.hydrateScoped()
  assert.equal(newOrigin.localStorage.getItem(key), "server-newer")
  assert.equal(meta(newOrigin)[key], 900)
})

await check("notes saved on an old origin before this version reach the server and a new origin", async () => {
  clearStore()
  const legacyKey = "dezzi.annotations.http-127-0-0-1-3000:/legacy"
  // Written by an older build: no tracking entry at all.
  oldOrigin.localStorage.setItem(legacyKey, JSON.stringify([{ id: "old-1" }]))
  use(oldOrigin)
  await scope.hydrateScoped()
  await scope.flushScoped()
  assert.equal(serverValue(legacyKey)?.value, JSON.stringify([{ id: "old-1" }]))
  const fresh = origin("http://localhost:3462/legacy")
  use(fresh)
  await scope.hydrateScoped()
  assert.equal(fresh.localStorage.getItem(legacyKey), JSON.stringify([{ id: "old-1" }]))
  // Any later edit outranks the migrated copy.
  scope.writeStored(legacyKey, "[]")
  await scope.flushScoped()
  use(oldOrigin)
  await scope.hydrateScoped()
  assert.equal(oldOrigin.localStorage.getItem(legacyKey), "[]")
})

await check("old-origin notes meeting newer notes for the same page keep both", async () => {
  clearStore()
  const key = "dezzi.annotations.http-127-0-0-1-3000:/both"
  storage.mergeEntries([{ key, value: JSON.stringify([{ id: "new-1" }]), updatedAt: Date.now() }])
  const legacy = origin("http://127.0.0.1:3456/both")
  legacy.localStorage.setItem(key, JSON.stringify([{ id: "old-1" }, { id: "new-1" }]))
  use(legacy)
  await scope.hydrateScoped()
  await scope.flushScoped()
  const expected = JSON.stringify([{ id: "old-1" }, { id: "new-1" }])
  assert.equal(legacy.localStorage.getItem(key), expected)
  assert.equal(serverValue(key).value, expected)
})

await check("a stalled server is given up on after the wait, leaving local storage as it was", async () => {
  use(newOrigin)
  newOrigin.localStorage.setItem("dezzi.annotations.app:/stall", "kept")
  fetchMode = "stall"
  try {
    const started = Date.now()
    await scope.hydrateScoped(150)
    const took = Date.now() - started
    assert.ok(took >= 140 && took < 1000, `waited ${took} ms`)
    assert.equal(newOrigin.localStorage.getItem("dezzi.annotations.app:/stall"), "kept")
  } finally {
    fetchMode = "server"
  }
})

await check("a server that is down costs nothing but the copy", async () => {
  fetchMode = "down"
  try {
    await scope.hydrateScoped()
    scope.writeStored("dezzi.annotations.app:/down", "local")
    await scope.flushScoped()
    assert.equal(newOrigin.localStorage.getItem("dezzi.annotations.app:/down"), "local")
  } finally {
    fetchMode = "server"
  }
})

await check("a failed storage post re-queues and retries on recovery, including a clear to []", async () => {
  clearStore()
  use(newOrigin)
  const key = "dezzi.annotations.app:/retry"
  scope.writeStored(key, '[{"id":"n1"}]')
  await scope.flushScoped()
  assert.equal(serverValue(key)?.value, '[{"id":"n1"}]')

  fetchMode = "500"
  scope.writeStored(key, "[]")
  await scope.flushScoped()
  assert.equal(serverValue(key)?.value, '[{"id":"n1"}]', "the 500 should not have updated the server")
  fetchMode = "server"
  await new Promise((resolve) => setTimeout(resolve, 650))
  assert.equal(serverValue(key)?.value, "[]", "the retried clear did not reach the machine store")
})

await check("a write strictly outranks an existing future or equal stamp on the key", async () => {
  clearStore()
  use(newOrigin)
  const key = "dezzi.annotations.app:/clock"
  const future = Date.now() + 60_000
  storage.mergeEntries([{ key, value: '[{"id":"old"}]', updatedAt: future }])
  await scope.hydrateScoped()
  assert.equal(meta(newOrigin)[key], future)
  scope.writeStored(key, "[]")
  await scope.flushScoped()
  assert.equal(serverValue(key)?.value, "[]", "the clear lost to the server's future stamp")
  assert.ok(serverValue(key).updatedAt > future)
})

await check("the editor hydrates before it creates the context", () => {
  const source = fs.readFileSync(path.join(PACKAGE_DIR, "src", "index.ts"), "utf8")
  const started = source.indexOf("const hydrated = hydrateScoped()")
  const awaited = source.indexOf("await hydrated")
  const created = source.indexOf("const context = createContext(")
  assert.ok(started > 0 && started < source.indexOf("await whenHostHydrated()"), "hydration is not started first")
  assert.ok(awaited > 0 && awaited < created, "the context is created before hydration settles")
})

// ── Notes filed by project folder (roadmap O1) ─────────────────────────────

console.log("\nNotes follow the project, not the app port")

/*
 * Notes were filed under the app's URL, port included, so an app whose dev
 * server moved to another port opened with no notes, and the next folder on
 * the old port opened with the first one's. The server now names the project
 * by a hash of its real folder (`app.project`) and lists the old addresses only
 * that folder used (`app.formerUrls`, from ports.json); the page files by the
 * project and copies the old notes in once, leaving them where they were.
 */
const { browserPrelude, projectId } = await import("../config.mjs")
const { portsFile } = await import("../runtime/editor-ports.mjs")
const folderA = fs.realpathSync(fs.mkdtempSync(path.join(home, "shop-")))
const folderB = fs.realpathSync(fs.mkdtempSync(path.join(home, "docs-")))
fs.mkdirSync(path.dirname(portsFile()), { recursive: true })
// Folder A was given its editor while its app was on 3000. Folder B is new.
fs.writeFileSync(portsFile(), JSON.stringify({ [`${folderA}|3000`]: { proxyPort: 3456, wsPort: 3457 } }))

/** The page's config for `folder` with its app on `appPort`, as the server writes it into the prelude. */
function preludeConfig(folder, appPort) {
  const prelude = browserPrelude(resolveConfig({ ports: { mcp: null } }, { cwd: folder }), { appPort, appName: path.basename(folder) })
  const json = prelude.slice("window.__DEZZI_CONFIG__=".length, prelude.indexOf(";Object.defineProperty") > 0 ? prelude.indexOf(";Object.defineProperty") : prelude.indexOf(";try{"))
  return JSON.parse(json)
}

const storeBundle = await build({
  stdin: {
    contents:
      `export { annotations, editsSessionKey, editsLastKey, readSession } from "./src/annotations/store"\n` +
      `export { hydrateScoped, flushScoped } from "./src/core/app-scope"`,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  logLevel: "silent",
})
let editorCount = 0
/** One editor page: its own origin, its own config, a fresh copy of the bundle (the config is read once at load). */
async function editorPage(url, payload, window = origin(url)) {
  use(window)
  globalThis.__DEZZI_CONFIG__ = { apiBase: config.apiPrefix, ...payload }
  const text = `${storeBundle.outputFiles[0].text}\n// editor ${(editorCount += 1)}`
  const page = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`)
  delete globalThis.__DEZZI_CONFIG__
  return { window, page }
}

const OLD_KEY = "dezzi.annotations.http-127-0-0-1-3000:/pricing"
const oldNote = { id: "n-3000", comment: "Make the price bigger", createdAt: new Date().toISOString(), rect: { x: 10, y: 20, width: 100, height: 40 } }

await check("the server names the project by a hash of its folder, never the path, and lists only that folder's old ports", () => {
  const a = preludeConfig(folderA, 3001)
  const b = preludeConfig(folderB, 3000)
  assert.equal(a.app.project, projectId(folderA))
  assert.match(a.app.project, /^project-[0-9a-f]{16}$/)
  assert.notEqual(a.app.project, b.app.project)
  assert.equal(JSON.stringify(a).includes(folderA), false, "the prelude carries the project folder")
  assert.deepEqual(a.app.formerUrls, ["http://127.0.0.1:3000", "http://127.0.0.1:3001"])
  // Folder B runs on 3000 now: what showed on 3000 yesterday shows for it today.
  assert.deepEqual(b.app.formerUrls, ["http://127.0.0.1:3000"])
  // On another port, 3000 (remembered for folder A) is not folder B's.
  assert.deepEqual(preludeConfig(folderB, 3002).app.formerUrls, ["http://127.0.0.1:3002"])
})

await check("notes made with the app on 3000 show when the same folder serves on 3001, and the 3000 key still holds them", async () => {
  clearStore()
  storage.mergeEntries([{ key: OLD_KEY, value: JSON.stringify([oldNote]), updatedAt: 10 }])
  const { window, page } = await editorPage("http://localhost:3470/pricing", preludeConfig(folderA, 3001))
  await page.hydrateScoped()
  assert.deepEqual(page.annotations().map((note) => note.id), ["n-3000"], "the notes stayed under the old port")
  await page.flushScoped()
  const projectKey = `dezzi.annotations.${projectId(folderA)}:/pricing`
  assert.deepEqual(JSON.parse(serverValue(projectKey)?.value ?? "[]").map((note) => note.id), ["n-3000"], "the copy did not reach the machine store")
  assert.equal(serverValue(OLD_KEY)?.value, JSON.stringify([oldNote]), "the old copy on the server was changed")
  assert.equal(window.localStorage.getItem(OLD_KEY), JSON.stringify([oldNote]), "the old copy in this origin was removed")
  // A later edit anywhere outranks the copy.
  assert.equal(serverValue(projectKey).updatedAt, 1)
})

/*
 * The lead's rule for the copy (runtime/editor-ports.mjs `notePortsFor`): what
 * a person saw yesterday they still see today. The notes of the port the app
 * runs on now are always copied, even on a port several folders used; notes
 * of another remembered port only when no other folder is recorded there.
 */
await check("another folder on a port two folders are remembered on does not inherit its notes", async () => {
  clearStore()
  storage.mergeEntries([{ key: OLD_KEY, value: JSON.stringify([oldNote]), updatedAt: 10 }])
  fs.writeFileSync(portsFile(), JSON.stringify({
    [`${folderA}|3000`]: { proxyPort: 3456, wsPort: 3457 },
    [`${folderB}|3000`]: { proxyPort: 3458, wsPort: 3459 },
  }))
  try {
    const { page } = await editorPage("http://localhost:3472/pricing", preludeConfig(folderB, 3002))
    await page.hydrateScoped()
    assert.deepEqual(page.annotations(), [], "folder B opened with the shared port's notes")
    const { page: pageA } = await editorPage("http://localhost:3473/pricing", preludeConfig(folderA, 3001))
    await pageA.hydrateScoped()
    assert.deepEqual(pageA.annotations(), [], "folder A took a shared port's notes it never showed on this port")
  } finally {
    fs.writeFileSync(portsFile(), JSON.stringify({ [`${folderA}|3000`]: { proxyPort: 3456, wsPort: 3457 } }))
  }
})

await check("on the shared default port 5173, the folder on it now still sees the old notes", async () => {
  clearStore()
  const viteKey = "dezzi.annotations.http-127-0-0-1-5173:/pricing"
  const viteNote = { ...oldNote, id: "n-5173" }
  storage.mergeEntries([{ key: viteKey, value: JSON.stringify([viteNote]), updatedAt: 10 }])
  fs.writeFileSync(portsFile(), JSON.stringify({
    [`${folderA}|5173`]: { proxyPort: 3456, wsPort: 3457 },
    [`${folderB}|5173`]: { proxyPort: 3458, wsPort: 3459 },
  }))
  try {
    const { page } = await editorPage("http://localhost:3480/pricing", preludeConfig(folderB, 5173))
    await page.hydrateScoped()
    assert.deepEqual(page.annotations().map((note) => note.id), ["n-5173"], "the notes on the port it runs on vanished")
  } finally {
    fs.writeFileSync(portsFile(), JSON.stringify({ [`${folderA}|3000`]: { proxyPort: 3456, wsPort: 3457 } }))
  }
})

await check("a boot that could not read the machine copy copies nothing, and the next boot does", async () => {
  clearStore()
  storage.mergeEntries([{ key: OLD_KEY, value: JSON.stringify([oldNote]), updatedAt: 10 }])
  const window = origin("http://localhost:3482/pricing")
  window.localStorage.setItem(OLD_KEY, JSON.stringify([oldNote]))
  fetchMode = "down"
  try {
    const { page } = await editorPage("http://localhost:3482/pricing", preludeConfig(folderA, 3001), window)
    await page.hydrateScoped()
    assert.deepEqual(page.annotations(), [], "the copy ran while another origin's list could be on the server")
  } finally {
    fetchMode = "server"
  }
  const projectKey = `dezzi.annotations.${projectId(folderA)}:/pricing`
  assert.equal(window.localStorage.getItem(projectKey), null)
  const { page } = await editorPage("http://localhost:3482/pricing", preludeConfig(folderA, 3001), window)
  await page.hydrateScoped()
  assert.deepEqual(page.annotations().map((note) => note.id), ["n-3000"], "the next boot did not copy")
})

await check("a bucket the person cleared stays cleared after its tombstone is pruned", async () => {
  clearStore()
  storage.mergeEntries([{ key: OLD_KEY, value: JSON.stringify([oldNote]), updatedAt: 10 }])
  const window = origin("http://localhost:3484/pricing")
  const projectKey = `dezzi.annotations.${projectId(folderA)}:/pricing`
  const first = await editorPage("http://localhost:3484/pricing", preludeConfig(folderA, 3001), window)
  await first.page.hydrateScoped()
  assert.deepEqual(first.page.annotations().map((note) => note.id), ["n-3000"])
  await first.page.flushScoped()
  // Cleared, and the tombstone later pruned: neither the key nor its stamp is left here or on the server.
  window.localStorage.removeItem(projectKey)
  const meta = JSON.parse(window.localStorage.getItem("dezzi.storage-meta") ?? "{}")
  delete meta[projectKey]
  window.localStorage.setItem("dezzi.storage-meta", JSON.stringify(meta))
  clearStore()
  storage.mergeEntries([{ key: OLD_KEY, value: JSON.stringify([oldNote]), updatedAt: 10 }])
  const again = await editorPage("http://localhost:3484/pricing", preludeConfig(folderA, 3001), window)
  await again.page.hydrateScoped()
  assert.deepEqual(again.page.annotations(), [], "the old port's notes came back into a cleared bucket")
})

await check("a project bucket already written is never filled from the old port again", async () => {
  clearStore()
  const projectKey = `dezzi.annotations.${projectId(folderA)}:/pricing`
  storage.mergeEntries([
    { key: OLD_KEY, value: JSON.stringify([oldNote]), updatedAt: 10 },
    { key: projectKey, value: "[]", updatedAt: 20 },
  ])
  const { page } = await editorPage("http://localhost:3474/pricing", preludeConfig(folderA, 3001))
  await page.hydrateScoped()
  assert.deepEqual(page.annotations(), [], "notes the person cleared came back")
})

await check("a reload just after the switch still finds the journal's tab copy filed under the old address", async () => {
  clearStore()
  const payload = preludeConfig(folderA, 3001)
  const window = origin("http://localhost:3476/pricing")
  const oldEdits = "dezzi.edits.http-127-0-0-1-3001:/pricing"
  window.sessionStorage.setItem(oldEdits, "{\"v\":1,\"edits\":[]}")
  window.sessionStorage.setItem("dezzi.edits.last", oldEdits)
  use(window)
  globalThis.__DEZZI_CONFIG__ = { apiBase: config.apiPrefix, ...payload }
  const text = `${storeBundle.outputFiles[0].text}\n// editor ${(editorCount += 1)}`
  const page = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`)
  delete globalThis.__DEZZI_CONFIG__
  const key = page.editsSessionKey()
  assert.equal(key, `dezzi.edits.${projectId(folderA)}:/pricing`)
  assert.equal(page.readSession(key), "{\"v\":1,\"edits\":[]}")
  assert.equal(page.readSession(page.editsLastKey()), key, "the reload would read as a navigation")
  assert.equal(page.readSession(oldEdits), "{\"v\":1,\"edits\":[]}", "the old copy was removed")
})

await check("a server that sends no project files by the app URL as before", async () => {
  clearStore()
  const { page } = await editorPage("http://localhost:3478/pricing", { app: { url: "http://127.0.0.1:3000", name: "shop" } })
  storage.mergeEntries([{ key: OLD_KEY, value: JSON.stringify([oldNote]), updatedAt: 10 }])
  await page.hydrateScoped()
  assert.deepEqual(page.annotations().map((note) => note.id), ["n-3000"])
})

globalThis.fetch = realFetch
await new Promise((resolve) => listener.close(resolve))
fs.rmSync(home, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
