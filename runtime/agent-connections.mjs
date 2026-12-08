/**
 * Which agents the designer lets Dezzi start: the record behind the
 * start screen's Agents section, and the rows that section shows.
 *
 * An installed agent is connected until the designer disconnects it, so
 * "Send to agent" still needs no setup. The record keeps only the exceptions:
 *
 *   ~/.local/state/dezzi/agents.json   { "version": 1, "disconnected": ["jetski"] }
 *
 * A missing, unreadable or malformed file reads as nothing disconnected,
 * never a throw: a lost record must not take Send to away. Only catalog ids
 * are read or written (`runtime/agent-catalog.mjs`), in catalog order, so the
 * file can never name a program. It is written whole, atomically, 0600 in a
 * private folder. This module starts no process; the check behind Connect is
 * the run registry's `probe`, and the service (`runtime/agent-service.mjs`)
 * puts the two together.
 *
 * A row, as the start screen's `GET /api/agents` answers it:
 *
 *   { id, name, state, command, version, needs }
 *
 *   state      when
 *   ---------  ------------------------------------------------------------
 *   connected  installed, and not disconnected
 *   off        installed, and disconnected by the designer
 *   adapter    the agent's own CLI is found, its ACP adapter command is not
 *   missing    its command is not found
 *
 * `version` is what a passed check read from the agent's `initialize` answer
 * in this process, else null. `needs` is `{ cli, package }` for `adapter`,
 * else null.
 */

import fs from "node:fs"
import path from "node:path"

import { KNOWN_AGENTS } from "./agent-catalog.mjs"
import { PRIVATE_FILE_MODE, makePrivateDir, stateRoot, writeFileAtomic } from "./state-dir.mjs"

export const CONNECTION_STATES = Object.freeze(["connected", "off", "missing", "adapter"])

const CATALOG_IDS = KNOWN_AGENTS.map((agent) => agent.id)

/** Resolved per call: tests point HOME at a temp folder after this module loads. */
export function connectionsFile() {
  return path.join(stateRoot(), "agents.json")
}

/** Known catalog ids among `ids`, once each, in catalog order. */
function catalogIds(ids) {
  const wanted = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [])
  return CATALOG_IDS.filter((id) => wanted.has(id))
}

const MAX_SESSION_TEMPLATE = 512
const MAX_CUSTOM_PROJECTS = 50

function cleanSessionUrls(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== "string" || !key || typeof value !== "string") continue
    const trimmed = value.trim()
    if (trimmed && trimmed.length <= MAX_SESSION_TEMPLATE) out[key] = trimmed
  }
  return out
}

function cleanProjects(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (typeof item !== "string") continue
    const trimmed = item.trim()
    if (!trimmed || !path.isAbsolute(trimmed) || trimmed.includes("\0") || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= MAX_CUSTOM_PROJECTS) break
  }
  return out
}

function readRawRecord(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.version !== 1) return null
    return parsed
  } catch {
    return null
  }
}

/** Optional user-configured session URL templates and extra project folders from `agents.json`. Never throws. */
export function readAgentPreferences(file = connectionsFile()) {
  const parsed = readRawRecord(file)
  if (!parsed) return { sessionUrls: {}, projects: [] }
  return {
    sessionUrls: cleanSessionUrls(parsed.sessionUrls),
    projects: cleanProjects(parsed.projects),
  }
}

/** The record, `{ disconnected: [id, …] }`. Never throws. */
export function readConnections(file = connectionsFile()) {
  const parsed = readRawRecord(file)
  if (!parsed) return { disconnected: [] }
  return { disconnected: catalogIds(parsed.disconnected) }
}

/** Writes the record; ids outside the catalog are dropped. Preserves optional preferences if present. Throws what the file system threw. */
export function writeConnections(file, { disconnected = [], sessionUrls = null, projects = null } = {}) {
  const record = { disconnected: catalogIds(disconnected) }
  const payload = { version: 1, ...record }
  const existing = sessionUrls === null || projects === null ? readAgentPreferences(file) : null
  const urls = cleanSessionUrls(sessionUrls === null ? existing?.sessionUrls : sessionUrls)
  const folders = cleanProjects(projects === null ? existing?.projects : projects)
  if (Object.keys(urls).length > 0) payload.sessionUrls = urls
  if (folders.length > 0) payload.projects = folders
  // The seam a test names may sit outside the state root, where the writer
  // would not make the folder private or the file 0600 by itself.
  makePrivateDir(path.dirname(file))
  writeFileAtomic(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
  return record
}

/** Connects or disconnects one catalog agent in the record; answers the record. Throws on an id outside the catalog. */
export function setConnected(file, id, connected) {
  if (!CATALOG_IDS.includes(id)) throw new TypeError(`setConnected: unknown agent ${id}`)
  const now = readConnections(file)
  const has = now.disconnected.includes(id)
  if (connected ? !has : has) return now
  return writeConnections(file, { disconnected: connected ? now.disconnected.filter((other) => other !== id) : [...now.disconnected, id] })
}

/** The row of one detected agent (a `detectAgents` row, or a test table's). */
export function connectionRow(agent, record = { disconnected: [] }, versions = new Map()) {
  const adapter = agent.adapter ?? null
  let state = "missing"
  if (agent.installed) state = record.disconnected.includes(agent.id) ? "off" : "connected"
  else if (adapter?.cliFound) state = "adapter"
  const version = state === "connected" || state === "off" ? versions.get(agent.id) ?? null : null
  return {
    id: agent.id,
    name: agent.name ?? agent.id,
    state,
    command: agent.command,
    version: typeof version === "string" ? version : null,
    needs: state === "adapter" ? { cli: adapter.cli, package: adapter.package } : null,
  }
}

/**
 * Rows for every catalog agent, in catalog order, then any detected agent the
 * catalog does not know (a test table). A catalog agent missing from
 * `detected` is `missing`.
 */
export function connectionRows(detected = [], record = { disconnected: [] }, versions = new Map()) {
  const byId = new Map(detected.map((agent) => [agent.id, agent]))
  const rows = KNOWN_AGENTS.map((agent) =>
    connectionRow(byId.get(agent.id) ?? { ...agent, installed: false, adapter: agent.cli ? { cli: agent.cli, package: agent.package, cliFound: false } : null }, record, versions)
  )
  for (const agent of detected) if (!CATALOG_IDS.includes(agent.id)) rows.push(connectionRow(agent, record, versions))
  return rows
}
