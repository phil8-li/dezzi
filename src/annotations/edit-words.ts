/**
 * What an edit says, to the designer and to the agent.
 *
 * A direct edit in the Design panel becomes a note the editor writes, and that
 * note has two readers who need different things. The designer reads it in the
 * Changes tab and on its pin, so it is one plain sentence in the panel's own
 * vocabulary: "Change the corner radius to 20px (was 12px)". The agent reads it
 * in the brief, where it has to act on it, so the brief adds the exact
 * declaration, the utility class to write on a Tailwind host, and how to make
 * the change in source rather than in the browser.
 *
 * Both are built here, from the same record, so the sentence and the
 * instructions cannot describe one edit two ways.
 */

import { config } from "../core/config"
import {
  DESIGN_TOKEN_PROPERTIES,
  computedTokenMatches,
  tokenCssProperty,
  tokensForProperty,
  type DesignTokenProperty,
} from "../core/design-system"
import { knownComponentUsage } from "../core/component-usage"
import { breakpointSteps, responsiveClassBindings } from "../core/responsive"
import { appMinWidthEdges } from "../shell/app-viewport"
import { activeDesignSystem } from "../libraries/store"
import { propertyForClass, toClassUpdate } from "../core/tailwind"
import type { AnnotationTarget, EditRecord } from "./types"

/** A run of copy longer than this is cut in a sentence, never in the brief's code. */
const MAX_QUOTE = 60

/**
 * The panel's names for the properties it writes, lower-case so they sit in
 * a sentence. Figma's words where the Design tab uses them: corner radius,
 * fill, stroke. A property missing here is named as itself.
 */
const NAMES: Record<string, string> = {
  width: "width",
  height: "height",
  "min-width": "minimum width",
  "max-width": "maximum width",
  "min-height": "minimum height",
  "max-height": "maximum height",
  "aspect-ratio": "aspect ratio",
  padding: "padding",
  "padding-top": "top padding",
  "padding-right": "right padding",
  "padding-bottom": "bottom padding",
  "padding-left": "left padding",
  "padding-inline": "horizontal padding",
  "padding-block": "vertical padding",
  margin: "margin",
  "margin-top": "top margin",
  "margin-right": "right margin",
  "margin-bottom": "bottom margin",
  "margin-left": "left margin",
  // Short, so the value survives the row's one line in a 260px panel.
  gap: "gap",
  "row-gap": "row gap",
  "column-gap": "column gap",
  "border-radius": "corner radius",
  "border-top-left-radius": "top-left corner radius",
  "border-top-right-radius": "top-right corner radius",
  "border-bottom-right-radius": "bottom-right corner radius",
  "border-bottom-left-radius": "bottom-left corner radius",
  opacity: "opacity",
  background: "fill",
  "background-color": "fill color",
  "background-image": "fill image",
  color: "text color",
  "font-family": "font",
  "font-size": "font size",
  "font-weight": "font weight",
  "line-height": "line height",
  "letter-spacing": "letter spacing",
  border: "stroke",
  "border-width": "stroke width",
  "border-color": "stroke color",
  "border-style": "stroke style",
  outline: "outline",
  "box-shadow": "shadow",
  filter: "filter",
  "backdrop-filter": "background filter",
  "mix-blend-mode": "blend mode",
  rotate: "rotation",
  "z-index": "stacking order",
  position: "positioning",
  top: "top offset",
  right: "right offset",
  bottom: "bottom offset",
  left: "left offset",
  "flex-grow": "grow factor",
  "flex-shrink": "shrink factor",
  "flex-basis": "base size",
  flex: "flex sizing",
  "align-self": "alignment in its parent",
  "justify-self": "alignment in its grid cell",
  "grid-template-columns": "grid columns",
  "grid-template-rows": "grid rows",
  "object-fit": "image fit",
  "transition-duration": "transition duration",
  cursor: "cursor",
}

const FONT_WEIGHTS: Record<string, string> = {
  "100": "Thin",
  "200": "Extra Light",
  "300": "Light",
  "400": "Regular",
  normal: "Regular",
  "500": "Medium",
  "600": "Semi Bold",
  "700": "Bold",
  bold: "Bold",
  "800": "Extra Bold",
  "900": "Black",
}

/**
 * A move among siblings, as `writer.noteReorder` spells it: the note's words
 * and how the source changes. Front is the first child, the top row of the
 * Layers tree; back is the last.
 */
const MOVES: Record<string, { note: string; how: string }> = {
  front: { note: "Bring it to the front of its siblings", how: "so it is the first child of its parent" },
  forward: { note: "Bring it forward one place", how: "one place earlier, before the sibling now above it" },
  backward: { note: "Send it backward one place", how: "one place later, after the sibling now below it" },
  back: { note: "Send it to the back of its siblings", how: "so it is the last child of its parent" },
}

function moveWords(move: string): { note: string; how: string } {
  const sibling = /^before:(.+)$/.exec(move)?.[1]
  if (sibling) return { note: `Move it before ${sibling}`, how: `so it comes directly before its sibling ${sibling}` }
  return MOVES[move] ?? { note: `Move it: ${move}`, how: move }
}

/** `attribute:href` → `href`: a component prop previewed as a DOM attribute. */
export function attributeName(property: string): string | null {
  return /^attribute:(.+)$/.exec(property)?.[1] ?? null
}

export function quote(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return `“${flat.length > MAX_QUOTE ? `${flat.slice(0, MAX_QUOTE - 1)}…` : flat}”`
}

function hex(channel: number): string {
  return Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, "0").toUpperCase()
}

/** `rgb(255, 0, 102)` → `#FF0066`; `rgba(0, 0, 0, 0.3)` → `#000000 at 30%`. Anything else as written. */
function colorWords(value: string): string {
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value.trim())
  if (!rgb) return /^#[\da-f]{3,8}$/i.test(value.trim()) ? value.trim().toUpperCase() : value
  const color = `#${hex(Number(rgb[1]))}${hex(Number(rgb[2]))}${hex(Number(rgb[3]))}`
  if (rgb[4] === undefined) return color
  const alpha = rgb[4].endsWith("%") ? Number(rgb[4].slice(0, -1)) / 100 : Number(rgb[4])
  if (alpha >= 1) return color
  return alpha <= 0 ? "transparent" : `${color} at ${Math.round(alpha * 100)}%`
}

/** A value as the Design tab would show it. */
export function valueWords(property: string, value: string): string {
  if (/color$/.test(property) || property === "background" || property === "color") return colorWords(value)
  if (property === "opacity") {
    const number = Number(value)
    return Number.isFinite(number) && value.trim() !== "" ? `${Math.round(number * 100)}%` : value
  }
  if (property === "font-weight") return FONT_WEIGHTS[value] ?? value
  if (property === "rotate") return value.replace(/^(-?[\d.]+)deg$/, "$1°")
  return value
}

/** `translate(4px, -2px)` → "4px right and 2px up", or null for anything else. */
export function translateWords(value: string): string | null {
  const match = /^translate\(\s*(-?[\d.]+)px\s*(?:,\s*(-?[\d.]+)px\s*)?\)$/.exec(value.trim())
  if (!match) return null
  const x = Number(match[1])
  const y = Number(match[2] ?? 0)
  const parts = [
    x ? `${Math.abs(x)}px ${x > 0 ? "right" : "left"}` : null,
    y ? `${Math.abs(y)}px ${y > 0 ? "down" : "up"}` : null,
  ].filter(Boolean)
  return parts.length ? parts.join(" and ") : null
}

function classList(value: string): string[] {
  return value.split(/\s+/).filter(Boolean)
}

function classDiff(edit: EditRecord): { added: string[]; removed: string[] } {
  const before = new Set(classList(edit.from))
  const after = new Set(classList(edit.to))
  return {
    added: [...after].filter((name) => !before.has(name)),
    removed: [...before].filter((name) => !after.has(name)),
  }
}

const NOT_SET = new Set(["", "none", "normal", "auto", "initial", "unset"])

/** One sentence for a CSS property change, in the panel's vocabulary. */
function styleSentence(property: string, from: string, to: string): string {
  if (property === "display") {
    if (to === "none") return "Hide this element"
    if (from === "none") return "Show this element"
    const flex = (value: string) => value === "flex" || value === "inline-flex"
    if (flex(to) && !flex(from)) return "Add auto layout"
    if (flex(from) && !flex(to) && to !== "grid") return "Remove auto layout"
    if (to === "grid" || to === "inline-grid") return "Lay out its children in a grid"
  }
  if (property === "visibility") return to === "hidden" ? "Hide this element, keeping its space" : "Show this element"
  if (property === "flex-direction") {
    if (to === "column") return "Stack its items vertically"
    if (to === "row") return "Lay out its items in a row"
    if (to === "column-reverse") return "Stack its items vertically, last first"
    if (to === "row-reverse") return "Lay out its items in a row, last first"
  }
  if (property === "flex-wrap") return to === "nowrap" ? "Keep its items on one line" : "Wrap its items onto new lines"
  if (property === "overflow") {
    if (to === "hidden" || to === "clip") return "Clip its content"
    if (to === "visible") return "Stop clipping its content"
    if (to === "auto" || to === "scroll") return "Let its content scroll"
  }
  if (property === "justify-content") {
    if (to === "space-between") return "Space its items apart (auto gap)"
    if (to === "center") return "Center its items along the layout"
    if (to === "flex-start" || to === "start") return "Pack its items at the start"
    if (to === "flex-end" || to === "end") return "Pack its items at the end"
  }
  if (property === "align-items") {
    if (to === "center") return "Center its items across the layout"
    if (to === "flex-start" || to === "start") return "Align its items to the start"
    if (to === "flex-end" || to === "end") return "Align its items to the end"
    if (to === "stretch") return "Stretch its items across the layout"
    if (to === "baseline") return "Align its items on the text baseline"
  }
  if (property === "text-align") {
    if (to === "center") return "Center the text"
    if (to === "left" || to === "start") return "Align the text left"
    if (to === "right" || to === "end") return "Align the text right"
    if (to === "justify") return "Justify the text"
  }
  if (property === "text-transform") {
    if (to === "uppercase") return "Make the text uppercase"
    if (to === "lowercase") return "Make the text lowercase"
    if (to === "capitalize") return "Capitalize each word"
    if (to === "none") return "Show the text as typed, with no case change"
  }
  if (property === "font-style") return to === "italic" ? "Make the text italic" : "Make the text upright, not italic"
  if (property === "text-decoration-line" || property === "text-decoration") {
    if (to.includes("underline")) return "Underline the text"
    if (to.includes("line-through")) return "Strike through the text"
    if (to === "none") return "Remove the text decoration"
  }
  if (property === "scale") {
    if (to === "-1 1") return "Flip it horizontally"
    if (to === "1 -1") return "Flip it vertically"
    if (to === "-1 -1") return "Flip it horizontally and vertically"
  }
  if (property === "transform") {
    const moved = translateWords(to)
    if (moved && NOT_SET.has(from)) return `Move it ${moved}`
    if (to === "none" || !to) return "Remove its transform"
  }
  if (property === "filter" || property === "backdrop-filter") {
    // A lone blur is what the Effects section writes: say it in its words.
    const blur = (value: string) => (NOT_SET.has(value) ? "" : /^blur\(([^()]+)\)$/.exec(value.trim())?.[1] ?? null)
    const before = blur(from)
    const after = blur(to)
    if (before !== null && after !== null) {
      const name = property === "filter" ? "layer blur" : "background blur"
      if (!after) return `Remove the ${name}`
      return before ? `Change the ${name} to ${after} (was ${before})` : `Add a ${name} of ${after}`
    }
  }
  if (property === "box-shadow") {
    if (NOT_SET.has(to)) return "Remove the shadow"
    if (NOT_SET.has(from)) return `Add a shadow: ${to}`
  }

  const name = NAMES[property] ?? property
  if (!to) return `Remove the ${name}${from ? ` (was ${valueWords(property, from)})` : ""}`
  if (!from) return `Set the ${name} to ${valueWords(property, to)}`
  return `Change the ${name} to ${valueWords(property, to)} (was ${valueWords(property, from)})`
}

/**
 * The note the editor writes for an edit: one plain sentence for the designer.
 *
 * Shown on the row in the Changes tab, on the pin, and as the `**Change:**`
 * line of the brief.
 */
export function editNoteText(edit: EditRecord): string {
  if (edit.property === "remove") return "Delete this element"
  if (edit.property === "reorder") return moveWords(edit.to).note
  if (edit.property === "text") {
    return edit.from ? `Change the text to ${quote(edit.to)} (was ${quote(edit.from)})` : `Set the text to ${quote(edit.to)}`
  }
  if (edit.property === "icon") {
    return edit.from ? `Swap the icon to ${edit.to} (was ${edit.from})` : `Swap the icon to ${edit.to}`
  }
  if (edit.property === "class") {
    const { added, removed } = classDiff(edit)
    if (added.length === 1 && removed.length === 1) return `Replace the class ${removed[0]} with ${added[0]}`
    const parts = [
      added.length ? `add ${added.join(" ")}` : null,
      removed.length ? `remove ${removed.join(" ")}` : null,
    ].filter(Boolean)
    if (!parts.length) return "Reorder its classes"
    return `Change its classes: ${parts.join(", ")}`
  }
  /*
   * A bound token is named in place of its value: the name is what the
   * designer picked, and the value the writer previewed is a `var()` nobody
   * reads. Kept to the generic sentence's shape, so the new value stays early.
   */
  if (edit.token && edit.to) {
    const name = NAMES[edit.property] ?? edit.property
    return edit.from
      ? `Change the ${name} to ${edit.token.name} (was ${valueWords(edit.property, edit.from)})`
      : `Set the ${name} to ${edit.token.name}`
  }
  const attribute = attributeName(edit.property)
  if (attribute) {
    if (!edit.to) return `Remove the ${attribute} prop`
    return edit.from
      ? `Change the ${attribute} prop to ${edit.to} (was ${edit.from})`
      : `Set the ${attribute} prop to ${edit.to}`
  }
  return styleSentence(edit.property, edit.from, edit.to)
}

/**
 * The utility class Tailwind would write for a declaration, or null.
 *
 * The same translator the old Apply used, so the class named in the brief is
 * the one that compiles to the previewed value.
 */
export function utilityFor(property: string, value: string): string | null {
  if (!value) return null
  let update: ReturnType<typeof toClassUpdate>
  try {
    update = toClassUpdate(property, value)
  } catch {
    return null
  }
  if (!update) return null
  if (update.standalone) return update.tailwindToken ?? update.tailwindPrefix
  if (update.tailwindToken) return withToken(update.tailwindPrefix, update.tailwindToken)
  return `${update.tailwindPrefix}-[${update.value}]`
}

/**
 * `mt` + `2` is `mt-2`; `mt` + `-2` is `-mt-2`, not `mt--2`. `tailwind.ts`
 * hands back a negative spacing step as a signed token, and Tailwind writes the
 * sign before the stem — after any variant, so `md:mt` + `-2` is `md:-mt-2`.
 */
function withToken(prefix: string, token: string): string {
  if (!token.startsWith("-")) return `${prefix}-${token}`
  const cut = prefix.lastIndexOf(":") + 1
  return `${prefix.slice(0, cut)}-${prefix.slice(cut)}-${token.slice(1)}`
}

/** The classes on the element, as it was before the edit, that set this property. */
function classesSetting(edit: EditRecord, property: string): string[] {
  return classList(edit.target?.className ?? "").filter((name) => {
    try {
      return propertyForClass(name) === property
    } catch {
      return false
    }
  })
}

/** `src/a.tsx:12`, the way the brief prints a place. */
function placeLabel(file: string, line: number | null | undefined): string {
  return line ? `${file}:${line}` : file
}

/**
 * Where the change belongs, as the end of an "Edit …" sentence.
 *
 * With an owner (React told the editor whose JSX wrote the element) the
 * sentence names that component, and the file when the locator was sure of
 * it. Without one it says what it always said, naming the nearest component.
 */
function where(edit: EditRecord): string {
  const target = edit.target
  const owner = target?.owner
  if (owner) {
    const exact = target?.sourceConfidence === "exact" && target.filePath
    return exact
      ? `the JSX of <${owner}> that renders this element, in \`${placeLabel(target.filePath as string, target.lineNumber)}\``
      : `the JSX of <${owner}> that renders this element`
  }
  const component = target?.componentName
  return component ? `the JSX or template of <${component}> that renders this element` : "the source that renders this element"
}

/**
 * What the agent needs to know besides `where`: that the element is a child
 * passed into another component (so that component is NOT the place), and the
 * ranked guesses when the file is not certain.
 */
function whereNotes(edit: EditRecord): string[] {
  const target = edit.target
  const owner = target?.owner
  const lines: string[] = []
  const nearest = target?.componentName
  if (owner && nearest && nearest !== owner) {
    lines.push(`<${owner}> passes this element into <${nearest}>. Change it where <${owner}> writes it, not in <${nearest}>, which other elements share.`)
  }
  if (target?.sourceConfidence === "likely" && !target.filePath) {
    const places = (target.sourceCandidates ?? []).slice(0, 3).map((candidate) => `\`${placeLabel(candidate.file, candidate.line)}\``)
    if (places.length === 1) lines.push(`It is probably at ${places[0]}; check before you edit.`)
    else if (places.length) lines.push(`It is probably at one of ${places.join(", ")}; check which one before you edit.`)
  }
  return lines
}

/**
 * The line that says the nearest component is shared, or null.
 *
 * Read from the count the Changes tab row already asked for, never fetched
 * here: a brief is not worth a wait on a walk of the project, and a count
 * nobody has yet says nothing rather than "not shared". Skipped when the owner
 * is another component, because the owner line already sends the agent there.
 */
function sharedComponentLine(edit: EditRecord): string | null {
  const target = edit.target
  const nearest = target?.componentName
  if (!nearest) return null
  if (target?.owner && target.owner !== nearest) return null
  const usage = knownComponentUsage(nearest)
  if (!usage || usage.refused || usage.count <= 1) return null
  const count = `${usage.truncated ? "at least " : ""}${usage.count}`
  // The owner chain runs innermost first: past the component itself is the
  // one whose JSX renders this use of it.
  const user = (target?.owners ?? []).slice(1).find((name) => name && name !== nearest)
  return `<${nearest}> is rendered in ${count} places. Changing it in <${nearest}> changes all of them; if the note is about this one use, change it ${
    user ? `where <${user}> renders it` : "where this one is rendered"
  }.`
}

/**
 * The breakpoint a note or an edit was made below, or null.
 *
 * Only below a breakpoint that means something here, and it names the
 * narrowest such step above the width: the first width where the layout may
 * differ, so a change meant for this size alone stops there. The steps are the
 * ones the project documents and the ones this element's own classes switch at
 * (`md:flex-row`): a base class under `lg:pb-6` holds only below `lg`, whatever
 * the project documents. Every step of the default scale would be wallpaper: a
 * 1440px window is below `2xl`, so nearly every edit would say it, and a line
 * on every edit is a line the agent learns to skip.
 *
 * Breakpoints are min-width (Tailwind's `md:` is 768px and up), so a change
 * for the narrow size alone is the base value with the old one kept from the
 * step up. "Write it for that breakpoint" read as `md:pb-4`, the opposite range.
 */
export function widthStep(made: WidthMade): { width: number; label: string; px: number } | null {
  const width = made.pageWidth
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return null
  const steps = breakpointSteps().filter((step) => Number.isFinite(step.px))
  const used = new Set(
    responsiveClassBindings(classList(made.target?.className ?? ""))
      .filter((binding) => binding.context === "viewport")
      .map((binding) => binding.breakpoint)
  )
  const above = steps
    .filter((step) => step.documented || used.has(step.name))
    .filter((step) => step.px > width)
    .sort((a, b) => a.px - b.px)[0]
  if (above) return { width: Math.round(width), label: `\`${above.name}\``, px: above.px }
  // No catalog (Angular, plain CSS: no documented step, and the default scale
  // is Tailwind's, not theirs): the app's own nearest min-width edge above the
  // width, named by its pixels. Never on Tailwind, whose sheet holds a rule at
  // every step and would make the line wallpaper.
  const edge = steps.some((step) => step.documented) || usesTailwind() ? undefined : appMinWidthEdges().find((px) => px > width)
  return edge ? { width: Math.round(width), label: `${edge}px`, px: edge } : null
}

/** What a note or an edit carries that says the width it was made at. */
export interface WidthMade {
  pageWidth?: number
  target: AnnotationTarget | null
}

/** The width sentence for a note or an edit, or null (see `widthStep`). */
export function widthLine(made: WidthMade): string | null {
  const step = widthStep(made)
  if (!step) return null
  const below = step.label === `${step.px}px` ? step.label : `${step.label} (${step.px}px)`
  return `Made at ${step.width}px wide, below ${below}. If it is for narrow screens only, keep the current value from ${step.label} up.`
}

/** The compact brief's short form of `widthLine`: " (at 390px, below `md`)", or "". */
export function widthPhrase(made: WidthMade): string {
  const step = widthStep(made)
  return step ? ` (at ${step.width}px, below ${step.label})` : ""
}

/**
 * Whether the page under the editor runs Tailwind, for a host the server
 * could not tell from its files. A CDN build leaves its script tag, and every
 * Tailwind build sets its `--tw-*` variables on the root through its base
 * layer. Asked once per page: a stylesheet does not stop being Tailwind.
 */
let tailwindOnPage: boolean | null = null
function pageShowsTailwind(): boolean {
  if (tailwindOnPage !== null) return tailwindOnPage
  tailwindOnPage = false
  try {
    if (document.querySelector('script[src*="tailwindcss"]')) tailwindOnPage = true
    else {
      const root = getComputedStyle(document.documentElement)
      tailwindOnPage = ["--tw-ring-offset-width", "--tw-border-spacing-x", "--tw-translate-x"].some(
        (name) => root.getPropertyValue(name).trim() !== ""
      )
    }
  } catch {
    tailwindOnPage = false
  }
  return tailwindOnPage
}

function usesTailwind(): boolean {
  return Boolean(config.host.tailwind) || pageShowsTailwind()
}

/**
 * How to write a change the designer bound to a design token: name the token
 * and ask for it the way the project writes it, not for its literal.
 */
function tokenInstructions(edit: EditRecord, token: NonNullable<EditRecord["token"]>): string[] {
  const { property, from } = edit
  const spelled = [token.cssVar ? `\`${token.cssVar}\`` : null, token.value || null].filter(Boolean).join(", ")
  const lines = [
    from
      ? `Set \`${property}\` on this element to the design token ${token.name}. It is \`${from}\` now.`
      : `Set \`${property}\` on this element to the design token ${token.name}. It is not set now.`,
    `The designer picked the token ${token.name}${spelled ? ` (${spelled})` : ""}. Use that token the way this project writes it${
      token.cssVar ? `, as its utility class or \`var(${token.cssVar})\`` : ""
    }, not the literal value.`,
  ]
  if (token.utility) lines.push(`Its utility class is \`${token.utility}\`.`)
  return lines
}

/** What the token line calls the catalog group an axis binds to. */
function tokenGroup(axis: DesignTokenProperty): string {
  if (axis.startsWith("corner-radius")) return "corner radius"
  if (/^(gap|row-gap|column-gap|padding|margin)/.test(axis)) return "spacing"
  if (axis === "shadow") return "shadow"
  if (axis === "motion-duration") return "motion"
  return "color"
}

/** The catalog axis that writes this CSS property, or null when none does. */
function tokenAxis(property: string): DesignTokenProperty | null {
  // Text styles and icon sizes write several declarations; one of them alone
  // (`font-size`, `width`) is not that token.
  const axis = DESIGN_TOKEN_PROPERTIES.find(
    (candidate) => candidate !== "text-style" && candidate !== "icon-size" && tokenCssProperty(candidate) === property
  )
  return axis ?? null
}

/** A token as the brief names it: radius/lg (`--radius-lg`). */
function tokenLabel(token: { name: string; cssVar?: string | null }): string {
  return `${token.name}${token.cssVar ? ` (\`${token.cssVar}\`)` : ""}`
}

/** `a`, `a and b`, `a, b and c`. */
function listWords(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
}

/**
 * The line that names the design tokens equal to a raw value, or null.
 *
 * One equal token is named as the one to use. Several are all named and none
 * is chosen: two tokens with one value (`space/4` and `gap/md`) mean different
 * things, and the catalog cannot tell which role this element plays, so the
 * line used to name whichever came first and an agent took it as the answer.
 */
function matchedTokenLine(
  axis: DesignTokenProperty,
  value: string,
  registry: ReturnType<typeof activeDesignSystem>,
  raw = false
): string | null {
  const byName = new Map(computedTokenMatches(axis, value, registry).map((match) => [match.token.name, match.token]))
  const matches = [...byName.values()]
  if (!matches.length) return null
  if (matches.length === 1) {
    return `The design token ${tokenLabel(matches[0])} has this value. Use it in place of the ${raw ? "raw" : "arbitrary"} value.`
  }
  return `Design tokens ${listWords(matches.map(tokenLabel))} have this value. Use the one that fits this element's role.`
}

/**
 * The line that sends an agent to the project's tokens for an arbitrary value,
 * or null.
 *
 * It used to be said for every arbitrary value, whether the project had tokens
 * or not, and an agent told to look went looking: measured at 102 s against
 * 120 s on one send. Now it is said only when DesignLayer knows tokens on this
 * axis, and it says where: the tokens that have this value when any do, else
 * the design system's name and how its tokens are written. `matchedOnly` is a
 * host the generic line already sent to its own styling: there only an equal
 * token is worth a line.
 */
function tokenHint(property: string, value: string, matchedOnly = false): string | null {
  const axis = tokenAxis(property)
  if (!axis) return null
  const registry = activeDesignSystem()
  const tokens = tokensForProperty(axis, registry)
  if (!tokens.length) return null
  // "Arbitrary value" is Tailwind's word (`gap-[18px]`); a stylesheet host
  // has a raw value and no arbitrary class.
  const matched = matchedTokenLine(axis, value, registry, matchedOnly)
  if (matched || matchedOnly) return matched
  const group = tokenGroup(axis)
  const where = registry.name ? `the ${registry.name} design system` : "this project's design system"
  const written = tokens.flatMap((token) => (token.cssVar ? [`\`${token.cssVar}\``] : [])).slice(0, 2)
  return `${where[0].toUpperCase()}${where.slice(1)} has ${group} tokens${
    written.length ? `, written as ${written.join(", ")}` : ""
  }. If one of them has this value, use it in place of the arbitrary value.`
}

/** How to write a CSS change in this project's styling, as bullet lines. */
function styleInstructions(edit: EditRecord): string[] {
  const { property, from, to } = edit
  if (edit.token && to) return tokenInstructions(edit, edit.token)
  const lines: string[] = []
  if (!to) lines.push(`Remove \`${property}\` from this element. It is \`${from}\` now.`)
  else if (!from) lines.push(`Set \`${property}: ${to}\` on this element. It is not set now.`)
  else lines.push(`Set \`${property}: ${to}\` on this element. It is \`${from}\` now.`)

  if (property === "transform" && translateWords(to)) {
    lines.push(
      `The designer dragged it ${translateWords(to)}. Get it there through the layout: margin, gap, padding, alignment or position. Do not leave a transform behind.`
    )
    return lines
  }

  if (property.startsWith("margin") && to === "auto") {
    lines.push("`auto` takes the free space on that side; with `auto` on both sides the element is centered. Write the keyword, not a pixel value.")
  } else if (property.startsWith("margin") && to.startsWith("-")) {
    lines.push("A negative margin pulls the element over its neighbor. Keep it negative; do not swap it for a transform or a position offset.")
  }

  if (usesTailwind()) {
    const next = utilityFor(property, to)
    const current = classesSetting(edit, property)
    // A named step (`pb-4`) means 16px only on the default scale. When the
    // class there now is not the default scale's name for the value it gives
    // (`rounded-soft` for 16px), the theme has its own scale, which this
    // cannot read: name the class to replace and leave the new name to the
    // agent. An arbitrary value (`rounded-[20px]`) is the same on any scale.
    const before = from ? utilityFor(property, from) : null
    const ownScale = Boolean(next && current.length && !next.includes("[") && before && !current.includes(before))
    if (next && current.length && ownScale) {
      lines.push(
        `Tailwind: replace ${current.map((name) => `\`${name}\``).join(" ")} with this project's class for \`${to}\`. Its theme does not use the default scale, so \`${next}\` may not be ${to} here.`
      )
    } else if (next && current.length) {
      lines.push(`Tailwind: replace ${current.map((name) => `\`${name}\``).join(" ")} with \`${next}\`.`)
    } else if (next) {
      lines.push(`Tailwind: add \`${next}\`.`)
    } else if (!to && current.length) {
      lines.push(`Tailwind: remove ${current.map((name) => `\`${name}\``).join(" ")}.`)
    }
    const hint = next?.includes("[") ? tokenHint(property, to) : null
    if (hint) lines.push(hint)
  } else {
    lines.push("Write it the way this project already styles the element (its stylesheet, class or token), not as an inline style.")
    const hint = to ? tokenHint(property, to, true) : null
    if (hint) lines.push(hint)
  }
  return lines
}

/**
 * What the agent has to do for one edit, as markdown bullet lines.
 *
 * Exact where the sentence is friendly: the property and both values in code,
 * the class to write on a Tailwind host, and where the change belongs.
 */
export function editInstructions(edit: EditRecord): string[] {
  const shared = sharedComponentLine(edit)
  const narrow = widthLine(edit)
  const place = [`Edit ${where(edit)}.`, ...whereNotes(edit), ...(shared ? [shared] : [])]
  if (edit.property === "remove") {
    return [
      `Delete this element from ${where(edit)}.`,
      "Remove any import, handler or state its removal leaves unused.",
      ...whereNotes(edit),
      ...(shared ? [shared] : []),
    ]
  }
  if (edit.property === "reorder") {
    return [
      `Move this element in the source ${moveWords(edit.to).how}.`,
      "Change the order of the elements, not z-index or the CSS order property.",
      ...place,
    ]
  }
  if (edit.property === "text") {
    const sources = (edit.target?.textSources ?? []).map((source) => `\`${placeLabel(source.file, source.line)}\``)
    return [
      `Replace the text “${edit.from}” with “${edit.to}”.`,
      ...(sources.length === 1
        ? [`The text is written at ${sources[0]}. Change it there.`]
        : sources.length
          ? [`The text is written in more than one place: ${sources.join(", ")}. Change the one this element shows.`]
          : []),
      "If the copy comes from a prop, a variable, a translation file or a CMS, change it there. Keep the markup around it.",
      ...(edit.target?.owner ? [`The element is written in <${edit.target.owner}>${edit.target.sourceConfidence === "exact" && edit.target.filePath ? `, at \`${placeLabel(edit.target.filePath, edit.target.lineNumber)}\`` : ""}.`] : []),
      ...(shared ? [shared] : []),
    ]
  }
  if (edit.property === "icon") {
    return [`Swap the icon \`${edit.from || "unknown"}\` for \`${edit.to}\`, from the icon set the project already uses.`, ...place]
  }
  if (edit.property === "class") {
    const { added, removed } = classDiff(edit)
    return [
      `Make this element's class attribute \`${edit.to}\`. It is \`${edit.from || "empty"}\` now.`,
      ...(added.length ? [`Add: ${added.map((name) => `\`${name}\``).join(" ")}.`] : []),
      ...(removed.length ? [`Remove: ${removed.map((name) => `\`${name}\``).join(" ")}.`] : []),
      // A class with a viewport prefix already names its range; the line
      // would tell the agent the edit may be for the narrow size only.
      ...(narrow && !responsiveClassBindings([...added, ...removed]).some((binding) => binding.context === "viewport") ? [narrow] : []),
      ...place,
    ]
  }
  const attribute = attributeName(edit.property)
  if (attribute) {
    return [
      edit.to
        ? `Pass \`${attribute}="${edit.to}"\` where this component is used${edit.from ? ` (it is \`${edit.from}\` now)` : ""}.`
        : `Stop passing \`${attribute}\` where this component is used.`,
      `Edit ${where(edit)}.`,
      ...whereNotes(edit),
    ]
  }
  return [...styleInstructions(edit), ...(narrow ? [narrow] : []), ...place]
}
