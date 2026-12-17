/**
 * The Mac app bundle: an Electron window that loads the desk page
 * (http://localhost:<port>/), while the desk's LaunchAgent keeps the start
 * screen and open editors alive.
 *
 * For source installs the app is stock Electron, downloaded at a pinned version and checked
 * against its release's SHA-256, then renamed to Dezzi: the plist and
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

import { escapeXml } from "./launch-agent.mjs"
import zlib from "node:zlib"

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const ELECTRON = {
  version: "35.7.5",
  zips: {
    arm64: { name: "electron-v35.7.5-darwin-arm64.zip", sha256: "2fe3a3cfad607a8c1627f6f2bb9834f959c665ef575b663206db11929634b92f" },
    x64: { name: "electron-v35.7.5-darwin-x64.zip", sha256: "48a426bb5df999dd46c0700261a1a7f572b17581c4c0d1c28afade5ae600cdc9" },
  },
}

export const electronDownloadUrl = (name, version = ELECTRON.version) =>
  `https://github.com/electron/electron/releases/download/v${version}/${name}`

const SYSTEM_APPLICATIONS = "/Applications"
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

export function isTempHome(home = os.homedir()) {
  const roots = [os.tmpdir()]
  try {
    roots.push(fs.realpathSync(os.tmpdir()))
  } catch {}
  if (process.platform === "darwin" || process.platform === "linux") {
    roots.push("/tmp", "/private/tmp")
  }
  const resolved = path.resolve(home)
  return roots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`))
}

function isWritableDir(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

function systemAppsDir({ home = os.homedir(), env = process.env, platform = process.platform, systemDir = SYSTEM_APPLICATIONS } = {}) {
  if (env.DEZZI_APPS_DIR !== undefined) return env.DEZZI_APPS_DIR || null
  if (platform !== "darwin") return null
  // Isolated test runs pass a temp HOME or a different home path: keep them out of /Applications.
  if (home !== os.homedir() || isTempHome(home)) return null
  return systemDir
}

function bundleVersion(bundle) {
  try {
    const xml = fs.readFileSync(path.join(bundle, "Contents", "Info.plist"), "utf8")
    return /<key>DezziElectron<\/key>\s*<string>([^<]+)<\/string>/.exec(xml)?.[1] ?? null
  } catch {
    return null
  }
}

function isOwnBundle(bundle) {
  return fs.existsSync(path.join(bundle, "Contents", "MacOS", "Electron")) && bundleVersion(bundle) !== null
}

export const deskSupportDir = (home = os.homedir()) => path.join(home, "Library", "Application Support", "Dezzi")
const supportDir = deskSupportDir
export const userElectronApp = (home = os.homedir()) => path.join(home, "Applications", "Dezzi.app")
/** Where a fresh Electron install writes: /Applications when writable, else ~/Applications. */
export function preferredElectronApp(home = os.homedir(), options = {}) {
  const sysDir = systemAppsDir({ home, ...options })
  if (sysDir && isWritableDir(sysDir)) return path.join(sysDir, "Dezzi.app")
  return userElectronApp(home)
}
/** The installed Dezzi.app (/Applications or ~/Applications), or where a fresh install will put it. */
export function electronApp(home = os.homedir(), options = {}) {
  const userApp = userElectronApp(home)
  const sysDir = systemAppsDir({ home, ...options })
  const sysApp = sysDir ? path.join(sysDir, "Dezzi.app") : null
  if (sysApp && isOwnBundle(sysApp)) return sysApp
  if (isOwnBundle(userApp)) return userApp
  if (sysApp && isWritableDir(sysDir)) return sysApp
  return userApp
}
export const electronBinary = (home = os.homedir(), { app = electronApp(home) } = {}) => path.join(app, "Contents", "MacOS", "Electron")
/** Whether the app this installer made is there: its binary, and the DezziElectron key in its plist. */
export const electronInstalled = (home = os.homedir(), { app = electronApp(home) } = {}) => isOwnBundle(app)
/** Electron's userData: its cookies, storage, the single-instance lock and the window bounds. */
export const electronProfileDir = (home = os.homedir()) => path.join(supportDir(home), "Electron")
export const electronStagingDir = (home = os.homedir()) => path.join(supportDir(home), "ElectronDownload")

/** Every app bundle path this installer could own (/Applications and ~/Applications, deduplicated). */
function candidateApps(home = os.homedir(), options = {}) {
  const paths = [electronApp(home, options), preferredElectronApp(home, options), userElectronApp(home)]
  return [...new Set(paths)]
}

/** Every executable in Electron.app, relative to it: what an allow rule has to name. */
const ELECTRON_EXECUTABLES = [
  "Contents/MacOS/Electron",
  ...["", " (Renderer)", " (GPU)", " (Plugin)"].map(
    (kind) => `Contents/Frameworks/Electron Helper${kind}.app/Contents/MacOS/Electron Helper${kind}`
  ),
  "Contents/Frameworks/Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler",
]

const ICON_FILE = "dezzi.icns"
export const DOCK_ICON_FILE = "dezzi-icon.png"
// Apple macOS app icon grid: 824 px artwork centered inside a 1024 px canvas
// (412 px inside 512 px, 50 px transparent margin per side), matching native
// macOS apps in the Dock and Cmd+Tab switcher.
const MAC_ICON_SCALE = 824 / 1024

/** Runs a file, never throwing: `{ code, signal, stdout, stderr, error }`. */
function runFile(cmd, argv, { timeoutMs = 0, env } = {}) {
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

/**
 * Electron's Info.plist, renamed to Dezzi. Text in, text out: the file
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
  out = set(out, "CFBundleName", "Dezzi")
  out = set(out, "CFBundleDisplayName", "Dezzi")
  out = set(out, "CFBundleIdentifier", "dev.dezzi.app")
  out = set(out, "CFBundleIconFile", iconFile)
  out = set(out, "DezziElectron", version)
  return out
}

function addKey(xml, key, value) {
  const end = xml.lastIndexOf("</dict>")
  if (end < 0) throw new Error("Info.plist has no top-level dict")
  return `${xml.slice(0, end)}\t<key>${key}</key>\n\t<string>${escapeXml(value)}</string>\n${xml.slice(end)}`
}

/**
 * Whether Dezzi.app at `app` is one this installer did not make: only
 * those carry the DezziElectron key. Something else at that path is
 * never deleted or replaced.
 */
export const foreignAppAt = (home = os.homedir(), { app = electronApp(home) } = {}) => fs.existsSync(app) && bundleVersion(app) === null

/** The Electron version an installed app was built from (its DezziElectron key), or null. */
export function installedElectronVersion(home = os.homedir(), { app = electronApp(home) } = {}) {
  return bundleVersion(app)
}

/**
 * The app's entry, in Contents/Resources/app (Electron loads that folder
 * before its default app). Static imports only: an ES module entry runs its
 * static imports before Electron's `ready`, and the shell sets userData and
 * the single-instance lock before `ready`.
 */
export function entryFiles({ deskUrl, shellPath = path.join(HERE, "electron-shell.mjs") }) {
  return {
    "package.json": `${JSON.stringify({ name: "dezzi", productName: "Dezzi", main: "main.mjs", type: "module" })}\n`,
    "main.mjs": [
      `import * as electron from "electron"`,
      `import { startShell } from ${JSON.stringify(shellPath === null ? "./desktop/mac/electron-shell.mjs" : pathToFileURL(shellPath).href)}`,
      ``,
      `startShell(electron, { deskUrl: ${JSON.stringify(deskUrl)} })`,
      ``,
    ].join("\n"),
  }
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const name = Buffer.from(type, "ascii")
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0)
  return Buffer.concat([len, name, data, crc])
}

function decodePngRgba(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("Not a PNG")
  let off = 8, w = 0, h = 0, bitDepth = 0, colorType = 0
  const idats = []
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString("ascii", off + 4, off + 8)
    const data = buf.subarray(off + 8, off + 8 + len)
    if (type === "IHDR") {
      w = data.readUInt32BE(0)
      h = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === "IDAT") {
      idats.push(data)
    } else if (type === "IEND") {
      break
    }
    off += 12 + len
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) throw new Error(`Unsupported PNG format (${bitDepth}-bit, type ${colorType})`)
  const bpp = colorType === 6 ? 4 : 3
  const stride = w * bpp
  const raw = zlib.inflateSync(Buffer.concat(idats))
  const pixels = Buffer.alloc(h * stride)
  const paeth = (a, b, c) => {
    const p = a + b - c
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < h; y += 1) {
    const filter = raw[y * (stride + 1)]
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const dst = pixels.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? dst[x - bpp] : 0
      const b = prev ? prev[x] : 0
      const c = prev && x >= bpp ? prev[x - bpp] : 0
      const v = row[x]
      dst[x] = (filter === 0 ? v : filter === 1 ? v + a : filter === 2 ? v + b : filter === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 0xff
    }
  }
  if (bpp === 4) return { w, h, data: pixels }
  const rgba = Buffer.alloc(w * h * 4)
  for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
    rgba[j] = pixels[i]
    rgba[j + 1] = pixels[i + 1]
    rgba[j + 2] = pixels[i + 2]
    rgba[j + 3] = 255
  }
  return { w, h, data: rgba }
}

function encodePngRgba(w, h, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = w * 4
  const raw = Buffer.alloc(h * (stride + 1))
  for (let y = 0; y < h; y += 1) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  return Buffer.concat([PNG_SIGNATURE, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))])
}

function boxBlurAlpha(src, size, radius) {
  let cur = new Float32Array(src)
  let tmp = new Float32Array(size * size)
  const win = radius * 2 + 1
  for (let pass = 0; pass < 3; pass += 1) {
    for (let y = 0; y < size; y += 1) {
      let sum = 0
      const row = y * size
      for (let k = -radius; k <= radius; k += 1) sum += cur[row + Math.max(0, Math.min(size - 1, k))]
      for (let x = 0; x < size; x += 1) {
        tmp[row + x] = sum / win
        const remove = Math.max(0, x - radius)
        const add = Math.min(size - 1, x + radius + 1)
        sum += cur[row + add] - cur[row + remove]
      }
    }
    for (let x = 0; x < size; x += 1) {
      let sum = 0
      for (let k = -radius; k <= radius; k += 1) sum += tmp[Math.max(0, Math.min(size - 1, k)) * size + x]
      for (let y = 0; y < size; y += 1) {
        cur[y * size + x] = sum / win
        const remove = Math.max(0, y - radius)
        const add = Math.min(size - 1, y + radius + 1)
        sum += tmp[add * size + x] - tmp[remove * size + x]
      }
    }
  }
  return cur
}

/**
 * Centers an icon PNG inside a transparent `canvasPx × canvasPx` square matching
 * the Apple macOS icon grid (824/1024 artwork with a subtle drop shadow at >= 64 px).
 */
export function padMacIconPng(file, canvasPx) {
  const { w, h, data } = decodePngRgba(fs.readFileSync(file))
  if (w >= canvasPx && h >= canvasPx) return
  const out = Buffer.alloc(canvasPx * canvasPx * 4)
  const dx = Math.floor((canvasPx - w) / 2)
  const dy = Math.floor((canvasPx - h) / 2)
  if (canvasPx >= 64) {
    const mask = new Float32Array(canvasPx * canvasPx)
    const offsetY = Math.max(1, Math.round(canvasPx * 0.012))
    for (let y = 0; y < h; y += 1) {
      const ty = dy + y + offsetY
      if (ty < 0 || ty >= canvasPx) continue
      for (let x = 0; x < w; x += 1) {
        const tx = dx + x
        if (tx >= 0 && tx < canvasPx) mask[ty * canvasPx + tx] = data[(y * w + x) * 4 + 3]
      }
    }
    const shadow = boxBlurAlpha(mask, canvasPx, Math.max(1, Math.round(canvasPx * 0.016)))
    for (let i = 0; i < shadow.length; i += 1) {
      const a = Math.round(shadow[i] * 0.28)
      if (a > 0) out[i * 4 + 3] = a
    }
  }
  for (let y = 0; y < h; y += 1) {
    const ty = dy + y
    if (ty < 0 || ty >= canvasPx) continue
    for (let x = 0; x < w; x += 1) {
      const tx = dx + x
      if (tx < 0 || tx >= canvasPx) continue
      const si = (y * w + x) * 4
      const di = (ty * canvasPx + tx) * 4
      const sa = data[si + 3] / 255
      if (sa === 0) continue
      const da = out[di + 3] / 255
      const oa = sa + da * (1 - sa)
      out[di] = Math.round((data[si] * sa + out[di] * da * (1 - sa)) / oa)
      out[di + 1] = Math.round((data[si + 1] * sa + out[di + 1] * da * (1 - sa)) / oa)
      out[di + 2] = Math.round((data[si + 2] * sa + out[di + 2] * da * (1 - sa)) / oa)
      out[di + 3] = Math.round(oa * 255)
    }
  }
  fs.writeFileSync(file, encodePngRgba(canvasPx, canvasPx, out))
}

/**
 * Builds the Dock icon from icons/icon-512.png with Apple's sips and
 * iconutil, inset to the macOS 824/1024 icon grid so it matches native apps
 * in the Dock and Cmd+Tab switcher, and writes a matching 512 px PNG for
 * Electron's runtime Dock/About API. Answers whether it wrote one.
 */
export async function buildIcon(resourcesDir, { run = runFile, source = path.join(HERE, "icons", "icon-512.png"), tmp = os.tmpdir() } = {}) {
  const work = fs.mkdtempSync(path.join(tmp, "dezzi-icon-"))
  const iconset = path.join(work, "dezzi.iconset")
  fs.mkdirSync(iconset)
  try {
    for (const [name, px] of [
      ["icon_16x16", 16], ["icon_16x16@2x", 32], ["icon_32x32", 32], ["icon_32x32@2x", 64],
      ["icon_128x128", 128], ["icon_128x128@2x", 256], ["icon_256x256", 256], ["icon_256x256@2x", 512], ["icon_512x512", 512],
    ]) {
      const inner = Math.max(1, Math.round(px * MAC_ICON_SCALE))
      const out = path.join(iconset, `${name}.png`)
      const done = await run("/usr/bin/sips", ["-z", String(inner), String(inner), source, "--out", out])
      if (done.code !== 0) return false
      if (fs.existsSync(out)) padMacIconPng(out, px)
    }
    const dockPng = path.join(iconset, "icon_512x512.png")
    if (fs.existsSync(dockPng)) {
      try {
        fs.copyFileSync(dockPng, path.join(resourcesDir, DOCK_ICON_FILE))
      } catch {}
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
 * `DEZZI_ELECTRON_ZIP` names a local zip to use in place of the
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
    sha256 = env.DEZZI_ELECTRON_ZIP
      ? await hashTo(fs.createReadStream(env.DEZZI_ELECTRON_ZIP), file)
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

const VERSION_PROBE = ["-p", "process.versions.electron"]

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
 * answered by Electron's default app, which the Dezzi entry replaces.
 */
export async function startCheck({ app, run = runFile, exists = fs.existsSync, santactl = "/usr/local/bin/santactl", version = ELECTRON.version } = {}) {
  if (exists(santactl)) {
    const files = []
    for (const rel of ELECTRON_EXECUTABLES) {
      const info = await run(santactl, ["fileinfo", path.join(app, rel)], { timeoutMs: 15000 })
      if (info.code !== 0) {
        const detail = info.timedOut
          ? `santactl fileinfo timed out on ${rel}`
          : info.error?.message || `santactl fileinfo exited ${info.code ?? info.signal} on ${rel}`
        return { ok: false, reason: "failed", detail }
      }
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
 * Makes Dezzi.app (`/Applications` when writable, else `~/Applications`)
 * from the staged Electron.app (`source`): its icon, its renamed plist and its
 * entry are written inside the staged copy, and the copy is moved into place
 * last, so a failure on the way leaves nothing at that path (and nothing a
 * re-run would take for someone else's app). Without `source`, the installed
 * app is rebranded in place, as a re-run on the same Electron does; its plist
 * keeps the key.
 */
export async function buildApp({ home = os.homedir(), target = null, source = null, deskUrl, shellPath, run = runFile, icon = buildIcon } = {}) {
  const app = target ?? electronApp(home)
  if (source && foreignAppAt(home, { app })) throw new Error(`${app} is there and this installer did not make it. Move it away, then run the installer again.`)
  const bundle = source ?? app
  const resources = path.join(bundle, "Contents", "Resources")
  const iconWritten = await icon(resources, { run })
  // Replace stock electron.icns too, so macOS icon caches never fall back to Electron's icon.
  if (iconWritten && fs.existsSync(path.join(resources, ICON_FILE))) {
    try {
      fs.copyFileSync(path.join(resources, ICON_FILE), path.join(resources, "electron.icns"))
    } catch {}
  }
  const entry = path.join(resources, "app")
  fs.mkdirSync(entry, { recursive: true })
  for (const [name, text] of Object.entries(entryFiles({ deskUrl, shellPath }))) fs.writeFileSync(path.join(entry, name), text)
  const plist = path.join(bundle, "Contents", "Info.plist")
  fs.writeFileSync(plist, rebrandPlist(fs.readFileSync(plist, "utf8"), { iconFile: iconWritten ? ICON_FILE : "electron.icns" }))
  if (source) await moveIntoPlace(source, app, run)
  // Unzipped Electron.app carries a 1980 timestamp; touching the bundle refreshes Finder and LaunchServices.
  const now = new Date()
  try {
    fs.utimesSync(app, now, now)
  } catch {}
  return { app, iconWritten }
}

/** Refreshes macOS LaunchServices registration for an app bundle (no-op when lsregister is absent). */
export async function registerApp(app, { unregister = false, run = runFile, exists = fs.existsSync } = {}) {
  if (!exists(LSREGISTER)) return false
  const res = await run(LSREGISTER, [unregister ? "-u" : "-f", app], { timeoutMs: 15000 })
  return res.code === 0
}

/**
 * Renames the built bundle to `app`. Across volumes it is copied to a
 * sibling name first (BSD cp -R keeps the frameworks' symlinks), so the last
 * step is always one rename on the same volume.
 */
export async function moveIntoPlace(source, app, run = runFile) {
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
  const backup = `${app}.old`
  fs.rmSync(backup, { recursive: true, force: true })
  const hadApp = fs.existsSync(app)
  if (hadApp) fs.renameSync(app, backup)
  try {
    fs.renameSync(temp, app)
  } catch (error) {
    if (hadApp) {
      try {
        fs.renameSync(backup, app)
      } catch {
        /* rollback best effort */
      }
    }
    throw error
  }
  if (hadApp) {
    try {
      fs.rmSync(backup, { recursive: true, force: true })
    } catch {
      /* best effort cleanup */
    }
  }
}

/** What the desk runs to bring the app forward, or launch it. */
export const electronActivateCommand = (home = os.homedir(), { app = electronApp(home) } = {}) => ["/usr/bin/open", [app]]

/**
 * What the desk runs to open one more window on `url`: a second instance
 * hands its command line to the running one (single-instance lock) and exits.
 */
export const electronWindowCommand = (url, home = os.homedir(), { app = electronApp(home) } = {}) => [electronBinary(home, { app }), [`--window=${url}`]]

/** Pids whose command line is the app's binary, never a helper's or another Electron's. */
export function electronPids(home = os.homedir(), { list = () => execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }) } = {}) {
  const binaries = candidateApps(home).map((app) => path.join(app, "Contents", "MacOS", "Electron"))
  let out = ""
  try {
    out = list()
  } catch {
    return []
  }
  return out
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((m) => m && binaries.some((binary) => m[2] === binary || m[2].startsWith(`${binary} `)))
    .map((m) => Number(m[1]))
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Quits the running Dezzi app (SIGTERM is Electron's clean quit) and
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
 * it removed, and any app it left because this installer did not make it.
 */
export function removeElectronFiles(home = os.homedir(), { profile = true } = {}) {
  const removed = []
  const left = []
  const dirs = []
  for (const app of candidateApps(home)) {
    if (!fs.existsSync(app)) continue
    if (bundleVersion(app) === null) left.push(app)
    else dirs.push(app)
  }
  for (const dir of [...dirs, profile && electronProfileDir(home), electronStagingDir(home)]) {
    if (!dir || !fs.existsSync(dir)) continue
    fs.rmSync(dir, { recursive: true, force: true })
    removed.push(dir)
  }
  return { removed, left }
}
// Sign nested code first. Signing the outer bundle seals its resources, including
// the shell, so the installer must move it into place without editing it.
export function signApp(app, identity, entitlements, execute = execFileSync) {
  const frameworks = path.join(app, "Contents", "Frameworks")
  function sign(file, jit = false) {
    execute("/usr/bin/codesign", [
      "--force", "--timestamp", "--options", "runtime", "--sign", identity,
      ...(jit ? ["--entitlements", entitlements] : []), file,
    ])
  }
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(file)
        if (file.endsWith(".framework")) sign(file)
        if (file.endsWith(".app")) sign(file, true)
      } else if (entry.isFile() && /\.dylib$|^(ShipIt|chrome_crashpad_handler)$/.test(entry.name)) {
        sign(file)
      }
    }
  }
  visit(frameworks)
  sign(app, true)
}

export function verifySignedApp(app, team, execute = execFileSync) {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error("Invalid Apple team ID")
  const requirement = `identifier "dev.dezzi.app" and anchor apple generic and certificate leaf[subject.OU] = "${team}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`
  execute("/usr/bin/codesign", ["--verify", "--deep", "--strict", `-R=${requirement}`, app])
}
