/**
 * The chrome's tooltip: React Bits' `WarmTooltip`, ported to plain DOM.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT IS
 *
 * Started as a port of React Bits' `WarmTooltip`
 * (https://reactbits.dev/micro/warm-tooltip) and now follows the design
 * foundations kit (MICRO-INTERACTIONS § 7). One card shared by every control on
 * the page, with a small state machine:
 *
 *   OPEN    the pointer arrives on a control and the card is there, in its
 *           final state, with NO delay. A delayed tooltip makes people wait on
 *           every hover; the kit overrides any caller's delay app-wide.
 *   WARM    a card is up, or closed within the last 320ms. A tip opening now
 *           NEAR the last one (within twice its height) travels from where the
 *           old one was displayed, 150ms on `easeReveal`, translate only —
 *           the size jumps, because animating it would rewrap the label. A
 *           strip of tools reads as one label following the pointer.
 *   GRACE   the pointer leaves. Nothing happens for 80ms, because the 4px gap
 *           between two toolbar buttons is not the reader leaving the toolbar.
 *   CLOSE   a 150ms fade to scale 0.99, so the label does not vanish in the
 *           frame the pointer left. Reduced motion paints every step in place.
 *
 * And the answers, which close at once with no grace and no fade: a press,
 * Escape (marked spent when it closed an open card), the window blurring or
 * hiding, the control being hidden. Focus moving to something untipped is
 * a departure only for a tip that focus opened (`hoveredBy`).
 *
 * ---------------------------------------------------------------------------
 * THE BUDGET
 *
 * Zero animation frames. Every motion is a CSS transition between two declared
 * states — the exit on `.de-tip-box`, the travel on `.de-tip`'s transform — so
 * the compositor interpolates, an interruption resumes from the displayed
 * value for free, and no script runs per frame. (The React Bits port this
 * replaced ran a `requestAnimationFrame` spring on position and size, and a
 * scripted blurred label swap; both broke kit rules and both are gone.)
 *
 * The three listeners that cost something when NOTHING is happening — scroll,
 * resize and `visibilitychange` — are attached when a card opens and removed
 * when it closes.
 *
 * ---------------------------------------------------------------------------
 * PLACEMENT: VIEWPORT, NOT THE APP INSET
 *
 * `placeTip` below is the standard three-step — PREFER a side, FLIP to the
 * other when the preferred one overflows, SHIFT along the cross axis to stay
 * inside — as a pure function, so it can be checked against synthetic rects
 * without a browser. It is kept from the implementation this replaces and is
 * strictly more than upstream does: `WarmTooltip` clamps the cross axis and
 * never flips, which is fine for a demo page and not for a card hung off a
 * toolbar pinned 12px from the bottom of the window.
 *
 * `annotations/canvas.ts` clamps its composer against `--de-left`/`--de-right`
 * rather than the window, because a composer that slides under the inspector
 * has a Save button nobody can press. This does the opposite and the difference
 * is stacking: the composer is painted below the panels, the tooltip is painted
 * above everything (`css/tooltip.ts` pins it over the shortcuts sheet). A tip
 * overlapping a panel is a tip sitting on top of a panel, which is what a
 * tooltip is for. The viewport is the only edge it has.
 *
 * ---------------------------------------------------------------------------
 * ACCESSIBILITY: THE CARD IS DECORATION, AND IS MARKED AS SUCH
 *
 * `aria-hidden="true"` on the card; the control keeps its own `aria-label`.
 * Upstream does the opposite — `role="tooltip"` plus an `aria-describedby`
 * pointed at it — and that is the one part of the component this port
 * deliberately did not take, for three reasons that are all about what the call
 * sites already say. Every tipped control in this chrome is named with the same
 * words as its tip: `shell/toolbar.ts` emits `data-de-tip` and `aria-label`
 * from one helper, and `test/annotation-cases.mjs` asserts the two attributes
 * are EQUAL on the row actions. A description would therefore read the label
 * back a second time ("Undo, button, Undo"). Second, one shared card means one
 * id pointed at by whichever control is hovered, re-pointed on every pointer
 * move — a moving target in the accessibility tree for a surface that exists
 * only for a pointer, and upstream only gets away with it because its card
 * unmounts between runs. Third, the three implementations this lineage replaced
 * were pseudo-elements, which are not in the accessibility tree at all, so
 * hiding the card keeps the announced experience byte-for-byte what it is.
 *
 * The one thing that is genuinely not announced either way is the toolbar's
 * shortcut suffix — the tip says "Undo · ⌘Z" and the label says "Undo". That is
 * unchanged, and the fix for it is a real `aria-keyshortcuts` on the control,
 * not a description on a hover card.
 */

import { TIP_CLOSE_MS, TIP_TRAVEL_MS, TIP_WRAP_WIDTH } from "./css/tooltip"
import { after, el, listen } from "./dom"
import { withDezziListeners } from "./focus"
import { prefersReducedMotion } from "./motion"
import { mountChrome } from "./top-layer"
import { tokens as t } from "./tokens"

// ─────────────────────────────────────────────────────── the contract ──────

/** The label. Read from the control, or written by `tip()` / `tipAttrs()`. */
export const TIP_ATTR = "data-de-tip"
/**
 * Present = the label is a sentence and may take more than one line. Read from
 * the nearest ancestor, so a container can set it for its children; the call
 * sites that want it set it directly.
 */
export const TIP_WRAP_ATTR = "data-de-tip-wrap"
/** Written on the card itself while it is visible. */
const OPEN_ATTR = "data-de-tip-open"

type TipSide = "above" | "below"

interface TipOptions {
  /** Appended after a `·`, for what the name cannot say: a shortcut, a result. */
  second?: string
}

/** Enough of a `DOMRect` to place against, so a test can hand over a literal. */
interface TipRect {
  left: number
  top: number
  width: number
  height: number
}

interface TipSize {
  width: number
  height: number
}

interface TipPlacement {
  /** Viewport pixels, ready for the card's `translate()`. */
  left: number
  top: number
  /** Which side it ended up on. */
  side: TipSide
  /** True when `side` is not the side that was asked for. */
  flipped: boolean
  /** True when the cross axis had to move off the control's centre. */
  shifted: boolean
  /**
   * True when the card does not fit the viewport at all and was parked at the
   * margin — the last resort, and the only outcome where it may cover its own
   * control.
   */
  clamped: boolean
}

// ──────────────────────────────────────────────────────── the numbers ──────

/**
 * BELOW by default, and the bottom toolbar does not need to say otherwise.
 *
 * Figma hangs its tooltips under the control inside a panel and over it on the
 * bottom bar, which sounds like two rules and is one: below, unless below is
 * off the screen. The bar is pinned `panelInset` (12px) from the bottom of the
 * viewport and stands 36 tall, so a card needing ~33px plus an 8px gap cannot
 * fit under it and `placeTip` flips it above on its own, so no call site
 * declares a side.
 */
const DEFAULT_SIDE: TipSide = "below"

/** Between the control and the card: the kit's 6px tooltip offset. */
const GAP = t.space.xs

/**
 * How close to the edge of the window the card may come.
 *
 * The same 8 that `token-picker.ts`, `app-chooser.ts`, `layer-menu.ts` and
 * `annotations/canvas.ts` each call `EDGE`, and the same 8 upstream calls
 * `MARGIN`. A card flush to the edge reads as clipped even when it is whole.
 */
const MARGIN = t.space.sm

/**
 * How long the primitive stays WARM after a card closes: the kit's warm window,
 * its `--duration-resize`. Inside it, a nearby tip travels from the old one's
 * place instead of appearing cold.
 */
const WARM = Number.parseFloat(t.duration.resize)

/**
 * How long a card waits after the pointer leaves.
 *
 * The gap between two toolbar buttons is 4px of padding the pointer crosses in
 * one frame. Closing on the way across and reopening on the other side is two
 * state changes for something the reader experienced as one movement.
 *
 * Not a `tokens.duration`: those time motion, and this times nothing visible —
 * it is an allowance for the pointer, owned here because only the tooltip waits.
 */
const GRACE = 80

/** "Nearby", for warm travel: within this many card heights, edge to edge. */
const NEAR = 2

// ───────────────────────────────────────────────────────── the geometry ────

/**
 * Where the card goes: prefer, flip, shift, clamp — in that order.
 *
 * Pure, and exported, because this is the part that is worth being sure about
 * and the part a browser makes hard to see. Everything it needs is an argument;
 * nothing it does touches the DOM.
 *
 * The order is not interchangeable. FLIP first, because the main axis is where
 * a tooltip can actually be rescued — there is usually a whole screen on the
 * other side of the control. SHIFT second, because sliding along the cross axis
 * keeps the card touching its control even when it is no longer centred on it.
 * CLAMP last and only when the card is bigger than the space that exists, which
 * is the one case with no good answer: park it at the margin and let it overlap
 * rather than let it leave the screen.
 */
export function placeTip(input: {
  anchor: TipRect
  tip: TipSize
  viewport: TipSize
  /** Default `DEFAULT_SIDE`. */
  prefer?: TipSide
  /** Default `GAP`. */
  gap?: number
  /** Default `MARGIN`. */
  margin?: number
}): TipPlacement {
  const { anchor, tip, viewport } = input
  const prefer = input.prefer ?? DEFAULT_SIDE
  const gap = input.gap ?? GAP
  const margin = input.margin ?? MARGIN

  const topFor = (side: TipSide): number =>
    side === "above" ? anchor.top - gap - tip.height : anchor.top + anchor.height + gap
  const fits = (side: TipSide): boolean => {
    const top = topFor(side)
    return top >= margin && top + tip.height <= viewport.height - margin
  }

  const other: TipSide = prefer === "above" ? "below" : "above"
  let side = prefer
  if (!fits(prefer)) {
    if (fits(other)) {
      side = other
    } else {
      /*
       * Neither side fits — a short window, or a control taller than the room
       * around it. Take whichever has more space and let the clamp below deal
       * with the remainder, rather than honouring a preference that puts the
       * card further off-screen than the alternative would.
       */
      const above = anchor.top - margin
      const below = viewport.height - margin - (anchor.top + anchor.height)
      side = below > above ? "below" : "above"
    }
  }

  // ---- cross axis: centred on the control, then slid back inside ----
  const centred = anchor.left + anchor.width / 2 - tip.width / 2
  const minLeft = margin
  const maxLeft = viewport.width - tip.width - margin
  let left = centred
  let shifted = false
  let clamped = false
  if (maxLeft < minLeft) {
    // Wider than the whole band. Nothing to shift to; start at the margin and
    // let the overflow fall off the far side, where less of the label is lost.
    left = minLeft
    clamped = true
  } else if (centred < minLeft) {
    left = minLeft
    shifted = true
  } else if (centred > maxLeft) {
    left = maxLeft
    shifted = true
  }

  // ---- main axis: the chosen side, then the last resort ----
  let top = topFor(side)
  const minTop = margin
  const maxTop = viewport.height - tip.height - margin
  if (maxTop < minTop) {
    top = minTop
    clamped = true
  } else if (top < minTop) {
    top = minTop
    clamped = true
  } else if (top > maxTop) {
    top = maxTop
    clamped = true
  }

  /*
   * Rounded, because a card at a half pixel is a card with a soft edge and
   * blurred text — the one rendering artefact a 12px label cannot carry.
   */
  return { left: Math.round(left), top: Math.round(top), side, flipped: side !== prefer, shifted, clamped }
}

// ───────────────────────────────────────────────────── the environment ─────

const now = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now()

/*
 * Reduced motion (`prefersReducedMotion`, from `motion.ts`): the stylesheet
 * clamps the transitions, and the runtime also asks, so it never starts a
 * travel and closes in one step rather than on the exit timer.
 */

/** True when frames exist. jsdom only has them under `pretendToBeVisual`. */
const framed = (): boolean => typeof requestAnimationFrame === "function"

// ───────────────────────────────────────────────────────── the runtime ─────

interface Card {
  /** The placed, sized box. Carries the open attribute and the side variables. */
  root: HTMLElement
  /** The label's text. Its layer centres it in the box. */
  face: HTMLElement
  /** An unseen copy of the face, for measuring. See `css/tooltip.ts`. */
  ruler: HTMLElement
}

export type TipOwner = "pointer" | "focus" | "script"

interface BorrowedTitle {
  node: HTMLElement
  value: string
  watch: MutationObserver | null
}

export type TipState =
  | { kind: "closed"; warmUntil: number; lastRect: TipRect | null }
  | {
      kind: "open"
      anchor: HTMLElement
      owner: TipOwner
      measured: TipSize
      rect: TipRect
      borrowed: BorrowedTitle | null
      leaveTimer: ReturnType<typeof setTimeout> | null
      followFrame: number
    }
  | {
      kind: "closing"
      anchor: HTMLElement
      rect: TipRect
      borrowed: BorrowedTitle | null
      closeTimer: ReturnType<typeof setTimeout>
    }

let card: Card | null = null
let tipState: TipState = { kind: "closed", warmUntil: 0, lastRect: null }
let release: (() => void) | null = null

const currentBorrowed = (): BorrowedTitle | null => (tipState.kind === "closed" ? null : tipState.borrowed)
const currentShownRect = (): TipRect | null => (tipState.kind === "closed" ? tipState.lastRect : tipState.rect)

// ---- placing the card ----------------------------------------------------

/**
 * Put the card at `rect`, travelling there or not.
 *
 * `travel` sets the transform's transition to the kit's 150ms for this one
 * write and to zero otherwise; the variable and the transform change in the
 * same style update, so the browser starts the transition with the new
 * duration. Only `translate` travels: width and height are written plainly.
 */
function place(rect: TipRect, travel: boolean): void {
  if (!card) return
  const style = card.root.style
  style.setProperty("--de-tip-travel", `${travel ? TIP_TRAVEL_MS : 0}ms`)
  style.transform = `translate(${rect.left}px, ${rect.top}px)`
  style.width = `${rect.width}px`
  style.height = `${rect.height}px`
  if (tipState.kind === "open" || tipState.kind === "closing") tipState.rect = rect
  else tipState.lastRect = rect
}

/**
 * Whether a tip landing at `next` is a neighbour of the last one — the kit's
 * warm-hover test: the gap between the two rectangles, edge to edge, within
 * twice the smaller height. An unrelated control elsewhere opens in place.
 */
function nearby(next: TipRect): boolean {
  const shown = currentShownRect()
  if (!shown) return false
  if (shown.left === next.left && shown.top === next.top) return false
  const gapX = Math.max(0, shown.left - (next.left + next.width), next.left - (shown.left + shown.width))
  const gapY = Math.max(0, shown.top - (next.top + next.height), next.top - (shown.top + shown.height))
  return Math.hypot(gapX, gapY) <= Math.min(shown.height, next.height) * NEAR
}

// ---- the card ------------------------------------------------------------

/** The card, made once. Idempotent, and re-parents itself if it is torn out. */
function ensureCard(): Card {
  if (card && card.root.isConnected && card.ruler.isConnected) return card
  if (!card) {
    const face = el("div", { class: "de-tip-face" })
    const box = el("div", { class: "de-tip-box" }, [el("div", { class: "de-tip-layer" }, [face])])
    card = {
      root: el("div", {
        class: "de-tip",
        // Decoration. The control keeps its own name — see the header.
        "aria-hidden": "true",
      }, [box]),
      face,
      ruler: el("div", { class: "de-tip-ruler de-tip-face" }),
    }
  }
  mountChrome(card.root, card.ruler)
  return card
}

function setWrap(node: HTMLElement, wrap: boolean): void {
  if (wrap) node.setAttribute(TIP_WRAP_ATTR, "")
  else node.removeAttribute(TIP_WRAP_ATTR)
}

/**
 * How big the card has to be for this label — from a second, unseen face.
 *
 * The card carries an explicit width and height at all times, so it cannot be
 * measured by looking at it. The ruler shares `.de-tip-face`, so its box IS the
 * answer. Ceiled rather than rounded: a card a third of a pixel narrower than
 * its text drops the last glyph to a second line.
 */
function measure(text: string, wrap: boolean): TipSize {
  const ruler = ensureCard().ruler
  ruler.textContent = text
  setWrap(ruler, wrap)
  const box = ruler.getBoundingClientRect()
  return { width: Math.ceil(box.width), height: Math.ceil(box.height) }
}

/** How long the next open/close fade takes: 0 to open, the exit to close. */
function pop(ms: number): void {
  card?.root.style.setProperty("--de-tip-pop", `${prefersReducedMotion() ? 0 : ms}ms`)
}

/** The side, as the origin the exit shrinks toward: the control's edge. */
function applySide(side: TipSide): void {
  card?.root.style.setProperty("--de-tip-origin", side === "above" ? "center bottom" : "center top")
}

/** Write the label in place. Nothing slides, blurs or crossfades. */
function relabel(text: string, wrap: boolean): void {
  const target = ensureCard().face
  target.textContent = text
  setWrap(target, wrap)
}

// ---- reading the call site -----------------------------------------------

function releaseBorrowed(held: BorrowedTitle | null): void {
  if (!held) return
  /* Before the write, or handing the attribute back would look like the call
     site putting it back and the observer would take it away again. */
  held.watch?.disconnect()
  if (held.node.isConnected) held.node.setAttribute("title", held.value)
}

/** Take the `title` off `node` and keep it off. */
function createBorrow(node: HTMLElement, value: string): BorrowedTitle {
  node.removeAttribute("title")
  const entry: BorrowedTitle = { node, value, watch: null }
  if (typeof MutationObserver === "function") {
    const watch = new MutationObserver(() => {
      if (currentBorrowed() !== entry) return
      // The control went away under the pointer — a button hiding itself once
      // its work is done. No pointer event says so until the pointer
      // next moves, so the card stood over nothing until the grace timer ran
      // out. It closes now, and hands the title back in the same breath.
      if (node.hidden) {
        hideTip()
        return
      }
      const written = node.getAttribute("title")
      if (written === null) return
      entry.value = written
      node.removeAttribute("title")
    })
    watch.observe(node, { attributes: true, attributeFilter: ["title", "hidden"] })
    entry.watch = watch
  }
  return entry
}

/**
 * The label, and where it came from.
 *
 * `data-de-tip` wins over `title` where both are present, which is the same
 * precedence `css/annotations.ts` already established so that a call site can
 * add the attribute before taking the other one away without doubling up.
 */
function labelOf(node: HTMLElement): { text: string; fromTitle: boolean } | null {
  const tip = node.getAttribute(TIP_ATTR)
  if (tip) return { text: tip, fromTitle: false }
  const title = node.getAttribute("title")
  if (title) return { text: title, fromTitle: true }
  const held = currentBorrowed()
  if (held && held.node === node && held.value) return { text: held.value, fromTitle: true }
  return null
}

/** The tipped control at or above `target`, if any — including the active borrowed-title host and its descendants. */
function anchorFor(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const held = currentBorrowed()
  const closest = target.closest<HTMLElement>(`[${TIP_ATTR}], [title]`)
  const validClosest = closest && labelOf(closest) ? closest : null
  if (held && (target === held.node || held.node.contains(target))) {
    // A descendant with its own tip still wins; an ancestor outside `held.node` does not.
    if (validClosest && held.node.contains(validClosest) && validClosest !== held.node) return validClosest
    return held.node
  }
  return validClosest
}

// ---- the state machine ---------------------------------------------------

const clearLeaveTimer = (): void => {
  if (tipState.kind !== "open" || tipState.leaveTimer === null) return
  clearTimeout(tipState.leaveTimer)
  tipState.leaveTimer = null
}

const clearCloseTimer = (): void => {
  if (tipState.kind !== "closing") return
  clearTimeout(tipState.closeTimer)
}

/**
 * Show the card for `node`, now.
 *
 *   closed, cold      appear in place, in the final state.
 *   warm or open      appear (or stay) and TRAVEL from the last card's place
 *                     if the two are neighbours; otherwise appear in place.
 *   closing           caught on the way out: back to open at once, no fade in.
 */
function show(node: HTMLElement, owner: TipOwner): void {
  // A hidden control still gets the `pointerover` the press that hid it left
  // behind, and a card opened for it stood over nothing until the pointer moved.
  if (!node.isConnected || node.closest("[hidden]")) return
  const label = labelOf(node)
  if (!label) return

  const prevBorrowed = currentBorrowed()
  let nextBorrowed: BorrowedTitle | null = null
  if (label.fromTitle) {
    if (prevBorrowed && prevBorrowed.node === node) {
      prevBorrowed.value = label.text
      nextBorrowed = prevBorrowed
    } else {
      releaseBorrowed(prevBorrowed)
      nextBorrowed = createBorrow(node, label.text)
    }
  } else {
    releaseBorrowed(prevBorrowed)
  }

  const c = ensureCard()
  const warm = tipState.kind !== "closed" || now() < tipState.warmUntil
  clearLeaveTimer()
  clearCloseTimer()
  if (tipState.kind === "open" && tipState.followFrame) {
    cancelAnimationFrame(tipState.followFrame)
    tipState.followFrame = 0
  }

  /*
   * Wrap, then measure, then wrap again if the answer was too wide — against
   * the SMALLER of `TIP_WRAP_WIDTH` (where the sheet says a label has become
   * prose) and the viewport band (where the screen runs out of room).
   */
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  let wrap = node.closest(`[${TIP_WRAP_ATTR}]`) !== null
  let size = measure(label.text, wrap)
  const widest = Math.min(TIP_WRAP_WIDTH, viewport.width - MARGIN * 2)
  if (!wrap && size.width > widest) {
    wrap = true
    size = measure(label.text, wrap)
  }

  const placement = placeTip({ anchor: node.getBoundingClientRect(), tip: size, viewport })
  const nextRect = { left: placement.left, top: placement.top, width: size.width, height: size.height }
  const shouldTravel = warm && !prefersReducedMotion() && nearby(nextRect)

  applySide(placement.side)
  relabel(label.text, wrap)
  tipState = {
    kind: "open",
    anchor: node,
    owner,
    measured: size,
    rect: nextRect,
    borrowed: nextBorrowed,
    leaveTimer: null,
    followFrame: 0,
  }
  place(nextRect, shouldTravel)

  pop(0)
  c.root.setAttribute(OPEN_ATTR, "")
  /* Idempotent, and unconditional so the listeners cannot be left off. */
  attachFollow()
}

function finishClose(warmUntilValue?: number): void {
  const prev = tipState
  if (prev.kind === "open") {
    if (prev.leaveTimer !== null) clearTimeout(prev.leaveTimer)
    if (prev.followFrame) cancelAnimationFrame(prev.followFrame)
  } else if (prev.kind === "closing") {
    clearTimeout(prev.closeTimer)
  }
  detachFollow()
  if (prev.kind !== "closed") releaseBorrowed(prev.borrowed)
  const lastRect = prev.kind === "closed" ? prev.lastRect : prev.rect
  const warmUntil = warmUntilValue ?? (prev.kind === "closed" ? prev.warmUntil : now() + WARM)
  tipState = { kind: "closed", warmUntil, lastRect }
  card?.root.removeAttribute(OPEN_ATTR)
}

/**
 * Start taking the card down, and open the warm window as it goes.
 *
 * The window opens HERE rather than when the card has finished fading, because
 * that is what makes a sweep feel continuous: the 320ms is measured from the
 * reader's decision to leave, not from the end of an animation.
 */
function beginClose(instant: boolean): void {
  if (tipState.kind !== "open") return
  const prev = tipState
  if (prev.leaveTimer !== null) clearTimeout(prev.leaveTimer)
  if (prev.followFrame) cancelAnimationFrame(prev.followFrame)
  const warmUntil = now() + WARM
  if (instant || prefersReducedMotion() || !card) {
    pop(0)
    finishClose(warmUntil)
    return
  }
  pop(TIP_CLOSE_MS)
  card.root.removeAttribute(OPEN_ATTR)
  const closeTimer = after(TIP_CLOSE_MS, () => finishClose(warmUntil))
  tipState = {
    kind: "closing",
    anchor: prev.anchor,
    rect: prev.rect,
    borrowed: prev.borrowed,
    closeTimer,
  }
}

function schedule(node: HTMLElement, by: "pointer" | "focus"): void {
  if (tipState.kind === "open" && tipState.anchor === node && tipState.leaveTimer === null) {
    if (by === "pointer") tipState.owner = "pointer"
    return
  }
  show(node, by)
}

/** Leave a control: nothing for `GRACE`, then close. */
function leave(): void {
  if (tipState.kind !== "open" || tipState.leaveTimer !== null) return
  const timer = after(GRACE, () => {
    if (tipState.kind === "open" && tipState.leaveTimer === timer) {
      tipState.leaveTimer = null
      beginClose(false)
    }
  })
  tipState.leaveTimer = timer
}

/** The card for a node the keyboard reached without focusing it: a swatch the grid's arrows land on. */
export function showTip(node: HTMLElement): void {
  clearLeaveTimer()
  show(node, "script")
}

/**
 * Take the card down now, with no grace and no fade.
 *
 * For the answers rather than the departures: Escape, a press, the window going
 * away. Exported because it is the one piece of this a surface outside the file
 * may legitimately need — a menu opening under the pointer, say.
 */
export function hideTip(): void {
  clearLeaveTimer()
  if (tipState.kind === "open") beginClose(true)
  else if (tipState.kind === "closing") finishClose()
}

// ---- following the control ------------------------------------------------

let following = false

/**
 * The control moved under the card. Put the card back on it.
 *
 * Coalesced into one frame, so a scroll that fires forty events does four
 * measurements, and only attached while a card is up.
 */
function reposition(): void {
  if (tipState.kind !== "open" || !card) return
  tipState.followFrame = 0
  if (!tipState.anchor.isConnected) {
    hideTip()
    return
  }
  const placement = placeTip({
    anchor: tipState.anchor.getBoundingClientRect(),
    tip: tipState.measured,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  })
  applySide(placement.side)
  /* A jump: the card is keeping up with a control the reader is scrolling
     past, and easing after it would lag by exactly the easing. */
  place({ left: placement.left, top: placement.top, width: tipState.measured.width, height: tipState.measured.height }, false)
}

const onFollow = (): void => {
  if (tipState.kind !== "open" || tipState.followFrame || !framed()) return
  tipState.followFrame = requestAnimationFrame(reposition)
}
const onHidden = (): void => {
  if (document.visibilityState === "hidden") hideTip()
}

/**
 * Attach the three listeners that only matter while a card is up.
 *
 * Capturing, because a scroll inside a panel does not bubble to the window.
 * Passive, because this never calls `preventDefault` and a non-passive scroll
 * listener on the document taxes every scroll in the app being edited — which
 * is the cost the previous implementation paid for the whole session, and this
 * one pays only while something is on screen.
 */
function attachFollow(): void {
  if (following) return
  following = true
  window.addEventListener("scroll", onFollow, { capture: true, passive: true })
  window.addEventListener("resize", onFollow)
  document.addEventListener("visibilitychange", onHidden)
}

function detachFollow(): void {
  if (!following) return
  following = false
  if (tipState.kind === "open" && tipState.followFrame) {
    cancelAnimationFrame(tipState.followFrame)
    tipState.followFrame = 0
  }
  window.removeEventListener("scroll", onFollow, true)
  window.removeEventListener("resize", onFollow)
  document.removeEventListener("visibilitychange", onHidden)
}

// ---- installation ---------------------------------------------------------

/**
 * True when the focus that just landed is the kind a tooltip answers.
 *
 * `:focus-visible`, the same test the three stylesheets used, so clicking a
 * toolbar button does not leave a label hanging over the bar after the pointer
 * has gone. Guarded because a `matches()` with a selector the engine does not
 * know throws, and the suites drive this chrome under jsdom — where the honest
 * answer to "is this focus visible" is that there is nothing to see, so the
 * tip is allowed and the test can assert on it.
 */
function focusIsVisible(node: HTMLElement): boolean {
  try {
    return node.matches(":focus-visible")
  } catch {
    return true
  }
}

/**
 * Mount the one tooltip. Idempotent; returns the teardown.
 */
export function installTooltips(): () => void {
  if (release) return release

  /* Eagerly, so the first card of the session has a computed style for its
     exit fade and its travel to start from. */
  ensureCard()

  const onPointerOver = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return
    const node = anchorFor(event.target)
    if (node) schedule(node, "pointer")
    else leave()
  }
  /* Leaving the window entirely: `relatedTarget` is null and no `pointerover`
     will follow to close it. */
  const onPointerOut = (event: PointerEvent): void => {
    if (event.relatedTarget === null) leave()
  }
  /*
   * Focus landing somewhere untipped closes only a tip that focus opened. A tip
   * the pointer rests on is the pointer's: a panel taking focus as it opens, or
   * a script focusing a field, says nothing about it — the same reasoning as
   * `onFocusOut` below.
   */
  const onFocusIn = (event: FocusEvent): void => {
    const node = anchorFor(event.target)
    if (node && focusIsVisible(node)) schedule(node, "focus")
    else if (tipState.kind === "open" && tipState.owner === "focus") leave()
  }
  /*
   * Only a focus-owned tip closes on `focusout`, and only for the control the
   * card is for. Because `anchorFor` matches borrowed-title hosts too, leaving
   * a title-only control still closes its tip cleanly.
   */
  const onFocusOut = (event: FocusEvent): void => {
    if (tipState.kind === "open" && tipState.owner === "focus" && anchorFor(event.target) === tipState.anchor) {
      hideTip()
    }
  }
  /*
   * An Escape that closes an open card is spent, and is marked so, so no
   * other Escape handler (a deselect, a close) also acts on the same press:
   * close, then deselect, one step per press. Registered on `window` capture
   * so it runs ahead of canvas/board/shortcuts handlers.
   */
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return
    if (tipState.kind === "open") event.preventDefault()
    hideTip()
  }
  /*
   * A press is an answer. The reader stopped asking what the control does and
   * did it — and on a control that opens a menu, the card would otherwise sit
   * over the menu it just opened.
   */
  const onPointerDown = (): void => hideTip()

  const stops = withDezziListeners(() => [
    listen(document, "pointerover", onPointerOver as EventListener, true),
    listen(document, "pointerout", onPointerOut as EventListener, true),
    listen(document, "focusin", onFocusIn as EventListener, true),
    listen(document, "focusout", onFocusOut as EventListener, true),
    listen(document, "pointerdown", onPointerDown, true),
    listen(window, "keydown", onKeyDown as EventListener, true),
    listen(window, "blur", hideTip),
  ])

  release = () => {
    for (const stop of stops) stop()
    hideTip()
    detachFollow()
    card?.root.remove()
    card?.ruler.remove()
    card = null
    tipState = { kind: "closed", warmUntil: 0, lastRect: null }
    release = null
  }
  return release
}

// ───────────────────────────────────────────────────── the call sites ──────

/**
 * The attribute bag for an `el()` call — the shape the chrome already builds.
 *
 * `shell/toolbar.ts` still has a private helper (`tip`) that builds this bag,
 * down to the ` · ` separator and the key order, and its comment argues the
 * case: one parameter rather than two "because the tip has one shape, and a
 * second overload would be how the separator ends up spelled two ways". That is
 * true of the whole chrome rather than of one file, so `tipAttrs(label,
 * { second })` returns exactly what that helper returns, for it to switch to.
 *
 * `aria-label` comes with it and is not optional. A card marked `aria-hidden`
 * is not a name, so a control given only a tip is a control with no accessible
 * name at all — the thing this pairing exists to make unspellable.
 */
export function tipAttrs(label: string, options: TipOptions = {}): Record<string, string> {
  return { [TIP_ATTR]: tipText(label, options), "aria-label": label }
}

/** The card's text: the name, then ` · ` and the second part when there is one. */
function tipText(label: string, options: TipOptions): string {
  return options.second ? `${label} · ${options.second}` : label
}

/**
 * The same thing for an element that already exists.
 *
 * Writes attributes and nothing else — there is no per-element listener and no
 * registry, so a control built this way behaves identically to one built with
 * `tipAttrs`, and removing the attribute is all it takes to remove the tip.
 *
 * It does NOT touch `aria-label`: a control may well be named by its own text
 * and overwriting that with the tip's wording is how a "Save" button comes to
 * announce "Save · ⌘S". Pass the name through `tipAttrs` at construction, or
 * set it at the call site.
 */
export function tip(node: HTMLElement, label: string, options: TipOptions = {}): void {
  node.setAttribute(TIP_ATTR, tipText(label, options))
  /* A `title` left behind would paint the OS tip over ours a second later. */
  node.removeAttribute("title")
}
