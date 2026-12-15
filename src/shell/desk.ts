/**
 * Dezzi.app, from the chrome's side.
 *
 * The Mac app (desktop/mac) is one window of tabs, each an iframe of an editor
 * like this one, served by a "desk" on another loopback port. The same editor
 * can be open there or in a browser tab, and the toolbar offers the move in
 * one direction: out of a browser tab and into the app. Inside the app there
 * is nowhere better to send it, so the control is not drawn there at all.
 *
 * Moving is a hand-off rather than a copy. The vendor's socket takes one
 * client, so the app's frame connecting is what disconnects this tab — nothing
 * here has to close it, and nothing could: a script may only close windows a
 * script opened.
 */

import { setGivenAppName } from "../core/app-name"
import { config } from "../core/config"
import type { ThemeName } from "../core/tokens"

/**
 * What the desk names each tab's frame, followed by the tab's id.
 *
 * Any page can name a frame, so the name decides nothing where the browser
 * reports the parent's origin (`ancestorOrigins`, which Chrome, the app's only
 * browser, always does); see `deskOrigin`. It is the fallback where that
 * property is missing.
 */
export const DESK_FRAME_PREFIX = "dezzi-desk:"

/**
 * The `type` of the message the desk posts with a key typed on its tab strip.
 *
 * The editor is a cross-origin frame in the app, so a key pressed while focus
 * is in the shell never reaches it. The shell posts every key it does not use
 * itself, and `shell/way-back.ts` answers the editor's keys among them.
 * desktop/mac/shell-page.mjs spells the same string.
 */
export const DESK_KEY_MESSAGE = "dezzi-desk:key"

/**
 * The `type` of the message the desk posts with this tab's name: the one the
 * person gave it, or null for the folder's. Sent when the frame says what it
 * shows and again after each rename, so the editor names the app the way its
 * tab does (`followDeskName`). desktop/mac/shell-page.mjs spells the same
 * string.
 */
export const DESK_NAME_MESSAGE = "dezzi-desk:name"

/**
 * The `type` of the message the desk exchanges with its tabs for light or dark
 * mode: "light" or "dark". The desk posts the Mac's appearance (no `explicit`
 * flag) when a frame loads and when the appearance changes, and relays an
 * explicit choice (`explicit: true`) made in any desk tab or window to every
 * other tab (editors and Home) so the whole Mac app switches as one. An editor
 * in a desk tab posts this back on a theme toggle (`tellDeskTheme`).
 * desktop/mac/shell-page.mjs spells the same string.
 */
export const DESK_THEME_MESSAGE = "dezzi-desk:theme"

/** The desk's scheme as it last said it; null outside the desk and before it speaks. */
let deskScheme: ThemeName | null = null
/** True when `deskScheme` came from an explicit choice in the Mac app rather than OS appearance. */
let deskSchemeExplicit = false
const deskThemeListeners = new Set<() => void>()

export function deskTheme(): ThemeName | null {
  return deskScheme
}

export function deskThemeExplicit(): boolean {
  return deskSchemeExplicit
}

export function onDeskThemeChange(listener: () => void): () => void {
  deskThemeListeners.add(listener)
  return () => deskThemeListeners.delete(listener)
}

/** Test seam: forget what the desk said. */
export function resetDeskThemeForTest(): void {
  deskScheme = null
  deskSchemeExplicit = false
}

/**
 * Tell the desk this editor switched to `theme`, so the top bar, Home and
 * sibling tabs follow together. `restore: true` reports a previously stored
 * per-origin choice at boot without overriding an explicit theme the desk
 * already holds.
 */
export function tellDeskTheme(
  theme: ThemeName,
  options: { restore?: boolean } = {},
  win: Window = window
): void {
  const target = deskOrigin(win)
  if (!target) return
  if (!options.restore) {
    deskScheme = theme
    deskSchemeExplicit = true
  }
  const payload = options.restore
    ? { type: DESK_THEME_MESSAGE, theme, restore: true }
    : { type: DESK_THEME_MESSAGE, theme }
  win.parent.postMessage(payload, target)
}

/**
 * The `type` of the message the desk exchanges with its frames for the accent
 * color a person chose in the Changes tab: sent from the editor to the desk
 * (`tellDeskAccent`), then forwarded by the desk to every other frame (editors
 * and Home) and to every frame when it loads. Kept here, as the desk said it,
 * until `core/accent.ts` applies and stores it; the message can arrive before
 * the chrome is drawn. desktop/mac/shell-page.mjs spells the same string.
 */
const DESK_ACCENT_MESSAGE = "dezzi-desk:accent"

let deskAccentValue: string | null = null
const deskAccentListeners = new Set<() => void>()

/** The accent id the desk last sent, unchecked; null outside the desk and before it speaks. */
export function deskAccent(): string | null {
  return deskAccentValue
}

export function onDeskAccentChange(listener: () => void): () => void {
  deskAccentListeners.add(listener)
  return () => deskAccentListeners.delete(listener)
}

/** Test seam: forget what the desk said. */
export function resetDeskAccentForTest(): void {
  deskAccentValue = null
}

/** Tell the desk this editor picked `accent`, so the strip, Home and sibling tabs follow live. */
export function tellDeskAccent(accent: string, win: Window = window): void {
  const target = deskOrigin(win)
  if (!target) return
  win.parent.postMessage({ type: DESK_ACCENT_MESSAGE, accent }, target)
}

/**
 * The `type` of the message the desk relays between editor tabs for the
 * Avatar cursor setting: true for the branded avatar cursor, false for the
 * standard cursor. desktop/mac/shell-page.mjs spells the same string.
 */
const DESK_CURSOR_MESSAGE = "dezzi-desk:cursor"

let deskCursorValue: boolean | null = null
const deskCursorListeners = new Set<() => void>()

/** The cursor setting the desk last relayed; null outside the desk and before it speaks. */
export function deskAvatarCursor(): boolean | null {
  return deskCursorValue
}

export function onDeskCursorChange(listener: () => void): () => void {
  deskCursorListeners.add(listener)
  return () => deskCursorListeners.delete(listener)
}

/** Test seam: forget what the desk relayed for the cursor. */
export function resetDeskCursorForTest(): void {
  deskCursorValue = null
}

/** Tell the desk this editor toggled the avatar cursor, so sibling editor tabs follow live. */
export function tellDeskCursor(avatar: boolean, win: Window = window): void {
  const target = deskOrigin(win)
  if (!target) return
  win.parent.postMessage({ type: DESK_CURSOR_MESSAGE, avatar }, target)
}

/**
 * The `type` of the message this editor posts with one of the desk's tab keys
 * typed in it: ⌘1–9, ⌘T, ⌘W and ⌘R.
 *
 * They are the desk's keys, as Chrome's tab keys are Chrome's, and Chrome's
 * work wherever focus is. Inside the app focus is in this frame nearly always,
 * because the desk puts it here, and a key typed in a cross-origin frame never
 * reaches the page around it. desktop/mac/shell-page.mjs spells the same
 * string.
 */
export const DESK_TAB_KEY_MESSAGE = "dezzi-desk:tab-key"

/**
 * The `type` of the message the desk posts to the active editor frame for Find
 * in page (`⌘F`, `⌘G`, `⇧⌘G`, `⌘E`), triggered from the Mac app's Edit menu or
 * typed while focus is on the tab strip. desktop/mac/shell-page.mjs spells the
 * same string.
 */
export const DESK_FIND_MESSAGE = "dezzi-desk:find"

/**
 * Whether a press is one of the desk's tab keys. The shell matches the same
 * keys (`tabKey` in desktop/mac/shell-page.mjs), with ⌃ as well as ⌘; only ⌘
 * is taken here, because ⌃T transposes two letters in a Mac text field.
 */
export function isDeskTabKey(event: KeyboardEvent): boolean {
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return false
  return /^[1-9twr]$/i.test(event.key)
}

/**
 * The `type` of the message this editor posts to the desk: which app the frame
 * is showing, and on which page.
 *
 * The desk used to guess. It relabeled a Home tab only while the window had
 * focus, only if no other tab was on the same editor (and every editor then
 * shared one proxy port), and never followed a switch made inside the frame. So a tab
 * that showed one app kept the name "Home", or the name of the app before. The
 * frame knows what it shows; it says so on load and on every page change.
 * desktop/mac/shell-page.mjs spells the same string.
 */
const DESK_SHOWING_MESSAGE = "dezzi-desk:showing"

/**
 * The `type` of the message this editor posts to the desk with the framed
 * prototype's current favicon URL (or null when the document declares none),
 * so the Mac app tab strip shows each prototype's own mark. Kept separate from
 * `DESK_SHOWING_MESSAGE` so dynamic `<link rel="icon">` changes and async
 * `blob:` conversions update the tab without re-claiming or resetting the
 * frame's handed-down name, theme, accent and cursor state.
 * desktop/mac/shell-page.mjs spells the same string.
 */
export const DESK_ICON_MESSAGE = "dezzi-desk:icon"

/**
 * The `type` of the message this editor posts to ask the desk to show another
 * editor's URL.
 *
 * Inside the app every editor runs at once, one per app, each in its own tab.
 * A frame that navigated itself to another editor put a second copy of that
 * editor in the window, and the vendor's socket takes one client, so the copy
 * disconnected the tab that was already showing it. The desk knows which tab
 * shows which editor: it selects that tab, or opens the URL in a new tab when
 * no tab shows it. It never replaces the sending tab, so this document and the
 * unsent edits it holds stay. desktop/mac/shell-page.mjs spells the same
 * string.
 */
const DESK_GO_MESSAGE = "dezzi-desk:go"

/**
 * The origins the desk can be on: the one the prelude names, and the same port
 * on the other loopback spelling.
 *
 * The desk moved from `127.0.0.1` to `localhost` so that editor frames are
 * same-site with it, and a desk window opened before the app was reinstalled
 * is still on the old host. Both are this machine's loopback, so the port is
 * the part that names the desk.
 */
function deskOrigins(): string[] {
  const desk = config.deskUrl
  if (!desk) return []
  try {
    const url = new URL(desk)
    const other = url.hostname === "localhost" ? "127.0.0.1" : url.hostname === "127.0.0.1" ? "localhost" : null
    return other ? [url.origin, `${url.protocol}//${other}${url.port ? `:${url.port}` : ""}`] : [url.origin]
  } catch {
    return [desk]
  }
}

/**
 * Whether a message from `origin` may speak for the desk.
 *
 * The configured desk origins, the same rule `deskOrigin` applies to messages
 * going the other way. With no desk named (an editor process started without
 * the Mac app's plist) nothing qualifies. Trusting any loopback page there let
 * a page on another port (the unproxied dev server, any local server) frame the
 * editor and drive its keymap; only desktop/mac/shell-page.mjs sends these
 * messages, and it is a desk the prelude names. The MCP App's panel sends none:
 * it reaches the editor through its ticket (server/app-ticket.mjs).
 */
export function isDeskOrigin(origin: string): boolean {
  return deskOrigins().includes(origin)
}

/**
 * The desk page's origin, for a message only the desk may read, or null when
 * this frame's parent is not the desk.
 *
 * The parent's origin decides, not the frame's name. Any page can frame an
 * editor and name the frame `dezzi-desk:x`, and a check on the name alone
 * posted the app's name and the page path to whatever origin that page was on.
 * `ancestorOrigins` is set by the browser, so a page cannot forge it. Where it
 * is missing (not Chrome, which the app never is) the name is all there is, and
 * the message is aimed at the prelude's desk origin, so the browser delivers it
 * to nothing else.
 */
const observedDeskOrigins = new WeakMap<Window, string>()
const deskFollowDisposers = new WeakMap<Window, () => void>()

function deskOrigin(win: Window): string | null {
  if (win.parent === win) return null
  // Typed as always present; jsdom and Firefox have no such property.
  const ancestors: DOMStringList | undefined = win.location.ancestorOrigins
  if (ancestors) {
    const parent = ancestors.length > 0 ? ancestors[0] : null
    return parent && deskOrigins().includes(parent) ? parent : null
  }
  if (!win.name.startsWith(DESK_FRAME_PREFIX)) return null
  // Prefer a verified loopback origin already seen from the desk window so the
  // alternate loopback spelling (`localhost` vs `127.0.0.1`) still matches.
  return observedDeskOrigins.get(win) ?? config.deskUrl
}

export function tellDesk(name: string | null, page: string, win: Window = window): void {
  const target = deskOrigin(win)
  if (!target) return
  win.parent.postMessage({ type: DESK_SHOWING_MESSAGE, name, page }, target)
}

/** Tell the desk this prototype's favicon URL (`http:`, `https:`, or `data:image/...`), or null when none is declared. */
export function tellDeskIcon(icon: string | null, win: Window = window): void {
  const target = deskOrigin(win)
  if (!target) return
  win.parent.postMessage({ type: DESK_ICON_MESSAGE, icon }, target)
}

/**
 * Takes the tab name (`DESK_NAME_MESSAGE`), the scheme
 * (`DESK_THEME_MESSAGE`) and the accent (`DESK_ACCENT_MESSAGE`) the desk
 * sends. Idempotent per window; returns its disposer.
 */
export function followDeskName(win: Window = window): () => void {
  const existing = deskFollowDisposers.get(win)
  if (existing) return existing
  const onMessage = (event: MessageEvent) => {
    if (win.parent === win || event.source !== win.parent || !isDeskOrigin(event.origin)) return
    observedDeskOrigins.set(win, event.origin)
    const data: unknown = event.data
    if (typeof data !== "object" || data === null) return
    const message = data as Record<string, unknown>
    if (message.type === DESK_THEME_MESSAGE) {
      const scheme = message.theme === "light" || message.theme === "dark" ? message.theme : null
      const explicit = message.explicit === true
      if (!scheme) return
      if (scheme === deskScheme && explicit === deskSchemeExplicit) return
      deskScheme = scheme
      deskSchemeExplicit = explicit
      for (const listener of [...deskThemeListeners]) listener()
      return
    }
    if (message.type === DESK_ACCENT_MESSAGE) {
      if (typeof message.accent !== "string") return
      deskAccentValue = message.accent.slice(0, 40)
      for (const listener of [...deskAccentListeners]) listener()
      return
    }
    if (message.type === DESK_CURSOR_MESSAGE) {
      if (typeof message.avatar !== "boolean") return
      deskCursorValue = message.avatar
      for (const listener of [...deskCursorListeners]) listener()
      return
    }
    if (message.type !== DESK_NAME_MESSAGE) return
    setGivenAppName(typeof message.name === "string" ? message.name.slice(0, 80) : null)
  }
  win.addEventListener("message", onMessage)
  const dispose = (): void => {
    if (deskFollowDisposers.get(win) !== dispose) return
    deskFollowDisposers.delete(win)
    win.removeEventListener("message", onMessage)
  }
  deskFollowDisposers.set(win, dispose)
  return dispose
}

/**
 * Hands one of the desk's tab keys to the desk. False when the press is not
 * one, or this is not one of the app's tabs, and the key stays with the page.
 */
export function handToDesk(event: KeyboardEvent, win: Window = window): boolean {
  if (!isDeskTabKey(event)) return false
  const target = deskOrigin(win)
  if (!target) return false
  win.parent.postMessage(
    {
      type: DESK_TAB_KEY_MESSAGE,
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    },
    target
  )
  return true
}

/**
 * Hands `url` to the desk instead of navigating this frame. False when this is
 * not one of the app's tabs, or the desk's origin is unknown, and the caller
 * navigates itself.
 */
export function goInDesk(url: string, win: Window = window): boolean {
  const target = deskOrigin(win)
  if (!target) return false
  win.parent.postMessage({ type: DESK_GO_MESSAGE, url }, target)
  return true
}

/**
 * True when this editor is one of the Mac app's tabs rather than a browser tab.
 *
 * The same rule as the messages, so a frame that is told it is in the desk is
 * always a frame whose `goInDesk` is delivered: the chooser skips its discard
 * warning on this answer, and a go that then fell back to navigating would
 * lose the edits the warning was for.
 */
export function isInDesk(win: Window = window): boolean {
  return deskOrigin(win) !== null
}

type DeskAnswer =
  /** `delivered` is how many app windows took the page: 0 while the app is still starting. */
  | { ok: true; delivered: number }
  /** `refused` carries the desk's own sentence; `unreachable` means nothing answered. */
  | { ok: false; reason: "refused" | "unreachable"; message?: string }

/**
 * Ask the desk to open `url` in the app and bring the app forward.
 *
 * The body is a JSON string sent as text/plain, which keeps the POST a simple
 * cross-origin request with no preflight. The desk echoes the CORS header for
 * loopback origins only, and refuses every other origin before it reads the
 * body (desktop/mac/desk-server.mjs `isLocalRequest`).
 *
 * The timeout is for a desk that accepted the connection and then hung. A desk
 * that is not running refuses the connection at once.
 */
export async function openInDesk(url: string, timeoutMs = 4000): Promise<DeskAnswer> {
  const desk = config.deskUrl
  if (!desk) return { ok: false, reason: "unreachable" }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${desk}/api/open`, {
      method: "POST",
      body: JSON.stringify({ url }),
      cache: "no-store",
      signal: controller.signal,
    })
    const body: unknown = await response.json().catch(() => null)
    const answer = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {}
    if (response.ok && answer.ok === true) {
      return { ok: true, delivered: typeof answer.delivered === "number" ? answer.delivered : 0 }
    }
    return {
      ok: false,
      reason: "refused",
      message: typeof answer.error === "string" ? answer.error : undefined,
    }
  } catch {
    return { ok: false, reason: "unreachable" }
  } finally {
    clearTimeout(timer)
  }
}
