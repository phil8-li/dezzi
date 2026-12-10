/**
 * How many places render this component — asked once, remembered, and shown
 * before a designer commits an edit that reaches all of them.
 *
 * This is the answer to the worst silent behaviour the editor had. Recolouring
 * a `Button` edits `button.tsx`, and if forty screens render that component,
 * forty screens change. The write was correct, instant, and completely quiet:
 * nothing counted the call sites, nothing warned, and the designer found out
 * when somebody else noticed. There was nowhere to put the warning either —
 * the write happened on a slider drag, and a modal over a slider is not a
 * warning, it is an obstruction.
 *
 * The Changes tab is what made it solvable. A row sits in a list the designer
 * reads BEFORE pressing the button that writes it, which is the one moment
 * where "this reaches 14 places" is information rather than interruption.
 *
 * WHY A CACHE, and why it is never invalidated. The question costs a walk of
 * the whole project, and the answer is asked once per row per repaint — a
 * number scrub would fire it dozens of times a second. It is also stable in the
 * way that matters: call sites change when somebody edits the project's source,
 * which is not something this editor does between two repaints of a panel. A
 * stale count here is off by the one call site a designer added in their own
 * editor a minute ago, and being one out is immaterial to a warning whose whole
 * job is to say "this is shared, look before you write".
 */

import { config } from "./config"
import { plural } from "./format"

/** What the server answers, narrowed to the part a warning needs. */
interface UsageAnswer {
  name: string
  count: number
  truncated: boolean
  refused: string
}

const FAILURE_COOLDOWN_MS = 10_000

type UsageEntry =
  | { kind: "loading"; gen: number }
  | { kind: "ready"; value: UsageAnswer }
  | { kind: "failed"; at: number }

const entries = new Map<string, UsageEntry>()
const listeners = new Set<() => void>()
let generation = 0

function announce(): void {
  for (const listener of listeners) listener()
}

/** Fires when an answer lands, so a panel that drew nothing can draw it now. */
export function onComponentUsageChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * The count for a component, if it is already known.
 *
 * Synchronous by design: it is read inside a render, and a render cannot wait.
 * The first call for a name returns `null` and starts the lookup; the listener
 * above is how the panel finds out the answer arrived.
 */
export function componentUsage(name: string): UsageAnswer | null {
  if (!name) return null
  const entry = entries.get(name)
  if (entry?.kind === "ready") return entry.value
  if (entry?.kind === "loading") return null
  if (entry?.kind === "failed" && Date.now() - entry.at < FAILURE_COOLDOWN_MS) return null
  void request(name)
  return null
}

/**
 * The count for a component only if an answer is already here, never asking.
 *
 * For the brief: a note is built on a send or a copy, and that must not wait
 * on, or start, a walk of the project. The Changes tab row asks for every
 * edit it shows, so by the time a designer sends, the answer is usually in.
 */
export function knownComponentUsage(name: string): UsageAnswer | null {
  const entry = name ? entries.get(name) : undefined
  return entry?.kind === "ready" ? entry.value : null
}

async function request(name: string): Promise<void> {
  const gen = generation
  entries.set(name, { kind: "loading", gen })
  try {
    const response = await fetch(
      `${config.apiBase}/component/usage?name=${encodeURIComponent(name)}`
    )
    if (gen !== generation) return
    if (!response.ok) {
      // Bounded failure cooldown so a panel repaint does not storm a failing
      // route while still recovering after the server comes back.
      entries.set(name, { kind: "failed", at: Date.now() })
      return
    }
    const body = (await response.json()) as UsageAnswer
    if (gen !== generation) return
    entries.set(name, { kind: "ready", value: body })
  } catch {
    if (gen !== generation) return
    entries.set(name, { kind: "failed", at: Date.now() })
  } finally {
    if (gen === generation) announce()
  }
}

/**
 * The sentence a row shows, or nothing at all.
 *
 * Nothing is the right answer for most rows and the common case must stay
 * silent: a warning on every row is wallpaper, and wallpaper is not read. Only
 * a component the server actually found in more than one place earns a line.
 *
 * The count is phrased as "other places" rather than as the raw total, because
 * the raw total includes the instance the designer is looking at and reads as
 * one too many to anybody who counts the screen in front of them.
 */
export function sharedComponentWarning(name: string): string {
  const answer = componentUsage(name)
  if (!answer || answer.refused) return ""
  if (answer.count <= 1) return ""
  const others = answer.count - 1
  const places = plural(others, "other place")
  // "at least" only when the walk stopped early, so the ordinary sentence is
  // not hedged for a limit nobody hit.
  const qualifier = answer.truncated ? "at least " : ""
  return `${name} is used in ${qualifier}${places}. This changes all of them.`
}

/**
 * The same answer as `sharedComponentWarning`, cut to the fact an edit row's
 * head line has room for ("Used in 5 places", "Used in at least 40 places"),
 * or "" when the component is not shared or the answer has not landed. The
 * whole count here, as a plain fact: the row sits in the send-state slot, and
 * a word there ("Shared") read as "shared with the agent". Beside "Used in",
 * the count is of the places, this one among them, which is what it says.
 */
export function sharedComponentPlaces(name: string): string {
  const answer = componentUsage(name)
  if (!answer || answer.refused || answer.count <= 1) return ""
  return `Used in ${answer.truncated ? "at least " : ""}${plural(answer.count, "place")}`
}

/** Test seam: the cache outlives a panel, so a suite has to be able to clear it. */
export function resetComponentUsageForTest(): void {
  generation += 1
  entries.clear()
}
