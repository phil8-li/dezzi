/**
 * Type controls, shown only for elements that render text themselves.
 *
 * A wrapper whose text lives in a child gets no type panel: editing it there
 * would set an inherited value the child may quietly override.
 *
 * Rows follow Figma's Typography section: family; weight and size; line height
 * and letter spacing; alignment with a type settings toggle that opens
 * decoration and case under it. The text color is not here: as in Figma, it is
 * the element's Fill.
 *
 * Alignment is `text-align`, one rail with its four keywords. Figma's vertical
 * text alignment has no CSS property on a block, and on flex or grid text it
 * wrote what the Auto layout pad on the same element writes, so it is not here.
 *
 * `Text style` sits at the top because it sets the four values below it.
 */

import { el, round } from "../../core/dom"
import { icon, type IconName } from "../../core/icons"
import { tokens } from "../../core/tokens"
import {
  disclosure,
  iconSegmented,
  numberField,
  propRow,
  selectField,
  textField,
  trailingToggle,
} from "./field"
import { styledSection } from "../../options/panel"
import { directText, textStyleEvidence, tokenRow } from "./token-row"
import { MIXED, mixedNumber, sectionWriters, selectedOf, sharedValue } from "./multi"
import type { InspectorSection } from "./index"

export const TYPE_SETTINGS_EXPANDER = "typography.settings"

// Figma's weight names, so the select reads `Semi Bold` rather than `600`.
const WEIGHTS = [
  ["100", "Thin"],
  ["200", "Extra Light"],
  ["300", "Light"],
  ["400", "Regular"],
  ["500", "Medium"],
  ["600", "Semi Bold"],
  ["700", "Bold"],
  ["800", "Extra Bold"],
  ["900", "Black"],
].map(([value, label]) => ({ value, label }))

interface Choice {
  /** The CSS value written, so read-back and write need no lookup table. */
  value: string
  label: string
  /** A drawn glyph, or a typed mark built per render (no DOM at module load). */
  glyph: IconName | (() => Node)
}

/*
 * Named apart from the object-align glyphs in `section-position.ts`: those move
 * a box inside its parent, these set a paragraph's rag. Justify is the fourth
 * keyword of the same property, so it sits on the same rail.
 */
const HORIZONTAL: Choice[] = [
  { value: "left", label: "Align text left", glyph: "TextAlignLeft" },
  { value: "center", label: "Align text center", glyph: "TextAlignCenter" },
  { value: "right", label: "Align text right", glyph: "TextAlignRight" },
  { value: "justify", label: "Justify text", glyph: "TextAlignJustify" },
]

/** A typed mark for a cell with no drawn glyph, the way Figma draws `AG`/`ag`. */
function mark(text: string): HTMLElement {
  return el("span", { class: "de-type-mark", "aria-hidden": "true" }, [text])
}

const DECORATION: Choice[] = [
  { value: "none", label: "No decoration", glyph: "Minus" },
  { value: "underline", label: "Underline", glyph: "Underline" },
  { value: "line-through", label: "Strikethrough", glyph: "Strikethrough" },
]

const CASE: Choice[] = [
  { value: "none", label: "As typed", glyph: "Minus" },
  { value: "uppercase", label: "Uppercase", glyph: () => mark("AG") },
  { value: "lowercase", label: "Lowercase", glyph: () => mark("ag") },
  { value: "capitalize", label: "Capitalize", glyph: () => mark("Ag") },
]

/** First family in the stack — what the user typed, not the fallback chain. */
function primaryFamily(fontFamily: string): string {
  return fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "")
}

const GENERIC_FAMILIES = new Set([
  "serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif",
  "ui-serif", "ui-monospace", "ui-rounded", "math", "emoji", "fangsong",
])

/**
 * A typed family as a developer writes it: the name, then the last generic
 * family in the element's stack, so a font that fails to load still falls back
 * to the same kind of face. The last one, not the last entry: Tailwind's sans
 * stack ends on emoji fonts after `sans-serif`. `emoji` and `math` are no face
 * for running text. A typed stack (it holds a comma) is kept as typed.
 */
function familyValue(typed: string, stack: string): string {
  const name = typed.trim()
  if (!name || name.includes(",")) return name
  const generic = stack.split(",").map((family) => family.trim().replace(/^["']|["']$/g, ""))
    .reverse().find((family) => GENERIC_FAMILIES.has(family) && family !== "emoji" && family !== "math") ?? ""
  if (!generic || generic === name.replace(/^["']|["']$/g, "")) return name
  const quoted = /^["']/.test(name) || !/[\s\d]/.test(name) ? name : `"${name}"`
  return `${quoted}, ${generic}`
}

/** `underline line-through` shows as underline: the rail holds one value. */
function decorationOf(value: string): string {
  if (value.includes("underline")) return "underline"
  if (value.includes("line-through")) return "line-through"
  return "none"
}

export const typographySection: InspectorSection = (context) => {
  const { selection, computed, invalidate } = context
  // The same predicate the `Text style` token row is gated on, so the section
  // and its row cannot disagree about whether this element has text.
  if (!directText(selection.element)) return null
  // Figma shows Typography for a multi-selection only when every layer is
  // text; a font write fanned out to a frame would land on its children.
  if (!selectedOf(context).every((entry) => directText(entry.element))) return null

  const writers = sectionWriters(context)
  const apply = (property: string, value: string) => writers.apply([{ property, value }], `Set ${property}`)
  const preview = (property: string, value: string) => writers.preview([{ property, value }])
  const commit = (property: string) => (value: string) => {
    apply(property, value)
    invalidate()
  }

  // Each read is the value every selected layer agrees on, or null for Mixed.
  const shared = <T>(read: (style: CSSStyleDeclaration) => T) => sharedValue(context, read)
  const fontSize = shared((style) => round(Number.parseFloat(style.fontSize) || 0))
  const lineHeight = shared((style) => round(Number.parseFloat(style.lineHeight)))
  const letterSpacing = shared((style) => round(Number.parseFloat(style.letterSpacing)))
  const weight = shared((style) => String(Number.parseInt(style.fontWeight, 10) || 400))
  const family = shared((style) => primaryFamily(style.fontFamily))
  const textAlign = shared((style) =>
    style.textAlign === "start" ? "left" : style.textAlign === "end" ? "right" : style.textAlign
  )
  const decoration = shared((style) => decorationOf(style.textDecorationLine || style.textDecoration || "none"))
  const textCase = shared((style) => style.textTransform || "none")
  const typeSettings = disclosure(TYPE_SETTINGS_EXPANDER)
  const settingsOpen = typeSettings.open

  /** One rail, built from a `Choice[]`. */
  const rail = (label: string, value: string | null, choices: Choice[], onCommit: (next: string) => void) =>
    iconSegmented({
      label,
      value: value ?? "",
      options: choices.map((choice) => ({
        value: choice.value,
        label: choice.label,
        glyph: typeof choice.glyph === "string" ? icon(choice.glyph, tokens.icon.action) : choice.glyph(),
      })),
      onCommit,
    })

  // A weight the ramp does not name (a token's 650, say) still reads back.
  const weights =
    weight === null || WEIGHTS.some((option) => option.value === weight)
      ? WEIGHTS
      : [...WEIGHTS, { value: weight, label: weight }]

  const familyField = textField({
    id: "type.family",
    label: "",
    title: "Font family",
    value: family ?? "",
    placeholder: family === null ? MIXED : "Inter",
    onCommit: (value) => {
      // Leaving a Mixed field empty is not a request to blank every family.
      if (family === null && !value.trim()) return
      apply("font-family", familyValue(value, computed.fontFamily))
    },
  })
  // No mark: Figma's family field carries none, so its text starts where the
  // weight select's does.
  familyField.classList.add("de-type-family")

  const textStyle = tokenRow(context, "text-style", "Text style", textStyleEvidence(selection.element, computed))

  const settings = settingsOpen
    ? [
        propRow({
          id: "type.decoration",
          caption: "Decoration",
          cells: [
            rail(
              "Decoration",
              decoration,
              DECORATION,
              commit("text-decoration-line")
            ),
          ],
        }),
        propRow({
          id: "type.case",
          caption: "Case",
          cells: [rail("Case", textCase, CASE, commit("text-transform"))],
        }),
      ]
    : []

  // A typed em means what it would in the stylesheet: a font size's em is the
  // parent's font size, and a line height's or letter spacing's is the
  // element's own. Read at commit, so it is the size the page has then.
  const emOf = (node: Element | null) => (node ? Number.parseFloat(getComputedStyle(node).fontSize) || 16 : 16)
  const parentEm = () => emOf(selection.element.parentElement)
  const ownEm = () => emOf(selection.element)

  const body = el("div", { class: "de-stack" }, [
    textStyle ? propRow({ cells: [textStyle] }) : null,
    propRow({ id: "type.family", cells: [familyField] }),
    propRow({
      id: "type.weight-size",
      cells: [
        selectField({
          id: "type.weight",
          label: "Font weight",
          value: weight ?? "",
          options: weights,
          placeholder: MIXED,
          onCommit: commit("font-weight"),
        }),
        numberField({
          id: "type.size",
          // The `Type` mark gives the size a scrub handle; the field has no
          // caption to name it.
          label: icon("Type", tokens.icon.action),
          title: "Font size",
          ...mixedNumber(fontSize),
          min: 1,
          emBase: parentEm,
          onPreview: (value) => preview("font-size", `${round(value)}px`),
          onCommit: (value) => apply("font-size", `${round(value)}px`),
        }),
      ],
    }),
    propRow({
      id: "type.spacing",
      caption: ["Line height", "Letter spacing"],
      cells: [
        numberField({
          id: "type.lineheight",
          label: icon("LineHeight", tokens.icon.action),
          title: "Line height",
          // `normal` has no number; Figma calls it Auto.
          value: lineHeight === null || Number.isNaN(lineHeight) ? null : lineHeight,
          placeholder: lineHeight === null ? MIXED : Number.isNaN(lineHeight) ? "Auto" : undefined,
          min: 0,
          emBase: ownEm,
          onPreview: (value) => preview("line-height", `${round(value)}px`),
          onCommit: (value) => apply("line-height", `${round(value)}px`),
        }),
        numberField({
          id: "type.letterspacing",
          label: icon("LetterSpacing", tokens.icon.action),
          title: "Letter spacing",
          ...mixedNumber(letterSpacing === null ? null : Number.isNaN(letterSpacing) ? 0 : letterSpacing),
          step: 0.1,
          emBase: ownEm,
          onPreview: (value) => preview("letter-spacing", `${round(value)}px`),
          onCommit: (value) => apply("letter-spacing", `${round(value)}px`),
        }),
      ],
    }),
    propRow({
      id: "type.alignment",
      caption: "Alignment",
      cells: [rail("Text alignment", textAlign, HORIZONTAL, commit("text-align"))],
      trailing: trailingToggle({
        label: "Type settings",
        glyph: icon("Settings", tokens.icon.action),
        pressed: settingsOpen,
        onClick: () => {
          typeSettings.toggle()
          invalidate()
        },
      }),
    }),
    ...settings,
  ])

  return styledSection(context, "typography", "Typography", body)
}
