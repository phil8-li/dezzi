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
 * drop `dezzi-inspecting` (the shell's `syncMode`), so the page's own
 * cursors come back there with no rule of this module's involved.
 *
 * WHY A STYLE ELEMENT WITH LITERALS. The fallback for an engine without
 * `image-set()` in `cursor` is a second declaration before it, and that only
 * works with literal values: a custom property holding an unsupported value is
 * invalid at computed-value time and does not fall back to the line above.
 *
 * PNG, NEVER SVG. A browser paints an SVG cursor again on every pointer move,
 * and again after each layout while the pointer rests on the page. With the
 * avatar's SVG as the cursor that was 18ms of the page's main thread per move
 * on a screen with two device pixels per pixel (1.8ms with one), against 0.5ms
 * for the page's own cursor: the page could not keep up with the pointer. So
 * each frame is drawn on a canvas once and the sheet holds the PNG, which costs
 * what the page's own cursor costs (measured in Chromium: thread time over 600
 * moves on a page of 600 links). Until a frame's PNG is ready, and where a
 * canvas cannot make one, the page keeps its own cursor; the SVG is never one.
 *
 * LAZY. A form's four images (open and pressed, at one and two device pixels
 * per pixel) are drawn the first time that form is needed, and again only when
 * the accent changes: drawing them costs tens of milliseconds, which import or
 * boot must not pay twice.
 */

import { avatarCursorEnabled, onAvatarCursorChange } from "../core/accent"
import { avatarCursor, type AvatarForm } from "../core/avatar"
import { config } from "../core/config"
import { EDITOR_ROOT_SELECTOR, isChrome } from "../core/dom"
import { withDezziListeners } from "../core/focus"

/** On `<html>` while a pointer is down on the page: the pressed frame. */
export const POINTER_DOWN_ATTR = "data-de-pointer-down"
/** On `<html>` in Notes mode while the editor owns input, beside `dezzi-inspecting`. */
export const ANNOTATING_CLASS = "dezzi-annotating"

const STYLE_ID = "dezzi-cursor"
/** The accent's own tone; the color lane writes it on `<html>`. Without it, the default accent. */
const TONE = "--de-av-k400"
const DEFAULT_HEX = "#4a5df9"

export interface CursorHandle {
  /** The shell's mode changed: draw the form it needs, if not drawn yet. */
  sync(owns: boolean, annotating: boolean): void
  destroy(): void
}

/** Draws an image `px` wide and high and answers with it as a PNG data URL. */
export type CursorRaster = (image: string, px: number) => Promise<string>

/** A cursor is 32 CSS pixels: `avatarCursor` draws it for that size. */
const SIZE = 32

/**
 * The avatar's SVG drawn on a canvas, read back as PNG.
 *
 * A canvas that will not give the drawing back is refused, so the page keeps
 * its own cursor: a browser that guards canvas reads against fingerprinting
 * answers with a blank, opaque sheet, and that as a cursor is a white square.
 * The top right pixel tells the two apart: both forms leave that corner empty.
 */
const canvasRaster: CursorRaster = (source, px) =>
  new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas")
        canvas.width = canvas.height = px
        const context = canvas.getContext("2d")
        if (!context) throw new Error("no 2d canvas")
        context.drawImage(image, 0, 0, px, px)
        if (context.getImageData(px - 1, 0, 1, 1).data[3] > 127) throw new Error("the canvas did not return the drawing")
        resolve(canvas.toDataURL("image/png"))
      } catch (error) {
        reject(error)
      }
    }
    image.onerror = () => reject(new Error("the cursor image did not load"))
    image.src = source
  })

/** One frame, ready for the sheet: the PNG at one and at two device pixels per pixel, and the hot spot. */
interface Frame {
  one: string
  two: string
  x: number
  y: number
}

export function installCursor(raster: CursorRaster = canvasRaster): CursorHandle {
  const html = document.documentElement
  const drawn = new Set<AvatarForm>()
  // The frames in the sheet, by form and pressed state.
  const frames = new Map<string, Frame>()
  // Moves on with the accent, cursor toggle, and at teardown: a drawing that ends late,
  // for a color the page no longer wears or a disabled/gone cursor, is dropped.
  let generation = 0
  let hex = ""
  let style: HTMLStyleElement | null = null
  let enabled = avatarCursorEnabled()
  let lastOwns = false
  let lastAnnotating = false

  const chrome = [EDITOR_ROOT_SELECTOR, config.chrome.trustedSelector].filter(Boolean).join(",")
  // `:where`, so the page part adds no weight: the chrome list holds an id,
  // and with its weight the rule would beat the text cursor below.
  const page = `:where(:not(:is(${chrome}), :is(${chrome}) *))`

  const readHex = (): string => {
    const value = getComputedStyle(html).getPropertyValue(TONE).trim()
    return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : DEFAULT_HEX
  }

  const frameKey = (form: AvatarForm, pressed: boolean) => `${form}|${pressed ? "pressed" : "open"}`

  const value = (frame: Frame): string => {
    const spot = `${frame.x} ${frame.y}`
    return [
      `cursor: url("${frame.one}") ${spot}, default !important;`,
      `cursor: image-set(url("${frame.one}") 1x, url("${frame.two}") 2x) ${spot}, default !important;`,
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
      form === "talk" ? `html.dezzi-inspecting.${ANNOTATING_CLASS}` : `html.dezzi-inspecting:not(.${ANNOTATING_CLASS})`
    const at = (prefix: string) => `${prefix}, ${prefix} ${page}`
    const open = frames.get(frameKey(form, false))
    const pressed = frames.get(frameKey(form, true))
    // A frame joins the sheet when its PNG is ready. The open frame's rule
    // also covers a press until the pressed frame arrives.
    return (
      (open ? `${at(mode)} { ${value(open)} }\n` : "") +
      (pressed ? `${at(`${mode}[${POINTER_DOWN_ATTR}]`)} { ${value(pressed)} }\n` : "")
    )
  }

  const write = (): void => {
    if (!enabled || !frames.size) return
    if (!style) {
      style = document.createElement("style")
      style.id = STYLE_ID
      document.head.append(style)
    }
    const text =
      [...drawn].map(block).join("") +
      // Later and as strong, so it wins over the block above for the one
      // element being typed into.
      `html.dezzi-inspecting [contenteditable="true"]:focus, html.dezzi-inspecting [contenteditable="true"]:focus * { cursor: text !important; }\n` +
      // `cursor` is inherited: left out of the rule above, a chrome root still
      // took the avatar from <body>, and so did every panel surface that sets
      // no cursor of its own. The outermost chrome nodes take the plain cursor
      // back, with no weight and no `!important`, so a control's own cursor
      // (a button's pointer, a field's caret, a resize) still wins there.
      `:where(html.dezzi-inspecting :is(${chrome}):not(:is(${chrome}) *)) { cursor: auto; }\n`
    if (style.textContent !== text) style.textContent = text
  }

  // The form's two frames in the current accent, each as PNG at both sizes.
  // A frame the sheet already holds stays until its new drawing replaces it,
  // so a change of accent never shows the page's own cursor in between.
  const draw = (form: AvatarForm): void => {
    const mine = generation
    for (const pressed of [false, true]) {
      const one = avatarCursor(form, pressed, hex, 1)
      const two = avatarCursor(form, pressed, hex, 2)
      Promise.all([raster(one.url, SIZE), raster(two.url, SIZE * 2)]).then(
        ([small, large]) => {
          if (mine !== generation) return
          frames.set(frameKey(form, pressed), { one: small, two: large, x: one.x, y: one.y })
          write()
        },
        () => {
          // No canvas, or the page's policy refuses the image: the page keeps
          // its own cursors, as it did before the editor had one.
        },
      )
    }
  }

  const need = (form: AvatarForm): void => {
    if (drawn.has(form)) return
    if (!hex) hex = readHex()
    drawn.add(form)
    draw(form)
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
    generation += 1
    for (const form of drawn) draw(form)
  })
  watcher?.observe(html, { attributes: true, attributeFilter: ["data-de-accent", "style"] })

  const down = (event: PointerEvent): void => {
    if (!enabled || !html.classList.contains("dezzi-inspecting") || isChrome(event.target)) return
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
  const offCursor = onAvatarCursorChange((next) => {
    if (next === enabled) return
    enabled = next
    if (!enabled) {
      generation += 1
      hex = ""
      drawn.clear()
      frames.clear()
      up()
      style?.remove()
      style = null
      return
    }
    if (lastOwns) need(lastAnnotating ? "talk" : "point")
  })
  withDezziListeners(() => {
    window.addEventListener("pointerdown", down, true)
    window.addEventListener("pointerup", up, true)
    window.addEventListener("pointercancel", up, true)
    window.addEventListener("pointermove", move, { capture: true, passive: true })
    window.addEventListener("blur", up)
    document.addEventListener("visibilitychange", hidden)
  })

  return {
    sync(owns, annotating) {
      lastOwns = owns
      lastAnnotating = annotating
      html.classList.toggle(ANNOTATING_CLASS, owns && annotating)
      if (!owns || !enabled) {
        up()
        return
      }
      need(annotating ? "talk" : "point")
    },
    destroy() {
      generation += 1
      frames.clear()
      offCursor()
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
