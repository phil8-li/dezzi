/**
 * What the editor knows about a place, and the brief it hands to an agent.
 *
 * Two jobs, and they are one file because they are one contract: the capture
 * side decides which facts survive the page reloading, and the serialize side
 * is the only reader of them. Splitting the two put the cap on `text` in one
 * file and the code that printed a 4KB paragraph in another.
 *
 * CAPTURE runs inside the click that creates a note, so everything here is
 * synchronous. That rules out `resolveElementSource`, which is a sourcemap
 * fetch and sometimes a grep — holding the marker until it lands would mean a
 * pointer gesture that visibly waits. What it does instead is ask the editor
 * store whether the answer is already known (see `sourceOf`), and otherwise
 * report no file rather than a guess.
 *
 * SERIALIZE writes Agentation's `## Page Feedback` format — the same header,
 * the same `### N.` items, the same `**Location:**` / `**Source:**` /
 * `**Feedback:**` fields at the same four detail levels. Agentation runs beside
 * this editor as a companion, and a designer using both should not hand an
 * agent two different documents for the same kind of note. The one thing this
 * says that Agentation never has to is what the designer CHANGED: a direct edit
 * in the Design panel is a note too, written for them, with a `**Change:**`
 * field in place of `**Feedback:**`. The editor writes none of them to source,
 * so every one is a request for the agent.
 */

import { isAngularHost, owningComponentName } from "../core/angular"
import {
  isProjectSourcePath,
  normalizeSourcePath,
  type RewriteElementInfo,
  type RewriteStack,
} from "../core/bridge"
import { appDisplayName } from "../core/app-name"
import { config } from "../core/config"
import { nthOfType } from "../core/element-target"
import { plural } from "../core/format"
import { getState } from "../core/store"
import {
  accessibilitySummary,
  classSummary,
  elementName,
  fullDomPath,
  locationPath,
  nearbyElements,
  nearbyText,
} from "./identify"
import { briefSentBefore, noteMissing } from "./change-state"
import { attributeName, editInstructions, editNoteText, widthLine, widthPhrase } from "./edit-words"
import { editCount, edits } from "./journal"
import { locateSoon, ownerFields } from "./locate"
import type { Mark } from "./sketch"
import { annotations, annotationSettings, noteTargetResolved, pageWidthNow } from "./store"
import type {
  AnnotationRecord,
  AnnotationRect,
  AnnotationTarget,
  EditRecord,
  OutboxItem,
  OutputDetail,
} from "./types"

/** A text node longer than this is an article, not a label — `element-code.ts`'s cap. */
const MAX_TEXT = 120
/** Deep enough to name the feature, short enough that a note is not a stack trace. */
const MAX_COMPONENTS = 5
const MAX_ANCESTRY = 5
const MAX_PATH_DEPTH = 5
/**
 * A Tailwind element carries twenty utilities. A selector spelling all of them
 * is wider than the panel, and stops matching the moment one utility changes —
 * two classes is enough to pick the element out of its siblings and cheap to
 * re-read when it does not.
 */
const MAX_PATH_CLASSES = 2

/**
 * The properties a designer would name, out of the three hundred
 * `getComputedStyle` resolves.
 *
 * Chosen to answer the questions a note actually raises — what colour is it,
 * how is the type set, how big is it, how is it laid out, what is drawn on it.
 * Everything else is noise that pushes the note itself off the top of the
 * agent's context. Only the forensic brief prints these, as
 * `**Computed Styles:**`, and it skips the values that change nothing.
 */
const INTERESTING_STYLES = [
  "color",
  "background-color",
  "border-color",
  "font-size",
  "font-weight",
  "font-family",
  "line-height",
  "letter-spacing",
  "text-align",
  "width",
  "height",
  "padding",
  "margin",
  "border",
  "border-radius",
  "display",
  "position",
  "z-index",
  "flex-direction",
  "justify-content",
  "align-items",
  "gap",
  "opacity",
  "overflow",
  "box-shadow",
  "transform",
] as const

/** Computed values that mean "nothing set here", left out of `**Computed Styles:**`. */
const NO_OP_STYLES = new Set([
  "none",
  "normal",
  "auto",
  "0px",
  "rgba(0, 0, 0, 0)",
  "transparent",
  "static",
  "visible",
])

/* -------------------------------------------------------------------------
 * Capture
 * ---------------------------------------------------------------------- */

/**
 * The vendor bridge as the global holds it, NOT as `whenBridgeReady` hands it
 * over.
 *
 * `whenBridgeReady` wraps `elementInfo` so an Angular host gets an answer from
 * `owningComponentName`, and this module is one of the things that wrapper
 * exists for — but capture is synchronous and the wrapper is behind a promise.
 * So the framework branch is made here, explicitly, and the raw global is only
 * ever asked the React question.
 */
function reactInfo(element: Element): RewriteElementInfo | null {
  const bridge = window.__DEZZI_BRIDGE__
  if (!bridge) return null
  try {
    return bridge.elementInfo(element)
  } catch {
    // The fiber lookup throws on a node React never rendered — an SVG the host
    // injected, or anything inside a third-party widget.
    return null
  }
}

/**
 * Bundlers prefix a renamed class with `_`, so an Angular component arrives as
 * `_ShellComponent`. `bridge.ts` tidies it for the layers tree for the same
 * reason it is tidied here: the server owns the real mapping, and a brief that
 * tells an agent to open `_ShellComponent` names a symbol that is in no file.
 */
function displayName(raw: string | null | undefined): string | null {
  const name = (raw ?? "").replace(/^_+/, "").trim()
  return name || null
}

/** The component whose template authored this element, on either host. A plain HTML page has none. */
function componentNameOf(element: Element): string | null {
  if (config.host.framework === "html") return null
  if (config.host.framework === "angular") return displayName(owningComponentName(element))
  return displayName(reactInfo(element)?.componentName)
}

/**
 * The component stack, INNERMOST FIRST.
 *
 * One order had to be picked and this is the one both hosts produce naturally:
 * React's owner stack already reads that way, and Angular's is built by
 * climbing out of the element. It is also the useful order — the first name is
 * the component whose file the agent opens, and everything after it is
 * context for finding that file. Reversing it would put the least actionable
 * name where the eye lands first.
 */
function componentStack(element: Element): string[] {
  if (config.host.framework === "html") return []
  return config.host.framework === "angular" ? angularStack(element) : reactStack(element)
}

/**
 * Angular has no stack to read, so one is walked.
 *
 * `ng.getOwningComponent` answers for one node, and every element inside a
 * single template answers with the same component — so the walk climbs and
 * keeps only the changes. `owningComponentName` is reused rather than
 * reimplemented because it already handles the two cases that make a naive
 * call return null: a projected `<ng-content>` child, and Angular throwing on
 * a node outside any component tree.
 */
function angularStack(element: Element): string[] {
  const names: string[] = []
  for (
    let node: Element | null = element;
    node && names.length < MAX_COMPONENTS;
    node = node.parentElement
  ) {
    const name = displayName(owningComponentName(node))
    // Consecutive only: a component that renders itself recursively is a real
    // repeat in the stack and collapsing it would hide the nesting.
    if (name && name !== names[names.length - 1]) names.push(name)
  }
  return names
}

function reactStack(element: Element): string[] {
  const info = reactInfo(element)
  if (!info) return []
  const frames = Array.isArray(info.stack) ? info.stack : []
  const names: string[] = []
  for (const candidate of [info.componentName, ...frames.map((frame) => frame.componentName)]) {
    const name = displayName(candidate)
    if (name && name !== names[names.length - 1]) names.push(name)
    if (names.length === MAX_COMPONENTS) break
  }
  return names
}

/**
 * Where this element is written, as far as anything can say without waiting.
 *
 * The store is asked FIRST and it is the only route that works on an Angular
 * host: `context.ts` primes the resolver on selection and patches the answer
 * into the stored `Selection`, so by the time someone annotates the element
 * they have selected, the round trip has usually already happened. Nothing
 * else here may re-derive it — `bridge.ts` is explicit that source resolution
 * has one owner, and this is a read of that owner's result, not a second
 * attempt at it.
 *
 * The fallback walks the frames the synchronous fiber lookup offers, filtered
 * by `isProjectSourcePath` for the reason measured in `bridge.ts`: about half
 * of them symbolicate into a turbopack chunk, and a brief naming
 * `src_components_0w_i7fl._.js:953` sends an agent to open a file that is not
 * source.
 */
interface SourceFacts {
  filePath: string | null
  lineNumber: number | null
  columnNumber: number | null
}

function sourceOf(element: Element): SourceFacts {
  const known = getState().selection.find((entry) => entry.element === element)?.source
  if (known?.filePath) {
    return {
      filePath: known.filePath,
      lineNumber: known.lineNumber || null,
      columnNumber: known.columnNumber || null,
    }
  }

  const info = reactInfo(element)
  if (!info) return { filePath: null, lineNumber: null, columnNumber: null }
  const frames: Array<RewriteElementInfo | RewriteStack> = [
    info,
    ...(Array.isArray(info.stack) ? info.stack : []),
  ]
  for (const frame of frames) {
    const filePath = normalizeSourcePath(frame.filePath)
    if (!isProjectSourcePath(filePath)) continue
    return { filePath, lineNumber: frame.lineNumber || null, columnNumber: frame.columnNumber || null }
  }
  return { filePath: null, lineNumber: null, columnNumber: null }
}

/**
 * Computed styles, or nothing at all.
 *
 * Both ways this can fail are ordinary. A node removed from the tree still
 * answers, with every property resolving to the empty string, which is why
 * empties are dropped rather than reported as facts. A node from a document
 * with no browsing context — anything a `DOMParser` built — has no
 * `defaultView` to ask, and asking anyway is a `TypeError` that would take the
 * whole capture down and lose the note with it.
 *
 * `border` is dropped by the same empty test whenever the four sides differ,
 * because that is the one shorthand `getComputedStyle` refuses to serialize.
 */
function computedStyles(element: Element): Record<string, string> {
  const styles: Record<string, string> = {}
  let declaration: CSSStyleDeclaration | null = null
  try {
    declaration = element.ownerDocument?.defaultView?.getComputedStyle(element) ?? null
  } catch {
    declaration = null
  }
  if (!declaration) return styles
  for (const property of INTERESTING_STYLES) {
    const value = declaration.getPropertyValue(property).trim()
    if (value) styles[property] = value
  }
  return styles
}

/** One of `identify.ts`'s readings, or an empty answer if the node refuses. */
function attempt(read: () => string): string {
  try {
    return read()
  } catch {
    return ""
  }
}

/**
 * `getAttribute("class")`, never `.className`: on an `<svg>` the property is an
 * `SVGAnimatedString` and stringifying it yields `[object SVGAnimatedString]`.
 * Every lucide icon in a host app is one of those, and an icon is a perfectly
 * ordinary thing to annotate.
 */
function classAttribute(element: Element): string {
  return element.getAttribute("class") ?? ""
}

function truncate(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text
}

/**
 * The element's text, collapsed and capped.
 *
 * The cap is not cosmetic. A note pinned to a `<section>` reads `textContent`
 * for the whole feature, and without this the brief opened with two thousand
 * characters of page copy before the sentence the designer actually wrote.
 */
function visibleText(element: Element): string {
  return truncate((element.textContent ?? "").replace(/\s+/g, " ").trim())
}

function ancestryOf(element: Element): AnnotationTarget["ancestry"] {
  const ancestry: AnnotationTarget["ancestry"] = []
  for (
    let node = element.parentElement;
    node && ancestry.length < MAX_ANCESTRY;
    node = node.parentElement
  ) {
    if (node === document.body || node === document.documentElement) break
    ancestry.push({
      tagName: node.tagName.toLowerCase(),
      className: classAttribute(node),
      componentName: componentNameOf(node),
    })
  }
  return ancestry
}

/**
 * Everything worth remembering about the element a note points at.
 *
 * Read once, here, and never re-read: the page under the editor is a dev
 * server that hot-reloads, and a description that changed under the note would
 * be a note about something nobody said. Nothing in this function may throw —
 * the element can already be detached by the time a note is filed against it,
 * and losing the note to that would be strictly worse than a description with
 * empty fields in it.
 *
 * The component stack is gathered unconditionally. It used to be behind a
 * settings switch, which asked the designer to answer a question the editor
 * had already answered for itself — `componentStack` branches on the detected
 * host and comes back empty on a page neither framework rendered, which is the
 * only honest "off" there ever was. What the brief SAYS about the stack is
 * still `outputDetail`'s call, in `renderTarget`.
 */
export function describeElement(element: Element): AnnotationTarget {
  const { filePath, lineNumber, columnNumber } = sourceOf(element)
  const tagName = element.tagName.toLowerCase()
  const target: AnnotationTarget = {
    tagName,
    componentName: componentNameOf(element),
    className: classAttribute(element),
    id: element.getAttribute("id"),
    selector: cssPath(element),
    text: visibleText(element),
    filePath,
    lineNumber,
    columnNumber,
    ancestry: ancestryOf(element),
    computed: computedStyles(element),
    components: componentStack(element),
    name: attempt(() => elementName(element)) || tagName,
    path: attempt(() => locationPath(element)),
    fullPath: attempt(() => fullDomPath(element)),
    nearbyText: attempt(() => nearbyText(element)),
    nearbyElements: attempt(() => nearbyElements(element)),
    accessibility: attempt(() => accessibilitySummary(element)),
    ...ownerOf(element),
  }
  // Where it is written, answered after the click and stored on this target.
  locateSoon(element, target, { onDone: () => noteTargetResolved(target) })
  return target
}

/** The owner fields, or none: capture must not throw. */
function ownerOf(element: Element): Pick<AnnotationTarget, "owner" | "owners"> {
  try {
    return ownerFields(element)
  } catch {
    return {}
  }
}

/* -------------------------------------------------------------------------
 * The selector
 * ---------------------------------------------------------------------- */

/**
 * `CSS.escape` is the only correct answer for a Tailwind class — `hover:bg-red-500/50`
 * has three characters that end a selector early. The fallback exists because
 * this module is also loaded in unit tests, where `CSS` is not defined.
 */
function escapeIdent(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value)
  return value.replace(/([^\w-])/g, "\\$1")
}

/**
 * `#id` only when it resolves to THIS element.
 *
 * `getElementById` returns the first node with the id, which is exactly what
 * devtools does with `#id` — so agreeing with it is the test. An id that is
 * duplicated later in the document still anchors the path for the first one
 * and correctly refuses to for the rest.
 */
function uniqueIdSelector(element: Element): string | null {
  const id = element.getAttribute("id")
  if (!id) return null
  return element.ownerDocument?.getElementById(id) === element ? `#${escapeIdent(id)}` : null
}

/**
 * Whether a sibling answers to the same segment.
 *
 * Asked of the finished segment rather than of the tag, which is the whole
 * point. Two Tailwind buttons that share `px-4` and differ in everything else
 * both match `button.px-4`, so a segment that stopped at the class list
 * silently selected the first of them — and a note pinned to Cancel read in
 * devtools as a note about Save. Classes only disambiguate when they actually
 * do, and this is the test.
 */
function ambiguousAmongSiblings(element: Element, selector: string): boolean {
  const parent = element.parentElement
  if (!parent) return false
  for (const child of Array.from(parent.children)) {
    if (child === element) continue
    try {
      if (child.matches(selector)) return true
    } catch {
      // A class `escapeIdent` could not turn into a legal selector. Unprovable
      // is treated as ambiguous: a position suffix on a selector that did not
      // need one still finds the element, and omitting one that was needed
      // does not.
      return true
    }
  }
  return false
}

/**
 * Classes that will still be there next time.
 *
 * Angular adds and removes `ng-star-inserted` and `ng-tns-c*` as the view
 * changes, so a selector built on one matches now and matches nothing after
 * the next change detection — which reads to whoever pasted it as the element
 * having been deleted.
 */
function isStableClass(name: string): boolean {
  return Boolean(name) && !name.startsWith("ng-")
}

function segmentFor(element: Element): string {
  const tag = element.tagName.toLowerCase()
  const classes = Array.from(element.classList)
    .filter(isStableClass)
    .slice(0, MAX_PATH_CLASSES)
    .map((name) => `.${escapeIdent(name)}`)
    .join("")
  const candidate = `${tag}${classes}`
  if (!ambiguousAmongSiblings(element, candidate)) return candidate
  // Position is the tie-breaker of last resort. `nthOfType` is reused from
  // `element-target` so the index in a pasted selector and the index the
  // source-side writer matches on can never drift apart; CSS counts from one
  // and that function counts from zero.
  return `${candidate}:nth-of-type(${nthOfType(element) + 1})`
}

/**
 * A selector a human can paste into devtools.
 *
 * Capped at five segments, and anchored early on any ancestor with a unique
 * id. A full path from `html` on a modern app is forty segments of `div`, which
 * nobody reads and which breaks on the first layout change; five is short
 * enough to scan and specific enough to land. The cost of the cap is honest —
 * an uncapped path is rooted and a capped one is not, so a five-segment path
 * can match more than one element. It is a way to FIND the thing, not an
 * identity for it, which is what `ancestry` and the component stack are for.
 */
export function cssPath(element: Element): string {
  const segments: string[] = []
  let node: Element | null = element
  let anchored = false
  for (
    ;
    node && segments.length < MAX_PATH_DEPTH;
    node = node.parentElement
  ) {
    const anchor = uniqueIdSelector(node)
    if (anchor) {
      segments.unshift(anchor)
      anchored = true
      break
    }
    if (node === document.body || node === document.documentElement) {
      segments.unshift(node.tagName.toLowerCase())
      anchored = true
      break
    }
    segments.unshift(segmentFor(node))
  }
  if (!anchored && node) {
    for (
      let cur: Element | null = node;
      cur && cur !== document.body && cur !== document.documentElement;
      cur = cur.parentElement
    ) {
      const anchor = uniqueIdSelector(cur)
      if (anchor) return `${anchor} ${segments.join(" > ")}`
    }
  }
  return segments.join(" > ")
}

/* -------------------------------------------------------------------------
 * The outbox
 * ---------------------------------------------------------------------- */

/**
 * An unparseable timestamp sorts to the front rather than to `NaN`, which
 * `Array.sort` would scatter the whole list around. `sort` is stable, so
 * anything that ties keeps the order the two stores were read in.
 */
function timeOf(iso: string): number {
  const at = Date.parse(iso)
  return Number.isFinite(at) ? at : 0
}

/**
 * Notes and edits as one list, oldest first.
 *
 * The merge happens here and nowhere earlier. The two stores are filled by
 * unrelated machinery — one by a pointer gesture, one by every write the editor
 * makes — and joining them at the source would put the writer's hot path
 * through the annotation store for the sake of a list only the panel and the
 * brief ever read.
 *
 * Chronological because that is the only order in which the two kinds make
 * sense together: "I moved this" followed by "and it still looks wrong" is a
 * different report from the same two items the other way round.
 */
export function outboxItems(): OutboxItem[] {
  const items: OutboxItem[] = [
    ...annotations().map(
      (note): OutboxItem => ({ type: "note", at: timeOf(note.createdAt), note })
    ),
    ...edits().map(
      (edit: EditRecord): OutboxItem => ({ type: "edit", at: timeOf(edit.createdAt), edit })
    ),
  ]
  return items.sort((a, b) => a.at - b.at)
}

/** The id a row, a pin and a hover event all name an item by. */
export function outboxId(item: OutboxItem): string {
  return item.type === "note" ? item.note.id : item.edit.id
}

/**
 * ONE NUMBER PER ITEM, the same on the row, the pin and in the brief.
 *
 * The position in `outboxItems()`, counted from one. Notes and edits share the
 * run: the fourth thing that happened in the session is 4 wherever it is shown,
 * so "fix 4" means the same item to the designer reading the panel, the pin on
 * the canvas, and the agent reading the brief.
 */
export function outboxNumbers(items: OutboxItem[] = outboxItems()): Map<string, number> {
  return new Map(items.map((item, index) => [outboxId(item), index + 1]))
}

/** "3 notes and 2 edits", with whichever half is zero left out. */
export function outboxSummary(items: OutboxItem[]): string {
  const notes = items.filter((item) => item.type === "note").length
  const edits = items.length - notes
  return [notes ? plural(notes, "note") : null, edits ? plural(edits, "edit") : null]
    .filter((part): part is string => part !== null)
    .join(" and ")
}

/**
 * How many rows are waiting for the agent: all of them.
 *
 * It used to subtract the edits already in the file. The editor no longer
 * writes edits to source — every edit is a note the agent makes in code — so
 * nothing in the list is ever done before it is sent. It lives here, beside
 * `outboxItems`, so the tab's count and anything else that shows one cannot
 * disagree. No sort: only the number is wanted, and the tab badge asks on
 * every journal announce.
 */
export function owedCount(): number {
  return annotations().length + editCount()
}

/* -------------------------------------------------------------------------
 * The brief
 * ---------------------------------------------------------------------- */

/**
 * Whose components these are, as the field is named.
 *
 * Agentation calls the line `**React:**` because React is all it reads. This
 * editor also reads Angular, and the label is the part of the line an agent
 * acts on: told to look for a React component in an Angular project it will
 * search for a file that was never going to exist, and conclude the brief is
 * describing a different application. So the field keeps Agentation's shape
 * and takes the host's name.
 */
function componentsLabel(): string {
  return config.host.framework === "angular" ? "Angular" : "React"
}

/**
 * `<Routes> <Shell> <Home> <Card>` — OUTERMOST first, the order Agentation
 * prints. The stack is captured innermost first (see `componentStack`), so it
 * is reversed here, at the one place that prints it.
 *
 * With no stack, the owning component alone is a stack of one. The journal
 * captures only that, and so does a note whose file never resolved — where the
 * component name is the one thing the agent has left to search for.
 */
function componentsLine(target: AnnotationTarget | null): string | null {
  const stack = Array.isArray(target?.components) ? target.components : []
  const names = stack.length ? stack : target?.componentName ? [target.componentName] : []
  const owner = stringFact(target?.owner)
  if (!names.length) return owner ? `**${componentsLabel()}:** written in <${owner}>` : null
  const line = `**${componentsLabel()}:** ${[...names].reverse().map((name) => `<${name}>`).join(" ")}`
  // The stack is the parent chain; the owner is whose JSX wrote the element.
  // They differ when the element is passed as a child into another component,
  // and an agent told only the nearest name edits the wrong component.
  return owner && owner !== names[0] ? `${line}, written in <${owner}>` : line
}

/**
 * `**Probable source:**` for a `likely` answer: up to three places, in rank
 * order, worded so nobody reads it as the source. Null otherwise.
 */
function probableSourceLine(target: AnnotationTarget | null): string | null {
  if (!target || target.filePath || target.sourceConfidence !== "likely") return null
  const places = (Array.isArray(target.sourceCandidates) ? target.sourceCandidates : [])
    .filter((candidate) => typeof candidate?.file === "string" && candidate.file)
    .slice(0, 3)
    .map((candidate) => `\`${sourceLabel(candidate.file, candidate.line, null)}\``)
  if (!places.length) return null
  const list = places.length === 1 ? places[0] : `${places.slice(0, -1).join(", ")} or ${places[places.length - 1]}`
  return `**Probable source:** ${list} (not certain: check which one writes this element)`
}

/*
 * An absolute path carries the user's home directory and their name; the tail
 * from `src/` is what an agent working in the repo can use. Anchored on the
 * leading slash so it only ever shortens an ABSOLUTE path:
 * `packages/ui/src/x.tsx` has an `src/` too, and must survive untouched.
 */
const ABSOLUTE_PREFIX = /(^|[\s`])\/(?:[^\n`]*\/)?(?=src\/)/gm

function shortenAbsolutePaths(markdown: string): string {
  return markdown.replace(ABSOLUTE_PREFIX, "$1")
}

/**
 * The path as it is safe to show, with the line and column.
 *
 * `shortenAbsolutePaths` cuts an absolute path to its `src/` tail, but only when
 * there IS an `src/` in it — a monorepo package laid out as `packages/ui/lib`
 * comes through absolute. The last two segments are what the Design tab shows
 * for the same case, and they carry no home directory.
 */
function sourceLabel(
  filePath: string,
  lineNumber: number | null,
  columnNumber: number | null
): string {
  const shortened = shortenAbsolutePaths(filePath)
  const path = shortened.startsWith("/") ? shortened.split("/").slice(-2).join("/") : shortened
  if (!lineNumber) return path
  return columnNumber ? `${path}:${lineNumber}:${columnNumber}` : `${path}:${lineNumber}`
}

function sourceOfTarget(target: AnnotationTarget | null): string | null {
  if (!target?.filePath) return null
  return sourceLabel(target.filePath, target.lineNumber, target.columnNumber ?? null)
}

/**
 * Whether a source path was checked, so the brief may print it plainly.
 *
 * Only the locator's `exact` answer is, and an Angular host's path, which its
 * own resolver gives from the template. Any other path was read off the
 * component stack (the owner-stack resolver, or the first project frame of the
 * fiber) before anything compared it with the files, and an agent that took
 * it as the place edited the shared component one level off.
 */
function sourceChecked(target: AnnotationTarget | null): boolean {
  return target?.sourceConfidence === "exact" || isAngularHost()
}

/** The `**Source:**` line, marked when nothing checked the path. Null with no path. */
function sourceLine(target: AnnotationTarget | null): string | null {
  const source = sourceOfTarget(target)
  if (!source) return null
  return sourceChecked(target)
    ? `**Source:** ${source}`
    : `**Source:** ${source} (from the component stack, not checked: confirm before you edit there)`
}

function stringFact(value: unknown): string {
  return typeof value === "string" ? value : ""
}

/**
 * The heading for a target captured before names were.
 *
 * A note stored by an older build has its tag and text and nothing else this
 * needs, and the brief still has to call it something.
 */
function targetName(target: AnnotationTarget): string {
  const name = stringFact(target.name)
  if (name) return name
  const text = stringFact(target.text)
  return text ? `${target.tagName} "${text.slice(0, 40)}"` : target.tagName
}

/**
 * The page the notes are on: path, query and hash, like Agentation's header.
 */
function pageLabel(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`
}

/**
 * A loopback URL's origin on `localhost`, so `http://127.0.0.1:3051` and
 * `http://[::1]:3051` both print as `http://localhost:3051`.
 *
 * `config.app.url` arrives on `127.0.0.1` so it matches the app chooser's rows,
 * while dev servers and local auth bypasses treat `localhost` as the browser
 * host — the same normalization the Mac app's tab tooltip and the start screen
 * make.
 */
function localhostOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    const host = url.hostname.replace(/^\[|\]$/g, "")
    if (host === "127.0.0.1" || host === "::1") url.hostname = "localhost"
    return url.origin
  } catch {
    return null
  }
}

/**
 * The app's own localhost origin (`http://localhost:3051`) rather than the
 * editor proxy's (`http://localhost:3494`), so an agent with several dev
 * servers running knows which localhost instance the note came from. Falls back
 * to the document's origin when no app URL was injected.
 */
function appOrigin(): string {
  return localhostOrigin(config.app.url) ?? localhostOrigin(window.location.origin) ?? window.location.origin
}

function pageUrl(): string {
  return `${appOrigin()}${pageLabel()}`
}

function appHost(): string {
  try {
    return new URL(appOrigin()).host
  } catch {
    return window.location.host
  }
}

/**
 * Which app, in the words the Agentation companion uses for the same page.
 *
 * The name the editor shows: the Mac app's tab name when the person gave one,
 * else the folder, and the port when there is neither. The companion reads
 * `config.app.name`, the folder, so the two tools name the app the same way
 * except in a renamed tab, where the agent is told the name the person chose.
 * Escaped because it is a package name printed inside markdown, and `my_app`
 * is otherwise an italic.
 */
function appLabel(): string {
  const name = (appDisplayName() ?? "").replace(/[\r\n\t]+/g, " ").trim()
  const label = name || `app on ${appHost()}`
  return label.replace(/[\\`*_[\]<>]/g, "\\$&")
}

/**
 * The size the app is laid out at: the canvas between the editor's panels,
 * the width every breakpoint answers to. The window with the panels in it
 * sent agents to the wrong breakpoint; forensic still names it as Window.
 */
function viewportLabel(): string {
  return `${pageWidthNow().pageWidth ?? window.innerWidth}×${window.innerHeight}`
}

/**
 * The block that answers "it looks fine on my machine". Forensic only, and once
 * per brief rather than once per note, because every note in a brief was made
 * in the same tab at the same size.
 */
function environmentBlock(): string[] {
  return [
    "",
    "**Environment:**",
    `- Viewport: ${viewportLabel()}`,
    `- Window: ${window.innerWidth}×${window.innerHeight}`,
    `- URL: ${pageUrl()}`,
    `- User Agent: ${navigator.userAgent}`,
    `- Timestamp: ${new Date().toISOString()}`,
    `- Device Pixel Ratio: ${window.devicePixelRatio}`,
    "",
    "---",
  ]
}

/**
 * The exact change in code, for the compact brief's one line: the sentence
 * says it to a person, this says it to the agent. Null where the sentence is
 * already exact — a text, an icon, a delete or a move says everything.
 *
 * `class`, `icon`, `text`, `remove` and `reorder` are sentinels rather than CSS
 * properties, the vocabulary `EditRecord.property` documents.
 */
function exactPhrase(edit: EditRecord): string | null {
  if (["remove", "icon", "text", "reorder"].includes(edit.property)) return null
  if (edit.token && edit.to) {
    return `design token ${edit.token.name} for \`${edit.property}\`${edit.from ? ` (was \`${edit.from}\`)` : ""}`
  }
  if (edit.property === "class") {
    return `class attribute \`${edit.to}\` (was \`${edit.from || "none"}\`)`
  }
  const attribute = attributeName(edit.property)
  if (attribute) {
    return `\`${attribute}\` prop \`${edit.to}\`${edit.from ? ` (was \`${edit.from}\`)` : ""}`
  }
  return `\`${edit.property}: ${edit.to}\`${edit.from ? ` (was \`${edit.from}\`)` : ""}`
}

/**
 * One numbered item, note or edit, before it is printed.
 *
 * `target` answers `**Source:**` and the component line; `facts` answers
 * everything that describes the element itself. They differ only for a region:
 * the element under the middle of the box is a fair guess at which file the
 * box is in, and no description at all of the box.
 */
interface BriefItem {
  name: string
  location: string
  target: AnnotationTarget | null
  facts: AnnotationTarget | null
  rect: AnnotationRect | null
  selectedText: string
  /** `Feedback` for a note, `Change` for an edit. */
  field: "Feedback" | "Change"
  /** What the designer wrote, or the sentence the editor wrote for an edit. */
  body: string
  /** An edit's exact change, for the compact line. */
  phrase: string | null
  /** An edit's `**Instructions:**` bullets; empty for a note. */
  instructions: string[]
  /**
   * A note's width sentence, on its own line after `**Feedback:**`, and its
   * short form for the compact line. An edit says it in its instructions.
   */
  width: { line: string; phrase: string } | null
  /** Set when an earlier send that reached the agent queue carried this item. */
  sent: { changeId: string | null } | null
  /** What a drawing marks, under `**Sketch:**`; empty for anything else. */
  sketch: Mark[]
}

/*
 * THERE IS NO `**Status:**` LINE ANY MORE.
 *
 * Each edit used to say whether it was already written, queued for the
 * editor's own Apply, or still only in the browser, because the editor wrote
 * part of a session to source itself and the agent had to skip that part. The
 * editor writes nothing now. Every edit is still only in the browser, so one
 * sentence under the header says it once for all of them.
 */
const EDITS_LEAD =
  "Items with a **Change:** line are edits the designer made in the browser with Dezzi. None of them is in the source yet. Make each one in code, as its **Instructions:** say."

/*
 * An item an earlier send carried is marked, because a send after the first
 * one carries every item still on the list. Unmarked, a "Bring it forward one
 * place" applied twice moves two places and a delete applied twice deletes a
 * sibling. These lines appear only when such an item is in the brief.
 */
const EDITS_LEAD_AFTER_SEND =
  "Items with a **Change:** line are edits the designer made in the browser with Dezzi. Unless an item is marked **Sent before:**, it is not in the source yet. Make each one in code, as its **Instructions:** say."
const SENT_LEAD =
  "Items marked **Sent before:** went to an agent in an earlier change and may already be in the source. Check the code first, and do not make a move or a delete again if it is already done."

function sentLine(sent: { changeId: string | null }): string {
  return `**Sent before:** ${sent.changeId ? `in change ${sent.changeId}` : "yes"}, so check the code before you make it`
}

/** "Drawing on section "Pricing"", or "Drawing on the page" for a drawing whose anchor climbed to `body`. */
export function drawingName(target: AnnotationTarget | null): string {
  return !target || target.tagName === "body" ? "Drawing on the page" : `Drawing on ${targetName(target)}`
}

function noteItem(note: AnnotationRecord): BriefItem {
  const { target } = note
  const region = note.kind === "region"
  const drawing = note.kind === "drawing"
  // The canvas found no element for it once the page settled (`noteMissing`):
  // the agent reads the captured description, and should not hunt the page.
  const gone = noteMissing(note.id) ? " (not found on the page after a reload)" : ""
  const name = region ? "Area selection" : drawing ? drawingName(target) : target ? targetName(target) : "text selection"
  return {
    name: `${name}${gone}`,
    location: region
      ? `region at (${Math.round(note.rect.x)}, ${Math.round(note.rect.y)})`
      : target
        ? stringFact(target.path) || target.selector
        : "unknown",
    target,
    facts: region ? null : target,
    rect: note.rect,
    selectedText: (note.selectedText ?? "").replace(/\s+/g, " ").trim().slice(0, 500),
    field: "Feedback",
    body: note.comment.trim() || "(no comment)",
    phrase: null,
    instructions: [],
    width: noteWidth(note),
    // An item whose run was undone is new work: the code holds none of it.
    sent: briefSentBefore({ type: "note", at: 0, note }) ? { changeId: note.sentIn ?? null } : null,
    sketch: drawing ? ((note.sketch ?? []) as Mark[]) : [],
  }
}

/** A note made below a breakpoint says so, as an edit does; an older note has no width. */
function noteWidth(note: AnnotationRecord): BriefItem["width"] {
  const line = widthLine(note)
  return line ? { line, phrase: widthPhrase(note) } : null
}

function editItem(edit: EditRecord): BriefItem {
  const { target } = edit
  return {
    // Not "the page". An edit with no target is an edit whose element the
    // journal could not describe, and saying "the page" would send an agent
    // looking for a layout-level change that nobody made.
    name: target ? targetName(target) : "an element the editor could not describe",
    location: target ? stringFact(target.path) || target.selector : "unknown",
    target,
    facts: target,
    rect: null,
    selectedText: "",
    field: "Change",
    body: editNoteText(edit),
    phrase: exactPhrase(edit),
    instructions: editInstructions(edit),
    width: null,
    sent: briefSentBefore({ type: "edit", at: 0, edit }) ? { changeId: edit.sentIn ?? null } : null,
    sketch: [],
  }
}

/*
 * The marks say what the designer drew round or at, with each element's path
 * beside its name, and never what to do with it: the first line says so,
 * because "circles" is easy to read as "change this one" and the comment is
 * what says the change. No point data: an agent cannot act on coordinates.
 */
const SKETCH_LEAD = "**Sketch:** shapes the designer drew; the Feedback line says what to do"

/** One mark as a bullet, each element's path after its name. */
function markLine(mark: Mark): string {
  const path = (selector: string | null | undefined): string => (selector ? ` (\`${selector}\`)` : "")
  if (mark.to === undefined) return `- ${mark.words}${path(mark.selector)}`
  // "draws an arrow from A to B": the first " to " outside a quoted name
  // ends A. A link with no text is named "link to /path", so that " to " is
  // skipped.
  const opening = /^(draws an? (?:arrow|line) from )(link to )?/.exec(mark.words)
  if (opening) {
    let quoted = false
    for (let i = opening[0].length; i < mark.words.length; i++) {
      if (mark.words[i] === '"') quoted = !quoted
      else if (!quoted && mark.words.startsWith(" to ", i)) {
        return `- ${mark.words.slice(0, i)}${path(mark.selector)}${mark.words.slice(i)}${path(mark.to)}`
      }
    }
  }
  return `- ${mark.words}${path(mark.selector)}${path(mark.to)}`
}

/** `color: rgb(…); font-size: 14px` — the styles that set something. */
function computedLine(target: AnnotationTarget | null): string {
  const computed = target?.computed && typeof target.computed === "object" ? target.computed : {}
  return Object.entries(computed)
    .filter(([, value]) => typeof value === "string" && value && !NO_OP_STYLES.has(value))
    .map(([property, value]) => `${property}: ${value}`)
    .join("; ")
}

/**
 * One item, at one detail level, in Agentation's field order.
 *
 * Compact is one line and stops. Standard says where the thing is; detailed
 * adds its classes, its box and the words around it; forensic swaps the short
 * location for the full DOM path and adds styles, accessibility and
 * neighbours. Every field is skipped rather than printed empty.
 */
function renderItem(index: number, item: BriefItem, detail: OutputDetail): string[] {
  const { facts, rect, selectedText } = item
  const source = sourceOfTarget(item.target)

  if (detail === "compact") {
    const quote = selectedText
      ? ` (re: "${selectedText.slice(0, 30)}${selectedText.length > 30 ? "..." : ""}")`
      : ""
    const exact = item.phrase ? ` — ${item.phrase}` : ""
    const sent = item.sent ? ` (sent before${item.sent.changeId ? ` in ${item.sent.changeId}` : ""})` : ""
    // Without a resolved source file (static HTML or unmapped DOM), fall back
    // to the element's DOM location so compact lines never strip where it sits.
    const fallback =
      item.sketch.length === 0
        ? item.location && item.location !== "unknown"
          ? item.location
          : rect
            ? `at ${Math.round(rect.x)}, ${Math.round(rect.y)}`
            : ""
        : ""
    const where = source
      ? ` (${source}${sourceChecked(item.target) ? "" : ", not checked"})`
      : fallback
        ? ` (${fallback})`
        : ""
    const width = item.width?.phrase ?? ""
    const marks = item.sketch.length ? ` (${item.sketch.map((mark) => mark.words).join("; ")})` : ""
    return [`${index}. **${item.name}**${where}: ${item.body}${marks}${quote}${exact}${width}${sent}`]
  }

  const lines = [`### ${index}. ${item.name}`]
  const sourced = sourceLine(item.target)
  const components = componentsLine(item.target)
  const probable = probableSourceLine(item.target)
  const classes = facts?.className ? classSummary(stringFact(facts.className)) : ""
  const context = !selectedText ? stringFact(facts?.nearbyText).slice(0, 100) : ""
  const selected = selectedText ? `**Selected text:** "${selectedText}"` : null

  if (detail === "forensic") {
    // A target stored before the full path was captured still says where it
    // is — under the label that is true of what it has.
    const fullPath = stringFact(facts?.fullPath)
    if (fullPath) lines.push(`**Full DOM Path:** ${fullPath}`)
    else if (facts) lines.push(`**Location:** ${item.location}`)
    if (classes) lines.push(`**CSS Classes:** ${classes}`)
    if (rect) {
      lines.push(
        `**Position:** x:${Math.round(rect.x)}, y:${Math.round(rect.y)} (${Math.round(rect.width)}×${Math.round(rect.height)}px)`,
        `**Annotation at:** ${((rect.x / Math.max(window.innerWidth, 1)) * 100).toFixed(1)}% from left, ${Math.round(rect.y)}px from top`
      )
    }
    if (selected) lines.push(selected)
    if (context) lines.push(`**Context:** ${context}`)
    const styles = computedLine(facts)
    if (styles) lines.push(`**Computed Styles:** ${styles}`)
    const accessibility = stringFact(facts?.accessibility)
    if (accessibility) lines.push(`**Accessibility:** ${accessibility}`)
    const neighbours = stringFact(facts?.nearbyElements)
    if (neighbours) lines.push(`**Nearby Elements:** ${neighbours}`)
    if (sourced) lines.push(sourced)
    if (probable) lines.push(probable)
    if (components) lines.push(components)
  } else {
    lines.push(`**Location:** ${item.location}`)
    if (sourced) lines.push(sourced)
    if (probable) lines.push(probable)
    if (components) lines.push(components)
    if (detail === "detailed") {
      if (classes) lines.push(`**Classes:** ${classes}`)
      if (rect) {
        lines.push(
          `**Position:** ${Math.round(rect.x)}px, ${Math.round(rect.y)}px (${Math.round(rect.width)}×${Math.round(rect.height)}px)`
        )
      }
    }
    if (selected) lines.push(selected)
    if (detail === "detailed" && context) lines.push(`**Context:** ${context}`)
  }

  if (item.sent) lines.push(sentLine(item.sent))
  if (item.sketch.length) lines.push(SKETCH_LEAD, ...item.sketch.map(markLine))
  lines.push(`**${item.field}:** ${item.body}`)
  if (item.width) lines.push(item.width.line)
  if (item.instructions.length) lines.push("**Instructions:**", ...item.instructions.map((line) => `- ${line}`))
  lines.push("")
  return lines
}

/** How many selected elements `buildSelectionBrief` describes one by one. */
const MAX_DESCRIBED_SELECTION = 5

/**
 * The few facts the selection brief prints, and none of the rest.
 *
 * `describeElement` reads computed styles, neighbours and accessibility for a
 * note that is filed once. This runs on every change of selection, so it
 * gathers only the lines it writes; the shape is the target's so the same
 * printers serve both.
 */
function selectionTarget(element: Element): AnnotationTarget {
  const { filePath, lineNumber, columnNumber } = sourceOf(element)
  const tagName = element.tagName.toLowerCase()
  return {
    tagName,
    componentName: componentNameOf(element),
    className: classAttribute(element),
    id: element.getAttribute("id"),
    selector: "",
    text: "",
    filePath,
    lineNumber,
    columnNumber,
    ancestry: [],
    computed: {},
    components: componentStack(element),
    name: attempt(() => elementName(element)) || tagName,
    path: attempt(() => locationPath(element)),
    ...ownerOf(element),
  }
}

/**
 * What is selected, in the brief's own words, for an agent that asks.
 *
 * A designer says "make this bigger" in the agent's chat, and "this" is on the
 * canvas. The agent reads it two ways (`shell/agent-host.ts`): as context a
 * panel attaches to the designer's next message, and from `get_selection`.
 * Both get this text, so an element is named here exactly as a note about it
 * would name it — the same heading, location, source and component lines — and
 * an agent that has read one brief can read the other.
 *
 * No computed styles and no neighbours: this says which element, not
 * everything about it. An agent that needs more opens the file the source
 * line names. Empty when nothing is selected.
 *
 * The first line is plain words and names the element, where a brief opens
 * with a heading. An agent's window shows the start of this text as the label
 * of what it attaches to the designer's next message (Antigravity's pill is
 * the first 25 characters), and "## Selected in…" is a label nobody wrote.
 */
export function buildSelectionBrief(elements: Element[]): string {
  if (!elements.length) return ""
  const targets = elements.slice(0, MAX_DESCRIBED_SELECTION).map((element) => selectionTarget(element))
  const what = elements.length === 1 ? targetName(targets[0]) : plural(elements.length, "element")
  const lines: string[] = [
    `Selected in Dezzi: ${what}`,
    `**Page:** ${pageLabel()}`,
    `**App:** ${appLabel()}`,
    `**URL:** ${pageUrl()}`,
    "",
  ]
  targets.forEach((target, index) => {
    const element = elements[index]
    lines.push(`### ${index + 1}. ${targetName(target)}`, `**Location:** ${stringFact(target.path) || cssPath(element)}`)
    const sourced = sourceLine(target)
    if (sourced) lines.push(sourced)
    const probable = probableSourceLine(target)
    if (probable) lines.push(probable)
    const components = componentsLine(target)
    if (components) lines.push(components)
    const classes = target.className ? classSummary(target.className) : ""
    if (classes) lines.push(`**Classes:** ${classes}`)
    lines.push("")
  })
  const more = elements.length - MAX_DESCRIBED_SELECTION
  if (more > 0) lines.push(`${plural(more, "more element")} selected.`)
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}

/** The app's own address for the page on screen, as the brief's URL line prints it. */
export function pageAddress(): string {
  return pageUrl()
}

/**
 * The whole session as markdown an agent can act on, in Agentation's format.
 *
 * ONE list, in the order of `items` — chronological, notes and edits
 * interleaved — and each item numbered by its position, so the numbers are
 * `outboxNumbers`'s and "fix 4" means the same thing in the brief as on the
 * row and the pin. A note prints exactly what Agentation would copy for it.
 *
 * An edit is a note the editor wrote: its last line is `**Change:**`, and one
 * sentence under the header tells the agent that none of them is in the source
 * yet, because the editor previews edits and leaves the code to the agent.
 */
export function buildAnnotationBrief(
  items: OutboxItem[] = outboxItems(),
  detail: OutputDetail = annotationSettings().outputDetail
): string {

  // Every note goes. There is no resolved state to filter out any more — the
  // only way to take a note off this list is to delete it, which removes it
  // from the store, so anything still here is by definition still wanted.
  if (!items.length) {
    return "Nothing to hand over yet. Pin a note on the page, or make a change, and it lands here."
  }

  const briefItems = items.map((item) =>
    item.type === "note" ? noteItem(item.note) : editItem(item.edit)
  )

  const lines: string[] = [`## Page Feedback: ${pageLabel()}`, `**App:** ${appLabel()}`]
  if (detail === "forensic") lines.push(...environmentBlock())
  else {
    lines.push(`**URL:** ${pageUrl()}`)
    if (detail !== "compact") lines.push(`**Viewport:** ${viewportLabel()}`)
  }
  // The changes an earlier send went out as, so an agent can look them up
  // with `get_change` before it repeats one.
  const earlier = [...new Set(briefItems.map((item) => item.sent?.changeId).filter((id): id is string => Boolean(id)))]
  if (earlier.length) lines.push(`**Earlier changes:** ${earlier.join(", ")}`)
  lines.push("")
  const anySent = briefItems.some((item) => item.sent)
  if (briefItems.some((item) => item.field === "Change")) lines.push(anySent ? EDITS_LEAD_AFTER_SEND : EDITS_LEAD, "")
  if (anySent) lines.push(SENT_LEAD, "")

  briefItems.forEach((item, index) => lines.push(...renderItem(index + 1, item, detail)))

  // Collapse the blank lines left where blocks join, and end where the last
  // item ends, as Agentation's copy does.
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}
