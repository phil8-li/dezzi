#!/usr/bin/env node

/**
 * Installs Dezzi as a Mac app without compiling or signing anything.
 *
 *   node desktop/mac/install.mjs                 install (LaunchAgent + Electron Dezzi.app) and open it
 *   node desktop/mac/install.mjs --dry-run       print the plan, change nothing
 *   node desktop/mac/install.mjs --start         (re)start the desk server, reopening its editors
 *   node desktop/mac/install.mjs --stop          stop the desk server until next login/--start
 *   node desktop/mac/install.mjs --status        LaunchAgent, health, start screen, app
 *   node desktop/mac/install.mjs --verify-window launch the installed app over CDP and check it loads
 *   node desktop/mac/install.mjs --uninstall [--yes]
 *
 * Why this shape: nothing is compiled or re-signed. It uses Apple's launchctl
 * and open, your existing node, and stock Electron downloaded at a pinned
 * version, checked against its release's SHA-256, and renamed to Dezzi
 * (electron-app.mjs).
 */

import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"

import { DEFAULT_DESK_PORT } from "../../runtime/mac-desk.mjs"
import { deskAgent, deskHealth, runCommand as run } from "./agent.mjs"
import { callJson } from "./editor-start.mjs"
import {
  ELECTRON,
  ElectronFetchError,
  buildApp,
  deskSupportDir,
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
  moveIntoPlace,
  verifySignedApp,
  preferredElectronApp,
  quitElectronApp,
  registerApp,
  removeElectronFiles,
  startCheck,
  userElectronApp,
} from "./electron-app.mjs"
import { LABEL, buildPlist, logDir, plistPath } from "./launch-agent.mjs"
import { isDeskTitle } from "./shell-page.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..", "..")
const SERVER = path.join(HERE, "desk-server.mjs")
const PORT = Number(process.env.DEZZI_DESK_PORT) || DEFAULT_DESK_PORT
// The window loads localhost, the same site as the editors it frames
// (runtime/mac-desk.mjs), so SameSite=Lax sign-in cookies reach every frame.
const DESK_URL = `http://localhost:${PORT}/`
// The desk page's origin, as the Electron entry names it (no trailing slash).
const DESK_ORIGIN = DESK_URL.slice(0, -1)
// What this script itself asks the desk: the address it binds, whichever way
// node resolves localhost.
const DESK_API = `http://127.0.0.1:${PORT}/`
const HOME = os.homedir()
const UID = process.getuid()
const DOMAIN = `gui/${UID}`
const SUPPORT_DIR = deskSupportDir(HOME)
const MARKER = path.join(SUPPORT_DIR, ".installed-by-dezzi")
// Paths from the retired Chrome PWA version, removed cleanly on install/uninstall.
const LEGACY_CHROME_SHIM = path.join(HOME, "Applications", "Chrome Apps.localized", "Dezzi.app")
const LEGACY_CHROME_PROFILE = path.join(SUPPORT_DIR, "Chrome")
const LOG_FILE = path.join(logDir(HOME), "desk.log")
const agent = deskAgent({ domain: DOMAIN, label: LABEL, plistFile: plistPath(HOME), deskApi: DESK_API, log: (line) => say(line) })

const KNOWN_FLAGS = new Set([
  "--help",
  "-h",
  "--dry-run",
  "--yes",
  "--electron",
  "--uninstall",
  "--status",
  "--start",
  "--stop",
  "--verify-window",
])
const ACTION_FLAGS = ["--uninstall", "--status", "--start", "--stop", "--verify-window"]
const rawArgs = process.argv.slice(2)
const unknownFlags = rawArgs.filter((arg) => !KNOWN_FLAGS.has(arg))
if (unknownFlags.length) {
  console.error(`\n  dezzi desk: unknown option${unknownFlags.length === 1 ? "" : "s"}: ${unknownFlags.join(", ")}. Run with --help for options.\n`)
  process.exit(2)
}
const args = new Set(rawArgs)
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

function preflight() {
  say(`  node: ${process.execPath} (${process.version})`)
  say(`  architecture: ${process.arch}`)
  if (!ELECTRON.zips[process.arch]) throw new Error(`Electron for Mac comes for arm64 and x64, not ${process.arch}.`)
}

async function writeAgent({ plist }) {
  fs.mkdirSync(logDir(HOME), { recursive: true })
  fs.mkdirSync(path.dirname(plistPath(HOME)), { recursive: true })
  fs.writeFileSync(plistPath(HOME), plist)
  run("/usr/bin/plutil", ["-lint", plistPath(HOME)])
  await agent.restartAgent({ action: "reload", save: true })
}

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

/** Says why Electron cannot run here. */
function refuseElectron(check) {
  if (check.reason === "blocked") {
    say(`\n${check.tool} blocks Electron on this Mac: it has no allow rule.`)
    say("To use the Dezzi Mac app, ask for an allow rule for these files:")
    for (const file of check.files) say(`  ${file.sha256}  ${file.path}`)
  } else if (check.reason === "killed") {
    say("\nmacOS stopped Electron when it started. A security tool on this Mac blocks it.")
  } else {
    say(`\nElectron did not start: ${check.detail}.`)
  }
  say("You can still run Dezzi in your browser with: npx dezzi")
}

/** Removes any leftover files from the retired Chrome PWA version. */
function removeLegacyChromeFiles() {
  for (const legacy of [LEGACY_CHROME_SHIM, LEGACY_CHROME_PROFILE]) {
    if (!fs.existsSync(legacy)) continue
    fs.rmSync(legacy, { recursive: true, force: true })
    say(`  removed retired Chrome app file: ${legacy}`)
  }
}

/**
 * Installs the Electron Mac app, in an order where a refusal changes nothing:
 * Electron is fetched and checked before the LaunchAgent is touched.
 */
async function install() {
  const total = 6
  const p = plan()
  const targetApp = preferredElectronApp(HOME)
  const staging = electronStagingDir(HOME)
  const zip = ELECTRON.zips[process.arch]
  // A source install may edit a stock bundle in place, never a sealed one.
  const signed = process.env.DEZZI_SIGNED_DIR
  const sealed = fs.existsSync(path.join(targetApp, "Contents", "_CodeSignature"))
  const kept = !signed && !sealed && installedElectronVersion(HOME, { app: targetApp }) === ELECTRON.version && electronInstalled(HOME, { app: targetApp })
  step(1, total, "Preflight")
  preflight()
  if (foreignAppAt(HOME, { app: targetApp })) {
    say(`\n${targetApp} is there and this installer did not make it. Move it away, then run the installer again.`)
    process.exitCode = 1
    return
  }

  step(2, total, `Electron ${ELECTRON.version}`)
  let staged = null
  if (signed) {
    if (PORT !== DEFAULT_DESK_PORT) throw new Error("The signed app requires the default desk port")
    const archive = path.join(signed, `Dezzi-${process.arch}.zip`)
    say(`  Developer ID app from ${archive}`)
    if (!DRY) {
      fs.rmSync(staging, { recursive: true, force: true })
      fs.mkdirSync(staging, { recursive: true })
      execFileSync("/usr/bin/ditto", ["-x", "-k", archive, staging])
      staged = path.join(staging, "Dezzi.app")
      verifySignedApp(staged, process.env.DEZZI_SIGN_TEAM)
    }
  } else if (kept) {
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
  if (DRY && signed) {
    say(`  (dry run) would verify and install the signed app at ${targetApp}`)
  } else if (DRY) {
    say(`  (dry run) would move Electron.app to ${targetApp}, name it Dezzi in its Info.plist,`)
    say(`  build its icon with sips and iconutil, and write Contents/Resources/app (main.mjs loads ${DESK_URL})`)
  } else {
    if (!(await quitElectronApp(HOME))) throw new Error("The Dezzi app did not quit within 10 s. Quit it (⌘Q) and run the installer again.")
    if (signed) await moveIntoPlace(staged, targetApp)
    const built = signed ? { app: targetApp, iconWritten: true } : await buildApp({ home: HOME, target: targetApp, source: staged, deskUrl: DESK_ORIGIN })
    const oldUserApp = userElectronApp(HOME)
    if (oldUserApp !== targetApp && electronInstalled(HOME, { app: oldUserApp })) {
      await registerApp(oldUserApp, { unregister: true })
      fs.rmSync(oldUserApp, { recursive: true, force: true })
      say(`  migrated from ${oldUserApp}`)
    }
    await registerApp(built.app)
    fs.rmSync(staging, { recursive: true, force: true })
    fs.mkdirSync(SUPPORT_DIR, { recursive: true })
    if (!fs.existsSync(MARKER)) fs.writeFileSync(MARKER, `${new Date().toISOString()}\n`)
    removeLegacyChromeFiles()
    say(`  ${built.app}${built.iconWritten ? "" : " (icon not built: it keeps Electron's)"}`)
  }

  step(6, total, "Open Dezzi")
  const [openCmd, openArgs] = electronActivateCommand(HOME, { app: targetApp })
  if (DRY) {
    say(`  (dry run) would run: ${openCmd} "${openArgs[0]}"`)
    say("\nDry run: nothing was written, loaded or launched.")
    return
  }
  run(openCmd, openArgs)
  say(`  opened ${targetApp}`)
  say(`\nInstalled. Dezzi is in ${path.dirname(targetApp)} and can be kept in the Dock.`)
  say(`Uninstall: node ${path.join(HERE, "install.mjs")} --uninstall --yes`)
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
    say("App: not installed")
  }
  say(`Node: ${process.execPath}`)
  say(`Logs: ${logDir(HOME)}`)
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
 * Launches the installed Electron app on a debugging port of its own, finds
 * the page target at the desk URL with the desk's title, and probes it. The
 * running app is quit first (a second instance only hands over its command
 * line) and opened normally after.
 */
async function verifyWindow() {
  if (!electronInstalled(HOME)) {
    say(`Dezzi.app is not installed. Run: node ${path.join(HERE, "install.mjs")}`)
    process.exitCode = 1
    return
  }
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
    electronInstalled(HOME) && `App ${electronApp(HOME)} (Electron app)`,
    fs.existsSync(electronProfileDir(HOME)) && `Electron profile ${electronProfileDir(HOME)}`,
    fs.existsSync(electronStagingDir(HOME)) && `Electron download ${electronStagingDir(HOME)}`,
    fs.existsSync(LEGACY_CHROME_SHIM) && `Retired Chrome app ${LEGACY_CHROME_SHIM}`,
    fs.existsSync(MARKER) && `Folder ${SUPPORT_DIR}: the desk's tabs and names (created by this installer)`,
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
  removeLegacyChromeFiles()
  if (fs.existsSync(MARKER)) {
    fs.rmSync(SUPPORT_DIR, { recursive: true, force: true })
    say(`  deleted ${SUPPORT_DIR}`)
  }
  say("Uninstalled.")
}

try {
  if (args.has("--help") || args.has("-h")) say(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").match(/\/\*\*([\s\S]*?)\*\//)[1].replace(/^ \* ?/gm, ""))
  else if (args.has("--uninstall")) await uninstall()
  else if (args.has("--status")) await status()
  else if (args.has("--start")) await start()
  else if (args.has("--stop")) await stop()
  else if (args.has("--verify-window")) await verifyWindow()
  else await install()
} catch (error) {
  console.error(`\n  dezzi desk: ${error.message}\n`)
  process.exit(1)
}
