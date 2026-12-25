# Architecture, security, and performance

## What it writes, and where

- **Your component source**, never for a Design panel edit: those become notes
  that your coding agent makes in code. Only an explicit write such as a lint
  fix, a saved control default, or **Undo** on an agent run reaches a file.
  Undo puts back the files changed during the run (your own saves meanwhile
  included) and deletes the files the run created, only on your click and only
  inside the project. A file changed after the run ended is left as it is and
  named; **Undo the rest** puts back the others (`runtime/run-checkpoint.mjs`).
  The lint fix and the control default write only files
  that pass both the extension allowlist and a denylist you cannot widen
  (`.env*`, `*.config.*`, `node_modules`, `.git`). If `source.roots` is set,
  files outside those roots are refused as well. Lint fixes run one at a time,
  so two fixes to one file cannot drop each other's change.
- **`<stateDir>/options.json`** — saved option sets, written atomically.
- **`<stateDir>/requests/`** — one markdown file per handover, carrying the same
  brief the Copy button writes. Written even when an agent is attached over MCP:
  the file is the durable record, the queue push is only the trigger, and the
  two answer different questions a week later.
- **`<stateDir>/endpoint.json`** — the ports actually bound, so tooling can find
  a running instance without guessing. Best-effort: the start screen learns that
  an editor is up over IPC from the child that bound the ports, so a project
  folder that refuses the write still starts. Removed when the editor exits.
- **`~/.local/state/dezzi/app-bridge.key`** — the secret that signs the
  ticket an agent's panel shows an editor (see
  [The agent's panel](#the-agents-panel)). One small file that only you can
  read, made the first time a panel is opened.
- **`~/.local/state/dezzi/runs/<run>/`** — the checkpoint of an agent run
  Dezzi started: the pre-run bytes of each file the run changed, kept so
  **Undo** can put them back. While a run is saved, git writes a scratch index
  and objects under the system temp folder (`dezzi-checkpoint-*`,
  `dezzi-snapshot-*`), removed when the run ends; Undo writes each file
  back through a temporary file beside it.
- **`~/.local/state/dezzi/hub-tokens.json`** — the start screen's token
  for each editor it started, bound to that editor's project folder, so an
  editor rejoins after the start screen restarts. Mode 0600; an entry goes when
  its editor does. The start screen's own token is never written.
- **`~/.local/state/dezzi/orphan-dev-servers/`** — a record of each dev
  server Dezzi started whose editor ended without stopping it, so Stop or
  Archive can stop that one, and never a server Dezzi did not start.

## Security model

This process edits files in your project, so it is a development tool and
nothing else. Ship it nowhere near production.

- Every route refuses a request that is not loopback, by peer address, `Host`,
  and `Origin`.
- All three servers are forced to bind `127.0.0.1`, overriding the vendored CLI,
  which binds every interface.
- The MCP endpoint applies that same guard, rather than a second copy of it. The
  transport spec requires `Origin` validation against DNS rebinding, and it is
  reachable by anything on the machine that can open a socket — so it shares the
  routes' own `isLocalRequest`, including the part that treats `Origin: null` as
  hostile rather than absent.
- The file allowlist above is the only thing standing between the browser and
  `.env.local`, which lives in the same project root as your components. Keep
  `source.extensions` restrictive.

### The agent's panel

As an MCP App, the editor also runs in a frame inside a coding agent's window
(`server/mcp-app.mjs`). The document the agent renders frames a running editor
and carries its messages to the chat. Three rules keep that from giving a web
page anything it did not have:

- **A ticket, checked by the editor's server.** The frame's origin proves
  nothing: the agent picks it, new each time, and any web page can frame an
  editor whose port it guessed. So the document carries an HMAC ticket, minted
  when the MCP endpoint served it (`server/app-ticket.mjs`). The editor's page
  asks its own server to check the ticket (`POST /host/attach`) before it tells
  the frame anything or does anything the frame asks. A web page cannot get a
  ticket: the endpoint answers no CORS preflight and shares its origin with no
  page, so a browser cannot read its replies, and the secret is in no file a
  page can read. A ticket lasts 30 days, because an agent may keep the
  document it read.
- **Loopback only.** The document frames loopback origins and nothing else,
  takes messages only from the frame it made and from the window around it, and
  sends the ticket to the editor's origin, never to `*`. Its frame policy
  (`_meta.ui.csp.frameDomains`) lists loopback ports.
- **A person starts a send.** The document posts a brief in the chat only after
  someone has clicked inside the panel. An agent's request to open another page
  is refused while the designer has unsent edits, because a page load loses
  them.

What the page reports for `get_selection` (`POST /host/state`) is the selection
in the words of the brief. The editor's server holds the last report in memory
and drops it when the page closes.

### What leaves your machine

The editor holds no API key, sends no telemetry, and never calls a model:
handing work over means writing a brief to `<stateDir>/requests/` and waking a
coding agent you are already running, over MCP on `127.0.0.1`, or posting the
brief in that agent's chat when the editor is in its panel. Two external
network paths exist:

- **Update checks:** The start screen checks GitHub (`main`) for new commits on
  launch, every hour, and on Mac wake (disable with `DEZZI_NO_UPDATE_CHECK=1`).
- **Your coding agent:** With **Send to** set to an agent (CloudCode, JetSki, and the others in
  `runtime/local-agents/catalog.mjs`), Dezzi starts that agent's own program in
  the project folder, over the Agent Client Protocol on stdio. That program
  talks to its own service with its own sign-in. Dezzi still holds no key
  and calls no model. It gives the agent the brief, and the loopback address of
  its own MCP endpoint when that endpoint is on.

That agent is of course free to send your source anywhere it likes — but it is
*your* agent, running under whatever rules you already gave it, and this tool
adds nothing to that.

It was not always true. An earlier version could send the selected element and
its whole source file to the Anthropic API when `ANTHROPIC_API_KEY` was set, and
the `agent.transport` setting existed to turn that off. Both are gone with the
"Ask AI" panel that was the only way to reach them, so the answer no longer
depends on your environment.

If your employer restricts which AI services may see your source code — many do,
and the rule usually covers anything you write at work — the question to ask is
about the coding agent on the other end of the handoff, not about this editor.

### The app you design holds your authority over the editor

The editor overlay runs in the proxied app's own page, on the app's origin.
Any script in the app you design (its own code, a dependency, a third-party
tag, an XSS bug) can therefore do everything you can do in the editor. That
includes a send, and a send can start the agent you picked under **Send to**.
The loopback, `Origin` and JSON checks above stop other web pages, not the app
in the editor.

- The run's permission policy (**Agent may**) is your setting, and that script
  can change it. Keep **Edit files**, the default, or **Ask each time** for an
  app you did not write.
- **Do anything** lets the agent run every command it asks for, so use it only
  for apps you trust.
- No policy answers "always allow": an answer never outlives the question.
- **Edit files** asks before an edit of a file that the dev server, the
  package manager, git or an agent loads as code or settings (`*.config.*`,
  `package.json`, lockfiles, `node_modules`, `cloudcode.json*`, and any path
  with a folder or file name that starts with a dot), and before any edit in
  a folder that is not a git repository.

A later phase moves the agent controls to an origin the app cannot script.

## Performance boundary

The host application never imports this package. A normal development server
and every production build therefore ship zero editor JavaScript; the editor
bundle is injected only by the separate proxy started with `dezzi`.

While that proxy is active, selection geometry is tracked only while an element
is selected, hovered, or highlighted. The shared animation-frame loop batches
layout reads before overlay writes, reads computed styles only while Option/Alt
measurement is active, and rests once the page has held still — woken by
anything that can move an element (a DOM change, a CSS or WAAPI animation,
scroll, resize, input). A selection, walk or show/hide is drawn in the task
that caused it, not on the next frame.

On a client-rendered app the editor mounts in the task that commits the app,
so the app is laid out once, already inset beside the panels; a page that
hydrates server markup still waits two paints. The vendored engine boots after
the app has rendered, not before.

The editor's script is built once per change of its inputs and served
compressed under a versioned URL, so a reload runs it from cache, and Chrome
reuses the code it already compiled. Canvas view's frames are served without
it. React and Sonner, which only draw toasts, are a module of their own,
`dist/toaster.js`, loaded at idle after the first input or with the first
toast, never while the app is waiting to render. A launch on an untouched tree
skips the bundle freshness compile, because the last build left a stamp of what
it was built from. The vendor's source-write engine (jscodeshift) never loads:
the launcher refuses the vendor's write verbs and answers its one read
(`getSiblings`) with `@babel/parser`. It stays installed as a dependency of
`react-rewrite-cli` until that package goes.

`node tools/perf.mjs` measures every flow — launch, boot, hover, select, the
panels, Send to agent, toasts, canvas view, the start screen and the server routes — in a real
browser against a throwaway host it stands up on free ports. `--label <name>`
saves a run and `--compare <name>` prints the speedup against a saved one.

## Layout

Every file outside `src/`, `test/` and `docs/`. `src/` is listed by folder,
with the files a maintainer most often needs.

```
cli.mjs                     argv contract, entry point, and the app supervisor (one editor per app)
config.mjs                  defaults, discovery, resolution, browser prelude, host detection
build.mjs                   bundles src/ into dist/dezzi.js, dist/toaster.js, dist/tokens.mjs and dist/avatar.mjs
dezzi.config.example.mjs  every config key, commented
launch/Dezzi.command  double-click launcher: the start screen of a remote dev box
runtime/start-screen.mjs    the loopback server behind the no-arguments flow, and its editors by id
runtime/start-screen-page.mjs   its document, and the script that drives it
runtime/start-screen-style.mjs  its stylesheet, built from the editor's tokens
runtime/start-choice.mjs    validates a start-screen choice (address, folder, dev script)
runtime/local-apps.mjs      port scan and project inspection for the start screen
runtime/dev-server.mjs      starts the host's dev script and waits for it to answer
runtime/editor-ports.mjs    each app's proxy and socket ports, remembered across restarts
runtime/editor-registry.mjs every editor running on this machine
runtime/last-pages.mjs      the page each app was last used on, one file per app
runtime/app-storage.mjs     notes and their settings, kept for every origin of an app
runtime/app-name.mjs        the name every surface shows for an app: its project folder
runtime/prototypes.mjs      the start screen's list of apps: recent, archived and restored, one file under the state dir
runtime/chooser-url.mjs     where the start screen is, for the launcher and server/apps.mjs
runtime/mac-desk.mjs        where Dezzi.app's desk is, when this Mac has one
runtime/mcp-hub.mjs         the start screen's MCP endpoint, for "Stay on between apps", and the agent runs of its editors
runtime/local-agents/       the canonical local-agent runtime: imports nothing outside its folder, so another app copies it byte for byte (index.mjs, typed by index.d.ts)
  catalog.mjs               which agents this machine can start in ACP mode, the exact command for each, and an optional --help identity check
  env.mjs                   where agents are found (AGENT_DIRS, the login shell's PATH) and the environment an agent starts with
  acp-client.mjs            an Agent Client Protocol (v1) client over stdio: starts an agent, prompts it, cancels, answers its permission requests; reads a binary the system kills as blocked-by-os
  http-client.mjs           the same client over an agent's running OpenCode-compatible local server, its health probe (healthy, needs-auth, not-running), and its projects and sections
  connections.mjs           which agents the designer lets Dezzi start (agents.json, or an app's own storage), and the Agents rows
  runs.mjs                  the run registry: one live run per project, stop, policies, warm agents, a pluggable checkpoint, the local-server fallback, a recovery on every error state
  helpers.mjs               session links, config options, the words a run card shows, atomic writes
runtime/run-checkpoint.mjs  what a run changed (a tree through a throwaway git index) and the way back; the checkpoint adapter agent-service.mjs gives the run registry
runtime/agent-service.mjs   one object over the run registry and a change queue: starts a run for a send, settles its change, the run views
runtime/updater.mjs         checks GitHub for a newer main, updates this copy, restarts it
runtime/payload.mjs         the files a copy without .git runs from (the Mac download, an update)
runtime/state-dir.mjs       ~/.local/state/dezzi, and the package's one temp-and-rename writer
runtime/loopback.mjs        the loopback guard every route, the MCP endpoint, the start screen and the desk apply
runtime/http-error.mjs      the one way a server or start-screen module refuses a request
runtime/exit-hooks.mjs      one exit path for every process
runtime/project-facts.mjs   manifest and framework file names
runtime/config-file.mjs     where a host's dezzi.config.mjs is, without loading it
runtime/source-guard.mjs    which files the server may read and write
runtime/launcher.mjs        vendor resolution, monkey-patches, route mount, publication
runtime/overlay-responder.mjs   the overlay script: built, cached, compressed, versioned
runtime/bundle-stamp.mjs    what the last build compiled from, so a launch can skip the check
runtime/board-frame.mjs     keeps the editor out of canvas-view frames, and lets them load
runtime/open-browser.mjs    opens the editor URL, not the one the vendor would open
runtime/proxy-retry.mjs     retries a proxied GET or HEAD whose upstream connection failed
runtime/vendor-patch.mjs    the 23 exact-once splices against react-rewrite-cli 0.1.1
runtime/vendor-lazy.mjs     keeps jscodeshift out of the launch (nothing calls it)
runtime/favicon.svg         the tab icon: the avatar (generated by tools/build-avatar.mjs)
runtime/appearance.mjs      the accent color in the machine store, for the start screen and the desk
server/routes.mjs           loopback-guarded HTTP routes (incl. GET /changes and POST /source/locate)
server/source-locate.mjs    where a React element is written: owner chain + classes + text against the project's JSX
server/http-json.mjs        JSON replies, body reader, content-type check
server/serial.mjs           a promise chain that runs tasks one after another
server/file-io.mjs          the file cache, limiter and known-size read the server modules share
server/babel.mjs            the host-first @babel/parser loader and its one plugin list
server/agent.mjs            the /agent route: writes the request file, queues the change for MCP, or starts an agent run
server/handoff.mjs          the change queue between Send to agent and wait_for_change
server/mcp.mjs              the MCP server: the queue's four tools and the app's two, over JSON-RPC
server/mcp-app.mjs          the editor as an MCP App: open_dezzi, get_selection, the ui:// resource
server/mcp-app-view.mjs     the document an agent renders in its panel: frames an editor, relays to the chat
server/app-ticket.mjs       the ticket a panel shows an editor before the editor talks to it
server/editor-directory.mjs the editors on this machine, as the MCP endpoint names and reaches them
server/host-state.mjs       what an editor's page last said is selected, for get_selection
server/mcp-control.mjs      where the editor's MCP endpoint runs: here, or relayed to the start screen
server/agent-control.mjs    where the editor's agent runs live: the start screen's hub, or this process
server/apps.mjs             the other apps running on this machine, relayed for the page
server/pages.mjs            the host's pages, read from its source tree for canvas view
server/angular-source.mjs   Angular component index and template scan
server/react-source.mjs     the JSX walk component usage counts from
server/element-match.mjs    descriptor scoring for the Angular lookup
server/component-usage.mjs  how many places render a component
server/variants.mjs         a component's declared variant axes
server/companions.mjs       companion scripts loaded beside the editor
server/control-defaults.mjs configured literal default reader/writer
server/options-store.mjs    saved option sets
server/design-lint.mjs      the design-system audit and its fixes
server/design-system-config.mjs token manifest and authored-alias normalization
server/design-system-detect.mjs where a project's own design system is, when nobody said
server/design-system-manifest.mjs validates the manifest and the designSystem config blocks
server/design-system-aliases.mjs traces authored CSS variables and theme aliases to tokens
server/icon-set.mjs         the host icon set, read once and served on request
server/libraries.mjs        the libraries a project has added, and their pointer file
server/library-sources.mjs  library parser facade: kinds, reader version, detection
server/library-catalog.mjs  the catalog shape every library reader produces
server/library-common.mjs   helpers every library reader and the manifest share
server/library-classify.mjs which axis a token belongs to, read off its name
server/library-values.mjs   a CSS value as far as a library file can settle it
server/library-css.mjs      a stylesheet read as a design system
server/library-tokens.mjs   a DTCG or Style Dictionary token file read as a design system
server/library-icons.mjs    an icon file read as glyphs
server/library-components.mjs the components a React or Angular library declares
server/library-url.mjs      URL scraping and the reading cascade
server/library-fetch.mjs    one URL fetch: redirects, sign-in walls, the helper command
server/library-auth.mjs     credentials for design-system URLs behind a sign-in wall
server/library-signin.mjs   signs in through the site's own page, in a browser window
server/cdp-browser.mjs      a small driver for a Chromium browser over the DevTools protocol
src/index.ts                entry point; publishes window.__dezzi.boot
src/core/                   store, config, bridge, tokens, icons, history, the shared DOM helpers
src/core/css/               the editor's stylesheets, one module per surface
src/core/store.ts           editor state, and the EditorMode machine (one reader, one writer)
src/core/prefs.ts           guarded localStorage preferences
src/core/api.ts             sendJson, the JSON transport the lint and library stores share
src/core/angular.ts         the Angular half of "where is this element written"
src/core/element-target.ts  how the browser describes an element to the server
src/core/element-code.ts    a selected element written out as JSX or HTML, for Copy as code
src/core/sizing.ts          a length the layout honors, for the canvas handles and the W/H fields alike
src/core/top-layer.ts       keeps the chrome above the app's modal dialogs and popovers (the top layer)
src/core/avatar.ts          the avatar: every form, size, emotion, cursor frame and glyph, from one generator (also dist/avatar.mjs)
src/core/accent-colors.ts   the eight accent colors and the tone ramp the avatar wears
src/core/accent.ts          the accent color in the editor: read, apply to both roots, store, follow the desk
src/core/color-math.ts      color math for the color popover: sRGB, Display P3, OKLCH, OKLab, HSV, and the one spelling of a raw color (ported from Scootch)
src/shell/                  toolbar, panel rail, launcher button, desk bridge
src/shell/resize.ts         the panel rail: motion-panels' core wired to plain DOM
src/shell/drag.ts           the floating-chrome drag gesture
src/shell/insets.ts         the inset readers (panels and rulers), and page coordinates
src/shell/rulers.ts         the rulers and guides on the canvas edges, and the room they take
src/shell/app-viewport.ts   the canvas as the app's viewport: vw and vh, width and height breakpoints, fixed and sticky layers
src/shell/agent-host.ts     a coding agent's panel around the editor: the ticket check, sends to the chat, the agent's commands
src/canvas/                 selection, handles, measuring, text editing on the page
src/canvas/gesture.ts       the one pointer-gesture tracker: capture, threshold, every cancel
src/canvas/modifiers.ts     the shared Alt/Shift/⌘ tracker (⌘ is Ctrl off a Mac)
src/canvas/text-edit.ts     text retyped on the page becomes an edit note
src/panels/                 left panel, layers, app chooser, controls
src/panels/arm.ts           arm before a costly press
src/panels/pane.ts          whether a left-panel pane is on screen
src/panels/page-reporter.ts the page this document is on, filed with the server
src/panels/inspector/       the right panel: Design, Changes and Design system tabs
src/panels/inspector/index.ts   SECTIONS, the Design tab's section registry
src/panels/inspector/box-model.ts  the Spacing box: margin and padding, four sides each
src/panels/inspector/color-popover.ts  the color popover every color well opens: area, hue, value field, and the token list as its surface
src/panels/inspector/parked-paint.ts paints the eye has switched off
src/panels/inspector/run-card.ts  the Changes tab's run card: Send to, Agent may, the live run and its question, Stop, Undo
src/annotations/            notes, the edit journal, the brief, the send
src/annotations/edit-words.ts  what an edit note says: a plain sentence for the designer, instructions for the agent
src/annotations/output.ts   the brief Copy and Send to agent write
src/annotations/handover.ts the send flow, as one state value: to the queue, or into the chat from an agent's panel
src/annotations/change-state.ts  the state of each sent change (sent, working, done, rejected), polled only while a send is open; the one reader `itemState`
src/annotations/landing.ts  what the code gave once an edit's change settled: exact, adapted, missing; drops the preview when the source lands
src/annotations/locate.ts   asks the server where an element is written, off the edit's path, and stores the answer on the record
src/annotations/agent-run.ts  the run the editor started for a send: its state, activity, question, Stop and Undo, polled with the changes
src/annotations/options.ts  an outside agent's style options on an element: the bar, the hover preview that rewinds, the pick as one writer step
src/annotations/passes.ts   Ask agent: the passes a designer asks for on an element (review, accessibility, copy, …) as one note
src/annotations/sketch.ts   a drawing: Scootch's pen, strokes packed as fractions of an anchor element, the anchor fit, and what each stroke marks
src/core/react-owner.ts     React's owner chain and source position read off an element's fiber
src/ai/transport.ts         the calls to the /agent route
src/board/                  canvas view: frames, camera, page list
src/libraries/              the Libraries section and its store
src/lint/                   lint findings, markers, and the selector resolver
src/options/                option sets and saved control defaults
tools/build-icons.mjs       vendors src/core/icons.ts from Phosphor; owns the name mapping
tools/build-avatar.mjs      writes the app icon and the tab icon (the avatar) from src/core/avatar.ts; --check
tools/build-notices.mjs     writes THIRD_PARTY_NOTICES.md
tools/build-sonner-css.mjs  vendors Sonner's stylesheet into src/core/css/sonner-css.ts
tools/sonner-plugin.mjs     esbuild plugin: Sonner, patched at bundle time
tools/strip-css-comments.mjs esbuild plugin: CSS prose comments stripped at bundle time
tools/strip-js-comments.mjs esbuild plugin: comments stripped from dist/dezzi.js (module markers and pure annotations kept), proved token-for-token
tools/motion-budget.mjs     the motion and editor-script gzip budget npm test runs (+ motion-budget.json)
tools/budget.json           the recorded counts test/budget-cases.mjs holds the budget to
tools/contrast.mjs          every ink-and-fill pair the chrome renders, measured (used by a suite)
tools/perf.mjs              the performance harness
tools/board-e2e.mjs         real-browser check of canvas view
tools/clipboard-e2e.mjs     real-browser check of every Copy
tools/design-panel-e2e.mjs  real-browser check of the Design tab's flows
tools/mcp-app-e2e.mjs       real-browser check of the editor in an agent's panel, against a stand-in host
tools/loop-e2e.mjs          real-browser check of the closed loop: a send, the agent (fake or real) and the rows, in a tab and in an agent panel
tools/focus-e2e.mjs         real-browser check that the canvas keeps keyboard focus after a click on chrome
tools/agent-run-smoke.mjs   starts a real installed agent through the run service once, and times it
tools/start-screen-shots.mjs  pictures of the start screen's lists, menus and toasts, from a throwaway state dir
tools/options-shots.mjs     pictures of the agent options bar on a light and a dark page, both themes, rest, hover and focus
tools/desk-shots.mjs        pictures of the Mac app's tab menu, archive toast and archived sheet, from a throwaway desk
tools/measure-e2e.mjs       real-browser check of the Alt/Option spacing readout
tools/resize-e2e.mjs        real-browser check of resizing
tools/shortcut-e2e.mjs      real-browser check of ⌘. hide and show
tools/tracking-e2e.mjs      real-browser check that the outline follows a moving element
tools/panel-harness.mjs     renders the Design tab in a real browser and measures it (+ -scene.js)
tools/concentric-audit.mjs  the browser half of the concentric-radius check
tools/before-after.mjs      renders one state before and after a change, side by side
tools/break.mjs             surfaces rendered under worst-case content (+ chrome-demo-scene.js)
tools/toast-gallery.mjs     every toast on one page, through the real toaster
tools/avatar-gallery.mjs    the avatar's design system and brand guide pages, drawn live, written to .demos/avatar/
tools/icon-sticker-sheet.mjs  before/after sheet of the glyph set, written to .demos/icons/
tools/icons/                frozen legacy glyph artwork
desktop/mac/install.mjs     installs, reports (--status) and uninstalls the Mac app
desktop/mac/agent.mjs       every launchctl write; saves resume.json before a restart
desktop/mac/launch-agent.mjs  the LaunchAgent plist, as a pure function
desktop/mac/desk-server.mjs the desk: the loopback server the Electron app loads
desktop/mac/shell-page.mjs  the desk shell: tab strip and one iframe per tab
desktop/mac/electron-app.mjs   the Electron app bundle: download, checksum, start check, Info.plist rebrand
desktop/mac/electron-shell.mjs the Electron app's main process: windows on the desk page
desktop/mac/package.mjs     builds Dezzi-for-Mac.dmg, Dezzi-for-Mac.zip, and latest-mac.json
desktop/mac/make-icons.mjs  renders the app icons from icons/app-icon.svg
test/run.mjs                the runner npm test calls
test/host.mjs               where this package is, and where a host app is
test/ui-change-cases.mjs    CSS-to-Tailwind translation, and a live editor's route and socket guards
```

`runtime/` owns the vendor patches (`vendor-patch.mjs`, `vendor-lazy.mjs`,
`launcher.mjs`). Everything the
patches need about your app arrives as resolved config. The editor also talks
to the vendor through its bridge and its overlay markup (`src/core/bridge.ts`,
`src/core/dom.ts`, `src/shell/vendor-chrome.ts`, `src/board/`), so replacing the
vendor touches those files as well.

## Third-party code

### Open source it uses

dezzi is built on other open source projects, and some of their code
ships with it: Motion and motion-panels are compiled into
`dist/dezzi.js` and React and Sonner into `dist/toaster.js`, Sonner's
stylesheet and Phosphor's icon paths are copied
into `src/`, and the edit engine is
[React Rewrite](https://github.com/donghaxkim/react-rewrite). All of them are
MIT or ISC licensed. [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) lists
every dependency with its version, license and role, and reproduces the full
license text of each project whose code is included.

That file is generated by `node tools/build-notices.mjs`, which reads the
bundle's contents from esbuild rather than from a hand-kept list;
`npm run verify` fails if it has gone stale.

### Icons

The editor's glyphs are [Phosphor](https://phosphoricons.com) (MIT), regular
weight, vendored as path data by `tools/build-icons.mjs` from
`@phosphor-icons/core` rather than imported, because the overlay bundle takes
no runtime dependencies. Change which glyph a name draws by editing the mapping
in that script and re-running it; `npm run verify` fails if its output has gone
stale. Eighteen glyphs — the bottom toolbar except the pointer, ExternalLink,
the object-align marks and Trash — keep their earlier artwork, frozen in
`tools/icons/legacy-glyphs.json`; `DESIGN.md` has the rule. `node
tools/icon-sticker-sheet.mjs` writes a before-and-after sheet of the whole set
to `.demos/icons/`; `--before=<rev>` picks the revision to compare (default
HEAD).

Three rules hold that set together, and each is enforced rather than documented
and hoped for:

- **One size ramp: 12, 14, 16, 18, 20, 24.** Call sites name a role from
  `tokens.icon` and `IconSize` makes anything off the ramp a compile error.
- **One grid, never re-windowed.** Phosphor's 256 grid is rewritten onto the
  shared `0 0 24 24` viewBox, so the size a call site asks for is the box it
  gets. A few glyphs carry a `scale` that keeps their ink extent close to the
  set they replaced.
- **Pressed is heavier; a toggle that is on is filled.** Every glyph is a
  filled outline stroked on top at its rung's width; the stylesheet adds half a
  unit when the control reports `aria-pressed` / `aria-selected`. The toolbar
  toggles ship Phosphor's fill weight for their on state.
