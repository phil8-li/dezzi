/**
 * The Electron window: a second kind of window for the same desk. It loads the
 * desk page (http://localhost:<port>/) as the Chrome app does, and the desk's
 * LaunchAgent keeps doing the work. The Chrome window stays the default,
 * because some managed Macs block Electron.
 *
 * The app is stock Electron, downloaded at a pinned version and checked
 * against its release's SHA-256, then renamed to DesignLayer: the plist and
 * the resources change, no Mach-O file does. The stock binaries are ad-hoc
 * linker-signed with `Info.plist=not bound` and `Sealed Resources=none`, so
 * editing the plist breaks no signature, and an allow rule for the stock file
 * hashes keeps matching.
 *
 * Every macOS tool runs through an injected runner, so the suite runs on Linux.
 */

import { execFile, execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const ELECTRON = {
  version: "45.2.3",
  zips: {
    arm64: { name: "electron-v45.2.3-darwin-arm64.zip", sha256: "4d7c429064087a47b855d9bd06c76ead4819b7f02b385de232d4a5c37ecef55f" },
    x64: { name: "electron-v45.2.3-darwin-x64.zip", sha256: "d87323533cc8750ef177e5b48058f7a8b381f677d4e103cc63360006c08829c2" },
  },
}

export const electronDownloadUrl = (name, version = ELECTRON.version) =>
  `https://github.com/electron/electron/releases/download/v${version}/${name}`

const supportDir = (home) => path.join(home, "Library", "Application Support", "DesignLayer")
export const electronApp = (home = os.homedir()) => path.join(home, "Applications", "DesignLayer.app")
export const electronBinary = (home = os.homedir()) => path.join(electronApp(home), "Contents", "MacOS", "Electron")
/** Whether the app this installer made is there: its binary, and the DesignLayerElectron key in its plist. */
export const electronInstalled = (home = os.homedir()) => fs.existsSync(electronBinary(home)) && installedElectronVersion(home) !== null
/** Electron's userData: its cookies, storage, the single-instance lock and the window bounds. */
export const electronProfileDir = (home = os.homedir()) => path.join(supportDir(home), "Electron")
export const electronStagingDir = (home = os.homedir()) => path.join(supportDir(home), "ElectronDownload")

/** Every executable in Electron.app, relative to it: what an allow rule has to name. */
export const ELECTRON_EXECUTABLES = [
  "Contents/MacOS/Electron",
  ...["", " (Renderer)", " (GPU)", " (Plugin)"].map(
    (kind) => `Contents/Frameworks/Electron Helper${kind}.app/Contents/MacOS/Electron Helper${kind}`
  ),
  "Contents/Frameworks/Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler",
]

export const ICON_FILE = "designlayer.icns"

/** Runs a file, never throwing: `{ code, signal, stdout, stderr, error }`. */
export function runFile(cmd, argv, { timeoutMs = 0, env } = {}) {
  return new Promise((resolve) => {
    // Our own timeout sends SIGTERM, so a SIGKILL can only come from outside.
    execFile(cmd, argv, { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGTERM", ...(env ? { env: { ...process.env, ...env } } : {}) }, (error, stdout, stderr) => {
      resolve({
        code: error ? (typeof error.code === "number" ? error.code : null) : 0,
        signal: error?.signal ?? null,
        timedOut: Boolean(error?.killed && error?.signal === "SIGTERM"),
        stdout: stdout ?? "",
        stderr: stderr ?? "",
        error: error && typeof error.code === "string" ? error : null,
      })
    })
  })
}

const escapeXml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/**
 * Electron's Info.plist, renamed to DesignLayer. Text in, text out: the file
 * is Electron's own XML plist and keeps its shape. CFBundleExecutable stays
 * `Electron`, the binary's real name.
 */
export function rebrandPlist(xml, { version = ELECTRON.version, iconFile = ICON_FILE } = {}) {
  const set = (text, key, value) => {
    const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`)
    if (pattern.test(text)) return text.replace(pattern, `$1${escapeXml(value)}$2`)
    return addKey(text, key, value)
  }
  let out = xml
  out = set(out, "CFBundleName", "DesignLayer")
  out = set(out, "CFBundleDisplayName", "DesignLayer")
  out = set(out, "CFBundleIdentifier", "dev.designlayer.app")
  out = set(out, "CFBundleIconFile", iconFile)
  out = set(out, "DesignLayerElectron", version)
  return out
}

function addKey(xml, key, value) {
  const end = xml.lastIndexOf("</dict>")
  if (end < 0) throw new Error("Info.plist has no top-level dict")
  return `${xml.slice(0, end)}\t<key>${key}</key>\n\t<string>${escapeXml(value)}</string>\n${xml.slice(end)}`
}

/**
 * Whether ~/Applications/DesignLayer.app is one this installer made: only
 * those carry the DesignLayerElectron key. Something else at that path is
 * never deleted or replaced.
 */
export const foreignAppAt = (home = os.homedir()) => fs.existsSync(electronApp(home)) && installedElectronVersion(home) === null

/** The Electron version an installed app was built from (its DesignLayerElectron key), or null. */
export function installedElectronVersion(home = os.homedir()) {
  try {
    const xml = fs.readFileSync(path.join(electronApp(home), "Contents", "Info.plist"), "utf8")
    return /<key>DesignLayerElectron<\/key>\s*<string>([^<]+)<\/string>/.exec(xml)?.[1] ?? null
  } catch {
    return null
  }
}

/**
 * The app's entry, in Contents/Resources/app (Electron loads that folder
 * before its default app). Static imports only: an ES module entry runs its
 * static imports before Electron's `ready`, and the shell sets userData and
 * the single-instance lock before `ready`.
 */
export function entryFiles({ deskUrl, shellPath = path.join(HERE, "electron-shell.mjs") }) {
  return {
    "package.json": `${JSON.stringify({ name: "designlayer", productName: "DesignLayer", main: "main.mjs", type: "module" })}\n`,
    "main.mjs": [
      `import * as electron from "electron"`,
      `import { startShell } from ${JSON.stringify(pathToFileURL(shellPath).href)}`,
      ``,
      `startShell(electron, { deskUrl: ${JSON.stringify(deskUrl)} })`,
      ``,
    ].join("\n"),
  }
}

/**
 * Builds the Dock icon from icons/icon-512.png with Apple's sips and
 * iconutil, so no binary icon is kept in the repository. Answers whether it
 * wrote one.
 */
export async function buildIcon(resourcesDir, { run = runFile, source = path.join(HERE, "icons", "icon-512.png"), tmp = os.tmpdir() } = {}) {
  const work = fs.mkdtempSync(path.join(tmp, "designlayer-icon-"))
  const iconset = path.join(work, "designlayer.iconset")
  fs.mkdirSync(iconset)
  try {
    for (const [name, px] of [
      ["icon_16x16", 16], ["icon_16x16@2x", 32], ["icon_32x32", 32], ["icon_32x32@2x", 64],
      ["icon_128x128", 128], ["icon_128x128@2x", 256], ["icon_256x256", 256], ["icon_256x256@2x", 512], ["icon_512x512", 512],
    ]) {
      const done = await run("/usr/bin/sips", ["-z", String(px), String(px), source, "--out", path.join(iconset, `${name}.png`)])
      if (done.code !== 0) return false
    }
    const done = await run("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", path.join(resourcesDir, ICON_FILE)])
    return done.code === 0
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

/** Streams a URL to a file and answers its SHA-256. */
async function download(url, file) {
  const res = await fetch(url, { redirect: "follow" })
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
  return hashTo(Readable.fromWeb(res.body), file)
}

async function hashTo(source, file) {
  const hash = crypto.createHash("sha256")
  const tap = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk)
      done(null, chunk)
    },
  })
  await pipeline(source, tap, fs.createWriteStream(file))
  return hash.digest("hex")
}

export class ElectronFetchError extends Error {
  constructor(kind, message) {
    super(message)
    this.kind = kind
  }
}

/**
 * Puts a checked Electron.app in the staging folder and answers its path.
 * `DESIGNLAYER_ELECTRON_ZIP` names a local zip to use in place of the
 * download, for a Mac that cannot reach GitHub, and for tests; it is checked
 * the same way. Nothing is unzipped before the checksum matches.
 */
export async function fetchElectron({
  home = os.homedir(),
  arch = process.arch,
  env = process.env,
  zips = ELECTRON.zips,
  version = ELECTRON.version,
  get = download,
  run = runFile,
} = {}) {
  const zip = zips[arch]
  if (!zip) throw new ElectronFetchError("arch", `Electron for Mac comes for arm64 and x64, not ${arch}`)
  const staging = electronStagingDir(home)
  fs.rmSync(staging, { recursive: true, force: true })
  fs.mkdirSync(staging, { recursive: true })
  const file = path.join(staging, zip.name)
  let sha256
  try {
    sha256 = env.DESIGNLAYER_ELECTRON_ZIP
      ? await hashTo(fs.createReadStream(env.DESIGNLAYER_ELECTRON_ZIP), file)
      : await get(electronDownloadUrl(zip.name, version), file)
  } catch (error) {
    throw new ElectronFetchError("download", `Could not download Electron ${version}: ${error.message}. Nothing was installed.`)
  }
  if (sha256 !== zip.sha256) {
    throw new ElectronFetchError("checksum", "The Electron download does not match its checksum. Nothing was installed.")
  }
  const unzipped = await run("/usr/bin/ditto", ["-x", "-k", file, staging])
  if (unzipped.code !== 0) throw new ElectronFetchError("unzip", `Could not unzip ${file}: ${unzipped.stderr.trim() || unzipped.error?.message || `exit ${unzipped.code}`}`)
  fs.rmSync(file, { force: true })
  const app = path.join(staging, "Electron.app")
  if (!fs.existsSync(app)) throw new ElectronFetchError("unzip", `${zip.name} holds no Electron.app`)
  return app
}

export const VERSION_PROBE = ["-p", "process.versions.electron"]

/** The value after `<label> :` on a santactl fileinfo line, or null. */
const santaField = (out, label) => new RegExp(`^${label}\\s*:\\s*(.*)$`, "m").exec(out)?.[1]?.trim() ?? null

/**
 * Whether Electron can start on this Mac, without starting it when a tool
 * already says no.
 *
 *   Santa installed, a file Blocked --> { ok: false, reason: "blocked", tool: "Santa", files }
 *   else the version probe:  <version>, exit 0  --> { ok: true }
 *                            SIGKILL             --> { ok: false, reason: "killed" }
 *                            anything else       --> { ok: false, reason: "failed", detail }
 *
 * The probe is the binary as node (ELECTRON_RUN_AS_NODE=1, `-p
 * process.versions.electron`): it opens no window and no Dock icon, and it
 * answers on the stock bundle and on the rebranded one alike. `--version` is
 * answered by Electron's default app, which the DesignLayer entry replaces.
 */
export async function startCheck({ app, run = runFile, exists = fs.existsSync, santactl = "/usr/local/bin/santactl", version = ELECTRON.version } = {}) {
  if (exists(santactl)) {
    const files = []
    for (const rel of ELECTRON_EXECUTABLES) {
      const info = await run(santactl, ["fileinfo", path.join(app, rel)], { timeoutMs: 15000 })
      if (info.code !== 0) continue
      const decision = [santaField(info.stdout, "Rule"), santaField(info.stdout, "Expected Decision")]
      if (decision.some((value) => value?.startsWith("Blocked"))) files.push({ path: rel, sha256: santaField(info.stdout, "SHA-256") })
    }
    if (files.length) return { ok: false, reason: "blocked", tool: "Santa", files }
  }
  const done = await run(path.join(app, "Contents", "MacOS", "Electron"), VERSION_PROBE, { timeoutMs: 15000, env: { ELECTRON_RUN_AS_NODE: "1" } })
  if (done.signal === "SIGKILL") return { ok: false, reason: "killed" }
  if (done.code === 0 && done.stdout.trim() === version) return { ok: true }
  const detail = done.timedOut
    ? "it did not answer within 15 s"
    : done.error?.message || `exit ${done.code ?? done.signal}${done.stderr.trim() ? `: ${done.stderr.trim()}` : done.stdout.trim() ? `: ${done.stdout.trim()}` : ""}`
  return { ok: false, reason: "failed", detail }
}

/**
 * Makes ~/Applications/DesignLayer.app from the staged Electron.app
 * (`source`): its icon, its renamed plist and its entry are written inside
 * the staged copy, and the copy is moved into place last, so a failure on
 * the way leaves nothing at that path (and nothing a re-run would take for
 * someone else's app). Without `source`, the installed app is rebranded in
 * place, as a re-run on the same Electron does; its plist keeps the key.
 */
export async function buildApp({ home = os.homedir(), source = null, deskUrl, shellPath, run = runFile, icon = buildIcon } = {}) {
  const app = electronApp(home)
  if (source && foreignAppAt(home)) throw new Error(`${app} is there and this installer did not make it. Move it away, then run the installer again.`)
  const bundle = source ?? app
  const resources = path.join(bundle, "Contents", "Resources")
  const iconWritten = await icon(resources, { run })
  const entry = path.join(resources, "app")
  fs.mkdirSync(entry, { recursive: true })
  for (const [name, text] of Object.entries(entryFiles({ deskUrl, shellPath }))) fs.writeFileSync(path.join(entry, name), text)
  const plist = path.join(bundle, "Contents", "Info.plist")
  fs.writeFileSync(plist, rebrandPlist(fs.readFileSync(plist, "utf8"), { iconFile: iconWritten ? ICON_FILE : "electron.icns" }))
  if (source) await moveIntoPlace(source, app, run)
  return { app, iconWritten }
}

/**
 * Renames the built bundle to `app`. Across volumes it is copied to a
 * sibling name first (BSD cp -R keeps the frameworks' symlinks), so the last
 * step is always one rename on the same volume.
 */
async function moveIntoPlace(source, app, run) {
  fs.mkdirSync(path.dirname(app), { recursive: true })
  const temp = `${app}.new`
  fs.rmSync(temp, { recursive: true, force: true })
  try {
    fs.renameSync(source, temp)
  } catch (error) {
    if (error.code !== "EXDEV") throw error
    const copied = await run("/bin/cp", ["-R", source, temp])
    if (copied.code !== 0) {
      fs.rmSync(temp, { recursive: true, force: true })
      throw new Error(`Could not copy Electron.app to ${temp}: ${copied.stderr.trim()}`)
    }
    fs.rmSync(source, { recursive: true, force: true })
  }
  fs.rmSync(app, { recursive: true, force: true })
  fs.renameSync(temp, app)
}

/** What the desk runs to bring the app forward, or launch it. */
export const electronActivateCommand = (home = os.homedir()) => ["/usr/bin/open", [electronApp(home)]]

/**
 * What the desk runs to open one more window on `url`: a second instance
 * hands its command line to the running one (single-instance lock) and exits.
 */
export const electronWindowCommand = (url, home = os.homedir()) => [electronBinary(home), [`--window=${url}`]]

/** Pids whose command line is the app's binary, never a helper's or another Electron's. */
export function electronPids(home = os.homedir(), { list = () => execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }) } = {}) {
  const binary = electronBinary(home)
  let out = ""
  try {
    out = list()
  } catch {
    return []
  }
  return out
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((m) => m && (m[2] === binary || m[2].startsWith(`${binary} `)))
    .map((m) => Number(m[1]))
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Quits the running DesignLayer app (SIGTERM is Electron's clean quit) and
 * answers whether it is gone within `timeoutMs`. Only the process running the
 * app's own binary is signalled.
 */
export async function quitElectronApp(home = os.homedir(), { timeoutMs = 10000, pids = () => electronPids(home), kill = process.kill.bind(process) } = {}) {
  const running = pids()
  if (!running.length) return true
  for (const pid of running) {
    try {
      kill(pid, "SIGTERM")
    } catch {}
  }
  for (let waited = 0; waited < timeoutMs; waited += 250) {
    if (!pids().length) return true
    await sleep(250)
  }
  return !pids().length
}

/**
 * Removes the app, its Electron profile and the staging folder; answers what
 * it removed, and the app it left because this installer did not make it.
 */
export function removeElectronFiles(home = os.homedir(), { profile = true } = {}) {
  const removed = []
  const left = foreignAppAt(home) ? [electronApp(home)] : []
  for (const dir of [!left.length && electronApp(home), profile && electronProfileDir(home), electronStagingDir(home)]) {
    if (!dir || !fs.existsSync(dir)) continue
    fs.rmSync(dir, { recursive: true, force: true })
    removed.push(dir)
  }
  return { removed, left }
}
