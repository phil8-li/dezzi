/**
 * The Mac app's Electron main process: windows on the desk page, nothing more.
 * The desk (desk-server.mjs, run by the LaunchAgent) does all the work, and
 * the page draws its tab strip in the title bar from the Window Controls
 * Overlay, which `titleBarOverlay` turns on.
 *
 * It never imports "electron": the API object is a parameter, so the suite
 * drives it with a fake (desktop/mac/test/electron-cases.mjs). Everything
 * before the first await is synchronous, because the entry's static imports
 * run before Electron's `ready`, and userData and the single-instance lock
 * have to be set before it.
 *
 * Every URL from outside is refused unless it is the desk's: another program
 * can run the app's binary with any argument (`--window=<url>`).
 */

import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { DESK_LABEL, deskPlistPath } from "../../runtime/mac-desk.mjs"
import { writeFileAtomic } from "../../runtime/state-dir.mjs"
import { DOCK_ICON_FILE, deskSupportDir, electronProfileDir } from "./electron-app.mjs"
import { readAppearance } from "../../runtime/appearance.mjs"

// Loaded lazily only on the offline fallback path so normal Electron startup
// avoids pulling dist/avatar.mjs, dist/tokens.mjs, and 7 SVG reads before ready.
let cachedOfflinePage = null
let loadingOfflinePage = null
function loadOfflinePage() {
  if (cachedOfflinePage) return Promise.resolve(cachedOfflinePage)
  loadingOfflinePage ??= import("./shell-page.mjs").then((mod) => {
    cachedOfflinePage = mod.offlinePage
    return cachedOfflinePage
  })
  return loadingOfflinePage
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..", "..")
const APP_ICON = path.join(HERE, "icons", "icon-512.png")
const APP_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version || "0.1.0"
  } catch {
    return "0.1.0"
  }
})()
const DARK_GROUND = "#1a1a1a"
// Matches DESK_LIGHT.ground in shell-page.mjs without importing shell-page.mjs at boot.
const LIGHT_GROUND = "#dce0e5"
// The strip height the page falls back to (shell-page.mjs, --strip-h).
const STRIP_HEIGHT = 38
export const UA_TOKEN = "DezziMac"
const ALLOWED_PERMISSIONS = new Set(["clipboard-read", "clipboard-sanitized-write", "fullscreen", "pointerLock"])
const WINDOW_ID = /^(main|w[a-z0-9]{1,24})$/
const MAX_SAVED_BOUNDS = 32
const DESK_PROBE_TIMEOUT_MS = 2500

const defaultRun = (cmd, argv) =>
  new Promise((resolve) => execFile(cmd, argv, (error) => resolve({ code: error ? (error.code ?? 1) : 0 })))

async function deskAnswers(fetchImpl, deskUrl, timeoutMs = DESK_PROBE_TIMEOUT_MS) {
  const controller = new AbortController()
  let timer = null
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(false)
    }, Math.max(1, timeoutMs))
    timer.unref?.()
  })
  let probe
  try {
    probe = Promise.resolve(fetchImpl(`${deskUrl}/api/health`, { cache: "no-store", signal: controller.signal }))
      .then((res) => Boolean(res?.ok))
      .catch(() => false)
  } catch {
    clearTimeout(timer)
    return false
  }
  try {
    return await Promise.race([probe, timedOut])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Pure context-menu template builder: builds spelling and edit sections
 * independently and joins non-empty sections with `{ type: "separator" }` so
 * leading/trailing/duplicate separators are unrepresentable.
 */
export function buildContextMenuTemplate(params = {}, { replaceMisspelling, addWordToDictionary } = {}) {
  const editable = Boolean(params?.isEditable)
  const misspelled = typeof params?.misspelledWord === "string" ? params.misspelledWord : ""
  const selected = typeof params?.selectionText === "string" ? params.selectionText.trim() : ""
  if (!editable && !misspelled && !selected) return []

  const sections = []
  if (misspelled) {
    const suggestions = Array.isArray(params.dictionarySuggestions) ? params.dictionarySuggestions : []
    const spelling = suggestions.length
      ? suggestions.map((word) => ({ label: word, click: () => replaceMisspelling?.(word) }))
      : [{ label: "No Guesses Found", enabled: false }]
    sections.push(spelling)
    sections.push([{ label: "Add to Dictionary", click: () => addWordToDictionary?.(misspelled) }])
  }

  const flags = params?.editFlags ?? {}
  if (editable) {
    sections.push([
      { role: "undo", enabled: flags.canUndo !== false },
      { role: "redo", enabled: flags.canRedo !== false },
    ])
    sections.push([
      { role: "cut", enabled: flags.canCut !== false },
      { role: "copy", enabled: flags.canCopy !== false },
      { role: "paste", enabled: flags.canPaste !== false },
      { role: "selectAll", enabled: flags.canSelectAll !== false },
    ])
  } else if (selected) {
    sections.push([{ role: "copy", enabled: flags.canCopy !== false }])
  }

  const items = []
  for (let i = 0; i < sections.length; i += 1) {
    if (i > 0) items.push({ type: "separator" })
    items.push(...sections[i])
  }
  return items
}

const windowArg = (argv) => argv.find((arg) => typeof arg === "string" && arg.startsWith("--window="))?.slice("--window=".length) ?? null

export function startShell(electron, options = {}) {
  const { app, BrowserWindow, Menu, shell, session, nativeTheme, screen, powerMonitor } = electron
  const {
    deskUrl: rawDeskUrl,
    home = os.homedir(),
    argv = process.argv,
    fetch: fetchImpl = globalThis.fetch,
    run = defaultRun,
    exists = fs.existsSync,
    resourcesPath = process.resourcesPath,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    uid = process.getuid?.() ?? 0,
    upWaitMs = 20000,
    upStepMs = 500,
    retryMs = 3000,
    probeTimeoutMs = DESK_PROBE_TIMEOUT_MS,
    resumeCheckDelayMs = 15_000,
  } = options
  const deskUrl = String(rawDeskUrl).replace(/\/+$/, "")
  const deskPort = new URL(deskUrl).port || "80"

  app.setName("Dezzi")
  const userData = electronProfileDir(home)
  app.setPath("userData", userData)
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return Promise.resolve(null)
  }

  const isDeskUrl = (value) => {
    try {
      const url = new URL(value)
      return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1") && (url.port || "80") === deskPort
    } catch {
      return false
    }
  }
  // A web page on this Mac: http or https on localhost or 127.0.0.1, never file://localhost.
  const isLoopbackWeb = (value) => {
    try {
      const url = new URL(value)
      return (url.protocol === "http:" || url.protocol === "https:") && (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    } catch {
      return false
    }
  }
  // Electron has no permission prompt, so it grants a short list a tab gets
  // without one, and nothing else: no camera, microphone, location or
  // notifications for a framed dev app.
  const granted = (permission, url) => ALLOWED_PERMISSIONS.has(permission) && isLoopbackWeb(url)
  const SAFE_APP_SCHEMES = new Set(["codex:", "claude:", "claude-cli:", "cursor:", "opencode:", "vscode:", "zed:", "antigravity:"])
  const isWeb = (value) => {
    try {
      const parsed = new URL(value)
      const protocol = parsed.protocol.toLowerCase()
      if (protocol === "http:" || protocol === "https:") return true
      return SAFE_APP_SCHEMES.has(protocol) && Boolean(parsed.hostname || parsed.pathname.replace(/^\/+/, ""))
    } catch {
      return false
    }
  }
  const windowIdOf = (value) => {
    try {
      const candidate = new URL(value).searchParams.get("window")
      return candidate && WINDOW_ID.test(candidate) ? candidate : "main"
    } catch {
      return "main"
    }
  }

  // ---- Bounds, by window id (?window=), in one null-prototype 0600 file in userData ----
  const ids = new WeakMap()
  const idOf = (win) => {
    const id = ids.get(win)
    return id && WINDOW_ID.test(id) ? id : "main"
  }
  const cleanBounds = (raw) => {
    if (!raw || typeof raw !== "object") return null
    const { x, y, width, height } = raw
    if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) return null
    if (width < 200 || height < 200) return null
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
  }
  const clampToDisplays = (rect) => {
    const displays = screen?.getAllDisplays?.()
    if (!Array.isArray(displays) || displays.length === 0) return rect
    const visible = displays.some((d) => {
      const wa = d?.workArea
      if (!wa) return false
      const overlapX = Math.min(rect.x + rect.width, wa.x + wa.width) - Math.max(rect.x, wa.x)
      const overlapY = Math.min(rect.y + rect.height, wa.y + wa.height) - Math.max(rect.y, wa.y)
      return overlapX >= 64 && overlapY >= 64
    })
    if (visible) return rect
    const wa = (screen.getPrimaryDisplay?.() ?? displays[0])?.workArea
    if (!wa) return rect
    const width = Math.min(rect.width, wa.width)
    const height = Math.min(rect.height, wa.height)
    const x = Math.max(wa.x, Math.min(rect.x, wa.x + wa.width - width))
    const y = Math.max(wa.y, Math.min(rect.y, wa.y + wa.height - height))
    return { x, y, width, height }
  }
  const boundsFile = path.join(userData, "window-bounds.json")
  const bounds = Object.create(null)
  try {
    const parsed = JSON.parse(fs.readFileSync(boundsFile, "utf8"))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [key, val] of Object.entries(parsed)) {
        if (!WINDOW_ID.test(key)) continue
        const clean = cleanBounds(val)
        if (clean) bounds[key] = clean
      }
    }
  } catch {}
  function keepBounds(win) {
    try {
      const id = idOf(win)
      const clean = cleanBounds(win.getBounds())
      if (!clean) return
      delete bounds[id]
      bounds[id] = clean
      const keys = Object.keys(bounds).filter((k) => k !== "main")
      while (Object.keys(bounds).length > MAX_SAVED_BOUNDS && keys.length > 0) {
        delete bounds[keys.shift()]
      }
      writeFileAtomic(boundsFile, JSON.stringify(bounds), { mode: 0o600 })
    } catch {}
  }
  // A saved place for this id, unless a window with that id is up: File ›
  // New Window opens on "/" too, and would land right on top of the first.
  const savedBounds = (url, except = null) => {
    const id = windowIdOf(url)
    const open = BrowserWindow.getAllWindows().filter((w) => w !== except).map(idOf)
    const entry = Object.prototype.hasOwnProperty.call(bounds, id) ? bounds[id] : null
    return entry && !open.includes(id) ? clampToDisplays(entry) : {}
  }

  const storedAppearance = () => {
    try {
      return readAppearance()
    } catch {
      return { accent: null, deskTheme: null }
    }
  }
  const ground = () => {
    const theme = storedAppearance().deskTheme
    if (theme === "light") return LIGHT_GROUND
    if (theme === "dark") return DARK_GROUND
    return nativeTheme?.shouldUseDarkColors === false ? LIGHT_GROUND : DARK_GROUND
  }
  const titleBar = () => ({
    titleBarStyle: "hidden",
    titleBarOverlay: { height: STRIP_HEIGHT },
    trafficLightPosition: { x: 13, y: 12 },
    backgroundColor: ground(),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  })
  // In the stored accent and theme, as the desk serves it: the page shows when
  // the desk does not answer, so it reads the store itself.
  const formatOfflineUrl = (renderOffline) => {
    const { accent, deskTheme } = storedAppearance()
    // The sealed shell lives inside Dezzi.app. The service is installed separately.
    const repoRoot = resourcesPath && REPO_ROOT === path.join(resourcesPath, "app")
      ? JSON.stringify(path.join(deskSupportDir(home), "app"))
      : REPO_ROOT
    return `data:text/html;charset=utf-8,${encodeURIComponent(renderOffline({ repoRoot, accent, theme: deskTheme }))}`
  }

  let lastUsed = null

  function wire(win) {
    const contents = win.webContents
    win.on("focus", () => (lastUsed = win))
    win.on("close", () => keepBounds(win))
    win.on("closed", () => {
      forgetOffline(win)
      if (lastUsed === win) lastUsed = null
    })
    contents.setWindowOpenHandler((details) => {
      // Only the title bar here: these options win over the features the page
      // passes, and a tab pulled out of the strip names its window's place
      // and size (left, top, width, height), which must hold.
      if (isDeskUrl(details.url)) return { action: "allow", overrideBrowserWindowOptions: titleBar() }
      if (isWeb(details.url)) Promise.resolve(shell.openExternal(details.url)).catch(() => {})
      return { action: "deny" }
    })
    contents.on("did-create-window", (child, details = {}) => {
      // A window the page opened without a place goes where that id was last.
      // Electron hands over the options it built, with x and y from the
      // page's left and top.
      const named = details.options?.x !== undefined || details.options?.y !== undefined
      const saved = named ? {} : savedBounds(details.url ?? "", child)
      if (saved.width) child.setBounds(saved)
      ids.set(child, windowIdOf(details.url ?? ""))
      wire(child)
    })
    const noteId = (url) => {
      if (isDeskUrl(url)) ids.set(win, windowIdOf(url))
    }
    contents.on("did-navigate", (_event, url) => noteId(url))
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (isMainFrame !== false) noteId(url)
    })
    contents.on("will-navigate", (event, url) => {
      // On the offline page, a navigation is the person pressing Try again:
      // the page is a data: URL, so its own reload and poll reach no desk.
      if (offline.has(win)) {
        event.preventDefault()
        askDesk(win)
        return
      }
      if (isDeskUrl(url)) return
      event.preventDefault()
      if (isWeb(url)) Promise.resolve(shell.openExternal(url)).catch(() => {})
    })
    // The desk went away under the window.
    contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || !isDeskUrl(url)) return
      showOffline(win, url)
    })
    // Native spelling suggestions and edit actions on right-click inside text
    // fields (including the note composer in framed editor tabs) and selected text.
    contents.on("context-menu", (_event, params = {}) => {
      const items = buildContextMenuTemplate(params, {
        replaceMisspelling: (word) => contents.replaceMisspelling?.(word),
        addWordToDictionary: (word) => contents.session?.addWordToSpellCheckerDictionary?.(word),
      })
      if (items.length) Menu.buildFromTemplate(items).popup?.({ window: win })
    })
  }

  // Windows showing the offline page: { url to load back, timer, asking }.
  //   offline --tick or Try again, desk answers--> the desk URL loads
  //   offline --tick or Try again while one ask is out--> nothing (one at a time)
  //   offline --window closed--> forgotten immediately
  const offline = new WeakMap()

  async function askDesk(win) {
    const state = offline.get(win)
    if (!state || state.asking) return
    state.asking = true
    let up = false
    try {
      up = await deskAnswers(fetchImpl, deskUrl, probeTimeoutMs)
    } finally {
      state.asking = false
    }
    if (win.isDestroyed?.()) return forgetOffline(win)
    if (!up || offline.get(win) !== state) return
    forgetOffline(win)
    win.webContents.loadURL(state.url).catch(() => {})
  }

  function forgetOffline(win) {
    const state = offline.get(win)
    if (state) clearInterval(state.timer)
    offline.delete(win)
  }

  /** The desk's own offline page in `win`, asking again until the desk answers, then `url`. */
  function showOffline(win, url) {
    forgetOffline(win)
    const state = { url, asking: false, timer: null }
    offline.set(win, state)
    state.timer = setInterval(() => {
      if (win.isDestroyed?.()) return forgetOffline(win)
      askDesk(win)
    }, retryMs)
    state.timer.unref?.()
    if (cachedOfflinePage) {
      win.webContents.loadURL(formatOfflineUrl(cachedOfflinePage)).catch(() => {})
      return Promise.resolve()
    }
    return loadOfflinePage().then((renderOffline) => {
      if (win.isDestroyed?.() || offline.get(win) !== state) return
      win.webContents.loadURL(formatOfflineUrl(renderOffline)).catch(() => {})
    })
  }

  /** A window on `url`; with `load: false` it shows only the ground color until the caller loads it. */
  function openWindow(url, { load = true } = {}) {
    const win = new BrowserWindow({ width: 1280, height: 860, minWidth: 480, minHeight: 320, ...titleBar(), ...savedBounds(url) })
    ids.set(win, windowIdOf(url))
    wire(win)
    lastUsed = win
    if (load) win.loadURL(url).catch(() => {})
    return win
  }

  const firstUrl = () => {
    const asked = windowArg(argv)
    return asked && isDeskUrl(asked) ? asked : `${deskUrl}/`
  }

  function triggerUpdateCheck() {
    const focused = BrowserWindow.getFocusedWindow?.()
    const existing =
      (focused && !focused.isDestroyed?.() ? focused : null) ??
      (lastUsed && !lastUsed.isDestroyed?.() ? lastUsed : null) ??
      BrowserWindow.getAllWindows().find((w) => w && !w.isDestroyed?.()) ??
      null
    const opened = !existing
    const win = existing ?? openWindow(`${deskUrl}/`)
    if (win.isMinimized?.()) win.restore?.()
    win.focus?.()
    if (offline.has(win)) return askDesk(win)
    const run = () => {
      if (win.isDestroyed?.() || offline.has(win)) return
      Promise.resolve(
        win.webContents.executeJavaScript?.("window.__dezziUpdateInspector?.open({ check: true })")
      ).catch(() => {})
    }
    const loading = opened || Boolean(win.webContents.isLoading?.())
    if (loading) {
      if (typeof win.webContents.once === "function") {
        win.webContents.once("did-finish-load", run)
      } else {
        let done = false
        win.webContents.on?.("did-finish-load", () => {
          if (done) return
          done = true
          run()
        })
      }
      return
    }
    run()
  }

  let resumeTimer = null
  const clearResumeTimer = () => {
    if (resumeTimer !== null) {
      clearTimeout(resumeTimer)
      resumeTimer = null
    }
  }
  const onResume = () => {
    clearResumeTimer()
    resumeTimer = setTimeout(() => {
      resumeTimer = null
      Promise.resolve(
        fetchImpl(`${deskUrl}/api/update/check`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
      ).catch(() => {})
    }, Math.max(0, resumeCheckDelayMs))
    resumeTimer.unref?.()
  }

  function runDeskFind(win, action) {
    const target = win ?? BrowserWindow.getFocusedWindow?.()
    if (!target || target.isDestroyed?.() || offline.has(target)) return
    Promise.resolve(
      target.webContents.executeJavaScript?.(`window.__dezziFind?.(${JSON.stringify(action)})`)
    ).catch(() => {})
  }

  function menu() {
    const template = [
      {
        label: "Dezzi",
        submenu: [
          { role: "about" },
          { label: "Check for Updates…", click: () => triggerUpdateCheck() },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      // As Chrome's File › New Window opens the app's start URL: the page
      // opening on "/" while other windows are up takes an id of its own.
      { label: "File", submenu: [{ label: "New Window", accelerator: "CmdOrCtrl+N", click: () => openWindow(`${deskUrl}/`) }] },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "pasteAndMatchStyle" },
          { role: "delete" },
          { role: "selectAll" },
          { type: "separator" },
          { label: "Find…", accelerator: "CmdOrCtrl+F", click: (_item, win) => runDeskFind(win, "open") },
          { label: "Find Next", accelerator: "CmdOrCtrl+G", click: (_item, win) => runDeskFind(win, "next") },
          { label: "Find Previous", accelerator: "Shift+CmdOrCtrl+G", click: (_item, win) => runDeskFind(win, "prev") },
          { label: "Use Selection for Find", accelerator: "CmdOrCtrl+E", click: (_item, win) => runDeskFind(win, "use-selection") },
        ],
      },
      {
        label: "View",
        submenu: [
          // ⌘R reloads the active tab at the top, matching the strip's Reload
          // button; Reload Window stays on ⇧⌘R (as Close Window is ⇧⌘W).
          {
            label: "Reload This Tab",
            accelerator: "CmdOrCtrl+R",
            click: (_item, win) => {
              const target = win ?? BrowserWindow.getFocusedWindow?.()
              if (!target || target.isDestroyed?.()) return
              if (offline.has(target)) return askDesk(target)
              Promise.resolve(target.webContents.executeJavaScript?.('document.getElementById("reload")?.click()')).catch(() => {})
            },
          },
          { role: "reload", label: "Reload Window", accelerator: "Shift+CmdOrCtrl+R" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      // ⌘W, ⌘T and ⌘1–⌘9 stay with the page, which closes, opens and
      // switches tabs with them; Close Window is ⇧⌘W, as in Chrome.
      {
        label: "Window",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          { type: "separator" },
          { role: "front" },
          { type: "separator" },
          { role: "close", label: "Close Window", accelerator: "Shift+CmdOrCtrl+W" },
        ],
      },
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
    return template
  }

  async function waitForDesk() {
    if (await deskAnswers(fetchImpl, deskUrl, probeTimeoutMs)) return true
    if (exists(deskPlistPath(home))) await run("/bin/launchctl", ["kickstart", `gui/${uid}/${DESK_LABEL}`])
    for (let waited = 0; waited < upWaitMs; waited += upStepMs) {
      await sleep(upStepMs)
      if (await deskAnswers(fetchImpl, deskUrl, probeTimeoutMs)) return true
    }
    return false
  }

  app.on("window-all-closed", () => app.quit())

  const ready = app.whenReady().then(async () => {
    app.userAgentFallback = `${app.userAgentFallback ?? ""} ${UA_TOKEN}`.trim()
    // Prefer the macOS-grid-inset PNG written into Contents/Resources so the Dock
    // and Cmd+Tab switcher match native app icon sizes instead of full-bleed 512 px.
    const bundledIcon = resourcesPath ? path.join(resourcesPath, DOCK_ICON_FILE) : null
    const iconPath = bundledIcon && exists(bundledIcon) ? bundledIcon : exists(APP_ICON) ? APP_ICON : null
    if (iconPath) app.dock?.setIcon?.(iconPath)
    app.setAboutPanelOptions?.({
      applicationName: "Dezzi",
      applicationVersion: APP_VERSION,
      version: process.versions?.electron ? `Electron ${process.versions.electron}` : "",
      ...(iconPath ? { iconPath } : {}),
    })
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
      callback(granted(permission, details?.requestingUrl ?? ""))
    )
    // Electron answers yes to every check by default, so checks get the same rule.
    session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => granted(permission, requestingOrigin ?? ""))
    session.defaultSession.setSpellCheckerEnabled?.(true)
    menu()
    powerMonitor?.on?.("resume", onResume)
    app.on("will-quit", () => {
      clearResumeTimer()
      powerMonitor?.removeListener?.("resume", onResume)
    })
    app.on("second-instance", (_event, commandLine) => {
      const asked = windowArg(commandLine ?? [])
      if (asked && isDeskUrl(asked)) return openWindow(asked)
      const win = lastUsed && !lastUsed.isDestroyed?.() ? lastUsed : BrowserWindow.getAllWindows()[0]
      if (!win) return openWindow(`${deskUrl}/`)
      if (win.isMinimized?.()) win.restore()
      win.focus()
    })
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) openWindow(`${deskUrl}/`)
    })
    // The window shows at once, in the ground color, while the desk is asked
    // for; a desk that stays down gets the offline page, which keeps asking.
    const url = firstUrl()
    const first = openWindow(url, { load: false })
    const up = await waitForDesk()
    if (first.isDestroyed?.()) return first
    if (up) first.loadURL(url).catch(() => {})
    else await showOffline(first, url)
    return first
  })
  return ready
}
