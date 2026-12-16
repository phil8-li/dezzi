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

import { avatarCursorEnabled, currentAccent, onAccentChange, onAvatarCursorChange } from "../core/accent"
import { accentHex } from "../core/accent-colors"
import type { AvatarForm } from "../core/avatar"
import { getChunkSync, loadChunk } from "../core/lazy-chunks"
import { config } from "../core/config"
import { EDITOR_ROOT_SELECTOR, isChrome } from "../core/dom"
import { withDezziListeners } from "../core/focus"

/** On `<html>` while a pointer is down on the page: the pressed frame. */
const POINTER_DOWN_ATTR = "data-de-pointer-down"
/** On `<html>` in Notes mode while the editor owns input, beside `dezzi-inspecting`. */
const ANNOTATING_CLASS = "dezzi-annotating"

const STYLE_ID = "dezzi-cursor"
/** The accent's own tone; the color lane writes it on `<html>`. Without it, the default accent. */
const TONE = "--de-av-k400"
const CACHE_PREFIX = "dezzi:cursor-png:v1:"

interface CursorHandle {
  /** The shell's mode changed: draw the form it needs, if not drawn yet. */
  sync(owns: boolean, annotating: boolean): void
  destroy(): void
}

export interface CursorOptions {
  /** Defer initial cursor generation/rasterization past critical boot (`requestIdleCallback`/`setTimeout`). */
  defer?: boolean
  /**
   * Mount a single O(1) `.de-cursor-shield` node inside this overlay element so
   * pressed-cursor feedback recalcs 1 node instead of every host DOM element.
   */
  shieldParent?: HTMLElement
}

/** Draws an image `px` wide and high and answers with it as a PNG data URL. */
type CursorRaster = (image: string, px: number) => Promise<string>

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

/**
 * Rasterizes the 64x64 SVG once into a single Image decode and produces both
 * the 32x32 (1x) and 64x64 (2x) PNGs, halving SVG decodes per cursor frame.
 */
const canvasRasterPair = (source64: string): Promise<[string, string]> =>
  new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      try {
        const c64 = document.createElement("canvas")
        c64.width = c64.height = SIZE * 2
        const ctx64 = c64.getContext("2d")
        if (!ctx64) throw new Error("no 2d canvas")
        ctx64.drawImage(image, 0, 0, SIZE * 2, SIZE * 2)
        if (ctx64.getImageData(SIZE * 2 - 1, 0, 1, 1).data[3] > 127) {
          throw new Error("the canvas did not return the drawing")
        }
        const two = c64.toDataURL("image/png")
        const c32 = document.createElement("canvas")
        c32.width = c32.height = SIZE
        const ctx32 = c32.getContext("2d")
        if (!ctx32) throw new Error("no 2d canvas")
        ctx32.drawImage(c64, 0, 0, SIZE, SIZE)
        const one = c32.toDataURL("image/png")
        resolve([one, two])
      } catch (error) {
        reject(error)
      }
    }
    image.onerror = () => reject(new Error("the cursor image did not load"))
    image.src = source64
  })

/** One frame, ready for the sheet: the PNG at one and at two device pixels per pixel, and the hot spot. */
interface Frame {
  one: string
  two: string
  x: number
  y: number
}

function readCachedFrame(form: AvatarForm, pressed: boolean, hex: string): Frame | null {
  try {
    const raw = window.sessionStorage?.getItem(`${CACHE_PREFIX}${form}:${pressed ? 1 : 0}:${hex}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Frame>
    if (
      typeof parsed.one === "string" &&
      parsed.one.startsWith("data:image/png") &&
      typeof parsed.two === "string" &&
      parsed.two.startsWith("data:image/png") &&
      typeof parsed.x === "number" &&
      typeof parsed.y === "number"
    ) {
      return { one: parsed.one, two: parsed.two, x: parsed.x, y: parsed.y }
    }
  } catch {
    // Blocked or full sessionStorage never prevents live rasterization.
  }
  return null
}

function writeCachedFrame(form: AvatarForm, pressed: boolean, hex: string, frame: Frame): void {
  try {
    window.sessionStorage?.setItem(`${CACHE_PREFIX}${form}:${pressed ? 1 : 0}:${hex}`, JSON.stringify(frame))
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

export function installCursor(raster?: CursorRaster, options?: CursorOptions): CursorHandle {
  const customRaster = raster !== undefined
  const activeRaster: CursorRaster = raster ?? canvasRaster
  const deferDraw = Boolean(options?.defer) && !customRaster
  const shieldParent = options?.shieldParent ?? null
  let shield: HTMLDivElement | null = null
  if (shieldParent) {
    shield = document.createElement("div")
    shield.className = "de-cursor-shield"
    shield.setAttribute("aria-hidden", "true")
    shield.style.cssText =
      "position:fixed;inset:0;display:none;pointer-events:auto;z-index:2147483647;background:transparent;"
    shieldParent.append(shield)
  }

  const html = document.documentElement
  const formStatus = new Map<AvatarForm, "loading" | "ready">()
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
  let idleHandle: number | ReturnType<typeof setTimeout> | null = null
  let idleIsRic = false
  let cancelFirstMove: (() => void) | null = null
  let pressToken = 0
  let shieldRaf: number | ReturnType<typeof setTimeout> | null = null
  let shieldRafIsRaf = false

  const cancelShieldReveal = (): void => {
    if (shieldRaf === null) return
    if (shieldRafIsRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(shieldRaf as number)
    } else {
      clearTimeout(shieldRaf as ReturnType<typeof setTimeout>)
    }
    shieldRaf = null
    shieldRafIsRaf = false
  }

  const cancelIdle = () => {
    if (cancelFirstMove) {
      cancelFirstMove()
      cancelFirstMove = null
    }
    if (idleHandle === null) return
    if (idleIsRic && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(idleHandle as number)
    } else {
      clearTimeout(idleHandle as ReturnType<typeof setTimeout>)
    }
    idleHandle = null
    idleIsRic = false
  }

  const chrome = [EDITOR_ROOT_SELECTOR, config.chrome.trustedSelector].filter(Boolean).join(",")
  // `:where`, so the page part adds no weight: the chrome list holds an id,
  // and with its weight the rule would beat the text cursor below.
  const page = `:where(:not(:is(${chrome}), :is(${chrome}) *))`

  const readHex = (): string => {
    const inline = html.style.getPropertyValue(TONE).trim()
    if (/^#[0-9a-f]{6}$/i.test(inline)) return inline.toLowerCase()
    return accentHex(currentAccent()).toLowerCase()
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
    // When `shield` is mounted, pressed cursor styles target ONLY the single
    // `.de-cursor-shield` node (O(1) recalc on every click instead of O(N_host)).
    const pressedRule = pressed
      ? shield
        ? `${mode}[${POINTER_DOWN_ATTR}] .de-cursor-shield { ${value(pressed)} }\n`
        : `${at(`${mode}[${POINTER_DOWN_ATTR}]`)} { ${value(pressed)} }\n`
      : ""
    return (open ? `${at(mode)} { ${value(open)} }\n` : "") + pressedRule
  }

  const write = (): void => {
    if (!enabled || !frames.size) return
    if (!style || !style.isConnected) {
      const existing = document.getElementById(STYLE_ID)
      style = existing?.tagName === "STYLE" ? (existing as HTMLStyleElement) : document.createElement("style")
      style.id = STYLE_ID
      if (!style.isConnected) document.head.append(style)
    }
    const text =
      [...formStatus.keys()].map(block).join("") +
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
    formStatus.set(form, "loading")
    const getAvatarMod = () => {
      const sync = getChunkSync("avatar")
      return sync ? Promise.resolve(sync) : loadChunk("avatar")
    }
    if (!customRaster) {
      // Fast path: reuse cached PNGs from sessionStorage (zero avatar chunk fetch
      // or SVG decode!), otherwise load the lazy avatar chunk and decode each
      // 64x64 SVG once for both 1x and 2x canvases, batching into ONE `<style>` write.
      const loadFrame = (pressed: boolean): Promise<Frame> => {
        const cached = readCachedFrame(form, pressed, hex)
        if (cached) return Promise.resolve(cached)
        return getAvatarMod().then((mod) => {
          const two = mod.avatarCursor(form, pressed, hex, 2)
          return canvasRasterPair(two.url).then(([small, large]) => {
            const frame: Frame = { one: small, two: large, x: two.x, y: two.y }
            writeCachedFrame(form, pressed, hex, frame)
            return frame
          })
        })
      }
      Promise.allSettled([loadFrame(false), loadFrame(true)]).then(([openRes, pressedRes]) => {
        if (mine !== generation) return
        let wrote = false
        if (openRes.status === "fulfilled") {
          frames.set(frameKey(form, false), openRes.value)
          wrote = true
        }
        if (pressedRes.status === "fulfilled") {
          frames.set(frameKey(form, true), pressedRes.value)
          wrote = true
        }
        if (openRes.status === "fulfilled" && pressedRes.status === "fulfilled") {
          formStatus.set(form, "ready")
        } else if (!wrote && !frames.has(frameKey(form, false)) && !frames.has(frameKey(form, true))) {
          formStatus.delete(form)
        }
        if (wrote) write()
      })
      return
    }
    const runCustom = (mod: NonNullable<ReturnType<typeof getChunkSync<"avatar">>>) => {
      if (mine !== generation) return
      let doneCount = 0
      let failedCount = 0
      for (const pressed of [false, true]) {
        const one = mod.avatarCursor(form, pressed, hex, 1)
        const two = mod.avatarCursor(form, pressed, hex, 2)
        Promise.all([activeRaster(one.url, SIZE), activeRaster(two.url, SIZE * 2)]).then(
          ([small, large]) => {
            if (mine !== generation) return
            frames.set(frameKey(form, pressed), { one: small, two: large, x: one.x, y: one.y })
            doneCount += 1
            if (doneCount === 2) formStatus.set(form, "ready")
            write()
          },
          () => {
            if (mine !== generation) return
            failedCount += 1
            // Clear status on failure so a subsequent sync can retry if canvas recovers.
            if (failedCount === 2 && !frames.has(frameKey(form, false)) && !frames.has(frameKey(form, true))) {
              formStatus.delete(form)
            }
          }
        )
      }
    }
    const syncAvatar = getChunkSync("avatar")
    if (syncAvatar) runCustom(syncAvatar)
    else void loadChunk("avatar").then(runCustom)
  }

  let hasDeferredOnce = false
  const need = (form: AvatarForm): void => {
    if (formStatus.has(form)) return
    if (!hex) hex = readHex()
    // Defer ONLY the initial boot draw past `attach()` so cursor PNG generation
    // never blocks first ready; mode switches draw promptly.
    if (deferDraw && !hasDeferredOnce) {
      hasDeferredOnce = true
      const mine = generation
      const run = () => {
        cancelIdle()
        if (mine !== generation || !enabled || formStatus.has(form)) return
        draw(form)
      }
      // If sessionStorage already holds both PNG frames, apply right after boot
      // (0ms avatar CPU, 0 network). On a cold tab with no cached PNGs yet,
      // wait for first pointer input (or a 600ms idle fallback) so cold boot
      // spends 0ms in avatar rasterization before any pointer is on the page.
      const warmHit = !customRaster && Boolean(readCachedFrame(form, false, hex) && readCachedFrame(form, true, hex))
      if (warmHit) {
        idleIsRic = false
        idleHandle = setTimeout(run, 0)
        return
      }
      const onFirstPointer = () => run()
      withDezziListeners(() => {
        window.addEventListener("pointermove", onFirstPointer, { capture: true, passive: true, once: true })
        window.addEventListener("pointerdown", onFirstPointer, { capture: true, passive: true, once: true })
      })
      cancelFirstMove = () => {
        window.removeEventListener("pointermove", onFirstPointer, true)
        window.removeEventListener("pointerdown", onFirstPointer, true)
      }
      idleIsRic = false
      idleHandle = setTimeout(run, 600)
      return
    }
    draw(form)
  }

  const offAccent = onAccentChange((accent) => {
    const nextHex = accentHex(accent).toLowerCase()
    if (nextHex === hex) return
    hex = nextHex
    cancelIdle()
    if (!formStatus.size) return
    generation += 1
    for (const form of [...formStatus.keys()]) draw(form)
  })

  const showShield = (): void => {
    if (!shield) return
    if (shield.style.display !== "block") shield.style.display = "block"
  }
  const hideShield = (): void => {
    if (shield && shield.style.display !== "none") shield.style.display = "none"
  }

  const down = (event: PointerEvent): void => {
    if (event.button !== 0 || event.pointerType === "touch") return
    if (!enabled || !html.classList.contains("dezzi-inspecting") || isChrome(event.target)) return
    if (!html.hasAttribute(POINTER_DOWN_ATTR)) html.setAttribute(POINTER_DOWN_ATTR, "")
    if (shield) {
      // Reveal the O(1) pressed-cursor shield on the next animation frame rather
      // than a microtask: `pointerdown` microtasks run BEFORE `mousedown` is
      // hit-tested, which would intercept `mousedown`/Playwright clicks and
      // `dblclick`. Scheduling via rAF lets `mousedown` (and fast clicks) land
      // on the real host element while frame 1 of any hold/drag still paints
      // the closed-eyes PNG cursor with zero host-DOM style invalidation.
      cancelShieldReveal()
      const mine = ++pressToken
      const reveal = () => {
        shieldRaf = null
        shieldRafIsRaf = false
        if (mine === pressToken && html.hasAttribute(POINTER_DOWN_ATTR)) showShield()
      }
      if (typeof window.requestAnimationFrame === "function") {
        shieldRafIsRaf = true
        shieldRaf = window.requestAnimationFrame(reveal)
      } else {
        shieldRafIsRaf = false
        shieldRaf = setTimeout(reveal, 16)
      }
    }
  }
  const up = (): void => {
    pressToken += 1
    cancelShieldReveal()
    hideShield()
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
      cancelIdle()
      generation += 1
      hex = ""
      formStatus.clear()
      frames.clear()
      up()
      style?.remove()
      style = null
      return
    }
    if (lastOwns) need(lastAnnotating ? "talk" : "point")
  })
  const winListeners: Array<[string, EventListener, boolean | AddEventListenerOptions]> = [
    ["pointerdown", down as EventListener, true],
    ["pointerup", up, true],
    ["pointercancel", up, true],
    ["contextmenu", up, true],
    ["pointermove", move as EventListener, { capture: true, passive: true }],
    ["blur", up, false],
  ]
  withDezziListeners(() => {
    for (const [type, fn, opt] of winListeners) window.addEventListener(type, fn, opt)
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
      cancelIdle()
      generation += 1
      formStatus.clear()
      frames.clear()
      offCursor()
      offAccent()
      for (const [type, fn, opt] of winListeners) window.removeEventListener(type, fn, typeof opt === "boolean" ? opt : true)
      document.removeEventListener("visibilitychange", hidden)
      up()
      shield?.remove()
      shield = null
      html.classList.remove(ANNOTATING_CLASS)
      style?.remove()
      style = null
    },
  }
}
