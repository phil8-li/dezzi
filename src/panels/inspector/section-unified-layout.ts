/**
 * Figma's Layout section: `Layout` for a box that does not lay out its
 * children, `Auto layout` for one that does.
 *
 * The rows come from two files and interleave in Figma's order — Flow (+ Wrap)
 * from `section-autolayout.ts`, Dimensions / Resizing (+ aspect lock) from
 * `section-layout.ts`, then Alignment + Gap, the Spacing box and Clip content.
 * Every row but the box is a `propRow`, so the column-3 toggles stand on one
 * vertical line; the box spans the full width (`box-model.ts`).
 *
 * Padding and margin bind their tokens in the box's cells, and gap in its own
 * field, so the section draws no token row.
 */

import { el } from "../../core/dom"
import { registerCommand } from "../../core/commands"
import { styledSection } from "../../options/panel"
import { sizeControls } from "./section-layout"
import { boxModelRow } from "./box-model"
import {
  autoLayoutRows,
  autoLayoutToggle,
  clipContentRow,
  flowOf,
  flowRow,
  layoutTitle,
  setFlow,
} from "./section-autolayout"
import type { InspectorSection, SectionContext } from "./index"

/**
 * Shift+A and Option+Shift+A, Figma's add and remove auto layout.
 *
 * Registered on every render so the command acts on the panel's current
 * context, and guarded so a key pressed after the selection moved on does not
 * write to an element the panel no longer shows.
 */
function registerAutoLayoutCommands(context: SectionContext): void {
  const current = () => {
    const head = context.editor.getState().selection[0]
    return head?.element === context.selection.element && context.selection.element.isConnected
  }
  registerCommand("layout.auto.add", () => {
    if (!current() || context.selection.element.childElementCount === 0) return
    if (flowOf(context.computed) === "none") setFlow(context, "horizontal")
  })
  registerCommand("layout.auto.remove", () => {
    if (!current()) return
    if (flowOf(context.computed) !== "none") setFlow(context, "none")
  })
}

export const unifiedLayoutSection: InspectorSection = (context: SectionContext) => {
  registerAutoLayoutCommands(context)

  const rows = autoLayoutRows(context)

  return styledSection(
    context,
    "layout",
    layoutTitle(context),
    el("div", { class: "de-stack" }, [
      el("div", { class: "de-layout-group" }, [
        flowRow(context),
        sizeControls(context),
        ...rows,
        boxModelRow(context),
        clipContentRow(context),
      ]),
    ]),
    autoLayoutToggle(context) ?? undefined
  )
}
