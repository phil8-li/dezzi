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
