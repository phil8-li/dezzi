#!/usr/bin/env node
/**
 * Fails when the Agentic Video Editor's copy of runtime/local-agents/
 * differs from this repository's by a byte.
 *
 *   node tools/check-local-agents-sync.mjs           # check (npm run verify)
 *   node tools/check-local-agents-sync.mjs --sync    # copy into AVE (npm run sync:ave)
 *
 * runtime/local-agents/ is canonical: the Agentic Video Editor (AVE) embeds
 * it as packages/local-agents/src/upstream/, a verbatim copy that AVE's own
 * tools/sync-local-agents.mjs writes, with a SHA-256 per file in
 * packages/local-agents/upstream.json. A change made here and not synced
 * leaves AVE on the old runtime without a word, so verify compares the two.
 *
 * The AVE checkout is DEZZI_AVE_ROOT, else
 * ../../explainer-videos/agentic-video-editor from this repository's main
 * checkout (a linked worktree resolves its main checkout through git's
 * common folder first, so a check run from .worktrees/<name> finds the same
 * AVE). A checkout that is not on disk, or that predates
 * packages/local-agents/, is skipped: a public clone has no AVE beside it. A
 * DEZZI_AVE_ROOT that names no folder fails, so a mistyped path never passes
 * as "skipped", and so does an AVE that declares @ave/local-agents without
 * its copy.
 *
 * `--sync` runs AVE's script with AVE_DEZZI_ROOT set to this repository, so
 * there is one copy routine, in AVE.
 */

import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

/** The runtime's files: its modules and their declarations (index.d.mts types index.mjs). */
export const SYNCED = /\.(?:mjs|d\.ts|d\.mts)$/

export const RUNTIME_DIR = path.join("runtime", "local-agents")
export const COPY_DIR = path.join("packages", "local-agents", "src", "upstream")
export const SIBLING_AVE = path.join("..", "..", "explainer-videos", "agentic-video-editor")

/**
 * The main checkout of the repository at `root`: `root` itself, or for a
 * linked worktree (.worktrees/<name>) the folder that holds the shared .git.
 * Not a git checkout, or no git: `root`.
 */
export function mainCheckoutOf(root) {
  try {
    const common = execFileSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim()
    if (common && path.basename(common) === ".git") return path.dirname(common)
  } catch {
    // No git, or not a checkout: the folder itself.
  }
  return root
}

/** Where AVE is: DEZZI_AVE_ROOT, else the sibling layout beside this repository's main checkout. */
export function aveRootOf(root, env = process.env) {
  return env.DEZZI_AVE_ROOT ? path.resolve(env.DEZZI_AVE_ROOT) : path.resolve(mainCheckoutOf(root), SIBLING_AVE)
}

/** True when the AVE checkout names @ave/local-agents: its own package, or an app that depends on it. */
export function declaresLocalAgents(ave) {
  const read = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"))
    } catch {
      return null
    }
  }
  if (read(path.join(ave, "packages", "local-agents", "package.json"))?.name === "@ave/local-agents") return true
  const apps = path.join(ave, "apps")
  let names = []
  try {
    names = fs.readdirSync(apps)
  } catch {
    return false
  }
  return names.some((name) => {
    const pkg = read(path.join(apps, name, "package.json"))
    return Boolean(pkg && ["dependencies", "devDependencies", "peerDependencies"].some((field) => pkg[field] && "@ave/local-agents" in pkg[field]))
  })
}

/** The regular files of `dir` that `keep` accepts, sorted; none when the folder is missing. */
function filesOf(dir, keep = () => true) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((name) => keep(name) && fs.statSync(path.join(dir, name)).isFile())
    .sort()
}

/**
 * How `copyDir` differs from the runtime files of `sourceDir`: files the copy
 * lacks, files only the copy has, and files whose bytes differ.
 */
export function compareLocalAgents(sourceDir, copyDir) {
  const source = filesOf(sourceDir, (name) => SYNCED.test(name))
  const copy = filesOf(copyDir)
  const missing = source.filter((name) => !copy.includes(name))
  const extra = copy.filter((name) => !source.includes(name))
  const changed = source.filter((name) => copy.includes(name) && !fs.readFileSync(path.join(sourceDir, name)).equals(fs.readFileSync(path.join(copyDir, name))))
  return { files: source.length, missing, extra, changed, clean: !missing.length && !extra.length && !changed.length }
}

/**
 * The verdict for one repository root: { status: "pass" | "skip" | "fail",
 * lines }. `lines[0]` is the summary; the rest name each drifted file and
 * the fix.
 */
export function checkLocalAgentsSync(root, env = process.env) {
  const ave = aveRootOf(root, env)
  const source = path.join(root, RUNTIME_DIR)
  const copy = path.join(ave, COPY_DIR)
  if (env.DEZZI_AVE_ROOT && !fs.existsSync(ave)) {
    return { status: "fail", lines: [`FAIL local-agents sync — DEZZI_AVE_ROOT names no folder: ${ave}`, "Point DEZZI_AVE_ROOT at the Agentic Video Editor checkout, or unset it."] }
  }
  if (!fs.existsSync(ave)) return { status: "skip", lines: [`SKIPPED local-agents sync — no Agentic Video Editor checkout at ${ave} (set DEZZI_AVE_ROOT to check one)`] }
  if (!fs.existsSync(copy)) {
    if (declaresLocalAgents(ave)) {
      return {
        status: "fail",
        lines: [`FAIL local-agents sync — ${ave} declares @ave/local-agents but has no ${COPY_DIR}`, `Run \`DEZZI_AVE_ROOT=${ave} npm run sync:ave\` here, then commit packages/local-agents in AVE.`],
      }
    }
    return { status: "skip", lines: [`SKIPPED local-agents sync — ${ave} has no ${COPY_DIR} yet`] }
  }
  const result = compareLocalAgents(source, copy)
  if (result.clean) return { status: "pass", lines: [`PASS local-agents sync — ${copy} matches ${RUNTIME_DIR} (${result.files} files, byte for byte)`] }
  return {
    status: "fail",
    lines: [
      `FAIL local-agents sync — ${copy} differs from ${RUNTIME_DIR}:`,
      ...result.changed.map((name) => `  differs      ${name}`),
      ...result.missing.map((name) => `  missing      ${name} (not copied to AVE)`),
      ...result.extra.map((name) => `  only in AVE  ${name}`),
      `Run \`DEZZI_AVE_ROOT=${ave} npm run sync:ave\` here (or \`AVE_DEZZI_ROOT=${root} pnpm sync:local-agents\` in AVE), then commit packages/local-agents in AVE.`,
      `Never edit ${COPY_DIR} by hand: change ${RUNTIME_DIR} here and sync.`,
    ],
  }
}

function sync(root) {
  const ave = aveRootOf(root)
  const script = path.join(ave, "tools", "sync-local-agents.mjs")
  if (!fs.existsSync(script)) {
    console.error(`No ${script}. Set DEZZI_AVE_ROOT to an Agentic Video Editor checkout that has packages/local-agents.`)
    return 1
  }
  const run = spawnSync(process.execPath, [script], { stdio: "inherit", env: { ...process.env, AVE_DEZZI_ROOT: root } })
  return run.status ?? 1
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
  if (process.argv.includes("--sync")) process.exit(sync(root))
  const { status, lines } = checkLocalAgentsSync(root)
  for (const line of lines) (status === "fail" ? console.error : console.log)(line)
  process.exit(status === "fail" ? 1 : 0)
}
