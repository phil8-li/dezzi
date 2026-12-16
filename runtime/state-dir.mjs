/**
 * Where this machine's Dezzi state lives, and the one way a file there is
 * written.
 *
 * Five stores share the folder: the editor registry (`editors/`), the port pair
 * each app was given (`ports.json`), the page each app was last on (`pages/`),
 * the editor's cross-origin storage (`storage/`) and the agents the designer
 * lets Dezzi start (`agents.json`, runtime/local-agents/connections.mjs). Each
 * of the first four used to derive the folder from the registry's path and to
 * carry its own copy of the temp-and-rename write, with two different rules
 * for the temp name. One root and one writer keep the five agreeing about
 * where they are and how a reader is protected from half a file.
 *
 * A leaf: it imports nothing of this package, so any store can import it
 * without pulling another store in for a path.
 *
 * The writer is the package's only temp-and-rename: the server's stores (the
 * options file, a control default's source, the lint ignore list, the library
 * list and credentials) and the desk's tab file import it from here too, so a
 * fix to how a reader is protected lands everywhere at once.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/**
 * `~/.local/state/dezzi`: one folder for the whole machine, outside any
 * project, so every editor sees every other editor's state whichever project
 * it was started in. Resolved per call, because tests point `HOME` at a temp
 * folder after this module has loaded.
 */
export function stateRoot() {
  return path.join(os.homedir(), ".local", "state", "dezzi")
}

/*
 * What this machine's state holds is the designer's: briefs, notes, page
 * paths, project folders, the editor's storage. Under the usual 022 umask a
 * plain write leaves it readable by every account on the machine, so a file
 * written under the state root is created 0600 and a folder made for it 0700,
 * and the root itself is narrowed to 0700 once per process. Only under the
 * state root: the same writer rewrites a component's source in a project
 * (server/control-defaults.mjs), whose mode is not ours to change. A chmod
 * that fails (a read-only or foreign file system, a root owned by another
 * account) is not an error: the write goes on as before.
 */
export const PRIVATE_FILE_MODE = 0o600
const PRIVATE_DIR_MODE = 0o700
const narrowedRoots = new Set()

function isUnderStateRoot(file) {
  const root = stateRoot()
  return path.resolve(file).startsWith(root + path.sep)
}

/** Best effort: the state root at 0700, once per process per root. */
function narrowStateRoot() {
  const root = stateRoot()
  if (narrowedRoots.has(root)) return
  try {
    fs.chmodSync(root, PRIVATE_DIR_MODE)
    narrowedRoots.add(root)
  } catch {
    // Missing yet, read-only, or not ours: see above.
  }
}

/**
 * Makes `dir` (and its parents) with `mode` for the folders it creates, then
 * narrows the state root when `dir` is under it. Never throws for the chmod.
 */
export function makePrivateDir(dir, mode = PRIVATE_DIR_MODE) {
  fs.mkdirSync(dir, { recursive: true, mode })
  if (isUnderStateRoot(dir) || path.resolve(dir) === stateRoot()) narrowStateRoot()
}

/** The async `makePrivateDir`, for a caller on the server's request path. */
async function makePrivateDirAsync(dir, mode = PRIVATE_DIR_MODE) {
  await fs.promises.mkdir(dir, { recursive: true, mode })
  if (isUnderStateRoot(dir) || path.resolve(dir) === stateRoot()) narrowStateRoot()
}

/*
 * Beside the target, so the rename stays on one file system. Unique per write,
 * not only per process, because one process can write the same file twice
 * before the first rename lands. A dotfile ending in `.tmp`, so a reader that
 * lists `*.json` never parses it and a dev server watching a project folder
 * (a control default rewrites a component's source) does not see a new module.
 */
function temporaryFor(file) {
  return path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`)
}

/**
 * Writes `text` to `file` so that a reader sees the old file or the new one,
 * never half of either: written beside it under a temp name and renamed over
 * it. Creates the folder first. `mode` applies to the temp file at creation,
 * before it holds any content, which is how a credential file is never
 * readable by anyone else for even a moment. Under the state root `mode`
 * defaults to 0600 and a new folder is 0700 (see PRIVATE_FILE_MODE).
 *
 * Throws what the file system threw, after removing the temp file. Every store
 * in `runtime/` treats a failed write as a lost memory rather than a failed
 * launch, so each catches; the endpoint file catches to print why.
 */
export function writeFileAtomic(file, text, { mode } = {}) {
  const temp = temporaryFor(file)
  const owned = isUnderStateRoot(file)
  if (mode === undefined && owned) mode = PRIVATE_FILE_MODE
  try {
    if (owned) makePrivateDir(path.dirname(file))
    else fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(temp, text, mode === undefined ? "utf8" : { encoding: "utf8", mode })
    fs.renameSync(temp, file)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      /* nothing else to try */
    }
    throw error
  }
}

/** `writeFileAtomic` for a caller on the server's request path, which must not block. */
export async function writeFileAtomicAsync(file, text, { mode } = {}) {
  const temp = temporaryFor(file)
  const owned = isUnderStateRoot(file)
  if (mode === undefined && owned) mode = PRIVATE_FILE_MODE
  try {
    if (owned) await makePrivateDirAsync(path.dirname(file))
    else await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.writeFile(temp, text, mode === undefined ? "utf8" : { encoding: "utf8", mode })
    await fs.promises.rename(temp, file)
  } catch (error) {
    await fs.promises.rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

const REAL_ROOT_TTL_MS = 30_000
const REAL_ROOT_MAX = 512
const realRootCache = new Map()

/*
 * One project has many spellings: a symlinked folder, a trailing slash, a
 * relative path. The supervisor, the start screen and each editor's config all
 * name the root their own way, so a key built from a root uses the real folder,
 * or none of them would find what another wrote. A folder that cannot be
 * resolved (gone, or one macOS will not stat) keeps its resolved spelling.
 * Case-preserving `fs.realpathSync`, as start-choice.mjs and source-guard.mjs
 * use: every module must spell one folder alike, or a key written by one is a
 * miss in another. Known limit: on a volume that ignores case, `/x/MyApp` and
 * `/x/myapp` are still two keys (two note buckets, two remembered ports).
 */
export function realRoot(projectRoot) {
  if (typeof projectRoot !== "string" || projectRoot.length === 0) return ""
  const now = Date.now()
  const hit = realRootCache.get(projectRoot)
  if (hit && now - hit.at < REAL_ROOT_TTL_MS) {
    // Refresh LRU recency.
    realRootCache.delete(projectRoot)
    realRootCache.set(projectRoot, hit)
    return hit.value
  }
  try {
    const resolved = fs.realpathSync(projectRoot)
    if (hit) realRootCache.delete(projectRoot)
    else if (realRootCache.size >= REAL_ROOT_MAX) realRootCache.delete(realRootCache.keys().next().value)
    realRootCache.set(projectRoot, { value: resolved, at: now })
    return resolved
  } catch {
    if (hit) realRootCache.delete(projectRoot)
    return path.resolve(projectRoot)
  }
}
