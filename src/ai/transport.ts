/**
 * The one call to the agent route.
 *
 * It never throws: the panel renders whatever comes back, and a dead route or a
 * non-JSON reply has to read the same way as a refusal from the agent itself.
 */

import type { AgentOutcome, AgentRequest, AgentResponse } from "../core/types"

/**
 * How long a send may take before it reads as a failure. The route writes a
 * file and asks the MCP hub, which bounds its own call, so only a stalled
 * editor server gets here — and without a bound the button said "Sending…"
 * until a reload.
 */
const AGENT_TIMEOUT_MS = 30_000

const OUTCOMES: readonly AgentOutcome[] = ["delivered", "queued", "undelivered", "started"]

/**
 * How long a chat send waits for its record. The call is loopback and the
 * server answers from memory; past this the message goes into the chat
 * without a change id rather than keep the designer waiting.
 */
export const CHAT_RECORD_TIMEOUT_MS = 1500

/** What the server registered for a chat send, when it could. */
export interface ChatRecord {
  changeId: string | null
  /** The sentence the chat message ends with, so the agent there can resolve the change. */
  resolveNote: string | null
}

/**
 * Files the brief of a send the agent's panel puts in the chat, and registers
 * it as a change so its result can come back to the row.
 *
 * The chat has the work; this keeps the same durable copy every other send
 * leaves under the project's requests folder. Never an error to the designer:
 * a slow, failed or older server answers `{ changeId: null }` and the message
 * goes into the chat either way.
 */
export async function recordChatSend(apiBase: string, request: AgentRequest): Promise<ChatRecord> {
  const none: ChatRecord = { changeId: null, resolveNote: null }
  const call = fetch(`${apiBase}/agent`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ...request, via: "chat" }),
    keepalive: true,
  })
    .then(async (response): Promise<ChatRecord> => {
      const payload = (await response.json().catch(() => null)) as { changeId?: unknown; resolveNote?: unknown } | null
      if (!response.ok || !payload) return none
      const changeId = typeof payload.changeId === "string" && payload.changeId ? payload.changeId : null
      const resolveNote = typeof payload.resolveNote === "string" && payload.resolveNote.trim() ? payload.resolveNote.trim() : null
      return { changeId, resolveNote: changeId ? resolveNote : null }
    })
    .catch(() => none)
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<ChatRecord>((resolve) => {
    timer = setTimeout(() => resolve(none), CHAT_RECORD_TIMEOUT_MS)
  })
  try {
    return await Promise.race([call, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function requestAgent(apiBase: string, request: AgentRequest): Promise<AgentResponse> {
  try {
    const response = await fetch(`${apiBase}/agent`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(request),
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(AGENT_TIMEOUT_MS) : undefined,
    })

    const payload = (await response.json().catch(() => null)) as Partial<AgentResponse> | null
    if (!payload || typeof payload.message !== "string") {
      return { ok: false, message: `The agent route returned an error (${response.status}). Check the designlayer terminal, then send again.` }
    }

    const ok = response.ok && payload.ok !== false
    return {
      ok,
      message: payload.message,
      handoffPath: payload.handoffPath,
      changeId: payload.changeId ?? null,
      runId: typeof payload.runId === "string" && payload.runId ? payload.runId : null,
      // A server from before the field said `ok` for a queued send, so a
      // missing word is "queued"; a refusal has no outcome at all.
      outcome: ok ? (OUTCOMES.includes(payload.outcome as AgentOutcome) ? payload.outcome : "queued") : undefined,
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error"
    return { ok: false, message: `Could not reach the agent. Check that designlayer is running, then send again (${detail}).` }
  }
}
