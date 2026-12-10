/**
 * Rulers on the canvas's top and left edges, as in Figma.
 *
 * They sit OUTSIDE the page: the shell takes 20px of room from the top and the
 * left while they show (`syncInsets`), and `app-viewport.ts` lays the app out
 * for that smaller canvas, so a ruler never covers a pixel of the page. That is
 * the difference from an overlay ruler, which hides the first 20px of every
 * header it is meant to measure.
 *
 * The numbers are PAGE coordinates: 0 is the page's own top-left, the
 * position an element has with no editor around it, and they follow the
 * window's scroll. A guide's pointer is read the same way (`toPage`). The selection's extent is a band on both rulers, read from
 * the selection painter's own box rather than measured a second time.
 *
 * Each ruler is one `<canvas>` drawn at the device's pixel ratio, at most once
 * a frame. Ticks every 10, 50 and 100px are 4, 8 and 20px long from the inner
 * edge; a number at every 100.
 *
 * On or off is the toolbar's Rulers button and ⇧R (`view.rulers`), kept per
 * app in this browser, and read back before the first frame so a page that
 * had rulers opens with its room already made.
 *
 * GUIDES. In Inspect, a drag out of the top ruler makes a horizontal guide and
 * out of the left ruler a vertical one; it snaps to the selection's start,
 * centre or end, whichever is nearest within 5px, and shows the measure badge
 * while it moves. Dropped back on its ruler, or off the canvas, it goes;
 * Escape puts it back. A double-click on the corner clears the page's guides.
 * They are a view, not an edit: kept per page in this browser, never a note,
 * never in the undo history. Outside Inspect they are drawn and let the
 * pointer through, so the press stays with the mode.
 */

import { onAccentChange } from "../core/accent"
import { dropScoped } from "../core/app-scope"
import { registerCommand } from "../core/commands"
import type { EditorContext } from "../core/context"
import { el, listen } from "../core/dom"
import { readJsonPref, writeJsonPref, writePref } from "../core/prefs"
import { editorStandDownChanged, selectionOwnsInput } from "../core/store"
import { tip } from "../core/tooltip"
import { tokens } from "../core/tokens"
import { onAnnotationsChange } from "../annotations/store"
import { routeOf } from "../board/pages"
import { trackPointer } from "../canvas/gesture"
import { onSelectionBounds, type SelectionBounds } from "../canvas/selection"
import { SNAP_THRESHOLD } from "../canvas/snapping"
import { appInsets, onInsetsChange, RULERS_PREF, toPage } from "./insets"

const t = tokens
const PREF = RULERS_PREF
/** The rulers' thickness, which is also the room they take. */
const THICK = t.space.xl
/** Between a number and its tick, a number and the outer edge, and two numbers. */
const GAP = t.space["3xs"]
const FONT = `${t.type.weightBody} ${t.type.micro} ${t.font.ui}`
/** The grab strip a guide's 1px line sits in, 4px in: on a whole pixel, as CSS draws it. */
const STRIP = t.size.separatorHit
const LEAD = STRIP / 2
/** The badge's offset from the pointer, and how far it sits clear of the line. */
const BADGE = t.space.md
const MAX_GUIDES = 100

/** A guide: `axis` "y" is a horizontal line at page y `at`, "x" a vertical one. */
interface Guide {
  axis: "x" | "y"
  at: number
}

function parseGuides(value: unknown): Guide[] | null {
  if (!Array.isArray(value)) return null
  return value
    .filter((entry) => (entry?.axis === "x" || entry?.axis === "y") && Number.isFinite(entry.at))
    .slice(0, MAX_GUIDES)
    .map((entry) => ({ axis: entry.axis, at: Math.round(entry.at) }))
}

type Role = "border" | "borderInteractive" | "textDim" | "selectionSurface" | "accent" | "accentText"
const ROLES: Role[] = ["border", "borderInteractive", "textDim", "selectionSurface", "accent", "accentText"]

/** A label's run along its ruler, from `start` to `start + width`. */
interface Label {
  text: string
  start: number
  width: number
  color: string
}

/** The guides on screen, as window x and y values; set while the rulers are installed. */
let shownGuides = (): { x: number[]; y: number[] } => ({ x: [], y: [] })

/** Where moved and resized elements may snap: each guide's line, nothing while the rulers are not shown. */
export function guideLines(): { x: number[]; y: number[] } {
  return shownGuides()
}

export function installRulers(context: EditorContext): () => void {
  registerCommand("view.rulers", () => context.setState({ rulers: !context.getState().rulers }))

  const top = el("canvas", { class: "de-ruler", "aria-hidden": "true" })
  const side = el("canvas", { class: "de-ruler", "aria-hidden": "true" })
  const corner = el("button", { class: "de-ruler-corner", type: "button", "aria-label": "Clear guides" })
  const badge = el("div", { class: "de-badge de-badge--measure", "aria-hidden": "true", hidden: true })
  /*
   * A canvas cannot read a CSS variable, so each role is resolved through
   * one hidden element's computed color, once, and again when the theme
   * changes.
   */
  const probe = el("i", { hidden: true })
  const root = el("div", { class: "de-rulers de-rulers--bars", hidden: true }, [top, side, corner, badge, probe])
  /*
   * The overlay paints in tree order, and each root is fixed, so its own
   * stacking context. The guides get a root of their own FIRST, under the
   * spacing layer (which has prepended itself by now), the frame and its
   * handles: a guide snaps to the selection's edge, right over that edge's
   * handles, and a press there must resize, not move the guide. The rulers,
   * the corner and the badge stay LAST, so an element scrolled under a ruler
   * draws no frame over it. The guide in hand rides in that last root, which
   * also paints over the note pins and ink (`css/annotations.ts`, `LAYER_Z`).
   */
  const guideRoot = el("div", { class: "de-rulers", hidden: true })
  const roots = [guideRoot, root]
  context.slots.overlay.prepend(guideRoot)
  context.slots.overlay.append(root)
  const setShown = (on: boolean) => roots.forEach((node) => (node.hidden = !on))
  const setLive = () => roots.forEach((node) => node.toggleAttribute("data-live", selectionOwnsInput()))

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

  /* ── guides ─────────────────────────────────────────────────────────── */

  let route = ""
  let guides: Guide[] = []
  const lines: HTMLElement[] = []
  /** The guide in hand, with the route it belongs to and its cancel handle. */
  let held: { guide: Guide; route: string; removing: boolean; cancel: () => void } | null = null
  const key = () => `dezzi:guides:${route}`
  // An emptied list leaves no key: it is the host app's storage, one key per page that ever had a guide.
  const save = () => (guides.length ? writeJsonPref(key(), guides) : dropScoped(key()))
  /** Only when the list empties or fills: a paint runs on every scroll frame. */
  let cornerAny: boolean | null = null
  const cancelDrag = () => {
    const active = held
    if (!active) return
    active.cancel()
  }
  /**
   * Each page keeps its own list. A router's `pushState` fires no event, so
   * the route is read again wherever the guides are read, and at the notes'
   * page poll (`followPage` announces the move); a change cancels any active
   * guide drag before swapping `guides[]` so releasing never saves into the
   * wrong route.
   */
  const follow = () => {
    const now = routeOf(window.location)
    if (now === route) return
    cancelDrag()
    route = now
    guides = readJsonPref(key(), parseGuides) ?? []
    schedule()
  }
  const offAnnotations = onAnnotationsChange(follow)

  shownGuides = () => {
    const lines = { x: [] as number[], y: [] as number[] }
    if (!shown()) return lines
    follow()
    const { left } = appInsets()
    for (const guide of guides) {
      lines[guide.axis].push(guide.axis === "y" ? guide.at - window.scrollY + THICK : guide.at - window.scrollX + left)
    }
    return lines
  }

  const paintCorner = () => {
    const any = guides.length > 0
    if (any === cornerAny) return
    cornerAny = any
    tip(corner, "Clear guides", { second: any ? "Double-click" : "Drag from a ruler to add a guide" })
    corner.setAttribute("aria-disabled", String(!any))
    corner.tabIndex = any ? 0 : -1
  }
  const clear = () => {
    if (!guides.length) return
    guides = []
    save()
    paintGuides()
  }
  corner.addEventListener("dblclick", clear)
  // Enter or Space on the focused corner: a click the keyboard made.
  corner.addEventListener("click", (event) => {
    if (event.detail === 0) clear()
  })

  const paintGuides = () => {
    const { left, right } = appInsets()
    const end = window.innerWidth - right
    while (lines.length < guides.length) {
      const line = el("div", { class: "de-ruler-guide", "aria-hidden": "true" })
      line.addEventListener("pointerdown", (event) => {
        const guide = guides[lines.indexOf(line)]
        if (guide && event.button === 0) grab(event, guide, false)
      })
      guideRoot.append(line)
      lines.push(line)
    }
    while (lines.length > guides.length) lines.pop()?.remove()
    guides.forEach((guide, index) => {
      const line = lines[index]
      const inHand = held?.guide === guide
      // Moved before the drag captures the pointer and after it lets go: a move in between would end it.
      const home = inHand ? root : guideRoot
      if (line.parentNode !== home) home.insertBefore(line, inHand ? badge : null)
      line.setAttribute("data-axis", guide.axis)
      line.toggleAttribute("data-removing", inHand && Boolean(held?.removing))
      if (guide.axis === "y") {
        const y = guide.at - window.scrollY + THICK
        line.hidden = !inHand && (y < THICK || y > window.innerHeight)
        place(line, left, y - LEAD, Math.max(0, end - left), STRIP)
      } else {
        const x = guide.at - window.scrollX + left
        line.hidden = !inHand && (x < left || x > end)
        place(line, x - LEAD, THICK, STRIP, Math.max(0, window.innerHeight - THICK))
      }
    })
    paintCorner()
  }

  /** The nearest of the selection's start, centre and end within reach, else the pointer. */
  const snap = (client: number, axis: "x" | "y"): number => {
    if (!band) return client
    const [start, end] = axis === "y" ? [band.top, band.bottom] : [band.left, band.right]
    let best = client
    let reach = SNAP_THRESHOLD
    for (const edge of [start, (start + end) / 2, end]) {
      const distance = Math.abs(edge - client)
      if (distance <= reach) {
        reach = distance
        best = edge
      }
    }
    return best
  }

  /**
   * One guide in hand, new from a ruler or picked up from the page. Under 3px
   * a press is a click: a new guide goes, a placed one stays where it was.
   */
  const grab = (press: PointerEvent, guide: Guide, fresh: boolean) => {
    if (!selectionOwnsInput()) return
    cancelDrag()
    const dragRoute = route
    const from = guide.at
    let moved = false
    let activeTrack: ReturnType<typeof trackPointer> | null = null
    const settle = (keep: boolean) => {
      held = null
      badge.hidden = true
      if (!keep) guides = guides.filter((entry) => entry !== guide)
      paintGuides()
    }
    const abort = () => {
      activeTrack?.end()
      activeTrack = null
      guide.at = from
      settle(!fresh)
    }
    held = { guide, route: dragRoute, removing: fresh, cancel: abort }
    paintGuides()
    const track = trackPointer(press, lines[guides.indexOf(guide)] ?? null, {
      move(event) {
        if (!moved && !track.crossed(event)) return
        moved = true
        const { left, right } = appInsets()
        const end = window.innerWidth - right
        const client = snap(guide.axis === "y" ? event.clientY : event.clientX, guide.axis)
        guide.at = Math.round(toPage(client, client)[guide.axis])
        const removing =
          (guide.axis === "y" ? event.clientY < THICK : event.clientX < left) ||
          event.clientX > end ||
          event.clientY > window.innerHeight
        held = { guide, route: dragRoute, removing, cancel: abort }
        badge.textContent = removing ? "Remove" : `${guide.axis === "y" ? "Y" : "X"} ${guide.at}`
        badge.hidden = false
        // Above-right of the pointer for a horizontal line, below-right for a vertical one.
        const x = Math.min(Math.max(event.clientX + BADGE, left), end - badge.offsetWidth)
        const y = Math.min(
          Math.max(event.clientY + (guide.axis === "y" ? -BADGE - badge.offsetHeight : BADGE), THICK),
          window.innerHeight - badge.offsetHeight
        )
        badge.style.transform = `translate(${x}px, ${y}px)`
        paintGuides()
      },
      release() {
        const keep = moved ? !held?.removing : !fresh
        // Two guides on one line look like one, and removing one would seem to fail.
        if (keep) guides = guides.filter((entry) => entry === guide || entry.axis !== guide.axis || entry.at !== guide.at)
        settle(keep)
        if (moved && route === dragRoute) save()
      },
      cancel() {
        guide.at = from
        settle(!fresh)
      },
    })
    activeTrack = track
  }

  const fromRuler = (axis: "x" | "y") => (event: PointerEvent) => {
    if (event.button !== 0 || !selectionOwnsInput()) return
    follow()
    if (guides.length >= MAX_GUIDES) return
    const guide: Guide = { axis, at: Math.round(toPage(event.clientX, event.clientY)[axis]) }
    guides = [...guides, guide]
    grab(event, guide, true)
  }
  const onNav = () => {
    follow()
    schedule()
  }
  const stops: Array<() => void> = [
    offAnnotations,
    listen(top, "pointerdown", fromRuler("y") as EventListener),
    listen(side, "pointerdown", fromRuler("x") as EventListener),
    listen(window, "popstate", onNav),
    listen(window, "hashchange", onNav),
  ]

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
    if (!ctx || !colors) return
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
  let fadeUntil = 0
  const paint = () => {
    frame = 0
    setShown(shown())
    if (root.hidden) return
    follow()
    setLive()
    /*
     * The palette crossfades between themes (`reveal`, on `:root`), so the
     * colors are read again every frame until the fade is over; read once at
     * its first frame, the rulers kept the dark theme's ink on the light ground.
     */
    if (!colors || fadeUntil) {
      colors = readColors()
      if (performance.now() < fadeUntil) schedule()
      else fadeUntil = 0
    }
    const { left, right } = appInsets()
    const width = Math.max(0, window.innerWidth - left - right)
    const height = Math.max(0, window.innerHeight - THICK)
    place(top, left, 0, width, THICK)
    place(side, left - THICK, THICK, THICK, height)
    place(corner, left - THICK, 0, THICK, THICK)
    draw(top, "x", width, window.scrollX, band && [band.left - left, band.right - left])
    draw(side, "y", height, window.scrollY, band && [band.top - THICK, band.bottom - THICK])
    paintGuides()
  }
  /*
   * Nothing is drawn while the rulers are off, hidden or under the board, so
   * a scroll then asks for no frame. What a paint needs when they come back
   * is kept by its own writer (the band, the theme's fade, the route), and
   * the store change that shows them schedules the frame.
   */
  const schedule = () => {
    if (!frame && shown()) frame = requestAnimationFrame(paint)
  }

  const themeObserver =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          fadeUntil = performance.now() + Number.parseFloat(t.duration.reveal) + 2 * 16
          colors = null
          schedule()
        })
      : null
  themeObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-de-theme", "data-de-accent"],
  })

  stops.push(
    listen(window, "scroll", schedule, { capture: true, passive: true }),
    listen(window, "resize", schedule, { passive: true }),
    onInsetsChange(schedule),
    onSelectionBounds((bounds) => {
      band = bounds
      schedule()
    }),
    onAccentChange(() => {
      colors = null
      schedule()
    }),
    () => themeObserver?.disconnect(),
    context.subscribe((next, previous) => {
      if (next.rulers !== previous.rulers) writePref(PREF, next.rulers ? "on" : "off")
      if (editorStandDownChanged(next, previous)) {
        if (!selectionOwnsInput()) cancelDrag()
        setLive()
      }
      if (
        next.rulers === previous.rulers &&
        next.chromeHidden === previous.chromeHidden &&
        next.canvasView === previous.canvasView
      ) {
        return
      }
      const visible = shown()
      if (!visible) cancelDrag()
      setShown(visible)
      schedule()
    })
  )
  setShown(shown())
  schedule()

  return () => {
    cancelDrag()
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    for (const stop of stops) stop()
    shownGuides = () => ({ x: [], y: [] })
    guideRoot.remove()
    root.remove()
  }
}
