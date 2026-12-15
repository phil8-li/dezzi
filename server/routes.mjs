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

import { resolveConfig } from "../config.mjs"
import { httpError as badRequest } from "../runtime/http-error.mjs"
import { isLocalRequest } from "../runtime/loopback.mjs"
import { mergeEntries as mergeStorageEntries, readEntries as readStorageEntries } from "../runtime/app-storage.mjs"
import { createAgent } from "./agent.mjs"
import { createAngularSource } from "./angular-source.mjs"
import { verifyTicket } from "./app-ticket.mjs"
import { createAppSwitcher } from "./apps.mjs"
import { createComponentUsage } from "./component-usage.mjs"
import { createControlDefaults, refusingControlDefaults } from "./control-defaults.mjs"
import { createDesignLint } from "./design-lint.mjs"
import { createHostState } from "./host-state.mjs"
import { contentTypeRefusal, readBody, sendJson } from "./http-json.mjs"
import { createIconSet } from "./icon-set.mjs"
import { createAuthStore } from "./library-auth.mjs"
import { completeSignIn, createBrowserSignIn } from "./library-signin.mjs"
import { createLibraryStore } from "./libraries.mjs"
import { fetchLibraryUrl } from "./library-url.mjs"
import { agentControl } from "./agent-control.mjs"
import { CHANGE_IDS_REFUSAL, parseChangeIds } from "./handoff.mjs"
import { mcpControl } from "./mcp-control.mjs"
import { createOptionsStore, normalizeOptionSet } from "./options-store.mjs"
import { createPageCatalog } from "./pages.mjs"
import { createSourceLocator } from "./source-locate.mjs"
import { createVariantCatalog } from "./variants.mjs"

export { isLocalRequest }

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
function libraryRoutes({ libraries, auth, signin }, rest, req, res, url) {
  const readBody = () => readJsonBody(req)
  if (rest !== "/libraries" && !rest.startsWith("/libraries/")) return null

  if (rest === "/libraries" && req.method === "GET") {
    return libraries.list().then((payload) => sendJson(res, 200, payload))
  }

  if (rest === "/libraries" && req.method === "POST") {
    return readBody().then(async (body) => {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw badRequest("Adding a library needs a path inside the project, or a url")
      }
      sendJson(res, 200, await libraries.add(body))
    })
  }

  // Before the `<id>` patterns, on purpose. See the header comment.
  if (rest === "/libraries/available" && req.method === "GET") {
    return libraries.discover().then((payload) => sendJson(res, 200, payload))
  }

  /*
   * Signing in by opening the SITE'S OWN sign-in, which is the path a designer
   * should ever see.
   *
   * `POST /libraries/auth` below takes a credential the designer went and found
   * — a bearer token, a cookie out of dev tools. That route still exists, for
   * the sites this one cannot open, but it is not the offer any more: nobody
   * building a component list should have to learn what an audience is or how
   * their company mints an identity token. Here the editor opens the wall in a
   * browser window, the provider runs the sign-in it always runs, and the
   * session that produces is captured on the designer's behalf.
   *
   * It ends in exactly the same place as the paste — verified against the live
   * URL, then stored — because the invariant that makes the panel trustworthy
   * is that a stored credential has been seen to work, and how it was obtained
   * does not change that.
   */
  if (rest === "/libraries/auth/signin" && req.method === "POST") {
    return readBody().then(async (body) => {
      const target = String(body?.url ?? "").trim()
      if (!target) throw badRequest("Signing in needs the url that was refused")

      // The caller closes the request when it cancels or unloads (Cancel, the
      // panel's deadline, a closed tab; closing the Libraries panel keeps it
      // open), and the window it opened should not wait for nobody.
      const controller = new AbortController()
      res.on("close", () => {
        if (!res.writableEnded) controller.abort()
      })
      /*
       * `completeSignIn` runs the window, verifies the captured session against
       * the live URL inside the run's own `verifying` phase, and stores it only
       * if the wall opened: a verify still in flight when the person pressed
       * Cancel is dropped, not stored behind their back. `cancelled` means the
       * request is already gone, so there is nobody to answer.
       */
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
    })
  }

  /** Whether this machine can open a sign-in window at all, for the panel's offer. */
  if (rest === "/libraries/auth/signin" && req.method === "GET") {
    return signin.status().then((status) => sendJson(res, 200, status))
  }

  /*
   * The credential a designer went and found, for the sites the window above
   * cannot open, and the reason it is three verbs on one path.
   *
   * A credential belongs to an ORIGIN, not to a library: two deep links into
   * one Storybook are two libraries and one sign-in, and signing in for the
   * second after adding the first must not mean holding the same token twice.
   * So the resource here is the origin, and libraries merely benefit.
   *
   * Also before the `<id>` patterns — `auth` is a legal library id shape, and
   * `/libraries/auth` would otherwise be read as a library called "auth".
   */
  if (rest === "/libraries/auth") {
    if (req.method === "GET") {
      return auth.listOrigins().then((origins) => sendJson(res, 200, { origins }))
    }

    if (req.method === "POST") {
      return readBody().then(async (body) => {
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw badRequest("Signing in needs a url, a scheme and a value")
        }
        /*
         * VERIFIED BEFORE IT IS STORED, and this is the line that makes the
         * whole flow trustworthy.
         *
         * A credential that does not work, stored anyway, produces a panel
         * that says the designer is signed in to an origin whose libraries
         * still refuse to load — and they will then look for the fault
         * anywhere except the token they just pasted. So the wall has to
         * actually open, here, before anything touches the disk.
         */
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
        sendJson(res, 200, await auth.saveCredential(body))
      })
    }

    if (req.method === "DELETE") {
      // The origin rides in the body rather than the path, the way
      // `/lint/ignore` carries its ids: an origin contains slashes and a colon,
      // and a path segment holding an encoded URL is a thing two layers then
      // have to agree about how to unescape.
      return readBody().then(async (body) => {
        const origin = String(body?.origin ?? "").trim()
        if (!origin) throw badRequest("Forgetting a sign-in needs the origin it belongs to")
        const forgotten = await auth.forgetCredential(origin)
        /*
         * And the session in the browser profile, which is the half that makes
         * the promise true.
         *
         * Not awaited into the answer's success: the credential is already
         * gone, which is what the panel reports and what stops the libraries
         * loading. If the browser cannot be opened to finish the job, the right
         * outcome is a forget that happened rather than an error about a
         * cleanup step the designer never asked about by name.
         */
        void signin.forgetOrigin(origin).catch(() => {})
        sendJson(res, 200, forgotten)
      })
    }
  }

  const drawings = /^\/libraries\/([^/]+)\/icons$/.exec(rest)
  if (drawings && req.method === "GET") {
    return libraries
      .icons(libraryRouteId(drawings[1]))
      .then((payload) => sendJson(res, 200, payload))
  }

  const keyed = /^\/libraries\/([^/]+)$/.exec(rest)
  if (keyed) {
    const id = libraryRouteId(keyed[1])

    if (req.method === "PATCH") {
      return readBody().then(async (body) => {
        if (body !== null && (typeof body !== "object" || Array.isArray(body))) {
          throw badRequest("A library update needs an object")
        }
        sendJson(res, 200, await libraries.update(id, body ?? {}))
      })
    }
    if (req.method === "DELETE") {
      return libraries.remove(id).then((payload) => sendJson(res, 200, payload))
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
function lintRoutes({ lint }, rest, req, res, url) {
  const readBody = () => readJsonBody(req)
  if (rest !== "/lint" && !rest.startsWith("/lint/")) return null

  if (rest === "/lint/tools" && req.method === "GET") {
    return lint.tools().then((payload) => sendJson(res, 200, payload))
  }

  if (rest === "/lint/run" && req.method === "POST") {
    return readBody().then(async (body) => {
      if (body !== null && (typeof body !== "object" || Array.isArray(body))) {
        throw badRequest("An audit run needs an object")
      }
      sendJson(res, 200, await lint.run(body ?? {}))
    })
  }

  if (rest === "/lint/fix" && req.method === "POST") {
    return readBody().then(async (body) => sendJson(res, 200, await lint.fix(body ?? {})))
  }

  if (rest === "/lint/ignore") {
    if (req.method === "GET") {
      return lint.ignored().then((payload) => sendJson(res, 200, payload))
    }
    if (req.method === "POST") {
      return readBody().then(async (body) => sendJson(res, 200, await lint.ignore(body ?? {})))
    }
    if (req.method === "DELETE") {
      return readBody().then(async (body) => sendJson(res, 200, await lint.unignore(body ?? {})))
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
function angularRoutes({ angular, framework }, rest, req, res, url) {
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
    return sendJson(res, 200, { source: angular.resolve(componentName, descriptor) })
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
async function agentRunRoutes(rest, req, res, searchParams, projectRoot) {
  const control = agentControl(projectRoot)
  if (rest === "/agent/agents" && req.method === "GET") {
    const rawOptions = searchParams.get("options")
    const probeAgentId = typeof rawOptions === "string" && /^[a-z0-9_-]{1,40}$/i.test(rawOptions) ? rawOptions : null
    const [{ agents, projects, options }, connections] = await Promise.all([control.agentsAndProjects({ probeAgentId }), control.connections()])
    sendJson(res, 200, { agents, connections, projects, options })
    return true
  }
  if (rest === "/agent/agents" && req.method === "POST") {
    const body = await readJsonBody(req)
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
    const body = (await readJsonBody(req)) ?? {}
    if (typeof body.id !== "string" || !RUN_ID.test(body.id)) {
      sendJson(res, 200, { ok: false, message: "That run is not known here." })
      return true
    }
    sendJson(res, 200, await control.stop(body.id))
    return true
  }
  if (rest === "/agent/run/permission" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {}
    const optionId = body.optionId === null ? null : typeof body.optionId === "string" && body.optionId.length <= 200 ? body.optionId : undefined
    if (typeof body.id !== "string" || !RUN_ID.test(body.id) || typeof body.requestId !== "string" || !REQUEST_ID.test(body.requestId) || optionId === undefined) {
      sendJson(res, 200, { ok: false, message: "That question was already answered." })
      return true
    }
    sendJson(res, 200, await control.answer(body.id, body.requestId, optionId))
    return true
  }
  if (rest === "/agent/run/reply" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {}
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
    const body = (await readJsonBody(req)) ?? {}
    const { status = 200, ...answer } = await control.undo(runIdOf(body.id), body.partial === true)
    sendJson(res, status, answer)
    return true
  }
  return null
}

async function route(deps, req, res, url) {
  const { store, defaults, agent, icons, variants, pages, usage, apps, prefix, mcpPort, host } = deps
  const { pathname, searchParams } = url
  const rest = pathname.slice(prefix.length)

  const handled = angularRoutes(deps, rest, req, res, url)
  if (handled !== null) return handled

  const library = libraryRoutes(deps, rest, req, res, url)
  if (library !== null) return library

  const audit = lintRoutes(deps, rest, req, res, url)
  if (audit !== null) return audit

  if (rest === "/options" && req.method === "GET") {
    sendJson(res, 200, await store.readOptionSets())
    return
  }

  if (rest === "/control-default") {
    const { group, key } = controlTarget(searchParams)
    if (req.method === "GET") {
      sendJson(res, 200, await defaults.read(group, key))
      return
    }
    if (req.method === "PUT") {
      const body = await readJsonBody(req)
      if (!body || typeof body !== "object" || !("value" in body)) {
        throw badRequest("Control default PUT needs a value")
      }
      sendJson(res, 200, await defaults.write(group, key, body.value))
      return
    }
    if (req.method === "DELETE") {
      sendJson(res, 200, await defaults.remove(group, key))
      return
    }
  }

  const keyed = /^\/options\/([^/]+)$/.exec(rest)
  if (keyed) {
    const key = optionKey(keyed[1])
    if (!key) throw badRequest("Invalid option key")

    if (req.method === "PUT") {
      const set = normalizeOptionSet(await readJsonBody(req), key)
      if (!set) throw badRequest("Invalid option set")
      sendJson(res, 200, await store.writeOptionSet(set))
      return
    }
    if (req.method === "DELETE") {
      sendJson(res, 200, { ok: await store.deleteOptionSet(key) })
      return
    }
  }

  if (rest === "/icons" && req.method === "GET") {
    sendJson(res, 200, icons.read())
    return
  }

  // The variant axes a component declares. Read-only, and behind the same
  // loopback guard as everything else: it reads a project file, which is
  // exactly the capability the guard exists to keep on this machine.
  if (rest === "/variants" && req.method === "GET") {
    sendJson(res, 200, variants.read(searchParams.get("file") ?? ""))
    return
  }

  // The host app's routes, which canvas mode lays out as one frame each. The
  // tree is walked on every request and only unchanged files are answered from
  // cache, because the designer adding a page while the board is open is the
  // case it must show.
  if (rest === "/pages" && req.method === "GET") {
    sendJson(res, 200, await pages.read())
    return
  }

  // How many places render this component, which the inspector asks before it
  // lets a designer edit a shared one. Read-only, and loopback-only like every
  // other route: it walks the whole project, which is precisely the capability
  // the guard exists to keep on this machine.
  /*
   * Where a React element is written: the page sends what it read off the
   * element (owner chain, tag, classes, text) when a note or an edit is made,
   * and the answer is stored on the record for the brief. Read-only and
   * loopback-only; the locator reads only files `isEditableSourcePath`
   * accepts, and answers within its own time budget.
   */
  if (rest === "/source/locate" && req.method === "POST") {
    if (deps.framework !== "react") throw badRequest("This project is not a React host", 409)
    sendJson(res, 200, await deps.locator.locate((await readJsonBody(req)) ?? {}))
    return
  }

  if (rest === "/component/usage" && req.method === "GET") {
    const found = await usage.read(searchParams.get("name") ?? "", searchParams.get("definedIn") ?? "")
    sendJson(res, 200, found)
    return
  }

  /*
   * Where to point a coding agent, and whether one has turned up.
   *
   * The whole of MCP setup, as far as a designer is concerned, is one URL that
   * has to get into their agent's config file — and then the question nobody
   * could previously answer from inside the editor: did that work? The launcher
   * prints the URL once at startup, in a terminal most designers never see, and
   * the browser is deliberately unable to probe the MCP port itself (`mcp.mjs`
   * refuses a non-JSON content type precisely so a page cannot reach it). So
   * this route relays what the server already knows.
   *
   * The payload is `mcp-control.mjs`'s `status()`, which reports facts that
   * fail independently, because a designer needs to know which one is missing:
   * `listening` (the endpoint's port is up; false means nothing can connect
   * and the address is not worth copying), `agents` (how many MCP clients have
   * been heard from recently or are parked in a call — not the bound port,
   * which the panel once read as "connected" and so told every user they were
   * set up before they were), `waiting` (parked in `wait_for_change` right
   * now), `pending`, and `stay` / `canStay` / `shared` / `reason` for the "Stay
   * on between apps" switch. An agent attached but mid-turn counts in `agents`
   * and not in `waiting`, which is a working setup and must not read as a
   * broken one.
   *
   * `url` is null when the port never bound — taken, or disabled by config —
   * and the panel says that instead of printing an address nothing answers.
   * The configured port alone is not evidence: a second editor started on the
   * default port logs that it is taken, and printing it anyway pointed the
   * designer's agent at the FIRST editor's project. `mcpPort` is only the
   * fallback for a process whose launcher never configured the control.
   */
  if (rest === "/mcp/status" && req.method === "GET") {
    sendJson(res, 200, await mcpControl().status(mcpPort))
    return
  }

  // "Stay on between apps": move the endpoint to the start screen, or back.
  if (rest === "/mcp/stay" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {}
    await mcpControl().setStay(body.on === true)
    sendJson(res, 200, await mcpControl().status(mcpPort))
    return
  }

  // The other apps running on this machine, and the request to move to one of
  // them. Both are the start screen's answers, relayed by this process rather
  // than fetched by the page: the screen is a different origin, it sends no
  // CORS headers, and the headers that would let this page reach a server that
  // spawns processes would let every other page reach it too. Relayed, the
  // browser never leaves its own origin and the loopback guard above keeps
  // covering the whole conversation.
  //
  // The list answers 200 even when there is no chooser behind this session or
  // the chooser has stopped. "There is nothing to choose" is an answer the menu
  // can put on screen; a 500 is a page that says something went wrong without
  // saying what. The switch does throw, because a switch that did not happen
  // has to be a failure the caller can see.
  if (rest === "/apps" && req.method === "GET") {
    sendJson(res, 200, await apps.list())
    return
  }

  // Where this app's page is, so a switch back to it lands there from any
  // surface. See runtime/last-pages.mjs.
  if (rest === "/apps/page" && req.method === "POST") {
    sendJson(res, 200, apps.rememberPage((await readJsonBody(req)) ?? {}))
    return
  }

  if (rest === "/apps/switch" && req.method === "POST") {
    sendJson(res, 200, await apps.switchTo((await readJsonBody(req)) ?? {}))
    return
  }

  // The editor a switch started runs beside this one, so the page polls here
  // until it is ready and then goes to it.
  if (rest === "/apps/started" && req.method === "GET") {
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
    sendJson(res, 200, await agent.runAgent((await readJsonBody(req)) ?? {}))
    return
  }

  const run = await agentRunRoutes(rest, req, res, searchParams, deps.projectRoot)
  if (run !== null) return run

  /*
   * The state of the changes this page sent: sent, working, done, rejected,
   * or unknown for an id the endpoint does not hold (a restart). Answered by
   * whichever process holds the queue (`mcpControl().changes`), and 200 even
   * when none does: "the queue is away" is every id unknown, never a 5xx the
   * page would read as a broken server.
   */
  if (rest === "/changes" && req.method === "GET") {
    const ids = parseChangeIds(searchParams.get("ids"))
    if (!ids) throw badRequest(CHANGE_IDS_REFUSAL)
    sendJson(res, 200, { changes: await mcpControl().changes(ids) })
    return
  }

  /*
   * The agent's panel around this page (server/mcp-app.mjs).
   *
   * A coding agent that shows MCP apps renders the editor in a frame of its
   * own, and the page inside then hands that frame the designer's brief and
   * what they have selected. Any page on the web can frame an editor too, so
   * the page asks here first: the frame shows a ticket, and only one this
   * machine's Dezzi minted opens the bridge (server/app-ticket.mjs).
   * The page never judges the ticket itself; it cannot hold the secret.
   */
  if (rest === "/host/attach" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {}
    if (!verifyTicket(body.ticket)) {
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
function controlDefaultsFor(config) {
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
  const store = createOptionsStore({ stateDir: config.stateDir })
  const defaults = controlDefaultsFor(config)
  const agent = createAgent(config)
  const icons = createIconSet(config)
  const auth = createAuthStore(config)
  // The browser that opens a site's own sign-in. Built here beside the store it
  // fills, because the two halves of "signed in to an origin" are the session
  // the provider grants and the credential this editor then reuses.
  const signin = overrides.signin ?? createBrowserSignIn(config)
  // The library store looks a credential up per fetch, so a sign-in that
  // happens while the editor is open reaches the very next refresh.
  const libraries = createLibraryStore(
    config,
    { fetchCommand: config.libraries?.fetchCommand ?? [] },
    auth
  )
  const lint = createDesignLint(config, { libraries })
  // The checkers asked about once, off the request path, so the Audit panel's
  // first question finds the package lookups and the module's own code warm:
  // that first answer cost twice every later one (~3ms against ~1.5ms), all of
  // it resolver caches and first compiles. Nothing is kept — each request
  // still asks the disk afresh — and a project that is gone by then answers
  // "not installed" into the void.
  setTimeout(() => lint.tools().catch(() => {}), 0).unref?.()
  const variants = createVariantCatalog(config)
  const pages = createPageCatalog(config)
  const usage = createComponentUsage(config)
  // No config of its own: which chooser this session belongs to is a fact about
  // how the process was started, and the launcher reads it from the same
  // environment variable this does.
  const apps = createAppSwitcher()
  const angular = createAngularSource(config)
  const framework = config.host?.framework ?? "react"
  const locator = createSourceLocator(config)
  const deps = {
    store,
    defaults,
    agent,
    icons,
    libraries,
    auth,
    signin,
    lint,
    variants,
    pages,
    usage,
    apps,
    angular,
    framework,
    locator,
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
