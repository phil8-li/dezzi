/**
 * The avatar: Dezzi's pointer, alive.
 *
 * One small furry creature in the accent color. It has two forms, one per job:
 * `point` (the pointer: it selects, and it is the logo) and `talk` (a speech
 * bubble: it takes a note). Two eyes carry every feeling; there is no mouth and
 * no limb. DESIGN.md (Avatar) has the rules for where it may appear and how it
 * moves; this module is the one place it is drawn.
 *
 * ONE GENERATOR FOR EVERY SIZE. A form is a distance field and a groom: a flow
 * field that says which way the hair lies. The coat is grown from both by the
 * same routine at every size, and only the density changes: every hair is a
 * fine needle or hairline, about a pixel wide at most; the app icon gets ten
 * thousand of them in soft micro-clumps, a 28px avatar a hundred soft tufts.
 * So the 16px cursor and the 1024px icon are the same animal, and a new form
 * needs a field, a groom and two eye positions, not a set of drawings.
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

import { accentRamp, AVATAR_TONES, type AvatarRamp, type AvatarTone } from "./accent-colors"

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
/** Accepts a > b: then it falls from 1 to 0 as x grows. */
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
/** One decimal: enough for a 1024 grid, and it keeps a coat's markup small. */
const n1 = (v: number) => (Math.round(v * 10) / 10).toString()

// ───────────────────────────────────────────────── distance fields ────────

type Field = (p: Vec) => number

const sdCircle = (p: Vec, c: Vec, r: number) => Math.hypot(p.x - c.x, p.y - c.y) - r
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

/** A hash of a lattice point to [−1, 1]. */
function hash2(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1
}

/** Smooth value noise in [−1, 1] on a 1-unit lattice: the slow wander a groom has. */
function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const u = fx * fx * (3 - 2 * fx)
  const w = fy * fy * (3 - 2 * fy)
  return lerp(lerp(hash2(ix, iy, seed), hash2(ix + 1, iy, seed), u), lerp(hash2(ix, iy + 1, seed), hash2(ix + 1, iy + 1, seed), u), w)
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

/**
 * Ramer–Douglas–Peucker on a closed loop: the under path keeps its shape at a
 * third of the points. It still keeps one point in `gap`, because the smooth
 * path rounds each corner by half its segments: over long ones it cut the
 * pointer's tip off.
 */
function simplifyLoop(loop: Vec[], eps: number, gap = 4): Vec[] {
  const open = [...loop, loop[0]]
  const keep = new Array<boolean>(open.length).fill(false)
  // A closed loop's first chord has no length: split it at the point farthest
  // from its start, or every point measures 0 from that chord and none goes.
  let m = 1
  for (let i = 1; i < loop.length; i++) if (len(sub(loop[i], loop[0])) > len(sub(loop[m], loop[0]))) m = i
  keep[0] = keep[m] = keep[open.length - 1] = true
  const stack: [number, number][] = [
    [0, m],
    [m, open.length - 1],
  ]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const A = open[a]
    const ab = sub(open[b], A)
    const l = len(ab) || 1
    let far = -1
    let at = -1
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(ab.x * (open[i].y - A.y) - ab.y * (open[i].x - A.x)) / l
      if (d > far) {
        far = d
        at = i
      }
    }
    if (far > eps) {
      keep[at] = true
      stack.push([a, at], [at, b])
    }
  }
  for (let i = 1, last = 0; i < open.length; i++) {
    if (i - last >= gap) keep[i] = true
    if (keep[i]) last = i
  }
  const out = open.filter((_, i) => keep[i])
  out.pop()
  return out.length >= 4 ? out : loop
}

// ─────────────────────────────────────────────────────── path text ────────

/** Whole numbers with no space before a minus sign: `q-12-8`. */
function nums(list: number[]): string {
  let s = ""
  for (let i = 0; i < list.length; i++) s += (i && list[i] >= 0 ? " " : "") + list[i]
  return s
}

/**
 * Hairs as one path's text, in whole units. A needle is a filled taper of ten
 * numbers: one edge of its root, a control beside the spine, the tip, a
 * control on the other side and the root's other edge; it closes on its root.
 * A hairline is a stroke: six numbers for one quadratic, eight for an S of
 * two halves. Each subpath starts with an `m` from where the pen is when that
 * is shorter than an `M`.
 */
class Hair {
  d = ""
  private x = 0
  private y = 0
  push(p: number[]): void {
    const end = p.length === 8 ? 6 : 4
    if (p[0] === p[end] && p[1] === p[end + 1]) return
    const abs = "M" + nums([p[0], p[1]])
    const rel = "m" + nums([p[0] - this.x, p[1] - this.y])
    const r = (i: number, j: number) => [p[i] - p[j], p[i + 1] - p[j + 1]]
    let s = (this.d && rel.length < abs.length ? rel : abs) + "q" + nums([...r(2, 0), ...r(4, 0)])
    if (p.length === 10) s += "q" + nums([...r(6, 4), ...r(8, 4)]) + "z"
    else if (p.length === 8) s += "t" + nums(r(6, 4))
    this.d += s
    // A closed needle leaves the pen on its root, a hairline on its tip.
    const at = p.length === 10 ? 0 : end
    this.x = p[at]
    this.y = p[at + 1]
  }
}

/**
 * A needle from root `r` round control `c` to a point at `t`, `w` wide at
 * its widest, written relative to `o`. It is a spindle: a point at the root
 * too, widest a little below the middle. A flat root read as a cut dash
 * wherever no hair covered it.
 */
function needle(r: Vec, c: Vec, t: Vec, w: number, o: Vec): number[] {
  const s = mul(perp(norm(sub(t, r))), 0.7 * w)
  const R = Math.round
  const a = [R(r.x - o.x), R(r.y - o.y)]
  return [...a, R(c.x + s.x - o.x), R(c.y + s.y - o.y), R(t.x - o.x), R(t.y - o.y), R(c.x - s.x - o.x), R(c.y - s.y - o.y), ...a]
}

/** A hairline from `r` round `c` to `t`; with `m`, an S whose two halves meet at `m`. */
function hairline(r: Vec, c: Vec, t: Vec, o: Vec, m?: Vec): number[] {
  const R = Math.round
  const p = [R(r.x - o.x), R(r.y - o.y), R(c.x - o.x), R(c.y - o.y)]
  if (m) p.push(R(m.x - o.x), R(m.y - o.y))
  p.push(R(t.x - o.x), R(t.y - o.y))
  return p
}

const cubicAt = (B: Vec[], t: number): Vec => {
  const u = 1 - t
  return V(u * u * u * B[0].x + 3 * u * u * t * B[1].x + 3 * u * t * t * B[2].x + t * t * t * B[3].x, u * u * u * B[0].y + 3 * u * u * t * B[1].y + 3 * u * t * t * B[2].y + t * t * t * B[3].y)
}

// ─────────────────────────────────────────────────────── the forms ────────

type ZoneKey = "a" | "b" | "c" | "d"

/**
 * How a form's hair lies. It grows out of the whorl, gathers toward the
 * sinks, parts along the seams, flows around the eyes and lifts off the
 * outline. The zones are the parts of the rim that sway: a crown or tip, two
 * wings and a foot or tail, each about its pivot.
 */
interface Groom {
  whorl: Vec
  sinks: { at: Vec; r: number; gain: number }[]
  seams: { at: Vec; r: number; gain: number; dir: (q: Vec) => Vec }[]
  zones: { key: ZoneKey; site: Vec; pivot: Vec; amp: number; lag: number }[]
}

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
  /** Draw order: roots far from here are drawn first. */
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
  /**
   * Translation in 1024-tile units for the framed app-icon tile (`tile: true`),
   * overriding `512 - at.middle`. The hero coat and floor shadow add visual
   * weight below and right of the bare SDF silhouette inside the squircle wall,
   * so the tile can pull back from the bare optical middle without moving the
   * monochrome glyph or bare views.
   */
  tileSeat?: Vec
  seed: number
  /**
   * The part of the tile the coat is grown over. Roots sit on a grid that
   * starts at its corner, so moving the corner moves every hair.
   */
  box: Box
  groom: Groom
}

// The eye, in a form's frame. Both forms wear the same pair.
const EYE_RX = 45
const EYE_RY = 58
/** The iris. The pupil (`CORE`) sits in it, sized for the eye's level. */
const PUPIL = 31
/** The hero's pupil leaves a lit band of iris round it: at 19.5 the jewel showed only as a thin ring. */
const CORE = { hero: 17, standard: 20.5, smallA: 24, smallB: 26.5 }
/** How far a pupil may travel from the middle of its eye at look = 1. */
const LOOK_X = 12
const LOOK_Y = 22
/** The pupils turn in a little toward each other, which is most of the charm. */
const CONVERGE = 4
/** A lid's travel from open to shut: past the eye's height, so it clears the eye at a −15° tilt. */
const LID_TRAVEL = 136
/**
 * The top lid's lash: a crescent 6 units deep at the middle, nothing at the
 * corners. It is drawn over the lid's fur and rides the lid, so a blink ends
 * on a dark closed-eye line, never on blank fur.
 */
const LASH = "M-82-48Q0-76 82-48Q0-64-82-48Z"
/**
 * The iris's radial striations, at the hero (18) and the standard eye (10):
 * short spokes from just outside the pupil to just inside the iris's rim,
 * each turned up to 4 degrees off even.
 */
const STRIAE = [18, 10].map((n) => {
  const rnd = mulberry32(n)
  let d = ""
  for (let k = 0; k < n; k++) {
    const a = ((k + (rnd() - 0.5) * 0.4 * (n / 18)) / n) * Math.PI * 2
    const r0 = (n === 18 ? CORE.hero : CORE.standard) + 1.5
    d += `M${n1(Math.cos(a) * r0)} ${n1(Math.sin(a) * r0)}L${n1(Math.cos(a) * (PUPIL - 2.5))} ${n1(Math.sin(a) * (PUPIL - 2.5))}`
  }
  return d
})
/** How far a blink carries the top lid: the lash lands on the lower lid, which rises to meet it, inside the eye. */
const BLINK = 0.72
/** How high the lower lid rises to meet a blink: its edge to y = 36, where the top lid's lash lands. */
const BLINK_B = 0.18
/** The lower lid's smile: its curve's control point, arched well above the relaxed 48. */
const SMILE_CY = 22
/**
 * Under 64px (tiers coarser than 12.5 units a pixel) the smile arches 14
 * units higher, so greet's lower lid is an upturned half-moon a person sees:
 * at 22 its crescent was under a pixel and greet looked like idle at 40px.
 * Round 4: 18 units higher (4), so greet's lids are clear smiling crescents.
 */
const smileCyOf = (u: number) => (u > 12.5 ? 4 : SMILE_CY)
/**
 * The smile fades in as the lower lid lifts past SMILE_FROM, fully in by
 * 1/SMILE_RAMP more. It is whole by greet's lower lid of .16, which leaves
 * the iris clear: at .27 the smile covered 40% of it and read as a squint,
 * and at .22 the raised lid cut across the lower iris like a visor.
 */
const SMILE_FROM = 0.12
const SMILE_RAMP = 25
/** How far past the eye's rim the lid fur's mask fades out, as a share of the eye. */
const FEATHER = 1.18
/**
 * How far the top lids follow the gaze: up opens them fully; down lowers
 * them only past half way down, so a form that rests looking down (talk,
 * y 0.5) keeps its lids up. Lowered from 0 down, talk's resting eyes read
 * sleepy at every size (round 3 review).
 */
const DROOP_FROM = 0.5
const lidFollow = (y: number) => Math.min(0, y) * 0.085 + Math.max(0, y - DROOP_FROM) * 0.07
/**
 * A small eye takes its lid offsets half again (`lk`), but a top lid already
 * low never drops past this share of the eye, or think's squint at 40px
 * shut the iris away and read as a wink.
 */
const LK_TOP_CAP = 0.26
const lidTopAt = (v: number, lk: number) => Math.min(v * lk, Math.max(v, LK_TOP_CAP))
/**
 * Under 64px every pose is pushed further, so eight faces stay eight at
 * 40px: the top lids (`lk`) and the lower lids (`lkb`) travel half again, the
 * lids tilt 1.6 times as far (`tk`), and the pupils travel a third further
 * (`lm`), so a glance moves the iris to the eye's rim. Some emotions take
 * their own: think keeps its lower lid, or its squint shut the eye to a pale
 * sliver; look glances to the eye's rim from a wider eye; oops tilts further
 * round a smaller iris in a wider eye (more white: startled); greet's
 * lower-lid smile covers a third of the eye (hillclimb round 3: at
 * 40px idle, look, oops and greet were the same two white dots).
 */
interface Band { lk: number; lkb: number; tk: number; lm: number; ps?: number; es?: number }
const BAND: Band = { lk: 1.5, lkb: 1.5, tk: 1.6, lm: 1.35 }
// Round 4: pushed harder again. At 40px oops was only a little tilted and
// greet was close to look: oops now slants its lids into a clear worry over a
// smaller iris in a wider eye, greet's lower lids rise to a crescent near half
// the eye, and look's pupils reach the eye's rim.
const BAND_POSE: Partial<Record<AvatarEmotion, Partial<Band>>> = {
  look: { lm: 1.85, es: 0.05 },
  think: { lk: 0.8, lkb: 1 },
  oops: { tk: 2.2, ps: 0.7, es: 0.1 },
  greet: { lkb: 2.4 },
}
const bandOf = (size: number, emotion: AvatarEmotion): Band | null => (size < 64 ? { ...BAND, ...BAND_POSE[emotion] } : null)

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
    // Inside the 1024 app-icon squircle, the hero coat hangs lower below the
    // bottom foot than above the tip and carries a floor shadow, and the
    // squircle walls sit close to the fur. Seating the bare SDF `middle` on
    // (512, 512) pushed the icon +61 right and +20 down (2.1:1 left/right
    // margin and a low shadow; Phil, 2026-12-12). Pulling the tile seat to
    // (+28, 0) keeps rightward triangle compensation (+38 right of the painted
    // bounding box, -23 left of painted mass, ~1.47:1 margins) while lifting
    // the creature and floor shadow back to optical vertical middle.
    tileSeat: V(28, 0),
    seed: 11,
    box: { x0: 120, y0: 100, x1: 920, y1: 920 },
    // Hair grows from a whorl below the eyes on the axis, so it runs up into
    // the tip and fans over both flanks with no parting; it sweeps down to
    // both feet and parts over the notch.
    groom: {
      whorl: V(0, 78),
      sinks: [
        // Gentle: the tip gathers its hair so the pointer still reads as a
        // point. At 0.9 it dragged the right wing's crown up against its own flow.
        { at: tip, r: 185, gain: 0.35 },
        // Soft: a strong pull into each foot parted the coat there and showed the undercoat's edge.
        { at: L, r: 140, gain: 0.16 },
        { at: foot, r: 140, gain: 0.16 },
      ],
      seams: [{ at: V(0, 200), r: 160, gain: 0.72, dir: (q) => V(-Math.sign(q.x || 1) * 0.44, 0.9) }],
      zones: [
        // The tip's pivot sits high in the tip: about a far pivot, a startle's
        // scale carried the rim locks 9 to 14 units out and tore the coat open.
        { key: "a", site: V(0, -220), pivot: V(0, -165), amp: 4.2, lag: 0.38 },
        { key: "b", site: V(-150, 60), pivot: V(-90, 90), amp: 5.2, lag: 0.52 },
        { key: "c", site: V(150, 60), pivot: V(90, 90), amp: 5.2, lag: 0.6 },
        { key: "d", site: V(0, 230), pivot: V(0, 140), amp: 4.6, lag: 0.7 },
      ],
    },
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
    groom: {
      // High on the crown, up and left toward the light, so the hair is
      // combed down over the face and round the cheeks; a whorl near the
      // middle grew it out on every side like a sea urchin.
      // Not too near the top rim: there the crown stood straight up like a
      // dandelion's spokes and parted over the undercoat's edge.
      whorl: V(-56, -108),
      sinks: [{ at: tip, r: 195, gain: 0.65 }],
      seams: [
        // The crown sweeps over the dome toward the right, shingled.
        { at: V(18, -215), r: 165, gain: 0.34, dir: () => V(0.78, -0.62) },
        { at: V(-110, 150), r: 125, gain: 0.5, dir: () => V(-0.62, 0.78) },
        // The right cheek drapes down and round, as the pointer's wings do.
        { at: V(180, -80), r: 145, gain: 0.4, dir: () => V(0.36, 0.93) },
        { at: V(130, 140), r: 140, gain: 0.4, dir: () => V(-0.34, 0.94) },
      ],
      zones: [
        { key: "a", site: V(20, -230), pivot: V(0, -110), amp: 4.2, lag: 0.38 },
        { key: "b", site: V(-230, -40), pivot: V(-110, -20), amp: 5.2, lag: 0.52 },
        { key: "c", site: V(240, -20), pivot: V(120, -20), amp: 5.2, lag: 0.6 },
        { key: "d", site: V(-200, 250), pivot: V(-120, 150), amp: 4.6, lag: 0.7 },
      ],
    },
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

// Precomputed exact results of the 8-unit 129x129 bounding-box sweep on each
// static form SDF (verified bit-identical against `measure()`).
const PLACED_STATIC: Record<AvatarForm, { center: Vec; bounds: Box }> = {
  point: { center: { x: 426, y: 452 }, bounds: { x0: 264, y0: 200, x1: 784, y1: 808 } },
  talk: { center: { x: 520, y: 460 }, bounds: { x0: 248, y0: 208, x1: 776, y1: 792 } },
}

const placedCache = new Map<AvatarForm, Placed>()

function placed(form: AvatarForm): Placed {
  const hit = placedCache.get(form)
  if (hit) return hit
  const spec = FORMS[form]
  const rad = (spec.angle * Math.PI) / 180
  const { center, bounds } = PLACED_STATIC[form]
  const toLocal = (p: Vec) => mul(rot(sub(p, center), -rad), 1 / spec.scale)
  const toCanvas = (q: Vec) => add(rot(mul(q, spec.scale), rad), center)
  const sdf: Field = (p) => spec.body(toLocal(p)) * spec.scale
  const middle = spec.middle ? toCanvas(spec.middle) : V((bounds.x0 + bounds.x1) / 2, (bounds.y0 + bounds.y1) / 2)
  const result: Placed = { spec, rad, center, sdf, toCanvas, toLocal, bounds, middle }
  placedCache.set(form, result)
  return result
}

// ──────────────────────────────────────────────────────────── tiers ───────

/**
 * How the coat is grown, from how many units of the tile one CSS pixel shows.
 * Every tier grows the same hair, fine needles and hairlines that follow one
 * groom; a smaller avatar gets fewer of them, each about as wide on screen,
 * and eyes that grow until two of them fill most of the face. No tier draws a
 * clump as one fat shape: a painted clump read as a plastic toy, not as fur.
 * Lengths and widths are in tile units.
 */
interface Tier {
  key: string
  /** Units per CSS pixel, snapped to a step. */
  u: number
  eyeScale: number
  /** Hero tiers grow needle guards and draw face hairlines in units; small tiers grow tufts only. */
  band: "hero" | "standard" | "small"
  /** The field: how far in from the outline the rim begins, and how hard rim hair fans out. */
  reach: number
  flare: number
  /** The undercoat's marching-squares cell, inset and simplify tolerance. */
  cell: number
  inset: number
  rdp: number
  /** Under-fuzz: spacing, length, stroke width, opacity. Empty: none. */
  fuzz: number[]
  /** Primary coat needles: spacing, length, root width, depth bands. */
  prim: number[]
  /** The rim's taper fringe: odds and root width. */
  rim: number[]
  /** Guard hairlines: spacing, length, width, opacity, share of S curves. */
  guard: number[]
  /** Outer guards as needles this wide (hero), else 0. */
  needle: number
  /** Crown sheen: odds and width. Empty: none. */
  sheen: number[]
  /** Rim wisps: odds, width, fine width, opacity. Empty: none. */
  wisp: number[]
  /** Socket micro-fuzz per eye: count, needle width, hairline width, length (eye units). Empty: none. */
  socket: number[]
  /** Micro-clumps: cell size and how far a tip is pulled toward its clump's. */
  clump: number[]
  /** Per-hair tone noise. */
  noise: number
  /** How far a hair may reach past the body, in px; 0 for no cap. */
  cap: number
  zones: boolean
  /** The rungs a fill may take (k800 is 0, k200 is 6), and how much of them the light spans. */
  lo: number
  hi: number
  range: number
  /** Face fur: brow and cheek fibers per eye, lid fur columns and rows, whisper strokes on a shut lid, smile-edge fur. */
  face: number[]
}

const LADDER: AvatarTone[] = ["k800", "k700", "k600", "k500", "k400", "k300", "k200", "k100", "k50"]
type TierBase = Omit<Tier, "key" | "u" | "eyeScale">
const STD: Pick<TierBase, "band" | "needle" | "cap" | "zones" | "lo" | "hi" | "range"> = { band: "standard", needle: 0, cap: 0, zones: true, lo: 0, hi: 6, range: 1 }
// Values from .local/avatar-v3/winning-plan.md, section 1.3. The undercoat
// sits well inside the coat (hillclimb round 1): at -10 its smooth edge showed
// as a dark arc behind talk's lit crown on a light page. Round 4: deeper
// still (-18), under a denser H2 rim fringe, so on a white page no line of
// the undercoat's feather shows through the lit flank between rim needles.
// Hero face fur is half as wide as the coat's needles (`faceW`) and grown
// more densely, and the socket's micro-fuzz is many fine spindles: at the
// 260px close-up, wide short face fibers read as painted shards round the
// eyes, not the fine strands of the crown (hillclimb round 4).
const H1: TierBase = { ...STD, band: "hero", reach: 96, flare: 0.44, cell: 7, inset: -18, rdp: 1.8, fuzz: [11, 36, 2.7, 0.6], prim: [7.4, 52, 4.8, 14], rim: [0.6, 2.9], guard: [7.9, 54, 1.42, 0.78, 0.28], needle: 2, sheen: [0.7, 1.2], wisp: [0.72, 0.92, 0.72, 0.48], socket: [104, 1.7, 0.85, 24], clump: [26, 0.18], noise: 0.082, face: [48, 37, 18, 14, 12, 16] }
const H2: TierBase = { ...STD, band: "hero", reach: 98, flare: 0.44, cell: 8, inset: -18, rdp: 2, fuzz: [13.2, 38, 3.5, 0.58], prim: [10.2, 53, 6.4, 10], rim: [0.78, 3.8], guard: [10.8, 55, 1.85, 0.78, 0.24], needle: 2.6, sheen: [0.66, 1.55], wisp: [0.68, 1.25, 1, 0.46], socket: [76, 2.2, 1.05, 23], clump: [30, 0.2], noise: 0.078, face: [36, 28, 13, 10, 8, 12] }
const S1: TierBase = { ...STD, reach: 100, flare: 0.45, cell: 9, inset: -13, rdp: 2.2, fuzz: [20.5, 39, 4, 0.56], prim: [14.5, 53, 7.6, 9], rim: [0.62, 4.6], guard: [17, 55, 2.2, 0.8, 0.2], sheen: [0.6, 1.9], wisp: [0.66, 1.6, 1.3, 0.46], socket: [28, 5, 2.2, 20], clump: [32, 0.22], noise: 0.076, face: [30, 24, 11, 9, 8, 10] }
const S2: TierBase = { ...STD, reach: 102, flare: 0.46, cell: 9, inset: -11, rdp: 2.3, fuzz: [25, 40, 5, 0.56], prim: [17.8, 54, 9.6, 8], rim: [0.58, 5.8], guard: [21, 56, 2.55, 0.8, 0.18], sheen: [0.56, 2.1], wisp: [0.64, 1.95, 1.6, 0.46], socket: [22, 5.2, 2.6, 21], clump: [38, 0.22], noise: 0.074, face: [18, 14, 8, 7, 6, 8] }
const S3: TierBase = { ...STD, reach: 104, flare: 0.47, cell: 11, inset: -9, rdp: 2.5, fuzz: [32, 41, 6.4, 0.54], prim: [23, 54, 12, 7], rim: [0.5, 7.4], guard: [27, 55, 3.4, 0.8, 0.14], sheen: [0.5, 2.8], wisp: [0.58, 2.6, 2.1, 0.47], socket: [14, 6.5, 3.2, 21], clump: [44, 0.22], noise: 0.07, cap: 3, face: [12, 10, 6, 5, 4, 6] }
// 40px (hillclimb round 2): a denser, softer primary coat and rim fringe over
// a feathered undercoat, with fewer, fainter, shorter wisps and guards. With
// the old sparse coat, lone pale whiskers and wiry guards stood out of the gaps
// as scratches on a dark base instead of a plush 92px-like coat. Round 3:
// the under-fuzz packs closer and the light spans 90% of the rungs, so the
// lit flank shows no silver streaks between pale tips and dark gaps.
const S4: TierBase = { ...STD, reach: 106, flare: 0.48, cell: 13, inset: -9, rdp: 2.6, fuzz: [34, 42, 7.4, 0.56], prim: [22, 54, 13.5, 6], rim: [0.66, 8.2], guard: [29, 52, 3.4, 0.66, 0.1], sheen: [0.44, 3.6], wisp: [0.42, 2.6, 2.2, 0.32], socket: [10, 7, 3.8, 21], clump: [50, 0.2], noise: 0.065, cap: 1.6, range: 0.9, face: [8, 6, 5, 4, 3, 5] }
// Small coats: soft overlapping tufts that follow the groom and take their
// root's light, no noise on them (noise on a few bold locks read as
// camouflage). The undercoat sits inside a fringe of rim tufts, so the
// outline is fur; a few pale guards lie on the lit crown only. Short dark
// tufts and wiry guards past a hard outline read as specks and insect legs
// on the 32px cursor (hillclimb round 1). The cursor's tufts are shorter
// and held within 1.25px of the body, over a denser rim fringe: a lone rim
// needle past its neighbours got its own dark edge from the outline filter
// and read as a whisker (hillclimb round 3).
const SMALL = { ...STD, band: "small" as const, flare: 0.42, inset: -6, rdp: 4, fuzz: [], sheen: [], wisp: [], socket: [], cap: 1.25, zones: false }
const X1: TierBase = { ...SMALL, reach: 108, cell: 14, prim: [41, 56, 16.5, 3], rim: [0.85, 14.5], guard: [120, 46, 5, 0.8, 0], clump: [50, 0.14], noise: 0.015, lo: 2, hi: 5, range: 0.72, face: [4, 3, 3, 2, 0, 4] }
const X2: TierBase = { ...SMALL, reach: 110, cell: 14, prim: [41, 62, 19, 3], rim: [0.75, 14], guard: [130, 48, 5.6, 0.8, 0], clump: [54, 0.14], noise: 0, lo: 2, hi: 5, range: 0.65, face: [4, 3, 2, 2, 0, 3] }

// Units per pixel snap to these, so every avatar near a size shares one coat.
const STEPS = [4, 5, 6.4, 8, 10, 12.5, 16, 20, 25, 32, 40]

const tierCache = new Map<number, Tier>()

/** The tier for a drawing: the app icon at any raster size is H1, as is anything 340px and up. */
function tier(unitsPerPixel: number, tile = false): Tier {
  const u = tile || unitsPerPixel <= 2.1 ? 2.1 : unitsPerPixel <= 3.4 ? 3.4 : (STEPS.find((step) => step >= unitsPerPixel) ?? STEPS[STEPS.length - 1])
  const hit = tierCache.get(u)
  if (hit) return hit
  const base = u <= 2.1 ? H1 : u <= 3.4 ? H2 : u <= 5 ? S1 : u <= 10 ? S2 : u <= 12.5 ? S3 : u <= 20 ? S4 : u <= 25 ? X1 : X2
  const result: Tier = { ...base, key: "u" + u, u, eyeScale: clamp(1 + (u - 3.4) * 0.03, 1, 1.8) }
  tierCache.set(u, result)
  return result
}

/** The level a rendered size is called (DESIGN.md, Avatar: levels of detail). The coat itself varies by tier. */
export function avatarLevel(size: number): AvatarLevel {
  return size >= 256 ? "hero" : size >= 40 ? "standard" : "small"
}

type EyeLevel = "hero" | "standard" | "smallA" | "smallB"
const eyeLevel = (size: number, tile: boolean): EyeLevel => (tile || size >= 256 ? "hero" : size >= 40 ? "standard" : size >= 32 ? "smallA" : "smallB")

function eyeCenters(form: AvatarForm, scale: number, spread = 1 + (scale - 1) * 0.62): { l: Vec; r: Vec; scale: number } {
  const { spec } = placed(form)
  // Bigger eyes move apart so they never touch, and toward the body's middle
  // so they stay inside it.
  const x = spec.eye.x * spread
  const y = spec.eye.y + (scale - 1) * spec.eyeDrift
  return { l: V(-x, y), r: V(x, y), scale }
}

// ──────────────────────────────────────────────────────── the groom ───────

/**
 * The groom at canvas point `p`, as nine numbers: the way the hair lies
 * (canvas), the outward normal scaled by how far it tilts (0 on top of the
 * dome, 1 at the outline), the edge depth `e` (0 deep inside to 1 at the
 * outline), the body's distance, the distance to the nearer eye, and the way
 * the hair would lie with no eye to flow round (a shut lid's fur takes it).
 *
 * Distance and normal come from the outline itself (`pts`), softly averaged
 * over the outline points near `p`. The body's own field unions two cones and
 * a triangle, and its gradient flips across a ridge inside each flank of the
 * pointer: hair combed by it parted in a trench down both flanks.
 */
interface BaseGrid {
  x0: number
  y0: number
  nx: number
  ny: number
  /** 13 floats per cell: raw, minD, Nx, Ny, dome, Nlx, Nly, tipKeep, gxV, gyV, wander, qx, qy. */
  base: Float64Array
}

interface Grid {
  x0: number
  y0: number
  nx: number
  ny: number
  data: Float32Array
}
const GRID = 14
const baseGridCache = new Map<AvatarForm, BaseGrid>()
const gridCache = new Map<string, Grid>()

/**
 * Unordered marching-squares edge crossings for `fieldGrid`, avoiding string-key
 * loop stitching while yielding the exact same vertex set as `contourLoops().flat()`.
 */
function contourPointsFast(f: Field, box: Box, cell: number): { px: Float64Array; py: Float64Array; n: number } {
  const nx = Math.ceil((box.x1 - box.x0) / cell)
  const ny = Math.ceil((box.y1 - box.y0) / cell)
  const stride = nx + 1
  const val = new Float64Array(stride * (ny + 1))
  const pTmp = { x: 0, y: 0 }
  for (let j = 0; j <= ny; j++) {
    pTmp.y = box.y0 + j * cell
    const rowOff = j * stride
    for (let i = 0; i <= nx; i++) {
      pTmp.x = box.x0 + i * cell
      val[rowOff + i] = f(pTmp)
    }
  }
  const seen = new Set<number>()
  const xs: number[] = []
  const ys: number[] = []
  const push = (x: number, y: number) => {
    const k = ((Math.round(x * 8) + 32768) << 16) | (Math.round(y * 8) + 32768)
    if (seen.has(k)) return
    seen.add(k)
    xs.push(x)
    ys.push(y)
  }
  for (let j = 0; j < ny; j++) {
    const y0 = box.y0 + j * cell
    const y1 = y0 + cell
    const r0 = j * stride
    const r1 = r0 + stride
    for (let i = 0; i < nx; i++) {
      const v0 = val[r0 + i]
      const v1 = val[r0 + i + 1]
      const v2 = val[r1 + i + 1]
      const v3 = val[r1 + i]
      const b0 = v0 < 0
      const b1 = v1 < 0
      const b2 = v2 < 0
      const b3 = v3 < 0
      if (b0 === b1 && b1 === b2 && b2 === b3) continue
      const x0 = box.x0 + i * cell
      const x1 = x0 + cell
      if (b0 !== b1) push(x0 + cell * (v0 / (v0 - v1)), y0)
      if (b1 !== b2) push(x1, y0 + cell * (v1 / (v1 - v2)))
      if (b2 !== b3) push(x1 - cell * (v2 / (v2 - v3)), y1)
      if (b3 !== b0) push(x0, y1 - cell * (v3 / (v3 - v0)))
    }
  }
  return { px: Float64Array.from(xs), py: Float64Array.from(ys), n: xs.length }
}

/**
 * Tier-independent groom geometry cached once per form so switching between
 * cursor, composer, launcher and hero tiers reuses contour normals, dome,
 * whorl/sink/seam flow and noise instead of recomputing O(N_grid * N_pts).
 */
function baseGrid(form: AvatarForm): BaseGrid {
  const hit = baseGridCache.get(form)
  if (hit) return hit
  const at = placed(form)
  const spec = at.spec
  const gr = spec.groom
  const box = spec.box
  const { px, py, n: nPts } = contourPointsFast(at.sdf, box, 12)
  const nx = Math.ceil((box.x1 - box.x0) / GRID) + 2
  const ny = Math.ceil((box.y1 - box.y0) / GRID) + 2
  const base = new Float64Array(nx * ny * 13)
  const cosR = Math.cos(at.rad)
  const sinR = Math.sin(at.rad)
  const invScale = 1 / spec.scale
  const cx = at.center.x
  const cy = at.center.y
  const gravX = sinR * 0.14
  const gravY = cosR * 0.14
  const qTmp = { x: 0, y: 0 }
  for (let j = 0; j < ny; j++) {
    const gy = box.y0 + j * GRID
    const dyC = gy - cy
    for (let i = 0; i < nx; i++) {
      const gx = box.x0 + i * GRID
      const dxC = gx - cx
      const qx = (dxC * cosR + dyC * sinR) * invScale
      const qy = (-dxC * sinR + dyC * cosR) * invScale
      qTmp.x = qx
      qTmp.y = qy
      const off = (j * nx + i) * 13
      const raw = spec.body(qTmp) * spec.scale
      base[off] = raw
      if (raw > 24) continue
      let min2 = 1e18
      for (let k = 0; k < nPts; k++) {
        const dx = px[k] - gx
        const dy = py[k] - gy
        const d2 = dx * dx + dy * dy
        if (d2 < min2) min2 = d2
      }
      const minD = Math.sqrt(min2)
      const sigma = 10 + 24 * smoothstep(4, 75, minD)
      const cutoff = minD + sigma * 3.5
      const cutoff2 = cutoff * cutoff
      const invSigma = -1 / sigma
      let wx = 0
      let wy = 0
      let ws = 0
      for (let k = 0; k < nPts; k++) {
        const dx = px[k] - gx
        const dy = py[k] - gy
        const d2 = dx * dx + dy * dy
        if (d2 > cutoff2) continue
        const dist = Math.sqrt(d2)
        const w = Math.exp((dist - minD) * invSigma)
        if (dist > 1e-4) {
          const inv = w / dist
          wx += dx * inv
          wy += dy * inv
        }
        ws += w
      }
      const outward = raw < 0 ? 1 : -1
      const wl = Math.sqrt(wx * wx + wy * wy)
      const dome = ws > 1e-6 ? clamp(wl / ws, 0, 1) : 0
      const Nx = wl > 1e-5 ? (wx / wl) * outward : 0
      const Ny = wl > 1e-5 ? (wy / wl) * outward : -1
      const Nlx = Nx * cosR + Ny * sinR
      const Nly = -Nx * sinR + Ny * cosR
      const tipKeep = smoothstep(14, 145, Math.hypot(qx - spec.tip.x, qy - spec.tip.y))
      const gdx = qx - gr.whorl.x
      const gdy = qy - gr.whorl.y
      let gl = Math.sqrt(gdx * gdx + gdy * gdy) || 1
      let gxV = gdx / gl
      let gyV = gdy / gl
      for (let si = 0; si < gr.sinks.length; si++) {
        const s = gr.sinks[si]
        const sx = s.at.x - qx
        const sy = s.at.y - qy
        const sd = Math.sqrt(sx * sx + sy * sy)
        const w = s.gain * smoothstep(s.r, 24, sd)
        if (w > 0) {
          const sl = sd || 1
          gxV += (sx / sl) * w
          gyV += (sy / sl) * w
          gl = Math.sqrt(gxV * gxV + gyV * gyV) || 1
          gxV /= gl
          gyV /= gl
        }
      }
      for (let si = 0; si < gr.seams.length; si++) {
        const s = gr.seams[si]
        const sd = Math.hypot(qx - s.at.x, qy - s.at.y)
        const w = s.gain * smoothstep(s.r, 18, sd)
        if (w > 0) {
          const sdV = s.dir(qTmp)
          gxV += sdV.x * w
          gyV += sdV.y * w
          gl = Math.sqrt(gxV * gxV + gyV * gyV) || 1
          gxV /= gl
          gyV /= gl
        }
      }
      gxV += gravX
      gyV += gravY
      gl = Math.sqrt(gxV * gxV + gyV * gyV) || 1
      gxV /= gl
      gyV /= gl
      const wander = 0.17 * vnoise(qx / 118, qy / 118, spec.seed + 17) + 0.11 * vnoise(qx / 46, qy / 46, spec.seed + 53)
      base[off + 1] = minD
      base[off + 2] = Nx
      base[off + 3] = Ny
      base[off + 4] = dome
      base[off + 5] = Nlx
      base[off + 6] = Nly
      base[off + 7] = tipKeep
      base[off + 8] = gxV
      base[off + 9] = gyV
      base[off + 10] = wander
      base[off + 11] = qx
      base[off + 12] = qy
    }
  }
  const res: BaseGrid = { x0: box.x0, y0: box.y0, nx, ny, base }
  baseGridCache.set(form, res)
  return res
}

/** The groom on a 14-unit grid over the form's box, so a hair costs a lookup. */
function fieldGrid(form: AvatarForm, t: Tier): Grid {
  const key = form + ":" + t.eyeScale + ":" + t.reach + ":" + t.flare
  const hit = gridCache.get(key)
  if (hit) return hit
  const at = placed(form)
  const spec = at.spec
  const bg = baseGrid(form)
  const { nx, ny, base } = bg
  const eyes = eyeCenters(form, t.eyeScale)
  const rx = EYE_RX * eyes.scale
  const ry = EYE_RY * eyes.scale
  const minR = Math.min(rx, ry)
  const invRx = 1 / rx
  const invRy = 1 / ry
  const inv12rx = 1 / (1.2 * rx)
  const inv12ry = 1 / (1.2 * ry)
  const data = new Float32Array(nx * ny * 9)
  const cosR = Math.cos(at.rad)
  const sinR = Math.sin(at.rad)
  const elx = eyes.l.x
  const ely = eyes.l.y
  const erx = eyes.r.x
  const ery = eyes.r.y
  for (let idx = 0, total = nx * ny; idx < total; idx++) {
    const off = idx * 13
    const out = idx * 9
    const raw = base[off]
    if (raw > 24) {
      data[out] = 0
      data[out + 1] = -1
      data[out + 2] = 0
      data[out + 3] = -1
      data[out + 4] = 1
      data[out + 5] = raw
      data[out + 6] = 1e3
      data[out + 7] = 0
      data[out + 8] = -1
      continue
    }
    const minD = base[off + 1]
    const Nx = base[off + 2]
    const Ny = base[off + 3]
    const dome = base[off + 4]
    const Nlx = base[off + 5]
    const Nly = base[off + 6]
    const tipKeep = base[off + 7]
    const bx = base[off + 8]
    const by = base[off + 9]
    const wander = base[off + 10]
    const qx = base[off + 11]
    const qy = base[off + 12]
    const e = smoothstep(-t.reach, -2, raw < 0 ? -minD : minD)
    let gx = bx
    let gy = by
    const dlx = qx - elx
    const dly = qy - ely
    const drx = qx - erx
    const dry = qy - ery
    const eL = (Math.hypot(dlx * invRx, dly * invRy) - 1) * minR
    const eR = (Math.hypot(drx * invRx, dry * invRy) - 1) * minR
    const eye = (eL < eR ? eL : eR) * spec.scale
    const rhoL = Math.hypot(dlx * inv12rx, dly * inv12ry)
    if (rhoL < 2.2) {
      const dl = Math.sqrt(dlx * dlx + dly * dly) || 1
      const nxE = dlx / dl
      const nyE = dly / dl
      const f = smoothstep(2.2, 0.96, rhoL)
      const into = gx * nxE + gy * nyE
      if (into < 0) {
        gx -= nxE * into * f * 1.15
        gy -= nyE * into * f * 1.15
      }
      const sgn = elx < 0 ? -1 : 1
      gx += -nyE * 0.13 * f * sgn
      gy += nxE * 0.13 * f * sgn
      const gl = Math.sqrt(gx * gx + gy * gy) || 1
      gx /= gl
      gy /= gl
    }
    const rhoR = Math.hypot(drx * inv12rx, dry * inv12ry)
    if (rhoR < 2.2) {
      const dl = Math.sqrt(drx * drx + dry * dry) || 1
      const nxE = drx / dl
      const nyE = dry / dl
      const f = smoothstep(2.2, 0.96, rhoR)
      const into = gx * nxE + gy * nyE
      if (into < 0) {
        gx -= nxE * into * f * 1.15
        gy -= nyE * into * f * 1.15
      }
      const sgn = erx < 0 ? -1 : 1
      gx += -nyE * 0.13 * f * sgn
      gy += nxE * 0.13 * f * sgn
      const gl = Math.sqrt(gx * gx + gy * gy) || 1
      gx /= gl
      gy /= gl
    }
    const fan = t.flare * smoothstep(0.08, 1, e) * lerp(0.42, 1, tipKeep) * dome
    const soft = 0.22 * smoothstep(0.35, 1, e) * lerp(0.45, 1, tipKeep) * dome
    const cw = Math.cos(wander)
    const sw = Math.sin(wander)
    const eSoft = smoothstep(0.25, 0.85, e)
    let hx = gx * cw - gy * sw
    let hy = gx * sw + gy * cw
    hx = hx * (1 - fan) + Nlx * fan
    hy = hy * (1 - fan) + Nly * fan
    let hl = Math.sqrt(hx * hx + hy * hy) || 1
    hx /= hl
    hy /= hl
    let gn = hx * Nlx + hy * Nly
    if (gn < soft) {
      hx += Nlx * (soft - gn) * eSoft
      hy += Nly * (soft - gn) * eSoft
      hl = Math.sqrt(hx * hx + hy * hy) || 1
      hx /= hl
      hy /= hl
    }
    const Gx = hx * cosR - hy * sinR
    const Gy = hx * sinR + hy * cosR
    let hbx = bx * cw - by * sw
    let hby = bx * sw + by * cw
    hbx = hbx * (1 - fan) + Nlx * fan
    hby = hby * (1 - fan) + Nly * fan
    hl = Math.sqrt(hbx * hbx + hby * hby) || 1
    hbx /= hl
    hby /= hl
    gn = hbx * Nlx + hby * Nly
    if (gn < soft) {
      hbx += Nlx * (soft - gn) * eSoft
      hby += Nly * (soft - gn) * eSoft
      hl = Math.sqrt(hbx * hbx + hby * hby) || 1
      hbx /= hl
      hby /= hl
    }
    const Bx = hbx * cosR - hby * sinR
    const By = hbx * sinR + hby * cosR
    data[out] = Gx
    data[out + 1] = Gy
    data[out + 2] = Nx * dome
    data[out + 3] = Ny * dome
    data[out + 4] = e
    data[out + 5] = raw
    data[out + 6] = eye
    data[out + 7] = Bx
    data[out + 8] = By
  }
  const grid: Grid = { x0: bg.x0, y0: bg.y0, nx, ny, data }
  gridCache.set(key, grid)
  return grid
}

interface Sample {
  G: Vec
  N: Vec
  e: number
  d: number
  eye: number
  B: Vec
}

function sample(g: Grid, x: number, y: number): Sample {
  const fx = clamp((x - g.x0) / GRID, 0, g.nx - 1.001)
  const fy = clamp((y - g.y0) / GRID, 0, g.ny - 1.001)
  const ix = fx | 0
  const iy = fy | 0
  const tx = fx - ix
  const ty = fy - iy
  const a = (iy * g.nx + ix) * 9
  const b = a + g.nx * 9
  const d = g.data
  const at = (k: number) => (d[a + k] * (1 - tx) + d[a + 9 + k] * tx) * (1 - ty) + (d[b + k] * (1 - tx) + d[b + 9 + k] * tx) * ty
  return { G: norm(V(at(0), at(1))), N: V(at(2), at(3)), e: at(4), d: at(5), eye: at(6), B: norm(V(at(7), at(8))) }
}

// Kajiya–Kay with two lobes: a light above and to the left, a viewer in front.
const norm3 = (x: number, y: number, z: number) => {
  const k = Math.hypot(x, y, z) || 1
  return [x / k, y / k, z / k]
}
const LIGHT = norm3(-0.52, -0.76, 0.44)
const HALF = norm3(LIGHT[0], LIGHT[1], LIGHT[2] + 1)

const LIGHT_X = LIGHT[0]
const LIGHT_Y = LIGHT[1]
const LIGHT_Z = LIGHT[2]
const HALF_X = HALF[0]
const HALF_Y = HALF[1]
const HALF_Z = HALF[2]

/** A hair's light for its direction (tx, ty) on a dome whose normal tilts by (nx, ny): diffuse, a sharp sheen lobe and a broad one. */
function hairLight(tx: number, ty: number, nx: number, ny: number, e: number): { diff: number; s1: number; s2: number } {
  const tilt = Math.pow(e, 0.82)
  const n0 = nx * tilt
  const n1 = ny * tilt
  const n2 = Math.sqrt(Math.max(0, 1 - n0 * n0 - n1 * n1))
  const uzRaw = -(tx * n0 + ty * n1) / Math.max(n2, 0.35)
  const uk = Math.hypot(tx, ty, uzRaw) || 1
  const u0 = tx / uk
  const u1 = ty / uk
  const u2 = uzRaw / uk
  const nl = Math.max(0, n0 * LIGHT_X + n1 * LIGHT_Y + n2 * LIGHT_Z)
  const tl = u0 * LIGHT_X + u1 * LIGHT_Y + u2 * LIGHT_Z
  const lobe = (shift: number, power: number) => {
    const lx = u0 + n0 * shift
    const ly = u1 + n1 * shift
    const lz = u2 + n2 * shift
    const lk = Math.hypot(lx, ly, lz) || 1
    const th = (lx * HALF_X + ly * HALF_Y + lz * HALF_Z) / lk
    return Math.pow(Math.sqrt(Math.max(0, 1 - th * th)), power)
  }
  // Plush fur scatters light between strands, so a hair never goes black:
  // the floor keeps dark craters out of a lit crown.
  const mask = smoothstep(0.3, 0.8, nl)
  const dome = 0.17 + 0.83 * nl
  return { diff: dome * (0.64 + 0.36 * Math.sqrt(Math.max(0, 1 - tl * tl))), s1: lobe(-0.11, 22) * mask, s2: lobe(0.14, 7) * mask }
}

// ───────────────────────────────────────────────────────── the coat ───────

/** A filled path of needles in one tone. */
interface Fill {
  tone: AvatarTone
  d: string
  opacity?: number
}
/** Hairline paths that share one stroke width and opacity, each in its own tone. */
interface Hairs {
  width: number
  opacity: number
  paths: { tone: AvatarTone; d: string }[]
}
type Layer = Fill | Hairs
interface ZoneDrawn {
  key: ZoneKey
  pivot: Vec
  amp: number
  lag: number
  sd: 1 | -1
  paths: Layer[]
}
type Pair2 = [Layer[], Layer[]]
interface Drawn {
  /** The undercoat: the solid shape the hair lies on. */
  under: string
  /** Under-fuzz: short dark hairlines among the roots. */
  back: Layer[]
  zones: ZoneDrawn[]
  /** The static primary coat, band by band, outer roots first. */
  coat: Layer[]
  /** Static guard hairs and the crown sheen. */
  wisps: Layer[]
  /** Eye-local fur, [left eye, right eye]. */
  brow: Pair2
  cheek: Pair2
  lidTop: Pair2
  lidBottom: Pair2
  /** Fur along the lower lid's smile edge, shown with the smile. */
  lidSmile: Pair2
  /** Micro-fuzz in the socket, round the eye's rim and under the brow and cheek. */
  socket: Pair2
  /** A hero's happy cheek light: lit hairlines laid with the groom under the smile crease. Empty below the hero. */
  lift: Pair2
}

/** Hairs by `sort * 16 + rung`: the paths come out in that order. */
type Bucket = Map<number, Hair>
const into = (b: Bucket, key: number, p: number[]) => {
  let h = b.get(key)
  if (!h) b.set(key, (h = new Hair()))
  h.push(p)
}
const sorted = (b: Bucket) =>
  [...b.entries()]
    .filter(([, h]) => h.d)
    .sort((x, y) => x[0] - y[0])
    .map(([k, h]) => ({ tone: LADDER[k % 16], d: h.d }))
const fills = (b: Bucket, opacity?: number): Fill[] => sorted(b).map((g) => (opacity ? { ...g, opacity } : g))
const hairs = (b: Bucket, width: number, opacity: number): Hairs[] => {
  const paths = sorted(b)
  return paths.length ? [{ width, opacity, paths }] : []
}

const drawnCache = new Map<string, Drawn>()
const underCache = new Map<string, string>()

const TILE: Box = { x0: 80, y0: 60, x1: 960, y1: 960 }

/**
 * Grow a form's coat for a tier. Each layer draws roots from a jittered hex
 * lattice of its own, with a stream of its own, so tuning one never
 * reshuffles another. A hair is one streamline step from its root along the
 * groom, then another from its middle, with a little gravity; primary and
 * guard tips lean toward their clump's tip, so the coat breaks into soft
 * locks of separate hairs, and a hair far from its clump's middle sits one
 * rung darker, in the crevice. A hair takes its tone from Kajiya–Kay light at
 * its root. Rim hair joins the zone that sways it by its root, so no hair
 * crosses a seam; near a border either zone may take it.
 */
function draw(form: AvatarForm, t: Tier): Drawn {
  const cacheKey = form + ":" + t.key
  const hit = drawnCache.get(cacheKey)
  if (hit) return hit
  const at = placed(form)
  const { spec } = at
  const eyes = eyeCenters(form, t.eyeScale)
  const grid = fieldGrid(form, t)
  const box = spec.box
  const zero = V(0, 0)
  const tipC = at.toCanvas(spec.tip)
  const creaseC = spec.crease ? at.toCanvas(spec.crease) : null
  const originC = at.toCanvas(spec.origin)
  const maxFar = Math.hypot(box.x1 - box.x0, box.y1 - box.y0) * 0.62
  const sites = t.zones ? spec.groom.zones.map((z) => ({ ...z, site: at.toCanvas(z.site), pivot: at.toCanvas(z.pivot) })) : []
  const lim = t.cap * t.u
  const [cs, pull] = t.clump

  const hero = t.band === "hero"
  const small = t.band === "small"
  const inside = (x: number, y: number, d: number) => d < -24 || (d <= 18 && at.sdf(V(x, y)) <= -2.5)
  const shade = (x: number, y: number, f: Sample, d: Vec, jitter: number, rimLit: boolean) => {
    const L = hairLight(d.x, d.y, f.N.x, f.N.y, f.e)
    const away = Math.max(0, f.N.x * 0.58 + f.N.y * 0.81)
    const toTip = Math.hypot(x - tipC.x, y - tipC.y)
    const fold = creaseC ? 1 - 0.48 * smoothstep(165, 22, Math.hypot(x - creaseC.x, y - creaseC.y)) : 1
    const socket = 1 - 0.26 * smoothstep(40, -2, f.eye)
    // The backlit halo belongs to the guards' and wisps' tips; at 0.2 the
    // primary coat's roots frosted too, and the lit flank went flat and cream
    // (yellow on a light page lost its edge).
    const rim = rimLit ? 0.13 * smoothstep(0.64, 1, f.e) * (1 - 0.86 * away) * lerp(0.55, 1, smoothstep(20, 125, toTip)) : 0
    let v = (0.14 + 0.56 * L.diff + 0.28 * L.s1 + 0.14 * L.s2 + rim) * fold * socket * (0.85 + 0.15 * f.e)
    // The lower right is the shadow side: the rim there turns away by degrees.
    v *= 1 - 0.34 * smoothstep(0.52, 0.96, f.e) * away
    return { v: clamp(lerp(0.5, v + jitter, t.range), 0, 1), s1: L.s1, s2: L.s2, away, toTip }
  }
  /**
   * A fill's rung. The opaque coat stops at k200: k100 and k50 belong to
   * translucent strokes alone (opaque, they frosted the tip). The shadow rim
   * stays k500 or darker, so a light accent keeps its outline on a light page.
   */
  const rung = (v: number, away: number, e: number, top: number) => {
    const i = clamp(Math.round(v * 8), t.lo, Math.min(t.hi, top))
    return away > 0.34 && e > 0.84 ? Math.min(i, 3) : i
  }
  // Micro-clumps: jittered cells, each with a middle a hair's tip leans toward.
  const clumpOf = (x: number, y: number): Vec => {
    const ix = Math.floor(x / cs)
    const iy = Math.floor(y / cs)
    let best = 1e18
    let bx = 0
    let by = 0
    for (let j = iy - 1; j <= iy + 1; j++)
      for (let i = ix - 1; i <= ix + 1; i++) {
        const cx = (i + 0.5 + 0.4 * hash2(i, j, spec.seed + 7)) * cs
        const cy = (j + 0.5 + 0.4 * hash2(i, j, spec.seed + 9)) * cs
        const dx = cx - x
        const dy = cy - y
        const d2 = dx * dx + dy * dy
        if (d2 < best) {
          best = d2
          bx = cx
          by = cy
        }
      }
    return best < 1e18 ? V(bx, by) : zero
  }
  /**
   * One hair from (x, y) along `d`, `L` long: its control, its tip, the
   * middle of an S, and whether it lies in a crevice between clumps. Over the
   * cap, it grows shorter until its tip is within the cap past the body.
   */
  const grow = (x: number, y: number, d: Vec, L: number, curl: number, k: number, e: number) => {
    const root = V(x, y)
    for (let i = 0; ; i++, L *= 0.8) {
      const mid = add(root, mul(d, L * 0.5))
      const fm = sample(grid, mid.x, mid.y)
      let tip = add(mid, V(fm.G.x * L * 0.5, fm.G.y * L * 0.5 + 0.075 * L))
      let crevice = false
      if (k > 0) {
        const c = clumpOf(x, y)
        const fc = sample(grid, c.x, c.y)
        tip = add(tip, mul(sub(add(c, mul(fc.G, L)), tip), k * (1 - 0.6 * e)))
        crevice = len(sub(root, c)) > 0.7 * cs
      }
      if (i < 5 && lim > 0 && at.sdf(tip) > lim) continue
      const side = mul(perp(d), curl * L * 0.34)
      // Through the streamline's middle, bowed by the curl; a bend never hooks.
      const chord = mul(add(root, tip), 0.5)
      let bow = sub(sub(mul(mid, 2), chord), chord)
      if (len(bow) > 0.3 * L) bow = mul(norm(bow), 0.3 * L)
      const c = add(add(chord, bow), side)
      return { c, t: tip, m: add(add(chord, mul(bow, 0.5)), mul(side, 0.4)), s: add(add(root, mul(sub(mid, root), 0.5)), mul(side, 2)), crevice }
    }
  }
  const zoneOf = (x: number, y: number, rnd: () => number) => {
    let a = -1
    let b = -1
    let da = 1e9
    let db = 1e9
    for (let i = 0; i < sites.length; i++) {
      const z = sites[i]
      const d = Math.hypot(x - z.site.x, y - z.site.y)
      if (d < da) {
        b = a
        db = da
        a = i
        da = d
      } else if (d < db) {
        b = i
        db = d
      }
    }
    // A 30-unit band of single hairs from both zones, so two zones that sway
    // apart part like fur, never along a line.
    return db - da < 30 && rnd() < 0.5 * (1 - (db - da) / 30) ? b : a
  }
  const lattice = (sp: number, jitter: number, seed: number, ox: number, oy: number, each: (x: number, y: number, rnd: () => number) => void) => {
    const rnd = mulberry32(spec.seed + seed)
    for (let y = box.y0 + oy * sp, row = 0; y <= box.y1; y += sp * 0.866, row++)
      for (let x = box.x0 + ox * sp + (row & 1) * sp * 0.5; x <= box.x1; x += sp) each(x + (rnd() - 0.5) * sp * jitter, y + (rnd() - 0.5) * sp * jitter, rnd)
  }
  const tipK = (toTip: number) => lerp(0.42, 1, smoothstep(10, 190, toTip))

  // L1, the under-fuzz: short, dark and soft among the roots, shorter at the
  // rim so it never pokes out, and static, so a swaying rim shows fur under it.
  const back: Bucket = new Map()
  if (t.fuzz.length) {
    const [sp, fl] = t.fuzz
    lattice(sp, 0.92, 101, 0, 0, (x, y, rnd) => {
      const f = sample(grid, x, y)
      if (!inside(x, y, f.d) || f.eye < -3) return
      const d = rot(f.G, (rnd() - 0.5) * 0.42)
      const toTip = Math.hypot(x - tipC.x, y - tipC.y)
      const L = fl * (0.58 + 0.42 * f.e) * (0.74 + 0.52 * rnd()) * lerp(0.42, 1, smoothstep(10, 185, toTip)) * lerp(0.45, 1, smoothstep(-3, 30, f.eye)) * lerp(1, 0.58, smoothstep(0.68, 1, f.e))
      const curl = (rnd() - 0.5) * 0.28 + 0.04
      const sh = shade(x, y, f, d, (rnd() - 0.5) * 0.11, false)
      // Root shadow: k500 at most, one rung darker than the coat over it; k400
      // under the lit crown's rim, where a k500 bed showed as a dark ring on a light page.
      const ti = clamp(Math.round((sh.v - 0.11) * 8), Math.max(t.lo, f.e > 0.65 && sh.away < 0.35 ? 2 : 0), sh.away < 0.22 && sh.v > 0.65 && f.e > 0.6 ? 4 : 3)
      const g = grow(x, y, d, L, curl, 0, f.e)
      into(back, ti, hairline(V(x, y), g.c, g.t, zero))
    })
  }

  // L2, the primary coat: needles with a true point, the rim's own taper
  // fringe among them. Static by depth band, outer roots first, so an inner
  // hair's tip lies over its neighbor's root.
  const coat: Bucket = new Map()
  const zFill: Bucket[] = sites.map(() => new Map())
  const zNeedle: Bucket[] = sites.map(() => new Map())
  const zGuard: Bucket[] = sites.map(() => new Map())
  const zLit: Bucket[] = sites.map(() => new Map())
  const zFine: Bucket[] = sites.map(() => new Map())
  const zDark: Bucket[] = sites.map(() => new Map())
  const offOf = (zone: number) => (zone >= 0 ? sites[zone].pivot : zero)
  const bandOf = (x: number, y: number, bands: number) => bands - 1 - Math.min(bands - 1, Math.floor((Math.hypot(x - originC.x, y - originC.y) / maxFar) * bands))
  {
    const [sp, pl, pw, bands] = t.prim
    const [rimOdds, rimW] = t.rim
    // The twins' own stream, so they never reshuffle the coat's.
    const twin = mulberry32(spec.seed + 212)
    lattice(sp, 0.9, 202, 0, 0, (x, y, rnd) => {
      const f = sample(grid, x, y)
      if (!inside(x, y, f.d) || f.eye < -5) return
      // A small coat spends its few tufts on the rim, where they make the
      // outline fur; deep inside, the undercoat's shading does the work.
      if (small && f.e < 0.34 && rnd() < 0.55) return
      const d = rot(f.G, (rnd() - 0.5) * 0.34)
      const toTip = Math.hypot(x - tipC.x, y - tipC.y)
      const tk = tipK(toTip)
      const ek = lerp(0.42, 1, smoothstep(-5, 34, f.eye))
      // A small coat's inner tufts overlap and blanket the undercoat: at half
      // length they were 1px flecks, dark specks on a flat ball at 32px.
      const L = pl * (small ? 0.74 + 0.26 * f.e : 0.5 + 0.5 * f.e) * (0.74 + 0.52 * rnd()) * tk * ek
      // Near an eye a hero's needle thins as fast as it shortens, and a
      // finer twin grows beside it: shortened alone, it was a stubby shard,
      // and the coat round the sockets read as a painted brush texture at a
      // 260px close-up (round 4).
      const W = pw * (0.76 + 0.48 * rnd()) * lerp(0.64, 1, tk) * lerp(hero ? 0.46 : 0.7, 1, ek)
      const curl = (rnd() - 0.5) * 0.24 + 0.04
      const sh = shade(x, y, f, d, (rnd() - 0.5) * t.noise * 2, true)
      const g = grow(x, y, d, L, curl, pull, f.e)
      const ti = Math.max(t.lo, rung(sh.v, sh.away, f.e, 6) - (g.crevice && !small ? 1 : 0))
      const zone = sites.length && f.e > 0.72 ? zoneOf(x, y, rnd) : -1
      const off = offOf(zone)
      const target = zone >= 0 ? zFill[zone] : coat
      const band = zone >= 0 ? 0 : bandOf(x, y, bands)
      into(target, band * 16 + ti, needle(V(x, y), g.c, g.t, W, off))
      if (hero && ek < 0.88) {
        const r2 = add(V(x, y), mul(perp(d), sp * (0.28 + 0.16 * twin()) * (twin() < 0.5 ? -1 : 1)))
        const g3 = grow(r2.x, r2.y, rot(d, (twin() - 0.5) * 0.36), L * (0.8 + 0.4 * twin()), curl, pull, f.e)
        into(target, band * 16 + clamp(ti + (twin() < 0.45 ? 1 : 0), t.lo, t.hi), needle(r2, g3.c, g3.t, W * 0.8, off))
      }
      // The rim's taper fringe, a little up the shaft: feathered, so the
      // silhouette is hair and never a contour shelf.
      const odds = smoothstep(0.58, 0.96, f.e) * rimOdds
      if (odds > 0 && f.eye > 16 && rnd() < odds) {
        const rd = rot(d, (rnd() - 0.5) * 0.32)
        const rL = L * 1.06 * (0.84 + 0.34 * rnd())
        const rw = rimW * (0.78 + 0.44 * rnd()) * lerp(0.68, 1, tk)
        const lit = Math.max(0, -(f.N.x * 0.56 + f.N.y * 0.82))
        const o = 0.04 + 0.22 * rnd()
        // On the lit rim a third of the fringe goes a rung brighter and a
        // quarter a rung deeper, so pale tips lie over saturated roots: all
        // stepped up, the flank frosted into one flat cream band.
        const step = lit > 0.45 && rnd() < 0.32 ? 1 : lit > 0.25 && rnd() < 0.28 ? -1 : 0
        const ri = sh.away > 0.32 ? clamp(ti, Math.max(1, t.lo), 3) : clamp(ti + step, Math.max(2, t.lo), Math.min(6, t.hi))
        const r0 = add(V(x, y), mul(d, L * o))
        const g2 = grow(r0.x, r0.y, rd, rL, curl * 1.18, pull, f.e)
        into(target, band * 16 + ri, needle(r0, g2.c, g2.t, rw, off))
      }
    })
  }

  // L3 to L5: guard hairs (needles on the hero's outer coat), the crown's
  // sheen and the rim's backlit wisps, from one lattice.
  const needles: Bucket = new Map()
  const guards: Bucket = new Map()
  const sheen: Bucket = new Map()
  {
    const [sp, gl, , , sShare] = t.guard
    lattice(sp, 0.94, 303, 0.4, 0.35, (x, y, rnd) => {
      const f = sample(grid, x, y)
      if (!inside(x, y, f.d) || f.eye < -2) return
      const d = rot(f.G, (rnd() - 0.5) * 0.32)
      const toTip = Math.hypot(x - tipC.x, y - tipC.y)
      const tk = tipK(toTip)
      const L = gl * (0.5 + 0.5 * f.e) * (0.74 + 0.52 * rnd()) * tk * lerp(0.44, 1, smoothstep(-2, 32, f.eye))
      const curl = (rnd() - 0.5) * 0.24 + 0.04
      const sh = shade(x, y, f, d, (rnd() - 0.5) * t.noise * 2.1, true)
      const sRoll = rnd()
      const wRoll = rnd()
      // A guard starts 18% up the shaft and a rung brighter than its root: light from root to tip.
      // A small coat's guards are a few pale strands on the lit side, inside
      // the outline: on the shadow side or past the rim they read as specks and legs.
      if (small && (sh.away > 0.3 || f.e > 0.82)) return
      const r0 = add(V(x, y), mul(d, L * 0.18))
      const g = grow(r0.x, r0.y, d, L * 0.84, curl, pull, f.e)
      const lo = Math.max(t.lo, small || (f.e > 0.68 && sh.away < 0.35) ? 3 : 1)
      let gi = clamp(Math.round((sh.v + 0.065) * 8) - (g.crevice && !small ? 1 : 0), lo, Math.min(6, t.hi))
      if (sh.away > 0.34 && f.e > 0.84) gi = Math.min(gi, 3)
      else if (toTip < 92) gi = Math.min(gi, 5)
      const zone = sites.length && f.e > 0.72 ? zoneOf(x, y, rnd) : -1
      const off = offOf(zone)
      if (t.needle && f.e > 0.6) into(zone >= 0 ? zNeedle[zone] : needles, gi, needle(r0, g.c, g.t, t.needle * (0.8 + 0.4 * wRoll), off))
      else into(zone >= 0 ? zGuard[zone] : guards, (zone >= 0 ? 0 : bandOf(x, y, 4)) * 16 + gi, sRoll < sShare ? hairline(r0, g.s, g.t, off, g.m) : hairline(r0, g.c, g.t, off))

      // L4, the crown's sheen (Kajiya–Kay): fine pale hairs along the lit
      // ridge, never on a swirl, a zone, the tip, the rim or beside an eye.
      if (t.sheen.length) {
        const odds = smoothstep(0.12, 0.45, Math.max(sh.s1, 0.8 * sh.s2)) * t.sheen[0]
        if (odds > 0 && zone < 0 && f.eye > 40 && toTip > 110 && f.e < 0.88 && sh.away < 0.42 && Math.abs(curl) <= 0.12 && rnd() < odds) {
          const s0 = add(V(x, y), mul(d, L * 0.22))
          const g3 = grow(s0.x, s0.y, rot(d, (rnd() - 0.5) * 0.16), L * (0.55 + 0.17 * rnd()), curl * 0.82, 0, f.e)
          into(sheen, sh.s1 > 0.6 ? 7 : sh.s1 > 0.32 ? 6 : 5, hairline(s0, g3.c, g3.t, zero))
        }
      }
      // L5, backlit wisps off the rim, leaning a little out. Lit ones are
      // pale (k100 at most, so a halo never washes out a light page); on the
      // shadow side they are k600.
      if (t.wisp.length && sites.length && f.e > 0.62 && f.eye > 16 && rnd() < smoothstep(0.62, 0.98, f.e) * t.wisp[0]) {
        // Lean out a little and drift in soft micro-locks with the coat: a
        // wide scatter and no clump read as static frizz at macro zoom.
        const wd = rot(norm(add(d, mul(f.N, 0.08))), (rnd() - 0.5) * 0.24)
        const wL = L * (0.82 + 0.3 * rnd())
        const wc = curl * 1.3 + (rnd() - 0.5) * 0.12
        const w0 = add(V(x, y), mul(d, L * (0.08 + 0.26 * rnd())))
        const lit = Math.max(0, -(f.N.x * 0.56 + f.N.y * 0.82))
        const z = zone >= 0 ? zone : zoneOf(x, y, rnd)
        const dark = sh.away > 0.35
        const g4 = grow(w0.x, w0.y, wd, wL * (dark ? 0.86 : 1), wc, pull * 0.45, f.e)
        const p = rnd() < 0.48 && !dark ? hairline(w0, g4.s, g4.t, sites[z].pivot, g4.m) : hairline(w0, g4.c, g4.t, sites[z].pivot)
        if (dark) into(zDark[z], 2, p)
        else if (hero && lit > 0.55 && toTip > 54 && rnd() < 0.45) into(zFine[z], 7, p)
        else {
          // Across the coat from the lit top left to the shadow: k100 to k400.
          const across = clamp(((x - 160) * 680 + (y - 120) * 740) / (680 * 680 + 740 * 740), 0, 1)
          // From 40px down a lit wisp stops at k200: a k100 one stood alone off the rim as a pale whisker.
          into(zLit[z], Math.min(toTip < 92 ? 5 : t.u >= 12.5 ? 6 : 7, across < 0.25 ? 7 : across < 0.55 ? 6 : across < 0.8 ? 5 : 4), p)
        }
      }
    })
  }

  const [, , gw, gop] = t.guard
  const zones: ZoneDrawn[] = sites.map((z, i) => ({
    key: z.key,
    pivot: z.pivot,
    amp: z.amp,
    lag: z.lag,
    sd: z.site.x - z.pivot.x < 0 ? -1 : 1,
    paths: [
      ...fills(zFill[i]),
      ...fills(zNeedle[i], 0.8),
      ...hairs(zGuard[i], gw, gop),
      ...(t.wisp.length ? [...hairs(zLit[i], t.wisp[1], t.wisp[3]), ...hairs(zFine[i], t.wisp[2], 0.4), ...hairs(zDark[i], t.wisp[1] * 1.1, 0.55)] : []),
    ],
  }))
  const uKey = `${form}:${t.cell}:${t.inset}:${t.rdp}:${t.band}`
  let under = underCache.get(uKey)
  if (!under) {
    under = smoothPath(
      contourLoops(at.sdf, box, t.cell, t.inset).map((loop) => simplifyLoop(loop, t.rdp, t.band === "small" ? 3 : Math.max(2, Math.round(28 / t.cell)))),
      (v) => Math.round(v).toString(),
    )
    underCache.set(uKey, under)
  }

  // ── The face's fur, in each eye's own frame (EYE_RX is 45 units).
  const scaleE = eyes.scale * spec.scale
  const px = scaleE / t.u
  // A lid, a brow and a cheek have the coat's grain: never finer or flatter than the coat beside them.
  // A hero's face fibers are half the coat's needle width and grown denser
  // (H1, H2 `face`): at 0.75 they were stubby shards a few times as long as
  // wide, a painted brush texture round the eyes at a 260px close-up.
  const faceW = (t.prim[2] * (hero ? 0.5 : 0.75)) / scaleE
  const faceHair = t.guard[2] / scaleE
  const fineHair = (units: number, pixels: number) => (hero ? units : pixels / px)
  // Fine coats lap the collar over the rim, so the eye sits in the fur; a
  // small coat keeps it outside, where a tuft would eat a small eye.
  const lap = hero ? 1 : t.band === "standard" ? 0.7 : 0
  const edgeTop = (x: number) => -62 + 14 * (x / 82) ** 2
  const edgeBot = (x: number) => 60 + 12 * (x / 82) ** 2
  const [browN, cheekN, cols, rows, whisperN, smileN] = t.face
  /** Face fur takes the coat's own light where it lies, darkened toward the socket by `k`. */
  const faceValue = (q: Vec, d: Vec, k: number, jitter: number) => {
    const p = at.toCanvas(q)
    const f = sample(grid, p.x, p.y)
    const dc = rot(d, at.rad)
    const L = hairLight(dc.x, dc.y, f.N.x, f.N.y, f.e)
    return clamp(lerp(0.5, (0.14 + 0.56 * L.diff + 0.28 * L.s1 + 0.14 * L.s2) * k * (0.85 + 0.15 * f.e) + jitter, t.range), 0, 1)
  }
  const faceRung = (v: number, lo: number, hi: number) => clamp(Math.round(v * 8), Math.max(lo, t.lo), Math.min(hi, t.hi))
  /** The groom where a form point lies, in the form's frame; `bare` ignores the eyes (a shut lid lies over one). */
  const groomLocal = (q: Vec, bare: boolean) => {
    const p = at.toCanvas(q)
    const f = sample(grid, p.x, p.y)
    return rot(bare ? f.B : f.G, -at.rad)
  }
  interface Face {
    fills: Bucket
    hairs: Bucket
    fringe: Bucket
    whisper: Bucket
    down: Bucket
  }
  const newFace = (): Face => ({ fills: new Map(), hairs: new Map(), fringe: new Map(), whisper: new Map(), down: new Map() })
  // The down lies under the lid's fibers, as the coat's under-fuzz lies under its needles.
  const faceLayers = (f: Face, extra: Layer[] = []): Layer[] => [...hairs(f.down, faceHair * 1.5, 0.72), ...fills(f.fills), ...hairs(f.hairs, faceHair, 0.6), ...extra]
  type Fits = (p: number[]) => boolean
  const every = (test: (x: number, y: number) => boolean): Fits => (p) => {
    for (let i = 0; i < p.length; i += 2) if (!test(p[i], p[i + 1])) return false
    return true
  }
  // A lid's fur never crosses its edge: past it, the fur's tips stood on the
  // white as a comb of dark teeth on a tilted lid (oops).
  const fitsTop = every((x, y) => y <= edgeTop(x) - 2)
  const fitsBottom = every((x, y) => y >= edgeBot(x) + 2)
  /**
   * A face fiber: a needle from `root` along `dir` and, with `pair`, beside it
   * a hairline a rung lighter, turned by `turn`. If it does not fit, it grows
   * shorter, and after four tries it is left out.
   */
  const fiber = (face: Face, root: Vec, dir: Vec, L: number, W: number, bend: number, ti: number, turn: number, o: Vec, fits?: Fits, pair = t.band !== "small") => {
    for (let k = 0; k < 4; k++, L *= 0.72) {
      const across = perp(dir)
      const p = needle(root, add(add(root, mul(dir, L * 0.52)), mul(across, bend)), add(root, mul(dir, L)), W, o)
      if (fits && !fits(p)) continue
      into(face.fills, ti, p)
      if (!pair) return
      const hd = rot(dir, turn)
      const h0 = add(root, mul(across, W * 0.3))
      const h = hairline(h0, add(add(h0, mul(hd, L * 0.55)), mul(perp(hd), bend * 1.2)), add(h0, mul(hd, L * 1.08)), o)
      if (!fits || fits(h)) into(face.hairs, Math.min(ti + 1, 6), h)
      return
    }
  }
  const empty = (): Pair2 => [[], []]
  const brow = empty()
  const cheek = empty()
  const lidTop = empty()
  const lidBottom = empty()
  const lidSmile = empty()
  const socket = empty()
  const lift = empty()
  ;[-1, 1].forEach((side, i) => {
    const E = i ? eyes.r : eyes.l
    const toForm = (local: Vec) => add(E, mul(local, eyes.scale))

    // The collar: one ring of fur round the eye. The brow follows the top lid
    // and sweeps up the inner side, out over the top and down the outer side;
    // the cheek falls down and out and cradles the lower rim. Together they
    // cover the white's rim and a shut lid's outline, so neither reads as a disc.
    const rb = mulberry32(spec.seed + 6 + i * 101)
    const collar = (from: number, to: number, count: number, offY: number, falls: boolean): Layer[] => {
      const face = newFace()
      for (let k = 0; k < count; k++) {
        const u = (k + 0.25 + 0.5 * rb()) / count
        const th = (lerp(from, to, u) * Math.PI) / 180
        // The ends of the ring lean out of the eye: a brow tilted for worry
        // swung its lowest fibers across the white (oops, round 3 review).
        const end = smoothstep(0.55, 0.95, Math.abs(2 * u - 1))
        // Close on the rim, so the fur kisses the white's contact shadow; on a
        // fine coat every third fiber roots further out and leans with the
        // coat, so the collar knits into it. All on one band, the collar was a
        // crisp circle round a squint (think, round 2 review).
        const outer = lap > 0 && k % 3 === 1
        const rho = lap ? (outer ? 1.16 + 0.2 * rb() : 1.05 + 0.08 * rb()) : 1.18 + 0.08 * rb()
        const root = V(Math.cos(th) * EYE_RX * rho, Math.sin(th) * EYE_RY * rho)
        const out = norm(V(Math.cos(th) / EYE_RX, Math.sin(th) / EYE_RY))
        // The cheek cradles the lower rim toward the outer corner, then down;
        // the rim's pull fades up the sides, or it turned the cheek's hair up.
        const sweep = falls ? norm(add(mul(perp(out), -side * 0.65 * Math.pow(Math.max(0, Math.sin(th)), 0.6)), V(side * 0.25, 0.45))) : mul(perp(out), side)
        const along = norm(add(sweep, mul(out, lap ? 0.14 * lap : -(falls ? 0.15 : 0.3))))
        // At the corners, where brow meets cheek, a fiber lies out and down
        // with the coat. Every fiber leans a little with the coat's own groom:
        // fine hair laid only round the rim crossed itself between the eyes
        // as a scribble.
        const rim = norm(add(mul(along, 1 - end), mul(norm(add(out, V(0, falls ? 1.1 : 0.6))), end)))
        const dir = norm(add(mul(rim, outer ? 0.4 : 0.65), mul(groomLocal(toForm(root), false), outer ? 0.6 : 0.35)))
        const L = ((falls ? 16 : 22) + 12 * rb()) * (1 - 0.45 * end)
        const W = faceW * (0.8 + 0.4 * rb())
        // The coat's own value, a little darker; an end fiber that leans out
        // stays mid-tone, or it read as a stray pale hook.
        const ti = faceRung(faceValue(toForm(root), dir, (0.84 + 0.12 * rb()) * (1 - 0.2 * end), 0), 2, end > 0.3 ? 4 : 5)
        fiber(face, root, dir, L, W, (rb() - 0.5) * 4, ti, (rb() - 0.5) * 0.16, V(0, offY))
      }
      return faceLayers(face)
    }
    // The brow keeps to the upper half and the cheek reaches up to meet it at
    // the corners: a brow that ran down past the eye's middle rotated into the
    // white when a pose tilted it.
    brow[i] = collar(190, 350, browN, -69.6, false)
    cheek[i] = collar(8, 172, cheekN, 65, true)

    // Lid fur: a patch of coat that covers the whole lid, laid the way the
    // coat lies where the lid sits when shut, lit as the coat is lit and a
    // little darker toward the lash. Its tips stop 2 units short of the edge.
    const rl = mulberry32(spec.seed + 7 + i * 101)
    // A hairline from a root along d, bowed sideways at its middle.
    const strand = (root: Vec, d: Vec, L: number, bend: number) => hairline(root, add(add(root, mul(d, L * 0.5)), mul(perp(d), bend)), add(root, mul(d, L)), zero)
    // A fringe hair shortens until it fits, or is not drawn.
    const fringeOf = (face: Face, root: Vec, d: Vec, L: number, bend: number, ti: number, fits: Fits) => {
      for (let k = 0; k < 4; k++, L *= 0.7) {
        const h = strand(root, d, L, bend)
        if (fits(h)) return void into(face.fringe, ti, h)
      }
    }
    const sx = 96 / cols
    const sy = (lap ? 150 : 130) / rows
    const lid = (face: Face, y0: number, y1: number, shutDy: number, extent: (y: number) => number, room: (x: number, y: number, d: Vec) => number, shadeAt: (x: number, y: number) => number, fits: Fits) => {
      for (let y = y0, row = 0; y <= y1; y += sy, row++) {
        const half = extent(y)
        if (half <= 0) continue
        for (let x = -half + ((row % 2) * sx) / 2 + (rl() - 0.5) * sx * 0.4; x <= half; x += sx * (0.85 + 0.3 * rl())) {
          const root = V(x, y + (rl() - 0.5) * sy * 0.5)
          const q = toForm(V(root.x, root.y + shutDy))
          // Toward the eye's rim the lid's fur turns to lie as the coat round
          // the eye lies, so a shut lid shows no ring where the grain breaks.
          const rimT = smoothstep(0.75, 1.1, Math.hypot(root.x / EYE_RX, (root.y + shutDy) / EYE_RY))
          const d = rimT > 0 ? norm(add(mul(groomLocal(q, true), 1 - rimT), mul(groomLocal(q, false), rimT))) : groomLocal(q, true)
          const L = Math.min(72, sy * (2.2 + 0.6 * rl()), room(root.x, root.y, d))
          const W = faceW * (0.8 + 0.4 * rl())
          const ti = faceRung(faceValue(q, d, shadeAt(root.x, root.y), (rl() - 0.5) * 0.14), 1, 6)
          const bend = (rl() - 0.5) * 5
          const turn = (rl() - 0.5) * 0.3
          // A hairline beside each needle from 71px up: with needles alone, a
          // shut lid's gradient showed between them as a smooth disc. Below,
          // the hairline is under a third of a pixel and only costs bytes.
          if (L >= 4) fiber(face, root, d, L, W, bend, ti, turn, zero, fits, t.u <= 10)
        }
      }
    }
    /**
     * Down: short hairlines packed between a lid's fibers, laid as they are
     * and lit as the coat is, so the lid's smooth fill shows only as depth
     * between hairs. A raised lower lid with fibers alone was a flat plastic
     * oval with a few coarse strands on it (greet and think, round 2 review).
     * Not at 64px and under: there a hairline is a tenth of a pixel, and the
     * down cost 5 to 6 KB a drawing for no visible change.
     */
    const step = sx * (hero ? 0.6 : 0.68)
    const down = (face: Face, y0: number, y1: number, shutDy: number, extent: (y: number) => number, room: (x: number, y: number, d: Vec) => number, shadeAt: (x: number, y: number) => number, fits: Fits) => {
      if (!lap || t.u > 10) return
      for (let y = y0, row = 0; y <= y1; y += step * 0.78, row++) {
        const half = extent(y)
        if (half <= 0) continue
        for (let x = -half + ((row % 2) * step) / 2 + (rl() - 0.5) * step * 0.6; x <= half; x += step * (0.8 + 0.4 * rl())) {
          const root = V(x, y + (rl() - 0.5) * step * 0.7)
          const q = toForm(V(root.x, root.y + shutDy))
          const rimT = smoothstep(0.75, 1.1, Math.hypot(root.x / EYE_RX, (root.y + shutDy) / EYE_RY))
          const g = rimT > 0 ? norm(add(mul(groomLocal(q, true), 1 - rimT), mul(groomLocal(q, false), rimT))) : groomLocal(q, true)
          const d = rot(g, (rl() - 0.5) * 0.46)
          const L = Math.min(step * (2.1 + 1.3 * rl()), room(root.x, root.y, d))
          if (L < 3) continue
          const bend = (rl() - 0.5) * L * 0.22
          const h = strand(root, d, L, bend)
          if (fits(h)) into(face.down, faceRung(faceValue(q, d, shadeAt(root.x, root.y), (rl() - 0.5) * 0.36), 1, 6), h)
        }
      }
    }
    // Where the shut eye's ellipse falls on the lid (it lands LID_TRAVEL lower), with room to spare.
    const shutHalf = (y: number, dy: number) => {
      const r = (y + dy) / EYE_RY
      return Math.abs(r) < 1.15 ? EYE_RX * Math.sqrt(Math.max(0, 1 - Math.min(1, r * r))) + 18 : 0
    }
    const top = newFace()
    lid(
      top,
      -214,
      -62,
      LID_TRAVEL,
      // Wide enough that a lid tilted 17 degrees still covers both corners;
      // a shut lid's patch ends raggedly past the rim, never on a circle.
      (y) => (y > -105 ? 62 : shutHalf(y, LID_TRAVEL) + 3 + 8 * rl()),
      (x, y, d) => (d.y > 0.05 ? (edgeTop(x) - 2 - faceW / 2 - y) / d.y : 72),
      // A shut lid takes the coat's own value, a shade darker at its rim as
      // the socket's coat is: darkened further, it read as a bald disc.
      // At the hero close-up the patch's lighter middle read as a halo round a
      // sleep crease (round 4 review): there it starts at the socket's value.
      (x, y) => lerp(hero ? 0.9 : 0.98, 0.86, smoothstep(0.6, 1.1, Math.hypot(x / EYE_RX, (y + LID_TRAVEL) / EYE_RY))),
      fitsTop,
    )
    // The fringe: whisper-fine hairlines a rung lighter, rooted just above the
    // edge and laid along it, past both corners so a tilted lid has fur
    // through them. No fringe fill: a dark one was the comb on oops.
    for (let x = -72 + rl() * sx; lap && x <= 72; x += sx * (0.7 + 0.3 * rl())) {
      const y = edgeTop(x) - 4 - 6 * rl()
      const q = toForm(V(x, y + LID_TRAVEL))
      const d = norm(add(groomLocal(q, true), V(0, 0.35)))
      const ti = Math.min(6, Math.max(2, faceRung(faceValue(q, d, 0.86, (rl() - 0.5) * 0.1), 1, 5) + 1))
      fringeOf(top, V(x, y), d, 14 + 8 * rl(), (rl() - 0.5) * 3, ti, fitsTop)
    }
    // Over a shut lid, a few hairlines laid as arcs parallel to its dome and
    // bent by the coat's groom there, so the crease's ink lands in fur.
    for (let k = 0; k < whisperN; k++) {
      const y = -150 + (80 * (k + rl())) / whisperN
      const x0 = (rl() - 0.5) * 2 * Math.max(10, shutHalf(y, LID_TRAVEL) - 22)
      const q = toForm(V(x0, y + LID_TRAVEL))
      const g = groomLocal(q, true)
      const L = 22 + 12 * rl()
      const xa = x0 - L / 2
      const xb = x0 + L / 2
      // A copy of the edge's curve through (x0, y), turned a little with the groom.
      const yAt = (x: number) => y + 14 * ((x / 82) ** 2 - (x0 / 82) ** 2)
      const lean = clamp(g.y / Math.max(0.2, Math.abs(g.x)), -0.4, 0.4) * L * 0.25 * Math.sign(g.x || 1)
      const a = V(xa, yAt(xa) - lean)
      const b = V(xb, yAt(xb) + lean)
      const c = V(x0, (a.y + b.y) / 2 - 7 * (L / 82) ** 2)
      const h = hairline(a, c, b, zero)
      const ti = Math.min(6, faceRung(faceValue(q, g, 0.9, 0), 1, 5) + 1)
      if (fitsTop(h)) into(top.whisper, ti, h)
    }
    lidTop[i] = faceLayers(top, [...hairs(top.fringe, fineHair(1.1, 0.32), 0.55), ...hairs(top.whisper, fineHair(0.9, 0.3), 0.45)])
    const bottom = newFace()
    lid(
      bottom,
      63,
      150,
      -48,
      (y) => (y < 92 ? 52 : shutHalf(y, -60)),
      // Fur reaches the edge (it grows shorter until it fits): roots held 3
      // units back left the raised lid a bare slab under its edge.
      (x, y, d) => (y < edgeBot(x) - 1 ? 0 : d.y < -0.05 ? (y - edgeBot(x) - 2 - faceW / 2) / -d.y : 72),
      (_x, y) => lerp(0.84, 0.95, smoothstep(60, 120, y)),
      fitsBottom,
    )
    down(
      bottom,
      61,
      124,
      -48,
      (y) => (y < 92 ? 56 : shutHalf(y, -60)),
      (x, y, d) => (y < edgeBot(x) + 1 ? 0 : d.y < -0.05 ? (y - edgeBot(x) - 2) / -d.y : 72),
      (x, y) => lerp(1.02, 0.84, smoothstep(edgeBot(x), edgeBot(x) + 46, y)),
      fitsBottom,
    )
    // The lower lid's fringe mirrors the top one's: whisper-fine hairlines
    // rooted just under the edge and laid along it, so a raised cheek ends
    // in fur, never a plastic visor's hard arc.
    for (let x = -72 + rl() * sx; lap && x <= 72; x += sx * (hero ? 1 : 1.4) * (0.75 + 0.3 * rl())) {
      const y = edgeBot(x) + 4 + 6 * rl()
      const q = toForm(V(x, y - 48))
      const d = norm(add(groomLocal(q, true), V(0, -0.35)))
      const ti = Math.min(6, Math.max(2, faceRung(faceValue(q, d, 0.88, (rl() - 0.5) * 0.1), 1, 5) + 1))
      fringeOf(bottom, V(x, y), d, 12 + 8 * rl(), (rl() - 0.5) * 3, ti, fitsBottom)
    }
    lidBottom[i] = faceLayers(bottom, hairs(bottom.fringe, fineHair(1.1, 0.32), 0.55))
    // The smile's own fur: one row along the arched edge, down to where the
    // relaxed lid's fur begins, faded in with the smile. Wider than the lid's
    // own fibers: one row has to hide the smile's whole arch.
    const smileCy = smileCyOf(t.u)
    const smileEdge = (x: number) => (72 + smileCy) / 2 + ((72 - smileCy) / 2) * (x / 82) ** 2
    const smile = newFace()
    // A second, staggered row under the first on a fine coat, wider across
    // and laid a little along the arch: one row left the raised cheek a flat slab.
    for (let row = 0; row < (lap ? 2 : 1); row++) {
      const count = row ? Math.round(smileN * 0.8) : smileN
      const span = row ? 120 : 96
      for (let k = 0; k < count; k++) {
        const x = -span / 2 + (span * (k + 0.25 + 0.5 * rl() + row * 0.5)) / count
        const y = smileEdge(x) + 2 + 2 * rl() + row * 8
        const q = toForm(V(x, y - 48))
        const d = norm(add(groomLocal(q, true), V(row ? x / 160 : 0, 1.2)))
        fiber(smile, V(x, y), d, Math.max(10, edgeBot(x) + 8 + row * 6 - y), faceW * (row ? 0.9 + 0.5 * rl() : 1.1 + 0.6 * rl()), (rl() - 0.5) * 3, faceRung(faceValue(q, d, row ? 0.88 : 0.84, (rl() - 0.5) * 0.12), 1, 6), (rl() - 0.5) * 0.3, zero, undefined, false)
      }
    }
    // Whisper-fine hairlines laid along the smile's arch, so a cheek pushed
    // up into a smile ends in soft fur across the iris, not a crisp slab.
    const fitsSmile = every((x, y) => y >= smileEdge(x) + 1.5)
    down(
      smile,
      (72 + smileCy) / 2,
      96,
      -48,
      () => 66,
      (x, y, d) => (y < smileEdge(x) + 1.5 ? 0 : d.y < -0.05 ? (y - smileEdge(x) - 2) / -d.y : 72),
      (x, y) => lerp(1.02, 0.86, smoothstep(smileEdge(x), smileEdge(x) + 40, y)),
      fitsSmile,
    )
    for (let x = -70 + rl() * sx; lap && x <= 70; x += sx * (hero ? 1 : 1.4) * (0.75 + 0.3 * rl())) {
      const y = smileEdge(x) + 3 + 5 * rl()
      const q = toForm(V(x, y - 48))
      const g = groomLocal(q, true)
      const along = mul(norm(V(1, ((72 - smileCy) * x) / 82 ** 2)), Math.sign(g.x || side))
      const d = norm(add(add(mul(along, 0.8), mul(g, 0.45)), V(0, -0.12)))
      const ti = Math.min(6, Math.max(2, faceRung(faceValue(q, d, 0.9, (rl() - 0.5) * 0.1), 1, 5) + 1))
      fringeOf(smile, V(x, y), d, 13 + 8 * rl(), (rl() - 0.5) * 3, ti, fitsSmile)
      // A lash of down rooted under the arch and leaning up over it, so the
      // raised lid's edge is broken by fur tips, never one crisp arc across
      // the iris. Pale and faint: dark tips on the white read as a comb.
      const up = norm(add(mul(along, 0.7), V(0, -0.62)))
      const r0 = V(x + (rl() - 0.5) * sx * 0.5, smileEdge(x) + 2.5 + 4 * rl())
      const cL = 7 + 6 * rl()
      const tipC = add(r0, mul(up, cL))
      if (tipC.y >= smileEdge(tipC.x) - 4.5) into(smile.whisper, Math.min(6, ti + 1), strand(r0, up, cL, (rl() - 0.5) * 2))
    }
    lidSmile[i] = faceLayers(smile, [...hairs(smile.fringe, fineHair(1.1, 0.32), 0.55), ...hairs(smile.whisper, fineHair(0.8, 0.28), 0.42)])

    // A happy cheek catches the light as strands: a band of down under the
    // smile crease, laid with the coat's own grain and lit above it, so only
    // hair is lighter and the gaps between stay coat. A gradient crescent,
    // however soft, showed as a smooth pale oval over the fur (round 4). Last
    // of this eye's draws from `rl`, so no other fur moves.
    const lit = newFace()
    down(lit, 12, 24, 0, (y) => 25 - (y - 12) * 0.4, () => 13, () => 1.22, () => true)
    lift[i] = faceLayers(lit)

    // L6, the socket's micro-fuzz: a ring of fine fur just outside the rim,
    // under the brow and cheek, so a lifted brow or a pushed cheek never
    // shows a gap at the eye's edge.
    if (t.socket.length) {
      const [n, sw, shw, sl] = t.socket
      const rs = mulberry32(spec.seed + 404 + i * 97)
      const fuzz = newFace()
      // The bridge between the eyes, in this eye's frame: both rings' fuzz
      // met the whorl there and crossed as a scribble, so the coat owns it.
      const mid = V((-side * spec.eye.x * (1 + (eyes.scale - 1) * 0.62)) / eyes.scale, 0)
      for (let k = 0; k < n; k++) {
        const th = ((k + 0.15 + 0.7 * rs()) / n) * Math.PI * 2
        // On a hero, every other hair roots on the rim itself and lies along
        // it, short and whisper-fine: down that softens the white's contact
        // shadow, so the oval never reads as a clean cut (one in four left
        // the upper rim a geometric arc at macro zoom).
        const onRim = hero && k % 2 === 0
        // Rooted on or just outside the rim, never on the white: rooted inside
        // it, a dark spindle lay on the sclera at a close-up (round 4).
        const rho = onRim ? 1.0 + 0.04 * rs() : 1.03 + 0.14 * rs()
        const root = V(Math.cos(th) * EYE_RX * rho, Math.sin(th) * EYE_RY * rho)
        if (len(sub(root, mid)) < 0.6 * EYE_RX + Math.max(0, len(mid) - 1.1 * EYE_RX)) continue
        const out = norm(V(Math.cos(th) / EYE_RX, Math.sin(th) / EYE_RY))
        const tang = mul(perp(out), Math.sin(th) < 0 ? side : -side)
        const g = groomLocal(toForm(root), false)
        let dir = rot(norm(add(add(mul(tang, onRim ? 0.75 : 0.3), mul(g, onRim ? 0.25 : 0.5)), mul(out, onRim ? 0.04 : 0.2))), (rs() - 0.5) * 0.24)
        // Never into the white.
        const least = onRim ? -0.08 : 0.05
        if (dot(dir, out) < least) dir = norm(add(dir, mul(out, least - dot(dir, out))))
        const L = sl * (0.72 + 0.56 * rs()) * (onRim ? 0.46 : 1)
        const W = sw * (0.75 + 0.5 * rs()) * (onRim ? 0.62 : 1)
        const bend = (rs() - 0.5) * 0.2 * L * 0.34
        const ti = faceRung(faceValue(toForm(root), dir, 0.94, (rs() - 0.5) * 0.09), 2, 5)
        // A hero's fuzz is fine spindles alone: each tapers at both ends, so a
        // hairline beside it only cost bytes.
        fiber(fuzz, root, dir, L, W, bend, ti, (rs() - 0.5) * 0.16, zero, undefined, !hero && t.band !== "small")
      }
      socket[i] = [...fills(fuzz.fills), ...hairs(fuzz.hairs, shw, 0.6)]
    }
  })

  const result: Drawn = {
    under,
    back: t.fuzz.length ? hairs(back, t.fuzz[2], t.fuzz[3]) : [],
    zones,
    coat: fills(coat),
    wisps: [...fills(needles, 0.8), ...hairs(guards, gw, gop), ...(t.sheen.length ? hairs(sheen, t.sheen[1], 0.28) : [])],
    brow,
    cheek,
    lidTop,
    lidBottom,
    lidSmile,
    socket,
    lift,
  }
  drawnCache.set(cacheKey, result)
  return result
}

// ─────────────────────────────────────────────────────────── poses ────────

type Pair = [number, number]

/**
 * What an emotion sets on the eye rig. Emotions have no artwork of their own:
 * each is these few numbers, plus at most one move of the body and one
 * reaction of the fur (in the CSS). Pairs are [left eye, right eye]: two eyes
 * that never match exactly read as alive.
 */
interface Pose {
  /** Pupil offset, -1..1. `null` rests on what the form points at. */
  look: Vec | null
  /** 0 open, 1 shut. */
  lidTop: Pair
  /** 0 … .5: the cheek pushing the lower lid up (a Duchenne smile). */
  lidBottom: Pair
  /** Degrees. Positive lowers the inner corner (focus); negative the outer (worry). */
  tilt: Pair
  eyeScale: Pair
  irisScale: number
  pupilDilate: number
  /** Added to CONVERGE, in units; negative is a distant gaze. */
  converge: number
  glint: number
  glintScale: number
  /** 1: the lids and the eyes follow the gaze. 0 for a shut eye. */
  gazeFollow: 0 | 1
  /** The crease a shut eye shows. Every pose that shuts both lids sets one. */
  arc: "none" | "happy" | "sleep" | "press"
  /** Units the brow fur rises above where the lid puts it: a worried brow. */
  brow?: number
}

const POSES: Record<AvatarEmotion, Pose> = {
  // Lids up, a hair apart: at .06 a resting eye looked half asleep (round 3).
  idle: { look: null, lidTop: [0.015, 0.01], lidBottom: [0.03, 0.02], tilt: [1.5, 0], eyeScale: [1, 1.01], irisScale: 1, pupilDilate: 1, converge: 0, glint: 0.45, glintScale: 1, gazeFollow: 1, arc: "none" },
  // `look` reads the target from two properties a caller sets (`avatarLook`).
  // Wide: lids up past the rim, bigger eyes, big pupils. With no target (a
  // still frame) it glances aside and down, away from where idle rests: with
  // centered pupils it was idle's twin at 40px.
  look: { look: V(0.75, 0.25), lidTop: [-0.04, -0.02], lidBottom: [0.1, 0.08], tilt: [-2.5, 1], eyeScale: [1.12, 1.08], irisScale: 1.03, pupilDilate: 1.25, converge: 1.5, glint: 0.85, glintScale: 1.08, gazeFollow: 1, arc: "none" },
  press: { look: V(0, 0.15), lidTop: [1, 1], lidBottom: [0.32, 0.3], tilt: [8, 6], eyeScale: [0.94, 0.96], irisScale: 0.95, pupilDilate: 0.95, converge: 0, glint: 0, glintScale: 1, gazeFollow: 0, arc: "press" },
  // Up and away, one eye squinting and one lifted, small pupils, a distant
  // gaze: the still frame reads as thinking without its loop (reduced
  // motion), and is told from idle at 28px.
  think: { look: V(0.88, -0.78), lidTop: [0.34, 0.11], lidBottom: [0.24, 0.09], tilt: [7.5, -3.5], eyeScale: [0.95, 1.03], irisScale: 0.91, pupilDilate: 0.78, converge: -2.5, glint: 0.28, glintScale: 0.94, gazeFollow: 1, arc: "none" },
  happy: { look: V(0, -0.1), lidTop: [1, 1], lidBottom: [0.38, 0.36], tilt: [-4, -2], eyeScale: [1.03, 1.05], irisScale: 1.04, pupilDilate: 1.14, converge: 1, glint: 0, glintScale: 1, gazeFollow: 0, arc: "happy" },
  // Startled: a wide lit iris ring round a pinpoint pupil, and wet glints.
  // Both inner corners up a clear 15 degrees or more: worry, not mere surprise.
  // The brow fur rises 7 units over the tilted lids (round 4): on the lid
  // tilt alone, worry read as mild surprise.
  oops: { look: V(0.05, 0.12), lidTop: [0.2, 0.16], lidBottom: [0, 0.02], tilt: [-17, -15], eyeScale: [1.16, 1.09], irisScale: 0.98, pupilDilate: 0.5, converge: 1.5, glint: 0.95, glintScale: 1.15, gazeFollow: 1, arc: "none", brow: 7 },
  sleep: { look: V(0, 0.3), lidTop: [1, 1], lidBottom: [0.04, 0.04], tilt: [-3, -2], eyeScale: [0.96, 0.97], irisScale: 0.95, pupilDilate: 0.85, converge: 0, glint: 0, glintScale: 1, gazeFollow: 0, arc: "sleep" },
  // Smiling eyes: the lower lids arch up into the smile crescent.
  greet: { look: V(-0.04, -0.06), lidTop: [0, 0.02], lidBottom: [0.18, 0.16], tilt: [-2, -4], eyeScale: [1.09, 1.06], irisScale: 1.04, pupilDilate: 1.16, converge: 2, glint: 1, glintScale: 1.12, gazeFollow: 1, arc: "none" },
}

const isShut = (p: Pose) => p.lidTop[0] >= 1 && p.lidTop[1] >= 1

// ────────────────────────────────────────────────────────── creases ───────

type Curve = (t: number) => Vec
const bezier = (p0: Vec, p1: Vec, p2: Vec, p3: Vec): Curve => (t) => cubicAt([p0, p1, p2, p3], t)
/** A smooth curve through three points (a quadratic through the middle one). */
const through = (a: Vec, m: Vec, b: Vec): Curve => {
  const c = sub(mul(m, 2), mul(add(a, b), 0.5))
  return (t) => {
    const u = 1 - t
    return V(u * u * a.x + 2 * u * t * c.x + t * t * b.x, u * u * a.y + 2 * u * t * c.y + t * t * b.y)
  }
}

/**
 * The tapered core of a closed eye's crease, as closed subpaths. A stroke of
 * `stroke` units dilates it into the crease a person sees: round at both ends,
 * fuller in the belly. Each side is a Catmull-Rom chain written as cubics, the
 * ends are tangent-continuous caps, so the stroke has no corner to miter.
 * Centerlines are written inner-negative, outer-positive; `side` mirrors them.
 */
function creaseCore(parts: { c: Curve; w: (t: number) => number }[], side: number, stroke: number, fine: boolean): string {
  // Six samples hold a crease's taper at icon sizes; the hero keeps eight.
  const S = fine ? 8 : 6
  const k = fine ? 10 : 1
  const q = (v: number) => Math.round(v * k) / k
  let d = ""
  for (const { c, w } of parts) {
    const P: Vec[] = []
    for (let i = 0; i <= S; i++) {
      const p = c(i / S)
      P.push(V(p.x * side, p.y))
    }
    const L: Vec[] = []
    const R: Vec[] = []
    const T: Vec[] = []
    P.forEach((p, i) => {
      const t = norm(sub(P[Math.min(S, i + 1)], P[Math.max(0, i - 1)]))
      const hw = Math.max(0.75, (w(i / S) - stroke) / 2)
      T.push(t)
      L.push(add(p, mul(perp(t), hw)))
      R.push(sub(p, mul(perp(t), hw)))
    })
    // Relative cubics from the current point, rounded once so errors never add up.
    let at = V(q(L[0].x), q(L[0].y))
    let s = `M${nums([at.x, at.y])}`
    const seg = (c1: Vec, c2: Vec, end: Vec) => {
      const e = V(q(end.x), q(end.y))
      s += "c" + nums([q(c1.x - at.x), q(c1.y - at.y), q(c2.x - at.x), q(c2.y - at.y), q(e.x - at.x), q(e.y - at.y)])
      at = e
    }
    const chain = (Q: Vec[]) => {
      for (let i = 0; i < Q.length - 1; i++) seg(add(Q[i], mul(sub(Q[Math.min(Q.length - 1, i + 1)], Q[Math.max(0, i - 1)]), 1 / 6)), sub(Q[i + 1], mul(sub(Q[Math.min(Q.length - 1, i + 2)], Q[i]), 1 / 6)), Q[i + 1])
    }
    const cap = (a: Vec, b: Vec, t: Vec) => {
      const r = 1.33 * (len(sub(a, b)) / 2)
      seg(add(a, mul(t, r)), add(b, mul(t, r)), b)
    }
    chain(L)
    cap(L[S], R[S], T[S])
    chain([...R].reverse())
    cap(R[0], L[0], mul(T[0], -1))
    d += s + "z"
  }
  return d
}

/** Every crease kind for one eye, with its stroke: the press crease is a pinch at 40px and up, one chevron line below. */
function creases(size: number, px: number, side: number, fine: boolean): Record<"happy" | "sleep" | "press", { d: string; line: string }> & { stroke: number; W: number; flicks: string } {
  // About 1.75 CSS px at the apex, and never under the 12-unit stroke a shut
  // eye has been drawn with since the icon was approved, so a small avatar's
  // closed eyes show on a screen with one device pixel per pixel.
  const big = size >= 40
  const W = Math.max(18, 1.75 / px)
  // The hero has room for a lash stroke's taper, about 3:1 from belly to
  // tip; at 12 units the stroke made both ends as wide as the belly, a tube.
  // Below it the 12-unit floor keeps a shut eye on screen.
  const stroke = fine ? Math.max(5, 0.28 * W) : Math.max(12, (big ? 0.5 : 0.56) * W)
  const Wb = fine ? W * 1.25 : W
  const f = big ? 0.22 : 0.44
  const swell = (t: number) => Wb * (f + (1 - f) * Math.pow(Math.sin(Math.PI * t), 0.72))
  // A hero's smile crease is a lash line too: a third thinner than the old
  // full belly and tapering to nothing at both corners. As a full banana it
  // read as two heavy black brows, not smiling shut eyes (hillclimb round 3).
  // Under 48px it is a third bolder, so happy's arch outweighs sleep's thin
  // droop where both are a few pixels long.
  const smileLine = (t: number) => (fine ? 0.62 * Wb * (0.03 + 0.97 * Math.pow(Math.sin(Math.PI * t), 0.78)) : swell(t) * (size < 48 ? 1.3 : 1))
  // A hero's sleeping crease is a lash line, a third thinner and tapering to
  // nothing at both ends: at the smile's full belly it was a thick banana
  // that, turned with the pointer's face, read as a sly squint.
  const lashLine = (t: number) => (fine ? 0.65 * Wb * (0.04 + 0.96 * Math.pow(Math.sin(Math.PI * t), 0.8)) : swell(t))
  // A press wing is thin at both ends and fullest past its middle, so the
  // two meet in a sharp vertex: grown toward the vertex they merged into a
  // fork that read as a "Y".
  // A hero's wing ends in a point at its outer tip (the squeeze fades into
  // the fur); an icon's keeps its 0.3 floor, so its tips stay on screen.
  const wf = fine ? 0.04 : 0.3
  const wing = (t: number) => W * (wf + (1 - wf) * Math.pow(Math.sin(Math.PI * Math.pow(t, 1.357)), 0.8))
  const m = (p: Vec) => `${n1(p.x * side)} ${n1(p.y)}`
  // The centerline alone, for the soft fur fold under the crease.
  const cubicLine = (a: Vec, b: Vec, c: Vec, e: Vec) => `M${m(a)}C${m(b)} ${m(c)} ${m(e)}`
  const quadLine = (a: Vec, mid: Vec, b: Vec) => `M${m(a)}Q${m(sub(mul(mid, 2), mul(add(a, b), 0.5)))} ${m(b)}`
  // Under 64px a smile arches higher and a sleeping eye droops deeper, so
  // the two stay told apart where a crease is a few pixels long. The smile's
  // outer end dips: the crow's foot of a real one.
  const arch = size < 64 ? 1.32 : 1
  const H = [V(-31, 9 * arch), V(-15, -24 * arch), V(16, -25 * arch), V(34, 12 * arch)] as const
  // A small sleeping eye sits 5 units lower than a smile's: a drowsy droop.
  const zy = size < 64 ? 5 : 0
  const Z = [V(-30, -1 + zy), V(-11, 25 * arch + zy), V(15, 26 * arch + zy), V(33, 4 + zy)] as const
  const P1 = [V(30, -22), V(4, -9.5), V(-22, -0.5)] as const
  const P2 = [V(28, 22), V(4, 10), V(-22, 0.5)] as const
  // Below 40px: one chevron, a single line with a corner, so it reads as a
  // squeeze and never as a blink.
  const chevron: Curve = (t) => (t < 0.5 ? V(lerp(28, -22, t * 2), lerp(-17, 0, t * 2)) : V(lerp(-22, 28, t * 2 - 1), lerp(0, 17, t * 2 - 1)))
  // Three short lashes hang from the sleeping crease's outer end, in its ink:
  // a resting eye, not a frown. None under a smile: at a close-up its thorns
  // made the happy crease read spiky, not soft (round 4).
  let flicks = ""
  if (fine) {
    const curve = bezier(...Z)
    ;[0.64, 0.77, 0.9].forEach((t, k) => {
      const p = curve(t)
      const tan = norm(sub(curve(Math.min(1, t + 0.02)), curve(Math.max(0, t - 0.02))))
      const down = perp(tan).y > 0 ? perp(tan) : mul(perp(tan), -1)
      const dir = norm(add(down, mul(tan, 0.55 + 0.15 * k)))
      const r0 = add(p, mul(down, lashLine(t) * 0.36))
      const tip = add(r0, mul(dir, 10 + 1.5 * k))
      const a = add(r0, mul(tan, -1.7))
      const b = add(r0, mul(tan, 1.7))
      const c = add(add(r0, mul(dir, 6)), mul(tan, 1.2))
      flicks += `M${m(a)}Q${m(c)} ${m(tip)}L${m(b)}Z`
    })
  }
  return {
    stroke,
    W,
    flicks,
    happy: { d: creaseCore([{ c: bezier(...H), w: smileLine }], side, stroke, fine), line: cubicLine(...H) },
    sleep: { d: creaseCore([{ c: bezier(...Z), w: lashLine }], side, stroke, fine), line: cubicLine(...Z) },
    press: big
      ? {
          d: creaseCore(
            [
              { c: through(...P1), w: wing },
              { c: through(...P2), w: wing },
            ],
            side,
            stroke,
            fine,
          ),
          line: quadLine(...P1) + quadLine(...P2),
        }
      : { d: creaseCore([{ c: chevron, w: (t) => W * (0.82 + 0.18 * Math.sin(Math.PI * t)) }], side, stroke, fine), line: `M${m(V(28, -17))}L${m(V(-22, 0))}L${m(V(28, 17))}` },
  }
}

// ────────────────────────────────────────────────────────── markup ────────

interface AvatarOptions {
  form?: AvatarForm
  /** Rendered size in CSS pixels. It sets `width` and `height` and picks the level. */
  size?: number
  emotion?: AvatarEmotion
  /** The accessible name. Without one the drawing is hidden from assistive technology. */
  label?: string
  /** Draw the app icon: the whole 1024 tile with its dark ground and a floor shadow, optically balanced inside the squircle (`tileSeat`, else `middle`). */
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
  /**
   * Live drawings only: take the coat from `avatarCoatSprite(options, coatRef)`
   * in the same document instead of writing it, so a page of many avatars of
   * one size holds one coat. Ignored with `tones`.
   */
  coatRef?: string
}

let serial = 0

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

/** The tier a drawing is grown at. The icon is always the full coat, at any size it is rasterized. */
function tierFor(options: AvatarOptions): Tier {
  const form = options.form ?? "point"
  const size = options.size ?? 96
  const view = options.view ?? (options.tile ? { x: 0, y: 0, size: 1024 } : avatarView(form))
  return tier(view.size / size, !!options.tile)
}

/**
 * Layers as markup: needles as filled paths, hairlines in one group per width
 * and opacity. A hairline's width carries `px`, a user unit like a bare
 * number, so the only unitless `stroke-width` in a shut eye's still drawing
 * stays the crease's, which readers of the markup look for first.
 */
const layerMarkup = (list: Layer[], fill: (tone: AvatarTone) => string, stroke: (tone: AvatarTone) => string) =>
  list
    .map((g) =>
      "paths" in g
        ? `<g fill="none" stroke-linecap="round" stroke-width="${n1(g.width)}px" stroke-opacity="${g.opacity}">${g.paths.map((p) => `<path ${stroke(p.tone)} d="${p.d}"/>`).join("")}</g>`
        : `<path ${fill(g.tone)}${g.opacity ? ` fill-opacity="${g.opacity}"` : ""} d="${g.d}"/>`,
    )
    .join("")

/**
 * The static coat of one drawing size, as a hidden sprite: `avatarSvg({
 * coatRef })` then points at its groups. Class-painted paths only, so each
 * `<use>` takes the tones its own place inherits: no gradient, whose stops
 * would read the tones where the sprite sits.
 */
export function avatarCoatSprite(options: AvatarOptions, coatRef: string): string {
  const drawn = draw(options.form ?? "point", tierFor(options))
  const g = (name: string, list: Layer[]) => `<g id="${coatRef}-${name}">${layerMarkup(list, (tone) => `class="de-av-${tone}"`, (tone) => `class="de-av-t-${tone}"`)}</g>`
  return (
    `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>` +
    g("back", drawn.back) +
    drawn.zones.map((z) => g(z.key, z.paths)).join("") +
    g("coat", drawn.coat) +
    g("wisps", drawn.wisps) +
    `</defs></svg>`
  )
}

/** The avatar as SVG markup. */
export function avatarSvg(options: AvatarOptions = {}): string {
  const form = options.form ?? "point"
  const size = options.size ?? 96
  const view = options.view ?? (options.tile ? { x: 0, y: 0, size: 1024 } : avatarView(form))
  const t = tierFor(options)
  const emotion = options.emotion ?? "idle"
  const tones = options.tones
  const still = !!tones
  const id = options.id ?? `deav${++serial}`
  const at = placed(form)
  const { spec } = at
  const drawn = draw(form, t)
  const eyes = eyeCenters(form, t.eyeScale)
  const pose = POSES[emotion]
  const level = eyeLevel(size, !!options.tile)
  const rich = level === "hero" || level === "standard"
  const ref = still ? undefined : options.coatRef
  const paint = (tone: AvatarTone) => (tones ? `fill="${tones[tone]}"` : `class="de-av-${tone}"`)
  const strokeOf = (tone: AvatarTone) => (tones ? `stroke="${tones[tone]}"` : `class="de-av-t-${tone}"`)
  /** A helper class the stylesheet needs, on a live drawing only. */
  const cls = (name: string, tone: AvatarTone) => (tones ? `fill="${tones[tone]}"` : `class="${name} de-av-${tone}"`)
  const stop = (offset: number, tone: AvatarTone | "#fff", opacity?: number) =>
    `<stop offset="${offset}" ${tone === "#fff" ? `stop-color="#fff"` : tones ? `stop-color="${tones[tone]}"` : `class="de-av-s-${tone}"`}${opacity === undefined ? "" : ` stop-opacity="${opacity}"`}/>`
  const radial = (name: string, attrs: string, stops: string) => `<radialGradient id="${id}${name}"${attrs}>${stops}</radialGradient>`
  const linear = (name: string, stops: string) => `<linearGradient id="${id}${name}" x1="0" y1="0" x2="0" y2="1">${stops}</linearGradient>`
  const use = (name: string) => `<use href="#${ref}-${name}"/>`
  const layers = (list: Layer[]) => layerMarkup(list, paint, strokeOf)

  // ── the coat
  const aoOn = !!spec.crease && t.band !== "small"
  const creaseAt = spec.crease ? at.toCanvas(spec.crease) : null
  const zone = (z: ZoneDrawn) => {
    const inner = ref ? use(z.key) : layers(z.paths)
    return still
      ? `<g transform="translate(${n1(z.pivot.x)} ${n1(z.pivot.y)})">${inner}</g>`
      : `<g transform="translate(${n1(z.pivot.x)} ${n1(z.pivot.y)})"><g class="de-av-fur de-av-fur-${z.key}" style="--av-sw:${n1(z.sd * z.amp)}deg;--av-lag:${z.lag}s;--av-sd:${z.sd}"><g class="de-av-fx">${inner}</g></g></g>`
  }
  // The fold's shade lies over the primary coat, not under it: under opaque
  // hair it never showed, and the notch had no depth.
  const ao = aoOn && creaseAt ? `<ellipse cx="${n1(creaseAt.x)}" cy="${n1(creaseAt.y)}" rx="170" ry="130" fill="url(#${id}ao)" clip-path="url(#${id}k)" opacity="0.5"/>` : ""
  // The undercoat's edge is feathered by a faint stroke of its own
  // fill, 1.6 insets wide: a solid edge sat as a crisp dome shelf behind
  // the pale crown tips on a light page. From S4 down the inset is under half
  // a pixel and shows no shelf, and a small coat keeps the hard edge the
  // cursor's outline filter traces.
  // Two steps, a wide faint stroke under a narrower one, so the edge's alpha
  // falls 0.4, 0.15, 0 over 1.5 insets: one 0.38 stroke ended on a cliff that
  // showed as a faint line inside the lit flank on a white page (round 4).
  // The copies are `<use>`s of the one path, so its points are written once.
  const feather =
    t.band === "small" || t.inset > -9
      ? ""
      : `<g stroke="url(#${id}v)" stroke-linejoin="round"><use href="#${id}u" stroke-width="${n1(-1.5 * t.inset)}" stroke-opacity=".15"/><use href="#${id}u" stroke-width="${n1(-0.75 * t.inset)}" stroke-opacity=".28"/></g>`
  const coat =
    `<path id="${id}u" fill="url(#${id}v)" d="${drawn.under}"/>` +
    feather +
    (ref ? use("back") : layers(drawn.back)) +
    drawn.zones.map(zone).join("") +
    (ref ? use("coat") + ao + use("wisps") : layers(drawn.coat) + ao + layers(drawn.wisps))

  // ── the eyes. A live drawing leaves every value to the stylesheet; a still
  // one writes the settled pose as transforms (DESIGN.md: the same frame).
  const look = pose.look ?? spec.rest
  const gf = pose.gazeFollow
  const px = eyes.scale * spec.scale * (size / view.size)
  const shut = still && isShut(pose)
  const tr = (css: string, value: string) => (still ? ` transform="${value}"` : ` class="${css}"`)
  const core = level === "hero" ? CORE.hero : level === "standard" ? CORE.standard : level === "smallA" ? CORE.smallA : CORE.smallB
  const BEAN = "M-19.5-6.5C-22.2-11.8-17.5-20.2-9.5-21.8C-3.2-23 1.2-19.2-.4-14.2C-2-9.4-8.4-5.8-14.2-4.6C-16.8-4.1-18.5-4.6-19.5-6.5Z"
  const CAUSTIC = "M25.5 3.5C27.5 16.5 17 27.5 3.5 27.5C-3 27.5-8.5 25.2-12 22C-4 22.8 4.5 20.5 11.5 14.5C17.8 9.2 21.5 2 22.8-4.5C24.5-2 25.1.8 25.5 3.5Z"
  // The iris's lower right quarter (from -10 to 100 degrees) between radii 16 and 29.
  const CAUSTIC_RIM = "M28.6-5A29 29 0 0 1-5 28.6L-2.8 15.8A16 16 0 0 0 15.8-2.8Z"
  // Small eyes push every pose further (BAND): a lid drop, a lift or a
  // smile under one pixel reads as nothing, and idle, look and greet looked alike.
  const band = bandOf(size, emotion)
  const lk = band?.lk ?? 1
  const lkb = band?.lkb ?? 1
  const tk = band?.tk ?? 1
  const lm = band?.lm ?? 1
  const irisScale = band?.ps ?? pose.irisScale
  const smileCy = smileCyOf(t.u)
  // The smile's arch is a circle through its apex and both corners; its cast shadow rings follow it.
  const smileApex = (72 + smileCy) / 2
  const smileC = (82 * 82 + 72 * 72 - smileApex * smileApex) / (144 - 2 * smileApex)
  const eye = (center: Vec, side: -1 | 1, n: number) => {
    const i = side < 0 ? 0 : 1
    const ltEff = clamp(lidTopAt(pose.lidTop[i], lk) + gf * lidFollow(look.y), -0.06, 1.05)
    const lbEff = clamp(pose.lidBottom[i] * lkb - gf * look.y * 0.04, -0.02, 0.55)
    const esEff = pose.eyeScale[i] + (band?.es ?? 0) + gf * side * look.x * 0.025
    const tiltE = (side < 0 ? pose.tilt[0] : -pose.tilt[1]) * tk
    const gs = pose.glintScale
    const glintAt = `translate(${n1(look.x * -7.2 - 11 * (1 - gs))} ${n1(look.y * -13.2 - 12 * (1 - gs))})` + (gs === 1 ? "" : ` scale(${gs})`)
    const ks = creases(size, px, side, level === "hero")
    const sideCls = side < 0 ? "l" : "r"
    const fine = level === "hero"
    // A closed eye: the lid's fur, then one tapered ink crease. A live
    // drawing carries all three kinds and the stylesheet shows one; a still
    // one draws only the one that shows.
    // Fibers over a crease's tips: four fine strands per tip in the local
    // coat's two mid tones, each laid across the ink (6 units on the eye's
    // side, 4 past it) and bent down and out with the groom. Two lit k400
    // strokes 2.2 units wide lay along the ink and read as pale tape on it
    // (round 4).
    const tipFibers = (ends: [Vec, Vec][], sd: number) => {
      const d = ["", ""]
      ends.forEach(([e, toward], j) => {
        const tan = norm(sub(toward, e))
        // Across the crease, pointing away from the eye's middle and down.
        let across = perp(tan)
        if (across.y < 0) across = mul(across, -1)
        // Uneven spacing and lean, each leaning out past the tip: evenly
        // spaced and square to the ink, they read as ribs on it.
        const S = [-3.4, -0.2, 2.1, 5.2]
        const lean = [0.7, 0.35, 0.55, 0.2]
        for (let k = 0; k < 4; k++) {
          const dir = norm(add(across, mul(tan, -lean[(k + j) % 4])))
          const at = add(e, mul(tan, S[k] + (j % 2 ? 0.7 : 0)))
          const r0 = sub(at, mul(dir, 5 + (k % 3)))
          const r1 = add(at, mul(dir, 4 + ((k + j) % 3) * 1.5))
          const c = add(mul(add(r0, r1), 0.5), mul(perp(dir), k % 2 ? 1.1 : -0.8))
          d[k % 2] += `M${n1(r0.x * sd)} ${n1(r0.y)}Q${n1(c.x * sd)} ${n1(c.y)} ${n1(r1.x * sd)} ${n1(r1.y)}`
        }
      })
      // Plain paths, no group: the arc's group closes on its first `</g>`.
      const at = `fill="none" stroke-width="1.1" stroke-linecap="round" opacity="0.55"`
      return `<path d="${d[0]}" ${strokeOf("k500")} ${at}/><path d="${d[1]}" ${strokeOf("k600")} ${at}/>`
    }
    const arcKind = (kind: "happy" | "sleep" | "press") => {
      const d = ks[kind].d
      // The soft fold under a crease is a smear under one pixel below 64px; skip it there.
      // A hero's fold is fainter and a little lower: at 0.24 it drew a soft
      // dark halo round both sleeping creases (round 4).
      const fold = rich && size >= 64 ? `<path d="${ks[kind].line}" fill="none" ${strokeOf("k700")} stroke-width="${n1(ks.W)}" stroke-linecap="round" opacity="${fine ? 0.14 : 0.24}" transform="translate(0 ${fine ? 4 : 3})"/>` : ""
      // Happy: the cheek pushed up under the crease catches the light, with a
      // thin fold below it. A dark dimple read as a hollow, not a lifted
      // cheek, and a faint sliver read as nothing: the Duchenne squeeze needs
      // a cheek you see. The light is lit down laid with the grain
      // (`drawn.lift`, from 92px up), drawn after the ink since its hairline
      // groups would close the arc's group early. A soft gradient crescent
      // read as a plastic oval on the fur (round 4).
      const lift =
        rich && size >= 64 && kind === "happy"
          ? `<path d="${side < 0 ? "M28 31Q0 25-26 28" : "M-28 31Q0 25 26 28"}" fill="none" ${strokeOf("k700")} stroke-width="3.5" stroke-linecap="round" opacity="${fine ? 0.2 : 0.45}"/>`
          : ""
      const liftLit = kind === "happy" ? layers(drawn.lift[side < 0 ? 0 : 1]) : ""
      // The lid's crease catches a line of light on the lid's side (under a
      // smile, over a sleeping eye), so the ink parts from the fur at 40px.
      const hlW = Math.max(fine ? 4 : 5, 1 / px)
      const hlDy = (kind === "happy" ? 1 : -1) * (ks.W * 0.5 + hlW * 0.6)
      const hl = kind !== "press" && !fine ? `<path d="${ks[kind].line}" fill="none" ${strokeOf("k300")} stroke-width="${n1(hlW)}" stroke-linecap="round" opacity="0.6" transform="translate(0 ${n1(hlDy)})"/>` : ""
      // Press, from 96px up: two short crow's feet at the outer corner show the squeeze.
      const feet = kind === "press" && rich && size >= 96 ? `<path d="${side < 0 ? "M-38-12L-48-19M-39 11L-49 17" : "M38-12L48-19M39 11L49 17"}" fill="none" ${strokeOf("k700")} stroke-width="${fine ? 4 : 6}" stroke-linecap="round" opacity="0.45"/>` : ""
      // Full ink: at 85% on a dark accent the crease sank into the fur.
      // The hero's stroke is thinner than its belly, so the core is filled
      // too: stroked alone it was a hollow outline.
      // The hero's crease is the coat's deepest blue, not black, so it sits
      // in the fur like a fold; an icon keeps full ink to part from the fur.
      const tone: AvatarTone = fine ? "k900" : "ink"
      const ink = (fine ? `<path ${paint(tone)} d="${d}"/>` : "") + `<path d="${d}" fill="none" ${strokeOf(tone)} stroke-width="${n1(ks.stroke)}" stroke-linecap="round" opacity="1"/>`
      const lashes = kind === "sleep" && ks.flicks ? `<path ${paint(tone)} d="${ks.flicks}"/>` : ""
      // A hero's crease ends under the coat: fine fibers cross each tip, so
      // the mark breaks into the fur like a real crease, never a sticker on
      // it. Each tip names the next point in along its crease.
      const tips = fine && kind !== "sleep" ? tipFibers(kind === "press" ? [[V(30, -22), V(4, -9.5)], [V(28, 22), V(4, 10)]] : [[V(-31, 9), V(-15, -24)], [V(34, 12), V(16, -25)]], side) : ""
      // A hero's sleeping crease turns back most of the face's lean, so it lies
      // near level on screen: leaning with the pointer, it slanted to the nose.
      const level = kind === "sleep" && fine && spec.angle ? ` transform="rotate(${n1(-0.6 * spec.angle)})"` : ""
      // The light line lies beside the ink, never under it, so it goes last.
      return `<g class="de-av-arc de-av-arc-${kind}${kind === "press" ? " de-av-flat" : ""}"${level}>${fold}${lift}${feet}${ink}${lashes}${tips}${liftLit}${hl}</g>`
    }
    const arcs = still ? (pose.arc !== "none" ? arcKind(pose.arc) : "") : arcKind("happy") + arcKind("sleep") + arcKind("press")
    const edge = (tone: AvatarTone, d: string, extra = "") => (shut ? "" : `<path ${cls("de-av-lid-edge", tone)}${extra} d="${d}"/>`)
    // The lash is a crescent: 3 units at the middle, nothing at the corners,
    // so a blink never flashes a thick dark bar across the eye.
    // The lid's cast shadow starts 2 units under the lid's own edge, so no
    // strip of white shows between a lid and its shadow, and it fades out
    // soft and deep: a hard top edge read as a grey visor over a resting eye.
    // A shut eye has no white to hide: its lids' smooth fills go (`hush`) and
    // the coat shows through the lid's fur. Drawn, they read as two bald
    // dark discs with the crease floating in each (hillclimb round 1). A live
    // drawing fades them by the stylesheet once the lid has landed.
    const hush = shut ? ` opacity="0"` : ""
    // The lid's lit rim is faint on a tilted lid: at full strength it lay
    // over the cast shadow as a pale visor band (oops).
    const rimLight = still && Math.abs(tiltE) > 8 ? 0.12 : 0.38
    const topLid =
      (rich ? (shut ? "" : `<path ${still ? "" : `class="de-av-lid-edge" `}fill="url(#${id}ls)" d="M-82-50Q0-78 82-50L82-16Q0-42-82-16Z"/>`) : "") +
      `<path${hush} fill="url(#${id}lt)" d="M-82-260H82V-48Q0-76-82-48Z"/>` +
      (rich ? edge("k300", "M-66-53Q0-79 66-53Q0-73-66-53Z", ` opacity="${rimLight}"`) : "")
    // Half strength: at 0.8 the lash read as a flat dark bar over the lid's
    // fur. Down to 40px it is feathered (`lh`): dark on its lower edge and
    // gone on its upper one, so a tilted lid's rim reads as one soft line; a
    // small eye keeps the crisp crescent.
    const lash = rich ? (shut ? "" : `<path ${still ? "" : `class="de-av-lid-edge" `}fill="url(#${id}lh)" d="${LASH}"/>`) : edge("k900", LASH, ` opacity="0.5"`)
    // The lower lid: a relaxed curve, and a smile that arches up in the middle
    // as the cheek pushes in. The smile fades in with the lift, so a raised
    // lower lid is a crescent, never a straight bar across the eye.
    const smileOn = clamp((lbEff - SMILE_FROM) * SMILE_RAMP, 0, 1)
    // Faint lines: a k300 line at a third strength drew a plastic visor's rim.
    const lowerEdges = (cy: number) =>
      rich ? edge("k700", `M-82 72Q0 ${n1(cy)} 82 72L82 77Q0 ${n1(cy + 5)}-82 77Z`, ` opacity="0.16"`) + edge("k300", `M-58 72Q0 ${n1(cy + 7)} 58 72Q0 ${n1(cy + 15)}-58 72Z`, ` opacity="0.12"`) : ""
    // A raised cheek casts a soft shadow up onto the eye, so the smile is a
    // lid with depth over the white, never a flat cutout (`lw`: rings that
    // follow the smile's arch, dark at its edge and gone 15 units up).
    const smile = (rich ? `<path fill="url(#${id}lw)" d="M-82-20H82V72H-82Z"/>` : "") + `<path${hush} fill="url(#${id}lb)" d="M-82 260H82V72Q0 ${smileCy}-82 72Z"/>` + layers(drawn.lidSmile[i]) + lowerEdges(smileCy)
    const bottomLid =
      `<path${hush} fill="url(#${id}lb)" d="M-82 260H82V72Q0 48-82 72Z"/>` +
      lowerEdges(48) +
      (still ? (smileOn > 0 ? `<g opacity="${n1(smileOn)}">${smile}</g>` : "") : `<g class="de-av-smile">${smile}</g>`)
    const sclera = (fill: string) => `<ellipse${still ? "" : ` class="de-av-sclera"`} rx="${EYE_RX}" ry="${EYE_RY}" fill="${fill}"/>`
    // Depth in the iris down to 40px: fine radial striations, a faint
    // collarette at the hero, and a lit rim round the pupil so it sits in the
    // iris rather than on it. A small eye keeps a crisp, near-solid iris.
    const iris =
      (rich ? `<circle r="${PUPIL}" fill="url(#${id}ir)"/>` + `<path d="${STRIAE[level === "hero" ? 0 : 1]}" fill="none" ${strokeOf("k300")} stroke-width="${level === "hero" ? 0.9 : 1.4}" opacity="${level === "hero" ? 0.22 : 0.16}"/>` : `<circle r="${PUPIL}" ${paint(level === "smallA" ? "k800" : "k900")}/>`) +
      (level === "hero" ? `<circle r="21.5" fill="none" ${strokeOf("k200")} stroke-width="1.2" opacity="0.2"/>` : "") +
      (level === "smallB" ? "" : `<path fill="url(#${id}ca)" d="${CAUSTIC}"/>`) +
      // A hero's caustic also wraps the inner iris rim: a soft glow across
      // its lower right quarter, opposite the catchlight, inside the limbal
      // ring. The crescent alone read as one small glint (round 4).
      (level === "hero" ? `<path fill="url(#${id}cg)" opacity="0.5" d="${CAUSTIC_RIM}"/>` : "") +
      `<g${tr("de-av-core", `scale(${pose.pupilDilate})`)}><circle r="${core}" ${paint("ink")}/>${rich ? `<circle r="${core}" fill="url(#${id}pu)"/>` : ""}</g>`
    const glints =
      (level === "smallB" ? `<path fill="#fff" opacity="0.96" transform="matrix(1.3 0 0 1.3 3.3 3.9)" d="${BEAN}"/>` : `<path fill="#fff" opacity="0.96" d="${BEAN}"/><ellipse cx="11.5" cy="13.5" rx="5.2" ry="3.4" transform="rotate(-38 11.5 13.5)" fill="#fff" opacity="0.78"/>`) +
      (rich ? `<g${still ? ` opacity="${pose.glint}"` : ` class="de-av-sparkle"`}><circle cx="7" cy="-20" r="2.8" fill="#fff"/><ellipse cx="-17.5" cy="13.5" rx="3.4" ry="1.7" transform="rotate(34 -17.5 13.5)" fill="#fff" opacity="0.75"/></g>` : "")
    const open = shut
      ? ""
      : sclera(`url(#${id}e)`) +
        `<g${tr("de-av-conv", `translate(${n1(-side * (CONVERGE + pose.converge))} 0)`)}><g${tr("de-av-pupil", `translate(${n1(look.x * LOOK_X * lm)} ${n1(look.y * LOOK_Y * lm)})`)}>` +
        `<g${tr("de-av-iris", `scale(${irisScale})`)}>${iris}</g>` +
        `<g${still ? ` transform="${glintAt}"` : ` class="de-av-glint" style="transform-origin:-11px -12px"`}>${glints}</g>` +
        `</g></g>` +
        (level === "smallB" ? "" : sclera(`url(#${id}s)`))
    const socket = shut ? "" : rich ? `<ellipse rx="69.8" ry="84.1" fill="url(#${id}so)"/>` : `<ellipse rx="55" ry="69.6" fill="url(#${id}so)"/>`
    // The brow turns about the eye's middle, not its own top: about the top,
    // a tilt swung the side locks across the white (oops, round 3 review).
    const brow = `<g transform="translate(0 -69.6)"><g${tr(`de-av-brow de-av-brow-${sideCls}`, `translate(0 ${n1(ltEff * 11 + gf * look.y * 3 - (pose.brow ?? 0))}) rotate(${n1(tiltE * 0.6)} 0 69.6)`)}>${layers(drawn.brow[i])}</g></g>`
    // Happy lifts the cheek further and fuller: the raise a real smile makes.
    // Any other lift stays small: at 30 units the cheek collar rose over the
    // eye's rim in greet and think and read as a patch stuck on the eye.
    const cheekLift = pose.arc === "happy" ? 50 : 18
    const cheekGrow = n1(1 + lbEff * (pose.arc === "happy" ? 0.25 : 0.06))
    const cheek = `<g transform="translate(0 65)"><g${tr(`de-av-cheek de-av-cheek-${sideCls}`, `translate(0 ${n1(-lbEff * cheekLift)})` + (cheekGrow === "1" ? "" : ` scale(${cheekGrow})`))}>${layers(drawn.cheek[i])}</g></g>`
    const lidTop = (inner: string) => `<g${still ? "" : ` class="de-av-blink"`}><g${tr(`de-av-lid de-av-lid--${sideCls}`, `rotate(${n1(tiltE)}) translate(0 ${n1(ltEff * LID_TRAVEL)})`)}>${inner}</g></g>`
    const lidBottom = (inner: string) => `<g${still ? "" : ` class="de-av-blink-b"`}><g${tr("de-av-lid de-av-lid--b", `translate(0 ${n1(-lbEff * LID_TRAVEL)})`)}>${inner}</g></g>`
    return (
      `<g${still ? "" : ` class="de-av-side-${sideCls}"`} transform="translate(${n1(center.x)} ${n1(center.y)}) scale(${Math.round(eyes.scale * 1000) / 1000})">` +
      `<g${tr("de-av-eye", `scale(${Math.round(esEff * 1000) / 1000})`)}>` +
      socket +
      `<clipPath id="${id}c${n}"><ellipse rx="${EYE_RX}" ry="${EYE_RY}"/></clipPath>` +
      `<mask id="${id}f${n}"><ellipse rx="${n1(EYE_RX * FEATHER)}" ry="${n1(EYE_RY * FEATHER)}" fill="url(#${id}fe)"/></mask>` +
      `<g clip-path="url(#${id}c${n})">` +
      open +
      lidTop(topLid) +
      lidBottom(bottomLid) +
      `</g>` +
      // The lids' fur rides the same lid moves outside the hard clip, under
      // a mask that fades past the eye's rim: a shut lid's outline is broken
      // by fur, never a cut disc on the coat.
      `<g mask="url(#${id}f${n})">${lidTop(layers(drawn.lidTop[i]))}${lidBottom(layers(drawn.lidBottom[i]))}</g>` +
      (lash ? `<g clip-path="url(#${id}c${n})">${lidTop(lash)}</g>` : "") +
      // The socket's fur lies under the brow and cheek, so neither shows a gap when it moves.
      layers(drawn.socket[i]) +
      arcs +
      // The collar scales with the eye: a widened eye pushed its white out
      // under a ring that stayed put, and the ring's roots bit into it.
      brow +
      cheek +
      `</g>` +
      `</g>`
    )
  }
  const face = `<g transform="translate(${n1(at.center.x)} ${n1(at.center.y)}) rotate(${spec.angle}) scale(${spec.scale})">${eye(eyes.l, -1, 0)}${eye(eyes.r, 1, 1)}</g>`

  // ── defs: the coat's volume, the crease's shade, and the eye's materials.
  const small = !rich
  const defs =
    `<defs>` +
    radial("v", ` cx=".34" cy=".3" r=".85"`, t.band !== "small" ? stop(0, "k300") + stop(0.4, "k400") + stop(0.72, "k600") + stop(1, "k800") : stop(0, "k300") + stop(0.55, "k400") + stop(1, "k600")) +
    (aoOn ? radial("ao", "", stop(0, "k900", 0.52) + stop(1, "k900", 0)) + `<clipPath id="${id}k"><use href="#${id}u"/></clipPath>` : "") +
    // The white darkens into its socket at the rim (the fur's contact
    // shadow), so the eye sits in the coat and its edge never glares.
    radial("e", ` cx=".38" cy=".3" fx=".34" fy=".26" r=".78"`, stop(0, "#fff") + stop(0.5, "#fff") + stop(0.74, "k50") + stop(0.88, "k100") + stop(0.97, "k300") + stop(1, "k400")) +
    // The socket fades out well inside its own edge, so no ring shows through thin fur round a squint.
    radial("so", "", small ? stop(0, "k800", 0.75) + stop(0.82, "k800", 0.75) + stop(1, "k800", 0) : stop(0.6, "k900", 0) + stop(0.7, "k900", 0.26) + stop(0.82, "k800", 0.12) + stop(0.92, "k800", 0.03) + stop(1, "k800", 0)) +
    // The lid fur is whole to just past the rim, then eases out (stops on a
    // smoothstep), so neither a raised lid nor a squint's patch ends on a ring.
    radial("fe", "", stop(0, "#fff") + stop(0.84, "#fff") + stop(0.89, "#fff", 0.78) + stop(0.94, "#fff", 0.34) + stop(1, "#fff", 0)) +
    // Every open eye's white sits under a soft top occlusion that needs no
    // lid travel: at 0.26 an idle eye's top was flat bright white, since its
    // lid and the lid's shadow ride above the eye (hillclimb round 3).
    (level !== "smallB" ? linear("s", stop(0, "k900", 0.34) + stop(0.18, "k800", 0.14) + stop(0.4, "k800", 0)) : "") +
    // The lid casts a velvety shadow: deep under the lid, then a long soft
    // fade, so it never turns into a grey visor.
    // A hero's is rings round the lid line's middle, as wide as the eye and
    // about 34 units deep: deepest under the middle of the lid and thinning
    // toward both corners, as a shadow cast on a sphere does. An even band
    // from corner to corner read as a flat lavender strip under oops's lid
    // (round 4).
    (rich
      ? level === "hero"
        ? radial("ls", ` cx=".5" cy="0" r=".7"`, stop(0, "k900", 0.44) + stop(0.3, "k800", 0.17) + stop(0.65, "k800", 0.04) + stop(1, "k800", 0))
        : linear("ls", stop(0, "k900", 0.32) + stop(0.3, "k800", 0.12) + stop(0.65, "k800", 0.03) + stop(1, "k800", 0))
      : "") +
    // The lash's feather: rings round a center below the lid that follow its curve.
    (rich ? radial("lh", ` gradientUnits="userSpaceOnUse" cx="0" cy="185" r="247"`, stop(0.97, "k900", 0.55) + stop(1, "k900", 0)) : "") +
    (rich ? radial("pu", "", stop(0, "k900", 0) + stop(0.72, "k900", 0) + stop(1, "k700", 0.45)) : "") +
    (rich ? radial("ir", "", stop(0, "k700") + stop(0.56, "k600") + stop(0.7, "k400") + stop(0.84, "k700") + stop(0.93, "k800") + stop(1, "k900")) : "") +
    (level === "hero" ? radial("cg", ` gradientUnits="userSpaceOnUse" cx="0" cy="0" r="${PUPIL}"`, stop(0.55, "k200", 0) + stop(0.78, "k200", 0.9) + stop(0.92, "k200", 0)) : "") +
    (level !== "smallB" ? radial("ca", ` cx=".68" cy=".72" r=".58"`, (level === "hero" ? stop(0, "k100", 0.8) : stop(0, "k200", 0.92)) + stop(0.55, "k300", 0.62) + stop(1, "k400", 0)) : "") +
    // Under fine fur the lids' own fill shows between the hairs, so from 40px
    // up it is the socket's coat, a rung darker than a small lid's: lighter,
    // a shut lid or a raised cheek read as a smooth disc on the coat.
    radial("lt", ` gradientUnits="userSpaceOnUse" cx="-12" cy="-150" r="90"`, small ? stop(0, "k400") + stop(1, "k500") : stop(0, "k500") + stop(0.6, "k600") + stop(1, "k700")) +
    // Centered near the lid's edge, so a smile's arch is coat-light, not a dark band.
    // Lit where the cheek bulges, under the lid's margin: an even k500 to k700 read as a plastic slab.
    radial("lb", ` gradientUnits="userSpaceOnUse" cx="-14" cy="92" r="118"`, small ? stop(0, "k400") + stop(1, "k500") : stop(0, "k500") + stop(0.3, "k600") + stop(0.8, "k700") + stop(1, "k800")) +
    // Rings round the smile's arch (radius 147 about (0, 194) from 64px up).
    (rich ? radial("lw", ` gradientUnits="userSpaceOnUse" cx="0" cy="${n1(smileC)}" r="${n1((smileC - smileApex) * 1.1)}"`, stop(0.9, "k900", 0.3) + stop(1, "k900", 0)) : "") +
    `</defs>`

  // Squash and hop happen about the feet: the lowest point of the body. The
  // float sways about the optical middle.
  const feet = `${n1((at.bounds.x0 + at.bounds.x1) / 2)}px ${n1(at.bounds.y1)}px`
  const hover = still ? "<g>" : `<g class="de-av-hover" style="transform-origin:${n1(at.middle.x)}px ${n1(at.middle.y)}px">`

  // The edge: the silhouette grown by a dark hairline, so the cursor still
  // reads on a page in its own color. A filter grows it, so the coat's paths
  // are written once and a cursor image stays small. It had a white band
  // outside the hairline, as system cursors have; on any page that is not
  // white the band read as a sticker's outline, and it went (Phil, 2026-12-06).
  const k = view.size / size
  const edge = options.edge
    ? `<filter id="${id}x" x="-12%" y="-12%" width="124%" height="124%" color-interpolation-filters="sRGB">` +
      // The grown alpha is blurred a little and sharpened again, so the
      // hairline follows the fur's tips smoothly: dilated alone, its square
      // kernel stepped every diagonal tip into stair-step notches.
      `<feMorphology in="SourceAlpha" operator="dilate" radius="${n1(0.7 * k)}"/><feGaussianBlur stdDeviation="${n1(0.4 * k)}"/><feComponentTransfer result="b"><feFuncA type="linear" slope="2.4" intercept="-.5"/></feComponentTransfer><feFlood flood-color="#0c1014" flood-opacity="0.78"/><feComposite in2="b" operator="in" result="l"/>` +
      `<feMerge><feMergeNode in="l"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
    : ""

  // The tile seats the animal and its floor shadow as one drawing, using
  // `tileSeat` when the framed hero coat needs a gentler optical nudge than
  // the bare SDF `middle`.
  const tile = options.tile ? tileGround(id, tones) : null
  const seatAt = spec.tileSeat ?? V(512 - at.middle.x, 512 - at.middle.y)
  const seat = tile ? `<g transform="translate(${n1(seatAt.x)} ${n1(seatAt.y)})">${tile.shadow}` : ""
  const name = options.label ? ` role="img" aria-label="${escapeAttribute(options.label)}"` : ` aria-hidden="true"`
  const className = ["de-avatar", options.className].filter(Boolean).join(" ")
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" class="${className}" data-form="${form}" data-emotion="${emotion}"${band && !still ? " data-av-sm" : ""} viewBox="${n1(view.x)} ${n1(view.y)} ${n1(view.size)} ${n1(view.size)}" width="${size}" height="${size}"${name}>` +
    defs +
    (tile ? tile.ground : "") +
    edge +
    seat +
    `<g class="de-av-body" style="transform-origin:${feet}"${options.edge ? ` filter="url(#${id}x)"` : ""}>` +
    hover +
    coat +
    face +
    `</g></g>${tile ? "</g>" : ""}</svg>`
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
    // A live tile paints its floor by class too, so its markup holds no hex but white.
    shadow: `<ellipse cx="512" cy="884" rx="250" ry="28" ${tones ? `fill="#05060c"` : `class="de-av-floor"`} opacity="0.6" filter="url(#${id}b)"/>`,
  }
}

// ───────────────────────────────────────────────────── the stylesheet ─────

/** A number for CSS: four places at most, and no leading zero. */
const css4 = (v: number) => (Math.round(v * 1e4) / 1e4).toString().replace(/^(-?)0\./, "$1.")

/**
 * The stylesheet a live avatar needs: the tone classes, the eye rig, a pose per
 * emotion, the moves of the body and the reactions of the fur. Every page that
 * shows a live avatar includes it once.
 *
 * Who writes what, so no two moves reset each other: `.de-av-body` owns
 * `transform` and `opacity` (the shell's inline style, press, hop, shake,
 * breathe, arrive); `.de-av-hover` owns `translate` and `rotate` (the float);
 * each `.de-av-fur` zone owns `rotate` (the hair sway) and its `.de-av-fx`
 * owns `transform` (the emotion's reaction); the pupils' saccades ride on
 * `translate` over the gaze's `transform`.
 *
 * Eyes change by transition, so a change of emotion mid-move retargets from
 * what is on screen; the eyes lead (pupils 140ms, lids 110ms), the brows follow
 * 30ms later, the body in 250ms and the fur last. Five loops: with
 * `data-blink`, the blink, the float and the hair sway; the saccades of
 * `think`; the breath of `sleep`. They pause off screen (`data-av-paused`).
 * Reduced motion keeps every pose and drops every move.
 */
export function avatarCss(): string {
  const fallback = accentRamp("#4a5df9")
  const tones =
    AVATAR_TONES.map((t) => `.de-av-${t}{fill:var(--de-av-${t},${fallback[t]})}`).join("") +
    AVATAR_TONES.map((t) => `.de-av-t-${t}{stroke:var(--de-av-${t},${fallback[t]})}`).join("") +
    `.de-av-floor{fill:#05060c}` +
    AVATAR_TONES.filter((t) => t !== "ink").map((t) => `.de-av-s-${t}{stop-color:var(--de-av-${t},${fallback[t]})}`).join("")
  const pose = (emotion: AvatarEmotion) => {
    const p = POSES[emotion]
    const out: string[] = []
    if (p.look && emotion !== "look") out.push(`--av-lx:${css4(p.look.x)}`, `--av-ly:${css4(p.look.y)}`)
    const pair = (name: string, [l, r]: Pair, rest: number, unit = "") => {
      const mean = Math.round(((l + r) / 2) * 1e4) / 1e4
      const half = Math.round(((l - r) / 2) * 1e4) / 1e4
      if (mean !== rest) out.push(`--av-${name}:${css4(mean)}${unit}`)
      if (half !== 0) out.push(`--av-${name}-x:${css4(half)}${unit}`)
    }
    pair("lt", p.lidTop, 0)
    pair("lb", p.lidBottom, 0)
    pair("tilt", p.tilt, 0, "deg")
    pair("es", p.eyeScale, 1)
    const one = (name: string, v: number, rest: number) => v !== rest && out.push(`--av-${name}:${css4(v)}`)
    one("ps", p.irisScale, 1)
    one("pd", p.pupilDilate, 1)
    one("conv", p.converge, 0)
    one("glint", p.glint, 0.45)
    one("gs", p.glintScale, 1)
    one("gf", p.gazeFollow, 1)
    one("bl", p.brow ?? 0, 0)
    if (p.arc !== "none") out.push(`--av-a${p.arc[0]}:1`)
    return out.length ? `.de-avatar[data-emotion="${emotion}"]{${out.join(";")}}` : ""
  }
  // A shut eye drops the white, the pupil, the lid's edges and the socket.
  // The lid takes 110ms to land: the parts under it leave only then, so no
  // frame shows an empty eye; the socket, outside the lid, fades as the
  // crease comes in. Opening, all are back at once, before the lid has moved.
  const shut = AVATAR_EMOTIONS.filter((e) => isShut(POSES[e]))
    .map((e) => `.de-avatar[data-emotion="${e}"]`)
    .join(",")
  const rest = AVATAR_FORMS.map((form) => `.de-avatar[data-form="${form}"]{--av-lx:${FORMS[form].rest.x};--av-ly:${FORMS[form].rest.y}}`).join("")
  const L = LID_TRAVEL
  return (
    tones +
    `.de-avatar{overflow:visible;flex:none;--av-lt:0;--av-lt-x:0;--av-lb:0;--av-lb-x:0;--av-tilt:0deg;--av-tilt-x:0deg;--av-es:1;--av-es-x:0;--av-ps:1;--av-pd:1;--av-conv:0;--av-glint:.45;--av-gs:1;--av-gf:1;--av-ah:0;--av-as:0;--av-ap:0;--av-bd:0s;` +
    `--av-lt-l:calc(var(--av-lt) + var(--av-lt-x));--av-lt-r:calc(var(--av-lt) - var(--av-lt-x));--av-lb-l:calc(var(--av-lb) + var(--av-lb-x));--av-lb-r:calc(var(--av-lb) - var(--av-lb-x));` +
    `--av-tilt-l:calc(var(--av-tilt) + var(--av-tilt-x));--av-tilt-r:calc(var(--av-tilt) - var(--av-tilt-x));--av-es-l:calc(var(--av-es) + var(--av-es-x));--av-es-r:calc(var(--av-es) - var(--av-es-x))}` +
    rest +
    AVATAR_EMOTIONS.map(pose).join("") +
    // A small live eye pushes its pose further (BAND), keyed by its drawing's
    // `data-av-sm` so a change of emotion retargets the push too.
    `.de-avatar[data-av-sm]{--av-lk:${BAND.lk};--av-lkb:${BAND.lkb};--av-tk:${BAND.tk};--av-lm:${BAND.lm}}` +
    AVATAR_EMOTIONS.map((e) => {
      const b = BAND_POSE[e]
      if (!b) return ""
      const out = (["lk", "lkb", "tk", "lm"] as const).filter((k) => b[k] !== undefined).map((k) => `--av-${k}:${css4(b[k]!)}`)
      if (b.ps !== undefined) out.push(`--av-ps:${css4(b.ps)}`)
      if (b.es !== undefined) out.push(`--av-es:${css4((POSES[e].eyeScale[0] + POSES[e].eyeScale[1]) / 2 + b.es)}`)
      return `.de-avatar[data-av-sm][data-emotion="${e}"]{${out.join(";")}}`
    }).join("") +
    `.de-avatar[data-emotion="look"]{--av-lx:var(--de-av-look-x,${css4(POSES.look.look!.x)});--av-ly:var(--de-av-look-y,${css4(POSES.look.look!.y)})}` +
    `.de-av-side-l{--av-side:-1;--av-lt-e:var(--av-lt-l);--av-lb-e:var(--av-lb-l);--av-tilt-e:var(--av-tilt-l);--av-es-e:var(--av-es-l)}` +
    `.de-av-side-r{--av-side:1;--av-lt-e:var(--av-lt-r);--av-lb-e:var(--av-lb-r);--av-tilt-e:calc(var(--av-tilt-r)*-1);--av-es-e:var(--av-es-r);--av-bd:18ms}` +
    // The eye on the side of the gaze widens a little: the face turns toward what it sees.
    `.de-av-eye{transform:scale(calc(var(--av-es-e) + var(--av-gf)*var(--av-side)*var(--av-lx)*.025));transition:transform 150ms cubic-bezier(.22,1,.36,1)}` +
    `.de-av-conv{transform:translateX(calc((${CONVERGE}px + var(--av-conv)*1px)*var(--av-side)*-1));transition:transform 160ms cubic-bezier(.22,1,.36,1)}` +
    `.de-av-pupil{transform:translate(calc(var(--av-lx)*var(--av-lm,1)*${LOOK_X}px),calc(var(--av-ly)*var(--av-lm,1)*${LOOK_Y}px));transition:transform 140ms cubic-bezier(.22,1,.36,1)}` +
    `.de-av-iris{transform:scale(var(--av-ps));transition:transform 160ms cubic-bezier(.22,1,.36,1)}` +
    `.de-av-core{transform:scale(var(--av-pd));transition:transform 180ms cubic-bezier(.22,1,.36,1)}` +
    // The catchlights sit on the cornea, not the iris: they move against the
    // gaze (parallax) and never shrink with the pupil.
    `.de-av-glint{transform:translate(calc(var(--av-lx)*-7.2px),calc(var(--av-ly)*-13.2px)) scale(var(--av-gs));transition:transform 160ms cubic-bezier(.22,1,.36,1)}` +
    `.de-av-sparkle{opacity:var(--av-glint);transition:opacity 160ms ease-out}` +
    `.de-av-lid{transition:transform 110ms cubic-bezier(.32,.72,0,1)}` +
    // The lids follow the gaze: up opens them, down lowers them.
    // Up opens them fully; down lowers them a little (lidFollow). A small eye's
    // offsets count half again (--av-lk, --av-lkb), as in a still drawing.
    `.de-av-lid--l,.de-av-lid--r{transform:rotate(calc(var(--av-tilt-e)*var(--av-tk,1))) translateY(calc(clamp(-.06,min(var(--av-lt-e)*var(--av-lk,1),max(var(--av-lt-e),${css4(LK_TOP_CAP)})) + var(--av-gf)*(min(0,var(--av-ly))*.085 + max(0,var(--av-ly) - ${css4(DROOP_FROM)})*.07),1.05)*${L}px))}` +
    `.de-av-lid--b{transform:translateY(calc(clamp(-.02,var(--av-lb-e)*var(--av-lkb,1) - var(--av-gf)*var(--av-ly)*.04,.55)*-${L}px))}` +
    // The lower lid arches into its smile as the cheek lifts it.
    `.de-av-smile{opacity:clamp(0,(var(--av-lb-e)*var(--av-lkb,1) - var(--av-gf)*var(--av-ly)*.04 - ${css4(SMILE_FROM)})*${SMILE_RAMP},1);transition:opacity 160ms cubic-bezier(.22,1,.36,1)}` +
    // A shut eye's lid fills leave once the lid has landed, so its fur lies
    // on the coat, never on two bald discs; they are back at once on opening.
    `:is(${shut}) :is(.de-av-lid--l,.de-av-lid--r,.de-av-lid--b,.de-av-smile)>path:not([class]){opacity:0;transition:opacity 90ms 110ms}` +
    // A tilted worried lid keeps its lit rim faint: at full strength it was a pale visor band.
    `.de-avatar[data-emotion="oops"] .de-av-lid-edge.de-av-k300{opacity:.12}` +
    // The brows and cheeks sit inside the eye's scale, so a widened eye lifts its brow by itself.
    `.de-av-brow{transform-origin:0 69.6px;transform:translateY(calc(var(--av-lt-e)*11px + var(--av-gf)*var(--av-ly)*3px - var(--av-bl,0)*1px)) rotate(calc(var(--av-tilt-e)*var(--av-tk,1)*.6));transition:transform 150ms cubic-bezier(.22,1,.36,1) 30ms}` +
    `.de-av-cheek{transform:translateY(calc(var(--av-lb-e)*var(--av-lkb,1)*-18px)) scale(calc(1 + var(--av-lb-e)*var(--av-lkb,1)*.06));transition:transform 160ms cubic-bezier(.22,1,.36,1) 30ms}` +
    // The cheeks pop with the hop, 60ms behind the body: follow-through.
    `.de-avatar[data-emotion="happy"] .de-av-cheek{transform:translateY(calc(var(--av-lb-e)*var(--av-lkb,1)*-50px)) scale(calc(1 + var(--av-lb-e)*var(--av-lkb,1)*.25));animation:de-av-cheek 600ms cubic-bezier(.22,1,.36,1) 60ms}` +
    // The crease comes in as the lid falls (the lid lands by about 40ms on
    // its ease), so no frame shows a blank shut eye: 30ms late over 85ms, the
    // hop's crouch frames showed bare fur where the eyes had been.
    `.de-av-arc-happy{opacity:var(--av-ah);transition:opacity 70ms 8ms ease-out}` +
    `.de-av-arc-sleep{opacity:var(--av-as);transition:opacity 70ms 8ms ease-out}` +
    `.de-av-arc-press{opacity:var(--av-ap);transition:opacity 60ms 8ms ease-out}` +
    `:is(${shut}) :is(.de-av-sclera,.de-av-lid-edge){visibility:hidden;transition:visibility 0s 110ms}` +
    `:is(${shut}) .de-av-pupil{visibility:hidden;transition:transform 140ms cubic-bezier(.22,1,.36,1),visibility 0s 110ms}` +
    `:is(${shut}) .de-av-eye>ellipse{opacity:0;transition:opacity 110ms linear}` +
    `.de-av-body{transition:transform 250ms cubic-bezier(.34,1.2,.64,1)}` +
    // Press: down fast, back on the spring the release transition gives it.
    `.de-avatar[data-emotion="press"] .de-av-body{transform:scale(1.06,.91);transition-duration:80ms}` +
    // The right eye blinks 18ms after the left (--av-bd): two eyes never move as one.
    // A blink carries the top lid to BLINK and lifts the lower lid to meet it,
    // so the lash lands inside the eye as a closed-eye line. Carried the
    // whole way, the lash left the eye and a blink showed blank fur.
    `.de-av-blink{--av-bk:calc(max(0,${css4(BLINK)} - var(--av-lt-e)*var(--av-lk,1))*${L}px)}` +
    `.de-av-blink-b{--av-bk:calc(min(0,var(--av-lb-e)*var(--av-lkb,1) - ${css4(BLINK_B)})*${L}px)}` +
    `.de-avatar[data-blink] :is(.de-av-blink,.de-av-blink-b){animation:de-av-blink 5.6s calc(1.2s + var(--av-bd)) infinite}` +
    // Idle life: two soft bobs under one slow sway, and hair that trails each
    // bob. Each zone starts a cycle early by its lag (a negative delay), so
    // every zone is already swaying, out of step, from the first frame.
    `.de-avatar[data-blink] .de-av-hover{animation:de-av-float 9.6s cubic-bezier(.37,0,.63,1) infinite}` +
    `.de-avatar[data-blink] .de-av-fur{animation:de-av-hair 4.8s cubic-bezier(.37,0,.63,1) calc(var(--av-lag) - 4.8s) infinite}` +
    `.de-avatar[data-emotion="think"] .de-av-pupil{animation:de-av-think 3.2s infinite}` +
    `.de-avatar[data-emotion="sleep"] .de-av-body{animation:de-av-breathe 4s ease-in-out infinite}` +
    `.de-avatar[data-emotion="happy"] .de-av-body{animation:de-av-hop 600ms linear}` +
    `.de-avatar[data-emotion="oops"] .de-av-body{animation:de-av-shake 540ms cubic-bezier(.22,1,.36,1)}` +
    `.de-avatar[data-emotion="greet"] .de-av-body{animation:de-av-arrive 520ms cubic-bezier(.22,1,.36,1) both}` +
    // Two blinks, shut at 494 and 669ms and open again by 770ms: inside the
    // Mac app's launch hold (GREET_HOLD_MS, 900ms), so the sheet never fades
    // on a closed eye. Then the cheeks lift into a smile and the glints gleam.
    `.de-avatar[data-emotion="greet"] .de-av-blink{animation:de-av-blink2 460ms 430ms both}` +
    `.de-avatar[data-emotion="greet"] .de-av-blink-b{animation:de-av-smile 960ms cubic-bezier(.22,1,.36,1) both}` +
    `.de-avatar[data-emotion="greet"] .de-av-glint{animation:de-av-gleam 960ms ease-out both}` +
    // The fur reacts after the body: follow-through.
    `.de-av-fx{transition:transform 320ms cubic-bezier(.34,1.56,.64,1)}` +
    `.de-avatar[data-emotion="press"] .de-av-fx{transform:scale(1.04,.95);transition-duration:80ms}` +
    `.de-avatar[data-emotion="look"] .de-av-fur-a .de-av-fx{transform:rotate(calc(var(--av-lx)*1.5deg));transition:transform 420ms cubic-bezier(.22,1,.36,1) 60ms}` +
    `.de-avatar[data-emotion="think"] .de-av-fur-a .de-av-fx{transform:rotate(calc(var(--av-sd)*-1.8deg));transition:transform 420ms cubic-bezier(.22,1,.36,1)}` +
    // The wings drift apart a little while it thinks: the fur listens too.
    `.de-avatar[data-emotion="think"] :is(.de-av-fur-b,.de-av-fur-c) .de-av-fx{transform:rotate(calc(var(--av-sd)*2.2deg));transition:transform 520ms cubic-bezier(.22,1,.36,1) 80ms}` +
    `.de-avatar[data-emotion="sleep"] .de-av-fx{transform:rotate(calc(var(--av-sd)*1.2deg)) scale(.98);transition:transform 600ms cubic-bezier(.37,0,.63,1)}` +
    // 40ms late, so the rim's tuck lands inside the held crouch, not before it.
    `.de-avatar[data-emotion="happy"] .de-av-fx{animation:de-av-fluff 540ms cubic-bezier(.22,1,.36,1) calc(var(--av-lag)*.22 + 40ms)}` +
    `.de-avatar[data-emotion="oops"] .de-av-fx{animation:de-av-startle 500ms cubic-bezier(.22,1,.36,1)}` +
    `.de-avatar[data-emotion="greet"] .de-av-fx{animation:de-av-settle 720ms cubic-bezier(.34,1.2,.64,1) 80ms both}` +
    // Off screen or in a hidden document nothing loops (avatarClientJs, mountAvatar).
    `.de-avatar[data-av-paused] :is(.de-av-body,.de-av-hover,.de-av-fur,.de-av-blink,.de-av-blink-b,.de-av-pupil){animation-play-state:paused}` +
    `@keyframes de-av-float{0%,100%{translate:0 0;rotate:-.6deg}25%{translate:0 -14px}50%{translate:0 0;rotate:.6deg}75%{translate:0 -10px}}` +
    `@keyframes de-av-hair{0%,100%{rotate:calc(var(--av-sw)*-.6)}50%{rotate:var(--av-sw)}}` +
    // The puff flares the rim by turning it more than by growing it: grown
    // 10%, the rim left the static coat under it and the tip tore open.
    // The rim tucks in with the crouch, then flares on the way up.
    `@keyframes de-av-fluff{20%{transform:rotate(calc(var(--av-sd)*-1.5deg))}44%{transform:rotate(calc(var(--av-sd)*5deg))}68%{transform:rotate(calc(var(--av-sd)*-4deg)) scale(1.04)}88%{transform:rotate(calc(var(--av-sd)*1.5deg))}}` +
    `@keyframes de-av-startle{16%{transform:scale(1.045) rotate(calc(var(--av-sd)*-3deg))}38%{transform:scale(1.03) rotate(calc(var(--av-sd)*2deg))}62%{transform:scale(1.015) rotate(calc(var(--av-sd)*-1deg))}}` +
    // The fur arrives nearly full and sweeps into place: scaled further in, the
    // rim locks hid inside the undercoat and the first frames looked bald.
    `@keyframes de-av-settle{0%{transform:scale(.97) rotate(calc(var(--av-sd)*-4deg))}45%{transform:scale(1.045) rotate(calc(var(--av-sd)*3.5deg))}75%{transform:scale(.99) rotate(calc(var(--av-sd)*-1.5deg))}100%{transform:none}}` +
    // Shut fast, a held frame, then open on a soft overshoot.
    `@keyframes de-av-blink{0%,93.6%,100%{transform:none;animation-timing-function:cubic-bezier(.4,0,1,1)}95%{transform:translateY(var(--av-bk));animation-timing-function:linear}95.9%{transform:translateY(var(--av-bk));animation-timing-function:cubic-bezier(.16,1,.3,1)}98.4%{transform:translateY(calc(var(--av-bk)*-.03))}99.4%{transform:none}}` +
    `@keyframes de-av-blink2{0%,30%,74%,100%{transform:none}14%,52%{transform:translateY(var(--av-bk))}}` +
    `@keyframes de-av-cheek{0%,20%{translate:0 0}46%{translate:0 -7px}72%{translate:0 2px}100%{translate:0 0}}` +
    `@keyframes de-av-smile{0%,54%{transform:translateY(26px)}78%{transform:translateY(-7px)}100%{transform:none}}` +
    `@keyframes de-av-gleam{0%,58%{scale:.92}79%{scale:1.16}100%{scale:1}}` +
    // Hold, dart, hold: saccades, not a circle. It moves `translate`, which
    // adds to the pose's transform, so a change of emotion still eases the
    // pupils' place and size instead of snapping them.
    `@keyframes de-av-think{0%{translate:0px 0px;animation-timing-function:ease-in-out}24%{translate:2.4px -1.6px;animation-timing-function:cubic-bezier(.7,0,.3,1)}27%{translate:-17.6px -3.2px;animation-timing-function:ease-in-out}54%{translate:-20px -.8px;animation-timing-function:cubic-bezier(.7,0,.3,1)}57%{translate:4.8px -8px;animation-timing-function:ease-in-out}84%{translate:6.4px -6.4px;animation-timing-function:cubic-bezier(.7,0,.3,1)}88%,100%{translate:0px 0px}}` +
    `@keyframes de-av-breathe{0%,100%{transform:none}38%{transform:scale(.985,1.03)}48%{transform:scale(.987,1.027)}84%{transform:scale(1.02,.98)}}` +
    // The crouch drops in fast (78ms, easing out as the weight lands) and is
    // held to 180ms, deep enough to read at 170px: eased in over 108ms and
    // 12% squashed, the first frames still looked neutral and the hop seemed
    // to start in the air (hillclimb round 3). Still 600ms in all.
    `@keyframes de-av-hop{0%{transform:none;animation-timing-function:cubic-bezier(.2,.7,.3,1)}13%{transform:translateY(3.2%) scale(1.12,.84) rotate(-2.4deg);animation-timing-function:ease-in-out}30%{transform:translateY(3.4%) scale(1.13,.83) rotate(-2.6deg);animation-timing-function:cubic-bezier(.2,.9,.3,1)}50%{transform:translateY(-10.5%) scale(.93,1.1) rotate(2.5deg);animation-timing-function:cubic-bezier(.55,.05,.85,.35)}70%{transform:translateY(1.5%) scale(1.07,.92) rotate(-1deg);animation-timing-function:cubic-bezier(.22,1,.36,1)}86%{transform:translateY(-1%) scale(.99,1.01) rotate(.4deg)}100%{transform:none}}` +
    `@keyframes de-av-shake{0%{transform:none}12%{transform:translateY(-4%) scale(1.09,1.06) rotate(-3deg)}26%{transform:translateX(-4%) scale(1.03,.98) rotate(-3.4deg)}42%{transform:translateX(3%) rotate(2deg)}58%{transform:translateX(-1.6%) rotate(-1deg)}74%{transform:translateX(.8%) rotate(.5deg)}100%{transform:none}}` +
    `@keyframes de-av-arrive{0%{transform:translateY(10%) scale(.62,.56) rotate(-5deg);opacity:0}42%{transform:translateY(-4%) scale(.96,1.07) rotate(2.5deg);opacity:1}68%{transform:translateY(1.5%) scale(1.04,.96) rotate(-1deg)}86%{transform:translateY(-.8%) scale(.99,1.01) rotate(.4deg)}100%{transform:none;opacity:1}}` +
    // The press squash, the float and the fur's held reactions are transforms,
    // not animations: they go too. The pose stays.
    `@media (prefers-reduced-motion:reduce){.de-avatar *{animation:none!important;transition:none!important}.de-avatar .de-av-body{transform:none!important}.de-avatar :is(.de-av-hover,.de-av-fur,.de-av-fx){transform:none!important;translate:none!important;rotate:none!important}}`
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
  // Generate the 1x SVG once per (form, pressed, hex); other scales only swap
  // the outer width/height attributes, avoiding a full procedural redraw.
  if (scale !== 1) {
    const base = avatarCursor(form, pressed, hex, 1)
    const scaled = {
      url: base.url.replace(`width='${size}' height='${size}'`, `width='${size * scale}' height='${size * scale}'`),
      x: base.x,
      y: base.y,
    }
    cursorCache.set(cacheKey, scaled)
    return scaled
  }
  const view = cursorView(form)
  // The coat of a 32px avatar, whatever the device scale: a cursor is one drawing.
  const svg = avatarSvg({ form, size, emotion: pressed ? "press" : "idle", tones: accentRamp(hex), id: "c", edge: true, view })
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
 * `deAvatar.set(node, emotion)`, `deAvatar.play(node, emotion, ms?)`,
 * `deAvatar.look(node, clientX, clientY)` and `deAvatar.watch(node)`. Every
 * avatar on the page when it runs, and each one watched later, pauses its
 * loops while off screen or in a hidden document: one IntersectionObserver
 * and one visibility listener, no timers. Plain ES5 with no backtick and no
 * backslash, so it survives a page that is itself a template literal.
 */
export function avatarClientJs(): string {
  return (
    `(function(){var T=${JSON.stringify(AVATAR_ONE_SHOT)},A=${JSON.stringify({ point: POINT.angle, talk: TALK.angle })},W=[],d=document,` +
    `O=window.IntersectionObserver?new IntersectionObserver(function(es){for(var i=0;i<es.length;i++){es[i].target.__avOff=!es[i].isIntersecting;mark(es[i].target)}},{threshold:0}):null;` +
    `function mark(n){if(n.__avOff||d.hidden)n.setAttribute("data-av-paused","");else n.removeAttribute("data-av-paused")}` +
    `function watch(n){if(!n||n.__avW)return;n.__avW=1;W.push(n);if(O)O.observe(n);mark(n)}` +
    `d.addEventListener("visibilitychange",function(){for(var i=0;i<W.length;i++)mark(W[i])});` +
    `function set(n,e){clearTimeout(n.__avT);n.__avR=e;n.setAttribute("data-emotion",e)}` +
    `function play(n,e,ms){clearTimeout(n.__avT);if(n.__avR==null)n.__avR=n.getAttribute("data-emotion")||"idle";n.setAttribute("data-emotion",e);n.__avT=setTimeout(function(){n.setAttribute("data-emotion",n.__avR)},ms||T[e]||600)}` +
    `function look(n,x,y){var b=n.getBoundingClientRect(),dx=x-(b.left+b.width/2),dy=y-(b.top+b.height/2),r=Math.hypot(dx,dy)||1,f=Math.min(1,r/(Math.max(b.width,24)*1.5)),t=-(A[n.getAttribute("data-form")]||0)*Math.PI/180,ux=dx/r,uy=dy/r;` +
    `n.style.setProperty("--de-av-look-x",((ux*Math.cos(t)-uy*Math.sin(t))*f).toFixed(2));n.style.setProperty("--de-av-look-y",((ux*Math.sin(t)+uy*Math.cos(t))*f).toFixed(2));clearTimeout(n.__avT);n.__avR="look";n.setAttribute("data-emotion","look")}` +
    `var all=d.querySelectorAll(".de-avatar");for(var i=0;i<all.length;i++)watch(all[i]);` +
    `window.deAvatar={set:set,play:play,look:look,watch:watch}})()`
  )
}

/** One observer and one visibility listener per document, shared by every mounted avatar in it. */
interface Watcher {
  observe(node: Element): void
  forget(node: Element): void
}
const watchers = new WeakMap<Document, Watcher>()

function watcher(doc: Document): Watcher {
  const hit = watchers.get(doc)
  if (hit) return hit
  const nodes = new Set<Element>()
  const off = new WeakSet<Element>()
  const mark = (n: Element) => (off.has(n) || doc.hidden ? n.setAttribute("data-av-paused", "") : n.removeAttribute("data-av-paused"))
  const IO = doc.defaultView?.IntersectionObserver
  const io =
    typeof IO === "function"
      ? new IO(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) off.delete(entry.target)
              else off.add(entry.target)
              mark(entry.target)
            }
          },
          { threshold: 0 },
        )
      : null
  doc.addEventListener("visibilitychange", () => nodes.forEach(mark))
  const result: Watcher = {
    observe(node) {
      nodes.add(node)
      io?.observe(node)
      if (doc.hidden) mark(node)
    },
    forget(node) {
      nodes.delete(node)
      io?.unobserve(node)
    },
  }
  watchers.set(doc, result)
  return result
}

interface AvatarTemplateEntry {
  svg: SVGSVGElement
  id: string
  primaryLive: boolean
}

const mountTemplates = new WeakMap<Document, Map<string, AvatarTemplateEntry>>()
let cloneIdSeq = 0

function rewriteAvatarIds(root: SVGSVGElement, fromId: string, toId: string): void {
  const urlFrom = `url(#${fromId}`
  const urlTo = `url(#${toId}`
  const hashFrom = `#${fromId}`
  const hashTo = `#${toId}`
  for (const el of root.querySelectorAll("[id],[href],[clip-path],[mask],[filter],[fill^='url(#'],[stroke^='url(#']")) {
    const id = el.getAttribute("id")
    if (id && id.startsWith(fromId)) el.setAttribute("id", toId + id.slice(fromId.length))
    const href = el.getAttribute("href")
    if (href && href.startsWith(hashFrom)) el.setAttribute("href", hashTo + href.slice(hashFrom.length))
    for (const attr of ["fill", "stroke", "clip-path", "mask", "filter"] as const) {
      const v = el.getAttribute(attr)
      if (v && v.startsWith(urlFrom)) el.setAttribute(attr, urlTo + v.slice(urlFrom.length))
    }
  }
}

/** A live avatar in `host`'s document, with the calls that drive it. */
export function mountAvatar(host: Element, options: AvatarOptions = {}): AvatarHandle {
  const doc = host.ownerDocument
  let node: SVGSVGElement
  let releasePrimary: (() => void) | null = null
  const cacheable = !options.tones && !options.id && !options.tile && !options.coatRef
  if (cacheable) {
    const form = options.form ?? "point"
    const size = options.size ?? 40
    const emotion: AvatarEmotion = options.emotion ?? "idle"
    const viewKey = options.view ? `${options.view.x},${options.view.y},${options.view.size}` : ""
    const key = `${form}|${size}|${options.edge ? 1 : 0}|${options.className ?? ""}|${options.label ?? ""}|${viewKey}`
    let perDoc = mountTemplates.get(doc)
    if (!perDoc) {
      perDoc = new Map()
      mountTemplates.set(doc, perDoc)
    }
    let entry = perDoc.get(key)
    if (!entry) {
      const baseId = `avt${++cloneIdSeq}`
      const template = doc.createElement("template")
      template.innerHTML = avatarSvg({ ...options, emotion: "idle", id: baseId })
      entry = { svg: template.content.firstElementChild as SVGSVGElement, id: baseId, primaryLive: false }
      perDoc.set(key, entry)
    }
    node = entry.svg.cloneNode(true) as SVGSVGElement
    if (emotion !== "idle") node.setAttribute("data-emotion", emotion)
    if (!entry.primaryLive) {
      entry.primaryLive = true
      const held = entry
      releasePrimary = () => {
        held.primaryLive = false
      }
    } else {
      rewriteAvatarIds(node, entry.id, `avc${++cloneIdSeq}`)
    }
  } else {
    const template = doc.createElement("template")
    template.innerHTML = avatarSvg(options)
    node = template.content.firstElementChild as SVGSVGElement
  }
  host.appendChild(node)
  const watch = watcher(doc)
  watch.observe(node)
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
      watch.forget(node)
      node.remove()
      releasePrimary?.()
      releasePrimary = null
    },
  }
}
