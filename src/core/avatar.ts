/**
 * The avatar: Dezzi's pointer, alive.
 *
 * One small furry creature in the accent color. It has two forms, one per job:
 * `point` (the pointer: it selects, and it is the logo) and `talk` (a speech
 * bubble: it takes a note). Two eyes carry every feeling; there is no mouth and
 * no limb. DESIGN.md (Avatar) has the rules for where it may appear and how it
 * moves; this module is the one place it is drawn.
 *
 * ONE GENERATOR FOR EVERY SIZE. A form is a distance field. The coat is grown
 * from it by the same routine at every size, and only the density changes: the
 * app icon gets thousands of fine strands, a 28px avatar gets a few dozen bold
 * ones. So the 16px cursor and the 1024px icon are the same animal, and a new
 * form needs a field and two eye positions, not a set of drawings.
 *
 * NO DOM AT IMPORT. `build.mjs` also ships this file as `dist/avatar.mjs`, and
 * the start screen, the Mac desk and the icon generator run it in Node. The
 * functions return strings; `mountAvatar` is the only one that touches a
 * document, and it takes the document from the node it is given.
 *
 * COLOR. No drawing holds a hue. A live avatar paints with classes that read
 * the tone properties (`--de-av-k400` …) an ancestor sets from `accentRamp`, so
 * it follows the accent color. A file that cannot read a property (the app
 * icon, a cursor image) is drawn with `tones`, the same ramp as literals.
 */

import { accentRamp, type AvatarRamp, type AvatarTone } from "./accent-colors"

export type AvatarForm = "point" | "talk"
type AvatarEmotion = "idle" | "look" | "press" | "think" | "happy" | "oops" | "sleep" | "greet"
export type AvatarLevel = "hero" | "standard" | "small"

export const AVATAR_FORMS: readonly AvatarForm[] = ["point", "talk"]
export const AVATAR_EMOTIONS: readonly AvatarEmotion[] = ["idle", "look", "press", "think", "happy", "oops", "sleep", "greet"]

// ───────────────────────────────────────────────────────── vectors ────────

interface Vec {
  x: number
  y: number
}
const V = (x: number, y: number): Vec => ({ x, y })
const add = (a: Vec, b: Vec) => V(a.x + b.x, a.y + b.y)
const sub = (a: Vec, b: Vec) => V(a.x - b.x, a.y - b.y)
const mul = (a: Vec, k: number) => V(a.x * k, a.y * k)
const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y
const len = (a: Vec) => Math.hypot(a.x, a.y)
const norm = (a: Vec) => {
  const l = len(a) || 1
  return V(a.x / l, a.y / l)
}
const perp = (a: Vec) => V(-a.y, a.x)
const rot = (a: Vec, t: number) => V(a.x * Math.cos(t) - a.y * Math.sin(t), a.x * Math.sin(t) + a.y * Math.cos(t))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
/** One decimal: enough for a 1024 grid, and it keeps a coat's markup small. */
const n1 = (v: number) => (Math.round(v * 10) / 10).toString()

// ───────────────────────────────────────────────── distance fields ────────

type Field = (p: Vec) => number

const sdCircle = (p: Vec, c: Vec, r: number) => Math.hypot(p.x - c.x, p.y - c.y) - r
// Good enough for shaping: a circle's distance in the ellipse's own scale.
const sdEllipse = (p: Vec, c: Vec, rx: number, ry: number) => (Math.hypot((p.x - c.x) / rx, (p.y - c.y) / ry) - 1) * Math.min(rx, ry)
const sdCone = (p: Vec, a: Vec, b: Vec, ra: number, rb: number) => {
  const pa = sub(p, a)
  const ba = sub(b, a)
  const h = clamp(dot(pa, ba) / dot(ba, ba), 0, 1)
  return len(sub(pa, mul(ba, h))) - lerp(ra, rb, h)
}
const sdTriangle = (p: Vec, p0: Vec, p1: Vec, p2: Vec) => {
  const e0 = sub(p1, p0)
  const e1 = sub(p2, p1)
  const e2 = sub(p0, p2)
  const v0 = sub(p, p0)
  const v1 = sub(p, p1)
  const v2 = sub(p, p2)
  const q = (v: Vec, e: Vec) => sub(v, mul(e, clamp(dot(v, e) / dot(e, e), 0, 1)))
  const q0 = q(v0, e0)
  const q1 = q(v1, e1)
  const q2 = q(v2, e2)
  const s = Math.sign(e0.x * e2.y - e0.y * e2.x)
  const inside = Math.min(s * (v0.x * e0.y - v0.y * e0.x), s * (v1.x * e1.y - v1.y * e1.x), s * (v2.x * e2.y - v2.y * e2.x))
  return -Math.sqrt(Math.min(dot(q0, q0), dot(q1, q1), dot(q2, q2))) * Math.sign(inside)
}
const smin = (a: number, b: number, k: number) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.min(a, b) - h * h * k * 0.25
}
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k)
const grad = (f: Field, p: Vec, e = 1.5) => norm(V(f(V(p.x + e, p.y)) - f(V(p.x - e, p.y)), f(V(p.x, p.y + e)) - f(V(p.x, p.y - e))))

/** Seeded, so a coat is the same every time it is grown. */
function mulberry32(a: number) {
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** The `level` contour of a field as closed loops of points (marching squares). */
function contourLoops(f: Field, box: Box, cell: number, level: number): Vec[][] {
  const nx = Math.ceil((box.x1 - box.x0) / cell)
  const ny = Math.ceil((box.y1 - box.y0) / cell)
  const val: number[][] = []
  for (let j = 0; j <= ny; j++) {
    const row: number[] = []
    for (let i = 0; i <= nx; i++) row.push(f(V(box.x0 + i * cell, box.y0 + j * cell)) - level)
    val.push(row)
  }
  const segs: [Vec, Vec][] = []
  const at = (i: number, j: number) => V(box.x0 + i * cell, box.y0 + j * cell)
  const cut = (a: Vec, b: Vec, va: number, vb: number) => {
    const t = va / (va - vb)
    return V(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
  }
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const v = [val[j][i], val[j][i + 1], val[j + 1][i + 1], val[j + 1][i]]
      const p = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]
      const pts: Vec[] = []
      for (let e = 0; e < 4; e++) {
        const b = (e + 1) % 4
        if (v[e] < 0 !== v[b] < 0) pts.push(cut(p[e], p[b], v[e], v[b]))
      }
      if (pts.length === 2) segs.push([pts[0], pts[1]])
      else if (pts.length === 4) {
        segs.push([pts[0], pts[1]])
        segs.push([pts[2], pts[3]])
      }
    }
  // Stitch the segments into loops.
  const key = (p: Vec) => Math.round(p.x * 8) + "," + Math.round(p.y * 8)
  const ends = new Map<string, number[]>()
  segs.forEach((s, i) => {
    for (const p of s) {
      const k = key(p)
      if (!ends.has(k)) ends.set(k, [])
      ends.get(k)!.push(i)
    }
  })
  const used = new Array<boolean>(segs.length).fill(false)
  const loops: Vec[][] = []
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue
    used[i] = true
    const loop = [segs[i][0], segs[i][1]]
    for (;;) {
      const k = key(loop[loop.length - 1])
      const next = (ends.get(k) || []).find((n) => !used[n])
      if (next === undefined) break
      used[next] = true
      const s = segs[next]
      loop.push(key(s[0]) === k ? s[1] : s[0])
    }
    if (loop.length >= 4) loops.push(loop.slice(0, -1))
  }
  return loops
}

/** Loops as one smooth path: a closed quadratic chain through the midpoints. */
function smoothPath(loops: Vec[][], digit: (v: number) => string = n1): string {
  let d = ""
  for (const m of loops) {
    const mid = (a: Vec, b: Vec) => V((a.x + b.x) / 2, (a.y + b.y) / 2)
    const s0 = mid(m[m.length - 1], m[0])
    d += `M${digit(s0.x)} ${digit(s0.y)}`
    for (let q = 0; q < m.length; q++) {
      const e = mid(m[q], m[(q + 1) % m.length])
      d += `Q${digit(m[q].x)} ${digit(m[q].y)} ${digit(e.x)} ${digit(e.y)}`
    }
    d += "Z"
  }
  return d
}

// ──────────────────────────────────────────────────────── the coat ────────

interface Strand {
  p: Vec
  dir: Vec
  L: number
  W: number
  curl: number
}

/** One tapered strand: root width `W`, a point at the tip, a slight curl. */
function strandPath(s: Strand): string {
  const tip = V(s.p.x + s.dir.x * s.L, s.p.y + s.dir.y * s.L + s.L * 0.1)
  const side = perp(s.dir)
  const c = V(s.p.x + s.dir.x * s.L * 0.55 + side.x * s.curl * s.L * 0.4, s.p.y + s.dir.y * s.L * 0.55 + side.y * s.curl * s.L * 0.4)
  const hw = s.W / 2
  const r = Math.round
  // Relative commands and whole units keep thousands of strands small.
  const ax = r(s.p.x + side.x * hw)
  const ay = r(s.p.y + side.y * hw)
  const tx = r(tip.x)
  const ty = r(tip.y)
  const bx = r(s.p.x - side.x * hw)
  const by = r(s.p.y - side.y * hw)
  const c1x = r(c.x + side.x * hw * 0.5)
  const c1y = r(c.y + side.y * hw * 0.5)
  const c2x = r(c.x - side.x * hw * 0.5)
  const c2y = r(c.y - side.y * hw * 0.5)
  return `M${ax} ${ay}q${c1x - ax} ${c1y - ay} ${tx - ax} ${ty - ay}q${c2x - tx} ${c2y - ty} ${bx - tx} ${by - ty}z`
}

interface CoatOptions {
  sdf: Field
  box: Box
  seed: number
  spacing: number
  len: number
  width: number
  reach: number
  origin: Vec
  bands: number
  tips: number
  fly: number
  inner: number
  tones: AvatarTone[]
  lenScale: (p: Vec) => number
  skip: (p: Vec) => boolean
  shade: (p: Vec) => number
}

/**
 * Fur: tapered strands rooted inside a distance field. Each strand leaves the
 * surface along a blend of "away from the origin" and "out of the nearest
 * edge", droops a little, and takes its tone from a light above and to the left
 * plus a rim of lighter tips at the silhouette. Strands are grouped by draw
 * order and tone, so a few hundred paths carry thousands of them.
 *
 * The order of the random draws is part of the drawing: the app icon was
 * approved from seed 11, and a draw added or moved changes every strand.
 */
function coat(o: CoatOptions): { tone: AvatarTone; d: string }[] {
  const rnd = mulberry32(o.seed)
  // A stream of its own: thinning must not move the draws the icon was approved from.
  const thin = mulberry32(o.seed + 101)
  const sp = o.spacing
  const light = (() => {
    const k = Math.hypot(-0.5, -0.78, 0.4)
    return { x: -0.5 / k, y: -0.78 / k, z: 0.4 / k }
  })()
  const tones = o.tones
  const strands: (Strand & { v: number; far: number })[] = []
  for (let y = o.box.y0, row = 0; y <= o.box.y1; y += sp * 0.866, row++)
    for (let x = o.box.x0 + (row % 2) * sp * 0.5; x <= o.box.x1; x += sp) {
      const p = V(x + (rnd() - 0.5) * sp * 0.95, y + (rnd() - 0.5) * sp * 0.95)
      const d = o.sdf(p)
      if (d > -3) continue
      if (o.skip(p)) continue
      const g = grad(o.sdf, p)
      const edge = smoothstep(-o.reach, -3, d) // 0 deep inside, 1 at the silhouette
      let dir = norm(sub(p, o.origin))
      const eb = 0.6 * edge
      dir = norm(add(mul(dir, 1 - eb), mul(g, eb)))
      dir = norm(add(dir, V(0, 0.1)))
      dir = rot(dir, (rnd() - 0.5) * 0.85)
      const ls = o.lenScale(p)
      const L = o.len * (0.42 + 0.58 * edge) * (0.68 + 0.64 * rnd()) * ls
      const W = o.width * (0.75 + 0.5 * rnd()) * Math.pow(ls, 0.7)
      // Shade: a soft dome. The normal leans out as the root nears the edge.
      const tilt = Math.pow(edge, 0.85)
      const nx = g.x * tilt
      const ny = g.y * tilt
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny))
      let v = 0.2 + 0.72 * Math.max(0, nx * light.x + ny * light.y + nz * light.z)
      v += 0.24 * smoothstep(0.72, 1, edge) * (0.55 + 0.45 * Math.max(0, -(g.x * 0.5 + g.y * 0.86)) + 0.25)
      v *= o.shade(p)
      v += (rnd() - 0.5) * 0.13
      const curl = (rnd() - 0.5) * 0.55 + 0.12
      const far = len(sub(p, o.origin))
      if (o.inner < 1 && edge < 0.3 && thin() > o.inner) continue
      strands.push({ p, dir, L, W, v, curl, far })
      if (edge > 0.8 && rnd() < o.fly) strands.push({ p, dir: rot(dir, (rnd() - 0.5) * 0.5), L: L * (1.25 + 0.5 * rnd()), W: W * 0.36, v: v + 0.2, curl: curl * 1.6, far: far - 1 })
      if (rnd() < o.tips) strands.push({ p: add(p, mul(dir, L * 0.22)), dir: rot(dir, (rnd() - 0.5) * 0.25), L: L * 0.82, W: W * 0.45, v: v + 0.13 + 0.1 * rnd(), curl, far: far - 0.5 })
    }
  // Outer roots first: an inner strand's tip lies over its neighbor's root.
  let maxFar = 0
  for (const s of strands) maxFar = Math.max(maxFar, s.far)
  const groups = new Map<number, { band: number; index: number; d: string }>()
  for (const s of strands) {
    const band = o.bands - 1 - Math.min(o.bands - 1, Math.floor((s.far / (maxFar + 1e-6)) * o.bands))
    const index = clamp(Math.round(s.v * (tones.length - 1)), 0, tones.length - 1)
    const k = band * 100 + index
    if (!groups.has(k)) groups.set(k, { band, index, d: "" })
    groups.get(k)!.d += strandPath(s)
  }
  return [...groups.values()].sort((a, b) => a.band - b.band || a.index - b.index).map((g) => ({ tone: tones[g.index], d: g.d }))
}

// ─────────────────────────────────────────────────────── the forms ────────

/** A form in its own upright frame. The left eye mirrors `eye`. */
interface FormSpec {
  /** Degrees. The body leans by this much, and the eye line with it. */
  angle: number
  scale: number
  /**
   * Where the middle of the body's bounding box sits in the 1024 frame the
   * form is drawn in. The coat's roots are tied to this frame, so the app icon
   * and every view move the finished drawing instead (see `middle`).
   */
  place: Vec
  body: Field
  eye: Vec
  /** How far the eyes move along the body's axis as they grow at a small size, per unit of scale. */
  eyeDrift: number
  /** Where the pupils rest, -1..1 on each axis: toward what the form points at. */
  rest: Vec
  /** The coat flows away from here. */
  origin: Vec
  /** Fur is shorter near here, so a point stays a point. */
  tip: Vec
  /** Fur is darker near here: a fold. */
  crease: Vec | null
  /** The hot spot of the cursor: what the form points with. */
  hot: Vec
  /**
   * The optical middle: the point of the body that a box, a tile or a button
   * puts on its own middle. Without one it is the middle of the body's
   * bounding box, which is right for a shape as full as its box.
   */
  middle?: Vec
  seed: number
  /**
   * The part of the tile the coat is grown over. Roots sit on a grid that
   * starts at its corner, so moving the corner moves every strand: the
   * pointer keeps the box the app icon was approved from.
   */
  box: Box
}

// The eye, in a form's frame. Both forms wear the same pair.
const EYE_RX = 45
const EYE_RY = 58
const PUPIL = 31
/** How far a pupil may travel from the middle of its eye at look = 1. */
const LOOK_X = 12
const LOOK_Y = 22
/** The pupils turn in a little toward each other, which is most of the charm. */
const CONVERGE = 4
/** How far the pupils of `think` circle around its look: from up there, as far as they go and stay in the eye. */
const THINK_TURN = V(6, 9)

const POINT: FormSpec = (() => {
  const tip = V(0, -262)
  const foot = V(180, 170)
  const L = V(-foot.x, foot.y)
  return {
    angle: -32, // the tip leans up and to the left, as a pointer does
    scale: 1.07,
    place: V(522, 500),
    // Two tapered edges from the tip to the feet, the wedge between them
    // filled, and a round bite out of the back: the pointer's notch.
    body: (q) => {
      let d = sdCone(q, tip, L, 18, 88)
      d = Math.min(d, sdCone(q, tip, foot, 18, 88))
      d = smin(d, sdTriangle(q, tip, L, foot), 24)
      d = smin(d, sdCone(q, L, foot, 88, 88), 24)
      return smax(d, -sdCircle(q, V(0, 322), 150), 44)
    },
    eye: V(62, 44),
    eyeDrift: 42,
    rest: V(-0.33, -0.59),
    origin: V(0, 96),
    tip,
    crease: V(0, 200),
    hot: V(0, -292),
    // A wedge is not as full as its box: the box's middle lies right of the
    // body's mass and a little below it, so a pointer centered by its box
    // looks pushed up and to the left (Phil, 2026-12-06). The middle is where
    // the full-size drawing's eye line crosses the axis: the face sits on the
    // middle of its box. That point lies between the two measures of a
    // shape's optical center, its center of mass and the middle of the
    // smallest circle around it, within 1% of the body's height of each
    // (`test/avatar-cases.mjs` measures both).
    middle: V(0, 44),
    seed: 11,
    box: { x0: 120, y0: 100, x1: 920, y1: 920 },
  }
})()

const TALK: FormSpec = (() => {
  const tip = V(-262, 318)
  return {
    angle: 0, // level: it faces you and listens
    scale: 1,
    place: V(512, 500),
    // A bubble: a round body a little wider than tall, and one short chubby
    // tail toward the bottom left that ends on the hot spot.
    body: (q) => smin(sdCone(q, V(-40, -30), V(40, -30), 224, 224), sdCone(q, V(-138, 132), tip, 86, 15), 52),
    eye: V(64, -42),
    eyeDrift: 14,
    rest: V(-0.5, 0.5),
    origin: V(0, 0),
    tip,
    crease: null,
    hot: V(-275, 335),
    seed: 23,
    box: { x0: 80, y0: 60, x1: 960, y1: 960 },
  }
})()

const FORMS: Record<AvatarForm, FormSpec> = { point: POINT, talk: TALK }

/** A form placed on the 1024 tile: its field, its frame, and where things are. */
interface Placed {
  spec: FormSpec
  rad: number
  center: Vec
  sdf: Field
  toCanvas: (q: Vec) => Vec
  toLocal: (p: Vec) => Vec
  /** The body's bounding box on the tile, without fur. */
  bounds: Box
  /** The optical middle on the tile (`FormSpec.middle`). */
  middle: Vec
}

const placedCache = new Map<AvatarForm, Placed>()

function placed(form: AvatarForm): Placed {
  const hit = placedCache.get(form)
  if (hit) return hit
  const spec = FORMS[form]
  const rad = (spec.angle * Math.PI) / 180
  let center = V(512, 512)
  const toLocal = (p: Vec) => mul(rot(sub(p, center), -rad), 1 / spec.scale)
  const toCanvas = (q: Vec) => add(rot(mul(q, spec.scale), rad), center)
  const sdf: Field = (p) => spec.body(toLocal(p)) * spec.scale
  const measure = (): Box => {
    const b = { x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 }
    for (let y = 0; y <= 1024; y += 8)
      for (let x = 0; x <= 1024; x += 8)
        if (sdf(V(x, y)) < 0) {
          b.x0 = Math.min(b.x0, x)
          b.x1 = Math.max(b.x1, x)
          b.y0 = Math.min(b.y0, y)
          b.y1 = Math.max(b.y1, y)
        }
    return b
  }
  // Centre the leaning shape's bounding box on its place.
  const first = measure()
  center = V(512 + spec.place.x - (first.x0 + first.x1) / 2, 512 + spec.place.y - (first.y0 + first.y1) / 2)
  const bounds = measure()
  const middle = spec.middle ? toCanvas(spec.middle) : V((bounds.x0 + bounds.x1) / 2, (bounds.y0 + bounds.y1) / 2)
  const result: Placed = { spec, rad, center, sdf, toCanvas, toLocal, bounds, middle }
  placedCache.set(form, result)
  return result
}

// ────────────────────────────────────────────────────────── detail ────────

/**
 * How dense the coat is, from how many units of the tile one CSS pixel shows.
 * A strand must stay wide enough to see, so a smaller avatar gets fewer and
 * bolder strands, and its eyes grow until two of them fill most of the face:
 * a small avatar is drawn for its size, it is not the icon scaled down.
 */
interface Detail {
  key: string
  spacing: number
  len: number
  width: number
  reach: number
  bands: number
  tips: number
  fly: number
  /** The share of strands kept deep inside the body, where a small avatar shows only the shape under them. */
  inner: number
  /** The solid shape under the coat: its tone, and how far inside the field's edge it stops. */
  under: AvatarTone
  /** The eyelids: the tone of the fur around the eye, so a closed eye sinks into the coat. */
  lid: AvatarTone
  inset: number
  cell: number
  /** Tufts that lie over the rim of each eye, and how much bigger than the icon's they are. */
  lashes: number
  lashScale: number
  eyeScale: number
  /** A ring of darker fur around each eye. The icon's eyes sit in fine fur and need none. */
  socket: boolean
  tones: AvatarTone[]
}

/** The icon: the coat the logo was approved in. */
const HERO: Detail = { key: "hero", spacing: 7.6, len: 58, width: 9.5, reach: 80, bands: 26, tips: 0.5, fly: 0.3, inner: 1, under: "k600", lid: "k500", inset: -12, cell: 6, lashes: 120, lashScale: 1, eyeScale: 1, socket: false, tones: ["k700", "k600", "k500", "k500", "k400", "k400", "k300", "k200", "k100"] }

// Units per pixel snap to these, so every avatar near a size shares one coat.
const STEPS = [4, 5, 6.4, 8, 10, 12.5, 16, 20, 25, 32, 40]

function detail(unitsPerPixel: number): Detail {
  if (unitsPerPixel <= 3.4) return HERO
  const u = STEPS.find((step) => step >= unitsPerPixel) ?? STEPS[STEPS.length - 1]
  // A strand's root is about this many pixels wide on screen: wide enough to
  // see, and narrower on a small avatar so its outline stays soft, not jagged.
  const width = clamp((u < 12 ? 2.6 : u < 16 ? 2.1 : 1.7) * u, 9.5, 60)
  return {
    key: "u" + u,
    spacing: clamp(width * 0.8, 7.6, 48),
    len: clamp(64 - 0.5 * (u - 3.4), 46, 64),
    width,
    reach: clamp(74 + 1.2 * u, 80, 110),
    bands: u < 5 ? 26 : u < 9 ? 12 : u < 16 ? 8 : 5,
    tips: clamp(0.55 - 0.012 * u, 0.2, 0.5),
    fly: u < 6 ? 0.3 : u < 12 ? 0.15 : 0,
    inner: u < 12 ? 1 : u < 20 ? 0.35 : 0.2,
    under: u < 8 ? "k500" : "k400",
    lid: u < 12 ? "k500" : "k400",
    inset: clamp(-12 + 0.35 * u, -12, 0),
    cell: clamp(Math.round(u * 0.9), 6, 14),
    lashes: u < 5 ? 120 : u < 9 ? 40 : 0,
    lashScale: u < 5 ? 1 : 1.8,
    eyeScale: clamp(1 + (u - 3.4) * 0.03, 1, 1.8),
    socket: true,
    tones: u < 12 ? HERO.tones : ["k600", "k500", "k500", "k400", "k400", "k300", "k200"],
  }
}

/** The level a rendered size is called (DESIGN.md, Avatar: levels of detail). The coat itself varies smoothly. */
export function avatarLevel(size: number): AvatarLevel {
  return size >= 256 ? "hero" : size >= 40 ? "standard" : "small"
}

interface Drawn {
  /** The solid shape under the coat. */
  under: string
  fur: { tone: AvatarTone; d: string }[]
  lashes: { tone: AvatarTone; d: string }[]
}

const drawnCache = new Map<string, Drawn>()

const TILE: Box = { x0: 80, y0: 60, x1: 960, y1: 960 }

function eyeCenters(form: AvatarForm, scale: number, spread = 1 + (scale - 1) * 0.62): { l: Vec; r: Vec; scale: number } {
  const { spec } = placed(form)
  // Bigger eyes move apart so they never touch, and toward the body's middle
  // so they stay inside it.
  const x = spec.eye.x * spread
  const y = spec.eye.y + (scale - 1) * spec.eyeDrift
  return { l: V(-x, y), r: V(x, y), scale }
}

function draw(form: AvatarForm, spec2: Detail): Drawn {
  const cacheKey = form + ":" + spec2.key
  const hit = drawnCache.get(cacheKey)
  if (hit) return hit
  const at = placed(form)
  const { spec } = at
  const eyes = eyeCenters(form, spec2.eyeScale)
  const eyeSd: Field = (p) => {
    const q = at.toLocal(p)
    return Math.min(sdEllipse(q, eyes.l, EYE_RX * eyes.scale, EYE_RY * eyes.scale), sdEllipse(q, eyes.r, EYE_RX * eyes.scale, EYE_RY * eyes.scale)) * spec.scale
  }
  const tip = at.toCanvas(spec.tip)
  const crease = spec.crease ? at.toCanvas(spec.crease) : null
  const origin = at.toCanvas(spec.origin)
  const fur = coat({
    sdf: at.sdf,
    box: spec.box,
    seed: spec.seed,
    spacing: spec2.spacing,
    len: spec2.len,
    width: spec2.width,
    reach: spec2.reach,
    origin,
    bands: spec2.bands,
    tips: spec2.tips,
    fly: spec2.fly,
    inner: spec2.inner,
    tones: spec2.tones,
    // Shorter fur at the tip keeps it a point.
    lenScale: (p) => 0.42 + 0.58 * smoothstep(10, 190, Math.hypot(p.x - tip.x, p.y - tip.y)),
    skip: (p) => eyeSd(p) < -8,
    shade: (p) => {
      const fold = crease ? 1 - 0.34 * smoothstep(150, 20, Math.hypot(p.x - crease.x, p.y - crease.y)) : 1
      const socket = 1 - 0.22 * smoothstep(26, 0, eyeSd(p))
      return fold * socket
    },
  })
  const under = smoothPath(contourLoops(at.sdf, spec.box, spec2.cell, spec2.inset))

  // A few tufts lie over the rim of each eye, so the eyes sit in the coat.
  // Only the strands the coat's own flow would carry over the eye.
  const rnd = mulberry32(5)
  const tufts: Record<string, string> = { k600: "", k500: "", k400: "" }
  const big = spec2.lashScale
  if (spec2.lashes)
    for (const e of [eyes.l, eyes.r])
      for (let i = 0; i < spec2.lashes; i++) {
        const t = rnd() * Math.PI * 2
        const k = 1.03 + rnd() * 0.16
        const root = at.toCanvas(V(e.x + Math.cos(t) * EYE_RX * eyes.scale * k, e.y + Math.sin(t) * EYE_RY * eyes.scale * k))
        const inward = norm(sub(at.toCanvas(e), root))
        const along = norm(sub(root, origin))
        if (inward.x * along.x + inward.y * along.y < 0.3) continue
        const s = { p: root, dir: rot(along, (rnd() - 0.5) * 0.7), L: (6 + rnd() * 8) * spec.scale * big, W: (6 + rnd() * 3) * spec.scale * big, curl: (rnd() - 0.5) * 0.6 }
        tufts[rnd() < 0.4 ? "k600" : rnd() < 0.6 ? "k500" : "k400"] += strandPath(s)
      }
  const lashes = (Object.entries(tufts) as [AvatarTone, string][]).filter(([, d]) => d).map(([tone, d]) => ({ tone, d }))
  const result = { under, fur, lashes }
  drawnCache.set(cacheKey, result)
  return result
}

// ─────────────────────────────────────────────────────────── poses ────────

/**
 * What an emotion sets on the eye rig. Emotions have no artwork of their own:
 * each is these few numbers, plus at most one move of the body (in the CSS).
 */
interface Pose {
  /** Pupil offset, -1..1. `null` rests on what the form points at. */
  look: Vec | null
  /** 0 open, 1 closed, from above and from below. */
  lidTop: number
  lidBottom: number
  /** Degrees. Positive lowers the inner corners (focus); negative the outer (worry). */
  tilt: number
  eyeScale: number
  pupilScale: number
  /**
   * A closed eye keeps one short ink stroke so it is still an eye: 1 curves
   * down (asleep), -1 up (smiling), "flat" is a straight line (eyes squeezed
   * shut by a press). Every pose that shuts the top lid sets one.
   */
  arc: 0 | 1 | -1 | "flat"
}

const OPEN: Pose = { look: null, lidTop: 0, lidBottom: 0, tilt: 0, eyeScale: 1, pupilScale: 1, arc: 0 }

const POSES: Record<AvatarEmotion, Pose> = {
  idle: OPEN,
  // `look` reads the target from two properties a caller sets (`avatarLook`).
  look: OPEN,
  press: { ...OPEN, lidTop: 1, arc: "flat" },
  // Up and away from what the form points at, with smaller pupils: the still
  // frame reads as thinking without its loop (reduced motion), and is told
  // from idle at 28px. The loop circles this same look (THINK_TURN).
  think: { ...OPEN, look: V(0.9, -0.8), pupilScale: 0.85 },
  happy: { ...OPEN, lidTop: 1, arc: -1 },
  oops: { ...OPEN, look: V(0, 0), lidTop: 0.16, tilt: -11, eyeScale: 1.13, pupilScale: 0.6 },
  sleep: { ...OPEN, lidTop: 1, arc: 1 },
  greet: { ...OPEN, look: V(0, 0) },
}

// ────────────────────────────────────────────────────────── markup ────────

interface AvatarOptions {
  form?: AvatarForm
  /** Rendered size in CSS pixels. It sets `width` and `height` and picks the level. */
  size?: number
  emotion?: AvatarEmotion
  /** The accessible name. Without one the drawing is hidden from assistive technology. */
  label?: string
  /** Draw the app icon: the whole 1024 tile with its dark ground and a floor shadow, the animal's optical middle on the tile's. */
  tile?: boolean
  /**
   * Paint with these literal tones and write each rig value as an attribute,
   * for a file that has no stylesheet: the app icon, a cursor image. Such a
   * drawing does not move. Without `tones` the drawing is live: it paints with
   * the tone properties and `avatarCss` poses it.
   */
  tones?: AvatarRamp
  /** A prefix for the ids inside the drawing, unique in its document. */
  id?: string
  className?: string
  /** A dark hairline around the silhouette, so a cursor reads on a page in its own color. */
  edge?: boolean
  /** Override the square of the tile the drawing shows. */
  view?: { x: number; y: number; size: number }
}

let serial = 0

const LID_TRAVEL = 2 * EYE_RY

/**
 * The part of the 1024 tile a form fills, as a square with room for the coat
 * and one hop. The square's middle is the form's optical middle, so whatever
 * centers the drawing's box centers the animal as the eye reads it. `"box"`
 * puts the body's bounding box in the middle instead, for a drawing nothing
 * centers: one that starts a line on a text edge (its coat then starts where
 * the text does), and the tab icon (the largest animal its square can hold).
 */
export function avatarView(form: AvatarForm, around: "middle" | "box" = "middle"): { x: number; y: number; size: number } {
  const at = placed(form)
  const b = at.bounds
  const size = Math.max(b.x1 - b.x0, b.y1 - b.y0) + 2 * 50
  const mid = around === "box" ? V((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2) : at.middle
  return { x: mid.x - size / 2, y: mid.y - size / 2, size }
}

/** Where a form's hot spot falls in a drawing `size` pixels wide that shows `view`. */
export function avatarHotSpot(form: AvatarForm, size: number, view = avatarView(form)): { x: number; y: number } {
  const at = placed(form)
  const p = at.toCanvas(at.spec.hot)
  const k = size / view.size
  return { x: clamp(Math.round((p.x - view.x) * k), 0, size - 1), y: clamp(Math.round((p.y - view.y) * k), 0, size - 1) }
}

/** The avatar as SVG markup. */
export function avatarSvg(options: AvatarOptions = {}): string {
  const form = options.form ?? "point"
  const size = options.size ?? 96
  const view = options.view ?? (options.tile ? { x: 0, y: 0, size: 1024 } : avatarView(form))
  // The icon is always the full coat, at any size it is rasterized.
  const dt = options.tile ? HERO : detail(view.size / size)
  const emotion = options.emotion ?? "idle"
  const tones = options.tones
  const id = options.id ?? `deav${++serial}`
  const at = placed(form)
  const { spec } = at
  const drawn = draw(form, dt)
  const eyes = eyeCenters(form, dt.eyeScale)
  const pose = POSES[emotion]
  const paint = (tone: AvatarTone) => (tones ? `fill="${tones[tone]}"` : `class="de-av-${tone}"`)
  const stroke = (tone: AvatarTone) => (tones ? `stroke="${tones[tone]}"` : `class="de-av-t-${tone}"`)
  const still = !!tones
  const hero = dt === HERO

  const body = `<path ${paint(dt.under)} d="${drawn.under}"/>` + drawn.fur.map((g) => `<path ${paint(g.tone)} d="${g.d}"/>`).join("")

  // The eye rig. A live drawing leaves every value to the stylesheet; a still
  // one writes the pose as transforms.
  const look = pose.look ?? spec.rest
  // A closed eye's arc is drawn for its size: about 1.6 CSS px wide, and never
  // finer than the icon's 12 units, so a small avatar asleep or glad keeps
  // its eyes on a screen with one device pixel per CSS pixel.
  const arcWidth = n1(Math.max(12, 1.6 / (eyes.scale * spec.scale * (size / view.size))))
  const eye = (center: Vec, side: -1 | 1, n: number) => {
    const sclera = hero ? `fill="url(#${id}e)"` : `fill="#fff"`
    const rx = EYE_RX
    const ry = EYE_RY
    const t = (css: string, value: string) => (still ? ` transform="${value}"` : ` class="${css}"`)
    const pupilAt = `translate(${n1(look.x * LOOK_X)} ${n1(look.y * LOOK_Y)}) scale(${pose.pupilScale})`
    const lidTop = `rotate(${-side * pose.tilt}) translate(0 ${n1(pose.lidTop * LID_TRAVEL)})`
    const lidBottom = `translate(0 ${n1(-pose.lidBottom * LID_TRAVEL)})`
    // A closed eye keeps one short stroke. A live drawing always has both
    // strokes and the stylesheet shows one (and flips the arc); a still one
    // draws a stroke only when it shows.
    const arcPath = (flip: 1 | -1) => `M-30 ${4 * flip}Q0 ${30 * flip} 30 ${4 * flip}`
    // Flat across the eye's middle, where the glyph's shut frame sits. A path
    // of its own: an arc squashed flat by a transform loses its width with it.
    const flatPath = "M-30 0H30"
    const arc = still
      ? pose.arc
        ? `<path d="${pose.arc === "flat" ? flatPath : arcPath(pose.arc)}" fill="none" ${stroke("ink")} stroke-width="${arcWidth}" stroke-linecap="round" opacity="0.85"/>`
        : ""
      : `<path class="de-av-arc de-av-t-ink" d="${arcPath(1)}" fill="none" stroke-width="${arcWidth}" stroke-linecap="round"/>` +
        `<path class="de-av-flat de-av-t-ink" d="${flatPath}" fill="none" stroke-width="${arcWidth}" stroke-linecap="round"/>`
    // A shut eye is the lid's fur and its stroke, nothing else: the white's
    // edge and the socket ring read as an outline around the stroke at small
    // sizes, and the lash band lands at the eye's foot as a stray dash. A
    // still drawing leaves them out; a live one keeps them and the stylesheet
    // hides them once the lid has landed.
    const shut = still && pose.lidTop >= 1
    return (
      `<g transform="translate(${n1(center.x)} ${n1(center.y)}) scale(${eyes.scale})">` +
      `<g${t("de-av-eye", `scale(${pose.eyeScale})`)}>` +
      // A darker ring of fur, so a white eye reads on a light accent.
      (dt.socket && !shut ? `<ellipse rx="${rx + 4}" ry="${ry + 4}" ${paint("k600")}/>` : "") +
      `<clipPath id="${id}c${n}"><ellipse rx="${rx}" ry="${ry}"/></clipPath>` +
      `<g clip-path="url(#${id}c${n})">` +
      (shut
        ? ""
        : `<ellipse rx="${rx}" ry="${ry}" ${sclera}/>` +
          (hero ? `<ellipse rx="${rx}" ry="${ry}" fill="url(#${id}s)"/>` : "") +
          `<g transform="translate(${-side * CONVERGE} 0)"><g${t("de-av-pupil", pupilAt)}>` +
          `<circle r="${PUPIL}" ${paint("ink")}/><circle cx="-11" cy="-12" r="10" fill="#fff"/>` +
          (dt.eyeScale > 1.5 ? "" : `<circle cx="12" cy="12" r="4" fill="#fff" opacity="0.7"/>`) +
          `</g></g>`) +
      `<g${still ? "" : ` class="de-av-blink"`}><g${t(side === -1 ? "de-av-lid de-av-lid--l" : "de-av-lid de-av-lid--r", lidTop)}>` +
      `<rect x="${-rx - 30}" y="${-ry - 300}" width="${2 * rx + 60}" height="300" ${paint(dt.lid)}/>` +
      (shut ? "" : `<rect x="${-rx - 30}" y="${-ry - 11}" width="${2 * rx + 60}" height="11" ${paint("k800")}/>`) +
      `</g></g>` +
      `<g${t("de-av-lid de-av-lid--b", lidBottom)}><rect x="${-rx - 30}" y="${ry}" width="${2 * rx + 60}" height="300" ${paint(dt.lid)}/></g>` +
      `</g>` +
      arc +
      `</g></g>`
    )
  }
  const face = `<g transform="translate(${n1(at.center.x)} ${n1(at.center.y)}) rotate(${spec.angle}) scale(${spec.scale})">${eye(eyes.l, -1, 0)}${eye(eyes.r, 1, 1)}</g>`
  const lashes = drawn.lashes.map((g) => `<path ${paint(g.tone)} d="${g.d}"/>`).join("")

  const defs = hero
    ? `<defs><radialGradient id="${id}e" cx="0.42" cy="0.36" r="0.75"><stop offset="0" stop-color="#ffffff"/><stop offset="0.7" stop-color="#f4f6ff"/><stop offset="1" stop-color="#d3daf6"/></radialGradient>` +
      `<linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" ${tones ? `stop-color="${tones.k800}"` : `class="de-av-s-k800"`} stop-opacity="0.42"/><stop offset="0.28" ${tones ? `stop-color="${tones.k800}"` : `class="de-av-s-k800"`} stop-opacity="0"/></linearGradient></defs>`
    : ""

  // Squash and hop happen about the feet: the lowest point of the body.
  const feet = `${n1((at.bounds.x0 + at.bounds.x1) / 2)}px ${n1(at.bounds.y1)}px`

  // The edge: the silhouette grown by a dark hairline, so the cursor still
  // reads on a page in its own color. A filter grows it, so the coat's paths
  // are written once and a cursor image stays small. It had a white band
  // outside the hairline, as system cursors have; on any page that is not
  // white the band read as a sticker's outline, and it went (Phil, 2026-12-06).
  const k = view.size / size
  const edge = options.edge
    ? `<filter id="${id}x" x="-12%" y="-12%" width="124%" height="124%" color-interpolation-filters="sRGB">` +
      `<feMorphology in="SourceAlpha" operator="dilate" radius="${n1(0.7 * k)}" result="b"/><feFlood flood-color="#0c1014" flood-opacity="0.78"/><feComposite in2="b" operator="in" result="l"/>` +
      `<feMerge><feMergeNode in="l"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
    : ""

  // The tile seats the animal by its optical middle, not by its box, and the
  // floor shadow moves with it: the pair is one drawing.
  const tile = options.tile ? tileGround(id, tones) : null
  const seat = tile ? `<g transform="translate(${n1(512 - at.middle.x)} ${n1(512 - at.middle.y)})">${tile.shadow}` : ""
  const name = options.label ? ` role="img" aria-label="${escapeAttribute(options.label)}"` : ` aria-hidden="true"`
  const cls = ["de-avatar", options.className].filter(Boolean).join(" ")
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" class="${cls}" data-form="${form}" data-emotion="${emotion}" viewBox="${n1(view.x)} ${n1(view.y)} ${n1(view.size)} ${n1(view.size)}" width="${size}" height="${size}"${name}>` +
    defs +
    (tile ? tile.ground : "") +
    edge +
    seat +
    `<g class="de-av-body" style="transform-origin:${feet}"${options.edge ? ` filter="url(#${id}x)"` : ""}>` +
    body +
    face +
    lashes +
    `</g>${tile ? "</g>" : ""}</svg>`
  )
}

function escapeAttribute(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
}

/**
 * The app icon's ground: a dark neutral gradient, a glow in the accent and a
 * sheen, which fill the tile; and the floor shadow, which lies under the
 * animal and is drawn where the animal's own place on the tile puts it.
 */
function tileGround(id: string, tones: AvatarRamp | undefined): { ground: string; shadow: string } {
  const glow = tones ? `stop-color="${tones.k400}"` : `class="de-av-s-k400"`
  return {
    ground:
      `<defs><linearGradient id="${id}g" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="#20232c"/><stop offset="1" stop-color="#0c1014"/></linearGradient>` +
      `<radialGradient id="${id}w" cx="0.5" cy="0.54" r="0.58"><stop offset="0" ${glow} stop-opacity="0.5"/><stop offset="1" ${glow} stop-opacity="0"/></radialGradient>` +
      `<radialGradient id="${id}h" cx="0.5" cy="0" r="0.7"><stop offset="0" stop-color="#fff" stop-opacity="0.07"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
      `<filter id="${id}b" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="24"/></filter></defs>` +
      `<rect width="1024" height="1024" fill="url(#${id}g)"/><rect width="1024" height="1024" fill="url(#${id}w)"/><rect width="1024" height="1024" fill="url(#${id}h)"/>`,
    shadow: `<ellipse cx="512" cy="884" rx="250" ry="28" fill="#05060c" opacity="0.6" filter="url(#${id}b)"/>`,
  }
}

// ───────────────────────────────────────────────────── the stylesheet ─────

/**
 * The stylesheet a live avatar needs: the tone classes, the eye rig, a pose per
 * emotion, and the few moves of the body. Every page that shows a live avatar
 * includes it once.
 *
 * Eyes change by transition, so a change of emotion mid-move retargets from
 * what is on screen. The body moves by keyframes, and only three of them loop:
 * the idle blink (a surface opts in with `data-blink`), the pupils of `think`,
 * and the breath of `sleep`. Reduced motion keeps every pose and drops every
 * move.
 */
export function avatarCss(): string {
  const tones: AvatarTone[] = ["k100", "k200", "k300", "k400", "k500", "k600", "k700", "k800", "ink"]
  const fallback = accentRamp("#4a5df9")
  const paint = tones.map((t) => `.de-av-${t}{fill:var(--de-av-${t},${fallback[t]})}`).join("")
  const pose = (emotion: AvatarEmotion) => {
    const p = POSES[emotion]
    const out: string[] = []
    if (p.look) out.push(`--av-lx:${p.look.x}`, `--av-ly:${p.look.y}`)
    if (p.lidTop) out.push(`--av-lt:${p.lidTop}`)
    if (p.lidBottom) out.push(`--av-lb:${p.lidBottom}`)
    if (p.tilt) out.push(`--av-tilt:${p.tilt}deg`)
    if (p.eyeScale !== 1) out.push(`--av-es:${p.eyeScale}`)
    if (p.pupilScale !== 1) out.push(`--av-ps:${p.pupilScale}`)
    if (p.arc === "flat") out.push(`--av-flat:.85`)
    else if (p.arc) out.push(`--av-arc:.85`, `--av-flip:${p.arc}`)
    return out.length ? `.de-avatar[data-emotion="${emotion}"]{${out.join(";")}}` : ""
  }
  // A shut eye drops the white, the pupil, the lash band and the socket ring
  // (see the eye rig in avatarSvg). The lid takes 110ms to land: the parts
  // under it leave only then, so no frame shows an empty eye; the socket ring,
  // outside the lid, fades as the stroke comes in. Opening, all are back at
  // once, before the lid has moved. Reduced motion drops the delays with
  // every other transition: the pose swaps whole.
  const shut = AVATAR_EMOTIONS.filter((e) => POSES[e].lidTop >= 1)
    .map((e) => `.de-avatar[data-emotion="${e}"]`)
    .join(",")
  const hide = "visibility:hidden;transition:visibility 0s 110ms"
  const shutEyes =
    `:is(${shut}) :is([clip-path]>ellipse,.de-av-lid>rect+rect){${hide}}` +
    `:is(${shut}) .de-av-pupil{visibility:hidden;transition:transform 150ms cubic-bezier(.22,1,.36,1),visibility 0s 110ms}` +
    `:is(${shut}) .de-av-eye>ellipse{opacity:0;transition:opacity 110ms linear}`
  const rest = AVATAR_FORMS.map((form) => `.de-avatar[data-form="${form}"]{--av-lx:${FORMS[form].rest.x};--av-ly:${FORMS[form].rest.y}}`).join("")
  return (
    paint +
    `.de-av-t-ink{stroke:var(--de-av-ink,${fallback.ink})}.de-av-s-k400{stop-color:var(--de-av-k400,${fallback.k400})}.de-av-s-k800{stop-color:var(--de-av-k800,${fallback.k800})}` +
    `.de-avatar{overflow:visible;flex:none;--av-lt:0;--av-lb:0;--av-tilt:0deg;--av-es:1;--av-ps:1;--av-arc:0;--av-flip:1}` +
    rest +
    AVATAR_EMOTIONS.map(pose).join("") +
    `.de-avatar[data-emotion="look"]{--av-lx:var(--de-av-look-x,0);--av-ly:var(--de-av-look-y,0)}` +
    `.de-av-eye{transform:scale(var(--av-es));transition:transform 150ms cubic-bezier(.22,1,.36,1)}` +
    `.de-av-pupil{transform:translate(calc(var(--av-lx)*${LOOK_X}px),calc(var(--av-ly)*${LOOK_Y}px)) scale(var(--av-ps));transition:transform 150ms cubic-bezier(.22,1,.36,1)}` +
    `.de-av-lid{transition:transform 110ms cubic-bezier(.32,.72,0,1)}` +
    `.de-av-lid--l{transform:rotate(var(--av-tilt)) translateY(calc(var(--av-lt)*${LID_TRAVEL}px))}` +
    `.de-av-lid--r{transform:rotate(calc(var(--av-tilt)*-1)) translateY(calc(var(--av-lt)*${LID_TRAVEL}px))}` +
    `.de-av-lid--b{transform:translateY(calc(var(--av-lb)*-${LID_TRAVEL}px))}` +
    `.de-av-arc{opacity:var(--av-arc);transform:scaleY(var(--av-flip));transition:opacity 110ms linear}` +
    `.de-av-flat{opacity:var(--av-flat,0);transition:opacity 110ms linear}` +
    shutEyes +
    `.de-av-body{transition:transform 250ms cubic-bezier(.34,1.2,.64,1)}` +
    // Press: down fast, back on the spring the release transition gives it.
    `.de-avatar[data-emotion="press"] .de-av-body{transform:scale(1.05,.92);transition-duration:80ms}` +
    `.de-avatar[data-blink] .de-av-blink{animation:de-av-blink 5.6s 1.2s infinite}` +
    `.de-avatar[data-emotion="think"] .de-av-pupil{animation:de-av-think 1.4s linear infinite}` +
    `.de-avatar[data-emotion="sleep"] .de-av-body{animation:de-av-breathe 4s ease-in-out infinite}` +
    `.de-avatar[data-emotion="happy"] .de-av-body{animation:de-av-hop 600ms cubic-bezier(.22,1,.36,1)}` +
    `.de-avatar[data-emotion="oops"] .de-av-body{animation:de-av-shake 500ms cubic-bezier(.22,1,.36,1)}` +
    `.de-avatar[data-emotion="greet"] .de-av-body{animation:de-av-arrive 520ms cubic-bezier(.34,1.2,.64,1) both}` +
    // Two blinks, shut at 513 and 724ms and open again by 780ms: inside the
    // Mac app's launch hold (GREET_HOLD_MS, 900ms), so the sheet never fades
    // on a closed eye.
    `.de-avatar[data-emotion="greet"] .de-av-blink{animation:de-av-blink2 480ms 460ms both}` +
    `@keyframes de-av-blink{0%,94%,100%{transform:none}96%,98%{transform:translateY(calc((1 - var(--av-lt))*${LID_TRAVEL}px))}}` +
    `@keyframes de-av-blink2{0%,22%,44%,66%,100%{transform:none}11%,55%{transform:translateY(${LID_TRAVEL}px)}}` +
    // An octagon reads as a circle at this size, and one keyframe set is one
    // loop. It moves `translate`, which adds to the pose's transform: the loop
    // circles the still frame, and a change of emotion still eases the pupils'
    // place and size instead of snapping them.
    `@keyframes de-av-think{${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => `${(i * 12.5).toFixed(1)}%{translate:${n1(Math.sin((i * Math.PI) / 4) * THINK_TURN.x)}px ${n1(-Math.cos((i * Math.PI) / 4) * THINK_TURN.y)}px}`).join("")}}` +
    `@keyframes de-av-breathe{50%{transform:scale(1.025,.975)}}` +
    `@keyframes de-av-hop{30%{transform:translateY(-7%) scale(.97,1.05)}62%{transform:scale(1.04,.95)}}` +
    `@keyframes de-av-shake{0%{transform:scale(1.06)}30%{transform:translateX(-3%)}60%{transform:translateX(3%)}}` +
    `@keyframes de-av-arrive{0%{transform:scale(.6);opacity:0}45%{opacity:1}}` +
    // The press squash is a held transform, not an animation: it goes too.
    `@media (prefers-reduced-motion:reduce){.de-avatar *{animation:none!important;transition:none!important}.de-avatar .de-av-body{transform:none!important}}`
  )
}

// ─────────────────────────────────────────────────────── the cursor ───────

const cursorCache = new Map<string, { url: string; x: number; y: number }>()

/**
 * The avatar as a cursor image: a data URL and its hot spot, at `scale` device
 * pixels per CSS pixel. A cursor is 32 CSS pixels: the largest size a browser
 * shows everywhere, edges of the viewport included.
 */
export function avatarCursor(form: AvatarForm, pressed: boolean, hex: string, scale = 1): { url: string; x: number; y: number } {
  const cacheKey = [form, pressed, hex, scale].join()
  const hit = cursorCache.get(cacheKey)
  if (hit) return hit
  const size = 32
  const view = cursorView(form)
  // The coat of a 32px avatar, whatever the device scale: a cursor is one drawing.
  const svg = avatarSvg({ form, size, emotion: pressed ? "press" : "idle", tones: accentRamp(hex), id: "c", edge: true, view }).replace(`width="${size}" height="${size}"`, `width="${size * scale}" height="${size * scale}"`)
  const spot = avatarHotSpot(form, size, view)
  // Only what a quoted CSS url() cannot hold is escaped: a third the size of a full encode.
  const packed = svg.replace(/"/g, "'").replace(/%/g, "%25").replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E")
  const result = { url: `data:image/svg+xml,${packed}`, x: spot.x, y: spot.y }
  cursorCache.set(cacheKey, result)
  return result
}

/** A cursor shows the whole form with room for its coat and its edge, and no more. */
function cursorView(form: AvatarForm): { x: number; y: number; size: number } {
  const b = placed(form).bounds
  const pad = 96
  const size = Math.max(b.x1 - b.x0, b.y1 - b.y0) + pad * 2
  const at = placed(form)
  const hot = at.toCanvas(at.spec.hot)
  // Keep the hot spot's corner tight, so the pointer points where it looks like it does.
  const left = hot.x < (b.x0 + b.x1) / 2
  const top = hot.y < (b.y0 + b.y1) / 2
  return { x: left ? b.x0 - pad : b.x1 + pad - size, y: top ? b.y0 - pad : b.y1 + pad - size, size }
}

// ──────────────────────────────────────────────────────── the glyph ───────

export interface AvatarGlyph {
  /** The silhouette, one closed path. */
  body: string
  /** Each eye as a closed path, to cut out of a filled body or to draw on an outlined one. */
  eyes: string[]
  /** The same eyes shut: a blink frame. */
  shut: string[]
}

/**
 * The avatar for an icon slot: its silhouette and two eyes on a `grid`-unit
 * square, drawn `ink` units across, its optical middle on the square's. One
 * color, no coat: at 16px a coat is noise. The icon generator bakes this into
 * the toolbar's glyph. `outline` is for a silhouette that will be stroked (2
 * units), with the eyes filled inside it; without it the eyes are cut out of a
 * filled silhouette.
 */
export function avatarGlyph(form: AvatarForm, grid = 24, ink = 19, outline = false): AvatarGlyph {
  const at = placed(form)
  const b = at.bounds
  const k = ink / Math.max(b.x1 - b.x0, b.y1 - b.y0)
  // The optical middle on the grid's middle, as in every box (`avatarView`).
  const ox = grid / 2 - at.middle.x * k
  const oy = grid / 2 - at.middle.y * k
  const to = (p: Vec) => V(p.x * k + ox, p.y * k + oy)
  const n2 = (v: number) => (Math.round(v * 100) / 100).toString()
  const loops = contourLoops(at.sdf, TILE, 26, 0).map((loop) => loop.map(to))
  // Sized and spread so that at 16px, on a screen with one device pixel per
  // CSS pixel, a full pixel separates the two eyes: closer, and they read as
  // one blot. Inside a stroke they are smaller and sit lower, where the body
  // is widest, so a pixel of ground (1.5 units) also parts each eye from the
  // stroke's inner edge: touching it, an eye merges into the outline.
  const eyes = outline ? eyeCenters(form, 0.8, 1.05) : eyeCenters(form, 1.32, 1.46)
  const drop = outline ? 15 : 0
  const ellipse = (c: Vec, rx: number, ry: number) => {
    // Four arcs of a rotated ellipse, as cubic curves through the frame's own axes.
    const pts: Vec[] = []
    const steps = 12
    for (let i = 0; i < steps; i++) {
      const t = (i / steps) * Math.PI * 2
      pts.push(to(at.toCanvas(V(c.x + Math.cos(t) * rx, c.y + drop + Math.sin(t) * ry))))
    }
    return smoothPath([pts], n2)
  }
  const rx = EYE_RX * eyes.scale
  const ry = EYE_RY * eyes.scale
  return {
    body: smoothPath(loops, n2),
    eyes: [ellipse(eyes.l, rx, ry), ellipse(eyes.r, rx, ry)],
    shut: [ellipse(eyes.l, rx, ry * 0.2), ellipse(eyes.r, rx, ry * 0.2)],
  }
}

// ──────────────────────────────────────────────────── in a document ───────

export interface AvatarHandle {
  node: SVGSVGElement
  /** Show an emotion until the next call. */
  set(emotion: AvatarEmotion): void
  /** Play a one-shot emotion, then return to the one that was showing. */
  play(emotion: AvatarEmotion, ms?: number): void
  /** Turn the pupils toward a point of the viewport. */
  look(clientX: number, clientY: number): void
  destroy(): void
}

/** How long a one-shot emotion holds before the avatar returns to what it showed. */
export const AVATAR_ONE_SHOT: Partial<Record<AvatarEmotion, number>> = { press: 180, happy: 900, oops: 1600, greet: 1600 }

/**
 * Turn a live avatar's pupils toward a point of the viewport, and show `look`.
 * The eye line leans with the form, so the direction is turned into the face's
 * own frame first. Works on any live avatar element, in any document.
 */
function avatarLook(node: Element, clientX: number, clientY: number): void {
  const box = node.getBoundingClientRect()
  const form = (node.getAttribute("data-form") as AvatarForm) || "point"
  const dx = clientX - (box.left + box.width / 2)
  const dy = clientY - (box.top + box.height / 2)
  const reach = Math.max(box.width, 24) * 1.5
  const far = Math.min(1, Math.hypot(dx, dy) / reach)
  const turn = (-FORMS[form].angle * Math.PI) / 180
  const dir = rot(norm(V(dx, dy)), turn)
  const style = (node as HTMLElement).style
  style.setProperty("--de-av-look-x", (dir.x * far).toFixed(2))
  style.setProperty("--de-av-look-y", (dir.y * far).toFixed(2))
  node.setAttribute("data-emotion", "look")
}

/**
 * The calls of `mountAvatar` as source text, for a page Node renders (the start
 * screen, the Mac desk, a gallery): the page puts it in a `<script>` and gets
 * `deAvatar.set(node, emotion)`, `deAvatar.play(node, emotion, ms?)` and
 * `deAvatar.look(node, clientX, clientY)`. Plain ES5 with no backtick and no
 * backslash, so it survives a page that is itself a template literal.
 */
export function avatarClientJs(): string {
  return (
    `(function(){var T=${JSON.stringify(AVATAR_ONE_SHOT)},A=${JSON.stringify({ point: POINT.angle, talk: TALK.angle })};` +
    `function set(n,e){clearTimeout(n.__avT);n.__avR=e;n.setAttribute("data-emotion",e)}` +
    `function play(n,e,ms){clearTimeout(n.__avT);if(n.__avR==null)n.__avR=n.getAttribute("data-emotion")||"idle";n.setAttribute("data-emotion",e);n.__avT=setTimeout(function(){n.setAttribute("data-emotion",n.__avR)},ms||T[e]||600)}` +
    `function look(n,x,y){var b=n.getBoundingClientRect(),dx=x-(b.left+b.width/2),dy=y-(b.top+b.height/2),d=Math.hypot(dx,dy)||1,f=Math.min(1,d/(Math.max(b.width,24)*1.5)),t=-(A[n.getAttribute("data-form")]||0)*Math.PI/180,ux=dx/d,uy=dy/d;` +
    `n.style.setProperty("--de-av-look-x",((ux*Math.cos(t)-uy*Math.sin(t))*f).toFixed(2));n.style.setProperty("--de-av-look-y",((ux*Math.sin(t)+uy*Math.cos(t))*f).toFixed(2));clearTimeout(n.__avT);n.__avR="look";n.setAttribute("data-emotion","look")}` +
    `window.deAvatar={set:set,play:play,look:look}})()`
  )
}

/** A live avatar in `host`'s document, with the calls that drive it. */
export function mountAvatar(host: Element, options: AvatarOptions = {}): AvatarHandle {
  const doc = host.ownerDocument
  const template = doc.createElement("template")
  template.innerHTML = avatarSvg(options)
  const node = template.content.firstElementChild as SVGSVGElement
  host.appendChild(node)
  let resting: AvatarEmotion = options.emotion ?? "idle"
  let timer: ReturnType<typeof setTimeout> | undefined
  const show = (emotion: AvatarEmotion) => node.setAttribute("data-emotion", emotion)
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  return {
    node,
    set(emotion) {
      clear()
      resting = emotion
      show(emotion)
    },
    play(emotion, ms = AVATAR_ONE_SHOT[emotion] ?? 600) {
      clear()
      show(emotion)
      timer = setTimeout(() => {
        timer = undefined
        show(resting)
      }, ms)
    },
    look(clientX, clientY) {
      clear()
      resting = "look"
      avatarLook(node, clientX, clientY)
    },
    destroy() {
      clear()
      node.remove()
    },
  }
}
