/**
 * The landing: what the code gives for a sent edit, whatever the agent said.
 *
 * A direct edit is a preview the writer put on the page (an inline
 * declaration, a class list, a text, a mark) plus a note the agent makes in
 * source. Left alone, the preview stays, and the page can show a value the
 * source does not give. So for every sent edit this checks what the page
 * gives UNDER the preview, and once the agent says it is done, takes the
 * preview off so the page tells the truth.
 *
 * ## The probe
 *
 * One synchronous task with no paint in between: take the preview off, read
 * what the page gives, and put the preview back unless the probe decided to
 * drop it. Nothing is awaited between the three steps, so the page never sits
 * a frame without its preview by accident.
 *
 * ## When
 *
 * Every 500 ms while some sent edit on this page is unsettled, and never
 * otherwise. Only elements with such an edit are touched.
 *
 *   in flight (sent, working)  --the code gives the preview-------> exact: preview dropped, Done at once
 *   in flight                  --anything else--------------------> preview kept, probe again
 *   done                       --exact-----------------------------> Done
 *   done                       --not exact, under 5 s--------------> preview kept, probe again (a hot update may land)
 *   done                       --not exact, 5 s--------------------> preview dropped: Adapted (another value) or Not applied (the old one)
 *   done                       --no element to check, 5 s----------> unchecked: Done on the agent's word
 *   rejected                   --------------------------------------> nothing: the preview stays, the row says Rejected
 *   stopped, undone (a run)    --------------------------------------> no probe; the preview comes off once, so the page shows the code
 *
 * A run Dezzi started can end the change itself (Stopped) or put its
 * files back (Undone). Neither is the agent's answer about this edit, so
 * there is nothing to classify; but the preview must not keep claiming a
 * value the code does not give, so it is taken off once, with no landing
 * written. Sent again, the row starts over: a landing remembers the change
 * it was read for (`landingFor`).
 *
 * ## By kind
 *
 * A style property compares computed values, read the way the writer read
 * them. A drag compares where the box sits in its parent (within 1px): the
 * brief asks the agent for layout, not a transform. A text compares the text
 * and a class edit the class list; the writer's preview for those IS the DOM,
 * so they can only be told apart once the framework re-renders the node or the
 * agent says done. A delete is exact when the element is gone from the
 * document. A move among siblings, a prop and an icon have no check
 * (`checksLanding`).
 *
 * A node the framework replaced has no preview on it: the element is found
 * again by its captured selector and classified from its plain value, but only
 * when its text still matches the one captured with the edit. A sent edit put
 * back after a full reload is read the same way: the journal holds no node for
 * it (`bare` in `journal.ts`), because nothing on the new page is a preview. The selector
 * counts siblings (`:nth-of-type`), so once the code drops one item of a list
 * it names the next item, which is not this edit's element. A deleted element
 * is never looked for again: its node leaving the document is the landing.
 *
 * ## What the probe cannot tell, and does not guess
 *
 * A value the code itself sets inline (React's `style` prop) is the same kind
 * of thing as the writer's preview: one inline declaration. The writer's
 * preview overwrote it, and an agent's change arrives the same way. So when
 * an edit is recorded, the probe reads once under the fresh preview
 * (`calibrate`): a value there other than the edit's `from` means `from` was
 * inline. For such an edit the inline value is never taken off, and a done
 * change settles `unchecked` (Done on the agent's word). The writer could say
 * this outright by recording whether `from` was inline; until it does, this
 * reading is the page's only way to know.
 *
 * Likewise a text or class preview on a live node IS the DOM. The node showing
 * the previewed words proves nothing (the agent may have changed nothing, and
 * React may not have re-rendered), so that is `unchecked` too. Only a node the
 * code rewrote or replaced gives a verdict.
 *
 * A landing is not a step on the undo timeline, and it makes the writer's step
 * for the edit inert (`editSettled`): Cmd+Z then cannot put the old value back
 * over code that has landed.
 */

import { DELETED_ATTRIBUTE } from "../core/dom"
import type { LayerElement } from "../core/types"
import { unhideDeleted } from "../core/withdraw"
import { after } from "../core/dom"
import { changeAsking, changeInFlight, changeInfo, checksLanding, itemState, landingFor, onChangeStates } from "./change-state"
import { currentPath, editElement, editOriginPath, edits, findEditElement, onEditsChange, setLanding } from "./journal"
import type { EditLanding, EditRecord } from "./types"

const PROBE_MS = 500
/** How long a done change's edit may take to show up in a hot update. */
const GRACE_MS = 5000
/** A box within this many pixels of a place is in that place. */
const SLACK_PX = 1

interface Memory {
  /** The page this edit was sent on: a route change takes its elements away. */
  path: string
  /** The computed value with the writer's preview on, first time seen. */
  preview?: string
  /** The computed value under the preview, first time seen while in flight. */
  base?: string
  /** Where the box sat in its parent before the drag. */
  baseOffset?: { x: number; y: number }
  /** When the change was first seen done. */
  doneSince?: number
}

const memory = new Map<string, Memory>()
/**
 * Edits whose `from` was an inline value (the code's `style` attribute, as far
 * as the page can tell), read once when the edit was recorded. Keyed by the
 * record, so a collapse onto the same row keeps the first reading.
 */
const fromInline = new WeakMap<EditRecord, boolean>()
/** Sentinels: edits that are not one CSS property. */
const NOT_STYLE = new Set(["class", "icon", "text", "remove", "reorder"])

function isStyleEdit(edit: EditRecord): boolean {
  return !NOT_STYLE.has(edit.property) && !edit.property.startsWith("attribute:")
}

/**
 * Can the inline value of this edit's property be taken for the writer's
 * preview? Not when the code set that property inline before the edit: the two
 * cannot be told apart. Unknown (an edit recorded before the probe was
 * listening) counts as yes, which is how it always read.
 */
export function previewIsWriters(edit: EditRecord): boolean {
  // The writer's own reading comes first: it saw the element before the
  // preview went on. The probe's reading (`calibrate`) covers an edit recorded
  // without one.
  if (typeof edit.fromInline === "boolean") return !edit.fromInline
  return fromInline.get(edit) !== true
}

/**
 * Reads under every freshly recorded style preview, in the task the writer
 * wrote it, before any framework could touch the element: what the page gives
 * without the preview is then exactly what it gave before the edit, unless
 * that came from an inline value the preview overwrote.
 */
function calibrate(): void {
  for (const edit of edits()) {
    if (typeof edit.fromInline === "boolean" || fromInline.has(edit) || edit.sentAt || !isStyleEdit(edit)) continue
    const element = connected(edit)
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) continue
    const style = element.style
    const inline = style.getPropertyValue(edit.property)
    if (inline === "" || inline !== edit.to) continue
    const priority = style.getPropertyPriority(edit.property)
    style.removeProperty(edit.property)
    const plain = getComputedStyle(element).getPropertyValue(edit.property).trim()
    style.setProperty(edit.property, inline, priority)
    fromInline.set(edit, plain !== edit.from.trim())
  }
}
type LandingTimer = { kind: "idle" } | { kind: "scheduled"; timer: ReturnType<typeof setTimeout>; delay: number }
let timerState: LandingTimer = { kind: "idle" }
let installed = false

type Phase = "early" | "final"

/** Stopped or undone edits whose preview already came off, by change. */
const released = new Map<string, string | null>()

function needsRelease(edit: EditRecord): boolean {
  if (!edit.sentAt || released.get(edit.id) === (edit.sentIn ?? null)) return false
  const state = itemState({ type: "edit", at: 0, edit })
  return state === "stopped" || state === "undone"
}

/**
 * Takes the writer's preview off a stopped or undone edit, once: the page
 * then shows what the code gives. The reading is the probe's own, so the
 * preview comes off exactly the way a landing would take it; nothing is
 * classified and no landing is written.
 */
function release(edit: EditRecord): void {
  released.set(edit.id, edit.sentIn ?? null)
  const reading = read(edit, { path: currentPath() }, "final")
  reading?.drop()
  memory.delete(edit.id)
}

function phaseOf(edit: EditRecord): Phase | null {
  if (!edit.sentAt || landingFor(edit) || !checksLanding(edit)) return null
  // Waiting on the designer's answer (decision set D8): nothing to read yet.
  if (changeAsking(edit.sentIn)) return null
  // The page already shows what the run that asked wrote: only the answer's
  // run's end says what the code gives now.
  if (changeInFlight(edit.sentIn)) {
    const asked = Boolean(edit.landing?.supersededByAsk && edit.landing.changeId === (edit.sentIn ?? null))
    return asked ? null : "early"
  }
  const info = changeInfo(edit.sentIn)
  if (!info || (info.state !== "done" && info.state !== "rejected")) return null
  // A done edit with no landing reads "working" until this answers; a rejected
  // one keeps its preview.
  return itemState({ type: "edit", at: 0, edit }) === "working" ? "final" : null
}

function candidates(): EditRecord[] {
  return edits().filter((edit) => phaseOf(edit) !== null || needsRelease(edit))
}

function cancelTimer(): void {
  if (timerState.kind === "scheduled") {
    clearTimeout(timerState.timer)
    timerState = { kind: "idle" }
  }
}

function schedule(delay = PROBE_MS): void {
  if (typeof document !== "undefined" && document.hidden) return cancelTimer()
  if (!candidates().length) return
  if (timerState.kind === "scheduled") {
    if (delay >= timerState.delay) return
    clearTimeout(timerState.timer)
  }
  const handle = after(delay, () => {
    if (timerState.kind === "scheduled" && timerState.timer === handle) timerState = { kind: "idle" }
    if (typeof document !== "undefined" && document.hidden) return
    probeAll()
    schedule()
  })
  timerState = { kind: "scheduled", timer: handle, delay }
}

/** Start probing. Called once per editor, beside `startChangeStates`. */
export function startLanding(): void {
  if (!installed) {
    installed = true
    // A change settling is when a done edit needs its answer: at once.
    onChangeStates(() => {
      setAsideAsked()
      schedule(0)
    })
    onEditsChange(() => {
      calibrate()
      schedule()
    })
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) cancelTimer()
        else schedule(0)
      })
    }
  }
  schedule()
}

/*
 * A landing read while a run worked says nothing once that run asks (D8):
 * the answer's run may change the file again. Marked `supersededByAsk` so
 * `landingFor()` treats it as pending while `phaseOf` avoids re-probing early.
 */
function setAsideAsked(): void {
  for (const edit of edits()) {
    const landing = landingFor(edit)
    if (landing && edit.sentIn && changeAsking(edit.sentIn)) {
      setLanding(edit.id, { ...landing, changeId: edit.sentIn, supersededByAsk: true })
    }
  }
}

export function probeAll(now = Date.now()): void {
  setAsideAsked()
  const live = new Set(edits().map((edit) => edit.id))
  for (const id of memory.keys()) if (!live.has(id)) memory.delete(id)
  for (const id of released.keys()) if (!live.has(id)) released.delete(id)
  for (const edit of candidates()) {
    if (needsRelease(edit)) {
      release(edit)
      continue
    }
    const phase = phaseOf(edit)
    if (phase) probe(edit, phase, now)
  }
}

/* ---------- reading the page ---------- */

function connected(edit: EditRecord): LayerElement | null {
  const element = editElement(edit.id)
  return element && element.isConnected ? element : null
}

/** The element found again by its captured selector and text (`findEditElement`). */
function foundAgain(edit: EditRecord): Element | null {
  return findEditElement(edit)
}

function offsetOf(element: Element): { x: number; y: number } {
  const box = element.getBoundingClientRect()
  const parent = element.parentElement?.getBoundingClientRect()
  return { x: box.left - (parent?.left ?? 0), y: box.top - (parent?.top ?? 0) }
}

function near(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.abs(a.x - b.x) <= SLACK_PX && Math.abs(a.y - b.y) <= SLACK_PX
}

/** `translate(4px, -2px)` → 4, -2; anything else → 0, 0. */
function shift(value: string): { x: number; y: number } {
  const match = /^translate\(\s*(-?[\d.]+)px\s*(?:,\s*(-?[\d.]+)px\s*)?\)$/.exec(value.trim())
  return match ? { x: Number(match[1]), y: Number(match[2] ?? 0) } : { x: 0, y: 0 }
}

function isDrag(edit: EditRecord): boolean {
  return edit.property === "transform" && /^translate\(/.test(edit.to.trim())
}

function flat(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

function classes(value: string): string {
  return value.split(/\s+/).filter(Boolean).sort().join(" ")
}

/**
 * What the probe found: `exact`, another value, the old value, or nothing it
 * can tell yet (`null`). `drop` takes the preview off for good; without it
 * the preview is already back where it was.
 */
interface Reading {
  verdict: "exact" | "adapted" | "missing" | null
  now?: string
  drop: () => void
}

const KEEP = (): void => {}

function readStyle(edit: EditRecord, mind: Memory, element: Element | null, replaced: Element | null, phase: Phase): Reading | null {
  const property = edit.property
  const target = element ?? replaced
  if (!target) return null
  let plain: string
  let drop = KEEP
  if ((element instanceof HTMLElement || element instanceof SVGElement) && !previewIsWriters(edit)) {
    // The inline value may be the code's: never take it off, never guess.
    return phase === "final" ? { verdict: null, drop: KEEP } : null
  }
  if (element instanceof HTMLElement || element instanceof SVGElement) {
    const style = element.style
    const inline = style.getPropertyValue(property)
    const priority = style.getPropertyPriority(property)
    // The writer's preview is still the inline value; anything else is the
    // framework writing it, which is the code talking.
    const ours = inline !== "" && inline === edit.to
    const withPreview = getComputedStyle(element).getPropertyValue(property).trim()
    if (ours) {
      mind.preview ??= withPreview
      style.removeProperty(property)
    }
    plain = getComputedStyle(element).getPropertyValue(property).trim()
    if (ours) {
      // Back on in the same task, so nothing paints without it; `drop` takes
      // it off again, still in the same task, when the probe decides to.
      style.setProperty(property, inline, priority)
      drop = () => style.removeProperty(property)
    }
  } else {
    plain = getComputedStyle(target).getPropertyValue(property).trim()
  }
  if (phase === "early") mind.base ??= plain
  const preview = mind.preview ?? edit.to.trim()
  if (plain === preview) return { verdict: "exact", drop }
  if (plain === edit.from.trim() || plain === mind.base) return { verdict: "missing", now: plain, drop }
  return { verdict: phase === "final" ? "adapted" : null, now: plain, drop }
}

/*
 * A drag is measured against where the box sat in its parent before the
 * agent's change, read under the preview on the first probe: the designer
 * wanted it `translate` away from there. The code landing the move through
 * layout puts the bare box there, while the preview on top would show it moved
 * twice, which is why the preview's own position is never the target.
 */
function readDrag(edit: EditRecord, mind: Memory, element: Element | null, replaced: Element | null): Reading | null {
  const moved = shift(edit.to)
  if ((element instanceof HTMLElement || element instanceof SVGElement) && !previewIsWriters(edit)) return null
  if (element instanceof HTMLElement || element instanceof SVGElement) {
    const style = element.style
    const inline = style.getPropertyValue("transform")
    const priority = style.getPropertyPriority("transform")
    const ours = inline !== "" && inline === edit.to
    if (ours) style.removeProperty("transform")
    const plain = offsetOf(element)
    if (ours) style.setProperty("transform", inline, priority)
    if (ours) mind.baseOffset ??= plain
    return classifyOffset(plain, mind, moved, ours ? () => style.removeProperty("transform") : KEEP)
  }
  if (!replaced) return null
  return classifyOffset(offsetOf(replaced), mind, moved, KEEP)
}

function classifyOffset(
  plain: { x: number; y: number },
  mind: Memory,
  moved: { x: number; y: number },
  drop: () => void
): Reading | null {
  const base = mind.baseOffset
  if (!base) return null
  if (near(plain, { x: base.x + moved.x, y: base.y + moved.y })) return { verdict: "exact", drop }
  if (near(plain, base)) return { verdict: "missing", drop }
  const dx = Math.round(plain.x - base.x)
  const dy = Math.round(plain.y - base.y)
  return { verdict: "adapted", now: `translate(${dx}px, ${dy}px)`, drop }
}

/**
 * Text and class: the preview is the DOM itself. A live node that still shows
 * the preview tells nothing (`unchecked` once done); one the code rewrote, or
 * a node the framework replaced, gives a verdict.
 */
function readDom(edit: EditRecord, element: Element | null, replaced: Element | null, phase: Phase): Reading | null {
  const target = element ?? replaced
  if (!target) return null
  if (element && phase === "early") return null
  const read = edit.property === "class" ? classes(target.getAttribute("class") ?? "") : flat(target.textContent ?? "")
  const to = edit.property === "class" ? classes(edit.to) : flat(edit.to)
  const from = edit.property === "class" ? classes(edit.from) : flat(edit.from)
  if (read === to) return element ? { verdict: null, drop: KEEP } : { verdict: "exact", drop: KEEP }
  const now = edit.property === "class" ? (target.getAttribute("class") ?? "") : flat(target.textContent ?? "")
  if (read === from) return { verdict: "missing", now, drop: KEEP }
  return { verdict: phase === "final" ? "adapted" : null, now, drop: KEEP }
}

/**
 * A delete's own node leaving the document is the landing. It is never looked
 * for again by selector: in a list, the selector then names the next item.
 */
function readDelete(edit: EditRecord): Reading {
  const held = editElement(edit.id)
  if (held && !held.isConnected) return { verdict: "exact", drop: KEEP }
  if (held && held.hasAttribute(DELETED_ATTRIBUTE)) {
    // Still in the page, still hidden by the preview.
    return { verdict: "missing", drop: () => unhideDeleted(held) }
  }
  if (held) return { verdict: "missing", drop: KEEP }
  // No node was ever held: the selector, checked against the captured text, is all there is.
  return foundAgain(edit) ? { verdict: "missing", drop: KEEP } : { verdict: "exact", drop: KEEP }
}

function read(edit: EditRecord, mind: Memory, phase: Phase): Reading | null {
  if (edit.property === "remove") return readDelete(edit)
  const element = connected(edit)
  const replaced = element ? null : foundAgain(edit)
  if (isDrag(edit)) return readDrag(edit, mind, element, replaced)
  if (edit.property === "text" || edit.property === "class") return readDom(edit, element, replaced, phase)
  return readStyle(edit, mind, element, replaced, phase)
}

function probe(edit: EditRecord, phase: Phase, now: number): void {
  const path = currentPath()
  let mind = memory.get(edit.id)
  if (!mind) {
    // Use the pathname captured at recordEdit/markEditsSent so an early SPA
    // navigation before the first probe still recognizes the route mismatch.
    mind = { path: editOriginPath(edit.id) ?? path }
    memory.set(edit.id, mind)
  }
  if (phase === "final") mind.doneSince ??= now

  // Another route took this edit's elements away, and nothing on this page is
  // about it: no reading, so a done change falls to the agent's word.
  const reading = mind.path === path ? read(edit, mind, phase) : null
  if (reading?.verdict === "exact") {
    reading.drop()
    settle(edit, { kind: "exact" })
    return
  }
  if (phase === "early") return
  // Done, and not exact yet: a hot update gets a moment to land.
  if (now - (mind.doneSince ?? now) < GRACE_MS) return
  if (!reading || reading.verdict === null) {
    settle(edit, { kind: "unchecked" })
    return
  }
  // The page must show the truth: the preview goes whatever the verdict.
  reading.drop()
  settle(edit, reading.now !== undefined ? { kind: reading.verdict, now: reading.now } : { kind: reading.verdict })
}

function settle(edit: EditRecord, landing: EditLanding): void {
  memory.delete(edit.id)
  setLanding(edit.id, { ...landing, changeId: edit.sentIn ?? null })
}

/** Test seam. */
export function resetLandingForTest(): void {
  memory.clear()
  released.clear()
  cancelTimer()
}
