/**
 * The queue between the designer's button and the coding agent's turn loop.
 *
 * An MCP server cannot push work to an agent. The complete set of messages a
 * server may send a client — `ServerRequestSchema` / `ServerNotificationSchema`
 * in the protocol — contains no "here is a task, go do it": there is ping,
 * elicitation, roots, task bookkeeping, and notifications about lists going
 * stale. Nothing starts a turn. An agent's loop runs when a human types, or
 * while a tool call it made has not yet returned.
 *
 * So a one-click handoff is not a push. It is a pull that was already parked:
 * the agent calls a tool that blocks, the designer clicks, the tool returns.
 * This module is the thing in the middle — the only shared state between the
 * HTTP route the button posts to and the MCP tool the agent is sitting inside.
 *
 * It is deliberately in-memory. The durable record of a request is the markdown
 * file `writeHandoff` already writes under `<stateDir>/requests/`; this queue is
 * the *trigger*, and a trigger that outlives the process it was meant to wake is
 * worse than no trigger at all — an agent attaching tomorrow would be handed a
 * change the designer made yesterday against source that has since moved.
 */

/*
 * ## The words, in one place
 *
 * A change's `status` is one of `CHANGE_STATUSES`; `resolve_change` takes one
 * of `RESOLUTIONS`. The two vocabularies meet at one point: resolution
 * "applied" files the change as status "resolved", "rejected" as "rejected",
 * and "forwarded" as "taken". `list_changes` filters by status, and also takes
 * "applied" and "forwarded" as the aliases an agent reaches for after writing
 * them (`statusFilter`).
 *
 * "pending" means in the queue, to be handed out by the next wait, even after
 * a wait has handed it out once (`deliveredAt` then says when). "taken" means
 * an agent session has the change and it is NOT in the queue: a wait never
 * returns it and it never counts as pending. A chat send is born taken (the
 * chat already has the brief), and a change whose waiting agent only started a
 * new session for it becomes taken by resolution "forwarded".
 *
 *   (send)   --push---------------------> pending
 *   (chat)   --register-----------------> taken    (deliveredAt at birth)
 *   pending  --wait hands it out--------> pending  (deliveredAt, first time only)
 *   pending  --update_change------------> pending  (deliveredAt: an agent reported work on it)
 *   pending  --resolve_change forwarded-> taken
 *   pending, taken --resolve_change applied---> resolved
 *   pending, taken --resolve_change rejected--> rejected
 *   resolved / rejected --resolve_change--> any of the three (the last call wins)
 *   any      --201st newer push---------> gone, remembered as "evicted"
 *   any      --endpoint moves away------> gone here, remembered as "moved";
 *                                          the other process adopts it, same id
 *
 * What the designer sees is the change's STATE (`changeState`), one of
 * `CHANGE_STATES`, read from the status and `deliveredAt`:
 *
 *   pending, never handed out   -> sent
 *   pending, handed out | taken -> working
 *   resolved                    -> done
 *   rejected                    -> rejected
 *   not held here               -> unknown   (a restart, or an eviction)
 *
 * An agent may resolve with per-item `results` (`item` is the N of the
 * brief's `### N.` heading); an item without one takes the change's
 * resolution. A later resolve replaces them.
 *
 * The endpoint that serves this queue is in one of `ENDPOINT_STATES`:
 *
 *   never-bound --markEndpointListening--> listening
 *   listening   --release----------------> draining   (parked waits end empty)
 *   draining    --markEndpointStopped----> stopped
 *   stopped     --markEndpointListening--> listening  (the endpoint came back)
 *
 * A wait asked for while draining or stopped answers at once, empty: its
 * changes are about to belong to another process.
 */

const CHANGE_STATUSES = Object.freeze(["pending", "taken", "resolved", "rejected"])
export const RESOLUTIONS = Object.freeze(["applied", "rejected", "forwarded"])
/** What one numbered item of a brief may resolve as. */
export const ITEM_RESOLUTIONS = Object.freeze(["applied", "rejected"])
/** What `list_changes` accepts: a status, or "all". */
export const STATUS_FILTERS = Object.freeze([...CHANGE_STATUSES, "all"])
/** What the designer sees; the same five words in the server, the page and the docs. */
export const CHANGE_STATES = Object.freeze(["sent", "working", "done", "rejected", "unknown"])
const ENDPOINT_STATES = Object.freeze(["never-bound", "listening", "draining", "stopped"])

const [PENDING, TAKEN, RESOLVED, REJECTED] = CHANGE_STATUSES

/** Longest note one item result keeps. */
const MAX_ITEM_NOTE = 500
/** How many ids one state read may ask for. */
export const MAX_STATE_IDS = 50
/** The shape of an id this file mints; anything else is not a change id. */
export const CHANGE_ID = /^chg-[a-z0-9-]{1,40}$/

/**
 * The status a `list_changes` filter names, or null for a word that is none.
 *
 * "applied" and "forwarded" are words `resolve_change` takes, so an agent
 * that just wrote one asks for it back; they mean "resolved" and "taken".
 * Anything else outside the list used to answer an empty list, which reads as
 * "nothing there" rather than "you asked wrong".
 */
export function statusFilter(value) {
  if (value === undefined || value === null || value === "") return PENDING
  if (value === "applied") return RESOLVED
  if (value === "forwarded") return TAKEN
  return STATUS_FILTERS.includes(value) ? value : null
}

/** An entry's state for the designer; see the table at the top of this file. */
export function changeState(entry) {
  if (!entry) return "unknown"
  if (entry.status === RESOLVED) return "done"
  if (entry.status === REJECTED) return "rejected"
  if (entry.status === TAKEN || entry.deliveredAt) return "working"
  return "sent"
}

/**
 * One change as `GET /changes` reports it, for an entry or for an id this
 * endpoint does not hold. Every field is always present.
 */
export function changeStateView(id, entry = null) {
  const results = Array.isArray(entry?.results) && entry.results.length > 0 ? entry.results.map((result) => ({ ...result })) : null
  return {
    id,
    state: changeState(entry),
    summary: entry?.summary ?? null,
    resolvedAt: entry?.resolvedAt ?? null,
    deliveredAt: entry?.deliveredAt ?? null,
    results,
    // How many items the send carried, so a Done row of a one-item send can
    // show the summary as its fact. A compact brief has no `### N.` headings:
    // unknown, and the summary stays in the tooltip.
    items: briefItemNumbers(entry?.brief).size || null,
    outside: outsideView(entry),
  }
}

/** Longest activity line an outside agent may report; the run's own line has the same cap. */
export const MAX_ACTIVITY = 120
/** How many files one report may name, as a run's `files` does. */
export const MAX_ACTIVITY_FILES = 50

/*
 * What an agent DesignLayer did not start says it is doing (`update_change`):
 * the same two facts a run reports (`activity`, `files`), so the page reads
 * one vocabulary whoever does the work. Null until the agent has said
 * anything. A run's own change carries `run` instead, and the page prefers it.
 */
function outsideView(entry) {
  if (!entry || typeof entry.activityAt !== "string") return null
  return {
    activity: typeof entry.activity === "string" && entry.activity ? entry.activity : null,
    files: Array.isArray(entry.activityFiles) ? [...entry.activityFiles] : [],
    at: entry.activityAt,
  }
}

/**
 * The ids a state read asks for, from `ids=chg-a,chg-b`, or null when the
 * value is missing, empty, too long, or names something that is not an id.
 * Duplicates are kept: the answer follows the question, in order.
 */
export function parseChangeIds(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return null
  const ids = raw.split(",").map((id) => id.trim())
  if (ids.length > MAX_STATE_IDS) return null
  return ids.every((id) => CHANGE_ID.test(id)) ? ids : null
}

/** What a state read with a bad `ids` is told. */
export const CHANGE_IDS_REFUSAL =
  `Pass ids as 1 to ${MAX_STATE_IDS} change ids separated by commas, each like chg-1a-x7k2p9 (lowercase letters, digits and hyphens after chg-).`

/** The item numbers a brief holds: the N of each `### N.` heading. */
export function briefItemNumbers(brief) {
  const numbers = new Set()
  if (typeof brief !== "string") return numbers
  for (const match of brief.matchAll(/^### (\d+)\./gm)) numbers.add(Number(match[1]))
  return numbers
}

/**
 * Per-item results as an agent sent them, narrowed to what the queue stores,
 * with a sentence for each item it could not keep.
 *
 * An item number the brief does not hold is dropped, never stored: the page
 * would hang it on whatever row now has that number. An item with no
 * resolution of its own takes the change's (applied or rejected).
 */
export function readItemResults(entry, items, resolution) {
  const warnings = []
  if (items === undefined || items === null) return { results: null, warnings }
  if (!Array.isArray(items)) {
    return { results: null, warnings: ["items is not a list, so no per-item result was kept."] }
  }
  if (resolution === "forwarded") {
    return {
      results: null,
      warnings: ["items are ignored with resolution forwarded: the session that does the work resolves them."],
    }
  }
  const known = briefItemNumbers(entry?.brief)
  const fallback = resolution === REJECTED ? REJECTED : "applied"
  const byItem = new Map()
  const unknown = []
  for (const item of items) {
    // `number` as an agent writes it; `item` as a stored result names it.
    const number = item?.number ?? item?.item
    if (!Number.isInteger(number) || !known.has(number)) {
      unknown.push(JSON.stringify(number ?? null))
      continue
    }
    const said = item.resolution
    if (said !== undefined && !ITEM_RESOLUTIONS.includes(said)) {
      warnings.push(`Item ${number}: ${JSON.stringify(said)} is not applied or rejected, so that item was not kept.`)
      continue
    }
    const note = typeof item.note === "string" && item.note.trim() ? item.note.trim().slice(0, MAX_ITEM_NOTE) : null
    byItem.set(number, { item: number, resolution: said ?? fallback, note })
  }
  if (unknown.length > 0) {
    warnings.push(
      `The brief has no item ${unknown.join(", ")}, so ${unknown.length === 1 ? "it was" : "they were"} ignored. ` +
        `Item numbers are the N of each "### N." heading in the brief${known.size > 0 ? ` (${[...known].sort((a, b) => a - b).join(", ")})` : "; this brief has none"}.`
    )
  }
  const results = [...byItem.values()].sort((a, b) => a.item - b.item)
  return { results: results.length > 0 ? results : null, warnings }
}

/** How many dropped ids are remembered, so an agent asking for one learns why. */
const MAX_FORGOTTEN = 1000

/**
 * Past this, the oldest entry is dropped rather than grown into.
 *
 * By insertion order, regardless of status — so a run of 200 resolved changes
 * will evict a pending one. Acceptable only because 200 unsent changes in one
 * editor session is already a session that has gone wrong, and because the
 * durable record is the markdown file, not this.
 */
const MAX_ENTRIES = 200

/**
 * Bounded so one enormous ledger cannot be posted through an agent's context.
 * A brief this long has already stopped being one change and become a rewrite.
 */
const MAX_BRIEF_BYTES = 64 * 1024

let sequence = 0

/**
 * How many `wait_for_change` calls may be parked at once. Each holds a socket
 * and a timer for up to 55 s; a client stuck in a retry loop could otherwise
 * park thousands. A wait past the cap answers at once, as a timeout does.
 */
export const MAX_WAITERS = 32

export function createHandoffQueue({ maxWaiters = MAX_WAITERS } = {}) {
  /** @type {Map<string, object>} */
  const entries = new Map()
  /** @type {Set<() => void>} */
  const waiters = new Set()
  /** Ends one parked wait with nothing in it; see `release`. */
  const releasers = new Set()
  /** One of `ENDPOINT_STATES`; see the table at the top of this file. */
  let endpoint = "never-bound"
  /**
   * The serving endpoint's count of attached agents, a function called on each
   * read, or null when no endpoint serves this queue.
   *
   * Distinct from the endpoint being up in the way that actually matters to a
   * designer, and conflating the two is a bug this file has already paid for:
   * the port is bound from the moment the editor starts, which says nothing
   * whatsoever about whether anybody is on the other end. A panel that read it
   * as "connected" told every user their agent was attached before they had
   * configured one.
   *
   * The MCP server owns the truth — which sessions it has heard from lately —
   * and hands its counter here, because the queue is the one object both the
   * server and the HTTP routes can already reach. A function rather than a
   * number, because whether a silent session still counts depends on when you
   * ask.
   */
  let agentCounter = null
  /** Ids no longer here, and why: "evicted" or "moved". Bounded, oldest first. */
  const forgotten = new Map()

  function forget(id, cause) {
    forgotten.delete(id)
    forgotten.set(id, cause)
    if (forgotten.size > MAX_FORGOTTEN) forgotten.delete(forgotten.keys().next().value)
  }

  function wake() {
    // Copied before iterating: a waiter removes itself from the set inside its
    // own callback, and mutating a Set mid-iteration skips the next member.
    for (const waiter of [...waiters]) {
      try {
        waiter()
      } catch {
        // One agent's request dying must not cost a second agent its wake-up,
        // and must not throw back into the route that is recording the click.
      }
    }
  }

  function prune() {
    while (entries.size > MAX_ENTRIES) {
      const oldest = entries.keys().next()
      if (oldest.done) return
      entries.delete(oldest.value)
      forget(oldest.value, "evicted")
    }
  }

  /**
   * Measured and cut in the SAME unit.
   *
   * `Buffer.byteLength` counts UTF-8 bytes and `String.slice` counts UTF-16
   * code units, so mixing them meant a 40,000-character brief measured as
   * 120,048 bytes, failed the test, and was then "sliced" to 65,536 *characters*
   * — which is the whole string. It passed through untouched with a note
   * claiming it had been truncated. One em dash was enough to start the drift.
   *
   * Cutting the Buffer can land mid-sequence; `toString` renders that last
   * partial character as U+FFFD, which is the honest outcome for a cut.
   */
  function truncate(value) {
    if (typeof value !== "string") return ""
    const bytes = Buffer.from(value, "utf8")
    if (bytes.byteLength <= MAX_BRIEF_BYTES) return value
    const cut = bytes.subarray(0, MAX_BRIEF_BYTES).toString("utf8")
    return `${cut}\n\n[truncated — the brief exceeded ${MAX_BRIEF_BYTES} bytes]`
  }

  /**
   * Records one press of "Send to agent" and wakes anything waiting.
   *
   * The id is a counter, not a timestamp: two clicks inside the same
   * millisecond are two changes, and an agent that resolves one of them must
   * not thereby resolve the other.
   */
  function push(input = {}) {
    const entry = record(input, PENDING)
    entries.set(entry.id, entry)
    prune()
    wake()
    return entry
  }

  /**
   * Records a send an agent session already has — one the agent's panel put
   * into its chat — so that session can resolve it by id and the designer can
   * see it settle.
   *
   * Born "taken", and nothing is woken: a parked wait must not hand the
   * chat's work to a second agent, and waking one with nothing pending would
   * end its wait empty.
   */
  function register(input = {}) {
    const entry = record(input, TAKEN)
    entry.deliveredAt = entry.createdAt
    entries.set(entry.id, entry)
    prune()
    return entry
  }

  function record(input, status) {
    sequence += 1
    const createdAt = new Date().toISOString()
    return {
      id: `chg-${sequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      status,
      createdAt,
      // When a wait first handed it to an agent, or when a chat got it.
      deliveredAt: null,
      resolvedAt: null,
      resolution: null,
      summary: null,
      results: null,
      ...fieldsOf(input),
    }
  }

  /** What a change says, read from a caller's object: every field typed, every text capped. */
  function fieldsOf(input) {
    return {
      origin: typeof input.origin === "string" ? input.origin : "unknown",
      prompt: truncate(input.prompt ?? ""),
      brief: truncate(input.brief ?? ""),
      sessionPrompt: truncate(input.sessionPrompt ?? ""),
      url: typeof input.url === "string" ? input.url : null,
      framework: typeof input.framework === "string" ? input.framework : null,
      selection: input.selection ?? null,
      ancestry: Array.isArray(input.ancestry) ? input.ancestry : [],
      files: Array.isArray(input.files) ? input.files : [],
      handoffPath: typeof input.handoffPath === "string" ? input.handoffPath : null,
      // Which project the change is for. One endpoint serves every editor the
      // start screen runs, and `files` and `handoffPath` are relative to this.
      projectRoot: typeof input.projectRoot === "string" && input.projectRoot ? input.projectRoot : null,
      app: typeof input.app === "string" && input.app ? input.app : null,
      // What an outside agent last said it is doing; see `outsideView`.
      activity: null,
      activityFiles: [],
      activityAt: null,
    }
  }

  const stamp = (value) => (typeof value === "string" && value.length <= 64 ? value : null)

  /** Entries with `status`, or every entry for "all" or none. */
  function list(status) {
    const all = [...entries.values()]
    if (!status || status === "all") return all
    return all.filter((entry) => entry.status === status)
  }

  function get(id) {
    return entries.get(id) ?? null
  }

  function pending() {
    return list(PENDING)
  }

  /**
   * Moves an entry out of `pending` so the next `wait` does not hand the agent
   * the same change again. Agentation's state machine is the reference here:
   * without it, a loop re-reads its own finished work forever.
   */
  function resolve(id, { resolution = "applied", summary = null, results = null } = {}) {
    const entry = entries.get(id)
    if (!entry) return null
    // Narrowed to the declared enum rather than stored verbatim. A model that
    // answers "partially" or mistypes "aplied" would otherwise have that word
    // read back out of `list_changes` later as if it were a real state.
    const settled = RESOLUTIONS.includes(resolution) ? resolution : "applied"
    entry.resolution = settled
    entry.summary = typeof summary === "string" ? summary.slice(0, 2000) : null
    if (settled === "forwarded") {
      // Out of the queue, and not finished: the session it was forwarded to
      // does the work and resolves it again.
      entry.status = TAKEN
      entry.deliveredAt ??= new Date().toISOString()
      entry.resolvedAt = null
      entry.results = null
      return entry
    }
    entry.status = settled === REJECTED ? REJECTED : RESOLVED
    entry.resolvedAt = new Date().toISOString()
    // Re-read here as well as by the tool, so no caller can store a result
    // for an item the brief does not have.
    entry.results = Array.isArray(results) ? readItemResults(entry, results, settled).results : null
    return entry
  }

  /**
   * Records what an outside agent says it is doing on a change
   * (`update_change`). A change still `sent` becomes `working`: an agent that
   * reports work on it has it, however it found it. Settled changes keep
   * their last report and take no new one. Returns the entry, or null for an
   * id this queue does not hold.
   */
  function report(id, { activity, files } = {}) {
    const entry = entries.get(id)
    if (!entry) return null
    if (entry.status === RESOLVED || entry.status === REJECTED) return entry
    if (typeof activity === "string") entry.activity = activity.slice(0, MAX_ACTIVITY) || null
    if (Array.isArray(files)) entry.activityFiles = files.slice(0, MAX_ACTIVITY_FILES)
    entry.activityAt = new Date().toISOString()
    entry.deliveredAt ??= entry.activityAt
    return entry
  }

  /** The state of each id, in the order asked; see `changeStateView`. */
  function states(ids = []) {
    return ids.map((id) => changeStateView(id, entries.get(id) ?? null))
  }

  function clear() {
    entries.clear()
  }

  /** Stamps the first hand-out of each change, and passes the list on. */
  function delivered(handed) {
    const now = new Date().toISOString()
    for (const entry of handed) entry.deliveredAt ??= now
    return handed
  }

  /**
   * Takes changes queued in another process, keeping their ids.
   *
   * The endpoint moves between the editor and the start screen, and a change
   * an agent was already handed must still resolve by the id it was given.
   */
  function adopt(incoming = []) {
    let queued = false
    for (const entry of incoming) {
      /*
       * The entries come from another process, and over the start screen's
       * push and stay routes from an editor's page: read like a push, never
       * spread. An id that is not one this file mints is skipped, every text
       * is capped as `record` caps it, and a key this file does not know is
       * dropped. A process that predates a field gives it its empty value,
       * and a status it does not know is pending.
       */
      if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !CHANGE_ID.test(entry.id)) continue
      const status = CHANGE_STATUSES.includes(entry.status) ? entry.status : PENDING
      const fields = fieldsOf(entry)
      const resolution = RESOLUTIONS.includes(entry.resolution) ? entry.resolution : null
      entries.set(entry.id, {
        id: entry.id,
        status,
        createdAt: stamp(entry.createdAt) ?? new Date().toISOString(),
        deliveredAt: stamp(entry.deliveredAt),
        resolvedAt: stamp(entry.resolvedAt),
        resolution,
        summary: typeof entry.summary === "string" ? entry.summary.slice(0, 2000) : null,
        results: Array.isArray(entry.results) ? readItemResults(fields, entry.results, resolution === REJECTED ? REJECTED : "applied").results : null,
        ...fields,
        activity: typeof entry.activity === "string" ? entry.activity.slice(0, MAX_ACTIVITY) : null,
        activityFiles: Array.isArray(entry.activityFiles) ? entry.activityFiles.filter((file) => typeof file === "string").slice(0, MAX_ACTIVITY_FILES) : [],
        activityAt: stamp(entry.activityAt),
      })
      forgotten.delete(entry.id)
      if (status === PENDING) queued = true
    }
    prune()
    // Only a change in the queue is news to a parked wait. Waking one for a
    // taken or settled change would end it with nothing in it.
    if (queued) wake()
  }

  /** Drops changes another process now holds, so they are not delivered twice. */
  function remove(ids = []) {
    for (const id of ids) if (entries.delete(id)) forget(id, "moved")
  }

  /**
   * Takes every change out, to hand to the process the endpoint moves to.
   * Called after the endpoint here has closed, so a send that landed while it
   * was closing goes too rather than staying behind where nothing serves it.
   *
   * Every one, not only pending: a taken change (a chat's) is resolved by its
   * id at whichever process holds the port, and a settled one is still read
   * by the page until it has seen it settle.
   */
  function handOff() {
    const handed = list("all")
    remove(handed.map((entry) => entry.id))
    return handed
  }

  /**
   * Ends every parked wait with nothing, as if each had timed out.
   *
   * Used when the endpoint is about to close. An agent sees an ordinary
   * `{timeout: true}` and calls again, which reaches whichever process holds
   * the port by then. Cutting the request instead reads as a failed call, and
   * some clients drop a server's tools after a single one.
   */
  function release() {
    endpoint = "draining"
    for (const end of [...releasers]) end()
  }

  /**
   * Drain first, then block.
   *
   * Going straight to the blocking wait loses every click that landed while the
   * agent was thinking about the previous one — the window between two calls is
   * exactly when a designer is most likely to press the button, because the
   * agent has just finished talking. Draining first closes it.
   *
   * `batchMs` then lets a burst coalesce: only the FIRST arrival opens the
   * window, so five fast clicks still return in one batch bounded by `batchMs`
   * rather than extending it five times.
   *
   * The timeout is ours, not the caller's. A client that gave up sends an abort
   * if it is well behaved and nothing at all if it is not, and a waiter left
   * parked on a dead request is a leak that races the next real one.
   *
   * TWO WAITERS BOTH GET THE SAME CHANGES. There is no lease and no claim: a
   * push wakes every waiter and each resolves with the whole pending set, so
   * two agents attached at once will both be handed the same edit and both try
   * to apply it. That is deliberate for a tool where one designer drives one
   * browser — an entry claimed by an agent that then crashed would be worse,
   * because nothing would ever hand it to anyone again. It is why
   * `wait_for_change` does not advertise itself as safe to call speculatively.
   *
   * One call's states: drained (pending at the call, resolved at once),
   * refused (the endpoint is draining or stopped, or `maxWaiters` calls
   * are already parked: resolved at once, empty),
   * parked, collecting (the first push opened the batch window), and settled
   * by one of delivered, timed out (whatever is pending then, usually
   * nothing), aborted, or released (empty). `finish` is the one exit.
   */
  function wait({ timeoutMs = 45_000, batchMs = 1500, signal } = {}) {
    if (endpoint === "draining" || endpoint === "stopped") return Promise.resolve([])
    const drained = pending()
    if (drained.length > 0) return Promise.resolve(delivered(drained))
    if (waiters.size >= maxWaiters) return Promise.resolve([])

    return new Promise((resolveWait) => {
      let batchTimer = null
      let settled = false

      /*
       * Resolve FIRST, then tidy up.
       *
       * With the cleanup ahead of the resolve, anything that threw in it —
       * `removeEventListener` on an exotic signal, say — escaped `finish`
       * having already set `settled`, so the timeout path returned early and
       * the promise never settled at all. The agent's tool call then hung until
       * its client gave up. Nothing reachable throws there today; the ordering
       * is what makes that not matter.
       */
      const finish = (deliver = true) => {
        if (settled) return
        settled = true
        resolveWait(deliver ? delivered(pending()) : [])
        waiters.delete(onPush)
        releasers.delete(end)
        clearTimeout(timer)
        if (batchTimer) clearTimeout(batchTimer)
        try {
          signal?.removeEventListener("abort", onAbort)
        } catch {
          // A listener that cannot be removed is a leak on a dead request, not
          // a reason to drop the answer we have already handed back.
        }
      }

      const onPush = () => {
        if (batchMs <= 0) return finish()
        // Already collecting. Returning here rather than finishing is the whole
        // batch: the window belongs to the first arrival, and every later one
        // rides it out. Finishing on the second push instead would cap a batch
        // at two entries however fast the designer clicked.
        if (batchTimer) return
        batchTimer = setTimeout(finish, batchMs)
      }
      const onAbort = () => finish()
      const end = () => finish(false)
      const timer = setTimeout(finish, Math.max(0, timeoutMs))

      waiters.add(onPush)
      releasers.add(end)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  return {
    push,
    register,
    report,
    states,
    list,
    get,
    pending,
    resolve,
    clear,
    adopt,
    remove,
    handOff,
    release,
    wait,
    /**
     * How many agents are parked in `wait_for_change` right now.
     *
     * The one honest answer to "will anything pick this up?". An agent that is
     * attached but mid-turn is not waiting, and a queue entry it has not asked
     * for yet is a note on a desk, not a delivery — so the button says "queued"
     * unless this is non-zero, rather than claiming a handoff it cannot see.
     */
    get waiting() {
      return waiters.size
    },
    /**
     * The endpoint bound. Separate from `waiting`, and the difference is the
     * whole point: an agent can be attached and merely mid-turn, which is
     * "queued". But if the endpoint never came up — `ports.mcp` is `null`, or
     * another process holds the port — then nothing can EVER call
     * `wait_for_change`, and telling the designer their change is on its way
     * would be a lie whose only correction went to a terminal they are not
     * looking at.
     */
    markEndpointListening() {
      endpoint = "listening"
    },
    /** The endpoint closed, because it moved to another process or this one is ending. */
    markEndpointStopped() {
      endpoint = "stopped"
      agentCounter = null
    },
    /** One of `ENDPOINT_STATES`. */
    get endpointState() {
      return endpoint
    },
    get endpointListening() {
      return endpoint === "listening"
    },
    /**
     * Why `id` is not here, when this queue knows: "evicted" (more than
     * `MAX_ENTRIES` newer changes arrived) or "moved" (the endpoint moved to
     * another process, which holds it under the same id). Null for an id this
     * queue never held — mistyped, or from before a restart.
     */
    whyMissing(id) {
      return forgotten.get(id) ?? null
    },
    /** The serving endpoint hands over its counter; see `agentCounter`. */
    reportAttachedAgents(counter) {
      agentCounter = typeof counter === "function" ? counter : null
    },
    /**
     * How many agents are attached. An agent parked in `wait_for_change`
     * always counts, whatever its session bookkeeping says: a client that
     * sends no session id is invisible to the endpoint's counter once it has
     * been quiet for a while, and the panel then told the designer "No agent
     * connected" while one was waiting.
     */
    get attachedAgents() {
      let counted = 0
      try {
        counted = agentCounter ? agentCounter() : 0
      } catch {
        counted = 0
      }
      const sessions = Number.isFinite(counted) && counted > 0 ? Math.floor(counted) : 0
      return Math.max(sessions, waiters.size)
    },
    /** The queue's half of an MCP status, read in one place by every process. */
    snapshot() {
      return {
        listening: endpoint === "listening",
        agents: this.attachedAgents,
        waiting: waiters.size,
        pending: pending().length,
      }
    },
  }
}

/**
 * One queue per process. The editor is one process editing one project, and a
 * second queue would mean the button filled one while the agent watched the
 * other — the failure mode being that nothing at all happens, with no error.
 */
let shared = null

export function handoffQueue() {
  if (!shared) shared = createHandoffQueue()
  return shared
}
