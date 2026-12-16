/**
 * What one agent run changed in a project, and the way back.
 *
 * A run is a coding agent editing the person's source with its own tools, so
 * Dezzi never sees the writes. It sees the tree before and the tree
 * after, and keeps enough of the "before" to put every touched file back.
 *
 * ## The snapshot never touches the repository
 *
 * A git tree object written through a throwaway index and a throwaway object
 * store:
 *
 *   GIT_INDEX_FILE=<temp> (seeded from a copy of the real index, or `read-tree HEAD`;
 *                          assume-unchanged and skip-worktree bits cleared in the copy)
 *   GIT_OBJECT_DIRECTORY=<temp>, the repository's own objects as an alternate
 *   git add -A -- <project>      honors .gitignore, hashes only what changed
 *   git write-tree               one tree id; no commit, no ref, no stash
 *
 * The real index, every ref, every working file and `.git/objects` are left as
 * they were: a big untracked folder fills a temp folder that is deleted when
 * the checkpoint is written (or `discardSnapshot` is called), never the
 * repository. When the run ends, the "before" content of each touched file is
 * copied into Dezzi's state folder (`0600` files in `0700` folders), so
 * an undo next week depends on nothing in git.
 *
 * An untracked folder holding an empty `git init` is left out of the snapshot
 * rather than failing it. A nested repository or submodule is snapshotted on
 * its own (two levels deep); when its working tree changed during the run, it
 * is recorded as one not-undoable entry.
 *
 *   takeSnapshot(root)  --git repo, in time-------------> { available: true, tree, ... }
 *   takeSnapshot(root)  --not git / no git / too slow---> { available: false, reason }
 *   finishCheckpoint    --after tree, diff, copy--------> <stateRoot>/runs/<runId>/checkpoint.json
 *                                                         + blobs/<sha256>  (before contents)
 *   undoRun             --every file as the run left it-> all restored          { ok: true }
 *   undoRun             --any file changed since--------> nothing restored      { ok: false, conflicts }
 *   undoRun             --a write fails part way--------> what was restored is recorded;
 *                                                         undoRun again finishes the rest
 *   undoRun {partial}   --some changed------------------> unchanged subset back { ok: true, skipped }
 *   pruneCheckpoints    --more than `keep` for a root---> oldest folders deleted
 *
 * "What the run changed" is the difference of the two trees. A save the
 * person made in their editor during the run, or a file a dev server
 * generated then, is in that difference too and is undone with the run;
 * `reported` (below) says whether the agent itself named the file.
 *
 * ## A touched file, as stored
 *
 *   { path            relative to the project root, "/"-separated
 *     change          "modified" | "created" | "deleted"
 *     before          { exists, mode, blob, size }   blob: "blobs/<sha256>" or null; the
 *                                                     bytes as a checkout writes them
 *                                                     (line endings and smudge filters applied)
 *     after           { exists, sha256, executable } what the run left on disk
 *     undoable        false when the file cannot be put back exactly
 *     reason          "too-large" | "run-too-large" | "symlink" | "submodule" | "unreadable"
 *                     | "ignored" | "outside"
 *     reported }      present when the caller passed `reported`: the agent named this file
 *
 * A file over the per-file cap, or one that would push the run over the
 * per-run cap, is stored as not undoable rather than half-saved. A file the
 * agent reported touching that the tree difference cannot show is stored as
 * not undoable too: one git ignores (`.env`, `node_modules`) is "ignored", one
 * in a nested repository is "submodule", one outside the project or inside
 * `.git` is "outside". A strict undo refuses a run with any such file (it could
 * not put the run back exactly); a partial undo restores the rest.
 *
 * ## Undo
 *
 * Every saved copy (name, a regular file, its hash) and every path is checked
 * before the first write. Then two passes: files the run created are deleted,
 * then files it modified or deleted are written back, each through a new temp
 * file renamed into place (never through a link), with the file's current
 * permissions and the executable bit it had before. A folder the run turned
 * into a file (or the reverse) and a case-only rename on a case-insensitive
 * volume undo cleanly; when one half cannot come back, the other is kept too.
 *
 * ## Paths
 *
 * Every restore resolves under the project's real root and refuses a path that
 * is absolute, has a `..` / `.` / empty segment, has a `.git` segment (any
 * case), or crosses a symbolic link or a non-folder on the way down; the file
 * itself must not have become a link. `undoRun` takes the project root the
 * caller expects and refuses a checkpoint that names another.
 *
 * Not covered: a project that is not a git repository; it is reported, never
 * guessed at.
 */

import crypto from "node:crypto"
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { isGitSegment, nativeRoot } from "./local-agents/helpers.mjs"
import { stateRoot, writeFileAtomic } from "./state-dir.mjs"

const DEFAULT_LIMITS = Object.freeze({
  maxFileBytes: 5 * 1024 * 1024,
  maxRunBytes: 50 * 1024 * 1024,
  // A file the run left larger than this is not read to hash it.
  maxHashBytes: 256 * 1024 * 1024,
})
const DEFAULT_SNAPSHOT_TIMEOUT_MS = 15_000
const DEFAULT_KEEP = 20

const RUN_ID = /^[A-Za-z0-9_-]{1,80}$/
const BLOB = /^blobs\/([0-9a-f]{64})$/
const SHA = /^[0-9a-f]{64}$/
const CHANGES = new Set(["modified", "created", "deleted"])
const FILE_MODES = new Set(["100644", "100755"])
const MAX_RECORD_BYTES = 64 * 1024 * 1024
const MAX_NESTED_DEPTH = 2
const SNAPSHOT_STORE = "dezzi-snapshot-"

function runsRoot() {
  return path.join(stateRoot(), "runs")
}

/** Explicit lifecycle state derived from a checkpoint record (backward compatible). */
export function checkpointState(record) {
  if (!record || typeof record !== "object") return "missing"
  if (record.undoneAt || record.state === "undone") return "undone"
  if (record.undoing || record.state === "undoing") return "undoing"
  return "ready"
}

/** The folder a run's checkpoint lives in; throws on an id that could escape it. */
export function checkpointDir(runId) {
  if (typeof runId !== "string" || !RUN_ID.test(runId)) throw new TypeError(`Not a run id: ${runId}`)
  return path.join(runsRoot(), runId)
}

/*
 * The project's identity (`nativeRoot`) and the repository-folder segment
 * test (`isGitSegment`) live in the local-agent runtime, which the run
 * registry also reads them from: `fs.realpathSync` keeps the caller's
 * spelling of a folder on a case-insensitive volume, so `/x/Proj` and
 * `/x/proj` would be two projects; the native call answers the case on disk.
 */
export { isGitSegment, nativeRoot }

/** Git with none of the caller's GIT_* variables, so a hook's GIT_DIR cannot redirect it. */
function gitEnv(extra = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("GIT_")) env[key] = value
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...extra }
}

function git(args, { cwd, env = gitEnv(), timeoutMs = 30_000, buffer = false, input = null, maxBuffer = 256 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      // core.fsmonitor names a program git runs on an index refresh; a
      // project's own .git/config (an unpacked archive, not only a clone)
      // could set it, and a checkpoint must not run the project's code.
      ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.quotePath=false", "-c", "core.fsmonitor=false", ...args],
      { cwd, env, timeout: Math.max(1, timeoutMs), killSignal: "SIGKILL", maxBuffer, encoding: buffer ? "buffer" : "utf8" },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            ok: false,
            code: typeof error.code === "number" ? error.code : null,
            timedOut: Boolean(error.killed && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") || error.signal === "SIGKILL",
            overflow: error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
            missing: error.code === "ENOENT",
            stdout,
            stderr: String(stderr ?? ""),
          })
        } else resolve({ ok: true, stdout, stderr: String(stderr ?? "") })
      }
    )
    child.stdin?.on("error", () => {})
    if (input !== null) child.stdin?.end(input)
    else child.stdin?.end()
  })
}

const toPosix = (relative) => relative.split(path.sep).join("/")

function isDirectory(folder) {
  try {
    return fs.statSync(folder).isDirectory()
  } catch {
    return false
  }
}

/*
 * A throwaway object store with the repository's own as an alternate: `add -A`
 * finds what git already has and writes only what is new, into a folder that
 * is deleted afterwards. A repository path holding the alternates separator
 * cannot be named in GIT_ALTERNATE_OBJECT_DIRECTORIES; that one writes into
 * its own store, as git itself would.
 */
function quarantine(realObjects) {
  if (realObjects.includes(path.delimiter) || realObjects.includes('"') || !isDirectory(realObjects)) return null
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), SNAPSHOT_STORE))
  fs.mkdirSync(path.join(dir, "objects"))
  return { dir, env: { GIT_OBJECT_DIRECTORY: path.join(dir, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: realObjects } }
}

/** Reading two snapshots' trees at once: the repository plus both throwaway stores. */
function readEnv(...snapshots) {
  const stores = []
  const collect = (snapshot) => {
    if (snapshot?.store) stores.push(path.join(snapshot.store, "objects"))
  }
  snapshots.forEach(collect)
  return gitEnv(stores.length ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: stores.join(path.delimiter) } : {})
}

/** Deletes a snapshot's throwaway object store (and its nested ones). Never throws. */
export function discardSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return
  const store = snapshot.store
  if (typeof store === "string" && path.dirname(store) === path.resolve(os.tmpdir()) && path.basename(store).startsWith(SNAPSHOT_STORE)) {
    try {
      fs.rmSync(store, { recursive: true, force: true })
    } catch {
      /* the OS clears its temp folder */
    }
  }
  snapshot.store = null
  for (const nested of snapshot.nested ?? []) discardSnapshot(nested)
}

/*
 * The temp index is a copy of the real one, bits included: a file marked
 * assume-unchanged or skip-worktree would be invisible to `add -A`, so an edit
 * to it would be missing from the checkpoint. Cleared in the copy only. Two
 * calls: update-index applies one of the two flags per invocation.
 */
function parseIndexBits(stdout) {
  const assumed = []
  const skipped = []
  for (const item of stdout.split("\0")) {
    if (item.length < 3) continue
    const tag = item[0]
    const file = item.slice(2)
    if (tag === "S" || tag === "s") skipped.push(file)
    if (tag !== tag.toUpperCase()) assumed.push(file)
  }
  return { assumed, skipped }
}

async function applyClearedIndexBits(root, env, left, assumed, skipped) {
  for (const [flag, files] of [["--no-assume-unchanged", assumed], ["--no-skip-worktree", skipped]]) {
    if (files.length === 0) continue
    const cleared = await git(["update-index", flag, "-z", "--stdin"], { cwd: root, env, timeoutMs: left(), input: `${files.join("\0")}\0` })
    if (!cleared.ok) return cleared
  }
  return { ok: true, hadBits: assumed.length > 0 || skipped.length > 0 }
}

async function clearIndexBits(root, env, left, preRead = null) {
  if (preRead && preRead.ok) {
    const { assumed, skipped } = parseIndexBits(preRead.stdout)
    return applyClearedIndexBits(root, env, left, assumed, skipped)
  }
  const listed = await git(["ls-files", "-v", "-z"], { cwd: root, env, timeoutMs: left() })
  if (!listed.ok) return listed
  const { assumed, skipped } = parseIndexBits(listed.stdout)
  return applyClearedIndexBits(root, env, left, assumed, skipped)
}

/*
 * `git add -A` runs a filter's clean command and `cat-file --filters` its
 * smudge command, both before anybody is asked anything. A filter set in the
 * repository's own config (.git/config, config.worktree, or a file either
 * includes) is the project's code, which an unpacked archive can carry, so
 * the checkpoint is refused rather than run. Blanking the driver instead was
 * rejected: git-crypt and `git lfs install --local` live there, and a
 * snapshot taken without their filter mixes raw and cleaned blobs, so Undo
 * would write ciphertext or a pointer file over the designer's bytes. Filters
 * from the user's global or system config (their own git-lfs) still run, and
 * so does a repository key that only repeats one of them with the same
 * command (`git lfs install --local`, or a Git GUI, writes the user's own
 * filter.lfs lines into .git/config): such a key runs nothing the user's
 * config would not have run anyway. Git reads the last value of a key, so the
 * repository's last value must equal the user's last value for that key.
 */
async function repoFilters(root, left) {
  const listed = await git(["config", "--show-scope", "-z", "--get-regexp", "^filter\\..*\\.(clean|smudge|process)$"], { cwd: root, timeoutMs: left() })
  if (listed.timedOut) return { ok: false, timedOut: true }
  // Exit 1: no such key anywhere.
  if (!listed.ok && listed.code === 1) return { ok: true }
  if (!listed.ok) return { ok: false, reason: "Git could not list the project's filters, so this run cannot be undone." }
  // -z: `scope NUL key LF value NUL` per entry, in the order git reads them.
  const fields = String(listed.stdout).split("\0")
  const own = new Map()
  const user = new Map()
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i]
    const entry = fields[i + 1]
    const cut = entry.indexOf("\n")
    const key = cut === -1 ? entry : entry.slice(0, cut)
    const value = cut === -1 ? null : entry.slice(cut + 1)
    if (scope === "local" || scope === "worktree") own.set(key, value)
    else if (scope === "global" || scope === "system") user.set(key, value)
  }
  for (const [key, value] of own) {
    if (value === null || !user.has(key) || user.get(key) !== value) {
      return { ok: false, reason: "The project's git config sets a filter command, which Dezzi does not run, so this run cannot be undone." }
    }
  }
  return { ok: true }
}

function fileStamp(file) {
  try {
    const s = fs.statSync(file)
    return `${s.mtimeMs}:${s.size}:${s.ino}`
  } catch {
    return null
  }
}

/**
 * The project's working tree as one git tree id, without touching the
 * repository's index, refs, objects or files. Never throws. A snapshot that
 * `finishCheckpoint` will not consume must be passed to `discardSnapshot`.
 *
 * @returns {Promise<{available: true, kind: "git", root, top, prefix, tree, store, submodules, takenAt, ms}
 *                  | {available: false, reason}>}
 */
export async function takeSnapshot(projectRoot, { timeoutMs = DEFAULT_SNAPSHOT_TIMEOUT_MS, depth = 0, _repo = null } = {}) {
  const started = Date.now()
  const root = nativeRoot(projectRoot)
  if (!root || !isDirectory(root)) return { available: false, reason: "The project folder does not exist." }
  const left = () => timeoutMs - (Date.now() - started)
  const tooSlow = () => ({ available: false, reason: `Taking a checkpoint took longer than ${Math.round(timeoutMs / 1000)} s, so this run cannot be undone.` })

  let top
  let realIndex
  let realObjects
  let prefix
  let repoMeta = null
  const reuseRepo =
    _repo &&
    _repo.root === root &&
    isDirectory(_repo.realObjects) &&
    fileStamp(_repo.realConfig) === _repo.configStamp &&
    fileStamp(_repo.realWorktreeConfig) === _repo.worktreeConfigStamp

  let preListedBits = null
  let preIndexStamp = null
  if (reuseRepo) {
    ;({ top, realIndex, realObjects, prefix } = _repo)
    repoMeta = _repo
  } else {
    // Run `rev-parse`, `repoFilters`, and read-only `ls-files -v -z` concurrently
    // so index-bit inspection overlaps repo discovery (~14ms saved across a run).
    const maybeIndex = path.join(root, ".git", "index")
    preIndexStamp = fileStamp(maybeIndex)
    const [where, filters, bitsRead] = await Promise.all([
      git(["rev-parse", "--show-toplevel", "--git-path", "index", "--git-path", "objects", "--git-path", "config", "--git-path", "config.worktree"], { cwd: root, timeoutMs: left() }),
      repoFilters(root, left),
      preIndexStamp ? git(["ls-files", "-v", "-z"], { cwd: root, timeoutMs: left() }) : null,
    ])
    if (!where.ok) {
      if (where.missing) return { available: false, reason: "Git is not installed, so this run cannot be undone." }
      if (where.timedOut) return tooSlow()
      return { available: false, reason: "The project is not a git repository, so this run cannot be undone." }
    }
    const [topLine = "", indexLine = "", objectsLine = "", configLine = "", worktreeConfigLine = ""] = where.stdout.split("\n")
    top = nativeRoot(topLine.trim())
    realIndex = path.resolve(root, indexLine.trim())
    realObjects = path.resolve(root, objectsLine.trim())
    const realConfig = path.resolve(root, configLine.trim())
    const realWorktreeConfig = path.resolve(root, worktreeConfigLine.trim())
    prefix = toPosix(path.relative(top, root))
    if (prefix.startsWith("..") || path.isAbsolute(prefix)) return { available: false, reason: "The project is outside its git repository." }
    if (filters.timedOut) return tooSlow()
    if (!filters.ok) return { available: false, reason: filters.reason }
    if (bitsRead && realIndex === maybeIndex && preIndexStamp && fileStamp(realIndex) === preIndexStamp) {
      preListedBits = bitsRead
    }
    repoMeta = {
      root,
      top,
      realIndex,
      realObjects,
      prefix,
      realConfig,
      configStamp: fileStamp(realConfig),
      realWorktreeConfig,
      worktreeConfigStamp: fileStamp(realWorktreeConfig),
      indexStamp: null,
      hadIndexBits: true,
    }
  }

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dezzi-checkpoint-"))
  const tempIndex = path.join(temp, "index")
  let store = null
  let keep = false
  const nested = []
  try {
    store = quarantine(realObjects)
    const env = gitEnv({ GIT_INDEX_FILE: tempIndex, ...(store?.env ?? {}) })
    const excluded = []
    let listedFiles = null
    // Seeded from the real index (read, never written) so `add -A` re-hashes
    // only files whose stat changed; an empty index would hash the whole tree.
    const attempt = async (seed) => {
      fs.rmSync(tempIndex, { force: true })
      listedFiles = null
      if (seed === "copy") {
        // Git hashes an entry whose file is not older than the index file
        // itself ("racily clean") and trusts the stat of every other one. A
        // copy, and update-index rewriting it, carry today's mtime, so a
        // same-size edit made in the second the real index was written would
        // pass as unchanged: Undo would then write stale bytes. The copy gets
        // the real index's mtime back (ms-truncated, so never newer) before
        // `add -A` reads it.
        const indexStat = fs.statSync(realIndex)
        const currentIndexStamp = `${indexStat.mtimeMs}:${indexStat.size}:${indexStat.ino}`
        fs.copyFileSync(realIndex, tempIndex)
        const skipBits =
          reuseRepo &&
          _repo.hadIndexBits === false &&
          _repo.indexStamp !== null &&
          _repo.indexStamp === currentIndexStamp
        if (!skipBits) {
          const validPreRead = preListedBits && preIndexStamp === currentIndexStamp ? preListedBits : null
          const cleared = await clearIndexBits(root, env, left, validPreRead)
          if (!cleared.ok) return cleared
          if (repoMeta) {
            repoMeta.indexStamp = currentIndexStamp
            repoMeta.hadIndexBits = cleared.hadBits
          }
        }
        fs.utimesSync(tempIndex, indexStat.atime, new Date(Math.floor(indexStat.mtimeMs)))
      } else if (seed === "head") {
        const head = await git(["rev-parse", "--verify", "-q", "HEAD^{tree}"], { cwd: root, env, timeoutMs: left() })
        if (head.ok) {
          const read = await git(["read-tree", head.stdout.trim()], { cwd: root, env, timeoutMs: left() })
          if (!read.ok) return read
        }
      }
      // An untracked folder holding an empty `git init` fails `add -A` for the
      // whole project; it is left out, one at a time, as git names them.
      for (;;) {
        const added = await git(["add", "-A", "--", ".", ...excluded.map((folder) => `:(exclude,literal)${folder}`)], { cwd: root, env, timeoutMs: left() })
        if (added.ok) break
        const unborn = /error: '(.+)' does not have a commit checked out/.exec(added.stderr)
        if (!unborn || excluded.length >= 50 || excluded.includes(unborn[1])) return added
        excluded.push(unborn[1])
      }
      // Both `write-tree` and `ls-files -s -z` only read `tempIndex`: run in parallel (~7.5ms saved).
      const [written, listed] = await Promise.all([
        git(["write-tree"], { cwd: root, env, timeoutMs: left() }),
        depth < MAX_NESTED_DEPTH ? git(["ls-files", "-s", "-z"], { cwd: root, env, timeoutMs: left() }) : null,
      ])
      listedFiles = listed
      return written
    }
    let written = fs.existsSync(realIndex) ? await attempt("copy") : { ok: false }
    if (!written.ok && !written.timedOut && left() > 0) written = await attempt("head")
    if (!written.ok) {
      if (written.timedOut || left() <= 0) return tooSlow()
      return { available: false, reason: `Git could not take a checkpoint: ${String(written.stderr).trim().split("\n")[0] || "unknown error"}` }
    }
    const tree = written.stdout.trim()

    // A submodule or nested repository is one gitlink in this tree: its own
    // working tree is snapshotted separately so an edit inside it is seen.
    const submodules = {}
    if (depth < MAX_NESTED_DEPTH) {
      const listed = listedFiles ?? (await git(["ls-files", "-s", "-z"], { cwd: root, env, timeoutMs: left() }))
      if (!listed.ok) return listed.timedOut ? tooSlow() : { available: false, reason: "Git could not list the project's files." }
      for (const item of listed.stdout.split("\0")) {
        if (!item.startsWith("160000 ")) continue
        const relative = item.slice(item.indexOf("\t") + 1)
        const subRoot = path.join(root, ...relative.split("/"))
        if (!fs.existsSync(path.join(subRoot, ".git"))) continue
        const sub = await takeSnapshot(subRoot, { timeoutMs: Math.max(1, left()), depth: depth + 1 })
        if (sub.available && sub.prefix === "") {
          submodules[relative] = sub.tree
          nested.push(sub)
        } else {
          if (sub.available) discardSnapshot(sub)
          submodules[relative] = null
        }
        if (left() <= 0) return tooSlow()
      }
    }
    keep = true
    return { available: true, kind: "git", root, top, prefix, tree, store: store?.dir ?? null, excluded, submodules, nested, _repo: repoMeta, takenAt: Date.now(), ms: Date.now() - started }
  } catch (error) {
    return { available: false, reason: `Git could not take a checkpoint: ${error.message}` }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
    if (!keep) {
      discardSnapshot({ store: store?.dir ?? null, nested })
    }
  }
}

/** `git diff-tree -z --raw` between two trees, limited to the project's folder. */
async function changedEntries(before, after, env, timeoutMs) {
  const args = ["diff-tree", "-r", "-z", "--no-renames", "--no-abbrev", before.tree, after.tree]
  // Literal: a project folder named `a*` must not match its sibling `ab`.
  if (before.prefix) args.push("--", `:(literal)${before.prefix}`)
  const result = await git(args, { cwd: before.top, env, timeoutMs })
  if (!result.ok) throw new Error(result.timedOut ? "git diff-tree took too long" : `git diff-tree failed: ${result.stderr.trim()}`)
  const tokens = result.stdout.split("\0")
  const entries = []
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const head = tokens[index]
    if (!head.startsWith(":")) break
    const [oldMode, newMode, oldOid, newOid, status] = head.slice(1).split(" ")
    const full = tokens[index + 1]
    const relative = before.prefix ? full.slice(before.prefix.length + 1) : full
    entries.push({ path: relative, oldMode, newMode, oldOid, newOid, status })
  }
  return entries
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex")

/** Hashes a regular file in chunks, never holding it whole, never through a link. */
function hashFile(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error("not a file")
    const hash = crypto.createHash("sha256")
    const chunk = Buffer.allocUnsafe(1 << 16)
    for (;;) {
      const read = fs.readSync(fd, chunk, 0, chunk.length, null)
      if (read <= 0) break
      hash.update(chunk.subarray(0, read))
    }
    return hash.digest("hex")
  } finally {
    fs.closeSync(fd)
  }
}

/*
 * On a case-insensitive volume `lstat("src/app.tsx")` finds `src/App.tsx`.
 * The folder's listing says which name is really there; a name that differs
 * only in case is answered as an alias, not as the file asked for.
 */
function caseAlias(absolute) {
  let names
  try {
    names = fs.readdirSync(path.dirname(absolute))
  } catch {
    return null
  }
  const wanted = path.basename(absolute).normalize("NFC")
  if (names.some((name) => name.normalize("NFC") === wanted)) return null
  const lower = wanted.toLowerCase()
  return names.find((name) => name.normalize("NFC").toLowerCase() === lower) ?? null
}

/** What is at `absolute` now: kind none | file | symlink | dir | other | unreadable | too-large. */
function inspect(absolute, maxBytes = DEFAULT_LIMITS.maxHashBytes) {
  let stat
  try {
    stat = fs.lstatSync(absolute)
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return { exists: false, kind: "none" }
    return { exists: true, kind: "unreadable" }
  }
  const alias = caseAlias(absolute)
  if (alias) return { exists: false, kind: "none", alias }
  if (stat.isSymbolicLink()) return { exists: true, kind: "symlink" }
  if (stat.isDirectory()) return { exists: true, kind: "dir" }
  if (!stat.isFile()) return { exists: true, kind: "other" }
  const facts = { exists: true, executable: (stat.mode & 0o111) !== 0, mode: stat.mode & 0o777, size: stat.size }
  if (stat.size > maxBytes) return { ...facts, kind: "too-large" }
  try {
    return { ...facts, kind: "file", sha256: hashFile(absolute) }
  } catch {
    return { exists: true, kind: "unreadable" }
  }
}

/** The real path of `file`: its deepest existing folder resolved, plus the rest. */
function realOf(file) {
  const rest = []
  let probe = path.resolve(file)
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(probe), ...rest.reverse())
    } catch {
      const parent = path.dirname(probe)
      if (parent === probe) return path.resolve(file)
      rest.push(path.basename(probe))
      probe = parent
    }
  }
}

function insideNestedRepo(root, relative) {
  const segments = relative.split("/")
  for (let index = 1; index < segments.length; index += 1) {
    if (fs.existsSync(path.join(root, ...segments.slice(0, index), ".git"))) return true
  }
  return false
}

/**
 * Which of `files` (absolute) git ignores in `projectRoot`. Answers
 * `{ ok: true, ignored: [absolute…], git }` (`git: false` when the folder is
 * not a repository, or git is missing: nothing is ignored there) or
 * `{ ok: false }` when git could not tell. Never throws.
 */
export async function ignoredPaths(projectRoot, files, { timeoutMs = 5_000 } = {}) {
  try {
    const root = nativeRoot(projectRoot)
    const relatives = []
    for (const file of files) {
      const relative = path.relative(root, file)
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return { ok: false }
      relatives.push(toPosix(relative))
    }
    if (relatives.length === 0) return { ok: true, ignored: [], git: true }
    const result = await git(["check-ignore", "-z", "--stdin"], { cwd: root, timeoutMs, input: `${relatives.join("\0")}\0` })
    if (result.ok) {
      const named = new Set(result.stdout.split("\0").filter(Boolean))
      return { ok: true, ignored: files.filter((_, index) => named.has(relatives[index])), git: true }
    }
    if (result.code === 1) return { ok: true, ignored: [], git: true }
    if (result.missing || /not a git repository/i.test(result.stderr)) return { ok: true, ignored: [], git: false }
    return { ok: false }
  } catch {
    return { ok: false }
  }
}

const ZERO_MODE = "000000"
const LINK_MODE = "120000"
const GITLINK_MODE = "160000"

function notUndoableEntry(relative, reason, root, reported) {
  const now = inspect(path.join(root, ...relative.split("/")))
  const exists = reason === "outside" ? true : now.exists
  const entry = {
    path: relative,
    change: exists ? "modified" : "deleted",
    before: { exists: true, mode: null, blob: null, size: 0 },
    after: { exists, sha256: null },
    undoable: false,
    reason,
  }
  if (reported) entry.reported = true
  return entry
}

/*
 * Files the agent said it touched that the tree difference does not show.
 * Inside the project and not ignored means unchanged (written back as it was,
 * or created and removed); every other case is recorded as not undoable, so a
 * strict undo refuses instead of claiming the run is back.
 */
async function unseenEntries(before, files, reported, left) {
  const known = new Set(files.map((file) => file.path))
  const extra = new Map()
  const candidates = []
  for (const item of reported) {
    if (typeof item !== "string" || !item || item.includes("\0")) continue
    const absolute = path.isAbsolute(item) ? path.resolve(item) : path.resolve(before.root, item)
    const relative = path.relative(before.root, realOf(absolute))
    const posix = toPosix(relative)
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || posix.split("/").some(isGitSegment)) {
      const shown = toPosix(path.relative(before.root, absolute)) || "."
      if (!known.has(shown) && !extra.has(shown)) extra.set(shown, { path: shown, change: "modified", before: { exists: true, mode: null, blob: null, size: 0 }, after: { exists: true, sha256: null }, undoable: false, reason: "outside", reported: true })
    } else if (known.has(posix) || extra.has(posix) || candidates.includes(posix)) continue
    else if (insideNestedRepo(before.root, posix)) extra.set(posix, notUndoableEntry(posix, "submodule", before.root, true))
    else candidates.push(posix)
  }
  if (candidates.length) {
    const result = await git(["check-ignore", "-z", "--stdin"], { cwd: before.root, timeoutMs: Math.max(1, left()), input: `${candidates.join("\0")}\0` })
    const ignored = result.ok ? new Set(result.stdout.split("\0").filter(Boolean)) : result.code === 1 ? new Set() : null
    for (const candidate of candidates) {
      if (ignored === null) extra.set(candidate, notUndoableEntry(candidate, "unreadable", before.root, true))
      else if (ignored.has(candidate)) extra.set(candidate, notUndoableEntry(candidate, "ignored", before.root, true))
    }
  }
  return [...extra.values()]
}

/**
 * The repository a project sits in, for the run card: the name of its top
 * folder and its branch (a short commit id when HEAD is detached). Null when
 * the folder is not in a git repository or git cannot tell. Never throws.
 */
export async function repoOf(projectRoot, { timeoutMs = 5_000 } = {}) {
  try {
    const root = nativeRoot(projectRoot)
    if (!root || !isDirectory(root)) return null
    const top = await git(["rev-parse", "--show-toplevel"], { cwd: root, timeoutMs })
    if (!top.ok || !top.stdout.trim()) return null
    const name = path.basename(top.stdout.trim())
    const branch = await git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: root, timeoutMs })
    if (branch.ok && branch.stdout.trim()) return { name, branch: branch.stdout.trim() }
    const sha = await git(["rev-parse", "--short", "-q", "--verify", "HEAD"], { cwd: root, timeoutMs })
    return { name, branch: sha.ok && sha.stdout.trim() ? sha.stdout.trim() : null }
  } catch {
    return null
  }
}

/** How many proof lines a checkpoint keeps: the card shows these and counts the rest. */
export const PROOF_LINES = 5
const PROOF_SPAN = 60
const PATCH_BYTES = 4 * 1024 * 1024
const FACTS_MS = 5_000
/* A word for the proof: a class name (`p-4`), a number with its unit
   (`1.5rem`, `50%`), a color (`#fff`); any other mark stands alone. */
const PROOF_TOKEN = /[\p{L}\p{N}_#.%-]+|\s+|[^\p{L}\p{N}_#.%\s-]/gu

/** A line's words without the space between them: `p-4  m-2` and `p-4 m-2` match, `p-4m-2` does not. */
const wordsOf = (line) => (String(line).match(PROOF_TOKEN) ?? []).filter((token) => !/^\s+$/.test(token)).join("\0")

const clipSpan = (text) => (text.length > PROOF_SPAN ? `${text.slice(0, PROOF_SPAN - 1)}…` : text)

/**
 * The shortest run of words that differs between two versions of one line:
 * `className="p-4 text-sm"` → `className="p-6 text-sm"` gives `p-4` → `p-6`.
 * When one side is empty (a word added or removed inside the line) the word
 * before it comes along, so the proof says where. Exported for the tests.
 */
export function changedSpan(oldLine, newLine) {
  const a = String(oldLine).match(PROOF_TOKEN) ?? []
  const b = String(newLine).match(PROOF_TOKEN) ?? []
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let tail = 0
  while (tail < a.length - start && tail < b.length - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1
  let endA = a.length - tail
  let endB = b.length - tail
  const words = (list, from, to) => list.slice(from, to).join("").trim()
  const blank = (token) => /^\s+$/.test(token)
  if (!words(a, start, endA) || !words(b, start, endB)) {
    let left = start
    while (left > 0 && blank(a[left - 1])) left -= 1
    if (left > 0) start = left - 1
    else {
      while (endA < a.length && blank(a[endA])) endA += 1
      while (endB < b.length && blank(b[endB])) endB += 1
      if (endA < a.length) endA += 1
      if (endB < b.length) endB += 1
    }
  }
  return { old: clipSpan(words(a, start, endA)), new: clipSpan(words(b, start, endB)) }
}

/** A path as `git diff` prints it: C-quoted when it holds a quote, a backslash or a control character. */
function patchPath(row) {
  // A name with a space is printed bare with a tab after it; a name that
  // really ends in a tab is C-quoted instead, so the tab is never part of it.
  const raw = row.replace(/\t$/, "")
  if (!raw.startsWith('"')) return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw.slice(1, -1)
  }
}

/**
 * What the card shows as proof of a run, read from a zero-context patch of
 * the two trees: each changed line as `{ path, line, old, new }` (the
 * shortest differing span; `old` null for an added line, `new` null for a
 * removed one, `line` its number in the file as the run left it), a created
 * or deleted file as one `{ path, change, lines }`. The first `PROOF_LINES`
 * are kept; `moreLines` and `moreFiles` count the rest. A blank line added
 * or removed, and a line whose only change is white space, is no proof and
 * is not counted. Binary files, links and submodules give no proof (the file
 * list still names them).
 */
export function proofFromPatch(patch, prefix = "") {
  const lines = []
  const files = []
  let file = null
  let removed = []
  let added = []
  let next = 0
  const flush = () => {
    if (!file || file.skip) {
      removed = []
      added = []
      return
    }
    if (file.change !== "modified") {
      file.count += added.length + removed.length
    } else {
      const pairs = Math.max(removed.length, added.length)
      for (let index = 0; index < pairs; index += 1) {
        const was = removed[index]
        const now = added[index]
        if (was !== undefined && now !== undefined) {
          // White space alone (indent, spacing, the newline at the end of the
          // file) has no span to show: it would read `const → const`.
          if (wordsOf(was) === wordsOf(now)) continue
          const entry = { path: file.path, line: next + index, ...changedSpan(was, now) }
          if (entry.old !== entry.new) lines.push(entry)
        } else if (now !== undefined && now.trim()) lines.push({ path: file.path, line: next + index, old: null, new: clipSpan(now.trim()) })
        else if (was !== undefined && was.trim()) lines.push({ path: file.path, line: Math.max(1, next), old: clipSpan(was.trim()), new: null })
      }
    }
    removed = []
    added = []
  }
  const local = (repoPath) => (prefix && repoPath.startsWith(`${prefix}/`) ? repoPath.slice(prefix.length + 1) : repoPath)
  for (const row of String(patch).split("\n")) {
    if (row.startsWith("diff --git ")) {
      flush()
      if (file && file.change !== "modified" && !file.skip && file.path) files.push({ path: file.path, change: file.change, lines: file.count })
      file = { path: null, change: "modified", skip: false, count: 0, hunks: false }
      continue
    }
    if (!file) continue
    if (!file.hunks) {
      if (/^(new|deleted) file mode (120000|160000)|^(old|new) mode (120000|160000)|^index \S+ (120000|160000)/.test(row)) file.skip = true
      else if (row.startsWith("new file mode")) file.change = "created"
      else if (row.startsWith("deleted file mode")) file.change = "deleted"
      else if (row.startsWith("Binary files ")) file.skip = true
      else if (row.startsWith("--- ") && row !== "--- /dev/null") file.path = file.path ?? local(patchPath(row.slice(4)).replace(/^a\//, ""))
      else if (row.startsWith("+++ ") && row !== "+++ /dev/null") file.path = local(patchPath(row.slice(4)).replace(/^b\//, ""))
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(row)
    if (hunk) {
      flush()
      file.hunks = true
      const start = Number(hunk[1])
      // `+c,0` names the line before a removal; the proof points after it.
      next = hunk[2] === "0" ? start + 1 : start
      continue
    }
    if (!file.hunks || !file.path) continue
    if (row.startsWith("-")) removed.push(row.slice(1))
    else if (row.startsWith("+")) added.push(row.slice(1))
  }
  flush()
  if (file && file.change !== "modified" && !file.skip && file.path) files.push({ path: file.path, change: file.change, lines: file.count })
  const ordered = [...files.map((entry) => ({ ...entry, kind: "file" })), ...lines.map((entry) => ({ ...entry, kind: "line" }))]
  // Changed lines first: they are what the designer asked for; a new file
  // is usually a component the agent split out.
  ordered.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === "line" ? -1 : 1))
  const shown = ordered.slice(0, PROOF_LINES)
  const rest = ordered.slice(PROOF_LINES)
  return {
    lines: shown.map(({ kind, ...entry }) => entry),
    moreLines: rest.filter((entry) => entry.kind === "line").length,
    moreFiles: rest.filter((entry) => entry.kind === "file").length,
  }
}

/*
 * Line counts and proof between the two trees. `--no-ext-diff` and
 * `--no-textconv` keep a project's own .gitattributes from naming a program
 * for git to run here, as core.fsmonitor is kept off for every call.
 */
async function lineFacts(before, after, env, left) {
  // Card facts never hold the project for the whole save budget.
  const budget = () => Math.min(FACTS_MS, Math.max(1, left()))
  const scope = before.prefix ? ["--", `:(literal)${before.prefix}`] : []
  const base = ["diff-tree", "-r", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"]
  const [counted, patch] = await Promise.all([
    git([...base, "-z", "--numstat", before.tree, after.tree, ...scope], { cwd: before.top, env, timeoutMs: budget() }),
    git([...base, "-p", "-U0", before.tree, after.tree, ...scope], { cwd: before.top, env, maxBuffer: PATCH_BYTES, timeoutMs: budget() }),
  ])
  let added = null
  let removed = null
  if (counted.ok) {
    added = 0
    removed = 0
    for (const item of counted.stdout.split("\0")) {
      const match = /^(\d+|-)\t(\d+|-)\t/.exec(item)
      if (!match) continue
      if (match[1] !== "-") added += Number(match[1])
      if (match[2] !== "-") removed += Number(match[2])
    }
  }
  const proof = patch.ok ? proofFromPatch(patch.stdout, before.prefix) : null
  return { added, removed, proof }
}

/**
 * After the run: diff, copy each touched file's before content, write the
 * checkpoint. Consumes `before` (its throwaway store is deleted). `reported`
 * is every path the agent said it touched (absolute or root-relative). Never
 * throws; answers `{ available: false, reason }` when the before snapshot was
 * unavailable or the rest does not finish within twice `timeoutMs`.
 *
 * Also answers `added` and `removed` (lines, from `--numstat`; null when git
 * could not count) and `proof` (see `proofFromPatch`; null when the patch was
 * too large or too slow), for the run card. Neither changes what undo does.
 *
 * @returns {Promise<{available: true, runId, dir, files: Array<{path, change, undoable, reason?, reported?}>, added, removed, proof}
 *                  | {available: false, reason}>}
 */
export async function finishCheckpoint({ runId, before, limits = {}, timeoutMs = DEFAULT_SNAPSHOT_TIMEOUT_MS, reported = null }) {
  if (!before?.available) return { available: false, reason: before?.reason ?? "No checkpoint was taken before the run." }
  const started = Date.now()
  // One deadline for the whole of it: the after snapshot, the diff, and every
  // copy, so a run that touched thousands of files cannot hold its project
  // for minutes.
  const left = () => 2 * timeoutMs - (Date.now() - started)
  const tooSlow = { available: false, reason: `Saving what the run changed took longer than ${Math.round((2 * timeoutMs) / 1000)} s, so this run cannot be undone.` }
  const caps = { ...DEFAULT_LIMITS, ...limits }
  let after = null
  let dir = null
  let written = false
  try {
    dir = checkpointDir(runId)
    after = await takeSnapshot(before.root, { timeoutMs, _repo: before._repo ?? null })
    if (!after.available) return { available: false, reason: after.reason }
    const env = readEnv(before, after)
    const sameTree = before.tree === after.tree
    // Run `changedEntries` and `lineFacts` (`--numstat` + `-p -U0`) concurrently
    // whenever the tree OID changed (~14ms saved).
    const factsPromise = sameTree
      ? Promise.resolve({ added: 0, removed: 0, proof: { lines: [], moreLines: 0, moreFiles: 0 } })
      : lineFacts(before, after, env, left)
    const entries = sameTree ? [] : await changedEntries(before, after, env, Math.max(1, left()))
    const reportedSet = Array.isArray(reported) ? new Set(reported.filter((item) => typeof item === "string").map((item) => toPosix(path.relative(before.root, realOf(path.isAbsolute(item) ? item : path.join(before.root, item)))))) : null
    fs.mkdirSync(path.join(dir, "blobs"), { recursive: true, mode: 0o700 })
    for (const folder of [runsRoot(), dir, path.join(dir, "blobs")]) {
      try {
        fs.chmodSync(folder, 0o700)
      } catch {
        /* best effort: the files inside are 0600 anyway */
      }
    }

    // Prepare file metadata and kick off `git cat-file --filters` concurrently (max 8 in flight).
    const prepared = entries.map((entry) => {
      const existedBefore = entry.oldMode !== ZERO_MODE
      const existsAfter = entry.newMode !== ZERO_MODE
      const change = !existedBefore ? "created" : !existsAfter ? "deleted" : "modified"
      const file = {
        path: entry.path,
        change,
        before: { exists: existedBefore, mode: existedBefore ? entry.oldMode : null, blob: null, size: 0 },
        after: { exists: existsAfter, sha256: null },
        undoable: true,
      }
      if (reportedSet) file.reported = reportedSet.has(entry.path)
      const notUndoable = (reason) => {
        file.undoable = false
        file.reason = reason
      }
      if ([entry.oldMode, entry.newMode].includes(GITLINK_MODE)) notUndoable("submodule")
      else if ([entry.oldMode, entry.newMode].includes(LINK_MODE)) notUndoable("symlink")
      else if (existedBefore && !FILE_MODES.has(entry.oldMode)) notUndoable("unreadable")
      if (existsAfter && file.undoable) {
        const now = inspect(path.join(before.root, ...entry.path.split("/")), caps.maxHashBytes)
        if (now.kind === "too-large") notUndoable("too-large")
        else if (now.kind !== "file") notUndoable(now.kind === "symlink" ? "symlink" : "unreadable")
        else {
          file.after.sha256 = now.sha256
          file.after.executable = now.executable
        }
      }
      return { entry, existedBefore, file, notUndoable }
    })

    const blobTargets = prepared.filter((item) => item.existedBefore && item.file.undoable)
    const blobResults = new Map()
    const CONCURRENCY = 8
    for (let i = 0; i < blobTargets.length; i += CONCURRENCY) {
      if (left() <= 0) return tooSlow
      const batch = blobTargets.slice(i, i + CONCURRENCY)
      const fetched = await Promise.all(
        batch.map((item) => {
          const repoPath = before.prefix ? `${before.prefix}/${item.entry.path}` : item.entry.path
          return git(["cat-file", "--filters", `--path=${repoPath}`, item.entry.oldOid], {
            cwd: before.top,
            env,
            buffer: true,
            maxBuffer: Math.min(caps.maxFileBytes, caps.maxRunBytes),
            timeoutMs: Math.max(1, left()),
          })
        })
      )
      batch.forEach((item, idx) => blobResults.set(item, fetched[idx]))
    }

    let stored = 0
    const files = []
    for (const item of prepared) {
      if (left() <= 0) return tooSlow
      const { existedBefore, file, notUndoable } = item
      if (existedBefore && file.undoable) {
        const room = caps.maxRunBytes - stored
        const cap = Math.min(caps.maxFileBytes, room)
        if (room <= 0) notUndoable("run-too-large")
        else {
          const blob = blobResults.get(item)
          if (blob.overflow) notUndoable(cap === caps.maxFileBytes ? "too-large" : "run-too-large")
          else if (!blob.ok) {
            if (blob.timedOut || left() <= 0) return tooSlow
            notUndoable("unreadable")
          } else if (blob.stdout.length > cap) {
            notUndoable(cap === caps.maxFileBytes ? "too-large" : "run-too-large")
          } else {
            const bytes = blob.stdout.length
            const digest = sha256(blob.stdout)
            const blobFile = path.join(dir, "blobs", digest)
            if (!fs.existsSync(blobFile)) writeFileAtomic(blobFile, blob.stdout, { mode: 0o600 })
            stored += bytes
            file.before.blob = `blobs/${digest}`
            file.before.size = bytes
          }
        }
      }
      files.push(file)
    }
    for (const relative of new Set([...Object.keys(before.submodules ?? {}), ...Object.keys(after.submodules ?? {})])) {
      const was = before.submodules?.[relative] ?? null
      const now = after.submodules?.[relative] ?? null
      if (was === now || files.some((file) => file.path === relative)) continue
      files.push(notUndoableEntry(relative, "submodule", before.root, false))
    }
    if (Array.isArray(reported)) files.push(...(await unseenEntries(before, files, reported, left)))
    if (left() <= 0) return tooSlow
    const facts =
      entries.length > 0
        ? await factsPromise
        : (await factsPromise.catch(() => null), { added: 0, removed: 0, proof: { lines: [], moreLines: 0, moreFiles: 0 } })
    const record = { version: 2, state: "ready", runId, projectRoot: before.root, createdAt: Date.now(), beforeTree: before.tree, afterTree: after.tree, files, added: facts.added, removed: facts.removed, proof: facts.proof, undoneAt: null }
    writeFileAtomic(path.join(dir, "checkpoint.json"), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    written = true
    return { available: true, runId, dir, files: files.map(summary), added: facts.added, removed: facts.removed, proof: facts.proof }
  } catch (error) {
    return { available: false, reason: `Could not save what the run changed: ${error.message}` }
  } finally {
    discardSnapshot(before)
    discardSnapshot(after)
    // Blobs with no checkpoint.json beside them can never be pruned (prune
    // reads the record to know the project), so a save that gave up removes them.
    if (!written && dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    }
  }
}

function summary(file) {
  const out = file.undoable ? { path: file.path, change: file.change, undoable: true } : { path: file.path, change: file.change, undoable: false, reason: file.reason }
  if (typeof file.reported === "boolean") out.reported = file.reported
  return out
}

/** The stored checkpoint of a run, or null. */
export function readCheckpoint(runId) {
  try {
    const file = path.join(checkpointDir(runId), "checkpoint.json")
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > MAX_RECORD_BYTES) return null
    const record = JSON.parse(fs.readFileSync(file, "utf8"))
    return record && typeof record === "object" && record.runId === runId && typeof record.projectRoot === "string" && Array.isArray(record.files) ? record : null
  } catch {
    return null
  }
}

/**
 * Where `relative` lives under `root`, or `{ error }` when reaching it would
 * leave the root: an absolute path, a `..`/`.`/empty or `.git` segment, or a
 * symbolic link or non-folder on the way down.
 */
export function safeProjectPath(root, relative) {
  if (typeof relative !== "string" || !relative || relative.includes("\0") || relative.includes("\\")) return { error: "not a project path" }
  if (relative.startsWith("/") || path.isAbsolute(relative)) return { error: "not a project path" }
  const segments = relative.split("/")
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return { error: "not a project path" }
  if (segments.some(isGitSegment)) return { error: "inside .git" }
  const walked = walkFolders(root, segments, null)
  if (walked.error) return walked
  const absolute = path.join(root, ...segments)
  if (!absolute.startsWith(root + path.sep)) return { error: "not a project path" }
  return { absolute }
}

/*
 * The folders on the way to a file. A folder that is now a file is fine only
 * when that file is one the undo removes first (the run turned a folder into
 * a file); `blocker` names it.
 */
function walkFolders(root, segments, removing) {
  let current = root
  for (let index = 0; index < segments.length - 1; index += 1) {
    current = path.join(current, segments[index])
    let stat
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      if (error.code === "ENOENT") return {} // created on restore, as a real folder
      return { error: "unreadable folder" }
    }
    if (stat.isSymbolicLink()) return { error: "a folder on the way is now a link" }
    if (!stat.isDirectory()) {
      const relative = segments.slice(0, index + 1).join("/")
      if (removing?.has(relative)) return { blocker: relative }
      return { error: "a folder on the way is now a file" }
    }
  }
  return {}
}

/** Every file under a folder, relative to the root; null when it holds a link or anything odd. */
function filesUnder(root, relative, limit = 2_000) {
  const found = []
  const walk = (rel) => {
    let entries
    try {
      entries = fs.readdirSync(path.join(root, ...rel.split("/")), { withFileTypes: true })
    } catch {
      return false
    }
    for (const entry of entries) {
      const child = `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        if (!walk(child)) return false
      } else if (entry.isFile()) found.push(child)
      else return false
      if (found.length > limit) return false
    }
    return true
  }
  return walk(relative) ? found : null
}

/** Why a file the run created cannot be deleted as it is; null when it is exactly as the run left it. */
function createdDrift(root, file) {
  const where = safeProjectPath(root, file.path)
  if (where.error) return where.error
  const now = inspect(where.absolute)
  if (now.kind === "none") return "deleted since"
  if (now.kind === "symlink") return "is now a link"
  if (now.kind === "dir") return "is now a folder"
  if (now.kind === "too-large") return "edited since"
  if (now.kind !== "file") return "cannot be read"
  if (now.sha256 !== file.after.sha256) return "edited since"
  if (typeof file.after.executable === "boolean" && now.executable !== file.after.executable) return "permissions changed since"
  return null
}

/**
 * Why a file the run modified or deleted cannot be written back; null when it
 * is exactly as the run left it. `removing` is the set of created files the
 * undo deletes first; `blockers` names the ones this file relies on.
 */
function restoreDrift(root, file, removing) {
  const segments = file.path.split("/")
  const where = safeProjectPath(root, file.path)
  if (where.error && where.error !== "a folder on the way is now a file") return { why: where.error, blockers: [] }
  const walked = walkFolders(root, segments, removing)
  if (walked.error) return { why: walked.error, blockers: [] }
  if (walked.blocker) {
    return file.after.exists ? { why: "a folder on the way is now a file", blockers: [] } : { why: null, blockers: [walked.blocker] }
  }
  const absolute = path.join(root, ...segments)
  let now = inspect(absolute)
  const blockers = []
  if (now.alias) {
    const aliasPath = [...segments.slice(0, -1), now.alias].join("/")
    if (!removing.has(aliasPath)) return { why: "another file with the same name in different case is there", blockers: [] }
    blockers.push(aliasPath)
    now = { exists: false, kind: "none" }
  }
  if (!file.after.exists) {
    if (now.kind === "none") return { why: null, blockers }
    if (now.kind === "dir") {
      const inside = filesUnder(root, file.path)
      if (inside && inside.every((child) => removing.has(child))) return { why: null, blockers: [...blockers, ...inside] }
      return { why: "a folder is there now", blockers: [] }
    }
    if (now.kind === "symlink") return { why: "is now a link", blockers: [] }
    if (now.kind === "file" || now.kind === "too-large") return { why: "created again since", blockers: [] }
    return { why: "cannot be read", blockers: [] }
  }
  if (now.kind === "none") return { why: "deleted since", blockers: [] }
  if (now.kind === "symlink") return { why: "is now a link", blockers: [] }
  if (now.kind === "dir") return { why: "is now a folder", blockers: [] }
  if (now.kind === "too-large") return { why: "edited since", blockers: [] }
  if (now.kind !== "file") return { why: "cannot be read", blockers: [] }
  if (now.sha256 !== file.after.sha256) return { why: "edited since", blockers: [] }
  if (typeof file.after.executable === "boolean" && now.executable !== file.after.executable) return { why: "permissions changed since", blockers: [] }
  return { why: null, blockers }
}

function validEntry(file) {
  if (!file || typeof file !== "object" || typeof file.path !== "string" || !CHANGES.has(file.change) || typeof file.undoable !== "boolean") return false
  const { before, after } = file
  if (!before || typeof before !== "object" || !after || typeof after !== "object") return false
  if (typeof before.exists !== "boolean" || typeof after.exists !== "boolean") return false
  if ((file.change === "created") !== !before.exists || (file.change === "deleted") !== !after.exists) return false
  if (!file.undoable) return true
  if (before.exists && (!FILE_MODES.has(before.mode) || typeof before.blob !== "string" || !BLOB.test(before.blob))) return false
  if (after.exists && (typeof after.sha256 !== "string" || !SHA.test(after.sha256))) return false
  return true
}

/** The saved copy's path once its name, kind and hash check out; `{ error }` otherwise. */
function checkBlob(dir, file, maxBytes) {
  const digest = BLOB.exec(file.before.blob)[1]
  const absolute = path.join(dir, "blobs", digest)
  let stat
  try {
    stat = fs.lstatSync(absolute)
  } catch {
    return { error: "the saved copy is missing" }
  }
  if (!stat.isFile()) return { error: "the saved copy is damaged" }
  if (stat.size > maxBytes) return { error: "the saved copy is damaged" }
  try {
    if (hashFile(absolute) !== digest) return { error: "the saved copy is damaged" }
  } catch {
    return { error: "the saved copy cannot be read" }
  }
  return { absolute, digest }
}

/** True when a file is already as it was before the run (an earlier undo put it back). */
function isBack(root, dir, file) {
  const where = safeProjectPath(root, file.path)
  if (where.error) return false
  const now = inspect(where.absolute)
  if (!file.before.exists) return now.kind === "none"
  const digest = BLOB.exec(file.before.blob)[1]
  return now.kind === "file" && now.sha256 === digest && now.executable === (file.before.mode === "100755")
}

function withExecutable(mode, executable) {
  const base = mode & 0o777
  return executable ? base | ((base & 0o444) >> 2) : base & ~0o111
}

/** Removes a folder holding only empty folders (the files in it were just deleted). */
function removeEmptyTree(absolute) {
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    if (!entry.isDirectory()) throw new Error("the folder in the way is not empty")
    removeEmptyTree(path.join(absolute, entry.name))
  }
  fs.rmdirSync(absolute)
}

/*
 * Writes a modified or deleted file back: folders made one at a time (none can
 * be a link), the bytes into a new temp file beside it (`wx`: never through an
 * existing name), permissions set on the open file, then renamed into place,
 * which replaces a name and never follows one.
 */
function writeBack(root, file, bytes) {
  const segments = file.path.split("/")
  let current = root
  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment)
    let stat
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      if (error.code !== "ENOENT") throw error
      fs.mkdirSync(current)
      continue
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("a folder on the way is not a folder")
  }
  const absolute = path.join(root, ...segments)
  const now = inspect(absolute)
  const executable = file.before.mode === "100755"
  let mode = null
  if (file.change === "modified") {
    if (now.kind !== "file") throw new Error("changed just now")
    mode = withExecutable(now.mode, executable)
  } else if (now.kind === "dir") removeEmptyTree(absolute)
  else if (now.kind !== "none" || now.alias) throw new Error("changed just now")
  const temp = path.join(path.dirname(absolute), `.${path.basename(absolute)}.dezzi-${crypto.randomBytes(4).toString("hex")}.tmp`)
  const fd = fs.openSync(temp, "wx", mode ?? (executable ? 0o777 : 0o666))
  try {
    let offset = 0
    while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset)
    if (mode !== null) fs.fchmodSync(fd, mode)
  } catch (error) {
    fs.closeSync(fd)
    fs.rmSync(temp, { force: true })
    throw error
  }
  fs.closeSync(fd)
  try {
    fs.renameSync(temp, absolute)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

function saveRecord(dir, record) {
  writeFileAtomic(path.join(dir, "checkpoint.json"), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
}

const why = (file) => (file.reason === "too-large" || file.reason === "run-too-large" ? "too large to keep a copy" : `cannot be put back (${file.reason})`)

/**
 * Puts back every file the run touched, only if every one is still exactly as
 * the run left it. `projectRoot` is the folder the caller expects the run to
 * belong to; a checkpoint naming another is refused. `{ partial: true }`
 * restores the unchanged, undoable subset and reports the rest. A failure part
 * way records what was restored, so calling it again finishes the rest. Never
 * throws. `onVerified` (tests) runs after every check and before the first write.
 *
 * @returns {Promise<{ok: true, restored: string[], skipped: Array<{path, why}>}
 *                  | {ok: false, reason: "no-checkpoint"|"already-undone"|"project-missing"|"changed-since"|"not-undoable"|"failed",
 *                     message, conflicts?: Array<{path, why}>, restored: string[]}>}
 */
export async function undoRun(runId, { partial = false, projectRoot = null, onVerified = null } = {}) {
  try {
    return await undoChecked(runId, { partial, projectRoot, onVerified })
  } catch (error) {
    return { ok: false, reason: "failed", message: `The undo stopped: ${error?.message ?? error}`, restored: [] }
  }
}

async function undoChecked(runId, { partial, projectRoot, onVerified }) {
  const nothing = { ok: false, reason: "no-checkpoint", message: "There is nothing saved for this run.", restored: [] }
  let dir
  try {
    dir = checkpointDir(runId)
  } catch {
    return nothing
  }
  const record = readCheckpoint(runId)
  if (!record) return nothing
  const paths = record.files.map((file) => file?.path)
  if (!record.files.every(validEntry) || new Set(paths).size !== paths.length) {
    return { ok: false, reason: "no-checkpoint", message: "The saved checkpoint of this run is damaged, so nothing was undone.", restored: [] }
  }
  if (record.undoneAt) return { ok: false, reason: "already-undone", message: "This run was already undone.", restored: [] }
  if (typeof projectRoot !== "string" || nativeRoot(projectRoot) !== record.projectRoot) {
    return { ok: false, reason: "project-missing", message: "The saved checkpoint belongs to another project folder.", restored: [] }
  }
  const root = nativeRoot(record.projectRoot)
  if (!root || root !== record.projectRoot || !isDirectory(root)) {
    return { ok: false, reason: "project-missing", message: "The project folder has moved or is gone.", restored: [] }
  }

  const done = new Set(Array.isArray(record.undoing?.done) ? record.undoing.done.filter((item) => typeof item === "string") : [])
  const conflicts = []
  const restored = []
  const pending = []
  for (const file of record.files) {
    if (!file.undoable) conflicts.push({ path: file.path, why: why(file) })
    else if (done.has(file.path)) {
      if (isBack(root, dir, file)) restored.push(file.path)
      else conflicts.push({ path: file.path, why: "changed after the undo began" })
    } else pending.push(file)
  }

  // Every saved copy first: a damaged one stops the undo before any write.
  const maxBlob = Math.max(DEFAULT_LIMITS.maxRunBytes, DEFAULT_LIMITS.maxFileBytes)
  const blobs = new Map()
  const broken = new Set()
  for (const file of pending) {
    if (!file.before.exists) continue
    const blob = checkBlob(dir, file, maxBlob)
    if (blob.error) {
      broken.add(file.path)
      conflicts.push({ path: file.path, why: blob.error })
    } else blobs.set(file.path, blob)
  }

  // Created files are deleted first; a modified or deleted file that relies on
  // one of them being gone (a folder turned into a file, a case-only rename)
  // keeps it when it cannot come back itself, so both halves stay.
  const created = pending.filter((file) => !file.before.exists)
  const others = pending.filter((file) => file.before.exists)
  const removing = new Set()
  for (const file of created) {
    const drift = createdDrift(root, file)
    if (drift) conflicts.push({ path: file.path, why: drift })
    else removing.add(file.path)
  }
  // Related: one sits inside the other (a folder became a file, or the
  // reverse), or the two names differ only in case.
  const related = (made, gone) => made.startsWith(`${gone}/`) || gone.startsWith(`${made}/`) || made.toLowerCase() === gone.toLowerCase()
  let plan
  for (;;) {
    plan = others.map((file) => ({ file, ...restoreDrift(root, file, removing) }))
    const failing = plan.filter((item) => item.why || broken.has(item.file.path)).map((item) => item.file.path)
    const kept = [...removing].filter((made) => failing.some((gone) => related(made, gone)))
    if (kept.length === 0) break
    for (const made of kept) {
      removing.delete(made)
      conflicts.push({ path: made, why: `kept, because ${failing.find((gone) => related(made, gone))} could not be put back` })
    }
  }
  for (const item of plan) if (item.why && !broken.has(item.file.path)) conflicts.push({ path: item.file.path, why: item.why })
  const readyOthers = plan.filter((item) => !item.why && !broken.has(item.file.path)).map((item) => item.file)
  const readyCreated = created.filter((file) => removing.has(file.path))

  if (conflicts.length && !partial) {
    const onlyUnsaved = conflicts.every((conflict) => record.files.find((file) => file.path === conflict.path)?.undoable === false)
    return {
      ok: false,
      reason: onlyUnsaved ? "not-undoable" : "changed-since",
      message: onlyUnsaved ? "Some files this run changed were not saved, so it cannot be undone exactly." : "Some files changed after this run, so nothing was undone.",
      conflicts,
      restored: [],
    }
  }
  if (typeof onVerified === "function") await onVerified()

  const progress = { startedAt: record.undoing?.startedAt ?? Date.now(), done: [...restored] }
  const note = (file) => {
    restored.push(file.path)
    progress.done.push(file.path)
    saveRecord(dir, { ...record, state: "undoing", undoing: progress, undoneAt: null })
  }
  let stopped = false
  const fail = (file, reason) => {
    conflicts.push({ path: file.path, why: reason })
    if (!partial) stopped = true
  }

  // Checked again just before each write: the checks above and these are what
  // stand between an undo and someone's edit made a moment ago.
  const removed = new Set()
  for (const file of readyCreated) {
    if (stopped) break
    const drift = createdDrift(root, file)
    if (drift) {
      fail(file, drift)
      continue
    }
    try {
      fs.unlinkSync(safeProjectPath(root, file.path).absolute)
      removed.add(file.path)
      note(file)
    } catch (error) {
      fail(file, error.message)
    }
  }
  for (const file of readyOthers) {
    if (stopped) break
    const { why: drift, blockers } = restoreDrift(root, file, removed)
    if (drift || blockers.some((blocker) => !removed.has(blocker))) {
      fail(file, drift ?? "a file in the way is still there")
      continue
    }
    try {
      const blob = blobs.get(file.path)
      const bytes = fs.readFileSync(blob.absolute)
      if (sha256(bytes) !== blob.digest) throw new Error("the saved copy is damaged")
      writeBack(root, file, bytes)
      note(file)
    } catch (error) {
      fail(file, error.message)
    }
  }
  if (!partial && conflicts.length) {
    return { ok: false, reason: "failed", message: "The undo stopped part way; what was put back is remembered, so undo again to finish once the files listed are fixed.", conflicts, restored }
  }
  if (conflicts.length) {
    // Partial undo with skipped conflicts stays resumable in "undoing" without
    // stamping undoneAt, so the person can fix the skipped files and retry.
    try {
      saveRecord(dir, { ...record, state: "undoing", undoing: progress, undoneAt: null })
    } catch {
      /* best effort */
    }
    return { ok: true, restored, skipped: conflicts }
  }
  try {
    const { undoing, ...rest } = record
    saveRecord(dir, { ...rest, state: "undone", undoneAt: Date.now(), restored })
  } catch {
    // The files are back; failing to remember that only allows a second undo,
    // which then finds every file already back.
  }
  return { ok: true, restored, skipped: conflicts }
}

/** A checkpoint side ("before" or "after") as one shape: gone, or a file's hash and executable bit. */
function savedState(file, side) {
  const saved = file?.[side]
  if (!saved?.exists) return { exists: false }
  if (side === "after") return { exists: true, sha256: saved.sha256, executable: typeof saved.executable === "boolean" ? saved.executable : null }
  const digest = BLOB.exec(String(saved.blob ?? ""))?.[1]
  return digest ? { exists: true, sha256: digest, executable: saved.mode === "100755" } : { other: "was not saved" }
}

function sameState(found, wanted) {
  if (found.other || wanted.other) return false
  if (!wanted.exists) return !found.exists
  return Boolean(found.exists) && found.sha256 === wanted.sha256 && (typeof wanted.executable !== "boolean" || typeof found.executable !== "boolean" || found.executable === wanted.executable)
}

const looksLikeEntry = (file) => Boolean(file) && typeof file.path === "string" && typeof file.before?.exists === "boolean" && typeof file.after?.exists === "boolean"

/**
 * Folds a chain of checkpoints (oldest first) into ONE checkpoint so undoRun
 * checks every run before writing anything. Answers `{ files, blobs }` or null.
 */
export function foldChain(records) {
  const byPath = new Map()
  for (const { id, record } of records) {
    const done = new Set(Array.isArray(record.undoing?.done) ? record.undoing.done : [])
    const paths = new Set()
    for (const file of record.files) {
      if (!looksLikeEntry(file) || paths.has(file.path)) return null
      paths.add(file.path)
      if (!byPath.has(file.path)) byPath.set(file.path, [])
      // A path an earlier undo already put back is left as it was before.
      byPath.get(file.path).push({ id, file, left: done.has(file.path) ? savedState(file, "before") : savedState(file, "after") })
    }
  }
  const files = []
  const blobs = new Map()
  for (const [where, touches] of byPath) {
    const first = touches[0].file
    const unsaved = touches.find(({ file }) => !file.undoable)
    if (unsaved) {
      const last = touches.at(-1).file.after
      if (first.before.exists || last.exists) {
        files.push({
          path: where,
          change: !first.before.exists ? "created" : last.exists ? "modified" : "deleted",
          undoable: false,
          reason: unsaved.file.reason ?? "not-saved",
          before: first.before,
          after: last,
        })
      }
      continue
    }
    let left = touches[0].left
    for (const { file, left: next } of touches.slice(1)) {
      if (!sameState(left, savedState(file, "before"))) break
      left = next
    }
    if (left.other) left = { exists: true, sha256: "0".repeat(64) }
    if (!first.before.exists && !left.exists) continue
    const after = left.exists ? { exists: true, sha256: left.sha256, ...(typeof left.executable === "boolean" ? { executable: left.executable } : {}) } : { exists: false }
    files.push({ path: where, change: !first.before.exists ? "created" : after.exists ? "modified" : "deleted", undoable: true, before: first.before, after })
    const digest = BLOB.exec(String(first.before.blob ?? ""))?.[1]
    if (first.before.exists && digest) blobs.set(digest, path.join(checkpointDir(touches[0].id), "blobs", digest))
  }
  return { files, blobs }
}

function chainFoldId(ids) {
  return `chain_${crypto.createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 32)}`
}

/** Writes the folded checkpoint of a chain beside the runs' own; resumes an active `undoing` fold. */
export function writeFold(ids, root, fold) {
  const id = chainFoldId(ids)
  const dir = checkpointDir(id)
  const old = readCheckpoint(id)
  if (old && checkpointState(old) === "undoing" && old.projectRoot === root && JSON.stringify(old.chain) === JSON.stringify(ids)) return id
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, "blobs"), { recursive: true, mode: 0o700 })
  for (const [digest, source] of fold.blobs) {
    // A missing or damaged copy stays missing or damaged: undoRun refuses it.
    try {
      fs.linkSync(source, path.join(dir, "blobs", digest))
    } catch {
      try {
        fs.copyFileSync(source, path.join(dir, "blobs", digest))
      } catch {
        /* undoRun reports the saved copy as missing */
      }
    }
  }
  saveRecord(dir, { version: 2, state: "ready", runId: id, projectRoot: root, createdAt: Date.now(), chain: ids, files: fold.files, undoneAt: null })
  return id
}

/** Marks one run of a chain undone, as undoRun marks its own run. */
export function markUndone(id, restored) {
  const record = readCheckpoint(id)
  if (!record) return
  const { undoing, ...rest } = record
  const mine = new Set(record.files.map((file) => file?.path))
  saveRecord(checkpointDir(id), { ...rest, state: "undone", undoneAt: Date.now(), restored: restored.filter((item) => mine.has(item)) })
}

/**
 * Undoes a chain of open run checkpoints (`[{ id, record }]`, oldest first)
 * through a single folded checkpoint, keeping crash-safe resumability on
 * partial or interrupted undos.
 */
export async function undoCheckpointChain(open, { partial = false, projectRoot } = {}) {
  const ids = open.map(({ id }) => id)
  const foldId = chainFoldId(ids)
  const existing = readCheckpoint(foldId)
  // Crash recovery: if a previous chain undo already finished restoring and
  // marked the fold undone before finishing member markUndone calls, finish now.
  if (existing && checkpointState(existing) === "undone" && existing.projectRoot === projectRoot && JSON.stringify(existing.chain) === JSON.stringify(ids)) {
    const restored = Array.isArray(existing.restored) ? existing.restored : []
    for (const { id } of open) markUndone(id, restored)
    fs.rmSync(checkpointDir(foldId), { recursive: true, force: true })
    return { ok: false, reason: "already-undone", message: "This run was already undone.", restored: [], undone: [] }
  }
  const fold = foldChain(open)
  if (!fold) return { ok: false, reason: "no-checkpoint", message: "The saved checkpoint of a run of this change is damaged, so nothing was undone.", restored: [], undone: [] }
  writeFold(ids, projectRoot, fold)
  const result = await undoRun(foldId, { partial, projectRoot })
  if (!result.ok) {
    if (result.reason !== "failed") fs.rmSync(checkpointDir(foldId), { recursive: true, force: true })
    return { ...result, undone: [] }
  }
  if (result.skipped.length > 0) {
    // Keep the fold's "undoing" checkpoint on disk so retrying finishes the skipped paths.
    return { ...result, undone: [] }
  }
  for (const { id } of open) markUndone(id, result.restored)
  fs.rmSync(checkpointDir(foldId), { recursive: true, force: true })
  return { ...result, undone: ids }
}

/**
 * Keeps the newest `keep` checkpoints of `projectRoot` and deletes the rest.
 * Active `undoing` checkpoints (including resumable chain folds) are exempt.
 * Answers the run ids it deleted. Never throws.
 */
export function pruneCheckpoints(projectRoot, { keep = DEFAULT_KEEP } = {}) {
  const root = nativeRoot(projectRoot)
  let names = []
  try {
    names = fs.readdirSync(runsRoot())
  } catch {
    return []
  }
  const mine = []
  for (const name of names) {
    if (!RUN_ID.test(name)) continue
    const record = readCheckpoint(name)
    if (!record || record.projectRoot !== root) continue
    if (checkpointState(record) === "undoing") continue
    mine.push({ name, createdAt: Number(record.createdAt) || 0, isChain: Array.isArray(record.chain) })
  }
  mine.sort((a, b) => (a.isChain !== b.isChain ? (a.isChain ? 1 : -1) : b.createdAt - a.createdAt || (a.name < b.name ? 1 : -1)))
  const removed = []
  for (const { name } of mine.slice(Math.max(0, keep))) {
    try {
      fs.rmSync(checkpointDir(name), { recursive: true, force: true })
      removed.push(name)
    } catch {
      /* the next prune tries again */
    }
  }
  return removed
}
