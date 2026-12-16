/**
 * Color math for the color popover: sRGB, Display P3, OKLCH and OKLab, plus
 * HSV for the picking area.
 *
 * Ported from Scootch (https://scootch.dev), `src/system/lib/color.ts`, MIT,
 * Copyright (c) 2026 Sania Saleh. Its formats follow DialKit (MIT, Josh
 * Puckett). Both notices are in THIRD_PARTY_NOTICES.md.
 *
 * Changed from the original: `parseColor` also reads `rgb()`/`rgba()` in both
 * syntaxes, `color(srgb …)` and `oklab()`, because Chrome computes a color in
 * those spellings and Scootch's `parse` rejected the computed `rgb()` (its
 * picker opened at black for every color). `formatColor` also writes
 * `oklab()`, and its hex is six digits: alpha belongs to the row that owns it.
 * `colorText` is the one spelling a raw color reads in, on every paint row.
 */

export type ColorSpace = "srgb" | "p3"
export type ColorFormat = "hex" | "oklch" | "oklab" | "p3"
/** Gamma-encoded, 0–1, in its space. */
export type RGB = [number, number, number]
export interface ParsedColor {
  rgb: RGB
  space: ColorSpace
  a: number
  format: ColorFormat
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))
const round = (n: number, d = 3) => Number(n.toFixed(d))

/* ---- transfer + matrices (D65) ---- */
export const toLinear = (c: number) =>
  Math.abs(c) <= 0.04045 ? c / 12.92 : Math.sign(c) * ((Math.abs(c) + 0.055) / 1.055) ** 2.4
export const toGamma = (c: number) =>
  Math.abs(c) <= 0.0031308 ? 12.92 * c : Math.sign(c) * (1.055 * Math.abs(c) ** (1 / 2.4) - 0.055)
const mul = (m: number[][], v: number[]) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as RGB

const SRGB_TO_XYZ = [
  [0.4123907992659595, 0.357584339383878, 0.1804807884018343],
  [0.21263900587151036, 0.715168678767756, 0.07219231536073371],
  [0.01933081871559185, 0.11919477979462599, 0.9505321522496606],
]
const XYZ_TO_SRGB = [
  [3.2409699419045213, -1.5373831775700935, -0.4986107602930033],
  [-0.9692436362808798, 1.8759675015077206, 0.04155505740717561],
  [0.05563007969699361, -0.20397695888897657, 1.0569715142428786],
]
const P3_TO_XYZ = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.04511338185890264, 1.043944368900976],
]
const XYZ_TO_P3 = [
  [2.493496911941425, -0.9313836179191239, -0.40271078445071684],
  [-0.8294889695615747, 1.7626640603183463, 0.023624685841943577],
  [0.03584583024378447, -0.07617238926804182, 0.9568845240076872],
]

export function convert(rgb: RGB, from: ColorSpace, to: ColorSpace): RGB {
  if (from === to) return rgb
  const xyz = mul(from === "srgb" ? SRGB_TO_XYZ : P3_TO_XYZ, rgb.map(toLinear))
  return mul(to === "srgb" ? XYZ_TO_SRGB : XYZ_TO_P3, xyz).map(toGamma) as RGB
}

/* ---- OKLab / OKLCH (via linear sRGB, which is fine outside 0–1) ---- */
export function linearSrgbToOklab([r, g, b]: RGB): RGB {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function linearSrgbToOklch(rgb: RGB) {
  const [L, A, B] = linearSrgbToOklab(rgb)
  const C = Math.hypot(A, B)
  let H = (Math.atan2(B, A) * 180) / Math.PI
  if (H < 0) H += 360
  return { l: L, c: C, h: C < 1e-4 ? 0 : H }
}

export function oklabToLinearSrgb(L: number, A: number, B: number): RGB {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

const oklchToLinearSrgb = (L: number, C: number, H: number) =>
  oklabToLinearSrgb(L, C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180))

const p3ToLinearSrgb = (rgb: RGB) => mul(XYZ_TO_SRGB, mul(P3_TO_XYZ, rgb.map(toLinear)))
const p3ToOklch = (rgb: RGB) => linearSrgbToOklch(p3ToLinearSrgb(rgb))
const linearSrgbToP3 = (rgb: RGB) => mul(XYZ_TO_P3, mul(SRGB_TO_XYZ, rgb)).map(toGamma).map(clamp01) as RGB

/* ---- HSV (for the picking area, in whichever space is active) ---- */
export function rgbToHsv([r, g, b]: RGB): { h: number; s: number; v: number } {
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  let h = 0
  if (d) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max ? d / max : 0, v: max }
}

export function hsvToRgb(h: number, s: number, v: number): RGB {
  const f = (k: number) => {
    const x = (k + h / 60) % 6
    return v - v * s * Math.max(0, Math.min(x, 4 - x, 1))
  }
  return [f(5), f(3), f(1)]
}

/* ---- parse + format ---- */
const number = (part: string | undefined, percentOf = 1): number => {
  if (part === undefined || part === "none") return 0
  return part.endsWith("%") ? (Number.parseFloat(part) / 100) * percentOf : Number.parseFloat(part)
}

export function parseColor(value: string): ParsedColor | null {
  const v = value.trim()
  const hex = v.match(/^#?([0-9a-f]{3,8})$/i)
  if (hex) {
    let h = hex[1]
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("")
    if (h.length !== 6 && h.length !== 8) return null
    const n = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB
    return { rgb: n, space: "srgb", a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1, format: "hex" }
  }
  const fn = v.match(/^(rgba?|oklch|oklab|color)\(([^()]*)\)$/i)
  if (!fn) return null
  const name = fn[1].toLowerCase()
  // Comma syntax (`rgb(12, 140, 233, 0.5)`) puts alpha fourth; every other puts it after `/`.
  const [body, slash] = fn[2].split("/").map((x) => x.trim())
  const parts = body.split(/[\s,]+/).filter(Boolean)
  const alpha = slash ?? (name.startsWith("rgb") ? parts[3] : undefined)
  const rawAlpha = alpha === undefined ? 1 : number(alpha)
  if (!Number.isFinite(rawAlpha)) return null
  const a = clamp01(rawAlpha)
  if (name.startsWith("rgb")) {
    const rgb = parts.slice(0, 3).map((part) => number(part, 255) / 255) as RGB
    return rgb.length === 3 && rgb.every(Number.isFinite) ? { rgb: rgb.map(clamp01) as RGB, space: "srgb", a, format: "hex" } : null
  }
  if (name === "oklch" || name === "oklab") {
    const L = number(parts[0])
    const [x, y] = [number(parts[1], 0.4), number(parts[2], 0.4)]
    if (![L, x, y].every(Number.isFinite) || parts.length < 3) return null
    const linear = name === "oklch" ? oklchToLinearSrgb(L, x, y) : oklabToLinearSrgb(L, x, y)
    return { rgb: linearSrgbToP3(linear), space: "p3", a, format: name }
  }
  const space = parts[0]?.toLowerCase()
  if (space !== "display-p3" && space !== "srgb") return null
  const rgb = parts.slice(1, 4).map((part) => number(part)) as RGB
  if (rgb.length !== 3 || !rgb.every(Number.isFinite)) return null
  return space === "srgb"
    ? { rgb: rgb.map(clamp01) as RGB, space: "srgb", a, format: "hex" }
    : { rgb: rgb.map(clamp01) as RGB, space: "p3", a, format: "p3" }
}

export function formatColor(rgb: RGB, space: ColorSpace, a: number, to: ColorFormat): string {
  const alpha = a < 1 ? ` / ${round(a, 2)}` : ""
  if (to === "hex") {
    const srgb = convert(rgb, space, "srgb").map(clamp01)
    return `#${srgb.map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("")}`
  }
  const p3 = convert(rgb, space, "p3").map(clamp01) as RGB
  if (to === "p3") return `color(display-p3 ${p3.map((n) => round(n, 4)).join(" ")}${alpha})`
  if (to === "oklab") {
    const [L, A, B] = linearSrgbToOklab(p3ToLinearSrgb(p3))
    return `oklab(${round(L)} ${round(A)} ${round(B)}${alpha})`
  }
  const o = p3ToOklch(p3)
  return `oklch(${round(o.l)} ${round(o.c)} ${round(o.h, 2)}${alpha})`
}

/** A CSS color for an RGB in a space (for gradients and swatches). */
export const cssColor = (rgb: RGB, space: ColorSpace, a = 1) =>
  space === "srgb"
    ? `rgb(${rgb.map((n) => Math.round(clamp01(n) * 255)).join(" ")} / ${a})`
    : `color(display-p3 ${rgb.map((n) => round(clamp01(n), 4)).join(" ")} / ${a})`

/**
 * The one spelling of a raw color on screen: six uppercase hex digits with no
 * `#` for an sRGB color, the function without its alpha for a wide-gamut one,
 * anything else as written. Alpha is the row's opacity field, never repeated.
 */
export function colorText(value: string): string {
  const parsed = parseColor(value)
  if (!parsed) return value.trim()
  if (parsed.format === "hex") return formatColor(parsed.rgb, parsed.space, 1, "hex").slice(1).toUpperCase()
  return value.trim().replace(/\s*\/[^)]*\)$/, ")")
}

/**
 * Parses a user-typed color string (bare hex, CSS function, or named color)
 * into a canonical CSS color string, or null if invalid.
 */
export function parseTypedColor(raw: string, fallbackWithoutCssSupports = false): string | null {
  const text = raw.trim()
  if (!text) return null
  const bare = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)
  if (bare) return `#${bare[1].toLowerCase()}`
  if (parseColor(text)) return text
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") {
    return fallbackWithoutCssSupports ? text : null
  }
  return CSS.supports("color", text) ? text : null
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function parseAngleDeg(raw: string): number | null {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(raw)
  if (!match) return null
  const value = Number.parseFloat(match[1])
  if (!Number.isFinite(value)) return null
  const unit = (match[2] ?? "deg").toLowerCase()
  const deg = unit === "rad" ? (value * 180) / Math.PI : unit === "grad" ? value * 0.9 : unit === "turn" ? value * 360 : value
  return ((deg % 360) + 360) % 360
}

function parsePercent01(raw: string): number | null {
  if (!raw.endsWith("%")) return null
  const value = Number.parseFloat(raw.slice(0, -1))
  return Number.isFinite(value) ? clamp01(value / 100) : null
}

function parseAlpha(raw: string): number | null {
  const value = raw.endsWith("%") ? Number.parseFloat(raw.slice(0, -1)) / 100 : Number.parseFloat(raw)
  return Number.isFinite(value) ? clamp01(value) : null
}

/**
 * Pure-JS normalization of opaque sRGB literals (`#hex`, `rgb()`, `hsl()`,
 * `transparent`) into the exact `rgb(r, g, b)` / `rgba(0, 0, 0, 0)` spelling
 * Chrome's `getComputedStyle` produces, without touching the DOM or forcing a
 * style recalculation. Returns null for translucent, wide-gamut, named, or
 * context-dependent values so the caller can use Canvas2D or the DOM probe.
 */
export function normalizeSrgbCss(raw: string): string | null {
  const v = raw.trim()
  if (!v) return null
  const lower = v.toLowerCase()
  if (lower === "transparent") return "rgba(0, 0, 0, 0)"
  if (v.charCodeAt(0) === 35 /* # */) {
    const hex = v.slice(1)
    if (!/^[0-9a-f]+$/i.test(hex)) return null
    if (hex.length === 3) {
      const r = Number.parseInt(hex[0] + hex[0], 16)
      const g = Number.parseInt(hex[1] + hex[1], 16)
      const b = Number.parseInt(hex[2] + hex[2], 16)
      return `rgb(${r}, ${g}, ${b})`
    }
    if (hex.length === 6) {
      const r = Number.parseInt(hex.slice(0, 2), 16)
      const g = Number.parseInt(hex.slice(2, 4), 16)
      const b = Number.parseInt(hex.slice(4, 6), 16)
      return `rgb(${r}, ${g}, ${b})`
    }
    if (hex.length === 4 && (hex[3] === "f" || hex[3] === "F")) {
      const r = Number.parseInt(hex[0] + hex[0], 16)
      const g = Number.parseInt(hex[1] + hex[1], 16)
      const b = Number.parseInt(hex[2] + hex[2], 16)
      return `rgb(${r}, ${g}, ${b})`
    }
    if (hex.length === 8 && (hex.slice(6, 8) === "ff" || hex.slice(6, 8) === "FF")) {
      const r = Number.parseInt(hex.slice(0, 2), 16)
      const g = Number.parseInt(hex.slice(2, 4), 16)
      const b = Number.parseInt(hex.slice(4, 6), 16)
      return `rgb(${r}, ${g}, ${b})`
    }
    return null
  }
  const fn = /^(rgba?|hsla?)\(([^()]*)\)$/i.exec(v)
  if (!fn) return null
  const name = fn[1].toLowerCase()
  const body = fn[2].trim()
  if (!body || /none/i.test(body)) return null
  const slashIndex = body.indexOf("/")
  let main = body
  let alphaPart: string | undefined
  if (slashIndex !== -1) {
    if (body.indexOf("/", slashIndex + 1) !== -1) return null
    main = body.slice(0, slashIndex).trim()
    alphaPart = body.slice(slashIndex + 1).trim()
  }
  const parts = main.includes(",") ? main.split(",").map((p) => p.trim()) : main.split(/\s+/)
  if (parts.some((p) => !p)) return null
  if (alphaPart === undefined && parts.length === 4) {
    alphaPart = parts[3]
  } else if (parts.length !== 3) {
    return null
  }
  const alpha = alphaPart === undefined ? 1 : parseAlpha(alphaPart)
  if (alpha === null) return null
  // Translucent alpha serialization varies slightly across engines; only
  // short-circuit opaque (a === 1) and fully transparent (a === 0) here.
  if (alpha > 0 && alpha < 1) return null

  if (name === "rgb" || name === "rgba") {
    const channels: number[] = []
    for (let i = 0; i < 3; i += 1) {
      const p = parts[i]
      const n = p.endsWith("%") ? (Number.parseFloat(p.slice(0, -1)) / 100) * 255 : Number.parseFloat(p)
      if (!Number.isFinite(n)) return null
      channels.push(clampByte(n))
    }
    return alpha === 0 ? `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, 0)` : `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`
  }

  const h = parseAngleDeg(parts[0])
  const s = parsePercent01(parts[1])
  const l = parsePercent01(parts[2])
  if (h === null || s === null || l === null) return null
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r1 = 0, g1 = 0, b1 = 0
  if (h < 60) { r1 = c; g1 = x }
  else if (h < 120) { r1 = x; g1 = c }
  else if (h < 180) { g1 = c; b1 = x }
  else if (h < 240) { g1 = x; b1 = c }
  else if (h < 300) { r1 = x; b1 = c }
  else { r1 = c; b1 = x }
  const r = clampByte((r1 + m) * 255)
  const g = clampByte((g1 + m) * 255)
  const b = clampByte((b1 + m) * 255)
  return alpha === 0 ? `rgba(${r}, ${g}, ${b}, 0)` : `rgb(${r}, ${g}, ${b})`
}
