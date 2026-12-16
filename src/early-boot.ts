/**
 * Blocking early-boot shim (~5 KB raw / ~1.8 KB br), concatenated right after
 * the patched vendor overlay in `/__react-rewrite/overlay.js?v=...`.
 *
 * The full ~1.9 MB editor chrome (`/__dezzi/chrome.js?v=...`) loads with
 * `<script defer>` so host HTML parsing and `<script type="module">` execution
 * never wait on it. Only the tiny pieces that MUST run before any host module
 * executes live here:
 *
 *   1. Board-frame guard (`isBoardFrame`).
 *   2. Vendor chrome suppression (`#react-rewrite-root` shadow root stylesheet),
 *      so the vendor's own toolbar never flashes for a single frame.
 *   3. `window.__dezzi = { boot: "waiting" }` so external probes see the wait.
 *   4. First-in-line capture `keydown` hook (delegated to `chrome.js` once it
 *      loads) so `⌘.` and Mac desk tab keys stay ahead of host listeners.
 *   5. Early `message` buffer for `dezzi-desk:*` and `dezzi-host:*` messages
 *      sent by the Mac desk or MCP App panel before `chrome.js` loads.
 *   6. Pre-chrome `EventTarget.prototype.addEventListener` focus/pointer shield
 *      so host modal traps registered during initial module evaluation are
 *      already shielded when the editor chrome mounts.
 */

export interface EarlyMessageRecord {
  data: unknown
  origin: string
  source: MessageEventSource | null
}

export interface DezziEarlyHandoff {
  boot: "waiting" | "slow" | "attached" | "failed"
  deskName: string | null
  agentHostHello: unknown | null
  hydratedScoped: Promise<void> | null
  wayBackInstalled: boolean
  focusShieldInstalled: boolean
  vendorSuppressionInstalled: boolean
  vendorRoot: ShadowRoot | null
  onVendorRoot: ((root: ShadowRoot) => () => void) | null
  onWayBackKey: ((event: KeyboardEvent) => boolean) | null
  flushMessages: () => void
  stopPreChromeWrapping: () => void
}

declare global {
  interface Window {
    __DEZZI_EARLY__?: DezziEarlyHandoff
    __DEZZI_CHUNKS__?: Record<string, string>
    __dezzi?: { boot: "waiting" | "slow" | "attached" | "failed" }
  }
}

const BOARD_FRAME_NAME_PREFIX = "dezzi-frame:"
const BOARD_FRAME_ATTRIBUTE = "data-dezzi-frame"
const CHROME_ATTR = "data-dezzi"
const VENDOR_HOST_ID = "react-rewrite-root"
const VENDOR_STYLE_ID = "dezzi-vendor-suppression"

// Kept byte-for-byte in sync with `vendorChromeCss` in `src/core/css/base.ts`
// without importing `tokens.ts` into the blocking script.
const VENDOR_CHROME_CSS = `.prop-sidebar,
.toolbar,
.tools-panel,
.selection-label,
.changelog-panel,
.changelog-badge,
.help-btn,
.shortcuts-overlay,
.marquee-box,
.toast,
canvas[data-react-rewrite-overlay] { display: none !important; }
.drag-preview { border-color: var(--de-color-accent, #798cff) !important; }
.drop-indicator,
.drop-indicator::before,
.drop-indicator::after { background: var(--de-color-accent, #798cff) !important; }
`

function isBoardFrame(): boolean {
  try {
    if (window.name.startsWith(BOARD_FRAME_NAME_PREFIX)) return true
    if (window.frameElement?.hasAttribute(BOARD_FRAME_ATTRIBUTE)) return true
  } catch {
    // Cross-origin frameElement access throws; treat as not a board frame.
  }
  try {
    if (window.parent !== window && window.parent.location.href) return true
  } catch {
    // Cross-origin parent (e.g. Mac desk shell) — allowed.
  }
  try {
    if (window.top && window.top !== window && window.top.location.href) return true
  } catch {
    // Cross-origin top — allowed.
  }
  return false
}

const SHIELDED_EVENTS = new Set([
  "focusin",
  "focusout",
  "focus",
  "blur",
  "pointerdown",
  "mousedown",
  "touchstart",
  "click",
  "pointerup",
  "mouseup",
  "contextmenu",
])

function isDezziNode(node: unknown): boolean {
  if (!(node instanceof Node)) return false
  let cur: Node | null = node
  while (cur) {
    if (cur instanceof Element) {
      if (cur.hasAttribute(CHROME_ATTR) || cur.id === VENDOR_HOST_ID) return true
    }
    const root = cur.getRootNode?.()
    if (root && root !== cur && "host" in root) {
      cur = (root as ShadowRoot).host
      continue
    }
    cur = cur.parentNode
  }
  return false
}

function isDezziTarget(event: Event): boolean {
  if (typeof event.composedPath === "function") {
    for (const part of event.composedPath()) {
      if (isDezziNode(part)) return true
    }
  }
  return isDezziNode(event.target)
}

function shouldHideFromHost(event: Event): boolean {
  if (isDezziTarget(event)) return true
  const type = event.type
  if (type === "focusout" || type === "blur") {
    return isDezziNode((event as FocusEvent).relatedTarget)
  }
  return false
}

function listenerCapture(options?: boolean | AddEventListenerOptions): boolean {
  return typeof options === "boolean" ? options : Boolean(options?.capture)
}

function listenerKey(type: string, options?: boolean | AddEventListenerOptions): string {
  return `${type}:${listenerCapture(options) ? "1" : "0"}`
}

function invokeListener(
  listener: EventListenerOrEventListenerObject,
  target: EventTarget,
  event: Event
): void {
  if (typeof listener === "function") listener.call(target, event)
  else listener.handleEvent(event)
}

function installEarlyBoot(): void {
  if (window.__DEZZI_EARLY__) return

  const inBoardFrame = isBoardFrame()
  let vendorRoot: ShadowRoot | null = null
  let releaseVendorRoot: (() => void) | null = null
  let onVendorRootCb: ((root: ShadowRoot) => () => void) | null = null

  // 1. Vendor chrome suppression (runs even before host modules execute).
  const injectVendorCss = (root: ShadowRoot): void => {
    if (root.getElementById(VENDOR_STYLE_ID)) return
    const style = document.createElement("style")
    style.id = VENDOR_STYLE_ID
    style.textContent = VENDOR_CHROME_CSS
    root.append(style)
  }
  const repair =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          if (vendorRoot) injectVendorCss(vendorRoot)
        })
      : null
  const adoptVendorRoot = (root: ShadowRoot): void => {
    injectVendorCss(root)
    if (vendorRoot === root) return
    vendorRoot = root
    handoff.vendorRoot = root
    repair?.disconnect()
    repair?.observe(root, { childList: true })
    if (!inBoardFrame && onVendorRootCb) {
      releaseVendorRoot?.()
      releaseVendorRoot = onVendorRootCb(root)
    }
  }

  const existingRoot = document.getElementById(VENDOR_HOST_ID)?.shadowRoot
  if (existingRoot) adoptVendorRoot(existingRoot)

  const elemProto = Element.prototype
  const origAttachShadow = elemProto.attachShadow
  elemProto.attachShadow = function earlyAttachShadow(this: Element, init: ShadowRootInit): ShadowRoot {
    const root = origAttachShadow.call(this, init)
    if (this.id === VENDOR_HOST_ID) adoptVendorRoot(root)
    return root
  }

  const queuedMessages: EarlyMessageRecord[] = []
  let preChrome = !inBoardFrame
  let earlyMessageListener: ((event: MessageEvent) => void) | null = null

  const handoff: DezziEarlyHandoff = {
    boot: "waiting",
    deskName: null,
    agentHostHello: null,
    hydratedScoped: null,
    wayBackInstalled: false,
    focusShieldInstalled: false,
    vendorSuppressionInstalled: true,
    vendorRoot,
    get onVendorRoot() {
      return onVendorRootCb
    },
    set onVendorRoot(fn: ((root: ShadowRoot) => () => void) | null) {
      onVendorRootCb = fn
      releaseVendorRoot?.()
      releaseVendorRoot = null
      if (!inBoardFrame && fn && vendorRoot) {
        releaseVendorRoot = fn(vendorRoot)
      }
    },
    onWayBackKey: null,
    flushMessages() {
      if (earlyMessageListener) {
        window.removeEventListener("message", earlyMessageListener)
        earlyMessageListener = null
      }
      const batch = queuedMessages.splice(0)
      for (const msg of batch) {
        try {
          window.dispatchEvent(
            new MessageEvent("message", {
              data: msg.data,
              origin: msg.origin,
              source: msg.source,
            })
          )
        } catch {
          // Best-effort replay for non-cloneable or closed sources.
        }
      }
    },
    stopPreChromeWrapping() {
      preChrome = false
    },
  }

  if (!inBoardFrame) {
    // 2. Publish initial waiting boot phase immediately.
    window.__dezzi = { ...window.__dezzi, boot: "waiting" }
    window.dispatchEvent(new CustomEvent("dezzi:boot", { detail: "waiting" }))

    const withDezziListeners = <T>(fn: () => T): T => {
      const prev = preChrome
      preChrome = false
      try {
        return fn()
      } finally {
        preChrome = prev
      }
    }

    // 3. First-in-line capture keydown hook for ⌘. and Mac desk tab keys.
    withDezziListeners(() => {
      window.addEventListener(
        "keydown",
        (event: KeyboardEvent) => {
          handoff.onWayBackKey?.(event)
        },
        true
      )
    })
    handoff.wayBackInstalled = true

    // 4. Buffer early desk & MCP App host postMessages until chrome.js attaches.
    earlyMessageListener = (event: MessageEvent) => {
      const data = event.data
      if (typeof data !== "object" || data === null) return
      const type = (data as Record<string, unknown>).type
      if (typeof type !== "string") return
      if (!type.startsWith("dezzi-desk:") && !type.startsWith("dezzi-host:")) return
      if (type === "dezzi-desk:name") {
        const name = (data as Record<string, unknown>).name
        handoff.deskName = typeof name === "string" ? name.slice(0, 80) : null
      } else if (type === "dezzi-host:hello") {
        handoff.agentHostHello = data
      }
      if (queuedMessages.length < 64) {
        queuedMessages.push({ data, origin: event.origin, source: event.source })
      }
    }
    window.addEventListener("message", earlyMessageListener)

    // 5. Pre-chrome focus/pointer shield for host listeners registered during
    //    host module boot, before `chrome.js` runs `installChromeFocusShield()`.
    const onFocusLeave = (event: FocusEvent): void => {
      if (!isDezziTarget(event) && isDezziNode(event.relatedTarget)) {
        Event.prototype.stopPropagation.call(event)
      }
    }
    withDezziListeners(() => {
      window.addEventListener("focusout", onFocusLeave as EventListener, true)
      window.addEventListener("blur", onFocusLeave as EventListener, true)
    })

    const proto = typeof EventTarget !== "undefined" ? EventTarget.prototype : null
    if (proto) {
      const nativeAdd = proto.addEventListener
      const nativeRemove = proto.removeEventListener
      type ByListener = WeakMap<EventListenerOrEventListenerObject, EventListener>
      const wrappedMap = new WeakMap<EventTarget, Map<string, ByListener>>()

      const getBucket = (target: EventTarget, key: string, create: boolean): ByListener | undefined => {
        let byKey = wrappedMap.get(target)
        if (!byKey) {
          if (!create) return undefined
          byKey = new Map()
          wrappedMap.set(target, byKey)
        }
        let byFn = byKey.get(key)
        if (!byFn && create) {
          byFn = new WeakMap()
          byKey.set(key, byFn)
        }
        return byFn
      }

      proto.addEventListener = function earlyAddEventListener(
        this: EventTarget,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions
      ): void {
        if (
          !preChrome ||
          !listener ||
          !SHIELDED_EVENTS.has(type) ||
          (this !== window && !(this instanceof Node)) ||
          isDezziNode(this) ||
          (typeof options === "object" && options?.signal?.aborted)
        ) {
          return nativeAdd.call(this, type, listener, options)
        }
        const key = listenerKey(type, options)
        const byFn = getBucket(this, key, true)!
        if (byFn.has(listener)) return
        const once = typeof options === "object" && Boolean(options?.once)
        const capture = listenerCapture(options)
        const wrapped: EventListener = function (this: EventTarget, event: Event): void {
          if (!isDezziNode(this) && shouldHideFromHost(event)) return
          if (once) {
            if (byFn.get(listener) === wrapped) byFn.delete(listener)
            nativeRemove.call(this, type, wrapped, capture)
          }
          invokeListener(listener, this, event)
        }
        byFn.set(listener, wrapped)
        const signal = typeof options === "object" ? options?.signal : undefined
        if (signal) {
          nativeAdd.call(
            signal,
            "abort",
            () => {
              if (byFn.get(listener) === wrapped) byFn.delete(listener)
            },
            { once: true }
          )
        }
        const nativeOptions = once ? { ...(options as AddEventListenerOptions), once: false } : options
        nativeAdd.call(this, type, wrapped, nativeOptions)
      }

      proto.removeEventListener = function earlyRemoveEventListener(
        this: EventTarget,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | EventListenerOptions
      ): void {
        if (listener && SHIELDED_EVENTS.has(type)) {
          const byFn = getBucket(this, listenerKey(type, options), false)
          const wrapped = byFn?.get(listener)
          if (wrapped) {
            byFn!.delete(listener)
            nativeRemove.call(this, type, wrapped, options)
            return
          }
        }
        return nativeRemove.call(this, type, listener, options)
      }
      handoff.focusShieldInstalled = true
    }
  }

  window.__DEZZI_EARLY__ = handoff
}

installEarlyBoot()
