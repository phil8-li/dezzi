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
import type { EditorContext } from "../../core/context"
import type { Writer } from "../../core/writer"
import { styledSection } from "../../options/panel"
import { fanOutWriter } from "./multi"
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
 * Registers Shift+A and Option+Shift+A against live selection and computed
 * styles at invocation time so the commands work on any tab, with the inspector
 * closed, and across multi-selections.
 */
export function installAutoLayoutCommands(
  editor: EditorContext,
  makeWriter: (selections: SectionContext["selections"]) => Writer,
  invalidate: () => void
): () => void {
  const liveContext = (): SectionContext | null => {
    const selections = editor.getState().selection.filter((entry) => entry.element.isConnected)
    const primary = selections[0]
    if (!primary) return null
    return {
      editor,
      writer: makeWriter(selections),
      selection: primary,
      selections,
      computed: getComputedStyle(primary.element),
      invalidate,
    }
  }
  const offAdd = registerCommand("layout.auto.add", () => {
    const context = liveContext()
    if (!context || context.selection.element.childElementCount === 0) return
    if (flowOf(context.computed) === "none") setFlow(context, "horizontal")
  })
  const offRemove = registerCommand("layout.auto.remove", () => {
    const context = liveContext()
    if (!context) return
    if (flowOf(context.computed) !== "none") setFlow(context, "none")
  })
  return () => {
    offAdd()
    offRemove()
  }
}

export const unifiedLayoutSection: InspectorSection = (context: SectionContext) => {
  // Ensure standalone section renders also wire the live-reading commands.
  installAutoLayoutCommands(
    context.editor,
    (selections) => fanOutWriter(context.writer, selections ?? [context.selection]),
    context.invalidate
  )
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
