# AGENTS.md

Instructions for AI coding agents working in this repository. Humans: see
[CONTRIBUTING.md](CONTRIBUTING.md).

If you are an agent *using* Dezzi to edit someone's app (not editing
Dezzi itself), read [docs/agent-handoff.md](docs/agent-handoff.md)
instead.

Editor design rules (icons and keyboard included) live in `DESIGN.md`. Read it
before any UI edit, and add new rules there. The landing page is its own
repository, phil8-li/dezzi-landing-page.

## What this is

A visual editor that proxies a running React or Angular dev server, injects an
editor overlay, and turns each edit into a plain-language note. It serves MCP so
a coding agent receives the notes and makes the changes in the host app's
source. It is also an MCP App: an agent that shows MCP apps opens the editor in
a panel beside its chat. Dezzi itself writes only a lint fix, a saved
control default, and the Undo of an agent run it started: on the person's
click, Undo puts back the files changed during the run and deletes the files
the run created, and it leaves alone a file changed after the run ended.

## Commands

```sh
npm install          # also builds src/ into dist/ (prepare script)
npm run build        # rebuild dist/ after any change under src/
npm test             # full suite, no host app needed; a bare clone is green
node test/run.mjs mcp board --skip library-signin-live   # filter by substring
node test/mcp-handoff-cases.mjs                          # one suite alone
npm run verify       # generated files are fresh + vendor patch still applies + registry serves the lockfile + AVE local-agents copy matches
npm run sync:ave     # copy runtime/local-agents/ into the Agentic Video Editor checkout
npx tsc --noEmit     # typecheck src/
```

Run `npm run build && npm test` before saying a change works. Four suites
(`token-cases`, `responsive-cases`, `picker-cases`, `icon-set-cases`) print
`SKIPPED — no host app found` on a clean clone. That is expected; do not point
`DEZZI_HOST` at another app to un-skip them. `library-signin-live-cases`
opens a real Chrome window. More runner flags: [docs/testing.md](docs/testing.md).

The Mac app is its own surface. Its window loads the desk page at
`http://localhost:3454`, which frames the start screen and the editors, served
by the checkout its LaunchAgent names (`WorkingDirectory` in the plist that
`node desktop/mac/install.mjs --status` prints). After any change to UI, the
editor chrome, the start screen, or `desktop/mac/` files, always run
`npm run build`, update and restart the installed Mac app
(`node desktop/mac/install.mjs`, which reloads `dev.dezzi.desk`, rebuilds
`Dezzi.app`, and reopens it; re-open with `/usr/bin/env -i /usr/bin/open` so
agent env vars do not leak into the app), and check the change on
`http://localhost:3454` before saying it works. Escape: skip the restart only
when the user asks not to restart or active sent-queue / unsent in-tab style
edits would be lost (say so and ask first).

## Map

| Path | Owns |
| --- | --- |
| `cli.mjs` | argv contract, entry point, app supervisor |
| `config.mjs` | config defaults, discovery, resolution, host detection |
| `build.mjs` | bundles `src/` to `dist/dezzi.js`, `dist/toaster.js`, `dist/tokens.mjs` |
| `dezzi.config.example.mjs` | every config key, commented |
| `runtime/` | start screen, launcher, port scan, state dir, exit hooks, the patches against `react-rewrite-cli@0.1.1`, the agent runner (`agent-service`, `run-checkpoint`, and the canonical zero-dependency runtime `local-agents/`: `catalog`, `env`, `acp-client`, `http-client`, `connections`, `runs`, `helpers`, typed by `index.d.ts`), the apps list (`prototypes.mjs`) |
| `server/` | loopback HTTP routes (`routes.mjs`), MCP server (`mcp.mjs`, queue and change states in `handoff.mjs`), the MCP App (`mcp-app.mjs`, its panel document in `mcp-app-view.mjs`), the `/agent` handoff and the run routes (`agent-control.mjs`), library readers, source lookups for React (`source-locate.mjs`) and Angular |
| `plugin/` | the Agent Plugins package: `plugin.json`, `mcp.json`, the `dezzi` skill, client shims; `test/plugin-cases.mjs` pins it to `package.json` and the tool list |
| `src/` | the editor UI (TypeScript, plain DOM, bundled to an IIFE) |
| `test/` | one `*-cases.mjs` file per area; `test/run.mjs` runs them; `test/host.mjs` locates the optional host app |
| `tools/` | generators (`build-icons`, `build-avatar`, `build-notices`, `build-sonner-css`), build plugins, the registry check, the local-agents sync check (`check-local-agents-sync`), the motion budget and contrast sweep used by tests, perf and e2e harnesses |
| `desktop/mac/` | the Mac Dock app (LaunchAgent + Electron window: `electron-app.mjs`, `electron-shell.mjs`) |
| `launch/` | double-click launcher for a remote dev box |
| `docs/` | user documentation |

File list (`src/` by folder): [docs/architecture.md](docs/architecture.md#layout).

## Rules that break builds or reviews

- **The host app never imports this package, and this package never imports a
  host.** A change that breaks this will not be merged.
- **Never commit `dist/`**, `node_modules/`, or `.local/`.
- **No Git LFS files.** People install by cloning `main`, and a clone that
  meets an LFS file stops short on a Mac whose Git LFS setup is incomplete.
  Large media belongs in phil8-li/dezzi-landing-page;
  `test/updater-cases.mjs` fails on an LFS path.
- **Generated files:** `src/core/icons.ts` (from `tools/build-icons.mjs`), the
  app and tab icons `desktop/mac/icons/app-icon.svg` and `runtime/favicon.svg`
  (from `tools/build-avatar.mjs`; `desktop/mac/make-icons.mjs` then renders the
  PNGs and `mark.svg`), the Sonner CSS (`tools/build-sonner-css.mjs`) and
  `THIRD_PARTY_NOTICES.md` (`tools/build-notices.mjs`). Edit the generator, re-run it, and let
  `npm run verify` confirm.
- **New dependencies** must be MIT, ISC, BSD, Apache-2.0 or similar. No GPL,
  AGPL, PolyForm, or unlicensed code. Run `node tools/build-notices.mjs` after
  any dependency change.
- **Pin only versions your npm registry serves.** A company mirror can lag a
  release by weeks, and a lockfile it cannot serve fails `npm ci` and every
  update there. `npm run verify` checks each changed lockfile entry against
  the registry npm uses; when one is missing, pin the newest version it has.
  Keep lockfile URLs on registry.npmjs.org.
- **`runtime/local-agents/` is canonical for two apps.** The Agentic Video
  Editor (AVE) embeds it byte for byte as `packages/local-agents/src/upstream/`.
  Make every change here, run `npm run sync:ave` (AVE checkout:
  `DEZZI_AVE_ROOT`, else `../../explainer-videos/agentic-video-editor`), and
  commit `packages/local-agents` in AVE. That copy is never edited by hand.
  `npm run verify` and `test/local-agents-sync-cases.mjs` fail on one changed
  byte, and skip when no AVE checkout is on disk. Keep the folder importing
  only `node:` modules and its own files.
- **`runtime/vendor-patch.mjs`** splices a minified bundle at pinned anchors. Do
  not bump `react-rewrite-cli` unless the task is to redo those patches.
- **UI copy is asserted by tests and tools.** Changing a label or message means
  updating every place that quotes it
  (`grep -rn "old text" src test tools desktop docs README.md DESIGN.md`).
- **Every route is loopback-only.** Add a route as a branch inside `route()` in
  `server/routes.mjs`: the `isLocalRequest` guard and the JSON content-type
  check run before it. Keep the guard in `server/mcp.mjs`.

## The budget

A new feature fits nine limits. `test/budget-cases.mjs` counts limits 1, 3, 4
and 5 against `tools/budget.json`; `tools/motion-budget.mjs` checks limit 6
against `bundleGzipBytes`. A count must equal its record. Over it, remove
something, or raise the record in the same change with the reason in its `why`
(`bundleWhy` for limit 6). Under it, lower the record in the same change.

1. No new runtime dependency.
2. No new long-lived process. A child that dies with its owner is allowed.
3. No new tab, panel or toolbar button (DESIGN.md, Design tab).
4. No new MCP tool without merging one. The cap is 11 tools, today's count
   (raised from 6 to 8 on Nov 29 2026; the record says why).
5. No new route path without a caller in the editor, the start screen, the
   desk or Dezzi's own MCP endpoint.
6. The editor script grows at most 4% gzip per phase.
7. One writer of project source: the agent, plus the exceptions "What this is"
   names.
8. Dezzi writes no new file outside the state folder or the project's
   `stateDir`.
9. A new state is one plain word in an existing row. No chip, badge or color
   role without a DESIGN.md rule (DESIGN.md, Send to agent).

One in, one out: a change that adds a module names what it removes.

## Style

- No linter or formatter: match the file. ES modules, double quotes, no
  semicolons.
- Comments explain a decision, not the line below them.
- Add or update a `test/*-cases.mjs` case with every behavior change. The
  runner finds a new suite file on its own.
- Commit subject: one plain sentence on what the software now does, from a
  user's point of view. No `feat:`/`fix:` prefixes. The body explains why the
  old behavior was wrong.
- Do not add `Co-authored-by:` trailers naming a model. Saying a change was
  AI-assisted in the body or PR is welcome.

## Running it against an app

```sh
npx dezzi                 # start screen on :3455
node cli.mjs --dev --open 3000  # from a host app folder, attach to port 3000
```

The editor is the chrome around the proxied app. MCP listens on
`127.0.0.1:5747/mcp` by default.

## Git identity

- Never commit with an `@google.com` email. Use `phil8-li <phil8-li@users.noreply.github.com>` as the author and committer of every commit.
- Before you commit, check `git config user.email`. If it ends in `@google.com`, run `git config user.email phil8-li@users.noreply.github.com` in this repository.
