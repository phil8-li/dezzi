/**
 * The start screen's stylesheet, kept out of the page module so both stay
 * readable and under the file limit.
 *
 * Every colour, radius, shadow, face and curve is lifted from the vendored
 * chrome tokens into custom properties once, at the top, so the rules below are
 * plain CSS instead of a template literal with an interpolation on every line.
 * Nothing here may name a colour directly: the start screen is the same chrome
 * as the editor it launches, and it has to stay that way when the rung moves.
 *
 * `dist/` is gitignored and built by `prepare`, so the tokens module is always
 * there in an install — but a source checkout that was never built would
 * otherwise fail with a bare module-resolution error naming a path the reader
 * has no reason to recognise. This is the one place the bundle is loaded, so
 * this is the one place that has to say what to do about it.
 */

let tokens, themeDeclarations, accentDeclarations, ACCENT_COLORS, DEFAULT_ACCENT, isAccentId, accentHex, avatarToneDeclarations
try {
  ;({ tokens, themeDeclarations, accentDeclarations, ACCENT_COLORS, DEFAULT_ACCENT, isAccentId, accentHex, avatarToneDeclarations } =
    await import("../dist/tokens.mjs"))
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error
  throw new Error("designlayer: the token bundle is missing — run `npm run build` in the package")
}

/*
 * The avatar is built by the same `npm run build`, and a page with half its
 * pieces is worse than a page that says what to run, so it fails the same way.
 */
let avatar
try {
  avatar = await import("../dist/avatar.mjs")
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error
  throw new Error("designlayer: the avatar bundle is missing — run `npm run build` in the package")
}

// The page module builds its swatches and its avatars from these, so the
// bundles are loaded in one place.
export { ACCENT_COLORS, DEFAULT_ACCENT, isAccentId, accentHex, avatarToneDeclarations, avatar }

const { color, radius, shadow, font, type, ease, duration, cornerShape } = tokens

/*
 * The screen follows the Mac's appearance. Every alias below names a chrome
 * token, `var(--de-color-…, <dark value>)`, so dark is what paints when
 * nothing says otherwise; on a light system the chrome's own light column
 * (src/core/tokens.ts, the editor's light theme, with its measured ratios) is
 * declared under the aliases and every rule follows. The editor keeps its own
 * toggle: it is a frame around someone else's app, and this screen is not.
 */
function lightTheme() {
  if (typeof themeDeclarations !== "function") return ""
  return `
@media (prefers-color-scheme: light) {
  :root {
    color-scheme: light;
${themeDeclarations("light", "    ")}
  }
}`
}

/*
 * The person's accent color, chosen under Appearance. The aliases above
 * read the chrome's roles through `var(--de-color-…)`, so re-declaring the
 * accent roles on `:root` re-colors every rule that uses the accent, and a
 * pick changes one attribute rather than reloading. Indigo is the palette
 * itself and has no rule. An attribute out-ranks the plain `:root` of the
 * light block, so each accent's light roles sit in the same media query,
 * after its dark ones.
 */
function accentThemes() {
  const others = ACCENT_COLORS.filter(({ id }) => id !== DEFAULT_ACCENT)
  const rule = (id, theme, indent) => `${indent}:root[data-de-accent="${id}"] {\n${accentDeclarations(id, theme, indent + "  ")}\n${indent}}`
  return `
${others.map(({ id }) => rule(id, "dark", "")).join("\n")}
@media (prefers-color-scheme: light) {
${others.map(({ id }) => rule(id, "light", "  ")).join("\n")}
}`
}

export function startScreenStyle() {
  return `
:root {
  color-scheme: light dark;
  --bg: ${color.bg};
  --bg-sunken: ${color.bgSunken};
  --border: ${color.border};
  --border-interactive: ${color.borderInteractive};
  --text: ${color.text};
  --text-muted: ${color.textMuted};
  --text-dim: ${color.textDim};
  --accent: ${color.accent};
  /* The accent rung measured for text on a panel ground: the toast's Undo. */
  --accent-text: ${color.accentText};
  /*
   * The TEXT rung of the accent fill: the button carries a word, so it owes
   * 4.5:1 rather than the 3:1 a glyph owes. With the kit's indigo one rung
   * already clears both (white on it is 4.97:1 dark, 6.7:1 light), but the
   * page asks for the text role by name so it stays right if the rungs split.
   */
  --accent-surface: ${color.accentSurfaceText};
  --accent-surface-hover: ${color.accentSurfaceTextHover};
  --on-accent: ${color.onAccent};
  --field: ${color.field};
  --field-hover: ${color.fieldHover};
  --row-selected: ${color.rowSelected};
  --danger: ${color.danger};
  --bg-hover: ${color.bgHover};
  /* The menu and the toast float over the card, a step up from it. */
  --bg-raised: ${color.bgRaised};
  --bg-raised-hover: ${color.bgRaisedHover};
  --text-disabled: ${color.textDisabled};
  --shadow-popover: ${shadow.popover};
  /*
   * The kit's radius ladder, by role. Fields and the buttons beside them
   * share ONE corner, 12 — the same proportion the editor's 8px controls keep
   * at 24px tall; the kit's 16/14 are pills at 32–40px and made the buttons
   * rounder than the fields next to them. Cards take the card rung (16) and
   * list rows the row-highlight rung (12).
   */
  --radius-field: ${radius.lg};
  --radius-button: var(--radius-field);
  --radius-row: ${radius.lg};
  --radius-card: ${radius["3xl"]};
  /* A menu and its items, concentric: 16 outside, 6 in, 10 on an item. The
     More button in a 12px row, inset 4, takes the 8 rung the same way. */
  --radius-menu: ${radius["3xl"]};
  --radius-menu-item: ${radius.md};
  --radius-inset: ${radius.sm};
  --corner: ${cornerShape};
  --shadow: ${shadow.float};
  --font: ${font.ui};
  --mono: ${font.mono};
  --ease: ${ease};
  /* The kit's hover tween, for every wash, press and colour change. Out of the
     same bundle as the chrome, so this page and the editor it is about to open
     keep one clock. */
  --hover: ${duration.hover};
  --weight-body: ${type.weightBody};
  --weight-value: ${type.weightValue};
  --weight-section: ${type.weightSection};
  --weight-title: ${type.weightTitle};
  --tracking-eyebrow: ${type.trackingEyebrow};

  /*
   * The token type scale is the editor's density — the kit's caption and badge
   * roles — because it was cut for a 240px docked panel. This card is the full
   * window and its field is the primary control of the whole product, so it
   * carries the kit's PRODUCT roles: body-sm (14) is the UI workhorse and body
   * (16) the lede and the address field, which is also the size iOS will not
   * zoom a field at. The label rung is still the token's caption size, which is
   * what keeps the two surfaces related. The tokens carry no body-sm/body
   * sizes, so the two kit values are written here.
   *
   * (It read "11/10/9" until this pass, which is what the ramp was two moves
   * ago. A comment describing a scale by its numbers is a comment that goes
   * stale every time the scale moves, so the one number this block actually
   * depends on is interpolated below rather than written out.)
   */
  --size-label: ${type.body};
  --size-body: 14px;
  --size-lede: 16px;
  --size-url: 16px;

  /*
   * ONE CONTROL HEIGHT, for every box on the card: the two fields, the script
   * select, the app rows and every button. The primary used to be 40 and
   * the ghost 32, so Continue and its neighbour sat side by side at two heights
   * with their text on two baselines.
   */
  --control-height: 36px;

  /*
   * The leading, from the same token block as the chrome's.
   *
   * These were literals in the rules below — a \`/1.5\` inside \`body\`'s \`font\`
   * shorthand and nothing anywhere else, so every other line of text on this
   * screen was leaded by inheritance and nobody could say from what. The chrome
   * grew named leading roles in this pass; the start screen takes them for the
   * same reason it takes the colours, which is that the two surfaces are one
   * product and only one of them should get to decide what "body leading" is.
   */
  --leading-row: ${type.leadingRow};
  --leading-body: ${type.leadingBody};
}

*, *::before, *::after { box-sizing: border-box; }
/* Every corner is the kit's squircle; a true circle opts back out (\`.pulse\`). */
@supports (corner-shape: round) {
  *, *::before, *::after { corner-shape: var(--corner); }
  .pulse, .swatch, .swatch::before { corner-shape: round; }
}
[hidden] { display: none !important; }
${lightTheme()}
${accentThemes()}

/*
 * THE CARD MOVED DOWN A RUNG, AND EVERY INK ON IT GOT LEGIBLE.
 *
 * It used to be \`bg-raised\` on a \`bg\` page — the lightest ground in the chrome
 * carrying inks that were every one of them tuned against the darkest. The
 * consequences all measured as failures on the same surface: the error text a
 * stuck user has to read came out at 3.83:1 against the 4.5:1 it owes, every
 * control boundary at 2.53:1 against the 3:1 1.4.11 asks of a component edge,
 * and an app row's own fill at 1.15:1 — a box you cannot see is not a box.
 *
 * Dropping the page to \`bg-sunken\` and the card to \`bg\` keeps the same step
 * between them, in the same direction, and moves every one of those pairs onto
 * the ground it was designed for: danger 6.04:1, boundaries 3.07:1, rows
 * 1.37:1. Nothing was retinted to get there. The elevation is unchanged because
 * it was never the background doing that work — \`shadow.float\` below is, which
 * is what \`better-ui\` means by shadows for elevation and borders for structure.
 */
body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 16px;
  background: var(--bg-sunken);
  color: var(--text);
  font: var(--weight-body) var(--size-body)/var(--leading-body) var(--font);
  /*
   * BOTH smoothing properties, and both figures — the three root-level
   * typographic decisions, matching what \`css/base.ts\` now declares on the
   * editor's own root.
   *
   * \`-moz-osx-font-smoothing\` was missing, which is the half Firefox reads. On
   * macOS that left this screen subpixel-antialiased and a visible notch
   * heavier than the editor it launches, in the one browser where the two
   * surfaces are most likely to be compared: the start screen opens in the
   * default browser and the editor opens in whatever the user was already in.
   *
   * Tabular figures for the port column in the app list. Three dev servers up
   * is three \`:3000\`-shaped numbers that should line up as a column and did
   * not, because the rows are a flex list and proportional digits gave each one
   * its own width.
   */
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  font-variant-numeric: tabular-nums;
  /* No long-form text here either — the longest run is the two-line folder
     hint — so the orphan-killer is worth one inherited declaration. See the
     same argument, at length, in \`css/base.ts\`. */
  text-wrap: pretty;
}
/* The UA's \`font\` shorthand resets \`font-variant\` on a form control, so the
   figures above do not reach the two text fields or the script select without
   this. Same rule, same reason, as the one in \`css/base.ts\`. */
:where(input, textarea, select, button) { font-variant-numeric: inherit; }

.card {
  width: min(100%, 496px);
  padding: 24px;
  display: flex;
  flex-direction: column;
  /*
   * The card is the container the form measures itself against, not the window.
   *
   * Its width is \`min(100%, 496px)\`, so at every viewport above ~530px the form
   * has exactly 448px to work with and the window's size tells it nothing. A
   * media query here would break the two-column field rows at a viewport width
   * that has no relationship to the width they actually stop fitting at. See
   * the \`@container\` at the foot of this sheet.
   */
  container-type: inline-size;
  /*
   * The rhythm is the hierarchy, and a uniform gap is the absence of one.
   *
   * \`form { display: contents }\` flattens the sections into this column, so
   * every one of them used to sit 20px from its neighbour: the header, the app
   * list, the two fields, the script row and the button, six things of equal
   * weight in one stack. Nothing in the spacing said which of them was the task.
   *
   * 28px is the between-GROUPS step, and there are now exactly three groups in
   * this column: the running apps, the description of an app, and the action.
   * \`.fields\` below holds the within-group one at 12px, which is past the 2x
   * ratio \`better-layout\` asks for before grouping reads as grouping rather
   * than as noise.
   */
  gap: 28px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow);
  /* The rows' menu is placed against the card, never inside a list that scrolls. */
  position: relative;
}

/*
 * THE h1 OF WHICHEVER FACE IS UP: "Choose an app to edit", or "Continue
 * editing <app>?" over an editor that is already running.
 *
 * It replaces a mono \`designlayer\` wordmark that named the product and asked
 * nothing. The lede rung at title weight, which is what the app's name wore
 * under that wordmark, and it stays the top step: \`.progress\`, the waiting
 * face's heading, shares the size and never outranks it. \`--size-url\` is the
 * only rung above and it belongs to a field — iOS Safari zooms one set below
 * 16px — so a heading does not borrow it.
 *
 * \`balance\` rather than the inherited \`pretty\`: a long package name in the
 * question wraps evenly instead of 52/12.
 */
.title {
  margin: 0;
  font-size: var(--size-lede);
  font-weight: var(--weight-title);
  text-wrap: balance;
}

form { display: contents; }
.section { display: flex; flex-direction: column; gap: 8px; }
/* Focused after a Stop takes the control that had focus with it; a heading
   that took focus should not draw a ring as if it were a control. */
.title:focus { outline: none; }

/*
 * ONE ENTRY PER RUNNING EDITOR. The name and where it lives read as one fact,
 * so they sit tighter than the section's rhythm; the entry's two actions sit
 * at its trailing edge and wrap under the text when the card is narrow.
 */
.editors {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 306px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.editor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.editor-text { flex: 1 1 12rem; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.editor-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-value); }
.editor-actions { flex: none; display: flex; align-items: center; gap: 8px; }
.editor-starting {
  display: inline-flex;
  align-items: center;
  height: var(--control-height);
  font-size: var(--size-label);
  color: var(--text-muted);
}
/*
 * SENTENCE CASE, LIKE EVERY OTHER FIELD LABEL IN THE PRODUCT.
 *
 * This was \`text-transform: uppercase\` with tracking, which set the two labels
 * on this card as APP ADDRESS and CODE FOLDER — while a field label in the
 * inspector, twenty seconds later in the same session, reads "Font weight".
 * One product, two conventions, and the one a person meets first was not the
 * convention.
 *
 * Uppercase is a rank, and it was being spent on the wrong thing. These labels
 * are not a tier above the fields they name; they ARE the names of the fields.
 * The rank they do need is already carried by \`weight-section\` and
 * \`text-dim\` — the same pair the inspector uses — so dropping the transform
 * removes nothing but the shouting.
 *
 * The tracking goes with it rather than separately: 0.03em is there to keep
 * uppercase from setting too tight, and on lower case it only loosens words
 * that never needed it.
 *
 * \`.or\` below keeps both, and that is not an inconsistency. It is a separator
 * standing between two answers rather than a name attached to one, so it is a
 * different rank doing a different job — and at two letters the tracking is
 * what keeps it from reading as a typo.
 */
.label {
  margin: 0;
  font-size: var(--size-label);
  font-weight: var(--weight-section);
  color: var(--text-dim);
}

/*
 * THE TWO WAYS IN, AND THE RULE THAT SAYS THEY ARE ALTERNATIVES.
 *
 * Both of these are off by default and come on with \`.has-apps\`, which the
 * page sets the moment the scan returns rows. The reasoning is in the document
 * beside the form: a heading reading "Running apps" over an empty box, and an
 * "or" offering an alternative to nothing, are two pieces of furniture that
 * only make sense when there is something to choose between. On a cold boot
 * they are not muted or emptied, they are gone, and the fields are simply what
 * the card is.
 *
 * \`.or\` is a separator line, which \`better-layout\` ranks last of the three
 * grouping tools and allows "only where space alone can't carry the structure".
 * This is that case: 28px of space says the list and the fields are different
 * groups, and cannot say they are two answers to one question rather than two
 * steps of one task. The word does that; the hairline is what stops the word
 * reading as a heading.
 */
#apps-label, .or { display: none; }
.has-apps #apps-label { display: block; }
.has-apps .or { display: flex; }
.or {
  margin: 0;
  align-items: center;
  gap: 12px;
  font-size: var(--size-label);
  font-weight: var(--weight-section);
  /* The kit's eyebrow: caption strong, uppercase, 0.08em. */
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
  color: var(--text-dim);
}
.or::after { content: ""; flex: 1; height: 1px; background: var(--border); }

/*
 * THE SECOND ANSWER, AS ONE SHORT FORM RATHER THAN TWO STANZAS.
 *
 * Every field used to be a \`.section\`: a label, a box, and a paragraph of help
 * under it, stacked — so the two answers the editor needs took eight elements
 * and five lines of prose down the middle of the card. As rows of one grid they
 * take two lines and two shared edges, and the labels sit beside the boxes
 * where the eye tracking down the field column never has to cross them.
 *
 * 12px between rows against the card's 28px between groups is the 2x-plus the
 * grouping rules ask for, and 6px inside a row against that 12px is the same
 * ratio one level down.
 */
.fields { display: flex; flex-direction: column; gap: 12px; }
.field {
  display: grid;
  grid-template-columns: 8.5rem minmax(0, 1fr);
  align-items: center;
  gap: 6px 12px;
}
.field > .label { grid-column: 1; }
.field > input, .field > select { grid-column: 2; }
/*
 * The sentences under a row run the full width, not the field's column.
 *
 * Both of them are about a path, and a path is the longest string on the
 * screen: confined to the 300px the field column leaves, the Finder how-to
 * wrapped to two lines and a refusal naming an app wrapped to two more — four
 * ragged lines under one box, which is the shape this pass exists to stop. At
 * the card's width each is one line.
 *
 * It does not invent an edge to do it. The card's leading edge already carries
 * the title, the labels, the list and the button, so a caption on it is on
 * the sheet's primary alignment rather than off on its own.
 */
.field > .note, .field > .error { grid-column: 1 / -1; }
/*
 * EVERY SENTENCE ON THIS SCREEN CAN CONTAIN A PATH, AND A PATH DOES NOT WRAP.
 *
 * Found by rendering the card against worst-case content rather than by
 * reading it. \`#hint\` prints \`~/Projects/…\` and \`#folder-help\` prints
 * \`package.json\`; at 320px a deep path escaped the card AND the window, and
 * the page grew a horizontal scrollbar. A 60-character title with no spaces did
 * the same to \`#apps-note\`, which broke after the single word "Picked" and
 * left a one-word line above a 60-character run.
 *
 * \`overflow-wrap: break-word\` is the narrow tool for exactly this: it leaves
 * ordinary prose alone and breaks only a word that cannot otherwise fit. The
 * alternative, truncating, is wrong here — these sentences exist to tell a
 * stuck user what to do, and the part that would be cut is the path.
 *
 * \`text-wrap: pretty\` on top, so the sentences that DO fit do not strand a
 * single short word on their last line. Both are cheap and neither changes the
 * common case.
 */
.note, .error {
  margin: 0;
  font-size: var(--size-label);
  overflow-wrap: break-word;
  text-wrap: pretty;
}
.note { color: var(--text-muted); }
.error { color: var(--danger); }

/*
 * ONE BOX, TWICE — and they were two different boxes before this pass.
 *
 * The address field was 12/14 padded with a 12px radius and the path field 7/10
 * with an 8px one, which nobody notices while they are a stanza apart and
 * everybody notices when they are two rows of the same grid: unequal heights
 * and unequal corners on a two-row form is the kind of stray edge that reads as
 * noise without being nameable. The type still differs, because the strings do
 * — see \`.path\` below.
 */
#url, .path {
  width: 100%;
  /* The kit's 36px field: a fixed height rather than padding around a line
     box, so the two boxes and the select are the same height whatever face
     and size each one's string is set in. */
  height: var(--control-height);
  padding: 0 12px;
  color: var(--text);
  background: var(--field);
  border: 1px solid var(--border-interactive);
  border-radius: var(--radius-field);
  transition: border-color var(--hover) var(--ease), background-color var(--hover) var(--ease);
}
#url { font: var(--weight-value) var(--size-url) var(--mono); }
#url::placeholder, .path::placeholder { color: var(--text-dim); }
@media (hover: hover) and (pointer: fine) {
  #url:hover, .path:hover { background: var(--field-hover); }
}

:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
/*
 * Buttons take the kit's action focus instead: the edge in the accent and a
 * 3px halo of it at 30%. Drawn with \`outline\` for the edge, so the fill-only
 * primary has one too.
 */
button:focus-visible, a.primary:focus-visible, .app:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 0;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 30%, transparent);
}
/*
 * \`:focus-visible\`, and the ring is KEPT.
 *
 * Both fields used to say \`:focus { border-color: var(--accent); outline: none }\`
 * — more specific than the rule above it, so it won, and the entire keyboard
 * indicator on the two most important controls on the screen was a 1px hairline
 * changing hue. That is not an equivalent replacement for a 2px ring, and
 * \`#url\` carries \`autofocus\`, so the bare \`:focus\` also spent the accent on
 * every mouse user the instant the page loaded.
 *
 * The kit's field focus is the edge taking the accent; the ring stays on top
 * of it here because these are the two controls the whole screen is for.
 */
#url:focus-visible, .path:focus-visible { border-color: var(--accent); }

/*
 * No reserved height. Most machines run one dev server, and a list sized for
 * two left a hole under it that read as a rendering fault rather than as room.
 * The note below carries the empty case, so the list can simply not be there.
 */
/*
 * THE LIST SCROLLS PAST A HANDFUL, and it had no ceiling at all.
 *
 * Rendered against twenty running dev servers the card came out 1,327px tall
 * with no scroll region anywhere — so the two fields and the button, which is
 * the entire task, were pushed off the bottom of a normal window by a list that
 * is only a shortcut to filling them in.
 *
 * The ceiling is in rows rather than pixels, because a row is the unit a reader
 * counts in: about seven and a half, so the half-row showing at the fold is
 * itself the cue that there is more. That is the same trick the layout guidance
 * calls letting the next item peek past the scroll edge, and it is why this is
 * not a round number.
 *
 * \`overscroll-behavior: contain\` so a wheel that reaches the end of the list
 * does not carry on and scroll the card out from under the pointer.
 */
.apps {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 306px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.apps:empty { display: none; }
.app {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--control-height);
  padding: 0 12px;
  /* The one physical property this stylesheet had. Logical, so a mirrored
     locale moves the label to the edge the reading starts at. */
  text-align: start;
  font: inherit;
  /* The row rung of the leading scale, which the chrome's own list rows take.
     A row is one line by construction — \`.app-name\` clips rather than wraps —
     so body leading only pads it. */
  line-height: var(--leading-row);
  color: var(--text);
  background: var(--field);
  /* At rest, and visible: a row with a transparent edge on a near-matching fill
     is a control that does not read as one. 3.07:1 on the card. */
  border: 1px solid var(--border-interactive);
  border-radius: var(--radius-row);
  cursor: pointer;
  transition: background-color var(--hover) var(--ease), border-color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .app:hover { background: var(--field-hover); }
}
/*
 * CHOSEN, SAID THREE WAYS, BECAUSE IT USED TO BE SAID ZERO.
 *
 * The old rule was \`background: var(--row-selected); border-color:
 * var(--accent-soft)\` and it communicated nothing at all. The fill is 1.44:1
 * off an unchosen row — under the 3:1 a state indicator owes — and the two
 * tokens resolved to the same value, so the border it drew was invisible
 * against the fill it drew it on. A user with three dev servers up
 * could not see which one the big blue button was about to proxy.
 *
 * So: the accent edge off the chosen fill, the accent bar down the
 * leading edge, and \`.app-check\` below, which is a glyph rather than a colour
 * and is therefore the half that survives forced-colors and a colour-blind
 * reader. Colour is now the least of the three signals rather than the only one.
 */
.app[aria-checked="true"] {
  background: var(--row-selected);
  border-color: var(--accent);
  box-shadow: inset 2px 0 0 var(--accent);
}
/*
 * Hidden rather than absent, so choosing a row does not reflow the list under
 * the pointer that chose it — the next row would slide out from under a second
 * click aimed at it.
 */
.app-check { flex: none; width: 1em; color: var(--accent); visibility: hidden; }
.app[aria-checked="true"] .app-check { visibility: visible; }
.app-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Renaming a row (Rename app… in the Mac app): a field over the name, ringed in
   the accent, as the Mac app's tab rename is. */
.app-name.renaming { visibility: hidden; }
.app-rename {
  position: absolute;
  z-index: 1;
  height: 24px;
  padding: 0 4px;
  font: inherit;
  color: var(--text);
  background: var(--field);
  border: 0;
  border-radius: var(--radius-inset);
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.app-port { font-family: var(--mono); font-size: var(--size-label); color: var(--text-muted); }

/*
 * THE LISTS: running apps, Recent, and Archived, one group of answers with a
 * smaller step between them than between the card's groups, so they read as
 * three parts of the first answer rather than three more answers.
 */
.lists { display: flex; flex-direction: column; gap: 20px; }

/*
 * A row and its More button. The button sits inside the row's box, end-aligned
 * and inset 4px, in a slot the row always reserves, so the port never moves
 * when it shows. It shows on hover, on keyboard focus anywhere in the row, and
 * while its menu is open; it is always a Tab stop, and always shown where
 * there is no hover.
 */
.app-item { position: relative; }
/*
 * THE TRAILING SLOT, one width for every row kind on the page: a running or
 * recent row puts More (28px) at its end, an archived row puts Restore there.
 * Restore does not fit 28px, so the slot is Restore's width for every row,
 * and the port column stays one column down all three lists. The port ends
 * 8px before the slot; the slot ends 4px inside the row's outer edge.
 */
.lists { --row-slot: 60px; }
.app-item > .app { padding-inline-end: calc(var(--row-slot) + 11px); }
.app-more {
  position: absolute;
  inset-inline-end: 4px;
  top: 4px;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  color: var(--text-muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-inset);
  opacity: 0;
  transition: opacity var(--hover) var(--ease), background-color var(--hover) var(--ease), color var(--hover) var(--ease);
}
.app-item:hover .app-more,
.app-item:has(:focus-visible) .app-more,
.app-more[aria-expanded="true"] { opacity: 1; }
@media (hover: none) { .app-more { opacity: 1; } }
@media (hover: hover) and (pointer: fine) {
  .app-more:hover { color: var(--text); background: var(--bg-hover); }
}
.app-more[aria-expanded="true"] { color: var(--text); background: var(--bg-hover); }
/* An archived app's state word, quiet, before the port: the archived name's
   own ink, never brighter than it. */
.app-idle { flex: none; font-size: var(--size-label); color: var(--text-muted); }
.archived-item > .app-idle { color: inherit; }

/* Show all: a quiet text control, no bigger than the list it extends. */
.text-button {
  align-self: flex-start;
  height: 24px;
  padding: 0;
  font-size: var(--size-label);
  color: var(--text-muted);
  background: none;
  border: 0;
  transition: color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .text-button:hover { color: var(--text); }
}

/*
 * Archived apps: the drawer's control reads as the lists' headings do, with a
 * caret and the count, and its rows as the app rows' outline without their
 * fill, because an archived app is listed, not chosen.
 */
.disclosure {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 24px;
  padding: 0;
  font-size: var(--size-label);
  font-weight: var(--weight-section);
  color: var(--text-dim);
  background: none;
  border: 0;
  transition: color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .disclosure:hover { color: var(--text); }
}
.disclosure-caret {
  width: 6px;
  height: 6px;
  margin-inline: 2px;
  border-inline-end: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform var(--hover) var(--ease);
}
.disclosure[aria-expanded="true"] .disclosure-caret { transform: rotate(45deg) translate(-1px, -1px); }
.disclosure-count { font-weight: var(--weight-body); color: var(--text-muted); }
.archived {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 306px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.archived-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--control-height);
  padding-inline: 12px 3px;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: var(--radius-row);
}
/* The name starts where a row's name does, past the check's slot. */
.archived-item > .app-name { padding-inline-start: calc(1em + 8px); }
/*
 * Restore takes the trailing slot: the row's 1px edge plus 3px puts it 4px
 * inside, as More is, and the 8px gap before it puts the port where a running
 * row's port is. A text button as tall as More, its ink the row's, its plate
 * only on hover.
 */
.row-restore, .row-action {
  flex: none;
  width: var(--row-slot);
  height: 28px;
  padding: 0 8px;
  font-size: var(--size-label);
  color: var(--text);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-inset);
  transition: background-color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .row-restore:hover, .row-action:not([aria-disabled="true"]):hover { background: var(--bg-hover); }
}
.row-restore:active, .row-action:not([aria-disabled="true"]):active { transform: scale(0.98); }

/*
 * Agents: the local CLI agents, a disclosure built as Archived apps is, after
 * the form. Its rows are the archived rows' outline and height, one per agent
 * the designer can act on: the name, one quiet state word, and the button in
 * the trailing slot, Disconnect's width (the longest label it holds), so the
 * words and the buttons are each one column. No icon, chip or colour for a
 * state: the word says it. The rest are lines under the list.
 */
.agents-body { display: flex; flex-direction: column; gap: 8px; }
.agents {
  --row-slot: 80px;
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.agent-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--control-height);
  padding-inline: 12px 3px;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--radius-row);
}
.agent-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-state { flex: none; font-size: var(--size-label); color: var(--text-muted); }
/* Checking: the button keeps its place and its focus, and says it is resting. */
.row-action[aria-disabled="true"] { color: var(--text-disabled); cursor: default; }
/* The notes keep the body's step, so every part under the list is 8px from the next. */
.agents-notes { display: flex; flex-direction: column; gap: 8px; }
/* The install command, to select and copy, in the code face the field uses.
   An inline block, so it moves to a line of its own whole rather than split
   at a space, and breaks inside only where even that line is too short. */
.agent-note code { display: inline-block; max-width: 100%; font-family: var(--mono); font-size: var(--size-label); overflow-wrap: anywhere; }

/*
 * Appearance: a disclosure built as Agents is, with the color's name where
 * Agents has its count. One row inside, on the card's text axis: the avatar
 * wearing the color, the label, and the eight swatches at the row's end. A
 * swatch is a 28px target holding an 18px disc; the chosen one is ringed in
 * the text ink with a gap of the card's ground, so the ring reads on every
 * accent, the light ones included, and no check mark sits on the color. The
 * disc's faint inner edge keeps yellow and orange from melting into a light
 * card.
 */
.appearance-body { display: flex; flex-direction: column; gap: 8px; }
.accent-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-height: var(--control-height);
}
.accent-row > .de-avatar { flex: none; }
/* The label grows, so on one line the swatches end the row; wrapped, they start on the text axis. */
.accent-row > .label { flex: 1 0 auto; }
.swatches { display: flex; flex-wrap: wrap; gap: 4px; }
.swatch {
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  display: grid;
  place-items: center;
  background: none;
  border: 0;
  border-radius: 50%;
  cursor: pointer;
}
.swatch::before {
  content: "";
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--swatch);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 14%, transparent);
}
/* The focus ring stands 1px off the chosen ring, so the two never merge. */
.swatch:focus-visible { outline-offset: 1px; }
.swatch[aria-checked="true"]::before {
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, var(--text) 14%, transparent),
    0 0 0 2px var(--bg),
    0 0 0 4px var(--text);
}

/* The Recent heading's qualifier: said once for the list, in the dim ink. */
.label-qualifier { font-weight: var(--weight-body); color: var(--text-muted); }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

/*
 * THE MENU, one for every row: the chrome's menu (16px corner, 6px in, 10px
 * items) on the raised ground, with the popover cast.
 */
.menu {
  position: absolute;
  z-index: 10;
  min-width: 160px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  background: var(--bg-raised);
  border-radius: var(--radius-menu);
  box-shadow: var(--shadow-popover);
}
.menu-item {
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 10px;
  font-size: var(--size-body);
  text-align: start;
  color: var(--text);
  background: none;
  border: 0;
  border-radius: var(--radius-menu-item);
}
.menu-item:hover, .menu-item:focus { background: var(--bg-raised-hover); outline: none; }
.menu-item[aria-disabled="true"] { color: var(--text-disabled); background: none; cursor: default; }
.menu-item:focus-visible { box-shadow: inset 0 0 0 1px var(--accent); }

/*
 * THE TOAST, at the foot of the window and centred, over everything: one at a
 * time, a sentence and its action. The region spans the window and takes no
 * pointer, so only the toast itself is in the way.
 */
/* Room under the card while a toast is up, so scrolling to the end shows the
   whole card above it rather than the button under it. */
body.has-toast { padding-bottom: 96px; }
.toast-region {
  position: fixed;
  inset-inline: 0;
  bottom: 24px;
  z-index: 20;
  display: flex;
  justify-content: center;
  padding-inline: 16px;
  pointer-events: none;
}
/*
 * One rhythm by ink, as the editor's toast (src/core/css/toast.ts) sets it:
 * the sentence starts 16px in; Undo is a text button with 8px of padding and
 * no edge, 8px after the sentence and 8px before the card's end, so the
 * sentence-to-Undo gap and the Undo-to-edge gap are 16px as well. Its 24px
 * box bleeds 4px into the 12px padding, as the editor's does, so a one-line
 * toast is 40px.
 */
.toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  max-width: 480px;
  padding: 12px 16px;
  line-height: var(--leading-row);
  font-size: var(--size-body);
  color: var(--text);
  background: var(--bg-raised);
  border-radius: var(--radius-menu);
  box-shadow: var(--shadow-popover);
  animation: toast-in var(--hover) var(--ease);
}
.toast:has(.toast-action) { padding-inline-end: 8px; }
.toast-text { min-width: 0; overflow-wrap: anywhere; }
.toast-action {
  flex: none;
  height: 24px;
  margin-block: -4px;
  padding: 0 8px;
  font-size: var(--size-body);
  font-weight: var(--weight-value);
  color: var(--accent-text);
  background: transparent;
  border: 0;
  border-radius: var(--radius-inset);
  transition: background-color var(--hover) var(--ease);
}
/* The card is the raised ground, so the hover is the raised hover rung. */
@media (hover: hover) and (pointer: fine) {
  .toast-action:hover { background: var(--bg-raised-hover); }
}
.toast-action:active { transform: scale(0.98); }
@keyframes toast-in { from { opacity: 0; transform: translateY(8px); } }
/* An app that already has an editor: a word, so it does not rest on colour. */
.app-open {
  flex: none;
  padding: 0 6px;
  font-size: var(--size-label);
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: var(--radius-row);
}

/*
 * A field rather than a label, because typing or pasting a path is the way a
 * project folder is named — the only way, since the native folder panel that
 * used to sit beside it was dropped. It spans its column for that reason: it
 * shared a flex row with a Browse button, and with the button gone there is
 * nothing to share it with. It scrolls to the caret like any text input, so the
 * tail — the identifying part of a path — is what stays in view while it is
 * being typed.
 */
.path {
  font-family: var(--mono);
  /* The body rung, not the label rung. This field holds the longest, densest
     string on the screen — a 60-character absolute path — and it was set a
     third smaller than the address field, which holds the shortest. One rung
     below \`#url\` is deliberate and is the only thing left separating them:
     more of that string fits before it starts scrolling. */
  font-size: var(--size-body);
}
/* A field the user has been sent back to, tinted to match the sentence under
   it. The ring is still the platform's — see the \`:focus-visible\` note above. */
[aria-invalid="true"] { border-color: var(--danger); }

button { font: inherit; cursor: pointer; }
.ghost {
  /* The kit's outline button: transparent at rest, the ghost-hover wash on a
     pointer. Same height as the primary beside it. */
  display: inline-flex; align-items: center; justify-content: center;
  height: var(--control-height);
  padding: 0 16px;
  color: var(--text);
  background: transparent;
  border: 1px solid var(--border-interactive);
  border-radius: var(--radius-button);
  font-size: var(--size-body);
  font-weight: var(--weight-value);
  transition: background-color var(--hover) var(--ease), border-color var(--hover) var(--ease),
    color var(--hover) var(--ease), transform var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .ghost:hover { background: var(--bg-hover); }
}

/* The third row of the same grid as the two fields above it, so it takes the
   same box: it used to be a short, differently-tinted, differently-rounded
   control in a section of its own, which was defensible while it stood alone
   and reads as a mismatch the moment it lines up under two text fields. */
select {
  height: var(--control-height);
  padding: 0 12px;
  font: inherit;
  color: var(--text);
  background: var(--field);
  border: 1px solid var(--border-interactive);
  border-radius: var(--radius-field);
  transition: border-color var(--hover) var(--ease), background-color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  select:hover { background: var(--field-hover); }
}

.primary {
  /* The page's one loud control. Loud by fill, not by size. */
  display: inline-flex; align-items: center; justify-content: center;
  height: var(--control-height);
  padding: 0 16px;
  font-size: var(--size-body);
  font-weight: var(--weight-value);
  color: var(--on-accent);
  background: var(--accent-surface);
  border: 0;
  border-radius: var(--radius-button);
  transition: background-color var(--hover) var(--ease), transform var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .primary:hover:not(:disabled) { background: var(--accent-surface-hover); }
}
/*
 * THE PRESS, WHICH THE BUTTON THAT STARTS THE PRODUCT DID NOT ANSWER.
 *
 * Pressing this posts to the loopback server, waits for a dev server to come up
 * and then navigates — seconds, on a cold start — and for the first of those
 * seconds nothing on screen changed at all. The \`busy\` state below arrives
 * later and through a different channel, so the gap between "I clicked" and
 * "something is happening" was carried by nothing.
 *
 * The kit's press — 0.98 over the \`hover\` tween — which is the depth and the
 * clock the editor's own controls use — this page borrows the chrome's \`--ease\` and durations already, so the
 * press feels like the same product it is about to open. \`:not(:disabled)\`
 * because a button that will not act must not answer as though it had.
 *
 * \`.app\` is deliberately NOT given one. A row in a list is a selection, and it
 * answers with its own tick and the field it fills in; a row that also shrank
 * would be claiming to be a button that does something.
 */
.primary:active:not(:disabled), .ghost:active { transform: scale(0.98); }
/*
 * Still here, and it should be — but it is now reached by exactly one state.
 *
 * The submit button is no longer disabled for an unanswered field; pressing it
 * is how you find out which field that is. What is left is \`busy\`, the in-flight
 * moment between the press and the editor coming up, where a second press would
 * post a second start. That one is a real "you cannot do this yet", and it lasts
 * a second rather than the whole visit.
 */
.primary:disabled { background: var(--field); color: var(--text-dim); cursor: default; }

/*
 * Continue goes to a running editor, and "Open another app" goes to the list
 * beside it. Continue is an anchor rather than a button because it goes to a URL,
 * and an anchor is the control a browser already knows how to open in a new tab
 * — which is exactly what someone with two apps in flight will want to do.
 */
/*
 * Wrapping, because at 320px it did not. The pair shredded into a 108px block of
 * three wrapped lines beside a 122px block of two — nothing clipped, but the
 * primary action stopped reading as a button. A one-word-per-line label is what
 * string growth does to a fixed row, and this row failed in English, before any
 * translation touched it.
 */
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
/* The same basis and the same grow, so buttons in this row are one size side
   by side and one size stacked. */
.actions > * { flex: 1 1 10rem; white-space: nowrap; }
a.primary { text-decoration: none; }

.waiting { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
/* Back and Stop take the card's full width, as Continue and Stop do on the
   card, so the two faces' action rows are one shape. */
.waiting > .actions { align-self: stretch; }
.progress {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--size-lede);
  font-weight: var(--weight-value);
}
/* It takes focus when the form is swapped out for it, and a heading that has
   been focused should not then draw a ring as if it were a control. */
.progress:focus { outline: none; }
/* The wait stopped being a wait: the heading takes the failure's colour so it
   and the sentence under it are saying the same thing, and the avatar above
   it stops thinking and looks worried (\`oops\`, set by \`setFace\`). */
.progress--stalled { color: var(--danger); }
/*
 * The avatar waits with the person, above the heading, its painted edge on
 * the card's text axis (its box starts 2px out: the coat's room). A flex box,
 * so no line box adds a descender under the drawing: the face's 8px gap then
 * puts the heading's caps about 14px under the painted feet, close enough to
 * read as one unit. Measured in a render, not from the box.
 */
.waiting-avatar { display: flex; margin-inline-start: -2px; }
.pulse {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: var(--accent);
  animation: pulse 1.4s var(--ease) infinite;
}
@keyframes pulse { 0%, 100% { opacity: 0.25; } 50% { opacity: 1; } }

/*
 * A NEWER DESIGNLAYER, last in the card under a rule: it belongs to the tool,
 * not to the app being chosen, so it sits apart from the three groups above.
 * The heading is a step below the card's title, and the changes are the
 * commit subjects, which this repo writes as plain sentences for users.
 */
.update {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
}
.update-title {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--size-body);
  font-weight: var(--weight-value);
}
.update-changes {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--size-label);
}
.update-changes:empty { display: none; }
.update-more { color: var(--text-muted); list-style: none; }
.update > .actions { margin-top: 0; }

/* The avatar's own rig and poses, once, for the two avatars on the page. */
${avatar.avatarCss()}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
  .pulse { opacity: 1; }
}

/*
 * THE FIELD ROWS COLLAPSE WHERE THEY STOP FITTING, WHICH IS NOT A DEVICE SIZE.
 *
 * 8.5rem of label column plus a 12px gap leaves a box too narrow to read a URL
 * in somewhere around 360px of card, so that is where the break is — not 768,
 * and not a viewport width, because the card stops growing at 496px and the
 * window's width says nothing about the form's after that.
 *
 * Measured against the card's content box: 448px at any window above ~530px, so
 * the two-column form holds everywhere it fits and gives way only inside a
 * genuinely narrow window. At 320px, where this layout owes no horizontal
 * scroll at all, the card's content box is 240px and every row is one column.
 */
@container (max-width: 368px) {
  .field { grid-template-columns: minmax(0, 1fr); }
  .field > .label, .field > input, .field > select, .field > .note, .field > .error {
    grid-column: 1;
  }
}
`
}
