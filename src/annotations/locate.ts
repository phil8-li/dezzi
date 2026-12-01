/**
 * Where a note's or an edit's element is written, asked once when the record
 * is made and stored on its target.
 *
 * The page knows the element's tag, classes, text and parent, and on a React
 * development build who wrote it (`core/react-owner.ts`). The server knows the
 * project's files. `POST {apiBase}/source/locate` (`server/source-locate.mjs`)
 * puts the two together and answers `{ file, line, column, confidence }`.
 *
 * Asynchronous by design, and never in a pointer handler's path: capture
 * starts the request and returns; the answer is written onto the SAME target
 * object the record holds, and `onDone` lets the store persist it and the
 * panels repaint. Building the brief stays synchronous (the clipboard needs
 * the click), so a note copied or sent before its answer arrives simply goes
 * without it.
 */

import { config } from "../core/config"
import { describeTarget } from "../core/element-target"
import { reactFiberOf, reactOwnerFacts, reactStackFile } from "../core/react-owner"
import type { AnnotationTarget } from "./types"

/** The page waits no longer than this; the server's own budget is 2s. */
const LOCATE_TIMEOUT_MS = 4000
const MAX_CANDIDATES = 3

/** The server's answer, as `server/source-locate.mjs` documents it. */
export interface SourceAnswer {
  confidence: "exact" | "likely" | "none"
  file: string | null
  line: number | null
  column: number | null
  owner: string | null
  candidates?: Array<{ file: string; line: number | null; column?: number | null; owner?: string | null }>
  textSources?: Array<{ file: string; line: number }>
}

/** Whether this editor asks the locator at all: a React host, and a node React rendered. */
function locatable(element: Element | null | undefined): element is Element {
  if (!element) return false
  if (config.host.framework === "angular" || config.host.framework === "html") return false
  return reactFiberOf(element) !== null
}

/**
 * The owner facts a target carries from the moment it is captured. Cheap: a
 * few pointer hops up `_debugOwner`, no stack formatting and no request.
 */
export function ownerFields(element: Element): Pick<AnnotationTarget, "owner" | "owners"> {
  if (config.host.framework === "angular" || config.host.framework === "html") return {}
  const facts = reactOwnerFacts(element)
  if (!facts) return {}
  return { owner: facts.owners.find(Boolean) ?? null, owners: facts.owners }
}

/**
 * Writes an answer onto a target. Exported so the round-trip bench, which
 * builds briefs in a page with no fiber, can add what the editor would.
 *
 * Only `exact` sets `filePath`. A source path the editor already had (the
 * vendor's `_debugSource` read, or a resolved selection) is replaced only by
 * an exact answer, which is project-relative where the old one may be
 * absolute.
 */
export function applySourceAnswer(target: AnnotationTarget, answer: SourceAnswer | null): void {
  if (!answer) return
  if (answer.owner && !target.owner) target.owner = answer.owner
  if (answer.confidence === "exact" && answer.file) {
    target.filePath = answer.file
    target.lineNumber = answer.line ?? null
    target.columnNumber = answer.column ?? null
    target.sourceConfidence = "exact"
    delete target.sourceCandidates
  } else if (!target.filePath) {
    target.sourceConfidence = answer.confidence === "likely" ? "likely" : "none"
    const candidates = (answer.candidates ?? []).filter((candidate) => typeof candidate.file === "string" && candidate.file)
    if (answer.confidence === "likely" && candidates.length) {
      target.sourceCandidates = candidates.slice(0, MAX_CANDIDATES).map((candidate) => ({
        file: candidate.file,
        line: typeof candidate.line === "number" ? candidate.line : null,
      }))
    }
  }
  const texts = (answer.textSources ?? []).filter((source) => typeof source.file === "string" && source.file)
  if (texts.length) target.textSources = texts.slice(0, MAX_CANDIDATES).map((source) => ({ file: source.file, line: source.line }))
}

/** What the server is told about the element: its captured facts, and its family as it stands. */
function queryFor(element: Element, target: AnnotationTarget, text: string | null, wantText: boolean) {
  const facts = reactOwnerFacts(element)
  const described = describeTarget(element)
  return {
    tagName: described.tagName,
    // The class list as captured, not as it reads now: a class edit has
    // already rewritten the live one.
    classes: target.className.split(/\s+/).filter(Boolean),
    id: described.id,
    text: (text ?? element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
    attributes: described.attributes,
    parentTagName: described.parentTagName,
    parentClasses: described.parentClasses,
    owners: facts?.owners ?? target.owners ?? [],
    components: target.components ?? (target.componentName ? [target.componentName] : []),
    file: facts?.debugSource?.filePath ?? reactStackFile(element) ?? "",
    line: facts?.debugSource?.lineNumber ?? 0,
    wantText,
  }
}

async function ask(body: unknown): Promise<SourceAnswer | null> {
  const controller = typeof AbortController === "function" ? new AbortController() : null
  const timer = setTimeout(() => controller?.abort(), LOCATE_TIMEOUT_MS)
  try {
    const response = await fetch(`${config.apiBase}/source/locate`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: controller?.signal,
    })
    if (!response.ok) return null
    const answer = (await response.json()) as SourceAnswer
    return answer && typeof answer.confidence === "string" ? answer : null
  } catch {
    // An older server without the route, or a dev server restart: no answer.
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Starts the lookup for one captured target and returns at once.
 *
 * The request leaves on a timer rather than in the caller's turn, so an edit's
 * write and a pointer gesture never pay for the query's DOM reads. `text` is
 * the element's text as it stood before the edit, for a text edit; `onDone`
 * runs after the answer is on the target.
 */
export function locateSoon(
  element: Element | null | undefined,
  target: AnnotationTarget,
  options: { text?: string | null; wantText?: boolean; onDone?: () => void } = {}
): void {
  if (!locatable(element)) return
  setTimeout(() => {
    let body: ReturnType<typeof queryFor>
    try {
      body = queryFor(element, target, options.text ?? null, options.wantText === true)
    } catch {
      return
    }
    void ask(body).then((answer) => {
      if (!answer) return
      applySourceAnswer(target, answer)
      try {
        options.onDone?.()
      } catch (error) {
        console.warn("[designlayer] source answer listener failed", error)
      }
    })
  }, 0)
}
