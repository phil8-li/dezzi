/**
 * Every change the designer made this session, as the outbox reads it back.
 *
 * The panel is one list with two kinds of row. Notes say what is wrong; edits
 * are the part the designer already fixed on the page. This holds every edit,
 * because its job is to be the record of what happened, and the agent makes
 * each one in code.
 *
 * Nothing here is persisted past the tab, and that is the one decision in
 * this file worth arguing about. `store.ts` writes its notes to `localStorage`
 * because a note is about the design and survives a restart intact. An edit is
 * not: it is a `from` and a `to` against the source tree exactly as it stood
 * when the edit was made. Reload tomorrow, after the file has moved on, and a
 * restored journal hands an agent "set `padding-left` to 24px, currently 16px"
 * for a rule that now reads 32px — a diff against code nobody has.
 *
 * ## A reload is not tomorrow (roadmap wave 3, K4 and K5)
 *
 * An agent's change can make the dev server reload the whole page seconds
 * after a send. So the journal keeps a copy for the TAB (`sessionStorage`,
 * filed per app and page by `store.ts`), written as it changes and once more
 * as the page goes, and reads it back only when the browser says this load
 * is a reload AND the page that just went is this same page: a navigation,
 * even back to this page, is not a reload, and keeps today's rule (unsent
 * edits go with the page).
 *
 *   a sent edit ------------------------------------> back as a row that cannot be sent again,
 *                                                     with its landing; no preview (`bare`),
 *                                                     its element found again by selector
 *   an unsent edit, element found, page gives `from` -> its preview put back through the
 *                                                     writer's replay path, one undo step each
 *   an unsent edit, not found or another value -------> dropped, and one toast says how many
 *
 * The middle line is the argument above answered: the edit comes back only
 * when the page still gives exactly the `from` it was a diff against.
 * `annotations/actions.ts` runs that check; this file only keeps the copy.
 */

import { isAngularHost, owningComponentName } from "../core/angular"
import { nthOfType } from "../core/element-target"
import { canvasWidth } from "../shell/insets"
import type { LayerElement } from "../core/types"
import { elementName, fullDomPath, locationPath } from "./identify"
import { locateSoon, ownerFields } from "./locate"
import type { AnnotationTarget, EditLanding, EditRecord, EditToken } from "./types"
import { HISTORY_LIMIT } from "../core/history"
import { editsLastKey, editsSessionKey, readSession, writeSession } from "./store"

/** Long enough to recognise the element, short enough not to be the row. */
const MAX_TEXT = 120

/** Ancestors in a selector before it stops helping anyone read it. */
const SELECTOR_DEPTH = 4

interface JournalEntry {
  record: EditRecord
  /**
   * The live node, held so repeats collapse onto one row. Never serialized —
   * nothing here is — and never read for anything the record already says.
   * Null for a sent edit restored after a reload: the node it names holds no
   * preview of ours, and every reader of this field takes it for the node
   * that does (`core/withdraw.ts`, `landing.ts`).
   */
  element: Element | null
  /**
   * A sent edit restored after a reload: what the page shows is the code's,
   * never a preview. Its node is found again by selector (`found`) for the pin
   * and the selection, and never written on.
   */
  bare?: boolean
  found?: Element | null
  /** When `found` was last looked for, so a miss is retried at most twice a second. */
  foundAt?: number
}

/**
 * What one `recordEdit` call did, so undo can put it back exactly.
 *
 * A stack of these rather than "delete the newest row" because a row is shared:
 * ten arrow-key nudges are ten timeline steps and one entry, and the first
 * Cmd+Z has to leave the other nine nudges standing.
 */
interface Mutation {
  entry: JournalEntry
  /** Where the entry sat, so an undo restores the order things happened in. */
  index: number
  /** What the entry read before this call, or null when this call created it. */
  previous: { to: string; sentAt?: string; sentIn?: string | null; sentAs?: number; token?: EditToken; pageWidth?: number } | null
  /** Whether this call took the entry out of the list — see `recordEdit`. */
  removed: boolean
}

/**
 * Module-scoped: the writer fills this, the outbox panel reads it, the brief
 * serializes it, and none of the three owns the other two.
 */
const entries: JournalEntry[] = []
const mutations: Mutation[] = []
/**
 * A backstop on the recordings kept for undo. Each one pins its entry, and the
 * entry its element, so a long session of nudges across routes would otherwise
 * keep every detached subtree alive. Undo can only walk back `HISTORY_LIMIT`
 * steps, and twenty recordings a step is far past any real commit, so what is
 * dropped here is a recording no undo can reach any more.
 */
const MUTATION_LIMIT = HISTORY_LIMIT * 20

function remember(mutation: Mutation): void {
  mutations.push(mutation)
  // Trimmed in a batch rather than one shift per push.
  if (mutations.length > MUTATION_LIMIT + 500) mutations.splice(0, mutations.length - MUTATION_LIMIT)
}
const listeners = new Set<() => void>()

let sequence = 0

function announce(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      // One panel failing to repaint must not stop the next one repainting.
      console.warn("[designlayer] edit journal listener failed", error)
    }
  }
}

/**
 * The component that authored the element, asked the cheap way.
 *
 * Read off the bridge global rather than through `whenBridgeReady()`, which is
 * async and cannot be awaited from inside a write. By the time anything on the
 * page is editable the bridge has been installed for minutes. The Angular lane
 * is separate because the vendor's `elementInfo` answers `null` for every node
 * on that host, and the wrapper in `bridge.ts` that fixes that is applied to
 * the handle the editor holds — not to the global this reads.
 */
function componentNameOf(element: Element): string | null {
  if (isAngularHost()) return owningComponentName(element)?.replace(/^_+/, "") ?? null
  try {
    return window.__DESIGNLAYER_BRIDGE__?.elementInfo(element)?.componentName || null
  } catch {
    // The vendor's fiber walk throws on a node React never mounted.
    return null
  }
}

/** A path good enough to find the element again by hand, and no longer. */
function selectorFor(element: Element): string {
  const parts: string[] = []
  let node: Element | null = element
  while (node && parts.length < SELECTOR_DEPTH) {
    const id = node.getAttribute("id")
    if (id) {
      parts.unshift(`#${id}`)
      break
    }
    const classes = Array.from(node.classList).slice(0, 2)
    const index = nthOfType(node)
    parts.unshift(
      [
        node.tagName.toLowerCase(),
        ...classes.map((name) => `.${name}`),
        index ? `:nth-of-type(${index + 1})` : "",
      ].join("")
    )
    node = node.parentElement
  }
  return parts.join(" > ")
}

/**
 * What the outbox knows about the element an edit happened to.
 *
 * Deliberately thinner than the capture on the annotation path, which reads
 * computed styles, the ancestry and the component stack. This runs INSIDE the
 * write: an arrow-key nudge reaches it on every keypress and an inspector
 * field on every commit, and `getComputedStyle` on each of those is a forced
 * style recalculation the user pays for as lag in the interaction that most
 * has to feel immediate. The trade is also asymmetric. A note is worth the
 * full snapshot because the surrounding context IS the note; an edit carries
 * its own meaning in the `from` and the `to`, and the element only has to be
 * findable. `output.ts` describes an element properly when a note needs it.
 */
function describeEditTarget(element: Element): AnnotationTarget {
  const text = (element.textContent ?? "").trim()
  return {
    tagName: element.tagName.toLowerCase(),
    componentName: componentNameOf(element),
    className: element.getAttribute("class") ?? "",
    id: element.getAttribute("id"),
    selector: selectorFor(element),
    text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text,
    // Null here, never guessed: `recordEdit` runs inside the write, and where
    // the element is written is a round trip (`annotations/locate.ts`) that
    // `recordEdit` starts and that fills these in on the record when it lands.
    filePath: null,
    lineNumber: null,
    ancestry: [],
    computed: {},
    components: [],
    // Who wrote it: a few pointer hops up the fiber, no style read.
    ...attemptFields(() => ownerFields(element)),
    // The brief's heading, `**Location:**` and forensic DOM path, the same as a
    // note's. All three read attributes and text nodes only — no style
    // recalculation in the write.
    name: attempt(() => elementName(element)) || element.tagName.toLowerCase(),
    path: attempt(() => locationPath(element)),
    fullPath: attempt(() => fullDomPath(element)),
  }
}

function attemptFields<T extends object>(read: () => T): Partial<T> {
  try {
    return read()
  } catch {
    return {}
  }
}

function attempt(read: () => string): string {
  try {
    return read()
  } catch {
    return ""
  }
}

/**
 * Same element, same property — one entry, keeping the original `from`.
 *
 * Matched by the element itself, not by a string built from the component, the
 * tag and the class list: two `<button class="btn">`s side by side are ONE
 * entry under such a string and two under this, and they are two edits. It is
 * also the only answer that survives a class edit, which rewrites the very list
 * the string is built from.
 *
 * An edit with no element never collapses. There is no target to build the
 * fallback string out of either, and two unidentifiable edits merged into one
 * row would silently lose one of them.
 */
function collapseTarget(property: string, element: Element | null) {
  if (!element) return undefined
  /*
   * Never onto a row whose landing was checked. Its `from` is the value the
   * code gave before the agent's change, and the code has moved since: a new
   * edit of the same property is a new row, whose `from` is what the page
   * gives now. The landed row stays a receipt.
   */
  return entries.find(
    (entry) => entry.record.property === property && entry.element === element && !entry.record.landing
  )
}

/**
 * Records one edit, collapsing it onto the entry it repeats.
 *
 * Returns the entry the edit landed on, or null when nothing was recorded —
 * and the caller can read that as "there is now one more recording for
 * `dropLastEdit` to take back" versus "nothing happened". Null therefore means
 * exactly one thing: the write ended on the value it started from, which is
 * not an edit and is not worth a row an agent has to read past.
 *
 * A collapse that lands back on the original `from` is the same non-event
 * arrived at in two steps — nudge right, nudge left — so the entry leaves.
 * That call still returns the record, because the entry LEAVING is itself the
 * recording undo has to put back.
 */
export function recordEdit(input: {
  property: string
  from: string
  to: string
  element: Element | null
  /** The design token picked for `to`; absent for a plain value, which clears one. */
  token?: EditToken | null
  /** The code had the property inline before the preview; kept from the first recording of a row. */
  fromInline?: boolean
  /**
   * An unsent edit put back after a reload (`annotations/actions.ts`): the row
   * keeps its id, its time and the target it was captured with, and sits
   * where it sat in the list.
   */
  restore?: EditRecord
}): EditRecord | null {
  if (input.from === input.to) return null

  if (input.restore) return recordRestored(input.restore, input.element)

  const existing = collapseTarget(input.property, input.element)
  if (existing) {
    // Dragging writes `transform` once per gesture and nudging once per
    // keypress; what an agent needs is where the element started and where it
    // ended up, not every step in between. The stored `from` and the stored
    // target are the ones captured first, because they describe the element as
    // it stood when the change began — which is what `from` is a fact about.
    const index = entries.indexOf(existing)
    const previous = {
      to: existing.record.to,
      sentAt: existing.record.sentAt,
      sentIn: existing.record.sentIn,
      sentAs: existing.record.sentAs,
      token: existing.record.token,
      pageWidth: existing.record.pageWidth,
    }
    // A row that changed after a send is a new request, so it is not "sent".
    delete existing.record.sentAt
    delete existing.record.sentIn
    delete existing.record.sentAs
    existing.record.to = input.to
    if (input.token) existing.record.token = input.token
    else delete existing.record.token
    // The width goes with `to`, not `from`: the value the note asks for was
    // set at the canvas width of this write.
    const width = pageWidthNow().pageWidth
    if (width) existing.record.pageWidth = width
    const removed = existing.record.from === input.to
    if (removed) entries.splice(index, 1)
    remember({ entry: existing, index, previous, removed })
    announce()
    return existing.record
  }

  sequence += 1
  const entry: JournalEntry = {
    record: {
      // A counter, not a timestamp: two edits in the same millisecond are two
      // edits, and a collided id would have the panel dismiss both as one.
      id: `edit-${sequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: new Date().toISOString(),
      property: input.property,
      from: input.from,
      to: input.to,
      // Described only here, never on the collapse path: an entry keeps the
      // element as it stood when the change began, and paying for a fresh
      // descriptor on every nudge would put that cost on the writer for a
      // result thrown away on the next line.
      target: input.element ? describeEditTarget(input.element) : null,
      ...(input.token ? { token: input.token } : {}),
      ...pageWidthNow(),
      ...(input.fromInline === undefined ? {} : { fromInline: input.fromInline }),
    },
    element: input.element,
  }
  entries.push(entry)
  remember({ entry, index: entries.length - 1, previous: null, removed: false })
  announce()
  // Where it is written, asked off the write's path and stored on the target
  // when it answers. The text before a text edit is what the source holds.
  const target = entry.record.target
  if (target) {
    const text = input.property === "text"
    locateSoon(input.element, target, { text: text ? input.from : null, wantText: text, onDone: announce })
  }
  return entry.record
}

/** The canvas width as the app lays out at it now, or nothing when it reads as zero. */
function pageWidthNow(): { pageWidth?: number } {
  try {
    const width = Math.round(canvasWidth())
    return width > 0 ? { pageWidth: width } : {}
  } catch {
    return {}
  }
}

/** The place a record belongs in the list, which reads in the order things happened. */
function placeFor(record: EditRecord): number {
  const index = entries.findIndex((entry) => entry.record.createdAt > record.createdAt)
  return index === -1 ? entries.length : index
}

/** `recordEdit` for an edit put back after a reload: a recording undo can take back. */
function recordRestored(saved: EditRecord, element: Element | null): EditRecord {
  const { sentAt: _at, sentIn: _in, sentAs: _as, landing: _landing, ...unsent } = saved
  const entry: JournalEntry = { record: { ...unsent }, element }
  const index = placeFor(entry.record)
  entries.splice(index, 0, entry)
  remember({ entry, index, previous: null, removed: false })
  announce()
  return entry.record
}

/**
 * A sent edit back after a reload, as a row: its record, `sentIn`, `sentAs`
 * and landing as they were. It is not a recording (nothing on the page
 * changed, so there is nothing for undo to take back), and it is `bare`: the
 * page shows the code's value, so the landing is read from the plain value
 * and the ✕ takes nothing off.
 */
export function restoreSentEdit(saved: EditRecord): void {
  if (!saved.sentAt || entries.some((entry) => entry.record.id === saved.id)) return
  const entry: JournalEntry = { record: { ...saved }, element: null, bare: true, found: null, foundAt: -Infinity }
  entries.splice(placeFor(entry.record), 0, entry)
  announce()
}

/**
 * Does `found` still show the text captured with it? A selector that counts
 * siblings (`:nth-of-type`) names the next item once the code drops one, and
 * the text is what tells the two apart. The capture is flattened and cut with
 * an ellipsis past its limit. Undefined is a record from before text was
 * captured: there is nothing to compare, so uniqueness alone decides.
 */
export function sameCapturedText(found: Element, captured: string | undefined): boolean {
  if (captured === undefined) return true
  const flat = (text: string) => text.replace(/\s+/g, " ").trim()
  const now = flat(found.textContent ?? "")
  const was = flat(captured)
  if (was.endsWith("…")) return now.startsWith(was.slice(0, -1))
  return now === was
}

/**
 * THE one way a stored item finds its element again, for edits and notes
 * alike: every node the selector names that passes `accept`, and only when
 * exactly one does. The first match alone (`querySelector`) took a node with
 * the right text even while a second, identical one stood beside it, so a pin
 * or a landing check could sit on the wrong card. Null for none, several, or a
 * selector the page can no longer parse.
 */
export function uniqueMatch(selector: string | null | undefined, accept: (node: Element) => boolean): Element | null {
  if (!selector) return null
  let nodes: Element[]
  try {
    nodes = [...document.querySelectorAll(selector)]
  } catch {
    return null
  }
  let found: Element | null = null
  for (const node of nodes) {
    if (!accept(node)) continue
    if (found) return null
    found = node
  }
  return found
}

/** Does the selector count siblings, so it names the next item once one goes? */
function countsSiblings(selector: string): boolean {
  return /:nth-(?:last-)?(?:of-type|child)\(/.test(selector)
}

/**
 * A note's element found again: `uniqueMatch`'s rule, plus one allowance.
 * Notes are often about words ("Rename this to Save"), so after the agent did
 * what the note asked the text differs while the node is the same. When no
 * node shows the captured text, the selector names exactly one node, and the
 * selector does not count siblings (the case the text check exists for), that
 * node is the element. `matches` is how many nodes showed the captured text:
 * 2 or more is why a note with an element on the page still found none.
 */
export function findNoteElement(
  selector: string | null | undefined,
  captured: string | undefined,
  accept: (node: Element) => boolean
): { element: Element | null; matches: number } {
  if (!selector) return { element: null, matches: 0 }
  let nodes: Element[]
  try {
    nodes = [...document.querySelectorAll(selector)].filter(accept)
  } catch {
    return { element: null, matches: 0 }
  }
  const same = nodes.filter((node) => sameCapturedText(node, captured))
  if (same.length === 1) return { element: same[0], matches: 1 }
  if (same.length === 0 && nodes.length === 1 && !countsSiblings(selector)) return { element: nodes[0], matches: 1 }
  return { element: null, matches: same.length }
}

/** Is `found` plausibly this edit's element? A text edit's element may show either side of it. */
function sameElement(found: Element, edit: EditRecord): boolean {
  if (edit.property === "text") return sameCapturedText(found, edit.from) || sameCapturedText(found, edit.to)
  return sameCapturedText(found, edit.target?.text ?? "")
}

/**
 * The edit's element found again by its captured selector, checked against
 * its captured text, never one of the editor's own (`uniqueMatch`). Null when
 * it cannot be told apart. Used after the node was replaced (`landing.ts`) and
 * after a reload.
 */
export function findEditElement(edit: EditRecord): Element | null {
  return uniqueMatch(edit.target?.selector, (node) => !node.closest("[data-designlayer]") && sameElement(node, edit))
}

/** How often a restored row may look for its element again. */
const REFIND_MS = 500

/**
 * The node the row is about on the page now, for its pin and for a click on
 * that pin: the node holding the preview, or, for a sent edit restored after
 * a reload, the node found again by selector (looked for at most twice a
 * second, because the framework may render it late). A delete is never looked
 * for again: once it lands, the selector names the next sibling.
 */
export function editShownOn(id: string): LayerElement | null {
  const entry = entries.find((candidate) => candidate.record.id === id)
  if (!entry) return null
  if (entry.element) return entry.element.isConnected ? (entry.element as LayerElement) : null
  if (!entry.bare || entry.record.property === "remove") return null
  if (entry.found?.isConnected) return entry.found as LayerElement
  const now = typeof performance !== "undefined" ? performance.now() : Date.now()
  if (now - (entry.foundAt ?? -Infinity) < REFIND_MS) return null
  entry.foundAt = now
  entry.found = findEditElement(entry.record)
  return (entry.found as LayerElement | null) ?? null
}

/**
 * Every edit this session, oldest first.
 *
 * Oldest first, and a collapse does not reorder — the two together are what
 * lets the outbox interleave edits with notes by `createdAt` and have the
 * array agree with the result: this is a record of what happened.
 */
export function edits(): EditRecord[] {
  return entries.map((entry) => entry.record)
}

export function editCount(): number {
  return entries.length
}

/**
 * How many edits leaving this document would cost: the rows no send carried.
 *
 * The journal is in memory and dies with the page, so these are what a
 * navigation discards. A sent edit is with the agent already, and notes are
 * filed per app and come back, so neither is counted. The app chooser's
 * switch warning reads this and nothing else.
 */
export function unsentEditCount(): number {
  let unsent = 0
  for (const entry of entries) if (!entry.record.sentAt) unsent += 1
  return unsent
}

export function onEditsChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Drops one entry, so a row in the outbox can retract just itself.
 *
 * The recordings behind it are neutralized rather than spliced out of the
 * stack. Dismissing a row is not undoable, so none of them may fire again — a
 * later Cmd+Z that re-inserted the dismissed row would put it back on screen
 * with nothing on the timeline left to explain it. But each timeline step
 * drops exactly as many recordings as it made, so shortening the stack from
 * the middle would have some later undo eat an unrelated entry instead. A
 * neutralized recording pops as a no-op and keeps the count honest.
 */
export function removeEdit(id: string): void {
  const index = entries.findIndex((entry) => entry.record.id === id)
  if (index === -1) return
  const [removed] = entries.splice(index, 1)
  if (removed.record.sentAt) retired.add(removed.record)
  for (const mutation of mutations) {
    if (mutation.entry !== removed) continue
    mutation.previous = null
    mutation.removed = false
  }
  announce()
}

/**
 * A send that reached the agent queue carried these edits: stamp them, so the
 * next brief says so and the Send button knows nothing about them is new.
 * `numbers` is each item's number in that brief (`sentAs`).
 */
export function markEditsSent(
  ids: Iterable<string>,
  at: string,
  changeId: string | null,
  numbers?: ReadonlyMap<string, number>
): void {
  const wanted = new Set(ids)
  let changed = false
  for (const entry of entries) {
    if (!wanted.has(entry.record.id)) continue
    entry.record.sentAt = at
    entry.record.sentIn = changeId
    const number = numbers?.get(entry.record.id)
    if (number) entry.record.sentAs = number
    else delete entry.record.sentAs
    changed = true
  }
  if (changed) announce()
}

/**
 * Records what the code gave for a sent edit (`annotations/landing.ts`).
 *
 * Not a recording for undo, and not a mutation `dropLastEdit` can take back:
 * the landing is a fact about the source, and the writer's step for this edit
 * goes inert once it is set (`editSettled`), so Cmd+Z cannot write the old
 * value back over code that has landed.
 */
export function setLanding(id: string, landing: EditLanding): void {
  const entry = entries.find((candidate) => candidate.record.id === id)
  if (!entry || !entry.record.sentAt) return
  entry.record.landing = landing
  announce()
}

/**
 * Sent rows taken off the list. Kept by identity, not on the record, because
 * the record is the serializable half and this is a fact about the timeline.
 */
const retired = new WeakSet<EditRecord>()

/**
 * Is this edit past the point where the editor may write its preview again?
 *
 * True once its landing was checked, or once it was sent and then taken off
 * the list. The writer's undo step for such an edit does nothing: replaying it
 * would put the old value inline over whatever the code gives now.
 */
export function editSettled(record: EditRecord): boolean {
  return record.landing !== undefined || retired.has(record)
}

// Exported for test/annotation-cases.mjs, outbox-rows-cases and app-chooser-cases.
export function clearEdits(): void {
  waiting.length = 0
  if (!entries.length && !mutations.length) return
  entries.length = 0
  mutations.length = 0
  announce()
}

/**
 * Takes the last recording back, for undo.
 *
 * An undone edit MUST leave the journal, and this is the single most important
 * line in the feature: the outbox is handed to an agent, and an entry the
 * designer explicitly reversed with Cmd+Z is an instruction to put back the
 * thing they just took out. Wrong in the one direction that destroys trust in
 * both halves of the panel at once.
 *
 * Not "delete the newest entry", though, for the reason `Mutation` gives: ten
 * nudges are one entry, and one undo is one nudge. The entry goes back to the
 * `to` it had before the last recording, and only disappears when that
 * recording is what created it.
 */
export function dropLastEdit(): void {
  const mutation = mutations.pop()
  if (!mutation) return

  if (!mutation.previous) {
    const index = entries.indexOf(mutation.entry)
    if (index !== -1) entries.splice(index, 1)
  } else {
    mutation.entry.record.to = mutation.previous.to
    if (mutation.previous.sentAt) {
      mutation.entry.record.sentAt = mutation.previous.sentAt
      mutation.entry.record.sentIn = mutation.previous.sentIn
      if (mutation.previous.sentAs) mutation.entry.record.sentAs = mutation.previous.sentAs
    }
    if (mutation.previous.token) mutation.entry.record.token = mutation.previous.token
    else delete mutation.entry.record.token
    if (mutation.previous.pageWidth) mutation.entry.record.pageWidth = mutation.previous.pageWidth
    else delete mutation.entry.record.pageWidth
    // Back where it was, not on the end: the outbox reads in the order things
    // happened, and an undo does not make an old edit new.
    if (mutation.removed) {
      entries.splice(Math.min(mutation.index, entries.length), 0, mutation.entry)
    }
  }
  announce()
}

/**
 * Takes the last recording off the stack WITHOUT putting its row back, for an
 * undo that skips a settled edit.
 *
 * The recording still has to leave: each step pops exactly as many as it
 * pushed, and one left behind would be popped by the NEXT undo, reverting a row
 * that step never touched. But a settled row is a fact about the source (it
 * landed, or it was sent and withdrawn), so the row stays as it reads.
 */
export function forgetLastEdit(): void {
  mutations.pop()
}

/**
 * One row, by id, for a caller that has to act on it rather than draw it.
 *
 * `edits()` hands out a list for rendering; this answers the single question
 * "what was this row" without making the caller scan that list. Returned as-is
 * rather than cloned, because the one caller — `core/withdraw.ts` — reads it
 * and never writes it, and a clone would only invite somebody to mutate the
 * copy and wonder why nothing happened.
 */
export function editRecord(id: string): EditRecord | null {
  return entries.find((entry) => entry.record.id === id)?.record ?? null
}

/**
 * The live node a row is about.
 *
 * Deliberately NOT a field on `EditRecord`, which is the serializable half and
 * goes to briefs and clipboards where a DOM node means nothing. It lives on the
 * private `JournalEntry` for the collapse rule, and this is the one door out —
 * opened because withdrawing a change needs the element both to un-queue the
 * operation and to put the preview back, and a descriptor can do neither.
 *
 * Null once the app has re-rendered the node away, which is a real state rather
 * than an error: the row is still droppable, there is simply nothing left on
 * screen to revert.
 */
export function editElement(id: string): LayerElement | null {
  // The entry stores it as a plain `Element` because that is all the collapse
  // rule needs to compare by identity. Every element that reaches the journal
  // came from a selection, so it is a `LayerElement`; the cast states that
  // rather than widening the field and making every reader re-narrow it.
  return (entries.find((entry) => entry.record.id === id)?.element as LayerElement) ?? null
}

/* ---------- the tab-session copy (see the header) ---------- */

/** A copy past this many rows is a session nobody reloads into; the newest are kept. */
const SAVE_LIMIT = 300
const SAVE_DELAY_MS = 150

/**
 * Unsent edits read back after a reload and not yet put back (their element
 * may render late). Saved with the rest, so a second reload in that moment
 * does not lose them.
 */
const waiting: EditRecord[] = []
let saveTimer: ReturnType<typeof setTimeout> | null = null
let persisting = false

function portable(record: EditRecord): EditRecord {
  return JSON.parse(JSON.stringify(record)) as EditRecord
}

/** Write the copy now, under this page's key, and name this page as the last one. */
export function saveJournal(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  if (!persisting) return
  const records = [...entries.map((entry) => entry.record), ...waiting].slice(-SAVE_LIMIT)
  const key = editsSessionKey()
  writeSession(key, records.length ? JSON.stringify({ v: 1, edits: records.map(portable) }) : null)
  writeSession(editsLastKey(), key)
}

function saveSoon(): void {
  if (!persisting || saveTimer) return
  saveTimer = setTimeout(saveJournal, SAVE_DELAY_MS)
  ;(saveTimer as { unref?: () => void }).unref?.()
}

function isSavedEdit(value: unknown): value is EditRecord {
  if (!value || typeof value !== "object") return false
  const record = value as Record<string, unknown>
  const target = record.target as Record<string, unknown> | null | undefined
  return (
    typeof record.id === "string" &&
    typeof record.createdAt === "string" &&
    typeof record.property === "string" &&
    typeof record.from === "string" &&
    typeof record.to === "string" &&
    (target === null || (typeof target === "object" && target !== undefined && typeof target.selector === "string"))
  )
}

/**
 * Start keeping the copy, and hand back what the last page left, but only
 * when the last page was this one (a reload). Anything else is a navigation,
 * and its copy is dropped: today's rule for leaving a page stands. Called
 * once per page, by `restoreAfterReload` in `actions.ts`.
 */
export function startJournalCopy(): EditRecord[] {
  if (persisting) return []
  persisting = true
  const key = editsSessionKey()
  const reloaded = readSession(editsLastKey()) === key && navigationWasReload()
  const raw = readSession(key)
  writeSession(key, null)
  onEditsChange(saveSoon)
  if (typeof window !== "undefined") window.addEventListener("pagehide", saveJournal)
  if (!reloaded || !raw) return []
  try {
    const parsed = JSON.parse(raw) as { v?: number; edits?: unknown }
    if (parsed.v !== 1 || !Array.isArray(parsed.edits)) return []
    return parsed.edits.filter(isSavedEdit).filter((record) => !entries.some((entry) => entry.record.id === record.id))
  } catch {
    return []
  }
}

/**
 * Did the browser load this document as a reload (`location.reload()`, the
 * dev server's full reload, the reload button)? A link or an address typed
 * to the same page is a navigation, and keeps today's rule. Where the
 * Navigation Timing entry is missing, the last-page key alone decides.
 */
function navigationWasReload(): boolean {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined
    return entry ? entry.type === "reload" : true
  } catch {
    return true
  }
}

/** The unsent edits still waiting to be put back (saved with the rest). */
export function setWaitingEdits(records: readonly EditRecord[]): void {
  waiting.length = 0
  waiting.push(...records)
  saveSoon()
}

/** Test seam: the journal is module state, and a case must start empty. */
export function resetJournalForTest(): void {
  entries.length = 0
  mutations.length = 0
  waiting.length = 0
  sequence = 0
}
