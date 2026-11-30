/**
 * The right panel's tab strip and its panes.
 *
 * The inspector stopped being one scroll of sections when it grew a Code view
 * and a Change-prompts view: those two are not sections you scroll past, they
 * are other things to be looking at. So the panel body becomes a fixed strip
 * plus one scrolling pane, rather than a single scroll with a sticky header —
 * a sticky header would put the code view's own footer at the bottom of a
 * scroll it does not control.
 *
 * Only the RIGHT panel is re-laid out here. The left panel is still one list
 * and still scrolls as a whole.
 */

import { accentFillText, tokens as t } from "../tokens"
import { FOCUS_OUTLINE, FOCUS_RING } from "./panels"

export const inspectorCss = `/* ---------- inspector tabs ---------- */
.de-panel--right .de-panel-body {
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/*
 * A SEGMENTED STRIP OF PILLS, NOT AN UNDERLINED RAIL — the kit's tab-pill
 * treatment, and the reason the icons are gone.
 *
 * The strip was four icon+label tabs under an accent underline. Both halves of
 * that were paying for a problem this panel no longer has. The underline is a
 * mark that needs an edge to sit on, so it forced the strip's border up to
 * \`borderStrong\` — a heavier rule than any of the section dividers below it,
 * which made the top of the panel the loudest thing in it. And the icons were
 * load-bearing only while the labels were competing for a 260px row: three
 * words this short are already scannable, and a glyph in front of each one is
 * three more drawings in a panel whose job is to show someone else's.
 *
 * What replaces it is the selected tab carrying a quiet neutral surface of its
 * own. That reads as "one of these is taken" without an edge to hang off, so
 * the strip's border drops to \`border\` and lines up with every section
 * divider under it — the panel now has one hairline weight, not two.
 *
 * NEUTRAL, not \`accentFill\`, which is what the sibling control in
 * \`options.ts\` gives its pressed tab. That control is a dialog's own two-way
 * switch and can afford to shout; this one is the permanent header of the
 * inspector, and an accent slab sitting there all session competes with the
 * accent that actually means something — the selection on the canvas.
 */
.de-tabs {
  flex: none;
  /*
   * 4px between pills. Two adjacent backgrounds that touch read as one wider
   * container with a seam in it, which is the wrong object, and at 2px the
   * labels ran together as one phrase.
   */
  display: flex; align-items: center; gap: ${t.space["2xs"]}px;
  height: ${t.size.tabBar}px;
  /*
   * The \`md\` step, so the strip has air at both ends rather than a pill
   * pressed against the panel edge. It is the same inset the app chooser
   * above gives its name, so the selected pill's edge and the app name share
   * one left line; the label sits 8px further in, inside the pill.
   */
  padding: 0 ${t.space.md}px;
  border-bottom: 1px solid ${t.color.border};
  /*
   * THE STRIP STILL SCROLLS RATHER THAN SHRINKS, though it now has room.
   *
   * It is kept because the constraint that forced it never went away: the
   * panels are resizable down to \`inspectorMinWidth\` (200px), so the width
   * three tabs have is whatever the user last dragged the seam to, not the
   * width they mounted at. Dropping the icons bought roughly 48px of headroom
   * and bought nothing at all at the narrow end.
   *
   * The other three answers are still worse: letting the tabs shrink truncates
   * the labels of the tabs you are not on, wrapping to a second row doubles
   * the height of a landmark, and clipping silently leaves a tab unreachable.
   *
   * The scrollbar is hidden in both engines — it is 15px of furniture across a
   * 40px landmark, and the thing it would report is already reported by a tab
   * half-cut at the edge. Reachability comes from \`activate()\` instead, which
   * scrolls the selected tab into view, so the keyboard path never depends on
   * the pointer finding a bar that is not drawn.
   */
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  /* The containing block for the pill below. An absolutely positioned child of
     a scroll container scrolls WITH its content, which is the whole reason the
     pill can be one node instead of a background on each tab. */
  position: relative;
}
.de-tabs::-webkit-scrollbar { display: none; }
/*
 * THE INSPECTOR'S STRIP FITS INSTEAD OF SCROLLING (the left panel's keeps the
 * scroller above).
 *
 * The scroller hid the problem rather than answering it. In a coding agent's
 * 620px side panel the inspector is 236px, and the strip came out cut mid-word
 * ("Design systen"), with no ellipsis and nothing to say the strip scrolled; at
 * the default 260px any count on Changes scrolled the strip and cut Design's
 * pill at the start edge. Measured with the chrome's face (SF Pro), the three
 * labels are 40 + 51 + 85px and a two-digit count is 25px more: 201px of ink,
 * already wider than the 199px a 200px inspector gives its strip. So no spacing
 * can keep all three whole at the narrowest width; two steps get as close as
 * a small change can, and an ellipsis is the floor below them.
 *
 * Step one, the pills tighten from the \`sm\` inset to \`2xs\` when the full
 * inset would not fit: below 232px of strip with no count (the three labels at
 * 8px each side and two 4px gaps measure 231.7px), below 264px with a count (a
 * "99+" adds 31px). The strip keeps its \`md\` ends, so the first pill still
 * lines up with the app name, and the 4px gap stays (labels 12px apart). That
 * fits the default 260px with a two-digit count, and 236px with none.
 *
 * Step two, only Design system gives way, and its label ends in an ellipsis.
 * Design and Changes, the two views of the selection, keep their whole names
 * and the count; a two-word label cut to "Design sy…" still names itself,
 * where three cut labels name nothing. Its accessible name is its text, whole.
 * \`clip\`, not \`hidden\`, so no \`scrollIntoView\` can scroll the strip.
 */
.de-panel--right .de-tabs {
  overflow: clip;
  container: de-inspector-tabs / inline-size;
}
.de-panel--right .de-tab { min-width: 0; }
.de-panel--right .de-tab:last-of-type { flex-shrink: 1; }
.de-tab-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@container de-inspector-tabs (width < 232px) {
  .de-panel--right .de-tab { padding: 0 ${t.space["2xs"]}px; }
}
@container de-inspector-tabs (width < 264px) {
  .de-tabs:has(> .de-tab[data-de-count]) .de-tab { padding: 0 ${t.space["2xs"]}px; }
}
/*
 * ONE PILL, WHICH MOVES.
 *
 * The selected tab used to paint its own \`bgHover\` surface, which meant the
 * selection was two boxes taking turns: the old tab's ground vanished and the
 * new tab's appeared, with nothing in between for the eye to follow. On a
 * landmark you switch dozens of times a session that is the difference between
 * a strip you read and a strip you re-read.
 *
 * A single node travelling says the same thing and says it as one object, which
 * is also what makes it cheap: \`transform\` and \`width\` on one absolutely
 * positioned element, no layout on the tabs, nothing per-tab to keep in sync.
 *
 * The kit's 150ms tween, the same one the segmented chip travels on. This is
 * a control pressed constantly, so the pill has to arrive while the eye is
 * still on the label it was sent to.
 *
 * THE FILL IS \`tabSelected\`, the kit's \`--tab-pill-selected\`. A segmented
 * control's \`segmentSelected\` is one rung darker because it sits on a
 * track; this strip has no track, and the darker rung on the bare panel reads
 * as a pressed button rather than a chosen tab.
 *
 * Behind the labels, never over them: \`.de-tab\` takes a stacking index below,
 * and the pill is \`pointer-events: none\` so it cannot eat a click meant for the
 * tab it is sitting under.
 *
 * Guarded on \`[data-de-pill]\` throughout, and \`core/tab-pill.ts\` only sets that
 * attribute once it has measured a non-zero width. So a strip that never gets
 * measured — JSDOM, or a tab activated before first paint — keeps the original
 * per-tab background and loses nothing.
 */
.de-tab-pill {
  position: absolute;
  left: 0; top: 50%;
  width: var(--de-pill-w, 0px);
  height: ${t.size.rowHeight}px;
  transform: translate(var(--de-pill-x, 0px), -50%);
  border-radius: ${t.radius.sm};
  background: ${t.color.tabSelected};
  opacity: 0;
  pointer-events: none;
  transition:
    transform ${t.duration.hover} ${t.ease},
    width ${t.duration.hover} ${t.ease},
    opacity ${t.duration.hover} ${t.ease};
}
.de-tabs[data-de-pill] .de-tab-pill { opacity: 1; }
/*
 * An unselected tab is a CONTROL, so it takes the control ink (rank 3 in the
 * ladder at the top of panels.ts), not the secondary one. At \`textDim\` the
 * unselected tabs sat at the same rank as the hint text inside the pane they
 * switch to — the landmark reading quieter than the body it leads.
 * \`textMuted\` puts them at 10.4:1 dark and 10.5:1 light, a step under the
 * selected tab's full ink.
 *
 * ONE WEIGHT FOR EVERY TAB, and it is the value rung rather than the section
 * one the selected tab used to take. A weight that changes with selection
 * changes the label's WIDTH with it, so every switch shoved the tabs beside it
 * sideways — on a strip that is also a scroller, that is a landmark that moves
 * when you use it. The pill and the full ink say which one is taken; they do
 * not need a third voice that costs layout.
 *
 * The box is a \`rowHeight\` box on the \`sm\` corner with the workhorse step
 * inside it. Being shorter than the 40px strip is the point — a pill that
 * filled the strip would be a filled header, not a control sitting in one.
 *
 * This used to be justified by matching \`.de-opt-tab\`, the two-button
 * pseudo-tab strip inside the floating options window, which was the chrome's
 * other tab-pill — and the justification was always a little thin, since that
 * strip also filled itself with \`accentFill\` where both real strips use a
 * travelling neutral pill. The window is gone, the pseudo-strip with it, and
 * there is one tab treatment in this product now, shared by the two real
 * strips. Its nearest surviving relative is \`.de-opt-chip\` in the Controls
 * pane, and that one is deliberately NOT this box: a chip is a value you pick,
 * not a view you switch to, so it keeps the pill corner and its own padding.
 *
 * \`flex: none\` and \`nowrap\` because the failure this pair prevents is the one
 * the scroller cannot: flex items shrink before their container overflows, so
 * without them the tabs would squeeze to fit and truncate their own labels,
 * and the strip would never scroll at all.
 */
.de-tab {
  flex: none;
  display: inline-flex; align-items: center;
  height: ${t.size.rowHeight}px;
  padding: 0 ${t.space.sm}px;
  border: none; border-radius: ${t.radius.sm};
  background: transparent;
  color: ${t.color.textMuted};
  font-family: inherit; font-size: ${t.type.body}; font-weight: ${t.type.weightValue};
  white-space: nowrap;
  cursor: pointer;
  /* Above the pill, which is a sibling earlier in the DOM and would otherwise
     paint over the label it is meant to sit behind. */
  position: relative;
  z-index: 1;
  /* The ink crossfades with the pill it is handing over to. Colour only — a
     background here would be the second answer to "which one am I on" that the
     hover note below spends five paragraphs refusing. */
  transition: color ${t.duration.hover} ${t.ease}, box-shadow ${t.duration.hover} ${t.ease};
}
/*
 * HOVER BRIGHTENS THE INK AND DRAWS NO SURFACE, so the pill means one thing.
 *
 * The obvious build gives hover \`bgHoverQuiet\` and selection \`bgHover\`, and
 * it was tried: on the dark ground those are \`lift(10)\` and \`lift(12)\`, two
 * greys two percent apart, and the hovered tab also takes the full ink the
 * selected one has. Screenshotted, a hovered neighbour and the selected tab
 * were a pair of pills you had to compare to tell apart — for as long as the
 * pointer rested there, the strip had two answers to "which one am I on".
 *
 * A mark that means "selected" cannot also mean "the mouse is here". So the
 * surface is reserved for selection outright and hover does what this strip
 * did before it had pills at all: it lifts the label from \`textMuted\` to
 * full ink, which is unmistakably a different KIND of change from growing a
 * background, and therefore never mistaken for one.
 */
@media (hover: hover) and (pointer: fine) {
  .de-tab:hover { color: ${t.color.text}; }
}
.de-tab[aria-selected="true"] {
  background: ${t.color.tabSelected};
  color: ${t.color.text};
}
/* Once the pill is real, it owns the surface and the tab stops drawing one —
   two grounds at the same value, one of them travelling, would read as a
   smear. Scoped to the measured state so an unmeasured strip is unchanged. */
.de-tabs[data-de-pill] .de-tab[aria-selected="true"] { background: transparent; }
/* The kit's button focus: an accent edge on the pill's own outline plus a 3px
   halo around it. No press: a tab's feedback is the pill travelling to it. */
.de-tab:focus-visible { ${FOCUS_OUTLINE} }

/*
 * HOW MUCH IS OWED, ON THE CHANGES TAB.
 *
 * A number, not a dot: "there is something here" is the one thing a designer
 * can already infer from opening the panel, and the useful question — one
 * stray tweak, or a session's worth — is exactly what a dot refuses to answer.
 *
 * It is the MUTED ink, not the accent. The accent in this chrome means "this
 * is selected" and is already spent on the pill behind the label; a second
 * accent inside the same pill would be two claims on one colour. The count is
 * not an alert either — it is a fact about a list — and muted keeps a
 * five-item session from reading as an error state.
 *
 * Empty until there is something to say, and \`:empty\` collapses the margin
 * with it, so a tab owing nothing measures exactly what it did before the
 * count existed and the strip's overflow point does not move.
 */
/*
 * A BADGE, not a loose numeral beside a word.
 *
 * It was \`content: attr(data-de-count)\` with a 2px margin and nothing else, so
 * the tab read "Changes 5" — a number set in running text at the same rank as
 * the label, which the eye takes as part of the name. Two digits made it
 * plainer: "Changes 12" reads as a version number.
 *
 * A count is a different KIND of thing from a label and has to be drawn as one.
 * The pill is the smallest treatment that says so — its own surface, its own
 * ink, and a shape the label cannot have.
 *
 * Sized from the scale rather than from a fixed box: \`min-width\` equal to the
 * height makes a single digit a circle and lets a three-digit count grow into a
 * stadium instead of clipping, and a badge that truncates its own number is
 * worse than no badge. The tab's width must not twitch as the count crosses 9
 * either, because the strip is a scroller and its overflow point is a function
 * of that width — which is what tabular figures buy. This rule used to ask for
 * them itself; they are on the chrome root now, once, and \`css/base.ts\` argues
 * why a per-badge declaration was the wrong shape for that property.
 *
 * \`corner-shape: round\`, for the reason the switch track opts out in
 * \`css/base.ts\`: at a radius past half the height the corner box is the whole
 * side, so the chrome's superellipse would square the cap off into a rounded
 * rectangle instead of leaving it a pill.
 *
 * The attribute is still deleted rather than set to "0" by
 * \`installChangeCount\`, so a session owing nothing wears no badge and the tab
 * measures exactly what it did before the count existed.
 */
.de-tab[data-de-count]::after {
  content: attr(data-de-count);
  display: inline-flex; align-items: center; justify-content: center;
  margin-left: ${t.space["2xs"]}px;
  min-width: ${t.space.lg}px; height: ${t.space.lg}px;
  padding: 0 ${t.space["2xs"]}px;
  border-radius: 999px;
  corner-shape: round;
  background: ${t.color.bgHover};
  color: ${t.color.textMuted};
  font-size: ${t.type.micro};
  font-weight: ${t.type.weightValue};
  line-height: ${t.type.leadingFlush};
  /*
   * It arrives, rather than simply being there.
   *
   * The badge appears the moment the first edit lands, at full size, and the
   * strip is a flex row — so the tab it belongs to gets wider and everything to
   * its right is shoved along, in one frame, while the user is looking at the
   * canvas. Scaling in from the middle does not remove the reflow (the width is
   * layout, and layout is not animatable here without measuring), but it does
   * separate the two events: the strip makes room, and a beat later something
   * lands in it.
   *
   * The kit reserves its overshoot for drops and reorders, so the badge
   * settles on the reveal curve at the 150ms tween, from the kit's modal
   * starting scale: an arrival in place, not a pop.
   */
  animation: de-tab-count-in ${t.duration.hover} ${t.easeReveal};
}
@keyframes de-tab-count-in { from { transform: scale(0.96); opacity: 0; } }
/*
 * Chosen, the badge takes the accent.
 *
 * The selected tab already wears a neutral surface, so a neutral chip on top of
 * it is a plate on a plate — 1.16:1 apart in dark and the same colour in
 * light, which loses the count at exactly the moment the user is looking at
 * the list it counts. \`accentFillText\` rather than a bare background because
 * the indigo fill and its white ink are one decision: 4.97:1 dark, 6.70:1
 * light.
 */
.de-tab[aria-selected="true"][data-de-count]::after { ${accentFillText} }

.de-tabpanel {
  flex: 1; min-height: 0;
  display: flex; flex-direction: column;
  overflow-y: auto; overscroll-behavior: contain;
}
/* An author \`display\` beats the UA [hidden] rule, so restate it. */
.de-tabpanel[hidden] { display: none; }
/* No native bar inside a panel: the overlay thumb in css/panels.ts. */

/* ---------- Appearance and Typography ---------- */
.de-app-actions { display: contents; }
/* The blend menu: a transparent native select over the drop glyph, so the
   platform draws the menu under its trigger. */
.de-app-blend { cursor: pointer; }
.de-app-blend--set { background: ${t.color.accentSoft}; }
.de-app-blend-select {
  position: absolute; inset: 0;
  width: 100%; height: 100%;
  opacity: 0; cursor: pointer;
  border: none; margin: 0; padding: 0;
  font: inherit;
}
.de-app-blend:has(.de-app-blend-select:focus-visible) { ${FOCUS_RING} }
/* Turned per corner; inline-flex so the rotation pivots on the glyph box. */
.de-app-corner { display: inline-flex; }
/* Typed marks in the type settings rails, where no drawn glyph exists. */
.de-type-mark {
  font-size: ${t.type.body};
  font-weight: ${t.type.weightValue};
  line-height: 1;
}
/* Text on the weight select's inset: its 4px padding inside the same border. */
.de-type-family > .de-field-label { display: none; }
.de-type-family > input { padding-inline-start: ${t.space["2xs"]}px; }
/*
 * The layer header, Figma's first row: the layer type at the section titles'
 * 8px inset, and the actions on the section headers' column, the last one
 * centred over the rows' 24px action column. Taller than a section header
 * because it heads the whole tab, the way Figma's 48 out-measures its 40.
 */
.de-layerhead {
  position: relative;
  height: ${t.size.tabBar}px;
  display: flex; align-items: center; gap: ${t.space.sm}px;
  padding: 0 ${t.space.sm}px;
  border-bottom: 1px solid ${t.color.border};
}
.de-layerhead-title {
  flex: 1 1 auto; min-width: 0;
  display: flex; align-items: center; gap: ${t.space.xs}px;
  color: ${t.color.text};
  font-size: ${t.type.body}; font-weight: ${t.type.weightTitle};
}
.de-layerhead--component .de-layerhead-title { color: ${t.color.component}; }
.de-layerhead-title > svg { flex: none; }
.de-layerhead-name { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.de-layerhead-actions {
  flex: none;
  display: flex; align-items: center; gap: ${t.space.sm}px;
  margin-inline-end: ${(t.size.rowHeight - t.size.miniSize) / 2}px;
}
.de-layerhead-more[aria-expanded="true"],
.de-layerhead-ask[aria-expanded="true"] { background: ${t.color.bgHover}; }
/* Under its trigger and aligned to the trigger's end edge. The card and its
   rows are the canvas layer menu's (\`.de-layer-menu\` in css/layers.ts), so
   the chrome keeps one menu look; only placement and the shortcut column are
   set here. */
.de-layerhead-menu {
  z-index: 2;
  top: calc(50% + ${t.size.miniSize / 2 + t.space["2xs"]}px);
  inset-inline-end: ${t.space.sm + (t.size.rowHeight - t.size.miniSize) / 2}px;
  outline: none;
}
/* Ask agent's card ends under its own trigger, one mini button and one gap
   in from More actions. */
.de-layerhead-menu--ask {
  inset-inline-end: ${t.space.sm + (t.size.rowHeight - t.size.miniSize) / 2 + t.size.miniSize + t.space.sm}px;
}
.de-layerhead-menu .de-layerhead-menu-row {
  display: flex; align-items: center; justify-content: space-between; gap: ${t.space.lg}px;
}
.de-layerhead-menu .de-layerhead-menu-row[aria-disabled="true"] {
  background: transparent; color: ${t.color.textDisabled}; cursor: default;
}
.de-layerhead-menu-key { color: ${t.color.textDim}; font-weight: ${t.type.weightBody}; }
/* ---------- selection colors ---------- */
/* The summary is a read-out, so a press on it folds the section like the rest
   of the bar does in Figma, instead of being caught as a header action. */
.de-selcolor-section > .de-section-header > .de-section-actions { pointer-events: none; }
/* Only a folded section shows the summary; unfolded, the rows say it. The last
   24px cell lands on the rows' action column. */
.de-selcolor-section > .de-section-header:not(.de-section-header--collapsed) .de-selcolor-summary { display: none; }
.de-selcolor-summary {
  display: flex; align-items: center;
  margin-inline-end: -${(t.size.rowHeight - t.size.miniSize) / 2}px;
}
.de-selcolor-chit {
  box-sizing: border-box;
  width: ${t.icon.action}px; height: ${t.icon.action}px;
  margin: 0 ${(t.size.rowHeight - t.icon.action) / 2}px;
  border-radius: ${t.radius.xs};
  box-shadow: inset 0 0 0 1px ${t.color.border};
}
.de-selcolor-more {
  min-width: ${t.size.rowHeight}px;
  text-align: center;
  color: ${t.color.textDim};
  font-size: ${t.type.caption}; font-weight: ${t.type.weightBody};
}
/* The well ends where Fill's does: this row has no eye, and a wider well would
   break the column the paint rows share. */
.de-selcolor-row .de-paint-row { padding-inline-end: ${t.size.miniSize + t.space["2xs"]}px; }
`
