/**
 * Mac release packaging: Dezzi-for-Mac.zip, Dezzi-for-Mac.dmg (on macOS),
 * latest-mac.json manifest, source stamp, and Install Dezzi.command checks.
 *
 * Usage: node test/mac-package-cases.mjs
 */

import { entryFiles, signApp, verifySignedApp } from "../desktop/mac/electron-app.mjs"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PACKAGE_SCRIPT = path.join(ROOT, "desktop", "mac", "package.mjs")
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version
const IS_DARWIN = process.platform === "darwin"

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-mac-pkg-test-"))
process.on("exit", () => fs.rmSync(TEMP, { recursive: true, force: true }))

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

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: "utf8", ...options })
  if (result.error) throw new Error(`${cmd} failed to start: ${result.error.message}`)
  return result
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
}

const releaseDir = path.join(TEMP, "release")
const extractDir = path.join(TEMP, "extracted")
const zipOnlyDir = path.join(TEMP, "zip-only")

const pkgArgs = [PACKAGE_SCRIPT, "--out", releaseDir, IS_DARWIN ? "--dmg" : "--no-dmg", "--manifest"]
const buildResult = run(process.execPath, pkgArgs, { cwd: ROOT })

await check("Developer ID signing seals nested code before the app and verifies the release identity", () => {
  const app = path.join(TEMP, "Dezzi.app")
  const framework = path.join(app, "Contents", "Frameworks", "Electron Framework.framework")
  const library = path.join(framework, "lib.dylib")
  const helper = path.join(path.dirname(framework), "Electron Helper.app")
  fs.mkdirSync(framework, { recursive: true })
  fs.mkdirSync(helper)
  fs.writeFileSync(library, "")
  const calls = []
  const record = (cmd, args) => calls.push(args)
  signApp(app, "Developer ID Application", "jit.plist", record)
  const order = calls.map(args => args.at(-1))
  assert.equal(order.length, 4)
  assert.ok(order.indexOf(library) < order.indexOf(framework))
  assert.equal(order.at(-1), app)
  for (const args of calls) {
    assert.ok(args.includes("--timestamp") && args.includes("runtime"))
    assert.equal(args.includes("jit.plist"), args.at(-1).endsWith(".app"))
  }
  assert.throws(() => verifySignedApp(app, "invalid", record), /team ID/)
  verifySignedApp(app, "ABCDEFGHIJ", record)
  const verify = calls.at(-1)
  assert.deepEqual(verify.slice(0, 3), ["--verify", "--deep", "--strict"])
  assert.match(verify[3], /^-R=.*dev\.dezzi\.app.*anchor apple generic.*ABCDEFGHIJ.*100\.6\.1\.13/)
  assert.match(entryFiles({ shellPath: null })["main.mjs"], /from "\.\/desktop\/mac\/electron-shell.mjs"/)
})

await check("signed packages fail closed without signing credentials", () => {
  for (const flag of ["--sign", "--cloud-sign"]) {
    const result = run(process.execPath, [PACKAGE_SCRIPT, flag, "--out", TEMP], {
      cwd: ROOT, env: { ...process.env, DEZZI_SIGN_IDENTITY: "" },
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /requires DEZZI_SIGN_IDENTITY/)
  }
})

await check("notarization rejects incomplete inputs before producing a manifest", () => {
  const out = path.join(TEMP, "invalid")
  for (const [flags, profile, expected] of [
    [[], "", /exactly one/],
    [["--sign"], "", /requires DEZZI_NOTARY_PROFILE/],
    [["--cloud-sign"], "test", /DEZZI_DMG_IDENTITY/],
    [["--sign", "--no-dmg"], "test", /requires --dmg/],
    [["--sign", "--cloud-sign"], "test", /exactly one/],
  ]) {
    const result = run(process.execPath, [PACKAGE_SCRIPT, "--out", out, "--dmg", "--notarize", ...flags], {
      cwd: ROOT, env: { ...process.env, DEZZI_SIGN_TEAM: "1234567890", DEZZI_SIGN_IDENTITY: "test",
        DEZZI_NOTARY_PROFILE: profile, DEZZI_DMG_IDENTITY: "" },
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, expected)
    assert.ok(!fs.existsSync(path.join(out, "latest-mac.json")))
  }
})

await check("package.mjs builds release assets cleanly", () => {
  assert.equal(buildResult.status, 0, `package.mjs exited with ${buildResult.status}:\n${buildResult.stderr}\n${buildResult.stdout}`)
  assert.ok(fs.existsSync(path.join(releaseDir, "Dezzi-for-Mac.zip")), "Dezzi-for-Mac.zip was not created")
  assert.ok(fs.existsSync(path.join(releaseDir, "latest-mac.json")), "latest-mac.json was not created")
  if (IS_DARWIN) {
    assert.ok(fs.existsSync(path.join(releaseDir, "Dezzi-for-Mac.dmg")), "Dezzi-for-Mac.dmg was not created on macOS")
  } else {
    assert.ok(!fs.existsSync(path.join(releaseDir, "Dezzi-for-Mac.dmg")), "Dezzi-for-Mac.dmg should not be created with --no-dmg")
  }
})

await check("Dezzi-for-Mac.zip unzips cleanly and holds the expected layout", () => {
  fs.mkdirSync(extractDir, { recursive: true })
  const zipPath = path.join(releaseDir, "Dezzi-for-Mac.zip")
  const unzip = run("unzip", ["-q", zipPath, "-d", extractDir])
  assert.equal(unzip.status, 0, `unzip failed: ${unzip.stderr}`)

  const installCmd = path.join(extractDir, "Dezzi", "Install Dezzi.command")
  const readmePath = path.join(extractDir, "Dezzi", "README.txt")
  const stampPath = path.join(extractDir, "Dezzi", "payload", ".dezzi-source.json")
  const bundlePath = path.join(extractDir, "Dezzi", "payload", "dist", "dezzi.js")

  assert.ok(fs.existsSync(installCmd), "Dezzi/Install Dezzi.command missing")
  assert.ok((fs.statSync(installCmd).mode & 0o111) !== 0, "Dezzi/Install Dezzi.command is not executable")

  assert.ok(fs.existsSync(readmePath), "Dezzi/README.txt missing")
  const readme = fs.readFileSync(readmePath, "utf8")
  assert.match(readme, /\/Applications\/Dezzi\.app/, "README.txt should explain /Applications/Dezzi.app")
  assert.match(readme, /Update available/, "README.txt should mention built-in title bar updates")
  assert.match(readme, /Open Anyway/, "README.txt should explain Open Anyway")
  assert.match(readme, /bash /, "README.txt should explain bash install without quarantine prompt")
  assert.match(readme, /Uninstall/, "README.txt should explain uninstall")

  assert.ok(fs.existsSync(stampPath), "Dezzi/payload/.dezzi-source.json missing")
  const stamp = JSON.parse(fs.readFileSync(stampPath, "utf8"))
  assert.match(stamp.commit, /^[0-9a-f]{40}$/, "source stamp commit must be 40-char hex")
  assert.ok(!Number.isNaN(Date.parse(stamp.date)), "source stamp date must be a valid ISO timestamp")
  assert.equal(stamp.version, PKG_VERSION, "source stamp version must match package.json")

  assert.ok(fs.existsSync(bundlePath), "Dezzi/payload/dist/dezzi.js missing")
  assert.ok(fs.statSync(bundlePath).size > 10_000, "Dezzi/payload/dist/dezzi.js looks empty")

  assert.ok(!fs.existsSync(path.join(extractDir, "Dezzi", "payload", "test")), "payload must exclude test/")
  assert.ok(!fs.existsSync(path.join(extractDir, "Dezzi", "payload", "node_modules")), "payload must exclude node_modules/")
})

if (IS_DARWIN) {
  await check("Dezzi-for-Mac.dmg is a valid UDZO disk image on macOS", () => {
    const dmgPath = path.join(releaseDir, "Dezzi-for-Mac.dmg")
    const size = fs.statSync(dmgPath).size
    assert.ok(size > 100 * 1024, `Dezzi-for-Mac.dmg too small (${size} bytes)`)
    const verify = run("/usr/bin/hdiutil", ["verify", dmgPath])
    assert.equal(verify.status, 0, `hdiutil verify failed:\n${verify.stderr}\n${verify.stdout}`)
  })
}

await check("latest-mac.json matches schema and actual file sizes and SHA-256 hashes byte-for-byte", () => {
  const manifestPath = path.join(releaseDir, "latest-mac.json")
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"))

  assert.equal(manifest.product, "Dezzi")
  assert.equal(manifest.version, PKG_VERSION)
  assert.match(manifest.commit, /^[0-9a-f]{40}$/)
  assert.equal(manifest.shortCommit, manifest.commit.slice(0, 7))
  assert.ok(!Number.isNaN(Date.parse(manifest.date)), "manifest.date must be a valid timestamp")
  assert.ok(!Number.isNaN(Date.parse(manifest.builtAt)), "manifest.builtAt must be a valid timestamp")
  assert.equal(manifest.repository, "https://github.com/phil8-li/dezzi")

  const zipPath = path.join(releaseDir, "Dezzi-for-Mac.zip")
  assert.equal(manifest.assets.zip.name, "Dezzi-for-Mac.zip")
  assert.equal(manifest.assets.zip.size, fs.statSync(zipPath).size)
  assert.equal(manifest.assets.zip.sha256, sha256File(zipPath))

  if (IS_DARWIN) {
    const dmgPath = path.join(releaseDir, "Dezzi-for-Mac.dmg")
    assert.equal(manifest.assets.dmg.name, "Dezzi-for-Mac.dmg")
    assert.equal(manifest.assets.dmg.size, fs.statSync(dmgPath).size)
    assert.equal(manifest.assets.dmg.sha256, sha256File(dmgPath))
  } else {
    assert.equal(manifest.assets.dmg, undefined)
  }
})

await check("Install Dezzi.command passes bash -n and installs the Electron Mac app with no Chrome fallback", () => {
  const installCmd = path.join(extractDir, "Dezzi", "Install Dezzi.command")
  const syntax = run("bash", ["-n", installCmd])
  assert.equal(syntax.status, 0, `bash -n failed:\n${syntax.stderr}`)

  const body = fs.readFileSync(installCmd, "utf8")
  assert.match(body, /run_install_mjs "\$@"/, "should invoke desktop/mac/install.mjs directly")
  assert.match(body, /--dry-run\) DRY=1/, "should support --dry-run")
  assert.doesNotMatch(body, /--chrome|Chrome app window|CHROME_APP/, "should contain no retired Chrome app fallback")
})

await check("default package.mjs --out <dir> stays backwards-compatible (zip only)", () => {
  const result = run(process.execPath, [PACKAGE_SCRIPT, "--out", zipOnlyDir], { cwd: ROOT })
  assert.equal(result.status, 0, `default package.mjs failed:\n${result.stderr}\n${result.stdout}`)
  assert.ok(fs.existsSync(path.join(zipOnlyDir, "Dezzi-for-Mac.zip")), "Dezzi-for-Mac.zip should exist")
  assert.ok(!fs.existsSync(path.join(zipOnlyDir, "Dezzi-for-Mac.dmg")), "Dezzi-for-Mac.dmg should not be built without --dmg")
  assert.ok(!fs.existsSync(path.join(zipOnlyDir, "latest-mac.json")), "latest-mac.json should not be written without --manifest/--dmg")
})

fs.rmSync(TEMP, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
