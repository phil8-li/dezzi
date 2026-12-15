/**
 * Cases for the Electron window (desktop/mac/electron-app.mjs and
 * electron-shell.mjs): the plist rebrand and the app's entry, the download's
 * checksum, the start check that asks Santa before it runs anything, the
 * desk's commands, the main process driven with a fake `electron`, the
 * installer's dry run and status, and the desk page telling the Electron
 * window from a browser tab.
 *
 * Nothing here starts Electron or a macOS tool: plutil, ditto, sips, santactl
 * and Electron itself are injected, so the suite runs on Linux too. HOME is a
 * temp directory, and the installer runs with a desk label and port of its
 * own, so the installed app's desk is never asked anything.
 *
 * Usage: node desktop/mac/test/electron-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAC = path.resolve(HERE, "..")
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "electron-cases-"))
const realHome = os.homedir()
process.env.HOME = tempHome

const app = await import("../electron-app.mjs")
const { startShell, UA_TOKEN } = await import("../electron-shell.mjs")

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex")
const freshHome = () => fs.mkdtempSync(path.join(tempHome, "home-"))
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()) : [])

// Electron 35.7.5's own Info.plist, trimmed to the keys the rebrand touches
// and one it must not.
const STOCK_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>Electron</string>
	<key>CFBundleExecutable</key>
	<string>Electron</string>
	<key>CFBundleIconFile</key>
	<string>electron.icns</string>
	<key>CFBundleIdentifier</key>
	<string>com.github.Electron</string>
	<key>CFBundleName</key>
	<string>Electron</string>
	<key>CFBundleShortVersionString</key>
	<string>35.7.5</string>
	<key>LSEnvironment</key>
	<dict>
		<key>MallocNanoZone</key>
		<string>0</string>
	</dict>
</dict>
</plist>
`
const plistValue = (xml, key) => new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml)?.[1]

/** An app as this installer leaves it (rebranded plist) at home's ~/Applications/Dezzi.app. */
function installedApp(home) {
  const target = path.join(home, "Applications", "Dezzi.app")
  fs.renameSync(fakeElectronApp(path.join(home, "Applications")), target)
  fs.writeFileSync(path.join(target, "Contents", "Info.plist"), app.rebrandPlist(STOCK_PLIST))
  return target
}

/** A stock-looking Electron.app (plist, binary, resources) under `dir`. */
function fakeElectronApp(dir) {
  const bundle = path.join(dir, "Electron.app")
  fs.mkdirSync(path.join(bundle, "Contents", "MacOS"), { recursive: true })
  fs.mkdirSync(path.join(bundle, "Contents", "Resources"), { recursive: true })
  fs.writeFileSync(path.join(bundle, "Contents", "Info.plist"), STOCK_PLIST)
  fs.writeFileSync(path.join(bundle, "Contents", "MacOS", "Electron"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  return bundle
}

console.log("app bundle")

await check("the plist is renamed Dezzi, keeps its executable, and carries the Electron version", () => {
  const out = app.rebrandPlist(STOCK_PLIST)
  assert.equal(plistValue(out, "CFBundleName"), "Dezzi")
  assert.equal(plistValue(out, "CFBundleDisplayName"), "Dezzi")
  assert.equal(plistValue(out, "CFBundleIdentifier"), "dev.dezzi.app")
  assert.equal(plistValue(out, "CFBundleIconFile"), "dezzi.icns")
  assert.equal(plistValue(out, "CFBundleExecutable"), "Electron", "the binary's name changed")
  assert.equal(plistValue(out, "DezziElectron"), "35.7.5")
  assert.match(out, /<key>MallocNanoZone<\/key>/, "a nested dict was lost")
  assert.match(out, /<\/dict>\n<\/plist>\n$/, "the plist no longer ends as one")
  // A second pass changes nothing: the key is set, not added again.
  assert.equal(app.rebrandPlist(out), out)
})

await check("the entry is a module package and a main.mjs of two static imports and one call", async () => {
  const shellPath = path.join(MAC, "electron-shell.mjs")
  const entry = app.entryFiles({ deskUrl: "http://localhost:3454" })
  assert.deepEqual(JSON.parse(entry["package.json"]), { name: "dezzi", productName: "Dezzi", main: "main.mjs", type: "module" })
  const url = pathToFileURL(shellPath).href
  assert.equal(
    entry["main.mjs"],
    `import * as electron from "electron"\nimport { startShell } from ${JSON.stringify(url)}\n\nstartShell(electron, { deskUrl: "http://localhost:3454" })\n`
  )
  assert.doesNotMatch(entry["main.mjs"], /import\(/, "a dynamic import runs after ready")
  // The URL it names is the shell, and the shell exports what it calls.
  assert.equal(typeof (await import(url)).startShell, "function")
})

await check("buildApp moves the checked app into ~/Applications, renames it, and writes the icon and the entry", async () => {
  const home = freshHome()
  const staged = fakeElectronApp(path.join(home, "Library", "Application Support", "Dezzi", "ElectronDownload"))
  fs.writeFileSync(path.join(staged, "Contents", "Resources", "electron.icns"), "stock-electron")
  const old = new Date("1980-01-01T00:00:00Z")
  fs.utimesSync(staged, old, old)
  const icons = []
  const built = await app.buildApp({
    home,
    source: staged,
    deskUrl: "http://localhost:3454",
    icon: async (dir) => {
      icons.push(dir)
      fs.writeFileSync(path.join(dir, "dezzi.icns"), "icns")
      return true
    },
  })
  const bundle = path.join(home, "Applications", "Dezzi.app")
  assert.equal(built.app, bundle)
  assert.equal(fs.existsSync(staged), false, "the staged app is still there")
  assert.equal(app.electronInstalled(home), true)
  // Built inside the staged copy, which then moved into place.
  assert.deepEqual(icons, [path.join(staged, "Contents", "Resources")])
  assert.equal(fs.readFileSync(path.join(bundle, "Contents", "Resources", "electron.icns"), "utf8"), "icns")
  assert.ok(fs.statSync(bundle).mtimeMs > Date.parse("2020-01-01T00:00:00Z"), "bundle kept stale 1980 mtime")
  const plist = fs.readFileSync(path.join(bundle, "Contents", "Info.plist"), "utf8")
  assert.equal(plistValue(plist, "CFBundleName"), "Dezzi")
  assert.equal(app.installedElectronVersion(home), "35.7.5")
  assert.ok(fs.existsSync(path.join(bundle, "Contents", "Resources", "app", "main.mjs")))
  assert.ok(fs.existsSync(path.join(bundle, "Contents", "Resources", "app", "package.json")))
  // A failed icon keeps Electron's, rather than naming a file that is not there.
  await app.buildApp({ home, deskUrl: "http://localhost:3454", icon: async () => false })
  assert.equal(plistValue(fs.readFileSync(path.join(bundle, "Contents", "Info.plist"), "utf8"), "CFBundleIconFile"), "electron.icns")
})

await check("preferredElectronApp picks a writable system Applications folder and falls back to ~/Applications", () => {
  const home = freshHome()
  const sysApps = path.join(home, "SysApplications")
  fs.mkdirSync(sysApps, { recursive: true })
  assert.equal(app.preferredElectronApp(home, { env: { DEZZI_APPS_DIR: sysApps } }), path.join(sysApps, "Dezzi.app"))
  assert.equal(app.electronApp(home, { env: { DEZZI_APPS_DIR: sysApps } }), path.join(sysApps, "Dezzi.app"))
  // Missing or empty DEZZI_APPS_DIR stays in ~/Applications.
  assert.equal(app.preferredElectronApp(home, { env: { DEZZI_APPS_DIR: "" } }), path.join(home, "Applications", "Dezzi.app"))
  assert.equal(app.preferredElectronApp(home, { env: { DEZZI_APPS_DIR: path.join(home, "Missing") } }), path.join(home, "Applications", "Dezzi.app"))
})

await check("buildApp failing at the icon or the plist leaves nothing at ~/Applications/Dezzi.app, and a re-run works", async () => {
  const home = freshHome()
  const bundle = path.join(home, "Applications", "Dezzi.app")
  const stage = path.join(home, "Library", "Application Support", "Dezzi", "ElectronDownload")
  let staged = fakeElectronApp(stage)
  await assert.rejects(app.buildApp({ home, source: staged, deskUrl: "http://localhost:3454", icon: async () => { throw new Error("sips failed") } }), /sips failed/)
  assert.equal(fs.existsSync(bundle), false, "a failed icon left an app")
  fs.rmSync(staged, { recursive: true, force: true })
  staged = fakeElectronApp(stage)
  fs.writeFileSync(path.join(staged, "Contents", "Info.plist"), "<plist>broken")
  await assert.rejects(app.buildApp({ home, source: staged, deskUrl: "http://localhost:3454", icon: async () => true }), /no top-level dict/)
  assert.equal(fs.existsSync(bundle), false, "a failed plist left an app")
  assert.equal(app.foreignAppAt(home), false)
  fs.rmSync(staged, { recursive: true, force: true })
  staged = fakeElectronApp(stage)
  await app.buildApp({ home, source: staged, deskUrl: "http://localhost:3454", icon: async () => true })
  assert.equal(app.electronInstalled(home), true)
  assert.equal(fs.existsSync(`${bundle}.new`), false)
  // Across volumes: copied to a sibling name, then renamed.
  const other = fakeElectronApp(path.join(home, "other"))
  const realRename = fs.renameSync
  let first = true
  fs.renameSync = (from, to) => {
    if (first && from === other) {
      first = false
      throw Object.assign(new Error("cross-device"), { code: "EXDEV" })
    }
    return realRename(from, to)
  }
  const copies = []
  try {
    await app.buildApp({
      home,
      source: other,
      deskUrl: "http://localhost:3454",
      icon: async () => true,
      run: async (cmd, argv) => {
        copies.push([cmd, argv])
        fs.cpSync(argv[1], argv[2], { recursive: true })
        return { code: 0, stderr: "" }
      },
    })
  } finally {
    fs.renameSync = realRename
  }
  assert.deepEqual(copies, [["/bin/cp", ["-R", other, `${bundle}.new`]]])
  assert.equal(app.electronInstalled(home), true)
  assert.equal(fs.existsSync(other), false)
})

await check("electronPids finds the app's own binary only, and quitElectronApp signals those and waits", async () => {
  const home = "/Users/p"
  const bin = app.electronBinary(home)
  const list = () =>
    [
      `  101 ${bin}`,
      `  102 ${bin} --window=http://localhost:3454/`,
      `  103 /Users/p/Applications/Dezzi.app/Contents/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper --type=gpu`,
      `  104 /Applications/Other.app/Contents/MacOS/Electron`,
      `  105 ${bin}2`,
    ].join("\n")
  assert.deepEqual(app.electronPids(home, { list }), [101, 102])
  assert.deepEqual(app.electronPids(home, { list: () => { throw new Error("ps") } }), [])
  let alive = [101, 102]
  const killed = []
  const quit = await app.quitElectronApp(home, { pids: () => alive, kill: (pid, signal) => (killed.push([pid, signal]), (alive = alive.filter((p) => p !== pid))) })
  assert.equal(quit, true)
  assert.deepEqual(killed, [[101, "SIGTERM"], [102, "SIGTERM"]])
  assert.equal(await app.quitElectronApp(home, { pids: () => [7], kill: () => {}, timeoutMs: 300 }), false)
  const none = []
  assert.equal(await app.quitElectronApp(home, { pids: () => [], kill: (pid) => none.push(pid) }), true)
  assert.deepEqual(none, [])
})

await check("an app at ~/Applications/Dezzi.app that this installer did not make is never deleted or replaced", async () => {
  const home = freshHome()
  const theirs = path.join(home, "Applications", "Dezzi.app")
  fs.mkdirSync(path.join(theirs, "Contents", "MacOS"), { recursive: true })
  fs.writeFileSync(path.join(theirs, "Contents", "Info.plist"), STOCK_PLIST)
  fs.writeFileSync(path.join(theirs, "Contents", "MacOS", "Electron"), "theirs")
  fs.mkdirSync(app.electronProfileDir(home), { recursive: true })
  assert.equal(app.foreignAppAt(home), true)
  const result = app.removeElectronFiles(home)
  assert.deepEqual(result, { removed: [app.electronProfileDir(home)], left: [theirs] })
  assert.equal(fs.readFileSync(path.join(theirs, "Contents", "MacOS", "Electron"), "utf8"), "theirs")
  const staged = fakeElectronApp(path.join(home, "stage"))
  await assert.rejects(app.buildApp({ home, source: staged, deskUrl: "http://localhost:3454", icon: async () => true }), /is there and this installer did not make it/)
  assert.equal(fs.readFileSync(path.join(theirs, "Contents", "MacOS", "Electron"), "utf8"), "theirs")
  // One this installer made is removed.
  fs.writeFileSync(path.join(theirs, "Contents", "Info.plist"), app.rebrandPlist(STOCK_PLIST))
  assert.deepEqual(app.removeElectronFiles(home), { removed: [theirs], left: [] })
})

await check("the icon is built with sips and iconutil from icons/icon-512.png on the macOS 824/1024 grid", async () => {
  const calls = []
  const dir = fs.mkdtempSync(path.join(tempHome, "res-"))
  const ok = await app.buildIcon(dir, { run: async (cmd, argv) => (calls.push([cmd, argv]), { code: 0 }) })
  assert.equal(ok, true)
  const sips = calls.slice(0, -1)
  assert.ok(sips.every(([cmd, argv]) => cmd === "/usr/bin/sips" && argv.includes(path.join(MAC, "icons", "icon-512.png"))))
  // The 512 px entry scales artwork to 412 px (824/1024), leaving 50 px transparent margin per side.
  const at512 = sips.find(([, argv]) => argv.at(-1).endsWith("icon_512x512.png"))
  assert.deepEqual(at512[1].slice(0, 3), ["-z", "412", "412"])
  assert.deepEqual(calls.at(-1).slice(0, 1), ["/usr/bin/iconutil"])
  assert.equal(calls.at(-1)[1].at(-1), path.join(dir, "dezzi.icns"))
  assert.equal(await app.buildIcon(dir, { run: async () => ({ code: 1 }) }), false)
})

await check("padMacIconPng centers resized artwork onto a transparent square matching macOS icon padding", async () => {
  const { default: zlib } = await import("node:zlib")
  const dir = fs.mkdtempSync(path.join(tempHome, "pad-"))
  const png = path.join(dir, "sample.png")
  // Build a tiny 26x26 opaque blue PNG (simulating sips output for a 32x32 canvas).
  const w = 26, h = 26
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const chunk = (type, data) => {
    const name = Buffer.from(type, "ascii")
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
    const body = Buffer.concat([name, data])
    let c = 0xffffffff; for (let i = 0; i < body.length; i++) c = crcTable[(c ^ body[i]) & 0xff] ^ (c >>> 8)
    const crc = Buffer.alloc(4); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0)
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  const raw = Buffer.alloc(h * (w * 4 + 1))
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0
    for (let x = 0; x < w; x++) {
      const o = y * (w * 4 + 1) + 1 + x * 4
      raw[o] = 74; raw[o + 1] = 93; raw[o + 2] = 249; raw[o + 3] = 255
    }
  }
  fs.writeFileSync(png, Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]))
  app.padMacIconPng(png, 32)
  const out = fs.readFileSync(png)
  assert.equal(out.readUInt32BE(16), 32)
  assert.equal(out.readUInt32BE(20), 32)
  // Decode IDAT and verify top-left corner is transparent (alpha=0) and center pixel is opaque blue.
  let off = 8; const idats = []
  while (off + 12 <= out.length) {
    const len = out.readUInt32BE(off), type = out.toString("ascii", off + 4, off + 8)
    if (type === "IDAT") idats.push(out.subarray(off + 8, off + 8 + len))
    off += 12 + len
  }
  const pixels = zlib.inflateSync(Buffer.concat(idats))
  const at = (x, y) => pixels.subarray(y * (32 * 4 + 1) + 1 + x * 4, y * (32 * 4 + 1) + 1 + x * 4 + 4)
  assert.equal(at(0, 0)[3], 0, "corner pixel was not transparent")
  assert.equal(at(2, 2)[3], 0, "margin pixel was not transparent")
  assert.deepEqual([...at(3, 3)], [74, 93, 249, 255], "centered artwork did not start at (3,3)")
  assert.deepEqual([...at(28, 28)], [74, 93, 249, 255], "centered artwork did not reach (28,28)")
  assert.equal(at(29, 29)[3], 0, "bottom-right margin pixel was not transparent")
})

console.log("download")

await check("the zip is checked before it is unzipped: wrong bytes refuse, right bytes go on", async () => {
  const home = freshHome()
  const zip = path.join(home, "e.zip")
  fs.writeFileSync(zip, "not electron")
  const unzips = []
  const run = async (cmd, argv) => {
    unzips.push([cmd, argv])
    fakeElectronApp(argv.at(-1))
    return { code: 0, stdout: "", stderr: "" }
  }
  const zips = { arm64: { name: "electron-test.zip", sha256: sha("something else") } }
  await assert.rejects(
    app.fetchElectron({ home, arch: "arm64", env: { DEZZI_ELECTRON_ZIP: zip }, zips, run }),
    (error) => error.kind === "checksum" && error.message === "The Electron download does not match its checksum. Nothing was installed."
  )
  assert.deepEqual(unzips, [], "a zip that did not match was unzipped")

  const right = { arm64: { name: "electron-test.zip", sha256: sha("not electron") } }
  const staged = await app.fetchElectron({ home, arch: "arm64", env: { DEZZI_ELECTRON_ZIP: zip }, zips: right, run })
  assert.equal(staged, path.join(app.electronStagingDir(home), "Electron.app"))
  assert.deepEqual(unzips[0][0], "/usr/bin/ditto")
  assert.deepEqual(unzips[0][1].slice(0, 2), ["-x", "-k"])
})

await check("a download that fails says so, with the version, and names the release URL it asked", async () => {
  const home = freshHome()
  const asked = []
  await assert.rejects(
    app.fetchElectron({
      home,
      arch: "x64",
      env: {},
      get: async (url) => {
        asked.push(url)
        throw new Error("getaddrinfo ENOTFOUND github.com")
      },
    }),
    (error) => error.kind === "download" && error.message === "Could not download Electron 35.7.5: getaddrinfo ENOTFOUND github.com. Nothing was installed."
  )
  assert.deepEqual(asked, ["https://github.com/electron/electron/releases/download/v35.7.5/electron-v35.7.5-darwin-x64.zip"])
  assert.equal(app.ELECTRON.zips.arm64.sha256, "2fe3a3cfad607a8c1627f6f2bb9834f959c665ef575b663206db11929634b92f")
})

console.log("start check")

const SANTA_BLOCKED = (file) => `Path                   : ${file}
SHA-256                : cd2d9352400dc818a8ee9a98dfc1d192e9b5ac549ef887ea1f52029418f8e165
Code-signed            : Yes, but ad-hoc
Rule                   : None
Expected Decision      : Blocked (Unknown, Lockdown mode)
`

await check("Santa without an allow rule answers blocked, and Electron is never run", async () => {
  const ran = []
  const result = await app.startCheck({
    app: "/s/Electron.app",
    exists: (file) => file === "/usr/local/bin/santactl",
    run: async (cmd, argv) => {
      ran.push(cmd)
      return cmd === "/usr/local/bin/santactl" ? { code: 0, stdout: SANTA_BLOCKED(argv[1]), stderr: "" } : { code: 0, stdout: "35.7.5", stderr: "" }
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, "blocked")
  assert.equal(result.tool, "Santa")
  assert.equal(result.files.length, 6)
  assert.deepEqual(result.files[0], { path: "Contents/MacOS/Electron", sha256: "cd2d9352400dc818a8ee9a98dfc1d192e9b5ac549ef887ea1f52029418f8e165" })
  assert.ok(result.files.some((f) => f.path.endsWith("Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)")))
  assert.ok(result.files.some((f) => f.path.endsWith("Helpers/chrome_crashpad_handler")))
  assert.ok(ran.every((cmd) => cmd === "/usr/local/bin/santactl"), `ran ${ran.join(", ")}`)
})

await check("Santa with allow rules goes on to the version probe, Electron run as node", async () => {
  const ran = []
  const result = await app.startCheck({
    app: "/s/Electron.app",
    exists: () => true,
    run: async (cmd, argv, options) => {
      ran.push([cmd, argv, options?.env])
      return cmd.endsWith("santactl") ? { code: 0, stdout: "Rule                   : Allowed (Binary)\n", stderr: "" } : { code: 0, stdout: "35.7.5\n", stderr: "" }
    },
  })
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(ran.at(-1), ["/s/Electron.app/Contents/MacOS/Electron", ["-p", "process.versions.electron"], { ELECTRON_RUN_AS_NODE: "1" }])
})

await check("a SIGKILL answers killed, exit 0 with the version answers ok, anything else failed", async () => {
  const noSanta = { app: "/s/Electron.app", exists: () => false }
  assert.deepEqual(await app.startCheck({ ...noSanta, run: async () => ({ code: null, signal: "SIGKILL", stdout: "", stderr: "" }) }), { ok: false, reason: "killed" })
  assert.deepEqual(await app.startCheck({ ...noSanta, run: async () => ({ code: 0, signal: null, stdout: "35.7.5\n", stderr: "" }) }), { ok: true })
  const other = await app.startCheck({ ...noSanta, run: async () => ({ code: 1, signal: null, stdout: "", stderr: "dyld: missing" }) })
  assert.equal(other.reason, "failed")
  assert.match(other.detail, /dyld: missing/)
  const wrong = await app.startCheck({ ...noSanta, run: async () => ({ code: 0, signal: null, stdout: "v1.0.0", stderr: "" }) })
  assert.equal(wrong.reason, "failed")
})

console.log("desk")

await check("the desk opens the Electron app with open, and one more window with --window=<url>", async () => {
  const home = freshHome()
  assert.deepEqual(app.electronActivateCommand(home), ["/usr/bin/open", [path.join(home, "Applications", "Dezzi.app")]])
  assert.deepEqual(app.electronWindowCommand("http://localhost:3454/?window=w1", home), [
    path.join(home, "Applications", "Dezzi.app", "Contents", "MacOS", "Electron"),
    ["--window=http://localhost:3454/?window=w1"],
  ])
})

const { activateApp, createDeskServer, openAppWindow } = await import("../desk-server.mjs")

await check("the desk prefers the Electron app when it is installed", async () => {
  const home = freshHome()
  const execs = []
  const launches = []
  const launch = (cmd, argv, opts) => {
    launches.push([cmd, argv, opts.detached])
    return { on() {}, unref() {} }
  }
  // Not installed: the Chrome paths (a window is listening, so no Chrome is started).
  assert.equal(activateApp("http://localhost:3454", { listening: 1, home, exec: (...a) => execs.push(a) }), false)
  assert.deepEqual(execs, [])
  installedApp(home)
  assert.equal(activateApp("http://localhost:3454", { listening: 1, home, exec: (cmd, argv) => execs.push([cmd, argv]) }), true)
  assert.deepEqual(execs, [app.electronActivateCommand(home)])
  assert.deepEqual(openAppWindow("http://localhost:3454/?window=w2", { home, launch }), { ok: true })
  assert.deepEqual(launches, [[app.electronBinary(home), ["--window=http://localhost:3454/?window=w2"], true]])
})

await check("an Electron window connecting as client=app starts no relaunch, and health says the app is installed", async () => {
  // HOME (the temp one) gets the Electron app and no Chrome shim.
  installedApp(tempHome)
  let relaunches = 0
  const desk = await createDeskServer({
    port: 0,
    supervise: false,
    logDir: path.join(tempHome, "logs"),
    stateDir: path.join(tempHome, "state"),
    log: () => {},
    relaunch: () => {
      relaunches += 1
      return true
    },
  })
  try {
    await new Promise((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port: desk.port, path: "/api/events?client=app" }, (res) => {
        setTimeout(() => {
          req.destroy()
          resolve()
        }, 50)
        res.resume()
      })
      req.on("error", reject)
    })
    assert.equal(relaunches, 0, "the desk tried to restart an Electron window")
    const health = await new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: desk.port, path: "/api/health" }, (res) => {
        let body = ""
        res.on("data", (c) => (body += c))
        res.on("end", () => resolve(JSON.parse(body)))
      }).on("error", reject)
    })
    assert.equal(health.app.installed, true)
  } finally {
    await desk.close()
    fs.rmSync(path.join(tempHome, "Applications"), { recursive: true, force: true })
  }
})

console.log("shell")

const DESK = "http://localhost:3454"
const ROLE_ACCELERATORS = {
  undo: "CmdOrCtrl+Z", redo: "Shift+CmdOrCtrl+Z", cut: "CmdOrCtrl+X", copy: "CmdOrCtrl+C", paste: "CmdOrCtrl+V",
  selectAll: "CmdOrCtrl+A", reload: "CmdOrCtrl+R", toggleDevTools: "Alt+CmdOrCtrl+I", resetZoom: "CmdOrCtrl+0",
  zoomIn: "CmdOrCtrl+Plus", zoomOut: "CmdOrCtrl+-", togglefullscreen: "Ctrl+Cmd+F", minimize: "CmdOrCtrl+M",
  close: "CmdOrCtrl+W", quit: "CmdOrCtrl+Q", hide: "CmdOrCtrl+H", hideOthers: "Alt+CmdOrCtrl+H",
}

/** Electron's API, as much of it as the shell uses, recording what it is asked. */
function fakeElectron({ lock = true, dark = true } = {}) {
  const log = []
  const windows = []
  const appHandlers = {}
  const powerHandlers = {}
  const fake = { log, windows, menu: null, permission: null }
  const on = (store) => (event, fn) => ((store[event] ??= []).push(fn), undefined)
  const off = (store) => (event, fn) => {
    const list = store[event]
    if (!list) return
    const i = list.indexOf(fn)
    if (i >= 0) list.splice(i, 1)
  }
  const emit = (store) => (event, ...a) => {
    for (const fn of (store[event] ?? []).slice()) fn(...a)
  }
  class Contents {
    constructor() {
      this.handlers = {}
      this.url = ""
      this.on = on(this.handlers)
      this.once = (event, fn) => {
        const wrap = (...a) => {
          off(this.handlers)(event, wrap)
          fn(...a)
        }
        on(this.handlers)(event, wrap)
      }
      this.emit = emit(this.handlers)
      this.session = fake.defaultSession
    }
    setWindowOpenHandler(fn) {
      this.openHandler = fn
    }
    loadURL(url) {
      this.url = url
      log.push(["load", url])
      return Promise.resolve()
    }
    getURL() {
      return this.url
    }
    executeJavaScript(code) {
      log.push(["exec", code])
      return Promise.resolve()
    }
    replaceMisspelling(word) {
      log.push(["replaceMisspelling", word])
    }
  }
  class BrowserWindow {
    constructor(opts) {
      this.opts = opts
      this.handlers = {}
      this.on = on(this.handlers)
      this.emit = emit(this.handlers)
      this.webContents = new Contents()
      this.destroyed = false
      this.bounds = { x: opts.x ?? 0, y: opts.y ?? 0, width: opts.width, height: opts.height }
      windows.push(this)
    }
    static getAllWindows() {
      return windows.slice()
    }
    getBounds() {
      return this.bounds
    }
    loadURL(url) {
      return this.webContents.loadURL(url)
    }
    setBounds(bounds) {
      this.bounds = bounds
      log.push(["setBounds", bounds])
    }
    isDestroyed() {
      return this.destroyed
    }
    isMinimized() {
      return false
    }
    focus() {
      log.push(["focus", this])
      this.emit("focus")
    }
    close() {
      this.emit("close")
      this.destroyed = true
      windows.splice(windows.indexOf(this), 1)
      this.emit("closed")
      if (!windows.length) fake.app.emit("window-all-closed")
    }
  }
  fake.app = {
    userAgentFallback: "Mozilla/5.0 (Macintosh) Chrome/140.0.0.0 Electron/35.7.5 Safari/537.36",
    setName: (name) => log.push(["setName", name]),
    setPath: (key, value) => log.push(["setPath", key, value]),
    requestSingleInstanceLock: () => (log.push(["lock"]), lock),
    quit: () => log.push(["quit"]),
    on: on(appHandlers),
    emit: emit(appHandlers),
    whenReady: () => Promise.resolve(),
  }
  fake.popups = []
  fake.defaultSession = {
    setPermissionRequestHandler: (fn) => (fake.permission = fn),
    setPermissionCheckHandler: (fn) => (fake.permissionCheck = fn),
    setSpellCheckerEnabled: (enabled) => log.push(["spellChecker", enabled]),
    addWordToSpellCheckerDictionary: (word) => log.push(["addWord", word]),
  }
  fake.powerMonitor = {
    on: on(powerHandlers),
    removeListener: off(powerHandlers),
    emit: emit(powerHandlers),
  }
  fake.electron = {
    app: fake.app,
    BrowserWindow,
    Menu: {
      buildFromTemplate: (template) => ({ template, popup: (opts) => fake.popups.push({ template, opts }) }),
      setApplicationMenu: (m) => (fake.menu = m.template),
    },
    shell: { openExternal: (url) => log.push(["external", url]) },
    session: { defaultSession: fake.defaultSession },
    nativeTheme: { shouldUseDarkColors: dark },
    powerMonitor: fake.powerMonitor,
  }
  fake.loads = () => log.filter((e) => e[0] === "load").map((e) => e[1])
  return fake
}

/** Starts the shell on a fake, the desk answering unless `desk` says otherwise. */
async function shellOn({ lock, dark, argv = ["/A/Electron"], home = freshHome(), desk = () => true, exists = () => false, resourcesPath, retryMs = 3000, resumeCheckDelayMs = 15_000, onFake = () => {}, slow = false } = {}) {
  const fake = fakeElectron({ lock, dark })
  onFake(fake)
  const runs = []
  const ready = startShell(fake.electron, {
    deskUrl: DESK,
    home,
    argv,
    uid: 501,
    fetch: async (url, init) => {
      fake.log.push(["fetch", url, init?.method ?? "GET"])
      if (!desk()) throw new Error("ECONNREFUSED")
      return { ok: true }
    },
    run: async (cmd, a) => (runs.push([cmd, a]), { code: 0 }),
    exists,
    resourcesPath,
    sleep: () => new Promise((resolve) => (slow ? setTimeout(resolve, 5) : setImmediate(resolve))),
    upWaitMs: 20000,
    upStepMs: 500,
    retryMs,
    resumeCheckDelayMs,
  })
  const first = await ready
  return { fake, runs, first, home }
}

await check("userData is set before the lock, and no lock means quit and no window", async () => {
  const { fake, first, home } = await shellOn({ lock: false })
  const at = (name) => fake.log.findIndex((e) => e[0] === name)
  assert.deepEqual(fake.log[at("setName")], ["setName", "Dezzi"])
  assert.deepEqual(fake.log[at("setPath")], ["setPath", "userData", app.electronProfileDir(home)])
  assert.ok(at("setPath") < at("lock"), "the lock was taken before userData was set")
  assert.ok(at("quit") > at("lock"))
  assert.equal(first, null)
  assert.equal(fake.windows.length, 0)
  assert.equal(fake.menu, null)
})

await check("the first window draws its strip in the title bar and loads the desk", async () => {
  const { fake, first } = await shellOn()
  assert.equal(fake.windows.length, 1)
  const o = first.opts
  assert.equal(o.titleBarStyle, "hidden")
  assert.deepEqual(o.titleBarOverlay, { height: 38 })
  assert.deepEqual(o.trafficLightPosition, { x: 13, y: 12 })
  assert.deepEqual([o.width, o.height, o.minWidth, o.minHeight], [1280, 860, 480, 320])
  assert.equal(o.backgroundColor, "#1a1a1a")
  assert.deepEqual(o.webPreferences, { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true })
  assert.deepEqual(fake.loads(), [`${DESK}/`])
  assert.ok(fake.app.userAgentFallback.endsWith(` ${UA_TOKEN}`))
  assert.match(fake.app.userAgentFallback, /^Mozilla\/5\.0/, "the user agent lost Electron's own")
  const { DESK_LIGHT } = await import("../shell-page.mjs")
  assert.equal((await shellOn({ dark: false })).first.opts.backgroundColor, DESK_LIGHT.ground)
  // A stored Mac-app theme overrides nativeTheme so reopening Dezzi in dark mode on a light Mac never flashes light.
  const { writeDeskTheme } = await import("../../../runtime/appearance.mjs")
  const { mergeEntries } = await import("../../../runtime/app-storage.mjs")
  const prevHome = process.env.HOME
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-electron-theme-"))
  process.env.HOME = tmpHome
  try {
    assert.equal(writeDeskTheme("dark"), true)
    assert.equal((await shellOn({ dark: false, home: tmpHome })).first.opts.backgroundColor, "#1a1a1a")
    assert.equal(writeDeskTheme("light"), true)
    assert.equal((await shellOn({ dark: true, home: tmpHome })).first.opts.backgroundColor, DESK_LIGHT.ground)
  } finally {
    mergeEntries([{ key: "dezzi.appearance", value: null, deleted: true, updatedAt: Date.now() + 1000 }])
    process.env.HOME = prevHome
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
})

await check("startShell sets the Dock icon and About panel options, preferring the padded bundled PNG", async () => {
  const dockIcons = []
  let about = null
  await shellOn({
    resourcesPath: "/App/Contents/Resources",
    exists: (p) => String(p).endsWith("dezzi-icon.png") || String(p).endsWith("icon-512.png"),
    onFake: (f) => {
      f.app.dock = { setIcon: (p) => dockIcons.push(p) }
      f.app.setAboutPanelOptions = (opts) => (about = opts)
    },
  })
  assert.equal(dockIcons.length, 1)
  assert.equal(dockIcons[0], path.join("/App/Contents/Resources", "dezzi-icon.png"))
  assert.equal(about.applicationName, "Dezzi")
  assert.match(about.applicationVersion, /^\d+\.\d+\.\d+/)
  assert.equal(about.iconPath, dockIcons[0])
})

await check("--window=<desk url> on the command line opens there; any other URL opens the desk", async () => {
  assert.deepEqual((await shellOn({ argv: ["/A/Electron", `--window=${DESK}/?window=w7`] })).fake.loads(), [`${DESK}/?window=w7`])
  assert.deepEqual((await shellOn({ argv: ["/A/Electron", "--window=https://example.com/"] })).fake.loads(), [`${DESK}/`])
  assert.deepEqual((await shellOn({ argv: ["/A/Electron", "--window=http://localhost:4100/"] })).fake.loads(), [`${DESK}/`])
})

await check("a second instance with a desk URL opens it; with another URL or none, the last window comes forward", async () => {
  const { fake, first } = await shellOn()
  fake.app.emit("second-instance", {}, ["/A/Electron", `--window=http://127.0.0.1:3454/?window=w2`], "/")
  assert.equal(fake.windows.length, 2)
  assert.equal(fake.loads().at(-1), "http://127.0.0.1:3454/?window=w2")
  first.focus()
  fake.log.length = 0
  fake.app.emit("second-instance", {}, ["/A/Electron", "--window=file:///etc/passwd"], "/")
  fake.app.emit("second-instance", {}, ["/A/Electron", "--window=http://localhost:9999/"], "/")
  fake.app.emit("second-instance", {}, ["/A/Electron"], "/")
  assert.equal(fake.windows.length, 2, "a URL from outside opened a window")
  assert.deepEqual(fake.log.filter((e) => e[0] === "focus").map((e) => e[1]), [first, first, first])
  // With every window closed, a second instance opens the first window again.
  for (const w of fake.windows.slice()) w.close()
  fake.app.emit("second-instance", {}, ["/A/Electron"], "/")
  assert.equal(fake.windows.length, 1)
  assert.equal(fake.loads().at(-1), `${DESK}/`)
})

await check("window.open: a desk URL opens with the title bar, another web page opens outside, the rest is denied", async () => {
  const { fake, first } = await shellOn()
  const open = (url, features = "") => first.webContents.openHandler({ url, features })
  const desk = open(`${DESK}/?window=w3`, "popup,left=10,top=20,width=900,height=600")
  assert.equal(desk.action, "allow")
  assert.equal(desk.overrideBrowserWindowOptions.titleBarStyle, "hidden")
  assert.deepEqual(desk.overrideBrowserWindowOptions.titleBarOverlay, { height: 38 })
  // These options win over the page's features, so they name no place or size.
  for (const key of ["x", "y", "width", "height"]) assert.equal(desk.overrideBrowserWindowOptions[key], undefined, `${key} would override the page`)
  assert.deepEqual(open("https://example.com/docs"), { action: "deny" })
  assert.deepEqual(open("http://localhost:4100/"), { action: "deny" })
  assert.deepEqual(open("codex://threads/thr_1"), { action: "deny" })
  assert.deepEqual(open("claude://resume?session=s1&cwd=%2Frepo"), { action: "deny" })
  assert.deepEqual(open("file:///etc/passwd"), { action: "deny" })
  assert.deepEqual(open("javascript:alert(1)"), { action: "deny" })
  assert.deepEqual(open("smb://server/share"), { action: "deny" })
  assert.deepEqual(fake.log.filter((e) => e[0] === "external").map((e) => e[1]), [
    "https://example.com/docs",
    "http://localhost:4100/",
    "codex://threads/thr_1",
    "claude://resume?session=s1&cwd=%2Frepo",
  ])
  // A window window.open makes gets the same handler.
  const child = new fake.electron.BrowserWindow({})
  first.webContents.emit("did-create-window", child)
  assert.deepEqual(child.webContents.openHandler({ url: "file:///x", features: "" }), { action: "deny" })
  // A top-frame navigation away from the desk goes to the browser instead.
  let prevented = 0
  first.webContents.emit("will-navigate", { preventDefault: () => (prevented += 1) }, "https://accounts.example.com/")
  first.webContents.emit("will-navigate", { preventDefault: () => (prevented += 1) }, `${DESK}/?window=main`)
  assert.equal(prevented, 1)
  assert.equal(fake.log.filter((e) => e[0] === "external").at(-1)[1], "https://accounts.example.com/")
})

await check("permissions are granted to loopback pages only", async () => {
  const { fake } = await shellOn()
  const ask = (permission, requestingUrl) => {
    let answer
    fake.permission(null, permission, (granted) => (answer = granted), { requestingUrl })
    return answer
  }
  for (const permission of ["clipboard-read", "clipboard-sanitized-write", "fullscreen", "pointerLock"]) {
    assert.equal(ask(permission, "http://localhost:4100/"), true, permission)
    assert.equal(ask(permission, "https://127.0.0.1:3454/"), true, permission)
  }
  for (const permission of ["media", "geolocation", "notifications", "hid", "serial", "midi"]) assert.equal(ask(permission, "http://localhost:4100/"), false, permission)
  assert.equal(ask("clipboard-read", "file://localhost/x"), false)
  assert.equal(ask("clipboard-read", "https://example.com/"), false)
  assert.equal(ask("clipboard-read", "http://localhost.example.com/"), false)
  assert.equal(ask("clipboard-read", ""), false)
})

await check("permission checks are answered yes for loopback origins only", async () => {
  const { fake } = await shellOn()
  assert.equal(typeof fake.permissionCheck, "function", "no check handler: Electron answers every check with yes")
  assert.equal(fake.permissionCheck(null, "clipboard-read", "http://localhost:4100"), true)
  assert.equal(fake.permissionCheck(null, "fullscreen", "http://127.0.0.1:3454"), true)
  assert.equal(fake.permissionCheck(null, "media", "http://localhost:4100"), false, "the camera on loopback")
  assert.equal(fake.permissionCheck(null, "notifications", "http://localhost:4100"), false)
  assert.equal(fake.permissionCheck(null, "clipboard-read", "file://localhost/x"), false)
  assert.equal(fake.permissionCheck(null, "clipboard-read", "https://example.com"), false)
  assert.equal(fake.permissionCheck(null, "clipboard-read", undefined), false)
})

await check("a desk that is down at launch: the window shows at once, the desk is kickstarted once, and the window loads when it answers", async () => {
  let asks = 0
  const shown = []
  let fakeRef = null
  const { fake, runs } = await shellOn({
    desk: () => {
      shown.push(fakeRef ? fakeRef.windows.length : -1)
      return ++asks > 4
    },
    exists: (file) => file.endsWith(".plist"),
    onFake: (f) => (fakeRef = f),
  })
  assert.deepEqual(runs, [["/bin/launchctl", ["kickstart", `gui/501/${process.env.DEZZI_DESK_LABEL || "dev.dezzi.desk"}`]]])
  assert.ok(shown.length > 1 && shown.every((n) => n === 1), `windows open while the desk was asked: ${shown.join(",")}`)
  assert.deepEqual(fake.loads(), [`${DESK}/`], "the window loaded something before the desk answered")
  // No LaunchAgent plist: nothing to kickstart.
  let later = 0
  const none = await shellOn({ desk: () => ++later > 2, exists: () => false })
  assert.deepEqual(none.runs, [])
})

await check("a desk that stays down shows the desk's offline page, and the window loads the desk once it answers", async () => {
  let up = false
  const { fake, first } = await shellOn({ desk: () => up, exists: () => true, retryMs: 10 })
  assert.equal(fake.log.filter((e) => e[0] === "fetch").length, 41, "it did not ask every 500 ms for 20 s")
  assert.equal(fake.windows.length, 1)
  assert.equal(fake.loads().length, 1)
  const offline = fake.loads().at(-1)
  assert.match(offline, /^data:text\/html/)
  const { offlinePage } = await import("../shell-page.mjs")
  assert.equal(decodeURIComponent(offline.slice(offline.indexOf(",") + 1)), offlinePage({ repoRoot: path.resolve(MAC, "..", "..") }))
  // A subframe failing, or the page aborting a load, leaves the window alone.
  first.webContents.emit("did-fail-load", {}, -102, "", "http://localhost:4100/", false)
  first.webContents.emit("did-fail-load", {}, -3, "", `${DESK}/`, true)
  assert.equal(fake.loads().length, 1)
  up = true
  await sleep(60)
  assert.equal(fake.loads().at(-1), `${DESK}/`)
  // The desk going away later: the main frame's failure shows the offline page again.
  up = false
  first.webContents.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", `${DESK}/`, true)
  assert.match(fake.loads().at(-1), /^data:text\/html/)
  up = true
  await sleep(60)
  assert.equal(fake.loads().at(-1), `${DESK}/`)
})

await check("the offline retry skips a closed window, asks once at a time, and Try again asks at once", async () => {
  let up = false
  let asks = 0
  let hold = null
  // The 3 s tick is far off here, so only Try again can ask.
  const { fake, first } = await shellOn({ desk: () => (asks++, up), exists: () => false, retryMs: 60000 })
  assert.match(fake.loads().at(-1), /^data:/)
  // Try again: the offline page's reload is a navigation; it is held and the desk is asked now.
  let prevented = 0
  const before = asks
  const view = fake.menu.find((top) => top.label === "View").submenu
  const reloadTab = view.find((item) => item.label === "Reload This Tab")
  reloadTab.click(reloadTab, first)
  assert.equal(asks, before + 1, "⌘R on the offline page did not ask the desk")
  await sleep(1)
  const beforeTry = asks
  up = true
  first.webContents.emit("will-navigate", { preventDefault: () => (prevented += 1) }, fake.loads().at(-1))
  assert.equal(prevented, 1)
  assert.equal(asks, beforeTry + 1, "Try again did not ask the desk")
  await sleep(1)
  assert.equal(fake.loads().at(-1), `${DESK}/`, "Try again did not load the desk once it answered")
  // Back on the desk, a navigation is an ordinary one again.
  first.webContents.emit("will-navigate", { preventDefault: () => (prevented += 1) }, `${DESK}/?window=main`)
  assert.equal(prevented, 1)
  // A window closed while an ask is out: the answer finds it destroyed, loads nothing, and the timer stops.
  const closing = fakeElectron()
  let answer = null
  let launchAsks = 0
  const closingFirst = await startShell(closing.electron, {
    deskUrl: DESK, home: freshHome(), argv: ["/A/Electron"], exists: () => false, sleep: async () => {}, upWaitMs: 0, retryMs: 2,
    fetch: async () => {
      if (++launchAsks === 1) throw new Error("down")
      await new Promise((resolve) => (answer = resolve))
      return { ok: true }
    },
  })
  await sleep(20)
  assert.equal(typeof answer, "function", "the tick did not ask")
  const loads = closing.loads().length
  closingFirst.destroyed = true
  closingFirst.webContents.loadURL = () => {
    throw new Error("loadURL on a destroyed window")
  }
  answer()
  await sleep(20)
  assert.equal(closing.loads().length, loads)
  assert.equal(launchAsks, 2, "the timer kept asking for a closed window")
  // One ask at a time: a slow desk is not asked again while it is being asked.
  const slow = fakeElectron()
  let calls = 0
  await startShell(slow.electron, {
    deskUrl: DESK, home: freshHome(), argv: ["/A/Electron"], exists: () => false, sleep: async () => {}, upWaitMs: 0, retryMs: 2,
    fetch: async () => {
      calls += 1
      if (calls > 1) await new Promise((resolve) => (hold = resolve))
      throw new Error("down")
    },
  })
  await sleep(40)
  assert.equal(calls, 2, `asked ${calls} times while one ask was out`)
  hold()
})

await check("while the desk is asked for at launch, a second instance and activate still work", async () => {
  let release = false
  const fake0 = { ref: null }
  const pending = shellOn({ desk: () => release, exists: () => false, onFake: (f) => (fake0.ref = f), slow: true })
  await sleep(20)
  const fake = fake0.ref
  assert.equal(fake.windows.length, 1, "the first window did not show at once")
  fake.app.emit("second-instance", {}, ["/A/Electron", `--window=${DESK}/?window=w9`], "/")
  assert.equal(fake.windows.length, 2)
  assert.equal(fake.loads().at(-1), `${DESK}/?window=w9`)
  fake.app.emit("activate")
  assert.equal(fake.windows.length, 2, "activate opened a window over open ones")
  release = true
  const { first } = await pending
  assert.equal(first.webContents.getURL(), `${DESK}/`)
})

await check("the menu has New Window and Close Window, and no item takes ⌘W, ⌘T or ⌘1–⌘9", async () => {
  const { fake } = await shellOn()
  const items = fake.menu.flatMap((top) => top.submenu)
  const keys = items.map((item) => item.accelerator ?? ROLE_ACCELERATORS[item.role] ?? null).filter(Boolean)
  for (const key of keys) assert.doesNotMatch(key, /^(Cmd|Command|CmdOrCtrl|CommandOrControl)\+([WT1-9])$/i, `${key} belongs to the page`)
  const close = items.find((item) => item.role === "close")
  assert.equal(close.accelerator, "Shift+CmdOrCtrl+W")
  assert.equal(close.label, "Close Window")
  const view = fake.menu.find((top) => top.label === "View").submenu
  const reloadTab = view.find((item) => item.label === "Reload This Tab")
  assert.equal(reloadTab.accelerator, "CmdOrCtrl+R")
  const reloadWin = view.find((item) => item.role === "reload")
  assert.equal(reloadWin.label, "Reload Window")
  assert.equal(reloadWin.accelerator, "Shift+CmdOrCtrl+R")
  reloadTab.click(reloadTab, fake.windows[0])
  assert.ok(fake.log.some(([kind, code]) => kind === "exec" && code.includes('getElementById("reload")')), "⌘R did not click #reload on the active window")
  const edit = fake.menu.find((top) => top.label === "Edit").submenu
  const findOpen = edit.find((item) => item.label === "Find…")
  const findNext = edit.find((item) => item.label === "Find Next")
  const findPrev = edit.find((item) => item.label === "Find Previous")
  const findUse = edit.find((item) => item.label === "Use Selection for Find")
  assert.equal(findOpen?.accelerator, "CmdOrCtrl+F")
  assert.equal(findNext?.accelerator, "CmdOrCtrl+G")
  assert.equal(findPrev?.accelerator, "Shift+CmdOrCtrl+G")
  assert.equal(findUse?.accelerator, "CmdOrCtrl+E")
  findOpen.click(findOpen, fake.windows[0])
  findNext.click(findNext, fake.windows[0])
  findPrev.click(findPrev, fake.windows[0])
  findUse.click(findUse, fake.windows[0])
  for (const action of ["open", "next", "prev", "use-selection"]) {
    assert.ok(
      fake.log.some(([kind, code]) => kind === "exec" && code === `window.__dezziFind?.("${action}")`),
      `Edit menu Find (${action}) did not invoke window.__dezziFind`
    )
  }
  const file = fake.menu.find((top) => top.label === "File").submenu
  const newWindow = file.find((item) => item.label === "New Window")
  assert.equal(newWindow.accelerator, "CmdOrCtrl+N")
  newWindow.click()
  assert.equal(fake.windows.length, 2)
  assert.equal(fake.loads().at(-1), `${DESK}/`, "New Window does not open the start URL, where the page gives it an id")
  for (const role of ["about", "hide", "hideOthers", "unhide", "quit", "undo", "redo", "cut", "copy", "paste", "selectAll", "reload", "toggleDevTools", "zoomIn", "togglefullscreen", "minimize", "zoom", "front"]) {
    assert.ok(items.some((item) => item.role === role), `no ${role} item`)
  }
})

await check("closing the last window quits, and activate with no window opens the first one", async () => {
  const { fake, first } = await shellOn()
  first.close()
  assert.ok(fake.log.some((e) => e[0] === "quit"))
  fake.app.emit("activate")
  assert.equal(fake.windows.length, 1)
  assert.equal(fake.loads().at(-1), `${DESK}/`)
  fake.app.emit("activate")
  assert.equal(fake.windows.length, 1, "activate opened a second window over an open one")
})

await check("bounds are kept per window id, and a window.open that names a position keeps it", async () => {
  const home = freshHome()
  const one = await shellOn({ home, argv: ["/A/Electron", `--window=${DESK}/?window=w5`] })
  one.first.bounds = { x: 100, y: 120, width: 900, height: 700 }
  one.first.close()
  const saved = JSON.parse(fs.readFileSync(path.join(app.electronProfileDir(home), "window-bounds.json"), "utf8"))
  assert.deepEqual(saved.w5, { x: 100, y: 120, width: 900, height: 700 })

  const again = await shellOn({ home, argv: ["/A/Electron", `--window=${DESK}/?window=w5`] })
  assert.deepEqual([again.first.opts.x, again.first.opts.y, again.first.opts.width, again.first.opts.height], [100, 120, 900, 700])
  const main = await shellOn({ home })
  assert.deepEqual([main.first.opts.x, main.first.opts.width], [undefined, 1280], "main took another window's bounds")
  // window.open from the main window: a named position wins, none takes the saved bounds.
  const created = (options) => {
    const child = new main.fake.electron.BrowserWindow({ width: 800, height: 600, ...options })
    main.first.webContents.emit("did-create-window", child, { url: `${DESK}/?window=w5`, options: { width: 800, height: 600, ...options } })
    return child
  }
  const named = created({ x: 10, y: 20, width: 500, height: 400 })
  assert.deepEqual(named.bounds, { x: 10, y: 20, width: 500, height: 400 })
  named.bounds = { x: 100, y: 120, width: 900, height: 700 }
  named.close()
  const plain = created({})
  assert.deepEqual(plain.bounds, { x: 100, y: 120, width: 900, height: 700 })
})

await check("a window keeps the id it was opened with before its first load and on the offline page", async () => {
  const home = freshHome()
  const file = () => JSON.parse(fs.readFileSync(path.join(app.electronProfileDir(home), "window-bounds.json"), "utf8"))
  // Desk down at launch: a --window=w5 window shows the offline page, then closes.
  const down = await shellOn({ home, desk: () => false, exists: () => false, argv: ["/A/Electron", `--window=${DESK}/?window=w5`] })
  assert.match(down.first.webContents.getURL(), /^data:/)
  down.first.bounds = { x: 1, y: 2, width: 600, height: 500 }
  down.first.close()
  assert.deepEqual(Object.keys(file()), ["w5"], "an offline window wrote main's bounds")
  // A window closed before any load keeps its id too.
  const fake = fakeElectron()
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const pending = startShell(fake.electron, { deskUrl: DESK, home, argv: ["/A/Electron", `--window=${DESK}/?window=w6`], fetch: async () => (await gate, { ok: true }), exists: () => false, sleep: async () => {} })
  await sleep(10)
  assert.equal(fake.windows[0].webContents.getURL(), "")
  fake.windows[0].bounds = { x: 3, y: 4, width: 700, height: 600 }
  fake.windows[0].close()
  release()
  await pending
  assert.deepEqual(file().w6, { x: 3, y: 4, width: 700, height: 600 })
  assert.equal(file().main, undefined)
  // The page naming a new id in place (New Window on "/") moves the window to it.
  const shell = await shellOn({ home })
  shell.first.webContents.emit("did-navigate-in-page", {}, `${DESK}/?window=wnew`, true)
  shell.first.bounds = { x: 5, y: 6, width: 800, height: 700 }
  shell.first.close()
  assert.deepEqual(file().wnew, { x: 5, y: 6, width: 800, height: 700 })
  assert.equal(file().main, undefined)
})

console.log("installer")

// A desk label and port of the suite's own: --status asks launchctl and the
// desk, and must not ask the installed app's.
const installEnv = (home, extra = {}) => ({
  ...process.env,
  HOME: home,
  DEZZI_DESK_LABEL: "dev.dezzi.electron-cases",
  DEZZI_DESK_PORT: "39123",
  ...extra,
})

await check("install.mjs --dry-run prints the Electron plan and changes nothing", () => {
  const home = freshHome()
  const out = execFileSync(process.execPath, [path.join(MAC, "install.mjs"), "--dry-run"], { encoding: "utf8", env: installEnv(home) })
  assert.match(out, /\[1\/6\] Preflight/)
  assert.match(out, /\[2\/6\] Electron 35\.7\.5/)
  const zip = app.ELECTRON.zips[process.arch]
  if (zip) {
    assert.ok(out.includes(`https://github.com/electron/electron/releases/download/v35.7.5/${zip.name}`), out)
    assert.ok(out.includes(zip.sha256), out)
  }
  assert.match(out, /santactl fileinfo/)
  assert.match(out, /\[4\/6\] LaunchAgent dev\.dezzi\.electron-cases/)
  assert.ok(out.includes(`/usr/bin/open "${path.join(home, "Applications", "Dezzi.app")}"`), out)
  assert.match(out, /Dry run: nothing was written/)
  assert.deepEqual(fs.readdirSync(home, { recursive: true }), [], "the dry run wrote something")
})

await check("install.mjs --dry-run targets a writable system Applications directory when configured", () => {
  const home = freshHome()
  const sysApps = path.join(home, "SysApplications")
  fs.mkdirSync(sysApps, { recursive: true })
  const out = execFileSync(process.execPath, [path.join(MAC, "install.mjs"), "--dry-run"], {
    encoding: "utf8",
    env: installEnv(home, { DEZZI_APPS_DIR: sysApps }),
  })
  assert.ok(out.includes(`[5/6] Build ${path.join(sysApps, "Dezzi.app")}`), out)
  assert.ok(out.includes(`/usr/bin/open "${path.join(sysApps, "Dezzi.app")}"`), out)
})

await check("a zip that does not match its checksum refuses the install, exits 1, and leaves no file", () => {
  const home = freshHome()
  const zip = path.join(tempHome, `bad-${Date.now()}.zip`)
  fs.writeFileSync(zip, "not electron")
  const done = spawnSync(process.execPath, [path.join(MAC, "install.mjs")], { encoding: "utf8", env: installEnv(home, { DEZZI_ELECTRON_ZIP: zip }) })
  assert.equal(done.status, 1, done.stdout + done.stderr)
  assert.match(done.stdout, /The Electron download does not match its checksum\. Nothing was installed\./)
  assert.doesNotMatch(done.stdout, /LaunchAgent/, "it went on to the LaunchAgent")
  assert.deepEqual(files(home), [])
  assert.equal(fs.existsSync(app.electronStagingDir(home)), false)
})

await check("install.mjs refuses in step 1 when another app is at ~/Applications/Dezzi.app", () => {
  const home = freshHome()
  const theirs = path.join(home, "Applications", "Dezzi.app")
  fs.mkdirSync(path.join(theirs, "Contents"), { recursive: true })
  fs.writeFileSync(path.join(theirs, "Contents", "Info.plist"), STOCK_PLIST)
  const done = spawnSync(process.execPath, [path.join(MAC, "install.mjs")], { encoding: "utf8", env: installEnv(home, { DEZZI_ELECTRON_ZIP: path.join(home, "none.zip") }) })
  assert.equal(done.status, 1, done.stdout + done.stderr)
  assert.ok(done.stdout.includes(`${theirs} is there and this installer did not make it. Move it away, then run the installer again.`), done.stdout)
  assert.doesNotMatch(done.stdout, /\[2\/6\]/, "it went past step 1")
  assert.deepEqual(files(home), ["Applications/Dezzi.app/Contents/Info.plist"])
  assert.equal(fs.readFileSync(path.join(theirs, "Contents", "Info.plist"), "utf8"), STOCK_PLIST)
})

await check("install.mjs rejects retired --chrome and --app-window flags", () => {
  const home = freshHome()
  for (const flag of ["--chrome", "--app-window"]) {
    const done = spawnSync(process.execPath, [path.join(MAC, "install.mjs"), flag, "--dry-run"], { encoding: "utf8", env: installEnv(home) })
    assert.equal(done.status, 2, `${flag} should exit 2`)
    assert.match(done.stderr, /unknown option/)
  }
})

await check("install.mjs --status names the Electron app when installed", () => {
  const home = freshHome()
  const plain = execFileSync(process.execPath, [path.join(MAC, "install.mjs"), "--status"], { encoding: "utf8", env: installEnv(home) })
  assert.match(plain, /App: not installed/)
  const bundle = fakeElectronApp(path.join(home, "Applications"))
  const target = path.join(home, "Applications", "Dezzi.app")
  fs.renameSync(bundle, target)
  fs.writeFileSync(path.join(target, "Contents", "Info.plist"), app.rebrandPlist(STOCK_PLIST))
  const before = files(home).sort()
  const out = execFileSync(process.execPath, [path.join(MAC, "install.mjs"), "--status"], { encoding: "utf8", env: installEnv(home) })
  assert.ok(out.includes(`App: ${target} (Electron 35.7.5)`), out)
  assert.doesNotMatch(out, /App shim:/)
  assert.deepEqual(files(home).sort(), before, "--status changed files")
})

await check("the installer's refusals say why in plain words", () => {
  const source = fs.readFileSync(path.join(MAC, "install.mjs"), "utf8")
  for (const words of [
    "blocks Electron on this Mac: it has no allow rule.",
    "To use the Dezzi Mac app, ask for an allow rule for these files:",
    "macOS stopped Electron when it started. A security tool on this Mac blocks it.",
    "You can still run Dezzi in your browser with: npx dezzi",
  ]) {
    assert.ok(source.includes(words), `install.mjs does not say: ${words}`)
  }
  assert.ok(source.includes("say(`  ${file.sha256}  ${file.path}`)"), "a blocked file is not listed as <sha256>  <path>")
})

console.log("desk page")

await check("the page's script parses after the template literal has eaten its backslashes", async () => {
  const { shellPage } = await import("../shell-page.mjs")
  const html = shellPage({ repoRoot: "/r" })
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  assert.ok(scripts.length >= 1)
  for (const script of scripts) new Function(script)
})

/** The desk page in jsdom, as `userAgent` in a window whose display mode is "browser"; answers the event stream's URL. */
async function pageKind(userAgent) {
  const { JSDOM } = await import("jsdom")
  const { shellPage } = await import("../shell-page.mjs")
  const streams = []
  const dom = new JSDOM(shellPage({ repoRoot: "/r" }), {
    url: "http://localhost:3454/",
    runScripts: "dangerously",
    beforeParse(window) {
      Object.defineProperty(window.navigator, "userAgent", { get: () => userAgent })
      window.fetch = async (url) => ({
        json: async () => (String(url).includes("/api/editors") ? { editors: [] } : { ok: true, startScreen: { ready: true, url: "http://127.0.0.1:3455" } }),
      })
      // Electron reports "browser", as a browser tab does.
      window.matchMedia = (query) => ({ matches: query.includes("browser"), addEventListener() {}, removeEventListener() {} })
      window.focus = () => {}
      window.EventSource = class {
        constructor(url) {
          streams.push(url)
        }
        addEventListener() {}
      }
    },
  })
  try {
    for (let i = 0; i < 50 && !streams.length; i += 1) await sleep(10)
    return streams[0]
  } finally {
    dom.window.close()
  }
}

await check("the Electron window enables spellcheck and pops up spelling suggestions and edit actions on right-click", async () => {
  const { fake, first } = await shellOn()
  assert.ok(
    fake.log.some((entry) => entry[0] === "spellChecker" && entry[1] === true),
    "defaultSession.setSpellCheckerEnabled(true) was not called"
  )

  // Right-click on a misspelled word inside an editable field shows suggestions + Add to Dictionary + Edit roles.
  first.webContents.emit("context-menu", {}, {
    isEditable: true,
    misspelledWord: "speling",
    dictionarySuggestions: ["spelling", "spewing"],
    selectionText: "speling",
    editFlags: { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
  })
  assert.equal(fake.popups.length, 1, "context-menu did not pop up a menu for an editable field")
  const items = fake.popups[0].template
  const spelling = items.find((i) => i.label === "spelling")
  assert.ok(spelling, "spelling suggestion missing from context menu")
  spelling.click()
  assert.ok(
    fake.log.some((entry) => entry[0] === "replaceMisspelling" && entry[1] === "spelling"),
    "clicking suggestion did not call replaceMisspelling"
  )
  const addWord = items.find((i) => i.label === "Add to Dictionary")
  assert.ok(addWord, "Add to Dictionary missing from context menu")
  addWord.click()
  assert.ok(
    fake.log.some((entry) => entry[0] === "addWord" && entry[1] === "speling"),
    "Add to Dictionary did not call addWordToSpellCheckerDictionary"
  )
  for (const role of ["undo", "redo", "cut", "copy", "paste", "selectAll"]) {
    assert.ok(items.some((i) => i.role === role), `editable context menu missing role ${role}`)
  }

  // Non-editable canvas with no selection pops up nothing (never fights Dezzi's custom context menu).
  first.webContents.emit("context-menu", {}, {
    isEditable: false,
    misspelledWord: "",
    dictionarySuggestions: [],
    selectionText: "",
    editFlags: {},
  })
  assert.equal(fake.popups.length, 1, "non-editable empty area should not open a native menu")

  // Non-editable selected text pops up Copy.
  first.webContents.emit("context-menu", {}, {
    isEditable: false,
    misspelledWord: "",
    dictionarySuggestions: [],
    selectionText: "copied text",
    editFlags: { canCopy: true },
  })
  assert.equal(fake.popups.length, 2, "selected text should open a Copy menu")
  assert.ok(fake.popups[1].template.some((i) => i.role === "copy"))
})

await check("Dezzi › Check for Updates… opens the Auto-Update Inspector and triggers a check", async () => {
  const { fake, first } = await shellOn()
  const dezzi = fake.menu.find((top) => top.label === "Dezzi").submenu
  assert.equal(dezzi[0].role, "about")
  assert.equal(dezzi[1].label, "Check for Updates…")
  dezzi[1].click()
  const execs = () => fake.log.filter(([kind, code]) => kind === "exec" && code === "window.__dezziUpdateInspector?.open({ check: true })")
  assert.equal(execs().length, 1, "Check for Updates… did not open the update inspector with { check: true }")

  // When no window is open, Check for Updates… opens a window and waits for did-finish-load before invoking the inspector.
  first.close()
  assert.equal(fake.windows.length, 0)
  dezzi[1].click()
  assert.equal(fake.windows.length, 1, "Check for Updates… should open a new desk window when none is open")
  assert.equal(execs().length, 1, "must wait for did-finish-load before calling __dezziUpdateInspector.open")
  fake.windows[0].webContents.emit("did-finish-load")
  assert.equal(execs().length, 2, "must invoke __dezziUpdateInspector.open once did-finish-load fires")
  fake.windows[0].webContents.emit("did-finish-load")
  assert.equal(execs().length, 2, "did-finish-load handler must run only once")
})

await check("powerMonitor resume triggers a delayed POST /api/update/check and cleans up on will-quit", async () => {
  const { fake } = await shellOn({ resumeCheckDelayMs: 20 })
  const checks = () => fake.log.filter(([kind, url, method]) => kind === "fetch" && url === `${DESK}/api/update/check` && method === "POST")
  assert.equal(checks().length, 0)
  fake.powerMonitor.emit("resume")
  assert.equal(checks().length, 0, "should wait for resumeCheckDelayMs")
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(checks().length, 1, "resume should trigger POST /api/update/check")

  // will-quit cancels any pending resume timer and removes the listener.
  fake.powerMonitor.emit("resume")
  fake.app.emit("will-quit")
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(checks().length, 1, "will-quit must cancel pending resume check")
  fake.powerMonitor.emit("resume")
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(checks().length, 1, "will-quit must remove resume listener")
})

await check("the Electron window's user agent makes the page an app window; a browser tab stays a tab", async () => {
  const chrome = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36"
  assert.equal(await pageKind(`${chrome} Electron/35.7.5 ${UA_TOKEN}`), "/api/events?client=app")
  assert.equal(await pageKind(chrome), "/api/events?client=tab")
})

process.env.HOME = realHome
fs.rmSync(tempHome, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
