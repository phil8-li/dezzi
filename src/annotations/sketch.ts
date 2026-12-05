/**
 * A drawing: the strokes a drag leaves in Notes mode, kept as fractions of the
 * element they were drawn over, and drawn back as a pen line.
 *
 * The pen is Scootch's (https://scootch.dev, `src/pen.js`, MIT, Copyright (c)
 * 2026 Sania Saleh; the licence is in THIRD_PARTY_NOTICES.md), ported to
 * TypeScript with its constants as they are. It is split in two here, where
 * Scootch runs it as one: `penWidths` turns timed samples into points that
 * carry a width, and `penOutline` draws the line round such points. The stroke
 * under the pointer runs both every frame; a saved drawing runs the first once,
 * at Save, and keeps only its answer, so the stored point is `[fx, fy, w]` and
 * no timestamp ever reaches storage. That matters because notes live in the
 * HOST APP's own localStorage (`core/app-scope.ts`): a drawing is simplified
 * until its strokes fit `SKETCH_BYTES`, so a page of drawings can never fill
 * the app's quota and make its own writes throw.
 *
 * The anchor fit (the element under the first point, climbed until its box
 * holds the drawing) is Scootch's `anchorFor` in `src/Notes.jsx`, with the
 * element lookup left to the caller, which knows what the editor may annotate.
 */

import type { AnnotationRect, SketchMark, SketchPoint } from "./types"

export type { SketchPoint }

/** Scootch's pen, as tuned on its own Draw page. */
export const PEN = {
  /** Widest the line gets, in px. */
  size: 4,
  /** How much speed thins it: at 1 a quick flick is a hairline. */
  thinning: 0.65,
  /** How far the line lags behind the pointer, ironing out wobble. */
  streamline: 0.6,
  /** How slowly the width follows changes. */
  swell: 0.4,
  /** Px over which the start grows from a point. */
  taperIn: 10,
  /** Px over which the end narrows to a point. */
  taperOut: 30,
}

type Pen = typeof PEN

/** A raw sample: page x and y, ms since the stroke began, and a pen's pressure (left out for a mouse or finger). */
export type Sample = number[]

/** A point that carries the pen's width there: x, y, width, all in px. */
export type InkPoint = [number, number, number]

/** A drawing holds at most this many strokes; a 21st drag draws nothing. */
export const MAX_STROKES = 20

/** The JSON of one drawing's strokes stays under this many bytes. */
export const SKETCH_BYTES = 8192

const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v))
const r1 = (n: number): number => Math.round(n * 10) / 10
/** Round tips, not straight wedges. */
const easeOut = (t: number): number => 1 - (1 - t) * (1 - t)

/**
 * The points under the pointer, each with the pen's width there. Speed stands
 * in for pressure unless a sample carries a pen's own; the line lags a little
 * behind the pointer to iron out wobble, swells rather than jumps between
 * widths, and tapers in and out.
 */
export function penWidths(samples: readonly Sample[], o: Pen = PEN): InkPoint[] {
  if (!samples.length) return []
  const pen = samples.some((s) => s[3] != null)
  const at = (s: Sample, i: number) => ({ x: s[0], y: s[1], t: s[2] ?? i * 16, p: s[3] ?? 0.5 })
  const first = at(samples[0], 0)
  const pts: Array<{ x: number; y: number; t: number; p: number }> = []
  let x = first.x
  let y = first.y
  samples.forEach((raw, i) => {
    const s = at(raw, i)
    x += (s.x - x) * (1 - o.streamline)
    y += (s.y - y) * (1 - o.streamline)
    const l = pts[pts.length - 1]
    if (!l || Math.hypot(x - l.x, y - l.y) >= 1) pts.push({ x, y, t: s.t, p: s.p })
  })
  // Catch up at the end, so the line finishes where the pointer let go.
  const last = at(samples[samples.length - 1], samples.length - 1)
  const l = pts[pts.length - 1]
  if (Math.hypot(last.x - l.x, last.y - l.y) >= 1) pts.push(last)

  const along = [0]
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
  const total = along[along.length - 1]

  let pressure = 0.5
  let w = 0
  return pts.map((pt, i) => {
    if (pen) pressure = pt.p
    else {
      // Speed in px per ms over the last stretch: slow is like pressing, fast like a light touch.
      const prev = pts[Math.max(0, i - 2)]
      const speed = Math.hypot(pt.x - prev.x, pt.y - prev.y) / Math.max(1, pt.t - prev.t)
      pressure += (1 - clamp(speed / 1.5, 0, 1) - pressure) * 0.35
    }
    const target = o.size * clamp(1 - o.thinning * (1 - pressure), 0.08, 1.6)
    w = i === 0 ? target : w + (target - w) * (1 - o.swell)
    let k = 1
    if (o.taperIn > 0) k *= easeOut(clamp(along[i] / o.taperIn, 0, 1))
    if (o.taperOut > 0) k *= easeOut(clamp((total - along[i]) / o.taperOut, 0, 1))
    return [pt.x, pt.y, w * Math.max(k, 0.02)]
  })
}

/**
 * The filled outline round points that carry widths: each side offset by half
 * the width, curved through midpoints, with round ends. One point is a dot.
 */
export function penOutline(points: readonly InkPoint[]): string {
  if (!points.length) return ""
  if (points.length === 1) {
    const [x, y, w] = points[0]
    const r = Math.max(w / 2, 0.5)
    return `M${r1(x - r)} ${r1(y)}a${r1(r)} ${r1(r)} 0 1 0 ${r1(r * 2)} 0a${r1(r)} ${r1(r)} 0 1 0 ${r1(-r * 2)} 0Z`
  }
  const left: Array<{ x: number; y: number }> = []
  const right: Array<{ x: number; y: number }> = []
  points.forEach(([px, py, pw], i) => {
    const a = points[Math.max(0, i - 1)]
    const b = points[Math.min(points.length - 1, i + 1)]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const nx = -(b[1] - a[1]) / len
    const ny = (b[0] - a[0]) / len
    left.push({ x: px + (nx * pw) / 2, y: py + (ny * pw) / 2 })
    right.push({ x: px - (nx * pw) / 2, y: py - (ny * pw) / 2 })
  })
  const curve = (side: Array<{ x: number; y: number }>): string => {
    let d = ""
    for (let i = 1; i < side.length - 1; i++) {
      const a = side[i]
      const b = side[i + 1]
      d += `Q${r1(a.x)} ${r1(a.y)} ${r1((a.x + b.x) / 2)} ${r1((a.y + b.y) / 2)}`
    }
    const e = side[side.length - 1]
    return `${d}L${r1(e.x)} ${r1(e.y)}`
  }
  const cap = (w: number, to: { x: number; y: number }): string => {
    const r = r1(Math.max(w / 2, 0.1))
    return `A${r} ${r} 0 0 1 ${r1(to.x)} ${r1(to.y)}`
  }
  const back = right.slice().reverse()
  const end = points[points.length - 1][2]
  return `M${r1(left[0].x)} ${r1(left[0].y)}${curve(left)}${cap(end, back[0])}${curve(back)}${cap(points[0][2], left[0])}Z`
}

/** How far the pointer travelled along a stroke, in px. */
export function strokeLength(samples: readonly Sample[]): number {
  let length = 0
  for (let i = 1; i < samples.length; i++) length += Math.hypot(samples[i][0] - samples[i - 1][0], samples[i][1] - samples[i - 1][1])
  return length
}

/** The box round every sample of every stroke, in the samples' own coordinates. */
export function strokesBox(strokes: readonly (readonly number[][])[]): AnnotationRect {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const stroke of strokes) {
    for (const [x, y] of stroke) {
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
    }
  }
  if (!Number.isFinite(left)) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Distance from `p` to the segment `a`–`b`, which may be a point (a loop's ends meet). */
function offSegment(p: InkPoint, a: InkPoint, b: InkPoint): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const span = dx * dx + dy * dy
  const t = span ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / span, 0, 1) : 0
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))
}

/** Ramer–Douglas–Peucker on x and y: drops every point within `tolerance` px of the line its neighbours keep. */
export function simplify(points: readonly InkPoint[], tolerance: number): InkPoint[] {
  if (points.length < 3) return points.slice()
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const spans: Array<[number, number]> = [[0, points.length - 1]]
  while (spans.length) {
    const [a, b] = spans.pop() as [number, number]
    let far = 0
    let index = -1
    for (let i = a + 1; i < b; i++) {
      const off = offSegment(points[i], points[a], points[b])
      if (off > far) {
        far = off
        index = i
      }
    }
    if (index > 0 && far > tolerance) {
      keep[index] = 1
      spans.push([a, index], [index, b])
    }
  }
  return points.filter((_, i) => keep[i] === 1)
}

/** At most `max` points, taken evenly along the stroke; both ends always kept. */
export function thin<T>(points: readonly T[], max: number): T[] {
  if (points.length <= max) return points.slice()
  const out: T[] = []
  for (let i = 0; i < max; i++) out.push(points[Math.round((i * (points.length - 1)) / (max - 1))])
  return out
}

/**
 * Harder and harder simplification, until the drawing fits: each pass is a
 * tolerance in px and a point cap per stroke. The last always fits (20 strokes
 * of 2 points is under 1 KB).
 */
const PASSES: ReadonlyArray<readonly [number, number]> = [
  [0.5, 64],
  [1, 48],
  [2, 32],
  [4, 24],
  [8, 16],
  [16, 8],
  [32, 4],
  [64, 2],
]

/**
 * Stored decimals for a side: three, as the lead set, and a fourth once the
 * side is over 1000px, where a thousandth is more than a pixel and a loop drawn
 * on a tall section would come back as steps.
 */
const placesFor = (side: number): number => (side > 1000 ? 4 : 3)

const roundTo = (value: number, places: number): number => {
  const scale = 10 ** places
  return Math.round(value * scale) / scale
}

/**
 * Raw strokes (page px with time and pressure) as the record keeps them: the
 * pen's width worked out from the timed samples first, then each stroke
 * simplified, then every point as a fraction of `box` (the anchor's page
 * border box) with its width in px. Simplified harder until the JSON fits
 * `SKETCH_BYTES`.
 */
export function packStrokes(strokes: readonly Sample[][], box: AnnotationRect): SketchPoint[][] {
  const inked = strokes.map((stroke) => penWidths(stroke))
  const px = placesFor(box.width)
  const py = placesFor(box.height)
  const fraction = (value: number, start: number, side: number, places: number): number =>
    side > 0 ? roundTo((value - start) / side, places) : 0
  let packed: SketchPoint[][] = []
  for (const [tolerance, max] of PASSES) {
    packed = inked.map((points) =>
      thin(simplify(points, tolerance), max).map(
        ([x, y, w]): SketchPoint => [fraction(x, box.x, box.width, px), fraction(y, box.y, box.height, py), r1(w)]
      )
    )
    if (JSON.stringify(packed).length <= SKETCH_BYTES) break
  }
  return packed
}

/** A stored stroke's outline for an anchor that is `width` × `height` px now, in the anchor's own coordinates. */
export function strokePath(stroke: readonly SketchPoint[], width: number, height: number): string {
  return penOutline(stroke.map(([fx, fy, w]): InkPoint => [fx * width, fy * height, w]))
}

/** Where a drawing's points reach, as fractions of its anchor: `x`, `y` are the top-left. */
export function sketchBounds(strokes: readonly SketchPoint[][]): AnnotationRect {
  return strokesBox(strokes)
}

/** An element's border box in page coordinates. */
export function pageRect(element: Element): AnnotationRect {
  const rect = element.getBoundingClientRect()
  return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height }
}

/**
 * The element a drawing belongs to: `start` (the element under its first
 * point), climbed while its box does not hold `box` (page coordinates) with
 * `slack` px to spare, stopping at `body`. An anchor under 1px wide or tall
 * would turn every fraction into a division by nothing, so `body` takes it.
 */
export function anchorFor(start: Element | null, box: AnnotationRect, slack = 4): Element {
  const body = document.body
  let node: Element = start && body.contains(start) ? start : body
  while (node !== body && node.parentElement) {
    const r = pageRect(node)
    const holds =
      r.x - slack <= box.x &&
      r.y - slack <= box.y &&
      r.x + r.width + slack >= box.x + box.width &&
      r.y + r.height + slack >= box.y + box.height
    if (holds) break
    node = node.parentElement
  }
  const r = pageRect(node)
  return r.width < 1 || r.height < 1 ? body : node
}

/**
 * Stored strokes the painter can map without a check, or not: an array of
 * strokes, each an array of points, each three finite numbers. Read from the
 * host's localStorage, which anything may have written.
 */
export function isStrokes(value: unknown): value is SketchPoint[][] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (stroke) =>
        Array.isArray(stroke) &&
        stroke.length > 0 &&
        stroke.every(
          (point) =>
            Array.isArray(point) &&
            point.length === 3 &&
            point.every((n) => typeof n === "number" && Number.isFinite(n))
        )
    )
  )
}

/** Stored words for a drawing's strokes the brief can print without a check, or not. */
export function isSketch(value: unknown): value is SketchMark[] {
  return (
    Array.isArray(value) &&
    value.every(
      (mark) =>
        Boolean(mark) &&
        typeof mark === "object" &&
        typeof (mark as SketchMark).words === "string" &&
        ((mark as SketchMark).selector === null || typeof (mark as SketchMark).selector === "string")
    )
  )
}
