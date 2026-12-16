/**
 * The board's frames, and the budget for how many of them are running an app.
 *
 * Every loaded frame is a whole second copy of the user's app — its bundle, its
 * data fetches, its timers — so loading sixteen at once would stall the very
 * dev server the live page is talking to. Frames therefore load ONE AT A TIME,
 * in the order the board asks for (the current page first, then the frames on
 * screen, then the rest; see `scheduleFrames` in ./index), and no more than
 * eight hold a document at once. Past that, the frame farthest from view is
 * sent back to about:blank and shows its placeholder again.
 *
 * One frame's status, moved only by `setStatus`:
 *
 *   idle    --picked by the queue-->         loading
 *   loading --its page fires load-->         loaded
 *   loading --no load in LOAD_TIMEOUT_MS-->  failed   (blanked, placeholder stays)
 *   loading --holdFresh, nothing committed--> idle
 *   loaded  --over the budget-->             evicted
 *   loaded | loading | failed --release grace ends--> idle
 *
 * A failed frame does not count against the budget and is not retried while
 * the board stays open: a page that never fires `load` would otherwise hold
 * the queue for another 15 seconds every time. The next opening tries again.
 *
 * Frames are never moved in the DOM once built. Re-inserting an iframe throws
 * its document away and reloads it, which would undo the whole point of keeping
 * loaded frames alive between one opening of the board and the next.
 */

import { after, el } from "../core/dom"
import type { PageEntry } from "./pages"

/*
 * The mark a board iframe carries so the editor bundle injected into the page
 * it loads stands down instead of booting a second editor inside the frame.
 * Owned by the server lane: see `BOARD_FRAME_NAME_PREFIX` and
 * `BOARD_FRAME_ATTRIBUTE` in runtime/board-frame.mjs. Duplicated here because
 * the client bundle cannot import runtime modules; keep the two in step.
 */
export const BOARD_FRAME_NAME_PREFIX = "dezzi-frame:"
export const BOARD_FRAME_ATTRIBUTE = "data-dezzi-frame"

/**
 * Whether this window is one of the board's frames.
 *
 * The launcher already keeps the served bundle from running in one, so this is
 * the second line: an editor started before that guard existed still serves
 * the NEW chrome bundle (it is read from dist/ per request) inside the OLD
 * wrapper, and the bundle has to notice for itself that it is a frame.
 */
export function isBoardFrame(win: Window = window): boolean {
  try {
    if (typeof win.name === "string" && win.name.startsWith(BOARD_FRAME_NAME_PREFIX)) return true
    return Boolean(win.frameElement?.hasAttribute(BOARD_FRAME_ATTRIBUTE))
  } catch {
    // A cross-origin parent throws on `frameElement`; the board never makes one.
    return false
  }
}

const CLEAN_STYLE_ID = "dezzi-frame-clean"

/**
 * Takes everything the editor side draws out of a frame's document.
 *
 * A frame is meant to show the PAGE: the editor's chrome, the vendor overlay's
 * root and whatever the companions and the host's dev chrome draw (the
 * selectors `chrome.trustedSelectors` already lists as "not the product") have
 * no business in it. With the launcher's guard in place none of them boot, and
 * this is a no-op that costs one small style element; against an editor started
 * before that guard, it is what keeps a board of pages from being a board of
 * editors.
 */
export function cleanFrameDocument(iframe: HTMLIFrameElement, extraSelector = ""): void {
  try {
    const doc = iframe.contentDocument
    if (!doc || doc.getElementById(CLEAN_STYLE_ID)) return
    const selectors = ["[data-dezzi]", ".de-root", "#react-rewrite-root", extraSelector.trim()]
      .filter(Boolean)
      .join(", ")
    const style = doc.createElement("style")
    style.id = CLEAN_STYLE_ID
    style.textContent = `${selectors} { display: none !important; }`
    ;(doc.head ?? doc.documentElement)?.append(style)
  } catch {
    // Not same-origin, or already gone: there is nothing of ours to take out.
  }
}

/** Documents alive at once, the current page included. */
const MAX_LOADED_FRAMES = 8
/** A page that never fires `load` must not hold the queue forever. */
const LOAD_TIMEOUT_MS = 15000

type FrameStatus = "idle" | "loading" | "loaded" | "failed" | "evicted"

export interface FrameView {
  path: string
  element: HTMLDivElement
  iframe: HTMLIFrameElement
  status: FrameStatus
  /** The frame document's `<title>`, once it has one. */
  title: string
  setCurrent(current: boolean): void
  setFile(file: string | undefined): void
}

interface FramePool {
  get(path: string): FrameView | undefined
  /** The view for a page, built on first ask. */
  ensure(page: PageEntry): FrameView
  remove(path: string): void
  views(): FrameView[]
  /** Which frames matter most, most important first. Loads and evicts to match. */
  schedule(order: readonly string[]): void
  loadedCount(): number
  /**
   * Takes back a load asked for less than `ms` ago that has no document yet,
   * so it starts again on the next `schedule`. For a view transition about to
   * capture the page: see `open` in ./index.
   */
  holdFresh(ms: number, excludePath?: string): void
  /**
   * Sends every frame back to about:blank after `ms`, unless `schedule` is
   * called first. For a board that has closed, or a prewarm nobody followed.
   */
  release(ms: number): void
  destroy(): void
}

interface FramePoolOptions {
  max?: number
  /** Maximum concurrent in-flight frame loads (default 1; board passes 2). */
  concurrency?: number
  /** Test seam: how long a load may take before the frame is failed. */
  loadTimeoutMs?: number
  /** Extra selectors to hide inside every frame — the host's dev chrome and the companions'. */
  hideSelector?: string
  onLoad?(view: FrameView): void
}

export function createFramePool(options: FramePoolOptions = {}): FramePool {
  const max = Math.max(1, options.max ?? MAX_LOADED_FRAMES)
  const concurrency = Math.max(1, options.concurrency ?? 1)
  const views = new Map<
    string,
    FrameView & { statusLine: HTMLElement; timer: number; startedAt: number; before: Document | null; pendingBlank: boolean }
  >()
  const loading = new Set<string>()
  let desired: string[] = []
  let idleTimer = 0

  const loadTimeout = options.loadTimeoutMs ?? LOAD_TIMEOUT_MS
  const statusText = (status: FrameStatus) =>
    status === "evicted" ? "Zoom in to load" : status === "failed" ? "Did not load" : "Loading…"

  const setStatus = (view: FrameView & { statusLine: HTMLElement }, status: FrameStatus) => {
    view.status = status
    view.statusLine.textContent = statusText(status)
    if (status === "loaded") view.element.setAttribute("data-loaded", "true")
    else view.element.removeAttribute("data-loaded")
  }

  const readTitle = (view: FrameView) => {
    try {
      view.title = view.iframe.contentDocument?.title?.trim() ?? ""
    } catch {
      view.title = ""
    }
  }

  const finish = (path: string) => {
    const view = views.get(path)
    if (!view || view.status !== "loading") return
    clearTimeout(view.timer)
    cleanFrameDocument(view.iframe, options.hideSelector)
    setStatus(view, "loaded")
    readTitle(view)
    loading.delete(path)
    try {
      options.onLoad?.(view)
    } catch (error) {
      console.warn("[dezzi]", error)
    }
    pump()
  }

  const start = (path: string) => {
    const view = views.get(path)
    if (!view) return
    loading.add(path)
    setStatus(view, "loading")
    view.startedAt = performance.now()
    view.before = view.iframe.contentDocument
    view.iframe.setAttribute("src", path)
    view.timer = after(loadTimeout, () => fail(path)) as unknown as number
  }

  const fail = (path: string) => {
    const view = views.get(path)
    if (!view || view.status !== "loading") return
    loading.delete(path)
    view.pendingBlank = true
    view.iframe.setAttribute("src", "about:blank")
    view.title = ""
    setStatus(view, "failed")
    pump()
  }

  const evict = (path: string) => {
    const view = views.get(path)
    if (!view) return
    clearTimeout(view.timer)
    loading.delete(path)
    view.pendingBlank = true
    view.iframe.setAttribute("src", "about:blank")
    view.title = ""
    setStatus(view, "evicted")
  }

  const loaded = () => Array.from(views.values()).filter((view) => view.status === "loaded")

  function pump(): void {
    const wanted = desired.filter((path) => views.has(path)).slice(0, max)
    // A frame past the budget waits for the view to come to it, and says so
    // instead of "Loading…" for as long as the board is open.
    for (const view of views.values()) {
      if (view.status === "idle") view.statusLine.textContent = statusText(wanted.includes(view.path) ? "idle" : "evicted")
    }
    while (loading.size < concurrency) {
      const next = wanted.find((path) => {
        const status = views.get(path)!.status
        return status !== "loaded" && status !== "failed" && status !== "loading"
      })
      if (!next) return
      const live = loaded()
      if (live.length + loading.size >= max) {
        // Farthest first: the loaded frame latest in the priority order, and any
        // frame not in it at all before that.
        const rank = (path: string) => {
          const index = desired.indexOf(path)
          return index === -1 ? Number.MAX_SAFE_INTEGER : index
        }
        const victim = live
          .filter((view) => !wanted.includes(view.path))
          .sort((a, b) => rank(b.path) - rank(a.path))[0]
        if (!victim) return
        evict(victim.path)
      }
      start(next)
    }
  }

  return {
    get: (path) => views.get(path),

    ensure(page) {
      const existing = views.get(page.path)
      if (existing) {
        existing.setFile(page.file)
        return existing
      }
      const pathLine = el("span", { class: "de-board-placeholder-path" }, [page.path])
      const fileLine = el("span", { class: "de-board-placeholder-file" })
      const statusLine = el("span", { class: "de-board-placeholder-status" }, ["Loading…"])
      const placeholder = el("div", { class: "de-board-placeholder" }, [pathLine, fileLine, statusLine])
      const iframe = el("iframe", {
        name: `${BOARD_FRAME_NAME_PREFIX}${page.path}`,
        [BOARD_FRAME_ATTRIBUTE]: true,
        loading: "eager",
        tabindex: "-1",
        "aria-hidden": "true",
        title: page.path,
        style: "pointer-events: none",
      })
      const element = el("div", { class: "de-board-frame", "data-path": page.path }, [placeholder, iframe])
      const view = {
        path: page.path,
        element,
        iframe,
        status: "idle" as FrameStatus,
        title: "",
        statusLine,
        timer: 0,
        startedAt: 0,
        before: null as Document | null,
        pendingBlank: false,
        setCurrent(current: boolean) {
          if (current) element.setAttribute("data-current", "true")
          else element.removeAttribute("data-current")
        },
        setFile(file: string | undefined) {
          fileLine.textContent = file ?? ""
        },
      }
      view.setFile(page.file)
      iframe.addEventListener("load", (event) => {
        if (iframe.getAttribute("src") !== page.path) {
          view.pendingBlank = false
          return
        }
        // Reject queued `about:blank` loads (e.g. after `holdFresh` + reschedule)
        // and any trusted load that is still `about:blank` or the prior document.
        const win = iframe.contentWindow
        if (win) {
          try {
            const isBlankOrPrior =
              win.location.href === "about:blank" ||
              (view.status === "loading" && view.before !== null && iframe.contentDocument === view.before)
            if (isBlankOrPrior && (event.isTrusted || view.pendingBlank)) {
              view.pendingBlank = false
              return
            }
          } catch {
            // Cross-origin frame: proceed on matching src attribute.
          }
        } else if (view.pendingBlank) {
          view.pendingBlank = false
          return
        }
        view.pendingBlank = false
        // A frame that reloads on its own (a full hot reload) is a new document
        // with none of the clean-up in it.
        if (view.status === "loaded") cleanFrameDocument(iframe, options.hideSelector)
        finish(page.path)
      })
      views.set(page.path, view)
      return view
    },

    remove(path) {
      const view = views.get(path)
      if (!view) return
      clearTimeout(view.timer)
      loading.delete(path)
      view.element.remove()
      views.delete(path)
      pump()
    },

    views: () => Array.from(views.values()),

    schedule(order) {
      clearTimeout(idleTimer)
      desired = order.slice()
      pump()
    },

    loadedCount: () => loaded().length,

    holdFresh(ms, excludePath) {
      for (const path of [...loading]) {
        if (excludePath && path === excludePath) continue
        const view = views.get(path)
        if (!view || view.status !== "loading" || performance.now() - view.startedAt >= ms) continue
        // Still the document it had before `src` was set: nothing has committed.
        if (view.iframe.contentDocument !== view.before) continue
        clearTimeout(view.timer)
        loading.delete(path)
        view.pendingBlank = true
        view.iframe.setAttribute("src", "about:blank")
        setStatus(view, "idle")
      }
    },

    release(ms) {
      clearTimeout(idleTimer)
      desired = []
      idleTimer = after(ms, () => {
        loading.clear()
        for (const view of views.values()) {
          if (
            view.status !== "loaded" &&
            view.status !== "loading" &&
            view.status !== "failed" &&
            view.status !== "evicted"
          ) {
            continue
          }
          clearTimeout(view.timer)
          if (view.status !== "evicted") {
            view.pendingBlank = true
            view.iframe.setAttribute("src", "about:blank")
          }
          view.title = ""
          setStatus(view, "idle")
        }
      }) as unknown as number
    },

    destroy() {
      clearTimeout(idleTimer)
      for (const view of views.values()) {
        clearTimeout(view.timer)
        view.element.remove()
      }
      views.clear()
      loading.clear()
      desired = []
    },
  }
}
