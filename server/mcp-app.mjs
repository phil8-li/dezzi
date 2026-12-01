/**
 * DesignLayer as an MCP App: the part of the endpoint that puts the editor
 * beside an agent's chat.
 *
 * MCP Apps (SEP-1865) lets a server ship a UI with a tool: the tool's `_meta`
 * names a `ui://` resource, the host reads that resource — one HTML document —
 * and renders it in a sandboxed frame when the tool runs. That is the missing
 * half of the handoff. `wait_for_change` (`server/mcp.mjs`) gets the designer's
 * work to an agent only while the agent sits parked in it, in another window.
 * With the editor in the agent's own window, Send to agent is a message in the
 * chat, and what the agent says back is next to the canvas it is about.
 *
 * Two tools and one resource:
 *
 *  - `open_design_layer` opens the editor. In a host that shows MCP apps the
 *    panel appears; in any other it answers with the address to open. Called
 *    again it drives the open panel: another app, a page, an element.
 *  - `get_selection` returns what the designer has selected, for the "this"
 *    in "make this bigger". It works in every host, panel or not.
 *  - the resource is the document in `server/mcp-app-view.mjs`.
 *
 * ## One tool list for every client
 *
 * The spec suggests offering the UI tool only to clients that advertise the
 * extension. This endpoint answers the same list to all of them instead, and
 * lets the result say what happened. A session is often adopted without its
 * `initialize` (the endpoint moves between the editor and the start screen),
 * so what a client advertised is not always known here, and a tool that came
 * and went with it would be the kind of difference a client caches wrongly.
 * A host without the extension ignores `_meta` and reads the text.
 */

import { mintTicket } from "./app-ticket.mjs"
import { createEditorDirectory } from "./editor-directory.mjs"
import { appViewDocument } from "./mcp-app-view.mjs"

/** The extension's name in a client's capabilities. */
export const UI_EXTENSION = "io.modelcontextprotocol/ui"
export const APP_MIME_TYPE = "text/html;profile=mcp-app"
export const APP_URI = "ui://designlayer/editor.html"
export const OPEN_TOOL = "open_design_layer"
export const SELECTION_TOOL = "get_selection"

/** The longest selector a call may carry: past this it is not one somebody wrote. */
const MAX_SELECTOR = 500
/** How many other apps a result names. */
const MAX_NAMED_APPS = 8

const text = (value) => ({ content: [{ type: "text", text: value }] })

/** The server's shape for a call that could not do what was asked (see `toolError` in mcp.mjs). */
function failure(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], isError: true }
}

/** A path on the app's own origin, or null: "/", then anything, never "//host". */
function pagePath(value) {
  if (typeof value !== "string") return null
  const page = value.trim()
  return page.startsWith("/") && !page.startsWith("//") && page.length <= 2048 ? page : null
}

/** `localhost:3000/pricing`, the address the designer knows the app by. */
function appAddress(editor, page) {
  const base = editor.appUrl ?? editor.url
  const path = page && page !== "/" ? page : ""
  return `${base}${path}`
}

/**
 * Whether a client said it renders MCP apps: true, false, or null when its
 * capabilities are not known here (a session adopted without `initialize`).
 */
export function clientShowsApps(capabilities) {
  if (!capabilities || typeof capabilities !== "object") return null
  const declared = capabilities.extensions?.[UI_EXTENSION] ?? capabilities.experimental?.[UI_EXTENSION]
  if (!declared || typeof declared !== "object") return false
  const mimeTypes = declared.mimeTypes
  return !Array.isArray(mimeTypes) || mimeTypes.includes(APP_MIME_TYPE)
}

/**
 * @param {object} [options]
 * @param {ReturnType<typeof createEditorDirectory>} [options.directory]
 * @param {string} [options.version]
 * @param {() => string|null} [options.mint]  the panel's ticket; a suite passes its own
 * @param {() => number} [options.now]
 */
export function createMcpApp({ directory = createEditorDirectory(), version = "0.1.0", mint = mintTicket, now = Date.now } = {}) {
  /**
   * The panel's manners, and on a read its policy: what it may frame.
   *
   * The policy is written per read, from the editors running then, and a host
   * takes it from the read (the list entry is only its fallback). So the list
   * says nothing about frames, and answering it touches no registry.
   */
  function resourceMeta(found = null) {
    return {
      ui: {
        // The panel frames an editor and connects to nothing itself.
        ...(found ? { csp: { frameDomains: directory.frameOrigins(found) } } : {}),
        // Copy in the editor writes the clipboard from inside the panel.
        permissions: { clipboardWrite: {} },
        // The editor is edge to edge, and draws its own panels.
        prefersBorder: false,
      },
    }
  }

  /** What is running, as the panel holds it: no folder names, no ports it cannot use. */
  function viewOf(entries) {
    const chosen = directory.choose(entries, null)
    return {
      at: now(),
      editors: entries.map(({ editor }) => ({
        key: editor.key,
        app: editor.app,
        url: editor.url,
        origin: editor.origin,
        appUrl: editor.appUrl,
        page: editor.page,
      })),
      defaultKey: chosen ? chosen.editor.key : null,
      startScreen: directory.startScreen(),
    }
  }

  function unknownApp(wanted, entries) {
    const apps = entries.map(({ editor }) => editor.app).slice(0, MAX_NAMED_APPS)
    return failure({
      error: `No app named ${JSON.stringify(wanted)} is open in DesignLayer.`,
      code: "unknown_app",
      next: apps.length
        ? `Call the tool again with one of these as app, or with none for the app the designer is in: ${apps.join(", ")}.`
        : "No app is open in DesignLayer. Ask the designer to start one, then call the tool again.",
      apps,
    })
  }

  /** Which sentence says where the editor is, by what the client can show. */
  function whereSentence(showsApps, address) {
    if (showsApps === true) return "It is in the panel beside this chat."
    if (showsApps === false) return `This agent does not show MCP apps, so open ${address} in a browser to see it.`
    return `In an agent that shows MCP apps it is in the panel beside this chat; in any other, open ${address} in a browser.`
  }

  /** How the designer's send reaches this agent, by the same fact. */
  function sendSentence(showsApps) {
    if (showsApps === true) return "The designer’s Send to agent arrives in this chat as a message."
    if (showsApps === false) return "The designer’s Send to agent arrives through wait_for_change."
    return "The designer’s Send to agent arrives in this chat as a message, or through wait_for_change where there is no panel."
  }

  async function open(args, { showsApps }) {
    const wanted = typeof args.app === "string" ? args.app.trim() : ""
    if (args.page !== undefined && pagePath(args.page) === null) {
      return failure({
        error: `page must be a path on the app, such as /pricing. Got ${JSON.stringify(args.page)}.`,
        code: "invalid_argument",
        next: "Call open_design_layer again with a page that starts with one slash, or without page.",
      })
    }
    const page = pagePath(args.page)
    const select = typeof args.select === "string" ? args.select.trim().slice(0, MAX_SELECTOR) : ""
    const entries = await directory.withStates()
    const chosen = directory.choose(entries, wanted || null)
    if (wanted && !chosen) return unknownApp(wanted, entries)
    const view = viewOf(entries)

    if (!chosen) {
      const start = view.startScreen
      return {
        ...text(
          start
            ? `No app is open in DesignLayer yet. ${
                showsApps === false ? `Open ${start} in a browser to choose one.` : `The panel shows the start screen (${start}), where the designer chooses one.`
              }`
            : "No app is open in DesignLayer yet. Ask the designer to start DesignLayer on an app, then call open_design_layer again."
        ),
        structuredContent: { target: null, page: null, select: null, directory: view },
      }
    }

    const { editor } = chosen
    const shown = page ?? editor.page
    const address = `${editor.url}${shown && shown !== "/" ? shown : ""}`
    const lines = [
      `DesignLayer is open on ${editor.app}: ${appAddress(editor, shown)}${editor.projectRoot ? `, project ${editor.projectRoot}` : ""}.`,
      whereSentence(showsApps, address),
    ]
    if (page) lines.push(showsApps === false ? `Its page ${page} opens at that address.` : `The panel opens ${page}.`)
    if (select) {
      lines.push(
        showsApps === false
          ? `Nothing here can select ${JSON.stringify(select)} for you: selecting needs the panel.`
          : `The panel selects ${JSON.stringify(select)}.`
      )
    }
    lines.push(`${sendSentence(showsApps)} Call get_selection to read the element they have selected.`)
    const others = entries.map((entry) => entry.editor.app).filter((name) => name !== editor.app)
    if (others.length) lines.push(`Also open: ${[...new Set(others)].slice(0, MAX_NAMED_APPS).join(", ")}. Pass app to show one of them.`)

    return {
      ...text(lines.join("\n")),
      structuredContent: {
        target: { key: editor.key, app: editor.app, url: editor.url, appUrl: editor.appUrl, projectRoot: editor.projectRoot },
        page,
        select: select || null,
        directory: view,
      },
    }
  }

  async function selection(args) {
    const wanted = typeof args.app === "string" ? args.app.trim() : ""
    const entries = await directory.withStates()
    const chosen = directory.choose(entries, wanted || null)
    if (wanted && !chosen) return unknownApp(wanted, entries)
    if (!chosen) {
      return {
        ...text("No app is open in DesignLayer, so nothing is selected."),
        structuredContent: { app: null, projectRoot: null, page: null, selected: 0, selection: null },
      }
    }
    const { editor, state } = chosen
    const page = typeof state?.url === "string" && state.url ? state.url : appAddress(editor, editor.page)
    const head = `${editor.app}: ${page}${editor.projectRoot ? `, project ${editor.projectRoot}` : ""}.`
    const selected = Number.isInteger(state?.selected) ? state.selected : 0
    const said = typeof state?.selection === "string" && state.selection ? state.selection : null
    let body
    if (!state) {
      body = "The editor has no page open there, so nothing is selected. Call open_design_layer to open it."
    } else if (!said) {
      body = "Nothing is selected in the editor. Ask the designer to select the element they mean."
    } else {
      body = said
    }
    const others = entries.filter((entry) => entry !== chosen).map((entry) => entry.editor.app)
    const tail = !wanted && others.length ? `\n\nAlso open: ${[...new Set(others)].slice(0, MAX_NAMED_APPS).join(", ")}. Pass app to read one of them.` : ""
    return {
      ...text(`${head}\n\n${body}${tail}`),
      structuredContent: { app: editor.app, projectRoot: editor.projectRoot, page, selected, selection: said },
    }
  }

  return {
    /** The app's tools, in the endpoint's `tools/list`. */
    tools() {
      return [
        {
          name: OPEN_TOOL,
          title: "Open DesignLayer",
          description:
            "Open the DesignLayer visual editor beside this chat, on the app the designer is working on. In an agent that " +
            "shows MCP apps it opens in a panel; in any other, the result gives the address to open in a browser. Call it " +
            "when the user asks to open, show or connect DesignLayer (design layer). Call it again to drive the open " +
            "editor: app shows another running app, page opens a page of it, select selects an element. Every argument " +
            "is optional. From the panel, the designer's Send to agent arrives as a message in this chat; " +
            "get_selection returns the element they have selected.",
          inputSchema: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description:
                  "Which running app to show: its name, its project folder (the folder you are working in is the usual " +
                  "answer), its address or its port. Leave out for the app the designer is in.",
              },
              page: { type: "string", description: "A page of the app to open, as a path such as /pricing." },
              select: { type: "string", description: "A CSS selector for the element to select in the editor." },
            },
            required: [],
          },
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          _meta: {
            ui: { resourceUri: APP_URI, visibility: ["model", "app"] },
            // The key from before the nested one, which some hosts still read.
            "ui/resourceUri": APP_URI,
            // Antigravity's side pane: the tool is in its "+" menu, and a call
            // from the chat opens there and not inline.
            "com.google.antigravity/ui": { entrypoints: [{ type: "aux_pane", title: "DesignLayer" }] },
          },
        },
        {
          name: SELECTION_TOOL,
          title: "Get the selected element",
          description:
            "Return what the designer has selected in DesignLayer right now: the element, its component and source " +
            "file, and the page it is on. Call it when the user says this, that, the selected element, or points at " +
            "something in the editor without naming it. It does not block and changes nothing.",
          inputSchema: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description: "Which running app to read: its name, project folder, address or port. Leave out for the app the designer is in.",
              },
            },
            required: [],
          },
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        },
      ]
    },

    owns(name) {
      return name === OPEN_TOOL || name === SELECTION_TOOL
    },

    /**
     * Runs one of the app's tools. `showsApps` is `clientShowsApps` of the
     * calling session, so the answer says where the editor actually is.
     */
    async call(name, args, { showsApps = null } = {}) {
      const input = args && typeof args === "object" ? args : {}
      return name === OPEN_TOOL ? open(input, { showsApps }) : selection(input)
    },

    /** The endpoint's `resources/list`. */
    resources() {
      return [
        {
          uri: APP_URI,
          name: "designlayer_editor",
          title: "DesignLayer",
          description: "The DesignLayer visual editor, shown beside the chat.",
          mimeType: APP_MIME_TYPE,
          _meta: resourceMeta(),
        },
      ]
    },

    /**
     * One read of the resource: `{ contents }`, or null for a URI that is not
     * the app's. The document is written per read, with a new ticket and the
     * editors running at that moment.
     */
    async read(uri) {
      if (uri !== APP_URI) return null
      const entries = await directory.withStates()
      const document = await appViewDocument({ ticket: mint(), directory: viewOf(entries), version, tool: OPEN_TOOL })
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME_TYPE,
            text: document,
            _meta: resourceMeta(entries.map((entry) => entry.editor)),
          },
        ],
      }
    },
  }
}
