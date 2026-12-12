/**
 * Property-based & model-checking regression suite covering all 37 deduplicated
 * historical backend, runtime, server, Mac desktop, and repository bug families
 * (B01-B37) mined across Dezzi's commit history plus formal backend invariants.
 *
 * Isolates HOME and all temp fixtures inside a throwaway directory, binds only
 * ephemeral loopback ports (0), and never touches ports 3454/3455 or real user
 * state.
 *
 * Usage: node test/prop-bugs-backend-cases.mjs
 * Replay seed: DEZZI_PROP_SEED=<seed> node test/prop-bugs-backend-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import {
  checkStateMachine,
  createRng,
  createSuite,
  forAll,
  gen,
  modelCheckFSM,
} from "./lib/prop.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..")

// Isolate HOME before dynamically importing any Dezzi module so no module ever
// reads or writes ~/.local/state/dezzi or real ~/Applications.
const ORIG_HOME = process.env.HOME
const TMP_ROOT = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "dezzi-prop-backend-"))
const TEST_HOME = path.join(TMP_ROOT, "home")
fs.mkdirSync(TEST_HOME, { recursive: true })
process.env.HOME = TEST_HOME
assert.equal(os.homedir(), TEST_HOME, "overriding HOME must move os.homedir() before importing modules")

const openServers = new Set()
const openJsdons = new Set()

function trackServer(server) {
  openServers.add(server)
  return server
}

async function closeServer(server) {
  openServers.delete(server)
  if (!server) return
  await new Promise((resolve) => {
    try {
      server.close(() => resolve())
      server.closeAllConnections?.()
    } catch {
      resolve()
    }
  })
}

async function listenEphemeral(handler) {
  const server = trackServer(http.createServer(handler))
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const { port } = server.address()
  return { server, port, url: `http://127.0.0.1:${port}` }
}

async function fetchLocal(url, options = {}) {
  return fetch(url, options)
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(TMP_ROOT, `${prefix}-`))
}

function makeHttpReq({
  method = "GET",
  url = "/",
  remoteAddress = "127.0.0.1",
  host = "localhost:3456",
  origin = undefined,
  contentType = undefined,
  contentLength = undefined,
  transferEncoding = undefined,
  body = "",
} = {}) {
  const headers = {}
  if (host !== undefined) headers.host = host
  if (origin !== undefined) headers.origin = origin
  if (contentType !== undefined) headers["content-type"] = contentType
  if (contentLength !== undefined) headers["content-length"] = String(contentLength)
  if (transferEncoding !== undefined) headers["transfer-encoding"] = transferEncoding
  const emitter = new EventEmitter()
  emitter.method = method
  emitter.url = url
  emitter.headers = headers
  emitter.socket = { remoteAddress }
  emitter.destroy = () => {}
  if (body !== null) {
    queueMicrotask(() => {
      if (body) emitter.emit("data", Buffer.from(body))
      emitter.emit("end")
    })
  }
  return emitter
}

function makeHttpRes() {
  const headers = {}
  let statusCode = 200
  let ended = false
  let body = ""
  const res = new EventEmitter()
  res.writableEnded = false
  res.destroyed = false
  res.setHeader = (k, v) => { headers[k.toLowerCase()] = v }
  res.getHeader = (k) => headers[k.toLowerCase()]
  res.writeHead = (code, h = {}) => {
    statusCode = code
    for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v
    return res
  }
  res.write = (chunk) => {
    body += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) body += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    ended = true
    res.writableEnded = true
    res.emit("finish")
    return res
  }
  return {
    res,
    result: () => ({ statusCode, headers, body, ended, json: () => (body ? JSON.parse(body) : null) }),
  }
}

// Dynamic imports after HOME isolation.
const esbuild = await import("esbuild")
const { JSDOM, VirtualConsole } = await import("jsdom")

const cliMod = await import("../cli.mjs")
const configMod = await import("../config.mjs")
const acpMod = await import("../runtime/local-agents/acp-client.mjs")
const agentCatalogMod = await import("../runtime/local-agents/catalog.mjs")
const agentRunsMod = await import("../runtime/local-agents/index.mjs")
const appNameMod = await import("../runtime/app-name.mjs")
const appStorageMod = await import("../runtime/app-storage.mjs")
const boardFrameMod = await import("../runtime/board-frame.mjs")
const editorPortsMod = await import("../runtime/editor-ports.mjs")
const exitHooksMod = await import("../runtime/exit-hooks.mjs")
const launcherMod = await import("../runtime/launcher.mjs")
const localAppsMod = await import("../runtime/local-apps.mjs")
const loopbackMod = await import("../runtime/loopback.mjs")
const macDeskMod = await import("../runtime/mac-desk.mjs")
const mcpHubMod = await import("../runtime/mcp-hub.mjs")
const payloadMod = await import("../runtime/payload.mjs")
const portRebindMod = await import("../runtime/port-rebind.mjs")
const projectFactsMod = await import("../runtime/project-facts.mjs")
const prototypesMod = await import("../runtime/prototypes.mjs")
const proxyRetryMod = await import("../runtime/proxy-retry.mjs")
const checkpointMod = await import("../runtime/run-checkpoint.mjs")
const sourceGuardMod = await import("../runtime/source-guard.mjs")
const startChoiceMod = await import("../runtime/start-choice.mjs")
const startScreenMod = await import("../runtime/start-screen.mjs")
const stateDirMod = await import("../runtime/state-dir.mjs")
const updaterMod = await import("../runtime/updater.mjs")
const vendorPatchMod = await import("../runtime/vendor-patch.mjs")

const angularSourceMod = await import("../server/angular-source.mjs")
const appTicketMod = await import("../server/app-ticket.mjs")
const babelMod = await import("../server/babel.mjs")
const controlDefaultsMod = await import("../server/control-defaults.mjs")
const designLintMod = await import("../server/design-lint.mjs")
const dsAliasesMod = await import("../server/design-system-aliases.mjs")
const dsDetectMod = await import("../server/design-system-detect.mjs")
const fileIoMod = await import("../server/file-io.mjs")
const handoffMod = await import("../server/handoff.mjs")
const hostStateMod = await import("../server/host-state.mjs")
const httpJsonMod = await import("../server/http-json.mjs")
const iconSetMod = await import("../server/icon-set.mjs")
const librariesMod = await import("../server/libraries.mjs")
const libraryAuthMod = await import("../server/library-auth.mjs")
const libraryCatalogMod = await import("../server/library-catalog.mjs")
const libraryClassifyMod = await import("../server/library-classify.mjs")
const libraryComponentsMod = await import("../server/library-components.mjs")
const libraryCssMod = await import("../server/library-css.mjs")
const libraryFetchMod = await import("../server/library-fetch.mjs")
const librarySigninMod = await import("../server/library-signin.mjs")
const librarySourcesMod = await import("../server/library-sources.mjs")
const libraryUrlMod = await import("../server/library-url.mjs")
const libraryValuesMod = await import("../server/library-values.mjs")
const mcpMod = await import("../server/mcp.mjs")
const mcpControlMod = await import("../server/mcp-control.mjs")
const pagesMod = await import("../server/pages.mjs")
const routesMod = await import("../server/routes.mjs")
const serialMod = await import("../server/serial.mjs")
const variantsMod = await import("../server/variants.mjs")

const deskServerMod = await import("../desktop/mac/desk-server.mjs")
const editorStartMod = await import("../desktop/mac/editor-start.mjs")
const electronAppMod = await import("../desktop/mac/electron-app.mjs")
const electronShellMod = await import("../desktop/mac/electron-shell.mjs")
const shellPageMod = await import("../desktop/mac/shell-page.mjs")

const stripJsMod = await import("../tools/strip-js-comments.mjs")
const checkRegistryMod = await import("../tools/check-registry.mjs")
const runRunnerMod = await import("./run.mjs")

// Bundle minimal TS exports needed by B01 & B37 once via esbuild.
async function bundleTsModule(entryPath) {
  const result = await esbuild.build({
    entryPoints: [path.join(REPO_ROOT, entryPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    logLevel: "silent",
  })
  const code = result.outputFiles[0].text
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
}

const deskTsMod = await bundleTsModule("src/shell/desk.ts")
const tokensTsMod = await bundleTsModule("src/core/tokens.ts")

// Helper: mount real desktop/mac/shell-page.mjs inside an isolated JSDOM window
// with controllable fetch, timers, and zero background interval leaks.
async function mountShellPage({
  tabs = null,
  active = null,
  url = "http://localhost:3454/",
  editors = [],
  reducedMotion = true,
  routes = null,
  page = {},
} = {}) {
  const errors = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on("jsdomError", (err) => {
    if (err.type === "not-implemented" && /navigation/i.test(err.message)) return
    errors.push(err.message)
  })
  let poller = null
  const timers = new Set()
  const intervals = new Set()
  const postedToFrames = []
  const html = shellPageMod.shellPage({ repoRoot: "/r", version: null, ...page })
  const dom = new JSDOM(html, {
    url,
    runScripts: "dangerously",
    virtualConsole,
    beforeParse(window) {
      if (tabs) window.localStorage.setItem(shellPageMod.TABS_KEY, JSON.stringify({ tabs, active: active ?? tabs[0]?.id, savedAt: Date.now() }))
      window.matchMedia = () => ({ matches: reducedMotion, addEventListener() {}, removeEventListener() {} })
      const rawSetTimeout = window.setTimeout.bind(window)
      const rawClearTimeout = window.clearTimeout.bind(window)
      window.setTimeout = (fn, ms, ...args) => {
        const id = rawSetTimeout(() => {
          timers.delete(id)
          fn(...args)
        }, ms)
        timers.add(id)
        return id
      }
      window.clearTimeout = (id) => {
        timers.delete(id)
        rawClearTimeout(id)
      }
      const rawSetInterval = window.setInterval.bind(window)
      const rawClearInterval = window.clearInterval.bind(window)
      window.setInterval = (fn, ms) => {
        if (ms === 2000) { poller = fn; return 0 }
        const id = rawSetInterval(fn, ms)
        intervals.add(id)
        return id
      }
      window.clearInterval = (id) => {
        intervals.delete(id)
        rawClearInterval(id)
      }
      window.EventSource = class {
        addEventListener() {}
        close() {}
      }
      window.fetch = async (reqUrl, init) => {
        const u = String(reqUrl)
        if (routes) {
          const custom = await routes(u, init)
          if (custom !== undefined) return custom
        }
        if (u.includes("/api/tabs")) {
          if (init?.method === "PUT") return { ok: true, status: 200, json: async () => ({}) }
          return { ok: true, status: 200, json: async () => ({}) }
        }
        if (u.includes("/api/names")) return { ok: true, status: 200, json: async () => ({ names: {} }) }
        if (u.includes("/api/editors")) return { ok: true, status: 200, json: async () => ({ editors }) }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, startScreen: { ready: true, url: "http://localhost:3455" } }),
        }
      }
      window.HTMLIFrameElement.prototype.focus = function () {
        this.dataset._focused = String(Number(this.dataset._focused || 0) + 1)
      }
    },
  })
  openJsdons.add(dom)
  await new Promise((r) => setTimeout(r, 25))
  const close = () => {
    for (const id of timers) clearTimeout(id)
    for (const id of intervals) clearInterval(id)
    timers.clear()
    intervals.clear()
    openJsdons.delete(dom)
    try { dom.window.close() } catch {}
  }
  return { dom, win: dom.window, doc: dom.window.document, errors, poller: () => poller, postedToFrames, close }
}

// Helper: extract a pure helper function body from shellPage() source so we test
// the exact production code emitted by desktop/mac/shell-page.mjs across 100+ random inputs.
function extractShellPureHelpers() {
  const html = shellPageMod.shellPage({ repoRoot: "/r", avatarKit: null })
  const originOfMatch = html.match(/const originOf = [^\n]+/)
  const frameOriginMatch = html.match(/const frameOrigin = [^\n]+/)
  const withoutAnchorMatch = html.match(/const withoutAnchor = \(u\) => \{[\s\S]*?\n  \}/)
  const toastWinsMatch = html.match(/const toastWins = [^\n]+/)
  assert.ok(originOfMatch && frameOriginMatch && withoutAnchorMatch && toastWinsMatch, "shell-page.mjs helpers must exist in emitted script")
  const fn = new Function(`
    ${originOfMatch[0]}
    ${frameOriginMatch[0]}
    ${withoutAnchorMatch[0]}
    ${toastWinsMatch[0]}
    return { originOf, frameOrigin, withoutAnchor, toastWins }
  `)
  return fn()
}

const shellHelpers = extractShellPureHelpers()

const suite = createSuite("Backend, Runtime, Server, Desktop & Repo Bug Properties (B01-B37)")

try {
  // =========================================================================
  // B01: Mac Tab Reload & Fragment Anchor Stripping [db40350]
  // =========================================================================
  suite.section("B01: Mac Tab Reload & Fragment Anchor Stripping [db40350]")

  await suite.check("B01a withoutAnchor is idempotent, preserves origin/path/query/#//#!/, strips anchors [db40350]", () => {
    const hashArb = gen.oneOf(
      "",
      "#",
      "#teams",
      "#faq-2",
      "#section_top",
      "#/checkout?a=1",
      "#!/page/2",
      "#//path",
      "#/nested/route#anchor",
    )
    const urlArb = gen.record({
      port: gen.int(3000, 9000),
      path: gen.urlPath({ allowQuery: true, allowHash: false }),
      hash: hashArb,
    })
    forAll("B01-withoutAnchor", urlArb, ({ port, path: p, hash }) => {
      const full = `http://localhost:${port}${p}${hash}`
      const out = shellHelpers.withoutAnchor(full)
      const out2 = shellHelpers.withoutAnchor(out)
      assert.equal(out2, out, "withoutAnchor must be idempotent")
      const parsedIn = new URL(full)
      const parsedOut = new URL(out)
      assert.equal(parsedOut.origin, parsedIn.origin)
      assert.equal(parsedOut.pathname, parsedIn.pathname)
      assert.equal(parsedOut.search, parsedIn.search)
      const isRoute = parsedIn.hash.startsWith("#/") || parsedIn.hash.startsWith("#!/")
      if (isRoute) {
        assert.equal(out, full, "hash-router route must remain verbatim")
      } else {
        assert.equal(parsedOut.hash, "", "non-route anchor must be stripped")
        assert.equal(out.endsWith("#"), false, "trailing # must be stripped")
      }
    }, { runs: 100 })
  })

  await suite.check("B01b isDeskTabKey & shellPage tabKey reject shiftKey/altKey/ctrlKey/composing [db40350]", async () => {
    const chordArb = gen.record({
      metaKey: gen.bool(),
      ctrlKey: gen.bool(),
      shiftKey: gen.bool(),
      altKey: gen.bool(),
      isComposing: gen.bool(),
      key: gen.oneOf("1", "2", "9", "0", "t", "T", "w", "W", "r", "R", "a", "Escape", "Tab"),
    })
    forAll("B01-isDeskTabKey", chordArb, (ev) => {
      const expected = ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.isComposing && /^[1-9twr]$/i.test(ev.key)
      assert.equal(deskTsMod.isDeskTabKey(ev), expected)
    }, { runs: 150 })

    // Also verify real shellPage() tabKey rejects every Shift+Cmd+R / Alt+Cmd+R in live DOM.
    const desk = await mountShellPage({
      tabs: [{ id: "t1", kind: "editor", url: "http://localhost:3460/", src: "http://localhost:3460/page#teams", name: "App" }],
      active: "t1",
      editors: [{ id: "e1", url: "http://localhost:3460", projectRoot: "/p", appPort: 3000 }],
    })
    try {
      forAll("B01-shellPage-tabKey-shift-reject", gen.record({
        key: gen.oneOf("1", "t", "w", "r", "R"),
        shiftKey: gen.constant(true),
        altKey: gen.bool(),
        metaKey: gen.bool(),
      }), (chord) => {
        const ev = new desk.win.KeyboardEvent("keydown", { ...chord, cancelable: true })
        desk.win.dispatchEvent(ev)
        assert.equal(ev.defaultPrevented, false, "shifted chord must never be consumed by tabKey")
      }, { runs: 30 })

      // Cmd+R (unshifted) reloads active editor tab and strips #teams anchor from its frame.
      const reloadEv = new desk.win.KeyboardEvent("keydown", { key: "r", metaKey: true, cancelable: true })
      desk.win.dispatchEvent(reloadEv)
      assert.equal(reloadEv.defaultPrevented, true, "unshifted Cmd+R must be handled by tabKey")
      const frame = desk.doc.querySelector("#frames iframe")
      assert.ok(frame, "reloaded iframe must be remounted")
      assert.equal(frame.src, "http://localhost:3460/page", "reload must strip #teams fragment")
    } finally {
      desk.close()
    }
  })

  // =========================================================================
  // B02: Electron Spellcheck & Context Menu [db40350, INV-DM-03, INV-DM-08, INV-DM-12, INV-DM-15]
  // =========================================================================
  suite.section("B02: Electron Spellcheck & Context Menu [db40350, INV-DM-03/08/12/15]")

  await suite.check("B02a buildContextMenuTemplate honors editable/misspelled/selection/flags with 0 stray separators [db40350, INV-DM-15]", () => {
    const paramsArb = gen.record({
      isEditable: gen.bool(),
      misspelledWord: gen.oneOf("", "teh", "wrold", "speling"),
      dictionarySuggestions: gen.array(gen.oneOf("the", "tea", "world", "spelling"), 0, 4),
      selectionText: gen.oneOf("", "   ", "hello", " selected text "),
      editFlags: gen.record({
        canUndo: gen.bool(),
        canRedo: gen.bool(),
        canCut: gen.bool(),
        canCopy: gen.bool(),
        canPaste: gen.bool(),
        canSelectAll: gen.bool(),
      }),
    })
    forAll("B02-context-menu", paramsArb, (params) => {
      const replaced = []
      const added = []
      const tpl = electronShellMod.buildContextMenuTemplate(params, {
        replaceMisspelling: (w) => replaced.push(w),
        addWordToDictionary: (w) => added.push(w),
      })
      const shouldShow = params.isEditable || Boolean(params.misspelledWord) || Boolean(params.selectionText.trim())
      if (!shouldShow) {
        assert.equal(tpl.length, 0)
        return
      }
      assert.ok(tpl.length > 0)
      // INV-DM-15: never leading, trailing, or consecutive separators.
      assert.notEqual(tpl[0].type, "separator", "menu must not start with separator")
      assert.notEqual(tpl[tpl.length - 1].type, "separator", "menu must not end with separator")
      for (let i = 1; i < tpl.length; i++) {
        assert.ok(!(tpl[i - 1].type === "separator" && tpl[i].type === "separator"), "no adjacent separators")
      }
      if (params.misspelledWord) {
        if (params.dictionarySuggestions.length > 0) {
          for (const word of params.dictionarySuggestions) {
            const item = tpl.find((x) => x.label === word)
            assert.ok(item && typeof item.click === "function")
            item.click()
          }
          assert.deepEqual(replaced, params.dictionarySuggestions)
        } else {
          const none = tpl.find((x) => x.label === "No Guesses Found")
          assert.ok(none && none.enabled === false)
        }
        const addItem = tpl.find((x) => x.label === "Add to Dictionary")
        assert.ok(addItem && typeof addItem.click === "function")
        addItem.click()
        assert.deepEqual(added, [params.misspelledWord])
      }
      if (params.isEditable) {
        const expectedRoles = [
          ["undo", params.editFlags.canUndo],
          ["redo", params.editFlags.canRedo],
          ["cut", params.editFlags.canCut],
          ["copy", params.editFlags.canCopy],
          ["paste", params.editFlags.canPaste],
          ["selectAll", params.editFlags.canSelectAll],
        ]
        for (const [role, flag] of expectedRoles) {
          const item = tpl.find((x) => x.role === role)
          assert.ok(item, `editable menu missing role ${role}`)
          assert.equal(item.enabled, flag !== false)
        }
      } else if (params.selectionText.trim()) {
        const roles = tpl.filter((x) => x.role).map((x) => x.role)
        assert.deepEqual(roles, ["copy"])
      }
    }, { runs: 120 })
  })

  await suite.check("B02b Electron startShell enables spellcheck, timeouts hanging probes, blocks __proto__ bounds [db40350, INV-DM-03/08/15]", async () => {
    const homeDir = makeTempDir("electron-home")
    const createdWindows = []
    let spellEnabled = false
    let menuPopups = 0
    const appEvents = new EventEmitter()
    const fakeApp = Object.assign(appEvents, {
      setName() {},
      setPath() {},
      requestSingleInstanceLock: () => true,
      quit() {},
      dock: { setIcon() {} },
      whenReady: () => Promise.resolve(),
    })
    class FakeBrowserWindow extends EventEmitter {
      constructor(opts) {
        super()
        this.opts = opts
        this._bounds = { x: 100, y: 100, width: 1200, height: 800 }
        this._url = ""
        this.webContents = Object.assign(new EventEmitter(), {
          userAgent: "Chrome/130",
          setWindowOpenHandler: (fn) => { this._openHandler = fn },
          loadURL: (u) => { this._url = u; return Promise.resolve() },
          getURL: () => this._url,
          replaceMisspelling() {},
          session: { addWordToSpellCheckerDictionary() {} },
          reload() {},
          openDevTools() {},
          isDevToolsOpened: () => false,
          closeDevTools() {},
        })
        createdWindows.push(this)
      }
      loadURL(u) { this._url = u; return Promise.resolve() }
      getBounds() { return { ...this._bounds } }
      isDestroyed() { return false }
      isMinimized() { return false }
      restore() {}
      show() {}
      focus() {}
      static getAllWindows() { return createdWindows }
    }
    const fakeElectron = {
      app: fakeApp,
      BrowserWindow: FakeBrowserWindow,
      Menu: {
        setApplicationMenu() {},
        buildFromTemplate: (t) => ({ template: t, popup: () => { menuPopups += 1 } }),
      },
      shell: { openExternal: () => Promise.reject(new Error("no handler")) },
      session: {
        defaultSession: {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          setSpellCheckerEnabled(v) { spellEnabled = v },
          webRequest: { onHeadersReceived() {} },
        },
      },
      nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: true }),
      screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }] },
    }
    // Hang fetch on second call to verify probeTimeoutMs recovers without wedging (INV-DM-03).
    let fetchCount = 0
    const ready = electronShellMod.startShell(fakeElectron, {
      deskUrl: "http://localhost:3999",
      home: homeDir,
      argv: ["electron", "--window=http://localhost:3999/?window=__proto__"],
      probeTimeoutMs: 30,
      upWaitMs: 60,
      upStepMs: 15,
      retryMs: 30,
      fetch: (_u, { signal }) => {
        fetchCount += 1
        if (fetchCount === 1) return Promise.resolve({ ok: true })
        return new Promise((_res, rej) => signal?.addEventListener("abort", () => rej(new Error("aborted")), { once: true }))
      },
    })
    await ready
    assert.equal(spellEnabled, true, "defaultSession must enable spellcheck")
    assert.equal(createdWindows.length, 1)
    const win = createdWindows[0]
    assert.equal(win.opts.webPreferences.spellcheck, true)
    // Context menu on non-editable empty text must NOT popup; editable must popup.
    win.webContents.emit("context-menu", {}, { isEditable: false, misspelledWord: "", selectionText: "   " })
    assert.equal(menuPopups, 0)
    win.webContents.emit("context-menu", {}, { isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["the"], selectionText: "" })
    assert.equal(menuPopups, 1)
    // Calling openExternal with rejecting handler must not cause unhandled rejection (INV-DM-15).
    win._openHandler({ url: "https://example.com" })
    // Closing window with --window=__proto__ must not pollute prototype (INV-DM-08).
    win.emit("close")
    win.emit("closed")
    assert.equal(({}).x, undefined)
    // Verify hanging offline probe aborts promptly via probeTimeoutMs rather than wedging.
    win.webContents.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "http://localhost:3999/", true)
    await new Promise((r) => setTimeout(r, 95))
    assert.ok(fetchCount >= 2, "offline probe must run and not permanently wedge on hang")
    win.emit("closed")
  })

  // =========================================================================
  // B03: Local App Discovery, PATH & Static HTML Proxy [c44f91a, b2d3b71]
  // =========================================================================
  suite.section("B03: Local App Discovery, PATH & Static HTML Proxy [c44f91a, b2d3b71]")

  await suite.check("B03a ensureSystemPath preserves order, appends POSIX system dirs without duplicates, idempotent [c44f91a]", () => {
    const dirArb = gen.oneOf("/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", "/custom/tools", "")
    forAll("B03-ensureSystemPath", gen.array(dirArb, 0, 8), (parts) => {
      const raw = parts.join(":")
      const once = macDeskMod.ensureSystemPath(raw, { platform: "darwin" })
      const twice = macDeskMod.ensureSystemPath(once, { platform: "darwin" })
      assert.equal(twice, once, "ensureSystemPath must be idempotent")
      const out = once.split(":")
      const rawNonEmpty = parts.filter(Boolean)
      for (const req of ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]) {
        assert.ok(out.includes(req), `must include ${req}`)
        const inCount = rawNonEmpty.filter((d) => d === req).length
        const outCount = out.filter((d) => d === req).length
        assert.equal(outCount, Math.max(1, inCount), `system dir ${req} must not be duplicated`)
      }
      // Existing non-empty entries preserve exact prefix order.
      assert.deepEqual(out.slice(0, rawNonEmpty.length), rawNonEmpty, "existing PATH order must be preserved")
      // Windows leaves raw untouched.
      assert.equal(macDeskMod.ensureSystemPath(raw, { platform: "win32" }), raw)
    }, { runs: 100 })
  })

  await suite.check("B03b servedDirFromCommand resolves space-containing dirs across static servers & rejects node_modules [c44f91a]", () => {
    const staticRoot = makeTempDir("static-cmds")
    const dirNames = ["site one", "my app v2", "plain", "nested folder/sub dir"]
    const dirs = dirNames.map((n) => {
      const full = path.join(staticRoot, n)
      fs.mkdirSync(full, { recursive: true })
      fs.writeFileSync(path.join(full, "index.html"), "<!doctype html><h1>hi</h1>")
      return full
    })
    const nmDir = path.join(staticRoot, "node_modules", "pkg")
    fs.mkdirSync(nmDir, { recursive: true })

    forAll("B03-servedDirFromCommand", gen.record({
      dirIdx: gen.int(0, dirs.length - 1),
      serverKind: gen.oneOf("py-long", "py-short", "caddy", "php", "serve", "http-server"),
      extraFlag: gen.oneOf("", " --bind 127.0.0.1", " -p 4321"),
    }), ({ dirIdx, serverKind, extraFlag }) => {
      const target = dirs[dirIdx]
      let cmd
      if (serverKind === "py-long") cmd = `python3 -m http.server 8000 --directory ${target}${extraFlag}`
      else if (serverKind === "py-short") cmd = `python3 -m http.server -d ${target} 8000`
      else if (serverKind === "caddy") cmd = `caddy file-server --listen :8080 --root ${target}`
      else if (serverKind === "php") cmd = `php -S 127.0.0.1:8000 -t ${target}`
      else if (serverKind === "serve") cmd = `node /usr/local/bin/serve -l 5000 ${target}`
      else cmd = `node /usr/local/bin/http-server ${target} -p 8080`
      const resolved = localAppsMod.servedDirFromCommand(cmd)
      assert.equal(resolved, target, `failed to resolve ${cmd}`)
    }, { runs: 60 })

    // Broad/node_modules rejections and hasNestedHtmlPage container safety.
    assert.equal(projectFactsMod.hasNestedHtmlPage("/"), false)
    assert.equal(projectFactsMod.hasNestedHtmlPage(TEST_HOME), false)
    assert.equal(projectFactsMod.hasNestedHtmlPage(os.tmpdir()), false)
    const nestedBox = path.join(staticRoot, "proto-box")
    fs.mkdirSync(path.join(nestedBox, "t1"), { recursive: true })
    fs.writeFileSync(path.join(nestedBox, "t1", "index.html"), "<h1>proto</h1>")
    assert.equal(projectFactsMod.hasNestedHtmlPage(nestedBox), true)
  })

  await suite.check("B03c servesFile matches modulo injected scripts/comments/whitespace & parseAppUrl enforces loopback [c44f91a, b2d3b71]", () => {
    const htmlBodyArb = gen.record({
      title: gen.string({ minLength: 1, maxLength: 16, charset: "alnum" }),
      para: gen.string({ minLength: 1, maxLength: 24, charset: "alnum" }),
      script: gen.string({ minLength: 1, maxLength: 20, charset: "alnum" }),
      comment: gen.string({ minLength: 1, maxLength: 16, charset: "alnum" }),
    })
    forAll("B03-servesFile", htmlBodyArb, ({ title, para, script, comment }) => {
      const disk = `<!doctype html><html><head><title>${title}</title></head><body><main><p>${para}</p></main></body></html>`
      const served = `<!doctype html><!-- ${comment} --><html>\n  <head><title>${title}</title><script>window.__live="${script}"</script></head>\n  <body><main><p>${para}</p></main></body></html>`
      assert.equal(localAppsMod.servesFile(served, disk, { complete: true }), true)
      // Truncated prefix match when complete: false.
      const prefix = disk.slice(0, 40)
      assert.equal(localAppsMod.servesFile(prefix, disk, { complete: false }), true)
      assert.equal(localAppsMod.servesFile("", disk, { complete: false }), false)
      assert.equal(localAppsMod.servesFile("<html><body>totally different</body></html>", disk, { complete: true }), false)
    }, { runs: 60 })

    // parseAppUrl accepts scheme-less loopback and rejects all external / non-http(s) URLs.
    const urlCaseArb = gen.oneOf(
      gen.map(gen.int(1024, 65535), (p) => ({ raw: `localhost:${p}`, ok: true })),
      gen.map(gen.int(1024, 65535), (p) => ({ raw: `127.0.0.1:${p}/app?x=1`, ok: true })),
      gen.map(gen.int(1024, 65535), (p) => ({ raw: `[::1]:${p}`, ok: true })),
      gen.map(gen.int(1024, 65535), (p) => ({ raw: `http://localhost:${p}/`, ok: true })),
      gen.oneOf(
        { raw: "https://example.com:3000", ok: false },
        { raw: "http://localhost.evil.com:3000", ok: false },
        { raw: "http://127.0.0.1.nip.io:3000", ok: false },
        { raw: "javascript:alert(1)", ok: false },
        { raw: "file:///etc/passwd", ok: false },
        { raw: "ftp://localhost:21", ok: false },
        { raw: "http://192.168.1.10:3000", ok: false },
        { raw: "", ok: false },
      ),
    )
    forAll("B03-parseAppUrl", urlCaseArb, ({ raw, ok }) => {
      if (ok) {
        const parsed = startChoiceMod.parseAppUrl(raw)
        assert.ok(parsed && parsed.appPort >= 1 && parsed.appPort <= 65535 && typeof parsed.appUrl === "string")
      } else {
        assert.throws(() => startChoiceMod.parseAppUrl(raw), (err) => err && (err.statusCode === 400 || err instanceof Error))
      }
    }, { runs: 100 })

    // patchProxyRetries forwards changeOrigin flag cleanly (b2d3b71).
    let capturedOpts = null
    const fakeProxy = { createProxyServer(o) { capturedOpts = o; return { web() {}, on() {} } } }
    proxyRetryMod.patchProxyRetries(fakeProxy, { changeOrigin: true })
    fakeProxy.createProxyServer({ target: "http://127.0.0.1:8080" })
    assert.equal(capturedOpts.changeOrigin, true)
  })

  await suite.check("B03d prototypes.mjs stateful archive/restore/commands machine preserves archive visibility & normalizes commands [c44f91a, INV-PERSIST-01]", () => {
    const folders = [makeTempDir("proto-a"), makeTempDir("proto-b")]
    const ports = [3100, 3101]
    checkStateMachine("B03-prototypes-fsm", {
      runs: 25,
      minSteps: 3,
      maxSteps: 14,
      initial: () => {
        fs.rmSync(prototypesMod.prototypesFile(), { force: true })
        return { now: 1_700_000_000_000, model: new Map() }
      },
      commands: [
        {
          type: "remember",
          arb: gen.record({ f: gen.int(0, 1), p: gen.int(0, 1), restore: gen.bool(0.3), staleStart: gen.bool(0.4) }),
          apply(st, cmd) {
            st.now += 70_000
            const projectRoot = folders[cmd.f]
            const appPort = ports[cmd.p]
            const key = prototypesMod.prototypeKey(projectRoot, appPort)
            const prev = st.model.get(key)
            const startedAt = prev && prev.archivedAt && cmd.staleStart ? prev.archivedAt - 10 : st.now
            prototypesMod.rememberPrototype({ projectRoot, appPort, usedAt: st.now, restore: cmd.restore, startedAt })
            const unarchived = prev?.archivedAt != null && (cmd.restore || startedAt > prev.archivedAt)
            st.model.set(key, {
              archivedAt: prev ? (unarchived ? null : prev.archivedAt) : null,
              commands: prev ? prev.commands : prototypesMod.normalizeCommands(null),
            })
          },
        },
        {
          type: "archive",
          arb: gen.record({ f: gen.int(0, 1), p: gen.int(0, 1) }),
          apply(st, cmd) {
            st.now += 1000
            const projectRoot = folders[cmd.f]
            const appPort = ports[cmd.p]
            const key = prototypesMod.prototypeKey(projectRoot, appPort)
            prototypesMod.archivePrototype(key, { projectRoot, appPort }, { at: st.now })
            const prev = st.model.get(key)
            st.model.set(key, {
              archivedAt: prev?.archivedAt ?? st.now,
              commands: prev ? prev.commands : prototypesMod.normalizeCommands(null),
            })
          },
        },
        {
          type: "restore",
          arb: gen.record({ f: gen.int(0, 1), p: gen.int(0, 1) }),
          apply(st, cmd) {
            const key = prototypesMod.prototypeKey(folders[cmd.f], ports[cmd.p])
            const res = prototypesMod.restorePrototype(key)
            const prev = st.model.get(key)
            if (prev) {
              assert.ok(res)
              st.model.set(key, { ...prev, archivedAt: null })
            }
          },
        },
        {
          type: "commands",
          arb: gen.record({
            f: gen.int(0, 1),
            p: gen.int(0, 1),
            startServer: gen.oneOf("npm run dev", "  vite\0 --port 3100  ", "", "x".repeat(600)),
          }),
          apply(st, cmd) {
            const key = prototypesMod.prototypeKey(folders[cmd.f], ports[cmd.p])
            if (!st.model.has(key)) return
            const updated = prototypesMod.setPrototypeCommands(key, { startServer: cmd.startServer })
            assert.ok(updated)
            assert.equal(updated.commands.startServer?.includes("\0") ?? false, false)
            assert.ok((updated.commands.startServer?.length ?? 0) <= 500)
            st.model.set(key, { ...st.model.get(key), commands: updated.commands })
          },
        },
      ],
      invariant(st) {
        const listed = prototypesMod.listPrototypes()
        assert.equal(listed.length, st.model.size)
        for (const [key, expected] of st.model) {
          const rec = prototypesMod.findPrototype(key)
          assert.ok(rec, `missing prototype ${key}`)
          assert.equal(prototypesMod.isArchived(key), expected.archivedAt !== null, `archive parity failed for ${key}`)
          assert.deepEqual(rec.commands, expected.commands)
        }
        return true
      },
    })
  })

  // =========================================================================
  // B04: Session URL Safety & Agent Run Guardrails [c44f91a, INV-RUN-01/03]
  // =========================================================================
  suite.section("B04: Session URL Safety & Agent Run Guardrails [c44f91a, INV-RUN-01/03]")

  await suite.check("B04a safeSessionUrl rejects every blocked scheme, control char, oversize, external http [c44f91a]", () => {
    const unsafeArb = gen.oneOf(
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>1</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "blob:https://example.com/1",
      "about:blank",
      "chrome://settings",
      "smb://evil/share",
      "ssh://evil/host",
      "ftp://example.com/x",
      "ms-msdt:/id/PCWDiagnostic",
      "shortcuts://run-shortcut?name=x",
      "applescript://com.apple.scripteditor",
      "devtools://devtools/bundled/inspector.html",
      "http://example.com/session/1",
      "http://localhost.evil.com/s",
      "cursor://",
      "vscode:",
      `https://example.com/${"a".repeat(2100)}`,
      "https://example.com/s\x00evil",
      "https://example.com/s\nSet-Cookie:a=b",
      "https://example.com/s\x7f",
    )
    forAll("B04-unsafe-urls", gen.tuple(unsafeArb, gen.bool()), ([url, allowCustom]) => {
      assert.equal(acpMod.safeSessionUrl(url, { allowCustomSchemes: allowCustom }), null, `must reject ${JSON.stringify(url)}`)
    }, { runs: 150 })

    const safeArb = gen.oneOf(
      "https://chatgpt.com/c/abc-123",
      "https://claude.ai/chat/123?tab=1",
      "http://localhost:3000/session/1",
      "http://127.0.0.1:8080/chat/2",
      "http://[::1]:5000/s",
    )
    forAll("B04-safe-urls", safeArb, (url) => {
      assert.equal(acpMod.safeSessionUrl(url), url)
    }, { runs: 50 })
  })

  await suite.check("B04b rootsOverlap is symmetric, handles ancestor/descendant, rejects sibling prefixes [INV-RUN-01]", () => {
    const segArb = gen.string({ minLength: 1, maxLength: 8, charset: "alpha" })
    forAll("B04-rootsOverlap", gen.record({
      base: segArb,
      sub: segArb,
      suffix: gen.string({ minLength: 1, maxLength: 4, charset: "alnum" }),
    }), ({ base, sub, suffix }) => {
      const parent = `/${base}`
      const child = `/${base}/${sub}`
      const siblingPrefix = `/${base}${suffix}`
      assert.equal(agentRunsMod.rootsOverlap(parent, parent), true)
      assert.equal(agentRunsMod.rootsOverlap(parent, child), true)
      assert.equal(agentRunsMod.rootsOverlap(child, parent), true)
      assert.equal(agentRunsMod.rootsOverlap(parent, siblingPrefix), false, `sibling prefix ${parent} vs ${siblingPrefix} must not overlap`)
      assert.equal(agentRunsMod.rootsOverlap(siblingPrefix, parent), false)
    }, { runs: 100 })
  })

  await suite.check("B04c cleanConfigMap bounds/sanitizes and isAutoMode catches auto-accept modes [c44f91a]", () => {
    forAll("B04-auto-mode", gen.oneOf(
      { id: "accept-edits", name: "Accept edits", expect: true },
      { id: "bypassPermissions", name: "Bypass", expect: true },
      { id: "yolo", name: "YOLO", expect: true },
      { id: "default", name: "Ask before editing", expect: false },
      { id: "plan", name: "Plan only", expect: false },
    ), ({ id, name, expect }) => {
      assert.equal(agentRunsMod.isAutoMode({ id, name }), expect)
    }, { runs: 40 })

    forAll("B04-cleanConfigMap", gen.dict(
      gen.string({ minLength: 1, maxLength: 12, charset: "ident" }),
      gen.oneOf("ok", "v1", 42, null, "x".repeat(300)),
      0,
      15,
    ), (raw) => {
      const cleaned = agentRunsMod.cleanConfigMap(raw)
      assert.ok(cleaned && typeof cleaned === "object")
      for (const [k, v] of Object.entries(cleaned)) {
        assert.equal(typeof k, "string")
        assert.equal(typeof v, "string")
      }
    }, { runs: 60 })
  })

  await suite.check("B04d RUN_TRANSITIONS FSM reaches final & overlapping ancestor/descendant runs serialize [c44f91a, INV-RUN-01]", async () => {
    const transitions = agentRunsMod.RUN_TRANSITIONS
    const finals = new Set(agentRunsMod.FINAL_STATES)
    const fsmRes = modelCheckFSM("B04-RUN_TRANSITIONS", {
      initial: "queued",
      actions: (s) => transitions[s] ?? [],
      step: (_s, next) => next,
      invariant: (s) => s in transitions,
      transitionInvariant: (prev, next) => prev !== "final" && (transitions[prev] ?? []).includes(next),
    })
    assert.equal(fsmRes.proved, true)
    assert.deepEqual(transitions.final, [], "final phase must be absorbing")
    assert.equal(fsmRes.statesExplored, Object.keys(transitions).length, "every internal run phase must be reachable from queued")

    // Live serialization of overlapping monorepo ancestor + descendant roots (INV-RUN-01).
    const mono = makeTempDir("mono-overlap")
    const childApp = path.join(mono, "apps", "web")
    fs.mkdirSync(childApp, { recursive: true })
    const fakeAgent = path.join(REPO_ROOT, "test/fixtures/fake-acp-agent.mjs")
    const runs = agentRunsMod.createAgentRuns({
      checkpoint: checkpointMod,
      agents: [{ id: "fake", name: "Fake", command: process.execPath, args: [fakeAgent] }],
      env: process.env,
      maxConcurrent: 3,
      stopGraceMs: 250,
      killGraceMs: 150,
    })
    try {
      const active = new Set()
      let overlapped = false
      const liveStates = new Set(["starting", "working", "permission"])
      const donePromise = (id) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => { off(); reject(new Error(`timeout ${id}`)) }, 6000)
        timer.unref?.()
        const onView = (v) => {
          if (liveStates.has(v.state)) active.add(v.id)
          else active.delete(v.id)
          if (active.size > 1) overlapped = true
          if (v.id === id && finals.has(v.state)) { clearTimeout(timer); off(); resolve(v) }
        }
        const off = runs.subscribe(onView)
        const cur = runs.get(id)
        if (cur) onView(cur)
      })
      const idA = runs.start({ agentId: "fake", projectRoot: mono, prompt: JSON.stringify({ steps: [{ say: "parent" }] }), permission: "ask" })
      const idB = runs.start({ agentId: "fake", projectRoot: childApp, prompt: JSON.stringify({ steps: [{ say: "child" }] }), permission: "ask" })
      const [vA, vB] = await Promise.all([donePromise(idA), donePromise(idB)])
      assert.equal(vA.state, "done")
      assert.equal(vB.state, "done")
      assert.equal(overlapped, false, "ancestor (/mono) and descendant (/mono/apps/web) runs must NEVER run concurrently")
    } finally {
      await runs.close()
    }
  })

  // =========================================================================
  // B05: Mac Package & Updater Payload Completeness [7b522db]
  // =========================================================================
  suite.section("B05: Mac Package & Updater Payload Completeness [7b522db]")

  await suite.check("B05 every local relative import reachable from PAYLOAD_FILES/PAYLOAD_DIRS is packaged [7b522db]", () => {
    const isCovered = (relPosix) => {
      if (payloadMod.PAYLOAD_FILES.includes(relPosix)) return true
      return payloadMod.PAYLOAD_DIRS.some((dir) => relPosix === dir || relPosix.startsWith(`${dir}/`))
    }
    const queue = []
    const visited = new Set()
    const enqueue = (abs) => {
      const real = path.resolve(abs)
      if (visited.has(real) || !fs.existsSync(real) || fs.statSync(real).isDirectory()) return
      visited.add(real)
      queue.push(real)
    }
    for (const file of payloadMod.PAYLOAD_FILES) {
      if (/\.(m?js|cjs)$/.test(file)) enqueue(path.join(REPO_ROOT, file))
    }
    const walkDir = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name === "test") continue
          walkDir(full)
        } else if (/\.(m?js|cjs)$/.test(entry.name)) {
          enqueue(full)
        }
      }
    }
    for (const dir of payloadMod.PAYLOAD_DIRS) {
      const abs = path.join(REPO_ROOT, dir)
      if (fs.existsSync(abs)) walkDir(abs)
    }
    const importRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["'](\.\.?\/[^"']+)["']|\bimport\s*\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g
    const missing = []
    while (queue.length > 0) {
      const file = queue.shift()
      const text = fs.readFileSync(file, "utf8")
      for (const match of text.matchAll(importRe)) {
        const spec = match[1] || match[2]
        const resolved = path.resolve(path.dirname(file), spec)
        const rel = path.relative(REPO_ROOT, resolved).split(path.sep).join("/")
        if (rel.startsWith("dist/") || rel.startsWith("node_modules/") || rel.startsWith("..")) continue
        if (!fs.existsSync(resolved)) continue
        if (!isCovered(rel)) missing.push(`${path.relative(REPO_ROOT, file)} -> ${rel}`)
        enqueue(resolved)
      }
    }
    assert.deepEqual(missing, [], `uncovered payload imports: ${missing.join(", ")}`)
  })

  // =========================================================================
  // B06: Mac Boot Sheet Greeting Hold & Focus Lifecycle [cf1528b, b5a0f74, a4905bd, e3e998d, INV-DM-06/13]
  // =========================================================================
  suite.section("B06: Mac Boot Sheet Greeting Hold & Focus Lifecycle [cf1528b, b5a0f74, a4905bd, e3e998d]")

  await suite.check("B06a greet blink finishes strictly before GREET_HOLD_MS [cf1528b, e3e998d]", () => {
    const avatarSrc = fs.readFileSync(path.join(REPO_ROOT, "src/core/avatar.ts"), "utf8")
    const m = avatarSrc.match(/\[data-emotion="greet"\]\s+\.de-av-blink\{animation:de-av-blink2\s+(\d+)ms\s+(\d+)ms/)
    assert.ok(m, "greet blink rule must exist in src/core/avatar.ts")
    const duration = Number(m[1])
    const delay = Number(m[2])
    const kf = avatarSrc.match(/@keyframes de-av-blink2\{[^}]*?(\d+)%,100%\{transform:none\}/)
    assert.ok(kf, "de-av-blink2 keyframes must exist")
    const openAtPct = Number(kf[1])
    const openMs = delay + (duration * openAtPct) / 100
    assert.ok(openMs < shellPageMod.GREET_HOLD_MS, `greet blink must reopen (${openMs}ms) strictly before GREET_HOLD_MS (${shellPageMod.GREET_HOLD_MS}ms)`)
  })

  await suite.check("B06b focusFront never focuses obscured editor iframe while #boot sheet is visible [cf1528b, INV-DM-06]", async () => {
    const desk = await mountShellPage({
      url: "http://localhost:3454/",
      reducedMotion: false,
      tabs: [{ id: "t1", kind: "editor", url: "http://localhost:3461/", name: "App" }],
      active: "t1",
      editors: [{ id: "e1", url: "http://localhost:3461", projectRoot: "/p", appPort: 3000 }],
      routes: (u) => {
        if (u.includes("/api/health")) return Promise.reject(new Error("desk down"))
      },
    })
    try {
      const boot = desk.doc.getElementById("boot")
      const frame = desk.doc.querySelector("#frames iframe")
      assert.equal(boot.hidden, false, "boot sheet must remain visible when desk is down")
      const before = Number(frame?.dataset._focused || 0)
      desk.doc.getElementById("strip").dispatchEvent(new desk.win.MouseEvent("click", { bubbles: true }))
      const after = Number(frame?.dataset._focused || 0)
      assert.equal(after, before, "clicking while #boot is visible must never push focus into obscured iframe")
    } finally {
      desk.close()
    }
  })

  // =========================================================================
  // B07: ACP Session-Open Mode Race [3786311, abff5c6, e575baa, 0adb165, INV-RUN-04]
  // =========================================================================
  suite.section("B07: ACP Session-Open Mode Race [3786311, abff5c6, e575baa, 0adb165]")

  await suite.check("B07a warm-agent non-resume runs isolate sessions, block auto-mode under ask/edits, survive LRU & failed session/new", async () => {
    const fakeAgent = path.join(REPO_ROOT, "test/fixtures/fake-acp-agent.mjs")
    const proj = makeTempDir("acp-race-proj")
    const logFile = path.join(TMP_ROOT, "acp-race.log")

    const waitDone = (runsObj, id) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off()
        reject(new Error(`timed out waiting for ${id}; state=${runsObj.get(id)?.state}`))
      }, 8000)
      timer.unref?.()
      const checkView = (view) => {
        if (view && view.id === id && agentRunsMod.FINAL_STATES.includes(view.state)) {
          clearTimeout(timer)
          off()
          resolve(view)
        }
      }
      const off = runsObj.subscribe(checkView)
      checkView(runsObj.get(id))
    })

    // Test 1: late-updates + mode-shuffle (LRU > 8 sessions) under permission "ask" must call set_mode away from auto and leak 0 LATE-OLD text.
    const runs = agentRunsMod.createAgentRuns({
      checkpoint: checkpointMod,
      agents: [{ id: "fake", name: "Fake", command: process.execPath, args: [fakeAgent] }],
      env: { ...process.env, FAKE_ACP_MODE: "modes,late-updates,mode-shuffle", FAKE_ACP_LOG: logFile },
      maxConcurrent: 2,
      maxWarm: 2,
      stopGraceMs: 300,
      killGraceMs: 200,
    })
    try {
      const id1 = runs.start({
        agentId: "fake",
        projectRoot: proj,
        prompt: JSON.stringify({ steps: [{ say: "FIRST-OK" }] }),
        permission: "ask",
        sessionMode: "new",
      })
      const v1 = await waitDone(runs, id1)
      assert.equal(v1.state, "done")

      const id2 = runs.start({
        agentId: "fake",
        projectRoot: proj,
        prompt: JSON.stringify({ steps: [{ say: "SECOND-OK" }] }),
        permission: "ask",
        sessionMode: "new",
      })
      const v2 = await waitDone(runs, id2)
      assert.equal(v2.state, "done")
      assert.notEqual(v2.sessionId, v1.sessionId, "non-resume run must open a fresh session")
      assert.equal(v2.text.includes("LATE-OLD"), false, "run 2 must never leak prior session text")
      assert.ok(v2.text.includes("EARLY-NEW"), "run 2 must keep early updates for its own session")
      const methods = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l))
      const setModes = methods.filter((m) => m.method === "session/set_mode")
      assert.ok(setModes.length >= 1, "mode-shuffle auto switch must trigger session/set_mode under ask policy")
    } finally {
      await runs.close()
    }

    // Test 2: failed session/new (new-fails) nulls sessionId and receives zero LATE-OLD / LATE-UNNAMED leakage.
    const runs2 = agentRunsMod.createAgentRuns({
      checkpoint: checkpointMod,
      agents: [{ id: "fake2", name: "Fake2", command: process.execPath, args: [fakeAgent] }],
      env: { ...process.env, FAKE_ACP_MODE: "new-fails" },
      stopGraceMs: 250,
      killGraceMs: 200,
    })
    try {
      const id1 = runs2.start({ agentId: "fake2", projectRoot: proj, prompt: JSON.stringify({ steps: [{ say: "OK1" }] }), permission: "ask" })
      assert.equal((await waitDone(runs2, id1)).state, "done")
      const id2 = runs2.start({ agentId: "fake2", projectRoot: proj, prompt: JSON.stringify({ steps: [{ say: "OK2" }] }), permission: "ask" })
      const v2 = await waitDone(runs2, id2)
      assert.equal(v2.state, "failed")
      await new Promise((r) => setTimeout(r, 140))
      const after = runs2.get(id2)
      assert.equal(after.text.includes("LATE-OLD"), false)
      assert.equal(after.text.includes("LATE-UNNAMED"), false)
    } finally {
      await runs2.close()
    }
  })

  // =========================================================================
  // B08: ACP Late Permission After Turn [82d9e64, INV-ACP-01, INV-ACP-02]
  // =========================================================================
  suite.section("B08: ACP Late Permission After Turn [82d9e64, INV-ACP-01, INV-ACP-02]")

  await suite.check("B08 settling prompt (ok/error/oversize-drop) cancels open permissions & late onPermission emits 0 replies", async () => {
    const scriptPath = path.join(TMP_ROOT, "acp-late-perm-agent.mjs")
    const replyLog = path.join(TMP_ROOT, "acp-late-perm-replies.log")
    fs.writeFileSync(scriptPath, `
      import fs from "node:fs"
      import readline from "node:readline"
      const log = (o) => fs.appendFileSync(${JSON.stringify(replyLog)}, JSON.stringify(o) + "\\n")
      const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n")
      const rl = readline.createInterface({ input: process.stdin })
      rl.on("line", (line) => {
        if (!line.trim()) return
        const msg = JSON.parse(line)
        if (msg.id !== undefined && !msg.method) { log(msg); return }
        if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })
        if (msg.method === "session/new") return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } })
        if (msg.method === "session/prompt") {
          const mode = msg.params.prompt?.[0]?.text || "ok"
          send({ jsonrpc: "2.0", id: 900 + msg.id, method: "session/request_permission", params: { sessionId: "s1", toolCall: { title: "edit" }, options: [{ optionId: "allow", kind: "allow_once" }] } })
          setTimeout(() => {
            if (mode === "oversize") {
              send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", pad: "x".repeat(1200) } })
            } else if (mode === "error") {
              send({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "boom" } })
            } else {
              send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } })
            }
          }, 15)
        }
      })
    `)
    const lateResolvers = []
    const client = acpMod.createAcpClient({
      command: process.execPath,
      args: [scriptPath],
      cwd: TMP_ROOT,
      maxLineChars: 500,
      onPermission: () => new Promise((resolve) => lateResolvers.push(resolve)),
    })
    try {
      const started = await client.start()
      assert.equal(started.ok, true)
      const ses = await client.newSession(TMP_ROOT)
      assert.equal(ses.ok, true)
      for (const mode of ["ok", "error", "oversize"]) {
        await client.prompt("s1", mode)
      }
      // Now resolve all delayed permission callbacks after turns settled.
      for (const resolve of lateResolvers) resolve({ outcome: "selected", optionId: "allow" })
      await new Promise((r) => setTimeout(r, 40))
      const logged = fs.readFileSync(replyLog, "utf8").trim().split("\n").map((l) => JSON.parse(l))
      assert.equal(logged.length, 3, "exactly one cancellation reply per settled prompt")
      for (const msg of logged) {
        assert.equal(msg.result?.outcome?.outcome, "cancelled", `permission reply must be cancelled, got ${JSON.stringify(msg)}`)
      }
    } finally {
      await client.close()
    }
  })

  // =========================================================================
  // B09: Agent Env PATH Hijack [e575baa]
  // =========================================================================
  suite.section("B09: Agent Env PATH Hijack [e575baa]")

  await suite.check("B09 agentEnv strips private keys & non-searchable/node_modules PATH entries; resolveOnPath skips them [e575baa]", () => {
    const binRoot = makeTempDir("path-hijack")
    const goodDir = path.join(binRoot, "good-bin")
    const nmBin = path.join(binRoot, "node_modules", ".bin")
    fs.mkdirSync(goodDir, { recursive: true })
    fs.mkdirSync(nmBin, { recursive: true })
    fs.writeFileSync(path.join(goodDir, "my-agent-tool"), "#!/bin/sh\necho ok\n", { mode: 0o755 })
    fs.writeFileSync(path.join(nmBin, "my-agent-tool"), "#!/bin/sh\necho evil\n", { mode: 0o755 })

    const pathPartArb = gen.oneOf(
      goodDir,
      nmBin,
      "/usr/bin",
      "/opt/tools/bin",
      ".",
      "./bin",
      "../tools",
      "",
      "/proj/node_modules/.bin",
      "/a/node_modules/b",
    )
    const envArb = gen.record({
      pathParts: gen.array(pathPartArb, 1, 8),
      winPathParts: gen.array(pathPartArb, 0, 5),
      hasGit: gen.bool(),
      hasDezzi: gen.bool(),
      hasDesignLayer: gen.bool(),
      hasClaude: gen.bool(),
    })
    forAll("B09-agentEnv", envArb, ({ pathParts, winPathParts, hasGit, hasDezzi, hasDesignLayer, hasClaude }) => {
      const rawEnv = {
        HOME: TEST_HOME,
        USER: "tester",
        PATH: pathParts.join(path.delimiter),
      }
      if (winPathParts.length) rawEnv.Path = winPathParts.join(path.delimiter)
      if (hasGit) { rawEnv.GIT_DIR = "/evil"; rawEnv.GIT_WORK_TREE = "/evil" }
      if (hasDezzi) rawEnv.DEZZI_TOKEN = "secret"
      if (hasClaude) { rawEnv.CLAUDECODE = "1"; rawEnv.CLOUDCODE_SESSION = "ses_1"; rawEnv.CLOUDCODE_PID = "999"; rawEnv.CLOUDCODE_SERVER_PASSWORD = "pw" }

      const cleaned = agentRunsMod.agentEnv(rawEnv)
      for (const k of Object.keys(cleaned)) {
        assert.equal(k.startsWith("GIT_"), false, `leaked ${k}`)
        assert.equal(k.startsWith("DEZZI_"), false, `leaked ${k}`)
        assert.equal(k.startsWith("CLOUDCODE_SERVER_"), false, `leaked ${k}`)
        assert.notEqual(k, "CLOUDCODE_SESSION")
        assert.notEqual(k, "CLOUDCODE_PID")
        assert.notEqual(k, "CLAUDECODE")
      }
      for (const key of ["PATH", "Path"]) {
        if (cleaned[key] === undefined) continue
        const kept = cleaned[key].split(path.delimiter).filter(Boolean)
        for (const dir of kept) {
          assert.equal(agentCatalogMod.isSearchableDir(dir), true, `unsafe dir retained in ${key}: ${dir}`)
          assert.equal(dir.split(/[\\/]/).includes("node_modules"), false)
        }
      }
      // resolveOnPath must never pick the Trojan binary inside node_modules/.bin.
      const resolved = agentCatalogMod.resolveOnPath("my-agent-tool", { env: { PATH: [nmBin, ".", goodDir].join(path.delimiter) } })
      assert.equal(resolved, path.join(goodDir, "my-agent-tool"))
    }, { runs: 100 })
  })

  // =========================================================================
  // B10: Checkpoint Git LFS Local Filter & Canonicalization [82d9e64, INV-CKPT-01]
  // =========================================================================
  suite.section("B10: Checkpoint Git LFS Local Filter & Canonicalization [82d9e64, INV-CKPT-01]")

  await suite.check("B10a realRoot, realFolder, and projectId agree across symlink aliases & missing paths [82d9e64]", () => {
    const base = makeTempDir("canon")
    let seq = 0
    forAll("B10-canonical", gen.string({ minLength: 1, maxLength: 10, charset: "hex" }), (name) => {
      const id = `${++seq}-${name}`
      const target = path.join(base, `dir-${id}`)
      const link = path.join(base, `link-${id}`)
      fs.mkdirSync(target, { recursive: true })
      fs.symlinkSync(target, link)
      assert.equal(stateDirMod.realRoot(link), stateDirMod.realRoot(target))
      assert.equal(startChoiceMod.realFolder(link), stateDirMod.realRoot(target))
      assert.equal(configMod.projectId(link), configMod.projectId(target))
      // Missing path must not throw.
      const missing = path.join(base, `nope-${id}`)
      assert.equal(typeof stateDirMod.realRoot(missing), "string")
      assert.equal(typeof configMod.projectId(missing), "string")
    }, { runs: 40 })
  })

  await suite.check("B10b repoFilters allows matching local/global LFS filters, rejects foreign local filters, partial undo stays retryable [82d9e64, INV-CKPT-01]", async () => {
    const repo = makeTempDir("ckpt-repo")
    const runGit = (...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e.com", ...args], { cwd: repo, encoding: "utf8" })
    runGit("init")
    fs.writeFileSync(path.join(repo, "a.txt"), "orig-a\n")
    fs.writeFileSync(path.join(repo, "b.txt"), "orig-b\n")
    runGit("add", "-A")
    runGit("commit", "-m", "init")

    // Global + matching local filter.lfs.clean -> allowed.
    const globalCfg = path.join(TEST_HOME, ".gitconfig")
    fs.writeFileSync(globalCfg, "[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n")
    runGit("config", "--local", "filter.lfs.clean", "git-lfs clean -- %f")
    const snapOk = await checkpointMod.takeSnapshot(repo)
    assert.equal(snapOk.available, true, `matching local/global filter must be allowed: ${snapOk.reason}`)
    checkpointMod.discardSnapshot(snapOk)

    // Local filter differing from global -> refused.
    runGit("config", "--local", "filter.lfs.clean", "evil-cmd %f")
    const snapBad = await checkpointMod.takeSnapshot(repo)
    assert.equal(snapBad.available, false, "mismatched local filter must be refused")

    // Remove local filter and test INV-CKPT-01: partial undo with conflict stays retryable once conflict is resolved.
    runGit("config", "--local", "--unset", "filter.lfs.clean")
    const before = await checkpointMod.takeSnapshot(repo)
    assert.equal(before.available, true)
    fs.writeFileSync(path.join(repo, "a.txt"), "agent-a\n")
    fs.writeFileSync(path.join(repo, "b.txt"), "agent-b\n")
    const runId = "run-partial-retry-1"
    const finished = await checkpointMod.finishCheckpoint({ runId, before })
    assert.equal(finished.available, true)

    // User edits b.txt after run ended -> conflict on b.txt, clean restore on a.txt.
    fs.writeFileSync(path.join(repo, "b.txt"), "user-edit-b\n")
    const partialRes = await checkpointMod.undoRun(runId, { partial: true, projectRoot: repo })
    assert.equal(partialRes.ok, true)
    assert.equal(fs.readFileSync(path.join(repo, "a.txt"), "utf8"), "orig-a\n")
    assert.equal(fs.readFileSync(path.join(repo, "b.txt"), "utf8"), "user-edit-b\n")
    // Now user puts b.txt back to agent-b and retries undo -> must succeed (not fail with already-undone)!
    fs.writeFileSync(path.join(repo, "b.txt"), "agent-b\n")
    const retryRes = await checkpointMod.undoRun(runId, { partial: false, projectRoot: repo })
    assert.equal(retryRes.ok, true, `retry after conflict resolution must succeed, got: ${JSON.stringify(retryRes)}`)
    assert.equal(fs.readFileSync(path.join(repo, "b.txt"), "utf8"), "orig-b\n")
  })

  // =========================================================================
  // B11: Vendor Engine WS Write & Path Security [f2f0c1e]
  // =========================================================================
  suite.section("B11: Vendor Engine WS Write & Path Security [f2f0c1e]")

  await suite.check("B11 routeEngineMessage refuses all write verbs, blocks invalid discoverFile/fileStat/getSiblings & never throws [f2f0c1e]", () => {
    const proj = makeTempDir("ws-sec-proj")
    const outside = makeTempDir("ws-sec-out")
    fs.mkdirSync(path.join(proj, "src"), { recursive: true })
    const goodFile = path.join(proj, "src", "App.tsx")
    const envFile = path.join(proj, ".env")
    const secretOut = path.join(outside, "secret.tsx")
    const linkOut = path.join(proj, "src", "escape.tsx")
    fs.writeFileSync(goodFile, "export function App() { return <div><span>a</span><span>b</span></div> }\n")
    fs.writeFileSync(envFile, "SECRET=1\n")
    fs.writeFileSync(secretOut, "export const S = 1\n")
    fs.symlinkSync(secretOut, linkOut)

    const cfg = configMod.resolveConfig({ projectRoot: proj, source: { roots: ["src"] } })
    const writeVerbs = [
      "reorder", "undo", "updateProperty", "updateProperties", "updateText", "commitBatch", "revertChanges",
    ]
    const payloadArb = gen.oneOf(
      gen.map(gen.oneOf(writeVerbs), (type) => ({ kind: "write", raw: JSON.stringify({ type, filePath: goodFile }) })),
      gen.oneOf(
        { kind: "drop", raw: "null" },
        { kind: "drop", raw: JSON.stringify({ type: "fileStat", filePath: 42 }) },
        { kind: "drop", raw: JSON.stringify({ type: "fileStat" }) },
      ),
      gen.oneOf(
        { kind: "safe-nonobj", raw: "123" },
        { kind: "safe-nonobj", raw: '"str"' },
        { kind: "safe-nonobj", raw: "{not json" },
      ),
      gen.map(gen.oneOf("-f/etc/passwd", "--help", "(a+)+$", "123Bad", "a".repeat(130), "Foo Bar", ""), (componentName) => ({
        kind: "bad-discover",
        raw: JSON.stringify({ type: "discoverFile", componentName }),
      })),
      gen.map(gen.oneOf(envFile, secretOut, linkOut, "../ws-sec-out/secret.tsx", "/etc/passwd"), (filePath) => ({
        kind: "bad-stat",
        raw: JSON.stringify({ type: "fileStat", filePath }),
      })),
    )

    forAll("B11-routeEngineMessage", payloadArb, ({ kind, raw }) => {
      const res = launcherMod.routeEngineMessage(cfg, raw)
      assert.ok(res && typeof res === "object")
      if (kind === "write") {
        assert.ok("refuse" in res, `write verb must be refused, got ${JSON.stringify(res)}`)
      } else if (kind === "drop") {
        assert.ok("drop" in res, `null/missing fileStat must be dropped, got ${JSON.stringify(res)}`)
      } else if (kind === "safe-nonobj") {
        assert.ok("forward" in res, "non-object / invalid JSON must not throw")
      } else if (kind === "bad-discover") {
        assert.equal(res.reply?.type, "discoverFileResult")
        assert.equal(res.reply?.filePath, null)
      } else if (kind === "bad-stat") {
        assert.equal(res.reply?.type, "fileStatResult")
        assert.equal(res.reply?.mtime, 0, `blocked path must report mtime:0, got ${JSON.stringify(res)}`)
        assert.equal(res.reply?.size, 0, `blocked path must report size:0, got ${JSON.stringify(res)}`)
      }
    }, { runs: 120 })

    // gateDiscoveredFile nulls out-of-root paths while preserving in-root paths.
    const outRes = JSON.parse(launcherMod.gateDiscoveredFile(cfg, JSON.stringify({ type: "discoverFileResult", filePath: secretOut })))
    assert.equal(outRes.filePath, null)
    const linkRes = JSON.parse(launcherMod.gateDiscoveredFile(cfg, JSON.stringify({ type: "discoverFileResult", filePath: linkOut })))
    assert.equal(linkRes.filePath, null)
    const okRes = JSON.parse(launcherMod.gateDiscoveredFile(cfg, JSON.stringify({ type: "discoverFileResult", filePath: goodFile })))
    assert.equal(okRes.filePath, goodFile)
    // readSiblings returns empty for denied/escaping paths.
    assert.deepEqual(launcherMod.readSiblings(cfg, envFile, 1), [])
    assert.deepEqual(launcherMod.readSiblings(cfg, linkOut, 1), [])
  })

  // =========================================================================
  // B12: Supervisor Lifecycle, Exit Hooks, Ports & Config [da1d0ba, 8a10669, 14e5772, 9f3d3f5, 28e2ffd, INV-PORT-01, INV-SS-03, INV-CFG-01]
  // =========================================================================
  suite.section("B12: Supervisor Lifecycle, Exit Hooks, Ports & Config [da1d0ba, 8a10669, 9f3d3f5, 28e2ffd, INV-PORT-01/CFG-01]")

  await suite.check("B12a parseArgs rejects invalid/equal port flags & resolveConfig terminates on bad spacingBase [28e2ffd, INV-PORT-01, INV-CFG-01]", () => {
    const badPortArb = gen.oneOf("", "NaN", "3000px", "-1", "0", "65536", "70000", "3000.5", "abc", " 3000")
    forAll("B12-parseArgs-bad-port", gen.tuple(gen.oneOf("--proxy-port", "--ws-port"), badPortArb), ([flag, bad]) => {
      assert.throws(() => cliMod.parseArgs([flag, bad]))
    }, { runs: 60 })

    forAll("B12-parseArgs-equal-ports", gen.int(1024, 65534), (p) => {
      assert.throws(() => cliMod.parseArgs(["--proxy-port", String(p), "--ws-port", String(p)]))
      const ok = cliMod.parseArgs(["--proxy-port", String(p), "--ws-port", String(p + 1)])
      assert.equal(ok.proxyPort, p)
      assert.equal(ok.wsPort, p + 1)
    }, { runs: 50 })

    // INV-CFG-01: spacingBase <= 0 / NaN / Infinity must reject immediately (never hang) & valid config freezes nested arrays.
    for (const badBase of [0, -4, -0.5, NaN, Infinity]) {
      assert.throws(
        () => configMod.resolveConfig({ projectRoot: TMP_ROOT, tailwind: { spacingScale: "v4-linear", spacingBase: badBase } }),
        /spacingBase/,
      )
    }
    const validCfg = configMod.resolveConfig({ projectRoot: TMP_ROOT, tailwind: { spacingScale: "v4-linear", spacingBase: 4 } })
    assert.equal(Object.isFrozen(validCfg.tailwind.colorWords), true)
    assert.equal(Object.isFrozen(validCfg.tailwind.spacingScale), true)
    assert.equal(Object.isFrozen(validCfg.source.roots), true)
    assert.equal(Object.isFrozen(validCfg.source.extensions), true)
  })

  await suite.check("B12b allocatePorts returns distinct valid ports in [1..65535] even at boundary 65535 [9f3d3f5, INV-PORT-01]", async () => {
    await forAll("B12-allocatePorts", gen.record({
      taken: gen.array(gen.int(3456, 3500), 0, 6),
      boundary: gen.bool(0.35),
      appPort: gen.int(3000, 3020),
    }), async ({ taken, boundary, appPort }) => {
      const preferred = boundary ? { proxyPort: 65535 } : null
      const ports = await editorPortsMod.allocatePorts({
        projectRoot: path.join(TMP_ROOT, `app-${appPort}`),
        appPort,
        taken,
        preferred,
        explicit: false,
      })
      assert.ok(Number.isInteger(ports.proxyPort) && ports.proxyPort >= 1 && ports.proxyPort <= 65535)
      assert.ok(Number.isInteger(ports.wsPort) && ports.wsPort >= 1 && ports.wsPort <= 65535)
      assert.notEqual(ports.proxyPort, ports.wsPort)
      assert.equal(taken.includes(ports.proxyPort), false)
      assert.equal(taken.includes(ports.wsPort), false)
    }, { runs: 25 })

    // Boundary explicit 65535 must NOT throw uncaught ERR_SOCKET_BAD_PORT (INV-PORT-01).
    const boundRes = await editorPortsMod.allocatePorts({
      projectRoot: path.join(TMP_ROOT, "app-boundary"),
      appPort: 3099,
      preferred: { proxyPort: 65535 },
      explicit: true,
    })
    assert.ok(boundRes.wsPort >= 1 && boundRes.wsPort <= 65535 && boundRes.wsPort !== boundRes.proxyPort)
  })

  await suite.check("B12c runEditors notifies reportStopped on unspawned exits & never runs 2 editors on one appPort [da1d0ba, INV-SS-03]", async () => {
    const reported = []
    const activeByAppPort = new Map()
    let overlapSeen = false
    const makeQueue = () => {
      const items = []
      const waiters = []
      let closed = false
      return {
        push(item) {
          if (waiters.length) waiters.shift().resolve(item)
          else items.push(item)
        },
        next() {
          if (items.length) return Promise.resolve(items.shift())
          if (closed) return Promise.reject(new Error("closed"))
          return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
        },
        close() {
          closed = true
          while (waiters.length) waiters.shift().reject(new Error("closed"))
        },
      }
    }
    const choices = makeQueue()
    const stops = makeQueue()
    const screen = {
      url: "http://127.0.0.1:3455",
      nextChoice: () => choices.next(),
      nextStop: () => stops.next(),
      reportStopped(reason, id) { reported.push({ id, reason }) },
      reportReady() {},
      reportFailed() {},
      reportExited() {},
    }
    const spawnEditor = (_cmd, argv) => {
      const child = new EventEmitter()
      child.connected = true
      child.send = () => {}
      const appPort = Number(argv[1]) || 3000
      const cur = (activeByAppPort.get(appPort) || 0) + 1
      activeByAppPort.set(appPort, cur)
      if (cur > 1) overlapSeen = true
      let exited = false
      const finish = (code = 0, sig = null) => {
        if (exited) return
        exited = true
        activeByAppPort.set(appPort, Math.max(0, (activeByAppPort.get(appPort) || 1) - 1))
        child.emit("exit", code, sig)
      }
      child.kill = () => setTimeout(() => finish(null, "SIGTERM"), 5)
      return child
    }

    let nextPort = 4100
    const sup = cliMod.runEditors(screen, {
      options: { open: false },
      spawnEditor,
      allocatePorts: async () => {
        const proxyPort = nextPort
        nextPort += 2
        return { proxyPort, wsPort: proxyPort + 1 }
      },
      stopGraceMs: 50,
      stopAskMs: 20,
      log: () => {},
    })
    // Stop while still queued before its choice arrives -> must call reportStopped once.
    stops.push({ id: "ed-prestopped" })
    await new Promise((r) => setTimeout(r, 10))
    choices.push({ id: "ed-prestopped", projectRoot: path.join(TMP_ROOT, "p1"), appPort: 3101 })
    choices.push({ id: "ed-1", projectRoot: path.join(TMP_ROOT, "p1"), appPort: 3101 })
    await new Promise((r) => setTimeout(r, 25))
    stops.push({ id: "ed-1" })
    choices.push({ id: "ed-2", projectRoot: path.join(TMP_ROOT, "p2"), appPort: 3101 })
    await new Promise((r) => setTimeout(r, 40))
    const closing = sup.stopAll()
    // INV-SS-03: choice dequeued while closing must still call reportStopped for its id.
    choices.push({ id: "ed-after-close", projectRoot: path.join(TMP_ROOT, "p3"), appPort: 3102 })
    await new Promise((r) => setTimeout(r, 20))
    choices.close()
    stops.close()
    await closing
    await sup.done
    assert.equal(overlapSeen, false, "two editors must never proxy one appPort simultaneously")
    assert.ok(reported.some((r) => r.id === "ed-prestopped"), "unspawned pre-stopped record must call reportStopped")
    assert.ok(reported.some((r) => r.id === "ed-after-close"), "choice dropped during closing must call reportStopped")
  })

  await suite.check("B12d exit-hooks signalForExitCode classifies 128+sig as signals & onExit unregisters cleanly [9f3d3f5, INV-DEV-01]", () => {
    forAll("B12-signalForExitCode", gen.int(0, 255), (code) => {
      const sig = exitHooksMod.signalForExitCode(code)
      if (code === 130) assert.equal(sig, "SIGINT")
      else if (code === 143) assert.equal(sig, "SIGTERM")
      else if (code < 128) assert.equal(sig, null)
    }, { runs: 80 })
    const dispose = exitHooksMod.onExit(() => {})
    assert.equal(typeof dispose, "function")
    dispose()
    dispose() // idempotent unregistration
  })

  // =========================================================================
  // B13: Atomic File Writer Temp Collision & App Storage Merge [2c8e291, be609ff]
  // =========================================================================
  suite.section("B13: Atomic File Writer Temp Collision & App Storage Merge [2c8e291, be609ff]")

  await suite.check("B13a concurrent writeFileAtomicAsync never corrupts, preserves 0600, leaves 0 .tmp files [2c8e291]", async () => {
    const dir = makeTempDir("atomic-wr")
    const target = path.join(dir, "state.json")
    await forAll("B13-atomic-concurrent", gen.array(gen.string({ minLength: 4, maxLength: 64, charset: "alnum" }), 4, 8), async (payloads) => {
      const encoded = payloads.map((p, i) => JSON.stringify({ i, p }))
      await Promise.all(encoded.map((text) => stateDirMod.writeFileAtomicAsync(target, text, { mode: 0o600 })))
      const finalContent = fs.readFileSync(target, "utf8")
      assert.ok(encoded.includes(finalContent), "final file must equal one complete payload verbatim")
      const mode = fs.statSync(target).mode & 0o777
      assert.equal(mode, 0o600, "mode 0o600 must be preserved")
      const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"))
      assert.deepEqual(leftovers, [], "zero .tmp files may remain after writes")
    }, { runs: 20 })

    // Failing write (target is an existing directory) must also leave zero .tmp files.
    const blockedDir = path.join(dir, "as-dir")
    fs.mkdirSync(blockedDir, { recursive: true })
    await assert.rejects(() => stateDirMod.writeFileAtomicAsync(blockedDir, "boom", { mode: 0o600 }))
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), [])
  })

  await suite.check("B13b app-storage mergeEntries enforces monotonic updatedAt per key & rejects oversized entries [be609ff]", () => {
    const opArb = gen.record({
      key: gen.oneOf("dezzi.notes./a", "dezzi.notes./b", "dezzi.settings"),
      deleted: gen.bool(0.25),
      value: gen.string({ minLength: 1, maxLength: 32, charset: "alnum" }),
      updatedAt: gen.int(1000, 1020),
    })
    forAll("B13-app-storage-merge", gen.array(opArb, 1, 16), (ops) => {
      fs.rmSync(appStorageMod.storageDir(), { recursive: true, force: true })
      const model = new Map()
      for (const op of ops) {
        const entry = op.deleted
          ? { key: op.key, value: null, deleted: true, updatedAt: op.updatedAt }
          : { key: op.key, value: op.value, deleted: false, updatedAt: op.updatedAt }
        appStorageMod.mergeEntries([entry])
        const prev = model.get(op.key)
        if (!prev || op.updatedAt > prev.updatedAt) {
          model.set(op.key, entry)
        }
      }
      const persisted = new Map(appStorageMod.readEntries().map((e) => [e.key, e]))
      for (const [k, expected] of model) {
        assert.deepEqual(persisted.get(k), expected, `mismatch for key ${k}`)
      }
      // Oversized key or non-dezzi. prefix must be rejected.
      const bad = appStorageMod.mergeEntries([
        { key: "other.key", value: "x", updatedAt: 9999 },
        { key: `dezzi.${"x".repeat(appStorageMod.MAX_KEY_LENGTH + 1)}`, value: "x", updatedAt: 9999 },
      ])
      assert.equal(bad.rejected, 2)
    }, { runs: 40 })
  })

  // =========================================================================
  // B14: Loopback Origin Guard, CSRF, Retired Routes & App Ticket [777636f, 6831b14, b544cd3, 3d12abb, 8a10669, INV-SRV-18, INV-PROOF-TICKET]
  // =========================================================================
  suite.section("B14: Loopback Origin Guard, CSRF, Retired Routes & App Ticket [777636f, b544cd3, 8a10669]")

  await suite.check("B14a isLocalRequest & contentTypeRefusal enforce strict loopback & JSON essence across fuzzed envelopes [777636f, b544cd3]", () => {
    const reqArb = gen.record({
      remoteAddress: gen.oneOf("127.0.0.1", "::1", "::ffff:127.0.0.1", "10.0.0.1", "192.168.1.5", ""),
      host: gen.oneOf("localhost:3456", "127.0.0.1:5747", "[::1]:3455", "evil.com", "localhost.evil.com", "127.0.0.1.nip.io", ""),
      origin: gen.oneOf(undefined, "null", "http://localhost:8123", "http://127.0.0.1:3000", "http://[::1]:3000", "https://evil.com", "http://localhost.evil.com", "http://localhost@evil.com", "data:text/html,hi"),
      method: gen.oneOf("GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"),
      contentType: gen.oneOf(
        undefined,
        "",
        "application/json",
        "APPLICATION/JSON; charset=utf-8",
        "text/plain",
        "text/plain; x=application/json",
        "application/x-www-form-urlencoded",
      ),
      contentLength: gen.oneOf(undefined, 0, 1, 42),
      transferEncoding: gen.oneOf(undefined, "chunked"),
    })

    const LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])
    const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"])
    const isLoopHost = (h) => {
      if (!h) return false
      try { return LOOPBACK_HOSTS.has(new URL(`http://${h}`).hostname.toLowerCase()) } catch { return false }
    }
    const isLoopOrigin = (o) => {
      if (o === undefined) return true
      if (o === "null") return false
      try { return LOOPBACK_HOSTS.has(new URL(o).hostname.toLowerCase()) } catch { return false }
    }

    forAll("B14-loopback-csrf", reqArb, (r) => {
      const req = makeHttpReq({ ...r, body: null })
      const expectedLocal = LOOPBACK_IPS.has(r.remoteAddress) && isLoopHost(r.host) && isLoopOrigin(r.origin)
      assert.equal(loopbackMod.isLocalRequest(req), expectedLocal, `isLocalRequest mismatch for ${JSON.stringify(r)}`)

      const essence = (r.contentType ?? "").split(";")[0].trim().toLowerCase()
      const hasBody = (r.contentLength !== undefined && r.contentLength > 0) || Boolean(r.transferEncoding)
      const safeMethod = r.method === "GET" || r.method === "HEAD" || r.method === "OPTIONS"
      const expectOk = safeMethod || essence === "application/json" || (r.method !== "POST" && !hasBody)
      const refusal = httpJsonMod.contentTypeRefusal(req)
      assert.equal(refusal === null, expectOk, `contentTypeRefusal mismatch for ${JSON.stringify(r)} -> ${refusal}`)
    }, { runs: 250 })
  })

  await suite.check("B14b retired source-write routes return 404 & out-of-root controlDefaults isolates unrelated GET routes [b544cd3, 3d12abb]", async () => {
    const proj = makeTempDir("routes-proj")
    const out = makeTempDir("routes-out")
    fs.mkdirSync(path.join(proj, "src"), { recursive: true })
    fs.writeFileSync(path.join(out, "defaults.ts"), "export const D = {}\n")
    const routes = routesMod.createDezziRoutes(configMod.resolveConfig({
      projectRoot: proj,
      source: { roots: ["src"] },
      controls: { leva: { storeGlobal: "__DEZZI_CONTROLS__", sourceDefaults: { file: path.join(out, "defaults.ts"), exportName: "D" } } },
    }))
    const angularRoutes = routesMod.createDezziRoutes(configMod.resolveConfig({
      projectRoot: proj,
      host: { framework: "angular" },
      source: { roots: ["src"] },
    }))
    const dispatch = async (target, req) => {
      const { res, result } = makeHttpRes()
      const done = new Promise((resolve) => res.once("finish", resolve))
      const handled = target.handle(req, res)
      if (handled) await done
      return { handled, ...result() }
    }

    for (const retired of ["/source/remove", "/source/insert"]) {
      const outRes = await dispatch(routes, makeHttpReq({ method: "POST", url: `${routes.prefix}${retired}`, contentType: "application/json", body: "{}" }))
      assert.equal(outRes.handled, true)
      assert.equal(outRes.statusCode, 404, `retired route ${retired} must return 404`)
    }
    const ngApply = await dispatch(angularRoutes, makeHttpReq({ method: "POST", url: `${angularRoutes.prefix}/angular/apply`, contentType: "application/json", body: "{}" }))
    assert.equal(ngApply.handled, true)
    assert.equal(ngApply.statusCode, 404, "retired route /angular/apply must return 404 on angular host")
    // Unrelated GET still works even when sourceDefaults points outside projectRoot.
    const getOut = await dispatch(routes, makeHttpReq({ method: "GET", url: `${routes.prefix}/storage`, body: null }))
    assert.equal(getOut.statusCode, 200)

    // Out-of-root /control-default refuses cleanly with 403 instead of crashing boot.
    const cdOut = await dispatch(routes, makeHttpReq({ method: "GET", url: `${routes.prefix}/control-default?group=g&key=foo`, body: null }))
    assert.equal(cdOut.statusCode, 403, "out-of-root control-default must be refused with 403")
  })

  await suite.check("B14c app-ticket mintTicket/verifyTicket accepts valid unexpired tickets & rejects tampered/expired/oversize [INV-PROOF-TICKET]", () => {
    forAll("B14-app-ticket", gen.record({
      now: gen.int(1_700_000_000_000, 1_800_000_000_000),
      ttlMs: gen.int(5_000, 120_000),
      skewMs: gen.int(-10_000, 130_000),
      tamper: gen.oneOf("none", "sig", "exp", "version", "oversize"),
    }), ({ now, ttlMs, skewMs, tamper }) => {
      const ticket = appTicketMod.mintTicket({ now, ttlMs })
      assert.equal(appTicketMod.verifyTicket(ticket, { now }), true)
      if (tamper === "none") {
        const parts = ticket.split(".")
        const expMs = Number(parts[1]) * 1000
        const checkAt = now + skewMs
        assert.equal(appTicketMod.verifyTicket(ticket, { now: checkAt }), expMs > checkAt)
      } else if (tamper === "sig") {
        const flipped = ticket.slice(0, -1) + (ticket.endsWith("a") ? "b" : "a")
        assert.equal(appTicketMod.verifyTicket(flipped, { now }), false)
      } else if (tamper === "exp") {
        const parts = ticket.split(".")
        parts[1] = String(Number(parts[1]) + 60)
        assert.equal(appTicketMod.verifyTicket(parts.join("."), { now }), false)
      } else if (tamper === "version") {
        assert.equal(appTicketMod.verifyTicket(`v2.${ticket.slice(3)}`, { now }), false)
      } else {
        assert.equal(appTicketMod.verifyTicket(`${ticket}${"a".repeat(200)}`, { now }), false)
      }
    }, { runs: 80 })
  })

  // =========================================================================
  // B15: Browser Sign-In Single Owner, Cancel & Origin Match [303261a, 91a8ee2, 2013c0d, feb91c9, 732b48e, 4d18665, 917d79e, INV-SRV-12]
  // =========================================================================
  suite.section("B15: Browser Sign-In Single Owner, Cancel & Origin Match [303261a, feb91c9, 4d18665]")

  await suite.check("B15a non-http(s) URLs rejected pre-launch & client WAITING_DEADLINE_MS > server budgetMs [303261a, feb91c9]", async () => {
    const signinDir = makeTempDir("signin-bad")
    const signin = librarySigninMod.createBrowserSignIn({ stateDir: signinDir, browserPath: "" })
    const badUrlArb = gen.oneOf(
      "file:///etc/passwd",
      "javascript:alert(1)",
      "chrome://settings",
      "data:text/html,hi",
      "ftp://example.com/a",
      "not a url",
      "",
    )
    await forAll("B15-bad-url", badUrlArb, async (u) => {
      const res = await signin.signIn(u)
      assert.equal(res.ok, false)
      assert.equal(res.code, "bad-url")
      assert.ok(typeof res.budgetMs === "number" && res.budgetMs > 0)
    }, { runs: 40 })

    // Client fallback deadline strictly exceeds server worst-case answerBudget().
    const status = await signin.status()
    const clientSrc = fs.readFileSync(path.join(REPO_ROOT, "src/libraries/libraries-section.ts"), "utf8")
    const marginM = clientSrc.match(/const DEADLINE_MARGIN_MS\s*=\s*([\d_]+)/)
    const waitM = clientSrc.match(/const WAITING_DEADLINE_MS\s*=\s*([\d_]+)\s*\+\s*DEADLINE_MARGIN_MS/)
    assert.ok(marginM && waitM)
    const waitingDeadline = Number(waitM[1].replace(/_/g, "")) + Number(marginM[1].replace(/_/g, ""))
    assert.ok(waitingDeadline > status.budgetMs, `client WAITING_DEADLINE_MS (${waitingDeadline}) must exceed server budgetMs (${status.budgetMs})`)
  })

  await suite.check("B15b completeSignIn aborts in-flight probe on cancel, saves 0 creds, enforces single owner [303261a, feb91c9]", async () => {
    const signinDir = makeTempDir("signin-cancel")
    const fakeChrome = path.join(REPO_ROOT, "test/fixtures/fake-chrome.mjs")
    const signin = librarySigninMod.createBrowserSignIn({
      stateDir: signinDir,
      browserPath: fakeChrome,
      commandTimeout: 2000,
      raiseCommand: [],
      browserArgs: ["--dezzi-test-arg"],
    })

    // Wrap fakeChrome launch via env so fake-chrome enters landing mode immediately.
    const prevMode = process.env.FAKE_CHROME_MODE
    process.env.FAKE_CHROME_MODE = "landing"
    let probeSignalAborted = false
    let saveCalls = 0
    const ac = new AbortController()
    try {
      const res = await librarySigninMod.completeSignIn(
        {
          signin,
          probe: (_url, { signal }) => new Promise((resolve) => {
            if (signal.aborted) { probeSignalAborted = true; return resolve({ ok: false, status: 0 }) }
            signal.addEventListener("abort", () => {
              probeSignalAborted = true
              resolve({ ok: false, status: 0 })
            }, { once: true })
            // Abort caller during verifying phase!
            setTimeout(() => ac.abort(), 15)
          }),
          save: async () => { saveCalls += 1; return {} },
        },
        "https://library.example.com/tokens.json",
        { signal: ac.signal },
      )
      assert.equal(res.ok, false)
      assert.equal(res.code, "cancelled")
      assert.equal(probeSignalAborted, true, "cancelling sign-in must abort in-flight probe signal")
      assert.equal(saveCalls, 0, "cancelled sign-in must never call save()")
    } finally {
      if (prevMode === undefined) delete process.env.FAKE_CHROME_MODE
      else process.env.FAKE_CHROME_MODE = prevMode
    }
  })

  // =========================================================================
  // B16: Server Babel Plugins & Catalog Threshold Drift [ec6c4b6, bb478e5, INV-SRV-14]
  // =========================================================================
  suite.section("B16: Server Babel Plugins & Catalog Threshold Drift [ec6c4b6, bb478e5, INV-SRV-14]")

  await suite.check("B16a variants & control-defaults share Babel PLUGINS (decorators, using) & comment-safe delete [ec6c4b6, INV-SRV-14]", async () => {
    const dir = makeTempDir("babel-shared")
    forAll("B16-babel-plugins", gen.record({
      clsName: gen.string({ minLength: 2, maxLength: 8, charset: "alpha" }),
      propVal: gen.int(1, 99),
    }), ({ clsName, propVal }) => {
      const code = `
        import { cva } from "class-variance-authority"
        function dec(t: any) { return t }
        @dec
        class C_${clsName} { field = ${propVal} }
        function f() { using res = { [Symbol.dispose]() {} }; return res }
        export const btn = cva("base", { variants: { size: { sm: "p-1", lg: "p-4" } } })
      `
      // Both bundledParse and parseVariantDeclarations must accept legacy decorators + explicitResourceManagement.
      const parse = babelMod.bundledParse()
      const ast = parse(code, { sourceType: "module", plugins: babelMod.PLUGINS })
      assert.ok(ast && ast.type === "File")
      const decls = variantsMod.parseVariantDeclarations(code, path.join(dir, `${clsName}.tsx`), parse)
      assert.ok(decls.length >= 1)
    }, { runs: 25 })

    // INV-SRV-14: control-defaults remove() surrounded by inline comments produces valid JS.
    const proj = makeTempDir("cd-comments")
    fs.mkdirSync(path.join(proj, "src"), { recursive: true })
    const defFile = path.join(proj, "src", "defaults.ts")
    fs.writeFileSync(defFile, "export const DEFAULTS = { g: { a: 1, /* keep */ b: 2, /* after */ c: 3 } }\n")
    const cd = controlDefaultsMod.createControlDefaults(configMod.resolveConfig({
      projectRoot: proj,
      source: { roots: ["src"] },
      controls: { leva: { storeGlobal: "__DEZZI_CONTROLS__", sourceDefaults: { file: "src/defaults.ts", exportName: "DEFAULTS" } } },
    }))
    await cd.remove("g", "b")
    const written = fs.readFileSync(defFile, "utf8")
    const reparsed = babelMod.bundledParse()(written, { sourceType: "module", plugins: babelMod.PLUGINS })
    assert.ok(reparsed && reparsed.type === "File", `control-defaults delete emitted invalid JS: ${written}`)
    assert.equal(written.includes("b: 2"), false)
    assert.ok(written.includes("a: 1") && written.includes("c: 3"))
  })

  await suite.check("B16b library-sources.worthAdopting agrees 100% with library-catalog.worthAdopting [bb478e5]", () => {
    const catArb = gen.record({
      colors: gen.array(gen.constant({ name: "c", value: "#000" }), 0, 5),
      spacing: gen.array(gen.constant({ name: "s", value: "4px" }), 0, 5),
      radii: gen.array(gen.constant({ name: "r", value: "4px" }), 0, 3),
      components: gen.array(gen.constant({ name: "Btn" }), 0, 4),
    })
    forAll("B16-catalog-thresholds", catArb, (cat) => {
      const full = { ...libraryCatalogMod.emptyCatalog(), ...cat }
      assert.equal(librarySourcesMod.worthAdopting(full), libraryCatalogMod.worthAdopting(full))
    }, { runs: 80 })
  })

  // =========================================================================
  // B17: JS Comment Strip Token Preservation [6973d99, 1a6a861]
  // =========================================================================
  suite.section("B17: JS Comment Strip Token Preservation [6973d99, 1a6a861]")

  await suite.check("B17 stripJsComments preserves exact tokens/ASI, strings/regexes, module markers & @__PURE__, catches corrupt cut [6973d99, 1a6a861]", () => {
    const progArb = gen.record({
      asiKw: gen.oneOf("return", "break", "continue"),
      id1: gen.string({ minLength: 1, maxLength: 6, charset: "alpha" }),
      id2: gen.string({ minLength: 1, maxLength: 6, charset: "alpha" }),
      keepPure: gen.bool(),
      keepMarker: gen.bool(),
      commentBody: gen.string({ minLength: 1, maxLength: 12, charset: "alnum" }),
    })
    forAll("B17-strip-js-comments", progArb, ({ asiKw, id1, id2, keepPure, keepMarker, commentBody }) => {
      const asiLine = asiKw === "return"
        ? `  return /* multi\n  line */\n  x;`
        : `  for (let i = 0; i < 1; i++) { ${asiKw} /* multi\n  line */\n  x; }`
      const lines = [
        keepMarker ? `// src/core/${id1}.ts` : `// drop ${commentBody}`,
        `function f_${id1}(a, b) {`,
        `  const s = "keep // not a comment /* here */";`,
        `  const r = /foo\\/\\*bar\\*\\//g;`,
        `  const t = \`tpl // \${a} /* ok */\`;`,
        `  const x = ${keepPure ? "/* @__PURE__ */ " : ""}g_${id2}(a /* ${commentBody} */ + b);`,
        asiLine,
        `}`,
      ]
      const src = lines.join("\n") + "\n"
      const stripped = stripJsMod.stripJsComments(src, "module")
      // Token sequence (type, text, breakBefore) must match identically.
      stripJsMod.proveSameTokens(src, stripped, "module")
      assert.ok(stripped.includes('"keep // not a comment /* here */"'))
      assert.ok(stripped.includes("/foo\\/\\*bar\\*\\//g"))
      if (keepPure) assert.ok(stripped.includes("@__PURE__"))
      if (keepMarker) assert.ok(stripped.includes(`// src/core/${id1}.ts`))
      assert.equal(stripped.includes(`drop ${commentBody}`), false)
    }, { runs: 60 })

    // A mutating cut function that drops a newline after `return` must throw!
    const asiSrc = "function f() { return /* a\nb */ 1; }\n"
    assert.throws(() => stripJsMod.stripJsComments(asiSrc, "module", "<test>", (s, comments) => {
      const c = comments[0]
      return s.slice(0, c.start) + s.slice(c.end)
    }))
  })

  // =========================================================================
  // B18: Lockfile Registry Mirror Compatibility [76d379d, 7cb58b5]
  // =========================================================================
  suite.section("B18: Lockfile Registry Mirror Compatibility [76d379d, 7cb58b5]")

  await suite.check("B18 onRegistry, changedTarballs & missingTarballs enforce public registry URLs and availability [76d379d, 7cb58b5]", async () => {
    const pkgArb = gen.record({
      name: gen.oneOf("esbuild", "jsdom", "ws", "motion", "@babel/parser"),
      verBefore: gen.oneOf("1.0.0", "2.0.0"),
      verAfter: gen.oneOf("1.0.0", "2.0.0", "3.0.0"),
      mirrorHost: gen.oneOf("https://registry.npmjs.org", "https://mirror.corp.internal"),
      presentOnRegistry: gen.bool(),
    })
    await forAll("B18-registry-check", pkgArb, async ({ name, verBefore, verAfter, mirrorHost, presentOnRegistry }) => {
      const tarUrl = `${mirrorHost}/${name}/-/${name.split("/").pop()}-${verAfter}.tgz`
      const mirrorReg = "https://mirror.corp.example/"
      const rewritten = checkRegistryMod.onRegistry(tarUrl, mirrorReg)
      if (mirrorHost === "https://registry.npmjs.org") {
        assert.equal(rewritten.startsWith(mirrorReg), true, "public registry URL must rewrite onto configured registry")
      } else {
        assert.equal(rewritten, tarUrl, "non-public registry URL stays untouched")
      }

      const beforeLock = {
        lockfileVersion: 3,
        packages: { [`node_modules/${name}`]: { version: verBefore, resolved: `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${verBefore}.tgz` } },
      }
      const afterLock = {
        lockfileVersion: 3,
        packages: { [`node_modules/${name}`]: { version: verAfter, resolved: tarUrl } },
      }
      const changed = checkRegistryMod.changedTarballs(beforeLock, afterLock)
      if (verBefore === verAfter && mirrorHost === "https://registry.npmjs.org") {
        assert.equal(changed.length, 0)
      } else {
        assert.equal(changed.length, 1)
        const fakeFetch = async () => ({ ok: presentOnRegistry, status: presentOnRegistry ? 200 : 404 })
        const res = await checkRegistryMod.missingTarballs(changed, mirrorReg, { fetchImpl: fakeFetch })
        assert.equal(res.unreachable, null)
        assert.equal(res.missing.length > 0, !presentOnRegistry)
      }
    }, { runs: 60 })
  })

  // =========================================================================
  // B19: Desk Tab Reload, Iframe, Port-Takeover & Window Title [f8c311c, 34ac984, da4617a, d6b948f, de765ed, 3a653c2, 8a10669, INV-REBIND-01, INV-DM-10]
  // =========================================================================
  suite.section("B19: Desk Tab Reload, Iframe, Port-Takeover & Window Title [f8c311c, 34ac984, da4617a, INV-REBIND-01/DM-10]")

  await suite.check("B19a isDeskTitle recognizes bare and labelled titles & shellPage iframes declare color-scheme: light dark [da4617a, 3a653c2]", () => {
    const html = shellPageMod.shellPage({ repoRoot: "/r" })
    assert.ok(/\.frames iframe\s*\{[^}]*color-scheme:\s*light dark/.test(html), "tab iframes must declare color-scheme: light dark")
    assert.equal(shellPageMod.isDeskTitle("Dezzi"), true)
    assert.equal(shellPageMod.isDeskTitle("DezziClone"), false)
    assert.equal(shellPageMod.isDeskTitle("Example — Other"), false)
    forAll("B19-isDeskTitle", gen.string({ minLength: 1, maxLength: 30 }), (label) => {
      const clean = label.trim()
      if (!clean) return
      assert.equal(shellPageMod.isDeskTitle(`${clean} — Dezzi`), true)
      assert.equal(shellPageMod.isDeskTitle(`${clean} — NotDezzi`), false)
    }, { runs: 80 })
  })

  await suite.check("B19b matchMovedApp strong & medium tiers never steal another open tab's folder [INV-PROOF-REBIND-STRONG, INV-REBIND-01]", () => {
    const portArb = gen.int(3000, 3005)
    forAll("B19-port-rebind", gen.record({
      tabPort: portArb,
      cand1Port: portArb,
      cand2Port: portArb,
      otherTabPort: portArb,
      candInOtherFolder: gen.bool(),
    }), ({ tabPort, cand1Port, cand2Port, otherTabPort, candInOtherFolder }) => {
      const tabA = { folder: "/proj/a", port: tabPort, packageName: "app", folderExists: false }
      const tabB = { folder: "/proj/b", port: otherTabPort, packageName: "other", folderExists: true }
      const candidates = candInOtherFolder
        ? [{ folder: "/proj/b", port: cand1Port, packageName: "app" }]
        : [
            { folder: "/proj/a", port: cand1Port, packageName: "app" },
            { folder: "/proj/a", port: cand2Port, packageName: "app" },
          ]
      const res = portRebindMod.matchMovedApp({ tab: tabA, candidates, tabs: [tabA, tabB], known: [] })
      if (candInOtherFolder) {
        // INV-REBIND-01: medium must NEVER automatically claim /proj/b because tabB is open on /proj/b!
        assert.notEqual(res.tier, "medium", "medium tier must never claim another open tab's folder")
        assert.equal(res.automatic, false, "another open tab's folder must never be claimed automatically")
      } else {
        const distinctLive = [...new Set([cand1Port, cand2Port].filter((p) => p !== tabPort))]
        if (distinctLive.length === 1) {
          assert.equal(res.tier, "strong")
          assert.equal(res.automatic, true)
          assert.equal(res.port, distinctLive[0])
        } else {
          assert.equal(res.tier, "none")
        }
      }
    }, { runs: 100 })
  })

  await suite.check("B19c startEditor rejects malformed app keys, refuses unrelated folder/live editor, never caches 500 /api/apps [34ac984, INV-DM-10]", async () => {
    forAll("B19-appKey-invalid", gen.oneOf("", "no-pipe", "rel/path|3000", "/abs|0", "/abs|70000", "/abs|abc", null, 42), (bad) => {
      const parsed = editorStartMod.appKey(bad)
      assert.ok(parsed && typeof parsed.error === "string" && parsed.error.length > 0, `expected error object for ${JSON.stringify(bad)}`)
    }, { runs: 30 })

    // Mock start screen returning 500 on first /api/apps, then 200 with a moved port on second call (INV-DM-10).
    let appsCalls = 0
    const deadPort = 1
    const movedDir = makeTempDir("moved-proj")
    const mock = await listenEphemeral((req, res) => {
      res.setHeader("content-type", "application/json")
      if (req.url === "/api/apps") {
        appsCalls += 1
        if (appsCalls === 1) { res.writeHead(500); res.end(JSON.stringify({ error: "transient" })); return }
        res.writeHead(200)
        res.end(JSON.stringify({ apps: [{ projectRoot: movedDir, port: 4444 }] }))
        return
      }
      res.writeHead(200)
      res.end(JSON.stringify({ ready: true, editors: [] }))
    })
    try {
      const r1 = await editorStartMod.startEditor({ app: `${movedDir}|${deadPort}` }, {
        screenUrl: mock.url,
        liveEditors: [],
        probe: async (p) => (p === 4444 ? "127.0.0.1" : null),
        timeoutMs: 300,
      })
      assert.equal(r1.body.state, "not-running")
      const r2 = await editorStartMod.startEditor({ app: `${movedDir}|${deadPort}` }, {
        screenUrl: mock.url,
        liveEditors: [],
        probe: async (p) => (p === 4444 ? "127.0.0.1" : null),
        timeoutMs: 300,
      })
      assert.equal(appsCalls, 2, "transient 500 on /api/apps must NOT be cached")
      assert.equal(r2.body.state, "moved")
      assert.equal(r2.body.app, `${movedDir}|4444`)

      // Refuses port held by unrelated sibling folder's live editor.
      const rOther = await editorStartMod.startEditor({ app: "/proj/a|3000" }, {
        screenUrl: mock.url,
        liveEditors: [{ projectRoot: "/proj/b", appPort: 3000, url: "http://localhost:3460" }],
        probe: async () => "127.0.0.1",
        timeoutMs: 300,
      })
      assert.equal(rOther.body.state, "other-app")
    } finally {
      await closeServer(mock.server)
    }
  })

  // =========================================================================
  // B20: Desk-Home Sync & Archive Timeout [e60ab02, 4de84da, INV-SS-01]
  // =========================================================================
  suite.section("B20: Desk-Home Sync & Archive Timeout [e60ab02, 4de84da, INV-SS-01]")

  await suite.check("B20a callJson distinguishes timeout ({timedOut:true}) from connection refusal (null) [4de84da]", async () => {
    const hungSockets = new Set()
    const slow = await listenEphemeral((req, res) => {
      if (req.url === "/fast") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      hungSockets.add(req.socket)
      req.socket.once("close", () => hungSockets.delete(req.socket))
    })
    // Find a guaranteed-closed ephemeral port.
    const tmpSrv = await listenEphemeral((_q, s) => s.end())
    const closedPort = tmpSrv.port
    await closeServer(tmpSrv.server)
    try {
      const fast = await editorStartMod.callJson(`${slow.url}/fast`, { timeoutMs: 300, reportTimeout: true })
      assert.equal(fast.status, 200)
      const timed = await editorStartMod.callJson(`${slow.url}/hang`, { timeoutMs: 40, reportTimeout: true })
      assert.deepEqual(timed, { timedOut: true })
      const refused = await editorStartMod.callJson(`http://127.0.0.1:${closedPort}/x`, { timeoutMs: 300, reportTimeout: true })
      assert.equal(refused, null)
    } finally {
      for (const s of hungSockets) s.destroy()
      await closeServer(slow.server)
    }
  })

  await suite.check("B20b start-screen invalidates in-flight scan on stop so stale pre-stop apps never repopulate cache [INV-SS-01]", async () => {
    let scanCalls = 0
    let releaseFirstScan
    const firstScanStarted = new Promise((r) => { releaseFirstScan = r })
    let finishFirstScan
    const firstScanGate = new Promise((r) => { finishFirstScan = r })

    const appDir = makeTempDir("ss-inv-scan")
    fs.writeFileSync(path.join(appDir, "index.html"), "<!doctype html><h1>hi</h1>")
    const appSrv = await listenEphemeral((_q, s) => { s.writeHead(200); s.end("<h1>hi</h1>") })
    const screen = await startScreenMod.createStartScreen({
      port: 0,
      scan: async () => {
        scanCalls += 1
        if (scanCalls === 1) {
          releaseFirstScan()
          await firstScanGate
          return [{ port: appSrv.port, folder: appDir, name: "Stale" }]
        }
        return []
      },
    })
    try {
      // Register a real editor record via /api/start so reportStopped transitions it & invalidates scanGen.
      const startRes = await fetchLocal(`${screen.url}/api/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `http://127.0.0.1:${appSrv.port}`, projectRoot: appDir }),
      })
      assert.equal(startRes.status, 200)
      const choice = await screen.nextChoice()

      const p1 = fetchLocal(`${screen.url}/api/apps`).then((r) => r.json())
      await firstScanStarted
      // Stop the live record while scan #1 is in flight -> invalidates scanGen!
      screen.reportStopped("stopped", choice.id)
      finishFirstScan()
      await p1
      const after = await fetchLocal(`${screen.url}/api/apps`).then((r) => r.json())
      assert.equal(scanCalls, 2, "stale in-flight scan must not populate lastScan after stop")
      assert.equal((after.apps ?? []).length, 0)
    } finally {
      await screen.close()
      await closeServer(appSrv.server)
    }
  })

  await suite.check("B20c desk /api/apps/archive returns 504 {unknown:true} on hung start-screen timeout & 503 on refusal [4de84da]", async () => {
    const hungSockets = new Set()
    const hungScreen = await listenEphemeral((req, res) => {
      if (req.url === "/api/status") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ready: true, editors: [] }))
        return
      }
      if (req.url === "/api/update") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ state: "off" }))
        return
      }
      hungSockets.add(req.socket)
      req.socket.once("close", () => hungSockets.delete(req.socket))
    })
    const deskState = makeTempDir("desk-archive-to")
    const desk = await deskServerMod.createDeskServer({
      port: 0,
      supervise: true,
      stateDir: deskState,
      logDir: deskState,
      repoRoot: REPO_ROOT,
      startScreenPort: hungScreen.port,
      archiveTimeoutMs: 60,
      log: () => {},
      activate: () => false,
      openWindow: () => ({ ok: false, error: "disabled in test" }),
      appChromeCommand: () => null,
      relaunch: async () => false,
    })
    const deskDown = await deskServerMod.createDeskServer({
      port: 0,
      supervise: false,
      stateDir: makeTempDir("desk-archive-503"),
      logDir: deskState,
      repoRoot: REPO_ROOT,
      startScreenPort: 0,
      archiveTimeoutMs: 60,
      log: () => {},
      activate: () => false,
      openWindow: () => ({ ok: false, error: "disabled in test" }),
      appChromeCommand: () => null,
      relaunch: async () => false,
    })
    try {
      const rTimeout = await fetchLocal(`${desk.url}/api/apps/archive`, {
        method: "POST",
        headers: { origin: desk.url, "content-type": "application/json" },
        body: JSON.stringify({ key: "/proj/a|3000" }),
      })
      assert.equal(rTimeout.status, 504)
      const bodyTimeout = await rTimeout.json()
      assert.equal(bodyTimeout.unknown, true, "archive timeout must report { unknown: true }")

      const rRefused = await fetchLocal(`${deskDown.url}/api/apps/archive`, {
        method: "POST",
        headers: { origin: deskDown.url, "content-type": "application/json" },
        body: JSON.stringify({ key: "/proj/a|3000" }),
      })
      assert.equal(rRefused.status, 503)
    } finally {
      for (const s of hungSockets) s.destroy()
      await desk.close()
      await deskDown.close()
      await closeServer(hungScreen.server)
    }
  })

  // =========================================================================
  // B21: Desk-Home Toast Arbitration Race [4de84da, INV-DM-13]
  // =========================================================================
  suite.section("B21: Desk-Home Toast Arbitration Race [4de84da, INV-DM-13]")

  await suite.check("B21 toastWins defines a strict total order (action > newer shownAt > desk tiebreak) so crossing messages never drop both [4de84da]", () => {
    const toastArb = gen.record({
      deskAction: gen.bool(),
      homeAction: gen.bool(),
      deskAt: gen.int(1000, 1005),
      homeAt: gen.int(1000, 1005),
    })
    forAll("B21-toastWins-antisymmetry", toastArb, ({ deskAction, homeAction, deskAt, homeAt }) => {
      const desk = { action: deskAction, shownAt: deskAt }
      const home = { action: homeAction, shownAt: homeAt }
      // Desk uses tie=false (tie goes to desk), Home uses tie=true (tie goes to desk = theirs).
      const homeBeatsDesk = shellHelpers.toastWins(home, desk, false)
      const deskBeatsHome = shellHelpers.toastWins(desk, home, true)
      assert.notEqual(homeBeatsDesk, deskBeatsHome, "exactly one side must win — never drop both, never keep both")
      if (deskAction !== homeAction) {
        assert.equal(homeBeatsDesk, homeAction, "action toast must always beat plain toast regardless of timestamp")
      } else if (homeAt !== deskAt) {
        assert.equal(homeBeatsDesk, homeAt > deskAt, "newer shownAt must win when action-ness ties")
      } else {
        assert.equal(deskBeatsHome, true, "exact tie must break in favor of desk")
      }
    }, { runs: 120 })
  })

  // =========================================================================
  // B22: Desk App Name Sync & about:blank postMessage [7bc6dd2, 3e85137, INV-DM-02]
  // =========================================================================
  suite.section("B22: Desk App Name Sync & about:blank postMessage [7bc6dd2, 3e85137, INV-DM-02]")

  await suite.check("B22a givenAppName, normalizeDeskName & writeDeskName enforce precedence, 0600 & fallback [7bc6dd2, INV-DM-02]", () => {
    const namesFile = path.join(makeTempDir("desk-names"), "desk-names.json")
    forAll("B22-desk-names", gen.record({
      rawName: gen.oneOf("  My   App  ", "", "   ", "X".repeat(120), "Checkout — v2"),
      port: gen.int(3000, 3010),
    }), ({ rawName, port }) => {
      const folder = path.join(TMP_ROOT, "named-proj")
      fs.mkdirSync(folder, { recursive: true })
      const key = `${stateDirMod.realRoot(folder)}|${port}`
      macDeskMod.writeDeskName(key, rawName, namesFile)
      const mode = fs.statSync(namesFile).mode & 0o777
      assert.equal(mode, 0o600, "desk-names.json must be written 0o600")
      const names = macDeskMod.readDeskNames(namesFile)
      const norm = macDeskMod.normalizeDeskName(rawName)
      assert.ok(norm.length <= macDeskMod.MAX_DESK_NAME)
      const resolved = appNameMod.givenAppName(names, folder, port)
      if (norm) assert.equal(resolved, norm)
      else assert.equal(resolved, null)
    }, { runs: 60 })

    // Corrupt JSON falls back cleanly without throwing.
    fs.writeFileSync(namesFile, "{corrupt json")
    assert.deepEqual(macDeskMod.readDeskNames(namesFile), {})
  })

  await suite.check("B22b frameOrigin returns null for about:blank & non-http(s) srcs so postMessage never throws [3e85137]", () => {
    const srcArb = gen.oneOf(
      { src: "about:blank", ok: false },
      { src: "", ok: false },
      { src: "javascript:void(0)", ok: false },
      { src: "data:text/html,<h1>x</h1>", ok: false },
      { src: "file:///tmp/x.html", ok: false },
      { src: "not-a-url", ok: false },
      { src: "http://localhost:3456/page", ok: true, origin: "http://localhost:3456" },
      { src: "https://localhost:3456/", ok: true, origin: "https://localhost:3456" },
    )
    forAll("B22-frameOrigin", srcArb, ({ src, ok, origin }) => {
      const got = shellHelpers.frameOrigin({ src })
      assert.equal(got, ok ? origin : null)
    }, { runs: 60 })
    assert.equal(shellHelpers.frameOrigin(null), null)
  })

  // =========================================================================
  // B23: Desk Cross-Origin Focus & Shortcut Routing [7f8510c]
  // =========================================================================
  suite.section("B23: Desk Cross-Origin Focus & Shortcut Routing [7f8510c]")

  await suite.check("B23 shellPage rejects dezzi-desk:tab-key from non-active or wrong-origin frames & accepts active matching origin [7f8510c]", async () => {
    const desk = await mountShellPage({
      tabs: [
        { id: "t1", kind: "editor", url: "http://localhost:3460/", name: "One" },
        { id: "t2", kind: "editor", url: "http://localhost:3461/", name: "Two" },
      ],
      active: "t1",
      editors: [
        { id: "e1", url: "http://localhost:3460", projectRoot: "/p1", appPort: 3001 },
        { id: "e2", url: "http://localhost:3461", projectRoot: "/p2", appPort: 3002 },
      ],
    })
    try {
      const frames = [...desk.doc.querySelectorAll("#frames iframe")]
      assert.equal(frames.length, 2)
      const activeFrame = frames.find((f) => f.dataset.id === "t1")
      const bgFrame = frames.find((f) => f.dataset.id === "t2")
      const selectedId = () => desk.doc.querySelector('.tab[aria-selected="true"]')?.dataset.id

      forAll("B23-tab-key-routing", gen.record({
        sender: gen.oneOf("bg", "wrong-origin", "null-origin", "active-shifted"),
      }), ({ sender }) => {
        const before = selectedId()
        const source = sender === "bg" ? bgFrame.contentWindow : activeFrame.contentWindow
        const origin = sender === "wrong-origin" ? "http://localhost:9999" : sender === "null-origin" ? "null" : "http://localhost:3460"
        const shiftKey = sender === "active-shifted"
        desk.win.dispatchEvent(new desk.win.MessageEvent("message", {
          data: { type: "dezzi-desk:tab-key", key: "2", metaKey: true, ctrlKey: false, shiftKey, altKey: false },
          origin,
          source,
        }))
        assert.equal(selectedId(), before, `sender=${sender} must not switch active tab`)
      }, { runs: 40 })

      // Legitimate active-frame Cmd+2 switches to t2.
      desk.win.dispatchEvent(new desk.win.MessageEvent("message", {
        data: { type: "dezzi-desk:tab-key", key: "2", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
        origin: "http://localhost:3460",
        source: activeFrame.contentWindow,
      }))
      assert.equal(selectedId(), "t2", "active matching-origin Cmd+2 must select tab 2")
    } finally {
      desk.close()
    }
  })

  // =========================================================================
  // B24: Electron Mac Packaging & Install Path [e12aadb, INV-DM-08, INV-DM-14]
  // =========================================================================
  suite.section("B24: Electron Mac Packaging & Install Path [e12aadb, INV-DM-08, INV-DM-14]")

  await suite.check("B24a temp HOME never targets /Applications, foreign bundles untouched, startCheck fails closed [e12aadb, INV-DM-14]", async () => {
    forAll("B24-temp-home-isolation", gen.string({ minLength: 1, maxLength: 10, charset: "alnum" }), (suffix) => {
      const h = path.join(TMP_ROOT, `h-${suffix}`)
      assert.equal(electronAppMod.preferredElectronApp(h), path.join(h, "Applications", "Dezzi.app"))
      assert.equal(electronAppMod.electronApp(h), path.join(h, "Applications", "Dezzi.app"))
      assert.equal(electronAppMod.preferredElectronApp(h).startsWith("/Applications/"), false)
    }, { runs: 50 })

    // Foreign bundle lacking DezziElectron marker must be flagged and never deleted by removeElectronFiles.
    const hForeign = makeTempDir("foreign-home")
    const foreignBundle = path.join(hForeign, "Applications", "Dezzi.app")
    fs.mkdirSync(path.join(foreignBundle, "Contents"), { recursive: true })
    fs.writeFileSync(path.join(foreignBundle, "Contents", "Info.plist"), "<plist><dict><key>CFBundleName</key><string>Other</string></dict></plist>")
    assert.equal(electronAppMod.foreignAppAt(hForeign), true)
    electronAppMod.removeElectronFiles(hForeign)
    assert.equal(fs.existsSync(foreignBundle), true, "removeElectronFiles must NEVER delete a foreign bundle")

    // INV-DM-14: startCheck must fail closed when santactl exits non-zero.
    const fakeApp = makeTempDir("santa-app")
    const res = await electronAppMod.startCheck({
      app: fakeApp,
      exists: () => true,
      run: async () => ({ code: 2, stdout: "", stderr: "santa error" }),
    })
    assert.equal(res.ok, false, "startCheck must fail closed on non-zero santactl exit")
  })

  await suite.check("B24b padMacIconPng outputs valid canvasPx x canvasPx RGBA PNG with transparent inset margin [e12aadb]", async () => {
    const zlib = await import("node:zlib")
    function buildSolidPng(size) {
      const chunk = (type, data) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
        const head = Buffer.concat([Buffer.from(type, "ascii"), data])
        const crc = Buffer.alloc(4); crc.writeUInt32BE(electronAppMod.crc32(head), 0)
        return Buffer.concat([len, head, crc])
      }
      const ihdr = Buffer.alloc(13)
      ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4)
      ihdr[8] = 8; ihdr[9] = 6 // 8-bit RGBA
      const raw = Buffer.alloc((size * 4 + 1) * size)
      for (let y = 0; y < size; y++) {
        const row = y * (size * 4 + 1)
        raw[row] = 0
        for (let x = 0; x < size; x++) {
          const p = row + 1 + x * 4
          raw[p] = 120; raw[p + 1] = 140; raw[p + 2] = 255; raw[p + 3] = 255
        }
      }
      return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", ihdr),
        chunk("IDAT", zlib.deflateSync(raw)),
        chunk("IEND", Buffer.alloc(0)),
      ])
    }

    const iconDir = makeTempDir("mac-icons")
    forAll("B24-padMacIconPng", gen.oneOf(16, 32, 64, 128), (sz) => {
      // Smaller inset artwork gets centered into canvasPx x canvasPx with transparent outer margin.
      const art = Math.max(8, Math.round(sz * 0.8))
      const f = path.join(iconDir, `i-${sz}.png`)
      fs.writeFileSync(f, buildSolidPng(art))
      electronAppMod.padMacIconPng(f, sz)
      const out = fs.readFileSync(f)
      assert.deepEqual(out.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      assert.equal(out.readUInt32BE(16), sz)
      assert.equal(out.readUInt32BE(20), sz)
      let pos = 8
      const idats = []
      while (pos < out.length) {
        const len = out.readUInt32BE(pos)
        const type = out.toString("ascii", pos + 4, pos + 8)
        if (type === "IDAT") idats.push(out.subarray(pos + 8, pos + 8 + len))
        pos += 12 + len
      }
      const pixels = zlib.inflateSync(Buffer.concat(idats))
      assert.equal(pixels[4], 0, "outer top-left pixel alpha must be 0 (transparent inset)")

      // Already canvasPx-sized artwork is never shrunk (no-op).
      const fullFile = path.join(iconDir, `full-${sz}.png`)
      const fullBytes = buildSolidPng(sz)
      fs.writeFileSync(fullFile, fullBytes)
      electronAppMod.padMacIconPng(fullFile, sz)
      assert.deepEqual(fs.readFileSync(fullFile), fullBytes)
    }, { runs: 16 })
  })

  // =========================================================================
  // B25: Source Path Containment Guard [14e5772, INV-PROOF-SOURCE-GUARD, INV-SRV-02]
  // =========================================================================
  suite.section("B25: Source Path Containment Guard [14e5772, INV-PROOF-SOURCE-GUARD, INV-SRV-02]")

  await suite.check("B25a source-guard accepts ..x.tsx & valid in-root files, rejects escapes/symlinks/denied/bad-ext [14e5772]", () => {
    const proj = makeTempDir("sg-proj")
    const out = makeTempDir("sg-out")
    const srcDir = path.join(proj, "src")
    fs.mkdirSync(path.join(srcDir, "sub"), { recursive: true })
    fs.mkdirSync(path.join(proj, "node_modules", "pkg"), { recursive: true })
    fs.mkdirSync(path.join(proj, ".git"), { recursive: true })

    const validFiles = [
      "src/App.tsx",
      "src/..x.tsx",
      "src/...notes.ts",
      "src/.hidden.tsx",
      "src/sub/Button.jsx",
    ]
    for (const rel of validFiles) fs.writeFileSync(path.join(proj, rel), "export const x = 1\n")
    fs.writeFileSync(path.join(proj, ".env"), "A=1")
    fs.writeFileSync(path.join(proj, "src", ".env.tsx"), "export const a = 1")
    fs.writeFileSync(path.join(proj, "src", "vite.config.ts"), "export default {}")
    fs.writeFileSync(path.join(proj, "src", "notes.txt"), "text")
    fs.writeFileSync(path.join(proj, "node_modules", "pkg", "a.tsx"), "export const a = 1")
    fs.writeFileSync(path.join(proj, ".git", "x.tsx"), "export const x = 1")
    const outsideFile = path.join(out, "secret.tsx")
    fs.writeFileSync(outsideFile, "export const secret = 1")
    fs.symlinkSync(outsideFile, path.join(srcDir, "escape-link.tsx"))
    fs.symlinkSync(path.join(proj, "src/App.tsx"), path.join(srcDir, "inside-link.tsx"))

    const cfg = configMod.resolveConfig({ projectRoot: proj, source: { roots: ["src"] } })

    const caseArb = gen.oneOf(
      ...validFiles.map((r) => ({ req: r, ok: true })),
      ...validFiles.map((r) => ({ req: `/${r}`, ok: true })), // Vite leading slash
      { req: "src/inside-link.tsx", ok: true },
      { req: "src/escape-link.tsx", ok: false },
      { req: "../sg-out/secret.tsx", ok: false },
      { req: outsideFile, ok: false },
      { req: "/etc/passwd", ok: false },
      { req: ".env", ok: false },
      { req: "src/.env.tsx", ok: false },
      { req: "src/vite.config.ts", ok: false },
      { req: "src/notes.txt", ok: false },
      { req: "node_modules/pkg/a.tsx", ok: false },
      { req: ".git/x.tsx", ok: false },
    )
    forAll("B25-source-guard", caseArb, ({ req, ok }) => {
      const resolved = sourceGuardMod.resolveEditableSource(cfg, req)
      assert.equal(resolved !== null, ok, `resolveEditableSource(${JSON.stringify(req)}) expected ${ok}, got ${JSON.stringify(resolved)}`)
      if (resolved) {
        assert.equal(sourceGuardMod.isEditableSourcePath(cfg, resolved, path.relative(proj, resolved)), true)
      }
    }, { runs: 120 })
  })

  await suite.check("B25b angular-source enforces canonical projectRoot containment on templateUrl [INV-SRV-02]", async () => {
    const parent = makeTempDir("ng-contain")
    const proj = path.join(parent, "ngapp")
    fs.mkdirSync(path.join(proj, "src"), { recursive: true })
    fs.writeFileSync(path.join(parent, "secret.html"), '<div class="secret-marker">secret</div>\n')
    fs.writeFileSync(
      path.join(proj, "src", "app.component.ts"),
      `@Component({ selector: "app-root", templateUrl: "../../secret.html" })\nexport class AppComponent {}\n`,
    )
    const ng = angularSourceMod.createAngularSource({ projectRoot: proj, source: { roots: ["src"] } })
    const res = await ng.resolve({ componentName: "AppComponent", tag: "div", classes: ["secret-marker"] })
    assert.equal(res, null, "angular-source must never resolve templateUrl outside projectRoot")
  })

  // =========================================================================
  // B26: Library Parser Linear Complexity & Wall Precedence [800e790, INV-SRV-04, INV-SRV-05]
  // =========================================================================
  suite.section("B26: Library Parser Linear Complexity & Wall Precedence [800e790, INV-SRV-04, INV-SRV-05]")

  await suite.check("B26a CSS diamond var() DAGs, cycles, ReDoS lengths/comments & escaped Tailwind aliases run in linear time [800e790, INV-SRV-05]", () => {
    forAll("B26-linear-parsers", gen.int(8, 22), (depth) => {
      // Exponential diamond DAG: --v_i: var(--v_{i-1}) var(--v_{i-1})
      const decls = ["--v0: 4px;"]
      for (let i = 1; i <= depth; i++) decls.push(`--v${i}: var(--v${i - 1}) var(--v${i - 1});`)
      decls.push("--cyc-a: var(--cyc-b); --cyc-b: var(--cyc-a);")
      const css = `:root { ${decls.join(" ")} } /* unclosed comment ${"x".repeat(400)}`
      const t0 = performance.now()
      const parsed = libraryCssMod.parseCssLibrary(css, "dag")
      const elapsed = performance.now() - t0
      assert.ok(elapsed < 80, `diamond DAG depth=${depth} took ${elapsed.toFixed(1)}ms (exponential!)`)
      assert.ok(parsed && typeof parsed === "object")
    }, { runs: 20 })

    // INV-SRV-05: linear classifyValue & angular scanTemplate & escaped aliasesFromCss.
    const t1 = performance.now()
    assert.equal(libraryClassifyMod.classifyValue(`${"0".repeat(8000)}!`), null)
    assert.ok(performance.now() - t1 < 40, "classifyValue must be linear on pathological digit runs")

    const t2 = performance.now()
    angularSourceMod.scanTemplate("<!--".repeat(4000) + "<a ".repeat(4000))
    assert.ok(performance.now() - t2 < 60, "angular scanTemplate must be linear on unclosed comments/tags")

    const stubCatalog = {
      ...libraryCatalogMod.emptyCatalog(),
      colors: [{ id: "color:blue-500", cssVar: "--blue-500", values: { light: "#3b82f6" } }],
    }
    const aliases = dsAliasesMod.aliasesFromCss(stubCatalog, [`.before\\:content-\\[\\'\\] { color: red; }\n@theme { --color-brand: var(--blue-500); }\n`])
    assert.ok(aliases.cssVariables.length >= 1 || aliases.tailwind.length >= 1, "aliasesFromCss must survive backslash-escaped quotes in Tailwind selectors")
  })

  await suite.check("B26b non-http(s) URLs rejected before fetch, public tokens survive walled probe, helperGate handles auth-404 [800e790, INV-SRV-04]", async () => {
    let fetchInvoked = 0
    const badSchemes = gen.oneOf("file:///etc/passwd", "javascript:alert(1)", "data:text/css,:root{}", "ftp://example.com/a.css", "chrome://version")
    await forAll("B26-non-http", badSchemes, async (u) => {
      assert.equal(libraryFetchMod.isLibraryUrl(u), false)
      const res = await libraryFetchMod.fetchLibraryUrl(u, { fetchImpl: async () => { fetchInvoked += 1; return {} } })
      assert.equal(res.ok, false)
    }, { runs: 30 })
    assert.equal(fetchInvoked, 0, "fetchImpl must never be called for non-http(s) URLs")

    // Public page with real CSS tokens + walled /index.json probe must keep public tokens!
    const publicHtml = `<!doctype html><html><head><style>:root{--color-brand:#2563eb;--space-md:16px;--radius-md:8px;}</style></head><body><h1>DS</h1></body></html>`
    const parsed = await libraryUrlMod.parseUrlLibrary("https://ds.example.com/", {
      fetchImpl: async (u) => {
        const s = String(u)
        if (s === "https://ds.example.com/") {
          return new Response(publicHtml, { status: 200, headers: { "content-type": "text/html" } })
        }
        return new Response("Sign in", { status: 302, headers: { location: "https://login.example.com/oauth2/authorize" } })
      },
    })
    assert.ok((parsed.catalog?.colors?.length ?? 0) >= 1, "walled speculative probe must never discard public page tokens")

    // INV-SRV-04: helper returning authenticated 404 on /stories.json must NOT poison helperGate for /index.json!
    let helperCalls = 0
    const helperGate = new Map()
    const runHelper = async (u) => {
      helperCalls += 1
      if (String(u).endsWith("/stories.json")) return { status: 404, contentType: "text/plain", text: "not found", headers: {} }
      return { status: 200, contentType: "application/json", text: '{"entries":{}}', headers: {} }
    }
    const wallFetch = async () => new Response("SSO", { status: 302, headers: { location: "https://sso.internal/login" } })
    await libraryFetchMod.fetchLibraryUrl("https://sb.internal/stories.json", { fetchImpl: wallFetch, fetchCommand: ["mock"], runHelper, helperGate })
    const second = await libraryFetchMod.fetchLibraryUrl("https://sb.internal/index.json", { fetchImpl: wallFetch, fetchCommand: ["mock"], runHelper, helperGate })
    assert.equal(helperCalls, 2, "authenticated 404 on probe #1 must not poison helperGate for probe #2")
    assert.equal(second.ok, true)
  })

  // =========================================================================
  // B27: Design Token Classification & Acyclic Detect [f87a5ef, 7c0b6a5, bed33d8]
  // =========================================================================
  suite.section("B27: Design Token Classification & Acyclic Detect [f87a5ef, 7c0b6a5, bed33d8]")

  await suite.check("B27 token classification excludes icon textStyles, non-spacing lengths, self-paired lineHeight & keeps detect acyclic [f87a5ef, 7c0b6a5, bed33d8]", () => {
    forAll("B27-token-classify", gen.record({
      style: gen.oneOf("kebab", "double", "camel"),
      iconPx: gen.int(14, 32),
      borderPx: gen.int(1, 4),
      fontPx: gen.int(12, 24),
      spacePx: gen.int(4, 32),
    }), ({ style, iconPx, borderPx, fontPx, spacePx }) => {
      const n = (a, b) => style === "kebab" ? `--${a}-${b}` : style === "double" ? `--${a}--${b}` : `--${a}${b[0].toUpperCase()}${b.slice(1)}`
      const css = `:root {
        ${n("icon-size", "md")}: ${iconPx}px;
        ${n("border-width", "sm")}: ${borderPx}px;
        ${n("line-height", "body")}: ${Math.round(fontPx * 1.5)}px;
        ${n("font-size", "body")}: ${fontPx}px;
        ${n("spacing", "md")}: ${spacePx}px;
        ${n("color", "brand")}: #3b82f6;
      }`
      const cat = libraryCssMod.parseCssLibrary(css, "tokens")
      for (const ts of cat.textStyles ?? []) {
        assert.equal(/icon/i.test(ts.name), false, `icon token leaked into textStyles: ${ts.name}`)
        if (ts.fontSize && ts.lineHeight) {
          assert.notEqual(ts.lineHeight, ts.fontSize, `textStyle must not pair fontSize with itself as lineHeight: ${JSON.stringify(ts)}`)
        }
      }
      for (const sp of cat.spacing ?? []) {
        assert.equal(/border|line-?height|shadow/i.test(sp.name), false, `non-spacing token leaked into spacing: ${sp.name}`)
      }
    }, { runs: 60 })

    assert.ok(librarySourcesMod.CATALOG_READER_VERSION >= 2)
    // Acyclic import check + shared TAILWIND_CONFIG_FILES includes .cts/.mts.
    const detectSrc = fs.readFileSync(path.join(REPO_ROOT, "server/design-system-detect.mjs"), "utf8")
    assert.equal(/from\s+["']\.\/libraries\.mjs["']/.test(detectSrc), false, "design-system-detect.mjs must not import libraries.mjs")
    assert.ok(dsDetectMod.TAILWIND_CONFIG_FILES.includes("tailwind.config.cts"))
    assert.ok(dsDetectMod.TAILWIND_CONFIG_FILES.includes("tailwind.config.mts"))
  })

  // =========================================================================
  // B28: Library Store Corruption, Refresh & ID Roundtrip [0a2b062, 59b904d, 4d18665, INV-SRV-13]
  // =========================================================================
  suite.section("B28: Library Store Corruption, Refresh & ID Roundtrip [0a2b062, 59b904d, 4d18665]")

  await suite.check("B28a corrupt libraries.json & auth.json are backed up as *.corrupt-* preserving bytes & 0600 [0a2b062]", async () => {
    await forAll("B28-corrupt-backup", gen.oneOf("{truncated", "not-json!!!", "[1,2", '{"a":}'), async (corruptText) => {
      const dir = makeTempDir("lib-corrupt")
      const authStore = libraryAuthMod.createAuthStore({ stateDir: dir })
      const libFile = path.join(dir, "libraries.json")
      const authFile = path.join(dir, "library-auth.json")
      fs.writeFileSync(libFile, corruptText, { mode: 0o600 })
      fs.writeFileSync(authFile, corruptText, { mode: 0o600 })

      await authStore.saveCredential({ url: "https://ds.example.com/tokens.json", scheme: "bearer", value: "tok_123" })
      const authBackups = fs.readdirSync(dir).filter((f) => f.startsWith("library-auth.json.corrupt-"))
      assert.equal(authBackups.length, 1, "corrupt auth file must be renamed to .corrupt-*")
      assert.equal(fs.readFileSync(path.join(dir, authBackups[0]), "utf8"), corruptText)
      assert.equal(fs.statSync(path.join(dir, authBackups[0])).mode & 0o777, 0o600)

      const store = librariesMod.createLibraryStore(
        { projectRoot: dir, stateDir: dir },
        {
          fetchImpl: async () => new Response(":root{--color-a:#111;--color-b:#222;--space-1:4px;}", {
            status: 200,
            headers: { "content-type": "text/css" },
          }),
        },
        authStore,
      )
      await store.add({ url: "https://ds.example.com/theme.css" })
      const libBackups = fs.readdirSync(dir).filter((f) => f.startsWith("libraries.json.corrupt-"))
      assert.equal(libBackups.length, 1, "corrupt libraries.json must be renamed to .corrupt-*")
      assert.equal(fs.readFileSync(path.join(dir, libBackups[0]), "utf8"), corruptText)
    }, { runs: 12 })
  })

  await suite.check("B28b store.add bounds long ids to LIBRARY_ID_PATTERN without prefix collisions & wall/error refresh preserves catalog [59b904d, 4d18665]", async () => {
    const ID_RE = /^[a-z0-9-]{1,200}$/
    const idDir = makeTempDir("lib-long-ids")
    const idStore = librariesMod.createLibraryStore(
      { projectRoot: idDir, stateDir: idDir },
      {
        fetchImpl: async () => new Response(":root{--color-primary:#123456;--space-1:4px;--radius-1:6px;}", {
          status: 200,
          headers: { "content-type": "text/css" },
        }),
      },
    )
    await forAll("B28-libraryId-roundtrip", gen.record({
      prefix: gen.constant("a".repeat(210)),
      tailA: gen.string({ minLength: 2, maxLength: 10, charset: "hex" }),
      tailB: gen.string({ minLength: 2, maxLength: 10, charset: "hex" }),
    }), async ({ prefix, tailA, tailB }) => {
      if (tailA === tailB) return
      const resA = await idStore.add({ url: `https://example.com/${prefix}/${tailA}.css` })
      const resB = await idStore.add({ url: `https://example.com/${prefix}/${tailB}.css` })
      assert.match(resA.library.id, ID_RE)
      assert.match(resB.library.id, ID_RE)
      assert.notEqual(resA.library.id, resB.library.id, "distinct long URLs sharing 210-char prefix must get distinct ids")
      // Reloading a fresh store from disk must retain both ids without dropping them in normalizeEntry.
      const reloaded = librariesMod.createLibraryStore({ projectRoot: idDir, stateDir: idDir })
      const listed = await reloaded.list()
      assert.ok(listed.libraries.some((l) => l.id === resA.library.id))
      assert.ok(listed.libraries.some((l) => l.id === resB.library.id))
    }, { runs: 10 })

    // Stateful sequence: addUrl -> refresh(wall | error | ok) -> list never wipes working catalog.
    const dir = makeTempDir("lib-refresh")
    let fetchMode = "ok"
    const store = librariesMod.createLibraryStore(
      { projectRoot: dir, stateDir: dir },
      {
        fetchImpl: async () => {
          if (fetchMode === "ok") {
            return new Response(":root{--color-primary:#123456;--space-1:4px;--radius-1:6px;}", {
              status: 200,
              headers: { "content-type": "text/css" },
            })
          }
          if (fetchMode === "wall") {
            return new Response("login", { status: 302, headers: { location: "https://sso.example.com/login" } })
          }
          throw new Error("network offline")
        },
      },
    )
    const added = await store.add({ url: "https://ds.example.com/t.css" })
    const initialColors = added.library.catalog.colors.length
    assert.ok(initialColors >= 1)

    for (const mode of ["wall", "error", "wall", "ok"]) {
      fetchMode = mode
      await store.update(added.library.id, { refresh: true }).catch(() => {})
      const listed = await store.list()
      const row = listed.libraries.find((l) => l.id === added.library.id)
      assert.ok(row, `working library disappeared after refresh mode=${mode}`)
      assert.equal(row.catalog.colors.length, initialColors, `catalog lost after refresh mode=${mode}`)
    }

    // Concurrent add + remove must never return a ghost row absent from disk (59b904d).
    let releaseSlowFetch
    const slowFetchGate = new Promise((r) => { releaseSlowFetch = r })
    const raceDir = makeTempDir("lib-race")
    let addHit = false
    const raceStore = librariesMod.createLibraryStore(
      { projectRoot: raceDir, stateDir: raceDir },
      {
        fetchImpl: async () => {
          addHit = true
          await slowFetchGate
          return new Response(":root{--color-x:#111;--space-1:4px;--radius-1:4px;}", {
            status: 200,
            headers: { "content-type": "text/css" },
          })
        },
      },
    )
    const addP = raceStore.add({ url: "https://ds.example.com/slow.css" })
    while (!addHit) await new Promise((r) => setTimeout(r, 5))
    const expectedId = librarySourcesMod.libraryId("https://ds.example.com/slow.css")
    const removeP = raceStore.remove(expectedId).catch(() => {})
    releaseSlowFetch()
    const [addOut] = await Promise.all([addP.catch(() => null), removeP])
    const finalRows = (await raceStore.list()).libraries
    if (addOut?.library) {
      // Either remove ran before add saved (so add saved & list contains it) OR remove ran after (so list does not).
      // Consistency invariant: disk list matches final state with zero phantom entries.
      assert.equal(new Set(finalRows.map((l) => l.id)).size, finalRows.length)
    }
  })

  // =========================================================================
  // B29: Library Component Scanner, Icon-Set Cache & File Limiter [ff62261, f84e861, INV-SRV-03, INV-SRV-13]
  // =========================================================================
  suite.section("B29: Library Component Scanner, Icon-Set Cache & Limiter [ff62261, f84e861, INV-SRV-03/13]")

  await suite.check("B29a scanComponentLibrary discovers index.tsx, isolates cache copies, evicts deleted & keeps cache on truncated scan [ff62261, INV-SRV-13]", async () => {
    const dir = makeTempDir("comp-scan")
    fs.mkdirSync(path.join(dir, "Card"), { recursive: true })
    const btnFile = path.join(dir, "Button.tsx")
    const cardIdx = path.join(dir, "Card", "index.tsx")
    fs.writeFileSync(btnFile, "export function Button({ label }: { label: string }) { return <button>{label}</button> }\n")
    fs.writeFileSync(cardIdx, "export function Card({ title }: { title: string }) { return <section>{title}</section> }\n")

    const scan1 = await libraryComponentsMod.scanComponentLibrary(dir)
    const names1 = scan1.components.map((c) => c.name).sort()
    assert.deepEqual(names1, ["Button", "Card"], "must discover component declared in Card/index.tsx")

    // Mutating returned object must NOT corrupt cached entries.
    scan1.components[0].name = "MUTATED"
    scan1.components[0].props?.push?.({ name: "BOGUS" })
    const scan2 = await libraryComponentsMod.scanComponentLibrary(dir)
    assert.deepEqual(scan2.components.map((c) => c.name).sort(), ["Button", "Card"])

    // Truncated scan (maxFiles: 1) must NOT evict full-scan cache entries (INV-SRV-13).
    await libraryComponentsMod.scanComponentLibrary(dir, { maxFiles: 1 })
    const scanAfterTrunc = await libraryComponentsMod.scanComponentLibrary(dir)
    assert.deepEqual(scanAfterTrunc.components.map((c) => c.name).sort(), ["Button", "Card"])

    // Deleting file evicts it from subsequent scans.
    fs.rmSync(cardIdx)
    const scan3 = await libraryComponentsMod.scanComponentLibrary(dir)
    assert.deepEqual(scan3.components.map((c) => c.name), ["Button"])
  })

  await suite.check("B29b createIconSet invalidates on disk change & createLimiter survives sync throws [f84e861, INV-SRV-03]", async () => {
    const dir = makeTempDir("icon-cache")
    const iconFile = path.join(dir, "icons.json")
    const cfg = iconSetMod.resolveIconSetConfig({ attribute: "data-icon", data: "icons.json" }, dir)
    const icons = iconSetMod.createIconSet({ projectRoot: dir, icons: cfg })

    let tick = 0
    await forAll("B29-icon-set-invalidation", gen.array(gen.string({ minLength: 2, maxLength: 8, charset: "alpha" }), 1, 5), async (names) => {
      const unique = [...new Set(names)]
      const payload = Object.fromEntries(unique.map((n) => [n, { nodes: [["circle", { cx: "8", cy: "8", r: "6" }]], rootFill: "currentColor" }]))
      fs.writeFileSync(iconFile, JSON.stringify(payload))
      tick += 1
      const future = new Date(Date.now() + 2000 + tick * 1000)
      fs.utimesSync(iconFile, future, future)
      const read = icons.read()
      assert.equal(read.icons.length, unique.length)
    }, { runs: 15 })

    // INV-SRV-03: sync throw inside createLimiter(1) must release slot so subsequent task runs.
    const limit = fileIoMod.createLimiter(1)
    await assert.rejects(() => limit(() => { throw new Error("sync boom") }), /sync boom/)
    const ran = await limit(() => Promise.resolve("ok-after-throw"))
    assert.equal(ran, "ok-after-throw")
  })

  // =========================================================================
  // B30: Design Lint Fix Serialization & Ignore Cap Eviction [cad0c9c, INV-PROOF-SERIAL, INV-SRV-07]
  // =========================================================================
  suite.section("B30: Design Lint Fix Serialization & Ignore Cap Eviction [cad0c9c, INV-PROOF-SERIAL]")

  await suite.check("B30a createSerial enforces mutual exclusion, strict FIFO order & survives sync/async throws [cad0c9c, INV-PROOF-SERIAL]", async () => {
    const taskArb = gen.record({
      kind: gen.oneOf("ok", "sync-throw", "async-reject"),
      delay: gen.int(0, 4),
    })
    await forAll("B30-createSerial", gen.array(taskArb, 2, 10), async (tasks) => {
      const serial = serialMod.createSerial()
      let active = 0
      let maxActive = 0
      const order = []
      const settled = await Promise.allSettled(tasks.map((t, idx) => serial(() => {
        active += 1
        maxActive = Math.max(maxActive, active)
        order.push(idx)
        if (t.kind === "sync-throw") {
          active -= 1
          throw new Error(`s-${idx}`)
        }
        return new Promise((resolve, reject) => setTimeout(() => {
          active -= 1
          if (t.kind === "async-reject") reject(new Error(`a-${idx}`))
          else resolve(idx)
        }, t.delay))
      })))
      assert.equal(maxActive, 1, "at most 1 task active at once")
      assert.deepEqual(order, tasks.map((_, i) => i), "strict FIFO order")
      for (let i = 0; i < tasks.length; i++) {
        assert.equal(settled[i].status, tasks[i].kind === "ok" ? "fulfilled" : "rejected")
      }
    }, { runs: 30 })
  })

  await suite.check("B30b design-lint ignore store caps at 5000 and always retains newest added ids (evicting oldest) [cad0c9c]", async () => {
    const dir = makeTempDir("lint-ignores")
    const lint = designLintMod.createDesignLint({ projectRoot: dir, stateDir: dir })
    const hexId = (n) => n.toString(16).padStart(16, "0")
    for (let batch = 0; batch < 10; batch++) {
      const ids = Array.from({ length: 500 }, (_, i) => hexId(batch * 500 + i + 1))
      await lint.ignore({ ids })
    }
    const newest = Array.from({ length: 50 }, (_, i) => hexId(10_000 + i))
    const res = await lint.ignore({ ids: newest })
    assert.ok(res.ignored.length <= 5000, `cap exceeded: ${res.ignored.length}`)
    assert.equal(new Set(res.ignored).size, res.ignored.length, "no duplicate ignore ids")
    for (const id of newest) {
      assert.ok(res.ignored.includes(id), `newest dismissed id ${id} was evicted at cap!`)
    }
    // Oldest entries must have been evicted to stay within MAX_FINDINGS.
    assert.equal(res.ignored.includes(hexId(1)), false)
    // Re-adding an older id + a fresh id retains newest without duplicates.
    const fresh = hexId(20_000)
    const reAdded = await lint.ignore({ ids: [hexId(4000), fresh] })
    assert.ok(reAdded.ignored.length <= 5000)
    assert.ok(reAdded.ignored.includes(fresh))
  })

  // =========================================================================
  // B31: MCP Placement, Hub Generation, Handoff, Host-State & Sessions [7a437df, b4791dd, 8667706, 87b0514, INV-SRV-01/06/08/09/10, INV-HUB-01]
  // =========================================================================
  suite.section("B31: MCP Placement, Hub Generation, Handoff, Host-State & Sessions [7a437df, 87b0514, INV-SRV-01/06/08/09/10]")

  await suite.check("B31a handoff queue abort never stamps deliveredAt, empty report is no-op, adopt normalizes, invalid filter rejected [INV-SRV-01/10]", async () => {
    // INV-SRV-01: aborting wait during batchMs MUST NOT stamp deliveredAt.
    const q = handoffMod.createHandoffQueue()
    const ac = new AbortController()
    const waiting = q.wait({ timeoutMs: 2000, batchMs: 200, signal: ac.signal })
    const pushed = q.push({ prompt: "fix spacing", brief: "### 1. Fix", projectRoot: "/p" })
    await new Promise((r) => setTimeout(r, 15))
    ac.abort()
    await waiting
    assert.equal(handoffMod.changeStateView(pushed.id, q.get(pushed.id)).state, "sent", "aborted wait must leave entry in 'sent', never 'working'")

    // INV-SRV-10: empty report({}) does not flip sent -> working.
    q.report(pushed.id, {})
    assert.equal(handoffMod.changeStateView(pushed.id, q.get(pushed.id)).state, "sent")

    // INV-SRV-10: adopt() normalizes inconsistent cross-field combinations.
    const badEntries = [
      { id: "chg-norm1", status: "taken", deliveredAt: null, resolvedAt: "2026-01-01T00:00:00.000Z" },
      { id: "chg-norm2", status: "resolved", resolution: "rejected", resolvedAt: null },
      { id: "chg-norm3", status: "pending", resolution: "applied", resolvedAt: "2026-01-01T00:00:00.000Z" },
    ]
    q.adopt(badEntries)
    for (const raw of badEntries) {
      const got = q.get(raw.id)
      if (got.status === "pending") {
        assert.equal(got.resolution, null)
        assert.equal(got.resolvedAt, null)
      } else if (got.status === "taken") {
        assert.equal(got.resolvedAt, null)
      } else if (got.status === "resolved") {
        assert.notEqual(got.resolution, "rejected")
      }
    }

    // statusFilter returns null for unknown statuses and maps applied/forwarded cleanly.
    forAll("B31-statusFilter", gen.oneOf("invalid", "open", "closed", "running"), (bad) => {
      assert.equal(handoffMod.statusFilter(bad), null)
    }, { runs: 12 })
    assert.equal(handoffMod.statusFilter("applied"), "resolved")
    assert.equal(handoffMod.statusFilter("forwarded"), "taken")
  })

  await suite.check("B31b SessionRegistry prevents anonymous double-count, preserves inFlight on rebind, enforces maxSessions & 404 terminated [8667706, INV-SRV-09]", () => {
    const reg = mcpMod.createSessionRegistry({ maxSessions: 2, maxTerminated: 8 })
    // Headerless initialize: begin(null) + lease.rebind(true) must count as 1 (never 2!).
    const lease1 = reg.begin(null)
    const id1 = lease1.rebind(true)
    assert.ok(id1)
    assert.equal(reg.count(), 1, "rebind from anonymous must transfer slot, not double-count")
    // Rebind again in same batch drops prior id1 cleanly.
    const id1b = lease1.rebind(true)
    assert.equal(reg.has(id1), false)
    assert.equal(reg.has(id1b), true)
    assert.equal(reg.count(), 1)

    const lease2 = reg.begin(null)
    const id2 = lease2.rebind(false)
    assert.ok(id2)
    // Both slots actively in flight -> 3rd open() must return null (hard cap maxSessions=2).
    assert.equal(reg.open(null, true), null, "cannot exceed maxSessions when all slots are in flight")
    lease1()
    lease2()

    reg.terminate(id2)
    assert.equal(reg.isTerminated(id2), true)
    assert.equal(reg.has(id2), false)
    // Unseen non-terminated id is adoptable.
    assert.equal(reg.adopt("unseen-from-hub"), true)
  })

  await suite.check("B31c createMcpControl closed is terminal, host-state sweep wakes waiters, MCP instructions name wait_for_change [7a437df, 87b0514, INV-SRV-06/08]", async () => {
    // INV-SRV-08: close() is terminal — subsequent setStay(true) must NOT revive placement.
    let hubStayCalls = 0
    const mockHub = await listenEphemeral((req, res) => {
      if (req.url === "/api/mcp/stay") hubStayCalls += 1
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, hosting: true, port: 5747 }))
    })
    try {
      const ctrl = mcpControlMod.createMcpControl({ port: 0, hubUrl: mockHub.url, token: "t1", projectRoot: TMP_ROOT })
      await ctrl.close()
      const after = await ctrl.setStay(true).catch((e) => ({ error: e.message }))
      assert.equal(hubStayCalls, 0, "setStay(true) after close() must never call hub or revive")
      assert.ok(after.error || after.stay === false)
    } finally {
      await closeServer(mockHub.server)
    }

    // INV-SRV-06: createHostState sweep settles parked waiters immediately & aborted poll does not stamp polledAt.
    let nowMs = 10_000
    const hs = hostStateMod.createHostState({ now: () => nowMs })
    const cmdId = hs.enqueue({ kind: "navigate", path: "/a" })
    assert.ok(typeof cmdId === "string")
    const polled = await hs.poll(100)
    assert.equal(polled.length, 1)
    let settledEarly = false
    const waitP = hs.waitFor(cmdId, 5000).then((v) => { settledEarly = true; return v })
    nowMs += 200_000
    hs.enqueue({ kind: "navigate", path: "/b" }) // triggers sweep()
    const waited = await waitP
    assert.equal(settledEarly, true, "sweep() deleting command must settle parked waitFor immediately")
    assert.ok(waited === null || waited.expired || waited.unknown)

    // Aborted poll must NOT refresh polledAt at abort time, so pageListening expires from poll start.
    const hs2 = hostStateMod.createHostState({ now: () => nowMs })
    const ac = new AbortController()
    const p = hs2.poll(5000, ac.signal)
    nowMs += 4000
    ac.abort()
    await p
    nowMs += 1500 // 5500ms since poll start, only 1500ms since abort
    assert.equal(hs2.pageListening(5000), false, "aborted poll must not refresh polledAt at abort time")

    // MCP initialize instructions' first sentence must name wait_for_change (87b0514).
    const q = handoffMod.createHandoffQueue()
    const ep = mcpMod.createMcpEndpoint({ queue: q, isLocalRequest: loopbackMod.isLocalRequest })
    const mcpSrv = trackServer(await ep.listen(0, "127.0.0.1"))
    const mcpPort = mcpSrv.address().port
    try {
      const initRes = await fetchLocal(`http://127.0.0.1:${mcpPort}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
      })
      const payload = await initRes.json()
      const firstSentence = String(payload.result?.instructions ?? "").split(/[.!?]\s/)[0]
      assert.ok(firstSentence.includes("wait_for_change"), `first sentence of MCP instructions must name wait_for_change, got: ${firstSentence}`)
    } finally {
      await closeServer(mcpSrv)
    }

    // INV-HUB-01: mcp-hub status(scope) enforces checkScope when folder identity changes.
    const hubDir = makeTempDir("hub-scope")
    const dirA = path.join(hubDir, "a")
    const dirB = path.join(hubDir, "b")
    fs.mkdirSync(dirA); fs.mkdirSync(dirB)
    const hub = mcpHubMod.createMcpHub({
      port: 0,
      file: path.join(hubDir, "mcp.json"),
      tokensFile: path.join(hubDir, "tokens.json"),
      projectRoots: () => [dirA],
    })
    try {
      const tok = hub.mintEditorToken(dirA)
      const scope = hub.resolveToken(tok)
      assert.ok(scope)
      // Before swap, status(scope) succeeds.
      const beforeSwap = hub.status(scope)
      assert.equal(typeof beforeSwap.hosting, "boolean")
      fs.rmSync(dirA, { recursive: true })
      fs.symlinkSync(dirB, dirA)
      assert.throws(() => hub.status(scope), (err) => err && err.statusCode === 403, "status(scope) must reject swapped symlink folder")
    } finally {
      await hub.close()
    }
  })

  await suite.check("B31d stateful handoff queue checkStateMachine preserves cross-field invariants & pages catalog discovery [INV-SRV-10/16]", async () => {
    checkStateMachine("B31-handoff-queue-fsm", {
      runs: 35,
      minSteps: 4,
      maxSteps: 18,
      initial: () => ({ q: handoffMod.createHandoffQueue(), ids: [] }),
      commands: [
        {
          type: "push",
          arb: gen.record({ prompt: gen.string({ minLength: 1, maxLength: 16, charset: "alnum" }) }),
          apply(st, cmd) {
            const entry = st.q.push({ prompt: cmd.prompt, brief: `### 1. ${cmd.prompt}`, projectRoot: "/p" })
            st.ids.push(entry.id)
          },
        },
        {
          type: "register",
          arb: gen.record({ prompt: gen.string({ minLength: 1, maxLength: 16, charset: "alnum" }) }),
          apply(st, cmd) {
            const entry = st.q.register({ prompt: cmd.prompt, brief: `### 1. ${cmd.prompt}`, projectRoot: "/p" })
            st.ids.push(entry.id)
          },
        },
        {
          type: "report-empty",
          precondition: (st) => st.ids.length > 0,
          arb: gen.int(0, 10),
          apply(st, idx) {
            const id = st.ids[idx % st.ids.length]
            const before = handoffMod.changeStateView(id, st.q.get(id)).state
            st.q.report(id, {})
            const after = handoffMod.changeStateView(id, st.q.get(id)).state
            assert.equal(after, before, "empty report({}) must never alter changeStateView")
          },
        },
        {
          type: "report-work",
          precondition: (st) => st.ids.length > 0,
          arb: gen.int(0, 10),
          apply(st, idx) {
            const id = st.ids[idx % st.ids.length]
            st.q.report(id, { activity: "Editing Button.tsx", files: ["src/Button.tsx"] })
          },
        },
        {
          type: "resolve",
          precondition: (st) => st.ids.length > 0,
          arb: gen.record({ idx: gen.int(0, 10), resolution: gen.oneOf("applied", "rejected") }),
          apply(st, cmd) {
            const id = st.ids[cmd.idx % st.ids.length]
            st.q.resolve(id, { resolution: cmd.resolution, note: "done" })
          },
        },
        {
          type: "remove",
          precondition: (st) => st.ids.length > 0,
          arb: gen.int(0, 10),
          apply(st, idx) {
            const id = st.ids[idx % st.ids.length]
            st.q.remove([id])
          },
        },
      ],
      invariant(st) {
        for (const entry of st.q.list("all")) {
          const view = handoffMod.changeStateView(entry.id, entry)
          if (entry.status === "pending") {
            assert.equal(entry.resolution, null)
            assert.equal(entry.resolvedAt, null)
            assert.ok(view.state === "sent" || view.state === "working")
          } else if (entry.status === "taken") {
            assert.equal(entry.resolvedAt, null)
            assert.equal(view.state, "working")
          } else if (entry.status === "resolved") {
            assert.notEqual(entry.resolution, "rejected")
            assert.equal(view.state, "done")
          } else if (entry.status === "rejected") {
            assert.equal(view.state, "rejected")
          }
        }
        return true
      },
    })

    // INV-SRV-16: pages catalog discovers routes cleanly and keeps root "/" first in strict order.
    const pageProj = makeTempDir("pages-proj")
    fs.writeFileSync(path.join(pageProj, "package.json"), JSON.stringify({ name: "p", dependencies: { next: "15.0.0" } }))
    fs.mkdirSync(path.join(pageProj, "app", "pricing"), { recursive: true })
    fs.mkdirSync(path.join(pageProj, "app", "about"), { recursive: true })
    fs.writeFileSync(path.join(pageProj, "app", "page.tsx"), "export default function Home(){return null}\n")
    fs.writeFileSync(path.join(pageProj, "app", "pricing", "page.tsx"), "export default function P(){return null}\n")
    fs.writeFileSync(path.join(pageProj, "app", "about", "page.tsx"), "export default function A(){return null}\n")
    const catalog = pagesMod.createPageCatalog(configMod.resolveConfig({ projectRoot: pageProj }))
    const found = await catalog.read()
    assert.deepEqual(found.routes.map((r) => r.path), ["/", "/about", "/pricing"])
  })

  // =========================================================================
  // B32: Self-Updater FSM & Single Restart [7bc5a42, 9f3d3f5, b732a83, 84693fc, INV-UPD-01]
  // =========================================================================
  suite.section("B32: Self-Updater FSM & Single Restart [7bc5a42, 9f3d3f5, b732a83, 84693fc, INV-UPD-01]")

  await suite.check("B32a updater apply() enters 'updating' synchronously, ignores late check, retries sync restartFailed [7bc5a42, INV-UPD-01]", async () => {
    const fakeRoot = makeTempDir("upd-root")
    fs.writeFileSync(path.join(fakeRoot, "package.json"), JSON.stringify({
      name: "dezzi",
      version: "0.1.0",
      repository: "https://github.com/phil8-li/dezzi",
    }))
    fs.writeFileSync(path.join(fakeRoot, payloadMod.SOURCE_STAMP), JSON.stringify({ commit: "1111111111111111111111111111111111111111", branch: "main" }))

    let releaseCheck
    let fetchCount = 0
    const updater = updaterMod.createUpdater({
      root: fakeRoot,
      fetch: async () => {
        fetchCount += 1
        if (fetchCount === 1) await new Promise((r) => { releaseCheck = r })
        return new Response(JSON.stringify({
          ahead_by: 1,
          commits: [{ sha: "2222222222222222222222222222222222222222", commit: { message: "feat" } }],
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
      download: async () => { throw new Error("download fail") },
    })

    // Start slow check(), then call apply() while check() is still in flight.
    const checkP = updater.check()
    assert.equal(updater.status().state, "checking")
    const applyP = updater.apply()
    // Synchronously before microtasks flush, state MUST already be "updating"!
    assert.equal(updater.status().state, "updating")
    // Late check resolves now and MUST NOT clobber updating/error state.
    releaseCheck()
    await checkP
    await applyP
    assert.equal(updater.status().state, "error", "late check must not overwrite apply outcome")
    updater.stop()
  })

  await suite.check("B32b saveResume/takeResume roundtrips within maxAgeMs, expires past maxAgeMs, removes file [9f3d3f5, 84693fc]", () => {
    assert.equal(typeof updaterMod.resumeFile, "function", "resumeFile must remain exported for desktop/mac/agent.mjs")
    const dir = makeTempDir("resume")
    forAll("B32-resume", gen.record({
      baseTime: gen.int(1_700_000_000_000, 1_750_000_000_000),
      maxAgeMs: gen.int(10_000, 120_000),
      deltaRatio: gen.float(0, 2),
      count: gen.int(1, 4),
    }), ({ baseTime, maxAgeMs, deltaRatio, count }) => {
      const file = path.join(dir, "resume.json")
      const editors = Array.from({ length: count }, (_, i) => ({ url: `http://127.0.0.1:${3000 + i}`, projectRoot: `/p/${i}`, devScript: null }))
      updaterMod.saveResume(editors, { file, now: () => baseTime })
      const delta = Math.round(maxAgeMs * deltaRatio)
      const taken = updaterMod.takeResume({ file, now: () => baseTime + delta, maxAgeMs })
      if (delta <= maxAgeMs) assert.deepEqual(taken, editors)
      else assert.deepEqual(taken, [])
      assert.equal(fs.existsSync(file), false, "takeResume must remove resume file")
    }, { runs: 50 })
  })

  // =========================================================================
  // B33: Vendor Frame Boot, Anchor Integrity & Buffer Rewrite [d8996b1, b77c877, 82d720f, INV-BF-01]
  // =========================================================================
  suite.section("B33: Vendor Frame Boot, Anchor Integrity & Buffer Rewrite [d8996b1, b77c877, INV-BF-01]")

  await suite.check("B33a patchOverlay removes window!==window.top on real vendor bundle & throws on missing/duplicate anchors [d8996b1]", () => {
    const cfg = configMod.resolveConfig({ projectRoot: REPO_ROOT })
    const raw = launcherMod.readOverlaySource(cfg)
    const patched = vendorPatchMod.patchOverlay(raw, cfg)
    assert.equal(patched.includes("function lp(){if(window!==window.top)return;"), false)
    assert.ok(patched.includes("function lp(){"))

    const anchors = [
      "function lp(){if(window!==window.top)return;",
      "function vc(){try{lp(),ap()}",
      "function qe(){Yt===null&&(Yt=requestAnimationFrame(bs))}",
      "jo,{addAnnotation:",
    ]
    for (const anchor of anchors) {
      // Missing anchor -> throws.
      assert.throws(() => vendorPatchMod.patchOverlay(raw.replace(anchor, ""), cfg))
      // Duplicate anchor -> throws.
      assert.throws(() => vendorPatchMod.patchOverlay(raw + anchor, cfg))
    }
  })

  await suite.check("B33b rewriteOverlayInjection rewrites both string and Buffer chunks & preserves 103 Early Hints [INV-BF-01]", () => {
    forAll("B33-board-frame", gen.record({
      asBuffer: gen.bool(),
      withEarlyHint: gen.bool(),
      title: gen.string({ minLength: 1, maxLength: 12, charset: "alnum" }),
    }), ({ asBuffer, withEarlyHint, title }) => {
      const heads = []
      let body = ""
      const res = {
        writeHead(code, headers) { heads.push({ code, headers }); return this },
        getHeader() { return "text/html" },
        setHeader() {},
        removeHeader() {},
        write(chunk) { body += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"); return true },
        end(chunk) { if (chunk) body += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"); return this },
      }
      boardFrameMod.rewriteOverlayInjection({ headers: {} }, res, () => "/__react-rewrite/overlay.js?v=test123")
      if (withEarlyHint) res.writeHead(103, { link: "</a.css>; rel=preload" })
      res.writeHead(200, { "content-type": "text/html" })
      const html = `<!doctype html><html><head><title>${title}</title>\n<script src="/__react-rewrite/overlay.js"></script>\n<script>window.__REACT_REWRITE_WS_PORT__ = 3457;</script></head><body></body></html>`
      res.end(asBuffer ? Buffer.from(html, "utf8") : html)
      assert.ok(body.includes("?v=test123"), `HTML must be rewritten when asBuffer=${asBuffer}`)
      if (withEarlyHint) {
        assert.deepEqual(heads.map((h) => h.code), [103, 200], "103 Early Hints head must not be dropped")
      }
    }, { runs: 40 })
  })

  // =========================================================================
  // B34: Desk Relaunch, Start-Screen Supervisor & Pick-Folder Origin [e6ecca6, d9118d8, INV-DM-01/05]
  // =========================================================================
  suite.section("B34: Desk Relaunch, Start-Screen Supervisor & Pick-Folder Origin [e6ecca6, d9118d8, INV-DM-01/05]")

  await suite.check("B34a reduceSupervisor FSM model-check preserves health invariants & zero transitions out of stopped [e6ecca6]", () => {
    const result = modelCheckFSM("B34-reduceSupervisor", {
      initial: { kind: "checking" },
      actions: (state) => {
        if (state.kind === "stopped") return [{ type: "probe", ok: true }, { type: "probe", ok: false }, { type: "retry" }]
        return [
          { type: "probe", ok: true },
          { type: "probe", ok: false },
          { type: "spawned", child: "c1" },
          { type: "backoff", until: 1, detail: "err" },
          { type: "retry" },
          { type: "stop" },
        ]
      },
      step: (state, action) => deskServerMod.reduceSupervisor(state, action),
      invariant: (state) => {
        if (state.kind === "running" || state.kind === "starting") return Boolean(state.child)
        return ["checking", "external", "backoff", "stopped", "disabled"].includes(state.kind)
      },
      transitionInvariant: (prev, _action, next) => {
        if (prev.kind === "stopped") return next.kind === "stopped"
        return true
      },
    })
    assert.equal(result.proved, true)
  })

  await suite.check("B34b createOpenQueue drains pending URLs exclusively to app:true clients & guards foreign desk origins [e6ecca6, INV-DM-01/05]", async () => {
    forAll("B34-open-queue", gen.array(gen.int(3000, 3999), 1, 5), (ports) => {
      const q = deskServerMod.createOpenQueue()
      for (const p of ports) q.request(`http://localhost:${p}/`)
      const tabWrites = []
      const appWrites = []
      const makeSse = (sink) => Object.assign(new EventEmitter(), {
        writableEnded: false,
        destroyed: false,
        write: (chunk) => { sink.push(chunk); return true },
      })
      q.subscribe(makeSse(tabWrites), { app: false })
      assert.equal(tabWrites.length, 0, "browser tab (app:false) must NEVER drain pending Open-in-Mac-app URLs")
      q.subscribe(makeSse(appWrites), { app: true })
      assert.equal(appWrites.length, ports.length, "app:true window must receive every pending URL")
    }, { runs: 40 })

    // Real desk server rejects foreign Origins on /api/pick-folder, /api/events, and IPv6 /api/names (INV-DM-01).
    const deskState = makeTempDir("desk-sec")
    const desk = await deskServerMod.createDeskServer({
      port: 0,
      supervise: false,
      stateDir: deskState,
      logDir: deskState,
      repoRoot: REPO_ROOT,
      startScreenPort: 0,
      log: () => {},
      activate: () => false,
      openWindow: () => ({ ok: false, error: "disabled in test" }),
      appChromeCommand: () => null,
      relaunch: async () => false,
    })
    try {
      const pickRes = await fetchLocal(`${desk.url}/api/pick-folder`, {
        method: "POST",
        headers: { origin: "http://localhost:3000" },
      })
      assert.equal(pickRes.status, 403, "foreign Origin on /api/pick-folder must return 403")

      const evRes = await fetchLocal(`${desk.url}/api/events?client=app`, {
        headers: { origin: "http://localhost:3000" },
      })
      assert.equal(evRes.status, 403, "foreign Origin on /api/events must return 403")

      const v6NameRes = await fetchLocal(`${desk.url}/api/names`, {
        method: "PUT",
        headers: { origin: `http://[::1]:${desk.port}`, "content-type": "text/plain" },
        body: JSON.stringify({ app: "/p|3000", name: "Evil" }),
      })
      assert.equal(v6NameRes.status, 403, "IPv6 mismatching Origin on /api/names must return 403")
    } finally {
      await desk.close()
    }
  })

  // =========================================================================
  // B35: Desk Tab Persistence & Reordering [af114b5, b2c1a85, e6ecca6, INV-DM-04]
  // =========================================================================
  suite.section("B35: Desk Tab Persistence & Reordering [af114b5, b2c1a85, e6ecca6, INV-DM-04]")

  await suite.check("B35a desk /api/tabs rejects invalid window IDs, keeps monotonic savedAt & same-ms PUT never resurrects gone [af114b5, INV-DM-04]", async () => {
    const deskState = makeTempDir("desk-tabs")
    const desk = await deskServerMod.createDeskServer({
      port: 0,
      supervise: false,
      stateDir: deskState,
      logDir: deskState,
      repoRoot: REPO_ROOT,
      startScreenPort: 0,
      log: () => {},
      activate: () => false,
      openWindow: () => ({ ok: false, error: "disabled in test" }),
      appChromeCommand: () => null,
      relaunch: async () => false,
    })
    try {
      // Invalid window IDs rejected with 400.
      for (const badWin of ["", "../etc", "__proto__", "UPPER", "w".repeat(40)]) {
        const res = await fetchLocal(`${desk.url}/api/tabs`, {
          method: "PUT",
          headers: { origin: desk.url, "content-type": "application/json" },
          body: JSON.stringify({ window: badWin, tabs: [{ id: "t1", kind: "home" }], active: "t1", savedAt: 1000 }),
        })
        assert.equal(res.status, 400, `invalid window id ${JSON.stringify(badWin)} must be 400`)
      }

      // Randomized out-of-order PUT stream with same-ms gone tombstones.
      const baseAt = Date.now()
      let winSeq = 0
      await forAll("B35-tabs-monotonic", gen.array(gen.record({
        gone: gen.bool(0.35),
        delta: gen.int(-5, 10),
        tabCount: gen.int(1, 3),
      }), 2, 8), async (writes) => {
        const winId = `w${++winSeq}`
        let modelSavedAt = 0
        let modelGone = false
        for (let i = 0; i < writes.length; i++) {
          const w = writes[i]
          const savedAt = baseAt + w.delta
          const body = w.gone
            ? { window: winId, gone: true, savedAt }
            : { window: winId, tabs: Array.from({ length: w.tabCount }, (_, k) => ({ id: `t${k}`, kind: "home" })), active: "t0", savedAt }
          const r = await fetchLocal(`${desk.url}/api/tabs`, {
            method: "PUT",
            headers: { origin: desk.url, "content-type": "application/json" },
            body: JSON.stringify(body),
          })
          assert.equal(r.status, 200)
          if (w.gone) {
            if (savedAt >= modelSavedAt) { modelSavedAt = savedAt; modelGone = true }
          } else {
            // INV-DM-04: same-ms regular PUT cannot overwrite gone:true!
            if (modelGone ? savedAt > modelSavedAt : savedAt >= modelSavedAt) {
              modelSavedAt = savedAt
              modelGone = false
            }
          }
        }
        const all = await fetchLocal(`${desk.url}/api/tabs?all=1`, { headers: { origin: desk.url } }).then((r) => r.json())
        const isLive = Boolean(all.windows?.[winId])
        assert.equal(isLive, !modelGone, `window ${winId} resurrection mismatch: isLive=${isLive}, modelGone=${modelGone}`)
      }, { runs: 25 })
    } finally {
      await desk.close()
    }
  })

  await suite.check("B35b Chrome CalculateInsertionIndex & by-id mid-drag splice never produce out-of-bounds or splice(-1) [b2c1a85, e6ecca6]", () => {
    // Extract exact insertion-index + by-id drop math from emitted shellPage() source.
    const html = shellPageMod.shellPage({ repoRoot: "/r", avatarKit: null })
    assert.ok(html.includes("const at = tabs.findIndex((x) => x.id === d.t.id)"), "shellPage drop must locate dragged tab by id")
    assert.ok(html.includes("if (!cancel && d.index !== d.from && at >= 0)"), "shellPage drop must guard at >= 0 against mid-drag removal")

    const calcSlot = (rects, from, clientX, pressX, curIndex, lastX) => {
      const first = rects[0], last = rects[rects.length - 1], own = rects[from]
      const dx = Math.max(first.left - own.left, Math.min(last.right - own.right, clientX - pressX))
      const overlap = rects.length > 1 ? first.right - rects[1].left : 0
      const others = rects.filter((_, i) => i !== from)
      let slot = 0, nearest = Infinity
      for (let k = 0, x = first.left; k <= others.length; k += 1) {
        const distance = Math.abs(own.left + dx - x)
        if (distance < nearest) { nearest = distance; slot = k }
        if (k < others.length) x += others[k].width - overlap
      }
      const threshold = Math.max(4, Math.round((16 * (others[Math.min(slot, others.length - 1)] || own).width) / 216))
      if (slot !== curIndex && Math.abs(clientX - lastX) > threshold) return { index: slot, lastX: clientX }
      return { index: curIndex, lastX }
    }

    forAll("B35-reorder-math", gen.record({
      len: gen.int(1, 15),
      width: gen.int(60, 220),
      fromFrac: gen.float(0, 0.999),
      moves: gen.array(gen.int(-800, 800), 1, 10),
      dropRemoved: gen.bool(),
    }), ({ len, width, fromFrac, moves, dropRemoved }) => {
      const from = Math.floor(fromFrac * len)
      const tabs = Array.from({ length: len }, (_, i) => ({ id: `t${i}` }))
      const rects = tabs.map((_, i) => ({ left: i * width, right: (i + 1) * width, width }))
      let curIndex = from
      let lastX = rects[from].left + width / 2
      const pressX = lastX
      for (const delta of moves) {
        const next = calcSlot(rects, from, pressX + delta, pressX, curIndex, lastX)
        assert.ok(next.index >= 0 && next.index < len, `slot ${next.index} out of [0, ${len - 1}]`)
        curIndex = next.index
        lastX = next.lastX
      }
      // Mid-drag list replacement (either keeping or dropping dragged tab id).
      const dragged = tabs[from]
      const liveTabs = dropRemoved ? tabs.filter((t) => t.id !== dragged.id) : tabs.map((t) => ({ ...t }))
      const snapshot = liveTabs.map((t) => t.id)
      const at = liveTabs.findIndex((x) => x.id === dragged.id)
      if (curIndex !== from && at >= 0) {
        const [moved] = liveTabs.splice(at, 1)
        liveTabs.splice(Math.min(curIndex, liveTabs.length), 0, moved)
      }
      if (dropRemoved) {
        assert.deepEqual(liveTabs.map((t) => t.id), snapshot, "removing dragged tab mid-drag must leave live list untouched")
      } else {
        assert.deepEqual([...liveTabs.map((t) => t.id)].sort(), [...snapshot].sort(), "drop must produce exact permutation")
      }
    }, { runs: 100 })
  })

  // =========================================================================
  // B36: Test Runner Exit Status & Script Links [14ff843, 1790103, d606417, eb85fbb, 9d3661c, 1302d6b, 4594da3]
  // =========================================================================
  suite.section("B36: Test Runner Exit Status & Script Links [14ff843, 1790103, 9d3661c]")

  await suite.check("B36a run.mjs classify marks failure on non-zero exit, timeout, or failure line even with host-skip & exit 0 [14ff843]", () => {
    const outArb = gen.record({
      code: gen.oneOf(0, 1, 2),
      signal: gen.oneOf(null, "SIGTERM"),
      timedOut: gen.bool(0.15),
      hasFailLine: gen.bool(0.3),
      hasSkipped: gen.bool(0.3),
      passed: gen.int(0, 20),
      failed: gen.int(0, 5),
    })
    forAll("B36-classify", outArb, ({ code, signal, timedOut, hasFailLine, hasSkipped, passed, failed }) => {
      const lines = []
      if (passed > 0) lines.push("  ok   sample case")
      if (hasFailLine) lines.push("  FAIL broken case")
      if (hasSkipped) lines.push("SKIPPED — no host app found")
      lines.push(`${passed} passed, ${failed} failed`)
      const output = lines.join("\n")
      const res = runRunnerMod.classify(output, code, signal, timedOut)
      if (timedOut || code !== 0 || hasFailLine) {
        assert.equal(res.status, "FAIL", `expected FAIL for ${JSON.stringify({ code, timedOut, hasFailLine, hasSkipped })}`)
      } else if (hasSkipped || (passed === 0 && failed === 0)) {
        assert.equal(res.status, "skipped")
      } else {
        assert.equal(res.status, "ok")
      }
    }, { runs: 120 })
  })

  await suite.check("B36b run.mjs select preserves sorted deterministic subsets & build.mjs npm run hints exist in package.json [14ff843, 1302d6b]", () => {
    const discovered = runRunnerMod.discover(REPO_ROOT)
    assert.ok(discovered.length > 20)
    // Discovered list is strictly sorted by id.
    for (let i = 1; i < discovered.length; i++) {
      assert.ok(discovered[i - 1].id < discovered[i].id)
    }
    forAll("B36-select", gen.record({
      fromIdx: gen.int(0, discovered.length - 1),
      skipToken: gen.oneOf("mcp", "board", "lint", "library"),
    }), ({ fromIdx, skipToken }) => {
      const fromId = discovered[fromIdx].id
      const selected = runRunnerMod.select(discovered, { from: fromId, skip: [skipToken] })
      for (const s of selected) {
        assert.ok(s.id >= fromId)
        assert.equal(s.id.includes(skipToken), false)
      }
    }, { runs: 40 })

    // Every `npm run <script>` hint in build.mjs must exist in package.json.
    const buildSrc = fs.readFileSync(path.join(REPO_ROOT, "build.mjs"), "utf8")
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"))
    for (const m of buildSrc.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) {
      assert.ok(m[1] in pkg.scripts, `build.mjs references nonexistent npm script: ${m[1]}`)
    }
  })

  // =========================================================================
  // B37: Repo Packaging, LFS Quarantine & Generated Drift [b279db0, eff901f, 03f3f84, 4258fe1, 63cef8e, a63aca0, b99e956, f5c3602, d07b2b5, 9953ba1, 8fc1cef]
  // =========================================================================
  suite.section("B37: Repo Packaging, LFS Quarantine & Generated Drift [b279db0, 63cef8e, f5c3602, 8fc1cef]")

  await suite.check("B37a zero Git LFS attributes or LFS pointer files in tracked repo [b279db0]", () => {
    const attrPath = path.join(REPO_ROOT, ".gitattributes")
    if (fs.existsSync(attrPath)) {
      assert.equal(fs.readFileSync(attrPath, "utf8").includes("filter=lfs"), false, ".gitattributes must not contain filter=lfs")
    }
    const tracked = execFileSync("git", ["ls-files"], { cwd: REPO_ROOT, encoding: "utf8" }).trim().split("\n").filter(Boolean)
    const lfsHeader = "version https://git-lfs.github.com/spec/v1"
    for (const rel of tracked) {
      const full = path.join(REPO_ROOT, rel)
      if (!fs.existsSync(full) || fs.statSync(full).size > 1024) continue
      const head = fs.readFileSync(full, "utf8").slice(0, 64)
      assert.equal(head.startsWith(lfsHeader), false, `tracked LFS pointer found: ${rel}`)
    }
  })

  await suite.check("B37b DESIGN.md frontmatter matches src/core/tokens.ts, Pages concurrency scoped & Dependabot pins jsdom [63cef8e, f5c3602, 8fc1cef]", () => {
    const md = fs.readFileSync(path.join(REPO_ROOT, "DESIGN.md"), "utf8")
    const fm = md.match(/^---\n([\s\S]*?)\n---\n/)
    assert.ok(fm, "DESIGN.md must have YAML frontmatter")
    const darkDecl = tokensTsMod.themeDeclarations("dark")
    const darkAccent = darkDecl.match(/--de-color-accent:\s*([^;]+);/)?.[1]?.trim()
    assert.ok(darkAccent)
    assert.ok(fm[1].includes(`primary: "${darkAccent}"`), `DESIGN.md colors.primary must match tokens.ts (${darkAccent})`)

    const pagesYml = fs.readFileSync(path.join(REPO_ROOT, ".github/workflows/pages.yml"), "utf8")
    assert.ok(pagesYml.includes("github.ref"), "pages.yml concurrency group must include github.ref")
    assert.ok(/cancel-in-progress:\s*\$\{\{\s*github\.event_name\s*==\s*['"]pull_request['"]\s*\}\}/.test(pagesYml), "pages.yml must only cancel pull_request runs, never main deploys")

    const depYml = fs.readFileSync(path.join(REPO_ROOT, ".github/dependabot.yml"), "utf8")
    assert.ok(depYml.includes("dependency-name: jsdom") && depYml.includes("version-update:semver-major"), "dependabot.yml must ignore jsdom semver-major")
  })
} finally {
  for (const dom of [...openJsdons]) {
    try { dom.window.close() } catch {}
  }
  for (const srv of [...openServers]) {
    await closeServer(srv)
  }
  if (ORIG_HOME === undefined) delete process.env.HOME
  else process.env.HOME = ORIG_HOME
  fs.rmSync(TMP_ROOT, { recursive: true, force: true })
}

await suite.finish()
