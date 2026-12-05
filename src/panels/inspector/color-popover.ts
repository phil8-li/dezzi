/**
 * The colour popover: one card, anchored to its row, that adjusts a colour in
 * place and picks a colour token. Every colour well opens it (Fill, Text
 * color, Stroke, an effect's colour, Selection colors, a Design options
 * colour), and a paint row's token field opens the same card with the caret in
 * Search.
 *
 * It replaced `<input type="color">`, which on a Mac opened the system's
 * detached colour panel: sRGB only, no tokens, and an edit filed on every move.
 * Here a drag previews on every selected layer and commits once on release,
 * so a drag is one undo step and one note, as a scrub is.
 *
 * The card itself is the token picker's (`token-picker.ts`): one surface, one
 * Escape, one outside press. This module owns the colour block on top of it,
 * the gestures, and finding the row again after the repaint its own commit
 * causes.
 */

import { clamp, clear, el } from "../../core/dom"
import { focusControl } from "../../core/focus"
import {
  colorText,
  cssColor,
  formatColor,
  hsvToRgb,
  parseColor,
  rgbToHsv,
  type ColorFormat,
  type ColorSpace,
  type ParsedColor,
} from "../../core/color-math"
import { previewLog, refused } from "./field"
import { openPicker, tokenListOf, type PickerHandle, type TokenListOptions } from "./token-picker"

export interface ColorRow {
  /** Finds the row again after a rebuild: the first match with the same `scope`. */
  find: string
  /** Whose colour it is (a selection key, a control path), so a re-find never retargets another's row. */
  scope: string
  /** The value's name, "Fill color": the card's title and the value field's. */
  title: string
  /** The colour as the row reports it. */
  value: string
  well: HTMLElement
  /** A paint row's token field, which opens the same card on its list. */
  field?: HTMLElement | null
  /** Right edges on the row's, as a paint row's card sits. */
  end?: boolean
  /** Off for a preview that is not an inline style write (a host control). */
  rewind?: boolean
  preview(value: string): void
  commit(value: string): void
}

const rows = new WeakMap<HTMLElement, ColorRow>()

interface Session {
  row: HTMLElement
  trigger: HTMLElement
  handle: PickerHandle | null
  retrigger(trigger: HTMLElement): void
}
let session: Session | null = null

/** Wires a row's well (and token field) to the popover. `row` is what `find` finds again. */
export function registerColorRow(row: HTMLElement, entry: ColorRow): void {
  rows.set(row, entry)
  for (const trigger of [entry.well, entry.field]) {
    trigger?.addEventListener("click", () => {
      if (session?.row !== row) openColorPopover(row, trigger)
      else if (session.trigger === trigger) session.handle?.close(true)
      else session.retrigger(trigger)
    })
  }
}

/** A colour with the row's alpha put back, unless the value brings its own. */
export function keepAlpha(next: string, alpha: number, hex: "rgba" | "digits" = "rgba"): string {
  const own = parseColor(next)
  const carries = /^#?(?:[0-9a-f]{4}|[0-9a-f]{8})$/i.test(next) || next.includes("/") || /^rgba?\((?:[^,]*,){3}/i.test(next)
  if (alpha >= 1 || carries || !own) return next
  const a = Math.round(alpha * 1000) / 1000
  if (own.format !== "hex") return next.replace(/\)\s*$/, ` / ${a})`)
  if (hex === "digits") return `${formatColor(own.rgb, own.space, 1, "hex")}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`
  return `rgba(${own.rgb.map((n) => Math.round(n * 255)).join(",")},${a})`
}

/** The well's swatch: the colour at full opacity, as Figma's is. */
export function wellPaint(value: string): string {
  const parsed = parseColor(value)
  return parsed ? cssColor(parsed.rgb, parsed.space) : value
}

const sameColor = (a: string, b: string): boolean => {
  const [x, y] = [parseColor(a), parseColor(b)]
  return Boolean(x && y) && formatColor(x!.rgb, x!.space, 1, "hex") === formatColor(y!.rgb, y!.space, 1, "hex")
}

const listOf = (field: HTMLElement | null | undefined): TokenListOptions | null => {
  const list = field ? tokenListOf(field) : null
  return list ? { ...list, custom: undefined } : null
}

const anchorOf = (row: HTMLElement): HTMLElement => row.closest<HTMLElement>(".de-opt-row") ?? row

function openColorPopover(row: HTMLElement, opener: HTMLElement): void {
  let entry = rows.get(row) as ColorRow
  let fromWell = opener === entry.well

  /* ---- the colour, as hue, saturation and brightness in its own space ---- */
  let parsed: ParsedColor | null = null
  let space: ColorSpace = "srgb"
  let format: ColorFormat = "hex"
  let [h, s, v] = [0, 0, 0]
  const read = (value: string) => {
    parsed = parseColor(value)
    space = parsed?.space ?? "srgb"
    format = parsed?.format ?? "hex"
    const hsv = parsed ? rgbToHsv(parsed.rgb) : { h: 0, s: 0, v: 0 }
    ;[h, s, v] = [hsv.h, hsv.s, hsv.v]
  }
  read(entry.value)
  const out = () => formatColor(hsvToRgb(h, s, v), space, 1, format)
  /** The last value a commit wrote, so the repaint it causes does not reset a grey's hue. */
  let lastOut: string | null = null
  let shown = ""

  /* ---- the block ---- */
  const thumb = () => el("span", { class: "de-cpop-thumb" })
  const area = el(
    "div",
    { class: "de-cpop-area", role: "slider", tabindex: "0", "aria-label": "Saturation and brightness", "aria-valuemin": "0", "aria-valuemax": "100" },
    [thumb()]
  )
  const hue = el(
    "div",
    { class: "de-cpop-hue", role: "slider", tabindex: "0", "aria-label": "Hue", "aria-valuemin": "0", "aria-valuemax": "360" },
    [thumb()]
  )
  const input = el("input", { type: "text", spellcheck: "false", "aria-label": `${entry.title} value` }) as HTMLInputElement
  const box = el("div", { class: "de-field" }, [input])
  const hint = el("div", { class: "de-hint" })
  const block = el("div", { class: "de-cpop" })

  const layout = () => {
    clear(block)
    if (parsed) return block.append(area, hue, box)
    // A space the area cannot draw (lab, lch, hwb, rec2020) is never converted: it is typed.
    const fn = entry.value.trim().match(/^([a-z-]+)\(/i)?.[1]
    hint.textContent = `${fn ? `${fn}()` : entry.value.trim()} is kept as written. Type a value to change it.`
    block.append(box, hint)
  }
  const show = (text: string) => {
    shown = text
    if (document.activeElement !== input) input.value = text
  }
  const paint = () => {
    if (!parsed) return
    const pure = (degrees: number) => cssColor(hsvToRgb(degrees, 1, 1), space)
    const mode = space === "p3" ? " in display-p3" : ""
    area.style.backgroundImage = `linear-gradient(to top${mode}, #000, transparent), linear-gradient(to right${mode}, #fff, ${pure(h)})`
    hue.style.backgroundImage = `linear-gradient(to right${mode}, ${[0, 60, 120, 180, 240, 300, 360].map(pure).join(", ")})`
    const [areaThumb, hueThumb] = [area.firstElementChild as HTMLElement, hue.firstElementChild as HTMLElement]
    areaThumb.style.left = `${s * 100}%`
    areaThumb.style.top = `${(1 - v) * 100}%`
    areaThumb.style.background = cssColor(hsvToRgb(h, s, v), space)
    hueThumb.style.left = `${(h / 360) * 100}%`
    hueThumb.style.background = pure(h)
    area.setAttribute("aria-valuenow", String(Math.round(s * 100)))
    area.setAttribute("aria-valuetext", `Saturation ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`)
    hue.setAttribute("aria-valuenow", String(Math.round(h)))
    hue.setAttribute("aria-valuetext", `${Math.round(h)}°`)
  }

  /*
   * A gesture: a press and drag, or a run of held arrows. It previews through
   * the row (every selected layer), records those inline writes, and rewinds
   * them before its one commit, so the writer reads the true "from".
   *
   *   idle --press | arrow--> live (preview, then once per frame)
   *   live --release | last arrow up | a close--> idle, one commit (none when unchanged)
   *   live --Escape--> idle, rewound, nothing written
   */
  let gesture: { start: string; was: [number, number, number]; log: ReturnType<typeof previewLog> | null; frame: number } | null = null
  const held = new Set<string>()
  const begin = () => {
    gesture ??= { start: out(), was: [h, s, v], log: entry.rewind === false ? null : previewLog(), frame: 0 }
  }
  const draw = () => {
    paint()
    const value = out()
    show(colorText(value))
    entry.well.style.background = cssColor(hsvToRgb(h, s, v), space)
    if (gesture?.log) gesture.log.record(() => entry.preview(value))
    else entry.preview(value)
  }
  const queue = () => {
    if (!gesture || gesture.frame) return
    gesture.frame = requestAnimationFrame(() => {
      if (!gesture) return
      gesture.frame = 0
      draw()
    })
  }
  const finish = (commit: boolean) => {
    const live = gesture
    if (!live) return
    held.clear()
    if (live.frame) {
      cancelAnimationFrame(live.frame)
      live.frame = 0
      if (commit) draw()
    }
    gesture = null
    if (!commit) [h, s, v] = live.was
    const value = out()
    const write = commit && value !== live.start
    if (write) lastOut = value
    const done = () => {
      if (write) entry.commit(value)
    }
    if (live.log) live.log.rewind(done)
    else {
      if (!commit) entry.preview(entry.value)
      done()
    }
    if (!commit) {
      paint()
      show(colorText(entry.value))
      entry.well.style.background = wellPaint(entry.value)
    }
  }

  const drag = (target: HTMLElement, set: (x: number, y: number, rect: DOMRect) => void) => {
    let pressed = false
    target.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      pressed = true
      try {
        target.setPointerCapture(event.pointerId)
      } catch {
        // A synthetic or already-released pointer has nothing to capture.
      }
      focusControl(target)
      begin()
      set(event.clientX, event.clientY, target.getBoundingClientRect())
      draw()
    })
    target.addEventListener("pointermove", (event) => {
      if (!pressed || !gesture) return
      set(event.clientX, event.clientY, target.getBoundingClientRect())
      queue()
    })
    const release = () => {
      if (!pressed) return
      pressed = false
      finish(true)
    }
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) target.addEventListener(type, release)
  }
  const unit = (n: number) => clamp(Number.isFinite(n) ? n : 0, 0, 1)
  drag(area, (x, y, rect) => {
    s = unit((x - rect.left) / rect.width)
    v = unit(1 - (y - rect.top) / rect.height)
  })
  drag(hue, (x, _, rect) => {
    h = unit((x - rect.left) / rect.width) * 360
  })

  /** Arrow keys preview on each press; the keyup of the last one held commits, so a held key is one step. */
  const keys = (target: HTMLElement, step: (key: string, coarse: boolean) => (() => void) | null) => {
    target.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault()
        current.handle?.close(true)
        return
      }
      const apply = step(event.key, event.shiftKey)
      if (!apply) return
      event.preventDefault()
      begin()
      held.add(event.key)
      apply()
      draw()
    })
    target.addEventListener("keyup", (event) => {
      if (held.delete(event.key) && !held.size) finish(true)
    })
  }
  keys(area, (key, coarse) => {
    const d = coarse ? 0.1 : 0.01
    const move = ({ ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] } as Record<string, number[]>)[key]
    return move
      ? () => {
          s = unit(s + move[0])
          v = unit(v + move[1])
        }
      : null
  })
  keys(hue, (key, coarse) => {
    const d = coarse ? 10 : 1
    const next = ({ ArrowLeft: h - d, ArrowDown: h - d, ArrowRight: h + d, ArrowUp: h + d, Home: 0, End: 360 } as Record<string, number>)[key]
    return next === undefined ? null : () => (h = clamp(next, 0, 360))
  })

  /** Hex with or without `#`, any colour the maths reads, or what the browser accepts, kept as written. */
  const typed = (text: string): string | null => {
    const bare = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)
    if (bare) return `#${bare[1].toLowerCase()}`
    if (parseColor(text)) return text
    return typeof CSS !== "undefined" && CSS.supports?.("color", text) ? text : null
  }
  const commitTyped = () => {
    const text = input.value.trim()
    if (text === shown) return
    const next = typed(text)
    if (!next) {
      refused(box)
      input.value = shown
      return
    }
    // The repaint reads the row again: the typed value may be in another space.
    lastOut = null
    if (parseColor(next)) read(next)
    paint()
    input.value = colorText(next)
    shown = input.value
    entry.commit(next)
  }
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    commitTyped()
  })
  input.addEventListener("change", commitTyped)

  const landing = () => (fromWell ? (parsed ? area : input) : null)
  const current: Session = {
    row,
    trigger: opener,
    handle: null,
    retrigger(trigger) {
      fromWell = trigger === entry.well
      current.trigger = trigger
      current.handle?.retrigger(trigger, landing())
    },
  }
  session = current

  layout()
  paint()
  show(colorText(entry.value))
  current.handle = openPicker(
    opener,
    listOf(entry.field) ?? { title: entry.title, choices: [], selectedId: "", onCommit() {} },
    anchorOf(row),
    {
      block,
      land: landing(),
      end: entry.end ?? false,
      owns: (node) => entry.well.contains(node) || Boolean(entry.field?.contains(node)),
      escape() {
        if (gesture) {
          finish(false)
          return true
        }
        if (document.activeElement === input && input.value.trim() !== shown) {
          input.value = shown
          return true
        }
        return false
      },
      finish,
      refind() {
        const next = [...document.querySelectorAll<HTMLElement>(entry.find)].find(
          (node) => rows.get(node)?.scope === entry.scope
        )
        if (!next) return null
        entry = rows.get(next) as ColorRow
        current.row = next
        if (!fromWell && !entry.field) fromWell = true
        current.trigger = fromWell ? entry.well : (entry.field as HTMLElement)
        // Its own write coming back keeps its hue; an undo or an edit elsewhere is read anew.
        if (!gesture && !(lastOut && sameColor(entry.value, lastOut))) {
          const supported = Boolean(parsed)
          read(entry.value)
          if (supported !== Boolean(parsed)) layout()
          show(colorText(entry.value))
        }
        paint()
        return { field: current.trigger, anchor: anchorOf(next), list: listOf(entry.field) }
      },
      closed() {
        if (session === current) session = null
      },
    }
  )
}
