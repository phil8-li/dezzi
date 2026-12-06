/**
 * The accent colors a person can choose, and the tone ramp the avatar wears.
 *
 * One list for every surface: the editor's tokens build an accent set per
 * entry (`tokens.ts`), the start screen draws the swatches from it, and the
 * avatar's fur is `accentRamp` of the chosen hex. Indigo is the color the
 * product shipped with, so it is the default and its ramp must not move: the
 * app icon is drawn in it.
 *
 * No DOM here. The start screen and the Mac desk import this through
 * `dist/tokens.mjs` and `dist/avatar.mjs`, which run in Node.
 */

export const ACCENT_COLORS = [
  { id: "indigo", name: "Indigo", hex: "#4a5df9" },
  { id: "red", name: "Red", hex: "#ff4d3d" },
  { id: "orange", name: "Orange", hex: "#ff8a1f" },
  { id: "yellow", name: "Yellow", hex: "#f5b700" },
  { id: "green", name: "Green", hex: "#1fb86a" },
  { id: "teal", name: "Teal", hex: "#12a5b8" },
  { id: "violet", name: "Violet", hex: "#8b5cf6" },
  { id: "pink", name: "Pink", hex: "#f0489b" },
] as const

export type AccentId = (typeof ACCENT_COLORS)[number]["id"]

export const DEFAULT_ACCENT: AccentId = "indigo"

export function isAccentId(value: unknown): value is AccentId {
  return ACCENT_COLORS.some((accent) => accent.id === value)
}

/** The hex of an accent, or the default's for anything else. */
export function accentHex(id: unknown): string {
  return (ACCENT_COLORS.find((accent) => accent.id === id) ?? ACCENT_COLORS[0]).hex
}

/**
 * The avatar's tones, lightest first. `k400` is the accent itself; `ink` is
 * the near-black the pupils are drawn in, tinted a little toward the accent.
 */
export const AVATAR_TONES = ["k50", "k100", "k200", "k300", "k400", "k500", "k600", "k700", "k800", "k900", "ink"] as const
export type AvatarTone = (typeof AVATAR_TONES)[number]
export type AvatarRamp = Record<AvatarTone, string>

/**
 * One accent in, every tone the avatar paints out. The steps are taken in
 * OKLCH so a tone keeps the accent's hue: lightness moves, and chroma is given
 * up only where sRGB cannot show the color.
 *
 * The light steps have a ceiling each. Without one a light accent (yellow,
 * orange) asks for a lightness above white, and two steps land on the same
 * color or swap order. Indigo sits far below every ceiling, so its ramp is
 * the one the app icon was approved in.
 */
export function accentRamp(hex: string): AvatarRamp {
  const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
  const digits = hex.replace("#", "")
  const r = toLinear(parseInt(digits.slice(0, 2), 16) / 255)
  const g = toLinear(parseInt(digits.slice(2, 4), 16) / 255)
  const b = toLinear(parseInt(digits.slice(4, 6), 16) / 255)
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  const C = Math.hypot(A, B)
  const H = Math.atan2(B, A)
  const linear = (l: number, c: number) => {
    const a = c * Math.cos(H)
    const bb = c * Math.sin(H)
    const x = (l + 0.3963377774 * a + 0.2158037573 * bb) ** 3
    const y = (l - 0.1055613458 * a - 0.0638541728 * bb) ** 3
    const z = (l - 0.0894841775 * a - 1.291485548 * bb) ** 3
    return [
      4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
      -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
      -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
    ]
  }
  // Out of gamut: give up chroma, keep the lightness and the hue.
  const tone = (l: number, c: number) => {
    l = Math.min(0.985, Math.max(0.08, l))
    let rgb = linear(l, c)
    for (let i = 0; i < 40 && rgb.some((n) => n < -0.0005 || n > 1.0005); i++) {
      c *= 0.94
      rgb = linear(l, c)
    }
    return "#" + rgb.map((n) => Math.round(255 * toSrgb(Math.min(1, Math.max(0, n)))).toString(16).padStart(2, "0")).join("")
  }
  return {
    k50: tone(0.972, C * 0.16),
    k100: tone(Math.min(L + 0.27, 0.95), C * 0.5),
    k200: tone(Math.min(L + 0.18, 0.92), C * 0.78),
    k300: tone(Math.min(L + 0.09, 0.885), C * 0.96),
    k400: tone(L, C),
    k500: tone(L - 0.07, C),
    k600: tone(L - 0.14, C * 0.98),
    k700: tone(L - 0.22, C * 0.92),
    k800: tone(L - 0.3, C * 0.8),
    k900: tone(Math.min(L - 0.36, 0.22), C * 0.55),
    ink: tone(0.15, C * 0.2),
  }
}

/** The ramp as custom properties (`--de-av-k400: #4a5df9; …`) for a `style` attribute or a rule body. */
export function avatarToneDeclarations(hex: string): string {
  const ramp = accentRamp(hex)
  return AVATAR_TONES.map((name) => `--de-av-${name}:${ramp[name]}`).join(";")
}
