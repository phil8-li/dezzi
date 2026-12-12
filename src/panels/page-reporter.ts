/**
 * The page this document is on, filed with the server under this app, and the
 * Mac app's tab told its name and page.
 *
 * Filed on every change and on the way out. An app that routes with pushState
 * fires no event for it, so a change is also looked for on a timer. Leaving by
 * any route — a reload, a typed address, a closed tab — files the page for the
 * next switch back to this app (`runtime/last-pages.mjs`).
 *
 * Only once the person has used the app itself. An app redirects on load —
 * from its root to its home, from a stale link to a default — and filing that
 * page wrote the app's shared home over the page the person had been working
 * on, so the next switch opened a page that looks like every other copy of the
 * template. Clicks and keys in the editor's own chrome do not count: they are
 * not a choice of page.
 *
 *   unused --pointer or key in the app--> used
 *   per page: unreported --change, 2 s poll, hashchange, popstate, pagehide, a switch--> reported
 *
 * It used to live inside the app chooser, which needed it only to file the
 * page at the moment a switch starts (`report`).
 */

import { config } from "../core/config"
import type { EditorContext } from "../core/context"
import { isChrome, listen, unref } from "../core/dom"
import { withDezziListeners } from "../core/focus"
import { isInDesk, tellDesk, tellDeskIcon } from "../shell/desk"

export interface PageReporter {
  /** Files the current page now, if the app has been used and the page is new. */
  report(): void
  destroy(): void
}

const DATA_IMAGE_ICON =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp)(?:;(?:utf8|charset=[a-z0-9._-]+|base64))*,/i
const MAX_INLINE_ICON_BYTES = 24 * 1024
const MAX_ICON_URL_LENGTH = 2048
const MAX_ICON_DATA_LENGTH = 32768

function isAllowedIconHref(href: string): boolean {
  if (DATA_IMAGE_ICON.test(href)) return href.length <= MAX_ICON_DATA_LENGTH
  if (href.startsWith("blob:")) return href.length <= MAX_ICON_URL_LENGTH
  if (href.length > MAX_ICON_URL_LENGTH) return false
  try {
    const url = new URL(href)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

function matchesIconMedia(link: Element, win: Window): boolean {
  const media = (link.getAttribute("media") ?? "").trim()
  if (!media || media.toLowerCase() === "all" || media.toLowerCase() === "screen") return true
  if (typeof win.matchMedia !== "function") return true
  try {
    return win.matchMedia(media).matches
  } catch {
    return true
  }
}

function scoreIconLink(link: Element, href: string): number {
  const type = (link.getAttribute("type") ?? "").trim().toLowerCase()
  const sizes = (link.getAttribute("sizes") ?? "").trim().toLowerCase()
  const isSvg =
    type === "image/svg+xml" ||
    href.toLowerCase().startsWith("data:image/svg+xml") ||
    /\.svg(?:[?#]|$)/i.test(href)
  if (isSvg) return 100
  const isIco =
    type === "image/x-icon" ||
    type === "image/vnd.microsoft.icon" ||
    /\.ico(?:[?#]|$)/i.test(href)
  if (sizes === "any") return isIco ? 65 : 95
  if (sizes) {
    let best = 0
    for (const match of sizes.matchAll(/(\d+)x(\d+)/g)) {
      const width = Number(match[1])
      const score =
        width === 32 ? 90 :
        width >= 24 && width <= 64 ? 85 :
        width === 16 ? 80 :
        width > 64 && width <= 256 ? 75 :
        width > 256 ? 70 : 65
      if (score > best) best = score
    }
    if (best > 0) return best
  }
  return isIco ? 60 : 72
}

/**
 * Picks the framed prototype's best declared favicon URL for a 16px (32px
 * Retina) tab slot: vector SVG first, then raster sizes nearest 32px, then
 * `.ico`, breaking ties in favor of the latest matching `<link>` in DOM order
 * (so dynamically appended favicons win). Falls back to `apple-touch-icon` only
 * when no `rel="... icon"` exists. Returns null when the document declares none.
 */
export function resolveDocumentIcon(doc: Document = document, win: Window = window): string | null {
  let bestIcon: string | null = null
  let bestIconScore = -1
  let bestTouch: string | null = null
  let bestTouchScore = -1
  const base = doc.baseURI || win.location.href
  for (const link of doc.querySelectorAll("link[rel]")) {
    const rels = (link.getAttribute("rel") ?? "").trim().toLowerCase().split(/\s+/)
    const isIcon = rels.includes("icon")
    const isTouch = !isIcon && (rels.includes("apple-touch-icon") || rels.includes("apple-touch-icon-precomposed"))
    if (!isIcon && !isTouch) continue
    const rawHref = (link.getAttribute("href") ?? "").trim()
    if (!rawHref) continue
    if (!matchesIconMedia(link, win)) continue
    let href: string
    try {
      href = new URL(rawHref, base).href
    } catch {
      continue
    }
    if (!isAllowedIconHref(href)) continue
    const score = scoreIconLink(link, href)
    if (isIcon) {
      if (score >= bestIconScore) {
        bestIconScore = score
        bestIcon = href
      }
    } else if (score >= bestTouchScore) {
      bestTouchScore = score
      bestTouch = href
    }
  }
  return bestIcon ?? bestTouch
}

async function blobToDataUrl(href: string): Promise<string | null> {
  try {
    const response = await fetch(href)
    if (!response.ok) return null
    const blob = await response.blob()
    if (!blob || blob.size === 0 || blob.size > MAX_INLINE_ICON_BYTES) return null
    if (!/^image\//i.test(blob.type)) return null
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : null
        resolve(result && DATA_IMAGE_ICON.test(result) && result.length <= MAX_ICON_DATA_LENGTH ? result : null)
      }
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

function isLinkNode(node: Node): boolean {
  if (node.nodeType !== 1) return false
  const el = node as Element
  return el.tagName.toUpperCase() === "LINK" || el.querySelector?.("link[rel]") !== null
}

function isLinkMutation(records: MutationRecord[]): boolean {
  for (const record of records) {
    if (record.type === "attributes") {
      if (record.target.nodeType === 1 && (record.target as Element).tagName.toUpperCase() === "LINK") return true
      continue
    }
    for (const node of record.addedNodes) if (isLinkNode(node)) return true
    for (const node of record.removedNodes) if (isLinkNode(node)) return true
  }
  return false
}

function currentPage(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`
}

/**
 * What the server remembers as this app's last page: hash-router routes
 * (`#/x`, `#!/x`) stay, while in-page scroll anchors (`#teams`) are dropped so
 * a reload or reopen lands at the top of the page.
 */
function rememberedPage(): string {
  const hash = window.location.hash
  const routeHash = hash.startsWith("#/") || hash.startsWith("#!/") ? hash : ""
  return `${window.location.pathname}${window.location.search}${routeHash}`
}

export function installPageReporter(context: EditorContext): PageReporter {
  let used = false
  let stopUse: Array<() => void> = []
  const removeUseListeners = (): void => {
    for (const stop of stopUse) stop()
    stopUse = []
  }
  const onUse = (event: Event): void => {
    if (isChrome(event.target)) return
    used = true
    removeUseListeners()
  }
  let reported = ""
  const reportPage = (beacon = false): void => {
    const page = rememberedPage()
    if (!used || !config.app.url || (page === reported && !beacon)) return
    reported = page
    const body = JSON.stringify({ appUrl: config.app.url, page })
    const url = `${context.apiBase}/apps/page`
    if (beacon && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon(url, new Blob([body], { type: "application/json" }))
      return
    }
    void fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(
      () => {}
    )
  }
  // The Mac app names each tab from this, and reopens it on this page. Not
  // gated on use: a tab's name has to be right from the first paint.
  let told = ""
  const tellDeskPage = (): void => {
    const page = currentPage()
    if (page === told) return
    told = page
    tellDesk(config.app.name ?? null, page)
  }
  const onPageHide = (): void => {
    reportPage(true)
    tellDeskPage()
  }
  const onRouteChange = (): void => {
    reportPage()
    tellDeskPage()
  }
  const pageTimer = unref(setInterval(onRouteChange, 2000))
  tellDeskPage()
  let destroyed = false
  let toldIcon: string | null | undefined = undefined
  let iconSeq = 0
  let iconScheduled = false
  const reportDeskIcon = (): void => {
    if (destroyed || !isInDesk(window)) return
    const raw = resolveDocumentIcon(document, window)
    const seq = ++iconSeq
    if (raw && raw.startsWith("blob:")) {
      void blobToDataUrl(raw).then((dataUrl) => {
        if (destroyed || seq !== iconSeq) return
        if (dataUrl === toldIcon) return
        toldIcon = dataUrl
        tellDeskIcon(dataUrl)
      })
      return
    }
    if (raw === toldIcon) return
    toldIcon = raw
    tellDeskIcon(raw)
  }
  const scheduleDeskIcon = (): void => {
    if (destroyed || iconScheduled || !isInDesk(window)) return
    iconScheduled = true
    queueMicrotask(() => {
      iconScheduled = false
      reportDeskIcon()
    })
  }
  let iconObserver: MutationObserver | null = null
  const iconStops: Array<() => void> = []
  if (isInDesk(window)) {
    scheduleDeskIcon()
    const head = document.head ?? document.documentElement
    if (head && typeof MutationObserver === "function") {
      iconObserver = new MutationObserver((records) => {
        if (isLinkMutation(records)) scheduleDeskIcon()
      })
      iconObserver.observe(head, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["href", "rel", "type", "sizes", "media"],
      })
    }
    if (document.readyState === "loading") {
      iconStops.push(listen(document, "DOMContentLoaded", scheduleDeskIcon))
    }
    if (typeof window.matchMedia === "function") {
      try {
        const mq = window.matchMedia("(prefers-color-scheme: dark)")
        if (typeof mq.addEventListener === "function") {
          mq.addEventListener("change", scheduleDeskIcon)
          iconStops.push(() => mq.removeEventListener("change", scheduleDeskIcon))
        }
      } catch {
        /* ignore environments without MediaQueryList events */
      }
    }
  }
  stopUse = withDezziListeners(() => [
    listen(window, "pointerdown", onUse, true),
    listen(window, "keydown", onUse, true),
  ])
  const stops = [
    listen(window, "pagehide", onPageHide),
    listen(window, "hashchange", onRouteChange),
    listen(window, "popstate", onRouteChange),
  ]

  return {
    report: () => reportPage(),
    destroy() {
      destroyed = true
      iconObserver?.disconnect()
      iconObserver = null
      for (const stop of iconStops) stop()
      removeUseListeners()
      for (const stop of stops) stop()
      clearInterval(pageTimer)
    },
  }
}
