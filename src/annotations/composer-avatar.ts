/**
 * The avatar on the note composer: writing a note is talking to it.
 *
 * A `talk` avatar sits on the card's left corner away from what the note is
 * about, half outside it, while the card is open: the top-left corner when the
 * card hangs above its target, the bottom-left when it hangs below, so it never
 * covers the words or the pin the note is about. It stays inside the canvas:
 * where a left corner would hang over the Layers panel or a ruler, it takes
 * the right one. It listens: it opens `idle`,
 * and when the field takes focus its pupils turn toward the field, once. It
 * does not react to typing. On Save it stays where it was after the card has
 * gone and plays `happy` once, on the overlay layer, then fades out. On Cancel
 * or Escape it goes with the card.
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

/** What the note is about, in viewport px: the side the avatar keeps away from. */
export interface ComposerAnchor {
  top: number
  height: number
}

/**
 * Where the canvas starts and ends, in viewport px: the docked panels and the
 * rulers. The card is clamped between them, and the avatar never hangs past
 * them: there it would lie on a panel's rows or a ruler, and once saved its
 * after-image, which draws under the chrome, would be cut by them.
 */
export interface ComposerEdges {
  left: number
  right: number
  top: number
}

export interface ComposerAvatar {
  /** Re-seat on the corner away from `anchor` that has room, after the card moved or grew. */
  seat(anchor?: ComposerAnchor): void
  /**
   * The card is closing. `exit` plays the card's own exit (`playExit`); a
   * cancel rides on the copy it leaves, a save plays the after-image on `layer`.
   */
  close(saved: boolean, exit: () => void, layer: Element): void
}

export function mountComposerAvatar(card: HTMLElement, field: HTMLElement, edges: () => ComposerEdges): ComposerAvatar {
  const face: AvatarHandle = mountAvatar(card, {
    form: "talk",
    size: COMPOSER_AVATAR_SIZE,
    emotion: "idle",
    className: "de-ann-composer-avatar",
  })
  const node = face.node

  // Once: the card opens with the caret in the field, and a glance at it says
  // "I'm listening". Refocusing after a click elsewhere is not a new cause.
  // The glance is aimed from the seat, so it waits for one (the field takes
  // focus a line before the card is placed), and is aimed again only when
  // the seat moves to another corner, never because a key was typed.
  let heard = false
  let corner = ""
  const glance = (): void => {
    const box = field.getBoundingClientRect()
    face.look(box.left + Math.min(24, box.width / 2), box.top + box.height / 2)
  }
  field.addEventListener(
    "focus",
    () => {
      heard = true
      if (corner) glance()
    },
    { once: true }
  )

  /*
   * The left corner away from the anchor, half outside: below the card when
   * the card hangs under its target, above it when the card hangs over it.
   * The side is chosen when the card is placed, and kept while the note is
   * typed (the card grows and settles, and is re-seated without an anchor).
   * Against an edge of the canvas (`edges`, the ones the card is clamped to,
   * so a card held off the left panel or a ruler has no room on its left),
   * the side that has room, never the one toward the target, and else inside
   * the card's edge. The bottom seat is held by `bottom`, so it stays on the
   * corner as the field grows.
   */
  let away: "up" | "down" | null = null
  const seat = (anchor?: ComposerAnchor): void => {
    const box = card.getBoundingClientRect()
    const room = edges()
    if (anchor) away = anchor.top + anchor.height <= box.top ? "down" : anchor.top >= box.bottom ? "up" : null
    const up = box.top - HALF >= room.top
    const down = away === "down" || (away === null && !up && box.bottom + HALF <= window.innerHeight)
    // At the foot the actions row starts with the "⌘↵ to send now" hint and
    // ends with Save note, whose corner is 8px from the card's: a step further
    // out there, so the coat clears the hint's first glyph (3px over it at
    // -18), and a longer one on the right, clear of the button (touching it at
    // -22), and inside the card's edge, clear of the hint above it.
    const out = down ? HALF + tokens.space["2xs"] : HALF
    const outRight = down ? HALF + tokens.space.sm : HALF
    const onLeft = box.left - out >= room.left
    const onRight = !onLeft && box.right + outRight <= room.right
    const reach = onLeft ? out : outRight
    node.style.left = onRight ? "auto" : `${onLeft ? -reach : 0}px`
    node.style.right = onRight ? `${-reach}px` : "auto"
    if (down) {
      // The window's foot can leave less than that below the card.
      node.style.top = "auto"
      node.style.bottom = `${-Math.max(0, Math.min(reach, window.innerHeight - box.bottom))}px`
    } else {
      node.style.top = `${up ? -HALF : 0}px`
      node.style.bottom = "auto"
    }
    const next = `${onRight ? "right" : "left"} ${down ? "bottom" : "top"}`
    if (next === corner) return
    corner = next
    if (heard) glance()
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
      Object.assign(node.style, { left: `${box.left}px`, top: `${box.top}px`, right: "auto", bottom: "auto" })
      layer.append(node)
      let hop: ReturnType<typeof setTimeout> | undefined
      let fade: ReturnType<typeof setTimeout> | undefined
      let done: ReturnType<typeof setTimeout> | undefined
      const stop = (): void => {
        clearTimeout(hop)
        clearTimeout(fade)
        clearTimeout(done)
        window.removeEventListener("scroll", stop, true)
        window.removeEventListener("resize", stop)
        playing.delete(stop)
        face.destroy()
      }
      playing.add(stop)
      // It answers this save where the card was; once the page moves under
      // it, it would hop over content it has nothing to do with.
      window.addEventListener("scroll", stop, { capture: true, passive: true })
      window.addEventListener("resize", stop)
      // After the card's exit, so the hop reads as an answer to the save; it
      // leaves in the exit timing, by the end of the one-shot, not in a blink.
      const held = AVATAR_ONE_SHOT.happy ?? 900
      hop = setTimeout(() => {
        face.set("happy")
        fade = setTimeout(() => {
          node.style.transition = `opacity ${tokens.duration.exit} ${tokens.easeExit}`
          node.style.opacity = "0"
        }, held - EXIT_MS)
        done = setTimeout(stop, held)
      }, EXIT_MS)
    },
  }
}
