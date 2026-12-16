/**
 * The desk's LaunchAgent, as the installer drives it: every launchctl write
 * goes through `restartAgent`, so none of them can stop the desk without first
 * saving the editors that stop with it.
 *
 * The start screen the desk started, and every editor that start screen
 * started, run in the desk's process group (desk-server.mjs and cli.mjs spawn
 * them without `detached`), and launchd stops the whole group with the desk.
 * So before a restart or a stop the open editors are written to
 * `~/.local/state/dezzi/resume.json`, the file an update writes before
 * its own restart (runtime/updater.mjs `saveResume`). The next start screen
 * the desk starts reopens them on their remembered ports (cli.mjs,
 * `takeResume`), as long as it starts within five minutes. A start screen the
 * desk did not start keeps running, and so do its editors: nothing is saved
 * for them.
 *
 * launchd owns the agent's state; `state()` reads it:
 *
 *   not installed (no plist)  --install-->           loaded, running
 *   loaded        --restartAgent("reload")-->        bootout, bootstrap   (the installer rewrote the plist)
 *   loaded        --restartAgent("restart")-->       kickstart -k         (--start)
 *   unloaded      --restartAgent("restart")-->       bootstrap            (--start)
 *   loaded        --restartAgent("stop")-->          bootout, until login or --start
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"

import { resumeFile as defaultResumeFile, saveResume } from "../../runtime/updater.mjs"
import { callJson } from "./editor-start.mjs"

export function runCommand(cmd, argv, { allowFail = false } = {}) {
  try {
    return { ok: true, out: execFileSync(cmd, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }
  } catch (error) {
    if (!allowFail) throw error
    return { ok: false, out: `${error.stdout ?? ""}${error.stderr ?? ""}`, code: error.status }
  }
}

/** The desk's /api/health, or null when nothing answers 2xx JSON at `deskApi` (".../" with the slash). */
export async function deskHealth(deskApi, timeoutMs = 1500) {
  const res = await callJson(`${deskApi}api/health`, { timeoutMs })
  return res && res.status >= 200 && res.status < 300 ? res.body : null
}

/**
 * The editors to reopen after the desk restarts, from its health: those of a
 * start screen the desk started, in the shape `saveResume` takes. Empty when
 * the desk does not answer, or its start screen is someone else's.
 */
export function resumableEditors(health) {
  const screen = health?.startScreen
  if (!screen?.owned || !Array.isArray(screen.editors)) return []
  return screen.editors
    .filter((row) => row && typeof row.appUrl === "string" && typeof row.projectRoot === "string")
    .map((row) => ({ url: row.appUrl, projectRoot: row.projectRoot, devScript: null }))
}

const defaultSleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))

export function deskAgent({ domain, label, plistFile, deskApi, run = runCommand, resumeFile = defaultResumeFile(), log = () => {}, sleep = defaultSleep }) {
  const target = `${domain}/${label}`

  function state() {
    const result = run("/bin/launchctl", ["print", target], { allowFail: true })
    if (!result.ok) return { loaded: false }
    return {
      loaded: true,
      state: result.out.match(/^\s*state = (.+)$/m)?.[1] ?? "unknown",
      pid: result.out.match(/^\s*pid = (\d+)$/m)?.[1] ?? null,
      lastExit: result.out.match(/last exit code = (.+)$/m)?.[1] ?? null,
    }
  }

  /** Writes the running desk's editors for the next start screen, and says how many. */
  async function saveEditors() {
    const editors = resumableEditors(await deskHealth(deskApi))
    if (!editors.length) return 0
    saveResume(editors, { file: resumeFile })
    log(`  saved ${editors.length} open editor${editors.length === 1 ? "" : "s"} to reopen after the restart`)
    return editors.length
  }

  async function bootstrap() {
    // bootout is asynchronous; bootstrap fails with "Input/output error" if it races.
    // Short exponential backoff recovers quickly once launchd finishes bootout.
    const waits = [0.05, 0.1, 0.2, 0.4, 0.5]
    for (let i = 0; i < 10; i += 1) {
      const result = run("/bin/launchctl", ["bootstrap", domain, plistFile], { allowFail: true })
      if (result.ok) return
      if (i === 9) throw new Error(`launchctl bootstrap failed: ${result.out.trim()}`)
      await sleep(waits[Math.min(i, waits.length - 1)])
    }
  }

  /**
   * The one way the installer stops or restarts the desk. `save: false` only
   * where nothing will start the editors again (uninstall).
   * Answers whether launchctl did what was asked. Cleans up a newly written
   * `resume.json` if the restart fails so no stale resume file is left on disk.
   */
  async function restartAgent({ action, save = true }) {
    const savedCount = save ? await saveEditors() : 0
    const rollbackResume = () => {
      if (savedCount > 0) {
        try {
          fs.rmSync(resumeFile, { force: true })
        } catch {
          /* best effort */
        }
      }
    }
    try {
      if (action === "stop") {
        const ok = run("/bin/launchctl", ["bootout", target], { allowFail: true }).ok
        if (!ok) rollbackResume()
        return ok
      }
      if (action === "reload") {
        run("/bin/launchctl", ["bootout", target], { allowFail: true })
        await bootstrap()
        return true
      }
      if (action === "restart") {
        if (state().loaded) {
          const kicked = run("/bin/launchctl", ["kickstart", "-k", target], { allowFail: true })
          if (!kicked.ok) await bootstrap()
        } else {
          await bootstrap()
        }
        return true
      }
      throw new Error(`Unknown agent action: ${action}`)
    } catch (error) {
      rollbackResume()
      throw error
    }
  }

  return { state, restartAgent }
}
