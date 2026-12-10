/**
 * Options an outside agent proposes for one element, shown on the real page
 * for the designer to pick from before the agent writes any code
 * (`propose_options` in `server/mcp.mjs`, carried here by the command channel
 * in `shell/agent-host.ts`).
 *
 * An option is a preview, not an edit. Pointing at one (or reaching it with the
 * arrow keys) previews its styles on the element; leaving rewinds them. A click
 * keeps it: the styles go through the designer's own writer
 * (`createWriter().applyStyles`), so a kept option is one ordinary edit record
 * per property on one undo step, and previews, lands, undoes and sends like any
 * edit. **None**, Escape and the timer withdraw everything. Nothing writes
 * source.
 *
 * ## Why the preview does not go through the writer
 *
 * The writer journals every write and records an undo step, and `record`
 * clears the redo branch. A hover preview written there and rewound with
 * `undoStep` would leave the designer's redo stack emptied by a pointer that
 * merely crossed the bar, and the journal collapses a repeat of one property on
 * one element onto the designer's own row. So the preview is its own small
 * applier: it remembers each property's inline value and priority before the
 * first preview and puts exactly those back. Only a pick reaches the writer,
 * after the preview is rewound, so the edit's "from" is the page's own value.
 *
 * ## One bar
 *
 *   none    --show-------------------------------> showing
 *   showing --pointer or arrow on an option------> showing (that option previewed)
 *   showing --click or Enter on an option--------> none    (kept: an edit; answers the pick)
 *   showing --None, Escape-----------------------> none    (rewound; answers dismissed)
 *   showing --PROPOSAL_MS------------------------> none    (rewound; answers timeout)
 *   showing --another show-----------------------> showing (the new one; the old answers replaced)
 *   showing --editor hidden or the board opens---> showing, hidden and rewound until it comes back
 *
 * While a bar is up for a change, the Changes tab's row for it may say so:
 * `pendingOptions(changeId)` reads the count, and `OPTIONS_EVENT` on `window`
 * fires on every show and close.
 */

import type { EditorContext } from "../core/context"
import { selectionFor } from "../core/context"
import { after, el, isChrome, isRecord, listen } from "../core/dom"
import { withDezziListeners } from "../core/focus"
import { playExit } from "../core/motion"
import { toSelectable } from "../core/resolve"
import { mountChrome } from "../core/top-layer"
import { createWriter } from "../core/writer"
import type { LayerElement } from "../core/types"

/** How long the options wait for a pick before they withdraw themselves. */
const PROPOSAL_MS = 120_000
/** Fired on `window` when a bar shows or closes: `detail` is `{ changeId, count }`. */
export const OPTIONS_EVENT = "dezzi:agent-options"
const MAX_OPTIONS = 3
const MAX_NAME = 24
const MAX_PROPS = 8
/** Off the element's edge, and off the viewport's. */
const GAP = 8

interface AgentOption {
  name: string
  styles: Record<string, string>
}

export interface ProposeCommand {
  kind: "propose"
  selector: string
  /** The change these options answer, or null. */
  change: string | null
  options: AgentOption[]
}

interface ProposalEdit {
  property: string
  from: string
  to: string
}

export interface ProposalResult {
  picked: string | null
  edit: ProposalEdit[] | null
  reason: "timeout" | "dismissed" | "replaced" | "not-found" | null
}

const CSS_PROPERTY = /^(--[A-Za-z0-9_-]{1,80}|-?[a-z][a-z0-9-]{0,60})$/
const UNSAFE_CSS_VALUE = /(?:[;{}]|url\s*\(|@import|expression\s*\()/i

/** A proposal in a shape this page will act on, or null. The server checked it; the page checks again. */
export function readProposal(value: unknown): ProposeCommand | null {
  if (!isRecord(value) || value.kind !== "propose") return null
  if (typeof value.selector !== "string" || !value.selector.trim()) return null
  if (!Array.isArray(value.options) || value.options.length < 2 || value.options.length > MAX_OPTIONS) return null
  const options: AgentOption[] = []
  for (const raw of value.options) {
    if (!isRecord(raw) || typeof raw.name !== "string" || !raw.name.trim() || !isRecord(raw.styles)) return null
    const styles: Record<string, string> = {}
    const entries = Object.entries(raw.styles)
    if (entries.length === 0 || entries.length > MAX_PROPS) return null
    for (const [property, css] of entries) {
      if (!CSS_PROPERTY.test(property) || typeof css !== "string" || !css || css.length > 200 || UNSAFE_CSS_VALUE.test(css)) {
        return null
      }
      styles[property] = css
    }
    options.push({ name: raw.name.trim().slice(0, MAX_NAME), styles })
  }
  return {
    kind: "propose",
    selector: value.selector.trim().slice(0, 500),
    change: typeof value.change === "string" && value.change ? value.change : null,
    options,
  }
}

/** What undo has to put back, as the writer reads it: the inline value, else the computed one. */
function currentValue(element: LayerElement, property: string): string {
  return element.style.getPropertyValue(property) || getComputedStyle(element).getPropertyValue(property)
}

interface Bar {
  changeId: string | null
  count: number
  finish(result: ProposalResult): void
}

let current: Bar | null = null

/** How many options are waiting on the page for `changeId`: 0 when none. */
export function pendingOptions(changeId: string | null | undefined): number {
  return changeId && current && current.changeId === changeId ? current.count : 0
}

function announce(changeId: string | null, count: number): void {
  try {
    window.dispatchEvent(new CustomEvent(OPTIONS_EVENT, { detail: { changeId, count } }))
  } catch {
    // A listener that throws is its own problem, not the bar's.
  }
}

const isTextField = (node: Element | null): boolean =>
  node instanceof HTMLElement && (node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName))

/**
 * Shows the options on the element `command.selector` names and answers once
 * the designer picks, dismisses, or the time runs out. Never rejects.
 */
export function showOptions(context: EditorContext, command: ProposeCommand): Promise<ProposalResult> {
  current?.finish({ picked: null, edit: null, reason: "replaced" })

  let found: Element | null = null
  try {
    found = document.querySelector(command.selector)
  } catch {
    found = null
  }
  const target = found && !isChrome(found) ? toSelectable(found) : null
  if (!target) {
    context.toast(`Your agent sent options for ${command.selector}, which is not on this page.`)
    return Promise.resolve({ picked: null, edit: null, reason: "not-found" })
  }
  const element: LayerElement = target

  return new Promise((resolve) => {
    const { options } = command
    type BarState =
      | { kind: "open"; preview: { source: "pointer" | "keyboard"; index: number } | null; visibility: "visible" | "hidden" }
      | { kind: "closed" }
    let barState: BarState = { kind: "open", preview: null, visibility: "visible" }
    let hoveredButton: number | null = null

    /* ---------- the preview (lazy inline snapshot so manual edits survive) ---------- */
    let saved: Array<{ property: string; value: string; priority: string }> | null = null
    const rewind = (): void => {
      if (saved) {
        if (element.isConnected) {
          for (const entry of saved) {
            if (entry.value) element.style.setProperty(entry.property, entry.value, entry.priority)
            else element.style.removeProperty(entry.property)
          }
        }
        saved = null
      }
      if (barState.kind === "open") barState.preview = null
      paint()
    }
    const preview = (index: number | null, source: "pointer" | "keyboard" = "pointer"): void => {
      if (barState.kind !== "open") return
      if (!element.isConnected) {
        finish({ picked: null, edit: null, reason: "not-found" })
        return
      }
      if (barState.preview?.index === index && (index === null || barState.preview?.source === source)) return
      rewind()
      if (index === null || barState.visibility === "hidden") return
      const entries = Object.entries(options[index].styles)
      saved = entries.map(([property]) => ({
        property,
        value: element.style.getPropertyValue(property),
        priority: element.style.getPropertyPriority(property),
      }))
      for (const [property, value] of entries) {
        // Off first: a declaration the page wrote `!important` inline is not
        // replaced by a plain set in every engine.
        element.style.removeProperty(property)
        element.style.setProperty(property, value)
      }
      barState.preview = { source, index }
      paint()
    }

    /* ---------- the bar ---------- */
    const buttons = options.map((option, index) =>
      el(
        "button",
        {
          type: "button",
          class: "de-agent-option",
          "data-de-option": String(index),
          tabindex: index === 0 ? "0" : "-1",
          onpointerenter: () => {
            hoveredButton = index
            preview(index, "pointer")
          },
          onpointerleave: () => {
            if (hoveredButton === index) hoveredButton = null
            const kb = keyboardIndex()
            preview(kb, "keyboard")
          },
          onfocus: () => {
            if (viaKeys) preview(index, "keyboard")
          },
          onclick: () => pick(index),
        },
        [option.name]
      )
    )
    const none = el(
      "button",
      { type: "button", class: "de-agent-option de-agent-option--none", tabindex: "-1", onclick: () => finish({ picked: null, edit: null, reason: "dismissed" }) },
      ["None"]
    )
    const all = [...buttons, none]
    const node = el(
      "div",
      {
        class: "de-agent-options",
        role: "toolbar",
        "aria-label": "Options from your agent. Point at one to preview it, click to keep it.",
        tabindex: "-1",
        onkeydown: (event: Event) => onKey(event as KeyboardEvent),
        onfocusout: (event: Event) => {
          if (!node.contains((event as FocusEvent).relatedTarget as Node | null)) {
            viaKeys = false
            if (hoveredButton === null) preview(null, "keyboard")
          }
        },
      },
      [el("span", { class: "de-agent-options-label" }, ["Your agent’s options"]), ...buttons, el("span", { class: "de-agent-options-rule", "aria-hidden": "true" }), none]
    )

    function paint(): void {
      const activeIndex = barState.kind === "open" ? (barState.preview?.index ?? null) : null
      buttons.forEach((button, index) => button.toggleAttribute("data-de-previewing", index === activeIndex))
    }

    /* ---------- the keyboard ---------- */
    let viaKeys = false
    const keyboardIndex = (): number | null => {
      if (!viaKeys) return null
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      return index >= 0 ? index : null
    }
    function moveTo(index: number): void {
      const target = all[(index + all.length) % all.length]
      for (const button of all) button.tabIndex = button === target ? 0 : -1
      viaKeys = true
      target.focus()
      // None previews nothing: focusing it takes the preview off.
      if (target === none) preview(null, "keyboard")
    }
    function onKey(event: KeyboardEvent): void {
      const at = all.indexOf(document.activeElement as HTMLButtonElement)
      if (event.key === "ArrowRight" || event.key === "ArrowDown") moveTo(at < 0 ? 0 : at + 1)
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") moveTo(at < 0 ? all.length - 1 : at - 1)
      else if (event.key === "Home") moveTo(0)
      else if (event.key === "End") moveTo(all.length - 1)
      else if (event.key === "Escape") finish({ picked: null, edit: null, reason: "dismissed" })
      else if (event.key === "Enter" && at >= 0 && at < buttons.length) pick(at)
      else if (event.key === "Enter" && at < 0) moveTo(0)
      else return
      // The editor's own Escape (deselect) and arrows (nudge) must not also act.
      event.preventDefault()
      event.stopPropagation()
    }
    const onWindowEscape = (event: KeyboardEvent): void => {
      if (barState.kind !== "open" || barState.visibility === "hidden" || event.key !== "Escape") return
      if (event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      finish({ picked: null, edit: null, reason: "dismissed" })
    }

    /* ---------- where it sits ---------- */
    let frame = 0
    function place(): void {
      frame = 0
      if (barState.kind !== "open" || !node.isConnected || barState.visibility === "hidden") return
      if (!element.isConnected) {
        finish({ picked: null, edit: null, reason: "not-found" })
        return
      }
      const box = element.getBoundingClientRect()
      const width = node.offsetWidth
      const height = node.offsetHeight
      // Above the element when there is room, else below it: never over it.
      let top = box.top - height - GAP
      if (top < GAP) top = box.bottom + GAP
      top = Math.min(Math.max(top, GAP), window.innerHeight - height - GAP)
      const left = Math.min(Math.max(box.left, GAP), Math.max(GAP, window.innerWidth - width - GAP))
      node.style.top = `${Math.round(top)}px`
      node.style.left = `${Math.round(left)}px`
    }
    const schedule = (): void => {
      if (frame) return
      frame = window.requestAnimationFrame(place)
    }

    /* ---------- hidden with the editor ---------- */
    const sync = (): void => {
      if (barState.kind !== "open") return
      const state = context.getState()
      const nextVis = state.chromeHidden || state.canvasView ? "hidden" : "visible"
      if (nextVis === barState.visibility) return
      barState.visibility = nextVis
      node.hidden = nextVis === "hidden"
      if (nextVis === "hidden") preview(null, "pointer")
      else schedule()
    }
    const stops: Array<() => void> = [context.subscribe(sync)]

    /* ---------- the ends ---------- */
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const timer = after(PROPOSAL_MS, () => finish({ picked: null, edit: null, reason: "timeout" }))

    function pick(index: number): void {
      if (barState.kind !== "open") return
      if (!element.isConnected) {
        finish({ picked: null, edit: null, reason: "not-found" })
        return
      }
      rewind()
      const option = options[index]
      const writes = Object.entries(option.styles).map(([property, value]) => ({ property, value }))
      const before = writes.map((write) => currentValue(element, write.property))
      createWriter().applyStyles(selectionFor(context, element), writes, `Apply ${option.name}`)
      const edit = writes
        .map((write, at) => ({ property: write.property, from: before[at], to: currentValue(element, write.property) }))
        .filter((change) => change.from !== change.to)
      finish({ picked: option.name, edit, reason: null })
    }

    function finish(result: ProposalResult): void {
      if (barState.kind === "closed") return
      if (result.picked === null) rewind()
      barState = { kind: "closed" }
      clearTimeout(timer)
      if (frame) window.cancelAnimationFrame(frame)
      for (const stop of stops) stop()
      const hadFocus = node.contains(document.activeElement)
      playExit(node)
      node.remove()
      if (hadFocus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
      if (current === bar) current = null
      announce(command.change, 0)
      resolve(result)
    }

    const bar: Bar = { changeId: command.change, count: options.length, finish }
    current = bar

    // The agent points at it, so the designer sees which element it means.
    context.chooseMode("inspecting")
    context.select(element)
    element.scrollIntoView({ block: "center", inline: "nearest" })

    mountChrome(node)
    stops.push(
      withDezziListeners(() => listen(window, "keydown", onWindowEscape as EventListener, true)),
      listen(window, "scroll", schedule, true),
      listen(window, "resize", schedule)
    )
    sync()
    place()
    // The bar is reachable at once from the keyboard, but never takes focus
    // from a field the designer is typing in.
    if (!isTextField(document.activeElement)) node.focus({ preventScroll: true })
    announce(command.change, options.length)
  })
}

/** Test seam: no bar, nothing waiting. */
export function resetOptionsForTest(): void {
  current?.finish({ picked: null, edit: null, reason: "dismissed" })
  current = null
}
