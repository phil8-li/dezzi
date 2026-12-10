/**
 * The note operations a person performs, each one a step on the editor's single
 * undo timeline.
 *
 * Notes and edits used to have two ways back. An edit went through
 * `core/history.ts`, so Cmd+Z took it back; a note had a toast with its own
 * Undo button for a delete and nothing at all for a pin or a rewrite, so Cmd+Z
 * after pinning a note reverted the padding change made before it instead. One
 * list in the Changes tab and two timelines behind it is the list lying about
 * what Undo will do.
 *
 * So every note gesture records here, beside the writer's steps, and the store
 * keeps its raw primitives for the replays — the same split `core/writer.ts`
 * uses between its public writes and the private ones a step calls. A replay
 * through these functions would record the inverse of the inverse and Cmd+Z
 * would oscillate; a replay through the store records nothing, by construction.
 *
 * Every inverse is written to survive the list having moved under it: a note
 * cleared by "Clear on copy" makes the step that pinned it a no-op rather than
 * an error, because `removeAnnotation` answers null for an id it does not hold
 * and `restoreAnnotation` refuses an id already present.
 *
 * Every step also carries the page it was taken on (`notesPageKey`). A router's
 * `pushState` keeps this timeline but moves the notes on screen to another
 * page, and a replay that asked for "this page" then put /pricing's deleted
 * note into /settings' list.
 */

import { after } from "../core/dom"
import { record, undoStep, type HistoryStep } from "../core/history"
import {
  addAnnotation,
  annotations,
  removeAnnotation,
  notesPageKey,
  removeAnnotations,
  restoreAnnotation,
  updateAnnotation,
} from "./store"
import type { AnnotationRecord, EditRecord } from "./types"
import { createWriter, type Writer } from "../core/writer"
import type { LayerElement } from "../core/types"
import { plural } from "../core/format"
import { editNoteText } from "./edit-words"
import { findEditElement, restoreSentEdit, setWaitingEdits, startJournalCopy } from "./journal"

/** Pin a new note. Undo takes it off the page; redo puts back the SAME note. */
export function pinNote(input: Parameters<typeof addAnnotation>[0], pageKey?: string): AnnotationRecord {
  const page = pageKey ?? notesPageKey()
  const note = addAnnotation(input, page)
  let index = annotations().findIndex((entry) => entry.id === note.id)
  if (index === -1) index = 0
  record({
    label: "Pin note",
    undo: () => {
      const removed = removeAnnotation(note.id, page)
      if (removed) index = removed.index
    },
    redo: () => restoreAnnotation(note, index, page),
  })
  return note
}

/**
 * Rewrite a note's words. A rewrite to the same words is not a step.
 *
 * New words are a new request, so a rewrite takes the note's "sent" stamp off,
 * and undo puts it back with the old words.
 */
export function rewriteNote(id: string, comment: string, pageKey?: string): void {
  const page = pageKey ?? notesPageKey()
  const before = annotations().find((note) => note.id === id)
  if (!before || before.comment === comment) return
  const previous = { comment: before.comment, sentAt: before.sentAt, sentIn: before.sentIn, sentAs: before.sentAs }
  const next = { comment, sentAt: undefined, sentIn: undefined, sentAs: undefined }
  updateAnnotation(id, next, page)
  record({
    label: "Edit note",
    undo: () => updateAnnotation(id, previous, page),
    redo: () => updateAnnotation(id, next, page),
  })
}

/**
 * Delete one note, and hand back the step so the caller can offer it back.
 *
 * The toast's Undo is `undoNoteStep(step)`, which is Cmd+Z when the delete is
 * still the newest thing on the timeline — so the two can never disagree about
 * whether the note came back.
 */
export function deleteNote(
  id: string
): { note: AnnotationRecord; index: number; step: HistoryStep } | null {
  const page = notesPageKey()
  const removed = removeAnnotation(id, page)
  if (!removed) return null
  const { note, index } = removed
  const step = record({
    label: "Delete note",
    undo: () => restoreAnnotation(note, index, page),
    redo: () => {
      removeAnnotation(note.id, page)
    },
  })
  return { note, index, step }
}

/**
 * Delete every note, as ONE step — Cmd+Z brings the whole set back, in order.
 * Returns how many went. Production calls `clearNotesStep`; `history-cases`
 * still pins this one.
 */
export function clearNotes(): number {
  return clearNotesStep()?.count ?? 0
}

/** `clearNotes`, handing back the step too so a toast can offer it back. */
export function clearNotesStep(): { count: number; step: HistoryStep } | null {
  return removeNotesStep(annotations().map((note) => note.id))
}

/**
 * Delete the named notes as ONE step, in their order. "Clear on copy or send"
 * comes through here with the ids the brief carried, so a note pinned while the
 * send was in flight stays, and Cmd+Z brings the cleared ones back. `page` is
 * the page the brief was built on, when the caller captured it before an await.
 */
export function removeNotesStep(
  ids: Iterable<string>,
  page: string = notesPageKey()
): { count: number; step: HistoryStep } | null {
  const taken = removeAnnotations(ids, page)
  if (!taken.length) return null
  const step = record({
    label: taken.length === 1 ? "Delete note" : `Delete ${taken.length} notes`,
    undo: () => {
      for (const { note, index } of taken) restoreAnnotation(note, index, page)
    },
    redo: () => {
      for (const { note } of taken) removeAnnotation(note.id, page)
    },
  })
  return { count: taken.length, step }
}

/**
 * A toast's Undo for a step it announced: the timeline's own undo when the step
 * is still the newest; otherwise the step's inverse alone, which is safe for
 * a note because every note inverse is idempotent and touches only that note.
 * Taking the step off the timeline in the second case is not possible without
 * reordering it, so the step stays — and its later undo is a no-op.
 */
export function undoNoteStep(step: HistoryStep): void {
  if (!undoStep(step)) step.undo()
}

/* ---------- edits back after a full reload (roadmap wave 3, K4 and K5) ---------- */

/** How long an unsent edit may wait for its element and its value after a reload. */
const RESTORE_WINDOW_MS = 5000
const RESTORE_TRY_MS = 250

/**
 * Put the journal back after a full reload of this same page, once per page.
 *
 * Sent edits come back at once as rows (`restoreSentEdit`): they are receipts,
 * and the poller then says what became of each one, so a run still going
 * shows Working and its card again. Unsent edits come back only when the
 * page gives exactly what each was a diff against: the element is found again
 * by its captured selector and text, and `writer.replayEdit` checks the value
 * and puts the preview back as one undo step per edit (Cmd+Z after a reload
 * takes them back newest first, as before it). The app may render late, so
 * each waits up to five seconds; what is still not back then is dropped, and
 * one toast says how many. An icon swap is never put back (see `replayEdit`).
 */
export function restoreAfterReload(options: {
  toast: (message: string, kind?: "info" | "error") => void
  /** Test seam: the writer to replay through. */
  writer?: Writer
  /** Test seam: how long an unsent edit may wait for its element and value. */
  waitMs?: number
}): void {
  const saved = startJournalCopy()
  if (!saved.length) return
  for (const edit of saved) if (edit.sentAt) restoreSentEdit(edit)
  let waiting = saved.filter((edit) => !edit.sentAt)
  if (!waiting.length) return
  const writer = options.writer ?? createWriter()
  const originPath = window.location.pathname
  const deadline = Date.now() + (options.waitMs ?? RESTORE_WINDOW_MS)
  let dropped = 0

  const attempt = (): void => {
    // Abort reload restoration cleanly if SPA routing moved to another page.
    if (window.location.pathname !== originPath) {
      waiting = []
      return
    }
    const still: EditRecord[] = []
    for (const edit of waiting) {
      const element = findEditElement(edit)
      const result = element ? writer.replayEdit(element as LayerElement, edit, editNoteText(edit)) : "differs"
      if (result === "unsupported") dropped += 1
      else if (result === "differs") still.push(edit)
    }
    waiting = still
    if (waiting.length && Date.now() < deadline) {
      setWaitingEdits(waiting)
      after(RESTORE_TRY_MS, attempt)
      return
    }
    dropped += waiting.length
    waiting = []
    setWaitingEdits([])
    if (dropped) options.toast(`${plural(dropped, "edit")} could not be put back after the page reloaded.`, "error")
  }
  attempt()
}
