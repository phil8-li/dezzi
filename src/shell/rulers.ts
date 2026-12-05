/**
 * Rulers on the canvas's top and left edges, as in Figma.
 *
 * They sit OUTSIDE the page: the shell takes 20px of room from the top and the
 * left while they show (`syncInsets`), and `app-viewport.ts` lays the app out
 * for that smaller canvas, so a ruler never covers a pixel of the page. That is
 * the difference from an overlay ruler, which hides the first 20px of every
 * header it is meant to measure.
 *
 * The numbers are PAGE coordinates (`toPage`): 0 is the page's own top-left,
 * the position an element has with no editor around it, and they follow the
 * window's scroll. The selection's extent is a band on both rulers, read from
 * the selection painter's own box rather than measured a second time.
 *
 * Each ruler is one `<canvas>` drawn at the device's pixel ratio, at most once
 * a frame. Ticks every 10, 50 and 100px are 4, 8 and 20px long from the inner
 * edge; a number at every 100.
 *
 * On or off is the toolbar's Rulers button and ⇧R (`view.rulers`), kept per
 * app in this browser, and read back before the first frame so a page that
 * had rulers opens with its room already made.
 */

import { registerCommand } from "../core/commands"
import type { EditorContext } from "../core/context"
import { el } from "../core/dom"
import { readPref, writePref } from "../core/prefs"
import { tokens } from "../core/tokens"
import { onSelectionBounds, type SelectionBounds } from "../canvas/selection"
import { appInsets, onInsetsChange } from "./insets"

const t = tokens
const PREF = "designlayer:rulers"
/** The rulers' thickness, which is also the room they take. */
const THICK = t.space.xl
/** Between a number and its tick, a number and the outer edge, and two numbers. */
const GAP = t.space["3xs"]
const FONT = `${t.type.weightBody} ${t.type.micro} ${t.font.ui}`

type Role = "border" | "borderInteractive" | "textDim" | "selectionSurface" | "accent" | "accentText"
const ROLES: Role[] = ["border", "borderInteractive", "textDim", "selectionSurface", "accent", "accentText"]

/** A label's run along its ruler, from `start` to `start + width`. */
interface Label {
  text: string
  start: number
  width: number
  color: string
}

export function installRulers(context: EditorContext): void {
  if (readPref(PREF) === "on") context.setState({ rulers: true })
  registerCommand("view.rulers", () => context.setState({ rulers: !context.getState().rulers }))

  const top = el("canvas", { class: "de-ruler", "aria-hidden": "true" })
  const side = el("canvas", { class: "de-ruler", "aria-hidden": "true" })
  const corner = el("div", { class: "de-ruler-corner", "aria-hidden": "true" })
  /*
   * A canvas cannot read a CSS variable, so each role is resolved through
   * one hidden element's computed color, once, and again when the theme
   * changes.
   */
  const probe = el("i", { hidden: true })
  const root = el("div", { class: "de-rulers", hidden: true }, [top, side, corner, probe])
  context.slots.overlay.append(root)

  let colors: Record<Role, string> | null = null
  const readColors = (): Record<Role, string> => {
    const read = {} as Record<Role, string>
    for (const role of ROLES) {
      probe.style.color = t.color[role]
      read[role] = getComputedStyle(probe).color || t.color[role]
    }
    return read
  }

  let band: SelectionBounds | null = null

  const shown = (): boolean => {
    const { rulers, chromeHidden, canvasView } = context.getState()
    return rulers && !chromeHidden && !canvasView
  }

  const place = (node: HTMLElement, left: number, y: number, width: number, height: number) => {
    node.style.left = `${left}px`
    node.style.top = `${y}px`
    node.style.width = `${width}px`
    node.style.height = `${height}px`
  }

  /**
   * One ruler. `along` is a position on the ruler, `span` the band's ends in
   * the same pixels, and `scroll` the page coordinate at the ruler's start.
   */
  const draw = (canvas: HTMLCanvasElement, axis: "x" | "y", length: number, scroll: number, span: [number, number] | null) => {
    const dpr = window.devicePixelRatio || 1
    const width = axis === "x" ? length : THICK
    const height = axis === "x" ? THICK : length
    const backWidth = Math.round(width * dpr)
    const backHeight = Math.round(height * dpr)
    if (canvas.width !== backWidth) canvas.width = backWidth
    if (canvas.height !== backHeight) canvas.height = backHeight
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    colors ??= readColors()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.font = FONT
    ctx.textBaseline = "top"
    // `across` runs from the outer edge (0) to the page (THICK).
    const rect = (along: number, across: number, size: number, depth: number) =>
      axis === "x" ? ctx.fillRect(along, across, size, depth) : ctx.fillRect(across, along, depth, size)
    const measure = (text: string) => ctx.measureText(text).width

    const labels: Label[] = []
    if (span) {
      const [start, end] = span
      const from = Math.max(0, start)
      const to = Math.min(length, end)
      if (to > from) {
        ctx.fillStyle = colors.selectionSurface
        rect(from, 0, to - from, THICK)
      }
      ctx.fillStyle = colors.accent
      if (start >= 0 && start <= length) rect(Math.round(start), 0, 1, THICK)
      if (end >= 0 && end <= length) rect(Math.round(end) - 1, 0, 1, THICK)
      // Outside the band, the start before its line and the end after its own.
      const first = String(Math.round(start + scroll))
      const last = String(Math.round(end + scroll))
      const firstWidth = measure(first)
      labels.push(
        { text: first, start: start - GAP - firstWidth, width: firstWidth, color: colors.accentText },
        { text: last, start: end + GAP, width: measure(last), color: colors.accentText }
      )
    }

    ctx.fillStyle = colors.borderInteractive
    const plain: Label[] = []
    for (let page = Math.ceil(scroll / 10) * 10; page - scroll <= length; page += 10) {
      const at = Math.round(page - scroll)
      const step = ((page % 100) + 100) % 100
      const size = step === 0 ? THICK : step === 50 ? t.space.sm : t.space["2xs"]
      rect(at, THICK - size, 1, size)
      if (step === 0) {
        const text = String(page)
        plain.push({ text, start: at + GAP, width: measure(text), color: colors.textDim })
      }
    }
    ctx.fillStyle = colors.border
    rect(0, THICK - 1, length, 1)

    // A number whose box falls off the ruler is left out, and a plain number
    // that would touch a band number gives way to it.
    const fits = (label: Label) => label.start >= 0 && label.start + label.width <= length
    const marks = labels.filter(fits)
    const clear = (label: Label) =>
      !marks.some((mark) => label.start < mark.start + mark.width + GAP && mark.start < label.start + label.width + GAP)
    for (const label of [...plain.filter((label) => fits(label) && clear(label)), ...marks]) {
      ctx.fillStyle = label.color
      if (axis === "x") {
        ctx.fillText(label.text, label.start, GAP)
      } else {
        // Read bottom to top, below the tick, as Figma's left ruler does.
        ctx.save()
        ctx.translate(GAP, label.start + label.width)
        ctx.rotate(-Math.PI / 2)
        ctx.fillText(label.text, 0, 0)
        ctx.restore()
      }
    }
  }

  let frame = 0
  const paint = () => {
    frame = 0
    root.hidden = !shown()
    if (root.hidden) return
    const { left, right } = appInsets()
    const width = Math.max(0, window.innerWidth - left - right)
    const height = Math.max(0, window.innerHeight - THICK)
    place(top, left, 0, width, THICK)
    place(side, left - THICK, THICK, THICK, height)
    place(corner, left - THICK, 0, THICK, THICK)
    draw(top, "x", width, window.scrollX, band && [band.left - left, band.right - left])
    draw(side, "y", height, window.scrollY, band && [band.top - THICK, band.bottom - THICK])
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint)
  }

  window.addEventListener("scroll", schedule, { capture: true, passive: true })
  window.addEventListener("resize", schedule, { passive: true })
  onInsetsChange(schedule)
  onSelectionBounds((bounds) => {
    band = bounds
    schedule()
  })
  new MutationObserver(() => {
    colors = null
    schedule()
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-de-theme"] })

  context.subscribe((next, previous) => {
    if (next.rulers !== previous.rulers) writePref(PREF, next.rulers ? "on" : "off")
    if (
      next.rulers === previous.rulers &&
      next.chromeHidden === previous.chromeHidden &&
      next.canvasView === previous.canvasView
    ) {
      return
    }
    // Hidden at once, the same frame as the panels; drawn on the next frame.
    root.hidden = !shown()
    schedule()
  })
  root.hidden = !shown()
  schedule()
}
