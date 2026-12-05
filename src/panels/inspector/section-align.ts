/**
 * Align — flex and grid alignment, not geometry on the child.
 *
 * The obvious implementation nudges the selected box with `transform:
 * translate()`. That is wrong twice over here: `core/tailwind.ts` has no entry
 * for `transform`, so the note an agent receives could name no utility for it;
 * and a `translate-*` utility on an element that also uses Motion
 * `layout`/`layoutId` fights Motion's own transform and breaks the app's
 * shared-element morphs. Writing `justify-content`/`align-items` on the parent
 * says the same thing in a way an agent can carry into source.
 *
 * ## One selected element places ITSELF where CSS lets it
 *
 * A flex child's cross axis has `align-self`, so "Align top" in a row writes
 * that on the selected element: writing the parent's `align-items` moved every
 * sibling for a press on one child. A grid child has both `justify-self` and
 * `align-self`, so both triples are per element there. Only a flex line's main
 * axis is the parent's `justify-content`, for the reason the multi-selection
 * half below gives, and the row's description says that triple moves every
 * child. A parent that is neither flex nor grid has no alignment property at
 * all, so the row is not drawn.
 *
 * What is left here is that write path and the parent it writes to. The buttons
 * moved into `section-position.ts`, where align, distribute and arrange are
 * drawn as one captioned section — two joined triples now rather than one loose
 * strip — but the reasoning above is the reason those buttons work the way they
 * do, and it is what keeps them writing on the parent however they are drawn,
 * so it stays with the code it justifies.
 *
 * ## Aligning SEVERAL selected elements to each other
 *
 * Figma's align acts on the selection: pick five boxes, press "Align top", and
 * those five line up whether or not anything else in the frame does. Ours could
 * not, because the inspector only ever read the primary selection — five picked
 * boxes wrote `align-items` on their shared parent, which moves every sibling
 * too and says nothing about the five. `multiAlignment` below is the selection
 * verb, and it splits by axis, because only one of the two axes has a per-child
 * property to write.
 *
 * On the CROSS axis — "Align top" in a row — each child may sit where it likes,
 * and `align-self` is exactly the per-child override for it. So that one is
 * written on every selected element, one declaration each, and it survives the
 * trip to source as a `self-*` utility (`core/tailwind.ts` carries the entry,
 * and its comment says it exists for this).
 *
 * On the MAIN axis — "Align left" in a row — there is no per-child equivalent:
 * children are packed along it as a run, and where the run starts is the
 * parent's `justify-content`. That is not a gap in CSS to be worked around, it
 * is what a flex row IS, so the main axis stays the single parent write it
 * already was. For a selection that covers the whole row the two answers
 * coincide, which is the case a user is in when they press it.
 *
 * ### Margin was the other candidate, and it is a trap
 *
 * `margin-left`/`margin-top` ARE expressible — `core/tailwind.ts` carries
 * `margin` and all four sides — so the idea survives the test that killed
 * `transform`, and it is the only thing that would let the main axis place a
 * child individually. It fails a later one, twice.
 *
 * A flex run has no slack in it: adding `margin-left: 40px` to the second of
 * three children does not move that child 40px, it moves that child AND
 * everything after it, so placing one element means simultaneously solving for
 * the margins of all its later siblings. That solve is against the geometry of
 * one particular render — the widths the boxes happen to have at this viewport,
 * with this content — so the moment the app re-renders with a longer label or a
 * narrower window, the numbers are wrong and the row is visibly crooked in a
 * way nobody edited it to be.
 *
 * And the number reaches source. `ml-10` in the JSX is a layout constant with
 * no reason attached, sitting in a file where the next person to widen the
 * container has no way to know it was the output of a one-off alignment solve
 * rather than a deliberate piece of spacing. `align-self` writes an intention —
 * "this one sits at the top" — which stays true at every width. The rule this
 * file has followed since the `transform` decision is that an edit must mean
 * the same thing tomorrow as it did when it was made, and a solved margin does
 * not.
 */

import type { Selection } from "../../core/types"
import type { SectionContext } from "./index"
import { selectionFor } from "../../core/context"

export type Place = "flex-start" | "center" | "flex-end"
export type Axis = "horizontal" | "vertical"

/** Grid's own words for the three places; flex takes the `flex-*` ones. */
const GRID_PLACE: Record<Place, string> = { "flex-start": "start", center: "center", "flex-end": "end" }

const isFlexDisplay = (display: string) => display === "flex" || display === "inline-flex"
const isGridDisplay = (display: string) => display === "grid" || display === "inline-grid"

/** Computed `justify-content`/`align-items` collapsed onto the three we write. */
function writtenPlace(value: string): Place | null {
  if (value === "center") return "center"
  if (value === "flex-end" || value === "end" || value === "right") return "flex-end"
  if (value === "flex-start" || value === "start" || value === "left" || value === "normal") return "flex-start"
  return null
}

/**
 * A child's own place on one axis. `auto` and `normal` leave it to the
 * parent's `*-items`; `stretch` is no place, and neither is the parent's
 * `normal`, which stretches a flex item and a grid item alike. Only
 * `justify-content` reads `normal` as the start.
 */
function selfPlace(self: string, items: string): Place | null {
  if (self && self !== "auto" && self !== "normal") return writtenPlace(self)
  if (!items || items === "normal" || items === "legacy") return null
  return writtenPlace(items)
}

/** The property that places one child on this axis, or null where only the parent can. */
function selfProperty(grid: boolean, column: boolean, axis: Axis): "align-self" | "justify-self" | null {
  if (grid) return axis === "horizontal" ? "justify-self" : "align-self"
  return (axis === "horizontal") === column ? "align-self" : null
}

export interface ParentAlignment {
  /** The parent, in the shape the writer addresses a selection by. */
  target: Selection
  isFlex: boolean
  isGrid: boolean
  column: boolean
  /** True when the parent's main axis is already spread. */
  distributed: boolean
  /** True for a flex line's main axis, which only the parent's `justify-content` places. */
  isMain(axis: Axis): boolean
  /** Where the selected element sits on that axis today. */
  currentFor(axis: Axis): Place | null
  /** Places the selected element: its own self-alignment, or the parent's `justify-content` on a flex main axis. */
  place(axis: Axis, place: Place, summary: string): void
  write(property: string, value: string, summary: string): void
}

/**
 * The parent's alignment state, or null when there is no parent worth writing
 * to. `<body>` and `<html>` are the app's frame rather than a layout the user
 * authored, so laying the selection out inside one is not an offer we make.
 */
export function parentAlignment({ editor, selection, writer, computed }: SectionContext): ParentAlignment | null {
  const parent = selection.element.parentElement
  if (!parent || parent === document.body || parent === document.documentElement) return null

  const target = selectionFor(editor, parent)
  const style = getComputedStyle(parent)
  const grid = isGridDisplay(style.display)
  const column = !grid && (style.flexDirection ?? "").startsWith("column")
  const write = (property: string, value: string, summary: string) =>
    writer.applyStyles(target, [{ property, value }], summary)

  return {
    target,
    isFlex: isFlexDisplay(style.display),
    isGrid: grid,
    column,
    distributed: style.justifyContent === "space-between",
    isMain: (axis) => selfProperty(grid, column, axis) === null,
    currentFor: (axis) => {
      const property = selfProperty(grid, column, axis)
      if (!property) return writtenPlace(style.justifyContent)
      return property === "justify-self"
        ? selfPlace(computed.justifySelf, style.justifyItems)
        : selfPlace(computed.alignSelf, style.alignItems)
    },
    place: (axis, place, summary) => {
      const property = selfProperty(grid, column, axis)
      if (!property) return write("justify-content", place, summary)
      writer.applyStyles(selection, [{ property, value: grid ? GRID_PLACE[place] : place }], summary)
    },
    write,
  }
}

export interface MultiAlignment {
  /** How many elements the strip would place. Always more than one. */
  count: number
  /**
   * The parent they share, or null when they do not share one.
   *
   * Null is a refusal rather than a fallback. Flex placement is a conversation
   * between one container and its own children, so there is no write that
   * lines up a box in one card with a box in another — the honest answer is to
   * say so, which `section-position.ts` draws as a hint.
   */
  target: Selection | null
  isFlex: boolean
  isGrid: boolean
  column: boolean
  /** True when this axis is a flex parent's main axis, i.e. the packed one. */
  isMain(axis: Axis): boolean
  /** Whether every selected element already sits at `place` on this per-element axis. */
  isAt(axis: Axis, place: Place): boolean
  /** What the parent's main axis is set to today — the shared half of the strip. */
  mainIs(): Place | null
  /** A per-element axis: `align-self` or `justify-self` on every selected element, as ONE history step. */
  placeEach(axis: Axis, place: Place, summary: string): void
  /** Main axis: the same single write on the parent the one-element strip makes. */
  write(property: string, value: string, summary: string): void
}

/**
 * The selection's alignment state, or null when there is nothing to align.
 *
 * Null covers three different "no": one element selected, which is the
 * single-selection strip's job and not this one's; a selection whose shared
 * parent is `<body>` or `<html>`, refused here for the reason
 * `parentAlignment` refuses it; and a writer that cannot batch, which is how a
 * hand-built context in a section suite arrives. That last one is a real guard
 * and not defensive noise — the strip's whole contract is that pressing it
 * costs one undo, and a fallback that silently looped `applyStyles` would give
 * five, which is precisely the bug this function exists to remove.
 */
export function multiAlignment({ editor, selections, writer }: SectionContext): MultiAlignment | null {
  const picked = selections ?? []
  if (picked.length < 2) return null
  if (typeof writer.applyStylesBatch !== "function") return null

  const parents = new Set(picked.map((entry) => entry.element.parentElement))
  const parent = parents.size === 1 ? picked[0].element.parentElement : null
  if (parent === document.body || parent === document.documentElement) return null

  // Scattered across containers: everything below needs a parent to read a
  // direction off, so the object is built with just enough to explain itself.
  if (!parent) {
    return {
      count: picked.length,
      target: null,
      isFlex: false,
      isGrid: false,
      column: false,
      isMain: () => false,
      isAt: () => false,
      mainIs: () => null,
      placeEach: () => {},
      write: () => {},
    }
  }

  const target = selectionFor(editor, parent)
  const style = getComputedStyle(parent)
  const grid = isGridDisplay(style.display)
  const column = !grid && (style.flexDirection ?? "").startsWith("column")
  const justify = writtenPlace(style.justifyContent)
  const write = (property: string, value: string, summary: string) =>
    writer.applyStyles(target, [{ property, value }], summary)

  return {
    count: picked.length,
    target,
    isFlex: isFlexDisplay(style.display),
    isGrid: grid,
    column,
    // The main axis is the one a flex parent packs along: horizontal in a row,
    // vertical in a column. A grid has none: both axes are per element there.
    isMain: (axis) => selfProperty(grid, column, axis) === null,
    /*
     * Pressed only when they ALL sit there. A strip that lit up because the
     * first of five happened to be centred would be reporting the primary
     * selection again, which is the whole failure this control exists to fix;
     * a mixed set is honestly no state at all.
     *
     * Read off each child's computed `align-self` (or `justify-self`). An
     * untouched item computes `auto` ("whatever the parent's `*-items` says"),
     * which `writtenPlace` maps to no place, so a set nobody has aligned yet
     * shows no per-element button pressed until one is written.
     */
    isAt: (axis, place) =>
      picked.every((entry) => {
        const own = getComputedStyle(entry.element)
        return writtenPlace(selfProperty(grid, column, axis) === "justify-self" ? own.justifySelf : own.alignSelf) === place
      }),
    mainIs: () => justify,
    placeEach: (axis, place, summary) => {
      const property = selfProperty(grid, column, axis) ?? "align-self"
      writer.applyStylesBatch(
        picked.map((entry) => ({
          selection: entry,
          writes: [{ property, value: grid ? GRID_PLACE[place] : place }],
        })),
        summary
      )
    },
    write,
  }
}
