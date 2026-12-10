/**
 * What this editor's page last said about itself: the page it is on and what
 * is selected, for a coding agent that asks (`get_selection` in
 * `server/mcp-app.mjs`).
 *
 * The page reports, and the server only remembers. An agent's question
 * arrives at the MCP endpoint, which is usually another process (the start
 * screen serves it for every editor), and nothing on this side can reach into
 * a browser tab to ask what is selected in it. So the page says so when the
 * selection changes, in words it has already written for the brief, and the
 * endpoint reads the last report over this editor's own routes.
 *
 * In memory, one report, replaced whole. A report is about a document that is
 * open right now: the page clears it when it goes, and a restart forgets it,
 * which is right — an element selected before a reload is not selected after.
 * The report also carries what the designer has on the Changes tab and has
 * not sent (`unsent`: the next brief's items, for `list_unsent`).
 *
 * ## Commands, the other way
 *
 * The same distance stops an agent from acting on the page: nothing here can
 * reach into the tab. So the page asks. While an outside agent is attached it
 * keeps one long poll open (`poll`), and the MCP endpoint, in whichever
 * process serves it, queues a command here over this editor's routes
 * (`enqueue`) and waits for the page's answer (`waitFor`). One command:
 *
 *   queued   --a poll takes it-------------> taken
 *   queued   --COMMAND_LIFE_MS untaken-----> expired   (its waiters hear `expired`)
 *   taken    --the page answers------------> answered  (kept ANSWER_KEEP_MS for a late waiter)
 *   taken    --ANSWER_KEEP_MS unanswered---> dropped   (the page went away mid-command)
 *
 * At most one poll is open: a second one (a reload, a second tab) ends the
 * first with nothing, so a command is never taken by a page that is gone.
 */

/** A selection described at Forensic detail runs to a few kilobytes; this is far past one. */
const MAX_SELECTION = 16 * 1024

/** The unsent brief is the same markdown a send carries, capped as the queue caps one. */
const MAX_UNSENT_BRIEF = 64 * 1024
/** How long an untaken command waits for a page to poll. */
export const COMMAND_LIFE_MS = 60_000
/** How long a taken command waits for its answer, and an answer for a late waiter. Past a proposal's 120 s. */
export const ANSWER_KEEP_MS = 180_000
/** The longest a page's poll is held open. */
const POLL_MAX_MS = 25_000
const MAX_COMMANDS = 50
const MAX_COMMAND_BYTES = 32 * 1024

const cut = (value, limit) => (typeof value === "string" ? value.slice(0, limit) : "")
const count = (value) => (Number.isInteger(value) && value > 0 ? Math.min(value, 100_000) : 0)

/** Cut in bytes, as the queue cuts a brief (`truncate` in handoff.mjs). */
function cutBytes(value, limit) {
  if (typeof value !== "string") return ""
  const bytes = Buffer.from(value, "utf8")
  return bytes.byteLength <= limit ? value : bytes.subarray(0, limit).toString("utf8")
}

function unsentOf(value) {
  if (!value || typeof value !== "object") return null
  return { count: count(value.count), brief: cutBytes(value.brief, MAX_UNSENT_BRIEF) }
}

let commandSequence = 0

export function createHostState({ now = Date.now } = {}) {
  let state = null
  /**
   * Command entry union (oldest first):
   *   { phase: "queued", id, command, at, waiters }
   *   | { phase: "taken", id, command, at, takenAt, waiters }
   *   | { phase: "settled", id, command, at, answeredAt, answer }
   */
  const commands = new Map()
  /** The open poll's `finish`, or null. */
  let openPoll = null
  /** When a page last polled, so an enqueue can tell "no page" from "a page not asked yet". */
  let polledAt = null

  function settle(entry, answer) {
    if (entry.phase === "settled") return
    const waiters = entry.waiters
    commands.set(entry.id, { phase: "settled", id: entry.id, command: entry.command, at: entry.at, answeredAt: now(), answer })
    for (const waiter of [...waiters]) waiter(answer)
    waiters.clear()
  }

  function sweep() {
    const time = now()
    for (const entry of [...commands.values()]) {
      if (entry.phase === "queued" && time - entry.at >= COMMAND_LIFE_MS) {
        settle(entry, { expired: true })
        continue
      }
      if (entry.phase === "taken" && time - entry.takenAt >= ANSWER_KEEP_MS) {
        settle(entry, { expired: true })
        commands.delete(entry.id)
        continue
      }
      if (entry.phase === "settled" && time - entry.answeredAt >= ANSWER_KEEP_MS) {
        commands.delete(entry.id)
      }
    }
    while (commands.size > MAX_COMMANDS) {
      const oldestId = commands.keys().next().value
      const oldest = commands.get(oldestId)
      if (oldest && oldest.phase !== "settled") settle(oldest, { unknown: true })
      commands.delete(oldestId)
    }
  }

  function untaken() {
    sweep()
    return [...commands.values()].filter((entry) => entry.phase === "queued")
  }

  function hand(entries) {
    const time = now()
    for (const entry of entries) {
      commands.set(entry.id, { phase: "taken", id: entry.id, command: entry.command, at: entry.at, takenAt: time, waiters: entry.waiters })
    }
    return entries.map((entry) => ({ id: entry.id, ...entry.command }))
  }

  return {
    /** The last report, or null when no page is open here. */
    read() {
      return state
    },

    /**
     * Takes one report from the page. `{ closed: true }` is the page leaving.
     * Every field is cut to size and typed here, because the caller is a page
     * that also runs somebody else's app.
     */
    write(report) {
      if (!report || typeof report !== "object" || report.closed === true) {
        state = null
        return state
      }
      state = {
        updatedAt: now(),
        // The app's own address for the page, the one the designer knows.
        url: cut(report.url, 2048),
        path: cut(report.path, 2048),
        title: cut(report.title, 200),
        selected: count(report.selected),
        selection: cut(report.selection, MAX_SELECTION) || null,
        notes: count(report.notes),
        edits: count(report.edits),
        // The agent whose panel frames this page, when one does.
        host: cut(report.host, 80) || null,
        // What the next brief would carry, unsent; null from a page before it.
        unsent: unsentOf(report.unsent),
      }
      return state
    },

    /**
     * Queues one command for the page and answers its id. `command` is a plain
     * object with a `kind`; the page checks its shape again before it acts.
     */
    enqueue(command) {
      if (!command || typeof command !== "object" || typeof command.kind !== "string") return null
      if (Buffer.byteLength(JSON.stringify(command)) > MAX_COMMAND_BYTES) return null
      commandSequence += 1
      const id = `cmd-${commandSequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      const { id: _ignored, ...rest } = command
      commands.set(id, { phase: "queued", id, command: rest, at: now(), waiters: new Set() })
      sweep()
      if (openPoll) openPoll("normal")
      return id
    },

    /**
     * The page's answer for `id`, waiting up to `ms` for it: the answer, or
     * null when none came in time or `signal` aborted (the command stays, for
     * a later wait). `{ unknown: true }` for an id this editor does not hold.
     */
    waitFor(id, ms, signal = null) {
      sweep()
      const entry = commands.get(id)
      if (!entry) return Promise.resolve({ unknown: true })
      if (entry.phase === "settled") return Promise.resolve(entry.answer)
      if (signal?.aborted) return Promise.resolve(null)
      return new Promise((resolve) => {
        let finished = false
        const cleanup = () => {
          clearTimeout(timer)
          entry.waiters.delete(done)
          try {
            signal?.removeEventListener("abort", onAbort)
          } catch {
            /* best effort */
          }
        }
        const done = (answer) => {
          if (finished) return
          finished = true
          cleanup()
          resolve(answer)
        }
        const onAbort = () => done(null)
        const timer = setTimeout(() => done(null), Math.max(0, ms))
        entry.waiters.add(done)
        signal?.addEventListener("abort", onAbort, { once: true })
      })
    },

    /** The page answers one command. False for an id that is gone or already answered. */
    answer(id, result) {
      sweep()
      const entry = typeof id === "string" ? commands.get(id) : null
      if (!entry || entry.phase === "settled") return false
      settle(entry, result && typeof result === "object" ? result : { value: result ?? null })
      return true
    },

    /**
     * The page's long poll: the commands waiting now, or the first ones to
     * arrive within `ms`, or none. A second poll ends the first with none,
     * and so does `signal` (the page's request closed): a command is never
     * handed to a poll whose page can no longer hear it, and a signal abort
     * does not refresh `polledAt`.
     */
    poll(ms = POLL_MAX_MS, signal = null) {
      if (signal?.aborted) return Promise.resolve([])
      polledAt = now()
      if (openPoll) openPoll("replaced")
      const ready = untaken()
      if (ready.length > 0) return Promise.resolve(hand(ready))
      return new Promise((resolve) => {
        let ended = false
        const finish = (mode = "normal") => {
          if (ended) return
          ended = true
          clearTimeout(timer)
          try {
            signal?.removeEventListener("abort", onAbort)
          } catch {
            /* best effort */
          }
          if (openPoll === finish) openPoll = null
          if (mode !== "aborted") polledAt = now()
          resolve(mode === "normal" ? hand(untaken()) : [])
        }
        const onAbort = () => finish("aborted")
        const timer = setTimeout(() => finish("normal"), Math.min(Math.max(0, ms), POLL_MAX_MS))
        openPoll = finish
        signal?.addEventListener("abort", onAbort, { once: true })
      })
    },

    /** Whether a page is polling now, or polled within `withinMs`. */
    pageListening(withinMs = 5_000) {
      return openPoll !== null || (polledAt !== null && now() - polledAt < withinMs)
    },
  }
}
