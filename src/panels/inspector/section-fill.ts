/**
 * Fill — every paint on the layer, as Figma's paint rows.
 *
 * A box has at most two paints CSS will name: `background-color` and, when the
 * element holds text of its own, `color`. Figma calls a text layer's colour its
 * fill, so both live here, background first: the section lists what the layer
 * paints, and Typography no longer carries a Color group.
 *
 * Each row's value cell is the token field when the design system stocks the
 * axis, so the binding is the answer this row asks for rather than a second
 * row further down. With nothing stocked it is an editable hex.
 *
 * `svg-fill` cannot join a row. It paints the `<svg>` INSIDE the selected
 * button, so it writes to a different element; it stays a captioned row under
 * the paints, in every state, because an icon button almost never has a
 * background of its own.
 */

import { el } from "../../core/dom"
import { icon } from "../../core/icons"
import { tokens } from "../../core/tokens"
import { alphaOf, closeThen, declineOpacity, emptyPaintSection, paintRow, withAlpha } from "./color"
import { miniButton } from "./field"
import { styledSection } from "../../options/panel"
import { directText, svgTarget, tokenControl, tokenHints, tokenRow } from "./token-row"
import { computedOf, isMulti, mixedPaintSection, sectionWriters, selectedOf, sharedValue, writeEach } from "./multi"
import { parkedPaints } from "./parked-paint"
import type { InspectorSection } from "./index"

const DEFAULT_FILL = "#d9d9d9"

/** Colours the eye parked, per layer. */
const parkedFill = parkedPaints<string>("fill")

function isPainted(color: string): boolean {
  return color !== "transparent" && alphaOf(color) > 0
}

/** One spelling for "paints nothing", so transparent and a zero-alpha colour agree. */
const paintOf = (color: string): string => (isPainted(color) ? color : "none")

export const fillSection: InspectorSection = (context) => {
  const { selection, computed, writer, invalidate } = context
  const element = selection.element
  const layers = selectedOf(context)
  const { commit, preview } = sectionWriters(context)
  const write = (property: string, value: string, summary: string) => commit([{ property, value }], summary)

  const background = computed.backgroundColor
  const painted = isPainted(background)
  // Auto-drop stale parked fills when live DOM paint returns (e.g. after Cmd+Z).
  for (const layer of layers) {
    if (isPainted(computedOf(context, layer).backgroundColor) && parkedFill.get(layer) !== undefined) {
      parkedFill.drop([layer])
    }
  }
  const storedFill = parkedFill.get(selection)
  const hasFill = painted || storedFill !== undefined

  /*
   * Figma's mixed fill: include parked fills when comparing layers so a layer
   * with a parked fill beside an empty layer reads as Mixed rather than
   * letting Show copy the parked colour onto the empty layer.
   */
  const allText = selectedOf(context).every((entry) => directText(entry.element))
  const backgroundMixed =
    isMulti(context) &&
    sharedValue(context, (style, entry) => {
      const live = paintOf(style.backgroundColor)
      if (live !== "none") return live
      const stored = parkedFill.get(entry)
      return stored !== undefined ? `parked:${stored}` : "none"
    }) === null
  const textMixed = isMulti(context) && allText && sharedValue(context, (style) => style.color) === null
  const mixed = backgroundMixed || textMixed

  const add = miniButton({
    label: hasFill && !mixed ? "Fill already set" : "Add fill",
    glyph: icon("Plus", tokens.icon.marker),
    onClick: () => {
      parkedFill.drop(layers)
      // A text colour cannot be removed, so replacing mixed ones settles on the
      // primary's rather than inventing one.
      const writes = [
        ...(backgroundMixed || !mixed ? [{ property: "background-color", value: DEFAULT_FILL }] : []),
        ...(textMixed ? [{ property: "color", value: computed.color }] : []),
      ]
      writer.applyStyles(selection, writes, "Add fill")
      invalidate()
    },
  })
  if (hasFill && !mixed) add.setAttribute("disabled", "")

  if (mixed) return mixedPaintSection(context, "fill", "Fill", add)

  const svg = svgTarget(context)
  const svgFill = svg
    ? tokenRow(context, "svg-fill", "SVG fill", { target: svg, computed: getComputedStyle(svg.element) })
    : null

  const rows: Array<Node | null> = []

  if (hasFill) {
    const value = painted ? background : (storedFill as string)
    /*
     * While parked, the element's background is the `transparent` the eye
     * wrote, so the binding is handed the parked colour as its evidence and
     * the row describes one paint in every cell.
     */
    const evidence = painted ? {} : { inlineValue: "", computedValue: value }
    rows.push(
      paintRow({
        id: "fill",
        scope: selection.key,
        label: "Fill color",
        value,
        live: painted,
        binding: tokenControl(context, "fill-color", "Fill color", { ...evidence, paint: true }),
        onColor: (next) => {
          parkedFill.drop(layers)
          write("background-color", next, "Set fill")
        },
        preview: (next) => preview([{ property: "background-color", value: next }]),
        alpha: {
          onPreview: (alpha) => {
            const next = withAlpha(value, alpha)
            if (next) preview([{ property: "background-color", value: next }])
          },
          onCommit: (alpha) => {
            const next = withAlpha(value, alpha)
            if (next) write("background-color", next, "Set fill opacity")
            else declineOpacity(context.editor, value)
          },
        },
        visibility: {
          onToggle: () => {
            if (painted) {
              // Each layer parks its own colour, so Show gives each its own back.
              for (const layer of layers) parkedFill.set(layer, computedOf(context, layer).backgroundColor)
              write("background-color", "transparent", "Hide fill")
              return
            }
            const own = (layer: typeof selection) => parkedFill.get(layer) ?? value
            writeEach(context, "Show fill", (layer) => [
              { property: "background-color", value: withAlpha(own(layer), alphaOf(own(layer))) ?? own(layer) },
            ])
            parkedFill.drop(layers)
            invalidate()
          },
        },
        remove: {
          label: "Remove fill",
          onClick: (event) => {
            parkedFill.drop(layers)
            closeThen(event, () => write("background-color", "transparent", "Remove fill"))
          },
        },
      }),
      tokenHints(context, "fill-color", "Fill color", evidence)
    )
  }

  /*
   * The text colour, under the background, for any element with text of its
   * own. A text layer with no background is not an empty Fill: this row is
   * its fill, as in Figma.
   *
   * No `−` and no eye: CSS text always has a colour, so "remove" would have to
   * invent one, and the eye wrote `color: transparent`, which is not how a page
   * hides text (Appearance's eye and ⇧⌘H hide the element).
   */
  if (directText(element) && allText) {
    const value = computed.color
    rows.push(
      paintRow({
        id: "text",
        scope: selection.key,
        label: "Text color",
        value,
        live: true,
        binding: tokenControl(context, "text-color", "Text color", { paint: true }),
        // The id Typography's colour field carried, so focus and tests find it.
        hexId: "type.color",
        eyeSlot: true,
        onColor: (next) => write("color", next, "Set text color"),
        preview: (next) => preview([{ property: "color", value: next }]),
        alpha: {
          onPreview: (alpha) => {
            const next = withAlpha(value, alpha)
            if (next) preview([{ property: "color", value: next }])
          },
          onCommit: (alpha) => {
            const next = withAlpha(value, alpha)
            if (next) write("color", next, "Set text opacity")
            else declineOpacity(context.editor, value)
          },
        },
        remove: null,
      }),
      tokenHints(context, "text-color", "Text color")
    )
  }

  if (!rows.length) return emptyPaintSection(context, "fill", "Fill", add, [svgFill])

  return styledSection(context, "fill", "Fill", el("div", { class: "de-stack" }, [...rows, svgFill]), add)
}
