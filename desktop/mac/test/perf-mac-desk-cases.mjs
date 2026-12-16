#!/usr/bin/env node
/**
 * Performance, cache-invalidation, and regression suite for lane_mac_desk:
 *   - desktop/mac/desk-server.mjs (SWR /api/health, mtime/ino-cached tabStore & nameStore,
 *     cached pre-gzipped shellPage(), SSE state deltas, O(N) overlap iconProbe)
 *   - desktop/mac/shell-page.mjs (keyed #tabs reconciliation, [data-av-paused] on unfocused #boot,
 *     gated :root[data-de-theme-switching] transitions, safe comment stripping, Tier B stagger)
 *   - desktop/mac/electron-shell.mjs (lazy shell-page.mjs import, LIGHT_GROUND parity)
 *   - desktop/mac/agent.mjs (short exponential bootstrap backoff)
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { JSDOM } from "jsdom"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..", "..", "..")

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-perf-mac-desk-"))
const prevHome = process.env.HOME
process.env.HOME = tempHome

const { createDeskServer } = await import("../desk-server.mjs")
const { DESK_LIGHT, shellPage } = await import("../shell-page.mjs")
const { deskAgent } = await import("../agent.mjs")
const { writeAccent, writeDeskTheme } = await import("../../../runtime/appearance.mjs")
const { registryDir } = await import("../../../runtime/editor-registry.mjs")

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error.stack || error.message}`)
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function request(port, { method = "GET", pathname = "/", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(body)
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: pathname,
        headers: {
          host: `localhost:${port}`,
          ...(payload ? { "content-length": String(payload.byteLength) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = []
        res.on("data", (c) => chunks.push(c))
        res.on("end", () => {
          const buf = Buffer.concat(chunks)
          let json = null
          try {
            json = JSON.parse(buf.toString("utf8"))
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, body: buf, json })
        })
      }
    )
    req.on("error", reject)
    if (payload) req.write(payload)
    req.end()
  })
}

async function until(fn, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await sleep(15)
  }
  throw new Error(`Timed out after ${timeoutMs}ms`)
}

console.log("lane_mac_desk performance and cache-invalidation checks")

try {
  await check("tabStore cache invalidates on external edit, atomic replace, and deletion (never stale)", async () => {
    const stateDir = path.join(tempHome, "state-tabs")
    const desk = await createDeskServer({
      port: 0,
      supervise: false,
      stateDir,
      logDir: path.join(tempHome, "logs"),
      log: () => {},
      activate: () => true,
      openWindow: () => ({ ok: true }),
    })
    const tabsFile = path.join(stateDir, "desk-tabs.json")
    const origin = `http://localhost:${desk.port}`
    try {
      const t1 = { window: "main", tabs: [{ id: "h1", kind: "home" }], active: "h1", savedAt: 100 }
      const put = await request(desk.port, { method: "PUT", pathname: "/api/tabs", headers: { origin }, body: JSON.stringify(t1) })
      assert.equal(put.status, 200)
      assert.equal((await request(desk.port, { pathname: "/api/tabs?window=main" })).json.active, "h1")
      assert.equal((await request(desk.port, { pathname: "/api/tabs?all=1" })).json.windows.main.active, "h1")

      // External atomic replace (changes inode even if mtimeMs collided) must invalidate cache immediately.
      const tmpFile = `${tabsFile}.ext`
      fs.writeFileSync(
        tmpFile,
        JSON.stringify({
          windows: {
            main: { tabs: [{ id: "h2", kind: "home" }], active: "h2", savedAt: 200 },
            w2: { gone: true, savedAt: 150, goneAt: Date.now() },
          },
        })
      )
      fs.renameSync(tmpFile, tabsFile)
      const afterAtomic = await request(desk.port, { pathname: "/api/tabs?all=1" })
      assert.equal(afterAtomic.json.windows.main.active, "h2")
      assert.equal(afterAtomic.json.gone.w2, 150)

      // External deletion must invalidate cache immediately.
      fs.rmSync(tabsFile, { force: true })
      const afterDelete = await request(desk.port, { pathname: "/api/tabs?all=1" })
      assert.deepEqual(afterDelete.json, { windows: {}, gone: {} })
    } finally {
      await desk.close()
    }
  })

  await check("nameStore cache invalidates on external edit and deletion (never stale)", async () => {
    const stateDir = path.join(tempHome, "state-names")
    const desk = await createDeskServer({
      port: 0,
      supervise: false,
      stateDir,
      logDir: path.join(tempHome, "logs"),
      log: () => {},
      activate: () => true,
      openWindow: () => ({ ok: true }),
    })
    const namesFile = path.join(stateDir, "desk-names.json")
    const origin = `http://localhost:${desk.port}`
    try {
      await request(desk.port, {
        method: "PUT",
        pathname: "/api/names",
        headers: { origin },
        body: JSON.stringify({ app: "/proj/a|3000", name: "Alpha" }),
      })
      assert.equal((await request(desk.port, { pathname: "/api/names" })).json.names["/proj/a|3000"], "Alpha")

      // External atomic overwrite invalidates immediately.
      const tmpFile = `${namesFile}.ext`
      fs.writeFileSync(tmpFile, JSON.stringify({ names: { "/proj/a|3000": "Beta" } }))
      fs.renameSync(tmpFile, namesFile)
      assert.equal((await request(desk.port, { pathname: "/api/names" })).json.names["/proj/a|3000"], "Beta")

      // External deletion invalidates immediately.
      fs.rmSync(namesFile, { force: true })
      assert.deepEqual((await request(desk.port, { pathname: "/api/names" })).json.names, {})
    } finally {
      await desk.close()
    }
  })

  await check("GET / serves pre-gzipped cached shellPage() and invalidates on accent or theme change", async () => {
    const desk = await createDeskServer({
      port: 0,
      supervise: false,
      stateDir: path.join(tempHome, "state-page"),
      logDir: path.join(tempHome, "logs"),
      log: () => {},
      activate: () => true,
      openWindow: () => ({ ok: true }),
    })
    try {
      writeAccent("violet")
      writeDeskTheme("dark")
      const raw = await request(desk.port, { pathname: "/" })
      const gz = await request(desk.port, { pathname: "/", headers: { "accept-encoding": "gzip, deflate" } })
      assert.equal(raw.headers["content-encoding"], undefined)
      assert.equal(gz.headers["content-encoding"], "gzip")
      assert.match(String(gz.headers.vary), /Accept-Encoding/i)
      assert.ok(gz.body.byteLength < raw.body.byteLength * 0.45, "gzipped shellPage did not shrink over 2x")
      const unzipped = zlib.gunzipSync(gz.body).toString("utf8")
      assert.equal(unzipped, raw.body.toString("utf8"), "gzipped shellPage bytes differ from raw")
      assert.match(unzipped, /data-de-accent="violet"/)
      assert.match(unzipped, /data-de-theme="dark"/)

      // Changing appearance immediately serves the new variant (no stale cache hit).
      writeAccent("teal")
      writeDeskTheme("light")
      const next = await request(desk.port, { pathname: "/", headers: { "accept-encoding": "gzip" } })
      const nextHtml = zlib.gunzipSync(next.body).toString("utf8")
      assert.match(nextHtml, /data-de-accent="teal"/)
      assert.match(nextHtml, /data-de-theme="light"/)
    } finally {
      await desk.close()
    }
  })

  await check("shellPage() strips comments safely, parses cleanly with new Function, and gates @property transitions", () => {
    const html = shellPage({ repoRoot: REPO_ROOT })
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    assert.ok(scripts.length >= 1)
    for (const s of scripts) new Function(s[1])
    // Full-line // comments in the main script should be stripped.
    const mainScript = scripts.at(-1)[1]
    assert.equal(/^[ \t]*\/\//m.test(mainScript), false, "full-line // comments remained in emitted main script")
    // @property transition must be gated on :root[data-de-theme-switching], not bare :root.
    assert.match(html, /:root\[data-de-theme-switching\]\s*\{\s*transition:\s*--ground 250ms/)
    const bareRoot = html.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ""
    assert.equal(bareRoot.includes("transition:"), false, "bare :root still carries permanent 34-property transition")
  })

  await check("GET /api/health uses SWR and never stalls behind a slow start-screen scan", async () => {
    let delayMs = 0
    let statusHits = 0
    const mockSS = http.createServer((req, res) => {
      const reply = () => {
        res.writeHead(200, { "content-type": "application/json" })
        if (req.url === "/api/status") {
          statusHits += 1
          res.end(JSON.stringify({ ready: true, editors: [] }))
        } else {
          res.end(JSON.stringify({ state: "current" }))
        }
      }
      if (delayMs > 0) setTimeout(reply, delayMs)
      else reply()
    })
    await new Promise((r) => mockSS.listen(0, "127.0.0.1", r))
    const desk = await createDeskServer({
      port: 0,
      supervise: true,
      startScreenPort: mockSS.address().port,
      stateDir: path.join(tempHome, "state-swr"),
      logDir: path.join(tempHome, "logs"),
      log: () => {},
      activate: () => true,
      openWindow: () => ({ ok: true }),
    })
    try {
      // Cold probe populates snapshot synchronously.
      const cold = await request(desk.port, { pathname: "/api/health" })
      assert.equal(cold.json.startScreen.ready, true)
      const hitsBefore = statusHits

      // Now stall the start screen by 350ms; /api/health must answer immediately from SWR cache.
      delayMs = 350
      const t0 = performance.now()
      const warm = await request(desk.port, { pathname: "/api/health" })
      const elapsed = performance.now() - t0
      assert.equal(warm.status, 200)
      assert.equal(warm.json.startScreen.ready, true)
      assert.ok(elapsed < 80, `SWR /api/health stalled ${elapsed.toFixed(1)}ms behind start screen`)
      assert.equal(statusHits, hitsBefore, "SWR /api/health fanned out to start screen inside TTL")
    } finally {
      await desk.close()
      await new Promise((r) => mockSS.close(r))
    }
  })

  await check("GET /api/events pushes SSE state deltas on PUT /api/names with zero extra connect events", async () => {
    const desk = await createDeskServer({
      port: 0,
      supervise: false,
      stateDir: path.join(tempHome, "state-sse"),
      logDir: path.join(tempHome, "logs"),
      log: () => {},
      activate: () => true,
      openWindow: () => ({ ok: true }),
    })
    const origin = `http://localhost:${desk.port}`
    const events = []
    const req = http.get({ host: "127.0.0.1", port: desk.port, path: "/api/events?client=app" })
    try {
      await new Promise((resolve, reject) => {
        req.on("error", reject)
        req.on("response", (res) => {
          let buf = ""
          res.setEncoding("utf8")
          res.on("data", (chunk) => {
            buf += chunk
            let idx
            while ((idx = buf.indexOf("\n\n")) >= 0) {
              const block = buf.slice(0, idx)
              buf = buf.slice(idx + 2)
              const ev = /^event: (.+)$/m.exec(block)?.[1]
              if (ev) events.push({ event: ev, data: JSON.parse(/^data: (.+)$/m.exec(block)[1]) })
            }
          })
          resolve()
        })
      })
      await sleep(30)
      assert.deepEqual(events, [], "connecting to /api/events emitted unexpected initial event")

      await request(desk.port, {
        method: "PUT",
        pathname: "/api/names",
        headers: { origin },
        body: JSON.stringify({ app: "/proj/sse|3000", name: "Renamed" }),
      })
      await until(() => events.some((e) => e.event === "state" && e.data?.kind === "names"))
    } finally {
      req.destroy()
      await desk.close()
    }
  })

  await check("iconProbe 7-byte overlap scan finds </head> split across 2-byte chunks and caches by origin#pid", async () => {
    let htmlHits = 0
    const splitHtml = Buffer.from('<!doctype html><html><head><link rel="icon" href="/split.svg"></HEAD><body>' + "z".repeat(4096) + "</body></html>")
    const proto = http.createServer((req, res) => {
      if (req.url === "/split.svg") {
        res.writeHead(200, { "content-type": "image/svg+xml" })
        res.end("<svg/>")
        return
      }
      htmlHits += 1
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      // Split into tiny 2-byte chunks so </HEAD> crosses 4 separate chunk boundaries.
      let off = 0
      const pump = () => {
        if (res.destroyed || off >= splitHtml.length) {
          if (!res.destroyed) res.end()
          return
        }
        res.write(splitHtml.subarray(off, off + 2))
        off += 2
        setImmediate(pump)
      }
      pump()
    })
    await new Promise((r) => proto.listen(0, "127.0.0.1", r))
    const pPort = proto.address().port
    fs.mkdirSync(registryDir(), { recursive: true })
    const regFile = path.join(registryDir(), `${pPort}.json`)
    fs.writeFileSync(
      regFile,
      JSON.stringify({ proxyPort: pPort, appPort: 46100, projectRoot: "/tmp/split-icon", url: `http://localhost:${pPort}`, pid: process.pid, startedAt: 1 })
    )
    const desk = await createDeskServer({
      port: 0,
      supervise: false,
      stateDir: path.join(tempHome, "state-icon"),
      logDir: path.join(tempHome, "logs"),
      log: () => {},
      activate: () => true,
      openWindow: () => ({ ok: true }),
    })
    try {
      let icon = null
      await until(async () => {
        const res = await request(desk.port, { pathname: "/api/editors" })
        icon = res.json.editors.find((e) => e.url === `http://localhost:${pPort}`)?.icon ?? null
        return Boolean(icon)
      }, 3000)
      assert.equal(icon, `http://localhost:${pPort}/split.svg`)
      const hitsAfterFound = htmlHits
      await request(desk.port, { pathname: "/api/editors" })
      await sleep(30)
      assert.equal(htmlHits, hitsAfterFound, "iconProbe re-probed cached origin#pid")
    } finally {
      fs.rmSync(regFile, { force: true })
      await desk.close()
      await new Promise((r) => proto.close(r))
    }
  })

  await check("electron-shell.mjs avoids eager shell-page.mjs import and matches DESK_LIGHT.ground", () => {
    const script = `
      import fs from "node:fs"
      const origRead = fs.readFileSync
      let readSymbols = false
      fs.readFileSync = function(p, ...rest) {
        if (String(p).includes("desktop/mac/symbols/")) readSymbols = true
        return origRead.call(this, p, ...rest)
      }
      await import("./desktop/mac/electron-shell.mjs")
      console.log(JSON.stringify({ readSymbols }))
    `
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: REPO_ROOT, encoding: "utf8" })
    assert.deepEqual(JSON.parse(out.trim()), { readSymbols: false }, "electron-shell.mjs eagerly loaded shell-page.mjs symbols")
    const src = fs.readFileSync(path.join(REPO_ROOT, "desktop/mac/electron-shell.mjs"), "utf8")
    const m = src.match(/const LIGHT_GROUND = "([^"]+)"/)
    assert.ok(m, "LIGHT_GROUND missing in electron-shell.mjs")
    assert.equal(m[1], DESK_LIGHT.ground, "LIGHT_GROUND drifted from DESK_LIGHT.ground")
  })

  await check("agent.mjs bootstrap uses short exponential backoff and preserves failure after 10 attempts", async () => {
    const sleeps = []
    let calls = 0
    const agent = deskAgent({
      domain: "gui/501",
      label: "dev.dezzi.desk",
      plistFile: "/tmp/test.plist",
      deskApi: "http://127.0.0.1:1/",
      sleep: async (s) => sleeps.push(s),
      run: (_cmd, argv) => {
        if (argv[0] === "bootout") return { ok: true, out: "" }
        calls += 1
        return calls >= 4 ? { ok: true, out: "" } : { ok: false, out: "Input/output error" }
      },
    })
    await agent.restartAgent({ action: "reload", save: false })
    assert.deepEqual(sleeps, [0.05, 0.1, 0.2])

    // Exhausting all 10 attempts still throws with launchctl output.
    const failSleeps = []
    const failing = deskAgent({
      domain: "gui/501",
      label: "dev.dezzi.desk",
      plistFile: "/tmp/test.plist",
      deskApi: "http://127.0.0.1:1/",
      sleep: async (s) => failSleeps.push(s),
      run: (_cmd, argv) => (argv[0] === "bootout" ? { ok: true, out: "" } : { ok: false, out: "boom" }),
    })
    await assert.rejects(() => failing.restartAgent({ action: "reload", save: false }), /launchctl bootstrap failed: boom/)
    assert.equal(failSleeps.length, 9)
    assert.deepEqual(failSleeps.slice(0, 5), [0.05, 0.1, 0.2, 0.4, 0.5])
  })

  await check("shell-page keyed #tabs preserves DOM nodes across polls, pauses unfocused #boot avatar, and staggers >3 background tabs", async () => {
    const html = shellPage({ repoRoot: REPO_ROOT })
    let poller = null
    let focused = true
    const tabs = [
      { id: "h1", kind: "home" },
      { id: "e1", kind: "editor", url: "http://localhost:4101", name: "app-1", key: "http://localhost:4101#1", app: "/p/1|3001" },
      { id: "e2", kind: "editor", url: "http://localhost:4102", name: "app-2", key: "http://localhost:4102#1", app: "/p/2|3002" },
      { id: "e3", kind: "editor", url: "http://localhost:4103", name: "app-3", key: "http://localhost:4103#1", app: "/p/3|3003" },
      { id: "e4", kind: "editor", url: "http://localhost:4104", name: "app-4", key: "http://localhost:4104#1", app: "/p/4|3004" },
      { id: "e5", kind: "editor", url: "http://localhost:4105", name: "app-5", key: "http://localhost:4105#1", app: "/p/5|3005" },
    ]
    const editors = tabs.slice(1).map((t) => ({ name: t.name, url: t.url, projectRoot: t.app.split("|")[0], appUrl: `http://localhost:${t.app.split("|")[1]}`, page: "/", pid: 1 }))
    const dom = new JSDOM(html, {
      url: "http://localhost:3454/?window=main",
      runScripts: "dangerously",
      beforeParse(window) {
        window.localStorage.setItem("dezzi.desk.tabs.v1", JSON.stringify({ tabs, active: "e1", savedAt: Date.now() }))
        Object.defineProperty(window.document, "hidden", { configurable: true, value: false })
        Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => focused })
        window.matchMedia = () => ({ matches: false, addEventListener() {} })
        const rawSetInterval = window.setInterval.bind(window)
        window.setInterval = (fn, ms) => (ms === 2000 ? ((poller = fn), 0) : rawSetInterval(fn, ms))
        window.EventSource = class { addEventListener() {} close() {} }
        window.fetch = async (u) => {
          const s = String(u)
          if (s.includes("/api/editors")) return { ok: true, status: 200, json: async () => ({ editors }) }
          if (s.includes("/api/names")) return { ok: true, status: 200, json: async () => ({ names: {} }) }
          if (s.includes("/api/apps")) return { ok: true, status: 200, json: async () => ({ archived: [], spellings: {} }) }
          if (s.includes("/api/tabs")) return { ok: true, status: 200, json: async () => ({}) }
          return { ok: true, status: 200, json: async () => ({ ok: true, startScreen: { ready: true, url: "http://localhost:3455" } }) }
        }
      },
    })
    try {
      await sleep(30)
      const doc = dom.window.document
      // 1. Keyed #tabs reconciliation: nodes must stay identical across repeated polls!
      const nodesBefore = [...doc.querySelectorAll("#tabs .tab[data-id]")]
      assert.equal(nodesBefore.length, 6)
      await poller()
      await sleep(15)
      const nodesAfter = [...doc.querySelectorAll("#tabs .tab[data-id]")]
      assert.equal(nodesAfter.length, 6)
      for (let i = 0; i < nodesBefore.length; i += 1) {
        assert.strictEqual(nodesAfter[i], nodesBefore[i], `tab ${i} DOM node was torn down on idle poll`)
      }

      // 2. Tier B active-first stagger: with 4 background editor tabs (> 3), active e1 + home h1 mount immediately,
      // while background e2..e5 are staggered (not all 6 mounted at t=30ms).
      const mountedAtBoot = [...doc.querySelectorAll("#frames iframe")].map((f) => f.dataset.id)
      assert.ok(mountedAtBoot.includes("e1"), "active tab iframe did not mount immediately")
      assert.ok(mountedAtBoot.length < 6, `all ${mountedAtBoot.length} iframes mounted eagerly instead of staggering`)
      // Clicking a staggered background tab mounts it synchronously!
      doc.querySelector('#tabs .tab[data-id="e5"]').click()
      assert.ok(doc.querySelector('#frames iframe[data-id="e5"]'), "clicking staggered tab did not mount it immediately")

      // 3. Unfocused window pauses #boot avatar via data-av-paused, and focus resumes it.
      const av = doc.querySelector("#boot .de-avatar")
      assert.equal(av.hasAttribute("data-av-paused"), false)
      focused = false
      dom.window.dispatchEvent(new dom.window.Event("blur"))
      assert.equal(av.hasAttribute("data-av-paused"), true, "unfocused window did not set data-av-paused")
      focused = true
      dom.window.dispatchEvent(new dom.window.Event("focus"))
      assert.equal(av.hasAttribute("data-av-paused"), false, "refocused window did not clear data-av-paused")
    } finally {
      dom.window.close()
    }
  })
} finally {
  process.env.HOME = prevHome
  fs.rmSync(tempHome, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
