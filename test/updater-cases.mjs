/**
 * The updater: how a copy of Dezzi finds out it is behind main, and how
 * it brings itself up to date without breaking the copy that runs.
 *
 * Every case runs offline. The git cases use a real git: a bare repo in a temp
 * folder stands in for GitHub, so fetch, fast-forward and rollback are git's
 * own. The download cases stand GitHub's API and archive behind a fake
 * `fetch` and `download`, and the archive is a real tarball.
 *
 * Usage: node test/updater-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { PAYLOAD_DIRS, PAYLOAD_FILES, SOURCE_STAMP } from "../runtime/payload.mjs"
import { createStartScreen } from "../runtime/start-screen.mjs"
import {
  CHECK_INTERVAL_MS,
  createUpdater,
  currentCommit,
  deskRunsFrom,
  downloadFile,
  installKind,
  repoOf,
  RETRY_CHECK_DELAY_MS,
  ROOT,
  runCommand,
  saveResume,
  takeResume,
  updateMarkerFile,
} from "../runtime/updater.mjs"

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack}`)
  }
}

const TMP = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "dezzi-updater-"))
const REAL_HOME = process.env.HOME
const SUITE_HOME = path.join(TMP, "suite-home")
fs.mkdirSync(SUITE_HOME, { recursive: true })
process.env.HOME = SUITE_HOME
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()

const MANIFEST = { name: "dezzi", version: "0.1.0", repository: { type: "git", url: "git+https://github.com/example/dezzi.git" } }
// Stands in for the real build: it writes the file the update checks for.
const BUILD = `import fs from "node:fs"\nif (fs.existsSync("break-build")) process.exit(3)\nfs.mkdirSync("dist", { recursive: true })\nfs.writeFileSync("dist/dezzi.js", "built " + fs.readFileSync("VERSION", "utf8"))\n`

let counter = 0
/** A "GitHub" bare repo with one commit on main, and a clone of it: the install. */
function gitInstall() {
  const dir = path.join(TMP, `git-${++counter}`)
  const upstream = path.join(dir, "upstream")
  const remote = path.join(dir, "remote.git")
  const install = path.join(dir, "install")
  fs.mkdirSync(upstream, { recursive: true })
  git(upstream, "init", "-q")
  fs.writeFileSync(path.join(upstream, "package.json"), JSON.stringify(MANIFEST))
  fs.writeFileSync(path.join(upstream, "build.mjs"), BUILD)
  fs.writeFileSync(path.join(upstream, "VERSION"), "1")
  fs.writeFileSync(path.join(upstream, ".gitignore"), "dist/\nbreak-build\n")
  git(upstream, "add", ".")
  git(upstream, "commit", "-qm", "First version")
  git(dir, "clone", "-q", "--bare", upstream, remote)
  git(upstream, "remote", "add", "origin", remote)
  git(dir, "clone", "-q", remote, install)
  return { upstream, install }
}

function publish(upstream, version, subject) {
  fs.writeFileSync(path.join(upstream, "VERSION"), version)
  git(upstream, "commit", "-qam", subject)
  git(upstream, "push", "-q", "origin", "main")
  return git(upstream, "rev-parse", "HEAD")
}

await check("the repo comes from package.json, on main", () => {
  assert.deepEqual(repoOf(path.resolve(import.meta.dirname, "..")), {
    owner: "phil8-li",
    name: "dezzi",
    branch: "main",
    web: "https://github.com/phil8-li/dezzi",
  })
})

await check("a clone that matches main is current", async () => {
  const { install } = gitInstall()
  assert.equal(installKind(install), "git")
  const updater = createUpdater({ root: install })
  assert.equal(updater.status().state, "idle")
  const status = await updater.check()
  assert.equal(status.state, "current")
  assert.equal(status.kind, "git")
  assert.equal(status.behind, 0)
  assert.equal(status.current.commit, currentCommit(install))
})

await check("a clone behind main sees the new commits, then fast-forwards and builds", async () => {
  const { upstream, install } = gitInstall()
  publish(upstream, "2", "Layers scroll sideways")
  const tip = publish(upstream, "3", "Tokens show their source")
  const updater = createUpdater({ root: install })
  const seen = []
  updater.onChange((s) => seen.push(s.state === "updating" ? s.step : s.state))
  const status = await updater.check()
  assert.equal(status.state, "available")
  assert.equal(status.behind, 2)
  assert.equal(status.latest.commit, tip)
  assert.deepEqual(status.changes.map((c) => c.subject), ["Tokens show their source", "Layers scroll sideways"])

  const done = await updater.apply()
  assert.equal(done.state, "updated", done.error)
  assert.equal(done.updatedTo, tip.slice(0, 7))
  assert.equal(currentCommit(install), tip)
  assert.equal(fs.readFileSync(path.join(install, "dist", "dezzi.js"), "utf8"), "built 3")
  assert.ok(seen.includes("Building the editor"), `progress was reported: ${seen.join(", ")}`)
  // A finished update holds until the restart: a later check cannot hide it.
  assert.equal((await updater.check()).state, "updated")
})

await check("a clone with local work is never touched, and says why", async () => {
  const { upstream, install } = gitInstall()
  publish(upstream, "2", "Second")
  fs.writeFileSync(path.join(install, "VERSION"), "mine")
  const updater = createUpdater({ root: install })
  const status = await updater.check()
  assert.equal(status.state, "blocked")
  assert.match(status.reason, /uncommitted changes/)
  const before = currentCommit(install)
  const after = await updater.apply()
  assert.equal(after.state, "error")
  assert.equal(currentCommit(install), before)
  assert.equal(fs.readFileSync(path.join(install, "VERSION"), "utf8"), "mine")
})

await check("a clone on another branch, or ahead of main, is blocked", async () => {
  const { upstream, install } = gitInstall()
  publish(upstream, "2", "Second")
  git(install, "checkout", "-qb", "feature")
  assert.match((await createUpdater({ root: install }).check()).reason, /branch feature/)
  git(install, "checkout", "-q", "main")
  fs.writeFileSync(path.join(install, "local.txt"), "x")
  git(install, "add", "local.txt")
  git(install, "-c", "user.name=T", "-c", "user.email=t@e", "commit", "-qm", "Local")
  assert.match((await createUpdater({ root: install }).check()).reason, /1 commit that main does not/)
})

await check("a failed build puts the clone back on the commit that worked", async () => {
  const { upstream, install } = gitInstall()
  const before = currentCommit(install)
  publish(upstream, "2", "Second")
  fs.writeFileSync(path.join(install, "break-build"), "")
  const status = await createUpdater({ root: install }).apply()
  assert.equal(status.state, "error")
  assert.match(status.error, /build failed/)
  assert.equal(currentCommit(install), before)
})

await check("a fetch that fails is an error, not a crash", async () => {
  const { install } = gitInstall()
  git(install, "remote", "set-url", "origin", path.join(TMP, "nowhere.git"))
  const status = await createUpdater({ root: install }).check()
  assert.equal(status.state, "error")
  assert.match(status.error, /Could not check for updates/)
})

await check("a copy that is neither a clone nor the download cannot update itself", async () => {
  const dir = path.join(TMP, "bare-copy")
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(MANIFEST))
  const status = await createUpdater({ root: dir }).check()
  assert.equal(status.state, "unsupported")
  assert.equal(installKind(dir), "unknown")
})

// ── The Mac download: no .git, a stamp, GitHub's API and archive ───────────

const OLD = "a".repeat(40)
const NEW = "b".repeat(40)

/** A source tree with every payload file, packed the way codeload packs one. */
function archiveOf(version) {
  const top = path.join(TMP, `archive-${++counter}`, `dezzi-${NEW}`)
  for (const file of PAYLOAD_FILES) {
    fs.mkdirSync(path.dirname(path.join(top, file)), { recursive: true })
    fs.writeFileSync(path.join(top, file), file === "package.json" ? JSON.stringify({ ...MANIFEST, version }) : version)
  }
  for (const dir of PAYLOAD_DIRS) {
    fs.mkdirSync(path.join(top, dir), { recursive: true })
    fs.writeFileSync(path.join(top, dir, "file.mjs"), version)
    fs.mkdirSync(path.join(top, dir, "test"), { recursive: true })
    fs.writeFileSync(path.join(top, dir, "test", "skip.mjs"), "")
  }
  const tarball = path.join(path.dirname(top), "source.tar.gz")
  execFileSync("tar", ["-czf", tarball, "-C", path.dirname(top), path.basename(top)])
  return tarball
}

function packageInstall() {
  const root = path.join(TMP, `package-${++counter}`, "app")
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(MANIFEST))
  fs.writeFileSync(path.join(root, SOURCE_STAMP), JSON.stringify({ commit: OLD, date: "2026-01-01T00:00:00Z" }))
  fs.writeFileSync(path.join(root, "uninstall.command"), "#!/bin/bash\n")
  fs.writeFileSync(path.join(root, "old-only.txt"), "")
  return root
}

const github = (routes) => async (url) => {
  const body = routes[url]
  return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) }
}
const COMPARE = `https://api.github.com/repos/example/dezzi/compare/${OLD}...main`
const compareBody = {
  ahead_by: 2,
  commits: [
    { sha: "c".repeat(40), commit: { message: "Older change\n\nbody", committer: { date: "2026-02-01T00:00:00Z" } } },
    { sha: NEW, commit: { message: "Newest change", committer: { date: "2026-03-01T00:00:00Z" } } },
  ],
}
// npm and the new copy's self-check are stood in for; tar and the swap are real.
const fakeRun = (calls, { verify = 0 } = {}) => async (cmd, args, options) => {
  calls.push([path.basename(cmd), ...args].join(" "))
  if (path.basename(cmd) === "npm") {
    fs.mkdirSync(path.join(options.cwd, "dist"), { recursive: true })
    fs.writeFileSync(path.join(options.cwd, "dist", "dezzi.js"), "built")
    return { code: 0, stdout: "", stderr: "" }
  }
  if (args[0] === "cli.mjs") return { code: verify, stdout: "", stderr: verify ? "patch anchor missing" : "" }
  return runCommand(cmd, args, options)
}

await check("the download compares its stamp with main on GitHub", async () => {
  const root = packageInstall()
  assert.equal(installKind(root), "package")
  const status = await createUpdater({ root, fetch: github({ [COMPARE]: compareBody }) }).check()
  assert.equal(status.state, "available")
  assert.equal(status.behind, 2)
  assert.equal(status.latest.commit, NEW)
  assert.deepEqual(status.changes.map((c) => c.subject), ["Newest change", "Older change"])
  const same = await createUpdater({ root, fetch: github({ [COMPARE]: { ahead_by: 0, commits: [] } }) }).check()
  assert.equal(same.state, "current")
})

await check("a stamp GitHub does not know is compared with main's tip", async () => {
  const root = packageInstall()
  const tip = { sha: NEW, commit: { message: "Tip", committer: { date: "2026-03-01T00:00:00Z" } } }
  const status = await createUpdater({ root, fetch: github({ "https://api.github.com/repos/example/dezzi/commits/main": tip }) }).check()
  assert.equal(status.state, "available")
  assert.equal(status.behind, null)
})

await check("the download is replaced by the new payload only after it installs and checks", async () => {
  const root = packageInstall()
  const tarball = archiveOf("2")
  const calls = []
  let asked = null
  const updater = createUpdater({
    root,
    fetch: github({ [COMPARE]: compareBody }),
    run: fakeRun(calls),
    download: async (url, file) => {
      asked = url
      fs.copyFileSync(tarball, file)
    },
  })
  const status = await updater.apply()
  assert.equal(status.state, "updated", status.error)
  assert.equal(asked, `https://codeload.github.com/example/dezzi/tar.gz/${NEW}`)
  assert.ok(calls.some((c) => c.startsWith("npm ci --omit=dev")), calls.join("\n"))
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, SOURCE_STAMP), "utf8")).commit, NEW)
  assert.equal(fs.readFileSync(path.join(root, "runtime", "file.mjs"), "utf8"), "2")
  assert.ok(fs.existsSync(path.join(root, "uninstall.command")), "the installed uninstaller stays")
  assert.ok(!fs.existsSync(path.join(root, "old-only.txt")), "the old copy's files are gone")
  assert.ok(!fs.existsSync(path.join(root, "runtime", "test")), "the payload excludes tests")
  assert.deepEqual(fs.readdirSync(path.dirname(root)), ["app"], "no staging folder is left behind")
})

await check("a download that fails its check leaves the running copy as it was", async () => {
  const root = packageInstall()
  const tarball = archiveOf("2")
  const status = await createUpdater({
    root,
    fetch: github({ [COMPARE]: compareBody }),
    run: fakeRun([], { verify: 1 }),
    download: async (_url, file) => fs.copyFileSync(tarball, file),
  }).apply()
  assert.equal(status.state, "error")
  assert.match(status.error, /failed its own check: patch anchor missing/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, SOURCE_STAMP), "utf8")).commit, OLD)
  assert.ok(fs.existsSync(path.join(root, "old-only.txt")))
  assert.deepEqual(fs.readdirSync(path.dirname(root)), ["app"])
})

// ── The state machine (the header of runtime/updater.mjs) ─────────────────

/*
 * A clone as the updater sees one, with every git and build command answered
 * by a fake: what each command says, after `delay` ms, and which commands fail.
 * Real git above proves the commands; these cases prove the order of states.
 */
function fakeClone({ delay = 20, fail = {} } = {}) {
  const root = path.join(TMP, `fake-${++counter}`)
  fs.mkdirSync(path.join(root, ".git"), { recursive: true })
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(MANIFEST))
  const calls = []
  const tip = "d".repeat(40)
  const run = async (cmd, args) => {
    const line = [path.basename(cmd), ...args].join(" ")
    calls.push(line)
    await new Promise((resolve) => setTimeout(resolve, delay))
    for (const [prefix, stderr] of Object.entries(fail)) {
      if (line.startsWith(prefix)) return { code: 1, stdout: "", stderr }
    }
    const a = args.join(" ")
    const stdout = a.startsWith("rev-list") ? "1\t0" : a.startsWith("log") ? `${tip}\x1fNewest change\x1f2026-01-01` : a.startsWith("symbolic-ref") ? "main"
      : a.startsWith("diff") ? "src/x.ts" : a.startsWith("rev-parse") ? tip : ""
    return { code: 0, stdout, stderr: "" }
  }
  return { root, run, calls, tip }
}

// The press used to answer with the state from before it (U1): apply() ran a
// check first and only then said "updating", so the 202 said "available", the
// next poll said "checking", and the page stopped following the update.
await check("apply says updating at once, before anything is awaited", async () => {
  const { root, run } = fakeClone()
  const updater = createUpdater({ root, run })
  await updater.check()
  const pending = updater.apply()
  assert.equal(updater.status().state, "updating")
  assert.equal(updater.status().step, "Starting the update")
  const done = await pending
  assert.equal(done.state, "updated", done.error)
})

await check("a check still running when apply starts cannot write over updating", async () => {
  const { root, run, calls } = fakeClone({ delay: 40 })
  const updater = createUpdater({ root, run })
  const seen = []
  updater.onChange((s) => seen.push(s.state))
  const checking = updater.check()
  await new Promise((resolve) => setTimeout(resolve, 10))
  const applying = updater.apply()
  assert.equal(updater.status().state, "updating")
  await checking
  assert.equal(updater.status().state, "updating", "the check's answer replaced updating")
  assert.equal((await applying).state, "updated")
  assert.deepEqual([...new Set(seen)], ["checking", "updating", "updated"])
  // One fetch at a time into the clone: the apply's own waits for the check's.
  const fetches = calls.filter((line) => line.startsWith("git fetch"))
  assert.equal(fetches.length, 2)
})

await check("two presses are one update", async () => {
  const { root, run, calls } = fakeClone()
  const updater = createUpdater({ root, run })
  const [a, b] = [updater.apply(), updater.apply()]
  assert.equal(a, b)
  await a
  assert.equal(calls.filter((line) => line.startsWith("git merge")).length, 1)
  // And a press after it is done is still the same update, waiting on its restart.
  assert.equal((await updater.apply()).state, "updated")
  assert.equal(calls.filter((line) => line.startsWith("git merge")).length, 1)
})

await check("apply with nothing new on main ends up to date, not updating", async () => {
  const { root, run } = fakeClone()
  const current = async (cmd, args, options) => (args[0] === "rev-list" ? { code: 0, stdout: "0\t0", stderr: "" } : run(cmd, args, options))
  const updater = createUpdater({ root, run: current })
  const done = await updater.apply()
  assert.equal(done.state, "current")
  assert.equal(done.error, null)
})

// U4 and R1: "updated" had no way out, so a restart that never came read
// "Restarting Dezzi" forever.
await check("a restart that fails leaves updated for a sentence, and the next press restarts again", async () => {
  const { root, run, calls } = fakeClone()
  const updater = createUpdater({ root, run })
  const seen = []
  updater.onChange((s) => seen.push(s.state))
  await updater.apply()
  updater.restartFailed("EACCES: permission denied, mkdir '/Users/me/.local/state'")
  const failedRestart = updater.status()
  assert.equal(failedRestart.state, "error")
  assert.equal(failedRestart.failed, "update")
  assert.match(failedRestart.error, /^Dezzi updated, but could not restart\. EACCES/)
  // The files on disk are new: a check cannot call this copy up to date.
  assert.equal((await updater.check()).state, "error")
  const merges = calls.filter((line) => line.startsWith("git merge")).length
  assert.equal((await updater.apply()).state, "updated")
  assert.equal(calls.filter((line) => line.startsWith("git merge")).length, merges, "the update ran a second time")
  assert.deepEqual(seen.slice(-2), ["error", "updated"])
  // Outside "updated" it is not a restart that failed, and says nothing.
  const idle = createUpdater({ root, run })
  idle.restartFailed("nope")
  assert.equal(idle.status().state, "idle")
})

await check("a rollback that fails says the copy is not as it was", async () => {
  const { root, run } = fakeClone({ fail: { [`${path.basename(process.execPath)} build.mjs`]: "build exploded", "git reset": "local changes" } })
  const done = await createUpdater({ root, run }).apply()
  assert.equal(done.state, "error")
  assert.match(done.error, /The build failed: build exploded\. Going back to d{7} failed too: local changes/)
})

// ── Restart pieces ─────────────────────────────────────────────────────────

await check("the resume list survives one restart, once, and only while fresh", () => {
  const file = path.join(TMP, "resume", "resume.json")
  const editors = [{ url: "http://127.0.0.1:3000/cart", projectRoot: "/p/shop", devScript: "dev" }, { nope: true }]
  saveResume(editors, { file, now: () => 1000 })
  assert.deepEqual(takeResume({ file, now: () => 2000 }), [editors[0]])
  assert.deepEqual(takeResume({ file, now: () => 2000 }), [], "taken once")
  saveResume(editors, { file, now: () => 1000 })
  assert.deepEqual(takeResume({ file, now: () => 1000 + 10 * 60 * 1000 }), [], "stale")
})

await check("the desk counts as this copy only when its LaunchAgent runs from this folder", () => {
  const home = path.join(TMP, "home")
  const agents = path.join(home, "Library", "LaunchAgents")
  fs.mkdirSync(agents, { recursive: true })
  const here = path.join(TMP, "here")
  fs.mkdirSync(here)
  const plist = (dir) => `<plist><dict><key>WorkingDirectory</key>\n  <string>${dir}</string></dict></plist>`
  assert.equal(deskRunsFrom(here, { platform: "darwin", home }), false, "no app installed")
  fs.writeFileSync(path.join(agents, "dev.dezzi.desk.plist"), plist(here))
  assert.equal(deskRunsFrom(here, { platform: "darwin", home }), true)
  assert.equal(deskRunsFrom(here, { platform: "linux", home }), false)
  fs.writeFileSync(path.join(agents, "dev.dezzi.desk.plist"), plist(path.join(TMP, "elsewhere")))
  assert.equal(deskRunsFrom(here, { platform: "darwin", home }), false)
})

// The README and the landing page install by cloning main, and the updater
// fast-forwards that clone. git hands every filter=lfs path to git-lfs, and on a
// Mac whose ~/.gitconfig requires LFS (GitHub Desktop and Sourcetree set that
// up) but whose Terminal has no git-lfs, the clone stops at the first one and
// leaves a dezzi folder with no package.json. The launch films live in
// phil8-li/dezzi-landing-page for that reason.
if (installKind(ROOT) === "git") {
  await check("main holds no Git LFS files, so cloning or updating it never needs git-lfs", () => {
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
    const fields = execFileSync("git", ["check-attr", "--stdin", "-z", "filter"], { cwd: ROOT, input: tracked, encoding: "utf8" }).split("\0")
    const filtered = []
    for (let i = 0; i + 2 < fields.length; i += 3) if (fields[i + 2] === "lfs") filtered.push(fields[i])
    assert.deepEqual(filtered, [], "paths marked filter=lfs")
    const pointers = tracked.split("\0").filter((file) => {
      const full = path.join(ROOT, file)
      if (!file || !fs.existsSync(full) || fs.statSync(full).size > 200) return false
      return fs.readFileSync(full, "utf8").startsWith("version https://git-lfs.github.com/spec/")
    })
    assert.deepEqual(pointers, [], "Git LFS pointer files")
  })
} else console.log("  skip main holds no Git LFS files: this copy is not a git clone")

// ── Polling, retry, inspector payload, post-restart marker, download & CoW ─

await check("default polling interval is 1 hour and failed scheduled checks retry once after 2 minutes", async () => {
  assert.equal(CHECK_INTERVAL_MS, 60 * 60 * 1000)
  assert.equal(RETRY_CHECK_DELAY_MS, 2 * 60 * 1000)

  // Case 1: first scheduled check fails, single retry succeeds.
  const root1 = packageInstall()
  let attempts1 = 0
  const updater1 = createUpdater({
    root: root1,
    markerFile: path.join(TMP, "marker-poll-1.json"),
    firstCheckDelayMs: 10,
    retryDelayMs: 30,
    intervalMs: 60_000,
    fetch: async () => {
      attempts1 += 1
      if (attempts1 === 1) throw new Error("network down")
      return { ok: true, status: 200, json: async () => compareBody }
    },
  })
  updater1.start()
  try {
    await new Promise((resolve) => setTimeout(resolve, 140))
    assert.equal(attempts1, 2, "initial failed check retried once and succeeded")
    assert.equal(updater1.status().state, "available")
  } finally {
    updater1.stop()
  }

  // Case 2: both initial check and single retry fail — does not tight-loop at retryDelayMs.
  const root2 = packageInstall()
  let attempts2 = 0
  const updater2 = createUpdater({
    root: root2,
    markerFile: path.join(TMP, "marker-poll-2.json"),
    firstCheckDelayMs: 10,
    retryDelayMs: 25,
    intervalMs: 60_000,
    fetch: async () => {
      attempts2 += 1
      return { ok: false, status: 503, json: async () => ({}) }
    },
  })
  updater2.start()
  try {
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(attempts2, 2, "failed retry waits the full interval instead of looping tightly")
    assert.equal(updater2.status().state, "error")
    assert.equal(updater2.status().failed, "check")
  } finally {
    updater2.stop()
  }
})

await check("status exposes compareUrl, up to 8 rich changes, and 0..100 progress steps", async () => {
  const { upstream, install } = gitInstall()
  const baseCommit = currentCommit(install)
  const published = []
  for (let i = 1; i <= 10; i += 1) {
    published.push(publish(upstream, `v${i + 1}`, `Change number ${i}`))
  }
  const tip = published.at(-1)
  const updater = createUpdater({ root: install, markerFile: path.join(TMP, "marker-rich.json") })

  // Idle defaults
  assert.equal(updater.status().compareUrl, null)
  assert.equal(updater.status().progress, null)
  assert.equal(updater.status().justUpdated, null)
  assert.equal(updater.status().notApplied, null)

  const avail = await updater.check()
  assert.equal(avail.state, "available")
  assert.equal(avail.behind, 10)
  assert.equal(avail.changes.length, 8, "CHANGES_SHOWN is 8")
  assert.equal(avail.compareUrl, `https://github.com/example/dezzi/compare/${baseCommit.slice(0, 7)}...${tip.slice(0, 7)}`)
  assert.equal(avail.changes[0].commit, tip.slice(0, 7))
  assert.equal(avail.changes[0].fullCommit, tip)
  assert.equal(avail.changes[0].subject, "Change number 10")
  assert.match(avail.changes[0].date, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(avail.changes[0].url, `https://github.com/example/dezzi/commit/${tip}`)
  assert.equal(avail.progress, null)

  const progressEvents = []
  updater.onChange((s) => {
    if (s.progress) progressEvents.push({ state: s.state, ...s.progress })
  })
  const done = await updater.apply()
  assert.equal(done.state, "updated", done.error)
  assert.deepEqual(done.progress, { step: "Restarting", index: 4, total: 4, percent: 100 })
  assert.ok(progressEvents.length >= 4, `expected progress steps, got ${JSON.stringify(progressEvents)}`)
  assert.equal(progressEvents[0].step, "Starting the update")
  assert.equal(progressEvents[0].percent, 5)
  assert.equal(progressEvents[0].total, 4)
  for (let i = 1; i < progressEvents.length; i += 1) {
    assert.ok(progressEvents[i].percent >= progressEvents[i - 1].percent, "progress percent is monotonic")
    assert.equal(progressEvents[i].total, 4)
  }

  // Package check also carries fullCommit, date, url and compareUrl.
  const pkgRoot = packageInstall()
  const pkgStatus = await createUpdater({
    root: pkgRoot,
    markerFile: path.join(TMP, "marker-pkg-rich.json"),
    fetch: github({ [COMPARE]: compareBody }),
  }).check()
  assert.equal(pkgStatus.compareUrl, `https://github.com/example/dezzi/compare/${OLD.slice(0, 7)}...${NEW.slice(0, 7)}`)
  assert.deepEqual(pkgStatus.changes[0], {
    commit: NEW.slice(0, 7),
    fullCommit: NEW,
    subject: "Newest change",
    date: "2026-03-01T00:00:00Z",
    url: `https://github.com/example/dezzi/commit/${NEW}`,
  })
  const currentPkg = await createUpdater({
    root: pkgRoot,
    markerFile: path.join(TMP, "marker-pkg-cur.json"),
    fetch: github({ [COMPARE]: { ahead_by: 0, commits: [] } }),
  }).check()
  assert.equal(currentPkg.compareUrl, null)
})

await check("post-restart marker reports justUpdated on match, notApplied on mismatch, and ignores stale markers", async () => {
  assert.equal(updateMarkerFile("/tmp/fake-home"), path.join("/tmp/fake-home", ".local", "state", "dezzi", "last-update.json"))

  // 1. Apply writes the marker with mode 0600, and next boot on the new commit claims justUpdated.
  const { upstream, install } = gitInstall()
  const oldCommit = currentCommit(install)
  const newCommit = publish(upstream, "2", "Confirmed restart")
  const marker = path.join(TMP, "markers", "match.json")
  const nowMs = 1_750_000_000_000

  const beforeBoot = createUpdater({ root: install, markerFile: marker, now: () => nowMs })
  const updated = await beforeBoot.apply()
  assert.equal(updated.state, "updated", updated.error)
  assert.ok(fs.existsSync(marker), "marker was written before updated transition")
  assert.equal(fs.statSync(marker).mode & 0o777, 0o600, "marker file is mode 0600")

  const afterBoot = createUpdater({ root: install, markerFile: marker, now: () => nowMs + 10_000 })
  assert.equal(fs.existsSync(marker), false, "marker is consumed atomically on boot")
  assert.deepEqual(afterBoot.status().justUpdated, {
    from: oldCommit.slice(0, 7),
    to: newCommit.slice(0, 7),
    subject: "Confirmed restart",
    compareUrl: `https://github.com/example/dezzi/compare/${oldCommit.slice(0, 7)}...${newCommit.slice(0, 7)}`,
  })
  assert.equal(afterBoot.status().notApplied, null)
  // Stays in status() across checks for the process lifetime so a page reload still sees it.
  await afterBoot.check()
  assert.equal(afterBoot.status().justUpdated?.to, newCommit.slice(0, 7))
  // A subsequent boot sees null since the marker was already consumed.
  const secondBoot = createUpdater({ root: install, markerFile: marker, now: () => nowMs + 15_000 })
  assert.equal(secondBoot.status().justUpdated, null)

  // 2. Mismatched commit on boot reports notApplied, and a newer apply() clears it.
  const { upstream: up2, install: inst2 } = gitInstall()
  const stillOld = currentCommit(inst2)
  const expectedNew = publish(up2, "2", "Expected commit")
  const mismatchMarker = path.join(TMP, "markers", "mismatch.json")
  fs.mkdirSync(path.dirname(mismatchMarker), { recursive: true })
  fs.writeFileSync(
    mismatchMarker,
    JSON.stringify({ from: stillOld, to: expectedNew, subject: "Expected commit", compareUrl: null, savedAt: nowMs })
  )
  const mismatched = createUpdater({ root: inst2, markerFile: mismatchMarker, now: () => nowMs + 5_000 })
  assert.equal(mismatched.status().justUpdated, null)
  assert.deepEqual(mismatched.status().notApplied, {
    expected: expectedNew.slice(0, 7),
    running: stillOld.slice(0, 7),
  })
  const retryApply = mismatched.apply()
  assert.equal(mismatched.status().notApplied, null, "notApplied clears as soon as a newer apply() starts")
  assert.equal((await retryApply).state, "updated")

  // 3. Stale marker (> 5 minutes) is ignored and removed.
  const staleMarker = path.join(TMP, "markers", "stale.json")
  fs.writeFileSync(
    staleMarker,
    JSON.stringify({ from: oldCommit, to: newCommit, subject: "Old", compareUrl: null, savedAt: nowMs })
  )
  const staleBoot = createUpdater({ root: install, markerFile: staleMarker, now: () => nowMs + 6 * 60 * 1000 })
  assert.equal(fs.existsSync(staleMarker), false)
  assert.equal(staleBoot.status().justUpdated, null)
  assert.equal(staleBoot.status().notApplied, null)

  // 4. Passing markerFile: null (e.g. terminal --check-update) leaves an existing marker untouched.
  const keptMarker = path.join(TMP, "markers", "kept.json")
  fs.writeFileSync(
    keptMarker,
    JSON.stringify({ from: oldCommit, to: newCommit, subject: "Keep me", compareUrl: null, savedAt: nowMs })
  )
  const noMarkerUpdater = createUpdater({ root: install, markerFile: null, now: () => nowMs + 1000 })
  assert.equal(fs.existsSync(keptMarker), true, "markerFile: null must not touch disk markers")
  assert.equal(noMarkerUpdater.status().justUpdated, null)
  assert.equal(noMarkerUpdater.status().notApplied, null)
})

await check("downloadFile retries transient errors/5xx/429 and streams live progress, while failing fast on 404", async () => {
  const root = packageInstall()
  const tarball = archiveOf("retry-ok")
  const tarBytes = fs.readFileSync(tarball)
  let dlAttempts = 0
  const calls = []
  const downloadUrl = `https://codeload.github.com/example/dezzi/tar.gz/${NEW}`

  const progressPercents = []
  const updater = createUpdater({
    root,
    markerFile: path.join(TMP, "marker-dl-retry.json"),
    downloadRetryMs: 5,
    run: fakeRun(calls),
    fetch: async (url) => {
      if (url === COMPARE) return { ok: true, status: 200, json: async () => compareBody }
      if (url === downloadUrl) {
        dlAttempts += 1
        if (dlAttempts === 1) return { ok: false, status: 503, body: null }
        if (dlAttempts === 2) throw new Error("ECONNRESET")
        // Split into 3 chunks so content-length progress updates multiple times.
        const mid1 = Math.floor(tarBytes.length / 3)
        const mid2 = Math.floor((tarBytes.length * 2) / 3)
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(tarBytes.subarray(0, mid1))
            controller.enqueue(tarBytes.subarray(mid1, mid2))
            controller.enqueue(tarBytes.subarray(mid2))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-length": String(tarBytes.length) },
        })
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  })
  updater.onChange((s) => {
    if (s.progress) progressPercents.push({ step: s.progress.step, percent: s.progress.percent })
  })
  const done = await updater.apply()
  assert.equal(done.state, "updated", done.error)
  assert.equal(dlAttempts, 3, "retried 503 and ECONNRESET then succeeded on attempt 3")
  const dlSteps = progressPercents.filter((p) => p.step === "Downloading the update").map((p) => p.percent)
  assert.ok(dlSteps.some((p) => p > 10 && p < 45), `expected intermediate live download percents, got ${JSON.stringify(dlSteps)}`)
  assert.ok(dlSteps.includes(45), `expected download to reach 45%, got ${JSON.stringify(dlSteps)}`)
  assert.ok(progressPercents.some((p) => p.step === "Verifying the update" && p.percent === 95))

  // Non-retryable 404 must not retry.
  let fourOhFourCalls = 0
  const out404 = path.join(TMP, "never.tar.gz")
  await assert.rejects(
    downloadFile(
      "https://example.test/missing.tar.gz",
      out404,
      async () => {
        fourOhFourCalls += 1
        return { ok: false, status: 404, body: null }
      },
      { retryBaseMs: 5 }
    ),
    /Download failed: 404/
  )
  assert.equal(fourOhFourCalls, 1, "404 fails immediately without retry")

  // Idle timeout: a slow steady stream whose total duration exceeds timeoutMs succeeds, while a stalled stream aborts.
  const slowOut = path.join(TMP, "slow-steady.bin")
  await downloadFile(
    "https://example.test/slow.tar.gz",
    slowOut,
    async () => {
      const stream = new ReadableStream({
        async start(controller) {
          for (let i = 0; i < 4; i += 1) {
            await new Promise((r) => setTimeout(r, 30))
            controller.enqueue(new Uint8Array([65 + i]))
          }
          controller.close()
        },
      })
      return new Response(stream, { status: 200 })
    },
    { timeoutMs: 70, maxRetries: 0, retryBaseMs: 0 }
  )
  assert.equal(fs.readFileSync(slowOut, "utf8"), "ABCD", "steady chunks must reset the idle timeout")

  const stallOut = path.join(TMP, "stalled.bin")
  const keepAlive = setTimeout(() => {}, 5000)
  try {
    await assert.rejects(
      downloadFile(
        "https://example.test/stall.tar.gz",
        stallOut,
        async (_url, init) => {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([65]))
              init?.signal?.addEventListener("abort", () => {
                try {
                  controller.error(init.signal.reason)
                } catch {
                  /* already closed */
                }
              })
            },
          })
          return new Response(stream, { status: 200 })
        },
        { timeoutMs: 50, maxRetries: 0, retryBaseMs: 0 }
      ),
      /timed out after 50ms idle/
    )
  } finally {
    clearTimeout(keepAlive)
  }
})

await check("packageApply reuses node_modules via cp -cR when lockfile is unchanged, and falls back to npm ci otherwise", async () => {
  // Build an archive with a real build.mjs and controllable package-lock.json.
  function archiveWithLock(version, lockContent) {
    const top = path.join(TMP, `archive-lock-${++counter}`, `dezzi-${NEW}`)
    for (const file of PAYLOAD_FILES) {
      fs.mkdirSync(path.dirname(path.join(top, file)), { recursive: true })
      const content =
        file === "package.json"
          ? JSON.stringify({ ...MANIFEST, version })
          : file === "package-lock.json"
            ? lockContent
            : file === "build.mjs"
              ? `import fs from "node:fs"\nfs.mkdirSync("dist", { recursive: true })\nfs.writeFileSync("dist/dezzi.js", "rebuilt-${version}")\n`
              : version
      fs.writeFileSync(path.join(top, file), content)
    }
    for (const dir of PAYLOAD_DIRS) {
      fs.mkdirSync(path.join(top, dir), { recursive: true })
      fs.writeFileSync(path.join(top, dir, "file.mjs"), version)
    }
    const tarball = path.join(path.dirname(top), "source.tar.gz")
    execFileSync("tar", ["-czf", tarball, "-C", path.dirname(top), path.basename(top)])
    return tarball
  }

  const lockV1 = JSON.stringify({ name: "dezzi", lockfileVersion: 3, packages: { "": { version: "1" } } })
  const lockV2 = JSON.stringify({ name: "dezzi", lockfileVersion: 3, packages: { "": { version: "2" } } })

  // 1. Same lockfile + existing node_modules -> cp -cR succeeds, npm ci skipped, build.mjs runs.
  const rootReuse = packageInstall()
  fs.writeFileSync(path.join(rootReuse, "package-lock.json"), lockV1)
  fs.mkdirSync(path.join(rootReuse, "node_modules", "sample-dep"), { recursive: true })
  fs.writeFileSync(path.join(rootReuse, "node_modules", "sample-dep", "index.js"), "module.exports = 1\n")
  const reuseTarball = archiveWithLock("2", lockV1)
  const reuseCalls = []
  const reuseDone = await createUpdater({
    root: rootReuse,
    markerFile: path.join(TMP, "marker-cow-ok.json"),
    fetch: github({ [COMPARE]: compareBody }),
    download: async (_url, file) => fs.copyFileSync(reuseTarball, file),
    run: async (cmd, args, options) => {
      reuseCalls.push([path.basename(cmd), ...args].join(" "))
      if (args[0] === "cli.mjs") return { code: 0, stdout: "", stderr: "" }
      // Use real cp -cR on macOS (or fall back via fs.cpSync in fake only if non-darwin).
      if (path.basename(cmd) === "cp" && process.platform !== "darwin") {
        fs.cpSync(args[1], args[2], { recursive: true })
        return { code: 0, stdout: "", stderr: "" }
      }
      return runCommand(cmd, args, options)
    },
  }).apply()
  assert.equal(reuseDone.state, "updated", reuseDone.error)
  assert.ok(reuseCalls.some((c) => c.startsWith("cp -cR ")), `expected cp -cR call: ${reuseCalls.join("\n")}`)
  assert.ok(!reuseCalls.some((c) => c.startsWith("npm ci")), `npm ci must be skipped when cp -cR succeeds: ${reuseCalls.join("\n")}`)
  assert.ok(reuseCalls.some((c) => c.endsWith(" build.mjs")), `build.mjs must run after reusing node_modules: ${reuseCalls.join("\n")}`)
  assert.equal(fs.readFileSync(path.join(rootReuse, "dist", "dezzi.js"), "utf8"), "rebuilt-2")
  assert.ok(fs.existsSync(path.join(rootReuse, "node_modules", "sample-dep", "index.js")), "cloned node_modules landed in updated install")

  // 2. Same lockfile, but cp -cR fails -> falls back cleanly to npm ci.
  const rootCpFail = packageInstall()
  fs.writeFileSync(path.join(rootCpFail, "package-lock.json"), lockV1)
  fs.mkdirSync(path.join(rootCpFail, "node_modules"), { recursive: true })
  const cpFailCalls = []
  const cpFailDone = await createUpdater({
    root: rootCpFail,
    markerFile: path.join(TMP, "marker-cow-fail.json"),
    fetch: github({ [COMPARE]: compareBody }),
    download: async (_url, file) => fs.copyFileSync(reuseTarball, file),
    run: async (cmd, args, options) => {
      cpFailCalls.push([path.basename(cmd), ...args].join(" "))
      if (path.basename(cmd) === "cp") return { code: 1, stdout: "", stderr: "clonefile not supported" }
      return fakeRun([], {})(cmd, args, options)
    },
  }).apply()
  assert.equal(cpFailDone.state, "updated", cpFailDone.error)
  assert.ok(cpFailCalls.some((c) => c.startsWith("cp -cR ")))
  assert.ok(cpFailCalls.some((c) => c.startsWith("npm ci --omit=dev")), `expected npm ci fallback: ${cpFailCalls.join("\n")}`)

  // 3. Different lockfile -> skips cp -cR and runs npm ci directly.
  const rootDiff = packageInstall()
  fs.writeFileSync(path.join(rootDiff, "package-lock.json"), lockV1)
  fs.mkdirSync(path.join(rootDiff, "node_modules"), { recursive: true })
  const diffTarball = archiveWithLock("3", lockV2)
  const diffCalls = []
  const diffDone = await createUpdater({
    root: rootDiff,
    markerFile: path.join(TMP, "marker-cow-diff.json"),
    fetch: github({ [COMPARE]: compareBody }),
    download: async (_url, file) => fs.copyFileSync(diffTarball, file),
    run: fakeRun(diffCalls),
  }).apply()
  assert.equal(diffDone.state, "updated", diffDone.error)
  assert.ok(!diffCalls.some((c) => c.startsWith("cp -cR ")), `cp -cR must not run when lockfile changed: ${diffCalls.join("\n")}`)
  assert.ok(diffCalls.some((c) => c.startsWith("npm ci --omit=dev")), `expected npm ci when lockfile changed: ${diffCalls.join("\n")}`)
})

await check("POST /api/update/check triggers on-demand check on the start screen and 404s without an updater", async () => {
  const { upstream, install } = gitInstall()
  publish(upstream, "2", "On-demand check commit")
  const updater = createUpdater({ root: install, markerFile: path.join(TMP, "marker-route.json") })
  const screen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {}, updater })
  try {
    assert.equal((await fetch(`${screen.url}/api/update`).then((r) => r.json())).state, "idle")
    const res = await fetch(`${screen.url}/api/update/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.state, "available")
    assert.equal(body.behind, 1)
    assert.equal(body.openEditors, 0)
    assert.match(body.compareUrl, /^https:\/\/github\.com\/example\/dezzi\/compare\/[0-9a-f]{7}\.\.\.[0-9a-f]{7}$/)
  } finally {
    screen.close()
  }

  const noUpdaterScreen = await createStartScreen({ host: "127.0.0.1", port: 0, log: () => {} })
  try {
    const res = await fetch(`${noUpdaterScreen.url}/api/update/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    assert.equal(res.status, 404)
  } finally {
    noUpdaterScreen.close()
  }
})

fs.rmSync(TMP, { recursive: true, force: true })
if (REAL_HOME === undefined) delete process.env.HOME
else process.env.HOME = REAL_HOME
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
