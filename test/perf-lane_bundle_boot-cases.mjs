/**
 * Regression, contract, and cache-invalidation tests for `lane_bundle_boot`:
 *
 *   - Blocking `overlay.js` vs deferred `chrome.js` split & wire-size gate
 *   - Build-time Brotli-11 `.br` serving and exact stamp invalidation (never stale)
 *   - Lazy ESM chunk serving (`/ __dezzi/chunks/<name>.js`) + traversal refusal
 *   - `early-boot.ts` Contract A handoff (vendor suppression, message replay,
 *     pre-chrome focus shield & clean handover)
 *   - Ordered lazy CSS sheet loader (`bootShellCss`, `installSheetSlots`,
 *     `ensureSheet` cascade invariance & idempotence)
 *   - Theme root sync (`mountChrome` `data-de-theme`, `:root` transition removal,
 *     `.de-panel` / `.de-toolbar` containment)
 *   - `motion-panels` / `sonner-css` eviction from `dist/dezzi.js` & `!booted`
 *     layout-flush guard in `resize.ts`
 *   - Slimmed `dist/.build-stamp.json` input count
 *
 * Usage: node test/perf-lane_bundle_boot-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import vm from "node:vm"
import zlib from "node:zlib"
import { JSDOM } from "jsdom"
import { build } from "esbuild"

import { PACKAGE_DIR } from "./host.mjs"
import { resolveConfig } from "../config.mjs"
import { rewriteOverlayInjection } from "../runtime/board-frame.mjs"
import {
  CHROME_PATH,
  CHUNK_PREFIX,
  createOverlayResponder,
  OVERLAY_PATH,
  readChromeBundle,
} from "../runtime/overlay-responder.mjs"
import { patchOverlay } from "../runtime/vendor-patch.mjs"
import { stripCss } from "../tools/strip-css-comments.mjs"
import { PARSER_FILE } from "../tools/strip-js-comments.mjs"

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

const config = resolveConfig({}, { cwd: PACKAGE_DIR })
const runtime = { appPort: 5173, proxyPort: 3456, wsPort: 3457 }
const vendorOverlayPath = path.join(PACKAGE_DIR, "node_modules", "react-rewrite-cli", "dist", "overlay.js")
const realPatchedOverlay = patchOverlay(fs.readFileSync(vendorOverlayPath, "utf8"), config)
const responder = createOverlayResponder({ config, runtime, patchedOverlay: realPatchedOverlay })

const server = http.createServer((req, res) => {
  if (responder.respond(req, res)) return
  res.writeHead(404)
  res.end()
})
const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))

function request(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: url, headers }, (res) => {
      const chunks = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on("error", reject)
    req.end()
  })
}

console.log("\nSplit overlay & pre-compressed delivery")

await check("blocking overlay.js wire size (br) is <= 60 KB (down from 502.7 KB)", async () => {
  const res = await request(responder.versionedPath(), { "accept-encoding": "br" })
  assert.equal(res.status, 200)
  assert.equal(res.headers["content-encoding"], "br")
  assert.ok(res.body.length <= 60_000, `blocking overlay.js br was ${res.body.length} B (> 60,000 B)`)
  const decoded = zlib.brotliDecompressSync(res.body).toString("utf8")
  assert.ok(decoded.includes("window.__DEZZI_CHUNKS__="), "missing __DEZZI_CHUNKS__ map")
  assert.ok(decoded.includes("window.__DEZZI_EARLY__"), "missing early-boot shim")
  assert.ok(!decoded.includes("Figma-style overlay ready"), "full chrome bundle leaked into blocking overlay.js")
})

await check("chrome.js serves exact pre-compressed dist/chrome.br when no companions are configured", async () => {
  const res = await request(responder.versionedChromePath(), { "accept-encoding": "br" })
  assert.equal(res.status, 200)
  assert.equal(res.headers["content-encoding"], "br")
  const onDiskBr = fs.readFileSync(path.join(PACKAGE_DIR, "dist", "chrome.br"))
  assert.equal(Buffer.compare(res.body, onDiskBr), 0, "did not serve pre-compressed Brotli-11 chrome.br")
  assert.ok(zlib.brotliDecompressSync(res.body).toString("utf8").includes("Figma-style overlay ready"))
})

await check("pre-compressed .br cache never serves stale bytes when source changes without matching stamp", async () => {
  const chunksDir = path.join(PACKAGE_DIR, "dist", "chunks")
  const chunkName = "__perf_test_cache_inv.js"
  const chunkFile = path.join(chunksDir, chunkName)
  const chunkBr = `${chunkFile}.br`
  fs.mkdirSync(chunksDir, { recursive: true })
  try {
    fs.writeFileSync(chunkFile, "export const v = 1;\n", "utf8")
    // Write a deliberately mismatched .br sibling with NO matching stamp entry.
    fs.writeFileSync(chunkBr, zlib.brotliCompressSync(Buffer.from("export const v = 999; // stale\n")))

    const first = await request(`${CHUNK_PREFIX}${chunkName}`, { "accept-encoding": "br" })
    assert.equal(first.status, 200)
    assert.equal(zlib.brotliDecompressSync(first.body).toString("utf8"), "export const v = 1;\n")

    // Update source file; responder must invalidate by mtimeMs:size and serve v = 2.
    const nextContent = "export const v = 2; // updated\n"
    fs.writeFileSync(chunkFile, nextContent, "utf8")
    const second = await request(`${CHUNK_PREFIX}${chunkName}`, {
      "accept-encoding": "br",
      "if-none-match": first.headers.etag,
    })
    assert.equal(second.status, 200)
    assert.notEqual(second.headers.etag, first.headers.etag)
    assert.equal(zlib.brotliDecompressSync(second.body).toString("utf8"), nextContent)
  } finally {
    fs.rmSync(chunkFile, { force: true })
    fs.rmSync(chunkBr, { force: true })
    try {
      if (fs.readdirSync(chunksDir).length === 0) fs.rmdirSync(chunksDir)
    } catch {}
  }
})

await check("rewriteOverlayInjection injects deferred chrome.js on top-level and Mac desk reloads, skips board frames", () => {
  const makeWire = (req) => {
    const sent = []
    const res = {
      req,
      writeHead(status, headers) {
        sent.push(["head", status, { ...headers }])
        return this
      },
      write(chunk) {
        sent.push(["write", chunk])
        return true
      },
      end(chunk) {
        sent.push(["end", chunk])
        return this
      },
    }
    return { res, sent }
  }
  const html =
    '<html><body>\n<script src="/__react-rewrite/overlay.js"></script>\n<script>window.__REACT_REWRITE_WS_PORT__ = 4567;</script>\n</body></html>'

  // Top-level document gets both blocking overlay.js and deferred chrome.js
  const topReq = { headers: { "sec-fetch-dest": "document", "sec-fetch-site": "none" } }
  const top = makeWire(topReq)
  rewriteOverlayInjection(
    topReq,
    top.res,
    () => "/__react-rewrite/overlay.js?v=o1",
    () => "/__dezzi/chrome.js?v=c1"
  )
  top.res.writeHead(200, { "content-type": "text/html", "content-length": String(Buffer.byteLength(html)) })
  top.res.end(html)
  const out = top.sent[1][1]
  assert.match(out, /<script src="\/__react-rewrite\/overlay\.js\?v=o1"><\/script>/)
  assert.match(out, /<script defer src="\/__dezzi\/chrome\.js\?v=c1"><\/script>/)
  assert.equal(top.sent[0][2]["content-length"], String(Buffer.byteLength(out)))

  // Same-origin iframe gets frameLoader which writes both in Mac desk and nothing in board frame
  const iframeReq = { headers: { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" } }
  const iframe = makeWire(iframeReq)
  rewriteOverlayInjection(
    iframeReq,
    iframe.res,
    () => "/__react-rewrite/overlay.js?v=o1",
    () => "/__dezzi/chrome.js?v=c1"
  )
  iframe.res.writeHead(200, { "content-type": "text/html", "content-length": String(Buffer.byteLength(html)) })
  iframe.res.end(html)
  const loaderHtml = iframe.sent[1][1]
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(loaderHtml)
  assert.ok(scriptMatch)

  const runLoader = (win) => {
    const written = []
    vm.runInContext(scriptMatch[1], vm.createContext({ window: win, document: { write: (s) => written.push(s) } }))
    return written.join("")
  }
  const crossOrigin = {
    location: {
      get href() {
        throw new Error("cross-origin")
      },
    },
  }
  assert.equal(runLoader({ name: "dezzi-frame:/about", frameElement: null }), "")
  const deskWritten = runLoader({ name: "dezzi-desk:t1", frameElement: null, parent: crossOrigin, top: crossOrigin })
  assert.match(deskWritten, /<script src="\/__react-rewrite\/overlay\.js\?v=o1"><\/script>/)
  assert.match(deskWritten, /<script defer src="\/__dezzi\/chrome\.js\?v=c1"><\/script>/)
})

console.log("\nBundle cuts & slim build stamp")

await check("dist/dezzi.js contains zero motion-dom, framer-motion, or sonner-css code", () => {
  const dezzi = readChromeBundle()
  assert.ok(dezzi.length > 0)
  for (const needle of ["node_modules/motion-dom", "node_modules/framer-motion", "node_modules/motion-panels", "src/core/css/sonner-css.ts", "data-sonner-toaster"]) {
    assert.ok(!dezzi.includes(needle), `dist/dezzi.js still includes ${needle}`)
  }
})

await check("dist/.build-stamp.json collapses node_modules inputs while keeping PARSER_FILE", () => {
  const stamp = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, "dist", ".build-stamp.json"), "utf8"))
  const keys = Object.keys(stamp.inputs)
  assert.ok(keys.length <= 260, `build-stamp still lists ${keys.length} inputs (expected <= 260)`)
  const resolved = keys.map((k) => path.resolve(PACKAGE_DIR, k))
  assert.ok(resolved.includes(PARSER_FILE), "PARSER_FILE missing from build-stamp")
  assert.ok(resolved.includes(path.join(PACKAGE_DIR, "package-lock.json")), "package-lock.json missing from build-stamp")
})

console.log("\nOrdered lazy CSS loader, theme root sync, and early-boot handoff")

const bundled = await build({
  stdin: {
    contents: `
      export { shellCss, bootShellCss, LAZY_SHEET_ORDER, installSheetSlots, ensureSheet, vendorChromeCss } from "./src/core/css"
      export { mountChrome } from "./src/core/top-layer"
      export { mountPanelResize } from "./src/shell/resize"
    `,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
  plugins: [stripCss],
})
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

await check("bootShellCss is < 100 KB and ensureSheet preserves exact LAZY_SHEET_ORDER regardless of open order", () => {
  const bootBytes = Buffer.byteLength(mod.bootShellCss, "utf8")
  const fullBytes = Buffer.byteLength(mod.shellCss, "utf8")
  assert.ok(bootBytes < 100_000, `bootShellCss is ${bootBytes} B (expected < 100,000 B)`)
  assert.ok(bootBytes < fullBytes * 0.5, `bootShellCss (${bootBytes}) is not < 50% of shellCss (${fullBytes})`)

  const dom = new JSDOM("<!doctype html><html><head><style id='dezzi-shell-style'></style></head><body></body></html>")
  const head = dom.window.document.head
  mod.installSheetSlots(head)

  // Mount in reverse / scrambled order
  const first = mod.ensureSheet("shortcuts", ".s{}", head)
  mod.ensureSheet("lint", ".l{}", head)
  mod.ensureSheet("options", ".o{}", head)
  mod.ensureSheet("libraries", ".lib{}", head)
  mod.ensureSheet("avatar", ".av{}", head)
  // Idempotent repeat call
  const repeat = mod.ensureSheet("shortcuts", ".other{}", head)
  assert.equal(repeat, first, "repeat ensureSheet did not return existing style element")
  assert.equal(repeat.textContent, ".s{}", "repeat ensureSheet mutated existing style element")

  const mountedOrder = [...head.querySelectorAll("style[data-de-sheet]")].map((s) => s.getAttribute("data-de-sheet"))
  assert.deepEqual(mountedOrder, ["avatar", "options", "libraries", "lint", "shortcuts"])
})

await check("mountChrome stamps data-de-theme and .de-panel/.de-toolbar declare layout+style containment", () => {
  const dom = new JSDOM("<!doctype html><html data-de-theme='light'><head></head><body></body></html>")
  const prevDoc = globalThis.document
  const prevEl = globalThis.Element
  const prevNode = globalThis.Node
  globalThis.document = dom.window.document
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  try {
    const popup = dom.window.document.createElement("div")
    popup.setAttribute("data-dezzi", "")
    mod.mountChrome(popup)
    assert.equal(popup.getAttribute("data-de-theme"), "light")
  } finally {
    globalThis.document = prevDoc
    globalThis.Element = prevEl
    globalThis.Node = prevNode
  }

  assert.match(mod.shellCss, /\.de-panel \{[^}]*contain: layout style;/s)
  assert.match(mod.shellCss, /\.de-toolbar \{[^}]*contain: layout style;/s)
  assert.doesNotMatch(mod.shellCss, /:root,\s*\[data-dezzi\]\[data-de-theme\]\s*\{\s*transition:/)
})

await check("early-boot.js suppresses vendor root, buffers messages, and shields pre-chrome host listeners", () => {
  const earlyCode = fs.readFileSync(path.join(PACKAGE_DIR, "dist", "early-boot.js"), "utf8")
  const dom = new JSDOM("<!doctype html><html><head></head><body><div id='app'></div></body></html>", {
    url: "http://localhost:3456/",
    runScripts: "outside-only",
  })
  const { window } = dom
  const bootEvents = []
  window.addEventListener("dezzi:boot", (e) => bootEvents.push(e.detail))

  window.eval(earlyCode)

  assert.equal(window.__dezzi?.boot, "waiting")
  assert.deepEqual(bootEvents, ["waiting"])
  assert.ok(window.__DEZZI_EARLY__, "__DEZZI_EARLY__ not published")
  assert.equal(window.__DEZZI_EARLY__.vendorSuppressionInstalled, true)
  assert.equal(window.__DEZZI_EARLY__.wayBackInstalled, true)
  assert.equal(window.__DEZZI_EARLY__.focusShieldInstalled, true)

  // Vendor shadow root suppression matches vendorChromeCss
  const vendorHost = window.document.createElement("div")
  vendorHost.id = "react-rewrite-root"
  window.document.body.append(vendorHost)
  const shadow = vendorHost.attachShadow({ mode: "open" })
  const injectedStyle = shadow.getElementById("dezzi-vendor-suppression")
  assert.ok(injectedStyle, "early-boot did not inject suppression style into #react-rewrite-root")
  const norm = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").trim()
  assert.equal(norm(injectedStyle.textContent), norm(mod.vendorChromeCss), "early-boot vendor CSS drifted from vendorChromeCss")

  // Message buffering & replay
  window.dispatchEvent(new window.MessageEvent("message", { data: { type: "dezzi-desk:name", name: "My App" }, origin: "http://localhost:3454" }))
  window.dispatchEvent(new window.MessageEvent("message", { data: { type: "dezzi-host:hello", ticket: "t1" }, origin: "http://localhost:9999" }))
  assert.equal(window.__DEZZI_EARLY__.deskName, "My App")
  assert.deepEqual(window.__DEZZI_EARLY__.agentHostHello, { type: "dezzi-host:hello", ticket: "t1" })

  const replayed = []
  window.addEventListener("message", (e) => replayed.push({ type: e.data?.type, origin: e.origin }))
  window.__DEZZI_EARLY__.flushMessages()
  assert.deepEqual(replayed, [
    { type: "dezzi-desk:name", origin: "http://localhost:3454" },
    { type: "dezzi-host:hello", origin: "http://localhost:9999" },
  ])

  // Pre-chrome host focus listener is shielded against [data-dezzi] chrome targets & removable
  let hostClicks = 0
  const hostListener = () => {
    hostClicks += 1
  }
  window.document.addEventListener("click", hostListener, true)
  window.__DEZZI_EARLY__.stopPreChromeWrapping()

  const chromeBtn = window.document.createElement("button")
  chromeBtn.setAttribute("data-dezzi", "")
  window.document.body.append(chromeBtn)
  chromeBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  assert.equal(hostClicks, 0, "early host click listener fired on [data-dezzi] chrome target")

  const appBtn = window.document.createElement("button")
  window.document.getElementById("app").append(appBtn)
  appBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  assert.equal(hostClicks, 1, "early host click listener did not fire on host app target")

  window.document.removeEventListener("click", hostListener, true)
  appBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  assert.equal(hostClicks, 1, "removeEventListener did not unwrap early-boot host listener")
})

await check("resize.ts skips synchronous clientWidth layout read inside setOpen() before ready()", () => {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    pretendToBeVisual: true,
    url: "http://localhost/",
  })
  const prev = {}
  const keys = ["window", "document", "Element", "HTMLElement", "Node", "requestAnimationFrame", "cancelAnimationFrame"]
  for (const k of keys) {
    prev[k] = globalThis[k]
    Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true })
  }
  let clientWidthReads = 0
  Object.defineProperty(dom.window.document.documentElement, "clientWidth", {
    configurable: true,
    get() {
      clientWidthReads += 1
      return 1440
    },
  })
  try {
    const left = dom.window.document.createElement("div")
    const right = dom.window.document.createElement("div")
    const resize = mod.mountPanelResize({ left, right, onResize: () => {}, onClose: () => {} })
    resize.setOpen("left", false)
    resize.setOpen("right", true)
    assert.equal(clientWidthReads, 0, `setOpen() read clientWidth ${clientWidthReads} time(s) before ready()`)
    resize.ready()
    assert.equal(clientWidthReads, 0, `ready() read clientWidth synchronously (${clientWidthReads} time(s))`)
    resize.destroy()
  } finally {
    for (const k of keys) {
      Object.defineProperty(globalThis, k, { value: prev[k], configurable: true, writable: true })
    }
  }
})

await check("lazy-chunk loaders keep triggers armed on failure, surface an error, and succeed on retry", async () => {
  // Structural contract against silent chunk bricking (e.g. an older proxy
  // serving rebuilt dist/dezzi.js without /__dezzi/chunks/*): no lazy lane may
  // detach its triggers before `loadChunk()` resolves, and every loader must
  // handle rejection cleanly.
  const indexSrc = fs.readFileSync(path.join(PACKAGE_DIR, "src", "index.ts"), "utf8")
  const lazyAnnotations = indexSrc.slice(indexSrc.indexOf("function installLazyAnnotations"), indexSrc.indexOf("function installLazyLintMarkers"))
  const stopIdx = lazyAnnotations.indexOf("stopTriggers()")
  const loadIdx = lazyAnnotations.indexOf('loadChunk("annotationsCanvas")')
  assert.ok(loadIdx > 0 && stopIdx > loadIdx, "installLazyAnnotations detached triggers before loadChunk resolved")
  assert.match(lazyAnnotations, /notify\(/, "installLazyAnnotations swallowed chunk load failure without notifying the user")
  assert.match(lazyAnnotations, /setMode\("inspecting"\)/, "installLazyAnnotations left annotating stuck after chunk failure")

  const lazyFind = indexSrc.slice(indexSrc.indexOf("function installLazyFind"), indexSrc.indexOf("const ANNOTATION_EVENTS"))
  assert.ok(lazyFind.indexOf("stopStub()") > lazyFind.indexOf('loadChunk("find")'), "installLazyFind detached stub before loadChunk resolved")

  const lazyLint = indexSrc.slice(indexSrc.indexOf("function installLazyLintMarkers"), indexSrc.indexOf("function installLazyBoard"))
  assert.ok(lazyLint.indexOf("stopTriggers()") > lazyLint.indexOf('loadChunk("lintMarkers")'), "installLazyLintMarkers detached triggers before loadChunk resolved")

  const lazyBoard = indexSrc.slice(indexSrc.indexOf("function installLazyBoard"), indexSrc.indexOf("async function attach"))
  assert.match(lazyBoard, /loading\s*=\s*null/, "installLazyBoard cached a rejected loadChunk promise permanently")

  const buildSrc = fs.readFileSync(path.join(PACKAGE_DIR, "build.mjs"), "utf8")
  assert.match(buildSrc, /retry=/, "lazyChunksPlugin must append a retry query param so browser ESM module maps do not pin failed chunk imports")
})

server.close()
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
