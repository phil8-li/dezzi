/**
 * Position — Figma's rows, in Figma's order: Alignment, Position, Rotation,
 * each only where CSS has something behind it. With no row the section is not
 * drawn, so a paragraph in normal flow shows no Position at all.
 *
 * Every row is a `propRow`, so the align triples, the offset fields, the angle
 * field and the flip triple stand on the same `1fr 1fr 24px` grid as the rest
 * of the panel, and distribute lands in the action column the other sections'
 * toggles use.
 *
 * Alignment is flex or grid placement: the element's own `align-self` (and
 * `justify-self` in a grid), and only a flex line's main axis on the parent
 * (`section-align.ts` has the reasoning, and why not `transform`). Arrange
 * is not a Figma panel row and has no CSS of its own, so it lives on the keys
 * (⌥⌘] ⌘] ⌘[ ⌥⌘[), the canvas menu and a drag in Layers, all through
 * `core/arrange.ts`.
 *
 * No X and Y. They were a readout of the viewport box, which changes on every
 * scroll and has no property behind it on an element in normal flow. Only an
 * absolutely positioned element has a place of its own, its `left` / `right` /
 * `top` / `bottom`, and the Position row edits exactly those, on the sides it
 * is anchored by. W and H live in the Layout section, which owns the box's
 * sizing, as Figma's Dimensions row does. The rulers mark the selection's
 * extent on the page.
 *
 * Rotation and flips write the CSS `rotate` and `scale` properties rather than
 * `transform`, so they never fight a transform the app or a drag already set.
 * The row shows where it means something: an element already turned or
 * mirrored, and images and vectors, which are turned as objects.
 */

import { el, round } from "../../core/dom"
import { icon, type IconName } from "../../core/icons"
import { tokens } from "../../core/tokens"
import { baseUtility } from "../../core/tailwind"
import { TIP_ATTR, TIP_WRAP_ATTR } from "../../core/tooltip"
import type { Selection } from "../../core/types"
import { layerKindOf } from "../layers"
import { actionGroup, numberField, propRow, section, trailingToggle } from "./field"
import {
  multiAlignment,
  parentAlignment,
  type Axis,
  type MultiAlignment,
  type ParentAlignment,
  type Place,
} from "./section-align"
import type { InspectorSection, SectionContext } from "./index"
import { MIXED, computedOf, mixedNumber, sectionWriters } from "./multi"

/** One size for every mark in the section, the `action` rung the toolbar uses. */
const GLYPH = tokens.icon.action

const mark = (glyph: IconName) => icon(glyph, GLYPH)

interface AlignButton {
  axis: Axis
  place: Place
  label: string
  glyph: IconName
}

/*
 * The glyph names run the other way round from the axis they serve — aligning
 * to the LEFT is a rule drawn vertically — so the pairing is spelled out once.
 */
const ALIGN_BUTTONS: AlignButton[] = [
  { axis: "horizontal", place: "flex-start", label: "Align left", glyph: "AlignStartVertical" },
  { axis: "horizontal", place: "center", label: "Align horizontal centers", glyph: "AlignCenterVertical" },
  { axis: "horizontal", place: "flex-end", label: "Align right", glyph: "AlignEndVertical" },
  { axis: "vertical", place: "flex-start", label: "Align top", glyph: "AlignStartHorizontal" },
  { axis: "vertical", place: "center", label: "Align vertical centers", glyph: "AlignCenterHorizontal" },
  { axis: "vertical", place: "flex-end", label: "Align bottom", glyph: "AlignEndHorizontal" },
]

const AXIS_TRACKS: Array<{ axis: Axis; label: string }> = [
  { axis: "horizontal", label: "Align horizontally" },
  { axis: "vertical", label: "Align vertically" },
]

/**
 * Puts a sentence that used to sit under a row into the control's tooltip and
 * accessible description. The tip keeps the button's name first, so hovering
 * still says what the button is before it says what it acts on.
 */
function describe(node: HTMLElement, name: string, detail: string): void {
  node.setAttribute(TIP_ATTR, `${name}. ${detail}`)
  node.setAttribute(TIP_WRAP_ATTR, "")
  node.setAttribute("aria-description", detail)
}

/**
 * The six marks as two joined triples on one row.
 *
 * The row itself is the `role="toolbar"`, so its accessible name finds all six
 * whether one element is selected ("Align") or several ("Align selection").
 * Ours keep a pressed state where Figma's have none: they write
 * `align-self`, `justify-self` or `justify-content`, settings that stay set.
 */
function alignRow(options: {
  name: string
  detail: string
  pressed(button: AlignButton): boolean
  press(button: AlignButton): void
  trailing?: HTMLElement | null
}): HTMLElement {
  const tracks = AXIS_TRACKS.map(({ axis, label }) => {
    const track = actionGroup({
      label,
      buttons: ALIGN_BUTTONS.filter((entry) => entry.axis === axis).map((entry) => ({
        label: entry.label,
        glyph: mark(entry.glyph),
        pressed: options.pressed(entry),
        onClick: () => options.press(entry),
      })),
    })
    for (const button of track.querySelectorAll<HTMLElement>("button")) {
      describe(button, button.getAttribute("aria-label") ?? "", options.detail)
    }
    return track
  })
  const row = propRow({ caption: "Alignment", cells: tracks, trailing: options.trailing, id: "position.align" })
  row.setAttribute("role", "toolbar")
  row.setAttribute("aria-label", options.name)
  row.setAttribute("aria-description", options.detail)
  return row
}

/**
 * Distribute, as the alignment row's trailing action for a multi-selection —
 * where Figma puts its tidy button. One control, not two: `space-between` only
 * exists on the main axis, so a row and a column differ only in the mark.
 */
function distributeToggle(alignment: ParentAlignment, invalidate: () => void): HTMLElement {
  const label = alignment.column ? "Distribute vertically" : "Distribute horizontally"
  return trailingToggle({
    label,
    glyph: mark(alignment.column ? "SpaceBetweenVertical" : "SpaceBetweenHorizontal"),
    pressed: alignment.distributed,
    onClick: () => {
      alignment.write("justify-content", "space-between", label)
      invalidate()
    },
  })
}

/**
 * One element: it aligns itself wherever CSS has a per-child property, and the
 * description names the one triple that moves every child (a flex line's main
 * axis, the parent's `justify-content`).
 */
function singleAlignRow(alignment: ParentAlignment, invalidate: () => void): HTMLElement {
  const tag = alignment.target.tagName
  const detail = alignment.isGrid
    ? "Aligns this element in its grid cell."
    : alignment.column
      ? `Left, center and right align this element; top, middle and bottom move every child of <${tag}>.`
      : `Top, middle and bottom align this element; left, center and right move every child of <${tag}>.`
  return alignRow({
    name: "Align",
    detail,
    pressed: ({ axis, place }) => alignment.currentFor(axis) === place,
    press: ({ axis, place, label }) => {
      alignment.place(axis, place, label)
      invalidate()
    },
  })
}

/**
 * The multi-selection row: the same six marks, aligning the selection rather
 * than the parent's children. A per-element axis writes `align-self` (or a
 * grid's `justify-self`) on every selected element as one step; a flex main
 * axis writes `justify-content` once on the parent, because a flex run has no
 * per-child position along its main axis. A shared parent with no alignment
 * property, neither flex nor grid, gets no row.
 */
function multiAlignRow(
  multi: MultiAlignment,
  alignment: ParentAlignment | null,
  invalidate: () => void
): HTMLElement | null {
  if (!multi.target) {
    return propRow({
      caption: "Alignment",
      cells: [el("div", { class: "de-hint" }, ["Only elements with the same parent can be aligned together."])],
      id: "position.align",
    })
  }
  if (!multi.isFlex && !multi.isGrid) return null
  // Which triple places elements one by one, in the terms the user sees: on a
  // row it is the vertical triple, on a column the horizontal one.
  const perElement = multi.column ? "Left, center and right" : "Top, middle and bottom"
  const wholeSet = multi.column ? "top, middle and bottom" : "left, center and right"
  return alignRow({
    name: "Align selection",
    detail: multi.isGrid
      ? "Aligns each element in its grid cell."
      : `${perElement} align each element; ${wholeSet} move the group.`,
    pressed: ({ axis, place }) => (multi.isMain(axis) ? multi.mainIs() === place : multi.isAt(axis, place)),
    press: ({ axis, place, label }) => {
      if (multi.isMain(axis)) multi.write("justify-content", place, label)
      else multi.placeEach(axis, place, `${label} (${multi.count} selected)`)
      invalidate()
    },
    trailing: alignment?.isFlex ? distributeToggle(alignment, invalidate) : null,
  })
}

/* ---------- position ---------- */

type Side = "left" | "right" | "top" | "bottom"

const SIDE_WORDS: Record<Side, { letter: string; title: string }> = {
  left: { letter: "L", title: "Left offset" },
  right: { letter: "R", title: "Right offset" },
  top: { letter: "T", title: "Top offset" },
  bottom: { letter: "B", title: "Bottom offset" },
}

/**
 * The Tailwind utilities that set a side: its own, the axis inset and
 * `inset-*`, but not v4's `inset-shadow-*` and `inset-ring-*`, which are shadows.
 */
const SIDE_CLASS: Record<Side, RegExp> = {
  left: /^(?:left|inset-x|inset(?!-[xy]-|-shadow-|-ring-))-(?!auto$)/,
  right: /^(?:right|inset-x|inset(?!-[xy]-|-shadow-|-ring-))-(?!auto$)/,
  top: /^(?:top|inset-y|inset(?!-[xy]-|-shadow-|-ring-))-(?!auto$)/,
  bottom: /^(?:bottom|inset-y|inset(?!-[xy]-|-shadow-|-ring-))-(?!auto$)/,
}

/** An inset the source sets, inline or as a utility class (a stylesheet rule is not seen). */
function authored(element: Element, side: Side): boolean {
  const inline = (element as HTMLElement).style?.getPropertyValue(side).trim() ?? ""
  if (inline && inline !== "auto") return true
  return Array.from(element.classList).some((name) => SIDE_CLASS[side].test(baseUtility(name)))
}

/**
 * The side this axis is anchored by: the one the source sets, `left` / `top`
 * when it sets both or only that one, else the nearer edge of the containing
 * block (the start on a tie), which is what a developer would write.
 */
function anchoredSide(element: Element, start: Side, end: Side): Side {
  const fromStart = authored(element, start)
  if (authored(element, end) && !fromStart) return end
  if (fromStart || !(element instanceof HTMLElement)) return start
  const horizontal = start === "left"
  const parent = element.offsetParent as HTMLElement | null
  const room = horizontal ? parent?.clientWidth ?? window.innerWidth : parent?.clientHeight ?? window.innerHeight
  const before = horizontal ? element.offsetLeft : element.offsetTop
  const after = room - before - (horizontal ? element.offsetWidth : element.offsetHeight)
  return after < before ? end : start
}

/**
 * The Position row, for an absolutely positioned element only: its own two
 * insets, horizontal first. `relative` and `sticky` insets are nudges and
 * thresholds, not placement, and a `fixed` element's are rewritten against the
 * canvas, so a preview would jump. Several elements share the row only when
 * they are anchored by the same sides.
 */
function offsetsRow(context: SectionContext, picked: Selection[]): HTMLElement | null {
  const styles = picked.map((entry) => computedOf(context, entry))
  if (!styles.every((style) => style.position === "absolute")) return null
  const sides = picked.map(({ element }) => [anchoredSide(element, "left", "right"), anchoredSide(element, "top", "bottom")])
  if (sides.some(([x, y]) => x !== sides[0][0] || y !== sides[0][1])) return null

  const { commit, preview } = sectionWriters(context)
  const field = (side: Side) => {
    const values = styles.map((style) => Math.round(Number.parseFloat(style.getPropertyValue(side)) || 0))
    const words = SIDE_WORDS[side]
    return numberField({
      id: `position.${side}`,
      label: words.letter,
      title: words.title,
      ...mixedNumber(values.every((value) => value === values[0]) ? values[0] : null),
      onPreview: (value) => preview([{ property: side, value: `${round(value)}px` }]),
      onCommit: (value) => commit([{ property: side, value: `${round(value)}px` }], `Set ${side} offset`),
    })
  }
  return propRow({ caption: "Position", cells: [field(sides[0][0]), field(sides[0][1])], id: "position.offsets" })
}

/* ---------- rotation ---------- */

const UNIT_TO_DEG: Record<string, number> = { deg: 1, turn: 360, rad: 180 / Math.PI, grad: 0.9 }

/** An angle token (`45deg`, `0.25turn`) in degrees, or 0 when it is not one. */
function degrees(token: string): number {
  const match = /^(-?[\d.]+(?:e-?\d+)?)(deg|turn|rad|grad)?$/.exec(token)
  if (!match) return 0
  return Number.parseFloat(match[1]) * (UNIT_TO_DEG[match[2] ?? "deg"] ?? 1)
}

/** Keeps an angle in (-180, 180], the range Figma's field shows. */
function normalize(angle: number): number {
  const turned = ((angle % 360) + 360) % 360
  return round(turned > 180 ? turned - 360 : turned, 2)
}

const read = (style: CSSStyleDeclaration, property: string): string =>
  (style.getPropertyValue?.(property) ?? "").trim()

/**
 * The element's rotation, split into what `rotate` says and what a computed
 * `transform` matrix adds. The field shows the sum, and a commit writes only
 * the `rotate` share, so typing 0 levels an element a transform had tilted.
 */
function rotationOf(style: CSSStyleDeclaration): { own: number; fromTransform: number } {
  const rotate = read(style, "rotate")
  // `rotate` may carry an axis first (`z 45deg`, `0 0 1 45deg`); the angle is last.
  const own = !rotate || rotate === "none" ? 0 : degrees(rotate.split(/\s+/).pop() ?? "")
  const matrix = /^matrix\(([^)]+)\)$/.exec(read(style, "transform"))
  let fromTransform = 0
  if (matrix) {
    const [a, b] = matrix[1].split(",").map((part) => Number.parseFloat(part))
    fromTransform = (Math.atan2(b, a) * 180) / Math.PI
  }
  return { own, fromTransform }
}

/** The two `scale` factors; one value means both axes, `none` means 1 1. */
function scaleOf(style: CSSStyleDeclaration): [number, number] {
  const scale = read(style, "scale")
  if (!scale || scale === "none") return [1, 1]
  const [x, y = x] = scale.split(/\s+/).map((part) => Number.parseFloat(part))
  return [Number.isFinite(x) ? x : 1, Number.isFinite(y) ? y : 1]
}

const serializeScale = ([x, y]: [number, number]): string => (x === 1 && y === 1 ? "none" : `${x} ${y}`)

/**
 * The selection the Rotation row last showed for. A row set back to 0° stays
 * until the selection changes, so the field does not vanish under the cursor.
 */
let rotationShownFor = ""

function rotationRow(context: SectionContext, picked: Selection[]): HTMLElement | null {
  const { computed, writer, invalidate } = context
  const styleOf = (entry: Selection) =>
    entry === context.selection ? computed : getComputedStyle(entry.element)
  const states = picked.map((entry) => {
    const style = styleOf(entry)
    return { entry, rotation: rotationOf(style), scale: scaleOf(style) }
  })
  const angles = states.map(({ rotation }) => normalize(rotation.own + rotation.fromTransform))
  const mixed = angles.some((angle) => angle !== angles[0])

  const key = picked.map((entry) => entry.key).join("|")
  const turned = angles.some((angle) => angle !== 0) || states.some(({ scale }) => scale[0] < 0 || scale[1] < 0)
  const objects = picked.every(({ element }) => {
    const kind = layerKindOf(element, false, null)
    return kind === "image" || kind === "vector"
  })
  const shown = turned || objects || rotationShownFor === key
  rotationShownFor = shown ? key : ""
  if (!shown) return null

  // One step for the whole selection when the writer can batch, the same
  // contract the multi-selection align row keeps; one element is one write.
  const apply = (writes: Array<{ entry: Selection; property: string; value: string }>, summary: string) => {
    if (writes.length === 1 || typeof writer.applyStylesBatch !== "function") {
      for (const write of writes) {
        writer.applyStyles(write.entry, [{ property: write.property, value: write.value }], summary)
      }
    } else {
      writer.applyStylesBatch(
        writes.map((write) => ({ selection: write.entry, writes: [{ property: write.property, value: write.value }] })),
        summary
      )
    }
    invalidate()
  }
  const rotateTo = (angleFor: (index: number) => number, summary: string) =>
    apply(
      states.map((state, index) => ({
        entry: state.entry,
        property: "rotate",
        value: `${normalize(angleFor(index) - state.rotation.fromTransform)}deg`,
      })),
      summary
    )

  const field = numberField({
    id: "position.rotation",
    label: icon("Rotation", GLYPH),
    title: "Rotation",
    value: mixed ? null : angles[0],
    placeholder: MIXED,
    suffix: "°",
    onPreview: (value) => {
      for (const state of states) {
        state.entry.element.style.setProperty("rotate", `${normalize(value - state.rotation.fromTransform)}deg`)
      }
    },
    onCommit: (value) => rotateTo(() => value, "Rotate"),
  })
  field.classList.add("de-pos-angle")
  // The degree sign fills the well past the digits, so a click there edits.
  field.querySelector(".de-field-suffix")?.addEventListener("pointerdown", (event) => {
    event.preventDefault()
    field.querySelector("input")?.focus()
  })

  // A flip holds a state, like the align marks: pressed while every selected
  // element is mirrored on that axis, and pressing it again mirrors it back.
  const flip = (axis: 0 | 1, label: string) => {
    const flipped = states.every(({ scale }) => scale[axis] < 0)
    return {
      label,
      glyph: mark(axis === 0 ? "FlipHorizontal" : "FlipVertical"),
      pressed: flipped,
      onClick: () =>
        apply(
          states.map(({ entry, scale }) => {
            const next: [number, number] = [scale[0], scale[1]]
            next[axis] = flipped ? Math.abs(scale[axis]) : -Math.abs(scale[axis])
            return { entry, property: "scale", value: serializeScale(next) }
          }),
          label
        ),
    }
  }

  const transforms = actionGroup({
    label: "Rotate and flip",
    buttons: [
      {
        label: "Rotate 90° right",
        glyph: mark("Rotate90"),
        onClick: () => rotateTo((index) => angles[index] + 90, "Rotate 90° right"),
      },
      flip(0, "Flip horizontal"),
      flip(1, "Flip vertical"),
    ],
  })

  return propRow({ caption: "Rotation", cells: [field, transforms], id: "position.rotation" })
}

/**
 * The Alignment row, or null where no CSS aligns the element: at the top of
 * the tree (a child of `<body>` has no authored parent to lay it out in), in a
 * parent that is neither flex nor grid, and for an absolute or fixed element,
 * or a selection holding one, which insets place.
 */
function alignmentRow(context: SectionContext): HTMLElement | null {
  const picked = context.selections?.length ? context.selections : [context.selection]
  const outOfFlow = picked.some((entry) => /^(?:absolute|fixed)$/.test(computedOf(context, entry).position))
  if (outOfFlow) return null
  // Asked first; it answers null for everything but a real multi-selection.
  const multi = multiAlignment(context)
  const alignment = parentAlignment(context)
  // A scattered selection gets no distribute: spreading the primary's parent
  // would act on elements that are not selected.
  if (multi) return multiAlignRow(multi, multi.target ? alignment : null, context.invalidate)
  if (!alignment || (!alignment.isFlex && !alignment.isGrid)) return null
  return singleAlignRow(alignment, context.invalidate)
}

export const positionSection: InspectorSection = (context) => {
  const picked = context.selections?.length ? context.selections : [context.selection]
  const rows = [alignmentRow(context), offsetsRow(context, picked), rotationRow(context, picked)]
  if (rows.every((row) => row === null)) return null
  return section("Position", el("div", { class: "de-stack" }, rows))
}
