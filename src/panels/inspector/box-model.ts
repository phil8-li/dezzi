/**
 * The Spacing box: margin around padding around the content box, the model a
 * browser's inspector draws, one cell per side.
 *
 * Figma shows padding only for auto layout and has no margin, but every box on
 * a web page has both on all four sides. One control that nests them as CSS
 * does is accurate to the page and shorter than the rows it replaced (the
 * Padding row, Individual padding, and the Spacing token group).
 *
 * The cells keep the CSS shorthand's order in the DOM (top, right, bottom,
 * left; margin first), so Tab walks them as `margin: t r b l` reads; the
 * stylesheet places them by `grid-area`. A cell is an `<input>`:
 *
 *   idle      --type-->                         typing   (value !== committed)
 *   typing    --Enter | blur-->                 commit   (refused text shakes, the old text returns)
 *   typing    --Escape-->                       idle     (text reverts, blur)
 *   idle      --press, cell not focused-->      pressed  (nothing drawn yet)
 *   pressed   --release inside 3px-->           idle, caret in the cell, text selected
 *   pressed   --move 3px (dx - dy)-->           scrubbing (preview once per frame)
 *   scrubbing --release | panel rebuild-->      commit   (one write)
 *   scrubbing --Escape | pointercancel | lost capture--> idle, nothing written
 *
 * A press on a cell that already has focus places the caret natively. When
 * the project has tokens for the side, a still press and Enter on untouched
 * text also open the token list under the cell, with focus kept in the cell:
 * the arrows walk the list, Enter picks, typing or Escape closes it.
 *
 * The page answers the box: the pointer or focus on a cell publishes that
 * side as the store's `spacingPeek`, and the canvas shows its band and number
 * on every selected layer; the pointer anywhere else on the box asks for
 * every band. A scrub republishes every frame, so the band follows the value.
 *
 * The token states differ by shape as well as ink, as on every field: bound
 * shows the token's last name segment on the raised chip, matches the number
 * in the warning ink with a dotted underline, plain the number at full ink.
 */

import { el, isAutoMargin, round } from "../../core/dom"
import { withDezziListeners } from "../../core/focus"
import { chordLabel, isMac } from "../../core/keymap"
import { tokenDisplayName, tokensForProperty, type DesignTokenProperty } from "../../core/design-system"
import { getState, setState } from "../../core/store"
import { snapStep, spacingSteps, stepWrite, wholePixels, type Side, type SpacingStep } from "../../canvas/spacing-handles"
import { heldModifiers, installModifiers, onModifiersChange } from "../../canvas/modifiers"
import type { Selection, SpacingPeek } from "../../core/types"
import { SCRUB_THRESHOLD, evaluateNumeric, previewLog, refused, trackScrub, untrackScrub, type Scrub } from "./field"
import { closeTokenPicker } from "./token-picker"
import { SIDES, fieldToken } from "./token-row"
import { MIXED, computedOf, sectionWriters, selectedOf, sharedValue, writeEach } from "./multi"
import type { SectionContext } from "./index"

type Box = "margin" | "padding"

const AREA: Record<Side, string> = { top: "t", right: "r", bottom: "b", left: "l" }
const OPPOSITE: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" }

/** Displays with no padding of their own; `spacing-handles.ts` draws no band for them either. */
const TABLE_PARTS = /^table-(row|row-group|header-group|footer-group|column|column-group)$/

const sideName = (box: Box, side: Side): string => `${side[0].toUpperCase()}${side.slice(1)} ${box}`

const px = (style: CSSStyleDeclaration, property: string): number =>
  round(Number.parseFloat(style.getPropertyValue(property)) || 0)

/**
 * Typed units the cell cannot turn into the px it writes: a percentage of the
 * containing block, a viewport or glyph length, points. Stripping them wrote
 * "50%" as 50px, so they are refused; `rem` and `em` convert.
 */
const FOREIGN_UNIT = /\d\s*(%|ch|vh|vw|pt|deg)/i

/**
 * A side the page writes in a unit the cell does not show (`10%`, `1.5rem`).
 * `getComputedStyle` gives only the used px, so the inline value is read
 * first, then the style map, which keeps a percentage (em and rem compute to
 * px there, so only an inline one is seen).
 */
function writtenUnit(element: Element, property: string): string | null {
  let literal = (element as HTMLElement).style?.getPropertyValue(property).trim() ?? ""
  if (!literal) {
    try {
      literal = String(element.computedStyleMap?.().get(property) ?? "")
    } catch {}
  }
  return /^-?[\d.]+(%|r?em|vh|vw|ch|pt)$/i.test(literal) ? literal : null
}

/** Why CSS ignores this side on this display, or null when it does not. */
function ignored(box: Box, side: Side, display: string): string | null {
  if (box === "padding") return TABLE_PARTS.test(display) ? "a table row ignores it" : null
  if (display === "table-cell") return "a table cell ignores it"
  return display === "inline" && (side === "top" || side === "bottom") ? "an inline element ignores it" : null
}

/** ⌥ adds the opposite side and ⌥⇧ sets all four, as on the canvas. */
const sidesFor = (side: Side, alt: boolean, shift: boolean): Side[] =>
  alt && shift ? [...SIDES] : alt ? [side, OPPOSITE[side]] : [side]

/** A chord as the shortcuts sheet prints it: ⌥ on a Mac, Alt elsewhere. */
const keyName = (chord: { alt?: boolean; shift?: boolean }) => chordLabel(chord, isMac()).replace(/\+$/, "")

/** "Set top margin", "Set left and right padding", "Set margin". */
function summary(box: Box, sides: Side[]): string {
  if (sides.length === 4) return `Set ${box}`
  if (sides.length === 2) return `Set ${sides.includes("top") ? "top and bottom" : "left and right"} ${box}`
  return `Set ${sides[0]} ${box}`
}

/** The Spacing box for the primary selection, or null for an element with no box. */
export function boxModelRow(context: SectionContext): HTMLElement | null {
  const { selection, computed } = context
  const element = selection.element
  const display = computed.display
  if (display === "none" || display === "contents") return null
  if (element instanceof SVGElement && element.tagName.toLowerCase() !== "svg") return null
  installModifiers()
  const { apply } = sectionWriters(context)
  // A typed em is the primary's own font size, as CSS reads it on a margin or padding.
  const parse = (raw: string) =>
    FOREIGN_UNIT.test(raw) ? null : evaluateNumeric(raw, () => Number.parseFloat(computed.fontSize) || 16)
  /** Each cell's side, with the primary's badge text as it stands. */
  const peeks = new Map<Element, () => SpacingPeek>()

  const cell = (box: Box, side: Side): HTMLElement => {
    const property = `${box}-${side}`
    const name = sideName(box, side)
    const auto = (entry: Selection) => box === "margin" && isAutoMargin(entry.element, side)
    const shared = sharedValue(context, (style, entry) => (auto(entry) ? "auto" : px(style, property)))
    const reason = ignored(box, side, display)
    const token = reason ? undefined : fieldToken(context, [property as DesignTokenProperty], name, property)
    const bound = token?.bound
    const match = token?.match?.name
    // A 32px cell holds the token's last name segment (`md`, the `6` of `space-6`); the tooltip says it whole.
    const text = bound ? token?.leaf ?? bound : shared === null ? "—" : String(shared)
    const state = bound ? "bound" : shared === null || shared === 0 ? "muted" : match ? "match" : "plain"
    // The cell shows the used px; the tooltip says how the page wrote it, before a change rewrites it in px.
    const written = bound || reason || typeof shared !== "number" ? null : writtenUnit(element, property)
    const tip = reason
      ? `${name}: ${reason}`
      : bound
        ? `${name}: ${bound}${typeof shared === "number" ? ` (${shared}px)` : ""}`
        : written
          ? `${name}: ${written} (${text}px). A change writes px`
          : match
          ? `${name}: equal to ${match}, not bound. Pick it to use the token`
          : shared === null
            ? `${name}: ${MIXED}`
            : shared === "auto"
              ? `${name}: auto, takes the free space`
              : shared < 0
                ? `${name}: negative, it overlaps its neighbor`
                : text.length > 4 ? `${name}: ${text}px` : name
    const said = reason
      ? `${reason[0].toUpperCase()}${reason.slice(1)}.`
      : [
          bound ? `Uses ${bound}. Type a number to replace it.` : match ? `Equal to ${match}, not bound.` : shared === null ? `${MIXED}.` : "",
          written ? `Written as ${written}; a change writes px.` : "",
          token ? "Enter opens spacing tokens." : "",
          `${keyName({ alt: true })} also changes the opposite side, ${keyName({ alt: true, shift: true })} all four.`,
        ].filter(Boolean).join(" ")
    const input = el("input", {
      type: "text",
      inputmode: "decimal",
      class: "de-box-cell",
      "aria-label": name,
      title: tip,
      "aria-description": said,
      value: text,
      disabled: Boolean(reason),
      "data-de-field": `box.${box}.${side}`,
      "data-de-state": state,
      ...(token ? { role: "combobox", "aria-haspopup": "listbox", "aria-expanded": "false" } : {}),
    }) as HTMLInputElement
    input.style.gridArea = AREA[side]
    let committed = text
    let scrub: Scrub | null = null

    /** A layer's own number on this side: an auto margin counts as its used pixels. */
    const own = (entry: Selection) => px(computedOf(context, entry), property)
    /** Padding stops at 0; a margin can pull in. */
    const floor = (value: number) => (box === "padding" ? Math.max(0, value) : value)
    const openList = () => token?.open(input, input, { keepFocus: true, nearestTo: own(selection) })
    peeks.set(input, () => ({ box, side, label: bound ?? (shared === "auto" ? "auto" : String(own(selection))) }))
    const settle = (next: string) => {
      committed = next
      input.value = next
      input.defaultValue = next
    }
    const write = (sides: Side[], value: string) =>
      apply(sides.map((each) => ({ property: `${box}-${each}`, value })), summary(box, sides))

    const commitText = (alt = false, shift = false) => {
      const raw = input.value.trim()
      const keyword = box === "margin" && /^auto$/i.test(raw)
      const parsed = keyword ? null : parse(raw)
      if (!keyword && parsed === null) {
        refused(input)
        input.value = committed
        return
      }
      const next = keyword ? "auto" : String(floor(round(parsed as number)))
      settle(next)
      write(sidesFor(side, alt, shift), keyword ? next : `${next}px`)
    }

    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault()
        if (input.value !== committed) commitText(event.altKey, event.shiftKey)
        else openList()
      } else if (event.key === "Escape") {
        event.preventDefault()
        input.value = committed
        input.blur()
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        // Kept from the canvas, which would nudge the selection.
        event.preventDefault()
        const delta = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1)
        const sides = sidesFor(side, event.altKey, event.shiftKey)
        // A typed draft is the value to step from; with none, each layer steps
        // from its own value, so a Mixed side stays mixed.
        const draft = input.value !== committed ? parse(input.value.trim()) : null
        const from = (entry: Selection) => draft ?? own(entry)
        writeEach(context, summary(box, sides), (entry) =>
          sides.map((each) => ({ property: `${box}-${each}`, value: `${floor(round(from(entry) + delta))}px` }))
        )
        settle(String(floor(round(from(selection) + delta))))
      }
    })
    input.addEventListener("input", () => closeTokenPicker(input))
    // The shell's focus guard focuses a chrome field at pointerdown, before
    // this cell's own handler runs, so `activeElement` alone made every press a
    // caret press. Focus counts as held only from the task after it arrived:
    // the guard's focus and the press it serves share one task.
    let held = false
    let settling = 0
    input.addEventListener("focus", () => {
      settling = window.setTimeout(() => (held = input === document.activeElement), 0)
    })
    // Not on a cell the rebuild removed: Chrome blurs a removed input, and the
    // commit would run the last edit again (`numberField` says why).
    input.addEventListener("blur", () => {
      window.clearTimeout(settling)
      held = false
      if (input.isConnected && input.value !== committed) commitText()
    })

    input.addEventListener("pointerdown", (event) => {
      if (input.disabled || scrub || event.button !== 0 || (held && document.activeElement === input)) return
      event.preventDefault()
      input.setPointerCapture?.(event.pointerId)
      const startX = event.clientX
      const startY = event.clientY
      // Auto, a bound token and Mixed all start from the primary's used pixels.
      const start = own(selection)
      const steps: SpacingStep[] = spacingSteps(property as DesignTokenProperty, tokensForProperty(property as DesignTokenProperty))
      const layers = selectedOf(context)
      // Each layer's inline sides as found, for a side ⌥ lets go of mid-scrub.
      const found = layers.map((entry) => SIDES.map((each) => entry.element.style.getPropertyValue(`${box}-${each}`)))
      const previews = previewLog()
      let moving = false
      let frame = 0
      let travel = 0
      let coarse = false
      let latest: { value: number; step: SpacingStep | null; sides: Side[] } = { value: start, step: null, sides: [side] }

      // Under the shell's guard `preventDefault` above is a no-op, so the
      // browser's text drag runs beside the scrub and selected the digits it
      // passed over, and they stayed selected after the release. Cancelling
      // `mousemove` or `selectstart`, or `user-select`, does not stop it in
      // Chrome (measured), so a scrub puts the caret back at the end before
      // each frame it draws, and on every selection change the drag makes while
      // the pointer holds still.
      const unselect = () => {
        const end = input.value.length
        if (moving && (input.selectionStart !== end || input.selectionEnd !== end)) input.setSelectionRange(end, end)
      }
      const draw = () => {
        frame = 0
        unselect()
        setState({ spacingPeek: { box, side, label: latest.step ? tokenDisplayName(latest.step.token) : String(latest.value) } })
        previews.record(() => {
          layers.forEach((entry, index) => {
            SIDES.forEach((each, at) => {
              const value = latest.sides.includes(each) ? `${latest.value}px` : found[index][at]
              entry.element.style.setProperty(`${box}-${each}`, value)
            })
          })
        })
      }
      /** The value and sides the pointer and the keys ask for now. */
      const answer = () => {
        const held = heldModifiers()
        const raw = start + travel * (coarse ? 10 : 1)
        // The magnet only pulls a value of 0 or more; a margin below 0 keeps its pixel.
        const step = held.mod || (box === "margin" && raw < 0) ? null : snapStep(wholePixels(raw), steps)
        latest = { value: step ? step.px : floor(Math.round(raw)), step, sides: sidesFor(side, held.alt, held.shift) }
        input.value = String(latest.value)
        if (!frame) frame = requestAnimationFrame(draw)
      }
      const onMove = (move: PointerEvent) => {
        travel = move.clientX - startX - (move.clientY - startY)
        coarse = move.shiftKey
        if (!moving) {
          if (Math.abs(travel) < SCRUB_THRESHOLD) return
          moving = true
          input.classList.add("de-field--scrubbing")
        }
        answer()
      }
      const onEnd = (end: Event) => {
        const still = !moving
        live.finish(end.type === "pointerup" ? "commit" : "cancel")
        if (!still || end.type !== "pointerup" || !input.isConnected) return
        input.focus()
        input.select()
        openList()
      }
      const onKey = (key: KeyboardEvent) => {
        if (key.key !== "Escape") return
        key.preventDefault()
        key.stopImmediatePropagation()
        live.finish("cancel")
      }
      const stopKeys = onModifiersChange(() => {
        if (moving) answer()
      })
      const live: Scrub = {
        label: input,
        finish(exit) {
          if (scrub !== live) return
          scrub = null
          untrackScrub(live)
          stopKeys()
          if (frame) cancelAnimationFrame(frame)
          input.classList.remove("de-field--scrubbing")
          if (input.hasPointerCapture?.(event.pointerId)) input.releasePointerCapture(event.pointerId)
          input.removeEventListener("pointermove", onMove)
          input.removeEventListener("pointerup", onEnd)
          input.removeEventListener("pointercancel", onEnd)
          input.removeEventListener("lostpointercapture", onEnd)
          window.removeEventListener("keydown", onKey, true)
          input.removeEventListener("selectionchange", unselect)
          unselect()
          previews.rewind(() => {
            const { value, step, sides } = latest
            if (exit !== "commit" || !moving || (value === start && sides.length === 1)) {
              input.value = committed
              return
            }
            settle(String(value))
            apply(sides.map((each) => stepWrite(`${box}-${each}`, value, step)), summary(box, sides))
          })
        },
      }
      scrub = live
      trackScrub(live)
      input.addEventListener("pointermove", onMove)
      input.addEventListener("pointerup", onEnd)
      input.addEventListener("pointercancel", onEnd)
      input.addEventListener("lostpointercapture", onEnd)
      withDezziListeners(() => {
        window.addEventListener("keydown", onKey, true)
      })
      input.addEventListener("selectionchange", unselect)
    })
    return input
  }

  // The content box: the border box less the border and the padding.
  const size = sharedValue(context, (style, entry) => {
    const rect = entry.element.getBoundingClientRect()
    const less = (a: Side, b: Side) =>
      [`border-${a}-width`, `border-${b}-width`, `padding-${a}`, `padding-${b}`].reduce((sum, name) => sum + px(style, name), 0)
    return `${Math.round(rect.width - less("left", "right"))} × ${Math.round(rect.height - less("top", "bottom"))}`
  })
  const label = (text: string) => el("span", { class: "de-group-caption de-box-label" }, [text])

  const root = el(
    "div",
    {
      class: "de-box",
      role: "group",
      "aria-label": "Spacing",
      "aria-description": size ? `Content size ${size.replace(" × ", " by ")}.` : undefined,
      "data-de-row": "layout.spacing",
    },
    [
      label("Margin"),
      ...SIDES.map((side) => cell("margin", side)),
      el("div", { class: "de-box-pad" }, [
        label("Padding"),
        ...SIDES.map((side) => cell("padding", side)),
        el("div", { class: "de-box-content", title: "Content box size" }, [size ?? MIXED]),
      ]),
    ]
  )

  let pointerOn = false
  const publish = (peek: SpacingPeek | null) => {
    const was = getState().spacingPeek
    const same =
      was === peek ||
      (typeof was === "object" && typeof peek === "object" && was?.box === peek?.box && was?.side === peek?.side && was?.label === peek?.label)
    if (!same) setState({ spacingPeek: peek })
  }
  const cellPeek = (node: EventTarget | null) => (node instanceof Element ? peeks.get(node)?.() ?? null : null)
  root.addEventListener("pointerover", (event) => {
    pointerOn = true
    publish(cellPeek(event.target) ?? "all")
  })
  root.addEventListener("pointerleave", () => {
    pointerOn = false
    publish(cellPeek(root.contains(document.activeElement) ? document.activeElement : null))
  })
  root.addEventListener("focusin", (event) => {
    if (!pointerOn) publish(cellPeek(event.target))
  })
  root.addEventListener("focusout", (event) => {
    if (!pointerOn && !(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) publish(null)
  })
  return root
}
