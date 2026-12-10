/**
 * Binding one CSS property to a design-system token, as a control any section
 * can drop into a group it already owns.
 *
 * ## Why this is a module and not a section any more
 *
 * It was a section: `Design system`, a stack of thirty labelled pickers — fill
 * colour, text colour, text style, corner radius, shadow, gap, padding — sitting
 * between Component and Position. Every row in it named a CSS property that
 * some OTHER section of the inspector already had a control for, so the panel
 * asked the same question twice in two places and answered it in two different
 * shapes. A designer changing the text colour of a heading met `Text color` in
 * one section and `Color` in another, thirty rows apart, both showing
 * `#1b2e5d`, neither mentioning the other. Which one wrote a token and which
 * one wrote a literal was not discoverable from either.
 *
 * That is the whole reason the section is gone. A token is not a category of
 * design decision — it is an ANSWER to the question a control already asks, and
 * Figma treats it exactly so: the paint row shows the style's name where the hex
 * would be, the type block shows the text style above the size and weight, and
 * there is no "design system" panel anywhere, because every panel is one.
 *
 * So the machinery moved here and the rows moved out, each into the section that
 * owns its property:
 *
 *   fill-color, svg-fill                       -> Fill
 *   text-color, text-style                     -> Typography
 *   stroke-color, ring-color, outline-color,
 *   svg-stroke                                 -> Stroke
 *   corner-radius (+ the four corners)         -> Appearance
 *   shadow, motion-duration                    -> Effects
 *   gap (+ row and column gap)                 -> Layout
 *   padding, margin (four sides each)          -> Layout's Spacing box
 *   icon-size                                  -> Icon
 *
 * Nothing about WHAT a row does changed in the move. The matching, the
 * uncertainty hint, the inert-token hint, the custom raw value and the
 * `stocked` rule are the same code, called from a different place.
 *
 * ## The two shapes, and when to use which
 *
 * `tokenRow` is the captioned block the old section drew: a title, the field,
 * and the hints under it. A section reaches for it when the axis has no control
 * of its own — `margin`, a ring colour, a motion duration.
 *
 * `tokenControl` is the bare field, for the case that matters more: a section
 * that ALREADY draws this property folds the binding into its own row, so there
 * is one control rather than two. Fill's paint row puts it where the hex text
 * was; Typography's Color group puts it beside the swatch. When a token is
 * bound the field reads its name, and when none is it reads the plain value —
 * which is the string the control it replaced was showing anyway.
 *
 * Both answer `null` when the design system stocks NO token for the axis, and
 * that is what keeps a project with three colours from growing eight empty
 * pickers. A caller must treat null as "draw your own control and nothing
 * else", which is why every call site passes the result through `el()`'s
 * null-skipping children rather than testing it.
 */

import type { DesignSystemToken } from "../../core/config"
import {
  arbitraryLiteral,
  authoredTokenMatches,
  computedTokenMatches,
  extractCssVarNames,
  landedValue,
  normalizedCssValue,
  plainValue,
  primaryFontFamily,
  textStyleSignature,
  tokenCssProperty,
  tokenDetail,
  tokenDisplayName,
  tokenNameParts,
  tokenPreviewKind,
  tokenStyleWrites,
  tokenSwatchCss,
  type TokenStyleWrite,
  tokensForProperty,
  type DesignSystemMatch,
  type DesignTokenProperty,
} from "../../core/design-system"
import { el } from "../../core/dom"
import { colorText } from "../../core/color-math"
import { activeDesignSystem } from "../../libraries/store"
import type { Selection } from "../../core/types"
import type { StyleWrite } from "../../core/writer"
import type { EditToken } from "../../annotations/types"
import { group, type FieldToken } from "./field"
import { toggleTokenList, tokenField, type TokenChoice, type TokenPreview } from "./token-picker"
import { selectionFor } from "../../core/context"
import { MIXED, computedOf, selectedOf } from "./multi"
import type { SectionContext } from "./index"

export const SIDES = ["top", "right", "bottom", "left"] as const
export const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"] as const

/** Tailwind v4's registered initial for `--tw-ring-shadow`: present, but not a ring. */
const RING_SHADOW_NONE = "0 0 #0000"

/**
 * Why a token this row lists is offered but inert. The engine only knows "no
 * writes"; the sentence belongs here, before the click, because a toast
 * afterwards is how a designer ends up trying all nine springs one at a time.
 * Worded as a design fact — a bounce that cannot arrive — rather than as the
 * mechanism, which is the machine's business and not the designer's.
 */
const UNWRITABLE_REASON: Partial<Record<DesignTokenProperty, string>> = {
  "motion-duration": "only a spring with no bounce arrives intact",
}

/**
 * The three axes with no honest raw form, so their picker offers none.
 *
 * `text-style` is four declarations and `icon-size` is two: one typed string
 * cannot say which of them it is, and a field that quietly wrote only the first
 * would ship half a style while reporting success. `motion-duration` is the
 * sharper case — it deliberately refuses seven of its nine tokens, because a
 * spring that bounces cannot survive the trip into `transition-duration`, and a
 * typed number there is exactly the bypass that honesty exists to prevent.
 * Everything else is a single declaration, which is what a typed value is.
 */
const NO_RAW_FORM = new Set<DesignTokenProperty>(["text-style", "icon-size", "motion-duration"])

/** Computed style reports no value for a shorthand, so these read back from their parts. */
const LONGHANDS: Partial<Record<DesignTokenProperty, readonly string[]>> = {
  "corner-radius": CORNERS.map((corner) => `border-${corner}-radius`),
  padding: SIDES.map((side) => `padding-${side}`),
  margin: SIDES.map((side) => `margin-${side}`),
}

interface RowSpec {
  property: DesignTokenProperty
  label: string
  target: Selection
  inlineValue: string
  computedValue: string
  /** The target's computed style, read once per row and shared by every match. */
  style: CSSStyleDeclaration
}

/**
 * The shape a hand-typed value takes on this axis.
 *
 * Shown in the empty field rather than said in prose: the picker's own rule is
 * that nothing code-shaped reaches the screen as text, and an example a
 * designer overwrites the moment they type is not text they have to read.
 */
function customPlaceholder(property: DesignTokenProperty): string {
  if (tokenPreviewKind(property) === "color") return "#0a0a0a"
  if (property === "shadow") return "0 1px 2px #00000033"
  return "12px"
}

export function directText(element: Element): boolean {
  return Array.from(element.childNodes).some(
    (node) => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim())
  )
}

function uniform(values: string[]): string | null {
  return values.every((value) => value === values[0]) ? values[0] : null
}

function number(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function hasUtility(element: Element, stem: string): boolean {
  return Array.from(element.classList).some((name) => new RegExp(`^${stem}(?:-|$)`).test(name))
}

/**
 * An icon-only host edits its `<svg>`: `fill` and `stroke` paint nothing on the
 * `<button>` around a glyph. Selecting the icon directly is the other way in,
 * and both arrive at the same target because both are a `LayerElement`.
 */
function iconTarget(context: SectionContext): Selection | null {
  const element = context.selection.element
  const children = Array.from(element.children)
  const svg = children.length === 1 && children[0] instanceof SVGSVGElement ? children[0] : null
  return svg && !directText(element) ? selectionFor(context.editor, svg) : null
}

/** `fill`/`stroke` paint nothing on an HTML box, so those rows need a real SVG. */
export function svgTarget(context: SectionContext): Selection | null {
  if (context.selection.element.closest("svg")) return context.selection
  const icon = iconTarget(context)
  return icon && icon.element instanceof SVGElement ? icon : null
}

function specFor(
  property: DesignTokenProperty,
  label: string,
  target: Selection,
  style: CSSStyleDeclaration
): RowSpec {
  const css = tokenCssProperty(property)
  const parts = LONGHANDS[property]
  const value = parts
    ? uniform(parts.map((name) => style.getPropertyValue(name).trim()))
    : style.getPropertyValue(css).trim()
  return {
    property,
    label,
    target,
    inlineValue: target.element.style.getPropertyValue(css),
    computedValue: value ?? "mixed",
    style,
  }
}

/**
 * The value this row reports the element to have.
 *
 * The element's own inline declaration first; the computed value only when
 * there is none. Computed is a race this row loses. `transition-colors` sits on
 * nearly every interactive component in a Tailwind app, so the render that
 * follows a write still computes the colour the element is transitioning FROM —
 * measured `rgb(37, 41, 46)` in the very render whose inline style already read
 * `rgb(255, 0, 102)` — and a value one step stale matches the token that was
 * bound before the edit. That is how a hand-typed colour went on reading back as
 * `Background/Secondary` while the button in front of it was already pink.
 *
 * An inline declaration is also the truer answer once it exists: it is not
 * interpolated, and it is what the cascade settles on.
 *
 * `text-style` is exempt. Its `inlineValue` is four declarations joined for the
 * authored matcher, not a value, and its computed form is a signature built on
 * purpose.
 */
function reportedValue(spec: RowSpec): string {
  if (spec.property === "text-style") return spec.computedValue
  return spec.inlineValue.trim() || spec.computedValue
}

function matchFor(spec: RowSpec): DesignSystemMatch[] {
  const classes = Array.from(spec.target.element.classList)
  const authored = authoredTokenMatches(spec.property, spec.inlineValue, classes)
  if (authored.length) return authored
  return computedMatches(spec, reportedValue(spec))
}

function computedMatches(spec: RowSpec, value: string): DesignSystemMatch[] {
  // One style read for the row, not one per token variable: the declaration is
  // live, and every variable on the axis is read off the same element.
  //
  // Against the MERGED catalog, like the authored match above and the picker
  // below it. Matching the host's catalog alone left an enabled library's
  // token listed as an option while the closed field, sitting on exactly its
  // value through a plain class or Angular CSS, read back as a raw colour.
  const style = spec.style
  return computedTokenMatches(
    spec.property,
    value,
    activeDesignSystem(),
    (variable) => {
      const raw = style.getPropertyValue(variable).trim()
      return raw ? normalizedCssValue(spec.property, raw) : ""
    },
    // A token's own literal, spelled the way the browser computes it: a
    // library's `#9dd2ff` against a computed `rgb(157, 210, 255)` never matched,
    // so an element painted with a library colour in a page that does not
    // declare the library's variables read back as a bare hex.
    (literal) => normalizedCssValue(spec.property, literal)
  )
}

/**
 * A value no field flags, even when a token holds it: a zero, a reset or a
 * keyword. Otherwise every `margin: 0` on the page reads as off-system.
 */
const NEVER_MATCHES =
  /^(?:(?:-?0(?:\.0+)?[a-z%]*)(?:\s+-?0(?:\.0+)?[a-z%]*)*|none|transparent|auto|normal|inherit|initial|unset|revert|revert-layer|currentcolor|#0000|#00000000|rgba\(0,\s*0,\s*0,\s*0\))$/i

/** Any colour with a zero alpha, in the comma or the slash syntax: `rgb(0 0 0 / 0)` is transparent too. */
const ZERO_ALPHA = /(?:\/\s*|,[^,]*,[^,]*,\s*)0(?:\.0+)?%?\s*\)$/

/**
 * The literal that proves this value is typed in rather than taken from the
 * system, or null when nothing proves it: an inline value or an arbitrary
 * class (`p-[16px]`), never a `var()`. A plain utility on the axis is a doubt,
 * not a literal, and so is a stylesheet rule: the editor does not walk the
 * cascade, so it cannot tell a rule's literal from one a later rule overrides.
 */
function rawLiteral(spec: RowSpec): string | null {
  const inline = spec.inlineValue.trim()
  if (inline) return inline.includes("var(") ? null : inline
  return arbitraryLiteral(spec.property, Array.from(spec.target.element.classList)) ?? null
}

/**
 * The token this raw value equals, when that is certain: Scootch's "matches".
 *
 * Every doubt answers null and the field keeps its old look, because a value
 * marked off-system that is in fact bound is worse than a mark that is missing.
 * So: no authored binding, exactly one exact computed match, a literal that
 * proves the value is typed in, neither a zero nor a reset, and that literal
 * itself equal to the same one token.
 */
function matchedToken(spec: RowSpec, found?: DesignSystemMatch[]): DesignSystemToken | null {
  if (NO_RAW_FORM.has(spec.property)) return null
  const literal = rawLiteral(spec)
  if (!literal || [literal, reportedValue(spec).trim()].some((value) => NEVER_MATCHES.test(value) || ZERO_ALPHA.test(value))) return null
  const matches = found ?? matchFor(spec)
  if (matches.length !== 1 || matches[0].ambiguous || matches[0].via !== "computed") return null
  const own = computedMatches(spec, normalizedCssValue(spec.property, literal))
  return own.length === 1 && own[0].token.id === matches[0].token.id ? matches[0].token : null
}

/**
 * The token one element's raw value equals on this axis, by the same gate as
 * every token field: for Selection colors, so its row and the Fill row cannot
 * disagree about one colour.
 */
export function matchedTokenOf(
  target: Selection,
  property: DesignTokenProperty,
  cssProperty?: string
): DesignSystemToken | null {
  const style = getComputedStyle(target.element)
  if (!cssProperty) return matchedToken(specFor(property, "", target, style))
  return matchedToken({
    property,
    label: "",
    target,
    inlineValue: target.element.style.getPropertyValue(cssProperty),
    computedValue: style.getPropertyValue(cssProperty).trim(),
    style,
  })
}

/** One token every selected layer matches on every axis, else null (multi-select is all or nothing). */
function sharedMatch(
  context: SectionContext,
  axes: readonly DesignTokenProperty[],
  label: string,
  primary?: { spec: RowSpec; matches: DesignSystemMatch[] }
): DesignSystemToken | null {
  let found: DesignSystemToken | null = null
  for (const entry of selectedOf(context)) {
    for (const axis of axes) {
      const own = primary && entry === context.selection && axis === primary.spec.property
      const spec = own ? primary.spec : resolveSpec(context, axis, label, { target: entry, computed: computedOf(context, entry) })
      const token = matchedToken(spec, own ? primary.matches : undefined)
      if (!token || (found && found.id !== token.id)) return null
      found = token
    }
  }
  return found
}

/** A token's own preview, in the one shape the picker knows how to draw. */
function tokenPreview(spec: RowSpec, token: DesignSystemToken): TokenPreview {
  const kind = tokenPreviewKind(spec.property)
  if (kind === "text") {
    const shape = (token.values.default ?? {}) as Record<string, unknown>
    return { kind: "text", fontSize: typeof shape.fontSize === "number" ? shape.fontSize : 12 }
  }
  if (kind === "radius") {
    return { kind: "radius", px: typeof token.values.default === "number" ? token.values.default : 0 }
  }
  const css = kind === "color" ? tokenSwatchCss(token) : null
  return css ? { kind: "color", css } : { kind: "none" }
}

/** The element's own value in the same shape, for a field with nothing bound. */
function valuePreview(spec: RowSpec): TokenPreview {
  const kind = tokenPreviewKind(spec.property)
  const value = reportedValue(spec)
  if (kind === "color") {
    // The reported value, not a resolved literal: a `var()` here still paints,
    // because the swatch lives in the same document the app is themed in.
    return value === "mixed" ? { kind: "none" } : { kind: "color", css: value }
  }
  if (kind === "text") return { kind: "text", fontSize: number(value.split("|")[0]) || 12 }
  if (kind === "radius") return { kind: "radius", px: number(value) }
  return { kind: "none" }
}

function tokenChoice(spec: RowSpec, token: DesignSystemToken, writable: boolean): TokenChoice {
  const { group, leaf } = tokenNameParts(token)
  return {
    id: token.id,
    group,
    leaf,
    name: tokenDisplayName(token),
    preview: tokenPreview(spec, token),
    detail: tokenDetail(spec.property, token),
    disabled: !writable,
  }
}

/**
 * What the field says when it will not name a token.
 *
 * Silence here loses the useful half. A theme-scoped alias and a hand-typed
 * colour look identical once the field falls back to the element's own value,
 * and the candidates are exactly what a designer needs to decide which one they
 * are looking at. Said as a design fact — who decides, or that two tokens agree
 * — rather than as the evidence trail the old row printed.
 */
function uncertaintyHint(matches: DesignSystemMatch[]): string {
  if (matches.length < 2 && !matches.some((match) => match.ambiguous)) return ""
  const names = matches.map((match) => tokenDisplayName(match.token)).join(" or ")
  return matches.some((match) => match.ambiguous)
    ? `Could be ${names}. The theme decides`
    : `Could be ${names}. They share this value`
}

/** The field, plus the two hints that explain what it will and will not do. */
interface BuiltRow {
  field: HTMLElement
  /** Two candidates, or a theme-scoped alias — said under the field. */
  uncertain: string
  /** Tokens this element cannot carry, named rather than silently missing. */
  inert: string
}

/**
 * The writes a pick lands as on `target`, the same for a row and for a field.
 *
 * A reset the element already satisfies is left out, so picking a role on
 * plain text does not write `font-style: normal` into its source.
 */
function neededWrites(styles: TokenStyleWrite[], target: Selection, token: DesignSystemToken): StyleWrite[] {
  const computed = getComputedStyle(target.element)
  return styles
    .filter((write) => !write.reset || computed.getPropertyValue(write.property).trim() !== write.value)
    .map((write) => ({
      property: write.property,
      value: landedValue(write, computed),
      // The note keeps which token this was, so the brief names it rather than
      // the `var()` the preview needed. A reset is the style's silence, not the
      // token, so it carries none.
      ...(write.reset ? {} : { token: editToken(write, token) }),
    }))
}

/** The token as the note remembers it: its name, its variable and its literal. */
function editToken(write: TokenStyleWrite, token: DesignSystemToken): EditToken {
  const cssVar = extractCssVarNames(write.value)[0] ?? token.cssVar ?? null
  const value = write.fallback ?? (write.value.includes("var(") ? "" : write.value)
  return { name: tokenDisplayName(token), cssVar, value, utility: token.cssUtility ?? null }
}

function build(context: SectionContext, spec: RowSpec, paint = false): BuiltRow {
  const tokens = tokensForProperty(spec.property)
  // One derivation of "can this token be written here": the row that offers it,
  // the hint that explains it and the commit that performs it all read this map,
  // so a token can never be pickable and unwritable at the same time.
  const writes = new Map(tokens.map((token) => [token.id, tokenStyleWrites(spec.property, token)]))
  const matches = matchFor(spec)
  // A field on another element than the selection (an icon's <svg>) speaks for
  // that one element; the selection's own fields speak for every layer.
  const match =
    spec.target === context.selection
      ? sharedMatch(context, [spec.property], spec.label, { spec, matches })
      : matchedToken(spec, matches)
  // One exact match is a binding. An alias that changes meaning across theme or
  // scope is not, and neither are two candidates, so the field falls back to the
  // element's own value rather than naming a token it cannot vouch for. A
  // computed match whose raw form is unknown still reads as before.
  const primaryBound = !match && matches.length === 1 && !matches[0].ambiguous ? matches[0].token.id : ""
  // Across a multi-selection, show a bound token only when every selected layer binds the same token.
  let bound = primaryBound
  if (bound && spec.target === context.selection && selectedOf(context).length > 1) {
    for (const entry of selectedOf(context)) {
      if (entry === context.selection) continue
      const otherSpec = resolveSpec(context, spec.property, spec.label, {
        target: entry,
        computed: computedOf(context, entry),
      })
      const otherMatches = matchFor(otherSpec)
      const otherId = otherMatches.length === 1 && !otherMatches[0].ambiguous ? otherMatches[0].token.id : ""
      if (otherId !== bound) {
        bound = ""
        break
      }
    }
  }
  const field = tokenField({
    id: `design-system.${spec.property}`,
    title: spec.label,
    paint,
    selectedId: bound,
    matchId: match?.id,
    choices: tokens.map((token) => tokenChoice(spec, token, (writes.get(token.id) ?? []).length > 0)),
    fallback: {
      preview: valuePreview(spec),
      text:
        reportedValue(spec) === "mixed"
          ? MIXED
          // A paint row prints a raw colour the way its popover and Selection colors do.
          : (paint ? colorText(reportedValue(spec)) : plainValue(spec.property, reportedValue(spec))) || "—",
    },
    onCommit: (id) => {
      const token = tokens.find((entry) => entry.id === id)
      const styles = writes.get(id)
      if (!token || !styles?.length) return
      context.writer.applyStyles(spec.target, neededWrites(styles, spec.target, token), `Apply ${tokenDisplayName(token)}`)
      context.invalidate()
    },
    // The one declaration this axis owns, written straight. It becomes a note
    // like a token pick does, and the brief carries an off-scale value as an
    // arbitrary class the same way.
    custom: NO_RAW_FORM.has(spec.property)
      ? undefined
      : {
          placeholder: customPlaceholder(spec.property),
          onCommit: (raw) => {
            context.writer.applyStyles(
              spec.target,
              [{ property: tokenCssProperty(spec.property), value: raw }],
              `Set ${spec.label.toLowerCase()} to ${raw}`
            )
            context.invalidate()
          },
        },
  })

  const unwritable = tokens.filter((token) => !(writes.get(token.id) ?? []).length)
  return {
    field,
    uncertain: bound ? "" : uncertaintyHint(matches),
    inert: unwritable.length
      ? `Unavailable because ${UNWRITABLE_REASON[spec.property] ?? "this element has nothing to carry them"}: ${unwritable
          .map((token) => tokenDisplayName(token))
          .join(", ")}`
      : "",
  }
}

interface TokenBindingOptions {
  /**
   * The element to write to, when it is not the selected one.
   *
   * `svg-fill` and `icon-size` are the cases: both are about the `<svg>` inside
   * the button you selected, not about the button. Resolve one with
   * `svgTarget` / `iconTarget` and pass it here.
   */
  target?: Selection
  /**
   * That target's computed style. Required with `target` and ignored without
   * it — reading the selection's style for another element's property is how a
   * row ends up reporting the wrong value confidently.
   */
  computed?: CSSStyleDeclaration
  /**
   * A text style's four declarations, joined, for the authored matcher.
   *
   * Only `text-style` needs it: the axis has no single CSS property, so there
   * is nothing for `specFor` to read and the caller assembles the evidence.
   */
  inlineValue?: string
  /** Same exception, for the computed half — a signature, not a value. */
  computedValue?: string
  /**
   * A paint row's field: no leading swatch, and its press opens the row's
   * colour popover. `token-picker.ts` carries the reasoning: the row already
   * has a well, and two swatches of one colour make the dead one look live.
   */
  paint?: boolean
}

function resolveSpec(
  context: SectionContext,
  property: DesignTokenProperty,
  label: string,
  options: TokenBindingOptions
): RowSpec {
  const target = options.target ?? context.selection
  const computed = options.target ? options.computed ?? getComputedStyle(target.element) : context.computed
  const spec = specFor(property, label, target, computed)
  return {
    ...spec,
    inlineValue: options.inlineValue ?? spec.inlineValue,
    computedValue: options.computedValue ?? spec.computedValue,
  }
}

/**
 * The bare field, for a section folding the binding into a row it already draws.
 *
 * `null` when the design system stocks nothing on this axis, which is the
 * signal to draw the plain control alone. The hints `tokenRow` prints are NOT
 * returned here on purpose: a caller composing its own row has nowhere
 * predictable to put two sentences, and the uncertainty hint in particular
 * belongs under the field rather than beside it. A section that needs them
 * should use `tokenRow`.
 */
export function tokenControl(
  context: SectionContext,
  property: DesignTokenProperty,
  label: string,
  options: TokenBindingOptions = {}
): HTMLElement | null {
  if (!tokensForProperty(property).length) return null
  return build(context, resolveSpec(context, property, label, options), options.paint).field
}

/**
 * The token every selected layer is bound to on every one of `axes`, or null.
 *
 * Authored evidence only: a `var()` the element declares or a utility class
 * that names the token. A computed match is a value that happens to equal a
 * step on the scale, and on a spacing scale nearly every number does; drawing
 * those as bound would hide the number in almost every padding field.
 */
function authoredBinding(
  context: SectionContext,
  axes: readonly DesignTokenProperty[],
  label: string
): DesignSystemToken | null {
  let found: DesignSystemToken | null = null
  for (const entry of selectedOf(context)) {
    for (const axis of axes) {
      const spec = resolveSpec(context, axis, label, { target: entry, computed: computedOf(context, entry) })
      const matches = authoredTokenMatches(axis, spec.inlineValue, Array.from(entry.element.classList))
      if (matches.length !== 1 || matches[0].ambiguous) return null
      if (found && found.id !== matches[0].token.id) return null
      found = matches[0].token
    }
  }
  return found
}

/**
 * The binding a number field folds in — Figma's "Apply variable" — for one
 * axis or for several that the field writes together (horizontal padding is
 * `padding-left` and `padding-right`). `undefined` when the catalog stocks
 * nothing for the axis, which tells the field to draw no token button.
 *
 * A pick writes the same declarations the separate token row wrote, through
 * `context.writer`, which is the fan-out writer when several layers are picked.
 * Detach writes the resolved number back as a plain value.
 */
export function fieldToken(
  context: SectionContext,
  axes: readonly DesignTokenProperty[],
  label: string,
  id: string = axes.join("+")
): FieldToken | undefined {
  const tokens = tokensForProperty(axes[0])
  if (!tokens.length) return undefined
  const writes = new Map(tokens.map((token) => [token.id, axes.flatMap((axis) => tokenStyleWrites(axis, token))]))
  const bound = authoredBinding(context, axes, label)
  const match = bound ? null : sharedMatch(context, axes, label)
  const spec = resolveSpec(context, axes[0], label, {})
  return {
    id: `design-system.${id}`,
    bound: bound ? tokenDisplayName(bound) : null,
    leaf: bound ? tokenNameParts(bound).leaf : null,
    match: match ? { id: match.id, name: tokenDisplayName(match) } : undefined,
    open: (trigger, anchor, options = {}) =>
      toggleTokenList(
        trigger,
        {
          title: label,
          selectedId: bound?.id ?? "",
          activeId: match?.id ?? nearestToken(axes[0], tokens, options.nearestTo),
          keepFocus: options.keepFocus,
          choices: tokens.map((token) => tokenChoice(spec, token, (writes.get(token.id) ?? []).length > 0)),
          onCommit: (picked) => {
            const token = tokens.find((entry) => entry.id === picked)
            const styles = writes.get(picked)
            if (!token || !styles?.length) return
            context.writer.applyStyles(
              context.selection,
              neededWrites(styles, context.selection, token),
              `Apply ${tokenDisplayName(token)}`
            )
            context.invalidate()
          },
        },
        anchor
      ),
    detach: () => {
      // The number the browser resolved, which is what the field showed before
      // the token; the token's own literal when the variable does not resolve.
      const plain = axes.map((axis) => {
        const resolved = plainValue(axis, resolveSpec(context, axis, label, {}).computedValue)
        const write = bound ? tokenStyleWrites(axis, bound)[0] : undefined
        const literal = write?.fallback ?? (write && !write.value.includes("var(") ? write.value : undefined)
        return { property: tokenCssProperty(axis), value: resolved || literal || "0px" }
      })
      context.writer.applyStyles(context.selection, plain, `Detach ${bound ? tokenDisplayName(bound) : "token"}`)
      context.invalidate()
    },
  }
}

/** The token whose px is nearest `px`, for a list opened from a number with no equal token. */
function nearestToken(property: DesignTokenProperty, tokens: DesignSystemToken[], px?: number): string | undefined {
  if (px === undefined) return undefined
  let best: { id: string; distance: number } | undefined
  for (const token of tokens) {
    const distance = Math.abs(Number.parseFloat(tokenDetail(property, token)) - px)
    if (Number.isFinite(distance) && (!best || distance < best.distance)) best = { id: token.id, distance }
  }
  return best?.id
}

/**
 * The captioned block: a title, the field, and the hints.
 *
 * What the old `Design system` section drew for every axis, and now what a
 * section draws for an axis it has no control of its own for. `null` when the
 * design system stocks nothing here.
 */
export function tokenRow(
  context: SectionContext,
  property: DesignTokenProperty,
  label: string,
  options: TokenBindingOptions = {}
): HTMLElement | null {
  if (!tokensForProperty(property).length) return null
  const built = build(context, resolveSpec(context, property, label, options))
  /*
   * `group()`, and the caption RANK is the whole reason it is worth saying.
   *
   * These rows drew their own `.de-layout-group-title` while they lived in a
   * section of their own, which was right there: everything around them was
   * another token row, so the titles were peers of each other. Out here every
   * neighbour is a `group()` caption — `Font`, `Color`, `Opacity`, `Corner
   * radius` — drawn at `.de-group-caption`: caption size, body weight, dim ink.
   * `.de-layout-group-title` is body size, section weight, full-strength ink,
   * the rank `Auto layout` uses for a whole feature. Keeping it would make
   * `Ring color` shout over `Font` in the same column, and a reader would
   * reasonably conclude the loud one was a heading and the quiet ones its
   * contents.
   *
   * So the caption is not a style this module chooses any more; it is the one
   * the host section already uses, which is what makes a token row read as one
   * more control rather than as an insert from somewhere else.
   */
  return group(
    label,
    built.field,
    built.uncertain ? el("div", { class: "de-hint" }, [built.uncertain]) : null,
    built.inert ? el("div", { class: "de-hint" }, [built.inert]) : null
  )
}

/**
 * The hints alone, for a caller that put the field somewhere of its own.
 *
 * Fill and Typography fold the field into an existing row and would otherwise
 * drop the two sentences that say the binding is uncertain, or that some of the
 * tokens on offer cannot be written here. Losing those is exactly the honesty
 * the picker was built around, so they are available separately rather than
 * being the price of a tidier row.
 */
export function tokenHints(
  context: SectionContext,
  property: DesignTokenProperty,
  label: string,
  options: TokenBindingOptions = {}
): HTMLElement | null {
  if (!tokensForProperty(property).length) return null
  const built = build(context, resolveSpec(context, property, label, options))
  if (!built.uncertain && !built.inert) return null
  return el("div", { class: "de-stack" }, [
    built.uncertain ? el("div", { class: "de-hint" }, [built.uncertain]) : null,
    built.inert ? el("div", { class: "de-hint" }, [built.inert]) : null,
  ])
}

/**
 * The evidence a `text-style` binding is matched on.
 *
 * Exported because Typography is the only caller and the shape is not obvious:
 * the axis binds four declarations at once, so its "inline value" is those four
 * joined for the authored matcher and its "computed value" is a signature built
 * by `textStyleSignature`. A caller assembling either by hand would get a row
 * that silently never matches.
 */
export function textStyleEvidence(
  element: Element,
  computed: CSSStyleDeclaration
): { inlineValue: string; computedValue: string } {
  const letterSpacing = Number.parseFloat(computed.letterSpacing)
  return {
    inlineValue: ["font-size", "line-height", "font-weight", "letter-spacing"]
      .map((property) => (element as HTMLElement).style.getPropertyValue(property))
      .join(" "),
    // The family and style ride after the signature: they are what separate
    // two styles sharing all four numbers, such as a body and a code style.
    computedValue: [
      textStyleSignature({
        fontSize: number(computed.fontSize),
        lineHeight: number(computed.lineHeight),
        fontWeight: number(computed.fontWeight),
        letterSpacing: Number.isFinite(letterSpacing) ? letterSpacing : 0,
      }),
      primaryFontFamily(computed.fontFamily ?? ""),
      (computed.fontStyle ?? "").trim().toLowerCase(),
    ].join("|"),
  }
}

/** The two declarations an icon-size token writes, as the matcher reads them. */
export function iconSizeEvidence(
  element: Element,
  computed: CSSStyleDeclaration
): { inlineValue: string; computedValue: string } {
  const style = (element as HTMLElement).style
  return {
    inlineValue: `${style.width} ${style.height}`,
    computedValue: computed.width,
  }
}

/**
 * Whether this element has a ring, which is not the question it looks like.
 *
 * A Tailwind v4 ring is a box-shadow, so the rendered proof it exists is the
 * custom property that shadow reads rather than any border on the box. But v4
 * REGISTERS that property with an initial value, so it resolves on every
 * element in the document — measured 1958 of 1958 on /ds. Only a value other
 * than the transparent initial is a ring; a non-empty string is just Tailwind.
 */
export function hasRing(element: Element, computed: CSSStyleDeclaration): boolean {
  const ringShadow = computed.getPropertyValue("--tw-ring-shadow").trim()
  return (Boolean(ringShadow) && ringShadow !== RING_SHADOW_NONE) || hasUtility(element, "ring")
}

/** An outline wide enough to paint, or a utility that will give it one. */
export function hasOutline(element: Element, computed: CSSStyleDeclaration): boolean {
  return (
    (number(computed.outlineWidth) > 0 && computed.outlineStyle !== "none") ||
    hasUtility(element, "outline")
  )
}

/** A border wide enough to paint, or a utility that will give it one. */
export function hasBorder(element: Element, computed: CSSStyleDeclaration): boolean {
  const width = Math.max(
    ...SIDES.map((side) => number(computed.getPropertyValue(`border-${side}-width`)))
  )
  return width > 0 || hasUtility(element, "border")
}
