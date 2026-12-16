/**
 * The canvas context menu: Figma's right-click menu, with the "Select layer"
 * stack as its first entry.
 *
 * The stack is what makes the scope rule tolerable: a plain click deliberately
 * refuses to go deep, so there has to be one gesture that lists everything
 * under the cursor and lets the user say which one they meant. Its rows come
 * from `core/resolve`, which deduplicates SVG geometry and sorts the stack in
 * the same document order as the Layers panel. It sits in a submenu, as in
 * Figma, so the actions below it stay one short list.
 *
 * Every action is a named command from `core/commands.ts` and every shortcut
 * is read from `core/keymap.ts`, so the menu cannot advertise a key or a
 * behavior the keyboard does not have. Copy and Select matching are the two
 * items with no command: copy needs the click's user activation, and no key is
 * bound to either.
 *
 * The second entry, **Ask agent**, is the other submenu: the passes
 * (`annotations/passes.ts`), then **Add a note…**. It sits right under the
 * stack, above every direct edit, because asking the agent is this product's
 * main verb and the two submenus belong together at the top: the first says
 * which layer, the second what to ask about it. Picking a pass files a note on
 * every selected layer; the menu never edits the page itself here.
 *
 * The menu is one of three states, moved only by `setMenu()`:
 *
 *   closed  --right-click on the canvas (selection owns input)---------> open
 *   open    --hover, click or ArrowRight on a submenu's trigger---------> submenu
 *   submenu --hover a sibling item, ArrowLeft or Escape-----------------> open
 *   submenu --hover the other submenu's trigger-------------------------> submenu (the other one)
 *   open | submenu --Escape, Tab, outside press, scroll, blur, an item
 *                    click, the editor standing down or hiding----------> closed
 *   open | submenu --sibling reply, or the selection's commands landing--> same state, rows rebuilt
 */

import { composeNote, passList, runPass } from "../annotations/passes"
import { arrangeRef, canArrange, siblingLines, type ArrangeMove } from "../core/arrange"
import { copyText, COPY_REFUSED } from "../core/clipboard"
import { hasCommand, runCommand } from "../core/commands"
import { boxContainsPoint, el, isCanvasElement, isChrome } from "../core/dom"
import { CODE_VIEWS, codeText, elementCode } from "../core/element-code"
import { focusControl, withDezziListeners } from "../core/focus"
import { icon } from "../core/icons"
import { shortcutText } from "../core/keymap"
import { playExit } from "../core/motion"
import { getResolver, toSelectable } from "../core/resolve"
import { activeScope, editorStandDownChanged, isLocked, selectionOwnsInput, setScope } from "../core/store"
import { tokens } from "../core/tokens"
import type { EditorContext } from "../core/context"
import type { LayerElement } from "../core/types"
import { matchingLayers } from "./matching"

/** Deeper than this the stack is layout wrappers, and the menu is a wall of divs. */
const MAX_ROWS = 12
const EDGE = 8
/** The submenu's first row lines up with its trigger: the card's padding plus hairline. */
const SUBMENU_INSET = 6

interface Action {
  label: string
  /** The command whose key is printed, and which runs unless `run` is given. */
  command?: string
  run?: () => void
  enabled: boolean
}

/** Whether the element lays out its children, which is what auto layout means here. */
function hasAutoLayout(element: Element): boolean {
  const display = getComputedStyle(element).display
  return display === "flex" || display === "inline-flex" || display === "grid" || display === "inline-grid"
}

export function installLayerMenu(context: EditorContext): void {
  const resolver = getResolver(context.bridge)
  const submenu = el("div", {
    class: "de-layer-menu de-ctx-submenu",
    role: "menu",
    "aria-label": "Select layer",
    style: "display:none",
  })
  const askMenu = el("div", {
    class: "de-layer-menu de-ctx-submenu de-ctx-submenu--ask",
    role: "menu",
    "aria-label": "Ask agent",
    style: "display:none",
  })
  // Both submenu cards live inside the action card, so one `contains` answers
  // "was this click outside the menu" for all three.
  const menu = el(
    "div",
    {
      class: "de-layer-menu de-ctx-menu",
      role: "menu",
      "aria-label": "Layer actions",
      style: "display:none",
    },
    [submenu, askMenu]
  )
  const submenus: HTMLElement[] = [submenu, askMenu]
  context.slots.overlay.append(menu)

  type MenuState =
    | { kind: "closed"; epoch: number }
    | { kind: "open"; epoch: number }
    | { kind: "submenu"; epoch: number; card: HTMLElement }

  let menuState: MenuState = { kind: "closed", epoch: 0 }
  let returnFocus: HTMLElement | null = null
  let trigger: HTMLButtonElement | null = null
  let askTrigger: HTMLButtonElement | null = null
  let stack: LayerElement[] = []

  const openSubCard = (): HTMLElement | null => (menuState.kind === "submenu" ? menuState.card : null)
  const triggerOf = (card: HTMLElement | null) => (card === submenu ? trigger : card === askMenu ? askTrigger : null)

  /**
   * The one writer. The cards' `display` follows the state rather than being
   * read back as it, and each edge does its own housekeeping here.
   */
  const setMenu = (nextKind: "closed" | "open" | "submenu", card: HTMLElement | null = null) => {
    const previous = menuState
    if (nextKind === previous.kind && (nextKind !== "submenu" || card === (previous.kind === "submenu" ? previous.card : null))) {
      return
    }
    const epoch = previous.kind === "closed" && nextKind !== "closed" ? previous.epoch + 1 : previous.epoch
    menuState =
      nextKind === "submenu" && card
        ? { kind: "submenu", epoch, card }
        : nextKind === "open"
          ? { kind: "open", epoch }
          : { kind: "closed", epoch }

    if (nextKind === "closed") {
      playExit(menu)
      menu.style.display = "none"
    }
    if (previous.kind === "submenu") {
      previous.card.style.display = "none"
      while (previous.card.firstChild) previous.card.removeChild(previous.card.firstChild)
      triggerOf(previous.card)?.setAttribute("aria-expanded", "false")
      context.setState({ hovered: null })
    }
    if (nextKind === "submenu" && card) {
      card.style.display = "block"
      triggerOf(card)?.setAttribute("aria-expanded", "true")
    }
    if (previous.kind === "closed" && nextKind !== "closed") menu.style.display = "block"
  }

  const closeSubmenu = () => {
    if (menuState.kind === "submenu") setMenu("open")
  }

  const clearItems = () => {
    for (const child of Array.from(menu.children)) if (!submenus.includes(child as HTMLElement)) child.remove()
  }

  const close = (restoreFocus = false) => {
    if (menuState.kind === "closed") return
    setMenu("closed")
    clearItems()
    trigger = null
    askTrigger = null
    stack = []
    context.setState({ hovered: null })
    if (restoreFocus && returnFocus?.isConnected) focusControl(returnFocus)
    returnFocus = null
  }

  const stackRow = (element: Element) => {
    const meta = resolver.meta(element)
    const selectable = toSelectable(element)
    const locked = Boolean(selectable && isLocked(selectable))
    const node = el(
      "button",
      {
        class: `de-layer-menu-row${meta.isRoot ? " de-layer-menu-row--component" : ""}`,
        type: "button",
        role: "menuitem",
        tabindex: "-1",
        ...(locked ? { "aria-disabled": "true" } : {}),
        title: meta.name === meta.tag ? meta.name : `${meta.name} · ${meta.tag}`,
      },
      [meta.name]
    )
    if (!locked) {
      node.addEventListener("pointerenter", () => {
        context.setState({ hovered: selectable })
        focusControl(node)
      })
      node.addEventListener("click", () => {
        const target = toSelectable(element)
        close(true)
        if (!target || isLocked(target)) return
        context.select(target)
        // Picking out of the stack is an explicit depth choice, so the scope
        // follows it and the next plain click stays at that level.
        setScope(resolver.layerParent(target))
      })
    }
    return node
  }

  const item = (label: string, options: { shortcut?: string; enabled?: boolean } = {}) => {
    const enabled = options.enabled ?? true
    const node = el(
      "button",
      {
        class: "de-ctx-item",
        type: "button",
        role: "menuitem",
        tabindex: "-1",
        ...(enabled ? {} : { "aria-disabled": "true" }),
      },
      [el("span", { class: "de-ctx-label" }, [label])]
    )
    if (options.shortcut) {
      node.append(el("span", { class: "de-ctx-shortcut", "aria-hidden": "true" }, [options.shortcut]))
    }
    // Hovering a sibling closes the open submenu, as a native submenu does.
    node.addEventListener("pointerenter", () => {
      if (node !== triggerOf(openSubCard())) closeSubmenu()
      if (enabled) focusControl(node)
    })
    return node
  }

  /** A row inside the Ask agent card: the context menu's row, acting on pick. */
  const askRow = (label: string, run: () => void) => {
    const node = el(
      "button",
      { class: "de-ctx-item", type: "button", role: "menuitem", tabindex: "-1" },
      [el("span", { class: "de-ctx-label" }, [label])]
    )
    node.addEventListener("pointerenter", () => focusControl(node))
    node.addEventListener("click", () => {
      close(true)
      run()
    })
    return node
  }

  /** The selected layers a pass files on, read when it runs. */
  const selectedElements = () => context.getState().selection.map((entry) => entry.element)

  const fillAsk = () => {
    const passes = passList() ?? []
    for (const pass of passes) {
      askMenu.append(askRow(pass.name, () => runPass(pass, selectedElements(), (...args) => context.toast(...args))))
    }
    askMenu.append(separator())
    askMenu.append(
      askRow("Add a note…", () => {
        const primary = context.primarySelection()
        if (primary) composeNote(primary.element)
      })
    )
  }

  const submenuTrigger = (label: string, card: HTMLElement, enabled = true) => {
    const node = item(label, { enabled })
    node.classList.add("de-ctx-item--submenu")
    node.setAttribute("aria-haspopup", "menu")
    node.setAttribute("aria-expanded", String(menuState.kind === "submenu" && menuState.card === card))
    node.append(
      el("span", { class: "de-ctx-chevron", "aria-hidden": "true" }, [icon("ChevronRight", tokens.icon.marker)])
    )
    node.addEventListener("pointerenter", () => openSubmenu(card, false))
    node.addEventListener("click", () => openSubmenu(card, true))
    return node
  }

  const actionItem = (action: Action) => {
    const node = item(action.label, {
      shortcut: action.command ? shortcutText(action.command) : "",
      enabled: action.enabled,
    })
    node.addEventListener("click", () => {
      if (!action.enabled) return
      const command = action.command
      const run = action.run ?? (() => command && runCommand(command))
      close(true)
      // Synchronous, so Copy still holds the click's user activation, which
      // both clipboard routes need (`core/clipboard.ts`).
      run()
    })
    return node
  }

  const separator = () => el("div", { class: "de-ctx-separator", role: "separator" })

  const copyAction = (label: string, text: string | null, toast: string): Action => ({
    label,
    enabled: text !== null,
    run: () => {
      if (text === null) return
      void copyText(text).then((copied) =>
        copied ? context.toast(toast) : context.toast(COPY_REFUSED, "error")
      )
    },
  })

  /*
   * Arrange is offered only where it goes somewhere, which needs the sibling
   * list from the server. A known list decides it now; an unknown one leaves
   * the item on and repaints when the reply lands. The command itself is a
   * no-op at the end of the list, so the brief "on" is harmless.
   */
  const arrangeEnabled = (move: ArrangeMove, onReady: () => void): boolean => {
    const primary = context.primarySelection()
    if (!primary || !hasCommand(`arrange.${move}`)) return false
    const ref = arrangeRef(context.bridge, primary.element)
    if (!ref) return false
    const lines = siblingLines(context.bridge, ref, onReady)
    return lines ? canArrange(lines, ref, move) : true
  }

  const actions = (onArrangeReady: () => void): Action[][] => {
    const state = context.getState()
    const primary = context.primarySelection()
    const selected = state.selection.length > 0
    // JSX in React, HTML in Angular: the first dialect `CODE_VIEWS` offers.
    const codeView = CODE_VIEWS.find((view) => view.id !== "classes")
    const hasClasses = Boolean(primary?.element.getAttribute("class")?.trim())
    const matches = primary
      ? matchingLayers(resolver, state.selection.map((entry) => entry.element))
      : []
    const auto = primary ? hasAutoLayout(primary.element) : false
    const hidden = primary ? getComputedStyle(primary.element).display === "none" : false
    // The command locks a mixed selection, so the label says Unlock only when it will.
    const locked = selected && state.selection.every((entry) => isLocked(entry.element))
    const can = (command: string) => selected && hasCommand(command)
    const arrangeItem = (label: string, move: ArrangeMove): Action => ({
      label,
      command: `arrange.${move}`,
      enabled: arrangeEnabled(move, onArrangeReady),
    })
    return [
      [
        copyAction(
          "Copy as code",
          primary && codeView ? codeText(elementCode(primary, codeView.id)) : null,
          `Copied ${codeView?.label ?? "code"}`
        ),
        copyAction(
          "Copy classes",
          primary && hasClasses ? codeText(elementCode(primary, "classes")) : null,
          "Copied classes"
        ),
      ],
      [
        arrangeItem("Bring to front", "front"),
        arrangeItem("Bring forward", "forward"),
        arrangeItem("Send backward", "backward"),
        arrangeItem("Send to back", "back"),
      ],
      [
        auto
          ? { label: "Remove auto layout", command: "layout.auto.remove", enabled: can("layout.auto.remove") }
          : {
              label: "Add auto layout",
              command: "layout.auto.add",
              // The command refuses an element with no children to lay out.
              enabled: can("layout.auto.add") && (primary?.element.childElementCount ?? 0) > 0,
            },
        {
          label: "Select matching layers",
          enabled: matches.length > state.selection.length,
          run: () => context.selectMany(matches),
        },
      ],
      [
        { label: hidden ? "Show" : "Hide", command: "select.hide", enabled: can("select.hide") },
        { label: locked ? "Unlock" : "Lock", command: "select.lock", enabled: can("select.lock") },
      ],
      [{ label: "Delete", command: "element.delete", enabled: can("element.delete") }],
    ]
  }

  /** Viewport limits for a card: inside the canvas, between the two panels. */
  const bounds = () => {
    const rootStyle = document.documentElement.style
    const left = (Number.parseFloat(rootStyle.getPropertyValue("--de-left")) || 0) + EDGE
    const right =
      window.innerWidth - (Number.parseFloat(rootStyle.getPropertyValue("--de-right")) || 0) - EDGE
    return { left, right, top: EDGE, bottom: window.innerHeight - EDGE }
  }

  /** Starts at `start`; when that crosses `max`, flips to end at `flipEnd`. Then clamps. */
  const place = (start: number, size: number, min: number, max: number, flipEnd = start) => {
    const at = start + size > max ? flipEnd - size : start
    return Math.max(min, Math.min(at, max - size))
  }

  const build = () => {
    const before = Array.from(menu.querySelectorAll(":scope > .de-ctx-item"))
    const focused = before.indexOf(document.activeElement as Element)
    clearItems()
    trigger = submenuTrigger("Select layer", submenu)
    menu.insertBefore(trigger, submenu)
    // `passes: false` in the project's config takes the whole group away.
    askTrigger = null
    if (passList()) {
      askTrigger = submenuTrigger("Ask agent", askMenu, context.getState().selection.length > 0)
      menu.insertBefore(separator(), submenu)
      menu.insertBefore(askTrigger, submenu)
    }

    // One repaint per build, gated on the open epoch so a stale reply from an
    // earlier menu cannot rebuild a newly opened one.
    const openedEpoch = menuState.epoch
    let repainted = false
    const onArrangeReady = () => {
      if (menuState.kind === "closed" || menuState.epoch !== openedEpoch || repainted) return
      repainted = true
      build()
    }
    for (const group of actions(onArrangeReady)) {
      menu.insertBefore(separator(), submenu)
      for (const action of group) menu.insertBefore(actionItem(action), submenu)
    }
    const after = Array.from(menu.querySelectorAll<HTMLButtonElement>(":scope > .de-ctx-item"))
    if (focused >= 0 && after[focused]) focusControl(after[focused])
  }

  const openSubmenu = (card: HTMLElement, focusFirst: boolean) => {
    const opener = triggerOf(card)
    if (menuState.kind === "closed" || !opener || opener.getAttribute("aria-disabled") === "true") return
    if (openSubCard() !== card) {
      if (card === submenu) for (const element of stack) submenu.append(stackRow(element))
      else fillAsk()
      setMenu("submenu", card)
      card.style.left = "0px"
      card.style.top = "0px"
      const menuRect = menu.getBoundingClientRect()
      const triggerRect = opener.getBoundingClientRect()
      const rect = card.getBoundingClientRect()
      const limits = bounds()
      const left = place(menuRect.right, rect.width, limits.left, limits.right, menuRect.left)
      const top = place(triggerRect.top - SUBMENU_INSET, rect.height, limits.top, limits.bottom)
      // Positioned inside the outer card, so the offsets are relative to it.
      card.style.left = `${left - menuRect.left}px`
      card.style.top = `${top - menuRect.top}px`
    }
    if (focusFirst) focusRow(submenuRows(card), 0)
  }

  const onContextMenu = (event: MouseEvent) => {
    close()
    if (!selectionOwnsInput()) return
    const { tool } = context.getState()
    if (tool !== "move") return
    const onHandle = event.target instanceof Element && event.target.closest("[data-handle]") !== null
    if (isChrome(event.target) && !onHandle) return
    stack = resolver.hitStack(event.clientX, event.clientY).slice(0, MAX_ROWS)
    if (!stack.length) return

    event.preventDefault()
    event.stopPropagation()
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null

    const hit =
      isCanvasElement(event.target) && boxContainsPoint(event.target, event.clientX, event.clientY)
        ? event.target
        : stack[stack.length - 1]
    const overSelection =
      onHandle ||
      context.getState().selection.some((entry) => entry.element === hit || entry.element.contains(hit))
    const target = overSelection ? null : resolver.resolve(hit, activeScope())
    const selecting = Boolean(target && !isLocked(target))
    if (target && selecting) context.select(target)

    setMenu("open")
    const openedEpoch = menuState.epoch
    build()
    if (selecting) {
      queueMicrotask(() => {
        if (menuState.kind !== "closed" && menuState.epoch === openedEpoch) build()
      })
    }
    menu.style.left = "0px"
    menu.style.top = "0px"
    const rect = menu.getBoundingClientRect()
    const limits = bounds()
    menu.style.left = `${place(event.clientX, rect.width, limits.left, limits.right)}px`
    menu.style.top = `${place(event.clientY, rect.height, limits.top, limits.bottom)}px`
    focusRow(menuItems(), 0)
  }

  // Disabled items are skipped by the arrows, as in Figma's and the system's menus.
  const menuItems = (): HTMLButtonElement[] =>
    Array.from(menu.querySelectorAll<HTMLButtonElement>(":scope > .de-ctx-item")).filter(
      (node) => node.getAttribute("aria-disabled") !== "true"
    )

  const submenuRows = (card: HTMLElement | null): HTMLButtonElement[] =>
    card
      ? Array.from(card.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).filter(
          (node) => node.getAttribute("aria-disabled") !== "true"
        )
      : []

  const focusRow = (rows: HTMLButtonElement[], index: number) => {
    if (!rows.length) return
    const target = rows[(index + rows.length) % rows.length]
    for (const row of rows) row.tabIndex = row === target ? 0 : -1
    focusControl(target)
  }

  withDezziListeners(() => {
    window.addEventListener("contextmenu", onContextMenu, true)
    window.addEventListener(
      "pointerdown",
      (event) => {
        if (menuState.kind !== "closed" && !menu.contains(event.target as Node)) close()
      },
      true
    )
    window.addEventListener(
      "keydown",
      (event) => {
        if (menuState.kind === "closed") return
        const sub = openSubCard()
        // Route Escape/ArrowLeft/ArrowDown/ArrowUp via the explicit submenu state
        // even when hover opened the submenu while focus remained on its trigger.
        const rows = sub ? submenuRows(sub) : menuItems()
        const active = document.activeElement as HTMLButtonElement | null
        const index = active ? rows.indexOf(active) : -1
        if (event.key === "Escape" && !sub) close(true)
        else if ((event.key === "Escape" || event.key === "ArrowLeft") && sub) {
          const opener = triggerOf(sub)
          closeSubmenu()
          focusControl(opener)
        } else if (event.key === "ArrowDown") focusRow(rows, index < 0 ? 0 : index + 1)
        else if (event.key === "ArrowUp") focusRow(rows, index < 0 ? rows.length - 1 : index - 1)
        else if (event.key === "Home") focusRow(rows, 0)
        else if (event.key === "End") focusRow(rows, rows.length - 1)
        else if (event.key === "ArrowRight" && document.activeElement === trigger) openSubmenu(submenu, true)
        else if (event.key === "ArrowRight" && askTrigger && document.activeElement === askTrigger) {
          openSubmenu(askMenu, true)
        }
        else if (event.key === "Tab") close(true)
        else if ((event.key === "Enter" || event.key === " ") && index >= 0) rows[index].click()
        else return
        event.preventDefault()
        event.stopImmediatePropagation()
      },
      true
    )
    window.addEventListener("scroll", () => close(), true)
    window.addEventListener("blur", () => close())
  })
  // Closed when the editor hides or stands down: interactive mode, Notes,
  // canvas view. The card is in the overlay layer, which does not stand down,
  // so ⌘. or H left it open over the page, its rows still acting on the app the
  // editor had just handed back.
  context.subscribe((next, previous) => {
    if (editorStandDownChanged(next, previous) && !selectionOwnsInput()) close()
  })
}
