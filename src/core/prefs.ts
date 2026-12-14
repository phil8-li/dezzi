import { appScope } from "./app-scope"

/**
 * The editor's own preferences in `localStorage`: the theme, the panel widths,
 * the launcher's corner — plus per-prototype layout state kept in
 * `sessionStorage` for the current app session (toolbar position, open side
 * panels, selected panel tabs).
 *
 * One guard for all of them, because every one of them needs the same one.
 * Storage does not return null when an origin's storage is blocked —
 * Safari with cross-site tracking prevention, Chrome with third-party cookies
 * off and this overlay served from the proxy, or any browser in a hardened
 * profile — it THROWS on property access, and these reads run during boot. An
 * unguarded read there does not cost a preference, it costs the whole editor.
 * So a read that fails answers null (the caller's default wins) and a write
 * that fails is dropped (the gesture still worked; it just will not outlive
 * the reload).
 *
 * Per editor origin, and that is a known limit rather than a choice: each app
 * runs its editor on its own proxy port, so two apps keep two themes.
 */

/** The stored string, or null when there is none or storage is blocked. */
export function readPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Blocked or full storage: see the note above.
  }
}

/**
 * The stored JSON, passed through `parse`, or null when there is none, it does
 * not parse, or `parse` rejects it. `parse` is where the caller validates the
 * shape: a hand-edited or stale entry must not mount the editor broken.
 */
export function readJsonPref<T>(key: string, parse: (value: unknown) => T | null): T | null {
  const raw = readPref(key)
  if (!raw) return null
  try {
    return parse(JSON.parse(raw))
  } catch {
    return null
  }
}

export function writeJsonPref(key: string, value: unknown): void {
  writePref(key, JSON.stringify(value))
}

/** Editor chrome layout remembered per prototype for the active app session. */
export interface ChromeSessionState {
  layersOpen?: boolean
  inspectorOpen?: boolean
  leftTab?: string
  inspectorTab?: string
  toolbarPosition?: { x: number; y: number } | null
}

const CHROME_SESSION_PREFIX = "dezzi:session-chrome:"

/** Keyed by prototype (`appScope`), never by route, so refreshes and in-app navigation keep chrome layout without leaking across prototypes. */
export function chromeSessionKey(): string {
  return `${CHROME_SESSION_PREFIX}${appScope()}`
}

function readSessionPref(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function writeSessionPref(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value)
  } catch {
    // Blocked or full storage: keep working in memory for this page load.
  }
}

function parsePoint(value: unknown): { x: number; y: number } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  const { x, y } = value as { x?: unknown; y?: unknown }
  if (typeof x !== "number" || typeof y !== "number") return null
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

function parseChromeSession(value: unknown): ChromeSessionState | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const out: ChromeSessionState = {}
  if (typeof raw.layersOpen === "boolean") out.layersOpen = raw.layersOpen
  if (typeof raw.inspectorOpen === "boolean") out.inspectorOpen = raw.inspectorOpen
  if (typeof raw.leftTab === "string" && raw.leftTab.length > 0) out.leftTab = raw.leftTab
  if (typeof raw.inspectorTab === "string" && raw.inspectorTab.length > 0) out.inspectorTab = raw.inspectorTab
  const toolbarPosition = parsePoint(raw.toolbarPosition)
  if (toolbarPosition) out.toolbarPosition = toolbarPosition
  return out
}

export function readChromeSession(): ChromeSessionState {
  const raw = readSessionPref(chromeSessionKey())
  if (!raw) return {}
  try {
    return parseChromeSession(JSON.parse(raw)) ?? {}
  } catch {
    return {}
  }
}

export function writeChromeSession(patch: Partial<ChromeSessionState>): void {
  const next: ChromeSessionState = { ...readChromeSession(), ...patch }
  if (next.toolbarPosition === null) delete next.toolbarPosition
  writeSessionPref(chromeSessionKey(), JSON.stringify(next))
}
