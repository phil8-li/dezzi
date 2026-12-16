/** Shared authored tracing, computed fallback, and writes for host design tokens. */

import {
  config,
  type DesignSystemCatalog,
  type DesignSystemToken,
  type TailwindTokenAlias,
  type TrackingUnit,
} from "./config"
import { activeDesignSystem } from "../libraries/store"
import { normalizeSrgbCss } from "./color-math"
import { splitVariantChain } from "./responsive"

/**
 * Every design-system axis the inspector can bind, as a value rather than a
 * bare union so a test can walk the whole set. That walk is the guard: a
 * property with no catalog category, or one whose writes no Tailwind
 * translation knows, would be a row that silently never reaches source.
 */
export const DESIGN_TOKEN_PROPERTIES = [
  "fill-color", "text-color", "stroke-color", "ring-color", "outline-color",
  "svg-fill", "svg-stroke",
  "corner-radius", "corner-radius-top-left", "corner-radius-top-right",
  "corner-radius-bottom-right", "corner-radius-bottom-left",
  "text-style", "shadow", "icon-size",
  "gap", "row-gap", "column-gap",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "motion-duration",
] as const

export type DesignTokenProperty = (typeof DESIGN_TOKEN_PROPERTIES)[number]

export type DesignSystemMatch = {
  token: DesignSystemToken
  via: "authored" | "computed"
  source: string
  /** True when an alias changes meaning across theme or selector scopes. */
  ambiguous: boolean
}

export type TokenStyleWrite = {
  property: string
  value: string
  /** A neutral value restoring what the style leaves unsaid; see `textStyleExtras`. */
  reset?: true
  /** The literal a variable write stands for, for a page that lacks the variable; see `landedValue`. */
  fallback?: string
}

const PROPERTY_CATEGORY: Record<DesignTokenProperty, keyof DesignSystemCatalog> = {
  "fill-color": "colors", "text-color": "colors", "stroke-color": "colors",
  "ring-color": "colors", "outline-color": "colors",
  "svg-fill": "colors", "svg-stroke": "colors",
  "corner-radius": "radii", "corner-radius-top-left": "radii",
  "corner-radius-top-right": "radii", "corner-radius-bottom-right": "radii",
  "corner-radius-bottom-left": "radii",
  "text-style": "textStyles",
  shadow: "effects",
  "icon-size": "icons",
  gap: "spacing", "row-gap": "spacing", "column-gap": "spacing",
  padding: "spacing", "padding-top": "spacing", "padding-right": "spacing",
  "padding-bottom": "spacing", "padding-left": "spacing",
  margin: "spacing", "margin-top": "spacing", "margin-right": "spacing",
  "margin-bottom": "spacing", "margin-left": "spacing",
  "motion-duration": "motion",
}

/**
 * The single CSS declaration each property writes. `text-style` and `icon-size`
 * are compound — `tokenStyleWrites` emits four and two writes respectively — so
 * their entry names the one an inspector should probe a resolved value with.
 * A ring in Tailwind v4 is a box-shadow driven by a custom property, so the
 * ring colour is that property rather than a border of its own.
 */
const CSS_PROPERTY: Record<DesignTokenProperty, string> = {
  "fill-color": "background-color", "text-color": "color", "stroke-color": "border-color",
  "ring-color": "--tw-ring-color", "outline-color": "outline-color",
  "svg-fill": "fill", "svg-stroke": "stroke",
  "corner-radius": "border-radius", "corner-radius-top-left": "border-top-left-radius",
  "corner-radius-top-right": "border-top-right-radius",
  "corner-radius-bottom-right": "border-bottom-right-radius",
  "corner-radius-bottom-left": "border-bottom-left-radius",
  "text-style": "font-size",
  shadow: "box-shadow",
  "icon-size": "width",
  gap: "gap", "row-gap": "row-gap", "column-gap": "column-gap",
  padding: "padding", "padding-top": "padding-top", "padding-right": "padding-right",
  "padding-bottom": "padding-bottom", "padding-left": "padding-left",
  margin: "margin", "margin-top": "margin-top", "margin-right": "margin-right",
  "margin-bottom": "margin-bottom", "margin-left": "margin-left",
  "motion-duration": "transition-duration",
}

/** Tailwind utility stem per property, for reading an authored class back. */
const UTILITY_STEM: Partial<Record<DesignTokenProperty, string>> = {
  "fill-color": "bg", "text-color": "text", "stroke-color": "border", "ring-color": "ring",
  "outline-color": "outline", "svg-fill": "fill", "svg-stroke": "stroke",
  "corner-radius": "rounded", "corner-radius-top-left": "rounded-tl",
  "corner-radius-top-right": "rounded-tr", "corner-radius-bottom-right": "rounded-br",
  "corner-radius-bottom-left": "rounded-bl",
  gap: "gap", "row-gap": "gap-y", "column-gap": "gap-x",
  padding: "p", "padding-top": "pt", "padding-right": "pr", "padding-bottom": "pb",
  "padding-left": "pl",
  margin: "m", "margin-top": "mt", "margin-right": "mr", "margin-bottom": "mb",
  "margin-left": "ml",
  "icon-size": "size",
}

export function tokenCssProperty(property: DesignTokenProperty): string {
  return CSS_PROPERTY[property]
}

/** Human group names for the categories whose tokens carry no path of their own. */
const CATEGORY_GROUP: Record<string, string> = {
  color: "Color",
  spacing: "Spacing",
  radius: "Radius",
  typography: "Text",
  shadow: "Effect",
  "icon-size": "Icon",
  motion: "Motion",
}

/**
 * One register for the headers.
 *
 * The catalog's own paths are mixed: `Background/…` and `Text and Icon/…` are
 * written for people, while `radius/…`, `spacing/…` and `workspace/…` are
 * written for a stylesheet. Left alone the fill list opens with a `workspace`
 * header over a `Page` row, three lines above `Background` — which reads as two
 * different systems rather than one.
 */
function humanGroup(prefix: string): string {
  return prefix.charAt(0).toUpperCase() + prefix.slice(1)
}

/**
 * The motion collection stores its leaves as identifiers — `fullScreen`,
 * `sinkInRecede` — so the camel humps become spaces. Case is otherwise left
 * exactly as authored: `2xl` and `sm` are the design system's own spellings,
 * and title-casing them into `2xl`/`Sm` would be an invention, not a fix.
 */
function humanLeaf(leaf: string): string {
  return leaf.replace(/([a-z\d])([A-Z])/g, (_, before: string, upper: string) => `${before} ${upper.toLowerCase()}`)
}

/**
 * A token name split into the group it lists under and the leaf a row shows.
 *
 * This split is why the old picker read long: every line repeated the path, so
 * forty colours were forty spellings of `Background/…` and `Text and Icon/…`.
 * Saying the group once, in a header, is the same information in a third of the
 * ink — and it is a fact about the token, so it lives with the token.
 */
export function tokenNameParts(token: DesignSystemToken): { group: string; leaf: string } {
  const cut = token.name.lastIndexOf("/")
  if (cut < 0) return { group: CATEGORY_GROUP[token.category] ?? "Tokens", leaf: humanLeaf(token.name) }
  return { group: humanGroup(token.name.slice(0, cut)), leaf: humanLeaf(token.name.slice(cut + 1)) }
}

/**
 * What the closed field calls a token: the same two parts the list shows, back
 * together, so the row a designer picked and the field it lands in read alike.
 * A token with no path of its own keeps its bare leaf — the group in that case
 * is a category label this module invented, and printing `Icon/action` would
 * put a path on a token the design system never gave one.
 *
 * Unless that leaf is not a word. `--space-6` lists as `6` under Spacing, but
 * a name has to stand alone too, in a drag badge and in "Change the left
 * padding to 6 (was 20px)", where a bare number reads as six pixels. So a leaf
 * that starts with a digit keeps the name its variable gives it: `space-6`.
 */
export function tokenDisplayName(token: DesignSystemToken): string {
  const { group, leaf } = tokenNameParts(token)
  if (token.name.includes("/")) return `${group}/${leaf}`
  return /^\d/.test(leaf) && token.cssVar ? token.cssVar.replace(/^--/, "") : leaf
}

/**
 * What a swatch paints for this token, or null when it has no paint.
 *
 * The custom property rather than the literal value: the editor draws inside
 * the host document, so the variable resolves to whatever the live theme says,
 * where a hard-coded light value would lie in dark mode. This is a CSS value
 * for a `style` attribute, never a string anyone reads.
 */
export function tokenSwatchCss(token: DesignSystemToken): string | null {
  const literal = Object.values(token.values).find((entry): entry is string => typeof entry === "string") ?? null
  // A channel variable is not a colour on its own, so its swatch is the colour
  // it makes; and a variable the page does not declare paints nothing, so the
  // literal rides along as its fallback — a library's palette is usually not
  // loaded by the app it is being tried on.
  if (token.cssFunction) return literal
  if (token.cssVar) return literal ? `var(${token.cssVar}, ${literal})` : `var(${token.cssVar})`
  return literal
}

/** `16/20` — the size and leading pair a text style is recognised by. */
export function tokenTextPair(token: DesignSystemToken): string {
  const value = token.values.default
  if (!value || typeof value !== "object") return ""
  const shape = value as Record<string, unknown>
  const fontSize = scalar(shape.fontSize)
  const lineHeight = scalar(shape.lineHeight)
  return fontSize === null || lineHeight === null ? "" : `${fontSize}/${lineHeight}`
}

/**
 * The compact design fact a row carries beside its name, or "" when it has none.
 *
 * A picker of eight radii called sm…pill, all previewed as the same chip, tells
 * a designer nothing the old option labels did not — the number IS the design
 * decision on every axis that is a measurement, and it is short enough to sit
 * in a right-aligned column without crowding the name. Colours and effects say
 * nothing here on purpose: the swatch already carries the whole fact, and a hex
 * on seventy-one rows is noise rather than information.
 */
export function tokenDetail(property: DesignTokenProperty, token: DesignSystemToken): string {
  if (property === "text-style") return tokenTextPair(token)
  const category = PROPERTY_CATEGORY[property]
  if (category === "radii" || category === "spacing" || category === "icons") {
    const px = scalar(token.values.default)
    return px === null ? "" : `${px}px`
  }
  if (category === "motion") {
    // The spring's own visual duration, including the seven that bounce: they
    // cannot be written as a `transition-duration`, but how long they take is
    // still what a designer is choosing between.
    const curve = spring(token)
    return curve ? `${Math.round(curve.visualDuration * 1000)}ms` : ""
  }
  return ""
}

/** Which of the picker's three previews an axis can draw. */
export function tokenPreviewKind(
  property: DesignTokenProperty
): "color" | "text" | "radius" | "none" {
  const category = PROPERTY_CATEGORY[property]
  if (category === "colors") return "color"
  if (category === "textStyles") return "text"
  if (category === "radii") return "radius"
  return "none"
}

const HEX = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i
const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?/i
const DURATION = /^([\d.]+)(ms|s)$/

function hexChannel(channel: string): string {
  return Math.max(0, Math.min(255, Math.round(Number(channel)))).toString(16).padStart(2, "0")
}

function alphaValue(raw: string): number {
  const parsed = Number.parseFloat(raw)
  if (!Number.isFinite(parsed)) return 1
  return raw.trim().endsWith("%") ? parsed / 100 : parsed
}

/**
 * A colour and, when it is not solid, how much of it there is.
 *
 * Dropping the fourth channel is a lie a swatch cannot correct: an element with
 * no background computes to `rgba(0, 0, 0, 0)`, and printing `#000000` beside
 * an empty chip states a design fact — this box is black — that is false. Every
 * scrim, wash and hover overlay had the same problem, reading as its opaque
 * base. Nothing at all is the honest answer for transparent; a percentage is
 * the honest answer for the rest, and it is how a designer says it out loud.
 */
function withOpacity(hex: string, alpha: number): string {
  if (alpha <= 0) return ""
  return alpha >= 1 ? hex : `${hex} ${Math.round(alpha * 100)}%`
}

/**
 * The plain human spelling of a rendered value, or "" when it has none.
 *
 * The empty string is the important half. A computed value can still be a
 * custom property, an `oklch()` or a `color-mix()`, and printing any of those
 * on a design surface is exactly what this picker exists to stop. Showing
 * nothing costs little, because the swatch beside it already carries the
 * colour; showing the machine's spelling costs the whole point.
 */
export function plainValue(property: DesignTokenProperty, value: string): string {
  const raw = value.trim()
  if (!raw) return ""
  if (property === "text-style") {
    const [fontSize, lineHeight] = raw.split("|")
    return fontSize && lineHeight ? `${fontSize}/${lineHeight}` : ""
  }
  const category = PROPERTY_CATEGORY[property]
  if (category === "colors") {
    if (HEX.test(raw)) {
      // One casing, so the same colour never reads as two different values on
      // two rows just because two authors typed it differently.
      const digits = raw.slice(1).toLowerCase()
      const expanded = digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits
      const alpha = expanded.length === 8 ? Number.parseInt(expanded.slice(6, 8), 16) / 255 : 1
      return withOpacity(`#${expanded.slice(0, 6)}`, alpha)
    }
    const channels = RGB.exec(raw)
    if (!channels) return ""
    return withOpacity(
      `#${channels.slice(1, 4).map(hexChannel).join("")}`,
      channels[4] === undefined ? 1 : alphaValue(channels[4])
    )
  }
  if (category === "radii" || category === "spacing" || category === "icons") {
    const px = scalar(raw)
    return px === null ? "" : `${px}px`
  }
  if (category === "motion") {
    const duration = DURATION.exec(raw)
    return duration ? `${Math.round(Number(duration[1]) * (duration[2] === "s" ? 1000 : 1))}ms` : ""
  }
  return ""
}

function unique<T>(values: readonly T[]): T[] { return [...new Set(values)] }

/**
 * The catalog tokens a property may be bound to. One owner: panels list these.
 *
 * The default registry is the MERGED catalog rather than `config.designSystem`,
 * and that one substitution is the whole of what libraries cost this module: a
 * library's tokens arrive in the same arrays, already named for their library,
 * and nothing below can tell one from a host token. With nothing enabled —
 * nearly every session — `activeDesignSystem()` hands back the host's own
 * object, so the default is unchanged in both value and identity.
 */
export function tokensForProperty(
  property: DesignTokenProperty,
  registry: DesignSystemCatalog = activeDesignSystem()
): DesignSystemToken[] {
  if (property === "text-style") return [...(registry.textStyles ?? []), ...(registry.uiTextStyles ?? [])]
  const tokens = (registry[PROPERTY_CATEGORY[property]] ?? []) as DesignSystemToken[]
  // A negative step exists for pulling a margin in; as a padding or a gap it is
  // an invalid declaration the browser drops, so those pickers do not offer it.
  if (NO_NEGATIVE.test(property)) {
    return negativeFree(tokens)
  }
  return tokens
}

const NO_NEGATIVE = /^(padding|gap|row-gap|column-gap)/
const negativeCache = new WeakMap<DesignSystemToken[], DesignSystemToken[]>()

/** The same list without its negative steps, kept per list so a picker's identity holds. */
function negativeFree(tokens: DesignSystemToken[]): DesignSystemToken[] {
  const cached = negativeCache.get(tokens)
  if (cached) return cached
  const kept = tokens.some((token) => (scalar(token.values.default) ?? 0) < 0)
    ? tokens.filter((token) => (scalar(token.values.default) ?? 0) >= 0)
    : tokens
  negativeCache.set(tokens, kept)
  return kept
}

/**
 * The lookups `authoredTokenMatches` makes, built once per catalog.
 *
 * Every token row on the Design tab asks — about twenty per render, on every
 * selection, commit and nudge — and each used to rebuild a map of the whole
 * catalog and rescan it per variable. A catalog is never edited in place
 * (`activeDesignSystem()` hands back a new merged object when the enabled
 * libraries change, and the host's own is fixed at load), so its identity is
 * the cache key and a WeakMap lets a retired one go.
 *
 * `byVar` lists tokens in catalog order, which within one property's category
 * is that property's own order — so the evidence below is gathered in exactly
 * the sequence the old per-property scan produced, and the matches come back
 * in the same order.
 */
interface ComputedTokenEntry {
  token: DesignSystemToken
  vars: string[]
  literals: string[]
  normLiterals: string[]
  scalarLiterals: number[]
}

interface ComputedPropertyIndex {
  entries: ComputedTokenEntry[]
  /** Indices of entries that match a given normalized raw literal (O(1) lookup). */
  byNormLiteral: Map<string, number[]>
  /** Indices of entries that match a given normalized CSS color literal (O(1) lookup). */
  byNormColor: Map<string, number[]> | null
  byNormColorEpoch: number
  /** Indices of entries that have at least one numeric scalar literal. */
  numericEntries: number[]
  /** Unique CSS variable names across all tokens in this property -> entry indices. */
  varToEntries: Map<string, number[]>
}

interface CatalogIndex {
  byId: Map<string, DesignSystemToken>
  byVar: Map<string, DesignSystemToken[]>
  /** First alias per variable name, as `Array.find` answered it. */
  aliasByVar: Map<string, DesignSystemCatalog["aliases"]["cssVariables"][number]>
  byProperty: Map<
    DesignTokenProperty,
    {
      tokens: Set<DesignSystemToken>
      ids: Set<string>
      aliasByUtility: Map<string, TailwindTokenAlias[]>
    }
  >
  computedByProperty: Map<DesignTokenProperty, ComputedPropertyIndex>
}

const catalogIndexes = new WeakMap<DesignSystemCatalog, CatalogIndex>()

function catalogIndex(registry: DesignSystemCatalog): CatalogIndex {
  const cached = catalogIndexes.get(registry)
  if (cached) return cached
  const all = [
    ...(registry.colors ?? []),
    ...(registry.spacing ?? []),
    ...(registry.radii ?? []),
    ...(registry.textStyles ?? []),
    ...(registry.uiTextStyles ?? []),
    ...(registry.effects ?? []),
    ...(registry.icons ?? []),
    ...(registry.motion ?? []),
    ...(registry.breakpoints ?? []),
  ]
  const byVar = new Map<string, DesignSystemToken[]>()
  for (const token of all) {
    for (const variable of tokenVariables(token)) {
      const list = byVar.get(variable)
      if (list) list.push(token)
      else byVar.set(variable, [token])
    }
  }
  const aliasByVar: CatalogIndex["aliasByVar"] = new Map()
  for (const alias of registry.aliases?.cssVariables ?? []) {
    if (!aliasByVar.has(alias.name)) aliasByVar.set(alias.name, alias)
  }
  const index: CatalogIndex = {
    byId: new Map(all.map((token) => [token.id, token])),
    byVar,
    aliasByVar,
    byProperty: new Map(),
    computedByProperty: new Map(),
  }
  catalogIndexes.set(registry, index)
  return index
}

function propertyTokens(
  index: CatalogIndex,
  property: DesignTokenProperty,
  registry: DesignSystemCatalog
): {
  tokens: Set<DesignSystemToken>
  ids: Set<string>
  aliasByUtility: Map<string, TailwindTokenAlias[]>
} {
  let entry = index.byProperty.get(property)
  if (!entry) {
    const tokens = tokensForProperty(property, registry)
    const aliasByUtility = new Map<string, TailwindTokenAlias[]>()
    for (const alias of registry.aliases?.tailwind ?? []) {
      const utility = aliasUtility(property, alias)
      if (!utility) continue
      const list = aliasByUtility.get(utility)
      if (list) list.push(alias)
      else aliasByUtility.set(utility, [alias])
    }
    entry = { tokens: new Set(tokens), ids: new Set(tokens.map((token) => token.id)), aliasByUtility }
    index.byProperty.set(property, entry)
  }
  return entry
}

export function extractCssVarNames(value: string): string[] {
  const names: string[] = []
  const pattern = /var\(\s*(--[\w-]+)/g
  for (let match = pattern.exec(value); match; match = pattern.exec(value)) names.push(match[1])
  return unique(names)
}

function directUtilities(classNames: readonly string[]): string[] {
  return classNames.filter((name) => splitVariantChain(name).length === 1)
}

/**
 * The utility a theme alias is written as, or null when this axis has no use
 * for that namespace.
 *
 * `alias.name` arrives already stripped of its namespace — the server splits
 * `--color-background` into `{ namespace: "color", name: "background" }`, and a
 * v3 host's alias never had a custom property to strip in the first place. This
 * function therefore reads the namespace off the alias rather than re-deriving
 * it from a hardcoded spelling of one host's variables. The four mappings below
 * are Tailwind's own utility grammar, not a host's vocabulary: a namespace the
 * editor has no role for simply yields no utility.
 */
function aliasUtility(property: DesignTokenProperty, alias: TailwindTokenAlias): string | null {
  const name = alias.name
  const stem = UTILITY_STEM[property]
  const category = PROPERTY_CATEGORY[property]
  if (alias.namespace === "color" && category === "colors" && stem) return `${stem}-${name}`
  if (alias.namespace === "radius" && category === "radii" && stem) {
    return name === "DEFAULT" ? stem : `${stem}-${name}`
  }
  if (alias.namespace === "text" && property === "text-style") return `text-${name}`
  if (alias.namespace === "shadow" && property === "shadow") {
    return name === "DEFAULT" ? "shadow" : `shadow-${name}`
  }
  return null
}

function scalarFromClass(stem: string, className: string, spacingScale: Record<string, string>): number | null {
  const match = new RegExp(`^${stem}-(-?[\\w.]+)$`).exec(className)
  if (!match) return null
  const token = match[1]
  const entry = Object.entries(spacingScale).find(([, value]) => value === token)
  return entry ? Number(entry[0]) : null
}

/** The utility stems that set an axis, most specific first: `pt`, `py`, `p` for the top padding. */
function utilityStems(property: DesignTokenProperty): string[] {
  const side = /^(padding|margin)-(top|right|bottom|left)$/.exec(property)
  if (side) {
    const [one, axis] = ({ top: ["t", "y"], right: ["r", "x"], bottom: ["b", "y"], left: ["l", "x"] } as const)[
      side[2] as "top" | "right" | "bottom" | "left"
    ]
    return [`${side[1][0]}${one}`, `${side[1][0]}${axis}`, side[1][0]]
  }
  const corner = /^corner-radius-(top|bottom)-(left|right)$/.exec(property)
  if (corner) return [`rounded-${corner[1][0]}${corner[2][0]}`, `rounded-${corner[1][0]}`, `rounded-${corner[2][0]}`, "rounded"]
  if (property === "row-gap") return ["gap-y", "gap"]
  if (property === "column-gap") return ["gap-x", "gap"]
  if (property === "shadow") return ["shadow"]
  const stem = UTILITY_STEM[property]
  return stem ? [stem] : []
}

/**
 * The literal an arbitrary utility writes on this axis (`p-[16px]` -> `16px`).
 *
 * `null` when a utility sets the axis but its value is not a plain literal
 * (`p-4`, `bg-primary`, `p-[var(--x)]`, a variant such as `md:p-4`): the class
 * may well be the design system speaking, so nobody can say the value is
 * hard-coded. `undefined` when no utility on the element touches the axis.
 */
export function arbitraryLiteral(property: DesignTokenProperty, classNames: readonly string[]): string | null | undefined {
  const parsed = classNames.map((name) => {
    const chain = splitVariantChain(name)
    return { base: chain[chain.length - 1] ?? name, variant: chain.length > 1 }
  })
  for (const stem of utilityStems(property)) {
    const own = parsed.filter(({ base }) => base === stem || base.startsWith(`${stem}-`))
    if (!own.length) continue
    const only = own.length === 1 && !own[0].variant ? own[0].base : ""
    if (!only.startsWith(`${stem}-[`) || !only.endsWith("]")) return null
    const value = only.slice(stem.length + 2, -1).replace(/_/g, " ")
    return /var\(|:/.test(value) ? null : value
  }
  return undefined
}

function tokenVariables(token: DesignSystemToken): string[] {
  return unique([...(token.cssVar ? [token.cssVar] : []), ...Object.values(token.cssVars ?? {})])
}

/** Finds explicit CSS-variable, utility, alias, and scalar source bindings. */
export function authoredTokenMatches(
  property: DesignTokenProperty,
  inlineValue: string,
  classNames: readonly string[],
  registry: DesignSystemCatalog = activeDesignSystem()
): DesignSystemMatch[] {
  const tokens = tokensForProperty(property, registry)
  const index = catalogIndex(registry)
  const { byId } = index
  const own = propertyTokens(index, property, registry)
  const evidence = new Map<string, { sources: string[]; exact: boolean }>()
  const add = (found: readonly string[], source: string, exact = true) => {
    for (const id of found) {
      if (!byId.has(id) || !own.ids.has(id)) continue
      const current = evidence.get(id) ?? { sources: [], exact: false }
      if (!current.sources.includes(source)) current.sources.push(source)
      current.exact ||= exact
      evidence.set(id, current)
    }
  }
  // This property's own tokens that declare the variable, as the old scan of
  // `tokens` found them.
  const byVariable = (variable: string): string[] =>
    (index.byVar.get(variable) ?? []).filter((token) => own.tokens.has(token)).map((token) => token.id)

  const inlineVars = extractCssVarNames(inlineValue)
  for (const variable of inlineVars) {
    add(byVariable(variable), `var(${variable})`)
    const alias = index.aliasByVar.get(variable)
    if (alias) add(alias.tokenIds, `var(${variable})`, !alias.ambiguous)
  }

  // An inline declaration beats every utility class in the cascade, so the
  // moment the element carries one, no class can still be the authority for
  // what this axis paints. That is what lets a designer break out of the system
  // the way Figma does: type `#ff0066` into the picker's own-value field and the
  // closed field has to read `#ff0066`, not the `bg-secondary` the element still
  // carries and no longer obeys — which is exactly what it read before, because
  // the class scan ran regardless and its evidence was the only evidence.
  //
  // Nothing is lost for tokens: a token picked from the list writes
  // `var(--sem-…)` inline, so it is matched above by its own variable, and the
  // handful of tokens with no custom property write a literal that
  // `computedTokenMatches` recognises by value.
  const utilities = inlineValue.trim() ? [] : directUtilities(classNames)
  for (const utility of utilities) {
    for (const variable of extractCssVarNames(utility)) {
      add(byVariable(variable), `.${utility}`)
      const alias = index.aliasByVar.get(variable)
      if (alias) add(alias.tokenIds, `.${utility}`, !alias.ambiguous)
    }
    const matchedAliases = own.aliasByUtility.get(utility)
    if (matchedAliases) {
      for (const alias of matchedAliases) {
        add(alias.tokenIds, `.${utility}`, !alias.ambiguous)
      }
    }
    if (property === "text-style") {
      for (const token of tokens) if (token.cssUtility === utility) add([token.id], `.${utility}`)
    }
    const scalarStem = UTILITY_STEM[property]
    const scalarCategory = PROPERTY_CATEGORY[property]
    if (scalarStem && (scalarCategory === "spacing" || scalarCategory === "icons")) {
      const px = scalarFromClass(scalarStem, utility, config.tailwind.spacingScale)
      if (px !== null) {
        add(
          tokens.filter((token) => Number(token.values.default) === px).map((token) => token.id),
          `.${utility}`
        )
      }
    }
  }

  const matches = [...evidence]
  const exact = matches.filter(([, found]) => found.exact)
  return (exact.length ? exact : matches).map(([id, found]) => ({
    token: byId.get(id) as DesignSystemToken,
    via: "authored",
    source: found.sources.join(", "),
    ambiguous: !found.exact,
  }))
}

function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ").replace(/\s*,\s*/g, ",")
}

function scalar(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value !== "string") return null
  const match = /^(-?\d+(?:\.\d+)?)(?:px)?$/.exec(value.trim())
  return match ? Number(match[1]) : null
}

export function textStyleSignature(value: {
  fontSize: number
  lineHeight: number
  fontWeight?: number | null
  letterSpacing: number
}): string {
  return [value.fontSize, value.lineHeight, value.fontWeight ?? "", value.letterSpacing]
    .map(String)
    .join("|")
}

/**
 * The parts of a text style beyond its four numbers, when the style states
 * them: a style read from a class carries the whole role, and these are what
 * tell two roles with the same size, leading, weight and tracking apart.
 */
const TEXT_STYLE_EXTRAS = [
  ["font-family", "fontFamily", null],
  ["font-style", "fontStyle", "normal"],
  ["font-variation-settings", "fontVariationSettings", "normal"],
] as const

/**
 * The extra declarations a whole-role style writes.
 *
 * A style that states any of them is a whole role, and a role does not leave
 * the last one's italic or axis settings behind: picked after an italic
 * caption, a headline that says nothing about `font-style` stayed italic, and a
 * body role's `"wght" 400` overrode the weight of the bold role picked after
 * it. So the two with a neutral value are reset to it when the role is silent,
 * marked `reset` so the caller can skip a reset the element does not need. The
 * family has no neutral value — `inherit` would discard the element's own
 * classes — so a role that does not name one leaves it alone.
 */
function textStyleExtras(shape: Record<string, unknown>): TokenStyleWrite[] {
  const stated = TEXT_STYLE_EXTRAS.filter(([, key]) => typeof shape[key] === "string" && shape[key])
  if (!stated.length) return []
  return TEXT_STYLE_EXTRAS.flatMap(([property, key, neutral]): TokenStyleWrite[] => {
    const value = shape[key]
    if (typeof value === "string" && value) return [{ property, value }]
    return neutral ? [{ property, value: neutral, reset: true }] : []
  })
}

/** The family a font stack asks for first, as a comparable name. */
export function primaryFontFamily(stack: string): string {
  return (stack.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "").toLowerCase()
}

/**
 * A text style's computed evidence: the signature, then — optionally — the
 * element's primary family and its font style, `|`-joined after it. The four
 * leading fields are exactly `textStyleSignature`, so a caller that only has
 * those still matches as before.
 */
function textEvidence(value: string): { signature: string; family: string; style: string } {
  const parts = value.split("|")
  return { signature: parts.slice(0, 4).join("|"), family: parts[4] ?? "", style: parts[5] ?? "" }
}

/**
 * Whether a candidate style contradicts what the element renders in. Only a
 * style that STATES a family or a font style can: one that leaves them to
 * inheritance agrees with any.
 */
function contradictsEvidence(token: DesignSystemToken, family: string, style: string): boolean {
  const shape = token.values.default
  if (!shape || typeof shape !== "object") return false
  const { fontFamily, fontStyle } = shape as Record<string, unknown>
  if (family && typeof fontFamily === "string" && primaryFontFamily(fontFamily) !== family) return true
  return Boolean(style && typeof fontStyle === "string" && fontStyle.trim().toLowerCase() !== style)
}

/**
 * A text token as the px signature a computed style can be compared against.
 *
 * The unit is DECLARED by the host, never inferred. This used to read the unit
 * off the magnitude — under 1 was treated as em, 1 or more as px — which is
 * true of this app's manifest and of nothing in particular. A system with
 * `letter-spacing: -0.5px` on a 14px body style would have had that half-pixel
 * multiplied into -7px and matched nothing, and a system tracking headlines at
 * `1.2em` would have been read as 1.2px. `designSystem.trackingUnit` (or the
 * manifest's own `trackingUnit`) says which one it is.
 */
function textTokenSignature(token: DesignSystemToken, trackingUnit: TrackingUnit): string | null {
  const value = token.values.default
  if (!value || typeof value !== "object") return null
  const shape = value as Record<string, unknown>
  const fontSize = scalar(shape.fontSize)
  const lineHeight = scalar(shape.lineHeight)
  const fontWeight = scalar(shape.fontWeight)
  const tracking = scalar(shape.letterSpacing)
  if (fontSize === null || lineHeight === null || tracking === null) return null
  const letterSpacing = trackingUnit === "em" ? tracking * fontSize : tracking
  return textStyleSignature({ fontSize, lineHeight, fontWeight, letterSpacing })
}

function rawTokenValues(
  property: DesignTokenProperty,
  token: DesignSystemToken,
  trackingUnit: TrackingUnit
): string[] {
  if (property === "text-style") {
    const signature = textTokenSignature(token, trackingUnit)
    return signature ? [signature] : []
  }
  const value = token.values.default
  const category = PROPERTY_CATEGORY[property]
  if (category === "radii" || category === "spacing" || category === "icons") {
    const number = scalar(value)
    return number === null ? [] : [`${number}px`, String(number)]
  }
  if (category === "motion") {
    // A computed duration may only match a spring CSS can actually express, so
    // the candidates are exactly what `tokenStyleWrites` would write, in both
    // the ms spelling it writes and the seconds spelling authors tend to use.
    const write = motionDurationWrites(token)[0]
    return write ? [write.value, `${Number.parseFloat(write.value) / 1000}s`] : []
  }
  if (property === "shadow" && Array.isArray(value)) return [JSON.stringify(value)]
  return Object.values(token.values).filter((entry): entry is string => typeof entry === "string")
}

/**
 * `raw` as the browser computes it for `property` — the probe that lets a
 * token's custom property be compared with an element's computed value
 * (`#fff` against `rgb(255, 255, 255)`).
 *
 * The computed fallback asks this for every token variable on an axis, on
 * every row, on every render: hundreds of calls per Design tab. It used to
 * insert a probe into `<body>`, read it and remove it each time — a forced
 * style recalc and two body mutations per token, which every MutationObserver
 * on the page (ours in `shell/app-viewport.ts` among them) also had to hear.
 *
 * So the answer is memoized, keyed by property and raw value: normalizing a
 * value that is already substituted is pure. The misses share one probe,
 * attached on the first and detached in a microtask, so a whole render's worth
 * of misses costs one insert and one removal — and the probe is still gone
 * before anything paints, as it always was: a node left in `<body>` would
 * shift the app's own `:last-child` matches. A short non-negative px on a
 * spacing or radius axis skips the probe entirely, because that is already its
 * computed spelling. What the probe resolves against body — `currentColor`,
 * em, rem — can move with the app's stylesheets, which is why
 * `forgetNormalizedCssValues` exists: the inspector calls it on every refresh,
 * and a stylesheet rescan should too.
 */
const literalNormalizedCache = new Map<string, string>()
const contextNormalizedCache = new Map<string, string>()
const LITERAL_CACHE_CAP = 4096
let normalizedContext = ""
let normalizedEpoch = 0
let probe: HTMLElement | null = null
let colorCanvasCtx: CanvasRenderingContext2D | null | undefined = undefined
const PLAIN_PX = /^(?:0|[1-9]\d{0,3})(?:\.\d?[1-9])?px$/
const CONTEXT_COLOR_RE = /\b(?:var|currentcolor|inherit|initial|unset|revert|revert-layer|light-dark|color-mix|env)\b/i
const WIDE_GAMUT_COLOR_RE = /^(?:oklch|oklab|lab|lch|color)\(/i

export function forgetNormalizedCssValues(): void {
  contextNormalizedCache.clear()
  normalizedContext = ""
  normalizedEpoch += 1
}

function cssContextKey(): string {
  const root = document.documentElement
  return `${root?.getAttribute("data-de-theme") ?? ""}|${root?.className ?? ""}|${document.styleSheets?.length ?? 0}`
}

function canvasCtx(): CanvasRenderingContext2D | null {
  if (colorCanvasCtx !== undefined) return colorCanvasCtx
  try {
    const canvas = document.createElement("canvas")
    canvas.width = 1
    canvas.height = 1
    colorCanvasCtx = canvas.getContext("2d")
  } catch {
    colorCanvasCtx = null
  }
  return colorCanvasCtx
}

/**
 * Normalizes sRGB named and translucent colors via an offscreen 1x1 Canvas2D
 * context (same Blink serializer as `getComputedStyle`, zero DOM recalcs).
 */
function normalizeCanvasColor(raw: string): string | null {
  if (WIDE_GAMUT_COLOR_RE.test(raw)) return null
  const ctx = canvasCtx()
  if (!ctx) return null
  ctx.fillStyle = "#010203"
  ctx.fillStyle = raw
  let result = String(ctx.fillStyle)
  if (result === "#010203") {
    ctx.fillStyle = "#040506"
    ctx.fillStyle = raw
    result = String(ctx.fillStyle)
    if (result === "#040506") return null
  }
  if (result.length === 7 && result.charCodeAt(0) === 35 /* # */) {
    const r = Number.parseInt(result.slice(1, 3), 16)
    const g = Number.parseInt(result.slice(3, 5), 16)
    const b = Number.parseInt(result.slice(5, 7), 16)
    return `rgb(${r}, ${g}, ${b})`
  }
  return result
}

function probeCssValue(css: string, raw: string): string {
  if (!probe) {
    probe = document.createElement("span")
    probe.setAttribute("data-dezzi", "")
    // Excluded from `top-layer.ts` `homeRoots()` so a transient probe never
    // triggers top-layer reparenting.
    probe.setAttribute("data-de-probe", "")
    probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none"
  }
  if (!probe.isConnected) {
    const attached = probe
    document.body.append(attached)
    queueMicrotask(() => attached.remove())
  }
  probe.style.setProperty(css, raw)
  const resolved = getComputedStyle(probe).getPropertyValue(css).trim() || raw
  probe.style.removeProperty(css)
  return resolved
}

export function normalizedCssValue(property: DesignTokenProperty, raw: string): string {
  const css = tokenCssProperty(property)
  const category = PROPERTY_CATEGORY[property]
  if ((category === "spacing" || category === "radii") && PLAIN_PX.test(raw)) return raw
  // All standard CSS color properties normalize pure color literals identically;
  // share one cache key across color/background-color/border-color/fill/stroke
  // and keep pure literals warm across `forgetNormalizedCssValues()`.
  if (category === "colors" && !css.startsWith("--")) {
    const trimmed = raw.trim()
    if (trimmed && !CONTEXT_COLOR_RE.test(trimmed)) {
      const key = `color|${trimmed}`
      const cached = literalNormalizedCache.get(key)
      if (cached !== undefined) return cached
      const resolved =
        normalizeSrgbCss(trimmed) ??
        normalizeCanvasColor(trimmed) ??
        probeCssValue("color", trimmed)
      if (literalNormalizedCache.size >= LITERAL_CACHE_CAP) literalNormalizedCache.clear()
      literalNormalizedCache.set(key, resolved)
      return resolved
    }
  }
  const contextKey = cssContextKey()
  if (contextKey !== normalizedContext) {
    contextNormalizedCache.clear()
    normalizedContext = contextKey
    normalizedEpoch += 1
  }
  const key = `${css}|${raw}`
  const cached = contextNormalizedCache.get(key)
  if (cached !== undefined) return cached
  const resolved = probeCssValue(css, raw)
  contextNormalizedCache.set(key, resolved)
  return resolved
}

/** Shared color normalizer so callers hit `computedTokenMatches`'s O(1) color index. */
export const normalizeColorLiteral = (literal: string): string => normalizedCssValue("fill-color", literal)

function addIndexBucket(map: Map<string, number[]>, key: string, entryIndex: number): void {
  const list = map.get(key)
  if (list) {
    if (list[list.length - 1] !== entryIndex) list.push(entryIndex)
  } else {
    map.set(key, [entryIndex])
  }
}

function computedPropertyIndex(
  index: CatalogIndex,
  property: DesignTokenProperty,
  registry: DesignSystemCatalog
): ComputedPropertyIndex {
  let cached = index.computedByProperty.get(property)
  if (cached) return cached
  const trackingUnit = registry.trackingUnit ?? "em"
  const tokens = tokensForProperty(property, registry)
  const entries: ComputedTokenEntry[] = []
  const byNormLiteral = new Map<string, number[]>()
  const numericEntries: number[] = []
  const varToEntries = new Map<string, number[]>()
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    const vars = tokenVariables(token)
    const literals = rawTokenValues(property, token, trackingUnit)
    const normLiterals: string[] = []
    const scalarLiterals: number[] = []
    let hasNumeric = false
    for (const literal of literals) {
      if (!literal) continue
      const norm = normalized(literal)
      normLiterals.push(norm)
      addIndexBucket(byNormLiteral, norm, i)
      const num = scalar(literal)
      if (num !== null) {
        scalarLiterals.push(num)
        hasNumeric = true
      }
    }
    if (hasNumeric) numericEntries.push(i)
    for (const variable of vars) addIndexBucket(varToEntries, variable, i)
    entries.push({ token, vars, literals, normLiterals, scalarLiterals })
  }
  cached = {
    entries,
    byNormLiteral,
    byNormColor: null,
    byNormColorEpoch: -1,
    numericEntries,
    varToEntries,
  }
  index.computedByProperty.set(property, cached)
  return cached
}

function colorReverseIndex(
  propIndex: ComputedPropertyIndex,
  property: DesignTokenProperty
): Map<string, number[]> {
  if (propIndex.byNormColor && propIndex.byNormColorEpoch === normalizedEpoch) {
    return propIndex.byNormColor
  }
  const map = new Map<string, number[]>()
  for (let i = 0; i < propIndex.entries.length; i += 1) {
    for (const literal of propIndex.entries[i].literals) {
      if (!literal) continue
      const resolved = normalizedCssValue(property, literal)
      if (resolved) addIndexBucket(map, normalized(resolved), i)
    }
  }
  propIndex.byNormColor = map
  propIndex.byNormColorEpoch = normalizedEpoch
  return map
}

const DEFAULT_RESOLVE_VAR = (name: string) => `var(${name})`
const DEFAULT_NORMALIZE_LITERAL = (literal: string) => literal

/** Computed-value fallback. Every equal candidate is returned; no arbitrary winner. */
export function computedTokenMatches(
  property: DesignTokenProperty,
  computedValue: string,
  registry: DesignSystemCatalog = activeDesignSystem(),
  resolveCssVar: (name: string) => string = DEFAULT_RESOLVE_VAR,
  normalizeLiteral: (literal: string) => string = DEFAULT_NORMALIZE_LITERAL
): DesignSystemMatch[] {
  const evidence = property === "text-style" ? textEvidence(computedValue) : null
  const target = evidence ? evidence.signature : computedValue
  const targetNorm = normalized(target)
  const targetNumber = scalar(target)
  const colors = PROPERTY_CATEGORY[property] === "colors"
  const propIndex = computedPropertyIndex(catalogIndex(registry), property, registry)
  if (!propIndex.entries.length) return []

  // Resolve each unique CSS variable at most once for this call.
  const resolvedVars = new Map<string, string>()
  const matchedIndices = new Set<number>()
  for (const [variable, indices] of propIndex.varToEntries) {
    const resolved = resolveCssVar(variable)
    if (!resolved) continue
    resolvedVars.set(variable, resolved)
    const num = targetNumber !== null ? scalar(resolved) : null
    const equal =
      targetNumber !== null && num !== null
        ? Math.abs(targetNumber - num) < 0.01
        : normalized(resolved) === targetNorm
    if (equal) {
      for (const idx of indices) matchedIndices.add(idx)
    }
  }

  // O(1) lookup for exact normalized raw literals.
  const exactBucket = propIndex.byNormLiteral.get(targetNorm)
  if (exactBucket) {
    for (const idx of exactBucket) matchedIndices.add(idx)
  }

  // Numeric epsilon match for scalar targets (`< 0.01`).
  if (targetNumber !== null) {
    for (const idx of propIndex.numericEntries) {
      if (matchedIndices.has(idx)) continue
      const nums = propIndex.entries[idx].scalarLiterals
      for (let j = 0; j < nums.length; j += 1) {
        if (Math.abs(targetNumber - nums[j]) < 0.01) {
          matchedIndices.add(idx)
          break
        }
      }
    }
  }

  // Color literal normalization: O(1) reverse index when using standard CSS
  // normalization; zero-alloc loop for custom test normalizers.
  if (colors && normalizeLiteral !== DEFAULT_NORMALIZE_LITERAL) {
    if (normalizeLiteral === normalizeColorLiteral) {
      const colorBucket = colorReverseIndex(propIndex, property).get(targetNorm)
      if (colorBucket) {
        for (const idx of colorBucket) matchedIndices.add(idx)
      }
    } else {
      for (let i = 0; i < propIndex.entries.length; i += 1) {
        if (matchedIndices.has(i)) continue
        const literals = propIndex.entries[i].literals
        for (let j = 0; j < literals.length; j += 1) {
          const resolved = normalizeLiteral(literals[j])
          if (!resolved) continue
          const num = targetNumber !== null ? scalar(resolved) : null
          const equal =
            targetNumber !== null && num !== null
              ? Math.abs(targetNumber - num) < 0.01
              : normalized(resolved) === targetNorm
          if (equal) {
            matchedIndices.add(i)
            break
          }
        }
      }
    }
  }

  if (matchedIndices.size === 0) return []

  // Preserve exact catalog order and source string formatting for matched entries.
  const ordered = matchedIndices.size === 1 ? [...matchedIndices] : [...matchedIndices].sort((a, b) => a - b)
  const matches: DesignSystemMatch[] = []
  for (const idx of ordered) {
    const entry = propIndex.entries[idx]
    if (evidence && contradictsEvidence(entry.token, evidence.family, evidence.style)) continue
    const candidates: string[] = []
    for (const variable of entry.vars) {
      const resolved = resolvedVars.get(variable)
      if (resolved) candidates.push(resolved)
    }
    for (const literal of entry.literals) {
      if (literal) candidates.push(literal)
    }
    if (colors) {
      for (const literal of entry.literals) {
        const resolved = normalizeLiteral(literal)
        if (resolved) candidates.push(resolved)
      }
    }
    matches.push({
      token: entry.token,
      via: "computed",
      source: unique(candidates).join(" · "),
      ambiguous: false,
    })
  }
  return matches
}

function spring(token: DesignSystemToken): { visualDuration: number; bounce: number } | null {
  const value = token.values.default
  if (!value || typeof value !== "object") return null
  const shape = value as Record<string, unknown>
  const visualDuration = scalar(shape.visualDuration)
  const bounce = scalar(shape.bounce)
  return visualDuration === null || bounce === null ? null : { visualDuration, bounce }
}

function shadowValue(value: unknown): string | null {
  if (!Array.isArray(value)) return null
  const layers = value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return []
    const layer = entry as Record<string, unknown>
    if (![layer.x, layer.y, layer.blur, layer.spread].every((part) => typeof part === "number")) return []
    return [`${layer.x}px ${layer.y}px ${layer.blur}px ${layer.spread}px ${String(layer.color ?? "#000")}`]
  })
  return layers.length ? layers.join(", ") : null
}

/**
 * `transition-duration` carries a duration and nothing else, so only a spring
 * with no bounce survives the trip into CSS. Seven of the system's nine bounce;
 * writing their visualDuration as a duration would ship a different feel while
 * reporting success, so they write nothing instead — an empty array is already
 * how this module says "this token cannot be written here", and the inspector
 * surfaces it rather than silently applying half the token.
 */
function motionDurationWrites(token: DesignSystemToken): TokenStyleWrite[] {
  const curve = spring(token)
  if (!curve || curve.bounce !== 0) return []
  return [{ property: "transition-duration", value: `${Math.round(curve.visualDuration * 1000)}ms` }]
}

/**
 * The declarations a token writes on this axis; empty when it cannot be written.
 *
 * `trackingUnit` is the unit a text style's literal `letterSpacing` is in, which
 * is the catalog's to say (see `textTokenSignature`). It was always written as
 * `em`, so a style tracked at `-0.2px` in a px system went out as `-0.2em` —
 * sixteen times the tracking at a 16px size. A style with a variable for its
 * tracking writes the variable and is unaffected.
 */
export function tokenStyleWrites(
  property: DesignTokenProperty,
  token: DesignSystemToken,
  trackingUnit: TrackingUnit = activeDesignSystem().trackingUnit ?? "em"
): TokenStyleWrite[] {
  const value = token.values.default
  if (property === "text-style") {
    const shape = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
    const css = token.cssVars ?? {}
    const write = (name: string, key: string, literal: string | null): TokenStyleWrite | null =>
      css[key]
        ? { property: name, value: `var(${css[key]})`, ...(literal ? { fallback: literal } : {}) }
        : literal
          ? { property: name, value: literal }
          : null
    const tracking = scalar(shape.letterSpacing)
    return [
      write("font-size", "fontSize", scalar(shape.fontSize) === null ? null : `${scalar(shape.fontSize)}px`),
      write("line-height", "lineHeight", scalar(shape.lineHeight) === null ? null : `${scalar(shape.lineHeight)}px`),
      write("font-weight", "fontWeight", scalar(shape.fontWeight) === null ? null : String(scalar(shape.fontWeight))),
      write("letter-spacing", "letterSpacing", tracking === null ? null : `${tracking}${trackingUnit}`),
      ...textStyleExtras(shape),
    ].filter((entry): entry is TokenStyleWrite => entry !== null)
  }
  if (property === "icon-size") {
    const px = scalar(value)
    return px === null ? [] : [{ property: "width", value: `${px}px` }, { property: "height", value: `${px}px` }]
  }
  if (property === "motion-duration") return motionDurationWrites(token)
  const category = PROPERTY_CATEGORY[property]
  let literal: string | null = null
  if (category === "radii" || category === "spacing") {
    const px = scalar(value)
    literal = px === null ? null : `${px}px`
  }
  if (!literal && property === "shadow") literal = shadowValue(value)
  if (!literal) literal = Object.values(token.values).find((entry): entry is string => typeof entry === "string") ?? null
  if (!token.cssVar) return literal ? [{ property: CSS_PROPERTY[property], value: literal }] : []
  const variable = token.cssFunction ? `${token.cssFunction}(var(${token.cssVar}))` : `var(${token.cssVar})`
  return [{ property: CSS_PROPERTY[property], value: variable, ...(literal ? { fallback: literal } : {}) }]
}

/**
 * The value a write lands as on `element`: the variable when the page declares
 * it, else the variable with the token's literal as its fallback.
 *
 * A library's tokens are variables its own stylesheet declares, and the app it
 * is tried on usually does not load that stylesheet. Written bare, a picked
 * radius was `border-radius: var(--x-corner-small)` in a page with no such
 * variable — the button went square instead of to 8px, while the picker said
 * the radius was applied. With the fallback the pick paints the token's value,
 * still names the token, and follows the variable the moment the page declares
 * it.
 */
export function landedValue(write: TokenStyleWrite, computed: CSSStyleDeclaration): string {
  const name = extractCssVarNames(write.value)[0]
  if (!write.fallback || !name || computed.getPropertyValue(name).trim()) return write.value
  return `var(${name}, ${write.fallback})`
}
