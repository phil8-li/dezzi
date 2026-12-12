/**
 * The document a coding agent renders beside its chat: Dezzi as an MCP
 * App view (SEP-1865, `text/html;profile=mcp-app`).
 *
 * It is a frame around a running editor and a courier between two parties
 * that cannot talk to each other. The host (the agent's window) speaks MCP's
 * JSON-RPC over `postMessage` to this document and to nothing inside it; the
 * editor is a page on a loopback port that knows nothing about MCP. So this
 * document does three jobs and draws almost nothing of its own:
 *
 *  - frames the editor the tool call asked for, and follows a later call to
 *    the same tool (another app, a page, an element to select);
 *  - carries the designer's Send to agent into the chat as a user message
 *    (`ui/message`), in this chat or a new one, and the element they have
 *    selected into the model's context (`ui/update-model-context`);
 *  - says what is wrong when it cannot do either, with one way forward.
 *
 * ## Why the bridge is hand-written
 *
 * The SDK's `App` class does this handshake, and brings a schema validator and
 * the MCP client with it — some hundreds of kilobytes in a document the host
 * reads on every open, for a protocol that is two messages to start and a
 * handful after. The spec says in as many words that no SDK is needed. The
 * cost is the one `server/mcp.mjs` already names for the endpoint: this file
 * tracks the protocol itself. `test/mcp-app-cases.mjs` holds it to the wire
 * shapes, and `tools/mcp-app-e2e.mjs` runs it against a real browser host.
 *
 * ## Why the script is a function and not a string
 *
 * A page script written inside a template literal loses every backslash it
 * contains, silently (desktop/mac/shell-page.mjs has paid for that). Here it is
 * a real function, parsed when this module loads and written into the page
 * with `toString()`, so a syntax error fails the import, not the panel. It
 * closes over nothing: everything it needs arrives as its one argument.
 *
 * ## What it trusts
 *
 * JSON-RPC only from the window that frames it; editor messages only from the
 * frame it made, and only on a loopback origin. It sends the ticket
 * (`server/app-ticket.mjs`) only to that origin. A send is relayed only once
 * the person has touched the panel, so a script that loads with the page
 * cannot start a chat turn by itself.
 *
 * ## What it shows of itself
 *
 * Two attributes on `<html>`, for whoever opens devtools on a panel that is
 * not doing what it should: `data-view` (`block` or `frame`) and `data-bridge`
 * (`waiting` for the editor's answer, `open`, or `refused`).
 */

/** The MCP Apps protocol revision this view speaks. */
export const APP_PROTOCOL_VERSION = "2026-01-26"

/**
 * The `type` of every message between this view and the editor it frames.
 * `src/shell/agent-host.ts` spells the same strings; a suite compares them.
 */
export const HOST_MESSAGES = Object.freeze({
  /** editor → view: a document just loaded in the frame and can take a hello. */
  probe: "dezzi-host:probe",
  /** view → editor: who is around it, what the chat can do, and the ticket. */
  hello: "dezzi-host:hello",
  /** editor → view: the ticket checked out; the bridge is open. */
  ready: "dezzi-host:ready",
  /** editor → view: the ticket did not check out; the editor stays silent. */
  refused: "dezzi-host:refused",
  /** editor → view: this sandbox gives the editor no origin, so it cannot run. */
  unsupported: "dezzi-host:unsupported",
  /** editor → view: put this brief in the chat. */
  send: "dezzi-host:send",
  /** view → editor: what became of a send. */
  sendResult: "dezzi-host:send-result",
  /** editor → view: what is selected now, for the model's context. */
  context: "dezzi-host:context",
  /** view → editor: something the agent asked for. */
  command: "dezzi-host:command",
})

/**
 * The whole client. Runs in the host's sandboxed frame; `boot` is the JSON the
 * server wrote beside it (see `appViewDocument`).
 */
function dezziView(boot) {
  "use strict"

  var M = boot.messages
  var doc = document
  var root = doc.documentElement
  var frame = doc.getElementById("editor")
  var block = doc.getElementById("block")
  var titleEl = doc.getElementById("block-title")
  var bodyEl = doc.getElementById("block-body")
  var actionEl = doc.getElementById("block-action")
  var host = window.parent !== window ? window.parent : null

  /** A frame the host sized is a panel; one shorter than this is a chat message. */
  var PANEL_MIN_HEIGHT = 420
  /** The height asked for when the editor opens inside a chat message. */
  var INLINE_EDITOR_HEIGHT = 720
  var HELLO_EVERY_MS = 400
  /** A cold dev server can take a minute to answer its first page. */
  var HELLO_TRIES = 150
  var NEW_CHAT_META = "com.google.antigravity/message"
  /** An agent may ask its person before it takes a message into the chat. */
  var SEND_TIMEOUT_MS = 60000

  var state = {
    /** Host JSON-RPC lifecycle: "standalone" | "handshaking" | "connected" | "failed". */
    hostConn: host ? "handshaking" : "standalone",
    /** Current rendered surface: "awaiting-intent" | "blocked" | "unsupported" | "prompt" | "frame". */
    surface: "awaiting-intent",
    hostInfo: null,
    can: { message: false, context: false, openLink: false, tools: false },
    context: {},
    /** What is running, from whichever source is newest. */
    directory: boot.directory || { at: 0, editors: [], defaultKey: null, startScreen: null },
    /** What the latest finished tool call asked for. `seq` moves once per call. */
    intent: { key: null, page: null, select: null, seq: 0 },
    /** A call that names an app is out, and its answer says which editor that is. */
    awaitingNamed: false,
    hasResult: false,
    /** The person pressed Open in a chat message. */
    opened: false,
    /**
     * The document in the frame:
     * `{ origin, url, kind, key, bridge: "idle" | "probing" | "open" | "refused", page, app }`.
     */
    frame: null,
    /** The frame has been shown: from here a resize never takes the editor away. */
    live: false,
    /** The call the frame was last pointed for. The person may have moved it since. */
    shownSeq: -1,
    blocked: null,
    unsupported: null,
    navigatedSeq: 0,
    appliedSeq: 0,
    sends: {},
  }

  /* ---------- JSON-RPC over postMessage, to the host ---------- */

  var nextId = 0
  var waiting = new Map()

  function rpcError(code, message) {
    var error = new Error(message)
    error.code = code
    return error
  }

  function toHost(message) {
    if (!host) return false
    try {
      host.postMessage(message, "*")
      return true
    } catch (error) {
      return false
    }
  }

  function request(method, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      nextId += 1
      var id = nextId
      var timer = setTimeout(function () {
        waiting.delete(id)
        reject(rpcError("timeout", method + " was not answered"))
      }, timeoutMs || 15000)
      waiting.set(id, { resolve: resolve, reject: reject, timer: timer })
      if (!toHost({ jsonrpc: "2.0", id: id, method: method, params: params })) {
        clearTimeout(timer)
        waiting.delete(id)
        reject(rpcError("closed", "There is no host to ask"))
      }
    })
  }

  function notify(method, params) {
    toHost(params === undefined ? { jsonrpc: "2.0", method: method } : { jsonrpc: "2.0", method: method, params: params })
  }

  function fromHost(message) {
    var hasId = message.id !== undefined && message.id !== null
    if (typeof message.method === "string") {
      if (hasId) hostRequest(message)
      else hostNotification(message.method, message.params || {})
      return
    }
    if (!hasId) return
    var entry = waiting.get(message.id)
    if (!entry) return
    waiting.delete(message.id)
    clearTimeout(entry.timer)
    if (message.error) {
      entry.reject(rpcError(message.error.code, message.error.message || "The host refused the request"))
    } else {
      entry.resolve(message.result || {})
    }
  }

  function hostRequest(message) {
    if (message.method === "ping" || message.method === "ui/resource-teardown") {
      // Nothing to save on the way out: the editor keeps its own state.
      toHost({ jsonrpc: "2.0", id: message.id, result: {} })
      return
    }
    toHost({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found: " + message.method } })
  }

  function hostNotification(method, params) {
    if (method === "ui/notifications/tool-input") {
      var args = params.arguments && typeof params.arguments === "object" ? params.arguments : {}
      // Until the result says which app that name means, hold the frame: a
      // guess would open one editor only to swap it for another. Not for
      // long: a result that never comes must not leave the panel empty.
      state.awaitingNamed = typeof args.app === "string" && args.app !== ""
      clearTimeout(namedTimer)
      if (state.awaitingNamed) namedTimer = setTimeout(stopAwaiting, 3000)
      plan()
    } else if (method === "ui/notifications/tool-result") {
      takeResult(params)
    } else if (method === "ui/notifications/tool-cancelled") {
      stopAwaiting()
    } else if (method === "ui/notifications/host-context-changed") {
      var themeBefore = hostTheme()
      mergeContext(params)
      plan()
      // The editor hears the host's theme in each hello, so a new one is
      // said with one more; an editor still unanswered hears it in the next.
      if (hostTheme() !== themeBefore) hello()
    }
    // tool-input-partial, and anything a later revision adds, is not needed.
  }

  var namedTimer = 0

  function stopAwaiting() {
    clearTimeout(namedTimer)
    if (!state.awaitingNamed) return
    state.awaitingNamed = false
    plan()
  }

  /* ---------- what the host told us ---------- */

  function mergeContext(next) {
    if (!next || typeof next !== "object") return
    Object.keys(next).forEach(function (key) {
      state.context[key] = next[key]
    })
    var theme = state.context.theme
    if (theme === "light" || theme === "dark") root.setAttribute("data-theme", theme)
    var styles = state.context.styles
    var variables = styles && styles.variables
    if (variables && typeof variables === "object") {
      Object.keys(variables).forEach(function (name) {
        if (name.indexOf("--") === 0 && typeof variables[name] === "string") root.style.setProperty(name, variables[name])
      })
    }
  }

  /** The host's theme, when it said one the editor knows. */
  function hostTheme() {
    var theme = state.context.theme
    return theme === "light" || theme === "dark" ? theme : null
  }

  /** Whether the host gave this view a place to work in, as against a slot in the chat. */
  function panelLike() {
    var mode = state.context.displayMode
    if (mode === "fullscreen") return true
    var dims = state.context.containerDimensions
    // A host that sizes the frame to its content says how tall it may grow.
    if (dims && typeof dims.maxHeight === "number") return false
    return window.innerHeight >= PANEL_MIN_HEIGHT
  }

  function takeDirectory(directory) {
    if (!directory || typeof directory !== "object" || !Array.isArray(directory.editors)) return
    if ((directory.at || 0) >= (state.directory.at || 0)) state.directory = directory
  }

  /** One finished call to the tool: who to show, and what to do there. */
  function takeResult(result) {
    clearTimeout(namedTimer)
    state.awaitingNamed = false
    var data = result && result.structuredContent
    // A refused call carries only its launch status: it names no editor, so
    // the frame stays on what it showed.
    if (!data || typeof data !== "object" || result.isError) {
      plan()
      return
    }
    takeDirectory(data.directory)
    var wanted = data.target && typeof data.target === "object" ? data.target : null
    state.intent = {
      key: wanted && typeof wanted.key === "string" ? wanted.key : null,
      page: typeof data.page === "string" && data.page ? data.page : null,
      select: typeof data.select === "string" && data.select ? data.select : null,
      seq: state.intent.seq + 1,
    }
    state.hasResult = true
    state.blocked = null
    plan()
  }

  function editorWhere(field, value) {
    var editors = state.directory.editors
    for (var index = 0; index < editors.length; index += 1) {
      if (editors[index] && editors[index][field] === value) return editors[index]
    }
    return null
  }

  function editorFor(key) {
    return editorWhere("key", key)
  }

  /** The editor to show: the one the call named, else the one Dezzi would pick. */
  function target() {
    if (state.intent.key) return editorFor(state.intent.key)
    return state.directory.defaultKey ? editorFor(state.directory.defaultKey) : null
  }

  /* ---------- the one decision: what is on screen ---------- */

  function plan() {
    if (state.hostConn !== "connected") return
    if (state.unsupported) {
      state.surface = "unsupported"
      showBlock(
        "This agent can’t run the editor in a panel",
        "Its sandbox blocks the editor’s connection to Dezzi.",
        browserAction()
      )
      return
    }
    if (state.blocked) {
      state.surface = "blocked"
      showBlock(
        "Reopen this panel to load " + (state.blocked.app || "that app"),
        "It started after the panel opened. Close the panel, then open Dezzi again.",
        browserAction(state.blocked.url)
      )
      return
    }
    // The call named an app and the answer is still out.
    if (state.awaitingNamed) {
      state.surface = "awaiting-intent"
      return
    }

    var editor = target()
    if (state.frame && state.live && state.shownSeq === state.intent.seq) {
      // Nothing new was asked. The frame stays where it is, which may be
      // where the person took it: another page, or another app from the
      // editor's own menu. The one exception is a frame that never loaded,
      // pointed at a port the editor has since left.
      var stale = state.frame.bridge !== "open" && state.frame.kind === "editor" && editor && editor.origin !== state.frame.origin
      if (!stale) {
        showFrame()
        applyIntent()
        return
      }
    }

    var wantFrame = state.opened || state.live || panelLike()
    if (!editor) {
      var start = state.directory.startScreen
      if (state.intent.key) {
        state.surface = "prompt"
        showBlock("That app isn’t open in Dezzi", "Open it in Dezzi, then open this panel again.", start ? chooseAction(start) : null)
      } else if (!start) {
        state.surface = "prompt"
        showBlock("No app is open in Dezzi", "Start Dezzi on an app, then open this panel again.", null)
      } else if (wantFrame) {
        openFrame(start, "start", null)
      } else {
        state.surface = "prompt"
        showBlock("Dezzi", "No app is open yet.", chooseAction(start))
      }
      return
    }
    if (!wantFrame) {
      state.surface = "prompt"
      showBlock(editor.app || "Dezzi", addressOf(editor), { label: "Open editor", run: openHere })
      return
    }
    openFrame(editor.url, "editor", editor)
    applyIntent()
  }

  /** `localhost:3000/pricing`: the app's own address, the one the person knows it by. */
  function addressOf(editor) {
    var page = state.intent.page || editor.page || ""
    try {
      var url = new URL(editor.appUrl || editor.url)
      return url.host + (page && page !== "/" ? page : "")
    } catch (error) {
      return editor.appUrl || editor.url || ""
    }
  }

  function chooseAction(start) {
    return {
      label: "Choose an app",
      run: function () {
        state.opened = true
        openFrame(start, "start", null)
        reportSize()
      },
    }
  }

  function browserAction(url) {
    var address = url || (state.frame && state.frame.url) || (target() && target().url) || null
    if (!address || !state.can.openLink) return null
    return {
      label: "Open in browser",
      run: function () {
        openLink(address)
      },
    }
  }

  function openHere() {
    state.opened = true
    var modes = state.context.availableDisplayModes
    if (!Array.isArray(modes) || modes.indexOf("fullscreen") === -1) {
      plan()
      return
    }
    request("ui/request-display-mode", { mode: "fullscreen" }, 5000)
      .then(function (result) {
        if (result && typeof result.mode === "string") state.context.displayMode = result.mode
      })
      .catch(function () {})
      .then(plan)
  }

  /* ---------- the block: a title, one line, one action ---------- */

  var blockRun = null

  function showBlock(title, body, action) {
    frame.hidden = true
    block.hidden = false
    titleEl.textContent = title
    bodyEl.textContent = body || ""
    bodyEl.hidden = !body
    blockRun = action ? action.run : null
    actionEl.hidden = !action
    actionEl.textContent = action ? action.label : ""
    root.setAttribute("data-view", "block")
    reportSize()
  }

  actionEl.addEventListener("click", function () {
    if (blockRun) blockRun()
  })

  /**
   * The height a host that grows the frame should give it. A host that sized
   * the frame itself ignores this, so it is sent either way.
   */
  function reportSize() {
    if (state.hostConn !== "connected" || state.context.displayMode === "fullscreen") return
    var dims = state.context.containerDimensions
    if (dims && typeof dims.height === "number") return
    var height = frame.hidden
      ? Math.ceil(block.getBoundingClientRect().height)
      : Math.min(numberOr(dims && dims.maxHeight, INLINE_EDITOR_HEIGHT), INLINE_EDITOR_HEIGHT)
    // Said when it changes, not each time the screen is decided again.
    if (height > 0 && height !== reportedHeight) {
      reportedHeight = height
      notify("ui/notifications/size-changed", { height: height })
    }
  }

  var reportedHeight = 0

  function numberOr(value, fallback) {
    return typeof value === "number" && isFinite(value) && value > 0 ? value : fallback
  }

  /* ---------- the frame ---------- */

  var helloTimer = 0

  function originOf(url) {
    try {
      return new URL(url).origin
    } catch (error) {
      return null
    }
  }

  function isLoopback(origin) {
    try {
      var url = new URL(origin)
      var name = url.hostname.replace(/^\[|\]$/g, "")
      return url.protocol === "http:" && (name === "localhost" || name === "127.0.0.1" || name === "::1")
    } catch (error) {
      return false
    }
  }

  function showFrame() {
    block.hidden = true
    frame.hidden = false
    state.live = true
    state.surface = "frame"
    root.setAttribute("data-view", "frame")
    reportSize()
  }

  function openFrame(url, kind, editor) {
    var origin = originOf(url)
    if (!origin || !isLoopback(origin)) return
    state.shownSeq = state.intent.seq
    if (state.frame && state.frame.origin === origin) {
      showFrame()
      return
    }
    clearInterval(helloTimer)
    var page = kind === "editor" ? state.intent.page || (editor && editor.page) || "" : ""
    var address = page && page.charAt(0) === "/" ? origin + page : url
    state.frame = {
      origin: origin,
      url: address,
      kind: kind,
      key: editor ? editor.key : null,
      app: editor ? editor.app : null,
      bridge: kind === "editor" ? "probing" : "idle",
      page: null,
    }
    // The first page is already the one asked for, so the call owes no move.
    state.navigatedSeq = state.intent.seq
    frame.src = address
    showFrame()
    if (kind === "editor") helloUntilAttached()
  }

  /**
   * Says hello until the editor answers. The overlay boots after the app's own
   * scripts, so the first one usually lands before anybody is listening.
   */
  function helloUntilAttached() {
    clearInterval(helloTimer)
    if (!state.frame || state.frame.kind !== "editor") return
    var tries = 0
    helloTimer = setInterval(function () {
      tries += 1
      if (!state.frame || state.frame.kind !== "editor" || state.frame.bridge === "open" || state.frame.bridge === "refused" || tries > HELLO_TRIES) {
        clearInterval(helloTimer)
      } else {
        hello()
      }
    }, HELLO_EVERY_MS)
  }

  function hello() {
    var current = state.frame
    if (!current || current.kind !== "editor" || current.bridge === "refused" || !boot.ticket || !frame.contentWindow) return
    try {
      frame.contentWindow.postMessage(
        {
          type: M.hello,
          version: 1,
          ticket: boot.ticket,
          host: state.hostInfo && typeof state.hostInfo.name === "string" ? state.hostInfo.name : null,
          can: { message: state.can.message, context: state.can.context },
          view: panelLike() ? "panel" : "inline",
          // The chrome follows it until the designer picks a theme.
          theme: hostTheme(),
        },
        // Named, never "*": the ticket goes to the editor's origin or nowhere.
        current.origin
      )
    } catch (error) {
      // A frame mid-navigation has no window to post to; the next try will.
    }
  }

  frame.addEventListener("load", hello)

  function toEditor(message) {
    if (!state.frame || state.frame.bridge !== "open" || !frame.contentWindow) return false
    try {
      frame.contentWindow.postMessage(message, state.frame.origin)
      return true
    } catch (error) {
      return false
    }
  }

  function fromEditor(event) {
    var data = event.data
    if (typeof data.type !== "string") return
    // A sandbox that gives its frames no origin gives the editor "null" for
    // one, and the editor says it cannot run there. It is the frame this view
    // made, and the message carries nothing but that.
    if (data.type === M.unsupported && event.origin === "null") {
      state.unsupported = typeof data.reason === "string" ? data.reason : "sandbox"
      plan()
      return
    }
    if (!isLoopback(event.origin)) return
    if (data.type === M.probe) {
      // A new document: the first load, a reload, or the editor's own switch
      // to another app, which lands on another port.
      if (!state.frame || state.frame.origin !== event.origin) {
        state.frame = { origin: event.origin, url: event.origin, kind: "editor", key: null, app: null, bridge: "probing", page: null }
      } else {
        state.frame.kind = "editor"
        state.frame.bridge = "probing"
      }
      root.setAttribute("data-bridge", "waiting")
      hello()
      helloUntilAttached()
      return
    }
    if (!state.frame || state.frame.origin !== event.origin) return
    if (data.type === M.ready) {
      root.setAttribute("data-bridge", "open")
      state.frame.bridge = "open"
      state.frame.kind = "editor"
      // After the editor's own switch to another app the frame's key is not
      // known; the directory names every editor by its origin.
      var known = editorWhere("origin", event.origin)
      if (known) state.frame.key = known.key
      state.frame.app = typeof data.app === "string" ? data.app : state.frame.app
      state.frame.page = typeof data.page === "string" ? data.page : null
      clearInterval(helloTimer)
      applyIntent()
    } else if (data.type === M.refused) {
      root.setAttribute("data-bridge", "refused")
      state.frame.bridge = "refused"
      clearInterval(helloTimer)
    } else if (data.type === M.unsupported) {
      state.unsupported = typeof data.reason === "string" ? data.reason : "sandbox"
      plan()
    } else if (data.type === M.send) {
      relaySend(data)
    } else if (data.type === M.context) {
      relayContext(data)
    }
  }

  /** What the latest call asked the open editor to do, done once. */
  function applyIntent() {
    var current = state.frame
    var intent = state.intent
    if (!current || current.bridge !== "open" || current.kind !== "editor" || intent.seq === state.appliedSeq) return
    if (intent.key && current.key && intent.key !== current.key) return
    if (intent.page && current.page !== intent.page && state.navigatedSeq !== intent.seq) {
      // The editor reloads on this page and says hello again; the selection
      // waits for that. One try per call, or a redirect would loop it.
      state.navigatedSeq = intent.seq
      toEditor({ type: M.command, command: { kind: "navigate", path: intent.page } })
      return
    }
    if (intent.select) toEditor({ type: M.command, command: { kind: "select", selector: intent.select } })
    state.appliedSeq = intent.seq
  }

  /* ---------- the editor's requests, carried to the host ---------- */

  function answerSend(id, answer) {
    delete state.sends[id]
    answer.type = M.sendResult
    answer.id = id
    toEditor(answer)
  }

  function relaySend(data) {
    var id = String(data.id)
    var text = typeof data.text === "string" ? data.text : ""
    if (!text || state.sends[id]) return
    state.sends[id] = true
    if (!state.can.message) {
      answerSend(id, { ok: false, reason: "unsupported" })
      return
    }
    // A send follows a press in the editor, which the browser counts for this
    // frame too. One that follows nothing came from a script, not a person.
    var activation = navigator.userActivation
    if (activation && activation.hasBeenActive === false) {
      answerSend(id, { ok: false, reason: "gesture" })
      return
    }
    var wantsNew = data.target === "new"
    var message = { role: "user", content: [{ type: "text", text: text }] }
    if (wantsNew) {
      message._meta = {}
      message._meta[NEW_CHAT_META] = { target: "new" }
    }
    request("ui/message", message, SEND_TIMEOUT_MS)
      .catch(function (error) {
        // The published spec text shows one content object where the SDK's
        // schema takes a list; a host written from the text refuses the list.
        if (error.code !== -32602) throw error
        message.content = message.content[0]
        return request("ui/message", message, SEND_TIMEOUT_MS)
      })
      .then(function (result) {
        if (result && result.isError) {
          answerSend(id, { ok: false, reason: "refused" })
          return
        }
        var meta = result && result._meta && result._meta[NEW_CHAT_META]
        var conversationId = meta && typeof meta.conversationId === "string" ? meta.conversationId : null
        // A host that does not know the request for a new chat posts in this one.
        answerSend(id, { ok: true, target: wantsNew && conversationId ? "new" : "current", conversationId: conversationId })
      })
      .catch(function (error) {
        answerSend(id, { ok: false, reason: error.code === "timeout" ? "timeout" : "refused", detail: String(error.message || "") })
      })
  }

  var contextTimer = 0

  function relayContext(data) {
    if (!state.can.context) return
    var text = typeof data.text === "string" ? data.text : ""
    clearTimeout(contextTimer)
    // The last selection wins: a walk through the tree is one context, not ten.
    contextTimer = setTimeout(function () {
      request("ui/update-model-context", { content: text ? [{ type: "text", text: text }] : [] }, 10000).catch(function () {})
    }, 150)
  }

  function openLink(url) {
    if (!state.can.openLink || !isLoopback(originOf(url) || "")) return
    request("ui/open-link", { url: url }, 10000).catch(function () {})
  }

  /* ---------- listening ---------- */

  window.addEventListener("message", function (event) {
    var data = event.data
    if (!data || typeof data !== "object") return
    if (host && event.source === host) {
      if (data.jsonrpc === "2.0") fromHost(data)
      return
    }
    if (frame.contentWindow && event.source === frame.contentWindow) fromEditor(event)
  })

  // The host's policy stopped the frame: an editor on a port this document
  // was not told about, because it started after the document was written.
  doc.addEventListener("securitypolicyviolation", function (event) {
    var directive = String(event.effectiveDirective || event.violatedDirective || "")
    if (directive.indexOf("frame-src") !== 0 && directive.indexOf("child-src") !== 0) return
    state.blocked = { url: state.frame ? state.frame.url : null, app: state.frame ? state.frame.app : null }
    state.frame = null
    plan()
  })

  window.addEventListener("resize", function () {
    if (state.hostConn === "connected" && frame.hidden && !state.unsupported && !state.blocked) plan()
  })

  /* ---------- start ---------- */

  /**
   * When each `ui/initialize` goes out, in ms from the start. The first is the
   * handshake; the rest are for a host that was not listening yet.
   *
   * The spec has the view speak first, once. A host that wires its listener a
   * moment after the frame loads never hears that one message, and the panel
   * then sits blank with nothing wrong on either side. Asking again costs a
   * host that did hear it a second identical answer, which is ignored.
   */
  var HANDSHAKE_AT = [0, 500, 1500, 3500, 7500]
  var HANDSHAKE_GIVE_UP_MS = 12000
  var handshakeTimers = []

  function connect() {
    handshakeTimers.forEach(clearTimeout)
    handshakeTimers = []
    blockRun = null
    actionEl.hidden = true
    if (!host) {
      state.hostConn = "standalone"
      block.hidden = false
      titleEl.textContent = "Dezzi"
      bodyEl.textContent = "This page is the Dezzi panel. Open it from a coding agent that shows MCP apps."
      return
    }
    state.hostConn = "handshaking"
    block.hidden = true
    var done = false
    var stop = function () {
      done = true
      handshakeTimers.forEach(clearTimeout)
      handshakeTimers = []
    }
    var fail = function () {
      if (done) return
      stop()
      state.hostConn = "failed"
      frame.hidden = true
      block.hidden = false
      titleEl.textContent = "Dezzi couldn’t connect to this agent"
      bodyEl.textContent = "The agent did not answer the panel."
      bodyEl.hidden = false
      blockRun = connect
      actionEl.textContent = "Try again"
      actionEl.hidden = false
    }
    var ask = function () {
      if (done) return
      request(
        "ui/initialize",
        {
          protocolVersion: boot.protocolVersion,
          appInfo: { name: "Dezzi", version: boot.version },
          appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
        },
        HANDSHAKE_GIVE_UP_MS
      )
        .then(function (result) {
          if (done) return
          stop()
          var caps = result.hostCapabilities && typeof result.hostCapabilities === "object" ? result.hostCapabilities : {}
          state.hostInfo = result.hostInfo || null
          state.can = {
            message: Boolean(caps.message),
            context: Boolean(caps.updateModelContext),
            openLink: Boolean(caps.openLinks),
            tools: Boolean(caps.serverTools),
          }
          mergeContext(result.hostContext)
          state.hostConn = "connected"
          notify("ui/notifications/initialized")
          plan()
          // A view opened without a call, or whose stored result is older than
          // this document, asks for what is running now.
          setTimeout(refresh, 1500)
        })
        .catch(function (error) {
          // A host that answered no will not answer yes to the same question.
          if (error.code !== "timeout") fail()
        })
    }
    handshakeTimers = HANDSHAKE_AT.map(function (at) {
      return setTimeout(ask, at)
    })
    handshakeTimers.push(setTimeout(fail, HANDSHAKE_GIVE_UP_MS))
  }

  /**
   * Asks the server what is running now, when nothing recent says. A stored
   * result replays the day it was made, and a host may keep this document.
   */
  function refresh() {
    if (!state.can.tools) return
    if (state.hasResult && Date.now() - (state.directory.at || 0) < 60000) return
    request("tools/call", { name: boot.tool, arguments: {} }, 8000)
      .then(function (result) {
        var data = result && result.structuredContent
        if (!data || typeof data !== "object") return
        takeDirectory(data.directory)
        plan()
      })
      .catch(function () {})
  }

  var scrollTimers = typeof WeakMap === "function" ? new WeakMap() : null
  doc.addEventListener("scroll", function (event) {
    var target = event.target === doc ? root : event.target
    if (!target || typeof target.setAttribute !== "function") return
    target.setAttribute("data-scrolling", "")
    if (scrollTimers) {
      clearTimeout(scrollTimers.get(target))
      scrollTimers.set(target, setTimeout(function () { target.removeAttribute("data-scrolling") }, 700))
    }
  }, { capture: true, passive: true })

  connect()
}

/** JSON that cannot close the script element it is written into. */
function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
}

let tokensModule = null

/**
 * The chrome's tokens, from the bundle the start screen reads too. Loaded on
 * the first read, not with this module, so the endpoint's own suites run on a
 * checkout that has not been built.
 */
async function chromeTokens() {
  if (tokensModule) return tokensModule
  try {
    ;({ tokens: tokensModule } = await import("../dist/tokens.mjs"))
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error
    throw new Error("dezzi: the token bundle is missing — run `npm run build` in the package")
  }
  return tokensModule
}

/**
 * The block's stylesheet. The host's own variables come first where the spec
 * names one, so the block sits in the agent's window without a seam; the
 * chrome's tokens are the fallback, and the action is always Dezzi's.
 */
function viewStyle({ color, font, type, radius, cornerShape, ease, duration }) {
  return `
:root {
  color-scheme: dark;
  --ground: var(--color-background-primary, ${color.bg});
  --ink: var(--color-text-primary, ${color.text});
  --ink-dim: var(--color-text-secondary, ${color.textDim});
  --scrollbar-thumb: ${color.scrollbarThumb};
  --scrollbar-thumb-hover: ${color.scrollbarThumbHover};
  --face: var(--font-sans, ${font.ui});
}
:root[data-theme="light"] {
  color-scheme: light;
  --scrollbar-thumb: color-mix(in srgb, #0c1014 26%, transparent);
  --scrollbar-thumb-hover: color-mix(in srgb, #0c1014 45%, transparent);
}
*::-webkit-scrollbar, html::-webkit-scrollbar { width: 12px; height: 12px; background: transparent; }
*::-webkit-scrollbar-track, *::-webkit-scrollbar-track-piece, *::-webkit-scrollbar-corner,
html::-webkit-scrollbar-track, html::-webkit-scrollbar-track-piece, html::-webkit-scrollbar-corner { background: transparent; }
*::-webkit-scrollbar-thumb, html::-webkit-scrollbar-thumb { background-color: transparent; border: 3px solid transparent; background-clip: padding-box; border-radius: ${radius.sm}; corner-shape: round; }
@media (hover: hover) and (pointer: fine) { *:not(html):hover::-webkit-scrollbar-thumb { background-color: var(--scrollbar-thumb); } }
[data-scrolling]::-webkit-scrollbar-thumb, html[data-scrolling]::-webkit-scrollbar-thumb { background-color: var(--scrollbar-thumb); }
*::-webkit-scrollbar-thumb:hover, html::-webkit-scrollbar-thumb:hover { background-color: var(--scrollbar-thumb-hover); }
*, *::before, *::after { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  overflow: hidden;
  background: var(--ground);
  color: var(--ink);
  font: ${type.weightBody} 14px/1.5 var(--face);
  -webkit-font-smoothing: antialiased;
}
#editor { display: block; width: 100%; height: 100%; border: 0; background: var(--ground); }
#editor[hidden], #block[hidden], #block-body[hidden], #block-action[hidden] { display: none; }
#block {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  max-width: ${type.measure};
  padding: 20px;
}
#block-title {
  margin: 0;
  font-size: 16px;
  line-height: 1.375;
  font-weight: ${type.weightTitle};
  letter-spacing: ${type.trackingTitle};
  text-wrap: balance;
  overflow-wrap: anywhere;
}
#block-body { margin: 0; color: var(--ink-dim); text-wrap: pretty; overflow-wrap: anywhere; }
#block-action {
  height: 36px;
  margin-top: 8px;
  padding: 0 16px;
  border: 0;
  border-radius: ${radius.lg};
  corner-shape: ${cornerShape};
  background: ${color.accentSurfaceText};
  color: ${color.onAccent};
  font: ${type.weightValue} 14px/1 var(--face);
  cursor: pointer;
  transition: background-color ${duration.hover} ${ease};
}
@media (hover: hover) and (pointer: fine) {
  #block-action:hover { background: ${color.accentSurfaceTextHover}; }
}
#block-action:focus-visible { outline: 2px solid ${color.accent}; outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  #block-action { transition: none; }
}
`
}

/**
 * The document for one read of the resource.
 *
 * @param {object} options
 * @param {string|null} options.ticket   what the editor checks before it talks (`app-ticket.mjs`)
 * @param {object} options.directory     the editors running now (`editor-directory.mjs`)
 * @param {string} options.version       this package's version, for the host's logs
 * @param {string} options.tool          the tool the view calls to ask what is running
 */
export async function appViewDocument({ ticket, directory, version, tool }) {
  const style = viewStyle(await chromeTokens())
  const boot = { ticket, directory, version, tool, protocolVersion: APP_PROTOCOL_VERSION, messages: HOST_MESSAGES }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Dezzi</title>
<style>${style}</style>
</head>
<body>
<iframe id="editor" title="Dezzi editor" allow="clipboard-write; fullscreen" hidden></iframe>
<main id="block" hidden>
<h1 id="block-title"></h1>
<p id="block-body"></p>
<button id="block-action" type="button" hidden></button>
</main>
<script>(${dezziView.toString()})(${scriptJson(boot)})</script>
</body>
</html>
`
}

/** The view's script source, for the suite that checks it cannot end its own element. */
export function appViewScript() {
  return dezziView.toString()
}
