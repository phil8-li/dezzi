/**
 * The Electron window's main process: windows on the desk page, nothing more.
 * The desk (desk-server.mjs, run by the LaunchAgent) does all the work, as it
 * does for the Chrome window; the page draws its tab strip in the title bar
 * from the Window Controls Overlay, which `titleBarOverlay` turns on.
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
import { DOCK_ICON_FILE, electronProfileDir } from "./electron-app.mjs"
import { readAccent } from "../../runtime/appearance.mjs"
import { DESK_LIGHT, offlinePage } from "./shell-page.mjs"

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
// The strip height the page falls back to (shell-page.mjs, --strip-h).
const STRIP_HEIGHT = 38
export const UA_TOKEN = "DezziMac"
export const ALLOWED_PERMISSIONS = new Set(["clipboard-read", "clipboard-sanitized-write", "fullscreen", "pointerLock"])

const defaultRun = (cmd, argv) =>
  new Promise((resolve) => execFile(cmd, argv, (error) => resolve({ code: error ? (error.code ?? 1) : 0 })))

async function deskAnswers(fetchImpl, deskUrl) {
  try {
    const res = await fetchImpl(`${deskUrl}/api/health`, { cache: "no-store" })
    return Boolean(res?.ok)
  } catch {
    return false
  }
}

const windowArg = (argv) => argv.find((arg) => typeof arg === "string" && arg.startsWith("--window="))?.slice("--window=".length) ?? null

export function startShell(electron, options = {}) {
  const { app, BrowserWindow, Menu, shell, session, nativeTheme } = electron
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
      return new URL(value).searchParams.get("window") || "main"
    } catch {
      return "main"
    }
  }

  // ---- Bounds, by window id (?window=), in one file in userData ----
  // Each window's id is the one it was opened with, then the one its page
  // names on a desk URL (it gives a new window an id with replaceState). Not
  // read from its URL, which is "" before the first load and data: offline.
  const ids = new WeakMap()
  const idOf = (win) => ids.get(win) ?? "main"
  const boundsFile = path.join(userData, "window-bounds.json")
  let bounds = {}
  try {
    bounds = JSON.parse(fs.readFileSync(boundsFile, "utf8")) || {}
  } catch {}
  function keepBounds(win) {
    try {
      bounds[idOf(win)] = win.getBounds()
      fs.mkdirSync(userData, { recursive: true })
      fs.writeFileSync(boundsFile, JSON.stringify(bounds))
    } catch {}
  }
  // A saved place for this id, unless a window with that id is up: File ›
  // New Window opens on "/" too, and would land right on top of the first.
  const savedBounds = (url, except = null) => {
    const id = windowIdOf(url)
    const open = BrowserWindow.getAllWindows().filter((w) => w !== except).map(idOf)
    return bounds[id] && !open.includes(id) ? bounds[id] : {}
  }

  const ground = () => (nativeTheme?.shouldUseDarkColors === false ? DESK_LIGHT.ground : DARK_GROUND)
  const titleBar = () => ({
    titleBarStyle: "hidden",
    titleBarOverlay: { height: STRIP_HEIGHT },
    trafficLightPosition: { x: 13, y: 12 },
    backgroundColor: ground(),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  })
  // In the stored accent, as the desk serves it: the page shows when the desk
  // does not answer, so it reads the store itself.
  const offlineUrl = () => `data:text/html;charset=utf-8,${encodeURIComponent(offlinePage({ repoRoot: REPO_ROOT, accent: readAccent() }))}`

  let lastUsed = null

  function wire(win) {
    const contents = win.webContents
    win.on("focus", () => (lastUsed = win))
    win.on("close", () => keepBounds(win))
    win.on("closed", () => {
      if (lastUsed === win) lastUsed = null
    })
    contents.setWindowOpenHandler((details) => {
      // Only the title bar here: these options win over the features the page
      // passes, and a tab pulled out of the strip names its window's place
      // and size (left, top, width, height), which must hold.
      if (isDeskUrl(details.url)) return { action: "allow", overrideBrowserWindowOptions: titleBar() }
      if (isWeb(details.url)) shell.openExternal(details.url)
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
      if (isWeb(url)) shell.openExternal(url)
    })
    // The desk went away under the window.
    contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || !isDeskUrl(url)) return
      showOffline(win, url)
    })
    // Native spelling suggestions and edit actions on right-click inside text
    // fields (including the note composer in framed editor tabs) and selected text.
    contents.on("context-menu", (_event, params = {}) => {
      const editable = Boolean(params.isEditable)
      const misspelled = typeof params.misspelledWord === "string" ? params.misspelledWord : ""
      const selected = typeof params.selectionText === "string" ? params.selectionText.trim() : ""
      if (!editable && !misspelled && !selected) return
      const items = []
      if (misspelled) {
        const suggestions = Array.isArray(params.dictionarySuggestions) ? params.dictionarySuggestions : []
        if (suggestions.length) {
          for (const word of suggestions) {
            items.push({ label: word, click: () => contents.replaceMisspelling?.(word) })
          }
        } else {
          items.push({ label: "No Guesses Found", enabled: false })
        }
        items.push({ type: "separator" })
        items.push({
          label: "Add to Dictionary",
          click: () => contents.session?.addWordToSpellCheckerDictionary?.(misspelled),
        })
        items.push({ type: "separator" })
      }
      const flags = params.editFlags ?? {}
      if (editable) {
        items.push(
          { role: "undo", enabled: flags.canUndo !== false },
          { role: "redo", enabled: flags.canRedo !== false },
          { type: "separator" },
          { role: "cut", enabled: flags.canCut !== false },
          { role: "copy", enabled: flags.canCopy !== false },
          { role: "paste", enabled: flags.canPaste !== false },
          { role: "selectAll", enabled: flags.canSelectAll !== false }
        )
      } else if (selected) {
        items.push({ role: "copy", enabled: flags.canCopy !== false })
      }
      if (items.length) Menu.buildFromTemplate(items).popup?.({ window: win })
    })
  }

  // Windows showing the offline page: { url to load back, timer, asking }.
  //   offline --tick or Try again, desk answers--> the desk URL loads
  //   offline --tick or Try again while one ask is out--> nothing (one at a time)
  //   offline --window closed--> forgotten at the next tick
  const offline = new WeakMap()

  async function askDesk(win) {
    const state = offline.get(win)
    if (!state || state.asking) return
    state.asking = true
    const up = await deskAnswers(fetchImpl, deskUrl)
    state.asking = false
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
    win.webContents.loadURL(offlineUrl()).catch(() => {})
    state.timer = setInterval(() => {
      if (win.isDestroyed?.()) return forgetOffline(win)
      askDesk(win)
    }, retryMs)
    state.timer.unref?.()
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

  function menu() {
    const template = [
      {
        label: "Dezzi",
        submenu: [{ role: "about" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }],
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
    if (await deskAnswers(fetchImpl, deskUrl)) return true
    if (exists(deskPlistPath(home))) await run("/bin/launchctl", ["kickstart", `gui/${uid}/${DESK_LABEL}`])
    for (let waited = 0; waited < upWaitMs; waited += upStepMs) {
      await sleep(upStepMs)
      if (await deskAnswers(fetchImpl, deskUrl)) return true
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
    else showOffline(first, url)
    return first
  })
  return ready
}
