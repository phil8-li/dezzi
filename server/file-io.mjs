/**
 * The file I/O the server modules share.
 *
 * The whole-project reads (pages, component usage) stat and read every source
 * file under the project, and what that costs on a first read is the thread
 * pool's syscalls, not the bytes: hence the limiter, the known-size read and
 * the per-file cache. The atomic writer the small stores use lives in
 * `runtime/state-dir.mjs`, the package's one temp-and-rename.
 */

import fs from "node:fs"
import path from "node:path"

/**
 * Stamps a directory (`mtimeMs:size:ino`) so a later check can tell in one
 * synchronous stat whether any entry was added, removed, or renamed inside it.
 */
export function stampDir(dir) {
  try {
    const stat = fs.statSync(dir)
    return { dir, mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino }
  } catch {
    return null
  }
}

/**
 * True when every directory stamped during a prior walk still exists with the
 * exact same `mtimeMs`, `size`, and `ino` (meaning zero files or folders were
 * created, deleted, or renamed under those directories).
 */
export function dirsFresh(dirs) {
  if (!Array.isArray(dirs) || dirs.length === 0) return false
  for (let i = 0; i < dirs.length; i += 1) {
    const entry = dirs[i]
    try {
      const stat = fs.statSync(entry.dir)
      if (stat.mtimeMs !== entry.mtimeMs || stat.size !== entry.size || stat.ino !== entry.ino) return false
    } catch {
      return false
    }
  }
  return true
}

// One unref'd recursive fs.watch per project root, shared across HTTP route
// caches on platforms with native recursive watching (macOS FSEvents / Windows).
const projectWatchers = new Map()
let exitHookInstalled = false

function closeAllWatchers() {
  for (const state of projectWatchers.values()) {
    try {
      state.watcher?.close()
    } catch {
      /* best effort on exit */
    }
  }
  projectWatchers.clear()
}

/**
 * Returns a shared watcher state for `projectRoot`, or null on platforms
 * without recursive `fs.watch`. Consumers read `generation` and `dirtyFiles`
 * to skip redundant full-tree `stat` passes between edits.
 */
export function getProjectWatcher(projectRoot) {
  if (process.platform !== "darwin" && process.platform !== "win32") return null
  if (!projectRoot || typeof projectRoot !== "string") return null
  const key = path.resolve(projectRoot)
  const existing = projectWatchers.get(key)
  if (existing && existing.alive) return existing

  const state = {
    root: key,
    alive: false,
    startedAt: Date.now(),
    generation: 0,
    watcher: null,
    // Per-consumer dirty queues: each consumer calls `subscribe()` so draining
    // dirty paths in one module never hides an edit from another module.
    consumers: new Set(),
    subscribe() {
      const token = { dirtyFiles: new Set(), treeDirty: true }
      state.consumers.add(token)
      return token
    },
    unsubscribe(token) {
      state.consumers.delete(token)
    },
    markAllDirty() {
      state.generation += 1
      for (const token of state.consumers) {
        token.treeDirty = true
        token.dirtyFiles.clear()
      }
    },
    markFileDirty(fullPath) {
      state.generation += 1
      for (const token of state.consumers) {
        if (!token.treeDirty) token.dirtyFiles.add(fullPath)
      }
    },
  }

  try {
    const watcher = fs.watch(key, { recursive: true, persistent: false }, (_eventType, filename) => {
      if (!filename) {
        state.markAllDirty()
        return
      }
      const rel = String(filename)
      // Ignore build/git/dep churn so unrelated writes do not invalidate source caches.
      const first = rel.split(/[\\/]/, 1)[0]
      if (first === ".git" || first === "node_modules" || first === ".next" || first === "dist" || first === "build") return
      state.markFileDirty(path.join(key, rel))
    })
    watcher.unref?.()
    watcher.on("error", () => {
      state.alive = false
      state.markAllDirty()
      try {
        watcher.close()
      } catch {
        /* ignore */
      }
      if (projectWatchers.get(key) === state) projectWatchers.delete(key)
    })
    state.watcher = watcher
    state.alive = true
    projectWatchers.set(key, state)
    if (!exitHookInstalled) {
      exitHookInstalled = true
      process.once("exit", closeAllWatchers)
    }
    return state
  } catch {
    return null
  }
}

/** Forces every watcher consumer for `projectRoot` to re-verify on its next read. */
export function invalidateProjectWatcher(projectRoot) {
  if (!projectRoot) return
  const state = projectWatchers.get(path.resolve(projectRoot))
  if (state) state.markAllDirty()
}

/**
 * A gate that runs at most `limit` tasks at once, in the order they arrive.
 *
 * One at a time, each file paid a full open/read/close round trip in series.
 * Fixed batches did better but waited on each batch's slowest file; a gate
 * keeps the disk busy without holding a descriptor per file in the project,
 * and lets a walk hand files over as it finds them, so the reading starts
 * before the walk ends.
 */
export function createLimiter(limit = 32) {
  const queue = []
  let next = 0
  let active = 0
  const pump = () => {
    while (active < limit && next < queue.length) {
      const { task, resolve, reject } = queue[next]
      queue[next++] = null
      active += 1
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          active -= 1
          if (next === queue.length) {
            queue.length = 0
            next = 0
          }
          pump()
        })
    }
    if (next === queue.length) {
      queue.length = 0
      next = 0
    }
  }
  return (task) =>
    new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject })
      pump()
    })
}

/**
 * A file's text, read with the size a stat of it already gave.
 *
 * `readFile` opens, stats, reads and closes, through a promise-wrapped file
 * handle; with the size in hand this opens, reads in a loop until EOF (handling
 * short POSIX reads) and closes, a quarter fewer trips through the pool per
 * file. One byte more than the stat said is asked for, so a file that grew
 * since is noticed and read whole rather than cut short.
 */
export function readKnownSize(file, size) {
  return new Promise((resolve, reject) => {
    fs.open(file, "r", (openError, fd) => {
      if (openError) return reject(openError)
      const buffer = Buffer.allocUnsafe(size + 1)
      let total = 0
      const step = () => {
        fs.read(fd, buffer, total, buffer.length - total, total, (readError, bytesRead) => {
          if (readError) {
            fs.close(fd, () => {})
            return reject(readError)
          }
          total += bytesRead
          if (bytesRead > 0 && total < buffer.length) return step()
          fs.close(fd, () => {})
          if (total > size) return resolve(fs.promises.readFile(file, "utf8"))
          resolve(buffer.toString("utf8", 0, total))
        })
      }
      step()
    })
  })
}
