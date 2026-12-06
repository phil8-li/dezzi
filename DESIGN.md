---
version: alpha
name: Design Layer editor chrome
description: "The editor overlay that floats over someone else's running app: two docked 240px/260px panels and a floating toolbar, dense like Figma (12px UI text, 24px rows), cool neutrals with one indigo accent for strokes, focus and selection. Dark is the default theme; light swaps only colors. Every value below is copied from src/core/tokens.ts, which stays the source of truth."
colors:
  # Dark theme (the default). Source: src/core/tokens.ts PALETTE.color, dark column.
  primary: "#798cff"
  primary-fill: "#4a5df9"
  primary-fill-hover: "color-mix(in srgb, #0c1014 14%, #4a5df9)"
  primary-text: "#90a3ff"
  on-primary: "#ffffff"
  primary-soft: "color-mix(in srgb, #4a5df9 28%, #171717)"
  primary-soft-muted: "color-mix(in srgb, #4a5df9 16%, #171717)"
  primary-halo: "color-mix(in srgb, #798cff 30%, transparent)"
  selection: "color-mix(in srgb, #798cff 18%, transparent)"
  surface: "#171717"
  surface-raised: "color-mix(in srgb, #ffffff 12%, #171717)"
  surface-raised-hover: "color-mix(in srgb, #ffffff 16%, #171717)"
  surface-sunken: "color-mix(in srgb, #ffffff 6%, #171717)"
  surface-hover-quiet: "color-mix(in srgb, #ffffff 10%, #171717)"
  segment-selected: "#363c44"
  tab-selected: "#25292e"
  ink: "#fafafa"
  ink-muted: "rgba(255,255,255,0.75)"
  ink-dim: "rgba(255,255,255,0.70)"
  ink-disabled: "rgba(255,255,255,0.62)"
  border: "color-mix(in srgb, #ffffff 10%, transparent)"
  border-strong: "color-mix(in srgb, #ffffff 15%, transparent)"
  border-interactive: "color-mix(in srgb, #ffffff 35%, transparent)"
  hairline: "color-mix(in srgb, #ffffff 8%, transparent)"
  success: "#72b875"
  danger: "#ff6467"
  danger-wash: "color-mix(in srgb, #ff6467 14%, transparent)"
  danger-text: "#ff8a8c"
  lint-warning: "#e1af4a"
  component: "#c09aeb"
  guide: "#f14445"
  focus-core: "#0c1014"
  focus-halo: "#ffffff"
  scrim: "rgba(12,16,20,0.7)"
  # Light theme. Source: the same PALETTE rows, light column.
  light-primary: "#3849da"
  light-primary-hover: "color-mix(in srgb, #0c1014 14%, #3849da)"
  light-primary-soft: "#ebf1ff"
  light-surface: "#ffffff"
  light-secondary: "#f0f2f5"
  light-secondary-hover: "#dce0e5"
  light-muted: "#f8f9f9"
  light-border: "#e9edf0"
  light-ink: "#0c1014"
  light-ink-dim: "#5f6670"
  light-success: "#0e6c34"
  light-danger: "#c8000a"
  light-lint-warning: "#8d5f00"
  light-component: "#6e4c96"
  light-guide: "#d73337"
typography:
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro", ui-sans-serif, system-ui, sans-serif'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.333
  value:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro", ui-sans-serif, system-ui, sans-serif'
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.333
  section:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro", ui-sans-serif, system-ui, sans-serif'
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.333
  title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro", ui-sans-serif, system-ui, sans-serif'
    fontSize: 12px
    fontWeight: 650
    lineHeight: 1.333
    letterSpacing: -0.01em
  body-relaxed:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro", ui-sans-serif, system-ui, sans-serif'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.625
  eyebrow:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro", ui-sans-serif, system-ui, sans-serif'
    fontSize: 10px
    fontWeight: 600
    letterSpacing: 0.08em
  micro:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro", ui-sans-serif, system-ui, sans-serif'
    fontSize: 10px
  code:
    fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace'
    fontSize: 12px
    lineHeight: 1.55
rounded:
  xs: 4px
  sm: 8px
  md: 10px
  lg: 12px
  2xl: 14px
  3xl: 16px
  5xl: 18px
  6xl: 22px
  7xl: 26px
spacing:
  3xs: 2px
  2xs: 4px
  xs: 6px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  2xl: 24px
  3xl: 28px
  4xl: 32px
  5xl: 40px
components:
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    width: 240px
  panel-light:
    backgroundColor: "{colors.light-surface}"
    textColor: "{colors.light-ink}"
  inspector:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    width: 260px
  panel-header:
    height: 44px
  tab-bar:
    height: 40px
  tab-selected:
    backgroundColor: "{colors.tab-selected}"
    textColor: "{colors.ink}"
  tab-selected-light:
    backgroundColor: "{colors.light-secondary}"
    textColor: "{colors.light-ink}"
  section-header:
    height: 32px
  section-eyebrow:
    textColor: "{colors.ink-dim}"
    typography: "{typography.eyebrow}"
  row:
    height: 24px
    typography: "{typography.body}"
  row-hover:
    backgroundColor: "{colors.surface-hover-quiet}"
    textColor: "{colors.ink}"
  row-hover-light:
    backgroundColor: "{colors.light-muted}"
    textColor: "{colors.light-ink}"
  row-selected:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.ink}"
  row-selected-muted:
    backgroundColor: "{colors.primary-soft-muted}"
    textColor: "{colors.ink}"
  row-selected-light:
    backgroundColor: "{colors.light-primary-soft}"
    textColor: "{colors.light-ink}"
  control-disabled:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-disabled}"
  field:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.ink}"
    height: 24px
  field-hover:
    backgroundColor: "{colors.surface-hover-quiet}"
  field-light:
    backgroundColor: "{colors.light-secondary}"
    textColor: "{colors.light-ink}"
  field-light-hover:
    backgroundColor: "{colors.light-border}"
  field-placeholder-light:
    backgroundColor: "{colors.light-border}"
    textColor: "{colors.light-ink-dim}"
  segmented-track:
    backgroundColor: "{colors.surface-sunken}"
    rounded: "{rounded.lg}"
  segmented-selected:
    backgroundColor: "{colors.segment-selected}"
    textColor: "{colors.ink}"
  segmented-selected-light:
    backgroundColor: "{colors.light-secondary-hover}"
    textColor: "{colors.light-ink}"
  button-primary:
    backgroundColor: "{colors.primary-fill}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.2xl}"
  button-primary-hover:
    backgroundColor: "{colors.primary-fill-hover}"
    textColor: "{colors.on-primary}"
  button-primary-light:
    backgroundColor: "{colors.light-primary}"
    textColor: "{colors.on-primary}"
  button-primary-light-hover:
    backgroundColor: "{colors.light-primary-hover}"
    textColor: "{colors.on-primary}"
  button-danger-ghost-hover:
    backgroundColor: "{colors.danger-wash}"
  tool-button:
    size: 28px
  toolbar:
    height: 36px
  mini-button:
    size: 18px
  popover:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.3xl}"
  popover-item-hover:
    backgroundColor: "{colors.surface-raised-hover}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
  modal:
    rounded: "{rounded.5xl}"
  tooltip:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    typography: "{typography.body}"
  code-block:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    padding: 8px
  link-accent:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary-text}"
  status-success:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.success}"
  status-success-light:
    backgroundColor: "{colors.light-surface}"
    textColor: "{colors.light-success}"
  status-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.danger}"
  status-danger-light:
    backgroundColor: "{colors.light-surface}"
    textColor: "{colors.light-danger}"
  status-danger-on-card:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.danger-text}"
  status-lint-warning:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.lint-warning}"
  status-lint-warning-light:
    backgroundColor: "{colors.light-surface}"
    textColor: "{colors.light-lint-warning}"
  component-name:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.component}"
  component-name-light:
    backgroundColor: "{colors.light-surface}"
    textColor: "{colors.light-component}"
  canvas-guide:
    textColor: "{colors.guide}"
  canvas-guide-light:
    textColor: "{colors.light-guide}"
  icon-marker:
    size: 12px
  icon-inline:
    size: 14px
  icon-action:
    size: 16px
  icon-chrome:
    size: 18px
  icon-header:
    size: 20px
  icon-feature:
    size: 24px
---

# Design Layer editor

Rules for the editor chrome (`src/`), its keyboard behavior and its icons. The
landing page has its own `DESIGN.md` in phil8-li/design-layer-landing-page; it
reuses this file's indigo (`primary`, `primary-fill`, `primary-text`) and
nothing else.

`src/core/tokens.ts` is the source of truth. The frontmatter copies it; if the
two disagree, the code wins and this file is stale. A newer rule replaces the
older line in place, so the file never holds two answers for one property.

## Overview

The editor floats in front of someone else's product. Every panel is a
card-family surface beside the app, never a page of its own. The density is a
Figma-style editor's: 12px UI text, 24px rows, two resizable columns (240px
layers, 260px inspector). Values are adopted from the design foundations kit
(cool neutrals, near-white ladder, chrome washes, indigo focus and selection,
radius ladder, elevation and motion vocabulary) at that density.

Two themes, switched by `data-de-theme`. Only colors change between them;
icon, size, type, radius, space, duration and ease are theme-invariant. Dark is
the default and the fallback for every `var(--de-color-*)` reference.

## Colors

Source: `src/core/tokens.ts:41-98` (theme literals) and `:111-302` (the
`PALETTE.color` role table). Tokens without a prefix are the dark theme; the
`light-` tokens are the light column of the same role.

- **Indigo (`primary` #798cff, light `light-primary` #3849da):** strokes,
  handles, focus rings, the active tool. The default accent (see Accent color).
- **Indigo fill (`primary-fill` #4a5df9):** a filled accent surface. Always
  paired with `on-primary` white (4.97:1 dark, 6.7:1 light); `accentFill` and
  `accentFillText` in `tokens.ts` emit both properties so the pair cannot split.
- **Indigo word (`primary-text` #90a3ff):** the accent as text on a panel.
- **Selected container (`primary-soft`, light `light-primary-soft` #ebf1ff):**
  a selected row or chosen icon plate. Selection is a hue, never another grey.
- **Ground (`surface` #171717, light #ffffff):** every panel. Raised, sunken and
  hover steps are paper washes over it (`color-mix` with white at 6-16%).
- **Ink ladder:** `ink` #fafafa, `ink-muted` 75%, `ink-dim` 70%,
  `ink-disabled` 62%. Disabled ink still clears 4.5:1 on the worst ground.
- **Lines:** `border` (dividers), `border-strong` (panel edge), `border-interactive`
  (a control's boundary, 3:1 per WCAG 1.4.11), `hairline` (card outline).
- **Status:** `success`, `danger`, `danger-text` (danger as words on a raised
  card, where dark `danger` is under 4.5:1; light uses `light-danger`),
  `lint-warning` (a design-system violation,
  deliberately not `danger`), `component` (component names), `guide` (canvas
  guides, ruler guides and measurements).
- **Canvas focus ring:** `focus-core` inside `focus-halo`, fixed in both themes
  because the ring sits over product pixels.

### Accent color

A person picks the accent on the start screen: indigo (the default), red,
orange, yellow, green, teal, violet or pink (`ACCENT_COLORS` in
`src/core/accent-colors.ts`). Keep these rules:

- **What follows it:** only the accent roles (`ACCENT_ROLES` in `tokens.ts`):
  `bg-active`, `accent`, the accent fills and their hovers, `accent-text`,
  `accent-halo`, `accent-soft`, `selection-surface`, `row-selected`,
  `row-selected-muted` and `on-accent`. Status, guide, component and neutral
  roles never change with it, so a red accent still has red guides beside it.
- **Floors, in both themes:** the ring at least 3:1 on the ground (aim for
  indigo's 6:1 in dark); the accent text at least 4.5:1 on the ground, a
  raised card, `bg-raised-hover` (the toast's Undo) and `accent-soft`; the
  fill and its ink at least 4.5:1, also on the hover fill; body text at least 4.5:1 on `accent-soft` and `row-selected`;
  the light tint carries the accent text at 4.5:1. `tools/accent-sets.mjs`
  derives each set in OKLCH (hue kept) and `test/accent-cases.mjs` holds the
  table in `tokens.ts` to it.
- **Ink on a light accent:** the fill carries white when the accent reaches
  4.5:1 under white after its OKLCH lightness drops by at most 0.10.
  Otherwise the fill stays the accent and takes the dark ink `#0c1014`, so a
  yellow button is yellow with dark text, never brown with white. `on-accent`
  is per accent: never assume white on an accent fill, and never use
  `on-accent` on a fill that is not the accent (the finished pin uses
  `focus-halo`). On white paper (a note pin's disc) use `accentOnPaper`.
- **Where it lives:** `localStorage["designlayer.appearance"]` =
  `{"accent":"<id>"}`, in the machine copy, so every editor origin shares it;
  the desk sends `designlayer-desk:accent` to its frames
  (`src/core/accent.ts`).
- **The default adds nothing:** indigo writes no `data-de-accent`, so its
  palette, and the frontmatter above, stay exactly as they are. Another
  accent sets `data-de-accent="<id>"` on `<html>` and `.de-root`, and
  `accentCss()` replaces the roles.

## Typography

Source: `src/core/tokens.ts:534-538` (`font`) and `:549-584` (`type`).

The UI face is the system stack (SF Pro on a Mac); code is the system mono.
The workhorse is 12px with 16px leading (`lineHeight: 1.333`); the floor is
10px for marks only (counts, type tags, eyebrows), never prose. There is no
11px step. To make text stand out, change its color or weight, not its size by
a pixel. Weights: 400 body, 500 values, 600 section headers, 650 titles.
Sentences cap at a `62ch` measure. A single line centered in its own box uses
`lineHeight: 1` (`leadingFlush`).

## Layout

Source: `src/core/tokens.ts:593-613` (`space`) and `:633-700` (`size`).

Layout moves in whole 4px steps; the 2px step (`3xs`) is for micro gaps only.
There is no 10px, 14px or 18px step. The left panel starts at 240px, the
inspector at 260px; both drag between a minimum (180px, 200px) and a share of
the window (0.34, 0.38), and the canvas keeps at least 320px. A double-click on
the seam resets the default width. Panels are inset 12px; the seam's grab strip
is 8px; handles, guides and the marquee share one 1px hairline.

## Elevation & Depth

Source: `src/core/tokens.ts:507-533` (`shadow` geometry) and `:321-328`
(`PALETTE.shadow` tints, dark / light).

Docked panels have no shadow: a hairline is their whole boundary. Only surfaces
that float get a cast. Geometry is fixed; only the tint follows the theme.

| Tier | Recipe | Use |
| --- | --- | --- |
| popover | `0 14px 44px cast, 0 0 0 1px ring, inset 0 1px 0 rim` | menus, popovers, floating cards |
| float | `0 18px 56px castSoft, 0 0 0 1px ring, inset 0 1px 0 rim` | toolbar pill, launcher, drag ghost |
| tooltip | `0 10px 30px castTooltip` | the inverse tooltip chip |
| marker | `0 2px 6px rgba(0, 0, 0, 0.2), inset 0 0 0 1px rgba(0, 0, 0, 0.04)` | note pins over the app (not themed) |

Tints: `cast` rgba(0,0,0,0.36) / rgba(0,0,0,0.12); `castSoft` 0.42 / 0.13;
`castTooltip` 0.36 / 0.16; `ring` = `hairline`; `rim` paper 10% in dark, none
in light. A modal sits on `scrim`, a static 70% veil, never blurred.

## Shapes

Source: `src/core/tokens.ts:471-492` (`radius`, `cornerShape`).

| Token | Value | Use |
| --- | --- | --- |
| xs | 4px | swatches, tiny chips, arrow tips |
| sm | 8px | small controls, glyph plates, mini buttons |
| md | 10px | menu items (concentric in a 16px menu with 6px padding) |
| lg | 12px | the default: segmented tracks, row highlights, tooltips |
| 2xl | 14px | action buttons; every text button is one family |
| 3xl | 16px | cards, menus, popovers, floating panels |
| 5xl | 18px | modals, dialogs, overlay windows |
| 6xl, 7xl | 22px, 26px | large cards, the composer |

Every corner is a squircle (`corner-shape: superellipse(2)`). A circle or pill
is written `50%` / `999px` at the call site and opts out with
`corner-shape: round`. Nested corners are concentric: inner = outer − inset,
where the inset counts the border; `nest()` in `tokens.ts` throws when the inner
corner is not a rung (`test/concentric-cases.mjs` checks the emitted CSS).

## Components

Source: `src/core/tokens.ts:633-700` (`size`), `:619-632` (`icon`), and the
role comments in `PALETTE.color`. The frontmatter lists each component in dark,
with a `-light` variant where the light theme changes its colors.

- **Panels and rows:** 24px rows and fields, 32px section headers, 40px tab
  strips, a 44px app-chooser header. A hovered row takes `surface-hover-quiet`;
  a selected row takes `primary-soft`, half strength when focus is elsewhere.
- **Fields:** filled, no resting border (`surface-sunken`), one rung darker on
  hover.
- **Segmented control:** the selected segment is a darker fill with no shadow
  and no hairline, because it is not nearer the light than its track.
- **Toolbar:** 36px tall, 28px pointer-first tool targets. Mini buttons
  (trailing row actions) are 18px.
- **Tooltip:** inverse (`ink` fill, `surface` text), 12px text, 6px × 12px
  padding on a `lg` corner, 6px off its control. Opens instantly; exits in
  150ms.
- **Icons:** six sizes only, from `tokens.icon`: marker 12, inline 14, action
  16 (the default), chrome 18, header 20, feature 24. `IconSize` in
  `src/core/icons.ts` makes any other size a type error. Stroke per rung comes
  from `STROKE_FOR_SIZE` (`src/core/icons.ts:78-85`): 12 → 0.5, 14 → 0.3,
  16 → 0.15, 18/20/24 → 0, added to the 24-viewBox base line.
- **Motion** (`src/core/tokens.ts:702-727`): durations hover 150ms, exit 150ms,
  reveal 250ms, resize 320ms; easings `ease` cubic-bezier(0.32, 0.72, 0, 1),
  `easeReveal` cubic-bezier(0.22, 1, 0.36, 1), `easeExit`
  cubic-bezier(0.4, 0, 1, 1), and `easeSpring` cubic-bezier(0.34, 1.2, 0.64, 1)
  for a direct-manipulation payoff only. Menus and tooltips open instantly.
  A number field that refuses typed text (Enter or blur on text it cannot
  read) shakes once, 6px, −6px, 4px (`space.xs`, `space.2xs`) over `reveal` on
  `easeReveal`, transform only, while the old value returns; Escape, a valid
  commit and reduced motion get no shake (Scootch phase, 2026-12-04; this
  build's own choice, not reviewed by Phil; checked by
  `test/position-cases.mjs`).

## Do's and Don'ts

Each rule: the property, its value or constraint, where it applies, who set it,
and the check that enforces it when one exists.

### Icons

- Icon source: every new editor glyph comes from Phosphor (https://phosphoricons.com, regular weight; fill weight only for a toggle's on state), mapped by name in `tools/build-icons.mjs` and never hand-drawn or taken from another set. Phosphor has no picture for a subject → draw it in Phosphor's construction (16-unit line, round caps, 256 grid) as an `add` recipe. Scope: editor chrome (`src/`). Source: Phil, 2026-10-05.
- Icon style and optical size: keep the chrome's treatment, not Phosphor's defaults — one 24 viewBox (never re-windowed), sizes only from the `tokens.icon` ramp (12, 14, 16, 18, 20, 24), the rung stroke table in `STROKE_FOR_SIZE` (1px minimum line at 12px), pressed/selected half a unit heavier, and a `scale` on any glyph whose ink extent strays more than about 10% from its peers or the glyph it replaces (check with `node tools/icon-sticker-sheet.mjs`). Scope: editor chrome. Source: Phil, 2026-10-05.
- Kept drawings: the bottom toolbar marks except the pointer (MessageSquare, Ruler, Grid2x2, ToolUndo, ToolRedo, Sun, Moon, ToolClose, PanelLeft, PanelRight), ExternalLink, the six object-align marks and Trash keep their native 16-lattice or 2-unit stroke artwork (`tools/icons/legacy-glyphs.json`). Do not swap them or add to that list without asking. Every toolbar icon matches its neighbors' ~18×18 optical square (`sqrt(width * height)` within ~10% of `MessageSquare`, `Grid2x2`, and `PanelLeft`): `Ruler` is a native 16-lattice 18×18 top+left L-shaped canvas ruler with inner-edge ticks and an unbroken outer perimeter (Phil, 2026-12-05: Phosphor's diagonal ruler felt out of style, and an 18×12 horizontal bar was optically smaller than the chat bubble). Scope: editor chrome. Source: Phil, 2026-10-05; Ruler updated 2026-12-05. Checked by `test/icon-cases.mjs` and `test/toolbar-cases.mjs`.
- Inspect glyph: the pointer (`Cursor`) is the avatar's `point` glyph (Avatar, below), in both weights and everywhere `icon("Cursor")` is drawn. `tools/build-avatar.mjs` bakes it into `tools/icons/legacy-glyphs.json` from `avatarGlyph("point", 24, 18, true)` for the outline (the silhouette stroked at the kept 2 units, two smaller filled eyes set lower, where the body is widest) and `avatarGlyph("point", 24, 20)` for the filled weight (the eyes cut out, no stroke, so the stroke a pressed button adds never closes them). At 16px on a screen with one device pixel per pixel, the two eyes stay a full pixel (1.5 units) apart, and an outline eye a full pixel from the stroke's inner edge; touching it, the eye merges into the outline. Never hand-edit the entry. Scope: editor chrome. Source: Phil, 2026-12-05 ("Replace the cursor icon on the toolbar as well"). Checked by `test/icon-cases.mjs` and `node tools/build-avatar.mjs --check`.
- Toolbar icon hover stories: every bottom toolbar icon plays its own meaning-led SVG hover story after a 50ms hover-intent delay on mouse/pen hover (`attachHoverStory` in `src/shell/toolbar.ts`) — Inspect is the avatar noticing the pointer: one blink with the module's shut frame (eyes shut about 120ms), then a lean of 0.6 grid units toward its tip that returns (the body waits 100ms and is farthest at about 210ms, after the eyes open; 420ms in all), played once, never held, with no rays; Notes shows three message dots (held, knocked out on the filled bubble); Rulers pulls two intersecting guide lines from its top and left ticks into the canvas corner (held); Canvas view opens its joined 2×2 grid into four separated page frames on a board (held, outline and filled); Undo and Redo swing as mirrored hooks with leading arrowheads (skipped when disabled); Sun shines its eight rays outward in a clockwise wave; Moon settles gently while two night-sky stars light up in its hollow (held, never a pendulum rock); Left/Right panels slide open when closed or retract inside their frame when open (held); Hide crosses its two diagonal strokes one after the other (never rotating into `+`). Never scale stroked shapes, never trigger on touch, keyboard focus, toolbar drag, or `prefers-reduced-motion: reduce`, and leave zero leftover DOM nodes after rest. Scope: bottom toolbar (`src/shell/toolbar.ts`, `src/core/css/toolbar.ts`). Source: Phil, 2026-12-05 (following `icon-animation` skill). Checked by `test/toolbar-cases.mjs`.

### Avatar

The avatar is DesignLayer's pointer as one small furry creature in the accent color: a fur body, two eyes, fur lids, and nothing else (no mouth, limbs, brows, accessory or text). It has two forms, one per job. `point` (tip up-left, leaning −32°, eye line leaning with it, hot spot at the tip) selects and moves, and it is the logo. `talk` (a bubble with a short tail down-left, eye line level, hot spot at the tail's end) takes a note and never stands for the brand. `src/core/avatar.ts` draws every form, size, emotion, cursor frame and glyph; nothing else draws it. Reference pages: `node tools/avatar-gallery.mjs` (`.demos/avatar/index.html`, design system; `brand.html`, brand guide). Source: Phil, 2026-12-05.

- Levels of detail: pick by rendered size, never scale a drawing outside its range. `avatarSvg({ size })` grows the coat for the size; `avatarLevel(size)` names it. hero 256px and up (full strands: app icon); standard 40–255px (fewer, wider strands and a dark ring around each eye: the launch at 160px, start screen, empty and waiting states, the reference pages); small 20–39px (few bold strands, eyes larger in proportion: composer, launcher, setting preview); glyph 12–19px (`avatarGlyph`: one silhouette in `currentColor` on the 24 viewBox, knockout eyes, outline weight for off and filled for on); cursor (`avatarCursor`: a 32px image with a white band and a dark hairline, the only drawing with an edge). Below 20px use the glyph, with one exception: the tab icon (`runtime/favicon.svg`, shown at 16px) is the bare avatar from `avatarSvg({ size: 16, tones })` with a 10-unit margin and no edge, because a favicon has no `currentColor` and the glyph's knockout eyes would show the tab strip through them; `tools/build-avatar.mjs` writes it.
- Eye rig: both eyes share one rig, and an emotion only sets its values; no emotion has artwork of its own. Look x and y −1..1 (`--av-lx`, `--av-ly`), top lid 0..1 (`--av-lt`), bottom lid 0..1 (`--av-lb`), lid tilt in degrees (`--av-tilt`; positive lowers the inner corners for focus, negative the outer for worry), eye scale 0.8–1.2 (`--av-es`), pupil scale 0.5–1.2 (`--av-ps`). A closed eye (`press`, `happy`, `sleep`) is the lid's fur and one short ink stroke, nothing else: a flat line for press, an arc up for happy, an arc down for sleep. The stroke is drawn about 1.6px wide at every size (never finer than the icon's 12 units), so a small avatar's closed eyes still show on a screen with one device pixel per pixel, the 32px cursor's pressed frame included. Under a closed lid the white, the pupil, the lid's k800 edge and the socket ring go: at small sizes they read as an outline around the stroke and a dark dash under it. A still drawing leaves them out; a live one hides them only once the lid has landed (110ms) and shows them again at once when the eye opens, so no frame shows an empty eye, and its stroke fades in over the lid's 110ms. Each stroke shape is a path of its own: never a transform that flattens one (it thins the stroke) and never CSS `d:` (Safari has none). A blink moves the lid only. A live avatar changes emotion through `data-emotion` on its root (`mountAvatar`, or `deAvatar` from `avatarClientJs()` on a server-rendered page).
- Emotions (values from `POSES`, `avatarCss` and `AVATAR_ONE_SHOT`; one at a time; a one-shot returns to the emotion before it; a change mid-move retargets from what is on screen and never locks input):

| Emotion | Means | Eyes | Body | Duration | Loops |
| --- | --- | --- | --- | --- | --- |
| `idle` | ready | open, pupils toward the tip or the tail | rest; the blink only with `data-blink` | blink every 5.6s; the first about 6.5s after it appears (the loop waits 1.2s, and each cycle ends on the blink) | the blink only |
| `look` | attention | open, pupils toward a target (`avatarLook`) | rest | 150ms, `easeReveal` | no |
| `press` | acting | closed (top lid), one flat ink stroke | squash to 105% × 92% | down 80ms, back 250ms `easeSpring`; holds 180ms | no |
| `think` | working, waiting | open, pupils up and away from the tip or the tail and smaller (look 0.9, −0.8; pupil 0.85), circling there; the still frame (reduced motion) is that look, told from `idle` at 28px | rest | one turn per 1.4s | while set |
| `happy` | it worked | closed, one ink arc up | one hop with a small stretch | 600ms; holds 900ms | no |
| `oops` | failed, surprise | wide (eye 1.13, pupil 0.6, lid 0.16, tilt −11°) | puff, then a two-step shake | 500ms; holds 1600ms or while the failure shows | no |
| `sleep` | hidden, nothing to do | closed, one ink arc down | slow breath | 4s | while set; twice on the launcher, then still |
| `greet` | launch | two blinks (by 780ms), then looks at the person | arrives from 60% and fades in (520ms) | 1.6s at most | no |

- Motion: the avatar reacts; it does not perform. Every move has a cause the person can name (a press, a save, a send, a wait, a failure, a launch). The eyes change in the first 100ms and the body follows with at most one move. A reaction takes 250ms or less, a one-shot move 600ms or less, the launch 1.6s or less; a loop runs only while a real wait lasts. Durations and easings come from the motion tokens (Components, Motion); write the reason next to any other value. Never on a keyboard action or a high-frequency action (typing, arrow nudges, scrubs, hover over rows); never moves or covers data; never delays a save, a send or a tool switch (the action finishes, the avatar follows). The launch greeting is the one moment it is shown first: 900ms at most, in the app's first window, ended by any input (Mac app tab strip, Launch). Reduced motion (CSS and script) keeps the pose and drops the move: the new emotion's still frame swaps in at once, with no travel, squash, hop, puff, shake, breathe, loop or blink; the launch shows the still avatar, with no greeting, hold or fade. Transform and opacity only, and no node or timer left after a state ends. The idle blink (`data-blink`) only on the launch, the start screen's hero, the start screen's Appearance row while it is open, the reference pages, and an empty or waiting state on screen; never in the toolbar, the cursor, the desk tab strip or a row.
- Where it lives: only these moments. Propose a new one to the design lead before you build it.

| Moment | Form, size | Emotion flow |
| --- | --- | --- |
| App icon, tab icon, plugin logo | `point`: hero on the dark tile; the bare avatar for the tab icon | still |
| Launch (desk boot sheet) | `point` 160px | `greet` in the first window of a fresh launch, the sheet kept 900ms for it; then `think` while Starting or Restarting; `oops` when the sheet shows a sentence |
| Offline page (desk) | `point` 96px | `oops`, held |
| Waiting for an app (start screen) | `point` 40px | `think`; `oops` on lost contact or a stall |
| Accent color setting (start screen) | `point` 28px | `idle` with blink; `happy` on a pointer pick, none on an arrow pick |
| Toolbar: Inspect | `point` glyph, both weights | hover: one blink and a lean toward the tip |
| Cursor: Inspect | `point` cursor | the press frame while a pointer is down |
| Cursor: Notes | `talk` cursor | the press frame while a pointer is down, drawing included |
| Writing a note (composer) | `talk` 36px on the card's corner away from its target, half outside, inside the canvas, off the toolbar, its pins and a target it hangs clear of; else the other corner, a side (its middle, then its upper end), inside the corner, or none | `idle`; `look` at the field on focus; `happy` once on save, after the card goes |
| Editor hidden (launcher disc) | `point` 28px, in color | `sleep`; `idle` on hover or focus; `press` while pressed |
| No notes yet (empty Changes tab) | `talk` 40px | `idle` with blink |

- Where it must not: rows of data (run card, change rows, layers), toasts, the desk tab strip, status words, and the Notes toolbar button (it keeps its bubble glyph). It does not decorate a row, a heading or a status word.
- Color: every hue comes from `accentRamp(hex)` in `src/core/accent-colors.ts`, the ramp of the current accent color (Colors, Accent color). A live avatar reads the tone properties `--de-av-k50` … `--de-av-k900` and `--de-av-ink` from an ancestor, set by `avatarToneDeclarations(hex)`; a file with no stylesheet (app icon, cursor image) gets the same ramp as literals through `tones`. No drawing holds a literal hue; sclera and glints are white, pupils `ink`, lids fur. Never two accents at once.
- Budget: one generator draws every level in the browser from a field and a seed; no baked path data per level, and the hero coat never ships in the editor script (AGENTS.md, The budget, limit 6). Checked by `test/avatar-cases.mjs` and `test/avatar-gallery-cases.mjs`.

### Design tab

- Row grid and order: every property row is `propRow` (`src/panels/inspector/field.ts`): captions over two equal field columns and one 24px action column. Per-side toggles, aspect lock, Wrap and settings sit in that column, and a section header's last action centres over it. The Spacing box is the one row that spans the full width. Sections run in Figma's order: Position, Layout or Auto layout, Appearance, Typography, Fill, Stroke, Effects, Selection colors, then the web-only Responsive (folded on arrival) and Classes. Position shows only when one of its rows applies (Alignment in a flex or grid parent, the offsets of an absolutely positioned element, Rotation on a rotated or flipped element, an image or a vector); Selection colors only when the selection paints a color its own Fill and Stroke rows do not show (Phil, 2026-12-04: "if things are not really useful, we can simplify certain things"). An empty Fill, Stroke or Effects is a header-only `emptySection`, never a body that says "No fill". Scope: inspector Design tab. Source: Phil, 2026-10-17 (match Figma's Design panel). Checked by `test/position-cases.mjs`, `test/layout-section-cases.mjs`, `test/appearance-typography-cases.mjs`, `test/paint-sections-cases.mjs`, `test/design-simplify-cases.mjs`, and against a real host by `node tools/design-panel-e2e.mjs`.
- Accurate to the page: every Design tab control writes the CSS a web developer would write for the selected element, and shows only where that CSS means something. Where Figma and CSS differ, the control keeps Figma's name and place and writes the CSS: a child aligns itself with `align-self` (and `justify-self` in a grid), and only a flex line's main axis writes the parent's `justify-content`; an absolutely positioned element's Position row edits its own `left`, `right`, `top` and `bottom`, on the sides the page sets (read from the computed style map, so a stylesheet rule counts; else the nearer edge), and a canvas move, an arrow nudge and a west or north resize's shift of its origin write those same offsets (the start side grows by the move, the end side shrinks by it, a box set by both moves both) and leave its transform as it was, while every other element moves by `translate`; an absolutely positioned element that no ancestor holds (no positioned, transformed or filtered ancestor, and a static body) sits against the window, whose edges are the editor's, so where it sets neither side on an axis its row shows the start side less the editor's inset (the page's own number, the same with the rulers on or off, and a typed value is written as typed), and a move of it is a `translate`; an element in normal flow shows no X and Y, which no property holds (the rulers give page coordinates); text has no vertical alignment outside auto layout, where the alignment pad sets it; auto layout keeps the box's outer display type (`inline-flex` on an inline box); a typed font keeps its generic fallback. A control with no CSS of its own, or that writes the same CSS as another control in its section, leaves the panel, and the change that removes it names what still reaches it (Arrange: ⌥⌘] ⌘] ⌘[ ⌥⌘[ and the canvas menu). Never remove a control only because another tool lacks it. Scope: inspector Design tab. Source: Phil, 2026-12-04 ("I do want all the changes, all the editing attributes are accurate and reflect how the HTML, the web page is constructed"); the form is this build's own choice, not reviewed by Phil; also "if things are not really useful, we can simplify certain things". Checked by `test/position-cases.mjs`, `test/drag-write-cases.mjs`, `test/selection-cases.mjs`, `test/multi-align-cases.mjs`, `test/layout-section-cases.mjs`, `test/appearance-typography-cases.mjs`, `test/selection-colors-cases.mjs` and `test/design-simplify-cases.mjs`; pictures by `node tools/panel-harness.mjs --scene=simplify --states=simplifyText,simplifyStack,simplifyBadge --tab=Design`.
- Live values: the Design tab describes the selection as it is now, in every mode. A resize by the canvas handles, the app resizing its own panels while the editor hands it the clicks, a width transition still running after a release, and a window resize all reach W, H and an absolutely positioned element's offsets without a new selection. A page scroll changes nothing the tab shows, so it repaints nothing. The repaint waits while the person is working in the panel (typed text not yet committed, a scrub, a press, an open popup) and lands when they stop. Watch the selection in `src/panels/inspector/follow.ts`; never add a second repaint path. Scope: inspector Design tab. Source: Phil, 2026-10-21 ("the value is not reflected in the design layer's Design panel"). Checked by `test/design-follow-cases.mjs` and against a real host by `node tools/resize-e2e.mjs`.
- Resizing: a handle drag, a typed or scrubbed W or H, and Fixed width all write a length the layout honors, through `src/core/sizing.ts`. On a flex line's main axis that is Figma's Fixed child: `flex: none` when the item grows or carries a basis, `shrink-0` when the line would squeeze it, and Fill there is `flex-1`, not `100%`. An inline box becomes `inline-block`; a length stops at `min-*`/`max-*`; the field shows and takes the border box. The element's own transitions sit a canvas gesture out. A scrub rewinds its previews before it commits, so it is one undo step like any edit. Scope: canvas handles and the size row. Source: Phil, 2026-10-21 ("the resizing (width) is not working"). W and H read Fill where the layout stretches an unsized axis: a block in normal flow (width only; never an image, an SVG, a video, a canvas, an embed or a form control), a grid item its cell stretches, a flex line's grow or stretch; an absolute or fixed box reads Hug and is captioned Dimensions (Phil, 2026-12-04, as in Accurate to the page). A west or north handle on an absolutely positioned element moves its start offset by what the length grew; a box held by its end side alone keeps that end still. Checked by `test/drag-write-cases.mjs`, `test/layout-section-cases.mjs` and `node tools/resize-e2e.mjs`.
- Spacing box: margin and padding are one control, the box model a browser's inspector draws: Margin outside, Padding inside, four sides each, and the content-box size in the middle. It sits where Figma puts Padding: after Alignment and Gap in Auto layout (after the size row in Layout), before Clip content, for every element with a box (not `display: none` or `contents`, not an SVG shape). There is no Padding row, no Individual padding toggle and no margin, padding or gap token row. Each side is a 32px cell (`space.4xl`) on a 24px row on the well's `field` fill. Tab walks margin top, right, bottom, left, then padding, the shorthand's order; a side CSS ignores (top and bottom margin of an inline element, margin of a table cell, padding of a table row or group) is disabled, skipped by Tab, and its tooltip says why. A cell takes a number or arithmetic; `auto` and a minus sign on margin only; padding stops at 0. `rem` and `em` turn into px (em is the element's own font size); `%`, `vh`, `vw`, `ch` and `pt` shake, because the cell writes px. A side the page wrote in `%`, `em` or `rem` shows its px, and its tooltip says so ("Left padding: 10% (40px). A change writes px"). ↑/↓ step 1 (⇧ 10), each layer from its own value, a typed draft from the draft. A press that travels 3px scrubs (right or up grows) with the canvas handles' snap, ⌘ for any pixel; a margin may scrub below 0. ⌥ also sets the opposite side and ⌥⇧ all four, on Enter, an arrow or a scrub, one undo step; on an arrow or a scrub ⇧ is also ×10. A press that does not travel selects the cell's text and, when the project has spacing tokens, opens the token list under the cell on the bound token, else the equal one, else the nearest, with focus kept in the cell: the arrows walk it, Enter picks for that one side, typing, Escape, Tab and blur close it, and Enter on an untouched cell opens it. A press on a cell that already has focus places the caret and does not scrub. The three token states differ without color: bound shows the token's last name segment on the raised chip (`md`, the `6` of `space-6`), and the cell's tooltip names the token whole with its px ("Left padding: space-6 (24px)"); matches shows the number in `lint-warning` with the dotted underline every matching field wears; plain shows the number at full ink. Zero and Mixed (`—`) take `ink-muted`. An auto margin reads `auto`, and its note and Undo keep the keyword. While the pointer or focus is on a cell, the canvas shows that side's band and number on every selected layer; elsewhere on the box, every band with no number. Below 208px of box the Padding label and the content box, its frame with its size text, hide (`visibility`, so no cell moves); the box's description still says the size. Scope: inspector Design tab (`src/panels/inspector/box-model.ts`). Source: Phil, 2026-12-04 ("this tool's the spacing has the padding and also margin. I like that visualization, I think that's really nice. And also that's very accurate with the CSS and HTML construct that we should also adopt."); the form is this build's own choice, not reviewed by Phil. Checked by `test/box-model-cases.mjs`, `test/layout-section-cases.mjs`, `test/token-binding-cases.mjs`, `test/apply-token-cases.mjs` and `test/edit-notes-cases.mjs`; pictures by `node tools/panel-harness.mjs --scene=box-model --tokens=demo --tab=Design` (add `--width=236` and `--width=200`).
- Number fields and the alignment pad: a press on a field's label scrubs only after 3px of travel, and a click inside that distance puts the caret in the field with its text selected. A typed `rem` or `em` in Font size, Line height or Letter spacing writes the px it stands for: rem from the root font size, em from the parent's font size for Font size and the element's own for the other two, and on a multi-selection from the primary layer's. Other units, and every other field, drop the unit. Under Auto spacing the pad marks the whole line its children sit on, through `align-items`. The pad is one Tab stop: the arrows move the choice without wrapping, focus stays on the chosen cell after the rebuild, and no arrow reaches the canvas. Scope: inspector Design tab (`src/panels/inspector/field.ts`, `section-typography.ts`, `section-autolayout.ts`). Source: Scootch phase, 2026-12-04; this build's own choice, not reviewed by Phil. Checked by `test/layout-section-cases.mjs`, `test/appearance-typography-cases.mjs`, `test/position-cases.mjs` and `test/focus-modality-cases.mjs`; picture by `node tools/panel-harness.mjs --scene=pad-spread`.
- Tabs and tokens: the inspector's tabs run Design, Changes, Design system, and ⌥8, ⌥9, ⌥0 reach them by slot. No Prototype tab: one was built and then removed at Phil's request, so do not add it back without asking. The strip never scrolls and never cuts a name mid-word: when the 8px pill inset would not fit (below 232px of strip, or 264px with a count on Changes) every pill takes 4px; past that only Design system gives way, to an ellipsis, and Design, Changes and the count stay whole. All three fit whole at the default 260px with a two-digit count and at the 236px of a 620px agent panel with none; at the 200px minimum the three names and a two-digit count are wider than the strip, so the ellipsis is the floor (roadmap wave 4, round 5; this change's own choice, not reviewed by Phil; measured in Chrome by the `narrow` scenario of `node tools/mcp-app-e2e.mjs`). A numeric property binds its design token inside its own field: the "Apply token" hexagon at the field's end, and a bound field shows the token name as a chip in place of the number; the name splits before its last segment (`Radius/` before `md`, `space-` before `4`), and the first part gives way to an ellipsis so the last never clips. A token named by a bare number (`--space-6`, which the catalog names `6`) is called by its variable's name, `space-6`, wherever a name stands alone: a chip, a tooltip, the canvas badge, a Changes row, a history label; the token list keeps the short `6` under its group, with its px beside it. A raw value equal to exactly one token is a typed copy, and the three states differ without color, on every field: bound names the token (a number field shows its chip); matches keeps the raw value in `lint-warning` ink with a dotted underline, on every field and Spacing box cell and at every width (one rule, `src/core/css/token-picker.ts`), and names the token only in the tooltip and the accessible name ("Equal to {token}, not bound. Pick it to use the token" on a token field, whose hexagon is an `aria-hidden` mark; "Equal to {token}. Apply it" on a number field's hexagon button); the Apply token hexagon beside a matching field shows at rest where it fits, as the control that binds, never as the sign; plain keeps the raw value at full ink with no hexagon at rest. Either list opens on the equal token, active but not checked, so Enter binds it. Matches shows only when the raw form is an inline literal or an arbitrary class (`p-[16px]`), never a stylesheet rule, that literal equals the token, it is not a zero, a reset or a zero alpha (`0`, `none`, `transparent`, `auto`, `normal`, `inherit`, `rgb(0 0 0 / 0)`), and every selected layer agrees. Selection colors asks the same gate (`matchedTokenOf`); a row whose uses disagree shows no match. Only "—" and "Mixed" read muted. A separate `tokenRow` is only for an axis that has no field (text style, shadow, motion); margin and padding bind in the Spacing box's cells. A value is never cut: where a field is too narrow for its value and the hexagon (a Gap field with its chevron under 84px of content, a paint row's token field under 60px, both only at the 200px inspector), the hexagon at rest gives way and comes back on hover and focus; a matching value keeps its dotted underline there as everywhere. Scope: inspector. Source: Phil, 2026-10-17 (Next from Figma; Prototype tab removed the same day); the three token states: Scootch phase, 2026-12-04; this build's own choice, not reviewed by Phil; one sign at every width and the names of bare-number tokens: Scootch phase wave 3, 2026-12-05, from the final review and the real-browser run; this build's own choice, not reviewed by Phil. Checked by `test/inspector-tabs-cases.mjs`, `test/apply-token-cases.mjs`, `test/box-model-cases.mjs`, `test/spacing-handles-cases.mjs`, `test/selection-colors-cases.mjs` and `test/contrast-sweep-cases.mjs`; picture by `node tools/panel-harness.mjs --scene=token-match --tokens=demo` (`--width=200` for the narrow panel).
- Color popover: every color well (Fill, Text color, Stroke, an effect's color, Selection colors, a Design options color) is a button that opens ONE popover anchored to its row, in place of the browser's color input; a paint row's card ends on the row's right edge. The row's token field opens the same popover with the caret in Search; the well lands in the area. Top to bottom: the row's name and Close, a saturation and brightness area 120px tall (`5 × size.rowHeight`), a hue slider (8px track in a 16px target), the value field, then the color tokens as a list or a grid of swatches, ten to a row (one "Show as grid" toggle, remembered per editor; ← → step a swatch, ↑ ↓ go to the nearest swatch on the next row, which says its name). It is the token picker's card (264px, `bgRaised`, 16px corner, popover shadow), opens instantly, and keeps Tab inside it. A drag or a held arrow previews on every selected layer and commits once on release: one undo step, one note; a gesture back to its start writes nothing. A token pick binds and closes; the list rings the bound or the equal token, and no row when the color equals none, until an arrow walks it. A drag on a bound color writes a raw value. Alpha stays in the row's opacity field: no alpha slider, no format menu. The value keeps its space: hex or `rgb()` writes hex, `oklch()`, `oklab()` and `color(display-p3 …)` write themselves, and any other space is kept as written with the line "{fn}() is kept as written. Type a value to change it." A raw color reads one way on every paint row, in Selection colors and in the value field: six uppercase hex digits with no `#` (`2F56C4`), or a wide-gamut function without its alpha. The thumbs ring in `focus-halo` inside `focus-core`, because they sit on picked color as the canvas ring sits on product pixels. Escape ends a gesture first (rewound), then puts changed value text back, then closes. It survives the repaint its own commit causes, and closes on Escape, Close, Enter in the area or hue, a pick, an outside press, scroll or resize, and when the editor hides; a gesture in flight commits first. The text color row has no eye (it wrote `color: transparent`) and keeps the eye's slot empty, so its well ends where Fill's does; hiding an element is Appearance's eye and ⇧⌘H. Scope: inspector Design tab and the Design options pane (`src/panels/inspector/color-popover.ts`, `token-picker.ts`, `color.ts`, `src/core/color-math.ts`, `src/panels/controls.ts`). Source: Phil, 2026-12-04 ("I also like this tool's color picker and how you can adjust the colors and select different color tokens"); the form is this build's own choice, not reviewed by Phil. Checked by `test/color-popover-cases.mjs`, `test/options-cases.mjs`, `test/color-space-cases.mjs`, `test/hidden-chrome-cases.mjs`, `test/top-layer-cases.mjs` and `test/design-follow-cases.mjs`; pictures by `node tools/panel-harness.mjs --tab=Design --scene=color-popover --tokens=demo` (also `-field`, `-drag`, `-oklch`, and `-grid` with `--tokens=palette`).

- Edits become notes: a direct edit (text typed on the page, size, color, a move, layer order, a delete) previews on the page and writes nothing to source. It becomes a note in the Changes tab with the same numbered disc row and round pin as a typed note. The row and pin say it in one plain sentence in the panel's words ("Change the width to 200px (was 120px)", "Stack its items vertically"), with the new value early enough to survive the row's one line. The copied or sent brief adds detailed agent instructions under it (exact CSS, the Tailwind class swap, where to edit). Both come from `src/annotations/edit-words.ts`. A bound design token is named in place of its value ("Change the corner radius to radius/lg (was 12px)"), and the brief tells the agent to use the token. Send to agent hands every note to the agent; there is no Apply to code and no Ready / In your files / Needs the agent badge. After a send, the row's head line adds one plain state word after the disc (see Send states); nothing else is added to the row. Scope: editor chrome. Source: Phil, 2026-10-22. Checked by `test/edit-notes-cases.mjs`, `test/changes-tab-cases.mjs` and `test/annotation-cases.mjs`.

### Panels

- Panels on arrival: the editor opens with the inspector (the right panel) alone. The left panel stays closed until the person asks for it: its toolbar button, ⇧⌘\\, **Show in layers**, or a control that names one of its tabs. Its open state is not kept, so a page load closes it again. Never open the left panel on arrival for a new feature; what must show on arrival belongs in the toolbar or the inspector. A suite that needs the layer tree opens the panel itself. Scope: editor chrome on every surface DesignLayer opens on (a browser tab, the Mac app, a coding agent's panel); `layersOpen` in `src/core/store.ts`. Source: Phil, 2026-11-24 ("when the design layer is open, I want you to only open the right panel by default. No need to open the left panel"). Checked by `test/toolbar-cases.mjs`, and in Chrome by `node tools/mcp-app-e2e.mjs` (the `panel` and `tab` scenarios).

### Layers panel

- Sideways scroll: the Layers pane scrolls horizontally, so a deep layer never loses its name to the panel edge. Rows span the widest row (never narrower than the pane), the header and the filter stay put, and the row actions stick to the pane's visible end. A selection made outside the tree scrolls the pane to show the row's whole name; a click or an arrow key in the tree moves it only when the name is out of view. Only the Layers pane opts in (`data-de-scroll-x`); the Controls pane keeps the clip. Scope: left panel. Source: Phil, 2026-10-17. Checked by `test/layers-scroll-cases.mjs`.

### Keyboard

- Show/hide the editor (⌘.): works wherever focus is, in every prototype — a text field (the app's or the editor's), a same-origin frame on the page (including a hidden one that took focus by itself), the Mac app's tab strip, a collapsed editor, and after the page reloads itself inside the Mac app. Answer it only in `src/shell/way-back.ts` (the `everywhere` row in `src/core/keymap.ts`); never gate it on text entry or on the chrome being shown, and never answer it in a second listener, which toggles twice. Scope: editor chrome, the proxy's overlay injection (`runtime/board-frame.mjs`) and the Mac app shell. Source: Phil, 2026-10-06. Checked by `test/shortcut-cases.mjs`, `test/board-frame-cases.mjs`, `desktop/mac/test/desk-cases.mjs`, and against a running app by `node tools/shortcut-e2e.mjs --app <port> --root <dir>`.
- Escape never hides the editor: it closes, then deselects. Hiding is ⌘., \ or Hide editor. Scope: editor chrome (`src/shell/shortcuts.ts`). Source: journey c, 2026-11-29; not reviewed by Phil. Checked by `test/shell-escape-cases.mjs` and `test/shortcut-cases.mjs`.
- Hold Space to use the app: in Inspect or Notes, holding Space with no modifier hands the pointer to the app (the toolbar shows Interactive, no tab opens), and the release returns to the mode it left. The page gets no scroll and no press from the key, its repeats or its keyup. A window blur, a hidden tab, a hide (⌘., read from the state, never by a second listener) and canvas view end the hold and return; an editor key or a toolbar mode chosen during the hold ends it where it is. Space keeps its own meaning in a text entry, on a chrome control the keyboard reached or a chrome menu's row, inside a token list or the color popover (on its area and hue Space does nothing), while a primary button is held on the chrome, during a canvas gesture or a Notes press, with a note composer or the shortcuts sheet open, in canvas view and while the editor is hidden. A press on the page in Notes lets go of chrome focus, as in Inspect. Note pins, drawings and lint badges stay drawn during the hold (`editorMarksShown` in `src/core/store.ts`, the one gate). Scope: `src/shell/shortcuts.ts`, `src/core/store.ts`. Source: Scootch phase, 2026-12-04; this build's own choice, not reviewed by Phil. Checked by `test/shortcut-cases.mjs` and `test/lint-marker-cases.mjs`.
- Editor keys in the Mac app: A, V, C, H and every other key in `src/core/keymap.ts` work whenever an editor tab is in front, from the first press after the window opens, with no click in the editor first. The shell puts focus in the editor's frame when the window opens, after a click on a tab or a strip button, and after a tab closes or reloads (`focusFront` in `desktop/mac/shell-page.mjs`). The strip keeps focus only while it is in keyboard use (a tab reached with Tab or the arrows, the rename field, the tab menu), and hands the editor's keys over from there; `src/shell/way-back.ts` answers them through `shortcutFor`. ⌘1–9, ⌘T and ⌘W stay the shell's wherever focus is: the editor hands them back (`handToDesk` in `src/shell/desk.ts`). Never leave focus on the shell page after a pointer action. Scope: Mac app shell and editor chrome. Source: Phil, 2026-11-24 ("make sure the keyboard shortcut always works"; A did nothing until the inspector was clicked). Checked by `desktop/mac/test/desk-cases.mjs`, `test/shortcut-cases.mjs`, and in Chrome by `node tools/shortcut-e2e.mjs --app <port> --root <dir>` (the `desk-` scenarios).

- Send from anywhere (⌘↵, Ctrl+Enter elsewhere): one command, `notes.send` ("Send notes and edits to your agent", Edit group of the shortcuts sheet), does exactly what **Send to agent** does, through one owner (`requestSend`, `canSend` and `sendNow` in `src/annotations/handover.ts`, which the button, the command, the composer's hint and `designlayer:send-request` on `window` all read). Like every row it is never answered in a field, the host app's or the editor's; the note composer hears it itself, saves the note it holds, then sends. The composer shows one quiet line at the start of its actions row, "⌘↵ to send now", in `ink-dim` on the field's text axis, only while a send can go; while it shows, the field points at it (`aria-describedby`) and carries `aria-keyshortcuts` ("Meta+Enter", "Control+Enter" elsewhere). A press the button could not have taken says why in a toast: nobody to send to ("Nothing sent: no agent is connected. Press ⌥⌘C to copy the notes, then paste them into your agent’s chat."; from the composer once per page, since the saved note answers the press), nothing new ("Nothing new to send."). The Send button's tooltip ends with the chord. On a Mac every Enter chord prints as ↵ (⌘↵, ⇧↵). ⌘↵ is never the canvas's Enter. Scope: editor chrome (`src/core/keymap.ts`, `src/shell/shortcuts.ts`, `src/annotations/canvas.ts`). Source: Roadmap wave 3, 2026-11-26; this change's own choice, not reviewed by Phil. Checked by `test/send-command-cases.mjs` and `test/shortcut-cases.mjs`; picture by `node tools/panel-harness.mjs --scene=pins-composer`.

### Canvas

- The canvas is the app's viewport: a panel, and the rulers while they show, take their room from the whole app, the app's `position: fixed` layers included (drawers, toasts, floating panels, its top layer). Their offsets and percentage sizes are measured from the canvas edges on both axes; `vw`, `vh` and width and height breakpoints answer for the canvas, except a box height on the root itself, which keeps the window because the root's padding holds the rulers' room; a sticky element's `top` moves below the top ruler only where it sticks to the window, and inside a box that scrolls or hides its overflow (`auto`, `scroll`, `hidden`) it sticks at that box's top; a modal dialog centres between the panels and below the top ruler; and hiding the editor puts every one back on the window. Nothing on the vertical axis is written until the rulers first show. Offsets the app's script wrote inline (a menu placed under its button) stay as written, and Angular CDK's overlay container stays on the window, because its menus are placed in window coordinates. The rewrite lives in `src/shell/app-viewport.ts`; the rules no app stylesheet can hold live in `src/core/css/base.ts`. Scope: every proxied app. Source: Phil, 2026-11-24 ("when the side panel of the design layer is showing up, it's resizing the entire viewport of the prototype"); the top and left room for the rulers, Phil, 2026-12-04 ("which triggers the rulers on the outter frame of the page"). Checked by `test/app-viewport-cases.mjs`.
- Rulers and guides: the toolbar's **Rulers** button and ⇧R show a 20px (`space.xl`) ruler along the top and the left edge of the canvas, between the panels. The button is a quiet toggle (native 16-lattice 18×18 L-shaped `Ruler`, fill weight when on, no accent chip), the 3rd of ten, between Notes and Canvas view; Phil allowed this one button and no other. With ten tools the bar's gap gives up to a pixel per seam (never under `space.3xs`) so the bar fits a coding agent's 620px panel; while the rulers show it also gives up their 20px. The page moves in by 20px from the top and the left (the rule above), so the rulers never cover it. Ticks every 10, 50 and 100 page px are 4, 8 and 20px long in `borderInteractive`; a number at every 100 is in `micro` `textDim`, the left ruler's read bottom to top. All are page coordinates, 0 at the page's top-left, and follow the window's scroll. The selection's extent is a `selectionSurface` band with `accent` end lines, its two numbers in `accentText` outside the band. In Inspect, drag from the top ruler for a horizontal guide or the left one for a vertical guide: a 1px `guide` line on an 8px grab strip, with the measure badge ("Y 240") while it moves. It snaps within 5px to the selection's start, centre or end, whichever is nearest; a guide dropped on another's line takes its place. Drop it on its ruler or off the canvas to remove it (the line turns `textDim`, the badge says "Remove"); Escape puts it back. Moves and resizes snap to guides. A guide lies under the selection's frame, its handles and the spacing handles, so a press on a handle over a guide resizes or pads; the rulers, the corner, the guide in hand and its badge lie over them, and over the note pins and a drawing's ink, so a pin scrolled under a ruler is covered there and the ruler takes the press. The note composer, popovers, tooltips, the toolbar and the panels stay above the rulers. Double-click the corner, or press Enter on it, to clear the page's guides. Outside Inspect, and while Space is held, guides are drawn and let the pointer through. Guides are kept per page (a page with none keeps no key, and a router's `pushState` brings the new page's guides within a quarter second) and the on/off state per app, in this browser. They hide with the editor and in canvas view, and never become a note or an undo step. Scope: `src/shell/rulers.ts`, `src/shell/toolbar.ts`, `src/core/css/canvas.ts`. Source: Phil, 2026-12-04 ("I also like the ruler treatment it has, which triggers the rulers on the outter frame of the page. We can bring this functionality to our toolbar"); the form is this build's own choice, not reviewed by Phil. Checked by `test/rulers-cases.mjs`, `test/toolbar-cases.mjs`, `test/shortcut-cases.mjs`, `test/hidden-chrome-cases.mjs` and `test/budget-cases.mjs`; pictures by `node tools/panel-harness.mjs --scene=rulers --tab=Design` (add `--width=236 --window=620` for a coding agent's panel).
- Drawings: in Notes mode a press that travels 4px draws a freehand stroke. A shorter press pins as before, a first stroke whose path is under 16px pins on the element under the press, and words selected before the press still make a text note. Strokes add up (at most 20) in one open composer, which moves under them and keeps its words and focus. ⌘Z in its field takes back the last stroke while nothing has been typed since that stroke; Escape, during a stroke or in the composer, throws the draft away; an empty Save keeps the composer open. One drawing is one note (one pin, one row, one brief item), its strokes fixed at Save; Edit changes only the words. Ink is Scootch's pen (size 4px, thinning 0.65, streamline 0.6, swell 0.4, tapers 10px and 30px) filled with `accent-surface`, with 1px of `focus-halo` outside the fill; the stroke in hand and a drawing under Edit are at full opacity, saved ink at 0.55, and nothing on it animates. Ink sits under the pins, shows only when its pin does, and never takes a press: the page under it keeps every click, stroke and selection, also while the editor owns input. It is stored as fractions of its anchor (the element under the first point, climbed until its box holds the drawing with 4px to spare, else `body`), at most 64 points a stroke and 8 KB a drawing, so a scroll moves it and a resize stretches it. The pin sits just outside the first corner of the drawing's box, in the order top left, top right, bottom left, bottom right, whose disc covers no text an element shows itself and no other ink (else top left), decided again only when the anchor's size changes. The brief item says what the drawing marks, read once at Save: circles, circles part of ({W}×{H} px, at its {place}), circles an empty area, crosses out (two straight strokes that cross on one element, each spanning half of it), underlines (a level line in the bottom third of a line of the element's own text, or at most 4px under it, spanning half of that line), draws an arrow from {A} to {B}, points at, draws a line from {A} to {B}, else marks. An arrowhead folds into its shaft when it is short straight strokes, or one stroke bent once into a V whose two arms are near equal and which opens back along the shaft; a tick is not a head. The words name shapes, never a request, and a reading that is not sure is "marks". They print under `**Sketch:**` with each element's path, in parentheses on the compact line, and as a second line in the row's tooltip and the pin's title; the row's subject is "Drawing on {anchor}", or "Drawing on the page". Drawing has no button and no key of its own: it is a drag in Notes mode. Scope: `src/annotations/canvas.ts`, `src/annotations/sketch.ts`, `src/annotations/output.ts`, `src/panels/inspector/tab-annotations.ts`, `src/core/css/annotations.ts`. Source: Phil, 2026-12-04 ("I like their draw feature"); the form is this build's own choice, not reviewed by Phil. Checked by `test/sketch-cases.mjs`, `test/annotation-cases.mjs`, `test/pins-cases.mjs`, `test/changes-tab-cases.mjs`, `test/hidden-chrome-cases.mjs` and `test/history-cases.mjs`; pictures by `node tools/panel-harness.mjs --scene=pins-drawing` and `--scene=pins-drawing-saved`.
- Spacing handles: in the Move tool the one selected element shows on hover its padding bands (any box but inline, `display: contents` and table parts), its margin bands outside the border box on each side whose margin is more than 0, and, for a flex container, a band for each gap between its children, a run of text counting as a child. Padding and gap bands are the `guide` wash with the fine hatch; a margin band is the same wash with no hatch, so place and texture tell them apart with one color role. A margin band runs the border box's length on its side, the corners empty, and answers hover 8px outward; its handle sits on the band's outer edge, at least 11px out, so it never meets the resize handle. A zero or negative margin draws no band (set it in the Design tab). An auto margin draws its band with the badge `auto` and has no handle, and ⌥ or ⌥⇧ never widen a margin drag onto it. A gap band is the gap's own size, centred in the space between the two children; that whole space answers hover. A drag moves the band's outer edge and stops at 0. It snaps to a project spacing token only when the shown pixel is within max(3px, a quarter of the span between the two tokens around it) and the project has three or more spacing tokens with a px value (read by `tokenDetail`); otherwise it writes whole pixels. A tie takes the smaller token; two tokens of one value name the first in catalog order. ⌘ (Ctrl elsewhere) gives any whole pixel, also when pressed or released mid-drag; ⌥ sets both sides, ⌥⇧ all four. The badge names the token while snapped (`Spacing/md`, or `space-6` for a token named by a bare number), else the number, and hangs 8px past a flat bar's end so it never covers the bar. The release is one "Padding", "Margin" or "Gap" edit whose writes carry the token, so its note names it ("Change the left padding to Spacing/6 (was 20px)"). The handle's tooltip names only keys that work: "Drag to change the padding. ⌥ both sides, ⌥⇧ all four, ⌘ any pixel.", the same for the margin, and "Drag to change the gap. ⌘ any pixel.", without the ⌘ part when the project has no scale. The Spacing box shows the same bands on demand, on every selected layer, with no handle, never in interactive mode or with the editor hidden; its badge sits in a band 20px or thicker, wholly outside the border edge for a thinner padding band and 8px outside a thinner margin band. Scope: `src/canvas/spacing-handles.ts`, `src/canvas/modifiers.ts`, `src/core/css/canvas.ts`. Source: Scootch phase, 2026-12-04, for padding, gaps and the snap (this build's own choice, not reviewed by Phil); margin bands: Phil, 2026-12-04 ("this tool's the spacing has the padding and also margin. I like that visualization, I think that's really nice. And also that's very accurate with the CSS and HTML construct that we should also adopt."); the form is this build's own choice, not reviewed by Phil. Checked by `test/spacing-handles-cases.mjs`; pictures by `node tools/panel-harness.mjs --scene=spacing-snap --tokens=demo --tab=Design`, `--scene=box-model-peek` and `--scene=box-model-all`.
- Cursor over the app: while the editor owns input, every element of the host page shows the avatar cursor: `point` in Inspect, `talk` in Notes, and the eyes-shut frame while a press is down, a stroke included (`src/shell/cursor.ts`, the only `!important` cursor in the editor, because a host page sets its own cursors on links and fields). It is 32px, in the accent color, with a light band and a dark hairline so it reads on any page; the hot spot is the pointer's tip (4, 3) or the bubble's tail (4, 28). Each frame is a PNG, drawn from the avatar's SVG on a canvas once per accent, at 32 and 64 pixels: a browser paints an SVG cursor again on every pointer move (measured: 18ms of the page's main thread per move on a Retina screen, against 0.5ms for a PNG or the page's own cursor), so the SVG is never the cursor, and until a frame's PNG is ready, or where a canvas cannot make one, the page keeps its own. Editor chrome, gesture cursors (handles, guides), text being edited on the page, interactive mode, a held Space, canvas view and a hidden editor keep their own cursors. `designlayer-annotating` on `<html>` marks Notes mode beside `designlayer-inspecting`. Scope: `src/shell/cursor.ts`. Source: Phil, 2026-12-05 ("When people are using the cursor, use this treatment and change the cursor to our little avatar logo"). Checked by `test/selection-shell-cases.mjs`.
- Note composer: a 36px `talk` avatar sits on the card's left corner away from its target, half outside it: the bottom-left when the card hangs under its target (4px further out there, so its coat clears the "⌘↵ to send now" hint), the top-left when it hangs over it, so it never covers the words or the pin the note is about. Its room is the canvas, the edges the card is clamped to (the docked panels and the rulers), never the window: where a left corner would hang over the Layers panel or a ruler (a note on anything flush with the app's left edge), it takes the right-hand corner of the same edge (8px further out at the foot, so its coat clears the Save note button's corner by 5px), then the middle of the card's left side, then of its right side, held from the card's top, then the upper end of the left side, then of the right side, level with the field's top and held from the card's foot (every side seat 28px out, so its coat stops at the field's edge, 8px in from the card's), else it sits inside the card's edge (at the foot as far out, clear of the hint above it; at the top 28px out, clear of the field, and only where there is that much room above the card), and where none of these has room it does not show for that card and plays no after-image. A seat also has to clear, by 4px, the chrome that floats over the canvas (the bottom toolbar, `.de-toolbar`, and an agent's options bar, read per placement as the edges are; toasts and tooltips draw over the composer and are not avoided), the note's target while the card hangs clear of it (below or above; a card that fits neither lies over its target, a section or a page wrapper, and there the target is not avoided, since the card already covers it), and always the pin discs on the target where the pin layout puts them: the earlier notes' pins and the one this note's Save adds (for a drawing, all four corner spots its pin can take). The seat is tested against the card from now to its tallest (the field at its ceiling, the foot held at the window's and the top lifted over the target), so typing never carries it onto the bar, the target or a pin: a seat held from the top rides up with a lifted card, one held from the foot does not. Never over a panel, a ruler, the toolbar, a pin, the target it hangs clear of or the side toward the target, and never over the field, the hint or Save note, while the note is written or as the after-image. The seat is chosen when the card is placed and kept while the note is typed; where a note cut back after a lift (the card keeps its lifted top, so its foot rises) brings the seat onto the target or a pin, the avatar hides there, with no new seat and no animation, and shows again on the same seat once clear; a window resize or a panel or ruler toggle chooses again, and a new seat is taken at once, with no animation, and the eyes aim at the field again. At Save the after-image's box is checked once more: on the toolbar, a pin (the new one included) or the target it hangs clear of, or hidden, there is no after-image, and the save never waits. It is `aria-hidden` and dead to the pointer, and turns its eyes to the field once when the field takes focus, aimed from where it sits; it never reacts to typing (hiding off a pin or the target is getting out of the way, not a reaction), and it changes nothing of the card's size, place, focus order or name. Save commits at once; the avatar then plays `happy` once where it was, on the overlay layer, after the card's exit, fades out in the exit timing by the end of the one-shot, and is removed at once if the page scrolls or the window resizes under it; Cancel and Escape take it with the card; reduced motion shows no after-image. Scope: `src/annotations/composer-avatar.ts`. Source: Phil, 2026-12-05 ("find a design different way to basically talk to the little cursor"). Checked by `test/pins-cases.mjs`.

### Stacking

- Above the app: the panels, the toolbar and every surface over them draw above everything the app draws, its top layer included (a `showModal()` dialog, a popover), and stay clickable while the app's modal is open. No z-index reaches the top layer, so `src/core/top-layer.ts` moves the chrome's roots into a top-layer box, inside the app's open modal while there is one. A surface mounted on demand goes through `mountChrome`, never straight onto `document.body`. Fullscreen stays the app's. Scope: editor chrome. Source: Phil, 2026-11-23 ("the left sidepanel, right panel, and toolbar should have the highest z-index"). Checked by `test/top-layer-cases.mjs`.

### Hidden editor

- Inert when hidden: while the editor is hidden (⌘., the bar's Hide editor, the escape stop), the launcher is the only part of the chrome that draws, takes the pointer, or is a Tab stop. A part that is not inside the surface it belongs to does not inherit that surface's hidden state, so it states its own: a seam or stop beside a panel or in `.de-root` gets an `html.designlayer-chrome-hidden` rule; a menu, list or sheet on `document.body` or in the overlay closes when `chromeHidden` turns on (`context.subscribe`, as the library sign-in does). It leaves at once and comes back only after its surface has landed. Exceptions, because they belong to the page: note pins (`src/core/css/annotations.ts`) and toasts, since an error toast stays until dismissed. Scope: editor chrome. Source: Phil, 2026-10-21 (the panel resize seams lit up and dragged over the app while the editor was hidden). Checked by `test/hidden-chrome-cases.mjs` (sweeps every node the editor built), `test/resize-cases.mjs`, `test/context-menu-cases.mjs` and `test/apply-token-cases.mjs`.
- The launcher is the avatar asleep: the disc shows the avatar in color, 28px, `sleep`; a fine pointer resting on it or keyboard focus wakes it (`idle`), a press shows `press`, and leaving puts it back to sleep. It is decoration (`aria-hidden`) inside the named button; the disc keeps its size, drag, remembered place, focus ring and arrival. The sleep breath runs only while the disc is on screen, and there only twice (8s) each time the avatar falls asleep, then the still sleep frame holds: a hidden editor is no wait, it can stay hidden for hours, and an endless breath redrew the person's page every frame for a move under a pixel. Scope: `src/shell/launcher.ts`. Source: Phil, 2026-12-05 (the avatar in the app's small moments). Checked by `test/selection-shell-cases.mjs`.

### Send to agent

- Send target: a send goes to the chat the agent is in, to a new one, or to an installed agent DesignLayer starts itself, and the designer picks which with one setting row, **Send to**, in the Changes tab's settings after **Brief detail**. The menu lists the installed agents first, by name (CloudCode, JetSki, from `GET /agent/agents`, read when the tab mounts and when the window gets focus), then **Current chat** and **New chat**. It is a setting, not a second send button and not a split button: the action row under the list is full, and the answer is given once per way of working, not once per send. The menu shows the target in force: the designer's pick (an agent only while it is installed), else **Current chat** in a coding agent's panel that can post, else **New chat** when an agent attached over MCP during this page load, else the first installed agent, else **New chat**. **Send to agent** is offered when there is someone to send to (an agent's panel, an agent attached over MCP, or a target that is an installed agent); its label never changes by target or by count, and its tooltip names the target ("Send every note and edit to CloudCode"). The number of open rows a press would add follows the label in parentheses ("Send to agent (2)"; a bare "Send to agent 2" read as agent number two), in the tabular figures the chrome inherits, drawn by the stylesheet from `data-de-count` so the words and the name stay the same, in room the button keeps at its end so a narrow panel cuts the label first; none at 0 and none while "Sending…". The tooltip says it ("Send every note and edit to CloudCode, 2 to send (⌘↵)"), and so does the button's `aria-description` (the same sentence) for assistive tech (roadmap 2.1, wave 4; this change's own choice, not reviewed by Phil). While the target is an agent, one more row follows, **Agent may**: **Edit files** (the default: it reads and edits source files in this project without asking, and asks before it runs a command or edits a config, package or dot file), **Ask each time** (asks before every step that reaches DesignLayer, edits included), **Do anything**. The row's hint and the Edit files title add: "The agent’s own settings win: a step they already allow never asks here." (roadmap O11, option B). After them, **Send all when a note is saved** (a switch, off by default, stored with the other annotation settings as `sendOnSave`; hint "Saving a note sends every open note and edit, as Send to agent does.") answers "right away or together?" once: on, a note saved in the composer (Enter or **Save note**) goes out as a press of **Send to agent** would (`sendSavedNote` → `sendNow` in `src/annotations/handover.ts`: the same request, receipts and count, once; ⌘↵ still sends once), and when Send could not go (a send already out) it sends nothing, says nothing, and the note stays open on the list. The label says "all" because a save sends every open note and edit, staged edits included, and a switch that starts code writing must not promise less ("all", not "everything", so the name is whole at the default 260px). The row shows only while **Send to agent** is offered, as **Agent may** shows only for an agent; a name too long for the row ends in an ellipsis. It keeps one Send: a setting, not a second send button (Roadmap D7, built on the study's reading; Phil decides; checked by `test/send-command-cases.mjs`; picture by `node tools/panel-harness.mjs --tab=Changes --scene=send-on-save --expand --width=260`). A send to an agent puts nothing on the clipboard and toasts the server's own sentence. The receipt says where the send landed, not where it was aimed ("Sent to the current chat. This agent can’t start a new one from the panel."). A send the chat did not take is never queued in its place, because the chat may have it after all. In a panel the agent gave no way to post (Antigravity, before the conversation beside it has started), the send goes to the queue, the clipboard gets the message the panel would have posted, and the receipt says to paste it ("This panel can’t post in your agent’s chat, so the brief is on the clipboard. Paste it into the chat."); Send to agent is offered in every agent panel. Scope: the Changes tab and the send flow (`src/annotations/handover.ts`, `src/annotations/agent-run.ts`, `src/shell/agent-host.ts`). Source: Phil, 2026-11-24 ("the ability to initiate a new chat session in the coding agent or push the changes in the existing chat session"); agents in the same row, the unpicked rule and Agent may, roadmap phase 2, 2026-11-26 ("bring the coding agent like CloudCode or JetSki into DesignLayer"); the setting-row form is this change's own choice and has not been reviewed. Checked by `test/agent-host-cases.mjs`, `test/annotation-cases.mjs` and `test/agent-run-cases.mjs`, and in Chrome by `node tools/mcp-app-e2e.mjs` (the `send-current` and `send-new` scenarios); pictures by `node tools/panel-harness.mjs --tab=Changes --scene=send-menu --expand` and `--scene=policy --expand`.

- Send states: after a send, each Changes row shows what became of it as one plain word in its head line, right after the numbered disc, in the panel's 12px text: **Sent** (`ink-dim`), **Working** (`ink-dim`, under the chrome's busy sweep, which reduced motion removes; the sweep's band is the surface's own ink at 14%, a light pass rather than a grey block, under 1.4:1 on the row card), **Done** (`success`), **Adapted** (`ink-muted`), **Not applied** and **Rejected** (`danger-text`), and for a send DesignLayer started an agent for, **Stopped** (`ink-dim`: the run failed, needed a sign-in, or the person pressed Stop, told apart from the agent's own rejection by the run's state) and **Undone** (`ink-dim`: the run's files were put back). While the run waits behind another one the row says **Sent**; from its start on, **Working**. A Stopped or Undone row is not settled: the next send carries it again, a Stopped one marked "Sent before" and an Undone one as new work, and its edit is not probed for landing (its preview comes off, so the page shows the code). An unsent row shows no word. A short fact follows the word on the same line in `ink-dim`, cut with an ellipsis: "Adapted: now 24px", or "Adapted: now 24px (spacing/6)" when exactly one design token on the edit's axis has the landed value (none named for zero or several), "Not applied: still 16px", "Rejected: {the agent's reason}", "Stopped: {the run's sentence}" (none after the person's own Stop). A Done row's fact is the agent's own note for that item (`resolve_change` per-item `note`), else the send's summary when the send carried exactly one item by the server's count of its brief; otherwise it shows only **Done** and the summary stays in the tooltip ("Done. {summary}"). A Done row whose run then stopped says only **Done**: the card beside it already says "Changed 1 file before it stopped.", and the row's tooltip keeps "Done. {agent} made this change before it stopped." Adapted's fact takes `ink-disabled`, one rung under the word, so the two read apart in dark. The row stays two lines in every state; the state sentence, the agent's summary and a shared component's usage ("Button is used in 4 other places. This changes all of them.", which arrives after the first paint) go in the row's tooltip, never on a line of their own. An unsent edit row on a shared component also says it without hover in the head line's free slot, which is there from the first paint, as a plain fact, never a state word ("Shared" read as "shared with the agent"): "Used in 5 places" (the whole count; "Used in at least 40 places" when the count stopped early) in `lint-warning`, cut with an ellipsis like any fact; once a state word takes the slot the edit has gone out, and the fact stays in the tooltip. No chip, fill, outline, badge or second disc on the row; its disc does not change. The canvas pin reads the same state (`rowView`) and has three looks, and no more (the not-found ring below is a page fact, not a look of the send): **open** (unsent, Sent, Not applied, Rejected, Stopped, Undone: the indigo disc and its number, as before), **working** (Working: the same pin with one 2px arc of its own fill turning round it 2px off its edge, with ONE 1px `focus-halo` edge on its outer side only (one gradient ring cut to a quarter by a conic mask; stacked drop shadows thickened its corners into a hollow tube) so it shows over an accent-coloured element, never a colour change; reduced motion stops the arc and keeps it, a still quarter arc, so the state never rides on motion alone), and **finished** (Done, Adapted: one full look against the open one, never a lighter step of it: a neutral disc mixed from `focus-core` 64% and `focus-halo`, the same in both themes, with a 14px check in place of the number; the check is the channel that survives a grey display, and the number stays in the pin's name and on the row). Every pin disc, in every look, has a 1px `focus-halo` ring outside its 22px box (a box-shadow), so an indigo disc shows on an indigo element; on a white page the ring melts into the page. A pin sits in the gutter left of its element, centred on its first line (the box's middle for a one-line box such as a button, else its top padding plus half a line), 2px off its edge, off the element's text while the gutter holds a whole pin. The gutter ends at the nearest of: the canvas's left edge (`--de-left`), the right edge of whatever sits left of the element on that line (the previous link, button, cell or run of text), and the inner edge of the first container that paints an edge (a fill, border, outline or shadow), so a pin never lands on a neighbour or crosses its card (`pinRoom`). Pins on one element fan outward (left) while the gutter has room. With no clean gutter the pin takes the element's outside top-left corner, risen half a pin above its box (clear of it when the space above is empty), and moved left into what gutter there is, with 2px of it still over the box: with less than a pin's width of gutter it covers a few pixels of the first glyph's top (6px beside 16px of card padding), as a comment pin in Figma does, and half a pin with no gutter at all. The rest fan right along its top edge inside the element's own column, wrapping to a row above only while that row stays below whatever sits above the element (a nav row over a button), never up onto it. Past that the pins go on along the top edge, right of the column, up to the next thing on that line or the inner edge of a painted container, and only then down over the element's own box, on its own text rather than a neighbour's. Never past the right panel's edge (`--de-right`). No pin goes under either panel or is painted out of view; in right-to-left text all of it mirrors to the right edge (`pinSlot` in `src/annotations/canvas.ts`, checked by `test/unified-marker-cases.mjs`; picture `--scene=pins`, whose page has nav links 8px apart and a button pair under them with three notes on Save). The pin's tooltip and name add the row's state sentence ("Done. Raised the card padding."); a click and the pin-row hover link do what they did. A Done row's sentence takes `ink-dim`. One toast when a send is done or rejected, quoting the agent's summary; none for Sent to Working. The words live in `STATE_WORDS` in `src/annotations/change-state.ts`, and `itemState` is the one reader of a row's state. Scope: the Changes tab rows (`src/panels/inspector/tab-annotations.ts`, `src/core/css/annotations.ts`). Source: Roadmap phase 1, 2026-11-25; the row form is this change's own choice and has not been reviewed by Phil. Stopped and Undone: roadmap phase 2, 2026-11-26, this change's own choice. The pin's three looks: Roadmap wave 3, 2026-11-26; this change's own choice, not reviewed by Phil. The Done fact: Scootch phase, 2026-12-04; this build's own choice, not reviewed by Phil. Checked by `test/change-state-cases.mjs`, `test/landing-cases.mjs`, `test/agent-run-cases.mjs`, `test/outbox-rows-cases.mjs`, `test/pins-cases.mjs` (the three looks, the tooltip, the click and hover link), `test/contrast-sweep-cases.mjs` (every state ink on the row card, at rest and hovered, a Done row quieter than an open one, and a finished pin readable on a white and a near-black page, never much louder than an open pin, with no hue), and in pictures by `node tools/panel-harness.mjs --tab=Changes --scene=states`, the `run-stopped`, `run-failed` and `run-undone` scenes, and `--scene=pins` (the pins over a light and a dark page, both themes).

- Not found: a note finds its element again through one node its selector names that still shows its captured text (`uniqueMatch` in `src/annotations/journal.ts`, the rule edits use too), or, when no node shows the text, the only node a selector that counts no siblings names (the agent may have changed the words the note was about; `findNoteElement`); otherwise it is a miss. The verdict waits for the page, not a timer: the document has loaded, two seconds have passed since the load or the route change, the page's own nodes have held still for a second, and the note missed twice a second apart. Then it is marked, whether the pins are shown or not: its pin stays at the stored spot drawn as a place held open: a white disc in a dashed `accent-surface` ring outside the disc, its number (or a finished pin's check) in `accent-surface`, no cast shadow; focus keeps the usual ring, the pin's tooltip and name add "Not found on this page.", its row's head line says **Not on page** in `ink-dim` where an unsent row has no word (after a state word it follows as the fact: "Sent: not on page"; "Not found" named no object and "Sent: not found" read as a lost send), the row's tooltip says why ("Not found on this page: the element it was written about is gone.", or "…: 2 places match it with the same text, so it cannot tell which one it was written about."), and the brief's heading for it adds "(not found on the page after a reload)". A miss while the page is still moving changes no mark, so a mark stays across a route change until a try finds the element. The mark is a fact about the page, not a fourth look of the send, and it comes off by itself when a later try finds the element. Scope: the canvas pins and the Changes tab rows (`src/annotations/canvas.ts`, `src/panels/inspector/tab-annotations.ts`, `src/core/css/annotations.ts`, `src/annotations/output.ts`). Source: roadmap 1.10, wave 4; this change's own choice, not reviewed by Phil. Checked by `test/annotation-cases.mjs` and `test/reload-cases.mjs`; picture by `node tools/panel-harness.mjs --tab=Changes --scene=not-found`.
- Run card: a send DesignLayer started an agent for gets ONE small card in the Changes tab, directly under the list and above the action row, for the newest run the page knows (a live one first); no run, no card, and it stays when the list empties. It wears the row card's frame (16px corner, 8px inset, the hairline, `bg-raised`) at the panel's density, never a chat. The head line is 24px: a leading chevron in the rows' 16px disc column (the head line is the log's disclosure, closed on arrival), the agent's name on the rows' state-word column, `·`, the state word (**Queued**, **Starting**, **Working** under the busy sweep, **Asking**, **Done** in `success`, **Stopped**, **Undone**), the elapsed time while live (m:ss, tabular figures, `ink-dim`), then ONE control slot at the end: **Stop** while live (one press; it says **Stopping…** and asks nothing more), **Undo** after (two presses through `createArm`: the first says "Undo 2 files?" in `danger-text`; disabled with its reason while the files are saving or cannot be put back). The second line is `ink-muted` and one line: the live activity (kept between tool calls), "Waits for the run before it.", "Changed PriceCard.tsx and tokens.css" / "Changed 4 files" / "Changed no files", "Changed 2 files before it stopped." / "Changed no files before it stopped." (a stop DesignLayer made leads with its reason without the "Stopped:" the head already says, then a short tail: "CloudCode said nothing for 5 minutes. Changed 2 files.", and may take two lines), "Put 2 files back."; **Stop**'s tooltip says "Stop {Agent}. Files it already changed stay changed; Undo can put them back." (where no checkpoint can exist, such as outside git, the second half is the reason instead) and **Undo**'s, when ready, "Puts back every file changed during the run, your own saves meanwhile included, and deletes files created during it. Files .gitignore lists stay as they are." (what the checkpoint restores, nothing more); a question (full ink) or a failure (`danger-text`) may take two. In the live states the line keeps its height even empty, so the card does not grow and shrink between tool calls. The live activity is the agent's own title for the tool call in progress when it reads as words; a bare tool name, a bare path or no title is put in words by kind and path on the server ("Reading src/App.jsx", "Running git status --short", "Reporting the result to DesignLayer"), and a log step takes the same words in the step form ("Read src/App.jsx"), never an empty row (source: Roadmap phase 2 follow-up, 2026-11-26; this change's own choice, not reviewed by Phil). A question or a failure is also said once in the card's own polite live region ("{Agent} is asking: {question}", "{Agent} stopped: {sentence}"), never the live activity. The name keeps at least four characters and carries its whole self as a `title`; a card under 220px wide drops the elapsed time first, and while the control says more than one word ("Undo 2 files?", "Stopping…", "Undoing…") the name and its `·` step aside too. A question adds **Allow** and **Deny** (the agent's own two options) on the start edge, and when the Changes tab is not in view one toast says "{Agent} is asking", with **Show**, until it is answered. One word names the state on the card and in the toast. Undo refused because some files changed since says how many and offers **Undo the rest** beside **Cancel**; any other refusal is the server's sentence in a toast; a done undo toasts how many files went back and that the notes stay on the list. The open log is an inset `field` well at the inner 8px corner that scrolls past 240px: first one `ink-dim` line for where the agent works ("app · main · +12 −3", repository folder, branch or short commit, then the lines added and removed once the checkpoint is saved; no line outside git), then for a done run up to five proof rows DesignLayer computed from the checkpoint, never the agent's words, all in the system mono (`file:line` in `ink-muted`: the file name and `:line` stay whole, the folders give way with an ellipsis and drop out whole when under 5ch would show, never a stub like "s…"; then `old → new`, `+ new` or `− old` at full ink, a created or deleted file as "new file, 3 lines"). Neither value gives way beside the place, because the pair is the evidence: the row wraps instead. The values move under the place, then "→ new" under the old value, each later line indented 2ch so it does not read as a row of its own; a value that fits a line shows whole, in light and dark at the default 260px inspector ("font-semibold → font-bold", "rounded-xl → rounded-[20px]"), and only a value longer than a whole line is cut, in its middle, to that line ("bg-gradient-to-…0 to-indigo-600"). A screen reader reads each row as one visually hidden full text (`.de-announcer`); the painted parts are `aria-hidden`, and the hover tip is the shared tooltip (`data-de-tip`), never a `title`. Focused, a wrapped path keeps the 2ch continuation indent, and the focus ring takes its room from the well's padding, so no row narrows. A row's lines stand 18px apart; rows stand 2px apart (round 5, 2026-11-28, after journey a read "roun… → rounded-[20px]"; this change's own choice, not reviewed by Phil). The rows are one list and one Tab stop ("What changed"): focused by Tab, a click or a tap, every row unfolds whole, so a cut value is never mouse-only. "and 7 more lines" in `ink-dim`; then one 24px line per step with a mark for done or failed, then the agent's words. The steps come from the log's own read, once a second, and the card's other lines from the change states, which can be ahead: until a read brings a step, a live run's activity stands as the log's one step in progress (no mark), and a move in the change states (a new run included) reads the log at once. With no step, words or proof, the well is never empty: a run past Starting with changed files says "Changed App.jsx", anything else says "No steps yet." (a Starting run's files are its change's earlier runs'). A step's title is cut in the middle: the path before its last "/" gives way first, so the file name stays. The card's buttons stand in the `field` well, because the panel's button fill is the card's own ground in dark. It is built once and patched, so focus stays where it was. Scope: the Changes tab (`src/panels/inspector/run-card.ts`, `src/annotations/agent-run.ts`, `src/core/css/annotations.ts`). Source: Roadmap phase 2, 2026-11-26; this change's own choice, not reviewed by Phil. Checked by `test/agent-run-cases.mjs`, `test/contrast-sweep-cases.mjs` (every card ink on the card and in the log's well) and `test/annotation-cases.mjs` (the row card's frame), and in pictures by `node tools/panel-harness.mjs --tab=Changes --scene=run-<state>` (every state of the table, `run-armed`, `run-conflict`, `run-log`, `run-log-done`, and `run-proof`, `run-log-lag`, `run-log-stopped` with `--width=260`, whose `measurements.json` says per proof part whether it shows `whole`).

- Run card question (decision set D8, the study's reading; Phil decides): no chat. The run rules let an agent that cannot finish without the designer end its turn on one line that starts with "Question:"; only the last non-empty line of what it said after its last tool call counts, never a fenced or quoted line, and never on a run that stopped, failed, hit its limit, was rejected or was undone. Such a run has NOT finished: its change stays open (no "is done" toast, no landing probe, never cleared or carried by another send), and the card's head word and the rows' word are **Asking**. Rows say **Asking** for a permission too, so one word means "waits on you" on the card, the rows and the toast; the row word is in full ink, as on the card head, and the row and its pin take the open look, no busy sweep (it waits on the designer, not the agent); off the Changes tab the same sticky "{Agent} is asking" toast with **Show** says it. Right under the head line (no second line while it asks; what it changed is in the log) the card shows the whole question in full ink (the server caps it at 300 characters, so no clamp and no hover-only text; the open log leaves out the agent's closing “Question:” line, so the question shows once), then ONE one-line answer field (placeholder "Your answer, or “go on”", so the way out without Undo shows; in the card's `field` well, named "Answer {Agent}: {question}") and **Send** beside it, disabled while the field is empty: Enter sends, Escape clears, a second Escape leaves the field. The field stays focusable while it sends (read-only, never disabled, so keys never fall to the canvas); a refused answer is the server's sentence in a toast, and the words and the focus stay in the field. Send starts a follow-up run under the same change, an ordinary run with its own lock, checkpoint and Stop; the card shows it and focus moves to the head line. The card prefers a live run, then a waiting question, then the newest run. Undo on the follow-up puts back every run of the change, newest first, as one undo: a strict Undo checks the whole chain before it writes, and no answer is taken while it writes. No thread, no history, no new tab or button outside the card. Scope: `src/panels/inspector/run-card.ts`, `src/annotations/agent-run.ts`, `src/annotations/change-state.ts`, `src/annotations/landing.ts`, `src/core/css/annotations.ts`, `runtime/agent-service.mjs`, `runtime/agent-runs.mjs`. Source: roadmap wave 4C, 2026-11-28, RESEARCH.md §13 D8; this change's own choice, not reviewed by Phil. Checked by `test/agent-run-cases.mjs`, `test/change-state-cases.mjs`, `test/landing-cases.mjs`, `test/agent-service-cases.mjs` and `test/agent-runs-cases.mjs`; pictures by `node tools/panel-harness.mjs --tab=Changes --scene=run-question --width=260`.

- Passes: a pass is a pre-written request filed as an ordinary note (`pinNote`: same row, pin, undo and send), never a direct edit. One list, in one order with the same words, sits under **Ask agent** in two places: a submenu right under Select layer in the canvas menu, and a mini button (Phosphor `chat-circle-text`) between Create component and More actions in the layer header. The built-in order is Polish, Tidy spacing, Use design tokens, Check accessibility, Improve copy, then the project's `passes`, then a hairline and **Add a note…**. A pick files one note per selected layer and raises one toast, `Added “{Name}” to Changes` (with " for {n} layers" after it when more than one), with **Send**; the name is quoted because it is a verb. A built-in prompt starts with a short sentence that names the request, says what must not change, and ends with a sentence that names a kind of skill, never a skill's own name. Create component stays a button and acknowledges the same way, under its button's own name: `Added “Create component” to Changes`. Scope: `src/annotations/passes.ts`, `src/canvas/layer-menu.ts`, `src/panels/inspector/section-layer-header.ts`. Source: Roadmap phase 2c, 2026-11-26; this change's own choice, not reviewed by Phil. Checked by `test/passes-cases.mjs`, `test/context-menu-cases.mjs`, `test/layer-header-cases.mjs`.

- Agent options bar: an outside agent's `propose_options` shows ONE one-line bar beside the element, above it or below when there is no room above, never over it and never in a panel. It is the menu card on its side: 16px corner, 6px in, `bgRaised`, hairline and popover cast, 36px tall. It holds the quiet label "Your agent’s options" in `textDim`, 24px option items on the 10px corner with the neutral hover wash, a 16px rule, then **None** in `textMuted`. Hover or arrow keys preview through inline styles that rewind; a click or Enter keeps the option as one writer step; None or Escape withdraws. The change's row reads "Working: {n} options to pick" while the bar is up. It fades in over 150ms with a 4px rise (a fade only under reduced motion), is hidden with the editor and the board, and does not move while the pointer is on it. Scope: `src/annotations/options.ts`, `src/core/css/options.ts`. Source: Roadmap phase 5b, 2026-11-26; this change's own choice, not reviewed by Phil. Checked by `test/options-cases.mjs`, `node tools/loop-e2e.mjs --only outside-options`, pictures by `node tools/options-shots.mjs`.
- Empty Changes tab: a 40px `talk` avatar, `idle` with the idle blink, stands in the 24px box the bubble glyph had, so the sentence "Pin a note or make an edit." does not move; it is destroyed with the first row. Scope: `src/panels/inspector/tab-annotations.ts`. Source: Phil, 2026-12-05. Checked by `test/changes-tab-cases.mjs`.

### Start screen

- App list: three parts in this order: **Running apps**, **Recent** (edited before, not running, newest first, 6 then **Show all**; the heading says it once, "Recent · Not running now", and the rows do not), and **Archived apps** with its count (closed on arrival, open or closed for the session, one **Restore** per row). Every row kind is one 36px row with one 60px trailing slot, so the port is one column: running and recent rows put **More** (⋯, 28px, inset 4px) at the slot's end, shown on hover and keyboard focus and always a Tab stop; archived rows put **Restore** there as a text button. An archived row says what is true of it now in one quiet word before the port (`.app-idle`), never in a line under its name: "Folder missing", or "Still running" when the app still answers on its port because an editor or dev server the screen did not start keeps it up (the archive cannot stop that one; the port beside it says where, so the word names no cause it cannot know), in the archived name's own ink. The word is there the moment the row lands in Archived: after a successful archive the screen asks the server for its lists again. The menu is the chrome's menu (16px corner, 6px in, 10px items), built from `ROW_ACTIONS`. **Archive app** (the tab menu's label too) acts at once with no confirmation; a toast at the bottom centre says "Archived {name}." with **Undo** (about 6 s, pauses on hover and focus, Escape dismisses, parts spaced 16 / 16 / 16 by ink as the editor's toast is), and a restore says "Restored {name}.". The UI says "app", never "prototype". Scope: `runtime/start-screen-page.mjs`, `runtime/start-screen-style.mjs`. Source: Roadmap phase 4a, 2026-11-26; this change's own choice, not reviewed by Phil. Checked by `test/start-screen-cases.mjs` and in pictures by `node tools/start-screen-shots.mjs`.
- Light and dark: the desk and the start screen follow the system's light or dark appearance with the chrome tokens' light column (desk: `DESK_LIGHT`). The editor follows the window it sits in while nobody chose a theme there: an agent's panel follows the agent's theme (the hello's `theme`, only once its ticket checks out), and a desk tab follows the desk's scheme (`designlayer-desk:theme`, posted when the frame says what it shows and when the Mac's appearance changes), so a light strip never sits over a dark editor. A press of the theme button is a choice for the surface it was made in, kept per surface (`designlayer:theme` for a browser tab, `designlayer:theme:desk`, `designlayer:theme:panel`), and it wins there from then on; following stores nothing. A plain browser tab opens on its own stored choice, else dark, as before. Until the desk speaks, a desk tab paints the Mac's appearance as its own frame reads it (the desk gives its frames `color-scheme: light dark`), never the browser tab's old choice, so a load on a light Mac does not flash dark. Where the host has said nothing, a panel keeps the browser tab's old choice. Scope: `runtime/start-screen-style.mjs`, `desktop/mac/shell-page.mjs`. Source: journey b, 2026-11-29; not reviewed by Phil. Checked by `desktop/mac/test/desk-cases.mjs`, `test/start-screen-cases.mjs` (ratios measured in both themes) and `test/agent-host-cases.mjs` (the per-surface choice, the desk's scheme, a refused panel's theme).
- Agents: the local CLI agents DesignLayer may start for **Send to agent** are one more section of the chooser, after the form and above the update notice: a disclosure, **Agents**, built as **Archived apps** is (the same control, caret and count; closed on arrival, open or closed for the session), its count in words, "{n} connected" in the count's style ("Agents 2 connected", "0 connected" when none), never a bare number that reads as agents found. The section shows when the server lists at least one agent of any state; no agents, a 404 or no answer: no section and no error. A row only for an agent the designer can act on, in the server's order: the archived rows' 36px outlined row, holding the name, one state word in the quiet label ink, and its button in the trailing slot (Disconnect's width, 80px, inset 4px), so the words and the buttons are each one column: **Connected** with **Disconnect**, **Not connected** with **Connect**. An agent not installed or needing its adapter gets no row, since it never changes from here; with no row at all the list is hidden and draws no box or gap. Under the list, 8px apart on the list's left edge, in this order: the error line, the adapter notes, one plain line for every agent not installed ("Not installed on this Mac: Antigravity, Gemini CLI." in the server's order, hidden when none), and the help line. While a connect's check runs (up to 15 s) the word is **Checking…**, the row is `aria-busy`, each button is described by its own state word (`aria-describedby`), one empty visually hidden `role="status"` node in the section says "Checking {Name}…" and then "{Name} connected." or "{Name} disconnected." (replaced, never added to; quiet on a failure, which the alert says), and the button keeps focus and its Tab stop but takes no second press (`aria-disabled`, never `disabled`); the answer patches the row in place, so focus stays; an answer that says the agent is gone (a 409) takes the row away and focus goes to the **Agents** control. A failed connect puts the server's sentence in the section's one error line (`.error`, `role="alert"`), replacing the last, and no answer says the page's "Lost contact with the editor…"; the line goes when its cause is gone: at the next press, when the section closes, when a read shows that agent in another state or not listed, and for lost contact when a read answers again, while a read that changes nothing about that agent leaves it. Disconnect acts at once, with no confirmation and no toast: Connect takes its place. Each agent that needs its adapter adds one note, "{Name} needs its adapter:" and the install command as selectable `code`; one help line closes the section ("DesignLayer starts a connected agent when you press Send to agent. Each send opens a new chat session."). A version shows only as the state word's `title`. No icon, chip, badge or colour for a state. The list is read again on opening and with the lists' focus and visibility refresh, which patches rows in place (adding or removing a row as states change), moves no focus, closes nothing, and leaves a checking row alone. Scope: `runtime/start-screen-page.mjs`, `runtime/start-screen-style.mjs`. Source: Phil, 2026-11-29: an option to connect local CLIs for the agent runs; this build's own choice of form, not reviewed by Phil. Checked by `test/start-screen-cases.mjs` (the "Agents: the page" cases) and in pictures by `node tools/start-screen-shots.mjs` (`*-agents-*.png`).
- Appearance: the accent color is the product's one setting, and it lives on the start screen only: a disclosure, **Appearance**, after **Agents** and built the same way (closed on arrival, open or closed for the session, shown on the chooser only), with the color's name where Agents shows its count. Inside is one row: the avatar (`point`, 28px, `idle` with the blink) at the start, the label **Accent color**, and at the row's end eight swatches in `ACCENT_COLORS` order. The swatches are one radio group: one tab stop, arrows move and select, and each name is the color's name. A swatch is a 28px target that holds an 18px disc; the chosen disc has a 2px ring in the text ink with a 2px gap in the card ground, and no check mark. A pick re-colors the page at once, is stored through `POST /api/appearance`, and then tells the desk (`designlayer-desk:accent`). A pointer pick plays `happy` once; an arrow pick re-colors without it (Avatar, Motion: never on a keyboard action). If the store refuses, the page goes back to the stored color, the avatar goes back to `idle`, and the toast says why. The editor has no setting of its own (AGENTS.md, The budget, limit 3). Source: Phil, 2026-12-05 ("provide a setting to let people change their color theme"). Checked by `test/start-screen-cases.mjs`.
- Accent on a page Node renders: `data-de-accent` on `<html>` (absent for indigo) and the avatar tones in its `style`, written at render so the first paint is in the color. The stylesheet re-declares the accent roles per accent for dark and light (`accentDeclarations`), so a change sets one attribute and one style, with no reload. Scope: the start screen and the Mac desk. Checked by `test/start-screen-cases.mjs` and `desktop/mac/test/desk-cases.mjs`.
- Waiting for an app: a 40px `point` avatar above the heading, its painted edge on the card's text axis, `think` while the page waits and `oops` once contact is lost; no pulsing dot beside the heading. Source: Phil, 2026-12-05. Checked by `test/start-screen-cases.mjs`.

### Mac app tab strip

- Tabs and windows work as Chrome's: drag a tab along the strip to reorder it, out of the strip for a window of its own, and onto another window's strip to merge it there; a window's only tab drags the whole window, which hangs below another window's strip while the tab can drop there; a tab's menu does the same without a drag. A tab pulled out of a window that fills the screen opens at four fifths of the screen, so the strip it came from stays in view. Scope: `desktop/mac/shell-page.mjs`. Source: Phil, 2026-10-20. Checked by `desktop/mac/test/desk-cases.mjs` ("several windows").
- Reordering follows Chrome's rule (`CalculateInsertionIndex`, `kHorizontalMoveThreshold`): a dragged tab takes the slot whose resting place is nearest its left edge, so a neighbour steps aside as soon as the tab covers half of it, never only when the tab's middle passes the neighbour's middle; and it takes a new slot only after the pointer has moved more than 16px since the last one (scaled by tab width against 216px, at least 4px), so the row does not jitter. Scope: Mac app tab strip. Source: Phil, 2026-10-21 ("not as sensitive as the one in Chrome"). Checked by `desktop/mac/test/desk-cases.mjs`.
- Tab size: a tab is as wide as its whole name needs, so every name shows in full while the strip has room; short of room the widest tabs give way, down to equal widths and on to 72px. Scope: Mac app tab strip. Source: Phil, 2026-10-21 ("show the full tab name when there is space"). A tab shows no ⌘ number; ⌘1–9 still select tabs (Phil, 2026-10-21: "keep it clean"). Checked by `desktop/mac/test/desk-cases.mjs`.
- Tab shape follows Chrome (`horizontal_tab_style_views.cc`): the active tab's body has 8px top corners and runs into the strip's bottom edge with two 8px concave feet; a hovered tab gets a detached 8px pill; a 2px by 16px separator sits between tabs and hides beside any tab with a fill. Scope: Mac app tab strip. Source: Phil, 2026-10-20 ("the same visual design as the tabs in Chrome").
- Closing under the pointer: after a click on a tab's close button, the tabs keep their widths while the pointer stays on the strip. The tab after the closed one takes its width and its place, so its close button is under the pointer; closing the last tab shares its width out among the rest. The tabs take their own widths again when the pointer leaves the strip. Scope: Mac app tab strip. Source: Phil, 2026-10-20 (Chrome's tab closing mode). Checked by `desktop/mac/test/desk-cases.mjs`.
- Home's tab has no close mark; its menu, ⌘W and a middle click close it. Scope: Mac app tab strip. Source: journey b, 2026-11-29; not reviewed by Phil. Checked by `desktop/mac/test/desk-cases.mjs`.
- Tab names: an app's tab can be renamed in place (double-click, F2, or **Rename app…** in its menu); Enter or blur saves, Escape cancels, empty or **Use folder name** resets. The name is keyed by the app (project folder and app port) and kept by the desk, never written into the project, so every tab and window for that app shows it. Every DesignLayer surface that names the app shows it and falls back to the folder, because worktrees of one repository share a folder name ("ui" four times): the start screen's app row, its "Picked … for you" sentence and its editor card; the editor's header and app menu, which follow a rename at once (`designlayer-desk:name`); and the brief's App line and the `app` the agent receives. The editor still reports its folder name to the desk (`config.app.name`), so **Use folder name** can go back to it. Home is not renamable. Scope: Mac app tab strip, start screen and editor. Source: Phil, 2026-10-21; start screen, Phil, 2026-11-24 ("the branches names are still not updating in the Design Layer"); editor and agent, Phil, 2026-11-24 ("if I rename a tab, it should also rename the prototype itself"; he chose everywhere in DesignLayer, with the prototype's files untouched). Checked by `desktop/mac/test/desk-cases.mjs`, `test/start-screen-cases.mjs`, `test/mac-app-cases.mjs`, `test/app-chooser-cases.mjs` and `test/mcp-handoff-cases.mjs`.
- Stopped and archived tabs: a tab whose app stopped has a muted, struck-through name (`.tab.dead`); a tab whose app is archived has a muted name and no strike (`.tab.archived`), because it was put away on purpose and nothing is broken. Both use `--ink-3`. Scope: Mac app tab strip. Source: roadmap O7, 2026-11-27; this change's own choice, not reviewed by Phil. Checked by `desktop/mac/test/desk-cases.mjs` ("an archived tab is muted and not struck").
- A tab follows a dev server that moved: when a stopped tab's port answers nothing and its own folder answers on exactly one other port (or the only new app of its package name, with no other stale tab of that name), the tab takes the new port, keeps its given name, loads there, and a toast says "{name} moved to localhost:{port}." (with the period every desk toast ends with). A package name alone never moves a tab (`runtime/port-rebind.mjs`). Scope: Mac app tab strip. Source: roadmap 4.2, 2026-11-27; not reviewed by Phil. Checked by `test/port-rebind-cases.mjs` and `desktop/mac/test/desk-cases.mjs`.
- Tab tooltip: the localhost address of what the tab shows; the tab's name above it only when the tab cuts the name short. Scope: Mac app tab strip. Source: Phil, 2026-10-20. Checked by `desktop/mac/test/desk-cases.mjs`.
- Copy address: first in every tab's menu, Home's included. It copies the page the tab shows at the tip's address, port included (`http://localhost:4099/p/…`), never the editor's port; Home copies the start screen's. A toast names what was copied. A tab with no known address keeps the item, disabled. Scope: Mac app tab strip. Source: Phil, 2026-11-23 ("an action to copy the address, including the port number"). Checked by `desktop/mac/test/desk-cases.mjs`.
- A stopped tab (its editor ended, drawn struck through) that knows its app starts that app's editor again when the person selects it, presses Reload, or opens the window on it, and loads it once it is up; never because a neighbour closed (Stop on Home, then closing Home, leaves it stopped). Meanwhile its sheet says **Starting…**; while the app is not running, **{name} is not running** with "Start the app on {address}, and this tab loads it.", asked again every poll; another folder's app or editor on the port is never taken over (**Another app is on {address}**); a failed start is asked again by Reload or by selecting the tab. An editor already open in another tab is shown there, and the stopped tab closes. Scope: `desktop/mac/shell-page.mjs`, `desktop/mac/desk-server.mjs`. Source: Phil, 2026-11-11 ("If I refresh and the tab uses the same port, it should just load the prototype that was restarted"). Checked by `desktop/mac/test/desk-cases.mjs`.
- Archive: **Archive app** in an app's tab menu, after **Rename app…** / **Use folder name**, and before the first separator. It acts at once, without confirmation. It closes every tab of the app in every window (a window left empty shows Home) and shows a toast "Archived {name}." with **Undo**, which restores the app and puts the tab back where it was, on its page. When the app still answers on its port because something Home did not start keeps it up, the same toast adds "Its dev server still runs on localhost:{port}." (the subject is the dev server, so it does not read as the archive failing; the start screen's archive answer carries `running`, and leaves it null, unknown, when its scan takes longer than 800 ms, so the archive never waits for a full port scan). The desk waits up to 10 s for that answer; when Home took the ask and did not answer in time, the toast says "Home did not answer in time. Check Home to see whether {name} is archived.", never "Could not archive", and the next list settles the tab. When Home refused or broke the connection it never took the ask, and the toast says "Home is not answering yet. Try again in a moment." An app archived on Home closes its tabs too, and Home follows an archive, Undo, restore or rename done in the desk without a reload: the desk posts `designlayer-desk:apps` to its Home tabs (in every window), and Home asks for its lists again, also when its frame takes focus or becomes visible, at most every 1.5 s, never under an open row menu or rename field. A tab of an archived app is never started again by itself: its sheet says "{name} is archived" with one **Restore**. Home's row menu offers **Rename app…** in the Mac app only (names live in the desk), an inline field that writes the same name store as the tab's rename, and **Archive app** under the same label as the tab menu. A desk toast with an action follows the editor's rhythm (16 / 16 / 16 by ink), pauses on hover and focus, and Escape dismisses it. Only one toast shows in the window: the desk and the Home tab in front (no other Home tab) tell each other when they show one (`designlayer-desk:toast`, with `shownAt` and whether it has an action), and one stays: the one with an action when only one has it, so a newer plain toast never drops an Undo, else the newer. The plain one an Undo beat waits and shows when the Undo goes; the winner answers once, so two messages that crossed never leave the window with no toast. Each side holds its plain toasts for the other's Undo only while that Undo is the one on screen: an Undo that goes always says so ("gone"), also when a newer toast replaced it or its page unloads, a side's own new Undo drops the hold, and a hold ends by itself after 15 s, so no toast waits behind an Undo already gone. `shownAt` is the wall clock (`Date.now()`), which every frame shares; a frame's monotonic clock stops while the Mac sleeps. Its paint is Home's toast paint: `bg-raised`, the 16px corner, no border, the popover shadow, the action in `accent-text` at the value weight. The sheet's **Restore** (and the offline page's **Try again**) is Home's primary button in paint: `accent-surface-text`, hover `accent-surface-text-hover`, white text at 4.97:1 and 6.1:1; never the desk's old `#0c8ce9` (3.5:1). The desk takes these from `dist/tokens.mjs` with the tokens' own values standing in when it is not built. Scope: `desktop/mac/shell-page.mjs`, `desktop/mac/desk-server.mjs`, `runtime/start-screen-page.mjs`. Source: Roadmap phase 4a, 2026-11-26; this change's own choice, not reviewed by Phil. Checked by `desktop/mac/test/desk-cases.mjs` ("archiving an app", and the token paint with every ratio measured from the page's own stylesheet) and in pictures by `node tools/desk-shots.mjs`.
- The Electron window draws the same strip in its title bar as the Chrome app, with no chrome of its own: the title-bar overlay is 38px high (the strip's height), the traffic lights sit at 13px, 12px, centered in it, and no menu item takes a key the strip uses (⌘W, ⌘T, ⌘1–9; Close Window is ⇧⌘W). Scope: Mac app, Electron window. Source: the build lead, 2026-11-29, measured on a Mac runner (title-bar area from x 86, 38 high); not reviewed by Phil. Checked by `desktop/mac/test/electron-cases.mjs`.
- Removed at Phil's request, do not add back without asking: the dashed "suggested" tab for a running editor with no tab (Home lists every running editor), and the green-dot editor count in the title bar. Source: Phil, 2026-10-20. Checked by `desktop/mac/test/desk-cases.mjs`.
- Launch: the boot sheet shows the avatar (`point`, 160px) in place of the mark and the spinner. The app's first window on a fresh launch (no `?window=`) plays `greet`, then `think` while it waits; a sentence that something is wrong shows `oops`, held; an archived tab shows `idle`. The avatar and the heading hold one place in every state; the sentence, command and button grow below. The launch is seen: in that first window the sheet stays until 900ms after the page starts (`GREET_HOLD_MS` in `desktop/mac/shell-page.mjs`), long enough for the avatar to arrive (520ms), blink twice (by 780ms) and look at the person, then fades out in the exit timing (150ms, `easeExit`), inert while it fades. The hold gives way: frames load under it at once, the strip works during it, a press, a key or a scroll ends it at once with no fade, a newer state wins, and `hidden` is set when the fade ends. Focus stays in the desk page while the hold lasts, with an editor in front too: an editor's frame keeps its own keys, so a key typed in it acted in an editor nobody could see and did not end the hold. When the hold ends, by its clock or by input, focus goes to the editor in front at once (after a press, once the press has landed); the key that ended it still reaches the editor through the desk's relay, and a tab key (⌘1–9, ⌘T, ⌘W) shows its tab at once. This is the one place the avatar is shown before the product (Avatar, Motion). Phil asked for it; with no hold the sheet leaves about 0.2s after first paint and the avatar is not seen. An audit rated a hold of 1100ms as a delay of every launch, so keep it at a second or less, in the first window only, and ended by any input; `GREET_HOLD_MS = 0` removes it. A reload, a window from File › New Window (it ends the greeting and the hold when it learns it is not the first window, 150ms in; its sheet leaves at once, and only the swap to `think` waits for a running arrival to end, so the body is not cut off mid-growth), a later sheet and reduced motion have no greeting, hold or fade. Without `dist/avatar.mjs` the mark and the spinner stay. Scope: `desktop/mac/shell-page.mjs`. Source: Phil, 2026-12-05 ("have some animation when launching the app to have some cool hero moments"). Checked by `desktop/mac/test/desk-cases.mjs` ("the launch").
- Offline page: the avatar (`point`, 96px, `oops`, held, live) above "Can’t connect", in the stored accent, as a `data:` URL under 200,000 characters. Checked by `desktop/mac/test/desk-cases.mjs`.
- The desk's accent: the page is rendered in the stored accent. A pick comes only from a Home tab on the start screen's origin; the desk applies it with no reload, tells every frame and every other window, never echoes it and never stores it, and each frame hears the accent when it loads. Checked by `desktop/mac/test/desk-cases.mjs` ("the accent color").

## Iteration Guide

1. Load the `capture-design-rule` skill when Phil states a rule or repeats a
   correction.
2. A value change (color, radius, size, type) goes in `src/core/tokens.ts`
   first, then into the frontmatter here with the same value.
3. A constraint ("never", "only") goes under Do's and Don'ts as one line:
   property, value, scope, source (who, date), and its check. Edit an older line
   in place instead of adding a second one.
4. Run `npx -y @google/design.md lint DESIGN.md`. Keep 0 errors and no
   broken-ref or contrast warnings.
5. Run `node test/design-md-cases.mjs`: it fails when a frontmatter value
   differs from `tokens.ts` or has no row in its mapping table. A new token
   gets a row there. Then run `npm run build && npm test`.

## Known Gaps

- The format holds one theme per token. The dark theme is unprefixed; the
  light theme uses `light-` tokens and `-light` component variants. Light
  roles that equal a dark-theme literal (white `on-primary`, `focus-core`) are
  not repeated.
- Light roles built from ink washes (`textMuted` 80%, `textDisabled` 64%,
  `borderStrong` 26%, `borderInteractive` 48%, `hairline` 7%) and the light
  `rowSelectedMuted` mix stay in `tokens.ts` only.
- Scrollbar thumbs (`src/core/tokens.ts:218-219`) stay in source only; they
  serve one surface.
- Components list only properties the source states. Text weight for
  buttons, fields and headers, and the modal's fill, are set per stylesheet in
  `src/core/css/` and are not tokens here.
- Font stacks are copied with their quotes; YAML single quotes wrap them.
- Shadows, motion and icon strokes have no token group in the format; they live
  in prose above with their source lines.
- Lint reports ten orphaned-token warnings, all expected: `primary-halo`,
  `selection`, `border`, `border-strong`, `border-interactive`, `hairline`,
  `focus-core`, `focus-halo` and `scrim` are rings, outlines, washes and veils,
  and the format's component properties have no border, outline or overlay
  slot to reference them from. `ink-muted` (secondary ink) has no single
  component in the source to pin it to.
- `button-danger-ghost-hover` sets only its wash: the wash is translucent and
  the linter does not composite it over the ground, so pairing it with
  `danger` ink reads as 1:1. On screen the ink sits on `surface` under a 14%
  wash (see `status-danger` for the ink's contrast).
