/**
 * The ticket an agent's panel shows an editor before the editor talks to it.
 *
 * DesignLayer is an MCP App (`server/mcp-app.mjs`): a coding agent reads one
 * HTML document from the MCP endpoint and renders it beside its chat, and that
 * document frames a running editor. The editor then hands the frame around it
 * two things worth guarding — the designer's brief, on its way into the chat,
 * and what they have selected — and takes commands from it.
 *
 * The frame's origin proves nothing. A host renders the document on an origin
 * of its own choosing, new each time, often opaque, so the editor cannot name
 * it in advance, and any web page can frame an editor it guessed the port of.
 * So the document carries a ticket, minted when the MCP endpoint served it,
 * and the editor's server checks the ticket before the editor says a word. A
 * web page cannot get one: the endpoint refuses a browser (`server/mcp.mjs`),
 * and the ticket is in no file a page can read.
 *
 * ## Why an HMAC and not a list
 *
 * The endpoint and the editor are often two processes: the start screen
 * serves MCP for every editor it runs (`runtime/mcp-hub.mjs`). A list of
 * issued tickets would live in one of them and need a relay to the other on
 * every panel load, and it would be gone after a restart while a host that
 * cached the document still held a ticket from it. A signature over a secret
 * both can read needs neither: any DesignLayer process on this machine can
 * check any ticket, and one minted before a restart is still good.
 *
 * The secret is one small file in this machine's state folder, readable only
 * by the person, created by whichever process first needs it. It is read from
 * disk for every ticket and never kept in memory: a panel opens a few times a
 * day, and a process holding yesterday's secret after the folder was cleared
 * would mint tickets no other process accepts. Never throws: with no secret
 * there is no ticket, the editor still opens in the panel, and a send goes
 * through the queue as it does everywhere else.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { stateRoot, writeFileAtomic } from "../runtime/state-dir.mjs"

const TICKET_VERSION = "v1"
/**
 * A host may cache the document it read (the spec lets it), so a ticket has to
 * outlive a session. A month bounds one that leaked into a log or a backup.
 */
const TICKET_TTL_MS = 30 * 24 * 60 * 60 * 1000
const KEY_BYTES = 32
const KEY_PATTERN = /^[0-9a-f]{64}$/

/** Resolved per call: tests point HOME at a temp folder after this module loads. */
export function ticketKeyFile() {
  return path.join(stateRoot(), "app-bridge.key")
}

/** The secret a file holds, or null when it is absent or not one. */
function readKey(file) {
  try {
    const text = fs.readFileSync(file, "utf8").trim()
    return KEY_PATTERN.test(text) ? Buffer.from(text, "hex") : null
  } catch {
    return null
  }
}

/**
 * The secret, made if it is not there.
 *
 * Created with the exclusive flag, so two processes starting together cannot
 * each write their own and then sign with different ones: the second create
 * fails and reads the first's. A file that exists and is not a key (cut short
 * by a full disk) is replaced, since nothing signed with it can be checked.
 */
function ensureKey(file) {
  const existing = readKey(file)
  if (existing) return existing
  const fresh = crypto.randomBytes(KEY_BYTES)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${fresh.toString("hex")}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 })
    return fresh
  } catch (error) {
    if (error?.code !== "EEXIST") return null
  }
  const theirs = readKey(file)
  if (theirs) return theirs
  try {
    writeFileAtomic(file, `${fresh.toString("hex")}\n`, { mode: 0o600 })
    return fresh
  } catch {
    return null
  }
}

function sign(key, body) {
  return crypto.createHmac("sha256", key).update(body).digest("base64url")
}

/**
 * A ticket for one served document: `v1.<expiry>.<nonce>.<signature>`, or null
 * when this machine's state folder cannot hold the secret.
 */
export function mintTicket({ now = Date.now(), ttlMs = TICKET_TTL_MS } = {}) {
  const key = ensureKey(ticketKeyFile())
  if (!key) return null
  const expires = Math.floor((now + ttlMs) / 1000)
  const body = `${TICKET_VERSION}.${expires}.${crypto.randomBytes(9).toString("base64url")}`
  return `${body}.${sign(key, body)}`
}

/** Whether `ticket` is one this machine's DesignLayer minted and it has not expired. */
export function verifyTicket(ticket, { now = Date.now() } = {}) {
  if (typeof ticket !== "string" || ticket.length > 200) return false
  const parts = ticket.split(".")
  if (parts.length !== 4 || parts[0] !== TICKET_VERSION) return false
  const expires = Number(parts[1])
  if (!Number.isInteger(expires) || expires * 1000 <= now) return false
  const key = readKey(ticketKeyFile())
  if (!key) return false
  const expected = Buffer.from(sign(key, parts.slice(0, 3).join(".")))
  const given = Buffer.from(parts[3])
  return expected.length === given.length && crypto.timingSafeEqual(expected, given)
}
