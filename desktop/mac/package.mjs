#!/usr/bin/env node

/**
 * Builds the downloadable Mac package: Dezzi-for-Mac.zip, and optionally
 * Dezzi-for-Mac.dmg plus the latest-mac.json release manifest.
 *
 *   node desktop/mac/package.mjs [--out <dir>] [--dmg | --no-dmg] [--manifest] [--all] [--fresh-deps] [--node-zip]
 *
 *   --notarize     notarize and staple both apps and the signed disk image
 *   --cloud-sign   export with Xcode using cloud-managed Developer ID
 *   --sign         embed Developer ID apps for Apple silicon and Intel
 *   --out <dir>    where outputs go (default: dist/)
 *   --dmg          also build Dezzi-for-Mac.dmg via /usr/bin/hdiutil (macOS) and latest-mac.json
 *   --no-dmg       skip Dezzi-for-Mac.dmg even when --dmg or --all is passed
 *   --manifest     write latest-mac.json with versions, commit, sizes and SHA-256 hashes
 *   --all          build zip, dmg (unless --no-dmg) and latest-mac.json
 *   --fresh-deps   build dist/ against a clean `npm ci` instead of this
 *                  checkout's node_modules (used automatically when it has none)
 *   --node-zip     write the zip with the built-in writer even if `zip` exists
 *
 * The package holds `Install Dezzi.command`, `README.txt` and `payload/`: the
 * files the desk server, the launcher and the build read at run time, plus a
 * prebuilt dist/. No node_modules — the installer runs `npm ci --omit=dev` on
 * the user's Mac, because the Mac app is Homebrew node running this package
 * from disk, not a compiled binary.
 *
 * A .command double-clicked from a browser download carries the quarantine
 * flag, and macOS 15+ refuses it ("Apple could not verify … is free of
 * malware") until the user finds Open Anyway in System Settings; right-click >
 * Open no longer bypasses that. Running it with `bash` skips the check, so
 * README.txt leads with that. The landing page installs from a git clone
 * instead, which sets no quarantine flag (and no `curl | bash`, which managed
 * Macs warn about).
 *
 * The uninstaller is not in the zip's top folder for the same reason: a
 * double-clicked copy from the download hits that dialog too. It ships as
 * payload/uninstall.command, and the installer writes it out with `cat` as a
 * new file, which carries no quarantine flag, to
 * ~/Library/Application Support/Dezzi/Uninstall Dezzi.command.
 *
 * dist/ is built in a temporary copy, never in this checkout's own dist/,
 * which a running editor may be serving.
 */

import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"

import { SOURCE_STAMP, copyPayload } from "../../runtime/payload.mjs"
import { DEFAULT_DESK_PORT } from "../../runtime/mac-desk.mjs"
import { ELECTRON, buildApp, crc32, fetchElectron, signApp, verifySignedApp } from "./electron-app.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..", "..")
const PRODUCT = "Dezzi"
const ZIP_NAME = "Dezzi-for-Mac.zip"
const DMG_NAME = "Dezzi-for-Mac.dmg"
const MANIFEST_NAME = "latest-mac.json"
const HDIUTIL = "/usr/bin/hdiutil"
const SOURCE_URL = "https://github.com/phil8-li/dezzi"

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const signed = flag("--sign") || flag("--cloud-sign")
const outIndex = argv.indexOf("--out")
if (outIndex !== -1 && !argv[outIndex + 1]) fail("--out needs a directory")
const OUT_DIR = outIndex === -1 ? path.join(REPO_ROOT, "dist") : path.resolve(argv[outIndex + 1])
const WANT_DMG = (flag("--dmg") || flag("--all")) && !flag("--no-dmg")
const WANT_MANIFEST = flag("--manifest") || flag("--dmg") || flag("--all")

if (signed && (!process.env.DEZZI_SIGN_IDENTITY || !/^[A-Z0-9]{10}$/.test(process.env.DEZZI_SIGN_TEAM ?? ""))) {
  fail("--sign or --cloud-sign requires DEZZI_SIGN_IDENTITY and DEZZI_SIGN_TEAM")
}

const notarize = flag("--notarize")
const profile = process.env.DEZZI_NOTARY_PROFILE?.trim()
const dmgIdentity = flag("--cloud-sign") ? process.env.DEZZI_DMG_IDENTITY : process.env.DEZZI_SIGN_IDENTITY
if (notarize) {
  if (!signed || (flag("--sign") && flag("--cloud-sign")) || !WANT_DMG) fail("--notarize requires --dmg and exactly one of --sign or --cloud-sign")
  if (!profile) fail("--notarize requires DEZZI_NOTARY_PROFILE")
  if (!/^[a-f0-9]{40}$/i.test(dmgIdentity ?? "")) fail("Set DEZZI_DMG_IDENTITY for cloud signing or DEZZI_SIGN_IDENTITY for local signing to the local Developer ID Application SHA-1")
}

const version = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version

// A folder of this run's own: two runs at once each stage and delete their own.
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-mac-package-"))
// Removed however the run ends, fail() (process.exit) included.
process.on("exit", () => fs.rmSync(TEMP, { recursive: true, force: true }))
const STAGE = path.join(TEMP, "stage")
const TOP = path.join(STAGE, PRODUCT)
const PAYLOAD = path.join(TOP, "payload")

function fail(message) {
  console.error(`\n  package.mjs: ${message}\n`)
  process.exit(1)
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { stdio: "inherit", ...options })
  if (result.error) fail(`${cmd} could not run: ${result.error.message}`)
  if (result.status !== 0) fail(`${cmd} ${args.join(" ")} exited with ${result.status}`)
}

function stampSource() {
  // The updater compares this commit with the repo's main branch; a copy
  // without one cannot tell whether it is current (runtime/updater.mjs).
  const git = (args) => spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" })
  const commit = git(["rev-parse", "HEAD"]).stdout?.trim()
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) fail("package.mjs needs a git checkout: the zip records the commit it was built from")
  const date = git(["show", "-s", "--format=%cI", "HEAD"]).stdout.trim()
  fs.writeFileSync(path.join(PAYLOAD, SOURCE_STAMP), `${JSON.stringify({ commit, date, version }, null, 2)}\n`)
  return { commit, date }
}

/** node_modules to build against: this checkout's, or a clean install when it has none. */
function buildDeps() {
  const local = path.join(REPO_ROOT, "node_modules")
  if (!flag("--fresh-deps") && fs.existsSync(path.join(local, "esbuild"))) return local
  const deps = path.join(TEMP, "deps")
  fs.mkdirSync(deps, { recursive: true })
  for (const file of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(REPO_ROOT, file), path.join(deps, file))
  console.log("Installing build dependencies (npm ci) in a temporary directory…")
  // --ignore-scripts: the root `prepare` script would run build.mjs, which is not in this directory.
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: deps })
  return path.join(deps, "node_modules")
}

function buildDist() {
  const link = path.join(PAYLOAD, "node_modules")
  fs.symlinkSync(buildDeps(), link, "dir")
  try {
    run(process.execPath, ["build.mjs"], { cwd: PAYLOAD })
  } finally {
    fs.unlinkSync(link)
  }
  // The stamp records mtimes of files on this machine; it can only ever read as
  // "not current" on the user's, so it is dead weight. The launcher re-proves dist/.
  fs.rmSync(path.join(PAYLOAD, "dist", ".build-stamp.json"), { force: true })
  if (!fs.existsSync(path.join(PAYLOAD, "dist", "dezzi.js"))) fail("build.mjs did not write dist/dezzi.js")
}

// Xcode exports a development archive with the team's cloud-managed Developer
// ID. The distribution private key stays with Apple.
function cloudExport(app, arch, identity, team) {
  const dir = path.dirname(app)
  const archive = path.join(dir, "Dezzi.xcarchive")
  const products = path.join(archive, "Products", "Applications")
  fs.mkdirSync(products, { recursive: true })
  fs.renameSync(app, path.join(products, "Dezzi.app"))
  const info = path.join(archive, "Info.plist")
  const options = path.join(dir, "ExportOptions.plist")
  function plist(file, values) {
    fs.writeFileSync(file, JSON.stringify(values))
    run("/usr/bin/plutil", ["-convert", "xml1", file])
  }
  plist(info, {
    ArchiveVersion: 2, Name: PRODUCT, SchemeName: PRODUCT,
    ApplicationProperties: {
      ApplicationPath: "Applications/Dezzi.app",
      Architectures: [arch === "x64" ? "x86_64" : arch],
      CFBundleIdentifier: "dev.dezzi.app",
      CFBundleShortVersionString: ELECTRON.version,
      CFBundleVersion: ELECTRON.version,
      SigningIdentity: identity, Team: team,
    },
  })
  run("/usr/bin/plutil", ["-insert", "CreationDate", "-date", new Date().toISOString().split(".")[0] + "Z", info])
  plist(options, { method: "developer-id", teamID: team, signingStyle: "automatic", destination: "export" })
  const out = path.join(dir, "export")
  run("/usr/bin/xcodebuild", ["-exportArchive", "-archivePath", archive, "-exportOptionsPlist", options,
    "-exportPath", out, "-allowProvisioningUpdates"])
  return path.join(out, "Dezzi.app")
}

function notarizeAndCheck(upload, target, disk = false) {
  const result = spawnSync("/usr/bin/xcrun", [
    "notarytool", "submit", upload, "--keychain-profile", profile, "--wait", "--output-format", "json",
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })
  if (result.error || result.status !== 0) fail("notarytool submission failed for " + upload + ": " + (result.error?.message ?? result.stdout))
  const ticket = JSON.parse(result.stdout)
  if (ticket.status !== "Accepted") fail("Apple returned " + ticket.status + " for " + upload + " (submission " + ticket.id + ")")
  for (const action of ["staple", "validate"]) run("/usr/bin/xcrun", ["stapler", action, target])
  const type = disk ? ["open", "--context", "context:primary-signature"] : ["execute"]
  run("/usr/sbin/spctl", ["--assess", "--type", ...type, "--verbose=4", target])
}

function signAndNotarizeDmg(file) {
  run("/usr/bin/codesign", ["--sign", dmgIdentity, "--timestamp", file])
  const requirement = `anchor apple generic and certificate leaf[subject.OU] = "${process.env.DEZZI_SIGN_TEAM}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`
  run("/usr/bin/codesign", ["--verify", "--strict", "-R=" + requirement, file])
  notarizeAndCheck(file, file, true)
  run(HDIUTIL, ["verify", file])
}

async function packageSignedApps() {
  const identity = process.env.DEZZI_SIGN_IDENTITY
  const team = process.env.DEZZI_SIGN_TEAM

  const entitlements = path.join(TEMP, "jit.plist")
  fs.writeFileSync(entitlements, '<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>')
  for (const arch of Object.keys(ELECTRON.zips)) {
    const home = path.join(TEMP, arch)
    const cache = process.env.DEZZI_ELECTRON_ZIP_DIR
    const env = cache ? { ...process.env, DEZZI_ELECTRON_ZIP: path.join(cache, arch + ".zip") } : process.env
    const source = await fetchElectron({ home, arch, env })
    const app = path.join(home, "Dezzi.app")
    await buildApp({ home, source, target: app, deskUrl: `http://localhost:${DEFAULT_DESK_PORT}`, shellPath: null })
    // Keep privileged Electron imports inside the signed resources. No paths
    // from the build machine or imports from the mutable server checkout.
    const root = path.join(app, "Contents", "Resources", "app")
    const metadata = path.join(root, "package.json")
    const entry = JSON.parse(fs.readFileSync(metadata, "utf8"))
    fs.writeFileSync(metadata, JSON.stringify({ ...entry, version }))
    for (const file of [
      "desktop/mac/electron-shell.mjs", "desktop/mac/electron-app.mjs", "desktop/mac/launch-agent.mjs",
      "desktop/mac/shell-page.mjs", "desktop/mac/symbols", "desktop/mac/icons/icon-512.png",
      "runtime/mac-desk.mjs", "runtime/state-dir.mjs", "runtime/appearance.mjs", "runtime/app-storage.mjs",
      "dist/tokens.mjs", "dist/avatar.mjs",
    ]) fs.cpSync(path.join(PAYLOAD, file), path.join(root, file), { recursive: true })
    signApp(app, identity, entitlements)
    const release = flag("--cloud-sign") ? cloudExport(app, arch, identity, team) : app
    verifySignedApp(release, team)
    if (notarize) {
      // Apple staples the app, so rebuild the shipping ZIP from the ticketed bundle.
      const upload = path.join(home, "submission.zip")
      run("/usr/bin/ditto", ["-c", "-k", "--keepParent", release, upload])
      notarizeAndCheck(upload, release)
      verifySignedApp(release, team)
    }
    run("/usr/bin/ditto", ["-c", "-k", "--keepParent", release, path.join(TOP, `Dezzi-${arch}.zip`)])
  }
}

const INSTALL_SCRIPT = String.raw`#!/bin/bash
# Installs ${PRODUCT} for this macOS user. Double-click it in Finder, or run it
# from Terminal. Installs the Electron Mac app (/Applications/${PRODUCT}.app).
# Arguments go on to desktop/mac/install.mjs (for example --dry-run, --yes).
set -u
set -o pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PAYLOAD="$HERE/payload"
SUPPORT="$HOME/Library/Application Support/Dezzi"
APP="$SUPPORT/app"
STAGING="$SUPPORT/app.installing"
LOGS="$HOME/Library/Logs/Dezzi"
LOG="$LOGS/install.log"
TOTAL=6
CURRENT="start"

# A shell started from Finder may not have Homebrew on its PATH.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

say() { printf '%s\n' "$*"; }
step() { CURRENT="$1/$TOTAL $2"; say ""; say "[$1/$TOTAL] $2"; }
fail() {
  say ""
  say "Install failed at step [$CURRENT]."
  [ $# -gt 0 ] && say "  $*"
  say "Log: $LOG"
  exit 1
}
# Runs a command with its output in the log only.
quiet() { "$@" >>"$LOG" 2>&1 || fail "This command failed: $*"; }

case "$HOME" in
  /*) ;;
  *) say "HOME is not set to an absolute path; refusing to install."; exit 1 ;;
esac
mkdir -p "$LOGS" || { say "Cannot create $LOGS"; exit 1; }
printf '\n=== %s install %s %s\n' "$(date)" "${version}" "$*" >>"$LOG"

say "${PRODUCT} ${version} installer"
say "Log: $LOG"

step 1 "Check macOS"
[ "$(uname -s)" = "Darwin" ] || fail "${PRODUCT} for Mac needs macOS."
say "  macOS $(sw_vers -productVersion 2>/dev/null)"

step 2 "Check Node.js 20.9 or newer"
NODE_VERSION="$(node -p 'process.versions.node' 2>/dev/null)"
if [ -z "$NODE_VERSION" ] || ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 20 || (a === 20 && b >= 9) ? 0 : 1)' 2>/dev/null; then
  say "  Node.js 20.9 or newer is required (found: ${"$"}{NODE_VERSION:-none})."
  say "  Install it with Homebrew:   brew install node"
  say "  or download it from:        https://nodejs.org"
  say "  Then run this installer again."
  fail "Node.js is missing or too old."
fi
command -v npm >/dev/null 2>&1 || fail "npm was not found next to node ($(command -v node)). Reinstall Node.js."
say "  node $NODE_VERSION at $(command -v node)"

DRY=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
  esac
done

step 3 "Copy ${PRODUCT} to $APP"
[ -f "$PAYLOAD/package.json" ] || fail "No payload next to this script ($PAYLOAD). Unzip the whole download and run the installer from it."
case "$STAGING" in */"Library/Application Support/Dezzi/app.installing") ;; *) fail "Unexpected install path $STAGING" ;; esac
quiet rm -rf "$STAGING"
quiet mkdir -p "$SUPPORT"
quiet cp -R "$PAYLOAD" "$STAGING"
say "  copied"

step 4 "Install dependencies (npm, about a minute)"
cd "$STAGING" || fail "Cannot enter $STAGING"
if [ -f package-lock.json ]; then
  quiet npm ci --omit=dev --no-audit --no-fund
else
  quiet npm install --omit=dev --no-audit --no-fund
fi
say "  done"

step 5 "Check the editor bundle"
if [ ! -f dist/dezzi.js ]; then
  say "  dist/ is missing: building it"
  quiet node build.mjs
fi
quiet node cli.mjs --verify
say "  dist/ present, vendor patch applies"

step 6 "Install the ${PRODUCT} app"
cd "$HOME" || fail "Cannot enter $HOME"
case "$APP" in */"Library/Application Support/Dezzi/app") ;; *) fail "Unexpected install path $APP" ;; esac
if [ $DRY -eq 1 ]; then
  say "  (dry run) keeping $APP untouched; checking installer plan from staging"
  cd "$STAGING" || fail "Cannot enter $STAGING"
else
  quiet rm -rf "$APP"
  quiet mv "$STAGING" "$APP"
  say "  installed files: $APP"
  cd "$APP" || fail "Cannot enter $APP"
fi

run_install_mjs() {
  ${signed ? `DEZZI_SIGNED_DIR="$HERE" DEZZI_SIGN_TEAM="${process.env.DEZZI_SIGN_TEAM}" ` : ""}node desktop/mac/install.mjs "$@" 2>&1 | while IFS= read -r line; do
    printf '  | %s\n' "$line"
    printf '%s\n' "$line" >>"$LOG"
  done
}

STATUS=0
run_install_mjs "$@" || STATUS=$?

if [ $DRY -eq 1 ]; then
  cd "$HOME" || true
  rm -rf "$STAGING"
fi
if [ $STATUS -ne 0 ]; then
  fail "desktop/mac/install.mjs exited with $STATUS."
fi

if [ $DRY -eq 1 ]; then
  say ""
  say "Dry run finished: nothing installed or overwritten. Logs: $LOGS"
  exit 0
fi

# Written with cat, not cp: a new file has no quarantine flag, so macOS opens
# it on a double-click instead of refusing it as an unverified download.
UNINSTALLER="$SUPPORT/Uninstall ${PRODUCT}.command"
rm -f "$SUPPORT/uninstall.command"
cat "$APP/uninstall.command" >"$UNINSTALLER" 2>>"$LOG" && chmod 755 "$UNINSTALLER"

say ""
say "Done. Logs: $LOGS"
say "To uninstall, double-click \"$UNINSTALLER\" or run: bash \"$UNINSTALLER\""
`

const UNINSTALL_SCRIPT = String.raw`#!/bin/bash
# Uninstalls ${PRODUCT}: removes the LaunchAgent and the Electron Mac app
# (plus its profile via desktop/mac/install.mjs --uninstall), then offers to
# delete the installed files. Arguments go on to install.mjs (for example
# --yes, --dry-run).
set -u

SUPPORT="$HOME/Library/Application Support/Dezzi"
APP="$SUPPORT/app"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

YES=0
DRY=0
for arg in "$@"; do
  [ "$arg" = "--yes" ] && YES=1
  [ "$arg" = "--dry-run" ] && DRY=1
done

case "$HOME" in /*) ;; *) echo "HOME is not set to an absolute path; refusing to run."; exit 1 ;; esac

if [ ! -f "$APP/desktop/mac/install.mjs" ]; then
  echo "${PRODUCT} is not installed at $APP."
  exit 0
fi
command -v node >/dev/null 2>&1 || { echo "node was not found. Install it (brew install node) and run this again."; exit 1; }

echo "[1/2] Remove the ${PRODUCT} app and its LaunchAgent"
(cd "$APP" && node desktop/mac/install.mjs --uninstall "$@") || { echo "install.mjs --uninstall failed."; exit 1; }

echo ""
echo "[2/2] Delete the installed files at $APP"
if [ $DRY -eq 1 ]; then
  echo "  (dry run) would delete $APP"
  exit 0
fi
ANSWER="n"
if [ $YES -eq 1 ]; then
  ANSWER="y"
elif [ -t 0 ]; then
  read -r -p "  Delete $APP? [y/N] " ANSWER
fi
case "$ANSWER" in
  [yY]*)
    case "$APP" in */"Library/Application Support/Dezzi/app") ;; *) echo "Unexpected install path $APP; refusing to delete."; exit 1 ;; esac
    rm -rf "$APP"
    rm -f "$SUPPORT/Uninstall ${PRODUCT}.command"
    rmdir "$SUPPORT" 2>/dev/null
    echo "  deleted"
    ;;
  *) echo "  kept (delete it yourself any time)" ;;
esac
echo ""
echo "Done. Logs are kept in ~/Library/Logs/Dezzi/."
`

const README = `${PRODUCT} for Mac ${version}

${PRODUCT} is a visual editor that attaches to your running React or
Angular app. It shows each change on the page and writes it down as a note
that your coding agent puts in your source code.

What this installs:
- The ${PRODUCT} Mac app in /Applications/${PRODUCT}.app (Electron).
- A small local background service (LaunchAgent) so the app starts cleanly
  and remembers your open editors.
- Built-in auto-updates: when a new version is available, the Mac app title
  bar shows Update available; click it and choose Update and restart.

Requirements: macOS and Node.js 20.9 or newer (brew install node, or
https://nodejs.org).

Install, with no security prompt: open Terminal, type "bash " (with the
space), drag "Install ${PRODUCT}.command" into the window, and press Return.

Double-clicking "Install ${PRODUCT}.command" also works, but the installer
script itself is unsigned,
so macOS first says "Apple could not verify" it "is free of malware". To
allow it: click Done, open System Settings > Privacy & Security, scroll to
Security, click Open Anyway, then Open.

The files go to ~/Library/Application Support/Dezzi/app.

Uninstall: double-click
  ~/Library/Application Support/Dezzi/Uninstall ${PRODUCT}.command
or in Terminal, run:
  bash ~/Library/Application\\ Support/Dezzi/Uninstall\\ ${PRODUCT}.command

Logs: ~/Library/Logs/Dezzi/ (install.log, desk.log, start-screen.log)

Source: ${SOURCE_URL}
`

function writeScripts() {
  const write = (name, body, mode) => {
    fs.writeFileSync(path.join(TOP, name), body)
    fs.chmodSync(path.join(TOP, name), mode)
  }
  write(`Install ${PRODUCT}.command`, INSTALL_SCRIPT, 0o755)
  fs.writeFileSync(path.join(PAYLOAD, "uninstall.command"), UNINSTALL_SCRIPT, { mode: 0o755 })
  write("README.txt", README, 0o644)
}

/* ---------- zip ---------- */

function hasZip() {
  return !spawnSync("zip", ["-v"], { stdio: "ignore" }).error
}

function dosDateTime(date) {
  const year = Math.max(date.getFullYear(), 1980)
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

/** A plain zip (no zip64) with Unix modes in the external attributes, so the .command files stay executable. */
function writeZipWithNode(zipFile, baseDir, topName) {
  const entries = []
  const walk = (rel) => {
    const stat = fs.statSync(path.join(baseDir, rel))
    entries.push({ rel, stat })
    if (stat.isDirectory()) for (const name of fs.readdirSync(path.join(baseDir, rel)).sort()) walk(path.posix.join(rel, name))
  }
  walk(topName)

  const chunks = []
  const central = []
  let offset = 0
  for (const { rel, stat } of entries) {
    const dir = stat.isDirectory()
    const name = Buffer.from(dir ? `${rel}/` : rel, "utf8")
    const data = dir ? Buffer.alloc(0) : fs.readFileSync(path.join(baseDir, rel))
    const deflated = dir ? data : zlib.deflateRawSync(data, { level: 9 })
    const method = deflated.length < data.length ? 8 : 0
    const body = method === 8 ? deflated : data
    const crc = crc32(data)
    const { time, date } = dosDateTime(stat.mtime)
    const mode = dir ? 0o40755 : 0o100000 | (stat.mode & 0o777)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    chunks.push(local, name, body)

    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE((3 << 8) | 20, 4) // made by Unix
    record.writeUInt16LE(20, 6)
    record.writeUInt16LE(0x0800, 8)
    record.writeUInt16LE(method, 10)
    record.writeUInt16LE(time, 12)
    record.writeUInt16LE(date, 14)
    record.writeUInt32LE(crc, 16)
    record.writeUInt32LE(body.length, 20)
    record.writeUInt32LE(data.length, 24)
    record.writeUInt16LE(name.length, 28)
    record.writeUInt32LE(((mode << 16) | (dir ? 0x10 : 0)) >>> 0, 38)
    record.writeUInt32LE(offset, 42)
    central.push(record, name)
    offset += local.length + name.length + body.length
  }
  const centralSize = central.reduce((sum, b) => sum + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  fs.writeFileSync(zipFile, Buffer.concat([...chunks, ...central, end]))
  return entries.length
}

function writeZip(zipFile) {
  fs.rmSync(zipFile, { force: true })
  if (!flag("--node-zip") && hasZip()) {
    run("zip", ["-r", "-X", "-q", "-9", zipFile, PRODUCT], { cwd: STAGE })
    return "zip"
  }
  if (!flag("--node-zip")) console.log("`zip` not found: writing the archive with the built-in writer.")
  writeZipWithNode(zipFile, STAGE, PRODUCT)
  return "built-in writer"
}

/* ---------- dmg & manifest ---------- */

function assertHdiutil() {
  if (process.platform !== "darwin" || !fs.existsSync(HDIUTIL)) {
    fail("--dmg requires macOS with /usr/bin/hdiutil (omit --dmg or pass --no-dmg to build only the zip)")
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function writeDmg(dmgFile) {
  assertHdiutil()
  const args = ["create", "-volname", PRODUCT, "-srcfolder", TOP, "-ov", "-format", "UDZO", dmgFile]
  // macOS Spotlight (mds_stores) can briefly hold the temporary DMG volume and
  // make hdiutil exit 1 ("Resource busy"); retry cleanly before failing.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    fs.rmSync(dmgFile, { force: true })
    const result = spawnSync(HDIUTIL, args, { encoding: "utf8" })
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
    if (result.error) fail(`${HDIUTIL} could not run: ${result.error.message}`)
    if (result.status === 0) return
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`
    if (attempt < 3 && /Resource busy/i.test(output)) {
      sleepSync(1000 * attempt)
      continue
    }
    fail(`${HDIUTIL} ${args.join(" ")} exited with ${result.status}`)
  }
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
}

function assetEntry(name, file) {
  return {
    name,
    size: fs.statSync(file).size,
    sha256: sha256File(file),
  }
}

function writeManifest(manifestFile, { commit, date, assets }) {
  const manifest = {
    product: PRODUCT,
    version,
    commit,
    shortCommit: commit.slice(0, 7),
    date,
    builtAt: new Date().toISOString(),
    repository: SOURCE_URL,
    assets,
  }
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
}

/* ---------- main ---------- */

const countFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1), 0)

const showPath = (file) => (path.relative(process.cwd(), file).startsWith("..") ? file : path.relative(process.cwd(), file))

try {
  if (WANT_DMG) assertHdiutil()
  if (notarize) {
    fs.rmSync(path.join(OUT_DIR, MANIFEST_NAME), { force: true })
    const identities = spawnSync("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" })
    if (!identities.stdout?.split("\n").some(line => line.toUpperCase().includes(dmgIdentity.toUpperCase()) && line.includes('"Developer ID Application:'))) {
      fail("DMG signing requires a local Developer ID Application identity with its private key")
    }
    run("/usr/bin/xcrun", ["notarytool", "history", "--keychain-profile", profile], { stdio: ["ignore", "ignore", "inherit"] })
  }
  fs.rmSync(TEMP, { recursive: true, force: true })
  fs.mkdirSync(PAYLOAD, { recursive: true })
  console.log(`Assembling ${PRODUCT} ${version} in ${TOP}`)
  try {
    copyPayload(REPO_ROOT, PAYLOAD)
  } catch (error) {
    fail(error.message)
  }
  const source = stampSource()
  buildDist()
  if (signed) await packageSignedApps()
  writeScripts()
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const zipFile = path.join(OUT_DIR, ZIP_NAME)
  const how = writeZip(zipFile)
  const zipSize = fs.statSync(zipFile).size
  console.log(`\nWrote ${showPath(zipFile)} (${(zipSize / 1024 / 1024).toFixed(2)} MB, ${zipSize} bytes, ${how})`)
  console.log(`  ${PRODUCT}/Install ${PRODUCT}.command`)
  console.log(`  ${PRODUCT}/README.txt`)
  console.log(`  ${PRODUCT}/payload/ (${countFiles(PAYLOAD)} files, dist/ prebuilt)`)

  let dmgFile = null
  if (WANT_DMG) {
    dmgFile = path.join(OUT_DIR, DMG_NAME)
    writeDmg(dmgFile)
    if (notarize) signAndNotarizeDmg(dmgFile)
    const dmgSize = fs.statSync(dmgFile).size
    console.log(`Wrote ${showPath(dmgFile)} (${(dmgSize / 1024 / 1024).toFixed(2)} MB, ${dmgSize} bytes, hdiutil UDZO)`)
  }

  if (WANT_MANIFEST) {
    const assets = { zip: assetEntry(ZIP_NAME, zipFile) }
    if (dmgFile) assets.dmg = assetEntry(DMG_NAME, dmgFile)
    const manifestFile = path.join(OUT_DIR, MANIFEST_NAME)
    writeManifest(manifestFile, { commit: source.commit, date: source.date, assets })
    console.log(`Wrote ${showPath(manifestFile)}`)
  }
} finally {
  fs.rmSync(TEMP, { recursive: true, force: true })
}
