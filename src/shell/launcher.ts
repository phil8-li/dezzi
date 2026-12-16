/**
 * The round button the editor collapses into.
 *
 * The treatment is Agentation's (agentation.com), because it is the pattern a
 * designer arriving at this editor has most likely already used: a small dark
 * disc pinned off the corner, slack before a press becomes a drag, the press
 * that turns into a drag never counting as a click, and the position
 * remembered for next time. The BEHAVIOUR is that pattern; two of the numbers
 * are not. Their disc is 44px 20px off the edge, and ours is the toolbar's
 * height 32px off it — see `css/launcher.ts` for both arguments.
 *
 * The gesture that moves it is `shell/drag.ts`, shared with the toolbar pill.
 * The two remember where they were put separately; the note on that is there
 * too.
 */

import type { AvatarHandle } from "../core/avatar"
import { ensureSheet } from "../core/css-slots"
import { LAUNCHER_INSET } from "../core/css/launcher"
import { TOOLBAR_HEIGHT } from "../core/css/toolbar"
import { el } from "../core/dom"
import { getChunkSync, loadChunk } from "../core/lazy-chunks"
import { readJsonPref, writeJsonPref } from "../core/prefs"
import { DRAG_SLACK, installDrag, type Point } from "./drag"

/**
 * The disc's saved corner, and the only position here that outlives the tab.
 *
 * Stored as an absolute top-left in viewport pixels, per editor origin, so a
 * corner chosen on a small window can land mid-screen on a larger one. A
 * known limit, not yet a decision to change.
 */
const STORAGE_KEY = "dezzi:launcher-position"

/**
 * The disc's box, which the clamp needs in numbers before the disc is laid out.
 *
 * Imported from the bar's geometry rather than restated, because that is where
 * the disc's size comes from — `css/launcher.ts` sizes it off the same
 * constant so the collapsed editor is exactly as tall as the expanded one. A
 * literal here would be the same number twice with nothing holding them
 * together, and this one is only ever read mid-drag, where being wrong shows up
 * as a disc that clamps to the wrong edge rather than as anything obvious.
 */
const SIZE = TOOLBAR_HEIGHT

interface Launcher {
  element: HTMLButtonElement
  /** Mounts the 28px sleeping avatar on demand (idempotent). */
  ensureAvatar(): void
  destroy(): void
}

/**
 * The saved corner, or null when there is none and the CSS anchor should win.
 * A hand-edited or stale entry that is not two finite numbers is no corner.
 */
function parseCorner(value: unknown): Point | null {
  if (typeof value !== "object" || value === null) return null
  const { x, y } = value as Partial<Point>
  if (typeof x !== "number" || typeof y !== "number") return null
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

function matchesFocusVisible(node: Element): boolean {
  try {
    return node.matches(":focus-visible")
  } catch {
    return false
  }
}

export function createLauncher(
  onActivate: () => void,
  options?: { lazyAvatar?: boolean }
): Launcher {
  const element = el(
    "button",
    {
      class: "de-launcher",
      type: "button",
      // Named for what pressing it does, not for what it is. "Launcher" is our
      // word for it; "Show Dezzi" is the user's.
      "aria-label": "Show Dezzi",
    },
    []
  ) as HTMLButtonElement

  /*
   * The avatar asleep, in color: the editor is hidden and has nothing to do
   * (Phil, 2026-12-05; character spec, moment 10). It wakes when someone
   * reaches for it — a fine pointer resting on it or keyboard focus — and
   * blinks shut with a squash while pressed. 28 in the toolbar-high disc
   * leaves room for its coat, which draws outside its box. Decoration: the
   * button keeps its name, and the drawing is `aria-hidden`.
   *
   * When `lazyAvatar` is set (initial shell boot while chrome is visible), the
   * `<button>` still mounts for its 60ms entrance transition while the 28px
   * SVG waits until chrome first hides (`ensureAvatar()`).
   */
  let avatar: AvatarHandle | null = null
  let avatarLoading = false
  let destroyed = false
  let hovered = false
  let focused = false
  let pressed = false
  const pose = (): void => avatar?.set(pressed ? "press" : hovered || focused ? "idle" : "sleep")
  const mountFrom = (mod: NonNullable<ReturnType<typeof getChunkSync<"avatar">>>): void => {
    if (destroyed || avatar) return
    ensureSheet("avatar", mod.avatarCss())
    avatar = mod.mountAvatar(element, { form: "point", size: 28, emotion: "sleep", className: "de-launcher-avatar" })
    pose()
  }
  const ensureAvatar = (): void => {
    if (avatar || avatarLoading || destroyed) return
    const sync = getChunkSync("avatar")
    if (sync) {
      mountFrom(sync)
      return
    }
    avatarLoading = true
    void loadChunk("avatar").then(
      (mod) => {
        avatarLoading = false
        mountFrom(mod)
      },
      () => {
        avatarLoading = false
      }
    )
  }
  if (!options?.lazyAvatar) ensureAvatar()
  element.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "touch") return
    hovered = true
    pose()
  })
  element.addEventListener("pointerleave", () => {
    hovered = false
    pressed = false
    pose()
  })
  element.addEventListener("pointerdown", () => {
    pressed = true
    pose()
  })
  element.addEventListener("pointercancel", () => {
    pressed = false
    pose()
  })
  // A secondary click, by the right button or by Control and the primary one,
  // opens the page's menu and gets no click; the menu can also take the
  // release. So the press ends here, on the one event every such click sends.
  element.addEventListener("contextmenu", () => {
    pressed = false
    pose()
  })
  element.addEventListener("pointerup", (event) => {
    pressed = false
    // The primary button released on the disc is followed by its click, which
    // poses: sleep for a press, the hover pose after a drag. Posing here as
    // well put one frame of idle between press and sleep, and the eye's parts
    // came back around a shut eye that never opened. Every other release gets
    // no click, so it poses here: one off the disc (the drag captures the
    // pointer, so it lands here too), and one of another button, which would
    // otherwise leave the avatar pressed until the pointer left.
    const box = element.getBoundingClientRect()
    const on = event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom
    if (!on || event.button !== 0) pose()
  })
  element.addEventListener("focus", () => {
    // Keyboard focus only: a click focuses the button too, and a pointer that
    // already woke it needs no second reason.
    focused = matchesFocusVisible(element)
    pose()
  })
  element.addEventListener("blur", () => {
    focused = false
    pose()
  })

  let saved = readJsonPref(STORAGE_KEY, parseCorner)

  const drag = installDrag({
    element,
    dragging: "de-launcher--dragging",
    slack: DRAG_SLACK,
    // The resting inset, so a dragged disc lands where an undragged one sits.
    inset: LAUNCHER_INSET,
    // No `sides`: the viewport, not the app area. The disc is only ever on
    // screen with the panels gone, so they are not its business — and reading
    // them parked it against an inspector that was not there. See `DragOptions`
    // in `shell/drag.ts`.
    size: () => ({ width: SIZE, height: SIZE }),
    fallback: () => saved,
    paint(box) {
      element.style.left = `${box.x}px`
      element.style.top = `${box.y}px`
      // The stylesheet anchors bottom-right; a dragged button is anchored
      // top-left, and both pairs cannot be in force at once.
      element.style.right = "auto"
      element.style.bottom = "auto"
    },
    rest() {
      element.style.removeProperty("left")
      element.style.removeProperty("top")
      element.style.removeProperty("right")
      element.style.removeProperty("bottom")
    },
    landed(box) {
      saved = box
      writeJsonPref(STORAGE_KEY, box)
      // Restore avatar pose immediately when drag ends rather than waiting for
      // a synthetic click that touch drags suppress.
      pressed = false
      pose()
    },
  })

  element.addEventListener("click", () => {
    if (drag.dragEnded()) {
      pose()
      return
    }
    // The editor comes back and the disc goes; it should be asleep when it
    // next arrives, not still awake from this press.
    hovered = false
    focused = false
    pressed = false
    pose()
    onActivate()
  })

  return {
    element,
    ensureAvatar,
    destroy() {
      destroyed = true
      drag.destroy()
      avatar?.destroy()
      avatar = null
      element.remove()
    },
  }
}
