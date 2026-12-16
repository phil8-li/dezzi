/**
 * Figma's on-canvas spacing handles: the padding and the margin of any
 * selected element, and the gap of a selected flex container.
 *
 * Hovering the element's padding, its margin outside the border box, or the
 * space between two children shows that band with a handle and its value;
 * dragging the handle edits it live, and the release writes it to source as
 * one edit. A margin band is the padding's wash without the hatch, so place
 * and texture tell the two apart with one colour role. A margin of 0 or less
 * has no band (its room would lie over a neighbour), and an auto margin shows
 * its band and `auto` but no handle, because a drag would end the centring.
 *
 * A drag that comes within reach of one of the project's spacing tokens is
 * pulled onto it, and the badge and the note name the token, so the agent
 * writes the token rather than a number the design system does not have.
 * Elsewhere, and always with ⌘ (Ctrl off a Mac), it gives whole pixels; a
 * project with fewer than three spacing tokens in px drags whole pixels only.
 *
 * The bands are drawn with `pointer-events: none` and found by hit-testing the
 * pointer position, so click, double-click, drag-to-move, marquee and the
 * context menu still reach the canvas everywhere. Only the handle bar takes
 * the pointer, and it sits under the resize handles in the overlay.
 *
 * Geometry is pure (`spacingZones`, `zoneAt`, `dragValues`) so the rules can be
 * pinned without a browser; the installer owns the DOM reads and drawing.
 *
 * The installer is one of four states, moved only by `transition()`:
 *
 *   hidden    --pointer over a band of the one selected element----------> hover(zone)
 *   hover     --pointer leaves the bands, or the selection changes------> hidden
 *   hover     --press on the handle--------------------------------------> drag
 *   drag      --release-----------------------------------------------> hidden   (one write, then hover is re-read)
 *   drag      --cancel(reason)----------------------------------------> hidden   (the container's style put back)
 *   *         --a move or resize drag starts (`transform.ts`)----------> suspended
 *   suspended --that drag ends-----------------------------------------> hidden
 *
 * Beside the machine, the store's `spacingPeek` (written by the Design tab's
 * Spacing box) paints its bands and badges on every selected layer, in any
 * state but a drag.
 *
 * Cancel is every early end `gesture.ts` knows — Escape, blur, a lost capture
 * or release, `pointercancel`, the editor standing down — plus the container
 * leaving the page or stopping being the one selected element. ⌘ pressed or
 * let go mid-drag re-answers the value at once, as Alt re-answers the sides.
 */

import { el, holdTransitions, isAutoMargin, isChrome, listen, saveInline } from "../core/dom"
import { withDezziListeners } from "../core/focus"
import { isLocked, selectionOwnsInput, editorStandDownChanged } from "../core/store"
import type { EditorContext } from "../core/context"
import type { Selection } from "../core/types"
import type { StyleWrite, Writer } from "../core/writer"
import type { DesignSystemToken } from "../core/config"
import { tokenDetail, tokenDisplayName, tokensForProperty, type DesignTokenProperty } from "../core/design-system"
import { chordLabel, isMac } from "../core/keymap"
import { tip } from "../core/tooltip"
import { trackPointer, type PointerTrack } from "./gesture"
import { boxOf, formatDistance, type Axis, type Box } from "./measure"
import { heldModifiers, installModifiers, onModifiersChange, type Modifiers } from "./modifiers"
import { createNodePool, onSelectionBounds, placeBadge, placeNode, type SelectionBounds } from "./selection"
import { onDragEnd, onDragStart } from "./transform"

export type Side = "top" | "right" | "bottom" | "left"
type Sides = Record<Side, number>

interface SpacingInput {
  /** The container's border box. */
  box: Box
  border: Sides
  padding: Sides
  /** Used pixels, which can be negative; an auto side's are the free space it took. */
  margin: Sides
  autoMargin: Record<Side, boolean>
  /** The main axis: "x" for a row, "y" for a column. */
  axis: Axis
  wrap: boolean
  /** The gap along the main axis, as computed. */
  gap: number
  /** In-flow children's border boxes, text runs included, in document order. */
  children: Box[]
}

interface SpacingZone {
  kind: "padding" | "margin" | "gap"
  /** The padding or margin side; unset for a gap. */
  side?: Side
  /** An auto margin: its band and badge show, and it has no handle to drag. */
  auto?: boolean
  /** The area drawn as the tinted band; a gap's is the gap's own size. */
  band: Box
  /** The area that answers hover; never thinner than `MIN_HIT`. */
  hit: Box
  /** Center of the handle bar, and the axis a drag reads. */
  handle: { x: number; y: number; axis: Axis }
  value: number
}

/** A band thinner than this still answers hover over this much, so 0 can grow. */
const MIN_HIT = 8
/**
 * How far a padding handle stays inside the outer edge. The edge's midpoint
 * resize handle reaches 6.5px in (`HANDLE_HIT` 13 in `selection.ts`), and the
 * handle bar's hit box is 8px thick, so 11 keeps the two from touching.
 */
const EDGE_CLEAR = 11
/** The handle bar: drawn 2 x 12, grabbed over 8 x 20. */
const BAR_LENGTH = 12
const BAR_THICKNESS = 2
const BAR_HIT_LENGTH = 20
const BAR_HIT_THICKNESS = 8
/** From the end of a flat bar to the start of its badge. */
const BADGE_GAP = 8

const SIDES: Side[] = ["top", "right", "bottom", "left"]

/** Grows a band to at least `MIN_HIT` on one axis, from its outer edge or its middle. */
function grow(band: Box, axis: Axis, anchor: "start" | "end" | "center"): Box {
  const [start, end] = axis === "x" ? [band.left, band.right] : [band.top, band.bottom]
  const size = end - start
  if (size >= MIN_HIT) return band
  let from = start
  if (anchor === "end") from = end - MIN_HIT
  else if (anchor === "center") from = (start + end) / 2 - MIN_HIT / 2
  return axis === "x"
    ? { ...band, left: from, right: from + MIN_HIT }
    : { ...band, top: from, bottom: from + MIN_HIT }
}

export function spacingZones(input: SpacingInput, keepMarginSide?: Side): SpacingZone[] {
  const { box, border, padding } = input
  // The padding box: the border box less the border.
  const inner: Box = {
    left: box.left + border.left,
    top: box.top + border.top,
    right: box.right - border.right,
    bottom: box.bottom - border.bottom,
  }
  if (inner.right <= inner.left || inner.bottom <= inner.top) return []
  const content: Box = {
    left: inner.left + padding.left,
    top: inner.top + padding.top,
    right: inner.right - padding.right,
    bottom: inner.bottom - padding.bottom,
  }
  const midX = (inner.left + inner.right) / 2
  const midY = (inner.top + inner.bottom) / 2
  const zones: SpacingZone[] = []

  const clampX = (x: number) =>
    Math.min(Math.max(x, box.left + EDGE_CLEAR), box.right - EDGE_CLEAR)
  const clampY = (y: number) =>
    Math.min(Math.max(y, box.top + EDGE_CLEAR), box.bottom - EDGE_CLEAR)

  // Left and right bands run the full inner height, top and bottom the full
  // inner width, as Figma draws them; the corners are settled in `zoneAt`.
  const left: Box = { ...inner, right: content.left }
  const right: Box = { ...inner, left: content.right }
  const top: Box = { ...inner, bottom: content.top }
  const bottom: Box = { ...inner, top: content.bottom }
  zones.push(
    { kind: "padding", side: "left", band: left, hit: grow(left, "x", "start"), handle: { x: clampX(content.left), y: midY, axis: "x" }, value: padding.left },
    { kind: "padding", side: "right", band: right, hit: grow(right, "x", "end"), handle: { x: clampX(content.right), y: midY, axis: "x" }, value: padding.right },
    { kind: "padding", side: "top", band: top, hit: grow(top, "y", "start"), handle: { x: midX, y: clampY(content.top), axis: "y" }, value: padding.top },
    { kind: "padding", side: "bottom", band: bottom, hit: grow(bottom, "y", "end"), handle: { x: midX, y: clampY(content.bottom), axis: "y" }, value: padding.bottom }
  )

  // Margin bands lie outside the border box and run its length, corners empty.
  // Their handles stay EDGE_CLEAR out, as padding's stay in, off the resize handle.
  const margin = input.margin ?? { top: 0, right: 0, bottom: 0, left: 0 }
  const outer: Record<Side, [Box, Axis, "start" | "end", number, number]> = {
    top: [{ ...box, top: box.top - margin.top, bottom: box.top }, "y", "end", midX, Math.min(box.top - margin.top, box.top - EDGE_CLEAR)],
    bottom: [{ ...box, top: box.bottom, bottom: box.bottom + margin.bottom }, "y", "start", midX, Math.max(box.bottom + margin.bottom, box.bottom + EDGE_CLEAR)],
    left: [{ ...box, left: box.left - margin.left, right: box.left }, "x", "end", Math.min(box.left - margin.left, box.left - EDGE_CLEAR), midY],
    right: [{ ...box, left: box.right, right: box.right + margin.right }, "x", "start", Math.max(box.right + margin.right, box.right + EDGE_CLEAR), midY],
  }
  for (const side of SIDES) {
    if (!(margin[side] > 0) && side !== keepMarginSide) continue
    const [band, along, anchor, x, y] = outer[side]
    const zone: SpacingZone = { kind: "margin", side, band, hit: grow(band, along, anchor), handle: { x, y, axis: along }, value: margin[side] }
    if (input.autoMargin?.[side]) zone.auto = true
    zones.push(zone)
  }

  const axis = input.axis
  const startOf = (b: Box) => (axis === "x" ? b.left : b.top)
  const endOf = (b: Box) => (axis === "x" ? b.right : b.bottom)
  const crossStartOf = (b: Box) => (axis === "x" ? b.top : b.left)
  const crossEndOf = (b: Box) => (axis === "x" ? b.bottom : b.right)
  // Neighbours in document order are neighbours on screen, reversed or
  // wrapped; sorting by position would pair the end of one wrapped line with
  // the next line's start.
  const children = input.children
  for (let index = 0; index + 1 < children.length; index += 1) {
    const [a, b] =
      startOf(children[index]) <= startOf(children[index + 1])
        ? [children[index], children[index + 1]]
        : [children[index + 1], children[index]]
    // A pair that does not face each other on the main axis is split across
    // two wrapped lines, or overlapping: there is no gap between them to draw.
    if (startOf(b) < endOf(a)) continue
    if (input.wrap && (crossStartOf(b) >= crossEndOf(a) || crossStartOf(a) >= crossEndOf(b))) continue
    // One line spans the content box across; a wrapped line spans its pair.
    const crossStart = input.wrap ? Math.min(crossStartOf(a), crossStartOf(b)) : crossStartOf(content)
    const crossEnd = input.wrap ? Math.max(crossEndOf(a), crossEndOf(b)) : crossEndOf(content)
    if (crossEnd <= crossStart) continue
    const free: Box =
      axis === "x"
        ? { left: endOf(a), right: startOf(b), top: crossStart, bottom: crossEnd }
        : { top: endOf(a), bottom: startOf(b), left: crossStart, right: crossEnd }
    const middle = (endOf(a) + startOf(b)) / 2
    const crossMiddle = (crossStart + crossEnd) / 2
    // The band is the gap itself, centred, so under `space-between` it agrees
    // with the badge; the whole free space still answers hover. Not grown to
    // `MIN_HIT`: a band wider than the gap would draw over the children.
    const size = Math.max(0, Math.min(input.gap, startOf(b) - endOf(a)))
    const band: Box =
      axis === "x"
        ? { ...free, left: middle - size / 2, right: middle + size / 2 }
        : { ...free, top: middle - size / 2, bottom: middle + size / 2 }
    zones.push({
      kind: "gap",
      band,
      hit: grow(free, axis, "center"),
      handle: axis === "x" ? { x: middle, y: crossMiddle, axis } : { x: crossMiddle, y: middle, axis },
      value: input.gap,
    })
  }
  return zones
}

const inside = (b: Box, x: number, y: number) => x >= b.left && x < b.right && y >= b.top && y < b.bottom

/**
 * The zone under a point. Gaps win over padding, and padding over margin,
 * which lies outside the box. Where two padding bands meet in a corner the one
 * the point is deeper into, relative to its thickness, loses: the pointer is
 * nearer the other side's edge.
 */
export function zoneAt(zones: SpacingZone[], x: number, y: number): SpacingZone | null {
  const gap = zones.find((zone) => zone.kind === "gap" && inside(zone.hit, x, y))
  if (gap) return gap
  let best: SpacingZone | null = null
  let bestDepth = Number.POSITIVE_INFINITY
  for (const zone of zones) {
    if (zone.kind !== "padding" || !inside(zone.hit, x, y)) continue
    const { hit } = zone
    const depth =
      zone.side === "left" ? (x - hit.left) / (hit.right - hit.left)
      : zone.side === "right" ? (hit.right - x) / (hit.right - hit.left)
      : zone.side === "top" ? (y - hit.top) / (hit.bottom - hit.top)
      : (hit.bottom - y) / (hit.bottom - hit.top)
    if (depth < bestDepth) {
      best = zone
      bestDepth = depth
    }
  }
  return best ?? zones.find((zone) => zone.kind === "margin" && inside(zone.hit, x, y)) ?? null
}

/** Whether a point is on a zone's handle hit box. An auto margin has none. */
export function overHandle(zone: Pick<SpacingZone, "handle" | "auto">, x: number, y: number): boolean {
  if (zone.auto) return false
  const across = zone.handle.axis === "x"
  const halfWidth = (across ? BAR_HIT_THICKNESS : BAR_HIT_LENGTH) / 2
  const halfHeight = (across ? BAR_HIT_LENGTH : BAR_HIT_THICKNESS) / 2
  return Math.abs(x - zone.handle.x) <= halfWidth && Math.abs(y - zone.handle.y) <= halfHeight
}

interface DragStart {
  padding: Sides
  margin?: Sides
  /** Margin sides written `auto`: ⌥ never widens a drag onto one. */
  autoMargin?: Partial<Record<Side, boolean>>
  gap: number
}

/**
 * Whole pixels, never below zero. Named for what it does rather than `snap`,
 * which in this folder means alignment guides (`snapping.ts`).
 */
export const wholePixels = (value: number) => Math.max(0, Math.round(value))

const OPPOSITE: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" }

/** A spacing token a drag can land on, with its value in px. */
export interface SpacingStep {
  px: number
  token: DesignSystemToken
}

/** Fewer tokens than this are not a scale: one or two would pin every drag. */
export const MIN_SCALE = 3

/**
 * The tokens a drag can land on, smallest first. A token's px is the one the
 * token picker shows (`tokenDetail`); a value it cannot settle (`calc()`, a
 * percentage, a variable, rem) is left out rather than guessed. Equal values
 * keep catalog order, so the first token of a value is the one named.
 */
export function spacingSteps(property: DesignTokenProperty, tokens: readonly DesignSystemToken[]): SpacingStep[] {
  const steps: SpacingStep[] = []
  for (const token of tokens) {
    const px = Number.parseFloat(tokenDetail(property, token))
    if (Number.isFinite(px) && px >= 0) steps.push({ px, token })
  }
  return steps.sort((a, b) => a.px - b.px)
}

/** The step nearest a value; a tie takes the smaller. */
export function nearestStep(value: number, steps: readonly SpacingStep[]): SpacingStep | null {
  let best: SpacingStep | null = null
  for (const step of steps) {
    if (!best || Math.abs(step.px - value) < Math.abs(best.px - value)) best = step
  }
  return best
}

/**
 * The step a value is pulled onto, or null to keep the whole pixel. The pull
 * is a magnet, not a rule: only within 3px of a token, or a quarter of the
 * span between the two steps around the value when that is wider, and only on
 * a scale of three or more. A press that trembles, or a value between two far
 * steps, keeps what the hand chose.
 */
export function snapStep(value: number, steps: readonly SpacingStep[]): SpacingStep | null {
  if (steps.length < MIN_SCALE) return null
  const near = nearestStep(value, steps)
  if (!near) return null
  const values = [...new Set(steps.map((step) => step.px))]
  const above = values.findIndex((px) => px >= value)
  // Past either end of the scale, the span at that end.
  const upper = above === -1 ? values.length - 1 : Math.max(above, 1)
  const span = values.length > 1 ? values[upper] - values[upper - 1] : 0
  return Math.abs(near.px - value) <= Math.max(3, span / 4) ? near : null
}

/** What a drag asks for: the CSS values by property, and the token they land on. */
interface DragAnswer {
  values: Record<string, number>
  step: SpacingStep | null
}

/**
 * The CSS values a drag of `dx`/`dy` from `start` asks for, keyed by property.
 *
 * A handle grows its padding when dragged into the box, and its margin when
 * dragged away from it: the band's outer edge follows. Alt sets the opposite
 * side to the same value and Alt+Shift sets all four; letting go of a modifier
 * mid-drag puts the other sides back where they started. A gap grows when
 * dragged along the main axis.
 *
 * The value is pulled onto a nearby spacing token (`snapStep`); ⌘ turns the
 * pull off for the whole pixel at once.
 */
export function dragValues(
  zone: Pick<SpacingZone, "kind" | "side" | "handle">,
  start: DragStart,
  delta: { dx: number; dy: number },
  modifiers: Modifiers,
  steps: readonly SpacingStep[] = []
): DragAnswer {
  const land = (raw: number): { value: number; step: SpacingStep | null } => {
    // The reach is measured from the pixel the badge would show, so a value
    // that shows as 13 snaps whether the pointer is at 12.9 or 13.2.
    const step = modifiers.mod ? null : snapStep(wholePixels(raw), steps)
    return step ? { value: step.px, step } : { value: wholePixels(raw), step: null }
  }
  if (zone.kind === "gap") {
    const travel = zone.handle.axis === "x" ? delta.dx : delta.dy
    const { value, step } = land(start.gap + travel)
    return { values: { gap: value }, step }
  }
  const side = zone.side as Side
  const inward =
    side === "left" ? delta.dx : side === "right" ? -delta.dx : side === "top" ? delta.dy : -delta.dy
  const outward = zone.kind === "margin"
  const { value, step } = land((outward ? start.margin?.[side] ?? 0 : start.padding[side]) + (outward ? -inward : inward))
  const wide: Side[] =
    modifiers.alt && modifiers.shift ? SIDES : modifiers.alt ? [side, OPPOSITE[side]] : [side]
  // An auto side has no handle because px would break the centering; a
  // modifier must not reach it either.
  const sides = outward ? wide.filter((each) => each === side || !start.autoMargin?.[each]) : wide
  return { values: Object.fromEntries(sides.map((each) => [`${zone.kind}-${each}`, value])), step }
}

/**
 * The writes a finished drag commits: only the properties it changed. A drag
 * that landed on a token says so on every side it wrote, so the note names
 * the token; the value stays the px literal the preview showed.
 */
export function changedWrites(start: DragStart, values: Record<string, number>, step: SpacingStep | null = null): StyleWrite[] {
  const writes: StyleWrite[] = []
  for (const [property, value] of Object.entries(values)) {
    const [kind, side] = property.split("-") as ["padding" | "margin" | "gap", Side]
    const before = kind === "gap" ? start.gap : kind === "margin" ? start.margin?.[side] : start.padding[side]
    if (value === before) continue
    writes.push(stepWrite(property, value, step))
  }
  return writes
}

/** One px write, carrying the token it landed on so the note names it. The Spacing box writes through it too. */
export function stepWrite(property: string, value: number, step: SpacingStep | null): StyleWrite {
  const write: StyleWrite = { property, value: `${value}px` }
  if (step) {
    const { token } = step
    write.token = { name: tokenDisplayName(token), cssVar: token.cssVar ?? null, value: `${value}px`, utility: token.cssUtility ?? null }
  }
  return write
}

/**
 * The handle's tooltip, naming only the keys that do something: ⌘ only when
 * there is a scale to leave. Keys print as the shortcuts sheet prints them.
 */
export function spacingTip(kind: SpacingZone["kind"], snaps: boolean, mac = isMac()): string {
  const key = (chord: { alt?: boolean; shift?: boolean; mod?: boolean }) => chordLabel(chord, mac).replace(/\+$/, "")
  const keys = kind !== "gap" ? [`${key({ alt: true })} both sides`, `${key({ alt: true, shift: true })} all four`] : []
  if (snaps) keys.push(`${key({ mod: true })} any pixel`)
  const lead = `Drag to change the ${kind}.`
  return keys.length ? `${lead} ${keys.join(", ")}.` : lead
}

const px = (value: string) => {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** The gap along the main axis; the `gap` shorthand covers engines that leave the longhands blank. */
function gapOf(style: CSSStyleDeclaration, axis: Axis): number {
  const longhand = axis === "x" ? style.columnGap : style.rowGap
  if (longhand && longhand !== "normal") return px(longhand)
  const [row, column = row] = (style.gap ?? "").trim().split(/\s+/)
  return px((axis === "x" ? column : row) ?? "")
}

/** Displays with no padding box of their own to drag. */
const NO_BOX = new Set([
  "inline", "contents", "none",
  "table-row", "table-row-group", "table-header-group", "table-footer-group", "table-column", "table-column-group",
])

/**
 * The spacing input for an element, or null when it has no padding box (an
 * inline element, `display: contents`). Only a flex container lists its
 * children, for the gaps between them; grid gaps are left for later.
 */
export function readSpacing(element: Element): SpacingInput | null {
  const style = getComputedStyle(element)
  if (NO_BOX.has(style.display)) return null
  const flex = style.display === "flex" || style.display === "inline-flex"
  const children: Box[] = []
  // A run of text is a flex item too: a label beside an icon has a gap.
  for (const child of flex ? Array.from(element.childNodes) : []) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (!child.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(child)
      const rect = range.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) children.push(boxOf(rect))
      continue
    }
    if (!(child instanceof Element)) continue
    const childStyle = getComputedStyle(child)
    if (childStyle.display === "none" || childStyle.display === "contents") continue
    if (childStyle.position === "absolute" || childStyle.position === "fixed") continue
    children.push(boxOf(child.getBoundingClientRect()))
  }
  const axis: Axis = flex && style.flexDirection.startsWith("column") ? "y" : "x"
  const sides = (prefix: string, suffix = "") =>
    Object.fromEntries(SIDES.map((side) => [side, px(style.getPropertyValue(`${prefix}-${side}${suffix}`))])) as Sides
  return {
    box: boxOf(element.getBoundingClientRect()),
    border: sides("border", "-width"),
    padding: sides("padding"),
    margin: sides("margin"),
    autoMargin: Object.fromEntries(SIDES.map((side) => [side, isAutoMargin(element, side)])) as Record<Side, boolean>,
    axis,
    wrap: flex && Boolean(style.flexWrap) && style.flexWrap !== "nowrap",
    gap: flex ? gapOf(style, axis) : 0,
    children,
  }
}

const SPACING_INLINE_PROPERTIES = [
  ...["padding", "margin"].flatMap((k) => SIDES.map((s) => `${k}-${s}`)),
  "gap",
  "row-gap",
  "column-gap",
]
const SPACING_PROP_SET = new Set<string>([...SPACING_INLINE_PROPERTIES, "padding", "margin"])

function otherInlineKey(element: Element): string {
  const style = (element as HTMLElement).style
  const parts: string[] = []
  for (let i = 0; i < style.length; i += 1) {
    const p = style.item(i)
    if (p !== "transition" && !SPACING_PROP_SET.has(p)) {
      parts.push(`${p}:${style.getPropertyValue(p)}:${style.getPropertyPriority(p)}`)
    }
  }
  return parts.sort().join(";")
}

interface Drag {
  selection: Selection
  zone: SpacingZone
  start: DragStart
  startX: number
  startY: number
  rawStyle: string | null
  otherKey: string
  restoreInline: () => void
  releaseTransitions: () => void
  values: Record<string, number>
  steps: SpacingStep[]
  step: SpacingStep | null
}

type SpacingState =
  | { kind: "hidden" }
  | { kind: "hover"; zone: SpacingZone }
  | { kind: "drag"; drag: Drag; track: PointerTrack }
  | { kind: "suspended" }

export function installSpacingHandles(context: EditorContext, writer: Writer): () => void {
  installModifiers()
  const layer = el("div", { class: "de-space-layer" })
  // First in the overlay, so the resize handles and outlines paint and
  // hit-test above everything here.
  context.slots.overlay.prepend(layer)
  const bands = createNodePool(layer, "de-space-band")
  const marginBands = createNodePool(layer, "de-space-band de-space-band--margin")
  const peekBadges = createNodePool(layer, "de-badge de-badge--measure de-space-badge")
  const handle = el("div", { class: "de-space-handle" }, [el("div", { class: "de-space-bar" })])
  const badge = el("div", { class: "de-badge de-badge--measure de-space-badge" })
  layer.append(handle, badge)
  handle.style.display = "none"
  badge.style.display = "none"

  let pointerX = Number.NaN
  let pointerY = Number.NaN
  let state: SpacingState = { kind: "hidden" }
  let frame = 0
  let lastBounds: SelectionBounds | null = null
  let cachedSpacing: {
    element: Element
    boundsKey: string
    styleAttr: string | null
    classAttr: string | null
    dataRect: string | null
    input: SpacingInput
    zones: SpacingZone[]
    maxMargin: number
  } | null = null

  const boundsKeyOf = (b: SelectionBounds | null): string =>
    b ? `${b.left},${b.top},${b.right},${b.bottom}` : ""

  const invalidateSpacingCache = () => {
    cachedSpacing = null
  }

  const readCachedSpacing = (element: Element): { input: SpacingInput; zones: SpacingZone[] } | null => {
    const bKey = boundsKeyOf(lastBounds)
    const styleAttr = element.getAttribute("style")
    const classAttr = element.getAttribute("class")
    const dataRect = element.getAttribute("data-rect")
    if (
      cachedSpacing &&
      cachedSpacing.element === element &&
      cachedSpacing.boundsKey === bKey &&
      cachedSpacing.styleAttr === styleAttr &&
      cachedSpacing.classAttr === classAttr &&
      cachedSpacing.dataRect === dataRect
    ) {
      return { input: cachedSpacing.input, zones: cachedSpacing.zones }
    }
    const input = readSpacing(element)
    if (!input) {
      cachedSpacing = null
      return null
    }
    const zones = spacingZones(input)
    const maxMargin = Math.max(0, input.margin.top, input.margin.right, input.margin.bottom, input.margin.left)
    cachedSpacing = { element, boundsKey: bKey, styleAttr, classAttr, dataRect, input, zones, maxMargin }
    return { input, zones }
  }

  /** The one place the machine moves; see the table in the header. */
  const transition = (next: SpacingState) => {
    state = next
  }

  /** The one selected element, when the handles apply to it. */
  const target = (): Selection | null => {
    if (!selectionOwnsInput()) return null
    const state = context.getState()
    if (state.tool !== "move" || state.selection.length !== 1) return null
    const selection = state.selection[0]
    if (!selection.element.isConnected || isLocked(selection.element)) return null
    return selection
  }

  /** The pools are flushed once a frame, after the hover and the peek have both taken theirs. */
  const hideAll = () => {
    handle.style.display = "none"
    badge.style.display = "none"
  }

  const show = (node: HTMLElement, display = "block") => {
    if (node.style.display !== display) node.style.display = display
  }

  /** The steps a zone's drag lands on, from the catalog in force now. */
  const stepsFor = (zone: Pick<SpacingZone, "kind" | "side">): SpacingStep[] => {
    const property: DesignTokenProperty = zone.kind === "gap" ? "gap" : `${zone.kind}-${zone.side as Side}`
    return spacingSteps(property, tokensForProperty(property))
  }

  const placeHandle = (zone: SpacingZone, label = zone.auto ? "auto" : formatDistance(zone.value)) => {
    // The bar runs across the drag axis: upright for a horizontal drag.
    const across = zone.handle.axis === "x"
    const width = across ? BAR_HIT_THICKNESS : BAR_HIT_LENGTH
    const height = across ? BAR_HIT_LENGTH : BAR_HIT_THICKNESS
    // Flex, so the bar centers in its hit box; none on an auto margin.
    if (zone.auto) handle.style.display = "none"
    else show(handle, "flex")
    handle.dataset.zone = zone.side ?? "gap"
    const words = spacingTip(zone.kind, (state.kind === "drag" ? state.drag.steps : stepsFor(zone)).length >= MIN_SCALE)
    if (handle.getAttribute("data-de-tip") !== words) tip(handle, words)
    handle.style.cursor = across ? "ew-resize" : "ns-resize"
    handle.style.setProperty("--de-space-bar-w", `${across ? BAR_THICKNESS : BAR_LENGTH}px`)
    handle.style.setProperty("--de-space-bar-h", `${across ? BAR_LENGTH : BAR_THICKNESS}px`)
    placeNode(handle, zone.handle.x - width / 2, zone.handle.y - height / 2, width, height)
    show(badge)
    // Below an upright bar, beside a flat one. Beside, it hangs from its start
    // edge rather than its middle, so a token name as long as "Spacing/12"
    // grows away from the bar instead of over it.
    if (across) placeBadge(badge, zone.handle.x, zone.handle.y + BAR_LENGTH / 2 + 14, label)
    else {
      const x = zone.handle.x + BAR_LENGTH / 2 + BADGE_GAP
      placeBadge(badge, x, zone.handle.y, label)
      badge.style.transform = `translate(${x}px, ${zone.handle.y}px) translate(0, -50%)`
    }
  }

  const paintBand = (zone: SpacingZone) => {
    const { band } = zone
    const width = band.right - band.left
    const height = band.bottom - band.top
    if (width <= 0 || height <= 0) return
    placeNode((zone.kind === "margin" ? marginBands : bands).take(), band.left, band.top, width, height)
  }

  const paint = () => {
    frame = 0
    paintHover()
    paintPeek()
    bands.flush()
    marginBands.flush()
    peekBadges.flush()
  }

  /**
   * The Design tab's Spacing box asking to see a side (`spacingPeek`): that
   * side's band and number on every selected layer, or every band with no
   * number for "all". No handle; any tool; never in interactive mode or with
   * the editor hidden. A side with no band (0, negative, or an auto margin
   * that took no room) still gets its badge, just outside the edge.
   */
  const paintPeek = () => {
    const { spacingPeek: peek, selection } = context.getState()
    if (!peek || !selectionOwnsInput() || state.kind === "drag") return
    selection.forEach((entry, index) => {
      const input = entry.element.isConnected ? readSpacing(entry.element) : null
      if (!input) return
      const zones = spacingZones(input)
      if (peek === "all") {
        for (const zone of zones) if (zone.kind !== "gap") paintBand(zone)
        return
      }
      const { box: kind, side } = peek
      const zone = zones.find((each) => each.kind === kind && each.side === side)
      if (zone) paintBand(zone)
      const value = input[kind][side]
      const thick = Math.max(0, value)
      const auto = kind === "margin" && input.autoMargin[side]
      // From the edge the band grows from: the border edge outward for a
      // margin, the padding edge inward for a padding. A thick band holds its
      // badge; a thin margin's hangs 8px outside it. A thin padding's hangs
      // wholly outside the border edge: on the band it is wider than the band
      // and meets the content's text, and 8px further in sits on it.
      const out = side === "top" || side === "left" ? -1 : 1
      const vertical = side === "top" || side === "bottom"
      const border = input.box[side] - (kind === "padding" ? out * input.border[side] : 0)
      const hang = kind === "padding" && thick > 0 && thick < 20
      const reach = thick >= 20 ? thick / 2 : hang ? -input.border[side] : thick + BADGE_GAP
      const along = border + (kind === "padding" ? -out : out) * reach
      const across = vertical ? (input.box.left + input.box.right) / 2 : (input.box.top + input.box.bottom) / 2
      const label = (index === 0 && peek.label) || (auto ? "auto" : formatDistance(value))
      const node = peekBadges.take()
      placeBadge(node, vertical ? across : along, vertical ? along : across, label)
      const shift = `calc(${out * 50}% + ${(out * BADGE_GAP) / 2}px)`
      if (hang) node.style.transform += vertical ? ` translate(0, ${shift})` : ` translate(${shift}, 0)`
    })
  }

  const paintHover = () => {
    const selection = target()
    if (!selection || state.kind === "suspended") {
      if (state.kind === "hover") transition({ kind: "hidden" })
      hideAll()
      return
    }
    let input: SpacingInput | null = null
    let zones: SpacingZone[] | null = null
    if (state.kind === "drag") {
      input = readSpacing(selection.element)
      if (!input) {
        hideAll()
        return
      }
      const keepSide = state.drag.zone.kind === "margin" ? state.drag.zone.side : undefined
      zones = spacingZones(input, keepSide)
    } else {
      const cached = readCachedSpacing(selection.element)
      if (!cached) {
        if (state.kind === "hover") transition({ kind: "hidden" })
        hideAll()
        return
      }
      input = cached.input
      zones = cached.zones
    }
    if (state.kind === "drag") {
      const current = state.drag
      const key = (zone: SpacingZone) => (zone.kind === "gap" ? "gap" : `${zone.kind}-${zone.side}`)
      for (const zone of zones) {
        if (key(zone) in current.values) paintBand(zone)
      }
      const live = relocate(zones, current.zone)
      const rawValue = current.values[key(current.zone)]
      const value = typeof rawValue === "number" && Number.isFinite(rawValue) ? rawValue : current.zone.value
      if (live) placeHandle({ ...live, value }, current.step ? tokenDisplayName(current.step.token) : formatDistance(value))
      return
    }
    // The handle straddles the band's inner edge, so its outer half keeps the
    // zone it belongs to.
    const kept = state.kind === "hover" ? relocate(zones, state.zone) : null
    const hovered = Number.isNaN(pointerX)
      ? null
      : kept && overHandle(kept, pointerX, pointerY)
        ? kept
        : zoneAt(zones, pointerX, pointerY)
    transition(hovered ? { kind: "hover", zone: hovered } : { kind: "hidden" })
    if (!hovered) {
      hideAll()
      return
    }
    paintBand(hovered)
    placeHandle(hovered)
  }

  /** The gap whose handle is nearest a point: a gap's handle moves as it grows. */
  const nearestGap = (zones: SpacingZone[], x: number, y: number): SpacingZone | null => {
    let best: SpacingZone | null = null
    let distance = Number.POSITIVE_INFINITY
    for (const zone of zones) {
      if (zone.kind !== "gap") continue
      const d = Math.hypot(zone.handle.x - x, zone.handle.y - y)
      if (d < distance) {
        best = zone
        distance = d
      }
    }
    return best
  }

  /** A zone found again in a fresh layout. */
  const relocate = (zones: SpacingZone[], zone: SpacingZone): SpacingZone | null =>
    zone.kind === "gap"
      ? nearestGap(zones, zone.handle.x, zone.handle.y)
      : zones.find((each) => each.kind === zone.kind && each.side === zone.side) ?? null

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint)
  }

  const preview = (current: Drag) => {
    const style = (current.selection.element as HTMLElement).style
    for (const [property, value] of Object.entries(current.values)) style.setProperty(property, `${value}px`)
  }

  /** Back to the drag's starting style, then the values the pointer asks for now. */
  const update = (current: Drag) => {
    const answer = dragValues(current.zone, current.start, { dx: pointerX - current.startX, dy: pointerY - current.startY }, heldModifiers(), current.steps)
    current.values = answer.values
    current.step = answer.step
    restore(current)
    preview(current)
    schedule()
  }

  const restore = (current: Drag, final = false) => {
    const element = current.selection.element
    if (final && otherInlineKey(element) === current.otherKey) {
      if (current.rawStyle === null) element.removeAttribute("style")
      else element.setAttribute("style", current.rawStyle)
      return
    }
    current.restoreInline()
  }

  const onHandleDown = (event: PointerEvent) => {
    if (event.button !== 0) return
    const selection = target()
    const input = selection ? readSpacing(selection.element) : null
    if (!selection || !input) return
    const shown = state.kind === "hover" ? relocate(spacingZones(input), state.zone) : null
    if (!shown || shown.auto) return
    event.preventDefault()
    event.stopPropagation()
    pointerX = event.clientX
    pointerY = event.clientY
    const start: DragStart = { padding: input.padding, margin: input.margin, autoMargin: input.autoMargin, gap: input.gap }
    const steps = stepsFor(shown)
    const initial = dragValues(shown, start, { dx: 0, dy: 0 }, heldModifiers(), steps)
    const drag: Drag = {
      selection,
      zone: shown,
      start,
      startX: event.clientX,
      startY: event.clientY,
      rawStyle: selection.element.getAttribute("style"),
      otherKey: otherInlineKey(selection.element),
      restoreInline: saveInline(selection.element, SPACING_INLINE_PROPERTIES),
      releaseTransitions: holdTransitions(selection.element),
      values: initial.values,
      steps,
      step: initial.step,
    }
    const track = trackPointer(event, handle, {
      move: (move) => {
        pointerX = move.clientX
        pointerY = move.clientY
        move.preventDefault()
        update(drag)
      },
      release: () => finish(true),
      cancel: () => finish(false),
      // The drag edits this one container: gone from the page, or no longer
      // the one selected element, it has nothing left to write to.
      valid: () => target()?.element === selection.element,
    })
    transition({ kind: "drag", drag, track })
    schedule()
  }

  const onPointerMove = (event: PointerEvent) => {
    pointerX = event.clientX
    pointerY = event.clientY
    // A drag's moves are its track's (above).
    if (state.kind === "drag") return
    // Over a panel or a resize handle, those own the pointer; a press held
    // down is someone else's gesture (move, marquee).
    if ((isChrome(event.target) && !layer.contains(event.target as Node)) || event.buttons !== 0) {
      pointerX = Number.NaN
      pointerY = Number.NaN
      if (state.kind === "hidden" && !context.getState().spacingPeek) return
      schedule()
      return
    }
    if (state.kind === "hidden" && !context.getState().spacingPeek) {
      const sel = target()
      if (!sel) return
      // O(1) proximity reject against the cached selection box + margin: avoids
      // scheduling an rAF or calling `readSpacing()` when the pointer is outside.
      const cached = cachedSpacing
      if (cached && cached.element === sel.element) {
        const b = lastBounds ?? cached.input.box
        const pad = cached.maxMargin + BAR_HIT_THICKNESS + 2
        if (
          pointerX < b.left - pad ||
          pointerX > b.right + pad ||
          pointerY < b.top - pad ||
          pointerY > b.bottom + pad
        ) {
          return
        }
      }
    }
    schedule()
  }

  /** `drag --release--> hidden` with `commit`, `drag --cancel--> hidden` without. */
  const finish = (commit: boolean) => {
    if (state.kind !== "drag") return
    const finished = state.drag
    state.track.end()
    transition({ kind: "hidden" })
    invalidateSpacingCache()
    const writes = changedWrites(finished.start, finished.values, finished.step)
    finished.releaseTransitions()
    restore(finished, true)
    if (commit && writes.length > 0) {
      const summary = { gap: "Gap", padding: "Padding", margin: "Margin" }[finished.zone.kind]
      // One call, so one drag is one undo step however many sides it moved.
      writer.applyStyles(finished.selection, writes, summary)
      context.refresh()
    }
    schedule()
  }

  const onScroll = () => {
    invalidateSpacingCache()
    if (state.kind === "hidden" && !context.getState().spacingPeek) return
    schedule()
  }

  const onResizeOrRefresh = () => {
    invalidateSpacingCache()
    if (state.kind === "hidden" && !context.getState().spacingPeek && !target()) return
    schedule()
  }

  const stops: Array<() => void> = [
    onSelectionBounds((bounds) => {
      lastBounds = bounds
      invalidateSpacingCache()
    }),
    onModifiersChange(() => {
      if (state.kind === "drag") update(state.drag)
    }),
    listen(handle, "pointerdown", onHandleDown as EventListener),
    ...withDezziListeners(() => [
      listen(window, "pointermove", onPointerMove as EventListener, true),
      listen(document, "pointerout", ((event: PointerEvent) => {
        if (event.relatedTarget || state.kind === "drag") return
        pointerX = Number.NaN
        pointerY = Number.NaN
        if (state.kind === "hidden") return
        schedule()
      }) as EventListener),
    ]),
    listen(window, "scroll", onScroll, { capture: true, passive: true }),
    listen(window, "resize", onResizeOrRefresh, { passive: true }),
    context.onRefresh(onResizeOrRefresh),
    onDragStart(() => {
      finish(false)
      invalidateSpacingCache()
      transition({ kind: "suspended" })
      schedule()
    }),
    onDragEnd(() => {
      invalidateSpacingCache()
      if (state.kind === "suspended") transition({ kind: "hidden" })
      schedule()
    }),
    context.subscribe((next, previous) => {
      if (
        next.selection !== previous.selection ||
        next.tool !== previous.tool ||
        next.spacingPeek !== previous.spacingPeek ||
        next.locked !== previous.locked ||
        editorStandDownChanged(next, previous)
      ) {
        invalidateSpacingCache()
        schedule()
      }
    }),
  ]

  return () => {
    finish(false)
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    for (const stop of stops) stop()
    layer.remove()
  }
}
