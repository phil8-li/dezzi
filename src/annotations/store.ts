/**
 * The annotation store: the notes, the settings, and who is listening.
 *
 * Deliberately shaped like `core/store.ts` — a module-scoped value, a listener
 * set, and no framework — because the same rule applies for the same reason:
 * the canvas paints markers, the panel lists them, and the brief serializes
 * them, and three readers of one fact must not each keep their own copy.
 *
 * Notes live HERE and edits live in `journal.ts`, separately, until something
 * asks for both. They are produced by unrelated machinery — one by a pointer
 * gesture, one by every write the editor makes — and merging them at the
 * source would put the writer's hot path through this module for no reason.
 *
 * Where a note is FILED is not this module's argument to make. A note belongs to
 * one app and one page, and `core/app-scope.ts` owns both the key and the
 * reasoning behind it — anything else the editor remembers between reloads has
 * to be filed the same way, and two implementations of "which app is this" would
 * eventually disagree about one session.
 */

import { adoptFormerScopes, adoptUnscoped, appScopedKey, formerScopedKeys, readStored, resetScopedForTest, writeStored } from "../core/app-scope"
import { createEmitter, isRecord } from "../core/dom"
import { canvasWidth } from "../shell/insets"
import { isSketch, isStrokes } from "./sketch"
import {
  DEFAULT_SETTINGS,
  type AnnotationRecord,
  type AnnotationRect,
  type AnnotationSettings,
  type AnnotationTarget,
} from "./types"

/**
 * Per app and per page. The prefix alone is not a key — `storageKey()` builds
 * the rest.
 *
 * Notes are about what is on screen, and `/pricing` and `/settings` share
 * nothing worth carrying between them. Agentation keys its own local store the
 * same way, and the reason shows up the first time you annotate two routes and
 * come back to find one list holding both. The app half arrived later with the
 * chooser, and `core/app-scope.ts` is where that argument is written down.
 */
const STORAGE_PREFIX = "dezzi.annotations."

/**
 * Deliberately NOT app-scoped, unlike the notes.
 *
 * Read `AnnotationSettings` and every field in it is a fact about how the person
 * works: how verbose they want the brief, which marker colour is legible to them
 * against the page they are on, whether a click while annotating should reach
 * the app. None of them is a fact about an app. Scoping these would mean the
 * designer who picked a marker colour that survives a red page gets the default
 * blue back the moment they switch apps, and sets it again per app forever.
 *
 * `hideUntilRestart` is the one field that must not travel between sessions at
 * all, and it already does not — `load()` refuses it on read, whichever key it
 * arrived under.
 */
const SETTINGS_KEY = "dezzi.annotation-settings"

/**
 * Notes older than this are dropped on read.
 *
 * A week is long enough that a note survives a weekend, and short enough that
 * a stale list never becomes the thing that makes the feature untrustworthy.
 * The same window Agentation uses, and for the same reason.
 */
const RETENTION_DAYS = 7

let notes: AnnotationRecord[] = []
let settings: AnnotationSettings = { ...DEFAULT_SETTINGS }
let settingsLoaded = false
/**
 * The key `notes` was read from, or null before the first read.
 *
 * A key and not a `loaded` flag, because "loaded" is per PAGE. A router's
 * `pushState` moves the pathname without reloading this module, and a flag
 * that said "already loaded" kept page A's notes on screen at /b and then
 * filed them under /b's key on the next write — the two routes pooled into one
 * list, the exact failure the per-page key exists to prevent. Every reader and
 * writer goes through `notesForPage()`, which compares this to the key for the
 * page the document is on NOW and reloads when they differ:
 *
 *   null   --first read-------------> key(A)
 *   key(A) --read/write on A---------> key(A)
 *   key(A) --read/write on B (route)-> key(B)   (A's notes stay filed under A)
 *
 * An undo step or a send that started on A carries key(A) (`notesPageKey`), and
 * its later write goes to A's stored list whichever page is on screen by then.
 */
let notesKey: string | null = null

const notesEmitter = createEmitter("annotation")
const settingsEmitter = createEmitter("annotation settings")
const announce = notesEmitter.emit
const announceSettings = settingsEmitter.emit

/**
 * The key for this app's copy of this page's notes.
 *
 * Two halves, added for different reasons. The pathname predates the app
 * chooser and stays: two ROUTES of one app are still two sets of notes. The app
 * half is what the chooser made necessary, because switching apps is a reload of
 * the same document on the same path — without it the shop's notes are what the
 * docs site opens with.
 *
 * Recomputed on every call rather than held in a constant. Holding it would be
 * safe for the app half, which `appScope()` derives from `config` and `config`
 * is frozen at module load, so nothing can change it under a live page. It would
 * not be safe for the pathname, which moves whenever the document does.
 */
function storageKey(): string {
  return appScopedKey(STORAGE_PREFIX)
}

/* ---------- the edit journal's tab-session copy (annotations/journal.ts) ---------- */

/**
 * Where the journal keeps its copy for a reload: `sessionStorage`, so it dies
 * with the tab, filed per app and per page like the notes, so two apps and
 * two pages never mix. `EDITS_LAST_KEY` names the page that unloaded last,
 * which is what tells a reload (the same page again) from a navigation.
 */
const EDITS_SESSION_PREFIX = "dezzi.edits."
const EDITS_LAST_KEY = "dezzi.edits.last"

export function editsSessionKey(): string {
  const key = appScopedKey(EDITS_SESSION_PREFIX)
  adoptFormerSession(key)
  return key
}

/**
 * The journal's copy follows the notes to the project's bucket. A reload just
 * after the editor started filing by project finds the copy, and the name of
 * the page that unloaded last, under the app's old address; both are carried
 * to the project's key, once per page, so that reload still brings its edits
 * back. The old copy stays, like the notes' (`adoptFormerScopes`).
 */
const sessionAdopted = new Set<string>()
function adoptFormerSession(key: string): void {
  if (sessionAdopted.has(key)) return
  sessionAdopted.add(key)
  const last = readSession(EDITS_LAST_KEY)
  if (last === null || last === key || !formerScopedKeys(EDITS_SESSION_PREFIX).includes(last)) return
  const value = readSession(last)
  if (value !== null && readSession(key) === null) writeSession(key, value)
  writeSession(EDITS_LAST_KEY, key)
}

export function editsLastKey(): string {
  return EDITS_LAST_KEY
}

/** Never throws: storage can be blocked or full, and a lost copy is a lost reload, not a lost editor. */
export function readSession(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeSession(key: string, value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key)
    else window.sessionStorage.setItem(key, value)
  } catch {
    // Blocked or full: the edits live until the page goes, as they always did.
  }
}

/**
 * The key a build from before the chooser wrote to, and the only thing that
 * still reads it.
 *
 * It has to be this string exactly. Adopting from a key nothing ever wrote to
 * succeeds silently and leaves the designer reloading into the new build to find
 * yesterday's notes gone, which is the failure the adoption exists to prevent.
 */
function legacyStorageKey(): string {
  return `${STORAGE_PREFIX}${window.location.pathname}`
}

function withinRetention(note: AnnotationRecord): boolean {
  const age = Date.now() - Date.parse(note.createdAt)
  return Number.isFinite(age) ? age < RETENTION_DAYS * 24 * 60 * 60 * 1000 : true
}

/**
 * A rect the painter can subtract a scroll offset from, or nothing.
 *
 * `AnnotationRect` is four required numbers in the type and that is worth
 * exactly as much as the source of the object: this one is `JSON.parse` of a
 * string out of `localStorage`, which anything on the machine can write and
 * which a build from any past or future version may have written. The compiler
 * is asserting a shape it never saw.
 */
function isRect(value: unknown): value is AnnotationRect {
  if (!value || typeof value !== "object") return false
  const rect = value as Record<string, unknown>
  // Finite, not merely `number`: `JSON.parse` yields no NaN, but a rect built
  // from one arrives as null and would put the marker at `NaN` px, which paints
  // nothing and reports no error.
  return (["x", "y", "width", "height"] as const).every(
    (axis) => typeof rect[axis] === "number" && Number.isFinite(rect[axis] as number)
  )
}

/**
 * One stored note, or nothing — the boundary the rest of this module trusts.
 *
 * Every field the painter and the panel read without checking is required here,
 * because a record missing one is not a note with a gap in it: `paint` runs on
 * every frame and reads `note.rect.x` on the fallback path, so a single rect-less
 * record throws inside the `requestAnimationFrame` callback, takes the whole
 * overlay draw down with it, and does it again on the next frame. The editor
 * that lands in is not missing one pin — it has no selection outline, no hover
 * highlight and no pins at all, with a console error that names the painter
 * rather than the data. It was a seeded record with no `rect` that produced
 * exactly that, and nothing between the storage read and the frame had an
 * opinion about the shape.
 *
 * Dropped rather than repaired. A default rect would put somebody's note at the
 * top-left corner of a page it was never about, which is a wrong answer wearing
 * the costume of a right one; the note is unanchored and unrecoverable, and the
 * honest outcome is that it is gone.
 */
const VALID_OUTPUT_DETAILS = new Set(["compact", "standard", "detailed", "forensic"])
const VALID_AGENT_POLICIES = new Set(["ask", "auto"])
const isStrOrNull = (v: unknown): boolean => v === undefined || v === null || typeof v === "string"

function isStoredNote(value: unknown): value is AnnotationRecord {
  if (!isRecord(value)) return false
  const { id, comment, createdAt, selectedText, target, rect } = value
  if (typeof id !== "string" || !id || typeof comment !== "string" || typeof createdAt !== "string") return false
  if (!isStrOrNull(selectedText)) return false
  if (target !== undefined && target !== null) {
    if (!isRecord(target) || typeof target.tagName !== "string" || typeof target.selector !== "string" || !isStrOrNull(target.filePath)) {
      return false
    }
  }
  return isRect(rect)
}

/**
 * A drawing's stored strokes and words, kept only when the painter and the
 * brief can read them without a check, as `isRect` keeps a rect. The note
 * itself stays: without its strokes it is a note on its anchor element, which
 * is still what was said, where a dropped note would lose the words too.
 */
function withSketch(note: AnnotationRecord): AnnotationRecord {
  const { strokes, sketch, ...rest } = note
  return { ...rest, ...(isStrokes(strokes) ? { strokes } : {}), ...(isSketch(sketch) ? { sketch } : {}) }
}

/** The settings half: read once per document, whatever the page. */
function loadSettings(): void {
  if (settingsLoaded) return
  settingsLoaded = true

  const rawSettings = readStored(SETTINGS_KEY)
  if (rawSettings) {
    try {
      const parsed = JSON.parse(rawSettings) as Record<string, unknown>
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad settings")
      settings = { ...DEFAULT_SETTINGS, ...(parsed as Partial<AnnotationSettings>) }
      if (!VALID_OUTPUT_DETAILS.has(settings.outputDetail)) settings.outputDetail = DEFAULT_SETTINGS.outputDetail
      if (!VALID_AGENT_POLICIES.has(settings.agentPolicy)) settings.agentPolicy = DEFAULT_SETTINGS.agentPolicy
      for (const k of ["clearOnCopy", "blockPageInteractions", "sendOnSave"] as const) {
        if (typeof settings[k] !== "boolean") settings[k] = DEFAULT_SETTINGS[k]
      }
      /*
       * Migrate the old mixed `sendTarget` ("current" / "new") into `sendMode`
       * so an existing user who picked "New chat" or "Current chat" keeps that
       * chat preference without losing their connected local harness agent.
       */
      if (parsed.sendTarget === "current" || parsed.sendTarget === "new") {
        if (parsed.sendMode !== "current" && parsed.sendMode !== "new") {
          settings.sendMode = parsed.sendTarget
        }
        settings.sendTarget = null
      }
      if (settings.sendMode !== "current" && settings.sendMode !== "new") {
        settings.sendMode = null
      }
      if (
        settings.sendTarget !== null &&
        settings.sendTarget !== "panel" &&
        settings.sendTarget !== "mcp" &&
        !(typeof settings.sendTarget === "string" && settings.sendTarget.startsWith("agent:") && settings.sendTarget.length > "agent:".length)
      ) {
        settings.sendTarget = null
      }
      const rawProjects = parsed.agentProjects
      const cleanProjects: Record<string, string> = {}
      if (rawProjects && typeof rawProjects === "object" && !Array.isArray(rawProjects)) {
        for (const [key, value] of Object.entries(rawProjects as Record<string, unknown>)) {
          if (typeof key === "string" && key.length > 0 && key.length <= 128 && typeof value === "string" && value.length > 0 && value.length <= 64) {
            cleanProjects[key] = value
            if (Object.keys(cleanProjects).length >= 100) break
          }
        }
      }
      settings.agentProjects = cleanProjects
      const rawGroups = parsed.agentGroups
      const cleanGroups: Record<string, string> = {}
      if (rawGroups && typeof rawGroups === "object" && !Array.isArray(rawGroups)) {
        for (const [key, value] of Object.entries(rawGroups as Record<string, unknown>)) {
          if (typeof key === "string" && key.length > 0 && key.length <= 192 && typeof value === "string" && value.length > 0 && value.length <= 128) {
            cleanGroups[key] = value
            if (Object.keys(cleanGroups).length >= 100) break
          }
        }
      }
      settings.agentGroups = cleanGroups
      const rawConfig = parsed.agentConfig
      const cleanConfig: Record<string, Record<string, string | boolean>> = {}
      if (rawConfig && typeof rawConfig === "object" && !Array.isArray(rawConfig)) {
        for (const [agentKey, map] of Object.entries(rawConfig as Record<string, unknown>)) {
          if (!agentKey || agentKey.length > 64 || !map || typeof map !== "object" || Array.isArray(map)) continue
          const entries: Record<string, string | boolean> = {}
          for (const [configId, value] of Object.entries(map as Record<string, unknown>)) {
            if (!configId || configId.length > 80) continue
            if (typeof value === "boolean" || (typeof value === "string" && value.length <= 200)) {
              entries[configId] = value
              if (Object.keys(entries).length >= 20) break
            }
          }
          if (Object.keys(entries).length > 0) {
            cleanConfig[agentKey] = entries
            if (Object.keys(cleanConfig).length >= 20) break
          }
        }
      }
      settings.agentConfig = cleanConfig
      /*
       * And keys the defaults DON'T have are dropped, which is the other half of
       * the same bargain.
       *
       * A retired setting is not inert once it is on disk: the spread above puts
       * it back into the live object, `persist` writes it out again, and it
       * outlives every build that ever read it. `includeComponents` is the first
       * one to go this way — the editor detects React or Angular itself now, so
       * a stored `false` is an answer to a question nobody asks. Filtering by
       * the defaults' own keys means the next retirement needs no code here —
       * and `markerColor` went the same way: pins wear the chrome's indigo
       * accent now, so a stored hex from the old swatches is simply dropped.
       */
      const live = settings as unknown as Record<string, unknown>
      for (const key of Object.keys(live)) {
        if (!(key in DEFAULT_SETTINGS)) delete live[key]
      }
    } catch {
      settings = { ...DEFAULT_SETTINGS }
    }
  }
  // Never restored, whatever is on disk: this one is per-tab by definition, and
  // a session that started with every marker hidden looks like a broken build.
  settings.hideUntilRestart = false
  /*
   * And `scope`, for a harder reason than "per tab".
   *
   * The switch that set it is gone from the settings fold, so a stored
   * `"editor"` is not a preference any more — it is a mode with no control to
   * leave by, on a session that would open with every click landing on the
   * editor's own panels instead of the app. `DEFAULT_SETTINGS` has always
   * claimed this value does not travel between sessions; it does, because
   * `persist` writes the whole blob, and this is the line that makes the claim
   * true. The key stays in the defaults on purpose: dropping it would make the
   * retirement filter above delete it from stored blobs, and `canvas.ts` still
   * reads it.
   */
  settings.scope = "app"
}

/**
 * Notes are rehydrated WITHOUT their live element.
 *
 * `element` is a DOM node and cannot be serialized, so a reloaded note paints
 * from its stored page rect alone. That is the honest state: the node it
 * pointed at may not exist any more, and a marker that silently re-attached
 * itself to whatever now sits at that selector would be a note about something
 * nobody wrote.
 *
 * Brings `notes` to the page the document is on now. True when it moved, so a
 * caller can tell the listeners the list they painted belongs to another page.
 */
function notesForPage(): boolean {
  const key = storageKey()
  if (key === notesKey) return false
  const moved = notesKey !== null
  notesKey = key
  // Whatever an older build left under the unscoped key belongs to somebody, and
  // nothing asks for that key any more. Moved here, before the read, so the
  // first load of the new build finds it: `adoptUnscoped` is a move rather than
  // a copy and refuses to run once this app's bucket has anything in it, both
  // for reasons written out at its own definition.
  // Notes filed under this project's old app addresses are copied in first, and
  // only into a bucket nothing has written (see `adoptFormerScopes`).
  adoptFormerScopes(formerScopedKeys(STORAGE_PREFIX), key)
  adoptUnscoped(legacyStorageKey(), key)
  notes = readNotes(key)
  return moved
}

/** The notes stored under `key`, through the shape and retention filters. */
function readNotes(key: string): AnnotationRecord[] {
  const raw = readStored(key)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    // Shape first, age second. `withinRetention` reads `createdAt` off a
    // record this function has not yet established IS a record, and the
    // painter downstream reads `rect` off it every frame — so the filter that
    // decides what a note IS has to run before anything reads a field.
    return parsed
      .filter(isStoredNote)
      .filter(withinRetention)
      .map((note) => ({ ...withSketch(note), element: null }))
  } catch {
    return []
  }
}

let storageListening = false

function watchStorage(): void {
  if (storageListening || typeof window === "undefined") return
  storageListening = true
  window.addEventListener("storage", (event) => {
    if (event.storageArea && event.storageArea !== window.localStorage) return
    if (event.key === null || event.key === SETTINGS_KEY) {
      // Preserve this tab's ephemeral `hideUntilRestart` across cross-tab setting writes.
      const prevHide = settings.hideUntilRestart
      settingsLoaded = false
      loadSettings()
      settings.hideUntilRestart = prevHide
      announceSettings()
      if (event.key === SETTINGS_KEY) announce()
    }
    if (notesKey !== null && (event.key === null || event.key === notesKey)) {
      const liveById = new Map<string, Element | null>()
      for (const existing of notes) {
        if (existing.element?.isConnected) liveById.set(existing.id, existing.element)
      }
      notes = readNotes(notesKey).map((note) => ({
        ...note,
        element: liveById.get(note.id) ?? null,
      }))
      announce()
    }
  })
}

/**
 * The read every function here starts with.
 *
 * A route change found by a READ is announced on a microtask rather than
 * inline: the reader may be a listener or the painter mid-frame, and calling
 * every listener from inside it would re-enter them. By the microtask the key
 * matches, so the listeners' own reads change nothing and cannot loop.
 */
function load(): void {
  watchStorage()
  loadSettings()
  if (notesForPage()) queueMicrotask(announce)
}

/**
 * Re-read the notes if the page moved, and tell the listeners at once.
 *
 * For a caller that knows the route may have changed (the canvas watches the
 * URL, because a router's `pushState` fires no event), so the pins and the
 * Changes tab follow the page without waiting for the next write.
 */
export function followPage(): void {
  loadSettings()
  if (notesForPage()) announce()
}

function writeNotes(key: string, list: AnnotationRecord[]): void {
  // `element` is dropped explicitly rather than left to `JSON.stringify` to
  // choke on: a DOM node in the payload throws a cyclic-structure error, which
  // would take the whole write down and lose the notes that CAN be stored.
  const portable = list.map(({ element: _element, ...rest }) => rest)
  writeStored(key, JSON.stringify(portable))
}

function persist(): void {
  writeNotes(notesKey ?? storageKey(), notes)
}

/** Every note for this page, oldest first. */
export function annotations(): AnnotationRecord[] {
  load()
  return notes
}

/**
 * The key the notes on screen are filed under. An undo step and a send capture
 * it when they start, because a router's `pushState` can move the document to
 * another page before they finish: a replay that read the key again then wrote
 * page A's note into page B's list, and a send stamped and cleared nothing on
 * the page it carried.
 */
export function notesPageKey(): string {
  load()
  return notesKey ?? storageKey()
}

/**
 * The notes filed under `key`, and how to write them back.
 *
 * The page on screen is the live list: written through `persist` and
 * announced. Any other page is read from storage and written straight back,
 * unannounced, because nothing on screen shows it; it loads like any page the
 * next time the document visits it. With no key, the page on screen.
 */
function bucket(key?: string): { list: AnnotationRecord[]; save: (next: AnnotationRecord[]) => void } {
  load()
  if (key === undefined || key === notesKey) {
    return {
      list: notes,
      save: (next) => {
        notes = next
        persist()
        announce()
      },
    }
  }
  return { list: readNotes(key), save: (next) => writeNotes(key, next) }
}

/** The notes filed under `key` (see `notesPageKey`), oldest first. */
export function annotationsAt(key: string): AnnotationRecord[] {
  return bucket(key).list
}

export const onAnnotationsChange = notesEmitter.on
export const onSettingsChange = settingsEmitter.on

/**
 * A counter, not a timestamp.
 *
 * Two markers dropped in the same millisecond are two notes, and an id that
 * collided would have the panel resolve both when the user dismissed one.
 */
let sequence = 0

/**
 * The canvas width as the app lays out at it now, or nothing when it reads as
 * zero. `journal.ts` stamps edits through it too, so a note and an edit made
 * side by side record one width.
 */
export function pageWidthNow(): { pageWidth?: number } {
  try {
    const width = Math.round(canvasWidth())
    return width > 0 ? { pageWidth: width } : {}
  } catch {
    return {}
  }
}

const targetOwner = new WeakMap<AnnotationTarget, { id: string; pageKey: string }>()

export function addAnnotation(
  input: Omit<AnnotationRecord, "id" | "createdAt">,
  pageKey?: string
): AnnotationRecord {
  const key = typeof pageKey === "string" ? pageKey : undefined
  const { list, save } = bucket(key)
  const resolvedKey = key ?? notesKey ?? storageKey()
  sequence += 1
  const note: AnnotationRecord = {
    ...pageWidthNow(),
    ...input,
    id: `ann-${sequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
  }
  if (note.target) targetOwner.set(note.target, { id: note.id, pageKey: resolvedKey })
  save([...list, note])
  return note
}

/** Patch one note. `key` names its page (`notesPageKey`); the page on screen without it. */
export function updateAnnotation(id: string, patch: Partial<AnnotationRecord>, key?: string): void {
  const { list, save } = bucket(key)
  if (!list.some((note) => note.id === id)) return
  save(list.map((note) => (note.id === id ? { ...note, ...patch, id: note.id } : note)))
}

/**
 * A target's source answer landed (`annotations/locate.ts` writes it onto the
 * target object in place). Resolves the owning `(noteId, pageKey)` so a slow
 * `/source/locate` reply still persists onto the originating page after SPA navigation.
 */
export function noteTargetResolved(
  target: AnnotationRecord["target"],
  noteId?: string,
  pageKey?: string
): void {
  if (!target) return
  load()
  const owned = targetOwner.get(target)
  const resolvedId = noteId ?? owned?.id
  const resolvedKey = pageKey ?? owned?.pageKey
  if (resolvedKey !== undefined && resolvedKey !== notesKey && resolvedId) {
    const { list, save } = bucket(resolvedKey)
    if (!list.some((note) => note.id === resolvedId)) return
    save(list.map((note) => (note.id === resolvedId ? { ...note, target } : note)))
    return
  }
  const match = resolvedId ? notes.some((note) => note.id === resolvedId) : notes.some((note) => note.target === target)
  if (!match) return
  if (resolvedId) {
    notes = notes.map((note) => (note.id === resolvedId ? { ...note, target } : note))
  }
  persist()
  announce()
}

/**
 * Deletes a note and hands back what it took, so the caller can offer it back.
 *
 * ## Why this returns something now
 *
 * Every other destructive act in this editor is recoverable. An element delete
 * and a style change go through `core/history.ts`; a revert restores what it
 * reverted; clearing every note arms first and says what it will cost. Deleting
 * ONE note was the last irreversible single click in the product — and it is
 * irreversible over the one thing on screen the user typed themselves. A note
 * cannot be recovered from a source file the way an edit can, because it was
 * never written to one.
 *
 * The row control is right to ask nothing, and `tab-annotations.ts` argues it:
 * a control used on most rows in a session cannot confirm every time. Confirm
 * and undo are alternatives rather than a pair, so the row keeps its single
 * click and this returns the note instead — the cheaper half for the reader as
 * well as for the code.
 *
 * The INDEX comes back with it because this list is ordered, and the order is
 * the order the notes were taken in. Restoring onto the end would quietly
 * reorder a brief the designer is about to hand over: a second edit nobody
 * asked for, made while undoing the first.
 */
export function removeAnnotation(id: string, key?: string): { note: AnnotationRecord; index: number } | null {
  const { list, save } = bucket(key)
  const index = list.findIndex((note) => note.id === id)
  if (index === -1) return null
  const note = list[index]
  save([...list.slice(0, index), ...list.slice(index + 1)])
  return { note, index }
}

/**
 * `removeAnnotation` for several ids at once, with one write and one announce.
 * Hands back each note with the index it had, oldest first, so restoring them
 * in that order puts every one back where it was.
 */
export function removeAnnotations(
  ids: Iterable<string>,
  key?: string
): Array<{ note: AnnotationRecord; index: number }> {
  const { list, save } = bucket(key)
  const wanted = new Set(ids)
  const taken = list.map((note, index) => ({ note, index })).filter(({ note }) => wanted.has(note.id))
  if (!taken.length) return taken
  save(list.filter((note) => !wanted.has(note.id)))
  return taken
}

/**
 * Puts a deleted note back where it was.
 *
 * The inverse of `removeAnnotation`, and deliberately NOT "add it again".
 * `addAnnotation` mints a fresh id and a fresh `createdAt`, so a note restored
 * through it would be a different note that merely reads the same: the new id
 * breaks any marker, row or pending handover still pointing at the old one, and
 * the new timestamp moves it in anything that sorts by age.
 *
 * Restored at the recorded index, clamped, because the list can have moved
 * while the toast was up — notes can be dropped from the canvas at any moment,
 * and the whole list can be cleared. A no-op if the id is somehow present
 * again, so that a double-pressed Undo cannot produce two of the same note.
 */
export function restoreAnnotation(note: AnnotationRecord, index: number, key?: string): void {
  const { list, save } = bucket(key)
  if (list.some((existing) => existing.id === note.id)) return
  const at = Math.max(0, Math.min(index, list.length))
  save([...list.slice(0, at), note, ...list.slice(at)])
}

/**
 * A send that reached the agent queue carried these notes. Not a step on the
 * undo timeline: it records what happened outside the editor, which Cmd+Z
 * cannot take back.
 */
export function markNotesSent(
  ids: Iterable<string>,
  at: string,
  changeId: string | null,
  key?: string,
  numbers?: ReadonlyMap<string, number>
): void {
  const { list, save } = bucket(key)
  const wanted = new Set(ids)
  if (!list.some((note) => wanted.has(note.id))) return
  save(
    list.map((note) =>
      wanted.has(note.id) ? { ...note, sentAt: at, sentIn: changeId, sentAs: numbers?.get(note.id) } : note
    )
  )
}

// Exported for test/annotation-cases.mjs, history-cases, layer-header-cases and toolbar-cases.
export function clearAnnotations(): void {
  load()
  if (!notes.length) return
  notes = []
  persist()
  announce()
}

export function annotationSettings(): AnnotationSettings {
  load()
  return settings
}

export function updateSettings(patch: Partial<AnnotationSettings>): void {
  load()
  const next = { ...settings, ...patch }
  settings = next
  // `hideUntilRestart` is written out with the rest and filtered on read, which
  // is cheaper than maintaining a second key and cannot drift out of sync with
  // it. `load()` forces it back to false.
  writeStored(SETTINGS_KEY, JSON.stringify(next))
  announceSettings()
  // The marker layer reads BOTH — colour and visibility live in settings, and
  // nothing else would tell it to repaint.
  announce()
}

/**
 * Whether markers should be on screen at all right now.
 *
 * Asked as a function, for the same reason `editorOwnsInput()` is: two readers
 * of "should this be painted" that each assemble the answer themselves will
 * disagree, and the symptom is a marker layer that is half there.
 */
export function markersVisible(): boolean {
  return !annotationSettings().hideUntilRestart
}

/* ---------- which marker layer owns the canvas ---------- */

/**
 * There are two things that pin a badge to an element, and only one of them may
 * be on screen.
 *
 * A note pin and an audit badge are drawn at the same place by construction:
 * both anchor to the TOP-LEFT corner of the element they are about, because
 * that is the one corner every box has in the same place whatever its size and
 * whatever its writing direction. Run both layers at once on a real page and
 * the badges do not sit beside each other, they sit ON each other — a 22px disc
 * and a 20px plate sharing a coordinate, with whichever was appended last
 * covering the other. Neither is then readable, neither is clickable, and the
 * one that lost is invisible rather than obviously hidden, which is worse: the
 * user reads it as a note that was never saved, or as an audit finding the
 * editor failed to mark.
 *
 * So the two layers are exclusive, and the exclusion is ONE VALUE rather than a
 * boolean each. Two booleans spell four states and only three of them are
 * describable — the fourth is "both", which is exactly the broken screen above.
 * This is the same argument `core/store.ts` makes for `EditorMode` over its
 * `interactive`/`annotating` pair, and it is here for the same reason: an
 * illegal combination that cannot be represented needs no call site to remember
 * to clear the other flag.
 *
 * It lives in the ANNOTATION store, not the lint store, because the annotation
 * layer is the one that ships without the other. The canvas pins have to know
 * whether they are the layer in charge whether or not an audit has ever been
 * run, and an import from `annotations` into `lint` — the direction this way
 * round — is the one that keeps notes working on a page that has no linter.
 *
 * Two values and not three. There is no `"none"`, because "show nothing" is
 * already sayable and adding a third state would give it a second spelling: the
 * notes layer in charge with `hideUntilRestart` set paints no pins, and the
 * audit is not the layer in charge, so the canvas is clean. A third value would
 * be a state two settings could disagree about, which is the whole thing this
 * type exists to prevent.
 */
type MarkerLayer = "notes" | "audit"

/**
 * Notes by default, because notes are what exists before an audit is run.
 *
 * Not persisted, and that matches `hideUntilRestart`'s reasoning: a session
 * that opened showing audit badges from yesterday's run — over findings nobody
 * has re-measured — would be the editor asserting something it has not checked.
 */
let activeLayer: MarkerLayer = "notes"

const layerEmitter = createEmitter("marker layer")

export function markerLayer(): MarkerLayer {
  return activeLayer
}

export function setMarkerLayer(next: MarkerLayer): void {
  if (activeLayer === next) return
  activeLayer = next
  layerEmitter.emit()
  announceSettings()
  announce()
}

export const onMarkerLayerChange = layerEmitter.on

/**
 * Whether the NOTE pins specifically should be painted.
 *
 * Assembled here rather than at the two places in `canvas.ts` that ask, for the
 * reason `markersVisible` gives one function up: the moment two readers each
 * combine the hide setting with the active layer themselves, one of them will
 * be updated and the other will not, and the symptom is a pin layer that paints
 * but never repaints — or repaints forever with nothing in it.
 */
export function notePinsVisible(): boolean {
  return markersVisible() && activeLayer === "notes"
}

/** Test seam: drop everything in memory without touching what is stored. */
export function resetAnnotationsForTest(): void {
  resetScopedForTest()
  sessionAdopted.clear()
  notes = []
  settings = { ...DEFAULT_SETTINGS }
  settingsLoaded = false
  notesKey = null
  sequence = 0
  activeLayer = "notes"
}
