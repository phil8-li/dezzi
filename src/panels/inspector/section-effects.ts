/**
 * Effects — the one genuinely stackable paint in CSS.
 *
 * `box-shadow` is a comma list, so this is Figma's row model for real: add,
 * reorder-free stacking, a per-row eye that parks an effect without losing its
 * values, and a remove. Everything is serialised back into one declaration.
 *
 * ## The two token rows that moved in
 *
 * The `Design system` section is gone and its rows went to whichever section
 * owns their property (`token-row.ts` carries the argument). Two landed here.
 *
 * `shadow` is the obvious one and the awkward one — see the comment on the
 * binding below. `motion-duration` is neither: a transition is not an effect in
 * Figma's sense at all, because Figma has no transitions. It is here because
 * this is the only section in the panel about how the box PRESENTS itself
 * rather than where it sits or what it contains, and how long that presentation
 * takes to arrive is the same kind of question as how far the shadow is thrown.
 * The alternative was a `Motion` section holding exactly one row, which is a
 * header, a chevron and a fold state spent on a single select — more panel for
 * less information, and one more place a designer has to look.
 */

import { parseColor } from "../../core/color-math"
import { el, round } from "../../core/dom"
import { revealGroup } from "../../core/leave"
import { icon } from "../../core/icons"
import { tokens } from "../../core/tokens"
import { closeThen, emptyPaintSection, paintRow, withAlpha } from "./color"
import { disclosure, miniButton, numberField, propRow, selectField, shiftDisclosures } from "./field"
import { styledSection } from "../../options/panel"
import { hasUtility, tokenRow } from "./token-row"
import { computedOf, isMulti, mixedPaintSection, sectionWriters, selectedOf, sharedValue } from "./multi"
import { parkedPaints } from "./parked-paint"
import type { InspectorSection } from "./index"

interface Shadow {
  inset: boolean
  x: number
  y: number
  blur: number
  spread: number
  color: string
}

const EXPANDER = "effects"
const DEFAULT_SHADOW: Shadow = { inset: false, x: 0, y: 2, blur: 8, spread: 0, color: "#00000026" }

interface ParkedEffects {
  /** Snapshot of the live visible shadows right after parking, to detect external/undo restores. */
  liveSnapshot: string
  entries: Array<{ index: number; shadow: Shadow }>
}

/** Effect rows the eye parked, with the place each was switched off from — see `parked-paint.ts`. */
const parked = parkedPaints<ParkedEffects>("effects")

/** Splits on commas that are not inside `rgb()`/`hsl()`/`oklch()`/`color()`/`var()`. */
function splitLayers(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let at = 0; at < value.length; at += 1) {
    const char = value[at]
    if (char === "(") depth += 1
    else if (char === ")") depth -= 1
    else if (char === "," && depth === 0) {
      parts.push(value.slice(start, at))
      start = at + 1
    }
  }
  parts.push(value.slice(start))
  return parts.map((part) => part.trim()).filter(Boolean)
}

const COLOR_FN = /(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\([^)]*\)|#[0-9a-f]{3,8}\b/i

function parseShadow(raw: string): Shadow | null {
  const inset = /\binset\b/.test(raw)
  let rest = raw.replace(/\binset\b/, " ")
  let color = rest.match(COLOR_FN)?.[0] ?? null
  if (color) {
    rest = rest.replace(color, " ")
  } else {
    for (const word of rest.match(/\b[a-z][a-z0-9-]*\b/gi) ?? []) {
      if (word.toLowerCase() === "px") continue
      if (parseColor(word) || (typeof CSS !== "undefined" && CSS.supports?.("color", word))) {
        color = word
        rest = rest.replace(new RegExp(`\\b${word}\\b`), " ")
        break
      }
    }
  }
  const lengths = rest.match(/-?\d*\.?\d+px/g)
  if (!lengths || lengths.length < 2) return null
  const [x, y, blur = "0px", spread = "0px"] = lengths
  return {
    inset,
    x: Number.parseFloat(x),
    y: Number.parseFloat(y),
    blur: Number.parseFloat(blur),
    spread: Number.parseFloat(spread),
    color: color ?? "#000000",
  }
}

function serialize(shadow: Shadow): string {
  const lengths = `${round(shadow.x)}px ${round(shadow.y)}px ${round(shadow.blur)}px ${round(shadow.spread)}px`
  return `${shadow.inset ? "inset " : ""}${lengths} ${shadow.color}`
}

const parseVisible = (boxShadow: string): Shadow[] =>
  boxShadow === "none" ? [] : splitLayers(boxShadow).map(parseShadow).filter((s): s is Shadow => s !== null)

const snapshotOf = (shadows: readonly Shadow[]): string => shadows.map(serialize).join(", ") || "none"

export const effectsSection: InspectorSection = (context) => {
  const { selection, computed, writer, invalidate } = context
  const disclosureStem = `${EXPANDER}.${selection.key}`
  const layers = selectedOf(context)

  // Drop stale parked entries if DOM shadows changed externally (e.g. Cmd+Z restored a hidden shadow).
  for (const layer of layers) {
    const held = parked.get(layer)
    if (!held) continue
    const liveSnap = snapshotOf(parseVisible(computedOf(context, layer).boxShadow))
    if (liveSnap !== held.liveSnapshot) parked.drop([layer])
  }

  const visible = parseVisible(computed.boxShadow)

  // Re-seat the parked rows at the positions they were switched off from, so
  // hiding the middle effect of three does not shuffle the other two.
  const rows: Array<{ shadow: Shadow; hidden: boolean }> = visible.map((shadow) => ({ shadow, hidden: false }))
  for (const entry of parked.get(selection)?.entries ?? []) {
    rows.splice(Math.min(entry.index, rows.length), 0, { shadow: entry.shadow, hidden: true })
  }

  const { preview: previewAll } = sectionWriters(context)
  const commit = (next: Array<{ shadow: Shadow; hidden: boolean }>, summary: string) => {
    const held = next.map((row, index) => ({ index, shadow: row.shadow })).filter((_, index) => next[index].hidden)
    const painted = next.filter((row) => !row.hidden).map((row) => serialize(row.shadow))
    const value = painted.join(", ") || "none"
    writer.applyStyles(selection, [{ property: "box-shadow", value }], summary)
    if (held.length) {
      // Snapshot the post-write normalized DOM value so browser serialization matches on next render.
      for (const layer of layers) {
        const liveSnapshot = snapshotOf(parseVisible(getComputedStyle(layer.element).boxShadow))
        parked.set(layer, { liveSnapshot, entries: held })
      }
    } else {
      parked.drop(layers)
    }
    invalidate()
  }

  const replace = (index: number, patch: Partial<Shadow>, summary: string) => {
    const next = rows.map((row, at) => (at === index ? { ...row, shadow: { ...row.shadow, ...patch } } : row))
    commit(next, summary)
  }

  // Different shadows across the selection (including parked vs empty) read as Mixed.
  const mixed =
    isMulti(context) &&
    sharedValue(context, (style, entry) => {
      const held = parked.get(entry)
      const parkedKey = held ? held.entries.map((e) => `${e.index}:${serialize(e.shadow)}`).join("|") : ""
      return `${style.boxShadow}#${parkedKey}`
    }) === null

  const add = miniButton({
    label: "Add effect",
    glyph: icon("Plus", tokens.icon.marker),
    onClick: () => {
      if (!mixed) return commit([...rows, { shadow: DEFAULT_SHADOW, hidden: false }], "Add effect")
      parked.drop(layers)
      commit([{ shadow: DEFAULT_SHADOW, hidden: false }], "Add effect")
    },
  })
  if (mixed) return mixedPaintSection(context, "effects", "Effects", add)

  /*
   * The shadow binding, and it sits ABOVE the stack on purpose.
   *
   * This section models `box-shadow` as a list of parsed layers with an eye
   * each; a shadow token binds the whole declaration in one write. Those are two
   * views of one property, and they cannot both be authoritative — so the panel
   * has to say which wins, and it is the token: picking one replaces the
   * declaration, layers and all, and the rows below redraw as whatever the
   * token turned out to be. Nothing here merges a token into layer three. The
   * parked rows are the one thing that survives it, and should: the eye is a
   * statement about a layer the designer switched off, not about the value that
   * happened to be painted when they did.
   *
   * Placement says that without a sentence. Under the rows it would read as a
   * setting of the last effect; above them it reads as the whole effect, with
   * the per-layer rows as the long form of the same answer.
   */
  const shadowBinding =
    computed.boxShadow !== "none" || hasUtility(selection.element, "shadow")
      ? tokenRow(context, "shadow", "Shadow / effect")
      : null

  /*
   * Last, and outside the stack entirely — this one is about time, not paint.
   * A transition the element does not have is a row with nothing to bind, so
   * the gate is the duration itself rather than a class stem: `transition-*`
   * utilities set a property each and none of them implies a duration.
   */
  const motionBinding =
    Number.parseFloat(computed.transitionDuration) > 0
      ? tokenRow(context, "motion-duration", "Motion duration")
      : null

  const blocks = rows.map((row, index) => {
    const preview = (patch: Partial<Shadow>) => {
      if (row.hidden) return
      const drafted = rows.map((entry, at) => (at === index ? { ...entry, shadow: { ...entry.shadow, ...patch } } : entry))
      previewAll([
        {
          property: "box-shadow",
          value: drafted.filter((entry) => !entry.hidden).map((entry) => serialize(entry.shadow)).join(", ") || "none",
        },
      ])
    }

    const scalar = (key: "x" | "y" | "blur" | "spread", label: string, title: string) => {
      const patch = (value: number): Partial<Shadow> => {
        const draft: Partial<Shadow> = {}
        draft[key] = value
        return draft
      }
      return numberField({
        id: `effects.${index}.${key}`,
        label,
        title,
        value: row.shadow[key],
        min: key === "blur" ? 0 : undefined,
        disabled: row.hidden,
        onPreview: (value) => preview(patch(value)),
        onCommit: (value) => replace(index, patch(value), `Set effect ${title.toLowerCase()}`),
      })
    }

    /*
     * Figma opens an effect's numbers in a popover from the row's icon. Here
     * they open under the row instead, remembered per layer and per effect
     * index, so the closed list is one row per effect, an open one stays open
     * across the rebuild every commit causes, and selecting another layer does
     * not open its effect of the same number.
     */
    const details = disclosure(`${disclosureStem}.${index}`)
    const open = details.open
    const settings = miniButton({
      label: "Effect settings",
      glyph: icon("Settings", tokens.icon.action),
      onClick: () => {
        details.toggle()
        invalidate()
      },
    })
    settings.setAttribute("aria-expanded", String(open))

    const head = el("div", { class: "de-paint-row" }, [
      el("div", { class: "de-effect-well" }, [
        settings,
        selectField({
          id: `effects.${index}.type`,
          label: "Effect type",
          value: row.shadow.inset ? "inner" : "drop",
          options: [
            { value: "drop", label: "Drop shadow" },
            { value: "inner", label: "Inner shadow" },
          ],
          onCommit: (value) => replace(index, { inset: value === "inner" }, "Set effect type"),
        }),
      ]),
      miniButton({
        label: row.hidden ? "Show effect" : "Hide effect",
        glyph: icon(row.hidden ? "EyeOff" : "Eye", tokens.icon.action),
        onClick: () =>
          commit(
            rows.map((entry, at) => (at === index ? { ...entry, hidden: !entry.hidden } : entry)),
            row.hidden ? "Show effect" : "Hide effect"
          ),
      }),
    ])
    if (row.hidden) head.classList.add("de-paint-row--hidden")

    const remove = miniButton({
      label: "Remove effect",
      glyph: icon("Minus", tokens.icon.action),
      danger: true,
      // The whole effect leaves, its open settings with it, and the open
      // settings below it move up with their effects.
      onClick: (event: Event) =>
        closeThen(
          event,
          () => {
            shiftDisclosures(disclosureStem, index)
            commit(rows.filter((_, at) => at !== index), "Remove effect")
          },
          ".de-effect"
        ),
    })

    const settingsBlock = open
      ? el("div", { class: "de-effect-settings" }, [
          propRow({ id: `effects.${index}.offset`, cells: [scalar("x", "X", "Offset X"), scalar("y", "Y", "Offset Y")] }),
          propRow({ id: `effects.${index}.size`, cells: [scalar("blur", "B", "Blur"), scalar("spread", "S", "Spread")] }),
          paintRow({
            id: `effects.${index}.color`,
            scope: context.selection.key,
            label: "Effect color",
            value: row.shadow.color,
            live: !row.hidden,
            binding: null,
            onColor: (next) => replace(index, { color: next }, "Set effect color"),
            preview: (next) => preview({ color: next }),
            alpha: {
              onPreview: (alpha) => {
                const next = withAlpha(row.shadow.color, alpha)
                if (next) preview({ color: next })
              },
              onCommit: (alpha) => {
                const next = withAlpha(row.shadow.color, alpha)
                if (next) replace(index, { color: next }, "Set effect opacity")
              },
            },
          }),
        ])
      : null
    if (settingsBlock && details.justOpened()) revealGroup(settingsBlock)

    return el("div", { class: "de-effect" }, [
      propRow({ id: `effects.${index}`, cells: [head], trailing: remove }),
      settingsBlock,
    ])
  })

  if (!blocks.length) return emptyPaintSection(context, "effects", "Effects", add, [shadowBinding, motionBinding])

  const body = el("div", { class: "de-stack" }, [shadowBinding, ...blocks, motionBinding])

  return styledSection(context, "effects", "Effects", body, add)
}
