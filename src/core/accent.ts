/**
 * The accent color the chrome wears, chosen by a person on the start screen.
 *
 * The palette switches on one attribute, `data-de-accent="<id>"` on `<html>`
 * and on `.de-root` (`accentCss` in `tokens.ts`). The default, indigo, writes
 * no attribute, so the editor that never heard of a choice paints exactly as
 * it always did. The avatar's tones go on `<html>` for every accent, the
 * default included, so an avatar drawn anywhere in the chrome has its colors.
 *
 * Stored machine-wide, not per app: `designlayer.appearance` is in the
 * machine copy (`SYNCED_PREFIXES` in `app-scope.ts`), so an editor on any
 * origin, and the start screen that writes it, agree after a boot. Two live
 * updates on top of that: the desk tells its frames when the choice changes
 * (`DESK_ACCENT_MESSAGE`), and another tab on this origin changes the stored
 * key, which reaches this one as a `storage` event.
 */

import { avatarToneDeclarations, accentHex, DEFAULT_ACCENT, isAccentId, type AccentId } from "./accent-colors"
import { readStored, writeStored } from "./app-scope"
import { deskAccent, onDeskAccentChange } from "../shell/desk"

/** The stored value: `JSON.stringify({ accent })`. The start screen writes the same key. */
export const APPEARANCE_KEY = "designlayer.appearance"

let applied: AccentId | null = null
const listeners = new Set<(accent: AccentId) => void>()

const normalize = (value: unknown): AccentId => (isAccentId(value) ? value : DEFAULT_ACCENT)

/**
 * The stored accent: null when nothing is stored or storage is blocked, the
 * default when what is stored does not parse or names no accent.
 */
function storedAccent(): AccentId | null {
  const raw = readStored(APPEARANCE_KEY)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return normalize(parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).accent : null)
  } catch {
    return DEFAULT_ACCENT
  }
}

/**
 * The accent this editor shows: the stored one, else the last applied (storage
 * blocked), else the default.
 */
export function currentAccent(): AccentId {
  return storedAccent() ?? applied ?? DEFAULT_ACCENT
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

/** Applies `id`, then stores it, so this origin and the machine copy keep it. */
export function setAccent(id: unknown): void {
  const accent = normalize(id)
  applyAccent(accent)
  // An unchanged value is not written: a fresh stamp would win a merge it has no claim to.
  if (storedAccent() !== accent) writeStored(APPEARANCE_KEY, JSON.stringify({ accent }))
}

export function onAccentChange(listener: (accent: AccentId) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

let stop: (() => void) | null = null

/**
 * The boot: applies the stored accent, takes what the desk has said (it can
 * speak before the chrome is drawn; `followDeskName` keeps it), and follows
 * the desk and other tabs from then on. Run it once the editor root exists,
 * and again once the machine copy is in (`hydrateScoped`); a second run only
 * re-applies. Returns the way to stop following, for tests.
 */
export function installAccent(win: Window = window): () => void {
  applyAccent(currentAccent())
  if (stop) return stop
  const fromDesk = () => {
    const said = deskAccent()
    if (said !== null) setAccent(said)
  }
  fromDesk()
  const offDesk = onDeskAccentChange(fromDesk)
  // Another tab of this origin wrote the key; it is already stored, so this only applies it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === APPEARANCE_KEY || event.key === null) applyAccent(currentAccent())
  }
  win.addEventListener("storage", onStorage)
  stop = () => {
    offDesk()
    win.removeEventListener("storage", onStorage)
    stop = null
  }
  return stop
}
