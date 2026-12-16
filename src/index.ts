/**
 * Entry point for the Figma-style Dezzi overlay.
 *
 * Loaded by the dev proxy (each app's editor runs on a port of its own, see
 * `runtime/editor-ports.mjs`) after the vendored React Rewrite bundle, which
 * we drive headlessly for fiber -> source resolution. Nothing here runs on the
 * app's own dev server port.
 *
 * THE BOOT, as one value (`BootPhase`, moved only by `setPhase` below):
 *
 *   (module)          --boot()-->                         waiting
 *   waiting           --SLOW_BOOT ms, still waiting-->    slow (notice shows)
 *   waiting | slow    --host + bridge ready, lanes in-->  attached
 *   waiting | slow    --a gate throws-->                  failed
 *   waiting | slow    --a lane install throws-->          failed
 *
 * Inside a canvas-view frame `boot` never runs and no phase is published.
 * The phase is published as `window.__dezzi.boot`, with a
 * `dezzi:boot` event on `window` at each move, so a tool or an agent
 * probing the page reads one value instead of waiting for a console line.
 */

import { installAccent } from "./core/accent"
import { hydrateScoped } from "./core/app-scope"
import { whenBridgeReady } from "./core/bridge"
import { installChunkRuntime } from "./core/chunk-runtime"
import { registerCommand, runCommand } from "./core/commands"
import { installCompanionApi } from "./core/companion-api"
import { createContext, type EditorContext } from "./core/context"
import { whenHostHydrated } from "./core/host-readiness"
import { everywhereShortcut, isMac } from "./core/keymap"
import { getChunkSync, loadChunk } from "./core/lazy-chunks"
import { onRouteChange, setMode } from "./core/store"
import { mirrorVendorToasts, notify, prepareToasterOnFirstInput, retract } from "./core/toast"
import type { DezziEarlyHandoff } from "./early-boot"
import { mountShell } from "./shell/shell"
import { installAppViewport } from "./shell/app-viewport"
import { installRulers } from "./shell/rulers"
import { installVendorChromeSuppression } from "./shell/vendor-chrome"
import { installToolbar } from "./shell/toolbar"
import { installShortcuts } from "./shell/shortcuts"
import { installWayBack } from "./shell/way-back"
import { DESK_FIND_MESSAGE, followDeskName, handToDesk, isDeskOrigin, isInDesk } from "./shell/desk"
import { installAgentHost, listenForAgentHost } from "./shell/agent-host"
import { installChromeFocusShield, withDezziListeners } from "./core/focus"
import { installTooltips } from "./core/tooltip"
import { installCanvas } from "./canvas"
import { annotations, markerLayer, onAnnotationsChange, onMarkerLayerChange } from "./annotations/store"
import { edits, onEditsChange } from "./annotations/journal"
import { lintFindings, subscribeToLint } from "./lint/store"
import { isBoardFrame } from "./board/frames"
import { rememberVisit, routeOf } from "./board/pages"
import { installLeftPanel } from "./panels/left"
import { installInspector } from "./panels/inspector"

installChunkRuntime()

const IN_BOARD_FRAME = isBoardFrame()
const early: DezziEarlyHandoff | undefined = window.__DEZZI_EARLY__

// Stop early-boot's pre-chrome `addEventListener` wrapper before any Dezzi
// chrome listener registers, handing over cleanly to `installChromeFocusShield`.
early?.stopPreChromeWrapping()

if (early?.vendorSuppressionInstalled) {
  if (!IN_BOARD_FRAME) early.onVendorRoot = mirrorVendorToasts
} else {
  installVendorChromeSuppression(IN_BOARD_FRAME ? {} : { onRoot: mirrorVendorToasts })
}

if (!IN_BOARD_FRAME) installChromeFocusShield()

if (!IN_BOARD_FRAME) {
  if (early?.wayBackInstalled) {
    // Keep ⌘. and Mac desk tab keys in the first-in-line capture slot installed
    // by `early-boot.ts` ahead of host modules; stopImmediatePropagation keeps
    // `way-back.ts`'s own listener from handling the same press a second time.
    early.onWayBackKey = (event: KeyboardEvent): boolean => {
      if (handToDesk(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        return true
      }
      const shortcut = everywhereShortcut(event)
      if (!shortcut || !runCommand(shortcut.command)) return false
      event.preventDefault()
      event.stopImmediatePropagation()
      return true
    }
  }
  installWayBack()
  followDeskName()
  listenForAgentHost()
  early?.flushMessages()
}

/*
 * No toaster is mounted here, though one used to be, at module scope, so the
 * earliest messages — the bridge timing out, a host that never hydrates — had
 * somebody listening. `notify` builds the toaster on its first message now,
 * queues across the gap, and loads React with it (`core/toast.ts`), so mounting
 * one up front bought nothing but its stylesheet, parsed on the host's critical
 * path before the app's own modules could run.
 */


/**
 * How long the wait may go unremarked before the editor says it is waiting.
 *
 * Under this, saying anything is noise — the editor arrives and the notice
 * would be a flash of text nobody finished reading. Past it, the page has been
 * sitting there long enough that silence is the wrong answer: `whenHostHydrated`
 * allows ten seconds, and `core/host-readiness.ts` records that Angular spends
 * all ten on every single load and calls that "slow enough to feel broken".
 *
 * A second and a bit is roughly where a wait stops reading as the page being
 * slow and starts reading as the page being finished and empty.
 */
const SLOW_BOOT = 1200
const BOOT_WAIT = "boot-wait"

type BootPhase = "waiting" | "slow" | "attached" | "failed"

type BootState =
  | { kind: "idle" }
  | { kind: "hydrating"; slowTimer: number; slowed: boolean }
  | { kind: "bridging"; slowTimer: number; slowed: boolean }
  | { kind: "attaching"; cleanups: Array<() => void> }
  | { kind: "attached"; cleanups: Array<() => void> }
  | { kind: "failed" }

declare global {
  interface Window {
    /** Read-only facts for tools and agents probing the page. */
    __dezzi?: { boot: BootPhase }
  }
}

/*
 * The one writer of the phase. Published on `window` rather than as an
 * attribute on `<html>`: writing on `<html>` before the host has hydrated is
 * what `core/host-readiness.ts` forbids (a hydration mismatch in the app).
 */
let phase: BootPhase | null = early && window.__dezzi?.boot === "waiting" ? "waiting" : null
let bootState: BootState = { kind: "idle" }

function setPhase(next: BootPhase): void {
  if (phase === next || phase === "attached" || phase === "failed") return
  phase = next
  if (early) early.boot = next
  window.__dezzi = { ...window.__dezzi, boot: next }
  window.dispatchEvent(new CustomEvent("dezzi:boot", { detail: next }))
}

function showSlowNotice(): void {
  notify({ title: "Waiting for the app…", id: BOOT_WAIT, sticky: true })
}

function rollback(cleanups: Array<() => void>): void {
  for (let i = cleanups.length - 1; i >= 0; i -= 1) {
    try {
      cleanups[i]()
    } catch {
      // Best-effort rollback: never mask the original attach error.
    }
  }
  cleanups.length = 0
}

/** The one failure message, for a gate that gave up or a lane that threw. */
function failBoot(error: unknown): void {
  if (bootState.kind === "hydrating" || bootState.kind === "bridging") {
    clearTimeout(bootState.slowTimer)
  } else if (bootState.kind === "attaching") {
    rollback(bootState.cleanups)
  }
  bootState = { kind: "failed" }
  retract(BOOT_WAIT)
  console.warn("[dezzi]", error)
  setPhase("failed")
  // The one message that has to reach the page rather than the console: the
  // editor is not coming up, and nothing else on screen will say so.
  notify("Could not attach to this page. Reload to try again.", "error")
}

async function boot(): Promise<void> {
  if (bootState.kind !== "idle") return
  setPhase("waiting")
  /*
   * Started first and awaited just before the stores exist, so the wait for the
   * machine copy of notes runs beside the wait for the host instead of after it.
   * It gives up on its own after 400 ms and never throws; see
   * `core/app-scope.ts` for why the notes need it.
   */
  const hydrated = hydrateScoped()
  if (early) early.hydratedScoped = hydrated
  let bridge
  /*
   * THE WAIT SAYS SO, AND SO DOES GIVING UP.
   *
   * This gate can take ten seconds and used to show nothing at all — no editor,
   * no message — and then, on failure, write a `console.warn` that nobody has
   * the console open to read. Both halves are the same omission: `notify`
   * builds the toaster on its first message, so it can speak during a boot
   * that has not happened yet.
   *
   * While `whenHostHydrated()` is still running we only publish the `"slow"`
   * phase on `window.__dezzi.boot` and defer mounting the toaster DOM until
   * hydration finishes, so appending `#dezzi-toaster` to `document.body` cannot
   * trigger a React SSR hydration mismatch.
   */
  const slowTimer = setTimeout(() => {
    setPhase("slow")
    if (bootState.kind === "hydrating") {
      bootState.slowed = true
    } else if (bootState.kind === "bridging") {
      bootState.slowed = true
      showSlowNotice()
    }
  }, SLOW_BOOT) as unknown as number
  bootState = { kind: "hydrating", slowTimer, slowed: false }
  try {
    // In this order: the bridge boots the vendor, and the vendor's boot is
    // work the app's first paint should not wait for. On a client-rendered
    // app both resolve inside the task that committed it, so the editor is
    // mounted before that first paint (see `core/host-readiness.ts`).
    await whenHostHydrated()
    const alreadySlow = bootState.kind === "hydrating" && bootState.slowed
    bootState = { kind: "bridging", slowTimer, slowed: alreadySlow }
    if (alreadySlow) showSlowNotice()
    bridge = await whenBridgeReady()
  } catch (error) {
    failBoot(error)
    return
  }
  clearTimeout(slowTimer)
  retract(BOOT_WAIT)

  /*
   * A lane that throws while installing fails the boot the same way a gate
   * does. Cleanups collected so far run in reverse so no half-mounted shell,
   * insets, or rewritten CSSOM rules are stranded on the page.
   */
  const cleanups: Array<() => void> = []
  bootState = { kind: "attaching", cleanups }
  try {
    await attach(bridge, hydrated, cleanups)
  } catch (error) {
    failBoot(error)
    return
  }
  bootState = { kind: "attached", cleanups }
  setPhase("attached")
  // Kept for the tools that still wait for it; new tools read the phase.
  console.info("[dezzi] Figma-style overlay ready")
}

function installLazyFind(context: EditorContext): () => void {
  const sync = getChunkSync("find")
  if (sync) return sync.installFind(context)
  let realDispose: (() => void) | null = null
  let destroyed = false
  let loading = false

  const bootWith = (action: "open" | "next" | "prev" | "use-selection"): void => {
    if (destroyed || loading || realDispose) return
    loading = true
    void loadChunk("find").then(
      (mod) => {
        loading = false
        if (destroyed) return
        stopStub()
        realDispose = mod.installFind(context, action)
      },
      () => {
        loading = false
        if (destroyed) return
        notify({ title: "Could not load Find. Reload the page or restart Dezzi.", id: "chunk-find" }, "error")
      }
    )
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return
    const state = context.getState()
    if (state.canvasView) return
    const key = event.key.toLowerCase()
    const mod = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    if (!mod) return
    if (!event.shiftKey && key === "f") {
      if (state.chromeHidden && !isInDesk()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      bootWith("open")
      return
    }
    if (isMac() && !event.shiftKey && key === "e") {
      if (state.chromeHidden && !isInDesk()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      bootWith("use-selection")
    }
  }

  const onMessage = (event: MessageEvent): void => {
    if (window.parent === window || event.source !== window.parent) return
    if (!isDeskOrigin(event.origin)) return
    const data = event.data as Record<string, unknown> | null
    if (!data || typeof data !== "object" || data.type !== DESK_FIND_MESSAGE) return
    const action = data.action
    if (action === "open" || action === "next" || action === "prev" || action === "use-selection") {
      bootWith(action)
    }
  }

  const stopStub = (): void => {
    window.removeEventListener("keydown", onKeyDown, true)
    window.removeEventListener("message", onMessage)
  }
  withDezziListeners(() => {
    window.addEventListener("keydown", onKeyDown, true)
    window.addEventListener("message", onMessage)
  })
  return () => {
    destroyed = true
    stopStub()
    realDispose?.()
  }
}

const ANNOTATION_EVENTS = [
  "dezzi:annotation-compose",
  "dezzi:annotation-hover",
  "dezzi:annotation-edit",
  "dezzi:annotation-focus",
] as const

function installLazyAnnotations(context: EditorContext): () => void {
  const sync = getChunkSync("annotationsCanvas")
  if (sync) return sync.installAnnotations(context)
  let realDispose: (() => void) | null = null
  let destroyed = false
  let loading = false
  const pendingEvents: Array<{ type: string; detail: unknown }> = []

  const activate = (): void => {
    if (destroyed || loading || realDispose) return
    loading = true
    void loadChunk("annotationsCanvas").then(
      (mod) => {
        loading = false
        if (destroyed) return
        stopTriggers()
        realDispose = mod.installAnnotations(context)
        for (const item of pendingEvents.splice(0)) {
          window.dispatchEvent(new CustomEvent(item.type, { detail: item.detail }))
        }
      },
      () => {
        loading = false
        pendingEvents.length = 0
        if (destroyed) return
        if (context.getState().annotating) setMode("inspecting")
        notify({ title: "Could not load Notes. Reload the page or restart Dezzi.", id: "chunk-annotations" }, "error")
      }
    )
  }

  const onEvent = (event: Event): void => {
    pendingEvents.push({ type: event.type, detail: (event as CustomEvent).detail })
    activate()
  }
  const unsubState = context.subscribe((state) => {
    if (state.annotating) activate()
  })
  const unsubNotes = onAnnotationsChange(() => {
    if (annotations().length > 0) activate()
  })
  const unsubEdits = onEditsChange(() => {
    if (edits().length > 0) activate()
  })
  withDezziListeners(() => {
    for (const type of ANNOTATION_EVENTS) window.addEventListener(type, onEvent)
  })
  const stopTriggers = (): void => {
    unsubState()
    unsubNotes()
    unsubEdits()
    for (const type of ANNOTATION_EVENTS) window.removeEventListener(type, onEvent)
  }

  if (context.getState().annotating || annotations().length > 0 || edits().length > 0) {
    activate()
  }
  return () => {
    destroyed = true
    stopTriggers()
    realDispose?.()
  }
}

function installLazyLintMarkers(context: EditorContext): () => void {
  const sync = getChunkSync("lintMarkers")
  if (sync) {
    sync.installLintMarkers(context)
    return () => {}
  }
  let mounted = false
  let loading = false
  let destroyed = false
  const activate = (): void => {
    if (mounted || loading || destroyed) return
    loading = true
    void loadChunk("lintMarkers").then(
      (mod) => {
        loading = false
        if (destroyed || mounted) return
        mounted = true
        stopTriggers()
        mod.installLintMarkers(context)
      },
      () => {
        loading = false
      }
    )
  }
  const unsubLayer = onMarkerLayerChange(() => {
    if (markerLayer() === "audit") activate()
  })
  const unsubLint = subscribeToLint(() => {
    if (lintFindings().length > 0) activate()
  })
  const stopTriggers = (): void => {
    unsubLayer()
    unsubLint()
  }
  if (markerLayer() === "audit" || lintFindings().length > 0) activate()
  return () => {
    destroyed = true
    stopTriggers()
  }
}

function installLazyBoard(context: EditorContext): () => void {
  const sync = getChunkSync("board")
  if (sync) {
    const board = sync.installBoard(context)
    return () => board.destroy()
  }
  let boardDestroy: (() => void) | null = null
  let destroyed = false
  let loading: Promise<boolean> | null = null

  let lastRoute = routeOf(window.location)
  rememberVisit(lastRoute)
  const stopVisit = onRouteChange(() => {
    const next = routeOf(window.location)
    if (next === lastRoute) return
    lastRoute = next
    rememberVisit(next)
  })

  const ensureBoard = (): Promise<boolean> => {
    if (boardDestroy) return Promise.resolve(true)
    if (destroyed) return Promise.resolve(false)
    if (!loading) {
      loading = loadChunk("board").then(
        (mod) => {
          loading = null
          if (destroyed || boardDestroy) return false
          stopVisit()
          const board = mod.installBoard(context)
          boardDestroy = () => board.destroy()
          return true
        },
        () => {
          loading = null
          if (!destroyed) {
            notify({ title: "Could not load Canvas view. Reload the page or restart Dezzi.", id: "chunk-board" }, "error")
          }
          return false
        }
      )
    }
    return loading
  }

  const disposers = (["view.canvas", "view.canvas.toggle", "view.canvas.prewarm"] as const).map((cmd) =>
    registerCommand(cmd, () => {
      void ensureBoard().then((ok) => {
        if (ok && !destroyed) void runCommand(cmd)
      })
    })
  )

  return () => {
    destroyed = true
    stopVisit()
    for (const dispose of disposers) dispose()
    boardDestroy?.()
  }
}

async function attach(
  bridge: Awaited<ReturnType<typeof whenBridgeReady>>,
  hydrated: Promise<unknown>,
  cleanups: Array<() => void>
): Promise<void> {
  const track = (disposer: unknown): void => {
    if (typeof disposer === "function") cleanups.push(disposer as () => void)
  }
  const shell = withDezziListeners(() => {
    const mounted = mountShell()
    const viewport = installAppViewport()
    cleanups.push(() => mounted.destroy(), () => viewport.destroy())
    track(installAccent())
    return mounted
  })
  await hydrated
  withDezziListeners(() => {
    installAccent()
    const context = createContext(bridge, shell.slots)
    const lanes = [
      installTooltips,
      () => installToolbar(context),
      () => installLazyFind(context),
      () => installLeftPanel(context),
      () => installInspector(context),
      () => installCanvas(context),
      () => installRulers(context),
      () => installCompanionApi(context),
      () =>
        context.subscribe((state, previous) => {
          if (state.selection === previous.selection) return
          const { selection } = state
          shell.announcer.textContent =
            selection.length === 0
              ? ""
              : selection.length > 1
                ? `${selection.length} elements selected`
                : `${selection[0].componentName || selection[0].tagName} selected`
        }),
      () => installLazyAnnotations(context),
      () => installLazyLintMarkers(context),
      () => installAgentHost(context),
      () => installLazyBoard(context),
      () => installShortcuts(context),
      prepareToasterOnFirstInput,
    ]
    for (const start of lanes) track(start())
    context.refresh()
  })
}

if (!IN_BOARD_FRAME) void boot()
