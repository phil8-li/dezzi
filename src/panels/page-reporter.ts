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
import { tellDesk } from "../shell/desk"

export interface PageReporter {
  /** Files the current page now, if the app has been used and the page is new. */
  report(): void
  destroy(): void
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
      removeUseListeners()
      for (const stop of stops) stop()
      clearInterval(pageTimer)
    },
  }
}
