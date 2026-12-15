<p align="center">
  <img src="desktop/mac/icons/icon-512.png" alt="Dezzi" width="96" height="96">
</p>

<h1 align="center">Dezzi</h1>

<p align="center">
  <strong>Edit your running React, Angular, or HTML app like a Figma file.<br>Your coding agent puts every change in your source code.</strong>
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

## How it works

1. **Attach to your running app** — Dezzi runs as a local loopback proxy (`127.0.0.1`) in front of your dev server. Your app never imports Dezzi, and nothing ships in your production build.
2. **Edit visually or leave notes** — Select any element to change layout, spacing, typography, color, or design tokens, measure with rulers, or pin comments and drawings right on the live page.
3. **Send to your coding agent** — Press **Send to agent**. Dezzi hands your notes and exact source locations to your local coding agent (or any MCP client), streams its progress, and gives you one-click **Undo**.

---

## Get started

Requires **Node.js 20.9+** and a React (Next.js or Vite), Angular, or plain HTML app.

### 1. Download the Mac app (recommended on macOS)

Keep Dezzi in `/Applications` and your Dock with tabs for every app and built-in one-click auto-updates.

- **[Download Dezzi for Mac (`Dezzi-for-Mac.dmg`)](https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.dmg)**
- Alternative archive: [`Dezzi-for-Mac.zip`](https://github.com/phil8-li/dezzi/releases/latest/download/Dezzi-for-Mac.zip) · [All GitHub Releases](https://github.com/phil8-li/dezzi/releases)

**Install steps:**

1. Open `Dezzi-for-Mac.dmg` (or unzip `Dezzi-for-Mac.zip`).
2. Run `Install Dezzi.command` — to skip macOS's unsigned-file prompt, open Terminal, type `bash `, drag `Install Dezzi.command` into the window, and press Return.
3. Dezzi installs `/Applications/Dezzi.app` (standalone Electron window, with automatic fallback to Chrome if a managed Mac blocks Electron) and opens ready to use.

### 2. Run from a git clone (macOS, Linux, Windows)

A git clone carries no macOS quarantine flag and updates directly from `main`:

```sh
git clone https://github.com/phil8-li/dezzi.git
cd dezzi && npm install
npx dezzi
```

A start screen opens in your browser. Pick any running app (or point Dezzi at a project folder) and press **Start editing**. Already know the port? Run `npx dezzi --dev --open 3000`.

To install the Mac Dock app from the same checkout:

```sh
node desktop/mac/install.mjs --electron   # standalone /Applications/Dezzi.app
# or: node desktop/mac/install.mjs        # Chrome app window
```

---

## With an AI agent

Paste this prompt into your coding agent. On a Mac, step 4 installs a LaunchAgent that keeps Dezzi running.

```text
Set up Dezzi for me. It is a visual editor that runs beside my app's dev server. My app never imports it: do not add it to this project's package.json.

1. If I already have a Dezzi checkout, use it in place of ~/dezzi. If ~/dezzi does not exist: git clone https://github.com/phil8-li/dezzi.git ~/dezzi, then run npm install in it. It needs Node 20.9 or later.
2. Add Dezzi to your own MCP settings: a remote (HTTP) server named dezzi at http://127.0.0.1:5747/mcp. Never add it as a local (stdio) command. If you cannot change your own settings, tell me the exact step.
3. Add this line to my own instructions file for this project (for example CLAUDE.local.md), or ask me which file to use: "For Dezzi work, follow ~/dezzi/plugin/skills/dezzi/SKILL.md."
4. On a Mac with Google Chrome, run node ~/dezzi/desktop/mac/install.mjs. It installs a LaunchAgent that starts Dezzi at login and keeps it running, and a Dezzi app for the Dock. If Dezzi is already in my Dock, skip this step. It takes up to two minutes and opens the Dezzi window. If it fails, show me its last lines. Anywhere else, tell me to run npx dezzi in ~/dezzi.
5. Do not wait for Dezzi's tools (wait_for_change, open_dezzi and the rest). They answer only while an app is open in Dezzi, and some agents need a restart to see them. Tell me: "Dezzi is set up. Pick this app on its start screen, change anything, and press Send to agent."
```

To get design options for a page, ask your agent: `"add Dezzi design options for this"`. They appear in the **Design options** tab.

---

## Automatic updates

Both the downloaded Mac app and git-clone installs stay up to date with `main` automatically:

- **Background checks:** Dezzi checks GitHub on launch, every hour, and when your Mac wakes from sleep.
- **Auto-Update Inspector:** Click the update icon or **Update available** pill in the Mac app title bar (or choose **Dezzi › Check for Updates…** from the menu bar) to inspect your current version, read what changed, open the GitHub diff, or click **Check now**.
- **One-button apply:** Click **Update and restart**. Dezzi downloads the update, rebuilds and verifies it beside the running app, swaps it in safely, restarts the desk, and reopens your editor tabs.
- **Terminal:** Run `npx dezzi --check-update` or `npx dezzi --update` anytime.

---

## Features

- **Edit directly on the live app** — Layout, spacing, typography, color, border radius, effects, and delete. Every change becomes a note for your agent.
- **Box-model spacing** — Edit margin and padding as nested four-side boxes with live token snapping.
- **Rulers and guides** — Toggle page-coordinate rulers, drag out snapping guides, and measure gaps with Option-hover.
- **Your design system** — Token pickers, component libraries, icon sets, and built-in design-system linting read straight from your project.
- **Pin notes and draw** — Click to pin comments or drag to circle, underline, and point at elements in Notes mode.
- **Canvas view** — See every route of your app laid out on one board, then jump back to live editing in one click.
- **100% local, zero lock-in** — Loopback-only servers, zero accounts, zero API keys, and zero editor code in your app.

## See it

| Leave notes for your agent | Use your own tokens |
| --- | --- |
| ![Numbered notes pinned on the page and listed in the Changes tab](docs/images/notes.webp) | ![A color token picker listing the app's own tokens](docs/images/tokens.webp) |
| **Every page at once** | **One list of edits and notes** |
| ![Canvas view: every route of the app laid out as frames on a board](docs/images/canvas.webp) | ![The Changes tab with edits and notes ready to send](docs/images/changes.webp) |

---

## Connect your coding agent

Dezzi works with your agent in three ways:

1. **Let Dezzi start your local agent** — Pick any coding agent installed on your Mac under **Send to** in the Actions tab, then click **Send to agent**. Dezzi runs it in your project folder under your own sign-in, streams activity, asks permission questions inline, and supports one-click **Undo**. Details: [Dezzi starts the agent](docs/agent-handoff.md#dezzi-starts-the-agent).
2. **Remote HTTP MCP** — Connect any MCP client to `http://127.0.0.1:5747/mcp`:

   ```sh
   claude mcp add --transport http dezzi http://127.0.0.1:5747/mcp
   ```

   Point your agent at `plugin/skills/dezzi/SKILL.md` or install the [agent plugin](docs/agent-plugin.md). Details: [docs/agent-handoff.md](docs/agent-handoff.md).
3. **MCP App panel beside chat** — In hosts that display MCP Apps, ask the agent to open Dezzi so the visual editor opens right beside your chat. Details: [The editor beside the chat](docs/agent-handoff.md#the-editor-beside-the-chat).

---

## Documentation

| Guide | What it covers |
| --- | --- |
| [Landing page](https://phil8-li.github.io/dezzi-landing-page/) | Interactive product tour and Mac app download ([source](https://github.com/phil8-li/dezzi-landing-page)) |
| [Using Dezzi](docs/using.md) | Install, auto-updates, start screen, shortcuts, panels, canvas view, CLI flags |
| [Mac app](desktop/mac/README.md) | Downloadable `.dmg`/`.zip`, Electron & Chrome windows, tabs, LaunchAgent, updates |
| [Agent handoff (MCP)](docs/agent-handoff.md) | MCP tools, wait/apply/resolve loop, local agent runs, MCP App panel |
| [Agent plugin](docs/agent-plugin.md) | One installable package (MCP entry + skill) for Claude Code, Codex, Cursor, and more |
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
