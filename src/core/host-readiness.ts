/**
 * Waits until the host framework has claimed the DOM.
 *
 * The editor is injected outside the app, so it cannot use a host component's
 * effect as a readiness signal. Next's `afterInteractive` contract also allows
 * a script to run after only part of the page has hydrated. Each framework does
 * leave a mark on the elements it owns, and that mark is the narrow signal we
 * need before changing attributes on `<html>` or adding editor chrome to
 * `<body>`.
 *
 *   React   — a Fiber/props expando on every claimed host element.
 *   Angular — `ng-version` on the element it bootstrapped into.
 *
 * Asking the wrong question is not a harmless miss: nothing in an Angular page
 * ever grows a `__reactFiber$`, so the poll below ran to its full ten-second
 * timeout on EVERY load and the editor appeared ten seconds after the app did.
 * It worked, so it never failed a test — it was just slow enough to feel broken.
 */

import { config } from "./config"
import { after, EDITOR_ROOT_SELECTOR } from "./dom"

const REACT_HOST_PREFIXES = ["__reactFiber$", "__reactProps$"]
const MAX_ELEMENTS_TO_SCAN = 128
const DEFAULT_TIMEOUT_MS = 10_000

/*
 * The editor's own roots, plus Next's dev overlay: React-rendered trees that
 * are not the app, so their expandos are not the app's claim.
 */
const NOT_THE_APP = `${EDITOR_ROOT_SELECTOR}, nextjs-portal`

function isEditorTree(element: Element): boolean {
  return element.closest(NOT_THE_APP) !== null
}

function hasReactHostMarker(element: Element): boolean {
  return Object.getOwnPropertyNames(element).some((name) =>
    REACT_HOST_PREFIXES.some((prefix) => name.startsWith(prefix))
  )
}

/**
 * Angular stamps `ng-version` on the element it bootstrapped into, once, at the
 * end of bootstrap — the same "this subtree is mine now" claim React's expando
 * makes, and it arrives at the same moment in the page's life.
 */
function hasAngularHostMarker(element: Element): boolean {
  return element.hasAttribute("ng-version")
}

function markerFor(framework: string): (element: Element) => boolean {
  return framework === "angular" ? hasAngularHostMarker : hasReactHostMarker
}

const NOT_MARKUP = new Set(["SCRIPT", "NOSCRIPT", "TEMPLATE", "STYLE", "LINK"])
const SVG_NS = "http://www.w3.org/2000/svg"

function skipSubtree(element: Element, root: Document): boolean {
  // `<head>`, inline `<svg>` sprites, and non-markup tags never host a
  // framework mount root; skipping their internals keeps the scan budget for
  // real app containers.
  return element === root.head || element.namespaceURI === SVG_NS || NOT_MARKUP.has(element.tagName)
}

/**
 * The first host-owned element, breadth-first from `<html>`, or null while
 * nothing has been hydrated or client-rendered yet.
 *
 * Direct children of `<body>` are scanned first and then walked round-robin so
 * a large static header or inline `<svg>` sprite ahead of `<div id="root">`
 * cannot spend the whole scan budget before the app container is reached.
 */
export function findHostClaim(
  root: Document = document,
  framework: string = config.host.framework
): Element | null {
  const claimed = markerFor(framework)
  let scanned = 0
  const visit = (el: Element): boolean => {
    scanned += 1
    return claimed(el)
  }
  for (const top of [root.documentElement, root.head, root.body]) {
    if (top && !isEditorTree(top) && visit(top)) return top
  }
  const queues: Element[][] = []
  for (const child of Array.from(root.body?.children ?? [])) {
    if (isEditorTree(child)) continue
    if (visit(child)) return child
    if (!skipSubtree(child, root) && child.children.length) queues.push(Array.from(child.children))
  }
  const budget = Math.max(MAX_ELEMENTS_TO_SCAN, queues.length * 4)
  while (queues.length && scanned < budget) {
    for (let i = 0; i < queues.length && scanned < budget; ) {
      const q = queues[i]
      const el = q.shift()!
      if (!isEditorTree(el)) {
        if (visit(el)) return el
        if (!skipSubtree(el, root) && el.children.length) q.push(...el.children)
      }
      if (!q.length) queues.splice(i, 1)
      else i += 1
    }
  }
  return null
}

/**
 * True when the page arrived with markup in `<body>` for a framework to take
 * over — the only kind of page that can hydrate.
 *
 * Read when this script evaluates, which is the end of `<body>`: everything the
 * server sent is parsed by then and nothing the app renders exists yet. A
 * client-rendered app ships an empty container (`<div id="root"></div>`); a
 * server-rendered one ships the page. A container holding a static spinner
 * reads as markup too, which only costs that page the slower, older path.
 */
export function hasServerMarkup(root: Document = document): boolean {
  for (const child of root.body?.children ?? []) {
    if (NOT_MARKUP.has(child.tagName) || isEditorTree(child)) continue
    if (child.firstElementChild || child.textContent?.trim()) return true
  }
  return false
}

function reactContainerKey(node: object): string | undefined {
  return Object.getOwnPropertyNames(node).find((name) => name.startsWith("__reactContainer$"))
}

/**
 * Whether React may still be hydrating the root that owns `claim`.
 *
 * `createRoot` and `hydrateRoot` both stamp their container with the root's
 * HostRoot fiber, and that root's state says whether it is still dehydrated.
 * The App Router hydrates the whole `document`, which can only mean hydration.
 * A claim with no container above it is not something this can vouch for, so
 * it answers yes and keeps the wait.
 */
function mayBeHydrating(claim: Element, root: Document = document): boolean {
  if (reactContainerKey(root)) return true
  let node: Element | null = claim
  while (node) {
    const key = reactContainerKey(node)
    if (key) {
      const fiber = (node as unknown as Record<string, any>)[key]
      return fiber?.stateNode?.current?.memoizedState?.isDehydrated !== false
    }
    node = node.parentElement
  }
  return true
}

const BACKGROUND_POLL_MS = 100

function afterTwoPaints(resolve: () => void, deadlineMs: number): void {
  let done = false
  let frame = 0
  const finish = () => {
    if (done) return
    done = true
    if (frame) cancelAnimationFrame(frame)
    clearTimeout(fallback)
    resolve()
  }
  const waitMs = document.hidden ? Math.min(deadlineMs, BACKGROUND_POLL_MS) : deadlineMs
  const fallback = after(Math.max(0, waitMs), finish)
  frame = requestAnimationFrame(() => {
    if (!done) frame = requestAnimationFrame(finish)
  })
}

export function whenHostHydrated(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
  const framework = config.host.framework
  if (framework === "html") {
    if (document.readyState !== "loading") return Promise.resolve()
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        document.removeEventListener("DOMContentLoaded", finish)
        resolve()
      }
      const timer = after(timeoutMs, finish)
      document.addEventListener("DOMContentLoaded", finish, { once: true })
    })
  }
  const slow = framework === "angular" || hasServerMarkup()
  const started = performance.now()
  return new Promise((resolve) => {
    let observer: MutationObserver | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let pollFrame = 0
    let pollTimer: ReturnType<typeof setTimeout> | null = null
    let settled = false
    const settle = (claim: Element | null) => {
      if (settled) return
      settled = true
      observer?.disconnect()
      if (timer !== null) clearTimeout(timer)
      if (pollTimer !== null) clearTimeout(pollTimer)
      if (pollFrame) cancelAnimationFrame(pollFrame)
      if (claim && !slow && !mayBeHydrating(claim)) resolve()
      else afterTwoPaints(resolve, Math.max(0, timeoutMs - (performance.now() - started)))
    }
    const claim = findHostClaim(document, framework)
    if (claim) return settle(claim)

    if (slow) {
      const arm = () => {
        pollFrame = requestAnimationFrame(poll)
        if (document.hidden) pollTimer = after(BACKGROUND_POLL_MS, poll)
      }
      const poll = () => {
        if (settled) return
        if (pollFrame) cancelAnimationFrame(pollFrame)
        pollFrame = 0
        if (pollTimer !== null) clearTimeout(pollTimer)
        pollTimer = null
        const found = findHostClaim(document, framework)
        if (found || performance.now() - started >= timeoutMs) return settle(found)
        arm()
      }
      timer = after(timeoutMs, () => settle(findHostClaim(document, framework)))
      arm()
      return
    }
    observer = new MutationObserver(() => {
      const found = findHostClaim(document, framework)
      if (found) settle(found)
    })
    observer.observe(document, { childList: true, subtree: true })
    timer = after(timeoutMs, () => settle(null))
  })
}
