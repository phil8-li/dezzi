/**
 * Taking one change back, from anywhere in the list, in any order.
 *
 * The Changes tab has a delete button on every row. Dropping a row withdraws
 * the change behind it: the note leaves the outbox, so no brief carries it, and
 * the preview on the page goes back to what it was before the edit.
 *
 * WHY IT CAN BE ORDER-FREE, which is the part worth understanding. Undo is a
 * timeline and has to be walked backwards — step 7 before step 3 — because
 * steps compose. This is not undo. A ROW is one (element, property), and the
 * journal collapses every repeat of that pair onto the same row, so no two rows
 * can ever describe the same property of the same element. Rows are therefore
 * independent by construction, and dropping the third of seven cannot disturb
 * the other six. The collapse rule that exists to keep three hundred drag
 * frames from becoming three hundred rows is the same rule that makes arbitrary
 * withdrawal safe.
 *
 * The preview reverts for the same reason. Restoring a row's `from` would be
 * reckless if a later row could have written the same property afterwards —
 * it would clobber that later value — and collapse is the guarantee that no
 * later row did.
 *
 * WHAT THIS IS NOT. It does not touch the history stack. Cmd+Z still owns the
 * timeline, and a withdrawn row leaves its history step in place, neutralized
 * in the journal by `removeEdit` exactly as a dismissal always was. Undo after
 * a withdrawal pops a step whose journal work is already gone, and that pops as
 * a no-op — see the `mutations` design note in `annotations/journal.ts`.
 */

import { landingFor } from "../annotations/change-state"
import { editElement, editRecord, edits, removeEdit } from "../annotations/journal"
import { previewIsWriters } from "../annotations/landing"
import type { EditRecord } from "../annotations/types"
import { DELETED_ATTRIBUTE } from "./dom"
import type { LayerElement } from "./types"

/**
 * The `display` another row still previews on `element`, or null. The layers
 * eye hides an element as a `display: none` row of its own, and withdrawing a
 * deletion of that element must leave it hidden.
 */
function displayHeldByAnotherRow(element: LayerElement): string | null {
  const row = edits().find((record) => record.property === "display" && editElement(record.id) === element)
  return row ? row.to : null
}

/**
 * Put the element back the way it looked before this row.
 *
 * Only the preview: the inline style or attribute the writer set to show the
 * change. A deletion is its own case because it was never a style — the
 * element is still in the page, marked and hidden, so undoing it means taking
 * the mark off rather than restoring a value.
 */
/**
 * Take a deletion's preview off: the mark goes, and the element shows again
 * unless another row still hides it. False when it was not marked.
 */
export function unhideDeleted(element: LayerElement): boolean {
  if (!element.hasAttribute(DELETED_ATTRIBUTE)) return false
  element.removeAttribute(DELETED_ATTRIBUTE)
  const held = displayHeldByAnotherRow(element)
  if (held) element.style.setProperty("display", held)
  else element.style.removeProperty("display")
  return true
}

function revertPreview(element: LayerElement, record: EditRecord): boolean {
  const { property, from, fromInline } = record
  if (property === "remove") return unhideDeleted(element)
  /*
   * An attribute row's `from` is the writer's `attributeWord`: "" for an
   * attribute that was absent, "true" for an empty one. Absent comes back
   * absent; "true" is written as "true", which a boolean attribute reads the
   * same as "".
   */
  if (property.startsWith("attribute:")) {
    const name = property.slice("attribute:".length)
    if (from) element.setAttribute(name, from)
    else element.removeAttribute(name)
    return true
  }
  // `class`, `icon` and `text` are sentinels, not CSS: there is no inline
  // declaration to take back, and the live attribute is the only record of the
  // change. Reverting those would mean re-running the writer backwards, which
  // is undo's job and not this one — the row leaves, the pixels stay, and the
  // toast says so.
  if (property === "class" || property === "icon" || property === "text" || property === "reorder") return false

  const style = element.style
  if (fromInline === false) style.removeProperty(property)
  else if (from) style.setProperty(property, from)
  else style.removeProperty(property)
  return true
}

/**
 * Take a sent edit's preview off, where it is provably still the writer's,
 * and write nothing in its place: the page then shows what the code gives.
 * An inline value that may be the code's own (`previewIsWriters`) stays, and
 * so do text, class, icon and attribute previews, which are the DOM itself
 * and could only be taken back by writing `from`.
 */
function takePreviewOff(element: LayerElement, record: EditRecord): void {
  if (record.property === "remove") {
    unhideDeleted(element)
    return
  }
  if (["class", "icon", "text", "reorder"].includes(record.property) || record.property.startsWith("attribute:")) return
  if (!previewIsWriters(record)) return
  const style = element.style
  if (style.getPropertyValue(record.property) === record.to) style.removeProperty(record.property)
}

/**
 * Drop one row and put its preview back. False when no row has that id.
 *
 * The preview reverts before the row leaves, so the element the journal holds
 * is still the one to write on.
 *
 * BEFORE A SEND it writes `from` back (or removes the inline override when the
 * code did not declare it inline). Once a send carried the row, `from` is
 * a value the code may no longer give: the agent may have landed the change,
 * and writing the old value inline would hide what the source says behind a
 * stale preview. So a sent row with no current landing has its preview taken
 * off (`takePreviewOff`), never `from` written; one whose current landing was
 * checked has no preview left, and the page stays as it is.
 */
export function withdrawEdit(id: string): boolean {
  const record = editRecord(id)
  if (!record) return false
  const element = editElement(id)
  if (element && !record.sentAt) revertPreview(element, record)
  else if (element && element.isConnected && !landingFor(record)) takePreviewOff(element, record)
  removeEdit(id)
  return true
}
