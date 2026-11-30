/**
 * Passes: requests a designer makes again and again ("polish this", "use our
 * tokens"), written once, run with one menu pick on the selected element.
 *
 * A pass is not a new kind of thing. It is a note, filed the way the layer
 * header's Create component files one: `pinNote` on the element, with the
 * pass's prompt as the comment. The row, the pin, undo and the send are the
 * ones every typed note has, so the agent cannot tell a pass from a note the
 * designer typed, and nothing downstream has to.
 *
 * Two surfaces offer the list, in this order and these words: the canvas
 * context menu's **Ask agent** submenu (`canvas/layer-menu.ts`) and the layer
 * header's **Ask agent** button (`panels/inspector/section-layer-header.ts`).
 * A project adds its own after the built-in ones with the `passes` config key;
 * a same-name entry takes the built-in's place, and `passes: false` removes
 * both menus.
 *
 * WRITING A PROMPT
 *
 * The Changes row shows one line, so the first words say what the request is.
 * Then: what to look at, what "done" means, and what must not change, because
 * an agent asked to "polish" with no fence will happily rewrite the copy. The
 * last sentence lets an agent use a skill it has, by kind, never by a name
 * only one person's agent knows.
 */

import { config, type PassConfig } from "../core/config"
import type { ToastAction, ToastKind, ToastMessage } from "../core/toast"
import { pinNote } from "./actions"
import { describeElement } from "./output"

export interface Pass {
  /** The menu row, quoted in the toast: short, sentence case. */
  name: string
  /** The note's comment, as the agent receives it. */
  prompt: string
}

/** The window event the Changes tab answers with its normal send. */
export const SEND_REQUEST_EVENT = "designlayer:send-request"
/** The window event the composer answers by opening on `detail.element`. */
export const COMPOSE_EVENT = "designlayer:annotation-compose"

export const BUILT_IN_PASSES: readonly Pass[] = Object.freeze([
  {
    name: "Polish",
    prompt:
      "Polish this element and everything inside it. Put the spacing on one rhythm, line up edges that " +
      "belong together, give the text a clear hierarchy (one strong level, quieter secondary text), check " +
      "text and icon contrast, and give every interactive part its hover, focus, pressed and disabled " +
      "states. Use the project's own tokens and components; add no new colors, sizes or dependencies. " +
      "Do not change the words, what anything does, or the elements around this one. " +
      "If you have a skill for this, such as a visual-design skill, use it.",
  },
  {
    name: "Tidy spacing",
    prompt:
      "Tidy the spacing in this element. Use one spacing scale from the project's tokens, give like items " +
      "equal gaps, match padding on sides that should match, and line up edges that belong together. " +
      "Change only margins, padding and gaps: colors, type, sizes, content and behavior stay as they are. " +
      "If you have a skill for this, such as a visual-design skill, use it.",
  },
  {
    name: "Use design tokens",
    prompt:
      "Use design tokens in this element and its children. Replace hard-coded colors, font sizes, spacing, " +
      "radii and shadows with the project's tokens or utility classes where one matches the value. Where " +
      "none matches, keep the value and list it in your reply; do not invent a token. The element must " +
      "look the same afterwards. If you have a skill for this, such as a design-system skill, use it.",
  },
  {
    name: "Check accessibility",
    prompt:
      "Check accessibility in this element and its children: accessible names and roles, text and icon " +
      "contrast (WCAG AA), a visible focus state, full keyboard use in a sensible order, and hit areas of " +
      "at least 24 by 24px. Fix what fails while keeping the look as close as you can, and say in your " +
      "reply what you changed and what you left. " +
      "If you have a skill for this, such as an accessibility skill, use it.",
  },
  {
    name: "Improve copy",
    prompt:
      "Improve the copy in this element. Make the words clearer and shorter, use the terms the rest of " +
      "the product already uses, and name each button by what it does; keep the meaning and the tone. " +
      "Change only text, including accessible names and tooltips, and change it where it is defined " +
      "(a translation file, if there is one). Layout and behavior stay as they are. " +
      "If you have a skill for this, such as a content-design skill, use it.",
  },
])

const key = (name: string) => name.trim().toLowerCase()

/**
 * The passes the menus offer, or null when the project turned them off.
 *
 * The project's entries come after the built-in ones, except one whose name
 * matches a built-in (case and outer spaces ignored): it takes that row's
 * place, so a team's own "Polish" sits where "Polish" always sits.
 */
export function passList(project: readonly PassConfig[] | false = config.passes): Pass[] | null {
  if (project === false) return null
  const list: Pass[] = BUILT_IN_PASSES.map((pass) => ({ ...pass }))
  for (const entry of project) {
    const at = list.findIndex((pass) => key(pass.name) === key(entry.name))
    const pass = { name: entry.name.trim(), prompt: entry.prompt.trim() }
    if (at >= 0) list[at] = pass
    else list.push(pass)
  }
  return list
}

type Toast = (message: ToastMessage, kind?: ToastKind, action?: ToastAction) => void

/**
 * One note per element with `comment`, then one toast with **Send**.
 *
 * Shared by the passes and by Create component, so every preset request is
 * filed and acknowledged the same way. Send only asks: the Changes tab owns
 * the send, and answers with its normal send or a toast that says why not.
 */
export function fileRequest(
  elements: readonly Element[],
  comment: string,
  title: string,
  toast: Toast
): number {
  let filed = 0
  for (const element of elements) {
    if (!element.isConnected) continue
    const box = element.getBoundingClientRect()
    pinNote({
      kind: "element",
      comment,
      url: window.location.href,
      rect: { x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.width, height: box.height },
      target: describeElement(element),
      selectedText: null,
      element,
    })
    filed += 1
  }
  if (!filed) return 0
  // The names are verbs ("Check accessibility"), so the toast quotes one as
  // the object of its own verb; "Check accessibility added to Changes" did
  // not parse.
  const added = `Added “${title}” to Changes`
  toast(filed > 1 ? `${added} for ${filed} layers` : added, "info", {
    label: "Send",
    onClick: () => window.dispatchEvent(new CustomEvent(SEND_REQUEST_EVENT, { detail: { source: "pass" } })),
  })
  return filed
}

/** Run a pass on one element or several: one note each, one toast. */
export function runPass(pass: Pass, element: Element | readonly Element[], toast: Toast): number {
  const elements = Array.isArray(element) ? (element as readonly Element[]) : [element as Element]
  return fileRequest(elements, pass.prompt, pass.name, toast)
}

/** Open the note composer on the element: the menus' **Add a note…** row. */
export function composeNote(element: Element): void {
  window.dispatchEvent(new CustomEvent(COMPOSE_EVENT, { detail: { element } }))
}
