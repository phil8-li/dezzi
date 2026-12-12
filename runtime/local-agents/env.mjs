/**
 * The environment local agents are found on and started with.
 *
 * A Mac app's LaunchAgent starts with `PATH=/usr/bin:/bin:/usr/sbin:/sbin`,
 * where no agent CLI lives. So detection searches `AGENT_DIRS` after `PATH`,
 * and when `PATH` has neither /usr/local/bin nor /opt/homebrew/bin the
 * person's login shell is asked for its `PATH` once ($SHELL -ilc in the home
 * folder, 5 s then SIGKILL, cached for the process; a failure is ignored).
 * `agentEnvironment` answers that environment: the process `PATH` plus those
 * folders, so the tools the agent starts resolve too, and `HOME` from
 * `homeVar` (DEZZI_AGENT_HOME) when it is set, so a test that moves HOME to
 * a temp folder still lets the agent find its own sign-in.
 *
 * `agentEnv` is what one agent process gets: that environment without the
 * caller's private variables (`GIT_*`, which would point the agent's git
 * elsewhere; `DEZZI_*` tokens; `CLAUDECODE`; a parent agent session's
 * `CLOUDCODE_SERVER_*`, `CLOUDCODE_SESSION`, `CLOUDCODE_PID`,
 * `CLOUDCODE_CONVERSATION_ID`), and with no `PATH` entry the catalog may not
 * search (`isSearchableDir`): `npx` puts `<project>/node_modules/.bin`
 * first, and the agent's own `#!/usr/bin/env node` line, and every tool it
 * starts by name, would resolve there before the real one.
 */

import { execFile } from "node:child_process"
import os from "node:os"
import path from "node:path"

import { isSearchableDir } from "./catalog.mjs"

/** Where installers put agent binaries, searched after PATH. `~` is the person's home. */
export const AGENT_DIRS = Object.freeze([
  "~/.cloudcode/bin",
  "~/.local/bin",
  "~/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "~/.bun/bin",
  "~/.volta/bin",
  "~/.npm-global/bin",
])

/** Variables an agent process never inherits (see the top of this file). */
export const PRIVATE_ENV = /^(GIT_|DEZZI_)|^CLAUDECODE$|^CLOUDCODE_(SERVER_|SESSION$|PID$|CONVERSATION_ID$)/

const LOGIN_SHELL_TIMEOUT_MS = 5_000
const DEFAULT_HOME_VAR = "DEZZI_AGENT_HOME"

let loginPathPromise = null

/** The folder the login shell starts in: `homeVar`, else HOME, else the account's home. */
function shellHome(env, homeVar) {
  for (const dir of [env[homeVar], env.HOME]) if (typeof dir === "string" && path.isAbsolute(dir)) return dir
  return os.homedir()
}

/**
 * The login shell's PATH, once per process. A marker around the value keeps
 * whatever a profile prints from being read as part of it.
 */
export function loginShellPath(env = process.env, { timeoutMs = LOGIN_SHELL_TIMEOUT_MS, homeVar = DEFAULT_HOME_VAR } = {}) {
  loginPathPromise ??= new Promise((resolve) => {
    const shell = typeof env.SHELL === "string" && path.isAbsolute(env.SHELL) ? env.SHELL : "/bin/zsh"
    const marker = "__DEZZI_PATH__"
    try {
      execFile(
        shell,
        ["-ilc", `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`],
        // In the person's home, not this process's folder (the project): an
        // interactive shell's hooks (direnv, autoenv, dotenv plugins) read
        // and run files from where it starts. SIGKILL on timeout, because an
        // interactive shell ignores SIGTERM and would outlive it.
        { timeout: timeoutMs, killSignal: "SIGKILL", cwd: shellHome(env, homeVar), env: { ...env, TERM: "dumb" }, encoding: "utf8", maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          const match = typeof stdout === "string" ? stdout.match(new RegExp(`${marker}(.*?)${marker}`, "s")) : null
          resolve(!error && match ? match[1].trim() : null)
        }
      ).stdin?.end()
    } catch {
      resolve(null)
    }
  })
  return loginPathPromise
}

/** For tests: forget the cached login shell PATH. */
export function resetLoginShellPath() {
  loginPathPromise = null
}

/**
 * The environment agents are found on and started with. Never throws.
 * `askShell` is the login shell lookup, a seam for tests; `homeVar` names the
 * variable that, when set, is the agent's HOME.
 */
export async function agentEnvironment(env = process.env, { extraDirs = [], askShell = loginShellPath, homeVar = DEFAULT_HOME_VAR } = {}) {
  const realHome = typeof env[homeVar] === "string" && env[homeVar] ? env[homeVar] : null
  const home = realHome ?? env.HOME ?? os.homedir()
  const own = String(env.PATH ?? "").split(path.delimiter).filter(Boolean)
  const dirs = [...own]
  const add = (dir) => {
    if (dir && path.isAbsolute(dir) && !dirs.includes(dir)) dirs.push(dir)
  }
  for (const dir of [...AGENT_DIRS, ...extraDirs]) add(dir.startsWith("~/") ? path.join(home, dir.slice(2)) : dir)
  if (!own.includes("/usr/local/bin") && !own.includes("/opt/homebrew/bin")) {
    let shellPath = null
    try {
      shellPath = await askShell(env)
    } catch {
      shellPath = null
    }
    for (const dir of String(shellPath ?? "").split(path.delimiter)) add(dir)
  }
  const out = { ...env, PATH: dirs.join(path.delimiter) }
  if (realHome) out.HOME = realHome
  return out
}

/**
 * One agent process's environment: `env` without what belongs to the caller
 * or its parent (`drop`, PRIVATE_ENV by default), and with no `PATH` entry a
 * project could plant (see the top of this file).
 */
export function agentEnv(env, { drop = PRIVATE_ENV } = {}) {
  const out = {}
  for (const [key, value] of Object.entries(env ?? {})) {
    if (typeof value !== "string" || drop.test(key)) continue
    out[key] = key === "PATH" || key === "Path" ? value.split(path.delimiter).filter(isSearchableDir).join(path.delimiter) : value
  }
  return out
}
