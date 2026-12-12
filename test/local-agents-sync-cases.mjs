/**
 * Cases for tools/check-local-agents-sync.mjs: the Agentic Video Editor's
 * copy of runtime/local-agents/ (packages/local-agents/src/upstream/) must
 * equal this repository's byte for byte.
 *
 * The claims:
 *   - one changed byte, a file the copy lacks and a file only the copy has
 *     each fail, and name the file; files that are not runtime modules or
 *     declarations are not compared;
 *   - no AVE checkout, or one older than packages/local-agents/, is skipped
 *     (a public clone has no AVE beside it), while a DEZZI_AVE_ROOT that
 *     names no folder fails, and so does an AVE that declares
 *     @ave/local-agents without its copy;
 *   - a linked worktree finds the AVE beside its main checkout, with no
 *     variable set;
 *   - a drift fails `node tools/check-local-agents-sync.mjs` with exit 1 and
 *     the sync command; `--sync` runs AVE's own script with AVE_DEZZI_ROOT set
 *     to this repository;
 *   - `npm run verify` runs the check and `npm run sync:ave` the sync;
 *   - when an AVE checkout with the copy is on disk (DEZZI_AVE_ROOT, else
 *     ../../explainer-videos/agentic-video-editor), it matches now.
 *
 * Safe beside other suites: temp folders only; the live comparison reads.
 *
 * Usage: node test/local-agents-sync-cases.mjs
 */

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { PACKAGE_DIR } from "./host.mjs"
import { COPY_DIR, RUNTIME_DIR, aveRootOf, checkLocalAgentsSync, compareLocalAgents, mainCheckoutOf } from "../tools/check-local-agents-sync.mjs"

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message.split("\n").join("\n       ")}`)
  }
}

// host.mjs gives the folder with a trailing slash; the tool names it without.
const ROOT = path.resolve(PACKAGE_DIR)
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-local-agents-sync-")))
const TOOL = path.join(ROOT, "tools", "check-local-agents-sync.mjs")
const RUNTIME = path.join(ROOT, RUNTIME_DIR)
let serial = 0

/** A fresh AVE-shaped folder whose copy holds the real runtime files, byte for byte. */
function fakeAve({ copy = true } = {}) {
  const ave = path.join(tmp, `ave-${(serial += 1)}`)
  fs.mkdirSync(ave, { recursive: true })
  if (!copy) return ave
  const dir = path.join(ave, COPY_DIR)
  fs.mkdirSync(dir, { recursive: true })
  for (const name of fs.readdirSync(RUNTIME)) if (/\.(?:mjs|d\.ts|d\.mts)$/.test(name)) fs.copyFileSync(path.join(RUNTIME, name), path.join(dir, name))
  return ave
}

/** Flip one byte of a copied file in place. */
function flipByte(file, at = 0) {
  const bytes = fs.readFileSync(file)
  bytes[at] ^= 0x01
  fs.writeFileSync(file, bytes)
}

function runTool(args, env) {
  const clean = { ...process.env }
  delete clean.DEZZI_AVE_ROOT
  return spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", env: { ...clean, ...env } })
}

console.log("Comparing the runtime with a copy")

await check("a copy equal byte for byte is clean, and every runtime module and declaration is compared", () => {
  const result = compareLocalAgents(RUNTIME, path.join(fakeAve(), COPY_DIR))
  assert.equal(result.clean, true)
  assert.ok(result.files >= 10, `${result.files} files compared`)
})

await check("one changed byte fails and names the file", () => {
  const copy = path.join(fakeAve(), COPY_DIR)
  flipByte(path.join(copy, "runs.mjs"), 100)
  assert.deepEqual(compareLocalAgents(RUNTIME, copy), { files: compareLocalAgents(RUNTIME, RUNTIME).files, missing: [], extra: [], changed: ["runs.mjs"], clean: false })
})

await check("a declaration the copy lacks and a file only the copy has both fail", () => {
  const copy = path.join(fakeAve(), COPY_DIR)
  fs.rmSync(path.join(copy, "index.d.mts"))
  fs.writeFileSync(path.join(copy, "patch.mjs"), "export const local = 1\n")
  const result = compareLocalAgents(RUNTIME, copy)
  assert.deepEqual([result.missing, result.extra, result.changed, result.clean], [["index.d.mts"], ["patch.mjs"], [], false])
})

await check("a file that is not a module or a declaration is not copied, so it is not compared", () => {
  const source = path.join(tmp, "source-notes")
  const copy = path.join(tmp, "copy-notes")
  fs.mkdirSync(source)
  fs.mkdirSync(copy)
  for (const dir of [source, copy]) fs.writeFileSync(path.join(dir, "a.mjs"), "export const a = 1\n")
  fs.writeFileSync(path.join(source, "README.md"), "notes\n")
  fs.writeFileSync(path.join(source, ".DS_Store"), "x")
  assert.equal(compareLocalAgents(source, copy).clean, true)
})

console.log("\nWhich AVE checkout, and when the check skips")

await check("DEZZI_AVE_ROOT wins; else the AVE checkout beside this repository", () => {
  assert.equal(aveRootOf("/x/design-layer/app", {}), path.resolve("/x/explainer-videos/agentic-video-editor"))
  assert.equal(aveRootOf("/x/design-layer/app", { DEZZI_AVE_ROOT: "/y/ave" }), path.resolve("/y/ave"))
})

await check("no AVE beside a bare clone skips, and so does an AVE without packages/local-agents yet", () => {
  const lonely = path.join(tmp, "lonely", "clone", "dezzi")
  fs.mkdirSync(path.join(lonely, RUNTIME_DIR), { recursive: true })
  assert.equal(checkLocalAgentsSync(lonely, {}).status, "skip")
  assert.equal(checkLocalAgentsSync(ROOT, { DEZZI_AVE_ROOT: fakeAve({ copy: false }) }).status, "skip")
})

await check("a linked worktree resolves the AVE beside its main checkout, so drift is checked from .worktrees/<name> with no variable", () => {
  const main = path.join(tmp, "Projects", "design-layer", "app")
  fs.mkdirSync(main, { recursive: true })
  const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } })
  assert.equal(git(main, "init", "-q").status, 0)
  fs.writeFileSync(path.join(main, "a.txt"), "a\n")
  git(main, "add", "a.txt")
  assert.equal(git(main, "commit", "-q", "-m", "a").status, 0)
  const linked = path.join(tmp, "Projects", "design-layer", ".worktrees", "wt-x")
  assert.equal(git(main, "worktree", "add", "-q", linked).status, 0)
  assert.equal(fs.realpathSync(mainCheckoutOf(linked)), fs.realpathSync(main))
  assert.equal(fs.realpathSync(mainCheckoutOf(main)), fs.realpathSync(main))
  assert.equal(aveRootOf(linked, {}), path.resolve(fs.realpathSync(main), "..", "..", "explainer-videos", "agentic-video-editor"))
  // Beside that AVE, the worktree's check compares instead of skipping.
  const ave = aveRootOf(linked, {})
  fs.mkdirSync(path.join(ave, COPY_DIR), { recursive: true })
  for (const name of fs.readdirSync(RUNTIME)) if (/\.(?:mjs|d\.ts|d\.mts)$/.test(name)) fs.copyFileSync(path.join(RUNTIME, name), path.join(ave, COPY_DIR, name))
  fs.mkdirSync(path.join(linked, RUNTIME_DIR), { recursive: true })
  for (const name of fs.readdirSync(RUNTIME)) fs.copyFileSync(path.join(RUNTIME, name), path.join(linked, RUNTIME_DIR, name))
  assert.equal(checkLocalAgentsSync(linked, {}).status, "pass")
})

await check("an AVE that declares @ave/local-agents without its copy fails instead of skipping", () => {
  const own = fakeAve({ copy: false })
  fs.mkdirSync(path.join(own, "packages", "local-agents"), { recursive: true })
  fs.writeFileSync(path.join(own, "packages", "local-agents", "package.json"), JSON.stringify({ name: "@ave/local-agents" }))
  const verdict = checkLocalAgentsSync(ROOT, { DEZZI_AVE_ROOT: own })
  assert.equal(verdict.status, "fail")
  assert.match(verdict.lines[0], /declares @ave\/local-agents but has no/)
  const user = fakeAve({ copy: false })
  fs.mkdirSync(path.join(user, "apps", "server"), { recursive: true })
  fs.writeFileSync(path.join(user, "apps", "server", "package.json"), JSON.stringify({ name: "@ave/server", dependencies: { "@ave/local-agents": "workspace:*" } }))
  assert.equal(checkLocalAgentsSync(ROOT, { DEZZI_AVE_ROOT: user }).status, "fail")
})

await check("a DEZZI_AVE_ROOT that names no folder fails, so a typo never passes as skipped", () => {
  const verdict = checkLocalAgentsSync(ROOT, { DEZZI_AVE_ROOT: path.join(tmp, "no-such-ave") })
  assert.equal(verdict.status, "fail")
  assert.match(verdict.lines[0], /names no folder/)
})

console.log("\nThe command verify runs")

await check("in sync: exit 0 with a PASS line", () => {
  const run = runTool([], { DEZZI_AVE_ROOT: fakeAve() })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /^PASS local-agents sync/m)
})

await check("one changed byte: exit 1, the file named, and the exact sync command for both repositories", () => {
  const ave = fakeAve()
  flipByte(path.join(ave, COPY_DIR, "catalog.mjs"), 10)
  const run = runTool([], { DEZZI_AVE_ROOT: ave })
  assert.equal(run.status, 1, run.stdout)
  assert.match(run.stderr, /^FAIL local-agents sync/m)
  assert.match(run.stderr, /differs\s+catalog\.mjs/)
  assert.ok(run.stderr.includes(`DEZZI_AVE_ROOT=${ave} npm run sync:ave`), run.stderr)
  assert.ok(run.stderr.includes(`AVE_DEZZI_ROOT=${ROOT} pnpm sync:local-agents`), run.stderr)
})

await check("--sync runs AVE's tools/sync-local-agents.mjs with AVE_DEZZI_ROOT set to this repository, and passes on its exit code", () => {
  const ave = fakeAve({ copy: false })
  const seen = path.join(ave, "seen.txt")
  fs.mkdirSync(path.join(ave, "tools"))
  fs.writeFileSync(path.join(ave, "tools", "sync-local-agents.mjs"), `import fs from "node:fs"\nfs.writeFileSync(${JSON.stringify(seen)}, process.env.AVE_DEZZI_ROOT)\nprocess.exit(3)\n`)
  const run = runTool(["--sync"], { DEZZI_AVE_ROOT: ave })
  assert.equal(run.status, 3, run.stderr)
  assert.equal(fs.readFileSync(seen, "utf8"), ROOT)
  const missing = runTool(["--sync"], { DEZZI_AVE_ROOT: fakeAve({ copy: false }) })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /sync-local-agents\.mjs/)
})

await check("npm run verify runs the check, and npm run sync:ave runs the sync", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
  assert.match(pkg.scripts.verify, /node tools\/check-local-agents-sync\.mjs(?! --sync)/)
  assert.equal(pkg.scripts["sync:ave"], "node tools/check-local-agents-sync.mjs --sync")
})

console.log("\nThe AVE checkout on this machine")

const liveAve = aveRootOf(ROOT)
const liveScript = path.join(liveAve, "tools", "sync-local-agents.mjs")
if (fs.existsSync(liveScript)) {
  await check("AVE's own sync script copies this runtime into a scratch AVE, and the check then passes", () => {
    const ave = fakeAve({ copy: false })
    fs.mkdirSync(path.join(ave, "tools"))
    fs.copyFileSync(liveScript, path.join(ave, "tools", "sync-local-agents.mjs"))
    const sync = runTool(["--sync"], { DEZZI_AVE_ROOT: ave })
    assert.equal(sync.status, 0, sync.stderr + sync.stdout)
    const manifest = JSON.parse(fs.readFileSync(path.join(ave, "packages", "local-agents", "upstream.json"), "utf8"))
    assert.deepEqual(Object.keys(manifest.files), fs.readdirSync(path.join(ave, COPY_DIR)).sort())
    assert.equal(checkLocalAgentsSync(ROOT, { DEZZI_AVE_ROOT: ave }).status, "pass")
  })
} else {
  console.log(`  note no AVE sync script at ${liveScript}; the round trip did not run`)
}

const live = checkLocalAgentsSync(ROOT)
if (live.status === "skip") {
  console.log(`  note no AVE copy to compare at ${liveAve}; the live comparison did not run`)
} else {
  await check(`the AVE checkout at ${liveAve} holds this runtime byte for byte`, () => {
    assert.equal(live.status, "pass", live.lines.join("\n"))
  })
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
