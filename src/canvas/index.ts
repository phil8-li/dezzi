/**
 * Canvas lane entry: hover feedback, click-to-select, keyboard navigation, and
 * the selection frame.
 *
 * Every gesture here answers "what did the user point at?" through
 * `core/resolve`, never on its own. Direct manipulation (drag, resize,
 * snapping, measurement, marquee) is layered on by the modules this installs,
 * so each concern owns one file.
 *
 * The canvas rows of the keymap (`owner: "canvas"` in `core/keymap.ts`) are
 * registered here as commands, under the same handlers the keys run, so the
 * layer header's "Select parent" and any other caller of `runCommand` reach
 * exactly what Shift+Enter does. The keys are still heard here rather than in
 * `shell/shortcuts.ts`, because Escape has to cancel a running gesture before
 * it deselects and Tab is claimed only while something is selected.
 */

import { registerCommand, type CommandId } from "../core/commands"
import { boxContainsPoint, isCanvasElement, isChrome, listen, releaseChromeFocus } from "../core/dom"
import { installChromeFocusShield, isHostAction, setSelectionCanvasBlockGate, withDezziListeners } from "../core/focus"
import { canvasAction, isDeepSelect, NUDGE, ownsCanvasKeys, type CanvasAction } from "../core/keymap"
import { getResolver, isLayerCandidate, toSelectable } from "../core/resolve"
import { activeScope, clearSelection, isLocked, selectionOwnsInput, setScope } from "../core/store"
import { createWriter } from "../core/writer"
import type { EditorContext } from "../core/context"
import type { LayerElement, Selection } from "../core/types"
import { cancelGestures, gestureLive } from "./gesture"
import { installModifiers } from "./modifiers"
import { dipHoverOutline, installSelectionFrame, releaseHoverDip } from "./selection"
import { installTransform, moveWrites, onDragStart } from "./transform"
import { installSnapping } from "./snapping"
import { installSpacingHandles } from "./spacing-handles"
import { getChunkSync, loadChunk } from "../core/lazy-chunks"
import { installMarquee } from "./marquee"
import { installTextEditNotes } from "./text-edit"

/**
 * The commands behind the canvas rows of the keymap that a nullary call can
 * mean. Nudge is not here: a nudge needs a direction and a step, which only a
 * key press carries.
 */
const CANVAS_COMMANDS: Record<Exclude<CanvasAction, "nudge">, CommandId> = {
  deselect: "select.none",
  "select-child": "select.child",
  "select-parent": "select.parent",
  "next-sibling": "select.next",
  "prev-sibling": "select.prev",
  delete: "element.delete",
}

export function installCanvas(context: EditorContext): () => void {
  installChromeFocusShield()
  setSelectionCanvasBlockGate(() => true)
  const writer = createWriter()
  const resolver = getResolver(context.bridge)
  const cleanups: Array<() => void> = []

  // First, so every gesture listener added after it reads this event's keys.
  installModifiers()
  cleanups.push(installSelectionFrame(context))
  installTransform(context, writer)
  installSnapping(context)
  cleanups.push(installSpacingHandles(context, writer))
  const syncLayerMenu = getChunkSync("layerMenu")
  if (syncLayerMenu) {
    syncLayerMenu.installLayerMenu(context)
  } else {
    let menuLoaded = false
    const onLazyContextMenu = (event: MouseEvent): void => {
      if (menuLoaded || !selectionOwnsInput()) return
      if (context.getState().tool !== "move") return
      const onHandle = event.target instanceof Element && event.target.closest("[data-handle]") !== null
      if (isChrome(event.target) && !onHandle) return
      event.preventDefault()
      event.stopPropagation()
      menuLoaded = true
      window.removeEventListener("contextmenu", onLazyContextMenu, true)
      const target = event.target
      const { clientX, clientY, button, buttons } = event
      void loadChunk("layerMenu").then((mod) => {
        mod.installLayerMenu(context)
        if (target instanceof EventTarget) {
          target.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY, button, buttons })
          )
        }
      })
    }
    withDezziListeners(() => {
      window.addEventListener("contextmenu", onLazyContextMenu, true)
    })
    cleanups.push(() => window.removeEventListener("contextmenu", onLazyContextMenu, true))
  }
  cleanups.push(installTextEditNotes(context, writer))

  type HoverProbe =
    | { kind: "unknown" }
    | { kind: "stale"; x: number; y: number }
    | { kind: "chrome"; x: number; y: number }
    | { kind: "canvas"; x: number; y: number; hit: Element | null }

  let probe: HoverProbe = { kind: "unknown" }

  const topHit = (x: number, y: number): Element | null => {
    let fallback: Element | null = null
    for (const raw of document.elementsFromPoint(x, y)) {
      if (isChrome(raw)) return null
      if (!isLayerCandidate(raw)) continue
      if (boxContainsPoint(raw, x, y)) return raw
      if (!fallback) fallback = raw
    }
    return fallback
  }

  const hitFor = (event: { target: EventTarget | null; clientX: number; clientY: number }) => {
    if (isCanvasElement(event.target) && boxContainsPoint(event.target, event.clientX, event.clientY)) {
      return event.target
    }
    const hit = topHit(event.clientX, event.clientY)
    if (hit) return hit
    if (isCanvasElement(event.target)) return event.target
    return resolver.hitStack(event.clientX, event.clientY)[0] ?? null
  }

  let memo: { hit: Element; deep: boolean; scope: Element | null; found: LayerElement | null } | null = null
  const forget = () => {
    memo = null
    // Drop any cached DOM hit so a modifier press after scroll/resize/refresh
    // re-queries what is actually under the pointer now.
    if (probe.kind === "canvas") probe = { kind: "stale", x: probe.x, y: probe.y }
  }
  cleanups.push(
    context.onRefresh(forget),
    listen(window, "scroll", forget, { capture: true, passive: true }),
    listen(window, "resize", forget, { passive: true })
  )

  /** The one answer both the outline and the click use. */
  const targetFor = (hit: Element | null, deep: boolean): LayerElement | null => {
    if (!hit) return null
    const held = activeScope()
    let found: LayerElement | null
    if (memo && memo.hit === hit && memo.deep === deep && memo.scope === held) found = memo.found
    else {
      found = resolver.resolve(hit, held, deep)
      memo = { hit, deep, scope: held, found }
    }
    return isLocked(found) ? null : found
  }

  const marquee = installMarquee(context)

  const setHovered = (hovered: Element | null) => {
    if (context.getState().hovered !== hovered) context.setState({ hovered })
  }

  const previewDeepSelect = (event: KeyboardEvent) => {
    if (probe.kind === "unknown" || probe.kind === "chrome") return
    let hit: Element | null
    if (probe.kind === "stale") {
      hit = topHit(probe.x, probe.y)
      probe = { kind: "canvas", x: probe.x, y: probe.y, hit }
    } else {
      hit = probe.hit && probe.hit.isConnected ? probe.hit : topHit(probe.x, probe.y)
      probe = { kind: "canvas", x: probe.x, y: probe.y, hit }
    }
    if (hit === null) return
    const target = targetFor(hit, isDeepSelect(event))
    const current = context.getState().hovered
    if (target === current) return
    if (target && current) dipHoverOutline()
    setHovered(target)
  }

  const onPointerMove = (event: PointerEvent) => {
    if (gestureLive()) return
    if (!selectionOwnsInput()) {
      probe = { kind: "stale", x: event.clientX, y: event.clientY }
      return
    }
    if (isChrome(event.target)) {
      const wasChrome = probe.kind === "chrome"
      probe = { kind: "chrome", x: event.clientX, y: event.clientY }
      // Clear stale canvas hover when entering chrome so selection painter does
      // not keep tracking a host element while hovering toolbar/panels. Keep
      // subsequent moves inside chrome untouched so Layers row hover stays live.
      if (!wasChrome) setHovered(null)
      return
    }
    const hit = hitFor(event)
    probe = { kind: "canvas", x: event.clientX, y: event.clientY, hit }
    releaseHoverDip()
    setHovered(targetFor(hit, isDeepSelect(event)))
  }

  /** What a press selects, and where it leaves the scope. */
  const pick = (target: LayerElement, hit: Element | null, deep: boolean, additive: boolean) => {
    if (additive) context.select(target, { additive: true })
    else context.select(target)
    if (deep) {
      setScope(resolver.layerParent(target))
    } else {
      const held = activeScope()
      if (context.getState().scope && (!held || !hit || !held.contains(hit))) {
        setScope(resolver.layerParent(target))
      }
    }
  }

  /**
   * Deferred multi-selection click bound to the initiating pointerId and
   * selection snapshot, cleared on blur, drag start, stand-down, or selection change.
   */
  let heldClick: {
    pointerId: number
    target: LayerElement
    hit: Element | null
    selection: readonly Selection[]
  } | null = null

  cleanups.push(
    onDragStart(() => {
      heldClick = null
    })
  )
  cleanups.push(
    context.subscribe((next, previous) => {
      if (next.selection !== previous.selection || !selectionOwnsInput()) heldClick = null
    })
  )

  const onPointerDown = (event: PointerEvent) => {
    heldClick = null
    if (isChrome(event.target)) return
    if (!selectionOwnsInput()) return
    releaseChromeFocus()
    if (event.button !== 0) return

    const deep = isDeepSelect(event)
    const hit = hitFor(event)
    const target = targetFor(hit, deep)
    if (marquee.begin(event, target)) return
    if (!target) {
      clearSelection()
      return
    }
    const { selection } = context.getState()
    if (!event.shiftKey && !deep && selection.length > 1 && selection.some((entry) => entry.element === target)) {
      heldClick = { pointerId: event.pointerId, target, hit, selection }
      return
    }
    pick(target, hit, deep, event.shiftKey)
  }

  const onPointerUp = (event: PointerEvent) => {
    const click = heldClick
    if (!click || event.pointerId !== click.pointerId) return
    heldClick = null
    if (
      event.button === 0 &&
      selectionOwnsInput() &&
      click.target.isConnected &&
      context.getState().selection === click.selection
    ) {
      pick(click.target, click.hit, false, false)
    }
  }

  /** Double-click descends exactly one level and takes the scope with it. */
  const onDoubleClick = (event: MouseEvent) => {
    if (isChrome(event.target)) return
    if (!selectionOwnsInput()) return
    const hit = hitFor(event)
    if (!hit) return

    const state = context.getState()
    const primary = state.selection[0]?.element ?? null
    const base = primary && primary.contains(hit) ? primary : resolver.resolve(hit, activeScope())
    if (!base) return
    const target = resolver.resolve(hit, base)
    if (!target || target === base || isLocked(target)) return
    setScope(base)
    context.select(target)
    event.preventDefault()
    event.stopPropagation()
  }

  const nudge = (event: KeyboardEvent) => {
    const state = context.getState()
    const delta = NUDGE[event.key]
    if (!delta || state.selection.length === 0) return
    const unlocked = state.selection.filter((entry) => !isLocked(entry.element))
    if (!unlocked.length) return
    event.preventDefault()
    const step = event.shiftKey ? 10 : 1
    writer.applyStylesBatch(
      unlocked.map((entry) => ({
        selection: entry,
        writes: moveWrites(entry.element, delta[0] * step, delta[1] * step),
      })),
      `Nudge ${step}px`
    )
    scheduleRefresh()
  }

  let refreshFrame = 0
  const scheduleRefresh = () => {
    if (refreshFrame) return
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0
      context.refresh()
    })
  }

  const selectAt = (element: Element | null, next: Element | null) => {
    const target = toSelectable(element)
    if (!target) return
    context.select(target)
    setScope(next)
  }

  const deleteSelection = () => {
    const state = context.getState()
    if (!state.selection.length) return
    const unlocked = state.selection.filter((entry) => !isLocked(entry.element))
    if (!unlocked.length) return
    const held = activeScope()
    writer.applyDelete(unlocked)
    context.select(null)
    if (held && (!activeScope() || unlocked.some((entry) => entry.element.contains(held)))) setScope(null)
    context.bridge.refreshGeometry()
    context.refresh()
  }

  const deselect = () => clearSelection()

  const navigate = (action: "select-child" | "select-parent" | "next-sibling" | "prev-sibling"): boolean => {
    const state = context.getState()
    const primary = state.selection[0]?.element ?? null
    if (!primary) return false
    if (action === "select-child") {
      selectAt(resolver.layerChildren(primary)[0] ?? null, primary)
      return true
    }
    if (action === "select-parent") {
      const parent = resolver.layerParent(primary)
      selectAt(parent, parent ? resolver.layerParent(parent) : null)
      return true
    }
    const siblings = resolver.layerSiblings(primary)
    const index = siblings.indexOf(primary)
    if (index === -1 || siblings.length < 2) return true
    const step = action === "next-sibling" ? 1 : -1
    selectAt(siblings[(index + step + siblings.length) % siblings.length], state.scope)
    return true
  }

  registerCommand(CANVAS_COMMANDS.delete, deleteSelection)
  registerCommand(CANVAS_COMMANDS.deselect, deselect)
  for (const action of ["select-child", "select-parent", "next-sibling", "prev-sibling"] as const) {
    registerCommand(CANVAS_COMMANDS[action], () => {
      navigate(action)
    })
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!selectionOwnsInput()) return
    if (!ownsCanvasKeys(event)) return
    // A held modifier changes what a click would select, so the outline has to
    // follow it even while the pointer is stationary.
    if (event.key === "Meta" || event.key === "Control") {
      pressedHere.add(event.key)
      previewDeepSelect(event)
      return
    }

    const action = canvasAction(event)
    if (!action) return
    if (action === "nudge") {
      nudge(event)
      return
    }
    if (action === "delete") {
      event.preventDefault()
      deleteSelection()
      return
    }

    if (action === "deselect") {
      if (cancelGestures("escape")) {
        heldClick = null
        event.preventDefault()
        return
      }
      const state = context.getState()
      if (!state.selection.length && !state.scope) return
      event.preventDefault()
      deselect()
      return
    }

    if (!context.getState().selection.length) return
    event.preventDefault()
    navigate(action)
  }

  const pressedHere = new Set<string>()
  const onBlur = () => {
    pressedHere.clear()
    heldClick = null
  }
  const onPointerCancel = () => {
    heldClick = null
  }

  const onKeyUp = (event: KeyboardEvent) => {
    if (!pressedHere.delete(event.key)) return
    if (!selectionOwnsInput()) return
    previewDeepSelect(event)
  }

  const onClick = (event: MouseEvent) => {
    if (isHostAction() || !selectionOwnsInput()) return
    if (isChrome(event.target) || !isCanvasElement(event.target)) return
    event.preventDefault()
    event.stopPropagation()
  }

  cleanups.push(
    ...withDezziListeners(() => [
      listen(window, "blur", onBlur),
      listen(window, "pointermove", onPointerMove as EventListener, true),
      listen(window, "pointerdown", onPointerDown as EventListener, true),
      listen(window, "pointerup", onPointerUp as EventListener, true),
      listen(window, "pointercancel", onPointerCancel, true),
      listen(window, "dblclick", onDoubleClick as EventListener, true),
      listen(window, "click", onClick as EventListener, true),
      listen(window, "keydown", onKeyDown as EventListener, true),
      listen(window, "keyup", onKeyUp as EventListener, true),
    ])
  )

  return () => {
    if (refreshFrame) cancelAnimationFrame(refreshFrame)
    refreshFrame = 0
    setSelectionCanvasBlockGate(() => false)
    for (let i = cleanups.length - 1; i >= 0; i -= 1) cleanups[i]()
  }
}
