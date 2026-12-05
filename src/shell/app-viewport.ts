/**
 * THE CANVAS IS THE APP'S VIEWPORT.
 *
 * `shell.ts` insets the app with padding on a border-box `<html>`, and for an
 * app laid out in percentages that is the whole story: the containing block
 * narrows, the app reflows, both panels behave the same way.
 *
 * An app laid out in VIEWPORT UNITS never hears about it. `100vw` is the
 * window, and the window does not change when a panel opens — so a shell with
 * `width: 100vw` stayed 1440px wide inside a 940px containing block and simply
 * overflowed. The asymmetry that gets reported is the giveaway: padding on the
 * LEFT moves the app's origin, so the left panel looks like it works, while
 * padding on the right has nothing to push against and the app runs on
 * underneath the inspector. Measured exactly that way on a real prototype —
 * `.app-shell { width: calc(100vw - …) }`, right edge at 1680px on a 1440px
 * window with the inspector open.
 *
 * MEDIA QUERIES are the same claim in the other direction, and leaving them out
 * makes "responsive" a half-truth. An app whose canvas is 940px wide should be
 * wearing its 940px layout; asking the window means it wears the 1440px one,
 * squeezed — which is not a width the designer can ever ship. So a width
 * feature is shifted by the inset: `(max-width: 1024px)` matches when the
 * CANVAS is under 1024, which is when the window is under 1024 plus whatever
 * the panels are holding.
 *
 * FIXED LAYERS are the third half-truth. Padding on `<html>` narrows the
 * containing block of everything in flow, but a `position: fixed` element is
 * laid out against the window, so the app's drawers, toasts and floating
 * panels kept the window's edges. Measured on two prototypes: a drawer at
 * `right: 0` ran 260px under the inspector, and a tuner at
 * `inset-inline-start: 16px` sat under the layers panel.
 *
 * So every rule that declares `position` gets three companions beside it: how
 * far the element's left edge moves, how far its right edge moves, and one
 * percent of what the panels hold. A `fixed` value sets them from the insets;
 * any other value sets them to zero. Because they sit in the same rule, the
 * cascade that picks an element's `position` picks its companions too, and a
 * `fixed md:static` element moves at one width and not at the other. Every
 * `left`, `right` and `inset-inline-*` then adds its side's companion, and a
 * percentage in an offset or a width gives up its share of the panels, so a
 * fixed layer's `50%` is half the canvas, not half the window.
 *
 * The companions are registered as NON-INHERITING. Inherited, a drawer's
 * children would take its values: every `100%` inside it would shrink and
 * every `right: 0` would move a second time. A browser that cannot register
 * them gets no fixed-layer rewrite at all, which is what every fixed layer
 * had before.
 *
 * ## The vertical half
 *
 * The rulers take 20px from the TOP as well as the left (`--de-top`), and the
 * three half-truths come back on that axis: `100vh` is the window's height,
 * `(min-height: 700px)` asks the window, and a header at `position: fixed;
 * top: 0` or `position: sticky; top: 0` sits under the top ruler. So the same
 * rewrite runs vertically: `vh`/`dvh`/`svh`/`lvh`/`vb` read `--de-vh` (a box
 * height reads `--de-vh-box`: the window on the root, whose padding holds the
 * room, and the canvas inside it), height features shift by `--de-top`, and
 * two more companions move a fixed layer's `top` and take its percentage
 * heights of the canvas. A sticky element gets only the top companion, and
 * only while it sticks against the window: the top ruler covers the window's
 * first 20px, but a box that scrolls or hides its overflow (`auto`, `scroll`,
 * `hidden`, `overlay`) already sits below the ruler, so every rule that makes
 * such a box zeroes the offset for the sticky boxes inside it; `visible` and
 * `clip` hand the offset back.
 *
 * None of it is written until the top inset is first above zero. A session
 * that never shows the rulers gets exactly the rewrite it had before; once
 * written, every vertical value reads zero again when the inset goes back to
 * zero, so hiding the editor or the rulers costs no second walk.
 *
 * ## What this does not reach
 *
 * Inline `style` attributes, stylesheets from another origin (their rules are
 * unreadable by definition), rules a library inserts straight into the CSSOM
 * after the last scan, `vmin`/`vmax` (they mix an axis this does not move),
 * and `matchMedia` in the app's own JavaScript, which reports the window and
 * would need its listeners re-fired to say anything else. Each of those is a
 * layout the editor leaves as the window drew it, which is what it did for
 * everything before this file existed.
 *
 * Fixed layers have three more. An offset in an inline `style` stays on the
 * window ON PURPOSE: a menu or a hover card a script placed under its button
 * was placed from measured window coordinates, and is already in the right
 * place. A fixed element inside an ancestor that captures fixed descendants
 * (a transform, a filter, containment) is laid out against that ancestor,
 * which already sits in the canvas, so the shift moves it twice. And logical
 * offsets are read left to right. Angular CDK's overlay container is excluded
 * by name, with the app's own top layer handled in `css/base.ts`.
 *
 * A sticky box keeps the window's offset, 20px too low, inside a scroll
 * container no rule here makes: one made by an inline `style`, a `<dialog>` or
 * popover scrolled by the browser's own sheet, and a body that scrolls itself
 * (the root's `overflow` is not `visible`). So does a sticky box that scrolls
 * itself inside another scroll container.
 *
 * ## Why the CSSOM rather than the source
 *
 * Nothing here touches a file. The rewrite is a live edit of the rules the
 * browser already parsed, undone in full by `destroy()`, and no lane in this
 * editor reads the app's CSSOM — so a rewritten value cannot travel back into
 * anyone's stylesheet on a source write.
 */

import { forgetNormalizedCssValues } from "../core/design-system"
import { appInsets, onInsetsChange } from "./shell"

/** 1% of the canvas width. Declared by `css/base.ts`; see the note there. */
const CANVAS_VW = "--de-vw"
/** 1% of the canvas height, the same way. */
const CANVAS_VH = "--de-vh"
/**
 * 1% of the height a BOX may take: the canvas's, except on the root, whose own
 * box is the window because its padding already holds the ruler's room. A root
 * at `height: 100vh` read the canvas and then lost that padding as well, 40px
 * short. Only the box heights read it, on whichever element their rule
 * reaches; a custom property resolves where it is declared and is read further
 * down, so it keeps `--de-vh`.
 */
const CANVAS_VH_BOX = "--de-vh-box"

/**
 * `vw` and the flavours of it an app may have reached for.
 *
 * `dvw`/`svw`/`lvw` differ from `vw` only where a mobile browser's toolbars
 * come and go, and `vi` is the same measure named after the inline axis. All
 * four are "one percent of the width the app has", which is the thing this file
 * is redefining, so all four are rewritten.
 */
const WIDTH_UNIT = /(?<![\w.-])(-?\d*\.?\d+)(?:[dsl]?v(?:w|i))\b/gi
/** The same four for the height, `vb` being the block axis's name for `vh`. */
const HEIGHT_UNIT = /(?<![\w.-])(-?\d*\.?\d+)(?:[dsl]?v(?:h|b))\b/gi

type Axis = "width" | "height"
const UNITS: Record<Axis | "box", readonly [RegExp, string, string]> = {
  width: [WIDTH_UNIT, CANVAS_VW, "1vw"],
  height: [HEIGHT_UNIT, CANVAS_VH, "1vh"],
  box: [HEIGHT_UNIT, CANVAS_VH_BOX, "1vh"],
}

/*
 * The parts of a value that are not lengths: a `url(...)` and a quoted
 * string. `hero-2vw.png` in a path or "Version 2vi" in `content` are text,
 * and rewriting them broke the image or changed the words while the editor
 * was mounted. The lookbehind on `WIDTH_UNIT` keeps `hero-2vw` out of a bare
 * identifier too, so its `-` is never read as a minus sign.
 */
const NOT_A_LENGTH = /url\([^)]*\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gi

/** `value` with every viewport length on `axes` pointed at the canvas, text left alone. Test seam. */
export function rewriteViewportUnits(value: string, axes: readonly (Axis | "box")[] = ["width", "height"]): string {
  let out = ""
  let last = 0
  const rewrite = (part: string) =>
    axes.reduce((text, axis) => {
      const [unit, name, fallback] = UNITS[axis]
      return text.replace(unit, (_, size: string) => `calc(var(${name}, ${fallback}) * ${size})`)
    }, part)
  for (const skip of value.matchAll(NOT_A_LENGTH)) {
    out += rewrite(value.slice(last, skip.index)) + skip[0]
    last = (skip.index ?? 0) + skip[0].length
  }
  return out + rewrite(value.slice(last))
}

/** The width half alone, which is all a session without the rulers ever writes. */
export function rewriteWidthUnits(value: string): string {
  return rewriteViewportUnits(value, ["width"])
}

/**
 * The same question asked without state.
 *
 * `WIDTH_UNIT` is global, so `test` leaves `lastIndex` wherever it stopped and
 * the next call resumes from there — a per-declaration guard written with it
 * would answer "no" every second time it was asked.
 */
const HAS_WIDTH_UNIT = /\d(?:[dsl]?v(?:w|i))\b/i
const HAS_HEIGHT_UNIT = /\d(?:[dsl]?v(?:h|b))\b/i

/**
 * A width media feature whose value is a single number, with the unit captured.
 *
 * Deliberately refuses anything more complicated. A value that is already a
 * `calc()`, a `var()` or a keyword is left exactly as the author wrote it,
 * because a query this rewrites into something the parser rejects does not fail
 * loudly — it becomes `not all` and silently takes a whole block of the app's
 * styles with it. Simple lengths are what real stylesheets are written in, and
 * they are the ones that can be shifted with confidence.
 *
 * `device-width` cannot match: the feature name has to start at a boundary that
 * is not a hyphen, and that is what the leading group pins.
 */
const WIDTH_FEATURE =
  /(^|[\s(,])((?:min-|max-)?width)(\s*:\s*)(-?\d*\.?\d+)(px|rem|em|ch|ex|pt|pc|in|cm|mm|q)?(?=\s*[),]|\s*$)/gi
const HEIGHT_FEATURE = new RegExp(WIDTH_FEATURE.source.replace("width", "height"), "gi")

/**
 * `width <= 600px`, and the mirrored `600px <= width` of range syntax.
 *
 * Both spell "not part of a longer identifier" with a captured leading or
 * trailing character rather than with a lookbehind. Lookbehind is the shorter
 * way to say it and this bundle cannot use it: the build targets Safari 16,
 * which did not support the syntax until 16.4, and an unsupported regex LITERAL
 * is a parse error — it would take the whole editor down on that browser rather
 * than degrading one rewrite.
 */
const RANGE_AFTER =
  /([^-\w]|^)(width)(\s*(?:<=|>=|<|>|=)\s*)(-?\d*\.?\d+)(px|rem|em|ch|ex|pt|pc|in|cm|mm|q)?\b/gi
const RANGE_BEFORE =
  /(-?\d*\.?\d+)(px|rem|em|ch|ex|pt|pc|in|cm|mm|q)?(\s*(?:<=|>=|<|>|=)\s*)(width)(?![-\w])/gi
const HEIGHT_RANGE_AFTER = new RegExp(RANGE_AFTER.source.replace("(width)", "(height)"), "gi")
const HEIGHT_RANGE_BEFORE = new RegExp(RANGE_BEFORE.source.replace("(width)", "(height)"), "gi")

/*
 * The companions a fixed layer reads. Each says how far this element moves,
 * so each is zero on every element whose winning `position` is not `fixed`.
 */
const FIXED_LEFT = "--de-fixed-left"
const FIXED_RIGHT = "--de-fixed-right"
/** One percent of what the panels hold, both sides together. */
const FIXED_HELD = "--de-fixed-held"
/** How far the top edge moves, and one percent of it: the rulers' top inset. */
const FIXED_TOP = "--de-fixed-top"
const FIXED_HELD_Y = "--de-fixed-held-y"
/*
 * How far below its scrollport's top a sticky box sticks: the top ruler for
 * one that sticks against the window, zero inside a box that scrolls or hides
 * its overflow (`auto`, `scroll`, `hidden`, `overlay`), because that box
 * already sits below the ruler; `visible` and `clip` hand it back. It INHERITS,
 * unlike every companion above: a scroll container answers for its whole
 * subtree, as it captures every sticky box inside it. `css/base.ts` gives the
 * root the ruler and pins it on the body, whose overflow is the window's.
 */
const STICKY_TOP = "--de-sticky-top"
/*
 * The one box a scroll container's zero is wrong for is itself: a sticky
 * sidebar that scrolls its own list sticks against the window. CSS cannot read
 * the parent's value of another property, so the scroll container also sets
 * this non-inheriting one to the window's offset, and a sticky box takes the
 * larger of the two.
 */
const STICKY_SELF = "--de-sticky-self"

const COMPANIONS_FIXED: ReadonlyArray<readonly [string, string]> = [
  [FIXED_LEFT, "var(--de-left, 0px)"],
  [FIXED_RIGHT, "var(--de-right, 0px)"],
  [FIXED_HELD, "calc((var(--de-left, 0px) + var(--de-right, 0px)) / 100)"],
]
const COMPANIONS_NOT_FIXED: ReadonlyArray<readonly [string, string]> = [
  [FIXED_LEFT, "0px"],
  [FIXED_RIGHT, "0px"],
  [FIXED_HELD, "0px"],
]
/*
 * The vertical pair. Sticky takes the top one from its scrollport: the
 * window's, whose first 20px the top ruler covers, or a box's, which the ruler
 * does not cover. Its percentages are of that scrollport, which the ruler does
 * not change, so it holds no share.
 */
const VERTICAL_COMPANIONS: Record<string, ReadonlyArray<readonly [string, string]>> = {
  fixed: [
    [FIXED_TOP, "var(--de-top, 0px)"],
    [FIXED_HELD_Y, "calc(var(--de-top, 0px) / 100)"],
  ],
  sticky: [
    [FIXED_TOP, `max(var(${STICKY_SELF}, 0px), var(${STICKY_TOP}, 0px))`],
    [FIXED_HELD_Y, "0px"],
  ],
  other: [
    [FIXED_TOP, "0px"],
    [FIXED_HELD_Y, "0px"],
  ],
}
/** What makes a box a scroll container (`visible` and `clip` do not), and what it then tells the sticky boxes. */
const OVERFLOWS = ["overflow", "overflow-x", "overflow-y", "overflow-block", "overflow-inline"]
const SCROLLS = /\b(?:auto|scroll|hidden|overlay)\b/i
const STILL = /^(?:(?:visible|clip)\s*)+$/i
const SCROLL_COMPANIONS: Record<string, ReadonlyArray<readonly [string, string]>> = {
  box: [
    [STICKY_TOP, "0px"],
    [STICKY_SELF, "var(--de-top, 0px)"],
  ],
  still: [
    [STICKY_TOP, "inherit"],
    [STICKY_SELF, "0px"],
  ],
}

/** The offsets a fixed layer is moved by, and the side each one measures from. */
const FIXED_OFFSETS: ReadonlyArray<readonly [string, "left" | "right"]> = [
  ["left", "left"],
  ["right", "right"],
  ["inset-inline-start", "left"],
  ["inset-inline-end", "right"],
]

/** The sizes whose percentages are of the containing block's width. */
const FIXED_WIDTHS = ["width", "min-width", "max-width", "inline-size", "min-inline-size", "max-inline-size"]
/** And of its height. */
const FIXED_HEIGHTS = ["height", "min-height", "max-height", "block-size", "min-block-size", "max-block-size"]
/** The offsets of the top side, and the shorthands whose first part is the top. */
const TOP_OFFSETS = ["top", "inset-block-start"]
const TOP_SHORTHANDS: ReadonlyArray<readonly [string, string]> = [
  ["inset", "top"],
  ["inset-block", "inset-block-start"],
]

/** The shorthands the offsets can hide in, and which of their parts is each side. */
const FIXED_SHORTHANDS: ReadonlyArray<{
  shorthand: string
  left: string
  right: string
  sides: (parts: string[]) => [string, string]
}> = [
  {
    // Top, right, bottom, left, with the CSS fallbacks for one to three parts.
    shorthand: "inset",
    left: "left",
    right: "right",
    sides: (parts) => [parts[3] ?? parts[1] ?? parts[0], parts[1] ?? parts[0]],
  },
  {
    shorthand: "inset-inline",
    left: "inset-inline-start",
    right: "inset-inline-end",
    sides: (parts) => [parts[0], parts[1] ?? parts[0]],
  },
]

/** A rule that may hold one of the above. `border-left` and `--left` do not match. */
const FIXED_PROPERTY =
  /(?:^|[;\s])(?:position|left|right|inset-inline[a-z-]*|inset|(?:min-|max-)?(?:width|inline-size))\s*:/i
const VERTICAL_PROPERTY =
  /(?:^|[;\s])(?:position|top|inset-block[a-z-]*|inset|(?:min-|max-)?(?:height|block-size)|overflow(?:-[xy]|-block|-inline)?)\s*:/i

/** Functions a length may be written with that are still a length inside `calc()`. */
const LENGTH_FUNCTIONS = new Set(["calc", "min", "max", "clamp", "var", "env", "round", "mod", "rem", "abs", "sign"])

/**
 * Whether `value` is a length this file may add to.
 *
 * Not a keyword: `auto` is the element's static position, which the padding
 * already put in the canvas. Not `anchor()` or any other function that is not
 * a length: an anchored offset already measures from the right box, and
 * `fit-content(50%)` inside a `calc()` is invalid. And not a value that names
 * the editor's own variables: a companion that docks itself with
 * `--de-bar-right`, or a host that reads the docked-panel offset, has made
 * room once already. That last test is also what keeps a second pass from
 * wrapping its own output.
 */
function movable(value: string): boolean {
  const text = value.trim()
  if (!text || /^[a-z-]+$/i.test(text)) return false
  if (/--de-|--designlayer-/i.test(text)) return false
  for (const [, name] of text.matchAll(/([\w-]+)\(/g)) {
    if (!LENGTH_FUNCTIONS.has(name.toLowerCase())) return false
  }
  return true
}

/** A percentage, with the character before it captured rather than looked behind (see `RANGE_AFTER`). */
const PERCENTAGE = /(^|[^\w.%-])(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)%/gi

/**
 * Every percentage in `value` taken of the canvas, as a fixed layer reads it.
 *
 * A fixed element's `50%` is half its containing block, the window less any
 * scrollbar. Taking 50 of `--de-fixed-held` away leaves half of what the
 * panels leave, whatever the scrollbar is. On any other element the companion
 * is zero and the percentage is the author's.
 */
function ofCanvas(value: string, held = FIXED_HELD): string {
  return value.replace(
    PERCENTAGE,
    (_, lead: string, size: string) => `${lead}(${size}% - var(${held}, 0px) * ${size})`
  )
}

const SIDE = { left: [FIXED_LEFT, FIXED_HELD], right: [FIXED_RIGHT, FIXED_HELD], top: [FIXED_TOP, FIXED_HELD_Y] }

/** A fixed layer's offset, measured from the canvas edge on `side`. Null when there is no length to move. Test seam. */
export function rewriteFixedOffset(value: string, side: "left" | "right" | "top"): string | null {
  if (!movable(value)) return null
  const [companion, held] = SIDE[side]
  return `calc(${ofCanvas(value, held)} + var(${companion}, 0px))`
}

/** A fixed layer's width (or, with `held`, its height), each percentage taken of the canvas. Null when it holds none. Test seam. */
export function rewriteFixedWidth(value: string, held = FIXED_HELD): string | null {
  if (!value.includes("%") || !movable(value)) return null
  return `calc(${ofCanvas(value, held)})`
}

/** `value` split at top-level spaces, so `calc(var(--spacing) * 2) 0px` is two parts. */
function topLevelParts(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let part = ""
  for (const char of value.trim()) {
    if (char === "(") depth += 1
    else if (char === ")") depth -= 1
    if (depth === 0 && /\s/.test(char)) {
      if (part) parts.push(part)
      part = ""
    } else {
      part += char
    }
  }
  if (part) parts.push(part)
  return parts
}

/**
 * Registers the companions, and says whether fixed layers can be moved here.
 *
 * `false` turns the whole fixed-layer rewrite off; see the note at the top on
 * why an inheriting companion is worse than none. A registration that already
 * exists is this editor's own, from an earlier mount on the same document.
 */
function registerFixedCompanions(names = [FIXED_LEFT, FIXED_RIGHT, FIXED_HELD]): boolean {
  const css = (globalThis as { CSS?: { registerProperty?: (definition: PropertyDefinition) => void } }).CSS
  if (typeof css?.registerProperty !== "function") return false
  for (const name of names) {
    try {
      css.registerProperty({ name, syntax: "<length>", inherits: false, initialValue: "0px" })
    } catch (error) {
      if ((error as Error | null)?.name !== "InvalidModificationError") return false
    }
  }
  return true
}

/**
 * A declaration we rewrote or added, and what it said before we did. An empty
 * `value` is a declaration we added: `setProperty` with an empty value removes
 * it. `sheet` is the document-level sheet it came from, so a patch can be
 * dropped once an HMR update has replaced that sheet and the declaration is
 * garbage.
 */
interface DeclarationPatch {
  sheet: CSSStyleSheet
  style: CSSStyleDeclaration
  property: string
  value: string
  priority: string
}

/** A media rule we may shift, and the condition its author wrote. */
interface QueryPatch {
  sheet: CSSStyleSheet
  media: MediaList
  original: string
}

interface AppViewport {
  /**
   * Re-read the app's stylesheets. Called for you when one arrives or changes;
   * exposed because a test should not have to wait for a MutationObserver.
   */
  rescan(): void
  /** Put every rule back the way its author wrote it. */
  destroy(): void
}

/**
 * Ours, and therefore not to be rewritten.
 *
 * The chrome's own sheet uses `100vw` on purpose — the toolbar centres on the
 * WINDOW and clamps itself against the panels by hand (`css/toolbar.ts`), so
 * redefining its `vw` to the canvas would be a circular definition of where the
 * bar goes. Every stylesheet this package injects is either stamped by `el()`
 * or carries an id in the same namespace, and both are checked because two of
 * them are built with `createElement` rather than `el`.
 */
function isOurs(sheet: CSSStyleSheet): boolean {
  return isOurNode(sheet.ownerNode)
}

function isOurNode(node: Node | null): boolean {
  if (!(node instanceof Element)) return false
  return node.hasAttribute("data-designlayer") || node.id.startsWith("designlayer")
}

/** A sheet `document.styleSheets` no longer holds: removed, or replaced by a reparse. */
function isDetached(sheet: CSSStyleSheet): boolean {
  return !sheet.ownerNode || !sheet.ownerNode.isConnected
}

/** The app's own sheets, including any reachable through an `@import`. */
function appRules(sheet: CSSStyleSheet): CSSRuleList | null {
  if (isOurs(sheet)) return null
  try {
    return sheet.cssRules
    /*
     * A cross-origin sheet throws here rather than returning nothing, and that
     * is the end of it: its rules are unreadable, so an app sized in `vw` by a
     * stylesheet it loaded from a CDN keeps the window's idea of its width.
     */
  } catch {
    return null
  }
}

/** The installed viewport's media rules: the list itself, which it keeps current. */
let collected: QueryPatch[] = []

/**
 * The min-width edges the app's same-origin stylesheets switch at, in px,
 * narrowest first, read from each rule as its author wrote it. For the
 * brief's width line on a host with no breakpoint scale (Angular, plain CSS).
 */
export function appMinWidthEdges(): number[] {
  const edges = new Set<number>()
  for (const { sheet, original } of collected) {
    if (sheet.href && new URL(sheet.href, location.href).origin !== location.origin) continue
    for (const match of original.matchAll(/(?:min-width\s*:|\bwidth\s*>=?)\s*([\d.]+)(px|r?em)\b/gi)) {
      const px = Number(match[1]) * (match[2].toLowerCase() === "px" ? 1 : 16)
      if (px > 0) edges.add(px)
    }
  }
  return [...edges].sort((a, b) => a - b)
}

export function installAppViewport(): AppViewport {
  const declarations: DeclarationPatch[] = []
  const queries: QueryPatch[] = []
  collected = queries
  const fixedLayers = registerFixedCompanions()
  /*
   * Which media rules have been collected already.
   *
   * A rescan walks sheets it has walked before — that is the cheap way to pick
   * up an HMR update — and a query collected twice would record its own SHIFTED
   * text as the author's original, so the next shift would compound on top of
   * the last one. Keyed on the rule rather than on the `MediaList`, because the
   * rule is the object with a stable identity for as long as the sheet is not
   * reparsed.
   */
  const seen = new WeakSet<CSSRule>()
  /*
   * How many top-level rules each sheet had when it was last walked.
   *
   * A pass used to walk every rule of every sheet whenever any `<style>` or
   * `<link>` appeared — 10ms on a host with a few thousand rules, after every
   * hot update and every CSS-in-JS insert. An HMR update or a reparse is a NEW
   * sheet object, and an `insertRule` changes the count, so only sheets that
   * are new or have grown or shrunk are walked again. A sheet that holds an
   * `@import` is never recorded: the imported sheet can load after the walk
   * without its parent's count moving.
   */
  const walked = new WeakMap<CSSStyleSheet, number>()
  /*
   * The vertical half, kept apart: `tall` turns on the first time the top
   * inset is above zero and stays on, and `walkedTall` counts the sheets that
   * have had the vertical pass, as `walked` does for the rest.
   */
  let tall = false
  let tallFixed = false
  let walkedTall = new WeakMap<CSSStyleSheet, number>()
  /*
   * A shorthand whose sides a `var()` hides, as its author wrote it. The
   * horizontal pass writes `left` and `right` out of an `inset` like that, and
   * after it the shorthand reads back empty, so the vertical pass would find
   * no top to move.
   */
  const hiddenInset = new WeakMap<CSSStyleDeclaration, string>()
  let importing = false
  /** The insets the queries are currently written for. */
  let shifted = { dx: 0, dy: 0 }

  /** The document-level sheet the current walk is under. */
  let sheet: CSSStyleSheet = null as unknown as CSSStyleSheet

  const rewriteUnits = (style: CSSStyleDeclaration, axis: Axis = "width"): void => {
    const variable = axis === "width" ? CANVAS_VW : CANVAS_VH
    const has = axis === "width" ? HAS_WIDTH_UNIT : HAS_HEIGHT_UNIT
    /*
     * Names first, values second. `setProperty` replaces a declaration in
     * place rather than appending, so mutating while iterating is safe today —
     * but the list is the thing being indexed and the loop below is the thing
     * writing to it, and that is a coupling no reader should have to check.
     */
    const properties: string[] = []
    for (let index = 0; index < style.length; index += 1) properties.push(style.item(index))
    for (const property of properties) {
      const value = style.getPropertyValue(property)
      // Already ours. The substitution carries `1vw` as its own fallback, so a
      // second pass over a rewritten declaration would match the regex and nest
      // one rewrite inside another. (`--de-vh-box` holds `--de-vh`.)
      if (value.includes(variable)) continue
      if (!has.test(value)) continue
      const priority = style.getPropertyPriority(property)
      const next = rewriteViewportUnits(value, [axis === "height" && FIXED_HEIGHTS.includes(property) ? "box" : axis])
      if (next === value) continue
      style.setProperty(property, next, priority)
      // Recorded even if the engine refused the new value: restoring a
      // declaration to what it already says costs nothing and cannot be wrong.
      declarations.push({ sheet, style, property, value, priority })
    }
  }

  const write = (style: CSSStyleDeclaration, property: string, next: string | null): void => {
    if (next === null) return
    const value = style.getPropertyValue(property)
    const priority = style.getPropertyPriority(property)
    style.setProperty(property, next, priority)
    declarations.push({ sheet, style, property, value, priority })
  }

  const rewriteFixed = (style: CSSStyleDeclaration, keyframe: boolean): void => {
    /*
     * The companions, beside the `position` they describe and at its priority,
     * so whichever rule wins `position` wins them too. Never in a keyframe: a
     * registered property there would animate, and `position` itself does not.
     * A `var()` could resolve to either, so it gets none.
     */
    const position = style.getPropertyValue("position").trim().toLowerCase()
    if (!keyframe && position && !position.includes("var(") && !style.getPropertyValue(FIXED_LEFT)) {
      const priority = style.getPropertyPriority("position")
      for (const [name, value] of position === "fixed" ? COMPANIONS_FIXED : COMPANIONS_NOT_FIXED) {
        style.setProperty(name, value, priority)
        declarations.push({ sheet, style, property: name, value: "", priority: "" })
      }
    }

    /*
     * A shorthand holding a `var()` hides its sides: Tailwind 4 writes
     * `inset: calc(var(--spacing) * 0)`, and its `left` reads back empty until
     * the variable resolves. Read every shorthand before any side is written,
     * because writing a side changes what its shorthand reads back as.
     */
    const hidden = FIXED_SHORTHANDS.map(({ shorthand, left, right }) =>
      style.getPropertyValue(left) || style.getPropertyValue(right) ? "" : style.getPropertyValue(shorthand)
    )
    if (hidden[0]) hiddenInset.set(style, hidden[0])

    for (const [property, side] of FIXED_OFFSETS) {
      const value = style.getPropertyValue(property)
      if (value) write(style, property, rewriteFixedOffset(value, side))
    }
    for (const property of FIXED_WIDTHS) {
      const value = style.getPropertyValue(property)
      if (value) write(style, property, rewriteFixedWidth(value))
    }

    FIXED_SHORTHANDS.forEach(({ shorthand, left, right, sides }, index) => {
      const value = hidden[index]
      const parts = topLevelParts(value)
      // A bare `var()` may stand for several sides, and which is unknowable here.
      if (!parts.length || parts.length > 4 || parts.some((part) => /^var\(/i.test(part))) return
      const [start, end] = sides(parts)
      const nextLeft = rewriteFixedOffset(start, "left")
      const nextRight = rewriteFixedOffset(end, "right")
      if (!nextLeft && !nextRight) return
      const priority = style.getPropertyPriority(shorthand)
      /*
       * Unwound in reverse: the written sides are removed first, then the
       * shorthand is put back, which restores every side. Removing the sides
       * by hand is for engines in which setting a shorthand leaves a side
       * written beside it alone (jsdom does).
       */
      declarations.push({ sheet, style, property: shorthand, value, priority })
      for (const [property, next] of [[left, nextLeft], [right, nextRight]] as const) {
        if (!next) continue
        style.setProperty(property, next, priority)
        declarations.push({ sheet, style, property, value: "", priority: "" })
      }
    })
  }

  /*
   * The vertical pass over one rule: the companions beside `position`, then
   * the top offsets and percentage heights. The same rules as `rewriteFixed`;
   * see there.
   */
  const rewriteTall = (style: CSSStyleDeclaration, keyframe: boolean): void => {
    const position = style.getPropertyValue("position").trim().toLowerCase()
    if (!keyframe && position && !position.includes("var(") && !style.getPropertyValue(FIXED_TOP)) {
      const priority = style.getPropertyPriority("position")
      const kind = position === "fixed" ? "fixed" : position.endsWith("sticky") ? "sticky" : "other"
      for (const [name, value] of VERTICAL_COMPANIONS[kind]) {
        style.setProperty(name, value, priority)
        declarations.push({ sheet, style, property: name, value: "", priority: "" })
      }
    }
    /*
     * A scroll container's pair, beside its `overflow` and at its priority, so
     * the cascade answers for them as it answers for `overflow`: a rule that
     * says `visible` or `clip` hands the sticky offset back with `inherit`.
     * Anything else (a `var()`, `inherit`) could be either, and gets neither.
     */
    const values = OVERFLOWS.map((name) => style.getPropertyValue(name).trim()).filter(Boolean)
    const scroller =
      !values.length || values.some((value) => value.includes("var("))
        ? ""
        : values.some((value) => SCROLLS.test(value))
          ? "box"
          : values.every((value) => STILL.test(value))
            ? "still"
            : ""
    if (!keyframe && scroller && !style.getPropertyValue(STICKY_TOP)) {
      const priority = OVERFLOWS.some((name) => style.getPropertyPriority(name)) ? "important" : ""
      for (const [name, value] of SCROLL_COMPANIONS[scroller]) {
        style.setProperty(name, value, priority)
        declarations.push({ sheet, style, property: name, value: "", priority: "" })
      }
    }
    const hidden = TOP_SHORTHANDS.map(([shorthand, side]) =>
      style.getPropertyValue(side) ? "" : (shorthand === "inset" && hiddenInset.get(style)) || style.getPropertyValue(shorthand)
    )
    for (const property of TOP_OFFSETS) {
      const value = style.getPropertyValue(property)
      if (value) write(style, property, rewriteFixedOffset(value, "top"))
    }
    for (const property of FIXED_HEIGHTS) {
      const value = style.getPropertyValue(property)
      if (value) write(style, property, rewriteFixedWidth(value, FIXED_HELD_Y))
    }
    TOP_SHORTHANDS.forEach(([shorthand, side], index) => {
      const value = hidden[index]
      const parts = topLevelParts(value)
      if (!parts.length || parts.length > 4 || parts.some((part) => /^var\(/i.test(part))) return
      const next = rewriteFixedOffset(parts[0], "top")
      if (!next) return
      const priority = style.getPropertyPriority(shorthand)
      // Unwound in reverse, as in `rewriteFixed`: the side goes, then the
      // shorthand comes back whole.
      declarations.push({ sheet, style, property: shorthand, value, priority })
      style.setProperty(side, next, priority)
      declarations.push({ sheet, style, property: side, value: "", priority: "" })
    })
  }

  const walk = (rules: CSSRuleList, across = true, down = tall): void => {
    for (let index = 0; index < rules.length; index += 1) {
      const rule = rules[index]
      // `cssText` first: one string test answers for the whole rule, and most
      // rules hold no width unit at all, so the per-declaration loop is skipped.
      const style = (rule as CSSStyleRule).style as CSSStyleDeclaration | undefined
      if (style) {
        const text = style.cssText
        /*
         * The fixed pass before the unit pass. A fixed `left: 10vw` has to be
         * moved as well as re-measured, and once the unit pass has written
         * `--de-vw` into it, the value names an editor variable and `movable`
         * leaves it alone. The unit pass does not mind the other order: it
         * skips only values that already hold `--de-vw`. The horizontal pass
         * before the vertical one, so an `inset` is read before either splits it.
         */
        if (across && fixedLayers && FIXED_PROPERTY.test(text)) rewriteFixed(style, "keyText" in rule)
        if (down && tallFixed && VERTICAL_PROPERTY.test(text)) rewriteTall(style, "keyText" in rule)
        if (across && HAS_WIDTH_UNIT.test(text)) rewriteUnits(style)
        if (down && HAS_HEIGHT_UNIT.test(text)) rewriteUnits(style, "height")
      }

      const media = (rule as CSSMediaRule).media as MediaList | undefined
      if (media && !seen.has(rule) && /width|height/i.test(media.mediaText)) {
        seen.add(rule)
        queries.push({ sheet, media, original: media.mediaText })
      }

      // `@media`, `@supports`, `@layer`, `@container`, `@scope` and keyframes
      // all hold rules of their own, and a `vw` inside one is no different from
      // a `vw` at the top level. Nesting means a plain style rule has an (empty)
      // list too, which is why the length is checked rather than the property.
      const nested = (rule as CSSGroupingRule).cssRules as CSSRuleList | undefined
      if (nested && nested.length) walk(nested, across, down)

      // `@import`ed sheets are a separate CSSStyleSheet that never appears in
      // `document.styleSheets`, so nothing else in this walk would reach them.
      const imported = (rule as CSSImportRule).styleSheet as CSSStyleSheet | undefined
      if (imported) {
        importing = true
        const rules = appRules(imported)
        if (rules) walk(rules, across, down)
      }
    }
  }

  /** How much of the window the chrome is holding: both sides together, and the top. */
  const inset = (): { dx: number; dy: number } => {
    const { left, right, top } = appInsets()
    return { dx: left + right, dy: top }
  }
  const same = (a: { dx: number; dy: number }, b: { dx: number; dy: number }) => a.dx === b.dx && a.dy === b.dy

  const shiftQueries = (delta: { dx: number; dy: number }): void => {
    for (const query of queries) {
      const next =
        delta.dx === 0 && delta.dy === 0 ? query.original : shiftCondition(query.original, delta.dx, delta.dy)
      if (query.media.mediaText === next) continue
      try {
        query.media.mediaText = next
      } catch {
        query.media.mediaText = query.original
        continue
      }
      /*
       * An unparseable media query does not throw — it becomes `not all`, which
       * matches nothing and would quietly delete a whole block of the app's
       * styles. `shiftCondition` only ever rewrites plain lengths, so this
       * should not happen; it is checked because the cost of being wrong is a
       * chunk of the app's CSS disappearing with no error anywhere.
       */
      if (/not all/i.test(query.media.mediaText) && !/not all/i.test(query.original)) {
        query.media.mediaText = query.original
      }
    }
    shifted = delta
  }

  /** Drops patches of sheets that are gone, so neither a shift nor `destroy` writes into them. */
  const dropDetached = (): void => {
    const live = <T extends { sheet: CSSStyleSheet }>(list: T[]) => {
      let kept = 0
      for (const patch of list) if (!isDetached(patch.sheet)) list[kept++] = patch
      list.length = kept
    }
    live(declarations)
    live(queries)
  }

  const rescan = (): void => {
    dropDetached()
    if (!tall && appInsets().top > 0) {
      tall = true
      tallFixed = fixedLayers && registerFixedCompanions([FIXED_TOP, FIXED_HELD_Y, STICKY_SELF])
    }
    for (const next of Array.from(document.styleSheets)) {
      const rules = appRules(next)
      if (!rules) continue
      const across = walked.get(next) !== rules.length
      const down = tall && walkedTall.get(next) !== rules.length
      if (!across && !down) continue
      sheet = next
      importing = false
      /*
       * One sheet at a time, so one refusal cannot cost the others.
       *
       * A pass that throws halfway leaves every stylesheet after it unscanned,
       * and because the throw escapes a scheduled task there is nothing on
       * screen to say so. Which declaration an engine might refuse is not
       * knowable from here; that the rest of the document should still be
       * scanned is.
       */
      try {
        walk(rules, across, down)
        if (!importing) {
          walked.set(next, rules.length)
          if (tall) walkedTall.set(next, rules.length)
        }
      } catch {
        continue
      }
      // A sheet that changed can move what the token probe resolves against
      // body (`currentColor`, em, rem), so its memo is stale from here.
      forgetNormalizedCssValues()
    }
    // Unconditionally, not only when the inset has moved: a sheet that arrived
    // since the last pass is holding its author's thresholds, and this is the
    // pass that puts them on the canvas. `shiftQueries` skips a query that
    // already says the right thing, so the queries already shifted cost a
    // string comparison each.
    shiftQueries(inset())
  }

  /*
   * A stylesheet can turn up long after boot: a route's chunk, a lazily
   * inserted `<style>`, an HMR update that rewrites the text of one already
   * there. Two observers rather than one broad one — `characterData` over the
   * whole document would wake this on every text node an app renders, and the
   * text that matters is inside `<head>`.
   *
   * Our own nodes are skipped: the chrome rebuilds whole panels, and the board
   * inserts its view-transition `<style>` on every open and close — a pass
   * landing inside that transition's snapshot is the last thing it needs.
   *
   * The pass runs in the observer's own callback, not in a task queued from
   * it. A task does not run before the next paint: the browser may render
   * between the microtask that reported the mutation and any task after it,
   * and it does. Tailwind's Play CDN regenerates its whole `<style>` each time
   * the app renders a class it has not seen, and with the pass queued as a
   * `setTimeout` the regenerated sheet painted first — the app's `w-screen`
   * shell drew at the window's width inside the canvas for one to three
   * frames, 21 times in 40s of a prototype's scripted playback, which looked
   * like the prototype's own motion jittering. An observer callback is a
   * microtask, and microtasks drain before rendering. Nothing is lost: the
   * observer already batches a task's records into one callback, it runs in a
   * background tab too, and a pass over sheets it has already walked costs a
   * length comparison each.
   */
  const onMutation = (records: MutationRecord[]): void => {
    for (const record of records) {
      if (record.type === "characterData") {
        if (!isOurNode(record.target.parentNode)) return rescan()
        continue
      }
      /*
       * The TARGET, not only the added nodes, and this is the case that gets
       * missed. Filling an empty `<style>` — which is how Angular's runtime and
       * every `textContent =` do it — is a childList mutation whose added node
       * is a TEXT node, and a text node is neither of the two elements below.
       * Caught until now only by accident, when the element itself happened to
       * be inserted in the same batch.
       */
      if (record.target instanceof HTMLStyleElement) {
        if (!isOurNode(record.target)) return rescan()
        continue
      }
      const added = record.addedNodes
      if (!added.length) continue
      if (record.target instanceof Element && record.target.closest("[data-designlayer]")) continue
      for (let index = 0; index < added.length; index += 1) {
        const node = added[index]
        if ((node instanceof HTMLStyleElement || node instanceof HTMLLinkElement) && !isOurNode(node)) {
          return rescan()
        }
      }
    }
  }
  const headObserver = new MutationObserver(onMutation)
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true })
  const bodyObserver = new MutationObserver(onMutation)
  bodyObserver.observe(document.documentElement, { childList: true, subtree: true })

  /*
   * A `<link>` has no rules to read until it has loaded, and its `load` does
   * not bubble — capture on the window is what sees it. Without this a
   * stylesheet added by the app would be scanned by the observer above at the
   * exact moment it is still empty, and never again.
   */
  const onLoad = (event: Event): void => {
    if (event.target instanceof HTMLLinkElement) rescan()
  }
  window.addEventListener("load", onLoad, true)

  /*
   * At most one rewrite per frame. Each one invalidates every rule set in the
   * document, and a panel drag on a high-rate pointer reports several insets a
   * frame. The first in a frame still lands at once — a panel animating from
   * its own frame callback reports once per frame and must not trail a frame
   * behind its padding — and the rest collapse into one more rewrite in the
   * next frame callback, which runs before that frame paints.
   */
  let shiftFrame = 0
  let shiftLate = false
  const stopInsets = onInsetsChange(() => {
    if (shiftFrame) {
      shiftLate = true
      return
    }
    /*
     * The first time the top inset is above zero, the vertical half has not
     * been written yet: one rescan writes it and shifts every query.
     */
    if (!tall && appInsets().top > 0) rescan()
    const delta = inset()
    if (!same(delta, shifted)) shiftQueries(delta)
    shiftFrame = requestAnimationFrame(() => {
      shiftFrame = 0
      if (!shiftLate) return
      shiftLate = false
      // The late report can be the one that raised the top inset (the panels
      // and the stored rulers choice arrive in one boot); nothing else would
      // write the vertical half until a stylesheet changed.
      if (!tall && appInsets().top > 0) rescan()
      const late = inset()
      if (!same(late, shifted)) shiftQueries(late)
    })
  })

  rescan()

  return {
    rescan,
    destroy() {
      stopInsets()
      window.removeEventListener("load", onLoad, true)
      headObserver.disconnect()
      bodyObserver.disconnect()
      if (shiftFrame) cancelAnimationFrame(shiftFrame)
      shiftFrame = 0
      dropDetached()
      for (const query of queries) {
        try {
          query.media.mediaText = query.original
        } catch {
          // The sheet is gone; there is nothing left to put back.
        }
      }
      queries.length = 0
      // Last written wins, so unwinding in reverse restores the earliest value
      // for a declaration this rewrote more than once. A companion this added
      // has an empty `value`, and an empty `setProperty` removes it.
      for (const patch of declarations.reverse()) {
        try {
          patch.style.setProperty(patch.property, patch.value, patch.priority)
        } catch {
          // Same: a rule whose sheet has been replaced has nothing to restore.
        }
      }
      declarations.length = 0
      shifted = { dx: 0, dy: 0 }
      tall = false
      tallFixed = false
      walkedTall = new WeakMap()
    },
  }
}

/**
 * The same condition, asked of the canvas instead of the window.
 *
 * Every length compared against `width` moves the same way and by the same
 * amount, whichever side of the comparison it is on and whichever operator
 * joins them: the app wants to know about `canvas`, the browser can only answer
 * about `window`, and `canvas = window - inset`. So `canvas ≤ 1024` is asked as
 * `window ≤ 1024 + inset`, and a range with a bound on each side shifts both.
 *
 * Exported for the tests, which pin the rewrite as a string rather than through
 * a CSSOM that jsdom would have to be talked into evaluating.
 */
export function shiftCondition(condition: string, delta: number, dy = 0): string {
  const shifted = shiftFeatures(condition, delta, [WIDTH_FEATURE, RANGE_AFTER, RANGE_BEFORE])
  // Heights only when the top is held, so a condition with no top inset is the author's.
  return dy ? shiftFeatures(shifted, dy, [HEIGHT_FEATURE, HEIGHT_RANGE_AFTER, HEIGHT_RANGE_BEFORE]) : shifted
}

function shiftFeatures(condition: string, delta: number, [feature, after, before]: RegExp[]): string {
  const shift = (size: string, unit: string | undefined): string => {
    const value = Number(size)
    if (!Number.isFinite(value)) return `${size}${unit ?? ""}`
    // A unitless length in a media query is only legal as zero, and zero plus
    // the inset is a pixel length like any other.
    if (!unit || unit.toLowerCase() === "px") return `${round(value + delta)}px`
    /*
     * A `rem` threshold cannot be added to a pixel one without deciding what a
     * rem is, and in a media query that is the INITIAL font size rather than
     * the root element's — a distinction the engine is better placed to make
     * than this file. `calc()` hands it back to the engine.
     */
    return `calc(${size}${unit} + ${round(delta)}px)`
  }

  return condition
    .replace(
      feature,
      (_, lead: string, name: string, colon: string, size: string, unit?: string) =>
        `${lead}${name}${colon}${shift(size, unit)}`
    )
    .replace(
      after,
      (_, lead: string, name: string, operator: string, size: string, unit?: string) =>
        `${lead}${name}${operator}${shift(size, unit)}`
    )
    .replace(
      before,
      (_, size: string, unit: string | undefined, operator: string, name: string) =>
        `${shift(size, unit)}${operator}${name}`
    )
}

/** Three decimals is past the precision of any layout and short enough to read. */
function round(value: number): number {
  return Math.round(value * 1000) / 1000
}
