/**
 * The chrome's appearance settings: accent color and avatar cursor treatment,
 * chosen in the Changes tab's Settings section.
 *
 * The palette switches on one attribute, `data-de-accent="<id>"` on `<html>`
 * and on `.de-root` (`accentCss` in `tokens.ts`). The default, indigo, writes
 * no attribute, so the editor that never heard of a choice paints exactly as
 * it always did. The avatar's tones go on `<html>` for every accent, the
 * default included, so an avatar drawn anywhere in the chrome has its colors.
 *
 * The avatar cursor is on by default (`true`): the toolbar Inspect button wears
 * the avatar glyph and the pointer over the page wears the avatar cursor. Turning
 * it off restores the standard arrow icon and the browser/page's own cursors.
 *
 * Stored machine-wide, not per app: `dezzi.appearance` is in the
 * machine copy (`SYNCED_PREFIXES` in `app-scope.ts`), so an editor on any
 * origin, the Mac desk, and the start screen agree after a boot. Two live
 * updates on top of that: the editor tells the desk (`DESK_ACCENT_MESSAGE`,
 * `DESK_CURSOR_MESSAGE`), which tells its other frames and windows; and another
 * tab on this origin changes the stored key, which reaches this one as a
 * `storage` event.
 */

import { avatarToneDeclarations, accentHex, DEFAULT_ACCENT, isAccentId, type AccentId } from "./accent-colors"
import { flushScoped, readStored, writeStored } from "./app-scope"
import {
  deskAccent,
  deskAvatarCursor,
  onDeskAccentChange,
  onDeskCursorChange,
  tellDeskAccent,
  tellDeskCursor,
} from "../shell/desk"

/** The stored value: `JSON.stringify({ accent, avatarCursor? })`. */
export const APPEARANCE_KEY = "dezzi.appearance"

interface StoredAppearance {
  accent: AccentId
  avatarCursor: boolean
}

let applied: AccentId | null = null
let appliedCursor: boolean | null = null
const listeners = new Set<(accent: AccentId) => void>()
const cursorListeners = new Set<(enabled: boolean) => void>()

const normalize = (value: unknown): AccentId => (isAccentId(value) ? value : DEFAULT_ACCENT)

/**
 * The stored appearance: null when nothing is stored or storage is blocked, the
 * defaults when what is stored does not parse or names no valid value.
 */
function storedAppearance(): StoredAppearance | null {
  const raw = readStored(APPEARANCE_KEY)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { accent: DEFAULT_ACCENT, avatarCursor: true }
    }
    const record = parsed as Record<string, unknown>
    return {
      accent: normalize(record.accent),
      avatarCursor: record.avatarCursor !== false,
    }
  } catch {
    return { accent: DEFAULT_ACCENT, avatarCursor: true }
  }
}

function serializeAppearance(accent: AccentId, avatarCursor: boolean): string {
  // Omit the default `avatarCursor: true` so existing `{ accent }` payloads stay unchanged.
  return avatarCursor ? JSON.stringify({ accent }) : JSON.stringify({ accent, avatarCursor: false })
}

/**
 * The accent this editor shows: the stored one, else the last applied (storage
 * blocked), else the default.
 */
export function currentAccent(): AccentId {
  return storedAppearance()?.accent ?? applied ?? DEFAULT_ACCENT
}

/**
 * Whether the branded avatar cursor treatment is on: true by default, false
 * when turned off for the standard cursor treatment.
 */
export function avatarCursorEnabled(): boolean {
  return storedAppearance()?.avatarCursor ?? appliedCursor ?? true
}

/** Paints the chrome in `id` (the default for anything unknown). Stores nothing. */
export function applyAccent(id: unknown): void {
  const accent = normalize(id)
  const roots = [document.documentElement, ...Array.from(document.querySelectorAll(".de-root"))]
  for (const root of roots) {
    if (accent === DEFAULT_ACCENT) root.removeAttribute("data-de-accent")
    else root.setAttribute("data-de-accent", accent)
  }
  const style = document.documentElement.style
  for (const declaration of avatarToneDeclarations(accentHex(accent)).split(";")) {
    const at = declaration.indexOf(":")
    if (at > 0) style.setProperty(declaration.slice(0, at), declaration.slice(at + 1))
  }
  const changed = applied !== accent
  applied = accent
  if (changed) for (const listener of [...listeners]) listener(accent)
}

/** Updates the live cursor mode and notifies listeners. Stores nothing. */
export function applyAvatarCursor(enabled: boolean): void {
  const next = enabled !== false
  const changed = appliedCursor !== next
  appliedCursor = next
  if (changed) for (const listener of [...cursorListeners]) listener(next)
}

function saveAccent(id: unknown, notifyDesk: boolean): void {
  const accent = normalize(id)
  const cursor = avatarCursorEnabled()
  const stored = storedAppearance()
  // Write before notifying listeners so callers reading `currentAccent()` see the new choice.
  if (!stored || stored.accent !== accent) {
    writeStored(APPEARANCE_KEY, serializeAppearance(accent, cursor))
    if (notifyDesk) void flushScoped()
  }
  applyAccent(accent)
  if (notifyDesk) tellDeskAccent(accent)
}

function saveAvatarCursor(enabled: boolean, notifyDesk: boolean): void {
  const next = enabled !== false
  const accent = currentAccent()
  const stored = storedAppearance()
  // Write before notifying listeners so callers reading `avatarCursorEnabled()` see the new choice.
  if (!stored || stored.avatarCursor !== next) {
    writeStored(APPEARANCE_KEY, serializeAppearance(accent, next))
    if (notifyDesk) void flushScoped()
  }
  applyAvatarCursor(next)
  if (notifyDesk) tellDeskCursor(next)
}

/** Applies `id`, stores it in this origin and the machine copy, and tells the desk. */
export function setAccent(id: unknown): void {
  saveAccent(id, true)
}

/** Applies the cursor treatment, stores it in this origin and the machine copy, and tells the desk. */
export function setAvatarCursor(enabled: boolean): void {
  saveAvatarCursor(enabled, true)
}

export function onAccentChange(listener: (accent: AccentId) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function onAvatarCursorChange(listener: (enabled: boolean) => void): () => void {
  cursorListeners.add(listener)
  return () => cursorListeners.delete(listener)
}

/** Test seam: forget in-memory applied values so storage or defaults apply afresh. */
export function resetAppearanceForTest(): void {
  applied = null
  appliedCursor = null
}

let stop: (() => void) | null = null

/**
 * The boot: applies the stored appearance, takes what the desk has said (it can
 * speak before the chrome is drawn; `followDeskName` keeps it), and follows
 * the desk and other tabs from then on. Run it once the editor root exists,
 * and again once the machine copy is in (`hydrateScoped`); a second run only
 * re-applies. Returns the way to stop following, for tests.
 */
export function installAccent(win: Window = window): () => void {
  applyAccent(currentAccent())
  applyAvatarCursor(avatarCursorEnabled())
  if (stop) return stop
  const fromDesk = () => {
    const said = deskAccent()
    if (said !== null) saveAccent(said, false)
  }
  const fromDeskCursor = () => {
    const said = deskAvatarCursor()
    if (said !== null) saveAvatarCursor(said, false)
  }
  fromDesk()
  fromDeskCursor()
  const offDesk = onDeskAccentChange(fromDesk)
  const offDeskCursor = onDeskCursorChange(fromDeskCursor)
  // Another tab of this origin wrote the key; it is already stored, so this only applies it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === APPEARANCE_KEY || event.key === null) {
      applyAccent(currentAccent())
      applyAvatarCursor(avatarCursorEnabled())
    }
  }
  win.addEventListener("storage", onStorage)
  stop = () => {
    offDesk()
    offDeskCursor()
    win.removeEventListener("storage", onStorage)
    stop = null
  }
  return stop
}
