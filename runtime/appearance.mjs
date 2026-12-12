/**
 * The person's accent color, for the pages Node renders.
 *
 * The editor keeps the choice in the browser under `dezzi.appearance`
 * (`src/core/accent.ts`) and its scoped storage copies that key to the machine
 * store (`runtime/app-storage.mjs`), so every editor origin reads the same
 * value at boot. The start screen and the Mac desk have no storage of their
 * own that an editor can reach, so they read and write the machine store
 * directly, here. One key, one value, three readers.
 *
 * This file does not know the list of accents: `dist/tokens.mjs` owns it, and
 * a page that renders without that bundle must still start. It checks the
 * shape only, and a caller falls back to the default for an id it does not
 * know.
 */

import { mergeEntries, readEntries } from "./app-storage.mjs"

export const APPEARANCE_KEY = "dezzi.appearance"

const ID = /^[a-z]{1,24}$/

function stored() {
  const entry = readEntries().find((item) => item.key === APPEARANCE_KEY && !item.deleted)
  if (!entry) return {}
  try {
    const value = JSON.parse(entry.value)
    return value && typeof value === "object" && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

/** The stored accent id, or null when none is stored or the store cannot be read. */
export function readAccent() {
  const { accent } = stored()
  return typeof accent === "string" && ID.test(accent) ? accent : null
}

/** The stored Mac-app theme ("light" or "dark"), or null to follow the Mac's appearance. */
export function readDeskTheme() {
  const { deskTheme } = stored()
  return deskTheme === "light" || deskTheme === "dark" ? deskTheme : null
}

/**
 * Store an accent id. Other fields of the stored object are kept, so a later
 * appearance setting can share the key. False when the id is not an id or the
 * store refused the write.
 */
export function writeAccent(accent) {
  if (typeof accent !== "string" || !ID.test(accent)) return false
  const value = JSON.stringify({ ...stored(), accent })
  return mergeEntries([{ key: APPEARANCE_KEY, value, updatedAt: Date.now() }]).accepted === 1
}

/**
 * Store the Mac-app theme ("light" or "dark") under the shared appearance key,
 * keeping every other field intact. False when the value is invalid or refused.
 */
export function writeDeskTheme(deskTheme) {
  if (deskTheme !== "light" && deskTheme !== "dark") return false
  const value = JSON.stringify({ ...stored(), deskTheme })
  return mergeEntries([{ key: APPEARANCE_KEY, value, updatedAt: Date.now() }]).accepted === 1
}
