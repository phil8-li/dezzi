/**
 * The start screen's MCP endpoint: shared by every editor it runs, and kept on
 * between apps.
 *
 * The supervisor runs several editors at once, one per app, and the MCP port is
 * one fixed number an agent's config names. Only one process can bind it, so
 * with each editor serving its own, "Send to agent" from every editor but the
 * first went nowhere. So while the start screen runs any editor, it serves the
 * endpoint itself, whatever the setting says, and every editor relays to it
 * (`editorsChanged`). Each queued change names its project root, so one agent
 * can tell the projects apart.
 *
 * When the last editor stops, the endpoint stays up until the screen closes. A
 * change sent just before an editor was stopped is still waiting for the agent,
 * and closing the port would drop it along with the agent's session.
 *
 * "Stay on between apps" is the older half: with it on, the screen serves from
 * boot, before any editor exists. Editors reach the endpoint through three
 * token-guarded start screen routes, plus two for change states (register a chat's send, read states) (see `runtime/start-screen.mjs`) by way of
 * `server/mcp-control.mjs`.
 *
 * It also holds the agent runs of every editor it started ("Send to" an agent
 * Dezzi starts itself): one agent service (`runtime/agent-service.mjs`)
 * over this hub's own queue, for the life of the screen, reached through the
 * token-guarded `/api/agent/*` routes (`agentRoute`). A run outlives the
 * editor that started it, the way the endpoint does; the agents end with the
 * screen (`close` kills them at once, synchronously, so an exit hook that
 * calls it leaves none behind). `changes` answers `run` beside each change a
 * run owns.
 *
 * The same service answers the start screen page's Agents section, through
 * two page routes that need no token (`agentConnections`, `connectAgent`):
 * which agents may be started, and Connect (a check, then the record) or
 * Disconnect. The page names an agent by catalog id only; nothing it sends is
 * run or used as a path.
 *
 * The setting lives here, in one small file outside any project: it belongs to
 * the machine's start screen, not to an app, and it has to be read before any
 * editor exists.
 *
 * ## The machine
 *
 * The endpoint is off, binding, hosting, or failed (off with a `reason`).
 * `host` and `letGo` are its only writers, and each bind carries the
 * `generation` it started in:
 *
 *   off, failed --boot (setting on) | editorsChanged(n > 0)--> binding
 *   failed      --status() read while editors run-----------> binding
 *                 (a read with a side effect, on purpose: see `status`)
 *   binding     --bound, generation still current-----------> hosting
 *   binding     --bound, a letGo or close came first--------> off (the new server is closed)
 *   binding     --bind failed-------------------------------> failed(reason)
 *   hosting     --stay(false), no editors | close-----------> off (pending handed back)
 *   hosting     --stay(false) with editors------------------> refused, still hosting
 *   any         --close--------------------------------------> off for good
 *
 * Without the generation, a `close` or a stay-off during a bind found no
 * server to close, and the bind then finished and served a port the setting
 * and the editors both said was off.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { DEFAULT_CONFIG } from "../config.mjs"
import { writeFileAtomic } from "./state-dir.mjs"
import { createEditorDirectory } from "../server/editor-directory.mjs"
import { CHANGE_ID, CHANGE_IDS_REFUSAL, changeStateView, createHandoffQueue, parseChangeIds } from "../server/handoff.mjs"
import { httpError as refusal } from "./http-error.mjs"
import { closeEndpoint, openEndpoint } from "../server/mcp.mjs"
import { createMcpApp } from "../server/mcp-app.mjs"
import { createAgentService } from "./agent-service.mjs"
import { listEditors } from "./editor-registry.mjs"
import { nativeRoot } from "./run-checkpoint.mjs"

const UNKNOWN_ROOT = "No editor runs for that project folder, so the start screen will not act on it."
const OTHER_ROOT = "This editor's token is for another project folder, so the start screen will not act on that one."
const SHARED_STAY = "Another project's editor or changes use this MCP address, so it stays on."
const AGENT_BODY = "Send { id, connected } to connect or disconnect an agent."

/*
 * A token minted for an editor that has not published itself to the registry
 * yet (its dev server is still compiling) is kept this long before a prune may
 * drop it. Past it, a token whose folder no editor runs for is gone.
 */
const TOKEN_GRACE_MS = 5 * 60_000
/** How often a token check may also prune the map: a prune reads the registry. */
const PRUNE_EVERY_MS = 30_000
const TOKEN_PATTERN = /^[0-9a-f]{48}$/
/** More editors than any one machine runs: a longer file is not one this screen wrote. */
const MAX_KEPT_TOKENS = 256

const newToken = () => randomBytes(24).toString("hex")
const digest = (value) => createHash("sha256").update(String(value)).digest()
/** Compared as digests, so the time a refusal takes says nothing about how much of a token matched. */
const sameToken = (presented, known) => timingSafeEqual(digest(presented), digest(known))

/** Long enough for an editor to let the port go; see `openEndpoint`. */
const MOVE_RETRY_MS = 1500

/** Beside the editor registry, in the per-user state this package already keeps. */
function mcpSettingsFile() {
  return path.join(os.homedir(), ".local", "state", "dezzi", "mcp.json")
}

export function createMcpHub({
  port = DEFAULT_CONFIG.ports.mcp,
  file = mcpSettingsFile(),
  isLocalRequest,
  log = console.log,
  /**
   * Where this start screen is, once it is listening. The agent's panel shows
   * the screen when no app is open yet, so the designer can choose one there
   * (server/mcp-app.mjs).
   */
  startScreenUrl = () => null,
  /** For tests: a fixed agent table and registry options for the agent service. */
  agents = null,
  agentRuns = {},
  agentEnv = process.env,
  /** For tests: the connected-agents record (runtime/local-agents/connections.mjs); by default the state folder's. */
  agentConnectionsFile = null,
  /**
   * The start screen's own app operations (list, archive, restore), which
   * the chore tools call (`server/mcp-app.mjs`). The screen builds them; a
   * hub without them refuses those tools as an editor's endpoint does.
   */
  chores = null,
  /**
   * The project roots an editor on this machine runs for: the only roots the
   * token's holder may start, read, stop, answer or undo a run in. By default
   * the live editor registry (`runtime/editor-registry.mjs`), which every
   * editor this screen starts publishes itself to. The token sits in each
   * editor's environment, so one leak must not reach every folder on disk.
   */
  projectRoots = () => listEditors().map((entry) => entry.projectRoot),
  /**
   * Where the editor tokens are kept between start screens, beside the
   * setting file: an editor outlives the screen that started it (one joined
   * from a terminal, or a screen restarted under it), and it keeps the token it
   * was started with.
   */
  tokenFile = path.join(path.dirname(file), "hub-tokens.json"),
  now = Date.now,
} = {}) {
  /*
   * Two kinds of token. The screen's own (`token`) never leaves this process:
   * the screen's chores and in-process tools use it, and it reaches any folder
   * an editor runs for, as the one shared token did. Each editor gets its own,
   * bound to its project folder (`mintEditorToken`), so a token read out of
   * one editor's environment acts on that folder and no other.
   */
  const token = newToken()
  /** token -> { root (nativeRoot), mintedAt, editor (the screen's editor id, or null) } */
  const editorTokens = loadTokens()
  let prunedAt = 0
  const queue = createHandoffQueue()
  /** The editor as an MCP App, over every editor on this machine. */
  const app = createMcpApp({ directory: createEditorDirectory({ startScreenUrl }), chores })
  /**
   * Single discriminated endpoint lifecycle union:
   *   { kind: "off" }
   *   | { kind: "binding", ticket: number, promise: Promise<void> }
   *   | { kind: "hosting", server: object }
   *   | { kind: "failed", reason: string }
   *   | { kind: "closed" }
   */
  let endpoint = { kind: "off" }
  /** Bumped by every `letGo`; a bind that finishes under an older one closes itself. */
  let generation = 0
  /** Live editors (starting or ready), as the start screen last reported. */
  let editors = 0
  /**
   * Set at boot when editors of the screen before kept their tokens: they
   * relay here though this screen started none of them, so the endpoint is
   * served for them as for its own (`boot`, `status`). Cleared by a stay-off.
   */
  let carried = false
  /** The runs of every editor this screen started; see the top of this file. */
  const service = createAgentService({
    queue,
    endpoint: () => (endpoint.kind === "hosting" ? `http://127.0.0.1:${port}/mcp` : null),
    env: agentEnv,
    agents,
    runs: agentRuns,
    connectionsFile: agentConnectionsFile,
    log,
  })

  /** Whether `root` is one an editor on this machine runs for; see `projectRoots`. */
  function knownRoot(root) {
    const wanted = nativeRoot(root)
    if (!wanted) return false
    let roots
    try {
      roots = [...(projectRoots() ?? [])]
    } catch {
      return false
    }
    return roots.some((known) => typeof known === "string" && known && nativeRoot(known) === wanted)
  }

  /*
   * Which folder a token's root names right now, as `dev:ino`, or null when
   * that path is no longer a plain folder that is its own real path. A token
   * holds the identity of the folder it was minted for: if the folder is
   * replaced by a link to another project, or by another folder moved into
   * its place, the same path names something else, and the token must not
   * follow it there (security review B2). The root is never re-resolved into
   * a new answer; it is only checked to still be what it was.
   */
  function folderIdentity(root) {
    try {
      const stat = fs.lstatSync(root)
      if (!stat.isDirectory() || fs.realpathSync.native(root) !== root) return null
      return `${stat.dev}:${stat.ino}`
    } catch {
      return null
    }
  }

  /** The scopes `resolveToken` handed out, and the folder identity each was minted for. */
  const scopeIdentity = new WeakMap()

  /*
   * The kept map, or an empty one. A file another account could have written
   * or read (group or other bits, another owner, a symlink) is not trusted:
   * its tokens would be ones somebody else knows.
   */
  function loadTokens() {
    const map = new Map()
    let fd = null
    try {
      // Opened once, without following a link, and checked through that one
      // handle: a check by path and a read by path can meet two files.
      fd = fs.openSync(tokenFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || (stat.mode & 0o077) !== 0) return map
      if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return map
      const saved = JSON.parse(fs.readFileSync(fd, "utf8"))
      for (const entry of Array.isArray(saved?.editors) ? saved.editors.slice(-MAX_KEPT_TOKENS) : []) {
        if (!TOKEN_PATTERN.test(entry?.token ?? "") || typeof entry.root !== "string" || !path.isAbsolute(entry.root)) continue
        const mintedAt = Number.isFinite(entry.mintedAt) ? entry.mintedAt : 0
        // A file from before identities were kept: the folder as it is now,
        // which is what the old screen trusted too.
        const identity = typeof entry.identity === "string" ? entry.identity : folderIdentity(entry.root)
        if (!identity) continue
        // The editor ids belonged to the screen that wrote the file.
        map.set(entry.token, { root: entry.root, identity, mintedAt, editor: null })
      }
    } catch {
      // No file yet, a link, or one that does not parse: no editor to honour.
    } finally {
      if (fd !== null) fs.closeSync(fd)
    }
    return map
  }

  /** Tokens explicitly removed by this process so a read-merge-write does not revive them. */
  const removedTokens = new Set()
  const tokenLockPath = `${tokenFile}.lock`
  const LOCK_STALE_MS = 5_000
  const LOCK_WAIT_MS = 500
  const lockSleepBuf = new Int32Array(new SharedArrayBuffer(4))

  function withTokenLock(fn) {
    const nonce = randomBytes(12).toString("hex")
    const payload = JSON.stringify({ pid: process.pid, nonce, at: Date.now() })
    const tryLock = () => {
      try {
        fs.mkdirSync(path.dirname(tokenLockPath), { recursive: true, mode: 0o700 })
        fs.writeFileSync(tokenLockPath, payload, { flag: "wx", mode: 0o600 })
        return true
      } catch (error) {
        if (error?.code === "EEXIST") return false
        throw error
      }
    }
    const readLock = () => {
      try {
        return JSON.parse(fs.readFileSync(tokenLockPath, "utf8"))
      } catch {
        return null
      }
    }
    const release = () => {
      const held = readLock()
      if (held && held.nonce === nonce) {
        try {
          fs.unlinkSync(tokenLockPath)
        } catch {
          /* already gone */
        }
      }
    }
    let locked = tryLock()
    const deadline = Date.now() + LOCK_WAIT_MS
    while (!locked && Date.now() < deadline) {
      try {
        const stat = fs.statSync(tokenLockPath)
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          const held = readLock()
          if (!held || held.nonce !== nonce) {
            try {
              fs.unlinkSync(tokenLockPath)
            } catch {
              /* raced */
            }
          }
        }
      } catch {
        /* lock vanished */
      }
      locked = tryLock()
      if (!locked) Atomics.wait(lockSleepBuf, 0, 0, 10)
    }
    if (!locked) return false
    try {
      fn()
      return true
    } finally {
      release()
    }
  }

  function saveTokens() {
    try {
      const wrote = withTokenLock(() => {
        const merged = loadTokens()
        for (const value of removedTokens) merged.delete(value)
        for (const [value, entry] of editorTokens) merged.set(value, entry)
        const entries = [...merged.entries()]
          .sort((a, b) => (a[1].mintedAt || 0) - (b[1].mintedAt || 0))
          .slice(-MAX_KEPT_TOKENS)
        const editors = entries.map(([value, entry]) => ({ token: value, root: entry.root, identity: entry.identity, mintedAt: entry.mintedAt }))
        writeFileAtomic(tokenFile, `${JSON.stringify({ editors })}\n`, { mode: 0o600 })
        removedTokens.clear()
      })
      if (!wrote) log("[dezzi] could not save the editor tokens (token store lock busy)")
    } catch (error) {
      log(`[dezzi] could not save the editor tokens (${error.message})`)
    }
  }

  /*
   * Drops each token whose folder no live editor runs for, once it is past its
   * grace. A token the screen minted for an editor it still runs is kept until
   * the screen forgets it (`forgetEditorTokens`).
   */
  function pruneTokens() {
    prunedAt = now()
    let live
    try {
      live = new Set([...(projectRoots() ?? [])].filter((root) => typeof root === "string" && root).map(nativeRoot))
    } catch {
      return
    }
    let changed = false
    for (const [value, entry] of editorTokens) {
      if (entry.editor !== null || live.has(entry.root) || now() - entry.mintedAt < TOKEN_GRACE_MS) continue
      editorTokens.delete(value)
      removedTokens.add(value)
      changed = true
    }
    if (changed) saveTokens()
  }
  if (editorTokens.size > 0) pruneTokens()

  /**
   * What a presented token may act on: `{ root: null }` for the screen's own
   * (any folder an editor runs for), `{ root }` for an editor's, or null for
   * a token this screen does not know.
   */
  function resolveToken(presented) {
    if (typeof presented !== "string" || presented.length === 0) return null
    if (sameToken(presented, token)) return { root: null }
    if (now() - prunedAt >= PRUNE_EVERY_MS) pruneTokens()
    let found = null
    // Every entry is compared, so the answer takes as long whichever matched.
    for (const [value, entry] of editorTokens) if (sameToken(presented, value) && !found) found = entry
    if (!found) return null
    const scope = { root: found.root }
    scopeIdentity.set(scope, found.identity)
    return scope
  }

  /*
   * An editor's scope, refused unless its folder is still the very folder the
   * token was minted for. A scope not handed out by `resolveToken` has no
   * identity and is refused too.
   */
  function checkScope(scope) {
    const identity = scopeIdentity.get(scope)
    if (!identity || folderIdentity(scope.root) !== identity) throw refusal(UNKNOWN_ROOT, 403)
  }

  /**
   * The folder a request from `scope` acts on. The screen's own token acts on
   * what it names; an editor's acts on its own folder, and naming another is
   * refused.
   *
   * An editor's answer is always the folder the token was minted for, never
   * the path the caller sent: that path could be a link the caller re-points
   * at another project between this check and the run that uses it.
   */
  function scopedRoot(scope, asked) {
    const named = typeof asked === "string" && asked ? asked : null
    if (!scope?.root) return named
    checkScope(scope)
    if (named && nativeRoot(named) !== scope.root) throw refusal(OTHER_ROOT, 403)
    return scope.root
  }

  /** An editor's own folder, checked as `scopedRoot` checks it and still run by a live editor. */
  function liveScope(scope) {
    if (!scope?.root) return
    checkScope(scope)
    if (!knownRoot(scope.root)) throw refusal(UNKNOWN_ROOT, 403)
  }

  /** Whether the queued change `entry` belongs to `root` (a native root). One with no folder belongs to none. */
  const ofRoot = (entry, root) => typeof entry?.projectRoot === "string" && entry.projectRoot !== "" && nativeRoot(entry.projectRoot) === root

  function readSetting() {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"))?.stayBetweenApps === true
    } catch {
      return false
    }
  }

  function writeSetting(on) {
    try {
      writeFileAtomic(file, `${JSON.stringify({ stayBetweenApps: on })}\n`)
    } catch (error) {
      log(`[dezzi] could not save the MCP setting (${error.message})`)
    }
  }

  async function host(retryMs) {
    // A bind from before the last `letGo` is finishing only to close itself:
    // wait it out rather than share its refusal.
    while (endpoint.kind === "binding" && endpoint.ticket !== generation) await endpoint.promise.catch(() => {})
    if (endpoint.kind === "hosting") return
    if (endpoint.kind === "closed") throw refusal("The start screen is closing.", 409)
    if (endpoint.kind === "binding") return endpoint.promise
    const ticket = generation
    const lastReason = endpoint.kind === "failed" ? endpoint.reason : null
    let selfPromise
    selfPromise = (async () => {
      let bound
      try {
        // A change a run of this hub owns reports itself; update_change leaves it be.
        bound = await openEndpoint({ queue, isLocalRequest, port, retryMs, app, runOwns: (id) => service.changes([id]).has(id) })
      } catch (error) {
        const message = error?.code === "EADDRINUSE" ? `Another program is using port ${port}.` : error.message
        if (endpoint.kind === "binding" && endpoint.promise === selfPromise) {
          endpoint = { kind: "failed", reason: message }
        }
        throw refusal(message, 409)
      }
      if (ticket !== generation || endpoint.kind === "closed") {
        // Turned off, or closed, while the port was being bound.
        await closeEndpoint(bound, queue)
        throw refusal("MCP was turned off while it was starting.", 409)
      }
      endpoint = { kind: "hosting", server: bound }
      log(`[dezzi] MCP http://127.0.0.1:${port}/mcp — shared by every app you start here`)
    })()
    endpoint = { kind: "binding", ticket, promise: selfPromise, lastReason }
    await selfPromise
  }

  /** Closes the endpoint, or the bind in flight, and hands back the changes still waiting in it. */
  async function letGo({ closing = false } = {}) {
    generation += 1
    const current = endpoint.kind === "hosting" ? endpoint.server : null
    endpoint = closing || endpoint.kind === "closed" ? { kind: "closed" } : { kind: "off" }
    if (current) await closeEndpoint(current, queue)
    // Every change, settled ones too: the editor that takes the port answers
    // the page's state reads for them from now on.
    return queue.handOff()
  }

  /**
   * What an editor reads, and the moment the hub tries the port again.
   *
   * The count changes only when an editor starts or stops, so a bind that lost
   * to a briefly busy port would otherwise stay lost until the next one did.
   * Editors in a supervised session never bind the port themselves, so without
   * this retry every one of them would report MCP as off for good. Each read
   * starts at most one quick attempt, and `starting` tells the editor to wait
   * for it.
   */
  function status(scope = null) {
    if (scope?.root) checkScope(scope)
    if ((editors > 0 || carried) && (endpoint.kind === "off" || endpoint.kind === "failed")) {
      // Not logged: editors read status every few seconds, and `reason` carries it.
      host(0).catch(() => {})
    }
    const hosting = endpoint.kind === "hosting"
    return {
      hosting,
      // About to host: an editor booting now waits for it rather than racing
      // the screen for the port.
      starting: endpoint.kind === "binding",
      // Editors share it, so no one editor may take it back.
      shared: editors > 0,
      editors,
      url: hosting ? `http://127.0.0.1:${port}/mcp` : null,
      port: hosting ? port : null,
      reason: endpoint.kind === "failed" ? endpoint.reason : endpoint.kind === "binding" ? endpoint.lastReason : null,
      ...queue.snapshot(),
      // An editor's count is of its own folder's changes: the others' are not its business.
      ...(scope?.root ? { pending: queue.list("pending").filter((entry) => ofRoot(entry, scope.root)).length } : {}),
    }
  }

  return {
    token,

    /**
     * A token for one editor this screen starts (or one an embedder joins to
     * it), bound to `projectRoot`'s real folder. `editor` is the screen's id
     * for it: the token is dropped when that editor ends. Kept on disk so a
     * screen started again still accepts it.
     */
    mintEditorToken(projectRoot, { editor = null } = {}) {
      const root = nativeRoot(projectRoot)
      if (!root || !path.isAbsolute(root)) throw new Error("An editor token needs the editor's project folder.")
      // Bound at mint time to the folder's real path and identity.
      const identity = folderIdentity(root)
      if (!identity) throw new Error("An editor token needs the editor's project folder.")
      const value = newToken()
      removedTokens.delete(value)
      editorTokens.set(value, { root, identity, mintedAt: now(), editor: editor === null ? null : String(editor) })
      saveTokens()
      return value
    },

    /** Drops the tokens minted for the screen's editor `editor`, which has ended. */
    forgetEditorTokens(editor) {
      let changed = false
      for (const [value, entry] of editorTokens) {
        if (entry.editor === null || entry.editor !== String(editor)) continue
        editorTokens.delete(value)
        removedTokens.add(value)
        changed = true
      }
      if (changed) saveTokens()
    },

    resolveToken,

    get hosting() {
      return endpoint.kind === "hosting"
    },

    /** Serve from the start, when the setting was left on. Never throws. */
    async boot() {
      /*
       * An editor kept from the screen before (its token survived the prune
       * above) relays to this one at once, so the endpoint is served for it
       * as it was, whatever the setting says. The retry covers the old
       * screen still letting the port go.
       */
      carried = editorTokens.size > 0
      if (!readSetting() && !carried) return
      try {
        await host(readSetting() ? 0 : MOVE_RETRY_MS)
      } catch (error) {
        log(`[dezzi] MCP not on between apps (${error.message}) — the start screen tries again when an app starts`)
      }
    },

    status,

    /**
     * The start screen's count of live editors, starting or ready.
     *
     * Any editor at all means the screen hosts, so every one of them reaches the
     * same endpoint. Back at zero it keeps hosting; see the top of this file.
     * The retry covers an editor from before this screen still letting the
     * port go. Never throws: a port another program holds is logged, each
     * editor then reports MCP as not running with the reason, and the next
     * editor status read tries again (`status`).
     */
    async editorsChanged(count) {
      editors = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
      if (editors === 0 || endpoint.kind === "hosting" || endpoint.kind === "closed") return
      try {
        await host(MOVE_RETRY_MS)
      } catch (error) {
        log(`[dezzi] MCP not started (${error.message})`)
      }
    },

    /**
     * One send from an editor, read and pushed the way `mcp-control` does it
     * locally. A change that already has an id — one the editor queued before
     * it knew this screen hosts — keeps it.
     */
    push(input, scope = null) {
      if (endpoint.kind !== "hosting") throw refusal("MCP isn’t on between apps right now.", 409)
      liveScope(scope)
      if (scope?.root) input = { ...input, projectRoot: scopedRoot(scope, input?.projectRoot) }
      const waiting = queue.waiting
      const listening = queue.endpointListening
      let id
      // An id the queue would mint keeps it (adopt reads the change like a
      // push); any other id is a new change.
      if (typeof input?.id === "string" && CHANGE_ID.test(input.id) && !queue.get(input.id)) {
        queue.adopt([input])
        id = input.id
      } else {
        id = queue.push(input).id
      }
      return { id, waiting, listening }
    },

    /**
     * A send the agent's panel put into its chat, registered so that chat's
     * agent can resolve it by id (`queue.register`). Refused like `push` when
     * the port is not served here: nothing could resolve it.
     */
    register(input, scope = null) {
      if (endpoint.kind !== "hosting") throw refusal("MCP isn’t on between apps right now.", 409)
      liveScope(scope)
      if (scope?.root) input = { ...input, projectRoot: scopedRoot(scope, input?.projectRoot) }
      return { id: queue.register(input ?? {}).id }
    },

    /**
     * The state of each change an editor's page asks about, in its order, from
     * the `ids` query value. An id this queue does not hold is "unknown".
     * With `root` (the editor's project folder), a change of another project
     * is "unknown" too, and a run of another project is not shown: one
     * editor's page cannot read another project's runs by guessing ids. A
     * root no editor runs for is refused, as on the agent routes.
     */
    changes(raw, root = null, scope = null) {
      const ids = parseChangeIds(raw)
      if (!ids) throw refusal(CHANGE_IDS_REFUSAL, 400)
      root = scopedRoot(scope, root)
      if (root !== null && !knownRoot(root)) throw refusal(UNKNOWN_ROOT, 403)
      const folder = root === null ? null : nativeRoot(root)
      const owned = service.changes(ids, root)
      // A change with no folder belongs to no editor's scope, as in `ofRoot`.
      const ofScope = (id) => !folder || ofRoot(queue.get(id), folder)
      return { changes: queue.states(ids).map((view) => owned.get(view.id) ?? (ofScope(view.id) ? view : changeStateView(view.id))) }
    },

    /**
     * One `/api/agent/*` route for an editor this screen started: `name` and
     * the query or body as `input`. Answers `[status, body]`. The project root
     * is the editor's own (it sends its config's), so a run of another
     * project is unknown here.
     */
    async agentRoute(name, input = {}, scope = null) {
      const asked = typeof input.root === "string" ? input.root : typeof input.projectRoot === "string" ? input.projectRoot : null
      let root
      try {
        root = scopedRoot(scope, asked)
      } catch (error) {
        return [error.statusCode ?? 403, { error: error.message }]
      }
      if (name !== "agents" && root && !knownRoot(root)) return [403, { error: UNKNOWN_ROOT }]
      switch (name) {
        case "agents": {
          const agents = await service.agents().catch(() => [])
          const probeAgentId = typeof input.options === "string" && input.options ? input.options : null
          if (!root && !probeAgentId) return [200, { agents }]
          let options
          let projects
          if (probeAgentId) {
            // Probe options first so any embedded harness server's project list is cached before reading projects.
            options = await service.options(null, { probeAgentId }).catch(() => ({}))
            projects = root ? await service.projects(root).catch(() => ({})) : {}
          } else {
            ;[projects, options] = await Promise.all([
              root ? service.projects(root).catch(() => ({})) : Promise.resolve({}),
              service.options(null, { probeAgentId: null }).catch(() => ({})),
            ])
          }
          return [200, { agents, projects, options }]
        }
        case "start": {
          const change = input.change && typeof input.change === "object" ? input.change : {}
          const answer = await service.start({
            projectRoot: root,
            // The change is queued for the run's folder, whatever folder it names.
            change: root ? { ...change, projectRoot: root } : change,
            agentId: input.agentId,
            policy: input.policy ?? "edits",
            session: input.session ?? "new",
            project: input.project ?? null,
            group: input.group ?? null,
            configOptions: input.configOptions ?? null,
            prompt: typeof input.change?.prompt === "string" ? input.change.prompt : "",
            brief: typeof input.change?.brief === "string" ? input.change.brief : "",
            items: Array.isArray(input.items) ? input.items : [],
          })
          const { status = 200, ...body } = answer
          return [status, body]
        }
        case "changes": {
          const ids = parseChangeIds(input.ids)
          if (!ids || !root) return [400, { error: CHANGE_IDS_REFUSAL }]
          return [200, { changes: [...service.changes(ids, root).values()] }]
        }
        case "run": {
          const view = service.runLog(input.id, root)
          return view ? [200, { run: view }] : [404, { error: "No run with that id is known here." }]
        }
        case "stop":
          return [200, service.stop(input.id, root)]
        case "permission":
          return [200, service.answer(input.id, root, input.requestId, input.optionId === null ? null : String(input.optionId ?? ""))]
        case "reply": {
          const { status = 200, ...body } = await service.reply(input.id, root, typeof input.text === "string" ? input.text : "")
          return [status, body]
        }
        case "undo": {
          const { status = 200, ...body } = await service.undo(input.id, root, { partial: input.partial === true })
          return [status, body]
        }
        default:
          return [404, { error: "No such agent route." }]
      }
    },

    /** `GET /api/agents` of the start screen page: a row per catalog agent (runtime/local-agents/connections.mjs). */
    async agentConnections() {
      return { agents: await service.connections().catch(() => []) }
    },

    /**
     * `POST /api/agents` of the start screen page, `{ id, connected }` and
     * nothing else. Answers `[status, body]`: 200 `{ ok, agent }`, else
     * `{ error }` and, once the id is known, the agent's row.
     */
    async connectAgent(body) {
      const valid =
        body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).every((key) => key === "id" || key === "connected") && typeof body.id === "string" && typeof body.connected === "boolean"
      if (!valid) return [400, { error: AGENT_BODY }]
      const answer = body.connected ? await service.connect(body.id) : await service.disconnect(body.id)
      if (answer.ok) return [200, { ok: true, agent: answer.agent }]
      return [answer.status ?? 500, answer.agent ? { error: answer.message, agent: answer.agent } : { error: answer.message }]
    },

    /** Runs a start-screen chore (detect commands, archive branch, etc.) on the connected local AI harness. */
    runChore(options) {
      return service.runChore(options)
    },

    /** Reads one start-screen chore run's state. */
    choreView(runId) {
      return service.choreView(runId)
    },

    /** For tests: the agent service this hub holds. */
    get agentService() {
      return service
    },

    /**
     * Turns the setting on or off, moving the endpoint with it.
     *
     * On takes the port (the editor has just let it go) and the changes the
     * editor still had waiting; the setting is saved only once the port is
     * ours. Off saves at once, lets the port go and hands the waiting changes
     * back for the editor to serve. Off is refused while editors share the
     * endpoint: moving it into one of them would cut off the rest.
     */
    async stay(on, pending = [], scope = null) {
      liveScope(scope)
      if (!on && editors > 0) {
        throw refusal("Every app you start from the start screen shares this MCP address, so it stays on.", 409)
      }
      if (on && scope?.root) {
        /*
         * An editor hands over its own changes only: each is put in its
         * folder, and an id the queue already holds for another folder is
         * not overwritten, since that would forge or take another project's
         * change.
         */
        pending = pending.map((entry) => (entry && typeof entry === "object" ? { ...entry, projectRoot: scopedRoot(scope, entry.projectRoot) } : entry))
        for (const entry of pending) {
          const held = typeof entry?.id === "string" ? queue.get(entry.id) : null
          if (held && !ofRoot(held, scope.root)) throw refusal(OTHER_ROOT, 403)
        }
      }
      if (!on && scope?.root) {
        /*
         * Off closes the one endpoint every project shares and hands every
         * change back to the caller. An editor may do that only when it is
         * the one project here: no other folder runs an editor, and no
         * change of another folder waits in the queue.
         */
        let roots
        try {
          roots = [...(projectRoots() ?? [])].filter((known) => typeof known === "string" && known).map(nativeRoot)
        } catch {
          roots = null
        }
        if (!roots || roots.some((known) => known !== scope.root) || queue.list("all").some((entry) => !ofRoot(entry, scope.root))) {
          throw refusal(SHARED_STAY, 409)
        }
      }
      if (on) {
        await host(MOVE_RETRY_MS)
        queue.adopt(pending)
        writeSetting(true)
        return status()
      }
      writeSetting(false)
      carried = false
      const handed = await letGo()
      return { ...status(), handed }
    },

    close() {
      // First and synchronously: this runs from exit hooks, which cannot wait.
      service.close({ immediate: true })
      return letGo({ closing: true })
    },
  }
}
