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
 * The token states differ by shape as well as ink, as on every field: bound
 * shows the token's last name segment on the raised chip, matches the number
 * in the warning ink with a dotted underline, plain the number at full ink.
 */

import { el, round } from "../../core/dom"
import { tokensForProperty, type DesignTokenProperty } from "../../core/design-system"
import { snapStep, spacingSteps, stepWrite, wholePixels, type Side, type SpacingStep } from "../../canvas/spacing-handles"
import { heldModifiers, installModifiers } from "../../canvas/modifiers"
import type { StyleWrite } from "../../core/writer"
import { SCRUB_THRESHOLD, evaluateNumeric, previewLog, refused, trackScrub, untrackScrub, type Scrub } from "./field"
import { closeTokenPicker } from "./token-picker"
import { SIDES, fieldToken } from "./token-row"
import { MIXED, sectionWriters, selectedOf, sharedValue } from "./multi"
import type { SectionContext } from "./index"

type Box = "margin" | "padding"

const AREA: Record<Side, string> = { top: "t", right: "r", bottom: "b", left: "l" }

/** Displays with no padding of their own; `spacing-handles.ts` draws no band for them either. */
const TABLE_PARTS = /^table-(row|row-group|header-group|footer-group|column|column-group)$/

const sideName = (box: Box, side: Side): string => `${side[0].toUpperCase()}${side.slice(1)} ${box}`

const px = (style: CSSStyleDeclaration, property: string): number =>
  round(Number.parseFloat(style.getPropertyValue(property)) || 0)

/** Why CSS ignores this side on this display, or null when it does not. */
function ignored(box: Box, side: Side, display: string): string | null {
  if (box === "padding") return TABLE_PARTS.test(display) ? "a table row ignores it" : null
  if (display === "table-cell") return "a table cell ignores it"
  return display === "inline" && (side === "top" || side === "bottom") ? "an inline element ignores it" : null
}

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

  const cell = (box: Box, side: Side): HTMLElement => {
    const property = `${box}-${side}`
    const name = sideName(box, side)
    const shared = sharedValue(context, (style) => px(style, property))
    const reason = ignored(box, side, display)
    const token = reason ? undefined : fieldToken(context, [property as DesignTokenProperty], name, property)
    const bound = token?.bound
    const match = token?.match?.name
    const text = bound ? bound.slice(bound.lastIndexOf("/") + 1) : shared === null ? "—" : String(shared)
    const state = bound ? "bound" : shared === null || shared === 0 ? "muted" : match ? "match" : "plain"
    const tip = reason
      ? `${name}: ${reason}`
      : bound
        ? `${name}: ${bound}`
        : match
          ? `${name}: equal to ${match}, not bound. Pick it to use the token`
          : text.length > 4 ? `${name}: ${text}px` : name
    const said = reason
      ? `${reason[0].toUpperCase()}${reason.slice(1)}.`
      : [
          bound ? `Uses ${bound}. Type a number to replace it.` : match ? `Equal to ${match}, not bound.` : "",
          token ? "Enter opens spacing tokens." : "",
        ].filter(Boolean).join(" ")
    const input = el("input", {
      type: "text",
      inputmode: "decimal",
      class: "de-box-cell",
      "aria-label": name,
      title: tip,
      "aria-description": said || undefined,
      value: text,
      disabled: Boolean(reason),
      "data-de-field": `box.${box}.${side}`,
      "data-de-state": state,
      ...(token ? { role: "combobox", "aria-haspopup": "listbox", "aria-expanded": "false" } : {}),
    }) as HTMLInputElement
    input.style.gridArea = AREA[side]
    let committed = text
    let scrub: Scrub | null = null

    const openList = () => token?.open(input, input, { keepFocus: true, nearestTo: px(computed, property) })

    const write = (sides: Side[], value: string, writes?: StyleWrite[]) =>
      apply(writes ?? sides.map((each) => ({ property: `${box}-${each}`, value })), summary(box, sides))

    const commitText = () => {
      const parsed = evaluateNumeric(input.value)
      if (parsed === null) {
        refused(input)
        input.value = committed
        return
      }
      const value = Math.max(0, round(parsed))
      committed = String(value)
      input.value = committed
      input.defaultValue = committed
      write([side], `${value}px`)
    }

    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault()
        if (input.value !== committed) commitText()
        else openList()
      } else if (event.key === "Escape") {
        event.preventDefault()
        input.value = committed
        input.blur()
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        // Kept from the canvas, which would nudge the selection.
        event.preventDefault()
        const delta = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1)
        const next = Math.max(0, round(px(computed, property) + delta))
        committed = String(next)
        input.value = committed
        input.defaultValue = committed
        write([side], `${next}px`)
      }
    })
    input.addEventListener("input", () => closeTokenPicker(input))
    // Not on a cell the rebuild removed: Chrome blurs a removed input, and the
    // commit would run the last edit again (`numberField` says why).
    input.addEventListener("blur", () => {
      if (input.isConnected && input.value !== committed) commitText()
    })

    input.addEventListener("pointerdown", (event) => {
      if (input.disabled || scrub || event.button !== 0 || document.activeElement === input) return
      event.preventDefault()
      input.setPointerCapture?.(event.pointerId)
      const startX = event.clientX
      const startY = event.clientY
      const start = px(computed, property)
      const steps: SpacingStep[] = spacingSteps(property as DesignTokenProperty, tokensForProperty(property as DesignTokenProperty))
      const previews = previewLog()
      let moving = false
      let frame = 0
      let latest: { value: number; step: SpacingStep | null } = { value: start, step: null }

      const draw = () => {
        frame = 0
        previews.record(() => {
          for (const entry of selectedOf(context)) entry.element.style.setProperty(property, `${latest.value}px`)
        })
      }
      const onMove = (move: PointerEvent) => {
        const travel = move.clientX - startX - (move.clientY - startY)
        if (!moving) {
          if (Math.abs(travel) < SCRUB_THRESHOLD) return
          moving = true
          input.classList.add("de-field--scrubbing")
        }
        // Measured from the press, so a 30px drag is 30 steps; right or up grows.
        const raw = start + travel * (move.shiftKey ? 10 : 1)
        const step = heldModifiers().mod ? null : snapStep(wholePixels(raw), steps)
        latest = step ? { value: step.px, step } : { value: wholePixels(raw), step: null }
        input.value = String(latest.value)
        if (!frame) frame = requestAnimationFrame(draw)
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
      const live: Scrub = {
        label: input,
        finish(exit) {
          if (scrub !== live) return
          scrub = null
          untrackScrub(live)
          if (frame) cancelAnimationFrame(frame)
          input.classList.remove("de-field--scrubbing")
          if (input.hasPointerCapture?.(event.pointerId)) input.releasePointerCapture(event.pointerId)
          input.removeEventListener("pointermove", onMove)
          input.removeEventListener("pointerup", onEnd)
          input.removeEventListener("pointercancel", onEnd)
          input.removeEventListener("lostpointercapture", onEnd)
          window.removeEventListener("keydown", onKey, true)
          previews.rewind(() => {
            if (exit === "commit" && moving && latest.value !== start) {
              committed = String(latest.value)
              input.defaultValue = committed
              write([side], "", [stepWrite(property, latest.value, latest.step)])
            } else input.value = committed
          })
        },
      }
      scrub = live
      trackScrub(live)
      input.addEventListener("pointermove", onMove)
      input.addEventListener("pointerup", onEnd)
      input.addEventListener("pointercancel", onEnd)
      input.addEventListener("lostpointercapture", onEnd)
      window.addEventListener("keydown", onKey, true)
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

  return el(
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
}
