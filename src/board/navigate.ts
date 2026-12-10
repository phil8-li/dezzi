/**
 * Moving the LIVE document to another page, without a reload when the app can
 * do it.
 *
 * By the time this runs the board is showing that page's frame at exactly the
 * canvas rect, so whatever the live document does underneath is hidden until
 * the board fades. A client-side route change is worth reaching for, because a
 * full reload throws away the app's state and the editor with it — and costs a
 * second or more of boot on the way back.
 *
 * In order:
 *
 *  1. Next's router, when the page exposes one (`window.next.router`, the Pages
 *     Router). Seen to work when the pathname arrives.
 *  2. `history.pushState` plus a `popstate`, which is how React Router, Angular
 *     and hand-rolled routers hear about a URL they did not change themselves.
 *     The URL moves either way, so this attempt is only believed when the PAGE
 *     changes — the app's text differs from what it was a moment ago.
 *  3. `location.assign`, where paint holding keeps the full-size frame on
 *     screen until the new document paints.
 *
 * A hash router's route on the same document (`/#/billing` from `/#/home`)
 * skips all three: setting `location.hash` is the navigation such a router
 * listens for, and `pushState` would not fire the `hashchange` some of them
 * wait on. It is believed only when the page changes, like the popstate, and
 * a hash nobody routed is reloaded — `assign` to a URL that differs only in
 * its fragment would scroll, not load.
 *
 * Clicking one of the app's own links is NOT on the list, though every client
 * router intercepts its anchors. While the board is up the editor is not
 * intercepting the page, and in that state the shell's `restoreChromeFocus`
 * declaws every event aimed at the app so the vendor's guard cannot swallow it
 * — which also takes `preventDefault` away from the app's own click handler.
 * The router would route AND the browser would follow the href: a reload with
 * extra steps.
 *
 * The window, the clock and the frame scheduler are injected so the order can
 * be pinned without a browser.
 */

import { CHROME_ATTR } from "../core/dom"
import { hashBase, normalizePath, normalizeRoute } from "./pages"

type NavigateStrategy = "router" | "popstate" | "hash" | "assign" | "aborted"

export interface NavigateWindow {
  next?: { router?: { push?: (path: string) => unknown } }
  location: {
    pathname: string
    origin: string
    hash?: string
    assign(url: string): void
    reload?(): void
  }
  history?: {
    pushState(data: unknown, unused: string, url?: string): void
    replaceState?(data: unknown, unused: string, url?: string): void
  }
  document: Document
  scrollTo(x: number, y: number): void
  dispatchEvent?(event: Event): boolean
  PopStateEvent?: typeof PopStateEvent
}

interface NavigateEnv {
  window: NavigateWindow
  /** Resolves on the next frame. */
  frame?: () => Promise<void>
  now?: () => number
  /** How long the router may take to change the pathname. */
  timeoutMs?: number
  /** How long a `popstate` may take to change the page. */
  popstateTimeoutMs?: number
  /** Aborts polling and prevents fallback reloads once the board closes early. */
  signal?: AbortSignal
}

interface ResolvedNavigateEnv {
  window: NavigateWindow
  frame: () => Promise<void>
  now: () => number
  timeoutMs: number
  popstateTimeoutMs: number
  signal?: AbortSignal
}

const NAVIGATE_TIMEOUT_MS = 2500
const POPSTATE_TIMEOUT_MS = 1200

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()))

export function appText(doc: Document): string {
  let text = ""
  for (const node of Array.from(doc.body?.children ?? [])) {
    if (node.matches(`[${CHROME_ATTR}], script, style, template, noscript, iframe`)) continue
    text += node.textContent ?? ""
    if (text.length > 200000) break
  }
  return text
}

function pageSignature(doc: Document): string {
  const outlet = doc.querySelector("main, [role='main']")
  const raw = outlet ? (outlet.textContent ?? "") : appText(doc)
  const root = outlet ?? doc.body
  const nodes = root ? root.querySelectorAll("*").length : 0
  const headings = root ? Array.from(root.querySelectorAll("h1,h2,h3"), (n) => n.textContent?.trim()).join("|") : ""
  return `${nodes}:${headings}:${raw.replace(/\d+/g, "#").replace(/\s+/g, " ").trim()}`
}

async function arrived(env: ResolvedNavigateEnv, path: string): Promise<boolean> {
  const want = normalizePath(path)
  const start = env.now()
  while (env.now() - start < env.timeoutMs) {
    if (env.signal?.aborted) return false
    if (normalizePath(env.window.location.pathname) === want) return true
    await env.frame()
    if (env.signal?.aborted) return false
  }
  return !env.signal?.aborted && normalizePath(env.window.location.pathname) === want
}

async function pageChanged(env: ResolvedNavigateEnv, before: string): Promise<boolean> {
  const start = env.now()
  while (env.now() - start < env.popstateTimeoutMs) {
    if (env.signal?.aborted) return false
    await env.frame()
    if (env.signal?.aborted) return false
    if (pageSignature(env.window.document) !== before) return true
  }
  return false
}

export async function navigateLive(path: string, input: NavigateEnv): Promise<NavigateStrategy> {
  const env: ResolvedNavigateEnv = {
    frame: nextFrame,
    now: () => performance.now(),
    timeoutMs: NAVIGATE_TIMEOUT_MS,
    popstateTimeoutMs: POPSTATE_TIMEOUT_MS,
    ...input,
  }
  const win = env.window
  if (env.signal?.aborted) return "aborted"

  const target = normalizeRoute(path)
  const cut = target.indexOf("#")
  const sameDocument = cut !== -1 && target.slice(0, cut) === `/${win.location.pathname}`.replace(/\/{2,}/g, "/")
  if (hashBase(target) && sameDocument && typeof win.location.hash === "string") {
    try {
      const before = pageSignature(win.document)
      win.location.hash = target.slice(cut)
      if (await pageChanged(env, before)) return settle(env, "hash")
      if (env.signal?.aborted) return "aborted"
    } catch (error) {
      console.warn("[dezzi]", error)
    }
    if (env.signal?.aborted) return "aborted"
    if (typeof win.location.reload === "function") win.location.reload()
    else win.location.assign(target)
    return "assign"
  }

  const push = win.next?.router?.push
  if (typeof push === "function") {
    try {
      const result = push.call(win.next!.router, path)
      if (result && typeof (result as Promise<unknown>).catch === "function") {
        ;(result as Promise<unknown>).catch((error) => console.warn("[dezzi]", error))
      }
      if (await arrived(env, path)) return settle(env, "router")
      if (env.signal?.aborted) return "aborted"
    } catch (error) {
      console.warn("[dezzi]", error)
    }
    if (env.signal?.aborted) return "aborted"
    win.location.assign(path)
    return "assign"
  }

  const Popstate = win.PopStateEvent ?? (typeof PopStateEvent === "function" ? PopStateEvent : undefined)
  if (win.history && typeof win.dispatchEvent === "function" && Popstate) {
    const priorUrl = `${win.location.pathname}${win.location.hash ?? ""}`
    try {
      const before = pageSignature(win.document)
      win.history.pushState(null, "", path)
      win.dispatchEvent(new Popstate("popstate", { state: null }))
      if (await pageChanged(env, before)) return settle(env, "popstate")
      // Restore URL on abort or failed popstate so no stale history entry remains.
      try {
        win.history.replaceState?.(null, "", priorUrl)
      } catch {
        // Ignore history restrictions.
      }
      if (env.signal?.aborted) return "aborted"
    } catch (error) {
      console.warn("[dezzi]", error)
    }
  }

  if (env.signal?.aborted) return "aborted"
  win.location.assign(path)
  return "assign"
}

async function settle(env: ResolvedNavigateEnv, strategy: NavigateStrategy): Promise<NavigateStrategy> {
  if (env.signal?.aborted) return "aborted"
  try {
    env.window.scrollTo(0, 0)
  } catch {
    // A page that forbids scrolling still navigated.
  }
  await env.frame()
  if (env.signal?.aborted) return "aborted"
  await env.frame()
  return env.signal?.aborted ? "aborted" : strategy
}
