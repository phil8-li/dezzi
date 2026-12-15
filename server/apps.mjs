/**
 * The other apps running on this machine, relayed on the page's behalf.
 *
 * The chooser screen already knows what is up — it scans the ports, reads the
 * projects behind them and starts the next editor — and the editor page cannot
 * ask it directly. The two are different origins (the screen binds 3455, the
 * page is served by the proxy on 3456), the screen sends no CORS headers, and
 * it must not start: headers permissive enough to let this page reach a server
 * that spawns processes would let every other page in the browser reach it too.
 *
 * So the conversation happens here instead, server to server over loopback, and
 * the browser talks only to the origin it was served from — where the loopback
 * guard in routes.mjs already covers it, in the one place it is written down.
 *
 * Nothing is cached. What is running changes while the menu is open, and a
 * remembered list is a list of apps that have since stopped.
 */

import { givenAppName } from "../runtime/app-name.mjs"
import { chooserUrlFromEnv } from "../runtime/chooser-url.mjs"
import { listEditors } from "../runtime/editor-registry.mjs"
import { httpError as refusal } from "../runtime/http-error.mjs"
import { lastPage, portOfUrl, rememberPage } from "../runtime/last-pages.mjs"
import { isDesktopAppWrapperProjectPort } from "../runtime/local-apps.mjs"
import { readDeskNames } from "../runtime/mac-desk.mjs"
import { archiveFilter } from "../runtime/prototypes.mjs"
import { isPlainObject } from "./library-common.mjs"

// The chooser's own scan is the floor: it probes every candidate port
// concurrently with a 1.5s ceiling and then reads package.json off disk for the
// ones that answered. Four seconds covers that with room for a cold machine,
// and stops well short of the point where a menu waiting on it reads as hung.
const CHOOSER_TIMEOUT_MS = 4000


/**
 * One row, cut down to the five keys the browser is promised.
 *
 * The scanner sends exactly these today, so this changes nothing today. It is
 * here for the version that sends more: that row is assembled from a page probe
 * and an `lsof` against the machine's own processes, and a field added there
 * for the start screen's benefit would reach the browser purely because a fetch
 * was passed straight through. What the page is shown is decided on this side.
 */
function appRow(raw) {
  return {
    kind: "app",
    port: typeof raw.port === "number" ? raw.port : null,
    url: typeof raw.url === "string" ? raw.url : "",
    title: typeof raw.title === "string" ? raw.title : "",
    projectRoot: typeof raw.projectRoot === "string" ? raw.projectRoot : null,
    packageName: typeof raw.packageName === "string" ? raw.packageName : null,
    // The Mac app's tab name, which the start screen reads for its own rows.
    givenName: typeof raw.givenName === "string" && raw.givenName.trim() ? raw.givenName.trim() : null,
    // Where a switch to it lands. See runtime/last-pages.mjs.
    page: lastPage({ port: raw.port, projectRoot: typeof raw.projectRoot === "string" ? raw.projectRoot : null }),
    // An app with no editor of its own can only be reached by asking the start
    // screen to start one, so there is nowhere for the browser to navigate to.
    target: null,
  }
}

/**
 * One running editor, as a row the browser can switch to by NAVIGATING.
 *
 * This is the row that makes the chooser work in the sessions most people
 * actually have. An app row is a request — start an editor for this app — and
 * it needs a supervisor to carry it out. An editor row is just a URL: that app
 * already has an editor, it is already up, and switching to it is following a
 * link. Nothing is started, and nothing waits.
 */
function editorRow(entry, names = {}) {
  return {
    kind: "editor",
    port: typeof entry.appPort === "number" ? entry.appPort : null,
    url: typeof entry.appUrl === "string" ? entry.appUrl : "",
    // The name the person gave this app in the Mac app's tabs, or null.
    givenName: givenAppName(names, entry.projectRoot, entry.appPort),
    // Empty, and it stays empty: the registry records what an editor is pointed
    // at, not what the served page calls itself, and inventing a title from the
    // URL here would be the same string twice under two keys. The browser falls
    // back through the project folder before it reaches the URL — see
    // `appLabel` in `src/panels/app-chooser.ts` — which is where a row with no
    // package name gets something a person actually chose.
    title: "",
    projectRoot: typeof entry.projectRoot === "string" ? entry.projectRoot : null,
    packageName: typeof entry.packageName === "string" ? entry.packageName : null,
    page: lastPage({ port: entry.appPort, projectRoot: typeof entry.projectRoot === "string" ? entry.projectRoot : null }),
    /** Where the browser goes. The other editor's own proxy. */
    target: typeof entry.url === "string" ? entry.url : null,
  }
}

/** The sentence an unreachable chooser produces, wherever it is reached from. */
function unreachable(chooserUrl, error) {
  return `The start screen at ${chooserUrl} did not answer (${error.message}).`
}

/**
 * `chooserUrl` is defaulted rather than read inside, so a test can hand this a
 * screen of its own. An explicit null is the no-chooser session, which is most
 * of them.
 */
export function createAppSwitcher({
  chooserUrl = chooserUrlFromEnv(process.env),
  /**
   * This editor's own identity, so its own row is not offered as somewhere to
   * go. The pid rather than the port, because this module is constructed before
   * the proxy has necessarily bound one and `process.pid` is true from the
   * first line of the process.
   */
  self = process.pid,
  /** Injectable so a suite can describe a machine rather than have to be on one. */
  editors = listEditors,
  /** The Mac app's tab names, read on every list so a rename shows the next time the menu opens. */
  deskNames = readDeskNames,
  /**
   * Whether a registry entry is an archived prototype (runtime/prototypes.mjs),
   * made once per list. An archived app is out of this menu as it is out of
   * the start screen's list, which already leaves it out of the rows it sends.
   */
  archived = archiveFilter,
} = {}) {
  const hiddenBy = () => {
    try {
      return archived()
    } catch {
      return () => false
    }
  }

  /**
   * Every OTHER editor running right now, as rows.
   *
   * Its own row is dropped rather than marked: the browser already knows which
   * app it is on and marks that row itself from `config.app`, and a row whose
   * target is the page you are looking at is a link to here.
   */
  const siblings = () => {
    let running
    try {
      running = editors()
    } catch {
      // A registry that cannot be read costs rows, never the request.
      return []
    }
    const names = deskNames()
    const hidden = hiddenBy()
    return running
      .filter((entry) => entry && entry.pid !== self && !hidden(entry) && !isDesktopAppWrapperProjectPort(entry.projectRoot, entry.appPort))
      .map((entry) => editorRow(entry, names))
      .filter((row) => row.target)
  }

  const ownEntry = () => {
    try {
      return editors().find((candidate) => candidate && candidate.pid === self) ?? null
    } catch {
      return null
    }
  }

  /*
   * The app you are in, when it is archived. The start screen leaves an
   * archived app out of the rows it sends, but the menu marks the app you are
   * in by its row, and the editor you are in is never hidden from itself.
   */
  const ownArchivedRow = (apps) => {
    const own = ownEntry()
    if (!own || apps.some((row) => row.port === own.appPort) || !hiddenBy()(own)) return []
    const names = deskNames()
    return [{ ...editorRow(own, names), kind: "app", target: null }]
  }

  return {
    chooserUrl,

    /**
     * Never throws, which is the whole point of it.
     *
     * Two of the three answers here are ordinary facts about a session rather
     * than faults: this editor was not started from a chooser, or the chooser
     * it was started from is not answering any more. Both are a line the menu
     * can put on screen, and a 500 would turn either into a page that says
     * something went wrong without saying what.
     */
    async list() {
      /*
       * The editors on this machine come first, and they come from the registry
       * rather than from anybody's scan.
       *
       * This is the half that was missing. The chooser used to answer
       * `{chooser: false}` whenever there was no start screen behind the
       * session — which is most sessions, and was the state of a machine with
       * five editors running on it at the time. They were all discoverable; it
       * simply was not looking.
       */
      const running = siblings()

      if (!chooserUrl) {
        /*
         * No screen to ask about apps that have no editor yet, which is not the
         * same as nothing to switch to: switching between editors needs nothing
         * but their URLs. An empty list is a fact about the machine right now,
         * and the menu writes its own empty state.
         *
         * The answer used to carry a `chooser` flag. It once read
         * `running.length > 0`, and the browser told everybody with a single
         * editor that the session had no app chooser; it then stood at `true`
         * on every path with no reader, so it went.
         */
        return { apps: running }
      }

      let response
      try {
        response = await fetch(new URL("api/apps", chooserUrl), {
          signal: AbortSignal.timeout(CHOOSER_TIMEOUT_MS),
        })
      } catch (error) {
        // The screen being down does not make the editors on this machine go
        // away, so the list is what we know rather than an apology.
        return running.length
          ? { apps: running }
          : { apps: [], error: unreachable(chooserUrl, error) }
      }

      if (!response.ok) {
        // Same bargain as an unreachable screen: the editors on this machine are
        // still there and still worth listing, so a bad answer from the screen
        // costs the app rows and nothing else. The key is omitted rather than
        // set to `undefined`, so that `"error" in answer` means the same thing
        // on every path through this function.
        if (running.length) return { apps: running }
        return {
          apps: [],
          error: `The start screen answered ${response.status} when asked what is running.`,
        }
      }

      try {
        const body = await response.json()
        const scanned = Array.isArray(body?.apps) ? body.apps.filter(isPlainObject).map(appRow) : []
        /*
         * An app that already has an editor is listed once, as the editor.
         *
         * Both halves can see the same app — the screen scans the port, the
         * registry knows an editor is pointed at it — and the editor row is the
         * better of the two by a long way: it is somewhere to navigate rather
         * than a process swap. Matched on port, because the two describe the
         * same server with different spellings of loopback.
         */
        const taken = new Set(running.map((row) => row.port))
        const apps = [...running, ...scanned.filter((row) => !taken.has(row.port))]
        return { apps: [...apps, ...ownArchivedRow(apps)] }
      } catch (error) {
        return running.length
          ? { apps: running }
          : { apps: [], error: unreachable(chooserUrl, error) }
      }
    },

    /**
     * Hands one choice to the screen, which starts an editor for it beside
     * this one, or names the one already running. The answer carries that
     * editor's `id`, which is how the page asks when it is ready — see
     * `started`.
     *
     * The body is checked before the chooser is: the start screen validates it
     * too, and far better — it stats the folder and reads its scripts — but a
     * request with no URL in it at all never needed the round trip to find that
     * out, and the sentence is the same either way.
     */
    async switchTo(body) {
      const url = typeof body?.url === "string" ? body.url.trim() : ""
      const projectRoot = typeof body?.projectRoot === "string" ? body.projectRoot.trim() : ""
      if (!url || !projectRoot) {
        throw refusal("Switching apps needs an app URL and the project folder behind it.", 400)
      }
      if (!chooserUrl) {
        throw refusal(
          "This editor was not started from the start screen, so there is nothing to switch with. Run `dezzi` with no port to get one.",
          409
        )
      }

      // `devScript` is optional all the way down: the screen resolves the
      // project's own best script when it is absent, and a null sent in its
      // place would be a value it has to reject rather than a question it can
      // answer for itself.
      // A bare origin goes to the page that app was last used on, so the start
      // screen sends every surface that follows it to the same page.
      const port = portOfUrl(url)
      const page = /^https?:\/\/[^/]+\/?$/.test(url) ? lastPage({ port, projectRoot }) : null
      const choice = { url: page ? new URL(url).origin + page : url, projectRoot }
      if (typeof body.devScript === "string") choice.devScript = body.devScript

      let response
      try {
        response = await fetch(new URL("api/start", chooserUrl), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(choice),
          signal: AbortSignal.timeout(CHOOSER_TIMEOUT_MS),
        })
      } catch (error) {
        // 502, because this side is fine and the machine behind it is not.
        throw refusal(unreachable(chooserUrl, error), 502)
      }

      if (!response.ok) {
        // The screen's refusals are written for whoever is looking at a screen
        // — "there is no dev script in that folder", not "400" — so its
        // sentence is carried through verbatim, under its own status. Only a
        // response that says nothing gets a sentence invented for it.
        const said = await response.json().catch(() => null)
        throw refusal(
          typeof said?.error === "string"
            ? said.error
            : `The start screen refused the switch (${response.status}).`,
          response.status
        )
      }

      const said = await response.json().catch(() => null)
      return {
        ok: true,
        id: typeof said?.id === "string" ? said.id : null,
        existing: said?.existing === true,
      }
    },

    /**
     * Whether the editor a switch started is ready, and its address once it is.
     *
     * `stopped` is the screen's own sentence for an editor that will never be
     * ready, which includes an id the screen no longer knows: either way the
     * page has to stop asking and say why.
     */
    async started(id) {
      const wanted = typeof id === "string" ? id.trim() : ""
      if (!wanted) throw refusal("Asking whether an app started needs the id the switch answered with.", 400)
      if (!chooserUrl) {
        throw refusal("This editor was not started from the start screen, so nothing was started.", 409)
      }
      const address = new URL("api/status", chooserUrl)
      address.searchParams.set("id", wanted)
      let response
      try {
        response = await fetch(address, { signal: AbortSignal.timeout(CHOOSER_TIMEOUT_MS) })
      } catch (error) {
        throw refusal(unreachable(chooserUrl, error), 502)
      }
      const said = response.ok ? await response.json().catch(() => null) : null
      if (!isPlainObject(said)) {
        throw refusal(`The start screen answered ${response.status} when asked whether the app started.`, 502)
      }
      return {
        ready: said.ready === true,
        url: typeof said.url === "string" ? said.url : null,
        stopped: typeof said.stopped === "string" && said.stopped.length > 0 ? said.stopped : null,
      }
    },

    /**
     * Files the page this editor's document is on, under this editor's app.
     *
     * The app comes from the registry entry this process published, not from
     * the request: a page that names another app is dropped, so one editor
     * cannot file a page under an app it does not proxy.
     */
    rememberPage(body) {
      const entry = ownEntry()
      if (!entry || typeof body?.page !== "string" || portOfUrl(body.appUrl) !== entry.appPort) return { ok: false }
      rememberPage({ port: entry.appPort, projectRoot: entry.projectRoot ?? null, page: body.page })
      return { ok: true }
    },
  }
}
