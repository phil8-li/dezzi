/**
 * The overlay and editor chrome scripts every proxied page loads, served by
 * Dezzi rather than by the vendor:
 *
 *   - `OVERLAY_PATH` (`/__react-rewrite/overlay.js`): tiny blocking script
 *     carrying prelude + versioned URLs + patched vendor overlay + early-boot
 *     shim (~166 KB raw / ~46 KB br5), so host HTML parsing and `<script
 *     type="module">` execution never block on the full editor chrome.
 *   - `CHROME_PATH` (`/__dezzi/chrome.js`): the full editor chrome bundle plus
 *     configured companions inside `guardBoardFrames`, loaded with
 *     `<script defer>`. Served directly from build-time Brotli-11 `dist/chrome.br`
 *     when stamps match and no companions are configured.
 *   - `TOASTER_PATH` (`/__dezzi/toaster.js`): the toaster's React/Sonner half,
 *     served from build-time Brotli-11 `dist/toaster.js.br` when stamps match.
 *   - `CHUNK_PREFIX` (`/__dezzi/chunks/<name>.js`): versioned lazy ESM chunks
 *     under `dist/chunks/`, each with immutable caching, ETag 304, and
 *     validated build-time `.br` fast path.
 *
 * Every pre-compressed `.br` file is checked against `dist/.br-stamps.json`
 * (`mtimeMs:size` of source, guard, and `.br`); any mismatch transparently
 * falls back to live Brotli-5 / Gzip-6 compression so stale bytes are never
 * served.
 */

import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import zlib from "node:zlib"

import { browserPrelude } from "../config.mjs"
import { wrapCompanion } from "../server/companions.mjs"
import { guardBoardFrames } from "./board-frame.mjs"
import { statSignature } from "./bundle-stamp.mjs"

const DIST_DIR = fileURLToPath(new URL("../dist", import.meta.url))
const CHROME_BUNDLE = path.join(DIST_DIR, "dezzi.js")
const CHROME_BR = path.join(DIST_DIR, "chrome.br")
const EARLY_BOOT_BUNDLE = path.join(DIST_DIR, "early-boot.js")
// The toaster's React half, built as a module of its own (see `build.mjs`).
const TOASTER_BUNDLE = path.join(DIST_DIR, "toaster.js")
const TOASTER_BR = path.join(DIST_DIR, "toaster.js.br")
const CHUNKS_DIR = path.join(DIST_DIR, "chunks")
const BR_STAMPS_FILE = path.join(DIST_DIR, ".br-stamps.json")
const BOARD_FRAME_MODULE = fileURLToPath(new URL("./board-frame.mjs", import.meta.url))

export function readChromeBundle() {
  try {
    return fs.readFileSync(CHROME_BUNDLE, "utf8")
  } catch {
    console.warn(
      "[dezzi] chrome bundle missing — run `npm run build` in the package"
    )
    return ""
  }
}

export function readEarlyBootBundle() {
  try {
    return fs.readFileSync(EARLY_BOOT_BUNDLE, "utf8")
  } catch {
    return ""
  }
}

/**
 * The configured companions, concatenated after the editor's own chrome.
 *
 * After, because the editor is the thing this package is responsible for: a
 * companion that blows up on evaluation must not be able to take it with it,
 * and `wrapCompanion` fences each one for the same reason.
 */
export function readCompanionBundles(config) {
  return (config.companions ?? [])
    .map((companion) => {
      try {
        return wrapCompanion(companion.name, fs.readFileSync(companion.script, "utf8"))
      } catch (error) {
        console.warn(
          `[dezzi] companion "${companion.name}" could not be read (${error.message})`
        )
        return ""
      }
    })
    .join("")
}

export const OVERLAY_PATH = "/__react-rewrite/overlay.js"
export const CHROME_PATH = "/__dezzi/chrome.js"
export const TOASTER_PATH = "/__dezzi/toaster.js"
export const CHUNK_PREFIX = "/__dezzi/chunks/"

const CHUNK_NAME_PATTERN = /^[a-z0-9_-]+\.js$/i

const brotli = promisify(zlib.brotliCompress)
const gzip = promisify(zlib.gzip)

/** `mtimeMs:size`, or a fixed word for a file that is not there right now. */
function fileStamp(file) {
  return statSignature(file) ?? "missing"
}

/** Converts a kebab-case chunk filename (e.g. `design-system.js`) to its camelCase map key. */
function chunkKeyOf(filename) {
  return filename
    .replace(/\.js$/i, "")
    .replace(/-([a-z0-9])/gi, (_, ch) => ch.toUpperCase())
}

/** The best encoding the request accepts: br, then gzip, then none. `q=0` refuses. */
function pickEncoding(header) {
  const accepted = new Set()
  for (const part of String(header ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";")
    const refused = params.some((param) => /^\s*q\s*=\s*0(\.0*)?\s*$/.test(param))
    if (name && !refused) accepted.add(name)
  }
  if (accepted.has("br")) return "br"
  if (accepted.has("gzip")) return "gzip"
  return null
}

export function createOverlayResponder({ config, runtime, patchedOverlay }) {
  let cachedOverlay = null
  let cachedChrome = null
  let cachedToaster = null
  let cachedBrStamps = { stamp: null, data: null }
  const cachedChunks = new Map()

  const versionOf = (key) => createHash("sha1").update(key).digest("base64url")

  function readBrStamps() {
    const stamp = fileStamp(BR_STAMPS_FILE)
    if (stamp === "missing") {
      cachedBrStamps = { stamp, data: null }
      return null
    }
    if (cachedBrStamps.stamp === stamp) return cachedBrStamps.data
    try {
      const parsed = JSON.parse(fs.readFileSync(BR_STAMPS_FILE, "utf8"))
      cachedBrStamps = { stamp, data: parsed && typeof parsed === "object" ? parsed : null }
    } catch {
      cachedBrStamps = { stamp, data: null }
    }
    return cachedBrStamps.data
  }

  /**
   * Reads a build-time Brotli-11 sibling buffer iff its recorded source, guard,
   * and `.br` file signatures all match disk right now; returns null otherwise.
   */
  function readPrecompressedBr(stampKey, brPath, sourceStamp, guardStamp = null) {
    if (!sourceStamp || sourceStamp === "missing") return null
    const stamps = readBrStamps()
    const record = stamps?.[stampKey]
    if (!record || typeof record !== "object") return null
    if (record.source !== sourceStamp) return null
    if (guardStamp !== null && record.guard !== guardStamp) return null
    const brStamp = fileStamp(brPath)
    if (brStamp === "missing" || record.br !== brStamp) return null
    try {
      return fs.readFileSync(brPath)
    } catch {
      return null
    }
  }

  function entryFor(key, text, precompressedBr = null) {
    const body = Buffer.from(text)
    const etag = `"${createHash("sha1").update(body).digest("base64url")}"`
    const encoded = new Map()
    if (precompressedBr) encoded.set("br", Promise.resolve(precompressedBr))
    return { key, body, version: versionOf(key), etag, encoded }
  }

  /** Lists any lazy ESM chunk files under `dist/chunks/*.js`, sorted by name. */
  function listChunks() {
    let files
    try {
      files = fs.readdirSync(CHUNKS_DIR)
    } catch {
      return []
    }
    return files
      .filter((name) => CHUNK_NAME_PATTERN.test(name))
      .sort()
      .map((name) => {
        const file = path.join(CHUNKS_DIR, name)
        const stamp = fileStamp(file)
        return { name, key: chunkKeyOf(name), file, stamp }
      })
      .filter((chunk) => chunk.stamp !== "missing")
  }

  /** Key for `CHROME_PATH`: `dist/dezzi.js`, `board-frame.mjs`, and configured companions. */
  function chromeKey() {
    const chromeStamp = fileStamp(CHROME_BUNDLE)
    const guardStamp = fileStamp(BOARD_FRAME_MODULE)
    const companions = config.companions ?? []
    const key = [
      chromeStamp,
      guardStamp,
      ...companions.map((companion) => fileStamp(companion.script)),
    ].join("\n")
    return { chromeStamp, guardStamp, hasCompanions: companions.length > 0, key }
  }

  function currentChrome() {
    const { chromeStamp, guardStamp, hasCompanions, key } = chromeKey()
    if (cachedChrome?.key === key) return cachedChrome
    const precompressed = hasCompanions
      ? null
      : readPrecompressedBr("chrome.br", CHROME_BR, chromeStamp, guardStamp)
    cachedChrome = entryFor(
      key,
      guardBoardFrames(`${readChromeBundle()}\n;\n${readCompanionBundles(config)}`),
      precompressed
    )
    return cachedChrome
  }

  /** The toaster module's entry, or null while `dist/` has none. */
  function currentToaster() {
    const key = fileStamp(TOASTER_BUNDLE)
    if (key === "missing") return (cachedToaster = null)
    if (cachedToaster?.key === key) return cachedToaster
    let text = null
    try {
      text = fs.readFileSync(TOASTER_BUNDLE, "utf8")
    } catch {
      // No module, no URL: `core/toast.ts` falls back to its plain import.
    }
    if (text === null) return (cachedToaster = null)
    const precompressed = readPrecompressedBr("toaster.js.br", TOASTER_BR, key)
    cachedToaster = entryFor(key, text, precompressed)
    return cachedToaster
  }

  /** A single lazy ESM chunk under `dist/chunks/<filename>`, or null if absent/invalid. */
  function currentChunk(filename) {
    if (!CHUNK_NAME_PATTERN.test(filename)) return null
    const file = path.join(CHUNKS_DIR, filename)
    const key = fileStamp(file)
    if (key === "missing") {
      cachedChunks.delete(filename)
      return null
    }
    const existing = cachedChunks.get(filename)
    if (existing?.key === key) return existing
    let text = null
    try {
      text = fs.readFileSync(file, "utf8")
    } catch {
      cachedChunks.delete(filename)
      return null
    }
    const precompressed = readPrecompressedBr(`chunks/${filename}.br`, `${file}.br`, key)
    const entry = entryFor(key, text, precompressed)
    cachedChunks.set(filename, entry)
    return entry
  }

  /** Everything the blocking overlay body is made from, as one string. */
  function overlayKey() {
    const prelude = browserPrelude(config, runtime)
    const earlyStamp = fileStamp(EARLY_BOOT_BUNDLE)
    const toasterStamp = fileStamp(TOASTER_BUNDLE)
    const chrome = chromeKey()
    const chunks = listChunks()
    const key = [
      prelude,
      earlyStamp,
      toasterStamp,
      chrome.key,
      ...chunks.map((chunk) => `${chunk.name}=${chunk.stamp}`),
    ].join("\n")
    return { prelude, toasterStamp, chromeVersion: versionOf(chrome.key), chunks, key }
  }

  function current() {
    const { prelude, toasterStamp, chromeVersion, chunks, key } = overlayKey()
    if (cachedOverlay?.key === key) return cachedOverlay
    const toasterLine =
      toasterStamp === "missing"
        ? ""
        : `window.__DEZZI_TOASTER__=${JSON.stringify(`${TOASTER_PATH}?v=${versionOf(toasterStamp)}`)};\n`
    const chunkMap = {
      chrome: `${CHROME_PATH}?v=${chromeVersion}`,
    }
    for (const chunk of chunks) {
      chunkMap[chunk.key] = `${CHUNK_PREFIX}${chunk.name}?v=${versionOf(chunk.stamp)}`
    }
    const chunksLine = `window.__DEZZI_CHUNKS__=${JSON.stringify(chunkMap)};\n`
    const earlyBoot = readEarlyBootBundle()
    const tail = earlyBoot ? `\n;\n${earlyBoot}` : ""
    cachedOverlay = entryFor(
      key,
      guardBoardFrames(`${prelude}\n${toasterLine}${chunksLine}${patchedOverlay}${tail}`)
    )
    return cachedOverlay
  }

  function encodedBody(entry, encoding) {
    if (!encoding) return Promise.resolve(entry.body)
    let pending = entry.encoded.get(encoding)
    if (!pending) {
      pending =
        encoding === "br"
          ? brotli(entry.body, {
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.body.length,
              },
            })
          : gzip(entry.body, { level: 6 })
      // A failed compression falls back to the plain body rather than a 500.
      pending = pending.catch(() => entry.body)
      entry.encoded.set(encoding, pending)
    }
    return pending
  }

  function entryForPath(pathname) {
    if (pathname === OVERLAY_PATH) return current()
    if (pathname === CHROME_PATH) return currentChrome()
    if (pathname === TOASTER_PATH) return currentToaster()
    if (pathname.startsWith(CHUNK_PREFIX)) {
      return currentChunk(pathname.slice(CHUNK_PREFIX.length))
    }
    return null
  }

  function respond(req, res) {
    const url = new URL(req.url || "/", "http://localhost")
    const entry = entryForPath(url.pathname)
    if (!entry) return false
    const headers = {
      "Content-Type": "application/javascript",
      "Cache-Control":
        url.searchParams.get("v") === entry.version ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: entry.etag,
      Vary: "Accept-Encoding",
    }
    const tags = String(req.headers["if-none-match"] ?? "").split(",").map((tag) => tag.trim())
    if (tags.includes(entry.etag) || tags.includes("*")) {
      res.writeHead(304, headers)
      res.end()
      return true
    }
    const encoding = pickEncoding(req.headers["accept-encoding"])
    void encodedBody(entry, encoding)
      .then((payload) => {
        if (res.destroyed || res.writableEnded) return
        const plain = payload === entry.body
        res.writeHead(200, {
          ...headers,
          ...(plain ? {} : { "Content-Encoding": encoding }),
          "Content-Length": String(payload.length),
        })
        res.end(req.method === "HEAD" ? undefined : payload)
      })
      .catch(() => {})
    return true
  }

  function warm() {
    try {
      void encodedBody(current(), "br")
      void encodedBody(currentChrome(), "br")
      const view = currentToaster()
      if (view) void encodedBody(view, "br")
    } catch {
      // A body that cannot be built now will say why on the request that asks.
    }
  }

  /** The blocking overlay's URL for a page being served now, naming the body it gets. */
  function versionedPath() {
    return `${OVERLAY_PATH}?v=${versionOf(overlayKey().key)}`
  }

  /** The deferred editor chrome's URL for a page being served now, naming the body it gets. */
  function versionedChromePath() {
    return `${CHROME_PATH}?v=${versionOf(chromeKey().key)}`
  }

  return { respond, warm, versionedPath, versionedChromePath }
}
