/**
 * The agent DesignLayer starts itself, as the page knows it (roadmap phase 2).
 *
 * Today a send needs an agent the designer already runs. With **Send to** set
 * to an installed agent (Claude Code, Codex, Cursor, Gemini CLI, Antigravity), the editor's server starts that
 * agent's own program in the project folder for the send, and the change it
 * registers carries a `run` (`change-state.ts` reads it with every other
 * change). This module holds the rest of what the page knows about runs and
 * the calls that act on one:
 *
 *   - which agents are installed (`GET /agent/agents`, 3.1), read when the
 *     Changes tab mounts and when the window gets focus;
 *   - whether an agent attached over MCP during this page load, which decides
 *     the unpicked target;
 *   - the run the card shows (`cardRun`);
 *   - Stop (3.5), a permission answer (3.6), Undo (3.7) and the log (3.4);
 *   - the reply to a done run's "Question:" line (decision set D8), which
 *     starts a follow-up run under the same change.
 *
 * Every call answers; none throws. A dead route reads the same as a refusal,
 * the bargain `ai/transport.ts` makes for a send.
 *
 * ## Which run the card shows
 *
 *   no run among the changes this page knows ---------------> no card
 *   a live run (queued, starting, working, permission) -----> the newest live one
 *   a done run waiting on the designer's answer (D8) --------> the newest such one
 *   only finished runs -------------------------------------> the newest one
 */

import {
  changeAsking,
  changeInfo,
  knownRuns,
  markRunUndone,
  noteStopAsked,
  runLive,
  seedFollowUp,
  type RunInfo,
  type RunState,
} from "./change-state"

export interface AgentEntry {
  id: string
  name: string
}

/** How long a read may take: a loopback route, and the hub bounds its own. */
const READ_TIMEOUT_MS = 3000
/** How long an action may take before the card stops saying it is busy. */
const ACT_TIMEOUT_MS = 8000

let agents: AgentEntry[] = []
let agentsKnown = false
let agentsAsked = 0
let mcpSeen = false
const listeners = new Set<() => void>()

function announce(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      console.warn("[designlayer] agent run listener failed", error)
    }
  }
}

/**
 * The installed agents or the MCP latch changed. A run changing is a change
 * state (`onChangeStates`), which the tab already listens to.
 */
export function onAgentRunChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/* ---------- which agents are installed ---------- */

/** The installed agents, in the catalog's order. Empty until the first answer. */
export function installedAgents(): readonly AgentEntry[] {
  return agents
}

/** Has the server answered the agents question at least once on this page? */
export function agentsListed(): boolean {
  return agentsKnown
}

export function agentName(id: string): string | null {
  return agents.find((agent) => agent.id === id)?.name ?? null
}

async function readJson(url: string, init: RequestInit = {}, ms = READ_TIMEOUT_MS): Promise<{ status: number; body: unknown } | null> {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
      signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined,
    })
    const body = await response.json().catch(() => null)
    return { status: response.status, body }
  } catch {
    return null
  }
}

/**
 * Asks which agents are installed. An older server (404), a dead route and a
 * hub that does not answer all read as "none": the page then offers none.
 */
export async function refreshAgents(apiBase: string): Promise<readonly AgentEntry[]> {
  agentsAsked += 1
  const mine = agentsAsked
  const answer = await readJson(`${apiBase}/agent/agents`)
  if (mine !== agentsAsked) return agents
  const list = (answer?.body as { agents?: unknown } | null)?.agents
  const next = Array.isArray(list)
    ? list.flatMap((entry): AgentEntry[] => {
        const one = entry as Record<string, unknown> | null
        if (!one || typeof one.id !== "string" || !one.id || typeof one.name !== "string" || !one.name) return []
        return [{ id: one.id, name: one.name }]
      })
    : []
  const changed = !agentsKnown || JSON.stringify(next) !== JSON.stringify(agents)
  agents = next
  agentsKnown = true
  if (changed) announce()
  return agents
}

/* ---------- an agent attached over MCP ---------- */

/**
 * Latched for the page load: an agent that completed an MCP handshake is
 * configured, and the queue holds a send until it comes back.
 */
export function noteMcpAgent(): void {
  if (mcpSeen) return
  mcpSeen = true
  announce()
}

export function mcpAgentSeen(): boolean {
  return mcpSeen
}

/* ---------- the run the card shows ---------- */

export interface CardRun {
  changeId: string
  run: RunInfo
}

/**
 * The run the card shows: the newest live one, else the newest one waiting
 * on the designer's answer (decision set D8), else the newest; null for no card.
 */
export function cardRun(): CardRun | null {
  const runs = knownRuns()
  return runs.find((entry) => runLive(entry.run)) ?? runs.find((entry) => changeAsking(entry.changeId)) ?? runs[0] ?? null
}

/** The words the card's head line puts after the agent's name. */
export const RUN_WORDS: Record<RunState | "undone", string> = {
  queued: "Queued",
  starting: "Starting",
  working: "Working",
  permission: "Asking",
  done: "Done",
  failed: "Stopped",
  stopped: "Stopped",
  "needs-sign-in": "Stopped",
  undone: "Undone",
}

/* ---------- acting on a run ---------- */

export type ActResult = { ok: true } | { ok: false; message: string }

function refusal(answer: { body: unknown } | null, fallback: string): string {
  const message = (answer?.body as { message?: unknown; error?: unknown } | null)?.message
  return typeof message === "string" && message.trim() ? message.trim() : fallback
}

/**
 * Asks the run to stop (3.5). Accepted, the run turns `stopped` by itself and
 * the poll reports it; the page remembers the press, so the settle says
 * nothing more than the stop's own receipt.
 */
export async function stopRun(apiBase: string, runId: string): Promise<ActResult> {
  noteStopAsked(runId)
  const answer = await readJson(`${apiBase}/agent/run/stop`, { method: "POST", body: JSON.stringify({ id: runId }) }, ACT_TIMEOUT_MS)
  if ((answer?.body as { ok?: unknown } | null)?.ok === true) return { ok: true }
  return { ok: false, message: refusal(answer, "The agent didn’t answer, so it may still be running. Press Stop again.") }
}

/** Answers the agent's question (3.6); `null` dismisses it. */
export async function answerPermission(
  apiBase: string,
  runId: string,
  requestId: string,
  optionId: string | null
): Promise<ActResult> {
  const answer = await readJson(
    `${apiBase}/agent/run/permission`,
    { method: "POST", body: JSON.stringify({ id: runId, requestId, optionId }) },
    ACT_TIMEOUT_MS
  )
  if ((answer?.body as { ok?: unknown } | null)?.ok === true) return { ok: true }
  return { ok: false, message: refusal(answer, "The agent didn’t take the answer. It may have moved on.") }
}

/**
 * Answers the agent's question with one line. Accepted, a follow-up run
 * starts under the same change, and the card shows it at once.
 */
export async function replyToRun(apiBase: string, changeId: string, run: Pick<RunInfo, "id" | "agentId" | "agentName">, text: string): Promise<ActResult> {
  const answer = await readJson(`${apiBase}/agent/run/reply`, { method: "POST", body: JSON.stringify({ id: run.id, text }) }, ACT_TIMEOUT_MS)
  const body = (answer?.body ?? null) as Record<string, unknown> | null
  if (body?.ok === true && typeof body.runId === "string") {
    seedFollowUp(changeId, run.id, { id: body.runId, agentId: run.agentId, agentName: typeof body.agentName === "string" ? body.agentName : run.agentName })
    return { ok: true }
  }
  return { ok: false, message: refusal(answer, "The answer didn’t reach the agent. Send it again.") }
}

export type UndoResult =
  | { ok: true; restored: string[]; skipped: string[]; message: string }
  | { ok: false; reason: string; message: string; conflicts: Array<{ path: string; why: string }> }

/**
 * Puts back the files the run changed (3.7). `partial` puts back only the
 * files nobody touched since. A success is written onto the change at once
 * (`markRunUndone`), so the rows say Undone before the next poll.
 */
export async function undoRun(apiBase: string, changeId: string, runId: string, partial = false): Promise<UndoResult> {
  const answer = await readJson(
    `${apiBase}/agent/run/undo`,
    { method: "POST", body: JSON.stringify({ id: runId, partial }) },
    ACT_TIMEOUT_MS
  )
  const body = (answer?.body ?? null) as Record<string, unknown> | null
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [])
  if (body?.ok === true) {
    const restored = strings(body.restored)
    undoneCounts.set(runId, restored.length)
    markRunUndone(changeId)
    return { ok: true, restored, skipped: strings(body.skipped), message: typeof body.message === "string" ? body.message : "" }
  }
  const conflicts = Array.isArray(body?.conflicts)
    ? body.conflicts.flatMap((entry): Array<{ path: string; why: string }> => {
        const one = entry as Record<string, unknown> | null
        return one && typeof one.path === "string" ? [{ path: one.path, why: typeof one.why === "string" ? one.why : "" }] : []
      })
    : []
  return {
    ok: false,
    reason: typeof body?.reason === "string" ? body.reason : "failed",
    message: refusal(answer, "Nothing was undone. The editor didn’t answer."),
    conflicts,
  }
}

/** How many files an undo on this page put back, by run; the card says it. */
const undoneCounts = new Map<string, number>()

export function undoneCount(runId: string): number | null {
  return undoneCounts.get(runId) ?? null
}

/* ---------- the log ---------- */

export interface RunStep {
  id: string
  title: string
  kind: string | null
  status: string | null
}

export interface RunLog {
  id: string
  state: RunState
  text: string
  steps: RunStep[]
}

/** The run's steps and words (3.4), or null when it cannot be read. */
export async function readRunLog(apiBase: string, runId: string): Promise<RunLog | null> {
  const answer = await readJson(`${apiBase}/agent/run?id=${encodeURIComponent(runId)}`)
  const run = (answer?.body as { run?: unknown } | null)?.run as Record<string, unknown> | undefined
  if (!answer || answer.status !== 200 || !run || typeof run.id !== "string") return null
  const steps = Array.isArray(run.steps)
    ? run.steps.flatMap((entry): RunStep[] => {
        const one = entry as Record<string, unknown> | null
        if (!one || typeof one.title !== "string") return []
        return [
          {
            id: typeof one.id === "string" ? one.id : "",
            title: one.title.slice(0, 200),
            kind: typeof one.kind === "string" ? one.kind : null,
            status: typeof one.status === "string" ? one.status : null,
          },
        ]
      })
    : []
  return {
    id: run.id,
    state: (typeof run.state === "string" ? run.state : "working") as RunState,
    text: typeof run.text === "string" ? run.text.slice(-8000) : "",
    steps: steps.slice(0, 200),
  }
}

/** The run of a change, as the page last heard it. */
export function runOf(changeId: string | null | undefined): RunInfo | null {
  return changeInfo(changeId)?.run ?? null
}

/* ---------- test seams ---------- */

export function resetAgentRunForTest(): void {
  agents = []
  agentsKnown = false
  agentsAsked = 0
  mcpSeen = false
  undoneCounts.clear()
}
