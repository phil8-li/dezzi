/**
 * Floating bottom toolbar: one row of icons, read left to right.
 *
 * Every control in it is a glyph with a hover tip now, including the two that
 * used to carry words. The mode switch was the last holdout and the argument
 * for its label was a good one — no 16px drawing says "the editor is not
 * intercepting your clicks" — but the bar it was written for had three
 * controls in it. At ten, one wide pill among nine squares is not emphasis,
 * it is a ragged row: the squares no longer line up into clusters, and the
 * cluster is the thing that makes ten controls findable at all. The word did
 * not disappear, it moved into the tip and into the accessible name, which is
 * where every other control in this strip has always kept its.
 *
 * It used to carry a zoom stepper, a measurement reminder and an overflow menu
 * inventorying every Figma tool this editor does not have. All three answered
 * questions nobody asked at the bottom of the screen — the zoom scaled a
 * transformed ancestor the product's own `layoutId` morphs cannot survive, the
 * measure button was a label for a modifier that works whether or not you press
 * it, and the inventory was a changelog wearing a menu. What is left is the set
 * of things a click here actually does.
 *
 * Two more went the same way, and for the same reason.
 *
 *  - The Hand tool. It suppressed selection so the page could be scrolled, but
 *    the wheel and the trackpad scroll the live page in EVERY mode, so all it
 *    added was a state in which clicking did nothing — the exact thing the mode
 *    switch below now says in a word.
 *  - The Move tool, as a separate button. With Hand gone it was a one-member
 *    radio group: a control whose pressed state could never change. The arrow it
 *    drew was the useful part, so the arrow moved INTO the mode switch, where it
 *    finally means something, because there the pointer really does change hands.
 *
 * The two panel toggles STAY here, and this is the one place they live — a
 * disclosure with two homes is a disclosure with two answers. Each draws ONE
 * mark, and the mark is now the PANEL rather than what the panel holds: a
 * framed box with its left column inked, and the same box mirrored. Naming the
 * contents (a layer stack, a slider rack) made two unrelated drawings that had
 * to be learned as a pair, and dated as soon as either panel grew a second tab.
 * Left and right are read rather than remembered.
 *
 * They are also the two controls in the bar that report ON without the accent
 * chip. The glyph fills, and that is all — see `quiet` on `panelToggle`.
 *
 * Every glyph in the strip is drawn at ONE size, `GLYPH`, and inks the same
 * share of its grid (see `inkViewBox` in `core/icons.ts`). Two glyphs at the
 * same nominal size still read a step apart when one of them fills more of its
 * box, so the size alone was never the whole of "consistent".
 *
 * "Copy notes and edits" has left this bar for the second time, and this time
 * without a square. It came back once because the panel that holds the same
 * Copy can be CLOSED, and handing the work over from the only place it was
 * drawn meant first reopening 260px you had shut on purpose. That argument
 * expired with the change below it: Notes and Inspect now raise the right panel
 * on the tab that answers them, so the list is up by the time there is anything
 * in it worth copying. What is left is the chord — `notes.copy` runs
 * `copyBrief` directly, and a keydown is as much a user gesture as a click, so
 * the clipboard still opens for it.
 *
 * One thing LEFT this bar, and it was never a tool: the way back to the
 * chooser. It names the app the whole editor is pointed at, and that is a
 * statement about what you are looking at rather than a thing you do to this
 * page — while everything else in this strip is a verb about the current
 * selection. A control answering "which app is this?" belongs above the panel
 * that lists what is IN that app, not among the verbs, so it now lives at the
 * top of the left panel, where the name it shows reads as the heading for the
 * tree underneath it instead of as the one word in a row of glyphs.
 *
 * The remaining tool state is still mirrored into the vendor engine so its
 * selection mode stays in sync with ours — two sources of truth for "what does a
 * click do" is the fastest way to make a direct-manipulation tool feel broken.
 *
 * Read left to right the row is: what a click does (the pointer, and notes) —
 * what to do with what you did (step back, step forward) — and what the editor
 * is showing you (how the chrome is painted, the left panel, the right panel,
 * and then the whole editor away).
 *
 * The two mode controls also REACH the right panel, which is the one place this
 * bar's clusters touch. Inspect raises Design, Notes raises Changes; each mode
 * has exactly one tab that is the rest of it, and the pairing is enforced in
 * `chooseMode` (`core/context.ts`) rather than here, so the keymap cannot
 * arrive at a different panel than the buttons do.
 *
 * The pill also MOVES. It is a floating surface over someone else's product,
 * and the product does not know it is coming: parked at the bottom centre it
 * covers a tab bar on one app and a cookie banner on the next, and the only
 * remedy was to hide the whole editor. It is draggable by its ground now, the
 * way Agentation's is, and it remembers where it was put. The disc remembers
 * its own corner separately — `shell/drag.ts` owns the gesture both use, and
 * nothing else about either of them.
 */

import { copyHandover } from "../annotations/handover"
import { TOOLBAR_INSET } from "../core/css/toolbar"
import { editorMode, modeChanged } from "../core/store"
import {
  APPEARANCE_KEY,
  avatarCursorEnabled,
  currentDeskTheme,
  onAvatarCursorChange,
  setDeskThemePref,
} from "../core/accent"
import { avatarGlyph, type AvatarGlyph } from "../core/avatar"
import { after, el } from "../core/dom"
import { focusControl } from "../core/focus"
import { canRedo, canUndo, onHistoryChange, redo, undo } from "../core/history"
import { icon, type IconName, type IconWeight } from "../core/icons"
import { prefersReducedMotion } from "../core/motion"
import { swapMark, type SwapMark } from "../core/swap-mark"
import { chordLabel, SHORTCUTS } from "../core/keymap"
import { registerCommand, runCommand } from "../core/commands"
import { readPref, writePref } from "../core/prefs"
import { tipAttrs } from "../core/tooltip"
import { tokens, type ThemeName } from "../core/tokens"
import type { EditorContext } from "../core/context"
import { DRAG_SLACK, installDrag } from "./drag"
import { hostTheme, inAgentPanel, onHostBridgeChange } from "./agent-host"
import { deskTheme, deskThemeExplicit, isInDesk, onDeskThemeChange, tellDeskTheme } from "./desk"
import { onInsetsChange } from "./insets"

/**
 * The one size every glyph in this strip is drawn at.
 *
 * The mode switch used to draw its arrow at 14 while everything else drew at
 * 16, on the theory that a glyph beside a word should sit back. Beside a row of
 * 16s it does not read as deferential, it reads as a different icon set. The
 * ramp in `tokens.icon` owns that number now, and `IconSize` turns the 14 this
 * once was into a compile error rather than something to catch in review.
 */
const GLYPH = tokens.icon.action

/**
 * Everything in the bar that is a control rather than ground.
 *
 * A press that lands on any of these is that control's press and never a drag.
 * The bar holds nothing but buttons now that its one anchor has gone to the
 * left panel; the anchor and the field types are named anyway, because the
 * failure if one is ever added and missed here is silent — a text field you
 * cannot put a caret in, because dragging its own text moved the toolbar
 * instead.
 */
const CONTROLS = "button, a, input, select, textarea"

/**
 * Draw a control's glyph, and only when the weight it draws has changed.
 *
 * Every toggle in this bar changes its mark when it flips, because ON is a FILL
 * here rather than a heavier stroke — and a fill is a different `<svg>` rather
 * than a different value on the one already mounted.
 *
 * ## Both drawings are mounted, and the flip is a crossfade
 *
 * This used to be `replaceChildren`, and a replacement cannot be animated: the
 * new node has no previous state, so it paints at its final appearance and the
 * change is a cut. `core/swap-mark.ts` holds the general form of the fix —
 * stack the two glyphs in one sized box and crossfade — and this takes the
 * TOGGLE variant of it, which keeps `currentColor` instead of going green,
 * because the accent surface under a pressed tool has already said which state
 * it is in and a second, greener claim would contradict it.
 *
 * ## Why the guard outlived the rewrite
 *
 * `syncPressed` runs on every mode, panel and history change, and the weight
 * is unchanged in nearly all of them. Under the old build an
 * unconditional call tore the node out from under the pointer — dropping hover
 * until it moved — and restarted the stroke transition in `css/icons.ts`, so a
 * glyph flickered while a selection was being dragged around. Under this one a
 * redundant call would only be a redundant `classList.toggle`, but the guard
 * stays: it is also what keeps a repaint that changed nothing from re-running
 * the crossfade.
 *
 * The pair is built on first use and cached against the element, so it cannot
 * outlive the button it belongs to; a control whose glyph NAME changes gets a
 * fresh pair rather than a stale one.
 */
const glyphMarks = new WeakMap<HTMLElement, { name: IconName; mark: SwapMark }>()
const hoverResetters = new WeakMap<HTMLElement, () => void>()

function drawGlyph(button: HTMLElement, name: IconName, weight: IconWeight): void {
  if (button.dataset.deWeight === weight && glyphMarks.get(button)?.name === name) return
  button.dataset.deWeight = weight
  hoverResetters.get(button)?.()
  let entry = glyphMarks.get(button)
  if (!entry || entry.name !== name) {
    entry = {
      name,
      mark: swapMark(name, {
        size: GLYPH,
        done: name,
        restWeight: "outline",
        doneWeight: "filled",
        tint: "inherit",
      }),
    }
    glyphMarks.set(button, entry)
    button.replaceChildren(entry.mark.node)
  }
  entry.mark.show(weight === "filled")
}

/**
 * The key a control answers to, spelled the platform's way, read off the one
 * table in `core/keymap.ts`.
 *
 * The tips used to write their own — `isMac() ? "⌘Z" : "Ctrl+Z"`, twice — which
 * is exactly how a tooltip comes to advertise a shortcut the keymap no longer
 * binds. Asking the table means a control with no key shows no key, and a key
 * that moves moves in the tip on the same commit.
 */
function keyFor(command: string): string | undefined {
  const shortcut = SHORTCUTS.find((entry) => entry.command === command)
  return shortcut && chordLabel(shortcut.chord)
}

/**
 * The mode switch's second line: its key, then what pressing it leads to.
 *
 * The key leads because the sentence after it is long, and a tip is read left
 * to right until it stops being useful — "V" is the part a designer is looking
 * for the second time they hover. `tipAttrs` joins on one separator, so the two
 * are composed here rather than by teaching it a third slot nothing else wants.
 */
function modeDetail(detail: string): string {
  const key = keyFor("mode.inspect")
  return key ? `${key} · ${detail}` : detail
}

/**
 * The pointer mode, in the two states this one control can show.
 *
 * `label` names what the control IS, and pressed means the mode is live. It
 * used to wear the name of the current state while its `aria-pressed` tracked
 * `interactive`, so the arrow filled at the exact moment the editor handed the
 * pointer away — a lit control announcing its own feature was off. `detail` is
 * the consequence, and it reaches the user through the tip.
 *
 * The glyph is the same arrow in both states — filled while the editor holds
 * the pointer, hollow once it has handed it over. Weight, not colour: this pair
 * is read in the corner of the eye at `GLYPH`, and a mode told apart by hue
 * alone is not told apart at all. It is also the same arrow the floating
 * launcher wears, because it is the same claim about who owns the pointer.
 *
 * Interactive has no button of its own. It is what you get when neither Inspect
 * nor Notes is on; a third control would offer two ways into one state and a
 * fourth combination to get stuck in.
 */
const MODES = {
  inspecting: {
    label: "Inspect",
    weight: "filled",
    detail: "Click an element to select it",
  },
  interactive: {
    label: "Inspect",
    weight: "outline",
    detail: "Off. Clicks go to the app",
  },
} as const satisfies Record<string, { label: string; weight: IconWeight; detail: string }>

/**
 * An ACTION, not a toggle, and the glyph is the whole of it.
 *
 * It wore `aria-pressed` and the pressed fill every other control in this bar
 * wears, which asked the reader to decode two things at once: a sun that means
 * "light is available" sitting in a lit chip that means "something is on". The
 * chip was answering a question nobody had — the chrome's colour is the most
 * visible state on the screen, so a control reporting it is restating what the
 * whole editor already says.
 *
 * So: no pressed state, and the name says what pressing DOES rather than where
 * you are. A button whose label is the outcome needs no state of its own.
 */
const THEMES = {
  dark: { label: "Switch to light mode", glyph: "Sun" },
  light: { label: "Switch to dark mode", glyph: "Moon" },
} as const satisfies Record<ThemeName, { label: string; glyph: IconName }>

/**
 * Where the choice is kept, and it IS kept — unlike the bar's drag position.
 *
 * `shell/drag.ts` argues the bar's position out of storage on the grounds that a
 * 600px pill reappearing mid-page reads as a broken layout rather than as a
 * preference. A theme is the opposite case: it is a preference in the plainest
 * sense, there is nothing surprising about the editor looking the way you left
 * it, and a designer who picked light and found dark again tomorrow would have
 * to re-pick it every single morning.
 */
const THEME_KEY = "dezzi:theme"

/**
 * Where the editor is showing: a browser tab, a tab of the Mac app's desk, or
 * an agent's panel.
 *
 * All three frame the same proxy origin, so one storage key let a press made
 * once in any of them win in the others for good: a panel in a light agent
 * stayed dark because of a press in a browser tab weeks ago (round 6 review
 * M3). Each keeps its own choice now. A framed editor that is not the desk's
 * counts as a panel before its ticket checks out, so the right choice paints
 * from the first frame.
 */
type ThemeSurface = "tab" | "desk" | "panel"

function themeSurface(): ThemeSurface {
  if (inAgentPanel()) return "panel"
  if (isInDesk()) return "desk"
  return window.parent !== window ? "panel" : "tab"
}

/** A browser tab keeps the key it always had, so what it shows today does not change. */
function themeKey(surface: ThemeSurface): string {
  return surface === "tab" ? THEME_KEY : `${THEME_KEY}:${surface}`
}

/**
 * The stored choice, or null when there is not one that can be trusted. The raw
 * string "light" or "dark"; `core/prefs.ts` guards the blocked-storage throw,
 * which here would cost the whole editor rather than a theme, because this runs
 * during `installToolbar`.
 */
/** The OS appearance as this frame's media query reads it; null where there is none (JSDOM). */
function systemTheme(): ThemeName | null {
  const query = window.matchMedia?.("(prefers-color-scheme: light)")
  return query ? (query.matches ? "light" : "dark") : null
}

function storedTheme(key = THEME_KEY): ThemeName | null {
  const raw = readPref(key)
  return raw === "light" || raw === "dark" ? raw : null
}

/**
 * Write the theme where the palette can see it — in two places, on purpose.
 *
 * `css/base.ts` declares the custom properties on `:root` and keys the light
 * block off `data-de-theme`, so `<html>` is what actually switches the chrome:
 * it is the only ancestor shared by the four roots the editor mounts on
 * `<body>`, and a popover parked outside the editor root would otherwise stay
 * dark on a light page. The editor root carries the same attribute so the
 * scoped selector beside it is real rather than decoration.
 *
 * Re-queried rather than captured at install: `mountShell` runs first so the
 * root is already there, but a lane that cannot find it must still theme the
 * document rather than throw on a null.
 */
const THEME_SWITCH_MS = Number.parseFloat(tokens.duration.reveal) + 50
let themeSwitchTimer: ReturnType<typeof after> | null = null

function clearThemeSwitching(): void {
  if (themeSwitchTimer !== null) {
    clearTimeout(themeSwitchTimer)
    themeSwitchTimer = null
  }
  document.documentElement.removeAttribute("data-de-theme-switching")
}

function applyTheme(theme: ThemeName, animate = false): void {
  const docEl = document.documentElement
  const prev = docEl.getAttribute("data-de-theme")
  if (animate && prev && prev !== theme && !prefersReducedMotion()) {
    docEl.setAttribute("data-de-theme-switching", "")
    if (themeSwitchTimer !== null) clearTimeout(themeSwitchTimer)
    themeSwitchTimer = after(THEME_SWITCH_MS, () => {
      themeSwitchTimer = null
      docEl.removeAttribute("data-de-theme-switching")
    })
  }
  docEl.setAttribute("data-de-theme", theme)
  document.querySelector(".de-root")?.setAttribute("data-de-theme", theme)
}

export function installToolbar(context: EditorContext): () => void {
  const { slots, bridge } = context
  const cleanups: Array<() => void> = []

  /*
   * One tool, mirrored once.
   *
   * The vendor engine has its own idea of the active tool and the canvas reads
   * ours, so the two have to agree; with the tool cluster gone there is no
   * moment at which they could diverge, which makes this an install-time
   * statement rather than a per-click sync.
   */
  try {
    bridge.store.setActiveTool("select")
  } catch {
    // Vendor tool set is version-pinned; a missing mode is not fatal.
  }

  /**
   * The one control that changes what a click means everywhere, and it sits at
   * the far LEFT, first in the strip, because it is the question every other
   * control's answer depends on.
   *
   * `de-button--mode` on a `de-tool` looks like a mistake and is not: the class
   * is the name two other lanes address this control by, and the square is what
   * it is drawn as now. Renaming it would be a rename in files this change does
   * not own, for no gain a reader of the bar can see.
   */
  const cursorGlyph = (): IconName => (avatarCursorEnabled() ? "Cursor" : "CursorStandard")

  const interactiveButton = el(
    "button",
    {
      class: "de-tool de-button--mode",
      type: "button",
      "aria-pressed": "true",
      ...tipAttrs(MODES.inspecting.label, { second: modeDetail(MODES.inspecting.detail) }),
      /*
       * Pressing an ON mode turns it OFF, and off means interactive.
       *
       * That is the whole three-mode rule stated once: Inspect and Notes are
       * the two things the editor can be doing with a click, and interactive is
       * the absence of both. Choosing a mode rather than flipping a boolean
       * is what stops the fourth, undescribable state where the editor has
       * handed the pointer away and is still intercepting clicks to pin notes.
       * `chooseMode`, because a person pressed it: Inspect also raises Design.
       */
      onclick: () => context.chooseMode(editorMode() === "inspecting" ? "interactive" : "inspecting"),
    },
    [icon(cursorGlyph(), GLYPH, MODES.inspecting.weight)]
  )

  /** Name, tip and glyph are one fact about the mode, so one function writes them. */
  const paintMode = (): void => {
    const inspecting = editorMode() === "inspecting"
    const mode = inspecting ? MODES.inspecting : MODES.interactive
    interactiveButton.setAttribute("aria-pressed", String(inspecting))
    // Through `tipAttrs` rather than two `setAttribute` calls with the separator
    // written out again here: the name and the hover text are built the same
    // way for every other control in the bar, and this is the only one that
    // rebuilds them after install.
    for (const [name, value] of Object.entries(tipAttrs(mode.label, { second: modeDetail(mode.detail) }))) {
      interactiveButton.setAttribute(name, value)
    }
    /*
     * The weight now agrees with `aria-pressed` instead of contradicting it.
     *
     * It is still named here rather than left to CSS, because the glyph has to
     * hollow in TWO states — interactive and annotating — and `aria-pressed`
     * only distinguishes one of them. Filled means "a click selects", which is
     * true in exactly one of the three modes.
     */
    drawGlyph(interactiveButton, cursorGlyph(), mode.weight)
  }

  /*
   * Nothing here reports the outbox, and that is deliberate. The
   * count lives in one place, the Changes tab's badge; a square here carrying
   * it was a second reader that could disagree with the panel it pointed at,
   * and its only action, "open the panel", is what the inspector toggle does.
   */

  /**
   * The notes brief, on the clipboard — a COMMAND, with no square in the bar.
   *
   * `notes.copy` is registered on it below, and a keydown is as much a user
   * gesture as a click, so the clipboard still opens for it. The copy itself is
   * `copyHandover`, the same call the Changes tab's Copy makes, so the chord and
   * the button put the same text on the clipboard and say the same toast.
   */
  const copyBrief = (): void => {
    copyHandover(context.toast)
  }

  /**
   * The button and the shortcut are the same call, not two that agree.
   *
   * `travel` is what Cmd+Z runs and what the button runs, so the refresh and
   * the disabled state cannot drift apart — which is the shape the old Undo
   * button failed at from the other direction: it asked the vendor engine
   * whether there was anything to undo, and the answer was always no.
   *
   * No toast. Undo and redo are direct manipulation: the canvas moving back is
   * the report, and a card per ⌘Z stacked over the corner on every press.
   */
  const travel = (direction: "undo" | "redo") => {
    if (direction === "undo") undo()
    else redo()
    // The inspector reads the element, so the panel is stale until it re-reads.
    context.refresh()
  }

  /*
   * A HOOK, not a circular arrow.
   *
   * These wore Lucide's `RotateCcw` and `RotateCw`, which are arrows bent
   * around 300 degrees of a circle, and they were the two marks in the bar that
   * read a size larger than everything beside them. Measured, they inked 13.5
   * of the 16 lattice against a 12-unit panel frame — but the extra size is not
   * really the number. A closed ring gives the eye no gap to stop at, so it
   * reads as one big round thing at whatever size it is drawn, and it says the
   * more roundabout thing too: the reader has to work out which way a circle is
   * turning before they know which button goes back.
   *
   * `ToolUndo` and `ToolRedo` are half a ring with a straight shaft and an
   * arrowhead pointing the way they travel. Simpler to read, a unit and a half
   * smaller, and — the reason the family can draw them at all — a half ring is
   * cut on the vertical diameter, where the tangent is horizontal, so the shaft
   * and the tail land on the lattice instead of leaving the curve at an angle
   * nothing else here can meet.
   */
  const undoButton = el(
    "button",
    {
      class: "de-tool",
      type: "button",
      // Spelled the way the platform spells it, since the tooltip is the only
      // place the shortcut is written down.
      ...tipAttrs("Undo", { second: keyFor("history.undo") }),
      onclick: () => travel("undo"),
    },
    [icon("ToolUndo", GLYPH)]
  )

  const redoButton = el(
    "button",
    {
      class: "de-tool",
      type: "button",
      ...tipAttrs("Redo", { second: keyFor("history.redo") }),
      onclick: () => travel("redo"),
    },
    [icon("ToolRedo", GLYPH)]
  )

  /**
   * A panel toggle that NAMES its panel and lets the panel report itself.
   *
   * It used to own two drawings — an open layout and a collapsed one — and swap
   * between them, on the reasoning that a pressed tint is a colour-only signal.
   * True, but the conclusion was wrong: the thing being reported is a whole side
   * of the screen, and it is either there or it is not. Nobody consults a 16px
   * rectangle to find out whether the panel they are looking at is open. What
   * they cannot get from the screen is which panel a button opens, and a picture
   * of a sliding rectangle does not answer that either — so the mark names the
   * CONTENTS instead: the layer tree, and the controls.
   *
   * The name stays put through both states — "Toggle …" is true either way, and
   * a name that rewrote itself under the pointer would be the second report of a
   * state `aria-pressed` already carries. `aria-pressed` is read from the store
   * rather than remembered from the last click, since the shell writes
   * `layersOpen` and `inspectorOpen` too and a button counting its own clicks
   * would drift the first time anything else moved the flag.
   *
   * ON FILLS THE MARK, and that is the one thing the state says on the glyph
   * itself. It used to say it in stroke weight alone — half a unit heavier,
   * applied by `css/icons.ts` — which is a signal you can only read by
   * comparing: set the pressed glyph beside the same glyph at rest and the
   * difference is obvious, look at one button on its own and there is nothing
   * to measure it against. That is the wrong shape for these four, because the
   * question they answer ("are notes armed?", "is the inspector up?") is asked
   * of ONE button at a time. Solid or hollow needs no reference.
   *
   * The mode switch two clusters to the left has always done this, for exactly
   * this reason, and it has been the only control in the bar that does. Three
   * toggles reporting their state one way and a fourth reporting it another was
   * the actual inconsistency — the fix is the rest of them catching up rather
   * than the pointer giving up its fill.
   */
  const panelToggle = (options: {
    label: string
    glyph: IconName
    read: () => boolean
    write: (next: boolean) => void
    /** The key that does the same thing, for the tip. Not every toggle has one. */
    key?: string
    /**
     * Report ON with the GLYPH alone — no accent chip behind it.
     *
     * The chip is the right report for a mode, because a mode is a claim about
     * what the next click will do and there is nothing on screen to check it
     * against until you make one. A panel toggle is the opposite case: press it
     * and a quarter of the screen appears. Lighting the button as well is the
     * third report of one fact, and two accent squares in a four-glyph cluster
     * flatten the distinction the cluster is there to make — "what a click
     * does" and "what is on screen" stop looking like different questions.
     *
     * So the fill in the mark carries it, which is the signal that survives
     * having nothing to compare against, and the square stays quiet.
     */
    quiet?: boolean
  }) => {
    const { label, glyph, read, write, key, quiet } = options
    const button = el(
      "button",
      {
        class: quiet ? "de-tool de-tool--quiet" : "de-tool",
        type: "button",
        ...tipAttrs(label, { second: key }),
        onclick: () => write(!read()),
      },
      [icon(glyph, GLYPH)]
    )
    const paint = () => {
      const on = read()
      button.setAttribute("aria-pressed", String(on))
      // One read of the state, two reports of it: the attribute for anything
      // listening, the weight for the eye. Painting them from separate reads is
      // how a button comes to look off while announcing itself on.
      drawGlyph(button, glyph, on ? "filled" : "outline")
    }
    return { button, paint }
  }

  /*
   * The two panels, drawn as the SIDES they are.
   *
   * These wore the contents — a layer stack and a slider rack — on the argument
   * that what a designer cannot get from the screen is which panel a button
   * opens, and that a picture of the panel does not answer it either. The first
   * half still holds and the second turned out to be false in the one way that
   * matters: the two marks were unrelated drawings that happened to sit next to
   * each other, so the pair had to be learned. Left and right are one drawing
   * mirrored, and a mirrored pair is read rather than remembered — the
   * side the ink is on IS the side of the screen that moves.
   *
   * It also stops the marks lying as the panels grow. The left panel has held
   * three tabs since Assets and Design system landed there, so a layer stack on
   * its button names one of them; the right one holds Design, Changes and
   * Design system, and sliders name a section of a section. A panel's contents
   * are a moving target. Which edge it is attached to is not.
   */
  const layersToggle = panelToggle({
    label: "Show or hide left panel",
    glyph: "PanelLeft",
    read: () => context.getState().layersOpen,
    write: (next) => context.setState({ layersOpen: next }),
    key: keyFor("panel.left.toggle"),
    quiet: true,
  })
  const inspectorToggle = panelToggle({
    label: "Show or hide inspector",
    glyph: "PanelRight",
    read: () => context.getState().inspectorOpen,
    write: (next) => context.setState({ inspectorOpen: next }),
    quiet: true,
  })

  /**
   * Canvas view: every page of the app on one board, and back to the live page.
   *
   * Third in the bar, straight after the two modes: it is the other half of
   * "where am I working" — one live page, or every page on a board — and it is
   * reached for as often as they are. It is QUIET for the reason the panel
   * toggles are: pressing it replaces the page with a board of frames, so an
   * accent chip would be the third report of a change nobody can miss.
   *
   * It goes through commands rather than importing the board. The board installs
   * after the toolbar (it needs the panels' insets to size itself), and a name
   * resolved at click time is the same seam the keymap already uses — so the
   * button and ⇧1 cannot drift into doing two different things.
   *
   * Hovering it starts loading the current page's frame, so the frame the page
   * shrinks into on the way out has usually painted by the time the motion ends.
   */
  const canvasToggle = panelToggle({
    label: "Canvas view",
    glyph: "Grid2x2",
    read: () => context.getState().canvasView,
    write: () => void runCommand("view.canvas.toggle"),
    key: keyFor("view.canvas"),
    quiet: true,
  })
  canvasToggle.button.setAttribute("data-de-control", "canvas")
  const prewarmCanvas = () => void runCommand("view.canvas.prewarm")
  canvasToggle.button.addEventListener("pointerenter", prewarmCanvas)
  // A task later on focus, because the commonest focus this button gets is
  // the board handing it back from inside its closing transition's update
  // callback, where a canvas measure and a frame's setup sat between Escape
  // and the frame that shows the page again. A Tab onto it has no such hurry.
  canvasToggle.button.addEventListener("focus", () => void setTimeout(prewarmCanvas, 0))

  /**
   * Annotation mode, beside the mode switch rather than the panel toggles.
   *
   * It answers the same question the mode switch answers — what does a click
   * do — and a designer scanning the bar for that answer must not have to find
   * it in two places. The panel toggles next door answer a different one:
   * which surfaces are on screen. Grouping this with them would file "clicking
   * now writes a note" under "a panel is open", which is the same category
   * error as putting undo in with them.
   *
   * It TURNS INTERACTIVE MODE OFF, and has to. Interactive mode hands every
   * click to the app; annotation mode intercepts every click. Both true at
   * once is not a state the canvas can act on, and leaving the user to
   * discover that by clicking is worse than deciding it here — the last mode
   * pressed is plainly the one meant.
   *
   * It keeps the accent chip the two panel toggles have given up, and that is
   * the distinction the chip is now FOR: a mode is a claim about the next
   * click, with nothing on screen to check it against until the click is made.
   * See `quiet` above.
   */
  const annotateToggle = panelToggle({
    label: "Notes",
    glyph: "MessageSquare",
    read: () => editorMode() === "annotating",
    // The other half of the three-mode rule. Turning notes ON leaves inspect
    // behind; turning it OFF lands in interactive, not back in inspect —
    // leaving a mode is not a request for a different one. Two writes used to
    // do this (`annotating` here, `interactive` there) and the pair could
    // interleave into the state where the editor had given the pointer away
    // and was still swallowing clicks.
    //
    // Raising it also raises the Changes tab, which is where the notes it pins
    // land. That rule is `chooseMode`'s rather than this button's, so the ⌥
    // key bound to the same mode cannot arrive at a different panel.
    write: (next) => context.chooseMode(next ? "annotating" : "interactive"),
    key: keyFor("mode.notes"),
  })

  /**
   * Which way the chrome is painted — and it sits with the panel toggles,
   * because that cluster is the one that answers "what is the editor showing
   * you". Layers and the inspector say which surfaces are up; this says how all
   * of them are inked. Neither changes what a click means, and neither touches
   * the document or the file, which is what keeps it out of the two clusters
   * either side of it.
   *
   * BEFORE "Hide editor", not after. Hide is the terminal member of this
   * cluster — the one that takes the whole bar with it — and a control read
   * after the one that removes the bar is a control in the wrong place. So the
   * run escalates: one panel, the other panel, how it is all painted, then all
   * of it away.
   *
   * No `prefers-color-scheme`, on first run or ever. See the note on
   * `storedTheme` for where the choice lives; the reason not to seed it from
   * the OS is that this chrome is a frame around SOMEONE ELSE'S product, and
   * the OS preference is a fact about the designer's desktop rather than about
   * the thing under review. Honouring it would also quietly change the editor's
   * appearance for every user on a light desktop the next time they load it,
   * with no interaction to explain the change — which is the one thing "default
   * to the current appearance" rules out. If this ever follows anything, it
   * should follow the app in the viewport, not the menu bar above it.
   *
   * What it does follow is the window it sits in, and only while the
   * designer has not chosen there: the agent window around an MCP App panel
   * (`hostTheme`), or the Mac app's desk around one of its tabs (`deskTheme`).
   * A dark inspector in a light chat, or under a light tab strip, reads as two
   * products. A press of the button is a choice for the surface it was made
   * in (`themeSurface`), and it wins there from then on; following stores
   * nothing, so a browser tab keeps opening dark. Until the desk speaks, a
   * desk tab takes the Mac's appearance from its own frame: the desk gives its
   * frames `color-scheme: light dark`, so the frame's media query reads the
   * Mac's setting, and the first paint matches the strip instead of flashing
   * the browser tab's old choice (round 6 re-review N2). Where the host has
   * said nothing, a panel keeps the browser tab's old choice, as it did before
   * the choices were split.
   */
  /** A press this page load, for when storage is blocked and the write was dropped. */
  let pressed: { surface: ThemeSurface; theme: ThemeName } | null = null
  const resolveTheme = (): ThemeName => {
    const surface = themeSurface()
    if (surface === "desk") {
      if (pressed?.surface === "desk") return pressed.theme
      if (deskThemeExplicit()) return deskTheme() ?? "dark"
      return storedTheme(themeKey("desk")) ?? currentDeskTheme() ?? deskTheme() ?? systemTheme() ?? "dark"
    }
    const chosen = (pressed?.surface === surface ? pressed.theme : null) ?? storedTheme(themeKey(surface))
    const legacy = surface === "tab" ? null : storedTheme(THEME_KEY)
    return chosen ?? hostTheme() ?? deskTheme() ?? legacy ?? "dark"
  }
  let theme: ThemeName = resolveTheme()

  /*
   * Sun and Moon are both mounted, and the flip crossfades between them.
   *
   * `drawGlyph` cannot serve this one: its pair is two WEIGHTS of a single
   * glyph, and these are two different drawings. Same helper underneath, same
   * `inherit` tint for the same reason — this is a toggle, not a confirmation.
   *
   * `Sun` rests and `Moon` is the swapped-to state, which follows the table
   * above: the dark theme offers the sun, so `show(true)` means light is on.
   */
  const themeMark = swapMark(THEMES.dark.glyph, {
    size: GLYPH,
    done: THEMES.light.glyph,
    tint: "inherit",
  })
  themeMark.show(theme === "light")

  const themeButton = el(
    "button",
    {
      class: "de-tool",
      type: "button",
      ...tipAttrs(THEMES[theme].label),
      onclick: () => setTheme(theme === "light" ? "dark" : "light"),
    },
    [themeMark.node]
  )

  /** Name, tip and glyph are one fact about the theme, so one function writes them. */
  const paintTheme = (): void => {
    hoverResetters.get(themeButton)?.()
    for (const [name, value] of Object.entries(tipAttrs(THEMES[theme].label))) {
      themeButton.setAttribute(name, value)
    }
    themeMark.show(theme === "light")
  }

  const setTheme = (next: ThemeName): void => {
    const surface = themeSurface()
    pressed = { surface, theme: next }
    theme = next
    // Tell the desk BEFORE painting so the parent top bar and this editor enter
    // their 250ms palette crossfade on the same compositor frame.
    if (surface === "desk") tellDeskTheme(next)
    applyTheme(next, true)
    writePref(themeKey(surface), next)
    if (surface === "desk") setDeskThemePref(next)
    paintTheme()
  }

  // The panel's hello can land after the bar is up, and says it again when the
  // host's theme changes; the desk says its scheme when the tab loads, when the
  // Mac's appearance changes, and when another desk tab or window switches
  // theme. A panel that leaves takes nothing back: the chrome stays as it is
  // rather than flash on a frame that is going away.
  let surfaceNow = themeSurface()
  const follow = (): void => {
    const surface = themeSurface()
    const moved = surface !== surfaceNow
    surfaceNow = surface
    if (!moved && !hostTheme() && !deskTheme()) return
    const explicitFromDesk = surface === "desk" && deskThemeExplicit() && deskTheme()
    if (explicitFromDesk) {
      pressed = null
      writePref(themeKey("desk"), explicitFromDesk)
      setDeskThemePref(explicitFromDesk, false)
    }
    const next = resolveTheme()
    if (next === theme) return
    theme = next
    applyTheme(next, true)
    paintTheme()
  }
  cleanups.push(onHostBridgeChange(follow), onDeskThemeChange(follow), clearThemeSwitching)
  // Sync theme changes across same-origin tabs via `storage`.
  const onThemeStorage = (event: StorageEvent): void => {
    const surface = themeSurface()
    const key = themeKey(surface)
    const matchAppearance = surface === "desk" && event.key === APPEARANCE_KEY
    if (event.key !== key && !matchAppearance && event.key !== null) return
    const next = resolveTheme()
    if (next === theme) return
    theme = next
    applyTheme(next, true)
    paintTheme()
  }
  window.addEventListener("storage", onThemeStorage)
  cleanups.push(() => window.removeEventListener("storage", onThemeStorage))

  // Restore before anything paints. `installToolbar` runs inside the same task
  // as `mountShell`, so the attribute is on `<html>` before the first frame and
  // a session that ended in light mode never flashes dark on its way back.
  applyTheme(theme, false)
  if (surfaceNow === "desk" && !deskThemeExplicit()) {
    const storedDesk = storedTheme(themeKey("desk")) ?? currentDeskTheme()
    if (storedDesk) tellDeskTheme(storedDesk, { restore: true })
  }

  /**
   * Rulers on the canvas's top and left edges, and their guides.
   *
   * Third in the bar, right after Inspect and Notes: the three canvas tools
   * lead the strip, followed by Canvas view, history, and the chrome controls.
   * QUIET for the panel toggles' reason: pressing it puts a frame on screen, so
   * an accent chip would be the third report of a change nobody can miss. The
   * one button Phil allowed past nine, for this (`tools/budget.json`).
   */
  const rulersToggle = panelToggle({
    label: "Rulers",
    glyph: "Ruler",
    read: () => context.getState().rulers,
    write: (next) => context.setState({ rulers: next }),
    key: keyFor("view.rulers"),
    quiet: true,
  })

  /**
   * The way out of the editor's way — and it sits with the panel toggles,
   * because it is the same question asked about everything at once.
   *
   * Closing both panels never achieved this. The bar stayed, and behind the
   * bar the canvas lane stayed too, so every click on the product was still
   * being swallowed by an editor with almost nothing on screen to explain why.
   * This one stands the whole thing down, hands the pointer back, and leaves a
   * single button in the corner as the receipt.
   *
   * No `aria-pressed`. A toggle reports a state you can see it in; press this
   * and the button itself is gone, so the honest thing is a plain action whose
   * name says where it goes. Its tip names the `chrome.toggle` key (⌘.),
   * because that key also brings the editor back.
   */
  const hideButton = el(
    "button",
    {
      class: "de-tool",
      type: "button",
      ...tipAttrs("Hide editor", { second: keyFor("chrome.toggle") }),
      onclick: () => context.setChromeHidden(true),
    },
    /*
     * A cross, where this used to draw four arrows converging on a centre.
     *
     * The arrows were the honest mark while collapsing was a jump cut: one
     * surface vanished, another appeared, and the glyph had to carry the whole
     * story of where the editor went. The collapse animates now — the bar
     * shrinks toward the corner the disc grows out of — so the motion tells
     * that story, and the four arrows were left restating it at 16px. A cross
     * says the plainer thing that is left: this closes.
     *
     * `ToolClose` rather than `X`: the bar keeps a name of its own so its
     * cross can be redrawn without touching the seven other places `X` is
     * drawn, most of them at `icon.marker`. Both are Phosphor's `x` today.
     */
    [icon("ToolClose", GLYPH)]
  )

  // UI3 keeps one slim, stable strip at the bottom. Selection never moves it.
  //
  // ONE group, and the reading order carries what the clusters used to.
  //
  // There were three, each answering a different question: what a click does,
  // what to do with what you did, and what the editor is showing you. The
  // partition was real, and it was still costing more than it returned. Every
  // control in this bar is a 32px square, so the only thing a cluster could be
  // made of was air — and air between squares that look identical does not say
  // WHICH question the break is about, only that somebody drew one. Eight
  // glyphs is short enough to read straight through; the reader who needs undo
  // finds it by its glyph, not by working out which third of the bar it is in.
  //
  // What the clusters were protecting survives as ORDER, which costs nothing
  // and cannot be misread as a stray gap. Left to right: the mode leads, because
  // every other control's answer depends on which mode you are in; the notes
  // toggle sits with it, because it is the other thing a click can mean; the
  // rulers sit third beside them, framing the page for measuring and guides;
  // canvas view comes fourth ("one live page, or every page on a board"); then
  // time travel over what you did; then the chrome — how it is painted, the
  // left panel, the right panel, and then all of it away. Hide is last because
  // nothing is read after the control that takes the bar off screen.
  //
  // The mirrored pair still has to stay adjacent and in screen order — a panel
  // on the left, a panel on the right — which is the one adjacency in this run
  // that is load-bearing rather than conventional. The theme leads them rather
  // than splitting them.
  slots.toolbar.append(
    el("div", { class: "de-toolbar-group" }, [
      interactiveButton,
      annotateToggle.button,
      rulersToggle.button,
      canvasToggle.button,
      undoButton,
      redoButton,
      themeButton,
      layersToggle.button,
      inspectorToggle.button,
      hideButton,
    ])
  )

  /**
   * The bar, draggable by its ground.
   *
   * Four things about this are decisions rather than plumbing.
   *
   * ITS OWN POSITION, and only its own. The drag holds the box it last
   * resolved, which outlives every collapse and expand of the session because
   * the element and the gesture both do — so a bar that was moved is still
   * moved when the editor comes back. The disc keeps a separate one. They were
   * briefly a single shared position, which is what a collapse that MORPHED
   * one surface into the other needed; the collapse is a fade now, nothing
   * travels, and two surfaces you can park independently is the better trade.
   *
   * THE GROUND ONLY. A press that lands on a control belongs to that control,
   * so `grabbable` declines it and the drag is never armed — which is also why
   * a drag can never fire the control it ends over. The browser dispatches a
   * click to the nearest common ancestor of the mousedown and the mouseup
   * targets, and a gesture that began on the ground has a ground element on one
   * side of that pair, so the common ancestor is always the bar itself and
   * never a button inside it. Worth knowing because the obvious belt — swallow
   * the click in a capture listener — does NOT work in this chrome: the
   * shell's `restoreChromeFocus` guard replaces `stopPropagation` and
   * `preventDefault` with no-ops for every event aimed at our own surfaces, so
   * a handler here cannot cancel anything. See `shell/shell.ts`.
   *
   * `--de-bar-left` / `--de-bar-right`, not the app's own pair. Those two hold
   * their value while the chrome is hidden; the app's collapse to zero. A bar
   * clamped against zero the moment it is hidden would slide out from under
   * the panels while it faded, which is the exact jump those variables were
   * introduced to prevent, now applied to a bar that has been dragged.
   *
   * `TOOLBAR_INSET` as the margin, because that is the inset the pill rests at.
   * A dragged surface should be able to land exactly where an undragged one
   * sits, or the resting position is somewhere the user cannot choose.
   */
  /*
   * The size is KEPT, not asked for, once the browser has reported it.
   *
   * Every clamp needs the pill's size, and the clamps run exactly when the
   * app's inset has just changed — a panel toggled, the editor hidden or shown.
   * Asking the element then forced a layout of the whole app for a number the
   * inset cannot affect: the pill sits outside the app and is as wide as its
   * own buttons. A ResizeObserver hands over each new border box after the
   * frame's own layout, so the kept size is current at every paint, and the
   * element is measured directly only until the first report arrives.
   */
  let size: { width: number; height: number } | null = null
  let sizeObserver: ResizeObserver | null = null
  if (typeof ResizeObserver === "function") {
    sizeObserver = new ResizeObserver(([entry]) => {
      const box = entry.borderBoxSize?.[0]
      size = box ? { width: box.inlineSize, height: box.blockSize } : null
    })
    sizeObserver.observe(slots.toolbar)
    cleanups.push(() => sizeObserver?.disconnect())
  }
  const measure = () => {
    if (size) return size
    const rect = slots.toolbar.getBoundingClientRect()
    return { width: rect.width, height: rect.height }
  }

  const resetAllHoverStories = (): void => {
    for (const button of slots.toolbar.querySelectorAll<HTMLButtonElement>("button.de-tool")) {
      hoverResetters.get(button)?.()
    }
  }

  const drag = installDrag({
    element: slots.toolbar,
    dragging: "de-toolbar--dragging",
    slack: DRAG_SLACK,
    inset: TOOLBAR_INSET,
    sides: ["--de-bar-left", "--de-bar-right"],
    size: measure,
    grabbable: (event) =>
      !(event.target instanceof Element) || event.target.closest(CONTROLS) === null,
    paint(box) {
      if (slots.toolbar.classList.contains("de-toolbar--dragging")) resetAllHoverStories()
      /*
       * `left` is the pill's CENTRE, not its left edge.
       *
       * The centring `translateX(-50%)` stays in force while the bar is
       * dragged, and it has to: base.ts restates that translate with
       * `!important` under reduced motion, so an inline `transform: none` here
       * would lose to it and shunt the bar half its own width sideways for the
       * one person who asked for less motion. Writing the centre into `left`
       * leaves the transform alone and keeps both arrangements true at once.
       */
      slots.toolbar.style.left = `${box.x + measure().width / 2}px`
      slots.toolbar.style.top = `${box.y}px`
      // The stylesheet anchors the pill to the bottom; a dragged one is
      // anchored to the top, and both cannot be in force at once.
      slots.toolbar.style.bottom = "auto"
    },
    rest() {
      slots.toolbar.style.removeProperty("left")
      slots.toolbar.style.removeProperty("top")
      slots.toolbar.style.removeProperty("bottom")
    },
    /**
     * Where the pill rests: the middle of the WINDOW, at the bottom inset.
     *
     * Where `css/toolbar.ts` puts it — `left: 50vw` and `bottom: TOOLBAR_INSET`
     * — restated here because the clamp cannot read a stylesheet. The inset is
     * the one shared constant; the centring is restated, so keep it in
     * agreement — a second answer to "where does it rest" is a bar that jumps
     * the first time a panel is toggled, which is the exact bug this pair
     * exists to close.
     *
     * A top-LEFT, where the stylesheet writes a centre, because that is the
     * corner `installDrag` bounds and paints from. `paint` above converts back.
     */
    anchor: () => {
      const { width, height } = measure()
      return {
        x: (window.innerWidth - width) / 2,
        y: window.innerHeight - height - TOOLBAR_INSET,
      }
    },
  })

  /*
   * A SEAM drag moves the same edges a toggle moves, and does not go through
   * the store.
   *
   * The subscription below hears the two panel flags, which is every way a
   * panel can appear or disappear — but not the way it can grow. Pulling the
   * inspector out to its share of a narrow window walks its inner edge across
   * a bar that is centred on the window and knows nothing about it, and with
   * nothing listening here the bar would sit under the panel until the next
   * toggle. `resize.ts` already filters this down to the frames where the
   * published inset actually moved, so it is one clamp per changed pixel-width
   * and not one per pointermove.
   */
  cleanups.push(() => drag.destroy())
  cleanups.push(onInsetsChange(() => drag.place()))

  const syncPressed = () => {
    paintMode()
    layersToggle.paint()
    inspectorToggle.paint()
    annotateToggle.paint()
    canvasToggle.paint()
    rulersToggle.paint()
    undoButton.toggleAttribute("disabled", !canUndo())
    redoButton.toggleAttribute("disabled", !canRedo())
  }

  cleanups.push(
    context.subscribe((next, previous) => {
      if (
        next.layersOpen !== previous.layersOpen ||
        next.inspectorOpen !== previous.inspectorOpen ||
        next.chromeHidden !== previous.chromeHidden
      ) {
        drag.place()
      }
      if (
        !modeChanged(next, previous) &&
        next.layersOpen === previous.layersOpen &&
        next.inspectorOpen === previous.inspectorOpen &&
        next.canvasView === previous.canvasView &&
        next.rulers === previous.rulers
      ) {
        return
      }
      syncPressed()
    })
  )
  cleanups.push(context.onRefresh(syncPressed))
  cleanups.push(onHistoryChange(syncPressed))
  cleanups.push(onAvatarCursorChange(paintMode))

  /*
   * This bar has no keyboard listener. It publishes what its controls DO, and
   * `shell/shortcuts.ts` is the one module in the editor that listens for a key.
   *
   * It used to own two chords — ⌘. and ⌘Z — each carrying its own copy of the
   * guards. That was fine at two and is not at thirty: the point of a
   * Figma-sized keymap is that "does this key already do something?" has ONE
   * place to ask. What stays here is the behaviour, because the behaviour is the
   * bar's: `travel` is the same call the buttons make, so the toast, the refresh
   * and the disabled state cannot drift between a click and a keystroke.
   *
   * `notes.copy` no longer has a button to go through — it IS the copy now, and
   * the clipboard write still lands inside a real user gesture because a keydown
   * is one. That is what let the square leave the bar without the chord leaving
   * with it.
   *
   * Registered rather than exported, so that nothing has to care which of the
   * two lanes is installed first: a name in the registry is resolved at the
   * moment the key is pressed, by which time everything that mounts has.
   */
  registerCommand("chrome.toggle", () => context.setChromeHidden(!context.getState().chromeHidden))
  registerCommand("chrome.hide", () => context.setChromeHidden(true))
  /*
   * THE KEYBOARD'S WAY INTO THE CHROME, and the bar is the right place to land.
   *
   * The editor mounts on `<body>`, so it sits LAST in tab order behind the
   * whole of the host app; and while a selection exists the canvas consumes Tab
   * outright for sibling navigation. Between the two there was no route from
   * the page into the chrome that did not involve a mouse. This is it.
   *
   * It lands on the first enabled TOOL rather than on the bar, because the bar
   * is a `div`: focusing a container draws a ring around a strip and says
   * nothing about what the reader has arrived at. The first tool is the
   * selection tool, which is where a pointer user starts too.
   *
   * It UNHIDES first. A collapsed editor is `visibility: hidden`, whose whole
   * purpose is that nothing inside it can take focus — so asking while hidden
   * would silently do nothing, which is the one outcome a keyboard affordance
   * must never have. `setChromeHidden(false)` on a chrome that is already up is
   * a no-op, so the ordinary case costs nothing.
   *
   * The focus waits a frame for the same reason: unhiding is a state write, and
   * the element is not focusable until the class it drives has landed.
   * `focusControl` rather than `.focus()` so the ring is actually drawn — this
   * is a keyboard gesture by construction, and the modality guard in
   * `core/focus.ts` has to be told so.
   */
  registerCommand("chrome.focus", () => {
    context.setChromeHidden(false)
    requestAnimationFrame(() => {
      focusControl(slots.toolbar.querySelector<HTMLElement>("button:not([disabled])"))
    })
  })
  registerCommand("history.undo", () => travel("undo"))
  registerCommand("history.redo", () => travel("redo"))
  registerCommand("notes.copy", copyBrief)

  syncPressed()

  for (const button of slots.toolbar.querySelectorAll<HTMLButtonElement>("button.de-tool")) {
    cleanups.push(attachHoverStory(button, slots.toolbar))
  }

  return () => {
    resetAllHoverStories()
    for (let i = cleanups.length - 1; i >= 0; i -= 1) cleanups[i]()
    slots.toolbar.replaceChildren()
  }
}

/* ---------- toolbar icon hover stories ---------- */

const SVG_NS = "http://www.w3.org/2000/svg"
const HOVER_INTENT_MS = 50
const LEAVE_RATE = -1.4
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)"
let fxCounter = 0

interface HoverRun {
  holds: boolean
  anims: Animation[]
  /** One-shot actor motion on a held story: plays once and does not reverse on leave. */
  actorAnims: Animation[]
  cleanup: () => void
  leaving: boolean
  token: number
}

type StoryState =
  | { kind: "idle" }
  | { kind: "waiting"; timer: ReturnType<typeof setTimeout> }
  | { kind: "playing"; run: HoverRun; token: number }
  | { kind: "holding"; run: HoverRun; token: number }
  | { kind: "reversing"; run: HoverRun; token: number }

function svgNode<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag)
  node.setAttribute("data-de-fx", "")
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}

function shownSvg(button: HTMLElement): SVGSVGElement | null {
  const swap = button.querySelector(".de-swap")
  if (!swap) return button.querySelector<SVGSVGElement>("svg[data-de-glyph]")
  const done = swap.classList.contains("de-swap--done")
  return swap.querySelector<SVGSVGElement>(done ? ".de-swap-done" : ".de-swap-rest")
}

/**
 * The inks the `Cursor` glyph is baked at (outline, filled), which
 * `test/icon-cases.mjs` pins to `tools/icons/legacy-glyphs.json`. The blink
 * frame comes from the same `avatarGlyph` call, so it lands on the eyes drawn.
 */
const CURSOR_INKS = { outline: 18, filled: 20 }
let cursorGlyphs: AvatarGlyph[] | null = null

/** The shown avatar glyph's parts, and its eyes shut, or null when the drawing is not the avatar's. */
function avatarBlink(svg: SVGSVGElement, filled: boolean): { base: { all: SVGPathElement[]; eyes: SVGPathElement[] }; shut: SVGPathElement[] } | null {
  cursorGlyphs ??= [avatarGlyph("point", 24, CURSOR_INKS.outline, true), avatarGlyph("point", 24, CURSOR_INKS.filled)]
  const paths = Array.from(svg.querySelectorAll<SVGPathElement>(":scope > path"))
  if (filled) {
    const d = paths.length === 1 ? paths[0].getAttribute("d") : null
    const glyph = cursorGlyphs.find((g) => g.body + g.eyes.join("") === d)
    if (!glyph) return null
    // The body again with the slits cut out, laid over the open drawing.
    const lid = svgNode("path", { d: glyph.body + glyph.shut.join(""), "fill-rule": "evenodd", fill: "currentColor", stroke: "none" })
    return { base: { all: paths, eyes: [] }, shut: [lid] }
  }
  const eyes = paths.slice(1)
  const glyph = cursorGlyphs.find((g) => eyes.length === 2 && g.eyes.every((d, i) => eyes[i].getAttribute("d") === d))
  if (!glyph) return null
  const shut = glyph.shut.map((d) => svgNode("path", { d, fill: "currentColor", stroke: "none" }))
  return { base: { all: paths, eyes }, shut }
}

function runStory(svg: SVGSVGElement): HoverRun | null {
  if (typeof svg.animate !== "function") return null
  const name = svg.getAttribute("data-de-glyph")
  const filled = svg.getAttribute("fill") === "currentColor"
  const anims: Animation[] = []
  const actorAnims: Animation[] = []
  const restores: Array<() => void> = []

  const track = (
    target: Element,
    frames: Keyframe[],
    options: KeyframeAnimationOptions,
    bucket: Animation[] = anims
  ): Animation => {
    const anim = target.animate(frames, options)
    bucket.push(anim)
    return anim
  }

  const origin = (target: SVGElement, value: string): void => {
    const prev = target.style.transformOrigin
    target.style.transformOrigin = value
    restores.push(() => {
      target.style.transformOrigin = prev
    })
  }

  const hideBase = (nodes: Iterable<SVGElement>): void => {
    for (const node of nodes) {
      const prev = node.style.opacity
      node.style.opacity = "0"
      restores.push(() => {
        node.style.opacity = prev
      })
    }
  }

  const makeCleanup = () => () => {
    for (const anim of [...anims, ...actorAnims]) {
      try {
        anim.cancel()
      } catch {
        // Animation may already be idle.
      }
    }
    for (const restore of restores) restore()
    for (const extra of svg.querySelectorAll("[data-de-fx]")) extra.remove()
  }

  // 1. Inspect (Cursor): the avatar notices the pointer. One blink, then a
  // small lean toward its tip that returns; it plays once and does not hold.
  if (name === "Cursor") {
    const blink = avatarBlink(svg, filled)
    if (!blink) return null
    const { base, shut } = blink
    svg.append(...shut)
    // The eyes go first and shut for about 120ms of the 170 (character spec:
    // a blink lasts about 180ms and shows no arc). Opacity swaps, so the
    // stroke and the silhouette never scale.
    const open = [1, 1, 0, 0, 1, 1]
    const offsets = [0, 0.12, 0.18, 0.88, 0.94, 1]
    const frames = (values: number[]): Keyframe[] => values.map((opacity, i) => ({ opacity, offset: offsets[i] }))
    for (const eye of base.eyes) track(eye, frames(open), { duration: 170 })
    for (const lid of shut) track(lid, frames(open.map((v) => 1 - v)), { duration: 170, fill: "both" })
    // The lean: 0.6 of a grid unit along the line from the middle to the tip
    // (up and left), well under the one unit the spec allows, and back. The
    // body follows the eyes (character spec: eyes first, then one move): it
    // waits 100ms, peaks at about 210ms with the eyes open again, and settles
    // by 420ms, the 170ms blink plus a 250ms reveal. The easing is per
    // keyframe; on the whole effect it would pull the peak to 40ms, eyes shut.
    for (const part of [...base.all, ...shut]) {
      track(
        part,
        [
          { transform: "translate(0px, 0px)", offset: 0 },
          { transform: "translate(0px, 0px)", offset: 0.24, easing: EASE_OUT },
          { transform: "translate(-0.4px, -0.45px)", offset: 0.5, easing: tokens.ease },
          { transform: "translate(0px, 0px)", offset: 1 },
        ],
        { duration: 420 }
      )
    }
    return { holds: false, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 1b. Inspect (CursorStandard): original standard cursor hover story — clicks
  // along its pointing nose and three click rays radiate from the tip, holding while hovered.
  if (name === "CursorStandard") {
    const path = svg.querySelector<SVGPathElement>("path")
    if (!path) return null
    track(
      path,
      [
        { transform: "translate(0px, 0px)", offset: 0 },
        { transform: "translate(-1.8px, -1.8px)", offset: 0.28 },
        { transform: "translate(-1.8px, -1.8px)", offset: 0.42 },
        { transform: "translate(0.25px, 0.25px)", offset: 0.8 },
        { transform: "translate(0px, 0px)", offset: 1 },
      ],
      { duration: 540, easing: EASE_OUT },
      actorAnims
    )
    const rays = [
      "M1.7 1.7 L-0.4 -0.4",
      "M4.4 1.1 L4.8 -1.2",
      "M1.1 4.4 L-1.2 4.8",
    ]
    rays.forEach((d, index) => {
      const ray = svgNode("path", {
        d,
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 1.75,
        "stroke-linecap": "round",
        "stroke-dasharray": 4,
      })
      svg.append(ray)
      track(
        ray,
        [
          { strokeDashoffset: 4, opacity: 0, offset: 0 },
          { strokeDashoffset: 3.6, opacity: 1, offset: 0.12 },
          { strokeDashoffset: 0, opacity: 1, offset: 1 },
        ],
        { duration: 220, delay: 130 + index * 30, easing: EASE_OUT, fill: "both" }
      )
    })
    return { holds: true, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 2. Notes (MessageSquare): three message dots appear left-to-right and hold while hovered.
  if (name === "MessageSquare") {
    const xs = [8.3, 11.8, 15.3]
    if (!filled) {
      xs.forEach((cx, index) => {
        const dot = svgNode("circle", { cx, cy: 11.8, r: 1.25, fill: "currentColor", stroke: "none" })
        svg.append(dot)
        track(
          dot,
          [
            { opacity: 0, transform: "translate(0px, 1.8px)" },
            { opacity: 1, transform: "translate(0px, 0px)" },
          ],
          { duration: 200, delay: index * 110, easing: EASE_OUT, fill: "both" }
        )
      })
    } else {
      const path = svg.querySelector<SVGPathElement>("path")
      if (!path) return null
      const id = `de-fx-msg-${++fxCounter}`
      const defs = svgNode("defs", {})
      const mask = svgNode("mask", { id, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: 24, height: 24 })
      mask.append(svgNode("rect", { x: 0, y: 0, width: 24, height: 24, fill: "white", stroke: "none" }))
      xs.forEach((cx, index) => {
        const dot = svgNode("circle", { cx, cy: 11.8, r: 1.35, fill: "black", stroke: "none" })
        mask.append(dot)
        track(
          dot,
          [
            { opacity: 0, transform: "translate(0px, 1.8px)" },
            { opacity: 1, transform: "translate(0px, 0px)" },
          ],
          { duration: 200, delay: index * 110, easing: EASE_OUT, fill: "both" }
        )
      })
      defs.append(mask)
      svg.prepend(defs)
      path.setAttribute("mask", `url(#${id})`)
      restores.push(() => path.removeAttribute("mask"))
    }
    return { holds: true, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 3. Rulers (Ruler): two precision guides pull out from the top and left rulers
  // into the open canvas corner, intersect, and hold while hovered.
  if (name === "Ruler") {
    const guides = [
      "M16.75 11.5 V21",
      "M11.5 16.75 H21",
    ]
    guides.forEach((d, index) => {
      const line = svgNode("path", {
        d,
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 1.6,
        "stroke-linecap": "round",
        "stroke-dasharray": 10.5,
      })
      svg.append(line)
      track(
        line,
        [
          { strokeDashoffset: 10.5, opacity: 0, offset: 0 },
          { strokeDashoffset: 9.8, opacity: 0.85, offset: 0.08 },
          { strokeDashoffset: 0, opacity: 0.85, offset: 1 },
        ],
        { duration: 240, delay: index * 95, easing: EASE_OUT, fill: "both" }
      )
    })
    return { holds: true, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 4. Canvas view (Grid2x2): the joined grid opens out into four separate page
  // frames on a canvas board and holds while hovered, in both outline and filled.
  if (name === "Grid2x2") {
    if (!filled) {
      const base = Array.from(svg.children).filter((child): child is SVGElement => child instanceof SVGElement)
      if (!base.length) return null
      hideBase(base)
      const frames: Array<[string, number, number]> = [
        ["M5.7 3.9 H12 V12 H3.9 V5.7 A1.8 1.8 0 0 1 5.7 3.9 Z", -1.6, -1.6],
        ["M12 3.9 H18.3 A1.8 1.8 0 0 1 20.1 5.7 V12 H12 Z", 1.6, -1.6],
        ["M3.9 12 H12 V20.1 H5.7 A1.8 1.8 0 0 1 3.9 18.3 Z", -1.6, 1.6],
        ["M12 12 H20.1 V18.3 A1.8 1.8 0 0 1 18.3 20.1 H12 Z", 1.6, 1.6],
      ]
      frames.forEach(([d, dx, dy], step) => {
        const card = svgNode("path", {
          d,
          fill: "none",
          stroke: "currentColor",
          "stroke-width": 2,
          "stroke-linejoin": "round",
        })
        svg.append(card)
        track(
          card,
          [
            { transform: "translate(0px, 0px)" },
            { transform: `translate(${dx}px, ${dy}px)` },
          ],
          { duration: 280, delay: step * 50, easing: EASE_OUT, fill: "both" }
        )
      })
      return { holds: true, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
    }
    const base = svg.querySelector<SVGPathElement>("path")
    const d = base?.getAttribute("d")
    if (!base || !d) return null
    const subpaths = d.split(/(?=M)/).filter(Boolean)
    if (subpaths.length !== 4) return null
    // Source order is TL, BL, TR, BR; spread in reading order TL, TR, BL, BR.
    const order: Array<[number, number, number]> = [
      [0, -1.5, -1.5],
      [2, 1.5, -1.5],
      [1, -1.5, 1.5],
      [3, 1.5, 1.5],
    ]
    hideBase([base])
    order.forEach(([subIndex, dx, dy], step) => {
      const tile = svgNode("path", { d: subpaths[subIndex], fill: "currentColor", stroke: "none" })
      svg.append(tile)
      track(
        tile,
        [
          { transform: "translate(0px, 0px)" },
          { transform: `translate(${dx}px, ${dy}px)` },
        ],
        { duration: 280, delay: step * 50, easing: EASE_OUT, fill: "both" }
      )
    })
    return { holds: true, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 5 & 6. Undo / Redo (ToolUndo, ToolRedo): mirrored hook arrows stepping back/forward.
  if (name === "ToolUndo" || name === "ToolRedo") {
    const dir = name === "ToolUndo" ? -1 : 1
    const pivot = name === "ToolUndo" ? "13.5px 13.5px" : "10.5px 13.5px"
    const parts = Array.from(svg.children).filter((child): child is SVGElement => child instanceof SVGElement)
    if (!parts.length) return null
    parts.forEach((part, index) => {
      origin(part, pivot)
      const shift = index === 0 ? dir * 2.4 : dir * 1.5
      track(
        part,
        [
          { transform: "translate(0px, 0px) rotate(0deg)", offset: 0 },
          { transform: `translate(${shift}px, 0px) rotate(${dir * 15}deg)`, offset: 0.34 },
          { transform: `translate(${-shift * 0.15}px, 0px) rotate(${-dir * 2.5}deg)`, offset: 0.76 },
          { transform: "translate(0px, 0px) rotate(0deg)", offset: 1 },
        ],
        { duration: 600, easing: EASE_OUT }
      )
    })
    return { holds: false, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 7a. Theme in dark mode (Sun): the sun shines — each ray pushes outward in a
  // clockwise wave from 12 o'clock while the central disc holds still.
  if (name === "Sun") {
    const rays = Array.from(svg.querySelectorAll<SVGPathElement>("path"))
    if (rays.length < 8) return null
    const d = 1.7
    const diag = Number((d * Math.SQRT1_2).toFixed(2))
    // Clockwise from 12 o'clock in `legacy-glyphs.json` Sun path order.
    const wave: Array<[number, number, number]> = [
      [0, 0, -d],
      [7, diag, -diag],
      [5, d, 0],
      [3, diag, diag],
      [1, 0, d],
      [6, -diag, diag],
      [4, -d, 0],
      [2, -diag, -diag],
    ]
    wave.forEach(([rayIndex, dx, dy], step) => {
      track(
        rays[rayIndex],
        [
          { transform: "translate(0px, 0px)", offset: 0 },
          { transform: `translate(${dx}px, ${dy}px)`, offset: 0.38 },
          { transform: "translate(0px, 0px)", offset: 1 },
        ],
        { duration: 320, delay: step * 50, easing: EASE_OUT }
      )
    })
    return { holds: false, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 7b. Theme in light mode (Moon): two night-sky stars light up inside the
  // crescent's open sky and hold while hovered.
  if (name === "Moon") {
    const path = svg.querySelector<SVGPathElement>("path")
    if (!path) return null
    origin(path, "12px 12px")
    track(path, [{ transform: "rotate(0deg)" }, { transform: "rotate(-6deg)" }], {
      duration: 300,
      easing: EASE_OUT,
      fill: "both",
    })
    const star = svgNode("path", {
      d: "M16.8 3.2 V7.2 M14.8 5.2 H18.8",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.7,
      "stroke-linecap": "round",
    })
    const dot = svgNode("circle", {
      cx: 20.6,
      cy: 8.2,
      r: 0.95,
      fill: "currentColor",
      stroke: "none",
    })
    svg.append(star, dot)
    track(
      star,
      [
        { opacity: 0, transform: "translate(0px, 1.4px)" },
        { opacity: 1, transform: "translate(0px, 0px)" },
      ],
      { duration: 240, delay: 40, easing: EASE_OUT, fill: "both" }
    )
    track(
      dot,
      [
        { opacity: 0, transform: "translate(0px, 1.2px)" },
        { opacity: 1, transform: "translate(0px, 0px)" },
      ],
      { duration: 220, delay: 160, easing: EASE_OUT, fill: "both" }
    )
    return { holds: true, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 8 & 9. PanelLeft / PanelRight: outer frame holds; inner panel opens (when off) or retracts (when on).
  if (name === "PanelLeft" || name === "PanelRight") {
    const side = name === "PanelLeft" ? 1 : -1
    if (!filled) {
      const divider = svg.querySelector<SVGRectElement>("rect")
      if (!divider) return null
      track(divider, [{ transform: "translate(0px, 0px)" }, { transform: `translate(${side * 2.4}px, 0px)` }], {
        duration: 300,
        easing: EASE_OUT,
        fill: "both",
      })
      return { holds: true, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
    }
    const paths = Array.from(svg.querySelectorAll<SVGPathElement>("path"))
    const column = paths[1]
    if (!column) return null
    const id = `de-fx-panel-${++fxCounter}`
    const defs = svgNode("defs", {})
    const clip = svgNode("clipPath", { id, clipPathUnits: "userSpaceOnUse" })
    clip.append(svgNode("rect", { x: 5.25, y: 5.25, width: 13.5, height: 13.5, rx: 1.5 }))
    defs.append(clip)
    const group = svgNode("g", { "clip-path": `url(#${id})` })
    const clone = svgNode("path", {
      d: column.getAttribute("d") ?? "",
      fill: "currentColor",
      stroke: "none",
    })
    group.append(clone)
    hideBase([column])
    svg.prepend(defs)
    svg.append(group)
    track(clone, [{ transform: "translate(0px, 0px)" }, { transform: `translate(${-side * 2.2}px, 0px)` }], {
      duration: 300,
      easing: EASE_OUT,
      fill: "both",
    })
    return { holds: true, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  // 10. Hide editor (ToolClose): two crisp crossing strokes (\ then /), never turning into +.
  if (name === "ToolClose") {
    const arms = Array.from(svg.querySelectorAll<SVGPathElement>("path"))
    if (arms.length < 2) return null
    hideBase(arms)
    const strokes = ["M5.6 5.6 L18.4 18.4", "M18.4 5.6 L5.6 18.4"]
    strokes.forEach((d, index) => {
      const bar = svgNode("path", {
        d,
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 2.25,
        "stroke-linecap": "round",
        "stroke-dasharray": 19,
      })
      svg.append(bar)
      track(
        bar,
        [
          { strokeDashoffset: 0, offset: 0 },
          { strokeDashoffset: 19, offset: 0.24 },
          { strokeDashoffset: 19, offset: 0.34 },
          { strokeDashoffset: 0, offset: 1 },
        ],
        { duration: 340, delay: index * 220, easing: EASE_OUT, fill: "both" }
      )
    })
    return { holds: false, anims, actorAnims, cleanup: makeCleanup(), leaving: false, token: 0 }
  }

  return null
}

function attachHoverStory(button: HTMLButtonElement, toolbar: HTMLElement): () => void {
  let state: StoryState = { kind: "idle" }
  let seq = 0

  const stop = (): void => {
    if (state.kind === "waiting") {
      clearTimeout(state.timer)
      state = { kind: "idle" }
      return
    }
    if (state.kind === "idle") return
    const run = state.run
    state = { kind: "idle" }
    run.cleanup()
  }

  hoverResetters.set(button, stop)

  const watchFinish = (run: HoverRun, token: number): void => {
    void Promise.all(run.anims.map((anim) => anim.finished.catch(() => undefined))).then(() => {
      if (state.kind === "idle" || state.kind === "waiting") return
      if (state.run !== run || state.token !== token) return
      if (state.kind === "playing" || state.kind === "reversing") {
        state = { kind: "idle" }
        run.cleanup()
      }
    })
  }

  const onEnter = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return
    if (button.disabled || toolbar.classList.contains("de-toolbar--dragging") || prefersReducedMotion()) return
    // Re-entering a held story while it is still reversing resumes smoothly forward.
    if (state.kind === "reversing") {
      const token = ++seq
      const run = state.run
      run.leaving = false
      run.token = token
      state = { kind: "holding", run, token }
      for (const anim of run.anims) {
        anim.playbackRate = 1
        anim.play()
      }
      return
    }
    if (state.kind === "playing" || state.kind === "holding") return
    if (state.kind === "waiting") clearTimeout(state.timer)
    const timer = after(HOVER_INTENT_MS, () => {
      if (state.kind !== "waiting" || state.timer !== timer) return
      state = { kind: "idle" }
      const svg = shownSvg(button)
      if (!svg) return
      const run = runStory(svg)
      if (!run) return
      const token = ++seq
      run.token = token
      if (run.holds) {
        state = { kind: "holding", run, token }
      } else {
        state = { kind: "playing", run, token }
        watchFinish(run, token)
      }
    })
    state = { kind: "waiting", timer }
  }

  const leave = (): void => {
    if (state.kind === "waiting") {
      clearTimeout(state.timer)
      state = { kind: "idle" }
      return
    }
    if (state.kind !== "holding") return
    const run = state.run
    const token = ++seq
    run.leaving = true
    run.token = token
    state = { kind: "reversing", run, token }
    for (const anim of run.anims) {
      if (anim.playState === "idle") continue
      const end = Number(anim.effect?.getComputedTiming().endTime ?? 0)
      const now = typeof anim.currentTime === "number" ? anim.currentTime : end
      anim.currentTime = Math.max(0, Math.min(end, now))
      anim.playbackRate = LEAVE_RATE
      anim.play()
    }
    watchFinish(run, token)
  }

  button.addEventListener("pointerenter", onEnter)
  button.addEventListener("pointerleave", leave)
  button.addEventListener("pointercancel", leave)
  button.addEventListener("pointerdown", stop)

  return () => {
    stop()
    hoverResetters.delete(button)
    button.removeEventListener("pointerenter", onEnter)
    button.removeEventListener("pointerleave", leave)
    button.removeEventListener("pointercancel", leave)
    button.removeEventListener("pointerdown", stop)
  }
}
