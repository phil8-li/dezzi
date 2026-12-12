/**
 * Which coding agents this machine can embed over the Agent Client Protocol,
 * and the exact command that starts each one in ACP mode.
 *
 * The command always comes from this table. A caller names an agent by `id`;
 * no caller's string is ever run, so a request that reaches the app cannot
 * choose what program it starts. Detection resolves each command on the
 * given `PATH` without running it: running `--version` on seven binaries to
 * draw a picker would cost seconds and could print a sign-in prompt.
 *
 *   id         name          command            args      notes
 *   ---------  ------------  -----------------  --------  ----------------------------------
 *   cloudcode  CloudCode     cloudcode          acp       also serves an OpenCode-compatible
 *                                                           local HTTP server (localServer)
 *   jetski     JetSki        jetski             acp       stdio is its default transport
 *   agy        Antigravity   agy                acp
 *   gemini     Gemini CLI    gemini             --acp
 *   cursor     Cursor        agent              acp       Cursor's CLI is named `agent`
 *   claude     Claude Code   claude-agent-acp   (none)    the ACP adapter, only when installed;
 *                                                           own CLI `claude`, adapter package
 *                                                           @agentclientprotocol/claude-agent-acp
 *   codex      Codex         codex-acp          (none)    the ACP adapter, only when installed;
 *                                                           own CLI `codex`, adapter package
 *                                                           @agentclientprotocol/codex-acp
 *
 * Adapters are used only when their binary is already on `PATH`; this module
 * never reaches for `npx`, which would download and run code at click time,
 * and installs nothing. An adapter row also names the person's own CLI
 * (`cli`) and the npm package that holds the adapter (`package`), so a UI can
 * say "needs its adapter" when the CLI is found and the adapter is not.
 * `localServer: "opencode"` marks an agent whose app may already run an
 * OpenCode-compatible HTTP server on this machine (http-client.mjs), the
 * fallback the run registry may use when its CLI cannot start.
 *
 * `detectAgents({ env, extraDirs, identity })` answers one row per agent:
 *
 *   { id, name, command, args, installed, path, adapter }
 *     path:    absolute, or null when not installed
 *     adapter: null, or { cli, package, cliFound } for an adapter row; `cliFound`
 *              is resolved the same way as the command, never by running it
 *
 * An empty or relative `PATH` entry is skipped: it would resolve against the
 * process's working directory, which is how a project could plant its own
 * `cloudcode` and have it run. So is an entry with a `node_modules` segment:
 * `npx` and `npm exec` put `<project>/node_modules/.bin` first on `PATH` as
 * an absolute path, and a package there named `cloudcode` or `agent`
 * (Cursor's command) would run as the agent. A global install's bin folder
 * (`/usr/local/bin`, `~/.volta/bin`) names no `node_modules`, even where its
 * links point into one. `extraDirs` is for a caller whose `PATH` is short (a
 * LaunchAgent gets `/usr/bin:/bin:/usr/sbin:/sbin`) and that knows where
 * installers put these binaries; it is searched after `PATH`.
 *
 * `isSearchableDir` is that rule, and its only owner: `agentEnv` (env.mjs)
 * drops the same entries from the `PATH` an agent is started with.
 *
 * ## Identity (optional)
 *
 * A file with a CLI's name is not always the CLI: another tool can share the
 * name `codex`, and an old wrapper can share the name `jetski`. Detection
 * never runs a program, so this check is opt-in:
 *
 *   - `detectAgents({ identity })` takes a sync hook `(file, row, role) →
 *     boolean`, `role` "command" or "cli". `false` marks the file as the
 *     wrong program: the row reads not installed (`wrongBinary: "command"`)
 *     or the adapter's CLI reads not found.
 *   - `checkAgentIdentity(row, { signs, read })` runs `<file> --help` (no
 *     shell, SIGKILL after `timeoutMs`) and matches it against `signs`
 *     (IDENTITY_SIGNS by default): any one `helpSigns` passes, any one
 *     `notHelp` refuses. A program the system kills as it starts answers
 *     `blocked-by-os`. Cache its answers and feed them to the sync hook.
 */

import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export const KNOWN_AGENTS = Object.freeze(
  [
    { id: "cloudcode", name: "CloudCode", command: "cloudcode", args: ["acp"], localServer: "opencode" },
    { id: "jetski", name: "JetSki", command: "jetski", args: ["acp"] },
    { id: "agy", name: "Antigravity", command: "agy", args: ["acp"] },
    { id: "gemini", name: "Gemini CLI", command: "gemini", args: ["--acp"] },
    { id: "cursor", name: "Cursor", command: "agent", args: ["acp"] },
    { id: "claude", name: "Claude Code", command: "claude-agent-acp", args: [], cli: "claude", package: "@agentclientprotocol/claude-agent-acp" },
    { id: "codex", name: "Codex", command: "codex-acp", args: [], cli: "codex", package: "@agentclientprotocol/codex-acp" },
  ].map((agent) => Object.freeze({ ...agent, args: Object.freeze([...agent.args]) }))
)

function isExecutableFile(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return false
    fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Whether a `PATH` entry may be searched: absolute, and no `node_modules` segment. */
export function isSearchableDir(dir) {
  return typeof dir === "string" && dir.length > 0 && path.isAbsolute(dir) && !dir.split(/[\\/]/).includes("node_modules")
}

/** The absolute path `command` resolves to on `env.PATH` (then `extraDirs`), or null. */
export function resolveOnPath(command, { env = process.env, extraDirs = [] } = {}) {
  if (typeof command !== "string" || !command || command.includes("/") || command.includes("\\")) return null
  const pathValue = env.PATH ?? env.Path ?? ""
  const dirs = [...String(pathValue).split(path.delimiter), ...extraDirs]
  const extensions =
    process.platform === "win32" ? String(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""]
  for (const dir of dirs) {
    if (!isSearchableDir(dir)) continue
    for (const extension of extensions) {
      const candidate = path.join(dir, command + extension)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

/** Asks the identity hook; a hook that throws or answers anything but `false` accepts the file. */
function accepted(identity, file, row, role) {
  if (typeof identity !== "function" || !file) return true
  try {
    return identity(file, row, role) !== false
  } catch {
    return true
  }
}

/** One row per known agent, installed or not, in table order. */
export function detectAgents({ env = process.env, extraDirs = [], identity = null } = {}) {
  return KNOWN_AGENTS.map((agent) => {
    let found = resolveOnPath(agent.command, { env, extraDirs })
    let wrongBinary = null
    if (found && !accepted(identity, found, agent, "command")) {
      found = null
      wrongBinary = "command"
    }
    let adapter = null
    if (agent.cli) {
      const cliPath = resolveOnPath(agent.cli, { env, extraDirs })
      adapter = { cli: agent.cli, package: agent.package, cliFound: Boolean(cliPath) && accepted(identity, cliPath, agent, "cli") }
    }
    const row = { id: agent.id, name: agent.name, command: agent.command, args: [...agent.args], installed: Boolean(found), path: found, adapter }
    if (wrongBinary) row.wrongBinary = wrongBinary
    return row
  })
}

/** The row for `id`, or null when the table has no such agent. */
export function findAgent(id, options = {}) {
  if (!KNOWN_AGENTS.some((agent) => agent.id === id)) return null
  return detectAgents(options).find((agent) => agent.id === id) ?? null
}

/** The `localServer` kind of a catalog agent, or null. */
export function localServerOf(id) {
  return KNOWN_AGENTS.find((agent) => agent.id === id)?.localServer ?? null
}

// ── Identity ───────────────────────────────────────────────────────────────

/**
 * Words each CLI's `--help` holds. Lenient on purpose: any one sign passes, so
 * a release that moves its words still passes; only a program with none of
 * them, or with a `notHelp` sign, is refused. Keyed by the file's own name
 * (the command or the adapter's CLI).
 */
export const IDENTITY_SIGNS = Object.freeze({
  cloudcode: Object.freeze({ helpSigns: Object.freeze([/\bcloudcode\s+(run|acp|serve)\b/i, /^\s*(cloudcode\s+)?(run|acp)\s+/m]) }),
  jetski: Object.freeze({ helpSigns: Object.freeze([/--output-format\b/, /--print\b/, /\bacp\b/]) }),
  gemini: Object.freeze({ helpSigns: Object.freeze([/\bGemini CLI\b/i, /--allowed-mcp-server-names\b/, /--include-directories\b/, /--approval-mode\b/, /--acp\b/]) }),
  claude: Object.freeze({ helpSigns: Object.freeze([/\bClaude Code\b/i, /--mcp-config\b/, /--allowed-?tools\b/i, /--permission-mode\b/]) }),
  codex: Object.freeze({
    helpSigns: Object.freeze([/^\s*exec\b/m, /\bcodex\s+exec\b/i, /\bOpenAI\b/i]),
    // Another tool also installs a `codex` that prints record files; its help is never Codex's.
    notHelp: Object.freeze([/--records=/i, /\brecordio\b/i, /\bcodex-full\b/i]),
  }),
})

/** True when `help` holds one of `signs.helpSigns` and none of `signs.notHelp`. No signs: true. */
export function helpMatches(help, signs) {
  if (!signs || !Array.isArray(signs.helpSigns) || signs.helpSigns.length === 0) return true
  const text = String(help ?? "")
  if (Array.isArray(signs.notHelp) && signs.notHelp.some((re) => re.test(text))) return false
  return signs.helpSigns.some((re) => re.test(text))
}

/** True for an exit that means the system killed the program as it ran (SIGKILL, a wrapper's 137, "Killed: 9"). */
export function isBlockedExit({ code = null, signal = null } = {}, stderr = "") {
  return signal === "SIGKILL" || code === 137 || /\bKilled: 9\b/.test(String(stderr ?? ""))
}

/**
 * `<file> --help`, no shell, SIGKILL after `timeoutMs`. Answers `{ ok: true,
 * text }` (stdout and stderr; a failing exit code still has words), or
 * `{ ok: false, reason: "timeout" | "blocked-by-os" | "missing-binary" |
 * "spawn-failed", message }`. Never throws.
 */
export function readHelp(file, { env = process.env, timeoutMs = 5_000 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(file, ["--help"], { timeout: timeoutMs, killSignal: "SIGKILL", env, windowsHide: true, encoding: "utf8", maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        const text = `${stdout ?? ""}\n${stderr ?? ""}`
        if (!error) return resolve({ ok: true, text })
        if (error.code === "ENOENT" || error.code === "EACCES") return resolve({ ok: false, reason: "missing-binary", message: `${file} is not installed or not executable.` })
        if (error.killed && error.signal === "SIGKILL") return resolve({ ok: false, reason: "timeout", message: `${file} did not answer --help within ${Math.round(timeoutMs / 1000)} s.` })
        if (error.code === "EPERM" || isBlockedExit({ code: typeof error.code === "number" ? error.code : null, signal: error.signal ?? null }, stderr)) {
          return resolve({ ok: false, reason: "blocked-by-os", message: `The system stopped ${file} as it started.` })
        }
        if (typeof error.code === "number") return resolve({ ok: true, text })
        resolve({ ok: false, reason: "spawn-failed", message: `Could not run ${file}: ${error.message}` })
      }).stdin?.end()
    } catch (error) {
      resolve({ ok: false, reason: "spawn-failed", message: `Could not run ${file}: ${error.message}` })
    }
  })
}

/**
 * Whether a detected row's files are the programs they are named for: its
 * command (when installed) and its adapter's CLI (when found), each by its
 * `--help` against `signs[<file name>]`. A file with no signs passes.
 * Answers `{ ok: true }` or `{ ok: false, reason: "wrong-binary" |
 * "blocked-by-os", role, file, message }`. Never throws.
 */
export async function checkAgentIdentity(row, { env = process.env, extraDirs = [], signs = IDENTITY_SIGNS, read = readHelp, timeoutMs = 5_000 } = {}) {
  const files = []
  if (row?.installed && row.path) files.push({ role: "command", file: row.path, name: row.command })
  if (row?.adapter?.cliFound) {
    const cliPath = resolveOnPath(row.adapter.cli, { env, extraDirs })
    if (cliPath) files.push({ role: "cli", file: cliPath, name: row.adapter.cli })
  }
  for (const { role, file, name } of files) {
    const wanted = signs?.[name]
    if (!wanted) continue
    let help
    try {
      help = await read(file, { env, timeoutMs })
    } catch {
      continue
    }
    if (help?.reason === "blocked-by-os") return { ok: false, reason: "blocked-by-os", role, file, message: help.message }
    if (!help?.ok) continue
    if (!helpMatches(help.text, wanted)) return { ok: false, reason: "wrong-binary", role, file, message: `This is not the ${row.name ?? name} program (${file}).` }
  }
  return { ok: true }
}
