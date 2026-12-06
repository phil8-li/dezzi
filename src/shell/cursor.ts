/**
 * The mouse cursor over the app is the avatar while the editor owns input.
 *
 * Before this, the page's own cursors were the only thing under the pointer,
 * so a link showed a hand in Inspect and a field showed a caret in Notes, and
 * neither said what a click would do: the editor took the click, not the link.
 * Now the pointer says the mode: the `point` avatar selects, the `talk` avatar
 * takes a note, and either shuts its eyes while a press is down.
 *
 * WHAT IT COVERS. The host page only. The editor's chrome keeps its own
 * cursors (the plain cursor its roots take back below, the controls' own, the
 * handles' inline cursors, the ruler guides), so the rule names the page as
 * "not inside a chrome root", the same roots `isChrome` reads. Text the editor is editing on the page shows the
 * text cursor. Interactive mode, a held Space, canvas view and a hidden editor
 * drop `designlayer-inspecting` (the shell's `syncMode`), so the page's own
 * cursors come back there with no rule of this module's involved.
 *
 * WHY A STYLE ELEMENT WITH LITERALS. The fallback for an engine without
 * `image-set()` in `cursor` is a second declaration before it, and that only
 * works with literal values: a custom property holding an unsupported value is
 * invalid at computed-value time and does not fall back to the line above.
 *
 * LAZY. A form's four images (open and pressed, 1x and 2x) are drawn the first
 * time that form is needed, and again only when the accent changes: drawing
 * them costs tens of milliseconds, which import or boot must not pay twice.
 */

import { avatarCursor, type AvatarForm } from "../core/avatar"
import { config } from "../core/config"
import { EDITOR_ROOT_SELECTOR, isChrome } from "../core/dom"

/** On `<html>` while a pointer is down on the page: the pressed frame. */
export const POINTER_DOWN_ATTR = "data-de-pointer-down"
/** On `<html>` in Notes mode while the editor owns input, beside `designlayer-inspecting`. */
export const ANNOTATING_CLASS = "designlayer-annotating"

const STYLE_ID = "designlayer-cursor"
/** The accent's own tone; the color lane writes it on `<html>`. Without it, the default accent. */
const TONE = "--de-av-k400"
const DEFAULT_HEX = "#4a5df9"

export interface CursorHandle {
  /** The shell's mode changed: draw the form it needs, if not drawn yet. */
  sync(owns: boolean, annotating: boolean): void
  destroy(): void
}

export function installCursor(): CursorHandle {
  const html = document.documentElement
  const drawn = new Set<AvatarForm>()
  let hex = ""
  let style: HTMLStyleElement | null = null

  const chrome = [EDITOR_ROOT_SELECTOR, config.chrome.trustedSelector].filter(Boolean).join(",")
  // `:where`, so the page part adds no weight: the chrome list holds an id,
  // and with its weight the rule would beat the text cursor below.
  const page = `:where(:not(:is(${chrome}), :is(${chrome}) *))`

  const readHex = (): string => {
    const value = getComputedStyle(html).getPropertyValue(TONE).trim()
    return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : DEFAULT_HEX
  }

  const value = (form: AvatarForm, pressed: boolean): string => {
    const one = avatarCursor(form, pressed, hex, 1)
    const two = avatarCursor(form, pressed, hex, 2)
    const spot = `${one.x} ${one.y}`
    return [
      `cursor: url("${one.url}") ${spot}, default !important;`,
      `cursor: image-set(url("${one.url}") 1x, url("${two.url}") 2x) ${spot}, default !important;`,
    ].join(" ")
  }

  /*
   * `!important`, here and nowhere else in the editor, because the page sets
   * its own cursors on links, buttons and fields with selectors of any
   * strength, and inline `style="cursor: …"` too. Only an important
   * declaration outranks all of them. Chrome is outside the selector, so the
   * editor's own handles and guides keep their inline cursors.
   */
  const block = (form: AvatarForm): string => {
    const mode =
      form === "talk" ? `html.designlayer-inspecting.${ANNOTATING_CLASS}` : `html.designlayer-inspecting:not(.${ANNOTATING_CLASS})`
    const at = (prefix: string) => `${prefix}, ${prefix} ${page}`
    return (
      `${at(mode)} { ${value(form, false)} }\n` +
      `${at(`${mode}[${POINTER_DOWN_ATTR}]`)} { ${value(form, true)} }\n`
    )
  }

  const write = (): void => {
    if (!drawn.size) return
    if (!style) {
      style = document.createElement("style")
      style.id = STYLE_ID
      document.head.append(style)
    }
    const text =
      [...drawn].map(block).join("") +
      // Later and as strong, so it wins over the block above for the one
      // element being typed into.
      `html.designlayer-inspecting [contenteditable="true"]:focus, html.designlayer-inspecting [contenteditable="true"]:focus * { cursor: text !important; }\n` +
      // `cursor` is inherited: left out of the rule above, a chrome root still
      // took the avatar from <body>, and so did every panel surface that sets
      // no cursor of its own. The outermost chrome nodes take the plain cursor
      // back, with no weight and no `!important`, so a control's own cursor
      // (a button's pointer, a field's caret, a resize) still wins there.
      `:where(html.designlayer-inspecting :is(${chrome}):not(:is(${chrome}) *)) { cursor: auto; }\n`
    if (style.textContent !== text) style.textContent = text
  }

  const need = (form: AvatarForm): void => {
    if (drawn.has(form)) return
    if (!hex) hex = readHex()
    drawn.add(form)
    write()
  }

  // The accent moves by one attribute and the tone properties on `<html>`.
  // The shell writes other properties on the same `style` (the insets) on
  // every panel drag, so only a change of the tone or the attribute reads
  // the computed value again.
  let key = ""
  const keyOf = () => `${html.getAttribute("data-de-accent") ?? ""}|${html.style.getPropertyValue(TONE)}`
  key = keyOf()
  // Guarded as `core/top-layer.ts` guards its own: a harness without the
  // observer still gets a cursor, in the accent it booted in.
  const watcher = typeof MutationObserver !== "function" ? null : new MutationObserver(() => {
    const next = keyOf()
    if (next === key) return
    key = next
    if (!drawn.size) return
    const read = readHex()
    if (read === hex) return
    hex = read
    write()
  })
  watcher?.observe(html, { attributes: true, attributeFilter: ["data-de-accent", "style"] })

  const down = (event: PointerEvent): void => {
    if (!html.classList.contains("designlayer-inspecting") || isChrome(event.target)) return
    if (!html.hasAttribute(POINTER_DOWN_ATTR)) html.setAttribute(POINTER_DOWN_ATTR, "")
  }
  const up = (): void => {
    if (html.hasAttribute(POINTER_DOWN_ATTR)) html.removeAttribute(POINTER_DOWN_ATTR)
  }
  // A release the page never heard (off the window, a lost capture) leaves the
  // next move with no button down: that move opens the eyes again.
  const move = (event: PointerEvent): void => {
    if (event.buttons === 0 && html.hasAttribute(POINTER_DOWN_ATTR)) up()
  }
  const hidden = (): void => {
    if (document.visibilityState === "hidden") up()
  }
  window.addEventListener("pointerdown", down, true)
  window.addEventListener("pointerup", up, true)
  window.addEventListener("pointercancel", up, true)
  window.addEventListener("pointermove", move, { capture: true, passive: true })
  window.addEventListener("blur", up)
  document.addEventListener("visibilitychange", hidden)

  return {
    sync(owns, annotating) {
      html.classList.toggle(ANNOTATING_CLASS, owns && annotating)
      if (!owns) {
        up()
        return
      }
      need(annotating ? "talk" : "point")
    },
    destroy() {
      watcher?.disconnect()
      window.removeEventListener("pointerdown", down, true)
      window.removeEventListener("pointerup", up, true)
      window.removeEventListener("pointercancel", up, true)
      window.removeEventListener("pointermove", move, true)
      window.removeEventListener("blur", up)
      document.removeEventListener("visibilitychange", hidden)
      up()
      html.classList.remove(ANNOTATING_CLASS)
      style?.remove()
      style = null
    },
  }
}
