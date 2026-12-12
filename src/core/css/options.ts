/**
 * Two surfaces that used to be one, and are styled together because the rows
 * still are.
 *
 * `.de-option*` and `.de-style-*` are the saved styles inside the right
 * panel's Typography, Fill, Stroke, Effects, Appearance and Layout sections —
 * this editor's own per-element snapshots, beside the selection every one of
 * their verbs needs.
 * `.de-opt-*` is the left panel's Controls pane: the app's own tunables, the
 * folders they sit in, and the filter and scope switch over them.
 *
 * They share a stylesheet rather than splitting into two because the second set
 * was, until recently, rendered in three places at three widths, and keeping
 * one copy of the row is what stopped them drifting. That is one place now, but
 * splitting the file today would be a rename with no reader on the other end of
 * it.
 */

import { tokens as t, accentFillText, nest } from "../tokens"
import { CONTROL_RADIUS, FOCUS_SHADOW as FOCUS_RING } from "./panels"

/**
 * The keyboard focus ring, the kit's recipe (MICRO-INTERACTIONS § 3): the edge
 * takes the accent and a 3px halo of the accent at 30% sits outside it. Built
 * from the accent token; it resolves to the same colour as \`accentHalo\`.
 */
const FOCUS_RING_INSET = `inset 0 0 0 1px ${t.color.accent}, inset 0 0 0 4px ${t.color.accentHalo}`

/*
 * The bar an outside agent's options sit on (`annotations/options.ts`). The
 * kit's menu card laid on its side: the same 16px card on \`bgRaised\` with the
 * hairline and the popover cast (it floats over the product, whose pixels may
 * be light or dark, so it carries both, as \`.de-layer-menu\` does), 6px in,
 * and 24px items on the 10px corner that nests in it. One line, 36px tall.
 */
const AGENT_BAR = nest({ of: ".de-agent-options", outer: t.radius["3xl"], inset: t.space.xs, hairline: 1 })
/** Over \`.de-root\` (2147483000) and the token popover, under the app menu, the composer and tooltips. */
const AGENT_BAR_Z = 2147483240

const agentOptionsCss = `
/* ---------- an agent's options on the page ---------- */
.de-agent-options {
  position: fixed; top: 0; left: 0;
  z-index: ${AGENT_BAR_Z};
  display: flex; align-items: center; gap: ${t.space["3xs"]}px;
  max-width: calc(100vw - ${t.space.lg}px);
  padding: ${AGENT_BAR.padding};
  background: ${t.color.bgRaised};
  border: ${AGENT_BAR.hairline}px solid ${t.color.border};
  border-radius: ${AGENT_BAR.outer};
  box-shadow: ${t.shadow.popover};
  color: ${t.color.text};
  font-family: ${t.font.ui}; font-size: ${t.type.body}; line-height: ${t.type.leadingFlush};
  white-space: nowrap;
  pointer-events: auto;
  outline: none;
  /*
   * It arrives without the designer having asked, so it fades in over the
   * hover beat with a 4px rise rather than snapping in as a menu does; the
   * exit is the shared copy (\`playExit\`). Reduced motion keeps the fade.
   */
  animation: de-agent-options-arrive ${t.duration.hover} ${t.easeReveal} both;
}
.de-agent-options[hidden] { display: none; }
/* Its first ink starts where an item's would, so the line reads as one row. */
.de-agent-options-label {
  flex: none;
  padding: 0 ${t.space.sm}px 0 ${t.space.md}px;
  color: ${t.color.textDim};
}
.de-agent-option {
  flex: 0 1 auto; min-width: 0;
  height: ${t.size.rowHeight}px;
  padding: 0 ${t.space.md}px;
  border: none; border-radius: ${AGENT_BAR.radius};
  background: transparent;
  color: ${t.color.text};
  font: inherit; font-weight: ${t.type.weightValue};
  overflow: hidden; text-overflow: ellipsis;
  cursor: pointer;
  outline: none;
  transition: background-color ${t.duration.hover} ${t.ease};
}
/* The kit's menu highlight: a neutral wash, never the accent, which means selected. */
@media (hover: hover) and (pointer: fine) {
  .de-agent-option:hover { background: ${t.color.bgRaisedHover}; }
}
.de-agent-option[data-de-previewing],
.de-agent-option:focus-visible { background: ${t.color.bgRaisedHover}; }
/* A ring as well, inside the item: on the keyboard the wash alone is the preview, not the focus. */
.de-agent-option:focus-visible { box-shadow: inset 0 0 0 1px ${t.color.accent}; }
.de-agent-option--none { color: ${t.color.textMuted}; }
.de-agent-options-rule {
  flex: none;
  width: 1px; height: ${t.space.lg}px;
  margin: 0 ${t.space["2xs"]}px;
  background: ${t.color.border};
}
@keyframes de-agent-options-arrive {
  from { opacity: 0; transform: translateY(${t.space["2xs"]}px); }
}
@keyframes de-agent-options-fade {
  from { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .de-agent-options { animation-name: de-agent-options-fade; }
}
`

export const optionsCss = `/* ---------- options / variants ---------- */
/* \`space.sm\` between the name and the two action plates, so their four-sided
   24px pads do not overlap. At \`space["3xs"]\` the rename and delete targets were
   20px apart and 24px wide, so the gap between them armed one of the two. */
.de-option-row { display: flex; align-items: center; gap: ${t.space.sm}px; }
/*
 * Two jobs, two rungs. The gap is the run between the mark and the name, so it
 * takes the workhorse step; the side padding sits inside a 24px row in a 260px
 * panel, where the same step would spend on air the width the name needs to
 * finish before its ellipsis. It was 6 leading and 4 trailing, an asymmetry
 * nothing in the row justified.
 */
.de-option {
  flex: 1; min-width: 0;
  display: flex; align-items: center; gap: ${t.space.sm}px;
  height: ${t.size.rowHeight}px; padding: 0 ${t.space["2xs"]}px;
  border-radius: ${t.radius.sm};
  cursor: pointer;
  transition: background-color ${t.duration.hover} ${t.ease}, box-shadow ${t.duration.hover} ${t.ease};
}
/*
 * Hover is the quiet rung, and it has to be: checked is \`accentSoft\` at
 * 1.33:1 off the dark panel, and \`bgHover\` is 1.42:1. Pointing at an unchosen
 * option would light it brighter than the chosen one — the control telling you
 * the wrong answer for exactly as long as your hand was on it. \`bgHoverQuiet\`
 * (1.32:1 dark, 1.05:1 light) leaves selection on top, and the indigo hue
 * carries the rest.
 *
 * Checked is the fill alone. It also drew a 1px accent hairline, and the kit's
 * rule is that selection is a fill — no hairline, no shadow — because the hue
 * already says "this one" and an edge only makes it read as focused.
 */
@media (hover: hover) and (pointer: fine) {
  .de-option:hover { background: ${t.color.bgHoverQuiet}; }
}
.de-option[aria-checked="true"] { background: ${t.color.accentSoft}; }
/* It is \`tabindex="0"\` and a \`role="radio"\`, and it had no focus state at all —
   arrowing through saved options moved a cursor nothing on screen drew. The
   kit's ring: accent edge, 3px halo. */
.de-option:focus-visible { outline: none; box-shadow: ${FOCUS_RING}; }
.de-option-name { flex: 1; overflow: hidden; text-overflow: ellipsis; }
/*
 * Rename, drawn like Delete because it is the other half of the same strip.
 *
 * It had no control at all until now: renaming was \`dblclick\` on the name span,
 * which no key can reach, so the verb was pointer-only. The button the deleted
 * options dialog carried is what this restores.
 *
 * Every declaration is shared with \`.de-option-delete\` below except the hover,
 * which is the quiet plate rather than the destructive wash — a rename is not a
 * thing to warn anybody about.
 *
 * Both are icon-only actions, so both wear FULL ink at rest and in every state:
 * the glyph is the whole label, and a dim glyph reads as disabled (kit § 5).
 * \`radius.sm\` is the rung for an icon-only mini button.
 */
.de-option-rename,
.de-option-delete {
  position: relative;
  width: ${t.size.miniSize}px; height: ${t.size.miniSize}px; flex: none;
  border: none; border-radius: ${t.radius.sm};
  background: transparent; color: ${t.color.text}; cursor: pointer;
  transition: background-color ${t.duration.hover} ${t.ease}, color ${t.duration.hover} ${t.ease},
    box-shadow ${t.duration.hover} ${t.ease}, transform ${t.duration.hover} ${t.ease};
}
/*
 * The pad grows on all FOUR sides, and it grew on two.
 *
 * \`inset: -3px 0\` took the 18px plate to 24px tall and left it 18px wide, so
 * these cleared the pointer floor in one axis only. The layers strip already
 * pads four-sided and the two are the same control; the horizontal half is
 * affordable now that the strip's own gap is \`space.sm\` rather than \`xs\`,
 * which is what used to make a four-sided pad overlap its neighbour.
 */
.de-option-rename::after,
.de-option-delete::after {
  content: ""; position: absolute;
  inset: -${(t.size.rowHeight - t.size.miniSize) / 2}px;
}
@media (hover: hover) and (pointer: fine) {
  .de-option-rename:hover { background: ${t.color.bgHover}; color: ${t.color.text}; }
}
.de-option-rename:focus-visible,
.de-option-delete:focus-visible { outline: none; box-shadow: ${FOCUS_RING}; }
.de-option-rename:active:not([aria-disabled="true"]),
.de-option-delete:active { transform: scale(0.98); }
/*
 * Visible at rest. It used to be \`opacity: 0\` until hover, which meant the one
 * verb this panel actually supports was invisible to anyone reading the screen.
 *
 * The hit pad is the four-sided one the shared rule above gives both buttons:
 * an 18px plate in a 24px row. A second \`.de-option-delete\` block used to sit
 * here restating every declaration and then cutting the pad back to vertical
 * only, which quietly undid the four-sided pad the note above describes for
 * one of the two buttons. It is gone; the bleed is still derived from the two
 * sizes rather than rounded onto the spacing scale, because it is half of what
 * the row has over the plate, not rhythm.
 */
/*
 * A WASH OF THE DANGER HUE, where it was a filled coral plate.
 *
 * The kit's destructive ghost: transparent at rest, the destructive hue at 10%
 * under the pointer, and the glyph taking the destructive ink. A filled plate
 * on an 18px button was the loudest thing in the row for as long as the pointer
 * crossed it; a wash says "this one removes" without shouting it. The note
 * below records why the ink on the old fill had to be \`onSemantic\`, which is
 * still the rule for anything that does sit on a filled danger plate.
 *
 * Dark ink on the coral, never white — and focus is a ring, not the fill.
 *
 * This was the live case of the pairing trap \`accentFill\` exists to close:
 * \`danger\` is a LIGHT coral in dark, so a white X on it was an empty coral
 * square for the whole of the hover. \`onAccent\` is white in both themes, so it
 * cannot be the ink here.
 *
 * \`onSemantic\` is the flipping ink — the kit's \`--on-hue\` — in a role of its
 * own so no accent decision can reach it. 6.61:1 on the dark coral, 6.07:1
 * (white) on the light theme's red.
 *
 * Focus taking the destructive fill was its own defect: tabbing THROUGH a list
 * of saved options armed each delete in turn, which is a promise the key press
 * does not keep. An accent ring says "focused" and leaves "about to destroy
 * this" to the pointer that is actually on it.
 */
@media (hover: hover) and (pointer: fine) {
  .de-option-delete:hover { background: ${t.color.dangerWash}; color: ${t.color.danger}; }
}

/* ---------- scoped styles, inside a design section ---------- */
/* The header strip when a section carries both the styles toggle and a \`+\`:
   \`section()\` takes one actions element, so the pair shares this wrapper. Same
   gap as \`.de-section-actions\` so the two 24px hit pads do not overlap. */
.de-style-actions { display: inline-flex; align-items: center; gap: ${t.space.sm}px; }
/* The toggle is accent-inked while the element matches a style, so a closed
   section still says a style is in play from its header. */
.de-style-toggle--applied { color: ${t.color.accent}; }
/* The open panel HOLDS the toggle's hover paint, so it reads as "this one". */
.de-style-toggle[aria-expanded="true"] { background: ${t.color.bgHover}; color: ${t.color.text}; }
.de-style-block { display: flex; flex-direction: column; gap: ${t.space["2xs"]}px; }
.de-style-block[hidden],
.de-style-panel[hidden],
.de-style-applied[hidden] { display: none; }
/* The applied style, always visible while the panel is shut: the glyph and the
   name, with the kind trailing in the secondary ink. */
.de-style-applied {
  display: flex; align-items: center; gap: ${t.space.sm}px;
  height: ${t.size.rowHeight}px; padding: 0 ${t.space["2xs"]}px;
  border-radius: ${t.radius.sm};
  background: ${t.color.bgSunken}; color: ${t.color.text};
}
.de-style-applied > svg,
.de-option > svg { flex: none; color: ${t.color.textDim}; }
.de-style-applied-kind { flex: none; color: ${t.color.textDim}; font-size: ${t.type.body}; }
.de-style-panel {
  display: flex; flex-direction: column; gap: ${t.space["2xs"]}px;
  padding-bottom: ${t.space.sm}px;
  border-bottom: 1px solid ${t.color.border};
}
.de-style-list { display: flex; flex-direction: column; }
.de-style-empty {
  margin: 0; color: ${t.color.textDim};
  font-size: ${t.type.body}; line-height: ${t.type.leadingRow};
}
/* Update is \`aria-disabled\` while the style already matches: reachable and
   announced, drawn as unavailable, with no hover promising a press. */
.de-option-rename[aria-disabled="true"],
.de-option-rename[aria-disabled="true"]:hover {
  background: transparent; color: ${t.color.textDisabled}; cursor: default;
}

/* ---------- the left panel's Controls pane ---------- */
/*
 * What used to be here was a 460px \`position: fixed\` window — a root, a
 * shell, a header, a title, a close button and a two-button pseudo-tab strip,
 * some seventy lines — pinned to the bottom-left of the canvas with a
 * \`z-index\` in the two-billions. All of it is gone, and none of it was
 * replaced: a pane inside \`.de-tabpanel\` is docked, so it has no position to
 * compute, no shadow to lift it off a page it should never have been over, no
 * corner to be dismissed from, and no strip of its own because the panel it
 * lives in already has one.
 *
 * The pane fills the tabpanel and scrolls as a whole, like the Layers tree
 * beside it. It carried \`.de-opt-scroll\` — flex, min-height, its own
 * \`overflow-y\` and its own scrollbar skin — which was the window's way of
 * keeping a fixed header over a scrolling list. \`.de-tabpanel\` already does
 * every part of that, so the rule was a second answer to a solved question and
 * a second scrollbar to keep looking like the first.
 */
.de-controls { display: flex; flex-direction: column; min-height: 100%; }

/*
 * The scope switch, under the filter and above the tree.
 *
 * It reuses \`.de-opt-chips\` and \`.de-opt-chip\` rather than growing a
 * treatment of its own: the choice chips inside a select control's row are the
 * same gesture — pick exactly one of these — and two drawings for one gesture
 * inside one pane is two things for the reader to learn. The side padding
 * matches \`.de-opt-filter\`'s margin so the chips start on the column the
 * field above them starts on.
 */
.de-opt-scope {
  flex: none;
  display: flex; flex-direction: column; gap: ${t.space["2xs"]}px;
  padding: ${t.space["2xs"]}px ${t.space.md}px ${t.space.sm}px;
}
/* Both are hidden whenever they could do nothing (\`controlsTab\`), and the
   \`display\` above would otherwise beat the attribute's UA \`display: none\`. */
.de-opt-scope[hidden], .de-opt-filter[hidden] { display: none; }
/*
 * Unavailable segment stays in the tab order via \`aria-disabled\` so its
 * adjacent reason remains reachable. Quiet ink, default arrow, no hover shift.
 */
.de-opt-chip[aria-disabled="true"],
.de-opt-chip:disabled {
  color: ${t.color.textDisabled};
  cursor: default;
}
.de-opt-chip[aria-disabled="true"]:hover,
.de-opt-chip:disabled:hover {
  background: transparent;
  color: ${t.color.textDisabled};
}
/* The reason a control is unavailable, in visible text beside it rather than in
   a tooltip that control can never open. */
.de-opt-reason {
  margin: 0;
  color: ${t.color.textDim};
  font-size: ${t.type.body}; line-height: ${t.type.leadingRow};
}
.de-opt-reason[hidden] { display: none; }

/* The headline of an empty state, above its sentence. */
.de-empty-title {
  margin-bottom: ${t.space["2xs"]}px;
  color: ${t.color.text};
  font-weight: ${t.type.weightSection};
}

/*
 * Quiet borderless field well matching the inspector's \`.de-field\` and
 * \`.de-select\`: surface fill defines the target at rest, lifting on hover and
 * taking the accent border only on keyboard focus.
 */
.de-opt-filter {
  margin: ${t.space.sm}px ${t.space.md}px ${t.space["2xs"]}px;
  padding: 0 ${t.space.sm}px;
  height: ${t.size.rowHeight}px;
  border: 1px solid transparent; border-radius: ${CONTROL_RADIUS};
  background: ${t.color.field}; color: ${t.color.text};
  font-family: inherit; font-size: ${t.type.body};
  outline: none;
  transition: background-color ${t.duration.hover} ${t.ease}, border-color ${t.duration.hover} ${t.ease};
}
@media (hover: hover) and (pointer: fine) {
  .de-opt-filter:hover { background: ${t.color.fieldHover}; }
}
.de-opt-filter:focus-visible { border-color: ${t.color.accent}; }
.de-opt-filter::-webkit-search-cancel-button { opacity: 0.5; }

/* Full-bleed scroller body: every section and row shares the 12px side axis. */
.de-opt-body { flex: 1 0 auto; display: flex; flex-direction: column; padding: ${t.space["2xs"]}px 0 ${t.space.md}px; }

/* Clean internal divider only between adjacent top-level sections, never at the top edge. */
.de-opt-body > .de-opt-folder + .de-opt-folder {
  border-top: 1px solid ${t.color.border};
  margin-top: ${t.space["2xs"]}px;
  padding-top: ${t.space["2xs"]}px;
}

/*
 * Section header: full-ink title aligned on the shared 12px left axis, with
 * the quiet chevron on the trailing edge — matching the inspector's Design tab.
 */
.de-opt-summary {
  display: flex; align-items: center; gap: ${t.space.sm}px;
  height: ${t.size.sectionHeader}px;
  padding: 0 ${t.space.md}px 0 calc(${t.space.md}px + var(--de-opt-depth, 0) * ${t.space.md}px);
  cursor: pointer; list-style: none;
  color: ${t.color.text};
  font-size: ${t.type.body}; font-weight: ${t.type.weightSection};
  transition: background-color ${t.duration.hover} ${t.ease}, box-shadow ${t.duration.hover} ${t.ease};
}
.de-opt-summary:focus-visible { outline: none; box-shadow: ${FOCUS_RING_INSET}; }
.de-opt-summary::-webkit-details-marker { display: none; }
.de-opt-twisty {
  flex: none;
  display: inline-flex; align-items: center; justify-content: center;
  color: ${t.color.textDim};
  transition: transform ${t.duration.hover} ${t.ease};
}
.de-opt-folder[open] > .de-opt-summary > .de-opt-twisty { transform: rotate(90deg); }
@media (hover: hover) and (pointer: fine) {
  .de-opt-summary:hover { background: ${t.color.bgHoverQuiet}; }
}
.de-opt-folder-name {
  flex: 1; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* Nested subsections step down quietly beneath top-level section titles. */
.de-opt-folder .de-opt-folder > .de-opt-summary {
  height: ${t.size.rowHeight + t.space["2xs"]}px;
  color: ${t.color.textMuted};
  font-weight: ${t.type.weightValue};
}

.de-opt-folder > .de-opt-folder-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 0fr);
  padding: 0 0 ${t.space.sm}px;
  transition: grid-template-rows ${t.duration.reveal} ${t.easeReveal};
}
.de-opt-folder[open] > .de-opt-folder-body {
  grid-template-rows: minmax(0, 1fr);
}
.de-opt-folder > .de-opt-folder-body > * { min-height: 0; }

/*
 * One row on the shared 12px axis: muted property label on the left, full-ink
 * control aligned to the right edge (or a quiet full-width control below for
 * segmented rails, sliders and free text). Single-line rows sit at a tight 28px
 * pitch; stacked rows get a touch more air so neighboring controls never crowd.
 */
.de-opt-row {
  display: flex; flex-direction: column; gap: ${t.space["2xs"]}px;
  padding: ${t.space["3xs"]}px ${t.space.md}px ${t.space["3xs"]}px
    calc(${t.space.md}px + var(--de-opt-depth, 0) * ${t.space.md}px);
  transition: background-color ${t.duration.hover} ${t.ease};
}
.de-opt-row[data-stacked] {
  padding-top: ${t.space["2xs"]}px;
  padding-bottom: ${t.space["2xs"]}px;
}
/* Label-only header line over a full-width control (segmented rail, text):
   drop the 24px min-height so the label hugs its control instead of floating. */
.de-opt-row[data-stacked]:not([data-kind="number"]) > .de-opt-line { min-height: 0; }
@media (hover: hover) and (pointer: fine) {
  .de-opt-row:hover { background: ${t.color.bgHoverQuiet}; }
  .de-opt-row[data-kind="switch"]:hover .de-opt-label { color: ${t.color.text}; }
}
.de-opt-row[data-hidden] :is(.de-opt-label, .de-opt-value) {
  color: ${t.color.textDisabled};
}
.de-opt-line {
  display: flex; align-items: center; gap: ${t.space.sm}px;
  min-height: ${t.size.rowHeight}px;
}
.de-opt-row[data-kind="switch"] > .de-opt-line { cursor: pointer; }
/* Secondary ink for property labels so section titles and live values lead. */
.de-opt-label {
  flex: 1; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: ${t.color.textMuted}; font-size: ${t.type.body};
}
.de-opt-value {
  flex: 0 1 auto; min-width: 0; max-width: 60%;
  display: inline-flex; align-items: center; gap: ${t.space["2xs"]}px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: ${t.color.textMuted}; font-family: ${t.font.mono}; font-size: ${t.type.body};
}
.de-opt-swatch {
  flex: none;
  width: ${t.icon.marker}px; height: ${t.icon.marker}px;
  border-radius: ${t.radius.xs};
  box-shadow: inset 0 0 0 1px ${t.color.borderStrong};
}
/* Borderless field well matching \`.de-select\` and the inspector's \`.de-field\`. */
.de-opt-input {
  height: ${t.size.rowHeight}px; padding: 0 ${t.space.xs}px;
  border: 1px solid transparent; border-radius: ${CONTROL_RADIUS};
  background: ${t.color.field}; color: ${t.color.text};
  font-family: ${t.font.mono}; font-size: ${t.type.body};
  outline: none;
  transition: background-color ${t.duration.hover} ${t.ease}, border-color ${t.duration.hover} ${t.ease};
}
@media (hover: hover) and (pointer: fine) {
  .de-opt-input:hover { background: ${t.color.fieldHover}; }
}
.de-opt-input:focus-visible { border-color: ${t.color.accent}; }
.de-opt-input:disabled { color: ${t.color.textDisabled}; cursor: default; }
.de-opt-input--number { flex: none; width: 48px; text-align: right; }
.de-opt-input--color { flex: 0 1 auto; min-width: 0; width: 76px; }
.de-opt-input--text { width: 100%; font-family: inherit; }
/* Inline choice selects share one trailing column width across the panel. */
.de-opt-line > .de-select-shell { flex: 0 0 116px; max-width: 56%; min-width: 0; }
.de-opt-row > .de-select-shell { width: 100%; }
.de-opt-color-field {
  flex: 0 1 auto; min-width: 0;
  display: inline-flex; align-items: center; gap: ${t.space["2xs"]}px;
}

/*
 * Quiet hairline slider: 2px track with accent progress and a crisp 10px thumb
 * lifted cleanly off the track by a 2px ground cutout.
 */
.de-opt-slider {
  -webkit-appearance: none; appearance: none;
  display: block; width: 100%; height: 14px; margin: 0;
  background: transparent; cursor: pointer;
}
.de-opt-slider::-webkit-slider-runnable-track {
  height: ${t.space["3xs"]}px;
  background: linear-gradient(to right, ${t.color.accent} var(--de-fill, 0%), ${t.color.borderStrong} var(--de-fill, 0%));
}
.de-opt-slider::-moz-range-track { height: ${t.space["3xs"]}px; background: ${t.color.borderStrong}; }
.de-opt-slider::-moz-range-progress { height: ${t.space["3xs"]}px; background: ${t.color.accent}; }
.de-opt-slider::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none;
  width: 10px; height: 10px;
  margin-top: -${t.space["2xs"]}px;
  border: none; border-radius: 50%; corner-shape: round;
  background: ${t.color.text};
  box-shadow: 0 0 0 2px ${t.color.bg};
  transition: box-shadow ${t.duration.hover} ${t.ease};
}
.de-opt-slider::-moz-range-thumb {
  width: 10px; height: 10px;
  border: none; border-radius: 50%; corner-shape: round;
  background: ${t.color.text};
  box-shadow: 0 0 0 2px ${t.color.bg};
}
.de-opt-slider:focus-visible { outline: none; }
.de-opt-slider:focus-visible::-webkit-slider-thumb { box-shadow: ${FOCUS_RING}; }
.de-opt-slider:focus-visible::-moz-range-thumb { box-shadow: ${FOCUS_RING}; }
.de-opt-slider:disabled { cursor: default; }
.de-opt-slider:disabled::-webkit-slider-thumb { background: ${t.color.textDisabled}; }
.de-opt-slider:disabled::-moz-range-thumb { background: ${t.color.textDisabled}; }

/*
 * Single-row segmented rail for 2–3 short choices and the scope switch:
 * matches \`.de-segmented\` / \`.de-segment\` (panels.ts) edge to edge — one
 * 24px borderless \`field\` track and neutral \`segmentSelected\` chosen fill so
 * stacked options never shout and the hit target stays the full row height.
 */
.de-opt-chips {
  display: flex; align-items: stretch;
  height: ${t.size.rowHeight}px;
  border-radius: ${CONTROL_RADIUS};
  background: ${t.color.field};
}
.de-opt-chip {
  flex: 1; min-width: 0;
  display: inline-flex; align-items: center; justify-content: center; gap: ${t.space["2xs"]}px;
  padding: 0 ${t.space["2xs"]}px;
  border: 1px solid transparent; border-radius: ${CONTROL_RADIUS};
  background: transparent; color: ${t.color.textMuted};
  font-family: inherit; font-size: ${t.type.body}; font-weight: ${t.type.weightValue};
  line-height: ${t.type.leadingFlush};
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  cursor: pointer;
  transition: background-color ${t.duration.hover} ${t.ease}, color ${t.duration.hover} ${t.ease};
}
@media (hover: hover) and (pointer: fine) {
  .de-opt-chip:hover { color: ${t.color.text}; }
}
.de-opt-chip[aria-pressed="true"],
.de-opt-chip[aria-checked="true"] {
  background: ${t.color.segmentSelected};
  color: ${t.color.text};
}
.de-opt-chip:focus-visible { outline: none; box-shadow: ${FOCUS_RING_INSET}; }

/* Folder-scoped host actions (e.g. Replay, Save default) sit quietly beside the chevron. */
.de-opt-folder-act {
  flex: none;
  height: ${t.space.xl}px;
  padding: 0 ${t.space.xs}px;
  border: 1px solid transparent; border-radius: ${t.radius.xs};
  background: transparent; color: ${t.color.textMuted};
  font-family: inherit; font-size: ${t.type.caption}; font-weight: ${t.type.weightValue};
  cursor: pointer;
  transition: background-color ${t.duration.hover} ${t.ease}, color ${t.duration.hover} ${t.ease};
}
@media (hover: hover) and (pointer: fine) {
  .de-opt-folder-act:hover { background: ${t.color.fieldHover}; color: ${t.color.text}; }
}
.de-opt-folder-act:focus-visible { outline: none; box-shadow: ${FOCUS_RING}; }
.de-opt-folder-act[aria-disabled="true"],
.de-opt-folder-act[aria-disabled="true"]:hover {
  background: transparent; color: ${t.color.textDisabled}; cursor: default;
}

/*
 * Pinned host panel action footer (Reset at start edge, Copy and Save at end).
 * Shown only when the prototype exposes panel-level save/reset/copy actions.
 */
.de-opt-foot {
  position: sticky; bottom: 0; z-index: 2;
  display: flex; align-items: center; gap: ${t.space["2xs"]}px;
  padding: ${t.space.sm}px ${t.space.md}px;
  border-top: 1px solid ${t.color.border};
  background: ${t.color.bg};
}
.de-opt-foot[hidden] { display: none; }
.de-opt-foot-btn {
  flex: none;
  height: ${t.size.rowHeight}px;
  padding: 0 ${t.space.sm}px;
  border: 1px solid transparent; border-radius: ${CONTROL_RADIUS};
  background: ${t.color.field}; color: ${t.color.text};
  font-family: inherit; font-size: ${t.type.body}; font-weight: ${t.type.weightValue};
  cursor: pointer;
  transition: background-color ${t.duration.hover} ${t.ease}, color ${t.duration.hover} ${t.ease};
}
@media (hover: hover) and (pointer: fine) {
  .de-opt-foot-btn:hover { background: ${t.color.fieldHover}; }
}
.de-opt-foot-btn--reset {
  margin-right: auto;
  padding: 0 ${t.space.xs}px;
  background: transparent; color: ${t.color.textMuted};
}
@media (hover: hover) and (pointer: fine) {
  .de-opt-foot-btn--reset:hover { background: ${t.color.bgHoverQuiet}; color: ${t.color.text}; }
}
.de-opt-foot-btn--save[data-dirty="true"] { ${accentFillText} }
@media (hover: hover) and (pointer: fine) {
  .de-opt-foot-btn--save[data-dirty="true"]:hover { background: ${t.color.accentSurfaceHover}; }
}
.de-opt-foot-btn[aria-disabled="true"],
.de-opt-foot-btn[aria-disabled="true"]:hover {
  background: ${t.color.bgRaised}; color: ${t.color.textDisabled}; cursor: default;
}
.de-opt-foot-btn--reset[aria-disabled="true"],
.de-opt-foot-btn--reset[aria-disabled="true"]:hover {
  background: transparent; color: ${t.color.textDisabled}; cursor: default;
}
.de-opt-foot-btn:focus-visible { outline: none; box-shadow: ${FOCUS_RING}; }

.de-opt-actions { display: flex; flex-wrap: wrap; gap: ${t.space["2xs"]}px; padding-top: ${t.space["3xs"]}px; }
/*
 * A verb that cannot run, drawn as one, without the attribute that would hide
 * its own explanation.
 *
 * \`aria-disabled\` says it to the accessibility tree and nothing at all to the
 * eye, so a sighted reader would see three identical live buttons and press one
 * that silently declined. This is \`.de-button[disabled]\`'s treatment, restated
 * for the attribute that leaves the control reachable: ink to \`textDisabled\`,
 * fill unchanged, no \`opacity\` — for the reason \`toolbar.ts\` gives, that
 * fading both together is what let the pair drift under the floor to begin
 * with, and it would fade the focus ring off a control that can still be
 * focused. Hover is cancelled too, because a lift is a promise of a press.
 */
.de-opt-actions .de-button[aria-disabled="true"],
.de-opt-actions .de-button[aria-disabled="true"]:hover {
  cursor: default;
  background: ${t.color.bgRaised};
  color: ${t.color.textDisabled};
}
/* \`.de-opt-row--variant\` was here: a bordered card around one saved style in
   the deleted window's second tab. Saved styles are \`.de-option-row\` in the
   right panel and have been for as long as the two lists disagreed about which
   verbs they offered; the modifier only ever dressed the duplicate. */


${agentOptionsCss}
`
