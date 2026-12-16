/**
 * Pure-flat monochrome solar eclipse metamorphosis for Dezzi's Light/Dark
 * toolbar switch (`Sun` <-> `Moon`), plus held celestial hover stories.
 *
 * Pure flat `currentColor` ink only — zero gradients, glows, blurs, shadows,
 * glass, or 3D shading. The entire story comes from shared 24x24 circle
 * geometry, an SVG `<mask>` dark occluding circle, constant-weight strokes
 * (zero `scale()`), and a serene totality breath at the midpoint.
 */

import { prefersReducedMotion } from "../core/motion"

const SVG_NS = "http://www.w3.org/2000/svg"
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)"

const DURATION_MS = 500
const CENTER = 12
const SUN_R = 3.6
const ECLIPSE_R = 7.6
const MOON_R = 9.0
const RAY_INNER = 7.2
const RAY_OUTER = 9.0
const OCC_R = 6.0
const OCC_START_X = 22.3
const OCC_START_Y = 1.7
const OCC_FINAL_X = 16.95
const OCC_FINAL_Y = 7.05

/**
 * The 8 Lucide `Sun` rays in exact `legacy-glyphs.json` path order:
 * unit radial vector `(ux, uy)` and whether the ray is cardinal.
 */
const SUN_RAYS: ReadonlyArray<readonly [ux: number, uy: number, cardinal: boolean]> = [
  [0, -1, true], // 0: 12 o'clock (M12 3 L12 4.8)
  [0, 1, true], // 1: 6 o'clock (M12 19.2 L12 21)
  [-Math.SQRT1_2, -Math.SQRT1_2, false], // 2: 10:30
  [Math.SQRT1_2, Math.SQRT1_2, false], // 3: 4:30
  [-1, 0, true], // 4: 9 o'clock (M3 12 L4.8 12)
  [1, 0, true], // 5: 3 o'clock (M19.2 12 L21 12)
  [-Math.SQRT1_2, Math.SQRT1_2, false], // 6: 7:30
  [Math.SQRT1_2, -Math.SQRT1_2, false], // 7: 1:30
]

/** Structurally compatible with `toolbar.ts`'s `HoverRun`. */
export interface EclipseHoverRun {
  holds: boolean
  anims: Animation[]
  actorAnims: Animation[]
  cleanup: () => void
  leaving: boolean
  token: number
}

const activeTransitions = new WeakMap<HTMLElement, () => void>()
let maskCounter = 0

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t)
  return 1 - u * u * u
}

function easeOutQuart(t: number): number {
  const u = 1 - clamp01(t)
  return 1 - u * u * u * u
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t)
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}

function fxEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const node = svgEl(tag, attrs)
  node.setAttribute("data-de-fx", "")
  return node
}

function arcPath(r: number, startDeg: number, endDeg: number): string {
  const a0 = (startDeg * Math.PI) / 180
  const a1 = (endDeg * Math.PI) / 180
  const x0 = CENTER + r * Math.cos(a0)
  const y0 = CENTER + r * Math.sin(a0)
  const x1 = CENTER + r * Math.cos(a1)
  const y1 = CENTER + r * Math.sin(a1)
  const span = Math.abs(endDeg - startDeg)
  const largeArc = span > 180 ? 1 : 0
  const sweep = endDeg >= startDeg ? 1 : 0
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r.toFixed(2)} ${r.toFixed(2)} 0 ${largeArc} ${sweep} ${x1.toFixed(2)} ${y1.toFixed(2)}`
}

function fourPointStarPath(cx: number, cy: number, r: number): string {
  const top = (cy - r).toFixed(2)
  const bot = (cy + r).toFixed(2)
  const left = (cx - r).toFixed(2)
  const right = (cx + r).toFixed(2)
  const x = cx.toFixed(2)
  const y = cy.toFixed(2)
  return `M${x} ${top}Q${x} ${y} ${right} ${y}Q${x} ${y} ${x} ${bot}Q${x} ${y} ${left} ${y}Q${x} ${y} ${x} ${top}Z`
}

/**
 * Play the bidirectional pure-flat Solar Eclipse Metamorphosis on `host`:
 * - `toTheme === "light"` (`Sun -> Moon`, 840ms):
 *   Phase 1 (0–280ms): 8 rays retract cleanly away from the core (diagonals
 *   0–130ms, cardinals 30–160ms), then the solar ring opens `3.6 -> 7.6`
 *   (120–280ms, easeInOutCubic).
 *   Phase 2 (280–420ms): serene totality ring breath (`7.6 -> 8.0 -> 7.6`),
 *   pure flat ring with zero attached nubs.
 *   Phase 3 (420–840ms): dark occluder (`r=6.0`) glides across the upper-right
 *   limb from `(22.3, 1.7)` to `(16.95, 7.05)` while the outer circle expands
 *   `7.6 -> 9.0`, carving pixel-exact Lucide `Moon` with >=10 units belly clearance.
 * - `toTheme === "dark"` (`Moon -> Sun`, 840ms):
 *   Phase 1 (0–335ms): occluder glides cleanly off `(16.95, 7.05) -> (22.3, 1.7)`
 *   with easeInOutCubic as the ring settles `9.0 -> 7.6`.
 *   Phase 2 (335–465ms): serene totality ring breath (`7.6 -> 8.0 -> 7.6`, peak ~400ms).
 *   Phase 3 (465–840ms): ring contracts `7.6 -> 3.6` first (`465–615ms`), then
 *   the 8 rays bloom radially outward from `500ms` (cardinals +40ms ahead of
 *   diagonals) over 290ms with guaranteed air clearance (`r1 >= max(R + strokeW + 1, 6.4)`).
 */
export function playEclipseTransition(
  host: HTMLElement,
  toTheme: "light" | "dark",
  onDone: () => void
): () => void {
  activeTransitions.get(host)?.()

  if (prefersReducedMotion() || typeof requestAnimationFrame !== "function") {
    onDone()
    return () => {}
  }

  const refSvg = host.querySelector<SVGSVGElement>("svg[data-de-glyph]")
  const sizeAttr = refSvg?.getAttribute("width") || "16"
  const strokeRaw =
    host.style.getPropertyValue("--de-icon-stroke").trim() ||
    refSvg?.style.getPropertyValue("--de-icon-stroke").trim() ||
    refSvg?.getAttribute("stroke-width")?.trim() ||
    ""
  const parsedStroke = Number.parseFloat(strokeRaw)
  const strokeW = Number.isFinite(parsedStroke) && parsedStroke > 0 ? parsedStroke : 1.85

  // Ensure the host anchors our absolute overlay without shifting layout.
  const restores: Array<() => void> = []
  const computedPos = typeof getComputedStyle === "function" ? getComputedStyle(host).position : ""
  if (!computedPos || computedPos === "static") {
    const prevPos = host.style.position
    const hadStyle = host.hasAttribute("style")
    host.style.position = "relative"
    restores.push(() => {
      host.style.position = prevPos
      if (!hadStyle && !host.getAttribute("style")) host.removeAttribute("style")
    })
  }

  // Hide resting swap glyphs via visibility so `.de-swap` opacity/transform CSS
  // transitions never fight the eclipse overlay and reveal in one crisp frame.
  for (const glyph of host.querySelectorAll<SVGElement>("svg[data-de-glyph]")) {
    const prevVis = glyph.style.visibility
    const hadStyle = glyph.hasAttribute("style")
    glyph.style.visibility = "hidden"
    restores.push(() => {
      glyph.style.visibility = prevVis
      if (!hadStyle && !glyph.getAttribute("style")) glyph.removeAttribute("style")
    })
  }

  const uid = ++maskCounter
  const maskId = `de-eclipse-mask-${uid}`
  const clipId = `de-eclipse-clip-${uid}`
  const svg = svgEl("svg", {
    "data-de-eclipse": toTheme,
    width: sizeAttr,
    height: sizeAttr,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": String(strokeW),
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  })
  if (strokeRaw) svg.style.setProperty("--de-icon-stroke", strokeRaw)
  Object.assign(svg.style, {
    position: "absolute",
    inset: "0",
    margin: "auto",
    width: `${sizeAttr}px`,
    height: `${sizeAttr}px`,
    strokeWidth: "var(--de-icon-stroke, 1.85)",
    pointerEvents: "none",
    overflow: "visible",
    contain: "strict",
    willChange: "transform",
  })

  // SVG `<mask>` carves the upper-right limb with the dark `r=6.0` occluder;
  // `<clipPath>` bounds the inner shadow-edge stroke strictly inside the outer circle.
  const defs = svgEl("defs")
  const mask = svgEl("mask", {
    id: maskId,
    maskUnits: "userSpaceOnUse",
    x: -4,
    y: -4,
    width: 32,
    height: 32,
  })
  mask.append(svgEl("rect", { x: -4, y: -4, width: 32, height: 32, fill: "white", stroke: "none" }))
  const occMaskCircle = svgEl("circle", {
    cx: OCC_START_X,
    cy: OCC_START_Y,
    r: OCC_R,
    fill: "black",
    stroke: "none",
  })
  mask.append(occMaskCircle)

  const bodyClip = svgEl("clipPath", {
    id: clipId,
    clipPathUnits: "userSpaceOnUse",
  })
  const bodyClipCircle = svgEl("circle", {
    cx: CENTER,
    cy: CENTER,
    r: SUN_R,
  })
  bodyClip.append(bodyClipCircle)
  defs.append(mask, bodyClip)
  svg.append(defs)

  // Constant-stroke outer ring masked by the gliding upper-right dark occluder.
  const outerRing = svgEl("circle", {
    cx: CENTER,
    cy: CENTER,
    r: SUN_R,
    fill: "none",
    stroke: "currentColor",
    mask: `url(#${maskId})`,
  })
  svg.append(outerRing)

  // Constant-stroke inner shadow-edge arc clipped strictly to the outer circle interior.
  const innerArc = svgEl("circle", {
    cx: OCC_START_X,
    cy: OCC_START_Y,
    r: OCC_R,
    fill: "none",
    stroke: "currentColor",
    "clip-path": `url(#${clipId})`,
    opacity: "0",
  })
  svg.append(innerArc)

  // The 8 Sun rays drawn radially from inner to outer so endpoints animate without `scale()`.
  const rayLines = SUN_RAYS.map(([ux, uy]) => {
    const line = svgEl("line", {
      x1: (CENTER + ux * RAY_INNER).toFixed(3),
      y1: (CENTER + uy * RAY_INNER).toFixed(3),
      x2: (CENTER + ux * RAY_OUTER).toFixed(3),
      y2: (CENTER + uy * RAY_OUTER).toFixed(3),
      stroke: "currentColor",
    })
    svg.append(line)
    return line
  })

  host.append(svg)

  const paintPureRing = (R: number): void => {
    const rStr = R.toFixed(3)
    outerRing.setAttribute("r", rStr)
    bodyClipCircle.setAttribute("r", rStr)
    occMaskCircle.setAttribute("cx", OCC_START_X.toFixed(3))
    occMaskCircle.setAttribute("cy", OCC_START_Y.toFixed(3))
    innerArc.setAttribute("opacity", "0")
  }

  /**
   * Paint the crescent carve for `u` in `[0, 1]`:
   * `0` = intact totality ring (`R=7.6`, occluder outside at `22.3, 1.7`),
   * `1` = exact Lucide `Moon` (`R=9.0`, occluder at `16.95, 7.05`, `r=6.0`).
   */
  const paintCarve = (u: number): void => {
    const t = clamp01(u)
    const R = lerp(ECLIPSE_R, MOON_R, t)
    const occX = lerp(OCC_START_X, OCC_FINAL_X, t)
    const occY = lerp(OCC_START_Y, OCC_FINAL_Y, t)
    const rStr = R.toFixed(3)
    const xStr = occX.toFixed(3)
    const yStr = occY.toFixed(3)
    outerRing.setAttribute("r", rStr)
    bodyClipCircle.setAttribute("r", rStr)
    occMaskCircle.setAttribute("cx", xStr)
    occMaskCircle.setAttribute("cy", yStr)
    innerArc.setAttribute("cx", xStr)
    innerArc.setAttribute("cy", yStr)
    const d = Math.hypot(occX - CENTER, occY - CENTER)
    innerArc.setAttribute("opacity", d < R + OCC_R + strokeW * 0.5 ? "1" : "0")
  }

  const paintRay = (index: number, extension: number, ringR: number): void => {
    raysHidden = false
    const line = rayLines[index]
    const k = clamp01(extension)
    if (k <= 0.02) {
      line.setAttribute("opacity", "0")
      return
    }
    const [ux, uy] = SUN_RAYS[index]
    const minInner = Math.max(ringR + strokeW + 1.0, 6.4)
    const r1 = Math.max(minInner, lerp(minInner, RAY_INNER, k))
    const r2 = Math.max(r1, lerp(minInner, RAY_OUTER, k))
    line.setAttribute("x1", (CENTER + ux * r1).toFixed(3))
    line.setAttribute("y1", (CENTER + uy * r1).toFixed(3))
    line.setAttribute("x2", (CENTER + ux * r2).toFixed(3))
    line.setAttribute("y2", (CENTER + uy * r2).toFixed(3))
    const alpha = k < 0.16 ? k / 0.16 : 1
    line.setAttribute("opacity", alpha.toFixed(3))
  }

  let raysHidden = false
  const hideAllRays = (): void => {
    if (raysHidden) return
    raysHidden = true
    for (const line of rayLines) line.setAttribute("opacity", "0")
  }

  const renderFrame = (ms: number): void => {
    if (toTheme === "light") {
      // Sun -> Moon (500ms, snappy):
      // Phase 1 (0–150ms): rays retract cleanly (diagonals 0–75ms, cardinals 16–90ms)
      // while core holds compact, then solar ring opens 3.6 -> 7.6 (50–150ms).
      // Phase 2 (150–225ms): crisp totality ring breath (7.6 -> 7.95 -> 7.6).
      // Phase 3 (225–500ms): snappy easeOutQuart crescent carve (22.3, 1.7) -> (16.95, 7.05).
      if (ms < 150) {
        const R = ms <= 50 ? SUN_R : lerp(SUN_R, ECLIPSE_R, easeInOutCubic((ms - 50) / 100))
        paintPureRing(R)
        for (let i = 0; i < SUN_RAYS.length; i += 1) {
          const cardinal = SUN_RAYS[i][2]
          const start = cardinal ? 16 : 0
          const rayT = easeOutCubic((ms - start) / 75)
          paintRay(i, 1 - rayT, R)
        }
      } else if (ms < 225) {
        hideAllRays()
        const breath = Math.sin(((ms - 150) / 75) * Math.PI)
        paintPureRing(ECLIPSE_R + 0.35 * breath)
      } else {
        hideAllRays()
        paintCarve(easeOutQuart((ms - 225) / (DURATION_MS - 225)))
      }
      return
    }

    // Moon -> Sun (500ms, snappy):
    // Phase 1 (0–185ms): easeInOutCubic un-carve (16.95, 7.05) -> (22.3, 1.7), ring 9.0 -> 7.6.
    // Phase 2 (185–255ms): crisp totality ring breath (7.6 -> 7.95 -> 7.6).
    // Phase 3 (255–500ms): ring snaps 7.6 -> 3.6 first (255–340ms), then rays
    // burst outward from 275ms (cardinals +25ms ahead of diagonals) over ~190ms.
    if (ms < 185) {
      hideAllRays()
      paintCarve(1 - easeInOutCubic(ms / 185))
    } else if (ms < 255) {
      hideAllRays()
      const breath = Math.sin(((ms - 185) / 70) * Math.PI)
      paintPureRing(ECLIPSE_R + 0.35 * breath)
    } else {
      const R = lerp(ECLIPSE_R, SUN_R, easeOutQuart((ms - 255) / 85))
      paintPureRing(R)
      for (let i = 0; i < SUN_RAYS.length; i += 1) {
        const delay = SUN_RAYS[i][2] ? 275 : 300
        const rayT = easeOutQuart((ms - delay) / 195)
        paintRay(i, rayT, R)
      }
    }
  }

  let rafId = 0
  let finished = false
  let startTime: number | null = null

  const cleanup = (): void => {
    if (finished) return
    finished = true
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (activeTransitions.get(host) === cleanup) activeTransitions.delete(host)
    svg.remove()
    for (let i = restores.length - 1; i >= 0; i -= 1) restores[i]()
  }

  activeTransitions.set(host, cleanup)
  renderFrame(0)

  const tick = (now: number): void => {
    if (finished) return
    if (startTime === null) startTime = now
    const elapsed = now - startTime
    if (elapsed >= DURATION_MS) {
      renderFrame(DURATION_MS)
      cleanup()
      onDone()
      return
    }
    renderFrame(elapsed)
    rafId = requestAnimationFrame(tick)
  }

  rafId = requestAnimationFrame(tick)
  return cleanup
}

/**
 * Pure-flat `Sun` hover story (`holds: true`):
 * The 8 rays breathe gently outward along their radial axes (cardinals leading
 * diagonals by 40ms) while turning a calm 22.5° about `(12, 12)`. Zero scaling;
 * reverses cleanly to exact rest on leave.
 */
export function runSunHover(svg: SVGSVGElement): EclipseHoverRun | null {
  if (typeof svg.animate !== "function") return null
  const rays = Array.from(svg.querySelectorAll<SVGPathElement>("path"))
  if (rays.length < 8) return null

  const anims: Animation[] = []
  const restores: Array<() => void> = []
  const reach = 1.35

  rays.slice(0, 8).forEach((ray, index) => {
    const [ux, uy, cardinal] = SUN_RAYS[index]
    const dx = Number((ux * reach).toFixed(2))
    const dy = Number((uy * reach).toFixed(2))
    const prevOrigin = ray.style.transformOrigin
    const hadStyle = ray.hasAttribute("style")
    ray.style.transformOrigin = "12px 12px"
    restores.push(() => {
      ray.style.transformOrigin = prevOrigin
      if (!hadStyle && !ray.getAttribute("style")) ray.removeAttribute("style")
    })
    anims.push(
      ray.animate(
        [
          { transform: "rotate(0deg) translate(0px, 0px)" },
          { transform: `rotate(22.5deg) translate(${dx}px, ${dy}px)` },
        ],
        {
          duration: 360,
          delay: cardinal ? 0 : 40,
          easing: EASE_OUT,
          fill: "both",
        }
      )
    )
  })

  return {
    holds: true,
    anims,
    actorAnims: [],
    cleanup: () => {
      for (const anim of anims) {
        try {
          anim.cancel()
        } catch {
          // Animation may already be idle.
        }
      }
      for (const restore of restores) restore()
      for (const extra of svg.querySelectorAll("[data-de-fx]")) extra.remove()
    },
    leaving: false,
    token: 0,
  }
}

/**
 * Pure-flat `Moon` hover story (`holds: true`):
 * The crescent tilts `-8°` as a subtle flat eclipse-preview arc and two crisp
 * flat four-point star glints bloom calmly in its hollow sky (`3` `[data-de-fx]`
 * nodes, zero scaling, clean reverse on leave).
 */
export function runMoonHover(svg: SVGSVGElement): EclipseHoverRun | null {
  if (typeof svg.animate !== "function") return null
  const crescent = svg.querySelector<SVGPathElement>("path")
  if (!crescent) return null

  const anims: Animation[] = []
  const restores: Array<() => void> = []

  const prevOrigin = crescent.style.transformOrigin
  const hadStyle = crescent.hasAttribute("style")
  crescent.style.transformOrigin = "12px 12px"
  restores.push(() => {
    crescent.style.transformOrigin = prevOrigin
    if (!hadStyle && !crescent.getAttribute("style")) crescent.removeAttribute("style")
  })
  anims.push(
    crescent.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(-8deg)" }], {
      duration: 360,
      easing: EASE_OUT,
      fill: "both",
    })
  )

  // Subtle flat eclipse-preview arc completing the upper-right lunar circle.
  const previewArc = fxEl("path", {
    d: arcPath(9.2, -68, -22),
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.25,
    "stroke-linecap": "round",
    "stroke-dasharray": 8,
  })
  previewArc.style.strokeWidth = "1.25"

  // Two crisp flat four-point star glints spaced cleanly inside the hollow sky.
  const starPrimary = fxEl("path", {
    d: fourPointStarPath(15.1, 6.6, 1.6),
    fill: "currentColor",
    stroke: "none",
  })
  starPrimary.style.transformOrigin = "15.1px 6.6px"

  const starSecondary = fxEl("path", {
    d: fourPointStarPath(17.8, 8.6, 1.15),
    fill: "currentColor",
    stroke: "none",
  })
  starSecondary.style.transformOrigin = "17.8px 8.6px"

  svg.append(previewArc, starPrimary, starSecondary)

  anims.push(
    previewArc.animate(
      [
        { strokeDashoffset: 8, opacity: 0 },
        { strokeDashoffset: 0, opacity: 0.55 },
      ],
      { duration: 320, delay: 40, easing: EASE_OUT, fill: "both" }
    ),
    starPrimary.animate(
      [
        { opacity: 0, transform: "translate(0px, 1.2px) rotate(-20deg)" },
        { opacity: 1, transform: "translate(0px, 0px) rotate(0deg)" },
      ],
      { duration: 260, delay: 70, easing: EASE_OUT, fill: "both" }
    ),
    starSecondary.animate(
      [
        { opacity: 0, transform: "translate(0px, 1.0px) rotate(20deg)" },
        { opacity: 1, transform: "translate(0px, 0px) rotate(0deg)" },
      ],
      { duration: 240, delay: 160, easing: EASE_OUT, fill: "both" }
    )
  )

  return {
    holds: true,
    anims,
    actorAnims: [],
    cleanup: () => {
      for (const anim of anims) {
        try {
          anim.cancel()
        } catch {
          // Animation may already be idle.
        }
      }
      for (const restore of restores) restore()
      for (const extra of svg.querySelectorAll("[data-de-fx]")) extra.remove()
    },
    leaving: false,
    token: 0,
  }
}
