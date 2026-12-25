<p align="center">
  <img src="desktop/mac/icons/icon-512.png" alt="Dezzi" width="96" height="96">
</p>

<h1 align="center">Dezzi</h1>

<p align="center">
  <strong>Dezzi is an open-source, local-first agentic design tool</strong> — a Figma-like visual editor that attaches to your running React (Next.js, Vite), Angular, or HTML app, lets you edit UI visually with your own design tokens or pin notes, and sends every change to your coding agent (Claude Code, Cursor, Codex, Gemini CLI, Antigravity, or any MCP client) to write directly into your source code.
</p>

<p align="center">
  <a href="https://phil8-li.github.io/dezzi-landing-page/"><strong>Website &amp; Interactive Demos &rarr;</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.dmg"><strong>Download for Mac (.dmg)</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="https://github.com/phil8-li/dezzi/releases/latest">All Releases</a>
  &nbsp;&middot;&nbsp;
  <a href="#get-started">Get Started</a>
</p>

<p align="center">
  <a href="https://phil8-li.github.io/dezzi-landing-page/"><img src="https://img.shields.io/badge/Landing%20Page-phil8--li.github.io%2Fdezzi--landing--page-4a5df9?style=flat-square" alt="Dezzi landing page"></a>
  <a href="https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.dmg"><img src="https://img.shields.io/badge/Download-Dezzi%20for%20Mac%20(.dmg)-111111?style=flat-square" alt="Download Dezzi for Mac"></a>
  <a href="https://github.com/phil8-li/dezzi/releases"><img src="https://img.shields.io/github/v/release/phil8-li/dezzi?style=flat-square" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/phil8-li/dezzi?style=flat-square" alt="MIT License"></a>
</p>

> **See Dezzi in action:** **[https://phil8-li.github.io/dezzi-landing-page/](https://phil8-li.github.io/dezzi-landing-page/)** — interactive demos of live editing, design tokens, canvas view, pinned notes, and coding-agent handoff.

![Dezzi editing a live Next.js page: layers on the left, the selected headline in the middle, the design inspector on the right](docs/images/hero.webp)

---

## Why Dezzi? (Who it is for)

Dezzi bridges the last mile between visual craft and AI-generated code. It is built for designers, frontend engineers, and founders polishing **vibe-coded prototypes or existing production web apps** without cloud lock-in or runtime bloat:

- **Stop describing pixels in chat.** Click any live element to adjust spacing, typography, color, radius, or design tokens directly—or pin comments and freehand drawings on the real running page.
- **Keep your codebase clean.** Dezzi runs beside your dev server as a `127.0.0.1` loopback proxy. Your app never imports Dezzi, 0 KB ships to production, and `package.json` stays untouched when run from a git clone. Local dev state goes in `.local/dezzi/` (add it to `.gitignore`).
- **Stay with your own coding agent.** Dezzi never calls an LLM itself, stores zero API keys, and requires zero accounts. Your coding agent writes every visual edit into source code (Dezzi itself writes files only for one-click lint fixes, saved control defaults, and checkpointed **Undo**).

---

## How it works

1. **Attach to your running app** — Dezzi runs as a local loopback proxy (`127.0.0.1`) in front of your dev server. Your app never imports Dezzi, and nothing ships in your production build.
2. **Edit visually or leave notes** — Select any element to change layout, spacing, typography, color, or design tokens, measure with rulers, or pin comments and drawings right on the live page.
3. **Send to your coding agent** — Press **Send to agent**. Dezzi hands your notes and source locations (when Dezzi can match them) to your local coding agent (or any HTTP MCP client), streams its progress, and offers checkpointed **Undo** on local runs.

---

## Supported frameworks & coding agents

| Category | Supported | Notes |
| --- | --- | --- |
| **Frameworks** | React (Next.js App & Pages Router, Vite with React), Angular, plain HTML | Zero host imports; no `next.config` or bundler plugin required. Vue, Svelte, Solid, and Astro are not supported |
| **Design systems & CSS** | Tailwind CSS v3 & v4, CSS custom properties, shadcn/ui, `DESIGN.md`, custom manifests | Live token pickers, box-model token snapping, icon sets, built-in DS linting. Visual edits go to your agent (Tailwind adds class hints) |
| **Local agents (ACP)** | Claude Code, Cursor, Codex, Gemini CLI, Antigravity | Launched from Dezzi under your own sign-in with streamed activity & checkpointed Undo. Claude Code and Codex need an ACP adapter installed first (`npm install -g @agentclientprotocol/claude-agent-acp` / `npm install -g @agentclientprotocol/codex-acp`) |
| **MCP clients (HTTP)** | Claude Code, Cursor, Codex, Gemini CLI, Antigravity, VS Code Copilot, OpenCode, any remote HTTP MCP client | 11 tools on `http://127.0.0.1:5747/mcp` (Streamable HTTP; never stdio). Use one waiting agent per Dezzi |
| **MCP App side panel** | Antigravity (verified in 2.35.1) and SEP-1865 MCP App hosts | Opens Dezzi beside chat via `open_dezzi` (`ui://dezzi/editor.html`) |
| **Platforms** | macOS Electron Dock app (`.dmg` / `.zip`, unsigned) + CLI from a git clone on macOS, Linux, Windows | Requires Node.js 20.9+. GitHub Actions CI is configured for Ubuntu and macOS but currently disabled on `phil8-li/dezzi` (last `main` CI run: 2026-10-23); last full local macOS test run: 2026-12-25. Windows is expected to run but untested |

---

## Get started

Requires **Node.js 20.9+** and a React (Next.js or Vite), Angular, or plain HTML app. Dezzi is **not published on npm**; run `npx dezzi` inside a git clone.

### 1. Run from a git clone (macOS, Linux, Windows — avoids macOS security prompts)

A git clone carries no macOS quarantine flag, leaves your host app's `package.json` untouched, and updates directly from `main`:

```sh
git clone https://github.com/phil8-li/dezzi.git
cd dezzi && npm install
npx dezzi
```

A start screen opens in your browser. Pick any running app (or point Dezzi at a project folder) and press **Start editing**. Already know the port? From inside the checkout, run `npx dezzi --dev --open 3000`.

To install the Mac Dock app from the same checkout:

```sh
node desktop/mac/install.mjs
```

### 2. Download the Mac app (`v0.1.1`)

Keep Dezzi in `/Applications` and your Dock with tabs for every app and built-in update checks.

> **macOS note:** The Mac download is not signed or notarized. macOS asks you to confirm it once, or you can run the installer with `bash`. It needs Node.js 20.9 or later and fetches Electron (about 105 MB) during setup. A git clone avoids the prompt.

- **[Download Dezzi for Mac (`Dezzi-for-Mac.dmg`)](https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.dmg)**
- Alternative archive: [`Dezzi-for-Mac.zip`](https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.zip) · [All GitHub Releases](https://github.com/phil8-li/dezzi/releases)

**Install steps:**

1. Open `Dezzi-for-Mac.dmg` (or unzip `Dezzi-for-Mac.zip`).
2. Run `Install Dezzi.command` — to bypass macOS's unsigned-file prompt, open Terminal, type `bash `, drag `Install Dezzi.command` into the window, and press Return (or click **Open Anyway** in System Settings › Privacy & Security).
3. Dezzi installs `/Applications/Dezzi.app` (Electron Mac app) and opens ready to use.

*(Packaging note: the latest GitHub release is tagged `v0.1.1`, while `package.json` and plugin manifests inside it report `0.1.0`. `0.1.2` is not shipped.)*

---

## With an AI agent

Paste this prompt into your coding agent. On a Mac, step 4 installs a LaunchAgent that keeps Dezzi running.

```text
Set up Dezzi for me. It is a visual editor that runs beside my app's dev server. My app never imports it: do not add it to this project's package.json.

1. If I already have a Dezzi checkout, use it in place of ~/dezzi. If ~/dezzi does not exist: git clone https://github.com/phil8-li/dezzi.git ~/dezzi, then run npm install in it. It needs Node 20.9 or later.
2. Add Dezzi to your own MCP settings: a remote (HTTP) server named dezzi at http://127.0.0.1:5747/mcp. Never add it as a local (stdio) command. If you cannot change your own settings, tell me the exact step.
3. Add this line to my own instructions file for this project (for example CLAUDE.local.md), or ask me which file to use: "For Dezzi work, follow ~/dezzi/plugin/skills/dezzi/SKILL.md."
4. On a Mac, run node ~/dezzi/desktop/mac/install.mjs. It installs a LaunchAgent that starts Dezzi at login and keeps it running, and the Dezzi Electron app for /Applications and the Dock. If Dezzi is already in my Dock, skip this step. It takes up to two minutes and opens the Dezzi window. If it fails, show me its last lines. Anywhere else, tell me to run npx dezzi in ~/dezzi.
5. Do not wait for Dezzi's tools (wait_for_change, open_dezzi and the rest). They answer only while an app is open in Dezzi, and some agents need a restart to see them. Tell me: "Dezzi is set up. Pick this app on its start screen, change anything, and press Send to agent."
```

To get design options for a page, ask your agent: `"add Dezzi design options for this"`. They appear in the **Design options** tab.

---

## Updates

Both the downloaded Mac app and git-clone installs check GitHub (`main`) for updates automatically; applying an update takes one click:

- **Background checks:** Dezzi checks GitHub on launch, every hour, and when your Mac wakes from sleep (disable with `DEZZI_NO_UPDATE_CHECK=1`).
- **Auto-Update Inspector:** Click the update icon or **Update available** pill in the Mac app title bar (or choose **Dezzi › Check for Updates…** from the menu bar) to inspect your current version, read what changed, open the GitHub diff, or click **Check now**.
- **One-button apply:** Click **Update and restart**. Dezzi downloads the update, rebuilds and verifies it beside the running app, swaps it in safely, restarts the desk, and reopens your editor tabs.
- **Terminal:** Inside your Dezzi checkout, run `npx dezzi --check-update` or `npx dezzi --update` anytime.

---

## Features

- **Edit directly on the live app** — Layout, spacing, typography, color, border radius, effects, and delete. Every change becomes a note for your coding agent.
- **Box-model spacing** — Edit margin and padding as nested four-side boxes with live token snapping.
- **Rulers and guides** — Toggle page-coordinate rulers, drag out snapping guides, and measure gaps with Option-hover.
- **Your design system** — Token pickers, component libraries, icon sets, and built-in design-system linting read straight from your project.
- **Pin notes and draw** — Click to pin comments or drag to circle, underline, and point at elements in Notes mode. Hold **Space** to pass clicks through to the app.
- **Canvas view** — See up to 16 routes of your app laid out on one board (dynamic routes appear when linked to a concrete page), then jump back to live editing in one click.
- **Local-first, zero lock-in** — Loopback-only servers (`127.0.0.1`), zero accounts, zero API keys, zero telemetry, and zero editor code in your app. (Dezzi checks GitHub for updates unless disabled, and your coding agent uses its own model service.)

## See it

| Leave notes for your agent | Use your own tokens |
| --- | --- |
| ![Numbered notes pinned on the page and listed in the Changes tab](docs/images/notes.webp) | ![A color token picker listing the app's own tokens](docs/images/tokens.webp) |
| **Up to 16 pages on one board** | **One list of edits and notes** |
| ![Canvas view: routes of the app laid out as frames on a board](docs/images/canvas.webp) | ![The Changes tab with edits and notes ready to send](docs/images/changes.webp) |

---

## Connect your coding agent

Dezzi works with your agent in three ways:

1. **Remote HTTP MCP (verified path)** — Connect any MCP client to `http://127.0.0.1:5747/mcp` (Streamable HTTP; never stdio):

   ```sh
   claude mcp add --transport http dezzi http://127.0.0.1:5747/mcp
   ```

   Point your agent at `plugin/skills/dezzi/SKILL.md`. Optional [agent plugin](docs/agent-plugin.md) install commands are also included (currently marked untested). Details: [docs/agent-handoff.md](docs/agent-handoff.md).
2. **Let Dezzi start your local agent (ACP)** — Pick any coding agent installed on your Mac under **Send to** in the Actions tab, then click **Send to agent**. Dezzi runs it in your project folder under your own sign-in, streams activity, asks permission questions inline, and supports checkpointed **Undo**. Claude Code and Codex need their ACP adapter installed first:

   ```sh
   npm install -g @agentclientprotocol/claude-agent-acp   # Claude Code
   npm install -g @agentclientprotocol/codex-acp          # Codex
   ```

   Details: [Dezzi starts the agent](docs/agent-handoff.md#dezzi-starts-the-agent).
3. **MCP App panel beside chat** — In hosts that display MCP Apps (verified in Antigravity 2.35.1), ask the agent to open Dezzi so the visual editor opens right beside your chat. Details: [The editor beside the chat](docs/agent-handoff.md#the-editor-beside-the-chat).

---

## Compatibility & known limitations

*Checked against `main` `973eb38` on 2026-12-25 (shipped GitHub release `v0.1.1`).*

| Framework | Status | Limit to note |
| --- | --- | --- |
| **React + Next.js (App & Pages Router)** | Supported | Source match can be ranked rather than certain |
| **React + Vite** | Supported | Vite with React only |
| **Angular** | Supported | Component names come from Angular's dev mode; if two template elements match equally, Dezzi names only the component file |
| **Plain HTML** | Supported | Start your own static server; no framework component names |
| **Vue, Svelte, Solid, Astro** | Not supported | May open as plain HTML (with a root `index.html`) or React by fallback |

Key boundaries:

- **Visual edits go to your coding agent (React, Tailwind, Angular):** Every visual edit becomes a structured brief for your coding agent; Dezzi does not write Tailwind classes directly to source files. On Tailwind projects, the brief also names the class to change.
- **One waiting MCP agent per Dezzi:** Sent changes are not claimed, so two agents waiting on `wait_for_change` at the same time both receive the same change.
- **Canvas board cap:** Shows up to 16 routes; dynamic routes appear when a link points to a concrete URL.
- **Undo checkpoints:** Require a git repository. If a file was edited after the agent run ended, **Undo** changes nothing on the first click, names that file, and offers **Undo the rest** as a second step.
- **Local state folder:** Dezzi writes development state (briefs, saved options, `endpoint.json`) to `.local/dezzi/` inside the project; add `.local/dezzi/` to `.gitignore`.
- **Platforms:** GitHub Actions CI is configured for Ubuntu and macOS but currently disabled on `phil8-li/dezzi` (last `main` CI run: 2026-10-23); last full local macOS test run was on 2026-12-25 (153 passed, 4 skipped, 0 failed across 157 suites run, with `library-signin-live` excluded via `--skip`). Windows is expected to run from a git clone with Node.js 20.9+ but is not covered by our tests.

---

## How Dezzi compares to other agentic design tools

| Tool | Runtime model | Host footprint | Frameworks | Coding agents & MCP | License / Cost |
| --- | --- | --- | --- | --- | --- |
| **Dezzi** | Local `127.0.0.1` proxy + Mac app & CLI | **0 KB in prod / zero host imports** (state in `.local/dezzi/`) | React (Next.js, Vite), Angular, HTML | ACP local runs + Remote HTTP MCP (11 tools) + MCP App | **MIT** (free, 0 accounts) |
| **Onlook (v2.0)** | Local Electron app + Git worktrees | Zero runtime SDK | Web frameworks your local dev server runs | Claude Code, Codex + MCP connectors | Apache-2.0 source (proprietary assets; default telemetry) |
| **Stagewise** | Local desktop agentic IDE + browser | Zero host imports | Framework-agnostic web apps | Built-in BYOK, some coding subscriptions, or local Ollama/vLLM | AGPL-3.0 (free BYOK, paid hosted/enterprise) |
| **Lovable / v0** | Cloud prompt-to-app sandbox + visual panel | Cloud-hosted project | React, Next.js, Tailwind CSS | Built-in Lovable / v0 cloud agents | Proprietary SaaS (Free tier; paid plans — see vendor pricing) |
| **Figma + Dev Mode / MCP** | Cloud vector design tool + official MCP | Separate design file | Design-file source of truth | Official Figma MCP (`mcp.figma.com/mcp`) | Proprietary SaaS (paid Dev/Full seats) |
| **Browser DevTools** | Built-in browser inspector | 0 KB (ephemeral edits) | Any web page | None built in | Built-in (free) |

Read the honest fit-and-trade-off breakdown in the [full comparison guide](docs/comparison.md) or view the [interactive web comparison](https://phil8-li.github.io/dezzi-landing-page/compare/).

---

## Frequently asked questions

### What is an agentic design tool?

An agentic design tool lets you manipulate a live application visually—like Figma—while a coding agent writes the resulting changes cleanly into your source code. Dezzi separates visual intent from code authoring: you adjust layout, spacing, typography, tokens, or pinned notes on the running app, and your coding agent updates the repository.

### How does Dezzi work with vibe-coded React or Next.js apps?

Start your app's dev server as usual, clone and install Dezzi, then run `npx dezzi` inside the Dezzi checkout and pick your app from the start screen (or run `npx dezzi --dev --open 3000` inside the checkout). Dezzi proxies the running Next.js or Vite React app on `127.0.0.1`, resolves clicked elements to JSX components and source files when matched, and sends every visual tweak or pinned note straight to your coding agent.

### Which coding agents work with Dezzi?

Dezzi launches **Claude Code**, **Cursor**, **Codex**, **Gemini CLI**, and **Antigravity** directly via ACP (Claude Code requires `npm install -g @agentclientprotocol/claude-agent-acp` and Codex requires `npm install -g @agentclientprotocol/codex-acp`), and connects to any remote HTTP MCP client—including **VS Code Copilot** and **OpenCode**—at `http://127.0.0.1:5747/mcp`. Optional [Agent Plugins](docs/agent-plugin.md) are also included (currently marked untested).

### Does Dezzi add dependencies or code to my production build?

No. Your app never imports Dezzi and 0 KB of editor code ships in your production bundle. When run from a separate git clone, `package.json` stays untouched (adding `dezzi` as an optional devDependency does edit `package.json`). Dezzi writes local development state to `.local/dezzi/` inside the project folder; ignore `.local/dezzi/` in `.gitignore`.

### Does Dezzi require an account, subscription, or API key?

No. Dezzi requires zero accounts, zero subscriptions, and zero API keys, and collects zero telemetry. Every server binds only to `127.0.0.1`. Dezzi checks GitHub for updates (disable with `DEZZI_NO_UPDATE_CHECK=1`), and your local coding agent talks to its own model service under your existing sign-in.

### How is Dezzi different from Figma, Onlook, Stagewise, Lovable, or v0?

Dezzi edits your live running codebase locally with zero cloud lock-in and hands changes to whichever coding agent you already use. Unlike Figma, it works on real running DOM and tokens rather than a separate design file; unlike Lovable and v0, it targets existing local repos instead of cloud sandboxes; unlike Stagewise, it is an MIT-licensed visual design editor rather than an AGPL IDE replacement; and unlike Onlook, it exposes an open remote HTTP MCP server + MCP App panel, includes a full box-model token and design-system lint inspector, collects zero telemetry, and ships under pure MIT without proprietary bundled assets. See [docs/comparison.md](docs/comparison.md) for when another tool is the better fit.

### Can I use Dezzi with my own design system tokens and Tailwind CSS?

Yes. Dezzi reads Tailwind CSS v3/v4 tokens, CSS custom properties, shadcn/ui semantic tokens, host icon sets, `DESIGN.md` (exposed to agents as MCP resource `dezzi://apps/<key>/design-system`), and custom manifests from `dezzi.config.mjs`. Every visual edit goes to your coding agent; on Tailwind projects, the brief also names the class to change.

### How does Undo work when my coding agent edits source files?

When Dezzi starts a local agent run in a git repository, it records a git checkpoint before the agent writes. Clicking **Undo** restores files changed during that run and removes files the run created. If any file was edited after the run ended, Undo changes nothing on the first click, names that file, and offers **Undo the rest** as a second step.

### Is Dezzi free and open source?

Yes. Dezzi is free and open source under the permissive [MIT License](LICENSE), with both a downloadable Mac app (currently unsigned and unnotarized in `v0.1.1`) and a cross-platform Node.js CLI run from a git clone.

---

## Documentation

| Guide | What it covers |
| --- | --- |
| [Landing page](https://phil8-li.github.io/dezzi-landing-page/) | Interactive product tour and Mac app download ([source](https://github.com/phil8-li/dezzi-landing-page)) |
| [Comparison guide](docs/comparison.md) | Dezzi vs Onlook, Stagewise, Lovable, v0, Figma, Builder.io Code, and Browser DevTools ([web version](https://phil8-li.github.io/dezzi-landing-page/compare/)) |
| [Web setup guide (setup.md)](https://phil8-li.github.io/dezzi-landing-page/setup.md) | Plain-Markdown quick-start and agent setup reference |
| [llms.txt](llms.txt) | Machine-readable index of Dezzi docs, 11 MCP tools, and agent surfaces |
| [Using Dezzi](docs/using.md) | Install, auto-updates, start screen, shortcuts, panels, canvas view, CLI flags |
| [Mac app](desktop/mac/README.md) | Downloadable `.dmg`/`.zip`, Electron Mac app, tabs, LaunchAgent, auto-updates |
| [Agent handoff (MCP)](docs/agent-handoff.md) | MCP tools, wait/apply/resolve loop, local agent runs, MCP App panel |
| [Agent plugin](docs/agent-plugin.md) | One installable package (MCP entry + skill) for Claude Code, Codex, Cursor, and Antigravity |
| [Configuration](docs/configuration.md) | Tailwind, design-system manifests and adapters, icons, companions |
| [Angular hosts](docs/angular.md) | How Angular apps are detected and edited |
| [Chores that edit code](docs/agent-chores.md) | Moving dev servers, app names, current boundaries |
| [Architecture](docs/architecture.md) | File layout, security model, performance, what Dezzi writes |
| [Testing](docs/testing.md) | Running the test suites and host-pinned checks |

Working on this repository with an AI coding agent? Point it at [AGENTS.md](AGENTS.md).

## Contributing

A fresh clone is green out of the box:

```sh
npm install && npm test
```

Start with [CONTRIBUTING.md](CONTRIBUTING.md) and [`good first issue`](https://github.com/phil8-li/dezzi/labels/good%20first%20issue). Security reports go through [SECURITY.md](SECURITY.md), not public issues.

## License

[MIT](LICENSE) © Haoyang (Phil) Li. Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Release history: [CHANGELOG.md](CHANGELOG.md).
