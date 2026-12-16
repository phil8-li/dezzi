/**
 * Selection colors — every colour the selection paints, one row per colour.
 *
 * Figma's section of the same name, after Effects. It answers a question no
 * other section can: Fill and Stroke describe the primary layer, while this
 * reads the whole selection and everything inside it, so a card's white
 * background and its button's white label are one row, and changing that row
 * recolours both.
 *
 * A group is one colour value (hex plus alpha). Each member is an element and
 * the property it paints with, so an edit writes `background-color` where the
 * colour was a background and `color` where it was text, in ONE batch: one
 * undo step and one outbox row for one decision.
 *
 * SVG paints are read off the `<svg>` root, not off its shapes. The root is
 * the layer the editor can select and write (a `<path>` is not a
 * `LayerElement`), and it is where icon sets put `fill`/`stroke`. A root only
 * counts when one of its shapes actually paints that value, because every
 * `<svg>` inherits `fill: black` whether it uses it or not.
 */

import type { DesignSystemToken } from "../../core/config"
import {
  authoredTokenMatches,
  computedTokenMatches,
  landedValue,
  normalizeColorLiteral,
  normalizedCssValue,
  tokenDisplayName,
  tokenNameParts,
  tokenStyleWrites,
  tokenSwatchCss,
  tokensForProperty,
  type DesignTokenProperty,
} from "../../core/design-system"
import { el } from "../../core/dom"
import { icon } from "../../core/icons"
import { tokens } from "../../core/tokens"
import { activeDesignSystem } from "../../libraries/store"
import type { LayerElement, Selection } from "../../core/types"
import type { StyleBatchEdit } from "../../core/writer"
import { alphaOf, declineOpacity, paintRow, toHex, withAlpha } from "./color"
import { colorText } from "../../core/color-math"
import { miniButton, section } from "./field"
import { directText, matchedTokenOf, SIDES } from "./token-row"
import { tokenField, type TokenChoice } from "./token-picker"
import type { InspectorSection, SectionContext } from "./index"
import { selectionFor } from "../../core/context"

const TITLE = "Selection colors"
/** Elements read per render. A page section can hold thousands; the panel rebuilds on every commit. */
const WALK_LIMIT = 300
/** More rows than this and the section arrives folded, showing the summary instead. */
const UNFOLDED_MAX = 4
const SUMMARY_CHITS = 3
const SHAPES = "path, rect, circle, ellipse, line, polyline, polygon, text, use"

interface ColorMember {
  element: LayerElement
  /** The CSS property this element paints the colour with. */
  property: string
}

interface ColorGroup {
  /** Hex plus alpha, or the raw string for a colour hex cannot hold. */
  key: string
  /** The colour as computed on the first member. */
  value: string
  members: ColorMember[]
}

function painted(color: string): boolean {
  const value = color.trim()
  if (!value || value === "transparent" || value === "none") return false
  // `url(#gradient)` and keywords are not a colour this row can show or write.
  if (/^url\(/i.test(value)) return false
  return alphaOf(value) > 0
}

function groupKey(color: string): string {
  const hex = toHex(color)
  return hex ? `${hex}/${Math.round(alphaOf(color) * 100)}` : color.trim()
}

function widthOf(computed: CSSStyleDeclaration, side: string): number {
  const parsed = Number.parseFloat(computed.getPropertyValue(`border-${side}-width`))
  return Number.isFinite(parsed) ? parsed : 0
}

/** The colours one element paints, as `[property, value]` pairs. */
function paintsOf(
  element: LayerElement,
  styles?: Map<LayerElement, CSSStyleDeclaration>
): Array<[string, string]> {
  const computed = styles?.get(element) ?? getComputedStyle(element)
  styles?.set(element, computed)
  const out: Array<[string, string]> = []
  if (element instanceof SVGSVGElement) {
    const shapes = Array.from(element.querySelectorAll(SHAPES))
    for (const property of ["fill", "stroke"]) {
      const value = computed.getPropertyValue(property).trim()
      if (!painted(value)) continue
      if (shapes.some((shape) => getComputedStyle(shape).getPropertyValue(property).trim() === value)) {
        out.push([property, value])
      }
    }
    return out
  }
  const background = computed.backgroundColor
  if (painted(background)) out.push(["background-color", background])
  if (directText(element) && painted(computed.color)) out.push(["color", computed.color])
  /*
   * Four sides of one colour are one `border-color`, so the source gains one
   * class rather than four. Sides that differ keep their own longhand, or a
   * recolour of the top would repaint the other three.
   */
  const sides = SIDES.filter((side) => widthOf(computed, side) > 0).map(
    (side) => [side, computed.getPropertyValue(`border-${side}-color`).trim()] as const
  )
  const visible = sides.filter(([, value]) => painted(value))
  if (visible.length === 4 && visible.every(([, value]) => value === visible[0][1])) {
    out.push(["border-color", visible[0][1]])
  } else {
    for (const [side, value] of visible) out.push([`border-${side}-color`, value])
  }
  return out
}

/** A chrome ROOT (the attribute itself), unlike `core/dom.ts`'s `isChrome`, which asks about ancestors too. */
function isChromeRoot(element: Element): boolean {
  return element.hasAttribute("data-dezzi")
}

/**
 * Every colour painted by the selection and its descendants, primary first,
 * then document order. Exported for the suite.
 */
export function collectSelectionColors(
  roots: LayerElement[],
  styles?: Map<LayerElement, CSSStyleDeclaration>
): ColorGroup[] {
  const groups = new Map<string, ColorGroup>()
  const seen = new Set<Element>()
  let budget = WALK_LIMIT
  const visit = (element: LayerElement) => {
    if (budget <= 0 || seen.has(element) || isChromeRoot(element)) return
    seen.add(element)
    budget -= 1
    for (const [property, value] of paintsOf(element, styles)) {
      const key = groupKey(value)
      const group = groups.get(key) ?? { key, value, members: [] }
      group.members.push({ element, property })
      groups.set(key, group)
    }
    // An `<svg>` was read whole above; its shapes are not layers.
    if (element instanceof SVGSVGElement) return
    for (const child of Array.from(element.children)) {
      if (child instanceof HTMLElement || child instanceof SVGSVGElement) visit(child)
    }
  }
  for (const root of roots) visit(root)
  return [...groups.values()]
}

/** The token axis a member's property belongs to, for the token write and the match. */
function axisOf(property: string): DesignTokenProperty {
  if (property === "background-color") return "fill-color"
  if (property === "color") return "text-color"
  if (property === "fill") return "svg-fill"
  if (property === "stroke") return "svg-stroke"
  return "stroke-color"
}

function describe(context: SectionContext, element: LayerElement): Selection {
  const picked = (context.selections ?? [context.selection]).find((entry) => entry.element === element)
  return picked ?? selectionFor(context.editor, element)
}

/** One batch, one element per entry, each with every property it paints in this group. */
function batchFor(
  context: SectionContext,
  group: ColorGroup,
  valueFor: (member: ColorMember) => string
): StyleBatchEdit[] {
  const byElement = new Map<LayerElement, StyleBatchEdit>()
  for (const member of group.members) {
    const edit = byElement.get(member.element) ?? { selection: describe(context, member.element), writes: [] }
    edit.writes.push({ property: member.property, value: valueFor(member) })
    byElement.set(member.element, edit)
  }
  return [...byElement.values()]
}

interface SharedColorTokens {
  byId: Map<string, DesignSystemToken>
  writableIds: Set<string>
  choices: TokenChoice[]
}

function buildSharedColorTokens(): SharedColorTokens | null {
  const stocked = tokensForProperty("fill-color")
  if (!stocked.length) return null
  const byId = new Map<string, DesignSystemToken>()
  const writableIds = new Set<string>()
  const choices: TokenChoice[] = stocked.map((token) => {
    byId.set(token.id, token)
    const writable = tokenStyleWrites("fill-color", token).length > 0
    if (writable) writableIds.add(token.id)
    const { group: path, leaf } = tokenNameParts(token)
    const css = tokenSwatchCss(token)
    return {
      id: token.id,
      group: path,
      leaf,
      name: tokenDisplayName(token),
      preview: css ? { kind: "color", css } : { kind: "none" },
      detail: "",
      disabled: !writable,
    }
  })
  return { byId, writableIds, choices }
}

/** The token every member is bound to, or "" when they disagree or none is certain. */
function boundToken(group: ColorGroup, styles: Map<LayerElement, CSSStyleDeclaration>): string {
  const registry = activeDesignSystem()
  let bound: string | null = null
  for (const member of group.members) {
    const axis = axisOf(member.property)
    let style = styles.get(member.element)
    if (!style) {
      style = getComputedStyle(member.element)
      styles.set(member.element, style)
    }
    const inline = member.element.style.getPropertyValue(member.property)
    let matches = authoredTokenMatches(axis, inline, Array.from(member.element.classList), registry)
    if (!matches.length) {
      matches = computedTokenMatches(
        axis,
        inline.trim() || style.getPropertyValue(member.property).trim(),
        registry,
        (variable) => {
          const raw = style.getPropertyValue(variable).trim()
          return raw ? normalizedCssValue(axis, raw) : ""
        },
        normalizeColorLiteral
      )
    }
    const id = matches.length === 1 && !matches[0].ambiguous ? matches[0].token.id : ""
    if (!id || (bound !== null && bound !== id)) return ""
    bound = id
  }
  return bound ?? ""
}

/**
 * The token every member's raw colour equals, by the gate the Fill, Stroke and
 * Typography fields use, or "". One owner decides "matches", so this row and
 * the Fill row cannot disagree about one colour. Members that disagree (one
 * typed, one bound, one with no raw form) answer "", and the row keeps the
 * look `boundToken` gives it rather than guessing.
 */
function matchedTokenFor(context: SectionContext, group: ColorGroup): string {
  let found = ""
  for (const member of group.members) {
    // Fast gate mirroring `rawLiteral()` in `token-row.ts`: without a non-var
    // inline value or an arbitrary bracket class (`[...]`), `matchedTokenOf`
    // is guaranteed to answer null — skip `selectionFor` + `getComputedStyle`.
    const inline = member.element.style.getPropertyValue(member.property).trim()
    if (inline) {
      if (inline.includes("var(")) return ""
    } else {
      const cls =
        typeof member.element.className === "string"
          ? member.element.className
          : member.element.getAttribute("class") ?? ""
      if (!cls.includes("[")) return ""
    }
    const token = matchedTokenOf(describe(context, member.element), axisOf(member.property), member.property)
    if (!token || (found && found !== token.id)) return ""
    found = token.id
  }
  return found
}

/**
 * The token field for one group, or null when the project stocks no colours.
 *
 * Each member gets the write its own axis would make — the Fill, Stroke and
 * Typography bindings call the same `tokenStyleWrites` and `landedValue` — with
 * the property kept as the member's, so a per-side border stays per side.
 */
function tokenBinding(
  context: SectionContext,
  group: ColorGroup,
  index: number,
  sharedTokens: SharedColorTokens | null,
  styles: Map<LayerElement, CSSStyleDeclaration>,
  commit: (summary: string, valueFor: (member: ColorMember) => string) => void
): HTMLElement | null {
  if (!sharedTokens) return null
  const writeOf = (token: DesignSystemToken, member: ColorMember) => {
    const [write] = tokenStyleWrites(axisOf(member.property), token)
    return write ? landedValue(write, getComputedStyle(member.element)) : null
  }
  const matchId = matchedTokenFor(context, group)
  return tokenField({
    id: `selcolor.${index}.token`,
    title: "Selection color",
    paint: true,
    selectedId: matchId ? "" : boundToken(group, styles),
    matchId: matchId || undefined,
    choices: sharedTokens.choices,
    fallback: {
      preview: { kind: "color", css: group.value },
      text: colorText(group.value),
    },
    onCommit: (id) => {
      const token = sharedTokens.byId.get(id)
      if (!token || !sharedTokens.writableIds.has(id)) return
      commit(`Apply ${tokenDisplayName(token)}`, (member) => writeOf(token, member) ?? group.value)
    },
  })
}

/** A number per element, for the popover's scope: the same members are the same row. */
const ids = new WeakMap<Element, number>()
let nextId = 0
const idOf = (element: Element): number => {
  if (!ids.has(element)) ids.set(element, (nextId += 1))
  return ids.get(element) as number
}

function colorRow(
  context: SectionContext,
  group: ColorGroup,
  index: number,
  sharedTokens: SharedColorTokens | null,
  styles: Map<LayerElement, CSSStyleDeclaration>
): HTMLElement {
  const commit = (summary: string, valueFor: (member: ColorMember) => string) => {
    context.writer.applyStylesBatch(batchFor(context, group, valueFor), summary)
    context.invalidate()
  }
  const recolor = (next: string) => commit("Set selection color", () => next)
  const elements = [...new Set(group.members.map((member) => member.element))]

  const select = miniButton({
    label: "Select layers with this color",
    glyph: icon("Target", tokens.icon.action),
    onClick: () => {
      const { editor } = context
      if (typeof editor.selectMany === "function") {
        editor.selectMany(elements)
        return
      }
      editor.select(elements[0])
      for (const element of elements.slice(1)) editor.select(element, { additive: true })
    },
  })

  const row = paintRow({
    id: `selcolor.${index}`,
    // Found again by its members, not its index: a recolour can reorder the rows.
    find: ".de-selcolor-row",
    scope: `${context.selection.key}:${group.members.map((member) => `${idOf(member.element)}.${member.property}`).join()}`,
    label: "Selection color",
    value: group.value,
    live: true,
    binding: tokenBinding(context, group, index, sharedTokens, styles, commit),
    hexId: `selcolor.${index}.hex`,
    onColor: recolor,
    preview: (next) => {
      for (const member of group.members) member.element.style.setProperty(member.property, next)
    },
    alpha: {
      onPreview: (next) => {
        const preview = withAlpha(group.value, next)
        if (!preview) return
        for (const member of group.members) member.element.style.setProperty(member.property, preview)
      },
      onCommit: (next) => {
        const color = withAlpha(group.value, next)
        if (color) commit("Set selection color opacity", () => color)
        else declineOpacity(context.editor, group.value)
      },
    },
    remove: null,
  })
  row.classList.add("de-selcolor-row")
  // `paintRow` keeps column 3 for a remove; this row's trailing action is the select.
  row.append(el("div", { class: "de-prow-trail" }, [select]))
  return row
}

/** Up to three chits and `+N`, for the folded header. */
function summary(groups: ColorGroup[]): HTMLElement {
  const chits = groups.slice(0, SUMMARY_CHITS).map((group) =>
    el("span", { class: "de-selcolor-chit", style: `background:${group.value}` })
  )
  const more = groups.length - SUMMARY_CHITS
  return el("span", { class: "de-selcolor-summary", "aria-hidden": "true" }, [
    ...chits,
    more > 0 ? el("span", { class: "de-selcolor-more" }, [`+${more}`]) : null,
  ])
}

export const selectionColorsSection: InspectorSection = (context) => {
  const picked = context.selections?.length ? context.selections : [context.selection]
  const styles = new Map<LayerElement, CSSStyleDeclaration>()
  const groups = collectSelectionColors(picked.map((entry) => entry.element), styles)
  // Figma adds nothing for one plain rectangle: its single colour is the Fill row.
  if (!groups.length || (groups.length < 2 && picked.length < 2)) return null
  // One element whose every colour is its own: Fill and Stroke already show each.
  const only = picked.length === 1 ? picked[0].element : null
  if (only && groups.every((group) => group.members.every((member) => member.element === only))) return null

  const sharedTokens = buildSharedColorTokens()
  const body = el("div", { class: "de-stack" }, groups.map((group, index) => colorRow(context, group, index, sharedTokens, styles)))
  // Folded above four colours until the user presses the header; `section()`
  // keeps that a default, so their choice wins once they make one.
  const node = section(TITLE, body, summary(groups), groups.length > UNFOLDED_MAX)
  node.classList.add("de-selcolor-section")
  return node
}
