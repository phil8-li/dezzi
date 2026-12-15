/**
 * Finds out whether this copy of Dezzi is behind the repo's main branch,
 * and brings it up to date.
 *
 * There are two ways Dezzi gets onto a machine, and each updates its own
 * way:
 *
 * - A git clone (the README, the landing page, `node desktop/mac/install.mjs`
 *   from a checkout). The clone is the install, so updating is a fast-forward
 *   of its main branch, then the same `npm ci` or build that `npm install` ran.
 *   A clone with local work in it, on another branch, or with commits main does
 *   not have, is someone developing Dezzi: it is never touched, and the
 *   status says why.
 * - A copy without .git (the Mac download, desktop/mac/package.mjs). It carries
 *   the commit it was made from (SOURCE_STAMP). Updating downloads that
 *   commit's archive from GitHub, assembles the same payload beside the
 *   install, installs and builds it there, checks it, and only then swaps the
 *   folders. A failure at any step leaves the running copy as it was.
 *
 * THE UPDATER'S STATE (`createUpdater`). One value, moved only by `set()`;
 * `status().state` is its name on the wire, which the page, the desk's title
 * bar and `dezzi --update` all read:
 *
 *   idle --start(), 3 s later--> checking
 *   idle|current|available|blocked|unsupported|error --check()--> checking
 *   checking --check answered--> current | available | blocked | unsupported
 *   checking --check threw--> error (during: "check"; the last check is kept)
 *   any but updating|updated --apply()--> updating ("Starting the update")
 *     ...at once, before anything is awaited, so the answer to the press and
 *     every poll after it say "updating". A check in flight is let finish and
 *     its answer dropped.
 *   updating --main has nothing new--> current
 *   updating --this copy cannot update (blocked, offline)--> error (during: "update")
 *   updating --each step--> updating (step says which)
 *   updating --the new files are in place--> updated ("restarting": the files
 *     are new, and only a restart runs them)
 *   updating --a step threw--> error (during: "update"; the copy is as it was)
 *   updated --restartFailed(reason)--> error (during: "update")
 *   error after a restart that failed --apply()--> updated (the restart again)
 *   updating|updated, or files already updated --check()--> unchanged
 *
 * Wire names, for the union the cleanup names: "current" is up to date,
 * "updated" is restarting, "error" is failed (with `failed` saying during
 * what, and `error` the sentence).
 *
 * RESTART AND RESUME. Restarting is the caller's part: the files on disk change
 * here, and every running process keeps the code it loaded until it is
 * restarted. The start screen subscribes once (`onChange`) and calls its
 * `onRestart` on each entry into "updated"; cli.mjs `restartAfterUpdate` is
 * that callback.
 *
 *   running --entry into "updated"--> saveResume(open editors) -> resume.json
 *   resume.json is saved by the supervisor that ran the update, and taken (read
 *     and deleted) by the next supervisor to boot, within 5 minutes; older is
 *     some other run's and dropped.
 *   desk runs from this copy (deskRunsFrom) --> restartDesk(): launchd stops
 *     the desk's whole process group, the start screen with it, and starts it
 *     again from the new files. A start screen the desk started waits for that.
 *   any other start screen --> closes, stops its editors, and runs the new
 *     cli.mjs in its place on the same terminal.
 *   saveResume or stopping the editors throws --> restartFailed(reason): the
 *     state says why, instead of an unhandled rejection ending the supervisor.
 *
 * One resume.json per machine: two supervisors on one copy (a terminal and the
 * desk) share it, and whichever boots first takes the editors.
 */

import { execFile, execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { fileURLToPath } from "node:url"

import { DESK_LABEL, readDeskPlist } from "./mac-desk.mjs"
import { SOURCE_STAMP, copyPayload } from "./payload.mjs"
import { writeFileAtomic } from "./state-dir.mjs"

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

/** Every hour, and once a few seconds after start. */
export const CHECK_INTERVAL_MS = 60 * 60 * 1000
export const RETRY_CHECK_DELAY_MS = 2 * 60 * 1000
const FIRST_CHECK_DELAY_MS = 3000
/** A resume or update-marker file older than this is from some other run, not the restart that wrote it. */
const RESUME_MAX_AGE_MS = 5 * 60 * 1000
const CHANGES_SHOWN = 8
const DOWNLOAD_TIMEOUT_MS = 60_000
const DOWNLOAD_MAX_RETRIES = 2
const DOWNLOAD_RETRY_BASE_MS = 400

/** The repo updates come from: `repository.url` in package.json, on its main branch. */
export function repoOf(root = ROOT) {
  let url = ""
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
    url = typeof manifest.repository === "string" ? manifest.repository : (manifest.repository?.url ?? "")
  } catch {
    // A copy without a readable package.json cannot name its repo.
  }
  const match = /github\.com[/:]([^/]+)\/([^/.]+?)(?:\.git)?\/?$/.exec(url)
  if (!match) return null
  const [, owner, name] = match
  return { owner, name, branch: "main", web: `https://github.com/${owner}/${name}` }
}

export function installKind(root = ROOT) {
  if (fs.existsSync(path.join(root, ".git"))) return "git"
  if (fs.existsSync(path.join(root, SOURCE_STAMP))) return "package"
  return "unknown"
}

function readStamp(root) {
  try {
    const stamp = JSON.parse(fs.readFileSync(path.join(root, SOURCE_STAMP), "utf8"))
    return /^[0-9a-f]{40}$/.test(stamp.commit ?? "") ? stamp : null
  } catch {
    return null
  }
}

function packageVersion(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version ?? null
  } catch {
    return null
  }
}

/**
 * The commit this copy runs, without the network: what the desk compares to
 * see that its files changed under it. Null when it cannot tell.
 */
export function currentCommit(root = ROOT) {
  const kind = installKind(root)
  if (kind === "package") return readStamp(root)?.commit ?? null
  if (kind !== "git") return null
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  } catch {
    return null
  }
}

/** The production command runner: never prompts, always answers. */
export function runCommand(cmd, args, { cwd, timeoutMs = 120_000, env } = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        // A clone over https that wants a password must fail, not wait on a prompt nobody sees.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
      },
      (error, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr || error?.message || "") })
      }
    )
  })
}

/** npm beside the node running this, else whatever PATH finds: launchd's PATH may not have it. */
function npmPath() {
  const beside = path.join(path.dirname(process.execPath), "npm")
  return fs.existsSync(beside) ? beside : "npm"
}

const shortCommit = (commit) => (commit ? commit.slice(0, 7) : null)
const firstLine = (message) => String(message ?? "").split("\n")[0].trim()

function buildCompareUrl(repo, from, to) {
  if (!repo || !from || !to || from === to) return null
  return `${repo.web}/compare/${shortCommit(from)}...${shortCommit(to)}`
}

function formatChange(repo, { commit, subject, date }) {
  const fullCommit = commit || null
  return {
    commit: shortCommit(fullCommit),
    fullCommit,
    subject,
    date: date || null,
    url: repo && fullCommit ? `${repo.web}/commit/${fullCommit}` : null,
  }
}

function sameLockfile(a, b) {
  try {
    const left = fs.readFileSync(a)
    const right = fs.readFileSync(b)
    return left.length === right.length && left.equals(right)
  } catch {
    return false
  }
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function fail(message, output = "") {
  const tail = output.trim().split("\n").slice(-3).join(" ").slice(0, 400)
  return new Error(tail ? `${message}: ${tail}` : message)
}

/* ------------------------------------------------------------------ git -- */

async function gitCheck({ root, repo, run }) {
  const git = async (args, timeoutMs) => {
    const result = await run("git", args, { cwd: root, timeoutMs })
    if (result.code !== 0) throw fail(`git ${args[0]} failed`, result.stderr || result.stdout)
    return result.stdout.trim()
  }
  const remote = "origin"
  const tracking = `refs/remotes/${remote}/${repo.branch}`
  const head = await git(["rev-parse", "HEAD"])
  const branch = (await run("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: root })).stdout.trim() || null
  await git(["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${repo.branch}:${tracking}`], 60_000)
  const latest = await git(["rev-parse", tracking])
  const [behind, ahead] = (await git(["rev-list", "--left-right", "--count", `${tracking}...HEAD`])).split(/\s+/).map(Number)
  const log = behind
    ? (await git(["log", `-n${CHANGES_SHOWN}`, "--format=%H%x1f%s%x1f%cI", `HEAD..${tracking}`]))
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [commit, subject, date] = line.split("\x1f")
          return { commit, subject, date }
        })
    : []
  const headDate = await git(["show", "-s", "--format=%cI", "HEAD"])
  const dirty = (await git(["status", "--porcelain", "--untracked-files=no"])) !== ""
  let blocked = null
  if (behind) {
    if (branch !== repo.branch) blocked = `This checkout is on ${branch ? `branch ${branch}` : "a detached commit"}, not ${repo.branch}. Update it with git.`
    else if (ahead) blocked = `This checkout has ${ahead} commit${ahead === 1 ? "" : "s"} that ${repo.branch} does not. Update it with git.`
    else if (dirty) blocked = "This checkout has uncommitted changes. Commit or stash them, then update."
  }
  const latestInfo = log[0] ?? { commit: latest, subject: null, date: null }
  return {
    state: behind === 0 ? "current" : blocked ? "blocked" : "available",
    current: { commit: head, short: shortCommit(head), date: headDate },
    latest: { commit: latest, short: shortCommit(latest), date: latestInfo.date, subject: latestInfo.subject },
    behind,
    changes: log.map((entry) => formatChange(repo, entry)),
    reason: blocked,
  }
}

async function gitApply({ root, repo, run, progress }) {
  const git = async (args) => {
    const result = await run("git", args, { cwd: root })
    if (result.code !== 0) throw fail(`git ${args[0]} failed`, result.stderr || result.stdout)
    return result.stdout.trim()
  }
  const before = await git(["rev-parse", "HEAD"])
  progress("Downloading the update", { index: 1, total: 4, percent: 25 })
  await git(["merge", "--ff-only", "--quiet", `refs/remotes/origin/${repo.branch}`])
  const changed = (await git(["diff", "--name-only", before, "HEAD"])).split("\n")
  const depsChanged = changed.includes("package.json") || changed.includes("package-lock.json")
  try {
    if (depsChanged) {
      progress("Installing dependencies", { index: 2, total: 4, percent: 60 })
      // `npm ci` runs the prepare script, which builds dist/.
      const ci = await run(npmPath(), ["ci", "--no-audit", "--no-fund"], { cwd: root, timeoutMs: 10 * 60_000 })
      if (ci.code !== 0) throw fail("npm ci failed", ci.stderr || ci.stdout)
    } else {
      progress("Building the editor", { index: 3, total: 4, percent: 85 })
      const built = await run(process.execPath, ["build.mjs"], { cwd: root, timeoutMs: 5 * 60_000 })
      if (built.code !== 0) throw fail("The build failed", built.stderr || built.stdout)
    }
  } catch (error) {
    // Back to the commit that worked. --keep refuses to touch a file with
    // local changes, and the check refused a checkout with any. A rollback
    // that fails says so: the copy is then NOT as it was, and the sentence is
    // the only place anyone learns it.
    const reset = await run("git", ["reset", "--keep", before], { cwd: root })
    if (reset.code !== 0) throw fail(`${error.message}. Going back to ${shortCommit(before)} failed too`, reset.stderr || reset.stdout)
    if (depsChanged) {
      // A failed `npm ci` can leave node_modules wiped; reinstall before rebuilding.
      const ci = await run(npmPath(), ["ci", "--no-audit", "--no-fund"], { cwd: root, timeoutMs: 10 * 60_000 })
      if (ci.code !== 0) throw fail(`${error.message}. Reinstalling dependencies for ${shortCommit(before)} failed too`, ci.stderr || ci.stdout)
    } else {
      const rebuilt = await run(process.execPath, ["build.mjs"], { cwd: root, timeoutMs: 5 * 60_000 })
      if (rebuilt.code !== 0) throw fail(`${error.message}. Rebuilding ${shortCommit(before)} failed too`, rebuilt.stderr || rebuilt.stdout)
    }
    throw error
  }
  return git(["rev-parse", "HEAD"])
}

/* -------------------------------------------------------------- package -- */

async function getJson(fetchImpl, url) {
  const response = await fetchImpl(url, { headers: { accept: "application/vnd.github+json", "user-agent": "dezzi-updater" } })
  if (!response.ok) {
    const error = new Error(`GitHub answered ${response.status} for ${url}`)
    error.status = response.status
    throw error
  }
  return response.json()
}

async function packageCheck({ root, repo, fetchImpl }) {
  const stamp = readStamp(root)
  const api = `https://api.github.com/repos/${repo.owner}/${repo.name}`
  const current = { commit: stamp?.commit ?? null, short: shortCommit(stamp?.commit), date: stamp?.date ?? null }
  if (stamp) {
    try {
      const compare = await getJson(fetchImpl, `${api}/compare/${stamp.commit}...${repo.branch}`)
      const commits = Array.isArray(compare.commits) ? compare.commits : []
      const tip = commits.at(-1)
      const behind = Number(compare.ahead_by) || 0
      // "behind" or "identical": main has nothing this copy lacks.
      if (behind === 0) return { state: "current", current, latest: { ...current, subject: null }, behind: 0, changes: [], reason: null }
      return {
        state: "available",
        current,
        latest: { commit: tip.sha, short: shortCommit(tip.sha), date: tip.commit?.committer?.date ?? null, subject: firstLine(tip.commit?.message) },
        behind,
        changes: commits
          .slice(-CHANGES_SHOWN)
          .reverse()
          .map((c) => formatChange(repo, { commit: c.sha, subject: firstLine(c.commit?.message), date: c.commit?.committer?.date ?? null })),
        reason: null,
      }
    } catch (error) {
      // A commit GitHub does not know (built from a local branch) is compared
      // by being different from main's tip, below. Anything else is an error.
      if (error.status !== 404) throw error
    }
  }
  const tip = await getJson(fetchImpl, `${api}/commits/${repo.branch}`)
  const same = tip.sha === stamp?.commit
  return {
    state: same ? "current" : "available",
    current,
    latest: { commit: tip.sha, short: shortCommit(tip.sha), date: tip.commit?.committer?.date ?? null, subject: firstLine(tip.commit?.message) },
    behind: same ? 0 : null,
    changes: same
      ? []
      : [formatChange(repo, { commit: tip.sha, subject: firstLine(tip.commit?.message), date: tip.commit?.committer?.date ?? null })],
    reason: null,
  }
}

/** The production `download`: a URL to a file, streamed with timeout and retries. */
export async function downloadFile(
  url,
  file,
  fetchImpl = fetch,
  {
    onProgress,
    timeoutMs = DOWNLOAD_TIMEOUT_MS,
    maxRetries = DOWNLOAD_MAX_RETRIES,
    retryBaseMs = DOWNLOAD_RETRY_BASE_MS,
  } = {}
) {
  let lastError
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController()
    let source = null
    let timer = null
    // Idle timeout: restarts on headers and every data chunk so slow steady
    // transfers finish while stalled connections still abort and retry.
    const armTimer = () => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        const timeoutError = new Error(`Download timed out after ${timeoutMs}ms idle for ${url}`)
        controller.abort(timeoutError)
        source?.destroy(timeoutError)
      }, timeoutMs)
      timer.unref?.()
    }
    armTimer()
    let retryable = true
    try {
      const response = await fetchImpl(url, {
        headers: { "user-agent": "dezzi-updater" },
        signal: controller.signal,
      })
      if (!response.ok || !response.body) {
        response.body?.cancel?.().catch(() => {})
        const error = new Error(`Download failed: ${response.status} for ${url}`)
        error.status = response.status
        retryable = !response.ok ? isRetryableStatus(response.status) : true
        throw error
      }
      armTimer()
      const rawLength = response.headers?.get?.("content-length")
      const parsedLength = rawLength ? Number(rawLength) : NaN
      const total = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : null
      let received = 0
      source = typeof response.body.getReader === "function" ? Readable.fromWeb(response.body) : Readable.from(response.body)
      source.on("data", (chunk) => {
        armTimer()
        received += chunk.length
        if (typeof onProgress === "function") onProgress({ received, total })
      })
      await pipeline(source, fs.createWriteStream(file))
      return
    } catch (error) {
      lastError = error
      try {
        fs.rmSync(file, { force: true })
      } catch {
        /* best effort */
      }
      if (!retryable || attempt >= maxRetries) throw error
      if (retryBaseMs > 0) await sleep(retryBaseMs * (attempt + 1))
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }
  throw lastError
}

async function packageApply({ root, repo, run, download, commit, date, progress }) {
  // Beside the install, so the final swap is two renames on one volume.
  const work = fs.mkdtempSync(path.join(path.dirname(root), ".dezzi-update-"))
  const staged = `${root}.updating`
  const previous = `${root}.previous`
  try {
    let downloadPercent = 10
    progress("Downloading the update", { index: 1, total: 4, percent: downloadPercent })
    const archive = path.join(work, "source.tar.gz")
    await download(`https://codeload.github.com/${repo.owner}/${repo.name}/tar.gz/${commit}`, archive, {
      onProgress: ({ received, total }) => {
        const nextPercent = total
          ? Math.min(45, Math.max(10, Math.round(10 + Math.min(1, received / total) * 35)))
          : 25
        if (nextPercent > downloadPercent) {
          downloadPercent = nextPercent
          progress("Downloading the update", { index: 1, total: 4, percent: downloadPercent })
        }
      },
    })
    if (downloadPercent < 45) {
      downloadPercent = 45
      progress("Downloading the update", { index: 1, total: 4, percent: 45 })
    }
    const source = path.join(work, "source")
    fs.mkdirSync(source)
    const untar = await run("tar", ["-xzf", archive, "-C", source], { cwd: work })
    if (untar.code !== 0) throw fail("Could not unpack the update", untar.stderr)
    const [top] = fs.readdirSync(source)
    if (!top) throw new Error("The update archive was empty")

    fs.rmSync(staged, { recursive: true, force: true })
    copyPayload(path.join(source, top), staged)
    // The uninstaller is written by the download's own package script, which
    // the payload does not carry; the copy installed with it stays.
    for (const keep of ["uninstall.command"]) {
      if (fs.existsSync(path.join(root, keep))) fs.copyFileSync(path.join(root, keep), path.join(staged, keep))
    }
    fs.writeFileSync(path.join(staged, SOURCE_STAMP), `${JSON.stringify({ commit, date }, null, 2)}\n`)

    progress("Installing dependencies", { index: 2, total: 4, percent: 60 })
    const rootModules = path.join(root, "node_modules")
    const stagedModules = path.join(staged, "node_modules")
    let reusedModules = false
    if (fs.existsSync(rootModules) && sameLockfile(path.join(staged, "package-lock.json"), path.join(root, "package-lock.json"))) {
      const cloned = await run("cp", ["-cR", rootModules, stagedModules], { cwd: staged, timeoutMs: 2 * 60_000 })
      if (cloned.code === 0) {
        reusedModules = true
      } else {
        fs.rmSync(stagedModules, { recursive: true, force: true })
      }
    }
    if (!reusedModules) {
      // The prepare script builds dist/ as part of the install.
      const ci = await run(npmPath(), ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: staged, timeoutMs: 10 * 60_000 })
      if (ci.code !== 0) throw fail("npm ci failed", ci.stderr || ci.stdout)
    }
    progress("Building the editor", { index: 3, total: 4, percent: 85 })
    if (reusedModules || !fs.existsSync(path.join(staged, "dist", "dezzi.js"))) {
      const built = await run(process.execPath, ["build.mjs"], { cwd: staged, timeoutMs: 5 * 60_000 })
      if (built.code !== 0) throw fail("The build failed", built.stderr || built.stdout)
    }
    if (!fs.existsSync(path.join(staged, "dist", "dezzi.js"))) {
      throw new Error("The build did not produce dist/dezzi.js")
    }
    progress("Verifying the update", { index: 4, total: 4, percent: 95 })
    const verified = await run(process.execPath, ["cli.mjs", "--verify"], { cwd: staged })
    if (verified.code !== 0) throw fail("The new version failed its own check", verified.stderr || verified.stdout)

    fs.rmSync(previous, { recursive: true, force: true })
    fs.renameSync(root, previous)
    try {
      fs.renameSync(staged, root)
    } catch (error) {
      fs.renameSync(previous, root)
      throw error
    }
    fs.rmSync(previous, { recursive: true, force: true })
    return commit
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
    fs.rmSync(staged, { recursive: true, force: true })
  }
}

/* -------------------------------------------------------------- updater -- */

/**
 * One owner for this copy's update state. The start screen serves it, the
 * desk relays it, and `dezzi --update` drives it from a terminal. The
 * machine is in the header of this file.
 *
 * `status()` is always safe to call and never touches the network. Its
 * `state` is one of: "idle" (not checked yet), "checking", "current",
 * "available", "blocked" (behind, but this copy cannot update itself; `reason`
 * says why), "unsupported" (no way to tell, `reason` says why), "updating"
 * (`step` says which), "updated" (the files are new; a restart runs them), or
 * "error" (`error` says what failed, `failed` whether the check or the update;
 * the last check is kept).
 */
export function createUpdater({
  root = ROOT,
  run = runCommand,
  fetch: fetchImpl = globalThis.fetch,
  download,
  log = () => {},
  intervalMs = CHECK_INTERVAL_MS,
  retryDelayMs = RETRY_CHECK_DELAY_MS,
  firstCheckDelayMs = FIRST_CHECK_DELAY_MS,
  markerFile = updateMarkerFile(),
  downloadRetryMs = DOWNLOAD_RETRY_BASE_MS,
  downloadTimeoutMs = DOWNLOAD_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const downloadImpl =
    download ??
    ((url, file, opts) =>
      downloadFile(url, file, fetchImpl, {
        retryBaseMs: downloadRetryMs,
        timeoutMs: downloadTimeoutMs,
        ...opts,
      }))
  const repo = repoOf(root)
  const kind = installKind(root)
  // The commit this process loaded, which an update on disk does not change.
  const running = currentCommit(root)
  // Post-restart verification: claim any fresh marker left by the update that
  // triggered this boot so the UI can confirm the new commit or flag a miss.
  let justUpdated = null
  let notApplied = null
  const bootMarker = takeUpdateMarker({ file: markerFile, now })
  if (bootMarker && running) {
    if (running === bootMarker.to) {
      justUpdated = {
        from: shortCommit(bootMarker.from),
        to: shortCommit(bootMarker.to),
        subject: bootMarker.subject ?? null,
        compareUrl: bootMarker.compareUrl ?? null,
      }
    } else {
      notApplied = {
        expected: shortCommit(bootMarker.to),
        running: shortCommit(running),
      }
    }
  }
  /*
   * Single discriminated state union:
   *   { kind: "idle", check: null }
   *   { kind: "checking", check, promise }
   *   { kind: "current" | "available" | "blocked" | "unsupported", check }
   *   { kind: "updating", check, step, progress, promise }
   *   { kind: "updated", check, to }
   *   { kind: "error", check, during: "check" | "update", error, installed: string | null }
   */
  let state = { kind: "idle", check: null }
  let checkedAt = null
  // Bumped by every check and every apply, so a check that answers after an
  // apply began is dropped rather than written over "updating".
  let generation = 0
  let timer = null
  let scheduleId = 0

  const installedCommit = () => (state.kind === "updated" ? state.to : state.kind === "error" ? state.installed ?? null : null)
  const makeProgress = (step, { index = 1, total = 4, percent = 5 } = {}) => ({ step, index, total, percent })

  function writeMarker(check, to) {
    if (!markerFile) return
    const compareUrl =
      buildCompareUrl(repo, running, to) ?? buildCompareUrl(repo, check?.current?.commit, check?.latest?.commit)
    try {
      writeFileAtomic(
        markerFile,
        JSON.stringify({
          from: running,
          to,
          subject: check?.latest?.subject ?? null,
          compareUrl,
          savedAt: now(),
        }),
        { mode: 0o600 }
      )
    } catch {
      /* best effort: the new files are already on disk */
    }
  }

  const listeners = new Set()
  function set(next) {
    state = next
    for (const listener of listeners) listener(status())
  }

  function status() {
    const check = state.check
    return {
      state: state.kind,
      kind,
      version: packageVersion(root),
      running,
      repo: repo?.web ?? null,
      current: check?.current ?? null,
      latest: check?.latest ?? null,
      behind: check?.behind ?? null,
      changes: check?.changes ?? [],
      compareUrl: buildCompareUrl(repo, check?.current?.commit, check?.latest?.commit),
      reason: check?.reason ?? null,
      step: state.kind === "updating" ? state.step : null,
      progress:
        state.kind === "updating"
          ? state.progress
          : state.kind === "updated"
            ? { step: "Restarting", index: 4, total: 4, percent: 100 }
            : null,
      error: state.kind === "error" ? state.error : null,
      // Which of the two failed, for a page that shows a failed update but not
      // a failed check: a laptop offline is not news.
      failed: state.kind === "error" ? state.during : null,
      checkedAt,
      updatedTo: shortCommit(installedCommit()),
      justUpdated,
      notApplied,
    }
  }

  async function runCheck() {
    if (!repo) return { state: "unsupported", reason: "package.json names no GitHub repo to update from." }
    if (kind === "git") return gitCheck({ root, repo, run })
    if (kind === "package") return packageCheck({ root, repo, fetchImpl })
    return { state: "unsupported", reason: "This copy is neither a git clone nor the Mac download, so it cannot update itself." }
  }

  function checkNow() {
    // An update in progress or done owns the state until the restart.
    if (state.kind === "updating" || state.kind === "updated" || installedCommit()) return Promise.resolve(status())
    if (state.kind === "checking") return state.promise
    const token = ++generation
    const priorCheck = state.check
    let resolvePromise
    const promise = new Promise((resolve) => (resolvePromise = resolve))
    set({ kind: "checking", check: priorCheck, promise })
    ;(async () => {
      try {
        const check = await runCheck()
        if (token !== generation) return status()
        checkedAt = new Date(now()).toISOString()
        set({ kind: check.state, check })
        if (check.state === "available") log(`[dezzi] an update is available: ${check.behind ?? "new"} change${check.behind === 1 ? "" : "s"} on ${repo.branch}`)
      } catch (failure) {
        if (token === generation) set({ kind: "error", check: priorCheck, during: "check", error: `Could not check for updates. ${failure.message}`, installed: null })
      }
      return status()
    })().then(resolvePromise)
    return promise
  }

  function apply() {
    if (state.kind === "updating") return state.promise
    if (state.kind === "updated") return Promise.resolve(status())
    // The files are already new and only the restart failed: try it again.
    const installed = installedCommit()
    if (installed) {
      writeMarker(state.check, installed)
      set({ kind: "updated", check: state.check, to: installed })
      return Promise.resolve(status())
    }
    const inFlightCheck = state.kind === "checking" ? state.promise : null
    const priorCheck = state.check
    ++generation
    notApplied = null
    justUpdated = null
    let resolvePromise
    const promise = new Promise((resolve) => (resolvePromise = resolve))
    set({
      kind: "updating",
      check: priorCheck,
      step: "Starting the update",
      progress: makeProgress("Starting the update", { index: 1, total: 4, percent: 5 }),
      promise,
    })
    log("[dezzi] update: starting the update…")
    ;(async () => {
      try {
        // Let a check in flight finish first: two fetches into one clone race
        // for its refs. Its answer is dropped (the generation moved on).
        await inFlightCheck
        const check = await runCheck()
        checkedAt = new Date(now()).toISOString()
        if (check.state === "current") {
          set({ kind: "current", check })
          return status()
        }
        if (check.state !== "available") throw new Error(check.reason ?? "No update is available.")
        let lastLoggedStep = "Starting the update"
        const progress = (step, meta = {}) => {
          const nextProgress = makeProgress(step, meta)
          if (
            state.kind === "updating" &&
            state.step === step &&
            state.progress?.percent === nextProgress.percent &&
            state.progress?.index === nextProgress.index
          ) {
            return
          }
          set({ kind: "updating", check, step, progress: nextProgress, promise })
          if (step !== lastLoggedStep) {
            lastLoggedStep = step
            log(`[dezzi] update: ${step.toLowerCase()}…`)
          }
        }
        const to =
          kind === "git"
            ? await gitApply({ root, repo, run, progress })
            : await packageApply({ root, repo, run, download: downloadImpl, commit: check.latest.commit, date: check.latest.date, progress })
        writeMarker(check, to)
        // Transition out of "updating" before notifying listeners so a synchronous
        // restartFailed() + apply() retry inside onChange is never swallowed.
        set({ kind: "updated", check, to })
        log(`[dezzi] updated to ${shortCommit(to)}; restart to run it`)
      } catch (failure) {
        const error = `The update did not finish. ${failure.message}`
        set({ kind: "error", check: state.check, during: "update", error, installed: installedCommit() })
        log(`[dezzi] ${error}`)
      }
      return status()
    })().then(resolvePromise)
    return promise
  }

  return {
    status,
    check: checkNow,
    apply,
    /**
     * The restart after "updated" did not happen (`reason` says why). The
     * state leaves "updated" for an error that says so, rather than reading
     * "Restarting" forever; `apply()` then tries the restart again.
     */
    restartFailed(reason) {
      if (state.kind !== "updated") return
      const error = `Dezzi updated, but could not restart. ${reason}`
      set({ kind: "error", check: state.check, during: "update", error, installed: state.to })
      log(`[dezzi] ${error}`)
    },
    /** Called with the status on every transition. Returns the unsubscribe. */
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Checks a few seconds from now, then on the interval (retrying once on check failure). */
    start() {
      clearTimeout(timer)
      const mySchedule = ++scheduleId
      const schedule = (delayMs, isRetry) => {
        if (mySchedule !== scheduleId) return
        clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          void runScheduledCheck(isRetry)
        }, delayMs)
        timer.unref?.()
      }
      const runScheduledCheck = async (isRetry) => {
        const result = await checkNow()
        if (mySchedule !== scheduleId) return
        if (!isRetry && result.state === "error" && result.failed === "check") {
          schedule(retryDelayMs, true)
        } else {
          schedule(intervalMs, false)
        }
      }
      schedule(firstCheckDelayMs, false)
    },
    stop() {
      ++scheduleId
      clearTimeout(timer)
      timer = null
    },
  }
}

/* -------------------------------------------------------------- restart -- */

/**
 * Whether the Mac app's desk runs from this copy. Its LaunchAgent names the
 * folder it runs in (desktop/mac/launch-agent.mjs), and an update to that
 * folder is an update to the app.
 */
export function deskRunsFrom(root = ROOT, where = {}) {
  const dir = readDeskPlist(where)?.workingDirectory
  if (!dir) return false
  try {
    return fs.realpathSync(dir) === fs.realpathSync(root)
  } catch {
    return false
  }
}

/**
 * Restarts the desk through launchd, which stops it (and the start screen it
 * runs) and starts it again from the files now on disk. launchctl runs in a
 * process group of its own: launchd stops the desk's whole group, and the
 * start screen asking for this is in it.
 */
export function restartDesk({ spawnImpl = spawn } = {}) {
  const child = spawnImpl("/bin/launchctl", ["kickstart", "-k", `gui/${process.getuid()}/${DESK_LABEL}`], {
    detached: true,
    stdio: "ignore",
  })
  child.unref?.()
}

/** Where the editors to bring back are written; the Mac installer saves there too (desktop/mac/agent.mjs). */
export function resumeFile(home = os.homedir()) {
  return path.join(home, ".local", "state", "dezzi", "resume.json")
}

/** Where the just-finished update records its target commit for post-restart verification. */
export function updateMarkerFile(home = os.homedir()) {
  return path.join(home, ".local", "state", "dezzi", "last-update.json")
}

/** Reads and removes the update marker atomically (rename-then-read). Null when absent or stale. */
function takeUpdateMarker({ file, now = Date.now, maxAgeMs = RESUME_MAX_AGE_MS } = {}) {
  if (!file) return null
  const claimed = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.take`
  try {
    fs.renameSync(file, claimed)
  } catch {
    return null
  }
  let saved
  try {
    saved = JSON.parse(fs.readFileSync(claimed, "utf8"))
  } catch {
    return null
  } finally {
    try {
      fs.rmSync(claimed, { force: true })
    } catch {
      /* best effort */
    }
  }
  if (!saved || typeof saved !== "object") return null
  if (!Number.isFinite(Number(saved.savedAt)) || now() - Number(saved.savedAt) > maxAgeMs) return null
  if (typeof saved.to !== "string" || !saved.to) return null
  return saved
}

/** The editors to start again once the restart is up: `[{ url, projectRoot, devScript }]`. */
export function saveResume(editors, { file = resumeFile(), now = Date.now } = {}) {
  writeFileAtomic(file, JSON.stringify({ savedAt: now(), editors }), { mode: 0o600 })
}

/** Reads and removes the resume list atomically (rename-then-read). Empty when there is none, or it is stale. */
export function takeResume({ file = resumeFile(), now = Date.now, maxAgeMs = RESUME_MAX_AGE_MS } = {}) {
  const claimed = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.take`
  try {
    fs.renameSync(file, claimed)
  } catch {
    return []
  }
  let saved
  try {
    saved = JSON.parse(fs.readFileSync(claimed, "utf8"))
  } catch {
    return []
  } finally {
    try {
      fs.rmSync(claimed, { force: true })
    } catch {
      /* best effort */
    }
  }
  if (!saved || now() - Number(saved.savedAt) > maxAgeMs || !Array.isArray(saved.editors)) return []
  return saved.editors.filter((entry) => entry && typeof entry.url === "string" && typeof entry.projectRoot === "string")
}
