/**
 * The start screen's stylesheet, kept out of the page module so both stay
 * readable and under the file limit.
 *
 * Every colour, radius, shadow, face and curve is lifted from the vendored
 * chrome tokens into custom properties once, at the top, so the rules below are
 * plain CSS instead of a template literal with an interpolation on every line.
 * Nothing here may name a colour directly: the start screen is the same chrome
 * as the editor it launches, and it has to stay that way when the rung moves.
 */

let tokens, themeDeclarations, themeProperties, themeRegistrations, accentDeclarations, ACCENT_COLORS, DEFAULT_ACCENT, isAccentId, accentHex, avatarToneDeclarations
try {
  ;({ tokens, themeDeclarations, themeProperties, themeRegistrations, accentDeclarations, ACCENT_COLORS, DEFAULT_ACCENT, isAccentId, accentHex, avatarToneDeclarations } =
    await import("../dist/tokens.mjs"))
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error
  throw new Error("dezzi: the token bundle is missing — run `npm run build` in the package")
}

let avatar
try {
  avatar = await import("../dist/avatar.mjs")
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error
  throw new Error("dezzi: the avatar bundle is missing — run `npm run build` in the package")
}

export { ACCENT_COLORS, DEFAULT_ACCENT, isAccentId, accentHex, avatarToneDeclarations, avatar }

const { color, radius, shadow, font, type, ease, duration, cornerShape } = tokens

function paletteRegistrations() {
  return typeof themeRegistrations === "function" ? `${themeRegistrations()}\n` : ""
}

function paletteTransition() {
  if (typeof themeProperties !== "function") return ""
  return `  transition: ${themeProperties()
    .map((property) => `${property} ${duration.reveal} ${ease}`)
    .join(", ")};\n`
}

function lightTheme() {
  if (typeof themeDeclarations !== "function") return ""
  return `
:root[data-de-theme="dark"] {
  color-scheme: dark;
}
:root[data-de-theme="light"] {
  color-scheme: light;
${themeDeclarations("light", "  ")}
}
@media (prefers-color-scheme: light) {
  :root:not([data-de-theme="dark"]) {
    color-scheme: light;
${themeDeclarations("light", "    ")}
  }
}`
}

function accentThemes() {
  const others = ACCENT_COLORS.filter(({ id }) => id !== DEFAULT_ACCENT)
  const rule = (selector, id, theme, indent) => `${indent}${selector} {\n${accentDeclarations(id, theme, indent + "  ")}\n${indent}}`
  return `
${others.map(({ id }) => rule(`:root[data-de-accent="${id}"]`, id, "dark", "")).join("\n")}
${others.map(({ id }) => rule(`:root[data-de-theme="light"][data-de-accent="${id}"]`, id, "light", "")).join("\n")}
@media (prefers-color-scheme: light) {
${others.map(({ id }) => rule(`:root[data-de-accent="${id}"]:not([data-de-theme="dark"])`, id, "light", "  ")).join("\n")}
}
:root[data-de-theme-switching] *,
:root[data-de-theme-switching] *::before,
:root[data-de-theme-switching] *::after {
  transition-property: transform, opacity !important;
}`
}

export function startScreenStyle() {
  return `
${paletteRegistrations()}:root {
  color-scheme: light dark;
${paletteTransition()}  --bg: ${color.bg};
  --bg-sunken: ${color.bgSunken};
  --border: ${color.border};
  --hairline: ${color.hairline};
  --border-interactive: ${color.borderInteractive};
  --text: ${color.text};
  --text-muted: ${color.textMuted};
  --text-dim: ${color.textDim};
  --text-disabled: ${color.textDisabled};
  --accent: ${color.accent};
  --accent-text: ${color.accentText};
  --accent-surface: ${color.accentSurfaceText};
  --accent-surface-hover: ${color.accentSurfaceTextHover};
  --accent-halo: ${color.accentHalo};
  --on-accent: ${color.onAccent};
  --field: ${color.field};
  --field-hover: ${color.fieldHover};
  --row-selected: ${color.rowSelected};
  --bg-hover: ${color.bgHover};
  --bg-hover-quiet: ${color.bgHoverQuiet};
  --bg-raised: ${color.bgRaised};
  --bg-raised-hover: ${color.bgRaisedHover};
  --success: ${color.success};
  --lint-warning: ${color.lintWarning};
  --danger: ${color.danger};
  --danger-wash: ${color.dangerWash};
  --danger-text: ${color.dangerText};
  --scrollbar-thumb: ${color.scrollbarThumb};
  --scrollbar-thumb-hover: ${color.scrollbarThumbHover};
  --shadow-popover: ${shadow.popover};
  --shadow: ${shadow.float};
  --shadow-cast-soft: var(--de-shadow-cast-soft, rgba(0, 0, 0, 0.42));

  /* Radius ladder: modal 18px (5xl), menus/toasts 16px (3xl), rows/fields/buttons 10px (md), inset 8px (sm). */
  --radius-card: ${radius["5xl"]};
  --radius-menu: ${radius["3xl"]};
  --radius-menu-item: ${radius.md};
  --radius-row: ${radius.md};
  --radius-field: ${radius.md};
  --radius-button: ${radius.md};
  --radius-inset: ${radius.sm};
  --corner: ${cornerShape};

  --font: ${font.ui};
  --mono: ${font.mono};
  --ease: ${ease};
  --hover: ${duration.hover};
  --weight-body: ${type.weightBody};
  --weight-value: ${type.weightValue};
  --weight-section: ${type.weightSection};
  --weight-title: ${type.weightTitle};
  --tracking-eyebrow: ${type.trackingEyebrow};

  /* Balanced modal type hierarchy: 18px title, 16px waiting heading, 13px rows & controls, 12px labels & metadata. */
  --size-label: ${type.body};
  --size-body: 13px;
  --size-lede: 16px;
  --size-title: 18px;
  --size-url: 13px;

  --control-height: 36px;
  --leading-row: ${type.leadingRow};
  --leading-body: ${type.leadingBody};
}

*, *::before, *::after { box-sizing: border-box; }
/* Every corner uses 100% squircle smoothing; true circles opt back out. */
@supports (corner-shape: round) {
  *, *::before, *::after { corner-shape: var(--corner); }
  .pulse, .harness-dot { corner-shape: round; }
}
[hidden] { display: none !important; }
${lightTheme()}
${accentThemes()}

/* Blended auto-hiding scrollbars (DESIGN.md, Scrollbars): transparent track
   across every surface; thumb invisible at rest, shown on hover or scroll. */
*::-webkit-scrollbar,
html::-webkit-scrollbar {
  width: 12px;
  height: 12px;
  background: transparent;
}
*::-webkit-scrollbar-track,
*::-webkit-scrollbar-track-piece,
*::-webkit-scrollbar-corner,
html::-webkit-scrollbar-track,
html::-webkit-scrollbar-track-piece,
html::-webkit-scrollbar-corner {
  background: transparent;
}
*::-webkit-scrollbar-thumb,
html::-webkit-scrollbar-thumb {
  background-color: transparent;
  border: 3px solid transparent;
  background-clip: padding-box;
  border-radius: var(--radius-inset);
  corner-shape: round;
}
@media (hover: hover) and (pointer: fine) {
  *:not(html):hover::-webkit-scrollbar-thumb {
    background-color: var(--scrollbar-thumb);
  }
}
[data-scrolling]::-webkit-scrollbar-thumb,
html[data-scrolling]::-webkit-scrollbar-thumb {
  background-color: var(--scrollbar-thumb);
}
*::-webkit-scrollbar-thumb:hover,
html::-webkit-scrollbar-thumb:hover {
  background-color: var(--scrollbar-thumb-hover);
}

body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  justify-content: center;
  padding: 32px 16px;
  background: var(--bg-sunken);
  color: var(--text);
  font: var(--weight-body) var(--size-body)/var(--leading-body) var(--font);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  font-variant-numeric: tabular-nums;
  text-wrap: pretty;
}
:where(input, textarea, select, button) { font-variant-numeric: inherit; }

/* Outer frame lets drop-shadow follow squircle clip-path when corner-shape is unsupported (Electron 35). */
.card-frame {
  width: min(100%, 480px);
  position: relative;
  margin-block: auto;
}
html.de-smooth-fallback .card-frame {
  filter: drop-shadow(0 14px 36px var(--shadow-cast-soft));
}

.card {
  width: 100%;
  padding: 24px;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
  gap: 24px;
  background: var(--bg);
  border: 1px solid var(--hairline);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow);
  position: relative;
}
html.de-smooth-fallback .card {
  box-shadow: none;
  border-color: transparent;
}
html.de-smooth-fallback [data-smooth-ready="1"] {
  border-radius: 0 !important;
}
html.de-smooth-fallback #url,
html.de-smooth-fallback .path,
html.de-smooth-fallback .cmd-input,
html.de-smooth-fallback select,
html.de-smooth-fallback .sheet-panel {
  border-color: transparent;
}
html.de-smooth-fallback .ghost {
  background: var(--field);
  border-color: transparent;
}
/* clip-path clips outer box-shadow, so fallback focus rings draw inset inside the squircle. */
html.de-smooth-fallback :is(button, a.primary, .app, #url, .path, .cmd-input, select):focus-visible {
  box-shadow: inset 0 0 0 2px var(--accent);
  outline: none;
}

.title {
  margin: 0;
  font-size: var(--size-title);
  font-weight: var(--weight-title);
  letter-spacing: -0.02em;
  line-height: var(--leading-row);
  text-wrap: balance;
}
.title:focus { outline: none; }

.harness-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  border: 1.5px solid var(--lint-warning);
  background: transparent;
}

form { display: contents; }
.section { display: flex; flex-direction: column; gap: 6px; }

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
  color: var(--text-dim);
}

.label {
  margin: 0;
  font-size: var(--size-label);
  font-weight: var(--weight-value);
  line-height: var(--leading-row);
  color: var(--text-dim);
}

.or { display: none; }
.has-apps .or { display: flex; }
.or {
  margin: 0;
  align-items: center;
  gap: 12px;
  font-size: var(--size-label);
  font-weight: var(--weight-value);
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
  color: var(--text-dim);
}
.or::after { content: ""; flex: 1; height: 1px; background: var(--border); }

.fields { display: flex; flex-direction: column; gap: 10px; }
.field {
  display: grid;
  grid-template-columns: 7.5rem minmax(0, 1fr);
  align-items: center;
  gap: 6px 12px;
}
.field > .label { grid-column: 1; }
.field > input, .field > select { grid-column: 2; }
.field > .note, .field > .error { grid-column: 1 / -1; }

.note, .error {
  margin: 0;
  font-size: var(--size-label);
  line-height: var(--leading-body);
  overflow-wrap: break-word;
  text-wrap: pretty;
}
.note { color: var(--text-dim); }
.error { color: var(--danger); }

/* Filled control wells with a whisper border — calm, never heavy-handed. */
#url, .path, .cmd-input {
  width: 100%;
  height: var(--control-height);
  padding: 0 12px;
  color: var(--text);
  background: var(--field);
  border: 1px solid var(--border);
  border-radius: var(--radius-field);
  transition: border-color var(--hover) var(--ease), background-color var(--hover) var(--ease), box-shadow var(--hover) var(--ease);
}
#url { font: var(--weight-body) var(--size-url) var(--mono); }
.path, .cmd-input { font-family: var(--mono); font-size: var(--size-body); }
#url::placeholder, .path::placeholder, .cmd-input::placeholder { color: var(--text-dim); }
@media (hover: hover) and (pointer: fine) {
  #url:hover, .path:hover, .cmd-input:hover { background: var(--field-hover); }
}

:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button:focus-visible, a.primary:focus-visible, .app:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 0;
  box-shadow: 0 0 0 3px var(--accent-halo);
}
#url:focus-visible, .path:focus-visible, .cmd-input:focus-visible, select:focus-visible {
  outline: 2px solid transparent;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-halo);
}

/* Streamlined unified app list: running apps first, then stopped recent apps in one container. */
.apps {
  --row-slot: 28px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-inline: -10px;
  max-height: 274px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.apps:empty { display: none; }
.app-item { position: relative; }
.app-item[data-kind="running"] + .app-item[data-kind="recent"] {
  margin-top: 4px;
  padding-top: 5px;
}
.app-item[data-kind="running"] + .app-item[data-kind="recent"]::before {
  content: "";
  position: absolute;
  top: 0;
  inset-inline: 10px;
  height: 1px;
  background: var(--border);
  pointer-events: none;
}

.app {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--control-height);
  padding-inline: 10px calc(var(--row-slot) + 10px);
  text-align: start;
  font: inherit;
  line-height: var(--leading-row);
  color: var(--text);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-row);
  cursor: pointer;
  transition: background-color var(--hover) var(--ease), color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .app:hover { background: var(--bg-hover); }
}
/* Selected row: clean soft accent tint + crisp check glyph. No sloppy left bar. */
.app[aria-checked="true"] {
  background: var(--row-selected);
}
@media (hover: hover) and (pointer: fine) {
  .app[aria-checked="true"]:hover { background: var(--row-selected); }
}

.app-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--weight-value);
}
.app-item[data-kind="recent"] .app-name { color: var(--text-muted); }
.app-item[data-kind="recent"] .app:hover .app-name,
.app-item[data-kind="recent"] .app[aria-checked="true"] .app-name { color: var(--text); }
.app-name.renaming { visibility: hidden; }

.app-rename {
  position: absolute;
  z-index: 2;
  height: 26px;
  padding: 0 6px;
  font: inherit;
  font-weight: var(--weight-value);
  color: var(--text);
  background: var(--bg);
  border: 0;
  border-radius: var(--radius-inset);
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

/* Status word: plain quiet text, never a bordered pill inside a row. */
.app-busy,
.app-idle {
  flex: none;
  font-size: var(--size-label);
  font-weight: var(--weight-body);
  color: var(--text-dim);
}
.app-port {
  flex: none;
  font-family: var(--mono);
  font-size: var(--size-label);
  font-weight: var(--weight-body);
  color: var(--text-dim);
}
.app[aria-checked="true"] .app-port {
  color: var(--text-muted);
}
.app-check {
  flex: none;
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--accent);
  visibility: hidden;
}
.app[aria-checked="true"] .app-check { visibility: visible; }

.app-more {
  position: absolute;
  inset-inline-end: 4px;
  bottom: 4px;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  color: var(--text-dim);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-inset);
  opacity: 0;
  transition: opacity var(--hover) var(--ease), background-color var(--hover) var(--ease), color var(--hover) var(--ease);
}
.app-item:has(.app[aria-checked="true"]) .app-more { opacity: 0.65; }
.app-item:hover .app-more,
.app-item:has(:focus-visible) .app-more,
.app-more[aria-expanded="true"] { opacity: 1; }
@media (hover: none) { .app-more { opacity: 1; } }
@media (hover: hover) and (pointer: fine) {
  .app-more:hover { color: var(--text); background: var(--bg-hover); }
}
.app-more[aria-expanded="true"] { color: var(--text); background: var(--bg-hover); }

.text-button {
  align-self: flex-start;
  height: 24px;
  padding: 0;
  font-size: var(--size-label);
  color: var(--text-dim);
  background: none;
  border: 0;
  transition: color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .text-button:hover { color: var(--text); }
}

.disclosure {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 24px;
  padding: 0;
  font-size: var(--size-label);
  font-weight: var(--weight-value);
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
.disclosure-count { font-weight: var(--weight-body); color: var(--text-dim); }

.row-action {
  flex: none;
  min-width: 88px;
  height: 28px;
  padding: 0 10px;
  font-size: var(--size-label);
  font-weight: var(--weight-value);
  color: var(--text-dim);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-inset);
  transition: background-color var(--hover) var(--ease), color var(--hover) var(--ease);
}
.row-action[data-action="connect"] {
  color: var(--text);
  background: var(--field);
}
@media (hover: hover) and (pointer: fine) {
  .row-action:not([aria-disabled="true"]):hover { color: var(--text); background: var(--bg-hover); }
  .row-action[data-action="connect"]:not([aria-disabled="true"]):hover { background: var(--field-hover); }
}
.row-action:not([aria-disabled="true"]):active { transform: scale(0.98); }

/* Agents section: same streamlined list rows as apps. */
.agents-body { display: flex; flex-direction: column; gap: 8px; }
.agents {
  margin: 0 -10px;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.agent-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--control-height);
  padding-inline: 10px 4px;
  color: var(--text);
  border-radius: var(--radius-row);
  transition: background-color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .agent-item:hover { background: var(--bg-hover); }
}
.agent-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-value); }
.agent-state { flex: none; font-size: var(--size-label); color: var(--text-dim); }
.agent-state[data-state="connected"] { color: var(--success); }
.agent-state:empty { display: none; }
.row-action[aria-disabled="true"] { color: var(--text-disabled); cursor: default; }
.agents-notes { display: flex; flex-direction: column; gap: 6px; }
.agent-note code { display: inline-block; max-width: 100%; font-family: var(--mono); font-size: var(--size-label); overflow-wrap: anywhere; }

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

/* Overflow menu: concentric chrome menu (16px outside, 6px padding, 10px items). */
.menu {
  position: absolute;
  z-index: 10;
  min-width: 184px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  background: var(--bg-raised);
  border-radius: var(--radius-menu);
  box-shadow: var(--shadow-popover);
}
.menu-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
}
.menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 30px;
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
.menu-item--danger { color: var(--danger-text); }
.menu-item--danger:hover, .menu-item--danger:focus { background: var(--danger-wash); }

/* Inline sub-sheets inside the modal for Harness commands and Archive branch confirmation. */
.sheet-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  background: var(--bg-sunken);
  border: 1px solid var(--border);
  border-radius: var(--radius-menu);
}
.sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sheet-title {
  margin: 0;
  font-size: var(--size-body);
  font-weight: var(--weight-section);
  line-height: var(--leading-row);
  color: var(--text);
}
.sheet-sub {
  margin: 0;
  font-size: var(--size-label);
  line-height: var(--leading-body);
  color: var(--text-dim);
  overflow-wrap: break-word;
}
.sheet-sub code {
  font-family: var(--mono);
  font-size: var(--size-label);
  color: var(--text);
}
.sheet-harness {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.sheet-harness-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--size-label);
  color: var(--text-dim);
}
.sheet-harness-state[data-state="connected"] .harness-dot {
  border-color: var(--success);
  background: var(--success);
}
.cmd-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.cmd-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cmd-input {
  height: 32px;
  font-size: var(--size-label);
  background: var(--bg);
}
.sheet-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.sheet-actions .primary,
.sheet-actions .ghost,
.sheet-actions .danger-btn,
.sheet-harness .ghost {
  height: 30px;
  padding: 0 12px;
  font-size: var(--size-label);
}
.sheet-panel .ghost {
  background: var(--bg);
}
@media (hover: hover) and (pointer: fine) {
  .sheet-panel .ghost:hover:not(:disabled) { background: var(--field-hover); }
}
.danger-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--control-height);
  padding: 0 16px;
  color: var(--danger-text);
  background: var(--danger-wash);
  border: 1px solid transparent;
  border-radius: var(--radius-button);
  font-size: var(--size-body);
  font-weight: var(--weight-value);
  transition: background-color var(--hover) var(--ease), transform var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .danger-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 22%, transparent); }
}
.danger-btn:active:not(:disabled) { transform: scale(0.98); }

/* Toast */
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
@media (hover: hover) and (pointer: fine) {
  .toast-action:hover { background: var(--bg-raised-hover); }
}
.toast-action:active { transform: scale(0.98); }
@keyframes toast-in { from { opacity: 0; transform: translateY(8px); } }

[aria-invalid="true"] { border-color: var(--danger); }

button { font: inherit; cursor: pointer; }
.ghost {
  display: inline-flex; align-items: center; justify-content: center;
  height: var(--control-height);
  padding: 0 14px;
  color: var(--text);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: var(--radius-button);
  font-size: var(--size-body);
  font-weight: var(--weight-value);
  transition: background-color var(--hover) var(--ease), border-color var(--hover) var(--ease),
    color var(--hover) var(--ease), transform var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  .ghost:hover:not(:disabled) { background: var(--bg-hover); }
}
.ghost:disabled, .ghost[aria-disabled="true"] { color: var(--text-disabled); cursor: default; }

select {
  height: var(--control-height);
  padding: 0 12px;
  font: inherit;
  color: var(--text);
  background: var(--field);
  border: 1px solid var(--border);
  border-radius: var(--radius-field);
  transition: border-color var(--hover) var(--ease), background-color var(--hover) var(--ease);
}
@media (hover: hover) and (pointer: fine) {
  select:hover { background: var(--field-hover); }
}

.primary {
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
.primary:active:not(:disabled), .ghost:active:not(:disabled) { transform: scale(0.98); }
.primary:disabled { background: var(--field); color: var(--text-dim); cursor: default; }

.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.actions > * { flex: 1 1 10rem; white-space: nowrap; }
a.primary { text-decoration: none; }

.waiting { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.waiting > .actions { align-self: stretch; }
.progress {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--size-lede);
  font-weight: var(--weight-value);
}
.progress:focus { outline: none; }
.progress--stalled { color: var(--danger); }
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
.update-more { color: var(--text-dim); list-style: none; }
.update-progress { width: 100%; }
.update-progress[hidden] { display: none; }
.update-progress-track {
  height: 4px;
  border-radius: 999px;
  background: var(--border);
  overflow: hidden;
}
.update-progress-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: var(--accent);
  transition: width 250ms var(--ease);
}
.update-diff {
  align-self: flex-start;
  font-size: var(--size-label);
  font-weight: var(--weight-value);
  color: var(--accent-text);
  text-decoration: none;
}
.update-diff:hover { text-decoration: underline; }
.update-diff:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
.update-diff[hidden] { display: none; }
.update > .actions { margin-top: 0; }

${avatar.avatarCss()}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
  .pulse { opacity: 1; }
}

@container (max-width: 368px) {
  .field { grid-template-columns: minmax(0, 1fr); }
  .field > .label, .field > input, .field > select, .field > .note, .field > .error {
    grid-column: 1;
  }
}
`
}
