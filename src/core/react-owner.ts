/**
 * Who wrote this element: React's OWNER, read off the DOM node's fiber.
 *
 * The component stack the editor already shows is the PARENT chain: every
 * component above the element in the rendered tree. The nearest of those is
 * often not where the element is written. A card body written in
 * `InvoiceSummaryCard` and passed as `children` into `CardFrame` has
 * `CardFrame` as its nearest component, and a brief that said "edit
 * <CardFrame>" sent an agent to change the shell every card shares. React
 * records the component whose render CREATED the element as its owner
 * (`fiber._debugOwner`), in development builds, and that is the component
 * whose JSX an agent has to edit.
 *
 * What each React version gives, observed in Chromium against a Vite +
 * `@vitejs/plugin-react` dev server on 2026-11-25:
 *
 *   React 18.3   `_debugOwner` (a fiber) and `_debugSource`
 *                `{ fileName, lineNumber, columnNumber }`: the element's own
 *                position in the original source.
 *   React 19.3   `_debugOwner` (a fiber), no `_debugSource`, and `_debugStack`:
 *                an Error captured at the JSX call, whose first frame below
 *                `jsxDEV` is the owner's function in the SERVED module
 *                (`/src/App.jsx:29:19`). The file is right; the line is the
 *                transformed module's, not the source's, so only the file is
 *                taken from it and the server finds the line.
 *
 * Read from the page, never imported from the host: the fiber hangs off the
 * DOM node under a `__reactFiber$<random>` key, the way React DevTools finds
 * it. Production builds strip all three fields, and this answers null there.
 */

import { isProjectSourcePath, normalizeSourcePath } from "./bridge"
import { config } from "./config"
import { CHROME_ATTR } from "./dom"

/** Deep enough to step past a few library wrappers to the app's own component. */
const MAX_OWNERS = 8

/** What the page can say about who wrote an element, without waiting. */
interface ReactOwnerFacts {
  /** The owner chain, innermost first. "" stands for an anonymous component. */
  owners: string[]
  /** React 18 and older: the element's own position in the source. */
  debugSource: { filePath: string; lineNumber: number; columnNumber: number } | null
}

interface FiberLike {
  type?: unknown
  name?: unknown
  _debugOwner?: FiberLike | null
  _debugSource?: { fileName?: unknown; lineNumber?: unknown; columnNumber?: unknown } | null
  _debugStack?: { stack?: unknown } | null
}

/** The fiber React keeps on a host DOM node, or null when React did not render it. */
export function reactFiberOf(element: Element): FiberLike | null {
  try {
    for (const key of Object.keys(element)) {
      if (key.startsWith("__reactFiber$")) {
        const fiber = (element as unknown as Record<string, unknown>)[key]
        return fiber && typeof fiber === "object" ? (fiber as FiberLike) : null
      }
    }
  } catch {
    // A node from another realm can refuse key enumeration.
  }
  return null
}

function stringProp(value: unknown, key: string): string {
  if (!value || (typeof value !== "object" && typeof value !== "function")) return ""
  const read = (value as Record<string, unknown>)[key]
  return typeof read === "string" ? read : ""
}

/**
 * The name React DevTools would show for a component type: `displayName`,
 * then the function's name, looking through `forwardRef` (`render`) and
 * `memo` (`type`). "" for an anonymous component.
 */
export function componentTypeName(type: unknown, depth = 0): string {
  if (!type || depth > 4) return ""
  if (typeof type === "string") return ""
  const declared = stringProp(type, "displayName")
  if (declared) return declared
  if (typeof type === "function") return stringProp(type, "name")
  if (typeof type === "object") {
    const record = type as Record<string, unknown>
    if (record.render) return componentTypeName(record.render, depth + 1)
    if (record.type) return componentTypeName(record.type, depth + 1)
  }
  return ""
}

/** An owner is a fiber with a `type`, or on a server component a `{ name }` record. */
function ownerName(owner: FiberLike): string {
  if (owner.type !== undefined) return componentTypeName(owner.type)
  return typeof owner.name === "string" ? owner.name : ""
}

/**
 * `at InvoiceCard (http://127.0.0.1:5173/src/App.jsx:29:19)` → `/src/App.jsx`.
 *
 * The first frame below the JSX runtime's own is the owner's render. Only a
 * path a server can open survives (`isProjectSourcePath`): Vite serves app
 * files at their project path, while a bundler chunk or a dependency comes
 * back as something that is not source and is dropped.
 */
export function stackFileOf(stack: string): string | null {
  const frames = stack.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("at "))
  const start = frames.findIndex((line) => /jsxDEV|jsx-dev-runtime|jsx-runtime|\bcreateElement\b/.test(line))
  const frame = frames[start + 1] ?? (start === -1 ? frames[0] : undefined)
  if (!frame) return null
  const location = /\(?((?:https?|file):\/\/[^\s)]+?)(?::\d+){1,2}\)?$/.exec(frame)?.[1]
  if (!location) return null
  let pathname: string
  try {
    pathname = new URL(location).pathname
  } catch {
    return null
  }
  // Vite's file-system prefix for a path outside the served root.
  const path = normalizeSourcePath(pathname.replace(/^\/@fs\//, "/"))
  return isProjectSourcePath(path) ? path : null
}

/** What the fiber says about who wrote this element, or null when React did not render it in development. */
export function reactOwnerFacts(element: Element): ReactOwnerFacts | null {
  const fiber = reactFiberOf(element)
  if (!fiber) return null
  const owners: string[] = []
  try {
    for (let owner = fiber._debugOwner; owner && owners.length < MAX_OWNERS; owner = owner._debugOwner) {
      owners.push(ownerName(owner))
    }
  } catch {
    // A torn-down fiber can throw on a getter; what was read stands.
  }

  let debugSource: ReactOwnerFacts["debugSource"] = null
  const source = fiber._debugSource
  if (source && typeof source.fileName === "string" && source.fileName) {
    debugSource = {
      filePath: source.fileName,
      lineNumber: Number(source.lineNumber) || 0,
      columnNumber: Number(source.columnNumber) || 0,
    }
  }

  if (!owners.length && !debugSource) return null
  return { owners, debugSource }
}

/**
 * React 19's file for the owner's JSX (see `stackFileOf`), or null.
 *
 * Separate from `reactOwnerFacts` because reading `.stack` formats the whole
 * captured stack, and the owner chain is read inside an edit's write while
 * this is only needed by the request that goes out after it.
 */
export function reactStackFile(element: Element): string | null {
  const fiber = reactFiberOf(element)
  if (!fiber?._debugStack) return null
  try {
    const stack = fiber._debugStack.stack
    return typeof stack === "string" ? stackFileOf(stack) : null
  } catch {
    // Formatting a stack can throw under a hostile `prepareStackTrace`.
    return null
  }
}

/**
 * The app's React roots (`createRoot` containers and legacy `render` ones)
 * near the top of `<body>`, excluding editor chrome and optionally trusted host tools.
 */
export function rootFibers<T extends { stateNode?: unknown }>(doc: Document, skipTrusted = false): T[] {
  const body = doc.body
  if (!body) return []
  const trusted = skipTrusted ? config.chrome?.trustedSelector || "" : ""
  const candidates: Element[] = [body]
  for (const child of Array.from(body.children)) {
    candidates.push(child)
    for (const grandchild of Array.from(child.children)) candidates.push(grandchild)
  }
  const roots: T[] = []
  for (const element of candidates) {
    if (element.closest(`[${CHROME_ATTR}]`)) continue
    if (trusted && element !== body) {
      try {
        if (element.matches(trusted)) continue
      } catch {
        // A malformed host selector excludes nothing.
      }
    }
    const record = element as unknown as Record<string, unknown>
    for (const key of Object.keys(record)) {
      let fiber: T | undefined
      if (key.startsWith("__reactContainer$")) fiber = record[key] as T
      else if (key === "_reactRootContainer") {
        fiber = (record[key] as { _internalRoot?: { current?: T } } | undefined)?._internalRoot?.current
      }
      if (!fiber) continue
      const live = (fiber.stateNode as { current?: T } | null)?.current
      roots.push(live ?? fiber)
    }
  }
  return roots
}
