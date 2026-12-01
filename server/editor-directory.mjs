/**
 * The editors on this machine, as the MCP endpoint describes and reaches them.
 *
 * One endpoint answers for every editor: the start screen serves it for all
 * the editors it runs (`runtime/mcp-hub.mjs`), and an editor started by hand
 * serves it for itself. So a tool that is about an editor — open it, read
 * what is selected in it — first has to say which one, and then reach a
 * process that is usually not this one.
 *
 * Both come from the registry every editor already publishes to
 * (`runtime/editor-registry.mjs`): it names each editor's project, its app's
 * port and its proxy port. Reaching one is a plain loopback request to its own
 * routes, the same way from the start screen and from the editor itself, so
 * there is one code path and no relay to keep in step.
 *
 * Never throws. A registry that cannot be read is no editors, and an editor
 * that does not answer in time has nothing to report.
 */

import crypto from "node:crypto"
import path from "node:path"

import { appName, givenAppName } from "../runtime/app-name.mjs"
import { chooserUrlFromEnv } from "../runtime/chooser-url.mjs"
import { rememberedProxyPorts } from "../runtime/editor-ports.mjs"
import { listEditors } from "../runtime/editor-registry.mjs"
import { lastPage } from "../runtime/last-pages.mjs"
import { readDeskNames } from "../runtime/mac-desk.mjs"
import { archiveFilter } from "../runtime/prototypes.mjs"
import { realRoot } from "../runtime/state-dir.mjs"

/** How long an editor gets to say what is selected. It is a read of memory. */
const STATE_TIMEOUT_MS = 800
const DEFAULT_API_PREFIX = "/__designlayer"
/**
 * Ports an editor started later is likely to take: the allocator hands out
 * pairs from here upward (`runtime/editor-ports.mjs`). Named in the panel's
 * frame policy ahead of time, because the policy is fixed when the panel opens.
 */
const FIRST_PROXY_PORT = 3456
const SPARE_PORTS = 24
const MAX_FRAME_PORTS = 96

/**
 * A name for an app that survives a restart and says nothing about the disk:
 * the panel holds it, and the panel is a document in somebody else's window.
 */
function keyOf(projectRoot, appPort) {
  return crypto.createHash("sha256").update(`${realRoot(projectRoot)}|${appPort ?? ""}`).digest("hex").slice(0, 12)
}

function originOf(url) {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/** Both spellings of a loopback port: a page may be on either. */
function loopbackOrigins(port) {
  return [`http://localhost:${port}`, `http://127.0.0.1:${port}`]
}

/**
 * A loopback address on `localhost`, the name a browser is sent to and the one
 * every brief prints (`localhostOrigin` in src/annotations/output.ts). The
 * registry records an app on 127.0.0.1, which is where the editor dials it.
 */
function onLocalhost(url) {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^\[|\]$/g, "")
    if (host === "127.0.0.1" || host === "::1") parsed.hostname = "localhost"
    return parsed.origin
  } catch {
    return null
  }
}

const folded = (value) => String(value ?? "").trim().toLowerCase()

/**
 * @param {object} [options]
 * @param {() => object[]} [options.editors]      the registry; a suite passes its own machine
 * @param {() => object} [options.deskNames]      the Mac app's tab names
 * @param {() => string|null} [options.startScreenUrl] where the start screen is, when one runs
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number[]} [options.rememberedPorts] proxy ports apps were given before
 * @param {() => (entry: object) => boolean} [options.archived] whether an editor is an archived prototype
 */
export function createEditorDirectory({
  editors = listEditors,
  deskNames = readDeskNames,
  startScreenUrl = () => chooserUrlFromEnv(),
  fetchImpl = (...args) => fetch(...args),
  rememberedPorts = rememberedProxyPorts,
  archived = archiveFilter,
} = {}) {
  /** Every editor running now, oldest first, as the tools and the panel name them. */
  function list() {
    let running
    try {
      running = editors()
    } catch {
      return []
    }
    let names = {}
    try {
      names = deskNames() ?? {}
    } catch {
      names = {}
    }
    // An archived prototype is out of the panel's list and the tools' choice,
    // as it is out of every other list (runtime/prototypes.mjs). An editor
    // started after the archive is a use of it, and is listed.
    let hidden = () => false
    try {
      hidden = archived()
    } catch {
      hidden = () => false
    }
    const found = []
    for (const entry of running) {
      const origin = originOf(entry?.url)
      if (!entry || typeof entry.proxyPort !== "number" || !origin || hidden(entry)) continue
      const projectRoot = typeof entry.projectRoot === "string" && entry.projectRoot ? entry.projectRoot : null
      const appPort = typeof entry.appPort === "number" ? entry.appPort : null
      const folder = appName({ projectRoot, packageName: entry.packageName })
      const prefix = typeof entry.apiPrefix === "string" && entry.apiPrefix.startsWith("/") ? entry.apiPrefix : DEFAULT_API_PREFIX
      found.push({
        key: keyOf(projectRoot, appPort),
        // The Mac app's tab name when the person gave one, as every other
        // surface names the app (DESIGN.md, "Tab names").
        app: givenAppName(names, projectRoot, appPort) ?? folder ?? `localhost:${appPort ?? entry.proxyPort}`,
        folder,
        projectRoot,
        url: origin,
        origin,
        appUrl: typeof entry.appUrl === "string" ? onLocalhost(entry.appUrl) : null,
        appPort,
        proxyPort: entry.proxyPort,
        // Dialled on 127.0.0.1, where the proxy listens; `url` is for a browser.
        apiBase: `http://127.0.0.1:${entry.proxyPort}${prefix}`,
        page: lastPage({ port: appPort, projectRoot }) ?? "",
        startedAt: typeof entry.startedAt === "number" ? entry.startedAt : 0,
      })
    }
    return found
  }

  /** What one editor's page last reported (`/host/state`), or null. */
  async function stateOf(editor) {
    try {
      const response = await fetchImpl(`${editor.apiBase}/host/state`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(STATE_TIMEOUT_MS),
      })
      if (!response.ok) return null
      const payload = await response.json()
      return payload && typeof payload.state === "object" ? payload.state : null
    } catch {
      // Not answering, or an editor from before this route: nothing to report.
      return null
    }
  }

  /** Each editor with its page's last report, asked together. */
  async function withStates(found = list()) {
    const states = await Promise.all(found.map((editor) => stateOf(editor)))
    return found.map((editor, index) => ({ editor, state: states[index] }))
  }

  /**
   * The editors `wanted` names. A name, a project folder (or a folder inside
   * or around it, which is what an agent's working directory is), an address
   * or a port all count, because an agent says whichever it has.
   */
  function matching(found, wanted) {
    const word = folded(wanted)
    if (!word) return []
    const byName = found.filter((editor) => folded(editor.app) === word || folded(editor.folder) === word)
    if (byName.length) return byName

    const asPath = path.isAbsolute(String(wanted).trim()) ? realRoot(String(wanted).trim()) : null
    if (asPath) {
      const within = (parent, child) => child === parent || child.startsWith(`${parent}${path.sep}`)
      const byFolder = found.filter((editor) => {
        const root = editor.projectRoot ? realRoot(editor.projectRoot) : null
        return root !== null && (within(root, asPath) || within(asPath, root))
      })
      if (byFolder.length) return byFolder
    }

    const port = /^\d{2,5}$/.test(word) ? Number(word) : null
    const origin = originOf(word.includes("://") ? word : `http://${word}`)
    return found.filter((editor) => {
      if (port !== null) return editor.appPort === port || editor.proxyPort === port
      if (!origin) return false
      const mine = [editor.origin, originOf(editor.appUrl ?? "")]
        .filter(Boolean)
        .flatMap((value) => (new URL(value).port ? loopbackOrigins(new URL(value).port) : [value]))
      return mine.includes(origin)
    })
  }

  /**
   * The one editor a call is about: `{ editor, state }`, or null.
   *
   * With several candidates (two copies of one template share a folder name,
   * and a call may name none at all) the one whose page reported last wins:
   * that is the app the designer is in. An editor nobody has open sorts by
   * when it started.
   */
  function choose(entries, wanted) {
    const pool = wanted ? matching(entries.map((entry) => entry.editor), wanted) : entries.map((entry) => entry.editor)
    if (pool.length === 0) return null
    const keys = new Set(pool.map((editor) => editor.proxyPort))
    const candidates = entries.filter((entry) => keys.has(entry.editor.proxyPort))
    const activity = (entry) => (typeof entry.state?.updatedAt === "number" ? entry.state.updatedAt : 0)
    return candidates.reduce((best, entry) => {
      if (!best) return entry
      const [mine, theirs] = [activity(entry), activity(best)]
      if (mine !== theirs) return mine > theirs ? entry : best
      return entry.editor.startedAt > best.editor.startedAt ? entry : best
    }, null)
  }

  /** Where the start screen is, when one is running, else null. */
  function startScreen() {
    try {
      const url = startScreenUrl()
      return typeof url === "string" && originOf(url) ? url : null
    } catch {
      return null
    }
  }

  /**
   * Every origin the panel may frame, for its policy (`_meta.ui.csp`).
   *
   * A host fixes the policy when the panel opens and stops any frame it does
   * not list, so the list covers what is running, every port an app was given
   * before, and the next ones the allocator will hand out. The port wildcards
   * come last: a host that takes them needs nothing else, and one that drops
   * them (not every host passes a wildcard port through) still has the rest.
   */
  function frameOrigins(found = list()) {
    const ports = new Set(found.map((editor) => editor.proxyPort))
    let remembered = []
    try {
      remembered = rememberedPorts() ?? []
    } catch {
      remembered = []
    }
    for (const port of remembered) if (ports.size < MAX_FRAME_PORTS) ports.add(port)
    for (let index = 0; index < SPARE_PORTS && ports.size < MAX_FRAME_PORTS; index += 1) {
      ports.add(FIRST_PROXY_PORT + index * 2)
    }
    const origins = [...ports].sort((a, b) => a - b).flatMap(loopbackOrigins)
    const start = originOf(startScreen() ?? "")
    if (start) origins.push(...(new URL(start).port ? loopbackOrigins(new URL(start).port) : [start]))
    return [...new Set([...origins, "http://localhost:*", "http://127.0.0.1:*"])]
  }

  return { list, stateOf, withStates, matching, choose, startScreen, frameOrigins }
}
