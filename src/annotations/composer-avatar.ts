/**
 * The avatar on the note composer: writing a note is talking to it.
 *
 * A `talk` avatar sits on the card's left corner away from what the note is
 * about, half outside it, while the card is open: the top-left corner when the
 * card hangs above its target, the bottom-left when it hangs below, so it never
 * covers the words or the pin the note is about. It stays inside the canvas
 * and off the chrome floating over it: where a left corner would hang over the
 * Layers panel or a ruler, or lie on the toolbar, it takes the right one, then
 * the middle of a side, then the corner inside the card's edge, and else it
 * does not show for that card. It listens: it opens `idle`,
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

/** A box in viewport px. */
export interface ComposerBox {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * Where the canvas starts and ends, in viewport px: the docked panels and the
 * rulers. The card is clamped between them, and the avatar never hangs past
 * them: there it would lie on a panel's rows or a ruler, and once saved its
 * after-image, which draws under the chrome, would be cut by them.
 *
 * `bottom` is the lowest the card's foot goes as it grows (`settle` holds it
 * there and moves the card up instead). `avoid` is the floating chrome over the
 * canvas (the toolbar, an agent's options bar): the same harm as a panel, on
 * the same rung over the overlay layer, but an island rather than an edge.
 */
export interface ComposerEdges {
  left: number
  right: number
  top: number
  bottom: number
  avoid: ComposerBox[]
}

export interface ComposerAvatar {
  /**
   * Choose the seat again: the card was placed or moved (`anchor` is its
   * target, kept from the last call when absent), or the window or a panel
   * changed under it.
   */
  seat(anchor?: ComposerAnchor): void
  /** The card grew or shrank with the note: the seat it has follows its edge, and no other is chosen. */
  follow(): void
  /**
   * The card is closing. `exit` plays the card's own exit (`playExit`); a
   * cancel rides on the copy it leaves, a save plays the after-image on `layer`.
   */
  close(saved: boolean, exit: () => void, layer: Element): void
}

/*
 * The seats, in the order they are tried. The away corner (top or bottom, by
 * where the card hangs from its target) on the left, then on the right, half
 * outside; then the middle of the left side, then of the right; then the away
 * corner inside the card's left edge. Never the edge toward the target.
 */
const SEATS = ["left", "right", "left-side", "right-side", "inside"] as const
type Seat = (typeof SEATS)[number]

/*
 * On a side the field runs the card's height 8px in from its edge (the card's
 * inset), so a side seat sits that far in and no further: its coat stops at
 * the field's edge, clear of the words, the hint and Save note.
 */
const SIDE_OUT = COMPOSER_AVATAR_SIZE - tokens.space.sm
/** Air between the coat and floating chrome, so it never reads as resting on the bar. */
const CLEAR = tokens.space["2xs"]

const meets = (a: ComposerBox, b: ComposerBox): boolean =>
  a.left < b.right + CLEAR && a.right > b.left - CLEAR && a.top < b.bottom + CLEAR && a.bottom > b.top - CLEAR

const union = (a: ComposerBox, b: ComposerBox): ComposerBox => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
})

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
      if (corner && corner !== "none") glance()
    },
    { once: true }
  )

  /*
   * The left corner away from the anchor, half outside: below the card when
   * the card hangs under its target, above it when the card hangs over it.
   * Against an edge of the canvas (`edges`, the ones the card is clamped to,
   * so a card held off the left panel or a ruler has no room on its left), or
   * where the seat would lie on floating chrome (`edges().avoid`), the next of
   * `SEATS` that has room and clears it, never the edge toward the target;
   * with none, no avatar for this card. The seat is chosen when the card is
   * placed (or the window or a panel moves under it) and kept while the note
   * is typed: `follow` only holds it to its edge. The bottom seat is held by
   * `bottom`, so it stays on the corner as the field grows.
   */
  let away: "up" | "down" | null = null
  /** The seat chosen when the card was placed, or none: no seat had room. */
  let chosen: Seat | null = null
  /** A side seat's offset from the card's top, measured once, so growth does not walk it down the side. */
  let middle = 0

  /**
   * Where `seat` puts the avatar on a card at `box`: its inline offsets, its
   * box in viewport px, and whether it is inside the canvas's edges.
   */
  const spot = (seat: Seat, box: ComposerBox, room: ComposerEdges) => {
    const side = seat === "left-side" || seat === "right-side"
    const up = box.top - HALF >= room.top
    const down = !side && (away === "down" || (away === null && !up && box.bottom + HALF <= window.innerHeight))
    // At the foot the actions row starts with the "⌘↵ to send now" hint and
    // ends with Save note, whose corner is 8px from the card's: a step further
    // out there, so the coat clears the hint's first glyph (3px over it at
    // -18), and a longer one on the right, clear of the button (touching it at
    // -22), and inside the card's edge, clear of the hint above it.
    const out = down ? HALF + tokens.space["2xs"] : HALF
    const outRight = down ? HALF + tokens.space.sm : HALF
    const reach = side ? SIDE_OUT : seat === "left" ? out : outRight
    const onRight = seat === "right" || seat === "right-side"
    const x = onRight ? box.right + reach - COMPOSER_AVATAR_SIZE : seat === "inside" ? box.left : box.left - reach
    // The window's foot can leave less than that below the card.
    const below = down ? Math.max(0, Math.min(reach, window.innerHeight - box.bottom)) : 0
    const lift = side ? -middle : up ? HALF : 0
    const y = down ? box.bottom + below - COMPOSER_AVATAR_SIZE : box.top - lift
    const fits = onRight ? box.right + reach <= room.right : seat === "inside" || box.left - reach >= room.left
    return {
      fits: fits && (!side || y >= room.top),
      box: { left: x, top: y, right: x + COMPOSER_AVATAR_SIZE, bottom: y + COMPOSER_AVATAR_SIZE },
      style: {
        left: onRight ? "auto" : `${seat === "inside" ? 0 : -reach}px`,
        right: onRight ? `${-reach}px` : "auto",
        top: down ? "auto" : `${-lift}px`,
        bottom: down ? `${-below}px` : "auto",
      },
      corner: `${onRight ? "right" : "left"} ${side ? "middle" : down ? "bottom" : "top"}`,
    }
  }

  /*
   * The card at its tallest: the field grows with the note up to its
   * stylesheet ceiling, down only, until the foot meets `room.bottom` and
   * `settle` moves the card up instead. A seat is chosen against the whole
   * sweep from now to then, so no amount of typing carries it onto the chrome
   * it was chosen to avoid.
   */
  const tallest = (box: ComposerBox, room: ComposerEdges): ComposerBox => {
    const ceiling = Number.parseFloat(getComputedStyle(field).maxHeight)
    const grow = Number.isFinite(ceiling) ? Math.max(0, ceiling - field.getBoundingClientRect().height) : 0
    const height = box.bottom - box.top + grow
    const top = Math.min(box.top, room.bottom - height)
    return { left: box.left, right: box.right, top, bottom: top + height }
  }

  const apply = (box: ComposerBox, room: ComposerEdges): void => {
    if (!chosen) {
      node.style.display = "none"
      return
    }
    node.style.display = ""
    Object.assign(node.style, spot(chosen, box, room).style)
  }

  const seat = (anchor?: ComposerAnchor): void => {
    const box = card.getBoundingClientRect()
    const room = edges()
    if (anchor) away = anchor.top + anchor.height <= box.top ? "down" : anchor.top >= box.bottom ? "up" : null
    middle = Math.round((box.bottom - box.top) / 2) - HALF
    const grown = tallest(box, room)
    chosen = null
    for (const seat of SEATS) {
      const now = spot(seat, box, room)
      if (!now.fits) continue
      const sweep = union(now.box, spot(seat, grown, room).box)
      if (room.avoid.some((chrome) => meets(sweep, chrome))) continue
      chosen = seat
      break
    }
    apply(box, room)
    const next = chosen ? spot(chosen, box, room).corner : "none"
    if (next === corner) return
    corner = next
    if (heard && chosen) glance()
  }

  return {
    seat,
    follow() {
      apply(card.getBoundingClientRect(), edges())
    },
    close(saved, exit, layer) {
      const box = node.getBoundingClientRect()
      // No seat had room, or the chrome moved over the one it had since: the
      // save is answered by the pin, as under reduced motion.
      const hidden = !chosen || edges().avoid.some((chrome) => meets(box, chrome))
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
      if (prefersReducedMotion() || !box.width || hidden) {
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
