#!/usr/bin/env node

/**
 * Installs Dezzi as a Mac app without compiling or signing anything.
 *
 *   node desktop/mac/install.mjs                 install (LaunchAgent + Chrome app) and open it;
 *                                                keeps the Electron window when that is installed
 *   node desktop/mac/install.mjs --electron      install the Electron window in place of the Chrome app
 *   node desktop/mac/install.mjs --chrome        go back from the Electron window to the Chrome app
 *   node desktop/mac/install.mjs --dry-run       print the plan, change nothing
 *   node desktop/mac/install.mjs --start         (re)start the desk server, reopening its editors
 *   node desktop/mac/install.mjs --stop          stop the desk server until next login/--start
 *   node desktop/mac/install.mjs --status        LaunchAgent, health, start screen, app
 *   node desktop/mac/install.mjs --app-window    fallback: open a Chrome --app window instead of the shim
 *   node desktop/mac/install.mjs --verify-window launch the installed app over CDP and check it loads
 *   node desktop/mac/install.mjs --uninstall [--yes]
 *
 * Why this shape: nothing is compiled or signed, so the app runs without an
 * Apple Developer certificate or Gatekeeper quarantine prompts. It uses
 * Apple's launchctl/open/osascript, your existing node, and the app shim
 * Chrome writes for an installed web app. The Electron window (--electron)
 * downloads stock Electron at a pinned version, checks its SHA-256, and only
 * renames it (electron-app.mjs); a Mac whose security tool blocks Electron
 * keeps the Chrome window.
 */

import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"

import { DEFAULT_DESK_PORT } from "../../runtime/mac-desk.mjs"
import { deskAgent, deskHealth, runCommand as run } from "./agent.mjs"
import { callJson } from "./editor-start.mjs"
import {
  APP_FEATURES,
  CHROME_BINARY,
  appShim,
  appWindowArgs,
  chromeProfileDir,
  openChrome,
  profileInUse,
  quitProfileChrome,
  shimOpenArgs,
} from "./chrome-pipe.mjs"
import {
  ELECTRON,
  ElectronFetchError,
  buildApp,
  electronActivateCommand,
  electronApp,
  electronBinary,
  electronDownloadUrl,
  electronInstalled,
  electronProfileDir,
  electronStagingDir,
  fetchElectron,
  foreignAppAt,
  installedElectronVersion,
  preferredElectronApp,
  quitElectronApp,
  registerApp,
  removeElectronFiles,
  startCheck,
  userElectronApp,
} from "./electron-app.mjs"
import { LABEL, buildPlist, logDir, plistPath } from "./launch-agent.mjs"
import { TABS_KEY, isDeskTitle } from "./shell-page.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..", "..")
const SERVER = path.join(HERE, "desk-server.mjs")
const PORT = Number(process.env.DEZZI_DESK_PORT) || DEFAULT_DESK_PORT
// The app is installed from localhost, the site of the editors it frames
// (runtime/mac-desk.mjs). Its manifest id is this URL, so an app installed
// from 127.0.0.1 is another app to Chrome, and is removed on install.
const DESK_URL = `http://localhost:${PORT}/`
// The address the app had before 2026-10-10: carryTabs, the old app's removal
// and its uninstall exist for Macs that installed then. Remove them after
// 2027-04-10.
const OLD_DESK_URL = `http://127.0.0.1:${PORT}/`
// What this script itself asks the desk: the address it binds, whichever way
// node resolves localhost.
const DESK_API = OLD_DESK_URL
const HOME = os.homedir()
const UID = process.getuid()
const DOMAIN = `gui/${UID}`
const SHIM = appShim(HOME)
const SHIM_LOADER = path.join(SHIM, "Contents", "MacOS", "app_mode_loader")
const PROFILE = chromeProfileDir(HOME)
const MARKER = path.join(path.dirname(PROFILE), ".installed-by-dezzi")
const LOG_FILE = path.join(logDir(HOME), "desk.log")
const agent = deskAgent({ domain: DOMAIN, label: LABEL, plistFile: plistPath(HOME), deskApi: DESK_API, log: (line) => say(line) })

const KNOWN_FLAGS = new Set([
  "--help",
  "-h",
  "--dry-run",
  "--yes",
  "--electron",
  "--chrome",
  "--uninstall",
  "--status",
  "--start",
  "--stop",
  "--verify-window",
  "--app-window",
])
const ACTION_FLAGS = ["--uninstall", "--status", "--start", "--stop", "--verify-window", "--app-window"]
const rawArgs = process.argv.slice(2)
const unknownFlags = rawArgs.filter((arg) => !KNOWN_FLAGS.has(arg))
if (unknownFlags.length) {
  console.error(`\n  dezzi desk: unknown option${unknownFlags.length === 1 ? "" : "s"}: ${unknownFlags.join(", ")}. Run with --help for options.\n`)
  process.exit(2)
}
const args = new Set(rawArgs)
if (args.has("--electron") && args.has("--chrome")) {
  console.error("\n  dezzi desk: choose either --electron or --chrome, not both.\n")
  process.exit(2)
}
const activeActions = ACTION_FLAGS.filter((flag) => args.has(flag))
if (activeActions.length > 1) {
  console.error(`\n  dezzi desk: conflicting actions: ${activeActions.join(", ")}.\n`)
  process.exit(2)
}
const DRY = args.has("--dry-run")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const say = (line = "") => console.log(line)
const step = (n, total, line) => say(`\n[${n}/${total}] ${line}`)
const warn = (line) => say(`  !! ${line}`)

/**
 * The node launchd should run. Homebrew's `process.execPath` is the versioned
 * Cellar path, which disappears on `brew upgrade`; the /opt/homebrew/bin/node
 * symlink survives it. Use the stable symlink when it is the same binary.
 */
function stableNodePath() {
  const real = fs.realpathSync(process.execPath)
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir || !path.isAbsolute(dir)) continue
    const candidate = path.join(dir, "node")
    try {
      if (candidate !== real && fs.realpathSync(candidate) === real) return candidate
    } catch {
      /* not there */
    }
  }
  return process.execPath
}

const health = () => deskHealth(DESK_API)

function putTabs(body) {
  return new Promise((resolve) => {
    const req = http.request(`${DESK_API}api/tabs`, { method: "PUT", timeout: 3000 }, (res) => {
      res.resume()
      res.on("end", () => resolve(res.statusCode === 200))
    })
    req.on("timeout", () => req.destroy())
    req.on("error", () => resolve(false))
    req.end(body)
  })
}

/**
 * Hands the desk the tabs the window on 127.0.0.1 saved in that origin's
 * storage, so the window on localhost opens with them (it restores from
 * GET /api/tabs). That window was quit before it ever ran a page that mirrors
 * its tabs, so they are read here: from a page on the old origin, the desk's
 * offline page, which runs no tab code of its own.
 */
async function carryTabs(chrome) {
  const created = await chrome.send("Target.createTarget", { url: `${OLD_DESK_URL}offline.html` })
  const targetId = created.result?.targetId
  if (!targetId) return false
  try {
    const sessionId = (await chrome.send("Target.attachToTarget", { targetId, flatten: true })).result?.sessionId
    if (!sessionId) return false
    const expression = `document.readyState === "complete" && location.origin === ${JSON.stringify(OLD_DESK_URL.slice(0, -1))} ? (localStorage.getItem(${JSON.stringify(TABS_KEY)}) ?? "") : null`
    const saved = await waitFor(async () => {
      const value = (await chrome.send("Runtime.evaluate", { expression, returnByValue: true }, 5000, sessionId)).result?.result?.value
      return typeof value === "string" ? { value } : null
    }, 8000, 250)
    return Boolean(saved?.value) && (await putTabs(saved.value))
  } finally {
    await chrome.send("Target.closeTarget", { targetId })
  }
}

async function waitFor(fn, ms, every = 500) {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > deadline) return null
    await sleep(every)
  }
}

function plan() {
  const nodePath = stableNodePath()
  const plist = buildPlist({
    nodePath,
    serverPath: SERVER,
    repoRoot: REPO_ROOT,
    env: { PATH: process.env.PATH, HOME, LANG: process.env.LANG ?? "en_US.UTF-8" },
    logFile: LOG_FILE,
    port: PORT === DEFAULT_DESK_PORT ? undefined : PORT,
  })
  return { nodePath, plist }
}

function preflight({ electron = false } = {}) {
  say(`  node: ${process.execPath} (${process.version})`)
  if (electron) {
    say(`  architecture: ${process.arch}`)
    if (!ELECTRON.zips[process.arch]) throw new Error(`Electron for Mac comes for arm64 and x64, not ${process.arch}.`)
    return
  }
  const chrome = fs.existsSync(CHROME_BINARY)
  say(`  Chrome: ${chrome ? CHROME_BINARY : "NOT FOUND"}`)
  if (!chrome) throw new Error("Chrome is required: the app window is a Chrome-installed web app.")
}

async function writeAgent({ plist }) {
  fs.mkdirSync(logDir(HOME), { recursive: true })
  fs.mkdirSync(path.dirname(plistPath(HOME)), { recursive: true })
  fs.writeFileSync(plistPath(HOME), plist)
  run("/usr/bin/plutil", ["-lint", plistPath(HOME)])
  await agent.restartAgent({ action: "reload", save: true })
}

async function installPwa() {
  if (profileInUse(PROFILE)) {
    say("  the Dezzi app is open: quitting it to update the install")
    if (!(await quitProfileChrome(PROFILE))) {
      throw new Error(`A Chrome instance is using ${PROFILE}. Quit the Dezzi app (⌘Q) and run the installer again.`)
    }
  }
  fs.mkdirSync(path.dirname(PROFILE), { recursive: true })
  if (!fs.existsSync(MARKER)) fs.writeFileSync(MARKER, `${new Date().toISOString()}\n`)
  const chrome = await openChrome({ userDataDir: PROFILE, args: ["--no-startup-window"] })
  try {
    // The app on 127.0.0.1 goes first, so one Dezzi app remains. It
    // writes the same shim, so the new one is written only once the old one is
    // gone. Its window's tabs go to the desk first.
    if (!(await chrome.send("PWA.getOsAppState", { manifestId: OLD_DESK_URL })).error) {
      say(`  tabs of the app on ${OLD_DESK_URL}: ${(await carryTabs(chrome)) ? "kept by the desk" : "none found"}`)
      const removed = await chrome.send("PWA.uninstall", { manifestId: OLD_DESK_URL }, 30000)
      if (removed.error) throw new Error(`PWA.uninstall of the app on ${OLD_DESK_URL} failed: ${removed.error.message}`)
      await waitFor(() => !fs.existsSync(SHIM_LOADER), 15000)
      say(`  removed the app installed from ${OLD_DESK_URL}`)
    }
    // PWA.install refuses an app that is already installed ("Couldn't fetch
    // install info"), so a re-run keeps the registration unless the shim is gone.
    let installed = !(await chrome.send("PWA.getOsAppState", { manifestId: DESK_URL })).error
    if (installed && !fs.existsSync(SHIM_LOADER)) {
      await chrome.send("PWA.uninstall", { manifestId: DESK_URL })
      installed = false
    }
    if (installed) {
      say("  already installed in this profile: kept")
    } else {
      const result = await chrome.send("PWA.install", { manifestId: DESK_URL, installUrlOrBundleUrl: DESK_URL }, 60000)
      if (result.error) throw new Error(`PWA.install failed: ${result.error.message}`)
      say("  PWA.install: ok")
    }
    // CDP installs can default to "open in a browser tab"; the desk needs its own window.
    const mode = await chrome.send("PWA.changeAppUserSettings", { manifestId: DESK_URL, displayMode: "standalone" })
    say(`  display mode standalone: ${mode.error ? mode.error.message : "ok"}`)
    await waitFor(() => fs.existsSync(SHIM_LOADER), 15000)
  } finally {
    await chrome.close()
  }
}

function checkShim() {
  return { exists: fs.existsSync(SHIM_LOADER) }
}

function openAppWindow() {
  const child = spawn(CHROME_BINARY, appWindowArgs([`--app=${DESK_URL}`], HOME), { detached: true, stdio: "ignore" })
  child.unref()
}

/** Opens the app the way its Dock icon does, plus APP_FEATURES (chrome-pipe.mjs shimOpenArgs). */
const openShim = (options) => run("/usr/bin/open", shimOpenArgs(HOME), options)

async function agentStep(n, total, p) {
  step(n, total, `LaunchAgent ${LABEL}`)
  say(`  plist: ${plistPath(HOME)}`)
  say(`  runs:  ${p.nodePath} ${SERVER}`)
  say(`  logs:  ${LOG_FILE}`)
  if (DRY) {
    say("  (dry run) would save the open editors for resume, write this plist, then launchctl bootout + bootstrap " + DOMAIN)
    say(p.plist.split("\n").map((l) => `    ${l}`).join("\n"))
  } else {
    await writeAgent(p)
    const up = await waitFor(() => health(), 20000)
    if (!up) throw new Error(`The desk did not answer on ${DESK_API}api/health. See ${LOG_FILE}.`)
    say(`  health: ok (pid ${up.pid})`)
    const ss = await waitFor(async () => {
      const h = await health()
      return h?.startScreen?.ready ? h.startScreen : null
    }, 30000)
    say(ss ? `  start screen: ${ss.url} (${ss.owned ? "started by the desk" : "already running, reused"})` : "  start screen: not up yet (the desk keeps trying)")
  }
}

/**
 * Plain install keeps the window kind that is installed; --electron and
 * --chrome switch.
 */
async function install() {
  if (args.has("--chrome")) {
    // The Electron app goes only once the Chrome app is installed and its shim
    // checked, so a Chrome flow that fails leaves the Mac its Electron window.
    try {
      await installChrome()
    } catch (error) {
      if (electronInstalled(HOME)) error.message += `\n  The Electron window is still installed. To stay on it: node desktop/mac/install.mjs --electron`
      throw error
    }
    if (electronInstalled(HOME) || fs.existsSync(electronProfileDir(HOME))) {
      say("\nRemove the Electron window")
      await removeElectronApp()
    }
    return
  }
  if (args.has("--electron") || electronInstalled(HOME)) return installElectron()
  return installChrome()
}

async function installChrome() {
  const total = 5
  const p = plan()
  step(1, total, "Preflight")
  preflight()

  await agentStep(2, total, p)

  step(3, total, `Chrome web app (profile ${PROFILE})`)
  if (DRY) {
    say(`  (dry run) would launch Chrome with --user-data-dir=<profile> --remote-debugging-pipe --enable-devtools-pwa-handler`)
    say(`  send PWA.uninstall {manifestId: "${OLD_DESK_URL}"} if an app from that address is installed`)
    say(`  and send PWA.install {manifestId: "${DESK_URL}", installUrlOrBundleUrl: "${DESK_URL}"}`)
  } else {
    await installPwa()
  }

  step(4, total, "Verify the app shim")
  if (DRY) {
    say(`  (dry run) would check that ${SHIM_LOADER} exists`)
  } else {
    const shim = checkShim()
    if (!shim.exists) throw new Error(`Chrome did not write ${SHIM}. Try again, or use --app-window.`)
    say(`  ${SHIM_LOADER}`)
  }

  step(5, total, "Open Dezzi")
  if (DRY) {
    say(`  (dry run) would run: open "${SHIM}" --args ${APP_FEATURES}`)
    say("\nDry run: nothing was written, loaded or launched.")
    return
  }
  openShim()
  say(`  opened ${SHIM}`)
  say(`\nInstalled. Dezzi is in ~/Applications/Chrome Apps and can be kept in the Dock.`)
  say(`Uninstall: node ${path.join(HERE, "install.mjs")} --uninstall --yes`)
}

// The desk page's origin, as the Electron entry names it (no slash).
const DESK_ORIGIN = DESK_URL.slice(0, -1)

/** Says why Electron cannot run here, and what the Mac app is now. */
function refuseElectron(check) {
  if (check.reason === "blocked") {
    say(`\n${check.tool} blocks Electron on this Mac: it has no allow rule.`)
    say("To use the Electron window, ask for an allow rule for these files:")
    for (const file of check.files) say(`  ${file.sha256}  ${file.path}`)
  } else if (check.reason === "killed") {
    say("\nmacOS stopped Electron when it started. A security tool on this Mac blocks it.")
  } else {
    say(`\nElectron did not start: ${check.detail}.`)
  }
  say(fs.existsSync(SHIM) ? "The Mac app keeps its Chrome window." : "Install the Chrome window with: node desktop/mac/install.mjs")
}

/**
 * The Electron window, in an order where a refusal changes nothing: Electron
 * is fetched and checked before the LaunchAgent or the Chrome app is touched.
 */
async function installElectron() {
  const total = 7
  const p = plan()
  const targetApp = preferredElectronApp(HOME)
  const staging = electronStagingDir(HOME)
  const zip = ELECTRON.zips[process.arch]
  // A re-run on the version already installed at the preferred path keeps it: no second download.
  const kept = installedElectronVersion(HOME, { app: targetApp }) === ELECTRON.version && electronInstalled(HOME, { app: targetApp })
  step(1, total, "Preflight")
  preflight({ electron: true })
  if (foreignAppAt(HOME, { app: targetApp })) {
    say(`\n${targetApp} is there and this installer did not make it. Move it away, then run the installer again.`)
    process.exitCode = 1
    return
  }

  step(2, total, `Electron ${ELECTRON.version}`)
  let staged = null
  if (kept) {
    say(`  already installed in ${targetApp}: kept`)
  } else if (DRY) {
    const from = process.env.DEZZI_ELECTRON_ZIP || electronDownloadUrl(zip.name)
    say(`  (dry run) would download ${from}`)
    say(`  into ${staging}, check SHA-256 ${zip.sha256}, and unzip it with /usr/bin/ditto -x -k`)
  } else {
    try {
      staged = await fetchElectron({ home: HOME })
      say(`  checked and unzipped: ${staged}`)
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true })
      say(`\n${error.message}`)
      if (!(error instanceof ElectronFetchError)) throw error
      process.exitCode = 1
      return
    }
  }

  step(3, total, "Can Electron start on this Mac?")
  if (kept) {
    say("  it ran before: skipped")
  } else if (DRY) {
    say("  (dry run) would ask /usr/local/bin/santactl fileinfo about its six executables when Santa is installed,")
    say(`  else run Electron as node (ELECTRON_RUN_AS_NODE=1) and expect ${ELECTRON.version}`)
  } else {
    const check = await startCheck({ app: staged })
    if (!check.ok) {
      fs.rmSync(staging, { recursive: true, force: true })
      refuseElectron(check)
      process.exitCode = 1
      return
    }
    say(`  Electron answers: ${ELECTRON.version}`)
  }

  await agentStep(4, total, p)

  step(5, total, `Build ${targetApp}`)
  if (DRY) {
    say(`  (dry run) would move Electron.app to ${targetApp}, name it Dezzi in its Info.plist,`)
    say(`  build its icon with sips and iconutil, and write Contents/Resources/app (main.mjs loads ${DESK_URL})`)
  } else {
    if (!(await quitElectronApp(HOME))) throw new Error("The Dezzi app did not quit within 10 s. Quit it (⌘Q) and run the installer again.")
    const built = await buildApp({ home: HOME, target: targetApp, source: staged, deskUrl: DESK_ORIGIN })
    const oldUserApp = userElectronApp(HOME)
    if (oldUserApp !== targetApp && electronInstalled(HOME, { app: oldUserApp })) {
      await registerApp(oldUserApp, { unregister: true })
      fs.rmSync(oldUserApp, { recursive: true, force: true })
      say(`  migrated from ${oldUserApp}`)
    }
    await registerApp(built.app)
    fs.rmSync(staging, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(PROFILE), { recursive: true })
    if (!fs.existsSync(MARKER)) fs.writeFileSync(MARKER, `${new Date().toISOString()}\n`)
    say(`  ${built.app}${built.iconWritten ? "" : " (icon not built: it keeps Electron's)"}`)
  }

  // One Dezzi app in the Dock. The window's tabs come back from the
  // desk's copy, which stays in the Dezzi folder.
  step(6, total, "Remove the Chrome app")
  if (DRY) {
    say(`  (dry run) would quit it and remove ${SHIM}, its registration and the profile ${PROFILE}, if they are there`)
  } else if (fs.existsSync(SHIM) || fs.existsSync(PROFILE)) {
    await removeChromeApp({ wholeFolder: false })
  } else {
    say("  none installed")
  }

  step(7, total, "Open Dezzi")
  const [openCmd, openArgs] = electronActivateCommand(HOME, { app: targetApp })
  if (DRY) {
    say(`  (dry run) would run: ${openCmd} "${openArgs[0]}"`)
    say("\nDry run: nothing was written, loaded or launched.")
    return
  }
  run(openCmd, openArgs)
  say(`  opened ${targetApp}`)
  say(`\nInstalled. Dezzi is in ${path.dirname(targetApp)} and can be kept in the Dock.`)
  say(`Back to the Chrome window: node ${path.join(HERE, "install.mjs")} --chrome`)
}

/** Quits and removes the Electron app and its profile (--chrome). */
async function removeElectronApp() {
  const installed = electronApp(HOME)
  if (DRY) return say(`  (dry run) would quit and remove ${installed} and ${electronProfileDir(HOME)}`)
  // Only an app this installer made is signalled, as only that one is deleted.
  if (electronInstalled(HOME) && !(await quitElectronApp(HOME))) throw new Error("The Dezzi app did not quit within 10 s. Quit it (⌘Q) and run the installer again.")
  sayRemoved(removeElectronFiles(HOME))
}

function sayRemoved({ removed, left }) {
  for (const dir of removed) say(`  deleted ${dir}`)
  for (const dir of left) say(`  left ${dir}: this installer did not make it`)
}

async function start() {
  if (!fs.existsSync(plistPath(HOME))) {
    say(`Not installed: ${plistPath(HOME)} is missing. Run: node ${path.join(HERE, "install.mjs")}`)
    process.exitCode = 1
    return
  }
  if (DRY) return say(`(dry run) would save the open editors for resume, then bootstrap or kickstart ${DOMAIN}/${LABEL}`)
  await agent.restartAgent({ action: "restart", save: true })
  const up = await waitFor(() => health(), 20000)
  say(up ? `Desk running on ${DESK_URL} (pid ${up.pid}).` : `The desk did not answer. See ${LOG_FILE}.`)
  if (!up) process.exitCode = 1
}

async function stop() {
  if (DRY) return say(`(dry run) would save the open editors for resume, then launchctl bootout ${DOMAIN}/${LABEL}`)
  const stopped = await agent.restartAgent({ action: "stop", save: true })
  say(stopped ? "Desk stopped. It starts again at login, or with --start." : "Desk was not loaded.")
}

async function status() {
  const state = agent.state()
  say(`LaunchAgent ${LABEL}: ${state.loaded ? `${state.state}${state.pid ? `, pid ${state.pid}` : ""}${state.lastExit ? `, last exit ${state.lastExit}` : ""}` : "not loaded"}`)
  say(`  plist: ${fs.existsSync(plistPath(HOME)) ? plistPath(HOME) : "missing"}`)
  const h = await health()
  say(`Desk ${DESK_URL}: ${h ? `ok (pid ${h.pid}, up ${Math.round(h.uptimeMs / 1000)} s)` : "not answering"}`)
  if (h) {
    const s = h.startScreen
    say(`Start screen: ${s.ready ? `${s.url} (${s.owned ? `owned by desk, pid ${s.pid}` : "external, reused"})` : s.state}${s.restarts ? `, ${s.restarts} restarts` : ""}`)
    // Why it is not answering, and where its log is: the desk keeps it here.
    if (s.detail) say(`  ${s.detail}`)
    if (s.editors?.length) say(`  editors: ${s.editors.map((e) => `${e.name ?? e.appUrl} (${e.state})`).join(", ")}`)
  }
  if (electronInstalled(HOME)) {
    say(`App: ${electronApp(HOME)} (Electron ${installedElectronVersion(HOME) ?? "unknown version"})`)
  } else {
    const shim = checkShim()
    say(`App shim: ${shim.exists ? SHIM : "not installed"}`)
  }
  say(`Node: ${process.execPath}`)
  say(`Logs: ${logDir(HOME)}`)
}

/** Launches the installed app over CDP and confirms a page at the desk URL with the desk's title. */
async function verifyWindow() {
  if (electronInstalled(HOME)) return verifyElectronWindow()
  // CDP needs to start the app's Chrome itself, so an open window is closed
  // for the check and opened again after it.
  const wasOpen = profileInUse(PROFILE)
  if (wasOpen) {
    say("The Dezzi app is open: quitting it for the check, it reopens afterwards.")
    if (!(await quitProfileChrome(PROFILE))) {
      say(`A Chrome instance still owns ${PROFILE}. Quit the app (⌘Q) and run --verify-window again.`)
      process.exitCode = 1
      return
    }
  }
  try {
    await verifyWindowOverCdp()
  } finally {
    if (wasOpen && fs.existsSync(SHIM)) {
      for (let waited = 0; waited < 5000 && profileInUse(PROFILE); waited += 250) await sleep(250)
      openShim({ allowFail: true })
    }
  }
}

async function verifyWindowOverCdp() {
  const chrome = await openChrome({ userDataDir: PROFILE, args: ["--no-startup-window"] })
  try {
    const launched = await chrome.send("PWA.launch", { manifestId: DESK_URL }, 30000)
    say(`PWA.launch: ${launched.error ? `error ${launched.error.message}` : `ok, targetId ${launched.result?.targetId}`}`)
    if (launched.error && !(await chrome.send("PWA.getOsAppState", { manifestId: OLD_DESK_URL })).error) {
      say(`The installed app is the one from ${OLD_DESK_URL}. Run: node ${path.join(HERE, "install.mjs")}`)
    }
    const page = await waitFor(async () => {
      const targets = await chrome.send("Target.getTargets")
      return targets.result?.targetInfos.find(
        (t) => t.type === "page" && t.url.startsWith(DESK_URL) && isDeskTitle(t.title)
      )
    }, 20000)
    const all = (await chrome.send("Target.getTargets")).result?.targetInfos ?? []
    for (const t of all) say(`  target ${t.type} ${t.url} "${t.title}"`)
    say(page ? `Verified: app window shows ${page.url} titled "${page.title}".` : "NOT verified: no Dezzi page target.")
    if (page) {
      const attached = await chrome.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })
      const sessionId = attached.result?.sessionId
      await sleep(2500)
      const probe = await chrome.send(
        "Runtime.evaluate",
        { expression: probeExpression(), returnByValue: true },
        10000,
        sessionId
      )
      say(`  in-window: ${probe.result?.result?.value ?? JSON.stringify(probe.error)}`)
    }
    if (!page) process.exitCode = 1
  } finally {
    await chrome.close()
  }
}

/** What --verify-window reads inside the window; `extra` adds fields. */
function probeExpression(extra = "") {
  return `JSON.stringify({
    wco: navigator.windowControlsOverlay?.visible ?? null,
    titlebar: navigator.windowControlsOverlay?.getTitlebarAreaRect?.().toJSON?.() ?? null,
    displayMode: ["window-controls-overlay", "standalone", "browser"].find((m) => matchMedia("(display-mode: " + m + ")").matches),
    tabs: [...document.querySelectorAll(".tab")].map((t) => t.querySelector(".label")?.textContent),
    frames: [...document.querySelectorAll("iframe")].map((f) => f.src),
    booting: !document.getElementById("boot").hidden,${extra}
  })`
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

async function getJson(url) {
  const res = await callJson(url, { timeoutMs: 2000 })
  return res && res.status >= 200 && res.status < 300 ? res.body : null
}

/** One page's DevTools socket: `send(method, params)` answers the reply. */
async function pageSocket(url) {
  const { WebSocket } = await import("ws")
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => {
    const onOpen = () => {
      socket.off("error", onError)
      socket.off("close", onClose)
      resolve()
    }
    const onError = (error) => {
      socket.off("open", onOpen)
      socket.off("close", onClose)
      reject(error)
    }
    const onClose = () => {
      socket.off("open", onOpen)
      socket.off("error", onError)
      reject(new Error("DevTools socket closed before connecting"))
    }
    socket.once("open", onOpen)
    socket.once("error", onError)
    socket.once("close", onClose)
  })
  let nextId = 0
  let closed = false
  const pending = new Map()
  const settlePending = (message) => {
    closed = true
    for (const answer of pending.values()) answer({ error: { message } })
    pending.clear()
  }
  socket.on("close", () => settlePending("DevTools socket closed"))
  socket.on("error", (error) => settlePending(error?.message ?? "DevTools socket error"))
  socket.on("message", (data) => {
    let message
    try {
      message = JSON.parse(String(data))
    } catch {
      return
    }
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  })
  const send = (method, params = {}, ms = 15000) =>
    new Promise((resolve) => {
      if (closed) return resolve({ error: { message: "DevTools socket closed" } })
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        resolve({ error: { message: `${method} timed out` } })
      }, ms)
      pending.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
      try {
        socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        pending.delete(id)
        clearTimeout(timer)
        resolve({ error: { message: error?.message ?? "DevTools send failed" } })
      }
    })
  return { send, close: () => socket.close() }
}

/**
 * The Electron window's check: the app started on a debugging port of its
 * own, the page target at the desk URL found with the desk's title, and the
 * Chrome check's probe run in it. The running app is quit first (a second
 * instance would only hand over its command line) and opened normally after.
 */
async function verifyElectronWindow() {
  if (!(await quitElectronApp(HOME))) {
    say("The Dezzi app did not quit. Quit it (⌘Q) and run --verify-window again.")
    process.exitCode = 1
    return
  }
  const port = await freePort()
  const child = spawn(electronBinary(HOME), [`--remote-debugging-port=${port}`], { stdio: "ignore" })
  child.on("error", (error) => say(`Electron did not start: ${error.message}`))
  try {
    const page = await waitFor(async () => {
      const targets = (await getJson(`http://127.0.0.1:${port}/json/list`)) ?? []
      return targets.find((t) => t.type === "page" && t.url.startsWith(DESK_URL) && isDeskTitle(t.title))
    }, 30000)
    for (const t of (await getJson(`http://127.0.0.1:${port}/json/list`)) ?? []) say(`  target ${t.type} ${t.url} "${t.title}"`)
    say(page ? `Verified: Electron window shows ${page.url} titled "${page.title}".` : "NOT verified: no Dezzi page target.")
    if (!page) {
      process.exitCode = 1
      return
    }
    const socket = await pageSocket(page.webSocketDebuggerUrl)
    try {
      await sleep(2500)
      const extra = `
    userAgent: navigator.userAgent,
    overlayVisible: navigator.windowControlsOverlay?.visible ?? null,
    stripLeft: getComputedStyle(document.querySelector(".strip")).left,`
      const probe = await socket.send("Runtime.evaluate", { expression: probeExpression(extra), returnByValue: true })
      say(`  in-window: ${probe.result?.result?.value ?? JSON.stringify(probe.error)}`)
      const shot = process.env.DEZZI_VERIFY_SHOT
      if (shot) {
        const picture = await socket.send("Page.captureScreenshot", { format: "png" })
        if (picture.result?.data) {
          fs.writeFileSync(shot, Buffer.from(picture.result.data, "base64"))
          say(`  screenshot: ${shot}`)
        } else {
          say(`  screenshot failed: ${JSON.stringify(picture.error)}`)
        }
      }
    } finally {
      socket.close()
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
      await waitFor(() => child.exitCode !== null || child.signalCode !== null, 10000, 250)
    }
    await quitElectronApp(HOME)
    const [openCmd, openArgs] = electronActivateCommand(HOME)
    run(openCmd, openArgs, { allowFail: true })
  }
  if (process.exitCode) return
  // The hand-off: the page read the user-agent token and listens as
  // client=app, so the desk counts it among real app windows (not browser tabs).
  const connected = await waitFor(async () => ((await health())?.appWindows ?? 0) >= 1, 30000)
  if (connected) {
    say("  the window is connected to the desk as an app window")
  } else {
    say("NOT verified: the window did not connect to the desk as an app window within 30 s.")
    process.exitCode = 1
  }
}

async function confirm(question) {
  if (args.has("--yes")) return true
  if (!process.stdin.isTTY) return false
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise((resolve) => rl.question(`${question} [y/N] `, resolve))
  rl.close()
  return /^y/i.test(answer)
}

async function uninstall() {
  const targets = [
    fs.existsSync(plistPath(HOME)) && `LaunchAgent ${plistPath(HOME)} (bootout ${DOMAIN}/${LABEL})`,
    fs.existsSync(SHIM) && `App ${SHIM} (PWA.uninstall, then delete if left)`,
    electronInstalled(HOME) && `App ${electronApp(HOME)} (Electron window)`,
    fs.existsSync(electronProfileDir(HOME)) && `Electron profile ${electronProfileDir(HOME)}`,
    fs.existsSync(electronStagingDir(HOME)) && `Electron download ${electronStagingDir(HOME)}`,
    fs.existsSync(MARKER) && `Folder ${path.dirname(PROFILE)}: the Chrome profile, the desk's tabs and names (created by this installer)`,
  ].filter(Boolean)
  if (targets.length === 0) return say("Nothing to uninstall.")
  say("Uninstall removes:")
  for (const t of targets) say(`  - ${t}`)
  say(`Kept: logs in ${logDir(HOME)}, the repo, and any start screen or editor the desk did not start.`)
  say("Stopped: the desk, and the start screen (plus its editors) if the desk started it.")
  if (DRY) return say("(dry run) nothing removed.")
  if (!(await confirm("Remove these?"))) {
    say("Not removed. Re-run with --yes to confirm.")
    return
  }

  const agentWasOwned = fs.existsSync(plistPath(HOME))
  // Nothing starts the editors again after an uninstall, so none are saved.
  await agent.restartAgent({ action: "stop", save: false })
  if (agentWasOwned) fs.rmSync(plistPath(HOME), { force: true })
  say("  LaunchAgent removed")

  if (electronInstalled(HOME)) {
    if (!(await quitElectronApp(HOME))) warn("The Dezzi app did not quit; deleting it anyway.")
  }
  sayRemoved(removeElectronFiles(HOME))
  await removeChromeApp({ wholeFolder: true })
  say("Uninstalled.")
}

/**
 * Removes the Chrome app this installer installed: its PWA registration, its
 * shim and its profile. `wholeFolder` (uninstall) deletes the Dezzi
 * folder the installer created, the desk's tabs and names with it; switching
 * to the Electron window deletes only the Chrome profile, so the window's
 * tabs come back from the desk's copy.
 */
async function removeChromeApp({ wholeFolder }) {
  if (fs.existsSync(SHIM) || fs.existsSync(PROFILE)) {
    // The app's Chrome has to be gone before its profile is: deleting the
    // directory under a running instance leaves an orphan with nothing on disk.
    if (profileInUse(PROFILE) && (await quitProfileChrome(PROFILE))) say("  quit the open Dezzi app")
    if (profileInUse(PROFILE)) {
      warn("The Dezzi app is open; quit it (⌘Q) so Chrome can unregister it. Deleting files anyway.")
    } else if (fs.existsSync(PROFILE)) {
      try {
        const chrome = await openChrome({ userDataDir: PROFILE, args: ["--no-startup-window"] })
        // Either address: an app installed before the move to localhost has the old id.
        for (const manifestId of [DESK_URL, OLD_DESK_URL]) {
          if ((await chrome.send("PWA.getOsAppState", { manifestId })).error) continue
          const result = await chrome.send("PWA.uninstall", { manifestId }, 30000)
          say(`  PWA.uninstall ${manifestId}: ${result.error ? result.error.message : "ok"}`)
        }
        await sleep(1500)
        await chrome.close()
      } catch (error) {
        warn(`PWA.uninstall skipped: ${error.message}`)
      }
    }
  }
  if (fs.existsSync(SHIM)) {
    fs.rmSync(SHIM, { recursive: true, force: true })
    say(`  deleted ${SHIM}`)
  }
  if (wholeFolder && fs.existsSync(MARKER)) {
    fs.rmSync(path.dirname(PROFILE), { recursive: true, force: true })
    say(`  deleted ${path.dirname(PROFILE)}`)
  } else if (!wholeFolder && fs.existsSync(PROFILE)) {
    fs.rmSync(PROFILE, { recursive: true, force: true })
    say(`  deleted ${PROFILE}`)
  }
}

try {
  if (args.has("--help") || args.has("-h")) say(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").match(/\/\*\*([\s\S]*?)\*\//)[1].replace(/^ \* ?/gm, ""))
  else if (args.has("--uninstall")) await uninstall()
  else if (args.has("--status")) await status()
  else if (args.has("--start")) await start()
  else if (args.has("--stop")) await stop()
  else if (args.has("--verify-window")) await verifyWindow()
  else if (args.has("--app-window")) {
    if (!(await health())) await start()
    if (DRY) say(`(dry run) would run: "${CHROME_BINARY}" --user-data-dir=${PROFILE} --app=${DESK_URL} ${APP_FEATURES}`)
    else {
      openAppWindow()
      say(`Opened ${DESK_URL} in a Chrome app window (profile ${PROFILE}).`)
    }
  } else await install()
} catch (error) {
  console.error(`\n  dezzi desk: ${error.message}\n`)
  process.exit(1)
}
