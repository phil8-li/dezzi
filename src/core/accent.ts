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
import type { ThemeName } from "./tokens"
import {
  deskAccent,
  deskAvatarCursor,
  onDeskAccentChange,
  onDeskCursorChange,
  tellDeskAccent,
  tellDeskCursor,
} from "../shell/desk"

/** The stored value: `JSON.stringify({ accent, avatarCursor?, deskTheme? })`. */
export const APPEARANCE_KEY = "dezzi.appearance"

interface StoredAppearance {
  accent: AccentId
  avatarCursor: boolean
  deskTheme: ThemeName | null
}

export type AppearanceSource = "default" | "storage" | "desk" | "user"

let accentSource: AppearanceSource = "default"
let cursorSource: AppearanceSource = "default"
let applied: AccentId | null = null
let appliedCursor: boolean | null = null
const listeners = new Set<(accent: AccentId) => void>()
const cursorListeners = new Set<(enabled: boolean) => void>()

const normalize = (value: unknown): AccentId => (isAccentId(value) ? value : DEFAULT_ACCENT)
const normalizeTheme = (value: unknown): ThemeName | null =>
  value === "light" || value === "dark" ? value : null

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
      return { accent: DEFAULT_ACCENT, avatarCursor: true, deskTheme: null }
    }
    const record = parsed as Record<string, unknown>
    return {
      accent: normalize(record.accent),
      avatarCursor: record.avatarCursor !== false,
      deskTheme: normalizeTheme(record.deskTheme),
    }
  } catch {
    return { accent: DEFAULT_ACCENT, avatarCursor: true, deskTheme: null }
  }
}

function serializeAppearance(
  accent: AccentId,
  avatarCursor: boolean,
  deskTheme: ThemeName | null
): string {
  // Omit default fields so existing `{ accent }` payloads stay unchanged.
  const payload: { accent: AccentId; avatarCursor?: boolean; deskTheme?: ThemeName } = { accent }
  if (!avatarCursor) payload.avatarCursor = false
  if (deskTheme) payload.deskTheme = deskTheme
  return JSON.stringify(payload)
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

/** The stored Mac-app theme ("light" or "dark"), or null when none is stored. */
export function currentDeskTheme(): ThemeName | null {
  return storedAppearance()?.deskTheme ?? null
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
function applyAvatarCursor(enabled: boolean): void {
  const next = enabled !== false
  const changed = appliedCursor !== next
  appliedCursor = next
  if (changed) for (const listener of [...cursorListeners]) listener(next)
}

function saveAccent(id: unknown, notifyDesk: boolean, source: AppearanceSource): void {
  const accent = normalize(id)
  const stored = storedAppearance()
  accentSource = source
  if (!stored || stored.accent !== accent) {
    writeStored(APPEARANCE_KEY, serializeAppearance(accent, avatarCursorEnabled(), currentDeskTheme()))
    if (notifyDesk) void flushScoped()
  }
  applyAccent(accent)
  if (notifyDesk) tellDeskAccent(accent)
}

function saveAvatarCursor(enabled: boolean, notifyDesk: boolean, source: AppearanceSource): void {
  const next = enabled !== false
  const stored = storedAppearance()
  cursorSource = source
  if (!stored || stored.avatarCursor !== next) {
    writeStored(APPEARANCE_KEY, serializeAppearance(currentAccent(), next, currentDeskTheme()))
    if (notifyDesk) void flushScoped()
  }
  applyAvatarCursor(next)
  if (notifyDesk) tellDeskCursor(next)
}

/** Stores the Mac-app theme under the shared appearance key so the desk, Home and sibling tabs open on it. */
export function setDeskThemePref(theme: ThemeName, flush = true): void {
  const stored = storedAppearance()
  if (!stored || stored.deskTheme !== theme) {
    writeStored(APPEARANCE_KEY, serializeAppearance(currentAccent(), avatarCursorEnabled(), theme))
    if (flush) void flushScoped()
  }
}

/** Applies `id`, stores it in this origin and the machine copy, and tells the desk. */
export function setAccent(id: unknown): void {
  saveAccent(id, true, "user")
}

/** Applies the cursor treatment, stores it in this origin and the machine copy, and tells the desk. */
export function setAvatarCursor(enabled: boolean): void {
  saveAvatarCursor(enabled, true, "user")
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
  accentSource = "default"
  cursorSource = "default"
}

let stop: (() => void) | null = null

export function installAccent(win: Window = window): () => void {
  const stored = storedAppearance()
  const saidAccent = deskAccent()
  if (saidAccent !== null && accentSource !== "user") {
    saveAccent(saidAccent, false, "desk")
  } else if (saidAccent === null) {
    accentSource = stored ? "storage" : "default"
    applyAccent(stored?.accent ?? applied ?? DEFAULT_ACCENT)
  }

  const saidCursor = deskAvatarCursor()
  if (saidCursor !== null && cursorSource !== "user") {
    saveAvatarCursor(saidCursor, false, "desk")
  } else if (saidCursor === null) {
    cursorSource = stored ? "storage" : "default"
    applyAvatarCursor(stored?.avatarCursor ?? appliedCursor ?? true)
  }
  if (stop) return stop

  const offDesk = onDeskAccentChange(() => {
    const said = deskAccent()
    if (said !== null) saveAccent(said, false, "desk")
  })
  const offDeskCursor = onDeskCursorChange(() => {
    const said = deskAvatarCursor()
    if (said !== null) saveAvatarCursor(said, false, "desk")
  })
  const onStorage = (event: StorageEvent) => {
    if (event.key === APPEARANCE_KEY || event.key === null) {
      if (storedAppearance()) {
        accentSource = "storage"
        cursorSource = "storage"
      }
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
