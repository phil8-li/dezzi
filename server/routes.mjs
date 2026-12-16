/**
 * Design-editor HTTP routes, mounted in front of the host app by the dev proxy.
 *
 * Everything sits under one configured prefix so the proxy can hand off with a
 * single check, and every route is loopback-only: this process writes project
 * files, so a page on another origin must never be able to reach it. `handle`
 * applies both guards before any route runs — the loopback check, and the
 * JSON content type on anything that changes state (`contentTypeRefusal`) — so
 * a new branch in `route` inherits them and adds neither.
 *
 * The prefix is the same value the browser reads as `apiBase` from the injected
 * config, so the two halves of the contract cannot drift apart.
 *
 * Every dependency a route needs is built once in `createDezziRoutes`
 * and handed to `route` as one `deps` object; a new one is a new key there.
 */

import path from "node:path"

import { isEditableSourcePath, resolveConfig } from "../config.mjs"
import { mergeEntries as mergeStorageEntries, readEntries as readStorageEntries } from "../runtime/app-storage.mjs"
import { httpError as badRequest } from "../runtime/http-error.mjs"
import { isLocalRequest } from "../runtime/loopback.mjs"
import { createHostState } from "./host-state.mjs"
import { contentTypeRefusal, readBody, sendJson } from "./http-json.mjs"

export { isLocalRequest }

/** Memoizes an async factory so a heavy route domain loads only when first hit. */
function lazy(load) {
  let pending = null
  return () => {
    if (!pending) {
      pending = Promise.resolve()
        .then(load)
        .catch((error) => {
          pending = null
          throw error
        })
    }
    return pending
  }
}

const MAX_BODY_BYTES = 1024 * 1024
/** The longest one POST /host/commands holds its caller: under a client's 60 s abort. */
const MAX_COMMAND_WAIT_MS = 58_000
// Option keys are `Component:line:step/step/…` — `elementKey()` joins up to six
// DOM steps with `/`, so the separator has to be legal or every real element is
// refused. The key is only ever an object key in one JSON file, never a path,
// so `/` cannot traverse; `..` is rejected anyway to keep the guard meaningful.
const KEY_PATTERN = /^[A-Za-z0-9_.:?@/-]{1,200}$/
const TRAVERSAL_PATTERN = /(^|\/)\.\.(\/|$)/
// A library id is a slug this server minted itself (`libraryId` in
// `library-sources.mjs`), so anything outside `[a-z0-9-]` is a client composing
// paths rather than echoing back an id it was handed.
const LIBRARY_ID_PATTERN = /^[a-z0-9-]{1,200}$/

/** The body as JSON, or null when there is none. */
async function readJsonBody(req) {
  const text = await readBody(req, MAX_BODY_BYTES)
  if (text.length === 0) return null
  try {
    return JSON.parse(text)
  } catch {
    throw badRequest("Request body is not valid JSON")
  }
}

function optionKey(segment) {
  let decoded
  try {
    decoded = decodeURIComponent(segment)
  } catch {
    return null
  }
  if (!KEY_PATTERN.test(decoded)) return null
  return TRAVERSAL_PATTERN.test(decoded) ? null : decoded
}

function libraryRouteId(segment) {
  let decoded
  try {
    decoded = decodeURIComponent(segment)
  } catch {
    throw badRequest("Invalid library id")
  }
  if (!LIBRARY_ID_PATTERN.test(decoded)) throw badRequest("Invalid library id")
  return decoded
}

/**
 * The Libraries tab's six verbs, grouped for the same reason the Angular pair
 * is: the id-bearing forms need two patterns plus an ordering rule between them,
 * and inlining that into `route` buries the rule where the next edit will step
 * on it.
 *
 * The rule: `/libraries/available` is a literal segment that also satisfies the
 * id pattern, so it has to be tested BEFORE the `<id>` forms or a scan answers
 * as a lookup for a library nobody added.
 *
 * Drawings have their own endpoint rather than riding along in `GET /libraries`
 * because they are path data — the reason `server/icon-set.mjs` serves the
 * host's own set on request instead of shipping it in the prelude. The panel
 * lists libraries on every refresh and opens the icon picker almost never.
 *
 * Path safety lives in the store, not here. The loopback guard `handle` applies
 * says the request came from this machine; it says nothing about whether the
 * `path` in the body is one this process may read, and only the store knows
 * where the project root is. The same applies to the `url` a POST may carry
 * instead of a `path`: whether it is a fetchable web address is the store's
 * question, and a second opinion here is one more thing to keep in step.
 *
 * The bodies are passed through whole for that reason. A POST is `{ path }` or
 * `{ url }`, and a PATCH is any of `{ enabled }`, `{ name }` or
 * `{ refresh: true }` — this layer checks only that it was handed an object,
 * because every rule about what is IN that object lives one module down.
 */
async function libraryRoutes({ getLibraries, getAuth, getSignin, getLibraryUrl }, rest, req, res, url) {
  const readBody = () => readJsonBody(req)
  if (rest !== "/libraries" && !rest.startsWith("/libraries/")) return null

  if (rest === "/libraries" && req.method === "GET") {
    const libraries = await getLibraries()
    return sendJson(res, 200, await libraries.list())
  }

  if (rest === "/libraries" && req.method === "POST") {
    const [libraries, body] = await Promise.all([getLibraries(), readBody()])
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw badRequest("Adding a library needs a path inside the project, or a url")
    }
    return sendJson(res, 200, await libraries.add(body))
  }

  // Before the `<id>` patterns, on purpose. See the header comment.
  if (rest === "/libraries/available" && req.method === "GET") {
    const libraries = await getLibraries()
    return sendJson(res, 200, await libraries.discover())
  }

  if (rest === "/libraries/auth/signin" && req.method === "POST") {
    const [{ signin, completeSignIn }, auth, fetchLibraryUrl, body] = await Promise.all([
      getSignin(),
      getAuth(),
      getLibraryUrl(),
      readBody(),
    ])
    const target = String(body?.url ?? "").trim()
    if (!target) throw badRequest("Signing in needs the url that was refused")

    const controller = new AbortController()
    res.on("close", () => {
      if (!res.writableEnded) controller.abort()
    })
    const outcome = await completeSignIn(
      { signin, probe: fetchLibraryUrl, save: (entry) => auth.saveCredential(entry) },
      target,
      { signal: controller.signal }
    )
    if (outcome.code === "cancelled") return
    return sendJson(
      res,
      200,
      outcome.ok
        ? outcome
        : { ok: false, code: outcome.code, reason: outcome.reason, budgetMs: outcome.budgetMs }
    )
  }

  /** Whether this machine can open a sign-in window at all, for the panel's offer. */
  if (rest === "/libraries/auth/signin" && req.method === "GET") {
    const { signin } = await getSignin()
    return sendJson(res, 200, await signin.status())
  }

  if (rest === "/libraries/auth") {
    if (req.method === "GET") {
      const auth = await getAuth()
      return sendJson(res, 200, { origins: await auth.listOrigins() })
    }

    if (req.method === "POST") {
      const [auth, fetchLibraryUrl, body] = await Promise.all([getAuth(), getLibraryUrl(), readBody()])
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw badRequest("Signing in needs a url, a scheme and a value")
      }
      const probe = await fetchLibraryUrl(String(body.url ?? ""), {
        credential: { scheme: body.scheme, value: body.value },
      })
      if (probe.sso) {
        throw badRequest(
          "The site refused that credential and still asked for sign-in. Check that it has not " +
            "expired, and that it belongs to this site."
        )
      }
      if (!probe.ok) {
        throw badRequest(
          `That credential did not get through: ${probe.error || `the site answered HTTP ${probe.status}`}`
        )
      }
      return sendJson(res, 200, await auth.saveCredential(body))
    }

    if (req.method === "DELETE") {
      const [auth, { signin }, body] = await Promise.all([getAuth(), getSignin(), readBody()])
      const origin = String(body?.origin ?? "").trim()
      if (!origin) throw badRequest("Forgetting a sign-in needs the origin it belongs to")
      const forgotten = await auth.forgetCredential(origin)
      void signin.forgetOrigin(origin).catch(() => {})
      return sendJson(res, 200, forgotten)
    }
  }

  const drawings = /^\/libraries\/([^/]+)\/icons$/.exec(rest)
  if (drawings && req.method === "GET") {
    const libraries = await getLibraries()
    return sendJson(res, 200, await libraries.icons(libraryRouteId(drawings[1])))
  }

  const keyed = /^\/libraries\/([^/]+)$/.exec(rest)
  if (keyed) {
    const id = libraryRouteId(keyed[1])

    if (req.method === "PATCH") {
      const [libraries, body] = await Promise.all([getLibraries(), readBody()])
      if (body !== null && (typeof body !== "object" || Array.isArray(body))) {
        throw badRequest("A library update needs an object")
      }
      return sendJson(res, 200, await libraries.update(id, body ?? {}))
    }
    if (req.method === "DELETE") {
      const libraries = await getLibraries()
      return sendJson(res, 200, await libraries.remove(id))
    }
  }

  throw badRequest(`No dezzi route for ${req.method} ${url.pathname}`, 404)
}

/**
 * The Audit's five verbs, grouped for the reason the library ones are: the
 * ignore pair shares a path and differs only by method, and a reader looking
 * for "what can the audit do" should find all of it in one place.
 *
 * `/lint/ignore` carries its ids in the body on DELETE as well as on POST. A
 * dismissal is a set of ids, a query string holding fifty of them is past what
 * a URL should be asked to carry, and the two halves of one toggle reading
 * their input from two different places is how they come to disagree about
 * what an empty request means.
 *
 * Nothing here validates a finding id: the store owns that, because only the
 * store knows what shape of id it minted, and a second opinion about it here
 * would be one more thing to keep in step.
 */
async function lintRoutes({ getLint }, rest, req, res, url) {
  const readBody = () => readJsonBody(req)
  if (rest !== "/lint" && !rest.startsWith("/lint/")) return null

  if (rest === "/lint/tools" && req.method === "GET") {
    const lint = await getLint()
    return sendJson(res, 200, await lint.tools())
  }

  if (rest === "/lint/run" && req.method === "POST") {
    const [lint, body] = await Promise.all([getLint(), readBody()])
    if (body !== null && (typeof body !== "object" || Array.isArray(body))) {
      throw badRequest("An audit run needs an object")
    }
    return sendJson(res, 200, await lint.run(body ?? {}))
  }

  if (rest === "/lint/fix" && req.method === "POST") {
    const [lint, body] = await Promise.all([getLint(), readBody()])
    return sendJson(res, 200, await lint.fix(body ?? {}))
  }

  if (rest === "/lint/ignore") {
    if (req.method === "GET") {
      const lint = await getLint()
      return sendJson(res, 200, await lint.ignored())
    }
    if (req.method === "POST") {
      const [lint, body] = await Promise.all([getLint(), readBody()])
      return sendJson(res, 200, await lint.ignore(body ?? {}))
    }
    if (req.method === "DELETE") {
      const [lint, body] = await Promise.all([getLint(), readBody()])
      return sendJson(res, 200, await lint.unignore(body ?? {}))
    }
  }

  throw badRequest(`No dezzi route for ${req.method} ${url.pathname}`, 404)
}

function controlTarget(searchParams) {
  const group = searchParams.get("group")?.trim() ?? ""
  const key = searchParams.get("key")?.trim() ?? ""
  if (!group || !key || group.length > 200 || key.length > 200) {
    throw badRequest("Control default needs a group and key")
  }
  return { group, key }
}

/**
 * The Angular verb, which exists because the vendored engine has no
 * equivalent for it.
 *
 * `/angular/source` answers "where is this element written". On React that
 * answer comes from a fiber walk in the browser; here the browser can only read
 * a component CLASS NAME off Angular's `ng` global, and turning that into a
 * file means reading the project, which only this side can do.
 */
async function angularRoutes({ getAngular, framework }, rest, req, res, url) {
  if (!rest.startsWith("/angular/")) return null
  if (framework !== "angular") {
    throw badRequest("This project is not an Angular host", 409)
  }

  if (rest === "/angular/source" && req.method === "GET") {
    const componentName = url.searchParams.get("component")?.trim() ?? ""
    if (!componentName) throw badRequest("Angular source lookup needs a component")
    let descriptor = null
    const raw = url.searchParams.get("target")
    if (raw) {
      try {
        descriptor = JSON.parse(raw)
      } catch {
        throw badRequest("Angular target descriptor is not valid JSON")
      }
    }
    const angular = await getAngular()
    return sendJson(res, 200, { source: await angular.resolveAsync(componentName, descriptor) })
  }

  throw badRequest(`No dezzi route for ${req.method} ${url.pathname}`, 404)
}

const RUN_ID = /^run_[a-z0-9]{1,20}_[a-f0-9]{1,20}$/
const REQUEST_ID = /^perm_\d{1,9}$/

/** A run id from a request, or a 404 refusal: nothing else reaches the agent control. */
function runIdOf(value) {
  if (typeof value !== "string" || !RUN_ID.test(value)) throw badRequest("No run with that id is known here.", 404)
  return value
}

/**
 * The runs Dezzi starts itself (contract 3.1, 3.4 to 3.7), answered by
 * whichever process holds this editor's runs (`agentControl()`). Each acts
 * only on runs of this editor's project folder. Returns null when no route
 * matched.
 */
async function agentRunRoutes(deps, rest, req, res, searchParams, projectRoot) {
  const controlFor = async () => (await deps.getAgentControl()).agentControl(projectRoot)
  if (rest === "/agent/agents" && req.method === "GET") {
    const control = await controlFor()
    const rawOptions = searchParams.get("options")
    const probeAgentId = typeof rawOptions === "string" && /^[a-z0-9_-]{1,40}$/i.test(rawOptions) ? rawOptions : null
    const [{ agents, projects, options }, connections] = await Promise.all([control.agentsAndProjects({ probeAgentId }), control.connections()])
    sendJson(res, 200, { agents, connections, projects, options })
    return true
  }
  if (rest === "/agent/agents" && req.method === "POST") {
    const [control, body] = await Promise.all([controlFor(), readJsonBody(req)])
    const valid =
      body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      Object.keys(body).every((key) => key === "id" || key === "connected") &&
      typeof body.id === "string" &&
      typeof body.connected === "boolean"
    if (!valid) throw badRequest("Choose an agent and whether it is connected.")
    const [status, payload] = await control.setConnected(body.id, body.connected)
    sendJson(res, status, payload)
    return true
  }
  if (rest === "/agent/run" && req.method === "GET") {
    const control = await controlFor()
    const id = searchParams.get("id")
    const view = typeof id === "string" && RUN_ID.test(id) ? await control.runLog(id) : null
    if (!view) {
      sendJson(res, 404, { error: "No run with that id is known here." })
      return true
    }
    sendJson(res, 200, { run: view })
    return true
  }
  if (rest === "/agent/run/stop" && req.method === "POST") {
    const [control, rawBody] = await Promise.all([controlFor(), readJsonBody(req)])
    const body = rawBody ?? {}
    if (typeof body.id !== "string" || !RUN_ID.test(body.id)) {
      sendJson(res, 200, { ok: false, message: "That run is not known here." })
      return true
    }
    sendJson(res, 200, await control.stop(body.id))
    return true
  }
  if (rest === "/agent/run/permission" && req.method === "POST") {
    const [control, rawBody] = await Promise.all([controlFor(), readJsonBody(req)])
    const body = rawBody ?? {}
    const optionId = body.optionId === null ? null : typeof body.optionId === "string" && body.optionId.length <= 200 ? body.optionId : undefined
    if (typeof body.id !== "string" || !RUN_ID.test(body.id) || typeof body.requestId !== "string" || !REQUEST_ID.test(body.requestId) || optionId === undefined) {
      sendJson(res, 200, { ok: false, message: "That question was already answered." })
      return true
    }
    sendJson(res, 200, await control.answer(body.id, body.requestId, optionId))
    return true
  }
  if (rest === "/agent/run/reply" && req.method === "POST") {
    const [control, rawBody] = await Promise.all([controlFor(), readJsonBody(req)])
    const body = rawBody ?? {}
    if (typeof body.id !== "string" || !RUN_ID.test(body.id) || typeof body.text !== "string") {
      sendJson(res, 200, { ok: false, message: "That run is not known here." })
      return true
    }
    // Far past the service's own limit, and past what the start screen reads:
    // refused here, so both placements answer alike.
    if (body.text.length > 8_000) {
      sendJson(res, 400, { ok: false, message: "Keep the answer under 2000 characters." })
      return true
    }
    const { status = 200, ...answer } = await control.reply(body.id, body.text)
    sendJson(res, status, answer)
    return true
  }
  if (rest === "/agent/run/undo" && req.method === "POST") {
    const [control, rawBody] = await Promise.all([controlFor(), readJsonBody(req)])
    const body = rawBody ?? {}
    const { status = 200, ...answer } = await control.undo(runIdOf(body.id), body.partial === true)
    sendJson(res, status, answer)
    return true
  }
  return null
}

async function route(deps, req, res, url) {
  const { prefix, mcpPort, host } = deps
  const { pathname, searchParams } = url
  const rest = pathname.slice(prefix.length)

  const handled = await angularRoutes(deps, rest, req, res, url)
  if (handled !== null) return handled

  const library = await libraryRoutes(deps, rest, req, res, url)
  if (library !== null) return library

  const audit = await lintRoutes(deps, rest, req, res, url)
  if (audit !== null) return audit

  if (rest === "/options" && req.method === "GET") {
    const { store } = await deps.getOptions()
    sendJson(res, 200, await store.readOptionSets())
    return
  }

  if (rest === "/control-default") {
    const { group, key } = controlTarget(searchParams)
    if (req.method === "GET") {
      const defaults = await deps.getDefaults()
      sendJson(res, 200, await defaults.read(group, key))
      return
    }
    if (req.method === "PUT") {
      const [defaults, body] = await Promise.all([deps.getDefaults(), readJsonBody(req)])
      if (!body || typeof body !== "object" || !("value" in body)) {
        throw badRequest("Control default PUT needs a value")
      }
      sendJson(res, 200, await defaults.write(group, key, body.value))
      return
    }
    if (req.method === "DELETE") {
      const defaults = await deps.getDefaults()
      sendJson(res, 200, await defaults.remove(group, key))
      return
    }
  }

  const keyed = /^\/options\/([^/]+)$/.exec(rest)
  if (keyed) {
    const key = optionKey(keyed[1])
    if (!key) throw badRequest("Invalid option key")

    if (req.method === "PUT") {
      const [{ store, normalizeOptionSet }, body] = await Promise.all([deps.getOptions(), readJsonBody(req)])
      const set = normalizeOptionSet(body, key)
      if (!set) throw badRequest("Invalid option set")
      sendJson(res, 200, await store.writeOptionSet(set))
      return
    }
    if (req.method === "DELETE") {
      const { store } = await deps.getOptions()
      sendJson(res, 200, { ok: await store.deleteOptionSet(key) })
      return
    }
  }

  if (rest === "/icons" && req.method === "GET") {
    const icons = await deps.getIcons()
    sendJson(res, 200, icons.read())
    return
  }

  if (rest === "/variants" && req.method === "GET") {
    const variants = await deps.getVariants()
    sendJson(res, 200, variants.read(searchParams.get("file") ?? ""))
    return
  }

  if (rest === "/pages" && req.method === "GET") {
    const pages = await deps.getPages()
    sendJson(res, 200, await pages.read())
    return
  }

  if (rest === "/source/locate" && req.method === "POST") {
    if (deps.framework !== "react") throw badRequest("This project is not a React host", 409)
    const [locator, body] = await Promise.all([deps.getLocator(), readJsonBody(req)])
    sendJson(res, 200, await locator.locate(body ?? {}))
    return
  }

  if (rest === "/component/usage" && req.method === "GET") {
    const usage = await deps.getUsage()
    const found = await usage.read(searchParams.get("name") ?? "", searchParams.get("definedIn") ?? "")
    sendJson(res, 200, found)
    return
  }

  if (rest === "/mcp/status" && req.method === "GET") {
    const { mcpControl } = await deps.getMcpControl()
    sendJson(res, 200, await mcpControl().status(mcpPort))
    return
  }

  // "Stay on between apps": move the endpoint to the start screen, or back.
  if (rest === "/mcp/stay" && req.method === "POST") {
    const [{ mcpControl }, body] = await Promise.all([deps.getMcpControl(), readJsonBody(req)])
    await mcpControl().setStay((body ?? {}).on === true)
    sendJson(res, 200, await mcpControl().status(mcpPort))
    return
  }

  if (rest === "/apps" && req.method === "GET") {
    const apps = await deps.getApps()
    sendJson(res, 200, await apps.list())
    return
  }

  // Where this app's page is, so a switch back to it lands there from any
  // surface. See runtime/last-pages.mjs.
  if (rest === "/apps/page" && req.method === "POST") {
    const [apps, body] = await Promise.all([deps.getApps(), readJsonBody(req)])
    sendJson(res, 200, apps.rememberPage(body ?? {}))
    return
  }

  if (rest === "/apps/switch" && req.method === "POST") {
    const [apps, body] = await Promise.all([deps.getApps(), readJsonBody(req)])
    sendJson(res, 200, await apps.switchTo(body ?? {}))
    return
  }

  // The editor a switch started runs beside this one, so the page polls here
  // until it is ready and then goes to it.
  if (rest === "/apps/started" && req.method === "GET") {
    const apps = await deps.getApps()
    sendJson(res, 200, await apps.started(url.searchParams.get("id")))
    return
  }

  // The editor's notes and ledger, kept for the machine rather than for one
  // browser origin. See runtime/app-storage.mjs. Its POST, like every other,
  // has already passed the JSON content-type rule in `handle`.
  if (rest === "/storage" && req.method === "GET") {
    sendJson(res, 200, { entries: readStorageEntries() })
    return
  }

  if (rest === "/storage" && req.method === "POST") {
    const body = await readJsonBody(req)
    if (!body || !Array.isArray(body.entries)) throw badRequest("Storage POST needs entries")
    sendJson(res, 200, { ok: true, ...mergeStorageEntries(body.entries) })
    return
  }

  if (rest === "/agent" && req.method === "POST") {
    const [agent, body] = await Promise.all([deps.getAgent(), readJsonBody(req)])
    sendJson(res, 200, await agent.runAgent(body ?? {}))
    return
  }

  const run = await agentRunRoutes(deps, rest, req, res, searchParams, deps.projectRoot)
  if (run !== null) return run

  if (rest === "/changes" && req.method === "GET") {
    const [{ CHANGE_IDS_REFUSAL, parseChangeIds }, { mcpControl }] = await Promise.all([
      deps.getHandoff(),
      deps.getMcpControl(),
    ])
    const ids = parseChangeIds(searchParams.get("ids"))
    if (!ids) throw badRequest(CHANGE_IDS_REFUSAL)
    sendJson(res, 200, { changes: await mcpControl().changes(ids) })
    return
  }

  if (rest === "/host/attach" && req.method === "POST") {
    const [{ verifyTicket }, body] = await Promise.all([deps.getAppTicket(), readJsonBody(req)])
    if (!verifyTicket((body ?? {}).ticket)) {
      throw badRequest("That panel’s ticket is not one this Dezzi issued.", 403)
    }
    sendJson(res, 200, { ok: true })
    return
  }

  // What the page says is selected, for `get_selection`. Written by the page,
  // read by whichever process serves MCP. See server/host-state.mjs.
  if (rest === "/host/state" && req.method === "GET") {
    sendJson(res, 200, { state: host.read() })
    return
  }

  if (rest === "/host/state" && req.method === "POST") {
    host.write(await readJsonBody(req))
    sendJson(res, 200, { ok: true })
    return
  }

  /*
   * Commands from an outside agent to this page (server/host-state.mjs). The
   * page long-polls GET while an agent is attached and answers each command
   * it ran; the MCP endpoint, in this process or the start screen, POSTs a
   * command and waits for that answer. `wait` is capped by the store.
   */
  if (rest === "/host/commands" && req.method === "GET") {
    const wait = Number(searchParams.get("wait"))
    const closed = new AbortController()
    res.once("close", () => closed.abort())
    const commands = await host.poll(Number.isFinite(wait) && wait >= 0 ? wait : undefined, closed.signal)
    if (!res.writableEnded && !closed.signal.aborted) sendJson(res, 200, { commands })
    return
  }

  if (rest === "/host/commands/answer" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {}
    sendJson(res, 200, { ok: host.answer(body.id, body.result) })
    return
  }

  // `{ command, waitMs }` queues one and waits; `{ wait: id, waitMs }` waits
  // again for one queued earlier (a proposal outlives one tool call).
  if (rest === "/host/commands" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {}
    const waitMs = Math.min(Math.max(Number(body.waitMs) || 0, 0), MAX_COMMAND_WAIT_MS)
    const id = typeof body.wait === "string" ? body.wait : host.enqueue(body.command)
    if (!id) throw badRequest("A command needs a kind, and fits in 32 KB.")
    const controller = new AbortController()
    const abort = () => controller.abort()
    req.once("aborted", abort)
    res.once("close", abort)
    try {
      const result = await host.waitFor(id, waitMs, controller.signal)
      if (res.writableEnded || res.destroyed || controller.signal.aborted) return
      sendJson(res, 200, { ok: true, id, answered: result !== null, result, listening: host.pageListening() })
    } finally {
      req.off("aborted", abort)
      res.off("close", abort)
    }
    return
  }

  throw badRequest(`No dezzi route for ${req.method} ${pathname}`, 404)
}

/**
 * The control-default writer, or one that refuses every request with the
 * reason it could not be built.
 *
 * A `controls.leva.sourceDefaults` path outside the editable roots used to
 * throw here, and the launcher read the throw as "routes unavailable": one
 * bad config key took `/agent`, `/mcp/status`, `/storage` and every other
 * route down with it. It now costs only the route it configures.
 */
function checkControlDefaultsPath(config) {
  const target = config.controls?.leva?.sourceDefaults ?? null
  if (!target) return null
  const file = path.resolve(config.projectRoot, target.file)
  const relative = path.relative(config.projectRoot, file)
  if (relative.startsWith("..") || path.isAbsolute(relative) || !isEditableSourcePath(config, file, relative)) {
    const reason = "Source-backed control defaults are off: Configured control-default file is outside editable source roots"
    console.warn(`[dezzi] ${reason}`)
    const refuse = async () => {
      throw badRequest(reason, 403)
    }
    return { configured: false, read: refuse, write: refuse, remove: refuse }
  }
  return null
}

async function controlDefaultsFor(config) {
  const { createControlDefaults, refusingControlDefaults } = await import("./control-defaults.mjs")
  try {
    return createControlDefaults(config)
  } catch (error) {
    const reason = `Source-backed control defaults are off: ${error?.message ?? "the configured file could not be used"}`
    console.warn(`[dezzi] ${reason}`)
    return refusingControlDefaults(reason, Number(error?.statusCode) || 500)
  }
}

/**
 * `config` is the resolved object from `config.mjs`; defaults apply without it.
 * `overrides` replaces a dependency for a suite (today only `signin`, whose
 * real one opens a browser).
 */
export function createDezziRoutes(config = resolveConfig(), overrides = {}) {
  const prefix = config.apiPrefix
  const badDefaults = checkControlDefaultsPath(config)
  const getOptions = lazy(async () => {
    const { createOptionsStore, normalizeOptionSet } = await import("./options-store.mjs")
    return { store: createOptionsStore({ stateDir: config.stateDir }), normalizeOptionSet }
  })
  const getDefaults = badDefaults ? async () => badDefaults : lazy(() => controlDefaultsFor(config))
  const getAgent = lazy(async () => (await import("./agent.mjs")).createAgent(config))
  const getIcons = lazy(async () => (await import("./icon-set.mjs")).createIconSet(config))
  const getAuth = lazy(async () => (await import("./library-auth.mjs")).createAuthStore(config))
  const getSignin = lazy(async () => {
    const { completeSignIn, createBrowserSignIn } = await import("./library-signin.mjs")
    return { signin: overrides.signin ?? createBrowserSignIn(config), completeSignIn }
  })
  const getLibraryUrl = lazy(async () => (await import("./library-url.mjs")).fetchLibraryUrl)
  const getLibraries = lazy(async () => {
    const [{ createLibraryStore }, auth] = await Promise.all([import("./libraries.mjs"), getAuth()])
    return createLibraryStore(config, { fetchCommand: config.libraries?.fetchCommand ?? [] }, auth)
  })
  const getLint = lazy(async () => {
    const [{ createDesignLint }, libraries] = await Promise.all([import("./design-lint.mjs"), getLibraries()])
    return createDesignLint(config, { libraries, watch: true })
  })
  const getVariants = lazy(async () => (await import("./variants.mjs")).createVariantCatalog(config))
  const getPages = lazy(async () => (await import("./pages.mjs")).createPageCatalog(config, { watch: true }))
  const getUsage = lazy(async () => (await import("./component-usage.mjs")).createComponentUsage(config, { watch: true }))
  const getApps = lazy(async () => (await import("./apps.mjs")).createAppSwitcher())
  const getAngular = lazy(async () => (await import("./angular-source.mjs")).createAngularSource(config))
  const getLocator = lazy(async () => (await import("./source-locate.mjs")).createSourceLocator(config))
  const getAgentControl = lazy(() => import("./agent-control.mjs"))
  const getMcpControl = lazy(() => import("./mcp-control.mjs"))
  const getHandoff = lazy(() => import("./handoff.mjs"))
  const getAppTicket = lazy(() => import("./app-ticket.mjs"))
  const framework = config.host?.framework ?? "react"
  const deps = {
    getOptions,
    getDefaults,
    getAgent,
    getIcons,
    getLibraries,
    getAuth,
    getSignin,
    getLibraryUrl,
    getLint,
    getVariants,
    getPages,
    getUsage,
    getApps,
    getAngular,
    getLocator,
    getAgentControl,
    getMcpControl,
    getHandoff,
    getAppTicket,
    framework,
    prefix,
    // Whose runs this editor's run routes may name; never read from a request.
    projectRoot: config.projectRoot,
    mcpPort: config.ports?.mcp ?? null,
    // Per route table, not per process: two suites building routes for two
    // projects must not read each other's selection.
    host: overrides.host ?? createHostState(),
  }

  return {
    prefix,

    /** Returns true when this handler owns the request. */
    handle(req, res) {
      let url
      try {
        url = new URL(req.url ?? "/", "http://localhost")
      } catch {
        sendJson(res, 400, { ok: false, message: "Invalid request URL" })
        return true
      }
      const { pathname } = url
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false

      if (!isLocalRequest(req)) {
        sendJson(res, 403, { ok: false, message: "Dezzi routes are loopback-only" })
        return true
      }

      // Before any route reads a body. See `contentTypeRefusal`.
      const refused = contentTypeRefusal(req)
      if (refused) {
        sendJson(res, 415, { ok: false, message: refused })
        return true
      }

      route(deps, req, res, url).catch((error) => {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, Number(error?.statusCode) || 500, {
          ok: false,
          message: error?.message ?? "Dezzi route failed",
          // A refused add carries the sign-in challenge that would unblock it:
          // which wall, which origin, and the audience an identity token needs.
          // Dropping it here would leave the panel with a sentence and no way
          // to act on it, which is the whole thing the challenge exists for.
          ...(error?.auth ? { auth: error.auth } : {}),
        })
      })

      return true
    },
  }
}
