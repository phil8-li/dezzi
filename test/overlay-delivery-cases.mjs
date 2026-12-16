/**
 * Cases for serving the split overlay and chrome bundles:
 *
 *   - `OVERLAY_PATH` (`/__react-rewrite/overlay.js`): tiny blocking script
 *     carrying prelude + versioned URLs + patched vendor overlay + early-boot.
 *   - `CHROME_PATH` (`/__dezzi/chrome.js`): deferred editor chrome bundle plus
 *     configured companions inside `guardBoardFrames`.
 *   - `TOASTER_PATH` (`/__dezzi/toaster.js`): lazy React/Sonner toaster half.
 *   - `CHUNK_PREFIX` (`/__dezzi/chunks/<name>.js`): versioned lazy ESM chunks.
 *
 * Over real sockets with `http.get`, because `fetch` decodes transparently and
 * would hide the very bytes being measured.
 *
 * Usage: node test/overlay-delivery-cases.mjs
 */

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"

import { browserPrelude, resolveConfig } from "../config.mjs"
import { guardBoardFrames } from "../runtime/board-frame.mjs"
import {
  CHROME_PATH,
  CHUNK_PREFIX,
  createOverlayResponder,
  OVERLAY_PATH,
  readChromeBundle,
  readCompanionBundles,
  readEarlyBootBundle,
  TOASTER_PATH,
} from "../runtime/overlay-responder.mjs"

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

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-overlay-")))
process.once("exit", () => fs.rmSync(dir, { recursive: true, force: true }))

const script = path.join(dir, "toolbar", "toolbar.js")
fs.mkdirSync(path.dirname(script), { recursive: true })
fs.writeFileSync(script, "window.toolbar = 1", "utf8")
const manifest = path.join(dir, "toolbar", "companion.json")
fs.writeFileSync(manifest, JSON.stringify({ name: "toolbar", script: "./toolbar.js" }), "utf8")

const config = resolveConfig({ companions: [manifest] }, { cwd: dir })
const runtime = { appPort: 5173, proxyPort: 3456, wsPort: 3457 }
const patchedOverlay = "var ReactRewrite = 1"
const overlay = createOverlayResponder({ config, runtime, patchedOverlay })

const server = http.createServer((req, res) => {
  if (overlay.respond(req, res)) return
  res.writeHead(404)
  res.end()
})
const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))

/** One raw request: status, headers, and the undecoded body bytes. */
function get(headers = {}, method = "GET", url = OVERLAY_PATH) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: url, method, headers }, (res) => {
      const chunks = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on("error", reject)
    req.end()
  })
}

const TOASTER = new URL("../dist/toaster.js", import.meta.url)
const CHUNKS_DIR = new URL("../dist/chunks/", import.meta.url)
const toasterUrl = () => {
  const stat = fs.statSync(TOASTER)
  return `${TOASTER_PATH}?v=${createHash("sha1").update(`${stat.mtimeMs}:${stat.size}`).digest("base64url")}`
}
const expectedChunkMap = () => {
  const map = { chrome: overlay.versionedChromePath() }
  if (!fs.existsSync(CHUNKS_DIR)) return map
  const files = fs
    .readdirSync(CHUNKS_DIR)
    .filter((name) => /^[a-z0-9_-]+\.js$/i.test(name))
    .sort()
  for (const name of files) {
    const stat = fs.statSync(new URL(name, CHUNKS_DIR))
    const key = name.replace(/\.js$/i, "").replace(/-([a-z0-9])/gi, (_, ch) => ch.toUpperCase())
    map[key] = `${CHUNK_PREFIX}${name}?v=${createHash("sha1").update(`${stat.mtimeMs}:${stat.size}`).digest("base64url")}`
  }
  return map
}

const expectedOverlay = () => {
  const early = readEarlyBootBundle()
  const tail = early ? `\n;\n${early}` : ""
  return guardBoardFrames(
    `${browserPrelude(config, runtime)}\nwindow.__DEZZI_TOASTER__=${JSON.stringify(toasterUrl())};\n` +
      `window.__DEZZI_CHUNKS__=${JSON.stringify(expectedChunkMap())};\n` +
      `${patchedOverlay}${tail}`
  )
}

const expectedChrome = () =>
  guardBoardFrames(`${readChromeBundle()}\n;\n${readCompanionBundles(config)}`)

console.log("\nOverlay delivery")

await check("the blocking overlay body is prelude + urls + vendor + early-boot, with a validator", async () => {
  const response = await get({ "accept-encoding": "identity" })
  assert.equal(response.status, 200)
  assert.equal(response.body.toString("utf8"), expectedOverlay())
  assert.equal(response.headers["content-type"], "application/javascript")
  assert.equal(response.headers["cache-control"], "no-cache")
  assert.equal(response.headers.vary, "Accept-Encoding")
  assert.match(response.headers.etag, /^"[^"]+"$/)
  assert.equal(response.headers["content-encoding"], undefined)
  assert.equal(Number(response.headers["content-length"]), response.body.length)
})

await check("the deferred chrome bundle carries dezzi.js + companions inside guardBoardFrames", async () => {
  const response = await get({ "accept-encoding": "identity" }, "GET", CHROME_PATH)
  assert.equal(response.status, 200)
  assert.equal(response.body.toString("utf8"), expectedChrome())
  assert.equal(response.headers["content-type"], "application/javascript")
  assert.equal(response.headers["cache-control"], "no-cache")
  assert.equal(response.headers.vary, "Accept-Encoding")
  assert.match(response.headers.etag, /^"[^"]+"$/)
  assert.equal(Number(response.headers["content-length"]), response.body.length)
})

await check("a repeat load with the ETag is a 304 with no body", async () => {
  const { headers } = await get()
  const again = await get({ "if-none-match": headers.etag, "accept-encoding": "br, gzip" })
  assert.equal(again.status, 304)
  assert.equal(again.body.length, 0)
  assert.equal(again.headers.etag, headers.etag)
})

await check("br is preferred, its length is the wire length, and it decodes to the body", async () => {
  const response = await get({ "accept-encoding": "gzip, deflate, br" })
  assert.equal(response.headers["content-encoding"], "br")
  assert.equal(Number(response.headers["content-length"]), response.body.length)
  assert.equal(zlib.brotliDecompressSync(response.body).toString("utf8"), expectedOverlay())

  const chromeRes = await get({ "accept-encoding": "gzip, deflate, br" }, "GET", CHROME_PATH)
  assert.equal(chromeRes.headers["content-encoding"], "br")
  assert.equal(Number(chromeRes.headers["content-length"]), chromeRes.body.length)
  assert.equal(zlib.brotliDecompressSync(chromeRes.body).toString("utf8"), expectedChrome())
})

await check("gzip when br is not accepted, or refused with q=0", async () => {
  for (const header of ["gzip", "br;q=0, gzip"]) {
    const response = await get({ "accept-encoding": header })
    assert.equal(response.headers["content-encoding"], "gzip", header)
    assert.equal(Number(response.headers["content-length"]), response.body.length, header)
    assert.equal(zlib.gunzipSync(response.body).toString("utf8"), expectedOverlay(), header)
  }
})

await check("HEAD answers the headers and no body", async () => {
  const response = await get({ "accept-encoding": "identity" }, "HEAD")
  assert.equal(response.status, 200)
  assert.equal(response.body.length, 0)
  assert.equal(Number(response.headers["content-length"]), Buffer.byteLength(expectedOverlay()))
})

await check("a rebuilt companion is a new chrome body and a new ETag on the next request", async () => {
  const beforeChrome = await get({ "accept-encoding": "identity" }, "GET", CHROME_PATH)
  const beforeVersion = overlay.versionedChromePath()
  fs.writeFileSync(script, "window.toolbar = 2 // rebuilt", "utf8")
  const afterChrome = await get({ "if-none-match": beforeChrome.headers.etag, "accept-encoding": "identity" }, "GET", CHROME_PATH)
  assert.equal(afterChrome.status, 200)
  assert.notEqual(afterChrome.headers.etag, beforeChrome.headers.etag)
  assert.notEqual(overlay.versionedChromePath(), beforeVersion)
  assert.match(afterChrome.body.toString("utf8"), /window\.toolbar = 2 \/\/ rebuilt/)
  assert.equal(afterChrome.body.toString("utf8"), expectedChrome())
})

await check("a prelude whose ports changed is a new overlay body", async () => {
  const before = await get({ "accept-encoding": "identity" })
  runtime.wsPort = 4457
  const after = await get({ "accept-encoding": "identity" })
  assert.notEqual(after.headers.etag, before.headers.etag)
  assert.equal(after.body.toString("utf8"), expectedOverlay())
})

await check("the versioned URLs are immutable; a stale or bare one revalidates", async () => {
  const overlayUrl = overlay.versionedPath()
  assert.match(overlayUrl, /^\/__react-rewrite\/overlay\.js\?v=[\w-]+$/)
  const pinned = await get({ "accept-encoding": "identity" }, "GET", overlayUrl)
  assert.equal(pinned.status, 200)
  assert.equal(pinned.headers["cache-control"], "public, max-age=31536000, immutable")
  assert.equal(pinned.body.toString("utf8"), expectedOverlay())
  const stale = await get({ "accept-encoding": "identity" }, "GET", `${overlayUrl}x`)
  assert.equal(stale.headers["cache-control"], "no-cache")
  const bare = await get({ "accept-encoding": "identity" })
  assert.equal(bare.headers["cache-control"], "no-cache")

  const chromeUrl = overlay.versionedChromePath()
  assert.match(chromeUrl, /^\/__dezzi\/chrome\.js\?v=[\w-]+$/)
  const pinnedChrome = await get({ "accept-encoding": "identity" }, "GET", chromeUrl)
  assert.equal(pinnedChrome.status, 200)
  assert.equal(pinnedChrome.headers["cache-control"], "public, max-age=31536000, immutable")
  assert.equal(pinnedChrome.body.toString("utf8"), expectedChrome())
  const staleChrome = await get({ "accept-encoding": "identity" }, "GET", `${chromeUrl}x`)
  assert.equal(staleChrome.headers["cache-control"], "no-cache")
})

await check("the toaster module is served at the URL the overlay names, immutably", async () => {
  const named = await get({ "accept-encoding": "br" }, "GET", toasterUrl())
  assert.equal(named.status, 200)
  assert.equal(named.headers["content-type"], "application/javascript")
  assert.equal(named.headers["cache-control"], "public, max-age=31536000, immutable")
  assert.equal(named.headers["content-encoding"], "br")
  assert.equal(zlib.brotliDecompressSync(named.body).toString("utf8"), fs.readFileSync(TOASTER, "utf8"))
  const again = await get({ "if-none-match": named.headers.etag }, "GET", TOASTER_PATH)
  assert.equal(again.status, 304)
})

await check("chunk routes reject traversal and missing chunks cleanly", async () => {
  for (const bad of ["../dezzi.js", "..%2Fdezzi.js", "missing-chunk.js", "sub/a.js"]) {
    const response = await get({}, "GET", `${CHUNK_PREFIX}${bad}`)
    assert.equal(response.status, 404, bad)
  }
})

await check("any other path is left to the vendor", async () => {
  const response = await get({}, "GET", "/__react-rewrite/inter-regular.woff2")
  assert.equal(response.status, 404)
})

server.close()
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
