/**
 * Design options found in the running app, with nothing published for them.
 *
 * Two host-agnostic scans run together and feed `inventory.ts` as one store:
 *
 * 1. Live React tree: plain `{ label, checked, onCheckedChange }` descriptors
 *    handed to a "More" menu, settings list or toolbar, still readable in props
 *    while the menu is shut.
 * 2. Rendered DOM (works for pure HTML / vanilla JS and any framework):
 *    - Dedicated prototype / tweak control panels (`[data-ctrl-panel]`,
 *      `[data-leva]`, `[data-tweak]`, `[data-design-options]`, `#leva__root`,
 *      or a landmark whose accessible name declares prototype/design/tweak
 *      controls), even while collapsed. Folders become sections; segmented
 *      `aria-pressed` groups, radio groups, selects, range sliders, color
 *      pickers, checkboxes and switches become Dezzi rows with companion
 *      number/hex inputs deduplicated.
 *    - Standalone appearance / theme / variant switchers and color pickers
 *      outside ordinary forms, search regions and editable content.
 *
 * Recognized by shape and ARIA semantics, never by host name. Bounded and
 * best-effort: a page it does not understand yields fewer options, never an
 * error in the page.
 */

import { config } from "../core/config"
import { CHROME_ATTR } from "../core/dom"
import { withHostAction } from "../core/focus"
import { rootFibers } from "../core/react-owner"

/** Guards on a hand-written tree, not product limits. */
const MAX_FIBERS = 20000
const MAX_ITEMS = 100
const MAX_OPTIONS = 200
const MAX_LABEL = 80
const MAX_CHOICES = 16
/** One scan serves every read inside this window — a render reads several times. */
const SCAN_TTL_MS = 250

interface FiberLike {
  type: unknown
  memoizedProps: Record<string, unknown> | null
  stateNode: unknown
  child: FiberLike | null
  sibling: FiberLike | null
  return: FiberLike | null
}

/** One on/off option as a React menu built it. */
interface Toggle {
  label: string
  checked: boolean
  disabled: boolean
  set: (next: boolean) => void
}

type DiscoveredType = "BOOLEAN" | "SELECT" | "NUMBER" | "COLOR" | "STRING"

export type DiscoveredActionKind = "save" | "reset" | "copy" | "other"

/** A host control-panel action (Save, Copy, Reset, or a folder action like Replay). */
export interface DiscoveredAction {
  id: string
  folder: string | null
  kind: DiscoveredActionKind
  label: string
  ariaLabel?: string
  disabled: boolean
  dirty?: boolean
  run: () => void
}

/** A found option and where it goes in the tree. */
interface Found {
  section: string
  path: string
  type: DiscoveredType
  label: string
  value: unknown
  /** Kept on BOOLEAN options for callers reading `.checked`. */
  checked?: boolean
  disabled: boolean
  settings?: { keys: string[]; values: unknown[] }
  min?: number
  max?: number
  step?: number
  set: (next: unknown) => void
}

const LABEL_KEYS = ["label", "headline", "title", "name", "text"] as const
const STATE_KEYS = ["checked", "selected", "on", "enabled", "active", "isOn", "isChecked", "isEnabled", "value"] as const
const SETTER_KEYS = ["onCheckedChange", "onToggle", "onChange", "onValueChange", "setChecked", "setValue", "toggle"] as const
/** Props that hold structure or styling, never a list of options. */
const SKIP_PROPS = new Set(["children", "style", "className", "ref", "key", "sx", "classes"])

const PANEL_SELECTOR = [
  "[data-ctrl-panel]",
  "[data-leva]",
  "[data-tweak]",
  "[data-design-options]",
  "[data-prototype-controls]",
  "[data-controls-panel]",
  "[data-variant-controls]",
  "#leva__root",
].join(",")
const PANEL_LANDMARK_SELECTOR = 'aside, form, section, nav, [role="region"], [role="complementary"]'
const PANEL_NAME_RE =
  /\b(prototype|design|tweak|theme|appearance|variant|style|preview)\s+(controls?|options?|settings?|panel|bar|switcher|tuner)\b/i
const STANDALONE_GROUP_RE =
  /\b(appearance|theme|color\s*scheme|color\s*mode|design\s+option|variant|density|preview\s+mode)\b/i
const STANDALONE_TOGGLE_RE = /\b(dark|light)\s+(appearance|mode|theme)\b|\b(appearance|theme)\b/i
const THEME_LABEL_RE = /\b(theme|appearance|dark\s*mode|light\s*mode|color\s*scheme)\b/i
const SAVE_ACTION_RE = /^(save|saved|save\s+options?|save\s+defaults?|save\s+as\s+default|apply(\s+all)?)$/i
const RESET_ACTION_RE = /^(reset|reset\s+all|reset\s+to\s+defaults?|restore(\s+defaults?)?)$/i
const COPY_ACTION_RE = /^(copy|copied|copy\s+link|copy\s+url)$/i
const FOLDER_ACTION_RE = /^(replay|preview|run)$/i
const HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i

const isElement = (value: unknown): boolean =>
  typeof value === "object" && value !== null && "$$typeof" in value

/** The descriptor's on/off reading, or null when the object is not one. */
function toggleOf(value: unknown): Toggle | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || isElement(value)) return null
  const item = value as Record<string, unknown>
  if (typeof item.type === "string" && !/toggle|switch|check|bool/i.test(item.type)) return null
  let label = ""
  for (const key of LABEL_KEYS) {
    const raw = item[key]
    if (typeof raw === "string" && raw.trim()) {
      label = raw.trim()
      break
    }
  }
  if (!label || label.length > MAX_LABEL) return null
  const stateKey = STATE_KEYS.find((key) => typeof item[key] === "boolean")
  if (!stateKey) return null
  const setterKey = SETTER_KEYS.find((key) => typeof item[key] === "function")
  if (!setterKey) return null
  const setter = item[setterKey] as (next: boolean) => void
  return {
    label,
    checked: item[stateKey] === true,
    disabled: item.disabled === true,
    set: (next) => setter(next),
  }
}

const typeName = (type: unknown): string => {
  if (typeof type !== "function" && (typeof type !== "object" || type === null)) return ""
  const named = type as { displayName?: unknown; name?: unknown; render?: { name?: unknown }; type?: unknown }
  const own = named.displayName ?? named.name
  if (typeof own === "string" && own) return own
  // forwardRef and memo wrap the function that carries the name.
  if (typeof named.render?.name === "string") return named.render.name
  return named.type ? typeName(named.type) : ""
}

/** `CheckoutFlowView` → `Checkout flow`. Null for a minified or anonymous name. */
export function humanize(name: string): string | null {
  const core = name.replace(/(View|Page|Screen|Route|Container)$/, "")
  if (core.length < 3 || !/^[A-Z]/.test(core)) return null
  const words = core
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(" ")
  return words.map((word, index) => (index === 0 ? word : /^[A-Z]{2,}$/.test(word) ? word : word.toLowerCase())).join(" ")
}

/**
 * The section a list is filed under: the page that owns it.
 *
 * The nearest ancestor named like a page (`…View`, `…Page`, `…Screen`) wins,
 * because that is the thing a designer recognizes — "Checkout flow", not
 * "ProjectMoreMenu". Without one, the component holding the list names it, and
 * a minified tree falls back to a plain "Page options".
 */
function sectionFor(fiber: FiberLike): string {
  for (let up: FiberLike | null = fiber; up; up = up.return) {
    const name = typeName(up.type)
    if (/(View|Page|Screen|Route)$/.test(name)) {
      const human = humanize(name)
      if (human) return human
    }
  }
  return humanize(typeName(fiber.type)) ?? "Page options"
}

function isExcluded(element: Element, trusted: string): boolean {
  if (element.closest(`[${CHROME_ATTR}], [data-designlayer]`)) return true
  if (trusted) {
    try {
      if (element.closest(trusted)) return true
    } catch {
      // A malformed host selector excludes nothing.
    }
  }
  return false
}

function isDisabled(element: Element): boolean {
  if ((element as HTMLInputElement).disabled === true) return true
  if (element.getAttribute("aria-disabled") === "true") return true
  if (element.closest("[inert]")) return true
  for (let node: Element | null = element; node; node = node.parentElement) {
    if ((node as HTMLElement).inert === true) return true
  }
  return false
}

/** Visible label text with live `<output>` readouts and embedded inputs stripped out. */
function cleanText(node: Node | null): string {
  if (!node) return ""
  if (node.nodeType === 3) return node.textContent ?? ""
  if (node.nodeType !== 1) return ""
  const tag = (node as Element).tagName
  if (
    tag === "OUTPUT" ||
    tag === "INPUT" ||
    tag === "SELECT" ||
    tag === "TEXTAREA" ||
    tag === "SVG" ||
    tag === "STYLE" ||
    tag === "SCRIPT"
  ) {
    return ""
  }
  let text = ""
  for (const child of Array.from(node.childNodes)) text += cleanText(child)
  return text.replace(/\s+/g, " ").trim()
}

function labelledBy(element: Element, doc: Document): string {
  const ids = element.getAttribute("aria-labelledby")
  if (!ids) return ""
  return ids
    .trim()
    .split(/\s+/)
    .map((id) => cleanText(doc.getElementById(id)))
    .filter(Boolean)
    .join(" ")
}

function clipLabel(raw: string): string {
  const trimmed = raw.replace(/\s+/g, " ").trim()
  return trimmed && trimmed.length <= MAX_LABEL ? trimmed : ""
}

function rowOf(element: Element, scope: Element | null): Element | null {
  for (let cur = element.parentElement; cur && cur !== scope; cur = cur.parentElement) {
    const cls = typeof cur.className === "string" ? cur.className : ""
    const isRow =
      cur.tagName === "LI" ||
      cur.tagName === "TR" ||
      /(^|\s|[-_])(row|field|ctrl|control|item)(\s|[-_]|$)/i.test(cls)
    if (!isRow) continue
    if (cur.querySelectorAll('input, select, [role="group"], [role="radiogroup"]').length <= 4) return cur
  }
  return null
}

function labelForId(id: string, scope: ParentNode): string {
  if (!id) return ""
  for (const label of Array.from(scope.querySelectorAll("label[for]"))) {
    if ((label as HTMLLabelElement).htmlFor === id || label.getAttribute("for") === id) {
      const text = clipLabel(cleanText(label))
      if (text) return text
    }
  }
  return ""
}

function labelOf(element: Element, doc: Document, scope: Element | null, fallback = ""): string {
  if (element.id) {
    const explicit = labelForId(element.id, scope ?? doc)
    if (explicit) return explicit
  }
  const by = clipLabel(labelledBy(element, doc))
  if (by) return by
  const aria = clipLabel(element.getAttribute("aria-label") ?? "")
  if (aria) return aria
  const wrap = element.closest("label")
  if (wrap && (!scope || scope.contains(wrap))) {
    const text = clipLabel(cleanText(wrap))
    if (text) return text
  }
  const row = rowOf(element, scope)
  if (row) {
    const candidate = row.querySelector('label, .leva-lbl, [class*="lbl"], [class*="label"]')
    if (candidate && candidate !== element && !candidate.contains(element)) {
      const text = clipLabel(cleanText(candidate))
      if (text) return text
    }
  }
  return clipLabel(fallback)
}

function panelName(element: Element, doc: Document): string {
  const by = clipLabel(labelledBy(element, doc))
  if (by) return by
  const aria = clipLabel(element.getAttribute("aria-label") ?? "")
  if (aria) return aria
  const heading = element.querySelector(":scope > legend, :scope > summary, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > p[id]")
  return clipLabel(cleanText(heading))
}

function folderLabel(folder: Element, doc: Document): string {
  const by = clipLabel(labelledBy(folder, doc))
  if (by) return by
  const aria = clipLabel(folder.getAttribute("aria-label") ?? "")
  if (aria) return aria
  const head = folder.querySelector(
    ":scope > legend, :scope > summary, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > [data-folder-btn], :scope > div > [data-folder-btn]"
  )
  return clipLabel(cleanText(head))
}

function normalizeHex(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const match = HEX_RE.exec(raw.trim())
  if (!match) return null
  const digits = match[1].toLowerCase()
  return digits.length === 3
    ? `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`
    : `#${digits}`
}

function finiteAttr(element: Element, name: string): number | undefined {
  const raw = element.getAttribute(name)
  if (raw === null || raw.trim() === "") return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

function clickHost(element: HTMLElement): void {
  withHostAction(() => element.click())
}

function writeInputValue(element: HTMLInputElement | HTMLSelectElement, next: string): void {
  withHostAction(() => {
    const proto = Object.getPrototypeOf(element) as { value?: unknown } | null
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : undefined
    if (desc?.set) desc.set.call(element, next)
    else element.value = next
    const Evt = element.ownerDocument.defaultView?.Event ?? Event
    element.dispatchEvent(new Evt("input", { bubbles: true }))
    element.dispatchEvent(new Evt("change", { bubbles: true }))
  })
}

function readPressedGroup(
  group: Element,
  buttons: HTMLButtonElement[],
  doc: Document,
  scope: Element | null,
  fallbackLabel: string
): Omit<Found, "section" | "path"> | null {
  if (buttons.length < 2 || buttons.length > MAX_CHOICES) return null
  const label = labelOf(group, doc, scope, fallbackLabel)
  if (!label) return null
  const keys: string[] = []
  const values: string[] = []
  const seenKeys = new Set<string>()
  let active = ""
  for (const button of buttons) {
    const raw = clipLabel(cleanText(button) || button.getAttribute("aria-label") || "")
    if (!raw) return null
    let key = raw
    for (let n = 2; seenKeys.has(key); n += 1) key = `${raw} (${n})`
    seenKeys.add(key)
    keys.push(key)
    values.push(key)
    if (button.getAttribute("aria-pressed") === "true" && !active) active = key
  }
  return {
    type: "SELECT",
    label,
    value: active || values[0],
    disabled: isDisabled(group) || buttons.every((button) => isDisabled(button)),
    settings: { keys, values },
    set: (next) => {
      const index = values.indexOf(String(next))
      if (index < 0) throw new Error(`Unknown choice: ${String(next)}`)
      const target = buttons[index]
      if (target.getAttribute("aria-pressed") !== "true") clickHost(target)
    },
  }
}

function readRadioGroup(
  group: Element,
  radios: HTMLInputElement[],
  doc: Document,
  scope: Element | null,
  fallbackLabel: string
): Omit<Found, "section" | "path"> | null {
  if (radios.length < 2 || radios.length > MAX_CHOICES) return null
  const label = labelOf(group, doc, scope, fallbackLabel || radios[0].name)
  if (!label) return null
  const keys: string[] = []
  const values: string[] = []
  let active = ""
  for (const radio of radios) {
    const value = radio.value || labelOf(radio, doc, group)
    const key = labelOf(radio, doc, group, value)
    if (!key) return null
    keys.push(key)
    values.push(value)
    if (radio.checked && !active) active = value
  }
  return {
    type: "SELECT",
    label,
    value: active || values[0],
    disabled: isDisabled(group) || radios.every((radio) => isDisabled(radio)),
    settings: { keys, values },
    set: (next) => {
      const index = values.indexOf(String(next))
      if (index < 0) throw new Error(`Unknown choice: ${String(next)}`)
      const target = radios[index]
      if (!target.checked) clickHost(target)
    },
  }
}

/** Every option in the React tree and rendered DOM, as flat rows with a section and a path. */
export function scanOptions(doc: Document = document): Found[] {
  return scanPage(doc).found
}

/** Every panel and folder action discovered in rendered HTML prototype control panels. */
export function scanActions(doc: Document = document): DiscoveredAction[] {
  return scanPage(doc).actions
}

function scanPage(doc: Document = document): { found: Found[]; actions: DiscoveredAction[] } {
  const found: Found[] = []
  const actions: DiscoveredAction[] = []
  const seenLists = new WeakSet<object>()
  const seenItems = new WeakSet<object>()
  const taken = new Set<string>()
  const trusted = config.chrome?.trustedSelector || ""

  const addFound = (section: string, item: Omit<Found, "section" | "path">) => {
    if (found.length >= MAX_OPTIONS) return
    const base = `${section.replaceAll(".", " ")}.${item.label.replaceAll(".", " ")}`
    let path = base
    for (let n = 2; taken.has(path); n += 1) path = `${base} (${n})`
    taken.add(path)
    found.push({ ...item, section, path })
  }

  const take = (fiber: FiberLike, list: unknown[], section: string | null) => {
    if (seenLists.has(list)) return
    seenLists.add(list)
    const toggles: Toggle[] = []
    for (const item of list.slice(0, MAX_ITEMS)) {
      if (!item || typeof item !== "object" || seenItems.has(item)) continue
      const toggle = toggleOf(item)
      if (!toggle) continue
      seenItems.add(item)
      toggles.push(toggle)
    }
    if (!toggles.length) return
    const name = section ?? sectionFor(fiber)
    for (const toggle of toggles) {
      addFound(name, {
        type: "BOOLEAN",
        label: toggle.label,
        value: toggle.checked,
        checked: toggle.checked,
        disabled: toggle.disabled,
        set: (next) => toggle.set(next === true),
      })
    }
  }

  // 1. Live React tree (closed menus' on/off descriptors).
  try {
    for (const root of rootFibers<FiberLike>(doc, true)) {
      const pending: FiberLike[] = [root]
      let fibers = 0
      while (pending.length && fibers++ < MAX_FIBERS) {
        const fiber = pending.pop()!
        if (fiber.sibling) pending.push(fiber.sibling)
        if (fiber.child) pending.push(fiber.child)
        // Only components take option lists as props; host elements take strings.
        if (typeof fiber.type === "string" || fiber.type === null) continue
        const props = fiber.memoizedProps
        if (!props || typeof props !== "object") continue
        for (const [key, value] of Object.entries(props)) {
          if (SKIP_PROPS.has(key) || !value || typeof value !== "object" || isElement(value)) continue
          if (Array.isArray(value)) {
            take(fiber, value, null)
            continue
          }
          // A menu object one level down — `{ label: "Card layout options",
          // options: [...] }` — names its own section.
          const holder = value as Record<string, unknown>
          const label = typeof holder.label === "string" ? holder.label.trim() : ""
          for (const inner of ["options", "items"]) {
            const list = holder[inner]
            if (Array.isArray(list)) take(fiber, list, label || null)
          }
        }
      }
    }
  } catch (error) {
    console.warn("[dezzi] could not read the app's options", error)
  }

  // 2. Rendered DOM (pure HTML / vanilla JS prototype panels and standalone appearance switches).
  try {
    scanDomOptions(doc, trusted, found, actions, addFound)
  } catch (error) {
    console.warn("[dezzi] could not read DOM options", error)
  }

  return { found, actions }
}

function scanDomOptions(
  doc: Document,
  trusted: string,
  found: readonly Found[],
  actions: DiscoveredAction[],
  addFound: (section: string, item: Omit<Found, "section" | "path">) => void
): void {
  const root = doc.body
  if (!root) return

  const claimed = new WeakSet<Element>()

  const scanContainer = (container: Element, section: string) => {
    const walk = container.querySelectorAll(
      '[role="group"], [role="radiogroup"], fieldset, input, select, [role="switch"], button[aria-pressed]'
    )
    for (const node of Array.from(walk)) {
      if (claimed.has(node) || isExcluded(node, trusted)) continue
      if (node.closest('[role="search"]')) continue

      // Segmented button group (`role="group"` / `fieldset` holding 2+ `button[aria-pressed]`).
      if (node.matches('[role="group"], [role="radiogroup"], fieldset')) {
        const buttons = Array.from(
          node.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"], button[aria-pressed="false"]')
        ).filter((button) => !claimed.has(button) && !isExcluded(button, trusted))
        if (buttons.length >= 2) {
          const item = readPressedGroup(node, buttons, doc, container, section)
          if (item) {
            claimed.add(node)
            buttons.forEach((button) => claimed.add(button))
            addFound(section, item)
          }
          continue
        }
        const radios = Array.from(node.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
          (radio) => !claimed.has(radio) && !isExcluded(radio, trusted)
        )
        if (radios.length >= 2) {
          const item = readRadioGroup(node, radios, doc, container, section)
          if (item) {
            claimed.add(node)
            radios.forEach((radio) => claimed.add(radio))
            addFound(section, item)
          }
          continue
        }
        continue
      }

      if (node.tagName === "INPUT") {
        const input = node as HTMLInputElement
        const type = (input.getAttribute("type") || "text").toLowerCase()
        if (type === "hidden" || type === "search" || type === "password" || type === "email" || type === "submit" || type === "button" || type === "reset") {
          continue
        }
        if (type === "color") {
          claimed.add(input)
          // Suppress a companion hex text box in the same row so the color lists once.
          const row = rowOf(input, container)
          if (row) {
            for (const sibling of Array.from(row.querySelectorAll<HTMLInputElement>('input[type="text"], input:not([type])'))) {
              if (
                sibling.hasAttribute("data-hex") ||
                /hex/i.test(sibling.getAttribute("aria-label") || "") ||
                sibling.maxLength === 7 ||
                HEX_RE.test(sibling.value)
              ) {
                claimed.add(sibling)
              }
            }
          }
          const label = labelOf(input, doc, container, input.name || "Color")
          if (!label) continue
          addFound(section, {
            type: "COLOR",
            label,
            value: input.value,
            disabled: isDisabled(input),
            set: (next) => {
              const hex = normalizeHex(next)
              if (!hex) throw new Error(`Invalid color: ${String(next)}`)
              writeInputValue(input, hex)
            },
          })
          continue
        }
        if (type === "range") {
          claimed.add(input)
          // Suppress a companion number input in the same row; Dezzi's slider already has one.
          const row = rowOf(input, container)
          if (row) {
            for (const sibling of Array.from(row.querySelectorAll<HTMLInputElement>('input[type="number"]'))) {
              claimed.add(sibling)
            }
          }
          const label = labelOf(input, doc, container, input.name)
          if (!label) continue
          const min = finiteAttr(input, "min") ?? 0
          const max = finiteAttr(input, "max") ?? 100
          const step = input.getAttribute("step") === "any" ? undefined : (finiteAttr(input, "step") ?? 1)
          const value = Number(input.value)
          addFound(section, {
            type: "NUMBER",
            label,
            value: Number.isFinite(value) ? value : min,
            min,
            max,
            step,
            disabled: isDisabled(input),
            set: (next) => {
              const parsed = Number(next)
              if (!Number.isFinite(parsed)) throw new Error(`Invalid number: ${String(next)}`)
              const clamped = Math.min(max, Math.max(min, parsed))
              writeInputValue(input, String(clamped))
            },
          })
          continue
        }
        if (type === "checkbox") {
          claimed.add(input)
          const label = labelOf(input, doc, container, input.name)
          if (!label) continue
          addFound(section, {
            type: "BOOLEAN",
            label,
            value: input.checked,
            checked: input.checked,
            disabled: isDisabled(input),
            set: (next) => {
              if (input.checked !== (next === true)) clickHost(input)
            },
          })
          continue
        }
        if (type === "radio" && input.name) {
          const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
            (radio) => radio.name === input.name && !claimed.has(radio) && !isExcluded(radio, trusted)
          )
          const item = readRadioGroup(rowOf(input, container) ?? container, radios, doc, container, input.name)
          if (item) {
            radios.forEach((radio) => claimed.add(radio))
            addFound(section, item)
          }
          continue
        }
        if (type === "number") {
          claimed.add(input)
          const label = labelOf(input, doc, container, input.name)
          if (!label) continue
          const min = finiteAttr(input, "min")
          const max = finiteAttr(input, "max")
          const step = finiteAttr(input, "step")
          const value = Number(input.value)
          addFound(section, {
            type: "NUMBER",
            label,
            value: Number.isFinite(value) ? value : (min ?? 0),
            min,
            max,
            step,
            disabled: isDisabled(input),
            set: (next) => {
              const parsed = Number(next)
              if (!Number.isFinite(parsed)) throw new Error(`Invalid number: ${String(next)}`)
              const clamped = Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, parsed))
              writeInputValue(input, String(clamped))
            },
          })
          continue
        }
        if (type === "text" && !input.readOnly) {
          claimed.add(input)
          const label = labelOf(input, doc, container, input.name)
          if (!label) continue
          addFound(section, {
            type: "STRING",
            label,
            value: input.value,
            disabled: isDisabled(input),
            set: (next) => writeInputValue(input, String(next ?? "")),
          })
          continue
        }
        continue
      }

      if (node.tagName === "SELECT") {
        const select = node as HTMLSelectElement
        claimed.add(select)
        const options = Array.from(select.options)
        if (options.length < 2) continue
        const label = labelOf(select, doc, container, select.name)
        if (!label) continue
        const keys = options.map((opt) => clipLabel(opt.textContent ?? "") || opt.value)
        const values = options.map((opt) => opt.value)
        addFound(section, {
          type: "SELECT",
          label,
          value: select.value,
          disabled: isDisabled(select),
          settings: { keys, values },
          set: (next) => {
            const value = String(next)
            if (!values.includes(value)) throw new Error(`Unknown option: ${value}`)
            writeInputValue(select, value)
          },
        })
        continue
      }

      if (node.matches('[role="switch"]')) {
        claimed.add(node)
        const label = labelOf(node, doc, container, cleanText(node))
        if (!label) continue
        const on = node.getAttribute("aria-checked") === "true"
        addFound(section, {
          type: "BOOLEAN",
          label,
          value: on,
          checked: on,
          disabled: isDisabled(node),
          set: (next) => {
            if ((node.getAttribute("aria-checked") === "true") !== (next === true)) {
              clickHost(node as HTMLElement)
            }
          },
        })
        continue
      }

      if (node.matches('button[aria-pressed="true"], button[aria-pressed="false"]')) {
        const button = node as HTMLButtonElement
        // If sibling pressed buttons sit in a plain wrapper without `role="group"`, read them as one choice.
        const parent = button.parentElement
        if (parent && container.contains(parent)) {
          const siblings = Array.from(parent.children).filter(
            (child): child is HTMLButtonElement =>
              child.matches('button[aria-pressed="true"], button[aria-pressed="false"]') &&
              !claimed.has(child) &&
              !isExcluded(child, trusted)
          )
          if (siblings.length >= 2) {
            const item = readPressedGroup(parent, siblings, doc, container, section)
            if (item) {
              siblings.forEach((sibling) => claimed.add(sibling))
              addFound(section, item)
              continue
            }
          }
        }
        claimed.add(button)
        const label = labelOf(button, doc, container, cleanText(button))
        if (!label) continue
        const on = button.getAttribute("aria-pressed") === "true"
        addFound(section, {
          type: "BOOLEAN",
          label,
          value: on,
          checked: on,
          disabled: isDisabled(button),
          set: (next) => {
            if ((button.getAttribute("aria-pressed") === "true") !== (next === true)) clickHost(button)
          },
        })
      }
    }
  }

  // Pass A: dedicated prototype / tweak control panels.
  const panelCandidates: Element[] = []
  const seenPanels = new Set<Element>()
  const considerPanel = (el: Element) => {
    if (seenPanels.has(el) || isExcluded(el, trusted) || el.matches('[role="search"]') || el.closest('[role="search"]')) {
      return
    }
    seenPanels.add(el)
    panelCandidates.push(el)
  }
  for (const el of Array.from(root.querySelectorAll(PANEL_SELECTOR))) considerPanel(el)
  for (const el of Array.from(root.querySelectorAll(PANEL_LANDMARK_SELECTOR))) {
    if (PANEL_NAME_RE.test(panelName(el, doc))) considerPanel(el)
  }
  const panels = panelCandidates.filter(
    (candidate) => !panelCandidates.some((other) => other !== candidate && other.contains(candidate))
  )

  const seenActionKeys = new Set<string>()
  for (const panel of panels) {
    const fallbackSection = panelName(panel, doc) || "Page options"
    const folderCandidates = Array.from(panel.querySelectorAll("section, fieldset, details, [data-folder]")).filter(
      (folder) => !isExcluded(folder, trusted) && Boolean(folderLabel(folder, doc))
    )
    const folders = folderCandidates.filter(
      (folder) => !folderCandidates.some((other) => other !== folder && other.contains(folder))
    )
    const folderNames = folders.map((folder) => ({ folder, name: folderLabel(folder, doc) }))
    for (const entry of folderNames) {
      scanContainer(entry.folder, entry.name)
    }
    scanContainer(panel, fallbackSection)

    // Discover panel-level footer actions (Save, Copy, Reset) and folder actions (e.g. Replay).
    const dirty = panel.getAttribute("data-dirty") === "1"
    for (const button of Array.from(panel.querySelectorAll<HTMLButtonElement>("button"))) {
      if (claimed.has(button) || isExcluded(button, trusted)) continue
      if (
        button.hasAttribute("data-folder-btn") ||
        button.hasAttribute("data-leva-toggle") ||
        button.hasAttribute("data-collapse") ||
        button.hasAttribute("aria-expanded") ||
        button.hasAttribute("aria-pressed") ||
        button.getAttribute("role") === "switch"
      ) {
        continue
      }
      const label = clipLabel(cleanText(button))
      const aria = clipLabel(button.getAttribute("aria-label") ?? "")
      const text = label || aria
      if (!text) continue
      const ownerFolder = folderNames.find((entry) => entry.folder.contains(button))?.name ?? null
      let kind: DiscoveredActionKind | null = null
      if (
        button.matches("[data-leva-save], [data-save], [data-save-options], [data-save-defaults]") ||
        SAVE_ACTION_RE.test(text)
      ) {
        kind = "save"
      } else if (
        button.matches("[data-leva-reset], [data-reset], [data-reset-options], [data-reset-defaults]") ||
        RESET_ACTION_RE.test(text)
      ) {
        kind = "reset"
      } else if (
        button.matches("[data-leva-copy], [data-copy-url], [data-copy-link]") ||
        COPY_ACTION_RE.test(text)
      ) {
        kind = "copy"
      } else if (
        ownerFolder &&
        (button.matches("[data-leva-replay], [data-replay]") || FOLDER_ACTION_RE.test(text))
      ) {
        kind = "other"
      }
      if (!kind) continue
      const dedupeKey = `${ownerFolder ?? ""}|${kind}|${kind === "other" ? text.toLowerCase() : ""}`
      if (seenActionKeys.has(dedupeKey)) continue
      seenActionKeys.add(dedupeKey)
      claimed.add(button)
      actions.push({
        id: `dom:${ownerFolder ?? "panel"}:${kind}:${actions.length}`,
        folder: ownerFolder ? ownerFolder.replaceAll(".", " ") : null,
        kind,
        label: label || aria,
        ariaLabel: aria && aria !== label ? aria : undefined,
        disabled: isDisabled(button),
        dirty: kind === "save" ? dirty : undefined,
        run: () => clickHost(button),
      })
    }
  }

  // Pass B: standalone appearance / theme / variant switchers and color pickers outside panels.
  const inPanel = (el: Element) => panels.some((panel) => panel.contains(el))
  const skipStandalone = (el: Element) =>
    claimed.has(el) ||
    inPanel(el) ||
    isExcluded(el, trusted) ||
    Boolean(el.closest('[role="search"], [contenteditable="true"], [contenteditable=""]'))

  const seenLabels = new Set(found.map((item) => item.label.toLowerCase()))
  let hasTheme = found.some((item) => THEME_LABEL_RE.test(item.label))

  const recordStandalone = (item: Omit<Found, "section" | "path">) => {
    const key = item.label.toLowerCase()
    if (seenLabels.has(key)) return
    if (THEME_LABEL_RE.test(item.label) && hasTheme) return
    seenLabels.add(key)
    if (THEME_LABEL_RE.test(item.label)) hasTheme = true
    addFound("Page options", item)
  }

  for (const group of Array.from(root.querySelectorAll('[role="group"], [role="radiogroup"]'))) {
    if (skipStandalone(group)) continue
    const name = labelOf(group, doc, null)
    if (!STANDALONE_GROUP_RE.test(name)) continue
    const buttons = Array.from(
      group.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"], button[aria-pressed="false"]')
    ).filter((button) => !skipStandalone(button))
    if (buttons.length >= 2) {
      const item = readPressedGroup(group, buttons, doc, null, name)
      if (item) {
        claimed.add(group)
        buttons.forEach((button) => claimed.add(button))
        recordStandalone(item)
      }
      continue
    }
    const radios = Array.from(group.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
      (radio) => !skipStandalone(radio)
    )
    if (radios.length >= 2) {
      const item = readRadioGroup(group, radios, doc, null, name)
      if (item) {
        claimed.add(group)
        radios.forEach((radio) => claimed.add(radio))
        recordStandalone(item)
      }
    }
  }

  for (const color of Array.from(root.querySelectorAll<HTMLInputElement>('input[type="color"]'))) {
    if (skipStandalone(color)) continue
    const label = labelOf(color, doc, null, color.name || color.id)
    if (!label) continue
    claimed.add(color)
    recordStandalone({
      type: "COLOR",
      label,
      value: color.value,
      disabled: isDisabled(color),
      set: (next) => {
        const hex = normalizeHex(next)
        if (!hex) throw new Error(`Invalid color: ${String(next)}`)
        writeInputValue(color, hex)
      },
    })
  }

  if (!hasTheme) {
    for (const button of Array.from(
      root.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"], button[aria-pressed="false"]')
    )) {
      if (skipStandalone(button)) continue
      const label = labelOf(button, doc, null, cleanText(button))
      if (!STANDALONE_TOGGLE_RE.test(label)) continue
      claimed.add(button)
      const on = button.getAttribute("aria-pressed") === "true"
      recordStandalone({
        type: "BOOLEAN",
        label,
        value: on,
        checked: on,
        disabled: isDisabled(button),
        set: (next) => {
          if ((button.getAttribute("aria-pressed") === "true") !== (next === true)) clickHost(button)
        },
      })
      if (hasTheme) break
    }
  }

  if (!hasTheme) {
    const themeBtn = root.querySelector<HTMLButtonElement>("[data-theme-toggle]")
    if (themeBtn && !skipStandalone(themeBtn)) {
      const isDark = () =>
        doc.documentElement.dataset.theme === "dark" ||
        doc.documentElement.classList.contains("dark") ||
        /switch to light/i.test(themeBtn.getAttribute("aria-label") || "")
      const dark = isDark()
      recordStandalone({
        type: "BOOLEAN",
        label: "Dark mode",
        value: dark,
        checked: dark,
        disabled: isDisabled(themeBtn),
        set: (next) => {
          if (isDark() !== (next === true)) clickHost(themeBtn)
        },
      })
    }
  }
}

interface DiscoveredInput {
  type: DiscoveredType
  label: string
  value: unknown
  disabled: boolean
  settings?: { keys: string[]; values: unknown[] }
  min?: number
  max?: number
  step?: number
}

/** What `inventory.ts` reads: leva's store methods over the last scan. */
interface DiscoveredStore {
  readonly discovered: true
  getData(): Record<string, DiscoveredInput>
  getVisiblePaths(): string[]
  getActions(): DiscoveredAction[]
  invalidate(): void
  setValueAtPath(path: string, value: unknown, fromPanel?: boolean): void
  /** A fresh scan's fingerprint, for noticing that the app changed under the pane. */
  signature(): string
}

let cache: { at: number; found: Found[]; actions: DiscoveredAction[] } | null = null

function current(fresh = false): { found: Found[]; actions: DiscoveredAction[] } {
  const now = Date.now()
  if (!fresh && cache && now - cache.at < SCAN_TTL_MS) return cache
  const next = scanPage()
  cache = { at: now, ...next }
  return cache
}

export const discoveredStore: DiscoveredStore = {
  discovered: true,
  getData() {
    const data: Record<string, DiscoveredInput> = Object.create(null)
    for (const option of current().found) {
      data[option.path] = {
        type: option.type,
        label: option.label,
        value: option.value,
        disabled: option.disabled,
        ...(option.settings ? { settings: option.settings } : null),
        ...(option.min !== undefined ? { min: option.min } : null),
        ...(option.max !== undefined ? { max: option.max } : null),
        ...(option.step !== undefined ? { step: option.step } : null),
      }
    }
    return data
  },
  getVisiblePaths() {
    return current().found.map((option) => option.path)
  },
  getActions() {
    return current().actions
  },
  invalidate() {
    cache = null
  },
  setValueAtPath(path, value) {
    // A fresh scan, so the setter is the one from the app's latest render.
    const option = current(true).found.find((candidate) => candidate.path === path)
    if (!option) throw new Error(`No option at ${path}`)
    option.set(value)
    cache = null
  },
  signature() {
    const snap = current(true)
    const opts = snap.found
      .map((option) => {
        const val = typeof option.value === "boolean" ? (option.value ? 1 : 0) : String(option.value ?? "")
        const keys = option.settings ? `[${option.settings.keys.join(",")}]` : ""
        return `${option.path}=${val}${option.disabled ? "d" : ""}${keys}`
      })
      .join("|")
    const acts = snap.actions
      .map((action) => `${action.folder ?? ""}:${action.kind}:${action.label}:${action.disabled ? "d" : ""}:${action.dirty ? "*" : ""}`)
      .join("|")
    return `${opts}#${acts}`
  },
}
