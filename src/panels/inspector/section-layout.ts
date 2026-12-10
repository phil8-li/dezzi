/**
 * Size — width and height, each carrying Figma's Fixed / Hug / Fill mode.
 *
 * The X/Y fields that used to live here are gone. They emitted `transform:
 * translate()`, which `core/tailwind.ts` cannot express, so the agent's brief
 * could name no utility for a nudge. In a flow layout the honest controls are
 * the sizing modes: Fixed is a length, Hug is `fit-content`, Fill is `100%`
 * (`flex-1` on a flex line), and all three have a utility an agent can write.
 *
 * The mode rides INSIDE the field, in its trailing slot — `W 708 ⌄`, and
 * `W 708 Fill` once the mode is worth a word — and pressing it opens a menu of
 * the three modes, as Figma's does. The number stays editable in every mode:
 * typing a length is how Figma switches an axis back to Fixed.
 */

import { el } from "../../core/dom"
import { icon } from "../../core/icons"
import {
  flexOwnsLength,
  lengthWrites,
  mergeWrites,
  onFlexMainAxis,
  previewLengthWrites,
  toOwnLength,
  type Axis,
} from "../../core/sizing"
import { tokens } from "../../core/tokens"
import { numberField, panelFlag, propRow, trailingToggle } from "./field"
import { mixedNumber, sectionWriters, sharedValue, writeEach } from "./multi"
import type { SectionContext } from "./index"
import type { LayerElement } from "../../core/types"
import type { StyleWrite } from "../../core/writer"

type Mode = "fixed" | "hug" | "fill"

const HUG = "fit-content"
const FILL = "100%"

const STEM: Record<Axis, string> = { width: "w", height: "h" }

/** A panel flag, not a disclosure: the lock survives the rebuild each write causes and opens nothing. */
const ASPECT_LOCK = "layout.aspect-lock"

const MODE_WORD: Record<Mode, string> = { fixed: "Fixed", hug: "Hug", fill: "Fill" }

/** Figma's menu items, word for word. */
const MODE_ITEM: Record<Axis, Record<Mode, string>> = {
  width: { fixed: "Fixed width", hug: "Hug contents", fill: "Fill container" },
  height: { fixed: "Fixed height", hug: "Hug contents", fill: "Fill container" },
}

/**
 * The mode is a property of the *authored* value, and computed style resolves
 * every one of them to used pixels. So this reads what we wrote inline first,
 * then the Tailwind classes that are the actual source of truth.
 *
 * Except on a flex line's main axis, where the item's flex outranks both: a
 * growing item fills its line whatever width it also carries, and a basis
 * length is the item's length there.
 */
function modeOf(element: LayerElement, axis: Axis): Mode {
  const main = onFlexMainAxis(element, axis)
  const own = main ? getComputedStyle(element) : null
  if (own && Number.parseFloat(own.flexGrow) > 0) return "fill"

  // `auto` is no length of its own: what it draws is the layout's answer.
  const unsized = () => (stretchesIn(element, axis) ? "fill" : "hug")
  const inline = element.style.getPropertyValue(axis).trim()
  if (inline === HUG || inline === "max-content") return "hug"
  if (inline === "auto") return unsized()
  if (inline === FILL) return "fill"
  if (inline) return "fixed"

  const stem = STEM[axis]
  for (const name of Array.from(element.classList)) {
    if (name === `${stem}-full` || name === `${stem}-[100%]`) return "fill"
    if (name === `${stem}-auto`) return unsized()
    if (name === `${stem}-fit` || name === `${stem}-[${HUG}]`) return "hug"
    if (name.startsWith(`${stem}-`)) return "fixed"
  }
  if (own && /px$/.test((own.flexBasis ?? "").trim())) return "fixed"
  return unsized()
}

/** Whether the axis carries a length of its own, inline or as a `w-*`/`h-*` class. */
function hasLength(element: LayerElement, axis: Axis): boolean {
  if (element.style.getPropertyValue(axis).trim()) return true
  const stem = STEM[axis]
  return Array.from(element.classList).some((name) => name.startsWith(`${stem}-`) && name !== `${stem}-auto`)
}

/**
 * Hug and Fill as writes. Off a flex line's main axis they are the lengths
 * `fit-content` and `100%`. On it, `100%` is the whole line rather than what
 * the siblings leave, so Fill is `flex-1` and lets any fixed length go; and Hug
 * also takes the item off a grow or a basis that would keep it from hugging.
 */
function modeWrites(element: LayerElement, axis: Axis, mode: "hug" | "fill"): StyleWrite[] {
  const main = onFlexMainAxis(element, axis)
  if (mode === "fill") {
    if (!main) return [{ property: axis, value: FILL }]
    const writes: StyleWrite[] = [{ property: "flex", value: "1 1 0%" }]
    if (hasLength(element, axis)) writes.push({ property: axis, value: "auto" })
    return writes
  }
  const writes: StyleWrite[] = [{ property: axis, value: HUG }]
  if (flexOwnsLength(element, axis)) writes.push({ property: "flex", value: "none" })
  return writes
}

/** Displays whose box spans its container's width in normal flow. */
const BLOCK_LEVEL = new Set(["block", "flow-root", "list-item", "flex", "grid"])
const UNSET_SELF = new Set(["", "auto", "normal", "stretch"])
/**
 * Replaced elements and form controls size `width: auto` to their content even
 * at `display: block`, which Tailwind's preflight gives every image and SVG.
 */
const INTRINSIC = new Set([
  "img", "svg", "video", "canvas", "iframe", "embed", "object", "input", "button", "select", "textarea",
])

/**
 * Whether the layout makes this unsized axis fill. Figma reads each as Fill
 * container, and a box showing `Hug` while it spans its container is wrong:
 *  - a block in normal flow spans its container's width by itself;
 *  - a flex line: `flex-grow` along the main axis, stretch across it;
 *  - a grid cell: an item stretches across its cell unless it or the grid
 *    places it.
 * An absolute or fixed box is out of flow: its insets or its content size it.
 */
function stretchesIn(element: LayerElement, axis: Axis): boolean {
  const parent = element.parentElement
  if (!parent) return false
  const own = getComputedStyle(element)
  if (own.position === "absolute" || own.position === "fixed") return false
  const outer = getComputedStyle(parent)
  if (outer.display === "grid" || outer.display === "inline-grid") {
    const self = axis === "width" ? own.justifySelf : own.alignSelf
    const items = axis === "width" ? outer.justifyItems : outer.alignItems
    return UNSET_SELF.has(self ?? "") && (items === "normal" || items === "stretch" || items === "legacy")
  }
  if (outer.display !== "flex" && outer.display !== "inline-flex") {
    return axis === "width" && BLOCK_LEVEL.has(own.display) && (own.float || "none") === "none" &&
      !INTRINSIC.has(element.localName.toLowerCase())
  }
  const column = (outer.flexDirection ?? "").startsWith("column")
  if ((axis === "height") === column) return Number.parseFloat(own.flexGrow) > 0
  const self = own.alignSelf
  if (self === "stretch") return true
  const items = outer.alignItems
  return (self === "auto" || self === "normal" || !self) && (items === "stretch" || items === "normal")
}

/**
 * A menu in a field's trailing slot: Figma's `Hug ⌄` and the gap's `⌄`.
 *
 * The face is drawn by us and a transparent native `<select>` lies over it, so
 * the slot can show a single word or a chevron while the menu, its keyboard
 * handling and its dismissal stay the platform's.
 */
export function fieldMenu(options: {
  label: string
  face: string | Node
  value: string
  /** `action` marks an entry that does something rather than naming a state, like "Apply token…". */
  items: Array<{ value: string; label: string; action?: boolean }>
  onPick(value: string): void
}): HTMLElement {
  const select = el("select", { class: "de-lay-menu-select", "aria-label": options.label }) as HTMLSelectElement
  for (const item of options.items) {
    const node = el("option", { value: item.value }, [item.label]) as HTMLOptionElement
    if (item.value === options.value) node.selected = true
    select.append(node)
  }
  select.addEventListener("change", () => {
    const picked = select.value
    // An action is not a state the field can be in, so the menu goes back to the
    // value it shows; a cancelled action then leaves nothing stale behind.
    if (options.items.some((item) => item.value === picked && item.action)) select.value = options.value
    options.onPick(picked)
  })
  return el("span", { class: "de-field-trailing de-lay-menu", title: options.label }, [
    el("span", { class: "de-lay-menu-face", "aria-hidden": "true" }, [options.face]),
    select,
  ])
}

/**
 * Whether this element's size is governed by a flex or grid layout, its own or
 * its parent's. Figma calls the row `Resizing` then and `Dimensions` otherwise.
 * An absolute or fixed box is out of its parent's layout, so its parent does
 * not make it Resizing.
 */
function inAutoLayout(element: LayerElement, computed: CSSStyleDeclaration): boolean {
  const lays = (display: string) => /^(inline-)?(flex|grid)$/.test(display)
  if (element.childElementCount > 0 && lays(computed.display)) return true
  if (computed.position === "absolute" || computed.position === "fixed") return false
  const parent = element.parentElement
  return parent ? lays(getComputedStyle(parent).display) : false
}

/**
 * The `Dimensions` / `Resizing` row: [W] [H] and the aspect lock.
 *
 * Returns the row rather than a whole inspector section, because Layout is one
 * section built from several files — see `section-unified-layout.ts`.
 */
export function sizeControls(context: SectionContext): HTMLElement {
  const { selection, computed, invalidate } = context
  const element = selection.element
  const rect = element.getBoundingClientRect()
  const lock = panelFlag(ASPECT_LOCK)
  const locked = lock.on
  const { preview } = sectionWriters(context)

  /**
   * The writes for a size typed or scrubbed into one axis, plus the other axis
   * while the lock is on. The field shows the border box, as the canvas does,
   * so the number is converted to the element's own box-sizing first; and it
   * goes through `core/sizing.ts`, so a flex item really takes it. A preview
   * skips the measuring that decides `shrink-0`, which the commit does once.
   */
  const lengthsFor = (target: LayerElement, axis: Axis, value: number, previewMode = false) => {
    const targetRect = target === element ? rect : target.getBoundingClientRect()
    const targetRatio = targetRect.width > 0 && targetRect.height > 0 ? targetRect.height / targetRect.width : 0
    const one = (on: Axis, border: number) => {
      const own = toOwnLength(target, on, border)
      return previewMode ? previewLengthWrites(target, on, own) : lengthWrites(target, on, own)
    }
    const writes = [one(axis, value)]
    if (locked && targetRatio) {
      const other: Axis = axis === "width" ? "height" : "width"
      writes.push(one(other, axis === "width" ? value * targetRatio : value / targetRatio))
    }
    return mergeWrites(...writes)
  }

  const axisField = (axis: Axis, label: string, _measured: number) => {
    const title = axis === "width" ? "Horizontal resizing" : "Vertical resizing"
    const mode = modeOf(element, axis)
    const size = sharedValue(context, (_, entry) => Math.round(entry.element.getBoundingClientRect()[axis]))
    const sharedMode = sharedValue(context, (_, entry) => modeOf(entry.element, axis))

    const trailing = fieldMenu({
      label: `${title}: ${MODE_ITEM[axis][mode]}`,
      face: mode === "fixed" || sharedMode === null ? icon("ChevronDown", tokens.icon.marker) : MODE_WORD[mode],
      value: mode,
      items: (["fixed", "hug", "fill"] as Mode[]).map((value) => ({ value, label: MODE_ITEM[axis][value] })),
      onPick: (next) => {
        // Compute mode writes per target element so flex vs non-flex siblings each get valid declarations.
        if (next === "hug") {
          writeEach(context, `Hug ${axis}`, (layer) => modeWrites(layer.element, axis, "hug"))
        } else if (next === "fill") {
          writeEach(context, `Fill ${axis}`, (layer) => modeWrites(layer.element, axis, "fill"))
        } else {
          writeEach(context, `Fixed ${axis}`, (layer) =>
            lengthWrites(layer.element, axis, toOwnLength(layer.element, axis, layer.element.getBoundingClientRect()[axis]))
          )
        }
        context.invalidate()
      },
    })

    return numberField({
      id: `size.${axis}`,
      label,
      title,
      ...mixedNumber(size),
      min: 0,
      commitUnchanged: mode !== "fixed",
      onPreview: (value) => preview(lengthsFor(element, axis, value, true)),
      onCommit: (value) => {
        writeEach(context, `Set ${axis}`, (layer) => lengthsFor(layer.element, axis, value, false))
        context.invalidate()
      },
      trailing,
    })
  }

  return propRow({
    id: "layout.size",
    caption: inAutoLayout(element, computed) ? "Resizing" : "Dimensions",
    cells: [axisField("width", "W", rect.width), axisField("height", "H", rect.height)],
    trailing: trailingToggle({
      label: "Lock aspect ratio",
      glyph: icon("Constrain", tokens.icon.action),
      pressed: locked,
      onClick: () => {
        lock.toggle()
        invalidate()
      },
    }),
  })
}
