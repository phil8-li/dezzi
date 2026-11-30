/**
 * What a run changed, and the way back (runtime/run-checkpoint.mjs).
 *
 * The claim: a snapshot leaves the repository's index, refs and working files
 * exactly as they were; the files a run touched are the difference of two
 * snapshots; undo puts every one back only if all are still as the run left
 * them, never writes outside the project root, and does not depend on git
 * objects surviving `git gc`.
 *
 * Everything happens in temporary folders, with HOME pointed at one so the
 * checkpoints land in a throwaway state folder.
 *
 * Usage: node test/run-checkpoint-cases.mjs
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-checkpoint-cases-")))
process.env.HOME = path.join(tmp, "home")
fs.mkdirSync(process.env.HOME)

const { checkpointDir, discardSnapshot, finishCheckpoint, ignoredPaths, pruneCheckpoints, readCheckpoint, repoOf, safeProjectPath, takeSnapshot, undoRun } = await import("../runtime/run-checkpoint.mjs")
const { stateRoot } = await import("../runtime/state-dir.mjs")

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack ?? error.message}`)
  }
}

const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
const git = (cwd, ...args) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "advice.addEmbeddedRepo=false", ...args], { cwd, env: gitEnv, encoding: "utf8" })

let seq = 0
const runId = () => `run_test_${++seq}_${crypto.randomBytes(3).toString("hex")}`

function repo({ commit = true } = {}) {
  const root = fs.mkdtempSync(path.join(tmp, "repo-"))
  git(root, "init", "-q", "-b", "main")
  fs.writeFileSync(path.join(root, ".gitignore"), "ignored.txt\nnode_modules/\n")
  fs.mkdirSync(path.join(root, "src"))
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'hello'\n")
  fs.writeFileSync(path.join(root, "src", "gone.ts"), "export const old = 1\n")
  fs.writeFileSync(path.join(root, "run.sh"), "#!/bin/sh\necho hi\n")
  fs.chmodSync(path.join(root, "run.sh"), 0o755)
  if (commit) {
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "first")
  }
  return root
}

function fingerprint(root) {
  const gitDir = path.join(root, ".git")
  const index = path.join(gitDir, "index")
  return {
    index: fs.existsSync(index) ? crypto.createHash("sha256").update(fs.readFileSync(index)).digest("hex") : null,
    refs: git(root, "for-each-ref", "--format=%(refname) %(objectname)"),
    head: fs.readFileSync(path.join(gitDir, "HEAD"), "utf8"),
    status: git(root, "status", "--porcelain=v1", "--untracked-files=all", "--ignored"),
    stash: git(root, "stash", "list"),
    objects: countFiles(path.join(gitDir, "objects")),
  }
}

function countFiles(folder) {
  let count = 0
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) count += entry.isDirectory() ? countFiles(path.join(folder, entry.name)) : 1
  return count
}

/** Git reading a snapshot's tree, which lives in its throwaway object store. */
const gitSnap = (root, snap, ...args) =>
  execFileSync("git", args, { cwd: root, env: { ...gitEnv, GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(snap.store, "objects") }, encoding: "utf8" })

const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8")

await check("a snapshot touches no index, ref, stash, object or working file", async () => {
  const root = repo()
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'staged'\n")
  git(root, "add", "src/app.ts")
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'unstaged'\n")
  fs.writeFileSync(path.join(root, "untracked.ts"), "x\n")
  fs.writeFileSync(path.join(root, "ignored.txt"), "secret\n")
  const before = fingerprint(root)
  const snap = await takeSnapshot(root)
  assert.equal(snap.available, true, snap.reason)
  assert.match(snap.tree, /^[0-9a-f]{40,64}$/)
  assert.deepEqual(fingerprint(root), before)
  // The tree holds what is on disk, ignores honored.
  const listed = gitSnap(root, snap, "ls-tree", "-r", "--name-only", snap.tree).split("\n")
  assert.ok(listed.includes("untracked.ts"))
  assert.ok(!listed.includes("ignored.txt"))
  assert.equal(gitSnap(root, snap, "show", `${snap.tree}:src/app.ts`), "export const word = 'unstaged'\n")
  const store = snap.store
  assert.ok(store && fs.existsSync(path.join(store, "objects")))
  discardSnapshot(snap)
  assert.equal(fs.existsSync(store), false, "the throwaway store is gone")
})

await check("a project's core.fsmonitor program never runs during a snapshot, a checkpoint or an ignore check (security F11)", async () => {
  const root = repo()
  const sentinel = path.join(tmp, "fsmonitor-ran")
  const hook = path.join(tmp, "fsmonitor-hook.sh")
  fs.writeFileSync(hook, `#!/bin/sh\ntouch ${JSON.stringify(sentinel)}\nexit 1\n`)
  fs.chmodSync(hook, 0o755)
  git(root, "config", "core.fsmonitor", hook)
  // The hook is live for git itself: the project really does name it.
  git(root, "status", "--porcelain")
  assert.equal(fs.existsSync(sentinel), true, "git status runs the project's fsmonitor")
  fs.rmSync(sentinel)
  const before = await takeSnapshot(root)
  assert.equal(before.available, true, before.reason)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'bye'\n")
  const saved = await finishCheckpoint({ runId: runId(), before })
  assert.equal(saved.available, true, saved.reason)
  assert.equal((await ignoredPaths(root, [path.join(root, "ignored.txt")])).ok, true)
  assert.equal(fs.existsSync(sentinel), false, "DesignLayer's git ran the project's fsmonitor")
})

await check("a run's edits, creations and deletions are found, and undo puts them back", async () => {
  const root = repo()
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'bye'\n")
  fs.writeFileSync(path.join(root, "src", "new.ts"), "export const n = 2\n")
  fs.mkdirSync(path.join(root, "deep", "er"), { recursive: true })
  fs.writeFileSync(path.join(root, "deep", "er", "x.bin"), Buffer.from([0, 1, 2, 255]))
  fs.rmSync(path.join(root, "src", "gone.ts"))
  fs.writeFileSync(path.join(root, "run.sh"), "#!/bin/sh\necho changed\n")
  fs.writeFileSync(path.join(root, "ignored.txt"), "not tracked by the checkpoint\n")
  const id = runId()
  const saved = await finishCheckpoint({ runId: id, before })
  assert.equal(saved.available, true, saved.reason)
  const byPath = Object.fromEntries(saved.files.map((file) => [file.path, file.change]))
  assert.deepEqual(byPath, { "deep/er/x.bin": "created", "run.sh": "modified", "src/app.ts": "modified", "src/gone.ts": "deleted", "src/new.ts": "created" })
  assert.ok(fs.existsSync(path.join(stateRoot(), "runs", id, "checkpoint.json")))
  const statusBeforeUndo = git(root, "status", "--porcelain")
  assert.ok(statusBeforeUndo.length > 0)

  const undone = await undoRun(id, { projectRoot: root })
  assert.equal(undone.ok, true, JSON.stringify(undone))
  assert.equal(read(root, "src/app.ts"), "export const word = 'hello'\n")
  assert.equal(read(root, "src/gone.ts"), "export const old = 1\n")
  assert.equal(read(root, "run.sh"), "#!/bin/sh\necho hi\n")
  assert.equal(fs.statSync(path.join(root, "run.sh")).mode & 0o111, 0o111, "the executable bit comes back")
  assert.equal(fs.existsSync(path.join(root, "src", "new.ts")), false)
  assert.equal(fs.existsSync(path.join(root, "deep", "er", "x.bin")), false)
  assert.equal(git(root, "status", "--porcelain", "--untracked-files=all"), "", "the tree is back to the commit")
  assert.equal(read(root, "ignored.txt"), "not tracked by the checkpoint\n", "an ignored file is not touched")
  assert.equal((await undoRun(id, { projectRoot: root })).reason, "already-undone")
})

await check("undo refuses everything if one file changed after the run; partial restores the rest", async () => {
  const root = repo()
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'agent'\n")
  fs.writeFileSync(path.join(root, "src", "new.ts"), "agent made this\n")
  fs.rmSync(path.join(root, "src", "gone.ts"))
  const id = runId()
  await finishCheckpoint({ runId: id, before })
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'person'\n")
  fs.writeFileSync(path.join(root, "src", "gone.ts"), "the person brought it back\n")

  const refused = await undoRun(id, { projectRoot: root })
  assert.equal(refused.ok, false)
  assert.equal(refused.reason, "changed-since")
  assert.deepEqual(refused.conflicts.map((c) => [c.path, c.why]).sort(), [["src/app.ts", "edited since"], ["src/gone.ts", "created again since"]])
  assert.equal(read(root, "src/app.ts"), "export const word = 'person'\n", "nothing restored")
  assert.equal(read(root, "src/new.ts"), "agent made this\n", "nothing restored")

  const partial = await undoRun(id, { partial: true, projectRoot: root })
  assert.equal(partial.ok, true)
  assert.deepEqual(partial.restored, ["src/new.ts"])
  assert.equal(fs.existsSync(path.join(root, "src", "new.ts")), false)
  assert.equal(read(root, "src/app.ts"), "export const word = 'person'\n")
})

await check("undo still works after git gc prunes the unreachable objects", async () => {
  const root = repo()
  fs.writeFileSync(path.join(root, "draft.ts"), "uncommitted draft\n")
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "draft.ts"), "agent rewrote the draft\n")
  const id = runId()
  await finishCheckpoint({ runId: id, before })
  git(root, "reflog", "expire", "--expire=now", "--all")
  git(root, "gc", "-q", "--prune=now")
  assert.throws(() => git(root, "cat-file", "-e", before.tree), "the before tree is gone from git")
  const undone = await undoRun(id, { projectRoot: root })
  assert.equal(undone.ok, true)
  assert.equal(read(root, "draft.ts"), "uncommitted draft\n")
})

await check("a repository with no commits yet", async () => {
  const root = repo({ commit: false })
  const before = await takeSnapshot(root)
  assert.equal(before.available, true, before.reason)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "changed\n")
  fs.writeFileSync(path.join(root, "fresh.ts"), "fresh\n")
  const id = runId()
  const saved = await finishCheckpoint({ runId: id, before })
  assert.deepEqual(saved.files.map((f) => `${f.change} ${f.path}`).sort(), ["created fresh.ts", "modified src/app.ts"])
  assert.equal(fs.existsSync(path.join(root, ".git", "index")), false, "no index was created")
  assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
  assert.equal(read(root, "src/app.ts"), "export const word = 'hello'\n")
  assert.equal(fs.existsSync(path.join(root, "fresh.ts")), false)
})

await check("a project in a subfolder of a repository sees only its own files", async () => {
  const root = repo()
  const project = path.join(root, "src")
  const before = await takeSnapshot(project)
  assert.equal(before.prefix, "src")
  fs.writeFileSync(path.join(root, "src", "app.ts"), "inside\n")
  fs.writeFileSync(path.join(root, "outside.ts"), "outside\n")
  const id = runId()
  const saved = await finishCheckpoint({ runId: id, before })
  assert.deepEqual(saved.files.map((f) => f.path), ["app.ts"])
  assert.equal((await undoRun(id, { projectRoot: project })).ok, true)
  assert.equal(read(root, "src/app.ts"), "export const word = 'hello'\n")
  assert.equal(read(root, "outside.ts"), "outside\n")
})

await check("a folder that is not a git repository has no checkpoint, with a reason", async () => {
  const plain = fs.mkdtempSync(path.join(tmp, "plain-"))
  const snap = await takeSnapshot(plain)
  assert.equal(snap.available, false)
  assert.match(snap.reason, /not a git repository/)
  const saved = await finishCheckpoint({ runId: runId(), before: snap })
  assert.equal(saved.available, false)
})

await check("a snapshot over its time bound is unavailable, not a hang", async () => {
  const root = repo()
  const snap = await takeSnapshot(root, { timeoutMs: 1 })
  assert.equal(snap.available, false)
  assert.match(snap.reason, /longer than/)
})

await check("a file over the size cap is reported not undoable; strict undo refuses, partial restores the rest", async () => {
  const root = repo()
  fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(100))
  git(root, "add", "big.txt")
  git(root, "commit", "-q", "-m", "big")
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "big.txt"), "y")
  fs.writeFileSync(path.join(root, "src", "app.ts"), "small change\n")
  const id = runId()
  const saved = await finishCheckpoint({ runId: id, before, limits: { maxFileBytes: 50 } })
  const big = saved.files.find((f) => f.path === "big.txt")
  assert.deepEqual(big, { path: "big.txt", change: "modified", undoable: false, reason: "too-large" })
  const record = readCheckpoint(id)
  assert.equal(record.files.find((f) => f.path === "big.txt").before.blob, null, "nothing half-saved")
  const strict = await undoRun(id, { projectRoot: root })
  assert.equal(strict.ok, false)
  assert.equal(strict.reason, "not-undoable")
  const partial = await undoRun(id, { partial: true, projectRoot: root })
  assert.deepEqual(partial.restored, ["src/app.ts"])
  assert.equal(read(root, "big.txt"), "y")
})

await check("the per-run cap stops storing once reached", async () => {
  const root = repo()
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "a\n")
  fs.writeFileSync(path.join(root, "src", "gone.ts"), "b\n")
  const saved = await finishCheckpoint({ runId: runId(), before, limits: { maxRunBytes: 30 } })
  assert.deepEqual(saved.files.map((f) => f.undoable), [true, false])
  assert.equal(saved.files[1].reason, "run-too-large")
})

await check("undo never follows a folder that became a link out of the project", async () => {
  const root = repo()
  const outside = fs.mkdtempSync(path.join(tmp, "outside-"))
  fs.writeFileSync(path.join(outside, "app.ts"), "outside file\n")
  const before = await takeSnapshot(root)
  fs.rmSync(path.join(root, "src", "gone.ts"))
  const id = runId()
  await finishCheckpoint({ runId: id, before })
  fs.rmSync(path.join(root, "src"), { recursive: true })
  fs.symlinkSync(outside, path.join(root, "src"))
  const result = await undoRun(id, { projectRoot: root })
  assert.equal(result.ok, false)
  assert.equal(result.conflicts[0].why, "a folder on the way is now a link")
  const partial = await undoRun(id, { partial: true, projectRoot: root })
  assert.deepEqual(partial.restored, [])
  assert.deepEqual(fs.readdirSync(outside), ["app.ts"], "nothing written outside")
})

await check("a tampered checkpoint path that climbs out is refused", async () => {
  const root = repo()
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "src", "new.ts"), "new\n")
  const id = runId()
  await finishCheckpoint({ runId: id, before })
  const victim = path.join(tmp, "victim.txt")
  fs.writeFileSync(victim, "keep me\n")
  const file = path.join(checkpointDir(id), "checkpoint.json")
  const record = JSON.parse(fs.readFileSync(file, "utf8"))
  record.files[0].path = `../${path.basename(victim)}`
  fs.writeFileSync(file, JSON.stringify(record))
  const result = await undoRun(id, { partial: true, projectRoot: root })
  assert.deepEqual(result.restored, [])
  assert.equal(fs.readFileSync(victim, "utf8"), "keep me\n")
  for (const bad of ["/etc/passwd", "a/../../b", "./a", "a//b", "a\\b", ""]) assert.ok(safeProjectPath(root, bad).error, bad)
  assert.throws(() => checkpointDir("../escape"))
  assert.equal((await undoRun("../escape")).reason, "no-checkpoint")
})

await check("pruning keeps the newest N checkpoints of a project and leaves other projects alone", async () => {
  const root = repo()
  const other = repo()
  const ids = []
  for (let index = 0; index < 4; index += 1) {
    const before = await takeSnapshot(root)
    fs.writeFileSync(path.join(root, "src", "app.ts"), `v${index}\n`)
    const id = runId()
    await finishCheckpoint({ runId: id, before })
    ids.push(id)
  }
  const otherBefore = await takeSnapshot(other)
  const otherId = runId()
  await finishCheckpoint({ runId: otherId, before: otherBefore })
  const removed = pruneCheckpoints(root, { keep: 2 })
  assert.equal(removed.length, 2)
  assert.deepEqual(new Set(removed), new Set(ids.slice(0, 2)))
  assert.ok(readCheckpoint(ids[3]) && readCheckpoint(ids[2]))
  assert.equal(readCheckpoint(ids[0]), null)
  assert.ok(readCheckpoint(otherId))
})

// ── Review findings (wave-1 B4, m1, m2, m4; second review B6, B7, B8, M1, M4–M8) ──

/** A run: snapshot, `act` edits the tree, checkpoint. */
async function runOn(root, act, options = {}) {
  const before = await takeSnapshot(root)
  assert.equal(before.available, true, before.reason)
  await act()
  const id = runId()
  const saved = await finishCheckpoint({ runId: id, before, ...options })
  assert.equal(saved.available, true, saved.reason)
  return { id, saved }
}

const mode = (root, rel) => fs.statSync(path.join(root, rel)).mode & 0o777
const caseInsensitive = (() => {
  const probe = fs.mkdtempSync(path.join(tmp, "Case-"))
  return fs.existsSync(probe.replace(/Case-/, "case-"))
})()

await check("undo writes the bytes that were on disk: CRLF line endings survive (B4)", async () => {
  const root = repo()
  fs.writeFileSync(path.join(root, ".gitattributes"), "*.txt text eol=crlf\n")
  fs.writeFileSync(path.join(root, "crlf.txt"), "line1\r\nline2\r\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "crlf")
  const { id } = await runOn(root, () => fs.writeFileSync(path.join(root, "crlf.txt"), "agent\r\n"))
  const undone = await undoRun(id, { projectRoot: root })
  assert.equal(undone.ok, true, JSON.stringify(undone))
  assert.equal(read(root, "crlf.txt"), "line1\r\nline2\r\n")
})

await check("a private file stays private: undo keeps its mode, the state folder is 0600/0700 (M6)", async () => {
  const root = repo()
  fs.writeFileSync(path.join(root, "secret.ts"), "export const key = 1\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "secret")
  fs.chmodSync(path.join(root, "secret.ts"), 0o600)
  const { id } = await runOn(root, () => fs.writeFileSync(path.join(root, "secret.ts"), "export const key = 2\n"))
  const dir = checkpointDir(id)
  assert.equal(fs.statSync(path.join(dir, "checkpoint.json")).mode & 0o777, 0o600)
  for (const blob of fs.readdirSync(path.join(dir, "blobs"))) assert.equal(fs.statSync(path.join(dir, "blobs", blob)).mode & 0o777, 0o600)
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(stateRoot(), "runs")).mode & 0o777, 0o700)
  assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
  assert.equal(read(root, "secret.ts"), "export const key = 1\n")
  assert.equal(mode(root, "secret.ts"), 0o600)
})

await check("a chmod after the run is a change since: strict undo refuses (M6)", async () => {
  const root = repo()
  const { id } = await runOn(root, () => fs.writeFileSync(path.join(root, "src", "app.ts"), "agent\n"))
  fs.chmodSync(path.join(root, "src", "app.ts"), 0o755)
  const refused = await undoRun(id, { projectRoot: root })
  assert.equal(refused.reason, "changed-since")
  assert.deepEqual(refused.conflicts, [{ path: "src/app.ts", why: "permissions changed since" }])
  assert.equal(read(root, "src/app.ts"), "agent\n")
})

await check("a folder the run turned into a file undoes cleanly (B6)", async () => {
  const root = repo()
  const { id, saved } = await runOn(root, () => {
    fs.rmSync(path.join(root, "src"), { recursive: true })
    fs.writeFileSync(path.join(root, "src"), "now a file\n")
  })
  assert.deepEqual(saved.files.map((f) => `${f.change} ${f.path}`).sort(), ["created src", "deleted src/app.ts", "deleted src/gone.ts"])
  const undone = await undoRun(id, { projectRoot: root })
  assert.equal(undone.ok, true, JSON.stringify(undone))
  assert.equal(read(root, "src/app.ts"), "export const word = 'hello'\n")
  assert.equal(read(root, "src/gone.ts"), "export const old = 1\n")
})

await check("a file the run turned into a folder undoes cleanly (B6)", async () => {
  const root = repo()
  const { id } = await runOn(root, () => {
    fs.rmSync(path.join(root, "run.sh"))
    fs.mkdirSync(path.join(root, "run.sh"))
    fs.writeFileSync(path.join(root, "run.sh", "inner.ts"), "x\n")
  })
  const undone = await undoRun(id, { projectRoot: root })
  assert.equal(undone.ok, true, JSON.stringify(undone))
  assert.ok(fs.statSync(path.join(root, "run.sh")).isFile())
  assert.equal(read(root, "run.sh"), "#!/bin/sh\necho hi\n")
  assert.equal(mode(root, "run.sh") & 0o111, 0o111)
})

await check("when one half of a folder/file swap cannot come back, the other half is kept (B6)", async () => {
  const root = repo()
  const { id } = await runOn(root, () => {
    fs.rmSync(path.join(root, "src"), { recursive: true })
    fs.writeFileSync(path.join(root, "src"), "now a file\n")
  })
  // The saved copies of the folder's files are damaged: they cannot come back.
  for (const blob of fs.readdirSync(path.join(checkpointDir(id), "blobs"))) fs.writeFileSync(path.join(checkpointDir(id), "blobs", blob), "garbage")
  assert.equal((await undoRun(id, { projectRoot: root })).reason, "changed-since")
  const partial = await undoRun(id, { partial: true, projectRoot: root })
  assert.equal(partial.ok, true)
  assert.deepEqual(partial.restored, [])
  assert.equal(read(root, "src"), "now a file\n", "the run's file is kept, not deleted with nothing in its place")
})

await check("a case-only rename on a case-insensitive volume undoes cleanly, or keeps both (B6)", async () => {
  if (!caseInsensitive) return
  const root = repo()
  fs.writeFileSync(path.join(root, "src", "button.tsx"), "old button\n")
  const { id, saved } = await runOn(root, () => {
    fs.rmSync(path.join(root, "src", "button.tsx"))
    fs.writeFileSync(path.join(root, "src", "Button.tsx"), "new button\n")
  })
  assert.deepEqual(saved.files.map((f) => `${f.change} ${f.path}`).sort(), ["created src/Button.tsx", "deleted src/button.tsx"])
  const undone = await undoRun(id, { projectRoot: root })
  assert.equal(undone.ok, true, JSON.stringify(undone))
  assert.ok(fs.readdirSync(path.join(root, "src")).includes("button.tsx"))
  assert.ok(!fs.readdirSync(path.join(root, "src")).includes("Button.tsx"))
  assert.equal(read(root, "src/button.tsx"), "old button\n")

  const again = await runOn(root, () => {
    fs.rmSync(path.join(root, "src", "button.tsx"))
    fs.writeFileSync(path.join(root, "src", "Button.tsx"), "new button\n")
  })
  for (const blob of fs.readdirSync(path.join(checkpointDir(again.id), "blobs"))) fs.writeFileSync(path.join(checkpointDir(again.id), "blobs", blob), "garbage")
  const partial = await undoRun(again.id, { partial: true, projectRoot: root })
  assert.equal(partial.ok, true)
  assert.equal(read(root, "src/Button.tsx"), "new button\n", "never both gone")
})

await check("a tampered checkpoint cannot write into .git, read outside the state folder, or name another project (B7)", async () => {
  const root = repo()
  const { id } = await runOn(root, () => fs.writeFileSync(path.join(root, "src", "app.ts"), "agent\n"))
  const file = path.join(checkpointDir(id), "checkpoint.json")
  const original = JSON.parse(fs.readFileSync(file, "utf8"))
  const tamper = (edit) => {
    const record = structuredClone(original)
    edit(record)
    fs.writeFileSync(file, JSON.stringify(record))
  }
  for (const hook of [".git/hooks/pre-commit", ".GIT/hooks/pre-commit", "sub/.Git/config"]) {
    tamper((record) => {
      record.files[0].path = hook
      record.files[0].before.mode = "100755"
    })
    const result = await undoRun(id, { partial: true, projectRoot: root })
    assert.deepEqual(result.restored, [], hook)
    assert.equal(fs.existsSync(path.join(root, ".git", "hooks", "pre-commit")), false, hook)
  }
  tamper((record) => (record.files[0].before.blob = "../../../../../../dev/zero"))
  assert.equal((await undoRun(id, { projectRoot: root })).ok, false, "a blob outside the state folder is refused without reading it")
  for (const broken of [(r) => (r.files = [null]), (r) => delete r.files[0].after, (r) => (r.files[0].change = "sideways"), (r) => (r.files = [r.files[0], r.files[0]])]) {
    tamper(broken)
    const result = await undoRun(id, { projectRoot: root })
    assert.equal(result.ok, false)
    assert.equal(result.reason, "no-checkpoint")
  }
  fs.writeFileSync(file, "{ not json")
  assert.equal((await undoRun(id, { projectRoot: root })).reason, "no-checkpoint")
  const elsewhere = fs.mkdtempSync(path.join(tmp, "elsewhere-"))
  fs.mkdirSync(path.join(elsewhere, "src"))
  tamper((record) => (record.projectRoot = elsewhere))
  assert.equal((await undoRun(id, { projectRoot: root })).reason, "project-missing")
  assert.equal((await undoRun(id, { projectRoot: elsewhere })).ok, false, "elsewhere has none of the run's files")
  assert.deepEqual(fs.readdirSync(path.join(elsewhere, "src")), [])
  tamper(() => {})
  assert.equal((await undoRun(id)).reason, "project-missing", "no project named, no undo")
  assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
})

await check("a damaged saved copy stops a strict undo before the first write (M4)", async () => {
  const root = repo()
  const { id } = await runOn(root, () => {
    fs.writeFileSync(path.join(root, "src", "app.ts"), "agent a\n")
    fs.writeFileSync(path.join(root, "src", "gone.ts"), "agent g\n")
  })
  const record = readCheckpoint(id)
  const goneBlob = record.files.find((f) => f.path === "src/gone.ts").before.blob
  fs.writeFileSync(path.join(checkpointDir(id), ...goneBlob.split("/")), "damaged")
  const refused = await undoRun(id, { projectRoot: root })
  assert.equal(refused.ok, false)
  assert.deepEqual(refused.restored, [])
  assert.deepEqual(refused.conflicts, [{ path: "src/gone.ts", why: "the saved copy is damaged" }])
  assert.equal(read(root, "src/app.ts"), "agent a\n", "nothing restored")
})

await check("a write that fails part way is remembered, and undo again finishes the rest (M4, m2)", async () => {
  const root = repo()
  fs.mkdirSync(path.join(root, "zz"))
  fs.writeFileSync(path.join(root, "zz", "last.ts"), "last\n")
  const { id } = await runOn(root, () => {
    fs.writeFileSync(path.join(root, "src", "app.ts"), "agent a\n")
    fs.writeFileSync(path.join(root, "zz", "last.ts"), "agent z\n")
  })
  fs.chmodSync(path.join(root, "zz"), 0o555)
  let first
  try {
    first = await undoRun(id, { projectRoot: root })
  } finally {
    fs.chmodSync(path.join(root, "zz"), 0o755)
  }
  assert.equal(first.ok, false)
  assert.equal(first.reason, "failed")
  assert.deepEqual(first.restored, ["src/app.ts"])
  assert.equal(read(root, "zz/last.ts"), "agent z\n")
  const retry = await undoRun(id, { projectRoot: root })
  assert.equal(retry.ok, true, JSON.stringify(retry))
  assert.deepEqual(retry.restored.sort(), ["src/app.ts", "zz/last.ts"])
  assert.equal(read(root, "src/app.ts"), "export const word = 'hello'\n")
  assert.equal(read(root, "zz/last.ts"), "last\n")
})

await check("the check just before each write catches an edit made after the first pass (wave-1 gap)", async () => {
  const root = repo()
  const { id } = await runOn(root, () => fs.writeFileSync(path.join(root, "src", "app.ts"), "agent\n"))
  const result = await undoRun(id, { projectRoot: root, onVerified: () => fs.writeFileSync(path.join(root, "src", "app.ts"), "person, a moment ago\n") })
  assert.equal(result.ok, false)
  assert.deepEqual(result.conflicts, [{ path: "src/app.ts", why: "edited since" }])
  assert.equal(read(root, "src/app.ts"), "person, a moment ago\n")
})

await check("edits to assume-unchanged and skip-worktree files are in the checkpoint (m1)", async () => {
  const root = repo()
  git(root, "update-index", "--assume-unchanged", "src/app.ts")
  git(root, "update-index", "--skip-worktree", "src/gone.ts")
  const indexBefore = fingerprint(root).index
  const { id, saved } = await runOn(root, () => {
    fs.writeFileSync(path.join(root, "src", "app.ts"), "agent a\n")
    fs.writeFileSync(path.join(root, "src", "gone.ts"), "agent g\n")
  })
  assert.deepEqual(saved.files.map((f) => f.path).sort(), ["src/app.ts", "src/gone.ts"])
  assert.equal(fingerprint(root).index, indexBefore, "the real index keeps its bits")
  assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
  assert.equal(read(root, "src/app.ts"), "export const word = 'hello'\n")
})

await check("an untracked empty `git init` folder does not break the snapshot (M5)", async () => {
  const root = repo()
  fs.mkdirSync(path.join(root, "scratch"))
  git(path.join(root, "scratch"), "init", "-q")
  fs.writeFileSync(path.join(root, "scratch", "notes.md"), "x\n")
  const { saved } = await runOn(root, () => fs.writeFileSync(path.join(root, "src", "app.ts"), "agent\n"))
  assert.deepEqual(saved.files.map((f) => f.path), ["src/app.ts"])
})

await check("an edit inside a nested repository is recorded as not undoable (M5)", async () => {
  const root = repo()
  const sub = path.join(root, "vendor", "lib")
  fs.mkdirSync(sub, { recursive: true })
  git(sub, "init", "-q", "-b", "main")
  fs.writeFileSync(path.join(sub, "page.tsx"), "v1\n")
  git(sub, "add", "-A")
  git(sub, "commit", "-q", "-m", "sub")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "with nested repo")
  const { id, saved } = await runOn(root, () => fs.writeFileSync(path.join(sub, "page.tsx"), "agent\n"))
  assert.deepEqual(saved.files, [{ path: "vendor/lib", change: "modified", undoable: false, reason: "submodule" }])
  assert.equal((await undoRun(id, { projectRoot: root })).reason, "not-undoable")
})

await check("files the agent reported that the diff cannot show are recorded, never dropped (B8)", async () => {
  const root = repo()
  const outside = fs.mkdtempSync(path.join(tmp, "outside-"))
  fs.writeFileSync(path.join(root, ".gitignore"), "ignored.txt\nnode_modules/\n.env\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "ignore env")
  fs.writeFileSync(path.join(root, ".env"), "API_KEY=real\n")
  const { id, saved } = await runOn(
    root,
    () => {
      fs.writeFileSync(path.join(root, ".env"), "API_KEY=clobbered\n")
      fs.writeFileSync(path.join(root, "src", "app.ts"), "agent\n")
      fs.writeFileSync(path.join(outside, "x.ts"), "outside\n")
    },
    { reported: [path.join(root, ".env"), path.join(root, "src", "app.ts"), "src/gone.ts", path.join(outside, "x.ts"), path.join(root, ".git", "config")] }
  )
  const byPath = Object.fromEntries(saved.files.map((f) => [f.path, f]))
  assert.deepEqual(byPath[".env"], { path: ".env", change: "modified", undoable: false, reason: "ignored", reported: true })
  assert.deepEqual(byPath["src/app.ts"], { path: "src/app.ts", change: "modified", undoable: true, reported: true })
  assert.equal(byPath["src/gone.ts"], undefined, "reported but unchanged is not a change")
  assert.equal(byPath[".git/config"].reason, "outside")
  assert.equal(Object.values(byPath).find((f) => f.path.endsWith("x.ts")).reason, "outside")
  const strict = await undoRun(id, { projectRoot: root })
  assert.equal(strict.reason, "not-undoable")
  assert.equal(read(root, ".env"), "API_KEY=clobbered\n")
  assert.equal(read(root, "src/app.ts"), "agent\n")
})

await check("a file the run did not report is marked reported: false", async () => {
  const root = repo()
  const { saved } = await runOn(root, () => fs.writeFileSync(path.join(root, "src", "app.ts"), "formatter\n"), { reported: [] })
  assert.deepEqual(saved.files, [{ path: "src/app.ts", change: "modified", undoable: true, reported: false }])
})

await check("ignoredPaths names what git ignores, and nothing in a folder that is not a repository", async () => {
  const root = repo()
  const result = await ignoredPaths(root, [path.join(root, "ignored.txt"), path.join(root, "src", "app.ts"), path.join(root, "node_modules", "x", "i.js")])
  assert.deepEqual(result, { ok: true, ignored: [path.join(root, "ignored.txt"), path.join(root, "node_modules", "x", "i.js")], git: true })
  const plain = fs.mkdtempSync(path.join(tmp, "plain-"))
  assert.deepEqual(await ignoredPaths(plain, [path.join(plain, ".env")]), { ok: true, ignored: [], git: false })
  assert.deepEqual(await ignoredPaths(root, ["/etc/hosts"]), { ok: false })
})

await check("a project folder whose name is a pathspec pattern sees only its own files (m4)", async () => {
  const root = repo()
  fs.mkdirSync(path.join(root, "a*"))
  fs.mkdirSync(path.join(root, "ab"))
  fs.writeFileSync(path.join(root, "a*", "x.ts"), "1\n")
  fs.writeFileSync(path.join(root, "ab", "x.ts"), "2\n")
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "glob")
  const project = path.join(root, "a*")
  // The person stages a sibling's edit during the run: the after tree differs there.
  const { saved } = await runOn(project, () => {
    fs.writeFileSync(path.join(root, "ab", "x.ts"), "sibling\n")
    git(root, "add", "ab/x.ts")
  })
  assert.deepEqual(saved.files, [])
})

await check("a file the run left over the hash cap is not read whole, and is not undoable (M1)", async () => {
  const root = repo()
  const { saved } = await runOn(root, () => fs.writeFileSync(path.join(root, "src", "app.ts"), "y".repeat(500)), { limits: { maxHashBytes: 100 } })
  assert.deepEqual(saved.files, [{ path: "src/app.ts", change: "modified", undoable: false, reason: "too-large" }])
})

await check("the checkpoint reports added and removed lines and proof from the two trees, and runs no diff program the project names", async () => {
  const root = repo()
  // A project's .gitattributes may name a textconv or external diff program;
  // reading the proof must never run it.
  const marker = path.join(tmp, "textconv-ran")
  const tool = path.join(tmp, "textconv.sh")
  fs.writeFileSync(tool, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\ncat "$1"\n`)
  fs.chmodSync(tool, 0o755)
  fs.writeFileSync(path.join(root, ".gitattributes"), "*.ts diff=evil\n")
  git(root, "config", "diff.evil.textconv", tool)
  git(root, "config", "diff.evil.command", tool)
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", "attributes")
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'world'\nexport const more = 2\n")
  fs.rmSync(path.join(root, "src", "gone.ts"))
  const id = runId()
  const saved = await finishCheckpoint({ runId: id, before })
  assert.equal(saved.available, true, saved.reason)
  assert.equal(saved.added, 2)
  assert.equal(saved.removed, 2)
  assert.deepEqual(saved.proof, {
    lines: [
      { path: "src/app.ts", line: 1, old: "hello", new: "world" },
      { path: "src/app.ts", line: 2, old: null, new: "export const more = 2" },
      { path: "src/gone.ts", change: "deleted", lines: 1 },
    ],
    moreLines: 0,
    moreFiles: 0,
  })
  assert.equal(fs.existsSync(marker), false, "the project's diff program ran")
  const record = readCheckpoint(id)
  assert.equal(record.added, 2)
  assert.deepEqual(record.proof, saved.proof)
  assert.equal((await undoRun(id, { projectRoot: root })).ok, true, "the facts change nothing about undo")
  assert.equal(fs.readFileSync(path.join(root, "src", "app.ts"), "utf8"), "export const word = 'hello'\n")
})

/*
 * A git that is slow at one call only, found first on PATH: the checkpoint
 * calls `git` by name, so the wrapper stands in for a big diff or a cold disk.
 */
async function withSlowGit(match, fn) {
  const bin = fs.mkdtempSync(path.join(tmp, "slow-git-"))
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *${match}*) sleep 6 ;; esac\nexec ${JSON.stringify(real)} "$@"\n`)
  fs.chmodSync(path.join(bin, "git"), 0o755)
  const saved = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${saved}`
  try {
    return await fn()
  } finally {
    process.env.PATH = saved
  }
}

await check("a diff for the card that runs out of time costs the proof, never the run's Undo (review M2)", async () => {
  const root = repo()
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'a slower world'\n")
  const id = runId()
  const saved = await withSlowGit("-U0", () => finishCheckpoint({ runId: id, before, timeoutMs: 1_500 }))
  assert.equal(saved.available, true, saved.reason)
  assert.deepEqual(saved.files.map((file) => file.path), ["src/app.ts"])
  assert.equal(saved.proof, null, JSON.stringify(saved.proof))
  assert.equal(readCheckpoint(id)?.proof, null)
  assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
  assert.equal(fs.readFileSync(path.join(root, "src", "app.ts"), "utf8"), "export const word = 'hello'\n")
})

await check("a save that gives up leaves no blobs behind that prune could never find (review M2)", async () => {
  const root = repo()
  const before = await takeSnapshot(root)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'world'\n")
  fs.writeFileSync(path.join(root, "src", "gone.ts"), "export const old = 2\n")
  const id = runId()
  const saved = await withSlowGit("--path=src/gone.ts", () => finishCheckpoint({ runId: id, before, timeoutMs: 1_500 }))
  assert.equal(saved.available, false)
  assert.equal(fs.existsSync(checkpointDir(id)), false, "the run's blobs stayed on disk with no checkpoint.json")
})

await check("repoOf: the repository's folder and branch, a short id when detached, null outside git", async () => {
  const root = repo()
  assert.deepEqual(await repoOf(root), { name: path.basename(root), branch: "main" })
  git(root, "checkout", "-q", "-b", "feature/card")
  assert.deepEqual(await repoOf(path.join(root, "src")), { name: path.basename(root), branch: "feature/card" })
  git(root, "checkout", "-q", "--detach")
  assert.deepEqual(await repoOf(root), { name: path.basename(root), branch: git(root, "rev-parse", "--short", "HEAD").trim() })
  const plain = fs.mkdtempSync(path.join(tmp, "plain-"))
  assert.equal(await repoOf(plain), null)
  assert.equal(await repoOf(path.join(tmp, "missing-folder")), null)
})

/*
 * Git trusts a file's stat only when the file is older than the index; one
 * written in the index's own second is hashed ("racily clean"). These cases
 * pin both writes of a file into one wall-clock second and look in a later
 * one, which is when a copied index with a fresh mtime hid the edit (B1).
 */
const nextSecond = () => new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 30))
async function inOneSecond(fn) {
  for (let tries = 0; tries < 4; tries += 1) {
    await nextSecond()
    const second = Math.floor(Date.now() / 1000)
    const value = await fn()
    if (Math.floor(Date.now() / 1000) === second) return value
  }
  throw new Error("could not fit the writes into one second")
}

await check("Undo puts back the designer's same-size edit made in the second git last wrote the index (security B1)", async () => {
  const root = await inOneSecond(() => {
    const made = repo()
    fs.writeFileSync(path.join(made, "src", "app.ts"), "export const word = 'howdy'\n")
    return made
  })
  await nextSecond()
  const before = await takeSnapshot(root)
  assert.equal(before.available, true, before.reason)
  assert.equal(gitSnap(root, before, "show", `${before.tree}:src/app.ts`), "export const word = 'howdy'\n")
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'the agent wrote this'\n")
  const id = runId()
  const saved = await finishCheckpoint({ runId: id, before })
  assert.equal(saved.available, true, saved.reason)
  assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
  assert.equal(read(root, "src/app.ts"), "export const word = 'howdy'\n", "Undo wrote the committed bytes over the designer's edit")
})

await check("an agent's same-size edit in the second the run started is in the checkpoint (security B1)", async () => {
  const { root, before } = await inOneSecond(async () => {
    const made = repo()
    const snap = await takeSnapshot(made)
    fs.writeFileSync(path.join(made, "src", "gone.ts"), "export const old = 2\n")
    return { root: made, before: snap }
  })
  assert.equal(before.available, true, before.reason)
  await nextSecond()
  const id = runId()
  const saved = await finishCheckpoint({ runId: id, before })
  assert.equal(saved.available, true, saved.reason)
  assert.deepEqual(saved.files.map((file) => file.path), ["src/gone.ts"])
  assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
  assert.equal(read(root, "src/gone.ts"), "export const old = 1\n")
})

await check("a filter command in the project's own git config never runs; the checkpoint is refused (security m4)", async () => {
  const root = repo()
  const sentinel = path.join(tmp, "filter-ran")
  const hook = path.join(tmp, "filter-hook.sh")
  fs.writeFileSync(hook, `#!/bin/sh\ntouch ${JSON.stringify(sentinel)}\ncat\n`)
  fs.chmodSync(hook, 0o755)
  fs.writeFileSync(path.join(root, ".gitattributes"), "*.ts filter=evil\n")
  // Through an include as well as directly: both are the repository's config.
  const included = path.join(root, ".git", "more-config")
  fs.writeFileSync(included, `[filter "evil"]\n\tclean = ${hook}\n\tsmudge = ${hook}\n`)
  git(root, "config", "include.path", included)
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'filtered'\n")
  const snap = await takeSnapshot(root)
  assert.equal(snap.available, false)
  assert.match(snap.reason, /filter command/)
  assert.equal(fs.existsSync(sentinel), false, "the project's clean filter ran")
  git(root, "config", "--unset", "include.path")
  git(root, "config", "filter.evil.process", hook)
  const again = await takeSnapshot(root)
  assert.equal(again.available, false)
  assert.equal(fs.existsSync(sentinel), false, "the project's process filter ran")
})

await check("a filter from the user's own global git config still runs, so Undo restores real bytes (security m4)", async () => {
  const globalConfig = path.join(process.env.HOME, ".gitconfig")
  const saved = fs.existsSync(globalConfig) ? fs.readFileSync(globalConfig) : null
  fs.appendFileSync(globalConfig, `[filter "mine"]\n\tclean = cat\n\tsmudge = cat\n`)
  try {
    const root = repo()
    fs.writeFileSync(path.join(root, ".gitattributes"), "*.ts filter=mine\n")
    const before = await takeSnapshot(root)
    assert.equal(before.available, true, before.reason)
    fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'changed by the agent'\n")
    const id = runId()
    const saved2 = await finishCheckpoint({ runId: id, before })
    assert.equal(saved2.available, true, saved2.reason)
    assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
    assert.equal(read(root, "src/app.ts"), "export const word = 'hello'\n")
  } finally {
    if (saved === null) fs.rmSync(globalConfig, { force: true })
    else fs.writeFileSync(globalConfig, saved)
  }
})

await check("a repository filter that repeats the user's own global command keeps Undo; any other repository value is refused (review m2)", async () => {
  const globalConfig = path.join(process.env.HOME, ".gitconfig")
  const saved = fs.existsSync(globalConfig) ? fs.readFileSync(globalConfig) : null
  const sentinel = path.join(tmp, "lfs-filter-ran")
  const hook = path.join(tmp, "lfs-filter-hook.sh")
  fs.writeFileSync(hook, `#!/bin/sh\ntouch ${JSON.stringify(sentinel)}\ncat\n`)
  fs.chmodSync(hook, 0o755)
  fs.appendFileSync(globalConfig, `[filter "lfs"]\n\tclean = cat\n\tsmudge = cat\n\trequired = true\n`)
  try {
    const root = repo()
    fs.writeFileSync(path.join(root, ".gitattributes"), "*.ts filter=lfs\n")
    // What `git lfs install --local` does on a machine that already ran it globally.
    git(root, "config", "filter.lfs.clean", "cat")
    git(root, "config", "filter.lfs.smudge", "cat")
    const before = await takeSnapshot(root)
    assert.equal(before.available, true, before.reason)
    fs.writeFileSync(path.join(root, "src", "app.ts"), "export const word = 'changed by the agent'\n")
    const id = runId()
    const done = await finishCheckpoint({ runId: id, before })
    assert.equal(done.available, true, done.reason)
    assert.equal((await undoRun(id, { projectRoot: root })).ok, true)
    assert.equal(read(root, "src/app.ts"), "export const word = 'hello'\n")

    // A different command for a key the user also sets.
    git(root, "config", "filter.lfs.clean", hook)
    const changed = await takeSnapshot(root)
    assert.equal(changed.available, false)
    assert.match(changed.reason, /filter command/)
    // A key the user does not set at all.
    git(root, "config", "filter.lfs.clean", "cat")
    git(root, "config", "filter.lfs.process", hook)
    const added = await takeSnapshot(root)
    assert.equal(added.available, false)
    // The same value first, then another: git reads the last one.
    git(root, "config", "--unset", "filter.lfs.process")
    git(root, "config", "--add", "filter.lfs.smudge", hook)
    const last = await takeSnapshot(root)
    assert.equal(last.available, false)
    assert.equal(fs.existsSync(sentinel), false, "a repository filter command ran")
  } finally {
    if (saved === null) fs.rmSync(globalConfig, { force: true })
    else fs.writeFileSync(globalConfig, saved)
  }
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
