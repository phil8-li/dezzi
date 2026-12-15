/**
 * Cases for the Mac desk: the desk server's routes and refusals, the manifest
 * Chrome's installability check reads, the "Open in Mac app" hand-off (the POST
 * an editor sends, the event stream a window listens on, and what the desk page
 * does with a page it is handed), the LaunchAgent plist and how the launcher
 * reads it, and the installer's dry run.
 *
 * The desk server runs in-process on an ephemeral port with the start-screen
 * supervisor off, and HOME points at a temp directory so the editor registry
 * (runtime/editor-registry.mjs reads os.homedir()) is one this file controls.
 *
 * Skipped, loudly, off macOS. Most of what is checked here is portable — the
 * routes, the refusals, the manifest — but the plist case shells out to
 * `/usr/bin/plutil` to prove the XML this writes is XML launchd will take, and
 * a Linux runner has nothing to answer that with. The suite is named in
 * `npm test` so the macOS legs of CI run it, rather than it being the one
 * subsystem in the repository that nothing runs.
 *
 * Usage: node desktop/mac/test/desk-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

if (process.platform !== "darwin") {
  console.log(
    `\nNot macOS (${process.platform}) — skipping the desk run.\n` +
      "  The desk is a Mac Dock app: a user LaunchAgent and a Chrome-installed web app.\n" +
      "  Its plist case needs /usr/bin/plutil, which only this platform has.\n" +
      "  Run it on a Mac with `node desktop/mac/test/desk-cases.mjs`."
  )
  console.log("\n0 passed, 0 failed")
  process.exit(0)
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAC = path.resolve(HERE, "..")
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "desk-cases-"))
const realHome = os.homedir()
process.env.HOME = tempHome

const { createDeskServer, createOpenQueue, manifest, parseHtmlIcon } = await import("../desk-server.mjs")
const { GLYPHS, cleanTabIcon, isDeskTitle, shellPage } = await import("../shell-page.mjs")
const { APP_FEATURES, findMacChrome, profileChromeCommand } = await import("../chrome-pipe.mjs")
const { buildPlist, LABEL, plistPath } = await import("../launch-agent.mjs")
const { DEFAULT_DESK_PORT, DESK_LABEL, deskPlistPath, deskUrlFromHost, ensureSystemPath } = await import("../../../runtime/mac-desk.mjs")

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

function request(port, { method = "GET", pathname = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: pathname, headers }, (res) => {
      const chunks = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => {
        const body = Buffer.concat(chunks)
        let json = null
        try {
          json = JSON.parse(body.toString("utf8"))
        } catch {
          /* not json */
        }
        resolve({ status: res.statusCode, headers: res.headers, body, json })
      })
    })
    req.on("error", reject)
    req.end(body)
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * matchMedia for the page's cases: no query matches but reduced motion. A
 * fresh launch greets on its boot sheet, keeps the sheet for the greeting and
 * fades it out unless the Mac asks for reduced motion; these cases are about
 * what the sheet says and when, so they run without the greeting, the hold
 * and the fade, and the launch has cases of its own ("the launch").
 */
const stillMotion = (query) => ({ matches: /reduce/.test(query) })

async function until(condition, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("timed out waiting")
    await sleep(10)
  }
}

/**
 * One desk window's event stream, as the page's EventSource would hold it.
 *
 * Resolves once the response headers are in, which is after the route has
 * subscribed: the handler writes its first line and subscribes in one turn.
 */
function stream(port, query = "") {
  return new Promise((resolve, reject) => {
    const events = []
    const req = http.get({ host: "127.0.0.1", port, path: `/api/events${query}` }, (res) => {
      let buffer = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => {
        buffer += chunk
        let end
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          const event = /^event: (.+)$/m.exec(block)?.[1]
          if (event) events.push({ event, data: JSON.parse(/^data: (.+)$/m.exec(block)[1]) })
        }
      })
      resolve({ res, events, close: () => req.destroy() })
    })
    req.on("error", reject)
  })
}

let pickerCalls = 0
const activations = []
const openedWindows = []
const stateDir = path.join(tempHome, "state")
const desk = await createDeskServer({
  port: 0,
  supervise: false,
  logDir: path.join(tempHome, "logs"),
  stateDir,
  log: () => {},
  pickFolder: async () => {
    pickerCalls += 1
    return { cancelled: true }
  },
  // Records instead of launching anything: the real one runs `open` on the app.
  activate: (deskUrl, context) => {
    activations.push({ deskUrl, ...context })
    return true
  },
  // Records instead of starting Chrome.
  openWindow: (url) => {
    openedWindows.push(url)
    return { ok: true }
  },
})
const port = desk.port
const EDITOR = "http://127.0.0.1:3466"
/** A POST the way the editor sends it: JSON as text/plain, from its own origin. */
const post = (payload, headers = {}) =>
  request(port, {
    method: "POST",
    pathname: "/api/open",
    headers: { origin: EDITOR, "content-type": "text/plain;charset=UTF-8", ...headers },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  })
const health = async () => (await request(port, { pathname: "/api/health" })).json

console.log("desk server")

await check("health answers ok with the supervisor disabled", async () => {
  const res = await request(port, { pathname: "/api/health" })
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.startScreen.state, "disabled")
})

await check("shell page is the Dezzi window with a manifest link and WCO strip", async () => {
  const res = await request(port)
  assert.equal(res.status, 200)
  const html = res.body.toString("utf8")
  assert.match(html, /<title>Dezzi<\/title>/)
  assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/)
  assert.match(html, /titlebar-area-width/)
  assert.match(html, /clipboard-read; clipboard-write; fullscreen/)
  assert.equal(res.headers["x-frame-options"], "DENY")
  // Phil had the green dot and editor count taken out of the title bar.
  assert.doesNotMatch(html, /id="status"/)
})

await check("a framed app gets the Mac's color scheme, not the shell's dark", async () => {
  // A frame's prefers-color-scheme is its iframe element's color-scheme. Inheriting the shell's `dark` made every app
  // here read "dark" on a light Mac, so an app that follows the system never went light.
  const html = (await request(port)).body.toString("utf8")
  assert.match(html, /:root \{[^}]*color-scheme: dark;/)
  assert.match(html, /\.frames iframe \{[^}]*color-scheme: light dark;[^}]*\}/)
})

await check("every glyph in the strip comes from symbols/ at the 20px title-bar size", async () => {
  // Each is a file in symbols/, copied unchanged: one path, at the 20px optical size.
  const symbols = path.join(MAC, "symbols")
  for (const name of Object.keys(GLYPHS)) {
    const svg = fs.readFileSync(path.join(symbols, `${name}.svg`), "utf8")
    assert.match(svg, /viewBox="0 -960 960 960"/, name)
    assert.match(svg, /width="20"/, `${name} is not the 20px optical size`)
    assert.equal(svg.match(/<path /g).length, 1, `${name} draws more than one path`)
  }
  // The header's buttons, and the tab glyphs the script carries as JSON strings.
  const html = (await request(port)).body.toString("utf8").replace(/\\"/g, '"')
  // The boot sheet's avatar is a drawing, not a strip glyph (its own cases are under "the launch").
  const svgs = (html.match(/<svg\b[^>]*>/g) ?? []).filter((svg) => !svg.includes('class="de-avatar"'))
  assert.ok(svgs.length >= 6, `expected the strip's 6 glyphs, found ${svgs.length}`)
  for (const svg of svgs) {
    assert.ok(svg.includes('viewBox="0 -960 960 960"') && svg.includes('fill="currentColor"'), `${svg} is not a title-bar glyph`)
    assert.match(svg, /width="(16|20)"/, `${svg}: 20px in a button, 16px inside a tab`)
  }
})

await check("the desk serves its page and the offline page in the accent and theme stored in appearance", async () => {
  const { writeAccent, writeDeskTheme, readDeskTheme } = await import("../../../runtime/appearance.mjs")
  const { readEntries, mergeEntries } = await import("../../../runtime/app-storage.mjs")
  const hadEntry = readEntries().find((item) => item.key === "dezzi.appearance")
  try {
    assert.equal(writeAccent("violet"), true)
    const page = (await request(port)).body.toString("utf8")
    assert.match(page, /<html lang="en" data-de-accent="violet" style="--de-av-k50:/)
    const offline = (await request(port, { pathname: "/offline.html" })).body.toString("utf8")
    assert.match(offline, /<html lang="en" data-de-accent="violet" style="--de-av-k50:/)
    // Stored Mac-app theme renders directly on <html> with matching theme-color meta.
    assert.equal(writeDeskTheme("dark"), true)
    assert.equal(readDeskTheme(), "dark")
    const darkPage = (await request(port)).body.toString("utf8")
    assert.match(darkPage, /<html lang="en" data-de-theme="dark" data-de-accent="violet" style="--de-av-k50:/)
    assert.match(darkPage, /<meta name="theme-color" content="#1a1a1a">/)
    const darkOffline = (await request(port, { pathname: "/offline.html" })).body.toString("utf8")
    assert.match(darkOffline, /<html lang="en" data-de-theme="dark" data-de-accent="violet" style="--de-av-k50:/)
    assert.doesNotMatch(darkOffline, /@media \(prefers-color-scheme: light\)/)
    // An id the list does not know is the default.
    assert.equal(writeAccent("mauve"), true)
    assert.match((await request(port)).body.toString("utf8"), /<html lang="en" data-de-theme="dark" style="--de-av-k50:#f2f6ff;/)
    assert.equal(writeDeskTheme("sepia"), false)
  } finally {
    if (hadEntry) mergeEntries([{ key: "dezzi.appearance", value: hadEntry.value, updatedAt: Date.now() + 1000 }])
    else mergeEntries([{ key: "dezzi.appearance", value: null, deleted: true, updatedAt: Date.now() + 1000 }])
  }
})

await check("manifest meets Chrome installability", async () => {
  const res = await request(port, { pathname: "/manifest.webmanifest" })
  assert.equal(res.status, 200)
  assert.match(res.headers["content-type"], /application\/manifest\+json/)
  const m = res.json
  assert.deepEqual(m, manifest())
  assert.equal(m.id, "/")
  assert.equal(m.name, "Dezzi")
  assert.ok(m.short_name)
  assert.equal(m.start_url, "/")
  assert.equal(m.scope, "/")
  assert.equal(m.display, "standalone")
  assert.deepEqual(m.display_override, ["window-controls-overlay"])
  assert.equal(m.theme_color, "#1a1a1a")
  assert.equal(m.background_color, "#1a1a1a")
  const sizes = m.icons.filter((i) => i.type === "image/png").map((i) => Number(i.sizes.split("x")[0]))
  assert.ok(sizes.some((s) => s >= 192), "needs a >=192 PNG")
  assert.ok(sizes.includes(512), "needs a 512 PNG")
  assert.ok(m.icons.some((i) => i.purpose === "maskable"), "needs a maskable icon")
})

await check("every manifest icon is served as a real PNG of the stated size", async () => {
  for (const icon of manifest().icons) {
    const res = await request(port, { pathname: icon.src })
    assert.equal(res.status, 200, icon.src)
    assert.equal(res.headers["content-type"], "image/png")
    assert.equal(res.body.subarray(1, 4).toString("latin1"), "PNG", `${icon.src} is not a PNG`)
    const width = res.body.readUInt32BE(16)
    const height = res.body.readUInt32BE(20)
    assert.equal(`${width}x${height}`, icon.sizes, icon.src)
  }
})

await check("the tab icon is the start screen's favicon, served as SVG", async () => {
  // make-icons.mjs copies runtime/favicon.svg here; an edit to only one of them would drift.
  const favicon = fs.readFileSync(path.join(MAC, "..", "..", "runtime", "favicon.svg"), "utf8")
  assert.equal(fs.readFileSync(path.join(MAC, "icons", "mark.svg"), "utf8"), favicon)
  const res = await request(port, { pathname: "/icons/mark.svg" })
  assert.equal(res.status, 200)
  assert.equal(res.headers["content-type"], "image/svg+xml")
  assert.equal(res.body.toString("utf8"), favicon)
})

await check("service worker and offline page are served", async () => {
  const sw = await request(port, { pathname: "/sw.js" })
  assert.equal(sw.status, 200)
  assert.match(sw.headers["content-type"], /javascript/)
  assert.match(sw.body.toString(), /offline\.html/)
  const offline = await request(port, { pathname: "/offline.html" })
  assert.equal(offline.status, 200)
  assert.match(offline.body.toString(), /install\.mjs --start/)
})

await check("refuses a foreign Host header", async () => {
  const res = await request(port, { pathname: "/api/health", headers: { host: "evil.example" } })
  assert.equal(res.status, 403)
})

await check("refuses a foreign Origin", async () => {
  const res = await request(port, { pathname: "/api/editors", headers: { origin: "https://evil.example" } })
  assert.equal(res.status, 403)
})

await check('refuses Origin "null" (sandboxed iframe, data: URL)', async () => {
  const res = await request(port, { pathname: "/api/health", headers: { origin: "null" } })
  assert.equal(res.status, 403)
})

await check("accepts a loopback Origin", async () => {
  const res = await request(port, { pathname: "/api/health", headers: { origin: `http://localhost:${port}` } })
  assert.equal(res.status, 200)
})

await check("editors: empty registry is an empty list", async () => {
  const res = await request(port, { pathname: "/api/editors" })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, { editors: [] })
})

await check("editors: live entries are normalized, dead ones swept", async () => {
  const dir = path.join(tempHome, ".local", "state", "dezzi", "editors")
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, "4100.json"),
    JSON.stringify({ proxyPort: 4100, packageName: "demo-app", projectRoot: "/tmp/demo-app", url: "http://127.0.0.1:4100", pid: process.pid, startedAt: 1 })
  )
  fs.writeFileSync(
    path.join(dir, "4200.json"),
    JSON.stringify({ proxyPort: 4200, projectRoot: "/tmp/no-name", pid: process.pid, startedAt: 2 })
  )
  // A pid that cannot exist.
  fs.writeFileSync(path.join(dir, "4300.json"), JSON.stringify({ proxyPort: 4300, pid: 2 ** 31 - 2 }))
  const res = await request(port, { pathname: "/api/editors" })
  assert.equal(res.status, 200)
  assert.deepEqual(
    res.json.editors.map(({ name, url, projectRoot, pid }) => ({ name, url, projectRoot, pid })),
    [
      // On localhost, the host name editors are opened on, whichever spelling
      // the registry entry used.
      { name: "demo-app", url: "http://localhost:4100", projectRoot: "/tmp/demo-app", pid: process.pid },
      { name: "no-name", url: "http://localhost:4200", projectRoot: "/tmp/no-name", pid: process.pid },
    ]
  )
  // Nothing reads them: every entry the registry returns is alive.
  assert.ok(res.json.editors.every((e) => !("alive" in e) && !("startedAt" in e)), "the list carries fields nobody reads")
  assert.equal(fs.existsSync(path.join(dir, "4300.json")), false, "dead entry should be swept")
})

await check("pick-folder refuses GET without opening a dialog", async () => {
  const res = await request(port, { pathname: "/api/pick-folder" })
  assert.equal(res.status, 405)
  assert.equal(pickerCalls, 0)
})

await check("pick-folder POST from a foreign Origin is refused before the dialog", async () => {
  const res = await request(port, { method: "POST", pathname: "/api/pick-folder", headers: { origin: "https://evil.example" } })
  assert.equal(res.status, 403)
  assert.equal(pickerCalls, 0)
})

await check("pick-folder POST from an editor origin is refused before the dialog", async () => {
  // Any loopback page could raise a native dialog with a preflight-free POST.
  const res = await request(port, { method: "POST", pathname: "/api/pick-folder", headers: { origin: "http://localhost:3466" } })
  assert.equal(res.status, 403)
  assert.equal(pickerCalls, 0)
})

await check("pick-folder POST reports a cancelled dialog", async () => {
  const res = await request(port, { method: "POST", pathname: "/api/pick-folder" })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, { cancelled: true })
  assert.equal(pickerCalls, 1)
})

await check("the desk keeps a copy of the window's tabs, written only by the desk page on either host name", async () => {
  const empty = await request(port, { pathname: "/api/tabs" })
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.json, {})
  const tabs = { tabs: [{ id: "h1", kind: "home" }, { id: "a", kind: "editor", url: "http://localhost:4101", junk: 1 }], active: "a", dismissed: [] }
  const put = (body, origin) =>
    request(port, { method: "PUT", pathname: "/api/tabs", headers: origin ? { origin } : {}, body: JSON.stringify(body) })
  assert.equal((await put(tabs, "http://localhost:4101")).status, 403, "an editor rewrote the window's tabs")
  assert.equal((await put({ nope: 1 }, `http://localhost:${port}`)).status, 400)
  assert.equal((await put(tabs, `http://127.0.0.1:${port}`)).status, 200, "the page on its old origin could not save")
  assert.equal((await put(tabs, `http://localhost:${port}`)).status, 200)
  const back = (await request(port, { pathname: "/api/tabs" })).json
  assert.deepEqual(back.tabs.map((t) => t.id), ["h1", "a"])
  assert.equal(back.tabs[1].junk, undefined)
  assert.equal(back.active, "a")
  // In the app's own folder, not in a project.
  assert.ok(fs.existsSync(path.join(stateDir, "desk-tabs.json")))
})

await check("the desk keeps the names given to apps' tabs, written only by the desk page", async () => {
  const put = (body, origin = `http://localhost:${port}`) =>
    request(port, { method: "PUT", pathname: "/api/names", headers: { origin }, body: JSON.stringify(body) })
  assert.deepEqual((await request(port, { pathname: "/api/names" })).json, { names: {} })
  assert.equal((await put({ app: "/p/shop", name: "Checkout" }, "http://localhost:4101")).status, 403, "an editor renamed a tab")
  assert.equal((await put({ name: "No app" })).status, 400)
  assert.deepEqual((await put({ app: "/p/shop", name: "  Checkout v2  " })).json, { names: { "/p/shop": "Checkout v2" } })
  assert.equal((await put({ app: "/p/docs", name: "x".repeat(200) })).json.names["/p/docs"].length, 80)
  // An empty name gives the tab back its folder's name.
  assert.deepEqual((await put({ app: "/p/docs", name: "" })).json, { names: { "/p/shop": "Checkout v2" } })
  assert.deepEqual((await request(port, { pathname: "/api/names" })).json, { names: { "/p/shop": "Checkout v2" } })
  assert.ok(fs.existsSync(path.join(stateDir, "desk-names.json")))
  await put({ app: "/p/shop", name: "" })
})

await check("the desk keeps each window's tabs apart, forgets a window that is gone, and lists them all", async () => {
  const put = (body) => request(port, { method: "PUT", pathname: "/api/tabs", headers: { origin: `http://localhost:${port}` }, body: JSON.stringify(body) })
  assert.equal((await put({ window: "wab12", tabs: [{ id: "x", kind: "home" }], active: "x", savedAt: 5, closedAt: 9 })).status, 200)
  assert.equal((await put({ window: "../evil", tabs: [] })).status, 400, "a window id that is not one was saved")
  const one = (await request(port, { pathname: "/api/tabs?window=wab12" })).json
  assert.deepEqual(one.tabs.map((t) => t.id), ["x"])
  assert.equal(one.closedAt, 9)
  // The main window's copy is still the one the bare route answers with.
  assert.deepEqual((await request(port, { pathname: "/api/tabs" })).json.tabs.map((t) => t.id), ["h1", "a"])
  assert.deepEqual(Object.keys((await request(port, { pathname: "/api/tabs?all=1" })).json.windows).sort(), ["main", "wab12"])
  // A save that arrives after a newer one is dropped.
  assert.equal((await put({ window: "wab12", tabs: [{ id: "old", kind: "home" }], active: "old", savedAt: 4 })).status, 200)
  assert.deepEqual((await request(port, { pathname: "/api/tabs?window=wab12" })).json.tabs.map((t) => t.id), ["x"])
  assert.equal((await put({ window: "wab12", gone: true, savedAt: 20 })).status, 200)
  assert.deepEqual((await request(port, { pathname: "/api/tabs?window=wab12" })).json, {})
  assert.deepEqual(Object.keys((await request(port, { pathname: "/api/tabs?all=1" })).json.windows), ["main"])
  // The list says when the window went, for a page that still holds a copy of it.
  assert.deepEqual((await request(port, { pathname: "/api/tabs?all=1" })).json.gone, { wab12: 20 })
  // Found in the real app: a window's last save landed after the note that it
  // was gone, and the window came back on the next launch.
  assert.equal((await put({ window: "wab12", tabs: [{ id: "x", kind: "home" }], active: "x", savedAt: 19 })).status, 200)
  assert.deepEqual(Object.keys((await request(port, { pathname: "/api/tabs?all=1" })).json.windows), ["main"], "a late save brought a closed window back")
  // A newer window on the same id is a window again.
  assert.equal((await put({ window: "wab12", tabs: [{ id: "y", kind: "home" }], active: "y", savedAt: 30 })).status, 200)
  assert.deepEqual((await request(port, { pathname: "/api/tabs?window=wab12" })).json.tabs.map((t) => t.id), ["y"])
  await put({ window: "wab12", gone: true, savedAt: 31 })
})

await check("a file from before there were several windows is the main window's", async () => {
  const file = path.join(stateDir, "desk-tabs.json")
  const was = fs.readFileSync(file, "utf8")
  try {
    fs.writeFileSync(file, JSON.stringify({ tabs: [{ id: "old", kind: "home" }], active: "old" }))
    assert.deepEqual((await request(port, { pathname: "/api/tabs" })).json.tabs.map((t) => t.id), ["old"])
    assert.deepEqual(Object.keys((await request(port, { pathname: "/api/tabs?all=1" })).json.windows), ["main"])
  } finally {
    fs.writeFileSync(file, was)
  }
})

await check("cleanTabIcon and PUT /api/tabs normalize safe favicons and strip unsafe, oversized, or desk-origin values", async () => {
  const deskOrig = `http://localhost:${port}`
  assert.equal(cleanTabIcon("http://127.0.0.1:3494/images/logos/adk.svg", { deskOrigin: deskOrig }), "http://localhost:3494/images/logos/adk.svg")
  assert.equal(cleanTabIcon("https://www.gstatic.com/vertexaisearch/images/gmblue_dev_favicon.svg", { deskOrigin: deskOrig }), "https://www.gstatic.com/vertexaisearch/images/gmblue_dev_favicon.svg")
  assert.equal(cleanTabIcon("data:image/svg+xml;utf8,<svg/>", { deskOrigin: deskOrig }), "data:image/svg+xml;utf8,<svg/>")
  assert.equal(cleanTabIcon("javascript:alert(1)", { deskOrigin: deskOrig }), undefined)
  assert.equal(cleanTabIcon("file:///etc/passwd", { deskOrigin: deskOrig }), undefined)
  assert.equal(cleanTabIcon("data:text/html,<script>alert(1)</script>", { deskOrigin: deskOrig }), undefined)
  assert.equal(cleanTabIcon("blob:http://localhost:3494/abc", { deskOrigin: deskOrig }), undefined)
  assert.equal(cleanTabIcon(`${deskOrig}/api/events`, { deskOrigin: deskOrig }), undefined)
  assert.equal(cleanTabIcon(`http://127.0.0.1:${port}/api/events`, { deskOrigin: deskOrig }), undefined)

  const put = await request(port, {
    method: "PUT",
    pathname: "/api/tabs",
    headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
    body: JSON.stringify({
      window: "wicon",
      savedAt: Date.now(),
      tabs: [
        { id: "h", kind: "home", icon: "https://example.com/nope.png" },
        { id: "a", kind: "editor", url: "http://localhost:4101", name: "shop", icon: "http://127.0.0.1:4101/logo.svg" },
        { id: "b", kind: "editor", url: "http://localhost:4102", name: "evil", icon: "javascript:alert(1)" },
        { id: "c", kind: "editor", url: "http://localhost:4103", name: "self", icon: `${deskOrig}/api/events` },
      ],
      active: "a",
    }),
  })
  assert.equal(put.status, 200)
  assert.equal(put.json.tabs[0].icon, undefined, "Home tabs never keep an icon")
  assert.equal(put.json.tabs[1].icon, "http://localhost:4101/logo.svg")
  assert.equal(put.json.tabs[2].icon, undefined, "javascript: icon was saved")
  assert.equal(put.json.tabs[3].icon, undefined, "desk-origin icon was saved")
  await request(port, {
    method: "PUT",
    pathname: "/api/tabs",
    headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
    body: JSON.stringify({ window: "wicon", gone: true, savedAt: Date.now() + 1000 }),
  })
})

await check("parseHtmlIcon and GET /api/editors capture static <head> favicons for background tabs without loading their iframes", async () => {
  const html = `<!doctype html><html><head>
    <!-- <link rel="icon" href="/commented.svg"> -->
    <link id="favicon" rel="icon" type="image/svg+xml"
      href="assets/brand/adk-logo.svg" />
    <link rel="icon" href="assets/brand/icon-192.png" sizes="192x192" type="image/png">
  </head><body></body></html>`
  assert.equal(
    parseHtmlIcon(html, "http://localhost:3514/redesign/u1/?look=7", `http://localhost:${port}`),
    "http://localhost:3514/redesign/u1/assets/brand/adk-logo.svg"
  )
  assert.equal(
    parseHtmlIcon(`<head><link rel="icon" href="http://localhost:${port}/api/events"></head>`, "http://localhost:3514/", `http://localhost:${port}`),
    null
  )

  const proto = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(`<!doctype html><html><head><link rel="icon" type="image/svg+xml" href="/brand/logo.svg"></head><body>hi</body></html>`)
  })
  await new Promise((r) => proto.listen(0, "127.0.0.1", r))
  const pPort = proto.address().port
  const dir = path.join(tempHome, ".local", "state", "dezzi", "editors")
  const regFile = path.join(dir, `${pPort}.json`)
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      regFile,
      JSON.stringify({ proxyPort: pPort, packageName: "bg-proto", projectRoot: "/tmp/bg-proto", url: `http://127.0.0.1:${pPort}`, pid: process.pid, startedAt: 1 })
    )
    // First GET starts the non-blocking background probe; a later GET returns the discovered icon.
    await request(port, { pathname: "/api/editors" })
    let found = null
    await until(async () => {
      const res = await request(port, { pathname: "/api/editors" })
      found = res.json.editors.find((e) => e.url === `http://localhost:${pPort}`)?.icon ?? null
      return Boolean(found)
    }, 3000)
    assert.equal(found, `http://localhost:${pPort}/brand/logo.svg`)
  } finally {
    try { fs.unlinkSync(regFile) } catch {}
    await new Promise((r) => proto.close(r))
  }
})

await check("the desk page, and only the desk page, can ask the desk to open a saved window", async () => {
  const open = (body, origin) =>
    request(port, { method: "POST", pathname: "/api/windows/open", headers: origin ? { origin } : {}, body: JSON.stringify(body) })
  assert.equal((await open({ window: "wab12" }, "http://localhost:4101")).status, 403)
  assert.equal((await open({ window: "javascript:alert(1)" }, `http://localhost:${port}`)).status, 400)
  assert.deepEqual(openedWindows, [])
  const res = await open({ window: "wab12" }, `http://localhost:${port}`)
  assert.equal(res.status, 200)
  assert.deepEqual(openedWindows, [`http://localhost:${port}/?window=wab12`])
})

await check("the desk answers on localhost and hands out a localhost address", async () => {
  assert.equal(desk.url, `http://localhost:${port}`)
  const res = await request(port, { pathname: "/api/health", headers: { host: `localhost:${port}` } })
  assert.equal(res.status, 200)
})

await check("unknown routes are 404", async () => {
  const res = await request(port, { pathname: "/nope" })
  assert.equal(res.status, 404)
})

console.log("open in Mac app")

await check("health says whether the app is installed and how many windows listen", async () => {
  // HOME is a temp directory here, so there is no app shim in it.
  assert.deepEqual((await health()).app, { installed: false, windows: 0 })
})

await check("a preflight from an editor origin allows the POST", async () => {
  const res = await request(port, {
    method: "OPTIONS",
    pathname: "/api/open",
    headers: { origin: EDITOR, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
  })
  assert.equal(res.status, 204)
  assert.equal(res.headers["access-control-allow-origin"], EDITOR)
  assert.equal(res.headers["access-control-allow-methods"], "POST")
  assert.match(res.headers["access-control-allow-headers"], /content-type/)
})

await check("open refuses a foreign Origin before it reads the body or raises the app", async () => {
  const res = await post({ url: `${EDITOR}/studio` }, { origin: "https://evil.example" })
  assert.equal(res.status, 403)
  assert.equal(res.headers["access-control-allow-origin"], undefined)
  assert.equal(activations.length, 0)
})

await check("open refuses anything that is not a page on this Mac, in a sentence the editor can read", async () => {
  for (const [url, sentence] of [
    ["https://example.com/", /Only pages on this Mac/],
    ["http://127.0.0.1.evil.test/", /Only pages on this Mac/],
    ["file:///etc/passwd", /Only http pages/],
    ["javascript:alert(1)", /Only http pages/],
    [`http://127.0.0.1:${port}/`, /own page/],
    ["not a url", /full URL/],
  ]) {
    const res = await post({ url })
    assert.equal(res.status, 400, url)
    assert.match(res.json.error, sentence, url)
    assert.equal(res.headers["access-control-allow-origin"], EDITOR, `the editor cannot read the refusal of ${url}`)
  }
  const garbled = await post("{nope")
  assert.equal(garbled.status, 400)
  assert.match(garbled.json.error, /JSON/)
  assert.equal(garbled.headers["access-control-allow-origin"], EDITOR)
  assert.equal(activations.length, 0, "a refused page raised the app")
})

await check("open answers GET with the method it takes", async () => {
  const res = await request(port, { pathname: "/api/open" })
  assert.equal(res.status, 405)
  assert.match(res.json.error, /accepts POST only/)
})

await check("with no window up, the page is held, the app is raised, and the first window takes it once", async () => {
  const res = await post({ url: "http://localhost:3466/studio?tab=agents" })
  assert.equal(res.status, 200)
  assert.equal(res.headers["access-control-allow-origin"], EDITOR)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.delivered, 0)
  assert.equal(res.json.launched, true)
  // One spelling of this machine: localhost, which apps treat as their dev host.
  assert.equal(res.json.url, "http://localhost:3466/studio?tab=agents")
  // The window is on localhost, the site of the editors it frames.
  assert.deepEqual(activations, [{ deskUrl: `http://localhost:${port}`, listening: 0 }])
  const first = await stream(port, "?client=app")
  await until(() => first.events.length === 1)
  assert.equal(first.events[0].event, "open-url")
  assert.equal(first.events[0].data.url, "http://localhost:3466/studio?tab=agents")
  const second = await stream(port, "?client=app")
  await sleep(50)
  assert.equal(second.events.length, 0, "a held page was handed out twice")
  first.close()
  second.close()
  await until(async () => (await health()).app.windows === 0)
})

await check("a window that is up gets the page at once, and activate:false raises nothing", async () => {
  const window = await stream(port, "?client=app")
  const before = activations.length
  const quiet = await post({ url: `${EDITOR}/studio`, activate: false })
  assert.equal(quiet.json.delivered, 1)
  assert.equal(quiet.json.launched, false)
  assert.equal(activations.length, before)
  await until(() => window.events.length === 1)
  assert.equal(window.events[0].data.url, "http://localhost:3466/studio")
  // Raising is the default, and it is told a window is already listening.
  await post({ url: `${EDITOR}/other` })
  assert.deepEqual(activations.at(-1), { deskUrl: `http://localhost:${port}`, listening: 1 })
  window.close()
  await until(async () => (await health()).app.windows === 0)
})

await check("the app's windows take a page ahead of a desk page open in a browser tab", async () => {
  const tab = await stream(port, "?client=tab")
  const app = await stream(port, "?client=app")
  assert.equal((await health()).app.windows, 2)
  const res = await post({ url: `${EDITOR}/`, activate: false })
  assert.equal(res.json.delivered, 1)
  await until(() => app.events.length === 1)
  await sleep(50)
  assert.equal(tab.events.length, 0, "the browser tab took the page as well")
  app.close()
  await until(async () => (await health()).app.windows === 1)
  // With no app window left, the tab is the window there is.
  await post({ url: `${EDITOR}/`, activate: false })
  await until(() => tab.events.length === 1)
  tab.close()
})

// The query key was `?window=`, which on every other route names a window id.
// A page served before the rename still says it, until the version reload.
await check("a window that still says ?window=app is taken for an app window", async () => {
  const tab = await stream(port, "?client=tab")
  const old = await stream(port, "?window=app")
  const res = await post({ url: `${EDITOR}/`, activate: false })
  assert.equal(res.json.delivered, 1)
  await until(() => old.events.length === 1)
  await sleep(50)
  assert.equal(tab.events.length, 0, "the old app window was taken for a browser tab")
  old.close()
  tab.close()
  await until(async () => (await health()).app.windows === 0)
})

await check("a held page expires instead of ambushing a later launch", async () => {
  const handoff = createOpenQueue({ maxAgeMs: 30 })
  handoff.request("http://127.0.0.1:3466/old")
  await sleep(60)
  handoff.request("http://127.0.0.1:3466/new")
  const writes = []
  const off = handoff.subscribe({ write: (chunk) => writes.push(chunk) })
  assert.equal(writes.length, 1)
  assert.match(writes[0], /^event: open-url\ndata: \{.*"url":"http:\/\/127\.0\.0\.1:3466\/new"/)
  assert.doesNotMatch(writes[0], /\/old/)
  off()
})

// The start screen runs an editor per app; the installer saves them for resume.
await check("health lists every editor the start screen runs", async () => {
  const running = [
    { id: "a", state: "ready", name: "shop", appUrl: "http://localhost:5173", appPort: 5173, projectRoot: "/p/shop", packageName: "web", url: "http://localhost:3456/cart" },
    { id: "b", state: "starting", name: "docs", appUrl: "http://localhost:5174", appPort: 5174, projectRoot: "/p/docs", packageName: "web", url: null },
  ]
  const screen = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify({ ready: false, url: null, editing: null, stopped: null, editors: running }))
  })
  await new Promise((resolve) => screen.listen(0, "127.0.0.1", resolve))
  const supervised = await createDeskServer({
    port: 0,
    startScreenPort: screen.address().port,
    logDir: path.join(tempHome, "logs"),
    log: () => {},
    activate: () => true,
  })
  try {
    const res = await request(supervised.port, { pathname: "/api/health" })
    assert.equal(res.json.startScreen.ready, true)
    assert.deepEqual(res.json.startScreen.editors, running)
    // Someone else's start screen: answering, and not the desk's to restart.
    assert.equal(res.json.startScreen.state, "external")
    assert.equal(res.json.startScreen.owned, false)
    assert.equal(res.json.startScreen.pid, null)
    assert.equal("editing" in res.json.startScreen, false, "health still carries the one-editor field nobody reads")
  } finally {
    await supervised.close()
    await new Promise((resolve) => screen.close(resolve))
  }
})

// The start screen owns the update (runtime/updater.mjs); the desk relays it
// so the title bar can offer it while no Home tab is open.
await check("health relays the start screen's update status, and the commit the desk runs", async () => {
  const update = { state: "available", behind: 3, changes: [] }
  const screen = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json")
    if (req.url === "/api/update") return res.end(JSON.stringify(update))
    res.end(JSON.stringify({ ready: false, url: null, editing: null, stopped: null, editors: [] }))
  })
  await new Promise((resolve) => screen.listen(0, "127.0.0.1", resolve))
  const supervised = await createDeskServer({ port: 0, startScreenPort: screen.address().port, logDir: path.join(tempHome, "logs"), log: () => {} })
  try {
    const res = await request(supervised.port, { pathname: "/api/health" })
    assert.deepEqual(res.json.startScreen.update, update)
    assert.match(res.json.version, /^[0-9a-f]{40}$/, "the desk runs from this checkout, so it knows its commit")
    const page = await request(supervised.port, { pathname: "/" })
    assert.ok(page.body.toString("utf8").includes(`const VERSION = "${res.json.version}"`), "the window knows which commit served it")
  } finally {
    await supervised.close()
    await new Promise((resolve) => screen.close(resolve))
  }
})

console.log("starting a stopped tab's editor")

/**
 * A desk whose start screen is a fake on an ephemeral port, for
 * POST /api/editors/start. The fake answers the supervisor's probe (so the
 * desk takes it for someone else's start screen and spawns none) and records
 * every other request. `folder` is its /api/app-folder answer, `start(body)`
 * its /api/start answer as [status, body], `status(id, n)` its answer to the
 * n-th /api/status?id= ask, `running` its list of editors, and `hang(path)`
 * picks the requests it takes and never answers. The desk gives each of its
 * requests to the start screen 150 ms. The desk runs from an empty folder, so
 * a supervisor that did try to spawn a start screen would find no cli.mjs.
 */
async function editorStartRig({ folder = { project: null }, start = () => [200, { ok: true, id: null, existing: true, url: "http://localhost:3460/" }], status = () => ({ ready: false, editing: null, stopped: null }), running = [], hang = () => false, drop = () => false, other = () => undefined, delay = () => 0, deskOptions = {} } = {}) {
  const calls = []
  const asked = new Map()
  const screen = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const url = new URL(req.url, "http://127.0.0.1")
    const answer = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === "/api/update") return answer(200, { state: "off" })
    if (url.pathname === "/api/status" && !url.searchParams.has("id")) return answer(200, { ready: false, url: null, editing: null, stopped: null, editors: running })
    const text = Buffer.concat(chunks).toString("utf8")
    calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: text ? JSON.parse(text) : null })
    if (hang(url.pathname)) return
    // A start screen that went away under the ask: the connection breaks.
    if (drop(url.pathname)) return req.socket.destroy()
    if (url.pathname === "/api/app-folder") return answer(200, typeof folder === "function" ? folder(url.searchParams.get("url")) : folder)
    if (url.pathname === "/api/start" && req.method === "POST") return answer(...start(text ? JSON.parse(text) : null))
    if (url.pathname === "/api/status") {
      const id = url.searchParams.get("id")
      asked.set(id, (asked.get(id) ?? 0) + 1)
      return answer(200, status(id, asked.get(id)))
    }
    const wait = delay(url.pathname)
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    const extra = other(url.pathname, text ? JSON.parse(text) : null, { method: req.method, query: Object.fromEntries(url.searchParams) })
    if (extra) return answer(...extra)
    answer(404, { error: "No start screen route" })
  })
  await new Promise((resolve) => screen.listen(0, "127.0.0.1", resolve))
  const desk = await createDeskServer({
    port: 0,
    startScreenPort: screen.address().port,
    repoRoot: fs.mkdtempSync(path.join(tempHome, "no-checkout-")),
    logDir: path.join(tempHome, "logs"),
    stateDir: path.join(tempHome, "rig-state"),
    log: () => {},
    activate: () => true,
    editorStartWait: { totalMs: 300, stepMs: 20 },
    editorStartTimeoutMs: 150,
    ...deskOptions,
  })
  return {
    desk,
    calls,
    // What the desk asked the start screen for an editor, without its own probes.
    asks: () => calls.map((c) => `${c.method} ${c.path}`),
    ask: (body, headers = {}) =>
      request(desk.port, { method: "POST", pathname: "/api/editors/start", headers, body: typeof body === "string" ? body : JSON.stringify(body) }),
    async close() {
      await desk.close()
      screen.closeAllConnections()
      await new Promise((resolve) => screen.close(resolve))
    },
  }
}

/*
 * A port an app answers on, as a dev server would. Each caller is let go at
 * once, not half-closed: a running start screen probes every listening
 * loopback port, and a probe socket that never hangs up its side kept a
 * half-closed one, and this server's close, open past the suite's timeout.
 */
async function appListening() {
  const app = net.createServer((socket) => socket.destroy())
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
  return { port: app.address().port, close: () => new Promise((resolve) => app.close(resolve)) }
}

await check("starting an editor is refused for a foreign origin and for an editor origin, before the start screen is asked", async () => {
  const rig = await editorStartRig()
  const app = await appListening()
  try {
    const body = { app: `/p/shop|${app.port}` }
    const foreign = await rig.ask(body, { origin: "http://evil.example" })
    assert.equal(foreign.status, 403)
    const editor = await rig.ask(body, { origin: "http://127.0.0.1:3466" })
    assert.equal(editor.status, 403)
    assert.deepEqual(editor.json, { error: "Only the desk page starts editors" })
    assert.deepEqual(rig.asks(), [], "the start screen was asked")
    assert.equal((await request(rig.desk.port, { pathname: "/api/editors/start" })).status, 405)
  } finally {
    await app.close()
    await rig.close()
  }
})

await check("starting an editor for an app that is not a folder and a port is refused in a sentence", async () => {
  const rig = await editorStartRig()
  try {
    for (const app of [undefined, "", "/p/shop", "p/shop|3000", "/p/shop|0", "/p/shop|70000", "/p/shop|30a0", "/p/shop|"]) {
      const res = await rig.ask(app === undefined ? {} : { app })
      assert.equal(res.status, 400, `${JSON.stringify(app)} was taken`)
      assert.match(res.json.error, /^[A-Z].*\.$/, "the refusal is not one plain sentence")
    }
    assert.deepEqual(rig.asks(), [])
  } finally {
    await rig.close()
  }
})

await check("an app that is not running starts no editor and says where to start it", async () => {
  const rig = await editorStartRig()
  try {
    const free = await freePort()
    // A folder name that holds the separator: the port is after the last one.
    const res = await rig.ask({ app: `/p/a|b|${free}` })
    assert.equal(res.status, 200)
    assert.deepEqual(res.json, { state: "not-running", address: `localhost:${free}` })
    assert.equal(rig.asks().includes("POST /api/start"), false, "an editor was started against a dead port")
  } finally {
    await rig.close()
  }
})

/*
 * Roadmap 4.2: a dev script edited to another port left the tab on the old
 * one, where the desk answered "not running" about an app that was running.
 * The start screen's running apps are read first, and the tab follows its
 * own folder to one new port (runtime/port-rebind.mjs); a copy of the same
 * template on another port is never followed.
 */
await check("a stopped tab whose app moved to another port is told its app on the new port; a copy of the same template is not followed", async () => {
  const { findPrototype, prototypeKey, rememberPrototype } = await import("../../../runtime/prototypes.mjs")
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-moved-")))
  const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-copy-")))
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "shop" }))
  fs.writeFileSync(path.join(copy, "package.json"), JSON.stringify({ name: "shop" }))
  const app = await appListening()
  const free = await freePort()
  rememberPrototype({ projectRoot: folder, appPort: free, packageName: "shop", usedAt: 1000 })
  let rows = [{ port: app.port, projectRoot: folder, packageName: "shop", url: `http://127.0.0.1:${app.port}` }]
  const rig = await editorStartRig({ other: (p) => (p === "/api/apps" ? [200, { apps: rows, recent: [], archived: [] }] : undefined) })
  try {
    const res = await rig.ask({ app: `${folder}|${free}` })
    assert.deepEqual(res.json, { state: "moved", app: `${folder}|${app.port}`, address: `localhost:${app.port}` })
    assert.equal(findPrototype(prototypeKey(folder, free)), null, "old port record stayed in prototypes.json after move")
    assert.equal(findPrototype(prototypeKey(folder, app.port))?.appPort, app.port, "new port was not saved in prototypes.json after move")
    assert.equal(rig.asks().includes("POST /api/start"), false, "an editor was started before the window took the new port")
    // The window asks again with the app it was told, and that one starts.
    const next = await rig.ask({ app: res.json.app })
    assert.deepEqual(next.json, { state: "ready", url: "http://localhost:3460/" })
  } finally {
    await rig.close()
  }
  rows = [{ port: app.port, projectRoot: copy, packageName: "shop", url: `http://127.0.0.1:${app.port}` }]
  const twin = await editorStartRig({ other: (p) => (p === "/api/apps" ? [200, { apps: rows, recent: [], archived: [] }] : undefined) })
  try {
    assert.deepEqual((await twin.ask({ app: `${folder}|${free}` })).json, { state: "not-running", address: `localhost:${free}` })
    assert.equal(twin.asks().includes("GET /api/apps"), true, "the start screen's apps were not read")
  } finally {
    await app.close()
    await twin.close()
    fs.rmSync(folder, { recursive: true, force: true })
    fs.rmSync(copy, { recursive: true, force: true })
  }
})

/*
 * Review B1: a folder can run a front end and a server side by side. A tab
 * of the stopped front end must not be moved to the server, nor give it its
 * name: the server's port is held by another tab, or Home remembers it as an
 * app of its own.
 */
await check("a stopped tab does not follow its folder's other app", async () => {
  const { rememberPrototype } = await import("../../../runtime/prototypes.mjs")
  const { startEditor } = await import("../editor-start.mjs")
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-two-apps-")))
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "shop" }))
  const server = await appListening()
  const free = await freePort()
  const rows = [{ port: server.port, projectRoot: folder, packageName: "shop", url: `http://127.0.0.1:${server.port}` }]
  const rig = await editorStartRig({ other: (p) => (p === "/api/apps" ? [200, { apps: rows, recent: [], archived: [] }] : undefined) })
  const screen = http.createServer((req, res) => {
    res.writeHead(req.url === "/api/apps" ? 200 : 404, { "content-type": "application/json" })
    res.end(JSON.stringify(req.url === "/api/apps" ? { apps: rows, recent: [], archived: [] } : {}))
  })
  await new Promise((resolve) => screen.listen(0, "127.0.0.1", resolve))
  try {
    // Held by another tab: the window's tabs hold both apps of the folder.
    const held = await startEditor({ app: `${folder}|${free}` }, { screenUrl: `http://127.0.0.1:${screen.address().port}`, tabApps: [`${folder}|${free}`, `${folder}|${server.port}`], known: [], appsTtlMs: 0 })
    assert.deepEqual(held.body, { state: "not-running", address: `localhost:${free}` }, "the tab followed the app another tab holds")
    // Remembered by Home as an app of its own, with no tab open on it.
    rememberPrototype({ projectRoot: folder, appPort: server.port, packageName: "shop" })
    const res = await rig.ask({ app: `${folder}|${free}` })
    assert.deepEqual(res.json, { state: "not-running", address: `localhost:${free}` }, "the tab followed the folder's other app")
  } finally {
    screen.closeAllConnections()
    await new Promise((resolve) => screen.close(resolve))
    await server.close()
    await rig.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

/*
 * Review M1: the medium tier, end to end. The tab's folder was renamed, so no
 * package.json is left to read; Home's record of the app still has the
 * package name. The new folder serves the app and has never been seen, so the
 * tab follows it. A sibling checkout Home already knows is never followed.
 */
await check("a stopped tab whose folder was renamed follows its app to the new folder; a checkout Home knows is not followed", async () => {
  const { rememberPrototype } = await import("../../../runtime/prototypes.mjs")
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-renamed-")))
  const gone = path.join(base, "shop")
  const renamed = path.join(base, "shop-v2")
  const sibling = path.join(base, "shop-sibling")
  for (const dir of [renamed, sibling]) {
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "shop-medium" }))
  }
  const free = await freePort()
  rememberPrototype({ projectRoot: gone, appPort: free, packageName: "shop-medium" })
  const app = await appListening()
  let rows = [{ port: app.port, projectRoot: renamed, packageName: "shop-medium", url: `http://127.0.0.1:${app.port}` }]
  const listing = (p) => (p === "/api/apps" ? [200, { apps: rows, recent: [], archived: [] }] : undefined)
  const rig = await editorStartRig({ other: listing })
  try {
    const res = await rig.ask({ app: `${gone}|${free}` })
    assert.deepEqual(res.json, { state: "moved", app: `${renamed}|${app.port}`, address: `localhost:${app.port}` })
  } finally {
    await rig.close()
  }
  rememberPrototype({ projectRoot: sibling, appPort: 5999, packageName: "shop-medium" })
  rows = [{ port: app.port, projectRoot: sibling, packageName: "shop-medium", url: `http://127.0.0.1:${app.port}` }]
  const twin = await editorStartRig({ other: listing })
  try {
    assert.deepEqual((await twin.ask({ app: `${gone}|${free}` })).json, { state: "not-running", address: `localhost:${free}` })
  } finally {
    await app.close()
    await twin.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

// Review m2: the list of running apps can be seconds old.
await check("a stopped tab is not sent to a port the start screen listed that no longer answers", async () => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-died-")))
  const free = await freePort()
  const dead = await freePort()
  const rows = [{ port: dead, projectRoot: folder, packageName: null, url: `http://127.0.0.1:${dead}` }]
  const rig = await editorStartRig({ other: (p) => (p === "/api/apps" ? [200, { apps: rows, recent: [], archived: [] }] : undefined) })
  try {
    assert.deepEqual((await rig.ask({ app: `${folder}|${free}` })).json, { state: "not-running", address: `localhost:${free}` })
    assert.equal(rig.asks().includes("GET /api/apps"), true, "the start screen's apps were not read")
  } finally {
    await rig.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

await check("an app on the port from another folder is named, and its port is not taken over", async () => {
  const rig = await editorStartRig({ folder: { project: { path: "/p/other-copy" } } })
  const app = await appListening()
  try {
    const res = await rig.ask({ app: `/p/shop|${app.port}` })
    assert.deepEqual(res.json, { state: "other-app", address: `localhost:${app.port}` })
    assert.deepEqual(rig.asks(), ["GET /api/app-folder"])
    assert.equal(rig.calls[0].query.url, `http://127.0.0.1:${app.port}`)
  } finally {
    await app.close()
    await rig.close()
  }
})

/*
 * The start screen replaces an editor on the same port from another folder
 * (startChoice in runtime/start-screen.mjs). When it cannot tell whose app
 * answers on the port, the folder check above passes, and starting the tab's
 * editor would stop the live one under whoever edits there.
 */
await check("a live editor on the port for another folder is never stopped by a tab asking for its own", async () => {
  const app = await appListening()
  const registry = path.join(tempHome, ".local", "state", "dezzi", "editors")
  fs.mkdirSync(registry, { recursive: true })
  const entry = path.join(registry, "4490.json")
  try {
    // From the registry: an editor started elsewhere, the folder unknown to the start screen.
    fs.writeFileSync(entry, JSON.stringify({ proxyPort: 4490, appPort: app.port, projectRoot: "/p/other-copy", url: "http://127.0.0.1:4490", pid: process.pid, startedAt: 3 }))
    const listed = await editorStartRig()
    try {
      assert.deepEqual((await listed.ask({ app: `/p/shop|${app.port}` })).json, { state: "other-app", address: `localhost:${app.port}` })
      assert.equal(listed.asks().includes("POST /api/start"), false, "the start screen was asked to replace a live editor")
    } finally {
      await listed.close()
    }
    fs.rmSync(entry)
    // From the start screen's own list: still starting, so not in the registry yet.
    const starting = await editorStartRig({ running: [{ id: "2", state: "starting", name: "other-copy", appPort: app.port, projectRoot: "/p/other-copy", url: null }] })
    try {
      assert.deepEqual((await starting.ask({ app: `/p/shop|${app.port}` })).json, { state: "other-app", address: `localhost:${app.port}` })
      assert.equal(starting.asks().includes("POST /api/start"), false, "the start screen was asked to replace a starting editor")
    } finally {
      await starting.close()
    }
    // The same folder's editor is the one the start screen answers with.
    fs.writeFileSync(entry, JSON.stringify({ proxyPort: 4490, appPort: app.port, projectRoot: "/p/shop", url: "http://127.0.0.1:4490", pid: process.pid, startedAt: 3 }))
    const same = await editorStartRig({
      running: [{ id: "5", state: "ready", name: "shop", appPort: app.port, projectRoot: "/p/shop", url: "http://localhost:4491/" }],
      start: () => [200, { ok: true, id: "5", existing: true, replaced: null, url: "http://localhost:4491/" }],
    })
    try {
      assert.deepEqual((await same.ask({ app: `/p/shop|${app.port}` })).json, { state: "ready", url: "http://localhost:4491/" })
      assert.equal(same.asks().includes("POST /api/start"), true)
    } finally {
      await same.close()
    }
  } finally {
    fs.rmSync(entry, { force: true })
    await app.close()
  }
})

await check("the start screen is asked for the tab's folder in JSON, and an editor already up is ready at once", async () => {
  // The tab's folder through a symlink (/var is /private/var on a Mac): the
  // same folder the start screen names by its real path.
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-app-")))
  const linked = path.join(tempHome, "linked-app")
  fs.symlinkSync(real, linked)
  for (const folder of [{ project: null }, { project: { path: real } }]) {
    const rig = await editorStartRig({ folder, start: () => [200, { ok: true, id: "4", existing: true, replaced: null, url: "http://localhost:3460/#/cart" }] })
    const app = await appListening()
    try {
      const res = await rig.ask({ app: `${linked}|${app.port}` })
      assert.deepEqual(res.json, { state: "ready", url: "http://localhost:3460/#/cart" }, `with ${JSON.stringify(folder)}`)
      const post = rig.calls.find((c) => c.path === "/api/start")
      assert.ok(post, "the start screen was never asked to start it")
      assert.equal(post.headers["content-type"], "application/json")
      assert.deepEqual(post.body, { url: `http://127.0.0.1:${app.port}`, projectRoot: linked })
    } finally {
      await app.close()
      await rig.close()
    }
  }
  fs.rmSync(real, { recursive: true, force: true })
})

await check("an editor still starting is followed by its id until it is ready", async () => {
  let up = false
  const app = await appListening()
  // A ready editor's status names what it edits, as the start screen's does.
  const editing = (port) => ({ appUrl: `http://127.0.0.1:${port}`, projectRoot: "/p/shop", name: "shop" })
  const rig = await editorStartRig({
    start: () => [200, { ok: true, id: "7", existing: false, replaced: null, url: null }],
    status: (id) => (up && id === "7" ? { ready: true, url: "http://localhost:3461/", editing: editing(app.port), stopped: null } : { ready: false, editing: null, stopped: null }),
  })
  try {
    const first = await rig.ask({ app: `/p/shop|${app.port}` })
    assert.deepEqual(first.json, { state: "starting", id: "7" })
    assert.ok(rig.calls.filter((c) => c.path === "/api/status").length > 1, "the desk did not wait a little for the editor")
    up = true
    const before = rig.asks().length
    const second = await rig.ask({ app: `/p/shop|${app.port}`, id: "7" })
    assert.deepEqual(second.json, { state: "ready", url: "http://localhost:3461/" })
    assert.deepEqual(rig.asks().slice(before), ["GET /api/status"], "an ask with an id started or probed again")
    assert.equal(rig.calls.at(-1).query.id, "7")
  } finally {
    await app.close()
    await rig.close()
  }
  // Ready within the desk's short wait: one answer, no second ask.
  const other = await appListening()
  const quick = await editorStartRig({
    start: () => [200, { ok: true, id: "8", existing: false, replaced: null, url: null }],
    status: (_id, n) => (n >= 2 ? { ready: true, url: "http://localhost:3462/a", editing: editing(other.port), stopped: null } : { ready: false, editing: null, stopped: null }),
  })
  try {
    assert.deepEqual((await quick.ask({ app: `/p/shop|${other.port}` })).json, { state: "ready", url: "http://localhost:3462/a" })
  } finally {
    await other.close()
    await quick.close()
  }
})

await check("a start the start screen refuses fails with its sentence, and an editor that stops while starting fails without one", async () => {
  const refused = await editorStartRig({ start: () => [400, { error: "There is no folder at /p/gone." }] })
  const app = await appListening()
  try {
    assert.deepEqual((await refused.ask({ app: `/p/gone|${app.port}` })).json, { state: "failed", message: "There is no folder at /p/gone." })
  } finally {
    await refused.close()
  }
  const stopped = await editorStartRig({
    start: () => [200, { ok: true, id: "9", existing: false, replaced: null, url: null }],
    status: () => ({ ready: false, editing: null, stopped: "The editor stopped. See the terminal below." }),
  })
  try {
    const res = await stopped.ask({ app: `/p/shop|${app.port}` })
    assert.deepEqual(res.json, { state: "failed" }, "the start screen's sentence about the terminal reached the window")
    assert.deepEqual((await stopped.ask({ app: `/p/shop|${app.port}`, id: "9" })).json, { state: "failed" })
  } finally {
    await app.close()
    await stopped.close()
  }
})

/*
 * Start-screen ids start at 1 again when the start screen restarts, so an id
 * the window sends back can name another app's editor by then. Its "ready"
 * would move the tab onto that app.
 */
await check("an id that now names another app's editor is not taken: the app's own editor is asked for", async () => {
  const app = await appListening()
  const rig = await editorStartRig({
    start: () => [200, { ok: true, id: "3", existing: true, replaced: null, url: "http://localhost:3463/" }],
    status: (id) =>
      id === "2"
        ? { ready: true, url: "http://localhost:4200/", editing: { appUrl: "http://127.0.0.1:9999", projectRoot: "/p/other", name: "other" }, stopped: null }
        : { ready: false, editing: null, stopped: null },
  })
  try {
    const res = await rig.ask({ app: `/p/shop|${app.port}`, id: "2" })
    assert.deepEqual(res.json, { state: "ready", url: "http://localhost:3463/" }, "the tab was sent to another app's editor")
    assert.deepEqual(rig.asks(), ["GET /api/status", "GET /api/app-folder", "POST /api/start"])
    // The same app on the same port from another folder is not this app either.
    const twin = await editorStartRig({
      start: () => [200, { ok: true, id: "4", existing: true, replaced: null, url: "http://localhost:3464/" }],
      status: () => ({ ready: true, url: "http://localhost:4201/", editing: { appUrl: `http://127.0.0.1:${app.port}`, projectRoot: "/p/shop-copy" }, stopped: null }),
    })
    try {
      assert.deepEqual((await twin.ask({ app: `/p/shop|${app.port}`, id: "2" })).json, { state: "ready", url: "http://localhost:3464/" })
    } finally {
      await twin.close()
    }
    // Its own editor, named by its app, is taken.
    const own = await editorStartRig({
      status: () => ({ ready: true, url: "http://localhost:4202/", editing: { appUrl: `http://localhost:${app.port}`, projectRoot: "/p/shop" }, stopped: null }),
    })
    try {
      assert.deepEqual((await own.ask({ app: `/p/shop|${app.port}`, id: "2" })).json, { state: "ready", url: "http://localhost:4202/" })
      assert.deepEqual(own.asks(), ["GET /api/status"])
    } finally {
      await own.close()
    }
  } finally {
    await app.close()
    await rig.close()
  }
})

/*
 * /api/app-folder names the folder its scan found (the nearest package.json
 * to the app's process). An editor started from a folder above or below it,
 * a monorepo root above apps/web say, is the same project, not another app.
 */
await check("a folder the start screen finds above or below the tab's is the same project, and a sibling is another app", async () => {
  const app = await appListening()
  try {
    for (const [tab, scanned] of [["/p/mono", "/p/mono/apps/web"], ["/p/mono/apps/web", "/p/mono"]]) {
      const rig = await editorStartRig({ folder: { project: { path: scanned } } })
      try {
        assert.deepEqual((await rig.ask({ app: `${tab}|${app.port}` })).json, { state: "ready", url: "http://localhost:3460/" }, `${tab} against ${scanned}`)
        assert.equal(rig.calls.find((c) => c.path === "/api/start")?.body.projectRoot, tab, "the start was not asked with the tab's folder")
      } finally {
        await rig.close()
      }
    }
    const sibling = await editorStartRig({ folder: { project: { path: "/p/app2" } } })
    try {
      assert.deepEqual((await sibling.ask({ app: `/p/app|${app.port}` })).json, { state: "other-app", address: `localhost:${app.port}` })
      assert.equal(sibling.asks().includes("POST /api/start"), false)
    } finally {
      await sibling.close()
    }
  } finally {
    await app.close()
  }
})

await check("a start screen that takes a request and never answers cannot hang the ask", async () => {
  const app = await appListening()
  try {
    for (const [hung, expected] of [["/api/app-folder", null], ["/api/start", { state: "unavailable" }]]) {
      const rig = await editorStartRig({ hang: (p) => p === hung })
      try {
        const at = Date.now()
        const res = await rig.ask({ app: `/p/shop|${app.port}` })
        assert.ok(Date.now() - at < 2000, `the ask took ${Date.now() - at} ms with ${hung} hung`)
        // An app-folder ask that never answers is an unknown folder: the start goes on.
        if (expected) assert.deepEqual(res.json, expected)
        else assert.deepEqual(res.json, { state: "ready", url: "http://localhost:3460/" })
      } finally {
        await rig.close()
      }
    }
    const following = await editorStartRig({ start: () => [200, { ok: true, id: "6", existing: false, replaced: null, url: null }], hang: (p) => p === "/api/status" })
    try {
      const at = Date.now()
      assert.deepEqual((await following.ask({ app: `/p/shop|${app.port}` })).json, { state: "starting", id: "6" })
      assert.ok(Date.now() - at < 2000, `the ask took ${Date.now() - at} ms`)
    } finally {
      await following.close()
    }
  } finally {
    await app.close()
  }
})

await check("a stopped app reports canStart when the start screen can start it, starts it on explicit startApp, and follows the job to ready or failure", async () => {
  const free = await freePort()
  let jobState = "running"
  let jobStatusText = "Starting shop…"
  let jobMessage = null
  let canStart = true
  let startedServer = null
  const rig = await editorStartRig({
    other: (p, body, { method, query }) => {
      if (p === "/api/prototypes/action" && method === "GET" && query.key) {
        return [
          200,
          {
            canStart,
            startHint: canStart ? "Runs npm run dev" : undefined,
            job: startedServer && jobState === "running" ? { id: "job_9", state: "running", statusText: jobStatusText } : null,
          },
        ]
      }
      if (p === "/api/prototypes/action" && method === "POST") {
        startedServer = body
        return [200, { ok: true, pending: true, jobId: "job_9", mode: "script" }]
      }
      if (p === "/api/prototypes/action" && method === "GET" && query.id === "job_9") {
        return [200, { id: "job_9", state: jobState, statusText: jobStatusText, message: jobMessage }]
      }
      return undefined
    },
  })
  try {
    // Passive poll reports canStart: true and startHint without spawning the server.
    const passive = await rig.ask({ app: `/p/shop|${free}` })
    assert.deepEqual(passive.json, { state: "not-running", address: `localhost:${free}`, canStart: true, startHint: "Runs npm run dev" })
    assert.equal(startedServer, null, "passive poll must not start the app server")

    // Explicit startApp starts the server and reports starting-app while it boots.
    const starting = await rig.ask({ app: `/p/shop|${free}`, startApp: true })
    assert.deepEqual(starting.json, { state: "starting-app", jobId: "job_9", address: `localhost:${free}`, message: "Starting shop…" })
    assert.deepEqual(startedServer, { key: `/p/shop|${free}`, action: "startServer", projectRoot: "/p/shop", port: free })

    // A passive poll while the job is running resumes starting-app instead of flashing not-running.
    jobStatusText = "CloudCode is finding how to start shop…"
    const resumed = await rig.ask({ app: `/p/shop|${free}` })
    assert.deepEqual(resumed.json, {
      state: "starting-app",
      jobId: "job_9",
      address: `localhost:${free}`,
      message: "CloudCode is finding how to start shop…",
    })

    // Polling with jobId reports start-failed when the job fails, keeping canStart and startHint for Try again.
    jobState = "failed"
    jobMessage = "Could not start shop (exited with code 1)."
    const failed = await rig.ask({ app: `/p/shop|${free}`, jobId: "job_9" })
    assert.deepEqual(failed.json, {
      state: "start-failed",
      address: `localhost:${free}`,
      message: "Could not start shop (exited with code 1).",
      canStart: true,
      startHint: "Runs npm run dev",
    })

    // Once the job completes and the app listens, following jobId hands straight to POST /api/start -> ready.
    const live = await appListening()
    try {
      let done = false
      const upRig = await editorStartRig({
        other: (p, _body, { method, query }) => {
          if (p === "/api/prototypes/action" && method === "GET" && query.id === "job_10") {
            done = true
            return [200, { id: "job_10", state: "done", statusText: "Running" }]
          }
          return undefined
        },
      })
      try {
        const ready = await upRig.ask({ app: `/p/shop|${live.port}`, jobId: "job_10" })
        assert.equal(done, true)
        assert.deepEqual(ready.json, { state: "ready", url: "http://localhost:3460/" })
      } finally {
        await upRig.close()
      }
    } finally {
      await live.close()
    }
  } finally {
    await rig.close()
  }
})

await check("with no start screen answering, starting an editor is unavailable and nothing is asked", async () => {
  const lone = await createDeskServer({
    port: 0,
    supervise: false,
    startScreenPort: await freePort(),
    repoRoot: fs.mkdtempSync(path.join(tempHome, "no-checkout-")),
    logDir: path.join(tempHome, "logs"),
    stateDir: path.join(tempHome, "lone-state"),
    log: () => {},
  })
  const app = await appListening()
  try {
    const res = await request(lone.port, { method: "POST", pathname: "/api/editors/start", body: JSON.stringify({ app: `/p/shop|${app.port}` }) })
    assert.equal(res.status, 503)
    assert.deepEqual(res.json, { state: "unavailable" })
  } finally {
    await app.close()
    await lone.close()
  }
})

console.log("start screen supervisor")

/** A port nothing listens on, for a start screen the desk will start. */
async function freePort() {
  const probe = http.createServer()
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const { port: free } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return free
}

/**
 * A checkout whose cli.mjs stands in for the start screen the desk starts: it
 * binds the port it is given, says so on stdout as cli.mjs does, answers
 * /api/status with `editors`, writes its pid to `started`, and exits after
 * `life` ms.
 */
function fakeCheckout({ editors = [], life = 1e9 } = {}) {
  const repo = fs.mkdtempSync(path.join(tempHome, "checkout-"))
  const started = path.join(repo, "started")
  fs.writeFileSync(
    path.join(repo, "cli.mjs"),
    `import http from "node:http"
import fs from "node:fs"
const port = Number(process.argv[process.argv.indexOf("--start-screen-port") + 1])
fs.appendFileSync(${JSON.stringify(started)}, process.pid + "\\n")
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json")
  if (req.url === "/api/update") return res.end(JSON.stringify({ state: "off" }))
  res.end(JSON.stringify({ ready: false, url: null, editors: ${JSON.stringify(editors)} }))
})
server.listen(port, "127.0.0.1", () => console.log("[dezzi] open http://127.0.0.1:" + port + " to choose an app"))
setTimeout(() => process.exit(3), ${life})
`
  )
  const pids = () => (fs.existsSync(started) ? fs.readFileSync(started, "utf8").trim().split("\n").filter(Boolean).map(Number) : [])
  return { repo, pids }
}
const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const screenOf = async (deskPort) => (await request(deskPort, { pathname: "/api/health" })).json.startScreen

await check("the desk starts a start screen, calls it its own, and starts it again with a wait when it stops", async () => {
  const checkout = fakeCheckout({ life: 700 })
  const logDir = path.join(tempHome, "supervisor-logs")
  const supervised = await createDeskServer({ port: 0, repoRoot: checkout.repo, startScreenPort: await freePort(), logDir, stateDir: path.join(tempHome, "sup-state"), log: () => {} })
  try {
    await until(async () => (await screenOf(supervised.port)).state === "running", 5000)
    const running = await screenOf(supervised.port)
    assert.equal(running.ready, true)
    assert.equal(running.owned, true)
    assert.equal(running.pid, checkout.pids()[0])
    assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    // It exits after 700 ms: the desk waits a second before it starts another.
    await until(async () => (await screenOf(supervised.port)).state === "backoff", 5000)
    const waiting = await screenOf(supervised.port)
    // Nothing answers and nothing is running: no field may say otherwise.
    assert.deepEqual([waiting.ready, waiting.owned, waiting.pid, waiting.url, waiting.restarts], [false, false, null, null, 1])
    assert.ok(waiting.detail.includes(path.join(logDir, "start-screen.log")), `the restart names another log: ${waiting.detail}`)
    await until(async () => (await screenOf(supervised.port)).state === "running", 5000)
    assert.equal(checkout.pids().length, 2)
  } finally {
    await supervised.close()
  }
  await until(() => checkout.pids().every((pid) => !isAlive(pid)), 3000)
})

// A desk stopped while its first probe was out spawned a start screen once
// the probe came back, and nothing ever stopped that one.
await check("a desk stopped while it asks for the start screen starts none", async () => {
  const checkout = fakeCheckout()
  const supervised = await createDeskServer({ port: 0, repoRoot: checkout.repo, startScreenPort: await freePort(), logDir: path.join(tempHome, "supervisor-logs"), stateDir: path.join(tempHome, "sup-state"), log: () => {} })
  await supervised.close()
  await sleep(500)
  const leaked = checkout.pids()
  for (const pid of leaked) if (isAlive(pid)) process.kill(pid, "SIGKILL")
  assert.deepEqual(leaked, [], "a start screen was started after the desk stopped")
})

console.log("installer restarts")

/*
 * The start screen the desk started, and every editor it started, stop with
 * the desk. Only an update saved them for the restart; re-running the
 * installer, --start and --stop dropped every open editor.
 */
await check("the installer saves the open editors before it stops or restarts the desk, and only the desk's own", async () => {
  const { deskAgent, resumableEditors } = await import("../agent.mjs")
  const editors = [
    { id: "a", state: "ready", name: "shop", appUrl: "http://localhost:5173", appPort: 5173, projectRoot: "/p/shop", packageName: "web", url: "http://localhost:3456/cart" },
    { id: "b", state: "starting", name: "docs", appUrl: "http://localhost:5174", appPort: 5174, projectRoot: "/p/docs", packageName: "web", url: null },
  ]
  const checkout = fakeCheckout({ editors })
  const supervised = await createDeskServer({ port: 0, repoRoot: checkout.repo, startScreenPort: await freePort(), logDir: path.join(tempHome, "supervisor-logs"), stateDir: path.join(tempHome, "sup-state"), log: () => {} })
  try {
    await until(async () => (await screenOf(supervised.port)).state === "running", 5000)
    const resume = path.join(tempHome, "resume", "resume.json")
    for (const action of ["stop", "restart", "reload"]) {
      fs.rmSync(resume, { force: true })
      const calls = []
      // launchctl is never run: each call is recorded with whether the editors were saved by then.
      const agent = deskAgent({
        domain: "gui/0",
        label: "dev.dezzi.desk-cases",
        plistFile: path.join(tempHome, "no.plist"),
        deskApi: `http://127.0.0.1:${supervised.port}/`,
        resumeFile: resume,
        run: (cmd, argv) => {
          calls.push({ cmd, argv, saved: fs.existsSync(resume) })
          return { ok: argv[0] !== "print", out: "" }
        },
        sleep: () => {},
      })
      await agent.restartAgent({ action, save: true })
      const writes = calls.filter((c) => c.argv[0] !== "print")
      assert.ok(writes.length > 0, `${action} ran no launchctl`)
      assert.ok(writes.every((c) => c.cmd === "/bin/launchctl" && c.saved), `${action} stopped the desk before it saved the editors`)
      const saved = JSON.parse(fs.readFileSync(resume, "utf8"))
      assert.deepEqual(saved.editors, [
        { url: "http://localhost:5173", projectRoot: "/p/shop", devScript: null },
        { url: "http://localhost:5174", projectRoot: "/p/docs", devScript: null },
      ])
    }
    fs.rmSync(resume, { force: true })
    const quiet = deskAgent({ domain: "gui/0", label: "x", plistFile: "/x", deskApi: `http://127.0.0.1:${supervised.port}/`, resumeFile: resume, run: () => ({ ok: true, out: "" }) })
    await quiet.restartAgent({ action: "stop", save: false })
    assert.equal(fs.existsSync(resume), false, "an uninstall saved editors nothing will reopen")
  } finally {
    await supervised.close()
  }
  // A start screen the desk did not start keeps running, and so do its editors.
  assert.deepEqual(resumableEditors({ startScreen: { owned: false, editors } }), [])
  assert.deepEqual(resumableEditors(null), [])
  // Every launchctl write in the installer goes through restartAgent.
  const installer = fs.readFileSync(path.join(MAC, "install.mjs"), "utf8")
  assert.doesNotMatch(installer, /"\/bin\/launchctl"/, "install.mjs runs launchctl itself")
})

await desk.close()

console.log("title bar")

/**
 * A desk whose app's Chrome runs with `command` (change it with `setCommand`),
 * counting the restarts it asks for. Each restart waits until the case calls
 * `finish(ok)`, as quitting and reopening Chrome takes seconds.
 */
async function deskWithApp(command) {
  const lines = []
  const counts = { relaunches: 0 }
  let current = command
  let finish = null
  const server = await createDeskServer({
    port: 0,
    supervise: false,
    logDir: path.join(tempHome, "logs"),
    log: (line) => lines.push(line),
    appChromeCommand: () => current,
    relaunch: () => {
      counts.relaunches += 1
      return new Promise((resolve) => {
        finish = resolve
      })
    },
  })
  const connect = async (query) => {
    const s = await stream(server.port, query)
    await sleep(30)
    s.close()
  }
  return {
    server,
    lines,
    counts,
    connect,
    setCommand: (next) => (current = next),
    finish: async (ok) => {
      finish(ok)
      await sleep(10)
    },
  }
}

/*
 * Every window of one Dock launch connects within milliseconds: the main
 * window reopens the others. The desk used to read the second of them as "the
 * app came back without the features" and gave up for good, so a multi-window
 * session opened from the Dock kept Chrome's toggle until the desk restarted.
 * Only a window that connects after the restart is done can say that.
 */
await check("an app opened from the Dock is restarted once with the title-bar features, whatever its windows do meanwhile", async () => {
  // No toggle for the overlay, and Extensions folded into the ⋮ menu.
  assert.match(APP_FEATURES, /^--enable-features=\S*DesktopPWAsWindowControlsOverlayWithNoToggle/)
  assert.match(APP_FEATURES, /DesktopPWAsElidedExtensionsMenu/)
  const chrome = "/Applications/Chromium.app/Contents/MacOS/Chromium --user-data-dir=/p --no-startup-window"
  const dock = await deskWithApp(chrome)
  try {
    await dock.connect("?client=tab")
    assert.equal(dock.counts.relaunches, 0, "a desk page in a browser tab restarted the app")
    await dock.connect("?client=app")
    assert.equal(dock.counts.relaunches, 1, "the app was not restarted")
    // The other windows of the same launch, while the restart is under way.
    await dock.connect("?client=app")
    await dock.connect("?client=app")
    assert.equal(dock.counts.relaunches, 1, "a window of the launch being restarted restarted it again")
    assert.ok(!dock.lines.some((line) => line.includes("leaving it as it is")), "a second window of one launch read as a failed restart")
    // The restart worked: the app is back with the features, and stays as it is.
    await dock.finish(true)
    dock.setCommand(`${chrome} ${APP_FEATURES}`)
    await dock.connect("?client=app")
    assert.equal(dock.counts.relaunches, 1)
    // A later Dock launch is restarted again.
    dock.setCommand(chrome)
    await dock.connect("?client=app")
    assert.equal(dock.counts.relaunches, 2, "a later Dock launch was not restarted")
    // Back without them from that restart: Chrome stopped passing them on, and
    // another restart would only blink the window.
    await dock.finish(true)
    await dock.connect("?client=app")
    assert.equal(dock.counts.relaunches, 2, "the app was restarted a second time in a row")
    assert.ok(dock.lines.some((line) => line.includes("leaving it as it is")), dock.lines.join("\n"))
    await dock.connect("?client=app")
    assert.equal(dock.counts.relaunches, 2)
  } finally {
    await dock.server.close()
  }
  const flagged = await deskWithApp(`${chrome} ${APP_FEATURES}`)
  try {
    await flagged.connect("?client=app")
    assert.equal(flagged.counts.relaunches, 0, "an app already running with the features was restarted")
  } finally {
    await flagged.server.close()
  }
  const closed = await deskWithApp(null)
  try {
    await closed.connect("?client=app")
    assert.equal(closed.counts.relaunches, 0, "the desk restarted an app that is not running")
  } finally {
    await closed.server.close()
  }
})

// A restart whose Chrome would not quit restarted nothing, and the desk used
// to count it as done: the next window gave up for good.
await check("a restart that could not quit the app's Chrome is tried again by the next window", async () => {
  const dock = await deskWithApp("/Applications/Chromium.app/Contents/MacOS/Chromium --user-data-dir=/p")
  try {
    await dock.connect("?client=app")
    await dock.finish(false)
    await dock.connect("?client=app")
    assert.equal(dock.counts.relaunches, 2)
    assert.ok(!dock.lines.some((line) => line.includes("leaving it as it is")), dock.lines.join("\n"))
  } finally {
    await dock.finish(true)
    await dock.server.close()
  }
})

console.log("desk page")

/**
 * The page's own script, run in jsdom against a stubbed desk: the event stream
 * is a class that records its listener, so a case can hand the page a URL the
 * way the server would.
 */
await check("a handed-over page opens in a named frame, and the next one for that editor reuses its tab", async () => {
  const { JSDOM } = await import("jsdom")
  const { shellPage } = await import("../shell-page.mjs")
  const streams = []
  const dom = new JSDOM(shellPage({ repoRoot: "/r" }), {
    url: "http://127.0.0.1:3454/",
    runScripts: "dangerously",
    beforeParse(window) {
      window.fetch = async (url) => ({
        json: async () =>
          String(url).includes("/api/editors")
            ? { editors: [{ name: "shop-web", url: "http://127.0.0.1:4100", pid: 7, projectRoot: "/p" }] }
            : { ok: true, startScreen: { ready: true, url: "http://127.0.0.1:3455" } },
      })
      // Anything but "browser" is an app window.
      window.matchMedia = stillMotion
      // jsdom logs "not implemented" for it; the page calls it after a hand-off.
      window.focus = () => {}
      window.EventSource = class {
        constructor(url) {
          this.url = url
          this.listeners = {}
          streams.push(this)
        }
        addEventListener(type, listener) {
          this.listeners[type] = listener
        }
      }
    },
  })
  try {
    const doc = dom.window.document
    await sleep(30)
    assert.equal(streams.length, 1)
    assert.equal(streams[0].url, "/api/events?client=app")
    assert.equal(doc.querySelectorAll(".tab").length, 1, "the running editor had a tab before it was handed over")
    const hand = (url) => streams[0].listeners["open-url"]({ data: JSON.stringify({ id: 1, url }) })

    hand("http://127.0.0.1:4100/studio")
    // Framed on localhost, whichever spelling the page was handed with.
    const frame = [...doc.querySelectorAll("iframe")].find((f) => f.src === "http://localhost:4100/studio")
    assert.ok(frame, "no frame loaded the handed-over page")
    assert.match(frame.name, /^dezzi-desk:/, "the editor inside cannot tell it is in the app")
    assert.equal(frame.hidden, false, "the new tab is not the one showing")
    assert.equal(doc.querySelector('.tab[aria-selected="true"] .label').textContent, "shop-web")
    const frames = doc.querySelectorAll("iframe").length

    hand("http://127.0.0.1:4100/settings")
    assert.equal(doc.querySelectorAll("iframe").length, frames, "the same editor got a second tab")
    assert.equal(frame.src, "http://localhost:4100/settings")
    const saved = JSON.parse(dom.window.localStorage.getItem("dezzi.desk.tabs.v1"))
    assert.equal(saved.tabs.find((t) => t.url === "http://localhost:4100").src, "http://localhost:4100/settings")
  } finally {
    dom.window.close()
  }
})

// The strip used to add a dashed tab for each running editor with no tab.
// Phil had them removed: Home lists every running editor, and the strip shows
// only the tabs a person opened.
await check("a running editor with no tab gets no tab, dashed or otherwise, and no frame", async () => {
  const { JSDOM } = await import("jsdom")
  const { shellPage } = await import("../shell-page.mjs")
  const dom = new JSDOM(shellPage({ repoRoot: "/r" }), {
    url: "http://127.0.0.1:3454/",
    runScripts: "dangerously",
    beforeParse(window) {
      window.fetch = async (url) => ({
        json: async () =>
          String(url).includes("/api/editors")
            ? { editors: [{ name: "shop-web", url: "http://127.0.0.1:4100", page: "/#/cart?step=2", pid: 7, projectRoot: "/p" }] }
            : { ok: true, startScreen: { ready: true, url: "http://127.0.0.1:3455" } },
      })
      window.matchMedia = stillMotion
      window.EventSource = class {
        addEventListener() {}
      }
    },
  })
  try {
    const doc = dom.window.document
    await sleep(30)
    assert.deepEqual([...doc.querySelectorAll("#tabs > *")].map((node) => node.textContent.replace(/⌘\d/, "")), ["New"])
    assert.ok(![...doc.querySelectorAll("iframe")].some((f) => f.src.includes("4100")), "the running editor was loaded unasked")
  } finally {
    dom.window.close()
  }
})

// A switch made in one tab starts a new editor on the same port. Another tab
// on that port still showed the app just left, or a refused connection.
await check("a background tab on a restarted editor loads the new app's page when opened", async () => {
  const { JSDOM } = await import("jsdom")
  const { shellPage } = await import("../shell-page.mjs")
  const dom = new JSDOM(shellPage({ repoRoot: "/r" }), {
    url: "http://127.0.0.1:3454/",
    runScripts: "dangerously",
    beforeParse(window) {
      window.localStorage.setItem(
        "dezzi.desk.tabs.v1",
        JSON.stringify({
          tabs: [{ id: "h1", kind: "home" }, { id: "e1", kind: "editor", url: "http://127.0.0.1:4100", name: "old", key: "http://localhost:4100#6" }],
          active: "h1",
        })
      )
      window.fetch = async (url) => ({
        json: async () =>
          String(url).includes("/api/editors")
            ? { editors: [{ name: "pinned", url: "http://localhost:4100", page: "/#/agents/a1", pid: 7, projectRoot: "/p/pinned" }] }
            : { ok: true, startScreen: { ready: true, url: "http://127.0.0.1:3455" } },
      })
      window.matchMedia = stillMotion
      window.EventSource = class {
        addEventListener() {}
      }
    },
  })
  try {
    await sleep(30)
    const frame = dom.window.document.querySelector('iframe[data-id="e1"]')
    // Emptied while hidden: loading it would take the editor's one socket
    // from the tab in use.
    assert.equal(frame.src, "about:blank")
    const tab = dom.window.document.querySelectorAll(".tab")[1]
    assert.equal(tab.querySelector(".label").textContent, "pinned")
    tab.click()
    assert.equal(frame.src, "http://localhost:4100/#/agents/a1")
  } finally {
    dom.window.close()
  }
})

// A tab saved on the editor's bare root reopens on its app's last page: the
// root is the home page every copy of a template shares.
await check("a tab reopens on its app's last page, over the page saved with it", async () => {
  const { JSDOM } = await import("jsdom")
  const { shellPage } = await import("../shell-page.mjs")
  const dom = new JSDOM(shellPage({ repoRoot: "/r" }), {
    url: "http://127.0.0.1:3454/",
    runScripts: "dangerously",
    beforeParse(window) {
      window.localStorage.setItem(
        "dezzi.desk.tabs.v1",
        JSON.stringify({
          // Saved on another app's page by a window that quit before its storage
          // caught up.
          tabs: [{ id: "e1", kind: "editor", url: "http://localhost:4100", src: "http://localhost:4100/#/models", name: "vision", key: "http://localhost:4100#7" }],
          active: "e1",
        })
      )
      window.fetch = async (url) => ({
        json: async () =>
          String(url).includes("/api/editors")
            ? { editors: [{ name: "pinned", url: "http://localhost:4100", page: "/#/agents/a1", pid: 7, projectRoot: "/p/pinned" }] }
            : { ok: true, startScreen: { ready: true, url: "http://127.0.0.1:3455" } },
      })
      window.matchMedia = stillMotion
      window.EventSource = class {
        addEventListener() {}
      }
    },
  })
  try {
    await sleep(30)
    assert.equal(dom.window.document.querySelector('iframe[data-id="e1"]').src, "http://localhost:4100/#/agents/a1")
    // The first list only: later lists leave a tab the person moved alone.
    const saved = JSON.parse(dom.window.localStorage.getItem("dezzi.desk.tabs.v1"))
    assert.equal(saved.tabs[0].src, "http://localhost:4100/#/agents/a1")
  } finally {
    dom.window.close()
  }
})

/*
 * The frame says which app it shows. A Home tab that started an editor used to
 * keep the name "New" whenever the window lacked focus or another tab was on
 * the same editor, and an editor tab kept the name of the app before a switch.
 */
await check("a tab is named by the app its frame says it shows", async () => {
  const { JSDOM } = await import("jsdom")
  const { shellPage } = await import("../shell-page.mjs")
  const dom = new JSDOM(shellPage({ repoRoot: "/r" }), {
    url: "http://127.0.0.1:3454/",
    runScripts: "dangerously",
    beforeParse(window) {
      window.localStorage.setItem(
        "dezzi.desk.tabs.v1",
        JSON.stringify({
          tabs: [
            { id: "h1", kind: "home" },
            { id: "e1", kind: "editor", url: "http://localhost:4100", name: "old-app", key: "http://localhost:4100#7" },
          ],
          active: "h1",
        })
      )
      window.fetch = async (url) => ({
        json: async () =>
          String(url).includes("/api/editors")
            ? { editors: [{ name: "pinned", url: "http://localhost:4100", pid: 7, projectRoot: "/p/pinned" }] }
            : { ok: true, startScreen: { ready: true, url: "http://127.0.0.1:3455" } },
      })
      window.matchMedia = stillMotion
      window.EventSource = class {
        addEventListener() {}
      }
    },
  })
  try {
    const win = dom.window
    await sleep(30)
    const say = (id, data, origin = "http://localhost:4100") =>
      win.dispatchEvent(
        new win.MessageEvent("message", {
          data: { type: "dezzi-desk:showing", ...data },
          origin,
          source: win.document.querySelector(`iframe[data-id="${id}"]`).contentWindow,
        })
      )
    // The Home tab pressed Start: it is now that editor's tab, under the app's
    // name, on the page it shows, and the older tab on the same editor is gone.
    say("h1", { name: "pinned", page: "/#/agents/a1" })
    const labels = () => [...win.document.querySelectorAll(".tab .label")].map((node) => node.textContent)
    assert.deepEqual(labels(), ["pinned"])
    const saved = JSON.parse(win.localStorage.getItem("dezzi.desk.tabs.v1"))
    assert.deepEqual(
      saved.tabs.map(({ id, kind, url, src, name }) => ({ id, kind, url, src, name })),
      [{ id: "h1", kind: "editor", url: "http://localhost:4100", src: "http://localhost:4100/#/agents/a1", name: "pinned" }]
    )
    assert.equal(win.document.title, "pinned — Dezzi")

    // A switch made inside the frame renames the tab.
    say("h1", { name: "docs", page: "/guide" })
    assert.deepEqual(labels(), ["docs"])

    // A message from anywhere but this machine, or from no tab's frame, is ignored.
    say("h1", { name: "evil", page: "/" }, "https://example.test")
    assert.deepEqual(labels(), ["docs"])
    win.dispatchEvent(new win.MessageEvent("message", { data: { type: "dezzi-desk:showing", name: "stray", page: "/" }, origin: "http://localhost:4100" }))
    assert.deepEqual(labels(), ["docs"])
  } finally {
    dom.window.close()
  }
})

/**
 * The desk page with an editor per app, each on its own port. `lists` are the
 * editor lists the desk answers, one per poll, the last repeating; null is a
 * desk that refuses the connection, "hang" one that never answers. The page
 * polls when a case calls poll(), not on its 2 s timer. `remote` is the copy
 * of the tabs the desk keeps (GET /api/tabs), and `puts` what the page saved
 * there. `url` is the desk page's own address: localhost since the window
 * moved there, 127.0.0.1 for a window installed before. `slow` delays every
 * health, list and saved-tabs answer by that many ms; `putStatus` is the HTTP status the
 * desk answers a PUT of the tabs with; `routes(url, init)` answers any other
 * request first, when it returns something. `gets` counts the page's asks
 * for its own window's tabs, and `errors` holds anything the page threw.
 */
async function multiDesk({ tabs, active, lists, remote, url: pageUrl = "http://127.0.0.1:3454/", setup, version = null, health = () => ({}), slow = 0, putStatus = 200, routes, media = stillMotion, page = {} }) {
  const { JSDOM, VirtualConsole } = await import("jsdom")
  const { shellPage } = await import("../shell-page.mjs")
  // jsdom cannot navigate, and says so: each reload the page asks for lands here.
  const navigations = []
  // Anything else the page threw, so a case can say it threw nothing.
  const errors = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on("jsdomError", (error) => {
    if (error.type === "not-implemented" && /navigation/i.test(error.message)) navigations.push(error.message)
    else if (error.type === "not-implemented" && /focus/i.test(error.message)) console.error(error.message)
    else {
      errors.push(error.message)
      console.error(error.message)
    }
  })
  let polls = 0
  let poller = null
  const streams = []
  const puts = []
  const gets = { tabs: 0 }
  const dom = new JSDOM(shellPage({ repoRoot: "/r", version, ...page }), {
    url: pageUrl,
    runScripts: "dangerously",
    virtualConsole,
    beforeParse(window) {
      if (tabs) window.localStorage.setItem("dezzi.desk.tabs.v1", JSON.stringify({ tabs, active }))
      setup?.(window)
      window.fetch = async (url, init) => {
        const routed = routes?.(String(url), init)
        if (routed !== undefined) return routed
        const list = lists[Math.min(polls, lists.length - 1)]
        if (String(url).includes("/api/tabs")) {
          if (init?.method === "PUT") {
            puts.push(JSON.parse(init.body))
            return { ok: putStatus < 400, status: putStatus, json: async () => ({}) }
          }
          if (list === null) throw new Error("connection refused")
          if (String(url).includes("?window=")) gets.tabs += 1
          if (slow) await new Promise((resolve) => setTimeout(resolve, slow))
          return { json: async () => remote ?? {} }
        }
        // The page asks for health and then the list in one turn: one poll.
        if (String(url).includes("/api/editors")) polls += 1
        if (list === null) throw new Error("connection refused")
        if (list === "hang") return new Promise(() => {})
        if (slow) await new Promise((resolve) => setTimeout(resolve, slow))
        return {
          json: async () =>
            String(url).includes("/api/editors")
              ? { editors: list }
              : { ok: true, ...health(), startScreen: { ready: true, url: "http://127.0.0.1:3455", ...health().startScreen } },
        }
      }
      const every = window.setInterval.bind(window)
      window.setInterval = (fn, ms) => (ms === 2000 ? ((poller = fn), 0) : every(fn, ms))
      window.matchMedia = media
      window.EventSource = class {
        constructor() {
          streams.push(this)
        }
        addEventListener(type, fn) {
          this[type] = fn
        }
      }
    },
  })
  const win = dom.window
  const doc = win.document
  await sleep(30)
  const frame = (id) => doc.querySelector(`iframe[data-id="${id}"]`)
  return {
    win,
    doc,
    frame,
    navigations,
    errors,
    srcs: () => Object.fromEntries([...doc.querySelectorAll("iframe")].map((f) => [f.dataset.id, f.src])),
    labels: () => [...doc.querySelectorAll(".tab[data-id] .label")].map((node) => node.textContent),
    selected: () => doc.querySelector('.tab[aria-selected="true"] .label').textContent,
    saved: () => JSON.parse(win.localStorage.getItem("dezzi.desk.tabs.v1")),
    puts,
    gets,
    booting: () => !doc.getElementById("boot").hidden,
    async poll() {
      poller()
      await sleep(10)
    },
    say(id, data, origin) {
      win.dispatchEvent(new win.MessageEvent("message", { data, origin, source: id ? frame(id).contentWindow : null }))
    },
    hand: (url) => streams[0]["open-url"]({ data: JSON.stringify({ id: 1, url }) }),
    press: (init) => win.dispatchEvent(new win.KeyboardEvent("keydown", { bubbles: true, cancelable: true, metaKey: true, ...init })),
    close: () => win.close(),
  }
}

const SHOP = { name: "shop", url: "http://localhost:4101", pid: 1, projectRoot: "/p/shop" }
const DOCS = { name: "docs", url: "http://localhost:4102", pid: 2, projectRoot: "/p/docs" }
const STUDIO = { name: "studio", url: "http://localhost:4103", pid: 3, projectRoot: "/p/studio" }
const tabOn = (id, e, extra = {}) => ({ id, kind: "editor", url: e.url, name: e.name, key: `${e.url}#${e.pid}`, ...extra })

/*
 * Every app has its own editor, so a frame that chose an app is shown that
 * app's tab. Navigating itself instead left the editor it showed with no tab,
 * or put a second tab on an editor whose socket takes one client.
 */
await check("go from a Home tab: an app with a tab is selected and the Home tab closes, one without loads in the Home tab", async () => {
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP), tabOn("b", DOCS), { id: "h2", kind: "home" }],
    active: "h1",
    lists: [[SHOP, DOCS, STUDIO]],
    url: "http://localhost:3454/",
  })
  try {
    // The start screen is framed on localhost like the page, whatever address
    // the desk reaches it on: one site, so its cookies and storage are its own.
    assert.equal(d.frame("h1").src, "http://localhost:3455/")
    // studio runs too, and gets no tab until it is asked for.
    assert.deepEqual(d.labels(), ["New", "shop", "docs", "New"])
    const before = d.srcs()
    d.say("h1", { type: "dezzi-desk:go", url: "http://localhost:4102/guide" }, "http://localhost:3455")
    assert.equal(d.selected(), "docs")
    assert.deepEqual(d.labels(), ["shop", "docs", "New"])
    assert.deepEqual(d.srcs(), { a: before.a, b: before.b, h2: before.h2 }, "a tab was reloaded")

    // The old spelling of the start screen is the same sender.
    d.say("h2", { type: "dezzi-desk:go", url: "http://127.0.0.1:4103/#/canvas" }, "http://127.0.0.1:3455")
    assert.equal(d.selected(), "studio")
    assert.deepEqual(d.labels(), ["shop", "docs", "studio"])
    assert.deepEqual(d.srcs(), { a: before.a, b: before.b, h2: "http://localhost:4103/#/canvas" })
    assert.equal(d.saved().tabs[2].url, "http://localhost:4103")
  } finally {
    d.close()
  }
})

/*
 * Found in the real app: a tab whose editor had stopped still showed the
 * refused connection, and the Home tab's go selected it before the next list
 * said the port was back. The tab stayed on the error page.
 */
await check("go onto a stopped editor's tab loads the page it was sent, even before the next list", async () => {
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP), tabOn("b", DOCS, { src: "http://localhost:4102/old" }), { id: "h1", kind: "home" }],
    active: "h1",
    // The list still names only shop: docs stopped and its new editor is not listed yet.
    lists: [[SHOP]],
    url: "http://localhost:3454/",
  })
  try {
    const before = d.srcs()
    d.say("h1", { type: "dezzi-desk:go", url: "http://localhost:4102/#/guide" }, "http://localhost:3455")
    assert.equal(d.selected(), "docs")
    assert.equal(d.frame("b").src, "http://localhost:4102/#/guide", "the stopped tab kept its error page")
    assert.equal(d.frame("a").src, before.a, "a live tab was reloaded")
    assert.deepEqual(d.labels(), ["shop", "docs"])

    // A tab already on the running editor is selected as it is.
    const live = await multiDesk({
      tabs: [tabOn("a", SHOP), tabOn("b", DOCS, { src: "http://localhost:4102/old" }), { id: "h1", kind: "home" }],
      active: "h1",
      lists: [[SHOP, DOCS]],
      url: "http://localhost:3454/",
    })
    try {
      const was = live.srcs().b
      live.say("h1", { type: "dezzi-desk:go", url: "http://localhost:4102/#/guide" }, "http://localhost:3455")
      assert.equal(live.selected(), "docs")
      assert.equal(live.frame("b").src, was, "a live tab was reloaded")
    } finally {
      live.close()
    }

    // When Home sends an explicit prototype path (navigate: true), the live tab moves to it.
    const nav = await multiDesk({
      tabs: [tabOn("a", SHOP), tabOn("b", DOCS, { src: "http://localhost:4102/redesign/t1/" }), { id: "h1", kind: "home" }],
      active: "h1",
      lists: [[SHOP, DOCS]],
      url: "http://localhost:3454/",
    })
    try {
      nav.say("h1", { type: "dezzi-desk:go", url: "http://localhost:4102/redesign/t4/", navigate: true }, "http://localhost:3455")
      assert.equal(nav.selected(), "docs")
      assert.equal(nav.frame("b").src, "http://localhost:4102/redesign/t4/", "an explicit prototype path did not navigate the live tab")
      assert.deepEqual(nav.labels(), ["shop", "docs"])
      // An editor tab cannot force-navigate another editor's live tab.
      nav.say("a", { type: "dezzi-desk:go", url: "http://localhost:4102/redesign/t8/", navigate: true }, "http://localhost:4101")
      assert.equal(nav.frame("b").src, "http://localhost:4102/redesign/t4/", "an editor tab navigated another live editor")
    } finally {
      nav.close()
    }
  } finally {
    d.close()
  }
})

/*
 * A tab opened by a go keeps key null until the next editor list names its
 * editor. A switch back to it in that window (the app chooser in another tab)
 * took it for a stopped editor's tab and reloaded it, and the edits made in it
 * went with the document.
 */
await check("go back to a new tab whose frame already shows its editor selects it without a reload", async () => {
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP)],
    active: "a",
    // The list does not name the 4104 editor yet, on any poll in this case.
    lists: [[SHOP]],
  })
  try {
    d.say("a", { type: "dezzi-desk:go", url: "http://localhost:4104/" }, "http://localhost:4101")
    const fresh = Object.entries(d.srcs()).find(([, src]) => src === "http://localhost:4104/")?.[0]
    assert.ok(fresh, "the go opened no tab")
    d.say(fresh, { type: "dezzi-desk:showing", name: "kiosk", page: "/" }, "http://localhost:4104")
    d.say(fresh, { type: "dezzi-desk:go", url: "http://localhost:4101/" }, "http://localhost:4104")
    assert.equal(d.selected(), "shop")
    d.say("a", { type: "dezzi-desk:go", url: "http://localhost:4104/#/elsewhere" }, "http://localhost:4101")
    assert.equal(d.selected(), "kiosk")
    assert.equal(d.frame(fresh).src, "http://localhost:4104/", "the new tab was reloaded, and its edits with it")

    // A new tab whose frame never said it shows the editor (a refused
    // connection) still loads the page it was sent.
    d.say("a", { type: "dezzi-desk:go", url: "http://localhost:4105/" }, "http://localhost:4101")
    const dead = Object.entries(d.srcs()).find(([, src]) => src === "http://localhost:4105/")?.[0]
    d.say(dead, { type: "dezzi-desk:go", url: "http://localhost:4101/" }, "http://localhost:4105")
    d.say("a", { type: "dezzi-desk:go", url: "http://localhost:4105/#/again" }, "http://localhost:4101")
    assert.equal(d.frame(dead).src, "http://localhost:4105/#/again", "a tab that never showed its editor kept its error page")
  } finally {
    d.close()
  }
})

// An editor tab replaced by another editor lost its unsent edits, and its
// own editor came back only as an offer.
await check("go from an editor tab never replaces its editor: an app with a tab is selected, one without opens beside it", async () => {
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP), tabOn("b", DOCS)],
    active: "a",
    lists: [[SHOP, DOCS]],
  })
  try {
    const before = d.srcs()
    d.say("a", { type: "dezzi-desk:go", url: "http://localhost:4102/guide" }, "http://localhost:4101")
    assert.equal(d.selected(), "docs")
    assert.deepEqual(d.srcs(), before, "a tab was reloaded")

    // One the list does not name yet: a new tab, drawn new rather than stopped.
    d.say("a", { type: "dezzi-desk:go", url: "http://127.0.0.1:4104/" }, "http://localhost:4101")
    assert.deepEqual(d.labels(), ["shop", "localhost:4104", "docs"])
    assert.equal(d.selected(), "localhost:4104")
    assert.equal(d.frame("a").src, before.a, "the asking editor was navigated away")
    assert.ok(Object.values(d.srcs()).includes("http://localhost:4104/"), "the new tab has no frame on the page")
    assert.equal(d.doc.querySelectorAll(".tab")[1].classList.contains("dead"), false, "a tab not yet listed is drawn stopped")
    await d.poll()
    assert.ok(d.labels().includes("shop"), "the asking editor lost its tab")

    const settled = JSON.stringify([d.srcs(), d.labels(), d.selected()])
    d.say(null, { type: "dezzi-desk:go", url: "http://localhost:4101/" }, "http://localhost:4102")
    d.say("b", { type: "dezzi-desk:go", url: "http://localhost:4101/" }, "https://example.test")
    d.say("b", { type: "dezzi-desk:go", url: "https://example.test/" }, "http://localhost:4102")
    d.say("b", { type: "dezzi-desk:go", url: "javascript:alert(1)" }, "http://localhost:4102")
    d.say("b", { type: "dezzi-desk:go", url: "http://127.0.0.1:3454/" }, "http://localhost:4102")
    d.say("b", { type: "dezzi-desk:go", url: "http://localhost:3454/" }, "http://localhost:4102")
    d.say("b", { type: "dezzi-desk:go", url: "http://localhost:3455/" }, "http://localhost:4102")
    // The start screen speaks only from a Home tab.
    d.say("b", { type: "dezzi-desk:go", url: "http://localhost:4101/" }, "http://localhost:3455")
    assert.equal(JSON.stringify([d.srcs(), d.labels(), d.selected()]), settled, "a refused go changed the tabs")
  } finally {
    d.close()
  }
})

await check("a Home tab that pressed Start becomes that editor's tab, and tabs on other editors are untouched", async () => {
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP), { id: "h1", kind: "home" }, tabOn("b", DOCS), tabOn("c", STUDIO)],
    active: "h1",
    lists: [[SHOP, DOCS, STUDIO]],
  })
  try {
    const before = d.srcs()
    d.say("h1", { type: "dezzi-desk:showing", name: "studio", page: "/#/canvas" }, "http://localhost:4103")
    // Only the older tab on the same editor merges away.
    assert.deepEqual(d.labels(), ["shop", "studio", "docs"])
    assert.deepEqual(d.srcs(), { a: before.a, h1: before.h1, b: before.b })
    assert.equal(d.selected(), "studio")
  } finally {
    d.close()
  }
})

// The tab kept the key of the editor it left, so the next list took the new
// editor for a restart of that one and emptied the tab once it was hidden.
await check("a tab that moved to another editor is not emptied by the next list", async () => {
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP)],
    active: "a",
    lists: [[SHOP], [SHOP, DOCS]],
  })
  try {
    d.say("a", { type: "dezzi-desk:showing", name: "docs", page: "/guide" }, "http://localhost:4102")
    d.doc.querySelectorAll(".tab")[0].click()
    await d.poll()
    assert.notEqual(d.frame("a").src, "about:blank")
    assert.deepEqual(d.labels(), ["New", "docs"])
  } finally {
    d.close()
  }
})

// A desk still coming up answers nothing; the first list that does arrive is
// the one that moves each saved tab to its app's last page.
await check("the first editor list that arrives moves every saved tab to its own app's last page", async () => {
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { src: "http://localhost:4101/" }), tabOn("b", DOCS, { src: "http://127.0.0.1:4102/old" })],
    active: "a",
    lists: [null, [{ ...SHOP, page: "/#/cart" }, { ...DOCS, page: "/guide" }, STUDIO]],
  })
  try {
    assert.deepEqual(d.srcs(), { a: "http://localhost:4101/", b: "http://localhost:4102/old" })
    await d.poll()
    assert.deepEqual(d.srcs(), { a: "http://localhost:4101/#/cart", b: "http://localhost:4102/guide" })
  } finally {
    d.close()
  }
})

// The first render loaded each saved page, and the first list then loaded the
// app's last page in the same frame.
await check("each saved editor tab loads once as the window opens, on its app's last page", async () => {
  const loads = []
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { src: "http://localhost:4101/" }), tabOn("b", DOCS)],
    active: "a",
    lists: [[{ ...SHOP, page: "/#/cart" }, { ...DOCS, page: "/guide" }]],
    setup(window) {
      const proto = window.HTMLIFrameElement.prototype
      const src = Object.getOwnPropertyDescriptor(proto, "src")
      Object.defineProperty(proto, "src", {
        configurable: true,
        get: src.get,
        set(value) {
          loads.push([this.dataset.id, value])
          src.set.call(this, value)
        },
      })
    },
  })
  try {
    assert.deepEqual(
      loads.filter(([id]) => id !== "h1"),
      [["a", "http://localhost:4101/#/cart"], ["b", "http://localhost:4102/guide"]]
    )
  } finally {
    d.close()
  }
})

await check("a desk that never answers holds the saved editor tabs back 1.5 s, then loads their saved pages", async () => {
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { src: "http://localhost:4101/cart" })],
    active: "a",
    lists: ["hang"],
  })
  try {
    assert.deepEqual(d.srcs(), {})
    assert.equal(d.booting(), true, "an empty window with no word of what it waits for")
    await sleep(1600)
    assert.deepEqual(d.srcs(), { a: "http://localhost:4101/cart" })
    assert.equal(d.booting(), false)
  } finally {
    d.close()
  }
})

// The window moved from 127.0.0.1 to localhost, and storage belongs to an
// origin: without the desk's copy the new window opened with one Home tab.
await check("saved tabs survive the move to localhost: the old page mirrors them, the new one restores them once", async () => {
  const old = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { src: "http://127.0.0.1:4101/old" })],
    active: "a",
    lists: [[SHOP]],
  })
  let copy
  try {
    assert.ok(old.puts.length >= 1, "the old page kept its tabs to itself")
    copy = old.puts.at(-1)
    assert.deepEqual(copy.tabs.map((t) => t.id), ["h1", "a"])
    assert.equal(copy.active, "a")
  } finally {
    old.close()
  }

  const fresh = await multiDesk({ lists: [[{ ...SHOP, page: "/#/cart" }]], remote: copy, url: "http://localhost:3454/" })
  try {
    assert.deepEqual(fresh.labels(), ["New", "shop"])
    assert.equal(fresh.selected(), "shop")
    assert.equal(fresh.frame("a").src, "http://localhost:4101/#/cart")
    assert.deepEqual(fresh.saved().tabs.map((t) => t.id), ["h1", "a"])
    assert.ok(fresh.puts.every((p) => p.tabs.some((t) => t.id === "a")), "a lone Home tab replaced the desk's copy")
  } finally {
    fresh.close()
  }

  // A desk that is down when the window opens: nothing is written until it answers.
  const late = await multiDesk({ lists: [null, [SHOP]], remote: copy, url: "http://localhost:3454/" })
  try {
    assert.deepEqual(late.puts, [])
    assert.equal(late.saved(), null)
    await late.poll()
    assert.deepEqual(late.labels(), ["New", "shop"])
    assert.ok(late.puts.every((p) => p.tabs.some((t) => t.id === "a")), "a lone Home tab replaced the desk's copy")
  } finally {
    late.close()
  }
})

/*
 * Measured in the real app: tabs closed a moment before quitting came back,
 * because Chrome quit before it wrote the page's last change, and the page
 * that opened next pushed that older copy over the desk's newer one.
 */
await check("a newer copy on the desk wins over older storage, and an older one does not", async () => {
  const older = { tabs: [tabOn("a", SHOP), tabOn("b", DOCS), { id: "h1", kind: "home" }], active: "h1", savedAt: 100 }
  const newer = { tabs: [tabOn("a", SHOP)], active: "a", savedAt: 200 }
  const lost = await multiDesk({
    url: "http://localhost:3454/",
    lists: [[SHOP, DOCS]],
    remote: newer,
    setup: (window) => window.localStorage.setItem("dezzi.desk.tabs.v1", JSON.stringify(older)),
  })
  try {
    // Only the shop tab: docs has no tab any more.
    assert.equal(lost.doc.querySelectorAll(".tab").length, 1)
    assert.deepEqual(lost.saved().tabs.map((t) => t.id), ["a"], "the older storage won over the desk's newer copy")
    assert.ok(lost.puts.every((p) => p.tabs.length === 1), "the older copy was pushed over the newer one")
  } finally {
    lost.close()
  }

  const kept = await multiDesk({
    url: "http://localhost:3454/",
    lists: [[SHOP, DOCS]],
    remote: older,
    setup: (window) => window.localStorage.setItem("dezzi.desk.tabs.v1", JSON.stringify(newer)),
  })
  try {
    assert.deepEqual(kept.saved().tabs.map((t) => t.id), ["a"], "an older desk copy replaced newer storage")
  } finally {
    kept.close()
  }
})

// Found in the real app after a restart: the tab in front showed the refused
// connection, its editor came back, and the tab stayed on the error page.
await check("the tab in front loads its editor when that editor comes back, once", async () => {
  const back = { ...SHOP, pid: 9, page: "/#/cart" }
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP), tabOn("b", DOCS)],
    active: "a",
    lists: [[DOCS], [DOCS], [back, DOCS], [back, DOCS]],
    url: "http://localhost:3454/",
  })
  try {
    const stopped = d.frame("a").src
    await d.poll()
    assert.equal(d.frame("a").src, stopped, "a tab with no editor was reloaded")
    await d.poll()
    assert.equal(d.frame("a").src, "http://localhost:4101/#/cart", "the tab in front stayed on the refused connection")
    const loaded = d.frame("a").src
    await d.poll()
    assert.equal(d.frame("a").src, loaded, "the tab loaded twice")
    assert.equal(d.frame("b").src.startsWith("http://localhost:4102"), true)
  } finally {
    d.close()
  }
})

/*
 * The poll had no guard: a tick that came while one poll still waited on the
 * desk (health waits on the start screen, restore on the tabs) ran a second
 * one beside it. Both restored, and in the app's first window both reopened
 * every saved window, so each came back twice.
 */
await check("a poll that comes while one is out waits for it: the tabs are restored once", async () => {
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP)],
    active: "a",
    lists: [[SHOP]],
    remote: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS)], active: "b", savedAt: Date.now() + 60_000 },
    url: "http://localhost:3454/",
    slow: 120,
  })
  try {
    // The first poll is still waiting on the desk.
    await d.poll()
    await d.poll()
    // Every poll out has answered before the window closes.
    await until(() => d.labels().length === 2, 3000)
    await sleep(400)
    assert.equal(d.gets.tabs, 1, `the window asked for its saved tabs ${d.gets.tabs} times`)
    assert.deepEqual(d.labels(), ["shop", "docs"])
  } finally {
    d.close()
  }
})

// A desk that did not hear a save (a 5xx) is sent it again; one that refused
// it for good (a 4xx: more than 100 tabs, or too large) is not asked again.
await check("a save the desk did not take is sent again on the next poll, and one it refused is not", async () => {
  for (const [status, again] of [[503, true], [400, false]]) {
    const d = await multiDesk({ tabs: [tabOn("a", SHOP)], active: "a", lists: [[SHOP]], url: "http://localhost:3454/", putStatus: status })
    try {
      const before = d.puts.length
      assert.ok(before >= 1, "the window saved nothing")
      await d.poll()
      await d.poll()
      assert.equal(d.puts.length > before, again, `after a ${status} the save was ${again ? "not " : ""}sent again`)
    } finally {
      d.close()
    }
  }
})

// The close button and the menu's Close tab are not there for a window's only
// tab; ⌘W used to close it anyway and put a fresh Home tab in its place.
await check("⌘W on a window's only tab leaves it, as its missing close button does", async () => {
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { src: "http://localhost:4101/cart" })], active: "a", lists: [[SHOP]], url: "http://localhost:3454/" })
  try {
    const frame = d.frame("a")
    assert.equal(d.doc.querySelector(".tab .close"), null)
    d.press({ key: "w" })
    assert.deepEqual(d.labels(), ["shop"])
    assert.equal(d.frame("a"), frame, "the editor's frame was dropped")
  } finally {
    d.close()
  }
})

// Journey b: Home's tab drew a close mark while selected, which invited
// closing the tab that holds the app list. Closing it stays possible from its
// menu and ⌘W.
await check("Home's tab has no close mark, selected or not; its menu still closes it", async () => {
  const d = await multiDesk({ tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP)], active: "h1", lists: [[SHOP]], url: "http://localhost:3454/" })
  try {
    const tab = (id) => d.doc.querySelector(`.tab[data-id="${id}"]`)
    assert.equal(tab("h1").getAttribute("aria-selected"), "true")
    assert.equal(tab("h1").querySelector(".close"), null, "the selected Home tab shows a close mark")
    assert.ok(tab("a").querySelector(".close"), "an app's tab lost its close mark")
    tab("a").click()
    assert.equal(tab("h1").querySelector(".close"), null, "Home shows a close mark when not selected")
    tab("h1").dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    const close = [...d.doc.querySelectorAll("#menu button")].find((b) => b.textContent === "Close tab")
    assert.ok(close && !close.disabled, "Home's menu lost Close tab")
    close.click()
    assert.deepEqual(d.labels(), ["shop"])
  } finally {
    d.close()
  }
})

/*
 * A start screen that stopped and came back on the same port left the Home
 * tab on the browser's error page from the outage, until it was reloaded by
 * hand. So did a desk that went away and came back.
 */
await check("a Home tab loads the start screen again once it is back", async () => {
  let up = true
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }],
    active: "h1",
    lists: [[]],
    url: "http://localhost:3454/",
    health: () => ({ startScreen: up ? {} : { ready: false, url: null, state: "backoff" } }),
  })
  try {
    const loads = []
    const proto = d.win.HTMLIFrameElement.prototype
    const src = Object.getOwnPropertyDescriptor(proto, "src")
    Object.defineProperty(d.frame("h1"), "src", { configurable: true, get: src.get, set(value) { loads.push(value); src.set.call(this, value) } })
    await d.poll()
    assert.deepEqual(loads, [], "Home loaded again with nothing changed")
    up = false
    await d.poll()
    assert.deepEqual(loads, [], "Home loaded while the start screen was down")
    assert.equal(d.booting(), false, "a Home tab that had loaded was covered")
    up = true
    await d.poll()
    assert.deepEqual(loads, ["http://localhost:3455"])
    await d.poll()
    assert.equal(loads.length, 1, "Home loaded twice")
  } finally {
    d.close()
  }
})

// A rename made while the desk was down was broadcast and kept in this
// origin's storage, but the next load took the desk's older names over it.
await check("a rename the desk did not hear survives a reload and reaches the desk once it answers", async () => {
  const deskNames = {}
  let deskUp = false
  const routes = (url, init) => {
    if (!url.includes("/api/names")) return undefined
    if (!deskUp) return Promise.reject(new Error("connection refused"))
    if (init?.method === "PUT") {
      const body = JSON.parse(init.body)
      if (body.name) deskNames[body.app] = body.name
      else delete deskNames[body.app]
    }
    return { ok: true, status: 200, json: async () => ({ names: { ...deskNames } }) }
  }
  const first = await multiDesk({ tabs: [tabOn("a", SHOP)], active: "a", lists: [[SHOP]], url: "http://localhost:3454/", routes })
  let storage
  try {
    first.doc.querySelector('.tab[data-id="a"]').dispatchEvent(new first.win.MouseEvent("dblclick", { bubbles: true }))
    const input = first.doc.querySelector("input.rename")
    assert.ok(input, "double-click opened no name field")
    input.value = "Storefront"
    input.dispatchEvent(new first.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
    await sleep(20)
    assert.deepEqual(first.labels(), ["Storefront"])
    assert.deepEqual(deskNames, {}, "a desk that is down took the name")
    const store = first.win.localStorage
    storage = Object.fromEntries(Array.from({ length: store.length }, (_, i) => [store.key(i), store.getItem(store.key(i))]))
  } finally {
    first.close()
  }
  deskUp = true
  const again = await multiDesk({
    lists: [[SHOP]],
    url: "http://localhost:3454/",
    routes,
    setup: (window) => {
      for (const [k, v] of Object.entries(storage)) window.localStorage.setItem(k, v)
    },
  })
  try {
    await again.poll()
    assert.deepEqual(again.labels(), ["Storefront"], "the desk's older names replaced the rename")
    assert.deepEqual(deskNames, { [SHOP.url]: "Storefront" }, "the rename never reached the desk")
    assert.equal(again.win.localStorage.getItem("dezzi.desk.tabs.v1.names.pending"), "{}", "the rename is still waiting after the desk took it")
  } finally {
    again.close()
  }
})

/*
 * Phil: a tip that repeats a name the tab already shows in full says nothing.
 * It names the tab only when the tab cuts the name short, and always gives
 * the localhost address of what the tab shows.
 */
await check("hovering a tab gives its localhost address, and its full name only when the tab cuts it short", async () => {
  const LONG = { ...SHOP, name: "customer-onboarding-dashboard-experiment", appUrl: "http://127.0.0.1:3041" }
  const SHORT = { ...DOCS, appUrl: "http://127.0.0.1:5173" }
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", LONG), tabOn("b", SHORT)],
    active: "a",
    lists: [[LONG, SHORT]],
    // jsdom lays nothing out: a label 7px a letter wide in a 120px tab body.
    setup(window) {
      Object.defineProperty(window.HTMLElement.prototype, "scrollWidth", {
        get() {
          return this.classList.contains("label") ? this.textContent.length * 7 : 0
        },
      })
      Object.defineProperty(window.HTMLElement.prototype, "clientWidth", {
        get() {
          return this.classList.contains("label") ? 120 : 0
        },
      })
    },
  })
  try {
    await d.poll()
    const tip = d.doc.getElementById("tip")
    const shown = () => [...tip.children].filter((line) => !line.hidden).map((line) => line.textContent)
    const hover = (el) => el.dispatchEvent(new d.win.MouseEvent("pointerover", { bubbles: true }))
    const [, a] = d.doc.querySelectorAll(".tab")
    assert.equal(a.title, "", "a native title tip would show beside this one")
    hover(a.querySelector(".label"))
    assert.equal(tip.classList.contains("open"), true)
    assert.deepEqual(shown(), [LONG.name, "localhost:3041"], "a name cut short is not given in full, or the address is not the app's")
    await d.poll()
    assert.equal(tip.classList.contains("open"), true, "the redraw closed the tip under the pointer")
    assert.deepEqual(shown(), [LONG.name, "localhost:3041"])

    const next = d.doc.querySelectorAll(".tab")[2]
    next.dispatchEvent(new d.win.MouseEvent("pointerout", { bubbles: true, relatedTarget: d.doc.querySelectorAll(".tab")[0] }))
    hover(d.doc.querySelectorAll(".tab")[0])
    assert.deepEqual(shown(), ["localhost:3455"], "Home, shown in full, was named again")

    d.doc.querySelectorAll(".tab")[2].dispatchEvent(new d.win.MouseEvent("pointerdown", { bubbles: true }))
    assert.equal(tip.classList.contains("open"), false, "a press leaves the tip open")
    hover(d.doc.querySelectorAll(".tab")[2])
    assert.equal(tip.classList.contains("open"), false, "the tip came back before the pointer left the pressed tab")
    d.doc.querySelectorAll(".tab")[2].dispatchEvent(new d.win.MouseEvent("pointerout", { bubbles: true, relatedTarget: d.doc.body }))
    hover(d.doc.querySelectorAll(".tab")[2])
    assert.deepEqual(shown(), ["localhost:5173"])
    d.doc.querySelectorAll(".tab")[2].dispatchEvent(new d.win.MouseEvent("pointerout", { bubbles: true, relatedTarget: d.doc.body }))
    assert.equal(tip.classList.contains("open"), false, "the tip stayed after the pointer left the strip")
  } finally {
    d.close()
  }
})

await check("a stopped editor's tab is drawn stopped while the others stay live, and ⌘1–9, ⌘W, ⌘T act on tabs", async () => {
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP), tabOn("b", DOCS)],
    active: "a",
    lists: [[SHOP, DOCS], [DOCS]],
  })
  try {
    await d.poll()
    const [, a, b] = d.doc.querySelectorAll(".tab")
    assert.equal(a.classList.contains("dead"), true)
    assert.equal(b.classList.contains("dead"), false)

    d.press({ key: "3" })
    assert.equal(d.selected(), "docs")
    d.press({ key: "1" })
    assert.equal(d.selected(), "New")
    d.press({ key: "9" })
    assert.equal(d.selected(), "docs")
    d.press({ key: "2" })
    d.press({ key: "w" })
    assert.deepEqual(d.labels(), ["New", "docs"])
    assert.equal(d.selected(), "docs")
    d.press({ key: "t" })
    assert.deepEqual(d.labels(), ["New", "docs", "New"])
    assert.equal(d.doc.querySelectorAll(".tab")[2].getAttribute("aria-selected"), "true")
  } finally {
    d.close()
  }
})

await check("Open in Mac app for a second editor opens its own tab, and a tab emptied in the background loads once", async () => {
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP)],
    active: "h1",
    lists: [[SHOP, DOCS], [{ ...SHOP, pid: 9 }, DOCS]],
  })
  try {
    const shopSrc = d.frame("a").src
    d.hand("http://127.0.0.1:4102/guide")
    assert.deepEqual(d.labels(), ["New", "shop", "docs"])
    assert.equal(d.selected(), "docs")
    assert.equal(d.frame("a").src, shopSrc)

    // Restarted while hidden: emptied, to load when next opened.
    d.doc.querySelectorAll(".tab")[0].click()
    await d.poll()
    const frame = d.frame("a")
    assert.equal(frame.src, "about:blank")
    const sets = []
    Object.defineProperty(frame, "src", { configurable: true, get: () => sets.at(-1), set: (v) => sets.push(v) })
    d.hand("http://127.0.0.1:4101/cart")
    d.doc.querySelectorAll(".tab")[0].click()
    d.doc.querySelectorAll(".tab")[1].click()
    assert.deepEqual(sets, ["http://localhost:4101/cart"], "the tab loaded more than once")
  } finally {
    d.close()
  }
})

/*
 * Found in the real app: the reload button set the frame's src to the page it
 * already showed. Apps route by hash, and a src that differs only after the #
 * is a same-document navigation, so the prototype never reloaded.
 */
await check("the reload button loads the active tab's page in a new frame and leaves the other tabs alone", async () => {
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { src: "http://localhost:4101/#/cart" }), tabOn("b", DOCS)],
    active: "a",
    lists: [[SHOP, DOCS]],
  })
  try {
    const old = d.frame("a"), other = d.frame("b")
    // The editor reports a page change inside the app after the tab loaded.
    d.say("a", { type: "dezzi-desk:showing", name: "shop", page: "/#/checkout" }, "http://localhost:4101")
    d.doc.getElementById("reload").click()
    const fresh = d.frame("a")
    assert.notEqual(fresh, old, "the frame was only given its src again, which a hash route ignores")
    assert.equal(old.isConnected, false)
    assert.equal(fresh.src, "http://localhost:4101/#/checkout", "the reload left the page the editor was on")
    assert.equal(fresh.hidden, false)
    assert.equal(fresh.name, "dezzi-desk:a")
    assert.equal(d.frame("b"), other, "another tab was reloaded")
    assert.equal(d.doc.querySelectorAll('iframe[data-id="a"]').length, 1)
  } finally {
    d.close()
  }
})

await check("reloading drops an in-page anchor, keeps query params and hash routes, and works from ⌘R", async () => {
  const ANCHORED = "http://localhost:4101/redesign/u1/?look=7&bg=5&code=2&cards=1&type=1&logosize=500&logox=175#teams"
  const CLEAN = "http://localhost:4101/redesign/u1/?look=7&bg=5&code=2&cards=1&type=1&logosize=500&logox=175"
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { src: ANCHORED }), tabOn("b", DOCS, { src: "http://localhost:4102/#!/settings" })],
    active: "a",
    lists: [[SHOP, DOCS]],
  })
  try {
    const old = d.frame("a"), other = d.frame("b")
    d.doc.getElementById("reload").click()
    const fresh = d.frame("a")
    assert.notEqual(fresh, old, "the frame was not replaced on reload")
    assert.equal(fresh.src, CLEAN, "the in-page anchor stayed on the reloaded URL or query params were lost")
    assert.equal(d.saved().tabs[0].src, CLEAN, "the cleaned URL was not persisted")
    assert.equal(d.frame("b"), other, "another tab was reloaded")

    // Trailing empty # is dropped too, and ⌘R on the strip reloads the active tab.
    d.say("a", { type: "dezzi-desk:showing", name: "shop", page: "/redesign/u1/?look=7#" }, "http://localhost:4101")
    const beforeKey = d.frame("a")
    d.win.dispatchEvent(new d.win.KeyboardEvent("keydown", { key: "r", metaKey: true, bubbles: true, cancelable: true }))
    assert.notEqual(d.frame("a"), beforeKey, "⌘R on the strip did not reload the active tab")
    assert.equal(d.frame("a").src, "http://localhost:4101/redesign/u1/?look=7")

    // ⌘R relayed from the editor frame reloads the active tab and strips its anchor; ⇧⌘R is left for the window.
    d.say("a", { type: "dezzi-desk:showing", name: "shop", page: "/redesign/u1/?look=7#faq" }, "http://localhost:4101")
    const beforeShift = d.frame("a")
    d.say("a", { type: "dezzi-desk:tab-key", key: "r", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, "http://localhost:4101")
    assert.equal(d.frame("a"), beforeShift, "⇧⌘R reloaded the tab instead of leaving it to the window")
    d.say("a", { type: "dezzi-desk:tab-key", key: "r", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, "http://localhost:4101")
    assert.notEqual(d.frame("a"), beforeShift, "⌘R from the editor did not reload the active tab")
    assert.equal(d.frame("a").src, "http://localhost:4101/redesign/u1/?look=7")

    // Hashbang routes (#!/settings) are pages, not scroll anchors, and stay on reload.
    d.doc.querySelector('.tab[data-id="b"]').click()
    const beforeHashbang = d.frame("b")
    d.doc.getElementById("reload").click()
    assert.notEqual(d.frame("b"), beforeHashbang)
    assert.equal(d.frame("b").src, "http://localhost:4102/#!/settings")
  } finally {
    d.close()
  }
})

await check("a reloaded desk window drops the active tab's in-page anchor from saved tabs and server page, keeping hash routes", async () => {
  const reloadNav = (win) => {
    win.performance.getEntriesByType = (type) => (type === "navigation" ? [{ type: "reload" }] : [])
  }
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { src: "http://localhost:4101/redesign/u1/?look=7#teams" }), tabOn("b", DOCS, { src: "http://localhost:4102/guide#intro" })],
    active: "a",
    lists: [[{ ...SHOP, page: "/redesign/u1/?look=7#teams" }, DOCS]],
    setup: reloadNav,
  })
  try {
    assert.equal(d.frame("a").src, "http://localhost:4101/redesign/u1/?look=7", "the active tab kept its anchor across a window reload")
    assert.equal(d.frame("b").src, "http://localhost:4102/guide#intro", "an inactive tab was rewritten")
  } finally {
    d.close()
  }
  const routed = await multiDesk({
    tabs: [tabOn("a", SHOP, { src: "http://localhost:4101/#/checkout" })],
    active: "a",
    lists: [[{ ...SHOP, page: "/#/checkout" }]],
    setup: reloadNav,
  })
  try {
    assert.equal(routed.frame("a").src, "http://localhost:4101/#/checkout", "a hash-router route was stripped on window reload")
  } finally {
    routed.close()
  }
})

/*
 * Phil, 2026-11-11: the app's dev server went away, its editor ended, and the
 * tab stayed. He started the dev server again and pressed Reload: "refused to
 * connect", because Reload only reloaded the frame at the dead editor's port.
 * "If I refresh and the tab uses the same port, it should just load the
 * prototype that was restarted." A stopped tab that knows its app asks the
 * desk to start that app's editor when it comes to the front or is reloaded
 * (POST /api/editors/start), and loads it once it is up.
 */
const SHOP_APP = "/p/shop|5173"
const startRoute = (answers) => {
  const asks = []
  const pending = []
  const route = (url, init) => {
    if (!url.includes("/api/editors/start")) return undefined
    asks.push(JSON.parse(init.body))
    const next = typeof answers === "function" ? answers(asks.length, asks.at(-1)) : answers
    const reply = (body) => ({ ok: true, status: 200, json: async () => body })
    if (next === "defer") return new Promise((resolve) => pending.push((body) => resolve(reply(body))))
    return reply(next)
  }
  return { asks, route, answer: (body) => pending.shift()(body) }
}
const sheet = (d) => ({
  shown: d.booting(),
  title: d.doc.getElementById("bootTitle").textContent,
  text: d.doc.getElementById("bootText").hidden ? null : d.doc.getElementById("bootText").textContent,
  // Under way: the avatar thinks (or greets, at launch); without the avatar
  // bundle, the spinner shows.
  spinner: d.doc.getElementById("bootSpin") ? !d.doc.getElementById("bootSpin").hidden : ["think", "greet"].includes(d.doc.querySelector("#boot .de-avatar").getAttribute("data-emotion")),
  command: !d.doc.getElementById("bootCmd").hidden,
})
const STARTING = { shown: true, title: "Starting…", text: null, spinner: true, command: false }
/** Records every load of a frame: a src given to it. */
const watchLoads = (d, frame) => {
  const loads = []
  const src = Object.getOwnPropertyDescriptor(d.win.HTMLIFrameElement.prototype, "src")
  Object.defineProperty(frame, "src", { configurable: true, get: src.get, set(value) { loads.push(value); src.set.call(this, value) } })
  return loads
}

await check("a tab whose editor leaves the list while it is in front asks for nothing", async () => {
  const start = startRoute({ state: "starting", id: "1" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[SHOP], [], []], url: "http://localhost:3454/", routes: start.route })
  try {
    await d.poll()
    await d.poll()
    assert.equal(d.doc.querySelector('.tab[data-id="a"]').classList.contains("dead"), true)
    assert.deepEqual(start.asks, [], "a Stop pressed elsewhere was fought by starting the editor again")
    assert.equal(d.booting(), false)
  } finally {
    d.close()
  }
})

await check("Reload on a stopped tab asks the desk for its app's editor, says Starting…, and loads it in a new frame once", async () => {
  const start = startRoute("defer")
  const back = { ...SHOP, pid: 9 }
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP, src: "http://localhost:4101/#/checkout" }), tabOn("b", DOCS)],
    active: "a",
    lists: [[SHOP, DOCS], [DOCS], [DOCS], [back, DOCS]],
    url: "http://localhost:3454/",
    routes: start.route,
  })
  try {
    await d.poll()
    const old = d.frame("a"), other = d.frame("b")
    d.doc.getElementById("reload").click()
    assert.deepEqual(start.asks, [{ app: SHOP_APP }])
    assert.deepEqual(sheet(d), STARTING)
    assert.equal(d.frame("a"), old, "the frame was reloaded onto the dead port before the editor was up")
    // A poll while the ask is out asks nothing more.
    await d.poll()
    assert.equal(start.asks.length, 1, "a second ask went out while one was out")
    start.answer({ state: "ready", url: "http://localhost:4101/#/home" })
    await sleep(10)
    const fresh = d.frame("a")
    assert.notEqual(fresh, old, "the editor loaded in the frame that showed the refused connection")
    assert.equal(old.isConnected, false)
    assert.equal(fresh.src, "http://localhost:4101/#/checkout", "the tab left the page it was on")
    assert.equal(d.booting(), false)
    assert.equal(d.frame("b"), other, "another tab was reloaded")
    const loads = watchLoads(d, fresh)
    await d.poll()
    assert.deepEqual(loads, [], "the next list naming the editor loaded the tab again")
    assert.equal(d.frame("a"), fresh)
    assert.equal(d.doc.querySelector('.tab[data-id="a"]').classList.contains("dead"), false)
    assert.equal(start.asks.length, 1)
  } finally {
    d.close()
  }
})

await check("Reload on a stopped tab strips its in-page anchor before reviving", async () => {
  const start = startRoute("defer")
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP, src: "http://localhost:4101/redesign/u1/?look=7#teams" })],
    active: "a",
    lists: [[SHOP], [], []],
    url: "http://localhost:3454/",
    routes: start.route,
  })
  try {
    await d.poll()
    d.doc.getElementById("reload").click()
    start.answer({ state: "ready", url: "http://localhost:4101/" })
    await sleep(10)
    assert.equal(d.frame("a").src, "http://localhost:4101/redesign/u1/?look=7")
  } finally {
    d.close()
  }
})

await check("an editor the list names before the desk answers loads the tab once, and the late answer loads nothing", async () => {
  const start = startRoute("defer")
  const back = { ...SHOP, pid: 9 }
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[SHOP], [], [back]], url: "http://localhost:3454/", routes: start.route })
  try {
    await d.poll()
    d.doc.getElementById("reload").click()
    assert.equal(start.asks.length, 1)
    const frame = d.frame("a")
    const loads = watchLoads(d, frame)
    await d.poll()
    assert.equal(loads.length, 1, "the editor that came back was not loaded")
    assert.equal(d.booting(), false)
    start.answer({ state: "ready", url: "http://localhost:4101/" })
    await sleep(10)
    assert.equal(d.frame("a"), frame, "the late answer loaded the tab a second time")
    assert.equal(loads.length, 1, "the late answer loaded the tab a second time")
    await d.poll()
    assert.equal(start.asks.length, 1)
  } finally {
    d.close()
  }
})

await check("selecting a stopped tab asks for its editor, and the first list with a stopped tab in front asks too", async () => {
  const start = startRoute({ state: "starting", id: "3" })
  const d = await multiDesk({ tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP })], active: "h1", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    assert.deepEqual(start.asks, [], "a tab in the background asked")
    d.doc.querySelectorAll(".tab")[1].click()
    assert.deepEqual(start.asks, [{ app: SHOP_APP }])
    await sleep(10)
    assert.deepEqual(sheet(d), STARTING)
    // Asked again with the id on each poll, until it settles.
    await d.poll()
    assert.deepEqual(start.asks.at(-1), { app: SHOP_APP, id: "3" })
  } finally {
    d.close()
  }
  const front = startRoute({ state: "starting", id: "4" })
  const opened = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[DOCS]], url: "http://localhost:3454/", routes: front.route })
  try {
    assert.deepEqual(front.asks, [{ app: SHOP_APP }], "the window opened on a stopped tab and asked nothing, or asked twice")
    assert.deepEqual(sheet(opened), STARTING)
  } finally {
    opened.close()
  }
})

await check("an app that is not running says so, is asked about on every poll, and loads once the desk says it is up", async () => {
  let answer = { state: "not-running", address: "localhost:5173" }
  const start = startRoute(() => answer)
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    await sleep(10)
    assert.deepEqual(sheet(d), { shown: true, title: "shop is not running", text: "Start the app on localhost:5173, and this tab loads it.", spinner: false, command: false })
    assert.equal(d.doc.querySelector('.tab[data-id="a"]').classList.contains("dead"), true, "the strip stopped drawing the tab stopped")
    await d.poll()
    await d.poll()
    assert.equal(start.asks.length, 3, "a poll did not ask again")
    assert.deepEqual(start.asks.at(-1), { app: SHOP_APP })
    const old = d.frame("a")
    answer = { state: "ready", url: "http://localhost:4101/" }
    await d.poll()
    assert.notEqual(d.frame("a"), old)
    assert.equal(d.frame("a").src, "http://localhost:4101/")
    assert.equal(d.booting(), false)
    await d.poll()
    assert.equal(start.asks.length, 4, "a tab that loaded asked again")
  } finally {
    d.close()
  }
})

await check("a not-running app that Dezzi can start shows Start app, its hover tooltip, transitions to Starting, handles failure with Try again, and loads once ready", async () => {
  let reply = { state: "not-running", address: "localhost:5173", canStart: true, startHint: "Runs npm run dev" }
  const start = startRoute((_n, body) => (typeof reply === "function" ? reply(body) : reply))
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP }), { id: "h1", kind: "home" }],
    active: "a",
    lists: [[]],
    url: "http://localhost:3454/",
    routes: start.route,
  })
  try {
    await sleep(10)
    assert.deepEqual(sheet(d), {
      shown: true,
      title: "shop is not running",
      text: "Starts on localhost:5173 and loads in this tab.",
      spinner: false,
      command: false,
    })
    const btn = d.doc.getElementById("bootAction")
    const tip = d.doc.getElementById("tip")
    assert.equal(btn.hidden, false, "Start app CTA was hidden when canStart is true")
    assert.equal(btn.textContent, "Start app")
    assert.equal(btn.getAttribute("aria-label"), "Start app, shop")
    assert.equal(btn.title, "", "Start app uses the custom tooltip, never native title")

    // Hovering Start app opens the concise tooltip and Escape dismisses it.
    btn.dispatchEvent(new d.win.MouseEvent("pointerenter", { bubbles: false }))
    assert.equal(tip.classList.contains("open"), true, "hovering Start app did not open its tooltip")
    assert.equal(tip.lastChild.textContent, "Runs npm run dev")
    assert.equal(btn.getAttribute("aria-describedby"), "tip")
    d.press({ key: "Escape" })
    assert.equal(tip.classList.contains("open"), false, "Escape did not close the Start app tooltip")
    assert.equal(btn.getAttribute("aria-describedby"), null)

    // Clicking Start app immediately enters Starting shop… (think) and sends startApp: true once.
    reply = (body) =>
      body.startApp
        ? { state: "starting-app", jobId: "job_1", address: "localhost:5173", message: "CloudCode is finding how to start shop…" }
        : { state: "starting-app", jobId: "job_1", address: "localhost:5173", message: "Starting shop…" }
    btn.click()
    assert.equal(d.doc.getElementById("bootTitle").textContent, "Starting shop…")
    assert.equal(d.doc.getElementById("bootText").textContent, "Waiting for localhost:5173…")
    assert.equal(d.doc.querySelector("#boot .de-avatar").getAttribute("data-emotion"), "think")
    assert.equal(btn.hidden, true)
    await sleep(10)
    assert.deepEqual(start.asks.at(-1), { app: SHOP_APP, startApp: true })
    assert.equal(d.doc.getElementById("bootText").textContent, "CloudCode is finding how to start shop…")

    // Subsequent poll follows jobId and never re-sends startApp: true.
    await d.poll()
    assert.deepEqual(start.asks.at(-1), { app: SHOP_APP, jobId: "job_1" })
    assert.equal(d.doc.getElementById("bootText").textContent, "Waiting for localhost:5173…")

    // Failure keeps the message on screen, stops passive polls, and shows Try again.
    reply = { state: "start-failed", address: "localhost:5173", message: "Could not start shop (exited with code 1).", canStart: true }
    await d.poll()
    assert.equal(d.doc.getElementById("bootTitle").textContent, "shop did not start")
    assert.equal(d.doc.getElementById("bootText").textContent, "Could not start shop (exited with code 1).")
    assert.equal(d.doc.querySelector("#boot .de-avatar").getAttribute("data-emotion"), "oops")
    assert.equal(btn.hidden, false)
    assert.equal(btn.textContent, "Try again")
    assert.equal(btn.getAttribute("aria-label"), "Try again to start shop")
    const countOnFail = start.asks.length
    await d.poll()
    assert.equal(start.asks.length, countOnFail, "a poll overwrote the start failure")

    // Clicking Try again retries with startApp: true and loads the editor once ready.
    reply = { state: "ready", url: "http://localhost:4101/" }
    btn.click()
    await sleep(10)
    assert.deepEqual(start.asks.at(-1), { app: SHOP_APP, startApp: true })
    assert.equal(d.booting(), false)
    assert.equal(btn.hidden, true)
    assert.equal(btn.getAttribute("aria-label"), null)
    assert.equal(d.frame("a").src, "http://localhost:4101/")
  } finally {
    d.close()
  }
})

await check("a not-running app that Dezzi cannot start hides the Start app button and clears stale aria-label", async () => {
  let reply = { state: "not-running", address: "localhost:5173", canStart: true }
  const start = startRoute(() => reply)
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    await sleep(10)
    const btn = d.doc.getElementById("bootAction")
    assert.equal(btn.hidden, false)
    reply = { state: "not-running", address: "localhost:5173" }
    await d.poll()
    assert.equal(btn.hidden, true)
    assert.equal(btn.getAttribute("aria-label"), null)
    assert.equal(d.doc.getElementById("bootText").textContent, "Start the app on localhost:5173, and this tab loads it.")
  } finally {
    d.close()
  }
})

await check("a stopped tab whose app moved to another port takes the new port, keeps its name, and loads there", async () => {
  const MOVED_APP = "/p/shop|5180"
  const start = startRoute((n) => (n === 1 ? { state: "moved", app: MOVED_APP, address: "localhost:5180" } : { state: "ready", url: "http://localhost:4105/" }))
  const names = { [SHOP_APP]: "Checkout" }
  const nameRoute = (url, init) => {
    if (!url.includes("/api/names")) return undefined
    if (init?.method === "PUT") {
      const { app, name } = JSON.parse(init.body)
      if (name) names[app] = name
      else delete names[app]
    }
    return { ok: true, status: 200, json: async () => ({ names: { ...names } }) }
  }
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: (url, init) => nameRoute(url, init) ?? start.route(url, init) })
  try {
    await until(() => start.asks.length >= 2)
    await sleep(10)
    assert.deepEqual(start.asks, [{ app: SHOP_APP }, { app: MOVED_APP }], "the tab did not ask again for its app on the new port")
    assert.equal(d.frame("a").src, "http://localhost:4105/")
    assert.equal(d.booting(), false)
    const saved = d.saved().tabs.find((t) => t.id === "a")
    assert.equal(saved.app, MOVED_APP)
    assert.equal(saved.url, "http://localhost:4105")
    assert.equal(names[MOVED_APP], "Checkout", "the tab's name stayed on the old port")
    assert.deepEqual(d.labels(), ["Checkout"])
    assert.equal(d.doc.getElementById("toastText").textContent, "Checkout moved to localhost:5180.", "the toast drops the period its siblings end with")
  } finally {
    d.close()
  }
})

await check("leaving a stopped tab stops its asks", async () => {
  const start = startRoute({ state: "not-running", address: "localhost:5173" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP }), { id: "h1", kind: "home" }], active: "a", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    assert.equal(start.asks.length, 1)
    d.doc.querySelectorAll(".tab")[1].click()
    await d.poll()
    await d.poll()
    assert.equal(start.asks.length, 1, "a tab in the background was still asked about")
    assert.equal(d.booting(), false, "Home was covered by the stopped tab's sheet")
  } finally {
    d.close()
  }
})

await check("another app on the port and an editor that did not start say so, and only Reload asks again after a failure", async () => {
  const other = startRoute({ state: "other-app" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: other.route })
  try {
    await sleep(10)
    // No address in the answer: the port the tab's app was on.
    assert.deepEqual(sheet(d), { shown: true, title: "Another app is on localhost:5173", text: "Choose it on Home, or start shop there instead.", spinner: false, command: false })
    await d.poll()
    assert.equal(other.asks.length, 2, "a poll did not ask again while another app had the port")
  } finally {
    d.close()
  }
  let failure = { state: "failed", message: "There is no folder at /p/shop." }
  const failed = startRoute(() => failure)
  const f = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: failed.route })
  try {
    await sleep(10)
    assert.deepEqual(sheet(f), { shown: true, title: "The editor for shop did not start", text: "There is no folder at /p/shop.", spinner: false, command: false })
    await f.poll()
    await f.poll()
    assert.equal(failed.asks.length, 1, "a poll asked again after a failure")
    failure = { state: "failed" }
    f.doc.getElementById("reload").click()
    await sleep(10)
    assert.equal(failed.asks.length, 2, "Reload did not ask again")
    assert.deepEqual(sheet(f), { shown: true, title: "The editor for shop did not start", text: "Reload this tab to try again.", spinner: false, command: false })
  } finally {
    f.close()
  }
})

await check("a stopped tab that does not know its app reloads its frame as before and asks for nothing", async () => {
  const start = startRoute({ state: "starting", id: "1" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { src: "http://localhost:4101/#/cart" })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    const old = d.frame("a")
    d.doc.getElementById("reload").click()
    assert.notEqual(d.frame("a"), old)
    assert.equal(d.frame("a").src, "http://localhost:4101/#/cart")
    assert.equal(d.booting(), false)
    assert.deepEqual(start.asks, [])
  } finally {
    d.close()
  }
})

await check("an editor that comes back on another port moves the tab there, in the saved copy too", async () => {
  const start = startRoute({ state: "ready", url: "http://localhost:4109/#/cart" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP, src: "http://localhost:4101/#/old" })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    await sleep(10)
    assert.equal(d.frame("a").src, "http://localhost:4109/#/cart")
    const saved = d.saved().tabs[0]
    assert.equal(saved.url, "http://localhost:4109")
    assert.equal(saved.src, "http://localhost:4109/#/cart")
    assert.equal(saved.key, null, "the tab kept the stopped editor's key")
    assert.equal(saved.app, SHOP_APP)
  } finally {
    d.close()
  }
})

/** Moves the page's clock: the grace a new tab gets is counted on Date.now. */
const skewClock = (d) => {
  const real = d.win.Date.now.bind(d.win.Date)
  let skew = 0
  d.win.Date.now = () => real() + skew
  return (ms) => (skew += ms)
}
const dead = (d, id) => d.doc.querySelector(`.tab[data-id="${id}"]`).classList.contains("dead")

/*
 * Found in a real browser: a revived tab (key null, "new" until a list names
 * its editor) whose editor stopped again before any list named it stayed new
 * for good. It was never drawn stopped, and Reload reloaded the frame onto
 * the dead port: the original bug again. Two lists that arrived and 5 s
 * since its frame loaded without its editor make it a stopped tab.
 */
await check("a revived tab whose editor no list names is stopped after its grace, and Reload asks for its editor again", async () => {
  const start = startRoute({ state: "ready", url: "http://localhost:4101/" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    const later = skewClock(d)
    assert.equal(start.asks.length, 1)
    assert.equal(dead(d, "a"), false, "the tab the desk just loaded is drawn stopped")
    // Two lists, under 5 s.
    await d.poll()
    await d.poll()
    assert.equal(dead(d, "a"), false, "a tab two quick lists did not name was taken for stopped")
    later(6000)
    await d.poll()
    assert.equal(dead(d, "a"), true, "a tab no list names stayed new for good")
    assert.notEqual(d.saved().tabs[0].key, null, "the tab is saved as new, and would be new again when the window reopens")
    await d.poll()
    assert.equal(start.asks.length, 1, "a tab that stopped by itself in front started its editor again")
    assert.equal(d.booting(), false)

    // Reload starts it, and the grace starts over: 5 s, but one list, is not enough.
    d.doc.getElementById("reload").click()
    await sleep(10)
    assert.equal(start.asks.length, 2, "Reload on the stopped tab did not ask for its editor")
    assert.equal(dead(d, "a"), false)
    later(6000)
    await d.poll()
    assert.equal(dead(d, "a"), false, "one list was enough")
    await d.poll()
    assert.equal(dead(d, "a"), true)
  } finally {
    d.close()
  }
})

await check("a tab saved before its editor was named, whose editor is gone, is stopped the same way", async () => {
  const start = startRoute({ state: "not-running", address: "localhost:5173" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP, key: null })], active: "a", lists: [[DOCS]], url: "http://localhost:3454/", routes: start.route })
  try {
    const later = skewClock(d)
    assert.equal(dead(d, "a"), false)
    await d.poll()
    later(6000)
    await d.poll()
    assert.equal(dead(d, "a"), true)
    assert.deepEqual(start.asks, [], "a tab that stopped by itself asked for its editor")
    d.doc.getElementById("reload").click()
    await sleep(10)
    assert.deepEqual(start.asks, [{ app: SHOP_APP }])
    assert.equal(sheet(d).title, "shop is not running")
  } finally {
    d.close()
  }
})

await check("a new tab that the next list names is live, and never stopped or loaded again", async () => {
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP, key: null })], active: "a", lists: [[], [SHOP]], url: "http://localhost:3454/" })
  try {
    const later = skewClock(d)
    const frame = d.frame("a")
    const loads = watchLoads(d, frame)
    later(6000)
    await d.poll()
    await d.poll()
    later(6000)
    await d.poll()
    assert.equal(dead(d, "a"), false)
    assert.equal(d.saved().tabs[0].key, `${SHOP.url}#${SHOP.pid}`)
    assert.equal(d.frame("a"), frame)
    assert.deepEqual(loads, [])
  } finally {
    d.close()
  }
})

/*
 * "Open in Mac app" onto a stopped tab kept its old key: the tab was still
 * stopped until the next list, so coming to the front also started a
 * revival, and the tab loaded twice.
 */
await check("a page handed over onto a stopped tab loads once and asks the desk nothing", async () => {
  const start = startRoute({ state: "ready", url: "http://localhost:4101/" })
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP })],
    active: "h1",
    lists: [[DOCS], [{ ...SHOP, pid: 9 }, DOCS]],
    url: "http://localhost:3454/",
    routes: start.route,
  })
  try {
    const frame = d.frame("a")
    const loads = watchLoads(d, frame)
    d.hand("http://127.0.0.1:4101/cart")
    await sleep(10)
    assert.equal(d.selected(), "shop")
    assert.equal(d.frame("a"), frame, "the tab was loaded again in a new frame")
    assert.deepEqual(loads, ["http://localhost:4101/cart"])
    assert.deepEqual(start.asks, [], "the handed page also started a revival")
    await d.poll()
    assert.equal(dead(d, "a"), false)
    assert.equal(d.frame("a"), frame)
    assert.deepEqual(loads, ["http://localhost:4101/cart"], "the next list loaded the tab again")
    assert.deepEqual(start.asks, [])
  } finally {
    d.close()
  }
})

/*
 * Found in review: an editor back on another port that a live tab already
 * showed (opened from Home after the port moved) had that tab closed under
 * it, with its unsent edits, here and in other windows. The tab on the
 * running editor is the one to show; the stopped tab is the duplicate.
 */
const SHOP_MOVED = { name: "shop", url: "http://localhost:4109", pid: 5, projectRoot: "/p/shop" }
await check("a revival whose editor another tab here shows selects that tab untouched and closes the stopped one", async () => {
  const start = startRoute("defer")
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", SHOP_MOVED, { app: SHOP_APP, src: "http://localhost:4109/#/edits" }), { id: "h1", kind: "home" }],
    active: "a",
    lists: [[SHOP_MOVED]],
    url: "http://localhost:3454/",
    routes: start.route,
  })
  try {
    assert.equal(start.asks.length, 1)
    const b = d.frame("b"), home = d.frame("h1")
    const loads = watchLoads(d, b)
    start.answer({ state: "ready", url: "http://localhost:4109/#/home" })
    await sleep(10)
    assert.deepEqual(d.labels(), ["shop", "New"])
    assert.equal(d.doc.querySelector('.tab[aria-selected="true"]').dataset.id, "b")
    assert.equal(d.frame("b"), b, "the live tab was loaded again in a new frame")
    assert.deepEqual(loads, [], "the live tab was loaded again")
    assert.equal(d.frame("h1"), home)
    assert.equal(d.frame("a"), null)
    assert.equal(d.booting(), false)
    await d.poll()
    assert.equal(start.asks.length, 1)
    assert.deepEqual(d.errors, [])
  } finally {
    d.close()
  }
})

await check("a revival whose editor another window shows has that window show it and closes the stopped tab here", async () => {
  const start = startRoute({ state: "ready", url: "http://localhost:4109/#/home" })
  const app = fakeApp({ lists: [[SHOP_MOVED]], routes: start.route })
  try {
    const other = await app.open({ tabs: { tabs: [{ id: "h2", kind: "home" }, tabOn("b", SHOP_MOVED, { app: SHOP_APP })], active: "h2" } })
    app.desk.storage.set("dezzi.desk.tabs.v1:wstop", JSON.stringify({ tabs: [tabOn("a", SHOP, { app: SHOP_APP }), { id: "h1", kind: "home" }], active: "h1", savedAt: 1 }))
    const here = await app.open({ url: "http://localhost:3454/?window=wstop", focused: false })
    await sleep(1100)
    const shown = other.doc.querySelector('iframe[data-id="b"]')
    assert.deepEqual(start.asks, [])
    here.tab("shop").click()
    assert.equal(start.asks.length, 1)
    await until(() => other.selected() === "shop").catch(() => {})
    assert.equal(other.selected(), "shop", "the window showing the editor was not asked to show it")
    assert.equal(other.doc.querySelector('iframe[data-id="b"]'), shown, "the other window's tab was loaded again")
    assert.deepEqual(other.labels(), ["New", "shop"])
    assert.deepEqual(here.labels(), ["New"])
    assert.equal(here.frames().some((src) => src.startsWith("http://localhost:4109")), false, "the editor was loaded here too")
    assert.equal(here.doc.getElementById("toast").textContent, "shop is open in another window")
  } finally {
    app.closeAll()
  }
})

/*
 * Phil, on review: only an act on the tab starts its editor again. Pressing
 * Stop on Home and then closing Home put the stopped tab in front, and the
 * editor just stopped was started again.
 */
await check("a stopped tab that comes to the front because another tab closed asks for nothing, and a click on it asks", async () => {
  const start = startRoute({ state: "not-running", address: "localhost:5173" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP }), { id: "h1", kind: "home" }], active: "h1", lists: [[SHOP], []], url: "http://localhost:3454/", routes: start.route })
  try {
    // Stop on Home: the editor leaves the list while its tab is in the background.
    await d.poll()
    assert.equal(dead(d, "a"), true)
    const frame = d.frame("a")
    const loads = watchLoads(d, frame)
    d.press({ key: "w" })
    assert.equal(d.selected(), "shop")
    await d.poll()
    assert.deepEqual(start.asks, [], "the editor just stopped on Home was started again")
    assert.equal(d.frame("a"), frame)
    assert.deepEqual(loads, [])
    assert.equal(d.booting(), false)
    // A click on the tab in front is an act on it.
    d.doc.querySelector('.tab[data-id="a"]').click()
    await sleep(10)
    assert.deepEqual(start.asks, [{ app: SHOP_APP }])
    assert.equal(sheet(d).title, "shop is not running")
  } finally {
    d.close()
  }
})

await check("a stopped tab emptied in the background loads once when selected: the revival's load only", async () => {
  const start = startRoute({ state: "ready", url: "http://localhost:4101/#/home" })
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP, src: "http://localhost:4101/#/cart" }), { id: "h1", kind: "home" }],
    active: "h1",
    // Restarted in the background (emptied, stale, to load its app's page), then stopped.
    lists: [[SHOP], [{ ...SHOP, pid: 9, page: "/#/cart" }], []],
    url: "http://localhost:3454/",
    routes: start.route,
  })
  try {
    await d.poll()
    await d.poll()
    const blank = d.frame("a")
    assert.equal(blank.src, "about:blank")
    const loads = watchLoads(d, blank)
    d.doc.querySelector('.tab[data-id="a"]').click()
    await sleep(10)
    assert.deepEqual(loads, [], "the dead page loaded before the revival")
    assert.equal(start.asks.length, 1)
    const fresh = d.frame("a")
    assert.notEqual(fresh, blank)
    assert.equal(fresh.src, "http://localhost:4101/#/cart")
    const after = watchLoads(d, fresh)
    await d.poll()
    assert.deepEqual(after, [])
  } finally {
    d.close()
  }
})

await check("a stopped tab selected while the desk is down asks once the desk answers again", async () => {
  const start = startRoute({ state: "not-running", address: "localhost:5173" })
  const d = await multiDesk({ tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP })], active: "h1", lists: [[], null, null, []], url: "http://localhost:3454/", routes: start.route })
  try {
    await d.poll()
    d.doc.querySelector('.tab[data-id="a"]').click()
    await d.poll()
    assert.deepEqual(start.asks, [], "the window asked a desk that is down")
    await d.poll()
    assert.deepEqual(start.asks, [{ app: SHOP_APP }], "the click made while the desk was down was lost")
    assert.equal(sheet(d).title, "shop is not running")
  } finally {
    d.close()
  }
})

await check("an answer for a tab that left the front, or was closed, loads nothing and shows nothing", async () => {
  const start = startRoute("defer")
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS), { id: "h1", kind: "home" }], active: "a", lists: [[DOCS]], url: "http://localhost:3454/", routes: start.route })
  try {
    assert.equal(start.asks.length, 1)
    assert.equal(d.frame("a"), null, "a tab under a revival was given a frame on the refused connection")
    d.doc.querySelector('.tab[data-id="h1"]').click()
    // Back in the background, the tab has its frame again.
    const frame = d.frame("a")
    const loads = watchLoads(d, frame)
    start.answer({ state: "ready", url: "http://localhost:4101/" })
    await sleep(10)
    assert.equal(d.frame("a"), frame, "a tab in the background was loaded")
    assert.deepEqual(loads, [], "a tab in the background was loaded")
    assert.equal(d.selected(), "New")
    assert.equal(d.booting(), false)
    d.doc.querySelector('.tab[data-id="a"]').click()
    assert.equal(start.asks.length, 2)
    d.press({ key: "w" })
    assert.deepEqual(d.labels(), ["docs", "New"])
    start.answer({ state: "ready", url: "http://localhost:4101/" })
    await sleep(10)
    assert.deepEqual(d.labels(), ["docs", "New"])
    assert.equal(d.booting(), false)
    assert.deepEqual(d.errors, [])
  } finally {
    d.close()
  }
})

await check("Reload pressed twice while an ask is out sends one ask at a time and loads once", async () => {
  const start = startRoute("defer")
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    assert.equal(start.asks.length, 1)
    const frame = d.frame("a")
    d.doc.getElementById("reload").click()
    d.doc.getElementById("reload").click()
    assert.equal(start.asks.length, 1, "a second ask went out beside the first")
    // The first answer is the older revival's: dropped, and the newer one asks.
    start.answer({ state: "ready", url: "http://localhost:4101/" })
    await sleep(10)
    assert.equal(d.frame("a"), frame, "an older revival's answer loaded the tab")
    assert.equal(start.asks.length, 2)
    start.answer({ state: "ready", url: "http://localhost:4101/" })
    await sleep(10)
    const fresh = d.frame("a")
    assert.notEqual(fresh, frame)
    const loads = watchLoads(d, fresh)
    await d.poll()
    assert.deepEqual(loads, [])
    assert.equal(d.frame("a"), fresh)
    assert.equal(start.asks.length, 2)
  } finally {
    d.close()
  }
})

await check("a tab whose editor did not start asks again when it is selected again", async () => {
  const start = startRoute({ state: "failed" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP }), { id: "h1", kind: "home" }], active: "a", lists: [[]], url: "http://localhost:3454/", routes: start.route })
  try {
    assert.equal(start.asks.length, 1)
    await d.poll()
    assert.equal(start.asks.length, 1)
    d.doc.querySelector('.tab[data-id="h1"]').click()
    d.doc.querySelector('.tab[data-id="a"]').click()
    await sleep(10)
    assert.equal(start.asks.length, 2)
    assert.equal(sheet(d).title, "The editor for shop did not start")
  } finally {
    d.close()
  }
})

await check("a desk that cannot ask yet, or does not answer, is asked again on the next poll, under Starting…", async () => {
  for (const [label, reply] of [
    ["unavailable", () => ({ ok: false, status: 503, json: async () => ({ state: "unavailable" }) })],
    ["a fetch that throws", () => Promise.reject(new TypeError("Failed to fetch"))],
  ]) {
    const asks = []
    const routes = (url, init) => {
      if (!url.includes("/api/editors/start")) return undefined
      asks.push(JSON.parse(init.body))
      return reply()
    }
    const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[]], url: "http://localhost:3454/", routes })
    try {
      await sleep(10)
      assert.equal(asks.length, 1, label)
      assert.deepEqual(sheet(d), STARTING, label)
      await d.poll()
      assert.equal(asks.length, 2, `${label} was not asked again`)
      assert.deepEqual(asks[1], { app: SHOP_APP })
      assert.deepEqual(sheet(d), STARTING, label)
      assert.deepEqual(d.errors, [])
    } finally {
      d.close()
    }
  }
})

await check("the desk-down sheet says Can’t connect with the command, also after a stopped tab's sheet", async () => {
  const start = startRoute({ state: "not-running", address: "localhost:5173" })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP })], active: "a", lists: [[], null], url: "http://localhost:3454/", routes: start.route })
  try {
    await sleep(10)
    assert.equal(sheet(d).title, "shop is not running")
    assert.equal(d.doc.querySelector("#boot .de-avatar").getAttribute("data-emotion"), "oops", "a sentence that something is wrong")
    await d.poll()
    assert.deepEqual(sheet(d), { shown: true, title: "Can’t connect", text: "Run this in Terminal:", spinner: false, command: true })
    assert.ok(d.doc.getElementById("bootCmd").textContent.trim().length > 0, "no command to run")
  } finally {
    d.close()
  }
})

await check("a stopped tab moved in front from another window asks for its editor", async () => {
  const start = startRoute({ state: "not-running", address: "localhost:5173" })
  const app = fakeApp({ lists: [[DOCS]], routes: start.route })
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP, { app: SHOP_APP }), { id: "h1", kind: "home" }], active: "h1" } })
    const b = await app.open({ url: "http://localhost:3454/?window=wother", at: { x: 1100, y: 0 } })
    await sleep(1100)
    assert.deepEqual(start.asks, [])
    a.tab("shop").dispatchEvent(new a.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    const move = [...a.doc.querySelectorAll("#menu button")].find((item) => item.textContent === "Move to window with New")
    move.click()
    await until(() => b.labels().includes("shop")).catch(() => {})
    assert.equal(b.selected(), "shop")
    await until(() => start.asks.length > 0).catch(() => {})
    assert.deepEqual(start.asks, [{ app: SHOP_APP }])
    assert.equal(b.doc.getElementById("bootTitle").textContent, "shop is not running")
  } finally {
    app.closeAll()
  }
})

/**
 * One window with a Home tab and shop-web's editor in front, for the keyboard
 * cases. jsdom moves no focus on a click and takes none from a hidden frame,
 * and every focused element matches :focus-visible there, so these cases
 * check where the shell PUTS focus; tools/shortcut-e2e.mjs checks the rest in
 * Chrome.
 */
async function keyDesk(tabs = [{ id: "h1", kind: "home" }, { id: "e1", kind: "editor", url: "http://127.0.0.1:4100", name: "shop-web" }], { scheme } = {}) {
  const { JSDOM } = await import("jsdom")
  const { shellPage } = await import("../shell-page.mjs")
  const dom = new JSDOM(shellPage({ repoRoot: "/r" }), {
    url: "http://127.0.0.1:3454/",
    runScripts: "dangerously",
    beforeParse(window) {
      window.localStorage.setItem("dezzi.desk.tabs.v1", JSON.stringify({ tabs, active: "e1" }))
      window.fetch = async (url) => ({
        json: async () =>
          String(url).includes("/api/editors")
            ? { editors: [{ name: "shop-web", url: "http://127.0.0.1:4100", pid: 7, projectRoot: "/p" }] }
            : { ok: true, startScreen: { ready: true, url: "http://127.0.0.1:3455" } },
      })
      // The Mac's appearance, when a case sets one: `scheme.light` and the
      // listeners a change notifies.
      window.matchMedia = scheme
        ? (query) => ({
            get matches() {
              return /light/.test(query) ? scheme.light : /reduce/.test(query)
            },
            addEventListener: (type, listener) => scheme.listeners.push(listener),
          })
        : stillMotion
      window.EventSource = class {
        addEventListener() {}
      }
    },
  })
  const win = dom.window
  await sleep(30)
  const doc = win.document
  return {
    win,
    doc,
    frame: (id) => doc.querySelector(`iframe[data-id="${id}"]`),
    tab: (id) => doc.querySelector(`.tab[data-id="${id}"]`),
    selected: () => doc.querySelector('.tab[aria-selected="true"]').dataset.id,
    press: (init, target = win) => {
      const event = new win.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
      target.dispatchEvent(event)
      return event
    },
    say: (id, data, origin = "http://localhost:4100") =>
      win.dispatchEvent(new win.MessageEvent("message", { data, origin, source: doc.querySelector(`iframe[data-id="${id}"]`).contentWindow })),
    close: () => win.close(),
  }
}

/*
 * The editor is a cross-origin frame in the app, so a key typed while focus is
 * in the shell — on a tab the keyboard is on, or before the frame took focus —
 * never reaches it. ⌘. is how a hidden editor comes back, and A, C and the
 * editor's other keys did nothing until the editor was clicked.
 * test/shortcut-cases.mjs holds the other half: what the editor does with the
 * message.
 */
await check("a key typed in the shell is handed to the editor in the active tab, and the shell's own keys are not", async () => {
  const d = await keyDesk()
  try {
    const frame = d.frame("e1")
    assert.ok(frame, "the editor tab has no frame")
    const posted = []
    // Copied out of the page's realm, so a strict comparison sees plain objects.
    frame.contentWindow.postMessage = (message, origin) => posted.push([JSON.parse(JSON.stringify(message)), origin])

    d.press({ key: ".", code: "Period", metaKey: true })
    d.press({ key: "a", code: "KeyA" }, d.tab("e1"))
    assert.deepEqual(posted, [
      [
        { type: "dezzi-desk:key", key: ".", code: "Period", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
        "http://localhost:4100",
      ],
      [
        { type: "dezzi-desk:key", key: "a", code: "KeyA", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
        "http://localhost:4100",
      ],
    ])
    const editorSide = fs.readFileSync(path.join(MAC, "..", "..", "src", "shell", "desk.ts"), "utf8")
    assert.match(editorSide, /DESK_KEY_MESSAGE = "dezzi-desk:key"/, "the editor listens for another message type")

    posted.length = 0
    d.press({ key: "Tab", code: "Tab" })
    assert.deepEqual(posted, [], "Tab moves focus through the shell and was handed over")
    d.press({ key: "ArrowRight" }, d.tab("e1"))
    assert.equal(d.selected(), "h1", "the arrows on a tab move between tabs")
    assert.deepEqual(posted, [], "an arrow the strip took was handed over too")
    d.press({ key: "2", code: "Digit2", metaKey: true })
    assert.equal(d.selected(), "e1")
    d.tab("e1").dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    d.press({ key: "c", code: "KeyC" })
    assert.deepEqual(posted, [], "a key typed while the tab menu is open was handed over")
    d.press({ key: "Escape" })
    d.press({ key: "1", code: "Digit1", metaKey: true })
    assert.deepEqual(posted, [], "⌘1 is the shell's own key and went to the editor too")
    assert.equal(d.selected(), "h1")
    d.press({ key: ".", code: "Period", metaKey: true })
    d.press({ key: "a", code: "KeyA" })
    assert.deepEqual(posted, [], "the Home tab is not an editor, and was handed a key")
  } finally {
    d.close()
  }
})

/*
 * The shell puts focus in the editor's frame, and a key typed in a
 * cross-origin frame never reaches the page around it. So the editor hands
 * the tab keys over (src/shell/desk.ts, DESK_TAB_KEY_MESSAGE).
 */
await check("the tab keys typed in the editor in front run in the shell, and come from nowhere else", async () => {
  const d = await keyDesk([
    { id: "h1", kind: "home" },
    { id: "e1", kind: "editor", url: "http://127.0.0.1:4100", name: "shop-web" },
    { id: "e2", kind: "editor", url: "http://127.0.0.1:4200", name: "docs" },
  ])
  try {
    const key = (k, extra = {}) => ({ type: "dezzi-desk:tab-key", key: k, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, ...extra })
    const editorSide = fs.readFileSync(path.join(MAC, "..", "..", "src", "shell", "desk.ts"), "utf8")
    assert.match(editorSide, /DESK_TAB_KEY_MESSAGE = "dezzi-desk:tab-key"/, "the editor posts another message type")

    d.say("e2", key("1"))
    assert.equal(d.selected(), "e1", "a frame in the background selected a tab")
    d.say("e1", key("1"), "http://localhost:9999")
    assert.equal(d.selected(), "e1", "a page on another origin selected a tab")
    d.say("e1", key("1", { altKey: true }))
    assert.equal(d.selected(), "e1", "⌥⌘1 is not a tab key")

    d.say("e1", key("3"))
    assert.equal(d.selected(), "e2")
    d.say("e2", key("1"), "http://localhost:4200")
    assert.equal(d.selected(), "h1")
    d.press({ key: "2", code: "Digit2", metaKey: true })
    d.say("e1", key("t"))
    assert.equal(d.doc.querySelectorAll(".tab[data-id]").length, 4, "⌘T opened no Home tab")
    d.press({ key: "2", code: "Digit2", metaKey: true })
    d.say("e1", key("w"))
    assert.deepEqual([...d.doc.querySelectorAll(".tab[data-id]")].map((t) => t.dataset.id).slice(0, 2), ["h1", "e2"], "⌘W did not close the tab in front")
  } finally {
    d.close()
  }
})

/*
 * Keys go to the editor in front, as keys go to the page in front in Chrome.
 * Focus stayed in the shell when the window opened, so A did nothing until the
 * editor was clicked, the first time and after every click on a tab.
 */
await check("the editor in front holds focus: when the window opens, after a tab is selected, after one closes", async () => {
  const d = await keyDesk([
    { id: "h1", kind: "home" },
    { id: "e1", kind: "editor", url: "http://127.0.0.1:4100", name: "shop-web" },
    { id: "e2", kind: "editor", url: "http://127.0.0.1:4200", name: "docs" },
  ])
  try {
    assert.equal(d.doc.activeElement, d.frame("e1"), "the window opened with focus in the shell")
    d.tab("e2").click()
    assert.equal(d.doc.activeElement, d.frame("e2"), "a click on a tab left focus off its editor")
    d.tab("h1").click()
    d.doc.activeElement.blur()
    d.tab("e1").click()
    assert.equal(d.doc.activeElement, d.frame("e1"), "focus stayed in the shell after a Home tab")
    d.tab("e1").querySelector(".close").click()
    assert.equal(d.doc.activeElement, d.frame("e2"), "closing a tab left focus off the next editor")

    // The rename field and the tab menu keep the keys while they are open.
    d.tab("e2").querySelector(".label").dispatchEvent(new d.win.MouseEvent("dblclick", { bubbles: true }))
    const field = d.doc.querySelector("input.rename")
    assert.equal(d.doc.activeElement, field, "the rename field lost focus")
    d.press({ key: "Escape" }, field)
    // A tab the keyboard is on keeps focus, through a rebuild of the strip too.
    // jsdom tracks no input modality, so the tab is marked focus-visible here
    // the way Chrome marks it after a key.
    const matches = d.win.Element.prototype.matches
    d.win.Element.prototype.matches = function (selector) {
      return selector === ":focus-visible" ? this === d.doc.activeElement : matches.call(this, selector)
    }
    try {
      d.tab("e2").focus()
      d.win.dispatchEvent(new d.win.Event("resize"))
      assert.equal(d.doc.activeElement, d.tab("e2"), "the strip took focus from the tab the keyboard was on")
    } finally {
      d.win.Element.prototype.matches = matches
    }
    // A tab a pointer pressed gives focus to the editor at the next rebuild.
    d.win.dispatchEvent(new d.win.Event("resize"))
    assert.equal(d.doc.activeElement, d.frame("e2"), "a tab the pointer pressed kept focus off the editor")
    d.doc.activeElement.blur()
    d.tab("e2").dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    d.win.dispatchEvent(new d.win.Event("focus"))
    assert.notEqual(d.doc.activeElement, d.frame("e2"), "the editor took focus from the open tab menu")
  } finally {
    d.close()
  }
})

/*
 * A tab's name is the app's name in its editor too: the header, the brief and
 * what the agent is told. The desk posts it to the frame; src/shell/desk.ts
 * (`followDeskName`) is the other half, checked in test/app-chooser-cases.mjs.
 */
await check("a tab's name goes to its editor after a rename, when the frame loads again, and after Use folder name", async () => {
  const d = await keyDesk()
  try {
    const posted = []
    d.frame("e1").contentWindow.postMessage = (message, origin) => posted.push([JSON.parse(JSON.stringify(message)), origin])
    const told = () => posted.filter(([message]) => message.type === "dezzi-desk:name").map(([message, origin]) => [message.name, origin])
    const editorSide = fs.readFileSync(path.join(MAC, "..", "..", "src", "shell", "desk.ts"), "utf8")
    assert.match(editorSide, /DESK_NAME_MESSAGE = "dezzi-desk:name"/, "the editor listens for another message type")

    d.tab("e1").querySelector(".label").dispatchEvent(new d.win.MouseEvent("dblclick", { bubbles: true }))
    const field = d.doc.querySelector("input.rename")
    field.value = "Shop · main"
    d.press({ key: "Enter" }, field)
    assert.deepEqual(told(), [["Shop · main", "http://localhost:4100"]], "a rename did not reach the editor")
    d.win.dispatchEvent(new d.win.Event("resize"))
    assert.equal(told().length, 1, "an unchanged name was posted again on a redraw")

    d.say("e1", { type: "dezzi-desk:showing", name: "shop-web", page: "/" })
    assert.deepEqual(told().slice(1), [["Shop · main", "http://localhost:4100"]], "a frame that loaded again did not hear its name")

    d.tab("e1").dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    ;[...d.doc.querySelectorAll("#menu button")].find((item) => item.textContent === "Use folder name").click()
    assert.deepEqual(told().slice(2), [[null, "http://localhost:4100"]], "Use folder name left the old name in the editor")
  } finally {
    d.close()
  }
})

/*
 * Round 6 review M2: on a light Mac the strip and Home turned light and every
 * editor tab stayed dark. The desk tells each editor frame its scheme;
 * src/shell/desk.ts (`deskTheme`) and the toolbar follow it, checked in
 * test/toolbar-cases.mjs.
 */
await check("the desk tells each editor tab its light or dark, when the frame loads and when the Mac's appearance changes", async () => {
  const scheme = { light: true, listeners: [] }
  const d = await keyDesk(undefined, { scheme })
  try {
    const posted = []
    d.frame("e1").contentWindow.postMessage = (message, origin) => posted.push([JSON.parse(JSON.stringify(message)), origin])
    const told = () => posted.filter(([message]) => message.type === "dezzi-desk:theme").map(([message, origin]) => [message.theme, origin])
    const editorSide = fs.readFileSync(path.join(MAC, "..", "..", "src", "shell", "desk.ts"), "utf8")
    assert.match(editorSide, /DESK_THEME_MESSAGE = "dezzi-desk:theme"/, "the editor listens for another message type")

    d.say("e1", { type: "dezzi-desk:showing", name: "shop-web", page: "/" })
    // Aimed at the frame's own origin, like the name: never "*".
    assert.deepEqual(told(), [["light", "http://localhost:4100"]], "a frame that loaded on a light Mac did not hear light")
    d.win.dispatchEvent(new d.win.Event("resize"))
    assert.equal(told().length, 1, "an unchanged scheme was posted again on a redraw")

    scheme.light = false
    for (const listener of scheme.listeners) listener()
    assert.deepEqual(told().slice(1), [["dark", "http://localhost:4100"]], "the Mac turning dark did not reach the editor")

    d.say("e1", { type: "dezzi-desk:showing", name: "shop-web", page: "/other" })
    assert.deepEqual(told().slice(2), [["dark", "http://localhost:4100"]], "a frame that loaded again did not hear its scheme")
    // Home follows the Mac by itself (its own prefers-color-scheme).
    const home = d.frame("h1")
    assert.ok(home, "no Home frame")
  } finally {
    d.close()
  }
})

console.log("the launch")

const avatarOf = (d) => d.doc.querySelector("#boot .de-avatar")
const emotionOf = (d) => avatarOf(d)?.getAttribute("data-emotion")
// The Mac with motion on: no query matches.
const motion = () => ({ matches: false })
const FRESH = "http://localhost:3454/"
const RELOADED = "http://localhost:3454/?window=main"
const homeOnly = { tabs: [{ id: "h1", kind: "home" }], active: "h1" }
const { GREET_HOLD_MS } = await import("../shell-page.mjs")
/**
 * Takes the launch hold's clock away from the page: the hold's timer is kept
 * here and ends when a case says so. jsdom can take longer than the hold to
 * build this page, so a case that waits on the wall clock proves little.
 * `end` is null when the page set no hold; `cleared` says the page cleared
 * the timer itself.
 */
const HOLD_TIMER = 987654321
const heldClock = () => {
  const clock = { end: null, cleared: false }
  clock.setup = (window) => {
    const later = window.setTimeout.bind(window)
    const clear = window.clearTimeout.bind(window)
    window.setTimeout = (fn, ms, ...rest) => (ms === GREET_HOLD_MS ? ((clock.end = fn), HOLD_TIMER) : later(fn, ms, ...rest))
    window.clearTimeout = (id) => (id === HOLD_TIMER ? void (clock.cleared = true) : clear(id))
  }
  return clock
}
const FADE_THEN_HIDE = [{ leaving: true, hidden: false, inert: true }, { leaving: false, hidden: true, inert: false }]

/**
 * What the boot sheet went through, step by step: its class, `hidden` and
 * `inert` at each change. jsdom can stall long enough to pass a 150 ms fade
 * between two looks at a clock, so the cases read the steps, not the clock.
 * `on` runs at a step, as the page leaves it.
 */
const sheetSteps = (d, on = () => {}) => {
  const boot = d.doc.getElementById("boot")
  const steps = []
  new d.win.MutationObserver(() => {
    const step = { leaving: boot.classList.contains("leaving"), hidden: boot.hidden, inert: boot.inert === true }
    const last = steps.at(-1)
    if (last && last.leaving === step.leaving && last.hidden === step.hidden && last.inert === step.inert) return
    steps.push(step)
    on(step)
  }).observe(boot, { attributes: true, attributeFilter: ["class", "hidden", "inert"] })
  return steps
}

await check("the boot card shows the 92px avatar in place of the mark and the spinner, and its emotion follows the state", async () => {
  let up = false
  const d = await multiDesk({ ...homeOnly, lists: [[], null, [], []], url: RELOADED, health: () => ({ startScreen: { ready: up } }) })
  try {
    const avatar = avatarOf(d)
    assert.ok(avatar, "no avatar on the boot card")
    assert.equal(avatar.getAttribute("width"), "92")
    assert.equal(avatar.getAttribute("data-form"), "point")
    assert.equal(avatar.getAttribute("aria-hidden"), "true")
    assert.equal(d.doc.querySelector("#boot img"), null, "the 56px mark is still on the card")
    assert.equal(d.doc.getElementById("bootSpin"), null, "the spinner is still on the card")
    assert.deepEqual(sheet(d), STARTING)
    assert.equal(emotionOf(d), "think")
    await d.poll()
    assert.equal(sheet(d).title, "Can’t connect")
    assert.equal(sheet(d).command, true)
    assert.equal(emotionOf(d), "oops")
    assert.equal(sheet(d).spinner, false)
    await d.poll()
    assert.deepEqual(sheet(d), STARTING, "the wait came back")
    assert.equal(emotionOf(d), "think")
    up = true
    await d.poll()
    assert.equal(d.booting(), false)
  } finally {
    d.close()
  }
})

await check("a fresh launch greets, then thinks while it starts; a reload and reduced motion show the wait at once", async () => {
  // The page's timers longer than a second, as it sets them (jsdom takes
  // long enough to build this page that a wall clock here proves little).
  const timers = []
  const watch = (window) => {
    const later = window.setTimeout.bind(window)
    window.setTimeout = (fn, ms, ...rest) => (ms > 1000 && timers.push(ms), later(fn, ms, ...rest))
  }
  const { AVATAR_ONE_SHOT } = await import("../../../dist/avatar.mjs")
  const fresh = await multiDesk({ ...homeOnly, lists: [[]], url: FRESH, media: motion, setup: watch, health: () => ({ startScreen: { ready: false } }) })
  try {
    assert.equal(emotionOf(fresh), "greet")
    assert.ok(timers.includes(AVATAR_ONE_SHOT.greet), `the greeting is not played for its ${AVATAR_ONE_SHOT.greet} ms`)
    await fresh.poll()
    assert.equal(emotionOf(fresh), "greet", "the greeting was cut short by the wait")
    await until(() => emotionOf(fresh) !== "greet", 2500)
    assert.equal(emotionOf(fresh), "think")
    assert.equal(fresh.booting(), true)
  } finally {
    fresh.close()
  }
  for (const [url, media, why] of [[RELOADED, motion, "a reload"], [FRESH, stillMotion, "reduced motion"]]) {
    const d = await multiDesk({ ...homeOnly, lists: [[]], url, media, health: () => ({ startScreen: { ready: false } }) })
    try {
      assert.equal(emotionOf(d), "think", `${why} greeted`)
    } finally {
      d.close()
    }
  }
  // A desk that is down at launch cuts the greeting short: the failure shows at once.
  const down = await multiDesk({ ...homeOnly, lists: [null], url: FRESH, media: motion })
  try {
    assert.equal(sheet(down).title, "Can’t connect")
    assert.equal(emotionOf(down), "oops")
  } finally {
    down.close()
  }
})

// The launch is seen (GREET_HOLD_MS in shell-page.mjs: Phil asked for the
// moment): the sheet stays for the greeting, then fades. It never stands in
// the way: the frames load under it, and a press, a key or a scroll ends it.
await check("a fresh launch keeps the sheet for the greeting, then fades it out, with Home loading under it", async () => {
  assert.ok(GREET_HOLD_MS > 0 && GREET_HOLD_MS <= 1000, `the launch hold is ${GREET_HOLD_MS} ms: the greeting is a moment, at most a second`)
  const clock = heldClock()
  const d = await multiDesk({ tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP)], active: "h1", lists: [[SHOP]], url: FRESH, media: motion, setup: clock.setup })
  try {
    const boot = d.doc.getElementById("boot")
    assert.equal(typeof clock.end, "function", `the page set no hold of ${GREET_HOLD_MS} ms`)
    assert.equal(d.frame("h1").src, "http://localhost:3455/", "Home waited for the sheet")
    assert.equal(boot.hidden, false, "the sheet left before the greeting was seen")
    assert.equal(boot.classList.contains("leaving"), false, "the sheet faded before the greeting was seen")
    assert.equal(emotionOf(d), "greet")
    const steps = sheetSteps(d)
    clock.end()
    await until(() => boot.hidden, 1000)
    // It faded first, drawn but not in the way of a press or of focus, and
    // then it was hidden, with nothing of the fade left on it.
    assert.deepEqual(steps, FADE_THEN_HIDE)
    // A later sheet (another tab, a reload of one) shows and leaves at once.
    await d.poll()
    assert.equal(d.booting(), false)
  } finally {
    d.close()
  }
  // The hold ends while the desk still starts: the sheet stays for the wait,
  // and leaves with the launch's fade once the start screen answers.
  let up = false
  const slowClock = heldClock()
  const slow = await multiDesk({ ...homeOnly, lists: [[]], url: FRESH, media: motion, setup: slowClock.setup, health: () => ({ startScreen: { ready: up } }) })
  try {
    const boot = slow.doc.getElementById("boot")
    slowClock.end()
    assert.equal(slow.booting(), true, "the hold's end hid a desk that is still starting")
    assert.equal(boot.classList.contains("leaving"), false)
    assert.equal(emotionOf(slow), "greet")
    const steps = sheetSteps(slow)
    up = true
    await slow.poll()
    assert.deepEqual(steps[0], { leaving: true, hidden: false, inert: true }, "the launch's sheet left without its fade")
    await until(() => boot.hidden, 1000)
    assert.deepEqual(steps, FADE_THEN_HIDE)
  } finally {
    slow.close()
  }
  for (const [url, media, why] of [[RELOADED, motion, "a reload"], [FRESH, stillMotion, "reduced motion"]]) {
    const none = heldClock()
    const r = await multiDesk({ ...homeOnly, lists: [[]], url, media, setup: none.setup })
    try {
      assert.equal(none.end, null, `${why} set a hold`)
      assert.equal(r.booting(), false, `${why} held the sheet`)
      assert.equal(r.doc.getElementById("boot").classList.contains("leaving"), false, `${why} faded the sheet`)
    } finally {
      r.close()
    }
  }
})

await check("a press, a key or a scroll ends the greeting at once, with no fade to sit through", async () => {
  for (const type of ["pointerdown", "keydown", "wheel"]) {
    const clock = heldClock()
    const d = await multiDesk({ ...homeOnly, lists: [[]], url: FRESH, media: motion, setup: clock.setup })
    try {
      const boot = d.doc.getElementById("boot")
      assert.equal(boot.hidden, false, "no greeting to end")
      const steps = sheetSteps(d)
      d.doc.body.dispatchEvent(new d.win.Event(type, { bubbles: true }))
      assert.equal(boot.hidden, true, `a ${type} did not end the greeting`)
      await sleep(0)
      assert.deepEqual(steps, [{ leaving: false, hidden: true, inert: false }], `after a ${type} the sheet still faded`)
      assert.equal(clock.cleared, true, `after a ${type} the hold's timer was left running`)
      // The clock, were it to fire late, finds nothing to do.
      clock.end()
      assert.equal(boot.hidden, true)
      assert.equal(boot.classList.contains("leaving"), false)
    } finally {
      d.close()
    }
  }
  // While the desk still starts, the input ends the hold and the sheet stays
  // for the wait; ready, it leaves at once, as the person asked.
  let up = false
  const clock = heldClock()
  const waits = await multiDesk({ ...homeOnly, lists: [[]], url: FRESH, media: motion, setup: clock.setup, health: () => ({ startScreen: { ready: up } }) })
  try {
    const boot = waits.doc.getElementById("boot")
    waits.doc.body.dispatchEvent(new waits.win.Event("keydown", { bubbles: true }))
    assert.equal(waits.booting(), true, "a key hid a desk that is still starting")
    up = true
    await waits.poll()
    assert.equal(waits.booting(), false, "after a key the sheet still waited")
    assert.equal(boot.classList.contains("leaving"), false, "after a key the sheet still faded")
  } finally {
    waits.close()
  }
})

/*
 * The usual launch has an editor in front. Its frame took focus under the
 * held sheet, and a frame keeps its own keystrokes: a key never reached the
 * desk page, the sheet stayed until its clock, and the key acted in an editor
 * nobody could see. Focus now stays in the page while the hold lasts and goes
 * to the editor the moment it ends.
 */
const editorFront = { tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP)], active: "a", lists: [[SHOP]], url: FRESH, media: motion }
const keyInit = { key: "a", code: "KeyA", bubbles: true, cancelable: true }
const AS_KEY = { type: "dezzi-desk:key", key: "a", code: "KeyA", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }
/** Keeps what the page posts to the editor's frame, copied out of its realm. */
const postsTo = (frame) => {
  const posted = []
  frame.contentWindow.postMessage = (message, origin) => posted.push([JSON.parse(JSON.stringify(message)), origin])
  return posted
}
const frontId = (d) => d.doc.querySelector('.tab[aria-selected="true"]')?.dataset.id

await check("with an editor in front, focus stays in the desk page through the greeting, and a key ends it at once and still reaches the editor", async () => {
  const clock = heldClock()
  const d = await multiDesk({ ...editorFront, setup: clock.setup })
  try {
    const boot = d.doc.getElementById("boot")
    const frame = d.frame("a")
    assert.ok(frame, "the editor's list arrived and still no frame")
    assert.equal(boot.hidden, false, "no greeting to end")
    assert.notEqual(d.doc.activeElement, frame, "the editor's frame took focus under the held sheet")
    // The other ways focus is handed to the editor wait for the hold too.
    frame.dispatchEvent(new d.win.Event("load"))
    d.win.dispatchEvent(new d.win.Event("focus"))
    assert.notEqual(d.doc.activeElement, frame, "a frame load or the window's focus put focus under the held sheet")
    const posted = postsTo(frame)
    const steps = sheetSteps(d)
    d.doc.body.dispatchEvent(new d.win.KeyboardEvent("keydown", keyInit))
    assert.equal(boot.hidden, true, "a key did not end the greeting")
    await sleep(0)
    assert.deepEqual(steps, [{ leaving: false, hidden: true, inert: false }], "after a key the sheet still faded")
    assert.equal(d.doc.activeElement, frame, "after the greeting the editor had no focus")
    assert.deepEqual(posted, [[AS_KEY, SHOP.url]], "the key that ended the greeting did not reach the editor")
    assert.deepEqual(d.errors, [])
  } finally {
    d.close()
  }
})

await check("with an editor in front, the greeting's clock, a press and a scroll each end it with the editor focused", async () => {
  const clock = heldClock()
  const d = await multiDesk({ ...editorFront, setup: clock.setup })
  try {
    const frame = d.frame("a")
    assert.notEqual(d.doc.activeElement, frame, "the editor's frame took focus under the held sheet")
    const steps = sheetSteps(d)
    clock.end()
    assert.equal(d.doc.activeElement, frame, "the hold's clock ended it and left the editor without focus")
    await until(() => d.doc.getElementById("boot").hidden, 1000)
    assert.deepEqual(steps, FADE_THEN_HIDE, "the clock's end lost its fade")
    assert.deepEqual(d.errors, [])
  } finally {
    d.close()
  }
  for (const type of ["pointerdown", "wheel"]) {
    const held = heldClock()
    const p = await multiDesk({ ...editorFront, setup: held.setup })
    try {
      const frame = p.frame("a")
      assert.notEqual(p.doc.activeElement, frame, `before the ${type} the editor's frame took focus under the held sheet`)
      p.doc.body.dispatchEvent(new p.win.Event(type, { bubbles: true }))
      assert.equal(p.booting(), false, `a ${type} did not end the greeting`)
      assert.equal(p.doc.activeElement, frame, `after a ${type} the editor had no focus`)
      // Chrome's press on the sheet then takes focus to the page (its
      // mousedown lands on nothing focusable), with no click to follow.
      if (type !== "pointerdown") continue
      p.doc.activeElement.blur()
      await sleep(0)
      assert.equal(p.doc.activeElement, frame, "after a press landed the editor had no focus")
    } finally {
      p.close()
    }
  }
})

await check("a tab key during the greeting shows its tab at once, typed in the desk page or in the editor", async () => {
  // ⌘1, typed while focus is in the desk page, as it is during the hold.
  const clock = heldClock()
  const d = await multiDesk({ ...editorFront, setup: clock.setup })
  try {
    const posted = postsTo(d.frame("a"))
    d.press({ key: "1", code: "Digit1" })
    assert.equal(frontId(d), "h1", "⌘1 did not select Home")
    assert.equal(d.booting(), false, "Home stayed under the greeting")
    assert.equal(d.doc.getElementById("boot").classList.contains("leaving"), false, "Home waited for a fade")
    assert.deepEqual(posted, [], "⌘1 is the desk's own key and went to the editor too")
    d.press({ key: "2", code: "Digit2" })
    assert.equal(frontId(d), "a")
    assert.equal(d.doc.activeElement, d.frame("a"), "the editor shown again by ⌘2 had no focus")
  } finally {
    d.close()
  }
  // ⌘T, handed over by an editor that had focus all the same.
  const held = heldClock()
  const e = await multiDesk({ ...editorFront, setup: held.setup })
  try {
    e.say("a", { type: "dezzi-desk:tab-key", key: "t", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, SHOP.url)
    assert.equal(e.doc.querySelectorAll(".tab[data-id]").length, 3, "⌘T opened no Home tab")
    assert.ok(!["a", "h1"].includes(frontId(e)), "the new Home is not in front")
    assert.equal(e.booting(), false, "the new Home stayed under the greeting")
    assert.equal(held.cleared, true, "the hold's timer was left running")
  } finally {
    e.close()
  }
})

await check("a state that changes during the fade wins, and the hold, the fade and the greeting end on unload", async () => {
  let up = false
  const clock = heldClock()
  const d = await multiDesk({ ...homeOnly, lists: [[], [], null, []], url: FRESH, media: motion, setup: clock.setup, health: () => ({ startScreen: { ready: up } }) })
  try {
    const boot = d.doc.getElementById("boot")
    // The desk goes away the moment the fade starts: the next poll is asked
    // for once the step that started the fade has ended.
    let polled = null
    sheetSteps(d, (step) => { if (step.leaving && !polled) polled = sleep(0).then(() => d.poll()) })
    up = true
    await d.poll()
    assert.equal(boot.classList.contains("leaving"), false, "the sheet faded during the hold")
    clock.end()
    await until(() => polled !== null, 2500)
    await polled
    assert.equal(boot.classList.contains("leaving"), false, "the fade went on over Can’t connect")
    assert.equal(boot.hidden, false)
    assert.equal(boot.inert, false)
    assert.equal(sheet(d).title, "Can’t connect")
    assert.equal(emotionOf(d), "oops")
    await sleep(300)
    assert.equal(boot.hidden, false, "the fade's end hid the newer state")
    await d.poll()
    assert.equal(d.booting(), false, "the sheet waited for a second fade")
    assert.equal(boot.classList.contains("leaving"), false)
  } finally {
    d.close()
  }
  // The page goes away mid-fade, with the greeting still playing.
  let ready = false
  const goneClock = heldClock()
  const gone = await multiDesk({ ...homeOnly, lists: [[]], url: FRESH, media: motion, setup: goneClock.setup, health: () => ({ startScreen: { ready } }) })
  try {
    const boot = gone.doc.getElementById("boot")
    ready = true
    await gone.poll()
    goneClock.end()
    assert.equal(boot.classList.contains("leaving"), true)
    gone.win.dispatchEvent(new gone.win.Event("pagehide"))
    await sleep(1700)
    assert.equal(boot.hidden, false, "the fade's timer ran after the page went")
    assert.equal(emotionOf(gone), "greet", "the greeting's timer ran after the page went")
  } finally {
    gone.close()
  }
  // The page goes away during the hold.
  const earlyClock = heldClock()
  const early = await multiDesk({ ...homeOnly, lists: [[]], url: FRESH, media: motion, setup: earlyClock.setup })
  try {
    early.win.dispatchEvent(new early.win.Event("pagehide"))
    assert.equal(earlyClock.cleared, true, "the hold's timer ran after the page went")
  } finally {
    early.close()
  }
})

await check("a window opened while the app is up does not greet, and its sheet leaves at once", async () => {
  const app = fakeApp()
  try {
    const main = await app.open({ tabs: { tabs: [{ id: "h1", kind: "home" }], active: "h1" }, media: motion })
    assert.equal(main.id(), "main")
    let faded = false
    const watch = (window) =>
      new window.MutationObserver(() => {
        if (window.document.getElementById("boot")?.classList.contains("leaving")) faded = true
      }).observe(window.document, { subtree: true, attributes: true, attributeFilter: ["class"] })
    const other = await app.open({ media: motion, setup: watch })
    assert.match(other.id(), /^w[a-z0-9]+$/, "the second window took the main window's id")
    assert.equal(other.doc.querySelector("#boot .de-avatar").getAttribute("data-emotion"), "think", "the new window greeted")
    assert.equal(other.doc.getElementById("boot").hidden, true, "the sheet stayed over the new window's Home: it held for a greeting it does not show")
    assert.equal(faded, false, "the new window's sheet faded as the launch's does")
  } finally {
    app.closeAll()
  }
})

/*
 * A new window draws the greeting until it learns it is not the launch, about
 * 150 ms in, while the arrival still grows the body in. Swapping to "think"
 * then cut the arrival off: the body jumped to full size in one frame. Only
 * the swap waits for the arrival; the sheet leaves at once.
 */
await check("a new window lets the arrival finish before it thinks, its lids still, and its sheet leaves without a wait", async () => {
  for (const [end, why] of [["animationend", "ends"], ["animationcancel", "is cancelled with the hidden sheet"]]) {
    const app = fakeApp()
    try {
      await app.open({ tabs: { tabs: [{ id: "h1", kind: "home" }], active: "h1" }, media: motion })
      // jsdom runs no CSS animations: the body says its arrival is running
      // until a case ends it.
      let running = true
      const arrives = (window) => {
        window.Element.prototype.getAnimations = function () {
          return running && this.classList.contains("de-av-body") ? [{ animationName: "de-av-arrive", playState: "running" }] : []
        }
      }
      const other = await app.open({ media: motion, setup: arrives })
      assert.match(other.id(), /^w[a-z0-9]+$/)
      const avatar = other.doc.querySelector("#boot .de-avatar")
      assert.equal(other.doc.getElementById("boot").hidden, true, "the new window's sheet waited for the arrival")
      assert.equal(other.doc.getElementById("boot").classList.contains("leaving"), false, "the new window's sheet faded")
      assert.equal(avatar.getAttribute("data-emotion"), "greet", "the swap cut the arrival off")
      // Another animation ending is not the arrival's end.
      const body = avatar.querySelector(".de-av-body")
      const blink = new other.win.Event("animationend", { bubbles: true })
      blink.animationName = "de-av-blink"
      body.dispatchEvent(blink)
      assert.equal(avatar.getAttribute("data-emotion"), "greet", "another animation's end swapped the emotion")
      running = false
      const done = new other.win.Event(end, { bubbles: true })
      done.animationName = "de-av-arrive"
      body.dispatchEvent(done)
      assert.equal(avatar.getAttribute("data-emotion"), "think", `the new window still greets after the arrival ${why}`)
      assert.ok([...avatar.querySelectorAll(".de-av-blink")].every((lid) => lid.style.animation === ""), `the lids' stop outlived the arrival, which ${why}`)
      await sleep(1700)
      assert.equal(avatar.getAttribute("data-emotion"), "think", "the greeting's timer came back")
    } finally {
      app.closeAll()
    }
  }
  // While the desk still starts the sheet stays over the arrival, and
  // "greet" blinks from 460ms, inside it: a window that is not the launch
  // has no greeting, so its lids stay still until "think" (or "oops").
  for (const ending of ["arrival", "oops"]) {
    let down = false
    const app = fakeApp({
      routes: (href) => {
        if (down && /\/api\/(health|editors)/.test(href)) throw new Error("connection refused")
        if (href.includes("/api/health")) return { ok: true, json: async () => ({ ok: true, startScreen: { ready: false, state: "starting" } }) }
      },
    })
    try {
      const main = await app.open({ tabs: { tabs: [{ id: "h1", kind: "home" }], active: "h1" }, media: motion })
      const lidsOf = (w) => [...w.doc.querySelectorAll("#boot .de-av-blink")]
      assert.ok(lidsOf(main).length > 0, "the boot avatar has no blink groups")
      assert.ok(lidsOf(main).every((lid) => lid.style.animation === ""), "the launch's greeting lost its blinks")
      let running = true
      let poll = null
      const arrives = (window) => {
        window.Element.prototype.getAnimations = function () {
          return running && this.classList.contains("de-av-body") ? [{ animationName: "de-av-arrive", playState: "running" }] : []
        }
        const every = window.setInterval.bind(window)
        window.setInterval = (fn, ms) => (ms === 2000 ? ((poll = fn), 0) : every(fn, ms))
      }
      const other = await app.open({ media: motion, setup: arrives })
      assert.match(other.id(), /^w[a-z0-9]+$/)
      const avatar = other.doc.querySelector("#boot .de-avatar")
      assert.equal(other.doc.getElementById("boot").hidden, false, "the sheet left a desk that is still starting")
      assert.equal(avatar.getAttribute("data-emotion"), "greet", "the swap cut the arrival off")
      assert.ok(lidsOf(other).every((lid) => lid.style.animation === "none"), "the new window's lids blink while it arrives")
      if (ending === "arrival") {
        running = false
        const done = new other.win.Event("animationend", { bubbles: true })
        done.animationName = "de-av-arrive"
        avatar.querySelector(".de-av-body").dispatchEvent(done)
        assert.equal(avatar.getAttribute("data-emotion"), "think", "the new window did not think once the arrival ended")
      } else {
        down = true
        poll()
        await sleep(10)
        assert.equal(avatar.getAttribute("data-emotion"), "oops", "oops waited for the arrival")
      }
      assert.equal(other.doc.getElementById("boot").hidden, false)
      assert.ok(lidsOf(other).every((lid) => lid.style.animation === ""), `the lids' stop outlived the arrival (${ending})`)
    } finally {
      app.closeAll()
    }
  }
  // Reduced motion runs no arrival, and nothing waits for one.
  const app = fakeApp()
  try {
    await app.open({ tabs: { tabs: [{ id: "h1", kind: "home" }], active: "h1" } })
    const always = (window) => {
      window.Element.prototype.getAnimations = function () {
        return this.classList.contains("de-av-body") ? [{ animationName: "de-av-arrive", playState: "running" }] : []
      }
    }
    const still = await app.open({ setup: always })
    assert.equal(still.doc.querySelector("#boot .de-avatar").getAttribute("data-emotion"), "think", "reduced motion waited for an arrival")
  } finally {
    app.closeAll()
  }
})

await check("hovering the not-running boot avatar focuses on hair and facial expressions without bouncing the body or replaying oops shake", async () => {
  const { shellPage } = await import("../shell-page.mjs")
  const html = shellPage({ repoRoot: "/r" })
  assert.match(html, /#boot \.de-avatar:not\(\[data-emotion="press"\]\) \.de-av-body \{ transition: transform 280ms cubic-bezier\(\.22,1,\.36,1\); \}/)
  assert.match(html, /#boot \.de-avatar\[data-av-settled\]\[data-emotion="oops"\] :is\(\.de-av-body, \.de-av-fx\) \{ animation: none; \}/)

  const start = startRoute({ state: "not-running", address: "localhost:3000", canStart: true, startHint: "Runs npm run dev" })
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP })],
    active: "a",
    lists: [[]],
    url: RELOADED,
    media: motion,
    routes: start.route,
    setup: (win) => {
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
      win.cancelAnimationFrame = (id) => clearTimeout(id)
    },
  })
  try {
    await sleep(25)
    const boot = d.doc.getElementById("boot")
    const stage = d.doc.getElementById("bootStage")
    const avatar = avatarOf(d)
    const body = avatar.querySelector(".de-av-body")
    const btn = d.doc.getElementById("bootAction")
    avatar.getBoundingClientRect = () => ({ left: 200, top: 100, width: 92, height: 92, right: 292, bottom: 192 })
    btn.getBoundingClientRect = () => ({ left: 190, top: 260, width: 112, height: 36, right: 302, bottom: 296 })
    assert.equal(emotionOf(d), "oops")

    const move = (target, clientX, clientY) => {
      const ev = new d.win.MouseEvent("pointermove", { bubbles: true, clientX, clientY })
      Object.defineProperty(ev, "pointerType", { value: "mouse" })
      target.dispatchEvent(ev)
    }
    const degOf = (el) => Number(/rotate\(([-\d.]+)deg\)/.exec(el.style.transform)?.[1] ?? "0")

    // Hover just left of center, then just right of center: zero scale pop, tiny continuous lean, vivid face + 4-zone fur.
    move(stage, 242, 146)
    await sleep(20)
    assert.equal(emotionOf(d), "look")
    assert.equal(avatar.getAttribute("data-av-aim"), "avatar")
    assert.equal(avatar.hasAttribute("data-av-settled"), true, "hover did not mark oops settled before unhover")
    assert.doesNotMatch(body.style.transform, /scale\(/, "body still bounces with scale() on hover")
    const leftDeg = degOf(body)
    const leftTiltX = parseFloat(avatar.style.getPropertyValue("--av-h-tilt-x"))
    assert.ok(parseFloat(avatar.style.getPropertyValue("--av-h-lb")) > 0.12, "avatar hover did not lift cheeks into smile range")
    assert.ok(parseFloat(avatar.style.getPropertyValue("--av-h-pd")) > 1.2, "avatar hover did not dilate pupils")
    assert.ok(parseFloat(avatar.style.getPropertyValue("--av-h-conv")) > 1.5, "avatar hover did not engage close focus")
    for (const k of ["a", "b", "c", "d"]) {
      const rot = parseFloat(avatar.style.getPropertyValue(`--av-fx-${k}`))
      const sc = parseFloat(avatar.style.getPropertyValue(`--av-fxs-${k}`))
      assert.ok(Number.isFinite(rot) && Math.abs(rot) <= 10.5, `zone ${k} rotation out of range: ${rot}`)
      assert.ok(sc >= 1 && sc < 1.045, `zone ${k} fluff scale out of safe coat ceiling: ${sc}`)
    }

    move(stage, 250, 146)
    await sleep(20)
    const rightDeg = degOf(body)
    assert.ok(Math.abs(rightDeg - leftDeg) < 0.25 && Math.abs(leftDeg) < 0.5 && Math.abs(rightDeg) < 0.5, `body jumped across center: ${leftDeg}deg -> ${rightDeg}deg`)
    assert.notEqual(parseFloat(avatar.style.getPropertyValue("--av-h-tilt-x")), leftTiltX, "asymmetric brow tilt did not follow cursor side")

    // Moving off the avatar back to the sheet returns to oops WITH data-av-settled so de-av-shake never replays.
    move(boot, 360, 146)
    await sleep(20)
    assert.equal(emotionOf(d), "oops")
    assert.equal(avatar.hasAttribute("data-av-settled"), true, "leaving avatar cleared settled state and would replay oops shake")

    // Hovering and leaving Start app also returns calmly without clearing settled oops.
    btn.dispatchEvent(new d.win.MouseEvent("pointerenter", { bubbles: false }))
    assert.equal(emotionOf(d), "look")
    assert.equal(avatar.getAttribute("data-av-aim"), "action")
    assert.doesNotMatch(body.style.transform, /scale\(/)
    btn.dispatchEvent(new d.win.MouseEvent("pointerleave", { bubbles: false }))
    assert.equal(emotionOf(d), "oops")
    assert.equal(avatar.hasAttribute("data-av-settled"), true)
    assert.deepEqual(d.errors, [])
  } finally {
    d.close()
  }

  // Reduced motion keeps the avatar still on hover.
  const still = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP })],
    active: "a",
    lists: [[]],
    url: RELOADED,
    media: stillMotion,
    routes: start.route,
  })
  try {
    await sleep(25)
    const avatar = avatarOf(still)
    const body = avatar.querySelector(".de-av-body")
    avatar.getBoundingClientRect = () => ({ left: 200, top: 100, width: 92, height: 92, right: 292, bottom: 192 })
    const ev = new still.win.MouseEvent("pointermove", { bubbles: true, clientX: 246, clientY: 146 })
    Object.defineProperty(ev, "pointerType", { value: "mouse" })
    still.doc.getElementById("bootStage").dispatchEvent(ev)
    await sleep(20)
    assert.equal(emotionOf(still), "oops")
    assert.equal(avatar.getAttribute("data-av-aim"), null)
    assert.equal(body.style.transform, "")
  } finally {
    still.close()
  }
})

await check("without the avatar bundle the boot card keeps the mark and the spinner, and nothing waits for a greeting", async () => {
  const { shellPage } = await import("../shell-page.mjs")
  const html = shellPage({ repoRoot: "/r", avatarKit: null })
  assert.match(html, /<img src="\/icons\/mark.svg" alt="">\n\s*<div class="spinner" id="bootSpin"><\/div>/)
  // No drawing, no avatar stylesheet, no avatar script.
  assert.doesNotMatch(html, /class="de-avatar"|window\.deAvatar=|\.de-av-k400\{/)
  assert.match(html, /<div class="card">/)
  let up = false
  const d = await multiDesk({ ...homeOnly, lists: [[]], url: FRESH, media: motion, page: { avatarKit: null }, health: () => ({ startScreen: { ready: up } }) })
  try {
    assert.deepEqual(sheet(d), STARTING)
    up = true
    await d.poll()
    assert.equal(d.booting(), false, "the sheet held for a greeting nobody shows")
    assert.deepEqual(d.errors, [])
  } finally {
    d.close()
  }
})

console.log("the accent color")

const accentHeard = (frame) => {
  const heard = []
  frame.contentWindow.postMessage = (message, origin) => {
    if (message.type === "dezzi-desk:accent") heard.push([message.accent, origin])
  }
  return heard
}

const cursorHeard = (frame) => {
  const heard = []
  const prev = frame.contentWindow.postMessage
  frame.contentWindow.postMessage = (message, origin) => {
    if (message.type === "dezzi-desk:cursor") heard.push([message.avatar, origin])
    else if (typeof prev === "function") prev(message, origin)
  }
  return heard
}

await check("a color picked in an editor re-colors the desk with no reload and reaches every other frame, only from that editor's origin", async () => {
  const { avatarToneDeclarations, accentHex } = await import("../../../dist/tokens.mjs")
  const d = await multiDesk({ tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP), tabOn("b", DOCS)], active: "a", lists: [[SHOP, DOCS]], url: FRESH })
  try {
    const heard = { h1: accentHeard(d.frame("h1")), a: accentHeard(d.frame("a")), b: accentHeard(d.frame("b")) }
    const cursor = { h1: cursorHeard(d.frame("h1")), a: cursorHeard(d.frame("a")), b: cursorHeard(d.frame("b")) }
    // A frame that loads hears the accent, as it hears the theme.
    d.frame("h1").dispatchEvent(new d.win.Event("load"))
    d.frame("b").dispatchEvent(new d.win.Event("load"))
    assert.deepEqual(heard.h1, [["indigo", "http://localhost:3455"]])
    assert.deepEqual(heard.b, [["indigo", "http://localhost:4102"]])
    const root = d.doc.documentElement
    const pick = (id, accent, origin) => d.say(id, { type: "dezzi-desk:accent", accent }, origin)
    // Not from Home, another origin in an editor tab, or an id the list does not know.
    pick("h1", "red", "http://localhost:3455")
    pick("a", "red", "http://localhost:9999")
    pick("a", "chartreuse", "http://localhost:4101")
    pick("a", "hasOwnProperty", "http://localhost:4101")
    pick(null, "red", "http://localhost:4101")
    assert.equal(root.hasAttribute("data-de-accent"), false)
    assert.equal(heard.b.length, 1)

    pick("a", "red", "http://localhost:4101")
    assert.equal(root.getAttribute("data-de-accent"), "red")
    for (const part of avatarToneDeclarations(accentHex("red")).split(";")) {
      const [name, value] = part.split(":")
      assert.equal(root.style.getPropertyValue(name), value, name)
    }
    assert.deepEqual(heard.b.at(-1), ["red", "http://localhost:4102"])
    assert.deepEqual(heard.h1.at(-1), ["red", "http://localhost:3455"])
    assert.deepEqual(heard.a, [], "the accent went back to the editor that sent it")
    // The same pick again tells nobody anything.
    pick("a", "red", "http://localhost:4101")
    assert.equal(heard.b.length, 2)
    // The default takes the attribute away.
    pick("b", "indigo", "http://localhost:4102")
    assert.equal(root.hasAttribute("data-de-accent"), false)
    assert.equal(root.style.getPropertyValue("--de-av-k400"), accentHex("indigo"))
    assert.deepEqual(heard.a, [["indigo", "http://localhost:4101"]])
    assert.deepEqual(heard.h1.at(-1), ["indigo", "http://localhost:3455"])
    assert.equal(heard.b.at(-1)[0], "red", "the accent went back to the editor that sent it")

    // Avatar cursor toggles relay between editor frames (never Home, never echoed, rejected from Home/wrong origin).
    d.say("h1", { type: "dezzi-desk:cursor", avatar: false }, "http://localhost:3455")
    d.say("a", { type: "dezzi-desk:cursor", avatar: false }, "http://localhost:9999")
    assert.deepEqual(cursor.b, [])
    d.say("a", { type: "dezzi-desk:cursor", avatar: false }, "http://localhost:4101")
    assert.deepEqual(cursor.b, [[false, "http://localhost:4102"]])
    assert.deepEqual(cursor.a, [], "cursor toggle echoed back to sender")
    assert.deepEqual(cursor.h1, [], "Home was sent a cursor toggle")
    assert.deepEqual(d.errors, [])
  } finally {
    d.close()
  }
})

await check("a theme switched in an editor switches the desk top bar, Home and sibling tabs together, and stays over OS changes", async () => {
  const scheme = { light: true, listeners: [] }
  const media = (query) => {
    if (query === "(prefers-color-scheme: light)") {
      return {
        get matches() { return scheme.light },
        media: query,
        addEventListener(_e, fn) { scheme.listeners.push(fn) },
        removeEventListener() {},
      }
    }
    return { matches: false, media: query, addEventListener() {}, removeEventListener() {} }
  }
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP), tabOn("b", DOCS)],
    active: "a",
    lists: [[SHOP, DOCS]],
    url: FRESH,
    media,
  })
  try {
    const themeHeard = (frame) => {
      const heard = []
      const orig = frame.contentWindow.postMessage.bind(frame.contentWindow)
      frame.contentWindow.postMessage = (message, origin) => {
        if (message && message.type === "dezzi-desk:theme") heard.push([JSON.parse(JSON.stringify(message)), origin])
        return orig(message, origin)
      }
      return heard
    }
    const heard = { h1: themeHeard(d.frame("h1")), a: themeHeard(d.frame("a")), b: themeHeard(d.frame("b")) }
    const root = d.doc.documentElement
    assert.equal(root.hasAttribute("data-de-theme"), false)

    // Refused from Home, wrong origin, or unknown theme value.
    d.say("h1", { type: "dezzi-desk:theme", theme: "dark" }, "http://localhost:3455")
    d.say("a", { type: "dezzi-desk:theme", theme: "dark" }, "http://localhost:9999")
    d.say("a", { type: "dezzi-desk:theme", theme: "midnight" }, "http://localhost:4101")
    assert.equal(root.hasAttribute("data-de-theme"), false)
    assert.deepEqual(heard.b, [])

    // Editor a switches to dark: top bar switches, marks theme-switching, updates theme-color, relays to b and Home, never echoes to a.
    d.say("a", { type: "dezzi-desk:theme", theme: "dark" }, "http://localhost:4101")
    assert.equal(root.getAttribute("data-de-theme"), "dark")
    assert.equal(root.hasAttribute("data-de-theme-switching"), true)
    assert.equal(d.doc.querySelector('meta[name="theme-color"]').getAttribute("content"), "#1a1a1a")
    assert.deepEqual(heard.a, [], "the theme echoed back to the editor that sent it")
    assert.deepEqual(heard.b, [[{ type: "dezzi-desk:theme", theme: "dark", explicit: true }, "http://localhost:4102"]])
    assert.deepEqual(heard.h1, [[{ type: "dezzi-desk:theme", theme: "dark", explicit: true }, "http://localhost:3455"]])

    // Once explicit, OS appearance changes do not override the desk or its tabs.
    scheme.light = false
    for (const listener of scheme.listeners) listener()
    scheme.light = true
    for (const listener of scheme.listeners) listener()
    assert.equal(root.getAttribute("data-de-theme"), "dark")
    assert.equal(heard.b.length, 1)

    // Sibling editor b switches back to light: top bar, a, and Home follow; never echoes to b.
    d.say("b", { type: "dezzi-desk:theme", theme: "light" }, "http://localhost:4102")
    assert.equal(root.getAttribute("data-de-theme"), "light")
    assert.deepEqual(heard.a, [[{ type: "dezzi-desk:theme", theme: "light", explicit: true }, "http://localhost:4101"]])
    assert.deepEqual(heard.h1.at(-1), [{ type: "dezzi-desk:theme", theme: "light", explicit: true }, "http://localhost:3455"])
    assert.equal(heard.b.length, 1, "the theme echoed back to sibling editor b")

    // A stale boot restore from a tab does not override an explicit theme; the desk replies with its own.
    d.say("a", { type: "dezzi-desk:theme", theme: "dark", restore: true }, "http://localhost:4101")
    assert.equal(root.getAttribute("data-de-theme"), "light")
    assert.deepEqual(heard.a.at(-1), [{ type: "dezzi-desk:theme", theme: "light", explicit: true }, "http://localhost:4101"])
    assert.deepEqual(d.errors, [])
  } finally {
    d.close()
  }
})

await check("a boot restore adopts a pre-existing per-origin choice from the active tab when the desk has no explicit theme yet", async () => {
  const scheme = { light: true, listeners: [] }
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP), tabOn("b", DOCS)],
    active: "a",
    lists: [[SHOP, DOCS]],
    url: FRESH,
    scheme,
  })
  try {
    // Inactive tab restore is ignored while the desk has no explicit choice.
    d.say("b", { type: "dezzi-desk:theme", theme: "dark", restore: true }, "http://localhost:4102")
    assert.equal(d.doc.documentElement.hasAttribute("data-de-theme"), false)
    // Active tab restore heals the mismatch silently (no switching animation).
    d.say("a", { type: "dezzi-desk:theme", theme: "dark", restore: true }, "http://localhost:4101")
    assert.equal(d.doc.documentElement.getAttribute("data-de-theme"), "dark")
    assert.equal(d.doc.documentElement.hasAttribute("data-de-theme-switching"), false)
  } finally {
    d.close()
  }
})

await check("a window opened after a pick starts in it: the page and its script begin in the stored accent", async () => {
  const d = await multiDesk({ tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP)], active: "h1", lists: [[SHOP]], url: FRESH, page: { accent: "green" } })
  try {
    assert.equal(d.doc.documentElement.getAttribute("data-de-accent"), "green")
    const heard = accentHeard(d.frame("a"))
    d.frame("a").dispatchEvent(new d.win.Event("load"))
    assert.deepEqual(heard, [["green", "http://localhost:4101"]])
  } finally {
    d.close()
  }
})

console.log("several windows")

/**
 * Desk windows side by side, as the app runs them: one origin's storage, one
 * BroadcastChannel, one desk. jsdom shares neither storage nor a channel
 * between two windows, so `desk.storage` and a bus stand in for them. jsdom
 * lays nothing out either: here tabs are 100px wide, 2px apart from x 80, and
 * the strip is the top 38px of a 1024x768 window whose top left corner is at
 * `at` on screen.
 */
function fakeApp({ lists = [[SHOP, DOCS, STUDIO]], windows = {}, openOk = true, tabWidth = () => 100, measure = false, routes } = {}) {
  const channels = new Set()
  const desk = { windows: structuredClone(windows), opened: [], puts: [], storage: new Map(), names: {} }
  const opened = []
  return {
    desk,
    closeAll: () => opened.forEach((w) => w.close()),
    async open({ url = "http://localhost:3454/", at = { x: 0, y: 0 }, focused = true, popupsBlocked = false, movable = true, tabs, media = stillMotion, setup } = {}) {
      const { JSDOM } = await import("jsdom")
      const { shellPage } = await import("../shell-page.mjs")
      const popups = []
      const moves = []
      const streams = []
      let closed = false
      const dom = new JSDOM(shellPage({ repoRoot: "/r" }), {
        url,
        runScripts: "dangerously",
        beforeParse(window) {
          const store = desk.storage
          if (tabs) store.set("dezzi.desk.tabs.v1", JSON.stringify(tabs))
          Object.defineProperty(window, "localStorage", {
            value: {
              getItem: (k) => (store.has(k) ? store.get(k) : null),
              setItem: (k, v) => store.set(k, String(v)),
              removeItem: (k) => store.delete(k),
              key: (i) => [...store.keys()][i] ?? null,
              get length() {
                return store.size
              },
            },
          })
          window.BroadcastChannel = class {
            constructor(name) {
              this.name = name
              this.window = window
              channels.add(this)
            }
            postMessage(data) {
              // A closed window says nothing more; jsdom keeps its timers running.
              if (this.window.closed) return
              const copy = structuredClone(data)
              for (const c of channels) if (c !== this && c.name === this.name) setTimeout(() => c.onmessage?.({ data: copy }))
            }
          }
          Object.defineProperty(window, "screenX", { value: at.x, configurable: true })
          Object.defineProperty(window, "screenY", { value: at.y, configurable: true })
          Object.defineProperty(window, "closed", { get: () => closed, configurable: true })
          window.close = () => {
            closed = true
            for (const c of channels) if (c.window === window) channels.delete(c)
          }
          window.document.hasFocus = () => focused
          const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top })
          // A tab is as wide as the page set it, or as `tabWidth` says.
          const widthOf = (el) => parseFloat(el.style.width) || tabWidth(el)
          window.Element.prototype.getBoundingClientRect = function () {
            if (this.id === "strip") return rect(0, 0, 1024, 38)
            if (this.id === "tabs") return rect(80, 6, 800, 26)
            if (this.id === "measure") return rect(0, 0, measure ? this.textContent.length * 7 : 0, 14)
            if (this.parentElement?.id === "tabs") {
              const before = [...this.parentElement.children].slice(0, [...this.parentElement.children].indexOf(this))
              return rect(80 + before.reduce((x, el) => x + widthOf(el) + 2, 0), 6, widthOf(this), 26)
            }
            return rect(0, 0, 0, 0)
          }
          window.requestAnimationFrame = (fn) => setTimeout(fn, 0)
          window.cancelAnimationFrame = (id) => clearTimeout(id)
          // A window the page may move (one it opened), or one it may not.
          window.moveTo = (x, y) => {
            moves.push([x, y])
            if (!movable) return
            Object.defineProperty(window, "screenX", { value: x, configurable: true })
            Object.defineProperty(window, "screenY", { value: y, configurable: true })
          }
          window.Element.prototype.setPointerCapture = () => {}
          window.Element.prototype.releasePointerCapture = () => {}
          window.fetch = async (u, init = {}) => {
            const req = new URL(String(u), "http://localhost:3454")
            const answer = (body) => ({ ok: true, json: async () => body })
            const routed = routes?.(req.href, init)
            if (routed !== undefined) return routed
            if (req.pathname === "/api/tabs") {
              if (init.method === "PUT") {
                const body = JSON.parse(init.body)
                desk.puts.push(body)
                desk.windows[body.window ?? "main"] = body
                return answer({})
              }
              if (req.searchParams.get("all") === "1") {
                const live = Object.entries(desk.windows).filter(([, w]) => !w.gone)
                const gone = Object.entries(desk.windows).filter(([, w]) => w.gone).map(([id, w]) => [id, w.savedAt])
                return answer({ windows: Object.fromEntries(live), gone: Object.fromEntries(gone) })
              }
              return answer(desk.windows[req.searchParams.get("window") ?? "main"] ?? {})
            }
            if (req.pathname === "/api/names") {
              if (init.method === "PUT") {
                const body = JSON.parse(init.body)
                if (body.name) desk.names[body.app] = body.name
                else delete desk.names[body.app]
              }
              return answer({ names: { ...desk.names } })
            }
            if (req.pathname === "/api/windows/open") {
              desk.opened.push(JSON.parse(init.body).window)
              return answer({ ok: openOk })
            }
            if (req.pathname === "/api/editors") return answer({ editors: lists[0] })
            return answer({ ok: true, startScreen: { ready: true, url: "http://127.0.0.1:3455" } })
          }
          window.open = (href, target, features) => {
            popups.push({ href, features })
            return popupsBlocked ? null : {}
          }
          window.matchMedia = media
          window.focus = () => {}
          window.EventSource = class {
            constructor() {
              streams.push(this)
            }
            addEventListener(type, fn) {
              this[type] = fn
            }
          }
          setup?.(window)
        },
      })
      const win = dom.window
      const doc = win.document
      const handle = {
        win,
        doc,
        popups,
        moves,
        id: () => new URLSearchParams(win.location.search).get("window"),
        closed: () => closed,
        labels: () => [...doc.querySelectorAll(".tab[data-id] .label")].map((n) => n.textContent),
        selected: () => doc.querySelector('.tab[aria-selected="true"] .label')?.textContent,
        tab: (label) => [...doc.querySelectorAll(".tab[data-id]")].find((n) => n.querySelector(".label").textContent === label),
        frames: () => [...doc.querySelectorAll("iframe")].map((f) => f.src),
        hand: (href) => streams[0]?.["open-url"]({ data: JSON.stringify({ id: 1, url: href }) }),
        // A drag, as Chrome delivers it to a captured tab: client coordinates
        // in this window, screen coordinates anywhere.
        drag(label, path) {
          const el = handle.tab(label)
          const fire = (type, [x, y]) =>
            el.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: x, clientY: y, screenX: x + at.x, screenY: y + at.y }))
          fire("pointerdown", path[0])
          for (const point of path.slice(1)) fire("pointermove", point)
          fire("pointerup", path.at(-1))
        },
        // The window closing itself, as the page does; closeAll tears jsdom down.
        close: () => win.close(),
      }
      opened.push({ close: () => dom.window.close() })
      // Long enough for the window to learn its id and hear the others.
      await sleep(260)
      return handle
    },
  }
}

/*
 * Phil: reordering was less sensitive than Chrome's; a neighbour moved only
 * once the dragged tab's middle passed the neighbour's middle. Chrome moves a
 * tab to the slot nearest its left edge (TabStrip CalculateInsertionIndex),
 * so a neighbour steps aside once the tab covers half of it, and takes a new
 * slot only after the pointer moves past a small threshold
 * (DraggingTabsSession kHorizontalMoveThreshold), so the row does not jitter.
 */
await check("a dragged tab swaps with a neighbour once it covers half of it, does not jitter back, and a press without a drag only selects", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS), { id: "h1", kind: "home" }], active: "b" } })
    assert.equal(a.id(), "main", "the app's first window is the main window, and its address says so")
    // Tabs here are 100px wide, 102px apart. shop moves 60px right: past half
    // of docs, though its middle (190) is still short of docs' middle (232).
    a.drag("shop", [[130, 19], [140, 20], [190, 19]])
    assert.deepEqual(a.labels(), ["docs", "shop", "New"], "docs did not step aside once shop covered half of it")
    assert.equal(a.selected(), "shop", "the dragged tab is the one showing")
    assert.deepEqual(JSON.parse(app.desk.storage.get("dezzi.desk.tabs.v1")).tabs.map((t) => t.id), ["b", "a", "h1"])
    // Back over half of docs, then 4px the other way, inside the threshold:
    // the tab keeps its new slot.
    a.drag("shop", [[232, 19], [200, 19], [180, 19], [184, 19]])
    assert.deepEqual(a.labels(), ["shop", "docs", "New"], "the tab jittered back across the boundary")
    // Most of the way over Home: the last slot.
    a.drag("shop", [[130, 19], [200, 19], [300, 19]])
    assert.deepEqual(a.labels(), ["docs", "New", "shop"])
    // A press that never moves.
    a.drag("New", [[232, 19]])
    assert.deepEqual(a.labels(), ["docs", "New", "shop"])
    // Escape puts a dragged tab back.
    const el = a.tab("docs")
    const fire = (type, x) => el.dispatchEvent(new a.win.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 19 }))
    fire("pointerdown", 130)
    fire("pointermove", 400)
    a.win.dispatchEvent(new a.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    fire("pointerup", 400)
    assert.deepEqual(a.labels(), ["docs", "New", "shop"])
  } finally {
    app.closeAll()
  }
})

/*
 * Measured in Chrome 155 and read in its source (TabContainerImpl): after a
 * click on a close button the tabs keep their width while the pointer stays
 * on the strip, so the next close button is under the pointer, and clicking
 * on the spot closes tab after tab.
 */
await check("closing tabs with the mouse puts each next close button under the pointer, until the pointer leaves", async () => {
  // Tabs as wide as their names: 10px a letter and 50px besides.
  const app = fakeApp({ tabWidth: (el) => el.querySelector(".label").textContent.length * 10 + 50 })
  try {
    // Home has no close mark (it invited closing the app list), so the fourth
    // tab is an app with a four-letter name, as wide as Home was.
    const BLOG = { name: "blog", url: "http://localhost:4104", pid: 4, projectRoot: "/p/blog" }
    const a = await app.open({ tabs: { tabs: [tabOn("c", STUDIO), tabOn("b", DOCS), tabOn("a", SHOP), tabOn("d", BLOG)], active: "c" } })
    const tabsEl = a.doc.getElementById("tabs")
    const x = (label) => a.tab(label).querySelector(".close").click()
    const width = (label) => a.tab(label).style.width
    assert.equal(width("docs"), "")
    // studio (110px) hands its width to docs (90px), which slides into its
    // place: docs' close button is where studio's was.
    x("studio")
    assert.deepEqual(a.labels(), ["docs", "shop", "blog"])
    assert.equal(width("docs"), "110px")
    assert.equal(width("shop"), "90px")
    assert.equal(tabsEl.style.width, "270px")
    x("docs")
    assert.equal(width("shop"), "110px")
    // The last tab shares its 90px, less the 10px overlap, with the rest.
    x("blog")
    assert.deepEqual(a.labels(), ["shop"])
    assert.equal(width("shop"), "", "one tab left has no next close button to line up")
  } finally {
    app.closeAll()
  }
  const more = fakeApp({ tabWidth: (el) => el.querySelector(".label").textContent.length * 10 + 50 })
  try {
    const a = await more.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS), tabOn("c", STUDIO)], active: "a" } })
    const tabsEl = a.doc.getElementById("tabs")
    const width = (label) => a.tab(label).style.width
    a.tab("studio").querySelector(".close").click()
    assert.deepEqual([width("shop"), width("docs")], ["140px", "140px"], "the last tab's room did not go to the others")
    // A pointer that slips off the strip and back keeps them; one that stays off ends it.
    tabsEl.dispatchEvent(new a.win.PointerEvent("pointerleave"))
    await sleep(100)
    tabsEl.dispatchEvent(new a.win.PointerEvent("pointerenter"))
    await sleep(300)
    assert.equal(width("shop"), "140px")
    tabsEl.dispatchEvent(new a.win.PointerEvent("pointerleave"))
    await sleep(350)
    assert.equal(width("shop"), "", "the tabs kept their held widths after the pointer left the strip")
    // A close from the keyboard is not a close under the pointer.
    a.win.dispatchEvent(new a.win.KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true, cancelable: true }))
    assert.deepEqual(a.labels(), ["docs"])
    assert.equal(width("docs"), "")
    // A new tab ends it too.
    a.doc.getElementById("newTab").click()
    a.doc.getElementById("newTab").click()
    a.tab("docs").querySelector(".close").click()
    assert.notEqual(a.doc.querySelector(".tab[data-id]").style.width, "")
    a.doc.getElementById("newTab").click()
    assert.ok([...a.doc.querySelectorAll(".tab[data-id]")].every((el) => el.style.width === ""))
  } finally {
    more.closeAll()
  }
})

/*
 * Phil: show the whole name when there is room. A tab is as wide as its name
 * needs; short of room the widest names are cut first. The tabs carry no ⌘
 * number: Phil wanted the strip clean.
 */
await check("a tab is as wide as its whole name while there is room, and the widest give way first", async () => {
  const LONG = { ...SHOP, name: "gemini-app-builder-cujs-integrations" }
  const app = fakeApp({ measure: true, lists: [[LONG, DOCS, STUDIO]] })
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", LONG), tabOn("b", DOCS), { id: "h1", kind: "home" }], active: "a" } })
    const tabsEl = a.doc.getElementById("tabs")
    const widths = () => [...a.doc.querySelectorAll(".tab[data-id]")].map((el) => parseFloat(el.style.width))
    // 7px a letter here. Both app tabs have a glyph and a close button, so
    // they differ by their names alone. (Home has no close mark, so it is
    // not the short one compared here.)
    const [long, short] = widths()
    assert.equal(long - short, (LONG.name.length - "docs".length) * 7, "a tab is not as wide as its name")
    assert.ok(short > 72)
    assert.equal(a.doc.querySelector(".tab .num"), null, "a tab still shows its ⌘ number")
    assert.doesNotMatch(tabsEl.textContent, /⌘/, "a tab still shows its ⌘ number")
    // Twelve more Home tabs: the long name is cut first.
    for (let i = 0; i < 12; i++) a.doc.getElementById("newTab").click()
    const crowded = widths()
    assert.ok(crowded[0] < long, "the long name was not cut")
    assert.ok(crowded.slice(2).every((w) => w === crowded[2]), "the Home tabs differ")
    assert.ok(crowded.reduce((t, w) => t + w, 0) - 10 * (crowded.length - 1) <= 1024, "the row overflows the strip")
    assert.ok(crowded[1] >= short - 1, "a short name was cut while a long one could give way")
  } finally {
    app.closeAll()
  }
})

// The list can change under a drag: here another window takes the dragged
// tab's editor. The drop used to splice at index -1 and take the last tab out.
await check("a tab that leaves the list mid-drag is not dropped back, and takes no other tab with it", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS), { id: "h1", kind: "home" }], active: "a" } })
    const el = a.tab("shop")
    const fire = (type, x) => el.dispatchEvent(new a.win.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 19 }))
    fire("pointerdown", 130)
    fire("pointermove", 200)
    new a.win.BroadcastChannel("dezzi-desk").postMessage({ t: "claimed", url: SHOP.url, from: "wother" })
    await sleep(20)
    fire("pointerup", 200)
    assert.deepEqual(a.labels(), ["docs", "New"], "the drop brought the claimed tab back, or took another out")
  } finally {
    app.closeAll()
  }
})

await check("⌘⇧← and ⌘⇧→ move the focused tab, so a tab moves without a drag", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS), { id: "h1", kind: "home" }], active: "a" } })
    const key = (label, k) =>
      a.tab(label).dispatchEvent(new a.win.KeyboardEvent("keydown", { key: k, metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    key("shop", "ArrowRight")
    assert.deepEqual(a.labels(), ["docs", "shop", "New"])
    key("shop", "ArrowRight")
    assert.deepEqual(a.labels(), ["docs", "New", "shop"])
    key("shop", "ArrowRight")
    assert.deepEqual(a.labels(), ["docs", "New", "shop"], "the last tab wrapped around")
    key("docs", "ArrowLeft")
    assert.deepEqual(a.labels(), ["docs", "New", "shop"])
  } finally {
    app.closeAll()
  }
})

await check("a tab pulled out of the strip opens in a new window where it is let go, with only that tab", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS, { src: "http://localhost:4102/guide" }), { id: "h1", kind: "home" }], active: "a" } })
    assert.ok(a.frames().includes("http://localhost:4102/guide"))
    a.drag("docs", [[232, 19], [235, 60], [240, 400]])
    assert.deepEqual(a.labels(), ["shop", "New"])
    assert.ok(!a.frames().includes("http://localhost:4102/guide"), "the old window kept its frame, and with it the editor's socket")
    assert.equal(a.popups.length, 1)
    const { href, features } = a.popups[0]
    const w = new URL(href, "http://localhost:3454").searchParams.get("window")
    assert.match(w, /^w[a-z0-9]+$/)
    // Under the pointer: the tab was held 50px into it, and it is the first tab at x 80.
    assert.match(features, /^popup,left=110,top=381,width=1024,height=768$/)
    const handed = JSON.parse(app.desk.storage.get(`dezzi.desk.tabs.v1:${w}`))
    assert.deepEqual(handed.tabs.map((t) => t.id), ["b"])

    const b = await app.open({ url: `http://localhost:3454${href}`, at: { x: 110, y: 381 } })
    assert.equal(b.id(), w)
    assert.deepEqual(b.labels(), ["docs"])
    assert.ok(b.frames().includes("http://localhost:4102/guide"), "the new window did not load the tab's page")

    // A window's only tab has nowhere to go but another window's strip.
    b.drag("docs", [[130, 19], [130, 200], [130, 500]])
    assert.deepEqual(b.labels(), ["docs"])
    assert.equal(b.popups.length, 0)
  } finally {
    app.closeAll()
  }
})

await check("a tab let go over another window's strip moves into it there, and a window left empty closes", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS)], active: "a" }, focused: true })
    app.desk.storage.set("dezzi.desk.tabs.v1:wright", JSON.stringify({ tabs: [{ id: "h9", kind: "home" }, tabOn("c", STUDIO)], active: "h9" }))
    const b = await app.open({ url: "http://localhost:3454/?window=wright", at: { x: 1100, y: 0 }, focused: false })
    await sleep(1100)
    // Over the other window's strip at its x 150 (screen 1250): past its first tab's middle.
    const el = a.tab("docs")
    const fire = (type, x, y) =>
      el.dispatchEvent(new a.win.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y, screenX: x, screenY: y }))
    fire("pointerdown", 232, 19)
    fire("pointermove", 600, 19)
    fire("pointermove", 1250, 19)
    await until(() => b.doc.querySelector(".tab.incoming")).catch(() => {})
    assert.ok(b.doc.querySelector(".tab.incoming"), "the other window shows no slot where the tab will land")
    assert.equal(b.doc.querySelector(".tab.incoming .label").textContent, "docs")
    assert.equal(a.doc.querySelector(".tab-ghost .hint").textContent, "Move to window with New and 1 other tab")
    fire("pointerup", 1250, 19)
    await until(() => a.labels().length === 1).catch(() => {})
    assert.equal(b.doc.querySelector(".tab.incoming"), null)
    assert.equal(b.labels()[1], "docs")
    assert.equal(b.selected(), "docs")
    assert.deepEqual(a.labels(), ["shop"])

    // The last tab of a window moves too, and the window it left closes.
    const last = a.tab("shop")
    const go = (type, x) => last.dispatchEvent(new a.win.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 19, screenX: x, screenY: 19 }))
    go("pointerdown", 130)
    go("pointermove", 1180)
    go("pointerup", 1180)
    await until(() => a.closed()).catch(() => {})
    assert.equal(b.labels()[0], "shop")
    assert.ok(a.closed(), "the empty window stayed open")
    assert.equal(app.desk.storage.get("dezzi.desk.tabs.v1"), undefined, "the closed window's tabs would come back")
    assert.ok(app.desk.puts.some((p) => p.window === "main" && p.gone))
  } finally {
    app.closeAll()
  }
})

await check("a window's only tab drags the whole window, which hangs below another window's strip while its tab can drop there", async () => {
  const app = fakeApp()
  try {
    const main = await app.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS)], active: "a" } })
    app.desk.storage.set("dezzi.desk.tabs.v1:wsolo", JSON.stringify({ tabs: [tabOn("c", STUDIO)], active: "c" }))
    const solo = await app.open({ url: "http://localhost:3454/?window=wsolo", at: { x: 300, y: 400 } })
    await sleep(1100)
    const el = solo.tab("studio")
    const fire = (type, sx, sy) =>
      el.dispatchEvent(new solo.win.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: sx - solo.win.screenX, clientY: sy - solo.win.screenY, screenX: sx, screenY: sy }))
    // Held 50px into the window at (300, 400): the window follows the pointer.
    fire("pointerdown", 430, 419)
    fire("pointermove", 500, 450)
    await sleep(20)
    assert.deepEqual(solo.moves.at(-1), [370, 431])
    // Over the main window's strip it hangs below it (strip bottom 38, plus 6).
    fire("pointermove", 200, 20)
    await sleep(20)
    assert.deepEqual(solo.moves.at(-1), [70, 44])
    assert.ok(main.doc.querySelector(".tab.incoming"), "the main window shows no slot")
    fire("pointerup", 200, 20)
    await until(() => solo.closed()).catch(() => {})
    assert.deepEqual(main.labels(), ["shop", "studio", "docs"])
    assert.ok(solo.closed())
  } finally {
    app.closeAll()
  }
  // Escape puts the window back; a window the page may not move falls back to the copy.
  const again = fakeApp()
  try {
    const main = await again.open({ tabs: { tabs: [tabOn("a", SHOP)], active: "a" } })
    again.desk.storage.set("dezzi.desk.tabs.v1:wsolo", JSON.stringify({ tabs: [tabOn("c", STUDIO)], active: "c" }))
    const solo = await again.open({ url: "http://localhost:3454/?window=wsolo", at: { x: 300, y: 400 } })
    await sleep(1100)
    const el = solo.tab("studio")
    const fire = (type, sx, sy) =>
      el.dispatchEvent(new solo.win.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: sx - 300, clientY: sy - 400, screenX: sx, screenY: sy }))
    fire("pointerdown", 430, 419)
    fire("pointermove", 600, 600)
    await sleep(20)
    solo.win.dispatchEvent(new solo.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    assert.deepEqual(solo.moves.at(-1), [300, 400], "Escape left the window where it was dragged")
    assert.deepEqual(main.labels(), ["shop"])
    const stuck = await again.open({ url: "http://localhost:3454/?window=wstuck", at: { x: 300, y: 400 }, movable: false })
    await sleep(1100)
    const tab = stuck.doc.querySelector(".tab[data-id]")
    const go = (type, sx, sy) =>
      tab.dispatchEvent(new stuck.win.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: sx - 300, clientY: sy - 400, screenX: sx, screenY: sy }))
    go("pointerdown", 430, 419)
    for (let i = 1; i <= 4; i++) { go("pointermove", 430 + i * 40, 419 + i * 40); await sleep(20) }
    go("pointermove", 200, 20)
    await sleep(20)
    assert.ok(main.doc.querySelector(".tab.incoming"), "a window that cannot move could not reach the main strip")
    go("pointerup", 200, 20)
    await until(() => stuck.closed()).catch(() => {})
    assert.deepEqual(main.labels(), ["shop", "New"])
    // Found in the real app: the desk reopened a window exactly on top of the
    // main one, where it could not move, and its tab could not reach the
    // strip underneath. The strip under the pointer counts, below the window too.
    again.desk.storage.set("dezzi.desk.tabs.v1:wover", JSON.stringify({ tabs: [tabOn("d", DOCS)], active: "d" }))
    const over = await again.open({ url: "http://localhost:3454/?window=wover", movable: false })
    await sleep(1100)
    const top = over.tab("docs")
    const press = (type, x) => top.dispatchEvent(new over.win.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 19, screenX: x, screenY: 19 }))
    press("pointerdown", 130)
    for (let x = 160; x <= 320; x += 40) { press("pointermove", x); await sleep(20) }
    assert.ok(main.doc.querySelector(".tab.incoming"), "the strip under the window got no slot")
    assert.match(over.doc.querySelector(".tab-ghost .hint")?.textContent ?? "", /^Move to window with /)
    press("pointerup", 320)
    await until(() => over.closed()).catch(() => {})
    assert.deepEqual(main.labels(), ["shop", "New", "docs"])
  } finally {
    again.closeAll()
  }
})

await check("a tab's menu moves it to a new window or into another window", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS), { id: "h1", kind: "home" }], active: "a" } })
    const b = await app.open({ url: "http://localhost:3454/?window=wother", at: { x: 1100, y: 0 } })
    await sleep(1100)
    const menu = (label) => {
      a.tab(label).dispatchEvent(new a.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
      return [...a.doc.querySelectorAll("#menu button")]
    }
    const pick = (items, label) => items.find((i) => i.textContent === label)
    let items = menu("docs")
    assert.deepEqual(items.map((i) => i.textContent), ["Copy address", "Rename app…", "Archive app", "Move to new window", "Move to window with New", "Close tab"])
    pick(items, "Move to window with New").click()
    await until(() => a.labels().length === 2).catch(() => {})
    assert.deepEqual(a.labels(), ["shop", "New"])
    assert.deepEqual(b.labels(), ["New", "docs"])
    assert.ok(a.doc.getElementById("menu").hidden)
    pick(menu("shop"), "Move to new window").click()
    assert.deepEqual(a.labels(), ["New"])
    assert.equal(a.popups.length, 1)
    assert.match(a.popups[0].features, /^popup,left=40,top=40,/, "a moved tab opens beside the window")
    // A window's only tab cannot leave by its menu for a new window, or be closed.
    items = menu("New")
    assert.equal(pick(items, "Move to new window").disabled, true)
    assert.equal(items.at(-1).disabled, true)
  } finally {
    app.closeAll()
  }
})

/*
 * Phil: right-clicking a tab should offer to copy its address, port included.
 * It copies the page the tab shows at the app's own address, the one the tip
 * names, so the copy opens the app rather than its editor.
 */
await check("a tab's menu copies the address of the page it shows, on its app's port", async () => {
  const WEB = { ...SHOP, appUrl: "http://127.0.0.1:3041" }
  const app = fakeApp({ lists: [[WEB, DOCS]] })
  try {
    // A stopped tab whose app is known: its editor is gone from the list.
    const stopped = { id: "s", kind: "editor", url: "http://localhost:4199", name: "old", key: "http://localhost:4199#9", app: "/p/old|5199", src: "http://localhost:4199/settings?tab=2" }
    const a = await app.open({
      tabs: { tabs: [tabOn("a", WEB, { src: "http://localhost:4101/p/page/index.html?tune#films" }), tabOn("b", DOCS), stopped, { id: "h1", kind: "home" }], active: "a" },
    })
    await sleep(100)
    const copied = []
    let refuse = false
    Object.defineProperty(a.win.navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { if (refuse) throw new Error("denied"); copied.push(text) } },
    })
    const menu = (label) => {
      a.tab(label).dispatchEvent(new a.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
      return [...a.doc.querySelectorAll("#menu button")]
    }
    const toast = () => a.doc.getElementById("toast").textContent
    const copy = async (label) => {
      const item = menu(label)[0]
      assert.equal(item.textContent, "Copy address", `${label}'s menu does not start with Copy address`)
      const before = copied.length
      item.click()
      await until(() => copied.length > before)
      return copied.at(-1)
    }
    assert.equal(await copy("shop"), "http://localhost:3041/p/page/index.html?tune#films")
    assert.equal(toast(), "Copied http://localhost:3041/p/page/index.html?tune#films")
    assert.ok(a.doc.getElementById("menu").hidden, "the menu stayed open after the copy")
    assert.equal(await copy("old"), "http://localhost:5199/settings?tab=2")
    assert.equal(await copy("New"), "http://localhost:3455/")
    // An app the desk cannot name has no address to copy; the item keeps its place.
    const docs = menu("docs")
    assert.deepEqual(docs.slice(0, 2).map((i) => [i.textContent, i.disabled]), [["Copy address", true], ["Rename app…", false]])
    // A clipboard that refuses: the toast says so, and shows the address.
    refuse = true
    menu("shop")[0].click()
    await until(() => toast().startsWith("Could not copy"))
    assert.equal(toast(), "Could not copy http://localhost:3041/p/page/index.html?tune#films")
  } finally {
    app.closeAll()
  }
})

await check("a tab renamed by a double-click, F2 or its menu keeps the name for its app in every window", async () => {
  // One folder running two apps, a front end and its agent server: each tab is named on its own.
  const WEB = { ...SHOP, appUrl: "http://127.0.0.1:3041" }
  const AGENT = { name: "shop", url: "http://localhost:4103", pid: 3, projectRoot: "/p/shop", appUrl: "http://127.0.0.1:8002" }
  const app = fakeApp({ lists: [[WEB, AGENT, DOCS]] })
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", WEB), tabOn("b", DOCS), tabOn("c", AGENT), { id: "h1", kind: "home" }], active: "a" } })
    await sleep(100)
    const field = () => a.doc.querySelector(".tab input.rename")
    const key = (el, k) => el.dispatchEvent(new a.win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }))
    a.tab("shop").dispatchEvent(new a.win.MouseEvent("dblclick", { bubbles: true }))
    assert.ok(field(), "a double-click left the name as it was")
    assert.equal(field().value, "shop")
    assert.equal(a.doc.activeElement, field())
    field().value = "  Checkout  "
    key(field(), "Enter")
    assert.equal(field(), null)
    assert.deepEqual(a.labels(), ["Checkout", "docs", "shop", "New"])
    assert.equal(a.doc.title, "Checkout — Dezzi")
    assert.deepEqual(app.desk.names, { "/p/shop|3041": "Checkout" }, "the name is the app's, kept by the desk")
    // The strip is rebuilt on every poll; a name being typed survives it.
    key(a.tab("docs"), "F2")
    field().value = "Guide"
    await sleep(2200)
    assert.equal(field()?.value, "Guide")
    key(field(), "Escape")
    assert.deepEqual(a.labels(), ["Checkout", "docs", "shop", "New"], "Escape saved the name")
    // Home has no name to change.
    a.tab("New").dispatchEvent(new a.win.MouseEvent("dblclick", { bubbles: true }))
    assert.equal(field(), null)
    const menu = (label) => {
      a.tab(label).dispatchEvent(new a.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
      return [...a.doc.querySelectorAll("#menu button")]
    }
    assert.deepEqual(menu("New").slice(0, 2).map((i) => i.textContent), ["Copy address", "Move to new window"])
    let items = menu("Checkout")
    assert.deepEqual(items.slice(0, 3).map((i) => i.textContent), ["Copy address", "Rename app…", "Use folder name"])
    items[2].click()
    assert.deepEqual(a.labels(), ["shop", "docs", "shop", "New"])
    assert.deepEqual(app.desk.names, {})
    // An empty name is the folder's name too.
    menu("shop")[1].click()
    field().value = "Cart"
    key(field(), "Enter")
    key(a.tab("Cart"), "F2")
    field().value = ""
    key(field(), "Enter")
    assert.deepEqual(a.labels(), ["shop", "docs", "shop", "New"])
    menu("shop")[1].click()
    field().value = "Cart"
    key(field(), "Enter")
    // Another window, with nothing of this origin's copy, takes the desk's names.
    app.desk.storage.delete("dezzi.desk.tabs.v1.names")
    const b = await app.open({ url: "http://localhost:3454/?window=wother", at: { x: 1100, y: 0 } })
    await sleep(1100)
    menu("Cart").find((i) => i.textContent === "Move to window with New").click()
    await until(() => b.labels().includes("Cart"))
    assert.deepEqual(b.labels(), ["New", "Cart"])
  } finally {
    app.closeAll()
  }
})

await check("a long drag that outlives Chrome's popup permission asks the desk for the window", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS)], active: "a" }, popupsBlocked: true })
    a.drag("docs", [[232, 19], [232, 300]])
    await until(() => a.labels().length === 1).catch(() => {})
    assert.equal(app.desk.opened.length, 1)
    assert.match(app.desk.opened[0], /^w[a-z0-9]+$/)
    assert.deepEqual(a.labels(), ["shop"])
  } finally {
    app.closeAll()
  }
  const refused = fakeApp({ openOk: false })
  try {
    const a = await refused.open({ tabs: { tabs: [tabOn("a", SHOP), tabOn("b", DOCS)], active: "a" }, popupsBlocked: true })
    a.drag("docs", [[232, 19], [232, 300]])
    await sleep(100)
    assert.deepEqual(a.labels(), ["shop", "docs"], "a tab with no window to go to was lost")
    assert.ok(![...refused.desk.storage.keys()].some((k) => k.includes(":w")), "the window that never opened kept its tabs")
  } finally {
    refused.closeAll()
  }
})

await check("a window opened while the app is up is a new window with a Home tab, and loads no other window's editors", async () => {
  const app = fakeApp()
  try {
    const main = await app.open({ tabs: { tabs: [tabOn("a", SHOP)], active: "a" } })
    const fresh = await app.open()
    assert.equal(main.id(), "main")
    assert.match(fresh.id(), /^w[a-z0-9]+$/)
    assert.deepEqual(fresh.labels(), ["New"])
    assert.ok(!fresh.frames().some((src) => src.includes("4101")), "the new window took the main window's editor")
    assert.deepEqual(main.labels(), ["shop"])
  } finally {
    app.closeAll()
  }
})

await check("the app's first window reopens the windows that closed with it, and forgets one closed long before", async () => {
  const windows = {
    main: { tabs: [tabOn("a", SHOP)], active: "a", savedAt: 10, closedAt: 100_000 },
    wquit: { tabs: [tabOn("b", DOCS)], active: "b", savedAt: 10, closedAt: 98_000 },
    wolder: { tabs: [tabOn("c", STUDIO)], active: "c", savedAt: 10, closedAt: 10_000 },
  }
  const app = fakeApp({ windows })
  try {
    const main = await app.open()
    await until(() => app.desk.opened.length === 1).catch(() => {})
    assert.deepEqual(main.labels(), ["shop"])
    assert.deepEqual(app.desk.opened, ["wquit"])
    assert.ok(app.desk.windows.wolder.gone, "a window closed on its own came back")
  } finally {
    app.closeAll()
  }
  // A desk that cannot open a window: its tabs join the first one.
  const folded = fakeApp({ windows, openOk: false })
  try {
    const main = await folded.open()
    await until(() => main.labels().length === 2).catch(() => {})
    assert.deepEqual(main.labels(), ["shop", "docs"])
    assert.ok(folded.desk.windows.wquit.gone)
  } finally {
    folded.closeAll()
  }
  // Found in the real app: Chrome dropped a closed window's last write to the
  // page's storage when the app quit, and that copy brought it back.
  const stale = fakeApp({ windows: { main: windows.main, wmerged: { gone: true, savedAt: 60 } } })
  try {
    stale.desk.storage.set("dezzi.desk.tabs.v1:wmerged", JSON.stringify({ tabs: [tabOn("b", DOCS)], active: "b", savedAt: 50 }))
    const main = await stale.open()
    await sleep(150)
    assert.deepEqual(stale.desk.opened, [], "a window that had closed was opened again")
    assert.deepEqual(main.labels(), ["shop"])
    assert.equal(stale.desk.storage.has("dezzi.desk.tabs.v1:wmerged"), false)
  } finally {
    stale.closeAll()
  }
  // The main window closed first, on its own: the app opens as the window that was still up.
  const moved = fakeApp({ windows: { main: { ...windows.main, closedAt: 10_000 }, wquit: windows.wquit } })
  try {
    const main = await moved.open()
    await until(() => main.labels()[0] === "docs").catch(() => {})
    assert.deepEqual(main.labels(), ["docs"])
    assert.deepEqual(moved.desk.opened, [])
  } finally {
    moved.closeAll()
  }
})

/*
 * Found in the real app: Chrome drops a request a closing window sends, so a
 * window closed on its own stayed saved and came back on the next launch.
 * The windows still up tell the desk instead.
 */
await check("a window closed while another stays up is forgotten, and a window that reloads is not", async () => {
  const app = fakeApp()
  try {
    const main = await app.open({ tabs: { tabs: [tabOn("a", SHOP)], active: "a" } })
    app.desk.storage.set("dezzi.desk.tabs.v1:wshut", JSON.stringify({ tabs: [tabOn("b", DOCS)], active: "b", savedAt: 1 }))
    const shut = await app.open({ url: "http://localhost:3454/?window=wshut" })
    app.desk.storage.set("dezzi.desk.tabs.v1:wload", JSON.stringify({ tabs: [tabOn("c", STUDIO)], active: "c", savedAt: 1 }))
    const load = await app.open({ url: "http://localhost:3454/?window=wload" })
    await sleep(1100)
    for (const w of [shut, load]) {
      w.win.dispatchEvent(new w.win.Event("pagehide"))
      w.close()
    }
    // The reload: the same window, back within the wait.
    const back = await app.open({ url: "http://localhost:3454/?window=wload" })
    await sleep(2300)
    assert.ok(app.desk.windows.wshut?.gone, "a window closed on its own stayed saved")
    assert.equal(app.desk.storage.has("dezzi.desk.tabs.v1:wshut"), false)
    assert.ok(!app.desk.windows.wload?.gone, "a window that reloaded was forgotten")
    assert.deepEqual(back.labels(), ["studio"])
    assert.deepEqual(main.labels(), ["shop"])
  } finally {
    app.closeAll()
  }
})

await check("a page from Open in Mac app opens once: in the window showing its editor, or else the window used last", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP)], active: "a" }, focused: false })
    const b = await app.open({ url: "http://localhost:3454/?window=wlast", focused: true })
    await sleep(1100)
    for (const w of [a, b]) w.hand("http://localhost:4102/guide")
    assert.deepEqual(a.labels(), ["shop"])
    assert.ok(b.labels().includes("docs"))
    for (const w of [a, b]) w.hand("http://localhost:4101/cart")
    assert.ok(a.frames().includes("http://localhost:4101/cart"))
    assert.ok(!b.labels().includes("shop"))
  } finally {
    app.closeAll()
  }
})

await check("a window asked for an editor another window shows leaves its tabs alone and has that window show it", async () => {
  const app = fakeApp()
  try {
    const a = await app.open({ tabs: { tabs: [{ id: "h1", kind: "home" }], active: "h1" } })
    app.desk.storage.set("dezzi.desk.tabs.v1:wdocs", JSON.stringify({ tabs: [tabOn("h2", { name: "x", url: "http://localhost:4199", pid: 9 }), tabOn("b", DOCS)], active: "h2" }))
    const c = await app.open({ url: "http://localhost:3454/?window=wdocs", focused: false })
    await sleep(1100)
    a.win.dispatchEvent(
      new a.win.MessageEvent("message", {
        data: { type: "dezzi-desk:go", url: "http://localhost:4102/guide" },
        origin: "http://localhost:3455",
        source: a.doc.querySelector('iframe[data-id="h1"]').contentWindow,
      })
    )
    await until(() => c.selected() === "docs").catch(() => {})
    assert.deepEqual(a.labels(), ["New"])
    assert.equal(c.selected(), "docs")
    // When Home sends an explicit prototype path (navigate: true), the other window navigates its tab too.
    a.win.dispatchEvent(
      new a.win.MessageEvent("message", {
        data: { type: "dezzi-desk:go", url: "http://localhost:4102/redesign/t4/", navigate: true },
        origin: "http://localhost:3455",
        source: a.doc.querySelector('iframe[data-id="h1"]').contentWindow,
      })
    )
    await until(() => c.doc.querySelector('iframe[data-id="b"]')?.src === "http://localhost:4102/redesign/t4/").catch(() => {})
    assert.equal(c.doc.querySelector('iframe[data-id="b"]')?.src, "http://localhost:4102/redesign/t4/")
  } finally {
    app.closeAll()
  }
})

await check("an accent picked in one window reaches the other windows and their frames, and no window sends it back", async () => {
  const app = fakeApp({ lists: [[SHOP, DOCS]] })
  try {
    const a = await app.open({ tabs: { tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP)], active: "h1" } })
    app.desk.storage.set("dezzi.desk.tabs.v1:wother", JSON.stringify({ tabs: [{ id: "h2", kind: "home" }, tabOn("b", DOCS)], active: "h2" }))
    const b = await app.open({ url: "http://localhost:3454/?window=wother", at: { x: 1100, y: 0 } })
    await sleep(300)
    const frameIn = (w, id) => w.doc.querySelector(`iframe[data-id="${id}"]`)
    const aHome = accentHeard(frameIn(a, "h1")), aEditor = accentHeard(frameIn(a, "a"))
    const bHome = accentHeard(frameIn(b, "h2")), bEditor = accentHeard(frameIn(b, "b"))
    const bCursor = cursorHeard(frameIn(b, "b"))
    // What b says on the channel about the accent or cursor: nothing, it only listens.
    const echoed = []
    const send = b.win.BroadcastChannel.prototype.postMessage
    b.win.BroadcastChannel.prototype.postMessage = function (data) {
      if (data && (data.t === "accent" || data.t === "cursor")) echoed.push(data)
      return send.call(this, data)
    }
    a.win.dispatchEvent(new a.win.MessageEvent("message", { data: { type: "dezzi-desk:accent", accent: "teal" }, origin: "http://localhost:4101", source: frameIn(a, "a").contentWindow }))
    assert.equal(a.doc.documentElement.getAttribute("data-de-accent"), "teal")
    await until(() => b.doc.documentElement.getAttribute("data-de-accent") === "teal")
    await sleep(50)
    assert.deepEqual(aHome, [["teal", "http://localhost:3455"]])
    assert.deepEqual(aEditor, [])
    assert.deepEqual(bHome, [["teal", "http://localhost:3455"]])
    assert.deepEqual(bEditor, [["teal", "http://localhost:4102"]])
    a.win.dispatchEvent(new a.win.MessageEvent("message", { data: { type: "dezzi-desk:cursor", avatar: false }, origin: "http://localhost:4101", source: frameIn(a, "a").contentWindow }))
    await until(() => bCursor.length === 1)
    assert.deepEqual(bCursor, [[false, "http://localhost:4102"]])

    // Theme switched in window a reaches window b and its frames without echoing back.
    const bTheme = []
    const origPost = frameIn(b, "b").contentWindow.postMessage.bind(frameIn(b, "b").contentWindow)
    frameIn(b, "b").contentWindow.postMessage = (message, origin) => {
      if (message && message.type === "dezzi-desk:theme") bTheme.push([JSON.parse(JSON.stringify(message)), origin])
      return origPost(message, origin)
    }
    const prevSend = b.win.BroadcastChannel.prototype.postMessage
    b.win.BroadcastChannel.prototype.postMessage = function (data) {
      if (data && data.t === "theme") echoed.push(data)
      return prevSend.call(this, data)
    }
    a.win.dispatchEvent(new a.win.MessageEvent("message", { data: { type: "dezzi-desk:theme", theme: "dark" }, origin: "http://localhost:4101", source: frameIn(a, "a").contentWindow }))
    assert.equal(a.doc.documentElement.getAttribute("data-de-theme"), "dark")
    await until(() => b.doc.documentElement.getAttribute("data-de-theme") === "dark")
    await until(() => bTheme.length === 1)
    assert.deepEqual(bTheme, [[{ type: "dezzi-desk:theme", theme: "dark", explicit: true }, "http://localhost:4102"]])
    assert.deepEqual(echoed, [], "the other window sent the accent, cursor or theme back")
  } finally {
    app.closeAll()
  }
})

console.log("archiving an app")

/*
 * Phil asked for "an ambient harness for chores: rename the prototype, archive
 * the prototype". Archive is in the tab's menu, where his hand is: it asks the
 * start screen through the desk, and every tab of the app goes. A tab of an
 * archived app is never revived: its sheet offers Restore. Rename is in Home's
 * row menu too, and lands in the same store as a tab's rename.
 */
const prototypesPath = () => path.join(tempHome, ".local", "state", "dezzi", "prototypes.json")
function writePrototypes(records) {
  fs.mkdirSync(path.dirname(prototypesPath()), { recursive: true })
  fs.writeFileSync(prototypesPath(), JSON.stringify({ version: 1, prototypes: records }))
}
function writeDeskTabs(dir, tabs) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "desk-tabs.json"), JSON.stringify({ windows: { main: { tabs, active: tabs[0].id, savedAt: 1 } } }))
}

await check("archive and restore from the desk reach the start screen under its key, and answer every spelling the tabs hold", async () => {
  // Under the temp folder, which macOS reaches through a symlink (/var -> /private/var).
  const folder = fs.mkdtempSync(path.join(tempHome, "proto-"))
  const real = fs.realpathSync(folder)
  assert.notEqual(real, folder, "the temp folder is not a symlinked spelling on this Mac")
  const rigState = path.join(tempHome, "rig-state")
  writeDeskTabs(rigState, [{ id: "a", kind: "editor", url: "http://localhost:4101", app: `${folder}|5173` }])
  const rig = await editorStartRig({
    other: (pathname, body) => {
      if (pathname === "/api/prototypes/archive") {
        return body.key === `${real}|5173`
          ? [200, { ok: true, key: body.key, name: "proto", stopped: true, editor: { url: "http://127.0.0.1:5173/cart", projectRoot: real } }]
          : [404, { error: "That app is not on the list any more. Reload this page to see the list again." }]
      }
      if (pathname === "/api/prototypes/restore") return [200, { ok: true, key: body.key, name: "proto", started: { ok: true, id: "4" } }]
      return undefined
    },
  })
  try {
    const post = (pathname, body, headers = {}) => request(rig.desk.port, { method: "POST", pathname, headers, body: JSON.stringify(body) })
    const archived = await post("/api/apps/archive", { key: `${folder}|5173` })
    assert.equal(archived.status, 200)
    assert.equal(archived.json.stopped, true)
    assert.deepEqual(archived.json.apps, [`${real}|5173`, `${folder}|5173`])
    const restored = await post("/api/apps/restore", { key: `${folder}|5173`, reopen: { url: "http://127.0.0.1:5173/cart", projectRoot: real, more: 1 } })
    assert.equal(restored.status, 200)
    assert.deepEqual(restored.json.started, { ok: true, id: "4" })
    const sent = rig.calls.filter((c) => c.path.startsWith("/api/prototypes/")).map((c) => [c.path, c.body])
    assert.deepEqual(sent, [
      ["/api/prototypes/archive", { key: `${real}|5173` }],
      ["/api/prototypes/restore", { key: `${real}|5173`, reopen: { url: "http://127.0.0.1:5173/cart", projectRoot: real } }],
    ])
    const unknown = await post("/api/apps/archive", { key: "/p/gone|5173" })
    assert.equal(unknown.status, 404)
    assert.deepEqual(unknown.json, { error: "The start screen has no record of this app." })
    assert.equal((await post("/api/apps/archive", { key: "shop" })).status, 400)
    for (const route of ["/api/apps/archive", "/api/apps/restore"]) {
      assert.equal((await post(route, { key: `${folder}|5173` }, { origin: "http://127.0.0.1:3466" })).status, 403, `${route} took an editor's ask`)
    }
    assert.equal((await request(rig.desk.port, { pathname: "/api/apps/archive" })).status, 405)
  } finally {
    await rig.close()
    fs.rmSync(path.join(rigState, "desk-tabs.json"), { force: true })
  }
})

/*
 * Round 6 review S1: the desk asked the start screen to archive with the
 * editor-start wait (3 s), and the archive could take longer behind a scan:
 * the desk said "Home is not answering", the tab said "Could not archive",
 * and Home listed the app as archived. The archive has its own, longer wait,
 * and a wait that runs out says "unknown", never "failed".
 */
await check("an archive Home answers slowly still reaches the tab, and one it never answers in time is unknown, not failed", async () => {
  const folder = fs.mkdtempSync(path.join(tempHome, "proto-"))
  const real = fs.realpathSync(folder)
  const archiveAnswer = (pathname, body) =>
    pathname === "/api/prototypes/archive" ? [200, { ok: true, key: body.key, name: "proto", stopped: false, editor: null, running: null }] : undefined
  // Slower than the editor-start wait (150 ms in this rig), inside the archive's.
  const slow = await editorStartRig({ other: archiveAnswer, delay: (pathname) => (pathname === "/api/prototypes/archive" ? 400 : 0) })
  try {
    const answer = await request(slow.desk.port, { method: "POST", pathname: "/api/apps/archive", body: JSON.stringify({ key: `${real}|5173` }) })
    assert.equal(answer.status, 200, `a slow archive was answered ${answer.status}: ${JSON.stringify(answer.json)}`)
    assert.equal(answer.json.ok, true)
  } finally {
    await slow.close()
  }
  const hung = await editorStartRig({ other: archiveAnswer, delay: (pathname) => (pathname === "/api/prototypes/archive" ? 400 : 0), deskOptions: { archiveTimeoutMs: 100 } })
  try {
    const answer = await request(hung.desk.port, { method: "POST", pathname: "/api/apps/archive", body: JSON.stringify({ key: `${real}|5173` }) })
    assert.equal(answer.status, 504)
    assert.deepEqual(answer.json, { error: "The start screen did not answer in time.", unknown: true })
  } finally {
    await hung.close()
  }
  // Round 6 re-review N5: a start screen that refused or broke the
  // connection never took the ask, so it is "not answering yet", not an
  // archive that may have happened.
  const gone = await editorStartRig({ other: archiveAnswer, drop: (pathname) => pathname === "/api/prototypes/archive" })
  try {
    const answer = await request(gone.desk.port, { method: "POST", pathname: "/api/apps/archive", body: JSON.stringify({ key: `${real}|5173` }) })
    assert.equal(answer.status, 503, `a broken connection was answered ${answer.status}: ${JSON.stringify(answer.json)}`)
    assert.deepEqual(answer.json, { error: "The start screen is not answering yet. Try again in a moment." })
  } finally {
    await gone.close()
  }
})

await check("the desk lists archived apps from the record, under the spellings its tabs hold, and says Home is not answering", async () => {
  const folder = fs.mkdtempSync(path.join(tempHome, "proto-"))
  const real = fs.realpathSync(folder)
  writePrototypes({
    [`${real}|5173`]: { projectRoot: real, appPort: 5173, lastUsedAt: 1, archivedAt: 2 },
    "/p/live|3000": { projectRoot: "/p/live", appPort: 3000, lastUsedAt: 1, archivedAt: null },
  })
  const loneState = path.join(tempHome, "archive-state")
  writeDeskTabs(loneState, [
    { id: "a", kind: "editor", url: "http://localhost:4101", app: `${folder}|5173` },
    { id: "b", kind: "editor", url: "http://localhost:4102", app: "/p/live|3000" },
  ])
  const lone = await createDeskServer({
    port: 0,
    supervise: false,
    startScreenPort: await freePort(),
    repoRoot: fs.mkdtempSync(path.join(tempHome, "no-checkout-")),
    logDir: path.join(tempHome, "logs"),
    stateDir: loneState,
    log: () => {},
  })
  try {
    const list = await request(lone.port, { pathname: "/api/apps" })
    assert.deepEqual(list.json, { archived: [`${real}|5173`, `${folder}|5173`], spellings: { [`${real}|5173`]: [`${folder}|5173`] } })
    const down = await request(lone.port, { method: "POST", pathname: "/api/apps/archive", body: JSON.stringify({ key: "/p/live|3000" }) })
    assert.equal(down.status, 503)
    assert.deepEqual(down.json, { error: "The start screen is not answering yet. Try again in a moment." })
  } finally {
    await lone.close()
    fs.rmSync(prototypesPath(), { force: true })
  }
})

/** The desk's archive and restore routes, as a page's fetch sees them; `asks` records each. */
function archiveRoutes({ archive = () => [200, { ok: true, stopped: false, editor: null, apps: [SHOP_APP] }], restore = () => [200, { ok: true, started: null, apps: [SHOP_APP] }], archived = () => undefined } = {}) {
  const asks = []
  const route = (href, init) => {
    const u = new URL(href, "http://localhost:3454")
    if (u.pathname === "/api/apps" && !init?.method) {
      const list = archived()
      return list === undefined ? undefined : { ok: true, status: 200, json: async () => ({ archived: list }) }
    }
    if (u.pathname !== "/api/apps/archive" && u.pathname !== "/api/apps/restore") return undefined
    const body = JSON.parse(init.body)
    asks.push([u.pathname, body])
    const [status, json] = (u.pathname.endsWith("archive") ? archive : restore)(body)
    return { ok: status < 400, status, json: async () => json }
  }
  return { asks, route }
}

await check("Archive app in a tab's menu closes every tab of the app in every window, and Undo puts it back where it was", async () => {
  const archive = archiveRoutes()
  const app = fakeApp({ lists: [[SHOP, DOCS]], routes: archive.route })
  try {
    app.desk.names[SHOP_APP] = "Checkout"
    const a = await app.open({ tabs: { tabs: [tabOn("a", SHOP, { app: SHOP_APP, src: "http://localhost:4101/#/cart" }), tabOn("b", DOCS), { id: "h1", kind: "home" }], active: "a" } })
    // Another window whose only tab is the same app, on an editor that stopped.
    app.desk.storage.set("dezzi.desk.tabs.v1:wother", JSON.stringify({ tabs: [{ id: "s", kind: "editor", url: "http://localhost:4199", name: "shop", key: "http://localhost:4199#9", app: SHOP_APP }], active: "s" }))
    const b = await app.open({ url: "http://localhost:3454/?window=wother", at: { x: 1100, y: 0 } })
    await sleep(1100)
    const menu = (label) => {
      a.tab(label).dispatchEvent(new a.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
      return [...a.doc.querySelectorAll("#menu button")]
    }
    // Home in this window lists the app too, and refreshed only after its own
    // archive: it hears each archive and Undo done here.
    const homeHeard = []
    a.doc.querySelector('iframe[data-id="h1"]').contentWindow.postMessage = (message, origin) => homeHeard.push([JSON.parse(JSON.stringify(message)), origin])
    const appsTold = () => homeHeard.filter(([message]) => message.type === "dezzi-desk:apps")
    const docs = menu("docs")
    assert.deepEqual(docs.slice(0, 3).map((i) => [i.textContent, i.disabled]), [["Copy address", true], ["Rename app…", false], ["Archive app", true]], "an app the desk cannot name has nothing to archive")
    const items = menu("Checkout")
    assert.deepEqual(items.slice(0, 5).map((i) => i.textContent), ["Copy address", "Rename app…", "Use folder name", "Archive app", "Move to new window"])
    items[3].click()
    await until(() => a.labels().length === 2)
    assert.deepEqual(archive.asks, [["/api/apps/archive", { key: SHOP_APP }]])
    assert.deepEqual(a.labels(), ["docs", "New"])
    assert.equal(appsTold().length, 1, "Home was not told of the archive")
    assert.match(appsTold()[0][1], /^http:\/\/(localhost|127\.0\.0\.1):\d+$/)
    await until(() => b.labels()[0] === "New")
    assert.deepEqual(b.labels(), ["New"], "the other window kept the archived app's tab")
    const toast = a.doc.getElementById("toast"), undo = a.doc.getElementById("toastAction")
    assert.equal(toast.hidden, false)
    assert.equal(a.doc.getElementById("toastText").textContent, "Archived Checkout.")
    assert.equal(undo.hidden, false)
    assert.equal(undo.textContent, "Undo")
    assert.equal(undo.getAttribute("aria-label"), "Undo archiving Checkout")
    // The pointer on it holds it past its six seconds.
    toast.dispatchEvent(new a.win.PointerEvent("pointerenter"))
    await sleep(6300)
    assert.equal(toast.hidden, false, "the toast went while the pointer was on it")
    toast.dispatchEvent(new a.win.PointerEvent("pointerleave"))
    undo.click()
    await until(() => a.labels().length === 3)
    assert.deepEqual(archive.asks[1], ["/api/apps/restore", { key: SHOP_APP }], "an editor the archive did not stop needs no reopen")
    assert.equal(appsTold().length, 2, "Home was not told of the Undo")
    assert.deepEqual(a.labels(), ["Checkout", "docs", "New"])
    assert.equal(a.selected(), "Checkout")
    assert.ok(a.frames().includes("http://localhost:4101/#/cart"), "the tab came back on another page")
    assert.equal(toast.hidden, true)
    // Escape dismisses the next one.
    menu("Checkout")[3].click()
    await until(() => !toast.hidden)
    a.win.dispatchEvent(new a.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    assert.equal(toast.hidden, true)
  } finally {
    app.closeAll()
  }
})

// Journey b, items 1 and 3. Archiving an app a terminal keeps up from its tab
// toasted only "Archived …", while Home's archived row says "Still running"
// at once; and the desk's toast drew over Home's, 35 px apart, when both
// showed. Now the toast says it in Home's words, and the newer toast in the
// window replaces the older one, whichever drew it.
await check("archiving from a tab an app a terminal keeps up says Still running, and the desk and Home show one toast between them", async () => {
  const archive = archiveRoutes({ archive: () => [200, { ok: true, stopped: false, editor: null, running: true, apps: [SHOP_APP] }] })
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS), { id: "h1", kind: "home" }, { id: "h2", kind: "home" }],
    active: "a",
    lists: [[SHOP, DOCS]],
    url: "http://localhost:3454/",
    routes: archive.route,
  })
  try {
    const heard = []
    d.frame("h1").contentWindow.postMessage = (message, origin) => heard.push([JSON.parse(JSON.stringify(message)), origin])
    d.doc.querySelector('.tab[data-id="a"]').dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    ;[...d.doc.querySelectorAll("#menu button")].find((i) => i.textContent === "Archive app").click()
    await until(() => d.labels().length === 3)
    const toast = d.doc.getElementById("toast")
    assert.equal(toast.hidden, false)
    // The subject is the dev server, so "still running" does not read as the
    // archive failing (round 6 review m4).
    assert.equal(d.doc.getElementById("toastText").textContent, "Archived shop. Its dev server still runs on localhost:5173.")
    assert.equal(d.doc.getElementById("toastAction").textContent, "Undo")
    // Only the Home tab in front hears of it (round 6 review S2): Home is
    // behind docs now, and a toast in a hidden frame is not in the window.
    const told = () => heard.filter(([message]) => message.type === "dezzi-desk:toast")
    assert.equal(told().length, 0, "a Home tab behind another tab was told of the desk's toast")
    // Home comes in front: it hears what the desk shows, and when it showed,
    // so it drops its own toast only for a newer one.
    d.doc.querySelector('.tab[data-id="h1"]').click()
    assert.equal(told().length, 1, "the Home tab that came in front was not told the desk shows a toast")
    const { shownAt, action } = told()[0][0]
    assert.ok(Number.isFinite(shownAt), "the desk's message does not say when its toast showed")
    assert.equal(action, true, "Home was not told the desk's toast carries an Undo")
    assert.match(told()[0][1], /^http:\/\/(localhost|127\.0\.0\.1):\d+$/)
    const homeSays = (data, id = "h1", origin = "http://localhost:3455") => d.say(id, { type: "dezzi-desk:toast", ...data }, origin)
    // Another window's page, an editor's, or a Home tab behind another tab
    // cannot take the desk's toast away.
    homeSays({ shownAt: shownAt + 50, action: true }, "b")
    homeSays({ shownAt: shownAt + 50, action: true }, "h1", "https://example.test")
    homeSays({ shownAt: shownAt + 50, action: true }, "h2")
    assert.equal(toast.hidden, false, "a frame other than the Home tab in front dismissed the desk's toast")
    // Home showed a newer toast with nothing to press: the desk's Undo keeps
    // its place, and the desk answers once so Home's waits (m4).
    homeSays({ shownAt: shownAt + 50, action: false })
    assert.equal(toast.hidden, false, "a newer toast with no action dropped the desk's Undo")
    assert.equal(told().filter(([message]) => message.reply === true).length, 1, "the desk did not answer for the toast it kept")
    // An older Home toast with an Undo, whose message crossed the desk's: the
    // newer, the desk's, stays (S2: both used to go).
    homeSays({ shownAt: shownAt - 50, action: true })
    assert.equal(toast.hidden, false, "an older Home toast dropped the desk's newer one")
    // A newer toast with an Undo of its own replaces it.
    homeSays({ shownAt: shownAt + 60, action: true })
    assert.equal(toast.hidden, true, "the desk's toast stayed under Home's newer one")
  } finally {
    d.close()
  }
  // An app the archive stopped, or one nothing keeps up, gets no such words.
  const quiet = archiveRoutes({ archive: () => [200, { ok: true, stopped: false, editor: null, running: false, apps: [SHOP_APP] }] })
  const e = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS)], active: "a", lists: [[SHOP, DOCS]], url: "http://localhost:3454/", routes: quiet.route })
  try {
    e.doc.querySelector('.tab[data-id="a"]').dispatchEvent(new e.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    ;[...e.doc.querySelectorAll("#menu button")].find((i) => i.textContent === "Archive app").click()
    await until(() => e.labels().length === 1)
    assert.equal(e.doc.getElementById("toastText").textContent, "Archived shop.")
  } finally {
    e.close()
  }
})

// Round 6 review m4: the one-toast rule dropped an Undo whenever any newer
// toast came, so Restore on Home within six seconds took the archive's Undo.
await check("a toast with an Undo keeps its place over a newer toast with nothing to press, which shows when the Undo goes", async () => {
  let calls = 0
  const archive = archiveRoutes({
    archive: () => (calls++ === 0 ? [200, { ok: true, stopped: false, editor: null, running: false, apps: [SHOP_APP] }] : [409, { error: "It is in use." }]),
  })
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS, { app: "/p/docs|5174" }), tabOn("c", STUDIO, { app: "/p/studio|5175" }), { id: "h1", kind: "home" }],
    active: "a",
    lists: [[SHOP, DOCS, STUDIO]],
    url: "http://localhost:3454/",
    routes: archive.route,
  })
  try {
    const heard = []
    d.frame("h1").contentWindow.postMessage = (message, origin) => heard.push(JSON.parse(JSON.stringify(message)))
    const archiveTab = (id) => {
      d.doc.querySelector(`.tab[data-id="${id}"]`).dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
      ;[...d.doc.querySelectorAll("#menu button")].find((i) => i.textContent === "Archive app").click()
    }
    archiveTab("a")
    await until(() => d.labels().length === 3)
    const text = () => d.doc.getElementById("toastText").textContent
    assert.equal(text(), "Archived shop.")
    // Home in front, so it hears the desk's toasts (only the front one does).
    d.doc.querySelector('.tab[data-id="h1"]').click()
    // A newer toast with nothing to press waits; the Undo stays.
    archiveTab("b")
    await until(() => calls === 2)
    await sleep(30)
    assert.equal(text(), "Archived shop.", "a newer toast with no action took the Undo's place")
    assert.equal(d.doc.getElementById("toastAction").hidden, false)
    // The Undo goes (Escape): the waiting toast shows, and Home hears "gone".
    d.doc.getElementById("toast").dispatchEvent(new d.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    assert.match(text(), /^Could not archive docs\./, "the toast that waited never showed")
    assert.ok(heard.some((message) => message.type === "dezzi-desk:toast" && message.gone === true), "Home was not told the Undo went")
    // While Home shows an Undo, the desk's plain toast waits for Home's "gone".
    d.doc.getElementById("toast").dispatchEvent(new d.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    d.say("h1", { type: "dezzi-desk:toast", shownAt: Date.now(), action: true }, "http://localhost:3455")
    archiveTab("c")
    await sleep(60)
    assert.equal(d.doc.getElementById("toast").hidden, true, "the desk drew a toast over Home's Undo")
    d.say("h1", { type: "dezzi-desk:toast", gone: true }, "http://localhost:3455")
    assert.equal(d.doc.getElementById("toast").hidden, false, "the desk's toast did not show when Home's Undo went")
  } finally {
    d.close()
  }
})

// Round 6 re-review N1: the hold for Home's Undo was set on every message
// with an action, before the desk knew whose toast stayed, and only Home's
// "gone" cleared it. A newer desk Undo, or an older Home Undo whose message
// crossed the desk's, left it set, and every plain desk toast after it waited
// up to 60 s and was then lost.
await check("a hold for Home's Undo never outlives it: plain desk toasts show after a newer desk Undo or crossing Undos", async () => {
  let calls = 0
  const archive = archiveRoutes({
    archive: () => (calls++ % 2 === 0 ? [200, { ok: true, stopped: false, editor: null, running: false, apps: [SHOP_APP] }] : [409, { error: "It is in use." }]),
  })
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS, { app: "/p/docs|5174" }), tabOn("c", STUDIO, { app: "/p/studio|5175" }), tabOn("e", "http://localhost:5176/", { app: "/p/extra|5176" })],
    active: "h1",
    lists: [[SHOP, DOCS, STUDIO, "http://localhost:5176/"]],
    url: "http://localhost:3454/",
    routes: archive.route,
  })
  try {
    const heard = []
    d.frame("h1").contentWindow.postMessage = (message) => heard.push(JSON.parse(JSON.stringify(message)))
    const archiveTab = (id) => {
      d.doc.querySelector(`.tab[data-id="${id}"]`).dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
      ;[...d.doc.querySelectorAll("#menu button")].find((i) => i.textContent === "Archive app").click()
    }
    const toastEl = d.doc.getElementById("toast")
    const text = () => d.doc.getElementById("toastText").textContent
    const escape = () => toastEl.dispatchEvent(new d.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    // 1. Home's Undo is up. The desk archives a background app from the
    // strip: its newer Undo takes the place, and Home's goes.
    d.say("h1", { type: "dezzi-desk:toast", shownAt: Date.now() - 1000, action: true }, "http://localhost:3455")
    archiveTab("a")
    await until(() => calls === 1 && !toastEl.hidden)
    assert.equal(text(), "Archived shop.")
    escape()
    // A plain desk toast now shows at once: Home's Undo is gone.
    archiveTab("b")
    await until(() => calls === 2)
    await sleep(30)
    assert.equal(toastEl.hidden, false, "a plain desk toast waited for Home's Undo that a newer desk Undo replaced")
    assert.match(text(), /^Could not archive docs\./)
    escape()
    // 2. Crossing Undos: the desk's shows, then Home's older one arrives. The
    // desk's stays, so nothing of Home's holds the place after it.
    // The desk's monotonic clock lags the wall clock, as one does after the
    // Mac slept; its stamp is the wall clock all frames share (re-review N7).
    Object.defineProperty(d.win.performance, "timeOrigin", { value: 1, configurable: true })
    d.win.performance.now = () => 1
    archiveTab("c")
    await until(() => calls === 3 && !toastEl.hidden)
    const stamp = heard.filter((m) => m.type === "dezzi-desk:toast" && m.action === true).at(-1).shownAt
    assert.ok(Math.abs(stamp - Date.now()) < 5000, "the desk's stamp is not the wall clock")
    d.say("h1", { type: "dezzi-desk:toast", shownAt: Date.now() - 500, action: true }, "http://localhost:3455")
    assert.equal(toastEl.hidden, false, "an older Home Undo dropped the desk's")
    escape()
    archiveTab("e")
    await until(() => calls === 4)
    await sleep(30)
    assert.equal(toastEl.hidden, false, "a plain desk toast waited after crossing Undos")
    assert.match(text(), /^Could not archive /)
  } finally {
    d.close()
  }
})

// Round 6 review S1: Home that took the archive and did not answer in time
// may have done it; the tab said "Could not archive" for an archive Home then
// listed. It says what it knows, and the next list settles the tab.
await check("an archive Home did not answer in time says so, not that it failed", async () => {
  const archive = archiveRoutes({ archive: () => [504, { error: "The start screen did not answer in time.", unknown: true }] })
  const d = await multiDesk({ tabs: [tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS)], active: "a", lists: [[SHOP, DOCS]], url: "http://localhost:3454/", routes: archive.route })
  try {
    d.doc.querySelector('.tab[data-id="a"]').dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    ;[...d.doc.querySelectorAll("#menu button")].find((i) => i.textContent === "Archive app").click()
    await until(() => !d.doc.getElementById("toast").hidden)
    assert.equal(d.doc.getElementById("toastText").textContent, "The start screen did not answer in time. Check the New tab to see whether shop is archived.")
    assert.deepEqual(d.labels(), ["shop", "docs"], "a tab closed on an archive nobody confirmed")
  } finally {
    d.close()
  }
})

await check("Undo of an archive that stopped the editor starts it again and follows it in the tab", async () => {
  const archive = archiveRoutes({
    archive: () => [200, { ok: true, stopped: true, editor: { url: "http://127.0.0.1:5173/#/cart", projectRoot: "/p/shop" }, apps: [SHOP_APP] }],
    restore: () => [200, { ok: true, started: { ok: true, id: "7", existing: false, url: null }, apps: [SHOP_APP] }],
  })
  const start = startRoute({ state: "starting", id: "7" })
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP, src: "http://localhost:4101/#/cart" }), tabOn("b", DOCS)],
    active: "a",
    lists: [[SHOP, DOCS], [DOCS]],
    url: "http://localhost:3454/",
    routes: (url, init) => archive.route(url, init) ?? start.route(url, init),
  })
  try {
    d.doc.querySelector('.tab[data-id="a"]').dispatchEvent(new d.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }))
    ;[...d.doc.querySelectorAll("#menu button")].find((i) => i.textContent === "Archive app").click()
    await until(() => d.labels().length === 1)
    await d.poll()
    d.doc.getElementById("toastAction").click()
    await until(() => d.labels().length === 2)
    assert.deepEqual(archive.asks[1], ["/api/apps/restore", { key: SHOP_APP, reopen: { url: "http://127.0.0.1:5173/#/cart", projectRoot: "/p/shop" } }])
    assert.deepEqual(d.labels(), ["shop", "docs"])
    assert.equal(d.selected(), "shop")
    await until(() => start.asks.length > 0)
    assert.deepEqual(start.asks[0], { app: SHOP_APP, id: "7" })
    assert.deepEqual(sheet(d), STARTING)
  } finally {
    d.close()
  }
})

// The review measured the sheet's Restore at 3.5:1 (white on #0c8ce9) and
// 4.2:1 on hover, a blue Home never used, and the desk's "Archived …" toast in
// a second paint beside Home's. Both now take Home's tokens; this resolves the
// page's own stylesheet, so a rule that drifts off them fails here.
await check("Restore and the toast wear Home's token paint, and their words clear 4.5:1 in both states", async () => {
  const { tokens } = await import("../../../dist/tokens.mjs")
  const { HOME_PAINT_FALLBACK, homePaint, shellPage, offlinePage } = await import("../shell-page.mjs")
  const { parseColor, ratio, over, themeBlock } = await import("../../../tools/contrast.mjs")
  assert.deepEqual(homePaint(tokens), HOME_PAINT_FALLBACK, "the page's stand-in values drifted from the tokens")
  assert.deepEqual(homePaint(null), HOME_PAINT_FALLBACK)

  const html = shellPage({ repoRoot: "/r" })
  const css = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "")
  const root = themeBlock(css, ":root")
  const rule = (selector) => {
    const at = css.indexOf(`${selector} {`)
    assert.notEqual(at, -1, `no ${selector} rule`)
    const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at))
    return (property) => {
      const found = [...body.matchAll(new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([^;]+)`, "g"))]
      return found.length ? found[found.length - 1][1].trim() : null
    }
  }
  const color = (value) => {
    const parsed = parseColor(value, root)
    assert.ok(parsed, `cannot resolve ${value}`)
    return parsed
  }
  const ground = color("#1a1a1a")

  const action = rule(".card .action"), actionHidden = rule(".card .action[hidden]"), actionHover = rule(".card .action:hover:not(:disabled)")
  assert.equal(actionHidden("display"), "none", "hidden boot action must override display: inline-flex")
  const ink = color(action("color"))
  const fill = color(action("background")), fillHover = color(actionHover("background"))
  assert.deepEqual(fill, color(tokens.color.accentSurfaceText), "Restore is not Home's accent surface")
  assert.deepEqual(fillHover, color(tokens.color.accentSurfaceTextHover))
  assert.ok(ratio(ink, fill) >= 4.5, `Restore at rest is ${ratio(ink, fill)}:1`)
  assert.ok(ratio(ink, fillHover) >= 4.5, `Restore on hover is ${ratio(ink, fillHover)}:1`)

  const toast = rule(".toast"), undo = rule(".toast-action"), undoHover = rule(".toast-action:hover")
  assert.equal(toast("border"), "0")
  assert.equal(toast("border-radius"), "var(--home-radius-menu)")
  assert.equal(root.get("--home-radius-menu"), tokens.radius["3xl"])
  assert.equal(toast("box-shadow"), "var(--home-shadow-popover)")
  assert.equal(root.get("--home-shadow-popover"), tokens.shadow.popover)
  assert.equal(toast("padding"), "12px 16px", "the 16/16/16 rhythm by ink needs 16px in, now that there is no border")
  assert.equal(root.get("--home-weight-value"), String(tokens.type.weightValue))
  assert.equal(undo("font-weight"), "var(--home-weight-value)")
  const card = over(color(toast("background")), ground), cardHover = over(color(undoHover("background")), card)
  const undoInk = color(undo("color"))
  assert.deepEqual(undoInk, color(tokens.color.accentText), "Undo is not Home's accent text")
  assert.ok(ratio(undoInk, card) >= 4.5, `Undo at rest is ${ratio(undoInk, card)}:1`)
  assert.ok(ratio(undoInk, cardHover) >= 4.5, `Undo on hover is ${ratio(undoInk, cardHover)}:1`)

  // The offline page's one button had the same blue.
  assert.doesNotMatch(offlinePage({ repoRoot: "/r" }), /#0c8ce9/i)
})

// Journey b, item 4: the desk was dark whatever the Mac was set to (its
// :root said color-scheme: dark and nothing else), so "light" painted the
// same as dark. It now follows the system: a light block swaps every role,
// Home's paints included, and each pair below is measured in both themes.
await check("the desk follows the Mac's light or dark appearance, and its words clear their ratios in both", async () => {
  const { tokens, themeDeclarations } = await import("../../../dist/tokens.mjs")
  const { DESK_LIGHT, HOME_LIGHT_FALLBACK, homeLight, shellPage, offlinePage } = await import("../shell-page.mjs")
  const { parseColor, ratio, over, themeBlock } = await import("../../../tools/contrast.mjs")
  assert.deepEqual(homeLight(themeDeclarations), HOME_LIGHT_FALLBACK, "the page's light stand-ins drifted from the tokens")
  assert.deepEqual(homeLight(null), HOME_LIGHT_FALLBACK)

  const html = shellPage({ repoRoot: "/r" })
  assert.match(html, /<meta name="color-scheme" content="light dark">/)
  assert.match(html, /<meta name="theme-color" content="#1a1a1a" media="\(prefers-color-scheme: dark\)">/)
  assert.match(html, new RegExp(`<meta name="theme-color" content="${DESK_LIGHT.ground}" media="\\(prefers-color-scheme: light\\)">`))
  const css = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "")
  const at = css.indexOf("@media (prefers-color-scheme: light)")
  assert.notEqual(at, -1, "the desk has no light theme")
  const dark = themeBlock(css, ":root")
  const light = new Map([...dark, ...themeBlock(css.slice(at), ":root")])
  assert.match(css.slice(at, css.indexOf("}", at)), /color-scheme: light;/)
  // The rules name roles, never a colour of one theme.
  const rules = css.slice(css.indexOf("}", css.indexOf("}", at) + 1) + 1)
  assert.doesNotMatch(rules, /rgba\(255,\s*255,\s*255|rgba\(0,\s*0,\s*0|#1a1a1a|#fff\b/, "a rule still paints a dark-only colour")

  for (const [name, theme] of [["dark", dark], ["light", light]]) {
    const c = (value) => {
      const parsed = parseColor(value, theme)
      assert.ok(parsed, `${name}: cannot resolve ${value}`)
      return parsed
    }
    const ground = c("var(--ground)"), tab = c("var(--tab)"), raised = c("var(--raised)"), page = c("var(--page)")
    const on = (ink, fill) => ratio(over(c(ink), fill), fill)
    const at45 = [["var(--ink)", ground], ["var(--ink-2)", ground], ["var(--ink)", tab], ["var(--ink)", raised], ["var(--ink-2)", raised], ["var(--ink)", page], ["var(--ink-2)", page]]
    for (const [ink, fill] of at45) assert.ok(on(ink, fill) >= 4.5, `${name}: ${ink} is ${on(ink, fill)}:1`)
    // A stopped or archived name is muted on purpose, at the dark theme's level.
    assert.ok(on("var(--ink-3)", ground) >= 3.5, `${name}: a muted tab name is ${on("var(--ink-3)", ground)}:1`)
    assert.ok(on("var(--accent)", ground) >= 3, `${name}: the focus ring is ${on("var(--accent)", ground)}:1`)
    for (const wash of ["var(--accent-wash)", "var(--accent-wash-2)"]) {
      const pill = over(c(wash), ground)
      assert.ok(on("var(--accent-ink)", pill) >= 4.5, `${name}: Update available is ${on("var(--accent-ink)", pill)}:1 on ${wash}`)
    }
    for (const wash of ["var(--wash)", "var(--wash-2)"]) {
      const pill = over(c(wash), ground)
      assert.ok(on("var(--ink-2)", pill) >= 4.5, `${name}: Update blocked is ${on("var(--ink-2)", pill)}:1 on ${wash}`)
    }
    for (const wash of ["var(--danger-wash)", "var(--danger-wash-2)"]) {
      const pill = over(c(wash), ground)
      assert.ok(on("var(--danger-ink)", pill) >= 4.5, `${name}: Update failed is ${on("var(--danger-ink)", pill)}:1 on ${wash}`)
    }
    // Home's paints: the toast's Undo, the sheet's Restore, and the update inspector.
    const card = over(c(tokens.color.bgRaised), page), cardHover = over(c(tokens.color.bgRaisedHover), card)
    assert.ok(on(tokens.color.accentText, card) >= 4.5, `${name}: Undo is ${on(tokens.color.accentText, card)}:1`)
    assert.ok(on(tokens.color.accentText, cardHover) >= 4.5, `${name}: Undo on hover is ${on(tokens.color.accentText, cardHover)}:1`)
    assert.ok(on("var(--ink)", card) >= 4.5, `${name}: the toast's words are ${on("var(--ink)", card)}:1`)
    assert.ok(on("var(--ink-2)", card) >= 4.5, `${name}: inspector secondary text is ${on("var(--ink-2)", card)}:1`)
    assert.ok(on("var(--danger-ink)", card) >= 4.5, `${name}: inspector alert text is ${on("var(--danger-ink)", card)}:1`)
    for (const fill of [tokens.color.accentSurfaceText, tokens.color.accentSurfaceTextHover]) {
      assert.ok(on(tokens.color.onAccent, c(fill)) >= 4.5, `${name}: Restore is ${on(tokens.color.onAccent, c(fill))}:1`)
    }
  }
  // The light theme is not the dark one again.
  assert.notDeepEqual(parseColor("var(--ground)", light), parseColor("var(--ground)", dark))
  assert.notDeepEqual(parseColor(tokens.color.bgRaised, light), parseColor(tokens.color.bgRaised, dark))

  const offline = offlinePage({ repoRoot: "/r" })
  assert.match(offline, /@media \(prefers-color-scheme: light\)\{:root\{--de-color-accent-surface-text: #3849da;/)
  assert.match(offline, /color-mix\(in srgb, #0c1014 14%, #3849da\)/)
})

await check("the desk renders in the stored accent with no flash, and the default renders as before", async () => {
  const { shellPage, deskAccent } = await import("../shell-page.mjs")
  const { ACCENT_COLORS, avatarToneDeclarations, accentHex } = await import("../../../dist/tokens.mjs")
  const base = shellPage({ repoRoot: "/r" })
  assert.equal(shellPage({ repoRoot: "/r", accent: "indigo" }), base)
  assert.equal(shellPage({ repoRoot: "/r", accent: "chartreuse" }), base, "an id the list does not know")
  assert.equal(deskAccent("constructor"), "indigo")
  assert.ok(base.includes(`<html lang="en" style="${avatarToneDeclarations(accentHex("indigo"))}">`), "the default has an attribute, or no tones")
  const red = shellPage({ repoRoot: "/r", accent: "red" })
  assert.ok(red.includes(`<html lang="en" data-de-accent="red" style="${avatarToneDeclarations(accentHex("red"))}">`))
  assert.match(red, /let accent = "red"/)
  // Nothing else differs: the stylesheet carries every accent either way.
  const rest = (html) => html.replace(/<html[^>]*>/, "").replace(/let accent = "[a-z]+"/, "")
  assert.equal(rest(red), rest(base))
  for (const { id } of ACCENT_COLORS) {
    const darkRules = base.split(`:root[data-de-accent="${id}"] {`).length - 1
    const explicitLightRules = base.split(`:root[data-de-theme="light"][data-de-accent="${id}"] {`).length - 1
    const mediaLightRules = base.split(`:root[data-de-accent="${id}"]:not([data-de-theme="dark"]) {`).length - 1
    assert.equal(darkRules, id === "indigo" ? 0 : 1, `${id}: a dark accent rule`)
    assert.equal(explicitLightRules, id === "indigo" ? 0 : 1, `${id}: an explicit light accent rule`)
    assert.equal(mediaLightRules, id === "indigo" ? 0 : 1, `${id}: a media light accent rule`)
  }
  // Desk registers its color properties for the shared 250ms reveal crossfade and suppresses competing descendant color transitions mid-switch.
  assert.match(base, /@property --ground \{ syntax: "<color>"; inherits: true;/)
  assert.match(base, /@property --tab \{ syntax: "<color>"; inherits: true;/)
  assert.match(base, /transition: --ground 250ms cubic-bezier\(0\.32, 0\.72, 0, 1\)/)
  assert.match(base, /:root\[data-de-theme-switching\] \*/)
  assert.match(base, /\*::-webkit-scrollbar, html::-webkit-scrollbar \{[^}]*background: transparent/)
  assert.match(base, /\*::-webkit-scrollbar-track, \*::-webkit-scrollbar-track-piece, \*::-webkit-scrollbar-corner/)
  assert.match(base, /\*::-webkit-scrollbar-thumb, html::-webkit-scrollbar-thumb \{ background-color: transparent/)
  assert.match(base, /\*:not\(html\):hover::-webkit-scrollbar-thumb/)
  assert.match(base, /\[data-scrolling\]::-webkit-scrollbar-thumb/)
  assert.match(shellPage({ repoRoot: "/r", theme: "dark" }), /<html lang="en" data-de-theme="dark"/)
  assert.match(shellPage({ repoRoot: "/r", theme: "light" }), /<html lang="en" data-de-theme="light"/)
  // A stylesheet without the token bundle paints as it always did.
  assert.equal(deskAccent("red", null), null)
})

await check("every accent keeps the desk's contrast floors in dark and light", async () => {
  const { tokens, ACCENT_COLORS, ACCENT_SETS, DEFAULT_ACCENT } = await import("../../../dist/tokens.mjs")
  const { shellPage } = await import("../shell-page.mjs")
  const { parseColor, ratio, over, themeBlock } = await import("../../../tools/contrast.mjs")
  const html = shellPage({ repoRoot: "/r" })
  const css = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "")
  const lightAt = css.indexOf("@media (prefers-color-scheme: light)")
  const accentLightAt = css.lastIndexOf("@media (prefers-color-scheme: light)")
  assert.ok(accentLightAt > lightAt, "the accents have no light rules")
  const dark0 = themeBlock(css, ":root")
  const light0 = new Map([...dark0, ...themeBlock(css.slice(lightAt), ":root")])
  for (const { id } of ACCENT_COLORS) {
    if (id === DEFAULT_ACCENT) continue
    const selector = `:root[data-de-accent="${id}"]`
    const dark = new Map([...dark0, ...themeBlock(css, selector)])
    const light = new Map([...light0, ...themeBlock(css.slice(accentLightAt), selector)])
    assert.equal(dark.get("--accent"), ACCENT_SETS[id].dark.ring, `${id}: the dark ring`)
    assert.equal(light.get("--accent"), ACCENT_SETS[id].light.ring, `${id}: the light ring`)
    for (const [name, theme] of [["dark", dark], ["light", light]]) {
      const c = (value) => {
        const parsed = parseColor(value, theme)
        assert.ok(parsed, `${id} ${name}: cannot resolve ${value}`)
        return parsed
      }
      const ground = c("var(--ground)"), page = c("var(--page)")
      const on = (ink, fill) => ratio(over(c(ink), fill), fill)
      assert.ok(on("var(--accent)", ground) >= 3, `${id} ${name}: the focus ring is ${on("var(--accent)", ground)}:1`)
      for (const wash of ["var(--accent-wash)", "var(--accent-wash-2)"]) {
        const pill = over(c(wash), ground)
        assert.ok(on("var(--accent-ink)", pill) >= 4.5, `${id} ${name}: Update available is ${on("var(--accent-ink)", pill)}:1 on ${wash}`)
      }
      for (const wash of ["var(--danger-wash)", "var(--danger-wash-2)"]) {
        const pill = over(c(wash), ground)
        assert.ok(on("var(--danger-ink)", pill) >= 4.5, `${id} ${name}: Update failed is ${on("var(--danger-ink)", pill)}:1 on ${wash}`)
      }
      const card = over(c(tokens.color.bgRaised), page), cardHover = over(c(tokens.color.bgRaisedHover), card)
      assert.ok(on("var(--ink)", card) >= 4.5, `${id} ${name}: inspector primary text is ${on("var(--ink)", card)}:1`)
      assert.ok(on("var(--ink-2)", card) >= 4.5, `${id} ${name}: inspector secondary text is ${on("var(--ink-2)", card)}:1`)
      assert.ok(on("var(--danger-ink)", card) >= 4.5, `${id} ${name}: inspector alert text is ${on("var(--danger-ink)", card)}:1`)
      assert.ok(on(tokens.color.accentText, card) >= 4.5, `${id} ${name}: Undo is ${on(tokens.color.accentText, card)}:1`)
      const hover = on(tokens.color.accentText, cardHover)
      assert.ok(hover >= 4.5, `${id} ${name}: Undo on hover is ${hover}:1`)
      for (const fill of [tokens.color.accentSurfaceText, tokens.color.accentSurfaceTextHover]) {
        assert.ok(on(tokens.color.onAccent, c(fill)) >= 4.5, `${id} ${name}: Restore is ${on(tokens.color.onAccent, c(fill))}:1`)
      }
      // Home's paints follow the accent: not indigo's.
      assert.notDeepEqual(c(tokens.color.accentSurfaceText), parseColor(tokens.color.accentSurfaceText, name === "dark" ? dark0 : light0), `${id} ${name}: Restore stayed indigo`)
    }
  }
})

await check("the offline page shows the avatar in oops above its title, in the stored accent, and is as before without the bundle", async () => {
  const { offlinePage } = await import("../shell-page.mjs")
  const { avatarToneDeclarations, accentHex } = await import("../../../dist/tokens.mjs")
  const plain = offlinePage({ repoRoot: "/r", avatarKit: null })
  assert.doesNotMatch(plain, /de-avatar/)
  assert.match(plain, /<div class="c"><h1>Can’t connect<\/h1>/)
  assert.match(plain, /^<!doctype html><html lang="en"><head>/)
  const page = offlinePage({ repoRoot: "/r" })
  const svg = /<svg[^>]*class="de-avatar"[^>]*>/.exec(page)?.[0]
  assert.ok(svg, "no avatar on the offline page")
  assert.match(svg, /data-form="point"/)
  assert.match(svg, /data-emotion="oops"/)
  assert.match(svg, /width="92"/)
  assert.ok(page.indexOf(svg) < page.indexOf("<h1>Can’t connect</h1>"), "the avatar is not above the title")
  // Live: its stylesheet is inlined; held: no script plays it back to idle.
  assert.match(page, /\.de-avatar\[data-emotion="oops"\]/)
  assert.doesNotMatch(page, /deAvatar/)
  // The light stand-ins the page had are still there.
  assert.match(page, /@media \(prefers-color-scheme: light\)\{:root\{--de-color-accent-surface-text: #3849da;/)
  const yellow = offlinePage({ repoRoot: "/r", accent: "yellow" })
  assert.ok(yellow.includes(`<html lang="en" data-de-accent="yellow" style="${avatarToneDeclarations(accentHex("yellow"))}">`))
  // The values are the token table's, read here so a re-derived accent set
  // does not need this case edited.
  const { ACCENT_SETS: sets } = await import("../../../dist/tokens.mjs")
  assert.ok(yellow.includes(`\n:root{--de-color-bg-active: ${sets.yellow.dark.ring};`), "the dark accent roles are not yellow's")
  assert.ok(yellow.includes(`--de-color-accent-surface-text: ${sets.yellow.dark.fill};`), "the dark fill is not yellow's")
  assert.ok(yellow.includes(`@media (prefers-color-scheme: light){:root{--de-color-bg-active: ${sets.yellow.light.ring};`), "the light accent roles are not yellow's")
  // electron-shell.mjs loads it as a data: URL.
  const url = (html) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`.length
  assert.ok(url(page) < 200_000, `the offline page's data: URL is ${url(page)} characters`)
})

await check("an archived app's stopped tab is never revived: its sheet offers Restore, which restores and starts it", async () => {
  let list = [SHOP_APP]
  const archive = archiveRoutes({
    archived: () => list,
    restore: () => {
      list = []
      return [200, { ok: true, started: { ok: true, id: "3", existing: false, url: null }, apps: [SHOP_APP] }]
    },
  })
  const start = startRoute({ state: "starting", id: "3" })
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP })],
    active: "h1",
    lists: [[]],
    url: "http://localhost:3454/",
    routes: (url, init) => archive.route(url, init) ?? start.route(url, init),
  })
  try {
    await d.poll()
    d.doc.querySelector('.tab[data-id="a"]').click()
    await d.poll()
    await d.poll()
    assert.deepEqual(start.asks, [], "an archived app was started by selecting its tab")
    assert.deepEqual(sheet(d), { shown: true, title: "shop is archived", text: "Restore puts it back on Home and starts its editor in this tab.", spinner: false, command: false })
    // Put away on purpose: nothing is wrong, so no "oops".
    assert.equal(d.doc.querySelector("#boot .de-avatar").getAttribute("data-emotion"), "idle")
    const restore = d.doc.getElementById("bootAction")
    assert.equal(restore.hidden, false)
    assert.equal(restore.textContent, "Restore")
    assert.equal(restore.getAttribute("aria-label"), "Restore shop")
    // Reload does not start it either.
    d.doc.getElementById("reload").click()
    await d.poll()
    assert.deepEqual(start.asks, [])
    restore.click()
    await until(() => start.asks.length > 0)
    assert.deepEqual(archive.asks, [["/api/apps/restore", { key: SHOP_APP, reopen: { url: "http://localhost:5173/", projectRoot: "/p/shop" } }]])
    assert.deepEqual(start.asks[0], { app: SHOP_APP, id: "3" })
    assert.deepEqual(sheet(d), STARTING)
    assert.equal(restore.hidden, true)
  } finally {
    d.close()
  }
})

/*
 * Roadmap O7: every stopped tab was struck through, an archived app's too. An
 * archived app was put away on purpose and is not broken, so its tab is muted
 * and never struck; the strike stays the mark of an app that stopped.
 */
await check("an archived tab is muted and not struck; a stopped one is struck", async () => {
  const DOCS_APP = "/p/docs|5174"
  const archive = archiveRoutes({ archived: () => [SHOP_APP] })
  const start = startRoute({ state: "not-running", address: "localhost:5174" })
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS, { app: DOCS_APP })],
    active: "h1",
    lists: [[]],
    url: "http://localhost:3454/",
    routes: (url, init) => archive.route(url, init) ?? start.route(url, init),
  })
  try {
    await d.poll()
    await d.poll()
    const classes = (id) => [...d.doc.querySelector(`.tab[data-id="${id}"]`).classList].filter((c) => c === "dead" || c === "archived")
    assert.deepEqual(classes("a"), ["archived"], "the archived app's tab is drawn stopped")
    assert.deepEqual(classes("b"), ["dead"], "the stopped app's tab lost its strike")
    const css = [...d.doc.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((r) => r.selectorText)
    const archivedRules = css.filter((r) => r.selectorText.includes(".tab.archived"))
    assert.ok(archivedRules.some((r) => r.selectorText.includes(".label") && r.style.color === "var(--ink-3)"), "the archived label is not muted")
    assert.ok(archivedRules.every((r) => !r.style.textDecoration && !r.style.textDecorationLine), "the archived label is struck")
    const deadLabel = css.find((r) => r.selectorText === ".tab.dead .label")
    assert.match(deadLabel.style.textDecoration || deadLabel.style.textDecorationLine, /line-through/)
  } finally {
    d.close()
  }
})

await check("a tab whose app is archived from Home closes; one archived before the window opened stays", async () => {
  const DOCS_APP = "/p/docs|5174"
  let list = [DOCS_APP]
  const archive = archiveRoutes({ archived: () => list })
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS, { app: DOCS_APP })],
    active: "a",
    lists: [[SHOP, DOCS]],
    url: "http://localhost:3454/",
    routes: archive.route,
  })
  try {
    await d.poll()
    assert.deepEqual(d.labels(), ["shop", "docs"])
    list = [DOCS_APP, SHOP_APP]
    await d.poll()
    assert.deepEqual(d.labels(), ["docs"])
    assert.equal(d.selected(), "docs")
    await d.poll()
    assert.deepEqual(d.labels(), ["docs"])
  } finally {
    d.close()
  }
})

await check("Rename app… on Home renames the app as a tab's rename does, only from a Home tab on the start screen", async () => {
  const names = {}
  const puts = []
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP })],
    active: "h1",
    lists: [[SHOP]],
    url: "http://localhost:3454/",
    routes: (url, init) => {
      if (!url.includes("/api/names")) return undefined
      if (init?.method === "PUT") {
        const body = JSON.parse(init.body)
        puts.push(body)
        if (body.name) names[body.app] = body.name
        else delete names[body.app]
      }
      return { ok: true, status: 200, json: async () => ({ names: { ...names } }) }
    },
  })
  try {
    const rename = (body) => ({ type: "dezzi-desk:rename", ...body })
    const homeHeard = []
    d.frame("h1").contentWindow.postMessage = (message) => homeHeard.push(message.type)
    d.say("h1", rename({ app: SHOP_APP, name: "Checkout", folder: "shop" }), "http://localhost:3455")
    assert.deepEqual(d.labels(), ["New", "Checkout"])
    await until(() => puts.length === 1)
    assert.deepEqual(puts, [{ app: SHOP_APP, name: "Checkout" }])
    // Home reads names from the server, so it is told once the desk has the name.
    await until(() => homeHeard.includes("dezzi-desk:apps"))
    // Not from an editor's frame, nor from another origin in the Home tab.
    d.say("a", rename({ app: SHOP_APP, name: "Cart", folder: "shop" }), "http://localhost:4101")
    d.say("h1", rename({ app: SHOP_APP, name: "Cart", folder: "shop" }), "http://localhost:9999")
    await sleep(20)
    assert.deepEqual(d.labels(), ["New", "Checkout"])
    // An app with no tab here is named all the same, and its folder's name is no name.
    d.say("h1", rename({ app: "/p/other|3001", name: "Other", folder: "other" }), "http://localhost:3455")
    d.say("h1", rename({ app: SHOP_APP, name: "shop", folder: "shop" }), "http://localhost:3455")
    // Two renames at once: the second is sent after the next poll, as a tab's is.
    await d.poll()
    await until(() => puts.length === 3)
    assert.deepEqual(puts.slice(1), [{ app: "/p/other|3001", name: "Other" }, { app: SHOP_APP, name: "" }])
    assert.deepEqual(d.labels(), ["New", "shop"])
  } finally {
    d.close()
  }
})

await check("Home refreshes its running apps when the Mac window regains focus or when switching back to Home", async () => {
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP })],
    active: "h1",
    lists: [[SHOP]],
    url: "http://localhost:3454/",
  })
  try {
    const homeHeard = []
    d.frame("h1").contentWindow.postMessage = (message) => homeHeard.push(JSON.parse(JSON.stringify(message)))
    // Focus while an editor tab is in front does not nudge Home.
    d.doc.querySelector('.tab[data-id="a"]').click()
    d.win.dispatchEvent(new d.win.Event("focus"))
    assert.equal(homeHeard.filter((m) => m.type === "dezzi-desk:apps").length, 0)
    // Switching back to Home nudges it to refresh running apps.
    d.doc.querySelector('.tab[data-id="h1"]').click()
    assert.deepEqual(
      homeHeard.filter((m) => m.type === "dezzi-desk:apps"),
      [{ type: "dezzi-desk:apps", force: false }]
    )
    // Regaining window focus while Home is in front nudges it again.
    d.win.dispatchEvent(new d.win.Event("focus"))
    assert.equal(homeHeard.filter((m) => m.type === "dezzi-desk:apps").length, 2)
  } finally {
    d.close()
  }
})

await check("Home receives open editor tabs (dezzi-desk:tabs) on load and when tabs close", async () => {
  const d = await multiDesk({
    tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { app: SHOP_APP }), tabOn("b", DOCS, { app: "/p/docs|5174" })],
    active: "h1",
    lists: [[SHOP, DOCS]],
    url: "http://localhost:3454/",
  })
  try {
    const homeHeard = []
    d.frame("h1").contentWindow.postMessage = (message) => homeHeard.push(JSON.parse(JSON.stringify(message)))
    d.frame("h1").dispatchEvent(new d.win.Event("load"))
    const tabsMessages = () => homeHeard.filter((m) => m.type === "dezzi-desk:tabs")
    assert.equal(tabsMessages().length, 1)
    assert.deepEqual(tabsMessages()[0].editors, ["http://localhost:4101", "http://localhost:4102"])
    assert.ok(tabsMessages()[0].apps.includes(SHOP_APP))
    // Closing tab a updates Home's open-tab snapshot immediately.
    d.doc.querySelector('.tab[data-id="a"] .close').click()
    assert.equal(tabsMessages().length, 2)
    assert.deepEqual(tabsMessages()[1].editors, ["http://localhost:4102"])
    assert.equal(tabsMessages()[1].apps.includes(SHOP_APP), false)
  } finally {
    d.close()
  }
})

console.log("the launcher's view of the desk")


await check("shellPage scripts parse cleanly with new Function", () => {
  const html = shellPage({ repoRoot: path.resolve(MAC, "..", ".."), version: "dev" })
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  assert.ok(scripts.length >= 1, "expected at least one inline script in shellPage")
  for (const script of scripts) {
    assert.doesNotThrow(() => new Function(script), "shellPage inline script must parse cleanly")
  }
})

await check("desk relays POST /api/update/check and /api/update/apply, caches status, and speeds up polling while updating", async () => {
  let currentStatus = { state: "current", version: "0.1.0" }
  let updateReads = 0
  let checkCalls = 0
  let applyCalls = 0
  const screen = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json")
    if (req.url === "/api/status") return res.end(JSON.stringify({ ready: true, url: null, editing: null, stopped: null, editors: [] }))
    if (req.url === "/api/update") {
      updateReads += 1
      if (currentStatus.state === "updating" && updateReads > 3) {
        currentStatus = { ...currentStatus, step: "Building the editor", progress: { step: "Building the editor", index: 3, total: 4, percent: 85 } }
      }
      return res.end(JSON.stringify(currentStatus))
    }
    if (req.url === "/api/update/check" && req.method === "POST") {
      checkCalls += 1
      currentStatus = { state: "available", version: "0.1.0", behind: 2, changes: [{ commit: "b1c2d3e", subject: "Faster inspector" }] }
      return res.end(JSON.stringify(currentStatus))
    }
    if (req.url === "/api/update/apply" && req.method === "POST") {
      applyCalls += 1
      currentStatus = { state: "updating", step: "Starting", progress: { step: "Starting", index: 1, total: 4, percent: 5 } }
      res.statusCode = 202
      return res.end(JSON.stringify(currentStatus))
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: "not found" }))
  })
  await new Promise((resolve) => screen.listen(0, "127.0.0.1", resolve))
  const desk = await createDeskServer({ port: 0, startScreenPort: screen.address().port, logDir: path.join(tempHome, "logs"), log: () => {} })
  try {
    // Reject non-JSON content-type and non-desk origins.
    const badType = await request(desk.port, { method: "POST", pathname: "/api/update/check", headers: { "content-type": "text/plain" }, body: "{}" })
    assert.equal(badType.status, 415)
    const badOrigin = await request(desk.port, {
      method: "POST",
      pathname: "/api/update/apply",
      headers: { "content-type": "application/json", origin: "http://localhost:9999" },
      body: "{}",
    })
    assert.equal(badOrigin.status, 403)

    // Check relay returns 200 and updates cached snapshot immediately.
    const checked = await request(desk.port, { method: "POST", pathname: "/api/update/check", headers: { "content-type": "application/json" }, body: "{}" })
    assert.equal(checked.status, 200)
    assert.equal(checkCalls, 1)
    assert.equal(checked.json.state, "available")
    assert.equal(desk.supervisor.snapshot().update.state, "available")

    // Apply relay returns 202, caches updating status, and accelerates background poll to ~1s.
    const readsBeforeApply = updateReads
    const applied = await request(desk.port, { method: "POST", pathname: "/api/update/apply", headers: { "content-type": "application/json" }, body: "{}" })
    assert.equal(applied.status, 202)
    assert.equal(applyCalls, 1)
    assert.equal(applied.json.state, "updating")
    assert.equal(desk.supervisor.snapshot().update.state, "updating")
    await sleep(1300)
    assert.ok(updateReads > readsBeforeApply, "background supervisor should fast-poll /api/update while updating")
  } finally {
    await desk.close()
    await new Promise((resolve) => screen.close(resolve))
  }

  // Returns 503 when start screen is not running.
  const downDesk = await createDeskServer({ port: 0, supervise: false, logDir: path.join(tempHome, "logs"), log: () => {} })
  try {
    const res = await request(downDesk.port, { method: "POST", pathname: "/api/update/check", headers: { "content-type": "application/json" }, body: "{}" })
    assert.equal(res.status, 503)
    const resApply = await request(downDesk.port, { method: "POST", pathname: "/api/update/apply", headers: { "content-type": "application/json" }, body: "{}" })
    assert.equal(resApply.status, 503)
  } finally {
    await downDesk.close()
  }
})

await check("Auto-Update Inspector renders all states, opens without switching tabs, applies in one click, dismisses cleanly, and toasts after restart", async () => {
  let update = null
  const posted = []
  let nextCheckResponse = null
  let nextApplyResponse = null
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP)],
    active: "a",
    lists: [[SHOP]],
    url: "http://localhost:3454/",
    health: () => ({ startScreen: { update } }),
    routes: (url, init) => {
      if (url.includes("/api/update/check")) {
        posted.push({ url, method: init?.method })
        if (nextCheckResponse) {
          update = nextCheckResponse
          return { ok: true, status: 200, json: async () => nextCheckResponse }
        }
        return { ok: true, status: 200, json: async () => update }
      }
      if (url.includes("/api/update/apply")) {
        posted.push({ url, method: init?.method })
        const body = nextApplyResponse || { ...update, state: "updating", step: "Downloading", progress: { step: "Downloading", index: 2, total: 4, percent: 35 } }
        update = body
        return { ok: true, status: 202, json: async () => body }
      }
    },
  })
  try {
    const btn = d.doc.getElementById("update")
    const panel = d.doc.getElementById("updatePanel")
    const title = d.doc.getElementById("updatePanelTitle")
    const versionEl = d.doc.getElementById("updatePanelVersion")
    const kindEl = d.doc.getElementById("updatePanelKind")
    const progressWrap = d.doc.getElementById("updatePanelProgress")
    const progressBar = d.doc.getElementById("updateProgressBar")
    const progressFill = d.doc.getElementById("updateProgressFill")
    const progressStep = d.doc.getElementById("updateProgressStep")
    const changesEl = d.doc.getElementById("updatePanelChanges")
    const moreEl = d.doc.getElementById("updatePanelMore")
    const diffEl = d.doc.getElementById("updatePanelDiff")
    const alertEl = d.doc.getElementById("updatePanelAlert")
    const noteEl = d.doc.getElementById("updatePanelNote")
    const actionBtn = d.doc.getElementById("updatePanelAction")
    const checkNowBtn = d.doc.getElementById("updateCheckNow")

    // Hidden when update is null or state === "off".
    assert.equal(btn.hidden, true, "hidden before updater reports")
    update = { state: "off" }
    await d.poll()
    assert.equal(btn.hidden, true, "hidden when updater is off")

    // Current state shows quiet icon button with update glyph (and refresh glyph for checking spin).
    const html = shellPage({ repoRoot: path.resolve(MAC, "..", ".."), version: "dev" })
    assert.match(html, /\.update\.is-quiet\s*\{[^}]*margin-right:\s*12px;/, "quiet update button matches .tools 12px gap")
    assert.match(html, /\.update\.is-quiet\.is-checking\s+\.update-icon-spin\s+svg\s*\{\s*animation:\s*spin\b/, "checking spins the refresh glyph, not the up-arrow")
    assert.equal(panel.getAttribute("tabindex"), "-1", "update panel must accept programmatic focus when all buttons are disabled")

    update = { state: "current", kind: "git", version: "0.1.0", current: { short: "48a3722" }, checkedAt: new Date().toISOString() }
    await d.poll()
    assert.equal(btn.hidden, false)
    assert.equal(btn.classList.contains("is-quiet"), true)
    assert.equal(btn.getAttribute("aria-label"), "Updates — up to date")
    assert.ok(btn.innerHTML.includes(GLYPHS.update), "renders update symbol")
    assert.ok(btn.innerHTML.includes(GLYPHS.refresh), "carries refresh symbol for checking spin")
    btn.dispatchEvent(new d.win.MouseEvent("click", { bubbles: true, detail: 1 }))
    assert.equal(checkNowBtn.hidden, true, "inline Check now hides when the footer button already checks for updates")
    assert.equal(actionBtn.textContent, "Check for updates")
    btn.dispatchEvent(new d.win.MouseEvent("click", { bubbles: true, detail: 1 }))

    // Checking state spins quiet icon; keyboard open focuses the panel itself while every button is disabled.
    update = { ...update, state: "checking" }
    await d.poll()
    assert.equal(btn.classList.contains("is-checking"), true)
    assert.equal(btn.getAttribute("aria-label"), "Checking for updates")
    btn.focus()
    btn.dispatchEvent(new d.win.MouseEvent("click", { bubbles: true, detail: 0 }))
    assert.equal(panel.hidden, false)
    assert.equal(d.doc.activeElement, panel, "keyboard open while checking must focus #updatePanel when all buttons are disabled")
    btn.dispatchEvent(new d.win.MouseEvent("click", { bubbles: true, detail: 0 }))
    assert.equal(panel.hidden, true)
    assert.equal(d.doc.activeElement, btn, "closing via toggle must restore focus to #update")

    // Available state shows accent pill; clicking opens inspector WITHOUT leaving the shop tab.
    update = {
      state: "available",
      kind: "package",
      version: "0.1.0",
      current: { commit: "48a3722".padEnd(40, "0"), short: "48a3722" },
      latest: { commit: "a1b2c3d".padEnd(40, "1"), short: "a1b2c3d", subject: "Faster inspector" },
      behind: 4,
      changes: [
        { commit: "a1b2c3d", subject: "Faster inspector" },
        { commit: "9988776", subject: "Cleaner tab strip" },
      ],
      compareUrl: "https://github.com/phil8-li/dezzi/compare/48a3722...a1b2c3d",
      checkedAt: new Date(Date.now() - 12 * 60 * 1000).toISOString(),
      openEditors: 2,
    }
    await d.poll()
    assert.equal(btn.hidden, false)
    assert.equal(btn.classList.contains("is-pill"), true)
    assert.equal(btn.textContent, "Update available")

    // Pointer click opens without moving focus into the dialog; keyboard activation moves focus in.
    btn.focus()
    btn.dispatchEvent(new d.win.MouseEvent("click", { bubbles: true, detail: 1 }))
    assert.equal(panel.hidden, false)
    assert.equal(d.doc.activeElement, btn, "pointer click keeps focus on #update")
    btn.dispatchEvent(new d.win.MouseEvent("click", { bubbles: true, detail: 1 }))
    assert.equal(panel.hidden, true)

    btn.dispatchEvent(new d.win.MouseEvent("click", { bubbles: true, detail: 0 }))
    assert.equal(panel.hidden, false)
    assert.equal(btn.getAttribute("aria-expanded"), "true")
    assert.equal(d.doc.activeElement, checkNowBtn, "keyboard open focuses the first enabled control inside #updatePanel")
    assert.equal(d.selected(), "shop", "opening inspector must not switch away from the active editor tab")
    assert.deepEqual(d.labels(), ["shop"], "opening inspector must not open a Home tab")
    assert.equal(title.textContent, "Update available")
    assert.equal(versionEl.textContent, "v0.1.0 · 48a3722 → a1b2c3d")
    assert.equal(kindEl.textContent, "Mac download")
    assert.equal(changesEl.children.length, 2)
    assert.equal(moreEl.textContent, "and 2 more changes")
    assert.equal(diffEl.hidden, false)
    assert.equal(diffEl.href, "https://github.com/phil8-li/dezzi/compare/48a3722...a1b2c3d")
    assert.equal(noteEl.textContent, "Reopens 2 open editors after restart. Send unsent edits first.")
    assert.equal(actionBtn.textContent, "Update and restart")
    assert.equal(actionBtn.className, "update-primary")

    // One-button apply triggers POST /api/update/apply directly from inspector and shows live progress bar.
    actionBtn.click()
    await sleep(30)
    assert.ok(posted.some((p) => p.url.includes("/api/update/apply") && p.method === "POST"))
    assert.equal(btn.textContent, "Updating…")
    assert.equal(title.textContent, "Updating Dezzi")
    assert.equal(progressWrap.hidden, false)
    assert.equal(progressBar.getAttribute("aria-valuenow"), "35")
    assert.equal(progressFill.style.width, "35%")
    assert.equal(progressStep.textContent, "Downloading…")
    assert.equal(actionBtn.disabled, true)
    assert.equal(actionBtn.textContent, "Updating…")

    // Updated state shows Restarting… and 100% bar.
    update = { ...update, state: "updated", updatedTo: "a1b2c3d", progress: { step: "Restarting", index: 4, total: 4, percent: 100 } }
    await d.poll()
    assert.equal(btn.textContent, "Restarting…")
    assert.equal(title.textContent, "Restarting Dezzi")
    assert.equal(progressBar.getAttribute("aria-valuenow"), "100")
    assert.equal(progressFill.style.width, "100%")

    // If the restart comes back on the same commit (no VERSION reload), updated -> available + notApplied
    // must clear updateRestarting and show Update failed / Try again instead of sticking on Restarting….
    update = { ...update, state: "available", notApplied: { expected: "a1b2c3d", running: "48a3722" } }
    await d.poll()
    assert.equal(btn.classList.contains("is-danger"), true)
    assert.equal(btn.textContent, "Update failed")
    assert.equal(title.textContent, "Update failed")
    assert.match(alertEl.textContent, /Update a1b2c3d did not apply \(still on 48a3722\)/)
    assert.equal(actionBtn.textContent, "Try again")
    assert.equal(actionBtn.disabled, false)

    // Failed update shows danger pill, alert, and Try again.
    update = { ...update, notApplied: null, state: "error", failed: "update", error: "npm ci failed" }
    await d.poll()
    assert.equal(btn.classList.contains("is-danger"), true)
    assert.equal(btn.textContent, "Update failed")
    assert.equal(alertEl.hidden, false)
    assert.equal(alertEl.textContent, "npm ci failed")
    assert.equal(actionBtn.textContent, "Try again")
    assert.equal(actionBtn.disabled, false)

    // Blocked state shows muted pill, reason, and secondary Check for updates.
    update = { state: "blocked", kind: "git", reason: "Uncommitted changes in checkout." }
    await d.poll()
    assert.equal(btn.classList.contains("is-muted"), true)
    assert.equal(btn.textContent, "Update blocked")
    assert.equal(noteEl.textContent, "Uncommitted changes in checkout.")
    assert.equal(actionBtn.textContent, "Check for updates")
    assert.equal(actionBtn.className, "update-secondary")

    // notApplied shows danger pill, alert naming expected/running, and Try again.
    update = { state: "current", notApplied: { expected: "a1b2c3d", running: "48a3722" } }
    await d.poll()
    assert.equal(btn.classList.contains("is-danger"), true)
    assert.equal(btn.textContent, "Update failed")
    assert.match(alertEl.textContent, /Update a1b2c3d did not apply \(still on 48a3722\)/)
    assert.equal(actionBtn.textContent, "Try again")

    // Escape closes inspector and returns focus to #update.
    d.win.dispatchEvent(new d.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    assert.equal(panel.hidden, true)
    assert.equal(btn.getAttribute("aria-expanded"), "false")
    assert.equal(d.doc.activeElement, btn)

    // Global Electron menu hook opens panel and runs POST /api/update/check.
    nextCheckResponse = { state: "current", kind: "git", version: "0.1.0", current: { short: "a1b2c3d" }, checkedAt: new Date().toISOString() }
    const checksBefore = posted.filter((p) => p.url.includes("/api/update/check")).length
    d.win.__dezziUpdateInspector.open({ check: true })
    await sleep(30)
    assert.equal(panel.hidden, false)
    assert.equal(posted.filter((p) => p.url.includes("/api/update/check")).length, checksBefore + 1)

    // Check now button also triggers POST /api/update/check.
    checkNowBtn.click()
    await sleep(30)
    assert.equal(posted.filter((p) => p.url.includes("/api/update/check")).length, checksBefore + 2)

    // Outside click dismisses panel.
    d.doc.body.dispatchEvent(new d.win.Event("pointerdown", { bubbles: true }))
    assert.equal(panel.hidden, true)

    // Blur dismisses panel.
    btn.click()
    assert.equal(panel.hidden, false)
    d.win.dispatchEvent(new d.win.Event("blur"))
    assert.equal(panel.hidden, true)

    // Post-update confirmation toast shows once (persisted in localStorage across windows/relaunches) with View changes action.
    update = {
      state: "current",
      justUpdated: { from: "48a3722", to: "a1b2c3d", subject: "Faster inspector", compareUrl: "https://github.com/phil8-li/dezzi/compare/48a3722...a1b2c3d" },
    }
    await d.poll()
    assert.equal(d.doc.getElementById("toast").hidden, false)
    assert.equal(d.doc.getElementById("toastText").textContent, "Updated Dezzi to a1b2c3d.")
    assert.equal(d.doc.getElementById("toastAction").hidden, false)
    assert.equal(d.doc.getElementById("toastAction").textContent, "View changes")
    assert.equal(d.win.localStorage.getItem("dezzi:toasted-update"), "a1b2c3d")
    // Dismissing and polling again (even if sessionStorage is empty) must not replay the toast.
    d.doc.getElementById("toast").hidden = true
    d.win.sessionStorage.clear()
    await d.poll()
    assert.equal(d.doc.getElementById("toast").hidden, true, "one-shot update toast must stay deduplicated in localStorage")
  } finally {
    d.close()
  }
})

await check("the New tab uses balanced no-close inner padding and the grid_view glyph", async () => {
  const html = shellPage({ repoRoot: path.resolve(MAC, "..", ".."), version: "dev" })
  assert.match(html, /\.tab\.no-close\s*\{\s*padding-inline:\s*calc\(var\(--ext\)\s*\+\s*10px\)\s+calc\(var\(--ext\)\s*\+\s*10px\);/)
  assert.ok(html.includes(GLYPHS.grid_view), "the New tab does not draw the grid_view glyph")
  const d = await multiDesk({ tabs: [{ id: "h", kind: "home" }, tabOn("a", SHOP)], active: "h", lists: [[SHOP]] })
  try {
    const newTab = d.doc.querySelector('.tab[data-id="h"]')
    const appTab = d.doc.querySelector('.tab[data-id="a"]')
    assert.equal(newTab.querySelector(".label").textContent, "New")
    assert.equal(newTab.classList.contains("no-close"), true)
    assert.equal(newTab.querySelector(".close"), null)
    assert.equal(appTab.classList.contains("no-close"), false)
    assert.ok(appTab.querySelector(".close"))
  } finally {
    d.close()
  }
})

await check("editor tabs capture prototype favicons, reuse decoded images across polls, fall back cleanly on error, and probe /favicon.ico once when undeclared", async () => {
  const d = await multiDesk({
    tabs: [{ id: "h", kind: "home" }, tabOn("a", SHOP), tabOn("b", DOCS)],
    active: "a",
    lists: [[SHOP, DOCS]],
  })
  try {
    const iconOf = (id) => d.doc.querySelector(`.tab[data-id="${id}"] .glyph img.favicon`)
    const glyphOf = (id) => d.doc.querySelector(`.tab[data-id="${id}"] .glyph`)
    assert.equal(iconOf("h"), null)
    assert.equal(iconOf("a"), null)

    // Foreign origin and mismatched tab origin are ignored.
    d.say("a", { type: "dezzi-desk:icon", icon: "https://example.com/spoof.svg" }, "https://evil.test")
    d.say("a", { type: "dezzi-desk:icon", icon: "https://example.com/wrong-tab.svg" }, DOCS.url)
    d.say("a", { type: "dezzi-desk:icon", icon: "javascript:alert(1)" }, SHOP.url)
    assert.equal(iconOf("a"), null)

    // Tab a reports its prototype's SVG favicon: rendered as a 16x16 img, hidden behind fallback glyph until load.
    const adkIcon = "http://localhost:4101/images/logos/adk.svg"
    d.say("a", { type: "dezzi-desk:icon", icon: adkIcon }, SHOP.url)
    const imgA = iconOf("a")
    assert.ok(imgA, "tab favicon img not rendered")
    assert.equal(imgA.getAttribute("src"), adkIcon)
    assert.equal(imgA.getAttribute("alt"), "")
    assert.equal(imgA.width, 16)
    assert.equal(imgA.height, 16)
    assert.equal(imgA.draggable, false)
    assert.equal(glyphOf("a").classList.contains("has-icon"), false, "fallback glyph hidden before img loaded")
    imgA.dispatchEvent(new d.win.Event("load"))
    assert.equal(glyphOf("a").classList.contains("has-icon"), true, "loaded favicon did not reveal")

    // Saved to localStorage and desk copy under TAB_FIELDS.
    assert.equal(d.saved().tabs.find((t) => t.id === "a").icon, adkIcon)
    assert.equal(d.puts.at(-1).tabs.find((t) => t.id === "a").icon, adkIcon)

    // Subsequent poll rebuilds the strip while reusing the same decoded <img> element (no flicker or re-fetch).
    await d.poll()
    assert.equal(iconOf("a"), imgA, "render() recreated the <img> instead of reusing the decoded node")
    assert.equal(glyphOf("a").classList.contains("has-icon"), true)

    // Tab b reports no declared <link rel="icon"> -> probes /favicon.ico once, falls back on error and does not loop on polls.
    d.say("b", { type: "dezzi-desk:icon", icon: null }, DOCS.url)
    const fallbackImg = iconOf("b")
    assert.ok(fallbackImg)
    assert.equal(fallbackImg.getAttribute("src"), `${DOCS.url}/favicon.ico`)
    fallbackImg.dispatchEvent(new d.win.Event("error"))
    assert.equal(iconOf("b"), null)
    assert.equal(glyphOf("b").classList.contains("has-icon"), false)
    await d.poll()
    assert.equal(iconOf("b"), null, "broken /favicon.ico retried on poll")

    // Reloading tab b clears the broken cache so a fresh favicon can load.
    d.doc.querySelector('.tab[data-id="b"]').click()
    d.doc.getElementById("reload").click()
    d.say("b", { type: "dezzi-desk:icon", icon: null }, DOCS.url)
    assert.equal(iconOf("b")?.getAttribute("src"), `${DOCS.url}/favicon.ico`, "reload did not clear broken icon cache")
    iconOf("b").dispatchEvent(new d.win.Event("load"))
    assert.equal(glyphOf("b").classList.contains("has-icon"), true)

    // Switching tab a to a different editor origin clears the previous editor's favicon.
    d.say("a", { type: "dezzi-desk:showing", name: "studio", page: "/" }, STUDIO.url)
    assert.equal(iconOf("a"), null, "previous editor's favicon leaked onto the new editor")
    assert.equal(d.saved().tabs.find((t) => t.id === "a").icon, undefined)
  } finally {
    d.close()
  }
})

await check("background tabs adopt GET /api/editors probed favicons while a live frame's dezzi-desk:icon stays authoritative", async () => {
  const staticIcon = "https://www.gstatic.com/vertexaisearch/images/gmblue_favicon.svg"
  const liveIcon = "https://www.gstatic.com/vertexaisearch/images/gmblue_dev_favicon.svg"
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP), tabOn("b", DOCS)],
    active: "a",
    lists: [[{ ...SHOP, icon: staticIcon }, { ...DOCS, icon: `${DOCS.url}/brand.svg` }]],
  })
  try {
    // Both active and background tabs immediately get the probed static favicon.
    assert.equal(d.doc.querySelector('.tab[data-id="a"] .glyph img.favicon')?.getAttribute("src"), staticIcon)
    assert.equal(d.doc.querySelector('.tab[data-id="b"] .glyph img.favicon')?.getAttribute("src"), `${DOCS.url}/brand.svg`)
    // When tab a's live iframe reports its script-mutated icon, subsequent polls never overwrite it back.
    d.say("a", { type: "dezzi-desk:icon", icon: liveIcon }, SHOP.url)
    assert.equal(d.doc.querySelector('.tab[data-id="a"] .glyph img.favicon')?.getAttribute("src"), liveIcon)
    await d.poll()
    assert.equal(d.doc.querySelector('.tab[data-id="a"] .glyph img.favicon')?.getAttribute("src"), liveIcon)
    // When tab a's live iframe explicitly clears its icon (null), polls never resurrect the static probe.
    d.say("a", { type: "dezzi-desk:icon", icon: null }, SHOP.url)
    await d.poll()
    assert.equal(d.doc.querySelector('.tab[data-id="a"] .glyph img.favicon')?.getAttribute("src"), `${SHOP.url}/favicon.ico`)
  } finally {
    d.close()
  }
})

await check("a tab's favicon survives moving to another window and shows on the incoming drop slot", async () => {
  const icon = "https://www.gstatic.com/vertexaisearch/images/gmblue_dev_favicon.svg"
  const d = await multiDesk({
    tabs: [tabOn("a", SHOP, { icon })],
    active: "a",
    lists: [[SHOP]],
  })
  try {
    // Saved tab restores with its favicon immediately on load.
    assert.equal(d.doc.querySelector('.tab[data-id="a"] .glyph img.favicon')?.getAttribute("src"), icon)
  } finally {
    d.close()
  }

  const app = fakeApp()
  try {
    const left = await app.open({ tabs: { tabs: [{ id: "h1", kind: "home" }, tabOn("a", SHOP, { icon })], active: "a" }, at: { x: 0, y: 0 } })
    const right = await app.open({ url: "http://localhost:3454/?window=wright", at: { x: 1100, y: 0 } })
    await sleep(1100)
    // Right-click menu Move to window carries the favicon into the destination window.
    left.tab("shop").dispatchEvent(new left.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 20 }))
    const moveBtn = [...left.doc.querySelectorAll("#menu button")].find((btn) => /Move to window with/i.test(btn.textContent))
    assert.ok(moveBtn, "Move to window menu item missing")
    moveBtn.click()
    await until(() => right.doc.querySelector('.tab[data-id="a"] .glyph img.favicon'))
    assert.equal(right.doc.querySelector('.tab[data-id="a"] .glyph img.favicon').getAttribute("src"), icon)
  } finally {
    app.closeAll()
  }
})

await check("the window reloads once the desk runs another commit", async () => {
  let version = "a".repeat(40)
  const d = await multiDesk({ tabs: [{ id: "h", kind: "home" }], active: "h", lists: [[]], version, health: () => ({ version }) })
  try {
    await d.poll()
    assert.equal(d.navigations.length, 0, "the same commit is not a reason to reload")
    version = "b".repeat(40)
    await d.poll()
    assert.equal(d.navigations.length, 1, "an update restarted the desk: the page reloads to get the new one")
  } finally {
    d.close()
  }
})

await check("the label and the plist path have one definition", () => {
  assert.equal(LABEL, DESK_LABEL)
  assert.equal(plistPath("/Users/me"), deskPlistPath("/Users/me"))
})

await check("the launcher finds the desk by its plist and reads a non-default port out of it", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "desk-home-"))
  try {
    assert.equal(deskUrlFromHost({ home, platform: "darwin" }), null, "no plist, no desk")
    const agent = {
      nodePath: "/opt/homebrew/bin/node",
      serverPath: "/r/desktop/mac/desk-server.mjs",
      repoRoot: "/r",
      env: { HOME: home },
      logFile: "/r/desk.log",
    }
    fs.mkdirSync(path.dirname(deskPlistPath(home)), { recursive: true })
    fs.writeFileSync(deskPlistPath(home), buildPlist(agent))
    // On localhost: the desk page and the editors it frames are one site.
    assert.equal(deskUrlFromHost({ home, platform: "darwin" }), `http://localhost:${DEFAULT_DESK_PORT}`)
    fs.writeFileSync(deskPlistPath(home), buildPlist({ ...agent, port: 4999 }))
    assert.equal(deskUrlFromHost({ home, platform: "darwin" }), "http://localhost:4999")
    assert.equal(deskUrlFromHost({ home, platform: "linux" }), null, "only a Mac has the app")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

console.log("launch agent plist")

const plistInput = {
  nodePath: "/opt/homebrew/bin/node",
  serverPath: "/Users/me/dezzi/desktop/mac/desk-server.mjs",
  repoRoot: "/Users/me/dezzi",
  env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin", HOME: "/Users/me", LANG: "en_US.UTF-8" },
  logFile: "/Users/me/Library/Logs/Dezzi/desk.log",
}

await check("plist has the label, absolute program, env, logs and keep-alive policy", () => {
  const xml = buildPlist(plistInput)
  assert.equal(LABEL, "dev.dezzi.desk")
  assert.match(xml, /<key>Label<\/key>\s*<string>dev\.dezzi\.desk<\/string>/)
  assert.match(xml, /<key>ProgramArguments<\/key>\s*<array>\s*<string>\/opt\/homebrew\/bin\/node<\/string>\s*<string>\/Users\/me\/dezzi\/desktop\/mac\/desk-server\.mjs<\/string>\s*<\/array>/)
  assert.match(xml, /<key>WorkingDirectory<\/key>\s*<string>\/Users\/me\/dezzi<\/string>/)
  assert.match(xml, /<key>PATH<\/key>\s*<string>\/opt\/homebrew\/bin:\/usr\/bin:\/bin:\/usr\/sbin:\/sbin<\/string>/)
  const complete = buildPlist({
    ...plistInput,
    env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: "/Users/me", LANG: "en_US.UTF-8" },
  })
  assert.match(complete, /<key>PATH<\/key>\s*<string>\/opt\/homebrew\/bin:\/usr\/bin:\/bin:\/usr\/sbin:\/sbin<\/string>/)
  assert.equal(ensureSystemPath(undefined, { platform: "darwin" }), "/usr/bin:/bin:/usr/sbin:/sbin")
  assert.equal(ensureSystemPath("/opt/homebrew/bin:/usr/bin:/bin", { platform: "darwin" }), "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin")
  assert.equal(ensureSystemPath("C:\\Windows\\System32", { platform: "win32" }), "C:\\Windows\\System32")
  assert.match(xml, /<key>HOME<\/key>\s*<string>\/Users\/me<\/string>/)
  assert.match(xml, /<key>LANG<\/key>/)
  assert.match(xml, /<key>StandardOutPath<\/key>\s*<string>\/Users\/me\/Library\/Logs\/Dezzi\/desk\.log<\/string>/)
  assert.match(xml, /<key>StandardErrorPath<\/key>/)
  assert.match(xml, /<key>RunAtLoad<\/key>\s*<true\/>/)
  assert.match(xml, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/)
  assert.match(xml, /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/)
  assert.match(xml, /dev\.dezzi\.desk/)
})

await check("plist escapes XML and passes plutil -lint", () => {
  const xml = buildPlist({ ...plistInput, repoRoot: "/Users/me/R&D <x>" })
  assert.match(xml, /R&amp;D &lt;x&gt;/)
  const file = path.join(tempHome, "lint.plist")
  fs.writeFileSync(file, xml)
  const out = execFileSync("/usr/bin/plutil", ["-lint", file], { encoding: "utf8" })
  assert.match(out, /OK/)
})

await check("plist refuses relative paths", () => {
  assert.throws(() => buildPlist({ ...plistInput, nodePath: "node" }), /absolute/)
})

console.log("installer")

await check("install.mjs --dry-run prints the plan and writes nothing", () => {
  const dryHome = fs.mkdtempSync(path.join(os.tmpdir(), "desk-dry-"))
  const out = execFileSync(process.execPath, [path.join(MAC, "install.mjs"), "--dry-run"], {
    encoding: "utf8",
    env: { ...process.env, HOME: dryHome },
  })
  assert.match(out, /\[1\/5\] Preflight/)
  assert.match(out, /dev\.dezzi\.desk/)
  assert.match(out, /PWA\.install/)
  // Installed from localhost, and the app installed from 127.0.0.1 removed, so one app remains.
  assert.ok(out.includes('PWA.install {manifestId: "http://localhost:3454/", installUrlOrBundleUrl: "http://localhost:3454/"}'), out)
  assert.ok(out.includes('PWA.uninstall {manifestId: "http://127.0.0.1:3454/"}'), out)
  assert.ok(out.includes(`--args ${APP_FEATURES}`), "the app would open without the title-bar features")
  assert.match(out, /Dry run: nothing was written/)
  const written = fs.readdirSync(dryHome, { recursive: true })
  assert.deepEqual(written, [], `dry run wrote: ${written.join(", ")}`)
  fs.rmSync(dryHome, { recursive: true, force: true })
})

await check("install.mjs --uninstall --dry-run against an empty home says nothing to do", () => {
  const dryHome = fs.mkdtempSync(path.join(os.tmpdir(), "desk-dry-"))
  const out = execFileSync(process.execPath, [path.join(MAC, "install.mjs"), "--uninstall", "--dry-run"], {
    encoding: "utf8",
    env: { ...process.env, HOME: dryHome },
  })
  assert.match(out, /Nothing to uninstall/)
  fs.rmSync(dryHome, { recursive: true, force: true })
})

console.log("app profile")

const { quitProfileChrome } = await import("../chrome-pipe.mjs")
const { spawn } = await import("node:child_process")
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A stand-in for the app's Chrome: a live process whose command line names a profile. */
async function lockedProfile(namedDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desk-profile-"))
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", `--user-data-dir=${namedDir ?? dir}`], {
    stdio: "ignore",
  })
  fs.symlinkSync(`${os.hostname()}-${child.pid}`, path.join(dir, "SingletonLock"))
  await new Promise((resolve) => setTimeout(resolve, 300))
  return { dir, child }
}

await check("quitProfileChrome leaves a process alone when it names another profile", async () => {
  const { dir, child } = await lockedProfile("/somewhere/else")
  try {
    assert.equal(await quitProfileChrome(dir, 1000), false)
    assert.equal(alive(child.pid), true, "the unrelated process was signalled")
  } finally {
    child.kill("SIGKILL")
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await check("profileChromeCommand reads the command line of the profile's owner, and of nothing else", async () => {
  const own = await lockedProfile()
  const other = await lockedProfile("/somewhere/else")
  try {
    assert.ok(profileChromeCommand(own.dir)?.includes(`--user-data-dir=${own.dir}`), "the owner's command line")
    assert.equal(profileChromeCommand(other.dir), null, "a lock whose process names another profile")
    assert.equal(profileChromeCommand(path.join(own.dir, "none")), null, "no lock at all")
  } finally {
    own.child.kill("SIGKILL")
    other.child.kill("SIGKILL")
    fs.rmSync(own.dir, { recursive: true, force: true })
    fs.rmSync(other.dir, { recursive: true, force: true })
  }
})

await check("the stable Chrome is found by name in either Applications folder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "de-mac-apps-"))
  try {
    const apps = path.join(root, "Applications")
    const userApps = path.join(root, "home", "Applications")
    fs.mkdirSync(path.join(apps, "Acme Chrome Canary.app"), { recursive: true })
    fs.mkdirSync(path.join(apps, "Notes.app"))
    assert.equal(findMacChrome([apps, userApps]), "", "a Canary-only Mac was given a Chrome")
    fs.mkdirSync(path.join(userApps, "Acme Chrome.app"), { recursive: true })
    assert.equal(findMacChrome([apps, userApps]), path.join(userApps, "Acme Chrome.app", "Contents", "MacOS", "Acme Chrome"))
    fs.mkdirSync(path.join(apps, "Acme Chrome.app"))
    assert.equal(findMacChrome([apps, userApps]), path.join(apps, "Acme Chrome.app", "Contents", "MacOS", "Acme Chrome"), "/Applications comes first")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

await check("quitProfileChrome stops the process that owns this exact profile", async () => {
  const { dir, child } = await lockedProfile()
  try {
    assert.equal(await quitProfileChrome(dir, 3000), true)
    assert.equal(alive(child.pid), false)
  } finally {
    if (alive(child.pid)) child.kill("SIGKILL")
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// The window retitles itself "<editor> — Dezzi" when an editor tab is
// active, and the app reopens on its last tab, so --verify-window must accept both.
await check("--verify-window recognizes the desk window on Home and on an editor tab", () => {
  assert.equal(isDeskTitle("Dezzi"), true)
  assert.equal(isDeskTitle("storefront — Dezzi"), true)
  assert.equal(isDeskTitle("Dezzi docs"), false)
  assert.equal(isDeskTitle("New Tab"), false)
})

// macOS 15+ refuses a quarantined, unsigned .command until the user clicks Open
// Anyway in Privacy & Security, and managed Macs warn on `curl | bash`. The
// landing page installs from a git clone, which has neither problem; its
// commands are held by test/get-started-cases.mjs in
// phil8-li/dezzi-landing-page. The zip is for people without git.
await check("the Mac zip names Open Anyway, and sends no one to right-click or curl", () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
  const pkg = fs.readFileSync(path.join(repo, "desktop", "mac", "package.mjs"), "utf8")
  const readme = pkg.slice(pkg.indexOf("const README = `"), pkg.indexOf("`", pkg.indexOf("const README = `") + 16))
  assert.doesNotMatch(readme, /right-click|curl/i, "README.txt sends no one to right-click > Open or curl")
  assert.match(readme, /Open Anyway/, "README.txt names the Privacy & Security step for the zip")
  assert.doesNotMatch(pkg, /write\(`Uninstall/, "the zip's top folder has no uninstaller to double-click")
  assert.match(pkg, /cat "\$APP\/uninstall\.command" >"\$UNINSTALLER"/, "the installer writes the uninstaller as a new, unquarantined file")
})

process.env.HOME = realHome
fs.rmSync(tempHome, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
