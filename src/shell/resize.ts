/**
 * Draggable panel seams.
 *
 * Both side panels can be resized by their inner edge, with the keyboard, and
 * by a double-click that puts them back where they started. Plain DOM, with
 * zero runtime dependencies: a 1D pointer-drag state machine, a rAF cubic-bezier
 * settle on the chrome's `tokens.ease` curve, WAI-ARIA `role="separator"`
 * bounds and keyboard controls, and elastic desired-vs-applied fitting.
 *
 * ## Two widths, not one
 *
 * Each panel has a DESIRED width — what the user dragged it to, and what gets
 * persisted — and an APPLIED width, which is the desired one after the window
 * has had its say. They are separate because the alternative loses information:
 * squeeze a 420px inspector down to 260 to fit a narrow window, write that back
 * as the desired width, and widening the window again leaves it at 260 with
 * nothing to restore from. Keeping the two apart is what makes the layout
 * actually elastic — `layout()` below re-derives applied from desired on every
 * window resize, so a panel gives room up under pressure and takes it back when
 * the pressure goes.
 *
 * ## Where the app's inset comes from
 *
 * The app is inset by padding on `<html>` (`--de-left` / `--de-right`, written
 * by `shell.ts`), and `shell.ts` has a long-standing rule that the inset moves
 * in ONE step rather than animating, because transitioning it relayouts the
 * whole app on every frame. That rule survives here, narrowed rather than
 * broken: during a DRAG the inset follows the live value, because a resize the
 * app does not follow is not a resize — you would be dragging a panel over a
 * page that reflows once you let go. Every other time the width moves under its
 * own animation (a settle, a window resize) the inset jumps straight to the
 * destination and the panel slides over ground the app has already given up,
 * which is exactly what the hide/show transition already does.
 *
 * ## The two machines, per side
 *
 * Open or closed is the SHELL's state (`layersOpen` / `inspectorOpen`); this
 * file holds a copy in `Entry.open`, written only by `setOpen`, and reports a
 * close upward through `onClose` rather than taking one. `Entry.collapse` is
 * the only state of its own, and it exists only for the length of a drag:
 *
 *   open       --drag below half the minimum-->  collapsing  (collapse "pending")
 *   collapsing --drag back above it-->           open        (collapse "none")
 *   collapsing --pointercancel-->                open        (collapse "none")
 *   collapsing --pointerup-->                    closed      (onClose, collapse "none")
 *   open       --Enter on the focused seam-->    closed      (onClose at once)
 *   closed     --toolbar toggle | key-->         open        (setOpen from the shell)
 *
 * Widths, per side:
 *
 *   prefit   --ready()-->                       fitted to innerWidth (jumped)
 *   fitted to innerWidth --first frame-->       fitted to the rail   (jumped)
 *   fitted   --drag end | arrow key | reset-->  desired = n, persisted, layout()
 *   fitted   --window resize | setOpen-->       applied re-derived from desired
 *   fitted   --size change-->                   painted; reported to the shell
 *                                               only when the inset moved
 *
 * DESIRED never comes from the fitting pass; APPLIED never reaches storage;
 * REPORTED is the last inset the shell was told, so an unchanged one costs
 * nothing.
 */

import { el } from "../core/dom"
import { withDezziListeners } from "../core/focus"
import { readJsonPref, writeJsonPref } from "../core/prefs"
import { tokens } from "../core/tokens"
import { prefersReducedMotion } from "../core/motion"

type PanelSide = "left" | "right"

const SIDES: readonly PanelSide[] = ["left", "right"]

// Kept on the fill and separator nodes so any external selector or suite
// expecting the rail's attribute markers continues to match.
const FILL_ATTRIBUTE = "data-motion-panels-fill"
const SEPARATOR_ATTRIBUTE = "data-motion-panels-separator"

/** Minimum pointer travel in pixels before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 3
/** Width-to-width settle duration in ms (matches prior settle clock; 0 under reduced motion). */
const SETTLE_MS = 250
/** Subtle rubber-band factor while pulling past a min/max limit. */
const RUBBER_BAND = 0.15

interface PanelResize {
  /** The flex row holding both panels and the canvas gap between them. */
  rail: HTMLElement
  /**
   * Tell the rail it is on screen. Must be called once the shell has appended
   * it, and see the implementation for what goes wrong if it is not.
   */
  ready(): void
  /** Shows or hides one panel, and the seam that resizes it, together. */
  setOpen(side: PanelSide, open: boolean): void
  /** What the app's inset on that side should be right now, in pixels. */
  inset(side: PanelSide): number
  destroy(): void
}

interface PanelResizeOptions {
  left: HTMLElement
  right: HTMLElement
  /** A width the insets depend on has moved. */
  onResize(): void
  /**
   * A drag pulled the panel shut.
   *
   * Reported rather than acted on, because "closed" is the shell's state to
   * hold — the toolbar has a toggle for the same thing, and two owners for one
   * boolean is how a panel ends up shut with its toggle still lit.
   */
  onClose(side: PanelSide): void
}

interface Spec {
  label: string
  defaultSize: number
  minSize: number
  /** A share of the window rather than a pixel cap; see `tokens.size`. */
  maxShare: number
}

const SPECS: Record<PanelSide, Spec> = {
  left: {
    label: "Resize left panel",
    defaultSize: tokens.size.panelWidth,
    minSize: tokens.size.panelMinWidth,
    maxShare: tokens.size.panelMaxShare,
  },
  right: {
    label: "Resize inspector",
    defaultSize: tokens.size.inspectorWidth,
    minSize: tokens.size.inspectorMinWidth,
    maxShare: tokens.size.inspectorMaxShare,
  },
}

function cubicBezierPoints(curve: string): [number, number, number, number] {
  const numbers = curve.match(/-?\d*\.?\d+/g)?.map(Number)
  return numbers?.length === 4 ? (numbers as [number, number, number, number]) : [0.32, 0.72, 0, 1]
}

/** Evaluates a 1D cubic-bezier easing curve at progress `x` in [0, 1]. */
function createCubicBezier([x1, y1, x2, y2]: [number, number, number, number]): (x: number) => number {
  const sample = (a: number, b: number, t: number) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t
  const slope = (a: number, b: number, t: number) => 3 * (1 - 3 * b + 3 * a) * t * t + 2 * (3 * b - 6 * a) * t + 3 * a
  return (x: number): number => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 6; i += 1) {
      const dx = sample(x1, x2, t) - x
      const d = slope(x1, x2, t)
      if (Math.abs(d) < 1e-6) break
      t -= dx / d
    }
    if (t < 0 || t > 1) {
      let lo = 0
      let hi = 1
      t = x
      for (let i = 0; i < 12; i += 1) {
        const mid = (lo + hi) / 2
        if (sample(x1, x2, mid) < x) lo = mid
        else hi = mid
        t = mid
      }
    }
    return sample(y1, y2, t)
  }
}

const settleEase = createCubicBezier(cubicBezierPoints(tokens.ease))

// ──────────────────────────────────────────────── remembering widths ───────

const STORAGE_KEY = "dezzi:panel-widths"

type Widths = Partial<Record<PanelSide, number>>

function parseWidths(parsed: unknown): Widths | null {
  if (typeof parsed !== "object" || parsed === null) return null
  const widths: Widths = {}
  for (const side of SIDES) {
    const value = (parsed as Record<string, unknown>)[side]
    if (typeof value !== "number" || !Number.isFinite(value)) continue
    widths[side] = Math.max(SPECS[side].minSize, Math.round(value))
  }
  return widths
}

const storedWidths = (): Widths => readJsonPref(STORAGE_KEY, parseWidths) ?? {}

const rememberWidths = (widths: Record<PanelSide, number>): void =>
  writeJsonPref(STORAGE_KEY, widths)

// ────────────────────────────────────────────────────────── the rail ───────

interface Entry {
  side: PanelSide
  panel: HTMLElement
  separator: HTMLElement
  spec: Spec
  /** What the user asked for. Never written by the fitting pass. */
  desired: number
  /** What the window allowed. The target width outside a live drag. */
  applied: number
  /** The width currently painted on `panel.style.width` (may be mid-drag or mid-settle). */
  current: number
  open: boolean
  dragging: boolean
  /**
   * "pending" while a drag holds the panel below half its minimum; the close
   * lands when that drag ends. Only ever "pending" while dragging.
   */
  collapse: "none" | "pending"
  /** The last inset reported upward, so an unchanged value costs nothing. */
  reported: number
  /** Active rAF id for width-to-width settle animation, or 0 when idle. */
  rafId: number
}

interface ActiveDrag {
  pointerId: number
  startX: number
  startSize: number
  moved: boolean
  usingWindow: boolean
}

export function mountPanelResize(options: PanelResizeOptions): PanelResize {
  /*
   * The rail's width, read off the viewport rather than the rail.
   *
   * The rail fills `.de-root`, which is fixed at `inset: 0`, so the two are
   * the same number. The root element's `clientWidth` is the viewport minus
   * any classic scrollbar, which is what a fixed box at `inset: 0` gets. It
   * still needs a laid-out page to answer, so boot does not ask it before the
   * first frame (see `ready`).
   */
  const railWidth = () => document.documentElement.clientWidth
  const fill = el("div", { class: "de-rail-fill", [FILL_ATTRIBUTE]: "" })
  const saved = storedWidths()
  const entries = {} as Record<PanelSide, Entry>
  const teardown: Array<() => void> = []

  let measured = 0
  let booted = false

  const stopAnimation = (entry: Entry): void => {
    if (entry.rafId !== 0) {
      cancelAnimationFrame(entry.rafId)
      entry.rafId = 0
    }
  }

  /** Maximum pixel width `entry` may reach given the viewport and its neighbour. */
  const maxBoundFor = (entry: Entry, total = railWidth() || measured || window.innerWidth || 1440): number => {
    const otherSide: PanelSide = entry.side === "left" ? "right" : "left"
    const other = entries[otherSide]
    const otherWidth = other?.open ? other.applied : 0
    const byShare = Math.round(total * entry.spec.maxShare)
    const byCanvas = total - tokens.size.canvasMinWidth - otherWidth
    return Math.max(entry.spec.minSize, Math.min(byShare, byCanvas))
  }

  const updateAria = (entry: Entry, total?: number): void => {
    const max = maxBoundFor(entry, total)
    entry.separator.setAttribute("aria-valuemin", String(entry.spec.minSize))
    entry.separator.setAttribute("aria-valuemax", String(max))
    entry.separator.setAttribute("aria-valuenow", String(Math.max(0, Math.round(entry.current))))
  }

  /** The width the app should be inset by on this side, right now. */
  const insetOf = (entry: Entry): number => {
    if (!entry.open) return 0
    return Math.round(entry.dragging ? entry.current : entry.applied)
  }

  /** The one write that puts a width on screen. */
  const paint = (entry: Entry): void => {
    entry.panel.style.width = `${Math.max(0, Math.round(entry.current))}px`
  }

  /**
   * Paint the width, and tell the shell only when its own number moved.
   *
   * Outside a drag the inset is pinned to the destination (`entry.applied`), so
   * settle frames never relayout the host app.
   */
  const publish = (entry: Entry, total?: number): void => {
    paint(entry)
    updateAria(entry, total)
    const next = insetOf(entry)
    if (next === entry.reported) return
    entry.reported = next
    options.onResize()
  }

  const animateTo = (entry: Entry, target: number, instant: boolean, total?: number): void => {
    stopAnimation(entry)
    if (instant || prefersReducedMotion() || Math.round(entry.current) === Math.round(target)) {
      entry.current = target
      publish(entry, total)
      return
    }
    const from = entry.current
    const delta = target - from
    const start = performance.now()
    // Move the inset to the destination immediately in one step; animate only the panel width.
    const nextInset = insetOf(entry)
    if (nextInset !== entry.reported) {
      entry.reported = nextInset
      options.onResize()
    }
    updateAria(entry, total)
    const step = (): void => {
      const progress = Math.min(1, (performance.now() - start) / SETTLE_MS)
      entry.current = progress >= 1 ? target : from + delta * settleEase(progress)
      paint(entry)
      entry.separator.setAttribute("aria-valuenow", String(Math.max(0, Math.round(entry.current))))
      if (progress < 1) {
        entry.rafId = requestAnimationFrame(step)
      } else {
        entry.rafId = 0
        publish(entry, total)
      }
    }
    entry.rafId = requestAnimationFrame(step)
  }

  /**
   * How wide each panel is allowed to be, given the window and each other.
   *
   * Every open panel is guaranteed its minimum, the canvas is guaranteed its
   * floor, and whatever is left over is handed out widest-first — the panel
   * with the most slack above its own minimum is the one with the most to give,
   * so it is the one asked first.
   */
  const layout = (instant = false, total = railWidth()): void => {
    if (total <= 0) return

    const open = SIDES.filter((side) => entries[side].open)
    const floors = open.reduce((sum, side) => sum + entries[side].spec.minSize, 0)
    let slack = Math.max(0, total - tokens.size.canvasMinWidth - floors)

    for (const side of [...open].sort((a, b) => entries[b].desired - entries[a].desired)) {
      const entry = entries[side]
      const ceiling = Math.min(entry.spec.minSize + slack, Math.round(total * entry.spec.maxShare))
      const applied = Math.max(entry.spec.minSize, Math.min(entry.desired, ceiling))
      slack = Math.max(0, slack - (applied - entry.spec.minSize))
      const changed = applied !== entry.applied
      entry.applied = applied
      if (!changed) {
        updateAria(entry, total)
        continue
      }
      animateTo(entry, applied, instant, total)
    }
  }

  const commitDesired = (entry: Entry, next: number): void => {
    entry.desired = next
    rememberWidths({ left: entries.left.desired, right: entries.right.desired })
    layout()
  }

  const build = (side: PanelSide): Entry => {
    const spec = SPECS[side]
    const panel = options[side]
    const separator = el("div", {
      class: `de-separator de-separator--${side}`,
      role: "separator",
      tabindex: "0",
      "aria-orientation": "vertical",
      "aria-label": spec.label,
      [SEPARATOR_ATTRIBUTE]: "",
    })

    const desired = saved[side] ?? spec.defaultSize
    const entry: Entry = {
      side,
      panel,
      separator,
      spec,
      desired,
      applied: desired,
      current: desired,
      open: !panel.hidden,
      dragging: false,
      collapse: "none",
      reported: -1,
      rafId: 0,
    }
    entries[side] = entry
    return entry
  }

  const attachSeam = (entry: Entry): (() => void) => {
    const { separator, spec } = entry
    let drag: ActiveDrag | null = null

    const clearDrag = (): void => {
      if (!drag) return
      const { pointerId, usingWindow } = drag
      drag = null
      entry.dragging = false
      separator.removeAttribute("data-resizing")
      try {
        separator.releasePointerCapture?.(pointerId)
      } catch {
        // Capture may already have ended on pointerup/pointercancel.
      }
      if (usingWindow) {
        window.removeEventListener("pointermove", onPointerMove)
        window.removeEventListener("pointerup", onPointerUp)
        window.removeEventListener("pointercancel", onPointerCancel)
      }
    }

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return
      stopAnimation(entry)
      let usingWindow = false
      try {
        if (typeof separator.setPointerCapture === "function") {
          separator.setPointerCapture(event.pointerId)
        } else {
          usingWindow = true
        }
      } catch {
        usingWindow = true
      }
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startSize: entry.current,
        moved: false,
        usingWindow,
      }
      if (usingWindow) {
        withDezziListeners(() => {
          window.addEventListener("pointermove", onPointerMove)
          window.addEventListener("pointerup", onPointerUp)
          window.addEventListener("pointercancel", onPointerCancel)
        })
      }
    }

    const onPointerMove = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.pointerId) return
      const rawDelta = entry.side === "left" ? event.clientX - drag.startX : drag.startX - event.clientX
      if (!drag.moved) {
        if (Math.abs(rawDelta) < DRAG_THRESHOLD_PX) return
        drag.moved = true
        entry.dragging = true
        separator.setAttribute("data-resizing", "")
      }
      const total = railWidth() || measured || window.innerWidth || 1440
      const max = maxBoundFor(entry, total)
      const raw = drag.startSize + rawDelta
      entry.collapse = raw < spec.minSize / 2 ? "pending" : "none"
      if (raw > max) {
        entry.current = max + (raw - max) * RUBBER_BAND
      } else if (raw < spec.minSize) {
        entry.current = Math.max(0, spec.minSize - (spec.minSize - raw) * RUBBER_BAND)
      } else {
        entry.current = raw
      }
      publish(entry, total)
    }

    const onPointerUp = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.pointerId) return
      const { moved, startX, startSize } = drag
      const shouldClose = entry.collapse === "pending"
      entry.collapse = "none"
      clearDrag()
      if (!moved) return
      if (shouldClose) {
        // Restore visual width without touching `desired`, so re-opening returns to it.
        entry.current = entry.applied
        paint(entry)
        options.onClose(entry.side)
        return
      }
      const total = railWidth() || measured || window.innerWidth || 1440
      const rawDelta = entry.side === "left" ? event.clientX - startX : startX - event.clientX
      const max = maxBoundFor(entry, total)
      const next = Math.max(spec.minSize, Math.min(max, Math.round(startSize + rawDelta)))
      commitDesired(entry, next)
      if (Math.round(entry.current) !== entry.applied) {
        animateTo(entry, entry.applied, false, total)
      } else {
        publish(entry, total)
      }
    }

    const onPointerCancel = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.pointerId) return
      entry.collapse = "none"
      clearDrag()
      animateTo(entry, entry.applied, false)
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Enter") {
        event.preventDefault()
        if (entry.open) options.onClose(entry.side)
        return
      }
      const total = railWidth() || measured || window.innerWidth || 1440
      const max = maxBoundFor(entry, total)
      if (event.key === "Home") {
        event.preventDefault()
        commitDesired(entry, spec.minSize)
        return
      }
      if (event.key === "End") {
        event.preventDefault()
        commitDesired(entry, max)
        return
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault()
        const step = event.shiftKey ? 50 : 10
        const grow = (event.key === "ArrowRight") === (entry.side === "left")
        const next = Math.max(spec.minSize, Math.min(max, entry.applied + (grow ? step : -step)))
        commitDesired(entry, next)
      }
    }

    const onDoubleClick = (): void => {
      commitDesired(entry, spec.defaultSize)
    }

    withDezziListeners(() => {
      separator.addEventListener("pointerdown", onPointerDown)
      separator.addEventListener("pointermove", onPointerMove)
      separator.addEventListener("pointerup", onPointerUp)
      separator.addEventListener("pointercancel", onPointerCancel)
      separator.addEventListener("keydown", onKeyDown)
      separator.addEventListener("dblclick", onDoubleClick)
    })

    return () => {
      clearDrag()
      stopAnimation(entry)
      separator.removeEventListener("pointerdown", onPointerDown)
      separator.removeEventListener("pointermove", onPointerMove)
      separator.removeEventListener("pointerup", onPointerUp)
      separator.removeEventListener("pointercancel", onPointerCancel)
      separator.removeEventListener("keydown", onKeyDown)
      separator.removeEventListener("dblclick", onDoubleClick)
    }
  }

  const rail = el("div", { class: "de-rail" })

  for (const side of SIDES) build(side)
  rail.append(
    entries.left.panel,
    entries.left.separator,
    fill,
    entries.right.separator,
    entries.right.panel
  )

  for (const side of SIDES) {
    const entry = entries[side]
    teardown.push(attachSeam(entry))
    /*
     * Mount paints but does not report. `onResize` is the shell's own
     * `syncInsets`, and the shell has not finished building itself yet.
     */
    paint(entry)
    updateAria(entry, window.innerWidth || 1440)
    entry.reported = insetOf(entry)
  }

  const onWindowResize = () => {
    const width = railWidth()
    if (width === measured) return
    measured = width
    layout()
  }
  window.addEventListener("resize", onWindowResize)
  teardown.push(() => window.removeEventListener("resize", onWindowResize))

  return {
    rail,
    ready() {
      if (booted) return
      booted = true
      measured = window.innerWidth
      layout(true, measured)
      for (const side of SIDES) updateAria(entries[side], measured)
      // After the frame rather than in it: `railWidth()` (`clientWidth`) forces
      // layout before the first paint; checking it after the first frame accounts
      // for any classic scrollbar without stalling boot.
      let timer = 0
      const frame = requestAnimationFrame(() => {
        timer = window.setTimeout(() => {
          const width = railWidth()
          if (width !== measured) {
            measured = width
            layout(true, width)
          }
          for (const side of SIDES) updateAria(entries[side], width)
        })
      })
      teardown.push(() => {
        cancelAnimationFrame(frame)
        window.clearTimeout(timer)
      })
    },
    setOpen(side, open) {
      const entry = entries[side]
      entry.panel.hidden = !open
      entry.separator.hidden = !open
      if (entry.open === open) return
      entry.open = open
      // Clear any pending drag-collapse whenever open state changes externally.
      entry.collapse = "none"
      if (!booted) {
        // Avoid forcing synchronous `documentElement.clientWidth` layout during
        // `mountShell()` right before `ready()` fits against `window.innerWidth`.
        entry.reported = insetOf(entry)
        return
      }
      // The other panel's ceiling just moved: a closed neighbour is slack.
      layout()
      for (const other of SIDES) publish(entries[other])
    },
    inset: (side) => insetOf(entries[side]),
    destroy() {
      for (const stop of teardown.reverse()) stop()
      rail.remove()
    },
  }
}
