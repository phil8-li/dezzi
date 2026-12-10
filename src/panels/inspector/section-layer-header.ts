/**
 * The layer header: Figma's first row of the Design panel.
 *
 * Left, what the selection is, in Figma's words (Frame, Text, Rectangle,
 * Image, Vector, a component's name, "2 selected"). Right, the actions Figma
 * keeps there: Copy as code, Create component, then Ask agent and More
 * actions.
 *
 * Not a section: it has no body and does not fold, so it builds its own row
 * rather than calling `section()`.
 *
 * Create component cannot be done here. Extracting a component rewrites files
 * the writer does not own, so the button files a note for the coding agent in
 * the Changes tab, the same outbox every other request goes through.
 *
 * Ask agent opens the passes (`annotations/passes.ts`), the same list in the
 * same order as the canvas menu's Ask agent submenu, then Add a note…. Create
 * component stays a button rather than joining that list: it is Figma's verb
 * in Figma's place, its slot turns into "Copy path to main component" on an
 * instance, and a list holding it would duplicate a control that sits one
 * button away. It files and acknowledges exactly as a pass does
 * (`fileRequest`), so the family still behaves as one.
 */

import { composeNote, fileRequest, passList, runPass } from "../../annotations/passes"
import { COPY_REFUSED, copyText } from "../../core/clipboard"
import { runCommand } from "../../core/commands"
import { el } from "../../core/dom"
import { CODE_VIEWS, codeText, elementCode } from "../../core/element-code"
import { focusControl, withDezziListeners } from "../../core/focus"
import { icon, type IconName } from "../../core/icons"
import { shortcutText } from "../../core/keymap"
import { getResolver } from "../../core/resolve"
import { tokens } from "../../core/tokens"
import type { Selection } from "../../core/types"
import type { InspectorSection, SectionContext } from "./index"
import { miniButton } from "./field"
import { layerKindOf, type LayerKind as LayerRowKind } from "../layers"

// Figma's More actions mark.
const MORE_GLYPH: IconName = "DotsThree"
// Ask agent: a round speech bubble with lines, "write a request about this".
const ASK_GLYPH: IconName = "ChatCircleText"

/** The header's word for each layer-row kind; every frame reads "Frame", whatever its layout. */
const KIND_LABEL: Record<Exclude<LayerRowKind, "component">, string> = {
  image: "Image",
  vector: "Vector",
  text: "Text",
  "stack-horizontal": "Frame",
  "stack-vertical": "Frame",
  grid: "Frame",
  frame: "Frame",
  rectangle: "Rectangle",
}

export interface LayerKind {
  label: string
  /** A component instance: drawn in the component color, like its layer row. */
  component: boolean
}

/**
 * The selection's type, by the layers panel's own rule (`layerKindOf`), so the
 * row and the header cannot name two kinds: a component wins over what it
 * renders as, then media, vectors, a text leaf, and a box that is a Frame when
 * it holds elements and a Rectangle when it does not.
 */
export function layerKind(context: Pick<SectionContext, "editor" | "selection" | "selections">): LayerKind {
  const count = context.selections?.length ?? 1
  if (count > 1) return { label: `${count} selected`, component: false }
  const element = context.selection.element
  const meta = getResolver(context.editor.bridge).meta(element)
  const componentName = meta.isRoot ? meta.info?.componentName : undefined
  if (componentName) return { label: componentName, component: true }
  const kind = layerKindOf(element, false, null)
  return { label: kind === "component" ? element.tagName.toLowerCase() : KIND_LABEL[kind], component: false }
}

function sourcePath(selection: Selection): string | null {
  const source = selection.source
  return source ? `${source.filePath}:${source.lineNumber}` : null
}

const openHeaderMenus = new Set<{ header: HTMLElement; close: () => void }>()

/** Closes any open layer-header menus inside `within`, removing their document listeners before DOM teardown. */
export function closeLayerHeaderMenus(within: HTMLElement): void {
  for (const entry of [...openHeaderMenus]) {
    if (within.contains(entry.header) || entry.header === within) entry.close()
  }
}

interface MenuItem {
  label: string
  shortcut?: string
  disabled?: boolean
  /** A hairline above the row, to start a new group. */
  separatorBefore?: boolean
  run(): void
}

interface MenuButtonOptions {
  /** The trigger's name, and the menu's. */
  label: string
  glyph: IconName
  /** Extra classes: the trigger's, and the menu card's (which places it). */
  triggerClass: string
  menuClass?: string
}

/**
 * A header menu: a `role="menu"` under its trigger, aligned to the trigger's
 * end edge. Arrows move, Enter or Space runs, Escape closes, and focus goes
 * back to the trigger. Built on open and removed on close, so a re-render of
 * the panel cannot leave one behind. More actions and Ask agent are two of it.
 */
function menuButton(header: HTMLElement, options: MenuButtonOptions, items: () => MenuItem[]): HTMLElement {
  let menu: HTMLElement | null = null

  const trigger = miniButton({
    label: options.label,
    glyph: icon(options.glyph, tokens.icon.action),
    // `detail` is 0 for a click made with Enter or Space.
    onClick: (event) => (menu ? close(false) : open((event as MouseEvent).detail === 0)),
  })
  trigger.classList.add(options.triggerClass)
  trigger.setAttribute("aria-haspopup", "menu")
  trigger.setAttribute("aria-expanded", "false")

  const rows = (): HTMLElement[] =>
    menu ? [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')] : []

  const move = (step: number | "first" | "last"): void => {
    const list = rows()
    if (!list.length) return
    const at = list.indexOf(document.activeElement as HTMLElement)
    const last = list.length - 1
    const next =
      step === "first" || (at < 0 && step === 1)
        ? 0
        : step === "last" || (at < 0 && step === -1)
          ? last
          : (at + (step as number) + list.length) % list.length
    focusControl(list[next])
  }

  const onOutside = (event: PointerEvent): void => {
    const target = event.target as Node | null
    if (target && (menu?.contains(target) || trigger.contains(target))) return
    close(false)
  }

  let menuEntry: { header: HTMLElement; close: () => void } | null = null

  function close(restore: boolean): void {
    if (!menu) return
    menu.remove()
    menu = null
    if (menuEntry) {
      openHeaderMenus.delete(menuEntry)
      menuEntry = null
    }
    trigger.setAttribute("aria-expanded", "false")
    document.removeEventListener("pointerdown", onOutside, true)
    if (restore && trigger.isConnected) focusControl(trigger)
  }

  /*
   * A keyboard open focuses the first row, as the APG menu pattern asks. A
   * pointer open focuses the menu itself, so no row looks chosen before the
   * pointer reaches one (Figma's menus do the same) and the arrows still work.
   */
  function open(viaKeyboard: boolean): void {
    const node = el("div", {
      class: `de-layer-menu de-layerhead-menu${options.menuClass ? ` ${options.menuClass}` : ""}`,
      role: "menu",
      "aria-label": options.label,
      tabindex: "-1",
    })
    for (const item of items()) {
      if (item.separatorBefore) node.append(el("div", { class: "de-ctx-separator", role: "separator" }))
      const row = el(
        "button",
        {
          class: "de-layer-menu-row de-layerhead-menu-row",
          type: "button",
          role: "menuitem",
          tabindex: "-1",
          "aria-disabled": item.disabled ? "true" : undefined,
        },
        [
          el("span", { class: "de-layerhead-menu-label" }, [item.label]),
          item.shortcut ? el("span", { class: "de-layerhead-menu-key" }, [item.shortcut]) : null,
        ]
      )
      row.addEventListener("click", () => {
        if (item.disabled) return
        close(true)
        item.run()
      })
      node.append(row)
    }
    // Keys inside the menu stop here, so Escape closes the menu and does not
    // also clear the selection on its way to the canvas.
    node.addEventListener("keydown", (event) => {
      const keys: Record<string, () => void> = {
        ArrowDown: () => move(1),
        ArrowUp: () => move(-1),
        Home: () => move("first"),
        End: () => move("last"),
        Escape: () => close(true),
      }
      if (event.key === "Tab") return close(false)
      const action = keys[event.key]
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      action()
    })
    header.append(node)
    menu = node
    menuEntry = { header, close: () => close(false) }
    openHeaderMenus.add(menuEntry)
    trigger.setAttribute("aria-expanded", "true")
    withDezziListeners(() => {
      document.addEventListener("pointerdown", onOutside, true)
    })
    if (viaKeyboard) move("first")
    else focusControl(node)
  }

  trigger.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    event.preventDefault()
    if (!menu) open(true)
    move(event.key === "ArrowDown" ? "first" : "last")
  })

  return trigger
}

function moreMenu(header: HTMLElement, items: () => MenuItem[]): HTMLElement {
  return menuButton(header, { label: "More actions", glyph: MORE_GLYPH, triggerClass: "de-layerhead-more" }, items)
}

export const layerHeaderSection: InspectorSection = (context) => {
  const { editor, selection } = context
  const multi = (context.selections?.length ?? 1) > 1
  const kind = layerKind(context)

  const title = el("div", { class: "de-layerhead-title" }, [
    kind.component ? icon("Component", tokens.icon.inline) : null,
    el("span", { class: "de-layerhead-name", title: kind.label }, [kind.label]),
  ])

  // Called straight from the click, so `copyText` still has its activation.
  const copyCode = (): void => {
    const view = CODE_VIEWS[0]
    void copyText(codeText(elementCode(selection, view.id))).then((copied) =>
      copied ? editor.toast(`Copied ${view.label}`) : editor.toast(COPY_REFUSED, "error")
    )
  }

  const requestComponent = (): void => {
    fileRequest(
      [selection.element],
      `Create a reusable component from this <${selection.tagName}>. Keep how it looks and behaves, ` +
        "use the new component here in place of this markup, and reuse it where the same pattern repeats.",
      "Create component",
      (...args) => editor.toast(...args)
    )
  }

  // Read when the menu opens, so a pass runs on the selection as it is then;
  // a multi-selection gets one note per layer and one toast.
  const passes = passList()
  const askItems = (): MenuItem[] => {
    const state = editor.getState()
    const elements = (state.selection.length ? state.selection : [selection]).map((entry) => entry.element)
    return [
      ...(passes ?? []).map((pass) => ({ label: pass.name, run: () => runPass(pass, elements, (...args) => editor.toast(...args)) })),
      { label: "Add a note…", separatorBefore: true, run: () => composeNote(selection.element) },
    ]
  }

  // The Code view that "Go to main component" would open is not mounted, so
  // the nearest honest action is the main component's source location.
  const copyMainPath = (): void => {
    const path = sourcePath(selection)
    if (!path) return editor.toast(`No source file found for ${kind.label}`, "error")
    void copyText(path).then((copied) =>
      copied ? editor.toast(`Copied path to ${kind.label}`) : editor.toast(COPY_REFUSED, "error")
    )
  }

  const copyClasses = (): void => {
    void copyText(selection.element.getAttribute("class") ?? "").then((copied) =>
      copied ? editor.toast("Copied classes") : editor.toast(COPY_REFUSED, "error")
    )
  }

  const header = el("div", { class: `de-layerhead${kind.component ? " de-layerhead--component" : ""}` })

  // Read when the menu opens, not at render, so Hide and Lock name the state
  // the element is in at that moment.
  const items = (): MenuItem[] => {
    const state = editor.getState()
    const picked = state.selection.length ? state.selection : [selection]
    const hidden = picked.every((entry) => getComputedStyle(entry.element).display === "none")
    const locked = picked.every((entry) => state.locked?.has(entry.element))
    const list: MenuItem[] = [
      { label: "Select parent", shortcut: shortcutText("select.parent"), run: () => runCommand("select.parent") },
      { label: "Show in layers", run: () => editor.setState({ layersOpen: true, leftTab: "layers" }) },
      { label: "Scroll into view", shortcut: shortcutText("select.reveal"), run: () => runCommand("select.reveal") },
      { label: hidden ? "Show" : "Hide", shortcut: shortcutText("select.hide"), run: () => runCommand("select.hide") },
      { label: locked ? "Unlock" : "Lock", shortcut: shortcutText("select.lock"), run: () => runCommand("select.lock") },
    ]
    if (!multi) {
      list.push({ label: "Copy classes", disabled: !selection.element.getAttribute("class"), run: copyClasses })
    }
    return list
  }

  // A multi-selection has no single element to spell as code or to turn into
  // one component, so it keeps only the menu, whose commands act on the set.
  const actions = el("div", { class: "de-layerhead-actions" }, [
    multi ? null : miniButton({ label: "Copy as code", glyph: icon("Code", tokens.icon.action), onClick: copyCode }),
    multi
      ? null
      : kind.component
        ? miniButton({
            label: "Copy path to main component",
            glyph: icon("Component", tokens.icon.action),
            onClick: copyMainPath,
          })
        : miniButton({
            label: "Create component",
            glyph: icon("Component", tokens.icon.action),
            onClick: requestComponent,
          }),
    passes
      ? menuButton(
          header,
          { label: "Ask agent", glyph: ASK_GLYPH, triggerClass: "de-layerhead-ask", menuClass: "de-layerhead-menu--ask" },
          askItems
        )
      : null,
    moreMenu(header, items),
  ])

  header.append(title, actions)
  return header
}
