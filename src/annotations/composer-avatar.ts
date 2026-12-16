/**
 * The avatar on the note composer: writing a note is talking to it.
 *
 * A `talk` avatar sits on the card's left corner away from what the note is
 * about, half outside it, while the card is open: the top-left corner when the
 * card hangs above its target, the bottom-left when it hangs below, so it never
 * covers the words or the pin the note is about. It stays inside the canvas
 * and off the chrome floating over it: where a left corner would hang over the
 * Layers panel or a ruler, or lie on the toolbar, it takes the right one, then
 * a side, then the corner inside the card's edge, and else it does not show
 * for that card. No seat meets a pin on the target, or the target itself
 * while the card hangs clear of it, also once the card has grown to its
 * tallest; where a note cut back brings the seat onto one, it hides. It
 * listens: it opens `idle`, and when the field takes focus its pupils turn
 * toward the field, once. It does not react to typing (hiding off a pin is
 * getting out of the way, not a reaction). On Save it stays where it was
 * after the card has gone and plays `happy` once, on the overlay layer, then
 * fades out. On Cancel
 * or Escape it goes with the card.
 *
 * It is decoration on a dialog, so it stays out of everything the dialog is:
 * `aria-hidden`, no pointer events, absolutely placed so the card keeps its
 * size and place, and not focusable, so the focus order is the card's.
 *
 * The note itself never waits for it: the composer commits and closes at its
 * own speed, and the after-image follows. Reduced motion has no after-image.
 */

import type { AvatarHandle } from "../core/avatar"
import { ensureSheet } from "../core/css-slots"
import { after } from "../core/dom"
import { getChunkSync, loadChunk } from "../core/lazy-chunks"
import { prefersReducedMotion } from "../core/motion"
import { tokens } from "../core/tokens"

/** The avatar's size on the card, in CSS px. */
const COMPOSER_AVATAR_SIZE = 36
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

/** What the note is about, in viewport px: the side the avatar keeps away from, and a box it never meets. */
interface ComposerAnchor {
  left: number
  top: number
  width: number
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
 * `pins` are the discs on the note's target, where the pin layout puts them:
 * the ones already there and, for a new note, the one its Save adds. The
 * target itself is the anchor `seat` was given.
 */
export interface ComposerEdges {
  left: number
  right: number
  top: number
  bottom: number
  avoid: ComposerBox[]
  pins: ComposerBox[]
}

export interface ComposerAvatar {
  /**
   * Choose the seat again: the card was placed or moved (`anchor` is its
   * target, kept from the last call when absent), or the window or a panel
   * changed under it.
   */
  seat(anchor?: ComposerAnchor): void
  /** The card grew or shrank with the note: the seat it has follows its edge, and no other is chosen. */
  follow(cardBox?: ComposerBox): void
  /**
   * The card is closing. `exit` plays the card's own exit (`playExit`); a
   * cancel rides on the copy it leaves, a save plays the after-image on `layer`.
   */
  close(saved: boolean, exit: () => void, layer: Element): void
}

/*
 * The seats, in the order they are tried. The away corner (top or bottom, by
 * where the card hangs from its target) on the left, then on the right, half
 * outside; then the middle of the left side, then of the right, held from the
 * card's top; then the upper end of the left side, then of the right, held
 * from the card's foot; then the away corner inside the card's left edge.
 * Never the edge toward the target.
 *
 * Both kinds of side seat exist because the card moves two ways as it grows:
 * down until its foot meets the window's, then up (`settle`). A seat held
 * from the top rides up with it, onto the target and its pin when the card
 * hangs under them; one held from the foot goes down with the foot and then
 * stays, so it is the one left when the card sits in the toolbar's band. It
 * starts level with the field's top, as high as the side goes, since it can
 * only drop from there.
 */
const SEATS = ["left", "right", "left-side", "right-side", "left-foot", "right-foot", "inside"] as const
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
  let face: AvatarHandle | null = null
  let node: SVGSVGElement | null = null
  let pendingSeatAnchor: ComposerAnchor | undefined
  let hasSeated = false
  let pendingClose = false

  const attachFace = (mod: NonNullable<ReturnType<typeof getChunkSync<"avatar">>>): void => {
    if (face || pendingClose) return
    ensureSheet("avatar", mod.avatarCss())
    face = mod.mountAvatar(card, {
      form: "talk",
      size: COMPOSER_AVATAR_SIZE,
      emotion: "idle",
      className: "de-ann-composer-avatar",
    })
    node = face.node
  }

  const syncAvatar = getChunkSync("avatar")
  if (syncAvatar) attachFace(syncAvatar)

  // Once: the card opens with the caret in the field, and a glance at it says
  // "I'm listening". Refocusing after a click elsewhere is not a new cause.
  // The glance is aimed from the seat, so it waits for one (the field takes
  // focus a line before the card is placed), and is aimed again only when
  // the seat moves to another corner, never because a key was typed.
  let heard = false
  let corner = ""
  const glance = (): void => {
    if (!face) return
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
   * where the seat would lie on floating chrome (`edges().avoid`), the target
   * or a pin on it (`edges().pins`), the next of `SEATS` that has room and
   * clears them all, never the edge toward the target;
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
  /** A foot-held side seat's offset from the card's foot, measured once: level with the field's top. */
  let upper = 0
  /** The note's target, which no seat meets while the card hangs clear of it (`away`). */
  let target: ComposerBox | null = null
  /** Last measured canvas edges/pins from `seat()`, reused while typing so `follow()` avoids DOM queries. */
  let lastRoom: ComposerEdges | null = null

  /**
   * Where `seat` puts the avatar on a card at `box`: its inline offsets, its
   * box in viewport px, and whether it is inside the canvas's edges.
   */
  const spot = (seat: Seat, box: ComposerBox, room: ComposerEdges) => {
    const footHeld = seat === "left-foot" || seat === "right-foot"
    const side = footHeld || seat === "left-side" || seat === "right-side"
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
    const onRight = seat === "right" || seat === "right-side" || seat === "right-foot"
    const inside = seat === "inside"
    const x = onRight ? box.right + reach - COMPOSER_AVATAR_SIZE : inside ? box.left : box.left - reach
    // The window's foot can leave less than that below the card.
    const below = down ? Math.max(0, Math.min(reach, window.innerHeight - box.bottom)) : 0
    // Inside the card's top edge the coat stops at the field's edge, as on a
    // side (half outside, it lay on the field's border and its focus ring),
    // so it needs that much room above the card, or it has no seat there.
    const lift = side ? -middle : inside ? SIDE_OUT : up ? HALF : 0
    const y = footHeld
      ? box.bottom - upper - COMPOSER_AVATAR_SIZE
      : down
        ? box.bottom + below - COMPOSER_AVATAR_SIZE
        : box.top - lift
    const fits = onRight ? box.right + reach <= room.right : inside || box.left - reach >= room.left
    return {
      fits: fits && (!side || y >= room.top) && (!inside || down || y >= room.top),
      box: { left: x, top: y, right: x + COMPOSER_AVATAR_SIZE, bottom: y + COMPOSER_AVATAR_SIZE },
      style: {
        left: onRight ? "auto" : `${inside ? 0 : -reach}px`,
        right: onRight ? `${-reach}px` : "auto",
        top: down || footHeld ? "auto" : `${-lift}px`,
        bottom: footHeld ? `${upper}px` : down ? `${-below}px` : "auto",
      },
      corner: `${onRight ? "right" : "left"} ${footHeld ? "upper" : side ? "middle" : down ? "bottom" : "top"}`,
    }
  }

  /*
   * The card at its tallest: the field grows with the note up to its
   * stylesheet ceiling, down only, until the foot meets `room.bottom` and
   * `settle` moves the card up instead. A seat is chosen against the whole
   * sweep from now to then, so no amount of typing carries it onto the chrome,
   * the target or a pin it was chosen to avoid.
   */
  const tallest = (box: ComposerBox, room: ComposerEdges): ComposerBox => {
    const ceiling = Number.parseFloat(getComputedStyle(field).maxHeight)
    const grow = Number.isFinite(ceiling) ? Math.max(0, ceiling - field.getBoundingClientRect().height) : 0
    const height = box.bottom - box.top + grow
    const top = Math.min(box.top, room.bottom - height)
    return { left: box.left, right: box.right, top, bottom: top + height }
  }

  /*
   * Everything a seat keeps off: the floating chrome and the pins on the
   * target, always; the target itself only while the card hangs clear of it.
   * A card that fits neither below nor above its target lies over it (a
   * section, an image, a page wrapper taller than the window), and there
   * every seat would meet it: the card already covers it, and the avatar on
   * the card's corner takes nothing more from it.
   */
  const blocked = (room: ComposerEdges, box: ComposerBox): boolean =>
    [...room.avoid, ...room.pins, ...(target && away ? [target] : [])].some((other) => meets(box, other))

  const apply = (box: ComposerBox, room: ComposerEdges): void => {
    if (!node) return
    if (!chosen) {
      if (node.style.display !== "none") node.style.display = "none"
      return
    }
    const at = spot(chosen, box, room)
    const style = node.style
    if (style.left !== at.style.left) style.left = at.style.left
    if (style.right !== at.style.right) style.right = at.style.right
    if (style.top !== at.style.top) style.top = at.style.top
    if (style.bottom !== at.style.bottom) style.bottom = at.style.bottom
    // Hidden, not moved, while the seat at the card's present size lies on
    // what it keeps off: a note cut back after `settle` lifted the card keeps
    // the lifted top, so its foot, and a seat held from it, rise toward the
    // target and its pins. That is the avatar getting out of the way, not a
    // reaction to typing; it shows again, on the same seat, once clear.
    const nextDisplay = blocked(room, at.box) ? "none" : ""
    if (style.display !== nextDisplay) style.display = nextDisplay
  }


  const seat = (anchor?: ComposerAnchor): void => {
    pendingSeatAnchor = anchor ?? pendingSeatAnchor
    hasSeated = true
    if (!node) return
    const box = card.getBoundingClientRect()
    const room = edges()
    lastRoom = room
    if (anchor) {
      away = anchor.top + anchor.height <= box.top ? "down" : anchor.top >= box.bottom ? "up" : null
      target = { left: anchor.left, top: anchor.top, right: anchor.left + anchor.width, bottom: anchor.top + anchor.height }
    }
    middle = Math.round((box.bottom - box.top) / 2) - HALF
    upper = Math.round(box.bottom - box.top) - COMPOSER_AVATAR_SIZE - tokens.space.sm
    const grown = tallest(box, room)
    chosen = null
    for (const seat of SEATS) {
      const now = spot(seat, box, room)
      if (!now.fits) continue
      if (blocked(room, union(now.box, spot(seat, grown, room).box))) continue
      chosen = seat
      break
    }
    apply(box, room)
    const next = chosen ? spot(chosen, box, room).corner : "none"
    if (next === corner) return
    corner = next
    if (heard && chosen) glance()
  }

  if (!syncAvatar) {
    void loadChunk("avatar").then((mod) => {
      if (pendingClose || !card.isConnected) return
      attachFace(mod)
      if (hasSeated) seat(pendingSeatAnchor)
    })
  }

  type SeatPhase = "unseated" | "seated" | "closing" | "closed"
  let phase: SeatPhase = "unseated"

  return {
    seat(anchor) {
      if (phase === "closing" || phase === "closed") return
      seat(anchor)
      phase = "seated"
    },
    follow(cardBox) {
      if (phase !== "seated") return
      apply(cardBox ?? card.getBoundingClientRect(), lastRoom ?? edges())
    },
    close(saved, exit, layer) {
      if (phase === "closing" || phase === "closed") return
      pendingClose = true
      phase = "closing"
      if (!face || !node) {
        exit()
        phase = "closed"
        return
      }
      const activeFace = face
      const activeNode = node
      const box = activeNode.getBoundingClientRect()
      // No seat had room, or the chrome, the target or the new pin is under
      // it now: the save is answered by the pin, as under reduced motion.
      const hidden = !chosen || blocked(edges(), box)
      // Out of the card before its copy is made: the copy drops every id, and
      // the eyes' clip paths are found by id.
      activeNode.remove()
      exit()
      if (!saved) {
        // On the copy the exit fades, at the same offsets, so it leaves with
        // the card and is removed with it. No copy (no animation, or reduced
        // data): gone with the card.
        const ghost = card.nextElementSibling
        if (ghost instanceof HTMLElement && ghost.hasAttribute("data-de-leaving")) ghost.append(activeNode)
        else activeFace.destroy()
        phase = "closed"
        return
      }
      if (prefersReducedMotion() || !box.width || hidden) {
        activeFace.destroy()
        phase = "closed"
        return
      }
      // Where it was, on the overlay layer (fixed at the window's origin).
      Object.assign(activeNode.style, { left: `${box.left}px`, top: `${box.top}px`, right: "auto", bottom: "auto" })
      layer.append(activeNode)
      let hop: ReturnType<typeof setTimeout> | undefined
      let fade: ReturnType<typeof setTimeout> | undefined
      let done: ReturnType<typeof setTimeout> | undefined
      const stop = (): void => {
        if (phase === "closed") return
        phase = "closed"
        clearTimeout(hop)
        clearTimeout(fade)
        clearTimeout(done)
        window.removeEventListener("scroll", stop, true)
        window.removeEventListener("resize", stop)
        playing.delete(stop)
        activeFace.destroy()
      }
      playing.add(stop)
      window.addEventListener("scroll", stop, { capture: true, passive: true })
      window.addEventListener("resize", stop)
      const held = getChunkSync("avatar")?.AVATAR_ONE_SHOT.happy ?? 900
      hop = after(EXIT_MS, () => {
        activeFace.set("happy")
        fade = after(held - EXIT_MS, () => {
          activeNode.style.transition = `opacity ${tokens.duration.exit} ${tokens.easeExit}`
          activeNode.style.opacity = "0"
        })
        done = after(held, stop)
      })
    },
  }
}
