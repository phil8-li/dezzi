/**
 * The agent Dezzi starts itself, as the page knows it (roadmap phase 2).
 *
 * Today a send needs an agent the designer already runs. With **Send to** set
 * to an installed agent (CloudCode, JetSki), the editor's server starts that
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

import { createEmitter } from "../core/dom"
import {
  changeAsking,
  knownRuns,
  markRunUndone,
  noteStopAsked,
  runLive,
  seedFollowUp,
  type RunInfo,
  type RunState,
} from "./change-state"

interface AgentEntry {
  id: string
  name: string
}

type AgentConnectionState = "connected" | "off" | "adapter" | "missing"

interface AgentConnectionEntry {
  id: string
  name: string
  state: AgentConnectionState
  version?: string | null
  needs?: { cli: string; package: string } | null
}

/** One section/group under a workspace project (e.g. a goal or folder group). */
export interface AgentProjectGroup {
  id: string
  name: string
}

/** One workspace/project folder a local harness offers for new sessions (opaque id, no raw path). */
export interface AgentProjectEntry {
  id: string
  name: string
  detail: string | null
  isDefault: boolean
  groups: AgentProjectGroup[]
}

export interface AgentConfigChoice {
  value: string
  name: string
  description?: string | null
  group?: string | null
}

/** One ACP session config option advertised by a local harness (model, effort, mode, etc.). */
export interface AgentConfigOption {
  id: string
  name: string
  description: string | null
  category: string | null
  type: "select" | "boolean"
  currentValue: string | boolean
  options?: AgentConfigChoice[]
  variantsByModel?: Record<string, AgentConfigChoice[]>
}

/** How long a read may take: cold project/section discovery across local harnesses can take several seconds. */
const READ_TIMEOUT_MS = 10_000
/** How long an action may take before the card stops saying it is busy. */
const ACT_TIMEOUT_MS = 8000
/** Connect probes the agent binary (up to 15 s), so the request waits past that. */
const CONNECT_TIMEOUT_MS = 20_000

let agents: AgentEntry[] = []
let connections: AgentConnectionEntry[] = []
let projectsByAgent: Record<string, AgentProjectEntry[]> = {}
let optionsByAgent: Record<string, AgentConfigOption[]> = {}
let serverSupportsOptions = false
const optionsProbed = new Set<string>()
let agentsKnown = false
let agentsAsked = 0
let mcpSeen = false
const emitter = createEmitter("agent run")
const announce = emitter.emit
export const onAgentRunChange = emitter.on

/* ---------- which agents are installed ---------- */

/** The installed, connected local agents, in the catalog's order. Empty until the first answer. */
export function installedAgents(): readonly AgentEntry[] {
  return agents
}

/** Every installed local agent (connected or disconnected), in catalog order. */
export function availableAgents(): readonly AgentConnectionEntry[] {
  return connections.filter((entry) => entry.state === "connected" || entry.state === "off")
}

/** One local agent's connection row, or null when unknown. */
export function agentConnection(id: string): AgentConnectionEntry | null {
  return connections.find((entry) => entry.id === id) ?? null
}

/** Whether local agent `id` is installed and connected. */
export function agentConnected(id: string): boolean {
  const row = agentConnection(id)
  if (row) return row.state === "connected"
  return agents.some((agent) => agent.id === id)
}

/** Has the server answered the agents question at least once on this page? */
export function agentsListed(): boolean {
  return agentsKnown
}

export function agentName(id: string): string | null {
  return connections.find((entry) => entry.id === id)?.name ?? agents.find((agent) => agent.id === id)?.name ?? null
}

/** Workspace/project choices discovered for local agent `id`. */
export function agentProjects(id: string): readonly AgentProjectEntry[] {
  return projectsByAgent[id] ?? []
}

/** Section/group choices discovered under `projectId` for local agent `agentId`. */
export function agentProjectGroups(agentId: string, projectId: string | null): readonly AgentProjectGroup[] {
  if (!agentId || !projectId) return []
  const project = agentProjects(agentId).find((entry) => entry.id === projectId)
  return project?.groups ?? []
}

/** ACP session settings (model, effort, mode, etc.) advertised by local agent `id`. */
export function agentOptions(id: string): readonly AgentConfigOption[] {
  return optionsByAgent[id] ?? []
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

function parseConnection(entry: unknown): AgentConnectionEntry | null {
  const one = entry as Record<string, unknown> | null
  if (!one || typeof one.id !== "string" || !one.id || typeof one.name !== "string" || !one.name) return null
  const state = one.state
  if (state !== "connected" && state !== "off" && state !== "adapter" && state !== "missing") return null
  const needsRaw = one.needs as Record<string, unknown> | null
  const needs =
    needsRaw && typeof needsRaw.cli === "string" && typeof needsRaw.package === "string"
      ? { cli: needsRaw.cli, package: needsRaw.package }
      : null
  return {
    id: one.id,
    name: one.name,
    state,
    version: typeof one.version === "string" ? one.version : null,
    needs,
  }
}

function parseProjectGroup(entry: unknown): AgentProjectGroup | null {
  const one = entry as Record<string, unknown> | null
  if (!one || typeof one.id !== "string" || !one.id.trim() || typeof one.name !== "string" || !one.name.trim()) return null
  return {
    id: one.id.trim().slice(0, 80),
    name: one.name.trim().slice(0, 80),
  }
}

function parseProject(entry: unknown): AgentProjectEntry | null {
  const one = entry as Record<string, unknown> | null
  if (!one || typeof one.id !== "string" || !one.id || typeof one.name !== "string" || !one.name) return null
  const groups = Array.isArray(one.groups)
    ? one.groups
        .flatMap((group) => {
          const parsed = parseProjectGroup(group)
          return parsed ? [parsed] : []
        })
        .slice(0, 50)
    : []
  return {
    id: one.id,
    name: one.name.slice(0, 80),
    detail: typeof one.detail === "string" && one.detail.trim() ? one.detail.trim().slice(0, 80) : null,
    isDefault: one.isDefault === true,
    groups,
  }
}

function parseProjectsMap(raw: unknown): Record<string, AgentProjectEntry[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: Record<string, AgentProjectEntry[]> = {}
  for (const [agentId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!agentId || !Array.isArray(value)) continue
    const list = value.flatMap((entry) => {
      const parsed = parseProject(entry)
      return parsed ? [parsed] : []
    })
    if (list.length) out[agentId] = list
  }
  return out
}

function parseConfigChoice(entry: unknown): AgentConfigChoice | null {
  const one = entry as Record<string, unknown> | null
  if (!one || typeof one.value !== "string" || !one.value || typeof one.name !== "string" || !one.name) return null
  return {
    value: one.value.slice(0, 200),
    name: one.name.slice(0, 120),
    description: typeof one.description === "string" && one.description.trim() ? one.description.trim().slice(0, 240) : null,
    group: typeof one.group === "string" && one.group.trim() ? one.group.trim().slice(0, 80) : null,
  }
}

function parseConfigOption(entry: unknown): AgentConfigOption | null {
  const one = entry as Record<string, unknown> | null
  if (!one || typeof one.id !== "string" || !one.id || typeof one.name !== "string" || !one.name) return null
  const description = typeof one.description === "string" && one.description.trim() ? one.description.trim().slice(0, 240) : null
  const category = typeof one.category === "string" && one.category.trim() ? one.category.trim().slice(0, 40) : null
  if (one.type === "boolean") {
    return {
      id: one.id.slice(0, 80),
      name: one.name.slice(0, 80),
      description,
      category,
      type: "boolean",
      currentValue: one.currentValue === true,
    }
  }
  const options = Array.isArray(one.options)
    ? one.options.flatMap((choice) => {
        const parsed = parseConfigChoice(choice)
        return parsed ? [parsed] : []
      })
    : []
  let variantsByModel: Record<string, AgentConfigChoice[]> | undefined
  if (one.variantsByModel && typeof one.variantsByModel === "object" && !Array.isArray(one.variantsByModel)) {
    const map: Record<string, AgentConfigChoice[]> = {}
    for (const [modelId, list] of Object.entries(one.variantsByModel as Record<string, unknown>)) {
      if (!modelId || !Array.isArray(list)) continue
      const choices = list.flatMap((choice) => {
        const parsed = parseConfigChoice(choice)
        return parsed ? [parsed] : []
      })
      if (choices.length) map[modelId] = choices
    }
    if (Object.keys(map).length) variantsByModel = map
  }
  if (!options.length && !variantsByModel) return null
  return {
    id: one.id.slice(0, 80),
    name: one.name.slice(0, 80),
    description,
    category,
    type: "select",
    currentValue: typeof one.currentValue === "string" ? one.currentValue.slice(0, 200) : options[0]?.value ?? "",
    options,
    ...(variantsByModel ? { variantsByModel } : {}),
  }
}

function parseOptionsMap(raw: unknown): Record<string, AgentConfigOption[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: Record<string, AgentConfigOption[]> = {}
  for (const [agentId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!agentId || !Array.isArray(value)) continue
    const list = value.flatMap((entry) => {
      const parsed = parseConfigOption(entry)
      return parsed ? [parsed] : []
    })
    if (list.length) out[agentId] = list
  }
  return out
}

/**
 * Asks which agents are installed and connected. An older server (404), a dead
 * route and a hub that does not answer all read as "none": the page then offers
 * none. Servers that return only `agents` (no `connections`) map every listed
 * agent as connected.
 */
export async function refreshAgents(apiBase: string): Promise<readonly AgentEntry[]> {
  agentsAsked += 1
  const mine = agentsAsked
  const answer = await readJson(`${apiBase}/agent/agents`)
  if (mine !== agentsAsked) return agents
  // Transient network/timeout failure: keep the previously known catalog
  // rather than wiping connected agents back to empty.
  if (answer === null) {
    if (agentsKnown) return agents
    return agents
  }
  const body = answer.body as { agents?: unknown; connections?: unknown; projects?: unknown; options?: unknown } | null
  const list = body?.agents
  const nextAgents = Array.isArray(list)
    ? list.flatMap((entry): AgentEntry[] => {
        const one = entry as Record<string, unknown> | null
        if (!one || typeof one.id !== "string" || !one.id || typeof one.name !== "string" || !one.name) return []
        return [{ id: one.id, name: one.name }]
      })
    : []
  const rawConnections = body?.connections
  const nextConnections: AgentConnectionEntry[] = Array.isArray(rawConnections)
    ? rawConnections.flatMap((entry) => {
        const parsed = parseConnection(entry)
        return parsed ? [parsed] : []
      })
    : nextAgents.map((agent) => ({ id: agent.id, name: agent.name, state: "connected", version: null, needs: null }))
  const nextProjects = parseProjectsMap(body?.projects)
  const hasOptionsKey = Boolean(body && typeof body.options === "object" && body.options !== null && !Array.isArray(body.options))
  if (hasOptionsKey) serverSupportsOptions = true
  const parsedOptions = parseOptionsMap(body?.options)
  // Keep any already-probed options if a fast read came back without them.
  const nextOptions = hasOptionsKey ? { ...optionsByAgent, ...parsedOptions } : optionsByAgent
  const changed =
    !agentsKnown ||
    JSON.stringify(nextAgents) !== JSON.stringify(agents) ||
    JSON.stringify(nextConnections) !== JSON.stringify(connections) ||
    JSON.stringify(nextProjects) !== JSON.stringify(projectsByAgent) ||
    JSON.stringify(nextOptions) !== JSON.stringify(optionsByAgent)
  agents = nextAgents
  connections = nextConnections
  projectsByAgent = nextProjects
  optionsByAgent = nextOptions
  agentsKnown = true
  if (changed) announce()
  return agents
}

/**
 * Triggers a one-time on-demand ACP options discovery for connected local agent `id`
 * when the server supports options and none are cached yet.
 */
export async function loadAgentOptions(apiBase: string, id: string): Promise<readonly AgentConfigOption[]> {
  if (!id || !serverSupportsOptions || optionsByAgent[id]?.length || optionsProbed.has(id) || !agentConnected(id)) {
    return optionsByAgent[id] ?? []
  }
  optionsProbed.add(id)
  const answer = await readJson(`${apiBase}/agent/agents?options=${encodeURIComponent(id)}`, {}, CONNECT_TIMEOUT_MS)
  if (!answer || answer.status !== 200) {
    // Allow retry after a transient failure or timeout.
    optionsProbed.delete(id)
    return optionsByAgent[id] ?? []
  }
  const body = answer.body as { options?: unknown; projects?: unknown } | null
  const parsed = parseOptionsMap(body?.options)
  const parsedProjects = parseProjectsMap(body?.projects)
  const nextOptions = Object.keys(parsed).length > 0 ? { ...optionsByAgent, ...parsed } : optionsByAgent
  const nextProjects = Object.keys(parsedProjects).length > 0 ? { ...projectsByAgent, ...parsedProjects } : projectsByAgent
  if (
    JSON.stringify(nextOptions) !== JSON.stringify(optionsByAgent) ||
    JSON.stringify(nextProjects) !== JSON.stringify(projectsByAgent)
  ) {
    optionsByAgent = nextOptions
    projectsByAgent = nextProjects
    announce()
  }
  return optionsByAgent[id] ?? []
}

type ConnectResult =
  | { ok: true; agent: AgentConnectionEntry }
  | { ok: false; message: string; code?: string; agent?: AgentConnectionEntry }

/**
 * Connects (probing the CLI first) or disconnects a local harness agent from
 * the editor panel, patching the in-memory list from the server's answer.
 */
export async function setAgentConnected(apiBase: string, id: string, connected: boolean): Promise<ConnectResult> {
  // Bump the catalog epoch so any earlier in-flight `refreshAgents()` cannot
  // overwrite the result of this explicit connect/disconnect mutation.
  agentsAsked += 1
  const answer = await readJson(
    `${apiBase}/agent/agents`,
    { method: "POST", body: JSON.stringify({ id, connected }) },
    connected ? CONNECT_TIMEOUT_MS : ACT_TIMEOUT_MS
  )
  const body = (answer?.body ?? null) as Record<string, unknown> | null
  const row = parseConnection(body?.agent)
  let updated = false
  if (row) {
    agentsAsked += 1
    if (row.state === "connected") optionsProbed.delete(row.id)
    const exists = connections.some((entry) => entry.id === row.id)
    connections = exists ? connections.map((entry) => (entry.id === row.id ? row : entry)) : [...connections, row]
    agents = connections.filter((entry) => entry.state === "connected").map((entry) => ({ id: entry.id, name: entry.name }))
    agentsKnown = true
    updated = true
  }
  if (body?.projects !== undefined) {
    if (Array.isArray(body.projects)) {
      const targetId = row?.id ?? id
      const list = body.projects.flatMap((entry) => {
        const parsed = parseProject(entry)
        return parsed ? [parsed] : []
      })
      if (targetId && list.length) {
        projectsByAgent = { ...projectsByAgent, [targetId]: list }
        updated = true
      }
    } else {
      const parsedProjects = parseProjectsMap(body.projects)
      if (Object.keys(parsedProjects).length > 0) {
        projectsByAgent = { ...projectsByAgent, ...parsedProjects }
        updated = true
      }
    }
  }
  if (body?.options && typeof body.options === "object" && !Array.isArray(body.options)) {
    serverSupportsOptions = true
    const parsedOptions = parseOptionsMap(body.options)
    if (Object.keys(parsedOptions).length > 0) {
      optionsByAgent = { ...optionsByAgent, ...parsedOptions }
      updated = true
    }
  }
  if (updated) announce()
  if (answer && answer.status === 200 && body?.ok === true && row) {
    return { ok: true, agent: row }
  }
  const code = typeof body?.code === "string" && body.code.trim() ? body.code.trim() : undefined
  const message =
    typeof body?.error === "string" && body.error.trim()
      ? body.error.trim()
      : typeof body?.message === "string" && body.message.trim()
        ? body.message.trim()
        : connected
          ? "Could not connect that agent."
          : "Could not disconnect that agent."
  return {
    ok: false,
    message,
    ...(code ? { code } : {}),
    ...(row ? { agent: row } : {}),
  }
}

/** Connects (or disconnects) a local harness agent; alias for `setAgentConnected`. */
export function connectAgent(apiBase: string, id: string, connected = true): Promise<ConnectResult> {
  return setAgentConnected(apiBase, id, connected)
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

interface CardRun {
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

type ActResult = { ok: true } | { ok: false; message: string }

function refusal(answer: { body: unknown } | null, fallback: string): string {
  const message = (answer?.body as { message?: unknown; error?: unknown } | null)?.message
  return typeof message === "string" && message.trim() ? message.trim() : fallback
}

/**
 * Asks the run to stop (3.5). Accepted, the run turns `stopped` by itself and
 * the poll reports it; the page remembers the press only once POST succeeds.
 */
export async function stopRun(apiBase: string, runId: string): Promise<ActResult> {
  const answer = await readJson(`${apiBase}/agent/run/stop`, { method: "POST", body: JSON.stringify({ id: runId }) }, ACT_TIMEOUT_MS)
  if ((answer?.body as { ok?: unknown } | null)?.ok === true) {
    noteStopAsked(runId)
    return { ok: true }
  }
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

type UndoResult =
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

interface RunStep {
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

/* ---------- test seams ---------- */

export function resetAgentRunForTest(): void {
  agents = []
  connections = []
  projectsByAgent = {}
  optionsByAgent = {}
  serverSupportsOptions = false
  optionsProbed.clear()
  agentsKnown = false
  agentsAsked = 0
  mcpSeen = false
  undoneCounts.clear()
}
