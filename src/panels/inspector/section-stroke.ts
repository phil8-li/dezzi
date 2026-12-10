/**
 * Stroke — the border, as Figma's paint row plus a Style / Weight row.
 *
 * Row 1 is the colour, built exactly like a fill. Row 2 is [style] [weight]
 * with the "Individual strokes" toggle in column 3, which opens per-side
 * widths underneath. Figma's first column is Position (inside / center /
 * outside); a CSS border has no position, so the column holds the honest
 * `border-style` select instead.
 *
 * The eye parks the stroke by zeroing its widths and remembering all four.
 *
 * Three more edges live here because Stroke is the section about lines drawn
 * around the box, and none of them is the border:
 *
 *   - `ring-color` — in Tailwind v4 a ring is a box-shadow, not a border.
 *   - `outline-color` — `outline` is painted outside the box and takes no space.
 *   - `svg-stroke` — paints the `<svg>` INSIDE the selected button.
 *
 * They are drawn in every state, because a ring, an outline and an icon's
 * stroke do not depend on whether the element has a border.
 */

import { parseColor } from "../../core/color-math"
import { el, round } from "../../core/dom"
import { revealGroup } from "../../core/leave"
import { icon } from "../../core/icons"
import { tokens } from "../../core/tokens"
import { closeThen, declineOpacity, emptyPaintSection, paintRow, toHex, withAlpha } from "./color"
import { disclosure, miniButton, numberField, propRow, selectField, trailingToggle } from "./field"
import { styledSection } from "../../options/panel"
import { hasBorder, hasOutline, hasRing, SIDES, svgTarget, tokenControl, tokenHints, tokenRow } from "./token-row"
import {
  MIXED,
  computedOf,
  isMulti,
  mixedNumber,
  mixedPaintSection,
  sectionWriters,
  selectedOf,
  sharedValue,
  uniformOf,
  writeEach,
} from "./multi"
import { parkedPaints } from "./parked-paint"
import type { InspectorSection } from "./index"

const STYLES = ["solid", "dashed", "dotted", "double"] as const
const DEFAULT_STROKE = "#000000"
const SIDES_EXPANDER = "stroke.sides"
const SIDE_GLYPHS = { top: "PadTop", right: "PadRight", bottom: "PadBottom", left: "PadLeft" } as const

/** Each layer's four widths, parked by the eye — see `parked-paint.ts`. */
const parked = parkedPaints<number[]>("stroke")

const widthsOf = (style: CSSStyleDeclaration) =>
  SIDES.map((side) => Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0)

/** First side that actually paints a border (`width > 0` and style neither `none` nor `hidden`). */
function paintedSideOf(style: CSSStyleDeclaration): (typeof SIDES)[number] | null {
  for (const side of SIDES) {
    const sideStyle = style.getPropertyValue(`border-${side}-style`)
    const sideWidth = Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0
    if (sideWidth > 0 && sideStyle && sideStyle !== "none" && sideStyle !== "hidden") return side
  }
  return null
}

/** What a layer's stroke paints: its colour while any border side shows, else parked or none. */
const strokeStateOf = (style: CSSStyleDeclaration, entry: { key: string; element?: Element }): string => {
  const side = paintedSideOf(style)
  if (side) return style.getPropertyValue(`border-${side}-color`)
  const stored = parked.get(entry)
  // Include parked state (by colour, not per-side width) so parked + empty reads
  // as Mixed while two parked layers of matching colour still show together.
  return stored ? `parked:${style.borderTopColor}` : "none"
}

export const strokeSection: InspectorSection = (context) => {
  const { selection, computed, invalidate } = context
  const element = selection.element
  const layers = selectedOf(context)
  // Auto-drop stale parked strokes when live borders return (e.g. via Cmd+Z).
  for (const layer of layers) {
    if (paintedSideOf(computedOf(context, layer)) !== null && parked.get(layer) !== undefined) {
      parked.drop([layer])
    }
  }
  const widths = widthsOf(computed)
  const paintedSide = paintedSideOf(computed)
  const visible = paintedSide !== null
  const style = paintedSide ? computed.getPropertyValue(`border-${paintedSide}-style`) : computed.borderTopStyle
  const borderColor = paintedSide ? computed.getPropertyValue(`border-${paintedSide}-color`) : computed.borderTopColor
  const stored = parked.get(selection)
  // Layers that paint different strokes (including parked vs empty) read as Mixed.
  const mixed = isMulti(context) && sharedValue(context, (s, entry) => strokeStateOf(s, entry)) === null

  const { commit: applyStyles, preview } = sectionWriters(context)

  const add = miniButton({
    label: mixed ? "Add stroke" : visible || stored ? "Stroke already set" : "Add stroke",
    glyph: icon("Plus", tokens.icon.marker),
    onClick: () => {
      parked.drop(layers)
      const initialColor = parseColor(borderColor) ? borderColor : (toHex(borderColor) ?? DEFAULT_STROKE)
      applyStyles(
        [
          { property: "border-width", value: "1px" },
          { property: "border-color", value: initialColor },
          // Without Tailwind's preflight a border's style is `none`, and a width
          // alone paints nothing.
          // Replacing mixed strokes writes it always: another layer may have none.
          ...(style === "none" || mixed ? [{ property: "border-style", value: "solid" }] : []),
        ],
        "Add stroke"
      )
    },
  })
  if ((visible || stored) && !mixed) add.setAttribute("disabled", "")

  const svg = svgTarget(context)
  const edges = [
    hasRing(element, computed) ? tokenRow(context, "ring-color", "Ring color") : null,
    hasOutline(element, computed) ? tokenRow(context, "outline-color", "Outline color") : null,
    svg
      ? tokenRow(context, "svg-stroke", "SVG stroke", { target: svg, computed: getComputedStyle(svg.element) })
      : null,
  ]

  if (mixed) return mixedPaintSection(context, "stroke", "Stroke", add)

  if (!visible && !stored) {
    return emptyPaintSection(context, "stroke", "Stroke", add, [
      hasBorder(element, computed) ? tokenRow(context, "stroke-color", "Stroke color") : null,
      ...edges,
    ])
  }

  const shown = visible ? widths : (stored as number[])
  const color = borderColor
  // The eye zeroes the widths and leaves the colour, so the binding reads the
  // live value whether the stroke is shown or not.
  const evidence = { computedValue: color }

  const paint = paintRow({
    id: "stroke",
    scope: selection.key,
    label: "Stroke color",
    value: color,
    live: visible,
    binding: tokenControl(context, "stroke-color", "Stroke color", { ...evidence, paint: true }),
    onColor: (next) => applyStyles([{ property: "border-color", value: next }], "Set stroke color"),
    preview: (next) => preview([{ property: "border-color", value: next }]),
    alpha: {
      onPreview: (alpha) => {
        const next = withAlpha(color, alpha)
        if (next) preview([{ property: "border-color", value: next }])
      },
      onCommit: (alpha) => {
        const next = withAlpha(color, alpha)
        if (next) applyStyles([{ property: "border-color", value: next }], "Set stroke opacity")
        else declineOpacity(context.editor, color)
      },
    },
    visibility: {
      onToggle: () => {
        if (visible) {
          // Each layer parks its own widths: matching colours do not mean matching weights.
          for (const layer of layers) parked.set(layer, widthsOf(computedOf(context, layer)))
          applyStyles([{ property: "border-width", value: "0px" }], "Hide stroke")
          return
        }
        writeEach(context, "Show stroke", (layer) => {
          const own = parked.get(layer) ?? shown
          return SIDES.map((side, at) => ({ property: `border-${side}-width`, value: `${round(own[at])}px` }))
        })
        parked.drop(layers)
        invalidate()
      },
    },
    remove: {
      label: "Remove stroke",
      onClick: (event) => {
        parked.drop(layers)
        closeThen(event, () => applyStyles([{ property: "border-width", value: "0px" }], "Remove stroke"))
      },
    },
  })

  const sidesOpen = disclosure(SIDES_EXPANDER)
  const perSide = sidesOpen.open
  const sharedWeight = isMulti(context) ? sharedValue(context, (entry) => uniformOf(widthsOf(entry))) : null
  const uniform = isMulti(context)
    ? sharedWeight === null || Number.isNaN(sharedWeight)
      ? null
      : sharedWeight
    : shown.every((value) => value === shown[0])
      ? shown[0]
      : null
  const sharedStyle = sharedValue(context, (entry) => {
    const side = paintedSideOf(entry)
    return side ? entry.getPropertyValue(`border-${side}-style`) : entry.borderTopStyle
  })
  const sideValues = SIDES.map((_, at) =>
    isMulti(context) ? sharedValue(context, (entry) => round(widthsOf(entry)[at])) : shown[at]
  )

  const weight = numberField({
    id: "stroke.width",
    label: "W",
    title: "Stroke weight",
    value: uniform,
    placeholder: uniform === null ? MIXED : undefined,
    min: 0,
    disabled: !visible,
    onPreview: (value) => preview([{ property: "border-width", value: `${round(value)}px` }]),
    onCommit: (value) => applyStyles([{ property: "border-width", value: `${round(value)}px` }], "Set stroke weight"),
  })

  const styleRow = propRow({
    id: "stroke.style-weight",
    caption: ["Style", "Weight"],
    cells: [
      selectField({
        id: "stroke.style",
        label: "Stroke style",
        value: sharedStyle === null ? "" : STYLES.includes(style as (typeof STYLES)[number]) ? style : "solid",
        placeholder: MIXED,
        options: STYLES.map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) })),
        onCommit: (next) => applyStyles([{ property: "border-style", value: next }], `Set border style ${next}`),
      }),
      weight,
    ],
    trailing: trailingToggle({
      label: "Individual strokes",
      glyph: icon("IndividualSides", tokens.icon.action),
      pressed: perSide,
      onClick: () => {
        sidesOpen.toggle()
        invalidate()
      },
    }),
  })

  const sideField = (at: number) => {
    const side = SIDES[at]
    return numberField({
      id: `stroke.width.${side}`,
      label: icon(SIDE_GLYPHS[side], tokens.icon.action),
      title: `Stroke ${side}`,
      ...mixedNumber(sideValues[at]),
      min: 0,
      disabled: !visible,
      onPreview: (value) => preview([{ property: `border-${side}-width`, value: `${round(value)}px` }]),
      onCommit: (value) =>
        applyStyles([{ property: `border-${side}-width`, value: `${round(value)}px` }], `Set stroke ${side}`),
    })
  }
  // Figma's reading order: Top, Right on the first row; Bottom, Left under it.
  const sides = perSide
    ? el("div", { class: "de-stroke-sides" }, [
        propRow({ id: "stroke.sides.1", cells: [sideField(0), sideField(1)] }),
        propRow({ id: "stroke.sides.2", cells: [sideField(2), sideField(3)] }),
      ])
    : null
  if (sides && sidesOpen.justOpened()) revealGroup(sides)

  const body = el("div", { class: "de-stack" }, [
    paint,
    tokenHints(context, "stroke-color", "Stroke color", evidence),
    el("div", { class: "de-stroke-geometry" }, [styleRow, sides]),
    ...edges,
  ])

  return styledSection(context, "stroke", "Stroke", body, add)
}
