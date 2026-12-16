/**
 * Annotation capture on the canvas, and the pins it leaves behind.
 *
 * The store remembers notes; this is where one gets made. Three gestures,
 * because the thing worth annotating is not always an element: a click pins a
 * note on what is under it, a drag draws (a circle or an arrow says "this one,
 * here" faster than words, and can mark a gap that has no element), and a text
 * selection pins one on the exact words. Strokes add up in one composer and
 * save as one note; `./sketch` keeps them small and draws them back.
 *
 * Everything here is inert unless `annotating` is set. The mode lives in the
 * store rather than in this file for the reason `core/store` gives, and the
 * consequence lands here: the selection lane keeps every handler it has
 * installed and stands down through `selectionOwnsInput()`, so this module
 * never unbinds anything to take the pointer. It only has to be sure that when
 * it does take it, it takes all of it.
 */

import { after, boxContainsPoint, CHROME_ATTR, clamp, el, isCanvasElement, isChrome, listen, releaseChromeFocus, unref } from "../core/dom"
import { installChromeFocusShield, isHostAction, setChromeDragShield, setNotesCanvasBlockGate, withDezziListeners } from "../core/focus"
import { tokens } from "../core/tokens"
import { mountChrome } from "../core/top-layer"
import { arriveFrom, playExit, prefersReducedMotion, smoothScroll } from "../core/motion"
import { editorMarksShown, editorOwnsInput, editorStandDownChanged, onRouteChange } from "../core/store"
import type { EditorContext } from "../core/context"
import { ensureSheet } from "../core/css-slots"
import { annotationsCss, MARKER } from "../core/css/annotations"
import { preloadChunk } from "../core/lazy-chunks"
import {
  annotationSettings,
  annotations,
  followPage,
  notePinsVisible,
  notesPageKey,
  onAnnotationsChange,
  onMarkerLayerChange,
  onSettingsChange,
  setMarkerLayer,
  updateSettings,
} from "./store"
import { pinNote, restoreAfterReload, rewriteNote } from "./actions"
import {
  clearComposerAfterImages,
  mountComposerAvatar,
  type ComposerAvatar,
  type ComposerBox,
  type ComposerEdges,
} from "./composer-avatar"
import { editElement, editShownOn, edits, findEditElement, findNoteElement, onEditsChange } from "./journal"
import { editNoteText } from "./edit-words"
import { NOT_FOUND_SENTENCE, noteMissing, onChangeStates, rowView, setNoteMissing, type RowState } from "./change-state"
import { canSend, composerSendHint, onSendChange, requestSend, sendMode, sendSavedNote, sendTarget, targetName } from "./handover"
import { onAgentRunChange } from "./agent-run"
import { onHostBridgeChange } from "../shell/agent-host"
import { onInsetsChange } from "../shell/insets"
import { SHORTCUTS, historyAction, isMac, matchShortcut, shortcutText } from "../core/keymap"
import { icon } from "../core/icons"
import { cssPath, describeElement, outboxItems, outboxNumbers } from "./output"
import { MAX_STROKES, anchorFor, describeStrokes, marksLine, packStrokes, pageRect, penOutline, penWidths, sketchBounds, strokeLength, strokePath, strokesBox, textLines, type Sample } from "./sketch"
import { elementName } from "./identify"
import type { AnnotationKind, AnnotationRect, AnnotationRecord, AnnotationTarget, EditRecord, OutboxItem, SketchPoint } from "./types"

/**
 * One pixel more than the marquee's threshold, and deliberately so: a drawing
 * cannot be undone by clicking elsewhere — it opens a composer — so a hand
 * that shook during a click should still read as a click.
 */
const DRAG_THRESHOLD = 4

/**
 * A first stroke whose path is shorter than this is a click that slipped, and
 * pins on the element under the press. Past 4px a trackpad click still
 * travels; nobody draws a mark this small on purpose as the first of a drawing.
 */
const SLIP = 16

/** A pointer sample is kept only this far from the last one kept: hand jitter is not shape. */
const SAMPLE_GAP = 2

/** Half the widest pen line plus its 1px halo: a drawing's pin sits this far clear of its box. */
const INK_PAD = 4

const SVG_NS = "http://www.w3.org/2000/svg"

/** An SVG node the editor owns, marked as chrome as `el()` marks its own. */
function svg<K extends keyof SVGElementTagNameMap>(tag: K, className?: string): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag)
  node.setAttribute(CHROME_ATTR, "")
  if (className) node.setAttribute("class", className)
  return node
}

const r1 = (n: number): string => String(Math.round(n * 10) / 10)

/** Keep-out from the viewport edge, the same margin the token picker uses. */
const EDGE = 8

/** Gap between the thing being annotated and the composer above or below it. */
const GAP = 8

/** How far past the viewport a pin may sit before it stops being painted. */
const BLEED = 32

/**
 * The contract between a note's two views: the pin here, and the row in the
 * Notes panel.
 *
 * They are ONE note seen twice, so they have to light up together — a list of
 * six rows beside six pins is unreadable unless pointing at either half says
 * which half of the pair the other is. The seam is three events on `window`,
 * the same one `dezzi:highlight-elements` already uses between the
 * options panel and the canvas, and for the same reason: the two surfaces are
 * mounted independently, neither owns the other, and an import either way
 * would make the marker layer unusable without the panel or vice versa.
 *
 *   `dezzi:annotation-hover`  panel -> canvas  `{ id: string | null }`
 *     The pointer is on that row, or has left every row (`null`). The matching
 *     pin takes `MARKER_ACTIVE`; the stylesheet owns what that looks like.
 *
 *   `dezzi:marker-hover`      canvas -> panel  `{ id: string | null }`
 *     The mirror of it. The pointer is on that pin, or has left it (`null`),
 *     and the panel lights the matching row.
 *
 *   `dezzi:annotation-edit`   panel -> canvas  `{ id: string }`
 *     Scroll that note into view and re-open its composer over the page,
 *     prefilled, saving back to the SAME note rather than writing a second one.
 *
 *   `dezzi:annotation-focus`  panel -> canvas  `{ id: string }`
 *     Scroll that edit's element into view and select it on the page.
 *
 * `null` is a value in the hover pair rather than a second event, because the
 * two halves have to be handled by one code path: a listener that only ever
 * hears "now this one" is how a highlight gets stuck on a row nobody is on.
 */
const HOVER_EVENT = "dezzi:annotation-hover"
const MARKER_HOVER_EVENT = "dezzi:marker-hover"
const EDIT_EVENT = "dezzi:annotation-edit"
const FOCUS_EVENT = "dezzi:annotation-focus"
/**
 * Another surface asks for a new note on an element: `{ element: Element }`.
 * The canvas menu's and the layer header's **Add a note…** send it. The
 * composer opens on the element exactly as a click in Notes mode would, with
 * no mode change, and the note is saved the same way (`pinNote`).
 */
const COMPOSE_EVENT = "dezzi:annotation-compose"

/**
 * What a pin says of its item's send: three looks, and no more, read off the
 * row's own state (`rowView`, the one reader), so the page and the Changes tab
 * cannot tell one item two ways.
 *
 *   open      unsent, Sent, Not applied, Rejected, Stopped, Undone: the pin as it always was
 *   working   Working: the same pin, one ring turning round it (reduced motion: none)
 *   finished  Done, Adapted: a quiet neutral pin with a check
 *
 * Sent stays open on purpose: no agent has it yet, and the row's word already
 * says so. Not applied and Rejected stay open because they still ask for the
 * designer; a quieter pin would tell them the work is over.
 */
type PinLook = "open" | "working" | "finished"

function pinLook(state: RowState): PinLook {
  if (state === "working") return "working"
  if (state === "done" || state === "adapted") return "finished"
  return "open"
}

/** The accessible name and the tooltip: the item's words, then its state sentence. */
function withState(words: string, sentence: string | null): string {
  if (!sentence) return words
  const stop = /[.!?…]$/.test(words.trim()) ? "" : "."
  return `${words}${stop} ${sentence}`
}

/** The pin the panel is pointing at. The look belongs to `css/annotations`. */
const MARKER_ACTIVE = "de-ann-marker--active"
/**
 * A pin that has just been placed, for the length of its arrival.
 *
 * Saving a note used to reveal a pooled node with `display: block`, which is
 * not something the browser can animate and is the one moment in this layer
 * that is genuinely an OBJECT landing on a surface rather than a value
 * changing. The class is added for the note's first paint and taken off once
 * the animation has run; `css/annotations.ts` owns the rest.
 */
const MARKER_ARRIVING = "de-ann-marker--arriving"
/** Read off the ramp rather than restated, so the class and the timer agree. */
const ARRIVE_MS = (): number =>
  prefersReducedMotion() ? 0 : Number.parseFloat(tokens.duration.reveal)

/**
 * The pin's look and what it shows, written only on change: this runs every
 * frame of a scroll.
 *
 * A finished pin shows a check in place of its number. At 22px a numeral in a
 * quieter fill still reads as "item 3, open"; the check reads as done before
 * the colour does, and it is the non-colour channel that keeps finished and
 * open apart on a grey display. The number stays in the pin's name and on the
 * row, and pointing at the pin still lights the row.
 */
function paintLook(marker: HTMLButtonElement, look: PinLook, label: string): void {
  const wanted = look === "open" ? undefined : look
  if (marker.dataset.dePin !== wanted) {
    if (wanted) marker.dataset.dePin = wanted
    else delete marker.dataset.dePin
  }
  const shows = look === "finished" ? "check" : label
  if (marker.dataset.deShows === shows) return
  marker.dataset.deShows = shows
  if (look === "finished") marker.replaceChildren(icon("Check", tokens.icon.inline))
  else marker.textContent = label
}

/** A viewport-space box: what a gesture produced and what the composer anchors to. */
interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** A viewport-space point: the top-left corner a pin is anchored to. */
interface Point {
  left: number
  top: number
}

/** Where a pin is anchored, and the live element when there is one to measure. */
interface Anchor extends Point {
  element?: Element
  /** The box's right edge, where the gutter is in right-to-left text and where a fan wraps. */
  right?: number
}

/** How long a measured gutter is trusted while its element keeps its size. */
const ROOM_MS = 500

/**
 * One pin as `paint` decided it, before any of it is written to a node.
 *
 * Built for every item first and written second, which is the read-then-write
 * split `paint` exists to keep: every rect this needs has been measured by the
 * time the first style is set.
 */
interface Pin {
  id: string
  kind: "note" | "edit"
  look: PinLook
  label: string
  /** The accessible name, which carries the number and says which kind it is. */
  name: string
  /** The tooltip: a note's own words, an edit's change. */
  title: string
  /** A note whose element is not on the page: its pin sits at the stored rect, muted. */
  missing: boolean
  left: number
  top: number
}

/**
 * Space between two pins fanned out from one anchor. Enough to read them as two
 * objects; small enough that they still read as belonging to one element.
 */
const FAN_GAP = 2

/**
 * Where the `slot`th pin on an element whose box starts at `anchor` sits.
 *
 * A pin anchored ON the element's corner covered its first letters (journey
 * a read the heading "Pro plan" as "o plan"), and the text is what the note
 * is about. So a pin sits in the gutter left of the element, centred on its
 * first line, 2px off its edge, and the pins that share the element fan
 * outward from there while the gutter has room.
 *
 * The gutter is bounded by what sits left of the element (`pinRoom`), not
 * only by the canvas: a pin over the previous nav link's last letters reads
 * as that link's pin, which is worse than covering its own. Where there is
 * no clean gutter, the pin takes the element's outside top-left corner, at
 * least half off its box (clear of it when the space above is empty), and
 * moved left into what gutter there is, so it covers a few pixels of the
 * first glyph rather than half a disc (round 6 re-review N4). The rest fan
 * right along its top edge, inside the element's own column. A row that
 * reaches the element's right edge wraps to a row above only while that row
 * stays below whatever sits above the element (`headroom`): a third pin on
 * a narrow button under a nav landed on a nav link and read as its pin
 * (re-review N3). Past that the pins go on along the top edge, right of the
 * column, up to the next thing on that line (`reach`), and only then down
 * over the element's own box: on its own text, never on a neighbour. Never
 * up past the canvas's top, never left past the docked panel nor right past
 * the right one (round 6 review S3). In right-to-left text all of it
 * mirrors: the gutter is right of the element, where its first line starts.
 */
export function pinSlot(
  anchor: Point & { right?: number },
  edges: { left: number; top: number; right?: number },
  slot: number,
  room: PinRoom = OPEN_ROOM
): Point {
  if (room.rtl) {
    // Mirror x, place as left-to-right, mirror back.
    const right = anchor.right ?? anchor.left
    const mirrored = pinSlot(
      { left: -right, top: anchor.top, right: -anchor.left },
      { left: -(edges.right ?? Number.POSITIVE_INFINITY), top: edges.top, right: -edges.left },
      slot,
      { ...room, rtl: false }
    )
    return { left: -mirrored.left - MARKER, top: mirrored.top }
  }
  const step = MARKER + FAN_GAP
  const maxLeft = Math.max(edges.left, (edges.right ?? Number.POSITIVE_INFINITY) - MARKER)
  const clampX = (x: number): number => Math.min(maxLeft, Math.max(edges.left, x))
  // The gutter ends at the canvas edge or at whatever sits left of the
  // element, whichever is nearer: a pin past either reads as the
  // neighbour's (round 6 review M1, nav links 8px apart).
  const limit = Math.max(edges.left, anchor.left - room.gutter)
  const roomLeft = Math.max(0, Math.floor((anchor.left - limit) / step))
  const line = Math.max(edges.top, anchor.top + room.line - MARKER / 2)
  if (slot < roomLeft) return { left: clampX(anchor.left - (slot + 1) * step), top: line }
  // No clean gutter: the outside top-left corner, half off the box, as a
  // comment pin sits, and the rest fan right along the top edge, inside the
  // element's own column.
  // It rises further, up to clear of the box, while the space above is
  // empty, so a pin on a bare nav link sits over the link, not on its first
  // letters.
  const rest = slot - roomLeft
  // With a gutter too narrow for a pin, the corner pin moves into it, 2px
  // still on the box at least, so less of the first glyph is covered.
  const corner0 = room.gutter > 0 && room.gutter < step ? anchor.left - MARKER + 2 : anchor.left - MARKER / 2
  const start = clampX(roomLeft > 0 ? anchor.left : Math.max(limit, corner0))
  const columnEnd = Math.min(maxLeft, Math.max(start, (anchor.right ?? Number.POSITIVE_INFINITY) - MARKER))
  const perRow = Math.max(1, Math.floor((columnEnd - start) / step) + 1)
  const rise = Math.min(step, Math.max(MARKER / 2, room.headroom))
  const corner = Math.max(edges.top, anchor.top - rise)
  // Rows above the corner row, each clear of what sits above the element.
  const ceiling = Math.max(edges.top, anchor.top - room.headroom)
  const rowsUp = Math.max(0, Math.floor((corner - ceiling) / step))
  const inColumn = perRow * (rowsUp + 1)
  if (rest < inColumn) return { left: start + (rest % perRow) * step, top: corner - Math.floor(rest / perRow) * step }
  // On along the top edge, right of the column, to the next thing on the line.
  const over = rest - inColumn
  const firstRight = start + perRow * step
  const rightEnd = Math.min(maxLeft, (anchor.right ?? anchor.left) + (room.reach ?? Number.POSITIVE_INFINITY) - MARKER)
  const onRight = Math.max(0, Math.floor((rightEnd - firstRight) / step) + 1)
  if (over < onRight) return { left: firstRight + over * step, top: corner }
  // Last: down over the element's own box.
  const down = over - onRight
  return { left: start + (down % perRow) * step, top: corner + (Math.floor(down / perRow) + 1) * step }
}

/**
 * What an element leaves its pin: `gutter`, the free width left of its box
 * before a neighbour or the edge of a painted container; `line`, the
 * distance from its top to the middle of its first line.
 */
export interface PinRoom {
  gutter: number
  line: number
  /** Right-to-left text: the first line starts at the right edge, and the gutter is there. */
  rtl?: boolean
  /** The free height above the box before content or a painted container's edge. */
  headroom: number
  /** The free width right of the box, along its top edge, before a neighbour or a painted container's edge. */
  reach?: number
}

/** A box with nothing measured: an unbounded gutter, a pin on its top edge's line. */
const OPEN_ROOM: PinRoom = { gutter: Number.POSITIVE_INFINITY, line: MARKER / 2, headroom: MARKER / 2 }

/** How many earlier siblings one level of the walk looks at, so a long list costs a bounded read. */
const ROOM_SIBLINGS = 24

const px = (value: string): number => {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Whether a container draws an edge a pin must not cross: a fill, a border, an outline or a shadow. */
function paintsEdge(style: CSSStyleDeclaration): boolean {
  const fill = style.backgroundColor
  const filled = Boolean(fill) && fill !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(fill)
  return (
    filled ||
    (Boolean(style.backgroundImage) && style.backgroundImage !== "none") ||
    px(style.borderLeftWidth) > 0 ||
    (Boolean(style.outlineStyle) && style.outlineStyle !== "none" && px(style.outlineWidth) > 0) ||
    (Boolean(style.boxShadow) && style.boxShadow !== "none")
  )
}

/**
 * The room `element` leaves a pin, measured from its box and its neighbours.
 *
 * Walks up from the element. At each level, an earlier sibling (or run of
 * text) whose box overlaps the pin's line and ends left of the element
 * bounds the gutter at its right edge: that is the previous link in a nav,
 * the previous button in a pair, the previous cell. A container that paints
 * an edge stops the walk at its inner edge, so a pin stays inside the card
 * its element belongs to. The first line's middle is the box's middle for a
 * one-line box (a button centres its label), else the padding plus half a
 * line.
 *
 * In right-to-left text the first line starts at the right edge, and the
 * element before it in a line sits to its right: the walk reads every box
 * mirrored (x negated), so the same rules measure the gutter on the right.
 */
function pinRoom(element: Element, box: { left: number; top: number; height: number; right?: number }): PinRoom {
  const style = getComputedStyle(element)
  const rtl = style.direction === "rtl"
  type Edges = { left: number; right: number; top: number; bottom: number; width: number; height: number }
  const flip = (b: Edges): Edges => (rtl ? { ...b, left: -b.right, right: -b.left, top: b.top, bottom: b.bottom, width: b.width, height: b.height } : b)
  const rect = rtl ? { left: -(box.right ?? box.left), top: box.top, height: box.height } : box
  const rectRight = rtl ? -box.left : box.right ?? box.left
  const padTop = px(style.paddingTop) + px(style.borderTopWidth)
  const padBottom = px(style.paddingBottom) + px(style.borderBottomWidth)
  const lineHeight = px(style.lineHeight) || px(style.fontSize) * 1.2 || MARKER
  const content = rect.height - padTop - padBottom
  const line = content < lineHeight * 1.5 ? rect.height / 2 : padTop + lineHeight / 2
  const bandTop = rect.top + line - MARKER / 2
  const bandBottom = bandTop + MARKER
  let limit = Number.NEGATIVE_INFINITY
  let ceiling = Number.NEGATIVE_INFINITY
  let rightLimit = Number.POSITIVE_INFINITY
  // The line pins run along right of the column: the box's top edge, half a pin
  // above and below it.
  const topBand = [rect.top - MARKER, rect.top + MARKER / 2]
  const considerRight = (seen: Edges) => {
    const box = flip(seen)
    if (box.width <= 0 || box.height <= 0) return
    if (box.bottom <= topBand[0] || box.top >= topBand[1]) return
    if (box.left < rectRight - 0.5) return
    rightLimit = Math.min(rightLimit, box.left)
  }
  // The column a corner pin rises in: half off the box to its first pins.
  const columnLeft = rect.left - MARKER / 2
  const columnRight = rect.left + MARKER * 2
  const consider = (seen: Edges) => {
    const box = flip(seen)
    if (box.width <= 0 || box.height <= 0) return
    if (box.bottom <= rect.top + 0.5) {
      if (box.right > columnLeft && box.left < columnRight) ceiling = Math.max(ceiling, box.bottom)
      return
    }
    if (box.bottom <= bandTop || box.top >= bandBottom) return
    if (box.right > rect.left + 0.5) return
    limit = Math.max(limit, box.right)
  }
  let node: Element = element
  while (node.parentElement && node !== document.body) {
    let sibling = node.previousSibling
    for (let seen = 0; sibling && seen < ROOM_SIBLINGS; seen += 1, sibling = sibling.previousSibling) {
      if (sibling instanceof Element) {
        if (sibling.closest("[data-dezzi]")) continue
        consider(sibling.getBoundingClientRect())
        // An inline run that wraps ends left of the element on its last line
        // only, which its whole box hides.
        const lines = sibling.getClientRects?.() ?? []
        if (lines.length > 1) for (const line of Array.from(lines)) consider(line)
      } else if (sibling.nodeType === Node.TEXT_NODE && sibling.textContent?.trim()) {
        const range = document.createRange()
        range.selectNodeContents(sibling)
        // jsdom draws no text; a browser measures each line of the run.
        if (typeof range.getClientRects === "function") for (const line of Array.from(range.getClientRects())) consider(line)
      }
    }
    let next = node.nextSibling
    for (let seen = 0; next && seen < ROOM_SIBLINGS; seen += 1, next = next.nextSibling) {
      if (!(next instanceof Element) || next.closest("[data-dezzi]")) continue
      considerRight(next.getBoundingClientRect())
      const lines = next.getClientRects?.() ?? []
      if (lines.length > 1) for (const line of Array.from(lines)) considerRight(line)
    }
    const parent: Element = node.parentElement
    if (parent === document.body || parent === document.documentElement) break
    const parentStyle = getComputedStyle(parent)
    if (paintsEdge(parentStyle)) {
      const edge = flip(parent.getBoundingClientRect())
      limit = Math.max(limit, edge.left + px(rtl ? parentStyle.borderRightWidth : parentStyle.borderLeftWidth))
      rightLimit = Math.min(rightLimit, edge.right - px(rtl ? parentStyle.borderLeftWidth : parentStyle.borderRightWidth))
      ceiling = Math.max(ceiling, edge.top + px(parentStyle.borderTopWidth))
      break
    }
    node = parent
  }
  return { gutter: rect.left - limit, line, headroom: rect.top - ceiling, reach: rightLimit - rectRight, ...(rtl ? { rtl } : {}) }
}

/** One completed gesture, before the user has said anything about it. */
interface Gesture {
  kind: AnnotationKind
  box: Box
  /** The live node the note is about, or `null` when there is none. */
  element: Element | null
  selectedText: string | null
}


/** One composer at a time, so its hint can carry one id. */
const COMPOSER_HINT_ID = "de-ann-composer-hint"

/**
 * A command's chord as `aria-keyshortcuts` spells it ("Meta+Enter" on a Mac,
 * "Control+Enter" elsewhere), read off the one keymap as the printed label
 * is; "" for a command no row binds.
 */
export function ariaKeys(command: string, mac = isMac()): string {
  const chord = SHORTCUTS.find((entry) => entry.command === command)?.chord
  const key = chord?.key ?? chord?.code
  if (!chord || !key) return ""
  const parts: string[] = []
  if (chord.ctrl || (!mac && chord.mod)) parts.push("Control")
  if (chord.alt) parts.push("Alt")
  if (chord.shift) parts.push("Shift")
  if (mac && chord.mod) parts.push("Meta")
  parts.push(key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1))
  return parts.join("+")
}

/** The mounted lane's answer to `notesBusy`; nothing is busy before it mounts. */
let busy = (): boolean => false

/**
 * Whether a Notes press is down or a note composer is open. A held Space
 * starts no hold over either: it would close the composer it was typed near,
 * or turn a press into a click on the app.
 */
export function notesBusy(): boolean {
  return busy()
}

export function installAnnotations(context: EditorContext): () => void {
  ensureSheet("annotations", annotationsCss)
  preloadChunk("avatar")
  installChromeFocusShield()
  setNotesCanvasBlockGate(
    () => annotationSettings().scope === "app" && annotationSettings().blockPageInteractions
  )
  const layer = el("div", { class: "de-ann-layer" })
  context.slots.overlay.append(layer)

  /** Pins are pooled: a scroll must not allocate DOM on every frame. */
  const markers: HTMLButtonElement[] = []

  let outline: HTMLElement | null = null
  let composer: HTMLElement | null = null
  let dismiss: () => void = () => {}
  /** True while dragging a text selection that started in the composer textarea. */
  let selectingComposerText = false
  let textDragGen = 0
  let releaseComposerHold: (() => void) | null = null
  const startComposerTextDrag = (): void => {
    textDragGen += 1
    selectingComposerText = true
    setChromeDragShield(true)
  }
  const endComposerTextDrag = (): void => {
    textDragGen += 1
    if (!selectingComposerText) return
    selectingComposerText = false
    setChromeDragShield(false)
  }
  // Runs in `window` capture so releases inside the composer card (where
  // `shieldChromeRoot` stops bubble propagation) still clear drag state on the
  // next microtask after `swallow()` has inspected `selectingComposerText`.
  const scheduleEndComposerTextDrag = (): void => {
    if (!selectingComposerText) return
    const mine = textDragGen
    queueMicrotask(() => {
      if (textDragGen === mine) endComposerTextDrag()
    })
  }

  /**
   * The element under the pointer while annotating.
   *
   * Local rather than `state.hovered`, and that is not tidiness: writing it to
   * the store would wake the selection painter and draw an accent outline over
   * the element as well, which is the editor claiming it is about to select
   * something it will not select.
   */
  let hovered: Element | null = null
  let lastPointer: { x: number; y: number } | null = null

  /**
   * Whether the mode's transient surfaces are currently on screen.
   *
   * Not the same question as "is the mode on", and the gap is the bug it was
   * added for. The mode is a switch the designer threw; this is whether the
   * editor is in a position to honour it. Collapsing the editor answers the
   * second one NO while leaving the first one YES, and before this existed the
   * hover outline stayed painted over the app — an accent frame around whatever
   * the pointer happened to be over when the chrome went down, with no editor on
   * screen to explain it and no gesture left that could clear it.
   *
   * Held as a flag rather than recomputed, because `enter` and `leave` are not
   * idempotent — `enter` would append a second outline and `leave` would
   * discard a composer that is already gone — so the transition has to be
   * detected, not the state.
   */
  let showing = false

  /**
   * The note the PANEL says its pointer is on, held as an id rather than as a
   * node.
   *
   * The pins are pooled, so the button carrying a note this frame may carry a
   * different one the next. Latching onto whichever element matched when the
   * event arrived is exactly how a highlight ends up on the wrong pin after a
   * scroll; deriving it in `paint` from the id means the class follows the
   * note, which is the only thing the panel named.
   */
  let activeNote: string | null = null
  /** Which notes have already had their pin arrive — see `MARKER_ARRIVING`. */
  const announced = new Set<string>()

  /**
   * The note whose pin we last told the panel about, so the mirror is only
   * dispatched on a real change.
   */
  let reportedHover: string | null = null

  const reportMarkerHover = (id: string | null): void => {
    if (reportedHover === id) return
    reportedHover = id
    window.dispatchEvent(new CustomEvent(MARKER_HOVER_EVENT, { detail: { id } }))
  }

  type GestureState =
    | { kind: "idle" }
    | { kind: "pressed"; pointerId: number; originX: number; originY: number; strokeAt: number; started: Gesture | null }
    | { kind: "drawing"; pointerId: number; originX: number; originY: number; strokeAt: number; stroke: Sample[] }
    | { kind: "suppressed-drag"; pointerId: number; started: Gesture | null }
    | { kind: "escaped-drag"; pointerId: number }

  let gesture: GestureState = { kind: "idle" }
  const setGesture = (next: GestureState): void => {
    const hadStroke = gesture.kind === "drawing"
    gesture = next
    setDrawing(next.kind === "drawing")
    if (hadStroke && next.kind !== "drawing") inkDirty = true
  }
  const activeStroke = (): Sample[] | null => (gesture.kind === "drawing" ? gesture.stroke : null)

  interface Draft {
    strokes: Sample[][]
    typed: string[]
    probes: Map<string, Element[]>
    startElement: Element | null
    anchor: Element
    rect: AnnotationRect
    target: AnnotationTarget | null
    move: (box: Box) => void
  }
  let draft: Draft | null = null
  /** The click a browser sends after a stroke's release: never the app's, whatever blocking says. */
  let swallowClick = false
  let swallowClickTimer: ReturnType<typeof setTimeout> | null = null
  const clearSwallowClick = (): void => {
    if (swallowClickTimer !== null) {
      clearTimeout(swallowClickTimer)
      swallowClickTimer = null
    }
    swallowClick = false
  }
  /** The saved drawing whose composer is open: its ink shows at full strength meanwhile. */
  let editing: string | null = null
  /** The ink needs writing this frame although no anchor moved: a sample landed, a stroke went. */
  let inkDirty = false
  busy = () => gesture.kind !== "idle" || composer !== null

  const annotating = (): boolean => context.getState().annotating

  /**
   * Whether a node may be the subject of a note, under the scope now active.
   *
   * One question asked in five places, because the alternative — `isChrome`
   * spelled out at each gesture — is what made "annotate the editor itself"
   * look like a five-way change rather than a one-way one. Every caller wants
   * the same answer and none of them wants to know how the scope is stored.
   *
   * `layer.contains` is the guard against infinite regress, and it is the part
   * that CANNOT be dropped. In app scope `isCanvasElement` already rejected
   * everything this module draws, because `el()` marks it `data-dezzi`;
   * in editor scope that rejection is precisely what is being turned off, so
   * the lane's own pins, composer and ink would become annotatable and
   * the first note filed would be a note about a note. Excluding this one
   * container is narrower, and it survives the flip.
   */
  const targetable = (node: EventTarget | null): node is Element => {
    if (!(node instanceof Element)) return false
    if (layer.contains(node) || composer?.contains(node)) return false
    return annotationSettings().scope === "editor" ? isChrome(node) : isCanvasElement(node)
  }

  /**
   * Normalize a hit element to its selectable target under the active scope.
   *
   * Geometry primitives inside an `<svg>` (`<path>`, `<circle>`, `<rect>`,
   * `<g>`) inherit `pointer-events: all` from `html.dezzi-inspecting svg` and
   * must resolve up to their innermost `<svg>` layer, matching `toSelectable()`
   * in `core/resolve.ts`. HTML descendants inside `<foreignObject>` are
   * `HTMLElement`s and stay directly selectable.
   */
  const toTarget = (node: Element): Element | null => {
    if (!targetable(node)) return null
    if (node instanceof SVGElement && !(node instanceof SVGSVGElement)) {
      for (let cur: Element | null = node.parentElement; cur; cur = cur.parentElement) {
        if (cur instanceof SVGSVGElement) return targetable(cur) ? cur : null
        if (cur instanceof HTMLElement) break
      }
    }
    return node
  }

  /**
   * Targetable elements under `(x, y)` in paint order, preferring elements whose
   * own layout box contains the pointer over stretched `::before`/`::after`
   * overlays whose box lies elsewhere, and normalizing SVG primitives to `<svg>`.
   */
  const targetsAt = (x: number, y: number): Element[] => {
    const direct: Element[] = []
    const fallback: Element[] = []
    const seenDirect = new Set<Element>()
    const seenFallback = new Set<Element>()
    for (const node of document.elementsFromPoint(x, y)) {
      const target = toTarget(node)
      if (!target) continue
      if (boxContainsPoint(node, x, y)) {
        if (!seenDirect.has(target)) {
          seenDirect.add(target)
          direct.push(target)
        }
      } else if (!seenFallback.has(target)) {
        seenFallback.add(target)
        fallback.push(target)
      }
    }
    return direct.length ? direct : fallback
  }

  /**
   * The topmost targetable element under a point.
   *
   * `elementsFromPoint` rather than `elementFromPoint` because our own pins,
   * the composer and the ink all sit over the page: the first hit is
   * regularly one of ours, and `targetable` walks past it to whatever is really
   * being pointed at — the app in app scope, the editor's chrome in editor
   * scope. Elements hit only through an expanded pseudo-element (`::after { inset: 0 }`)
   * are deferred behind elements whose own layout box actually contains `(x, y)`.
   */
  const elementAt = (x: number, y: number): Element | null => {
    let fallback: Element | null = null
    for (const node of document.elementsFromPoint(x, y)) {
      const target = toTarget(node)
      if (!target) continue
      if (boxContainsPoint(node, x, y)) return target
      if (!fallback) fallback = target
    }
    return fallback
  }

  const boxOf = (rect: DOMRect): Box => ({
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  })

  /**
   * Viewport to page, at the moment of the gesture.
   *
   * Converted here and never later: the composer stays open while the user
   * types, the page underneath still scrolls, and a conversion done at save
   * time would offset the note by however far they scrolled while thinking.
   */
  const toPageRect = (box: Box): AnnotationRect => ({
    x: box.left + window.scrollX,
    y: box.top + window.scrollY,
    width: box.width,
    height: box.height,
  })

  // ---------- blocking the app ----------

  /**
   * Swallow a page interaction while annotating.
   *
   * Capture on `window`, which is the first node in the propagation path, so
   * the app never sees the event at all. Bubble phase would be far too late:
   * by then the menu item the user was trying to annotate has already run its
   * own handler and closed the menu it lives in, and there is no state left to
   * annotate. That case is the whole reason `blockPageInteractions` defaults
   * on, and turning it off is for the other case — driving the app INTO the
   * state worth a note — where the click has to land.
   *
   * Cancelling the press has a second effect worth having: the default action
   * of a press is to collapse the current text selection, so preventing it is
   * what keeps a selection alive long enough for the gesture to read it.
   */
  const swallow = (event: Event): void => {
    if (isHostAction()) return
    // The click that ends a stroke lands on whatever the pointer let go over,
    // a link included, so it is never the app's, also with blocking off.
    if (swallowClick && event.type === "click" && !isChrome(event.target)) {
      swallowClick = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    // Never cancel `mouseup` finishing a text drag-selection started inside the
    // composer textarea even when the pointer drifted outside the card edge.
    if (selectingComposerText && event.type === "mouseup") return
    if (!annotating() || !editorOwnsInput()) return
    if (!targetable(event.target)) return
    // Editor scope always swallows. The whole gesture is aimed at the editor's
    // own controls, so letting the click through would switch the tab you were
    // trying to annotate, and leave a note about the tab you landed on.
    if (annotationSettings().scope === "app" && !annotationSettings().blockPageInteractions) return
    event.preventDefault()
    event.stopPropagation()
  }

  // ---------- the composer ----------

  /**
   * The edges the composer may not cross.
   *
   * NOT the viewport. The shell insets the app between its docked panels and
   * publishes where they end as `--de-left` / `--de-right`, so on a 1440px
   * screen with the inspector open the last usable pixel is 1180. Clamping
   * against `innerWidth` put the Save button underneath the inspector — seen
   * on the Angular host the first time a note was written on anything in the
   * right half of the page, with Cancel the only button still reachable.
   *
   * Read per placement rather than cached: a panel can be toggled while the
   * composer is open, and Hide editor moves both edges at once.
   *
   * `top` is the top ruler's foot (`--de-top`). The card itself may cover the
   * rulers, which stay under the composer; the avatar on its corner reads all
   * three edges, so it never hangs over a panel or a ruler.
   */
  const bounds = (): { left: number; right: number; top: number } => {
    const style = getComputedStyle(document.documentElement)
    const read = (name: string): number => {
      const value = Number.parseFloat(style.getPropertyValue(name))
      return Number.isFinite(value) ? value : 0
    }
    return { left: read("--de-left"), right: window.innerWidth - read("--de-right"), top: read("--de-top") }
  }

  /**
   * The chrome that floats over the canvas while a composer is open, which the
   * avatar on its corner keeps off: the toolbar, and an agent's options bar.
   * Both draw over the overlay layer the after-image plays on, so they would
   * cut it, and the avatar on the card would cover their buttons. Read per
   * placement, as `bounds` is: the toolbar can be dragged, re-centres when a
   * panel opens, and hides with the editor.
   *
   * Left out, because they cannot meet the avatar while a note is written:
   * toasts and tooltips draw over the composer, so they cover it, never the
   * reverse, and leave on their own; menus, the token popover and the app
   * chooser close on the press that opens a composer; the launcher shows only
   * while the editor is hidden. The panels and rulers are `bounds`.
   */
  const floatingChrome = (): ComposerBox[] => {
    const boxes: ComposerBox[] = []
    for (const node of document.querySelectorAll(".de-toolbar, .de-agent-options")) {
      const style = getComputedStyle(node)
      if (style.display === "none" || style.visibility === "hidden") continue
      const { left, top, right, bottom, width, height } = node.getBoundingClientRect()
      if (width && height) boxes.push({ left, top, right, bottom })
    }
    return boxes
  }

  /** The avatar's room: the card's edges, the lowest its foot goes as it grows, and the chrome to keep off. */
  const composerRoom = (): Omit<ComposerEdges, "pins"> => ({
    ...bounds(),
    bottom: window.innerHeight - EDGE,
    avoid: floatingChrome(),
  })

  /**
   * How many pins the last layout fanned out from each anchor point, keyed as
   * `layout` keys them. The composer's avatar reads it to know where the pins
   * on its target sit, and which slot a new note's pin takes.
   */
  let pinsAt = new Map<string, number>()

  /**
   * The discs on `element`, where `layout` puts them (`pinSlot`, with the
   * element's measured room): the pins already there, and with `adding` the
   * slot a new note on it takes, the next one. The avatar keeps off all of
   * them, so it covers no earlier note and its after-image does not land on
   * the pin its own save adds.
   */
  const pinDiscs = (element: Element | null | undefined, adding: boolean): ComposerBox[] => {
    if (!element?.isConnected) return []
    const rect = element.getBoundingClientRect()
    const count = (pinsAt.get(`${Math.round(rect.left)},${Math.round(rect.top)}`) ?? 0) + (adding ? 1 : 0)
    const edges = { ...bounds(), top: 0 }
    const room = roomOf(element, performance.now())
    const discs: ComposerBox[] = []
    for (let slot = 0; slot < count; slot++) {
      const { left, top } = pinSlot({ left: rect.left, top: rect.top, right: rect.right }, edges, slot, room)
      discs.push({ left, top, right: left + MARKER, bottom: top + MARKER })
    }
    return discs
  }

  /** A drawing's pin takes one of four spots just outside its ink's corners (`inkCorner`): all four. */
  const inkDiscs = (box: Box): ComposerBox[] =>
    [0, 1, 2, 3].map((corner) => {
      const left = corner % 2 ? box.left + box.width + INK_PAD + FAN_GAP : box.left - INK_PAD - MARKER - FAN_GAP
      const top = corner < 2 ? box.top - INK_PAD : box.top + box.height + INK_PAD - MARKER
      return { left, top, right: left + MARKER, bottom: top + MARKER }
    })

  /**
   * Anchored to what is being annotated, flipped above it when the popover
   * would run off the bottom. Measured after mount rather than estimated: the
   * stylesheet owns its size, and a Save button past the edge is a note that
   * cannot be saved.
   */
  const place = (node: HTMLElement, anchor: Box, arrive = true): (() => void) => {
    const box = node.getBoundingClientRect()
    const edges = bounds()
    const min = edges.left + EDGE
    const max = Math.max(min, edges.right - box.width - EDGE)
    const left = clamp(anchor.left, min, max)
    const below = anchor.top + anchor.height + GAP
    const fits = below + box.height + EDGE <= window.innerHeight
    const maxTop = Math.max(EDGE, window.innerHeight - EDGE - box.height)
    const top = clamp(fits ? below : anchor.top - GAP - box.height, EDGE, maxTop)
    /*
     * Measured now, written when the caller says. `openComposer` focuses the
     * field between the two: focus reads layout to scroll the caret into view,
     * and with the position already written that read was a second forced
     * layout of the page on the release that opens the card. The card sits in
     * a fixed, full-viewport layer, so focusing it a line before it moves can
     * scroll nothing, and its size does not depend on where it sits.
     */
    return () => {
      node.style.left = `${left}px`
      node.style.top = `${top}px`
      // Aim the entrance at the pin. A composer pushed above its anchor — which
      // is every note taken on the lower half of a page — used to grow out of
      // its top edge and drift downward, away from the thing it is attached to.
      if (arrive) arriveFrom(node, fits ? "below" : "above")
    }
  }

  /**
   * Hold an already-placed card inside the window after it has changed height.
   *
   * `place` runs once, on open, and the card it measured is not the card that
   * exists ten words later: the field grows with the note. Without this, a note
   * started near the foot of the page pushes its own Save button under the edge
   * of the window as it is typed — which is what the textarea's resize grip
   * used to do in one drag, and the reason the grip is gone.
   *
   * Only the top moves. The left edge was clamped against the docked panels,
   * and sliding it sideways mid-sentence would be the card wandering away from
   * the pin it names.
   */
  const settle = (node: HTMLElement): ComposerBox => {
    const box = node.getBoundingClientRect()
    const top = clamp(box.top, EDGE, Math.max(EDGE, window.innerHeight - EDGE - box.height))
    if (Math.abs(top - box.top) < 0.5) return { left: box.left, top: box.top, right: box.right, bottom: box.bottom }
    node.style.top = `${top}px`
    return { left: box.left, top, right: box.right, bottom: top + box.height }
  }

  /**
   * What a drawing's composer adds to the plain one. `keepEmpty`: an empty
   * Save stays open, since closing would throw the strokes away. `undo`: ⌘Z
   * in the field, answered by the caller when it takes a stroke back. `onClose`:
   * however the card goes, Save or Cancel.
   */
  interface ComposerOptions {
    /** The pin discs on what the note is about, which the avatar keeps off (`pinDiscs`, `inkDiscs`). */
    pins?: () => ComposerBox[]
    keepEmpty?: boolean
    undo?: (field: HTMLTextAreaElement) => boolean
    onClose?: () => void
  }

  /**
   * Opens the composer under `anchor`, and returns how to move it under a new
   * box: in place, keeping its text and focus, with no second arrival.
   */
  const openComposer = (
    anchor: Box,
    initial: string,
    commit: (comment: string) => void,
    options: ComposerOptions = {}
  ): ((box: Box) => void) => {
    // One at a time. A second gesture while the first is still being typed
    // discards the draft rather than stacking two popovers over each other.
    dismiss()

    const text = el("textarea", {
      class: "de-ann-composer-text",
      placeholder: "What should change?",
      "aria-label": "Note",
      rows: 3,
      spellcheck: "true",
      autocorrect: "on",
      autocapitalize: "sentences",
    })
    text.value = initial

    /**
     * Hold the field at its CSS default height (`min-height`, 3 lines) until
     * text exceeds it, grow smoothly up to `max-height`, and switch to a scroll
     * view past `max-height`.
     *
     * Forward typing checks `scrollHeight` in place (never collapsing height),
     * ignores non-overflowing frames (`scrollHeight <= clientHeight`) so
     * fractional browser zoom never drifts height by +1px per keystroke, and
     * short-circuits once scrolling at `max-height`. Deletions and replacements
     * while still overflowing `max-height` also short-circuit in place so long
     * notes never collapse or jump `scrollTop`. Below `max-height`, inline
     * `overflow-y: hidden` keeps a transient scrollbar from stealing width and
     * oscillating line wraps; past `max-height`, `overflow-y: auto` scrolls.
     */
    const PLAIN_INSERTS = new Set(["insertText", "insertLineBreak", "insertCompositionText"])
    let hasLayout = false
    let minH = 0
    let maxH = Number.POSITIVE_INFINITY
    let borderY = 0
    let lastHeight = 0
    let atCeiling = false
    let lastLength = initial.length
    let metricsRead = false

    const readBounds = (): CSSStyleDeclaration => {
      const cs = getComputedStyle(text)
      const parsedMin = Number.parseFloat(cs.minHeight)
      const parsedMax = Number.parseFloat(cs.maxHeight)
      minH = Number.isFinite(parsedMin) && parsedMin > 0 ? parsedMin : 0
      maxH = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : Number.POSITIVE_INFINITY
      return cs
    }

    const readMetrics = (): void => {
      if (metricsRead) return
      metricsRead = true
      const cs = readBounds()
      const oh = text.offsetHeight
      const ch = text.clientHeight
      const cssBorder = Math.round(
        (Number.parseFloat(cs.borderTopWidth) || 0) + (Number.parseFloat(cs.borderBottomWidth) || 0)
      )
      borderY = oh > ch ? (cssBorder > 0 ? Math.min(oh - ch, cssBorder) : oh - ch) : 0
    }

    const applyBox = (needed: number, overflowing: boolean): boolean => {
      const nextHeight = `${needed}px`
      const nextOverflow = overflowing ? "auto" : "hidden"
      const changed = needed !== lastHeight
      if (text.style.height !== nextHeight) text.style.height = nextHeight
      if (text.style.overflowY !== nextOverflow) text.style.overflowY = nextOverflow
      lastHeight = needed
      atCeiling = overflowing
      return changed
    }

    const grow = (event?: Event): boolean => {
      const nextLength = text.value.length
      const prevLength = lastLength
      lastLength = nextLength
      const inputType = event && "inputType" in event ? String((event as InputEvent).inputType || "") : ""
      // Selecting a long passage and typing one character still fires
      // `insertText`, so only strictly-growing inserts may skip the shrink check.
      const canOnlyGrow = Boolean(event) && nextLength > prevLength && (PLAIN_INSERTS.has(inputType) || !inputType)

      if (hasLayout) {
        readMetrics()
        if (canOnlyGrow && atCeiling) return false
        if (!canOnlyGrow && lastHeight > 0 && lastHeight <= minH && nextLength <= prevLength) return false
      }

      if (canOnlyGrow && hasLayout && lastHeight > 0) {
        const content = text.scrollHeight
        if (!content) return false
        const ch = text.clientHeight
        const oh = text.offsetHeight
        if (ch > 0 && content <= ch && oh <= lastHeight) return false
        const rawNeeded =
          ch > 0 && content > ch && oh <= lastHeight + 1
            ? Math.max(minH, lastHeight + (content - ch))
            : Math.max(minH, content + borderY)
        const overflowing = rawNeeded > maxH
        const needed = Math.min(maxH, rawNeeded)
        if (needed <= lastHeight && !overflowing) return false
        return applyBox(needed, overflowing)
      }

      if (!canOnlyGrow && hasLayout && lastHeight >= maxH) {
        const content = text.scrollHeight
        const ch = text.clientHeight
        if (content > 0 && ((ch > 0 && content > ch) || (ch === 0 && content + borderY > maxH))) {
          if (text.style.overflowY !== "auto") text.style.overflowY = "auto"
          atCeiling = true
          return false
        }
      }

      if (!metricsRead) readBounds()
      const savedScroll = text.scrollTop
      const probe = minH > 0 ? `${minH}px` : "auto"
      if (text.style.overflowY === "auto") text.style.overflowY = "hidden"
      if (text.style.height !== probe) text.style.height = probe
      const content = text.scrollHeight
      if (!content) {
        if (minH > 0) text.style.height = ""
        return false
      }
      hasLayout = true
      readMetrics()
      const ch = text.clientHeight
      const oh = text.offsetHeight
      const rawNeeded =
        minH > 0 && ch > 0 && content <= ch && oh <= minH ? minH : Math.max(minH, content + borderY)
      const overflowing = rawNeeded > maxH
      const needed = Math.min(maxH, rawNeeded)
      const changed = applyBox(needed, overflowing)
      if (savedScroll && text.scrollTop !== savedScroll) text.scrollTop = savedScroll
      return changed
    }

    let holdOpen: (() => void) | null = null
    let stopReseat = (): void => {}
    const releaseHold = (): void => {
      holdOpen?.()
      holdOpen = null
      if (releaseComposerHold === releaseHold) releaseComposerHold = null
    }

    /** Whether the card is closing on a saved note: the avatar answers it. */
    let saved = false
    const close = (): void => {
      endComposerTextDrag()
      releaseHold()
      stopReseat()
      stopHint()
      window.removeEventListener("keydown", onKey, true)
      // Gone now, faded on an inert copy (`playExit` in core/motion).
      const leaving = composer
      if (leaving) face.close(saved, () => playExit(leaving), layer)
      composer?.remove()
      composer = null
      dismiss = () => {}
      options.onClose?.()
    }

    const save = (): boolean => {
      const comment = text.value.trim()
      // A drawing needs words like any note, and an empty Save keeps its
      // strokes rather than throwing them away on a stray Enter.
      if (!comment && options.keepEmpty) return false
      // An empty note is the user changing their mind mid-gesture, which is the
      // same thing as cancelling — and a pin with nothing to say would be one
      // more marker on the page that an agent has to be told to ignore.
      if (comment) commit(comment)
      saved = Boolean(comment)
      close()
      return Boolean(comment)
    }
    // Enter and Save note alike: a saved note goes out at once while Send
    // all when a note is saved is on (`sendSavedNote` reads it, silent when
    // Send could not go).
    const saveAndMaybeSend = (): void => {
      if (save()) void sendSavedNote({ apiBase: context.apiBase, toast: (message, kind) => context.toast(message, kind) })
    }

    /**
     * Escape cancels wherever the focus happens to be.
     *
     * At capture on `window`, because the canvas keymap answers Escape too: it
     * stands down for a text field, but the moment focus is anywhere else the
     * first Escape would clear the selection instead of closing this.
     */
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      close()
    }

    text.addEventListener("keydown", (event) => {
      if (options.undo && !event.isComposing && historyAction(event) === "undo" && options.undo(text)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      // Enter saves and Shift+Enter is the newline, not the other way round:
      // almost every note is one line, and every comment box the designer has
      // ever used has already trained this pair.
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
      event.preventDefault()
      // ⌘↵ (Ctrl+Enter) saves, then sends the list with this note on it, as
      // Send to agent would. The keymap's own row says which chord it is, so
      // the composer and the shortcuts sheet cannot name two keys. With nobody
      // to send to, the note is saved and that is the whole press, plus one
      // toast per page saying how to send.
      const sendToo = matchShortcut(event)?.command === "notes.send"
      if (!sendToo) return saveAndMaybeSend()
      if (!save() && options.keepEmpty) return
      void requestSend({
        apiBase: context.apiBase,
        toast: (message, kind) => context.toast(message, kind),
        fromComposer: true,
      })
    })

    text.addEventListener("input", (event) => {
      const resized = grow(event)
      if (!card) return
      // When the browser laid out the field and its height did not change,
      // the card's geometry is unchanged — skip `settle` and `face.follow`.
      if (!resized && hasLayout) return
      const box = settle(card)
      face?.follow(box)
    })

    /*
     * One quiet line beside the buttons, and only while a send can go: the
     * same test the Changes tab's Send button and the ⌘↵ command read
     * (`canSend`), asked as "with this note added". Reflects the active send
     * mode (new chat vs same chat) and Send on save, and repaints while the
     * card is open when settings, agents or sends change underneath it.
     */
    const chord = shortcutText("notes.send")
    const hint = el("span", { class: "de-ann-composer-hint", id: COMPOSER_HINT_ID }, [])
    const saveButton = el("button", { class: "de-button de-button--primary", type: "button", onclick: saveAndMaybeSend }, [
      "Save note",
    ])
    // The line is visual; while it shows, the field names it and the chord
    // too, so a screen reader hears what a sighted person reads beside it.
    const keys = ariaKeys("notes.send")
    const paintHint = (): void => {
      const ready = canSend({ adding: true })
      const show = Boolean(chord) && ready
      if (hint.hidden === show) hint.hidden = !show
      if (ready) {
        const target = sendTarget()
        const mode = sendMode(target)
        const destination = target === "mcp" ? "your agent via MCP" : targetName(target)
        const chat = mode === "new" ? "in a new chat" : "in the same chat"
        const autoSend = annotationSettings().sendOnSave
        saveButton.textContent = autoSend ? "Save & send" : "Save note"
        if (autoSend) saveButton.title = `Save note and send all to ${destination} ${chat}`
        else saveButton.removeAttribute("title")
        if (show) {
          hint.textContent = autoSend ? (mode === "new" ? "↵ starts new chat" : "↵ sends to chat") : composerSendHint(chord, mode)
          hint.title = autoSend ? `Enter saves and sends all to ${destination} ${chat}` : `Save and send all to ${destination} ${chat}`
        }
      } else {
        saveButton.textContent = "Save note"
        saveButton.removeAttribute("title")
      }
      if (show) {
        text.setAttribute("aria-describedby", COMPOSER_HINT_ID)
        if (keys) text.setAttribute("aria-keyshortcuts", keys)
      } else {
        text.removeAttribute("aria-describedby")
        text.removeAttribute("aria-keyshortcuts")
      }
    }
    paintHint()
    const hintStops = [onSendChange(paintHint), onAgentRunChange(paintHint), onHostBridgeChange(paintHint), onSettingsChange(paintHint)]
    const stopHint = (): void => {
      for (const stop of hintStops.splice(0)) stop()
    }

    const card = el(
      "div",
      {
        class: "de-ann-composer",
        role: "dialog",
        "aria-label": "Leave a note",
        // The layer is inert so it cannot swallow the app's clicks; each
        // interactive surface opts back in for itself, the same shape the
        // resize handles in `canvas/selection` use.
        style: "pointer-events:auto",
      },
      [
        text,
        el("div", { class: "de-ann-composer-actions" }, [
          hint,
          el("button", { class: "de-button", type: "button", onclick: close }, ["Cancel"]),
          saveButton,
        ]),
      ]
    )

    // Keep clicks and releases inside the card from bubbling to app
    // outside-click handlers on `document` or `window` (which dismiss the
    // popover being annotated and return focus to its trigger).
    card.addEventListener("click", (event) => Event.prototype.stopPropagation.call(event))
    card.addEventListener("mouseup", (event) => Event.prototype.stopPropagation.call(event))

    composer = card
    // Before the field takes focus: the avatar hears it, and glances at it
    // once it is seated on the card, inside the edges the card is held in.
    const face: ComposerAvatar = mountComposerAvatar(card, text, () => ({ ...composerRoom(), pins: options.pins?.() ?? [] }))
    // Mounted via `mountChrome` rather than inside `layer` (`.de-overlay-layer`):
    // clears `.de-toolbar` and `.de-rail`, escapes `inert` an app modal puts on
    // `.de-root`, and still lands inside `.de-top-layer` when a native `<dialog>`
    // is open.
    mountChrome(card)
    if (card.inert) card.inert = false
    // Sized before it is placed, so a note being re-opened for editing is
    // measured at the height its text needs rather than at the empty one.
    grow()
    const position = place(card, anchor)
    withDezziListeners(() => {
      window.addEventListener("keydown", onKey, true)
    })
    dismiss = close
    // Inside the Mac app's cross-origin iframe, take frame focus before moving
    // the caret into the field so typing lands in the composer on the first key.
    if (window.parent !== window && !document.hasFocus()) window.focus()
    text.focus({ preventScroll: true })
    position()
    face.seat(anchor)
    /*
     * A window resize moves the toolbar (it is centred and pinned to the
     * foot), and a panel or the rulers move the canvas's edges: the seat is
     * chosen again, once per frame at most, after the toolbar has re-placed
     * itself on the same notice. Typing never gets here.
     */
    let reseatFrame = 0
    const reseat = (): void => {
      if (reseatFrame) return
      reseatFrame = requestAnimationFrame(() => {
        reseatFrame = 0
        if (composer === card) face.seat()
      })
    }
    window.addEventListener("resize", reseat)
    const stopInsets = onInsetsChange(reseat)
    stopReseat = () => {
      cancelAnimationFrame(reseatFrame)
      window.removeEventListener("resize", reseat)
      stopInsets()
    }

    // `pointerup` opens this card before the same gesture's `mouseup`/`click`
    // fires. With page clicks unblocked, clicking a `<label>` or button can
    // steal focus back on that trailing `click`; reclaim it once, and stand
    // down as soon as the user presses a key or starts another pointer gesture.
    const reclaimFocus = (): void => {
      if (composer !== card || card.contains(document.activeElement)) return
      if (window.parent !== window && !document.hasFocus()) window.focus()
      text.focus({ preventScroll: true })
    }
    const onTrailingClick = (): void => {
      queueMicrotask(reclaimFocus)
      releaseHold()
    }
    const holdTimer = after(120, releaseHold)
    const stopHold = withDezziListeners(() => [
      listen(window, "click", onTrailingClick, true),
      listen(window, "pointerdown", releaseHold, true),
      listen(window, "keydown", releaseHold, true),
    ])
    holdOpen = () => {
      clearTimeout(holdTimer)
      for (const stop of stopHold) stop()
    }
    releaseComposerHold = releaseHold
    return (box: Box) => {
      if (composer !== card) return
      place(card, box, false)()
      face.seat(box)
      if (!card.contains(document.activeElement)) text.focus({ preventScroll: true })
    }
  }

  /**
   * Turn a finished gesture into a note.
   *
   * The target is described HERE rather than when the user presses Save. The
   * page under this editor is a dev server that hot-reloads, and a reload while
   * the composer is open would otherwise have us write down whatever replaced
   * the element instead of the one they pointed at.
   */
  const capture = (gesture: Gesture): void => {
    const target = gesture.element ? describeElement(gesture.element) : null
    const rect = toPageRect(gesture.box)
    const pageKey = notesPageKey()
    // `pinNote`, not the store's `addAnnotation`: pinning is a step on the one
    // undo timeline, so Cmd+Z after a note takes the note back rather than the
    // padding change made before it.
    openComposer(
      gesture.box,
      "",
      (comment) => {
        pinNote(
          {
            kind: gesture.kind,
            comment,
            url: window.location.href,
            rect,
            target,
            selectedText: gesture.selectedText,
            element: gesture.element,
          },
          pageKey
        )
      },
      { pins: () => pinDiscs(gesture.element, true) }
    )
  }

  /**
   * A stored box dragged back inside the editable band, keeping its size.
   *
   * Only the fallback path needs this. A pin can only be clicked where it is
   * painted, and `markerPoint` hides the ones that are off screen — but the
   * Notes panel can ask to edit a note that is a screen and a half further
   * down, and the stored rect converted at the current scroll then anchors the
   * composer somewhere nobody can see or type into.
   */
  const intoView = (box: Box): Box => {
    const edges = bounds()
    const min = edges.left + EDGE
    return {
      ...box,
      left: clamp(box.left, min, Math.max(min, edges.right - EDGE)),
      top: clamp(box.top, EDGE, Math.max(EDGE, window.innerHeight - EDGE)),
    }
  }

  /**
   * The box a note's composer anchors to: its live element (or drawing ink), or
   * its stored page rect clamped inside the canvas when no live node exists.
   */
  const anchorForNote = (note: AnnotationRecord): Box => {
    const live = note.element?.isConnected ? note.element : null
    if (live) {
      const rect = live.getBoundingClientRect()
      return drawingBox(note, rect) ?? boxOf(rect)
    }
    return intoView({
      left: note.rect.x - window.scrollX,
      top: note.rect.y - window.scrollY,
      width: note.rect.width,
      height: note.rect.height,
    })
  }

  /**
   * Bring a live element into the unobstructed canvas. A container taller than
   * most of the viewport aligns to its top edge so its top-left pin lands in
   * view rather than scrolling above the screen.
   */
  const scrollElementIntoView = (element: Element): void => {
    const rect = element.getBoundingClientRect()
    const block: ScrollLogicalPosition = rect.height > window.innerHeight * 0.75 ? "start" : "center"
    element.scrollIntoView?.({ block, inline: "nearest", behavior: smoothScroll() })
  }

  /** Center a page-coordinate box inside the canvas when no live element can scroll itself. */
  const scrollWindowToPageRect = (rect: AnnotationRect): void => {
    const edges = bounds()
    const canvasW = Math.max(1, edges.right - edges.left)
    const canvasH = Math.max(1, window.innerHeight - edges.top)
    const top = Math.max(0, rect.y + rect.height / 2 - edges.top - canvasH / 2)
    const inX = rect.x - window.scrollX >= edges.left && rect.x + rect.width - window.scrollX <= edges.right
    const left = inX ? window.scrollX : Math.max(0, rect.x + rect.width / 2 - edges.left - canvasW / 2)
    window.scrollTo?.({ top, left, behavior: smoothScroll() })
  }

  /**
   * Scroll a drawing's ink into view. A drawing anchored to `<body>` or a tall
   * section cannot rely on `anchor.scrollIntoView`, which centers the section
   * rather than the strokes inside it.
   */
  const scrollToDrawing = (live: Element, ink: Box): void => {
    const liveRect = live.getBoundingClientRect()
    if (live !== document.body && live !== document.documentElement && liveRect.height <= window.innerHeight * 0.8) {
      scrollElementIntoView(live)
      return
    }
    const behavior = smoothScroll()
    for (let anc = live.parentElement; anc && anc !== document.body && anc !== document.documentElement; anc = anc.parentElement) {
      const cs = getComputedStyle(anc)
      const canY = /(auto|scroll|overlay)/.test(cs.overflowY) && anc.scrollHeight > anc.clientHeight + 1
      const canX = /(auto|scroll|overlay)/.test(cs.overflowX) && anc.scrollWidth > anc.clientWidth + 1
      if (!canY && !canX) continue
      const ar = anc.getBoundingClientRect()
      const nextTop = canY ? Math.max(0, anc.scrollTop + (ink.top + ink.height / 2) - (ar.top + ar.height / 2)) : anc.scrollTop
      const inX = ink.left >= ar.left && ink.left + ink.width <= ar.right
      const nextLeft = canX && !inX ? Math.max(0, anc.scrollLeft + (ink.left + ink.width / 2) - (ar.left + ar.width / 2)) : anc.scrollLeft
      anc.scrollTo?.({ top: nextTop, left: nextLeft, behavior })
    }
    scrollWindowToPageRect({
      x: ink.left + window.scrollX,
      y: ink.top + window.scrollY,
      width: ink.width,
      height: ink.height,
    })
  }

  const scrollToNote = (note: AnnotationRecord): void => {
    const live = note.element?.isConnected ? note.element : null
    if (live) {
      const ink = drawingBox(note, live.getBoundingClientRect())
      if (ink) scrollToDrawing(live, ink)
      else scrollElementIntoView(live)
      return
    }
    scrollWindowToPageRect(note.rect)
  }

  /**
   * Keep a just-reopened composer locked to its note while a smooth scroll
   * carries the target into view. Stops once scrolling settles, after a hard
   * ceiling, on manual wheel/touch input, or when the composer closes.
   */
  const followAutoScroll = (sync: () => void): (() => void) => {
    let done = false
    let frame = 0
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let maxTimer: ReturnType<typeof setTimeout> | null = null
    const cancelFrame = (): void => {
      if (!frame) return
      cancelAnimationFrame(frame)
      frame = 0
    }
    const clearTimers = (): void => {
      if (idleTimer !== null) clearTimeout(idleTimer)
      if (maxTimer !== null) clearTimeout(maxTimer)
      idleTimer = null
      maxTimer = null
    }
    const stop = (): void => {
      if (done) return
      done = true
      cancelFrame()
      clearTimers()
      window.removeEventListener("scroll", onScroll, true)
      window.removeEventListener("scrollend", onScrollEnd, true)
      window.removeEventListener("wheel", stop, true)
      window.removeEventListener("touchstart", stop, true)
    }
    const run = (): void => {
      if (done) return
      frame = 0
      sync()
    }
    const scheduleSync = (): void => {
      if (done || frame) return
      frame = requestAnimationFrame(run)
    }
    const armIdle = (ms: number): void => {
      if (idleTimer !== null) clearTimeout(idleTimer)
      idleTimer = after(ms, () => {
        if (done) return
        sync()
        stop()
      })
    }
    const onScroll = (): void => {
      if (done) return
      scheduleSync()
      armIdle(180)
    }
    const onScrollEnd = (): void => {
      if (done) return
      cancelFrame()
      sync()
      // Nested scroll containers can fire `scrollend` before the outer scroller
      // finishes; keep a brief quiet window so any continuing scroll stays synced.
      armIdle(120)
    }
    withDezziListeners(() => {
      window.addEventListener("scroll", onScroll, { capture: true, passive: true })
      window.addEventListener("scrollend", onScrollEnd, { capture: true, passive: true })
      window.addEventListener("wheel", stop, { capture: true, passive: true })
      window.addEventListener("touchstart", stop, { capture: true, passive: true })
    })
    scheduleSync()
    armIdle(220)
    maxTimer = after(1200, () => {
      if (done) return
      sync()
      stop()
    })
    return stop
  }

  /**
   * Re-opening a note edits it rather than starting another one.
   *
   * The live element wins when there still is one; a reload dropped every
   * node, so the stored page rect is all a rehydrated note has left, and it is
   * still enough to put the composer beside the place the note is about.
   */
  const reopen = (note: AnnotationRecord, scroll = false): void => {
    if (!note.element?.isConnected) reattach(note)
    if (scroll) scrollToNote(note)
    const anchor = anchorForNote(note)
    // Closed first, so the composer it replaces cannot clear the mark set here.
    dismiss()
    const drawing = note.kind === "drawing"
    if (drawing) {
      editing = note.id
      inkDirty = true
      wake()
    }
    const pageKey = notesPageKey()
    let stopFollow = (): void => {}
    const move = openComposer(anchor, note.comment, (comment) => rewriteNote(note.id, comment, pageKey), {
      pins: () => (drawing ? inkDiscs(anchorForNote(note)) : pinDiscs(note.element, false)),
      onClose: () => {
        stopFollow()
        if (drawing && editing === note.id) {
          editing = null
          inkDirty = true
          wake()
        }
      },
    })
    if (scroll) {
      stopFollow = followAutoScroll(() => {
        paintNow()
        move(anchorForNote(note))
      })
    }
  }

  // ---------- drawings ----------

  /** Where each drawing's points reach, as fractions of its anchor; per strokes array, which Save fixes. */
  const reach = new WeakMap<SketchPoint[][], AnnotationRect>()
  const reachOf = (strokes: SketchPoint[][]): AnnotationRect => {
    let known = reach.get(strokes)
    if (!known) {
      known = sketchBounds(strokes)
      reach.set(strokes, known)
    }
    return known
  }

  /** A saved drawing's box in the viewport, mapped through its anchor's box now; `null` for any other note. */
  const drawingBox = (note: AnnotationRecord, anchor: { left: number; top: number; width: number; height: number }): Box | null => {
    if (note.kind !== "drawing" || !note.strokes?.length) return null
    const r = reachOf(note.strokes)
    return {
      left: anchor.left + r.x * anchor.width,
      top: anchor.top + r.y * anchor.height,
      width: r.width * anchor.width,
      height: r.height * anchor.height,
    }
  }

  /** The draft's strokes as one box in the viewport: the composer goes under it. */
  const draftBox = (strokes: Sample[][]): Box => {
    const box = strokesBox(strokes)
    return { left: box.x - window.scrollX, top: box.y - window.scrollY, width: box.width, height: box.height }
  }

  /** `data-de-drawing` on `<html>`, written on change: no text selection and no touch pan while a stroke is drawn. */
  const setDrawing = (on: boolean): void => {
    const root = document.documentElement
    if (root.hasAttribute("data-de-drawing") !== on) root.toggleAttribute("data-de-drawing", on)
  }

  /** The stroke in hand is dropped, say by a cancelled pointer or the mode going. */
  const dropStroke = (): void => {
    if (gesture.kind === "drawing") setGesture({ kind: "idle" })
    else setDrawing(false)
  }

  const MAX_CACHE_PROBES = 12
  const PROBE_MIN_GAP = 16

  const cacheProbes = (drawn: Sample[], cache: Map<string, Element[]>): void => {
    let probesUsed = 0
    const add = (x: number, y: number): void => {
      if (probesUsed >= MAX_CACHE_PROBES) return
      const key = `${Math.round(x)},${Math.round(y)}`
      if (cache.has(key)) return
      probesUsed += 1
      const els = targetsAt(x - window.scrollX, y - window.scrollY)
      if (els.length) cache.set(key, els)
    }
    // Probe endpoints first (arrow tail/head), then spatially decimated stroke
    // samples (>=16px apart), then bounding-box samples, capped at 12 probes
    // so releasing a long stroke never triggers ~100 synchronous hit-tests.
    if (drawn.length > 0) {
      add(drawn[0][0], drawn[0][1])
      if (drawn.length > 1) add(drawn[drawn.length - 1][0], drawn[drawn.length - 1][1])
      let lastX = drawn[0][0]
      let lastY = drawn[0][1]
      const strokeLimit = Math.min(MAX_CACHE_PROBES, 6)
      for (let i = 1; i < drawn.length - 1 && probesUsed < strokeLimit; i += 1) {
        const [x, y] = drawn[i]
        if (Math.hypot(x - lastX, y - lastY) < PROBE_MIN_GAP) continue
        lastX = x
        lastY = y
        add(x, y)
      }
    }
    const b = strokesBox([drawn])
    for (const f of [0.25, 0.5, 0.75]) {
      const px = b.x + b.width * f
      add(px, b.y + b.height / 2)
      add(px, b.y + b.height)
    }
  }

  const cachedUnder = (cache: Map<string, Element[]>) => (x: number, y: number): Element[] => {
    const vx = x - window.scrollX
    const vy = y - window.scrollY
    if (vx >= 0 && vy >= 0 && vx <= window.innerWidth && vy <= window.innerHeight) {
      const live = targetsAt(vx, vy)
      if (live.length) return live
    }
    return (cache.get(`${Math.round(x)},${Math.round(y)}`) ?? []).filter((n) => n.isConnected && targetable(n))
  }

  const reanchor = (current: {
    strokes: Sample[][]
    startElement?: Element | null
    anchor?: Element
    target?: AnnotationTarget | null
  }): { startElement: Element | null; anchor: Element; rect: AnnotationRect; target: AnnotationTarget | null } => {
    const [x, y] = current.strokes[0][0]
    const start = elementAt(x - window.scrollX, y - window.scrollY) ?? (current.startElement?.isConnected ? current.startElement : null)
    const anchor = anchorFor(start, strokesBox(current.strokes))
    return {
      startElement: start,
      anchor,
      rect: pageRect(anchor),
      target: anchor === current.anchor ? (current.target ?? null) : describeElement(anchor),
    }
  }

  const undoStroke = (field: HTMLTextAreaElement): boolean => {
    if (!draft) return false
    const typed = draft.typed[draft.typed.length - 1]
    if (field.value !== "" && field.value !== typed) return false
    draft.strokes.pop()
    draft.typed.pop()
    inkDirty = true
    wake()
    if (!draft.strokes.length) {
      dismiss()
      return true
    }
    Object.assign(draft, reanchor(draft))
    draft.move(draftBox(draft.strokes))
    return true
  }

  const finishStroke = (drawn: Sample[], startX: number, startY: number): void => {
    inkDirty = true
    wake()
    if (!draft && strokeLength(drawn) < SLIP) {
      const element = elementAt(startX, startY)
      if (element) capture({ kind: "element", box: boxOf(element.getBoundingClientRect()), element, selectedText: null })
      return
    }
    if (draft) {
      cacheProbes(drawn, draft.probes)
      draft.strokes.push(drawn)
      draft.typed.push(composer?.querySelector<HTMLTextAreaElement>(".de-ann-composer-text")?.value ?? "")
      Object.assign(draft, reanchor(draft))
      draft.move(draftBox(draft.strokes))
      return
    }
    const strokes = [drawn]
    const pageKey = notesPageKey()
    const probes = new Map<string, Element[]>()
    cacheProbes(drawn, probes)
    const made: Draft = { strokes, typed: [""], probes, ...reanchor({ strokes }), move: () => {} }
    made.move = openComposer(
      draftBox(strokes),
      "",
      (comment) => {
        pinNote(
          {
            kind: "drawing",
            comment,
            url: window.location.href,
            rect: strokesBox(made.strokes),
            target: made.target,
            selectedText: null,
            element: made.anchor,
            strokes: packStrokes(made.strokes, made.rect),
            sketch: describeStrokes(made.strokes, made.anchor, cachedUnder(made.probes), elementName, cssPath),
          },
          pageKey
        )
      },
      {
        pins: () => inkDiscs(draftBox(made.strokes)),
        keepEmpty: true,
        undo: undoStroke,
        onClose: () => {
          if (draft === made) draft = null
          inkDirty = true
          wake()
        },
      }
    )
    draft = made
  }

  // ---------- the marker layer ----------

  /*
   * The outbox as the pins need it, rebuilt only when notes or edits change.
   *
   * `paint` runs every frame while any pin is on a live element, which is from
   * the first style change of a session onward. Rebuilding the merged, sorted
   * list, its numbering and a linear `editElement` lookup per edit on each of
   * those frames was O(edits²) per frame, forever. Both stores announce every
   * change, and the element an edit was made on never changes afterwards.
   */
  let outbox: {
    items: OutboxItem[]
    numbers: Map<string, number>
    elements: Map<string, Element | null>
    ids: Set<string>
  } | null = null
  const cached = () => {
    if (!outbox) {
      const items = outboxItems()
      const elements = new Map<string, Element | null>()
      for (const item of items) if (item.type === "edit") elements.set(item.edit.id, editShownOn(item.edit.id))
      outbox = {
        items,
        numbers: outboxNumbers(items),
        elements,
        ids: new Set(items.map((item) => (item.type === "note" ? item.note.id : item.edit.id))),
      }
    }
    return outbox
  }
  const liveEditElement = (id: string): Element | null => {
    const element = cached().elements.get(id)
    if (element?.isConnected) return element
    // An edit restored after a reload finds its element again by selector
    // (`editShownOn`, throttled there), and the framework may render it late.
    const found = editShownOn(id)
    if (found) cached().elements.set(id, found)
    return found
  }

  /*
   * When each unattached note last tried its selector. A miss is retried at
   * most this often — or at once when the notes or the route change — rather
   * than on every frame of every scroll.
   */
  const REATTACH_MS = 500
  const attempted = new Map<string, number>()

  const markerAt = (index: number): HTMLButtonElement => {
    const pooled = markers[index]
    if (pooled) return pooled
    const marker = el("button", {
      class: "de-ann-marker",
      type: "button",
      style: "pointer-events:auto",
    })
    marker.addEventListener("click", (event) => {
      // The pin belongs to the editor, not to the page beneath it, and while
      // annotating the next press would otherwise pin a second note on top.
      event.preventDefault()
      event.stopPropagation()
      const id = marker.dataset.item
      if (!id) return
      /*
       * An edit's pin SELECTS what was edited instead of opening a composer.
       * There are no words on an edit to rewrite: what the designer wants from
       * that pin is the element back under the inspector, where the change can
       * be looked at or changed again.
       */
      if (marker.dataset.kind === "edit") {
        dismiss()
        const element = editElement(id) ?? editShownOn(id)
        if (element?.isConnected) context.select(element)
        return
      }
      const note = annotations().find((entry) => entry.id === id)
      if (note) reopen(note)
    })
    /**
     * The mirror of the panel's own hover, and the id is captured on the way
     * IN rather than re-read on the way out.
     *
     * `dataset.item` is repainted under the pointer whenever the set of items
     * changes, so a leave handler that read it again could clear the highlight
     * for a note the pointer never touched — or, worse, decline to clear the
     * one it did. The guard is what makes pins that overlap safe: the second
     * pin has already claimed the mirror by the time the first one leaves.
     */
    let entered: string | null = null
    marker.addEventListener("pointerenter", () => {
      entered = marker.dataset.item ?? null
      reportMarkerHover(entered)
    })
    marker.addEventListener("pointerleave", () => {
      if (reportedHover === entered) reportMarkerHover(null)
      entered = null
    })
    markers.push(marker)
    layer.append(marker)
    return marker
  }

  /**
   * Put a rehydrated note back on the element it was written about.
   *
   * A reload drops every `element`, and until this existed the marker fell
   * straight through to its stored page rect for the rest of the session. That
   * is only equivalent to the live node while the PAGE is what scrolls, and in
   * an app that scrolls an inner container — which is most of them — the window
   * never scrolls at all. `window.scrollY` stays 0, the rect never changes, and
   * the pin freezes at the coordinate it was dropped on while the content
   * moves out from under it: the first note ends up somewhere its element no
   * longer is, or off the top of the viewport where `markerPoint` hides it, and
   * it reads as a marker that has gone missing.
   *
   * The selector is the same one `cssPath` built for the agent brief, and it
   * was already written to disambiguate siblings. Re-resolving costs one query
   * per note; a hit is cached back onto the record, and a miss waits
   * `REATTACH_MS` before the next try (see `attempted`). It is deliberately
   * NOT persisted: the element is live state, and the whole point is that it
   * is re-derived after a reload.
   */
  const reattach = (note: AnnotationRecord): Element | null => {
    const target = note.target
    if (!target?.selector) return null
    // A drawing too wide for any element is anchored to the page itself, which
    // no selector search will hand back: the editor never annotates <body>.
    if (note.kind === "drawing" && target.tagName === "body") {
      lastMatches.set(note.id, 1)
      note.element = document.body
      firstMiss.delete(note.id)
      setNoteMissing(note.id, null)
      return note.element
    }
    const { element: found, matches } = findNoteElement(target.selector, target.text, targetable)
    lastMatches.set(note.id, matches)
    note.element = found
    if (found) {
      firstMiss.delete(note.id)
      setNoteMissing(note.id, null)
    }
    return note.element
  }
  /** How many nodes showed each note's text at its last try (see `findNoteElement`). */
  const lastMatches = new Map<string, number>()

  /*
   * WHEN A MISS MEANS THE ELEMENT IS GONE. A reload drops every node and the
   * framework renders the page over the next moments, and data can arrive
   * seconds after the route, so a miss says nothing while the page is still
   * being built. The verdict waits for the page, not a timer: the document has
   * loaded, `SETTLE_MS` have passed since the load or the route change, and
   * the page's own nodes have held still for `QUIET_MS` (editor chrome does
   * not count). Then a note must miss twice, `CONFIRM_MS` apart, before it is
   * marked (`setNoteMissing`): its pin stays at the stored rect in the muted
   * look and its row says so. A miss while the page is moving changes no mark,
   * so a note already marked keeps its mark across a route change until a try
   * finds the element, rather than flickering off and on. A stored region is a box on
   * the page by design and is never missing.
   *
   * It runs on its own clock (`judgeNotes`), not in the pin layout: with pins
   * hidden, the audit layer in charge or the editor standing down, the row and
   * the brief still answer "is this element here?" the way the page does.
   *
   * The clock and the page watch run only while a note waits to be found (no
   * live element, or marked): a document-wide observer fires on every node an
   * app writes, and an editor whose notes all sit on their elements has no
   * question to ask. The route poll's cheap look at each note's element
   * (`armJudge`) starts them again when an element leaves the page.
   */
  const SETTLE_MS = 2000
  const QUIET_MS = 1000
  const CONFIRM_MS = 1000
  const JUDGE_MS = 250
  let routeAt = performance.now()
  let pageMovedAt = performance.now()
  const firstMiss = new Map<string, number>()
  const findable = (note: AnnotationRecord): boolean => note.kind !== "region" && Boolean(note.target?.selector)
  const pageObserver =
    typeof MutationObserver === "function"
      ? new MutationObserver((records) => {
          for (const record of records) {
            const node = record.target instanceof Element ? record.target : record.target.parentElement
            if (node && !node.closest("[data-dezzi]")) {
              pageMovedAt = performance.now()
              return
            }
          }
        })
      : null
  // Structure only: a ticking clock rewrites a text node every second, and
  // that is not the page still being built.
  const waitsToBeFound = (note: AnnotationRecord): boolean => findable(note) && !note.element?.isConnected
  let judgeTimer: ReturnType<typeof setInterval> | null = null
  const armJudge = (): void => {
    if (judgeTimer || !annotations().some(waitsToBeFound)) return
    // Unwatched until now, so the page may have moved a moment ago: an element
    // leaving the page is itself a move. The verdict waits QUIET_MS from here.
    pageMovedAt = performance.now()
    firstMiss.clear()
    pageObserver?.observe(document.documentElement, { childList: true, subtree: true })
    judgeTimer = unref(setInterval(judgeNotes, JUDGE_MS))
  }
  const disarmJudge = (): void => {
    if (!judgeTimer) return
    clearInterval(judgeTimer)
    judgeTimer = null
    pageObserver?.disconnect()
  }
  const judgeNotes = (): void => {
    const now = performance.now()
    const settled =
      document.readyState === "complete" && now - routeAt >= SETTLE_MS && now - pageMovedAt >= QUIET_MS
    for (const note of annotations()) {
      if (!findable(note)) {
        setNoteMissing(note.id, null)
        continue
      }
      // The pin layout's throttle too (`attempted`): one query per note per
      // `REATTACH_MS`, whichever of the two asks first.
      let live = note.element?.isConnected ? note.element : null
      if (!live && now - (attempted.get(note.id) ?? -Infinity) >= REATTACH_MS) {
        attempted.set(note.id, now)
        live = reattach(note)
      }
      if (live) {
        firstMiss.delete(note.id)
        setNoteMissing(note.id, null)
        continue
      }
      if (!settled) {
        firstMiss.delete(note.id)
        continue
      }
      const first = firstMiss.get(note.id)
      if (first === undefined) firstMiss.set(note.id, now)
      else if (now - first >= CONFIRM_MS) setNoteMissing(note.id, lastMatches.get(note.id) ?? 0)
    }
    if (!annotations().some(waitsToBeFound)) disarmJudge()
  }
  armJudge()

  /**
   * Where a note's pin goes this frame, before it is fanned out or culled.
   *
   * The live element wins over the stored rect whenever there still is one:
   * that is the whole reason the record holds a node it never persists — a
   * sticky header or an accordion opening above the element moves it without
   * moving the page, and the stored page rect cannot know. Off-screen pins are
   * hidden (`inView`) rather than parked past the edge, because a button
   * positioned out of view is still in the tab order and Tab would walk pins
   * nobody can see.
   */
  /*
   * A DRAWING'S PIN CORNER. A pin sits beside what it marks, never on it, and
   * a drawing's top-left corner is often a word of the page: an arrowhead's
   * corner put the pin on "Upgrade" in the subtitle under it. So the pin tries
   * the four corners of the ink's box, each just outside it, in this order:
   * top left, top right, bottom left, bottom right, and takes the first whose
   * disc covers no text an element shows itself and no other drawing's ink;
   * with none free, the top left. Decided once, the first time the drawing is
   * laid out in view (after its Save, or after a reload), and again only when
   * its anchor's size changes: a hit test per frame would cost a layout read
   * per drawing on every frame of a scroll.
   */
  const corners = new Map<string, { width: number; height: number; spot: number }>()
  const DISC_PROBES: ReadonlyArray<readonly [number, number]> = [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.15], [0.5, 0.85]]
  const meets = (a: Box, b: Box): boolean =>
    a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height
  const inkCorner = (note: AnnotationRecord, box: Box, anchor: DOMRect, edges: { left: number; right: number; top: number }): Point => {
    const step = MARKER + FAN_GAP
    const spots = [0, 1, 2, 3].map(
      (corner): Box => ({
        left: corner % 2 ? box.left + box.width + INK_PAD + FAN_GAP : box.left - INK_PAD - step,
        top: corner < 2 ? box.top - INK_PAD : box.top + box.height + INK_PAD - MARKER,
        width: MARKER,
        height: MARKER,
      })
    )
    const known = corners.get(note.id)
    let spot = known && known.width === anchor.width && known.height === anchor.height ? known.spot : -1
    if (spot < 0) {
      const others = annotations().flatMap((other): Box[] => {
        const live = other.id !== note.id && other.element?.isConnected ? other.element : null
        const ink = live ? drawingBox(other, boxOf(live.getBoundingClientRect())) : null
        return ink ? [ink] : []
      })
      const free = (disc: Box): boolean | null => {
        if (disc.left < edges.left || disc.left + MARKER > edges.right || disc.top < edges.top) return false
        if (others.some((ink) => meets(ink, disc))) return false
        // `elementsFromPoint` sees nothing past the window: a spot out of it is not known yet.
        if (disc.left < 0 || disc.top < 0 || disc.left + MARKER > window.innerWidth || disc.top + MARKER > window.innerHeight) return null
        const seen = new Set<Element>()
        for (const [fx, fy] of DISC_PROBES) {
          for (const node of document.elementsFromPoint(disc.left + MARKER * fx, disc.top + MARKER * fy)) {
            if (seen.has(node) || !targetable(node)) continue
            seen.add(node)
            const lines = textLines(node)
            if (lines.some((line) => meets({ left: line.x - window.scrollX, top: line.y - window.scrollY, width: line.width, height: line.height }, disc))) return false
          }
        }
        return true
      }
      for (let i = 0; i < spots.length; i++) {
        const verdict = free(spots[i])
        if (verdict === null) break
        if (verdict) {
          spot = i
          break
        }
        if (i === spots.length - 1) spot = 0
      }
      if (spot >= 0) corners.set(note.id, { width: anchor.width, height: anchor.height, spot })
    }
    // Where `pinSlot` puts its first pin for an open box: one step left, on the same top.
    const chosen = spots[Math.max(0, spot)]
    return { left: chosen.left + step, top: chosen.top }
  }

  const noteAnchor = (note: AnnotationRecord, now: number, edges: { left: number; right: number; top: number }): Anchor & { ink?: Box } => {
    let live = note.element?.isConnected ? note.element : null
    if (!live && now - (attempted.get(note.id) ?? -Infinity) >= REATTACH_MS) {
      attempted.set(note.id, now)
      live = reattach(note)
    }
    const rect =
      live && live.isConnected
        ? live.getBoundingClientRect()
        : { left: note.rect.x - window.scrollX, top: note.rect.y - window.scrollY }
    if (live && live.isConnected && "right" in rect) {
      // A drawing's pin sits just outside a corner of its ink (`inkCorner`),
      // measured as an open box: on the anchor's corner it would land on a
      // section's heading, and on the ink it would hide the mark.
      const box = drawingBox(note, rect)
      if (box) return { ...inkCorner(note, box, rect, edges), ink: boxOf(rect) }
      return { left: rect.left, top: rect.top, right: rect.right, element: live }
    }
    return { left: rect.left, top: rect.top }
  }

  /**
   * Where an edit's pin goes, or `null` when it has nowhere to go.
   *
   * Only ever the live element. An edit keeps no page rect of its own, and
   * the node it was made on is the only honest place to say "this changed":
   * once the app has re-rendered it away the row stays in the Changes tab, but
   * a pin at a remembered coordinate would claim a change on whatever now sits
   * there.
   */
  const editAnchor = (edit: EditRecord): Anchor | null => {
    const live = liveEditElement(edit.id)
    if (!live) return null
    const rect = live.getBoundingClientRect()
    return { left: rect.left, top: rect.top, right: rect.right, element: live }
  }

  /**
   * The room each pinned element leaves, kept between frames: a scroll moves
   * an element and its neighbours together, so the walk re-runs only when
   * the element's size changes or the reading is older than `ROOM_MS`.
   */
  const rooms = new WeakMap<Element, { width: number; height: number; at: number; room: PinRoom }>()
  const roomOf = (element: Element, now: number): PinRoom => {
    const rect = element.getBoundingClientRect()
    const known = rooms.get(element)
    if (known && known.width === rect.width && known.height === rect.height && now - known.at < ROOM_MS) return known.room
    const room = pinRoom(element, rect)
    rooms.set(element, { width: rect.width, height: rect.height, at: now, room })
    return room
  }

  /** A drawing's ink this frame: its strokes and its anchor's box in the viewport. */
  interface Ink {
    id: string
    strokes: SketchPoint[][]
    rect: Box
  }

  const overlapsView = (box: Box): boolean =>
    box.left + box.width >= -BLEED &&
    box.top + box.height >= -BLEED &&
    box.left <= window.innerWidth + BLEED &&
    box.top <= window.innerHeight + BLEED

  const inView = (point: Point): boolean =>
    point.left >= -BLEED &&
    point.top >= -BLEED &&
    point.left <= window.innerWidth + BLEED &&
    point.top <= window.innerHeight + BLEED

  /** Every item that currently exists, painted or not — see the pruning in `paint`. */
  const liveIds = (): Set<string> => cached().ids

  /**
   * Every pin this frame, in outbox order, measured and not yet written.
   *
   * ONE pin per outbox item, notes and edits alike, numbered by
   * `outboxNumbers` — the same number the item's row in the Changes tab and
   * its heading in the brief carry. A canvas that numbered notes on their own
   * would put a 2 on the page for the item the panel calls 3, and "fix 3" would
   * name two different things depending on where the designer was looking.
   *
   * Pins that share an anchor fan out, one pin and `FAN_GAP` apart, in
   * outbox order, outward from the element (`pinSlot`). Several edits on one element — or a note and the
   * edit it prompted — all anchor at the element's top-left, and stacked
   * exactly they read as ONE pin whose number is whichever was painted last:
   * the others are on the page and cannot be seen, pointed at or clicked. The
   * fan is counted before culling, so a pin keeps its slot while its siblings
   * scroll in and out.
   */
  const layout = (): { pins: Pin[]; inks: Ink[] } => {
    const { items, numbers } = cached()
    const taken = new Map<string, number>()
    const pins: Pin[] = []
    const inks: Ink[] = []
    const now = performance.now()
    if (!items.length) return { pins, inks }
    const edges = { ...bounds(), top: 0 }
    for (const item of items) {
      const anchor: (Anchor & { ink?: Box }) | null = item.type === "note" ? noteAnchor(item.note, now, edges) : editAnchor(item.edit)
      if (!anchor) continue
      // Ink is drawn when its pin is: never for a note whose element is
      // missing (`noteAnchor` gives no ink then) and never once the pin is
      // finished. Culled by its own box, which can reach into view while the
      // pin at its corner is above the window.
      if (anchor.ink && item.type === "note" && item.note.strokes && !noteMissing(item.note.id) && pinLook(rowView(item).state) !== "finished") {
        const box = drawingBox(item.note, anchor.ink)
        if (box && overlapsView(box)) inks.push({ id: item.note.id, strokes: item.note.strokes, rect: anchor.ink })
      }
      const key = `${Math.round(anchor.left)},${Math.round(anchor.top)}`
      const slot = taken.get(key) ?? 0
      taken.set(key, slot + 1)
      if (!inView(anchor)) continue
      // Beside the element, never on it, so the pin hides none of its text.
      const spot = pinSlot(anchor, edges, slot, anchor.element ? roomOf(anchor.element, now) : undefined)
      // The spot is what shows: an anchor in view can put its pin out of it.
      if (!inView(spot)) continue
      const id = item.type === "note" ? item.note.id : item.edit.id
      const label = String(numbers.get(id) ?? pins.length + 1)
      // The row's state, read the row's way: the tooltip adds the sentence the
      // row's tooltip has ("Done. Raised the card padding.").
      const view = rowView(item)
      const look = pinLook(view.state)
      // An edit's words are its row's sentence, so the pin reads as its note.
      const words = item.type === "note" ? item.note.comment : editNoteText(item.edit)
      const missing = item.type === "note" && noteMissing(id)
      const said = withState(words, missing ? NOT_FOUND_SENTENCE : view.sentence)
      const full = missing && view.sentence ? `${said} ${view.sentence}` : said
      // A drawing's pin adds its marks on a second line, as its row's tooltip does.
      const marks = item.type === "note" ? marksLine(item.note.sketch) : ""
      const title = marks ? `${full}\n${marks}` : full
      pins.push({ id, kind: item.type, look, label, name: `Note ${label}: ${full}`, title, missing, left: spot.left, top: spot.top })
    }
    pinsAt = taken
    return { pins, inks }
  }

  /**
   * One pin per outbox item, plus the outline under the pointer.
   *
   * Every rect is read before anything is written, for the reason
   * `canvas/selection` spells out: a style write between two reads invalidates
   * layout, so an interleaved pass costs one synchronous reflow per pin on
   * every frame of a scroll.
   */
  /** Last frame's pin and outline geometry, so a still page can stop polling every frame. */
  let geometry: number[] = []

  /*
   * THE INK. One <svg> first in the layer, so it sits under the pins, and only
   * while there is ink to show; one <g> per drawing, one <path> per stroke.
   * A saved stroke's path is built in px for its anchor's size once, when the
   * drawing is first painted, and again only when the anchor's width or height
   * changes: a scroll or a move rewrites the group's translate and nothing
   * else, so a page of drawings costs a few attribute compares per frame.
   */
  let ink: SVGSVGElement | null = null
  interface Inked {
    g: SVGGElement
    strokes: SketchPoint[][]
    width: number
    height: number
    at: string
    live: boolean
  }
  const inked = new Map<string, Inked>()
  /** The draft: strokes in page px, under a translate that follows the scroll. */
  let draftInk: SVGGElement | null = null
  let draftAt = ""
  /** A finished draft stroke's outline, made once: only the stroke in hand changes with each sample. */
  const outlines = new WeakMap<Sample[], string>()
  const outlineOf = (samples: Sample[]): string => {
    let d = outlines.get(samples)
    if (d === undefined) {
      d = penOutline(penWidths(samples))
      outlines.set(samples, d)
    }
    return d
  }

  let cachedScrollX = window.scrollX
  let cachedScrollY = window.scrollY
  const syncScrollCache = (): void => {
    cachedScrollX = window.scrollX
    cachedScrollY = window.scrollY
  }

  const paintInk = (inks: Ink[], drafting: boolean): void => {
    const dirty = inkDirty
    inkDirty = false
    if (!inks.length && !drafting) {
      if (ink?.parentNode) ink.remove()
      return
    }
    if (!ink) {
      ink = svg("svg", "de-ann-ink")
      ink.setAttribute("aria-hidden", "true")
      ink.style.contain = "strict"
      ink.style.willChange = "transform"
    }
    const sheet = ink
    if (layer.firstChild !== sheet) layer.prepend(sheet)
    const seen = new Set<string>()
    for (const { id, strokes, rect } of inks) {
      seen.add(id)
      let entry = inked.get(id)
      if (!entry || entry.strokes !== strokes) {
        entry?.g.remove()
        const g = svg("g")
        for (let i = 0; i < strokes.length; i++) g.append(svg("path"))
        entry = { g, strokes, width: -1, height: -1, at: "", live: false }
        inked.set(id, entry)
      }
      const group = entry
      if (group.width !== rect.width || group.height !== rect.height) {
        group.width = rect.width
        group.height = rect.height
        strokes.forEach((points, i) => group.g.children[i]?.setAttribute("d", strokePath(points, rect.width, rect.height)))
      }
      const at = `translate(${r1(rect.left)} ${r1(rect.top)})`
      if (group.at !== at) {
        group.at = at
        group.g.setAttribute("transform", at)
      }
      const live = id === editing
      if (group.live !== live) {
        group.live = live
        group.g.classList.toggle("de-ann-ink-live", live)
      }
      if (group.g.parentNode !== sheet) sheet.insertBefore(group.g, draftInk?.parentNode === sheet ? draftInk : null)
    }
    for (const [id, entry] of inked) {
      if (seen.has(id)) continue
      if (entry.g.parentNode) entry.g.remove()
      if (!liveIds().has(id)) inked.delete(id)
    }
    if (!drafting) {
      if (draftInk?.parentNode) draftInk.remove()
      return
    }
    if (!draftInk) draftInk = svg("g", "de-ann-ink-live")
    const group = draftInk
    const liveStroke = activeStroke()
    if (dirty || group.parentNode !== sheet) {
      const strokes = draft ? [...draft.strokes] : []
      if (liveStroke) strokes.push(liveStroke)
      while (group.children.length > strokes.length) group.lastElementChild?.remove()
      while (group.children.length < strokes.length) group.append(svg("path"))
      strokes.forEach((samples, i) => {
        const d = samples === liveStroke ? penOutline(penWidths(samples)) : outlineOf(samples)
        const path = group.children[i]
        if (path.getAttribute("d") !== d) path.setAttribute("d", d)
      })
    }
    const at = `translate(${r1(-cachedScrollX)} ${r1(-cachedScrollY)})`
    if (draftAt !== at) {
      draftAt = at
      group.setAttribute("transform", at)
    }
    if (sheet.lastChild !== group) sheet.append(group)
  }

  const paint = (): boolean => {
    const shown = notePinsVisible() && editorMarksShown()

    const { pins, inks } = shown ? layout() : { pins: [], inks: [] }
    if (showing && hovered && !hovered.isConnected && lastPointer && !draft && gesture.kind === "idle") {
      hovered = elementAt(lastPointer.x, lastPointer.y)
    }
    const hoverRect = showing && hovered?.isConnected ? hovered.getBoundingClientRect() : null
    const drafting = showing && (draft !== null || activeStroke() !== null)
    const next: number[] = [pins.length]
    for (const pin of pins) next.push(pin.left, pin.top)
    if (hoverRect) next.push(hoverRect.left, hoverRect.top, hoverRect.width, hoverRect.height)
    // Each drawing's anchor box, its size included, so an anchor that resizes
    // in place wakes the loop as one that moves does.
    next.push(inks.length)
    for (const ink of inks) next.push(ink.rect.left, ink.rect.top, ink.rect.width, ink.rect.height)
    if (drafting) next.push(window.scrollX, window.scrollY)
    const moved = inkDirty || next.length !== geometry.length || next.some((value, index) => value !== geometry[index])
    geometry = next
    paintInk(inks, drafting)

    /**
     * Which items ended up on screen this frame.
     *
     * Both highlights are reconciled against it below rather than trusted to
     * the pointer, because neither half of the correspondence is guaranteed to
     * be told when it ends. A note deleted while its row is hovered takes the
     * row away without a `pointerleave`; a pin scrolled out of view is hidden
     * under the pointer and fires none either. Either way the class or the
     * mirror would be left standing, which is the one failure that makes the
     * pairing untrustworthy — a lit pin for a note nobody is pointing at.
     */
    const onScreen = new Set<string>()

    for (let index = 0; index < pins.length; index += 1) {
      const pin = pins[index]
      const marker = markerAt(index)
      onScreen.add(pin.id)
      /*
       * The pop fires once per ITEM, not once per reveal.
       *
       * The obvious trigger — this pooled node going from hidden to shown — is
       * wrong twice over: the pool reassigns nodes between items as the list
       * changes, and a pin scrolled off the bottom and back re-enters through
       * exactly the same path. Either would pop a pin that has been there all
       * along. Keying off the item id instead means the arrival belongs to the
       * note or edit, which is the thing that actually arrived.
       */
      if (!announced.has(pin.id)) {
        announced.add(pin.id)
        marker.classList.add(MARKER_ARRIVING)
        const arriving = marker
        after(ARRIVE_MS(), () => arriving.classList.remove(MARKER_ARRIVING))
      }
      marker.style.display = "block"
      marker.style.left = `${pin.left}px`
      marker.style.top = `${pin.top}px`
      // Written only on change. These are the properties that would otherwise
      // be re-set on every frame of every scroll, and `title` in particular
      // closes the tooltip the user is reading when it is re-set.
      if (marker.dataset.item !== pin.id) marker.dataset.item = pin.id
      if (marker.dataset.kind !== pin.kind) marker.dataset.kind = pin.kind
      // `data-note` survives for notes only: it is the name the Notes panel and
      // the suites have always read a note's pin by, and an edit is not one.
      if (pin.kind === "note") {
        if (marker.dataset.note !== pin.id) marker.dataset.note = pin.id
      } else if (marker.dataset.note !== undefined) {
        delete marker.dataset.note
      }
      paintLook(marker, pin.look, pin.label)
      if ((marker.dataset.deMissing === "true") !== pin.missing) {
        if (pin.missing) marker.dataset.deMissing = "true"
        else delete marker.dataset.deMissing
      }
      if (marker.title !== pin.title) marker.title = pin.title
      // Compared on its own rather than riding on `title`: the name carries the
      // number, and a note renumbered by an edit undone before it keeps its
      // words, so a name written only when the words change would go on
      // announcing the old number.
      if (marker.getAttribute("aria-label") !== pin.name) marker.setAttribute("aria-label", pin.name)
      // Same reason, and the reason the panel names an item rather than a pin:
      // re-derived from the id every frame, so the emphasis follows the item
      // through a repool instead of staying on the button it first landed on.
      marker.classList.toggle(MARKER_ACTIVE, pin.id === activeNote)
    }
    for (let index = pins.length; index < markers.length; index += 1) {
      markers[index].style.display = "none"
      // `toggle(…, false)`, not `remove`: `remove` rewrites the attribute even
      // when the class is absent, a write every pass over a still page.
      markers[index].classList.toggle(MARKER_ACTIVE, false)
    }

    // Deleted, not merely off screen. A pin scrolled out of view under a row
    // the pointer is still on must light up again when it scrolls back, so the
    // id survives; what it must never survive is the item itself going away.
    // Both kinds count: the Changes tab hovers edit rows as well as notes.
    const live = activeNote || announced.size > 0 ? liveIds() : null
    if (activeNote && live && !live.has(activeNote)) activeNote = null
    /*
     * Forget items that no longer exist, so a deleted-then-undone note — or an
     * edit undone and redone — arrives again rather than reappearing fully
     * formed. Pruned against the live lists rather than against `onScreen`,
     * which is only what is in the viewport.
     */
    if (live) {
      for (const id of announced) if (!live.has(id)) announced.delete(id)
    }
    // The mirror is the opposite case and answers to the pointer: a pin that
    // is no longer painted is a pin the pointer is no longer on, whatever the
    // browser did or did not send us on the way out.
    if (reportedHover && !onScreen.has(reportedHover)) reportMarkerHover(null)

    if (!outline) return moved
    if (!hoverRect) {
      outline.style.display = "none"
      return moved
    }
    outline.style.display = "block"
    outline.style.left = `${hoverRect.left}px`
    outline.style.top = `${hoverRect.top}px`
    outline.style.width = `${hoverRect.width}px`
    outline.style.height = `${hoverRect.height}px`
    return moved
  }

  type PaintScheduler =
    | { kind: "stopped" }
    | { kind: "raf"; frame: number }
    | { kind: "idle-poll"; timer: ReturnType<typeof setTimeout> }
    | { kind: "destroyed" }

  let scheduler: PaintScheduler = { kind: "stopped" }
  let stillFrames = 0
  const STILL_FRAMES = 6
  const IDLE_POLL_MS = 250
  const MAX_IDLE_POLL_MS = 2000
  let idlePollMs = IDLE_POLL_MS

  const cancelScheduled = (): void => {
    if (scheduler.kind === "raf") {
      cancelAnimationFrame(scheduler.frame)
      scheduler = { kind: "stopped" }
    } else if (scheduler.kind === "idle-poll") {
      clearTimeout(scheduler.timer)
      scheduler = { kind: "stopped" }
    }
  }

  const checkConnected = (): boolean => {
    if (scheduler.kind === "destroyed") return false
    if (layer.isConnected) return true
    teardown()
    return false
  }

  const schedule = (): void => {
    if (scheduler.kind === "destroyed" || scheduler.kind === "raf") return
    if (scheduler.kind === "idle-poll") clearTimeout(scheduler.timer)
    scheduler = { kind: "raf", frame: requestAnimationFrame(draw) }
  }
  /** Every event that may move something wakes the loop at once and resets the count. */
  const wake = (): void => {
    stillFrames = 0
    idlePollMs = IDLE_POLL_MS
    schedule()
  }
  const paintNow = (): void => {
    if (!checkConnected()) return
    paint()
    wake()
  }

  const tracking = (): boolean => {
    if (!editorMarksShown()) return false
    if (annotating() && hovered) return true
    if (!notePinsVisible()) return false
    if (annotations().some((note) => Boolean(note.element?.isConnected))) return true
    for (const element of cached().elements.values()) if (element?.isConnected) return true
    return false
  }

  function draw(): void {
    if (scheduler.kind === "raf") scheduler = { kind: "stopped" }
    if (!checkConnected()) return
    stillFrames = paint() ? 0 : stillFrames + 1
    if (!tracking()) return
    if (stillFrames < STILL_FRAMES) schedule()
    else poll()
  }

  function poll(): void {
    if (scheduler.kind === "destroyed") return
    cancelScheduled()
    if (document.visibilityState === "hidden") return
    const delay = idlePollMs
    idlePollMs = Math.min(MAX_IDLE_POLL_MS, idlePollMs * 2)
    const timer = after(delay, () => {
      if (scheduler.kind === "idle-poll" && scheduler.timer === timer) scheduler = { kind: "stopped" }
      if (!checkConnected()) return
      if (paint()) wake()
      else if (tracking()) poll()
    })
    scheduler = { kind: "idle-poll", timer }
  }

  // ---------- mode surfaces ----------

  const enter = (): void => {
    showing = true
    if (!outline) {
      outline = el("div", { class: "de-ann-target", style: "display:none" })
      layer.append(outline)
    }
  }

  const leave = (): void => {
    showing = false
    dismiss()
    clearComposerAfterImages()
    outline?.remove()
    outline = null
    hovered = null
    lastPointer = null
    clearSwallowClick()
    setGesture({ kind: "idle" })
    dropStroke()
  }

  const syncSurfaces = (): void => {
    if (!editorOwnsInput()) dismiss()
    const wanted = annotating() && editorOwnsInput()
    if (wanted === showing) return
    if (wanted) enter()
    else leave()
  }

  // ---------- gestures ----------

  const onPointerDown = (event: PointerEvent): void => {
    if (!annotating() || !editorOwnsInput()) return
    if (event.button !== 0) return
    if (!targetable(event.target)) return
    // One gesture at a time: a second finger or a pen beside the mouse is ignored.
    if (gesture.kind !== "idle" && event.pointerId !== gesture.pointerId) return
    if (!composer && !isChrome(event.target)) releaseChromeFocus()

    clearSwallowClick()
    setGesture({
      kind: "pressed",
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      strokeAt: event.timeStamp,
      // Read at the START of the gesture, not the end.
      started: textGesture(),
    })
    swallow(event)
  }

  const sample = (event: PointerEvent): void => {
    if (gesture.kind !== "drawing") return
    const current = gesture.stroke
    const last = current[current.length - 1]
    const x = event.clientX + cachedScrollX
    const y = event.clientY + cachedScrollY
    if (last && Math.hypot(x - last[0], y - last[1]) < SAMPLE_GAP) return
    const point = [x, y, Math.max(0, Math.round(event.timeStamp - gesture.strokeAt))]
    if (event.pointerType === "pen") point.push(Math.round(event.pressure * 100) / 100)
    current.push(point)
    inkDirty = true
  }

  const onPointerMove = (event: PointerEvent): void => {
    if (!annotating() || !editorOwnsInput()) return

    if (gesture.kind !== "idle") {
      if (event.pointerId !== gesture.pointerId) return
      if (gesture.kind === "pressed") {
        const dx = event.clientX - gesture.originX
        const dy = event.clientY - gesture.originY
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
        if (hovered) {
          hovered = null
          wake()
        }
        if (gesture.started || (draft && draft.strokes.length >= MAX_STROKES)) {
          setGesture({ kind: "suppressed-drag", pointerId: gesture.pointerId, started: gesture.started })
          return
        }
        if (composer && !draft) dismiss()
        window.getSelection()?.removeAllRanges()
        syncScrollCache()
        const firstPoint: Sample = [gesture.originX + cachedScrollX, gesture.originY + cachedScrollY, 0]
        if (event.pointerType === "pen") firstPoint.push(Math.round(event.pressure * 100) / 100)
        setGesture({
          kind: "drawing",
          pointerId: gesture.pointerId,
          originX: gesture.originX,
          originY: gesture.originY,
          strokeAt: gesture.strokeAt,
          stroke: [firstPoint],
        })
      }
      if (gesture.kind !== "drawing") return
      event.preventDefault()
      const coalesced = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : []
      for (const each of coalesced.length ? coalesced : [event]) sample(each)
      if (inkDirty) wake()
      return
    }

    if (selectingComposerText) return
    const next = !draft && targetable(event.target) ? elementAt(event.clientX, event.clientY) : null
    lastPointer = next ? { x: event.clientX, y: event.clientY } : null
    if (next === hovered) return
    hovered = next
    wake()
  }

  const onPointerUp = (event: PointerEvent): void => {
    if (gesture.kind === "idle" || event.pointerId !== gesture.pointerId) return
    const ending = gesture
    setGesture({ kind: "idle" })
    swallow(event)

    if (ending.kind === "drawing" || ending.kind === "escaped-drag") {
      clearSwallowClick()
      swallowClick = true
      swallowClickTimer = after(0, () => {
        swallowClickTimer = null
        swallowClick = false
      })
      if (ending.kind === "drawing") finishStroke(ending.stroke, ending.originX, ending.originY)
      return
    }
    if (draft) return
    if ((ending.kind === "pressed" || ending.kind === "suppressed-drag") && ending.started) {
      capture(ending.started)
      return
    }
    if (ending.kind === "suppressed-drag") return

    const element = elementAt(event.clientX, event.clientY)
    if (!element) return
    capture({
      kind: "element",
      box: boxOf(element.getBoundingClientRect()),
      element,
      selectedText: null,
    })
  }

  const textGesture = (): Gesture | null => {
    if (!selectionMayExist) return null
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      selectionMayExist = false
      return null
    }
    const selectedText = selection.toString().trim()
    if (!selectedText) return null

    const range = selection.getRangeAt(0)
    const node = range.commonAncestorContainer
    const element = node instanceof Element ? node : node.parentElement
    if (!element || !targetable(element)) return null

    const rect = range.getBoundingClientRect()
    if (rect.width <= 0 && rect.height <= 0) return null
    return {
      kind: "text",
      box: boxOf(rect),
      element,
      selectedText,
    }
  }

  let selectionMayExist = true
  const onSelectionChange = (): void => {
    selectionMayExist = true
  }

  const onPointerCancel = (event: PointerEvent): void => {
    if (gesture.kind !== "idle" && event.pointerId !== gesture.pointerId) return
    setGesture({ kind: "idle" })
    wake()
  }

  const onStrokeKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || gesture.kind !== "drawing") return
    setGesture({ kind: "escaped-drag", pointerId: gesture.pointerId })
    wake()
    if (composer) return
    Event.prototype.preventDefault.call(event)
    Event.prototype.stopPropagation.call(event)
  }

  const onDragStart = (event: DragEvent): void => {
    if (gesture.kind !== "idle" && annotating() && editorOwnsInput()) event.preventDefault()
  }

  // ---------- wiring ----------

  const shieldComposerPointer = (event: Event): void => {
    if (!composer) return
    const target = event.target
    if (!(target instanceof Node) || !composer.contains(target)) return
    releaseComposerHold?.()
    if (window.parent !== window && !document.hasFocus()) window.focus()
    const field = composer.querySelector<HTMLTextAreaElement>(".de-ann-composer-text")
    const onButton = target instanceof Element && target.closest("button") !== null
    if (field && target === field && (event as MouseEvent).button === 0) {
      startComposerTextDrag()
    }
    if (field && target !== field && !onButton) {
      if (event.type === "mousedown") Event.prototype.preventDefault.call(event)
      if (document.activeElement !== field) field.focus({ preventScroll: true })
    }
    Event.prototype.stopImmediatePropagation.call(event)
  }
  const shieldComposerDblClick = (event: Event): void => {
    if (!composer) return
    const target = event.target
    if (!(target instanceof Node) || !composer.contains(target)) return
    Event.prototype.stopImmediatePropagation.call(event)
  }

  // Use `window.AbortController` so `signal` belongs to `window`'s realm (jsdom + iframes).
  const Controller = typeof window.AbortController === "function" ? window.AbortController : AbortController
  const listenerController = new Controller()
  const { signal } = listenerController

  const captureOpts = { capture: true, signal }
  document.addEventListener("selectionchange", onSelectionChange, { signal })
  withDezziListeners(() => {
    for (const [type, fn] of [
      ["pointerdown", shieldComposerPointer],
      ["mousedown", shieldComposerPointer],
      ["dblclick", shieldComposerDblClick],
      ["pointerup", scheduleEndComposerTextDrag],
      ["mouseup", scheduleEndComposerTextDrag],
      ["pointercancel", scheduleEndComposerTextDrag],
      ["pointerdown", onPointerDown],
      ["pointermove", onPointerMove],
      ["pointerup", onPointerUp],
      ["pointercancel", onPointerCancel],
      ["dragstart", onDragStart],
      ["keydown", onStrokeKey],
      ["mousedown", swallow],
      ["mouseup", swallow],
      ["click", swallow],
      ["dblclick", swallow],
    ] as Array<[string, EventListener]>) {
      window.addEventListener(type, fn, captureOpts)
    }
    window.addEventListener("blur", endComposerTextDrag, { signal })
  })

  const onPanelHover = (event: Event): void => {
    const detail = (event as CustomEvent<{ id?: string | null }>).detail
    const next = typeof detail?.id === "string" ? detail.id : null
    if (next === activeNote) return
    activeNote = next
    wake()
  }

  const onPanelEdit = (event: Event): void => {
    const id = (event as CustomEvent<{ id?: string | null }>).detail?.id
    if (typeof id !== "string") return
    const note = annotations().find((entry) => entry.id === id)
    if (note) reopen(note, true)
  }

  const onPanelFocus = (event: Event): void => {
    const id = (event as CustomEvent<{ id?: string | null }>).detail?.id
    if (typeof id !== "string") return
    const edit = edits().find((entry) => entry.id === id)
    if (!edit) return
    dismiss()
    const found = editElement(id) ?? editShownOn(id) ?? (edit.property === "remove" ? null : findEditElement(edit))
    const element = found && (found instanceof HTMLElement || found.tagName.toLowerCase() === "svg") ? (found as HTMLElement | SVGSVGElement) : null
    if (!element?.isConnected) {
      context.toast("This element is not on this page.", "info")
      return
    }
    const hidden = edit.property === "remove" && getComputedStyle(element).display === "none"
    const scrollTarget = hidden ? (element.parentElement?.isConnected ? element.parentElement : null) : element
    if (scrollTarget) scrollElementIntoView(scrollTarget)
    if (!hidden) context.select(element)
    wake()
  }

  const onCompose = (event: Event): void => {
    const element = (event as CustomEvent<{ element?: unknown }>).detail?.element
    if (!(element instanceof Element) || !element.isConnected || !editorOwnsInput()) return
    capture({ kind: "element", box: boxOf(element.getBoundingClientRect()), element, selectedText: null })
    const card = composer
    after(0, () => {
      if (!card || composer !== card || card.contains(document.activeElement)) return
      card.querySelector<HTMLTextAreaElement>(".de-ann-composer-text")?.focus({ preventScroll: true })
    })
  }

  window.addEventListener(HOVER_EVENT, onPanelHover, { signal })
  window.addEventListener(EDIT_EVENT, onPanelEdit, { signal })
  window.addEventListener(FOCUS_EVENT, onPanelFocus, { signal })
  window.addEventListener(COMPOSE_EVENT, onCompose, { signal })

  const onScroll = (): void => {
    syncScrollCache()
    wake()
  }
  window.addEventListener("scroll", onScroll, { capture: true, passive: true, signal })
  window.addEventListener("resize", wake, { signal })
  const wakeOnPageInput = (event: Event): void => {
    if (isChrome(event.target)) return
    wake()
  }
  withDezziListeners(() => {
    window.addEventListener("pointerdown", wakeOnPageInput, { capture: true, passive: true, signal })
    window.addEventListener("keydown", wakeOnPageInput, { capture: true, passive: true, signal })
  })

  let pagePath = window.location.pathname
  const onRoute = (): void => {
    pagePath = window.location.pathname
    // Dismiss any open composer so a note opened on route A cannot save into route B.
    dismiss()
    clearComposerAfterImages()
    followPage()
    attempted.clear()
    routeAt = performance.now()
    firstMiss.clear()
    armJudge()
    wake()
  }
  const checkRoute = (): void => {
    if (window.location.pathname !== pagePath) onRoute()
  }
  window.addEventListener("popstate", onRoute, { signal })
  window.addEventListener("hashchange", onRoute, { signal })
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") {
        checkRoute()
        wake()
      }
    },
    { signal }
  )
  const stopHistoryWatch = onRouteChange(checkRoute)
  let routeTimer: ReturnType<typeof setInterval> | null = null
  const syncRouteTimer = (): void => {
    if (annotations().length > 0) {
      if (routeTimer) return
      routeTimer = unref(
        setInterval(() => {
          if (document.visibilityState === "hidden") return
          if (window.location.pathname !== pagePath) onRoute()
          else armJudge()
        }, 1000)
      )
    } else if (routeTimer) {
      clearInterval(routeTimer)
      routeTimer = null
    }
  }
  syncRouteTimer()

  const onNotes = (): void => {
    outbox = null
    attempted.clear()
    syncRouteTimer()
    armJudge()
    wake()
  }
  const stopNotes = onAnnotationsChange(onNotes)
  const stopEdits = onEditsChange(() => {
    outbox = null
    wake()
  })
  const stopSettings = onSettingsChange(wake)
  const stopStates = onChangeStates(wake)
  const stopLayer = onMarkerLayerChange(wake)
  const unsubscribe = context.subscribe((next, previous) => {
    if (!editorStandDownChanged(next, previous)) return
    if (next.annotating && !previous.annotating) {
      setMarkerLayer("notes")
      if (annotationSettings().hideUntilRestart) updateSettings({ hideUntilRestart: false })
    }
    syncSurfaces()
    queueMicrotask(paintNow)
  })

  function teardown(): void {
    if (scheduler.kind === "destroyed") return
    cancelScheduled()
    scheduler = { kind: "destroyed" }
    disarmJudge()
    leave()
    endComposerTextDrag()
    busy = () => false
    setNotesCanvasBlockGate(() => false)
    listenerController.abort()
    unsubscribe()
    stopNotes()
    stopEdits()
    stopSettings()
    stopStates()
    stopLayer()
    stopHistoryWatch()
    if (routeTimer) {
      clearInterval(routeTimer)
      routeTimer = null
    }
    reportMarkerHover(null)
    layer.remove()
  }

  restoreAfterReload({ toast: (message, kind) => context.toast(message, kind) })
  syncSurfaces()
  schedule()
  window.addEventListener("beforeunload", teardown, { signal })

  return teardown
}
