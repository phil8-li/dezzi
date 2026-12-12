/**
 * Which agents the person lets the app start: the record behind an Agents
 * list, and the rows that list shows.
 *
 * An installed agent is connected until the person disconnects it, so
 * "Send to agent" still needs no setup. The record keeps only the exceptions:
 *
 *   agents.json   { "version": 1, "disconnected": ["jetski"] }
 *
 * plus two optional preferences the same record may hold: `sessionUrls`
 * (`{ [agentId]: template }`, see helpers.mjs `expandSessionUrlTemplate`) and
 * `projects` (extra absolute project folders).
 *
 * A missing, unreadable or malformed record reads as nothing disconnected,
 * never a throw: a lost record must not take Send to away. Only catalog ids
 * are read or written (catalog.mjs), in catalog order, so the record can
 * never name a program. This module starts no process; the check behind
 * Connect is the run registry's `probe`.
 *
 * ## Storage (pluggable)
 *
 * Every record function takes `where`: a file path (written whole,
 * atomically, 0600 in a 0700 folder) or a storage object
 *
 *   { read(): object | null, write(payload: object): void }
 *
 * whose `read` answers the raw record (or null) and whose `write` stores the
 * whole payload, so an app can keep the record in its own settings file.
 * `fileConnectionStorage(file)` is the file form as such an object.
 *
 * A row:
 *
 *   { id, name, state, command, version, needs }
 *
 *   state      when
 *   ---------  ------------------------------------------------------------
 *   connected  installed, and not disconnected
 *   off        installed, and disconnected by the person
 *   adapter    the agent's own CLI is found, its ACP adapter command is not
 *   missing    its command is not found
 *
 * `version` is what a passed check read from the agent's `initialize` answer
 * in this process, else null. `needs` is `{ cli, package }` for `adapter`,
 * else null.
 */

import fs from "node:fs"
import path from "node:path"

import { KNOWN_AGENTS } from "./catalog.mjs"
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, writeFileAtomic } from "./helpers.mjs"

export const CONNECTION_STATES = Object.freeze(["connected", "off", "missing", "adapter"])

const CATALOG_IDS = KNOWN_AGENTS.map((agent) => agent.id)
const MAX_SESSION_TEMPLATE = 512
const MAX_CUSTOM_PROJECTS = 50

/** Known catalog ids among `ids`, once each, in catalog order. */
function catalogIds(ids) {
  const wanted = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [])
  return CATALOG_IDS.filter((id) => wanted.has(id))
}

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

/** The record file as a storage object: `read` never throws, `write` throws what the file system threw. */
export function fileConnectionStorage(file) {
  return {
    read() {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"))
      } catch {
        return null
      }
    },
    write(payload) {
      // The folder a caller names may sit outside any private root, so it is made 0700 here and the file 0600.
      writeFileAtomic(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: PRIVATE_FILE_MODE, dirMode: PRIVATE_DIR_MODE })
    },
  }
}

const storageOf = (where) => (where && typeof where === "object" && typeof where.read === "function" ? where : fileConnectionStorage(where))

function readRawRecord(where) {
  let parsed
  try {
    parsed = storageOf(where).read()
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.version !== 1) return null
  return parsed
}

/** Optional session URL templates and extra project folders from the record. Never throws. */
export function readAgentPreferences(where) {
  const parsed = readRawRecord(where)
  if (!parsed) return { sessionUrls: {}, projects: [] }
  return {
    sessionUrls: cleanSessionUrls(parsed.sessionUrls),
    projects: cleanProjects(parsed.projects),
  }
}

/** The record, `{ disconnected: [id, …] }`. Never throws. */
export function readConnections(where) {
  const parsed = readRawRecord(where)
  if (!parsed) return { disconnected: [] }
  return { disconnected: catalogIds(parsed.disconnected) }
}

/** Writes the record; ids outside the catalog are dropped; kept preferences stay. Throws what the storage threw. */
export function writeConnections(where, { disconnected = [], sessionUrls = null, projects = null } = {}) {
  const record = { disconnected: catalogIds(disconnected) }
  const payload = { version: 1, ...record }
  const existing = sessionUrls === null || projects === null ? readAgentPreferences(where) : null
  const urls = cleanSessionUrls(sessionUrls === null ? existing?.sessionUrls : sessionUrls)
  const folders = cleanProjects(projects === null ? existing?.projects : projects)
  if (Object.keys(urls).length > 0) payload.sessionUrls = urls
  if (folders.length > 0) payload.projects = folders
  storageOf(where).write(payload)
  return record
}

/** Connects or disconnects one catalog agent in the record; answers the record. Throws on an id outside the catalog. */
export function setConnected(where, id, connected) {
  if (!CATALOG_IDS.includes(id)) throw new TypeError(`setConnected: unknown agent ${id}`)
  const now = readConnections(where)
  const has = now.disconnected.includes(id)
  if (connected ? !has : has) return now
  return writeConnections(where, { disconnected: connected ? now.disconnected.filter((other) => other !== id) : [...now.disconnected, id] })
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
