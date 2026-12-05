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
 *
 * What a drawing marks, in words (`describeStrokes`), is DesignLayer's own.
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

/**
 * Ramer–Douglas–Peucker: drops every point within `tolerance` px of the line
 * its neighbours keep and within `widthTolerance` px of the width between
 * theirs. The width counts because a straight stroke's inner points all lie
 * on its chord: on x and y alone it kept only its two tapered tips, and a
 * saved underline came back as a hairline.
 */
export function simplify(points: readonly InkPoint[], tolerance: number, widthTolerance = Infinity): InkPoint[] {
  if (points.length < 3) return points.slice()
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const along = [0]
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]))
  const spans: Array<[number, number]> = [[0, points.length - 1]]
  while (spans.length) {
    const [a, b] = spans.pop() as [number, number]
    let far = 0
    let index = -1
    for (let i = a + 1; i < b; i++) {
      const t = (along[i] - along[a]) / (along[b] - along[a] || 1)
      const width = Math.abs(points[i][2] - (points[a][2] + (points[b][2] - points[a][2]) * t))
      const off = Math.max(offSegment(points[i], points[a], points[b]) / tolerance, width / widthTolerance)
      if (off > far) {
        far = off
        index = i
      }
    }
    if (index > 0 && far > 1) {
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
      thin(simplify(points, tolerance, 0.6 * tolerance), max).map(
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

/* -------------------------------------------------------------------------
 * What a drawing marks, in words
 *
 * The agent reads text, and Scootch hands it only "N strokes". So at Save each
 * drawing is read once into a few marks ("circles button "Start trial"") that
 * are stored on the note and outlive the page. A wrong word is worse than none:
 * "crosses out" makes an agent delete a button. So the words name shapes, never
 * a request, every test is strict, and anything that fails them all is only
 * "marks {element}". The comment says what to do; the marks say what "this" is.
 * ---------------------------------------------------------------------- */

/** A stored mark: its words, the element they name, and for an arrow or a line the element at its other end. */
export type Mark = SketchMark & { to?: string | null }

/** The elements a note may name under a page point, topmost first. */
export type Under = (x: number, y: number) => Element[]

type Pt = [number, number]

interface Shape {
  pts: Pt[]
  /** Path length up to each point. */
  along: number[]
  length: number
  box: AnnotationRect
  closed: boolean
  straight: boolean
  /** Where an arrow's head is; null for a stroke with none. */
  head: Pt | null
  /** The end the arrow comes from. */
  tail: Pt
}

/** A stroke this short whose ends both sit near one end of a longer one is that stroke's head. */
const HEAD_PATH = 40
const HEAD_REACH = 24
/** A barb is at least this long, so a dot is never a head. */
const BARB_MIN = 8
/** The most a shaft may turn in its last stretch before the tip, in degrees. */
const SHAFT_TURN = 60
/** The most a barb may point away from straight back along its shaft, in degrees. */
const BARB_BACK = 80
/** A turn sharper than this, in degrees, is a stroke going back on itself. */
const TURN_BACK = 120
/** How far either side of a point its turn is measured, so a hand's wobble is not a turn. */
const TURN_SPAN = 12

const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1])

/** The angle between the directions `a`→`b` and `c`→`d`, in degrees; 0 when either has no length. */
function angle(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const u: Pt = [b[0] - a[0], b[1] - a[1]]
  const v: Pt = [d[0] - c[0], d[1] - c[1]]
  const lu = Math.hypot(u[0], u[1])
  const lv = Math.hypot(v[0], v[1])
  if (!lu || !lv) return 0
  return (Math.acos(clamp((u[0] * v[0] + u[1] * v[1]) / (lu * lv), -1, 1)) * 180) / Math.PI
}

/** The area a closed path holds, by the shoelace, whichever way it went round. */
function enclosed(pts: readonly Pt[]): number {
  let twice = 0
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % pts.length]
    twice += x1 * y2 - x2 * y1
  }
  return Math.abs(twice) / 2
}

function shapeOf(stroke: readonly Sample[]): Shape {
  // A hand's jitter on 2px samples makes a straight line's path a tenth longer
  // than its chord; measured on the path with that jitter ironed out.
  const pts = simplify(
    stroke.map((s): InkPoint => [s[0], s[1], 0]),
    1
  ).map(([x, y]): Pt => [x, y])
  const along = [0]
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + dist(pts[i - 1], pts[i]))
  const length = along[along.length - 1]
  const box = strokesBox([pts])
  const side = Math.max(box.width, box.height)
  const ends = pts.length ? dist(pts[0], pts[pts.length - 1]) : 0
  const shape: Shape = { pts, along, length, box, closed: false, straight: length > 0 && ends >= 0.9 * length, head: null, tail: pts[0] ?? [0, 0] }
  // A loop holds area and goes round without turning back. A scribble whose
  // ends happen to meet does turn back, all along, and is not a circle.
  shape.closed =
    side > 0 &&
    ends <= 0.25 * side &&
    length >= 2 * side &&
    enclosed(pts) >= 0.35 * box.width * box.height &&
    pts.every((_, i) => i === 0 || i === pts.length - 1 || turnAt(shape, i) <= TURN_BACK)
  return shape
}

/** The point `s` px along a shape's path. */
function pointAlong(shape: Shape, s: number): Pt {
  const { pts, along } = shape
  if (s <= 0) return pts[0]
  for (let i = 1; i < pts.length; i++) {
    if (along[i] >= s) {
      const span = along[i] - along[i - 1] || 1
      const t = (s - along[i - 1]) / span
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]
    }
  }
  return pts[pts.length - 1]
}

/** How sharply the path turns at point `i`, in degrees: 0 straight on, 180 straight back. */
function turnAt(shape: Shape, i: number): number {
  const p = shape.pts[i]
  const before = pointAlong(shape, shape.along[i] - TURN_SPAN)
  const after = pointAlong(shape, Math.min(shape.length, shape.along[i] + TURN_SPAN))
  const a: Pt = [p[0] - before[0], p[1] - before[1]]
  const b: Pt = [after[0] - p[0], after[1] - p[1]]
  const la = Math.hypot(a[0], a[1])
  const lb = Math.hypot(b[0], b[1])
  if (la < 4 || lb < 4) return 0
  return (Math.acos(clamp((a[0] * b[0] + a[1] * b[1]) / (la * lb), -1, 1)) * 180) / Math.PI
}

/**
 * An arrow drawn in one stroke: it goes back on itself inside its last 40px,
 * where the head is. Two guards keep other shapes out: the first half of the
 * path never turns back (a scribble does all along), and the shaft is at least
 * twice what follows the turn (a V is two equal arms). The head is the point
 * of that last stretch farthest from the start, which is the tip whether the
 * hand drew one barb or came back for a second.
 */
function oneStrokeHead(shape: Shape): Pt | null {
  const { pts, along, length } = shape
  let turned = -1
  for (let i = 1; i < pts.length - 1; i++) {
    if (turnAt(shape, i) <= TURN_BACK) continue
    if (along[i] < length / 2) return null
    if (along[i] >= length - HEAD_PATH && turned < 0) turned = i
  }
  if (turned < 0 || along[turned] < 2 * (length - along[turned])) return null
  let tip = pts[turned]
  for (let i = turned; i < pts.length; i++) if (dist(pts[i], pts[0]) > dist(tip, pts[0])) tip = pts[i]
  return tip
}

/**
 * An arrowhead drawn in one motion, a V: the point where it bends and its two
 * arms' far ends. Each arm is a barb, a short straight dash, and the arms are
 * near equal, since a tick (one short arm, one long) is the V it is not.
 */
function vee(shape: Shape): { bend: Pt; ends: Pt[] } | null {
  const { pts, along, length } = shape
  if (shape.closed || shape.straight || pts.length < 3) return null
  const [a, b] = [pts[0], pts[pts.length - 1]]
  const off = (p: Pt): number => offSegment([p[0], p[1], 0], [a[0], a[1], 0], [b[0], b[1], 0])
  let k = 1
  for (let i = 2; i < pts.length - 1; i++) if (off(pts[i]) > off(pts[k])) k = i
  const arms = [along[k], length - along[k]]
  if (arms.some((arm) => arm < BARB_MIN || arm >= HEAD_PATH) || Math.max(...arms) > 2 * Math.min(...arms)) return null
  if (dist(a, pts[k]) < 0.9 * arms[0] || dist(pts[k], b) < 0.9 * arms[1]) return null
  return { bend: pts[k], ends: [a, b] }
}

/** Where chords `a` and `b` cross, when each crosses the other away from its ends. */
function crossing(a: Shape, b: Shape): Pt | null {
  const [p, q] = [a.pts[0], a.pts[a.pts.length - 1]]
  const [r, s] = [b.pts[0], b.pts[b.pts.length - 1]]
  const d = (q[0] - p[0]) * (s[1] - r[1]) - (q[1] - p[1]) * (s[0] - r[0])
  if (!d) return null
  const t = ((r[0] - p[0]) * (s[1] - r[1]) - (r[1] - p[1]) * (s[0] - r[0])) / d
  const u = ((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / d
  // Barbs meet at the tip, at their ends; an X's strokes cross along them.
  if (t < 0.15 || t > 0.85 || u < 0.15 || u > 0.85) return null
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]
}

const inside = (p: Pt, r: AnnotationRect): boolean => p[0] >= r.x && p[0] <= r.x + r.width && p[1] >= r.y && p[1] <= r.y + r.height

const fits = (r: AnnotationRect, box: AnnotationRect, slack: number): boolean =>
  r.x >= box.x - slack && r.y >= box.y - slack && r.x + r.width <= box.x + box.width + slack && r.y + r.height <= box.y + box.height + slack

/** Text the element shows itself, not its children's. */
const ownsText = (element: Element): boolean =>
  Array.from(element.childNodes).some((child) => child.nodeType === 3 && (child.textContent ?? "").trim() !== "")

/**
 * The lines of text an element shows itself, one box per line in page px, as
 * the browser lays them out. A DOM with no layout (a test's) gives no line
 * boxes, and the element's own box stands in for them.
 */
export function textLines(element: Element): AnnotationRect[] {
  const lines: AnnotationRect[] = []
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType !== 3 || !(child.textContent ?? "").trim()) continue
    const range = document.createRange()
    range.selectNodeContents(child)
    if (typeof range.getClientRects !== "function") return [pageRect(element)]
    for (const r of Array.from(range.getClientRects())) {
      if (r.width > 0 && r.height > 0) lines.push({ x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height })
    }
  }
  return lines
}

/** One of nine places in `r`, for a point. */
function placeIn(p: Pt, r: AnnotationRect): string {
  const third = (v: number, start: number, side: number): number => (side > 0 ? clamp(Math.floor(((v - start) / side) * 3), 0, 2) : 1)
  const row = ["top", "", "bottom"][third(p[1], r.y, r.height)]
  const column = ["left", "", "right"][third(p[0], r.x, r.width)]
  return [row, column].filter(Boolean).join(" ") || "center"
}

const depthOf = (element: Element): number => {
  let n = 0
  for (let at: Element | null = element; at; at = at.parentElement) n += 1
  return n
}

/**
 * What a drawing marks, as a few short sentences with the elements they name.
 * `strokes` are in page px; `under` finds what a note may name at a page point,
 * and `anchor` is what the drawing is on, which names a mark over nothing.
 * Run once, at Save.
 */
export function describeStrokes(
  strokes: readonly Sample[][],
  anchor: Element,
  under: Under,
  name: (element: Element) => string,
  locate: (element: Element) => string
): Mark[] {
  const body = document.body
  const named = (element: Element | null): string => (!element || element === body ? "the page" : name(element))
  const located = (element: Element | null): string | null => (!element || element === body ? null : locate(element))
  const top = (p: Pt): Element | null => under(p[0], p[1])[0] ?? null
  const shapes = strokes.filter((stroke) => stroke.length).map(shapeOf)

  // Heads first, so a barb is never read as a mark of its own.
  const heads = new Set<number>()
  shapes.forEach((barb, i) => {
    // A barb is a short straight dash: a question mark's dot or a hook's
    // curl is not one, and read as one it made "?" an arrow.
    const v = vee(barb)
    if (!v && (barb.length >= HEAD_PATH || barb.length < BARB_MIN || !barb.straight)) return
    const [a, b] = [barb.pts[0], barb.pts[barb.pts.length - 1]]
    let shaft: Shape | null = null
    let end = 0
    let off = Infinity
    // The shaft is a stroke of its own length, so two short barbs never make a head of each other.
    for (const other of shapes) {
      if (other === barb || other.closed || other.length < HEAD_PATH || other.length <= barb.length) continue
      for (const k of [0, 1]) {
        const tip = k ? other.pts[other.pts.length - 1] : other.pts[0]
        // The shaft runs straight into its tip, and the barb starts at the
        // tip and runs back along the shaft: an L's foot or a J's hook does not.
        const before = k ? pointAlong(other, other.length - HEAD_REACH) : pointAlong(other, HEAD_REACH)
        const farther = k ? pointAlong(other, other.length - 2 * HEAD_REACH) : pointAlong(other, 2 * HEAD_REACH)
        if (angle(farther, before, before, tip) > SHAFT_TURN) continue
        if (v) {
          // The bend is at the tip and the V opens back along the shaft. Its
          // axis, halfway between the arms, is what is tested: a hand's V sits
          // askew, and on the real-browser run one arm lay square to the shaft
          // while the other ran near back along it.
          const axis = v.ends.reduce<Pt>((sum, end) => {
            const d = dist(v.bend, end)
            return [sum[0] + (end[0] - v.bend[0]) / d, sum[1] + (end[1] - v.bend[1]) / d]
          }, v.bend)
          const near = dist(v.bend, tip)
          if (near <= HEAD_REACH && angle(tip, before, v.bend, axis) <= BARB_BACK && near < off) {
            shaft = other
            end = k
            off = near
          }
          continue
        }
        const [inner, outer] = dist(a, tip) <= dist(b, tip) ? [a, b] : [b, a]
        if (angle(tip, before, inner, outer) > BARB_BACK) continue
        const near = dist(a, tip) + dist(b, tip)
        if (dist(inner, tip) <= HEAD_REACH && dist(outer, tip) <= Math.max(HEAD_REACH, 1.2 * barb.length) && near < off) {
          shaft = other
          end = k
          off = near
        }
      }
    }
    if (!shaft) return
    heads.add(i)
    const last = shaft.pts[shaft.pts.length - 1]
    shaft.head = end ? last : shaft.pts[0]
    shaft.tail = end ? shaft.pts[0] : last
  })
  for (const shape of shapes) {
    if (shape.closed || shape.head) continue
    shape.head = oneStrokeHead(shape)
  }

  const marks: Mark[] = []
  const used = new Set(heads)
  const add = (mark: Mark): void => {
    if (!marks.some((other) => other.words === mark.words)) marks.push(mark)
  }

  const circle = (shape: Shape): Mark => {
    const { box } = shape
    const centre: Pt = [box.x + box.width / 2, box.y + box.height / 2]
    const size = `${Math.round(box.width)}×${Math.round(box.height)} px`
    let at = top(centre)
    if (!at) {
      const r = pageRect(anchor)
      return { words: `circles an empty area, ${size}, at the ${placeIn(centre, r)} of ${named(anchor)}`, selector: located(anchor) }
    }
    if (fits(pageRect(at), box, 8)) {
      while (at.parentElement && at.parentElement !== body && fits(pageRect(at.parentElement), box, 8)) at = at.parentElement
      return { words: `circles ${named(at)}`, selector: located(at) }
    }
    while (at !== body && at.parentElement && !fits(box, pageRect(at), 8)) at = at.parentElement
    const r = pageRect(at)
    if (at !== body && box.width * box.height >= 0.6 * r.width * r.height) return { words: `circles ${named(at)}`, selector: located(at) }
    // Nothing of its own inside the loop: the element's background, a gap.
    const ground = at
    const empty =
      (at === body || !ownsText(at)) &&
      [0.25, 0.5, 0.75].every((fx) =>
        [0.25, 0.5, 0.75].every((fy) => {
          const hit = top([box.x + box.width * fx, box.y + box.height * fy])
          return !hit || hit === ground || hit.contains(ground)
        })
      )
    if (empty) return { words: `circles an empty area, ${size}, at the ${placeIn(centre, r)} of ${named(at)}`, selector: located(at) }
    return { words: `circles part of ${named(at)} (${size}, at its ${placeIn(centre, r)})`, selector: located(at) }
  }

  /** The element two crossing strokes cross out: the largest one each spans half of, round the crossing. */
  const crossedOut = (a: Shape, b: Shape, x: Pt): Element | null => {
    const spans = (element: Element): boolean => {
      const r = pageRect(element)
      return (
        inside(x, r) &&
        [a, b].every((s) => s.box.width >= 0.5 * r.width && s.box.height >= 0.5 * r.height)
      )
    }
    let at = top(x)
    if (!at || !spans(at)) return null
    while (at.parentElement && at.parentElement !== body && spans(at.parentElement)) at = at.parentElement
    return at
  }

  const underlined = (shape: Shape): Element | null => {
    const { box } = shape
    const [p, q] = [shape.pts[0], shape.pts[shape.pts.length - 1]]
    if (Math.abs(q[1] - p[1]) > 0.2 * Math.abs(q[0] - p[0])) return null
    const y = box.y + box.height / 2
    const seen = new Set<Element>()
    // Probed along the stroke, which can run well past a short heading's words.
    const probes = [0.25, 0.5, 0.75].flatMap((f) => [...under(box.x + box.width * f, y), ...under(box.x + box.width * f, y - 4)])
    for (const element of probes) {
      if (seen.has(element)) continue
      seen.add(element)
      // Tested against the lines of the element's own text, not its box: a
      // box's bottom third can hold an image, a field or a paragraph's last
      // line struck through, and a heading's words can fill a third of a
      // full-width block.
      const style = getComputedStyle(element)
      for (const text of textLines(element)) {
        // The line box, leading included, as a heading's own box is.
        const leading = Math.max(0, (Number.parseFloat(style.lineHeight) || 0) - text.height) / 2
        const r = { y: text.y - leading, height: text.height + 2 * leading }
        // The line's level is in the band, and all of it is within a hand's
        // wobble (2px) of the band: a long sloped stroke passing through it is
        // not under anything.
        const [low, high] = [r.y + (2 * r.height) / 3, r.y + r.height + 4]
        const inBand = y >= low && y <= high && box.y >= low - 2 && box.y + box.height <= high + 2
        const span = Math.min(box.x + box.width, text.x + text.width) - Math.max(box.x, text.x)
        if (inBand && span >= 0.5 * text.width) return element
      }
    }
    return null
  }

  /** The deepest element under at least half of the stroke's points. */
  const holder = (stroke: readonly Sample[]): Element => {
    const points = thin(stroke, 32)
    const count = new Map<Element, number>()
    for (const [x, y] of points) for (const element of under(x, y)) count.set(element, (count.get(element) ?? 0) + 1)
    let best: Element | null = null
    for (const [element, n] of count) {
      if (n * 2 < points.length) continue
      if (!best || depthOf(element) > depthOf(best)) best = element
    }
    return best ?? anchor
  }

  const kept = strokes.filter((stroke) => stroke.length)
  shapes.forEach((shape, i) => {
    if (used.has(i)) return
    used.add(i)
    if (shape.closed) return add(circle(shape))
    if (shape.straight && !shape.head) {
      for (let j = i + 1; j < shapes.length; j++) {
        const other = shapes[j]
        if (used.has(j) || !other.straight || other.closed || other.head) continue
        const x = crossing(shape, other)
        const element = x && crossedOut(shape, other, x)
        if (element) {
          used.add(j)
          return add({ words: `crosses out ${named(element)}`, selector: located(element) })
        }
      }
      const line = underlined(shape)
      if (line) return add({ words: `underlines ${named(line)}`, selector: located(line) })
    }
    if (shape.head) {
      const to = top(shape.head)
      const from = top(shape.tail)
      if (to && (!from || from === to)) return add({ words: `points at ${named(to)}`, selector: located(to) })
      if (to && from) return add({ words: `draws an arrow from ${named(from)} to ${named(to)}`, selector: located(from), to: located(to) })
    } else if (dist(shape.pts[0], shape.pts[shape.pts.length - 1]) >= 0.8 * shape.length) {
      // Only a stroke that goes somewhere is a line from one thing to another:
      // a tick, a hook or a curl is not.
      const from = top(shape.pts[0])
      const to = top(shape.pts[shape.pts.length - 1])
      if (from && to && from !== to) return add({ words: `draws a line from ${named(from)} to ${named(to)}`, selector: located(from), to: located(to) })
    }
    const at = holder(kept[i])
    add({ words: `marks ${named(at)}`, selector: located(at) })
  })
  return marks
}

/** A drawing's marks as one line for a tooltip: "Circles button "Save"; points at heading "Pro"". Empty when it has none. */
export function marksLine(sketch: readonly SketchMark[] | undefined): string {
  const line = (sketch ?? []).map((mark) => mark.words).join("; ")
  return line ? line[0].toUpperCase() + line.slice(1) : ""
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
export function isSketch(value: unknown): value is Mark[] {
  const selector = (v: unknown): boolean => v === null || typeof v === "string"
  return (
    Array.isArray(value) &&
    value.every(
      (mark) =>
        Boolean(mark) &&
        typeof mark === "object" &&
        typeof (mark as Mark).words === "string" &&
        selector((mark as Mark).selector) &&
        ((mark as Mark).to === undefined || selector((mark as Mark).to))
    )
  )
}
