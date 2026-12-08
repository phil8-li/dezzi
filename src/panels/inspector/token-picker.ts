/**
 * The design-system token field and the picker it opens.
 *
 * Its own module because a picker is a surface, not a control: it owns a
 * popover, a filter, roving keyboard state and a way back to the field. In
 * `field.ts` it would sit in front of every other inspector section; in the
 * design-system section it would be buried under the catalog logic that decides
 * what the choices are.
 *
 * Nothing here knows what a token is. It takes choices that are already human —
 * a group, a leaf name, a preview — so "no machine spelling reaches the screen"
 * is a property of the type rather than something to re-remember per call site.
 */

import { clamp, clear, el } from "../../core/dom"
import { playExit, smoothScroll } from "../../core/motion"
import { focusControl, withDezziListeners } from "../../core/focus"
import { subscribe } from "../../core/store"
import { icon } from "../../core/icons"
import { tokens } from "../../core/tokens"
import { mountChrome } from "../../core/top-layer"
import { readPref, writePref } from "../../core/prefs"
import { showTip, tipAttrs } from "../../core/tooltip"
import { MIXED } from "./multi"

/** What the leading 16px slot draws. `none` keeps the name column aligned. */
export type TokenPreview =
  | { kind: "color"; css: string }
  | { kind: "text"; fontSize: number }
  | { kind: "radius"; px: number }
  // A drawing, not data about one: this module deliberately knows nothing about
  // icons, so the caller hands over the mark already made. Rebuilt per row
  // rather than shared, because a node can only be in one place at a time.
  | { kind: "glyph"; draw: () => SVGElement }
  | { kind: "none" }

export interface TokenChoice {
  id: string
  /** The path prefix, shown once as a sticky header rather than on every row. */
  group: string
  /** The segment after that prefix — the only name a row carries. */
  leaf: string
  /** The whole path, which is what the closed field reads. */
  name: string
  preview: TokenPreview
  /** A text style's `16/20`. Empty on every other axis. */
  detail: string
  /** Offered but inert. The row says so before the click, not a toast after it. */
  disabled: boolean
}

/**
 * The way out of the list, when the axis has one.
 *
 * Optional on purpose. An axis whose token is a bundle of declarations — a text
 * style, an icon's two sides — has no single raw form to type, and an axis that
 * refuses some of its own tokens for a reason would have that reason walked
 * around by a typed value. Those axes leave this out and the footer never
 * renders, rather than each of them remembering to suppress it.
 */
interface TokenCustomValue {
  /** The shape the axis wants, shown in the empty field. Never read as prose. */
  placeholder: string
  onCommit(raw: string): void
}

interface TokenFieldOptions {
  /** Stable identity so focus survives the panel rebuild a commit causes. */
  id: string
  title: string
  choices: TokenChoice[]
  /** Empty when nothing is bound, or when the binding is not certain. */
  selectedId: string
  /**
   * A token the raw value equals but is not bound to. The closed field keeps
   * the raw value, in the warning ink, with the hexagon at its end; the token's
   * name is in the tooltip and the accessible name. The list opens on it,
   * active but not checked, so Enter binds it.
   */
  matchId?: string
  /** The element's own value, in the plain spelling, for when nothing is bound. */
  fallback: { preview: TokenPreview; text: string }
  onCommit(id: string): void
  custom?: TokenCustomValue
  /**
   * A paint row's field: no leading slot, and its press opens the row's colour
   * popover rather than a list of its own (`color-popover.ts` wires it).
   *
   * The slot goes because the row already has a well, the colour button beside
   * it, and two swatches of one colour 4px apart, only one of which does
   * anything, is what folding the binding in used to draw. Figma draws one
   * swatch per paint row for the same reason. Rows the picker still leads (a
   * radius, a text style, a shadow) keep theirs: it is the only mark they get.
   * The popover's list keeps its swatches either way.
   */
  paint?: boolean
}

const POPOVER_WIDTH = 264
const EDGE = 8
const SWATCH = 16
/**
 * The chip is a scale model of a box this wide, not a box 16px wide.
 *
 * Clamping the radius to half the chip made all eight tokens the same circle:
 * the smallest radius the system ships is already 8px. Drawing the chip as a
 * shrunken 96px card keeps the eight silhouettes eight different silhouettes,
 * and the pill still saturates the cap, so it still reads as a pill.
 */
const RADIUS_REFERENCE = 96

/*
 * The picker's machine. One picker at a time, and it owns the field that
 * opened it by generation: every open takes the next number, and a close or a
 * commit from an older open is ignored.
 *
 *   closed --field click | Apply token click--> open(field, gen)
 *   open   --same trigger click | Escape | close button--> closed (focus back)
 *   open   --other trigger--> closed --> open(other, gen + 1)
 *   open   --row click | Enter | custom Enter--> closed (focus back) --> onCommit
 *   open   --outside press | outside scroll | window resize | chrome hidden--> closed
 *   open   --its field leaves the document (a rebuild)--> closed, no commit
 *   open   --input--> open (re-filter, re-place)
 *
 * A pick only ever reaches the field that is on screen: a field the panel has
 * replaced closes the list (the MutationObserver while open, `closeTokenPicker`
 * before a Design render, and a last check in `commit`), so no row writes
 * through the closure of an element the person has left.
 */
interface OpenPicker {
  generation: number
  /** The trigger that opened it, so its own trigger can close it again. */
  field: HTMLElement
  close(restoreFocus: boolean): void
  /** A colour popover outlives its row's rebuild and finds the row again. */
  survives: boolean
}
let open: OpenPicker | null = null
/** Also unique row ids in the host document, for `aria-activedescendant`. */
let generation = 0

/**
 * Closes the open list, without a commit. With `leaving`, only when the field
 * that opened it is inside that node — the call a panel makes before it
 * removes a subtree. A colour popover stays: its own commit rebuilds the row,
 * and its watch finds the new row once the rebuild has landed, or closes.
 */
export function closeTokenPicker(leaving?: Node): void {
  if (!open) return
  if (leaving && (!leaving.contains(open.field) || open.survives)) return
  open.close(false)
}

/**
 * The leading slot.
 *
 * A text style previews its own face rather than describing it, clamped to the
 * slot: a 40px display style would otherwise set the height of every row in the
 * list it appears in.
 */
function previewNode(preview: TokenPreview): HTMLElement {
  if (preview.kind === "color") {
    return el("span", {
      class: "de-token-swatch de-token-swatch--color",
      style: `background:${preview.css}`,
    })
  }
  if (preview.kind === "text") {
    return el(
      "span",
      {
        class: "de-token-swatch de-token-swatch--text",
        style: `font-size:${Math.min(preview.fontSize, SWATCH - 3)}px`,
      },
      ["Ag"]
    )
  }
  if (preview.kind === "glyph") {
    return el("span", { class: "de-token-swatch de-token-swatch--glyph" }, [preview.draw()])
  }
  if (preview.kind === "radius") {
    const scaled = Math.min((preview.px / RADIUS_REFERENCE) * SWATCH, SWATCH / 2)
    return el("span", {
      class: "de-token-swatch de-token-swatch--radius",
      style: `border-radius:${Math.round(scaled * 100) / 100}px`,
    })
  }
  return el("span", { class: "de-token-swatch" })
}

/** Groups in first-appearance order; the catalog interleaves its paths. */
function grouped(choices: readonly TokenChoice[]): Array<[string, TokenChoice[]]> {
  const groups = new Map<string, TokenChoice[]>()
  for (const choice of choices) {
    const bucket = groups.get(choice.group)
    if (bucket) bucket.push(choice)
    else groups.set(choice.group, [choice])
  }
  return [...groups]
}

export function tokenField(options: TokenFieldOptions): HTMLElement {
  const selected = options.choices.find((choice) => choice.id === options.selectedId) ?? null
  const match = selected ? null : options.choices.find((choice) => choice.id === options.matchId) ?? null
  // A dash or "Mixed" is not a value, so only those stay muted. A raw value is
  // the element's real state, and grey made it read as a placeholder.
  const unset = options.fallback.text === "—" || options.fallback.text === MIXED
  /*
   * A match keeps the raw value, not the token's name. Named in amber, it
   * differed from a binding by hue alone, which grayscale and a colour-blind
   * reader lose; the raw text plus the number field's hexagon at rest differ
   * without colour. The hexagon is drawn, not a button: the whole field
   * already opens the list, so a second control would be a second Tab stop
   * that does the same thing.
   */
  const equal = match ? `Equal to ${match.name}, not bound. Pick it to use the token` : ""
  const field = el(
    "button",
    {
      class: "de-token-field",
      type: "button",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-label": match ? `${options.title} token, equal to ${match.name}, not bound` : `${options.title} token`,
      "data-de-field": options.id,
    },
    [
      options.paint ? null : previewNode(selected ? selected.preview : options.fallback.preview),
      /*
       * The bound token's full path in `title`, because the field shows it in
       * full and then clips it.
       *
       * The popover's rows can afford to print a leaf — the group prefix is a
       * sticky header above them — but the CLOSED field has no header to lean
       * on, so it carries the whole path in a cell that is a fraction of a
       * 260px panel. `Background/Surface/Raised/Hover` reaches the reader as
       * `Background/Surfa…`, which names the group and hides the answer. This
       * is the one control in the inspector whose entire purpose is to say
       * which token is bound.
       */
      el(
        "span",
        {
          class: selected
            ? "de-token-field-name"
            : match
              ? "de-token-field-name de-token-field-name--match"
              : `de-token-field-name de-token-field-name--plain${unset ? " de-token-field-name--unset" : ""}`,
          title: selected ? selected.name : equal || options.fallback.text,
        },
        [selected ? selected.name : options.fallback.text]
      ),
      match
        ? el("span", { class: "de-token-field-glyph", "aria-hidden": "true", title: equal }, [
            icon("Variable", tokens.icon.action),
          ])
        : null,
    ]
  )
  const list = { ...options, activeId: match?.id }
  lists.set(field, list)
  // The gesture that opened it closes it. Without this the field is the one
  // control on the panel with no way to put away what it put on the screen:
  // the outside-pointerdown handler exempts its own field on purpose.
  if (!options.paint) field.addEventListener("click", () => {
    if (open?.field === field) open.close(true)
    else openPicker(field, list)
  })
  return field
}

/**
 * What the list itself needs; the closed field's own options stay with
 * `tokenField`. `activeId` is the row the keyboard starts on when nothing is
 * checked: the token a raw value equals.
 */
export type TokenListOptions = Pick<TokenFieldOptions, "title" | "choices" | "selectedId" | "onCommit" | "custom"> & {
  activeId?: string
  /**
   * Focus stays on the trigger (a Spacing box cell, itself the combobox), so
   * typing there edits the number while the arrows, Enter and Escape walk the
   * list. A press in the card keeps focus off its rows; the trigger's blur
   * closes it, unless focus went to the card's search.
   */
  keepFocus?: boolean
}

const lists = new WeakMap<HTMLElement, TokenListOptions>()

/** The list a token field opens, for the colour popover that shows it under its colour block. */
export function tokenListOf(field: HTMLElement): TokenListOptions | null {
  return lists.get(field) ?? null
}

/**
 * What the colour popover hands the list's card (`color-popover.ts`).
 *
 * The card stays the token picker's: one surface, one Escape, one outside
 * press, one way back to the field. The colour part only adds the block above
 * the search and the hooks that let the card outlive the repaint its own
 * commit causes.
 */
export interface ColorPart {
  block: HTMLElement
  /** Where focus lands: the area from the well, or null for Search. */
  land: HTMLElement | null
  /** Right edges on the anchor's, as a paint row's card sits. */
  end: boolean
  /** A press on this node is the row's own other trigger, not an outside press. */
  owns(node: Node): boolean
  /** Escape's first two answers (a gesture, typed text); true when it used the key. */
  escape(): boolean
  /** Ends a gesture in flight, writing what it previewed when `commit`. */
  finish(commit: boolean): void
  /** The row again after a rebuild, or null when it is gone. */
  refind(): { field: HTMLElement; anchor: HTMLElement; list: TokenListOptions | null } | null
  closed(): void
}

export interface PickerHandle {
  close(restoreFocus: boolean): void
  /** The row's other trigger was pressed: it owns the card now, and focus moves. */
  retrigger(field: HTMLElement, land: HTMLElement | null): void
}

/** List or grid, remembered for the colour popover's tokens. */
const VIEW_PREF = "dezzi:color-token-view"

/**
 * Opens the list from a control that is not a `tokenField`: the "Apply token"
 * button inside a number field. `trigger` takes focus back and reports
 * `aria-expanded`; `anchor` is the field the card lines up under, as Figma's
 * variable list lines up under the field rather than under its small button.
 * Pressing the trigger again closes it.
 */
export function toggleTokenList(trigger: HTMLElement, options: TokenListOptions, anchor: HTMLElement = trigger): void {
  if (open?.field === trigger) open.close(true)
  else openPicker(trigger, options, anchor)
}

export function openPicker(
  field: HTMLElement,
  options: TokenListOptions,
  anchor: HTMLElement = field,
  color?: ColorPart
): PickerHandle {
  open?.close(false)

  const mine = (generation += 1)
  const listId = `de-token-list-${mine}`
  const list = el("div", { class: "de-token-list", id: listId, role: "listbox", "aria-label": options.title })
  // A combobox rather than a bare input: focus stays here while the arrows walk
  // the list, so the active row has to be announced from here or a screen
  // reader hears nothing move.
  const search = el("input", {
    class: "de-token-search-input",
    type: "text",
    placeholder: "Search",
    role: "combobox",
    "aria-expanded": "true",
    "aria-autocomplete": "list",
    "aria-controls": listId,
    "aria-label": `Search ${options.title}`,
  }) as HTMLInputElement
  // No `+` beside the close: Figma's picker creates a style there, and this one
  // has nothing to create. A control that cannot do anything is worse than none.
  const closeButton = el(
    "button",
    {
      class: "de-mini",
      type: "button",
      title: `Close ${options.title} picker`,
      "aria-label": `Close ${options.title} picker`,
    },
    [icon("X", tokens.icon.marker)]
  )
  /**
   * The escape hatch, as a fourth child rather than a second control on the
   * closed field: the field is one button that thirty call sites drop into a
   * stack, and the panel hands focus back by that one node's identity.
   */
  // A colour popover's value field is the typed value, so its list has no footer.
  const customInput = options.custom && !color
    ? (el("input", {
        class: "de-token-custom-input",
        type: "text",
        placeholder: options.custom.placeholder,
        "aria-label": `Your own ${options.title}`,
      }) as HTMLInputElement)
    : null
  // Colour tokens only: a grid of swatches holds ten times the rows of names.
  let grid = color ? readPref(VIEW_PREF) === "grid" : false
  const toggle = color
    ? el(
        "button",
        { class: "de-mini", type: "button", title: "Show as grid", "aria-label": "Show as grid", "aria-pressed": String(grid) },
        [icon("FlowGrid", tokens.icon.marker)]
      )
    : null
  const searchRow = el("div", { class: "de-token-search" }, [icon("Search", tokens.icon.marker), search, toggle])
  /*
   * No `de-arrive`: the kit opens menus and pickers instantly, in their final
   * geometry, because they are opened dozens of times an hour and an entrance
   * is a tax on every read (MICRO-INTERACTIONS § 6).
   */
  const popover = el(
    "div",
    { class: "de-token-popover", role: "dialog", "aria-label": options.title },
    [
    el("div", { class: "de-token-popover-header" }, [
      el("span", { class: "de-token-popover-title" }, [options.title]),
      closeButton,
    ]),
    color?.block ?? null,
    searchRow,
    list,
    customInput
      ? el("div", { class: "de-token-custom" }, [
          el("span", { class: "de-token-custom-label" }, ["Your own value"]),
          customInput,
        ])
      : null,
  ])

  let visible: TokenChoice[] = []
  let rows: HTMLElement[] = []
  let active = -1

  const setActive = (next: number, tip = false) => {
    if (!rows.length) {
      active = -1
      search.removeAttribute("aria-activedescendant")
      return
    }
    active = (next + rows.length) % rows.length
    for (const [index, row] of rows.entries()) row.setAttribute("data-active", String(index === active))
    search.setAttribute("aria-activedescendant", rows[active].id)
    if (options.keepFocus) field.setAttribute("aria-activedescendant", rows[active].id)
    // jsdom has no scroller, and neither does a list short enough to fit.
    rows[active].scrollIntoView?.({ block: "nearest", behavior: smoothScroll() })
    // A swatch has no words on it, so the one the arrows land on says its name.
    if (tip && grid) showTip(rows[active])
  }

  /** The swatch on the next or previous painted row nearest by centre, as Figma's grid moves. */
  const vertical = (step: 1 | -1): number => {
    const from = rows[active]?.getBoundingClientRect()
    if (!from) return active
    let best = active
    let bestTop = Infinity
    let bestDx = Infinity
    for (const [index, row] of rows.entries()) {
      const box = row.getBoundingClientRect()
      const dy = (box.top - from.top) * step
      if (dy < 1) continue
      const dx = Math.abs(box.left + box.width / 2 - (from.left + from.width / 2))
      if (dy < bestTop - 1 || (Math.abs(dy - bestTop) <= 1 && dx < bestDx)) {
        best = index
        bestTop = dy
        bestDx = dx
      }
    }
    return best
  }

  let stopWatchingChrome = (): void => {}
  let orphanWatch: MutationObserver | null = null
  const close = (restoreFocus: boolean) => {
    if (open?.generation !== mine) return
    // A scroll, a resize or a hide mid-drag keeps what was previewed, as a scrub does.
    color?.finish(true)
    open = null
    stopWatchingChrome()
    orphanWatch?.disconnect()
    window.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("keydown", onKeyDown, true)
    window.removeEventListener("scroll", onScroll, true)
    window.removeEventListener("resize", onResize)
    field.removeEventListener("blur", onBlur)
    field.removeAttribute("aria-activedescendant")
    // Closed now; the kit's 150ms dismissal plays on an inert copy.
    playExit(popover)
    popover.remove()
    field.setAttribute("aria-expanded", "false")
    color?.closed()
    if (restoreFocus) focusControl(field)
  }

  /** Whether a pick may still write: this open is current and its field is on screen. */
  const current = (): boolean => {
    if (open?.generation !== mine) return false
    if (field.isConnected) return true
    close(false)
    return false
  }

  const commit = (choice: TokenChoice) => {
    if (choice.disabled || !current()) return
    // Focus goes back to the field BEFORE the write, not after: a commit rebuilds
    // the whole inspector, and the panel restores focus by `data-de-field`. From
    // a row inside a popover it is about to remove, there is nothing to restore.
    close(true)
    options.onCommit(choice.id)
  }

  /**
   * Same order as `commit`, for the same reason: close first, write second. A
   * value typed here is committed from an input the write is about to remove,
   * so the field has to have focus back before the panel rebuilds around it.
   */
  const commitCustom = () => {
    const raw = customInput?.value.trim() ?? ""
    if (!raw || !options.custom || !current()) return
    close(true)
    options.custom.onCommit(raw)
  }

  const rowNode = (choice: TokenChoice, index: number): HTMLElement => {
    const chosen = choice.id === options.selectedId
    const row = el(
      "button",
      {
        class: "de-token-row",
        type: "button",
        role: "option",
        id: `${listId}-${index}`,
        tabindex: "-1",
        "aria-selected": String(chosen),
        "aria-disabled": choice.disabled ? "true" : undefined,
        "data-de-choice": choice.id,
        // A swatch's name lives in its label and the chrome's tooltip.
        ...(grid ? tipAttrs(choice.name) : {}),
      },
      [
        previewNode(choice.preview),
        /*
         * The leaf, with the WHOLE path one hover away.
         *
         * The row already shows a shortened form on purpose — the group prefix
         * is hoisted into a sticky header so it is not repeated forty times —
         * and `.de-token-row-name` then ellipsises whatever is left inside a
         * 260px popover. Two layers of shortening, and the second one is not
         * deliberate: `Background/Surface/Raised/Hover` and
         * `Background/Surface/Raised/Pressed` reduce to `Hover`/`Pressed` fine,
         * but a design system that names its leaves `container-high-emphasis`
         * loses the distinguishing end of the word with nothing to recover it.
         * `choice.name` is the full path, which is what the closed field reads,
         * so the tooltip and the field agree on what was picked.
         */
        el("span", { class: "de-token-row-name", title: choice.name }, [choice.leaf]),
        choice.detail ? el("span", { class: "de-token-row-detail" }, [choice.detail]) : null,
        chosen ? el("span", { class: "de-token-row-check" }, [icon("Check", tokens.icon.marker)]) : null,
      ]
    )
    row.addEventListener("click", () => commit(choice))
    return row
  }

  const render = (query: string) => {
    // A colour popover with no colour tokens ends at its value field.
    const listed = !color || options.choices.length > 0
    if (!listed) {
      searchRow.remove()
      list.remove()
      place(anchor, popover, color?.end)
      return
    }
    if (!list.isConnected) popover.append(searchRow, list)
    if (color) list.setAttribute("data-de-view", grid ? "grid" : "list")
    const needle = query.trim().toLowerCase()
    const groups = grouped(options.choices.filter((choice) => choice.name.toLowerCase().includes(needle)))
    // Flattened through the grouping, so arrow keys walk the rows in the order
    // they are painted rather than the order the catalog happens to store.
    visible = groups.flatMap(([, entries]) => entries)
    clear(list)
    rows = []
    for (const [group, entries] of groups) {
      // Presentational: a listbox's children are its options, and a header
      // announced as one would be an option that cannot be chosen.
      list.append(el("div", { class: "de-token-group", role: "presentation" }, [group]))
      for (const entry of entries) {
        const row = rowNode(entry, rows.length)
        rows.push(row)
        list.append(row)
      }
    }
    if (!visible.length) list.append(
        el("div", { class: "de-token-empty" }, [
          customInput ? "No matching tokens. Enter your own value below." : "No matching tokens",
        ])
      )
    const chosen = visible.findIndex((choice) => choice.id === options.selectedId)
    const equal = visible.findIndex((choice) => choice.id === options.activeId)
    // The ring reads "equals your color" in a color popover, so a color no token equals rings none until the arrows walk.
    if (color && chosen < 0 && equal < 0 && !needle) {
      active = -1
      search.removeAttribute("aria-activedescendant")
    } else setActive(chosen >= 0 ? chosen : Math.max(equal, 0))
    /*
     * RE-ANCHOR, because filtering just changed this popover's height.
     *
     * `place()` used to run once, when the popover opened, and never again. That
     * is fine while the card opens downward — its top edge is the field and the
     * height grows away from it. It is wrong the moment the card has been
     * FLIPPED above its field to fit the viewport, because then the top edge is
     * derived from the height, and typing a filter that shortens the list left
     * the card anchored to a height it no longer had: it detached from the
     * control it belongs to and floated up the screen, by a hundred pixels or
     * more on a list of any length.
     *
     * Cheap to do here — one layout read on a surface the user is already
     * typing into — and it makes the anchor a property of the current list
     * rather than of the list that happened to be there when it opened.
     */
    place(anchor, popover, color?.end, list)
  }

  const onPointerDown = (event: Event) => {
    const target = event.target as Node
    if (!popover.contains(target) && !field.contains(target) && !color?.owns(target)) close(false)
  }
  /**
   * The popover is anchored to a field that scrolls with the panel, so a scroll
   * anywhere else leaves it pointing at nothing. Its OWN list is the exception,
   * and the important one: capture-phase listeners see scrolls targeted at any
   * descendant, so the unfiltered version closed the picker on the first wheel
   * tick over seventy-one colour rows — the gesture this surface exists for.
   */
  const onScroll = (event: Event) => {
    // `instanceof Node` because a document- or window-level scroll targets
    // neither, and `contains` throws rather than answering false for those.
    if (event.target instanceof Node && popover.contains(event.target)) return
    close(false)
  }
  // The card is placed in window coordinates, so a resize leaves it where the
  // field used to be; closing is the same answer a scroll gets.
  const onResize = () => close(false)
  const onBlur = (event: FocusEvent) => {
    if (!(event.relatedTarget instanceof Node && popover.contains(event.relatedTarget))) close(false)
  }
  // No Home/End: while the caret is in the search field those keys belong to
  // the text a designer is typing, and taking them costs more than the two rows
  // of travel they save in a list the arrows already walk.
  const onKeyDown = (event: KeyboardEvent) => {
    // A Spacing box cell keeps focus outside the card: Tab leaves the cell for
    // the next one, and the cell's blur closes the list.
    if (event.key === "Tab") {
      if (options.keepFocus && !popover.contains(document.activeElement)) return
      return trapTab(event)
    }
    // The same reasoning as Home and End, one field further down. While the
    // caret is in the custom field those keys belong to what is being typed:
    // Enter means "take this", not "take the row the arrows last landed on",
    // and the arrows walk the caret. Escape is the exception both ways — it is
    // the only way out of a text field that has taken the keyboard.
    if (customInput && event.target === customInput && event.key !== "Escape") return
    if (event.key === "Escape") {
      if (!color?.escape()) close(true)
    }
    // The area, the hue and the value field answer their own arrows and Enter.
    else if (color && event.target !== search) return
    else if (active < 0 && event.key.startsWith("Arrow")) setActive(0, true)
    else if (grid && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      setActive(active + (event.key === "ArrowRight" ? 1 : -1), true)
    } else if (event.key === "ArrowDown") setActive(grid ? vertical(1) : active + 1, true)
    else if (event.key === "ArrowUp") setActive(grid ? vertical(-1) : active - 1, true)
    else if (event.key === "Enter" && visible[active]) commit(visible[active])
    else return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  // A dialog keeps Tab inside it until it closes.
  const trapTab = (event: KeyboardEvent) => {
    const stops = [...popover.querySelectorAll<HTMLElement>("button, input, [tabindex]")].filter(
      (node) => node.tabIndex >= 0 && !(node as HTMLButtonElement).disabled
    )
    const at = document.activeElement
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1]
    if (!edge || (at !== edge && popover.contains(at))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    focusControl(event.shiftKey ? stops[stops.length - 1] : stops[0])
  }

  closeButton.addEventListener("click", () => close(true))
  search.addEventListener("input", () => render(search.value))
  toggle?.addEventListener("click", () => {
    grid = !grid
    toggle.setAttribute("aria-pressed", String(grid))
    writePref(VIEW_PREF, grid ? "grid" : "list")
    render(search.value)
  })
  customInput?.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key !== "Enter") return
    event.preventDefault()
    commitCustom()
  })

  if (options.keepFocus) {
    popover.addEventListener("mousedown", (event) => {
      if (event.target !== search) event.preventDefault()
    })
    field.addEventListener("blur", onBlur)
    field.setAttribute("aria-controls", listId)
  }

  /**
   * The colour popover's row came back from a rebuild: the new trigger owns the
   * card, and the list redraws with the row's new state at the same query and
   * scroll, so its check and its active row follow the edit.
   */
  const retarget = (found: NonNullable<ReturnType<ColorPart["refind"]>>) => {
    field = found.field
    anchor = found.anchor
    options = found.list ?? { ...options, choices: [] }
    field.setAttribute("aria-expanded", "true")
    if (open?.generation === mine) open.field = field
    const top = list.scrollTop
    render(search.value)
    list.scrollTop = top
  }

  mountChrome(popover)
  field.setAttribute("aria-expanded", "true")
  render("")
  open = { generation: mine, field, close, survives: Boolean(color) }
  withDezziListeners(() => {
    window.addEventListener("pointerdown", onPointerDown, true)
    window.addEventListener("keydown", onKeyDown, true)
  })
  window.addEventListener("scroll", onScroll, true)
  window.addEventListener("resize", onResize)
  /*
   * Closed when its field leaves the document: a panel rebuild (a refresh, an
   * icon set or a variant declaration landing, a selection by keyboard) puts a
   * new field in its place, and the list was built for the old one. Child
   * lists only, so the app's own style and class churn costs nothing. A colour
   * popover looks for its row first, because its own commit is what rebuilt it.
   */
  if (typeof MutationObserver === "function") {
    orphanWatch = new MutationObserver(() => {
      if (field.isConnected || open?.generation !== mine) return
      const found = color?.refind()
      if (found) retarget(found)
      else close(false)
    })
    orphanWatch.observe(document.documentElement, { childList: true, subtree: true })
  }
  // Closed when the editor is hidden. The popover hangs off `document.body`,
  // not off the inspector, and ⌘. is not one of the keys it listens for, so it
  // stayed open over the page with its rows still writing tokens.
  stopWatchingChrome = subscribe((state, previous) => {
    if (state.chromeHidden && !previous.chromeHidden) close(false)
  })
  // A Spacing box cell keeps focus (`keepFocus`); otherwise the colour popover
  // lands where its row says, and a plain list in Search.
  if (options.keepFocus) {
    // focus stays on the trigger
  } else if (color?.land) focusControl(color.land)
  else if (search.isConnected) search.focus()
  else focusControl(closeButton)

  return {
    close,
    retrigger(next, land) {
      if (open?.generation !== mine) return
      field.setAttribute("aria-expanded", "false")
      field = next
      open.field = next
      field.setAttribute("aria-expanded", "true")
      if (land) focusControl(land)
      else search.focus()
    },
  }
}

/**
 * Anchored to the field, flipped above it when the list would run off the
 * bottom. Measured after mount rather than estimated: the height depends on how
 * many tokens the axis has, and a picker whose last rows are past the viewport
 * edge is a picker those tokens cannot be chosen from.
 *
 * Its left edge sits on the field's left edge, or its right edge on the
 * field's right edge when the card would run off the window. The inspector
 * docks on the right, so a field in the second column ends its card flush with
 * that field instead of being pushed to an arbitrary spot by the clamp. A paint
 * row's colour popover always ends on its row's right edge (`end`).
 *
 * When it fits neither below nor above, it sits 8px from the top and the list
 * gives up height, never below four rows, so its last token is never past the
 * window's edge.
 */
function place(field: HTMLElement, popover: HTMLElement, end = false, list?: HTMLElement): void {
  const anchor = field.getBoundingClientRect()
  const startAligned = !end && anchor.left + POPOVER_WIDTH + EDGE <= window.innerWidth
  const left = startAligned ? anchor.left : anchor.right - POPOVER_WIDTH
  popover.style.left = `${clamp(left, EDGE, Math.max(EDGE, window.innerWidth - POPOVER_WIDTH - EDGE))}px`
  if (list) list.style.maxHeight = ""
  const height = popover.getBoundingClientRect().height
  const below = anchor.bottom + 4
  const above = anchor.top - 4 - height
  if (below + height + EDGE <= window.innerHeight) popover.style.top = `${below}px`
  else if (above >= EDGE || !list?.isConnected) popover.style.top = `${Math.max(EDGE, above)}px`
  else {
    popover.style.top = `${EDGE}px`
    const rest = height - list.getBoundingClientRect().height
    // Four list rows (28px, `space.3xl`); a grid shows more in the same height.
    list.style.maxHeight = `${Math.max(4 * tokens.space["3xl"], window.innerHeight - 2 * EDGE - rest)}px`
  }
}
