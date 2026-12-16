/**
 * Find in page (`⌘F` / `Ctrl+F`), scoped strictly to the loaded prototype.
 *
 * Electron (the Dezzi Mac app) ships no built-in find bar, and a browser's
 * native `⌘F` searches Dezzi's own panels, notes and tab strip right alongside
 * the app under edit. This lane searches only the prototype's rendered content
 * — including open shadow roots and same-origin nested frames — and paints
 * matches through the CSS Custom Highlight API (`CSS.highlights`), so it never
 * inserts `<mark>` nodes or mutates the host React/Angular DOM.
 */

import type { EditorContext } from "../core/context"
import { ensureSheet } from "../core/css-slots"
import { FIND_HIGHLIGHT_CSS, shortcutsCss } from "../core/css/shortcuts"
import { el, isChrome, listen } from "../core/dom"
import { focusControl, withDezziListeners } from "../core/focus"
import { icon } from "../core/icons"
import { isMac } from "../core/keymap"
import { tokens } from "../core/tokens"
import { tip, tipAttrs } from "../core/tooltip"
import { mountChrome } from "../core/top-layer"
import { DESK_FIND_MESSAGE, isDeskOrigin, isInDesk } from "./desk"
import { appInsets } from "./insets"

const FIND_HIGHLIGHT = "dezzi-find"
const FIND_ACTIVE_HIGHLIGHT = "dezzi-find-active"
const FRAME_STYLE_ID = "dezzi-find-frame-style"

const MAX_MATCHES = 2000
const MAX_AUTO_SEED = 120
const MAX_USE_SELECTION = 500
const MUTATION_DEBOUNCE_MS = 150
const ANNOUNCE_DEBOUNCE_MS = 220

const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "HEAD",
  "TITLE",
  "META",
  "LINK",
  "OBJECT",
  "AUDIO",
  "VIDEO",
  "CANVAS",
  "TEXTAREA",
  "SELECT",
  "OPTION",
])

const INLINE_DISPLAY = /^(inline|contents|ruby(-base|-text|-base-container|-text-container)?)$/
const PRESERVE_SPACE = /^(pre|pre-wrap|break-spaces)$/
const INNER_OVERLAY_SELECTOR =
  'dialog[open], .de-token-popover, .de-ann-composer, .de-layer-menu, .de-app-menu, [data-dezzi][role="menu"]'

interface TextSpan {
  node: Text
  /** Normalized character range `[start, end)` inside `TextSegment.text`. */
  start: number
  end: number
  /** True when normalized indices map 1:1 to `node.data` offsets (O(1) lookup). */
  verbatim: boolean
  /** Collapsed-whitespace state entering this text node, so raw offsets compute lazily on match only. */
  prevWasSpace: boolean
  hadPriorText: boolean
  /** True only when an ancestor had suspicious zero-size / `display: contents` styling needing `getClientRects()`. */
  checkRect: boolean
}

export interface TextSegment {
  doc: Document
  win: Window
  frame: HTMLIFrameElement | null
  text: string
  /** Pre-lowercased `text` so cached typing scans avoid repeated lowercasing. */
  haystack: string
  spans: TextSpan[]
}

export interface FindMatch {
  range: Range
  doc: Document
  win: Window
  frame: HTMLIFrameElement | null
}

export interface FindResult {
  matches: FindMatch[]
  capped: boolean
}

type FindAction = "open" | "next" | "prev" | "use-selection"

interface HighlightLike {
  priority?: number
}

interface HighlightRegistryLike {
  set(name: string, highlight: HighlightLike): void
  delete(name: string): void
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12
}

function hasRealLayout(doc: Document): boolean {
  const body = doc.body
  if (!body) return false
  const rect = body.getBoundingClientRect()
  return rect.width > 0 || rect.height > 0
}

function isClippedEmpty(elNode: Element, cs: CSSStyleDeclaration, layout: boolean): boolean {
  if (cs.clipPath === "inset(50%)" || cs.clip === "rect(0px, 0px, 0px, 0px)") return true
  if (!layout || cs.display === "contents") return false
  const hidesOverflow =
    cs.overflow === "hidden" ||
    cs.overflow === "clip" ||
    cs.overflowY === "hidden" ||
    cs.overflowY === "clip" ||
    cs.overflowX === "hidden" ||
    cs.overflowX === "clip"
  if (!hidesOverflow) return false
  const rect = elNode.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return true
  // Classic visually-hidden (`.sr-only`) utility boxes are 1x1px with overflow hidden.
  return rect.width <= 1 && rect.height <= 1
}

/**
 * Walks the prototype's visible text in document order, splitting segments on
 * block boundaries so `"Heading"` + `"Paragraph"` never concatenate, while
 * inline spans (`<b>Pro</b>totype`) join seamlessly into one searchable run.
 * Every Dezzi chrome root is skipped.
 */
export function collectTextSegments(
  rootDoc: Document = document,
  rootWin: Window = window,
  frame: HTMLIFrameElement | null = null
): TextSegment[] {
  const segments: TextSegment[] = []
  const body = rootDoc.body
  if (!body) return segments

  const layout = hasRealLayout(rootDoc)
  let curText = ""
  let curSpans: TextSpan[] = []
  let prevWasSpace = false

  const flush = (): void => {
    if (curSpans.length > 0 && curText.length > 0) {
      segments.push({
        doc: rootDoc,
        win: rootWin,
        frame,
        text: curText,
        haystack: curText.toLowerCase(),
        spans: curSpans,
      })
    }
    curText = ""
    curSpans = []
    prevWasSpace = false
  }

  const pushText = (node: Text, preserveSpace: boolean, checkRect: boolean): void => {
    const raw = node.data
    if (!raw) return
    const start = curText.length
    const entryPrevSpace = prevWasSpace
    const hadPriorText = start > 0
    let out = ""

    if (preserveSpace) {
      out = raw
      prevWasSpace = raw.length > 0 && isAsciiSpace(raw.charCodeAt(raw.length - 1))
    } else {
      let i = 0
      while (i < raw.length) {
        if (isAsciiSpace(raw.charCodeAt(i))) {
          while (i < raw.length && isAsciiSpace(raw.charCodeAt(i))) i += 1
          if (!prevWasSpace && (hadPriorText || out.length > 0)) {
            out += " "
            prevWasSpace = true
          }
        } else {
          const runStart = i
          while (i < raw.length && !isAsciiSpace(raw.charCodeAt(i))) i += 1
          out += raw.slice(runStart, i)
          prevWasSpace = false
        }
      }
    }

    if (out.length === 0) return
    curText += out
    curSpans.push({
      node,
      start,
      end: curText.length,
      verbatim: preserveSpace || out === raw,
      prevWasSpace: entryPrevSpace,
      hadPriorText,
      checkRect,
    })
  }

  const walkChildren = (parent: ParentNode, visible: boolean, preserveSpace: boolean, checkRect: boolean): void => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        if (visible) pushText(child as Text, preserveSpace, checkRect)
        continue
      }
      if (child.nodeType !== 1) continue
      const element = child as Element
      if (isChrome(element)) continue
      const tag = element.tagName
      if (SKIP_TAGS.has(tag)) continue
      if ((element as HTMLElement).hidden) continue

      if (tag === "BR" || tag === "HR") {
        flush()
        continue
      }

      // Skip empty leaf elements (e.g. `<img>`, `<input>`, spacer `<div>`) when
      // there is no open text run to split, and skip text-free `<svg>` subtrees
      // before calling `getComputedStyle`.
      if (tag !== "IFRAME" && !element.shadowRoot) {
        if (!element.firstChild && curText.length === 0) continue
        if ((tag === "svg" || tag === "SVG") && !element.textContent?.trim()) continue
      }

      const cs = rootWin.getComputedStyle(element)
      if (cs.display === "none" || cs.contentVisibility === "hidden") continue
      if (isClippedEmpty(element, cs, layout)) continue

      if (tag === "IFRAME") {
        flush()
        if (element.hasAttribute("data-dezzi-board-frame")) continue
        const iframe = element as HTMLIFrameElement
        try {
          const childDoc = iframe.contentDocument
          const childWin = iframe.contentWindow
          if (childDoc?.body && childWin) {
            segments.push(...collectTextSegments(childDoc, childWin, iframe))
          }
        } catch {
          // Cross-origin frame inside the prototype: inaccessible by browser policy.
        }
        continue
      }

      const nextVisible =
        cs.visibility === "hidden" || cs.visibility === "collapse"
          ? false
          : cs.visibility === "visible"
            ? true
            : visible
      const nextPreserve = PRESERVE_SPACE.test(cs.whiteSpace)
      const isInline = INLINE_DISPLAY.test(cs.display)
      const nextCheckRect =
        checkRect ||
        cs.display === "contents" ||
        cs.fontSize === "0px" ||
        cs.width === "0px" ||
        cs.height === "0px"

      if (!isInline) flush()
      if (element.shadowRoot) {
        walkChildren(element.shadowRoot, nextVisible, nextPreserve, nextCheckRect)
      }
      if (element.firstChild) {
        walkChildren(element, nextVisible, nextPreserve, nextCheckRect)
      }
      if (!isInline) flush()
    }
  }

  walkChildren(body, true, false, false)
  flush()
  return segments
}

/** Lazily computes the raw `node.data` offset for one normalized character index in `span`. */
function rawOffsetFor(span: TextSpan, normIndex: number, isEnd: boolean): number {
  if (span.verbatim) return isEnd ? normIndex + 1 : normIndex
  const raw = span.node.data
  let prev = span.prevWasSpace
  let emitted = span.hadPriorText
  let pos = 0
  let i = 0
  while (i < raw.length) {
    if (isAsciiSpace(raw.charCodeAt(i))) {
      const runStart = i
      while (i < raw.length && isAsciiSpace(raw.charCodeAt(i))) i += 1
      if (!prev && emitted) {
        if (pos === normIndex) return isEnd ? i : runStart
        pos += 1
        prev = true
      }
    } else {
      if (pos === normIndex) return isEnd ? i + 1 : i
      pos += 1
      prev = false
      emitted = true
      i += 1
    }
  }
  return raw.length
}

function findSpanAt(spans: TextSpan[], index: number): TextSpan | null {
  let lo = 0
  let hi = spans.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const span = spans[mid]
    if (index < span.start) hi = mid - 1
    else if (index >= span.end) lo = mid + 1
    else return span
  }
  return null
}

function rangeHasVisibleRect(range: Range): boolean {
  if (typeof range.getClientRects !== "function") return true
  const rects = range.getClientRects()
  for (let i = 0; i < rects.length; i += 1) {
    if (rects[i].width > 0 && rects[i].height > 0) return true
  }
  return false
}

function findMatchesInSegments(
  query: string,
  segments: readonly TextSegment[],
  maxMatches: number = MAX_MATCHES
): FindResult {
  if (!query) return { matches: [], capped: false }
  const needle = query.toLowerCase()
  const matches: FindMatch[] = []
  let capped = false
  const layoutCache = new WeakMap<Document, boolean>()
  const docHasLayout = (doc: Document): boolean => {
    const cached = layoutCache.get(doc)
    if (cached !== undefined) return cached
    const value = hasRealLayout(doc)
    layoutCache.set(doc, value)
    return value
  }

  for (let s = 0; s < segments.length; s += 1) {
    const segment = segments[s]
    const haystack = segment.haystack
    let from = 0
    while (from <= haystack.length - needle.length) {
      const at = haystack.indexOf(needle, from)
      if (at < 0) break
      const end = at + needle.length
      from = end
      const startSpan = findSpanAt(segment.spans, at)
      const endSpan = findSpanAt(segment.spans, end - 1)
      if (!startSpan || !endSpan) continue
      const startOffset = rawOffsetFor(startSpan, at - startSpan.start, false)
      const endOffset = rawOffsetFor(endSpan, end - 1 - endSpan.start, true)
      try {
        const range = segment.doc.createRange()
        range.setStart(startSpan.node, startOffset)
        range.setEnd(endSpan.node, endOffset)
        if ((startSpan.checkRect || endSpan.checkRect) && docHasLayout(segment.doc) && !rangeHasVisibleRect(range)) {
          continue
        }
        matches.push({ range, doc: segment.doc, win: segment.win, frame: segment.frame })
        if (matches.length >= maxMatches) {
          capped = true
          return { matches, capped }
        }
      } catch {
        // Detached or invalid text offset; skip cleanly.
      }
    }
  }
  return { matches, capped }
}

/** Finds case-insensitive non-overlapping matches in the prototype's rendered text. */
export function findMatchesInDocument(
  query: string,
  rootDoc: Document = document,
  rootWin: Window = window,
  maxMatches: number = MAX_MATCHES
): FindResult {
  if (!query) return { matches: [], capped: false }
  return findMatchesInSegments(query, collectTextSegments(rootDoc, rootWin, null), maxMatches)
}

function highlightRegistry(win: Window): HighlightRegistryLike | null {
  const css = (win as unknown as { CSS?: { highlights?: HighlightRegistryLike } }).CSS
  return css?.highlights ?? null
}

function highlightCtor(win: Window): (new (...ranges: Range[]) => HighlightLike) | null {
  const ctor = (win as unknown as { Highlight?: new (...ranges: Range[]) => HighlightLike }).Highlight
  return typeof ctor === "function" ? ctor : null
}

function rangeRectInTopViewport(match: FindMatch): DOMRect | null {
  if (typeof match.range.getBoundingClientRect !== "function") return null
  const rect = match.range.getBoundingClientRect()
  if (!match.frame) return rect
  const frameRect = match.frame.getBoundingClientRect()
  return new DOMRect(
    frameRect.left + rect.left,
    frameRect.top + rect.top,
    rect.width,
    rect.height
  )
}

function isFindShortcut(event: KeyboardEvent): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false
  if (event.key.toLowerCase() !== "f") return false
  return isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

function isFindStepShortcut(event: KeyboardEvent): 1 | -1 | 0 {
  if (event.isComposing || event.altKey) return 0
  if (event.key.toLowerCase() !== "g") return 0
  const mod = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (!mod) return 0
  return event.shiftKey ? -1 : 1
}

function isUseSelectionShortcut(event: KeyboardEvent): boolean {
  if (!isMac() || event.isComposing || event.altKey || event.shiftKey || event.ctrlKey) return false
  return event.metaKey && event.key.toLowerCase() === "e"
}

function readPrototypeSelection(maxLen: number, singleLine: boolean): string | null {
  const readFrom = (win: Window): string | null => {
    const sel = win.getSelection?.()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
    if (isChrome(sel.anchorNode) || isChrome(sel.focusNode)) return null
    const text = sel.toString()
    if (!text || !text.trim()) return null
    if (singleLine && /[\r\n]/.test(text)) return null
    if (text.length > maxLen) return null
    return text
  }
  const active = document.activeElement
  if (active && active.tagName === "IFRAME" && !isChrome(active)) {
    try {
      const childWin = (active as HTMLIFrameElement).contentWindow
      if (childWin) {
        const inner = readFrom(childWin)
        if (inner) return inner
      }
    } catch {
      // Cross-origin frame.
    }
  }
  return readFrom(window)
}

function hasInnerOverlayOpen(): boolean {
  for (const node of Array.from(document.querySelectorAll(INNER_OVERLAY_SELECTOR))) {
    if (node instanceof HTMLElement && node.hidden) continue
    const cs = window.getComputedStyle(node)
    if (cs.display === "none" || cs.visibility === "hidden") continue
    return true
  }
  return false
}

export function installFind(context: EditorContext, initialAction?: FindAction): () => void {
  let root: HTMLElement | null = null
  let input: HTMLInputElement | null = null
  let countEl: HTMLElement | null = null
  let liveEl: HTMLElement | null = null
  let prevBtn: HTMLButtonElement | null = null
  let nextBtn: HTMLButtonElement | null = null

  let lastQuery = ""
  let matches: FindMatch[] = []
  let capped = false
  let activeIndex = -1
  let returnFocus: Element | null = null
  let observer: MutationObserver | null = null
  let cachedSegments: TextSegment[] | null = null
  let mutationTimer: ReturnType<typeof setTimeout> | null = null
  let announceTimer: ReturnType<typeof setTimeout> | null = null
  const touchedWindows = new Set<Window>()
  const adoptedFrames = new WeakSet<Window>()

  const invalidateSegments = (): void => {
    cachedSegments = null
  }

  const isOpen = (): boolean => root !== null && root.isConnected

  const clearTimers = (): void => {
    if (mutationTimer !== null) {
      clearTimeout(mutationTimer)
      mutationTimer = null
    }
    if (announceTimer !== null) {
      clearTimeout(announceTimer)
      announceTimer = null
    }
  }

  const clearHighlights = (): void => {
    for (const win of [...touchedWindows]) {
      try {
        const reg = highlightRegistry(win)
        reg?.delete(FIND_HIGHLIGHT)
        reg?.delete(FIND_ACTIVE_HIGHLIGHT)
        if (win !== window) {
          win.document.getElementById(FRAME_STYLE_ID)?.remove()
        }
      } catch {
        // Detached iframe window.
      }
    }
    touchedWindows.clear()
  }

  const ensureFrameStyle = (win: Window): void => {
    if (win === window) return
    const doc = win.document
    if (doc.getElementById(FRAME_STYLE_ID)) return
    const style = doc.createElement("style")
    style.id = FRAME_STYLE_ID
    style.setAttribute("data-dezzi", "")
    style.textContent = FIND_HIGHLIGHT_CSS
    ;(doc.head ?? doc.documentElement).append(style)
  }

  const paintHighlights = (): void => {
    const byWin = new Map<Window, Range[]>()
    for (const match of matches) {
      let list = byWin.get(match.win)
      if (!list) {
        list = []
        byWin.set(match.win, list)
      }
      list.push(match.range)
    }

    for (const win of [...touchedWindows]) {
      if (!byWin.has(win)) {
        try {
          const reg = highlightRegistry(win)
          reg?.delete(FIND_HIGHLIGHT)
          reg?.delete(FIND_ACTIVE_HIGHLIGHT)
          if (win !== window) win.document.getElementById(FRAME_STYLE_ID)?.remove()
        } catch {
          // Detached frame.
        }
        touchedWindows.delete(win)
      }
    }

    const activeMatch = activeIndex >= 0 && activeIndex < matches.length ? matches[activeIndex] : null
    for (const [win, ranges] of byWin) {
      const reg = highlightRegistry(win)
      const Ctor = highlightCtor(win)
      if (!reg || !Ctor) continue
      ensureFrameStyle(win)
      touchedWindows.add(win)
      reg.set(FIND_HIGHLIGHT, new Ctor(...ranges))
      if (activeMatch && activeMatch.win === win) {
        const current = new Ctor(activeMatch.range)
        current.priority = 1
        reg.set(FIND_ACTIVE_HIGHLIGHT, current)
      } else {
        reg.delete(FIND_ACTIVE_HIGHLIGHT)
      }
    }
  }

  const scrollAncestors = (match: FindMatch): void => {
    const { range, doc, win } = match
    let node: Node | null = range.startContainer.parentElement
    while (node) {
      if (node.nodeType === 1 && node !== doc.body && node !== doc.documentElement) {
        const box = node as Element
        const cs = win.getComputedStyle(box)
        const scrollY = (cs.overflowY === "auto" || cs.overflowY === "scroll") && box.scrollHeight > box.clientHeight
        const scrollX = (cs.overflowX === "auto" || cs.overflowX === "scroll") && box.scrollWidth > box.clientWidth
        if (scrollY || scrollX) {
          const rr = range.getBoundingClientRect()
          const er = box.getBoundingClientRect()
          if (scrollY && (rr.top < er.top + 16 || rr.bottom > er.bottom - 16)) {
            box.scrollTop += rr.top + rr.height / 2 - (er.top + er.height / 2)
          }
          if (scrollX && (rr.left < er.left + 16 || rr.right > er.right - 16)) {
            box.scrollLeft += rr.left + rr.width / 2 - (er.left + er.width / 2)
          }
        }
      }
      if (node.parentElement) {
        node = node.parentElement
      } else {
        const rootNode = node.getRootNode()
        node = typeof ShadowRoot !== "undefined" && rootNode instanceof ShadowRoot ? rootNode.host : null
      }
    }
  }

  const scrollMatchIntoView = (match: FindMatch): void => {
    const { range, win, frame } = match
    const rawRect = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null
    if (!rawRect || (rawRect.width === 0 && rawRect.height === 0)) {
      range.startContainer.parentElement?.scrollIntoView?.({ block: "center", inline: "nearest" })
      return
    }

    scrollAncestors(match)

    if (win !== window && frame) {
      const ir = range.getBoundingClientRect()
      if (ir.top < 16 || ir.bottom > win.innerHeight - 16) {
        win.scrollBy?.({ top: ir.top + ir.height / 2 - win.innerHeight * 0.42, behavior: "instant" })
      }
      if (ir.left < 16 || ir.right > win.innerWidth - 16) {
        win.scrollBy?.({ left: ir.left + ir.width / 2 - win.innerWidth / 2, behavior: "instant" })
      }
    }

    const rr = rangeRectInTopViewport(match)
    if (!rr) return
    const insets = appInsets()
    const topBound = insets.top + 16
    const bottomBound = Math.max(topBound + 40, window.innerHeight - 72)
    const leftBound = insets.left + 16
    const rightBound = Math.max(leftBound + 40, window.innerWidth - insets.right - 16)

    const barRect = root?.getBoundingClientRect()
    const overlapsBar =
      Boolean(barRect && barRect.width > 0 && barRect.height > 0) &&
      rr.bottom > barRect!.top - 8 &&
      rr.top < barRect!.bottom + 8 &&
      rr.right > barRect!.left - 8 &&
      rr.left < barRect!.right + 8

    let dy = 0
    let dx = 0
    if (rr.top < topBound || rr.bottom > bottomBound || overlapsBar) {
      const targetY = topBound + (bottomBound - topBound) * 0.42
      dy = rr.top + rr.height / 2 - targetY
    }
    if (rr.left < leftBound || rr.right > rightBound) {
      const targetX = leftBound + (rightBound - leftBound) / 2
      dx = rr.left + rr.width / 2 - targetX
    }
    if (dy !== 0 || dx !== 0) {
      window.scrollBy?.({ top: dy, left: dx, behavior: "instant" })
    }
  }

  const formatCount = (): { text: string; spoken: string; empty: boolean } => {
    if (!lastQuery) return { text: "", spoken: "", empty: false }
    if (matches.length === 0) return { text: "No matches", spoken: "No matches", empty: true }
    const total = capped ? `${matches.length}+` : String(matches.length)
    const shown = `${activeIndex + 1} of ${total}`
    const noun = !capped && matches.length === 1 ? "match" : "matches"
    return { text: shown, spoken: `${shown} ${noun}`, empty: false }
  }

  const syncButtons = (): void => {
    const disabled = matches.length === 0
    const mac = isMac()
    if (prevBtn) {
      prevBtn.disabled = disabled
      if (disabled) prevBtn.removeAttribute("data-de-tip")
      else tip(prevBtn, "Previous match", { second: mac ? "⇧⌘G" : "Shift+Ctrl+G" })
    }
    if (nextBtn) {
      nextBtn.disabled = disabled
      if (disabled) nextBtn.removeAttribute("data-de-tip")
      else tip(nextBtn, "Next match", { second: mac ? "⌘G" : "Ctrl+G" })
    }
  }

  const syncUi = (announceNow: boolean): void => {
    const { text, spoken, empty } = formatCount()
    if (countEl) {
      countEl.textContent = text
      countEl.classList.toggle("de-find-count--empty", empty)
    }
    syncButtons()
    if (!liveEl) return
    if (announceTimer !== null) {
      clearTimeout(announceTimer)
      announceTimer = null
    }
    const writeLive = (): void => {
      if (!liveEl) return
      liveEl.textContent = ""
      if (spoken) liveEl.textContent = spoken
    }
    if (announceNow) writeLive()
    else announceTimer = setTimeout(writeLive, ANNOUNCE_DEBOUNCE_MS)
  }

  const pickInitialIndex = (
    nextMatches: FindMatch[],
    previousAnchor: { node: Node; offset: number } | null
  ): number => {
    if (nextMatches.length === 0) return -1
    if (previousAnchor) {
      const exact = nextMatches.findIndex(
        (m) => m.range.startContainer === previousAnchor.node && m.range.startOffset === previousAnchor.offset
      )
      if (exact >= 0) return exact
    }
    const topEdge = appInsets().top
    for (let i = 0; i < nextMatches.length; i += 1) {
      const rect = rangeRectInTopViewport(nextMatches[i])
      if (rect && (rect.width > 0 || rect.height > 0) && rect.bottom >= topEdge) {
        return i
      }
    }
    return 0
  }

  const runSearch = (
    query: string,
    { scroll = true, announceNow = false, preserveAnchor = false } = {}
  ): void => {
    lastQuery = query
    const prev =
      activeIndex >= 0 && activeIndex < matches.length
        ? { node: matches[activeIndex].range.startContainer, offset: matches[activeIndex].range.startOffset }
        : null

    if (!query) {
      matches = []
      capped = false
      activeIndex = -1
      clearHighlights()
      syncUi(true)
      return
    }

    if (!cachedSegments) cachedSegments = collectTextSegments(document, window, null)
    const result = findMatchesInSegments(query, cachedSegments)
    matches = result.matches
    capped = result.capped
    if (matches.length === 0) {
      activeIndex = -1
      clearHighlights()
      syncUi(announceNow)
      return
    }

    if (preserveAnchor && prev) {
      const kept = matches.findIndex(
        (m) => m.range.startContainer === prev.node && m.range.startOffset === prev.offset
      )
      activeIndex = kept >= 0 ? kept : Math.min(Math.max(activeIndex, 0), matches.length - 1)
    } else {
      activeIndex = pickInitialIndex(matches, prev)
    }

    paintHighlights()
    if (scroll && activeIndex >= 0) scrollMatchIntoView(matches[activeIndex])
    syncUi(announceNow)
  }

  const stepFind = (delta: 1 | -1, { reopenIfHasQuery = false } = {}): boolean => {
    if (!isOpen()) {
      if (!reopenIfHasQuery || !lastQuery) return false
      openFind({ seedFromSelection: false, focusInput: false })
      if (matches.length === 0) return true
      activeIndex = (activeIndex + delta + matches.length) % matches.length
      paintHighlights()
      scrollMatchIntoView(matches[activeIndex])
      syncUi(true)
      return true
    }
    if (!lastQuery) return false
    if (matches.length === 0) {
      runSearch(lastQuery, { scroll: true, announceNow: true })
      return true
    }
    activeIndex = (activeIndex + delta + matches.length) % matches.length
    paintHighlights()
    scrollMatchIntoView(matches[activeIndex])
    syncUi(true)
    return true
  }

  const startObserver = (): void => {
    if (observer || !document.body || typeof MutationObserver !== "function") return
    observer = new MutationObserver((records) => {
      if (!isOpen()) return
      const hostChanged = records.some((record) => !isChrome(record.target))
      if (!hostChanged) return
      invalidateSegments()
      if (!lastQuery) return
      if (mutationTimer !== null) clearTimeout(mutationTimer)
      mutationTimer = setTimeout(() => {
        mutationTimer = null
        if (!isOpen() || !lastQuery) return
        runSearch(lastQuery, { scroll: false, announceNow: false, preserveAnchor: true })
      }, MUTATION_DEBOUNCE_MS)
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden"],
    })
  }

  const stopObserver = (): void => {
    observer?.disconnect()
    observer = null
  }

  const buildBar = (): HTMLElement => {
    const mac = isMac()
    const field = el("input", {
      class: "de-find-input",
      type: "text",
      "aria-label": "Find in page",
      placeholder: "Find in page",
      autocomplete: "off",
      spellcheck: "false",
      enterkeyhint: "search",
    }) as HTMLInputElement

    const count = el("span", { class: "de-find-count", "aria-hidden": "true" })
    const live = el("span", {
      class: "de-announcer",
      role: "status",
      "aria-live": "polite",
      "aria-atomic": "true",
    })

    const prev = el(
      "button",
      {
        class: "de-find-btn",
        type: "button",
        ...tipAttrs("Previous match", { second: mac ? "⇧⌘G" : "Shift+Ctrl+G" }),
        onclick: () => stepFind(-1),
      },
      [icon("ChevronUp", tokens.icon.inline)]
    ) as HTMLButtonElement

    const next = el(
      "button",
      {
        class: "de-find-btn",
        type: "button",
        ...tipAttrs("Next match", { second: mac ? "⌘G" : "Ctrl+G" }),
        onclick: () => stepFind(1),
      },
      [icon("ChevronDown", tokens.icon.inline)]
    ) as HTMLButtonElement

    const close = el(
      "button",
      {
        class: "de-find-btn",
        type: "button",
        ...tipAttrs("Close find", { second: "Esc" }),
        onclick: () => closeFind({ restoreFocus: true }),
      },
      [icon("X", tokens.icon.inline)]
    ) as HTMLButtonElement

    field.addEventListener("input", () => {
      runSearch(field.value, { scroll: true, announceNow: false })
    })
    field.addEventListener("keydown", (event) => {
      if (event.isComposing) return
      if (event.key === "Enter") {
        event.preventDefault()
        event.stopPropagation()
        stepFind(event.shiftKey ? -1 : 1)
      } else if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        closeFind({ restoreFocus: true })
      }
    })

    input = field
    countEl = count
    liveEl = live
    prevBtn = prev
    nextBtn = next

    return el(
      "div",
      {
        class: "de-find",
        role: "search",
        "aria-label": "Find in page",
      },
      [
        el("span", { class: "de-find-icon", "aria-hidden": "true" }, [icon("Search", tokens.icon.inline)]),
        field,
        count,
        live,
        el("span", { class: "de-find-sep", "aria-hidden": "true" }),
        prev,
        next,
        close,
      ]
    )
  }

  const openFind = ({ seedFromSelection = true, focusInput = true } = {}): void => {
    if (context.getState().canvasView) return
    ensureSheet("shortcuts", shortcutsCss)
    const wasOpen = isOpen()
    if (!wasOpen) {
      const current = document.activeElement
      returnFocus = current && (!root || !root.contains(current)) ? current : null
      root = buildBar()
      mountChrome(root)
      startObserver()
    }
    const seeded = seedFromSelection ? readPrototypeSelection(MAX_AUTO_SEED, true) : null
    const nextQuery = seeded ?? lastQuery
    if (input) {
      input.value = nextQuery
      if (focusInput) {
        focusControl(input, { preventScroll: true })
        input.select()
      }
    }
    if (nextQuery) {
      if (!wasOpen || seeded !== null) {
        runSearch(nextQuery, { scroll: true, announceNow: !wasOpen })
      }
    } else {
      syncUi(false)
    }
  }

  const useSelectionForFind = (): void => {
    const selected = readPrototypeSelection(MAX_USE_SELECTION, false)
    if (!selected) return
    lastQuery = selected
    if (isOpen() && input) {
      input.value = selected
      runSearch(selected, { scroll: true, announceNow: true })
    }
  }

  const closeFind = ({ restoreFocus = false } = {}): void => {
    clearTimers()
    stopObserver()
    invalidateSegments()
    clearHighlights()
    matches = []
    capped = false
    activeIndex = -1
    const prevTarget = returnFocus
    returnFocus = null
    root?.remove()
    root = null
    input = null
    countEl = null
    liveEl = null
    prevBtn = null
    nextBtn = null
    if (restoreFocus && prevTarget instanceof HTMLElement && prevTarget.isConnected) {
      focusControl(prevTarget, { preventScroll: true })
    }
  }

  const handleAction = (action: FindAction): void => {
    if (action === "open") openFind()
    else if (action === "next") stepFind(1, { reopenIfHasQuery: true })
    else if (action === "prev") stepFind(-1, { reopenIfHasQuery: true })
    else if (action === "use-selection") useSelectionForFind()
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return

    if (isFindShortcut(event)) {
      const state = context.getState()
      if (state.canvasView) return
      // In a regular browser tab, a hidden editor keeps its hands off the
      // browser's own Find bar. In the Electron Mac app there is no native
      // Find bar, so ⌘F still opens Dezzi's.
      if (state.chromeHidden && !isInDesk()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      openFind()
      return
    }

    const step = isFindStepShortcut(event)
    if (step !== 0) {
      if (!isOpen() && !(isInDesk() && lastQuery)) return
      if (context.getState().canvasView) return
      event.preventDefault()
      event.stopImmediatePropagation()
      stepFind(step, { reopenIfHasQuery: true })
      return
    }

    if (isUseSelectionShortcut(event)) {
      const state = context.getState()
      if (state.canvasView) return
      if (state.chromeHidden && !isInDesk()) return
      const selected = readPrototypeSelection(MAX_USE_SELECTION, false)
      if (!selected) return
      event.preventDefault()
      event.stopImmediatePropagation()
      useSelectionForFind()
      return
    }

    if (event.key === "Escape" && isOpen()) {
      const active = document.activeElement
      const insideFind = Boolean(root && active && root.contains(active))
      if (insideFind) {
        event.preventDefault()
        event.stopImmediatePropagation()
        closeFind({ restoreFocus: true })
        return
      }
      if (!hasInnerOverlayOpen()) {
        event.preventDefault()
        event.stopImmediatePropagation()
        closeFind({ restoreFocus: false })
      }
    }
  }

  const onMessage = (event: MessageEvent): void => {
    if (window.parent === window || event.source !== window.parent) return
    if (!isDeskOrigin(event.origin)) return
    const data = event.data
    if (!data || typeof data !== "object") return
    const payload = data as Record<string, unknown>
    if (payload.type !== DESK_FIND_MESSAGE) return
    const action = payload.action
    if (action === "open" || action === "next" || action === "prev" || action === "use-selection") {
      handleAction(action)
    }
  }

  const frameStops: Array<() => void> = []
  const adoptFrame = (node: EventTarget | Element | null): void => {
    const frame = node as HTMLIFrameElement | null
    if (frame?.tagName !== "IFRAME" || isChrome(frame) || frame.hasAttribute("data-dezzi-board-frame")) return
    let win: Window | null = null
    try {
      win = frame.contentWindow
      if (!win?.document) return
    } catch {
      return
    }
    if (adoptedFrames.has(win)) return
    adoptedFrames.add(win)
    withDezziListeners(() => {
      frameStops.push(listen(win!, "keydown", onKeyDown as EventListener, true))
    })
  }
  const onFrameLoad = (event: Event): void => {
    invalidateSegments()
    adoptFrame(event.target)
  }

  const unsubscribe = context.subscribe((state, previous) => {
    if (!isOpen()) return
    if ((state.chromeHidden && !previous.chromeHidden) || (state.canvasView && !previous.canvasView)) {
      closeFind({ restoreFocus: false })
    }
  })

  const stops = withDezziListeners(() => [
    listen(window, "keydown", onKeyDown as EventListener, true),
    listen(window, "message", onMessage as EventListener),
    listen(window, "resize", invalidateSegments, { passive: true }),
    listen(document, "load", onFrameLoad, true),
  ])
  for (const frame of Array.from(document.querySelectorAll("iframe"))) adoptFrame(frame)
  if (initialAction) handleAction(initialAction)

  return () => {
    closeFind({ restoreFocus: false })
    unsubscribe()
    for (const stop of stops) stop()
    for (const stop of frameStops) stop()
  }
}
