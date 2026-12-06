/**
 * The avatar on the note composer: writing a note is talking to it.
 *
 * A `talk` avatar sits on the card's top-left corner, half outside it, while
 * the card is open. It listens: it opens `idle`, and when the field takes
 * focus its pupils turn toward the field, once. It does not react to typing.
 * On Save it stays where it was after the card has gone and plays `happy`
 * once, on the overlay layer, then leaves. On Cancel or Escape it goes with
 * the card.
 *
 * It is decoration on a dialog, so it stays out of everything the dialog is:
 * `aria-hidden`, no pointer events, absolutely placed so the card keeps its
 * size and place, and not focusable, so the focus order is the card's.
 *
 * The note itself never waits for it: the composer commits and closes at its
 * own speed, and the after-image follows. Reduced motion has no after-image.
 */

import { AVATAR_ONE_SHOT, mountAvatar, type AvatarHandle } from "../core/avatar"
import { prefersReducedMotion } from "../core/motion"
import { tokens } from "../core/tokens"

/** The avatar's size on the card, in CSS px. */
export const COMPOSER_AVATAR_SIZE = 36
const HALF = COMPOSER_AVATAR_SIZE / 2
const EXIT_MS = Number.parseFloat(tokens.duration.exit)

/** After-images still playing, each with the call that removes it at once. */
const playing = new Set<() => void>()

/**
 * Removes every after-image now, timers and all: the page navigated, Notes
 * mode went off mid-save, or the lane is torn down.
 */
export function clearComposerAfterImages(): void {
  for (const stop of [...playing]) stop()
}

export interface ComposerAvatar {
  /** Re-seat on the corner that has room, after the card moved or grew. */
  seat(): void
  /**
   * The card is closing. `exit` plays the card's own exit (`playExit`); a
   * cancel rides on the copy it leaves, a save plays the after-image on `layer`.
   */
  close(saved: boolean, exit: () => void, layer: Element): void
}

export function mountComposerAvatar(card: HTMLElement, field: HTMLElement): ComposerAvatar {
  const face: AvatarHandle = mountAvatar(card, {
    form: "talk",
    size: COMPOSER_AVATAR_SIZE,
    emotion: "idle",
    className: "de-ann-composer-avatar",
  })
  const node = face.node

  // Once: the card opens with the caret in the field, and a glance at it says
  // "I'm listening". Refocusing after a click elsewhere is not a new cause.
  field.addEventListener(
    "focus",
    () => {
      const box = field.getBoundingClientRect()
      face.look(box.left + Math.min(24, box.width / 2), box.top + box.height / 2)
    },
    { once: true }
  )

  /*
   * The top-left corner, half outside, unless the card was clamped against an
   * edge of the window: then the corner on the other side of that axis, and if
   * neither side has room, inside the card's edge.
   */
  const seat = (): void => {
    const box = card.getBoundingClientRect()
    const x = box.left - HALF >= 0 ? -HALF : box.right + HALF <= window.innerWidth ? box.width - HALF : 0
    const y = box.top - HALF >= 0 ? -HALF : box.bottom + HALF <= window.innerHeight ? box.height - HALF : 0
    node.style.left = `${x}px`
    node.style.top = `${y}px`
  }

  return {
    seat,
    close(saved, exit, layer) {
      const box = node.getBoundingClientRect()
      // Out of the card before its copy is made: the copy drops every id, and
      // the eyes' clip paths are found by id.
      node.remove()
      exit()
      if (!saved) {
        // On the copy the exit fades, at the same offsets, so it leaves with
        // the card and is removed with it. No copy (no animation, or reduced
        // data): gone with the card.
        const ghost = card.nextElementSibling
        if (ghost instanceof HTMLElement && ghost.hasAttribute("data-de-leaving")) ghost.append(node)
        else face.destroy()
        return
      }
      if (prefersReducedMotion() || !box.width) {
        face.destroy()
        return
      }
      // Where it was, on the overlay layer (fixed at the window's origin).
      node.style.left = `${box.left}px`
      node.style.top = `${box.top}px`
      layer.append(node)
      let hop: ReturnType<typeof setTimeout> | undefined
      let done: ReturnType<typeof setTimeout> | undefined
      const stop = (): void => {
        clearTimeout(hop)
        clearTimeout(done)
        playing.delete(stop)
        face.destroy()
      }
      playing.add(stop)
      // After the card's exit, so the hop reads as an answer to the save.
      hop = setTimeout(() => {
        face.set("happy")
        done = setTimeout(stop, AVATAR_ONE_SHOT.happy ?? 900)
      }, EXIT_MS)
    },
  }
}
