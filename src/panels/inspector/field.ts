/**
 * Inspector control primitives.
 *
 * One place for every control so a change to focus, drag-scrub, or commit
 * behaviour lands everywhere at once instead of drifting section by section.
 */

import { el, holdTransitions, isChrome, listen, round } from "../../core/dom"
import { focusControl, withDezziListeners } from "../../core/focus"
import { icon } from "../../core/icons"
import { prefersReducedMotion } from "../../core/motion"
import {
  installIconSegmentThumb,
  type TravellingSurface,
} from "../../core/travelling-surface"
import { tokens } from "../../core/tokens"
import { TIP_ATTR, TIP_WRAP_ATTR } from "../../core/tooltip"

/* ---------- panel memory ---------- */

/*
 * Panel-level memory. Fold, disclosure and toggle state belong to the *panel*,
 * not to the selected element: the inspector is torn down and rebuilt on every
 * write, so anything held in the DOM or in a section-local variable would reset
 * the moment you typed into the control you just opened. Session memory only:
 * a reload starts every section at its default.
 *
 * Three stores, one per kind of memory, each with one writer:
 *
 *   section fold   id   default --header press--> folded | open (user's choice wins)
 *   disclosure     key  closed --toggle--> opening --render takes justOpened()--> open
 *                       open --toggle--> closed (and the pending one-shot is dropped)
 *   panel flag     key  off <--toggle--> on   (a setting, never animated: the aspect lock)
 */

/** The user's fold choice per section id; absent means the section's default. */
const sectionFolds = new Map<string, boolean>()
const disclosures = new Map<string, boolean>()
const panelFlags = new Map<string, boolean>()

/**
 * Titles that name ONE section in two states, so they share one fold.
 *
 * The fold is keyed by the title a section is drawn with, and the Layout
 * section is drawn as "Auto layout" on a box that lays out its children and as
 * "Layout" on one that does not, so folding it on a flex box left it open on a
 * plain one. `styledSection` (options/panel.ts) passes only the title, so the
 * alias lives here rather than as an id threaded through it.
 */
const FOLD_ID: Readonly<Record<string, string>> = { "Auto layout": "Layout" }
const foldId = (title: string): string => FOLD_ID[title] ?? title

/** Drops the user's fold choice for one section, so its default applies again. Test seam. */
export function forgetSectionFold(title: string): void {
  sectionFolds.delete(foldId(title))
}

/**
 * Which disclosure the user just opened, for the ONE render that follows.
 *
 * The Design tab rebuilds every section on every commit, so a group cannot tell
 * from its own existence whether it has just been revealed or has been open all
 * along. Without that distinction the reveal animation would play on every
 * scrub commit and every keystroke in a field — punctuation for edits that have
 * nothing to do with the disclosure.
 *
 * Read once and cleared, so it describes an interaction rather than a state.
 * Set only on open and dropped on close, so a group the user just SHUT never
 * plays a reveal the next time something opens it some other way.
 */
let justOpened: string | null = null

/** A disclosure's open state. Test seam; sections use `disclosure(key)`. */
export function isExpanded(key: string): boolean {
  return disclosures.get(key) === true
}

/** Opens or shuts a disclosure, the one writer behind `disclosure().toggle()`. Test seam. */
export const MAX_DISCLOSURES = 200

export function setExpanded(key: string, open: boolean): void {
  if (!disclosures.has(key) && disclosures.size >= MAX_DISCLOSURES) {
    const oldest = disclosures.keys().next().value
    if (oldest !== undefined) disclosures.delete(oldest)
  }
  disclosures.set(key, open)
  if (open) justOpened = key
  else if (justOpened === key) justOpened = null
}

/** A row group the user opens under its trailing toggle: per-side widths, an effect's numbers. */
interface Disclosure {
  readonly open: boolean
  toggle(): void
  /** True on the one render after the user opened it, so the group can play its reveal. */
  justOpened(): boolean
}

export function disclosure(key: string): Disclosure {
  const open = isExpanded(key)
  return {
    open,
    toggle: () => setExpanded(key, !open),
    justOpened: () => {
      if (justOpened !== key) return false
      justOpened = null
      return true
    },
  }
}

/** A panel setting that is not a disclosure: no group opens, so nothing animates. */
export function panelFlag(key: string): { readonly on: boolean; toggle(): void } {
  const on = panelFlags.get(key) === true
  return { on, toggle: () => setPanelFlag(key, !on) }
}

/** Test seam for `panelFlag`. */
export function setPanelFlag(key: string, on: boolean): void {
  panelFlags.set(key, on)
}

/** Moves the disclosures keyed `${stem}.<n>` with a list whose item `removed` left. */
export function shiftDisclosures(stem: string, removed: number): void {
  const moved: Array<[number, boolean]> = []
  for (const [key, open] of disclosures) {
    if (!key.startsWith(`${stem}.`)) continue
    const index = Number(key.slice(stem.length + 1))
    if (!Number.isInteger(index) || index < removed) continue
    disclosures.delete(key)
    if (index > removed) moved.push([index - 1, open])
  }
  for (const [index, open] of moved) disclosures.set(`${stem}.${index}`, open)
  if (justOpened?.startsWith(`${stem}.`)) justOpened = null
}

/* ---------- numeric expressions ---------- */

interface Cursor {
  text: string
  at: number
  /** The px in one `em`, for a field whose number is a length that opted in. */
  emBase?: () => number
  /** The field's unit suffix (e.g. `"%"`, `"°"`), or undefined for plain px length fields. */
  suffix?: string
}

function skipSpace(cursor: Cursor): void {
  while (cursor.at < cursor.text.length && /\s/.test(cursor.text[cursor.at])) cursor.at += 1
}

const FOREIGN_PX_UNITS = new Set(["%", "rem", "em", "ch", "vh", "vw"])

function readPrimary(cursor: Cursor): number | null {
  skipSpace(cursor)
  if (cursor.text[cursor.at] === "(") {
    cursor.at += 1
    const inner = readSum(cursor)
    skipSpace(cursor)
    if (inner === null || cursor.text[cursor.at] !== ")") return null
    cursor.at += 1
    return inner
  }
  const match = /^\d*\.?\d+/.exec(cursor.text.slice(cursor.at))
  if (!match) return null
  cursor.at += match[0].length
  const value = Number.parseFloat(match[0])
  const unit = /^(px|%|rem|em|ch|vh|vw|deg|pt)/i.exec(cursor.text.slice(cursor.at))
  if (!unit) return value
  cursor.at += unit[0].length
  const name = unit[0].toLowerCase()
  if (cursor.emBase) {
    if (name === "rem") return value * rootFontSize()
    if (name === "em") return value * cursor.emBase()
    return value
  }
  // Plain px fields (no `suffix` and no `emBase`) reject foreign CSS units rather
  // than silently stripping `"50%"` or `"2rem"` into `"50px"` / `"2px"`.
  if (!cursor.suffix && FOREIGN_PX_UNITS.has(name)) return null
  return value
}

/** The px in one `rem`: the app's root font size, 16 where it reads as nothing. */
function rootFontSize(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
}

function readSigned(cursor: Cursor): number | null {
  skipSpace(cursor)
  const sign = cursor.text[cursor.at]
  if (sign === "-" || sign === "+") {
    cursor.at += 1
    const value = readSigned(cursor)
    return value === null ? null : sign === "-" ? -value : value
  }
  return readPrimary(cursor)
}

function readProduct(cursor: Cursor): number | null {
  let left = readSigned(cursor)
  if (left === null) return null
  for (;;) {
    skipSpace(cursor)
    const operator = cursor.text[cursor.at]
    if (operator !== "*" && operator !== "/") return left
    cursor.at += 1
    const right = readSigned(cursor)
    if (right === null) return null
    if (operator === "/" && right === 0) return null
    left = operator === "*" ? left * right : left / right
  }
}

function readSum(cursor: Cursor): number | null {
  let left = readProduct(cursor)
  if (left === null) return null
  for (;;) {
    skipSpace(cursor)
    const operator = cursor.text[cursor.at]
    if (operator !== "+" && operator !== "-") return left
    cursor.at += 1
    const right = readProduct(cursor)
    if (right === null) return null
    left = operator === "+" ? left + right : left - right
  }
}

/**
 * Arithmetic-only evaluator for numeric fields, so `(240-16)/2` is a value.
 *
 * Hand-rolled rather than `eval`/`new Function`: the editor runs inside the
 * app's own document, and a field that executes arbitrary text is a script
 * injection point one paste away.
 */
export function evaluateNumeric(raw: string, emBase?: () => number, suffix?: string): number | null {
  const cursor: Cursor = { text: raw.trim(), at: 0, emBase, suffix }
  if (!cursor.text) return null
  const value = readSum(cursor)
  skipSpace(cursor)
  if (value === null || cursor.at !== cursor.text.length || !Number.isFinite(value)) return null
  return value
}

/* ---------- controls ---------- */

interface NumberFieldOptions {
  /** Stable identity so focus survives the panel rebuild after a write. */
  id?: string
  /**
   * What is printed in the field's leading strip — a letter, or a drawn mark.
   *
   * A `Node` is allowed because Figma's fields label themselves with a GLYPH
   * wherever one exists (the four padding sides, the gap, the opacity) and with
   * a single letter where one does not (`W`, `H`, `X`, `Y`). What it never uses
   * is a word: the strip is about 20px wide inside an 88px control, so a word
   * either eats the number beside it or gets clipped, and the word belongs in
   * the caption above the group anyway.
   *
   * This existed as a workaround before it existed as an option —
   * `section-autolayout.ts` carried a `withSideGlyph()` helper that reached into
   * the returned DOM and replaced `.de-field-label`'s children, because the
   * type said `string`. That is a section reaching through a primitive's
   * skin to change something the primitive owns, and it silently stops working
   * the moment the field's internals move.
   *
   * `title` stays the accessible name in both cases, which is what makes a
   * glyph label legal at all: a mark with no text needs the name stated.
   */
  label: string | Node
  title?: string
  value: number | null
  /** Shown when `value` is null — `Mixed` across a multi-selection, say. */
  placeholder?: string
  suffix?: string
  /**
   * The field's trailing slot — Figma's `W 708 ⌄`.
   *
   * A node rather than a string so the caller can hand over a real control:
   * today it is the sizing-mode menu button, which has to be pressable and
   * therefore cannot be a `suffix`. `suffix` stays for the inert case (`px`,
   * `%`), because a unit is printed ON a field and a menu is a thing IN one.
   */
  trailing?: Node
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  /**
   * The px in one `em` for this field, so a typed `rem` or `em` converts to px.
   * Only for a field that commits a px length; without it, units are stripped.
   */
  emBase?: () => number
  /**
   * A design-system token this number can be bound to — Figma's "Apply
   * variable". Absent when the catalog stocks nothing for the property.
   */
  token?: FieldToken
  /**
   * Live value during a scrub. Sections wire this to an inline style so the
   * drag is visible without filing a note per frame; the scrub rewinds what it
   * drew and commits once when it ends.
   */
  /**
   * Optional: allow Enter to commit even when `input.value === committed` (for
   * fields whose displayed measurement can switch mode, e.g. Hug/Fill -> Fixed).
   */
  commitUnchanged?: boolean
  onPreview?(value: number): void
  onCommit(value: number): void
}

/**
 * A number field's token binding, already resolved by the caller.
 *
 * This module knows nothing about catalogs: `token-row.ts` decides which token
 * is bound and what a pick writes, and hands over the name and two callbacks.
 */
export interface FieldToken {
  /** Focus memory for the field's token button, kept across the rebuild a pick causes. */
  id: string
  /** The bound token's display name, or null while the field holds a plain number. */
  bound: string | null
  /** The bound token's last name segment (`md`, the `6` of `space-6`), for a chip with no room for the name. */
  leaf: string | null
  /** The one token a typed-in number equals, while nothing is bound: the number takes the warning ink. */
  match?: { id: string; name: string }
  /**
   * Opens the token list. `trigger` takes focus back; `anchor` is what the list
   * lines up under. `keepFocus` leaves focus on the trigger (a Spacing box
   * cell), and `nearestTo` starts the keyboard on the token nearest that px.
   */
  open(trigger: HTMLElement, anchor: HTMLElement, options?: { keepFocus?: boolean; nearestTo?: number }): void
  /** Writes the resolved number in place of the token. */
  detach(): void
}

/** "Corner radius" as it reads mid-sentence in a tooltip. */
const midSentence = (name: string): string => name.charAt(0).toLowerCase() + name.slice(1)

/**
 * The accessible name for a field whose label may be a drawn mark.
 *
 * `title` wins when it is given, which is the normal case. Falling back to the
 * label only works while the label is text — a glyph has no name of its own, so
 * a field that passes a `Node` and no `title` would otherwise be announced as
 * nothing at all. The empty string is deliberate rather than a guess: it makes
 * the omission visible in an accessibility audit instead of shipping
 * `[object SVGSVGElement]` as a control's name, which is what string coercion
 * would have produced.
 */
const accessibleName = (title: string | undefined, label: string | Node): string =>
  title ?? (typeof label === "string" ? label : "")

/**
 * The inline styles a scrub's previews wrote, rewound before its commit.
 *
 * A preview writes straight onto the element, and `writer.applyStyles` reads
 * the element to learn what an edit changed FROM. So a scrub that ended on the
 * value its last preview drew committed a change from that value to itself: no
 * undo step and no row in the Changes tab, and anything the preview wrote that
 * the commit did not, such as a W scrub's `shrink-0`, stayed on the element.
 * The canvas gesture rewinds before it commits (`canvas/transform.ts`); this is
 * the same rewind for every field, whatever its preview touches.
 *
 * Only `style` writes made inside a preview call are kept. The app goes on
 * animating while a scrub runs, and rewinding its writes would undo them.
 */
export function previewLog(): { record(preview: () => void): void; rewind(commit: () => void): void } {
  const originals = new Map<HTMLElement | SVGElement, string | null>()
  let observer: MutationObserver | null = null
  return {
    record(preview) {
      if (!observer && typeof MutationObserver === "function") {
        // Read only through `takeRecords`, so the callback has nothing to do.
        observer = new MutationObserver(() => {})
        observer.observe(document.documentElement, {
          subtree: true,
          attributes: true,
          attributeFilter: ["style"],
          attributeOldValue: true,
        })
      }
      observer?.takeRecords()
      preview()
      for (const record of observer?.takeRecords() ?? []) {
        const target = record.target
        if (!(target instanceof HTMLElement || target instanceof SVGElement)) continue
        if (originals.has(target) || isChrome(target)) continue
        originals.set(target, record.oldValue)
      }
    },
    rewind(commit) {
      observer?.disconnect()
      observer = null
      // Back as it was with transitions held, so neither the rewind nor the
      // commit after it animates: the last value painted was the preview's.
      const releases = [...originals].map(([element, style]) => {
        if (style === null) element.removeAttribute("style")
        else element.setAttribute("style", style)
        return holdTransitions(element)
      })
      originals.clear()
      try {
        commit()
      } finally {
        for (const release of releases) release()
      }
    },
  }
}

/**
 * How a scrub or a typed edit ends. `commit` writes the value the field shows
 * (a scrub's last preview, or the parsed text); `cancel` puts the last committed
 * value back. Invalid text cannot be committed and ends as a cancel.
 */
type FieldExit = "commit" | "cancel"

/** Pointer travel, in px, before a press on a field's label becomes a scrub. */
export const SCRUB_THRESHOLD = 3

/** A scrub in progress: what `finish` needs to end it, from any exit. */
export interface Scrub {
  label: HTMLElement
  finish(exit: FieldExit): void
}

/** Captures a scrub pointer on `target`, wires pointer/Escape listeners, and returns their disposer. */
export function bindScrub(
  target: HTMLElement,
  press: PointerEvent,
  handlers: { onMove(event: PointerEvent): void; onEnd(event: Event): void; onCancel(): void }
): () => void {
  try {
    target.setPointerCapture?.(press.pointerId)
  } catch {
    // Synthetic or detached elements may reject capture.
  }
  const onKey = (key: KeyboardEvent) => {
    if (key.key !== "Escape") return
    key.preventDefault()
    key.stopImmediatePropagation()
    handlers.onCancel()
  }
  const stops = [
    listen(target, "pointermove", handlers.onMove),
    listen(target, "pointerup", handlers.onEnd),
    listen(target, "pointercancel", handlers.onEnd),
    listen(target, "lostpointercapture", handlers.onEnd),
    withDezziListeners(() => listen(window, "keydown", onKey, true)),
  ]
  return () => {
    for (const stop of stops) stop()
    try {
      if (target.hasPointerCapture?.(press.pointerId)) target.releasePointerCapture(press.pointerId)
    } catch {
      // Capture already released.
    }
  }
}

/**
 * Every live scrub, so a rebuild can end the ones on the nodes it removes.
 *
 * A scrub listens on its label, and a rebuild detaches the label mid-gesture:
 * the pointerup then lands on whatever is under the pointer and the gesture
 * never ends, leaving its preview on the page with no note behind it and its
 * MutationObserver on the whole document. `finishScrubs` is how the panel ends
 * them first (`index.ts` calls it before it clears or replaces a section).
 */
const liveScrubs = new Set<Scrub>()

/** Another control's scrub (a Spacing box cell), so a rebuild ends it as it ends a label's. */
export const trackScrub = (scrub: Scrub): void => void liveScrubs.add(scrub)
export const untrackScrub = (scrub: Scrub): void => void liveScrubs.delete(scrub)

/**
 * Ends every scrub whose label is inside `root`, committing its last value.
 *
 * Commit rather than revert, because every other way a scrub ends already
 * commits: `pointerup`, `pointercancel` (the platform taking the pointer back)
 * and a lost capture all write the value the last preview drew. A rebuild is
 * one more interruption of the same gesture, and committing it keeps the
 * page and the Changes tab in agreement: what the person last saw is what the
 * note says, rather than the element snapping back under a pointer still held.
 */
export function finishScrubs(root: Node): void {
  for (const scrub of [...liveScrubs]) {
    if (!scrub.label.isConnected || root.contains(scrub.label)) scrub.finish("commit")
  }
}

/**
 * Every segmented control's travelling chip, by the control it moves in. Each
 * holds a `ResizeObserver` on its items, and the panel rebuilds every section
 * on every commit, so a chip nobody stopped kept observing nodes the panel had
 * thrown away.
 */
const liveThumbs = new Map<HTMLElement, TravellingSurface>()

/**
 * Stops the chip of every segmented control inside `root`. `index.ts` calls
 * it beside `finishScrubs`, before it clears or replaces a section.
 */
export function releaseSurfaces(root: Node): void {
  for (const [node, thumb] of [...liveThumbs]) {
    if (!root.contains(node)) continue
    thumb.destroy()
    liveThumbs.delete(node)
  }
}

/**
 * Figma-style scrubbable number input: drag the label, or type a value.
 *
 * One gesture at a time, and `committed` is the only record of the value the
 * field last stood for (mirrored into `defaultValue`, which `follow.ts` reads to
 * tell typing in progress from a settled field):
 *
 *   idle      --type-->                          typing    (value !== committed)
 *   typing    --Enter | blur | Arrow--> finish(commit) --> idle (committed = value)
 *   typing    --Enter | blur, invalid--> finish(cancel) --> idle (text reverts, field shakes once)
 *   typing    --Escape-->              finish(cancel) --> idle (text reverts, blur)
 *   idle      --label pointerdown-->   pressed   (nothing drawn yet)
 *   pressed   --pointerup inside 3px--> finish(commit), nothing changed --> idle, caret in the field
 *   pressed   --move 3px or more-->    scrubbing (preview once per frame)
 *   scrubbing --pointerup | pointercancel | lostpointercapture | label detached
 *              | panel rebuild (`finishScrubs`)--> finish(commit) --> idle
 *
 * `finish` is the single exit: it releases the pointer, the listeners, the
 * pressed look and the preview log's MutationObserver, rewinds the previews,
 * and then commits or reverts.
 */
export function numberField(options: NumberFieldOptions): HTMLElement {
  if (options.token?.bound) return boundNumberField(options, options.token)
  let committed = options.value === null ? "" : String(round(options.value))
  let scrub: Scrub | null = null
  const input = el("input", {
    type: "text",
    inputmode: "decimal",
    "aria-label": accessibleName(options.title, options.label),
    value: committed,
    placeholder: options.placeholder ?? "",
    disabled: options.disabled,
    "data-de-field": options.id,
  }) as HTMLInputElement

  const evaluate = (raw: string) => evaluateNumeric(raw, options.emBase, options.suffix)
  const clampValue = (value: number) =>
    Math.min(options.max ?? Number.POSITIVE_INFINITY, Math.max(options.min ?? Number.NEGATIVE_INFINITY, value))

  const write = (next: number) => {
    // Show the result, not the expression — the field is now the value again.
    // As its default too: a committed value is no longer typing in progress,
    // which is what holds the panel's geometry repaints off (`follow.ts`).
    committed = String(round(next))
    input.value = committed
    input.defaultValue = committed
    options.onCommit(next)
  }

  /** The typed text's exit. A scrub has its own `finish`, set while it runs. */
  const finishTyping = (exit: FieldExit) => {
    const parsed = exit === "commit" ? evaluate(input.value) : null
    if (parsed === null) {
      // Text the field could not read snapped back with no sign it was
      // refused, so people read it as the panel ignoring them. Escape is a
      // choice, not a refusal, and leaving the text as it was is neither.
      if (exit === "commit" && input.value !== committed) refused(input.closest(".de-field"))
      input.value = committed
      return
    }
    write(clampValue(parsed))
  }

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      if (!options.commitUnchanged && input.value === committed) return
      finishTyping("commit")
      return
    }
    if (event.key === "Escape") {
      event.preventDefault()
      finishTyping("cancel")
      input.blur()
      return
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
    event.preventDefault()
    const step = (options.step ?? 1) * modifierScale(event)
    const current = evaluate(input.value) ?? 0
    write(clampValue(round(event.key === "ArrowUp" ? current + step : current - step)))
  })
  /*
   * Commit on blur only when the person left a changed value behind.
   *
   * Chrome fires `blur` on a focused input that is REMOVED, and every commit
   * rebuilds the panel, so an unconditional commit here re-ran the last edit on
   * the field it was removing; any section whose commit invalidates the panel
   * (Rotation's does) then rebuilt, blurred and committed again in a microtask
   * loop that froze the page. A detached input or an unedited value is not a
   * person leaving the field.
   */
  input.addEventListener("blur", () => {
    if (!input.isConnected || input.value === committed) return
    finishTyping("commit")
  })

  const label = el(
    "span",
    { class: "de-field-label", title: accessibleName(options.title, options.label) },
    [options.label]
  )

  // Drag the label to scrub, the way Figma and Leva both behave. The previews
  // draw on the page; the one write is deferred to the end of the gesture, so
  // a drag files one note and one undo step rather than one per pointermove.
  //
  // Nothing moves until the pointer has travelled SCRUB_THRESHOLD: a hand that
  // wobbles a pixel while clicking the label wrote a value and filed a change.
  // A press released inside that zone is a click, and a click on the label
  // puts the caret in the field, which is what people expect of a label.
  label.addEventListener("pointerdown", (event) => {
    if (options.disabled || scrub || event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startValue = evaluate(input.value) ?? 0
    let latest = startValue
    let frame = 0
    let moving = false
    const previews = previewLog()

    const onMove = (move: PointerEvent) => {
      if (!label.isConnected) return live.finish("commit")
      if (!moving) {
        if (Math.abs(move.clientX - startX) < SCRUB_THRESHOLD) return
        moving = true
        label.classList.add("de-field-label--scrubbing")
        label.closest(".de-field")?.classList.add("de-field--scrubbing")
      }
      latest = clampValue(startValue + (move.clientX - startX) * (options.step ?? 1) * modifierScale(move))
      input.value = String(round(latest))
      if (!options.onPreview || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        previews.record(() => options.onPreview?.(latest))
      })
    }
    const onEnd = (end: Event) => {
      live.finish(end.type === "pointerup" ? "commit" : "cancel")
      if (moving || end.type !== "pointerup" || !input.isConnected) return
      input.focus()
      input.select()
    }
    const release = bindScrub(label, event, { onMove, onEnd, onCancel: () => live.finish("cancel") })
    const live: Scrub = {
      label,
      finish(exit) {
        if (scrub !== live) return
        scrub = null
        liveScrubs.delete(live)
        if (frame) cancelAnimationFrame(frame)
        label.classList.remove("de-field-label--scrubbing")
        label.closest(".de-field")?.classList.remove("de-field--scrubbing")
        release()
        previews.rewind(() => {
          if (exit === "commit" && latest !== startValue) write(latest)
          else input.value = committed
        })
      },
    }
    scrub = live
    liveScrubs.add(live)
  })

  // `--numeric` rather than styling every `.de-field input`: tabular figures
  // stop the digits walking sideways under a scrub, but the same treatment on
  // a text field would space out prose that has no columns to keep.
  const match = options.token?.match
  const field = el("div", {
    class: options.token
      ? `de-field de-field--numeric de-tokenbind${match ? " de-tokenbind--match" : ""}`
      : "de-field de-field--numeric",
    "data-de-match": match?.id,
  }, [
    label,
    input,
    options.suffix ? el("span", { class: "de-field-suffix" }, [options.suffix]) : null,
    options.trailing ?? null,
  ])
  if (options.token) field.append(applyTokenButton(options, options.token, field))
  return field
}

/**
 * The hexagon at the field's end. Hidden until the field is hovered or holds
 * focus, as in Figma, but always in the tab order so a keyboard reaches it.
 * A number equal to a token shows it at rest and says so.
 */
function applyTokenButton(options: NumberFieldOptions, token: FieldToken, field: HTMLElement): HTMLElement {
  const name = midSentence(accessibleName(options.title, options.label))
  const match = token.bound ? undefined : token.match
  const button = el(
    "button",
    {
      class: "de-tokenbind-apply",
      type: "button",
      "aria-label": match ? `Equal to ${match.name}. Apply it` : "Apply token",
      title: match ? `Equal to ${match.name}. Apply it` : token.bound ? `Change ${name} token` : `Apply token to ${name}`,
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-pressed": token.bound ? "true" : undefined,
      "data-de-field": token.id,
      disabled: options.disabled,
    },
    [icon("Variable", tokens.icon.action)]
  )
  button.addEventListener("click", () => token.open(button, field))
  return button
}

/**
 * A bound field: the token's name as a chip where the number was, and a detach
 * action on the chip. The number is not drawn, so there is nothing to type or
 * scrub until the token is detached; Figma's bound fields behave the same way.
 */
function boundNumberField(options: NumberFieldOptions, token: FieldToken): HTMLElement {
  const title = accessibleName(options.title, options.label)
  const bound = token.bound ?? ""
  const detach = el(
    "button",
    {
      class: "de-tokenbind-detach",
      type: "button",
      "aria-label": "Detach token",
      title: `Detach token from ${midSentence(title)}`,
      disabled: options.disabled,
    },
    [icon("XSmall", tokens.icon.marker)]
  )
  detach.addEventListener("click", () => token.detach())
  // The leaf never clips: in a field this narrow, "Radius/…" names the group
  // and hides the answer, so the group gives way first. A name a variable gave
  // (`space-4`) splits the same way, before its step: "sp…4", never "spac…".
  const cut = token.leaf && bound.endsWith(token.leaf) ? bound.length - token.leaf.length : bound.lastIndexOf("/") + 1
  const name = el("span", { class: "de-tokenbind-name" }, [
    cut ? el("span", { class: "de-tokenbind-group" }, [bound.slice(0, cut)]) : null,
    el("span", { class: "de-tokenbind-leaf" }, [bound.slice(cut)]),
  ])
  const chip = el("span", { class: "de-tokenbind-chip", title: `${title}: ${bound}` }, [name, detach])
  const field = el("div", { class: "de-field de-field--numeric de-tokenbind de-tokenbind--bound" }, [
    el("span", { class: "de-field-label de-tokenbind-label", title }, [options.label]),
    chip,
    options.trailing ?? null,
  ])
  const apply = applyTokenButton(options, token, field)
  // The name is the larger target, so a press on it opens the same list.
  name.addEventListener("click", () => apply.click())
  field.append(apply)
  return field
}

/**
 * A control group under a small grey label — Figma's `Alignment`, `Gap`,
 * `Padding`.
 *
 * Takes the caption rather than exporting the two class names, so the pairing
 * cannot be half-applied. A group with no caption is a plain `.de-stack`; this
 * exists for the ones that need naming, which in Figma's panel is most of them.
 */
export function group(caption: string, ...children: Array<Node | null>): HTMLElement {
  return el("div", { class: "de-group" }, [
    el("div", { class: "de-group-caption" }, [caption]),
    ...children,
  ])
}

interface PropRowOptions {
  /**
   * One caption over the whole row (Figma's `Position`), or one per column
   * (`Opacity` over the first field, `Corner radius` over the second). A `null`
   * column caption leaves that column's caption cell empty, so a lone second
   * caption still lands over the second field.
   */
  caption?: string | [string | null, string | null]
  /** One control spanning both columns, or one per column. */
  cells: Array<Node | null>
  /**
   * The row's 24px action: individual corners, individual padding, aspect lock,
   * wrap, a settings popover. The column is drawn whether or not this row has
   * one, so every trailing action in the panel sits on one vertical line.
   */
  trailing?: Node | null
  /** Stable id for tests and focus memory. */
  id?: string
}

/**
 * Figma's property row: captions over a `1fr 1fr 24px` grid.
 *
 * Measured off Figma's own panel (`ui3OneInputOneIconRow` and its siblings):
 * every row is two equal field columns and one icon column, and a control that
 * needs the whole width spans the first two. Building each section's rows on
 * this one grid is what lines the X field up with W, Opacity, the fill hex and
 * the font family, and puts every per-side toggle in the same column, so a
 * Figma user finds a control by where it sits.
 *
 * Expanded follow-up rows (individual corners, individual padding) are more
 * `propRow`s with no caption, so they keep the same columns.
 */
export function propRow(options: PropRowOptions): HTMLElement {
  const captions: HTMLElement[] = []
  if (typeof options.caption === "string") {
    captions.push(el("div", { class: "de-prow-caption de-prow-caption--span" }, [options.caption]))
  } else if (options.caption) {
    const [first, second] = options.caption
    captions.push(el("div", { class: "de-prow-caption" }, [first ?? ""]))
    captions.push(el("div", { class: "de-prow-caption" }, [second ?? ""]))
  }
  const present = options.cells.filter((cell): cell is Node => cell !== null)
  const cells = present.map((cell) =>
    el("div", { class: present.length === 1 ? "de-prow-cell de-prow-cell--span" : "de-prow-cell" }, [cell])
  )
  return el("div", { class: "de-prow", "data-de-row": options.id }, [
    // Its own subgrid row, so the cells below always start back at column 1.
    captions.length ? el("div", { class: "de-prow-captions" }, captions) : null,
    ...cells,
    options.trailing ? el("div", { class: "de-prow-trail" }, [options.trailing]) : null,
  ])
}

/**
 * A toggle for the row's trailing column — Figma's individual-corners button.
 * `pressed` draws the selected plate so an expanded row says it is expanded.
 */
export function trailingToggle(options: {
  label: string
  glyph: Node
  pressed: boolean
  onClick(): void
}): HTMLElement {
  const button = iconButton({
    label: options.label,
    glyph: options.glyph,
    pressed: options.pressed,
    onClick: options.onClick,
  })
  button.classList.add("de-prow-toggle")
  return button
}

interface IconChoice {
  value: string
  label: string
  glyph: Node
}

/**
 * One-of-several, drawn as glyphs on a continuous rail.
 *
 * Auto layout's flow strip, the text-alignment triples, Justify, Decoration
 * and Case. Exactly one cell is chosen at a time, which is
 * the invariant that earns the rail: it says the choice is among THESE.
 */
export function iconSegmented(options: {
  label: string
  value: string
  options: IconChoice[]
  onCommit(value: string): void
}): HTMLElement {
  const buttons = options.options.map((choice) => {
    const button = iconButton({
      label: choice.label,
      glyph: choice.glyph,
      pressed: choice.value === options.value,
      onClick: () => {
        justSegmented = options.label
        options.onCommit(choice.value)
      },
    })
    return button
  })
  const node = el("div", { class: "de-iseg", role: "group", "aria-label": options.label }, buttons)

  /*
   * The chip travels, as the tab strips' pill does: a chip that teleports beside
   * one that slides is two answers to one gesture.
   *
   * The park-then-release in `placeThumb` is needed because this panel
   * rebuilds all thirteen sections on every commit, so
   * the control the user pressed no longer exists by the time anything could
   * animate. Placing the chip where the PREVIOUS build had it and releasing it
   * a frame later makes the replacement perform the move its predecessor never
   * got to. `justSegmented` keeps that honest — without it, selecting a second
   * element whose value differs would slide the chip as though somebody had
   * pressed it.
   */
  const thumb = installIconSegmentThumb(node)
  liveThumbs.set(node, thumb)
  const was = segmentedWas.get(options.label)
  segmentedWas.set(options.label, options.value)
  const pressed = justSegmented === options.label
  if (pressed) justSegmented = null

  const at = (value: string): HTMLElement | null => {
    const index = options.options.findIndex((choice) => choice.value === value)
    return index < 0 ? null : buttons[index]
  }
  placeThumb(node, thumb, at, was, options.value, pressed)
  return node
}

interface ActionChoice {
  label: string
  glyph: Node
  /** Present only for a cell that HOLDS a state; omit for a pure action. */
  pressed?: boolean
  disabled?: boolean
  onClick(): void
}

/**
 * Two to four buttons drawn as one joined block — Figma's align and flip
 * triples.
 *
 * Unlike `iconSegmented` there is no invariant that one of them is on: these
 * are actions, and `pressed` is optional per cell. The visual difference is a
 * hairline of panel ground between the cells instead of a continuous rail, so
 * the two never have to be told apart by reading the handler.
 */
export function actionGroup(options: { label: string; buttons: ActionChoice[] }): HTMLElement {
  return el(
    "div",
    { class: "de-agroup", role: "group", "aria-label": options.label },
    options.buttons.map((entry) => {
      const button = iconButton({
        label: entry.label,
        glyph: entry.glyph,
        pressed: entry.pressed,
        onClick: entry.onClick,
      })
      if (entry.disabled) (button as HTMLButtonElement).disabled = true
      return button
    })
  )
}

/**
 * The 3x3 position field — one filled block with nine rests and one mark.
 *
 * `cells` arrives row-major, nine of them. The chosen cell carries its glyph
 * and the other eight draw the stylesheet's dot, which is why `glyph` is only
 * read when `pressed` is true: a dot is not an icon and must not come off the
 * ramp.
 *
 * One Tab stop, with the arrows moving the choice (a roving `tabindex`): nine
 * stops took a keyboard user nine presses to get past one control. Left and
 * Right stay in the row, Up and Down change rows, nothing wraps. An arrow onto
 * a cell that is already marked (the spread line under Auto spacing) only
 * moves focus; any other cell is picked, and focus goes there FIRST so the
 * panel's rebuild finds it by its `data-de-field` id and puts it back.
 */
export function alignPad(options: {
  /** Focus memory for the cells: each is `${id}.${index}`. */
  id?: string
  label: string
  /** What the marks mean when they are not one choice (Auto spacing marks a line). */
  description?: string
  cells: Array<{ label: string; pressed: boolean; glyph: Node; onClick(): void }>
}): HTMLElement {
  const stop = Math.max(0, options.cells.findIndex((cell) => cell.pressed))
  const buttons = options.cells.map((cell, index) =>
    el(
      "button",
      {
        class: "de-pad-cell",
        type: "button",
        title: cell.label,
        "aria-label": cell.label,
        "aria-pressed": String(cell.pressed),
        tabindex: index === stop ? "0" : "-1",
        "data-de-field": options.id ? `${options.id}.${index}` : undefined,
        onclick: cell.onClick,
      },
      /*
       * The mark is mounted on every cell, not only the pressed one.
       *
       * Appending it on press gave the browser nothing to interpolate: a node
       * that did not exist a frame ago has no previous state, so the dot-to-
       * mark swap could only ever be a substitution. Both are present now and
       * `css/panels.ts` crossfades between them off `aria-pressed`. The cost
       * is eight hidden 12px glyphs per pad, which is the same trade
       * `core/swap-mark.ts` makes everywhere else in the chrome.
       */
      [cell.glyph]
    )
  )
  const pad = el(
    "div",
    { class: "de-pad", role: "group", "aria-label": options.label, "aria-description": options.description },
    buttons
  )
  // Whichever cell holds focus is the stop, so Shift+Tab comes back to it.
  pad.addEventListener("focusin", (event) => {
    if (!buttons.includes(event.target as HTMLButtonElement)) return
    for (const button of buttons) button.tabIndex = button === event.target ? 0 : -1
  })
  pad.addEventListener("keydown", (event) => {
    const step = PAD_STEP[event.key]
    if (!step) return
    // Kept here, modifiers too: unhandled, an arrow scrolls the panel. The
    // canvas already ignores keys from chrome, so the stop only keeps the pad's
    // arrows from any other listener on the way up.
    event.preventDefault()
    event.stopPropagation()
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    const from = buttons.indexOf(event.target as HTMLButtonElement)
    if (from < 0) return
    const to = from + step
    if (to < 0 || to >= buttons.length || (Math.abs(step) === 1 && Math.floor(to / 3) !== Math.floor(from / 3))) return
    focusControl(buttons[to])
    if (buttons[to].getAttribute("aria-pressed") !== "true") buttons[to].click()
  })
  return pad
}

/** Arrow key to cell offset on the pad's row-major 3x3. */
const PAD_STEP: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }

/**
 * One shake of a field that refused what was typed (`css/panels.ts`). The
 * attribute comes off and goes back on with a reflow between, so a second
 * refusal mid-shake plays again from the start. None under reduced motion:
 * the old value coming back is the whole answer there.
 */
export function refused(field: Element | null): void {
  if (!(field instanceof HTMLElement) || prefersReducedMotion()) return
  field.removeAttribute("data-de-rejected")
  void field.offsetWidth
  field.setAttribute("data-de-rejected", "")
  field.addEventListener("animationend", function done(event) {
    if (event.target !== field) return
    field.removeAttribute("data-de-rejected")
    field.removeEventListener("animationend", done)
  })
}

/** Shift coarsens, Alt/Cmd refines — Figma's two scrub gears. */
function modifierScale(event: { shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }): number {
  if (event.shiftKey) return 10
  if (event.altKey || event.metaKey || event.ctrlKey) return 0.1
  return 1
}

interface TextFieldOptions {
  id?: string
  /** A letter or a drawn mark, never a word — see `NumberFieldOptions.label`. */
  label: string | Node
  /** The accessible name, required once `label` can be a glyph with no text. */
  title?: string
  value: string
  placeholder?: string
  onCommit(value: string): void
}

/**
 * A free-text field with the number field's commit and cancel contract: Enter
 * or leaving a changed value commits once, Escape puts the last committed text
 * back. `committed` is what makes "once" true — Enter's own blur fires `change`
 * for the value it has just committed, and that second call used to reach the
 * writer as a duplicate.
 */
export function textField(options: TextFieldOptions): HTMLElement {
  const name = accessibleName(options.title, options.label)
  let committed = options.value
  const input = el("input", {
    type: "text",
    "aria-label": name,
    value: committed,
    placeholder: options.placeholder ?? "",
    "data-de-field": options.id,
  }) as HTMLInputElement
  const commit = () => {
    committed = input.value
    input.defaultValue = committed
    options.onCommit(committed)
  }
  input.addEventListener("change", () => {
    if (input.value !== committed) commit()
  })
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      if (input.value !== committed) commit()
      input.blur()
    } else if (event.key === "Escape") {
      event.preventDefault()
      input.value = committed
      input.blur()
    }
  })
  return el("div", { class: "de-field" }, [
    el("span", { class: "de-field-label", style: "cursor:default", title: name }, [options.label]),
    input,
  ])
}

interface SelectFieldOptions {
  id?: string
  label: string
  value: string
  options: Array<{ value: string; label: string }>
  /**
   * Shown when `value` names no option — `Mixed` across a multi-selection.
   * Without it a native select falls back to its first option and claims a
   * value no layer has.
   */
  placeholder?: string
  onCommit(value: string): void
}

/**
 * A select, and a chevron so it looks like one.
 *
 * `appearance: none` is what lets `.de-select` wear the panel's own well
 * instead of the operating system's, and it takes the platform's disclosure
 * mark away with it. Nothing put one back, so every dropdown in the inspector —
 * the font weight, the stroke style, the effect type — was drawn as a text
 * field that happened to open a menu when pressed. The only way to discover it
 * was a dropdown was to click it.
 *
 * The mark is a SIBLING laid over the control rather than a `::after` on it,
 * because a `<select>` is a replaced element and its pseudo-elements are not
 * reliably drawn. That means the glyph sits on top of the thing it decorates
 * and would swallow the click that opens the menu — `css/base.ts` forces
 * `pointer-events: all` onto every `<svg>` in inspecting mode, which beats a
 * plain `pointer-events: none` on the wrapper. The rule in `css/panels.ts`
 * therefore targets `.de-select-caret svg` directly, which outranks it on
 * specificity rather than on source order.
 */
export function selectField(options: SelectFieldOptions): HTMLElement {
  const select = el("select", {
    class: "de-select",
    "aria-label": options.label,
    "data-de-field": options.id,
  }) as HTMLSelectElement
  if (options.placeholder !== undefined && !options.options.some((option) => option.value === options.value)) {
    // Disabled and hidden: it names the state and cannot be picked back.
    const blank = el("option", { value: "", disabled: true, hidden: true }, [options.placeholder]) as HTMLOptionElement
    blank.selected = true
    select.append(blank)
  }
  for (const option of options.options) {
    const node = el("option", { value: option.value }, [option.label]) as HTMLOptionElement
    if (option.value === options.value) node.selected = true
    select.append(node)
  }
  select.addEventListener("change", () => options.onCommit(select.value))
  return el("span", { class: "de-select-shell" }, [
    select,
    el("span", { class: "de-select-caret", "aria-hidden": "true" }, [
      icon("ChevronDown", tokens.icon.marker),
    ]),
  ])
}

/**
 * Where each icon rail's chip last was, and which rail the user just pressed.
 *
 * The chip travels, which is what a segmented control is for — but this panel
 * rebuilds all thirteen sections on every commit, so the control the user
 * pressed is gone before anything could animate and its replacement arrives
 * already correct.
 *
 * So the chip is placed at the value the control had LAST time it was built and
 * moved to the current one a frame later. The rebuild stops mattering: the new
 * control performs the transition the old one would have.
 *
 * Per rail label (the label is unique within the Design tab; two rails sharing
 * one would animate from each other's value):
 *
 *   unknown --built--> shown(value) --built again--> shown(value')   (chip placed, no travel)
 *   shown(v) --pressed--> pressed --next build--> shown(v')           (chip travels v → v')
 *
 * `justSegmented` is the `pressed` state, read once by the next build: without
 * it, selecting a second element whose value differs would slide the chip as if
 * somebody had pressed it, and a panel that animates on selection change is a
 * panel that animates constantly.
 */
const segmentedWas = new Map<string, string>()
let justSegmented: string | null = null

/**
 * Puts a segmented control's chip under its value, the moment the control is
 * on screen.
 *
 * A control that is only being SHOWN — a new selection, a rebuild after some
 * other row's commit — is placed in a microtask. The inspector builds in a
 * microtask of its own and appends every section before it ends, so by this
 * one the control is attached and the next frame paints it with its chip.
 * This was a `requestAnimationFrame`, which from inside a build that ran in a
 * frame callback means the NEXT frame: every selection painted the per-item
 * fallback for one frame and swapped in the chip a frame later, and the panel
 * did not settle until then. A control built anywhere that is not yet attached
 * measures zero, which the surface refuses, and its resize observer places it
 * once it is laid out.
 *
 * A control that was just PRESSED keeps the two frames: park where the
 * previous build had the chip, paint that, then release to the new value so
 * the chip performs the move its replaced predecessor never got to.
 */
function placeThumb(
  node: HTMLElement,
  thumb: TravellingSurface,
  at: (value: string) => HTMLElement | null,
  was: string | undefined,
  value: string,
  pressed: boolean
): void {
  const travels = pressed && was !== undefined && was !== value
  if (!travels) {
    queueMicrotask(() => {
      if (liveThumbs.has(node)) thumb.track(at(value))
    })
    return
  }
  requestAnimationFrame(() => {
    if (!liveThumbs.has(node)) return
    thumb.track(at(was))
    requestAnimationFrame(() => {
      if (liveThumbs.has(node)) thumb.track(at(value))
    })
  })
}

interface IconButtonOptions {
  label: string
  /**
   * A unicode mark or a drawn one.
   *
   * It was `string` while every caller had a `⇤` to hand. The align strip draws
   * real glyphs now, and a caller that has an `<svg>` should not have to build
   * the button itself just to pass one in — that is how a second, subtly
   * different button gets written.
   */
  glyph: string | Node
  pressed?: boolean
  onClick(): void
}

function iconButton(options: IconButtonOptions): HTMLElement {
  return el(
    "button",
    {
      class: "de-tool",
      type: "button",
      title: options.label,
      "aria-label": options.label,
      "aria-pressed": options.pressed === undefined ? undefined : String(options.pressed),
      onclick: options.onClick,
    },
    [options.glyph]
  )
}

/** Small trailing affordance on a list row or a section header: `+`, eye, `−`. */
export function miniButton(options: {
  label: string
  glyph: string | Node
  pressed?: boolean
  danger?: boolean
  /* The event is passed through so a handler can reach the row it is in — a
     destructive one needs to close that row before the panel rebuilds without
     it. Optional in the signature, so the many handlers that ignore it are
     unchanged. */
  onClick(event: Event): void
}): HTMLElement {
  return el(
    "button",
    {
      class: options.danger ? "de-mini de-mini--danger" : "de-mini",
      type: "button",
      title: options.label,
      "aria-label": options.label,
      "aria-pressed": options.pressed === undefined ? undefined : String(options.pressed),
      onclick: options.onClick,
    },
    [options.glyph]
  )
}

/**
 * A collapsible section. The header folds the body in place rather than asking
 * the panel to re-render: a rebuild here would drop focus from whatever the
 * user was editing two controls down.
 */
export function section(
  title: string,
  body: HTMLElement,
  actions?: HTMLElement,
  /**
   * Whether this section starts folded the FIRST time it is drawn.
   *
   * Only consulted when the panel has no memory of the section yet, so it is a
   * default rather than a state: once the user has folded or unfolded it, their
   * choice wins for the rest of the session and this argument is ignored.
   *
   * Responsive passes it, because per-breakpoint overrides are a web concept a
   * Figma user did not come for and the section folds on arrival; Selection
   * colors passes it above four colours, where the list would push everything
   * under it a screen down.
   */
  collapsedByDefault = false,
  /**
   * A sentence that explains the SECTION, shown when the title is hovered.
   *
   * Replaced the help dot this slot used to take: the explanation now opens
   * from the title itself, so there is no glyph to find. The same sentence is
   * set as the fold button's `aria-description` for keyboard and screen-reader
   * users, since the tooltip card is `aria-hidden`.
   */
  hint?: string,
  /**
   * Optional explicit fold-memory key, when two tabs hold sections with the
   * same title (e.g. Design's Appearance vs Actions' Appearance footer).
   */
  key?: string
): HTMLElement {
  // A default, not a choice: it is not stored, so a section whose default
  // changes with its content (Selection colors folds above four colours)
  // follows it until the user presses the header, and their choice wins after.
  const id = key ?? foldId(title)
  const folded = (): boolean => sectionFolds.get(id) ?? collapsedByDefault
  const collapsed = folded()
  const wrapped = el("div", { class: "de-section-body" }, [body])
  wrapped.hidden = collapsed
  /*
   * The layer that CLIPS, so the body can be seen to open and shut.
   *
   * The fold used to be `hidden` and nothing else: the chevron turned over
   * 120ms and the section it describes arrived between two frames. A mark that
   * animates over a body that does not is the worst of both — it promises a
   * movement and then denies it, which is what makes a press on one of these
   * headers read as a flicker rather than as something opening.
   *
   * A wrapper, and not a height written onto the body, because the thing being
   * animated is a grid row: see `.de-section-fold` in `css/panels.ts` for why
   * the row goes on a box of its own and the padded body stays inside it. The
   * body keeps its `hidden` — that attribute is still the fold's STATE, read by
   * the CSS and by every test that asks whether a section is shut; the wrapper
   * only draws it.
   */
  const fold = el("div", { class: "de-section-fold" }, [wrapped])

  /*
   * Title first, chevron last, and the fold button behind both.
   *
   * The chevron used to lead the header, which pushed every section title one
   * glyph plus a gap to the right of the rows it heads — the panel's left edge
   * read as bent, because the titles started on a column nothing else in the
   * body used. Moving it to the trailing edge puts the title back on the 8px
   * the body pads to, and gives the chevrons a column of their own against the
   * panel's right edge.
   *
   * That splits one control across a third thing that has to stay separately
   * clickable: the `+` some sections carry. A `+` nested inside the fold button
   * would be a button inside a button — invalid, and unreachable by keyboard.
   * So the button holds no content at all. It is an empty layer stretched over
   * the whole bar (see `.de-section-toggle`), with the title, the actions and
   * the chevron laid over it as grid items; only the actions take their own
   * clicks back.
   */
  const toggle = el("button", {
    class: "de-section-toggle",
    type: "button",
    "aria-expanded": String(!collapsed),
    // The button has no text of its own now, so the name has to be stated.
    "aria-label": title,
    title: `${collapsed ? "Expand" : "Collapse"} ${title}`,
  })
  if (hint) toggle.setAttribute("aria-description", hint)

  const header = el("div", { class: "de-section-header de-section-header--collapsible" }, [
    toggle,
    sectionHeading(title, hint),
    actions ? el("span", { class: "de-section-actions" }, [actions]) : null,
    el("span", { class: "de-chevron", "aria-hidden": "true" }, [icon("ChevronRight", tokens.icon.marker)]),
  ])

  /*
   * The listener sits on the header, not on the button, and catches the
   * button's own click on the way up.
   *
   * The chevron is no longer inside the button, and `pointer-events: none` is
   * not enough to make a click on it reach the layer underneath: inspecting
   * mode forces `pointer-events: all` onto every `<svg>` in the document so
   * that icons in the APP can be selected, and that sweeps up the chrome's own
   * glyphs. That was harmless while every glyph sat inside the control it
   * belonged to and its click merely bubbled there. Listening one level up
   * restores that, and keeps working whatever the glyph's hit behaviour is.
   */
  header.addEventListener("click", (event) => {
    // The `+` is inside the bar but is not part of the fold: a press on it must
    // add a fill, not collapse the section the new row would land in.
    if ((event.target as HTMLElement | null)?.closest(".de-section-actions")) return
    const next = !folded()
    sectionFolds.set(id, next)
    wrapped.hidden = next
    toggle.setAttribute("aria-expanded", String(!next))
    toggle.setAttribute("title", `${next ? "Expand" : "Collapse"} ${title}`)
    header.classList.toggle("de-section-header--collapsed", next)
  })
  header.classList.toggle("de-section-header--collapsed", collapsed)

  return el("div", { class: "de-section" }, [header, fold])
}

/**
 * A section with nothing in it yet: the title, dimmed, and the `+` that adds
 * the first entry. Figma draws an empty Stroke, Effects or Export this way, a
 * one-line header instead of a body that says "No stroke", so the sections an
 * element does use stay near the top of the panel.
 *
 * No fold: there is no body to fold, and a chevron on an empty header would
 * promise content that is not there.
 */
export function emptySection(title: string, actions: HTMLElement): HTMLElement {
  const header = el("div", { class: "de-section-header de-section-header--empty" }, [
    sectionHeading(title),
    el("span", { class: "de-section-actions" }, [actions]),
  ])
  return el("div", { class: "de-section de-section--empty", "data-de-empty": "true" }, [header])
}

/**
 * The header's first track: the title. With a hint, the title carries it as
 * its tooltip and is lifted above the fold layer so the pointer reaches it; a
 * click on it still bubbles to the header and folds the section.
 */
function sectionHeading(title: string, hint?: string): HTMLElement {
  const text = el("span", { class: "de-section-title" }, [title])
  if (hint) setTitleHint(text, hint)
  return text
}

function setTitleHint(text: HTMLElement, hint: string): void {
  text.classList.add("de-section-title--hint")
  text.setAttribute(TIP_ATTR, hint)
  text.setAttribute(TIP_WRAP_ATTR, "")
}

/**
 * Rewrite a section's header hint after it is built — for a sentence that
 * changes, like the DS lint header's list of checkers.
 */
export function setSectionHint(section: HTMLElement, hint: string): void {
  const text = section.querySelector<HTMLElement>(":scope > .de-section-header > .de-section-title")
  if (text) setTitleHint(text, hint)
  section
    .querySelector(":scope > .de-section-header > .de-section-toggle")
    ?.setAttribute("aria-description", hint)
}
