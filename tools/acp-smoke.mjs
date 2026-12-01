#!/usr/bin/env node
/**
 * A live check a person runs by hand: one real agent run through the run
 * registry (runtime/agent-runs.mjs), in a throwaway git repository.
 *
 *   node tools/acp-smoke.mjs --agent gemini
 *   node tools/acp-smoke.mjs --agent claude [--keep]
 *
 * Known agent ids: agy, gemini (default), cursor, claude, codex.
 *
 * It costs one real model turn on the account the agent is signed in with.
 * The prompt asks the agent to change one word in one file; the tool prints
 * the states it saw, the seconds from start to done, the files the checkpoint
 * says were touched, then undoes the run and proves the file is back.
 *
 * The agent keeps the real HOME (its credentials live there); this process
 * points its own HOME at a temporary folder, so the checkpoint is written
 * under a throwaway state folder and not under ~/.local/state/designlayer.
 * Not part of the test suite.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const argv = process.argv.slice(2)
const option = (name) => {
  const index = argv.indexOf(name)
  return index === -1 ? null : argv[index + 1]
}
const agentId = option("--agent") ?? "gemini"
const keep = argv.includes("--keep")

const realHome = os.homedir()
const stateHome = fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-acp-smoke-home-"))
process.env.HOME = stateHome

const { createAgentRuns } = await import("../runtime/agent-runs.mjs")

const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-acp-smoke-")))
const git = (...args) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=smoke", "-c", "user.email=smoke@example.com", ...args], { cwd: project, encoding: "utf8" })
git("init", "-q", "-b", "main")
const FILE = "greeting.txt"
const ORIGINAL = "Hello world\n"
fs.writeFileSync(path.join(project, FILE), ORIGINAL)
git("add", "-A")
git("commit", "-q", "-m", "smoke")

const agentEnv = { ...process.env, HOME: realHome }
const runs = createAgentRuns({ env: agentEnv, maxDurationMs: 3 * 60_000 })
const row = runs.agents().find((agent) => agent.id === agentId)
console.log(`agent:    ${agentId} → ${row?.path ?? "not installed"} ${row?.args.join(" ") ?? ""}`)
console.log(`project:  ${project}`)

const states = []
runs.subscribe((view) => {
  if (states[states.length - 1] !== view.state) states.push(view.state)
})

const started = Date.now()
const id = runs.start({
  projectRoot: project,
  agentId,
  prompt: `In the file ${FILE} in the current folder, change the word "world" to "there". Change nothing else, create no other file, and run no commands. Then reply with the single word DONE.`,
  permission: "edits",
})

const view = await new Promise((resolve) => {
  const check = (v) => v.id === id && ["done", "failed", "stopped", "needs-sign-in"].includes(v.state) && resolve(v)
  runs.subscribe(check)
  check(runs.get(id))
})
const seconds = ((Date.now() - started) / 1000).toFixed(1)

console.log(`states:   ${states.join(" → ")}`)
console.log(`seconds:  ${seconds} (start to ${view.state})`)
console.log(`stop:     ${view.stopReason ?? "-"}${view.message ? ` | ${view.message}` : ""}`)
if (view.detail) console.log(`detail:   ${view.detail.split("\n")[0]}`)
console.log(`session:  ${view.sessionId ?? "-"} (pid ${view.agentPid ?? "-"})`)
console.log(`mode:     ${view.mode ?? "-"}`)
console.log(`tools:    ${view.toolCalls.map((call) => `${call.kind}:${call.status}`).join(", ") || "-"}`)
console.log(`asks:     ${view.permissionLog.map((entry) => `${entry.kind}:${entry.answer}`).join(", ") || "none"}`)
console.log(`text:     ${JSON.stringify(view.text.slice(-160))}`)
console.log(`file now: ${JSON.stringify(fs.readFileSync(path.join(project, FILE), "utf8"))}`)
console.log(`touched:  ${view.checkpoint.status} ${JSON.stringify(view.filesTouched ?? [])}`)

let ok = view.state === "done"
if (view.checkpoint.status === "ready") {
  const undone = await runs.undo(id)
  const back = fs.readFileSync(path.join(project, FILE), "utf8")
  console.log(`undo:     ${undone.ok ? `restored ${JSON.stringify(undone.restored)}` : `${undone.reason}: ${undone.message}`}`)
  console.log(`file back:${JSON.stringify(back)} ${back === ORIGINAL ? "(identical to before the run)" : "(DIFFERENT from before the run)"}`)
  const status = git("status", "--porcelain", "--untracked-files=all")
  console.log(`git:      ${status.trim() ? `not clean:\n${status}` : "clean (matches the commit)"}`)
  ok = ok && undone.ok && back === ORIGINAL && !status.trim()
} else ok = false

await runs.close()
if (!keep) {
  fs.rmSync(project, { recursive: true, force: true })
  fs.rmSync(stateHome, { recursive: true, force: true })
}
console.log(ok ? "SMOKE OK" : "SMOKE FAILED")
process.exitCode = ok ? 0 : 1
