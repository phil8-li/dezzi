/**
 * Layers panel: the shared layer graph projected as a Figma-style tree. React
 * component boundaries still supply source-aware names and drag metadata, but
 * never replace the hierarchy used by canvas selection.
 *
 * Two rules keep it cheap on an app that renders 28 areas / 137 projects: a
 * branch is walked only while expanded, and rows are diffed in place.
 */

import { matchSiblingsReply } from "../core/arrange"
import { LAYER_INDENT } from "../core/css/layers"
import { el } from "../core/dom"
import { focusControl, withDezziListeners } from "../core/focus"
import { tipAttrs } from "../core/tooltip"
import { icon, type IconName, type IconSize } from "../core/icons"
import { isDeepSelect } from "../core/keymap"
import { getResolver } from "../core/resolve"
import { scrollerFor } from "../core/scroll"
import { elementName } from "../annotations/identify"
// The tree shows a count of saved styles per row — see `savedKeys`. The layers
// panel takes a reader and the load from the options subsystem, never a verb:
// acting on a saved style is the right panel's job.
import { optionsStore, visibleOptions } from "../options/store"
import { createWriter } from "../core/writer"
import { selectionFor, type EditorContext } from "../core/context"
import type { LayerElement, Selection } from "../core/types"
import { tokens } from "../core/tokens"
import { plural } from "../core/format"
// A function import only, so the cycle with `left.ts` (which mounts this tree)
// is resolved long before either calls it.
import { leftPaneOnScreen } from "./pane"

const INDENT = LAYER_INDENT, INSET = tokens.space["2xs"], MAX_DEPTH = 40
/** Filtering is the only full-tree walk; bound it so typing can never lock up. */
const FILTER_BUDGET = 6000

/** Room the deepest row keeps for its name once the tree is wider than the pane. */
const NAME_ROOM = 120
/** How much of a selected row's name must be on screen for it to count as in view. */
const NAME_PEEK = 48

/**
 * The tree's width floor for its deepest visible row: both tree insets, the
 * row's indent, chevron and glyph, room for a name, and the row's end padding.
 *
 * A floor from depth rather than a width read off the rows, because only the
 * rows near the view are in the document: a width measured from them would
 * change as the tree scrolls vertically and jerk the sideways scroll with it.
 * A painted row with a longer name still widens the tree past this, since the
 * tree is `max-content` wide (`css/layers.ts`).
 */
export function layersReach(depth: number): number {
  const s = tokens.space
  return s["2xs"] * 2 + INSET + depth * INDENT + tokens.icon.action * 2 + s.xs + NAME_ROOM + s.sm
}

/**
 * Where the pane should scroll sideways so a revealed row's name can be read,
 * or null when it already can. All values are in the pane's content
 * coordinates: `start` is the row's chevron, `name` and `end` the two ends of
 * its name's text.
 *
 * `soft` is a reveal the reader caused inside the tree — a click, an arrow
 * key — and a name already on screen there leaves the pane alone, even with
 * its chevron or its tail cut off, so pressing a row never moves it under the
 * pointer. Otherwise the row lands one indent in from the edge, which keeps
 * its parent's glyph column in view as context.
 *
 * A reveal from anywhere else (a click on the canvas) brings the whole span,
 * one indent before the chevron to the end of the name, into view by the
 * shortest move; a span wider than the pane starts one indent in.
 */
export function sidewaysScroll(
  view: { left: number; width: number },
  row: { start: number; name: number; end: number },
  soft = false
): number | null {
  const right = view.left + view.width
  const from = Math.max(0, row.start - INDENT)
  if (soft) return row.name >= view.left && row.name + NAME_PEEK <= right ? null : from
  const to = row.end + tokens.space.sm
  if (from >= view.left && to <= right) return null
  if (to - from > view.width) return from === view.left ? null : from
  return from < view.left ? from : to - view.width
}

/**
 * Where a row sits in its JSX: its own line, and the component line it sits
 * in. The socket's `getSiblings` answers from the parent half, and the drop
 * line names a sibling by its `fromLine`; nothing on the page moves.
 */
interface DragRef { filePath: string; fromLine: number; parentPath: string; parentLine: number }
interface Meta { name: string; tag: string; promoted: boolean; drag: DragRef | null }
/** What `layerKindOf` needs from the cascade, copied out before any row is written. */
interface Look { display: string; flexDirection: string }
interface Row { element: LayerElement; parent: LayerElement | null; depth: number; meta: Meta
  open: boolean; hasChildren: boolean; posinset: number; setsize: number }

function setAttr(node: Element, name: string, value: string | null): void {
  if (value === null) node.removeAttribute(name)
  else if (node.getAttribute(name) !== value) node.setAttribute(name, value)
}

/**
 * The row's type mark, in Figma's vocabulary, decided from what the DOM and
 * the cascade can tell apart.
 *
 * A component wins over whatever it renders as and is the only kind that takes
 * a colour. Then media, vectors and a text leaf. A box with children is a
 * frame, split by layout the way Figma splits auto layout; a box without
 * children is a rectangle.
 *
 * Exported because the inspector's layer header names the selection's kind by
 * this one rule (`section-layer-header.ts`), so the row and the header can
 * never disagree about what an element is.
 */
export type LayerKind = "component" | "image" | "vector" | "text" | "stack-horizontal" | "stack-vertical"
  | "grid" | "frame" | "rectangle"

/**
 * Where Phosphor has no picture yet, the nearest existing glyph stands in:
 * Figma's `#` frame and rounded rectangle both draw as `Square`, and the pen
 * as `Pencil`. The kind is still written on the row (`data-kind`), so swapping
 * a glyph in is one line here.
 */
const KIND_GLYPH: Record<LayerKind, IconName> = {
  component: "Component",
  image: "Image",
  vector: "Vector",
  text: "Type",
  "stack-horizontal": "FlowHorizontal",
  "stack-vertical": "FlowVertical",
  grid: "FlowGrid",
  frame: "Frame",
  rectangle: "Rectangle",
}

const MEDIA = new Set(["img", "picture", "video", "canvas"])

export function layerKindOf(element: LayerElement, promoted: boolean, look: Look | null): LayerKind {
  if (promoted) return "component"
  const tag = element.tagName.toLowerCase()
  if (MEDIA.has(tag)) return "image"
  if (element instanceof SVGElement) return "vector"
  if (!element.firstElementChild) return (element.textContent ?? "").trim() ? "text" : "rectangle"
  const display = look?.display ?? ""
  if (display === "grid" || display === "inline-grid") return "grid"
  if (display === "flex" || display === "inline-flex") {
    return look?.flexDirection.startsWith("column") ? "stack-vertical" : "stack-horizontal"
  }
  return "frame"
}

/**
 * A row's marks, drawn once each and cloned after that.
 *
 * A filter can bring 1,500 rows in at once and each new row carries five marks,
 * so building every `<svg>` from its path data was a measurable share of the
 * keystroke. A marker glyph is decorative and `currentColor` throughout, so a
 * deep clone is indistinguishable from a fresh draw.
 */
const glyphs = new Map<string, SVGSVGElement>()
function glyph(name: IconName, size: IconSize = tokens.icon.marker): Node {
  let drawn = glyphs.get(`${name}@${size}`)
  if (!drawn) glyphs.set(`${name}@${size}`, (drawn = icon(name, size)))
  return drawn.cloneNode(true)
}

/** One row action, restated in place. The glyph is redrawn only when it flips. */
function setAction(button: HTMLElement, on: boolean, mark: IconName, label: string): void {
  if (button.dataset.glyph !== mark) {
    button.dataset.glyph = mark
    button.replaceChildren(glyph(mark))
  }
  setAttr(button, "aria-pressed", String(on))
  // The label names the OUTCOME, not the state: a button that says "Locked"
  // leaves a screen-reader user to guess what pressing it does.
  setAttr(button, "aria-label", label)
  setAttr(button, "title", label)
}

export function installLayersPanel(context: EditorContext): void {
  const resolver = getResolver(context.bridge)
  const writer = createWriter()
  /*
   * Children asked for during one render are asked for once.
   *
   * A filtered render walks the whole tree for matches and then walks the
   * revealed part again to lay out rows, and each `layerChildren` call runs two
   * chrome tests per child. The memo lives for one render only, because the
   * app can re-render between two of ours without telling us.
   */
  let kidsMemo: Map<Element, LayerElement[]> | null = null
  const childrenOf = (element: Element): LayerElement[] => {
    if (!kidsMemo) return resolver.layerChildren(element)
    let kids = kidsMemo.get(element)
    if (!kids) kidsMemo.set(element, (kids = resolver.layerChildren(element)))
    return kids
  }
  let rowTemplate: HTMLElement | undefined
  const search = el("input", {
    class: "de-layer-filter", type: "search", placeholder: "Filter layers",
    "aria-label": "Filter layers",
  }) as HTMLInputElement
  const tree = el("div", { class: "de-layers-tree", role: "tree", "aria-label": "Layers" })
  const indicator = el("div", { class: "de-layer-drop", "aria-hidden": "true", style: "display:none" })
  /*
   * Figma's section header: the title on the left, its actions on the right.
   * Search opens the filter the way Figma's Pages search does, so the field
   * costs no height until it is wanted; it stays open while it holds a query,
   * because a narrowed tree with no visible reason is a tree that looks broken.
   */
  const searchToggle = el("button", {
    class: "de-mini de-layers-search", type: "button", "aria-expanded": "false",
    "aria-controls": "de-layer-filter", ...tipAttrs("Find layer"),
  }, [glyph("Search", tokens.icon.action)]) as HTMLButtonElement
  const foldAll = el("button", {
    class: "de-mini de-layers-fold", type: "button", ...tipAttrs("Collapse all layers"),
  }, [glyph("ChevronsDownUp", tokens.icon.action)]) as HTMLButtonElement
  const header = el("div", { class: "de-section-header de-layers-header" }, [
    el("span", { class: "de-section-title" }, ["Layers"]),
    el("span", { class: "de-section-actions" }, [searchToggle, foldAll]),
  ])
  search.id = "de-layer-filter"
  const filterBand = el("div", { class: "de-layer-filter-band", hidden: true }, [search])

  /**
   * The way out of a filter that matched nothing, offered where the miss is.
   *
   * The sentence used to name no control at all, which on the one screen where
   * the panel is empty left the reader to find the box they had just typed into
   * and delete what they typed. `type="search"` does draw a native clear glyph
   * in WebKit and Blink, but it is mouse-only and Firefox does not draw it, so
   * it cannot be the thing a sentence points at. Focus is pushed back onto the
   * filter afterwards because pressing this button is what removes it from the
   * document — a keyboard user who activated it would otherwise be left on the
   * body with the tree they just restored nowhere near them.
   */
  const clearFilter = el(
    "button",
    {
      class: "de-button",
      type: "button",
      onclick: () => {
        search.value = ""
        request()
        openFilter(true)
      },
    },
    ["Clear filter"]
  )

  /**
   * What the panel says when it has no rows, as a live region OUTSIDE the tree.
   *
   * Two things are wrong with appending a sentence into the tree on each paint,
   * which is what this used to do. A `role="tree"` may own treeitems and groups
   * and nothing else, so a bare div in there is a child a screen reader has no
   * rule for; and a node rebuilt on every render can never be a live region,
   * because every repaint would re-announce a sentence that has not changed.
   *
   * So it is a sibling, built once, and `role="status"` — the same announcement
   * the libraries sign-in problem line makes for the same reason. Typing into
   * the filter until nothing matches moves no focus and swaps no control; a
   * sighted user watches the rows go and a blind user gets silence unless the
   * sentence announces itself. Polite rather than assertive: it is the result of
   * the reader's own keystroke, not an interruption.
   */
  const emptyNote = el("div", { class: "de-empty", role: "status", hidden: true })
  /** The sentence currently announced, so an unchanged repaint stays silent. */
  let emptyShowing = ""

  tree.append(indicator)
  context.slots.left.append(header, filterBand, tree, emptyNote)
  // The pane scrolls sideways for this tree alone, with a thumb along its
  // bottom (`css/left-tabs.ts`, `shell/overlay-scrollbar.ts`); the Controls
  // pane beside it keeps the left panel's clip.
  context.slots.left.setAttribute("data-de-scroll-x", "")

  /** Shows or hides the filter band; `focus` moves the caret into it. */
  function openFilter(open: boolean, focus = open): void {
    const shown = open || search.value.trim() !== ""
    filterBand.hidden = !shown
    setAttr(searchToggle, "aria-expanded", String(shown))
    if (focus && shown) focusControl(search)
  }
  searchToggle.addEventListener("click", () => {
    if (filterBand.hidden) openFilter(true)
    else if (search.value) focusControl(search)
    else {
      openFilter(false)
      focusControl(searchToggle)
    }
  })
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return
    // The first Escape clears the query, the second closes the field.
    event.stopPropagation()
    if (search.value) {
      search.value = ""
      request()
    } else {
      openFilter(false)
      focusControl(searchToggle)
    }
  })
  search.addEventListener("blur", (event) => {
    // Pressing the toggle blurs the field first; let the toggle decide.
    if ((event as FocusEvent).relatedTarget !== searchToggle) openFilter(false, false)
  })
  /*
   * One button, Figma's collapse/expand toggle. Collapse closes every branch;
   * expand opens every branch the walk can reach within `FILTER_BUDGET` rows.
   */
  foldAll.addEventListener("click", () => {
    expandAll = !anyOpen
    overrides = new WeakMap()
    request()
  })

  /**
   * User expand/collapse only. A filter reveals rows without touching it.
   *
   * Weak because every selection writes its ancestors in here, and a route
   * change unmounts them: a strong map would keep every page this session ever
   * visited alive, detached subtrees and all.
   */
  let overrides = new WeakMap<LayerElement, boolean>()
  /** Set by "Expand all": a branch with no override of its own starts open. */
  let expandAll = false
  /** Whether any visible row is an open branch, from the last flatten. */
  let anyOpen = false
  /** The depth of the deepest visible row, from the last flatten; see `paintRows`. */
  let deepest = 0
  /** The tree's width floor last written, so an unchanged one is not rewritten. */
  let reachShown = -1
  const rowByElement = new Map<LayerElement, HTMLElement>()
  const rowInfo = new WeakMap<HTMLElement, Row>()
  const metaCache = new WeakMap<LayerElement, Meta>()
  /** Cached computed Look per element, invalidated on refresh/visibility/settle. */
  const lookCache = new WeakMap<LayerElement, { epoch: number; look: Look }>()
  let lookEpoch = 0
  /** What `display` to put back when the eye is un-hidden; see `toggleVisible`. */
  const restoreDisplay = new WeakMap<LayerElement, string>()
  interface FilterResult {
    query: string
    reveal: Set<LayerElement>
    matched: Set<LayerElement>
    parents: Map<LayerElement, LayerElement | null>
    exhausted: boolean
  }
  let filter: FilterResult | null = null
  /** Search-session caches for filter typing; invalidated on clear, refresh, or host DOM mutation. */
  let filterSessionMeta: WeakMap<LayerElement, { meta: Meta; nameLower: string }> | null = null
  let filterSessionKids: Map<Element, LayerElement[]> | null = null
  let filterObserver: MutationObserver | null = null

  function dropFilterSession(): void {
    filter = null
    filterSessionMeta = null
    filterSessionKids = null
    filterObserver?.disconnect()
    filterObserver = null
  }

  function ensureFilterSession(): void {
    if (!filterSessionMeta) filterSessionMeta = new WeakMap()
    if (!filterSessionKids) filterSessionKids = new Map()
    const Observer =
      typeof MutationObserver === "function"
        ? MutationObserver
        : (typeof window !== "undefined"
            ? (window as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver
            : undefined)
    if (!filterObserver && typeof Observer === "function" && document.body) {
      filterObserver = new Observer((records) => {
        for (const record of records) {
          const target = record.target
          const host = target instanceof Element ? target : target.parentElement
          if (host?.closest("[data-dezzi]")) continue
          if (record.type === "childList") {
            let sawHost = false
            for (const node of record.addedNodes) {
              if (!(node instanceof Element) || !node.closest("[data-dezzi]")) {
                sawHost = true
                break
              }
            }
            if (!sawHost) {
              for (const node of record.removedNodes) {
                if (!(node instanceof Element) || !node.closest("[data-dezzi]")) {
                  sawHost = true
                  break
                }
              }
            }
            if (!sawHost) continue
          }
          dropFilterSession()
          return
        }
      })
      filterObserver.observe(document.body, { childList: true, subtree: true, characterData: true })
    }
  }

  let visible: Row[] = [], focused: LayerElement | null = null, anchor: LayerElement | null = null
  /**
   * Element key -> how many saved styles it has, rebuilt at the top of every
   * render and empty whenever nothing is saved anywhere.
   *
   * Keyed rather than a `Set` so the row can print the count; built once rather
   * than read per row so `buildRow` can skip `describe()` — a bridge call —
   * entirely in the common case. See the note at its use.
   */
  let savedKeys = new Map<string, number>()

  /**
   * The tree and the canvas must agree on what a layer is, so the instance-root
   * test and the display name come from `core/resolve`. Only the drag reference
   * is the panel's own: a row is reorderable where the engine gave it a JSX
   * line to move, and its host component a line to move it within.
   */
  function metaOf(element: LayerElement): Meta {
    const sessionHit = filterSessionMeta?.get(element)
    if (sessionHit) return sessionHit.meta
    const { info, name, isRoot } = resolver.meta(element)
    // The name is read fresh every time, the way the resolver reads it: its
    // text part is live (a counter, a label), and a cached copy kept the first
    // text the row ever showed. What is cached is only what the fiber decides,
    // which the resolver has already memoized and cannot change for the node.
    const cached = metaCache.get(element)
    let meta: Meta
    if (cached) {
      meta = cached.name === name ? cached : { ...cached, name }
    } else {
      const host = info?.stack[1]
      const drag =
        isRoot && info?.filePath && info.lineNumber && host?.filePath && host.lineNumber
          ? { filePath: info.filePath, fromLine: info.lineNumber, parentPath: host.filePath, parentLine: host.lineNumber }
          : null
      meta = { name, tag: element.tagName.toLowerCase(), promoted: isRoot, drag }
      metaCache.set(element, meta)
    }
    if (filterSessionMeta) filterSessionMeta.set(element, { meta, nameLower: meta.name.toLowerCase() })
    return meta
  }

  function filterMetaOf(element: LayerElement): { meta: Meta; nameLower: string } {
    const sessionHit = filterSessionMeta?.get(element)
    if (sessionHit) return sessionHit
    const meta = metaOf(element)
    const entry = filterSessionMeta?.get(element) ?? { meta, nameLower: meta.name.toLowerCase() }
    return entry
  }

  function filterFor(query: string): FilterResult {
    ensureFilterSession()
    // Prefix narrowing: when the new query extends the previous non-exhausted
    // query with no intervening DOM mutation, every match is a strict subset of
    // the previous `matched` set — zero DOM traversal or React fiber lookups.
    if (filter && !filter.exhausted && query.startsWith(filter.query)) {
      const reveal = new Set<LayerElement>()
      const matched = new Set<LayerElement>()
      const parents = filter.parents
      for (const element of filter.matched) {
        const { meta, nameLower } = filterMetaOf(element)
        if (nameLower.includes(query) || meta.tag.startsWith(query)) {
          matched.add(element)
          let cur: LayerElement | null | undefined = element
          while (cur && !reveal.has(cur)) {
            reveal.add(cur)
            cur = parents.get(cur)
          }
        }
      }
      return { query, reveal, matched, parents, exhausted: false }
    }
    const reveal = new Set<LayerElement>()
    const matched = new Set<LayerElement>()
    const parents = new Map<LayerElement, LayerElement | null>()
    let budget = FILTER_BUDGET
    let exhausted = false
    const visit = (element: LayerElement, parent: LayerElement | null, depth: number): boolean => {
      if (budget-- <= 0) {
        exhausted = true
        return false
      }
      if (depth > MAX_DEPTH) return false
      // The tag also matches: rows used to be named by tag, and a search for
      // "button" should still find a button named by its text.
      const { meta, nameLower } = filterMetaOf(element)
      let hit = nameLower.includes(query) || meta.tag.startsWith(query)
      if (hit) {
        matched.add(element)
        parents.set(element, parent)
      }
      for (const child of childrenOf(element)) if (visit(child, element, depth + 1)) hit = true
      if (hit) {
        reveal.add(element)
        if (!parents.has(element)) parents.set(element, parent)
      }
      return hit
    }
    for (const root of childrenOf(document.body)) visit(root, null, 0)
    return { query, reveal, matched, parents, exhausted }
  }

  /** The rows that should be on screen. Collapsed branches are never walked. */
  function flatten(): Row[] {
    const query = search.value.trim().toLowerCase()
    if (!query && (filter || filterSessionMeta)) dropFilterSession()
    const found = query ? (filter?.query === query ? filter : (filter = filterFor(query))) : null
    const rows: Row[] = []
    anyOpen = false
    deepest = 0
    const walk = (element: LayerElement, parent: LayerElement | null, depth: number, posinset: number, setsize: number) => {
      const kids = childrenOf(element).filter((k) => !found || found.matched.has(element) || found.reveal.has(k))
      const open = overrides.get(element) ??
        ((expandAll && rows.length < FILTER_BUDGET) || Boolean(found && kids.some((k) => found.reveal.has(k))))
      rows.push({ element, parent, depth, meta: metaOf(element), open, hasChildren: kids.length > 0, posinset, setsize })
      if (depth > deepest) deepest = depth
      if (open && kids.length) anyOpen = true
      if (!open || depth >= MAX_DEPTH) return
      kids.forEach((kid, index) => walk(kid, element, depth + 1, index + 1, kids.length))
    }
    const roots = childrenOf(document.body).filter((root) => !found || found.reveal.has(root))
    roots.forEach((root, index) => walk(root, null, 0, index + 1, roots.length))
    return rows
  }

  function buildRow(row: Row, selected: Set<LayerElement>, focusTarget: LayerElement | null, isHidden: boolean,
    look: Look | null, block: string) {
    let node = rowByElement.get(row.element)
    if (!node) {
      // Built once and cloned: a filter can bring in a thousand rows in one
      // keystroke, and a deep clone is several times cheaper than `el()` per node.
      const fresh = (rowTemplate ??= el("div", { class: "de-layer", role: "treeitem" }, [
        el("span", { class: "de-layer-twisty", "aria-hidden": "true" }),
        el("span", { class: "de-layer-icon", "aria-hidden": "true" }),
        el("span", { class: "de-layer-name" }),
        /*
         * How many saved styles this element has, if any.
         *
         * This restores the one capability the design-options split dropped.
         * The floating browser carried a "Saved variants" tab listing every
         * element in the app with a saved style — the only cross-element view
         * of them there has ever been — and it went with the window.
         *
         * It is better here than it was there. That tab could not act on a row
         * without `findElement()`, forty lines that re-derived a selection by
         * tag-scanning the document and failed outright for any element not on
         * the current screen. This tree already HAS the element, so pressing a
         * row selects it and its saved styles appear in the right panel, where
         * every verb that acts on them already lives.
         *
         * A count rather than a dot, because "this one has styles saved against
         * it" and "this one has four" are different facts and the second is the
         * one that makes a reader open it. Empty unless there is something to
         * say, so the overwhelmingly common row costs one empty span.
         */
        el("span", { class: "de-layer-saved" }),
        // The strip hangs off a zero-wide anchor that sticks to the pane's
        // visible end, so it stays in view when the tree scrolls sideways.
        el("span", { class: "de-layer-end" }, [
          el("span", { class: "de-layer-actions" }, [
            el("button", { class: "de-layer-action", type: "button", "data-action": "lock" }),
            el("button", { class: "de-layer-action", type: "button", "data-action": "eye" }),
            el("button", { class: "de-layer-action de-layer-action--danger", type: "button",
              "data-action": "delete" }),
          ]),
        ]),
      ])).cloneNode(true) as HTMLElement
      // open-pencil stops the press on the action itself rather than filtering
      // it out of the row handler. Same here, and on both events: pointerdown
      // is what would otherwise begin a row drag, click is what would select.
      const strip = (fresh.lastElementChild as HTMLElement).firstElementChild as HTMLElement
      strip.addEventListener("pointerdown", (event) => event.stopPropagation())
      strip.addEventListener("click", (event) => {
        event.stopPropagation()
        const action = (event.target as Element).closest<HTMLElement>(".de-layer-action")
        const current = rowInfo.get(fresh)
        if (!action || !current) return
        if (action.dataset.action === "lock") toggleLock(current)
        else if (action.dataset.action === "delete") deleteRow(current)
        else toggleVisible(current)
      })
      node = fresh
      rowByElement.set(row.element, node)
    }
    rowInfo.set(node, row)
    const [twisty, typeMark, label, saved, end] = Array.from(node.children) as HTMLElement[]
    const [lock, eye, remove] = Array.from((end.firstElementChild as HTMLElement).children) as HTMLElement[]
    const openState = row.hasChildren ? String(row.open) : null
    // Rows are recycled across renders, so the twisty is toggled by presence
    // rather than rebuilt — a fresh <svg> per frame would churn the whole tree.
    if (row.hasChildren && twisty.childElementCount === 0) twisty.append(glyph("ChevronRight", tokens.icon.marker))
    else if (!row.hasChildren && twisty.childElementCount > 0) twisty.replaceChildren()
    // Same reason the mark is remembered on the node: it can only change when
    // the element does, and redrawing it is another whole <svg>.
    // Figma draws its type marks at 16 beside 11px names; `icon.action` is the
    // chrome's row glyph and keeps that proportion beside 12px names.
    const kind = layerKindOf(row.element, row.meta.promoted, look)
    const mark = KIND_GLYPH[kind]
    if (typeMark.dataset.kind !== kind) typeMark.dataset.kind = kind
    if (typeMark.dataset.glyph !== mark) {
      typeMark.dataset.glyph = mark
      typeMark.replaceChildren(glyph(mark, tokens.icon.action))
    }
    /*
     * The name, and a way to read the half of it the panel cut off.
     *
     * A row is 240px wide less an indent that grows with depth, a twisty, a
     * type glyph and an action strip, so `.de-layer-name` ellipsises early and
     * does it on the TAIL — which for the names this tree prints is the
     * identifying part. `ProjectCardGrid`, `ProjectCardGridItem` and
     * `ProjectCardGridItemMedia` are one string at this width, and three levels
     * deep they are one string with room to spare. Truncation with no way to
     * the full value is the escalation this fixes; the app chooser's trigger is
     * the precedent.
     *
     * `title` rather than the chrome's `tip()`, and the loop forces the choice:
     * rows are RECYCLED across renders, so a `tip()` bound to a node would have
     * to be rebound every time that node is handed to a different element.
     * `tip` writes an attribute anyway and the tooltip reads `title` and
     * borrows it (`core/tooltip.ts`), so the plain attribute gets the same card
     * with nothing to keep in sync.
     *
     * Guarded like the text above it, because this runs once per visible row
     * per repaint and an attribute write that changes nothing still dirties
     * style.
     */
    // The tag rides along in the tip and the description, so naming a layer
    // after its text or id never hides what element it is.
    const tagged = row.meta.name === row.meta.tag ? null : row.meta.tag
    const tipText = tagged ? `${row.meta.name} · ${tagged}` : row.meta.name
    if (label.textContent !== row.meta.name) label.textContent = row.meta.name
    if (label.title !== tipText) label.title = tipText
    setAttr(node, "aria-description", tagged)
    /*
     * Read off the store rather than remembered, for the same reason the hidden
     * state below is: this changes from a surface that is not this tree —
     * saving a style happens in the right panel — so a row that cached it would
     * go stale the moment it did.
     *
     * `savedKeys` is built once per render and is EMPTY for any session that
     * has never saved a style, which is almost all of them. That is what keeps
     * this free: `describe()` costs a bridge call per row, and asking for one
     * on every row of every repaint to answer a question whose answer is
     * usually "none" would be the expensive way to draw nothing. When the set
     * is empty no row is described at all.
     */
    const savedCount = savedKeys.size === 0 ? 0 : savedKeys.get(describe(row.element).key) ?? 0
    const savedText = savedCount > 0 ? String(savedCount) : ""
    if (saved.textContent !== savedText) saved.textContent = savedText
    setAttr(
      saved,
      "aria-label",
      savedCount > 0
        ? `${plural(savedCount, "saved style")} on ${row.meta.name}`
        : null
    )
    setAttr(saved, "title", savedCount > 0 ? "Saved styles. Select this layer to use them." : null)
    // The stylesheet rotates the twisty off its own aria-expanded; the row
    // carries the state a screen reader actually reads.
    setAttr(twisty, "aria-expanded", openState)
    const isLocked = context.getState().locked.has(row.element)
    setAction(lock, isLocked, isLocked ? "Lock" : "LockOpen", `${isLocked ? "Unlock" : "Lock"} ${row.meta.name}`)
    setAction(eye, isHidden, isHidden ? "EyeOff" : "EyeOpen", `${isHidden ? "Show" : "Hide"} ${row.meta.name}`)
    // Not through `setAction`: that one writes `aria-pressed`, which would
    // announce delete as a toggle that is currently off.
    if (remove.dataset.glyph !== "Trash") {
      remove.dataset.glyph = "Trash"
      remove.replaceChildren(glyph("Trash"))
    }
    setAttr(remove, "aria-label", `Delete ${row.meta.name}`)
    setAttr(remove, "title", `Delete ${row.meta.name}`)
    // The drag state is restated here rather than left where `dragstart` put
    // it, because this line rewrites the whole attribute and a render can
    // happen mid-drag for reasons that have nothing to do with the drag — the
    // saved-style counts repaint the tree whenever the right panel writes one.
    // A lift held only on the node would come off under the next repaint and
    // never come back.
    setAttr(node, "class", `de-layer${row.meta.promoted ? " de-layer--component" : ""}` +
      `${isLocked ? " de-layer--locked" : ""}${isHidden ? " de-layer--hidden" : ""}` +
      `${draggedElement() === row.element ? " de-layer--dragging" : ""}${block}`)
    setAttr(node, "style", `padding-left:${INSET + row.depth * INDENT}px`)
    setAttr(node, "aria-expanded", openState)
    setAttr(node, "aria-selected", String(selected.has(row.element)))
    setAttr(node, "aria-level", String(row.depth + 1))
    setAttr(node, "aria-posinset", String(row.posinset))
    setAttr(node, "aria-setsize", String(row.setsize))
    setAttr(node, "tabindex", row.element === focusTarget ? "0" : "-1")
    node.draggable = Boolean(row.meta.drag)
    return node
  }

  /**
   * Figma's selection block, as one class suffix per row in `[start, end)`.
   *
   * Tracks `anchorDepth` from row 0 so a slice starting inside a selected
   * ancestor's open subtree gets exact `de-layer--in-selection` / join classes
   * while allocating only `end - start` strings instead of `rows.length`.
   */
  function selectionBlocksSlice(rows: Row[], selected: Set<LayerElement>, start: number, end: number): string[] {
    const sliceLen = Math.max(0, end - start)
    if (selected.size === 0 || sliceLen === 0) return new Array<string>(sliceLen).fill("")
    const windowStart = Math.max(0, start - 1)
    const windowEnd = Math.min(rows.length, end + 1)
    const windowLen = windowEnd - windowStart
    const lit = new Uint8Array(windowLen)
    const child = new Uint8Array(windowLen)
    let anchorDepth = -1
    for (let i = 0; i < windowEnd; i += 1) {
      const row = rows[i]
      if (anchorDepth >= 0 && row.depth <= anchorDepth) anchorDepth = -1
      const isSelected = selected.has(row.element)
      const isChild = anchorDepth >= 0
      if (isSelected && anchorDepth < 0) anchorDepth = row.depth
      if (i >= windowStart) {
        const w = i - windowStart
        child[w] = isChild ? 1 : 0
        lit[w] = isSelected || isChild ? 1 : 0
      }
    }
    const out = new Array<string>(sliceLen)
    for (let i = 0; i < sliceLen; i += 1) {
      const w = start + i - windowStart
      if (!lit[w]) {
        out[i] = ""
        continue
      }
      out[i] =
        `${child[w] ? " de-layer--in-selection" : ""}` +
        `${w > 0 && lit[w - 1] ? " de-layer--join-up" : ""}` +
        `${w + 1 < windowLen && lit[w + 1] ? " de-layer--join-down" : ""}`
    }
    return out
  }

  function render(): void {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    behind = false
    const hasQuery = search.value.trim() !== ""
    if (hasQuery) {
      ensureFilterSession()
      kidsMemo = filterSessionKids
    } else {
      kidsMemo = new Map()
    }
    try {
      visible = flatten()
    } finally {
      kidsMemo = null
    }
    const state = context.getState()
    /*
     * One pass over the saved sets, not one lookup per row.
     *
     * Built from the store rather than from the rows because the store is the
     * smaller side by orders of magnitude: a tree is hundreds of rows and the
     * sets are however many elements somebody has actually saved a style on,
     * which is usually none. An empty map here is what lets `buildRow` skip its
     * bridge call entirely.
     */
    savedKeys = new Map()
    for (const [key, set] of Object.entries(state.optionSets)) {
      const count = visibleOptions(set).length
      if (count > 0) savedKeys.set(key, count)
    }
    paintRows(state)
    const foldLabel = anyOpen ? "Collapse all layers" : "Expand all layers"
    if (foldAll.getAttribute("aria-label") !== foldLabel) {
      for (const [name, value] of Object.entries(tipAttrs(foldLabel))) foldAll.setAttribute(name, value)
      foldAll.replaceChildren(glyph(anyOpen ? "ChevronsDownUp" : "ChevronsUpDown", tokens.icon.action))
    }
  }

  /*
   * Only the rows near the view are in the document.
   *
   * A selection deep in a big page opens every ancestor and a filter can match a
   * thousand rows. Each row in the document cost a style read and a diff on
   * every paint, and — however little `content-visibility` let it draw — a
   * share of every frame the page painted afterwards: scrolling the app with an
   * outline up re-layerized the chrome, every row included, at 60fps. Rows are
   * a fixed height, so the slice is arithmetic: what the scroller shows plus a
   * margin either side, with the rest of the list held open by padding, so the
   * scrollbar and every offset read as they would with all of them present.
   *
   * A scroller with no height — JSDOM, a panel not yet laid out — gets every
   * row, which is the old behavior exactly.
   */
  const ROW = tokens.size.rowHeight
  const MARGIN_ROWS = 20
  let pane: HTMLElement | null = null
  /** Where row 0 sits in the scroller's content, from the last paint. */
  let origin = 0
  let sliceStart = 0, sliceEnd = 0

  /** The tree's scroller, found once the tree is in the document, and followed. */
  function scroller(): HTMLElement | null {
    if (pane || !tree.isConnected) return pane
    pane = scrollerFor(tree)
    pane?.addEventListener("scroll", followView, { passive: true })
    if (pane && typeof ResizeObserver !== "undefined") new ResizeObserver(followView).observe(pane)
    return pane
  }

  function paintRows(state = context.getState()): void {
    const total = visible.length
    // A list no longer than the margins is painted whole, without measuring:
    // reading the scroller forces a layout, which on a short tree — the one
    // every page boots with — buys nothing.
    const pane = total > MARGIN_ROWS * 2 ? scroller() : null
    const view = pane?.clientHeight ?? 0
    let start = 0, end = total, scrollTo: number | null = null
    if (pane && view > 0) {
      origin = tree.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop
      let top = pane.scrollTop
      const at = reveal ? visible.findIndex((row) => row.element === reveal) : -1
      if (at !== -1) {
        // `scrollIntoView({ block: "nearest" })`, worked out rather than asked:
        // the row may not be in the document until this paint puts it there.
        const rowTop = origin + at * ROW
        if (rowTop < top) top = rowTop
        else if (rowTop + ROW > top + view) top = rowTop + ROW - view
        if (top !== pane.scrollTop) scrollTo = top
      }
      start = Math.max(0, Math.floor((top - origin) / ROW) - MARGIN_ROWS)
      end = Math.min(total, Math.ceil((top - origin + view) / ROW) + MARGIN_ROWS)
    }
    sliceStart = start
    sliceEnd = end
    const rows = start === 0 && end === total ? visible : visible.slice(start, end)
    const selected = new Set(state.selection.map((entry) => entry.element))
    const focusTarget = rows.some((r) => r.element === focused) ? focused : rows[0]?.element ?? null
    // Hidden is read back off the cascade rather than remembered, so a row is
    // right about an element the app itself hid. Every row is read here, before
    // any row is written, so the reads cost one style flush between them rather
    // than one per row after the first write. Until the page's first frame the
    // inline answer stands in (see `settled`).
    const looks = rows.map((row): Look => {
      if (!settled) {
        const inline = (row.element as HTMLElement).style
        return { display: (row.element as HTMLElement).hidden === true ? "none" : inline?.display ?? "",
          flexDirection: inline?.flexDirection ?? "" }
      }
      const cached = lookCache.get(row.element)
      if (cached && cached.epoch === lookEpoch) return cached.look
      const style = getComputedStyle(row.element)
      const look = { display: style.display, flexDirection: style.flexDirection }
      lookCache.set(row.element, { epoch: lookEpoch, look })
      return look
    })
    const blocks = selectionBlocksSlice(visible, selected, start, end)
    tree.style.paddingTop = start > 0 ? `${start * ROW}px` : ""
    tree.style.paddingBottom = end < total ? `${(total - end) * ROW + tokens.space.sm}px` : ""
    let cursor = indicator.nextSibling
    rows.forEach((row, index) => {
      const look = looks[index]
      const node = buildRow(row, selected, focusTarget, look.display === "none", look, blocks[index])
      if (node === cursor) cursor = cursor.nextSibling
      else tree.insertBefore(node, cursor)
    })
    while (cursor) {
      const next: ChildNode | null = cursor.nextSibling
      const stale = rowInfo.get(cursor as HTMLElement)
      if (stale) rowByElement.delete(stale.element)
      tree.removeChild(cursor)
      cursor = next
    }
    paintEmpty()
    const reach = layersReach(deepest)
    if (reach !== reachShown) {
      reachShown = reach
      tree.style.setProperty("--de-layers-reach", `${reach}px`)
    }
    // Never smooth: selection can change faster than a smooth scroll settles.
    if (pane && scrollTo !== null) pane.scrollTop = scrollTo
    else if (reveal && !(pane && view > 0)) {
      // A row spans the whole tree, so the browser's inline `nearest` would
      // nudge the pane sideways; `revealSideways` owns that axis.
      const sideways = scroller()
      const left = sideways?.scrollLeft ?? 0
      rowByElement.get(reveal)?.scrollIntoView({ block: "nearest" })
      if (sideways && sideways.scrollLeft !== left) sideways.scrollLeft = left
    }
    if (reveal) {
      const target = reveal
      const soft = revealSoft
      if (revealFrame) cancelAnimationFrame(revealFrame)
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0
        if (showing()) revealSideways(target, soft)
      })
    }
    reveal = null
    revealSoft = false
  }

  /** Scrolls the pane sideways, only when it must, so the revealed row's name is on screen. */
  function revealSideways(element: LayerElement, soft: boolean): void {
    const node = rowByElement.get(element)
    const sideways = scroller()
    if (!node || !sideways || sideways.clientWidth === 0) return
    const origin = sideways.getBoundingClientRect().left - sideways.scrollLeft
    const [twisty, , label] = Array.from(node.children) as HTMLElement[]
    // The name's box runs to the row's end; its TEXT is what has to show.
    const text = document.createRange()
    text.selectNodeContents(label)
    const name = label.getBoundingClientRect().left - origin
    const target = sidewaysScroll(
      { left: sideways.scrollLeft, width: sideways.clientWidth },
      { start: twisty.getBoundingClientRect().left - origin, name, end: name + text.getBoundingClientRect().width },
      soft
    )
    if (target !== null && target !== sideways.scrollLeft) sideways.scrollLeft = target
  }

  /** Repaints the slice when the view has run past the rows painted for it. */
  let sliceFrame = 0
  function followView(): void {
    if (sliceFrame) return
    sliceFrame = requestAnimationFrame(() => {
      sliceFrame = 0
      const view = pane?.clientHeight ?? 0
      if (!pane || view === 0 || !showing()) return
      const first = Math.floor((pane.scrollTop - origin) / ROW)
      const last = Math.ceil((pane.scrollTop - origin + view) / ROW)
      if ((first < sliceStart && sliceStart > 0) || (last > sliceEnd && sliceEnd < visible.length)) paintRows()
    })
  }

  /*
   * When the tree repaints, and when it does not.
   *
   * A row click used to paint the whole tree three times (the selection write,
   * `activate`, the scope write) and a delete three more; every nudge painted
   * it once per auto-repeat; and all of it ran with the panel closed or on the
   * other tab. Three rules now:
   *
   * - Work done on the tree's own behalf runs inside `batch`, which owes one
   *   paint and pays it, synchronously, when the work is done — so `activate`
   *   can still move focus onto a row that exists.
   * - A refresh (a nudge, a drag end, an undo) paints on the next frame, once,
   *   however many arrive before it.
   * - Nothing paints while the tree cannot be seen. It is marked `behind` and
   *   painted the moment it is shown again.
   *
   * A store change that IS visible still paints synchronously, because the
   * canvas and the tests read the rows straight after selecting.
   */
  let batching = 0, owed = false, behind = false, frame = 0, revealFrame = 0
  /** Whether the page has had its first frame since the tree was installed. */
  let settled = false
  /** The row to bring into view on the next paint; set by a selection change. */
  let reveal: LayerElement | null = null
  /** Whether that reveal came from the tree itself — a click, a key; see `sidewaysScroll`. */
  let revealSoft = false
  // The left panel's one rule for "this pane can be seen".
  const showing = (state = context.getState()) => leftPaneOnScreen(state, "layers")

  function request(): void {
    if (batching) owed = true
    else if (!showing()) behind = true
    else render()
  }

  function batch(work: () => void): void {
    batching += 1
    try {
      work()
    } finally {
      batching -= 1
      if (!batching && owed) {
        owed = false
        request()
      }
    }
  }

  /**
   * The two empty states, and neither of them is "wait".
   *
   * The no-filter branch used to read `Waiting for the app.`, which is a promise
   * the panel cannot keep: a route that renders nothing the layer resolver
   * accepts leaves that sentence on screen forever, and a left rail claiming to
   * be waiting is indistinguishable from a left rail that is broken. It is also
   * the panel's only chance to say what a layer IS, and it spent it on a verb.
   *
   * The filter branch names the query rather than "that filter", because the
   * reader has typed several by now, and hands over the control that undoes it.
   */
  function paintEmpty(): void {
    const query = search.value.trim()
    const sentence = visible.length
      ? ""
      : query
        ? `No layers match “${query}”. Try another name.`
        : "No layers yet. Use the page, or select an element on it."
    if (sentence === emptyShowing) return
    emptyShowing = sentence
    emptyNote.hidden = !sentence
    if (!sentence) emptyNote.replaceChildren()
    else if (query) emptyNote.replaceChildren(`${sentence} `, clearFilter)
    else emptyNote.replaceChildren(sentence)
  }

  /** The row as a writable target: the record a selection holds, for this row. */
  function describe(element: LayerElement): Selection {
    return selectionFor(context, element)
  }

  /**
   * The eye is a real edit, so it goes through the writer every other panel
   * writes through: `display: none` previews now and becomes a note for the
   * agent like every direct edit, and Cmd+Z undoes it like any other change.
   *
   * Showing has to name a value — `applyStyles` sets, it cannot unset — so the
   * display the element had when it was hidden is kept for the trip back.
   * Without that a hidden flex row would come back as a block and quietly
   * restack its children. `block` is only the fallback for something this
   * session never hid itself.
   */
  function toggleVisible(row: Row): void {
    const shown = getComputedStyle(row.element).display
    const hidden = shown === "none"
    if (!hidden) restoreDisplay.set(row.element, shown)
    const value = hidden ? restoreDisplay.get(row.element) ?? "block" : "none"
    const summary = `${hidden ? "Show" : "Hide"} ${row.meta.name}`
    lookEpoch += 1
    // Through `refresh`, not just this tree's own paint: the writer notifies no
    // panel, and the Design tab would go on showing the display it had before.
    batch(() => {
      writer.applyStyles(describe(row.element), [{ property: "display", value }], summary)
      context.refresh()
    })
  }

  /**
   * Delete from the tree, keeping the keyboard where it was.
   *
   * A row acts on the whole selection when it is part of it — pressing Delete
   * after shift-picking six rows deletes six, which is the only reading of that
   * gesture — and on itself alone otherwise, because the trash icon on a row
   * points at that row whatever else happens to be selected.
   *
   * Where focus lands is decided BEFORE the write. Afterwards the rows are gone
   * and `visible` has been rebuilt, so there is nothing left to compute it
   * from; a tree that drops focus to the body on Delete cannot be driven from
   * the keyboard at all.
   */
  function deleteRow(row: Row): void {
    const selection = context.getState().selection
    const inSelection = selection.some((entry) => entry.element === row.element)
    const targets = inSelection ? selection : [describe(row.element)]
    const gone = (element: LayerElement) =>
      targets.some((entry) => entry.element === element || entry.element.contains(element))

    const index = visible.indexOf(row)
    let next: LayerElement | null = null
    for (let at = index + 1; at < visible.length && !next; at += 1) {
      if (!gone(visible[at].element)) next = visible[at].element
    }
    for (let at = index - 1; at >= 0 && !next; at -= 1) {
      if (!gone(visible[at].element)) next = visible[at].element
    }

    // One paint for the deselect, the refresh and the focus move together.
    batch(() => {
      writer.applyDelete(targets)
      context.select(null)
      const scope = context.getState().scope
      if (scope && !scope.isConnected) context.setState({ scope: null })
      context.bridge.refreshGeometry()
      // Every other panel repaints from this.
      context.refresh()
      if (next) {
        focused = reveal = next
        revealSoft = true
      }
    })
    if (next) focusControl(rowByElement.get(next), { preventScroll: true })
  }

  /** A new Set per toggle: `setState` compares by identity. */
  function toggleLock(row: Row): void {
    const locked = new Set(context.getState().locked)
    if (!locked.delete(row.element)) locked.add(row.element)
    context.setState({ locked })
    request()
  }

  /*
   * The action strip's own `stopPropagation` cannot be relied on: the shell
   * neuters it on every chrome pointer event (`restoreChromeFocus` in
   * `shell/shell.ts`) to keep the vendor's capture listeners out. So the tree
   * asks where the event came from instead, or pressing the lock also selects
   * the row, and Enter on a focused action selects instead of pressing it.
   */
  const fromActions = (event: Event) =>
    event.target instanceof Element && event.target.closest(".de-layer-actions") !== null

  function rowAt(target: EventTarget | null): Row | null {
    const node = target instanceof Element ? target.closest(".de-layer") : null
    return node ? rowInfo.get(node as HTMLElement) ?? null : null
  }

  function toggle(row: Row, open: boolean): void {
    overrides.set(row.element, open)
    request()
  }

  /**
   * Roving focus, and optionally selection, moves to `element`.
   *
   * `write` is a selection change the caller makes first (a range, a toggle),
   * folded into the same single paint. Focus is set after it because the
   * selection subscription points focus at the FIRST selected row, and a range
   * keeps focus on the row that was pressed.
   */
  function activate(element: LayerElement | null, select: boolean, write?: () => void): void {
    if (!element) return
    batch(() => {
      write?.()
      if (select) {
        anchor = element
        // A row selects at its own depth, so the canvas scope follows it. Without
        // that, the next click on the canvas jumps straight back out to the top.
        context.selectMany([element])
        context.setState({ scope: resolver.layerParent(element) })
      }
      // Revealed as well as focused: with only the rows near the view in the
      // document, Home, End or a far ArrowUp must bring the row in before focus
      // can land on it — which is the scroll focusing it would have caused.
      focused = reveal = element
      revealSoft = true
      owed = true
    })
    // The paint above already brought the row into view on both axes. Focus's
    // own scroll would treat the row as the tree's full width and shift the
    // pane sideways a few pixels on every arrow key.
    focusControl(rowByElement.get(element), { preventScroll: true })
  }

  /**
   * The three ways a row can be clicked.
   *
   * The accelerator comes from `keymap.isDeepSelect`, so this lane and the
   * canvas cannot drift apart on the platform question. They spend it
   * differently on purpose: the canvas has no flattened row order, so Shift is
   * its additive toggle; the tree has one, so Shift is the range and the
   * accelerator is the toggle — which is also how open-pencil reads it.
   *
   * A range walks the FLATTENED visible rows from the last row a click or an
   * Enter landed on. That is the order the eye is dragging down, and the only
   * one in which "the rows between these two" has an answer when the two sit
   * under different parents.
   *
   * Only a plain click re-points the scope: a multi-row selection has no single
   * parent to scope to, and guessing one would silently change what the next
   * click on the canvas resolves to.
   */
  function selectRow(row: Row, event: MouseEvent): void {
    const to = visible.indexOf(row)
    const from = event.shiftKey ? visible.findIndex((r) => r.element === anchor) : -1
    if (from !== -1) {
      const span = visible.slice(Math.min(from, to), Math.max(from, to) + 1)
      activate(row.element, false, () => context.selectMany(span.map((r) => r.element)))
    } else if (isDeepSelect(event)) {
      activate(row.element, false, () => {
        anchor = row.element
        context.select(row.element, { additive: true })
      })
    } else activate(row.element, true)
  }

  /*
   * Drag to reorder, which files a note and moves nothing.
   *
   *   idle     --dragstart on a row with a JSX line-->   lifting   (asks the vendor for siblings)
   *   lifting  --siblingsList-->                         dragging  (drop lines known)
   *   dragging --dragover-->                             dragging  (target line or none)
   *   any      --drop / dragend anywhere / next dragstart--> idle
   *
   * `startDrag` and `endDrag` are the only writers of `drag` and
   * `stopSiblings`. Drop lines come from the engine socket's `getSiblings`
   * (answered by the launcher from the file's JSX), the only thing that knows
   * the real JSX sibling list; the line under the drop names
   * the sibling the layer goes in front of, so dropping below a row targets
   * the next sibling instead.
   *
   * The dragged ELEMENT is carried alongside its reference, because the lift
   * is drawn on the row and a row is found by its element. Keeping it on
   * `drag` rather than in a second variable is what makes "a drag is running"
   * and "this is the row it is running on" one fact: `buildRow` restates the
   * class off it, so the two cannot disagree across a repaint.
   */
  type DragState =
    | { kind: "idle" }
    | {
        kind: "lifting"
        epoch: number
        ref: DragRef
        element: LayerElement
        parent: LayerElement | null
        stop: () => void
      }
    | {
        kind: "dragging"
        epoch: number
        ref: DragRef
        element: LayerElement
        parent: LayerElement | null
        lines: Set<number>
        to: number
      }

  let dragState: DragState = { kind: "idle" }
  let dragEpoch = 0
  const draggedElement = (): LayerElement | null => (dragState.kind === "idle" ? null : dragState.element)

  function startDrag(row: Row, ref: DragRef, source: EventTarget | null): void {
    endDrag()
    const mine = ++dragEpoch
    const stop = context.bridge.subscribe((message) => {
      if (message.type !== "siblingsList" || dragState.kind !== "lifting" || dragState.epoch !== mine) return
      const siblingLines = matchSiblingsReply(message, ref.parentPath, ref.parentLine, (line) => line === ref.fromLine)
      if (siblingLines === null) return
      dragState.stop()
      dragState = {
        kind: "dragging",
        epoch: mine,
        ref,
        element: row.element,
        parent: row.parent,
        lines: new Set(siblingLines),
        to: 0,
      }
    })
    dragState = { kind: "lifting", epoch: mine, ref, element: row.element, parent: row.parent, stop }
    source?.addEventListener("dragend", endDrag, { once: true })
    context.bridge.send({ type: "getSiblings", filePath: ref.parentPath, parentLine: ref.parentLine })
  }

  function endDrag(): void {
    const prev = dragState
    if (prev.kind === "idle") return
    if (prev.kind === "lifting") prev.stop()
    dragState = { kind: "idle" }
    rowByElement.get(prev.element)?.classList.remove("de-layer--dragging")
    indicator.style.display = "none"
  }

  function dropLine(event: DragEvent): number {
    if (dragState.kind !== "dragging") return 0
    const row = rowAt(event.target)
    const node = row && rowByElement.get(row.element)
    if (!row || !node || row.parent !== dragState.parent) return 0
    const rect = node.getBoundingClientRect()
    const above = event.clientY <= rect.top + rect.height / 2
    const next = visible[visible.indexOf(row) + 1]
    const target = above ? row : next?.parent === row.parent ? next : null
    const line = target?.meta.drag?.fromLine ?? 0
    if (!line || line === dragState.ref.fromLine || !dragState.lines.has(line)) return 0
    indicator.style.transform = `translateY(${node.offsetTop + (above ? 0 : node.offsetHeight) - 1}px)`
    indicator.style.left = `${4 + row.depth * INDENT}px`
    return line
  }

  tree.addEventListener("click", (event) => {
    if (fromActions(event)) return
    const row = rowAt(event.target)
    if (!row) return
    if (row.hasChildren && (event.target as Element).closest(".de-layer-twisty")) toggle(row, !row.open)
    else selectRow(row, event as MouseEvent)
  })
  tree.addEventListener("pointerover", (event) => {
    const row = rowAt(event.target)
    if (row) context.setState({ hovered: row.element })
  })
  tree.addEventListener("pointerleave", () => context.setState({ hovered: null }))

  tree.addEventListener("keydown", (event) => {
    if (fromActions(event)) return
    const row = rowAt(event.target)
    if (!row) return
    const index = visible.indexOf(row)
    const step = (to: number) => activate(visible[to]?.element ?? null, false)
    const key = (event as KeyboardEvent).key
    /*
     * MULTI-SELECT FROM THE KEYBOARD, which did not exist.
     *
     * Every batch verb in this editor — align, distribute, delete, the multi
     * edit — is gated behind a selection of more than one row, and the only way
     * to assemble one was Shift-click or Cmd-click. So a keyboard user could
     * reach every one of those controls and operate none of them: a whole
     * capability behind a gesture with no key.
     *
     * The chords are the two the pointer already uses, which is the point —
     * Shift extends a range from the anchor, the platform's modifier toggles
     * one row into the set — so there is one model to learn rather than two.
     * `isDeepSelect` is the same helper the click path calls, so Cmd and Ctrl
     * stay whatever they are on this platform.
     *
     * Both branches mirror `selectRow` exactly, including the rule that only a
     * PLAIN move re-points the scope: a multi-row selection has no single
     * parent, and guessing one changes what the next canvas click resolves to.
     */
    const extend = (to: number) => {
      const target = visible[to]
      if (!target) return
      const from = visible.findIndex((r) => r.element === anchor)
      const span = visible.slice(Math.min(from === -1 ? to : from, to), Math.max(from === -1 ? to : from, to) + 1)
      activate(target.element, false, () => context.selectMany(span.map((r) => r.element)))
    }
    if ((key === "ArrowDown" || key === "ArrowUp") && (event as KeyboardEvent).shiftKey) {
      extend(index + (key === "ArrowDown" ? 1 : -1))
      event.preventDefault()
      return
    }
    if (key === "Enter" && isDeepSelect(event as unknown as MouseEvent)) {
      activate(row.element, false, () => {
        anchor = row.element
        context.select(row.element, { additive: true })
      })
      event.preventDefault()
      return
    }
    if (key === "ArrowDown") step(index + 1)
    else if (key === "ArrowUp") step(index - 1)
    else if (key === "Home") step(0)
    else if (key === "End") step(visible.length - 1)
    else if (key === "ArrowRight") {
      if (row.hasChildren && !row.open) toggle(row, true)
      else if (visible[index + 1]?.parent === row.element) step(index + 1)
    } else if (key === "ArrowLeft") {
      if (row.hasChildren && row.open) toggle(row, false)
      else activate(row.parent, false)
    } else if (key === "Enter" || key === " ") activate(row.element, true)
    else if (key === "Delete" || key === "Backspace") deleteRow(row)
    else return
    event.preventDefault()
  })

  tree.addEventListener("dragstart", (event) => {
    const row = rowAt(event.target)
    const ref = row?.meta.drag
    if (!row || !ref) return event.preventDefault()
    ;(event as DragEvent).dataTransfer?.setData("text/plain", row.meta.name)
    startDrag(row, ref, event.target)
    /*
     * The lift goes on a frame late, and the delay is the point rather than a
     * hedge. The browser snapshots this row for the drag image once the handler
     * returns, so fading it here would fade the copy under the cursor too — and
     * that copy is the only full-strength reading of the name while the drag
     * runs, which is the whole argument the rule in `css/layers.ts` rests on.
     *
     * Re-checked inside the frame because a drag can be over before it: the
     * class is applied only if this row is still the one being carried, so an
     * abandoned drag cannot leave a faded row behind `endDrag`.
     */
    requestAnimationFrame(() => {
      if (draggedElement() === row.element) rowByElement.get(row.element)?.classList.add("de-layer--dragging")
    })
  })
  tree.addEventListener("dragover", (event) => {
    if (dragState.kind !== "dragging") return
    dragState.to = dropLine(event as DragEvent)
    indicator.style.display = dragState.to ? "block" : "none"
    if (!dragState.to) return
    event.preventDefault()
    const transfer = (event as DragEvent).dataTransfer
    if (transfer) transfer.dropEffect = "move"
  })
  tree.addEventListener("drop", (event) => {
    event.preventDefault()
    const pending = dragState
    endDrag()
    if (pending.kind !== "dragging" || !pending.to) return
    const target = visible.find((row) => row.parent === pending.parent && row.meta.drag?.fromLine === pending.to)
    if (!target) return
    let name = target.element.tagName.toLowerCase()
    try {
      name = elementName(target.element) || name
    } catch {
      // A node the namer cannot read still has a tag.
    }
    writer.noteReorder(describe(pending.element), `before:${name}`)
  })
  document.addEventListener("dragend", () => {
    if (dragState.kind !== "idle") endDrag()
  }, true)
  withDezziListeners(() => {
    window.addEventListener("blur", () => {
      if (dragState.kind !== "idle") endDrag()
    })
    window.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape" && dragState.kind !== "idle") endDrag()
    }, true)
  })
  search.addEventListener("input", request)

  context.subscribe((state, previous) => {
    /*
     * The saved-style counts are the second thing this tree reads out of the
     * store, and they change from a surface that is not this one: saving,
     * renaming or deleting a style all happen in the right panel. A repaint
     * gated on the selection alone left every badge showing the count from
     * whenever the selection last moved — right on the row you just saved
     * against, because saving selects it, and stale on every other row until
     * something unrelated happened to redraw the tree.
     *
     * Identity, not a deep compare: `optionSets` is replaced wholesale by the
     * store on every write, so this is one pointer test per state change and it
     * cannot miss one.
     */
    let changed = state.optionSets !== previous.optionSets
    /*
     * A selection whose elements did not change is not a selection change. The
     * owner-stack source landing after a click re-publishes the same elements,
     * and repainting a few thousand rows to say nothing new was half the cost
     * of every click.
     */
    if (
      state.selection !== previous.selection &&
      (state.selection.length !== previous.selection.length ||
        state.selection.some((entry, index) => entry.element !== previous.selection[index].element))
    ) {
      const element = state.selection[0]?.element ?? null
      for (let n = element && resolver.layerParent(element); n; n = resolver.layerParent(n)) {
        overrides.set(n, true)
      }
      if (element) {
        focused = reveal = element
        // Inside a tree batch the reader pressed a row or a key; anything else
        // (a click on the canvas) asks for the whole name.
        revealSoft = batching > 0
      }
      changed = true
    }
    // Shown again after missing a paint: catch up, and bring the selected row
    // into view now that there is a view to bring it into.
    if (behind && showing(state) && !showing(previous)) {
      lookEpoch += 1
      changed = true
    }
    if (changed) request()
  })

  context.onRefresh(() => {
    // `filter` memoises a DOM walk, so a refresh must drop it. `metaCache` is
    // keyed on the element itself and holds the fiber-resolved drag reference,
    // which a nudge or a drag cannot change; names are re-read per render.
    dropFilterSession()
    lookEpoch += 1
    if (batching) owed = true
    else if (!frame) frame = requestAnimationFrame(() => {
      frame = 0
      request()
    })
  })

  request()
  /*
   * The saved-style counts read `optionSets`, so the persisted sets are asked
   * for at boot rather than when the Design tab first draws a styled section;
   * the subscription above repaints the counts the moment they land.
   */
  void optionsStore(context).ready()
  /*
   * The tree first paints in the task that committed the app, before the page
   * has been styled even once, so a computed `display` there is a restyle of
   * the whole document — and the frame restyles it again after the rest of the
   * editor has mounted. Those first rows take the inline answer (`hidden`, or
   * an inline `display: none`, which is how this editor hides things) and are
   * repainted off the cascade after that frame, before the chrome is first
   * drawn (`shell.ts` keeps it out of that frame).
   */
  requestAnimationFrame(() => setTimeout(() => {
    settled = true
    lookEpoch += 1
    request()
  }))
}
