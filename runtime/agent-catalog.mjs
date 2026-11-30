/**
 * Which coding agents this machine can embed over the Agent Client Protocol,
 * and the exact command that starts each one in ACP mode.
 *
 * The command always comes from this table. A caller names an agent by `id`;
 * no caller's string is ever run, so a request that reaches the hub cannot
 * choose what program DesignLayer starts. Detection resolves each command on
 * the given `PATH` without running it: running `--version` on six binaries to
 * draw a picker would cost seconds and could print a sign-in prompt.
 *
 *   id         name          command            args      notes
 *   ---------  ------------  -----------------  --------  ----------------------------------
 *   cloudcode  CloudCode     cloudcode          acp
 *   jetski     JetSki        jetski             acp       stdio is its default transport
 *   agy        Antigravity   agy                acp
 *   gemini     Gemini CLI    gemini             --acp
 *   cursor     Cursor        agent              acp       Cursor's CLI is named `agent`
 *   claude     Claude Code   claude-agent-acp   (none)    the ACP adapter, only when installed
 *   codex      Codex         codex-acp          (none)    the ACP adapter, only when installed
 *
 * Adapters are used only when their binary is already on `PATH`; this module
 * never reaches for `npx`, which would download and run code at click time.
 *
 * `detectAgents({ env, extraDirs })` answers one row per agent:
 *
 *   { id, name, command, args, installed, path }   path: absolute, or null when not installed
 *
 * An empty or relative `PATH` entry is skipped: it would resolve against the
 * hub's working directory, which is how a project could plant its own
 * `cloudcode` and have it run. So is an entry with a `node_modules` segment:
 * `npx designlayer` and `npm exec` put `<project>/node_modules/.bin` first on
 * `PATH` as an absolute path, and a package there named `cloudcode` or
 * `agent` (Cursor's command) would run as the agent. A global install's bin
 * folder (`/usr/local/bin`, `~/.volta/bin`) names no `node_modules`, even
 * where its links point into one. `extraDirs` is for a caller whose `PATH` is
 * short (a LaunchAgent gets `/usr/bin:/bin:/usr/sbin:/sbin`) and that knows
 * where installers put these binaries; it is searched after `PATH`.
 */

import fs from "node:fs"
import path from "node:path"

export const KNOWN_AGENTS = Object.freeze(
  [
    { id: "cloudcode", name: "CloudCode", command: "cloudcode", args: ["acp"] },
    { id: "jetski", name: "JetSki", command: "jetski", args: ["acp"] },
    { id: "agy", name: "Antigravity", command: "agy", args: ["acp"] },
    { id: "gemini", name: "Gemini CLI", command: "gemini", args: ["--acp"] },
    { id: "cursor", name: "Cursor", command: "agent", args: ["acp"] },
    { id: "claude", name: "Claude Code", command: "claude-agent-acp", args: [] },
    { id: "codex", name: "Codex", command: "codex-acp", args: [] },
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

/** The absolute path `command` resolves to on `env.PATH` (then `extraDirs`), or null. */
export function resolveOnPath(command, { env = process.env, extraDirs = [] } = {}) {
  if (typeof command !== "string" || !command || command.includes("/") || command.includes("\\")) return null
  const pathValue = env.PATH ?? env.Path ?? ""
  const dirs = [...String(pathValue).split(path.delimiter), ...extraDirs]
  const extensions =
    process.platform === "win32" ? String(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""]
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir) || dir.split(/[\\/]/).includes("node_modules")) continue
    for (const extension of extensions) {
      const candidate = path.join(dir, command + extension)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

/** One row per known agent, installed or not, in table order. */
export function detectAgents({ env = process.env, extraDirs = [] } = {}) {
  return KNOWN_AGENTS.map((agent) => {
    const found = resolveOnPath(agent.command, { env, extraDirs })
    return { id: agent.id, name: agent.name, command: agent.command, args: [...agent.args], installed: Boolean(found), path: found }
  })
}

/** The row for `id`, or null when the table has no such agent. */
export function findAgent(id, options = {}) {
  if (!KNOWN_AGENTS.some((agent) => agent.id === id)) return null
  return detectAgents(options).find((agent) => agent.id === id) ?? null
}
