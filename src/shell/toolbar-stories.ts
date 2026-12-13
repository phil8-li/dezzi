/**
 * Authored pure-flat monochrome hover stories for the bottom toolbar icons.
 *
 * Every glyph in the strip acts out its own verb in flat `currentColor` ink
 * (no glows, shadows, gradients, 3D textures, or `scale()` transforms on
 * stroked geometry). Held stories stay while the pointer rests and reverse
 * smoothly on leave; one-shot stories breathe briefly at their defining beat
 * and settle back to exact rest with zero leftover `[data-de-fx]` nodes.
 *
 * `Sun` and `Moon` accept optional delegates (e.g. from `./theme-eclipse`)
 * while shipping pure-flat celestial defaults out of the box.
 */

import { avatarGlyph, type AvatarGlyph } from "../core/avatar"
import { after } from "../core/dom"
import { prefersReducedMotion } from "../core/motion"
import { tokens } from "../core/tokens"

const SVG_NS = "http://www.w3.org/2000/svg"
const HOVER_INTENT_MS = 50
const LEAVE_RATE = -1.4
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)"
const EASE_IN_OUT = "cubic-bezier(0.45, 0, 0.25, 1)"
let fxCounter = 0

export interface HoverRun {
  holds: boolean
  anims: Animation[]
  /** One-shot actor motion on a held story: plays once and does not reverse on leave. */
  actorAnims: Animation[]
  cleanup: () => void
  leaving: boolean
  token: number
}

export interface StoryBuilder {
  svg: SVGSVGElement
  filled: boolean
  svgNode: <K extends keyof SVGElementTagNameMap>(
    tag: K,
    attrs: Record<string, string | number>
  ) => SVGElementTagNameMap[K]
  track: (
    target: Element,
    frames: Keyframe[],
    options: KeyframeAnimationOptions,
    bucket?: "anims" | "actor"
  ) => Animation
  origin: (target: SVGElement, value: string) => void
  hideBase: (nodes: Iterable<SVGElement>) => void
  restore: (fn: () => void) => void
  nextId: (prefix: string) => string
  finish: (holds: boolean) => HoverRun
}

export type StoryHandler = (ctx: StoryBuilder) => HoverRun | null

export interface HoverStoryDelegates {
  Sun?: StoryHandler
  Moon?: StoryHandler
}

type StoryState =
  | { kind: "idle" }
  | { kind: "waiting"; timer: ReturnType<typeof setTimeout> }
  | { kind: "playing"; run: HoverRun; token: number }
  | { kind: "holding"; run: HoverRun; token: number }
  | { kind: "reversing"; run: HoverRun; token: number }

/** Per-button stop callbacks so state changes or clicks cancel in-flight hover FX cleanly. */
export const hoverResetters = new WeakMap<HTMLElement, () => void>()

export function resetHoverStory(button: HTMLElement): void {
  hoverResetters.get(button)?.()
}

function createSvgNode<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag)
  node.setAttribute("data-de-fx", "")
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}

function shownSvg(button: HTMLElement): SVGSVGElement | null {
  const swap = button.querySelector(".de-swap")
  if (!swap) return button.querySelector<SVGSVGElement>("svg[data-de-glyph]")
  const done = swap.classList.contains("de-swap--done")
  return swap.querySelector<SVGSVGElement>(done ? ".de-swap-done" : ".de-swap-rest")
}

/**
 * The inks the `Cursor` glyph is baked at (outline, filled), pinned by
 * `test/icon-cases.mjs` to `tools/icons/legacy-glyphs.json`. The blink frame
 * comes from the same `avatarGlyph` call so shut lids land on the drawn eyes.
 */
const CURSOR_INKS = { outline: 18, filled: 20 }
let cursorGlyphs: AvatarGlyph[] | null = null

function avatarBlink(
  svg: SVGSVGElement,
  filled: boolean
): { base: { all: SVGPathElement[]; eyes: SVGPathElement[] }; shut: SVGPathElement[] } | null {
  cursorGlyphs ??= [
    avatarGlyph("point", 24, CURSOR_INKS.outline, true),
    avatarGlyph("point", 24, CURSOR_INKS.filled),
  ]
  const paths = Array.from(svg.querySelectorAll<SVGPathElement>(":scope > path"))
  if (filled) {
    const d = paths.length === 1 ? paths[0].getAttribute("d") : null
    const glyph = cursorGlyphs.find((g) => g.body + g.eyes.join("") === d)
    if (!glyph) return null
    const lid = createSvgNode("path", {
      d: glyph.body + glyph.shut.join(""),
      "fill-rule": "evenodd",
      fill: "currentColor",
      stroke: "none",
    })
    return { base: { all: paths, eyes: [] }, shut: [lid] }
  }
  const eyes = paths.slice(1)
  const glyph = cursorGlyphs.find((g) => eyes.length === 2 && g.eyes.every((d, i) => eyes[i].getAttribute("d") === d))
  if (!glyph) return null
  const shut = glyph.shut.map((d) => createSvgNode("path", { d, fill: "currentColor", stroke: "none" }))
  return { base: { all: paths, eyes }, shut }
}

function createBuilder(svg: SVGSVGElement, filled: boolean): StoryBuilder {
  const anims: Animation[] = []
  const actorAnims: Animation[] = []
  const restores: Array<() => void> = []

  const track: StoryBuilder["track"] = (target, frames, options, bucket = "anims") => {
    const anim = target.animate(frames, options)
    ;(bucket === "actor" ? actorAnims : anims).push(anim)
    return anim
  }

  const origin = (target: SVGElement, value: string): void => {
    const prev = target.style.transformOrigin
    const hadStyle = target.hasAttribute("style")
    target.style.transformOrigin = value
    restores.push(() => {
      target.style.transformOrigin = prev
      if (!hadStyle && !target.getAttribute("style")) target.removeAttribute("style")
    })
  }

  const hideBase = (nodes: Iterable<SVGElement>): void => {
    for (const node of nodes) {
      const prev = node.style.opacity
      const hadStyle = node.hasAttribute("style")
      node.style.opacity = "0"
      restores.push(() => {
        node.style.opacity = prev
        if (!hadStyle && !node.getAttribute("style")) node.removeAttribute("style")
      })
    }
  }

  const restore = (fn: () => void): void => {
    restores.push(fn)
  }

  const nextId = (prefix: string): string => `de-fx-${prefix}-${++fxCounter}`

  const cleanup = (): void => {
    for (const anim of [...anims, ...actorAnims]) {
      try {
        anim.cancel()
      } catch {
        // Animation may already be idle.
      }
    }
    for (const fn of restores) fn()
    for (const extra of svg.querySelectorAll("[data-de-fx]")) extra.remove()
  }

  const finish = (holds: boolean): HoverRun => ({
    holds,
    anims,
    actorAnims,
    cleanup,
    leaving: false,
    token: 0,
  })

  return { svg, filled, svgNode: createSvgNode, track, origin, hideBase, restore, nextId, finish }
}

/** 1. Inspect (Cursor): avatar notices the pointer — one crisp blink, then a gentle lean toward its tip. */
function playCursor(ctx: StoryBuilder): HoverRun | null {
  const blink = avatarBlink(ctx.svg, ctx.filled)
  if (!blink) return null
  const { base, shut } = blink
  ctx.svg.append(...shut)
  const open = [1, 1, 0, 0, 1, 1]
  const offsets = [0, 0.12, 0.18, 0.88, 0.94, 1]
  const frames = (values: number[]): Keyframe[] => values.map((opacity, i) => ({ opacity, offset: offsets[i] }))
  for (const eye of base.eyes) ctx.track(eye, frames(open), { duration: 170 })
  for (const lid of shut) ctx.track(lid, frames(open.map((v) => 1 - v)), { duration: 170, fill: "both" })
  // Eyes first, then body: holds still while shut (>=100ms), peaks after eyes reopen (>=200ms),
  // holds a brief calm beat at the lean apex, and returns cleanly under 1 grid unit (<1px).
  for (const part of [...base.all, ...shut]) {
    ctx.track(
      part,
      [
        { transform: "translate(0px, 0px)", offset: 0 },
        { transform: "translate(0px, 0px)", offset: 0.23, easing: EASE_OUT },
        { transform: "translate(-0.42px, -0.46px)", offset: 0.47, easing: "linear" },
        { transform: "translate(-0.42px, -0.46px)", offset: 0.56, easing: tokens.ease },
        { transform: "translate(0px, 0px)", offset: 1 },
      ],
      { duration: 450 }
    )
  }
  return ctx.finish(false)
}

/** 1b. Inspect (CursorStandard): tactile nose-click press along the tip with 3 radial contact rays holding. */
function playCursorStandard(ctx: StoryBuilder): HoverRun | null {
  const path = ctx.svg.querySelector<SVGPathElement>("path")
  if (!path) return null
  ctx.track(
    path,
    [
      { transform: "translate(0px, 0px)", offset: 0, easing: EASE_OUT },
      { transform: "translate(-1.9px, -1.9px)", offset: 0.26, easing: "linear" },
      { transform: "translate(-1.9px, -1.9px)", offset: 0.44, easing: EASE_IN_OUT },
      { transform: "translate(0.22px, 0.22px)", offset: 0.8, easing: EASE_OUT },
      { transform: "translate(0px, 0px)", offset: 1 },
    ],
    { duration: 580 },
    "actor"
  )
  const rays: Array<{ d: string; len: number; dx: number; dy: number; delay: number }> = [
    { d: "M1.8 1.8 L-0.6 -0.6", len: 4.0, dx: -0.28, dy: -0.28, delay: 115 },
    { d: "M4.5 1.15 L5.0 -1.25", len: 3.4, dx: 0.08, dy: -0.32, delay: 150 },
    { d: "M1.15 4.5 L-1.25 5.0", len: 3.4, dx: -0.32, dy: 0.08, delay: 150 },
  ]
  for (const spec of rays) {
    const ray = ctx.svgNode("path", {
      d: spec.d,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.75,
      "stroke-linecap": "round",
      "stroke-dasharray": spec.len,
    })
    ctx.svg.append(ray)
    ctx.track(
      ray,
      [
        { strokeDashoffset: spec.len, opacity: 0, transform: "translate(0px, 0px)", offset: 0 },
        { strokeDashoffset: spec.len * 0.82, opacity: 1, transform: "translate(0px, 0px)", offset: 0.14 },
        {
          strokeDashoffset: 0,
          opacity: 1,
          transform: `translate(${spec.dx}px, ${spec.dy}px)`,
          offset: 0.72,
          easing: EASE_OUT,
        },
        { strokeDashoffset: 0, opacity: 1, transform: "translate(0px, 0px)", offset: 1 },
      ],
      { duration: 280, delay: spec.delay, easing: EASE_OUT, fill: "both" }
    )
  }
  return ctx.finish(true)
}

/** 2. Notes (MessageSquare): 3 typing dots land left-to-right on a tactile cadence and hold while hovered. */
function playMessageSquare(ctx: StoryBuilder): HoverRun | null {
  const xs = [8.4, 12.0, 15.6]
  const dotFrames: Keyframe[] = [
    { opacity: 0, transform: "translate(0px, 2.3px)", offset: 0, easing: EASE_OUT },
    { opacity: 1, transform: "translate(0px, -0.7px)", offset: 0.42, easing: EASE_IN_OUT },
    { opacity: 1, transform: "translate(0px, 0.18px)", offset: 0.74, easing: EASE_OUT },
    { opacity: 1, transform: "translate(0px, 0px)", offset: 1 },
  ]
  if (!ctx.filled) {
    xs.forEach((cx, index) => {
      const dot = ctx.svgNode("circle", { cx, cy: 12.0, r: 1.25, fill: "currentColor", stroke: "none" })
      ctx.svg.append(dot)
      ctx.track(dot, dotFrames, { duration: 300, delay: index * 75, fill: "both" })
    })
    return ctx.finish(true)
  }
  const path = ctx.svg.querySelector<SVGPathElement>("path")
  if (!path) return null
  const id = ctx.nextId("msg")
  const defs = ctx.svgNode("defs", {})
  const mask = document.createElementNS(SVG_NS, "mask")
  mask.setAttribute("id", id)
  mask.setAttribute("maskUnits", "userSpaceOnUse")
  mask.setAttribute("x", "0")
  mask.setAttribute("y", "0")
  mask.setAttribute("width", "24")
  mask.setAttribute("height", "24")
  const base = document.createElementNS(SVG_NS, "rect")
  base.setAttribute("x", "0")
  base.setAttribute("y", "0")
  base.setAttribute("width", "24")
  base.setAttribute("height", "24")
  base.setAttribute("fill", "white")
  base.setAttribute("stroke", "none")
  mask.append(base)
  xs.forEach((cx, index) => {
    const dot = document.createElementNS(SVG_NS, "circle")
    dot.setAttribute("cx", String(cx))
    dot.setAttribute("cy", "12.0")
    dot.setAttribute("r", "1.35")
    dot.setAttribute("fill", "black")
    dot.setAttribute("stroke", "none")
    mask.append(dot)
    ctx.track(dot, dotFrames, { duration: 300, delay: index * 75, fill: "both" })
  })
  defs.append(mask)
  ctx.svg.prepend(defs)
  path.setAttribute("mask", `url(#${id})`)
  ctx.restore(() => path.removeAttribute("mask"))
  return ctx.finish(true)
}

/** 3. Rulers (Ruler): two uniform-weight flat drafting guides pull out from the L-square edges and lock a flat registration dot at their intersection. */
function playRuler(ctx: StoryBuilder): HoverRun | null {
  const guides: Array<{ d: string; len: number; dx: number; dy: number; delay: number }> = [
    { d: "M16.5 12.2 V20.4", len: 8.5, dx: 0, dy: 0.3, delay: 0 },
    { d: "M12.2 16.5 H20.4", len: 8.5, dx: 0.3, dy: 0, delay: 65 },
  ]
  for (const spec of guides) {
    const line = ctx.svgNode("path", {
      d: spec.d,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.45,
      "stroke-linecap": "round",
      "stroke-dasharray": spec.len,
    })
    ctx.svg.append(line)
    ctx.track(
      line,
      [
        { strokeDashoffset: spec.len, opacity: 0, transform: "translate(0px, 0px)", offset: 0 },
        { strokeDashoffset: spec.len * 0.9, opacity: 1, transform: "translate(0px, 0px)", offset: 0.08 },
        {
          strokeDashoffset: 0,
          opacity: 1,
          transform: `translate(${spec.dx}px, ${spec.dy}px)`,
          offset: 0.76,
          easing: EASE_OUT,
        },
        { strokeDashoffset: 0, opacity: 1, transform: "translate(0px, 0px)", offset: 1 },
      ],
      { duration: 240, delay: spec.delay, easing: EASE_OUT, fill: "both" }
    )
  }
  // Single flat registration dot locking cleanly at the guide intersection (16.5, 16.5).
  const dot = ctx.svgNode("circle", {
    cx: 16.5,
    cy: 16.5,
    r: 1.15,
    fill: "currentColor",
    stroke: "none",
  })
  ctx.svg.append(dot)
  ctx.track(
    dot,
    [
      { opacity: 0, offset: 0 },
      { opacity: 1, offset: 1 },
    ],
    { duration: 150, delay: 140, easing: EASE_OUT, fill: "both" }
  )
  return ctx.finish(true)
}

/** 4. Canvas view (Grid2x2): joined grid opens into 4 reading-order artboard frames with calm spring spacing. */
function playGrid2x2(ctx: StoryBuilder): HoverRun | null {
  const spreadFrames = (dx: number, dy: number): Keyframe[] => [
    { transform: "translate(0px, 0px)", offset: 0, easing: EASE_OUT },
    { transform: `translate(${(dx * 1.12).toFixed(2)}px, ${(dy * 1.12).toFixed(2)}px)`, offset: 0.68, easing: EASE_IN_OUT },
    { transform: `translate(${dx}px, ${dy}px)`, offset: 1 },
  ]
  if (!ctx.filled) {
    const base = Array.from(ctx.svg.children).filter((child): child is SVGElement => child instanceof SVGElement)
    if (!base.length) return null
    ctx.hideBase(base)
    const frames: Array<[string, number, number]> = [
      ["M5.7 3.9 H12 V12 H3.9 V5.7 A1.8 1.8 0 0 1 5.7 3.9 Z", -1.8, -1.8],
      ["M12 3.9 H18.3 A1.8 1.8 0 0 1 20.1 5.7 V12 H12 Z", 1.8, -1.8],
      ["M3.9 12 H12 V20.1 H5.7 A1.8 1.8 0 0 1 3.9 18.3 Z", -1.8, 1.8],
      ["M12 12 H20.1 V18.3 A1.8 1.8 0 0 1 18.3 20.1 H12 Z", 1.8, 1.8],
    ]
    frames.forEach(([d, dx, dy], step) => {
      const card = ctx.svgNode("path", {
        d,
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 2,
        "stroke-linejoin": "round",
      })
      ctx.svg.append(card)
      ctx.track(card, spreadFrames(dx, dy), { duration: 340, delay: step * 55, fill: "both" })
    })
    return ctx.finish(true)
  }
  const base = ctx.svg.querySelector<SVGPathElement>("path")
  const d = base?.getAttribute("d")
  if (!base || !d) return null
  const subpaths = d.split(/(?=M)/).filter(Boolean)
  if (subpaths.length !== 4) return null
  // Source order is TL, BL, TR, BR; fan out in reading order TL, TR, BL, BR.
  const order: Array<[number, number, number]> = [
    [0, -1.65, -1.65],
    [2, 1.65, -1.65],
    [1, -1.65, 1.65],
    [3, 1.65, 1.65],
  ]
  ctx.hideBase([base])
  order.forEach(([subIndex, dx, dy], step) => {
    const tile = ctx.svgNode("path", { d: subpaths[subIndex], fill: "currentColor", stroke: "none" })
    ctx.svg.append(tile)
    ctx.track(tile, spreadFrames(dx, dy), { duration: 340, delay: step * 55, fill: "both" })
  })
  return ctx.finish(true)
}

/** 5 & 6. Undo / Redo: seamless rigid hook + arrowhead arcs around the U-bend center and settles cleanly. */
function playHistoryArrow(ctx: StoryBuilder, dir: -1 | 1): HoverRun | null {
  const parts = Array.from(ctx.svg.children).filter((child): child is SVGElement => child instanceof SVGElement)
  const headD = parts[0]?.getAttribute("d")
  if (!parts.length || !headD) return null
  const pivot = dir === -1 ? "13.5px 13.5px" : "10.5px 13.5px"
  // Merge the three abutting shaft/bend/tail primitives into one continuous path so rotating off-axis shows zero AA cracks.
  const hookD =
    dir === -1
      ? "M4.5 6 H13.5 A7.5 7.5 0 0 1 13.5 21 H9 V18.75 H13.5 A5.25 5.25 0 0 0 13.5 8.25 H4.5 Z"
      : "M19.5 6 H10.5 A7.5 7.5 0 0 0 10.5 21 H15 V18.75 H10.5 A5.25 5.25 0 0 1 10.5 8.25 H19.5 Z"

  ctx.hideBase(parts)
  const group = ctx.svgNode("g", {})
  const head = document.createElementNS(SVG_NS, "path")
  head.setAttribute("d", headD)
  head.setAttribute("fill", "currentColor")
  head.setAttribute("stroke", "none")
  const hook = document.createElementNS(SVG_NS, "path")
  hook.setAttribute("d", hookD)
  hook.setAttribute("fill", "currentColor")
  hook.setAttribute("stroke", "none")
  group.append(head, hook)
  ctx.svg.append(group)
  ctx.origin(group, pivot)
  ctx.track(
    group,
    [
      { transform: "translate(0px, 0px) rotate(0deg)", offset: 0, easing: EASE_OUT },
      { transform: `translate(${dir * 1.4}px, -0.2px) rotate(${dir * 13}deg)`, offset: 0.36, easing: "linear" },
      { transform: `translate(${dir * 1.4}px, -0.2px) rotate(${dir * 13}deg)`, offset: 0.5, easing: EASE_IN_OUT },
      { transform: `translate(${-dir * 0.2}px, 0px) rotate(${-dir * 1.4}deg)`, offset: 0.82, easing: EASE_OUT },
      { transform: "translate(0px, 0px) rotate(0deg)", offset: 1 },
    ],
    { duration: 480 }
  )
  return ctx.finish(false)
}

/** 7a. Theme in dark mode (Sun): pure-flat clockwise corona pulse with a brief luminous apex breath. */
function playSunDefault(ctx: StoryBuilder): HoverRun | null {
  const rays = Array.from(ctx.svg.querySelectorAll<SVGPathElement>("path"))
  if (rays.length < 8) return null
  const d = 1.75
  const diag = Number((d * Math.SQRT1_2).toFixed(2))
  // Clockwise from 12 o'clock in `legacy-glyphs.json` Sun path order.
  const wave: Array<[number, number, number]> = [
    [0, 0, -d],
    [7, diag, -diag],
    [5, d, 0],
    [3, diag, diag],
    [1, 0, d],
    [6, -diag, diag],
    [4, -d, 0],
    [2, -diag, -diag],
  ]
  wave.forEach(([rayIndex, dx, dy], step) => {
    const ray = rays[rayIndex]
    ctx.origin(ray, "12px 12px")
    ctx.track(
      ray,
      [
        { transform: "translate(0px, 0px) rotate(0deg)", offset: 0, easing: EASE_OUT },
        { transform: `translate(${dx}px, ${dy}px) rotate(6deg)`, offset: 0.36, easing: "linear" },
        { transform: `translate(${dx}px, ${dy}px) rotate(6deg)`, offset: 0.48, easing: EASE_IN_OUT },
        { transform: "translate(0px, 0px) rotate(0deg)", offset: 1 },
      ],
      { duration: 380, delay: step * 48 }
    )
  })
  return ctx.finish(false)
}

/** 7b. Theme in light mode (Moon): crescent cradles open as two flat night-sky stars emerge and hold. */
function playMoonDefault(ctx: StoryBuilder): HoverRun | null {
  const path = ctx.svg.querySelector<SVGPathElement>("path")
  if (!path) return null
  ctx.origin(path, "12px 12px")
  ctx.track(
    path,
    [
      { transform: "rotate(0deg)", offset: 0, easing: EASE_OUT },
      { transform: "rotate(-9deg)", offset: 0.7, easing: EASE_IN_OUT },
      { transform: "rotate(-7.5deg)", offset: 1 },
    ],
    { duration: 360, fill: "both" }
  )
  const star = ctx.svgNode("path", {
    d: "M16.8 3.1 V7.3 M14.7 5.2 H18.9",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.65,
    "stroke-linecap": "round",
    "stroke-dasharray": 4.5,
  })
  const dot = ctx.svgNode("circle", {
    cx: 20.4,
    cy: 8.1,
    r: 1.0,
    fill: "currentColor",
    stroke: "none",
  })
  ctx.svg.append(star, dot)
  ctx.track(
    star,
    [
      { strokeDashoffset: 4.5, opacity: 0, transform: "translate(0px, 1.3px)", offset: 0 },
      { strokeDashoffset: 3.6, opacity: 1, transform: "translate(0px, 0.8px)", offset: 0.18 },
      { strokeDashoffset: 0, opacity: 1, transform: "translate(0px, 0px)", offset: 1 },
    ],
    { duration: 280, delay: 45, easing: EASE_OUT, fill: "both" }
  )
  ctx.track(
    dot,
    [
      { opacity: 0, transform: "translate(0px, 1.4px)", offset: 0, easing: EASE_OUT },
      { opacity: 1, transform: "translate(0px, -0.3px)", offset: 0.68, easing: EASE_IN_OUT },
      { opacity: 1, transform: "translate(0px, 0px)", offset: 1 },
    ],
    { duration: 240, delay: 165, fill: "both" }
  )
  return ctx.finish(true)
}

/** 8 & 9. PanelLeft / PanelRight: outer window holds; divider glides open with flat shelves (outline) or filled pane retracts (filled). */
function playPanel(ctx: StoryBuilder, side: 1 | -1): HoverRun | null {
  const id = ctx.nextId("panel")
  const defs = ctx.svgNode("defs", {})
  const clip = document.createElementNS(SVG_NS, "clipPath")
  clip.setAttribute("id", id)
  clip.setAttribute("clipPathUnits", "userSpaceOnUse")
  const clipRect = document.createElementNS(SVG_NS, "rect")
  clipRect.setAttribute("x", "4.5")
  clipRect.setAttribute("y", "4.5")
  clipRect.setAttribute("width", "15")
  clipRect.setAttribute("height", "15")
  clipRect.setAttribute("rx", "2.25")
  clip.append(clipRect)
  defs.append(clip)

  if (!ctx.filled) {
    const divider = ctx.svg.querySelector<SVGRectElement>("rect")
    if (!divider) return null
    ctx.track(
      divider,
      [
        { transform: "translate(0px, 0px)", offset: 0, easing: EASE_OUT },
        { transform: `translate(${(side * 2.75).toFixed(2)}px, 0px)`, offset: 0.7, easing: EASE_IN_OUT },
        { transform: `translate(${(side * 2.5).toFixed(2)}px, 0px)`, offset: 1 },
      ],
      { duration: 340, fill: "both" }
    )
    const group = ctx.svgNode("g", { "clip-path": `url(#${id})` })
    const shelves =
      side === 1
        ? ["M6.35 9.35 H9.85", "M6.35 13.65 H9.15"]
        : ["M17.65 9.35 H14.15", "M17.65 13.65 H14.85"]
    shelves.forEach((d, index) => {
      const shelf = document.createElementNS(SVG_NS, "path")
      shelf.setAttribute("d", d)
      shelf.setAttribute("fill", "none")
      shelf.setAttribute("stroke", "currentColor")
      shelf.setAttribute("stroke-width", "1.45")
      shelf.setAttribute("stroke-linecap", "round")
      shelf.setAttribute("stroke-dasharray", "4")
      group.append(shelf)
      ctx.track(
        shelf,
        [
          { strokeDashoffset: 4, opacity: 0, offset: 0 },
          { strokeDashoffset: 3.3, opacity: 0.85, offset: 0.16 },
          { strokeDashoffset: 0, opacity: 0.85, offset: 1 },
        ],
        { duration: 220, delay: 110 + index * 70, easing: EASE_OUT, fill: "both" }
      )
    })
    ctx.svg.prepend(defs)
    ctx.svg.append(group)
    return ctx.finish(true)
  }

  const paths = Array.from(ctx.svg.querySelectorAll<SVGPathElement>("path"))
  const column = paths[1]
  if (!column) return null
  const group = ctx.svgNode("g", { "clip-path": `url(#${id})` })
  const clone = document.createElementNS(SVG_NS, "path")
  clone.setAttribute("d", column.getAttribute("d") ?? "")
  clone.setAttribute("fill", "currentColor")
  clone.setAttribute("stroke", "none")
  group.append(clone)
  ctx.hideBase([column])
  ctx.svg.prepend(defs)
  ctx.svg.append(group)
  ctx.track(
    clone,
    [
      { transform: "translate(0px, 0px)", offset: 0, easing: EASE_OUT },
      { transform: `translate(${(-side * 2.85).toFixed(2)}px, 0px)`, offset: 0.72, easing: EASE_IN_OUT },
      { transform: `translate(${(-side * 2.6).toFixed(2)}px, 0px)`, offset: 1 },
    ],
    { duration: 340, fill: "both" }
  )
  return ctx.finish(true)
}

/** 10. Hide editor (ToolClose): crossing arms pinch symmetrically inward toward center pivot via pure dashoffset (zero rotate/scale), breathe, and spring crisply back out. */
function playToolClose(ctx: StoryBuilder): HoverRun | null {
  const arms = Array.from(ctx.svg.querySelectorAll<SVGPathElement>("path"))
  if (arms.length < 2) return null
  ctx.hideBase(arms)
  // Four half-arms anchored at the (12, 12) crossing so positive dashoffset retracts every tip symmetrically inward.
  const halfArms: Array<{ d: string; delay: number }> = [
    { d: "M12 12 L5.6 5.6", delay: 0 },
    { d: "M12 12 L18.4 18.4", delay: 0 },
    { d: "M12 12 L18.4 5.6", delay: 40 },
    { d: "M12 12 L5.6 18.4", delay: 40 },
  ]
  for (const { d, delay } of halfArms) {
    const seg = ctx.svgNode("path", {
      d,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2.25,
      "stroke-linecap": "round",
      "stroke-dasharray": 9.2,
    })
    ctx.svg.append(seg)
    ctx.track(
      seg,
      [
        { strokeDashoffset: 0, offset: 0, easing: EASE_OUT },
        { strokeDashoffset: 2.7, offset: 0.34, easing: "linear" },
        { strokeDashoffset: 2.7, offset: 0.48, easing: EASE_OUT },
        { strokeDashoffset: 0, offset: 1 },
      ],
      { duration: 440, delay, fill: "both" }
    )
  }
  return ctx.finish(false)
}

export function runHoverStory(svg: SVGSVGElement, delegates?: HoverStoryDelegates): HoverRun | null {
  if (typeof svg.animate !== "function") return null
  const name = svg.getAttribute("data-de-glyph")
  const filled = svg.getAttribute("fill") === "currentColor"
  const ctx = createBuilder(svg, filled)

  switch (name) {
    case "Cursor":
      return playCursor(ctx)
    case "CursorStandard":
      return playCursorStandard(ctx)
    case "MessageSquare":
      return playMessageSquare(ctx)
    case "Ruler":
      return playRuler(ctx)
    case "Grid2x2":
      return playGrid2x2(ctx)
    case "ToolUndo":
      return playHistoryArrow(ctx, -1)
    case "ToolRedo":
      return playHistoryArrow(ctx, 1)
    case "Sun":
      return (delegates?.Sun ?? playSunDefault)(ctx)
    case "Moon":
      return (delegates?.Moon ?? playMoonDefault)(ctx)
    case "PanelLeft":
      return playPanel(ctx, 1)
    case "PanelRight":
      return playPanel(ctx, -1)
    case "ToolClose":
      return playToolClose(ctx)
    default:
      return null
  }
}

export function attachHoverStory(
  button: HTMLButtonElement,
  toolbar: HTMLElement,
  delegates?: HoverStoryDelegates
): () => void {
  let state: StoryState = { kind: "idle" }
  let seq = 0

  const stop = (): void => {
    if (state.kind === "waiting") {
      clearTimeout(state.timer)
      state = { kind: "idle" }
      return
    }
    if (state.kind === "idle") return
    const run = state.run
    state = { kind: "idle" }
    run.cleanup()
  }

  hoverResetters.set(button, stop)

  const watchFinish = (run: HoverRun, token: number): void => {
    void Promise.all(run.anims.map((anim) => anim.finished.catch(() => undefined))).then(() => {
      if (state.kind === "idle" || state.kind === "waiting") return
      if (state.run !== run || state.token !== token) return
      if (state.kind === "playing" || state.kind === "reversing") {
        state = { kind: "idle" }
        run.cleanup()
      }
    })
  }

  const onEnter = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return
    if (button.disabled || toolbar.classList.contains("de-toolbar--dragging") || prefersReducedMotion()) return
    // Re-entering a held story while it is still reversing resumes smoothly forward.
    if (state.kind === "reversing") {
      const token = ++seq
      const run = state.run
      run.leaving = false
      run.token = token
      state = { kind: "holding", run, token }
      for (const anim of run.anims) {
        anim.playbackRate = 1
        anim.play()
      }
      return
    }
    if (state.kind === "playing" || state.kind === "holding") return
    if (state.kind === "waiting") clearTimeout(state.timer)
    const timer = after(HOVER_INTENT_MS, () => {
      if (state.kind !== "waiting" || state.timer !== timer) return
      state = { kind: "idle" }
      if (button.disabled || toolbar.classList.contains("de-toolbar--dragging") || prefersReducedMotion()) return
      const svg = shownSvg(button)
      if (!svg) return
      const run = runHoverStory(svg, delegates)
      if (!run) return
      const token = ++seq
      run.token = token
      if (run.holds) {
        state = { kind: "holding", run, token }
      } else {
        state = { kind: "playing", run, token }
        watchFinish(run, token)
      }
    })
    state = { kind: "waiting", timer }
  }

  const leave = (): void => {
    if (state.kind === "waiting") {
      clearTimeout(state.timer)
      state = { kind: "idle" }
      return
    }
    if (state.kind !== "holding") return
    const run = state.run
    const token = ++seq
    run.leaving = true
    run.token = token
    state = { kind: "reversing", run, token }
    for (const anim of run.anims) {
      if (anim.playState === "idle") continue
      const end = Number(anim.effect?.getComputedTiming().endTime ?? 0)
      const now = typeof anim.currentTime === "number" ? anim.currentTime : end
      anim.currentTime = Math.max(0, Math.min(end, now))
      anim.playbackRate = LEAVE_RATE
      anim.play()
    }
    watchFinish(run, token)
  }

  button.addEventListener("pointerenter", onEnter)
  button.addEventListener("pointerleave", leave)
  button.addEventListener("pointercancel", leave)
  button.addEventListener("pointerdown", stop)

  return () => {
    stop()
    hoverResetters.delete(button)
    button.removeEventListener("pointerenter", onEnter)
    button.removeEventListener("pointerleave", leave)
    button.removeEventListener("pointercancel", leave)
    button.removeEventListener("pointerdown", stop)
  }
}
