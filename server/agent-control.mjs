/**
 * Where this editor's agent runs live, and the one object that knows.
 *
 * A run outlives the page that started it and must outlive an editor moving
 * between a browser tab and an agent's panel, so it is held by the start
 * screen's hub when this editor was started by one (`runtime/mcp-hub.mjs`
 * holds an agent service over its own queue), else by this process (a service
 * over `handoffQueue()`, with this process's MCP endpoint). Unlike the MCP
 * endpoint the placement never moves: it is fixed at launch.
 *
 *   placement   when                                every call
 *   ---------   ----------------------------------  ------------------------------------------
 *   hub         configured with hubUrl and token     relayed to the start screen's /api/agent/*
 *                                                    with this editor's projectRoot; 4 s, 1.5 s
 *                                                    for reads; no answer is a refusal sentence
 *   local       anything else (also unconfigured)    a service in this process
 *
 * This editor's `projectRoot` goes with every call and is never taken from a
 * request, so one app's page cannot stop, answer or undo another app's run:
 * a run of another project is unknown (404) to it.
 *
 * The routes (`server/routes.mjs`, `server/agent.mjs`) and the change states
 * (`server/mcp-control.mjs`) all go through here.
 */

import path from "node:path"

import { createAgentService } from "../runtime/agent-service.mjs"
import { httpError as refusal } from "../runtime/http-error.mjs"
import { handoffQueue } from "./handoff.mjs"
import { mcpControl } from "./mcp-control.mjs"

const HUB_TIMEOUT_MS = 4000
const AGENTS_READ_TIMEOUT_MS = 10_000
const READ_TIMEOUT_MS = 1500
/** Connect probes the agent binary (up to 15 s), so the hub relay waits past that. */
const CONNECT_TIMEOUT_MS = 20_000

export const HUB_SILENT_START = "The start screen isn’t answering, so the agent was not started. The brief is saved to the handoff file."
const HUB_SILENT = "The start screen isn’t answering."
const HUB_TOO_LARGE = "This brief is too long to hand to the start screen, so the agent was not started. The brief is saved to the handoff file."

/**
 * @param {object} [options]
 * @param {string|null} [options.hubUrl]     the start screen this editor came from
 * @param {string|null} [options.token]      what the start screen asks its editors for
 * @param {string|null} [options.projectRoot] this editor's project folder
 * @param {object} [options.service]         options for the local service (tests: agents, env)
 */
export function createAgentControl({ hubUrl = null, token = null, projectRoot = null, service: serviceOptions = {} } = {}) {
  const viaHub = Boolean(hubUrl && token)
  let state = "open"
  let service = null

  function local() {
    if (state === "closed") throw refusal("This editor is closing.", 503)
    service ??= createAgentService({
      queue: handoffQueue(),
      endpoint: () => mcpControl().endpointUrl,
      ...serviceOptions,
    })
    return service
  }

  async function hub(method, pathname, body, timeoutMs = HUB_TIMEOUT_MS) {
    let response
    try {
      response = await fetch(new URL(pathname, hubUrl), {
        method,
        headers: { "content-type": "application/json", "x-dezzi-token": token },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      return { status: 502, payload: null }
    }
    return { status: response.status, payload: await response.json().catch(() => null) }
  }

  const query = (fields) => new URLSearchParams({ ...fields, root: projectRoot ?? "" }).toString()

  return {
    get placement() {
      return viaHub ? "hub" : "local"
    },

    /** Installed, connected agents, `[{ id, name }]`; `[]` when none or when the hub does not answer. */
    async agents() {
      if (!viaHub) {
        try {
          return await local().agents()
        } catch {
          return []
        }
      }
      const { status, payload } = await hub("GET", "api/agent/agents", undefined, READ_TIMEOUT_MS)
      return status === 200 && Array.isArray(payload?.agents) ? payload.agents.filter((agent) => typeof agent?.id === "string").map((agent) => ({ id: agent.id, name: String(agent.name ?? agent.id) })) : []
    },

    /** Installed, connected agents plus discovered harness projects and ACP config options. */
    async agentsAndProjects({ probeAgentId = null } = {}) {
      if (!viaHub) {
        try {
          const svc = local()
          if (probeAgentId) {
            const [agents, options] = await Promise.all([
              svc.agents().catch(() => []),
              svc.options(null, { probeAgentId }).catch(() => ({})),
            ])
            const projects = projectRoot ? await svc.projects(projectRoot).catch(() => ({})) : {}
            return { agents, projects, options }
          }
          const [agents, projects, options] = await Promise.all([
            svc.agents().catch(() => []),
            projectRoot ? svc.projects(projectRoot).catch(() => ({})) : Promise.resolve({}),
            svc.options(null, { probeAgentId: null }).catch(() => ({})),
          ])
          return { agents, projects, options }
        } catch {
          return { agents: [], projects: {}, options: {} }
        }
      }
      const params = {}
      if (probeAgentId) params.options = probeAgentId
      const route = projectRoot || probeAgentId ? `api/agent/agents?${query(params)}` : "api/agent/agents"
      const { status, payload } = await hub("GET", route, undefined, probeAgentId ? CONNECT_TIMEOUT_MS : AGENTS_READ_TIMEOUT_MS)
      if (status !== 200) return { agents: [], projects: {}, options: {} }
      const agents = Array.isArray(payload?.agents)
        ? payload.agents.filter((agent) => typeof agent?.id === "string").map((agent) => ({ id: agent.id, name: String(agent.name ?? agent.id) }))
        : []
      const projects = payload?.projects && typeof payload.projects === "object" && !Array.isArray(payload.projects) ? payload.projects : {}
      const options = payload?.options && typeof payload.options === "object" && !Array.isArray(payload.options) ? payload.options : {}
      return { agents, projects, options }
    },

    /** Full catalog connection rows (`runtime/local-agents/connections.mjs`); `[]` when none or hub silent. */
    async connections() {
      if (!viaHub) {
        try {
          return await local().connections()
        } catch {
          return []
        }
      }
      const { status, payload } = await hub("GET", "api/agents", undefined, READ_TIMEOUT_MS)
      return status === 200 && Array.isArray(payload?.agents) ? payload.agents : []
    },

    /** Connects (probes + saves) or disconnects one catalog agent; answers `[status, body]`. */
    async setConnected(id, connected) {
      if (!viaHub) {
        if (state === "closed") return [503, { error: "Dezzi is closing, so nothing was changed." }]
        const answer = connected ? await local().connect(id) : await local().disconnect(id)
        if (answer.ok) return [200, { ok: true, agent: answer.agent }]
        return [answer.status ?? 500, answer.agent ? { error: answer.message, agent: answer.agent } : { error: answer.message }]
      }
      const { status, payload } = await hub("POST", "api/agents", { id, connected }, connected ? CONNECT_TIMEOUT_MS : HUB_TIMEOUT_MS)
      if (status === 502 && !payload) return [502, { error: HUB_SILENT }]
      if (payload && typeof payload === "object") return [status, payload]
      return [502, { error: HUB_SILENT }]
    },

    /** Starts a run for one send; see contract 3.2. Never throws for "the hub is away". */
    async start({ change, agentId, policy, session, project = null, group = null, configOptions = null, prompt, brief, items = [] }) {
      if (!viaHub) {
        if (state === "closed") return { ok: false, status: 503, message: "Dezzi is closing, so the agent was not started." }
        return local().start({ projectRoot, change, agentId, policy, session, project, group, configOptions, prompt, brief, items })
      }
      // The change carries the prompt and the brief, sent once: the body is
      // about one brief long, and the start screen reads up to 1 MB of it
      // (the editor's own route cap), so only a brief near that size is
      // refused there (413), after it is already in the handoff file.
      const { status, payload } = await hub("POST", "api/agent/start", {
        projectRoot,
        change: { ...change, prompt, brief },
        agentId,
        policy,
        session,
        ...(project ? { project } : {}),
        ...(group ? { group } : {}),
        ...(configOptions && Object.keys(configOptions).length ? { configOptions } : {}),
        ...(Array.isArray(items) && items.length ? { items } : {}),
      })
      if (status === 502 && !payload) return { ok: false, message: HUB_SILENT_START }
      if (status === 413) return { ok: false, message: HUB_TOO_LARGE }
      if (payload && typeof payload.ok === "boolean") return status >= 400 ? { ...payload, status } : payload
      if (status >= 400) return { ok: false, status, message: payload?.error ?? HUB_SILENT_START }
      // An older start screen has no such route.
      return { ok: false, message: HUB_SILENT_START }
    },

    /** Change views with `run`, for the ids this project's runs own; a Map. Never throws. */
    async changes(ids) {
      if (!viaHub) return service ? service.changes(ids, projectRoot) : new Map()
      const { status, payload } = await hub("GET", `api/agent/changes?${query({ ids: ids.join(",") })}`, undefined, READ_TIMEOUT_MS)
      const out = new Map()
      if (status !== 200 || !Array.isArray(payload?.changes)) return out
      for (const view of payload.changes) if (typeof view?.id === "string" && ids.includes(view.id)) out.set(view.id, view)
      return out
    },

    /** The log of one run (3.4), or null when it is not known here. Throws a refusal when the hub is away. */
    async runLog(runId) {
      if (!viaHub) return service ? service.runLog(runId, projectRoot) : null
      const { status, payload } = await hub("GET", `api/agent/run?${query({ id: String(runId ?? "") })}`, undefined, READ_TIMEOUT_MS)
      if (status === 404) return null
      if (status !== 200 || !payload?.run) throw refusal(HUB_SILENT, 502)
      return payload.run
    },

    async stop(runId) {
      if (!viaHub) return service ? service.stop(runId, projectRoot) : { ok: false, message: "That run is not known here." }
      const { status, payload } = await hub("POST", "api/agent/stop", { id: runId, projectRoot })
      if (payload && typeof payload.ok === "boolean") return status >= 400 ? { ...payload, status } : payload
      return status >= 400 ? { ok: false, status, message: payload?.error ?? HUB_SILENT } : { ok: false, message: HUB_SILENT }
    },

    async answer(runId, requestId, optionId) {
      if (!viaHub) return service ? service.answer(runId, projectRoot, requestId, optionId) : { ok: false, message: "That run is not known here." }
      const { status, payload } = await hub("POST", "api/agent/permission", { id: runId, requestId, optionId, projectRoot })
      if (payload && typeof payload.ok === "boolean") return status >= 400 ? { ...payload, status } : payload
      return status >= 400 ? { ok: false, status, message: payload?.error ?? HUB_SILENT } : { ok: false, message: HUB_SILENT }
    },

    /** Answers the agent's "Question:" with one line; a follow-up run starts under the same change. */
    async reply(runId, text) {
      if (!viaHub) return service ? service.reply(runId, projectRoot, text) : { ok: false, message: "That run is not known here." }
      const { status, payload } = await hub("POST", "api/agent/reply", { id: runId, text, projectRoot })
      if (payload && typeof payload.ok === "boolean") return status >= 400 ? { ...payload, status } : payload
      // The start screen reads at most 16 KB of a body: such an answer is far
      // past the limit the service would have named.
      if (status === 413) return { ok: false, status: 400, message: "Keep the answer under 2000 characters." }
      if (status >= 400) return { ok: false, status, message: payload?.error ?? HUB_SILENT }
      // An older start screen has no such route.
      return { ok: false, message: HUB_SILENT }
    },

    async undo(runId, partial) {
      if (!viaHub) {
        return service ? service.undo(runId, projectRoot, { partial }) : { ok: false, status: 404, reason: "no-checkpoint", message: "That run is not known here.", restored: [] }
      }
      const { status, payload } = await hub("POST", "api/agent/undo", { id: runId, partial, projectRoot })
      if (payload && typeof payload.ok === "boolean") return status >= 400 ? { ...payload, status } : payload
      if (status >= 400) return { ok: false, status, reason: "failed", message: payload?.error ?? HUB_SILENT, restored: [] }
      return { ok: false, reason: "failed", message: HUB_SILENT, restored: [] }
    },

    /** Agent pids this process holds (local placement only). */
    pids() {
      return service ? service.pids() : []
    },

    get closed() {
      return state === "closed"
    },

    /**
     * Ends every agent this process holds. `immediate` kills them at once and
     * synchronously, for an exit hook. Runs held by the hub are the hub's.
     */
    close({ immediate = false } = {}) {
      state = "closed"
      return service ? service.close({ immediate }) : Promise.resolve()
    },
  }
}

let shared = null
let sharedRoot = null

/**
 * One per process, like the MCP control: the launcher configures it at boot.
 * Unconfigured (a suite building the routes directly), the first caller that
 * names a project folder makes a local one for it. Refuses a mismatched
 * non-null projectRoot rather than silently serving the wrong project.
 */
export function agentControl(projectRoot = null) {
  const normalized = typeof projectRoot === "string" && projectRoot ? path.resolve(projectRoot) : null
  if (shared) {
    if (normalized && sharedRoot && normalized !== sharedRoot) {
      throw new Error(`agentControl is already configured for ${sharedRoot}, not ${normalized}`)
    }
    return shared
  }
  sharedRoot = normalized
  shared = createAgentControl({ projectRoot: normalized })
  return shared
}

/** This process's control if one was made, else null; never makes one. */
export function existingAgentControl() {
  return shared
}

export function configureAgentControl(options) {
  const previous = shared
  const root = typeof options?.projectRoot === "string" && options.projectRoot ? path.resolve(options.projectRoot) : null
  sharedRoot = root
  shared = createAgentControl(options)
  void previous?.close({ immediate: true })
  return shared
}

/**
 * Ends this process's agents on the way out. `immediate` (the exit hooks) is
 * synchronous; otherwise bounded, so an exit is never held up for long.
 */
export async function shutdownAgentControl({ immediate = false, timeoutMs = 3000 } = {}) {
  if (!shared) return
  if (immediate) {
    shared.close({ immediate: true })
    return
  }
  let timer
  await Promise.race([
    shared.close().catch(() => {}),
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
      timer.unref?.()
    }),
  ])
  clearTimeout(timer)
}
